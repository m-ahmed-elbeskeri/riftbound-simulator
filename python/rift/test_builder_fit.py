"""The deck builder taught by the deck finder (`rift/builder_fit.py`): the weights within groups and across Legends,
reading a run's scores (and an older run's island bests), and a fit that makes the deck that scored well likelier.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_builder_fit

The fit needs `rb_py` and is skipped without RB_PY_DLL; the rest runs anywhere.
"""
import json
import os
import tempfile
import unittest

import numpy as np

from . import builder_fit as BF

DLL = os.environ.get("RB_PY_DLL")
SMALL = dict(width=64, layers=1, heads=2)


def row(epoch, legend, h, score, units=64):
    return (epoch, legend, h, units, score, f"text {h}")


class Weights(unittest.TestCase):
    def test_a_better_deck_weighs_more_and_every_legend_the_same(self):
        rows = [("r", row(0, "a", f"a{i}", 0.4 + 0.05 * i)) for i in range(8)]
        rows += [("r", row(0, "b", f"b{i}", 0.5)) for i in range(2)]
        rows += [("r", row(1, "b", "b9", 0.7))]
        items, held = BF.weigh(rows, tau=0.05, top=1.0, held_share=0.0, seed=0)
        self.assertEqual(held, [])
        w = {text: wi for wi, _, text in items}
        a = [w[f"text a{i}"] for i in range(8)]
        self.assertTrue(all(x < y for x, y in zip(a, a[1:])), "5 points better: e times the weight")
        self.assertAlmostEqual(a[-1] / a[-2], np.e, places=5)
        totals = {}
        for wi, legend, _ in items:
            totals[legend] = totals.get(legend, 0) + wi
        self.assertAlmostEqual(totals["a"], 0.5)
        self.assertAlmostEqual(totals["b"], 0.5, msg="two groups of Legend b share its half")
        self.assertAlmostEqual(w["text b9"], 0.25)

    def test_top_keeps_a_groups_best_and_held_out_groups_are_whole(self):
        rows = [("r", row(e, "a", f"a{e}{i}", 0.1 * i)) for e in range(10) for i in range(8)]
        items, held = BF.weigh(rows, tau=0.05, top=0.25, held_share=0.2, seed=3)
        self.assertEqual(len(held), 2)
        for (run, epoch, legend), (score, text) in held:
            self.assertAlmostEqual(score, 0.7, msg="a held-out group's best")
            self.assertFalse(any(t.startswith(f"text a{epoch}") for _, _, t in items), "nothing of a held-out group is trained on")
        self.assertEqual(len(items), 8 * 2, "the best quarter of each of the 8 groups left")


class Reading(unittest.TestCase):
    def test_scores_where_a_run_has_them_island_bests_where_it_does_not(self):
        with tempfile.TemporaryDirectory() as run:
            decks = {h: dict(text=f"text {h}", legend="a") for h in ("x", "y", "z", "w")}
            with open(os.path.join(run, "state.json"), "w", encoding="utf8") as f:
                json.dump(dict(decks=decks), f)
            os.makedirs(os.path.join(run, "epoch-0"))
            with open(os.path.join(run, "epoch-0", "scores.jsonl"), "w", encoding="utf8") as f:
                for h, field, units, score in (("x", "meta", 64, 0.6), ("y", "meta", 8, 0.9), ("z", "nursery", 64, 0.9)):
                    f.write(json.dumps(dict(epoch=0, field=field, deck=h, legend="a", units=units, score=score)) + "\n")
            with open(os.path.join(run, "generations.jsonl"), "w", encoding="utf8") as f:
                for epoch, best in ((0, "x"), (1, "w"), (1, "w")):
                    f.write(json.dumps(dict(epoch=epoch, islands={"a/meta/0": dict(field="meta", best=best, best_score=0.55)})) + "\n")
            rows = BF.finder_rows(run, 32, say=lambda *_: None)
            got = sorted((r[0], r[2], r[4]) for r in rows)
            # Epoch 0 from its scores (y has too few units, z played the nursery); epoch 1 has only its island best, once.
            self.assertEqual(got, [(0, "x", 0.6), (1, "w", 0.55)])


@unittest.skipUnless(DLL, "RB_PY_DLL is not set")
class Fit(unittest.TestCase):
    def test_the_deck_that_scored_well_becomes_likelier_than_the_one_that_did_not(self):
        from . import builder as B
        from .env import load_rb_py

        rb = load_rb_py()
        builder = B.new_builder(rb, None, B.BuilderConfig(**SMALL), "cpu", side_steps=0, seed=0, log=lambda *_: None)
        legend = "bashful-bloom"
        good, bad = (json.loads(rb.random_deck_json(seed, legend)) for seed in (11, 12))
        targets = [B.Target.of(builder.cards, dict(d, name="t"), "t") for d in (good, bad)]
        before = [BF.nll(builder, [t], 2, 0) for t in targets]
        rows = [("r", (0, legend, "good", 64, 0.8, json.dumps(good))), ("r", (0, legend, "bad", 64, 0.2, json.dumps(bad)))]
        items, _ = BF.weigh(rows, tau=0.05, top=1.0, held_share=0.0, seed=0)
        BF.fit(builder, items, [], dict(lists=0.0, lr=3e-3, steps=12, decks=8, batch=256, seed=0), log=lambda *_: None)
        after = [BF.nll(builder, [t], 2, 0) for t in targets]
        self.assertLess(after[0], before[0])
        self.assertLess(after[0] - before[0], after[1] - before[1], f"the good deck gains more: {before} to {after}")
        self.assertLess(after[0], after[1])


if __name__ == "__main__":
    unittest.main()
