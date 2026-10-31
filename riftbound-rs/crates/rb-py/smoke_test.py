"""Smoke test for the rb_py extension (port/SIM.md).

    python riftbound-rs/crates/rb-py/smoke_test.py <path to rb_py.dll>

Cargo builds a .dll; Python imports a .pyd. This copies it to a temporary folder
under the right name and imports it from there, so nothing is written to the
repository. Checks one fixed game against TypeScript's answer, then runs the
vectorised environment: Python picks, then the random agent on threads, and
prints what each thing costs.
"""
import json
import os
import random
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def load(dll):
    folder = tempfile.mkdtemp(prefix="rb_py_")
    shutil.copy(dll, os.path.join(folder, "rb_py.pyd"))
    sys.path.insert(0, folder)
    import rb_py

    return rb_py


def check_one_game(rb_py):
    """A whole seeded game from Python equals what TypeScript recorded."""
    with open(os.path.join(HERE, "..", "rb-sim", "tests", "fresh-games.jsonl"), encoding="utf8") as f:
        row = json.loads(f.readline())
    # `random:<legend>` in the referee: rng(mix(seed, seat, 7)).
    seed = row["seed"]
    a = rb_py.random_deck_json(rb_py.mix(seed, [0, 7]), row["legends"][0])
    b = rb_py.random_deck_json(rb_py.mix(seed, [1, 7]), row["legends"][1])
    assert rb_py.validate_deck_json(a) == [], "a random deck is legal"
    game = rb_py.play_random(seed, a, b)
    for key in ("winner", "reason", "steps", "turn", "points"):
        assert game[key] == row[key], (key, game[key], row[key])
    print("one game:", game)


def python_picks(rb_py, n=8, decisions=200):
    env = rb_py.VecEnv(n, seed=7, decks=["yi", "vex", "kennen", "irelia"], threads=4)
    assert len(env) == n and env.awaiting() == list(range(n))
    picker = random.Random(1)
    finished = []
    move_seconds = 0.0
    for _ in range(decisions):
        counts = env.move_counts()
        waiting = env.awaiting()
        t = time.perf_counter()
        for g in waiting[:1]:
            moves = env.moves(g)
            assert len(moves) == counts[g] and all("kind" in m and "actions" in m and "label" in m for m in moves)
            json.loads(moves[0]["actions"])
        move_seconds += time.perf_counter() - t
        finished += env.step({g: picker.randrange(counts[g]) for g in waiting})
    assert env.finished_total == len(finished)
    state = env.state_json(0)
    parsed = json.loads(state)
    assert "permanents" in parsed and "players" in parsed
    assert env.actor(0) in ("p1", "p2")
    t = time.perf_counter()
    for _ in range(20):
        env.state_json(0)
    state_ms = (time.perf_counter() - t) / 20 * 1000
    print(f"python picks: {n} games, {decisions} steps, {len(finished)} finished")
    print(f"  state_json: {state_ms:.2f} ms, {len(state) / 1024:.0f} KB; moves(): {move_seconds / decisions * 1000:.2f} ms")
    return finished


def random_on_threads(rb_py, n=64, threads=4, seconds=20.0):
    env = rb_py.VecEnv(n, seed=11, decks="random", threads=threads)
    t0 = time.perf_counter()
    decisions = 0
    finished = []
    while time.perf_counter() - t0 < seconds:
        decisions += len(env.awaiting())
        finished += env.step_random()
    took = time.perf_counter() - t0
    errors = [f for f in finished if f["reason"] == "error"]
    unfinished = [f for f in finished if f["reason"] != "winner"]
    print(f"random agent on {threads} threads: {n} games, {decisions / took:.0f} decisions/s, {len(finished) / took:.1f} games/s, {len(finished)} finished, {len(unfinished)} without a winner, {len(errors)} errors")
    assert not errors, errors[:3]
    assert finished, "some game finished"
    assert all(f["steps"] > 0 and f["legends"][0] and f["seed"] >= 0 for f in finished)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    rb_py = load(sys.argv[1])
    check_one_game(rb_py)
    python_picks(rb_py)
    random_on_threads(rb_py)
    print("ok")


if __name__ == "__main__":
    main()
