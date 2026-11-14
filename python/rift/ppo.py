"""One PPO update over a rollout window: masked policy, value, entropy and the auxiliary
heads, in chunks of games of about the same size."""
import numpy as np
import torch
import torch.nn.functional as F

from .config import MATCH_KINDS, match_kind_weights
from .net import COPY_CLASSES
from .rollout import Rows


def masked_policy(policy, actions=None):
    """From logits with -inf on illegal rows: the actions' log-probabilities and the
    entropy, computed so an illegal row sends no NaN back through the gradient (0 x -inf
    would). Returns (logp of `actions` or None, entropy (B))."""
    policy = policy.float()
    legal = torch.isfinite(policy)
    logp = torch.log_softmax(policy, -1).masked_fill(~legal, 0.0)
    entropy = -(logp.exp() * legal * logp).sum(-1)
    if actions is None:
        return None, entropy
    return logp.gather(-1, actions.unsqueeze(-1)).squeeze(-1), entropy


#: No step of PPO's moves a probability by e^20, so a row past it is one the network has left
#: behind; the cap keeps its loss finite whatever the logits did.
LOG_RATIO_CAP = 20.0
#: The loss scale is not let fall below this. A run of overflowing steps halves it each time,
#: and one such run (b8-2026-11-06, updates 36 to 50) took it from 65,536 to 2e-10: every
#: float16 gradient after that was zero, and the network stopped learning for 250 updates.
#: At 128 a gradient overflows only past 512, which clipping would cut anyway.
MIN_LOSS_SCALE = 128.0


def clipped_policy_rows(logp, old_logp, adv, clip, dual_clip=None):
    """PPO's clipped surrogate for each row, as a loss, and the ratios. With `dual_clip` (Ye
    et al. 2020), a row with a negative advantage is also held at `dual_clip` x its
    advantage: the plain surrogate has no bound there as the ratio grows, and a match
    decision's ratio, read again with the window's network (`refresh_match_rows`), reached
    1e10 inside one update. Past either bound the row sends no gradient."""
    ratio = torch.exp((logp.float() - old_logp.float()).clamp(max=LOG_RATIO_CAP))
    surrogate = torch.min(ratio * adv, ratio.clamp(1 - clip, 1 + clip) * adv)
    if dual_clip is not None:
        surrogate = torch.where(adv < 0, torch.max(surrogate, dual_clip * adv), surrogate)
    return -surrogate, ratio


def kl_rows(logp, old_logp):
    """Each row's estimate of KL(old || new), from the policy the ratio is measured against (the one that played, or
    the proximal one) to the one training: Schulman's k3, (r - 1) - log r with r = new / old. Unlike the mean of
    log(old / new) it is never negative, so a few rows far out cannot cancel or swamp the rest's sign, and over the
    old policy's choices it is unbiased. In float64, the log-ratio capped above at `LOG_RATIO_CAP` as the loss caps
    it: a row the network has left behind reads e^20 at most, not infinity. Below it needs no cap, k3 growing as
    -log r there."""
    log_ratio = (logp.double() - old_logp.double()).clamp(max=LOG_RATIO_CAP)
    return torch.expm1(log_ratio) - log_ratio


def entropy_bonus(entropy, game_rows, match_rows, entropy_weight, match_entropy):
    """The entropy term the loss subtracts, over a chunk. `match_entropy` None (`match.entropy` null): `entropy_weight`
    on every row, the trainer as it always was. A number: `entropy_weight` on the game rows and `match_entropy` on the
    match rows, so neither weight reaches the other's rows."""
    if match_entropy is None:
        return entropy_weight * entropy.sum()
    return entropy_weight * entropy[game_rows].sum() + match_entropy * entropy[match_rows].sum()


def logit_spread_penalty(policy, rows, margin):
    """`ppo.logit_spread`'s penalty, summed over the decisions `rows` of `policy` (scores, -inf where a move is not
    legal): the mean over each decision's legal moves of max(0, |score - mean| - `margin`)^2, `mean` its legal
    moves' mean, in float32. A decision with one legal move adds nothing. Moving every score of a decision by the
    same amount changes nothing, as for the softmax it feeds."""
    if len(rows) == 0:
        return policy.new_zeros((), dtype=torch.float32)
    scores = policy[rows].float()
    legal = torch.isfinite(scores)
    n = legal.sum(-1)
    mean = torch.where(legal, scores, 0.0).sum(-1, keepdim=True) / n.clamp(min=1).unsqueeze(-1)
    excess = torch.relu(torch.where(legal, scores - mean, 0.0).abs() - margin)
    per_row = (excess * excess).sum(-1) / n.clamp(min=1)
    return torch.where(n > 1, per_row, 0.0).sum()


def normalized_advantages(advantages, kinds, mode="together"):
    """A minibatch's advantages, normalized: game rows (`kinds` 0) and match rows apart, since a match's result is a
    bigger, noisier signal than a game decision's, and much rarer: scaled together, one set would set the scale for
    the other. `mode` "together" normalizes the match rows as one; "by_kind" each kind of them apart
    (`match.normalize`). A part of one row keeps the minibatch's scaling."""
    out = (advantages - float(advantages.mean())) / (float(advantages.std()) + 1e-8)
    is_match = kinds > 0
    if is_match.any():
        parts = (is_match, ~is_match) if mode == "together" else tuple(kinds == kind for kind in MATCH_KINDS.values()) + (~is_match,)
        for part in parts:
            if part.sum() > 1:
                out[part] = (advantages[part] - float(advantages[part].mean())) / (float(advantages[part].std()) + 1e-8)
    return out


def floor_loss_scale(scaler):
    """Raise the loss scale back to `MIN_LOSS_SCALE` if overflowing steps took it lower.
    Returns whether it had to."""
    if not scaler.is_enabled() or scaler.get_scale() >= MIN_LOSS_SCALE:
        return False
    scaler.update(new_scale=MIN_LOSS_SCALE)
    return True


def sizes_of(store, board_tables):
    """Tokens per decision, as `RiftNet.act` sorts by: what padding costs."""
    size = store.counts("action") * 4
    for t in board_tables:
        size = size + store.counts(t)
    return size


def chunks_of(index, sizes, chunk, tokens):
    """Split `index` into forward passes of about the same size, smallest first, each at
    most `chunk` games and at most `tokens` games x longest game."""
    order = index[np.argsort(sizes[index], kind="stable")]
    ordered = sizes[order].astype(np.int64)
    out = []
    start = 0
    # A chunk from `start` ends at the first row past it that would make it `chunk` long or take it past `tokens`.
    while start < len(order):
        end = min(len(order), start + max(1, chunk))
        over = np.arange(2, end - start + 1) * ordered[start + 1:end] > tokens
        if over.any():
            end = start + 1 + int(over.argmax())
        out.append(order[start:end])
        start = end
    return out


def to_tensors(arrays, device):
    """NumPy arrays to tensors on `device`: to a GPU through `send`, a few copies from pinned memory that do not
    hold the CPU up, rather than one copy each from pageable memory, which does."""
    if torch.device(device).type == "cuda":
        return send(device, arrays)[0]
    return {k: torch.from_numpy(np.ascontiguousarray(v)).to(device) for k, v in arrays.items()}


#: Where each array starts in a packed buffer, in bytes: what vectorised kernels want.
ALIGN = 64


def send(device, *parts):
    """Each of `parts` (name to NumPy array, or `Rows`) as tensors on `device`, a dict each. For a
    GPU the arrays are packed by type into one pinned buffer each and copied without waiting
    (`non_blocking`), so preparing a chunk never waits for the GPU to finish the one before:
    four copies, not fifty. PyTorch's pinned-memory cache keeps a buffer until its copy is done.
    The tensors are views of those buffers. A table given as `Rows` (`CompactObs.take_rows`) goes
    over as its rows in use alone, gathered straight into the pinned buffer, and is padded on the
    GPU into zeros: the same tensor as its padded array, for a third of the CPU's time and half
    the bytes."""
    if torch.device(device).type != "cuda":
        return [{k: torch.from_numpy(v.padded() if isinstance(v, Rows) else np.ascontiguousarray(v)) for k, v in arrays.items()} for arrays in parts]
    by_type = {}
    for i, arrays in enumerate(parts):
        for name, array in arrays.items():
            if isinstance(array, Rows):
                by_type.setdefault(array.dtype, []).append((i, (name, "rows"), array, len(array.source) * array.shape[2]))
                by_type.setdefault(np.dtype(np.int64), []).append((i, (name, "to"), array.to, array.to.size))
            else:
                by_type.setdefault(array.dtype, []).append((i, name, array, array.size))
    out = [{} for _ in parts]
    rows = []
    for dtype, items in by_type.items():
        step = max(1, ALIGN // dtype.itemsize)
        starts, total = [], 0
        for *_, size in items:
            starts.append(total)
            total += -(-size // step) * step
        host = torch.empty(max(total, 1), dtype=torch.from_numpy(np.empty(0, dtype)).dtype, pin_memory=True)
        flat = host.numpy()
        for (_, _, array, size), at in zip(items, starts):
            if isinstance(array, Rows):
                # `clip`: in range, and so not buffered as `raise` would be.
                np.take(array.data, array.source, axis=0, out=flat[at:at + size].reshape(-1, array.shape[2]), mode="clip")
            else:
                flat[at:at + size] = array.ravel()
        moved = host.to(device, non_blocking=True)
        for (i, name, array, size), at in zip(items, starts):
            if isinstance(name, tuple):
                rows.append((i, name, moved[at:at + size]))
            else:
                out[i][name] = moved[at:at + size].view(array.shape)
    if rows:
        _pad_rows(parts, rows, out, device)
    return out


def _pad_rows(parts, rows, out, device):
    """`send`'s tables given as `Rows`: zeros of each padded shape, one allocation a type, with each row copied in."""
    sent = {(i, name, what): tensor for i, (name, what), tensor in rows}
    by_type = {}
    for i, (name, what), _ in rows:
        if what == "rows":
            by_type.setdefault(parts[i][name].dtype, []).append((i, name))
    for dtype, items in by_type.items():
        step = max(1, ALIGN // dtype.itemsize)
        starts, total = [], 0
        for i, name in items:
            starts.append(total)
            total += -(-int(np.prod(parts[i][name].shape)) // step) * step
        zeros = torch.zeros(max(total, 1), dtype=torch.from_numpy(np.empty(0, dtype)).dtype, device=device)
        for (i, name), at in zip(items, starts):
            spec = parts[i][name]
            padded = zeros[at:at + int(np.prod(spec.shape))].view(spec.shape)
            if len(spec.source):
                padded.view(-1, spec.shape[2]).index_copy_(0, sent[(i, name, "to")], sent[(i, name, "rows")].view(-1, spec.shape[2]))
            out[i][name] = padded


def deck_targets(deck_rows, deck_counts, n_cards, device):
    """(rows, copies) of each opponent's list to a copies class per card of the table."""
    targets = np.zeros((len(deck_counts), n_cards), dtype=np.int64)
    at = np.repeat(np.arange(len(deck_counts)), deck_counts)
    targets[at, deck_rows[:, 0]] = np.minimum(deck_rows[:, 1], COPY_CLASSES - 1)
    return torch.from_numpy(targets).to(device)


class Aux:
    """Sums over a chunk, and how many there are in the whole minibatch, for one loss. Which
    rows have a label comes from the CPU's arrays (`chunk_arrays`), so that no count here makes
    the CPU wait for the GPU: the counts are numbers or tensors, never read here."""

    @staticmethod
    def battlefield(out, target, rows):
        """The opponent's battlefield, on the decisions that have heard it: `rows`, those whose
        `target` is above 0. The loss, right answers and count are tensors, all 0 if no row has
        a finite score."""
        scores = out["opp_battlefield"][rows].float()
        target = target[rows]
        # A battlefield the head may not name would cost infinity, and teach nothing. Whether one
        # is named is the GPU's to say: such a row's scores are zeros, and its target ignored.
        has = torch.isfinite(scores.gather(1, target.unsqueeze(1)).squeeze(1))
        loss = F.cross_entropy(torch.where(has.unsqueeze(1), scores, 0.0), torch.where(has, target, -100), reduction="sum")
        with torch.no_grad():
            right = ((scores.argmax(-1) == target) & has).sum()
        return loss, right, has.sum()

    @staticmethod
    def next_action(out, verb_rows, verb, card_rows, card):
        """`verb_rows` the decisions that have heard the opponent's next verb, `verb` it; the same
        for the card. Both are on the device, and their lengths are the counts."""
        n_verb, n_card = len(verb_rows), len(card_rows)
        verb_loss = F.cross_entropy(out["opp_next_verb"][verb_rows], verb, reduction="sum") if n_verb else out["opp_next_verb"].sum() * 0.0
        card_loss = F.cross_entropy(out["opp_next_card"][card_rows], card, reduction="sum") if n_card else out["opp_next_card"].sum() * 0.0
        with torch.no_grad():
            right_verb = (out["opp_next_verb"][verb_rows].argmax(-1) == verb).sum() if n_verb else 0
            right_card = (out["opp_next_card"][card_rows].argmax(-1) == card).sum() if n_card else 0
        return verb_loss, card_loss, right_verb, right_card, n_verb, n_card

    @staticmethod
    def hidden(out, at, target):
        """`at`, (decision, row) of each hidden row in use, and `target` what it really is."""
        scores = out["hidden"]
        if scores.shape[1] == 0 or not len(target):
            return scores.sum() * 0.0, 0, 0
        picked = scores[at[0], at[1]]
        loss = F.cross_entropy(picked, target, reduction="sum")
        with torch.no_grad():
            right = (picked.argmax(-1) == target).sum()
        return loss, right, len(target)

    @staticmethod
    def deck(out, targets):
        """Each decision: the cards in the list, and all the others, weighing the same.
        Without that "no copies of anything" scores 98% and teaches nothing."""
        scores = out["opp_deck"]
        losses = F.cross_entropy(scores.flatten(0, 1), targets.flatten(), reduction="none").view(targets.shape)
        in_list = targets > 0
        per_game = (losses * in_list).sum(1) / in_list.sum(1).clamp(min=1) + (losses * ~in_list).sum(1) / (~in_list).sum(1).clamp(min=1)
        with torch.no_grad():
            guess = scores.argmax(-1)
            right = ((guess == targets) & in_list).sum()
        return per_game.sum() / 2, right, in_list.sum()


def refresh_match_rows(net, rollout, rows, chunk, tokens, device, amp):
    """Read these match decisions' log-probabilities and match values again, with the network
    and the hidden names of this window: why, in `rollout.py`. Call it before `close`, whose
    advantages it changes."""
    if len(rows) == 0:
        return
    f = rollout.fields
    store = rollout.obs
    sizes = sizes_of(store, net.BOARD_TABLES)
    with torch.inference_mode():
        for part in chunks_of(rows, sizes, chunk, tokens):
            t = send(device, store.take_rows(part))[0]
            with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                out = net(t, heads="match", cut=True)
            actions = torch.from_numpy(f["action"][part].astype(np.int64)).to(device)
            logp, _ = masked_policy(out["policy"], actions)
            f["logp"][part] = logp.cpu().numpy()
            f["value"][part] = torch.sigmoid(out["match_value"].float()).cpu().numpy()


def chunk_arrays(rollout, window, chunk, at, scaled):
    """Everything one chunk of a minibatch reads, as NumPy arrays, and how many rows have each
    label: the CPU's work for a chunk, done before the GPU needs it. Returns (the network's
    arrays, the losses' arrays, counts)."""
    f = rollout.fields
    obs = rollout.obs.take_rows(chunk)
    match_row = f["kind"][chunk] > 0
    verb = f["opp_verb"][chunk].astype(np.int64)
    card = f["opp_card"][chunk].astype(np.int64)
    bf = f["opp_bf"][chunk].astype(np.int64)
    hidden_truth, hidden_mask = rollout.hidden.take(chunk)
    # The hidden head's rows are the hidden table's, cut to this chunk's longest.
    hidden_mask = hidden_mask[:, : obs["hidden_mask"].shape[1]]
    hidden_at = np.nonzero(hidden_mask)
    deck_rows, deck_counts = rollout.deck.select(chunk)
    rows = dict(
        game_rows=np.nonzero(~match_row)[0],
        match_rows=np.nonzero(match_row)[0],
        legal_rows=np.nonzero(f["legal"][chunk] > 1)[0],
        verb_rows=np.nonzero(verb >= 0)[0],
        card_rows=np.nonzero(card > 0)[0],
        bf_rows=np.nonzero(bf > 0)[0],
    )
    # Which kind each match row is (`MATCH_KINDS`): its policy weight, and the log's per-kind numbers.
    match_kind = f["kind"][chunk][rows["match_rows"]].astype(np.int64)
    labels = dict(
        rows,
        match_kind=match_kind,
        old_logp=f["logp"][chunk],
        actions=f["action"][chunk].astype(np.int64),
        adv=scaled[at],
        ret=window.returns[at],
        verb=verb[rows["verb_rows"]],
        card=card[rows["card_rows"]],
        bf=bf,
        hidden_at_0=hidden_at[0].astype(np.int64),
        hidden_at_1=hidden_at[1].astype(np.int64),
        hidden_target=hidden_truth[:, : hidden_mask.shape[1], 0][hidden_mask].astype(np.int64),
        # A list's rows are distinct cards (`ObsMemory`), so each target is written once.
        deck_at=np.repeat(np.arange(len(chunk), dtype=np.int64), deck_counts),
        deck_card=deck_rows[:, 0].astype(np.int64),
        deck_copies=np.minimum(deck_rows[:, 1], COPY_CLASSES - 1).astype(np.int64),
    )
    counts = {name: len(v) for name, v in rows.items()}
    counts["by_kind"] = np.bincount(match_kind, minlength=max(MATCH_KINDS.values()) + 1).tolist()
    return obs, labels, counts


#: Encode the cards once a minibatch (`CardEncoder.hold`, `update`): None on a GPU only, True or False everywhere.
HOLD_CARDS = None


def update(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio=None, match_entropy=None):
    """Epochs of minibatches over a window, updating `net`. Returns the means. If
    `check_ratio` is a list, it gets the (ratios, carried) of the first minibatch before
    any step, which is what the test of the ratio reads. `match_entropy` is the match rows' own
    entropy weight (`config.match_entropy_at`), None for `entropy_weight` on every row (`entropy_bonus`).

    **KL, game and match apart.** `approx_kl` is the mean over the game rows alone and `match_approx_kl`
    over the match rows (and `match_approx_kl_<kind>` over each kind), all `kl_rows`' k3 and so never
    negative. A match row's log-ratio passed 300 in an update of the second rented run, and its hundred
    or so match rows in half a million set the sign and size of a mean over all of them. `ppo.target_kl`
    reads the game rows' alone.

    **The CPU runs ahead of the GPU.** A chunk asks the GPU for one number, whether its loss is
    finite. Which rows have a label comes from the NumPy arrays, the arrays go over from pinned
    memory without waiting, and every metric stays a tensor until the minibatch ends, when one
    copy brings them all back to be added up in the order they came, as numbers, as before. So
    the CPU prepares the next chunk while the GPU runs this one's backward pass.

    **Cards encoded once a minibatch** on a GPU (`CardEncoder.hold`): a chunk of a few hundred decisions
    names nearly every card of the table, and every chunk of a minibatch encoded them again with the same
    weights. Their gradients are summed on the held vectors and sent through the encoder once, before the
    step: the same gradient up to float rounding. On the CPU each chunk encodes its own, so a CPU update
    stays the reference's bit for bit (`rift.test_update`)."""
    try:
        return _update(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio, match_entropy)
    finally:
        # Card vectors held for a minibatch end with it, whatever stopped it.
        net.cards.release(backward=False)


def _update(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio, match_entropy):
    """`update`'s work."""
    ppo, aux, match = cfg.ppo, cfg.aux, cfg.match
    hold_cards = torch.device(device).type == "cuda" if HOLD_CARDS is None else HOLD_CARDS
    net.train()
    store = rollout.obs
    f = rollout.fields
    n_cards = net.cards.n_cards
    sizes = sizes_of(store, net.BOARD_TABLES)
    count = len(window.index)
    positions = np.arange(count)
    # From window row to position in `advantages`.
    position_of = np.full(rollout.size, -1, dtype=np.int64)
    position_of[window.index] = positions
    per_minibatch = max(1, count // ppo.minibatches)
    scaled = np.zeros(count, dtype=np.float32)
    # Each kind's weight on its policy loss, by `kind`, or None for `match.policy_weight` on them all.
    kind_weights = match_kind_weights(match)
    if kind_weights is not None:
        kind_weights = torch.tensor(kind_weights, dtype=torch.float32, device=device)
    totals = {}
    stop = False
    steps = 0

    def add(name, value, weight=1.0):
        kept = totals.setdefault(name, [0.0, 0.0])
        kept[0] += float(value)
        kept[1] += float(weight)

    def tally(name):
        """A total over the update rather than a mean."""
        totals.setdefault(name, [0.0, 1.0])[0] += 1

    # `ppo.logit_spread`'s penalty and the game rows past its margin, summed, and the game rows seen.
    spread_sums = (0.0, 0, 0)
    for epoch in range(ppo.epochs):
        if stop:
            break
        rng.shuffle(positions)
        for start in range(0, count, per_minibatch):
            picked = positions[start:start + per_minibatch]
            if len(picked) < per_minibatch // 2:
                continue
            rows = window.index[picked]
            advantages = window.advantages[picked]
            # A match's result is a bigger, noisier signal than a game decision's, and much rarer:
            # scaled together, one set of rows would set the scale for the other.
            scaled[picked] = normalized_advantages(advantages, f["kind"][rows], match.normalize)
            optimizer.zero_grad(set_to_none=True)
            total_hidden = max(1, int(store.counts("hidden", rows).sum()))
            has_verb = max(1, int((f["opp_verb"][rows] >= 0).sum()))
            has_card = max(1, int((f["opp_card"][rows] > 0).sum()))
            has_bf = max(1, int((f["opp_bf"][rows] > 0).sum()))
            # A chunk's metrics, in order: None for one kept out of the backward pass.
            records = []
            battlefield_tried = False
            if hold_cards:
                with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                    net.cards.hold()
            for chunk in chunks_of(rows, sizes, ppo.chunk, ppo.train_tokens):
                arrays, labels, n = chunk_arrays(rollout, window, chunk, position_of[chunk], scaled)
                t, y = send(device, arrays, labels)
                targets = torch.zeros((len(chunk), n_cards), dtype=torch.int64, device=device)
                targets[y["deck_at"], y["deck_card"]] = y["deck_copies"]
                game_rows, match_rows = y["game_rows"], y["match_rows"]
                with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                    # A batch with no match decision costs what it always did.
                    out = net(t, heads="all" if n["match_rows"] else "ppo", cut=True)
                    logp, entropy = masked_policy(out["policy"], y["actions"])
                    policy_rows, ratio = clipped_policy_rows(logp, y["old_logp"], y["adv"], ppo.clip, ppo.dual_clip)
                    policy_loss = policy_rows[game_rows].sum()
                    value_logit = out["value"].float()
                    value_loss = F.binary_cross_entropy_with_logits(value_logit[game_rows], y["ret"][game_rows], reduction="sum")
                    match_policy_loss = match_value_loss = bf_loss = policy_rows.new_zeros(())
                    match_policy_term = match.policy_weight * match_policy_loss
                    right_bf = n_bf = 0
                    if n["match_rows"]:
                        match_policy_loss = policy_rows[match_rows].sum()
                        if kind_weights is None:
                            match_policy_term = match.policy_weight * match_policy_loss
                        else:
                            match_policy_term = (policy_rows[match_rows] * kind_weights[y["match_kind"]]).sum()
                        match_logit = out["match_value"].float()
                        match_value_loss = F.binary_cross_entropy_with_logits(match_logit[match_rows], y["ret"][match_rows], reduction="sum")
                        if n["bf_rows"]:
                            battlefield_tried = True
                            bf_loss, right_bf, n_bf = Aux.battlefield(out, y["bf"], y["bf_rows"])
                        else:
                            bf_loss = out["opp_battlefield"].new_zeros(())
                    verb_loss, card_loss, right_verb, right_card, n_verb, n_card = Aux.next_action(out, y["verb_rows"], y["verb"], y["card_rows"], y["card"])
                    hidden_loss, right_hidden, n_hidden = Aux.hidden(out, (y["hidden_at_0"], y["hidden_at_1"]), y["hidden_target"])
                    deck_loss, right_deck, n_deck = Aux.deck(out, targets)
                    weight = len(picked)
                    bonus = entropy_bonus(entropy, game_rows, match_rows, entropy_weight, match_entropy)
                    spread = logit_spread_penalty(out["policy"], game_rows, ppo.logit_margin) if ppo.logit_spread > 0 else None
                    if spread is not None:
                        bonus = bonus - ppo.logit_spread * spread
                    loss = (policy_loss + match_policy_term + ppo.value_weight * value_loss + match.value_weight * match_value_loss - bonus + aux.opp_verb * verb_loss * weight / has_verb + aux.opp_card * card_loss * weight / has_card + aux.hidden * hidden_loss * weight / total_hidden + aux.opp_deck * deck_loss + match.opp_battlefield * bf_loss * weight / has_bf) / weight
                if check_ratio is not None and steps == 0:
                    check_ratio.append((ratio.detach().cpu().numpy(), f["carried"][chunk].copy()))
                # The chunk's one wait, at the end of its forward pass: the CPU then prepares the
                # next chunk while the GPU runs this backward pass.
                if not torch.isfinite(loss):
                    # Kept out of the backward pass, where it would only overflow and lower the scale.
                    records.append(None)
                    continue
                scaler.scale(loss).backward()
                with torch.no_grad():
                    if spread is not None:
                        # Read once, as the update ends: the penalty a game row, and the share of game rows with a
                        # move past the margin.
                        scores = out["policy"][game_rows].float()
                        legal = torch.isfinite(scores)
                        mean = torch.where(legal, scores, 0.0).sum(-1, keepdim=True) / legal.sum(-1, keepdim=True).clamp(min=1)
                        beyond = (torch.where(legal, scores - mean, 0.0).abs() > ppo.logit_margin).any(-1).sum()
                        spread_sums = (spread_sums[0] + spread.detach(), spread_sums[1] + beyond, spread_sums[2] + len(game_rows))
                    old_logp = y["old_logp"]
                    kl = kl_rows(logp, old_logp)
                    metrics = [
                        kl[game_rows].sum(),
                        ((ratio - 1).abs() > ppo.clip).sum(),
                        entropy.sum(),
                        entropy[y["legal_rows"]].sum(),
                        policy_loss,
                        value_loss,
                        ((torch.sigmoid(value_logit[game_rows]) > 0.5) == (y["ret"][game_rows] > 0.5)).sum(),
                        verb_loss,
                        card_loss,
                        hidden_loss,
                        deck_loss,
                        right_verb,
                        right_card,
                        right_hidden,
                        right_deck,
                        n_deck,
                    ]
                    if n["match_rows"]:
                        metrics += [
                            match_policy_loss,
                            match_value_loss,
                            ((torch.sigmoid(match_logit[match_rows]) > 0.5) == (y["ret"][match_rows] > 0.5)).sum(),
                            ((ratio[match_rows] - 1).abs() > ppo.clip).sum(),
                            (logp - old_logp)[match_rows].abs().max(),
                            bf_loss,
                            right_bf,
                            n_bf,
                            kl[match_rows].sum(),
                            entropy[match_rows].sum(),
                        ]
                        # Each kind's entropy and KL, summed, by `kind` (`MATCH_KINDS`).
                        kinds = y["match_kind"]
                        for per_row in (entropy[match_rows].double(), kl[match_rows]):
                            by_kind = per_row.new_zeros(len(n["by_kind"])).index_add_(0, kinds, per_row)
                            metrics += [by_kind[kind] for kind in MATCH_KINDS.values()]
                    # Each as float64, which holds a float32 loss and a count alike exactly.
                    records.append((len(chunk), n, n_verb, n_card, n_hidden, torch.stack([m.double() if torch.is_tensor(m) else logp.new_full((), m, dtype=torch.float64) for m in metrics])))
            # The chunks' gradients on the held card vectors, through the encoder once.
            net.cards.release()
            side = None
            if aux.side_task:
                with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                    side, _ = net.cards.side_task()
                scaler.scale(aux.side_task * side).backward()
            # The minibatch's one wait for its numbers, then the sums as they always were.
            flat = [record[-1] for record in records if record is not None] + ([side.detach().double().reshape(1)] if side is not None else [])
            numbers = torch.cat(flat).tolist() if flat else []
            at = 0
            kl_sum = 0.0
            kl_rows_counted = 0
            battlefield_rows = 0
            for record in records:
                if record is None:
                    tally("nonfinite_chunks")
                    continue
                size, n, n_verb, n_card, n_hidden, values = record
                v = numbers[at:at + len(values)]
                at += len(values)
                kl_sum += v[0]
                kl_rows_counted += n["game_rows"]
                add("clip_fraction", v[1], size)
                add("entropy", v[2], size)
                if n["legal_rows"]:
                    add("entropy_choices", v[3], n["legal_rows"])
                n_game = n["game_rows"]
                add("policy_loss", v[4], n_game)
                add("value_loss", v[5], n_game)
                add("value_accuracy_update", v[6], n_game)
                if n["match_rows"]:
                    n_match = n["match_rows"]
                    add("match_rows", n_match)
                    add("match_policy_loss", v[16], n_match)
                    add("match_value_loss", v[17], n_match)
                    add("match_value_accuracy", v[18], n_match)
                    add("match_clip_fraction", v[19], n_match)
                    kept = totals.setdefault("match_log_ratio_max", [0.0, 1.0])
                    kept[0] = max(kept[0], v[20])
                    n_bf = int(v[23])
                    battlefield_rows += n_bf
                    if n_bf:
                        add("opp_battlefield_loss", v[21], n_bf)
                        add("opp_battlefield_accuracy", v[22], n_bf)
                    add("match_approx_kl", v[24], n_match)
                    add("match_entropy", v[25], n_match)
                    for i, (name, kind) in enumerate(MATCH_KINDS.items()):
                        if n["by_kind"][kind]:
                            add(f"match_entropy_{name}", v[26 + i], n["by_kind"][kind])
                            add(f"match_approx_kl_{name}", v[26 + len(MATCH_KINDS) + i], n["by_kind"][kind])
                add("opp_verb_loss", v[7], n_verb)
                add("opp_card_loss", v[8], n_card)
                add("hidden_loss", v[9], n_hidden)
                add("deck_loss", v[10], size)
                add("opp_verb_accuracy", v[11], n_verb)
                add("opp_card_accuracy", v[12], n_card)
                add("hidden_accuracy", v[13], n_hidden)
                add("deck_recall", v[14], v[15])
            if side is not None:
                add("side_task_loss", numbers[at])
            if battlefield_tried and not battlefield_rows:
                # Every battlefield row's score was infinite, so the head took no part in the loss:
                # Adam leaves alone a parameter with no gradient, and moves one with a zero gradient.
                for p in net.battlefield_guess.parameters():
                    p.grad = None
            scaler.unscale_(optimizer)
            norm = torch.nn.utils.clip_grad_norm_(net.parameters(), ppo.grad_clip)
            if torch.isfinite(norm):
                add("grad_norm", float(norm))
            else:
                tally("skipped_steps")
            scaler.step(optimizer)
            scaler.update()
            if floor_loss_scale(scaler):
                tally("loss_scale_floored")
            steps += 1
            # The game rows' alone; a minibatch of match rows only, if one came, says nothing of them.
            game_kl = kl_sum / max(1, kl_rows_counted)
            if kl_rows_counted:
                add("approx_kl", kl_sum, kl_rows_counted)
            if ppo.target_kl is not None and game_kl > ppo.target_kl:
                stop = True
                break
        # The card table the auxiliary heads score from has gone stale.
        net.clear_cache()
    net.eval()
    out = {name: value / max(weight, 1e-9) for name, (value, weight) in totals.items()}
    if spread_sums[2]:
        out["logit_spread_penalty"] = float(spread_sums[0]) / spread_sums[2]
        out["logit_beyond_margin"] = float(spread_sums[1]) / spread_sums[2]
    out["optimizer_steps"] = steps
    if scaler.is_enabled():
        out["loss_scale"] = scaler.get_scale()
    return out
