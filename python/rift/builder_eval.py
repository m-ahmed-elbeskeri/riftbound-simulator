"""Measuring the learned deck builder against plan C7a's gate: "reproduces tournament lists; its
sampled decks are legal and sensible" (`python -m rift.builder evaluate`).

    legality     every sampled deck through `rb_py.validate_deck_json`, for every Legend the
                 engine knows
    likelihood   each held-out list's log-probability, against random legal decks of the same
                 Legends (`rb_py.random_deck_json`) and against a policy choosing uniformly
                 among the legal options; train and exam lists for reference
    overlap      sampled decks' main-deck cards in common with that Legend's real lists, against
                 random legal decks'
    play         built decks play real games through `rb_py.VecEnv` with a Rust agent, against
                 a pool list, beside that Legend's real list against the same opponent

A list's probability sums over every order its copies can be added in, which is too many to
enumerate, so it is estimated by importance sampling over random orders (all orders equally
likely as the proposal): log P(list) is about log N + log mean_k P(order k), N the number of
distinct orders of the main deck's copies (and of the sideboard's). In expectation this is a
lower bound, and it is exact for a builder that gives every order the same probability, which
is what training on random orders teaches. The three battlefields' six orders are summed
exactly. The champion and the runes do not depend on the order.
"""
import itertools
import json
import math
import time
from pathlib import Path

import numpy as np
import torch

from .builder import BATTLEFIELD, CHAMPION, MAIN, PHASES, RUNES, SIDE, Target, describe, load_builder, pick_device, say, targets, teacher_states
from .env import load_rb_py

BF_ORDERS = list(itertools.permutations(range(3)))


def log_multinomial(counts):
    counts = np.asarray(counts, dtype=np.int64)
    counts = counts[counts > 0]
    return math.lgamma(int(counts.sum()) + 1) - sum(math.lgamma(int(c) + 1) for c in counts)


def _lse(values):
    values = np.asarray(values, dtype=np.float64)
    top = values.max()
    return float(top + np.log(np.exp(values - top).sum()))


def likelihoods(builder, lists, orders, seed, chunk=2048):
    """Each list's estimated log-probability under the builder and under a uniform policy over the
    same masks, by component: champion, main, runes, battlefield, side, and `registration` (all
    but the sideboard, which random decks and some lists lack)."""
    rng = np.random.default_rng(seed)
    states, owner, order_of = [], [], []
    for k, t in enumerate(lists):
        for o in range(orders):
            for s in teacher_states(builder.cards, t, rng, bf_order=BF_ORDERS[o % len(BF_ORDERS)]):
                states.append(s)
                owner.append(k)
                order_of.append(o)
    builder.net.eval()
    with torch.no_grad():
        model = np.concatenate([builder.step_log_probs(states[i:i + chunk])[0].float().cpu().numpy() for i in range(0, len(states), chunk)])
    uniform = np.array([-math.log(max(1, int(s.cand_mask.sum()))) for s in states])
    phase = np.array([s.phase for s in states])
    owner = np.array(owner)
    order_of = np.array(order_of)
    out = []
    for k, t in enumerate(lists):
        space = builder.cards.space(t.legend)
        rest = t.main.copy()
        rest[space.champion_main[t.champion]] -= 1
        n_main = log_multinomial(rest)
        n_side = log_multinomial(t.side) if t.has_side else 0.0
        row = {"id": t.id, "legend": t.legend}
        for name, lp in (("model", model), ("uniform", uniform)):
            mine = owner == k
            per = {p: np.array([lp[mine & (order_of == o) & (phase == p)].sum() for o in range(orders)]) for p in range(5)}
            if orders >= len(BF_ORDERS):
                bf = _lse(per[BATTLEFIELD][: len(BF_ORDERS)])
            else:
                bf = math.log(len(BF_ORDERS)) + _lse(per[BATTLEFIELD]) - math.log(orders)
            comp = {
                "champion": float(per[CHAMPION][0]),
                "main": n_main + _lse(per[MAIN]) - math.log(orders),
                "runes": float(per[RUNES][0]),
                "battlefield": bf,
                "side": (n_side + _lse(per[SIDE]) - math.log(orders)) if t.has_side else None,
            }
            comp["registration"] = comp["champion"] + comp["main"] + comp["runes"] + comp["battlefield"]
            row[name] = comp
        out.append(row)
    return out


def _mean(rows, who, key):
    values = [r[who][key] for r in rows if r[who][key] is not None]
    return float(np.mean(values)) if values else None


def summarize_likelihood(rows):
    keys = ["registration", "champion", "main", "runes", "battlefield", "side"]
    return {who: {k: _mean(rows, who, k) for k in keys} for who in ("model", "uniform")} | {"lists": len(rows)}


def random_targets(builder, lists, per_list, seed):
    out = []
    for k, t in enumerate(lists):
        for j in range(per_list):
            deck = json.loads(builder.cards.rb.random_deck_json(int(seed * 100003 + k * 101 + j), t.legend))
            out.append(Target.of(builder.cards, deck, f"random-{t.legend}-{j}", has_side=False))
    return out


def overlap(a, b):
    """Main-deck copies two lists share, out of 40: sum over cards of the smaller count."""
    return sum(min(n, b.get(card, 0)) for card, n in a.items()) / 40.0


def bf_overlap(a, b):
    return len(set(a) & set(b)) / 3.0


def legality(builder, samples, seed, temperature=1.0):
    """Sample every Legend; every deck through `validate_deck_json`. Returns (rows, decks by Legend)."""
    rows, decks = [], {}
    for k, legend in enumerate(builder.cards.legends):
        built = builder.sample(legend, samples, temperature, seed=seed * 1000 + k)
        decks[legend] = built
        rows.append({"legend": legend, "decks": len(built), "legal": sum(not b.errors for b in built), "errors": sorted({e for b in built for e in b.errors})})
    return rows, decks


def overlap_report(builder, decks, real, random_per_legend, seed):
    """For each Legend with real lists: sampled decks' best overlap with its train lists and with
    its held-out lists, against random legal decks', plus champion and battlefield agreement and
    how alike the samples are to each other."""
    rows = []
    for legend in sorted({t.legend for split in real.values() for t in split}):
        built = [b.spec for b in decks.get(legend, [])]
        if not built:
            continue
        randoms = [json.loads(builder.cards.rb.random_deck_json(int(seed * 7919 + j), legend)) for j in range(random_per_legend)]
        row = {"legend": legend, "name": builder.cards.name(legend)}
        for split, lists in real.items():
            mine = [t.deck for t in lists if t.legend == legend]
            row[f"{split}_lists"] = len(mine)
            if not mine:
                continue
            for who, group in (("built", built), ("random", randoms)):
                row[f"{who}_{split}"] = float(np.mean([max(overlap(d["main"], m["main"]) for m in mine) for d in group]))
                row[f"{who}_{split}_champion"] = float(np.mean([any(d["champion"] == m["champion"] for m in mine) for d in group]))
                row[f"{who}_{split}_battlefields"] = float(np.mean([max(bf_overlap(d["battlefields"], m["battlefields"]) for m in mine) for d in group]))
        pairs = [overlap(a["main"], b["main"]) for i, a in enumerate(built) for b in built[i + 1:]]
        row["built_self"] = float(np.mean(pairs)) if pairs else None
        row["distinct"] = len({json.dumps(sorted(d["main"].items())) for d in built})
        row["samples"] = len(built)
        rows.append(row)
    return rows


def _group_mean(rows, key, where=lambda r: True):
    values = [r[key] for r in rows if key in r and r[key] is not None and where(r)]
    return (float(np.mean(values)), len(values)) if values else (None, 0)


def play_check(builder, rb, legends, train, games, agent, seed, threads=4, max_steps=None):
    """Built decks play: for each Legend, one built deck and one of its real lists each play
    `games` games (half on each side) against the same pool list of another Legend, both seats
    `agent`. No crashes, every game ends."""
    out = []
    by_legend = {}
    for t in train:
        by_legend.setdefault(t.legend, []).append(t)
    others = [t for t in train]
    for k, legend in enumerate(legends):
        built = builder.sample(legend, 1, 1.0, seed=seed * 31 + k)[0]
        real = by_legend[legend][0].deck
        opponent = next(t for t in others[(k * 7) % len(others):] + others if t.legend != legend).deck
        row = {"legend": legend, "opponent": opponent["legend"], "built_errors": built.errors}
        for who, deck in (("built", built.spec), ("real", real)):
            results = []
            for side in (0, 1):
                n = games // 2 + (games % 2 if side == 0 else 0)
                if n == 0:
                    continue
                pair = [json.dumps(deck), json.dumps(opponent)]
                seats = {"p1": [pair[side]], "p2": [pair[1 - side]]}
                kwargs = {"threads": threads}
                if max_steps:
                    kwargs["max_steps"] = max_steps
                env = rb.VecEnv(n, seed=seed * 1009 + k * 17 + side, decks=seats, **kwargs)
                done = {}
                guard = 0
                while len(done) < n and guard < 200000:
                    guard += 1
                    waiting = [g for g in env.awaiting() if g not in done]
                    if not waiting:
                        break
                    picks = env.agent_picks(agent, waiting)
                    for f in env.step(dict(zip(waiting, picks))):
                        if f["game"] not in done:
                            mine = "p1" if side == 0 else "p2"
                            done[f["game"]] = {"won": f["winner"] == mine, "reason": f["reason"], "error": f["error"], "turn": f["turn"]}
                results.extend(done.values())
                if env.agent_errors:
                    row.setdefault("agent_errors", 0)
                    row["agent_errors"] = row["agent_errors"] + env.agent_errors
            row[who] = {
                "games": len(results),
                "ended": sum(r["reason"] == "winner" for r in results),
                "reasons": {r: sum(x["reason"] == r for x in results) for r in sorted({x["reason"] for x in results})},
                "errors": [r["error"] for r in results if r["error"]],
                "wins": sum(r["won"] for r in results),
                "turns": float(np.mean([r["turn"] for r in results])) if results else None,
            }
        row["built_deck"] = built.spec
        out.append(row)
        say(f"play {legend}: built {row['built']['wins']}/{row['built']['games']} won, real {row['real']['wins']}/{row['real']['games']} won, against {opponent['legend']}; reasons {row['built']['reasons']} / {row['real']['reasons']}")
    return out


def evaluate(builder, rb, samples=32, orders=12, random_per_list=4, games=8, play_legends=8, agent="greedy", seed=1, cold=0.7, log=say):
    started = time.time()
    cards = builder.cards
    train, heldout, exam = targets(cards, "train"), targets(cards, "heldout"), targets(cards, "exam")
    report = {"samples_per_legend": samples, "orders": orders, "seed": seed, "encoder": builder.encoder_note}

    log(f"legality: {samples} decks for each of {len(cards.legends)} Legends")
    legal_rows, decks = legality(builder, samples, seed)
    total = sum(r["decks"] for r in legal_rows)
    legal = sum(r["legal"] for r in legal_rows)
    report["legality"] = {"decks": total, "legal": legal, "legends": len(legal_rows), "errors": sorted({e for r in legal_rows for e in r["errors"]})}
    log(f"  {legal} of {total} legal")

    log(f"likelihood: {len(heldout)} held-out lists, {random_per_list} random legal decks each, {orders} orders a list")
    held_rows = likelihoods(builder, heldout, orders, seed)
    random_rows = likelihoods(builder, random_targets(builder, heldout, random_per_list, seed), orders, seed + 1)
    train_rows = likelihoods(builder, train, max(6, orders // 2), seed + 2)
    exam_rows = likelihoods(builder, exam, orders, seed + 3)
    beats = []
    for k, row in enumerate(held_rows):
        mine = random_rows[k * random_per_list:(k + 1) * random_per_list]
        beats.append(float(np.mean([row["model"]["registration"] > r["model"]["registration"] for r in mine])))
    report["likelihood"] = {
        "heldout": summarize_likelihood(held_rows),
        "random_legal": summarize_likelihood(random_rows),
        "train": summarize_likelihood(train_rows),
        "exam": summarize_likelihood(exam_rows),
        "heldout_beats_its_random_decks": float(np.mean(beats)),
        "heldout_lists": [{"id": r["id"], "legend": r["legend"], "model": r["model"]["registration"], "uniform": r["uniform"]["registration"], "side": r["model"]["side"]} for r in held_rows],
    }
    h, r_ = report["likelihood"]["heldout"], report["likelihood"]["random_legal"]
    log(f"  held-out {h['model']['registration']:.1f} nats a list (uniform policy {h['uniform']['registration']:.1f}); random legal decks {r_['model']['registration']:.1f}; train {report['likelihood']['train']['model']['registration']:.1f}")

    log("overlap with each Legend's real lists")
    real = {"train": train, "heldout": heldout}
    rows = overlap_report(builder, decks, real, samples, seed)
    trained_legends = {t.legend for t in train}
    summary = {}
    for name, where in (("legends_in_train", lambda r: r["legend"] in trained_legends), ("legends_not_in_train", lambda r: r["legend"] not in trained_legends)):
        part = {}
        for key in ("built_train", "random_train", "built_heldout", "random_heldout", "built_train_champion", "random_train_champion", "built_heldout_champion", "random_heldout_champion", "built_train_battlefields", "random_train_battlefields", "built_heldout_battlefields", "random_heldout_battlefields", "built_self"):
            part[key], part[f"{key}_legends"] = _group_mean(rows, key, where)
        summary[name] = part
    report["overlap"] = {"summary": summary, "legends": rows}
    s = summary["legends_in_train"]
    log(f"  Legends in train: built {40 * s['built_train']:.1f} of 40 copies shared with the nearest train list, random {40 * s['random_train']:.1f}; with held-out lists built {40 * (s['built_heldout'] or 0):.1f}, random {40 * (s['random_heldout'] or 0):.1f}")
    s2 = summary["legends_not_in_train"]
    if s2["built_heldout"] is not None:
        log(f"  Legends only held out: built {40 * s2['built_heldout']:.1f}, random {40 * s2['random_heldout']:.1f}")
    if cold:
        # The same at a lower temperature: what `sample --temperature` gives someone who wants a deck to play.
        cold_decks = {legend: builder.sample(legend, samples, cold, seed=seed * 1000 + 500 + k) for k, legend in enumerate(sorted({t.legend for t in train + heldout}))}
        cold_rows = overlap_report(builder, cold_decks, real, 1, seed)
        part = {}
        for key in ("built_train", "built_heldout", "built_train_champion", "built_heldout_champion", "built_train_battlefields", "built_heldout_battlefields", "built_self"):
            part[key], part[f"{key}_legends"] = _group_mean(cold_rows, key, lambda r: r["legend"] in trained_legends)
        report["overlap_cold"] = {"temperature": cold, "legends_in_train": part}
        log(f"  at temperature {cold}: built {40 * part['built_train']:.1f} with train lists, {40 * (part['built_heldout'] or 0):.1f} with held-out lists; samples share {40 * part['built_self']:.1f} with each other")

    if games > 0:
        with_lists = sorted({t.legend for t in train}, key=lambda l: (-sum(t.legend == l for t in train), l))
        step = max(1, len(with_lists) // max(1, play_legends))
        chosen = with_lists[::step][:play_legends]
        log(f"play: {len(chosen)} Legends, {games} games each for a built deck and a real list, agent {agent}")
        report["play"] = play_check(builder, rb, chosen, train, games, agent, seed)
    report["minutes"] = (time.time() - started) / 60
    return report, decks


def markdown(report, cards):
    L = report["likelihood"]
    lines = ["# Deck builder evaluation (plan C7a)", "", f"Card encoder: {report['encoder']}. Seed {report['seed']}, {report['minutes']:.1f} minutes.", ""]
    g = report["legality"]
    lines += [f"**Legality:** {g['legal']} of {g['decks']} sampled decks legal by `validate_spec`, {report['samples_per_legend']} for each of {g['legends']} Legends." + (f" Errors: {', '.join(g['errors'])}" if g["errors"] else ""), ""]
    lines += ["**Likelihood** (nats a list, higher is better; the registration without the sideboard):", "", "| Lists | Builder | Uniform over legal choices | Champion | Main deck | Runes | Battlefields | Sideboard |", "|---|---:|---:|---:|---:|---:|---:|---:|"]
    for name, key in (("Held out (never trained on)", "heldout"), ("Random legal decks, same Legends", "random_legal"), ("Train", "train"), ("Exam", "exam")):
        m, u = L[key]["model"], L[key]["uniform"]
        side = f"{m['side']:.1f}" if m["side"] is not None else "-"
        lines.append(f"| {name} ({L[key]['lists']}) | {m['registration']:.1f} | {u['registration']:.1f} | {m['champion']:.2f} | {m['main']:.1f} | {m['runes']:.2f} | {m['battlefield']:.2f} | {side} |")
    lines += ["", f"Each held-out list against its own Legend's random legal decks: more likely in {100 * L['heldout_beats_its_random_decks']:.0f}% of pairs.", ""]
    s = report["overlap"]["summary"]
    lines += ["**Overlap** (main-deck copies shared with the nearest real list of the same Legend, out of 40; champion and battlefields as shares):", "", "| Legends | Against | Built | Random legal | Champion, built | Champion, random | Battlefields, built | Battlefields, random |", "|---|---|---:|---:|---:|---:|---:|---:|"]
    for group, label in (("legends_in_train", "In train"), ("legends_not_in_train", "Only held out")):
        for split in ("train", "heldout"):
            b = s[group][f"built_{split}"]
            if b is None:
                continue
            r = s[group][f"random_{split}"]
            lines.append(f"| {label} ({s[group][f'built_{split}_legends']}) | {split} lists | {40 * b:.1f} | {40 * r:.1f} | {s[group][f'built_{split}_champion']:.2f} | {s[group][f'random_{split}_champion']:.2f} | {s[group][f'built_{split}_battlefields']:.2f} | {s[group][f'random_{split}_battlefields']:.2f} |")
    if s["legends_in_train"]["built_self"] is not None:
        lines += ["", f"Sampled decks of one Legend share {40 * s['legends_in_train']['built_self']:.1f} of 40 copies with each other on average."]
    if "overlap_cold" in report:
        c = report["overlap_cold"]["legends_in_train"]
        lines += ["", f"At temperature {report['overlap_cold']['temperature']}: {40 * c['built_train']:.1f} of 40 shared with the nearest train list, {40 * (c['built_heldout'] or 0):.1f} with the nearest held-out list; champion {c['built_train_champion']:.2f}, battlefields {c['built_train_battlefields']:.2f}; samples share {40 * c['built_self']:.1f} with each other."]
    if "play" in report:
        lines += ["", "**Play** (both seats the same Rust agent; each deck against the same pool list of another Legend):", "", "| Legend | Opponent | Built: won | Built: ended | Real: won | Real: ended | Errors |", "|---|---|---:|---:|---:|---:|---|"]
        for row in report["play"]:
            b, r = row["built"], row["real"]
            errors = len(b["errors"]) + len(r["errors"]) + row.get("agent_errors", 0)
            lines.append(f"| {cards.name(row['legend'])} | {cards.name(row['opponent'])} | {b['wins']}/{b['games']} | {b['ended']}/{b['games']} | {r['wins']}/{r['games']} | {r['ended']}/{r['games']} | {errors} |")
    return "\n".join(lines) + "\n"


def evaluate_command(args):
    rb = load_rb_py(args.dll)
    device = pick_device(args.device)
    builder = load_builder(args.checkpoint, rb, device)
    report, decks = evaluate(builder, rb, args.samples, args.orders, args.random, args.games, args.play_legends, args.agent, args.seed, args.cold)
    out = Path(args.out) if args.out else Path(args.checkpoint).parent
    out.mkdir(parents=True, exist_ok=True)
    with open(out / "eval.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=1)
    with open(out / "eval.md", "w", encoding="utf-8") as f:
        f.write(markdown(report, builder.cards))
    # Every deck the legality check sampled, a line each, and the first three of each Legend as text.
    samples = out / "eval-samples"
    samples.mkdir(exist_ok=True)
    with open(out / "eval-examples.txt", "w", encoding="utf-8") as text:
        for legend, built in decks.items():
            with open(samples / f"{legend}.jsonl", "w", encoding="utf-8") as f:
                for b in built:
                    f.write(json.dumps({"logProb": round(b.log_prob, 3), "errors": b.errors, "deck": b.spec}) + "\n")
            for b in built[:3]:
                text.write(describe(builder.cards, b.spec, b.log_prob) + "\n\n")
    say(f"wrote {out / 'eval.json'} and {out / 'eval.md'}")
    if report["legality"]["legal"] != report["legality"]["decks"]:
        raise SystemExit("some sampled decks are illegal")
