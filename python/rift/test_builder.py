"""The learned deck builder (plan C7a, `rift/builder.py`): the masks keep every step legal, built
decks are legal, the warm start lowers its loss, and a seed repeats a build or a training run.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_builder

Everything here needs `rb_py` and is skipped without RB_PY_DLL. About two minutes on the CPU.
The masks themselves are Rust's (`rb_sim::build_space`); `riftbound-rs/crates/rb-sim/tests/build_space.rs`
holds them to `validate_spec` too.
"""
import json
import os
import tempfile
import unittest

import numpy as np
import torch

DLL = os.environ.get("RB_PY_DLL")
SMALL = dict(width=64, layers=1, heads=2)


def quiet(*args):
    pass


@unittest.skipUnless(DLL, "RB_PY_DLL is not set")
class Builder(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from . import builder as B
        from .env import load_rb_py

        cls.B = B
        cls.rb = load_rb_py()
        cls.builder = B.new_builder(cls.rb, None, B.BuilderConfig(**SMALL), "cpu", side_steps=0, seed=0, log=quiet)
        cls.cards = cls.builder.cards
        cls.train = B.targets(cls.cards, "train")

    def fresh(self, seed=0):
        return self.B.new_builder(self.rb, None, self.B.BuilderConfig(**SMALL), "cpu", side_steps=0, seed=seed, log=quiet)

    def partial_spec(self, legend, champion, state, final):
        """The list as it stood at a main or sideboard step, from the counts that state read."""
        space = self.cards.space(legend)
        offset = 1 if state.phase == self.B.SIDE else 0
        main = {space.main[i]: int(n) for i, n in enumerate(state.cand_main[offset:]) if n > 0}
        side = {space.main[i]: int(n) for i, n in enumerate(state.cand_side[offset:]) if n > 0}
        spec = {"name": "partial", "legend": legend, "champion": champion, "main": main, "battlefields": [], "runes": {}}
        if state.phase == self.B.SIDE:
            spec["battlefields"] = final["battlefields"]
            spec["runes"] = final["runes"]
            spec["sideboard"] = side
        return spec

    def test_every_step_is_what_validate_spec_allows(self):
        """At main and sideboard steps of sampled builds, the candidates left open are exactly the
        cards `validate_spec` accepts one more copy of (`addable_by_validation`), and every choice
        made is one of them. A hot temperature, so the builds wander."""
        checked = 0
        for k, legend in enumerate(["the-exile", "pridestalker", "gloomist"]):
            space = self.cards.space(legend)
            for built in self.builder.sample(legend, 2, temperature=3.0, seed=40 + k):
                champion = built.spec["champion"]
                for t, state in enumerate(built.steps):
                    self.assertTrue(state.cand_mask[state.target], f"{legend}: step {t} took a masked candidate")
                    if state.phase not in (self.B.MAIN, self.B.SIDE) or t % 5:
                        continue
                    spec = self.partial_spec(legend, champion, state, built.spec)
                    truth = space.rust.addable_by_validation(json.dumps(spec), state.phase == self.B.SIDE)
                    mask = state.cand_mask[1:] if state.phase == self.B.SIDE else state.cand_mask
                    np.testing.assert_array_equal(mask, np.array(truth), err_msg=f"{legend}: step {t}")
                    checked += 1
        self.assertGreater(checked, 20)

    def test_sampled_decks_are_legal_for_every_legend(self):
        counts = {"decks": 0, "with_side": 0}
        for k, legend in enumerate(self.cards.legends):
            for built in self.builder.sample(legend, 2, temperature=1.5, seed=k):
                spec = built.spec
                self.assertEqual(built.errors, [], f"{legend}: {spec}")
                self.assertEqual(self.rb.validate_deck_json(json.dumps(spec)), [])
                self.assertEqual(sum(spec["main"].values()), 40)
                self.assertEqual(sum(spec["runes"].values()), 12)
                self.assertEqual(len(spec["battlefields"]), 3)
                self.assertLessEqual(sum(spec.get("sideboard", {}).values()), 10)
                self.assertIn(spec["champion"], spec["main"])
                counts["decks"] += 1
                counts["with_side"] += bool(spec.get("sideboard"))
        self.assertEqual(counts["decks"], 2 * len(self.cards.legends))
        self.assertGreaterEqual(len(self.cards.legends), 30)

    def test_every_pool_list_can_be_taught(self):
        """Every train, held-out and exam list builds step by step under the masks, each real
        choice open at its step: none would be unlearnable."""
        rng = np.random.default_rng(3)
        for split in ("train", "heldout", "exam"):
            for t in self.B.targets(self.cards, split):
                states = self.B.teacher_states(self.cards, t, rng)
                phases = [s.phase for s in states]
                self.assertEqual(phases.count(self.B.CHAMPION), 1)
                self.assertEqual(phases.count(self.B.MAIN), 39, t.id)
                self.assertEqual(phases.count(self.B.RUNES), 1)
                self.assertEqual(phases.count(self.B.BATTLEFIELD), 3)
                self.assertEqual(phases.count(self.B.SIDE), (int(t.side.sum()) + 1) if t.has_side else 0)
                for s in states:
                    self.assertTrue(s.cand_mask[s.target], f"{t.id}: a {self.B.PHASES[s.phase]} choice is masked")

    def test_built_spec_reads_as_a_tournament_list(self):
        built = self.builder.sample("heart-of-the-tempest", 1, seed=2)[0]
        with open(self.B.ROOT / "decks" / "tournament" / "401-games-vaughan-5k-1st-pridestalker.json", encoding="utf-8") as f:
            real = json.load(f)
        for key in ("name", "legend", "champion", "main", "battlefields", "runes"):
            self.assertIn(key, built.spec)
            self.assertIsInstance(built.spec[key], type(real[key]))
        env = self.rb.VecEnv(1, seed=5, decks={"p1": [json.dumps(built.spec)], "p2": [json.dumps(real)]})
        for _ in range(20):
            env.step_random()
        self.assertEqual(env.agent_errors, 0)

    def test_sampling_repeats_under_a_seed(self):
        a = self.builder.sample("the-exile", 3, seed=11)
        b = self.builder.sample("the-exile", 3, seed=11)
        c = self.builder.sample("the-exile", 3, seed=12)
        self.assertEqual([x.spec for x in a], [x.spec for x in b])
        self.assertEqual([x.log_prob for x in a], [x.log_prob for x in b])
        self.assertNotEqual([x.spec for x in a], [x.spec for x in c])

    def test_recorded_log_prob_is_what_rescoring_gives(self):
        """C7b's PPO update rescores a build's steps: it must get what sampling recorded."""
        self.builder.net.eval()
        for built in self.builder.sample("rogue-assassin", 2, seed=4):
            with torch.no_grad():
                logp, entropy = self.builder.step_log_probs(built.steps)
            self.assertAlmostEqual(float(logp.sum()), built.log_prob, places=3)
            np.testing.assert_allclose(logp.numpy(), [s.logp for s in built.steps], atol=1e-4)
            self.assertTrue(bool((entropy >= -1e-5).all()))

    def test_style_and_field_inputs(self):
        builder = self.fresh(5)
        plain = builder.sample("gloomist", 2, seed=9)
        # The field's projection starts at zero: until C7b trains it, a field changes nothing.
        with_field = builder.sample("gloomist", 2, seed=9, field={"the-exile": 0.5, "pridestalker": 0.5})
        self.assertEqual([b.spec for b in plain], [b.spec for b in with_field])
        styled = builder.sample("gloomist", 2, seed=9, style={"cost": 2.5, "units": 0.6})
        self.assertTrue(all(not b.errors for b in styled))

    def test_warm_start_lowers_the_loss(self):
        builder = self.fresh(1)
        lists = self.train[:4]
        before = self.B.deck_nll(builder, lists, 1, 0)
        cfg = self.B.WarmConfig(epochs=25, batch=256, lr=3e-3, eval_every=100, seed=1)
        self.B.train_epochs(builder, lists, cfg, cfg.epochs, None, log=quiet, stop_early=False)
        after = self.B.deck_nll(builder, lists, 1, 0)
        self.assertLess(after["registration"], 0.8 * before["registration"], f"{before} then {after}")
        self.assertLess(after["main"], before["main"])

    def test_training_repeats_under_a_seed(self):
        histories = []
        for _ in range(2):
            builder = self.fresh(2)
            cfg = self.B.WarmConfig(epochs=3, batch=128, eval_every=100, seed=4)
            _, history = self.B.train_epochs(builder, self.train[:2], cfg, cfg.epochs, None, log=quiet, stop_early=False)
            histories.append([h["loss"] for h in history])
        self.assertEqual(histories[0], histories[1])

    def test_save_and_load(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "builder.pt")
            self.builder.save(path, {"note": "test"})
            loaded = self.B.load_builder(path, self.rb, "cpu")
            a = self.builder.sample("pridestalker", 2, seed=6)
            b = loaded.sample("pridestalker", 2, seed=6)
            self.assertEqual([x.spec for x in a], [x.spec for x in b])
            self.assertEqual(loaded.extra["note"], "test")

    def test_likelihood_estimate(self):
        from .builder_eval import likelihoods, log_multinomial

        self.assertAlmostEqual(log_multinomial([3, 3, 1]), np.log(140.0), places=9)
        rows = likelihoods(self.builder, self.train[:2], 6, 0)
        for row in rows:
            for who in ("model", "uniform"):
                for key in ("champion", "main", "runes", "battlefield", "registration"):
                    self.assertTrue(np.isfinite(row[who][key]) and row[who][key] <= 1e-6, f"{who} {key}: {row[who][key]}")


if __name__ == "__main__":
    unittest.main()
