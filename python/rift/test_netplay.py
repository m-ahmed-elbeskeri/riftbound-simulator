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
            # The coach's view of the same decision: every legal move's probability, the greedy pick the likeliest.
            advice = server.handle(dict(op="advise", game="g", seat=seat))
            self.assertEqual(advice["o"], answer["o"])
            self.assertEqual([m["actions"] for m in advice["moves"]], [m["actions"] for m in twin.moves()])
            probs = [m["p"] for m in advice["moves"]]
            self.assertAlmostEqual(sum(probs), 1.0, places=4)
            if len(probs) > 1:
                self.assertEqual(int(np.argmax(probs)), answer["pick"])
                self.assertAlmostEqual(advice["win"], answer["win"], places=5)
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
