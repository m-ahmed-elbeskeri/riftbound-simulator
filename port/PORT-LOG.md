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
