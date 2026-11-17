"""Pilot check (plan C3): is a deck weak, or does the network play it badly?

    cd python
    python -m rift.pilot_check --deck ../decks/tournament/runes-rift-open-26-2nd-prodigal-explorer.json \\
        --base ../runs/cloud-results-4/network.pt --tuned ../runs/pilot-check/ezreal.pt \\
        --field "$(cat ../decks/postban-2026-11-23/decks.txt)" --units 200 --out ../runs/pilot-check/ezreal.json

Why. The deck finder, the builder and the metagame all call a deck good when the network wins with it. Real events
disagree with the network on some decks (Runes & Rift Open 26: Rengar 1st and Ezreal 2nd; with run 4 piloting, 49% and
21% against that event's own top 8), and reading the cards found little wrong for Rengar (plan/STATUS.md). The
objective test: train the network a short while with one deck dealt to it in half its games (`rift.train` with
`builder.found=<the deck>` and `env.deck_sampling.builder=0.5`, from the base network), then play the deck against
the field on the same deals twice, the base network on both seats, and the tuned network piloting the deck against
the base network piloting the field. If the deck's rate jumps, the base network was underplaying it, and its place
in every matrix so far is too low. A deck the network already plays well (a control) should not move.

Each unit is one field deck (in turn) and one seed, both seat orders, best of three by default; the two arms share
units, so the difference is paired. `--out` gets both rates, the paired difference and its standard error, and the
rate against each field deck.
"""
import argparse
import json
import math
import os
import time

import numpy as np

from . import meta


def play_two(rb, pilots, jobs, slots, threads, rng, done, max_steps=4000):
    """As `meta.play`, with a pilot for each side: `jobs` are (seed, a's text, b's text, best of three, a's pilot,
    b's pilot), the pilots being indexes into `pilots`."""
    env = rb.MatchEnv(min(slots, len(jobs)), seed=1, decks=[jobs[0][1]], bo3_share=0.0, threads=threads, max_steps=max_steps, after=pilots[0].after, side_steps=True)
    at, games = {}, {}
    upcoming = iter(range(len(jobs)))

    def fill(slot):
        job = next(upcoming, None)
        if job is not None:
            seed, a, b, bo3, _, _ = jobs[job]
            env.start(slot, seed, a, b, bo3)
            at[slot] = job

    for slot in range(min(slots, len(jobs))):
        fill(slot)
    while at:
        active = np.array(sorted(at), dtype=np.int64)
        counts = np.array(env.move_counts())[active]
        picks = np.zeros(len(active), dtype=np.int64)
        asked = counts > 1
        if asked.any():
            obs = env.observe() if any(p.needs_obs for p in pilots) else None
            who = np.array([jobs[at[s]][4 if env.actor(s) == "a" else 5] for s in active.tolist()])
            for k, pilot in enumerate(pilots):
                mine = asked & (who == k)
                if mine.any():
                    picks[mine] = pilot.act(env, obs, active[mine], rng)
        for row in env.step(dict(zip(active.tolist(), picks.tolist()))):
            slot = row["slot"]
            if slot not in at:
                continue
            if row["type"] == "game":
                games.setdefault(slot, []).append(row)
                continue
            done(at.pop(slot), meta.outcome(row, games.pop(slot, [])))
            fill(slot)


def measure(rb, deck_text, field, base, tuned, units, bo3, seed, slots, threads, say=print):
    """The deck against `field` (dicts with id and text) on `units` units, the base network on both seats and the
    tuned one on the deck's: per-unit scores (units x 2 arms), and which field deck each unit met."""
    pilots = [base, tuned]
    if base.after != tuned.after:
        raise SystemExit("the two networks read different inputs (after-state)")
    jobs, tags = [], []
    for u in range(units):
        f = field[u % len(field)]
        for arm in (0, 1):
            jobs.append((seed + u, deck_text, f["text"], bo3, arm, 0)); tags.append((u, arm, "a"))
            jobs.append((seed + u, f["text"], deck_text, bo3, 0, arm)); tags.append((u, arm, "b"))
    scores = np.zeros((units, 2))
    started = time.time()

    def done(i, r):
        u, arm, side = tags[i]
        w = r["winner"]
        scores[u, arm] += 0.25 if w is None else 0.5 * float(w == side)

    play_two(rb, pilots, jobs, slots, threads, np.random.default_rng(seed), done)
    say(f"  played {len(jobs)} {'matches' if bo3 else 'games'} in {time.time() - started:.0f} s")
    return scores, [field[u % len(field)]["id"] for u in range(units)]


def summarize(scores, met):
    n = len(scores)
    diff = scores[:, 1] - scores[:, 0]
    out = dict(units=n, base=float(scores[:, 0].mean()), tuned=float(scores[:, 1].mean()), diff=float(diff.mean()),
               se=float(diff.std(ddof=1) / math.sqrt(n)) if n > 1 else float("nan"), versus={})
    for name in dict.fromkeys(met):
        rows = [i for i, m in enumerate(met) if m == name]
        out["versus"][name] = dict(base=float(scores[rows, 0].mean()), tuned=float(scores[rows, 1].mean()), units=len(rows))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--deck", required=True, help="a deck file, or anything rift.meta matrix's --decks names")
    ap.add_argument("--base", required=True, help="the network the deck's place was measured with")
    ap.add_argument("--tuned", required=True, help="the network trained a while with the deck dealt to it")
    ap.add_argument("--field", default="tournament", help="as rift.meta matrix's --decks")
    ap.add_argument("--units", type=int, default=200)
    ap.add_argument("--format", choices=("match", "game"), default="match")
    ap.add_argument("--seed", type=int, default=31_000_000)
    ap.add_argument("--slots", type=int, default=256)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--out", default=None)
    ap.add_argument("--dll", default=None)
    args = ap.parse_args(argv)
    from .env import load_rb_py

    rb = load_rb_py(args.dll)
    deck = meta.field_decks(args.deck, rb)[0]
    field = [d for d in meta.field_decks(args.field, rb) if d["text"] != deck["text"]]
    base = meta.make_pilot(args.base, rb, True, args.device, args.threads)
    tuned = meta.make_pilot(args.tuned, rb, True, args.device, args.threads)
    print(f"{deck['name']} ({deck['id']}) against {len(field)} decks, {args.units} units", flush=True)
    scores, met = measure(rb, deck["text"], field, base, tuned, args.units, args.format == "match", args.seed, args.slots, args.threads, lambda t: print(t, flush=True))
    out = dict(summarize(scores, met), deck=deck["id"], name=deck["name"], base_pilot=args.base, tuned_pilot=args.tuned, format=args.format)
    print(f"{deck['name']}: base {100 * out['base']:.1f}%, tuned {100 * out['tuned']:.1f}%, difference {100 * out['diff']:+.1f} ({100 * out['se']:.1f})", flush=True)
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf8") as f:
            json.dump(out, f, indent=1)
    return out


if __name__ == "__main__":
    main()
