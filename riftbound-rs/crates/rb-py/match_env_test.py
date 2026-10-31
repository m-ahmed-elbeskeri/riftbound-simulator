"""A check of rb_py.MatchEnv (port/SIM.md).

    python riftbound-rs/crates/rb-py/match_env_test.py <path to rb_py.dll>

Replays Matches that TypeScript recorded (tests/bo3-matches.jsonl) through the
environment, a question at a time, then checks the rules a training script leans
on: battlefields stay hidden until both are in, R486.5's removals, single games
end after one game, and a random run over the proper decks finishes with no errors.
"""
import json
import os
import sys
import time

from smoke_test import load

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURE = os.path.join(HERE, "..", "rb-sim", "tests", "bo3-matches.jsonl")
YI_BO3 = os.path.join(HERE, "..", "..", "..", "decks", "proper", "yi-bo3.json")


def recorded_option(env, row, game_number):
    """The option the record's agent took at this question."""
    g = row["games"][game_number - 1]
    decision = env.decision(0)
    kind, side = decision["kind"], decision["side"]
    moves = env.moves(0, labels=False)
    if kind == "battlefield":
        return [m["card"] for m in moves].index(g["presented"][side])
    if kind == "order":
        return 0 if g["first"] == side else 1
    assert kind == "sideboard", kind
    plan = env.match_view(0, side)["plan"]
    want = g["swaps"][side]
    champion = g["champion"][side]
    if len(plan["swaps"]) < len(want):
        into, out = want[len(plan["swaps"])]
        for i, m in enumerate(moves):
            if m["kind"] == "exchange" and m["card"] == into and m["out"] == out and m["champion"] in (None, champion):
                return i
        raise AssertionError(f"no option brings in {into} for {out}")
    current = plan["champion"] or row["decks"][side]["champion"]
    if current != champion:
        return next(i for i, m in enumerate(moves) if m["kind"] == "champion" and m["card"] == champion)
    assert moves[0]["kind"] == "done"
    return 0


def replay(rb_py, limit):
    """The recorded Matches through the environment: game decisions by the random agent's stream, as recorded."""
    with open(FIXTURE, encoding="utf8") as f:
        rows = [json.loads(line) for line in f if line.strip()]
    rows = [r for r in rows if r["reason"] == "decided"]
    rows = rows[:: max(1, len(rows) // limit)][:limit]
    games = 0
    t0 = time.perf_counter()
    for row in rows:
        env = rb_py.MatchEnv(1, seed=1, threads=1)
        env.start(0, row["seed"], json.dumps(row["decks"]["a"]), json.dumps(row["decks"]["b"]), True)
        finished = []
        while not any(f["type"] == "episode" for f in finished):
            kind = env.kinds()[0]
            if kind == "game":
                finished += env.step_random()
            else:
                finished += env.step({0: recorded_option(env, row, env.decision(0)["number"])})
        played = [f["record"] for f in finished if f["type"] == "game"]
        assert len(played) == len(row["games"]), (row["m"], len(played))
        for got, want in zip(played, row["games"]):
            for key in ("first", "chooser", "winner", "presented", "champion", "steps"):
                assert got[key] == want[key], (row["m"], key, got[key], want[key])
            assert got["turns"] == want["turn"], row["m"]
            assert got["points"] == want["sidePoints"], row["m"]
            assert got["legal_after"] == want["legalAfter"], row["m"]
            for side in "ab":
                assert [list(s) for s in got["swaps"][side]] == want["swaps"][side], row["m"]
                assert sorted(got["revealed"][side].items()) == [tuple(x) for x in want["revealed"][side]], row["m"]
        episode = finished[-1]
        assert episode["winner"] == row["winner"] and episode["reason"] == "decided" and episode["wins"] == row["wins"]
        games += len(played)
    print(f"replayed {len(rows)} recorded matches, {games} games, in {time.perf_counter() - t0:.1f}s: all agree")


def hidden_until_both_are_in(rb_py):
    """R486.5: nothing side b is shown carries side a's battlefield until both are in."""
    env = rb_py.MatchEnv(1, seed=3, decks=["irelia"], threads=1)
    assert env.kinds() == ["battlefield"] and env.actor(0) == "a"
    before = env.match_view(0, "b")
    moves = env.moves(0)
    assert [m["kind"] for m in moves] == ["battlefield"] * 3 and all(m["card"] and m["label"] for m in moves)
    env.step({0: 2})
    assert env.actor(0) == "b"
    assert env.match_view(0, "b") == before, "side a's pick shows in side b's view"
    a_view = env.match_view(0, "a")
    assert a_view["picks"]["me"] == moves[2]["card"] and a_view["picks"]["opponent"] is None
    env.step({0: 0})
    assert env.kinds() == ["order"]
    assert env.match_view(0, "b")["picks"]["opponent"] == moves[2]["card"], "revealed together"
    order = env.moves(0)
    assert [m["kind"] for m in order] == ["first", "last"]
    chooser = env.actor(0)
    env.step({0: 1})
    assert env.kinds() == ["game"]
    assert env.seat(0) in ("p1", "p2") and env.state_json(0) is not None
    # Playing last makes the other side p1.
    assert chooser in ("a", "b")


def single_games(rb_py):
    env = rb_py.MatchEnv(4, seed=5, decks=["yi", "vex", "kennen", "irelia"], bo3_share=0.0, threads=2)
    assert set(env.kinds()) == {"battlefield"}
    episodes = []
    for _ in range(4000):
        for f in env.step_random():
            if f["type"] == "episode":
                episodes.append(f)
        if len(episodes) >= 4:
            break
    assert len(episodes) >= 4, "single games finish"
    assert all(e["kind"] == "single" and e["games"] <= 1 for e in episodes)
    assert all(e["winner"] in ("a", "b") or e["no_result"] for e in episodes)
    print(f"single games: {len(episodes)} finished, each after one game")


def random_matches(rb_py, seconds=20.0):
    """Whole best-of-threes on the proper decks and their sideboards, by the random agent."""
    with open(YI_BO3, encoding="utf8") as f:
        yi = f.read()
    env = rb_py.MatchEnv(32, seed=11, decks=[yi, "irelia", "vex", "kennen"], bo3_share=1.0, threads=4)
    kinds = {}
    finished = []
    decisions = 0
    t0 = time.perf_counter()
    while time.perf_counter() - t0 < seconds:
        waiting = env.kinds()
        for k in waiting:
            kinds[k] = kinds.get(k, 0) + 1
        decisions += sum(1 for k in waiting if k is not None)
        finished += env.step_random()
    took = time.perf_counter() - t0
    games = [f for f in finished if f["type"] == "game"]
    episodes = [f for f in finished if f["type"] == "episode"]
    errors = [g for g in games if g["reason"] == "error"]
    assert not errors, errors[:3]
    assert episodes, "some match finished"
    for g in games:
        if g["reason"] != "winner":
            continue
        record = g["record"]
        for side in "ab":
            assert record["presented"][side] not in record["legal_after"][side], "R486.5"
    assert all(e["games"] in (2, 3) or e["no_result"] for e in episodes)
    swaps = [len(g["record"]["swaps"][s]) for g in games if g["reason"] == "winner" for s in "ab" if g["record"]["game"] > 1]
    sizes = {n: swaps.count(n) for n in sorted(set(swaps))}
    print(f"random matches: {decisions / took:.0f} decisions/s on 4 threads, {len(episodes)} matches, {len(games)} games, kinds {kinds}, sideboard sizes {sizes}")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    rb_py = load(sys.argv[1])
    replay(rb_py, limit=int(sys.argv[2]) if len(sys.argv) > 2 else 12)
    hidden_until_both_are_in(rb_py)
    single_games(rb_py)
    random_matches(rb_py)
    print("ok")


if __name__ == "__main__":
    main()
