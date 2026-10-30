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
