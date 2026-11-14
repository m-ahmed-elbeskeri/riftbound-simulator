"""`ppo.logit_spread_penalty`: the penalty on game moves' scores far from their decision's mean (`ppo.logit_spread`).

    cd python
    python -m unittest rift.test_logit_spread
"""
import copy
import os
import tempfile
import unittest

import numpy as np
import torch

from .ppo import logit_spread_penalty


class LogitSpread(unittest.TestCase):
    def test_nothing_within_the_margin(self):
        scores = torch.tensor([[1.0, -2.0, 3.0, float("-inf")], [0.0, 0.0, float("-inf"), float("-inf")]])
        self.assertEqual(float(logit_spread_penalty(scores, torch.tensor([0, 1]), 5.0)), 0.0)

    def test_the_squared_excess_averaged_over_legal_moves(self):
        # Mean 0; |score| 20 and 20 past a margin of 15 by 5 each, the 0 not: (25 + 25 + 0) / 3.
        scores = torch.tensor([[20.0, -20.0, 0.0, float("-inf")]])
        self.assertAlmostEqual(float(logit_spread_penalty(scores, torch.tensor([0]), 15.0)), 50.0 / 3.0, places=5)

    def test_only_the_rows_asked_for(self):
        scores = torch.tensor([[20.0, -20.0, 0.0], [100.0, -100.0, 0.0]])
        one = float(logit_spread_penalty(scores, torch.tensor([0]), 15.0))
        both = float(logit_spread_penalty(scores, torch.tensor([0, 1]), 15.0))
        self.assertAlmostEqual(one, 50.0 / 3.0, places=4)
        self.assertAlmostEqual(both - one, 2 * 85.0**2 / 3.0, places=2)

    def test_a_single_legal_move_or_no_rows(self):
        scores = torch.tensor([[500.0, float("-inf")]])
        self.assertEqual(float(logit_spread_penalty(scores, torch.tensor([0]), 15.0)), 0.0)
        self.assertEqual(float(logit_spread_penalty(scores, torch.tensor([], dtype=torch.int64), 15.0)), 0.0)

    def test_the_gradient_pulls_the_far_moves_in_and_leaves_the_rest(self):
        scores = torch.tensor([[40.0, -40.0, 1.0, -1.0]], requires_grad=True)
        logit_spread_penalty(scores, torch.tensor([0]), 15.0).backward()
        g = scores.grad[0]
        self.assertGreater(float(g[0]), 0.0, "the top move is pulled down")
        self.assertLess(float(g[1]), 0.0, "the bottom one up")
        # Moving every score by the same amount changes nothing, so the gradients sum to 0.
        self.assertAlmostEqual(float(g.sum()), 0.0, places=5)

    def test_half_precision_scores(self):
        scores = torch.tensor([[40.0, -40.0, float("-inf")]], dtype=torch.float16)
        self.assertAlmostEqual(float(logit_spread_penalty(scores, torch.tensor([0]), 15.0)), 625.0, places=2)


class MatchNormalization(unittest.TestCase):
    """`ppo.normalized_advantages`: game and match rows apart; with `by_kind`, each kind of match row apart too."""

    def test_together_and_by_kind(self):
        from .ppo import normalized_advantages

        rng = np.random.default_rng(1)
        kinds = np.array([0] * 50 + [1] * 40 + [2] * 10 + [3] * 20)
        adv = rng.normal(size=len(kinds)).astype(np.float32)
        adv[kinds == 1] += 2.0  # the sideboard steps' advantages run high
        together = normalized_advantages(adv, kinds, "together")
        by_kind = normalized_advantages(adv, kinds, "by_kind")
        self.assertAlmostEqual(float(together[kinds == 0].mean()), 0.0, places=5)
        self.assertAlmostEqual(float(together[kinds > 0].mean()), 0.0, places=5)
        # Together, the sideboard steps pull every turn-order row down; by kind, each kind's mean is its own 0.
        self.assertLess(float(together[kinds == 3].mean()), -0.5)
        for k in (1, 2, 3):
            self.assertAlmostEqual(float(by_kind[kinds == k].mean()), 0.0, places=5)
            self.assertAlmostEqual(float(by_kind[kinds == k].std()), 1.0, places=3)
        np.testing.assert_allclose(by_kind[kinds == 0], together[kinds == 0])

    def test_no_match_rows_is_the_whole_minibatch(self):
        from .ppo import normalized_advantages

        adv = np.array([1.0, 2.0, 3.0], dtype=np.float32)
        for mode in ("together", "by_kind"):
            np.testing.assert_allclose(normalized_advantages(adv, np.zeros(3, dtype=np.int64), mode), (adv - 2.0) / (adv.std() + 1e-8), rtol=1e-6)


@unittest.skipUnless(os.environ.get("RB_PY_DLL"), "needs RB_PY_DLL")
class InTheUpdate(unittest.TestCase):
    """`ppo.logit_spread` above 0: the update logs the penalty and the share of game rows past the margin, and the
    penalty moves the weights; at 0 the update is as it was."""

    def test_the_update_takes_and_logs_it(self):
        from . import ppo as ppo_module
        from .test_ppo import tiny_config, trainer_at

        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder, tiny_config(ppo=dict(steps_per_update=24, epochs=1, minibatches=2, chunk=5)))
            trainer.start()
            trainer.collect()
            window = trainer.rollout.close(1.0, 0.95)
            state = copy.deepcopy(trainer.net.state_dict())
            optimizer = copy.deepcopy(trainer.optimizer.state_dict())
            results = []
            for weight in (0.0, 1.0):
                trainer.net.load_state_dict(state)
                trainer.optimizer.load_state_dict(optimizer)
                trainer.cfg.ppo.logit_spread = weight
                # A margin of 0: every move off its decision's mean is past it, so the penalty is never 0.
                trainer.cfg.ppo.logit_margin = 0.0
                torch.manual_seed(4)
                metrics = ppo_module.update(trainer.net, trainer.optimizer, trainer.scaler, trainer.rollout, window, trainer.cfg, 0.01, np.random.default_rng(5), "cpu", False)
                results.append((metrics, copy.deepcopy(trainer.net.state_dict())))
            trainer.log.close()
        (off, off_net), (on, on_net) = results
        self.assertNotIn("logit_spread_penalty", off)
        self.assertGreater(on["logit_spread_penalty"], 0.0)
        self.assertGreater(on["logit_beyond_margin"], 0.0)
        self.assertLessEqual(on["logit_beyond_margin"], 1.0)
        self.assertTrue(any(not torch.equal(off_net[k], on_net[k]) for k in off_net), "the penalty moved the weights")


if __name__ == "__main__":
    unittest.main()
