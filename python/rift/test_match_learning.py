"""The match decisions' learning in PPO (plan B8, 2026-11-09): the KL logged apart for game and match rows, the
match rows' own entropy bonus, per-kind policy weights, and the defaults leaving the trainer as it was.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_match_learning

The settings and the estimators need nothing; the rest is skipped without RB_PY_DLL. All on the CPU.
"""
import copy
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
from . import ppo as ppo_module
from .league import state_copy
from .test_match import match_config
from .test_ppo import DLL, trainer_at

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


if __name__ == "__main__":
    unittest.main()
