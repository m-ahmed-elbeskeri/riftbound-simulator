"""What a rollout keeps, and advantages over one seat's own decisions (plan B5).

**Compact.** Tables are padded to their capacity, 15.7 KB a decision, and about 2.1 KB
of that is in use (port/OBS.md). A table's rows fill from the top, so a decision's rows
are all that is kept: `Ragged` holds them end to end with a count per decision, and pads
again only for the minibatch that reads them.

**Trajectories.** Both seats act in one game, and a seat's next decision can come much
later: at the end of a window, each seat of each unfinished game has a last decision
whose successor nobody has seen. That decision still bootstraps the one before it. It
is not trained on yet, and is held over to the next window, where it opens that seat's
trajectory and gets its advantage. Dropping it instead would drop the decisions followed
by the longest gaps most often. Its log-probability stays the one it was played with,
which is what the policy ratio needs even though the network has since moved, so its
ratio is not 1 on the next update's first epoch; nothing else's differs.

**Match decisions** (plan B8, `kind` above 0) are a trajectory of their own: one side's
battlefields, turn orders and sideboard steps of one episode, ended by the match's result, with
the match value head as the critic. A match outlasts many windows, and all its answer is at its
end, so **every row waits until the match ends**, and is trained on then. By that time the network
has moved and another set of names is hidden, so the ratio would be mostly noise on rows this rare;
`ppo.refresh_match_rows` reads each row's log-probability and value again first. That treats a row
played a few updates ago as played now, which is a small bias, and it is what lets them teach.
"""
import numpy as np


def gae(values, terminal=None, gamma=1.0, lam=0.95):
    """Advantages and returns over one seat's decisions, oldest first. `terminal` is what
    the seat scored if the game ended after its last decision. If it is None the game
    goes on, the last decision only bootstraps, and one fewer row comes back."""
    n = len(values)
    trained = n if terminal is not None else n - 1
    advantages = np.zeros(max(trained, 0), dtype=np.float32)
    following = 0.0
    for i in range(trained - 1, -1, -1):
        delta = (terminal - values[i]) if i == n - 1 else (gamma * values[i + 1] - values[i])
        following = delta + gamma * lam * following
        advantages[i] = following
    return advantages, advantages + values[: max(trained, 0)]


class Ragged:
    """Rows of one table for many decisions, end to end, reused between windows so the
    memory is allocated once."""

    def __init__(self, columns, dtype=np.int16, capacity=4096):
        self.columns = columns
        self.data = np.empty((capacity, columns), dtype=dtype)
        self.offsets = np.zeros(1024, dtype=np.int64)
        self.decisions = 0

    @property
    def used(self):
        return int(self.offsets[self.decisions])

    @property
    def nbytes_used(self):
        return self.used * self.data.shape[1] * self.data.itemsize + self.decisions * 8

    @property
    def nbytes_allocated(self):
        return self.data.nbytes + self.offsets.nbytes

    def reset(self):
        self.decisions = 0

    def extend(self, rows, counts):
        """`rows` (total, columns) end to end; `counts` how many belong to each decision."""
        total = self.used + rows.shape[0]
        if total > self.data.shape[0]:
            grown = np.empty((max(total, int(self.data.shape[0] * 1.5)), self.columns), dtype=self.data.dtype)
            grown[: self.used] = self.data[: self.used]
            self.data = grown
        at = self.used
        self.data[at:total] = rows
        need = self.decisions + len(counts) + 1
        if need > len(self.offsets):
            grown = np.zeros(max(need, int(len(self.offsets) * 1.5)), dtype=np.int64)
            grown[: self.decisions + 1] = self.offsets[: self.decisions + 1]
            self.offsets = grown
        self.offsets[self.decisions + 1 : need] = at + np.cumsum(counts)
        self.decisions += len(counts)

    def counts(self, index=None):
        if index is None:
            return np.diff(self.offsets[: self.decisions + 1])
        return self.offsets[index + 1] - self.offsets[index]

    def take(self, index):
        """Padded to the longest of these decisions: (values, mask)."""
        counts = self.counts(index)
        most = int(counts.max()) if len(counts) else 0
        values = np.zeros((len(index), most, self.columns), dtype=self.data.dtype)
        mask = np.arange(most)[None, :] < counts[:, None]
        if most:
            where = self.offsets[index][:, None] + np.arange(most)[None, :]
            values[mask] = self.data[where[mask]]
        return values, mask

    def select(self, index):
        """These decisions, still compact: (rows, counts), copies."""
        counts = self.counts(index)
        total = int(counts.sum())
        rows = np.empty((total, self.columns), dtype=self.data.dtype)
        if total:
            starts = self.offsets[index]
            repeated = np.repeat(starts, counts)
            within = np.arange(total) - np.repeat(np.cumsum(counts) - counts, counts)
            rows[:] = self.data[repeated + within]
        return rows, counts


class Rows:
    """One table's rows in use for some decisions, still end to end, and where each goes once padded: `take_rows`'s,
    for `ppo.send` to pad on the GPU. The rows are `data[source]`; row `i` goes to row `to[i]` of the padded array
    reshaped to (decisions x longest, columns), whose shape is `shape`; the rest is zeros, as `Ragged.take` pads."""

    __slots__ = ("data", "source", "to", "shape")

    def __init__(self, data, source, to, shape):
        self.data, self.source, self.to, self.shape = data, source, to, shape

    @property
    def dtype(self):
        return self.data.dtype

    def padded(self):
        """The padded array, here: `Ragged.take`'s values."""
        values = np.zeros(self.shape, dtype=self.data.dtype)
        values.reshape(-1, self.shape[2])[self.to] = self.data[self.source]
        return values


class CompactObs:
    """Every table of a decision, rows in use only. `take` gives what `RiftNet` reads."""

    def __init__(self, schema):
        self.tables = {name: Ragged(len(t["columns"]), capacity=256) for name, t in schema["tables"].items()}
        self.effects = {"ability_effect": ("ability", Ragged(schema["ability_effect_len"], capacity=64)), "gained_effect": ("gained", Ragged(schema["ability_effect_len"], capacity=64))}

    def reset(self):
        for table in self.tables.values():
            table.reset()
        for _, table in self.effects.values():
            table.reset()

    def __len__(self):
        return next(iter(self.tables.values())).decisions

    def _stores(self):
        for name, table in self.tables.items():
            yield name, name, table
        for name, (source, table) in self.effects.items():
            yield name, source, table

    def append(self, obs, games):
        """These games' rows from `env.observe()`'s arrays, which are copied."""
        masks = {}
        for name, source, table in self._stores():
            found = masks.get(source)
            if found is None:
                mask = obs[f"{source}_mask"][games]
                found = masks[source] = (np.nonzero(mask), mask.sum(1))
            (at, row), counts = found
            table.extend(obs[name][games[at], row], counts)

    def take(self, index):
        out = {}
        for name, _, table in self._stores():
            values, mask = table.take(index)
            out[name] = values
            if name in self.tables:
                out[f"{name}_mask"] = mask
        return out

    def take_rows(self, index):
        """`take`, each table's values as `Rows`, unpadded: a padded table is mostly zeros (the after-state's 166
        columns per legal move, padded to the batch's most moves), which the CPU then filled and copied for nothing.
        The masks as `take` gives them."""
        out = {}
        decisions = len(index)
        for name, _, table in self._stores():
            counts = table.counts(index)
            most = int(counts.max()) if decisions else 0
            before = np.cumsum(counts) - counts
            place = np.arange(int(counts.sum()))
            source = place + np.repeat(table.offsets[index] - before, counts)
            to = place + np.repeat(np.arange(decisions, dtype=np.int64) * most - before, counts)
            out[name] = Rows(table.data, source, to, (decisions, most, table.columns))
            if name in self.tables:
                out[f"{name}_mask"] = np.arange(most)[None, :] < counts[:, None]
        return out

    def select(self, index):
        return {name: table.select(index) for name, _, table in self._stores()}

    def extend(self, selected):
        for name, _, table in self._stores():
            table.extend(*selected[name])

    def counts(self, name, index=None):
        return self.tables[name].counts(index)

    @property
    def nbytes_used(self):
        return sum(table.nbytes_used for _, _, table in self._stores())

    @property
    def nbytes_allocated(self):
        return sum(table.nbytes_allocated for _, _, table in self._stores())


#: A game's result: it stopped on an engine error, so nothing of it is trained on.
DROPPED = "dropped"
#: `kind` of a battlefield decision (`MatchEnv.observe`).
BATTLEFIELD = 2

FIELDS = {
    "game": np.int32,
    "episode": np.int32,
    "seat": np.int8,
    "action": np.int16,
    "legal": np.int16,
    "logp": np.float32,
    "value": np.float32,
    # The opponent's next move, once it is seen: its verb and card row, or -1.
    "opp_verb": np.int16,
    "opp_card": np.int16,
    # Held over from the window before.
    "carried": np.bool_,
    # 0 a game decision; 1 sideboard, 2 battlefield, 3 order. `episode` then counts matches.
    "kind": np.int8,
    # On a battlefield decision, the row of the battlefield the opponent presented, once shown.
    "opp_bf": np.int16,
}


class Window:
    """What one rollout window produced for the update: row numbers into the `Rollout`'s
    stores, each with its advantage and return. `value_accuracy`: over the decisions of
    games the window saw end with a winner, how often the value head called the winner."""

    def __init__(self, index, advantages, returns, value_accuracy=float("nan")):
        self.index = index
        self.advantages = advantages
        self.returns = returns
        self.value_accuracy = value_accuracy


class Rollout:
    """One window of the live network's decisions, across all games and seats."""

    def __init__(self, schema, n_games):
        self.schema = schema
        self.n_games = n_games
        self.obs = CompactObs(schema)
        self.hidden = Ragged(1, capacity=256)
        self.deck = Ragged(2, capacity=4096)
        self.fields = {name: np.zeros(1024, dtype=dtype) for name, dtype in FIELDS.items()}
        self.size = 0
        # Rows waiting to hear the opponent's next move: by game, then by seat.
        self.waiting = [([], []) for _ in range(n_games)]
        # Battlefield decisions waiting to hear what the opponent presented: the same.
        self.bf_waiting = [([], []) for _ in range(n_games)]
        self.ended = {}
        self.match_ended = {}
        self.held = None
        # What the update that trains on this window reads of how it was played (`ppo.overlap`, where the
        # learner is not the network that played): the card names hidden, and the update whose network played.
        self.names = None
        self.played_by = None

    def _grow(self, need):
        if need > len(self.fields["game"]):
            size = max(need, int(len(self.fields["game"]) * 1.5))
            for name, array in self.fields.items():
                grown = np.zeros(size, dtype=array.dtype)
                grown[: self.size] = array[: self.size]
                self.fields[name] = grown

    def note_moves(self, last_move):
        """`labels()["last_move"]`, read before stepping: (seat + 1, verb, card row) of
        each game's last move. It answers the rows of the other seat that were waiting
        for the opponent's next action."""
        verb, card = self.fields["opp_verb"], self.fields["opp_card"]
        for game, (seat, v, c) in enumerate(last_move.tolist()):
            if seat == 0:
                continue
            rows = self.waiting[game][2 - seat]
            if rows:
                verb[rows] = v
                card[rows] = c
                rows.clear()

    def add(self, obs, labels, games, seats, episodes, actions, logp, values, legal, kinds=None):
        """The live network's decisions of one step, before the environment moves on.
        `kinds`, from a `MatchEnv`: which are match decisions (`FIELDS`, `kind`)."""
        count = len(games)
        if count == 0:
            return
        start = self.size
        self._grow(start + count)
        self.obs.append(obs, games)
        hidden_mask = obs["hidden_mask"][games]
        at, row = np.nonzero(hidden_mask)
        self.hidden.extend(labels["hidden_truth"][games[at], row][:, None], hidden_mask.sum(1))
        deck_rows = labels["opp_deck"][games]
        at, row = np.nonzero(deck_rows[:, :, 1] > 0)
        self.deck.extend(deck_rows[at, row], (deck_rows[:, :, 1] > 0).sum(1))
        f = self.fields
        end = start + count
        f["game"][start:end] = games
        f["episode"][start:end] = episodes
        f["seat"][start:end] = seats
        f["action"][start:end] = actions
        f["legal"][start:end] = legal
        f["logp"][start:end] = logp
        f["value"][start:end] = values
        f["opp_verb"][start:end] = -1
        f["opp_card"][start:end] = -1
        f["carried"][start:end] = False
        f["kind"][start:end] = 0 if kinds is None else kinds
        f["opp_bf"][start:end] = -1
        self.size = end
        for i, (game, seat) in enumerate(zip(games.tolist(), seats.tolist())):
            kind = 0 if kinds is None else kinds[i]
            if kind == 0:
                self.waiting[game][seat].append(start + i)
            elif kind == BATTLEFIELD:
                self.bf_waiting[game][seat].append(start + i)

    def end_game(self, game, episode, scores):
        """Game `game`, episode `episode` ended. `scores` is what each seat scored, or
        `DROPPED`."""
        self.ended[(game, episode)] = scores
        self.waiting[game][0].clear()
        self.waiting[game][1].clear()

    def note_presented(self, game, rows_by_seat):
        """Both battlefields of this slot's game are known: `rows_by_seat[s]` is the table row of
        the one seat `s` presented. It answers the other seat's waiting decisions."""
        for seat in (0, 1):
            rows = self.bf_waiting[game][seat]
            if rows:
                self.fields["opp_bf"][rows] = rows_by_seat[1 - seat]
                rows.clear()

    def end_match(self, game, match, scores):
        """Slot `game`'s match `match` ended. `scores` is what each side scored, or `DROPPED`."""
        self.match_ended[(game, match)] = scores
        self.bf_waiting[game][0].clear()
        self.bf_waiting[game][1].clear()

    def match_rows_ending(self):
        """The match decisions this window's end will train on: `ppo.refresh_match_rows` reads them."""
        f = self.fields
        rows = np.nonzero(f["kind"][: self.size] > 0)[0]
        keep = [r for r in rows.tolist() if self.match_ended.get((int(f["game"][r]), int(f["episode"][r])), DROPPED) is not DROPPED]
        return np.array(keep, dtype=np.int64)

    def _close_matches(self, rows, lam, advantages, returns, trained, held):
        """Each ended match's rows get advantages and returns; a match still going keeps all its rows."""
        f = self.fields
        by_key = {}
        for r in rows.tolist():
            by_key.setdefault((int(f["game"][r]), int(f["episode"][r]), int(f["seat"][r])), []).append(r)
        for (game, match, seat), part in by_key.items():
            result = self.match_ended.get((game, match))
            if result is DROPPED:
                continue
            if result is None:
                held.extend(part)
                continue
            part = np.array(part, dtype=np.int64)
            a, r = gae(f["value"][part], result[seat], 1.0, lam)
            advantages[part] = a
            returns[part] = r
            trained[part] = True

    def close(self, gamma, lam, match_lam=None):
        """End the window: advantages for all it can answer. Each open trajectory's last
        row is held for the next window, and all of an open match's."""
        n = self.size
        f = self.fields
        game_rows = f["kind"][:n] == 0
        order = np.lexsort((np.arange(n), f["seat"][:n], f["episode"][:n], f["game"][:n]))
        order = order[game_rows[order]]
        advantages = np.zeros(n, dtype=np.float32)
        returns = np.zeros(n, dtype=np.float32)
        trained = np.zeros(n, dtype=bool)
        tails = []
        keys = np.stack([f["game"][:n][order], f["episode"][:n][order], f["seat"][:n][order]], 1)
        cuts = np.nonzero((keys[1:] != keys[:-1]).any(1))[0] + 1 if len(order) > 1 else np.array([], dtype=np.int64)
        values = f["value"]
        called = calls = 0
        for rows in np.split(order, cuts) if len(order) else []:
            first = rows[0]
            result = self.ended.get((int(f["game"][first]), int(f["episode"][first])))
            if result is DROPPED:
                continue
            terminal = None if result is None else result[int(f["seat"][first])]
            if result is not None and result[0] != result[1]:
                called += int(((values[rows] > 0.5) == (terminal > 0.5)).sum())
                calls += len(rows)
            a, r = gae(values[rows], terminal, gamma, lam)
            if terminal is None:
                tails.append(rows[-1])
                rows = rows[:-1]
            advantages[rows] = a
            returns[rows] = r
            trained[rows] = True
        if not game_rows.all():
            self._close_matches(np.nonzero(~game_rows)[0], lam if match_lam is None else match_lam, advantages, returns, trained, tails)
        self.held = self._select(np.sort(np.array(tails, dtype=np.int64)))
        index = np.nonzero(trained)[0]
        return Window(index, advantages[index], returns[index], called / calls if calls else float("nan"))

    def _select(self, index):
        return {
            "fields": {name: self.fields[name][index].copy() for name in FIELDS},
            "obs": self.obs.select(index),
            "hidden": self.hidden.select(index),
            "deck": self.deck.select(index),
        }

    def next_window(self, held=None):
        """Empty the stores, keeping the rows held over: this rollout's own, or `held`, those another
        closed (the trainer's second buffer, `ppo.overlap`)."""
        self.obs.reset()
        self.hidden.reset()
        self.deck.reset()
        self.size = 0
        self.ended = {}
        self.match_ended = {}
        self.names = None
        self.played_by = None
        for waiting in self.waiting + self.bf_waiting:
            waiting[0].clear()
            waiting[1].clear()
        held = self.held if held is None else held
        if held is not None:
            self.load_held(held)

    def load_held(self, held):
        """Start a window from rows held over (`held` is also what a checkpoint saves)."""
        count = len(held["fields"]["game"])
        self._grow(count)
        for name in FIELDS:
            self.fields[name][:count] = held["fields"][name]
        self.fields["carried"][:count] = True
        self.obs.extend(held["obs"])
        self.hidden.extend(*held["hidden"])
        self.deck.extend(*held["deck"])
        self.size = count
        for i in range(count):
            kind = int(self.fields["kind"][i])
            if kind == 0 and self.fields["opp_verb"][i] < 0:
                self.waiting[int(self.fields["game"][i])][int(self.fields["seat"][i])].append(i)
            elif kind == BATTLEFIELD and self.fields["opp_bf"][i] < 0:
                self.bf_waiting[int(self.fields["game"][i])][int(self.fields["seat"][i])].append(i)
        self.held = None

    @property
    def nbytes_used(self):
        return self.obs.nbytes_used + self.hidden.nbytes_used + self.deck.nbytes_used + sum(a[: self.size].nbytes for a in self.fields.values())

    @property
    def nbytes_allocated(self):
        return self.obs.nbytes_allocated + self.hidden.nbytes_allocated + self.deck.nbytes_allocated + sum(a.nbytes for a in self.fields.values())
