"""Ban list updates (`rift/bans.py`): resolving `--exclude`, and repairs and the deck search's proposer on the engine.

The engine holds the 2026-11-23 update since 2026-11-15: a tournament list played before it is refused, and the
repair is what makes one legal again.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_bans
"""
import json
import os
import unittest

import numpy as np

from . import bans

DLL = os.environ.get("RB_PY_DLL")
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
NOVEMBER = bans.UPDATES["2026-11-23"]


def tournament_file(name):
    with open(os.path.join(REPO, "decks", "tournament", name), encoding="utf8") as f:
        return json.load(f)


class Resolve(unittest.TestCase):
    def test_a_date_names_its_update_and_ids_pass_through(self):
        self.assertEqual(bans.resolve("2026-11-23"), frozenset(NOVEMBER))
        self.assertEqual(bans.resolve("bans-2026-11-23"), frozenset(NOVEMBER))
        self.assertEqual(bans.resolve("bans-2026-11-23, some-card"), frozenset(NOVEMBER) | {"some-card"})
        self.assertEqual(bans.resolve(""), frozenset())
        self.assertEqual(len(NOVEMBER), 10, "eight cards and two battlefields")

    def test_banned_in_looks_everywhere(self):
        spec = dict(legend="x", champion="a", main={"a": 1, "b": 2}, sideboard={"c": 1}, battlefields=["d", "e"])
        self.assertEqual(bans.banned_in(spec, {"a", "c", "d", "z"}), ["a", "c", "d"])
        self.assertEqual(bans.banned_in(spec, set()), [])


class Rank(unittest.TestCase):
    def test_the_field_is_ranked_by_its_rate_against_every_other_deck(self):
        import tempfile

        # Three decks, eight seeds a pairing, hist[i, j] the seeds by i's score (0, 0.25, 0.5, 0.75, 1) against j.
        hist = np.zeros((3, 3, 5), dtype=int)
        def pair(i, j, counts):
            hist[i, j] = counts
            hist[j, i] = counts[::-1]
        pair(0, 1, [0, 0, 2, 0, 6])  # a beats b
        pair(0, 2, [0, 0, 4, 0, 4])  # a beats c
        pair(1, 2, [4, 0, 4, 0, 0])  # c beats b
        data = dict(format="rift-meta/1", kind="match", pilot="x", decks=[dict(id=i, legend=i, name=i) for i in "abc"], hist=hist.tolist())
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "matrix.json")
            with open(path, "w", encoding="utf8") as f:
                json.dump(data, f)
            with open(os.path.join(folder, "nash.json"), "w", encoding="utf8") as f:
                json.dump(dict(decks=[dict(id="a", weight=1.0), dict(id="b", weight=0.0), dict(id="c", weight=0.0)]), f)
            ranking = bans.rank(path, os.path.join(folder, "nash.json"))
        self.assertEqual([d for d, _ in sorted(ranking.items(), key=lambda kv: kv[1]["rank"])], ["a", "c", "b"])
        self.assertAlmostEqual(ranking["a"]["rate"], (0.875 + 0.75) / 2)
        self.assertIn("best of three", ranking["a"]["note"])
        self.assertIn("100% of the equilibrium", ranking["a"]["note"])
        self.assertNotIn("equilibrium", ranking["b"]["note"])


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class OnTheEngine(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from . import meta
        from .env import load_rb_py

        cls.rb = load_rb_py(DLL)
        cls.lists = [row["deck"] for row in meta.tournament_lists()[1]]

    def check(self, spec, fixed, changes):
        from .deck_search import canonical

        self.assertIsNotNone(fixed, changes)
        self.assertEqual(bans.banned_in(fixed, NOVEMBER), [])
        self.assertEqual(list(self.rb.validate_deck_json(canonical(fixed))), [])
        self.assertEqual(sum(fixed["main"].values()), sum(spec["main"].values()))
        self.assertEqual(fixed["legend"], spec["legend"])
        self.assertEqual(fixed["runes"], spec["runes"])

    def test_the_engine_holds_the_update(self):
        from .deck_search import canonical

        spec = tournament_file("regional-europe-stuttgart-1st-heart-of-the-tempest.json")
        self.assertTrue(any(p.startswith("bannedCard") for p in self.rb.validate_deck_json(canonical(spec))), "played before the bans, refused now")
        for legend in ("heart-of-the-tempest", "the-exile", "wuju-bladesman"):
            space = self.rb.BuildSpace(legend)
            offered = set(space.main) | set(space.battlefields) | set(space.champions)
            self.assertEqual(offered & set(NOVEMBER), set(), legend)

    def test_kennen_takes_its_own_sideboard_first(self):
        spec = tournament_file("regional-europe-stuttgart-1st-heart-of-the-tempest.json")
        fixed, changes = bans.repair(spec, self.rb, self.lists, NOVEMBER)
        self.check(spec, fixed, changes)
        self.assertIn("-3 nocturne-horrifying", changes)
        self.assertIn("-3 rhasa-the-sunderer", changes)
        # Six copies out; the sideboard held ten legal cards, and every one that could go in went from there.
        moved = sum(spec["sideboard"].values()) - sum(fixed["sideboard"].values())
        self.assertGreater(moved, 0)
        self.assertEqual(fixed["champion"], spec["champion"])

    def test_riven_gets_a_legal_champion_and_battlefields(self):
        spec = tournament_file("regional-europe-stuttgart-2nd-the-exile.json")
        fixed, changes = bans.repair(spec, self.rb, self.lists, NOVEMBER)
        self.check(spec, fixed, changes)
        self.assertNotEqual(fixed["champion"], "riven-broken-blade")
        self.assertIn(fixed["champion"], list(self.rb.BuildSpace("the-exile").champions))
        self.assertTrue(any(c.startswith("champion riven-broken-blade to") for c in changes), changes)
        self.assertEqual(len(fixed["battlefields"]), 3)
        self.assertEqual(len(set(fixed["battlefields"])), 3)

    def test_a_deck_without_banned_cards_is_left_alone(self):
        spec = tournament_file("regional-europe-stuttgart-5th-daughter-of-the-void.json")
        fixed, changes = bans.repair(spec, self.rb, self.lists, {"riven-broken-blade"})
        self.assertIs(fixed, spec)
        self.assertEqual(changes, [])

    def test_the_proposer_never_proposes_an_excluded_card(self):
        from collections import Counter

        from . import deck_search as D

        spec = tournament_file("regional-europe-stuttgart-1st-heart-of-the-tempest.json")
        fixed, _ = bans.repair(spec, self.rb, self.lists, NOVEMBER)
        # The engine holds the November update, so even without `--exclude` the proposer never reaches it.
        free = D.Proposer(self.rb, fixed["legend"], self.lists)
        tried = free.neighbours(fixed, 200, np.random.default_rng(5))
        self.assertEqual({c for new, _ in tried for c in bans.banned_in(new, NOVEMBER)}, set())
        # An exclusion the engine does not hold (an update announced before the engine takes it): the five cards
        # the free proposer brings in most that the deck does not hold. With them excluded it never proposes one.
        held = set(fixed["main"]) | set(fixed.get("sideboard") or {}) | set(fixed["battlefields"])
        brought = Counter(c for new, _ in tried for c in set(new["main"]) | set(new["battlefields"]) if c not in held)
        exclude = frozenset(c for c, _ in brought.most_common(5))
        self.assertEqual(len(exclude), 5, "the test would prove nothing")
        proposer = D.Proposer(self.rb, fixed["legend"], self.lists, exclude=exclude)
        made = proposer.neighbours(fixed, 60, np.random.default_rng(5))
        self.assertGreater(len(made), 30)
        for new, what in made:
            self.assertEqual(bans.banned_in(new, exclude), [], what)


if __name__ == "__main__":
    unittest.main()
