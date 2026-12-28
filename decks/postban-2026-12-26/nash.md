# The deck-choice game's equilibrium: 18 decks, best of three

Pilot `../runs/cloud-results-5/network.pt`. Each deck's weight in the equilibrium mix, by linear programming on the matrix as played. 1 deck has weight; the rest have none, and win under a half against the mix. Then 200 resamples of the games, a seed at a time (seed 1): the equilibrium of each, its weights' mean and middle 95%, and how often each deck has weight at all. The mixes of the resamples had 1 to 5 decks, 3 in the middle.

| Deck | Weight | Resampled: mean | middle 95% | has weight | Against the mix |
|---|---:|---:|---:|---:|---:|
| Vex, Gloomist | 1.000 | 0.502 | 0.000 to 1.000 | 74% | 50.0% +- 0.0 |
| Fiora, Grand Duelist | 0.000 | 0.298 | 0.000 to 1.000 | 57% | 46.9% +- 16.3 |
| Kai'Sa, Daughter of the Void | 0.000 | 0.048 | 0.000 to 0.256 | 43% | 40.6% +- 16.1 |
| Kha'Zix, Voidreaver | 0.000 | 0.068 | 0.000 to 0.350 | 28% | 43.8% +- 16.3 |
| Evelynn, Agony's Embrace | 0.000 | 0.034 | 0.000 to 0.286 | 20% | 46.9% +- 16.3 |
| Kennen, Heart of the Tempest | 0.000 | 0.021 | 0.000 to 0.209 | 17% | 50.0% +- 16.4 |

12 more decks have no weight and had weight in under 10% of the resamples; the JSON has them.
