"""Battlefield picks and turn order, measured (plan B8):

    python -m rift.bftable --a ../runs/ppo/x/latest.pt --decks proper --games 16 --json ../runs/match/bftable.json
    python -m rift.bftable --pilot greedy --decks yi --games 200 --cell grove-of-the-god-willow,grove-of-the-god-willow

For each pairing of decks: every pair of battlefields, each side going first, a game each on
the same seeds, with one pilot in both seats. So a table says what a setup is worth to that
pilot. Each cell is `--games` games, so about 25 points either way at 16: this is for finding the
big differences, not the small ones. From the tables it works out

- **the choice of who goes first**: which is better in each cell;
- **the battlefield game**: picks are simultaneous (R488.5), so regret matching solves the 3 by 3
  of each cell's value, with the chooser picked at random as in game 1 (407.2);
- **regret**: with a checkpoint, what the network actually picks at those decisions, against the
  best response and against choosing at random. The plan's measure. It has the table's noise in
  it: a regret under about a cell's interval says the network is not shown to be wrong.

`--cell a,b` plays that one pair of battlefields alone, for a closer look. Run from `python/`.
"""
import argparse
import json
import os

import numpy as np
import torch

from .env import load_rb_py, resolve_decks
from .evaluate import Z, network_from_checkpoint, wilson
from .league import NetworkOpponent, context, make_fixed

#: `kind` in `MatchEnv.observe`.
BATTLEFIELD, ORDER = 2, 3
REPOSITORY = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def deck_texts(names, rb):
    """`--decks` as {name: deck JSON}: `proper`, `exam`, `heldout`, `pool`, or aliases and
    manifest ids, comma-separated."""
    with open(os.path.join(REPOSITORY, "decks", "pool", "manifest.json"), encoding="utf8") as f:
        manifest = json.load(f)
    splits = dict(exam="exam", heldout="heldout", pool="train")
    out = {}
    for name in names.split(","):
        if name == "proper":
            out.update({alias: rb.proper_deck(alias)[0] for alias in rb.proper_deck()})
        elif name in splits:
            out.update({row["id"]: json.dumps(row["deck"]) for row in manifest[splits[name]]})
        elif name in rb.proper_deck():
            out[name] = rb.proper_deck(name)[0]
        else:
            found = [row for split in manifest.values() if isinstance(split, list) for row in split if isinstance(row, dict) and row.get("id") == name]
            if not found:
                raise SystemExit(f"no deck {name}")
            out[name] = json.dumps(found[0]["deck"])
    return out


def play_setups(rb, pilot, jobs, slots, threads, device, amp, chunk, rng, after=False, max_steps=4000):
    """Single games from chosen setups, the pilot deciding the rest. A job is a dict with `seed`,
    `a`, `b` (deck text), and optionally `bf` (each side's battlefield id) and `first` (`a` or
    `b`). Returns each job's game record, or None if it ended with no winner."""
    env = rb.MatchEnv(slots, seed=1, decks=["yi"], bo3_share=0.0, threads=threads, max_steps=max_steps, after=after, side_steps=True)
    results = [None] * len(jobs)
    at = {}
    upcoming = iter(range(len(jobs)))

    def fill(slot):
        job = next(upcoming, None)
        if job is not None:
            env.start(slot, jobs[job]["seed"], jobs[job]["a"], jobs[job]["b"], False)
            at[slot] = job

    for slot in range(slots):
        fill(slot)
    kept = {}
    while at:
        obs = env.observe()
        active = np.array(sorted(at), dtype=np.int64)
        kinds = obs["kind"][active]
        counts = np.array(env.move_counts())[active]
        picks = np.zeros(len(active), dtype=np.int64)
        asked = counts > 1
        for i in np.nonzero(kinds != 0)[0].tolist():
            slot = int(active[i])
            job = jobs[at[slot]]
            side = int(obs["actor"][slot])
            if kinds[i] == BATTLEFIELD and job.get("bf"):
                ids = [m["card"] for m in env.moves(slot, labels=False)]
                picks[i] = ids.index(job["bf"][side])
                asked[i] = False
            elif kinds[i] == ORDER and job.get("first"):
                picks[i] = 0 if "ab"[side] == job["first"] else 1
                asked[i] = False
        if asked.any():
            picks[asked] = pilot.act(context(env, obs, rng, device, amp, chunk), active[asked])
        for row in env.step(dict(zip(active.tolist(), picks.tolist()))):
            slot = row["slot"]
            if slot not in at:
                continue
            if row["type"] == "game":
                kept[slot] = row.get("record")
            else:
                results[at.pop(slot)] = kept.pop(slot, None)
                fill(slot)
    return results


def regret_matching(payoff, iterations=4000):
    """Row and column mixes of a zero-sum table of the row's win rates, and their value."""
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


def network_choices(rb, net, a_text, b_text, seed, threads, device, amp, chunk, after):
    """What the network picks in game 1 of a single game between these lists: each side's
    battlefield probabilities, and for each pair of battlefields each side's chance of going first."""
    env = rb.MatchEnv(1, seed=1, decks=["yi"], bo3_share=0.0, threads=threads, after=after, side_steps=True)

    def probabilities():
        obs = env.observe()
        with torch.inference_mode():
            policy, _ = net.act_arrays(obs, np.array([0]), chunk=chunk, device=device, amp=amp)
        return torch.softmax(policy.float(), 1)[0].cpu().numpy()

    env.start(0, seed, a_text, b_text, False)
    bf_a = probabilities()
    ids_a = [m["card"] for m in env.moves(0, labels=False)]
    env.step({0: 0})
    bf_b = probabilities()
    ids_b = [m["card"] for m in env.moves(0, labels=False)]
    first = np.zeros((2, len(ids_a), len(ids_b)))
    for i in range(len(ids_a)):
        for j in range(len(ids_b)):
            for chooser in (0, 1):
                # The seed decides who chooses in game 1: try seeds until this one does.
                for attempt in range(64):
                    env.start(0, seed + attempt, a_text, b_text, False)
                    env.step({0: i})
                    env.step({0: j})
                    if env.actor(0) == "ab"[chooser]:
                        first[chooser, i, j] = probabilities()[0]
                        break
    return dict(a=bf_a[: len(ids_a)], b=bf_b[: len(ids_b)], first=first)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--a", default=None, help="a checkpoint, the pilot unless --pilot says otherwise")
    ap.add_argument("--pilot", default=None, help="a fixed agent instead: greedy, benchmark, a make_agent spec")
    ap.add_argument("--dll", default=None)
    ap.add_argument("--decks", default="proper", help="proper, exam, heldout, pool, or aliases and manifest ids")
    ap.add_argument("--games", type=int, default=16, help="games per cell and order")
    ap.add_argument("--cell", default=None, help="one pair of battlefields alone: a,b")
    ap.add_argument("--no-mirrors", action="store_true")
    ap.add_argument("--slots", type=int, default=64)
    ap.add_argument("--seed", type=int, default=515151)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--chunk", type=int, default=256)
    ap.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    ap.add_argument("--json", default=None)
    args = ap.parse_args()
    rb = load_rb_py(args.dll)
    amp = args.device == "cuda"
    net = None
    after = False
    if args.a:
        net, _ = network_from_checkpoint(args.a, rb, args.device)
        after = net.cfg.after_state
    if args.pilot:
        pilot = make_fixed(args.pilot)
    elif net is not None:
        pilot = NetworkOpponent(net, "net", True)
    else:
        raise SystemExit("--a or --pilot")
    names = dict(zip(rb.card_table()["ids"], rb.card_table()["names"]))
    decks = deck_texts(args.decks, rb)
    keys = list(decks)
    rng = np.random.default_rng([args.seed, 3])
    pairs = [(a, b) for i, a in enumerate(keys) for b in keys[i:] if not (args.no_mirrors and a == b)]
    out = []
    regrets = []
    for a, b in pairs:
        bf_a, bf_b = json.loads(decks[a])["battlefields"], json.loads(decks[b])["battlefields"]
        cell = args.cell.split(",") if args.cell else None
        jobs = []
        for i, x in enumerate(bf_a):
            for j, y in enumerate(bf_b):
                if cell and (x, y) != tuple(cell):
                    continue
                for first in "ab":
                    for n in range(args.games):
                        jobs.append(dict(seed=args.seed + n, a=decks[a], b=decks[b], bf=[x, y], first=first, cell=(i, j)))
        if not jobs:
            continue
        results = play_setups(rb, pilot, jobs, args.slots, args.threads, args.device, amp, args.chunk, rng, after)
        wins = np.zeros((len(bf_a), len(bf_b), 2))
        games = np.zeros((len(bf_a), len(bf_b), 2))
        for job, record in zip(jobs, results):
            if record is not None:
                i, j = job["cell"]
                k = 0 if job["first"] == "a" else 1
                games[i, j, k] += 1
                wins[i, j, k] += record["winner"] == "a"
        rate = np.divide(wins, games, out=np.full_like(wins, 0.5), where=games > 0)
        # What a cell is worth to a with the chooser picked at random (407.2): each chooser takes
        # the better order for them, a the higher rate and b the lower, and half of each is the mean.
        value = rate.mean(2)
        x, y, v = regret_matching(value)
        row = dict(a=a, b=b, battlefields=[bf_a, bf_b], games=args.games, a_first=rate[:, :, 0].round(3).tolist(), a_second=rate[:, :, 1].round(3).tolist(), value=value.round(3).tolist(), mix_a=x.round(3).tolist(), mix_b=y.round(3).tolist(), game_value=round(v, 3))
        print(f"\n{a} vs {b}: a's win rate, going first / second, {args.games} games a cell; value {v:.3f}, mixes {x.round(2).tolist()} and {y.round(2).tolist()}")
        print(" " * 28 + "".join(f"{names.get(q, q)[:18]:>20}" for q in bf_b))
        for i, p in enumerate(bf_a):
            cells = "".join(f"{rate[i, j, 0]:>10.2f}/{rate[i, j, 1]:<9.2f}" if games[i, j].sum() else f"{'':>20}" for j in range(len(bf_b)))
            print(f"{names.get(p, p)[:26]:<28}{cells}")
        first_wins = wins[:, :, 0].sum() + (games[:, :, 1] - wins[:, :, 1]).sum()
        total = games.sum()
        low, high = wilson(first_wins, total)
        row["first_player"] = dict(rate=first_wins / max(total, 1), low=low, high=high, games=int(total))
        print(f"the first player won {first_wins:.0f} of {total:.0f}: {first_wins / max(total, 1):.3f} ({low:.3f}, {high:.3f})")
        if net is not None and cell is None:
            chosen = network_choices(rb, net, decks[a], decks[b], args.seed, args.threads, args.device, amp, args.chunk, after)
            mine, theirs = chosen["a"], chosen["b"]
            uniform_a = np.full(len(bf_a), 1 / len(bf_a))
            regret_a = float((value @ theirs).max() - mine @ value @ theirs)
            regret_b = float(mine @ value @ theirs - (mine @ value).min())
            random_a = float((value @ theirs).max() - uniform_a @ value @ theirs)
            order_net = order_random = 0.0
            for chooser, sign in ((0, 1.0), (1, -1.0)):
                best = np.maximum(sign * rate[:, :, 0], sign * rate[:, :, 1])
                picked = chosen["first"][chooser]
                if chooser == 0:
                    got = picked * rate[:, :, 0] + (1 - picked) * rate[:, :, 1]
                else:
                    got = picked * rate[:, :, 1] + (1 - picked) * rate[:, :, 0]
                order_net += float((best - sign * got).mean()) / 2
                order_random += float((best - sign * rate.mean(2)).mean()) / 2
            row["network"] = dict(mix_a=mine.round(3).tolist(), mix_b=theirs.round(3).tolist(), first_by_a=chosen["first"][0].round(3).tolist(), first_by_b=chosen["first"][1].round(3).tolist(), battlefield_regret=[round(regret_a, 3), round(regret_b, 3)], battlefield_regret_of_random=round(random_a, 3), order_regret=round(order_net, 3), order_regret_of_random=round(order_random, 3))
            regrets.append((regret_a, random_a, order_net, order_random))
            print(f"the network picks {mine.round(2).tolist()} and {theirs.round(2).tolist()}: battlefield regret {regret_a:.3f} and {regret_b:.3f} (a choosing at random {random_a:.3f}); order regret {order_net:.3f} (at random {order_random:.3f})")
        out.append(row)
        if args.json:
            with open(args.json, "w", encoding="utf-8") as f:
                json.dump(out, f, indent=1)
    if regrets:
        r = np.array(regrets).mean(0)
        half = Z * 0.5 / np.sqrt(args.games)
        print(f"\nmean over {len(regrets)} pairings: battlefield regret {r[0]:.3f} against {r[1]:.3f} at random; order regret {r[2]:.3f} against {r[3]:.3f} at random. A cell's own interval is about {half:.2f}, and the maximum over noisy cells is biased high.")


if __name__ == "__main__":
    main()
