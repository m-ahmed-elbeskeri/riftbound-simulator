# Decks the deck finder found (2026-11-16)

`python -m rift.deck_finder` (plan C11), second run: the 25 Legends of the field after the 2026-11-23 bans, two
epochs of eight generations, run 4's network for the first and the network of the training turn between them
(`pilot-1.pt`) for the second. One deck a Legend: the finder's newest confirmed deck, or, where the check measured
several, the best of them. Everything the run wrote, the new decks included, is on the `finder-results-2` branch.

- **Check:** best of three against the second epoch's field (29 decks), 400 matches a deck under each of two
  networks (`pilot-1.pt` and `runs/home/best.pt`), the worse of the two.
- **Held-out:** the same against 33 lists of Legends outside the search's field, decks it never played.
- **Against what it replaced:** an epoch's confirmation is single games on 500 fresh units against the Legend's deck in
  that epoch's field (the tournament list, or the first epoch's find), the difference and its standard error in
  points; the check's column is the best-of-three difference from the Legend's tournament list under each network.
- **Confirmed:** ahead by two standard errors in an epoch's confirmation, or under both networks in the check.

| Deck | Legend | Check | Held-out | Against what it replaced | Confirmed |
|---|---|---:|---:|---|---|
| `found-gloomist-4fd9cd6e197dd503.json` | Vex, Gloomist | 68.0% | 76.5% | epoch 1: +3.0 (1.9) vs the list; check: +5.2 (3.1) / +2.8 (3.3) | no |
| `found-bashful-bloom-4a1b919002725c85.json` | Lillia, Bashful Bloom | 66.2% | 84.0% | epoch 1: +1.8 (1.9) vs the list; check: +4.5 (3.2) / +7.2 (3.3) | no |
| `found-daughter-of-the-void-a910c6196f68bee6.json` | Kai'Sa, Daughter of the Void | 64.2% | 85.8% | epoch 1: +6.3 (2.0) vs the list; check: -0.2 (3.4) / +2.0 (2.8) | yes |
| `found-relentless-storm-3ad87d2ca0dd2025.json` | Volibear, Relentless Storm | 63.0% |  | epoch 0: +4.8 (1.9) vs the list | yes |
| `found-wuju-bladesman-b3b5b131201f62f3.json` | Master Yi, Wuju Bladesman | 58.0% | 76.5% | epoch 1: +3.8 (2.0) vs the list; check: +1.2 (3.1) / +4.0 (3.2) | no |
| `found-scorn-of-the-moon-3aa0fa99eb418f10.json` | Diana, Scorn of the Moon | 54.5% |  | epoch 0: +9.2 (2.1) vs the list | yes |
| `found-rogue-assassin-b0744f215e40aa4f.json` | Akali, Rogue Assassin | 53.8% | 79.0% | epoch 1: +1.3 (1.9) vs its first-epoch deck; check: +10.0 (3.3) / +15.8 (3.2) | yes |
| `found-mechanized-menace-adaae44ddcc488cc.json` | Rumble, Mechanized Menace | 52.8% |  | epoch 0: +3.2 (2.1) vs the list | no |
| `found-void-burrower-0f1fe517718ebddc.json` | Rek'Sai, Void Burrower | 51.0% |  | epoch 0: +5.5 (2.0) vs the list | yes |
| `found-the-exile-e9e2ee251a96d5dd.json` | Riven, The Exile | 47.2% |  | epoch 0: +10.2 (2.2) vs the list | yes |
| `found-voidreaver-46177204640b783b.json` | Kha'Zix, Voidreaver | 46.5% | 69.8% | epoch 1: +2.8 (2.0) vs the list; check: +0.2 (3.4) / +3.0 (3.2) | no |
| `found-heart-of-the-tempest-82b51e502aa73154.json` | Kennen, Heart of the Tempest | 40.8% |  | epoch 0: +5.8 (2.0) vs the list | yes |
| `found-lady-of-clockwork-46bba96f37e9fa86.json` | Orianna, Lady of Clockwork | 31.8% |  | epoch 0: +8.3 (2.0) vs the list | yes |
| `found-boy-who-shattered-time-f4165a594b196432.json` | Ekko, Boy Who Shattered Time |  |  | epoch 1: +4.5 (1.8) vs its first-epoch deck | yes |
| `found-deceiver-9770348234ea8335.json` | LeBlanc, Deceiver |  |  | epoch 1: +6.5 (2.0) vs the list | yes |
| `found-bloodharbor-ripper-744b0666c7945f5c.json` | Pyke, Bloodharbor Ripper |  |  | epoch 1: +6.2 (1.6) vs the list | yes |
| `found-defender-of-tomorrow-07825ffcd655b05b.json` | Jayce, Defender of Tomorrow |  |  | epoch 1: +7.4 (1.7) vs the list | yes |
| `found-herald-of-the-arcane-3c1e2bc11e4d8c2b.json` | Viktor, Herald of the Arcane |  |  | epoch 1: +8.1 (2.0) vs the list | yes |
| `found-iron-revenant-fb646765dbeb1289.json` | Mordekaiser, Iron Revenant |  |  | epoch 1: +5.6 (1.9) vs the list | yes |

No deck for Evelynn, Irelia, Azir, Ornn, Rengar or Fiora: nothing the finder found beat their tournament lists
(Fiora's best was behind hers in its epoch and in the check). The new decks, from scratch, all lost to their
Legend's list, by 4 to 43 points, and are not here.
