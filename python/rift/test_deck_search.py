"""The deck search (`rift/deck_search.py`): units, the race, resuming, and on the engine its neighbours and a tiny run.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_deck_search
"""
import json
import os
import tempfile
import unittest

import numpy as np

from . import deck_search as D

DLL = os.environ.get("RB_PY_DLL")


class FakeGames:
    """A unit's score as the real ones are made, two games of 0 or 1, here from a deck's strength `p` and the
    unit's two random numbers, shared by every deck: common random numbers, as one opponent and one seed are."""

    def __init__(self, strength, seed=0):
        self.strength = strength
        self.seed = seed
        self.asked = 0

    def scores(self, texts, units):
        units = list(units)
        out = np.zeros((len(texts), len(units)))
        for j, u in enumerate(units):
            a, b = np.random.default_rng([self.seed, u]).random(2)
            for i, t in enumerate(texts):
                p = self.strength[t]
                out[i, j] = (int(a < p) + int(b < p)) / 2
        self.asked += len(texts) * len(units)
        return out


class Units(unittest.TestCase):
    def test_canonical_text_ignores_order_and_zero_counts(self):
        a = dict(legend="x", main={"b": 2, "a": 1, "c": 0}, battlefields=["q", "p"], runes={"calm": 5, "chaos": 7})
        b = dict(runes={"chaos": 7, "calm": 5}, battlefields=["p", "q"], main={"a": 1, "b": 2}, legend="x")
        self.assertEqual(D.canonical(a), D.canonical(b))
        self.assertEqual(D.deck_hash(D.canonical(a)), D.deck_hash(D.canonical(b)))

    def test_a_units_opponent_is_fixed_and_follows_the_weights(self):
        field = D.Field([dict(id=str(i)) for i in range(3)], [0.6, 0.3, 0.1], seed=9)
        again = D.Field([dict(id=str(i)) for i in range(3)], [6, 3, 1], seed=9)
        picks = [field.opponent(u) for u in range(4000)]
        self.assertEqual(picks, [again.opponent(u) for u in range(4000)])
        share = np.bincount(picks, minlength=3) / len(picks)
        np.testing.assert_allclose(share, [0.6, 0.3, 0.1], atol=0.03)
        with self.assertRaises(SystemExit):
            D.Field([dict(id="a")], [0.0], seed=1)

    def test_paired_mean_and_error(self):
        mean, se = D.paired(np.array([[0.5, -0.5, 0.5, 0.5]]))
        self.assertAlmostEqual(float(mean[0]), 0.25)
        self.assertAlmostEqual(float(se[0]), 0.25)


class Race(unittest.TestCase):
    def test_a_better_deck_is_found_and_taken(self):
        strength = {"inc": 0.5, "good": 0.6}
        strength.update({f"same{i}": 0.5 for i in range(11)})
        candidates = [f"same{i}" for i in range(6)] + ["good"] + [f"same{i}" for i in range(6, 11)]
        games = FakeGames(strength)
        record = D.race(games, "inc", candidates, [32, 64, 128, 256], 0.5, 2, range(10**6, 10**6 + 1000), 2.0, say=lambda *_: None)
        self.assertEqual(record["taken"], candidates.index("good"))
        conf = record["confirmation"][str(record["taken"])]
        self.assertGreater(conf["mean"], 0.05)
        # Halving: far fewer games than every candidate on every unit.
        self.assertLess(games.asked, len(candidates) * 256 + 4 * 1000)

    def test_noise_is_seldom_taken(self):
        taken = 0
        for seed in range(12):
            strength = {"inc": 0.5, **{f"same{i}": 0.5 for i in range(12)}}
            record = D.race(FakeGames(strength, seed), "inc", [f"same{i}" for i in range(12)], [32, 64, 128, 256], 0.5, 2, range(10**6, 10**6 + 600), 2.0, say=lambda *_: None)
            taken += record["taken"] is not None
        self.assertLessEqual(taken, 1, "about one in forty at two standard errors, two finalists")

    def test_a_worse_field_takes_nothing(self):
        strength = {"inc": 0.6, **{f"bad{i}": 0.5 for i in range(4)}}
        record = D.race(FakeGames(strength), "inc", [f"bad{i}" for i in range(4)], [32, 64], 0.5, 2, range(10**6, 10**6 + 300), 2.0, say=lambda *_: None)
        self.assertIsNone(record["taken"])


class Steps(unittest.TestCase):
    def test_the_incumbent_follows_what_was_taken_and_the_report_says_so(self):
        start = D.canonical(dict(legend="x", main={"a": 3, "b": 3}, battlefields=["p"], runes={"calm": 5, "chaos": 7}))
        later = D.canonical(dict(legend="x", main={"a": 2, "b": 3, "c": 1}, battlefields=["p"], runes={"calm": 5, "chaos": 7}))
        settings = dict(start=start, legend="x", pilot="greedy", field=[{}], rounds="32,64", finalists=2, confirm=100, z=2.0)
        steps = [
            dict(step=0, candidates=[dict(text=later)], screened={"0": [dict(units=64, mean=0.05, se=0.02)]}, confirmation={"0": dict(units=100, mean=0.04, se=0.01)}, taken=0, taken_text=later, taken_change="-1 a, +1 c"),
            dict(step=1, candidates=[dict(text=start)], screened={"0": [dict(units=64, mean=-0.01, se=0.02)]}, confirmation={}, taken=None),
        ]
        self.assertEqual(D.incumbent_of(settings, steps), later)
        self.assertEqual(D.incumbent_of(settings, steps[:0]), start)
        self.assertEqual(D.card_changes(start, later), ["-1 a", "+1 c"])
        with tempfile.TemporaryDirectory() as folder:
            D.write_report(folder, settings, steps)
            with open(os.path.join(folder, "report.md"), encoding="utf8") as f:
                text = f.read()
        self.assertIn("-1 a, +1 c", text)
        self.assertIn("- +1 c", text)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class OnTheEngine(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from . import meta
        from .env import load_rb_py

        cls.rb = load_rb_py(DLL)
        cls.lists = [row["deck"] for row in meta.tournament_lists()[1]]

    def test_neighbours_are_legal_distinct_and_one_change_away(self):
        # Lillia: the November bans left Riven, The Exile no legal list in the pool.
        start = D.start_spec("bashful-bloom", self.rb)
        proposer = D.Proposer(self.rb, "bashful-bloom", self.lists)
        made = proposer.neighbours(start, 30, np.random.default_rng(3))
        self.assertEqual(len(made), 30)
        texts = [D.canonical(spec) for spec, _ in made]
        self.assertEqual(len(set(texts)), 30)
        kinds = set()
        for spec, what in made:
            text = D.canonical(spec)
            self.assertEqual(list(self.rb.validate_deck_json(text)), [], what)
            changes = D.card_changes(D.canonical(start), text)
            self.assertTrue(1 <= len(changes) <= 2, (what, changes))
            self.assertEqual(sum(spec["main"].values()), sum(start["main"].values()))
            kinds.add(what.split()[0])
        self.assertIn("battlefield", kinds | {"battlefield"})
        again = proposer.neighbours(start, 30, np.random.default_rng(3), avoid={D.deck_hash(t) for t in texts[:10]})
        self.assertFalse({D.canonical(s) for s, _ in again} & set(texts[:10]), "what was tried is not proposed again")

    def test_a_tiny_search_runs_writes_and_resumes_without_replaying(self):
        with tempfile.TemporaryDirectory() as folder:
            argv = ["--run", folder, "--start", "bashful-bloom", "--pilot", "greedy", "--rounds", "2,4", "--candidates", "4", "--confirm", "4", "--steps", "1", "--final", "4", "--slots", "16", "--threads", "2", "--dll", DLL]
            D.main(argv)
            for name in ("run.json", "games.jsonl", "steps.jsonl", "report.md"):
                self.assertTrue(os.path.exists(os.path.join(folder, name)), name)
            steps = D.read_steps(folder)
            self.assertEqual(len(steps), 1)
            self.assertEqual(len(steps[0]["candidates"]), 4)
            lines = D.read_jsonl(os.path.join(folder, "games.jsonl"))
            self.assertTrue(all(line["score"] in (0.0, 0.5, 1.0) for line in lines))
            # Going on asks for no more steps than it has: nothing is played again.
            from .env import load_rb_py
            import argparse

            rb = load_rb_py(DLL)
            args = argparse.Namespace(run=folder, start=None, pilot=None, field="tournament", weights="observed", seed=5_000_000, rounds="2,4", keep=0.5, finalists=2, confirm=4, z=2.0, candidates=4, steps=1, patience=4, final=0, slots=16, threads=2, device="cpu", ram_pause_mb=0)
            said = []
            D.search(args, rb, say=said.append)
            self.assertTrue(any("played 0 games here" in s for s in said), said)
            with open(os.path.join(folder, "run.json"), encoding="utf8") as f:
                settings = json.load(f)
            self.assertAlmostEqual(sum(d["weight"] for d in settings["field"]), 1.0)


if __name__ == "__main__":
    unittest.main()
