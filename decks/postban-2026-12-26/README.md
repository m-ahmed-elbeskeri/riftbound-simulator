# The field after the 2026-11-23 bans

`python -m rift.bans --bans 2026-11-23 --decks tournament --since 2026-11-14 --out ../decks/postban-2026-12-26`: 58 decks, one per Legend, 22 of them repaired by rule (`rift/bans.py`). Banned: baited-hook, brynhir-thundersong, dazzling-aurora, emperors-dais, nocturne-horrifying, rhasa-the-sunderer, riven-broken-blade, star-spring, stellacorn-herder, zhonyas-hourglass.

Each deck is its Legend's best list from the events on or after 2026-11-14, where it has one, else its best list of all; its weight (`weights.json`) is its Legend's share of those events' field lists, and a Legend with none since gets 0.

## Repairs

Nothing to repair.

## The ranking (2026-12-28)

`ranking.json`, the play page's order, is from a matrix of the 18 decks with a weight, run 5's network piloting both
sides, best of three, 16 seeds a pairing from both seats (4,896 matches, no engine error; `matrix.md`, `nash.md`):

    cd python
    python -m rift.meta matrix --run ../runs/metagame/run5-postban --decks <the 18 files> --format match \
        --pilot ../runs/cloud-results-5/network.pt --seeds 16 --workers 1 --threads 12 --slots 256 --device cuda
    python -m rift.meta nash --matrix ../runs/metagame/run5-postban/matrix.json --out ../runs/metagame/run5-postban/nash
    python -m rift.bans rank --matrix ../runs/metagame/run5-postban/matrix.json --nash ../runs/metagame/run5-postban/nash.json --out ../decks/postban-2026-12-26/ranking.json

The ranking says how the network plays these decks, not only how strong they are: Lillia (four top 8s since the
bans) is last at 19.7% and Irelia, the most played, 12th at 47.8% (plan/STATUS.md, "The events under the bans").
