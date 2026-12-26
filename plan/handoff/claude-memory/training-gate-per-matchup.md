---
name: training-gate-per-matchup
description: "Bot promotion compares each directed deck matchup to the champion's own record there; none may drop, one must rise by X"
metadata:
  node_type: memory
  type: feedback
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-03T20:30:54.511Z
---

Training (sim/cli/exit.ts) promotes a candidate only per directed deck matchup ("Kennen vs Yi" = side playing Kennen vs side playing Yi): the candidate's rate against the champion must match or beat the champion's own rate in that matchup (champion vs itself, cached in baseline.json), and at least one matchup must beat it by --margin points (default 5). The user's example: "last time winrate was 30% e.g. kennen vs yi and if its 35% we can promote". Arena decks default to the proper decks (see [[playtest-proper-decks]]).

**Why:** the user wants no matchup to regress and improvement measured matchup by matchup, not an overall 55% win rate where a gain in one matchup hides a loss in another.

**How to apply:** keep this gate when touching training; don't reintroduce an overall-win-rate bar. The user clarified this twice (first "beat by X in every matchup" was wrong; then "match or better, one better by X", then the per-matchup baseline reading).
