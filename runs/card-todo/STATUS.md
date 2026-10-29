# Status

## Radiance (2026-10-13 to 2026-10-14): done

- 167 new cards in eight `*-rad` groups, all implemented and reviewed clause
  by clause. Card RAD-044, Hunting Blind (Calm gear), appeared in the sources
  after release and was added to calm-rad on 2026-10-29.
- Final checks (2026-10-14): engine 3981/3981 (135 files), sim 101/101 (14
  files), both typechecks clean (the old ws/react errors aside), coverage
  passing, `soak-collection.ts 3 11` 174 games with none unfinished and no
  errors, `npm run build:sim` rebuilt.
- Card data corrected after the build: Runeblade Anvil's kill cost is
  [2][Fury] (the printed card), not the gallery's Chaos rune.
- Bugs in older cards found and fixed on the way: pending triggers dropped
  when the oldest had no target (actions.ts `awaitDecisions`), "look at the
  top, you may draw" putting a fake "none" card in hand, two facedown cards
  lost in one cleanup, Jhin's [Add] missing its Power, [Add] triggers going
  on the chain (R430.2, now resolved at once), Arise! not readying a Mech,
  Kharox's played unit going to the wrong trash, Ancient Warmonger counting
  attached Equipment, Zhonya's Hourglass looping as its own replacement
  (R370.2), "when you play a card" firing once per batch instead of once per
  card, and split damage adding Bonus Damage per target instead of once
  (R715.3; Volibear, Alpha Strike).
- The soak now reports a game that hit an engine error as an error (it used
  to count it as unfinished).
- What is still approximate is at the end of
  `engine/reference/mechanic-survey.md`; how each group was built is in
  `ENGINE-LOG.md` under "Radiance foundation".

## Official errata for the older sets (2026-10-29): done

- `engine/reference/errata.md` lists all 55 errata'd cards from Origins to
  Vendetta (the gallery shows printed wording, so the card data had missed
  them). Audit: 9 behaviour fixes (Dazzling Aurora, Nocturne, Horrifying,
  Unlicensed Armory, Kato the Arm, Rek'Sai, Swarm Queen, Void Rush, Yone,
  Blademaster, Emperor's Dais, Gangplank, Naval; plus Blood Rush earlier),
  22 text-only updates, 24 already current. The card data now carries the
  errata wording.
- Final checks after the audit, Hunting Blind and the round 2 bug fixes:
  engine 4016/4016 (137 files), sim 114/114 (15 files), both typechecks
  clean, soak `3 12` 174 games clean, `npm run build:sim` rebuilt.

## Earlier sets (2026-10-05): done

- All 18 groups implemented and reviewed; cross-cutting follow-up pass done.
- Engine suite 3202/3202 (119 files), sim 27/27, both typechecks clean
  (pre-existing ws/react type errors aside), soak 147 games clean
  (`soak-collection.ts 3 11`).
- Name coverage complete; the only data names not in the pool are
  tokens/markers the engine models itself (tokens.ts, `buffed`, player `xp`).
- Elder Dragon's "Demacia" tag is kept (the user confirmed it); mind-ven was
  not re-reviewed clause by clause; the React UI change for Ki Barrier is
  covered by logic tests only (vite build fails here on a missing module).
- Nothing committed.
