"""The match layer of the trainer (plan B8), on the CPU: the arrays, deck sampling, match
decisions waiting for their result, resuming a run in the middle of a best-of-three, the gate.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_match

Tests that need the environment are skipped without RB_PY_DLL. Whether the bytes hide what they
should is `rb-sim/tests/obs_hidden.rs`.
"""
import json
import os
import tempfile
import unittest

import numpy as np
import torch

from . import checkpoint as checkpoint_module
from . import ppo as ppo_module
from .evaluate import play_match_pairs, summarize_match
from .league import state_copy
from .net import NetConfig, RiftNet
from .rollout import BATTLEFIELD, DROPPED, Rollout
from .test_ppo import DLL, TINY_NET, rb_py, tiny_config, trainer_at

GAME, SIDEBOARD, ORDER = 0, 1, 3
PROPER = ["yi", "vex", "kennen", "irelia"]


def match_config(**sections):
    env = dict(games=8, threads=2, decks=["irelia", "yi", "vex"], match=True, bo3_share=0.5)
    env.update(sections.pop("env", {}))
    return tiny_config(env=env, **sections)


def tiny_net(rb, after=False):
    torch.manual_seed(3)
    return RiftNet(rb.obs_schema(), rb.card_table(), NetConfig(**{**TINY_NET, "after_state": after})).eval()


def step_answers(env, chosen):
    return env.step({int(g): int(c) for g, c in chosen.items()})


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Arrays(unittest.TestCase):
    def test_a_slot_reads_as_its_kind_of_decision(self):
        rb = rb_py()
        schema = rb.obs_schema()
        verbs = schema["verbs"]
        verb = schema["tables"]["action"]["columns"].index("verb")
        env = rb.MatchEnv(1, seed=3, decks=["irelia"], threads=1, side_steps=True)
        obs = env.observe()
        self.assertEqual(env.kinds(), ["battlefield"])
        self.assertEqual(int(obs["kind"][0]), 2)
        self.assertEqual(int(obs["actor"][0]), 0)
        self.assertEqual(int(obs["action_mask"][0].sum()), 3)
        self.assertEqual({verbs[v] for v in obs["action"][0, :3, verb]}, {"presentBattlefield"})
        self.assertTrue(obs["match_mask"][0, 0])
        self.assertEqual(int(obs["deck"][0, :, 1].sum()), 40)
        env.step({0: 1})
        obs = env.observe()
        self.assertEqual(int(obs["actor"][0]), 1)
        env.step({0: 0})
        obs = env.observe()
        self.assertEqual(int(obs["kind"][0]), ORDER)
        self.assertEqual([verbs[v] for v in obs["action"][0, :2, verb]], ["orderFirst", "orderSecond"])
        self.assertEqual(int(obs["battlefield_mask"][0].sum()), 2)
        env.step({0: 0})
        obs = env.observe()
        self.assertEqual(int(obs["kind"][0]), GAME)
        self.assertTrue(obs["match_mask"][0, 0], "a best-of-three's games read the match")
        self.assertGreater(int(obs["deck_mask"][0].sum()), 0)

    def test_a_single_games_own_decisions_have_no_match_tables(self):
        rb = rb_py()
        env = rb.MatchEnv(2, seed=3, decks=["irelia", "yi"], bo3_share=0.0, threads=1)
        obs = env.observe()
        column = rb.obs_schema()["tables"]["match"]["columns"].index("game_number")
        self.assertTrue(obs["match_mask"][:, 0].all(), "its battlefield reads the token")
        self.assertEqual(obs["match"][:, 0, column].tolist(), [0, 0], "game 0: no match behind it")
        for _ in range(4):
            env.step_random()
        obs = env.observe()
        self.assertEqual(env.kinds(), ["game", "game"])
        self.assertFalse(obs["match_mask"].any() or obs["sideboard_mask"].any() or obs["seen_mask"].any())

    def test_a_whole_match_through_the_network_with_every_table_filled(self):
        rb = rb_py()
        net = tiny_net(rb, after=True)
        env = rb.MatchEnv(6, seed=11, decks=["irelia", "yi"], bo3_share=1.0, threads=2, after=True, side_steps=True)
        rng = np.random.default_rng(1)
        seen_kinds = set()
        cut = 0
        seen_rows = 0
        for _ in range(1200):
            obs = env.observe()
            games = np.nonzero(obs["awaiting"])[0]
            seen_kinds |= set(obs["kind"][games].tolist())
            cut += int(obs["game"][games, :, rb.obs_schema()["tables"]["game"]["columns"].index("actions_cut")].sum())
            seen_rows += int(obs["seen_mask"].sum())
            with torch.no_grad():
                policy, value = net.act_arrays(obs, games, chunk=4)
            self.assertTrue(torch.isfinite(value).all())
            picks = (torch.log_softmax(policy.float(), 1).numpy() + rng.gumbel(size=policy.shape)).argmax(1)
            env.step(dict(zip(games.tolist(), picks.tolist())))
            if seen_kinds >= {0, 1, 2, 3} and seen_rows:
                break
        self.assertEqual(seen_kinds, {0, 1, 2, 3})
        self.assertGreater(seen_rows, 0, "what was revealed in an earlier game")

    def test_a_network_alone_scores_a_match_decision_in_a_batch_of_them_only(self):
        rb = rb_py()
        net = tiny_net(rb, after=True)
        env = rb.MatchEnv(3, seed=5, decks=["irelia"], threads=1, after=True, side_steps=True)
        obs = env.observe()
        with torch.no_grad():
            policy, _ = net.act_arrays(obs, np.arange(3), chunk=2)
        self.assertEqual(policy.shape, (3, 3))
        self.assertTrue(torch.isfinite(policy).all())


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Sideboarding(unittest.TestCase):
    def to_sideboard(self, env):
        for _ in range(4000):
            if env.kinds()[0] == "sideboard":
                return
            kind = env.kinds()[0]
            env.step({0: 0}) if kind != "game" else env.step_random()
        self.fail("no sideboard question")

    def test_all_ten_in_by_two_steps(self):
        rb = rb_py()
        env = rb.MatchEnv(1, seed=21, decks=["irelia"], threads=1, side_steps=True)
        self.to_sideboard(env)
        side = env.actor(0)
        self.assertEqual(env.moves(0)[0]["kind"], "done")
        steps = 0
        while env.actor(0) == side and env.kinds()[0] == "sideboard":
            moves = env.moves(0)
            self.assertLessEqual(len(moves), 96, "fits the action rows")
            kinds = [m["kind"] for m in moves]
            if "bring_in" in kinds:
                env.step({0: kinds.index("bring_in")})
                steps += 1
            elif kinds[0] == "exchange":
                # Never the champion's last copy: that names a champion too.
                env.step({0: next(i for i, m in enumerate(moves) if m["kind"] == "exchange" and m["champion"] is None)})
            else:
                self.assertEqual(kinds[0], "done")
                env.step({0: 0})
                break
        self.assertEqual(steps, 10, "a sideboard can swap all 10 cards")

    def test_second_step_names_only_that_card(self):
        rb = rb_py()
        env = rb.MatchEnv(1, seed=21, decks=["irelia"], threads=1, side_steps=True)
        self.to_sideboard(env)
        moves = env.moves(0)
        chosen = next(m for m in moves if m["kind"] == "bring_in")
        env.step({0: moves.index(chosen)})
        self.assertEqual(env.kinds()[0], "sideboard")
        second = env.moves(0)
        self.assertTrue(all(m["kind"] == "exchange" and m["card"] == chosen["card"] for m in second))

    def test_a_network_that_never_sideboarded_mostly_says_done(self):
        rb = rb_py()
        net = tiny_net(rb)
        env = rb.MatchEnv(1, seed=21, decks=["irelia"], threads=1, side_steps=True)
        self.to_sideboard(env)
        obs = env.observe()
        with torch.no_grad():
            policy, _ = net.act_arrays(obs, np.arange(1), chunk=1)
        done = float(torch.softmax(policy, 1)[0, 0])
        self.assertGreater(done, 0.4, "with the bias, untrained")


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Sampling(unittest.TestCase):
    def legends(self, rb, **made):
        env = rb.VecEnv(600, seed=4, decks="pool", threads=2, **made)
        names = {}
        for g in range(len(env)):
            for deck in env.info(g)["decks"]:
                legend = json.loads(deck)["legend"]
                names[legend] = names.get(legend, 0) + 1
        return names

    def test_legends_come_up_evenly_and_lists_by_their_numbers(self):
        rb = rb_py()
        with open(os.path.join(os.path.dirname(__file__), "..", "..", "decks", "pool", "manifest.json"), encoding="utf8") as f:
            train = json.load(f)["train"]
        riven = next(d["legend"] for d in train if d["legendLists"] == max(x["legendLists"] for x in train))
        counted = {}
        for d in train:
            counted[d["legend"]] = counted.get(d["legend"], 0) + 1
        self.assertTrue(all(counted[d["legend"]] == d["legendLists"] for d in train), "legendLists is how many train lists play it")
        lists = self.legends(rb)
        even = self.legends(rb, deck_sampling="legends")
        mixed = self.legends(rb, deck_sampling="mix", legend_share=0.5)
        share = lambda names: names.get(riven, 0) / sum(names.values())
        n = len(counted)
        self.assertAlmostEqual(share(lists), counted[riven] / len(train), delta=0.05)
        self.assertAlmostEqual(share(even), 1 / n, delta=0.03)
        self.assertAlmostEqual(share(mixed), (counted[riven] / len(train) + 1 / n) / 2, delta=0.04)
        self.assertGreater(min(even.values()), min(lists.values()), "a rare Legend comes up more")

    def test_lists_mode_deals_what_it_always_dealt(self):
        rb = rb_py()
        one = rb.VecEnv(8, seed=9, decks="pool", threads=1)
        two = rb.VecEnv(8, seed=9, decks="pool", threads=1, deck_sampling="lists")
        three = rb.VecEnv(8, seed=9, decks=["yi", "vex"], threads=1, deck_sampling="mix")
        four = rb.VecEnv(8, seed=9, decks=["yi", "vex"], threads=1)
        for g in range(8):
            self.assertEqual(one.info(g)["decks"], two.info(g)["decks"])
            self.assertEqual(three.info(g)["decks"], four.info(g)["decks"], "one list a Legend: nothing to weight")

    def test_a_config_is_refused(self):
        rb = rb_py()
        with self.assertRaises(ValueError):
            rb.VecEnv(1, decks="pool", deck_sampling="neither")
        for share in (-0.1, 1.5):
            with self.assertRaises(ValueError):
                rb.VecEnv(1, decks="pool", random_share=share)
            with self.assertRaises(ValueError):
                rb.MatchEnv(1, decks="pool", random_share=share)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class RandomDecks(unittest.TestCase):
    """`random_share` (`env.deck_sampling.random`): random legal decks among a list's draws."""

    #: Each slot's two Legends, `VecEnv(12, seed=9, decks=PROPER)`, from the environment as it was before
    #: `random_share` (2026-11-08). The proper decks, which no rebuild of the pool changes.
    BEFORE = [
        ["gloomist", "wuju-bladesman"], ["heart-of-the-tempest", "wuju-bladesman"], ["blade-dancer", "heart-of-the-tempest"],
        ["wuju-bladesman", "heart-of-the-tempest"], ["gloomist", "heart-of-the-tempest"], ["gloomist", "gloomist"],
        ["heart-of-the-tempest", "blade-dancer"], ["blade-dancer", "heart-of-the-tempest"], ["wuju-bladesman", "blade-dancer"],
        ["heart-of-the-tempest", "wuju-bladesman"], ["heart-of-the-tempest", "gloomist"], ["gloomist", "gloomist"],
    ]

    def dealt(self, env):
        return [(env.info(g)["decks"], env.info(g)["random_decks"]) for g in range(len(env))]

    def random_seats(self, env):
        """`random_decks` is by seat in a `VecEnv` and by side in a `MatchEnv`."""
        return sum(sum(r.values() if isinstance(r, dict) else r) for _, r in self.dealt(env))

    def played(self, env, steps):
        """What finished at each of `steps` random-agent steps, and every slot's deal after them."""
        return [env.step_random() for _ in range(steps)], self.dealt(env)

    def test_no_share_deals_and_plays_what_it_always_did(self):
        rb = rb_py()
        env = rb.VecEnv(12, seed=9, decks=PROPER, threads=1, random_share=0.0)
        self.assertEqual([[json.loads(d)["legend"] for d in env.info(g)["decks"]] for g in range(12)], self.BEFORE)
        made = dict(decks="pool", threads=2, deck_sampling="mix", legend_share=0.5)
        for kind, extra in ((rb.VecEnv, {}), (rb.MatchEnv, dict(bo3_share=0.5, side_steps=True))):
            one, two = kind(16, seed=5, **made, **extra), kind(16, seed=5, random_share=0.0, **made, **extra)
            self.assertEqual(self.dealt(one), self.dealt(two))
            self.assertEqual(self.random_seats(one), 0)
            rows, after = self.played(one, 500)
            self.assertGreater(sum(map(len, rows)), 0, "games ended and were dealt again")
            self.assertEqual((rows, after), self.played(two, 500))

    def test_a_share_of_one_deals_only_random_legal_decks(self):
        rb = rb_py()
        env = rb.VecEnv(32, seed=6, decks="pool", threads=2, deck_sampling="mix", random_share=1.0)
        random = rb.VecEnv(32, seed=6, decks="random", threads=2)
        match = rb.MatchEnv(16, seed=6, decks="pool", threads=2, side_steps=True, random_share=1.0)
        for g in range(32):
            info = env.info(g)
            self.assertEqual(info["random_decks"], [True, True])
            self.assertEqual(info["decks"], random.info(g)["decks"], "what decks=random deals")
            for deck in info["decks"]:
                self.assertEqual(rb.validate_deck_json(deck), [])
        for g in range(16):
            info = match.info(g)
            self.assertEqual(info["random_decks"], dict(a=True, b=True))
            for deck in info["decks"]:
                self.assertEqual(rb.validate_deck_json(deck), [])
                self.assertNotIn("sideboard", json.loads(deck))

    def test_a_share_deals_about_that_share_and_leaves_the_other_seat_its_list(self):
        rb = rb_py()
        some = rb.VecEnv(800, seed=4, decks="pool", threads=4, deck_sampling="mix", random_share=0.3)
        none = rb.VecEnv(800, seed=4, decks="pool", threads=4, deck_sampling="mix")
        random = 0
        for g in range(800):
            info, kept = some.info(g), none.info(g)
            for seat in range(2):
                if info["random_decks"][seat]:
                    random += 1
                    self.assertTrue(json.loads(info["decks"][seat])["name"].endswith("(random)"))
                else:
                    self.assertEqual(info["decks"][seat], kept["decks"][seat], "the list it would have had")
        self.assertAlmostEqual(random / 1600, 0.3, delta=0.04)

    def test_match_episodes_run_and_a_random_deck_is_never_asked_to_sideboard(self):
        rb = rb_py()
        env = rb.MatchEnv(8, seed=12, decks="pool", bo3_share=1.0, threads=2, side_steps=True, random_share=0.5)
        listed_asked = 0
        episodes = []
        for _ in range(8000):
            for g, kind in enumerate(env.kinds()):
                if kind == "sideboard":
                    self.assertFalse(env.info(g)["random_decks"][env.actor(g)], "a random deck has no sideboard")
                    listed_asked += 1
            for row in env.step_random():
                if row["type"] == "episode":
                    episodes.append(row)
            if len(episodes) >= 12:
                break
        self.assertGreaterEqual(len(episodes), 12)
        self.assertGreater(listed_asked, 0, "the pool's lists still sideboard")
        later = [row for row in episodes if row["games"] >= 2 and any(row["random_decks"].values())]
        self.assertTrue(later, "a random deck played on past game 1")
        self.assertTrue(any(not any(row["random_decks"].values()) for row in episodes), "and some episodes have none")

    def test_the_same_seed_deals_and_plays_the_same(self):
        rb = rb_py()
        made = dict(decks="pool", threads=2, deck_sampling="mix", random_share=0.3)
        for kind, extra in ((rb.VecEnv, {}), (rb.MatchEnv, dict(bo3_share=0.5, side_steps=True))):
            one, two = kind(16, seed=3, **made, **extra), kind(16, seed=3, **made, **extra)
            self.assertEqual(self.dealt(one), self.dealt(two))
            self.assertGreater(self.random_seats(one), 0)
            self.assertNotEqual(self.dealt(one), self.dealt(kind(16, seed=4, **made, **extra)))
            rows, after = self.played(one, 500)
            self.assertGreater(sum(map(len, rows)), 0, "games ended and were dealt again")
            self.assertEqual((rows, after), self.played(two, 500))


class MatchRows(unittest.TestCase):
    """The bookkeeping of a match's decisions, by hand, with no network."""

    SCHEMA = None

    def rollout(self):
        rb = rb_py()
        return Rollout(rb.obs_schema(), 4), rb

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_match_rows_wait_for_the_match_and_game_rows_do_not(self):
        rollout, rb = self.rollout()
        env = rb.MatchEnv(1, seed=3, decks=["irelia"], threads=1, side_steps=True)
        obs = env.observe()
        labels = env.labels()
        games = np.array([0])
        fill = dict(actions=np.array([0]), logp=np.array([-1.0]), legal=np.array([3]))

        def add(kind, seat, episode, value):
            rollout.add(obs, labels, games, np.array([seat]), np.array([episode]), fill["actions"], fill["logp"], np.array([value]), fill["legal"], np.array([kind], dtype=np.int8))

        add(BATTLEFIELD, 0, 0, 0.5)
        add(BATTLEFIELD, 1, 0, 0.5)
        add(ORDER, 0, 0, 0.5)
        add(GAME, 0, 0, 0.5)
        add(GAME, 1, 0, 0.5)
        rollout.end_game(0, 0, (1.0, 0.0))
        rollout.note_presented(0, [17, 23])
        window = rollout.close(1.0, 0.95)
        kinds = rollout.fields["kind"][window.index]
        self.assertEqual(kinds.tolist(), [GAME, GAME], "the game's rows, and not the match's")
        self.assertEqual(rollout.held["fields"]["kind"].tolist(), [BATTLEFIELD, BATTLEFIELD, ORDER])
        self.assertEqual(rollout.held["fields"]["opp_bf"].tolist(), [23, 17, -1], "each hears the other's")
        rollout.next_window()
        self.assertEqual(rollout.size, 3)
        rollout.end_match(0, 0, (1.0, 0.0))
        self.assertEqual(rollout.match_rows_ending().tolist(), [0, 1, 2])
        window = rollout.close(1.0, 0.95)
        self.assertEqual(len(window.index), 3)
        self.assertEqual(rollout.held["fields"]["kind"].tolist(), [])
        got = dict(zip(window.index.tolist(), window.returns.tolist()))
        # Side a won. By hand from 0.5: its last row gets 1.0, and the one before 0.5 + 0.95 x 0.5.
        self.assertAlmostEqual(got[0], 0.975, places=4)
        self.assertAlmostEqual(got[2], 1.0, places=4)
        self.assertAlmostEqual(got[1], 0.0, places=4)

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_a_dropped_match_trains_nothing(self):
        rollout, rb = self.rollout()
        env = rb.MatchEnv(1, seed=3, decks=["irelia"], threads=1)
        obs = env.observe()
        labels = env.labels()
        rollout.add(obs, labels, np.array([0]), np.array([0]), np.array([0]), np.array([0]), np.array([-1.0]), np.array([0.5]), np.array([3]), np.array([BATTLEFIELD], dtype=np.int8))
        rollout.end_match(0, 0, DROPPED)
        self.assertEqual(len(rollout.match_rows_ending()), 0)
        window = rollout.close(1.0, 0.95)
        self.assertEqual(len(window.index), 0)
        self.assertEqual(len(rollout.held["fields"]["kind"]), 0)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Training(unittest.TestCase):
    def test_updates_train_every_head_of_the_match_layer(self):
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, match_config(ppo=dict(steps_per_update=64), env=dict(games=12, bo3_share=1.0, decks=["irelia", "yi"])))
            t.start()
            trained = {}
            before = state_copy(t.net)
            for _ in range(10):
                t.collect()
                ppo_module.refresh_match_rows(t.net, t.rollout, t.rollout.match_rows_ending(), t.cfg.ppo.chunk, t.cfg.ppo.train_tokens, t.device, t.amp)
                window = t.rollout.close(1.0, 0.95)
                if len(window.index):
                    ratios = []
                    metrics = ppo_module.update(t.net, t.optimizer, t.scaler, t.rollout, window, t.cfg, 0.01, t.rngs["batches"], t.device, t.amp, check_ratio=ratios)
                    for key in ("match_policy_loss", "match_value_loss", "opp_battlefield_loss"):
                        if key in metrics:
                            trained[key] = metrics[key]
                    self.assertFalse(any(np.isnan(v) for v in metrics.values() if isinstance(v, float)), metrics)
                t.rollout.next_window()
                if len(trained) == 3:
                    break
            self.assertEqual(set(trained), {"match_policy_loss", "match_value_loss", "opp_battlefield_loss"}, trained)
            moved = state_copy(t.net)
            for head in ("match_value.0.weight", "battlefield_guess.0.weight"):
                self.assertFalse(torch.equal(before[head], moved[head]), head)
            t.log.close()

    def test_match_rows_ratio_is_one_after_the_refresh(self):
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, match_config(ppo=dict(steps_per_update=64), env=dict(games=12, bo3_share=0.0, decks=["irelia", "yi"]), net=dict(overrides=dict(TINY_NET, name_dropout=0.3))))
            t.start()
            for _ in range(10):
                t.collect()
                rows = t.rollout.match_rows_ending()
                ppo_module.refresh_match_rows(t.net, t.rollout, rows, t.cfg.ppo.chunk, t.cfg.ppo.train_tokens, t.device, t.amp)
                window = t.rollout.close(1.0, 0.95)
                if len(rows):
                    # Scored again in training mode with the window's names: the same network.
                    t.net.train()
                    arrays = t.rollout.obs.take(rows)
                    out = t.net(ppo_module.to_tensors(arrays, t.device), heads="all", cut=True)
                    actions = torch.from_numpy(t.rollout.fields["action"][rows].astype(np.int64))
                    logp, _ = ppo_module.masked_policy(out["policy"], actions)
                    ratio = torch.exp(logp - torch.from_numpy(t.rollout.fields["logp"][rows]))
                    self.assertLess(float((ratio - 1).abs().max()), 0.002)
                    t.net.eval()
                    t.log.close()
                    return
                t.rollout.next_window()
            self.fail("no match ended")

    def test_a_resumed_run_is_the_run_that_did_not_stop(self):
        """In the middle of best-of-threes, on the CPU: games, match decisions held over, weights."""
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            cfg = match_config(run=dict(updates=4, checkpoint_every=2), env=dict(bo3_share=1.0, decks=["irelia", "yi"]))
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
            self.assertEqual(whole.deals_digest(), two.deals_digest())
            self.assertEqual(whole.match_number.tolist(), two.match_number.tolist())
            self.assertEqual(whole.totals, two.totals)
            self.assertGreater(len(two.rollout.obs), 0)

    def test_rust_agents_answer_every_kind(self):
        rb = rb_py()
        env = rb.MatchEnv(4, seed=8, decks=["irelia", "yi"], threads=2, side_steps=True)
        from .league import agent_spec

        spec = agent_spec("random")
        kinds = set()
        for _ in range(600):
            kinds |= {k for k in env.kinds() if k}
            picks = env.agent_picks(spec, env.awaiting())
            env.step(dict(zip(env.awaiting(), picks)))
            if len(kinds) == 4:
                break
        self.assertEqual(kinds, {"battlefield", "order", "game", "sideboard"})
        self.assertEqual(env.agent_errors, 0)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Gate(unittest.TestCase):
    def test_the_gate_pairs_its_deals_and_the_same_decisions_split(self):
        rb = rb_py()
        net = tiny_net(rb)
        rng = np.random.default_rng(1)
        result = summarize_match(play_match_pairs(rb, net, ["irelia", "vex"], 2, 7, 2, "cpu", False, 16, rng))
        self.assertEqual(result["pairs"], 2)
        self.assertEqual(result["reasons"].get("decided", 0), 4)
        self.assertGreaterEqual(result["games"], 8)
        self.assertTrue(result["matchups"])

    def test_with_nothing_left_to_chance_the_sides_are_the_same_player(self):
        """The same network on both sides, greedy, so each pair's two matches are one match seen from each side."""
        rb = rb_py()
        net = tiny_net(rb)
        rng = np.random.default_rng(1)
        result = play_match_pairs(rb, net, ["irelia", "vex"], 2, 7, 2, "cpu", False, 16, rng, baseline=())
        scores = result["scores"]
        self.assertTrue((scores[:, 0] + scores[:, 1] == 1.0).all(), scores)


class Loading(unittest.TestCase):
    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_a_checkpoint_from_before_b8_loads(self):
        rb = rb_py()
        net = tiny_net(rb)
        old = state_copy(net)
        for key in list(old):
            if key.startswith("readers.match.") or key == "side_done_bias":
                del old[key]
        old["readers.match.numeric_proj.weight"] = torch.zeros(32, 16)
        old["policy.1.weight"] = old["policy.1.weight"] + 1.0
        fresh = tiny_net(rb)
        checkpoint_module.load_network(fresh, old)
        self.assertTrue(torch.equal(state_copy(fresh)["policy.1.weight"], old["policy.1.weight"]))
        self.assertEqual(fresh.side_done_bias.item(), 3.0)

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_anything_else_missing_is_refused(self):
        rb = rb_py()
        net = tiny_net(rb)
        old = state_copy(net)
        del old["policy.1.weight"]
        with self.assertRaises(SystemExit):
            checkpoint_module.load_network(tiny_net(rb), old)


if __name__ == "__main__":
    unittest.main()
