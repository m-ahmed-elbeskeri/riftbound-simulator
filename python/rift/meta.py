"""Metagame analysis (plan C5): a matchup matrix played on the Rust engine, the equilibrium of
the deck-choice game, the expected win rate against a field, and tournaments.

    python -m rift.meta matrix --decks tournament --seeds 32 --run ../runs/metagame/pool
    python -m rift.meta matrix --decks the-exile,heart-of-the-tempest,gloomist --format match --seeds 64 --run ../runs/metagame/bo3
    python -m rift.meta nash --matrix ../runs/metagame/pool/matrix.json --resamples 200
    python -m rift.meta respond --matrix ../runs/metagame/pool/matrix.json --field observed
    python -m rift.meta tournament --matrix ../runs/metagame/pool/matrix.json --field nash --players 64 --cut 8

**The matrix.** Every deck against every other on the same seeds, each seed twice with the decks
swapping sides, so a seed's score is the mean of two games. `--format game` is single games, the
cheap screen; `--format match` best-of-three matches, the confirmation (`MatchEnv`: R488.5's
battlefields, the loser choosing the order, sideboarding). One pilot plays both sides of every
game, so a mirror is a half and is not played. The pilot makes its own battlefield, turn-order and
sideboard decisions if it is a network; a Rust agent presents a battlefield and chooses the order at
random and never sideboards (`port/SIM.md`). A run is a folder: `run.json` says what it plays,
each worker appends a line a game (or match) to its own `games-w<k>.jsonl`, and starting it again
plays only what is missing, with `--seeds` free to grow. `matrix.json` and `matrix.md` are written
from those lines at the end, or at once with `--report`.

**The pilot** (`--pilot`) is `benchmark` unless told otherwise: benchmark-v9's networks with no
search. Every network checkpoint, B4's warm start and B8's update 90 among them, is refused since
the observation gained the `AbilityResolved` event (plan/STATUS.md, "Activated abilities use the
chain"), and network plus search (B6) does not play through `MatchEnv`. So the strongest pilot
that runs is the one the warm start was measured level with. `--pilot <checkpoint>` plays a
network, greedy unless `--sampled`, on `--device`.

The rest reads `matrix.json` and needs neither torch nor `rb_py` (`rift/metagame.py` has the
arithmetic). Run from `python/`.
"""
import argparse
import glob
import hashlib
import json
import math
import multiprocessing
import os
import re
import sys
import time

import numpy as np

from . import metagame
from .agents import REPOSITORY, agent_spec
from .metagame import Z, Matrix, wilson

FORMAT = "rift-meta/1"
DEFAULT_PILOT = "benchmark"


# --- Decks -----------------------------------------------------------------------------


def manifest():
    with open(os.path.join(REPOSITORY, "decks", "pool", "manifest.json"), encoding="utf8") as f:
        return json.load(f)


def legend_names():
    """A Legend's id to "Riven, The Exile", from the exported card data: its last tag is its
    champion (Kennen's are Yordle and Kennen)."""
    with open(os.path.join(REPOSITORY, "port", "cards.json"), encoding="utf8") as f:
        cards = json.load(f)["cards"]
    return {c["id"]: (f"{c['tags'][-1]}, {c['name']}" if c.get("tags") else c["name"]) for c in cards if c.get("type") == "legend"}


def rank_of(placing):
    """`rankOf` in `sim/decklists.ts`: "1st 12-0-2" and "Top8" to 1 and 8, anything else last."""
    m = re.match(r"^(?:top\s*(\d+)|(\d+)(?:st|nd|rd|th))\b", placing or "", re.I)
    return math.inf if m is None else int(m.group(1) or m.group(2))


def list_order(row):
    """`decks/tournament/README.md`'s order of a Legend's lists, best first: the lowest tier, a
    "Top N" of at least the event's size last, the lowest placing, the bigger event."""
    rank, players = rank_of(row["placing"]), row["players"] or 0
    top_n_too_big = str(row["placing"] or "").lower().startswith("top") and rank >= players
    return (row["tier"], top_n_too_big, rank, -players, row["id"])


def tournament_lists(since=None):
    """One list per Legend from the tournament pool, `train` and `heldout` together, the first by
    `list_order`. Returns (those, every list): rows of the manifest with the source file's
    `placing`, `players`, `field` and `date`. With `since` (a date, 2026-11-14), a Legend's pick is
    its first list from an event on or after that day where it has one, else its first of all."""
    rows = []
    for split in ("train", "heldout"):
        for row in manifest()[split]:
            with open(os.path.join(REPOSITORY, row["source"]), encoding="utf8") as f:
                source = json.load(f)
            rows.append({**row, "placing": source.get("placing"), "players": source.get("players"), "field": bool(source.get("field")), "date": source.get("date")})
    best = {}
    recent = since is not None
    for row in sorted(rows, key=lambda r: (not (recent and (r["date"] or "") >= since), list_order(r))):
        best.setdefault(row["legend"], row)
    return sorted(best.values(), key=lambda r: r["legend"]), rows


def field_decks(spec, rb=None, since=None):
    """`--decks` as a list of {id, legend, name, text}: `tournament` (one list per Legend),
    `proper`, or comma-separated proper aliases, manifest ids, Legend ids (that Legend's tournament
    list) and deck files. `since` as `tournament_lists`'."""
    names = legend_names()
    picks, rows = tournament_lists(since)
    by_id = {row["id"]: row for split in ("train", "heldout", "exam", "archive") for row in manifest()[split] if isinstance(row, dict) and "id" in row}
    by_legend = {row["legend"]: row for row in picks}

    def from_row(row):
        return dict(id=row["id"], legend=row["legend"], name=names.get(row["legend"], row["legend"]), text=json.dumps(row["deck"]))

    def proper(alias):
        if rb is None:
            raise SystemExit("the proper decks need rb_py")
        text = rb.proper_deck(alias)[0]
        legend = json.loads(text)["legend"]
        return dict(id=alias, legend=legend, name=names.get(legend, legend), text=text)

    if spec == "tournament":
        return [from_row(row) for row in picks]
    if spec == "proper":
        return [proper(alias) for alias in rb.proper_deck()]
    out = []
    for item in spec.split(","):
        if rb is not None and item in rb.proper_deck():
            out.append(proper(item))
        elif item in by_id:
            out.append(from_row(by_id[item]))
        elif item in by_legend:
            out.append(from_row(by_legend[item]))
        elif os.path.exists(item):
            with open(item, encoding="utf8") as f:
                deck = json.load(f)
            out.append(dict(id=os.path.splitext(os.path.basename(item))[0], legend=deck["legend"], name=names.get(deck["legend"], deck["legend"]), text=json.dumps(deck)))
        else:
            raise SystemExit(f"no deck {item}: a proper alias, a manifest id, a Legend id or a deck file")
    ids = [d["id"] for d in out]
    if len(set(ids)) != len(ids):
        raise SystemExit("a deck is named twice")
    return out


def observed_shares(decks, since=None):
    """The field the tournaments showed: each deck's share of the pool's `field` lists (top 8 of 32
    players or more, top 3 of 16 to 31) of its Legend, from events on or after `since` if given.
    Decks of a Legend with none get nothing."""
    _, rows = tournament_lists()
    counts = {}
    for row in rows:
        if row["field"] and (since is None or (row["date"] or "") >= since):
            counts[row["legend"]] = counts.get(row["legend"], 0) + 1
    shares = np.array([counts.get(d["legend"], 0) for d in decks], dtype=np.float64)
    if shares.sum() == 0:
        raise SystemExit("no deck here has a Legend in the tournaments' field")
    return shares / shares.sum()


# --- Playing ------------------------------------------------------------------------------


class RustPilot:
    """A Rust agent on `rb_py`'s threads. Its picks come from a stream named by the game's seed,
    so a game repeats whichever slot or worker plays it."""

    needs_obs = False
    after = False

    def __init__(self, name):
        self.spec = agent_spec(name)

    def act(self, env, obs, slots, rng):
        return np.asarray(env.agent_picks(self.spec, slots.tolist()), dtype=np.int64)


class UniformPilot:
    needs_obs = False
    after = False

    def act(self, env, obs, slots, rng):
        return rng.integers(0, np.array(env.move_counts())[slots])


class NetworkPilot:
    """A checkpoint's network alone, for every decision a game or a match asks."""

    needs_obs = True

    def __init__(self, path, rb, greedy, device, threads):
        import torch

        from .evaluate import network_from_checkpoint
        from .league import NetworkOpponent

        torch.set_num_threads(threads)
        self.net, _ = network_from_checkpoint(path, rb, device)
        self.player = NetworkOpponent(self.net, "net", greedy)
        self.after = self.net.cfg.after_state
        self.device = device

    def act(self, env, obs, slots, rng):
        from .league import context

        return self.player.act(context(env, obs, rng, self.device, self.device == "cuda", 256), slots)


def make_pilot(spec, rb, greedy=True, device="cpu", threads=4):
    if spec.endswith(".pt"):
        return NetworkPilot(spec if os.path.isabs(spec) else os.path.abspath(spec), rb, greedy, device, threads)
    if spec.startswith("net+search"):
        raise SystemExit("search does not play through MatchEnv (plan/STATUS.md, B8): pass a checkpoint, or a Rust agent")
    if spec == "uniform":
        return UniformPilot()
    return RustPilot(spec)


def outcome(row, games):
    """A finished episode as a line of the run: who won, and each game's first player, winner and turns."""
    played = []
    error = None
    for game in games:
        if "record" in game:
            r = game["record"]
            played.append([r["first"], r["winner"], r["turns"]])
        else:
            no = game.get("no_result") or {}
            played.append([None, None, None])
            if no.get("reason") == "error":
                error = no.get("error") or "error"
    no_result = row.get("no_result")
    return dict(winner=row["winner"], first=played[0][0] if played else None, games=played, no_result=(no_result or {}).get("reason"), error=error)


def play(rb, pilot, jobs, slots, threads, rng, done, max_steps=4000, ram_pause_mb=0, say=print):
    """Plays `jobs`, each (seed, a's text, b's text, best of three), `slots` at a time through one
    `MatchEnv`, calling `done(index, outcome)` as each ends. Pauses while free RAM is under
    `ram_pause_mb`."""
    if not jobs:
        return
    env = rb.MatchEnv(min(slots, len(jobs)), seed=1, decks=[jobs[0][1]], bo3_share=0.0, threads=threads, max_steps=max_steps, after=pilot.after, side_steps=True)
    at, games = {}, {}
    upcoming = iter(range(len(jobs)))

    def fill(slot):
        job = next(upcoming, None)
        if job is not None:
            seed, a, b, bo3 = jobs[job]
            env.start(slot, seed, a, b, bo3)
            at[slot] = job

    for slot in range(min(slots, len(jobs))):
        fill(slot)
    steps = 0
    while at:
        steps += 1
        if ram_pause_mb and steps % 50 == 0:
            wait_for_ram(ram_pause_mb, say)
        active = np.array(sorted(at), dtype=np.int64)
        counts = np.array(env.move_counts())[active]
        picks = np.zeros(len(active), dtype=np.int64)
        asked = counts > 1
        if asked.any():
            obs = env.observe() if pilot.needs_obs else None
            picks[asked] = pilot.act(env, obs, active[asked], rng)
        for row in env.step(dict(zip(active.tolist(), picks.tolist()))):
            slot = row["slot"]
            if slot not in at:
                continue
            if row["type"] == "game":
                games.setdefault(slot, []).append(row)
                continue
            done(at.pop(slot), outcome(row, games.pop(slot, [])))
            fill(slot)
    if env.agent_errors:
        say(f"agent errors: {env.agent_errors}: {env.agent_error_text}")


def wait_for_ram(floor_mb, say):
    import psutil

    if psutil.virtual_memory().available / 2**20 >= floor_mb:
        return
    say(f"free RAM under {floor_mb} MB: waiting")
    while psutil.virtual_memory().available / 2**20 < floor_mb:
        time.sleep(5)
    say("going on")


# --- A run --------------------------------------------------------------------------------


def sha(text):
    return hashlib.sha256(text.encode("utf8")).hexdigest()


def plan_jobs(n, seeds):
    """Every pairing on every seed, both ways round, as (seed index, side a's deck, side b's), by
    seed first, so a run stopped early has about as many seeds in every cell."""
    return [(s, a, b) for s in range(seeds) for i in range(n) for j in range(i + 1, n) for a, b in ((i, j), (j, i))]


def missing_jobs(run, settings, decks, seeds):
    """`plan_jobs` less what the run has played."""
    ids = [d["id"] for d in decks]
    played = {(line["a"], line["b"], line["seed"]) for line in read_lines(run)}
    return [job for job in plan_jobs(len(decks), seeds) if (ids[job[1]], ids[job[2]], settings["seed"] + job[0]) not in played]


def read_lines(run):
    """Every line the workers wrote, a broken last line (a worker stopped mid-write) left out."""
    out = []
    for path in sorted(glob.glob(os.path.join(run, "games-w*.jsonl"))):
        with open(path, encoding="utf8") as f:
            for line in f:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return out


def open_run(args, rb):
    """`run.json` and `decks.json` for a new run, or a check that an old one plays the same thing."""
    os.makedirs(args.run, exist_ok=True)
    path = os.path.join(args.run, "run.json")
    if os.path.exists(path):
        with open(path, encoding="utf8") as f:
            settings = json.load(f)
        with open(os.path.join(args.run, "decks.json"), encoding="utf8") as f:
            decks = json.load(f)
        if args.decks is not None:
            asked = field_decks(args.decks, rb)
            if [(d["id"], sha(d["text"])) for d in asked] != [(d["id"], sha(d["text"])) for d in decks]:
                raise SystemExit(f"{args.run} plays other decks or other lists: start another run")
        for key in ("format", "pilot", "greedy", "seed"):
            given = getattr(args, key)
            if given is not None and given != settings[key]:
                raise SystemExit(f"{args.run} has {key} {settings[key]!r}, not {given!r}: start another run")
        return settings, decks
    if args.decks is None:
        raise SystemExit(f"{args.run} is a new run: say --decks")
    decks = field_decks(args.decks, rb)
    settings = dict(format=args.format or "game", pilot=args.pilot or DEFAULT_PILOT, greedy=True if args.greedy is None else args.greedy, seed=424242 if args.seed is None else args.seed, decks=[dict(id=d["id"], legend=d["legend"], name=d["name"], sha256=sha(d["text"])) for d in decks])
    with open(os.path.join(args.run, "decks.json"), "w", encoding="utf8") as f:
        json.dump(decks, f, indent=1)
    with open(path, "w", encoding="utf8") as f:
        json.dump(settings, f, indent=1)
    return settings, decks


def worker(run, index, todo, slots, threads, device, ram_pause_mb, dll=None):
    """One worker: these jobs of `missing_jobs`, a line each appended to its own file as it ends."""
    from .env import load_rb_py

    if not todo:
        return
    rb = load_rb_py(dll)
    with open(os.path.join(run, "run.json"), encoding="utf8") as f:
        settings = json.load(f)
    with open(os.path.join(run, "decks.json"), encoding="utf8") as f:
        decks = json.load(f)
    ids = [d["id"] for d in decks]
    say = lambda text: print(f"w{index}: {text}", flush=True)
    pilot = make_pilot(settings["pilot"], rb, settings["greedy"], device, threads)
    bo3 = settings["format"] == "match"
    jobs = [(settings["seed"] + s, decks[a]["text"], decks[b]["text"], bo3) for s, a, b in todo]
    rng = np.random.default_rng([settings["seed"], index, len(todo)])
    start, finished = time.time(), [0]
    with open(os.path.join(run, f"games-w{index}.jsonl"), "a", encoding="utf8") as out:

        def done(job, result):
            s, a, b = todo[job]
            out.write(json.dumps(dict(a=ids[a], b=ids[b], seed=settings["seed"] + s, **result)) + "\n")
            out.flush()
            finished[0] += 1
            if finished[0] % 200 == 0 or finished[0] == len(todo):
                rate = finished[0] / (time.time() - start)
                say(f"{finished[0]} of {len(todo)}, {rate:.2f} a second, {(len(todo) - finished[0]) / rate / 60:.0f} minutes left")

        play(rb, pilot, jobs, slots, threads, rng, done, ram_pause_mb=ram_pause_mb, say=say)


def summarize_run(run):
    """`matrix.json`'s contents from what a run has played. A seed counts once both its games are in."""
    with open(os.path.join(run, "run.json"), encoding="utf8") as f:
        settings = json.load(f)
    decks = settings["decks"]
    index = {d["id"]: k for k, d in enumerate(decks)}
    seen = {}
    for line in read_lines(run):
        seen.setdefault((line["a"], line["b"], line["seed"]), line)
    scores = {}
    first = dict(games=0, wins=0)
    no_result, errors, turns = {}, {}, []
    for (a, b, seed), line in seen.items():
        if a not in index or b not in index:
            continue
        i, j = index[a], index[b]
        score = 0.5 if line["winner"] is None else float(line["winner"] == "a")
        key = (min(i, j), max(i, j))
        scores.setdefault(key, {}).setdefault(seed, []).append(score if i < j else 1.0 - score)
        if line["no_result"]:
            no_result[line["no_result"]] = no_result.get(line["no_result"], 0) + 1
            if line.get("error"):
                errors[line["error"]] = errors.get(line["error"], 0) + 1
        for game_first, winner, game_turns in line["games"]:
            if game_first is not None and winner is not None:
                first["games"] += 1
                first["wins"] += game_first == winner
                turns.append(game_turns)
    seeds = {key: [float(np.mean(v)) for v in by_seed.values() if len(v) == 2] for key, by_seed in scores.items()}
    matrix = Matrix.from_seeds([d["id"] for d in decks], seeds, settings["format"], [d["name"] for d in decks])
    low, high = wilson(first["wins"], first["games"])
    return matrix, dict(settings=settings, played=len(seen), first_player=dict(rate=first["wins"] / max(first["games"], 1), low=low, high=high, games=first["games"]), no_result=no_result, errors=errors, mean_turns=float(np.mean(turns)) if turns else None)


# --- Matrix files ---------------------------------------------------------------------------


def write_matrix(matrix, info, path_json, path_md):
    rates = matrix.rates()
    low, high = matrix.intervals()
    field, half = versus_others(matrix)
    decks = info["settings"]["decks"]
    out = dict(format=FORMAT, kind=matrix.kind, pilot=info["settings"]["pilot"], greedy=info["settings"]["greedy"], seed=info["settings"]["seed"], decks=decks, hist=matrix.hist.tolist(), rate=np.round(rates, 4).tolist(), low=np.round(low, 4).tolist(), high=np.round(high, 4).tolist(), games=matrix.games().tolist(), versus_others=dict(rate=np.round(field, 4).tolist(), half=np.round(half, 4).tolist()), played=info["played"], first_player=info["first_player"], no_result=info["no_result"], errors=info["errors"], mean_turns=info["mean_turns"])
    with open(path_json, "w", encoding="utf8") as f:
        json.dump(out, f, indent=1)
    with open(path_md, "w", encoding="utf8") as f:
        f.write(matrix_markdown(matrix, out))


def load_matrix(path):
    with open(path, encoding="utf8") as f:
        data = json.load(f)
    if data.get("format") != FORMAT:
        raise SystemExit(f"{path} is not a matrix.json of rift.meta")
    decks = data["decks"]
    return Matrix([d["id"] for d in decks], data["hist"], data["kind"], [d["name"] for d in decks]), data


def versus_others(matrix):
    """Each deck against every other deck equally, its mirror left out: (rate, interval's half)."""
    n = len(matrix.ids)
    rates, variances = matrix.rates(0.5), matrix.variances()
    others = (rates.sum(1) - 0.5) / (n - 1)
    half = Z * np.sqrt(variances.sum(1)) / (n - 1)
    return others, half


def pct(x):
    return f"{100 * x:.1f}"


def span(rate, half):
    """A normal interval as "a to b", in percent, kept within 0 and 100."""
    return f"{pct(max(0.0, rate - half))} to {pct(min(1.0, rate + half))}"


def matrix_markdown(matrix, data):
    n = len(matrix.ids)
    rates = matrix.rates()
    low, high = matrix.intervals()
    games = matrix.games()
    field, half = np.array(data["versus_others"]["rate"]), np.array(data["versus_others"]["half"])
    played = games[np.triu_indices(n, 1)]
    what = "single games" if matrix.kind == "game" else "best-of-three matches"
    lines = [f"# Matchup matrix: {n} decks, {what}", ""]
    lines.append(f"Pilot `{data['pilot']}` on both sides{'' if data['greedy'] else ', sampling'}; seeds from {data['seed']}, each played twice with the decks swapping sides. {int(played.sum())} {'games' if matrix.kind == 'game' else 'matches'}, {int(played.min()) if len(played) else 0} to {int(played.max()) if len(played) else 0} a pairing. Intervals are Wilson's, 95%, over {'games' if matrix.kind == 'game' else 'matches'}.")
    fp = data["first_player"]
    lines.append("")
    lines.append(f"The first player won {pct(fp['rate'])}% of {fp['games']} games ({pct(fp['low'])} to {pct(fp['high'])}). No result: {data['no_result'] or 'none'}. Engine errors: {sum(data['errors'].values()) if data['errors'] else 0}.")
    lines += ["", "## Each deck against the others, each equally", "", "| | Deck | Win rate | 95% interval |", "|---:|---|---:|---:|"]
    for rank, k in enumerate(np.argsort(-field), 1):
        lines.append(f"| {rank} | {matrix.names[k]} | {pct(field[k])}% | {span(field[k], half[k])} |")
    lines += ["", "## The matrix", "", "The row deck's win rate against the column deck, in percent."]
    wide = n > 12
    if wide:
        lines.append(f"Columns are the rows' numbers. A cell of {int(np.median(played)) if len(played) else 0} games has an interval about {pct(Z * 0.5 / math.sqrt(max(np.median(played), 1)))} points either way at 50%; `matrix.json` has every cell's.")
    lines.append("")
    head = [f"{k + 1}" for k in range(n)] if wide else [matrix.names[k] for k in range(n)]
    lines.append("| | " + " | ".join(head) + " |")
    lines.append("|---|" + "---:|" * n)
    for i in range(n):
        cells = []
        for j in range(n):
            if i == j:
                cells.append("")
            elif games[i, j] == 0:
                cells.append(".")
            elif wide:
                cells.append(f"{100 * rates[i, j]:.0f}")
            else:
                cells.append(f"{100 * rates[i, j]:.0f} ({100 * low[i, j]:.0f}-{100 * high[i, j]:.0f})")
        lines.append(f"| {i + 1} {matrix.names[i]} | " + " | ".join(cells) + " |")
    return "\n".join(lines) + "\n"


# --- Commands -------------------------------------------------------------------------------


def command_matrix(args):
    from .env import load_rb_py

    rb = load_rb_py(args.dll)
    settings, decks = open_run(args, rb)
    if not args.report:
        pairs = len(decks) * (len(decks) - 1) // 2
        todo = missing_jobs(args.run, settings, decks, args.seeds)
        what = "games" if settings["format"] == "game" else "matches"
        print(f"{len(decks)} decks, {pairs} pairings, {args.seeds} seeds: {2 * pairs * args.seeds} {what}, {len(todo)} to play; pilot {settings['pilot']}, {args.workers} {'worker' if args.workers == 1 else 'workers'}", flush=True)
        if args.workers == 1:
            worker(args.run, 0, todo, args.slots, args.threads, args.device, args.ram_pause_mb, args.dll)
        else:
            context = multiprocessing.get_context("spawn")
            procs = [context.Process(target=worker, args=(args.run, k, todo[k :: args.workers], args.slots, args.threads, args.device, args.ram_pause_mb, args.dll)) for k in range(args.workers)]
            for p in procs:
                p.start()
            for p in procs:
                p.join()
            failed = [k for k, p in enumerate(procs) if p.exitcode != 0]
            if failed:
                print(f"workers {failed} stopped with an error; what they played is kept, and running again goes on", flush=True)
    matrix, info = summarize_run(args.run)
    write_matrix(matrix, info, os.path.join(args.run, "matrix.json"), os.path.join(args.run, "matrix.md"))
    missing = matrix.missing()
    print(f"{info['played']} played; {len(missing)} pairings with no whole seed; written {os.path.join(args.run, 'matrix.md')}")


def shares_for(name, matrix, data):
    """`--field`: uniform, nash, observed, a JSON file of {deck or Legend id: share}, or id=share,..."""
    n = len(matrix.ids)
    if name == "uniform":
        return np.full(n, 1 / n), "every deck equally"
    if name == "nash":
        return metagame.equilibrium(matrix.rates(0.5)), "the equilibrium mix"
    if name == "observed":
        return observed_shares(data["decks"]), "each Legend's share of the pool's top lists, as the tournaments showed it"
    if os.path.exists(name):
        with open(name, encoding="utf8") as f:
            given = json.load(f)
        label = name
    else:
        given = {}
        for part in name.split(","):
            key, _, value = part.partition("=")
            given[key] = float(value)
        label = "as given"
    shares = np.zeros(n)
    for key, value in given.items():
        found = [k for k, d in enumerate(data["decks"]) if key in (d["id"], d["legend"])]
        if not found:
            raise SystemExit(f"--field names {key}, which is not in the matrix")
        shares[found[0]] += value
    if shares.sum() <= 0:
        raise SystemExit("--field gives no deck a share")
    return shares / shares.sum(), label


def write_out(args, data, markdown):
    print(markdown)
    if args.out:
        with open(args.out + ".json", "w", encoding="utf8") as f:
            json.dump(data, f, indent=1)
        with open(args.out + ".md", "w", encoding="utf8") as f:
            f.write(markdown)


def command_nash(args):
    matrix, data = load_matrix(args.matrix)
    if matrix.missing():
        print(f"{len(matrix.missing())} pairings have no seed; they count as a half", file=sys.stderr)
    rates = matrix.rates(0.5)
    x = metagame.equilibrium(rates)
    rng = np.random.default_rng(args.seed)
    boot = metagame.stability(matrix, args.resamples, rng) if args.resamples else np.zeros((0, len(x)))
    # Against the mix, the mix taken as known: each cell's noise, weighted by the mix.
    against, half = metagame.against_field(matrix, x)
    in_mix = (boot > metagame.SUPPORT).mean(0) if len(boot) else (x > metagame.SUPPORT).astype(float)
    low, high = np.percentile(boot, [2.5, 97.5], axis=0) if len(boot) else (x, x)
    order = np.lexsort((-against, -in_mix, -x))
    rows = []
    for k in order:
        rows.append(dict(id=matrix.ids[k], name=matrix.names[k], weight=float(x[k]), resampled_mean=float(boot[:, k].mean() if len(boot) else x[k]), resampled_low=float(low[k]), resampled_high=float(high[k]), in_mix_share=float(in_mix[k]), versus_mix=float(against[k]), versus_mix_half=float(half[k])))
    support = int((x > metagame.SUPPORT).sum())
    sizes = (boot > metagame.SUPPORT).sum(1)
    lines = [f"# The deck-choice game's equilibrium: {len(matrix.ids)} decks, {'single games' if matrix.kind == 'game' else 'best of three'}", ""]
    lines.append(f"Pilot `{data['pilot']}`. Each deck's weight in the equilibrium mix, by linear programming on the matrix as played. {support} {'deck has' if support == 1 else 'decks have'} weight; the rest have none, and win under a half against the mix. Then {args.resamples} resamples of the games, a seed at a time (seed {args.seed}): the equilibrium of each, its weights' mean and middle 95%, and how often each deck has weight at all. The mixes of the resamples had {int(sizes.min()) if len(sizes) else 0} to {int(sizes.max()) if len(sizes) else 0} decks, {float(np.median(sizes)) if len(sizes) else 0:.0f} in the middle.")
    lines += ["", "| Deck | Weight | Resampled: mean | middle 95% | has weight | Against the mix |", "|---|---:|---:|---:|---:|---:|"]
    for row in rows:
        if row["weight"] <= metagame.SUPPORT and row["in_mix_share"] < args.show_share:
            continue
        lines.append(f"| {row['name']} | {row['weight']:.3f} | {row['resampled_mean']:.3f} | {row['resampled_low']:.3f} to {row['resampled_high']:.3f} | {100 * row['in_mix_share']:.0f}% | {pct(row['versus_mix'])}% +- {pct(row['versus_mix_half'])} |")
    hidden = sum(1 for row in rows if row["weight"] <= metagame.SUPPORT and row["in_mix_share"] < args.show_share)
    if hidden:
        lines.append("")
        lines.append(f"{hidden} more decks have no weight and had weight in under {100 * args.show_share:.0f}% of the resamples; the JSON has them.")
    write_out(args, dict(matrix=args.matrix, kind=matrix.kind, pilot=data["pilot"], resamples=args.resamples, seed=args.seed, decks=rows, resampled_support=sizes.tolist()), "\n".join(lines) + "\n")


def command_respond(args):
    matrix, data = load_matrix(args.matrix)
    shares, label = shares_for(args.field, matrix, data)
    rates, half = metagame.against_field(matrix, shares)
    order = np.argsort(-rates)
    lines = [f"# Against a field: {label}", ""]
    lines.append(f"Pilot `{data['pilot']}`, {'single games' if matrix.kind == 'game' else 'best of three'}. Each deck's expected win rate against the field, the shares taken as known: the sum of its cells weighted by the shares, a mirror a half. The interval adds up the cells' own (Wilson's) noise.")
    lines += ["", "| Field share | Deck |", "|---:|---|"]
    for k in np.argsort(-shares):
        if shares[k] > 0:
            lines.append(f"| {100 * shares[k]:.1f}% | {matrix.names[k]} |")
    lines += ["", "| | Deck | Expected win rate | 95% interval |", "|---:|---|---:|---:|"]
    for rank, k in enumerate(order[: args.top], 1):
        lines.append(f"| {rank} | {matrix.names[k]} | {pct(rates[k])}% | {span(rates[k], half[k])} |")
    if args.top < len(order):
        lines.append(f"\n{len(order) - args.top} more in the JSON.")
    rows = [dict(id=matrix.ids[k], name=matrix.names[k], share=float(shares[k]), rate=float(rates[k]), half=float(half[k])) for k in order]
    write_out(args, dict(matrix=args.matrix, field=args.field, label=label, decks=rows), "\n".join(lines) + "\n")


def merged_match_rates(matrix, matches):
    """Best-of-three rates: from the game matrix (`best_of_three`), with every pairing the match
    matrix played taken from it instead. Returns (rates, how many pairings were played as matches)."""
    rates = matrix.match_rates()
    if matches is None:
        return rates, 0
    measured = matches.rates()
    where = {d: k for k, d in enumerate(matrix.ids)}
    count = 0
    for i, a in enumerate(matches.ids):
        for j, b in enumerate(matches.ids):
            if i != j and a in where and b in where and not math.isnan(measured[i, j]):
                rates[where[a], where[b]] = measured[i, j]
                count += 1
    return rates, count // 2


def command_tournament(args):
    matrix, data = load_matrix(args.matrix)
    matches = None
    if args.matches:
        matches, _ = load_matrix(args.matches)
        if matches.kind != "match":
            raise SystemExit(f"{args.matches} is not a best-of-three matrix")
    shares, label = shares_for(args.field, matrix, data)
    rounds = args.rounds or max(1, math.ceil(math.log2(args.players)))
    if args.cut & (args.cut - 1) or args.cut > args.players:
        raise SystemExit("--cut is a power of two, at most the players")
    rng = np.random.default_rng(args.seed)
    rates, measured = merged_match_rates(matrix, matches)
    cut, win, titles = metagame.hero_odds(rates, shares, args.players, rounds, args.cut, args.sims, rng)
    boot_cut, boot_win = [], []
    for _ in range(args.resamples):
        resampled, _ = merged_match_rates(matrix.resample(rng), matches.resample(rng) if matches is not None else None)
        c, w, _ = metagame.hero_odds(resampled, shares, args.players, rounds, args.cut, args.resample_sims, rng)
        boot_cut.append(c)
        boot_win.append(w)
    boot_cut, boot_win = np.array(boot_cut), np.array(boot_win)
    order = np.lexsort((-cut, -win))
    rows = []
    for k in order:
        row = dict(id=matrix.ids[k], name=matrix.names[k], share=float(shares[k]), cut=float(cut[k]), win=float(win[k]), field_titles=float(titles[k]))
        row["cut_sims"] = wilson(cut[k] * args.sims, args.sims)
        row["win_sims"] = wilson(win[k] * args.sims, args.sims)
        if args.resamples:
            row["cut_resampled"] = np.percentile(boot_cut[:, k], [2.5, 97.5]).tolist()
            row["win_resampled"] = np.percentile(boot_win[:, k], [2.5, 97.5]).tolist()
        rows.append(row)
    source = "best-of-three as played" if matrix.kind == "match" else f"best-of-three from the single games as if independent{f', {measured} pairings as played in {args.matches}' if measured else ''}"
    lines = [f"# Tournaments: {args.players} players, {rounds} Swiss rounds, top {args.cut}", ""]
    lines.append(f"Pilot `{data['pilot']}`; match win rates {source}. The field: {label}. For each deck, one player brings it and the other {args.players - 1} draw theirs from the field; {args.sims} events a deck, seed {args.seed}. Ties for the cut go to opponents' match-win rate, then by lot.")
    if args.resamples:
        base = args.cut / args.players
        lines.append(f"The intervals are the middle 95% over {args.resamples} resamples of the games, {args.resample_sims} events a deck on each, so they hold the matrix's noise and the events' own: {args.resample_sims} events alone put about {pct(Z * math.sqrt(base * (1 - base) / args.resample_sims))} points either way on a {pct(base)}% chance of the cut.")
    lines += ["", "| Deck | Field share | Makes the cut | 95% | Wins | 95% | Share of the field's titles |", "|---|---:|---:|---:|---:|---:|---:|"]
    for row in rows[: args.top]:
        cut_i = row.get("cut_resampled", row["cut_sims"])
        win_i = row.get("win_resampled", row["win_sims"])
        lines.append(f"| {row['name']} | {100 * row['share']:.1f}% | {pct(row['cut'])}% | {pct(cut_i[0])} to {pct(cut_i[1])} | {pct(row['win'])}% | {pct(win_i[0])} to {pct(win_i[1])} | {pct(row['field_titles'])}% |")
    if args.top < len(rows):
        lines.append(f"\n{len(rows) - args.top} more in the JSON.")
    lines.append("")
    lines.append(f"A player of no particular deck makes the cut {pct(args.cut / args.players)}% of the time and wins {pct(1 / args.players)}%.")
    write_out(args, dict(matrix=args.matrix, matches=args.matches, field=args.field, label=label, players=args.players, rounds=rounds, cut=args.cut, sims=args.sims, resamples=args.resamples, resample_sims=args.resample_sims, seed=args.seed, decks=rows), "\n".join(lines) + "\n")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)

    m = sub.add_parser("matrix", help="play the matchup matrix, or go on with one")
    m.add_argument("--run", required=True, help="the run's folder: new, or one to go on with")
    m.add_argument("--decks", default=None, help="tournament (one list per Legend), proper, or aliases, manifest ids, Legend ids and deck files, comma-separated")
    m.add_argument("--format", choices=["game", "match"], default=None, help="single games (the default) or best of three")
    m.add_argument("--pilot", default=None, help=f"a fixed agent (benchmark, greedy, random, uniform, a make_agent spec) or a checkpoint; {DEFAULT_PILOT} by default")
    m.add_argument("--sampled", dest="greedy", action="store_false", default=None, help="a network samples its moves instead of taking its favourite")
    m.add_argument("--seed", type=int, default=None, help="the first seed; 424242 by default")
    m.add_argument("--seeds", type=int, default=16, help="seeds per pairing, each two games; raise it to extend a run")
    m.add_argument("--workers", type=int, default=2, help="processes")
    m.add_argument("--threads", type=int, default=7, help="engine threads per process (and torch's for a network)")
    m.add_argument("--slots", type=int, default=96, help="games at once per process")
    m.add_argument("--device", default="cpu")
    m.add_argument("--ram-pause-mb", type=int, default=300, help="a worker waits while free RAM is under this")
    m.add_argument("--report", action="store_true", help="only write matrix.json and matrix.md from what has been played")
    m.add_argument("--dll", default=None)
    m.set_defaults(run_command=command_matrix)

    n = sub.add_parser("nash", help="the equilibrium of the deck-choice game, and how stable it is")
    n.add_argument("--matrix", required=True)
    n.add_argument("--resamples", type=int, default=200)
    n.add_argument("--seed", type=int, default=1)
    n.add_argument("--show-share", type=float, default=0.1, help="list decks with no weight that had weight in at least this share of resamples")
    n.add_argument("--out", default=None, help="also write <out>.json and <out>.md")
    n.set_defaults(run_command=command_nash)

    r = sub.add_parser("respond", help="each deck's expected win rate against a field")
    r.add_argument("--matrix", required=True)
    r.add_argument("--field", default="nash", help="uniform, nash, observed, a JSON file of {id: share}, or id=share,...")
    r.add_argument("--top", type=int, default=20)
    r.add_argument("--out", default=None)
    r.set_defaults(run_command=command_respond)

    t = sub.add_parser("tournament", help="Swiss rounds and a top cut, best of three, by Monte Carlo")
    t.add_argument("--matrix", required=True, help="a game or match matrix")
    t.add_argument("--matches", default=None, help="a best-of-three matrix of some of the decks, whose pairings replace the game matrix's")
    t.add_argument("--field", default="nash", help="as respond's")
    t.add_argument("--players", type=int, default=64)
    t.add_argument("--rounds", type=int, default=0, help="Swiss rounds; 0 is enough for the players, log2 rounded up")
    t.add_argument("--cut", type=int, default=8)
    t.add_argument("--sims", type=int, default=2000, help="events per deck")
    t.add_argument("--resamples", type=int, default=40, help="resampled matrices, for the intervals")
    t.add_argument("--resample-sims", type=int, default=250, help="events per deck on each")
    t.add_argument("--seed", type=int, default=1)
    t.add_argument("--top", type=int, default=20)
    t.add_argument("--out", default=None)
    t.set_defaults(run_command=command_tournament)

    args = ap.parse_args(argv)
    args.run_command(args)


if __name__ == "__main__":
    main()
