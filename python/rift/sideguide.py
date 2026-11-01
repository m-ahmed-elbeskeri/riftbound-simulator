"""A sideboard guide by simulation (plan B8), for one list against one other:

    python -m rift.sideguide --a ../runs/ppo/x/latest.pt --deck irelia --against yi --games 32 --json ../runs/match/guide.json

Plans are scored by playing them: single games of the sideboarded list against the other, with
the pilot on both seats, on seeds shared by every plan, each seed played from both seats.

1. **The outs.** Games with the list as registered rank its cards by the win rate of games where
   the card showed, against the games where it did not. The plan's "game in hand" rate, read
   from what showed. A card that showed in few games keeps a rank of little weight.
2. **Starting plans.** No change; every sideboard card in for the weakest cards; and each
   sideboard card in for each of the weakest `--outs`.
3. **Search.** From the best plan of each size, add an exchange, keeping the best of each size,
   so the table shows what each one is worth. Screened on `--games` pairs, the best few again on
   four times that.

What it does not do of the plan's: packages as such (all-in is the only whole package tried), moving
between plans other than adding one, changing the champion, or an opponent list sampled from the
decklist head rather than the real one. A plan's rate has the interval it prints, and the best of
many is biased high: read small gains as none. Run from `python/`.
"""
import argparse
import json

import numpy as np
import torch

from .bftable import deck_texts, play_setups
from .env import load_rb_py
from .evaluate import Z, network_from_checkpoint
from .league import NetworkOpponent, make_fixed


def apply_plan(deck, plan):
    """The list with these exchanges made, as a single game plays it: no sideboard left."""
    spec = json.loads(deck)
    main = spec["main"]
    for into, out in plan:
        main[out] = main[out] - 1
        if main[out] == 0:
            del main[out]
        main[into] = main.get(into, 0) + 1
    spec.pop("sideboard", None)
    return json.dumps(spec)


class Scorer:
    def __init__(self, rb, pilot, deck, against, seed, args, amp, after):
        self.rb, self.pilot, self.deck, self.against, self.seed = rb, pilot, deck, against, seed
        self.args, self.amp, self.after = args, amp, after
        self.rng = np.random.default_rng([seed, 5])
        self.known = {}

    def play(self, plan, pairs):
        """(the list's score per seed), both seats, reusing what has been played."""
        key = tuple(plan)
        scores, _ = self.known.get(key, (np.zeros((0,)), None))
        if len(scores) >= pairs:
            return scores[:pairs]
        deck = apply_plan(self.deck, plan)
        start = len(scores)
        jobs = []
        for n in range(start, pairs):
            jobs.append(dict(seed=self.seed + n, a=deck, b=self.against))
            jobs.append(dict(seed=self.seed + n, a=self.against, b=deck))
        results = play_setups(self.rb, self.pilot, jobs, self.args.slots, self.args.threads, self.args.device, self.amp, self.args.chunk, self.rng, self.after)
        got = []
        records = []
        for at in range(0, len(jobs), 2):
            first, second = results[at], results[at + 1]
            score = 0.0
            for record, side in ((first, "a"), (second, "b")):
                score += 0.5 if record is None else float(record["winner"] == side) * 1.0
            got.append(score / 2)
            records.append((first, second))
        scores = np.concatenate([scores, np.array(got)])
        self.known[key] = (scores, records)
        return scores

    def records(self, plan):
        return self.known[tuple(plan)][1]


def rank_outs(scorer, spec, plan_records):
    """Main deck cards by win rate when they showed minus when they did not, weakest first."""
    shown, wins = {}, {}
    total_wins = games = 0
    for first, second in plan_records:
        for record, side in ((first, "a"), (second, "b")):
            if record is None:
                continue
            won = record["winner"] == side
            games += 1
            total_wins += won
            for card in record["revealed"][side]:
                shown[card] = shown.get(card, 0) + 1
                wins[card] = wins.get(card, 0) + won
    rows = []
    for card in spec["main"]:
        if card == spec["champion"]:
            continue
        n = shown.get(card, 0)
        with_card = wins.get(card, 0) / n if n else total_wins / max(games, 1)
        without = (total_wins - wins.get(card, 0)) / max(games - n, 1)
        rows.append((with_card - without, card, n))
    rows.sort()
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--a", default=None, help="a checkpoint: the pilot")
    ap.add_argument("--pilot", default=None, help="a fixed agent instead")
    ap.add_argument("--deck", required=True, help="an alias or manifest id, with a sideboard")
    ap.add_argument("--against", required=True)
    ap.add_argument("--dll", default=None)
    ap.add_argument("--games", type=int, default=32, help="pairs of games to screen a plan on")
    ap.add_argument("--outs", type=int, default=3, help="how many of the weakest cards each card in is tried against")
    ap.add_argument("--keep", type=int, default=3, help="plans of a size looked at again and extended")
    ap.add_argument("--max-k", type=int, default=10)
    ap.add_argument("--slots", type=int, default=64)
    ap.add_argument("--seed", type=int, default=616161)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--chunk", type=int, default=256)
    ap.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    ap.add_argument("--json", default=None)
    args = ap.parse_args()
    rb = load_rb_py(args.dll)
    amp = args.device == "cuda"
    net, after = None, False
    if args.a:
        net, _ = network_from_checkpoint(args.a, rb, args.device)
        after = net.cfg.after_state
    pilot = make_fixed(args.pilot) if args.pilot else NetworkOpponent(net, "net", True)
    names = dict(zip(rb.card_table()["ids"], rb.card_table()["names"]))
    decks = deck_texts(f"{args.deck},{args.against}", rb)
    deck, against = decks[args.deck], decks[args.against]
    spec = json.loads(deck)
    side = spec.get("sideboard") or {}
    if not side:
        raise SystemExit(f"{args.deck} has no sideboard")
    scorer = Scorer(rb, pilot, deck, against, args.seed, args, amp, after)
    say = lambda plan: ", ".join(f"{names.get(i, i)} for {names.get(o, o)}" for i, o in plan) or "no change"

    base = scorer.play((), args.games * 4)
    outs = rank_outs(scorer, spec, scorer.records(()))
    weakest = [card for _, card, _ in outs]
    print(f"no change: {base.mean():.3f} over {len(base)} pairs. Weakest shown: " + ", ".join(f"{names.get(c, c)} ({d:+.2f}, {n})" for d, c, n in outs[:6]))
    candidates = sorted(side)

    def legal(plan):
        if not rb.validate_deck_json(apply_plan(deck, plan)) == []:
            return False
        used = {}
        taken = {}
        for into, out in plan:
            used[into] = used.get(into, 0) + 1
            taken[out] = taken.get(out, 0) + 1
        return all(used[c] <= side[c] for c in used) and all(taken[c] <= spec["main"].get(c, 0) for c in taken)

    def extended(plan):
        for into in candidates:
            for out in weakest[: args.outs + len(plan)]:
                new = plan + ((into, out),)
                if legal(new):
                    yield tuple(sorted(new))

    def interval(scores):
        n = len(scores)
        return Z * float(scores.std(ddof=1)) / np.sqrt(n) if n > 1 else float("nan")

    def best_of(plans):
        plans = list(dict.fromkeys(plans))
        screened = sorted(plans, key=lambda p: -scorer.play(p, args.games).mean())
        return sorted(screened[: args.keep], key=lambda p: -scorer.play(p, args.games * 4).mean())

    table = [dict(k=0, plan=[], name="no change", rate=float(base.mean()), half=interval(base), pairs=len(base), gain=0.0, gain_half=0.0)]
    current = [()]
    for k in range(1, min(args.max_k, sum(side.values())) + 1):
        top = best_of(new for plan in current for new in extended(plan))
        if not top:
            break
        scores = scorer.play(top[0], args.games * 4)
        gain = scores - base[: len(scores)]
        row = dict(k=k, plan=[list(x) for x in top[0]], name=say(top[0]), rate=float(scores.mean()), half=interval(scores), pairs=len(scores), gain=float(gain.mean()), gain_half=interval(gain))
        table.append(row)
        print(f"k={k}: {row['rate']:.3f} +- {row['half']:.3f}, gain {row['gain']:+.3f} +- {row['gain_half']:.3f}: {row['name']}")
        current = top
        if args.json:
            with open(args.json, "w", encoding="utf-8") as f:
                json.dump(dict(deck=args.deck, against=args.against, table=table), f, indent=1)
    # The whole package: everything in, for the weakest.
    whole = []
    for into, copies in side.items():
        whole += [into] * copies
    outs_left = [c for c in weakest for _ in range(spec["main"][c])][: len(whole)]
    plan = tuple(sorted(zip(whole, outs_left)))
    if len(outs_left) == len(whole) and legal(plan):
        scores = scorer.play(plan, args.games * 4)
        gain = scores - base[: len(scores)]
        row = dict(k=len(plan), all_in=True, plan=[list(x) for x in plan], name="all in", rate=float(scores.mean()), half=interval(scores), pairs=len(scores), gain=float(gain.mean()), gain_half=interval(gain))
        table.append(row)
        print(f"all {len(plan)} in, for the weakest: {row['rate']:.3f} +- {row['half']:.3f}, gain {row['gain']:+.3f} +- {row['gain_half']:.3f}")
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(dict(deck=args.deck, against=args.against, table=table), f, indent=1)


if __name__ == "__main__":
    main()
