# Porting the engine to Rust: the referee

What the Rust port (plan/PLAN.md, Phase A) is checked against. The
TypeScript engine is the oracle; nothing here changes what it does.

| File | What |
|---|---|
| `REFEREE.md` | canonical JSON and the 64-bit hash, the state summary, legal-move summaries, the trace format and its tools |
| `GOLDEN.md` | golden scenarios exported from the engine's tests, and how to export and verify them |
| `RNG.md` | every random number generator, its algorithm bit for bit, and the order of calls |
| `rng-vectors.json` | test vectors for `RNG.md` (seed to outputs, shuffles, mixes, both deals) |
| `DETERMINISM.md` | everything whose result depends on iteration order, sort comparators or number formats, and what Rust must do to match |
| `golden/` | the exported scenarios (generated, not committed; see `GOLDEN.md`) and `verify-report.json` |

Commands, from the repository root:

```
npx tsx sim/cli/trace-check.ts --games 32 --from 0           # record + replay self-check
npx tsx sim/cli/trace-record.ts --seed 7 --decks yi,vex --agents random,greedy --out runs/traces/g7.jsonl
npx tsx sim/cli/trace-replay.ts runs/traces/g7.jsonl --mode both
npx tsx sim/cli/summary-diff.ts a.json b.json
npx tsx sim/cli/rng-vectors.ts                                # rewrite rng-vectors.json
npx tsx sim/cli/golden-verify.ts port/golden                  # after an export (GOLDEN.md)
```

Results and open items: `plan/STATUS.md`, section A1.
