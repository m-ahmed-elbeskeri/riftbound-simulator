---
name: legend-tournament-plan
description: "After the UI work, play the Legends against each other to rank them; only Legends that pass a gate against Yi enter"
metadata:
  node_type: memory
  type: project
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-09T22:06:10.838Z
---

User, 2026-10-09: "after the ui stuff done we can play the legends vs each other to see who's best overall... skip legends that don't really beat yi ever (e.g. yasuo has no chance i think we determined) like an initial gate".

Plan: (1) finish the UI work (the React board check for Ki Barrier needs `npm install` in `engine/` so Vite can build); (2) gate: a Legend enters the tournament only if it has shown it can beat the Yi gauntlet deck (bar used: took at least one game in a Bo3; Yasuo is out without playing, see [[yasuo-vs-yi-goal]]); (3) play the qualifiers against each other, Bo3 with sideboards, to rank them.

Gate status as of 2026-10-09 (27 matches, see `runs/meta/notes.md` and [[meta-gauntlet-goal]]): qualified by beating Yi: Ivern, Azir, Poppy, Kha'Zix, Fiora, Rengar; qualified by taking a game: Vex, Lillia, Kai'Sa, Kennen, LeBlanc, Akali; out: Irelia, Jinx, Annie, Miss Fortune, Jhin, Sivir, Rumble, Zed, Vi, Yasuo; replay owed: Diana (two broken cards when she played); 24 Legends not yet gated.

**Why:** find the best Legend overall without spending matches on decks that cannot compete.
**How to apply:** players use the playbook loop ([[playbook-learning-loop]]). The user has twice interrupted long verify-rebuild-restart-and-launch commands to redirect: say what is about to be launched and keep such steps separate from each other.
