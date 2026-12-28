# Matchup matrix: 18 decks, best-of-three matches

Pilot `../runs/cloud-results-5/network.pt` on both sides; seeds from 424242, each played twice with the decks swapping sides. 4896 matches, 32 to 32 a pairing. Intervals are Wilson's, 95%, over matches.

The first player won 58.9% of 12510 games (58.0 to 59.8). No result: none. Engine errors: 0.

## Each deck against the others, each equally

| | Deck | Win rate | 95% interval |
|---:|---|---:|---:|
| 1 | Kai'Sa, Daughter of the Void | 74.8% | 71.5 to 78.1 |
| 2 | Fiora, Grand Duelist | 73.0% | 69.5 to 76.4 |
| 3 | Vex, Gloomist | 69.3% | 65.7 to 72.9 |
| 4 | Master Yi, Wuju Bladesman | 60.5% | 56.8 to 64.2 |
| 5 | Kha'Zix, Voidreaver | 58.5% | 54.8 to 62.2 |
| 6 | Evelynn, Agony's Embrace | 56.6% | 52.9 to 60.3 |
| 7 | Riven, The Exile | 55.3% | 51.6 to 59.1 |
| 8 | Nasus, Curator of the Sands | 53.7% | 50.0 to 57.4 |
| 9 | Azir, Emperor of the Sands | 51.6% | 47.9 to 55.4 |
| 10 | Kennen, Heart of the Tempest | 50.2% | 46.5 to 53.9 |
| 11 | Rengar, Pridestalker | 49.1% | 45.4 to 52.8 |
| 12 | Irelia, Blade Dancer | 47.8% | 44.0 to 51.5 |
| 13 | Ornn, Fire Below the Mountain | 46.0% | 42.2 to 49.7 |
| 14 | Akali, Rogue Assassin | 40.8% | 37.2 to 44.4 |
| 15 | Ezreal, Prodigal Explorer | 38.0% | 34.6 to 41.5 |
| 16 | Diana, Scorn of the Moon | 33.1% | 29.5 to 36.7 |
| 17 | Sett, The Boss | 22.1% | 18.8 to 25.4 |
| 18 | Lillia, Bashful Bloom | 19.7% | 16.5 to 22.9 |

## The matrix

The row deck's win rate against the column deck, in percent.
Columns are the rows' numbers. A cell of 32 games has an interval about 17.3 points either way at 50%; `matrix.json` has every cell's.

| | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 Irelia, Blade Dancer |  | 66 | 31 | 28 | 38 | 59 | 25 | 47 | 44 | 41 | 34 | 44 | 47 | 50 | 84 | 72 | 81 | 22 |
| 2 Lillia, Bashful Bloom | 34 |  | 19 | 6 | 22 | 16 | 12 | 6 | 47 | 28 | 0 | 6 | 16 | 6 | 25 | 28 | 47 | 16 |
| 3 Azir, Emperor of the Sands | 69 | 81 |  | 34 | 41 | 28 | 34 | 47 | 75 | 31 | 56 | 16 | 41 | 44 | 69 | 75 | 78 | 59 |
| 4 Fiora, Grand Duelist | 72 | 94 | 66 |  | 91 | 62 | 47 | 72 | 91 | 47 | 62 | 69 | 62 | 69 | 97 | 81 | 81 | 78 |
| 5 Nasus, Curator of the Sands | 62 | 78 | 59 | 9 |  | 59 | 38 | 50 | 72 | 34 | 34 | 47 | 34 | 59 | 75 | 72 | 84 | 44 |
| 6 Evelynn, Agony's Embrace | 41 | 84 | 72 | 38 | 41 |  | 47 | 69 | 81 | 62 | 53 | 12 | 78 | 78 | 38 | 50 | 75 | 44 |
| 7 Vex, Gloomist | 75 | 88 | 66 | 53 | 62 | 53 |  | 50 | 59 | 56 | 69 | 59 | 84 | 72 | 91 | 84 | 97 | 59 |
| 8 Kennen, Heart of the Tempest | 53 | 94 | 53 | 28 | 50 | 31 | 50 |  | 62 | 44 | 47 | 0 | 50 | 62 | 41 | 47 | 75 | 66 |
| 9 Diana, Scorn of the Moon | 56 | 53 | 25 | 9 | 28 | 19 | 41 | 38 |  | 19 | 22 | 9 | 34 | 38 | 12 | 62 | 53 | 44 |
| 10 Kha'Zix, Voidreaver | 59 | 72 | 69 | 53 | 66 | 38 | 44 | 56 | 81 |  | 28 | 22 | 75 | 53 | 66 | 72 | 91 | 50 |
| 11 Master Yi, Wuju Bladesman | 66 | 100 | 44 | 38 | 66 | 47 | 31 | 53 | 78 | 72 |  | 41 | 69 | 59 | 75 | 72 | 69 | 50 |
| 12 Kai'Sa, Daughter of the Void | 56 | 94 | 84 | 31 | 53 | 88 | 41 | 100 | 91 | 78 | 59 |  | 81 | 81 | 94 | 72 | 100 | 69 |
| 13 Ornn, Fire Below the Mountain | 53 | 84 | 59 | 38 | 66 | 22 | 16 | 50 | 66 | 25 | 31 | 19 |  | 41 | 34 | 72 | 62 | 44 |
| 14 Rengar, Pridestalker | 50 | 94 | 56 | 31 | 41 | 22 | 28 | 38 | 62 | 47 | 41 | 19 | 59 |  | 59 | 53 | 97 | 38 |
| 15 Ezreal, Prodigal Explorer | 16 | 75 | 31 | 3 | 25 | 62 | 9 | 59 | 88 | 34 | 25 | 6 | 66 | 41 |  | 12 | 72 | 22 |
| 16 Akali, Rogue Assassin | 28 | 72 | 25 | 19 | 28 | 50 | 16 | 53 | 38 | 28 | 28 | 28 | 28 | 47 | 88 |  | 81 | 38 |
| 17 Sett, The Boss | 19 | 53 | 22 | 19 | 16 | 25 | 3 | 25 | 47 | 9 | 31 | 0 | 38 | 3 | 28 | 19 |  | 19 |
| 18 Riven, The Exile | 78 | 84 | 41 | 22 | 56 | 56 | 41 | 34 | 56 | 50 | 50 | 31 | 56 | 62 | 78 | 62 | 81 |  |
