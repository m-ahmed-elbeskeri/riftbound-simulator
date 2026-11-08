"""One PPO update over a rollout window: masked policy, value, entropy and the auxiliary
heads, in chunks of games of about the same size."""
import numpy as np
import torch
import torch.nn.functional as F

from .net import COPY_CLASSES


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
    out = []
    start = 0
    for i in range(len(order)):
        if i - start >= chunk or (i - start + 1) * int(sizes[order[i]]) > tokens and i > start:
            out.append(order[start:i])
            start = i
    if start < len(order):
        out.append(order[start:])
    return out


def to_tensors(arrays, device):
    return {k: torch.from_numpy(np.ascontiguousarray(v)).to(device) for k, v in arrays.items()}


#: Where each array starts in a packed buffer, in bytes: what vectorised kernels want.
ALIGN = 64


def send(device, *parts):
    """Each of `parts` (name to NumPy array) as tensors on `device`, a dict each. For a GPU the
    arrays are packed by type into one pinned buffer each and copied without waiting
    (`non_blocking`), so preparing a chunk never waits for the GPU to finish the one before:
    four copies, not fifty. PyTorch's pinned-memory cache keeps a buffer until its copy is done.
    The tensors are views of those buffers."""
    if torch.device(device).type != "cuda":
        return [{k: torch.from_numpy(np.ascontiguousarray(v)) for k, v in arrays.items()} for arrays in parts]
    by_type = {}
    for i, arrays in enumerate(parts):
        for name, array in arrays.items():
            by_type.setdefault(array.dtype, []).append((i, name, array))
    out = [{} for _ in parts]
    for dtype, items in by_type.items():
        step = max(1, ALIGN // dtype.itemsize)
        starts, total = [], 0
        for _, _, array in items:
            starts.append(total)
            total += -(-array.size // step) * step
        host = torch.empty(max(total, 1), dtype=torch.from_numpy(np.empty(0, dtype)).dtype, pin_memory=True)
        flat = host.numpy()
        for (_, _, array), at in zip(items, starts):
            flat[at:at + array.size] = array.ravel()
        moved = host.to(device, non_blocking=True)
        for (i, name, array), at in zip(items, starts):
            out[i][name] = moved[at:at + array.size].view(array.shape)
    return out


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
            t = to_tensors(store.take(part), device)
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
    obs = rollout.obs.take(chunk)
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
    labels = dict(
        rows,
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
    return obs, labels, counts


def update(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio=None):
    """Epochs of minibatches over a window, updating `net`. Returns the means. If
    `check_ratio` is a list, it gets the (ratios, carried) of the first minibatch before
    any step, which is what the test of the ratio reads.

    **The CPU runs ahead of the GPU.** A chunk asks the GPU for one number, whether its loss is
    finite. Which rows have a label comes from the NumPy arrays, the arrays go over from pinned
    memory without waiting, and every metric stays a tensor until the minibatch ends, when one
    copy brings them all back to be added up in the order they came, as numbers, as before. So
    the CPU prepares the next chunk while the GPU runs this one's backward pass."""
    ppo, aux, match = cfg.ppo, cfg.aux, cfg.match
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
            is_match = f["kind"][rows] > 0
            scaled[picked] = (advantages - float(advantages.mean())) / (float(advantages.std()) + 1e-8)
            if is_match.any():
                for part in (is_match, ~is_match):
                    if part.sum() > 1:
                        scaled[picked[part]] = (advantages[part] - float(advantages[part].mean())) / (float(advantages[part].std()) + 1e-8)
            optimizer.zero_grad(set_to_none=True)
            total_hidden = max(1, int(store.counts("hidden", rows).sum()))
            has_verb = max(1, int((f["opp_verb"][rows] >= 0).sum()))
            has_card = max(1, int((f["opp_card"][rows] > 0).sum()))
            has_bf = max(1, int((f["opp_bf"][rows] > 0).sum()))
            # A chunk's metrics, in order: None for one kept out of the backward pass.
            records = []
            battlefield_tried = False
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
                    right_bf = n_bf = 0
                    if n["match_rows"]:
                        match_policy_loss = policy_rows[match_rows].sum()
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
                    loss = (policy_loss + match.policy_weight * match_policy_loss + ppo.value_weight * value_loss + match.value_weight * match_value_loss - entropy_weight * entropy.sum() + aux.opp_verb * verb_loss * weight / has_verb + aux.opp_card * card_loss * weight / has_card + aux.hidden * hidden_loss * weight / total_hidden + aux.opp_deck * deck_loss + match.opp_battlefield * bf_loss * weight / has_bf) / weight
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
                    old_logp = y["old_logp"]
                    metrics = [
                        (old_logp - logp).sum(),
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
                        ]
                    # Each as float64, which holds a float32 loss and a count alike exactly.
                    records.append((len(chunk), n, n_verb, n_card, n_hidden, torch.stack([m.double() if torch.is_tensor(m) else logp.new_full((), m, dtype=torch.float64) for m in metrics])))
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
            battlefield_rows = 0
            for record in records:
                if record is None:
                    tally("nonfinite_chunks")
                    continue
                size, n, n_verb, n_card, n_hidden, values = record
                v = numbers[at:at + len(values)]
                at += len(values)
                kl_sum += v[0]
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
            kl = kl_sum / len(picked)
            add("approx_kl", kl)
            if ppo.target_kl is not None and kl > ppo.target_kl:
                stop = True
                break
        # The card table the auxiliary heads score from has gone stale.
        net.clear_cache()
    net.eval()
    out = {name: value / max(weight, 1e-9) for name, (value, weight) in totals.items()}
    out["optimizer_steps"] = steps
    if scaler.is_enabled():
        out["loss_scale"] = scaler.get_scale()
    return out
