---
name: calm-cards-goal
description: User wants every Calm-domain card added to the engine and tested (started 2026-10-03)
metadata:
  node_type: memory
  type: project
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-03T21:48:58.302Z
---

Goal (set 2026-10-03): add all Calm-domain cards to the engine and make sure each works. Extended the same day: also add every legend in the game (49 total; 38 were missing, only 9 of those had their champion in the engine).

Scope at start: 159 unique non-rune Calm cards in engine/reference/riftbound-cards-full.json; 22 already implemented, 137 to add (71 units, 33 spells, 19 gear, 14 legends across OGN, UNL, SFD, VEN, OGS). The user pointed at piltoverarchive.com's Calm filter; the local card JSON has the same cards and is the project's documented source.


Status 2026-10-03: all 159 Calm cards and all 49 legends are in the engine and tested (collection files calm-ogn/unl/sfd/ven.ts, legends.ts; 2010 engine tests pass). champions.ts then added one champion for each of the other 22 legends, so all 49 are buildable in the sim; a 1,000-game soak (sim/cli/soak-collection.ts) runs clean.

Next goal (set 2026-10-03, user: "can you add the rest of the chaos card pool"): all Chaos cards. 157 unique non-rune Chaos cards, 97 missing at the start (OGN 28, OGS 2, UNL 23, SFD 25, VEN 19). Same pattern: chaos-*.ts collection files, a test per ability, ledger entries.

Status 2026-10-03: Chaos done, 156 of 158 names (only the basic Chaos Rune and the "Dark Child - Starter" variant are left out, same as Calm's). The first missing list (%TEMP%/chaos-missing.json) was wrong (it skipped Diana, No Longer Human), so always verify coverage by name against engine/reference/riftbound-cards-full.json, every set. Ban list added the same day (engine BANNED_CARDS; see [[yasuo-vs-yi-goal]] for what's next).

**Why:** they want to grow the playable pool beyond the 8 built-in decks (bot training had plateaued; see [[tier-tuning-upgrade-only]] for tier rules).

**How to apply:** new cards go in collection files registered so the engine coverage test counts them; every ability needs a test that fires it; follow engine/CLAUDE.md (cite rules, abilities as data, write deviations to reference/mechanic-survey.md).
