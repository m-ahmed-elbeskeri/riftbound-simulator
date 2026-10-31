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

**Outcome: fixed in 76b45f4** (tests: `engine/tests/fixes-a.test.ts`). R477.1.a, R191.5.a. The proposed fix was not enough for Rabadon's Deathcrown: a stolen wearer's gear stays its old controller's (R718.5.f), so `controllerOf(gear)` still says the old player. R718.3 appends the text to the Top-Most Card, so the gear's bonus reads the host's controller, and R719.5 gives none once the host has gone. Annie and Mel read their own controller.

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

**Outcome: fixed in 65188e8** (tests: `engine/tests/fixes-a.test.ts`). R477.1.a, R359.3.f.4.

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

**Outcome: fixed in 49893e7** (tests: `engine/tests/fixes-a.test.ts`). R477.1.a. `equipmentGrantsFrom` reads the gear's own controller, not its wearer's (R718.5.e/f): Akshan's taken Equipment changes whose Purifier it answers to, a stolen wearer's does not.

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

**Outcome: fixed in 8358258** (test: `engine/tests/fixes-a.test.ts`). R819.2. `keywords` is deduplicated, `keywordCounts` keeps the multiple, as on the board. No game changes: nothing read the duplicate.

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

**Outcome: fixed in 55cda50** (tests: `engine/tests/fixes-a.test.ts`). Every listed site was wrong; none was right as it stood:
- `isCombatAt`: R463 (2026-10-09), "units controlled by two opposing players". Hostile Takeover beside the taken unit's old friends is now a combat. Taking the only enemy out of a combat showdown now goes the way a side leaving goes (`closeShowdown`): no damage step and no `combatResolved`, where the old read ran an empty damage step and reported a winner. That path skips R468.3's result for every side that leaves, kills included; written down in `engine/reference/mechanic-survey.md`.
- `holders`: R468.5. `alone`: R740.2.a, "no other friendly units".
- `designated`'s player: R466.2.c.3, and it decides "a friendly unit attacks". `damageDealt`'s player in combat: only a `friendly`/`enemy` `damaged` trigger could tell, and no card has one.
- Cleanup's gear recall: R149.3. `skipsDrawPhase`: R477.1.a, reachable through Akshan, Mischievous.
- `killOutright`'s loose gear: not the plain `controllerOf(state, gear)` the entry proposed. `state` there is the board before the kills, where Akshan is still standing, and "until I leave the board" is already over: `controllerOnceGone` reads it as of after the batch (R719.5).

Left as it is: `unitKilled.playerId` is the owner, and a Deathknell is its owner's (R191.5.a.1).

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

### 2026-10-30, play port: an Additional Turn queued for a player who concedes crashes the game

- **Where:** `engine/src/concede.ts` `removePlayer` (line 84), which leaves
  `extraTurns` and `resumeAfterExtraTurns` as they are; `engine/src/turn.ts:440`
  (`handover`) then opens a turn for whoever is queued. Found by reading; no
  golden scenario or trace reaches it.
- **What TypeScript does:** confirmed on the engine with a three-player game,
  `extraTurns` set to `["p2"]` by hand: p2 concedes (accepted, `extraTurns`
  still `["p2"]`, `turnOrder` `["p1","p3"]`), then p1's `endTurn` throws
  `no player p2 in this game`. `resumeAfterExtraTurns` naming the removed
  player would go the same way once the queue is spent.
- **The rules:** R651.3, a removed player no longer influences the game;
  R652.5.a.1, play proceeds "to the next available player in order".
- **Proposed fix:** in `removePlayer`, drop the removed player from `extraTurns`
  and, if `resumeAfterExtraTurns` names them, set it to the next seat (`next`).
- **Also left behind, impact not confirmed:** a battlefield's `contestedBy`
  still names the removed player after they leave (seen on the same probe);
  `showdown.attacker` is not reassigned either.

### 2026-10-30, play port: two damage shields sharing an id overwrite each other

- **Where:** `engine/src/abilities.ts:6355` and `6383` build ids from the list's
  length (`prevent-${length}-${target}`), so an id repeats once an earlier entry
  has gone; `engine/src/replacements.ts` `replaceDamage` (line 700, `spent`) keys
  its bookkeeping by that id. port/DETERMINISM.md section 7 notes the ids repeat.
- **What TypeScript does:** confirmed by calling `replaceDamage` directly on
  shields of 2 and 3 with the id `prevent-1-x` (the state was made by hand, not
  played to): 1 damage leaves `[1, 1]`, not `[1, 3]`. The 3 shield takes the
  first one's remaining value, because the second is skipped once the damage is
  0 and the map then answers for both.
- **The rules:** R437.3, each Prevent Value is reduced by what it prevented.
- **Proposed fix:** key `spent` by position in `state.damageReplacements`, or
  make the ids unique.

### 2026-10-30, triggers port: a dead unit's ordinary triggers still watch its batch

- **Where.** `triggers.ts:1235-1245` (`triggerSources`) adds a killed unit as a
  source with its noted abilities and no `only`. `leftBoard`'s source, just
  below, has `only: "leftBoard"`.
- **What TypeScript does.** Every triggered ability of the dead unit is read
  against every event scanned with the death, not only those about its death.
  A hand-made call to `harvestTriggers` with a `unitKilled` whose abilities hold
  `{ on: "spellPlayed", subject: "friendly" }` and a `spellPlayed` by the same
  player puts that ability on the chain. Either event alone fires nothing.
- **What the rules say.** R428.1.a.1.b and R383.2.c.3 give the look-back to an
  ability that triggers on the object's own death or on it leaving the board.
- **Not shown.** This comes from reading the code and that one synthetic call.
  I did not check whether a recorded game reaches it, and no golden scenario
  disagrees with it.
- **Proposed fix.** Limit a killed source to the conditions about its own death
  (`permanentKilled`, `leftBoard`), if a person agrees. A condition such as
  "when another friendly unit dies" needs a ruling for units dying together.
  Ported as written.

### 2026-10-30, ops-3 port: effects that drop the pause of a step they run

- **Where.** `abilities.ts` `dealXAt` (9924-9928, Bullet Time), `fateRune` (9517-9521, Twisted Fate, Gambler),
  `moveChosenHome`, `moveChosenTo`, `pairBonus`, the `ready` steps of `soldiersPerEquipment`, `revealTopDrawIf`'s
  `otherwise.then` (8270-8271), `banishTrashChosen`'s `then` (8763-8764), `addXEnergy`. Each keeps the `state` and
  `events` of the `execute` it runs and ignores `pause`.
- **What happens.** A step that stops to ask loses its question, and whatever it was about to do with the answer.
  `dealDamage` is the one step here that can pause today: `dealAfterReplacement` asks `orderDamage` when two damage
  replacements land on one unit (R372). Under Bullet Time, or Twisted Fate's fury result, that unit then takes no
  damage and nobody is asked. The other steps listed do not pause with the current card data (Gust Monk's `then` is
  `grantKeywordFor`, Pakaa Protector's is `onSource`).
- **What the rules say.** R372: the controller of the object being acted on determines the order.
- **Not shown.** This comes from reading the code. I did not check whether a golden scenario has two damage replacements under
  these effects, and I did not build a board for it. `eachInTurn` and `seq` show the fold that carries a pause on.
- **Ported as written.**

### 2026-10-30, ops-3 port: `playRevealedHere` banishes a non-unit without checking it is still in the deck

- **Where.** `abilities.ts:8593-8606`. The unit path checks `player.mainDeck.includes(picked)` (8625), and
  `banishRevealedToPlay` checks it for every card (8109). The non-unit path does not.
- **What happens.** A revealed spell or gear that left the Main Deck while the question was open is added to
  `banished` anyway, so it is in two zones, and the `playFromBanishment` modifier is granted for it.
- **How it could arise.** The prompt has `mayFund: true` (R444.2.c), so resource abilities can run between the reveal
  and the answer. I found no such ability that moves a card out of the Main Deck, so this may not be reachable.
- **Not shown.** Reading only. Rek'Sai, Swarm Queen is the only card with this effect. Ported as written.

### 2026-10-30, ops-1 port: "Kill me" does nothing when two death replacements contend

- **Where.** `abilities.ts:5341`, the `killSelf` op, returns `killUnits(state, [context.sourceId])`
  as its outcome. `killUnits` (`combat.ts:496`) answers a death with two
  replacements to order with `{ state, events: [], choice }`, and nothing has been
  killed yet. A grep of `.choice` finds no reader of what `execute` returns. The
  other kills handle it: `kill` uses `killUnitsUnasked`, and the `killSelf` cost
  (`actions.ts:3170`) takes the first option.
- **What TypeScript does.** Confirmed by a direct call on a golden state with two
  `deathShield` modifiers added by hand, not on a played position: `killUnits`
  offers a choice, and `execute(state, { op: "killSelf" }, ...)` returns no events
  and no pause, with the unit still on the board. Nothing asks again, so the kill
  is lost. `deathQuestion` does not catch this, because it asks only about
  replacements that name a unit to pay with.
- **What the rules say.** R372 has the unit's controller order the replacements;
  it does not cancel the death.
- **Not shown.** No golden scenario reaches this: across all 3,360, none of this
  part's ops returned a `choice`. I did not check whether a real card pair can
  reach it (a [Temporary] unit holding two death replacements, say).
- **Proposed fix.** Use `killUnitsUnasked` here, as the op's own later branch does,
  or ask the question. Ported as written.

### 2026-10-30, ops-2 port: Threshold of the Gray pays p1 and p2, not the attacker and defender

- **Where.** `abilities.ts:6039` (`addEnergyToEach`) loops over the literal
  `["p1", "p2"]`.
- **What TypeScript does.** Both of those seats get the Energy, whoever is fighting.
  Per the code, a combat between p3 and p4 pays p1 and p2, and a game with no p1 or
  p2 seat throws in `seatOf` (`withPool`).
- **What the card says.** "When combat starts here, the attacker and defender each
  [Add] [1]." It is the only card using this op.
- **Not shown.** From reading the code; not run on a multiplayer board. In a Duel
  with both seats present the result is right.
- **Proposed fix.** Pay the combat's two participants, if a person agrees. Ported as
  written.

### 2026-10-30, ops-2 port: a burn out's point ignores Tianna Crownguard

- **Where.** `abilities.ts:7323` (`burnOutPoint`) has no `cannotGainPoints` check.
  `scorePoint` (line 7367) has one and is its only caller.
- **What TypeScript does.** If Tianna's controller burns out, the opponent still
  gains the point while Tianna is at a battlefield.
- **What the card says.** "While I'm at a battlefield, opponents can't gain points."
  The doc comment on `cannotGainPoints` says "from any source". R431.2.c is the point
  being gained.
- **Not shown.** From reading the code; not run on a board with Tianna, and I found
  no ruling on this interaction.
- **Proposed fix.** Check `cannotGainPoints` in `burnOutPoint`, if a person agrees.
  Ported as written.

### 2026-10-30, board port: Endless Riches' trash permission reads the stored controller

Found reading the code, not from a harness difference. Same family as the
"stored controller" entry from the layers port.

- **What the TypeScript does.** `grantedTrashPlays` (`zones.ts:244`) asks
  `permanent.controller === playerId`. `banishesInsteadOfTrash`
  (`trash.ts:12`), which reads the same card, asks `controllerOf`. So after a
  `setController` modifier, the previous controller keeps "You may play cards
  from your trash", and the new one gets the banishment but not the permission.
- **What the rules say.** R477.1.a makes Controller a trait changed through
  the layers. The code's own comment says "for as long as its controller keeps
  it".
- **Reachable today?** Not with the current pool as far as I can see: Endless
  Riches is a gear, and the three cards that take control (Conscription,
  Hostile Takeover, Possession) all target a unit. It would need the gear to
  be a unit at the time (`becomeUnit`), which I did not try to set up.
- **Proposed fix.** Read `controllerOf(state, permanent.cardId)`. Ported as
  written.

**Outcome: fixed in 2937a12** (test: `engine/tests/fixes-a.test.ts`). R477.1.a. Reachable: Akshan, Mischievous takes any enemy gear ("You control it until I leave the board"), which this entry had not counted among the cards that take control.

### 2026-10-30, board port: `forgetObjects` drops `mightSeen` but not `reductionsSeen` (not reproduced)

Found reading the code. I did not build a scenario, so this is a suspicion only.

- **What the TypeScript does.** `forgetObjects` (`leave.ts`) deletes a departed
  card's `mightSeen` entry, so a returning unit is a new arrival (R124, R709).
  It leaves the same card's `reductionsSeen` entry alone. `observeMight`
  (`mighty.ts`) rebuilds `reductionsSeen` from the board, so the stale entry
  only matters if the unit leaves and returns between two observations.
- **What could go wrong.** A unit under a static -[M] (Leona, Zealot) that is
  banished and replayed within one resolution (Temporal Breach) would look like
  a reduction that was already there. "Going from nothing to something" would
  then not report, so Ahri, Confident would not see a `mightReduced`, although
  R124 makes it a new object.
- **Proposed fix.** If a scenario confirms it, delete the entry beside
  `mightSeen` in `forgetObjects`. Ported as written.

**Outcome: fixed in 931ab1f** (tests: `engine/tests/fixes-a.test.ts`). R124. Reproduced only with an unconditional static -[M] fixture. The pool has two static -[M] passives, Leona, Zealot (stunned) and Forbidding Waste (defending alone), and a returning unit has lost both states, so the next look drops the entry and no game today plays differently. The entry's Leona example does not fire: she needs the unit stunned again, and then it reports correctly with or without this fix.

### 2026-10-30, ops-4 port: `eachUnitHere` and `opponentChose` drop the pause of a step they run

- **Where.** `abilities.ts` `eachUnitHere` (11116-11120) and `opponentChose` (11470-11472). The loop keeps each step's
  `state` and `events` and ignores `pause`. The comment at 11101-11104 knows this for `kill` and works around it with
  `killBatch`, but only for `kill`. `moveChosenWithin`, `readyChosenSpendingBuffs`, `lendKeywordsAndMight`, `burnThenPump`'s
  pump, `opponentPlaysChosen`'s stun and `investigatePick`'s steps ignore a step's pause the same way; I found none of those
  steps that can pause today.
- **What happens.** `eachUnitHere` with `dealDamage`, when two damage replacements land on one unit: `dealDamage` asks
  `orderDamage` (R372), the loop drops the question, and that unit takes no damage. Shown by a synthetic oracle case (two
  `scale` replacements, `eachUnitHere` over the enemies): no events, no state change, no pause.
- **Where it could matter.** Many cards use `eachUnitHere` with `dealDamage` (for example `body-ogn.ts:390`, `chaos-ogn.ts:377`).
  For `opponentChose`, `mind-sfd.ts:161` has an option that makes a Gold through `asChosenPlayer`; if that token play asks
  (a token swap or an extra copy), the question is lost. **Not shown:** I did not build that board, and did not check
  whether a golden scenario has two damage replacements under `eachUnitHere`.
- **What the rules say.** R372: the controller of the object being acted on determines the order. Same family as the
  2026-10-30 ops-3 entry on dropped pauses. Ported as written.

### 2026-10-30, ops-4 port: `playBanishedTarget` plays a restricted unit that goes to the Baron Pit

- **Where.** `abilities.ts:10286-10290`. `legal` is `[controller]` whenever `goesToPit`, and the "nowhere it may be played"
  check reads `legal`, not `places`. `banishOpponentRevealedToPlay` (10584) and `revealUntilUnitPlay` (10772) check
  `places.length === 0` first and leave the unit banished.
- **What happens.** A unit with an `enterAt: "baronPit"` replacement that a restriction forbids everywhere is still played.
  Shown by a synthetic oracle case: `battlefieldCreated` and `unitPlayed`, where R358.3.a says a forbidden place is no choice.
- **Reachability.** Hand-made board: the card data has the replacement on Baron Nashor only, and I did not look for a
  restriction that would stop him here. Ported as written.

### 2026-10-30, ops-4 port: `dancingGrenade` counts a paused deal as a hit before the damage is known

- **Where.** `abilities.ts:11740-11745`. `hit` is true whenever `dealt.pause !== undefined`, and the tally
  `grenadeHits:<source>` is raised at once.
- **What happens.** When `dealDamage` stops to ask `orderDamage`, the hit is counted before the replacements apply. If they
  bring the damage to 0 (a prevention among them), the card text "for each time this spell has dealt damage this turn" is
  overcounted on the next replay. A synthetic oracle case shows the tally raised at the pause; **not shown:** a board where
  the damage then comes to 0. Ported as written.

### 2026-10-30, A1 notes: the layer memo's inputs omit the Facedown Zones

- **Where:** `engine/src/layers.ts` `INPUTS`; `port/DETERMINISM.md` section 2, `plan/STATUS.md` A1.
- **What happened:** `nextUnitGrantsFor` and `offHandKeywordsFor` read `state.facedown` and `state.facedownExtra`, and a card leaving a Facedown Zone (`leaveZone`) changes only those, so a read of two states differing there alone returned the first answer. No recorded path did that: both callers replace `players` straight after.
- **Outcome: fixed in ce6290a** (tests: `engine/tests/fixes-a.test.ts`). Both are in `INPUTS`, with one shared stand-in for an absent `facedownExtra`. Nothing else was missing: a watched read over all 2,643 recorded starting states, for every card, touches only `permanents`, `modifiers`, `cards`, `players`, `battlefields`, `battlefieldOrder`, `turnOrder`, `triggeredThisTurn`, `facedown`, `facedownExtra`. `turn`, `showdown`, `mode` and the others in Rust's key are not read by this pipeline, so they stay out of TypeScript's; Rust's wider key is safe, only less often hit.

### 2026-10-30, fixes-a: more stored-controller reads, not fixed (outside this group)

Found while fixing the family above; each reads the stored field where the entries above read `controllerOf`. Reading only, no board built, unless it says so.

- `play.ts` `grantedPermissions` (line 196) and `validPlayLocations` (line 273), `replacements.ts` lines 193 and 203 (`entryReplacement`, "friendly units enter ready"): a stolen source keeps helping its previous controller. R477.1.a.
- `abilities.ts` the `detached` events at lines 7282 and 11680 (`gear.controller`).
- `concede.ts` line 97: a stolen unit whose taker concedes stays, under a `setController` naming the removed player.
- **R149.3, R323.6, "in another player's base":** the cleanup recalls gear only from battlefields. Run on the engine: Possession takes a unit wearing a gear, then the unit dies; the gear stays in the taker's base, controlled by the previous player. Written down in `engine/reference/mechanic-survey.md`.
- `damageDealt.playerId` means two things: the dealer for a spell or ability (`abilities.ts` line 3432), the damaged unit's controller in combat and when two units deal to each other (line 6212). A `friendly` or `enemy` `damaged` trigger would read them differently; no card has one (the pool's are `self` and `any`).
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

**Outcome (2026-10-31).** Fixed in 35b806c: `killUnitsUnasked` (R412, R372, R373). Test: `engine/tests/fixes-b.test.ts`, on Zhonya's Hourglass with two doomed units.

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

**Outcome (2026-10-31).** Fixed in 958794d: `declined(untaxed)` (R383.3.b.1, R809.1.c).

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

**Outcome (2026-10-31).** Fixed in 63869ed: refused as `wrongCostChoiceCount` (R355.1).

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

**Outcome (2026-10-31).** Fixed in aa86a56: `spendWhatItCan` spends what the pool covers and the runes pay the rest (R357.1, R357.1.a), in `payNow` and in `payFromRunes`, which had the same flaw for a trigger's cost and is more often reached. A play from hand was never affected, because its runes are tapped into the pool first; the simulator's auto-payer taps before answering and needs no change.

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

**Outcome (2026-10-31).** Fixed in 5ec3195: every grant that reaches the play applies to it and is spent (R392: "the next spell" is a specific time; R356.4.d.1), as `nextSpellRepeat` already did. Also `takeNextUnitRiders` for "the next unit".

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

**Outcome (2026-10-31).** Fixed in e919e62: both lengths are compared (R466.7.c).

### 2026-10-30, play port: an Additional Turn queued for a player who concedes crashes the game

- **Where:** `engine/src/concede.ts` `removePlayer` (line 84), which leaves
  `extraTurns` and `resumeAfterExtraTurns` as they are; `engine/src/turn.ts:440`
  (`handover`) then opens a turn for whoever is queued. Found by reading; no
  golden scenario or trace reaches it.
- **What TypeScript does:** confirmed on the engine with a three-player game,
  `extraTurns` set to `["p2"]` by hand: p2 concedes (accepted, `extraTurns`
  still `["p2"]`, `turnOrder` `["p1","p3"]`), then p1's `endTurn` throws
  `no player p2 in this game`. `resumeAfterExtraTurns` naming the removed
  player would go the same way once the queue is spent.
- **The rules:** R651.3, a removed player no longer influences the game;
  R652.5.a.1, play proceeds "to the next available player in order".
- **Proposed fix:** in `removePlayer`, drop the removed player from `extraTurns`
  and, if `resumeAfterExtraTurns` names them, set it to the next seat (`next`).
- **Also left behind, impact not confirmed:** a battlefield's `contestedBy`
  still names the removed player after they leave (seen on the same probe);
  `showdown.attacker` is not reassigned either.

**Outcome (2026-10-31).** Fixed in 4d5dd77 (R651.3, R652.5.a.1): dropped from `extraTurns`, `resumeAfterExtraTurns` moves to the next seat, and a `contestedBy` naming them is lifted (a showdown opened on it would hand them Focus). Not a bug: `showdown.attacker` naming them, since with their units banished no combat can close on it (R449.2 lets only one other player stand there); a test closes that showdown.

### 2026-10-30, play port: two damage shields sharing an id overwrite each other

- **Where:** `engine/src/abilities.ts:6355` and `6383` build ids from the list's
  length (`prevent-${length}-${target}`), so an id repeats once an earlier entry
  has gone; `engine/src/replacements.ts` `replaceDamage` (line 700, `spent`) keys
  its bookkeeping by that id. port/DETERMINISM.md section 7 notes the ids repeat.
- **What TypeScript does:** confirmed by calling `replaceDamage` directly on
  shields of 2 and 3 with the id `prevent-1-x` (the state was made by hand, not
  played to): 1 damage leaves `[1, 1]`, not `[1, 3]`. The 3 shield takes the
  first one's remaining value, because the second is skipped once the damage is
  0 and the map then answers for both.
- **The rules:** R437.3, each Prevent Value is reduced by what it prevented.
- **Proposed fix:** key `spent` by position in `state.damageReplacements`, or
  make the ids unique.

**Outcome (2026-10-31).** Fixed in a9057eb: `spent` is keyed by position (R438.3, 2026-10-09). Reachable: Counter Strike, Ki Barrier, then a second Ki Barrier once the Counter Strike is spent, which is the test.

### 2026-10-30, triggers port: a dead unit's ordinary triggers still watch its batch

- **Where.** `triggers.ts:1235-1245` (`triggerSources`) adds a killed unit as a
  source with its noted abilities and no `only`. `leftBoard`'s source, just
  below, has `only: "leftBoard"`.
- **What TypeScript does.** Every triggered ability of the dead unit is read
  against every event scanned with the death, not only those about its death.
  A hand-made call to `harvestTriggers` with a `unitKilled` whose abilities hold
  `{ on: "spellPlayed", subject: "friendly" }` and a `spellPlayed` by the same
  player puts that ability on the chain. Either event alone fires nothing.
- **What the rules say.** R428.1.a.1.b and R383.2.c.3 give the look-back to an
  ability that triggers on the object's own death or on it leaving the board.
- **Not shown.** This comes from reading the code and that one synthetic call.
  I did not check whether a recorded game reaches it, and no golden scenario
  disagrees with it.
- **Proposed fix.** Limit a killed source to the conditions about its own death
  (`permanentKilled`, `leftBoard`), if a person agrees. A condition such as
  "when another friendly unit dies" needs a ruling for units dying together.
  Ported as written.

**Outcome (2026-10-31).** Fixed in 141c868: a killed source matches only its own `unitKilled`. R383.2.c.2 settles the question this entry left open, with this very case: Viktor, Leader dying beside another unit "does not trigger". It was firing in real games.

### 2026-10-30, ops-3 port: effects that drop the pause of a step they run

- **Where.** `abilities.ts` `dealXAt` (9924-9928, Bullet Time), `fateRune` (9517-9521, Twisted Fate, Gambler),
  `moveChosenHome`, `moveChosenTo`, `pairBonus`, the `ready` steps of `soldiersPerEquipment`, `revealTopDrawIf`'s
  `otherwise.then` (8270-8271), `banishTrashChosen`'s `then` (8763-8764), `addXEnergy`. Each keeps the `state` and
  `events` of the `execute` it runs and ignores `pause`.
- **What happens.** A step that stops to ask loses its question, and whatever it was about to do with the answer.
  `dealDamage` is the one step here that can pause today: `dealAfterReplacement` asks `orderDamage` when two damage
  replacements land on one unit (R372). Under Bullet Time, or Twisted Fate's fury result, that unit then takes no
  damage and nobody is asked. The other steps listed do not pause with the current card data (Gust Monk's `then` is
  `grantKeywordFor`, Pakaa Protector's is `onSource`).
- **What the rules say.** R372: the controller of the object being acted on determines the order.
- **Not shown.** This comes from reading the code. I did not check whether a golden scenario has two damage replacements under
  these effects, and I did not build a board for it. `eachInTurn` and `seq` show the fold that carries a pause on.
- **Ported as written.**

**Outcome (2026-10-31).** Fixed in 341df79 where a step can pause: `dealXAt`, `fateRune` through a new helper, `runSteps`; `revealTopDrawIf`'s `otherwise.then` and `banishTrashChosen`'s `then` hand back the pause (R372). Reachable: two Lotus Traps on one unit, then Bullet Time or Twisted Fate. Not a bug in `moveChosenHome`, `moveChosenTo`, `pairBonus`, `soldiersPerEquipment`'s `ready` and `addXEnergy`: `moveUnit`, `modifyMight`, `ready` and `addEnergy` have no way to pause, so nothing is lost (mechanic-survey.md lists them).

### 2026-10-30, ops-3 port: `playRevealedHere` banishes a non-unit without checking it is still in the deck

- **Where.** `abilities.ts:8593-8606`. The unit path checks `player.mainDeck.includes(picked)` (8625), and
  `banishRevealedToPlay` checks it for every card (8109). The non-unit path does not.
- **What happens.** A revealed spell or gear that left the Main Deck while the question was open is added to
  `banished` anyway, so it is in two zones, and the `playFromBanishment` modifier is granted for it.
- **How it could arise.** The prompt has `mayFund: true` (R444.2.c), so resource abilities can run between the reveal
  and the answer. I found no such ability that moves a card out of the Main Deck, so this may not be reachable.
- **Not shown.** Reading only. Rek'Sai, Swarm Queen is the only card with this effect. Ported as written.

**Outcome (2026-10-31).** Fixed in 9df2721: a card no longer in the Main Deck goes the way a unit's does (R432.1.c.1). Still a hand-edited board: no printed ability moves a card out of the deck during that prompt.

### 2026-10-30, ops-1 port: "Kill me" does nothing when two death replacements contend

- **Where.** `abilities.ts:5341`, the `killSelf` op, returns `killUnits(state, [context.sourceId])`
  as its outcome. `killUnits` (`combat.ts:496`) answers a death with two
  replacements to order with `{ state, events: [], choice }`, and nothing has been
  killed yet. A grep of `.choice` finds no reader of what `execute` returns. The
  other kills handle it: `kill` uses `killUnitsUnasked`, and the `killSelf` cost
  (`actions.ts:3170`) takes the first option.
- **What TypeScript does.** Confirmed by a direct call on a golden state with two
  `deathShield` modifiers added by hand, not on a played position: `killUnits`
  offers a choice, and `execute(state, { op: "killSelf" }, ...)` returns no events
  and no pause, with the unit still on the board. Nothing asks again, so the kill
  is lost. `deathQuestion` does not catch this, because it asks only about
  replacements that name a unit to pay with.
- **What the rules say.** R372 has the unit's controller order the replacements;
  it does not cancel the death.
- **Not shown.** No golden scenario reaches this: across all 3,360, none of this
  part's ops returned a `choice`. I did not check whether a real card pair can
  reach it (a [Temporary] unit holding two death replacements, say).
- **Proposed fix.** Use `killUnitsUnasked` here, as the op's own later branch does,
  or ask the question. Ported as written.

**Outcome (2026-10-31).** Fixed in 2b5db7b: `killUnitsUnasked` (R372). Reachable: a [Temporary] unit beside Soraka, Wanderer with Zhonya's Hourglass, which is the test.

### 2026-10-30, ops-2 port: Threshold of the Gray pays p1 and p2, not the attacker and defender

- **Where.** `abilities.ts:6039` (`addEnergyToEach`) loops over the literal
  `["p1", "p2"]`.
- **What TypeScript does.** Both of those seats get the Energy, whoever is fighting.
  Per the code, a combat between p3 and p4 pays p1 and p2, and a game with no p1 or
  p2 seat throws in `seatOf` (`withPool`).
- **What the card says.** "When combat starts here, the attacker and defender each
  [Add] [1]." It is the only card using this op.
- **Not shown.** From reading the code; not run on a multiplayer board. In a Duel
  with both seats present the result is right.
- **Proposed fix.** Pay the combat's two participants, if a person agrees. Ported as
  written.

**Outcome (2026-10-31).** Fixed in e4258c6: the players with units designated at that battlefield, in turn order (R323.2, R464.2.c.3). A Duel is unchanged.

### 2026-10-30, ops-2 port: a burn out's point ignores Tianna Crownguard

- **Where.** `abilities.ts:7323` (`burnOutPoint`) has no `cannotGainPoints` check.
  `scorePoint` (line 7367) has one and is its only caller.
- **What TypeScript does.** If Tianna's controller burns out, the opponent still
  gains the point while Tianna is at a battlefield.
- **What the card says.** "While I'm at a battlefield, opponents can't gain points."
  The doc comment on `cannotGainPoints` says "from any source". R431.2.c is the point
  being gained.
- **Not shown.** From reading the code; not run on a board with Tianna, and I found
  no ruling on this interaction.
- **Proposed fix.** Check `cannotGainPoints` in `burnOutPoint`, if a person agrees.
  Ported as written.

**Outcome (2026-10-31).** Fixed in 99d6854: `cannotGainPoints` is read (R432.2.c), except on a later Burn Out of the same instruction, which R432.3.b says cannot be prevented.

### 2026-10-30, board port: Endless Riches' trash permission reads the stored controller

Found reading the code, not from a harness difference. Same family as the
"stored controller" entry from the layers port.

- **What the TypeScript does.** `grantedTrashPlays` (`zones.ts:244`) asks
  `permanent.controller === playerId`. `banishesInsteadOfTrash`
  (`trash.ts:12`), which reads the same card, asks `controllerOf`. So after a
  `setController` modifier, the previous controller keeps "You may play cards
  from your trash", and the new one gets the banishment but not the permission.
- **What the rules say.** R477.1.a makes Controller a trait changed through
  the layers. The code's own comment says "for as long as its controller keeps
  it".
- **Reachable today?** Not with the current pool as far as I can see: Endless
  Riches is a gear, and the three cards that take control (Conscription,
  Hostile Takeover, Possession) all target a unit. It would need the gear to
  be a unit at the time (`becomeUnit`), which I did not try to set up.
- **Proposed fix.** Read `controllerOf(state, permanent.cardId)`. Ported as
  written.

### 2026-10-30, board port: `forgetObjects` drops `mightSeen` but not `reductionsSeen` (not reproduced)

Found reading the code. I did not build a scenario, so this is a suspicion only.

- **What the TypeScript does.** `forgetObjects` (`leave.ts`) deletes a departed
  card's `mightSeen` entry, so a returning unit is a new arrival (R124, R709).
  It leaves the same card's `reductionsSeen` entry alone. `observeMight`
  (`mighty.ts`) rebuilds `reductionsSeen` from the board, so the stale entry
  only matters if the unit leaves and returns between two observations.
- **What could go wrong.** A unit under a static -[M] (Leona, Zealot) that is
  banished and replayed within one resolution (Temporal Breach) would look like
  a reduction that was already there. "Going from nothing to something" would
  then not report, so Ahri, Confident would not see a `mightReduced`, although
  R124 makes it a new object.
- **Proposed fix.** If a scenario confirms it, delete the entry beside
  `mightSeen` in `forgetObjects`. Ported as written.

### 2026-10-30, ops-4 port: `eachUnitHere` and `opponentChose` drop the pause of a step they run

- **Where.** `abilities.ts` `eachUnitHere` (11116-11120) and `opponentChose` (11470-11472). The loop keeps each step's
  `state` and `events` and ignores `pause`. The comment at 11101-11104 knows this for `kill` and works around it with
  `killBatch`, but only for `kill`. `moveChosenWithin`, `readyChosenSpendingBuffs`, `lendKeywordsAndMight`, `burnThenPump`'s
  pump, `opponentPlaysChosen`'s stun and `investigatePick`'s steps ignore a step's pause the same way; I found none of those
  steps that can pause today.
- **What happens.** `eachUnitHere` with `dealDamage`, when two damage replacements land on one unit: `dealDamage` asks
  `orderDamage` (R372), the loop drops the question, and that unit takes no damage. Shown by a synthetic oracle case (two
  `scale` replacements, `eachUnitHere` over the enemies): no events, no state change, no pause.
- **Where it could matter.** Many cards use `eachUnitHere` with `dealDamage` (for example `body-ogn.ts:390`, `chaos-ogn.ts:377`).
  For `opponentChose`, `mind-sfd.ts:161` has an option that makes a Gold through `asChosenPlayer`; if that token play asks
  (a token swap or an extra copy), the question is lost. **Not shown:** I did not build that board, and did not check
  whether a golden scenario has two damage replacements under `eachUnitHere`.
- **What the rules say.** R372: the controller of the object being acted on determines the order. Same family as the
  2026-10-30 ops-3 entry on dropped pauses. Ported as written.

**Outcome (2026-10-31).** Fixed in 1fd17d2: `eachUnitHere` through `runSteps` (Firestorm on two Lotus Traps is the test); `opponentChose` asks the option's question, then the next opponent's. No printed option asks today, so that test makes one. Not a bug in `moveChosenWithin`, `readyChosenSpendingBuffs`, `lendKeywordsAndMight`, `burnThenPump`'s pump, `opponentPlaysChosen`'s stun and `investigatePick`: those steps have no way to pause.

### 2026-10-30, ops-4 port: `playBanishedTarget` plays a restricted unit that goes to the Baron Pit

- **Where.** `abilities.ts:10286-10290`. `legal` is `[controller]` whenever `goesToPit`, and the "nowhere it may be played"
  check reads `legal`, not `places`. `banishOpponentRevealedToPlay` (10584) and `revealUntilUnitPlay` (10772) check
  `places.length === 0` first and leave the unit banished.
- **What happens.** A unit with an `enterAt: "baronPit"` replacement that a restriction forbids everywhere is still played.
  Shown by a synthetic oracle case: `battlefieldCreated` and `unitPlayed`, where R358.3.a says a forbidden place is no choice.
- **Reachability.** Hand-made board: the card data has the replacement on Baron Nashor only, and I did not look for a
  restriction that would stop him here. Ported as written.

**Outcome (2026-10-31).** Fixed in 932b081: the places are read first (R358.3.a, R419.3.c), as the two sibling ops do. Still a hand-made board: no printed restriction forbids every place on a Dockside Lock-Up's hold.

### 2026-10-30, ops-4 port: `dancingGrenade` counts a paused deal as a hit before the damage is known

- **Where.** `abilities.ts:11740-11745`. `hit` is true whenever `dealt.pause !== undefined`, and the tally
  `grenadeHits:<source>` is raised at once.
- **What happens.** When `dealDamage` stops to ask `orderDamage`, the hit is counted before the replacements apply. If they
  bring the damage to 0 (a prevention among them), the card text "for each time this spell has dealt damage this turn" is
  overcounted on the next replay. A synthetic oracle case shows the tally raised at the pause; **not shown:** a board where
  the damage then comes to 0. Ported as written.

**Outcome (2026-10-31).** Fixed in 267c39f: a new op, `grenadeDealt`, finishes the deal, then counts the hit and makes the offer (R372, R438.4). Reachable: a Lotus Trap and a Counter Strike on one unit.
