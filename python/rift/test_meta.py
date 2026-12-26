"""Metagame analysis (plan C5): the solver on games whose answer is known, the intervals,
resampling and tournaments on made-up matrices, and a tiny real matrix through `rb_py`.

    cd python
    RB_PY_DLL=<target dir>/<profile>/rb_py.dll python -m unittest rift.test_meta

The real matrix is skipped without RB_PY_DLL; the rest needs NumPy alone.
"""
import json
import math
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO

import numpy as np

from . import meta, metagame
from .metagame import Matrix, best_of_three, bracket, equilibrium, hero_odds, regret_matching, simulate, solve_zero_sum, wilson

DLL = os.environ.get("RB_PY_DLL")


def symmetric(upper, n):
    """A matrix of win rates from {(i, j): i's rate against j}, i < j."""
    rates = np.full((n, n), 0.5)
    for (i, j), rate in upper.items():
        rates[i, j], rates[j, i] = rate, 1 - rate
    return rates


def random_rates(n, rng):
    upper = np.triu(rng.random((n, n)), 1)
    rates = upper + np.tril(1 - upper.T, -1)
    np.fill_diagonal(rates, 0.5)
    return rates


class Solver(unittest.TestCase):
    def test_rock_paper_scissors_is_a_third_each(self):
        rates = symmetric({(0, 1): 0.0, (0, 2): 1.0, (1, 2): 0.0}, 3)
        np.testing.assert_allclose(equilibrium(rates), [1 / 3] * 3, atol=1e-9)

    def test_a_dominated_deck_gets_no_weight(self):
        # Rock, paper, scissors, and a fourth that loses to each a little: it is never worth bringing.
        rates = symmetric({(0, 1): 0.0, (0, 2): 1.0, (1, 2): 0.0, (0, 3): 0.6, (1, 3): 0.6, (2, 3): 0.6}, 4)
        x = equilibrium(rates)
        np.testing.assert_allclose(x, [1 / 3, 1 / 3, 1 / 3, 0.0], atol=1e-9)
        self.assertEqual(x[3], 0.0, "no weight at all, not a little")

    def test_a_deck_that_beats_every_other_is_the_whole_mix(self):
        rates = symmetric({(0, 1): 0.3, (0, 2): 0.6, (1, 2): 0.9}, 3)
        np.testing.assert_allclose(equilibrium(rates), [0.0, 1.0, 0.0], atol=1e-9)

    def test_an_uneven_cycle(self):
        # Rock beats scissors by 2: the mix is 1/4, 1/2, 1/4, worth 0.
        x, y, value = solve_zero_sum(np.array([[0, -1, 2], [1, 0, -1], [-2, 1, 0]], dtype=float))
        np.testing.assert_allclose(x, [0.25, 0.5, 0.25], atol=1e-9)
        np.testing.assert_allclose(y, [0.25, 0.5, 0.25], atol=1e-9)
        self.assertAlmostEqual(value, 0.0, places=9)

    def test_a_game_that_is_not_symmetric(self):
        # By hand: the row mixes 3/7 and 4/7, the column 2/7 and 5/7, worth 1/7.
        x, y, value = solve_zero_sum(np.array([[3, -1], [-2, 1]], dtype=float))
        np.testing.assert_allclose(x, [3 / 7, 4 / 7], atol=1e-9)
        np.testing.assert_allclose(y, [2 / 7, 5 / 7], atol=1e-9)
        self.assertAlmostEqual(value, 1 / 7, places=9)

    def test_against_the_mix_nothing_wins_over_a_half(self):
        rng = np.random.default_rng(4)
        for n in (5, 20, 60):
            rates = random_rates(n, rng)
            x = equilibrium(rates)
            self.assertAlmostEqual(x.sum(), 1.0, places=9)
            self.assertTrue((x >= 0).all())
            against = rates @ x
            self.assertLessEqual(against.max(), 0.5 + 1e-9, n)
            np.testing.assert_allclose(against[x > metagame.SUPPORT], 0.5, atol=1e-9)

    def test_regret_matching_comes_to_the_same_value(self):
        rng = np.random.default_rng(5)
        payoff = random_rates(8, rng) - 0.5
        x, _, _ = solve_zero_sum(payoff)
        rm, _, _ = regret_matching(payoff, iterations=20000)
        # Its average mix is within a little of an equilibrium: nothing gains much against it.
        self.assertLess((payoff @ rm).max(), 0.01)
        self.assertLess(np.abs(rm - x).max(), 0.05)


class Intervals(unittest.TestCase):
    def test_wilson_by_hand(self):
        low, high = wilson(5, 10)
        self.assertAlmostEqual(low, 0.236590, places=5)
        self.assertAlmostEqual(high, 0.763410, places=5)
        self.assertEqual(wilson(0, 0), (0.0, 1.0))
        self.assertEqual(wilson(0, 10)[0], 0.0)
        self.assertAlmostEqual(wilson(0, 10)[1], 0.277540, places=5)
        self.assertEqual(wilson(10, 10)[1], 1.0)
        self.assertAlmostEqual(wilson(10, 10)[0], 1 - 0.277540, places=5)

    def test_wilson_holds_the_rate_and_narrows(self):
        widths = []
        for games in (10, 100, 1000, 10000):
            low, high = wilson(0.3 * games, games)
            self.assertLess(low, 0.3)
            self.assertGreater(high, 0.3)
            widths.append(high - low)
        self.assertEqual(widths, sorted(widths, reverse=True))

    def test_wilson_covers_about_95_percent(self):
        rng = np.random.default_rng(6)
        wins = rng.binomial(40, 0.2, size=4000)
        covered = np.mean([low <= 0.2 <= high for low, high in (wilson(w, 40) for w in wins)])
        self.assertGreater(covered, 0.93)
        self.assertLess(covered, 0.98)


class Matrices(unittest.TestCase):
    def test_seeds_fill_both_halves(self):
        m = Matrix.from_seeds(["a", "b", "c"], {(0, 1): [1.0, 0.5, 0.75, 0.75], (0, 2): [0.0], (1, 2): []})
        rates = m.rates()
        self.assertAlmostEqual(rates[0, 1], 0.75)
        self.assertAlmostEqual(rates[1, 0], 0.25)
        self.assertEqual(rates[0, 2], 0.0)
        self.assertTrue(math.isnan(rates[1, 2]))
        self.assertEqual(m.games()[0, 1], 8)
        self.assertEqual(m.wins()[0, 1], 6)
        self.assertEqual(m.missing(), [(1, 2)])
        low, high = m.intervals()
        self.assertEqual((low[0, 1], high[0, 1]), wilson(6, 8))
        np.testing.assert_allclose(low[0, 1], 1 - high[1, 0])

    def test_resampling_keeps_each_cells_seeds_and_repeats_under_a_seed(self):
        rng = np.random.default_rng(7)
        seeds = {(i, j): rng.integers(0, 5, size=20) / 4 for i in range(4) for j in range(i + 1, 4)}
        m = Matrix.from_seeds(list("abcd"), seeds)
        one = m.resample(np.random.default_rng(1))
        two = m.resample(np.random.default_rng(1))
        np.testing.assert_array_equal(one.hist, two.hist)
        np.testing.assert_array_equal(one.seeds(), m.seeds())
        np.testing.assert_array_equal(one.hist, one.hist[:, :, ::-1].transpose(1, 0, 2))
        self.assertFalse(np.array_equal(one.hist, m.resample(np.random.default_rng(2)).hist))

    def test_a_cell_won_every_time_stays_won_when_resampled(self):
        m = Matrix.from_seeds(["a", "b"], {(0, 1): [1.0] * 10})
        self.assertEqual(m.resample(np.random.default_rng(3)).rates()[0, 1], 1.0)

    def test_best_of_three(self):
        self.assertAlmostEqual(float(best_of_three(0.5)), 0.5)
        self.assertAlmostEqual(float(best_of_three(0.6)), 0.648)
        self.assertEqual(float(best_of_three(1.0)), 1.0)
        p = np.linspace(0, 1, 11)
        np.testing.assert_allclose(best_of_three(p) + best_of_three(1 - p), 1.0)

    def test_against_a_field(self):
        m = Matrix.from_seeds(["a", "b", "c"], {(0, 1): [1.0] * 8, (0, 2): [0.25] * 8, (1, 2): [0.5] * 8})
        rates, half = metagame.against_field(m, [0.0, 1.0, 0.0])
        np.testing.assert_allclose(rates, [1.0, 0.5, 0.5])
        self.assertEqual(half[1], 0.0, "a mirror is a half exactly")
        self.assertGreater(half[0], 0.0, "a cell won every time still has an interval")
        rates, _ = metagame.against_field(m, [0.5, 0.0, 0.5])
        np.testing.assert_allclose(rates, [0.375, 0.25, 0.625])

    def test_the_equilibrium_of_resampled_matrices(self):
        m = Matrix.from_seeds(["a", "b", "c", "d"], {(0, 1): [0.25] * 30, (0, 2): [0.75] * 30, (1, 2): [0.25] * 30, (0, 3): [1.0] * 30, (1, 3): [1.0] * 30, (2, 3): [1.0] * 30})
        boot = metagame.stability(m, 20, np.random.default_rng(1))
        self.assertEqual(boot.shape, (20, 4))
        np.testing.assert_allclose(boot[:, 3], 0.0, err_msg="a deck that loses every game never comes in")
        np.testing.assert_allclose(boot.sum(1), 1.0)


class Tournaments(unittest.TestCase):
    def test_a_seed_repeats_the_events(self):
        rates = best_of_three(random_rates(5, np.random.default_rng(8)))
        shares = np.array([0.4, 0.3, 0.1, 0.1, 0.1])
        one = hero_odds(rates, shares, 32, 5, 8, 300, np.random.default_rng(11))
        two = hero_odds(rates, shares, 32, 5, 8, 300, np.random.default_rng(11))
        other = hero_odds(rates, shares, 32, 5, 8, 300, np.random.default_rng(12))
        for a, b in zip(one, two):
            np.testing.assert_array_equal(a, b)
        self.assertFalse(np.array_equal(one[0], other[0]))

    def test_even_decks_make_the_cut_at_the_cuts_share(self):
        rates = np.full((3, 3), 0.5)
        cut, win, titles = hero_odds(rates, np.full(3, 1 / 3), 64, 6, 8, 3000, np.random.default_rng(9))
        for c, w in zip(cut, win):
            low, high = wilson(c * 3000, 3000)
            self.assertLess(low, 8 / 64)
            self.assertGreater(high, 8 / 64)
            low, high = wilson(w * 3000, 3000)
            self.assertLess(low, 1 / 64)
            self.assertGreater(high, 1 / 64)
        self.assertAlmostEqual(titles.sum(), 1.0)

    def test_a_deck_that_wins_every_match_wins_every_event(self):
        rates = np.array([[0.5, 1.0, 1.0], [0.0, 0.5, 0.5], [0.0, 0.5, 0.5]])
        for players in (64, 63, 10):
            cut, win, _ = hero_odds(rates, np.array([0.0, 0.5, 0.5]), players, 4, 8, 200, np.random.default_rng(10))
            self.assertEqual((cut[0], win[0]), (1.0, 1.0), players)
            self.assertLess(win[1], 0.2)

    def test_every_event_has_its_cut_and_one_winner(self):
        rng = np.random.default_rng(12)
        rates = best_of_three(random_rates(4, rng))
        for players, cut in ((16, 4), (17, 8), (33, 8), (8, 8)):
            decks = rng.integers(0, 4, size=(50, players))
            made, champion = simulate(rates, decks, 4, cut, rng)
            np.testing.assert_array_equal(made.sum(1), cut)
            np.testing.assert_array_equal(champion.sum(1), 1)
            self.assertTrue((made | ~champion).all(), "the winner made the cut")

    def test_the_bracket_keeps_the_top_seeds_apart(self):
        self.assertEqual(bracket(8), [0, 7, 3, 4, 1, 6, 2, 5])
        self.assertEqual(bracket(2), [0, 1])
        for size in (4, 16, 32):
            order = bracket(size)
            self.assertEqual(sorted(order), list(range(size)))
            half = size // 2
            self.assertIn(0, order[:half])
            self.assertIn(1, order[half:])
            self.assertTrue(all(a + b == size - 1 for a, b in zip(order[0::2], order[1::2])))


class Decks(unittest.TestCase):
    def test_placings(self):
        self.assertEqual(meta.rank_of("1st 12-0-2"), 1)
        self.assertEqual(meta.rank_of("Top8"), 8)
        self.assertEqual(meta.rank_of("Top 16 3-1-0"), 16)
        self.assertEqual(meta.rank_of("41.2k views"), math.inf)

    def test_a_legends_lists_in_the_readmes_order(self):
        rows = [
            dict(id="a", tier=2, placing="1st", players=500),
            dict(id="b", tier=1, placing="Top 16", players=12),
            dict(id="c", tier=1, placing="9th", players=40),
            dict(id="d", tier=1, placing="3rd", players=20),
            dict(id="e", tier=1, placing="3rd", players=200),
            dict(id="f", tier=1, placing="Top 8", players=10),
        ]
        self.assertEqual([r["id"] for r in sorted(rows, key=meta.list_order)], ["e", "d", "f", "c", "b", "a"])

    def test_one_list_per_legend(self):
        picks, rows = meta.tournament_lists()
        legends = [p["legend"] for p in picks]
        self.assertEqual(len(legends), len(set(legends)))
        self.assertEqual(set(legends), {r["legend"] for r in rows})
        shares = meta.observed_shares([dict(legend=p["legend"]) for p in picks])
        self.assertAlmostEqual(shares.sum(), 1.0)

    def test_since_prefers_a_legends_lists_from_then(self):
        # The field after the bans (rift.bans --since): a Legend with a list since the date gets its best one from
        # then, the others their best of all; the shares count only the field lists since.
        since = "2026-11-14"
        picks, rows = meta.tournament_lists(since)
        everyone, _ = meta.tournament_lists()
        self.assertEqual({p["legend"] for p in picks}, {p["legend"] for p in everyone})
        recent = {r["legend"] for r in rows if (r["date"] or "") >= since}
        self.assertTrue(recent, "the pool holds lists from events under the bans")
        for p in picks:
            self.assertEqual((p["date"] or "") >= since, p["legend"] in recent, p["id"])
        shares = meta.observed_shares([dict(legend=p["legend"]) for p in picks], since=since)
        self.assertAlmostEqual(shares.sum(), 1.0)
        counted = {r["legend"] for r in rows if r["field"] and (r["date"] or "") >= since}
        for p, share in zip(picks, shares):
            self.assertEqual(share > 0, p["legend"] in counted, p["id"])


@unittest.skipUnless(DLL, "needs RB_PY_DLL")
class RealMatrix(unittest.TestCase):
    def run_meta(self, *argv):
        with redirect_stdout(StringIO()):
            meta.main(list(argv))

    def lines(self, folder):
        return sorted(meta.read_lines(folder), key=lambda line: (line["a"], line["b"], line["seed"]))

    def test_a_tiny_matrix_resumes_and_repeats_over_workers(self):
        with tempfile.TemporaryDirectory() as one, tempfile.TemporaryDirectory() as two:
            common = ["--decks", "yi,vex,irelia", "--pilot", "random", "--threads", "2", "--slots", "4", "--dll", DLL]
            self.run_meta("matrix", "--run", one, "--seeds", "2", "--workers", "1", *common)
            with open(os.path.join(one, "matrix.json"), encoding="utf8") as f:
                data = json.load(f)
            self.assertEqual([d["id"] for d in data["decks"]], ["yi", "vex", "irelia"])
            games = np.array(data["games"])
            self.assertEqual(games[np.triu_indices(3, 1)].tolist(), [4, 4, 4])
            rates = np.array(data["rate"])
            np.testing.assert_allclose(rates + rates.T, 1.0)
            self.assertEqual(len(self.lines(one)), 12)
            self.run_meta("matrix", "--run", one, "--seeds", "3", "--workers", "1", *common)
            self.assertEqual(len(self.lines(one)), 18, "going on plays only the new seed")
            # The same run spread over two processes plays the same games.
            self.run_meta("matrix", "--run", two, "--seeds", "3", "--workers", "2", *common)
            strip = lambda lines: [(l["a"], l["b"], l["seed"], l["winner"], l["games"]) for l in lines]
            self.assertEqual(strip(self.lines(one)), strip(self.lines(two)))
            with self.assertRaises(SystemExit, msg="another list of decks is another run"):
                self.run_meta("matrix", "--run", one, "--seeds", "3", "--workers", "1", *common[:1], "yi,vex", *common[2:])
            matrix, _ = meta.load_matrix(os.path.join(two, "matrix.json"))
            self.assertEqual(matrix.games()[0, 1], 6)

    def test_best_of_three_matches(self):
        with tempfile.TemporaryDirectory() as folder:
            self.run_meta("matrix", "--run", folder, "--decks", "yi,irelia", "--format", "match", "--pilot", "random", "--seeds", "2", "--workers", "1", "--threads", "2", "--slots", "4", "--dll", DLL)
            lines = meta.read_lines(folder)
            self.assertEqual(len(lines), 4)
            for line in lines:
                self.assertIn(len(line["games"]), (2, 3))
                if line["winner"] is not None:
                    winners = [g[1] for g in line["games"]]
                    self.assertEqual(winners.count(line["winner"]), 2)
            matrix, data = meta.load_matrix(os.path.join(folder, "matrix.json"))
            self.assertEqual(matrix.kind, "match")
            np.testing.assert_allclose(matrix.match_rates(), matrix.rates(0.5))


if __name__ == "__main__":
    unittest.main()
