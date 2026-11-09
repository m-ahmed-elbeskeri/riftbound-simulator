"""The overlapped trainer (`ppo.overlap`, `Trainer.one_update_overlapped`): an actor thread plays the next window
with a frozen copy of the network while the learner trains on the last.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_overlap

Skipped without RB_PY_DLL. On the CPU, but for one test that needs CUDA. With the switch off the trainer is as it was,
which `rift.test_ppo` and `rift.test_match` check.
"""
import json
import os
import tempfile
import threading
import unittest
from unittest import mock

import numpy as np
import torch

from . import config as config_module
from . import ppo as ppo_module
from . import train as train_module
from .league import state_copy
from .test_match import match_config
from .test_ppo import DLL, tiny_config, trainer_at

#: A parameter of each head, and of the card encoder, that a short run has to move.
HEADS = ["policy.1.weight", "value.0.weight", "opp_verb.0.weight", "opp_card.0.weight", "hidden_card.0.weight", "deck_guess.0.weight", "cards.side.weight", "cards.name.weight"]
MATCH_HEADS = ["match_value.0.weight", "battlefield_guess.0.weight"]


def overlapped(cfg=None, **sections):
    ppo = dict(sections.pop("ppo", {}), overlap=True)
    return (cfg or tiny_config)(ppo=ppo, **sections)


def last_update(folder):
    with open(os.path.join(folder, "log.jsonl"), encoding="utf-8") as f:
        return [json.loads(line) for line in f if '"type": "update"' in line][-1]


def checksum(net):
    return sum(float(p.detach().double().sum()) for p in net.parameters())


def assert_same_run(case, one, two):
    """Bit for bit: weights, optimizer, league, games, streams, counts."""
    for key, value in state_copy(one.net).items():
        case.assertTrue(torch.equal(value, state_copy(two.net)[key]), f"{key} differs")
    for a, b in zip(one.optimizer.state_dict()["state"].values(), two.optimizer.state_dict()["state"].values()):
        case.assertTrue(torch.equal(a["exp_avg"], b["exp_avg"]))
    case.assertEqual(one.totals, two.totals)
    for name in one.rngs:
        case.assertEqual(one.rngs[name].bit_generator.state, two.rngs[name].bit_generator.state, name)
    case.assertTrue(np.array_equal(one.assign, two.assign))
    case.assertEqual(one.journal, two.journal)
    case.assertEqual(one.league.state_dict(), two.league.state_dict())
    case.assertEqual(one.deals_digest(), two.deals_digest())
    case.assertEqual(one.rollout.size, two.rollout.size, "the window played meanwhile")


class Settings(unittest.TestCase):
    def test_off_by_default_and_a_clip_it_does_not_know_is_refused(self):
        cfg = config_module.from_dict({})
        self.assertEqual((cfg.ppo.overlap, cfg.ppo.overlap_clip), (False, "behaviour"))
        with self.assertRaises(ValueError):
            config_module.from_dict(dict(ppo=dict(overlap_clip="target")))


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Overlap(unittest.TestCase):
    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def test_a_short_run_trains_every_head(self):
        cfg = overlapped(match_config, ppo=dict(steps_per_update=64), env=dict(games=12, bo3_share=1.0, decks=["irelia", "yi"]))
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, cfg)
            t.start()
            before = state_copy(t.net)
            seen, records = set(), []
            for _ in range(10):
                t.one_update()
                record = last_update(folder)
                records.append(record)
                seen |= {k for k in ("match_policy_loss", "match_value_loss", "opp_battlefield_loss") if record.get(k) is not None}
                if len(seen) == 3 and t.update >= 3:
                    break
            t.log.close()
            self.assertEqual(seen, {"match_policy_loss", "match_value_loss", "opp_battlefield_loss"})
            moved = state_copy(t.net)
            for key in HEADS + MATCH_HEADS:
                self.assertFalse(torch.equal(before[key], moved[key]), key)
            for record in records:
                for key in ("policy_loss", "value_loss", "opp_verb_loss", "opp_card_loss", "hidden_loss", "deck_loss", "side_task_loss", "grad_norm", "approx_kl"):
                    self.assertTrue(np.isfinite(record[key]), (record["update"], key, record[key]))
                self.assertGreater(record["grad_norm"], 0)
                for key in ("skipped_steps", "nonfinite_chunks", "loss_scale_floored"):
                    self.assertNotIn(key, record)
                for key in ("wall_seconds", "wait_learner_seconds", "wait_actor_seconds", "serial_seconds"):
                    self.assertGreaterEqual(record[key], 0)
            self.assertEqual([r["staleness"] for r in records], [0] + [1] * (len(records) - 1), "the first window was played by the network that trains on it")

    def test_the_actor_plays_a_window_with_one_copy_while_the_learner_moves(self):
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, overlapped())
            t.start()
            calls = []
            real = train_module.play_network

            def spy(net, obs, games, ctx, greedy=False):
                calls.append((threading.current_thread().name, net is t.actor_net, checksum(net)))
                return real(net, obs, games, ctx, greedy)

            with mock.patch.object(train_module, "play_network", spy):
                t.one_update()
                for _ in range(3):
                    calls.clear()
                    before = checksum(t.net)
                    t.one_update()
                    self.assertTrue(calls)
                    self.assertEqual({thread for thread, _, _ in calls}, {"actor"})
                    self.assertTrue(all(frozen for _, frozen, _ in calls))
                    self.assertEqual({sum_ for _, _, sum_ in calls}, {before}, "every step of the window, the learner's weights as it began")
                    self.assertNotEqual(checksum(t.net), before, "the learner trained meanwhile")
                    self.assertEqual(checksum(t.actor_net), before)
            t.log.close()

    def test_the_ratio_starts_at_the_importance_ratio_against_the_actor(self):
        # One minibatch, so the first holds every row; a learning rate that moves the policy in one update.
        cfg = overlapped(ppo=dict(minibatches=1, lr=3e-3, lr_warmup_updates=0))
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, cfg)
            t.start()
            t.one_update()
            real = ppo_module.update
            seen = {}

            def checked(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio=None, match_entropy=None):
                # The learner's log-probability of each row, scored as the update scores it, before any step.
                rows = window.index
                logp = np.zeros(len(rows), dtype=np.float32)
                net.train()
                with torch.no_grad():
                    for start in range(0, len(rows), 16):
                        part = rows[start:start + 16]
                        out = net(ppo_module.to_tensors(rollout.obs.take(part), device), heads="ppo", cut=True)
                        actions = torch.from_numpy(rollout.fields["action"][part].astype(np.int64))
                        logp[start:start + 16] = ppo_module.masked_policy(out["policy"], actions)[0].numpy()
                net.eval()
                seen["expected"] = np.exp(logp - rollout.fields["logp"][rows])
                ratios = []
                out = real(net, optimizer, scaler, rollout, window, cfg, entropy_weight, rng, device, amp, check_ratio=ratios, match_entropy=match_entropy)
                seen["ratios"] = np.concatenate([r for r, _ in ratios])
                return out

            with mock.patch.object(ppo_module, "update", checked):
                t.one_update()
            t.log.close()
            expected, ratios = np.sort(seen["expected"]), np.sort(seen["ratios"])
            self.assertEqual(len(ratios), len(expected))
            self.assertGreater(np.abs(expected - 1).max(), 0.01, "played by the network of an update before")
            np.testing.assert_allclose(ratios, expected, atol=1e-4)

    def test_clipped_at_the_proximal_policy_the_ratio_starts_at_one_and_the_weights_carry_the_rest(self):
        cfg = overlapped(ppo=dict(minibatches=1, lr=3e-3, lr_warmup_updates=0, overlap_clip="proximal"))
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, cfg)
            t.start()
            t.one_update()
            seen = {}
            real_clip, real_update = t.clip_at_proximal, ppo_module.update

            def clip(rollout, window):
                seen["behaviour"] = rollout.fields["logp"][window.index].copy()
                seen["advantages"] = window.advantages.copy()
                out = real_clip(rollout, window)
                seen["proximal"] = rollout.fields["logp"][window.index].copy()
                seen["weighted"] = window.advantages.copy()
                return out

            def update(*args, **kwargs):
                ratios = []
                out = real_update(*args, **kwargs, check_ratio=ratios)
                seen["ratios"] = np.concatenate([r for r, _ in ratios])
                return out

            t.clip_at_proximal = clip
            with mock.patch.object(ppo_module, "update", update):
                t.one_update()
            t.log.close()
            self.assertGreater(np.abs(seen["proximal"] - seen["behaviour"]).max(), 0.01, "the learner is an update past the copy that played")
            self.assertLess(np.abs(seen["ratios"] - 1).max(), 2e-3, "every row, carried ones too, starts at 1")
            weight = np.minimum(np.exp(seen["proximal"] - seen["behaviour"]), train_module.PROXIMAL_WEIGHT_CAP)
            np.testing.assert_allclose(seen["weighted"], seen["advantages"] * weight, rtol=1e-6)
            record = last_update(folder)
            self.assertAlmostEqual(record["behaviour_kl"], float(np.mean(seen["behaviour"] - seen["proximal"])), places=6)
            self.assertTrue(np.isfinite(record["proximal_weight_mean"]))

    def test_resuming_is_the_run_that_did_not_stop(self):
        """A checkpoint between updates has the next window played and not trained on: it is played again. At update
        4 a snapshot is due after that window and the league rotates as it starts."""
        for make in (tiny_config, match_config):
            with self.subTest(make.__name__), tempfile.TemporaryDirectory() as folder:
                cfg = overlapped(make, league=dict(snapshot_every=2, rotate_every=2), **({"env": dict(bo3_share=1.0, decks=["irelia", "yi"])} if make is match_config else {}))
                one = trainer_at(folder, cfg)
                one.start()
                for _ in range(4):
                    one.one_update()
                one.save_checkpoint("at4.pt")
                one.one_update()
                one.one_update()
                one.log.close()
                two = trainer_at(folder, cfg)
                two.resume(os.path.join(folder, "at4.pt"))
                self.assertEqual(two.update, 4)
                self.assertTrue(two.pending_tail)
                two.one_update()
                two.one_update()
                two.log.close()
                self.assertEqual(two.update, 6)
                assert_same_run(self, one, two)
                self.assertEqual(one.totals["snapshots"], 4)

    def test_a_stop_cuts_the_window_short_and_resumes_as_if_not(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            cfg = overlapped(run=dict(updates=5, checkpoint_every=100))
            whole = trainer_at(a, cfg)
            whole.start()
            whole.run()
            one = trainer_at(b, cfg)
            one.start()
            one.one_update()
            one.one_update()
            real = one.start_window

            def signalled(*args):
                # The signal comes as the actor sets out: it plays nothing, and the learner still finishes.
                real(*args)
                one.stop_reason = "signal 15"

            one.start_window = signalled
            decisions = one.totals["decisions"]
            one.one_update()
            self.assertEqual(one.update, 3)
            self.assertEqual(one.totals["decisions"], decisions, "the window was cut short")
            one.save_checkpoint()
            one.log.close()
            two = trainer_at(b, cfg)
            two.resume(os.path.join(b, "latest.pt"))
            two.run()
            assert_same_run(self, whole, two)

    def test_checkpoints_cross_between_the_modes(self):
        with tempfile.TemporaryDirectory() as folder:
            cfg = overlapped(league=dict(snapshot_every=2))
            one = trainer_at(folder, cfg)
            one.start()
            for _ in range(2):
                one.one_update()
            one.save_checkpoint("overlapped.pt")
            one.log.close()
            # Not overlapped, the snapshot that came after its window comes at once.
            plain = trainer_at(folder, tiny_config(league=dict(snapshot_every=2)))
            plain.resume(os.path.join(folder, "overlapped.pt"))
            self.assertEqual(plain.totals["snapshots"], one.totals["snapshots"])
            self.assertEqual([e.name for e in plain.league.snapshots()], [e.name for e in one.league.snapshots()])
            plain.one_update()
            plain.save_checkpoint("plain.pt")
            plain.log.close()
            # And a plain checkpoint overlapped: its first window is played by the network that trains on it.
            again = trainer_at(folder, cfg)
            again.resume(os.path.join(folder, "plain.pt"))
            self.assertFalse(again.pending_tail)
            again.one_update()
            again.log.close()
            self.assertEqual(last_update(folder)["staleness"], 0)
            self.assertEqual(again.update, 4)

    @unittest.skipUnless(torch.cuda.is_available(), "needs CUDA")
    def test_on_the_gpu_with_float16(self):
        cfg = overlapped(device="cuda", deterministic=False, ppo=dict(amp=True, steps_per_update=24))
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, cfg)
            t.start()
            before = state_copy(t.net)
            for _ in range(3):
                t.one_update()
                record = last_update(folder)
                self.assertGreaterEqual(record["loss_scale"], ppo_module.MIN_LOSS_SCALE)
                for key in ("skipped_steps", "nonfinite_chunks", "loss_scale_floored"):
                    self.assertNotIn(key, record)
                for key in ("policy_loss", "value_loss", "hidden_loss", "deck_loss", "approx_kl", "grad_norm"):
                    self.assertTrue(np.isfinite(record[key]), key)
                self.assertGreater(record["gpu_peak_mb"], 0)
            t.log.close()
            self.assertIsNotNone(t.actor_stream)
            moved = state_copy(t.net)
            for key in HEADS:
                self.assertFalse(torch.equal(before[key], moved[key]), key)


if __name__ == "__main__":
    unittest.main()
