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
| layers | 1 | `layers.ts`, `restrictions.ts`, `conditions.ts` | `layers.rs`, `restrictions.rs`, `conditions.rs` | 4,047 | |
| actions | 1 | `actions.ts` | `actions.rs` | 3,661 | ported: golden 0 pass / 3,360 unported / 0 mismatch, every scenario now stops past `applyAction` (`withMightSeen` 2,853, `legalActions` 507); see `## actions` |
| abilities-core | 1 | `abilities.ts` outside `executeEffect` (lines 3144-3593, 12019-12846), `tokens.ts`, `state.ts` | `abilities.rs`, `tokens.rs`, `state.rs` | 1,750 | |
| costs | 1 | `costing.ts`, `cost.ts`, `pay-now.ts`, `decisions.ts` | `costing.rs`, `cost.rs`, `pay_now.rs`, `decisions.rs` | 2,588 | |
| triggers | 2 | `triggers.ts`, `events.ts`, `tasks.ts` | `triggers.rs`, `events.rs`, `tasks.rs` | 3,015 | |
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
at once and run the machine out of memory:

```
CARGO_TARGET_DIR=C:/Users/A/Downloads/riftbound-simulator/riftbound-rs/target-shared CARGO_BUILD_JOBS=4 cargo build -p rb-engine
```

(PowerShell: `$env:CARGO_TARGET_DIR = "..."; $env:CARGO_BUILD_JOBS = "4"`.)
Cargo holds a lock on the target directory, so builds take turns.

## Decisions and notes

(each part adds a section here: changed signatures, type problems, identity
checks that could behave differently, anything a reviewer should look at)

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
