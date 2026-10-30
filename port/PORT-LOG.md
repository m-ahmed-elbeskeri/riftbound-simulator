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
| actions | 1 | `actions.ts` | `actions.rs` | 3,661 | |
| abilities-core | 1 | `abilities.ts` outside `executeEffect` (lines 3144-3593, 12019-12846), `tokens.ts`, `state.ts` | `abilities.rs`, `tokens.rs`, `state.rs` | 1,750 | ported |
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
