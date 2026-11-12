"""Hunt for an engine step that never ends: the stalls of the second and fourth rented runs.

    python -m rift.stall_hunt --out ../runs/stall-hunt --workers 4 --games 64 --limit 60 --hours 6

In the fourth run the trainer's actor stood inside one `env.step` for an hour while its memory grew from 10 GB to
67 GB (plan/STATUS.md): a step of the Rust engine that does not end. This plays many games on that engine, fast
(Rust agents, the pool's lists with half the seats random legal decks), in worker processes that write each step
to a journal before taking it. A worker whose journal stands still past `--limit` seconds, or whose memory passes
`--max-mb`, is killed, and each game of its last step is replayed alone (`VecEnv.restore`) under the same limit to
find the one that hangs. That game is written to `--out` as a case: the environment's seed and settings, the slot,
its episode and every move up to the step, the move that hangs, its decks, and its state before that move as JSON,
enough to replay it anywhere and debug it.
"""
import argparse
import json
import os
import subprocess
import sys
import time

AGENTS = ("greedy", "random")
NL = chr(10)


def make_env(rb, seed, games, threads, random_share):
    from .env import resolve_decks

    return rb.VecEnv(games, seed=seed, decks=resolve_decks("pool", rb), threads=threads, max_steps=4000, after=False, deck_sampling="mix", random_share=random_share)


def child(args):
    """One worker: games until killed or `--steps`, each step's batch journaled before it is taken. Every 2,000
    steps the journal is written again as one snapshot of every slot's episode and moves, so it stays small."""
    from .env import load_rb_py

    rb = load_rb_py(args.dll)
    env = make_env(rb, args.seed, args.games, args.threads, args.random_share)
    episode = {g: 0 for g in range(args.games)}
    moves = {g: [] for g in range(args.games)}
    out = open(args.journal, "w", encoding="utf8")
    slow = os.path.join(os.path.dirname(args.journal), f"slow-{args.seed}.jsonl")
    steps = 0
    while args.steps == 0 or steps < args.steps:
        if steps and steps % 2000 == 0:
            out.close()
            with open(args.journal + ".tmp", "w", encoding="utf8") as f:
                f.write(json.dumps(dict(snap={str(g): [episode[g], moves[g]] for g in moves})) + NL)
            os.replace(args.journal + ".tmp", args.journal)
            out = open(args.journal, "a", encoding="utf8")
        active = list(env.awaiting())
        picks = {}
        for k, spec in enumerate(AGENTS):
            slots = [g for g in active if g % len(AGENTS) == k]
            if slots:
                picks.update(zip(slots, env.agent_picks(spec, slots)))
        out.write(json.dumps(dict(a=active, p=[picks[g] for g in active])) + NL)
        out.flush()
        began = time.time()
        finished = env.step(picks)
        took = time.time() - began
        for g in active:
            moves[g].append(picks[g])
        done = [game["game"] for game in finished]
        for g in done:
            episode[g] += 1
            moves[g] = []
        out.write(json.dumps(dict(f=done, t=round(took, 3))) + NL)
        out.flush()
        if took > 5:
            with open(slow, "a", encoding="utf8") as f:
                f.write(json.dumps(dict(seconds=round(took, 1), active=len(active))) + NL)
        steps += 1


def replay(args):
    """One game replayed to the step before the one in question, its state written, then that step taken."""
    from .env import load_rb_py

    rb = load_rb_py(args.dll)
    env = make_env(rb, args.seed, args.games, 1, args.random_share)
    with open(args.case, encoding="utf8") as f:
        case = json.load(f)
    env.restore([(case["slot"], case["episode"], case["moves"])])
    case["info"] = {k: v for k, v in env.info(case["slot"]).items()}
    with open(args.case, "w", encoding="utf8") as f:
        json.dump(case, f)
    with open(args.case.replace(".json", "-state.json"), "w", encoding="utf8") as f:
        f.write(env.state_json(case["slot"]))
    began = time.time()
    env.step({case["slot"]: case["pick"]})
    print(json.dumps(dict(seconds=time.time() - began)), flush=True)


def games_in_flight(journal):
    """From a worker's journal: each slot's episode and moves so far, and the last step's batch if it never ended
    (the slots and their picks), else None."""
    episode, moves = {}, {}
    pending = None
    with open(journal, encoding="utf8") as f:
        for line in f:
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                break
            if "snap" in row:
                episode = {int(g): v[0] for g, v in row["snap"].items()}
                moves = {int(g): list(v[1]) for g, v in row["snap"].items()}
                pending = None
            elif "a" in row:
                pending = dict(zip(row["a"], row["p"]))
            else:
                for g, pick in (pending or {}).items():
                    moves.setdefault(g, []).append(pick)
                for g in row["f"]:
                    episode[g] = episode.get(g, 0) + 1
                    moves[g] = []
                pending = None
    return episode, moves, pending


def isolate(args, worker, journal):
    """Each game of the step that hung, replayed alone: the ones that hang again become cases."""
    episode, moves, pending = games_in_flight(journal)
    if not pending:
        return []
    found = []
    for g, pick in pending.items():
        case = dict(seed=worker["seed"], games=args.games, random_share=args.random_share, slot=g, episode=episode.get(g, 0), moves=moves.get(g, []), pick=pick, agent=AGENTS[g % len(AGENTS)])
        path = os.path.join(args.out, f"case-{worker['seed']}-{g}.json")
        with open(path, "w", encoding="utf8") as f:
            json.dump(case, f)
        cmd = [sys.executable, "-m", "rift.stall_hunt", "replay", "--dll", args.dll or "", "--seed", str(worker["seed"]), "--games", str(args.games), "--random-share", str(args.random_share), "--case", path]
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=args.limit)
            seconds = json.loads(out.stdout.strip().splitlines()[-1])["seconds"] if out.returncode == 0 and out.stdout.strip() else None
        except subprocess.TimeoutExpired:
            seconds = None
        if seconds is None or seconds > args.limit / 2:
            found.append(path)
            print(f"  case: worker seed {worker['seed']} slot {g}, episode {episode.get(g, 0)}, {len(moves.get(g, []))} moves, hangs again ({'over ' + str(args.limit) + ' s' if seconds is None else f'{seconds:.1f} s'}): {path}", flush=True)
        else:
            os.remove(path)
            state = path.replace(".json", "-state.json")
            if os.path.exists(state):
                os.remove(state)
    return found


def rss_mb(pid):
    try:
        import psutil

        return psutil.Process(pid).memory_info().rss / 2**20
    except Exception:
        return 0.0


def hunt(args):
    os.makedirs(args.out, exist_ok=True)
    deadline = time.time() + args.hours * 3600
    next_seed = args.seed
    workers, cases = [], []

    def start():
        nonlocal next_seed
        journal = os.path.join(args.out, f"journal-{next_seed}.jsonl")
        cmd = [sys.executable, "-m", "rift.stall_hunt", "child", "--dll", args.dll or "", "--seed", str(next_seed), "--games", str(args.games), "--threads", str(args.threads), "--random-share", str(args.random_share), "--journal", journal]
        proc = subprocess.Popen(cmd)
        workers.append(dict(proc=proc, seed=next_seed, journal=journal, started=time.time()))
        next_seed += 1

    for _ in range(args.workers):
        start()
    last_report = time.time()
    while time.time() < deadline:
        time.sleep(2)
        for w in list(workers):
            mtime = os.path.getmtime(w["journal"]) if os.path.exists(w["journal"]) else w["started"]
            stale = time.time() - mtime
            big = rss_mb(w["proc"].pid) > args.max_mb
            dead = w["proc"].poll() is not None
            if stale > args.limit or big or dead:
                w["proc"].kill()
                w["proc"].wait()
                workers.remove(w)
                why = "exited" if dead else (f"memory over {args.max_mb} MB" if big else f"no step for {stale:.0f} s")
                print(f"worker seed {w['seed']}: {why}; isolating its last step", flush=True)
                if os.path.exists(w["journal"]):
                    cases += isolate(args, w, w["journal"])
                start()
        if time.time() - last_report > 600:
            last_report = time.time()
            slow = 0
            for name in os.listdir(args.out):
                if name.startswith("slow-"):
                    with open(os.path.join(args.out, name), encoding="utf8") as f:
                        slow += sum(1 for _ in f)
            print(f"{time.strftime('%H:%M:%S')}: {len(workers)} workers, {len(cases)} cases, {slow} steps over 5 s so far", flush=True)
    for w in workers:
        w["proc"].kill()
    print(f"done: {len(cases)} cases: {cases}", flush=True)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("mode", nargs="?", default="hunt", choices=["hunt", "child", "replay"])
    ap.add_argument("--dll", default=None)
    ap.add_argument("--out", default="../runs/stall-hunt")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--games", type=int, default=64, help="games a worker plays at once")
    ap.add_argument("--threads", type=int, default=3, help="engine threads a worker")
    ap.add_argument("--random-share", type=float, default=0.5)
    ap.add_argument("--limit", type=float, default=60.0, help="seconds a step may take")
    ap.add_argument("--max-mb", type=float, default=6000.0, help="a worker's memory past this counts as a hang")
    ap.add_argument("--hours", type=float, default=6.0)
    ap.add_argument("--seed", type=int, default=9_100_000)
    ap.add_argument("--steps", type=int, default=0)
    ap.add_argument("--journal", default=None)
    ap.add_argument("--case", default=None)
    args = ap.parse_args(argv)
    if args.dll == "":
        args.dll = None
    {"hunt": hunt, "child": child, "replay": replay}[args.mode](args)


if __name__ == "__main__":
    main()
