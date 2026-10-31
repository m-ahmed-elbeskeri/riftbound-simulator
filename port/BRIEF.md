# Porting brief: the TypeScript engine to Rust

For every agent porting part of `engine/src` into
`riftbound-rs/crates/rb-engine` (plan/PLAN.md A3 to A6). Read this, then
`port/DETERMINISM.md` (iteration order: the most common way a port goes
wrong), then the TypeScript files you own.

## The rule that makes it safe

The TypeScript engine is the **oracle**. A difference means the Rust is
wrong, unless a person decides the TypeScript is.

- **Never edit** `engine/` (source, tests, referee), `port/golden/`,
  `port/traces/`, `port/*.json`, `sim/referee/`, `riftbound-rs/crates/rb-diff`
  or `riftbound-rs/crates/rb-data/src/generated.rs` to make Rust pass.
- A suspected TypeScript bug goes in `port/MISMATCHES.md` (the scenario, the
  step, what each engine does, the rule). Port the TypeScript behaviour anyway.
- Never weaken a check or add tolerance anywhere.

## What you are given

- **Types** (`rb_data`, in the prelude): every engine type, generated from the
  TypeScript, with its doc comments. Same field names in snake_case, the JSON
  names kept by serde. Unions with a tag (`op`, `kind`, ...) are enums
  (`Effect::DealDamage { amount, target_index, .. }`); string unions are plain
  enums; `Record<K, V>` is `IndexMap<Str, V>` (`Str` is an interned string, port/PORT-LOG.md, Speed); `x?: T` is `Option<T>`;
  `x?: true` is `Option<True>`; results tagged `ok` are
  `ActionResult::Ok(..)` / `ActionResult::Rejected(..)`. If a generated type
  is wrong or unusable, say so in `port/PORT-LOG.md`; do not edit it.
- **Stubs** (`rb-engine/src/<module>.rs`): every top-level TypeScript
  function, exported (`pub`) and internal (`pub(crate)`), with its signature
  and a `todo!()` body. `port/STUBS.md` lists them, with the 8 whose
  signatures must be written by hand. `executeEffect` is split by op:
  `abilities_effects.rs` dispatches each `Effect` variant to its function in
  `abilities_ops_1.rs` .. `abilities_ops_4.rs`.
- **The harness** (`rb-diff`), from `riftbound-rs/`:

  ```
  RB_DIFF_ARGS="states --dir <repo>/port/golden" cargo test --release -p rb-diff --test harness -- --ignored --nocapture   # state hashes: summary + layers
  RB_DIFF_ARGS="golden --dir <repo>/port/golden" ...                                                                    # 3,360 scenarios from the engine tests
  RB_DIFF_ARGS="traces --dir <repo>/port/traces" ...                                                                    # 30 whole games
  ```

  (Run it as a test, as above, not with `cargo run`: see port/PORT-LOG.md,
  "Building on this PC". Set the target directory and job count given there.)

  Each prints pass / unported / mismatch, by port-order module, which stubs
  stop the most scenarios, and the first mismatches with a summary diff
  (`--show N`, `--file <golden file prefix>`, `--report out.json`).
  `<repo>` is the main checkout, `C:/Users/A/Downloads/riftbound-simulator`:
  the scenario files are generated and not in git, so a worktree has none.

## How to port

1. **Port behaviour, not intent.** Same logic, same order of iteration, same
   order of events, same branches, including the odd ones. Don't fix or
   tidy anything. Keep the TypeScript's rule citations (`R359.2`) and the
   comments that explain a choice.
2. **Keep the signatures.** Other modules call them. If one cannot work,
   change it and record why in `port/PORT-LOG.md` (and fix the callers that
   exist). Internal helpers you add yourself are yours to shape.
3. **Immutability.** TypeScript builds new objects (`{ ...state, x }`). Take
   `&GameState`, `let mut next = state.clone();`, change it, return it.
   Speed comes later (A7); clarity and parity now.
4. **Key order** (`port/DETERMINISM.md`): a record is an `IndexMap` and its
   order is read by the engine. Adding a new key appends; setting an existing
   key keeps its place (`{ ...obj, [k]: v }`); `delete obj[k]` is
   `shift_remove`, **never** `swap_remove`. `Object.keys/values/entries` are
   insertion order. Power counts (`cost.power`, a pool bucket's `power`) are
   read in key order too.
5. **Identity.** TypeScript sometimes asks "did anything change?" with `===`
   on objects (`outcome.state.permanents === state.permanents`). Use value
   equality (`==`) unless the code needs identity; note any case where the
   two could differ. Module-level memo caches (`WeakMap`) are dropped: compute
   directly (`port/DETERMINISM.md` section 2 shows the memo is pure).
6. **Optional fields.** Absent and present are different states (the hash
   sees them). Write a field exactly when TypeScript writes it. `x?: true`
   fields are `Some(True)` or `None`, never false.
7. **Throws.** `throw new Error(msg)` becomes `panic!("{}", msg)` with the
   identical message: golden scenarios record what threw and with which
   text, and the harness compares it.
8. **Sorting.** JS `sort` is stable: use `sort_by` (stable), never
   `sort_unstable`. A JS `sort()` with no comparator compares as strings,
   even numbers. `localeCompare` is not byte order; check what the TS uses.
9. **Numbers.** `i64`. Watch `Math.floor` of negatives, `Math.max()` of an
   empty list (`-Infinity`), and `||` / `??` on 0.
10. **Maps and Sets** (`new Map`, `new Set`): `IndexMap` / `IndexSet`
    (insertion order, like JS).
11. **No Node or browser APIs**; no randomness (the engine has none,
    `port/RNG.md`).

## When is a part done

- No `todo!()` left in your files; `cargo build -p rb-engine` clean with no
  new warnings in your files.
- The harness: no mismatch in a scenario that reaches only ported code, and
  for what you own, the scenarios it unblocks pass. Record the counts.
- Commit on your branch with a message saying what is ported and the
  harness numbers. Do not push; do not merge.

## Claiming and logging

`port/PORT-LOG.md`: who owns which files (claim before you start), decisions
(a changed signature, a type problem, an identity check that could differ),
and what is left. Edit only the files you own, your row of the log, and
`port/MISMATCHES.md` (append only). `lib.rs`, `prelude.rs` and `Cargo.toml`
belong to the coordinator: ask in the log if you need a dependency.

**Scratch files:** the session scratch folder is shared by every agent. Keep
your work in a folder named for your part (`scratchpad/<part>-merge/`), and
never delete or overwrite a folder you did not create.
