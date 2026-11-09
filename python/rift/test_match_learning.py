"""The match decisions' learning in PPO (plan B8, 2026-11-09): the KL logged apart for game and match rows, the
match rows' own entropy bonus, per-kind policy weights, and the defaults leaving the trainer as it was. And the
network's settings for the match rows' scores (`net.match_logit_cap`, `net.match_head`): off, the network and a run
as before, to the bit; on, the bound on the log-ratio, and the head's own weights.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_match_learning

The settings, the estimators and the cap's arithmetic need nothing; the rest is skipped without RB_PY_DLL. All on
the CPU.
"""
import copy
import io
import json
import math
import os
import tempfile
import unittest
from unittest import mock

import numpy as np
import torch

from . import checkpoint as checkpoint_module
from . import config as config_module
from . import net as net_module
from . import ppo as ppo_module
from .league import state_copy
from .test_match import match_config
from .test_ppo import DLL, TINY_NET, rb_py, trainer_at

#: Settings this change added to `match`, which a checkpoint from before has none of.
NEW_MATCH_KEYS = ("policy_weight_by_kind", "entropy", "entropy_final")
#: Updates of the whole-run tests: enough for some matches to end and be trained on.
UPDATES = 4


def logged_updates(folder):
    with open(os.path.join(folder, "log.jsonl"), encoding="utf-8") as f:
        return [json.loads(line) for line in f if '"type": "update"' in line]


class Settings(unittest.TestCase):
    def test_the_defaults_are_the_trainer_as_it_was(self):
        cfg = config_module.from_dict({})
        self.assertEqual((cfg.match.entropy, cfg.match.entropy_final, cfg.match.policy_weight), (None, None, 1.0))
        self.assertEqual(vars(cfg.match.policy_weight_by_kind), dict(battlefield=None, order=None, sideboard=None))
        self.assertIsNone(config_module.match_entropy_at(cfg.match, 10, 100), "the match rows share ppo.entropy")
        self.assertIsNone(config_module.match_kind_weights(cfg.match), "match.policy_weight on every kind")

    def test_the_match_entropy_schedule(self):
        match = config_module.from_dict(dict(match=dict(entropy=0.02, entropy_final=0.01))).match
        self.assertAlmostEqual(config_module.match_entropy_at(match, 0, 100), 0.02)
        self.assertAlmostEqual(config_module.match_entropy_at(match, 50, 100), 0.015)
        self.assertAlmostEqual(config_module.match_entropy_at(match, 100, 100), 0.01)
        self.assertAlmostEqual(config_module.match_entropy_at(match, 400, 100), 0.01)
        steady = config_module.from_dict(dict(match=dict(entropy=0.02))).match
        self.assertEqual([config_module.match_entropy_at(steady, u, 100) for u in (0, 50, 100)], [0.02] * 3, "no final: the same all run")
        self.assertEqual(config_module.match_entropy_at(config_module.from_dict(dict(match=dict(entropy=0))).match, 5, 10), 0.0)

    def test_per_kind_weights(self):
        match = config_module.from_dict(dict(match=dict(policy_weight=0.25, policy_weight_by_kind=dict(battlefield=0.5)))).match
        weights = config_module.match_kind_weights(match)
        self.assertEqual([weights[config_module.MATCH_KINDS[k]] for k in ("sideboard", "battlefield", "order")], [0.25, 0.5, 0.25])

    def test_bad_values_are_refused(self):
        for match in (dict(entropy=-0.1), dict(entropy=True), dict(entropy="some"), dict(entropy=0.1, entropy_final=-1), dict(entropy_final=0.01), dict(policy_weight_by_kind=dict(order=-1)), dict(policy_weight_by_kind=dict(order=False))):
            with self.assertRaises(ValueError, msg=repr(match)):
                config_module.from_dict(dict(match=match))
        with self.assertRaises(ValueError):
            config_module.from_dict(dict(match=dict(policy_weight_by_kind=dict(mulligan=1.0))))


class Estimators(unittest.TestCase):
    def test_the_kl_split_on_a_batch_with_one_extreme_match_row(self):
        """As the second rented run's updates: many game rows a little moved, and one match row moved by e^300 either
        way. Over all rows the old estimator's sign and size are the match row's; apart, the game rows' KL is theirs."""
        rng = np.random.default_rng(1)
        n = 400
        old = torch.from_numpy(rng.uniform(-3, -0.1, n + 1)).float()
        new = old + torch.from_numpy(rng.normal(0, 0.01, n + 1)).float()
        game_rows, match_rows = torch.arange(n), torch.tensor([n])
        alone = ppo_module.kl_rows(new[game_rows], old[game_rows]).mean().item()
        for shift in (300.0, -300.0):
            moved = new.clone()
            moved[n] = old[n] + shift
            k3 = ppo_module.kl_rows(moved, old)
            self.assertTrue((k3 >= 0).all())
            self.assertEqual(k3[game_rows].mean().item(), alone, "the match row changes nothing of the game rows' KL")
            self.assertLess(alone, 1e-4)
            # The match row's own: capped at e^20 above, linear below.
            expected = math.expm1(ppo_module.LOG_RATIO_CAP) - ppo_module.LOG_RATIO_CAP if shift > 0 else math.expm1(shift) - shift
            self.assertAlmostEqual(k3[match_rows].mean().item(), expected, delta=expected * 1e-6)
            # What `approx_kl` was: the mean of log(old / new) over every row, the match row's alone in all but name.
            before = (old - moved).mean().item()
            self.assertAlmostEqual(before, -shift / (n + 1), delta=0.01)

    def test_k3_is_never_negative_and_second_order_near_one(self):
        log_ratio = torch.linspace(-50, 50, 2001, dtype=torch.float64)
        k3 = ppo_module.kl_rows(log_ratio, torch.zeros_like(log_ratio))
        self.assertTrue((k3 >= 0).all())
        self.assertEqual(ppo_module.kl_rows(torch.tensor([-1.5]), torch.tensor([-1.5])).item(), 0.0)
        small = torch.tensor([1e-3, -1e-3], dtype=torch.float64)
        np.testing.assert_allclose(ppo_module.kl_rows(small, torch.zeros(2)).numpy(), (small**2 / 2).numpy(), rtol=1e-3)

    def test_the_match_entropy_reaches_only_match_rows(self):
        torch.manual_seed(2)
        logits = torch.randn(6, 5)
        logits[1, 3:] = -math.inf
        logits[5, 2:] = -math.inf
        game_rows, match_rows = torch.tensor([0, 1, 2, 3]), torch.tensor([4, 5])

        def gradient(entropy_weight, match_entropy):
            x = logits.clone().requires_grad_(True)
            _, entropy = ppo_module.masked_policy(x)
            ppo_module.entropy_bonus(entropy, game_rows, match_rows, entropy_weight, match_entropy).backward()
            return x.grad.abs().sum(1)

        self.assertEqual(gradient(0.0, 1.0)[game_rows].tolist(), [0.0] * 4)
        self.assertTrue((gradient(0.0, 1.0)[match_rows] > 0).all())
        self.assertEqual(gradient(1.0, 0.0)[match_rows].tolist(), [0.0] * 2, "ppo.entropy is the game rows' alone")
        self.assertTrue((gradient(1.0, 0.0)[game_rows] > 0).all())
        self.assertTrue((gradient(1.0, None) > 0).all(), "null: ppo.entropy on every row, as it was")
        _, entropy = ppo_module.masked_policy(logits)
        self.assertTrue(torch.equal(ppo_module.entropy_bonus(entropy, game_rows, match_rows, 0.01, None), 0.01 * entropy.sum()))


def window_with_match_rows(trainer):
    from .test_update import rollout_with

    return rollout_with(trainer, want_battlefield=True)


def one_step(trainer):
    """One minibatch, one epoch: every row's KL is read before the optimizer's only step."""
    cfg = copy.deepcopy(trainer.cfg)
    cfg.ppo.epochs = cfg.ppo.minibatches = 1
    return cfg


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Update(unittest.TestCase):
    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def trainer(self, **sections):
        """A started trainer in a folder of its own, its log closed and the folder removed after the test, in that
        order, whatever the test did."""
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        env = dict(games=12, bo3_share=1.0, decks=["irelia", "yi"])
        env.update(sections.pop("env", {}))
        ppo = dict(steps_per_update=64, chunk=6, minibatches=3)
        ppo.update(sections.pop("ppo", {}))
        t = trainer_at(folder.name, match_config(env=env, ppo=ppo, **sections))
        self.addCleanup(t.log.close)
        t.start()
        return t

    def run_update(self, t, state, window, cfg=None, entropy_weight=0.01, match_entropy=None):
        net, optimizer = state
        t.net.load_state_dict(net)
        t.optimizer.load_state_dict(optimizer)
        torch.manual_seed(4)
        return ppo_module.update(t.net, t.optimizer, t.scaler, t.rollout, window, cfg or t.cfg, entropy_weight, np.random.default_rng(5), "cpu", False, match_entropy=match_entropy)

    def test_the_kl_split_in_an_update(self):
        """One match row's old log-probability moved by 300: the match rows' KL reads it, the game rows' does not move."""
        t = self.trainer()
        window = window_with_match_rows(t)
        state = (copy.deepcopy(t.net.state_dict()), copy.deepcopy(t.optimizer.state_dict()))
        cfg = one_step(t)
        plain = self.run_update(t, state, window, cfg)
        f = t.rollout.fields
        match_rows = window.index[f["kind"][window.index] > 0]
        self.assertGreater(len(match_rows), 0)
        for key in ("approx_kl", "match_approx_kl", "match_entropy"):
            self.assertGreaterEqual(plain[key], 0.0, key)
        self.assertLess(plain["approx_kl"], 1e-4, "a fresh window: the ratio is one")
        self.assertLess(plain["match_approx_kl"], 1e-4, "refreshed: so is theirs")
        row = match_rows[0]
        kind = {v: k for k, v in config_module.MATCH_KINDS.items()}[int(f["kind"][row])]
        f["logp"][row] -= 300.0
        moved = self.run_update(t, state, window, cfg)
        self.assertEqual(moved["approx_kl"], plain["approx_kl"], "the game rows' KL is theirs alone")
        extreme = math.expm1(ppo_module.LOG_RATIO_CAP) - ppo_module.LOG_RATIO_CAP
        self.assertGreater(moved["match_approx_kl"], 0.99 * extreme / len(match_rows))
        self.assertGreater(moved[f"match_approx_kl_{kind}"], moved["match_approx_kl"] * 0.99)
        self.assertGreaterEqual(moved["match_log_ratio_max"], 299)

    def test_the_match_entropy_reaches_only_the_match_rows_gradient(self):
        """The gradient on the policy's logits, row by row, in the forward pass before any step: changing the match
        entropy changes the match rows' alone, and changing `ppo.entropy` the game rows' alone, unless the match rows
        share it (null)."""
        t = self.trainer()
        window = window_with_match_rows(t)
        state = (copy.deepcopy(t.net.state_dict()), copy.deepcopy(t.optimizer.state_dict()))
        cfg = one_step(t)
        real_arrays, real_forward = ppo_module.chunk_arrays, t.net.forward

        def gradients(entropy_weight, match_entropy):
            seen, rows = [], []

            def arrays(*args, **kwargs):
                out = real_arrays(*args, **kwargs)
                rows.append((out[1]["game_rows"], out[1]["match_rows"]))
                return out

            def forward(*args, **kwargs):
                out = real_forward(*args, **kwargs)
                at = len(seen)
                seen.append(None)
                out["policy"].register_hook(lambda grad: seen.__setitem__(at, grad.detach().clone()))
                return out

            t.net.forward = forward
            try:
                with mock.patch.object(ppo_module, "chunk_arrays", arrays):
                    self.run_update(t, state, window, cfg, entropy_weight, match_entropy)
            finally:
                del t.net.forward
            return list(zip(seen, rows))

        def compare(one, two):
            """For game and for match rows: whether any gradient differs."""
            differs = dict(game=False, match=False)
            self.assertEqual(len(one), len(two))
            for (a, (game, match)), (b, _) in zip(one, two):
                for name, part in (("game", game), ("match", match)):
                    if len(part):
                        differs[name] |= not torch.equal(a[part], b[part])
            return differs

        self.assertEqual(compare(gradients(0.01, 0.0), gradients(0.01, 0.5)), dict(game=False, match=True))
        self.assertEqual(compare(gradients(0.0, 0.0), gradients(0.5, 0.0)), dict(game=True, match=False))
        self.assertEqual(compare(gradients(0.0, None), gradients(0.5, None)), dict(game=True, match=True))

    def test_per_kind_weights_equal_to_the_default_change_nothing(self):
        t = self.trainer()
        window = window_with_match_rows(t)
        state = (copy.deepcopy(t.net.state_dict()), copy.deepcopy(t.optimizer.state_dict()))
        self.run_update(t, state, window)
        default = state_copy(t.net)
        for by_kind, same in ((dict(battlefield=1.0, order=1.0, sideboard=1.0), True), (dict(battlefield=0.0), False)):
            cfg = copy.deepcopy(t.cfg)
            cfg.match.policy_weight_by_kind = config_module._namespace({**dict(battlefield=None, order=None, sideboard=None), **by_kind})
            self.run_update(t, state, window, cfg)
            weighted = state_copy(t.net)
            self.assertEqual(all(torch.equal(default[k], weighted[k]) for k in default), same, by_kind)


def reference_run(trainer, updates):
    """`updates` updates with `test_update.reference_update`, the update as it was before 2026-11-07, which
    `rift.test_update` holds the update of today to, weights bit for bit."""
    from .test_update import reference_update

    def update(*args, match_entropy=None, **kwargs):
        assert match_entropy is None, "the defaults give the match rows no entropy weight of their own"
        return reference_update(*args, **kwargs)

    with mock.patch.object(ppo_module, "update", update):
        for _ in range(updates):
            trainer.one_update()


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Defaults(unittest.TestCase):
    """With the new settings at their defaults the trainer is as it was, bit for bit, plain and overlapped."""

    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def test_a_small_run_trains_as_before(self):
        for overlap in (dict(), dict(overlap=True, overlap_clip="proximal")):
            with self.subTest(**overlap), tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
                # Short matches, so that some end and are trained on within the run.
                cfg = match_config(ppo=dict(steps_per_update=64, **overlap), env=dict(games=12, bo3_share=0.25, decks=["irelia", "yi"]))
                now = trainer_at(a, cfg)
                try:
                    now.start()
                    for _ in range(UPDATES):
                        now.one_update()
                finally:
                    now.log.close()
                before = trainer_at(b, cfg)
                try:
                    before.start()
                    reference_run(before, UPDATES)
                finally:
                    before.log.close()
                mine, theirs = state_copy(now.net), state_copy(before.net)
                for key in mine:
                    self.assertTrue(torch.equal(mine[key], theirs[key]), key)
                self.assertEqual(now.totals, before.totals)
                records = logged_updates(a)
                self.assertTrue(any("match_approx_kl" in r for r in records), "match rows were trained on")
                self.assertTrue(all("match_entropy_weight" not in r for r in records))
                self.assertTrue(all(r["approx_kl"] >= 0 for r in records))


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Resuming(unittest.TestCase):
    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def test_a_checkpoint_from_before_resumes_as_the_run_that_did_not_stop(self):
        """Its config has none of the new keys. Under the defaults it goes on exactly as the run that did not stop; a
        config that gives the match rows their own entropy resumes from it too, since `match` is not compared."""
        cfg = match_config(run=dict(updates=4), env=dict(bo3_share=1.0, decks=["irelia", "yi"]))
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            whole = trainer_at(a, cfg)
            whole.start()
            whole.run()
            one = trainer_at(b, cfg)
            one.start()
            for _ in range(2):
                one.one_update()
            one.save_checkpoint()
            one.log.close()
            state = checkpoint_module.load_file(os.path.join(b, "latest.pt"))
            for key in NEW_MATCH_KEYS:
                del state["config"]["match"][key]
            old = os.path.join(b, "old.pt")
            checkpoint_module.atomic_save(state, old)
            two = trainer_at(b, cfg)
            two.resume(old)
            two.run()
            mine, theirs = state_copy(whole.net), state_copy(two.net)
            for key in mine:
                self.assertTrue(torch.equal(mine[key], theirs[key]), key)
            self.assertEqual(whole.totals, two.totals)
            entropic = trainer_at(b, match_config(run=dict(updates=3), env=dict(bo3_share=1.0, decks=["irelia", "yi"]), match=dict(entropy=0.05)))
            entropic.resume(old)
            entropic.run()
            self.assertEqual(entropic.update, 3)
            self.assertAlmostEqual(logged_updates(b)[-1]["match_entropy_weight"], 0.05)
            # And a new run starting from its network, as cloud-next.yaml does from the second run's.
            with tempfile.TemporaryDirectory() as c:
                fresh = trainer_at(c, match_config(init_from=old, match=dict(entropy=0.02)))
                fresh.start()
                self.assertTrue(all(torch.equal(v, state["net"][k]) for k, v in state_copy(fresh.net).items()))
                fresh.log.close()

    def test_a_run_with_the_match_entropy_resumes_bit_for_bit(self):
        cfg = match_config(run=dict(updates=UPDATES), ppo=dict(steps_per_update=64), env=dict(games=12, bo3_share=0.25, decks=["irelia", "yi"]), match=dict(entropy=0.05, entropy_final=0.01, policy_weight_by_kind=dict(order=0.5)))
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            whole = trainer_at(a, cfg)
            whole.start()
            whole.run()
            one = trainer_at(b, cfg)
            one.start()
            for _ in range(2):
                one.one_update()
            one.save_checkpoint()
            one.log.close()
            two = trainer_at(b, cfg)
            two.resume(os.path.join(b, "latest.pt"))
            two.run()
            mine, theirs = state_copy(whole.net), state_copy(two.net)
            for key in mine:
                self.assertTrue(torch.equal(mine[key], theirs[key]), key)
            records = logged_updates(a)
            self.assertEqual([round(r["match_entropy_weight"], 6) for r in records], [0.05, 0.04, 0.03, 0.02])
            matched = [r for r in records if "match_approx_kl" in r]
            self.assertTrue(matched)
            for r in matched:
                self.assertGreaterEqual(r["match_approx_kl"], 0)
                self.assertGreater(r["match_entropy"], 0)


def reference_score_actions(self, obs, out, keep, layout, pooled):
    """`RiftNet.score_actions` as it was before `NetConfig.match_logit_cap` (2026-11-09), kept here only to be
    compared with: with the cap off the network must score every row exactly as this does."""
    mask = obs["action_mask"]
    rows = max(1, self._rows_used(mask))
    x = obs["action"][:, :rows]
    mask = mask[:, :rows]
    q = self.action_reader(x, self.cards)
    batch = torch.arange(x.shape[0], device=x.device).unsqueeze(1)
    for column, proj in zip(self.action_refs, self.ref_proj):
        where = self._pointers(x[..., column], layout, x.device)
        got = where >= 0
        if got.any():
            picked = proj(out[batch, where.clamp(min=0)])
            q = q + picked * got.unsqueeze(-1)
    slot = x[..., self.dest_slot].long()
    bf_start, bf_rows = layout["battlefield"]
    if bf_rows:
        at = bf_start + (slot - 1).clamp(0, bf_rows - 1)
        q = q + self.dest_proj(out[batch, at]) * (slot > 0).unsqueeze(-1)
    leads_to = None
    if self.after is not None:
        leads_to = self.after(obs, rows, self._rows_used(obs["after_card_mask"]), out, layout, self._pointers, self.cards)
        q = q + leads_to
    q = self.action_board(q, out, ~keep)
    reads = [q, pooled[:, : self.cfg.width].unsqueeze(1).expand_as(q)]
    if leads_to is not None:
        reads.append(leads_to)
    logits = self.policy(torch.cat(reads, -1)).squeeze(-1)
    logits = logits + self.side_done_bias * (x[..., self.verb_column] == self.verb_done)
    return logits.masked_fill(~mask, float("-inf"))


class CapBound(unittest.TestCase):
    """`net.match_logit_cap`'s arithmetic, with no network: scores held in (-cap, cap) move no log-probability by
    more than `match_log_ratio_bound`, whatever the scores were before the cap."""

    def test_the_bound(self):
        for cap in (1.0, 3.0, 5.0, 8.0):
            self.assertAlmostEqual(net_module.match_log_ratio_bound(cap, 2), 2 * cap, places=9, msg="two options: exactly 2 x cap")
            for n in (3, 12, 96):
                bound = net_module.match_log_ratio_bound(cap, n)
                self.assertGreater(bound, 2 * cap)
                self.assertLess(bound, 2 * cap + math.log(n - 1))

    def test_no_scores_inside_the_cap_move_a_log_probability_past_it(self):
        torch.manual_seed(7)
        for cap in (2.0, 5.0):
            for n in (2, 3, 12):
                # Scores before the cap of the size the trained network gives its match rows, and the extremes.
                before, after = torch.randn(4000, n) * 300, torch.randn(4000, n) * 300
                before[0], after[0] = cap * 40, -cap * 40
                before[0, 0], after[0, 0] = -cap * 40, cap * 40
                every = torch.ones(4000, n, dtype=torch.bool)
                a = torch.log_softmax(net_module.cap_match_logits(before, every, cap, every), -1)
                b = torch.log_softmax(net_module.cap_match_logits(after, every, cap, every), -1)
                moved = (a - b).abs().max().item()
                bound = net_module.match_log_ratio_bound(cap, n)
                self.assertLessEqual(moved, bound + 1e-4, (cap, n))
                self.assertGreater(moved, bound - 1e-3, "the extremes reach it")

    def test_only_match_rows_are_capped_about_their_legal_options_mean(self):
        torch.manual_seed(8)
        logits = torch.randn(5, 7) * 50
        is_match = torch.zeros(5, 7, dtype=torch.bool)
        is_match[1:3] = True
        legal = torch.ones(5, 7, dtype=torch.bool)
        legal[2, 4:] = False
        capped = net_module.cap_match_logits(logits, is_match, 3.0, legal)
        self.assertTrue(torch.equal(capped[~is_match], logits[~is_match]), "game rows to the bit")
        for row, options in ((1, 7), (2, 4)):
            mean = logits[row, :options].mean()
            self.assertTrue(torch.allclose(capped[row], 3.0 * torch.tanh((logits[row] - mean) / 3.0), atol=1e-6), row)
            self.assertTrue((capped[row].abs() <= 3.0).all())
        # A score every option shares changes nothing, as it changes nothing in the softmax: uncentred, scores all
        # far past the cap would come out equal, the decision uniform.
        shifted = net_module.cap_match_logits(logits + 150.0, is_match, 3.0, legal)
        self.assertTrue(torch.allclose(shifted[is_match], capped[is_match], atol=1e-4))


def scale_policy_head(net, factor):
    """A network made "trained-like" in one respect: the policy's last layer `factor` times larger, so its scores run
    to the hundreds and any change of the trunk moves them by that much more, as the trained network's match rows
    do (plan/STATUS.md, "Match decisions: the drag on their scores")."""
    with torch.no_grad():
        net.policy[-1].weight.mul_(factor)
        net.policy[-1].bias.mul_(factor)


class MatchRowsCase(unittest.TestCase):
    """What the tests of the match rows' scoring share: a started trainer on best-of-threes, and a batch of match and
    game rows."""

    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def trainer(self, cap=None, head=False, **sections):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        overrides = dict(TINY_NET, name_dropout=0.15)
        if cap is not None:
            overrides["match_logit_cap"] = cap
        if head:
            overrides["match_head"] = True
        env = dict(games=12, bo3_share=1.0, decks=["irelia", "yi"])
        env.update(sections.pop("env", {}))
        ppo = dict(steps_per_update=64, chunk=6, minibatches=3)
        ppo.update(sections.pop("ppo", {}))
        t = trainer_at(folder.name, match_config(env=env, ppo=ppo, net=dict(preset="small", overrides=overrides), **sections))
        self.addCleanup(t.log.close)
        t.start()
        return t

    @staticmethod
    def mixed_batch(t, window):
        """Every match row of the window and as many game rows, as the tensors a training pass reads."""
        f = t.rollout.fields
        index = np.asarray(window.index)
        match_rows = index[f["kind"][index] > 0]
        game_rows = index[f["kind"][index] == 0][: max(8, len(match_rows))]
        rows = np.concatenate([match_rows, game_rows])
        return ppo_module.to_tensors(t.rollout.obs.take(rows), "cpu"), len(match_rows)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class LogitCap(MatchRowsCase):
    """`net.match_logit_cap` in the network and in PPO: off, the network and a run are what they were, to the bit;
    on, the match rows' scores alone are capped, a checkpoint loads either way, and no update moves a match row's
    log-probability past `match_log_ratio_bound`."""

    def test_off_the_network_scores_as_it_did(self):
        t = self.trainer()
        self.assertIsNone(t.net.cfg.match_logit_cap)
        obs, n_match = self.mixed_batch(t, window_with_match_rows(t))
        self.assertGreater(n_match, 0)
        for training in (False, True):
            t.net.train(training)
            with torch.no_grad():
                torch.manual_seed(3)
                now = t.net(obs, heads="all", cut=True)
                with mock.patch.object(net_module.RiftNet, "score_actions", reference_score_actions):
                    torch.manual_seed(3)
                    before = t.net(obs, heads="all", cut=True)
            for key in now:
                self.assertTrue(torch.equal(now[key], before[key]), (training, key))
        t.net.eval()

    def test_on_it_caps_the_match_rows_alone(self):
        t = self.trainer()
        obs, n_match = self.mixed_batch(t, window_with_match_rows(t))
        scale_policy_head(t.net, 200.0)
        with torch.no_grad():
            plain = t.net(obs, heads="all", cut=True)
        verb = obs["action"][:, : plain["policy"].shape[1], t.net.verb_column].long()
        is_match = t.net.match_verb[verb]
        legal = torch.isfinite(plain["policy"])
        self.assertTrue(is_match[:n_match][legal[:n_match]].all(), "a match decision's options are all match verbs")
        self.assertFalse(is_match[n_match:][legal[n_match:]].any(), "and a game decision's none")
        self.assertGreater(plain["policy"][:n_match][legal[:n_match]].abs().max().item(), 5.0, "scores past the cap to cap")
        t.net.cfg.match_logit_cap = 2.5
        with torch.no_grad():
            capped = t.net(obs, heads="all", cut=True)
        self.assertTrue(torch.equal(capped["policy"][n_match:], plain["policy"][n_match:]), "game rows to the bit")
        scores = plain["policy"][:n_match]
        mean = torch.where(legal[:n_match], scores, 0.0).sum(1, keepdim=True) / legal[:n_match].sum(1, keepdim=True)
        want = 2.5 * torch.tanh((scores - mean) / 2.5)
        self.assertTrue(torch.allclose(capped["policy"][:n_match][legal[:n_match]], want[legal[:n_match]], atol=1e-5))
        self.assertTrue((capped["policy"][:n_match][legal[:n_match]].abs() <= 2.5).all())
        self.assertTrue(torch.equal(torch.isfinite(capped["policy"]), legal), "the same options legal")
        for key in plain:
            if key != "policy":
                self.assertTrue(torch.equal(plain[key], capped[key]), key)

    def test_it_adds_no_weight_and_a_checkpoint_loads_either_way(self):
        t, capped = self.trainer(), self.trainer(cap=4.0)
        self.assertEqual(capped.net.cfg.match_logit_cap, 4.0)
        self.assertEqual(list(t.net.state_dict()), list(capped.net.state_dict()))
        capped.net.load_state_dict(t.net.state_dict())
        t.net.load_state_dict(capped.net.state_dict())
        rb = rb_py()
        for cap in (0.0, -1.0, True, "5"):
            with self.assertRaises(ValueError, msg=repr(cap)):
                net_module.RiftNet(rb.obs_schema(), rb.card_table(), net_module.NetConfig(**TINY_NET, match_logit_cap=cap))

    def test_a_small_run_trains_as_before(self):
        """The defaults: a run with the cap off trains exactly as a run whose network scores as it did before it."""
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            cfg = match_config(ppo=dict(steps_per_update=64), env=dict(games=12, bo3_share=0.25, decks=["irelia", "yi"]))
            now = trainer_at(a, cfg)
            try:
                now.start()
                for _ in range(UPDATES):
                    now.one_update()
            finally:
                now.log.close()
            with mock.patch.object(net_module.RiftNet, "score_actions", reference_score_actions):
                before = trainer_at(b, cfg)
                try:
                    before.start()
                    for _ in range(UPDATES):
                        before.one_update()
                finally:
                    before.log.close()
            mine, theirs = state_copy(now.net), state_copy(before.net)
            for key in mine:
                self.assertTrue(torch.equal(mine[key], theirs[key]), key)
            self.assertEqual(now.totals, before.totals)
            self.assertTrue(any("match_approx_kl" in r for r in logged_updates(a)), "match rows were trained on")

    def test_no_update_moves_a_match_row_past_the_bound(self):
        """The probe of plan/STATUS.md on a tiny network made trained-like (`scale_policy_head`) and trained hard: an
        update drags its match rows' log-probabilities far past `match_log_ratio_bound` without the cap, and with it
        never past the bound, on any row, within the update or after it."""
        cap = 2.0
        worst = {}
        for capped in (False, True):
            t = self.trainer(cap=cap if capped else None, ppo=dict(lr=3.0e-3, lr_warmup_updates=0, epochs=3))
            scale_policy_head(t.net, 300.0)
            window = window_with_match_rows(t)
            f = t.rollout.fields
            index = np.asarray(window.index)
            match_rows = index[f["kind"][index] > 0]
            self.assertGreater(len(match_rows), 0)
            options = f["legal"][match_rows]
            bounds = np.array([net_module.match_log_ratio_bound(cap, int(n)) for n in options])
            for group in t.optimizer.param_groups:
                group["lr"] = 3.0e-3
            metrics = ppo_module.update(t.net, t.optimizer, t.scaler, t.rollout, window, t.cfg, 0.01, np.random.default_rng(5), "cpu", False)
            with torch.no_grad():
                out = t.net(ppo_module.to_tensors(t.rollout.obs.take(match_rows), "cpu"), heads="all", cut=True)
                logp, _ = ppo_module.masked_policy(out["policy"], torch.from_numpy(f["action"][match_rows].astype(np.int64)))
            moved = np.abs(logp.numpy().astype(np.float64) - f["logp"][match_rows])
            worst[capped] = (metrics["match_log_ratio_max"], moved, bounds)
        within, after_it, bounds = worst[False]
        self.assertGreater(max(within, after_it.max()), bounds.max(), "without the cap the update drags them past it")
        within, after_it, bounds = worst[True]
        self.assertLessEqual(within, bounds.max() + 1e-3, "within the update")
        self.assertTrue((after_it <= bounds + 1e-3).all(), "after it, row by row")
        self.assertLess(bounds.max(), 2 * cap + math.log(int(f["legal"][match_rows].max())))


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class MatchHead(MatchRowsCase):
    """`net.match_head`: the match rows scored by a head of their own, which a checkpoint without it gives fresh and
    which game rows never train."""

    def test_it_scores_the_match_rows_alone(self):
        t = self.trainer(head=True)
        self.assertIsNone(self.trainer().net.match_policy, "off, there is none")
        obs, n_match = self.mixed_batch(t, window_with_match_rows(t))
        head = t.net.match_policy
        with torch.no_grad():
            own = t.net(obs, heads="all", cut=True)
            t.net.match_policy = None
            shared = t.net(obs, heads="all", cut=True)
            t.net.match_policy = head
        legal = torch.isfinite(own["policy"])
        self.assertTrue(torch.equal(legal, torch.isfinite(shared["policy"])))
        self.assertTrue(torch.equal(own["policy"][n_match:], shared["policy"][n_match:]), "game rows: the shared head's, to the bit")
        mine, theirs = own["policy"][:n_match][legal[:n_match]], shared["policy"][:n_match][legal[:n_match]]
        self.assertFalse(torch.equal(mine, theirs), "match rows: their own head's")
        for key in own:
            if key != "policy":
                self.assertTrue(torch.equal(own[key], shared[key]), key)
        # With the cap as well, the cap is on the own head's scores.
        t.net.cfg.match_logit_cap = 0.05
        with torch.no_grad():
            capped = t.net(obs, heads="all", cut=True)
        self.assertTrue(torch.equal(capped["policy"][n_match:], own["policy"][n_match:]))
        scores = own["policy"][:n_match]
        mean = torch.where(legal[:n_match], scores, 0.0).sum(1, keepdim=True) / legal[:n_match].sum(1, keepdim=True)
        want = 0.05 * torch.tanh((scores - mean) / 0.05)
        self.assertTrue(torch.allclose(capped["policy"][:n_match][legal[:n_match]], want[legal[:n_match]], atol=1e-6))

    def test_a_checkpoint_without_it_loads_with_the_head_fresh(self):
        plain, headed = self.trainer(), self.trainer(head=True)
        fresh = {k: v.clone() for k, v in headed.net.match_policy.state_dict().items()}
        before = state_copy(plain.net)
        checkpoint_module.load_network(headed.net, before)
        mine = state_copy(headed.net)
        for key, value in before.items():
            self.assertTrue(torch.equal(mine[key], value), key)
        for key, value in headed.net.match_policy.state_dict().items():
            self.assertTrue(torch.equal(value, fresh[key]), key)
        self.assertEqual(sorted(set(mine) - set(before)), sorted(f"match_policy.{k}" for k in fresh))
        # The other way, a network without it drops the checkpoint's head, and says so.
        with mock.patch("sys.stderr", new_callable=io.StringIO) as said:
            checkpoint_module.load_network(plain.net, mine)
        self.assertIn("match_head", said.getvalue())
        for key, value in state_copy(plain.net).items():
            self.assertTrue(torch.equal(value, mine[key]), key)
        # A new run from a checkpoint without it, as the next rented run starts from the second one's network.
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "plain.pt")
            checkpoint_module.atomic_save(dict(identity=plain.identity, net=before), path)
            started = self.trainer(head=True, init_from=path)
            for key, value in before.items():
                self.assertTrue(torch.equal(started.net.state_dict()[key], value), key)

    def test_game_rows_do_not_train_it(self):
        t = self.trainer(head=True)
        obs, n_match = self.mixed_batch(t, window_with_match_rows(t))
        t.net.train()
        for rows, trains in ((slice(n_match, None), False), (slice(0, n_match), True)):
            t.net.zero_grad(set_to_none=True)
            _, entropy = ppo_module.masked_policy(t.net(obs, heads="all", cut=True)["policy"][rows])
            entropy.sum().backward()
            grads = [p.grad for p in t.net.match_policy.parameters()]
            moved = any(g is not None and bool(g.abs().sum() > 0) for g in grads)
            self.assertEqual(moved, trains, "game rows" if not trains else "match rows")
        t.net.eval()


if __name__ == "__main__":
    unittest.main()
