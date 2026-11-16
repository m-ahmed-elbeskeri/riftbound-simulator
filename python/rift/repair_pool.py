"""Every tournament list that holds a banned card, repaired by rule, as a labelled stand-in in the pool.

    python -m rift.repair_pool [--bans 2026-11-23] [--dll path]

The lists in `decks/tournament` (and its `community` and `pre-radiance` folders) stay as they were played; those
that hold a card of the update are `illegal` in the manifest. This writes each of them repaired by `rift.bans`'s rule
to `decks/tournament/repaired/<id>-repaired.json`, where `rb-deck-pool` takes them into `train` and `heldout`. A
repaired file keeps its list's provenance (event, placing, player, tier, field) and says what was repaired:
`repaired` (the update) and `changes` (what the repair did). The card weights a repair follows are those of every
tournament list as it was played, as when `decks/postban-2026-11-23/` was written, so the same list gets the same
repair there and here. A list with no legal repair is left out and printed.
"""
import argparse
import glob
import json
import os
import sys

from .bans import banned_in, repair, resolve

REPOSITORY = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FOLDERS = (("decks/tournament", ""), ("decks/tournament/community", "community-"), ("decks/tournament/pre-radiance", "pre-radiance-"))
OUT = "decks/tournament/repaired"
#: What a pool file carries besides the deck: kept as it was.
DECK_KEYS = ("legend", "champion", "battlefields", "runes", "main", "sideboard", "extraLegends")


def played():
    """(id, path, list) for every list of the tournament folders, as it was played."""
    rows = []
    for folder, prefix in FOLDERS:
        for path in sorted(glob.glob(os.path.join(REPOSITORY, folder, "*.json"))):
            with open(path, encoding="utf8") as f:
                rows.append((prefix + os.path.basename(path)[: -len(".json")], path, json.load(f)))
    return rows


def main(argv=None):
    from .env import load_rb_py

    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--bans", default="2026-11-23")
    ap.add_argument("--dll", default=None)
    args = ap.parse_args(sys.argv[1:] if argv is None else argv)
    rb = load_rb_py(args.dll)
    exclude = resolve(args.bans)
    rows = played()
    lists = [{k: d[k] for k in DECK_KEYS if k in d} for _, _, d in rows]
    out = os.path.join(REPOSITORY, OUT)
    os.makedirs(out, exist_ok=True)
    for old in glob.glob(os.path.join(out, "*.json")):
        os.remove(old)
    written, failed = 0, []
    for ident, path, source in rows:
        spec = {k: source[k] for k in ("name",) + DECK_KEYS if k in source}
        if not banned_in(spec, exclude):
            continue
        fixed, changes = repair(spec, rb, lists, exclude)
        if fixed is None:
            failed.append(f"{ident}: {'; '.join(changes)}")
            continue
        deck = {k: v for k, v in source.items() if k not in DECK_KEYS}
        deck.update(fixed)
        deck["name"] = f"{source.get('name', ident)} (repaired for the {args.bans} bans)"
        deck["repaired"] = args.bans
        deck["changes"] = changes
        deck["played"] = os.path.relpath(path, REPOSITORY).replace(os.sep, "/")
        with open(os.path.join(out, f"{ident}-repaired.json"), "w", encoding="utf8", newline="\n") as f:
            f.write(json.dumps(deck, indent=2, ensure_ascii=False) + "\n")
        written += 1
    print(f"{written} lists repaired to {OUT}; {len(failed)} with no legal repair")
    for line in failed:
        print("  " + line)


if __name__ == "__main__":
    main()
