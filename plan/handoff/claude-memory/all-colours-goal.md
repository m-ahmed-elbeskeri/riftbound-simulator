---
name: all-colours-goal
description: User asked (2026-10-04) to implement every remaining card in every colour fully; 18 parallel agent groups set up under runs/card-todo/
metadata:
  node_type: memory
  type: project
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-04T22:05:09.378Z
---

User, 2026-10-04: "implement the cards for every other colour fully" (after Calm and Chaos were done, see [[calm-cards-goal]]).

About 520 card names were missing: Fury 114, Mind 99, Body 107, Order 125, 17 two-domain, 55 colourless (mostly battlefields). Split into 18 groups (`<domain>-<set>`, OGS folded into OGN, plus `multi` and `neutral`), card lists in `runs/card-todo/<group>.json`, shared brief `runs/card-todo/BRIEF.md`, engine-mechanic claims in `runs/card-todo/ENGINE-LOG.md`. Each group has `engine/src/decks/<group>.ts`, `engine/tests/<group>.test.ts`, and its own ledger `engine/tests/ledger/<group>.ts` (merged into `COLLECTION_TARGETED` in tests/collection-abilities.ts), all pre-registered so agents never edit shared registries.

Count coverage against the full pool (`CARD_POOL` in sim/cards.ts), not `COLLECTION`: the latter misses cards defined in the built-in deck files.

Status 2026-10-05: done. Every card name in the data is in the pool (tokens/markers are engine-internal); engine suite 3202 tests, soak clean; all 49 Legends buildable. unit tokens with no named location now ask base or a controlled battlefield (createToken default). See runs/card-todo/STATUS.md for open points (Elder Dragon Demacia tag, mind-ven not re-reviewed).

**Why:** grow the playable pool to the whole card set.
**How to apply:** when agents finish, verify by name coverage, run the full engine and sim suites, soak the pool (`npx tsx sim/cli/soak-collection.ts`), and integrate engine changes made concurrently.
