"""Deck search (plan C7, beside the learning builder): improve one Legend's deck against the field it will meet.

    python -m rift.deck_search --start the-exile --pilot ../runs/cloud3/final/network.pt --run ../runs/deck-search/riven
    python -m rift.deck_search --run ../runs/deck-search/riven --report

The learning builder (C7b) learns from one noisy score a deck, 64 games, about 12 points either way, while a card
swap is worth a few points: its best decks of the third rented run tied the tournament lists at best
(plan/STATUS.md, C7b). This searches instead, and only keeps what it can show is better.

**The field.** The decks it will meet: `--field` (default `tournament`, one list per Legend from the pool, as
`rift.meta`), weighted by `--weights`: `observed` (each Legend's share of the tournaments' top lists,
`meta.observed_shares`), `uniform`, or a JSON file of {deck id: share}, such as a `rift.meta nash` mix.

**A unit** is one opponent and one seed, played twice with the seats swapped, scored as the mean of the two (0, a
half or 1). Unit `u` has the seed `seed + u` and an opponent drawn from the field's weights by a generator of its
own, so every deck tested on unit `u` meets the same opponent on the same shuffle: two decks are compared unit by
unit (common random numbers), which takes out most of the noise the opponent and the deal bring. A unit's result
is kept (`games.jsonl`, by the deck's hash), so no deck plays a unit twice, and a stopped run goes on where it was.

**A step** races `--candidates` decks, each the incumbent with one change (`Proposer`): a card swapped for
another, two copies of one for two of another, a battlefield, or a rune moved between the two domains. Successive
halving on the screening units (`--rounds`, cumulative: 32, 64, 128, 256): after each round the better half by mean
paired difference goes on. The best two left are confirmed on `--confirm` units no screen has used, fresh for each
step, so the choice of the finalists does not bias their test. The best finalist is taken if its mean difference
there is above `--z` standard errors, and becomes the incumbent. A step with nothing taken counts toward
`--patience`; the search stops there or at `--steps`.

**The pilot** plays every seat (`--pilot`, a checkpoint or a Rust agent, `meta.make_pilot`), so a deck is judged by
how this network plays it. A deck it plays badly looks weak whatever it is worth: check what the search finds in
agent games before trusting it (plan/STATUS.md).

Files in `--run`: `run.json` (settings, the start deck, the field), `games.jsonl` (each unit of each deck),
`steps.jsonl` (each step: its candidates and their numbers, the finalists, what was taken), `best.json` (the
incumbent), `report.md` (`--report`, and at the end).
"""
import argparse
import hashlib
import json
import math
import os
import time
from collections import Counter

import numpy as np

from . import bans, meta

FORMAT = "rift-deck-search/1"
#: Units for a step's confirmation start here, `--confirm` apart, and the final check past them: never a screen's.
CONFIRM_FROM = 1_000_000
FINAL_FROM = 10_000_000


def canonical(spec):
    """A deck's text, its keys and its main deck in one order, so the same deck always hashes the same."""
    spec = dict(spec)
    for key in ("main", "sideboard", "runes"):
        if isinstance(spec.get(key), dict):
            spec[key] = {k: spec[key][k] for k in sorted(spec[key]) if spec[key][k]}
    if isinstance(spec.get("battlefields"), list):
        spec["battlefields"] = sorted(spec["battlefields"])
    return json.dumps(spec, sort_keys=True)


def read_jsonl(path):
    """Every line of a JSONL file, a broken last line (a run stopped mid-write) left out."""
    out = []
    with open(path, encoding="utf8") as f:
        for line in f:
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return out


def deck_hash(text):
    return hashlib.sha256(text.encode("utf8")).hexdigest()[:16]


# --- The field ------------------------------------------------------------------------------


class Field:
    """The decks a search meets and their weights; unit `u`'s opponent, the same for every deck tested on it."""

    def __init__(self, decks, weights, seed):
        self.decks = decks
        weights = np.asarray(weights, dtype=np.float64)
        if len(weights) != len(decks) or weights.sum() <= 0 or (weights < 0).any():
            raise SystemExit("the field's weights are one a deck, none negative, some above 0")
        self.weights = weights / weights.sum()
        self.seed = seed

    def opponent(self, unit):
        return int(np.random.default_rng([self.seed, 7, unit]).choice(len(self.decks), p=self.weights))


def field_weights(spec, decks):
    if spec == "uniform":
        return np.ones(len(decks))
    if spec == "observed":
        return meta.observed_shares(decks)
    with open(spec, encoding="utf8") as f:
        shares = json.load(f)
    if isinstance(shares, dict) and "weights" in shares and isinstance(shares["weights"], dict):
        shares = shares["weights"]
    return np.array([float(shares.get(d["id"], 0.0)) for d in decks])


# --- Candidates ----------------------------------------------------------------------------


class Proposer:
    """One-change neighbours of a deck, every one legal (`rb_py.validate_deck_json`). The card added is drawn by
    how often the tournament lists play it: 3 for each list of this Legend, 1 for each other list it appears in
    (whose Legend shares a domain, or it could not be there), and a floor for any card the Legend may play, so
    nothing legal is out of reach."""

    #: How often each kind of change is drawn.
    KINDS = (("swap", 0.6), ("swap2", 0.2), ("battlefield", 0.1), ("runes", 0.1))

    def __init__(self, rb, legend, lists, floor=0.25, exclude=()):
        self.rb = rb
        space = rb.BuildSpace(legend)
        self.legend = legend
        # Cards it never proposes (`--exclude`): a ban list the engine does not hold yet, say (`rift/bans.py`).
        self.exclude = frozenset(exclude)
        self.main = [c for c in space.main if c not in self.exclude]
        self.battlefields = [b for b in space.battlefields if b not in self.exclude]
        self.domains = list(space.domains)
        self.rune_options = set(space.rune_options())
        weight = Counter()
        for deck in lists:
            for card in deck.get("main", {}):
                weight[card] += 3.0 if deck.get("legend") == legend else 1.0
        self.weight = np.array([weight.get(c, 0.0) + floor for c in self.main], dtype=np.float64)

    def neighbours(self, spec, k, rng, avoid=()):
        """Up to `k` distinct legal decks one change from `spec`, none hashed in `avoid`: (spec, what changed)."""
        avoid = set(avoid) | {deck_hash(canonical(spec))}
        out = []
        kinds, chances = zip(*self.KINDS)
        tries = 0
        while len(out) < k and tries < 50 * k:
            tries += 1
            kind = kinds[rng.choice(len(kinds), p=np.asarray(chances) / sum(chances))]
            made = getattr(self, "_" + kind)(spec, rng)
            if made is None:
                continue
            new, what = made
            text = canonical(new)
            h = deck_hash(text)
            if h in avoid or self.rb.validate_deck_json(text):
                continue
            avoid.add(h)
            out.append((new, what))
        return out

    def _change_main(self, spec, rng, copies):
        main = dict(spec["main"])
        out_cards = [c for c, n in main.items() if n >= copies and c != spec.get("champion")]
        if not out_cards:
            return None
        gone = out_cards[rng.integers(len(out_cards))]
        p = self.weight.copy()
        p[[i for i, c in enumerate(self.main) if c == gone]] = 0.0
        if p.sum() <= 0:
            return None
        came = self.main[rng.choice(len(self.main), p=p / p.sum())]
        main[gone] -= copies
        if not main[gone]:
            del main[gone]
        main[came] = main.get(came, 0) + copies
        return dict(spec, main=main), f"-{copies} {gone}, +{copies} {came}"

    def _swap(self, spec, rng):
        return self._change_main(spec, rng, 1)

    def _swap2(self, spec, rng):
        return self._change_main(spec, rng, 2)

    def _battlefield(self, spec, rng):
        held = list(spec.get("battlefields") or [])
        free = [b for b in self.battlefields if b not in held]
        if not held or not free:
            return None
        i = int(rng.integers(len(held)))
        came = free[rng.integers(len(free))]
        gone, held[i] = held[i], came
        return dict(spec, battlefields=held), f"battlefield {gone} for {came}"

    def _runes(self, spec, rng):
        runes = dict(spec.get("runes") or {})
        if len(self.domains) != 2:
            return None
        first, second = self.domains
        step = 1 if rng.random() < 0.5 else -1
        n = runes.get(first, 0) + step
        if n not in self.rune_options:
            return None
        runes[first], runes[second] = n, runes.get(first, 0) + runes.get(second, 0) - n
        return dict(spec, runes=runes), f"runes {first} {runes[first]}, {second} {runes[second]}"


# --- Games ---------------------------------------------------------------------------------


class Games:
    """Each deck's result on each unit, played when first asked for and kept in `games.jsonl`."""

    def __init__(self, folder, rb, pilot, field, seed, slots, threads, say=print, ram_pause_mb=0, bo3=False):
        self.path = os.path.join(folder, "games.jsonl")
        self.rb, self.pilot, self.field, self.seed = rb, pilot, field, seed
        # Best-of-three matches instead of single games (`rift.deck_finder`'s check); a folder holds one or the other.
        self.bo3 = bool(bo3)
        self.slots, self.threads, self.say, self.ram_pause_mb = slots, threads, say, ram_pause_mb
        self.results = {}
        self.played = 0
        self.errors = 0
        if os.path.exists(self.path):
            for line in read_jsonl(self.path):
                self.results[(line["deck"], line["unit"])] = line["score"]

    def scores(self, texts, units):
        """(len(texts), len(units)) of each deck's result on each unit, playing whatever is missing."""
        units = list(units)
        hashes = [deck_hash(t) for t in texts]
        jobs, want = [], {}
        for text, h in zip(texts, hashes):
            for u in units:
                if (h, u) in self.results or (h, u) in want:
                    continue
                opponent = self.field.decks[self.field.opponent(u)]["text"]
                want[(h, u)] = [None, None]
                jobs.append(((h, u, 0), (self.seed + u, text, opponent, self.bo3)))
                jobs.append(((h, u, 1), (self.seed + u, opponent, text, self.bo3)))
        if jobs:
            started = time.time()
            with open(self.path, "a", encoding="utf8") as out:

                def done(index, result):
                    (h, u, side), _ = jobs[index]
                    if result.get("error"):
                        self.errors += 1
                    winner = result.get("winner")
                    mine = "a" if side == 0 else "b"
                    want[(h, u)][side] = 0.5 if winner is None else float(winner == mine)
                    pair = want[(h, u)]
                    if pair[0] is not None and pair[1] is not None:
                        score = (pair[0] + pair[1]) / 2
                        self.results[(h, u)] = score
                        out.write(json.dumps(dict(deck=h, unit=u, opponent=self.field.decks[self.field.opponent(u)]["id"], score=score)) + "\n")
                        out.flush()

                meta.play(self.rb, self.pilot, [job for _, job in jobs], self.slots, self.threads, np.random.default_rng([self.seed, len(self.results)]), done, ram_pause_mb=self.ram_pause_mb, say=self.say)
            self.played += len(jobs)
            seconds = time.time() - started
            self.say(f"  played {len(jobs)} {'matches' if self.bo3 else 'games'} in {seconds:.0f} s, {len(jobs) / max(seconds, 1e-9):.1f} a second")
        return np.array([[self.results[(h, u)] for u in units] for h in hashes], dtype=np.float64)


def paired(diff):
    """Mean and standard error of per-unit differences."""
    n = diff.shape[-1]
    mean = diff.mean(-1)
    se = diff.std(-1, ddof=1) / math.sqrt(n) if n > 1 else np.full_like(mean, np.inf)
    return mean, se


# --- A step --------------------------------------------------------------------------------


def race(games, incumbent, candidates, rounds, keep, finalists, confirm_units, z, say=print):
    """Successive halving of `candidates` (texts) against `incumbent` on the screening units, then the best
    `finalists` confirmed on `confirm_units`. Returns the step's record: each candidate's numbers by round,
    the finalists' confirmation, and the index of the one taken, or None."""
    alive = list(range(len(candidates)))
    screened = {i: [] for i in alive}
    for units in rounds:
        texts = [incumbent] + [candidates[i] for i in alive]
        s = games.scores(texts, range(units))
        mean, se = paired(s[1:] - s[0])
        for i, m, e in zip(alive, mean, se):
            screened[i].append(dict(units=units, mean=float(m), se=float(e)))
        order = [alive[j] for j in np.argsort(-mean, kind="stable")]
        say(f"  {units} units: {len(alive)} candidates, best {mean.max():+.3f}, incumbent {s[0].mean():.3f} against the field")
        if len(alive) <= finalists:
            alive = order
            break
        alive = order[: max(finalists, math.ceil(len(alive) * keep))]
    best = [i for i in alive[:finalists] if screened[i][-1]["mean"] > 0]
    record = dict(screened={str(i): v for i, v in screened.items()}, finalists=best, confirmation={}, taken=None)
    if not best:
        say("  no candidate ahead after the screen")
        return record
    s = games.scores([incumbent] + [candidates[i] for i in best], confirm_units)
    mean, se = paired(s[1:] - s[0])
    for i, m, e in zip(best, mean, se):
        record["confirmation"][str(i)] = dict(units=len(confirm_units), mean=float(m), se=float(e), against_field=float(s[1 + best.index(i)].mean()))
    record["incumbent_against_field"] = float(s[0].mean())
    j = int(np.argmax(mean))
    if mean[j] - z * se[j] > 0:
        record["taken"] = best[j]
        say(f"  taken: {mean[j]:+.3f} ({se[j]:.3f}) on {len(confirm_units)} fresh units")
    else:
        say(f"  not taken: the best finalist {mean[j]:+.3f} ({se[j]:.3f}) on {len(confirm_units)} fresh units")
    return record


# --- A run ---------------------------------------------------------------------------------


def read_steps(folder):
    path = os.path.join(folder, "steps.jsonl")
    return list(read_jsonl(path)) if os.path.exists(path) else []


def open_run(args, rb):
    """`run.json` for a new search, or the one a search going on has."""
    os.makedirs(args.run, exist_ok=True)
    path = os.path.join(args.run, "run.json")
    if os.path.exists(path):
        with open(path, encoding="utf8") as f:
            settings = json.load(f)
        if args.start is not None and canonical(start_spec(args.start, rb)) != settings["start"]:
            raise SystemExit(f"{args.run} started from another deck: start another run")
        return settings
    if args.start is None:
        raise SystemExit(f"{args.run} is a new search: say --start")
    if args.pilot is None:
        raise SystemExit(f"{args.run} is a new search: say --pilot")
    spec = start_spec(args.start, rb)
    exclude = sorted(bans.resolve(getattr(args, "exclude", "")))
    held = bans.banned_in(spec, exclude)
    if held:
        raise SystemExit(f"the start deck holds excluded cards ({', '.join(held)}): repair it first (python -m rift.bans)")
    decks = meta.field_decks(args.field, rb)
    weights = field_weights(args.weights, decks)
    for d, w in zip(decks, weights):
        held = bans.banned_in(json.loads(d["text"]), exclude)
        if held and w > 0:
            print(f"warning: the field's {d['id']} holds excluded cards ({', '.join(held)})")
    settings = dict(
        format=FORMAT,
        start=canonical(spec),
        legend=spec["legend"],
        exclude=exclude,
        pilot=args.pilot,
        seed=args.seed,
        field=[dict(id=d["id"], legend=d["legend"], name=d["name"], text=d["text"], weight=float(w)) for d, w in zip(decks, weights / weights.sum())],
        rounds=args.rounds,
        keep=args.keep,
        finalists=args.finalists,
        confirm=args.confirm,
        z=args.z,
    )
    with open(path, "w", encoding="utf8") as f:
        json.dump(settings, f, indent=1)
    return settings


def start_spec(start, rb):
    """`--start` (a Legend id, a manifest id, a proper alias or a deck file) as a deck, its legality checked."""
    deck = meta.field_decks(start, rb)
    if len(deck) != 1:
        raise SystemExit("--start is one deck")
    spec = json.loads(deck[0]["text"])
    problems = list(rb.validate_deck_json(canonical(spec)))
    if problems:
        raise SystemExit(f"the start deck is not legal: {problems}")
    return spec


def incumbent_of(settings, steps):
    """The deck the search stands on: the start, then each step's taken candidate."""
    text = settings["start"]
    for step in steps:
        if step.get("taken_text"):
            text = step["taken_text"]
    return text


def search(args, rb, say=print):
    settings = open_run(args, rb)
    field = Field([dict(id=d["id"], legend=d["legend"], name=d["name"], text=d["text"]) for d in settings["field"]], [d["weight"] for d in settings["field"]], settings["seed"])
    pilot = meta.make_pilot(settings["pilot"], rb, True, args.device, args.threads)
    games = Games(args.run, rb, pilot, field, settings["seed"], args.slots, args.threads, say=say, ram_pause_mb=args.ram_pause_mb)
    steps = read_steps(args.run)
    tried = {deck_hash(c["text"]) for step in steps for c in step["candidates"]}
    lists = [row["deck"] for row in meta.tournament_lists()[1]]
    proposer = Proposer(rb, settings["legend"], lists, exclude=settings.get("exclude", ()))
    rounds = [int(x) for x in str(settings["rounds"]).split(",")]
    failures = 0
    for step in reversed(steps):
        if step.get("taken") is not None:
            break
        failures += 1
    with open(os.path.join(args.run, "steps.jsonl"), "a", encoding="utf8") as out:
        while len(steps) < args.steps and failures < args.patience:
            number = len(steps)
            incumbent = incumbent_of(settings, steps)
            rng = np.random.default_rng([settings["seed"], 11, number])
            made = proposer.neighbours(json.loads(incumbent), args.candidates, rng, avoid=tried)
            if not made:
                say("no new neighbour to try")
                break
            say(f"step {number}: {len(made)} candidates against {deck_hash(incumbent)}")
            texts = [canonical(spec) for spec, _ in made]
            confirm = range(CONFIRM_FROM + number * settings["confirm"], CONFIRM_FROM + (number + 1) * settings["confirm"])
            record = race(games, incumbent, texts, rounds, settings["keep"], settings["finalists"], confirm, settings["z"], say=say)
            record.update(step=number, incumbent=deck_hash(incumbent), candidates=[dict(text=t, hash=deck_hash(t), change=what) for t, (_, what) in zip(texts, made)])
            if record["taken"] is not None:
                record["taken_text"] = texts[record["taken"]]
                record["taken_change"] = made[record["taken"]][1]
                failures = 0
                with open(os.path.join(args.run, "best.json"), "w", encoding="utf8") as f:
                    json.dump(json.loads(record["taken_text"]), f, indent=2)
            else:
                failures += 1
            tried |= {deck_hash(t) for t in texts}
            out.write(json.dumps(record) + "\n")
            out.flush()
            steps.append(record)
    if args.final:
        final_check(args, settings, games, steps, say)
    write_report(args.run, settings, steps)
    say(f"played {games.played} games here, {games.errors} engine errors; {os.path.join(args.run, 'report.md')}")


def final_check(args, settings, games, steps, say):
    """The incumbent against the start on `--final` fresh units, once, kept in `final.json`."""
    best = incumbent_of(settings, steps)
    if best == settings["start"]:
        return
    units = range(FINAL_FROM, FINAL_FROM + args.final)
    s = games.scores([settings["start"], best], units)
    mean, se = paired(s[1:] - s[0])
    result = dict(units=args.final, start_against_field=float(s[0].mean()), best_against_field=float(s[1].mean()), difference=float(mean[0]), se=float(se[0]), best=deck_hash(best))
    with open(os.path.join(args.run, "final.json"), "w", encoding="utf8") as f:
        json.dump(result, f, indent=1)
    say(f"final: the best {result['best_against_field']:.3f} against the field, the start {result['start_against_field']:.3f}, {result['difference']:+.3f} ({result['se']:.3f})")


def card_changes(before, after):
    """What differs between two deck texts, as short lines."""
    a, b = json.loads(before), json.loads(after)
    lines = []
    for card in sorted(set(a["main"]) | set(b["main"])):
        d = b["main"].get(card, 0) - a["main"].get(card, 0)
        if d:
            lines.append(f"{d:+d} {card}")
    for key in ("battlefields", "runes"):
        if a.get(key) != b.get(key):
            lines.append(f"{key}: {a.get(key)} to {b.get(key)}")
    return lines


def write_report(folder, settings, steps):
    lines = [f"# Deck search: {settings['legend']}", ""]
    lines.append(f"Pilot `{settings['pilot']}`. The field: {sum(1 for d in settings['field'] if d.get('weight', 0) > 0)} decks with weight (of {len(settings['field'])}), the largest {max(settings['field'], key=lambda d: d.get('weight', 0)).get('name', '?')} at {100 * max(d.get('weight', 0) for d in settings['field']):.0f}%; each unit one opponent and one seed, played with the seats swapped. Screen rounds {settings['rounds']} units, the best {settings['finalists']} confirmed on {settings['confirm']} fresh units, taken above {settings['z']} standard errors." + (f" Never proposed: {', '.join(settings['exclude'])}." if settings.get("exclude") else ""))
    lines.append("")
    lines.append("| Step | Candidates | Best screened | Confirmed | Taken |")
    lines.append("|---:|---:|---|---|---|")
    for step in steps:
        last = {i: v[-1] for i, v in step["screened"].items() if v}
        top = max(last.items(), key=lambda kv: kv[1]["mean"]) if last else None
        screened = f"{top[1]['mean']:+.3f} ({top[1]['se']:.3f}) on {top[1]['units']}" if top else ""
        conf = step.get("confirmation") or {}
        confirmed = ", ".join(f"{v['mean']:+.3f} ({v['se']:.3f})" for v in conf.values())
        taken = step.get("taken_change") or "nothing"
        lines.append(f"| {step['step']} | {len(step['candidates'])} | {screened} | {confirmed} | {taken} |")
    best = incumbent_of(settings, steps)
    lines += ["", "## The deck now, against the start", ""]
    changes = card_changes(settings["start"], best)
    lines += [f"- {c}" for c in changes] if changes else ["No change taken yet."]
    final = os.path.join(folder, "final.json")
    if os.path.exists(final):
        with open(final, encoding="utf8") as f:
            r = json.load(f)
        lines += ["", f"**Final check** on {r['units']} fresh units: the deck now {100 * r['best_against_field']:.1f}% against the field, the start {100 * r['start_against_field']:.1f}%, a paired difference of {100 * r['difference']:+.1f} points ({100 * r['se']:.1f} standard error)."]
    lines += ["", "```json", json.dumps(json.loads(best), indent=2), "```", ""]
    with open(os.path.join(folder, "report.md"), "w", encoding="utf8") as f:
        f.write("\n".join(lines))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--run", required=True, help="the search's folder: new, or one to go on with")
    ap.add_argument("--start", default=None, help="the deck to improve: a Legend id (its tournament list), a manifest id, a proper alias or a deck file")
    ap.add_argument("--pilot", default=None, help="a checkpoint, or a Rust agent (benchmark, greedy, ...)")
    ap.add_argument("--field", default="tournament", help="the decks it meets, as rift.meta matrix's --decks")
    ap.add_argument("--weights", default="observed", help="observed, uniform, or a JSON file of {deck id: share}")
    ap.add_argument("--exclude", default="", help="cards never proposed, kept in run.json: card ids and/or a ban update's date (rift/bans.py), comma-separated")
    ap.add_argument("--seed", type=int, default=5_000_000)
    ap.add_argument("--rounds", default="32,64,128,256", help="the screen's units, cumulative, a round each")
    ap.add_argument("--keep", type=float, default=0.5, help="the share of candidates each round keeps")
    ap.add_argument("--finalists", type=int, default=2)
    ap.add_argument("--confirm", type=int, default=1000, help="fresh units a step's finalists are confirmed on")
    ap.add_argument("--z", type=float, default=2.0, help="standard errors a finalist must be ahead by")
    ap.add_argument("--candidates", type=int, default=24)
    ap.add_argument("--steps", type=int, default=20)
    ap.add_argument("--patience", type=int, default=4, help="steps in a row with nothing taken before it stops")
    ap.add_argument("--final", type=int, default=2000, help="fresh units the end's check plays, the best against the start; 0 none")
    ap.add_argument("--slots", type=int, default=256, help="games at once")
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--ram-pause-mb", type=int, default=0)
    ap.add_argument("--report", action="store_true", help="only write report.md from what the run has")
    ap.add_argument("--dll", default=None)
    args = ap.parse_args(argv)
    if args.report:
        with open(os.path.join(args.run, "run.json"), encoding="utf8") as f:
            settings = json.load(f)
        write_report(args.run, settings, read_steps(args.run))
        return
    from .env import load_rb_py

    search(args, load_rb_py(args.dll), say=lambda text: print(text, flush=True))


if __name__ == "__main__":
    main()
