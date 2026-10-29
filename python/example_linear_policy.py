"""A minimal learning loop over the bridge, standard library only.

A linear policy scores each legal move's feature row, samples a move from a
softmax, and is updated with REINFORCE after every game against the built-in
greedy agent. It is deliberately tiny — the point is the plumbing. Swap the
linear scorer for a PyTorch network (and REINFORCE for PPO) to go further.

    python python/example_linear_policy.py --episodes 50
"""

from __future__ import annotations

import argparse
import math
import random

from riftbound_env import RiftboundEnv

DECKS = ["vex", "rengar", "leblanc", "akali", "diana"]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--episodes", type=int, default=30)
    ap.add_argument("--lr", type=float, default=0.05)
    ap.add_argument("--opponent", default="greedy")
    args = ap.parse_args()

    with RiftboundEnv() as env:
        dim = len(env.info["features"]) + len(env.info["moveKinds"])
        w = [0.0] * dim
        wins = 0
        for ep in range(1, args.episodes + 1):
            obs = env.reset(decks=random.sample(DECKS, 2), seat=ep % 2, opponent=args.opponent, seed=ep)
            trajectory = []
            while not obs["done"]:
                rows = [m["features"] for m in obs["moves"]]
                scores = [sum(a * b for a, b in zip(w, row)) for row in rows]
                mx = max(scores)
                probs = [math.exp(s - mx) for s in scores]
                total = sum(probs)
                probs = [p / total for p in probs]
                i = random.choices(range(len(rows)), weights=probs)[0]
                trajectory.append((rows, probs, i))
                obs = env.step(i)
            reward = obs["reward"]
            wins += reward > 0
            # REINFORCE: grad log pi(i) = x_i - E_pi[x]
            for rows, probs, i in trajectory:
                expected = [sum(p * row[k] for p, row in zip(probs, rows)) for k in range(dim)]
                for k in range(dim):
                    w[k] += args.lr * reward * (rows[i][k] - expected[k]) / max(1, len(trajectory))
            print(f"episode {ep}: {'win ' if reward > 0 else 'loss'}  running win rate {wins / ep:.2f}  ({len(trajectory)} decisions)")


if __name__ == "__main__":
    main()
