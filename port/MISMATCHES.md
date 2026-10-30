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

### 2026-10-30, actions port: Deflect tax kept by a trigger that is then declined

Found while porting, not from a harness run (nothing in actions.rs is
reachable yet). `payTriggerCosts` (actions.ts:977) pays the Deflect tax first
(`payTriggerDeflect`). Then, if the trigger's own cost list cannot be paid,
it takes the ability off the chain in one of two ways. Before asking for cost
choices it uses `declined(untaxed)`: the tax is undone. After the choices are
in, when `payTriggerCostList(..., false)` fails, it uses `declined(state)` on
the taxed state: the runes recycled and the pool Power spent for Deflect stay
spent, for an ability that never finalized. R383.3.b.1: "The cost must be
paid in order to finalize the Triggered Ability to the Chain"; R809.1.c's tax
is part of that cost, so an ability that does not finalize should not have
paid it. Proposed fix: `return declined(untaxed)` at actions.ts:1066 too. The
Rust ports the TypeScript as written.

### 2026-10-30, actions port: `owedOn`'s "for each friendly unit" ignores control changes

Found while porting. `owedOn` (actions.ts:2948) counts `lessPerFriendly`
units with `permanent.controller === controller`, the raw field. A gain of
control (`gainControl`, abilities.ts:4437) never writes that field; it adds a
`setController` modifier, which `controllerOf` (layers.ts:1519) reads. So a
unit taken from its owner still counts toward the owner's discount (Bashful
Bloom: "costs [1] less for each friendly unit with [Temporary]") and not
toward its new controller's. Friendly means controlled by you, and R359.3.f.4
reads friendly and enemy status as of execution. Proposed fix: use
`controllerOf(state, permanent.cardId) === controller`. The Rust ports the
raw field read.

### 2026-10-30, actions port: `activateAbility` accepts surplus `costChoices` (low priority)

`playUnitFromHand` and `playSpell` refuse an action whose `costChoices` has
more entries than there are choosing costs (`wrongCostChoiceCount`,
actions.ts:1869 and 2350). `activateAbility` (actions.ts:3438-3455) checks
only the `exhaustLegend` half and silently ignores extra entries. Since
`legalActions` never builds such an action, only a hand-built action sees
the difference. Proposed fix, if wanted: the same `costChoices.length >
choiceIndex` check after the cost loop. The Rust ports the TypeScript as
written.

### 2026-10-30, layers port: stored controller read where the layered one is meant

Found reading the code while porting `layers.ts`, not from a harness
difference (the Rust ports the TypeScript behaviour as it is).

- **What the TypeScript does.** Four readers in `engine/src/layers.ts` ask
  `permanent.controller` (the stored field) instead of `controllerOf`
  (stored field plus `setController` modifiers): `holds` for
  `powerSpentAtLeast` (`state.players[subject.controller]`, Sivir,
  Mercenary, chaos-sfd.ts:278-279) while its neighbours
  `spellEnergySpentAtLeast`, `runesAtLeast`, `xpAtLeast` use `controllerOf`;
  `handGrantsFrom` and `offHandGrantsFrom` (`permanent.controller !==
  playerId`, Jax, Unmatched; Jarvan IV, Martial Paragon; Rek'Sai, Breacher);
  `equipmentGrantsFrom` (`state.permanents[gearId]?.controller`, Purifier).
  `computeCharacteristics` also passes `subject.controller` to
  `handGrantsFrom`.
- **What the rules say.** R477.1.a makes Controller a trait changed through
  the layers, and "you" on a permanent is its current controller (the
  TypeScript says so itself for [Level], R824.1.c.1). After Hostile
  Takeover (a `setController` modifier) a stolen Sivir would read her
  previous controller's Power spent, and a stolen Jax would keep granting
  [Quick-Draw] to his previous controller's hand.
- **Proposed fix.** Read `controllerOf(state, permanent.cardId)` in those
  four places (and for the subject in `computeCharacteristics`), with a
  test that steals each card.

### 2026-10-30, layers port: duplicate keywords on a card off the board

- **What the TypeScript does.** `computeCharacteristics`' printed path
  (layers.ts, `printed()`) builds `keywords` as `[...printedKeywords,
  ...fromHand.filter((k) => !printedKeywords.includes(k))]`: a keyword
  granted twice to a card in hand (two copies of Jax, Unmatched each
  granting [Quick-Draw] to an Equipment) appears twice in `keywords`, and
  `keywordCounts` counts 2.
- **What the rules say.** `Characteristics.keywords` is documented as
  "deduplicated" (R816.2, R819.2: most keywords are redundant in
  multiples); the on-board path dedupes `keywords` and keeps the count.
- **Proposed fix.** Dedupe `fromHand` before appending (keeping the count
  in `keywordCounts` if a multiple matters). Harmless today as far as seen:
  nothing found that reads a hand card's `keywords` by position or length.

### 2026-10-30, costs: `payNow` never combines the rune pool with runes

- **Where.** `engine/src/pay-now.ts:23-59`. This was found while porting;
  no golden scenario shows it.
- **What TypeScript does.** If the pool cannot cover the whole cost alone,
  `payNow` pays it entirely from runes: it exhausts ready runes for the
  Energy and recycles runes for the Power. The pool is left untouched. Two
  results follow:
  - A player with [1] in the pool and one ready rune is refused a [2]
    payment.
  - A player with part of the cost floating in the pool pays all of it
    from runes, and the floating resources stay where they are.
- **What the rules say.** R357.1 says to "pay the combined Energy cost …
  and Power cost". R357.1.a lets resources be added while paying (R165
  Rune Pools), so the pool and newly added resources pay together.
- **Proposed fix.** Spend what the pool can cover, then pay the remainder
  from runes. Do this only if a person agrees: Unlicensed Armory's death
  replacement is the only caller today. Ported as written.

### 2026-10-30, costs: a second waiting "next spell / next card" grant goes to the following play

- **Where.** These were found while porting; no golden scenario shows them.
  - `costing.ts:163` (`nextSpellBonusSpent`) moves only the first
    `nextSpellBonusDamage` grant onto a played spell.
  - `costing.ts:126` (`consumeDiscount`) and `costing.ts:1191`
    (`totalCostOf`) take only the first `pendingDiscounts` entry that
    reaches the card.
- **What TypeScript does.** With two Ravenborn Tome grants, or two
  "discountNextCard" discounts, waiting for one player, the next play gets
  one and the play after it gets the other.
- **What the rules say.** Each grant reads "the next spell you play this
  turn", and both name the same spell. R356.4.d / R356.4.d.1 apply every
  discount on the total, in any order. That suggests both should apply to
  the same next play.
- **Proposed fix.** Apply and consume every reaching grant at once. This is
  a rules reading for a person to confirm. Ported as written.

### 2026-10-30, combat port: combat reads the stored controller where the layered one is meant

Found reading the code while porting `combat.ts`, `showdown.ts` and
`turn.ts`, not from a harness difference (the Rust ports the TypeScript
behaviour as it is). The same family as the layers entry above.

- **What the TypeScript does.** Several combat readers ask
  `permanent.controller` (the stored field) instead of `controllerOf`
  (stored field plus `setController` modifiers):
  - `isCombatAt` (combat.ts:105-110) counts `unit.controller`, so a unit
    taken with Hostile Takeover (`takeControl`, `contest: true`) at a
    battlefield where only its previous controller's units stand is not a
    combat: `openShowdown` opens a plain showdown, `closeShowdown` takes the
    non-combat path, and `unitsAtByController` (layered) then finds two
    holders and only lifts Contested. The comment at abilities.ts
    `takeControl` says the cleanup "stages a combat if enemies are there".
  - `resolveCombatAftermath`'s `holders` (combat.ts:1003) is
    `unit.controller`, while its sides and the result above it use
    `controllerOf`: a stolen survivor can make a sole holder of the wrong
    player, or two holders where there is one.
  - `killOutright`'s `alone` (combat.ts:702-707, Lonely Poro's "died
    alone") compares stored controllers.
  - Smaller: the `designated` and `damageDealt` events' `playerId`
    (combat.ts:278, 433), the cleanup's gear recall to
    `permanent.controller`'s base (showdown.ts:444-451) and a detached gear
    sent home in `killOutright` (`loose.controller`, combat.ts:676), and
    `skipsDrawPhase` (turn.ts:192).
- **What the rules say.** R477.1.a makes Controller a trait changed through
  the layers; R462 has combat "between Units controlled by exactly two
  players", R466.5 gives control to whoever controls the units left, and
  R149.3 recalls gear to "its controller's Base".
- **Proposed fix.** Read `controllerOf(state, unit.cardId)` at those sites,
  with a test that steals a unit standing beside its previous controller's
  units and runs the cleanup and a combat.

### 2026-10-30, combat port: a "this combat" damage replacement ends with no event

- **What the TypeScript does.** `resolveCombatAftermath` (combat.ts:1049-1052)
  reports `modifiersExpired` (`thisCombat`) only when
  `ended.modifiers.length` changed, though `expireModifiers` also drops
  damage replacements of that duration. The Expiration Step
  (turn.ts:421-430) compares the whole state and reports either.
- **What the rules say.** Nothing requires the event; it is the engine's
  own notice. Low priority: no card in the pool appears to make a
  `thisCombat` damage replacement.
- **Proposed fix.** Compare `ended !== current` (or both lengths), as
  turn.ts does.
