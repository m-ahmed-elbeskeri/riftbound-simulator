# The field after the 2026-11-23 bans

`python -m rift.bans --bans 2026-11-23 --decks tournament --since 2026-11-14 --out ../decks/postban-2026-12-26`: 58 decks, one per Legend, 22 of them repaired by rule (`rift/bans.py`). Banned: baited-hook, brynhir-thundersong, dazzling-aurora, emperors-dais, nocturne-horrifying, rhasa-the-sunderer, riven-broken-blade, star-spring, stellacorn-herder, zhonyas-hourglass.

Each deck is its Legend's best list from the events on or after 2026-11-14, where it has one, else its best list of all; its weight (`weights.json`) is its Legend's share of those events' field lists, and a Legend with none since gets 0.

## Repairs

Nothing to repair.
