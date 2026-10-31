"""The check plan B4 asks for: `python -m rift.bc_eval --checkpoint <file>`.

The network alone against a Rust bot, on paired seeds: `arenaPlan`'s schedule (`sim/gate.ts`,
`rb-sim-arena`), so every directed matchup of a deck set, `--deals` deals each, and each deal
played twice on one seed with the network in each seat. The network takes its favourite move
(`--sample` draws from its policy instead). Run from the repository root.

A win rate's Wilson interval treats games as independent. The paired one takes a deal's two
games as one unit, so it does not, and it is the one to read: both are printed.
"""
import argparse
import json
import math
import os
import time

import numpy as np
import torch

from .bc_checkpoint import load_network
from .env import load_rb_py

BENCHMARK = "policy@value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json"
PROPER = ["yi", "vex", "kennen", "irelia"]


def wilson(wins, n, z=1.96):
    if n == 0:
        return (0.0, 1.0)
    p = wins / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - m) / d, (c + m) / d)


def deck_set(name):
    """(label, deck text) per deck."""
    if name == "proper":
        return [(alias, alias) for alias in PROPER]
    if name == "exam":
        with open("decks/pool/manifest.json", encoding="utf8") as f:
            return [(entry["id"], json.dumps(entry["deck"])) for entry in json.load(f)["exam"]]
    raise SystemExit(f"no deck set {name}: proper or exam")


def schedule(decks, deals, first_seed):
    """`arenaPlan`: rows of (seed, deck in seat 1, deck in seat 2, network's seat, network's
    deck index, opponent's deck index)."""
    plan = []
    seed = first_seed
    for _ in range(deals):
        for a in range(len(decks)):
            for b in range(len(decks)):
                plan.append((seed, decks[a][1], decks[b][1], 0, a, b))
                plan.append((seed, decks[b][1], decks[a][1], 1, a, b))
                seed += 1
    return plan


def play(env, net, device, chunk, sample, amp):
    """To the end of the list: {plan index: finished dict}."""
    results = {row["plan"]: row for row in env.start()}
    decisions = 0
    while not env.done:
        obs = env.observe()
        games = np.nonzero(obs["awaiting"])[0]
        while True:
            try:
                with torch.no_grad():
                    policy, _ = net.act_arrays(obs, games, chunk=chunk, device=device, amp=amp)
                break
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                if chunk > 16:
                    chunk //= 2
                    print(f"out of memory: chunks of {chunk}", flush=True)
                else:
                    print("out of memory: the GPU is full, waiting 60s", flush=True)
                    time.sleep(60)
        policy = policy.float()
        if sample:
            picks = torch.distributions.Categorical(logits=policy).sample()
        else:
            picks = policy.argmax(1)
        decisions += len(games)
        for row in env.step(dict(zip(games.tolist(), picks.tolist()))):
            results[row["plan"]] = row
    return results, decisions


def elo(rate):
    """Elo difference a win rate means, with the rate kept off 0 and 1."""
    rate = min(max(rate, 1e-3), 1 - 1e-3)
    return 400 * math.log10(rate / (1 - rate))


def report(name, decks, plan, results):
    """Print a set's table and return what goes in the file."""
    wins = sum(1 for i in results if results[i]["python_won"])
    decided = sum(1 for i in results if results[i]["python_won"] is not None)
    no_winner = len(results) - decided
    errors = sum(1 for i in results if results[i]["reason"] == "error")
    score = lambda i: 0.5 if results[i]["python_won"] is None else float(results[i]["python_won"])
    pairs = {}
    table = {}
    seats = [[0, 0], [0, 0]]
    for i, row in enumerate(plan):
        pairs.setdefault((row[0], row[4], row[5]), []).append(score(i))
        cell = table.setdefault((row[4], row[5]), [0, 0])
        cell[1] += 1
        cell[0] += score(i)
        seats[row[3]][1] += 1
        seats[row[3]][0] += score(i)
    means = np.array([np.mean(v) for v in pairs.values()])
    mean = float(means.mean())
    half = 1.96 * float(means.std(ddof=1)) / math.sqrt(len(means)) if len(means) > 1 else 1.0
    lo, hi = wilson(wins, decided)
    print(f"\n{name}: {len(plan)} games, {len(pairs)} paired deals")
    print(f"{'matchup (network vs bot)':<58} {'score':>9} {'rate':>7} {'95% Wilson':>18}")
    rows = {}
    for (a, b), (w, n) in sorted(table.items()):
        cell_lo, cell_hi = wilson(w, n)
        label = f"{decks[a][0]} vs {decks[b][0]}"
        rows[label] = dict(score=w, games=n, rate=w / n, wilson=[cell_lo, cell_hi])
        print(f"{label:<58} {w:>4.1f}/{n:<4} {100 * w / n:>6.1f}% {100 * cell_lo:>7.1f}% to {100 * cell_hi:>5.1f}%")
    print(f"{'all, games':<58} {wins:>4}/{decided:<4} {100 * wins / max(decided, 1):>6.1f}% {100 * lo:>7.1f}% to {100 * hi:>5.1f}%")
    print(f"{'all, paired deals (a deal is one unit)':<58} {'':>9} {100 * mean:>6.1f}% {100 * (mean - half):>7.1f}% to {100 * (mean + half):>5.1f}%")
    print(f"about {elo(mean):+.0f} Elo ({elo(mean - half):+.0f} to {elo(mean + half):+.0f}); network in seat 1: {seats[0][0]}/{seats[0][1]}, in seat 2: {seats[1][0]}/{seats[1][1]}; no winner {no_winner}, errors {errors}", flush=True)
    return dict(games=len(plan), decided=decided, wins=wins, no_winner=no_winner, errors=errors, rate=wins / max(decided, 1), wilson=[lo, hi], paired_rate=mean, paired_ci=[mean - half, mean + half], elo=elo(mean), seat1=seats[0], seat2=seats[1], matchups=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--dll", default=None)
    parser.add_argument("--spec", default=BENCHMARK, help="the Rust seat")
    parser.add_argument("--sets", default="proper,exam")
    parser.add_argument("--deals", type=int, default=25)
    parser.add_argument("--seed", type=int, default=31000)
    parser.add_argument("--slots", type=int, default=128)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--chunk", type=int, default=256)
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--sample", action="store_true", help="draw from the policy instead of taking its favourite move")
    parser.add_argument("--out", default=None)
    args = parser.parse_args()
    rb_py = load_rb_py(args.dll)
    device = args.device if torch.cuda.is_available() or args.device == "cpu" else "cpu"
    net, state = load_network(args.checkpoint, rb_py, device)
    net.eval()
    amp = device == "cuda"
    torch.manual_seed(args.seed)
    out = dict(checkpoint=args.checkpoint, spec=args.spec, deals=args.deals, seed=args.seed, step=state.get("step"), sample=args.sample)
    print(f"network: {args.checkpoint}, step {state.get('step')}\nbot: {args.spec}")
    for name in args.sets.split(","):
        decks = deck_set(name)
        plan = schedule(decks, args.deals, args.seed)
        env = rb_py.DuelEnv(args.slots, [row[:4] for row in plan], args.spec, threads=args.threads)
        began = time.perf_counter()
        results, decisions = play(env, net, device, args.chunk, args.sample, amp)
        seconds = time.perf_counter() - began
        out[name] = report(name, decks, plan, results)
        out[name]["seconds"] = seconds
        print(f"{len(plan) / seconds:.2f} games/s, {decisions / seconds:.0f} network decisions/s, {seconds:.0f}s")
        if args.out:
            os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
            with open(args.out, "w", encoding="utf8") as f:
                json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
