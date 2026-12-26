"""The deck finder (`rift/deck_finder.py`): styles, new decks, the surrogate and crossover; on the engine a tiny run
through two epochs and the check, and a training run dealing the decks it found.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_deck_finder
"""
import json
import os
import tempfile
import unittest

import numpy as np

from . import deck_finder as F

DLL = os.environ.get("RB_PY_DLL")


class Styles(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cards = F.Cards()

    def test_interaction_is_reactions_removal_counters_and_moves_on_spells_and_gear(self):
        self.assertTrue(self.cards.interacts["defy"], "a counter, and a reaction")
        self.assertTrue(self.cards.interacts["charm"], "moves an enemy unit")
        self.assertTrue(self.cards.interacts["unchecked-power"], "deals damage")
        self.assertFalse(self.cards.interacts["ravenbloom-student"], "a unit")
        self.assertFalse(self.cards.interacts["sprite-burst"], "makes tokens")

    def test_a_decks_style_and_cell(self):
        spec = dict(legend="bashful-bloom", main={"charm": 3, "ravenbloom-student": 3, "sprite-burst": 2})
        curve, units, interaction = self.cards.style(spec)
        self.assertAlmostEqual(curve, (3 * 1 + 3 * 2 + 2 * 5) / 8)
        self.assertAlmostEqual(units, 3 / 8)
        self.assertEqual(interaction, 3.0)
        edges = [[2.0, 3.0], [0.3, 0.5], [6.0, 10.0]]
        self.assertEqual(F.cell_of((curve, units, interaction), edges), "1,1,0")
        self.assertEqual(F.cell_of((3.5, 0.6, 12.0), edges), "2,2,2")

    def test_edges_cut_real_decks_in_thirds(self):
        from . import meta

        decks = [row["deck"] for row in meta.manifest()["train"]]
        edges = F.style_edges(self.cards, decks)
        cells = [F.cell_of(self.cards.style(d), edges) for d in decks]
        for axis in range(3):
            counts = np.bincount([int(c.split(",")[axis]) for c in cells], minlength=3)
            self.assertTrue((counts > len(decks) / 6).all(), (axis, counts))


class NewDecks(unittest.TestCase):
    def test_overlap_and_what_is_new(self):
        a = {"x": 3, "y": 3, "z": 2}
        self.assertAlmostEqual(F.overlap(a, {"x": 3, "y": 1}), 4 / 8)
        self.assertAlmostEqual(F.overlap(a, a), 1.0)
        real = {"l": [{"x": 3, "y": 3, "q": 2}, {"q": 8}]}
        self.assertAlmostEqual(F.nearest_list(dict(legend="l", main=a), real), 6 / 8)
        self.assertEqual(F.nearest_list(dict(legend="nobody-plays-it", main=a), real), 0.0)


class SurrogateLearns(unittest.TestCase):
    def test_it_ranks_by_the_cards_that_win_and_is_unsure_of_what_it_never_saw(self):
        cards = F.Cards()
        rng = np.random.default_rng(1)
        pool = [c for c in cards.main_ids if cards.kind[c] == "unit"][:30]
        good = pool[0]

        def deck(i):
            r = np.random.default_rng(i)
            main = {c: int(r.integers(1, 4)) for c in r.choice(pool[1:20], 8, replace=False)}
            if r.random() < 0.5:
                main[good] = 3
            return dict(legend=cards.legend_ids[0], main=main, battlefields=[])

        specs = [deck(i) for i in range(120)]
        scores = [0.4 + 0.2 * (s["main"].get(good, 0) == 3) + 0.02 * rng.standard_normal() for s in specs]
        sur = F.Surrogate(cards, members=6, ridge=1.0).fit(specs, scores, np.full(len(specs), 32.0), rng)
        mean, spread = sur.predict([dict(specs[0], main={**specs[0]["main"], good: 3}), dict(specs[0], main={k: v for k, v in specs[0]["main"].items() if k != good})])
        self.assertGreater(mean[0] - mean[1], 0.1)
        unseen = dict(legend=cards.legend_ids[0], main={c: 3 for c in pool[20:28]}, battlefields=[])
        self.assertGreater(sur.predict([unseen])[1][0], spread.mean())


class Crossover(unittest.TestCase):
    def test_a_child_keeps_the_size_the_copies_and_the_champion(self):
        a = dict(legend="l", champion="champ", main={"champ": 1, "a": 3, "b": 3, "c": 3}, battlefields=["p", "q", "r"], runes={"x": 7, "y": 5})
        b = dict(legend="l", champion="champ", main={"champ": 2, "d": 3, "e": 3, "f": 2}, battlefields=["r", "s", "t"], runes={"x": 6, "y": 6})
        seen = set()
        for seed in range(40):
            child = F.crossover(a, b, np.random.default_rng(seed))
            self.assertEqual(sum(child["main"].values()), 10)
            self.assertTrue(all(1 <= n <= 3 for n in child["main"].values()))
            self.assertGreaterEqual(child["main"]["champ"], 1)
            self.assertEqual(len(set(child["battlefields"])), 3)
            self.assertTrue(set(child["battlefields"]) <= {"p", "q", "r", "s", "t"})
            self.assertIn(child["runes"], (a["runes"], b["runes"]))
            self.assertTrue(set(child["main"]) <= set(a["main"]) | set(b["main"]))
            seen.add(json.dumps(child["main"], sort_keys=True))
        self.assertGreater(len(seen), 10, "children differ")


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class OnTheEngine(unittest.TestCase):
    """A tiny run, the greedy Rust agent piloting: two Legends, a meta and a scratch island each."""

    def run_main(self, *argv):
        F.main(list(argv) + ["--dll", DLL, "--slots", "32", "--threads", "2"])

    def test_two_epochs_the_nursery_protection_training_decks_and_the_check(self):
        with tempfile.TemporaryDirectory() as run:
            settings = ["--field", "bashful-bloom,relentless-storm", "--weights", "uniform", "--rounds", "2,4", "--children", "3",
                        "--oversample", "2", "--surrogate-min", "6", "--scratch-seeds", "3", "--nursery", "1", "--graduate", "2",
                        "--deep", "6", "--migrate-every", "1", "--confirm", "6", "--train-new", "2", "--carry", "2", "--scratch-fresh", "1"]
            self.run_main("build", "--run", run, "--pilot", "greedy", "--generations", "2", *settings)
            s, st = F.load(run)
            self.assertEqual(s["legends"], ["bashful-bloom", "relentless-storm"])
            kinds = sorted((i["legend"], i["kind"]) for i in st["islands"])
            self.assertEqual(kinds, [("bashful-bloom", "meta"), ("bashful-bloom", "scratch"), ("relentless-storm", "meta"), ("relentless-storm", "scratch")])
            self.assertEqual(st["generation"], 2)
            self.assertTrue(all(i["field"] == "meta" for i in st["islands"]), "graduated after the nursery")
            for isl in st["islands"]:
                self.assertTrue(isl["cells"], isl["id"])
                if isl["kind"] == "scratch":
                    for h in isl["cells"].values():
                        self.assertEqual(st["decks"][h]["origin"], "scratch", "a scratch island never receives a tournament-based deck")
            gens = F.read_jsonl(os.path.join(run, "generations.jsonl"))
            self.assertEqual([g["generation"] for g in gens], [0, 1])
            self.assertTrue(os.path.exists(os.path.join(run, "epoch-0", "nursery", "games.jsonl")))
            # Going on to the same generation plays nothing.
            before = os.path.getsize(os.path.join(run, "epoch-0", "meta", "games.jsonl"))
            self.run_main("build", "--run", run, "--generations", "2")
            self.assertEqual(os.path.getsize(os.path.join(run, "epoch-0", "meta", "games.jsonl")), before)
            # Closing the epoch: confirmations, and decks for training, every one legal.
            self.run_main("decks", "--run", run)
            s, st = F.load(run)
            closed = st["epochs"][0]["closed"]
            self.assertEqual(sorted(closed["confirmed"]), ["bashful-bloom", "relentless-storm"])
            self.assertTrue(closed["new"], "scratch decks are new")
            from .env import load_rb_py

            rb = load_rb_py(DLL)
            found = F.FoundDecks(os.path.join(run, "epoch-0", "train-decks.txt"), rb, say=lambda *_: None)
            self.assertEqual(len(found.dealt()), len(closed["train"]))
            # The next epoch: a new field and pilot, islands begun again from their best.
            self.run_main("next", "--run", run, "--pilot", "uniform")
            self.run_main("build", "--run", run, "--generations", "1")
            s, st = F.load(run)
            self.assertEqual(len(st["epochs"]), 2)
            self.assertEqual(st["epochs"][1]["pilot"], "uniform")
            weights = [d["weight"] for d in st["epochs"][1]["field"]]
            self.assertAlmostEqual(sum(weights), 1.0)
            own = [d for d in st["epochs"][1]["field"] if d["id"].startswith("found-")]
            self.assertTrue(own, "the finder's own decks join the field")
            self.assertAlmostEqual(sum(d["weight"] for d in own), 0.25)
            # A Legend's best each, not its new decks: no Legend twice.
            self.assertEqual(len({d["legend"] for d in own}), len(own))
            # The check under two pilots, and the report.
            self.run_main("check", "--run", run, "--pilots", "greedy,uniform", "--units", "4", "--format", "game", "--top", "2", "--heldout", "gloomist,bashful-bloom")
            with open(os.path.join(run, "epoch-1", "check.json"), encoding="utf8") as f:
                check = json.load(f)
            self.assertEqual(len(check["pilots"]), 2)
            self.assertTrue(any(r["kind"] == "found" for r in check["rows"]))
            # Found and new decks are measured against their Legend's tournament list, the first field's deck.
            first = {d["legend"]: d["text"] for d in st["epochs"][0]["field"]}
            by_key = {r["key"]: r for r in check["rows"]}
            for r in check["rows"]:
                if r["kind"] in ("found", "new"):
                    self.assertEqual(by_key[r["start"]]["text"], first[r["legend"]])
            # The held-out field: only the deck the search never played (Lillia's list is in its field).
            held = check["heldout"]
            self.assertEqual(len(held["decks"]), 1)
            self.assertEqual(len(held["pilots"]), 2)
            self.assertTrue(all(by_key[k]["kind"] in ("found", "new", "field", "list") for k in held["rows"]))
            self.assertTrue(any(by_key[k]["kind"] == "found" for k in held["rows"]))
            with open(os.path.join(run, "report.md"), encoding="utf8") as f:
                report = f.read()
            self.assertIn("The check", report)
            self.assertIn("Worst", report)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class WithADeckBuilder(unittest.TestCase):
    """The deck builder in the loop: it proposes half of each meta island's new decks, every deck's score is written,
    a fit on them between epochs makes the next epoch's builder, and the check plays the builder's own decks."""

    def run_main(self, *argv):
        F.main(list(argv) + ["--dll", DLL, "--slots", "32", "--threads", "2"])

    def test_proposals_scores_the_fit_between_epochs_and_the_builders_decks_in_the_check(self):
        from . import builder as B
        from . import builder_fit
        from .env import load_rb_py

        rb = load_rb_py(DLL)
        with tempfile.TemporaryDirectory() as run:
            warm = os.path.join(run, "warm.pt")
            B.new_builder(rb, None, B.BuilderConfig(width=64, layers=1, heads=2), "cpu", side_steps=0, seed=0, log=lambda *_: None).save(warm)
            settings = ["--field", "bashful-bloom,relentless-storm", "--weights", "uniform", "--rounds", "2,4", "--children", "4",
                        "--oversample", "2", "--surrogate-min", "6", "--scratch-legends", "none", "--deep", "6", "--confirm", "4",
                        "--train-new", "1", "--carry", "2", "--builder", warm]
            self.run_main("build", "--run", run, "--pilot", "greedy", "--generations", "2", *settings)
            s, st = F.load(run)
            self.assertEqual(st["epochs"][0]["builder"], warm)
            built = [h for h, d in st["decks"].items() if d["change"] == "builder"]
            self.assertTrue(built, "the builder proposed decks")
            for h in built:
                self.assertEqual(st["decks"][h]["origin"], "builder")
                self.assertEqual(st["decks"][h]["parents"], [])
                self.assertEqual(rb.validate_deck_json(st["decks"][h]["text"]), [])
            gens = F.read_jsonl(os.path.join(run, "generations.jsonl"))
            # Half of 4 children on each of the 2 islands before the surrogate screens; after, the screen picks among them.
            self.assertEqual(sum(isl["built"] for isl in gens[0]["islands"].values()), 2 * 2)
            self.assertTrue(all("built_taken" in isl for g in gens for isl in g["islands"].values()))
            scores = F.read_jsonl(os.path.join(run, "epoch-0", "scores.jsonl"))
            self.assertTrue(scores)
            played = {r["deck"] for r in scores}
            self.assertTrue(set(built) <= played, "every deck played has its score")
            for r in scores:
                self.assertEqual(r["field"], "meta")
                self.assertGreaterEqual(r["units"], 2)
                self.assertTrue(0.0 <= r["score"] <= 1.0)
            # Close, fit the builder on the run, start the next epoch with it.
            self.run_main("decks", "--run", run)
            fitted = os.path.join(run, "builder-0.pt")
            builder_fit.main(["--runs", run, "--init", warm, "--out", fitted, "--min-units", "2", "--held", "0", "--steps", "2",
                              "--decks", "8", "--device", "cpu", "--dll", DLL])
            self.assertTrue(os.path.exists(os.path.join(run, "builder-0-fit.json")))
            self.run_main("next", "--run", run, "--pilot", "greedy", "--builder", fitted)
            self.run_main("build", "--run", run, "--generations", "1")
            s, st = F.load(run)
            self.assertEqual(st["epochs"][1]["builder"], fitted)
            self.assertTrue(any(d["change"] == "builder" and d["born"][0] == 1 for d in st["decks"].values()))
            # The check: the builder's own deck of each Legend, against its tournament list.
            self.run_main("check", "--run", run, "--pilots", "greedy", "--units", "2", "--format", "game", "--top", "1")
            with open(os.path.join(run, "epoch-1", "check.json"), encoding="utf8") as f:
                check = json.load(f)
            self.assertEqual(check["builder"], fitted)
            mine = [r for r in check["rows"] if r["kind"] == "builder"]
            self.assertEqual(sorted(r["legend"] for r in mine), ["bashful-bloom", "relentless-storm"])
            for r in mine:
                self.assertIn(r["key"], check["pilots"][0]["versus"], "paired against the Legend's list")
            with open(os.path.join(run, "report.md"), encoding="utf8") as f:
                self.assertIn("(deck builder)", f.read())


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class TrainingDealsFoundDecks(unittest.TestCase):
    def test_a_run_with_builder_found_deals_them_and_learns_nothing_of_a_builder(self):
        from . import test_builder_train as T

        with tempfile.TemporaryDirectory() as folder:
            decks = os.path.join(folder, "decks")
            os.makedirs(decks)
            from .env import load_rb_py

            rb = load_rb_py(DLL)
            for i, legend in enumerate(("bashful-bloom", "relentless-storm")):
                with open(os.path.join(decks, f"{i}.json"), "w", encoding="utf8") as f:
                    f.write(rb.random_deck_json(i, legend))
            raw = T.nested(T.REFERENCE_RUNS["game"], env=dict(games=8, threads=2, decks="pool", deck_sampling=dict(random=0.0, builder=0.5)), builder=dict(found=decks, live_only=True))
            raw["run"] = dict(raw["run"], updates=8)
            run = os.path.join(folder, "run")
            # The first games are dealt before the found decks are given: they come as games end.
            trainer = T.run_updates(T.trainer_at(run, raw), 8)
            self.assertIsInstance(trainer.builder, F.FoundDecks)
            rows = T.logged(run)
            self.assertGreater(sum(r.get("builder_games") or 0 for r in rows), 0, rows)
            self.assertFalse(any("builder_loss" in r for r in rows))


class Settings(unittest.TestCase):
    def test_builder_found_stands_in_for_builder_init(self):
        from . import config

        config.from_dict(dict(env=dict(deck_sampling=dict(builder=0.2)), builder=dict(found="some/train-decks.txt")))
        with self.assertRaises(ValueError):
            config.from_dict(dict(env=dict(deck_sampling=dict(builder=0.2))))
        with self.assertRaises(ValueError):
            config.from_dict(dict(builder=dict(found=3)))


if __name__ == "__main__":
    unittest.main()
