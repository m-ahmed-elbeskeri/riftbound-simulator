"""The deck builder taught by the deck finder (plan C7 and C11): it learns to build the decks the finder measured
well, so that its own decks get better with every finder run, and the finder starts each run from a better builder.

    cd python
    python -m rift.builder_fit --runs ../runs/finder-results-2 --init ../runs/builder/warm/builder.pt --out ../runs/builder/finder/builder.pt

Why. The builder learning inside PPO training (C7b, `builder_train.py`) had about 360 decks a 24-hour run, each scored
on 64 noisy games against the training mix, and never trended up (plan/STATUS.md). The deck finder plays about 5,000
decks a run on paired units against the real field, each deck to 16 to 128 units, and keeps every deck's result. That
is the signal this learns from; it is the loop that made the play network strong (search finds better choices, the
network learns them, the network proposes better starts to search), with decks for moves.

**The data.** Each run's `epoch-<k>/scores.jsonl` (`Finder.write_scores`: every deck the epoch played, its units and
mean score against the field), or, for runs from before that file, `generations.jsonl`'s best deck of each island
each generation, which the finder kept to the last round. Only decks played against the real field (`meta`), with at
least `--min-units`. The decks' cards are read from the run's `state.json`.

**The weights.** Decks are compared only with decks of the same Legend in the same epoch of the same run, the same
field and pilot: within such a group a deck's weight is `exp(score / --tau)`, normalized over the group, so a deck 5
points better is `e` times as likely at `--tau 0.05`, and `--top` keeps only the group's best share. Every Legend gets
the same total, whatever its number of decks. The tournament lists of the pool's train split take `--lists` of the
whole weight (each list evenly): the warm start's own lesson, which keeps the builder near real decks (C7's guard).

**The fit.** Teacher forcing, as the warm start (`builder.train_epochs`'s loss), each step drawing decks by weight
and showing each in a fresh random order, from `--init`. A tenth of the finder's groups are held out: their best
decks' log-likelihood is the number that says whether the builder learned to build what wins, beside the train
lists' (which say how far it moved from real decks). `--out` gets the builder, and `<out>-fit.json` beside it the numbers
and a few samples of each Legend, legal or not by Rust.
"""
import argparse
import glob
import json
import math
import os
import time

import numpy as np
import torch
import torch.nn as nn

from . import builder as B
from .env import load_rb_py


def runs_of(spec):
    return [p for p in spec.split(",") if p]


def finder_rows(run, min_units, say=print):
    """(epoch, legend, deck hash, units, score, text) of every deck a finder run played against its field."""
    with open(os.path.join(run, "state.json"), encoding="utf8") as f:
        decks = json.load(f)["decks"]
    rows = []
    scored = sorted(glob.glob(os.path.join(run, "epoch-*", "scores.jsonl")))
    epochs_with_scores = set()
    for path in scored:
        for line in open(path, encoding="utf8"):
            r = json.loads(line)
            epochs_with_scores.add(r["epoch"])
            if r["field"] != "meta" or r["units"] < min_units or r["deck"] not in decks:
                continue
            rows.append((r["epoch"], r["legend"], r["deck"], r["units"], r["score"], decks[r["deck"]]["text"]))
    gens = os.path.join(run, "generations.jsonl")
    elites = 0
    if os.path.exists(gens):
        # Runs from before scores.jsonl: each island's best deck at the end of each generation, played to the last round.
        last = {}
        for line in open(gens, encoding="utf8"):
            g = json.loads(line)
            if g["epoch"] in epochs_with_scores:
                continue
            for iid, isl in g["islands"].items():
                if isl.get("field") == "meta" and isl.get("best") in decks and isl.get("best_score") is not None:
                    last[(g["epoch"], isl["best"])] = isl["best_score"]
        for (epoch, h), score in last.items():
            rows.append((epoch, decks[h]["legend"], h, min_units, score, decks[h]["text"]))
            elites += 1
    say(f"{run}: {len(rows)} decks ({len(rows) - elites} from scores.jsonl, {elites} island bests from generations.jsonl)")
    return rows


def weigh(rows, tau, top, held_share, seed):
    """Weights for (run, epoch, legend) groups: exp(score / tau) within a group, its best `top` share kept, every
    Legend the same total. Returns (train items, held-out groups), an item being (weight, legend, text)."""
    groups = {}
    for run, (epoch, legend, h, units, score, text) in rows:
        groups.setdefault((run, epoch, legend), {})[h] = (score, text)
    keys = sorted(groups)
    rng = np.random.default_rng(seed)
    held = set(keys[i] for i in rng.permutation(len(keys))[: int(round(held_share * len(keys)))])
    per_legend = {}
    for key in keys:
        if key not in held:
            per_legend[key[2]] = per_legend.get(key[2], 0) + 1
    items, held_out = [], []
    for key in keys:
        decks = sorted(groups[key].values(), key=lambda st: -st[0])
        kept = decks[: max(1, int(math.ceil(top * len(decks))))]
        if key in held:
            held_out.append((key, kept[0]))
            continue
        scores = np.array([s for s, _ in kept])
        w = np.exp((scores - scores.max()) / tau)
        w = w / w.sum() / per_legend[key[2]] / len(per_legend)
        items += [(float(wi), key[2], text) for wi, (_, text) in zip(w, kept)]
    return items, held_out


def nll(builder, targets, orders, seed):
    """Mean negative log-likelihood of whole registrations (the sideboard apart), in nats a deck."""
    return B.deck_nll(builder, targets, orders, seed).get("registration", float("nan"))


def fit(builder, items, lists, cfg, log=print):
    """Teacher forcing on decks drawn by weight: `items` (weight, legend, text) and the tournament `lists` (Targets)
    with `cfg["lists"]` of the weight between them."""
    cards = builder.cards
    targets, weights = [], []
    bad = 0
    for w, legend, text in items:
        deck = dict(json.loads(text), name="finder deck")
        try:
            targets.append(B.Target.of(cards, deck, "finder"))
            weights.append(w)
        except Exception:
            bad += 1
    if bad:
        log(f"{bad} finder decks the builder cannot read (a rune split or card outside its space), left out")
    found_total = sum(weights)
    weights = [w / found_total * (1 - cfg["lists"]) for w in weights]
    targets += lists
    weights += [cfg["lists"] / max(1, len(lists))] * len(lists)
    p = np.array(weights) / sum(weights)
    net = builder.net
    opt = torch.optim.AdamW([q for q in net.parameters() if q.requires_grad], lr=cfg["lr"], weight_decay=0.01)
    rng = np.random.default_rng(cfg["seed"])
    started = time.time()
    history = []
    for step in range(1, cfg["steps"] + 1):
        net.train()
        chosen = rng.choice(len(targets), size=cfg["decks"], p=p)
        states = [s for i in chosen for s in B.teacher_states(cards, targets[i], rng, 0.5)]
        order = rng.permutation(len(states))
        losses = []
        for start in range(0, len(states), cfg["batch"]):
            batch = [states[i] for i in order[start:start + cfg["batch"]]]
            logp, _, _ = builder._score(batch)
            loss = -logp.mean()
            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 1.0)
            opt.step()
            losses.append(float(loss.detach()))
        history.append(dict(step=step, loss=float(np.mean(losses)), seconds=round(time.time() - started, 1)))
        if step % max(1, cfg["steps"] // 10) == 0 or step == cfg["steps"]:
            log(f"step {step}/{cfg['steps']}: loss {history[-1]['loss']:.3f} a choice, {history[-1]['seconds']}s")
    return history


def samples(builder, legends, n, temperature, seed):
    """A few decks of each Legend at `temperature`: how many are legal by Rust, and the first one's cards."""
    out = {}
    for j, legend in enumerate(legends):
        built = builder.sample(legend, n=n, temperature=temperature, seed=seed + j)
        out[legend] = dict(legal=sum(not b.errors for b in built), of=n, first=built[0].spec)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--runs", required=True, help="finder run folders (or pushed results), comma-separated")
    ap.add_argument("--init", default=str(B.DEFAULT_RUN / "builder.pt"), help="the builder to start from")
    ap.add_argument("--out", required=True, help="the builder to write")
    ap.add_argument("--min-units", type=int, default=32, help="a deck's fewest units against the field to count")
    ap.add_argument("--tau", type=float, default=0.05, help="score temperature within a group: exp(score / tau)")
    ap.add_argument("--top", type=float, default=0.25, help="the share of each group's best decks kept")
    ap.add_argument("--lists", type=float, default=0.3, help="the tournament lists' share of the weight")
    ap.add_argument("--held", type=float, default=0.1, help="the share of groups held out to measure the fit")
    ap.add_argument("--steps", type=int, default=200)
    ap.add_argument("--decks", type=int, default=64, help="decks drawn a step")
    ap.add_argument("--batch", type=int, default=512, help="choices a gradient step")
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--dll", default=None)
    args = ap.parse_args(argv)
    say = lambda *a: print(*a, flush=True)  # noqa: E731
    rb = load_rb_py(args.dll)
    device = B.pick_device(args.device)
    torch.manual_seed(args.seed)
    builder = B.load_builder(args.init, rb, device)
    rows = [(run, r) for run in runs_of(args.runs) for r in finder_rows(run, args.min_units, say)]
    if not rows:
        raise SystemExit("no finder decks in --runs")
    items, held = weigh(rows, args.tau, args.top, args.held, args.seed)
    lists = B.targets(builder.cards, "train")
    held_targets = []
    for key, (score, text) in held:
        try:
            held_targets.append(B.Target.of(builder.cards, dict(json.loads(text), name="held"), "held"))
        except Exception:
            pass
    legends = sorted({legend for _, legend, _ in items})
    say(f"{len(items)} weighted decks of {len(legends)} Legends, {len(held_targets)} held-out group bests, {len(lists)} train lists")
    before = dict(held=nll(builder, held_targets, 4, args.seed), lists=nll(builder, lists, 2, args.seed))
    say(f"before: held-out finder bests {before['held']:.1f} nats a deck, train lists {before['lists']:.1f}")
    cfg = dict(lists=args.lists, lr=args.lr, steps=args.steps, decks=args.decks, batch=args.batch, seed=args.seed)
    history = fit(builder, items, lists, cfg, say)
    after = dict(held=nll(builder, held_targets, 4, args.seed), lists=nll(builder, lists, 2, args.seed))
    say(f"after: held-out finder bests {after['held']:.1f} nats a deck ({after['held'] - before['held']:+.1f}), train lists {after['lists']:.1f} ({after['lists'] - before['lists']:+.1f})")
    made = samples(builder, legends, 4, 0.8, args.seed)
    say(f"samples: {sum(m['legal'] for m in made.values())} of {sum(m['of'] for m in made.values())} legal")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    extra = dict(fit=dict(runs=runs_of(args.runs), init=args.init, decks=len(items), legends=legends, before=before, after=after, settings=vars(args)))
    builder.save(args.out, extra)
    with open(os.path.splitext(os.path.abspath(args.out))[0] + "-fit.json", "w", encoding="utf8") as f:
        json.dump(dict(extra["fit"], history=history, samples=made), f, indent=1, default=str)
    say(f"wrote {args.out}")
    return before, after


if __name__ == "__main__":
    main()
