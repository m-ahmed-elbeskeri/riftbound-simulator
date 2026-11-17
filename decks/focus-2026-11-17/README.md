# Focus list for run 5 (2026-11-17)

`decks.txt` is what run 5 (`python/rift/configs/cloud-run5.yaml`) deals to one seat in 15% of its episodes: the
decks the network plays worst, a deck once for every 2.5 points of lift. `python -m rift.focus` wrote it from the
pilot check's results in `pilot-check/`.

## The pilot check behind it

`rift.pilot_check` on a rented RTX 5090 (`python/rift/cloud/pilot-job.sh`): run 4's network trained 30 updates
with one deck dealt in half its games, then the deck played against the field after the bans
(`decks/postban-2026-11-23/`, 58 decks) on 200 paired best-of-three units, both seats, run 4's network piloting
it and then the tuned one. The field is always piloted by run 4's network.

| Deck | Run 4 piloting | Tuned piloting | Gain (standard error) | Lift above the control | On the list |
|---|---|---|---|---|---|
| Ezreal, Runes & Rift Open 26 2nd | 36.0% | 48.2% | +12.2 (2.9) | +9.8 | 4 |
| Kha'Zix, Runes & Rift Open 26 3rd | 64.0% | 71.2% | +7.2 (3.5) | +4.7 | 2 |
| Rengar, Runes & Rift Open 26 1st | 63.5% | 68.2% | +4.8 (2.8) | +2.2 | 1 |
| Vex, found in run 1 (the control) | 81.2% | 83.8% | +2.5 (3.0) | | |

Only Ezreal's lift is clear of the noise: a difference of two gains has a standard error of about 4 points.
Kha'Zix and Rengar are on the list at the weight their lift gives them, which is small.

## What it does not cover

Four decks were checked, at about 80 minutes each. The other lists of the pool may be underplayed too and are
dealt as before. After run 5, check the focus decks again with its network as the base, check others, and write
the next list:

    cd python
    python -m rift.focus --results ../decks/focus-2026-11-17/pilot-check --control vex \
        --decks ezreal=../decks/tournament/runes-rift-open-26-2nd-prodigal-explorer.json \
                rengar=../decks/tournament/runes-rift-open-26-1st-pridestalker.json \
                khazix=../decks/tournament/runes-rift-open-26-3rd-voidreaver.json \
        --out ../decks/focus-2026-11-17/decks.txt
