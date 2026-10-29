# Brief: Radiance (RAD) cards

Radiance is the sixth set: 166 new cards in eight groups (`fury-rad`,
`calm-rad`, `mind-rad`, `body-rad`, `chaos-rad`, `order-rad`, `multi-rad`,
`neutral-rad`). Your group and your role (foundation, implement or review) are
in your prompt. Repo root: `C:\Users\A\Downloads\riftbound-simulator`.

**Read `runs/card-todo/BRIEF.md` first.** Everything in it applies: the file
layout (`runs/card-todo/<group>.json`, `engine/src/decks/<group>.ts`,
`engine/tests/<group>.test.ts`, `engine/tests/ledger/<group>.ts`, all already
created and registered), how to build a card, the shared-file rules, the
checks and the report. This file only adds what is different for Radiance.

## The card lists

`runs/card-todo/<group>.json` has, per card: `name`, `cardType`, `superType`
(champion or signature, when it has one), `domain`, `text` (current official
wording, the four Radiance errata applied), `effect` and `mightBonus` (on
Equipment: the text and Might it gives the unit it is attached to), `energy`,
`might`, `power`, `tags`, `rarity`. `:rb_energy_N:` is Energy, `:rb_rune_rainbow:`
is Power of any domain, `:rb_rune_fury:` is Fury Power, `:rb_exhaust:` is
exhaust, `:rb_might:` is Might.

The official gallery has wrong types, domains and tags on many Radiance
cards, so the list was corrected from a second source
(`engine/reference/CARD-DATA-SOURCE.md`, "Radiance"). Trust your JSON. If a
card's type or domain still looks wrong against its own text (a "spell" with
Might, a gear with no way to act), say so in your report and build what the
text says.

## Rules for the new mechanics

- **`engine/reference/riftbound-core-rules-2026-10-09.md`** is the Core Rules
  that ship with Radiance. `riftbound-core-rules.md` (2026-07-16) is what the
  existing engine cites and it stays, because the update renumbers part of
  section 4. For anything new in Radiance, read and cite the new file, and
  mark the citation: `R830.1.b (2026-10-09)`.
- **`engine/reference/radiance-rules-update.md`** has the official rulings
  for the set. Read it before building any card it names: Ekko's Legend
  ("Kill me at end of turn" means this turn only), Gutter Guardian (a facedown
  card can't be shown off), Chronobreak (order of return), Transpositionist
  (reads the unit's Might as it was), Orianna's Legend (a gear that becomes a
  unit detaches; a Deploy gear that becomes a unit at an enemy battlefield
  contests it), Neeko (the three Legends are a deckbuilding choice, shared by
  all copies), Primordial Roar (Show Off locks the Might in), Ahri, Confident
  (what counts as reducing Might).
- New keywords: **Deploy** (R830: gear played only to a battlefield, any
  battlefield; not recalled; killed when an opponent holds there; can be
  moved by effects that say so), **Disarm X** (R831: one attack trigger per
  unit, the values summed, "give an enemy unit here -X Might this turn"),
  **Show Off** (R832: as you play the card you may reveal a matching card
  from hand or pick a matching friendly object on the board; what you showed
  off is locked in at that moment). The **Bomb** gear token is in R187.
- Units cannot be attached to anything (R143.5, R718.6): a gear that becomes
  a unit detaches.

## Shared mechanics are built first

Two foundation agents build the mechanics several groups need, before the
groups start: Deploy and gear at battlefields, the Bomb token, Disarm, Show
Off, "when I become exhausted", "when you play a card with Energy cost 7 or
more", "when you play a card from face down", and "banish the top card of your
Main Deck; you may play it until your next Ending Phase". They record what
they built, with the builder or field to use, under **"Radiance foundation"**
at the end of `runs/card-todo/ENGINE-LOG.md`. **Group agents: read that
section before writing a card, and use what is there.** Do not build a second
Deploy, Disarm or Show Off. If the foundation falls short for one of your
cards, extend it (small, additive, with a test) and add a line to the log.

Anything else your group needs follows the usual claim-first rule in
`ENGINE-LOG.md`.

## The simulator must keep working

The bot and the playtest client sit on top of the engine. If you add a new
kind of pending prompt, a new action type or a new place a card can be, check
the simulator still handles it: `npm run typecheck` and `npx vitest run` at
the repo root (the sim suite), as well as the engine's. A new prompt needs a
readable label in `sim/moves.ts` (look at how `chooseTargets` or
`confirmOptional` are labelled). Do not run `npm run build:sim` and do not
start a server.

## Checks and report

As in `BRIEF.md`, plus the root typecheck and root suite. The engine
typecheck has old errors only under `src/ui/`, `src/server/index.ts` and
`scripts/smoke.ts` (packages not installed): ignore those, add no others.
In your report, add: any card whose list entry looked wrong, and any ruling
from `radiance-rules-update.md` you implemented, with the test that pins it.
