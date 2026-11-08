"""The viewer's network bot (`rift.netplay`, `rb_py.LiveGame`), on the CPU: a followed game reads
exactly as a `VecEnv` slot, rune moves fold into the decision they pay for, the protocol, and the
refusal of a checkpoint from another observation.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_netplay

Tests that need the environment are skipped without RB_PY_DLL. A whole game through the viewer
is `sim/viewer/netbot.test.ts`.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

import numpy as np

from .test_ppo import DLL, rb_py


def same_arrays(test, a, b, where):
    test.assertEqual(sorted(a), sorted(b), where)
    for name in a:
        test.assertTrue(np.array_equal(a[name], b[name]), f"{where}: {name} differs")


def runes_first(move):
    """A move whose actions start with rune abilities: their count, or 0."""
    actions = json.loads(move["actions"])
    n = 0
    for a in actions[:-1]:
        if a["type"] != "activateAbility":
            break
        n += 1
    return n


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Followed(unittest.TestCase):
    def test_a_followed_game_reads_as_a_vecenv_slot(self):
        rb = rb_py()
        for seed in (5, 11):
            env = rb.VecEnv(1, seed=seed, decks=["yi", "vex", "kennen", "irelia"], threads=1, after=True)
            info = env.info(0)
            game = rb.LiveGame(info["decks"][0], info["decks"][1], info["seed"], after=True)
            rng = np.random.default_rng(seed)
            for step in range(4000):
                same_arrays(self, env.observe(), game.observe(), f"seed {seed} step {step}")
                moves = env.moves(0, labels=False)
                self.assertEqual(len(moves), len(game.moves()))
                pick = int(rng.integers(len(moves)))
                finished = env.step({0: pick})
                game.apply(moves[pick]["actions"])
                if finished:
                    self.assertEqual(finished[0]["winner"], game.winner)
                    break
            self.assertIsNotNone(game.winner)

    def test_rune_moves_are_recorded_with_the_move_they_pay_for(self):
        # A person taps the runes one move at a time (`runeMoves`); a bot's move carries them.
        rb = rb_py()
        env = rb.VecEnv(1, seed=3, decks=["yi", "vex"], threads=1)
        info = env.info(0)
        game = rb.LiveGame(info["decks"][0], info["decks"][1], info["seed"])
        folded = 0
        for step in range(400):
            moves = env.moves(0, labels=False)
            paid = [i for i, m in enumerate(moves) if runes_first(m) > 0]
            pick = paid[0] if paid else len(moves) - 1
            actions = json.loads(moves[pick]["actions"])
            taps = runes_first(moves[pick])
            for a in actions[:taps]:
                game.apply(json.dumps([a]))
            game.apply(json.dumps(actions[taps:]))
            folded += taps
            if env.step({0: pick}):
                break
            same_arrays(self, env.observe(), game.observe(), f"step {step}")
        self.assertGreater(folded, 0)

    def test_hashes_and_refusals(self):
        rb = rb_py()
        game = rb.LiveGame("yi", "vex", 7)
        start = game.hash()
        self.assertRegex(start, "^[0-9a-f]{16}$")
        self.assertEqual(rb.LiveGame("yi", "vex", 7).hash(), start)
        self.assertNotEqual(rb.LiveGame("yi", "vex", 8).hash(), start)
        other = "p2" if game.actor() == "p1" else "p1"
        with self.assertRaises(ValueError):
            game.observe(other)
        with self.assertRaises(ValueError):
            game.apply(json.dumps([{"type": "endTurn", "playerId": other}]))
        self.assertEqual(game.hash(), start)
        self.assertEqual(game.steps, 0)
        with self.assertRaises(ValueError):
            game.search(other, sims=4, worlds=2)
        with self.assertRaises(ValueError):
            game.search(sims=4, worlds=2, sampler="psychic")

    def test_a_live_search_does_not_see_the_opponents_deck(self):
        # The same deal with one card of p2's list another card: wherever it lies in p2's deck
        # unseen, p1's search, run in full through `LiveGame.search` and `rift.search.run_job`,
        # is the same to the last bit. `rb-sim/tests/search_live.rs` does this for every secret.
        from .evaluate import network_from_checkpoint
        from .netplay import make_tiny
        from .search import run_job

        rb = rb_py()
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "tiny.pt")
            make_tiny(path, rb)
            net, _ = network_from_checkpoint(path, rb, "cpu")
        yi, vex, kennen = (json.loads(rb.proper_deck(n)[0]) for n in ("yi", "vex", "kennen"))
        new_card = next(c for c in kennen["main"] if c not in vex["main"] and c != kennen.get("champion"))
        old_card = list(vex["main"])[-1]
        other = dict(vex, main={(new_card if c == old_card else c): n for c, n in vex["main"].items()})
        games = [rb.LiveGame(json.dumps(yi), json.dumps(d), 21, after=True) for d in (vex, other)]
        self.assertNotEqual(games[0].hash(), games[1].hash(), "the two deals should differ")
        rng = np.random.default_rng(21)
        compared = 0
        for step in range(300):
            moves = [g.moves() for g in games]
            if not moves[0] or [m["actions"] for m in moves[0]] != [m["actions"] for m in moves[1]]:
                break  # over, or the changed card has come to light
            if games[0].actor() == "p1" and len(moves[0]) > 1 and compared < 12:
                results = [run_job(net, g.search("p1", sims=8, worlds=2, threads=2), 8, "cpu", False)[0][0] for g in games]
                for key in ("pick", "visits", "policy", "q", "prior", "root_value", "evals", "nodes"):
                    self.assertEqual(results[0][key], results[1][key], f"step {step}: {key}")
                self.assertEqual(results[0]["errors"], 0, results[0]["first_error"])
                self.assertFalse(results[0]["root_mismatch"])
                compared += 1
            pick = int(rng.integers(len(moves[0])))
            for g in games:
                g.apply(moves[0][pick]["actions"])
        self.assertGreaterEqual(compared, 6, f"only {compared} decisions compared, to step {step}")


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Protocol(unittest.TestCase):
    def test_the_server_follows_a_game_and_stops_at_a_wrong_hash(self):
        from .netplay import Refused, Server, make_tiny
        from .evaluate import network_from_checkpoint

        rb = rb_py()
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "tiny.pt")
            make_tiny(path, rb)
            net, _ = network_from_checkpoint(path, rb, "cpu")
        server = Server(rb, net, "cpu")
        decks = [json.loads(rb.proper_deck("yi")[0]), json.loads(rb.proper_deck("vex")[0])]
        texts = [json.dumps(d) for d in decks]
        twin = rb.LiveGame(texts[0], texts[1], 9, after=True)
        self.assertEqual(server.handle(dict(op="new", game="g", decks=texts, seed=9, picks=[None, None]))["hash"], twin.hash())
        for _ in range(40):
            if twin.winner is not None:
                break
            seat = twin.actor()
            answer = server.handle(dict(op="choose", game="g", seat=seat))
            self.assertEqual(answer["o"], twin.legal_summary()["o"])
            self.assertEqual(answer["actions"], twin.moves()[answer["pick"]]["actions"])
            want = twin.apply(answer["actions"])
            self.assertEqual(server.handle(dict(op="apply", game="g", actions=answer["actions"], hash=want))["hash"], want)
        bf = server.handle(dict(op="battlefield", mine=texts[0], theirs=texts[1], seed=4))
        self.assertIn(bf["battlefield"], decks[0]["battlefields"])
        self.assertEqual(bf["options"], decks[0]["battlefields"])
        move = twin.moves()[0]["actions"]
        with self.assertRaises(Refused) as caught:
            server.handle(dict(op="apply", game="g", actions=move, hash="0" * 16))
        self.assertIn("out of step", str(caught.exception))
        dump = str(caught.exception).rsplit(" ", 1)[1]
        self.assertTrue(os.path.exists(dump))
        os.remove(dump)
        with self.assertRaises(Refused):
            server.handle(dict(op="choose", game="g", seat=twin.actor()))

    def test_a_searched_game(self):
        # `new` with `search` settings: every choice with more than one move is searched.
        from .netplay import Server, make_tiny
        from .evaluate import network_from_checkpoint

        rb = rb_py()
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "tiny.pt")
            make_tiny(path, rb)
            net, _ = network_from_checkpoint(path, rb, "cpu")
        server = Server(rb, net, "cpu")
        plain = Server(rb, net, "cpu")
        texts = [rb.proper_deck("kennen")[0], rb.proper_deck("irelia")[0]]
        twin = rb.LiveGame(texts[0], texts[1], 13, after=True)
        new = dict(op="new", decks=texts, seed=13, picks=[None, None])
        self.assertEqual(server.handle(dict(new, game="s", search="sims=8,worlds=2"))["search"], dict(sims=8, worlds=2))
        self.assertIsNone(plain.handle(dict(new, game="p"))["search"])
        # One world and no simulations is the network alone.
        self.assertEqual(server.handle(dict(new, game="z", search="sims=0,worlds=1"))["search"], dict(sims=0, worlds=1))
        with self.assertRaises(ValueError):
            server.handle(dict(new, game="x", search="sims=8,depth=2"))
        searched = 0
        for _ in range(60):
            if twin.winner is not None:
                break
            seat = twin.actor()
            answer = server.handle(dict(op="choose", game="s", seat=seat))
            self.assertEqual(answer["o"], twin.legal_summary()["o"])
            self.assertEqual(answer["actions"], twin.moves()[answer["pick"]]["actions"])
            self.assertEqual(server.handle(dict(op="choose", game="z", seat=seat))["pick"], plain.handle(dict(op="choose", game="p", seat=seat))["pick"])
            if answer["count"] > 1:
                searched += 1
                self.assertGreater(answer["sims"], 0)
                self.assertTrue(0.0 <= answer["win"] <= 1.0 and 0.0 <= answer["p"] <= 1.0)
            want = twin.apply(answer["actions"])
            for game in ("s", "z", "p"):
                target = plain if game == "p" else server
                self.assertEqual(target.handle(dict(op="apply", game=game, actions=answer["actions"], hash=want))["hash"], want)
        self.assertGreater(searched, 5)

    def test_a_checkpoint_from_another_observation_is_refused(self):
        from .netplay import make_tiny

        rb = rb_py()
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "other.pt")
            make_tiny(path, rb, mismatch=True)
            here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
            done = subprocess.run([sys.executable, "-m", "rift.netplay", "--checkpoint", path], cwd=here, capture_output=True, timeout=300, env={**os.environ, "RB_PY_DLL": DLL})
        first = json.loads(done.stdout.decode("utf-8").splitlines()[0])
        self.assertFalse(first["ready"])
        self.assertIn("different observation", first["error"])
        self.assertIn("effect vocabulary", first["error"])
        self.assertEqual(done.returncode, 1)


if __name__ == "__main__":
    unittest.main()
