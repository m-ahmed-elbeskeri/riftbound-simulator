"""The trainer's machinery, not whether it learns (that is the overfit run, README.md):

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_ppo

Tests that need the environment are skipped without RB_PY_DLL. All run on the CPU.
"""
import json
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

import numpy as np
import torch

from . import checkpoint as checkpoint_module
from . import config as config_module
from . import ppo as ppo_module
from .evaluate import play_pairs, summarize, wilson
from .league import LIVE, League, Opponent, RustAgent, UniformOpponent, agent_spec, context, make_fixed, play_network, state_copy
from .rollout import DROPPED, CompactObs, Ragged, Rollout, gae

DLL = os.environ.get("RB_PY_DLL")
TINY_NET = dict(width=32, layers=1, heads=2, ff_mult=2, effect_width=16, effect_layers=1, effect_heads=2, policy_heads=2)


def rb_py():
    from .env import load_rb_py

    return load_rb_py(DLL)


def tiny_config(**sections):
    raw = dict(
        device="cpu",
        deterministic=True,
        env=dict(games=8, threads=2, decks=["yi", "vex"]),
        net=dict(preset="small", overrides=dict(TINY_NET, name_dropout=0.15)),
        ppo=dict(steps_per_update=12, epochs=2, minibatches=2, chunk=8, amp=False),
        league=dict(snapshot_every=2),
        eval=dict(every=0),
        run=dict(updates=5, checkpoint_every=100, keep_every=0, ram_stop_mb=0),
    )
    for name, values in sections.items():
        raw[name] = {**raw.get(name, {}), **values} if isinstance(values, dict) else values
    return config_module.from_dict(raw)


def trainer_at(folder, cfg=None):
    from .train import Trainer

    return Trainer(cfg or tiny_config(), folder, DLL, tensorboard=False, quiet=True)


class Gae(unittest.TestCase):
    def test_a_game_that_ended(self):
        # By hand: deltas 0.1, 0.1, 0.3, each adding 0.95 of the one after it.
        values = np.array([0.5, 0.6, 0.7], dtype=np.float32)
        advantages, returns = gae(values, 1.0, 1.0, 0.95)
        expected = [0.1 + 0.95 * (0.1 + 0.95 * 0.3), 0.1 + 0.95 * 0.3, 0.3]
        np.testing.assert_allclose(advantages, expected, atol=1e-6)
        np.testing.assert_allclose(returns, values + np.array(expected), atol=1e-6)

    def test_a_game_going_on_bootstraps_from_its_last_decision(self):
        values = np.array([0.5, 0.6, 0.7], dtype=np.float32)
        advantages, returns = gae(values, None, 1.0, 0.95)
        np.testing.assert_allclose(advantages, [0.1 + 0.95 * 0.1, 0.1], atol=1e-6)
        self.assertEqual(len(returns), 2)
        self.assertEqual(len(gae(values[:1], None, 1.0, 0.95)[0]), 0)

    def test_lambda_ends(self):
        values = np.array([0.2, 0.4, 0.9], dtype=np.float32)
        # Lambda 1 is the outcome minus the value; lambda 0 the one-step error.
        np.testing.assert_allclose(gae(values, 0.0, 1.0, 1.0)[0], [-0.2, -0.4, -0.9], atol=1e-6)
        np.testing.assert_allclose(gae(values, 0.0, 1.0, 0.0)[0], [0.2, 0.5, -0.9], atol=1e-6)


def fake_schema():
    tables = {"action": dict(capacity=4, columns=["a", "b"]), "hidden": dict(capacity=3, columns=["h"]), "ability": dict(capacity=2, columns=["x"]), "gained": dict(capacity=2, columns=["x"])}
    return dict(tables=tables, ability_effect_len=5)


def fake_observation(games, step):
    """Every game has `1 + g % 3` action rows, whose values say which game and step."""
    obs = {}
    for name, table in fake_schema()["tables"].items():
        obs[name] = np.zeros((games, table["capacity"], len(table["columns"])), dtype=np.int16)
        obs[f"{name}_mask"] = np.zeros((games, table["capacity"]), dtype=bool)
    obs["ability_effect"] = np.zeros((games, 2, 5), dtype=np.int16)
    obs["gained_effect"] = np.zeros((games, 2, 5), dtype=np.int16)
    for g in range(games):
        rows = 1 + g % 3
        obs["action_mask"][g, :rows] = True
        obs["action"][g, :rows, 0] = 100 * g + step
        obs["hidden_mask"][g, :g % 2] = True
    return obs


def fake_labels(games, step):
    deck = np.zeros((games, 40, 2), dtype=np.int16)
    deck[:, 0] = (5, 3)
    return dict(hidden_truth=np.full((games, 3), 7, dtype=np.int16), opp_deck=deck, last_move=np.zeros((games, 3), dtype=np.int16))


class Trajectories(unittest.TestCase):
    def play(self, rollout, step, game, seat, value, episode=0):
        games = np.array([game])
        rollout.add(fake_observation(2, step), fake_labels(2, step), games, np.array([seat]), np.array([episode]), np.array([0]), np.array([-0.5]), np.array([value], dtype=np.float32), np.array([1]))

    def test_interleaved_seats_run_over_their_own_decisions(self):
        rollout = Rollout(fake_schema(), 2)
        # Seat 0 decides at 0.5 and 0.6 and wins; seat 1 at 0.3, then at 0.2 and 0.1, and loses.
        for step, (seat, value) in enumerate([(0, 0.5), (1, 0.3), (1, 0.2), (0, 0.6), (1, 0.1)]):
            self.play(rollout, step, 0, seat, value)
        rollout.end_game(0, 0, (1.0, 0.0))
        window = rollout.close(1.0, 0.95)
        self.assertEqual(len(window.index), 5)
        got = dict(zip(window.index.tolist(), window.advantages.tolist()))
        seat0 = gae(np.array([0.5, 0.6], dtype=np.float32), 1.0, 1.0, 0.95)[0]
        seat1 = gae(np.array([0.3, 0.2, 0.1], dtype=np.float32), 0.0, 1.0, 0.95)[0]
        self.assertAlmostEqual(got[0], seat0[0], places=5)
        self.assertAlmostEqual(got[3], seat0[1], places=5)
        self.assertAlmostEqual(got[1], seat1[0], places=5)
        self.assertAlmostEqual(got[2], seat1[1], places=5)
        self.assertAlmostEqual(got[4], seat1[2], places=5)
        self.assertEqual(rollout.held["fields"]["game"].size, 0)

    def test_a_seat_whose_next_decision_is_in_the_next_window(self):
        rollout = Rollout(fake_schema(), 2)
        for step, (seat, value) in enumerate([(0, 0.5), (0, 0.6), (1, 0.3)]):
            self.play(rollout, step, 0, seat, value)
        window = rollout.close(1.0, 0.95)
        # Seat 0's first is answered by its second; both seats' last are held.
        self.assertEqual(window.index.tolist(), [0])
        self.assertAlmostEqual(float(window.advantages[0]), 0.1, places=5)
        self.assertEqual(rollout.held["fields"]["seat"].tolist(), [0, 1])
        rollout.next_window()
        self.assertEqual(rollout.size, 2)
        self.assertTrue(rollout.fields["carried"][:2].all())
        # The held rows' observations came through.
        values, mask = rollout.obs.tables["action"].take(np.array([0, 1]))
        self.assertEqual(values[0, 0, 0], 1)
        self.assertEqual(values[1, 0, 0], 2)
        # Much later, seat 1 decides again, then seat 0 and the game ends: seat 0 won.
        self.play(rollout, 3, 0, 1, 0.1)
        self.play(rollout, 4, 0, 0, 0.9)
        rollout.end_game(0, 0, (1.0, 0.0))
        window = rollout.close(1.0, 0.95)
        got = dict(zip(window.index.tolist(), window.advantages.tolist()))
        # Rows: 0 seat 0 at 0.6, 1 seat 1 at 0.3, 2 seat 1 at 0.1, 3 seat 0 at 0.9.
        self.assertEqual(sorted(got), [0, 1, 2, 3])
        self.assertAlmostEqual(got[3], 0.1, places=5)
        self.assertAlmostEqual(got[0], 0.3 + 0.95 * 0.1, places=5)
        self.assertAlmostEqual(got[2], -0.1, places=5)
        self.assertAlmostEqual(got[1], -0.2 + 0.95 * -0.1, places=5)

    def test_a_game_with_an_engine_error_is_not_trained_on(self):
        rollout = Rollout(fake_schema(), 2)
        self.play(rollout, 0, 0, 0, 0.5)
        self.play(rollout, 1, 1, 0, 0.5)
        self.play(rollout, 2, 1, 0, 0.4)
        rollout.end_game(0, 0, DROPPED)
        window = rollout.close(1.0, 0.95)
        self.assertEqual(window.index.tolist(), [1])
        self.assertEqual(rollout.held["fields"]["game"].tolist(), [1])

    def test_a_new_game_in_the_same_slot_is_a_new_trajectory(self):
        rollout = Rollout(fake_schema(), 2)
        self.play(rollout, 0, 0, 0, 0.5, episode=0)
        rollout.end_game(0, 0, (1.0, 0.0))
        self.play(rollout, 1, 0, 0, 0.9, episode=1)
        self.play(rollout, 2, 0, 0, 0.8, episode=1)
        window = rollout.close(1.0, 0.95)
        got = dict(zip(window.index.tolist(), window.advantages.tolist()))
        self.assertAlmostEqual(got[0], 0.5, places=5)
        self.assertAlmostEqual(got[1], -0.1, places=5)
        self.assertEqual(rollout.held["fields"]["episode"].tolist(), [1])

    def test_opponents_next_move_labels(self):
        rollout = Rollout(fake_schema(), 2)
        self.play(rollout, 0, 0, 0, 0.5)
        self.play(rollout, 1, 0, 0, 0.5)
        # Seat 0's own move answers nothing of seat 0's.
        last = np.zeros((2, 3), dtype=np.int16)
        last[0] = (1, 4, 44)
        rollout.note_moves(last)
        self.assertEqual(rollout.fields["opp_verb"][:2].tolist(), [-1, -1])
        # Seat 1's move answers both.
        last[0] = (2, 5, 55)
        rollout.note_moves(last)
        self.assertEqual(rollout.fields["opp_verb"][:2].tolist(), [5, 5])
        self.assertEqual(rollout.fields["opp_card"][:2].tolist(), [55, 55])
        # A game that ends leaves its rows unanswered, and a redealt slot's move can't answer them.
        self.play(rollout, 2, 0, 0, 0.5)
        rollout.end_game(0, 0, (0.0, 1.0))
        rollout.note_moves(last)
        self.assertEqual(rollout.fields["opp_verb"][2], -1)


class Compact(unittest.TestCase):
    def test_ragged(self):
        store = Ragged(2, capacity=1)
        store.extend(np.array([[1, 1], [2, 2], [3, 3]], dtype=np.int16), np.array([2, 0, 1]))
        store.extend(np.array([[4, 4]], dtype=np.int16), np.array([1]))
        values, mask = store.take(np.array([3, 1, 0]))
        self.assertEqual(values.shape, (3, 2, 2))
        self.assertEqual(mask.tolist(), [[True, False], [False, False], [True, True]])
        self.assertEqual(values[2].tolist(), [[1, 1], [2, 2]])
        rows, counts = store.select(np.array([2, 0]))
        self.assertEqual(rows.tolist(), [[3, 3], [1, 1], [2, 2]])
        self.assertEqual(counts.tolist(), [1, 2])

    def test_no_rows_at_all(self):
        store = Ragged(3, capacity=1)
        store.extend(np.zeros((0, 3), dtype=np.int16), np.array([0, 0]))
        values, mask = store.take(np.array([0, 1]))
        self.assertEqual(values.shape, (2, 0, 3))
        self.assertEqual(mask.shape, (2, 0))

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_real_observations_come_back_the_same(self):
        rb = rb_py()
        schema = rb.obs_schema()
        env = rb.VecEnv(32, seed=3, decks="pool", threads=2)
        for _ in range(30):
            env.step_random()
        obs = env.observe()
        games = np.arange(32)
        store = CompactObs(schema)
        store.append(obs, games)
        back = store.take(games)
        padded = sum(obs[t].nbytes + obs[f"{t}_mask"].nbytes for t in schema["tables"])
        self.assertLess(store.nbytes_used, padded / 3)
        for t in schema["tables"]:
            rows = back[t].shape[1]
            np.testing.assert_array_equal(back[f"{t}_mask"], obs[f"{t}_mask"][:, :rows], err_msg=t)
            mask = back[f"{t}_mask"]
            np.testing.assert_array_equal(back[t][mask], obs[t][:, :rows][mask], err_msg=t)
            self.assertFalse(obs[f"{t}_mask"][:, rows:].any(), t)
        for t, source in (("ability_effect", "ability"), ("gained_effect", "gained")):
            mask = back[f"{source}_mask"]
            np.testing.assert_array_equal(back[t][mask], obs[t][:, : mask.shape[1]][mask], err_msg=t)

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_the_network_reads_compact_rows_as_it_read_the_arrays(self):
        from .env import observation_tensors
        from .net import NetConfig, RiftNet

        rb = rb_py()
        schema, table = rb.obs_schema(), rb.card_table()
        torch.manual_seed(1)
        net = RiftNet(schema, table, NetConfig(**TINY_NET)).eval()
        env = rb.VecEnv(16, seed=4, decks="pool", threads=2)
        for _ in range(25):
            env.step_random()
        obs = env.observe()
        games = np.arange(16)
        store = CompactObs(schema)
        store.append(obs, games)
        with torch.no_grad():
            full = net(observation_tensors(obs, "cpu"), heads="policy_value")
            compact = net(ppo_module.to_tensors(store.take(games), "cpu"), heads="policy_value")
        legal = torch.isfinite(full["policy"])
        self.assertTrue(torch.allclose(compact["policy"][legal], full["policy"][legal], atol=1e-3))
        self.assertTrue(torch.allclose(compact["value"], full["value"], atol=1e-3))
        # And choosing moves from the arrays, cut on the CPU, in chunks, reads the same.
        with torch.no_grad():
            arrays_policy, arrays_value = net.act_arrays(obs, games[::-1].copy(), chunk=5)
        flipped = full["policy"].flip(0)
        self.assertTrue(torch.allclose(arrays_policy[flipped.isfinite()], flipped[flipped.isfinite()], atol=1e-3))
        self.assertTrue((arrays_policy.isfinite() == flipped.isfinite()).all())
        self.assertTrue(torch.allclose(arrays_value, full["value"].flip(0), atol=1e-3))


class Masking(unittest.TestCase):
    def test_entropy_and_probabilities_ignore_illegal_rows(self):
        logits = torch.tensor([[0.0, 0.0, float("-inf")], [1.0, float("-inf"), float("-inf")]])
        logp, entropy = ppo_module.masked_policy(logits, torch.tensor([1, 0]))
        self.assertAlmostEqual(logp[0].item(), float(-np.log(2)), places=5)
        self.assertAlmostEqual(logp[1].item(), 0.0, places=5)
        self.assertAlmostEqual(entropy[0].item(), float(np.log(2)), places=5)
        self.assertAlmostEqual(entropy[1].item(), 0.0, places=5)

    def test_no_nan_comes_back_through_an_illegal_row(self):
        raw = torch.tensor([[0.3, -0.2, 5.0], [1.0, 2.0, 3.0]], requires_grad=True)
        legal = torch.tensor([[True, True, False], [True, False, False]])
        logp, entropy = ppo_module.masked_policy(raw.masked_fill(~legal, float("-inf")), torch.tensor([0, 0]))
        (logp.sum() + entropy.sum()).backward()
        self.assertTrue(torch.isfinite(raw.grad).all())
        self.assertTrue((raw.grad[~legal] == 0).all())

    def test_a_negative_advantage_is_held_by_the_dual_clip(self):
        # The rows of b8-2026-11-06's update 38: a ratio of 1e10 against a negative advantage.
        logp = torch.tensor([0.0, 0.0, 0.0, 0.0], requires_grad=True)
        old = torch.tensor([-23.0, -23.0, 0.0, 0.1])
        adv = torch.tensor([-1.0, 1.0, -1.0, 1.0])
        rows, ratio = ppo_module.clipped_policy_rows(logp, old, adv, 0.2, 3.0)
        self.assertTrue(torch.isfinite(ratio).all())
        self.assertAlmostEqual(ratio[0].item(), float(np.exp(ppo_module.LOG_RATIO_CAP)), delta=1e3)
        self.assertAlmostEqual(rows[0].item(), 3.0, places=5)
        self.assertAlmostEqual(rows[1].item(), -1.2, places=5)
        self.assertAlmostEqual(rows[2].item(), 1.0, places=5)
        rows.sum().backward()
        # Past either bound a row sends nothing back; inside them it does.
        self.assertEqual(logp.grad[0].item(), 0.0)
        self.assertEqual(logp.grad[1].item(), 0.0)
        self.assertNotEqual(logp.grad[2].item(), 0.0)
        self.assertNotEqual(logp.grad[3].item(), 0.0)

    def test_without_the_dual_clip_it_is_plain_ppo(self):
        logp, old, adv = torch.tensor([0.0]), torch.tensor([-5.0]), torch.tensor([-1.0])
        rows, ratio = ppo_module.clipped_policy_rows(logp, old, adv, 0.2)
        self.assertAlmostEqual(rows[0].item(), ratio[0].item(), places=3)
        self.assertGreater(rows[0].item(), 100)

    def test_a_collapsed_loss_scale_is_raised_to_the_floor(self):
        scaler = torch.amp.GradScaler("cpu", init_scale=2e-10)
        scaler.scale(torch.tensor(1.0))  # as a training step does first
        self.assertTrue(ppo_module.floor_loss_scale(scaler))
        self.assertEqual(scaler.get_scale(), ppo_module.MIN_LOSS_SCALE)
        self.assertFalse(ppo_module.floor_loss_scale(scaler))
        self.assertFalse(ppo_module.floor_loss_scale(torch.amp.GradScaler("cpu", enabled=False)))

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_the_network_only_ever_picks_a_legal_row(self):
        from .net import NetConfig, RiftNet

        rb = rb_py()
        torch.manual_seed(2)
        net = RiftNet(rb.obs_schema(), rb.card_table(), NetConfig(**TINY_NET)).eval()
        env = rb.VecEnv(16, seed=5, decks="pool", threads=2)
        ctx = SimpleNamespace(device="cpu", amp=False, chunk=8, rng=np.random.default_rng(1))
        for _ in range(40):
            obs = env.observe()
            games = np.arange(16)
            picks, logp, _ = play_network(net, obs, games, ctx)
            rows = obs["action_mask"].sum(1)
            self.assertTrue((picks < rows).all())
            self.assertTrue((logp <= 1e-6).all() and np.isfinite(logp).all())
            self.assertTrue(((rows > 1) | (np.abs(logp) < 1e-5)).all(), "one legal move is certain")
            env.step(picks.tolist())
            greedy, _, _ = play_network(net, env.observe(), games, ctx, greedy=True)
            self.assertTrue((greedy < env.observe()["action_mask"].sum(1)).all())


class AfterState(unittest.TestCase):
    """A network that reads where each move leads (rift/after.py, port/OBS.md)."""

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_it_plays_trains_and_refuses_to_play_blind(self):
        from .net import NetConfig, RiftNet

        rb = rb_py()
        schema, table = rb.obs_schema(), rb.card_table()
        torch.manual_seed(3)
        net = RiftNet(schema, table, NetConfig(**TINY_NET, after_state=True)).eval()
        env = rb.VecEnv(12, seed=6, decks="pool", threads=2, after=True)
        ctx = SimpleNamespace(device="cpu", amp=False, chunk=6, rng=np.random.default_rng(1))
        games = np.arange(12)
        for _ in range(25):
            obs = env.observe()
            self.assertTrue((obs["after_mask"].sum(1) == obs["action_mask"].sum(1)).all(), "a row per action")
            picks, logp, _ = play_network(net, obs, games, ctx)
            self.assertTrue((picks < obs["action_mask"].sum(1)).all() and np.isfinite(logp).all())
            env.step(picks.tolist())
        obs = env.observe()
        columns = schema["tables"]["after"]["columns"]
        choices = obs["action_mask"].sum(1) > 1
        self.assertTrue(choices.any())
        resolved = obs["after"][..., columns.index("resolved")] > 0
        self.assertTrue(resolved[choices].any())
        self.assertFalse(resolved[~choices].any(), "a forced move is not looked into")

        # A batch or chunks of games give the same scores, and it learns from them.
        t = {k: torch.from_numpy(np.array(v, copy=True)) for k, v in obs.items()}
        with torch.no_grad():
            whole = net(t, heads="policy_value")["policy"]
            chunked, _ = net.act(t, chunk=5)
        legal = torch.isfinite(whole)
        self.assertTrue(torch.allclose(chunked[legal], whole[legal], atol=2e-3, rtol=1e-3))

        # The other moves' results change a move's score only through its own row.
        changed = {k: v.clone() for k, v in t.items()}
        game = int(np.nonzero(choices)[0][0])
        changed["after"][game, 0, columns.index("points_me")] += 3
        with torch.no_grad():
            moved = net(changed, heads="policy_value")["policy"]
        self.assertNotEqual(moved[game, 0].item(), whole[game, 0].item())
        self.assertEqual(moved[game, 1].item(), whole[game, 1].item())

        net.train()
        net.zero_grad()
        out = net(t, heads="ppo")
        (torch.log_softmax(out["policy"], 1)[legal].sum() * 1e-3 + out["value"].sum() * 1e-3).backward()
        reached = [n for n, p in net.after.named_parameters() if p.grad is not None and p.grad.abs().sum() > 0]
        self.assertTrue(any(n.startswith("vector") for n in reached))
        self.assertTrue(any(n.startswith("card_mlp") for n in reached), "the changed cards reach the score")

        # An environment that fills nothing is refused, not played badly.
        net.eval()
        blind = rb.VecEnv(4, seed=6, decks="pool", threads=2)
        with self.assertRaises(ValueError):
            play_network(net, blind.observe(), np.arange(4), ctx)

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_a_ppo_update_scores_moves_as_they_were_played(self):
        cfg = tiny_config(net=dict(preset="small", overrides=dict(TINY_NET, name_dropout=0.15, after_state=True)))
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder, cfg)
            trainer.start()
            trainer.collect()
            window = trainer.rollout.close(1.0, 0.95)
            ratios = []
            ppo_module.update(trainer.net, trainer.optimizer, trainer.scaler, trainer.rollout, window, trainer.cfg, 0.01, np.random.default_rng(1), "cpu", False, check_ratio=ratios)
            fresh = np.concatenate([r[~c] for r, c in ratios])
            self.assertGreater(len(fresh), 0)
            self.assertLess(np.abs(fresh - 1).max(), 2e-3)
            trainer.log.close()

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_off_leaves_the_tables_empty_and_the_network_as_it_was(self):
        from .net import NetConfig, RiftNet

        rb = rb_py()
        schema, table = rb.obs_schema(), rb.card_table()
        env = rb.VecEnv(6, seed=6, decks="pool", threads=2)
        obs = env.observe()
        for name in ("after", "after_now", "after_card"):
            self.assertFalse(obs[f"{name}_mask"].any(), name)
        net = RiftNet(schema, table, NetConfig(**TINY_NET))
        self.assertIsNone(net.after)
        self.assertFalse(any(n.startswith("after") for n in net.state_dict()))


class Chunks(unittest.TestCase):
    def test_bounds(self):
        sizes = np.array([100, 10, 10, 10, 10, 90])
        chunks = ppo_module.chunks_of(np.arange(6), sizes, 3, 100)
        self.assertEqual(sorted(np.concatenate(chunks).tolist()), list(range(6)))
        for chunk in chunks:
            self.assertLessEqual(len(chunk), 3)
            self.assertTrue(len(chunk) == 1 or len(chunk) * sizes[chunk].max() <= 100)


class FakeOpponent(Opponent):
    def __init__(self, id, seen):
        self.id, self.seen = id, seen

    def act(self, ctx, games):
        self.seen.extend(games.tolist())
        return np.zeros(len(games), dtype=np.int64)


def league_config(**values):
    return SimpleNamespace(**{**dict(live_share=0.5, snapshot_share=0.45, fixed_share=0.05, fixed=["random"], max_snapshots=3, active_snapshots=3, pfsp_power=2.0, pfsp_decay=0.99, exploiter_share=0.0, active_exploiters=1, target_share=None), **values})


class TinyNet(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.w = torch.nn.Parameter(torch.zeros(1))


def small_factory():
    return TinyNet()


class Leagues(unittest.TestCase):
    def test_pfsp_prefers_who_beats_us(self):
        league = League(league_config())
        strong = league.add_snapshot(small_factory, state_copy(TinyNet()), 50)
        weak = league.add_snapshot(small_factory, state_copy(TinyNet()), 100)
        for _ in range(100):
            league.record((LIVE, strong.id), (0.0, 1.0))
            league.record((LIVE, weak.id), (1.0, 0.0))
        p = league.pfsp_weights([strong, weak])
        self.assertGreater(p[0], 0.9)
        self.assertAlmostEqual(p.sum(), 1.0)

    def test_shares_and_seats(self):
        league = League(league_config())
        snapshot = league.add_snapshot(small_factory, state_copy(TinyNet()), 0)
        rng = np.random.default_rng(1)
        league.rotate(rng)
        draws = [league.draw(rng) for _ in range(4000)]
        both = sum(a == LIVE and b == LIVE for a, b in draws) / 4000
        against = sum(snapshot.id in (a, b) for a, b in draws) / 4000
        fixed = 1 - both - against
        self.assertAlmostEqual(both, 0.5, delta=0.04)
        self.assertAlmostEqual(against, 0.45, delta=0.04)
        self.assertAlmostEqual(fixed, 0.05, delta=0.02)
        first = sum(a == LIVE for a, b in draws if b != LIVE)
        second = sum(b == LIVE for a, b in draws if a != LIVE)
        self.assertAlmostEqual(first / max(first + second, 1), 0.5, delta=0.05)
        for a, b in draws:
            self.assertIn(LIVE, (a, b), "every game has the live network in it")

    def test_only_the_active_snapshots_are_drawn(self):
        league = League(league_config(fixed=[], active_snapshots=2, max_snapshots=5))
        entries = [league.add_snapshot(small_factory, state_copy(TinyNet()), u) for u in range(5)]
        for _ in range(200):
            league.record((LIVE, entries[0].id), (0.0, 1.0))
            league.record((LIVE, entries[1].id), (1.0, 0.0))
        rng = np.random.default_rng(1)
        chosen = []
        for _ in range(300):
            league.rotate(rng)
            self.assertEqual(len(league.active), 2)
            chosen.extend(league.active)
            ids = {i for draw in [league.draw(rng) for _ in range(20)] for i in draw}
            self.assertLessEqual(ids - {LIVE}, set(league.active))
        self.assertGreater(chosen.count(entries[0].id), chosen.count(entries[1].id) * 2, "PFSP chooses who beats us")

    def test_with_no_snapshots_those_games_are_self_play(self):
        league = League(league_config(fixed=[]))
        rng = np.random.default_rng(1)
        self.assertTrue(all(league.draw(rng) == (LIVE, LIVE) for _ in range(100)))

    def test_retired_snapshot_stays_until_no_game_uses_it(self):
        league = League(league_config(max_snapshots=2))
        entries = [league.add_snapshot(small_factory, state_copy(TinyNet()), u) for u in (0, 50)]
        for _ in range(200):
            league.record((LIVE, entries[0].id), (1.0, 0.0))
        league.add_snapshot(small_factory, state_copy(TinyNet()), 100)
        self.assertTrue(entries[0].retired, "the one beaten most goes")
        self.assertEqual(len(league.snapshots()), 2)
        assign = np.array([[LIVE, entries[0].id]])
        league.drop_unused(assign)
        self.assertIn(entries[0].id, league.entries)
        league.drop_unused(np.array([[LIVE, LIVE]]))
        self.assertNotIn(entries[0].id, league.entries)

    def test_agent_specs(self):
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
        self.assertEqual(agent_spec("greedy"), "greedy@value=" + os.path.join(root, "models", "value.json"))
        self.assertTrue(agent_spec("random").startswith("random@value="))
        benchmark = agent_spec("benchmark")
        self.assertTrue(benchmark.startswith("policy@value=" + root))
        self.assertIn(";policy=" + root, benchmark)
        self.assertEqual(agent_spec("gumbel:sims=8@value=models/value.json").count("value="), 1)
        with self.assertRaises(ValueError, msg="make_agent would quietly play a hand-tuned model"):
            agent_spec("policy@value=/nothing/here.json")
        self.assertIsInstance(make_fixed("uniform"), UniformOpponent)
        self.assertIsInstance(make_fixed("greedy"), RustAgent)

    def test_random_is_within_each_games_moves(self):
        env = SimpleNamespace(move_counts=lambda: [1, 200, 3])
        ctx = context(env, None, np.random.default_rng(1), "cpu", False, 8)
        for _ in range(50):
            picks = UniformOpponent().act(ctx, np.array([0, 2]))
            self.assertEqual(picks[0], 0)
            self.assertLess(picks[1], 3)


class Settings(unittest.TestCase):
    def test_unknown_keys_are_refused(self):
        with self.assertRaises(ValueError):
            config_module.from_dict(dict(ppo=dict(clip_ratio=0.1)))
        with self.assertRaises(ValueError):
            config_module.from_dict(dict(ppo=dict(no_winner="maybe")))

    def test_plan_defaults(self):
        cfg = config_module.from_dict({})
        self.assertEqual((cfg.ppo.gamma, cfg.ppo.lam, cfg.ppo.clip, cfg.ppo.grad_clip, cfg.league.snapshot_every), (1.0, 0.95, 0.2, 1.0, 50))

    def test_schedules(self):
        ppo = config_module.from_dict(dict(ppo=dict(lr=1.0, lr_final=0.5, lr_warmup_updates=4, entropy=0.1, entropy_final=0.0))).ppo
        self.assertAlmostEqual(config_module.lr_at(ppo, 0, 104), 0.25)
        self.assertAlmostEqual(config_module.lr_at(ppo, 3, 104), 1.0)
        self.assertAlmostEqual(config_module.lr_at(ppo, 4, 104), 1.0)
        self.assertAlmostEqual(config_module.lr_at(ppo, 54, 104), 0.75)
        self.assertAlmostEqual(config_module.lr_at(ppo, 104, 104), 0.5)
        self.assertAlmostEqual(config_module.entropy_at(ppo, 52, 104), 0.05)

    def test_no_winner(self):
        self.assertEqual(config_module.draw_value("loss"), 0.0)
        self.assertEqual(config_module.draw_value("draw"), 0.5)

    def test_random_decks_are_a_share_and_none_by_default(self):
        cfg = config_module.from_dict({})
        self.assertEqual((cfg.env.deck_sampling.mode, cfg.env.deck_sampling.mix, cfg.env.deck_sampling.random), ("mix", 0.5, 0.0))
        self.assertEqual(config_module.from_dict(dict(env=dict(deck_sampling=dict(random=1)))).env.deck_sampling.random, 1)
        for share in (-0.1, 1.5, "half", True, None):
            with self.assertRaises(ValueError, msg=repr(share)):
                config_module.from_dict(dict(env=dict(deck_sampling=dict(random=share))))


class Files(unittest.TestCase):
    def test_a_failed_save_leaves_the_old_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "a.pt")
            checkpoint_module.atomic_save(dict(x=1), path)

            def fail(*_args, **_kwargs):
                raise OSError("disk full")

            with mock.patch.object(torch, "save", fail):
                with self.assertRaises(OSError):
                    checkpoint_module.atomic_save(dict(x=2), path)
            self.assertEqual(checkpoint_module.load_file(path)["x"], 1)

    def test_differences_are_named(self):
        schema = dict(effect_vocab=["a"], tables=dict(x=1))
        table = dict(stats=np.zeros(2), effects=np.zeros(2), tags=np.zeros(2), ids=["i"], names=["n"])
        one = checkpoint_module.identity(schema, table)
        self.assertEqual(checkpoint_module.identity_differences(one, one), [])
        other = checkpoint_module.identity(dict(effect_vocab=["a", "b"], tables=dict(x=1)), table)
        self.assertTrue(any("vocabulary" in d for d in checkpoint_module.identity_differences(one, other)))
        other = checkpoint_module.identity(dict(effect_vocab=["a"], tables=dict(x=2)), table)
        self.assertTrue(any("tables" in d for d in checkpoint_module.identity_differences(one, other)))
        other = checkpoint_module.identity(schema, dict(table, names=["m"]))
        self.assertTrue(any("card table" in d for d in checkpoint_module.identity_differences(one, other)))
        other = checkpoint_module.identity(schema, dict(table, stats=np.ones(2)))
        self.assertTrue(any("stats" in d for d in checkpoint_module.identity_differences(one, other)))


class Evaluation(unittest.TestCase):
    def test_summary_is_over_pairs(self):
        scores = np.array([[1.0, 1.0], [1.0, 0.0], [0.0, 0.0], [1.0, np.nan]])
        out = summarize(dict(scores=scores, reasons=dict(winner=7, error=1), steps=[10], turns=[2], errors=["x"]))
        self.assertEqual(out["pairs"], 3)
        self.assertAlmostEqual(out["win_rate"], 0.5)
        self.assertEqual((out["pairs_won_both"], out["pairs_split"], out["pairs_lost_both"]), (1, 1, 1))
        self.assertEqual(out["seats"]["p1"]["games"], 4)
        self.assertAlmostEqual(out["seats"]["p1"]["win_rate"], 0.75)
        self.assertLess(out["ci_low"], 0.5)
        self.assertGreater(out["ci_high"], 0.5)
        low, high = wilson(0, 10)
        self.assertAlmostEqual(low, 0.0)
        self.assertLess(high, 0.35)

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_pairs_share_their_deals_and_random_is_even(self):
        rb = rb_py()
        one = rb.VecEnv(8, seed=9, decks=["yi", "vex", "kennen", "irelia"], threads=2)
        two = rb.VecEnv(8, seed=9, decks=["yi", "vex", "kennen", "irelia"], threads=2)
        for g in range(8):
            self.assertEqual(one.info(g)["decks"], two.info(g)["decks"])
            self.assertEqual(one.info(g)["seed"], two.info(g)["seed"])
        rng = np.random.default_rng(1)
        result = play_pairs(rb, UniformOpponent(), RustAgent("random"), ["yi", "vex"], 16, 3, 2, "cpu", False, 8, rng)
        self.assertEqual(result["scores"].shape, (16, 2))
        self.assertTrue(np.isfinite(result["scores"]).all())
        self.assertEqual(sum(result["reasons"].values()), 32, "each deal counts once per side")


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Environment(unittest.TestCase):
    def test_one_fixed_matchup(self):
        rb = rb_py()
        env = rb.VecEnv(6, seed=1, decks={"p1": ["yi"], "p2": ["vex"]}, threads=2)
        for g in range(6):
            decks = env.info(g)["decks"]
            self.assertIn("wuju-bladesman", decks[0])
            self.assertNotIn("wuju-bladesman", decks[1])

    def test_restore_is_the_same_game(self):
        rb = rb_py()
        rng = np.random.default_rng(1)
        one = rb.VecEnv(12, seed=7, decks="pool", threads=2)
        journal = [[] for _ in range(12)]
        episodes = [0] * 12
        for _ in range(120):
            picks = rng.integers(0, np.array(one.move_counts()))
            for g, p in enumerate(picks.tolist()):
                journal[g].append(p)
            for finished in one.step(picks.tolist()):
                g = finished["game"]
                journal[g] = []
                episodes[g] = finished["episode"] + 1
        two = rb.VecEnv(12, seed=7, decks="pool", threads=2)
        two.restore([(g, episodes[g], journal[g]) for g in range(12)])
        for _ in range(60):
            a, b = one.observe(), two.observe()
            for key in a:
                np.testing.assert_array_equal(a[key], b[key], err_msg=key)
            la, lb = one.labels(), two.labels()
            for key in la:
                np.testing.assert_array_equal(la[key], lb[key], err_msg=key)
            picks = rng.integers(0, np.array(one.move_counts())).tolist()
            self.assertEqual(one.step(picks), two.step(picks))

    def test_rust_agents_answer_every_game_and_a_replay_answers_the_same(self):
        rb = rb_py()
        for name in ("random", "greedy", "benchmark"):
            env = rb.VecEnv(6, seed=2, decks=["yi", "vex"], threads=2)
            spec = RustAgent(name).spec
            journal = [[] for _ in range(6)]
            for _ in range(25):
                # In another order than the games, to see that answers come back in the order asked.
                games = list(range(5, -1, -1))
                picks = env.agent_picks(spec, games)
                self.assertEqual(env.agent_picks(spec, games), picks, f"{name}: the same decision, the same pick")
                counts = env.move_counts()
                answers = dict(zip(games, picks))
                for g in games:
                    self.assertLess(answers[g], counts[g])
                    journal[g].append(answers[g])
                self.assertEqual(env.step(answers), [], "no game ends this soon")
            other = rb.VecEnv(6, seed=2, decks=["yi", "vex"], threads=2)
            other.restore([(g, 0, journal[g]) for g in range(6)])
            self.assertEqual(env.agent_picks(spec, list(range(6))), other.agent_picks(spec, list(range(6))))
            self.assertEqual(env.agent_errors, 0, env.agent_error_text)

    def test_a_bad_agent_is_refused_at_once(self):
        rb = rb_py()
        env = rb.VecEnv(2, seed=2, decks=["yi", "vex"], threads=2)
        with self.assertRaises(ValueError):
            env.agent_picks(RustAgent("nonsense").spec, [])

    def test_restore_refuses_a_game_it_cannot_replay(self):
        rb = rb_py()
        env = rb.VecEnv(2, seed=7, decks="pool", threads=2)
        with self.assertRaises(ValueError):
            env.restore([(0, 0, [10000])])


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Training(unittest.TestCase):
    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def test_the_ratio_is_one_before_any_update(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder)
            trainer.start()
            for update in range(2):
                trainer.collect()
                window = trainer.rollout.close(1.0, 0.95)
                ratios = []
                ppo_module.update(trainer.net, trainer.optimizer, trainer.scaler, trainer.rollout, window, trainer.cfg, 0.01, np.random.default_rng(update), "cpu", False, check_ratio=ratios)
                self.assertTrue(ratios)
                fresh = np.concatenate([r[~c] for r, c in ratios])
                self.assertGreater(len(fresh), 0)
                self.assertLess(np.abs(fresh - 1).max(), 2e-3, f"window {update}, hidden names on")
                trainer.rollout.next_window()
            trainer.log.close()

    def test_a_snapshot_does_not_change_when_the_network_trains(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder)
            trainer.start()
            entry = trainer.league.snapshots()[0]
            before = {k: v.clone() for k, v in entry.opponent.net.state_dict().items()}
            live_before = {k: v.clone() for k, v in trainer.net.state_dict().items()}
            trainer.one_update()
            trainer.one_update()
            moved = sum(not torch.equal(v, live_before[k]) for k, v in trainer.net.state_dict().items())
            self.assertGreater(moved, 10, "the live network trained")
            for k, v in entry.opponent.net.state_dict().items():
                self.assertTrue(torch.equal(v, before[k]), k)
            self.assertEqual(len(trainer.league.snapshots()), 2, "a second snapshot came at update 2")
            trainer.log.close()

    def test_every_game_goes_to_who_controls_that_seat(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder, tiny_config(league=dict(live_share=0.0, snapshot_share=0.0, fixed_share=1.0)))
            trainer.start()
            seen = []
            entry = trainer.league.fixed()[0]
            real = entry.opponent
            entry.opponent = FakeOpponent(entry.id, seen)
            for _ in range(10):
                trainer.env.step(np.zeros(8, dtype=np.int64).tolist())
            obs = trainer.env.observe()
            counts = trainer.env.move_counts()
            choices = [g for g in range(8) if counts[g] > 1]
            self.assertTrue(choices)
            expected = [g for g in choices if trainer.assign[g, obs["actor"][g]] == entry.id]
            trainer.cfg.ppo.steps_per_update = 1
            trainer.collect()
            self.assertEqual(sorted(seen), expected)
            entry.opponent = real
            # And only the live network's decisions are kept, and only real choices.
            self.assertEqual(trainer.rollout.size, len(choices) - len(expected))
            self.assertTrue((trainer.rollout.fields["legal"][: trainer.rollout.size] > 1).all())
            self.assertTrue((trainer.assign[trainer.rollout.fields["game"][: trainer.rollout.size], trainer.rollout.fields["seat"][: trainer.rollout.size]] == LIVE).all())
            trainer.log.close()

    def test_forced_moves_are_rows_only_if_asked_for(self):
        for skip in (True, False):
            with tempfile.TemporaryDirectory() as folder:
                trainer = trainer_at(folder, tiny_config(ppo=dict(skip_forced=skip)))
                trainer.start()
                trainer.collect()
                legal = trainer.rollout.fields["legal"][: trainer.rollout.size]
                self.assertEqual(bool((legal == 1).any()), not skip)
                trainer.log.close()

    def test_a_moment_of_low_memory_is_no_reason_to_stop(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder, tiny_config(run=dict(ram_stop_mb=100, ram_stop_seconds=30)))
            free = SimpleNamespace(available=0)
            with mock.patch("rift.train.psutil.virtual_memory", lambda: free), mock.patch("rift.train.time.perf_counter") as clock:
                clock.return_value = 1000.0
                trainer.check_memory()
                clock.return_value = 1020.0
                trainer.check_memory()
                self.assertIsNone(trainer.stop_reason)
                free.available = 10**9
                clock.return_value = 1040.0
                trainer.check_memory()
                free.available = 0
                clock.return_value = 1050.0
                trainer.check_memory()
                clock.return_value = 1079.0
                trainer.check_memory()
                self.assertIsNone(trainer.stop_reason, "it came back in between")
                clock.return_value = 1081.0
                trainer.check_memory()
                self.assertIn("free RAM", trainer.stop_reason)
            trainer.log.close()

    def test_how_games_end(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder)
            trainer.start()
            fake = dict(game=0, seed=1, legends=["a", "b"], random_decks=[False, False], error=None, steps=9, turn=2, winner=None, reason="maxSteps")
            trainer.finish_game(fake)
            self.assertEqual(trainer.rollout.ended[(0, 0)], (0.0, 0.0))
            self.assertEqual(trainer.totals["no_winner"], 1)
            trainer.finish_game(dict(fake, game=1, winner="p2", reason="winner"))
            self.assertEqual(trainer.rollout.ended[(1, 0)], (0.0, 1.0))
            before = trainer.totals["games"]
            trainer.finish_game(dict(fake, game=2, reason="error", error="boom"))
            self.assertIs(trainer.rollout.ended[(2, 0)], DROPPED)
            self.assertEqual(trainer.totals["errors"], 1)
            self.assertEqual(trainer.totals["games"], before, "not counted as played")
            self.assertEqual(trainer.episode[:3].tolist(), [1, 1, 1], "their slots are dealt again")
            trainer.log.close()
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder, tiny_config(ppo=dict(no_winner="draw")))
            trainer.start()
            trainer.finish_game(fake)
            self.assertEqual(trainer.rollout.ended[(0, 0)], (0.5, 0.5))
            trainer.log.close()

    def test_resuming_gives_the_same_next_update_as_not_stopping(self):
        with tempfile.TemporaryDirectory() as folder:
            one = trainer_at(folder)
            one.start()
            one.one_update()
            one.one_update()
            one.one_update()
            one.save_checkpoint("at3.pt")
            one.one_update()
            one.one_update()
            one.log.close()
            two = trainer_at(folder)
            two.resume(os.path.join(folder, "at3.pt"))
            self.assertEqual(two.update, 3)
            two.one_update()
            two.one_update()
            two.log.close()
            self.assertEqual(two.update, 5)
            a, b = one.net.state_dict(), two.net.state_dict()
            for key in a:
                self.assertTrue(torch.equal(a[key], b[key]), f"{key} differs")
            for state_a, state_b in zip(one.optimizer.state_dict()["state"].values(), two.optimizer.state_dict()["state"].values()):
                self.assertTrue(torch.equal(state_a["exp_avg"], state_b["exp_avg"]))
            self.assertEqual(one.totals, two.totals)
            for name in one.rngs:
                self.assertEqual(one.rngs[name].bit_generator.state, two.rngs[name].bit_generator.state, name)
            self.assertTrue(np.array_equal(one.assign, two.assign))
            self.assertEqual(one.journal, two.journal)

    def test_a_new_run_can_start_from_another_runs_network(self):
        with tempfile.TemporaryDirectory() as folder:
            one = trainer_at(folder)
            one.start()
            one.one_update()
            one.save_checkpoint("trained.pt")
            one.log.close()
            with tempfile.TemporaryDirectory() as other_folder:
                two = trainer_at(other_folder, tiny_config(init_from=os.path.join(folder, "trained.pt")))
                two.start()
                for key, value in one.net.state_dict().items():
                    self.assertTrue(torch.equal(value, two.net.state_dict()[key]), key)
                self.assertEqual(two.update, 0)
                two.log.close()

    def test_a_checkpoint_from_other_cards_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder)
            trainer.start()
            path = os.path.join(folder, "u0.pt")
            state = checkpoint_module.load_file(path)
            state["identity"]["effect_vocab"] = state["identity"]["effect_vocab"] + ["new token"]
            bad = os.path.join(folder, "bad.pt")
            checkpoint_module.atomic_save(state, bad)
            with self.assertRaises(SystemExit) as caught:
                trainer.resume(bad)
            self.assertIn("vocabulary", str(caught.exception))
            # The cards are the same but the pool's lists changed: a replay alone may not notice.
            state = checkpoint_module.load_file(path)
            state["deals"] = "another pool"
            checkpoint_module.atomic_save(state, bad)
            third = trainer_at(folder)
            with self.assertRaises(SystemExit) as caught:
                third.resume(bad)
            third.log.close()
            self.assertIn("other decks", str(caught.exception))
            trainer.log.close()
            with self.assertRaises(SystemExit):
                other = trainer_at(folder, tiny_config(env=dict(games=6, threads=2, decks=["yi", "vex"])))
                try:
                    other.resume(path)
                finally:
                    other.log.close()

    def test_random_decks_are_dealt_and_resumed(self):
        with tempfile.TemporaryDirectory() as folder:
            cfg = tiny_config(env=dict(decks="pool", deck_sampling=dict(random=0.5)))
            one = trainer_at(folder, cfg)
            one.start()
            dealt = [one.env.info(g)["random_decks"] for g in range(8)]
            self.assertIn(True, sum(dealt, []), "8 games at a half: some seat is random")
            self.assertIn(False, sum(dealt, []))
            one.one_update()
            one.save_checkpoint()
            one.log.close()
            two = trainer_at(folder, cfg)
            two.resume(os.path.join(folder, "latest.pt"))
            self.assertEqual(one.deals_digest(), two.deals_digest())
            self.assertEqual([two.env.info(g)["random_decks"] for g in range(8)], [one.env.info(g)["random_decks"] for g in range(8)])
            two.log.close()

    def test_a_checkpoint_from_before_random_decks_resumes_as_none(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder)
            trainer.start()
            trainer.log.close()
            state = checkpoint_module.load_file(os.path.join(folder, "u0.pt"))
            del state["config"]["env"]["deck_sampling"]["random"]
            old = os.path.join(folder, "old.pt")
            checkpoint_module.atomic_save(state, old)
            again = trainer_at(folder)
            again.resume(old)
            again.log.close()
            other = trainer_at(folder, tiny_config(env=dict(deck_sampling=dict(random=0.5))))
            with self.assertRaises(SystemExit) as caught:
                other.resume(old)
            other.log.close()
            self.assertIn("different env", str(caught.exception))

    def test_random_deck_games_are_logged(self):
        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder)
            trainer.start()
            fake = dict(game=0, seed=1, legends=["a", "b"], random_decks=[True, False], error=None, steps=9, turn=2, winner="p1", reason="winner")
            trainer.finish_game(fake)
            trainer.finish_game(dict(fake, game=1, random_decks=[False, False]))
            trainer.finish_game(dict(fake, game=2, random_decks=[True, True], reason="error", error="boom"))
            self.assertEqual((trainer.window_stats["random_games"], trainer.window_stats["random_seats"]), (1, 1), "an engine error is not a game played")
            trainer.one_update()
            trainer.log.close()
            with open(os.path.join(folder, "log.jsonl"), encoding="utf-8") as f:
                update = [json.loads(line) for line in f if '"type": "update"' in line][-1]
            self.assertEqual((update["random_deck_games"], update["random_deck_seats"]), (0.5, 0.25))


if __name__ == "__main__":
    unittest.main()
