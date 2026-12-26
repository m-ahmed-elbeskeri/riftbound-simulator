---
name: playtest-proper-decks
description: "Bot playtests use only the proper decks: yi, vex, kennen (built in) and irelia (decks/proper/)"
metadata:
  node_type: memory
  type: feedback
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-03T18:53:55.584Z
---

For games against the bot (mirror matches, playtests), use only the proper decks: the built-in Yi, Vex and Kennen lists (client aliases `yi`, `vex`, `kennen`), plus Irelia, Blade Dancer (`decks/proper/irelia.json`, alias `irelia`), a list the user sent on 2026-10-03. The other built-in lists (rengar, leblanc, akali, diana, teemo) are starter decks, and `decks/evolved/` was mutated from them, so neither counts. Mirror tests are 3 games per deck "so it's fair". I once wrongly used decks/evolved; the user corrected it.

**Why:** the user wants results on real, tuned decks; the stock lists are starter-level and skew the comparison.

**How to apply:** follow `sim/playtest/PLAYTEST.md` (procedure, client, seats, at most 3 games in parallel, results in runs/playtest/results.md). The user also asked that such procedures live in the repo's CLAUDE.md / AGENTS.md so any agent can run them.
