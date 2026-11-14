# Matchup matrix: 27 decks, best-of-three matches

Pilot `../runs/ppo/run4/latest.pt` on both sides; seeds from 424242, each played twice with the decks swapping sides. 22464 matches, 64 to 64 a pairing. Intervals are Wilson's, 95%, over matches.

The first player won 56.6% of 56286 games (56.1 to 57.0). No result: none. Engine errors: 0.

## Each deck against the others, each equally

| | Deck | Win rate | 95% interval |
|---:|---|---:|---:|
| 1 | Lillia, Bashful Bloom | 72.4% | 70.4 to 74.3 |
| 2 | Rek'Sai, Void Burrower | 69.5% | 67.5 to 71.4 |
| 3 | Volibear, Relentless Storm | 65.6% | 63.5 to 67.7 |
| 4 | Master Yi, Wuju Bladesman | 65.6% | 63.5 to 67.7 |
| 5 | Kai'Sa, Daughter of the Void | 64.8% | 62.8 to 66.9 |
| 6 | Fiora, Grand Duelist | 64.5% | 62.5 to 66.6 |
| 7 | Volibear, Relentless Storm | 62.7% | 60.6 to 64.8 |
| 8 | Fiora, Grand Duelist | 62.3% | 60.3 to 64.4 |
| 9 | Mordekaiser, Iron Revenant | 61.4% | 59.3 to 63.5 |
| 10 | Rumble, Mechanized Menace | 59.4% | 57.3 to 61.5 |
| 11 | Vex, Gloomist | 58.5% | 56.3 to 60.6 |
| 12 | LeBlanc, Deceiver | 58.4% | 56.2 to 60.5 |
| 13 | Evelynn, Agony's Embrace | 57.9% | 55.7 to 60.1 |
| 14 | Kha'Zix, Voidreaver | 53.5% | 51.4 to 55.6 |
| 15 | Viktor, Herald of the Arcane | 51.1% | 49.1 to 53.2 |
| 16 | Rengar, Pridestalker | 49.9% | 47.7 to 52.0 |
| 17 | Diana, Scorn of the Moon | 49.6% | 47.5 to 51.8 |
| 18 | Azir, Emperor of the Sands | 46.9% | 44.8 to 49.0 |
| 19 | Ornn, Fire Below the Mountain | 46.1% | 43.9 to 48.3 |
| 20 | Riven, The Exile | 43.6% | 41.4 to 45.7 |
| 21 | Akali, Rogue Assassin | 43.5% | 41.4 to 45.5 |
| 22 | Irelia, Blade Dancer | 38.2% | 36.1 to 40.3 |
| 23 | Kennen, Heart of the Tempest | 35.8% | 33.7 to 37.8 |
| 24 | Orianna, Lady of Clockwork | 24.7% | 22.8 to 26.6 |
| 25 | Ekko, Boy Who Shattered Time | 19.1% | 17.3 to 20.8 |
| 26 | Pyke, Bloodharbor Ripper | 14.7% | 13.2 to 16.1 |
| 27 | Jayce, Defender of Tomorrow | 10.4% | 8.9 to 11.8 |

## The matrix

The row deck's win rate against the column deck, in percent.
Columns are the rows' numbers. A cell of 64 games has an interval about 12.2 points either way at 50%; `matrix.json` has every cell's.

| | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 Riven, The Exile |  | 30 | 34 | 41 | 31 | 42 | 88 | 39 | 28 | 47 | 72 | 81 | 77 | 36 | 47 | 42 | 27 | 31 | 81 | 47 | 22 | 44 | 20 | 39 | 41 | 20 | 27 |
| 2 Kennen, Heart of the Tempest | 70 |  | 5 | 19 | 17 | 6 | 97 | 61 | 14 | 30 | 67 | 28 | 42 | 45 | 42 | 45 | 33 | 30 | 64 | 30 | 22 | 48 | 12 | 27 | 23 | 31 | 20 |
| 3 Kai'Sa, Daughter of the Void | 66 | 95 |  | 73 | 69 | 19 | 94 | 64 | 73 | 56 | 59 | 100 | 88 | 72 | 88 | 77 | 30 | 52 | 94 | 39 | 42 | 81 | 45 | 70 | 55 | 34 | 52 |
| 4 Akali, Rogue Assassin | 59 | 81 | 27 |  | 39 | 20 | 80 | 47 | 64 | 38 | 55 | 98 | 70 | 22 | 44 | 55 | 11 | 23 | 83 | 25 | 6 | 75 | 39 | 34 | 17 | 8 | 9 |
| 5 Rengar, Pridestalker | 69 | 83 | 31 | 61 |  | 20 | 83 | 59 | 59 | 42 | 66 | 80 | 75 | 31 | 53 | 25 | 23 | 48 | 81 | 22 | 34 | 56 | 45 | 42 | 36 | 34 | 36 |
| 6 Lillia, Bashful Bloom | 58 | 94 | 81 | 80 | 80 |  | 98 | 73 | 92 | 72 | 59 | 97 | 100 | 67 | 86 | 38 | 47 | 81 | 81 | 73 | 45 | 69 | 91 | 58 | 55 | 55 | 52 |
| 7 Jayce, Defender of Tomorrow | 12 | 3 | 6 | 20 | 17 | 2 |  | 6 | 0 | 6 | 34 | 5 | 48 | 0 | 0 | 0 | 5 | 0 | 30 | 5 | 25 | 8 | 0 | 5 | 11 | 2 | 20 |
| 8 Ornn, Fire Below the Mountain | 61 | 39 | 36 | 53 | 41 | 27 | 94 |  | 56 | 44 | 44 | 88 | 81 | 52 | 52 | 31 | 45 | 28 | 70 | 28 | 38 | 30 | 45 | 16 | 20 | 42 | 39 |
| 9 Viktor, Herald of the Arcane | 72 | 86 | 27 | 36 | 41 | 8 | 100 | 44 |  | 22 | 84 | 94 | 91 | 27 | 45 | 28 | 61 | 50 | 75 | 28 | 58 | 20 | 36 | 39 | 28 | 75 | 56 |
| 10 Evelynn, Agony's Embrace | 53 | 70 | 44 | 62 | 58 | 28 | 94 | 56 | 78 |  | 52 | 100 | 83 | 70 | 53 | 55 | 52 | 59 | 59 | 48 | 50 | 59 | 34 | 62 | 39 | 45 | 41 |
| 11 Irelia, Blade Dancer | 28 | 33 | 41 | 45 | 34 | 41 | 66 | 56 | 16 | 48 |  | 83 | 95 | 31 | 38 | 19 | 22 | 25 | 56 | 58 | 17 | 42 | 20 | 20 | 22 | 17 | 20 |
| 12 Pyke, Bloodharbor Ripper | 19 | 72 | 0 | 2 | 20 | 3 | 95 | 12 | 6 | 0 | 17 |  | 22 | 3 | 6 | 12 | 2 | 3 | 36 | 5 | 0 | 25 | 2 | 12 | 0 | 3 | 3 |
| 13 Ekko, Boy Who Shattered Time | 23 | 58 | 12 | 30 | 25 | 0 | 52 | 19 | 9 | 17 | 5 | 78 |  | 11 | 17 | 14 | 3 | 3 | 42 | 12 | 3 | 27 | 2 | 20 | 8 | 2 | 3 |
| 14 LeBlanc, Deceiver | 64 | 55 | 28 | 78 | 69 | 33 | 100 | 48 | 73 | 30 | 69 | 97 | 89 |  | 64 | 27 | 61 | 55 | 92 | 33 | 53 | 34 | 50 | 42 | 50 | 69 | 55 |
| 15 Azir, Emperor of the Sands | 53 | 58 | 12 | 56 | 47 | 14 | 100 | 48 | 55 | 47 | 62 | 94 | 83 | 36 |  | 41 | 30 | 42 | 77 | 39 | 23 | 45 | 12 | 45 | 19 | 41 | 41 |
| 16 Vex, Gloomist | 58 | 55 | 23 | 45 | 75 | 62 | 100 | 69 | 72 | 45 | 81 | 88 | 86 | 73 | 59 |  | 42 | 67 | 80 | 53 | 45 | 48 | 11 | 56 | 39 | 48 | 38 |
| 17 Fiora, Grand Duelist | 73 | 67 | 70 | 89 | 77 | 53 | 95 | 55 | 39 | 48 | 78 | 98 | 97 | 39 | 70 | 58 |  | 39 | 92 | 69 | 56 | 64 | 22 | 72 | 55 | 48 | 53 |
| 18 Mordekaiser, Iron Revenant | 69 | 70 | 48 | 77 | 52 | 19 | 100 | 72 | 50 | 41 | 75 | 97 | 97 | 45 | 58 | 33 | 61 |  | 97 | 52 | 72 | 61 | 34 | 48 | 41 | 64 | 66 |
| 19 Orianna, Lady of Clockwork | 19 | 36 | 6 | 17 | 19 | 19 | 70 | 30 | 25 | 41 | 44 | 64 | 58 | 8 | 23 | 20 | 8 | 3 |  | 11 | 12 | 22 | 12 | 20 | 25 | 11 | 19 |
| 20 Rumble, Mechanized Menace | 53 | 70 | 61 | 75 | 78 | 27 | 95 | 72 | 72 | 52 | 42 | 95 | 88 | 67 | 61 | 47 | 31 | 48 | 89 |  | 25 | 67 | 38 | 67 | 48 | 41 | 34 |
| 21 Volibear, Relentless Storm | 78 | 78 | 58 | 94 | 66 | 55 | 75 | 62 | 42 | 50 | 83 | 100 | 97 | 47 | 77 | 55 | 44 | 28 | 88 | 75 |  | 70 | 48 | 77 | 67 | 38 | 56 |
| 22 Diana, Scorn of the Moon | 56 | 52 | 19 | 25 | 44 | 31 | 92 | 70 | 80 | 41 | 58 | 75 | 73 | 66 | 55 | 52 | 36 | 39 | 78 | 33 | 30 |  | 30 | 44 | 30 | 48 | 36 |
| 23 Rek'Sai, Void Burrower | 80 | 88 | 55 | 61 | 55 | 9 | 100 | 55 | 64 | 66 | 80 | 98 | 98 | 50 | 88 | 89 | 78 | 66 | 88 | 62 | 52 | 70 |  | 67 | 34 | 84 | 70 |
| 24 Kha'Zix, Voidreaver | 61 | 73 | 30 | 66 | 58 | 42 | 95 | 84 | 61 | 38 | 80 | 88 | 80 | 58 | 55 | 44 | 28 | 52 | 80 | 33 | 23 | 56 | 33 |  | 22 | 27 | 27 |
| 25 Master Yi, Wuju Bladesman | 59 | 77 | 45 | 83 | 64 | 45 | 89 | 80 | 72 | 61 | 78 | 100 | 92 | 50 | 81 | 61 | 45 | 59 | 75 | 52 | 33 | 70 | 66 | 78 |  | 55 | 36 |
| 26 Fiora, Grand Duelist | 80 | 69 | 66 | 92 | 66 | 45 | 98 | 58 | 25 | 55 | 83 | 97 | 98 | 31 | 59 | 52 | 52 | 36 | 89 | 59 | 62 | 52 | 16 | 73 | 45 |  | 62 |
| 27 Volibear, Relentless Storm | 73 | 80 | 48 | 91 | 64 | 48 | 80 | 61 | 44 | 59 | 80 | 97 | 97 | 45 | 59 | 62 | 47 | 34 | 81 | 66 | 44 | 64 | 30 | 73 | 64 | 38 |  |
