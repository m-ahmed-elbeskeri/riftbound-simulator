# Tournaments: 128 players, 7 Swiss rounds, top 8

Pilot `../runs/ppo/run4/latest.pt`; match win rates best-of-three as played. The field: the equilibrium mix. For each deck, one player brings it and the other 127 draw theirs from the field; 2000 events a deck, seed 1. Ties for the cut go to opponents' match-win rate, then by lot.
The intervals are the middle 95% over 40 resamples of the games, 250 events a deck on each, so they hold the matrix's noise and the events' own: 250 events alone put about 3.0 points either way on a 6.2% chance of the cut.

| Deck | Field share | Makes the cut | 95% | Wins | 95% | Share of the field's titles |
|---|---:|---:|---:|---:|---:|---:|
| Fiora, Grand Duelist | 56.5% | 6.2% | 4.0 to 9.2 | 1.1% | 0.0 to 1.6 | 56.2% |
| Volibear, Relentless Storm | 0.0% | 4.8% | 0.8 to 9.3 | 0.9% | 0.0 to 1.6 | 0.0% |
| Vex, Gloomist | 0.0% | 5.5% | 1.6 to 16.4 | 0.9% | 0.0 to 4.4 | 0.0% |
| Rek'Sai, Void Burrower | 4.3% | 6.2% | 1.2 to 11.3 | 0.8% | 0.0 to 3.2 | 4.2% |
| Lillia, Bashful Bloom | 39.1% | 6.0% | 3.2 to 11.6 | 0.8% | 0.0 to 2.4 | 39.6% |
| LeBlanc, Deceiver | 0.0% | 6.6% | 2.4 to 13.7 | 0.7% | 0.0 to 4.0 | 0.0% |
| Volibear, Relentless Storm | 0.0% | 5.3% | 1.6 to 11.2 | 0.7% | 0.0 to 2.8 | 0.0% |
| Fiora, Grand Duelist | 0.0% | 4.7% | 1.2 to 10.4 | 0.6% | 0.0 to 2.8 | 0.0% |
| Master Yi, Wuju Bladesman | 0.0% | 4.3% | 1.2 to 11.3 | 0.4% | 0.0 to 2.0 | 0.0% |
| Mordekaiser, Iron Revenant | 0.0% | 2.1% | 0.8 to 8.4 | 0.1% | 0.0 to 1.6 | 0.0% |
| Ornn, Fire Below the Mountain | 0.0% | 1.2% | 0.4 to 4.8 | 0.1% | 0.0 to 0.8 | 0.0% |
| Kha'Zix, Voidreaver | 0.0% | 0.8% | 0.0 to 2.8 | 0.1% | 0.0 to 0.4 | 0.0% |
| Evelynn, Agony's Embrace | 0.0% | 2.5% | 0.4 to 8.5 | 0.1% | 0.0 to 1.2 | 0.0% |
| Viktor, Herald of the Arcane | 0.0% | 1.5% | 0.0 to 4.4 | 0.0% | 0.0 to 0.8 | 0.0% |
| Rumble, Mechanized Menace | 0.0% | 0.7% | 0.0 to 1.6 | 0.0% | 0.0 to 0.0 | 0.0% |
| Riven, The Exile | 0.0% | 0.6% | 0.0 to 2.4 | 0.0% | 0.0 to 0.4 | 0.0% |
| Irelia, Blade Dancer | 0.0% | 0.5% | 0.0 to 1.2 | 0.0% | 0.0 to 0.4 | 0.0% |
| Diana, Scorn of the Moon | 0.0% | 0.5% | 0.0 to 2.0 | 0.0% | 0.0 to 0.4 | 0.0% |
| Kai'Sa, Daughter of the Void | 0.0% | 0.3% | 0.0 to 1.2 | 0.0% | 0.0 to 0.4 | 0.0% |
| Azir, Emperor of the Sands | 0.0% | 0.1% | 0.0 to 1.2 | 0.0% | 0.0 to 0.0 | 0.0% |
| Kennen, Heart of the Tempest | 0.0% | 0.1% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Rengar, Pridestalker | 0.0% | 0.1% | 0.0 to 1.2 | 0.0% | 0.0 to 0.0 | 0.0% |
| Akali, Rogue Assassin | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Jayce, Defender of Tomorrow | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Pyke, Bloodharbor Ripper | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Ekko, Boy Who Shattered Time | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Orianna, Lady of Clockwork | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |

A player of no particular deck makes the cut 6.2% of the time and wins 0.8%.
