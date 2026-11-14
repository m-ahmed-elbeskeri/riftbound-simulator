"""What the hands-off cloud job (`pipeline.sh`) reads off a training run's `log.jsonl`: whether to
keep training, and a short summary to push home. From the repository root:

    python -m rift.cloud.watch verdict runs/ppo/cloud --started 1794016886 --hours 24
    python -m rift.cloud.watch verdict runs/ppo/cloud --started 1794016886 --hours 24 --launched 1794020000 --stall-minutes 60
    python -m rift.cloud.watch reached runs/ppo/cloud
    python -m rift.cloud.watch summary runs/ppo/cloud --out runs/cloud-results/summary.md

`verdict` prints `go`, `stop: <why>` or `stall: <why>` and exits 0, 3 or 4. It stops only on the time
budget or on a run going bad, the way b8-2026-11-06 did (plan/STATUS.md, 2026-11-07): whether another
day of training is worth paying for is decided by people, from the summary, not here. A stall is a
trainer that has written nothing to its log for `--stall-minutes` since it was `--launched`, which the
job kills and resumes. `reached` prints the newest update in the log, what the job's crash rule counts
as progress.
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
#: The deck sets an evaluation may have; a table shows proper and exam always, and held-out once an evaluation has
#: it: the real lists the network never trains on, which plan C7b's guard measures once the deck builder deals decks.
SETS = ("proper", "exam", "heldout")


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


def reached(rows):
    """The newest update the log has, 0 for none. The cloud job's crash rule forgives a crash once training
    has gone past the update it had reached before that start; updates replayed from a checkpoint do not."""
    return max((r["update"] for r in rows if r.get("type") == "update" and isinstance(r.get("update"), int)), default=0)


def quiet_minutes(rows, launched, now):
    """Minutes since the trainer started at `launched` or last wrote a row, whichever is later."""
    times = [r["time"] for r in rows if isinstance(r.get("time"), (int, float))]
    return (now - max([launched] + times)) / 60


def verdict(rows, started, hours, now=None, launched=None, stall_minutes=None):
    """("go", "") or ("stop", why): past `hours` since `started`, or too many troubled updates. With `launched`
    and `stall_minutes`, ("stall", why) first, when nothing has been written for that long: a stalled trainer
    cannot answer a stop. On 2026-11-09 one wrote nothing for 3 hours 14 minutes before the kernel killed it
    for memory; its updates took about 3 minutes, evaluations about 7."""
    now = time.time() if now is None else now
    if stall_minutes and launched is not None:
        quiet = quiet_minutes(rows, launched, now)
        if quiet >= stall_minutes:
            return "stall", f"the trainer has written nothing to its log for {quiet:.1f} minutes"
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


#: What the summary shows of the match decisions' training (`ppo.update`), from an update row: label, field, format.
#: The KL is k3 (`ppo.kl_rows`), never negative; a match row's log-ratio is capped at 20 for it, so it can read e^20.
MATCH_HEALTH = (
    ("KL, game rows", "approx_kl", ".4f"),
    ("KL, match rows", "match_approx_kl", ".3g"),
    ("KL, battlefield", "match_approx_kl_battlefield", ".3g"),
    ("KL, turn order", "match_approx_kl_order", ".3g"),
    ("KL, sideboard", "match_approx_kl_sideboard", ".3g"),
    ("Entropy, battlefield (nats)", "match_entropy_battlefield", ".3f"),
    ("Entropy, turn order", "match_entropy_order", ".3f"),
    ("Entropy, sideboard", "match_entropy_sideboard", ".3f"),
    ("Largest log-ratio", "match_log_ratio_max", ".1f"),
    ("Clip fraction", "match_clip_fraction", ".3f"),
    ("Match value accuracy", "match_value_accuracy", ".3f"),
)


def gates(rows):
    """Each evaluation of the match decisions (`eval.match_deals`: the network's own against random ones), as
    (update, {set: (rate, low, high)})."""
    out = []
    for r in rows:
        if r.get("type") != "eval":
            continue
        found = {s: (r[f"gate_{s}_win_rate"], r[f"gate_{s}_ci_low"], r[f"gate_{s}_ci_high"]) for s in SETS if r.get(f"gate_{s}_win_rate") is not None}
        if found:
            out.append((r["update"], found))
    return out


def match_health(rows):
    """The match decisions (plan B8): their KL, entropy, largest log-ratio and the rest at the last update and over the
    last `RECENT`, and every gate evaluation. No lines for a run without them."""
    updates = [r for r in rows if r.get("type") == "update"]
    recent = updates[-RECENT:]
    shown = [entry for entry in MATCH_HEALTH if any(isinstance(r.get(entry[1]), (int, float)) for r in recent)]
    # The game rows' KL, beside the match rows' for scale, only in a run that has match rows.
    if all(key == "approx_kl" for _, key, _ in shown):
        shown = []
    found = gates(rows)
    if not shown and not found:
        return []
    lines = ["## Match decisions", ""]
    if shown:
        lines += [f"| | Update {updates[-1]['update']} | Mean of the last {len(recent)} |", "|---|---:|---:|"]
        for label, key, form in shown:
            values = [r[key] for r in recent if isinstance(r.get(key), (int, float))]
            last = updates[-1].get(key)
            lines.append(f"| {label} | {'n/a' if not isinstance(last, (int, float)) else format(last, form)} | {format(sum(values) / len(values), form)} |")
        lines.append("")
    if found:
        lines += ["Against random match decisions (the gate):", ""] + eval_table(found, "Gate")
    return lines


def eval_table(found, label):
    """(update, {set: (rate, low, high)}) rows as a table: proper and exam, as always, and held-out once some row
    has it."""
    sets_shown = [s for s in SETS if s != "heldout" or any(s in sets for _, sets in found)]
    lines = ["| Update | " + " | ".join(f"{label}, {s}" for s in sets_shown) + " |", "|---:|" + "---:|" * len(sets_shown)]
    for update, sets in found:
        cells = [f"{sets[s][0]:.1%} ({sets[s][1]:.1%} to {sets[s][2]:.1%})" if s in sets else "" for s in sets_shown]
        lines.append(f"| {update} | " + " | ".join(cells) + " |")
    return lines + [""]


#: What the summary shows of the deck builder in training (plan C7b, `rift.builder_train`): label, field, format.
BUILDER_HEALTH = (
    ("Share of games with a built deck", "builder_game_share", ".3f"),
    ("Counted games (self-play)", "builder_counted_games", ".0f"),
    ("Decks scored, mean score", "builder_score_mean", "+.3f"),
    ("Decks scored, best score", "builder_score_best", "+.3f"),
    ("Builder loss", "builder_loss", ".4f"),
    ("Builder entropy (nats a step)", "builder_entropy", ".3f"),
    ("KL from the warm start (nats a deck)", "builder_kl_warm_deck", ".3f"),
    ("KL from the sampled builder (k3, a step)", "builder_approx_kl", ".4f"),
    ("Builder clip fraction", "builder_clip_fraction", ".3f"),
    ("Share of scores' spread the Legend explains", "builder_legend_explained", ".2f"),
)


def builder_health(rows):
    """The deck builder (plan C7b): its share of games, scores and learning at the last update that has each and over
    the last `RECENT`, with how many decks it has scored and how often it has learnt. No lines for a run without it."""
    updates = [r for r in rows if r.get("type") == "update"]
    with_builder = [r for r in updates if "builder_game_share" in r]
    if not with_builder:
        return []
    recent = with_builder[-RECENT:]
    last = with_builder[-1]
    lines = ["## Deck builder", "", f"{last.get('builder_scored_total', 0)} decks scored, {last.get('builder_updates', 0)} updates of the builder; the best are in the run's `builder/best/`.", ""]
    lines += [f"| | Latest | Mean of the last {len(recent)} updates |", "|---|---:|---:|"]
    for label, key, form in BUILDER_HEALTH:
        values = [r[key] for r in recent if isinstance(r.get(key), (int, float))]
        latest = next((r[key] for r in reversed(with_builder) if isinstance(r.get(key), (int, float))), None)
        if latest is None:
            continue
        mean = format(sum(values) / len(values), form) if values else "n/a"
        lines.append(f"| {label} | {format(latest, form)} | {mean} |")
    return lines + [""]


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
    """A page in Markdown: where the run is, how healthy, every evaluation so far, and how the match decisions
    train (`match_health`) in a run that has them. With `league`, the league loop's rounds, a table of its
    exploiters."""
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
        lines += eval_table(found, "Against benchmark")
    lines += match_health(rows)
    lines += builder_health(rows)
    if league:
        lines += ["## Exploiters", ""] + league_table(rows, league)
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", choices=["verdict", "reached", "summary"])
    ap.add_argument("run_dir")
    ap.add_argument("--started", type=float, default=None, help="when the job started, unix seconds")
    ap.add_argument("--hours", type=float, default=None, help="the time budget, from --started")
    ap.add_argument("--out", default=None)
    ap.add_argument("--league", default=None, help="the league loop's rounds, runs/cloud-job/league.jsonl, for the summary")
    ap.add_argument("--launched", type=float, default=None, help="when this trainer process started, unix seconds, for --stall-minutes")
    ap.add_argument("--stall-minutes", type=float, default=None, help="a stall: nothing written to the log for this long; 0 never")
    args = ap.parse_args(argv)
    rows = read_log(args.run_dir)
    if args.what == "verdict":
        decision, why = verdict(rows, args.started or time.time(), args.hours, launched=args.launched, stall_minutes=args.stall_minutes)
        print(decision if decision == "go" else f"{decision}: {why}")
        return dict(go=0, stop=3, stall=4)[decision]
    if args.what == "reached":
        print(reached(rows))
        return 0
    text = summary(rows, args.started, league=read_league(args.league) if args.league else None)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
