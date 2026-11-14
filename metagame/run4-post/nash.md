# The deck-choice game's equilibrium: 27 decks, best of three

Pilot `../runs/ppo/run4/latest.pt`. Each deck's weight in the equilibrium mix, by linear programming on the matrix as played. 3 decks have weight; the rest have none, and win under a half against the mix. Then 200 resamples of the games, a seed at a time (seed 1): the equilibrium of each, its weights' mean and middle 95%, and how often each deck has weight at all. The mixes of the resamples had 2 to 9 decks, 5 in the middle.

| Deck | Weight | Resampled: mean | middle 95% | has weight | Against the mix |
|---|---:|---:|---:|---:|---:|
| Fiora, Grand Duelist | 0.565 | 0.201 | 0.000 to 0.528 | 68% | 50.0% +- 4.7 |
| Lillia, Bashful Bloom | 0.391 | 0.318 | 0.095 to 0.523 | 100% | 50.0% +- 6.7 |
| Rek'Sai, Void Burrower | 0.043 | 0.058 | 0.000 to 0.165 | 80% | 50.0% +- 6.4 |
| Vex, Gloomist | 0.000 | 0.073 | 0.000 to 0.275 | 66% | 48.8% +- 8.1 |
| Volibear, Relentless Storm | 0.000 | 0.157 | 0.000 to 0.562 | 65% | 48.2% +- 8.1 |
| Fiora, Grand Duelist | 0.000 | 0.069 | 0.000 to 0.327 | 42% | 47.6% +- 8.2 |
| LeBlanc, Deceiver | 0.000 | 0.033 | 0.000 to 0.182 | 35% | 49.5% +- 7.9 |
| Master Yi, Wuju Bladesman | 0.000 | 0.031 | 0.000 to 0.221 | 26% | 46.2% +- 8.2 |
| Volibear, Relentless Storm | 0.000 | 0.036 | 0.000 to 0.317 | 25% | 46.7% +- 8.2 |
| Mordekaiser, Iron Revenant | 0.000 | 0.016 | 0.000 to 0.162 | 24% | 43.3% +- 7.6 |

17 more decks have no weight and had weight in under 10% of the resamples; the JSON has them.
