"""`ppo.update` against the update it replaced, which waited on the GPU for every number it
recorded: the same rollout and seed must give the same metrics and the same weights.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_update

`reference_update` is that update as it was, kept here only to be compared with. Skipped
without RB_PY_DLL; the CUDA test also without a GPU.
"""
import copy
import math
import tempfile
import unittest

import numpy as np
import torch
import torch.nn.functional as F

from . import ppo as ppo_module
from .ppo import chunks_of, clipped_policy_rows, deck_targets, floor_loss_scale, masked_policy, sizes_of, to_tensors
from .test_match import match_config
from .test_ppo import DLL, tiny_config, trainer_at


class ReferenceAux:
    @staticmethod
    def battlefield(out, target):
        has = target > 0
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
        scores = out["opp_deck"]
        losses = F.cross_entropy(scores.flatten(0, 1), targets.flatten(), reduction="none").view(targets.shape)
        in_list = targets > 0
        per_game = (losses * in_list).sum(1) / in_list.sum(1).clamp(min=1) + (losses * ~in_list).sum(1) / (~in_list).sum(1).clamp(min=1)
        with torch.no_grad():
            guess = scores.argmax(-1)
            right = ((guess == targets) & in_list).sum().item()
        return per_game.sum() / 2, right, in_list.sum().item()


def reference_update(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio=None):
    """`ppo.update` before the CPU was let run ahead of the GPU (2026-11-07), unchanged."""
    Aux = ReferenceAux
    ppo, aux, match = cfg.ppo, cfg.aux, cfg.match
    net.train()
    store = rollout.obs
    f = rollout.fields
    n_cards = net.cards.n_cards
    sizes = sizes_of(store, net.BOARD_TABLES)
    count = len(window.index)
    positions = np.arange(count)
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
                    out = net(t, heads="all" if match_row.any() else "ppo", cut=True)
                    logp, entropy = masked_policy(out["policy"], actions)
                    policy_rows, ratio = clipped_policy_rows(logp, old_logp, adv, ppo.clip, ppo.dual_clip)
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
                if not torch.isfinite(loss):
                    tally("nonfinite_chunks")
                    continue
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
                        kept = totals.setdefault("match_log_ratio_max", [0.0, 1.0])
                        kept[0] = max(kept[0], float((logp - old_logp)[match_row].abs().max()))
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
        net.clear_cache()
    net.eval()
    out = {name: value / max(weight, 1e-9) for name, (value, weight) in totals.items()}
    out["optimizer_steps"] = steps
    if scaler.is_enabled():
        out["loss_scale"] = scaler.get_scale()
    return out


def rollout_with(trainer, want_battlefield, windows=12):
    """Collect windows until one has match decisions to train on, with an answer for the
    battlefield head if `want_battlefield`. Returns that window, closed."""
    for _ in range(windows):
        trainer.collect()
        ppo_module.refresh_match_rows(trainer.net, trainer.rollout, trainer.rollout.match_rows_ending(), trainer.cfg.ppo.chunk, trainer.cfg.ppo.train_tokens, trainer.device, trainer.amp)
        window = trainer.rollout.close(1.0, 0.95)
        f = trainer.rollout.fields
        matched = f["kind"][window.index] > 0
        if not want_battlefield or (matched.any() and (f["opp_bf"][window.index] > 0).any()):
            return window
        trainer.rollout.next_window()
    raise AssertionError("no window had a battlefield decision with an answer")


def both_updates(trainer, window, device, amp):
    """The reference's metrics and weights, and this update's, from the same start."""
    state = copy.deepcopy(trainer.net.state_dict())
    optimizer = copy.deepcopy(trainer.optimizer.state_dict())
    scaler = copy.deepcopy(trainer.scaler.state_dict())
    results = []
    for fn in (reference_update, ppo_module.update):
        trainer.net.load_state_dict(state)
        trainer.optimizer.load_state_dict(optimizer)
        trainer.scaler.load_state_dict(scaler)
        torch.manual_seed(4)
        metrics = fn(trainer.net, trainer.optimizer, trainer.scaler, trainer.rollout, window, trainer.cfg, 0.01, np.random.default_rng(5), device, amp)
        results.append((metrics, copy.deepcopy(trainer.net.state_dict()), copy.deepcopy(trainer.optimizer.state_dict())))
    return results


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class SameUpdate(unittest.TestCase):
    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def check(self, results, rtol, atol, weights_exact):
        (old, old_net, old_opt), (new, new_net, new_opt) = results
        # Since 2026-11-09 the update logs its KL apart for game and match rows, by k3 (`ppo.kl_rows`), and the match
        # rows' entropy: `approx_kl` measures something else now (`rift.test_match_learning` tests it), and the rest
        # are new. Nothing else may change.
        new = {name: value for name, value in new.items() if not name.startswith(("match_approx_kl", "match_entropy"))}
        self.assertEqual(list(old), list(new), "the same metrics, in the same order")
        for name in old:
            if name == "approx_kl":
                continue
            self.assertTrue(math.isclose(old[name], new[name], rel_tol=rtol, abs_tol=atol), f"{name}: {old[name]} then, {new[name]} now")
        for key in old_net:
            if weights_exact:
                self.assertTrue(torch.equal(old_net[key], new_net[key]), key)
            else:
                torch.testing.assert_close(new_net[key], old_net[key], rtol=rtol, atol=atol, msg=key)
        # Adam moves only what had a gradient: the same parameters were stepped.
        self.assertEqual(sorted(old_opt["state"]), sorted(new_opt["state"]))

    def test_the_metrics_and_weights_are_the_old_updates(self):
        """On the CPU, deterministic: the same numbers, not merely close ones."""
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder, tiny_config(ppo=dict(steps_per_update=24, epochs=2, minibatches=3, chunk=5)))
            trainer.start()
            trainer.collect()
            window = trainer.rollout.close(1.0, 0.95)
            self.check(both_updates(trainer, window, "cpu", False), 1e-9, 1e-12, True)
            trainer.log.close()

    def test_with_match_decisions_and_the_battlefield_head(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder, match_config(ppo=dict(steps_per_update=64, chunk=6, minibatches=3), env=dict(games=12, bo3_share=1.0, decks=["irelia", "yi"])))
            trainer.start()
            window = rollout_with(trainer, want_battlefield=True)
            results = both_updates(trainer, window, "cpu", False)
            self.assertIn("opp_battlefield_loss", results[0][0])
            self.assertIn("match_log_ratio_max", results[0][0])
            self.check(results, 1e-9, 1e-12, True)
            trainer.log.close()

    @unittest.skipUnless(torch.cuda.is_available(), "needs a GPU")
    def test_on_the_gpu_with_float16(self):
        """CUDA is not deterministic, so this is close rather than equal: two runs of the old
        update differ by about as much."""
        with tempfile.TemporaryDirectory() as folder:
            cfg = match_config(device="cuda", deterministic=False, ppo=dict(steps_per_update=64, chunk=6, minibatches=3, amp=True), env=dict(games=12, bo3_share=1.0, decks=["irelia", "yi"]))
            trainer = trainer_at(folder, cfg)
            trainer.start()
            window = rollout_with(trainer, want_battlefield=True)
            results = both_updates(trainer, window, "cuda", True)
            self.check(results, 2e-2, 2e-3, False)
            trainer.log.close()


def reference_effects(encoder, packed):
    """`EffectEncoder.forward` as it was, taking rows by mask."""
    from .net import ID_BITS, ID_MASK

    present = (packed & ID_MASK).ne(0).any(1)
    used = (packed[present] & ID_MASK).ne(0).any(0).nonzero().max().item() + 1
    rows = packed[present][:, :used]
    ids = rows & ID_MASK
    mask = ids != 0
    x = encoder.token(ids) + encoder.depth(rows >> ID_BITS) + encoder.position(torch.arange(used))
    x = torch.cat([encoder.cls.expand(x.shape[0], 1, -1), x], 1)
    keep = torch.cat([torch.ones(x.shape[0], 1, dtype=torch.bool), mask], 1)
    y = encoder.body(x, src_key_padding_mask=~keep)
    mean = (y[:, 1:] * mask.unsqueeze(-1)).sum(1) / mask.sum(1, keepdim=True).clamp(min=1)
    vector = encoder.out(torch.cat([y[:, 0], mean], 1))
    out = vector.new_zeros(packed.shape[0], vector.shape[1])
    out[present] = vector
    return out


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class SameNetwork(unittest.TestCase):
    def test_rows_taken_by_index_read_as_by_mask(self):
        """The effect encoder finds its rows once and takes them by index (fewer waits for a
        GPU): the same vectors and gradients as by mask, padding rows and columns included."""
        from .net import NetConfig, RiftNet
        from .test_ppo import TINY_NET, rb_py

        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())
        torch.use_deterministic_algorithms(True)
        rb = rb_py()
        torch.manual_seed(6)
        net = RiftNet(rb.obs_schema(), rb.card_table(), NetConfig(**TINY_NET)).train()
        effects = net.cards.effects
        packed = torch.cat([effects[torch.randperm(len(effects))[:40]], torch.zeros(3, effects.shape[1], dtype=effects.dtype)])
        got = []
        for fn in (net.cards.effect, lambda rows: reference_effects(net.cards.effect, rows)):
            net.zero_grad()
            out = fn(packed)
            (out.square().sum()).backward()
            got.append((out.detach(), {n: p.grad.clone() for n, p in net.cards.effect.named_parameters() if p.grad is not None}))
        self.assertTrue(torch.equal(got[0][0], got[1][0]))
        self.assertEqual(sorted(got[0][1]), sorted(got[1][1]))
        for name in got[0][1]:
            self.assertTrue(torch.equal(got[0][1][name], got[1][1][name]), name)


if __name__ == "__main__":
    unittest.main()
