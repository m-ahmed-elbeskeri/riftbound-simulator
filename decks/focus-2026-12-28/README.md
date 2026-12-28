# Focus list for run 6 (2026-12-28, provisional)

`decks.txt` is what run 6 (`python/rift/configs/cloud-run6.yaml`) deals to one seat in 15% of its episodes, as run 5
dealt `decks/focus-2026-11-17/`. That list worked: run 5 plays its three decks 8 to 19 points better than run 4 does,
above the control (`decks/focus-2026-11-17/README.md`, "Did run 5 lift them?").

## Why these decks

The field after the bans from real lists (`decks/postban-2026-12-26/`) ranked with run 5's network piloting both
sides (`ranking.json`, `matrix.md`) disagrees with the events on three of the decks players placed with most:

| Deck | Top 8s since the bans | Run 5 against the field | On the list |
|---|---|---|---|
| Lillia, Budapest Showdown 5th | 4 of 39 | 19.7% (18th of 18) | 6 |
| Diana, Qingdao Regional 2nd | 2 of 39 | 33.1% (16th) | 3 |
| Irelia, Budapest Showdown 2nd | 5 of 39 (the most) | 47.8% (12th) | 1 |

The rule: a deck with at least two top 8s since the bans that the network wins under half with, once for every 5
points under 50% (at least once). Azir (4 top 8s, 51.7%), Kennen (2, 50.2%) and Nasus (3, 53.7%) are just over the
line; Fiora (4, 73.0%) and Kai'Sa (75%) the network plays well. The engine reads none of the new Lillia lists' cards
approximately (`engine/reference/mechanic-survey.md`); what they play that the old Lillia list did not (Frigid Jewel,
Hunker Down, Life from Stone, Irelia, Fervent, Consult the Past, Scuttle Crab) the pool barely held before 2026-12-26.

## Provisional

A low rate in the matrix is a deck the network plays badly or a weak deck; only the pilot check tells them apart
(`rift.pilot_check`, plan C3). This list is the matrix's guess. The measured way, before run 6 on the same rented
machine (about 80 minutes a deck on an RTX 5090):

    # runs/cloud-job/settings.sh for python/rift/cloud/pilot-job.sh
    PILOT=runs/home/network.pt            # run 5's network.pt copied there
    DECKS="lillia=decks/postban-2026-12-26/budapest-showdown-5th-bashful-bloom.json diana=decks/postban-2026-12-26/qingdao-regional-2nd-scorn-of-the-moon.json irelia=decks/postban-2026-12-26/budapest-showdown-2nd-blade-dancer.json azir=decks/postban-2026-12-26/anniversary-9k-1st-emperor-of-the-sands.json vex=decks/found-2026-11-15/found-gloomist-adbd57f1b98c077e.json"
    FIELD_FILE=decks/postban-2026-12-26/decks.txt
    PUSH_BRANCH=pilot-check-2             # not pilot-check: the job force-pushes, and that branch holds the first check

then, from `python/`, `python -m rift.focus --results ../runs/pilot-check --control vex --decks lillia=../decks/postban-2026-12-26/budapest-showdown-5th-bashful-bloom.json ... --out ../decks/focus-2026-12-28/decks.txt`
(the job's output folder for `--results`), and run 6 deals the measured list.
