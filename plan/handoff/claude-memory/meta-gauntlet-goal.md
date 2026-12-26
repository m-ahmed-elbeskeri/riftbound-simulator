---
name: meta-gauntlet-goal
description: User wants every Legend's good community deck (piltoverarchive) played Bo3 with sideboards against the Yi deck, Legend by Legend
metadata:
  type: project
---

User, 2026-10-05: "we can start going legend by legend find good decks for each and play vs the yi deck - can add actual bo3 and sideboard too" (source: https://piltoverarchive.com/decks). Follows [[all-colours-goal]] (whole card pool implemented) and [[yasuo-vs-yi-goal]] (LLM-vs-LLM play, LLM games only).

Built 2026-10-05: sideboards in deck specs (10 or fewer, Tournament Rules 601.1.c; real lists use 8 to 10), a Bo3 match layer (`sim/viewer/match.ts`, `rb.mjs match ...`, PLAYTEST.md section 6), 49 imported decks in `decks/meta/`, gauntlet deck `decks/proper/yi-bo3.json`. Running notes and the results table: `runs/meta/notes.md`.

The site also has a newer set, Radiance (RAD), with Legends and cards not in our card data (Mordekaiser, Ziggs, Evelynn, Orianna, K'Sante, Seraphine, Jarvan IV, a second Ekko); decks using it are skipped.

**Why:** measure the Yi deck against the real field, and exercise the full card pool in real games.
**How to apply:** LLM-vs-LLM matches via the brief `runs/meta/brief-match.md`; record each match in the notes table; engine bugs found in play get fixed with tests.
