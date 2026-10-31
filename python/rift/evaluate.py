"""Two checkpoints against each other, or one against random, on paired seeds:

    python -m rift.evaluate --a runs/ppo/x/latest.pt --b runs/ppo/x/u0.pt --deals 200
    python -m rift.evaluate --a runs/ppo/x/latest.pt --b benchmark --decks exam,proper

Run from `python/`. Each deal is played twice with the same seed and decks, the players
swapping seats. A pair's score is the mean of its two games, and the confidence interval
is over pairs, since the two games of a deal are not independent. A game with no winner
counts 0.5 here (the trainer's reward may differ, `config.draw_value`) and is reported.
"""
import argparse
import json
import math
import os

import numpy as np
import torch

from .checkpoint import check_identity, identity, load_file
from .config import from_dict
from .env import load_rb_py, resolve_decks
from .league import NetworkOpponent, context, make_fixed
from .net import NetConfig, RiftNet

#: A 95% interval, normal approximation.
Z = 1.96


def wilson(wins, games):
    """A 95% interval for a rate, sane at 0 and at 1."""
    if games == 0:
        return (0.0, 1.0)
    p = wins / games
    d = 1 + Z * Z / games
    mid = (p + Z * Z / (2 * games)) / d
    half = Z * math.sqrt(p * (1 - p) / games + Z * Z / (4 * games * games)) / d
    return (mid - half, mid + half)


def play_pairs(rb_py, a, b, decks, deals, seed, threads, device, amp, chunk, rng, max_steps=4000, after=False):
    """Every deal twice: `a` in seat 0 and `b` in seat 1, then swapped. Returns the
    dict `summarize` reads: `a`'s score per (deal, side), NaN for an engine error. `after`: the
    environment fills the after-state tables, for a network that reads them."""
    scores = np.full((deals, 2), np.nan)
    reasons = {}
    steps = []
    turns = []
    errors = []
    agent_errors = 0
    for side in (0, 1):
        env = rb_py.VecEnv(deals, seed=seed, decks=decks, threads=threads, max_steps=max_steps, after=after)
        done = np.zeros(deals, dtype=bool)
        while not done.all():
            obs = env.observe()
            active = np.nonzero(obs["awaiting"] & ~done)[0]
            seats = obs["actor"][active].astype(np.int64)
            ctx = context(env, obs, rng, device, amp, chunk)
            picks = np.zeros(len(active), dtype=np.int64)
            # One legal move needs nobody's opinion.
            choice = np.array(env.move_counts())[active] > 1
            is_a = (seats == side) & choice
            is_b = (seats != side) & choice
            if is_a.any():
                picks[is_a] = a.act(ctx, active[is_a])
            if is_b.any():
                picks[is_b] = b.act(ctx, active[is_b])
            for game in env.step(dict(zip(active.tolist(), picks.tolist()))):
                g = game["game"]
                done[g] = True
                reasons[game["reason"]] = reasons.get(game["reason"], 0) + 1
                if game["reason"] == "error":
                    errors.append(game["error"])
                    continue
                winner = game["winner"]
                scores[g, side] = 0.5 if winner is None else float((winner == "p1") == (side == 0))
                steps.append(game["steps"])
                turns.append(game["turn"])
        agent_errors += env.agent_errors
        if env.agent_errors:
            errors.append(env.agent_error_text)
    return dict(scores=scores, reasons=reasons, steps=steps, turns=turns, errors=errors, agent_errors=agent_errors)


def summarize(result):
    """Win rate with a paired confidence interval, and by seat."""
    scores = result["scores"]
    whole = ~np.isnan(scores).any(1)
    pairs = scores[whole].mean(1)
    n = len(pairs)
    mean = float(pairs.mean()) if n else float("nan")
    half = Z * float(pairs.std(ddof=1)) / math.sqrt(n) if n > 1 else float("nan")
    seats = {}
    for side, name in enumerate(["p1", "p2"]):
        column = scores[:, side]
        column = column[~np.isnan(column)]
        low, high = wilson(float(column.sum()), len(column))
        seats[name] = dict(win_rate=float(column.mean()) if len(column) else float("nan"), games=int(len(column)), low=low, high=high)
    return dict(
        win_rate=mean,
        ci_low=mean - half,
        ci_high=mean + half,
        pairs=n,
        pairs_won_both=int((pairs == 1.0).sum()),
        pairs_split=int(((pairs > 0) & (pairs < 1)).sum()),
        pairs_lost_both=int((pairs == 0.0).sum()),
        seats=seats,
        reasons=result["reasons"],
        errors=len(result["errors"]),
        agent_errors=result.get("agent_errors", 0),
        mean_decisions=float(np.mean(result["steps"])) if result["steps"] else float("nan"),
        mean_turns=float(np.mean(result["turns"])) if result["turns"] else float("nan"),
    )


def network_from_checkpoint(path, rb_py, device):
    state = load_file(path)
    schema, table = rb_py.obs_schema(), rb_py.card_table()
    check_identity(state["identity"], identity(schema, table), path)
    cfg = from_dict(state["config"])
    net = RiftNet(schema, table, net_config(cfg))
    net.load_state_dict(state["net"])
    net.to(device).eval()
    return net, state


def net_config(cfg):
    net = NetConfig.preset(cfg.net.preset)
    for key, value in cfg.net.overrides.items():
        if not hasattr(net, key):
            raise ValueError(f"no NetConfig field {key}")
        setattr(net, key, value)
    return net


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--a", required=True, help="a checkpoint")
    ap.add_argument("--b", default="random", help="a checkpoint, or a fixed opponent: random, uniform, greedy, benchmark, a make_agent spec")
    ap.add_argument("--dll", default=None)
    ap.add_argument("--decks", default="exam,proper", help="comma-separated: exam, proper, pool, random")
    ap.add_argument("--deals", type=int, default=128, help="deals per deck set and mode; each is played twice")
    ap.add_argument("--modes", default="greedy,sampled", help="how a checkpoint picks moves")
    ap.add_argument("--seed", type=int, default=424242)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--chunk", type=int, default=256)
    ap.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    ap.add_argument("--no-amp", action="store_true")
    ap.add_argument("--json", default=None, help="also write the results here")
    args = ap.parse_args()

    rb_py = load_rb_py(args.dll)
    amp = args.device == "cuda" and not args.no_amp
    net_a, state_a = network_from_checkpoint(args.a, rb_py, args.device)
    print(f"a: {args.a}, update {state_a.get('update')}")
    net_b = None
    if args.b != "random" and os.path.exists(args.b):
        net_b, state_b = network_from_checkpoint(args.b, rb_py, args.device)
        print(f"b: {args.b}, update {state_b.get('update')}")
    results = []
    after = net_a.cfg.after_state or (net_b is not None and net_b.cfg.after_state)
    for deck_set in args.decks.split(","):
        decks = resolve_decks(deck_set, rb_py)
        for mode in args.modes.split(","):
            greedy = mode == "greedy"
            a = NetworkOpponent(net_a, "a", greedy)
            b = NetworkOpponent(net_b, "b", greedy) if net_b is not None else make_fixed(args.b)
            rng = np.random.default_rng([args.seed, 1])
            result = summarize(play_pairs(rb_py, a, b, decks, args.deals, args.seed, args.threads, args.device, amp, args.chunk, rng, after=after))
            result.update(decks=deck_set, mode=mode)
            results.append(result)
            print(f"{deck_set:7} {mode:8} a wins {result['win_rate']:.3f} ({result['ci_low']:.3f}, {result['ci_high']:.3f}) over {result['pairs']} pairs; as p1 {result['seats']['p1']['win_rate']:.3f}, as p2 {result['seats']['p2']['win_rate']:.3f}; both {result['pairs_won_both']}, split {result['pairs_split']}, neither {result['pairs_lost_both']}; {result['mean_decisions']:.0f} decisions, {result['mean_turns']:.1f} turns; {result['reasons']}")
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(results, f, indent=1)


if __name__ == "__main__":
    main()
