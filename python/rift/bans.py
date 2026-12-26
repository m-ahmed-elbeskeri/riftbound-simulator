"""Ban list updates by date, and a deck repaired to meet them.

    python -m rift.bans --bans 2026-11-23 --out ../decks/postban-2026-11-23

The engine's ban list (`BANNED_CARDS`, engine/src/deck.ts and rb-engine's deck.rs) is the one in force. Riot's
Radiance update bans eight cards and two battlefields in Standard from 2026-11-23 ("Radiance Ban List Updates
(Effective November 23, 2026)", playriftbound.com, 2026-11-13), and **the engine holds it since 2026-11-15**:
`BuildSpace` never offers those cards and `validate_deck_json` reports `bannedCard` for them. `UPDATES` keeps the
update by date all the same: `--exclude 2026-11-23` still names it (valid and harmless, the engine excludes them
already), and the repair below is the rule every built-in deck was mended by when the engine took the update
(`engine/src/decks/index.ts`, `decks/proper`, `decks/evolved`, `decks/exam`). An update announced but not in the
engine yet goes in `UPDATES` the same way, and a search names it with `--exclude` until the engine holds it.

Since the engine holds the update, the pool's `train` and `heldout` (`decks/pool/manifest.json`) keep only the lists
still legal; the rest are under `illegal`. Run again now, this writes the field from those lists, with nothing left to
repair, and weighs repairs by them alone. `decks/postban-2026-11-23/` was written before, from every tournament list
as it was played, and stays the field after the bans.

**A repair** is what a player who must take the banned cards out might do, by rule and not by search: a banned
champion becomes the Legend's legal champion played most in the tournament lists; each banned main deck copy is
replaced, first by a card from the deck's own sideboard (the player's own next choices, moved from the sideboard
to the main deck), then by the legal card the tournament lists play most for that Legend (three for each list of
the Legend, one for each other list, as `deck_search.Proposer` weighs them); a banned battlefield becomes the one
the Legend's lists play most; banned sideboard cards are dropped. Every repaired deck is checked with
`rb_py.validate_deck_json`. A repair is a start, not an answer: the deck search improves it from there.

`--since 2026-11-14` writes the field from the events played under the bans instead (Runes & Rift Open 26 ran them
early, on 2026-11-14): each Legend's best list from those events where it has one, else its best list of all (a
repaired stand-in where the bans hit it), weighted by those events' field lists alone, so a Legend no one has placed
with since weighs 0. That is `decks/postban-2026-12-26/`, the play page's post-ban list.

`--out` gets each deck of `--decks` (one tournament list per Legend by default), repaired or as it was,
`decks.txt` (the files, comma-separated, as `rift.meta matrix --decks` and `rift.deck_search --field` take them,
from `python/`), `weights.json` (each deck's share of the field: its Legend's share of the tournaments' field
lists, `meta.observed_shares`) and `README.md` saying what each repair changed.
"""
import argparse
import json
import os
from collections import Counter

#: Each update: the date it takes effect, and the card ids it bans in Standard (main deck, champion,
#: sideboard and battlefields alike).
UPDATES = {
    "2026-11-23": (
        "riven-broken-blade",
        "zhonyas-hourglass",
        "stellacorn-herder",
        "nocturne-horrifying",
        "rhasa-the-sunderer",
        "brynhir-thundersong",
        "dazzling-aurora",
        "baited-hook",
        "emperors-dais",
        "star-spring",
    ),
}


def resolve(spec):
    """`--exclude`: an update's date (`2026-11-23`, or `bans-2026-11-23`), card ids, or both, comma-separated."""
    out = set()
    for item in (spec or "").split(","):
        item = item.strip()
        if not item:
            continue
        key = item[len("bans-"):] if item.startswith("bans-") else item
        if key in UPDATES:
            out |= set(UPDATES[key])
        else:
            out.add(item)
    return frozenset(out)


def banned_in(spec, exclude):
    """The excluded cards a deck holds, anywhere in it."""
    held = set(spec.get("main", {})) | set(spec.get("sideboard") or {}) | set(spec.get("battlefields") or [])
    if spec.get("champion"):
        held.add(spec["champion"])
    return sorted(held & set(exclude))


def card_weights(legend, lists):
    """How often the tournament lists play each card, as `deck_search.Proposer` weighs them, and each
    battlefield by the lists of this Legend."""
    main, fields = Counter(), Counter()
    for deck in lists:
        mine = deck.get("legend") == legend
        for card in deck.get("main", {}):
            main[card] += 3.0 if mine else 1.0
        if mine:
            for b in deck.get("battlefields") or []:
                fields[b] += 1.0
    return main, fields


def repair(spec, rb, lists, exclude):
    """`spec` without the excluded cards, by the rule above: (deck, changes), or (None, why) if no legal
    repair was found."""
    exclude = set(exclude)
    if not banned_in(spec, exclude):
        return spec, []
    space = rb.BuildSpace(spec["legend"])
    weight, field_weight = card_weights(spec["legend"], lists)
    deck = json.loads(json.dumps(spec))
    main = Counter(deck.get("main", {}))
    side = Counter(deck.get("sideboard") or {})
    changes = []

    # Slots to fill: the banned copies, and a banned champion's copy when its replacement is already at three.
    missing = 0
    champion = deck.get("champion")
    if champion in exclude:
        options = [c for c in space.champions if c not in exclude]
        if not options:
            return None, [f"no legal champion for {spec['legend']}"]
        new = max(options, key=lambda c: (weight.get(c, 0.0), -options.index(c)))
        deck["champion"] = new
        if main.get(champion):
            main[champion] -= 1
        if main.get(new, 0) < 3:
            main[new] += 1
        else:
            missing += 1
        changes.append(f"champion {champion} to {new}")

    # The banned copies out (a banned champion's own copy has already become the new champion).
    for card in sorted(c for c in main if c in exclude):
        n = main.pop(card)
        if n:
            missing += n
            changes.append(f"-{n} {card}")
    for card in sorted(c for c in side if c in exclude):
        changes.append(f"-{side.pop(card)} {card} (sideboard)")

    legal = [c for c in space.main if c not in exclude]

    def named_count(card):
        return main.get(card, 0)

    added = Counter()
    for _ in range(missing):
        # The deck's own sideboard first (a card moves to the main deck), then the lists' favourites.
        from_side = [c for c in legal if side.get(c, 0) > 0 and named_count(c) < 3]
        if from_side:
            card = max(from_side, key=lambda c: (side[c], weight.get(c, 0.0)))
            side[card] -= 1
            if not side[card]:
                del side[card]
        else:
            pool = [c for c in legal if named_count(c) < 3 and weight.get(c, 0.0) > 0]
            if not pool:
                pool = [c for c in legal if named_count(c) < 3]
            if not pool:
                return None, changes + ["nothing left to add"]
            card = max(pool, key=lambda c: (weight.get(c, 0.0), -legal.index(c)))
        main[card] += 1
        added[card] += 1
    for card, n in sorted(added.items()):
        changes.append(f"+{n} {card}")

    held = list(deck.get("battlefields") or [])
    for i, b in enumerate(held):
        if b in exclude:
            options = [x for x in space.battlefields if x not in exclude and x not in held]
            if not options:
                return None, changes + ["no battlefield left"]
            new = max(options, key=lambda x: (field_weight.get(x, 0.0), -options.index(x)))
            held[i] = new
            changes.append(f"battlefield {b} to {new}")
    deck["battlefields"] = held
    deck["main"] = dict(main)
    if "sideboard" in deck:
        deck["sideboard"] = dict(side)
    from .deck_search import canonical

    problems = list(rb.validate_deck_json(canonical(deck)))
    if problems:
        return None, changes + [f"not legal: {problems}"]
    return deck, changes


def rank(matrix_path, nash_path=None):
    """{deck id: {rank, rate, half, nash, note}} from a matrix of the field after the bans, best first."""
    from . import meta

    matrix, data = meta.load_matrix(matrix_path)
    rates, half = meta.versus_others(matrix)
    nash = {}
    if nash_path and os.path.exists(nash_path):
        with open(nash_path, encoding="utf8") as f:
            nash = {row["id"]: row["weight"] for row in json.load(f)["decks"]}
    kind = "best of three" if data.get("kind") == "match" else "single games"
    out = {}
    for place, k in enumerate(sorted(range(len(matrix.ids)), key=lambda k: -rates[k]), start=1):
        deck = matrix.ids[k]
        note = f"{100 * rates[k]:.0f}% against the field after the bans ({kind}, +-{100 * half[k]:.0f})"
        if nash.get(deck, 0) > 0.005:
            note += f" · {100 * nash[deck]:.0f}% of the equilibrium"
        out[deck] = dict(rank=place, rate=float(rates[k]), half=float(half[k]), nash=float(nash.get(deck, 0.0)), note=note)
    return out


def rank_main(argv):
    ap = argparse.ArgumentParser(description="rank the field after the bans by a matrix played on it")
    ap.add_argument("--matrix", required=True)
    ap.add_argument("--nash", default=None, help="the matrix's nash.json, for each deck's weight in the equilibrium")
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    ranking = rank(args.matrix, args.nash)
    with open(args.out, "w", encoding="utf8") as f:
        json.dump(ranking, f, indent=1)
    for deck, row in sorted(ranking.items(), key=lambda kv: kv[1]["rank"])[:10]:
        print(f"{row['rank']:>2}. {deck}: {row['note']}")


def main(argv=None):
    import sys

    argv = sys.argv[1:] if argv is None else argv
    if argv and argv[0] == "rank":
        return rank_main(argv[1:])
    from . import meta
    from .env import load_rb_py

    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--bans", default="2026-11-23", help="as deck_search's --exclude: an update's date and/or card ids")
    ap.add_argument("--decks", default="tournament", help="as rift.meta matrix's --decks")
    ap.add_argument("--out", required=True)
    ap.add_argument("--drop", default="", help="Legend ids to leave out (a Legend no repair should stand for)")
    ap.add_argument("--since", default=None, help="a date: each Legend's list from the events since, where it has one, and the weights from their field lists alone")
    ap.add_argument("--dll", default=None)
    args = ap.parse_args(argv)
    rb = load_rb_py(args.dll)
    exclude = resolve(args.bans)
    lists = [row["deck"] for row in meta.tournament_lists()[1]]
    decks = meta.field_decks(args.decks, rb, since=args.since)
    drop = {x for x in args.drop.split(",") if x}
    os.makedirs(args.out, exist_ok=True)
    written, notes = [], []
    for d in decks:
        if d["legend"] in drop:
            notes.append(f"- {d['name']} (`{d['id']}`): left out by `--drop`.")
            continue
        spec = json.loads(d["text"])
        fixed, changes = repair(spec, rb, lists, exclude)
        if fixed is None:
            notes.append(f"- {d['name']} (`{d['id']}`): no legal repair ({'; '.join(changes)}), left out.")
            continue
        name = d["id"] + ("-repaired" if changes else "")
        fixed = dict(fixed, name=(spec.get("name", d["id"]) + (" (repaired for the " + args.bans + " bans)" if changes else "")))
        path = os.path.join(args.out, name + ".json")
        with open(path, "w", encoding="utf8") as f:
            json.dump(fixed, f, indent=2)
        written.append((d, name, path))
        if changes:
            notes.append(f"- {d['name']} (`{d['id']}`): " + "; ".join(changes) + ".")
    shares = meta.observed_shares([d for d, _, _ in written], since=args.since)
    rel = os.path.relpath(args.out, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    with open(os.path.join(args.out, "decks.txt"), "w", encoding="utf8") as f:
        f.write(",".join(os.path.join(rel, name + ".json").replace(os.sep, "/") for _, name, _ in written))
    with open(os.path.join(args.out, "weights.json"), "w", encoding="utf8") as f:
        json.dump({name: float(s) for (_, name, _), s in zip(written, shares)}, f, indent=1)
    since = f" --since {args.since}" if args.since else ""
    lines = [
        f"# The field after the {args.bans} bans",
        "",
        f"`python -m rift.bans --bans {args.bans} --decks {args.decks}{since} --out {args.out}`: {len(written)} decks, one per Legend, "
        f"{sum(1 for _, n, _ in written if n.endswith('-repaired'))} of them repaired by rule (`rift/bans.py`). "
        "Banned: " + ", ".join(sorted(exclude)) + ".",
        "",
        (f"Each deck is its Legend's best list from the events on or after {args.since}, where it has one, else its best "
         f"list of all; its weight (`weights.json`) is its Legend's share of those events' field lists, and a Legend "
         f"with none since gets 0." if args.since else
         "Each deck's weight (`weights.json`) is its Legend's share of the tournaments' field lists before the bans: "
         "a guess that players keep their Legend, with what the bans left it."),
        "",
        "## Repairs",
        "",
        *(notes or ["Nothing to repair."]),
        "",
    ]
    with open(os.path.join(args.out, "README.md"), "w", encoding="utf8") as f:
        f.write("\n".join(lines))
    print(f"{len(written)} decks to {args.out}; {len(notes)} notes")


if __name__ == "__main__":
    main()
