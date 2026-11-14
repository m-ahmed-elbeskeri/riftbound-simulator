# The deck-choice game's equilibrium: 25 decks, best of three

Pilot `../runs/ppo/run4/latest.pt`. Each deck's weight in the equilibrium mix, by linear programming on the matrix as played. 3 decks have weight; the rest have none, and win under a half against the mix. Then 200 resamples of the games, a seed at a time (seed 1): the equilibrium of each, its weights' mean and middle 95%, and how often each deck has weight at all. The mixes of the resamples had 1 to 5 decks, 3 in the middle.

| Deck | Weight | Resampled: mean | middle 95% | has weight | Against the mix |
|---|---:|---:|---:|---:|---:|
| Jayce, Defender of Tomorrow | 0.520 | 0.414 | 0.000 to 0.619 | 94% | 50.0% +- 4.0 |
| Lillia, Bashful Bloom | 0.280 | 0.208 | 0.000 to 0.476 | 78% | 50.0% +- 6.5 |
| Riven, The Exile | 0.200 | 0.307 | 0.000 to 1.000 | 92% | 50.0% +- 6.8 |
| Rek'Sai, Void Burrower | 0.000 | 0.038 | 0.000 to 0.326 | 30% | 42.7% +- 6.9 |
| Viktor, Herald of the Arcane | 0.000 | 0.018 | 0.000 to 0.121 | 27% | 45.8% +- 5.7 |

20 more decks have no weight and had weight in under 10% of the resamples; the JSON has them.
