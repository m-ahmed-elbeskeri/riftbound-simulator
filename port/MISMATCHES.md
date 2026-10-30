# Mismatches the TypeScript may be wrong about

Append-only. When the harness shows the Rust differing and you believe the
TypeScript (the oracle) is the one that is wrong, write it here and keep
porting the TypeScript behaviour. A person decides; a fix then goes into
both engines with a test (plan A6).

Each entry: date, who, the scenario or trace and step, what the TypeScript
does, what the rules say (with the rule number), and the proposed fix.

(none yet)

### 2026-10-30, abilities-core: Cataclysmic Duel kills nobody when a death has a choice of replacement

- **Where:** `engine/src/abilities.ts` `keepOneEach` (line 12597), found
  by reading while porting; no golden scenario or trace reaches it.
- **What TypeScript does:** after every player has chosen, it returns
  `killUnits(state, doomed)` as the effect's outcome. When one doomed unit's
  death has a replacement to order (R372), `killUnits` kills nobody and
  returns `{ state, events: [], choice }`; the `choice` is not part of an
  `EffectOutcome` and nothing reads it, so the spell resolves with every unit
  alive. One way to get there: a player keeps one of three units while
  controlling Zhonya's Hourglass, so its one replacement could save either of
  the two doomed units and `replacementChoices` offers "none" beside it.
- **The rules:** R412 kills "the rest"; R372 has the dying unit's controller
  order the replacements, and the engine's documented deviation for a kill
  that cannot stop to ask is to take the first offered (`killUnitsUnasked`,
  `killTakingFirst`). `killAllUnits` (line 5375) already does that.
- **Proposed fix:** `return killTakingFirst(state, doomed, {})` (or
  `killUnitsUnasked`, as the Mordekaiser branch's `killBatch` does).
- **Rust:** ports the TypeScript as it is.

### 2026-10-30, abilities-core: Bonus Damage and Mel's extra -1 follow a unit's original controller, not its current one

- **Where:** `engine/src/abilities.ts` `bonusDamageFor` (line 12737) and
  `extraMinusMightFor` (line 12768), found by reading.
- **What TypeScript does:** both sum over permanents with
  `permanent.controller === playerId`, the raw field. A take-control effect
  does not change that field; it adds a `setController` modifier, which
  `controllerOf` (layers.ts) reads. So a stolen Annie, Fiery ("Your spells and
  abilities deal 1 Bonus Damage"), a stolen unit wearing Rabadon's Deathcrown,
  or a stolen Mel keeps helping the player who lost it, and not the one who
  controls it.
- **The rules:** "your" in a permanent's ability is its current controller;
  the engine reads it that way everywhere else through `controllerOf`, and the
  rules say so where they spell it out (R190.6.d for a battlefield's "you",
  R824.1.c.1 for [Level] following a change of controller). I found no rule
  that keeps "you" with the controller a permanent had before.
- **Proposed fix:** `controllerOf(state, permanent.cardId) === playerId` in
  both loops.
- **Rust:** ports the TypeScript as it is.
