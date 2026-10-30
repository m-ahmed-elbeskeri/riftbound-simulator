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
| abilities-core | 1 | `abilities.ts` outside `executeEffect` (lines 3144-3593, 12019-12846), `tokens.ts`, `state.ts` | `abilities.rs`, `tokens.rs`, `state.rs` | 1,750 | |
| costs | 1 | `costing.ts`, `cost.ts`, `pay-now.ts`, `decisions.ts` | `costing.rs`, `cost.rs`, `pay_now.rs`, `decisions.rs` | 2,588 | ported |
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
