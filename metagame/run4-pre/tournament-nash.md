# Tournaments: 128 players, 7 Swiss rounds, top 8

Pilot `../runs/ppo/run4/latest.pt`; match win rates best-of-three as played. The field: the equilibrium mix. For each deck, one player brings it and the other 127 draw theirs from the field; 2000 events a deck, seed 1. Ties for the cut go to opponents' match-win rate, then by lot.
The intervals are the middle 95% over 40 resamples of the games, 250 events a deck on each, so they hold the matrix's noise and the events' own: 250 events alone put about 3.0 points either way on a 6.2% chance of the cut.

| Deck | Field share | Makes the cut | 95% | Wins | 95% | Share of the field's titles |
|---|---:|---:|---:|---:|---:|---:|
| Lillia, Bashful Bloom | 28.0% | 6.8% | 2.4 to 10.4 | 1.2% | 0.0 to 2.4 | 28.1% |
| Jayce, Defender of Tomorrow | 52.0% | 5.9% | 2.4 to 10.0 | 0.7% | 0.0 to 2.0 | 51.9% |
| Riven, The Exile | 20.0% | 5.8% | 1.6 to 13.7 | 0.7% | 0.0 to 3.6 | 20.0% |
| Viktor, Herald of the Arcane | 0.0% | 3.5% | 0.4 to 10.4 | 0.4% | 0.0 to 2.4 | 0.0% |
| Vex, Gloomist | 0.0% | 1.8% | 0.0 to 5.6 | 0.4% | 0.0 to 0.8 | 0.0% |
| Diana, Scorn of the Moon | 0.0% | 1.1% | 0.0 to 3.6 | 0.1% | 0.0 to 0.4 | 0.0% |
| Mordekaiser, Iron Revenant | 0.0% | 0.2% | 0.0 to 1.2 | 0.1% | 0.0 to 0.4 | 0.0% |
| Rek'Sai, Void Burrower | 0.0% | 2.2% | 1.2 to 6.0 | 0.0% | 0.0 to 1.6 | 0.0% |
| LeBlanc, Deceiver | 0.0% | 1.4% | 0.0 to 4.4 | 0.0% | 0.0 to 0.8 | 0.0% |
| Master Yi, Wuju Bladesman | 0.0% | 0.9% | 0.0 to 2.0 | 0.0% | 0.0 to 0.4 | 0.0% |
| Kennen, Heart of the Tempest | 0.0% | 0.5% | 0.0 to 1.6 | 0.0% | 0.0 to 0.0 | 0.0% |
| Volibear, Relentless Storm | 0.0% | 0.4% | 0.0 to 2.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Azir, Emperor of the Sands | 0.0% | 0.2% | 0.0 to 1.2 | 0.0% | 0.0 to 0.0 | 0.0% |
| Kha'Zix, Voidreaver | 0.0% | 0.2% | 0.0 to 0.8 | 0.0% | 0.0 to 0.0 | 0.0% |
| Ornn, Fire Below the Mountain | 0.0% | 0.2% | 0.0 to 0.8 | 0.0% | 0.0 to 0.0 | 0.0% |
| Fiora, Grand Duelist | 0.0% | 0.1% | 0.0 to 1.2 | 0.0% | 0.0 to 0.0 | 0.0% |
| Rumble, Mechanized Menace | 0.0% | 0.1% | 0.0 to 0.8 | 0.0% | 0.0 to 0.0 | 0.0% |
| Kai'Sa, Daughter of the Void | 0.0% | 0.1% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Evelynn, Agony's Embrace | 0.0% | 0.1% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Orianna, Lady of Clockwork | 0.0% | 0.1% | 0.0 to 0.4 | 0.0% | 0.0 to 0.0 | 0.0% |
| Akali, Rogue Assassin | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Rengar, Pridestalker | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Irelia, Blade Dancer | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Pyke, Bloodharbor Ripper | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |
| Ekko, Boy Who Shattered Time | 0.0% | 0.0% | 0.0 to 0.0 | 0.0% | 0.0 to 0.0 | 0.0% |

A player of no particular deck makes the cut 6.2% of the time and wins 0.8%.
