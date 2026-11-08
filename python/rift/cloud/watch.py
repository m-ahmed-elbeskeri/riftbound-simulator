"""What the hands-off cloud job (`pipeline.sh`) reads off a training run's `log.jsonl`: whether to
keep training, and a short summary to push home. From the repository root:

    python -m rift.cloud.watch verdict runs/ppo/cloud --started 1794016886 --hours 24
    python -m rift.cloud.watch summary runs/ppo/cloud --out runs/cloud-results/summary.md

`verdict` prints `go` or `stop: <why>` and exits 0 or 3. It stops only on the time budget or on a
run going bad, the way b8-2026-11-06 did (plan/STATUS.md, 2026-11-07): whether another day of
training is worth paying for is decided by people, from the summary, not here.
"""
import argparse
import json
import os
import sys
import time

#: Updates looked back over for trouble.
RECENT = 10
#: A run is going bad when this many of its last `RECENT` updates had skipped steps, a floored
#: loss scale or a loss that was not finite. One such update can be a fluke; the 2026-11-06 run
#: had them in 13 of its updates 36 to 50, and froze.
BAD_UPDATES = 5
#: A run has stopped learning when its last `RECENT` gradient norms are all under this share of
#: the median over its first `EARLY` updates. The frozen run fell from about 0.6 to 0.001; a
#: healthy one rose from 0.66 to 1.14.
FROZEN_SHARE = 0.02
EARLY = 20
SETS = ("proper", "exam")


def read_log(run_dir):
    """The log's rows, `type` update or eval. A line cut short by a crash is skipped."""
    rows = []
    path = os.path.join(run_dir, "log.jsonl")
    if not os.path.exists(path):
        return rows
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
    return rows


def troubled(row):
    """Whether an update row shows the loss or its scale going wrong (`ppo.update`)."""
    return any(row.get(name) for name in ("skipped_steps", "nonfinite_chunks", "loss_scale_floored"))


def verdict(rows, started, hours, now=None):
    """("go", "") or ("stop", why): past `hours` since `started`, or too many troubled updates."""
    now = time.time() if now is None else now
    if hours is not None and now - started >= hours * 3600:
        return "stop", f"the {hours:g}-hour budget is used"
    updates = [r for r in rows if r.get("type") == "update"]
    recent = updates[-RECENT:]
    bad = sum(troubled(r) for r in recent)
    if bad >= BAD_UPDATES:
        return "stop", f"{bad} of the last {len(recent)} updates had skipped steps or a floored loss scale"
    early = sorted(r["grad_norm"] for r in updates[:EARLY] if isinstance(r.get("grad_norm"), (int, float)))
    late = [r.get("grad_norm") for r in recent]
    if len(early) >= EARLY and len(updates) >= EARLY + RECENT:
        floor = FROZEN_SHARE * early[len(early) // 2]
        if all(not isinstance(g, (int, float)) or g < floor for g in late):
            return "stop", f"the network has stopped learning: the last {len(late)} gradient norms are under {floor:.2g}"
    return "go", ""


def evals(rows):
    """Each evaluation against the benchmark: (update, {set: (rate, low, high)})."""
    out = []
    for r in rows:
        if r.get("type") != "eval":
            continue
        found = {s: (r[f"benchmark_{s}_greedy_win_rate"], r[f"benchmark_{s}_greedy_ci_low"], r[f"benchmark_{s}_greedy_ci_high"]) for s in SETS if r.get(f"benchmark_{s}_greedy_win_rate") is not None}
        if found:
            out.append((r["update"], found))
    return out


def read_league(path):
    """The league loop's rounds (`pipeline.sh`, `rift.exploit record`), one JSON line each."""
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                out.append(json.loads(line))
            except ValueError:
                continue
    return out


def league_table(rows, rounds):
    """Each exploiter: what it was trained against, how far it got, and the main network's win rate against
    it as of its log's last update (`league_<name>_win_rate`): what the league is for."""
    updates = [r for r in rows if r.get("type") == "update"]
    last = updates[-1] if updates else {}
    lines = ["| Exploiter | Against main's update | Its updates | Its win rate against main | Stopped | Main against it now |", "|---|---:|---:|---:|---|---:|"]
    for r in rounds:
        theirs = r.get("target_win_rate")
        ours = last.get(f"league_{r.get('name')}_win_rate")
        lines.append(f"| {r.get('name')} | {r.get('main_update')} | {r.get('updates')} | {'n/a' if theirs is None else f'{theirs:.1%}'} | {r.get('reason')} | {'not played yet' if ours is None else f'{ours:.1%}'} |")
    return lines + [""]


def summary(rows, started=None, now=None, league=None):
    """A page in Markdown: where the run is, how healthy, and every evaluation so far. With `league`, the
    league loop's rounds, a table of its exploiters."""
    now = time.time() if now is None else now
    updates = [r for r in rows if r.get("type") == "update"]
    lines = ["# Cloud training run", ""]
    if started is not None:
        lines.append(f"Running for {(now - started) / 3600:.1f} hours. Written {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(now))}.")
        lines.append("")
    if not updates:
        lines.append("No update yet.")
        return "\n".join(lines) + "\n"
    last = updates[-1]
    recent = updates[-RECENT:]
    norm = last.get("grad_norm")
    lines += [
        f"**Update {last['update']}.** Loss scale {last.get('loss_scale', 'n/a')}, gradient norm "
        f"{'n/a' if norm is None else f'{norm:.3g}'}, troubled updates in the last {len(recent)}: {sum(troubled(r) for r in recent)}.",
        "",
    ]
    times = [r["time"] for r in recent if isinstance(r.get("time"), (int, float))]
    if len(times) > 1:
        lines += [f"About {(times[-1] - times[0]) / (len(times) - 1) / 60:.1f} minutes an update lately.", ""]
    found = evals(rows)
    if found:
        lines += ["| Update | " + " | ".join(f"Against benchmark, {s}" for s in SETS) + " |", "|---:|" + "---:|" * len(SETS)]
        for update, sets in found:
            cells = [f"{sets[s][0]:.1%} ({sets[s][1]:.1%} to {sets[s][2]:.1%})" if s in sets else "" for s in SETS]
            lines.append(f"| {update} | " + " | ".join(cells) + " |")
        lines.append("")
    if league:
        lines += ["## Exploiters", ""] + league_table(rows, league)
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", choices=["verdict", "summary"])
    ap.add_argument("run_dir")
    ap.add_argument("--started", type=float, default=None, help="when the job started, unix seconds")
    ap.add_argument("--hours", type=float, default=None, help="the time budget, from --started")
    ap.add_argument("--out", default=None)
    ap.add_argument("--league", default=None, help="the league loop's rounds, runs/cloud-job/league.jsonl, for the summary")
    args = ap.parse_args(argv)
    rows = read_log(args.run_dir)
    if args.what == "verdict":
        decision, why = verdict(rows, args.started or time.time(), args.hours)
        print(decision if decision == "go" else f"stop: {why}")
        return 0 if decision == "go" else 3
    text = summary(rows, args.started, league=read_league(args.league) if args.league else None)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
