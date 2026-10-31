# Porting the engine to Rust

What the Rust port (plan/PLAN.md, Phase A) is built from and checked
against. The TypeScript engine is the oracle; nothing here changes what it
does. The Rust workspace is `riftbound-rs/`.

| File | What |
|---|---|
| `REFEREE.md` | canonical JSON and the 64-bit hash, the state summary, legal-move summaries, the trace format and its tools |
| `GOLDEN.md` | golden scenarios exported from the engine's tests, and how to export and verify them |
| `RNG.md` | every random number generator, its algorithm bit for bit, and the order of calls |
| `rng-vectors.json` | test vectors for `RNG.md` (seed to outputs, shuffles, mixes, both deals) |
| `DETERMINISM.md` | everything whose result depends on iteration order, sort comparators or number formats, and what Rust must do to match |
| `golden/` | the exported scenarios (generated, not committed; see `GOLDEN.md`) and `verify-report.json` |
| `CARDS.md` | the cards as data (A2): `cards.json`, the generated Rust types in `rb-data`, the round-trip test |
| `cards.json` | every card, rune and token as JSON, loaded by `rb-data` (generated; `sim/port-data.test.ts` keeps it current) |
| `PORT-SPECIAL-CASES.md` | where the engine names a particular card outside the card data, so Rust must too |
| `SIM.md` | the simulator layer in Rust: `rb-sim` (deal, move lists, whole games) and `rb-py` (Python bindings) |

Commands, from the repository root:

```
npx tsx sim/cli/trace-check.ts --games 32 --from 0           # record + replay self-check
npx tsx sim/cli/trace-record.ts --seed 7 --decks yi,vex --agents random,greedy --out runs/traces/g7.jsonl
npx tsx sim/cli/trace-replay.ts runs/traces/g7.jsonl --mode both
npx tsx sim/cli/summary-diff.ts a.json b.json
npx tsx sim/cli/rng-vectors.ts                                # rewrite rng-vectors.json
npx tsx sim/cli/golden-verify.ts port/golden                  # after an export (GOLDEN.md)
npx tsx sim/cli/export-cards.ts                               # rewrite cards.json
npx tsx sim/cli/gen-rust-types.ts                             # rewrite rb-data's generated.rs
npx tsx sim/cli/special-cases.ts                              # engine code that names a card
cd riftbound-rs && cargo test                                 # every card loads in Rust
```

Results and open items: `plan/STATUS.md`, sections A1 and A2.
