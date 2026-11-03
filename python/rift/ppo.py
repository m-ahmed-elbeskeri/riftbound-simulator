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


def deck_targets(deck_rows, deck_counts, n_cards, device):
    """(rows, copies) of each opponent's list to a copies class per card of the table."""
    targets = np.zeros((len(deck_counts), n_cards), dtype=np.int64)
    at = np.repeat(np.arange(len(deck_counts)), deck_counts)
    targets[at, deck_rows[:, 0]] = np.minimum(deck_rows[:, 1], COPY_CLASSES - 1)
    return torch.from_numpy(targets).to(device)


class Aux:
    """Sums over a chunk, and how many there are in the whole minibatch, for one loss."""

    @staticmethod
    def battlefield(out, target):
        """The opponent's battlefield, on the decisions that have heard it (`target` above 0)."""
        has = target > 0
        # A battlefield the head may not name would cost infinity, and teach nothing.
        has = has & torch.isfinite(out["opp_battlefield"].gather(1, target.clamp(min=0).unsqueeze(1)).squeeze(1))
        if not has.any():
            return out["opp_battlefield"].new_zeros(()), 0, 0
        scores = out["opp_battlefield"][has].float()
        loss = F.cross_entropy(scores, target[has], reduction="sum")
        with torch.no_grad():
            right = (scores.argmax(-1) == target[has]).sum().item()
        return loss, right, has.sum().item()

    @staticmethod
    def next_action(out, verb, card):
        has_verb = verb >= 0
        has_card = card > 0
        verb_loss = F.cross_entropy(out["opp_next_verb"][has_verb], verb[has_verb], reduction="sum") if has_verb.any() else out["opp_next_verb"].sum() * 0.0
        card_loss = F.cross_entropy(out["opp_next_card"][has_card], card[has_card], reduction="sum") if has_card.any() else out["opp_next_card"].sum() * 0.0
        with torch.no_grad():
            right_verb = (out["opp_next_verb"][has_verb].argmax(-1) == verb[has_verb]).sum().item() if has_verb.any() else 0
            right_card = (out["opp_next_card"][has_card].argmax(-1) == card[has_card]).sum().item() if has_card.any() else 0
        return verb_loss, card_loss, right_verb, right_card, has_verb.sum().item(), has_card.sum().item()

    @staticmethod
    def hidden(out, truth, mask):
        scores = out["hidden"]
        rows = scores.shape[1]
        if rows == 0 or not mask.any():
            return scores.sum() * 0.0, 0, 0
        mask = mask[:, :rows]
        picked = scores[mask]
        target = truth[:, :rows, 0][mask].long()
        loss = F.cross_entropy(picked, target, reduction="sum")
        with torch.no_grad():
            right = (picked.argmax(-1) == target).sum().item()
        return loss, right, mask.sum().item()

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
            right = ((guess == targets) & in_list).sum().item()
        return per_game.sum() / 2, right, in_list.sum().item()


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


def update(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio=None):
    """Epochs of minibatches over a window, updating `net`. Returns the means. If
    `check_ratio` is a list, it gets the (ratios, carried) of the first minibatch before
    any step, which is what the test of the ratio reads."""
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
            kl_sum = 0.0
            for chunk in chunks_of(rows, sizes, ppo.chunk, ppo.train_tokens):
                arrays = store.take(chunk)
                t = to_tensors(arrays, device)
                at = position_of[chunk]
                old_logp = torch.from_numpy(f["logp"][chunk]).to(device)
                actions = torch.from_numpy(f["action"][chunk].astype(np.int64)).to(device)
                adv = torch.from_numpy(scaled[at]).to(device)
                match_row = torch.from_numpy(f["kind"][chunk] > 0).to(device)
                ret = torch.from_numpy(window.returns[at]).to(device)
                hidden_truth, hidden_mask = rollout.hidden.take(chunk)
                hidden_truth = torch.from_numpy(hidden_truth).to(device)
                hidden_mask = torch.from_numpy(hidden_mask).to(device)
                deck_rows, deck_counts = rollout.deck.select(chunk)
                targets = deck_targets(deck_rows, deck_counts, n_cards, device)
                verb = torch.from_numpy(f["opp_verb"][chunk].astype(np.int64)).to(device)
                card = torch.from_numpy(f["opp_card"][chunk].astype(np.int64)).to(device)
                with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                    # A batch with no match decision costs what it always did.
                    out = net(t, heads="all" if match_row.any() else "ppo", cut=True)
                    logp, entropy = masked_policy(out["policy"], actions)
                    ratio = torch.exp(logp - old_logp)
                    policy_rows = -torch.min(ratio * adv, ratio.clamp(1 - ppo.clip, 1 + ppo.clip) * adv)
                    policy_loss = policy_rows[~match_row].sum()
                    value_logit = out["value"].float()
                    value_loss = F.binary_cross_entropy_with_logits(value_logit[~match_row], ret[~match_row], reduction="sum")
                    match_policy_loss = match_value_loss = bf_loss = policy_rows.new_zeros(())
                    right_bf = n_bf = 0
                    if match_row.any():
                        match_policy_loss = policy_rows[match_row].sum()
                        match_logit = out["match_value"].float()
                        match_value_loss = F.binary_cross_entropy_with_logits(match_logit[match_row], ret[match_row], reduction="sum")
                        bf_target = torch.from_numpy(f["opp_bf"][chunk].astype(np.int64)).to(device)
                        bf_loss, right_bf, n_bf = Aux.battlefield(out, bf_target)
                    verb_loss, card_loss, right_verb, right_card, n_verb, n_card = Aux.next_action(out, verb, card)
                    hidden_loss, right_hidden, n_hidden = Aux.hidden(out, hidden_truth, hidden_mask)
                    deck_loss, right_deck, n_deck = Aux.deck(out, targets)
                    weight = len(picked)
                    loss = (policy_loss + match.policy_weight * match_policy_loss + ppo.value_weight * value_loss + match.value_weight * match_value_loss - entropy_weight * entropy.sum() + aux.opp_verb * verb_loss * weight / has_verb + aux.opp_card * card_loss * weight / has_card + aux.hidden * hidden_loss * weight / total_hidden + aux.opp_deck * deck_loss + match.opp_battlefield * bf_loss * weight / has_bf) / weight
                if check_ratio is not None and steps == 0:
                    check_ratio.append((ratio.detach().cpu().numpy(), f["carried"][chunk].copy()))
                scaler.scale(loss).backward()
                with torch.no_grad():
                    kl = (old_logp - logp).sum().item()
                    kl_sum += kl
                    add("clip_fraction", ((ratio - 1).abs() > ppo.clip).sum().item(), len(chunk))
                    legal = f["legal"][chunk] > 1
                    add("entropy", entropy.sum().item(), len(chunk))
                    if legal.any():
                        add("entropy_choices", entropy[torch.from_numpy(legal).to(device)].sum().item(), int(legal.sum()))
                    n_game = int((~match_row).sum().item())
                    add("policy_loss", policy_loss.item(), n_game)
                    add("value_loss", value_loss.item(), n_game)
                    add("value_accuracy_update", ((torch.sigmoid(value_logit[~match_row]) > 0.5) == (ret[~match_row] > 0.5)).sum().item(), n_game)
                    if match_row.any():
                        n_match = int(match_row.sum().item())
                        add("match_rows", n_match)
                        add("match_policy_loss", match_policy_loss.item(), n_match)
                        add("match_value_loss", match_value_loss.item(), n_match)
                        add("match_value_accuracy", ((torch.sigmoid(match_logit[match_row]) > 0.5) == (ret[match_row] > 0.5)).sum().item(), n_match)
                        add("match_clip_fraction", ((ratio[match_row] - 1).abs() > ppo.clip).sum().item(), n_match)
                        if n_bf:
                            add("opp_battlefield_loss", bf_loss.item(), n_bf)
                            add("opp_battlefield_accuracy", right_bf, n_bf)
                    add("opp_verb_loss", verb_loss.item(), n_verb)
                    add("opp_card_loss", card_loss.item(), n_card)
                    add("hidden_loss", hidden_loss.item(), n_hidden)
                    add("deck_loss", deck_loss.item(), len(chunk))
                    add("opp_verb_accuracy", right_verb, n_verb)
                    add("opp_card_accuracy", right_card, n_card)
                    add("hidden_accuracy", right_hidden, n_hidden)
                    add("deck_recall", right_deck, n_deck)
            if aux.side_task:
                with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                    side, _ = net.cards.side_task()
                scaler.scale(aux.side_task * side).backward()
                add("side_task_loss", side.item())
            scaler.unscale_(optimizer)
            norm = torch.nn.utils.clip_grad_norm_(net.parameters(), ppo.grad_clip)
            add("grad_norm", float(norm))
            scaler.step(optimizer)
            scaler.update()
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
    return out
