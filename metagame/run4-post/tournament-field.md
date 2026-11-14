# Tournaments: 128 players, 7 Swiss rounds, top 8

Pilot `../runs/ppo/run4/latest.pt`; match win rates best-of-three as played. The field: ../runs/cloud-job/meta/post-weights.json. For each deck, one player brings it and the other 127 draw theirs from the field; 2000 events a deck, seed 1. Ties for the cut go to opponents' match-win rate, then by lot.
The intervals are the middle 95% over 40 resamples of the games, 250 events a deck on each, so they hold the matrix's noise and the events' own: 250 events alone put about 3.0 points either way on a 6.2% chance of the cut.

| Deck | Field share | Makes the cut | 95% | Wins | 95% | Share of the field's titles |
|---|---:|---:|---:|---:|---:|---:|
| Lillia, Bashful Bloom | 2.8% | 34.2% | 25.5 to 42.9 | 9.4% | 4.4 to 13.2 | 34.9% |
| Volibear, Relentless Storm | 1.4% | 26.2% | 19.5 to 34.8 | 5.0% | 3.2 to 8.8 | 9.2% |
| Fiora, Grand Duelist | 1.4% | 23.8% | 17.9 to 33.2 | 5.0% | 2.8 to 8.8 | 9.0% |
| Fiora, Grand Duelist | 0.0% | 21.2% | 17.0 to 30.1 | 4.5% | 2.0 to 7.2 | 0.0% |
| Volibear, Relentless Storm | 0.0% | 20.9% | 12.4 to 26.9 | 2.7% | 0.8 to 5.6 | 0.0% |
| Rek'Sai, Void Burrower | 1.4% | 22.9% | 16.4 to 28.8 | 2.5% | 0.8 to 5.2 | 5.1% |
| Master Yi, Wuju Bladesman | 1.4% | 16.3% | 11.6 to 23.6 | 2.1% | 0.8 to 4.4 | 4.2% |
| Kai'Sa, Daughter of the Void | 8.5% | 19.9% | 12.4 to 23.6 | 1.6% | 0.4 to 3.2 | 19.2% |
| Mordekaiser, Iron Revenant | 1.4% | 12.9% | 8.4 to 19.6 | 1.2% | 0.0 to 2.4 | 2.2% |
| Rumble, Mechanized Menace | 1.4% | 12.0% | 9.2 to 19.6 | 1.1% | 0.4 to 3.6 | 2.5% |
| Vex, Gloomist | 1.4% | 8.5% | 4.0 to 12.8 | 0.9% | 0.0 to 1.6 | 1.4% |
| Evelynn, Agony's Embrace | 1.4% | 8.6% | 4.8 to 13.6 | 0.9% | 0.0 to 2.0 | 1.5% |
| LeBlanc, Deceiver | 1.4% | 8.5% | 4.4 to 13.2 | 0.9% | 0.0 to 1.6 | 1.3% |
| Kha'Zix, Voidreaver | 1.4% | 7.0% | 5.2 to 12.4 | 0.7% | 0.0 to 2.0 | 0.9% |
| Rengar, Pridestalker | 4.2% | 8.8% | 4.0 to 11.3 | 0.3% | 0.0 to 1.2 | 1.9% |
| Viktor, Herald of the Arcane | 2.8% | 5.5% | 2.8 to 10.4 | 0.2% | 0.0 to 0.8 | 0.9% |
| Ornn, Fire Below the Mountain | 2.8% | 3.6% | 2.0 to 6.8 | 0.2% | 0.0 to 0.8 | 0.7% |
| Riven, The Exile | 35.2% | 1.8% | 0.8 to 4.4 | 0.1% | 0.0 to 0.4 | 3.9% |
| Akali, Rogue Assassin | 5.6% | 3.8% | 2.0 to 7.6 | 0.1% | 0.0 to 0.8 | 0.6% |
| Azir, Emperor of the Sands | 1.4% | 1.9% | 0.4 to 4.4 | 0.1% | 0.0 to 0.4 | 0.1% |
| Diana, Scorn of the Moon | 1.4% | 2.7% | 0.8 to 6.0 | 0.1% | 0.0 to 0.8 | 0.2% |
| Irelia, Blade Dancer | 1.4% | 0.8% | 0.0 to 2.0 | 0.1% | 0.0 to 0.4 | 0.1% |
| Kennen, Heart of the Tempest | 12.7% | 1.5% | 0.0 to 2.4 | 0.0% | 0.0 to 0.4 | 0.1% |
| Ekko, Boy Who Shattered Time | 1.4% | 0.1% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Pyke, Bloodharbor Ripper | 1.4% | 0.1% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Jayce, Defender of Tomorrow | 2.8% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Orianna, Lady of Clockwork | 1.4% | 0.0% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |

A player of no particular deck makes the cut 6.2% of the time and wins 0.8%.
