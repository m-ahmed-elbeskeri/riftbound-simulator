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

## Did run 5 lift them? (2026-12-28)

`run5-check/` is the same measurement with run 5's final network in place of the tuned one: the deck against the
same field (`decks/postban-2026-11-23/`), on the same 200 units, run 4's network on both seats, then run 5's
piloting the deck against run 4's piloting the field. Played on the old PC's laptop GPU:

    cd python
    python -m rift.pilot_check --deck ../decks/tournament/runes-rift-open-26-2nd-prodigal-explorer.json \
        --base ../runs/cloud-results-4/network.pt --tuned ../runs/cloud-results-5/network.pt \
        --field "$(cat ../decks/postban-2026-11-23/decks.txt)" --units 200 --device cuda --slots 256 --threads 12 \
        --out ../decks/focus-2026-11-17/run5-check/ezreal.json

| Deck | Run 4 piloting | Run 5 piloting | Gain (standard error) | Lift above the control | The 30-update tune's lift |
|---|---|---|---|---|---|
| Ezreal | 37.0% | 58.5% | +21.5 (3.4) | +18.7 | +9.8 |
| Rengar | 63.2% | 78.2% | +15.0 (3.3) | +12.2 | +2.2 |
| Kha'Zix | 65.2% | 76.5% | +11.2 (3.3) | +8.4 | +4.7 |
| Vex (the control) | 83.0% | 85.8% | +2.8 (3.0) | | |

The run 4 arm repeats the first check within its noise (36.0, 63.5, 64.0 and 81.2% then). Run 5 plays the three
focus decks far better than run 4 did, and better than 30 updates of tuning on each did. A difference of two gains
has a standard error of about 4.5 points: Ezreal's and Rengar's lifts are clear of the noise, Kha'Zix's nearly two
standard errors. Ezreal's is the largest, as its weight on the list was. The control
gained no more than it did under the tune, and run 5's general rates held (plan/STATUS.md, the fifth run), so
dealing a deck more taught the network that deck without costing the rest.

What it does not say: whether run 5 still underplays them, or which other decks it underplays. That needs the pilot
check with run 5 as the base (a GPU job, `python/rift/cloud/pilot-job.sh` with `PILOT` run 5's network).
