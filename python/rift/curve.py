"""A run's learning curve from its log, as a table:

    python -m rift.curve runs/ppo/<run>/log.jsonl

Each line of the win-rate table is one evaluation pass against one opponent: argmax and
sampled, per deck set, then as the first seat / the second seat. Then every so many
updates: wall-clock, games, value head, hidden cards, entropy, memory.
"""
import argparse
import json


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("log")
    ap.add_argument("--every", type=int, default=25)
    args = ap.parse_args()
    updates, passes = {}, {}
    with open(args.log, encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            if row["type"] == "update":
                updates[row["update"]] = row
            elif row["type"] == "eval":
                passes[row["update"]] = row
    print("update  minutes  opponent deck mode: win (95% interval) p1 / p2, decisions")
    for update, row in sorted(passes.items()):
        minutes = updates.get(update, {}).get("seconds_total", 0) / 60
        for key in sorted(row):
            if key.endswith("_win_rate"):
                tag = key[: -len("_win_rate")]
                print(f"{update:6}  {minutes:7.1f}  {tag}: {row[key]:.3f} ({row[f'{tag}_ci_low']:.3f}, {row[f'{tag}_ci_high']:.3f}) {row[f'{tag}_p1']:.3f} / {row[f'{tag}_p2']:.3f}, {row[f'{tag}_decisions']:.0f}")
    print()
    print("update  minutes   games  games/s  value acc  explained  hidden acc  entropy  kl  turns  gpu MB  private MB  free MB")
    last = max(updates) if updates else 0
    for update, row in sorted(updates.items()):
        if update % args.every == 0 or update == last:
            print(f"{update:6}  {row['seconds_total'] / 60:7.1f}  {row['games_total']:6}  {row['games_per_second']:7.1f}  {row.get('value_accuracy') or 0:9.3f}  {row.get('explained_variance') or 0:9.3f}  {row.get('hidden_accuracy', 0):10.3f}  {row.get('entropy_choices', 0):7.3f}  {row.get('approx_kl', 0):.4f}  {row.get('game_turns') or 0:5.1f}  {row.get('gpu_peak_mb', 0):6.0f}  {row.get('ram_private_mb', 0):10.0f}  {row.get('ram_free_mb', 0):7.0f}")


if __name__ == "__main__":
    main()
