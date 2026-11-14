# Tournaments: 128 players, 7 Swiss rounds, top 8

Pilot `../runs/ppo/run4/latest.pt`; match win rates best-of-three as played. The field: ../runs/cloud-job/meta/pre-weights.json. For each deck, one player brings it and the other 127 draw theirs from the field; 2000 events a deck, seed 1. Ties for the cut go to opponents' match-win rate, then by lot.
The intervals are the middle 95% over 40 resamples of the games, 250 events a deck on each, so they hold the matrix's noise and the events' own: 250 events alone put about 3.0 points either way on a 6.2% chance of the cut.

| Deck | Field share | Makes the cut | 95% | Wins | 95% | Share of the field's titles |
|---|---:|---:|---:|---:|---:|---:|
| Jayce, Defender of Tomorrow | 2.8% | 22.9% | 12.3 to 36.5 | 4.7% | 1.2 to 10.1 | 17.0% |
| Riven, The Exile | 35.2% | 13.5% | 9.2 to 20.0 | 2.0% | 0.4 to 4.4 | 79.1% |
| Rek'Sai, Void Burrower | 1.4% | 5.1% | 2.4 to 11.2 | 0.4% | 0.0 to 2.4 | 0.9% |
| Master Yi, Wuju Bladesman | 1.4% | 4.1% | 1.2 to 9.2 | 0.2% | 0.0 to 0.8 | 0.4% |
| Volibear, Relentless Storm | 1.4% | 3.6% | 1.6 to 7.3 | 0.2% | 0.0 to 1.2 | 0.4% |
| Lillia, Bashful Bloom | 2.8% | 4.5% | 1.6 to 12.2 | 0.1% | 0.0 to 1.6 | 0.8% |
| LeBlanc, Deceiver | 1.4% | 2.4% | 0.0 to 4.8 | 0.1% | 0.0 to 0.8 | 0.2% |
| Kennen, Heart of the Tempest | 12.7% | 1.4% | 0.0 to 4.0 | 0.1% | 0.0 to 0.4 | 0.7% |
| Fiora, Grand Duelist | 1.4% | 1.9% | 0.0 to 5.2 | 0.1% | 0.0 to 0.4 | 0.1% |
| Akali, Rogue Assassin | 5.6% | 0.4% | 0.0 to 0.8 | 0.1% | 0.0 to 0.0 | 0.0% |
| Vex, Gloomist | 1.4% | 2.8% | 0.4 to 8.0 | 0.0% | 0.0 to 1.2 | 0.2% |
| Rumble, Mechanized Menace | 1.4% | 1.7% | 0.8 to 4.8 | 0.0% | 0.0 to 0.8 | 0.1% |
| Kai'Sa, Daughter of the Void | 8.5% | 0.5% | 0.0 to 1.6 | 0.0% | 0.0 to 0.0 | 0.0% |
| Ornn, Fire Below the Mountain | 2.8% | 0.3% | 0.0 to 1.6 | 0.0% | 0.0 to 0.0 | 0.0% |
| Viktor, Herald of the Arcane | 2.8% | 0.2% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Evelynn, Agony's Embrace | 1.4% | 0.2% | 0.0 to 0.8 | 0.0% | 0.0 to 0.0 | 0.0% |
| Kha'Zix, Voidreaver | 1.4% | 0.2% | 0.0 to 1.2 | 0.0% | 0.0 to 0.0 | 0.0% |
| Mordekaiser, Iron Revenant | 1.4% | 0.1% | 0.0 to 1.2 | 0.0% | 0.0 to 0.0 | 0.0% |
| Rengar, Pridestalker | 4.2% | 0.1% | 0.0 to 0.8 | 0.0% | 0.0 to 0.0 | 0.0% |
| Irelia, Blade Dancer | 1.4% | 0.1% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Diana, Scorn of the Moon | 1.4% | 0.1% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Pyke, Bloodharbor Ripper | 1.4% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Ekko, Boy Who Shattered Time | 1.4% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Azir, Emperor of the Sands | 1.4% | 0.0% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Orianna, Lady of Clockwork | 1.4% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |

A player of no particular deck makes the cut 6.2% of the time and wins 0.8%.
