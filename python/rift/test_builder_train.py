"""The deck builder in training (plan C7b, `rift/builder_train.py`): built decks dealt into PPO games and recorded,
scored against the field, the builder's own update, checkpoints, and a share of 0 leaving the trainer as it was.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_builder_train

The settings need nothing; the rest is skipped without RB_PY_DLL. All on the CPU, about a quarter of an hour.
"""
import hashlib
import json
import os
import platform
import tempfile
import unittest

import numpy as np
import torch

from . import checkpoint as checkpoint_module
from . import config as config_module

DLL = os.environ.get("RB_PY_DLL")
TINY_NET = dict(width=32, layers=1, heads=2, ff_mult=2, effect_width=16, effect_layers=1, effect_heads=2, policy_heads=2)
SMALL_BUILDER = dict(width=32, layers=1, heads=2)

# ---------------------------------------------------------------------------------------------------------------------
# The reference: two small deterministic runs, measured with the code and `rb_py` of the commit before C7b (262c53c),
# on the machine below. A run of today's code with the builder's share at 0 must give the same digest: the network's
# weights, the totals, every game's moves, the controllers and the deals in progress, bit for bit. Floating point is
# only promised to repeat on the same machine and libraries, so elsewhere the digest is not compared; the runs are
# then still checked against each other below (`ShareZero`).
# ---------------------------------------------------------------------------------------------------------------------
REFERENCE_PLATFORM = dict(torch="2.10.0+cu128", numpy="2.2.5", machine="AMD64", system="Windows")
REFERENCE_DIGESTS = dict(
    game="d81869bf424a48658df818804bfb86dd73bbe17e19e57cbeef10f9856694709d",
    match="dbf3cf247b60c42666f70fe840045bffa1a522b8a46cc4932d4791a8e7eef44a",
)
REFERENCE_BASE = dict(
    device="cpu",
    deterministic=True,
    net=dict(preset="small", overrides=dict(TINY_NET, name_dropout=0.15)),
    league=dict(snapshot_every=2),
    eval=dict(every=0),
    run=dict(updates=4, checkpoint_every=100, keep_every=0, ram_stop_mb=0),
)
REFERENCE_RUNS = {
    "game": dict(REFERENCE_BASE, env=dict(games=8, threads=2, decks="pool", deck_sampling=dict(random=0.25)), ppo=dict(steps_per_update=64, epochs=2, minibatches=2, chunk=8, amp=False)),
    "match": dict(REFERENCE_BASE, env=dict(games=8, threads=2, decks=["irelia", "yi", "vex"], match=True, bo3_share=0.5), ppo=dict(steps_per_update=64, epochs=2, minibatches=2, chunk=8, amp=False, overlap=True, overlap_clip="proximal")),
}


def run_digest(trainer):
    """What the reference measured (the same function as when it was recorded)."""
    h = hashlib.sha256()
    for key, value in sorted(trainer.net.state_dict().items()):
        h.update(key.encode())
        h.update(value.detach().cpu().contiguous().numpy().tobytes())
    h.update(json.dumps(trainer.totals, sort_keys=True).encode())
    h.update(json.dumps([list(map(int, moves)) for moves in trainer.journal]).encode())
    h.update(np.ascontiguousarray(trainer.assign).tobytes())
    h.update(trainer.deals_digest().encode())
    return h.hexdigest()


def same_platform():
    here = dict(torch=torch.__version__, numpy=np.__version__, machine=platform.machine(), system=platform.system())
    return here == REFERENCE_PLATFORM


def trainer_at(folder, raw):
    from .train import Trainer

    return Trainer(config_module.from_dict(raw), folder, DLL, tensorboard=False, quiet=True)


def run_updates(trainer, updates):
    try:
        trainer.start()
        for _ in range(updates):
            trainer.one_update()
    finally:
        trainer.log.close()
    return trainer


def logged(folder, kind="update"):
    with open(os.path.join(folder, "log.jsonl"), encoding="utf-8") as f:
        return [row for row in map(json.loads, f) if row["type"] == kind]


def nested(raw, **sections):
    """`raw` with each section's values merged in, one level deep."""
    out = dict(raw)
    for name, values in sections.items():
        out[name] = {**out.get(name, {}), **values} if isinstance(values, dict) else values
    return out


class Settings(unittest.TestCase):
    def test_the_defaults_have_no_builder(self):
        cfg = config_module.from_dict({})
        self.assertEqual(cfg.env.deck_sampling.builder, 0.0)
        self.assertIsNone(cfg.builder.init)
        self.assertEqual((cfg.builder.decks, cfg.builder.min_games, cfg.builder.batch), (16, 64, 16))

    def test_a_share_needs_a_builder(self):
        with self.assertRaises(ValueError):
            config_module.from_dict(dict(env=dict(deck_sampling=dict(builder=0.1))))
        cfg = config_module.from_dict(dict(env=dict(deck_sampling=dict(builder=0.1)), builder=dict(init="runs/builder/warm/builder.pt")))
        self.assertEqual(cfg.env.deck_sampling.builder, 0.1)

    def test_bad_values_are_refused(self):
        init = dict(init="x.pt")
        for env, builder in (
            (dict(builder=1.5), init), (dict(builder=-0.1), init), (dict(builder=True), init),
            (dict(builder=0.1), dict(init, decks=0)), (dict(builder=0.1), dict(init, min_games=2.5)), (dict(builder=0.1), dict(init, batch=True)),
            (dict(builder=0.1), dict(init, lr=0)), (dict(builder=0.1), dict(init, kl=-1)), (dict(builder=0.1), dict(init, field_decay=0)),
            (dict(builder=0.1), dict(init, field_decay=1.5)), (dict(builder=0.1), dict(init, normalize="yes")), (dict(builder=0.1), dict(init, best=-1)),
            (dict(builder=0.1), dict(init, target_kl=0)), (dict(builder=0.1), dict(init, target_kl="small")),
        ):
            with self.assertRaises(ValueError, msg=f"{env} {builder}"):
                config_module.from_dict(dict(env=dict(deck_sampling=env), builder=builder))
        with self.assertRaises(ValueError):
            config_module.from_dict(dict(builder=dict(temperature=1.0)))

    def test_a_resume_may_change_the_share_alone(self):
        from .train import without_builder_share

        env = config_module.from_dict({}).raw["env"]
        grown = dict(env, deck_sampling=dict(env["deck_sampling"], builder=0.2))
        self.assertEqual(without_builder_share(env), without_builder_share(grown))
        other = dict(env, deck_sampling=dict(env["deck_sampling"], random=0.2))
        self.assertNotEqual(without_builder_share(env), without_builder_share(other))
        self.assertEqual(without_builder_share(1), 1)


class Summary(unittest.TestCase):
    """The cloud job's summary (`rift.cloud.watch`): a "Deck builder" section once the log has the builder's numbers,
    and the held-out lists' column once an evaluation has them."""

    def test_the_builder_section_and_held_out_column(self):
        from .cloud import watch

        plain = [dict(type="update", update=u, time=60.0 * u, grad_norm=1.0) for u in range(1, 4)]
        self.assertNotIn("Deck builder", watch.summary(plain, started=0, now=180))
        rows = [dict(r, builder_game_share=0.1, builder_counted_games=40) for r in plain]
        rows[1].update(builder_scored=3, builder_score_mean=0.05, builder_score_best=0.2, builder_scored_total=3)
        rows[2].update(builder_loss=0.4, builder_entropy=1.2, builder_kl_warm_deck=0.8, builder_approx_kl=0.001, builder_clip_fraction=0.1, builder_updates=1, builder_scored_total=3)
        rows.append(dict(type="eval", update=3, benchmark_heldout_greedy_win_rate=0.6, benchmark_heldout_greedy_ci_low=0.5, benchmark_heldout_greedy_ci_high=0.7, benchmark_exam_greedy_win_rate=0.7, benchmark_exam_greedy_ci_low=0.6, benchmark_exam_greedy_ci_high=0.8))
        text = watch.summary(rows, started=0, now=180)
        self.assertIn("## Deck builder", text)
        self.assertIn("3 decks scored, 1 updates of the builder", text)
        self.assertIn("| KL from the warm start (nats a deck) | 0.800 | 0.800 |", text)
        self.assertIn("| Decks scored, mean score | +0.050 | +0.050 |", text)
        self.assertIn("Against benchmark, heldout", text)
        self.assertIn("| 3 |  | 70.0% (60.0% to 80.0%) | 60.0% (50.0% to 70.0%) |", text)


def make_builder_file(folder):
    """A small builder, untrained, saved as `rift.builder warmstart` saves one: what `builder.init` names."""
    from . import builder as B
    from .env import load_rb_py

    builder = B.new_builder(load_rb_py(DLL), None, B.BuilderConfig(**SMALL_BUILDER), "cpu", side_steps=0, seed=0, log=lambda *a: None)
    path = os.path.join(folder, "builder.pt")
    builder.save(path)
    return path


class BuilderFile:
    """One builder file for the whole module: making its card vectors takes a few seconds."""

    folder = None
    path = None

    @classmethod
    def get(cls):
        if cls.path is None:
            cls.folder = tempfile.TemporaryDirectory()
            cls.path = make_builder_file(cls.folder.name)
        return cls.path


def tearDownModule():
    if BuilderFile.folder is not None:
        BuilderFile.folder.cleanup()


def built_config(share=0.5, **sections):
    """A tiny run where every game is self-play, so that every built deck's game counts, and decks are scored and
    learnt from within a few updates."""
    raw = dict(
        device="cpu",
        deterministic=True,
        env=dict(games=8, threads=2, decks="pool", deck_sampling=dict(random=0.25, builder=share), max_steps=600),
        net=dict(preset="small", overrides=dict(TINY_NET, name_dropout=0.15)),
        ppo=dict(steps_per_update=64, epochs=2, minibatches=2, chunk=8, amp=False),
        league=dict(snapshot_every=2, live_share=1.0, snapshot_share=0.0, fixed_share=0.0),
        eval=dict(every=0),
        run=dict(updates=8, checkpoint_every=100, keep_every=0, ram_stop_mb=0),
        builder=dict(init=BuilderFile.get(), decks=3, min_games=2, batch=2, epochs=2, minibatches=2, best=2),
    )
    return nested(raw, **sections)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Environment(unittest.TestCase):
    """`VecEnv` and `MatchEnv` dealing built decks: `rb_sim::deals::Built`, whose own tests are in Rust."""

    @classmethod
    def setUpClass(cls):
        from .env import load_rb_py

        cls.rb = load_rb_py(DLL)
        with open(os.path.join(os.path.dirname(__file__), "..", "..", "decks", "pool", "manifest.json"), encoding="utf-8") as f:
            heldout = json.load(f)["heldout"]
        cls.decks = [(10 + i, json.dumps(entry["deck"])) for i, entry in enumerate(heldout[:3])]

    def test_share_zero_or_no_list_deals_as_before(self):
        plain = self.rb.VecEnv(16, seed=3, decks="pool", threads=2, deck_sampling="mix", random_share=0.25)
        off = self.rb.VecEnv(16, seed=3, decks="pool", threads=2, deck_sampling="mix", random_share=0.25, builder_share=0.0)
        off.set_built(self.decks)
        empty = self.rb.VecEnv(16, seed=3, decks="pool", threads=2, deck_sampling="mix", random_share=0.25, builder_share=0.7)
        for env in (off, empty):
            for _ in range(200):
                picks = [0] * len(plain.awaiting())
                self.assertEqual(plain.step(picks), env.step(picks))
            for g in range(16):
                a, b = plain.info(g), env.info(g)
                self.assertEqual((a["decks"], a["random_decks"]), (b["decks"], b["random_decks"]))
                self.assertEqual(b["built"], [-1, -1])
            self.assertEqual(env.built_slots(), [])
            plain = self.rb.VecEnv(16, seed=3, decks="pool", threads=2, deck_sampling="mix", random_share=0.25)

    def test_built_decks_are_dealt_reported_and_restored(self):
        for kind in ("VecEnv", "MatchEnv"):
            with self.subTest(kind):
                extra = dict(bo3_share=0.5, side_steps=True) if kind == "MatchEnv" else {}
                make = lambda: getattr(self.rb, kind)(12, seed=5, decks="pool", threads=2, deck_sampling="mix", builder_share=0.6, **extra)
                env = make()
                self.assertEqual(env.builder_share, 0.6)
                env.set_built(self.decks)
                self.assertEqual(env.built_ids(), [10, 11, 12])
                rng = np.random.default_rng(1)
                journal, numbers, seen = [[] for _ in range(12)], [0] * 12, {}
                for _ in range(400):
                    counts = np.array(env.move_counts())
                    picks = rng.integers(0, np.maximum(counts, 1)).tolist()
                    for g, p in enumerate(picks):
                        journal[g].append(p)
                    for done in env.step(picks):
                        if kind == "MatchEnv" and done["type"] == "game":
                            continue
                        g = done["slot"] if kind == "MatchEnv" else done["game"]
                        journal[g] = []
                        numbers[g] = done["episode"] + 1
                        ids = list(done["built"].values()) if kind == "MatchEnv" else done["built"]
                        self.assertEqual(sum(i >= 0 for i in ids) <= 1, True, "one seat at most")
                        for i in ids:
                            if i >= 0:
                                seen[i] = seen.get(i, 0) + 1
                self.assertTrue(seen, "some games ended with a built deck")
                slots = env.built_slots()
                self.assertTrue(slots, "some games in progress hold one")
                by_id = dict(self.decks)
                for slot, seat, deck_id, text in slots:
                    info = env.info(slot)
                    ids = list(info["built"].values()) if kind == "MatchEnv" else info["built"]
                    self.assertEqual(ids[seat], deck_id)
                    self.assertEqual(json.loads(info["decks"][seat]), json.loads(text))
                    self.assertEqual(json.loads(text), json.loads(by_id[deck_id]))
                    self.assertEqual(list(self.rb.validate_deck_json(text)), [])
                # A new list for new games; the restored games keep the decks they had.
                again = make()
                again.set_built([(99, self.decks[0][1])])
                again.restore([(g, numbers[g], journal[g]) for g in range(12)], built=slots)
                for g in range(12):
                    self.assertEqual(env.info(g)["decks"], again.info(g)["decks"], g)
                    self.assertEqual(env.info(g)["built"], again.info(g)["built"], g)
                a, b = env.observe(), again.observe()
                for key in a:
                    np.testing.assert_array_equal(a[key], b[key], err_msg=key)

    def test_an_illegal_deck_or_a_repeated_id_is_refused(self):
        env = self.rb.VecEnv(2, seed=1, decks="pool", threads=2, builder_share=0.5)
        bad = json.loads(self.decks[0][1])
        bad["main"] = dict(list(bad["main"].items())[:3])
        with self.assertRaises(ValueError):
            env.set_built([(1, json.dumps(bad))])
        with self.assertRaises(ValueError):
            env.set_built([(1, self.decks[0][1]), (1, self.decks[1][1])])
        self.assertEqual(env.built_ids(), [])
        with self.assertRaises(ValueError):
            self.rb.VecEnv(2, seed=1, decks="pool", threads=2, builder_share=1.5)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class ShareZero(unittest.TestCase):
    """With the share at 0 the run is the run as it was, bit for bit."""

    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def test_the_reference_runs(self):
        for name, raw in REFERENCE_RUNS.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as plain_dir, tempfile.TemporaryDirectory() as set_dir:
                plain = run_updates(trainer_at(plain_dir, raw), raw["run"]["updates"])
                self.assertIsNone(plain.builder)
                self.assertGreater(plain.totals["games"], 5, "games end and are dealt again within the run")
                if same_platform():
                    self.assertEqual(run_digest(plain), REFERENCE_DIGESTS[name], "the code before C7b on this machine")
                # Every builder setting given, the share 0: no builder, and the same run.
                settings = nested(raw, builder=dict(init="nowhere.pt", decks=2, min_games=1, batch=1, kl=0.5, bc=1.0))
                other = run_updates(trainer_at(set_dir, settings), raw["run"]["updates"])
                self.assertIsNone(other.builder)
                self.assertEqual(run_digest(other), run_digest(plain))
                self.assertFalse(os.path.exists(os.path.join(set_dir, "builder")))
                for row in logged(set_dir):
                    self.assertFalse([k for k in row if k.startswith("builder")], "nothing of a builder in the log")
                state = checkpoint_module.load_file(os.path.join(set_dir, "u0.pt"))
                self.assertNotIn("builder", state)
                self.assertNotIn("built_slots", state)


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Training(unittest.TestCase):
    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def test_built_decks_are_dealt_recorded_scored_and_learnt_from(self):
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, built_config())
            self.assertIsNotNone(t.builder)
            run_updates(t, 8)
            rows = logged(folder)
            self.assertTrue(all("builder_game_share" in r for r in rows))
            self.assertGreater(sum(r["builder_games"] for r in rows), 0, "built decks were played")
            self.assertGreater(t.builder.totals["scored"], 0, "and scored")
            self.assertGreater(t.builder.totals["updates"], 0, "and learnt from")
            learnt = [r for r in rows if "builder_loss" in r]
            for key in ("builder_entropy", "builder_kl_warm", "builder_kl_warm_deck", "builder_approx_kl", "builder_policy_loss", "builder_value_loss"):
                self.assertTrue(all(np.isfinite(r[key]) for r in learnt), key)
            self.assertGreater(learnt[0]["builder_entropy"], 0)
            self.assertGreaterEqual(learnt[0]["builder_kl_warm"], -1e-6)
            with open(os.path.join(folder, "builder", "scored.jsonl"), encoding="utf-8") as f:
                scored = [json.loads(line) for line in f]
            self.assertEqual(len(scored), t.builder.totals["scored"])
            for row in scored:
                self.assertGreaterEqual(row["games"], 2)
                self.assertAlmostEqual(row["score"], row["win_rate"] - row["field"], places=9)
                self.assertEqual(list(t.rb_py.validate_deck_json(json.dumps(row["spec"]))), [], "every dealt deck is legal")
            best = os.listdir(os.path.join(folder, "builder", "best"))
            self.assertEqual(len(best), min(2, len(scored)))
            for name in best:
                with open(os.path.join(folder, "builder", "best", name), encoding="utf-8") as f:
                    spec = json.load(f)
                self.assertEqual(list(t.rb_py.validate_deck_json(json.dumps({k: v for k, v in spec.items() if k not in ("source", "builder")}))), [])
                self.assertIn("score", spec["builder"])
            for deck_id, text in t.builder.dealt():
                self.assertEqual(list(t.rb_py.validate_deck_json(text)), [], "every deck being dealt is legal")
            self.assertEqual(t.env.built_ids(), [d.id for d in t.builder.active])
            for _, _, _, text in t.env.built_slots():
                self.assertEqual(list(t.rb_py.validate_deck_json(text)), [])
            # The built decks never reach a deck set the gate or evaluation reads: they live in the run's folder.
            from .env import resolve_decks

            self.assertEqual(resolve_decks("exam", t.rb_py), "exam")
            state = checkpoint_module.load_file(os.path.join(folder, "u0.pt"))
            self.assertIn("builder", state)

    def test_the_score_is_the_result_against_the_fields_in_the_same_seat(self):
        from .builder_train import Deck, DeckLearner
        from .league import LIVE

        with tempfile.TemporaryDirectory() as folder:
            cfg = config_module.from_dict(built_config())
            from .env import load_rb_py

            learner = DeckLearner(cfg, folder, load_rb_py(DLL), "cpu", log=lambda *a: None)
            learner.active = [Deck(7, "x", {}, [], [], 0)]
            for _ in range(30):
                learner.record([-1, -1], (LIVE, LIVE), (1.0, 0.0))
            seat0, seat1 = learner.field_rate(0), learner.field_rate(1)
            self.assertGreater(seat0, 0.9)
            self.assertLess(seat1, 0.1)
            learner.record([7, -1], (LIVE, LIVE), (1.0, 0.0))
            learner.record([-1, 7], (LIVE, LIVE), (0.0, 1.0))
            learner.record([-1, 7], (LIVE, 3), (0.0, 1.0))
            learner.record([-1, 99], (LIVE, LIVE), (0.0, 1.0))
            deck = learner.active[0]
            self.assertEqual((deck.games, deck.seats, deck.other), (2, [1, 1], 1), "a game against another pilot is not counted")
            self.assertEqual(learner.totals["late_games"], 1)
            learner.score(deck, 1)
            self.assertAlmostEqual(deck.score, 1.0 - (seat0 + seat1) / 2)

    def test_resume_with_built_decks_in_progress(self):
        for overlap in (dict(), dict(overlap=True, overlap_clip="proximal")):
            with self.subTest(**overlap), tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
                raw = built_config(ppo=overlap)
                whole = run_updates(trainer_at(a, raw), 8)
                one = trainer_at(b, raw)
                one.start()
                for _ in range(4):
                    one.one_update()
                one.save_checkpoint()
                one.log.close()
                state = checkpoint_module.load_file(os.path.join(b, "latest.pt"))
                self.assertTrue(state["built_slots"], "a built deck in a game in progress")
                two = trainer_at(b, raw)
                two.resume(os.path.join(b, "latest.pt"))
                try:
                    while two.update < 8:
                        two.one_update()
                finally:
                    two.log.close()
                self.same_runs(whole, two)
                self.assertGreater(whole.builder.totals["updates"], 0, "the builder learnt within the run")

    def same_runs(self, one, two):
        from .league import state_copy

        for key, value in state_copy(one.net).items():
            self.assertTrue(torch.equal(value, state_copy(two.net)[key]), key)
        mine, theirs = one.builder.state_dict(), two.builder.state_dict()
        for key, value in mine["net"].items():
            self.assertTrue(torch.equal(value, theirs["net"][key]), f"builder {key}")
        for key in ("active", "scored", "next_id", "field", "best", "totals", "rng"):
            self.assertEqual(mine[key], theirs[key], key)
        self.assertEqual(one.totals, two.totals)
        self.assertEqual(one.journal, two.journal)
        self.assertEqual(one.env.built_slots(), two.env.built_slots())
        self.assertEqual(one.deals_digest(), two.deals_digest())

    def test_match_episodes_score_built_decks(self):
        """`MatchEnv`: a built deck's result is its episode's. Short games (`max_steps`), so that episodes dealt after
        the first decks were built end within the run; it goes on until one with a built deck has counted."""
        raw = built_config(env=dict(games=12, threads=2, decks="pool", match=True, bo3_share=0.25, deck_sampling=dict(builder=0.6), max_steps=300), run=dict(updates=16, checkpoint_every=100, keep_every=0, ram_stop_mb=0))
        with tempfile.TemporaryDirectory() as folder:
            t = trainer_at(folder, raw)
            try:
                t.start()
                self.assertTrue(t.builder.sideboard, "best-of-three: the builder builds sideboards")
                self.assertTrue(any(s.phase == 4 for d in t.builder.active for s in d.steps))
                while t.update < 16 and not t.builder.totals["scored"]:
                    t.one_update()
            finally:
                t.log.close()
            rows = logged(folder)
            self.assertGreater(sum(r["builder_games"] for r in rows), 0)
            self.assertGreater(sum(r["builder_counted_games"] for r in rows), 0, "episodes with a built deck counted")
            self.assertGreater(t.builder.totals["scored"], 0, "and a deck scored")
            for deck in t.builder.active:
                self.assertEqual(list(t.rb_py.validate_deck_json(deck.text)), [])

    def test_a_run_without_a_builder_takes_one_on_resuming(self):
        with tempfile.TemporaryDirectory() as folder:
            off = trainer_at(folder, built_config(share=0.0))
            off.start()
            off.one_update()
            off.save_checkpoint()
            off.log.close()
            on = trainer_at(folder, built_config(share=0.5))
            on.resume(os.path.join(folder, "latest.pt"))
            self.assertEqual(len(on.builder.active), 3)
            self.assertEqual(on.env.built_ids(), [d.id for d in on.builder.active])
            on.one_update()
            on.log.close()


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class Learning(unittest.TestCase):
    """The builder's own update, on toy rewards."""

    def setUp(self):
        self.addCleanup(torch.use_deterministic_algorithms, torch.are_deterministic_algorithms_enabled())

    def learner(self, folder, **builder):
        from .builder_train import DeckLearner
        from .env import load_rb_py

        cfg = config_module.from_dict(built_config(builder=dict(builder)))
        return DeckLearner(cfg, folder, load_rb_py(DLL), "cpu", log=lambda *a: None)

    def test_rebuilt_steps_are_the_sampled_ones(self):
        from .builder_train import rebuild_steps

        with tempfile.TemporaryDirectory() as folder:
            learner = self.learner(folder, decks=4)
            for sideboard in (False, True):
                learner.sideboard = sideboard
                learner.active = []
                learner.refill(0)
                for deck in learner.active:
                    again = rebuild_steps(learner.cards, deck.legend, deck.choices, deck.logps, sideboard)
                    self.assertEqual(len(again), len(deck.steps))
                    for s, r in zip(deck.steps, again):
                        for name in ("phase", "rune", "target", "logp", "legend"):
                            self.assertEqual(getattr(s, name), getattr(r, name), name)
                        for name in ("progress", "style", "style_present", "tok_rows", "tok_main", "tok_side", "tok_role", "cand_kind", "cand_rows", "cand_main", "cand_side", "cand_value", "cand_mask"):
                            np.testing.assert_array_equal(getattr(s, name), getattr(r, name), err_msg=name)
                    self.assertEqual(any(s.phase == 4 for s in again), sideboard)
                    logp, _ = learner.builder.step_log_probs(again)
                    np.testing.assert_allclose(logp.detach().numpy(), deck.logps, atol=1e-4)

    def test_a_reward_for_one_card_raises_its_frequency(self):
        """Every deck's score is how many copies of one card it plays: after a few updates the builder plays more
        of it, and each update's loss on its batch is lower after it than before."""
        with tempfile.TemporaryDirectory() as folder:
            learner = self.learner(folder, decks=24, epochs=4, minibatches=2, lr=3e-3, kl=0.0, entropy=0.0, target_kl=None)
            legend = learner.legends[0]
            learner.legends = [legend]
            space = learner.cards.space(legend)

            def copies(decks, card):
                return float(np.mean([d.spec["main"].get(card, 0) for d in decks]))

            learner.refill(0)
            # The card: one the untrained builder plays now and then, not the champion's own.
            counts = {}
            for d in learner.active:
                for card, n in d.spec["main"].items():
                    if card != d.spec["champion"]:
                        counts[card] = counts.get(card, 0) + n
            card = sorted(counts, key=lambda c: (-counts[c], c))[len(counts) // 2]
            before = copies(learner.active, card)
            losses = []
            for update in range(6):
                if update:
                    learner.active = []
                    learner.refill(update)
                for d in learner.active:
                    d.score = d.spec["main"].get(card, 0) / 3.0
                metrics = learner.learn(learner.active)
                losses.append((metrics["builder_loss_before"], metrics["builder_loss_after"]))
            learner.active = []
            learner.refill(99)
            after = copies(learner.active, card)
            self.assertGreater(after, before + 0.5, f"{space.legend}: {card} {before:.2f} copies a deck before, {after:.2f} after")
            for first, last in losses:
                self.assertLess(last, first, "an update lowers its loss on its batch")

    def test_an_update_stops_past_the_target_kl(self):
        with tempfile.TemporaryDirectory() as folder:
            for target, stops in ((1e-4, True), (None, False)):
                learner = self.learner(folder, decks=4, lr=3e-3, target_kl=target)
                learner.refill(0)
                for k, d in enumerate(learner.active):
                    d.score = float(k % 2)
                metrics = learner.learn(learner.active)
                self.assertEqual(bool(metrics["builder_stopped_early"]), stops, target)
                self.assertEqual(metrics["builder_passes"] < 2 * 2, stops, "built_config: 2 epochs of 2 minibatches")
                self.assertGreaterEqual(metrics["builder_passes"], 1, "at least the first pass is taken")

    def test_the_kl_and_bc_terms(self):
        with tempfile.TemporaryDirectory() as folder:
            learner = self.learner(folder, decks=4, kl=1.0, bc=0.5, bc_lists=2)
            learner.refill(0)
            for k, d in enumerate(learner.active):
                d.score = float(k % 2)
            metrics = learner.learn(learner.active)
            self.assertAlmostEqual(metrics["builder_kl_warm"], 0.0, delta=0.05, msg="the first steps start at the warm start")
            self.assertTrue(np.isfinite(metrics["builder_bc_loss"]))
            learner.active = []
            learner.refill(1)
            for d in learner.active:
                d.score = 1.0
            again = learner.learn(learner.active)
            self.assertGreater(again["builder_kl_warm"], 0.0, "moved from the warm start")


if __name__ == "__main__":
    unittest.main()
