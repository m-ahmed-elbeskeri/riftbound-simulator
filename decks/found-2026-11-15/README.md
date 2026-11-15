# Decks the deck finder found (2026-11-15)

`python -m rift.deck_finder` (plan C11), first run: the 25 Legends of the field after the 2026-11-23 bans, two epochs of
eight generations with a training turn between, run 4's network then the network trained with the found decks.
Each deck here is a Legend's best found deck (`found`) or one of the best decks not close to any tournament list
(`new`), with its rate in the final check: best of three against the second epoch's field, 400 matches a deck
under each of two networks (the trained one and run 3's), the worse of the two. That field gave a quarter of its
weight to four weak new decks (a bug since fixed), so every rate is several points high; the order is the useful part.

| Deck | Legend | Kind | Worse rate |
|---|---|---|---:|
| `found-gloomist-adbd57f1b98c077e.json` | Vex, Gloomist | found | 81.0% |
| `found-bashful-bloom-6d558a8e57e797e0.json` | Lillia, Bashful Bloom | found | 76.5% |
| `found-grand-duelist-6e468e302e75a5ec.json` | Fiora, Grand Duelist | found | 76.0% |
| `found-void-burrower-70d0ba6afe112832.json` | Rek'Sai, Void Burrower | found | 70.2% |
| `found-daughter-of-the-void-6be2993ecf029596.json` | Kai'Sa, Daughter of the Void | found | 69.0% |
| `found-mechanized-menace-ccacf30ada933e67.json` | Rumble, Mechanized Menace | found | 68.2% |
| `found-wuju-bladesman-5eb8c515bb46dba6.json` | Master Yi, Wuju Bladesman | found | 67.5% |
| `found-agonys-embrace-cc9bf9bd0ca89f35.json` | Evelynn, Agony's Embrace | found | 64.8% |
| `new-daughter-of-the-void-242e3924eb4bd684.json` | Kai'Sa, Daughter of the Void | new | 48.8% |
| `new-wuju-bladesman-cfd40fe0b1ab6b6c.json` | Master Yi, Wuju Bladesman | new | 44.2% |
| `new-wuju-bladesman-a1c9c789a0d109b2.json` | Master Yi, Wuju Bladesman | new | 43.8% |
| `new-daughter-of-the-void-bda19380b48f487d.json` | Kai'Sa, Daughter of the Void | new | 42.5% |
| `new-wuju-bladesman-a049930824aa1573.json` | Master Yi, Wuju Bladesman | new | 41.2% |
| `new-wuju-bladesman-7b1d83c2470d833e.json` | Master Yi, Wuju Bladesman | new | 41.2% |
| `new-wuju-bladesman-df0ae4d0e6c91f32.json` | Master Yi, Wuju Bladesman | new | 40.5% |
| `new-wuju-bladesman-1e9ec97f73d912ed.json` | Master Yi, Wuju Bladesman | new | 39.8% |
