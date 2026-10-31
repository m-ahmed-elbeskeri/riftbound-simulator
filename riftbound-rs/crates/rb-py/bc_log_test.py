"""`python riftbound-rs/crates/rb-py/bc_log_test.py <dll> [games]`, from the repository root.

What was logged is what happened:

- a logged game's arrays equal `VecEnv.observe()`'s at the same decision, all of them, past
  the rows in use included, and its legal count and seat;
- the logged picks reproduce the game: same winner, reason, steps, turn and points;
- the same through `rift.bcdata`, as training reads them;
- the same with off-policy moves in the game (`noise`): `pick` reproduces, and `label` is
  the bot's own choice;
- `DuelEnv`: answering one seat with the logged picks while the Rust bot plays the other
  gives the logged game, and the arrays Python sees are the logged ones.
"""
import json
import os
import shutil
import sys
import tempfile

import numpy as np

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(here, "..", "..", "..", "python"))

from rift.bcdata import Decisions, read_header, shards_in  # noqa: E402
from rift.env import load_rb_py  # noqa: E402

POLICY = "policy@value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json"
GUMBEL = "gumbel:sims=2@value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json"


def check_against_vecenv(rb_py, folder, seed, decks, games_wanted):
    """Replay every logged game in `VecEnv` slot by slot. Returns decisions checked."""
    data = Decisions(shards_in(folder))
    by_index = {}
    for g, game in enumerate(data.games):
        by_index[game["index"]] = g
    n_slots = max(by_index) + 1
    assert sorted(by_index) == list(range(n_slots)), "every slot from 0 is logged"
    assert len(by_index) == games_wanted, f"{len(by_index)} games logged, {games_wanted} asked for"
    env = rb_py.VecEnv(n_slots, seed=seed, decks=decks, threads=4)
    game_column = data.column("game_index")
    picks = data.column("pick")
    labels = data.column("label")
    legal = data.column("legal")
    actor = data.column("actor")
    steps = data.column("step")
    starts = {g: int(np.searchsorted(game_column, g)) for g in range(len(data.games))}
    at = {i: starts[by_index[i]] for i in by_index}
    remaining = {i: data.games[by_index[i]]["decisions"] for i in by_index}
    checked = 0
    table_names = data.table_names
    while any(remaining.values()):
        obs = env.observe()
        counts = env.move_counts()
        answers = {}
        live = [i for i, left in remaining.items() if left]
        rebuilt = data.arrays(np.array([at[i] for i in live], dtype=np.int64))
        for row, slot in enumerate(live):
            d = at[slot]
            assert int(obs["awaiting"][slot]) == 1
            assert int(obs["actor"][slot]) == int(actor[d]), f"slot {slot}: seat"
            assert counts[slot] == int(legal[d]), f"slot {slot} decision {d}: legal count"
            assert int(steps[d]) == data.games[by_index[slot]]["decisions"] - remaining[slot], "steps count up"
            for name in table_names + ["ability_effect", "gained_effect"]:
                full = obs[name][slot]
                cut = rebuilt[name][row]
                assert np.array_equal(full[: cut.shape[0]], cut), f"slot {slot} decision {d}: {name} differs"
                assert not np.any(full[cut.shape[0]:]), f"slot {slot} decision {d}: {name} past its rows in use"
                if name in table_names:
                    assert np.array_equal(obs[f"{name}_mask"][slot][: cut.shape[0]], rebuilt[f"{name}_mask"][row]), f"slot {slot}: {name} mask"
                    assert not np.any(obs[f"{name}_mask"][slot][cut.shape[0]:]), f"slot {slot}: {name} mask past its rows"
            answers[slot] = int(picks[d])
            checked += 1
            assert int(picks[d]) < counts[slot] and int(labels[d]) < counts[slot]
        finished = {row["game"]: row for row in env.step(answers)}
        for slot in live:
            at[slot] += 1
            remaining[slot] -= 1
            game = data.games[by_index[slot]]
            if remaining[slot] == 0:
                assert slot in finished, f"slot {slot}: the logged picks end the game, the environment says it goes on"
                row = finished[slot]
                seat = {"p1": 0, "p2": 1}.get(row["winner"])
                assert seat == game["winner"], f"slot {slot}: winner {seat}, logged {game['winner']}"
                assert row["reason"] == game["reason"] and row["steps"] == game["steps"] and row["turn"] == game["turn"] and row["points"] == game["points"], f"slot {slot}: {row} against {game}"
                assert row["seed"] == game["seed"], f"slot {slot}: seed"
            else:
                assert slot not in finished, f"slot {slot}: over early"
    # Values: the seat deciding won, per decision.
    result = data.column("result")
    for d in range(len(data)):
        w = data.games[game_column[d]]["winner"]
        expect = -1 if w is None else int(w == int(actor[d]))
        assert int(result[d]) == expect, f"decision {d}: result {result[d]}, winner {w}, seat {actor[d]}"
    return checked


def check_duel(rb_py, folder, spec):
    """Both seats were `spec`, so one seat's logged picks from Python and the bot in the
    other give the same game. Returns (games, Python's decisions)."""
    data = Decisions(shards_in(folder))
    game_column = data.column("game_index")
    plan = []
    for game in data.games:
        for seat in (0, 1):
            plan.append((game["seed"], game["decks"][0], game["decks"][1], seat))
    asked = 0
    for p, (seed, a, b, seat) in enumerate(plan):
        g = p // 2
        game = data.games[g]
        env = rb_py.DuelEnv(1, [(seed, a, b, seat)], spec, threads=1)
        finished = list(env.start())
        mine = np.nonzero((game_column == g) & (data.column("actor") == seat))[0]
        at = 0
        while not env.done:
            obs = env.observe()
            assert int(obs["awaiting"][0]) == 1
            assert int(obs["actor"][0]) == seat
            d = int(mine[at])
            rebuilt = data.arrays(np.array([d], dtype=np.int64))
            for name in data.table_names + ["ability_effect", "gained_effect"]:
                cut = rebuilt[name][0]
                assert np.array_equal(obs[name][0][: cut.shape[0]], cut), f"plan {p} decision {d}: {name} differs"
            assert env.move_counts()[0] == int(data.column("legal")[d])
            finished += env.step({0: int(data.column("pick")[d])})
            at += 1
            asked += 1
        assert at == len(mine), f"plan {p}: Python answered {at} of the {len(mine)} its seat logged"
        assert len(finished) == 1
        row = finished[0]
        assert row["winner"] == game["winner"] and row["reason"] == game["reason"] and row["steps"] == game["steps"] and row["points"] == game["points"], f"plan {p}: {row} against {game}"
        assert row["python_won"] == (None if game["winner"] is None else game["winner"] == seat)
    return len(plan), asked


def main():
    dll = sys.argv[1]
    games = int(sys.argv[2]) if len(sys.argv) > 2 else 8
    rb_py = load_rb_py(dll)
    root = tempfile.mkdtemp(prefix="bc_log_test_")
    try:
        for name, spec, n, noise in [("random", "random", games, 0.0), ("policy", POLICY, games, 0.0), ("noisy", POLICY, max(2, games // 2), 0.2), ("gumbel", GUMBEL, 1, 0.0)]:
            folder = os.path.join(root, name)
            summary = rb_py.log_games(folder, spec, n, seed=4242, decks="pool", threads=4, shard_games=3, source=name, noise=noise)
            assert summary["dropped"] == 0, summary
            checked = check_against_vecenv(rb_py, folder, 4242, "pool", n)
            print(f"{name}: {n} games, {checked} decisions identical to VecEnv, picks reproduce the games; {summary['raw_bytes'] / 1e6:.1f} MB raw, {summary['disk_bytes'] / 1e6:.1f} MB on disk ({summary['raw_bytes'] // max(summary['decisions'], 1)} bytes a decision raw, {summary['disk_bytes'] // max(summary['decisions'], 1)} packed)")
            if name == "noisy":
                data = Decisions(shards_in(folder))
                differ = int((data.column("pick") != data.column("label")).sum())
                assert differ > 0, "noise changed no move"
                print(f"noisy: {differ} of {len(data)} moves played off the bot's choice")
        played, asked = check_duel(rb_py, os.path.join(root, "policy"), POLICY)
        print(f"DuelEnv: {played} games, each seat in turn answered from the log, {asked} decisions: same games, same arrays")
        # Starting again adds nothing, and goes on from where a shorter run stopped.
        folder = os.path.join(root, "policy")
        before = len(shards_in(folder))
        again = rb_py.log_games(folder, POLICY, games, seed=4242, decks="pool", threads=4, shard_games=3)
        assert again["played"] == 0 and len(shards_in(folder)) == before, again
        more = rb_py.log_games(folder, POLICY, games + 2, seed=4242, decks="pool", threads=4, shard_games=3)
        assert more["played"] == 2, more
        checked = check_against_vecenv(rb_py, folder, 4242, "pool", games + 2)
        print(f"resume: skipped {games}, played 2, then all {checked} decisions identical")
        first = read_header(shards_in(folder)[0])[0]
        assert json.loads(first["decks"][0])["legend"], "a shard names its decks"
        print("ok")
    finally:
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    main()
