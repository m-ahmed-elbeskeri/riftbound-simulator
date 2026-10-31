"""The environment's memory and speed with observations on (plan/PLAN.md B2):

    python -m rift.bench --dll <target dir>/<profile>/rb_py.dll --games 64,512,4096 --threads 8

Run from `python/`. For each size: process memory (private bytes and working set)
before, after the deal, after allocating the arrays, and after playing; then steps
per second from Python, one step being `observe()` then `step_random()`. A step is
one decision in every game, and nothing is learned, so this is the environment
alone. Refuses a size that would not leave `--reserve-gb` of RAM free.
"""
import argparse
import gc
import json
import time

import numpy as np
import psutil

from .env import load_rb_py

MB = 1024 * 1024


def memory():
    info = psutil.Process().memory_info()
    return dict(private_mb=round(info.private / MB), working_set_mb=round(info.rss / MB))


def one_size(rb_py, games, threads, steps, seconds, seed, decks, per_game_guess_mb, reserve_gb, after=False):
    free = psutil.virtual_memory().available / MB
    if free - games * per_game_guess_mb < reserve_gb * 1024:
        return dict(games=games, skipped=f"would leave under {reserve_gb} GB free: {free:.0f} MB free now, {per_game_guess_mb} MB per game assumed")
    gc.collect()
    before = memory()
    t0 = time.perf_counter()
    env = rb_py.VecEnv(games, seed=seed, decks=decks, threads=threads, after=after)
    deal_seconds = time.perf_counter() - t0
    after_deal = memory()
    obs = env.observe()
    arrays_mb = sum(a.nbytes for a in obs.values()) / MB
    after_arrays = memory()
    # A warm-up: the first decisions of a game are cheap and its first states small.
    warm = time.perf_counter()
    while time.perf_counter() - warm < seconds / 3:
        env.observe()
        env.step_random()
    played = 0
    observe_time = 0.0
    step_time = 0.0
    finished = 0
    t0 = time.perf_counter()
    while played < steps and time.perf_counter() - t0 < seconds:
        a = time.perf_counter()
        env.observe()
        b = time.perf_counter()
        finished += len(env.step_random())
        c = time.perf_counter()
        observe_time += b - a
        step_time += c - b
        played += 1
    elapsed = time.perf_counter() - t0
    after_play = memory()
    # How much of each table is in use, in the last observation: what a rollout
    # buffer that keeps only used rows would store.
    schema = rb_py.obs_schema()
    fill = {t: round(float(obs[f"{t}_mask"].sum(1).mean()), 1) for t in schema["tables"]}
    used_bytes = sum(float(obs[f"{t}_mask"].sum(1).mean()) * 2 * len(i["columns"]) for t, i in schema["tables"].items())
    return dict(
        mean_rows_in_use=fill,
        used_kb_per_game=round(used_bytes / 1024, 1),
        games=games,
        threads=threads,
        deal_seconds=round(deal_seconds, 2),
        arrays_mb=round(arrays_mb, 1),
        arrays_per_game_kb=round(arrays_mb * 1024 / games, 1),
        rss_before=before,
        rss_after_deal=after_deal,
        rss_after_arrays=after_arrays,
        rss_after_play=after_play,
        engine_mb_per_1000_games=round((after_play["private_mb"] - before["private_mb"] - arrays_mb) * 1000 / games, 1),
        steps=played,
        steps_per_second=round(played / elapsed, 2),
        decisions_per_second=round(played * games / elapsed, 1),
        games_finished_per_second=round(finished / elapsed, 2),
        ms_per_step_observe=round(1000 * observe_time / played, 2),
        ms_per_step_engine=round(1000 * step_time / played, 2),
        us_per_observation=round(1e6 * observe_time / played / games * threads, 1),
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dll", default=None)
    ap.add_argument("--games", default="64,512,4096")
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--steps", type=int, default=2000)
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--decks", default="pool")
    ap.add_argument("--per-game-mb", type=float, default=0.3)
    ap.add_argument("--reserve-gb", type=float, default=1.0)
    ap.add_argument("--after", action="store_true", help="fill the after-state tables")
    args = ap.parse_args()
    rb_py = load_rb_py(args.dll)
    virtual = psutil.virtual_memory()
    print(f"RAM: {virtual.total / MB:.0f} MB in all, {virtual.available / MB:.0f} MB free at the start")
    for games in (int(g) for g in args.games.split(",")):
        result = one_size(rb_py, games, args.threads, args.steps, args.seconds, args.seed, args.decks, args.per_game_mb, args.reserve_gb, after=args.after)
        print(json.dumps(result, indent=1), flush=True)
        gc.collect()


if __name__ == "__main__":
    main()
