"""Play-time search from Python, on the CPU with a tiny network:

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_search

What the search itself must do is in `rb-sim/tests/search.rs` and `search_leak.rs`: this is
the batching, the agent spec and `rift.evaluate`. Skipped without RB_PY_DLL.
"""
import os
import unittest

import numpy as np
import torch

from .evaluate import play_groups, play_pairs, player, summarize
from .league import NetworkOpponent, context, play_network
from .net import NetConfig, RiftNet
from .search import SearchOpponent, parse_spec

DLL = os.environ.get("RB_PY_DLL")
TINY_NET = dict(width=32, layers=1, heads=2, ff_mult=2, effect_width=16, effect_layers=1, effect_heads=2, policy_heads=2)


def rb_py():
    from .env import load_rb_py

    return load_rb_py(DLL)


def tiny_net(seed=1):
    module = rb_py()
    torch.manual_seed(seed)
    net = RiftNet(module.obs_schema(), module.card_table(), NetConfig(**TINY_NET))
    return net.eval()


class Spec(unittest.TestCase):
    def test_a_spec_reads_as_settings(self):
        self.assertEqual(parse_spec("net+search:sims=32,worlds=8"), dict(sims=32, worlds=8))
        self.assertEqual(parse_spec("net+search"), {})
        self.assertEqual(parse_spec("net+search:sims=8,sampler=heads,surprise=0.5,transpositions=0"), dict(sims=8, sampler="heads", surprise=0.5, transpositions=False))

    def test_an_unknown_setting_is_refused(self):
        with self.assertRaises(ValueError):
            parse_spec("net+search:simulations=32")
        with self.assertRaises(ValueError):
            parse_spec("search:sims=32")


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Search(unittest.TestCase):
    def setUp(self):
        self.module = rb_py()
        self.net = tiny_net()
        self.rng = np.random.default_rng(1)

    def games_with_a_choice(self, env):
        obs = env.observe()
        counts = np.array(env.move_counts())
        return obs, np.nonzero(obs["awaiting"] & (counts > 1))[0]

    def advance(self, env, steps):
        for _ in range(steps):
            obs = env.observe()
            active = np.nonzero(obs["awaiting"])[0]
            ctx = context(env, obs, self.rng, "cpu", False, 8)
            picks = play_network(self.net, obs, active, ctx, greedy=False)[0]
            env.step(dict(zip(active.tolist(), picks.tolist())))

    def test_one_world_and_no_simulations_is_the_network(self):
        env = self.module.VecEnv(6, seed=11, decks=["yi", "vex", "kennen", "irelia"], threads=2)
        self.advance(env, 12)
        for _ in range(12):
            obs, games = self.games_with_a_choice(env)
            if len(games) == 0:
                self.advance(env, 1)
                continue
            ctx = context(env, obs, self.rng, "cpu", False, 8)
            wanted = play_network(self.net, obs, games, ctx, greedy=True)[0]
            search = SearchOpponent(self.net, "s", dict(sims=0, worlds=1), threads=2)
            picks = search.act(ctx, games)
            self.assertEqual(picks.tolist(), wanted.tolist())
            self.assertEqual(search.stats["mismatches"], 0)
            self.assertEqual(search.stats["errors"], 0)
            self.assertEqual(search.stats["requests"], len(games), "each decision's root once, every world reading the same")
            env.step(dict(zip(games.tolist(), picks.tolist())))
            self.advance(env, 3)

    def run_search(self, env, games, **settings):
        obs = env.observe()
        ctx = context(env, obs, self.rng, "cpu", False, 8)
        search = SearchOpponent(self.net, "s", settings, threads=2)
        picks = search.act(ctx, games)
        return picks, search

    def test_a_fixed_count_repeats(self):
        env = self.module.VecEnv(4, seed=12, decks=["yi", "vex"], threads=2)
        self.advance(env, 10)
        _, games = self.games_with_a_choice(env)
        for sampler in ("uniform", "heads"):
            picks_a, a = self.run_search(env, games, sims=12, worlds=3, sampler=sampler)
            picks_b, b = self.run_search(env, games, sims=12, worlds=3, sampler=sampler)
            self.assertEqual(picks_a.tolist(), picks_b.tolist())
            for x, y in zip(a.last, b.last):
                self.assertEqual(x["visits"], y["visits"])
                self.assertEqual(x["q"], y["q"])
                self.assertEqual(x["errors"], 0, x["first_error"])
                self.assertEqual(x["sims"], 12)
                self.assertFalse(x["root_mismatch"])

    def test_a_batch_covers_the_games_and_asks_once_per_position(self):
        env = self.module.VecEnv(6, seed=13, decks=["yi", "kennen"], threads=2)
        self.advance(env, 10)
        _, games = self.games_with_a_choice(env)
        job = env.search(games.tolist(), sims=6, worlds=3)
        n, obs = job.requests()
        self.assertEqual(n, len(games), "the first batch is each real decision, once")
        # Those arrays are the observation `env.observe` gives, byte for byte.
        real = env.observe()
        for name in ("card", "hidden", "action", "event"):
            np.testing.assert_array_equal(obs[name][:n], real[name][games])
            np.testing.assert_array_equal(obs[f"{name}_mask"][:n], real[f"{name}_mask"][games])
        with self.assertRaises(ValueError):
            job.answer(np.zeros((n + 1, 96), dtype=np.float32), np.zeros(n + 1, dtype=np.float32))
        with self.assertRaises(ValueError):
            job.answer(np.zeros((n, 96), dtype=np.float64), np.zeros(n, dtype=np.float32))

    def test_the_time_cap_is_only_a_cap(self):
        env = self.module.VecEnv(2, seed=14, decks=["yi", "vex"], threads=2)
        self.advance(env, 8)
        _, games = self.games_with_a_choice(env)
        # A budget no machine reaches in 200 ms. 100,000 was reached on a quiet PC: once the tree
        # under the horizon is all cached, a simulation costs microseconds.
        picks, search = self.run_search(env, games, sims=10_000_000, worlds=2, ms=200.0)
        for r in search.last:
            self.assertLess(r["sims"], 10_000_000)
        self.assertEqual(len(picks), len(games))

    def test_in_a_game(self):
        decks = ["yi", "vex", "kennen", "irelia"]
        a = player("net+search:sims=6,worlds=2", self.net, True, 2)
        b = player("net", self.net, True, 2)
        self.assertIsInstance(a, SearchOpponent)
        self.assertIsInstance(b, NetworkOpponent)
        result = play_pairs(self.module, a, b, decks, 2, 15, 2, "cpu", False, 8, self.rng, max_steps=120)
        row = summarize(result)
        self.assertEqual(row["errors"], 0)
        self.assertEqual(row["agent_errors"], 0)
        self.assertGreater(a.summary()["decisions"], 0)
        self.assertEqual(a.summary()["errors"], 0, a.summary()["first_error"])

    def test_groups_come_together(self):
        decks = ["yi", "vex"]
        a = NetworkOpponent(self.net, "a", True)
        b = player("net", tiny_net(2), True, 2)
        seen = []
        result = play_groups(self.module, a, b, decks, 3, 16, 2, "cpu", False, 8, self.rng, group=2, on_group=lambda m: seen.append(len(m["scores"])), max_steps=80)
        self.assertEqual(result["scores"].shape, (3, 2))
        self.assertEqual(seen, [2, 3])


if __name__ == "__main__":
    unittest.main()
