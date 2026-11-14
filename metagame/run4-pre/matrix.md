# Matchup matrix: 25 decks, best-of-three matches

Pilot `../runs/ppo/run4/latest.pt` on both sides; seeds from 424242, each played twice with the decks swapping sides. 19200 matches, 64 to 64 a pairing. Intervals are Wilson's, 95%, over matches.

The first player won 57.8% of 48444 games (57.3 to 58.2). No result: none. Engine errors: 0.

## Each deck against the others, each equally

| | Deck | Win rate | 95% interval |
|---:|---|---:|---:|
| 1 | Riven, The Exile | 77.6% | 75.6 to 79.6 |
| 2 | Jayce, Defender of Tomorrow | 72.1% | 70.0 to 74.1 |
| 3 | Lillia, Bashful Bloom | 70.6% | 68.5 to 72.6 |
| 4 | Master Yi, Wuju Bladesman | 64.6% | 62.4 to 66.7 |
| 5 | Volibear, Relentless Storm | 63.1% | 61.0 to 65.3 |
| 6 | Rek'Sai, Void Burrower | 62.8% | 60.7 to 65.0 |
| 7 | Vex, Gloomist | 60.9% | 58.7 to 63.2 |
| 8 | Fiora, Grand Duelist | 58.7% | 56.5 to 60.9 |
| 9 | LeBlanc, Deceiver | 54.4% | 52.1 to 56.7 |
| 10 | Rumble, Mechanized Menace | 54.4% | 52.2 to 56.7 |
| 11 | Kennen, Heart of the Tempest | 54.2% | 51.9 to 56.5 |
| 12 | Evelynn, Agony's Embrace | 53.2% | 50.9 to 55.4 |
| 13 | Kai'Sa, Daughter of the Void | 52.0% | 49.8 to 54.2 |
| 14 | Mordekaiser, Iron Revenant | 50.4% | 48.2 to 52.6 |
| 15 | Kha'Zix, Voidreaver | 47.4% | 45.1 to 49.7 |
| 16 | Akali, Rogue Assassin | 47.1% | 45.0 to 49.3 |
| 17 | Rengar, Pridestalker | 46.4% | 44.1 to 48.6 |
| 18 | Diana, Scorn of the Moon | 44.5% | 42.2 to 46.7 |
| 19 | Viktor, Herald of the Arcane | 43.3% | 41.1 to 45.4 |
| 20 | Ornn, Fire Below the Mountain | 41.8% | 39.5 to 44.1 |
| 21 | Azir, Emperor of the Sands | 41.5% | 39.3 to 43.7 |
| 22 | Irelia, Blade Dancer | 35.0% | 32.9 to 37.1 |
| 23 | Orianna, Lady of Clockwork | 31.7% | 29.6 to 33.8 |
| 24 | Ekko, Boy Who Shattered Time | 14.4% | 12.7 to 16.0 |
| 25 | Pyke, Bloodharbor Ripper | 7.8% | 6.4 to 9.2 |

## The matrix

The row deck's win rate against the column deck, in percent.
Columns are the rows' numbers. A cell of 64 games has an interval about 12.2 points either way at 50%; `matrix.json` has every cell's.

| | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 Riven, The Exile |  | 69 | 83 | 80 | 91 | 70 | 39 | 80 | 89 | 86 | 91 | 98 | 98 | 66 | 89 | 64 | 69 | 86 | 98 | 64 | 61 | 91 | 56 | 81 | 64 |
| 2 Kennen, Heart of the Tempest | 31 |  | 36 | 36 | 72 | 28 | 30 | 75 | 70 | 56 | 78 | 77 | 77 | 56 | 64 | 64 | 53 | 52 | 78 | 47 | 44 | 59 | 38 | 56 | 25 |
| 3 Kai'Sa, Daughter of the Void | 17 | 64 |  | 64 | 42 | 9 | 23 | 45 | 62 | 41 | 44 | 100 | 88 | 59 | 66 | 48 | 27 | 61 | 77 | 50 | 27 | 77 | 45 | 67 | 45 |
| 4 Akali, Rogue Assassin | 20 | 64 | 36 |  | 62 | 16 | 5 | 55 | 81 | 48 | 56 | 100 | 86 | 25 | 62 | 38 | 11 | 36 | 78 | 28 | 12 | 80 | 48 | 55 | 28 |
| 5 Rengar, Pridestalker | 9 | 28 | 58 | 38 |  | 25 | 6 | 58 | 62 | 47 | 69 | 97 | 72 | 39 | 58 | 25 | 33 | 53 | 77 | 39 | 28 | 52 | 64 | 34 | 42 |
| 6 Lillia, Bashful Bloom | 30 | 72 | 91 | 84 | 75 |  | 58 | 72 | 92 | 69 | 75 | 97 | 98 | 47 | 86 | 34 | 47 | 86 | 83 | 73 | 48 | 67 | 89 | 59 | 61 |
| 7 Jayce, Defender of Tomorrow | 61 | 70 | 77 | 95 | 94 | 42 |  | 77 | 20 | 83 | 95 | 83 | 97 | 67 | 56 | 69 | 86 | 59 | 75 | 84 | 94 | 55 | 41 | 80 | 70 |
| 8 Ornn, Fire Below the Mountain | 20 | 25 | 55 | 45 | 42 | 28 | 23 |  | 52 | 47 | 50 | 88 | 78 | 41 | 48 | 20 | 45 | 27 | 72 | 28 | 39 | 34 | 45 | 23 | 27 |
| 9 Viktor, Herald of the Arcane | 11 | 30 | 38 | 19 | 38 | 8 | 80 | 48 |  | 25 | 77 | 94 | 89 | 33 | 45 | 19 | 62 | 50 | 56 | 30 | 59 | 20 | 38 | 48 | 23 |
| 10 Evelynn, Agony's Embrace | 14 | 44 | 59 | 52 | 53 | 31 | 17 | 53 | 75 |  | 53 | 100 | 91 | 73 | 50 | 45 | 52 | 70 | 70 | 50 | 48 | 53 | 34 | 55 | 33 |
| 11 Irelia, Blade Dancer | 9 | 22 | 56 | 44 | 31 | 25 | 5 | 50 | 23 | 47 |  | 91 | 98 | 34 | 30 | 25 | 17 | 30 | 39 | 47 | 22 | 44 | 9 | 27 | 16 |
| 12 Pyke, Bloodharbor Ripper | 2 | 23 | 0 | 0 | 3 | 3 | 17 | 12 | 6 | 0 | 9 |  | 25 | 5 | 6 | 6 | 3 | 3 | 17 | 5 | 0 | 22 | 2 | 14 | 3 |
| 13 Ekko, Boy Who Shattered Time | 2 | 23 | 12 | 14 | 28 | 2 | 3 | 22 | 11 | 9 | 2 | 75 |  | 17 | 11 | 6 | 5 | 5 | 14 | 17 | 8 | 34 | 2 | 22 | 2 |
| 14 LeBlanc, Deceiver | 34 | 44 | 41 | 75 | 61 | 53 | 33 | 59 | 67 | 27 | 66 | 95 | 83 |  | 56 | 27 | 55 | 59 | 84 | 42 | 34 | 39 | 55 | 55 | 62 |
| 15 Azir, Emperor of the Sands | 11 | 36 | 34 | 38 | 42 | 14 | 44 | 52 | 55 | 50 | 70 | 94 | 89 | 44 |  | 36 | 30 | 45 | 47 | 41 | 23 | 33 | 12 | 44 | 14 |
| 16 Vex, Gloomist | 36 | 36 | 52 | 62 | 75 | 66 | 31 | 80 | 81 | 55 | 75 | 94 | 94 | 73 | 64 |  | 45 | 69 | 72 | 58 | 53 | 53 | 16 | 75 | 48 |
| 17 Fiora, Grand Duelist | 31 | 47 | 73 | 89 | 67 | 53 | 14 | 55 | 38 | 48 | 83 | 97 | 95 | 45 | 70 | 55 |  | 50 | 86 | 66 | 55 | 64 | 22 | 55 | 50 |
| 18 Mordekaiser, Iron Revenant | 14 | 48 | 39 | 64 | 47 | 14 | 41 | 73 | 50 | 30 | 70 | 97 | 95 | 41 | 55 | 31 | 50 |  | 78 | 41 | 59 | 56 | 27 | 53 | 36 |
| 19 Orianna, Lady of Clockwork | 2 | 22 | 23 | 22 | 23 | 17 | 25 | 28 | 44 | 30 | 61 | 83 | 86 | 16 | 53 | 28 | 14 | 22 |  | 14 | 14 | 56 | 28 | 30 | 20 |
| 20 Rumble, Mechanized Menace | 36 | 53 | 50 | 72 | 61 | 27 | 16 | 72 | 70 | 50 | 53 | 95 | 83 | 58 | 59 | 42 | 34 | 59 | 86 |  | 20 | 69 | 39 | 66 | 36 |
| 21 Volibear, Relentless Storm | 39 | 56 | 73 | 88 | 72 | 52 | 6 | 61 | 41 | 52 | 78 | 100 | 92 | 66 | 77 | 47 | 45 | 41 | 86 | 80 |  | 77 | 50 | 67 | 72 |
| 22 Diana, Scorn of the Moon | 9 | 41 | 23 | 20 | 48 | 33 | 45 | 66 | 80 | 47 | 56 | 78 | 66 | 61 | 67 | 47 | 36 | 44 | 44 | 31 | 23 |  | 30 | 47 | 25 |
| 23 Rek'Sai, Void Burrower | 44 | 62 | 55 | 52 | 36 | 11 | 59 | 55 | 62 | 66 | 91 | 98 | 98 | 45 | 88 | 84 | 78 | 73 | 72 | 61 | 50 | 70 |  | 69 | 28 |
| 24 Kha'Zix, Voidreaver | 19 | 44 | 33 | 45 | 66 | 41 | 20 | 77 | 52 | 45 | 73 | 86 | 78 | 45 | 56 | 25 | 45 | 47 | 70 | 34 | 33 | 53 | 31 |  | 19 |
| 25 Master Yi, Wuju Bladesman | 36 | 75 | 55 | 72 | 58 | 39 | 30 | 73 | 77 | 67 | 84 | 97 | 98 | 38 | 86 | 52 | 50 | 64 | 80 | 64 | 28 | 75 | 72 | 81 |  |
