# Port log

Who owns which part of the Rust engine, decisions made while porting, and
what is left. Conventions: `port/BRIEF.md`. Each agent edits only its own
row's files, its own section below, and appends to `port/MISMATCHES.md`.

## Parts

Line counts are TypeScript lines in `engine/src`. Waves run one after the
other (this PC has 7.7 GB of RAM, so four agents at a time, sharing one
Cargo target directory).

| Part | Wave | TypeScript files | Rust files | Lines | Status |
|---|---|---|---|---:|---|
| layers | 1 | `layers.ts`, `restrictions.ts`, `conditions.ts` | `layers.rs`, `restrictions.rs`, `conditions.rs` | 4,047 | ported. `states`: 2,643 / 2,643 pass, 0 mismatch with the `state.rs` helpers filled in locally; this branch alone 624 pass, 2,019 stop at `state.ts:856 legendsOf` (see "layers" below) |
| actions | 1 | `actions.ts` | `actions.rs` | 3,661 | ported: golden 0 pass / 3,360 unported / 0 mismatch, every scenario now stops past `applyAction` (`withMightSeen` 2,853, `legalActions` 507); see `## actions` |
| abilities-core | 1 | `abilities.ts` outside `executeEffect` (lines 3144-3593, 12019-12846), `tokens.ts`, `state.ts` | `abilities.rs`, `tokens.rs`, `state.rs` | 1,750 | ported |
| costs | 1 | `costing.ts`, `cost.ts`, `pay-now.ts`, `decisions.ts` | `costing.rs`, `cost.rs`, `pay_now.rs`, `decisions.rs` | 2,588 | ported |
| triggers | 2 | `triggers.ts`, `events.ts`, `tasks.ts` | `triggers.rs`, `events.rs`, `tasks.rs` | 3,015 | ported. Oracle 0 mismatch; with main at `b2f75fe`, golden 38 pass / 3,322 unported / 0 mismatch and states 2,643 / 0 / 0 (see `## triggers`) |
| board | 2 | `zones.ts`, `enter.ts`, `leave.ts`, `hidden.ts`, `show-off.ts`, `builders.ts` | `zones.rs`, `enter.rs`, `leave.rs`, `hidden.rs`, `show_off.rs`, `builders.rs` | 2,577 | |
| combat | 2 | `combat.ts`, `showdown.ts`, `mighty.ts`, `scoring.ts`, `turn.ts`, `channel.ts`, `draw.ts`, `trash.ts` | the same names `.rs` | 2,643 | |
| play | 2 | `legal.ts`, `replacements.ts`, `chain.ts`, `play.ts`, `deck.ts`, `concede.ts`, `match.ts`, `modes-of-play.ts` | `legal.rs`, `replacements.rs`, `chain.rs`, `play.rs`, `deck.rs`, `concede.rs`, `match.rs`, `modes_of_play.rs` | 3,243 | |
| ops-1 | 3 | `abilities.ts` `executeEffect` cases, lines 3603-5710 | `abilities_ops_1.rs` | 2,108 | |
| ops-2 | 3 | lines 5711-7816 | `abilities_ops_2.rs` | 2,106 | |
| ops-3 | 3 | lines 7817-9931 | `abilities_ops_3.rs` | 2,115 | |
| ops-4 | 3 | lines 9932-12004 | `abilities_ops_4.rs` | 2,073 | |

`abilities_effects.rs` (the op dispatcher), `lib.rs`, `prelude.rs` and the
Cargo files belong to the coordinator.

## Building on this PC

Share one target directory and keep jobs low, so four agents do not compile
at once and run the machine out of memory (Cargo's lock on the directory
makes builds take turns). **Every part builds with a profile named after
itself**: in a shared target directory, Cargo can take another worktree's
build of `rb-engine` for yours (the build hash is the same in every
worktree, and the fingerprint then follows the other worktree's files). The
costs part caught a release test running another agent's stubs this way.

```
export CARGO_TARGET_DIR=C:/Users/A/Downloads/riftbound-simulator/riftbound-rs/target-shared CARGO_BUILD_JOBS=4
cargo build -p rb-engine --config 'profile.<part>.inherits="dev"' --profile <part>
RB_DIFF_ARGS="golden --dir C:/Users/A/Downloads/riftbound-simulator/port/golden --show 5"   cargo test -p rb-diff --test harness --config 'profile.<part>-rel.inherits="release"' --profile <part>-rel -- --ignored --nocapture
```

(PowerShell: `$env:CARGO_TARGET_DIR = "..."; $env:CARGO_BUILD_JOBS = "4"`.)
The coordinator uses `coord` and `coord-rel` on main.

**Run the harness as a test (as above), never with `cargo run`:** every
checkout writes the same `rb-diff.exe`. Modes: `states` (recorded states:
summary and layers), `golden` (scenarios from the engine tests), `traces`
(`--dir .../port/traces`, whole games).

## Decisions and notes

(each part adds a section here: changed signatures, type problems, identity
checks that could behave differently, anything a reviewer should look at)

## abilities-core

Ported: all of `state.rs`, `tokens.rs`, and `abilities.rs` (every function on
`abilities.ts` lines 3144-3593 and 12019-12846; `execute` calls
`abilities_effects::execute_effect`). No `todo!()` left; the build is clean.

**Signatures and constants**

- `shift_targets<T: Serialize + DeserializeOwned + Clone>(effect: &T, offset: i64) -> T`
  (generic, as in TypeScript). It walks the value as the JSON it is
  (serialize, rewrite, deserialize), which is exactly the object the
  TypeScript walks. Only `Effect` is passed today (`actions.ts` `resolveTop`).
- `TOKEN_DEFINITIONS` is `tokens::token_definition(&kind) -> &'static TokenDefinition`
  (built once), `TOKEN_KINDS` (the record's key order) and `token_definitions()`.
  The abilities are the TypeScript's JSON, deserialized.
- `state.rs`: `SEATS: [PlayerId; 4]`, `DOMAINS: [Domain; 6]`, `FACEDOWN_CAPACITY: i64`.
  Added for everyone: `player_key(&PlayerId) -> &'static str` (`"p1"`, the
  key of `players` and every player record, and a player as a target id),
  `parse_player(&str) -> Option<PlayerId>`, `domain_key(&Domain)`, and
  `seat_ref(state, id) -> &PlayerState` (`seatOf` borrowed, same throw;
  `seat_of` keeps the stub's owned return).
- `abilities.ts`'s private constants, `pub(crate)` for the op parts:
  `TARGET_INDEX_FIELDS`, `EXTRA_TOKEN_COPY`, `TOKEN_SWAP`, and
  `GUESS_OPTIONS: [(&str, CardType); 3]` in the record's key order.
- Defaults are `Option`s, as in the stubs: `play_out_of_trash`'s `from`
  (`None` = trash), `pay_optional` (`None` = false); `ask_play_extra` /
  `pay_chosen_extra`'s `player` (`None` = the context's controller).
- `abilities.rs` keeps `#![allow(dead_code)]`: its `pub(crate)` helpers are
  called only by the effect ops (wave 3).

**Copies of things other parts own (replace when they land)**

- `NO_TARGET` (`"none"`): a private copy in `abilities.rs`; `decisions.rs`
  owns the exported one.
- `combat.ts` `payersNamed` and `paidDeathChoice` have no Rust signature yet
  (port/STUBS.md: the combat part writes them by hand). `death_question`
  needs both, so `abilities.rs` has private ports of them (combat.ts:788-818,
  built on `combat::replacement_choices`, `replacements::answer_of` /
  `death_replacements_for`). **Combat part:** once yours exist, point
  `death_question` at them and delete the copies (`payers_named`,
  `paid_death_choice`, `DECLINE` at the end of `abilities.rs`).

**Identity checks (TypeScript `===` on objects)**

- `execute`: `outcome.state.permanents === state.permanents` is compared as
  values, in order (same entries, same order). They differ only for a record
  rebuilt with identical entries, where `forgetDeparted` and
  `leftBoardEvents` find nothing departed and change nothing, so the result is
  the same. Returned state when nothing departed: TypeScript returns
  `outcome` (same object) or `{ ...outcome, state: forgotten }`; both have
  the same content.
- `leftBoardEvents`: the `before.permanents === after.permanents` shortcut is
  dropped; the walk returns nothing in that case anyway.
- `dealAfterReplacement`: `marked !== replaced.state` is not compared at all.
  `markSpellKill` returns its input object exactly when it changes nothing, so
  the port has `spell_kill_marked -> Option<GameState>` (`None` = same object)
  and branches on that. A value comparison could differ (a unit already
  carrying the identical `spellLethal` note).
- `endUnitGearsOf`: `ending.includes(m)` (by object) is by position.

**Other details a reviewer may want**

- `withCount`'s `"count" in effect` is read off the effect's JSON (an optional
  `count` is written only when set), so it covers every op with a `count`.
- JavaScript `slice(0, n)` with a negative `n` (counts from the end) is kept
  in `eachInTurn` (`baseTargets`) and `payAnyPower` (`owed`); neither happens
  with the card data.
- `keepOneEach` returns `killUnits`'s `KillOutcome` as an `EffectOutcome`, so a
  `choice` it carries is dropped, as in TypeScript (see port/MISMATCHES.md).

**Verification** (nothing reaches this code through the harness until
`applyAction` lands: golden 3,360 unported, all at `applyAction` /
`legalActions`; states 624 pass / 2,019 unported / 0 mismatch, none of it
through these files)

- `rb-engine/tests/abilities_core/`: `gen-fixture.ts` runs the TypeScript
  helpers (the internal ones exported from a temporary copy of `engine/src`)
  on 57 golden states and over the card pool; `oracle.rs`, a test module of
  `abilities.rs`, replays them. `cargo test -p rb-engine --lib -- abilities tokens`:
  1,533 cases, **1,294 pass, 239 unported** (they reach `layers`, `costing`,
  `cost::spend`, `combat`, `replacements`, `restrictions`, `conditions` or an
  effect op), **0 mismatch**; `modeOf`, `shiftTargets` and `withCount` agree
  on all 859 pool cards with abilities. Rerun the test after merging: the
  unported cases then check the rest. Regenerate the fixture from the main
  checkout: `npx tsx riftbound-rs/crates/rb-engine/tests/abilities_core/gen-fixture.ts`.
- `tokens.rs` tests: every `tokenCard`, `baronPitCard` and `brushCard` equals
  `port/cards.json`'s export, byte for byte as JSON.

## actions

All 55 functions of `actions.ts` are ported in `actions.rs`, in source order;
no `todo!()` left, and `cargo build -p rb-engine` shows no warnings in the
file. `targetCountFor` is unused in the TypeScript too, so it carries
`#[allow(dead_code)]`.

**Harness.** Before: golden 3,360 scenarios, 0 pass / 3,360 unported /
0 mismatch, stopping at `applyAction` (2,853) and `legalActions` (507);
traces 30 unported (`legalActions`). After: golden 0 / 3,360 / 0, stopping at
`withMightSeen` (mighty.ts, the first call `applyAction` makes) 2,853 and
`legalActions` 507; traces unchanged. Nothing of `actions.rs` is reachable
until `withMightSeen` lands, which needs the layers (`isUnit`, `mightOf`,
`characteristicsOf`). A throwaway probe, in a scratch copy outside the repo
with `withMightSeen` as the identity, gave 3 pass, 0 mismatch, and the next
blockers: `seatOf` 1,774, `legalActions` 507, `isUnit` 450, `abilitiesOf`
368, `chainExists` 187, `hide` 31, `applyMulligan` 21, `passFocus` 9,
`concede` 7, then `modeOf`, `keywordsOf` and `applyResumeAnswer` once each.
Every accepted action then reaches `runTasks` (tasks.ts) through
`thenCleanup`.

**Signatures.** None changed. The internal helpers at the bottom of the file
are mine.

**Generated types that split one TypeScript type in two.** Converted with
field-by-field copies, written as exhaustive struct literals so a new field
fails to compile rather than going missing:

| TypeScript | Generated, as stored | Generated, as a parameter | Helper |
|---|---|---|---|
| `Extract<ChainItem, {kind:"trigger"}>` | `ChainItem::Trigger {..}` | `TriggerTargetChoicesItem` | `trigger_of` |
| `Extract<ChainItem, {kind:"spell"}>` | `ChainItem::Spell {..}` | `StillLegalTargetsItem` | `spell_of` |
| `Extract<AbilityCost, {kind:"chosen"}>` | `AbilityCost::Chosen {..}` | `TriggerCostPoolCost` | `chosen_cost_of` |
| `Extract<AbilityCost, {kind:"pay"}>` | `AbilityCost::Pay {..}` | `OwedOnCost` | `pay_cost_of` |
| the resolving ability | `Ability::{Activated,Triggered}` | `SpellAbilityResult` | `spell_ability_of` |
| `modeOf`'s argument | `TriggeredAbility`, `SpellAbilityResult` | `ModeOfAbility` | `triggered_mode_input`, `spell_mode_input` |

Other parts will need the same conversions. The coordinator may want them
once, as `From` impls in rb-data or a shared module.

**Stand-ins for things other parts have not defined yet:**

- `shiftTargets` (`abilities.ts:3156`) is generic, and `abilities.rs` has no
  Rust signature for it yet. `actions.rs` has a private `shift_targets_effect`
  that does the same walk over the serialized `Effect` (`serde_json::Value`).
  Swap it for `crate::abilities::shift_targets` once that lands.
- `NO_TARGET` is a private `const NO_TARGET: &str = "none"` until
  `decisions.rs` exports it.
- `chainItemCardId` on an item already known to be a trigger is read as its
  `source_id` (the same answer). The other chain.ts helpers (`chainExists`,
  `newestItem`, `leaveChain`, `sourceLocationOf`) are called.

**Type gap: `sourceAlone` is lost on resolution.** `passPriority`
(actions.ts:2653) puts a trigger's `sourceAlone` on the context it hands to
`execute`, and `holds` reads it (conditions.ts:443, Lonely Poro's "died
alone"). TypeScript's `EffectContext` interface does not declare the field
(it arrives through a spread), so the generated `EffectContext` has none and
the Rust drops it. Expect a mismatch where an effect asks whether a dead
source was alone. Fix: declare `sourceAlone?: boolean` on `EffectContext` in
abilities.ts and regenerate the types. `owedOn` hands its `EffectContext` to
`holds`; the Rust converts it to a `ConditionContext` (`condition_context`)
with `sourceAlone` and `sourceMight` unset, for the same reason.

**Identity checks.** `lapseImmediateGrants` returns `after` unchanged when
the kept list is as long as before. That is a value test, so there is no
difference. There are no other `===` checks on objects.

**JavaScript semantics kept by hand:**

- `Number(answer)` for a `chooseMode` answer: `js_number` (whitespace, empty
  string = 0, `0x`/`0o`/`0b`, exponents, `Infinity`). It has unit tests.
- A negative or missing array index is `undefined` (`playFrom`,
  `abilityIndex`, `lessByMightOfTarget`): `js_index`.
- `slice(0, n)` with a negative `n`: `js_take`.
- Stable sorts by a boolean key (`sort_by_key`) for rune choices.

**Speed (for A7).** `awaitDecisions`, `thenCleanup` and the other result
helpers take `&ActionResult`, as the generated signatures do, and clone. Taking
them by value would save most of the clones.

Suspected TypeScript bugs: `port/MISMATCHES.md`, 2026-10-30 (actions).

## layers

`layers.rs`, `restrictions.rs`, `conditions.rs`: every function of
`layers.ts`, `restrictions.ts` and `conditions.ts` is ported, in source
order, with no `todo!()` left.

**Harness.** `rb-diff states` (hashes every golden state; the hash reads
`keywordsOf`, `mightOf` and `controllerOf` of every permanent):

- before: 624 / 2,643 pass, the rest stopped at the `keywordsOf` stub;
- this branch alone: 624 pass, 2,019 unported, 0 mismatch; every unported
  state stops first at `engine/src/state.ts:856 legendsOf` (abilities-core),
  and would next reach `seatOf` / `sameLocation`;
- this branch with the `state.rs` helpers it reads (`seatOf`, `legendsOf`,
  `legendsIn`, `legendSeat`, `sameLocation`, `permanentsAt`, `opponentsOf`)
  filled in locally, not committed: **2,643 / 2,643 pass, 0 mismatch**.

`golden` and `traces` go through `applyAction` / `legalActions` (actions,
legal), so nothing of this part is reached there yet: golden 3,360
(0 pass, 3,360 unported: 2,853 at `applyAction`, 507 at `legalActions`,
0 mismatch); traces 30 (all unported at `legalActions`, 0 mismatch).
`conditions.rs` and `restrictions.rs` are not on the `states` path at all
(only `tagsOf`, `isUnit`, `controllerOf`, `mightOf`, `keywordsOf` from
layers are), so they are reviewed line by line against the TypeScript but
not yet checked by the harness.

**Other parts' functions called** (their stubs block verification until
they land): `state.rs` `seat_of`, `legends_of`, `legends_in`, `legend_seat`,
`same_location`, `permanents_at`, `opponents_of`, `played_by`,
`legend_empowered`, `is_seated`; `scoring.rs` `victory_score` (only for
the `nearVictory` condition).

**Changed signatures** (callers: none outside these files yet):

- `ReadonlySet<CardId>` was generated as the unusable `PaidDeathChoiceNamed`
  (a struct of the Set's methods). It is now `layers::Seen =
  indexmap::IndexSet<String>` in `one_level`, `passives_for`, `in_scope`,
  `count_matching`, `print_of`, `copy_root_of`, `seen_key_of`,
  `characteristics_of`, `compute_characteristics` and `unit_gears_of`.
  Callers passing `None` for `seen` are unaffected.
- `reductions_by`: `by: &[Option<PlayerId>]` (TypeScript's
  `(PlayerId | undefined)[]`; the generated `&[ReductionsByBy]` could not
  say "undefined").
- `in_scope`: takes the passive as `&Ability` (its `Passive` variant)
  rather than the generated `&PassiveAbility`, since every caller holds an
  `Ability`; a non-passive is in no scope.
- `passive_sources`: returns `Vec<PassiveSourceRef<'_>>`, borrowing the
  card and (for permanents) the permanent instead of cloning them into the
  generated `PassiveSource`.
- `sharedMemo` has no Rust counterpart (the memo is dropped).

**The memo.** `MEMO`, `sharedMemo`, `PASSIVE_INDEX`, `PRINTS_PASSIVE`,
`UNIT_GEARS` and `SEEN_KEYS` are dropped; every read computes directly
(DETERMINISM.md section 2). `seen_key_of` and `unit_gears_of` are ported
but have no caller (`is_unit` scans the modifiers instead of building the
set; same answer). The golden states run in well under a second, so the
`oneLevel` bound is enough without a cache so far; if a large board turns
out slow, a cache keyed on (card, `seen`) inside one top-level call is safe
(the state cannot change during it).

**Helpers added** (pub(crate), for the other two files and anyone else):
`layers::pid_str` / `parse_pid` (PlayerId to and from its string: record
and tally keys), `kw_str` (a keyword's string, the `keywordCounts` key),
`layer_of` (a modification's layer, decided by its op).

**Ported exactly, though odd:**

- JS `for…of` over `pending` sees entries pushed during the pass (`copyOf`,
  `grantAbility`); Rust walks it by index with the length re-read each step.
  A `grantKeyword` whose `per` count is 0 still marks the entry applied and
  the pass changed (TS `break` leaves the `switch`, not the loop).
- `keywordCounts` is an `IndexMap` with `shift_remove` when a copy takes a
  count to 0, so key order follows the TypeScript object.
- The derived abilities (`TEMPORARY`, `DEPLOY`, `QUICK_DRAW`, `WEAPONMASTER`,
  `VISION`, Hunt, Disarm, Empower) are built from their TypeScript literals
  through serde, so their shape is the generated type's.
- `printed()` computes the hand / off-hand / next-unit grants only on the
  printed path (TS computes them first and uses them only there; they are
  pure, so the answers are the same).

**Shared target directory: check which binary you ran.** On Windows the
`rb-diff` binary has no hash in its name (`target-shared/release/rb-diff.exe`
and `deps/rb_diff.exe`), so every worktree's build writes the same file, and
`cargo run` then counts yours as fresh and runs whichever agent built last.
One of this part's runs reported another worktree's numbers that way. The
numbers above come from a copy taken straight after building, checked by
its strings (a stub's `todo!` text, such as `layers.ts:2661 keywordsOf`, is
in the binary exactly while that stub is).

**Identity checks.** `expireModifiers` returns `state` itself when nothing
expired; Rust returns a clone (equal value). No other `===` on objects.

## costs

Every function of `cost.ts`, `costing.ts`, `pay-now.ts` and `decisions.ts`
is ported, with no `todo!()` left. The build is clean with no warnings.

**Signatures.** None changed.

**Hand-ported constants and helpers.**
- `cost::free()` is `FREE` and `cost::empty_pool()` is `EMPTY_POOL`.
  They are functions because an `IndexMap` cannot be a `const`.
- `decisions::NO_TARGET` is a `pub const &str`. The actions and
  abilities-core parts each keep a private copy for now; dedupe them at merge.
- `pub(crate)` helpers in `cost.rs`, for use anywhere:
  - `DOMAIN_KEYS` (`DOMAINS` as Power-count keys)
  - `domain_key(&Domain)`
  - `player_key(&PlayerId)` (the `"p1"` string)
  - `parse_player(&str)`

**Type shapes.** The generated types split one TypeScript shape in three
places; the port converts between them.
- `Ability::CostAura { .. }` becomes the `CostAuraAbility` struct that
  `costAurasFor` returns.
- `AbilityCost::Chosen { .. }` becomes `TriggerCostPoolCost` in
  `choosingCostsOf`.
- `NonResourceCostsOfOptions`, `ChoosingCostsOfOptions` and
  `ChosenCostReductionOptions` are one TypeScript type.
- `Partial<Cost>` (`AbilityCostChosenReducePlayCost`) is read as
  `{ ...FREE, ...partial }`.

**Identity.** These files compare no objects with `===`. Where TypeScript
returns the same state object (`consumeDiscount` with nothing to consume,
`nextSpellBonusSpent`, `spendOncePerTurnAuras`), Rust returns an equal
clone.

**Order points kept on purpose** (port/DETERMINISM.md section 1):
- `spend` writes a domain key into every bucket it visits while Power is
  owed, even an absent one (`bucket.power[domain] = (… ?? 0) - taken`). A
  spent pool therefore gains zero entries in DOMAINS order. The hash sees
  these.
- `subtract` and `discountOptionalCost` put the leftover [A] reduction on the
  first key with Power. `reducePower` and `addCosts` append new domains.
- `payNow` recycles in `cost.power` key order, zero entries included.
- `payNow` reads `slice(0, n)` the JavaScript way: a negative `n` counts back
  from the end.

**Latent issue (not reachable today).** `spendOncePerTurnAuras` asks
`costAuraEntriesFor` without the play's targets or destination. A
once-each-turn aura whose match reads them would never be marked spent. The
only once-each-turn aura in the pool, Orianna, reads neither. Ported as
written.

**Verification.** `riftbound-rs/crates/rb-engine/tests/costs.rs` replays
TypeScript answers recorded by `tests/costs-oracle.ts` and compares results
as JSON, with Power counts compared in key order. The recorded cases are:
- pure functions on seeded random pools and costs;
- golden states;
- augmented golden boards, with pool cards that price plays (cost auras,
  cost modifiers, keyword, timing and Legend spell costs), player
  modifiers, waiting discounts, tallies, runes and rune pools.

A case that reaches another part's `todo!()` counts as unported, not as a
mismatch. Results:

| Run | States | Cases | Pass | Unported | Mismatch |
|---|---:|---:|---:|---:|---:|
| Committed sample (`tests/costs-oracle.jsonl`), this branch alone | 28 | 5,547 | 1,680 | 3,867 | 0 |
| Committed sample, scratch merge (below) | 28 | 5,547 | 5,434 | 113 | 0 |
| Full set (`costs-oracle.ts … full`), scratch merge | 1,378 | 1,149,206 | 1,135,777 | 13,429 | 0 |

- The sample's unported cases on this branch alone are other parts' stubs.
- The scratch merge was a copy of this branch with other worktrees'
  in-progress files laid over it. Nothing was committed from it.
  - `state.rs`, `tokens.rs` and `abilities.rs` came from abilities-core.
  - `layers.rs`, `conditions.rs` and `restrictions.rs` came from layers.
  - `chainItemCardId` was a one-line stand-in.
- The merge's unported cases are `permissionSurcharge` (play) and
  `victoryScore` (combat).
- A mutation check found two injected bugs (a skipped zero key in `spend`,
  and the leftover [A] going to the last key) as 63 mismatches.

Run the sample with `cargo test -p rb-engine --test costs`. For the full
set, generate the file with `full` as a third argument and point
`RB_COSTS_ORACLE` at it.

**Harness.** Golden: 3,360 scenarios, all unported, so 0 pass and 0
mismatch. On this branch alone they stop at `applyAction` (2,853) and
`legalActions` (507). With the actions part also in the scratch merge, they
stop at `mighty.ts withMightSeen` (combat, wave 2). No golden scenario can
reach this part's code before wave 2 lands.

**Build hazard: the shared target directory.** Every worktree's `rb-engine`
gets the same metadata hash, because the package path is hashed relative to
the workspace root. Its dep-info lists sources as relative paths too. So
with one shared directory and one profile, Cargo can count another
worktree's artifact as fresh. My first `cargo test --release` ran against
another worktree's stubs for my own functions.

I built with my own profile name instead:
`--config 'profile.costs.inherits="dev"' --profile costs`, and `costs-rel`
for release. That keeps the shared directory and its lock but separates the
artifacts. I recommend every part does the same. My first two builds used
the shared `dev` profile. If your build ever showed stubs where your code
should be, this is why.

Two suspected TypeScript bugs are in `port/MISMATCHES.md`: `payNow` ignores
the pool once it falls back to runes, and a second waiting "next spell" or
"next card" grant goes to the following play.

## triggers

Every function of `triggers.ts`, `events.ts` and `tasks.ts` is ported in source
order, with `MULLIGAN_MAX` as a `pub const`. No `todo!()` is left, and the build
shows no warnings in these files.

**Signatures.** None changed. `enqueue` and `enqueueNext` take `&[Task]`, as
the stubs did, for TypeScript's rest parameter.

**Helpers added, `pub(crate)`, for anyone:**
- `events::event_card_id`, `event_player_id` and `event_battlefield_id` are
  `"cardId" in event` and its siblings. Each lists the variants that declare
  the field, so a new `GameEvent` variant has to be added by hand.
- `triggers::trigger_on` is `condition.on`, as a `TriggerSourceOnly`.
- `triggers::triggered_of` converts `Ability::Triggered` to `TriggeredAbility`.

**Generated types that split one TypeScript type.** Each is converted field by
field.

| TypeScript | Generated, as stored | Generated, as a parameter | Helper |
|---|---|---|---|
| the triggered ability | `Ability::Triggered {..}` | `TriggeredAbility` (also on a chain item) | `triggered_of` |
| `Extract<GameEvent, unitPlayed or spellPlayed>` | `GameEvent` | `PlayedFromZoneEvent` | `played_event_of` |
| `Extract<Task, cleanup or combatResolution>` | `Task` | `AskAboutReplacementTask` | `task_of` |
| `designated`'s subject | `TriggerConditionDesignatedSubject` | `TriggerSubject` | `designated_subject` |

**Identity checks.** These files compare no objects with `===`, and a grep of
`actions.ts`, `combat.ts` and `turn.ts` found no `=== state` on what they
return. Where TypeScript returns the same object, Rust returns an equal clone:
`noteMoves` with nothing to note, `applyCombatAssignment` and the other
`apply*` functions with the wrong task at the head. `harvestTriggers` always
clones `triggeredThisTurn`; TypeScript copies it only when a count changes, for
the layers' memo, which Rust does not have.

**Ported exactly, though odd:**
- `applyMulligan` does not check that the player is the one the head task names.
- `noteMoves` reads `state.permanents` for conquerors, not the record it is
  building. Only `movesThisTurn` differs between them, so the answer is the same.
- `harvestTriggers` checks `matches` with the source's controller, while the
  item and its tally use the actor (`controllerIsEventPlayer`).

**Verification.** All numbers below come from the `triggers-rel` profile.

`tests/triggers/gen-fixture.ts` replays every action of all 3,360 golden
scenarios on an instrumented temporary copy of the engine, and records the calls
the engine really makes (143,053 `harvestTriggers` calls, for example). It keeps
the smallest boards per feature. `oracle.rs`, a test module of `triggers.rs`,
replays them, and each kept harvest also checks `triggerSources`, `matches`,
`holdEchoes`, the per-event helpers and `noteMoves`.

Run it with `cargo test -p rb-engine --lib --config 'profile.triggers-rel.inherits="release"' --profile triggers-rel -- triggers::oracle --nocapture`.
Regenerate the fixture with `npx tsx <gen-fixture.ts> --golden port/golden --engine engine/src --cards port/cards.json`,
run from the main checkout. The default `--out` writes beside the script.

| Run | Oracle pass | Oracle unported | Oracle mismatch | Golden pass / unported / mismatch | States |
|---|---:|---:|---:|---|---|
| This branch, main at `0d15ac6` | 1,876 | 92 | 0 | 0 / 3,360 / 0 | 2,643 / 0 / 0 |
| Scratch merge with main at `b2f75fe` (combat) | 1,911 | 57 | 0 | 38 / 3,322 / 0 | 2,643 / 0 / 0 |
| Scratch merge with the combat and play branches | 1,926 | 42 | 0 | 106 / 3,254 / 0 | not run |

- `enqueueNext` (466) and `applyMulligan` (21) no longer block golden scenarios
  on main; 36 passed there before this part.
- `addsAtOnce` agrees on all 509 triggered abilities in the card pool.
- The 242 harvests fire 109 distinct trigger shapes and 35 of the 36 `on`
  values. The other one, `revealedFromDeck`, is never harvested by design.
- A mutation check injected 9 bugs together and got 156 mismatches. They were
  found by `harvestTriggers`, `triggerSources`, `holdEchoes`, the per-event
  helpers, `noteMoves` and `enqueueNext`. Coverage of `holdEchoes` is thin: only
  1 case in 242 noticed its default being changed.

**What this does not cover yet:**
- `runTasks` passes 9 of its 38 cases in the best run; the other 29 stop at
  `sweepFacedown` (board). `runTask` is at 33 of 43.
- An Add trigger resolving at once (`resolveAddsAtOnce`, 3 cases) stops at the
  `addEnergy` and `addPower` ops, wave 3.
- `applyDamageOrder`, `endTurn` and `beginTurn` have no cases, because the replay
  never calls them. They are checked only by reading them against the TypeScript.
- Boards over 100 cards (the whole-game soaks) are left out to keep the fixture
  at 1.6 MB, except for `applyMulligan`. Some near-miss features appear only on
  those boards. `traces` was not run.

Rerun the oracle after each merge: the unported cases then check the rest.

**Branch history.** This branch contains a merge of main at `0d15ac6`, made so
this log could be edited on its current form. The `triggers-scratch-merge`
branches used for the runs above are deleted, and nothing from them was kept.

One suspected TypeScript bug is in `port/MISMATCHES.md`: a dead unit's ordinary
triggers still watch the other events of its batch. Ported as written.
