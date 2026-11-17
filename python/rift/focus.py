"""Focus list (plan B, run 5): the decks a training run deals more of, weighted by how badly the network plays them.

    cd python
    python -m rift.focus --results ../decks/focus-2026-11-17/pilot-check --control vex \
        --decks ezreal=../decks/tournament/runes-rift-open-26-2nd-prodigal-explorer.json ... \
        --out ../decks/focus-2026-11-17/decks.txt

Why. The pilot check (`rift.pilot_check`, plan/STATUS.md) measures, deck by deck, what a short spell of training on
that deck adds to its rate. A control the network already plays well gives what the extra training adds to any deck;
a deck's lift is its gain above the control's. A deck is written to the list once for every `--step` points of lift
(rounded, at least once if its lift is above 0), so `builder.found=<the list>` with `env.deck_sampling.builder` deals
the worst-played decks most (`deck_finder.FoundDecks` deals the list's lines evenly, so a repeat is a weight).
"""
import argparse
import json
import os


def lifts(results, control):
    """Each deck's gain above the control's, in points: `results` maps a name to a pilot check's output."""
    base = 100 * results[control]["diff"] if control else 0.0
    return {name: 100 * r["diff"] - base for name, r in results.items() if name != control}


def copies(lift, step):
    return 0 if lift <= 0 else max(1, round(lift / step))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--results", required=True, help="a folder of pilot check outputs, <name>.json")
    ap.add_argument("--decks", nargs="+", required=True, help="name=path for each deck, the paths as the list holds them (from python/)")
    ap.add_argument("--control", default=None, help="the name of the control deck, left off the list")
    ap.add_argument("--step", type=float, default=2.5, help="points of lift for each copy on the list")
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    paths = dict(entry.split("=", 1) for entry in args.decks)
    results = {}
    for name in list(paths) + ([args.control] if args.control else []):
        with open(os.path.join(args.results, f"{name}.json"), encoding="utf8") as f:
            results[name] = json.load(f)
    lines = []
    for name, lift in sorted(lifts(results, args.control).items(), key=lambda kv: -kv[1]):
        n = copies(lift, args.step)
        print(f"{name}: base {100 * results[name]['base']:.1f}%, lift {lift:+.1f}, {n} on the list")
        lines += [paths[name]] * n
    if not lines:
        raise SystemExit("no deck has a lift above the control's")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
    return lines


if __name__ == "__main__":
    main()
