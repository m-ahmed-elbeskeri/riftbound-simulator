"""The metagame from a matchup matrix (plan C5): the equilibrium of the deck-choice game, the
expected win rate against a field, and tournaments. NumPy alone, so none of it needs torch or
`rb_py`; `rift.meta` plays the games and calls this.

**A cell** keeps, for one pairing, how many seeds ended at each pair score. A seed is the
pairing played twice on that seed with the decks swapping sides, and its score is the row deck's
mean over the two, so 0, 1/4, 1/2, 3/4 or 1 (a game with no winner scores 1/2). That is all
`resample` needs to resample the games, a seed at a time, because the two games of a seed are
not independent.
"""
import math

import numpy as np

#: A 95% interval, normal approximation.
Z = 1.96
#: A seed's pair score, by bin of `Matrix.hist`.
LEVELS = np.arange(5) / 4
#: A mix's weight under this is no weight.
SUPPORT = 1e-6


def wilson(wins, games, z=Z):
    """A 95% interval for a rate, sane at 0 and at 1."""
    if games == 0:
        return (0.0, 1.0)
    p = wins / games
    d = 1 + z * z / games
    mid = (p + z * z / (2 * games)) / d
    half = z * math.sqrt(p * (1 - p) / games + z * z / (4 * games * games)) / d
    return (max(0.0, mid - half), min(1.0, mid + half))


def best_of_three(p):
    """A match won from independent games won at `p`: two straight, or two of three."""
    p = np.asarray(p, dtype=np.float64)
    return p * p * (3 - 2 * p)


class Matrix:
    """Decks and, for each ordered pair, `hist[i, j]`: seeds by i's pair score against j. The
    two halves agree, `hist[j, i]` being `hist[i, j]` reversed, and the diagonal is empty: a
    mirror is a half by symmetry when one pilot plays both sides. `kind` is `game` or `match`."""

    def __init__(self, ids, hist, kind="game", names=None):
        self.ids = list(ids)
        self.names = list(names) if names is not None else list(ids)
        self.kind = kind
        self.hist = np.asarray(hist, dtype=np.int64)
        n = len(self.ids)
        if self.hist.shape != (n, n, len(LEVELS)):
            raise ValueError(f"hist is {self.hist.shape}, not ({n}, {n}, {len(LEVELS)})")

    @classmethod
    def from_seeds(cls, ids, seeds, kind="game", names=None):
        """`seeds[(i, j)]`: the pair scores of deck i against deck j, one per seed, i < j."""
        n = len(ids)
        hist = np.zeros((n, n, len(LEVELS)), dtype=np.int64)
        for (i, j), scores in seeds.items():
            bins = np.rint(np.asarray(scores, dtype=np.float64) * 4).astype(np.int64)
            counts = np.bincount(bins, minlength=len(LEVELS))
            hist[i, j] += counts
            hist[j, i] += counts[::-1]
        return cls(ids, hist, kind, names)

    def seeds(self):
        return self.hist.sum(-1)

    def games(self):
        """Two games a seed, or two matches."""
        return 2 * self.seeds()

    def rates(self, empty=np.nan):
        """Each deck's win rate against each other, a half on the diagonal; `empty` where no seed was played."""
        seeds = self.seeds()
        total = (self.hist * LEVELS).sum(-1)
        out = np.divide(total, seeds, out=np.full(seeds.shape, empty, dtype=np.float64), where=seeds > 0)
        np.fill_diagonal(out, 0.5)
        return out

    def wins(self):
        """Games won, a game with no winner as a half."""
        return 2 * (self.hist * LEVELS).sum(-1)

    def intervals(self):
        """Wilson's 95% interval of each cell over its games, (low, high), the diagonal (0.5, 0.5).
        Over games rather than seeds: swapping sides takes out the first player's edge, so a seed's
        two games vary less together than two free games, and this errs wide."""
        games, wins = self.games(), self.wins()
        low, high = np.zeros(games.shape), np.ones(games.shape)
        for i, j in zip(*np.nonzero(games)):
            low[i, j], high[i, j] = wilson(wins[i, j], games[i, j])
        np.fill_diagonal(low, 0.5)
        np.fill_diagonal(high, 0.5)
        return low, high

    def variances(self):
        """Each cell's variance as Wilson's interval reads it (Agresti and Coull's centre), for sums
        of cells; nothing on the diagonal, and a quarter where nothing was played."""
        games, wins = self.games(), self.wins()
        n = games + Z * Z
        p = (wins + Z * Z / 2) / n
        out = p * (1 - p) / n
        out[games == 0] = 0.25
        np.fill_diagonal(out, 0.0)
        return out

    def missing(self):
        """The pairings with no seed, as (i, j), i < j."""
        seeds = self.seeds()
        return [(i, j) for i in range(len(self.ids)) for j in range(i + 1, len(self.ids)) if seeds[i, j] == 0]

    def resample(self, rng):
        """The games drawn again with replacement, a seed at a time, each pairing keeping its count."""
        n = len(self.ids)
        upper = np.triu_indices(n, 1)
        cells = self.hist[upper]
        counts = cells.sum(-1)
        drawn = np.zeros_like(cells)
        played = counts > 0
        if played.any():
            drawn[played] = rng.multinomial(counts[played], cells[played] / counts[played, None])
        hist = np.zeros_like(self.hist)
        hist[upper] = drawn
        hist[upper[1], upper[0]] = drawn[:, ::-1]
        return Matrix(self.ids, hist, self.kind, self.names)

    def subset(self, keep):
        """The matrix of only these decks, by index."""
        keep = list(keep)
        return Matrix([self.ids[k] for k in keep], self.hist[np.ix_(keep, keep)], self.kind, [self.names[k] for k in keep])

    def match_rates(self, empty=0.5):
        """Each pairing's best-of-three win rate: as played in a `match` matrix, or from a `game`
        matrix's games as if they were independent (`best_of_three`), which leaves out the loser's
        choice of order, the battlefields used up and sideboarding."""
        rates = self.rates(empty)
        return rates if self.kind == "match" else best_of_three(rates)


def solve_zero_sum(payoff, tol=1e-9):
    """A zero-sum game by linear programming: the row player's maximin mix, the column player's
    minimax mix and the value, for `payoff[i, j]` what the row player gets. The simplex method on
    the classic form, max sum(y) with (payoff + shift) y <= 1 and y >= 0, the shift making every
    entry at least 1; the row mix is its dual. Bland's rule, so it cannot cycle on the ties a
    symmetric game is full of."""
    a = np.asarray(payoff, dtype=np.float64)
    m, n = a.shape
    shift = 1.0 - a.min()
    tableau = np.zeros((m + 1, n + m + 1))
    tableau[:m, :n] = a + shift
    tableau[:m, n : n + m] = np.eye(m)
    tableau[:m, -1] = 1.0
    tableau[m, :n] = -1.0
    basis = list(range(n, n + m))
    for _ in range(50 * (m + n) + 1000):
        entering = np.nonzero(tableau[m, :-1] < -tol)[0]
        if len(entering) == 0:
            break
        col = int(entering[0])
        column = tableau[:m, col]
        rows = np.nonzero(column > tol)[0]
        ratios = tableau[rows, -1] / column[rows]
        best = ratios.min()
        tied = rows[ratios <= best + tol]
        row = int(min(tied, key=lambda r: basis[r]))
        tableau[row] /= tableau[row, col]
        others = np.arange(m + 1) != row
        tableau[others] -= np.outer(tableau[others, col], tableau[row])
        basis[row] = col
    else:
        raise RuntimeError("the simplex method did not finish")
    total = tableau[m, -1]
    y = np.zeros(n)
    for r, b in enumerate(basis):
        if b < n:
            y[b] = tableau[r, -1]
    x = tableau[m, n : n + m].copy()
    x, y = np.clip(x, 0, None), np.clip(y, 0, None)
    x[x < tol] = 0.0
    y[y < tol] = 0.0
    return x / x.sum(), y / y.sum(), 1.0 / total - shift


def regret_matching(payoff, iterations=4000):
    """Row and column mixes of a zero-sum table of the row's win rates, and their value: the
    average strategies of regret matching. Slow to put exactly nothing on a strategy, so for the
    equilibrium's support use `solve_zero_sum`."""
    rows, columns = payoff.shape
    row_regret, column_regret = np.zeros(rows), np.zeros(columns)
    row_sum, column_sum = np.zeros(rows), np.zeros(columns)
    for _ in range(iterations):
        x = np.maximum(row_regret, 0)
        x = x / x.sum() if x.sum() > 0 else np.full(rows, 1 / rows)
        y = np.maximum(column_regret, 0)
        y = y / y.sum() if y.sum() > 0 else np.full(columns, 1 / columns)
        row_values = payoff @ y
        column_values = -(x @ payoff)
        row_regret += row_values - x @ row_values
        column_regret += column_values - y @ column_values
        row_sum += x
        column_sum += y
    x, y = row_sum / row_sum.sum(), column_sum / column_sum.sum()
    return x, y, float(x @ payoff @ y)


def equilibrium(rates):
    """The deck-choice game's equilibrium mix: a symmetric zero-sum game where choosing i against
    j pays `rates[i, j] - 1/2`. Its value is 0, so every deck in the mix wins a half against the
    mix, and none does better."""
    x, _, _ = solve_zero_sum(np.asarray(rates) - 0.5)
    return x


def stability(matrix, resamples, rng):
    """The equilibrium on `resamples` resampled matrices: an array (resamples, decks)."""
    return np.array([equilibrium(matrix.resample(rng).rates(0.5)) for _ in range(resamples)])


def against_field(matrix, shares):
    """Each deck's expected win rate against a field of these shares, and its interval's half,
    the field taken as known: (rate, half). A mirror is a half exactly."""
    shares = np.asarray(shares, dtype=np.float64)
    rates = matrix.rates(0.5) @ shares
    half = Z * np.sqrt(matrix.variances() @ (shares * shares))
    return rates, half


def bracket(size):
    """Seeds of a single-elimination bracket in the order they meet, 0 the top seed: 1 v 8, 4 v 5,
    2 v 7, 3 v 6 for eight, so the top two can meet only in the final."""
    order = [0]
    while len(order) < size:
        n = 2 * len(order)
        order = [s for seed in order for s in (seed, n - 1 - seed)]
    return order


def simulate(match_rates, decks, rounds, cut, rng):
    """Events of Swiss rounds and a top cut, one per row of `decks` (events, players): each player's
    deck. Every match is a best of three, won at `match_rates[i, j]` by i, and none is drawn.

    Swiss: three points a win, pairings by standing, the top unpaired player against the highest
    below who has not played them yet (or the highest left if all have), a bye to the lowest player
    without one when the count is odd, worth a win. The cut ranks by points, then opponents'
    match-win rate (each at least a third, byes left out), then by lot. Returns (made the cut, won),
    boolean (events, players)."""
    events, players = decks.shape
    rows = np.arange(events)
    points = np.zeros((events, players), dtype=np.int64)
    won = np.zeros((events, players), dtype=np.int64)
    played = np.zeros((events, players), dtype=np.int64)
    met = np.zeros((events, players, players), dtype=bool)
    had_bye = np.zeros((events, players), dtype=bool)
    pairs = players // 2
    for _ in range(rounds):
        # Everything below is in standing order: position k is the kth player in the standings.
        order = np.argsort(-(points + 0.9 * rng.random((events, players))), axis=1, kind="stable")
        free = np.ones((events, players), dtype=bool)
        if players % 2:
            # The bye: the lowest in the standings who has not had one.
            no_bye = np.take_along_axis(~had_bye, order, 1)
            last = players - 1 - np.argmax(no_bye[:, ::-1], axis=1)
            given = order[rows, last]
            free[rows, last] = False
            had_bye[rows, given] = True
            points[rows, given] += 3
        met_here = met[rows[:, None, None], order[:, :, None], order[:, None, :]]
        at_p = np.zeros((events, pairs), dtype=np.int64)
        at_q = np.zeros((events, pairs), dtype=np.int64)
        for k in range(pairs):
            p = np.argmax(free, axis=1)
            free[rows, p] = False
            fresh = free & ~met_here[rows, p]
            q = np.where(fresh.any(1), np.argmax(fresh, axis=1), np.argmax(free, axis=1))
            free[rows, q] = False
            at_p[:, k], at_q[:, k] = p, q
        p, q = np.take_along_axis(order, at_p, 1), np.take_along_axis(order, at_q, 1)
        p_wins = rng.random((events, pairs)) < match_rates[np.take_along_axis(decks, p, 1), np.take_along_axis(decks, q, 1)]
        # A player is in one match a round, so no index repeats within a row.
        winner = np.where(p_wins, p, q)
        points[rows[:, None], winner] += 3
        won[rows[:, None], winner] += 1
        played[rows[:, None], p] += 1
        played[rows[:, None], q] += 1
        met[rows[:, None], p, q] = True
        met[rows[:, None], q, p] = True
    rate = np.maximum(np.divide(won, played, out=np.zeros(won.shape), where=played > 0), 1 / 3)
    opponents = met.sum(2)
    omw = np.divide((met * rate[:, None, :]).sum(2), opponents, out=np.zeros(rate.shape), where=opponents > 0)
    standing = np.lexsort((rng.random((events, players)), -omw, -points), axis=1)
    top = standing[:, :cut][:, bracket(cut)]
    made = np.zeros((events, players), dtype=bool)
    made[rows[:, None], top] = True
    alive = top
    while alive.shape[1] > 1:
        p, q = alive[:, 0::2], alive[:, 1::2]
        p_wins = rng.random(p.shape) < match_rates[decks[rows[:, None], p], decks[rows[:, None], q]]
        alive = np.where(p_wins, p, q)
    champion = np.zeros((events, players), dtype=bool)
    champion[rows, alive[:, 0]] = True
    return made, champion


def hero_odds(match_rates, shares, players, rounds, cut, sims, rng, chunk=1024):
    """For each deck, the chance that a player bringing it into an event of `players`, the others'
    decks drawn from `shares`, makes the cut and wins it. Returns (cut, win), each per deck, and
    each deck's share of the events the others won: who wins when the field is these shares."""
    n = len(shares)
    made_cut, titles, field_titles = np.zeros(n), np.zeros(n), np.zeros(n)
    for hero in range(n):
        left = sims
        while left > 0:
            size = min(chunk, left)
            left -= size
            decks = rng.choice(n, size=(size, players), p=shares)
            decks[:, 0] = hero
            made, champion = simulate(match_rates, decks, rounds, cut, rng)
            made_cut[hero] += made[:, 0].sum()
            titles[hero] += champion[:, 0].sum()
            np.add.at(field_titles, decks[:, 1:][champion[:, 1:]], 1)
    return made_cut / sims, titles / sims, field_titles / field_titles.sum()
