---
name: yasuo-vs-yi-goal
description: "After all Chaos cards are in, iterate a Yasuo-legend deck vs the Master Yi proper deck until it nearly always wins"
metadata:
  node_type: memory
  type: project
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-04T14:37:16.672Z
---

Queued 2026-10-03, to start once every Chaos (purple) card is added and tested (see [[calm-cards-goal]]).

Play self-vs-self games: a Yasuo legend deck against the Master Yi proper deck (`yi`). Between games, tweak the Yasuo list (cards, runes, battlefields) to find a deck that basically always beats Yi. Decks must pass the ban list (engine `BANNED_CARDS`).

Update 2026-10-03: the user clarified it is LLM vs LLM (Claude agents on both seats via sim/playtest/rb.mjs, opponent spec "human", server on port 5290), not bot self-play. Then added: the deck must also beat the Irelia proper deck (decks/proper/irelia.json) pretty consistently. Deck versions in decks/yasuo/, notes in runs/yasuo-vs-yi/notes.md.

Update 2026-10-04: the user said to focus on Yi (the harder matchup): most games go against Yi, with an Irelia check only for a promising list. They also asked for drastic changes after bad losses, and to include fundamentally strong cards (Astral Heron, Vilemaw, Fizz, Star-Crossed). No fast-AI screening: LLM games only.

Concluded 2026-10-04: after 59 LLM games (7 Yasuo wins, about 12%) and a final 6-game check (v10a Vex Stun 0-6, the user's posted Windrider Movement list 0-6), the user asked whether to give up and chose the final check; the answer is that no Yasuo list beats Yi consistently. Irelia baseline went 1-2 vs Yi. Don't resume the Yasuo search unless the user asks.

**Why:** the user wants a counter-deck to Yi and Irelia found by iteration.
**How to apply:** use the playtest setup in sim/playtest/PLAYTEST.md. Keep the game logs (game ids / replays) and a running notes file (e.g. runs/yasuo-vs-yi/notes.md) recording each game's result, the deck change, and any cool strategies, lines or ideas found, as the user asked. Report the final list and win rate.
