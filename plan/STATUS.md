# v2 plan: status

Where each milestone of `plan/PLAN.md` stands. Newest first within a phase.
Where this file and the plan disagree, this file is the measured one.

## Phase A: Rust engine

### A3 to A6. The port (2026-10-30)

**Foundation done** (on main, nothing pushed):
- **Types for the whole engine**, generated from the TypeScript
  (`sim/referee/rust-types.ts`): 421 types, from `GameState`, `Action`,
  `GameEvent` and `ActionResult` down. Every recorded state and action
  round-trips identically: 2,643 golden states, 101,500 golden actions, 207
  trace states, 7,189 trace actions (`rb-data/tests/states.rs`).
- **`rb-core`**: canonical JSON, FNV-1a 64, and the simulator's RNG
  (mulberry32, mix, shuffle, pick), matching `port/rng-vectors.json` exactly.
- **The skeleton** (`rb-engine`, `sim/cli/gen-rust-stubs.ts`): one Rust module
  per TypeScript rules module, 540 functions (321 exported, 219 internal)
  stubbed with translated signatures; `executeEffect`'s 283 ops split into a
  finished dispatcher and four op files (`sim/cli/gen-rust-ops.ts`).
- **`rb-diff`**: the state summary in Rust, and replay of golden scenarios,
  traces and recorded states, reporting pass / unported / mismatch by module
  and the stubs that block the most. Before any porting: 624 of 2,643
  recorded states already hash identically (the summary is exact); 3,360
  scenarios and 30 traces stop at `applyAction` / `legalActions`.
- **Porting brief and log**: `port/BRIEF.md`, `port/PORT-LOG.md` (twelve
  parts in three waves of four agents), `port/MISMATCHES.md`.

**Deviation from the plan's crate layout (A3):** one engine crate,
`rb-engine`, with one module per TypeScript file, instead of `rb-core` /
`rb-rules` / `rb-effects` / `rb-legal`. The TypeScript modules import each
other in cycles, which separate crates cannot; mirroring the files also lets
a reviewer read the two side by side. `rb-core` holds only what the referee
shares (hash, RNG).

**The port is complete** (2026-10-30, twelve parts in three waves): no
`todo!()` is left in `rb-engine`, about 36,000 lines of TypeScript. Each part
also has an oracle test that replays real TypeScript calls (`tests/` in the
crate: over 20,000 cases, plus 1.15 million for costs when regenerated).

**Parity on everything recorded** (2026-10-31, re-recorded after every engine fix
and the speed pass; engine suite 4,109 of 4,109, simulator 130 of 130):

| Check | Result |
|---|---|
| Golden scenarios from the engine tests | 3,470 pass, 0 unported, 0 mismatch |
| Whole games, every decision's state hash and legal list | 30 pass (4,766 steps), 0 mismatch |
| Recorded states, hash with layer-derived values | 2,741 pass, 0 mismatch |
| Fresh fuzz games (a third random legal decks, a third greedy, a third random play) | 1,000 pass (160,194 steps), 0 mismatch |
| Card soak, random legal decks for every Legend | 174 games, none unfinished, no errors |

The plan asks for zero mismatches over 10M+ fuzzed games before Phase B
trains for real. The limit is recording them: the TypeScript makes about 7
games/s on this PC, so that is weeks of machine time. To extend the fuzz:
`npx tsx sim/cli/trace-check.ts --games 200 --from 0 --seed 50000 --out runs/fuzz/t0 --keep true`,
then `rb-diff traces --dir runs/fuzz/t0 --jobs 8`.



### A8. Switch-over (foundation, 2026-10-31)

**Built:** `rb-sim`, the simulator layer in Rust (decks
and legality, the deal, `legalMoves`, the random agent, the game loop,
`rb-sim-bench`), and `rb-py`, a vectorised environment for Phase B on PyO3 0.30.
Details and commands: `port/SIM.md`. **Not built:** `rb-node` and `--engine rust`,
the `mcts`, `expert`, `tree` and `oracle` agents, observations as arrays.

| Check against the TypeScript | Result |
|---|---|
| `randomDeck` text, `validateSpec`, `sideboarded` | 98 random decks, 126 verdicts, 48 sideboardings agree |
| `duelSetup` vectors | 12 agree |
| The 30 recorded games, reproduced from seed and decks | 30 start hashes, 4,793 legal-move lists, 4,763 decisions, 2,343 agent picks, 7,189 state hashes agree |
| Fresh random-agent games on random legal decks, all 58 Legends | 464 agree (66,577 decisions), every decision, end hash and winner |

`rb-py` ran 32 games from Python, not yet the plan's 4,096. Speed is in A7.

**The bots in Rust (2026-10-31):** the value and policy models (linear, small network,
entity network), `greedy`, `policy@value=...;policy=...`, `gumbel:...@...`, the deck
search's `mutate`, `crossover`, `deckKey`, `diffDecks`, and `rb-sim-arena`. Floats agree
bit for bit, and no check below has a mismatch.

| Check against the TypeScript | Result |
|---|---|
| `Math.exp`, `log`, `tanh`, `expm1`, `sqrt` | 4,000,000 seeded values and 105 special inputs, same bits |
| Every number in the model files | 217,203 numbers in 5 files, same bits |
| Every decision of real games: features and entities for both seats, values, rows, logits, priors, own-goal flags, greedy's scores, next state hash | 120 games (40 proper decks, 80 random legal decks), 17,059 decisions, same bits |
| Whole games, greedy and the policy network picking, 14 pairs of agents, both seats | 282 games (224 proper decks, 58 random legal decks), 41,232 decisions: same picks, same `lastValue`, same end hash |
| The recorded games, greedy seats now choosing for themselves | 30 games, 4,766 picks agree |
| Gumbel with a simulation cap and a fixed seed, `lastSearch` included | 44 games, 5,363 decisions: 34 whole games with 8 or 16 simulations, 2 whole games at the benchmark's 96, 8 random-deck games to 50 decisions, 2 more at 96 to 30 |
| `mutate`, `crossover`, `deckKey`, `diffDecks` | 1,296 mutations of all 4 kinds, 90 crossovers |
| `rb-sim-arena` against `npm run arena`, same seeds | 112 games identical in winner, steps, turns, points and every action |

Speed, `rb-sim-arena` beside `npm run arena` at the same time on 2 threads each, seconds
inside games, `release`-based profile, other builds running:

| A against B | Games | TypeScript | Rust | Rust games/s (2 threads) |
|---|---:|---:|---:|---:|
| `policy@V` against `greedy@V` | 64 | 654 | 93 (7.0x) | 1.37 |
| `greedy` (linear) against `random` | 40 | 108 | 20 (5.4x) | 3.78 |
| `policy@V` against `policy@V` | 40 | 91 | 17 (5.3x) | about 2.3 |
| `gumbel:sims=8@V` against `policy@V` | 8 | 3,861 | 878 (4.4x) | 0.02 |

The network is the smaller part now: playing policy against policy, the network is 22%
of the time (`entitynet.rs` vectorises without reordering a sum), the move list 30%, and
applying each move and settling it to build its row 40%. So this is less than the move
list's 18x (A7): every legal move's next state is built and settled, which is what the
list's own speed work avoids, and what A7's remaining design work would help.

**A finding for the plan's gate:** a time cap does not carry over. `gumbel:ms=2200,sims=96`
ran 8.0 simulations per searched decision in TypeScript and 48.5 in Rust on this PC, with
other work running (4 games and 8). The frozen benchmark's "96 simulations" was never
reached within 2.2 s in either. So in Rust the same spec is a much stronger bot than the
one the ladder rated, and a B5 gate run against it would be harder than the plan assumes.
To measure against the bot as it was, name a simulation count (about `sims=8`, or measure
it on the machine that rated it, and drop `ms`). A person should choose which it is.

**Decided (2026-10-31):** B5's gate is the network-only bot, `policy@value=...;policy=...`, which has no time cap. On the ladder (B7), `benchmark-v9` in Rust is `gumbel:sims=8@...`, the bot as it was rated, with no `ms`; a stronger search count is a separate rung with its own name.

### A7. Speed (started 2026-10-30)

Same 30 recorded games, one core, nothing hashed (`rb-bench`,
`sim/cli/bench-replay.ts`):

| Engine | Decisions/s | Note |
|---|---:|---|
| TypeScript | 290 | the baseline |
| Rust, straight port | 9 | every clone deep-copied every card's abilities; no layer memo |
| + copy-on-write fields (`Shared<T>`) | 196 | |
| + layer memo keyed by field identity | 265 | key wider than TypeScript's, so a hit equals computing afresh |
| + legality probe (`tasks::Probing`), shared characteristics | 475 | `legal_actions` skips the task queue, which never decides acceptance; about 890 with nothing else running |
| + mimalloc | 933 | half the profile's samples were in the Windows heap |
| + interned strings (`Str`), Fx hash | 1,253 | an id is a `&'static str`: free to copy, nothing to drop, `==` compares addresses |
| + shared zones and abilities, offers refused on sight skipped, probes stop early | 2,209 | |
| + memo survives a harvest, rune pool out of its key | 4,808 | every harvest gave `triggeredThisTurn` a new identity, which cleared the memo after every action |
| + queue moves its state, harvest walks only what can trigger | 5,645 | |
| + a quiet look at Might is not repeated | 5,954 | |
| + rune counts out of the memo's key until read | 6,395 | |
| same, `--profile fast` (fat LTO, one codegen unit) | 6,981 | `fast` in `riftbound-rs/Cargo.toml`, for what trains; a full build takes about 8 minutes |

These are decisions per CPU second, the steadiest number on a PC doing other
things. `rb-bench --sample <out.txt>` profiles a run (`crates/rb-bench/src/sampler.rs`:
no admin rights, nothing to install), and `RB_SAMPLE=<out.txt> rb-sim-bench` does
the same for the move list.

What a training game costs is the move list, which also applies rune uses and
tries each play on the payments it could use. `rb-sim-bench`, random against
random on the proper decks, one core:

| Engine | Games/s | Note |
|---|---:|---|
| TypeScript | 1.32 | `sim/cli/bench-engine.ts` |
| Rust before this work | 0.78 to 1.0 | every accepted action applied in full |
| + `probe_action`, and everything above to that point | 9.33 | |
| + queue and harvest | 13.56 | |
| + quiet looks | 16.66 | |
| + rune counts out of the memo's key | 21.3 | payments are 52% of the time, and a recycled rune no longer starts the memo again |
| same, `--profile fast` | 23.5 | about 4,200 decisions/s, 18x TypeScript |

Each step is rechecked against the recordings (traces, states, golden, the oracle
tests, rb-sim's own). The plan's target of 1,000 random games/s per core is 40x
further on. No one thing stands in the way now: the profile's largest self time
is under 8%. Most of what is left is the design: a state copied per probe (17
atomic counts each way, 8% of the time), map lookups by text (about 15%), layers
recomputed from scratch when the board changes (11%), and candidates tried one at
a time rather than generated legal (`legal_actions` is still most of a decision).
Getting there means integer ids in the hot paths, characteristics updated
incrementally, and direct legal-move generation, which A3 wanted and which would
have to be proven equal candidate by candidate.

Build notes for this low-memory PC are in `port/PORT-LOG.md`. The TypeScript bugs
found while porting are in `port/MISMATCHES.md`; all of them are fixed in both
engines.

### A2. Cards as data (2026-10-30)

**Done** on main (nothing pushed). Details in `port/CARDS.md`. No engine
file changed; engine 4,016/4,016, simulator 126/126 (the two new drift
checks included), `cargo test` 5/5, typecheck clean.

- **Export:** `port/cards.json` (0.9 MB): all 1,085 cards a deck can hold
  (550 units, 271 spells, 132 gear, 74 battlefields, 58 legends), the 6
  basic rune templates, the 10 token kinds, the Baron Pit, the Brush and the
  ban list. Every value checked to survive JSON unchanged; no fractions.
- **Rust types generated from the TypeScript types**, not written by hand
  (`sim/referee/rust-types.ts`, 5 s): 119 types, 812 tagged variants, from
  `CardInstance` down through `Ability` (28 kinds), `Effect` (283),
  `Condition`, `Modification`, `TriggerCondition` and the rest, with the
  engine's doc comments and rule citations carried over. It covers the whole
  vocabulary, including effects no card uses yet.
- **Round trip:** `cargo test` in `riftbound-rs/`: all 1,103 card objects
  load and serialize back identical; Power costs keep their key order;
  unknown fields are refused. Five tests, all passing.
- **Compiled form:** `CardTable` (integer card indexes, interned printed
  names, rune and token templates, ban list). Faster internal forms for
  filters and effects wait for the engine crates (A3), where the hot paths
  will be known.
- **Kept in step:** `sim/port-data.test.ts` fails when `cards.json` or
  `generated.rs` is out of date; `CLAUDE.md`'s card section says to
  regenerate both.
- **Special cases** (`port/PORT-SPECIAL-CASES.md`): only five places in the
  engine name a card outside the data: the ban list (exported), the Gold,
  Brush and Baron Pit found by name, and the Abandoned Ground battlefield
  built in `concede.ts` (multiplayer only, written by hand in Rust).

Findings:
- **The pool's order depends on the runtime.** `CARD_POOL` iterates module
  namespaces: alphabetical under Node and `tsx` (the ES spec), declaration
  order under vitest. So `randomDeck` and anything else that walks the pool
  gives different decks for the same seed under vitest than under Node. The
  export sorts by id. A Rust deck search (C1) must match Node's order.
- `Effect` declares `moveChosenTo` twice (same fields); harmless, could be
  deleted from the engine.

### A1. The referee (2026-10-30)

**Done**, on local branch `a1-referee` (cut from `oracle-v1`, nothing
pushed), merged into main on 2026-10-30. Instrumentation only: no file under `engine/src` changed. The
normal suites are unchanged: engine 4,016/4,016, simulator 124/124
(the 114 plus 10 new referee tests), simulator typecheck clean, engine
typecheck clean apart from the old missing `ws`/React types. Index of
everything: `port/README.md`.

| # | Deliverable | Where |
|---|---|---|
| 1 | Canonical state summary (`rb-summary/1`), 64-bit hash (FNV-1a 64 over canonical JSON), readable diff | `engine/referee/summary.ts`, `canon.ts`; `sim/cli/summary-diff.ts`; format in `port/REFEREE.md` |
| 2 | Canonical summaries of the engine's `legalActions` and the simulator's `legalMoves`: count, hash of the sorted list, hash of the list in order | `engine/referee/legal.ts`, `sim/referee/legal.ts` |
| 3 | Trace recorder and replayer (`rb-trace/1` JSONL: per decision the actions, the state hash after each action, both legal hashes at the next decision; full state every 25 steps) | `sim/referee/trace.ts`; `sim/cli/trace-record.ts`, `trace-replay.ts`, `trace-check.ts` |
| 4 | Golden scenarios from the engine tests, behind `RB_GOLDEN=<folder>` (normal runs unchanged); verifier | `engine/tests/golden/`, `engine/vitest.config.ts`; `sim/cli/golden-verify.ts`; `port/GOLDEN.md` |
| 5 | Exact RNG: both generators documented bit for bit with call order; test vectors | `port/RNG.md`, `port/rng-vectors.json` (`sim/cli/rng-vectors.ts`) |
| 6 | Determinism audit | `port/DETERMINISM.md` |

**Record/replay self-check** (`trace-check.ts`, seeds 1000 to 1319): 320
games, 52,022 decisions, every one replayed identically both from the seed
(dealing again, which checks the shuffles) and from the recorded JSON: the
state hash after every engine action, the legal-move and legal-action
lists (count, set and order) at every decision, the full state at every
snapshot. 107 games on the proper decks with random agents, 107 with greedy
agents, 106 on random legal decks (one greedy, one random agent); 57 of the
58 Legends played; every game finished with a winner. No non-integer,
non-finite or Map/Set value appeared in any state. Cost: about 24 s per
game recorded and replayed twice (10 processes on 16 cores, so about 2
games/s in all); hashing every state is most of it.

**Golden scenarios.** **2,800 of the 4,016 tests export
scenarios, and all 2,800 export cleanly**: 3,360 scenarios, 194,347 steps,
every one replayed identically on the TypeScript engine from its state as
parsed JSON (same state and event hashes, same refusals, same legal-action
answers, same final state). The suite passes 4,016/4,016 while recording.
The other **1,216 tests record nothing because they never act on a game
state** through `applyAction` or `legalActions`:

- 474 make no engine call at all: card-data checks (356 are
  `decks.test.ts`'s per-card printed-text cases; tags, coverage, JSON
  round trips).
- 742 call engine functions directly, mostly queries and internals:
  `abilities.execute` (218 tests), `layers.mightOf` / `keywordsOf` /
  `characteristicsOf` (176 by main subject), `costing.totalCostOf` (64),
  `decisions.legalTargets` (33), `deck.startGame` / `validateDeck` (46),
  internal action functions such as `standardMove` (46), `view.viewOf`,
  `match.*`, `concede`, `combat.killUnits`. The full breakdown by module and
  function is in `port/golden/verify-report.json`.

By A4's port order, 489 clean scenarios need nothing past step 5 (combat
and showdowns), 1,221 nothing past step 6 (effects) and 1,648 nothing past
step 7 (triggers); 1,288 involve a legal-action question (step 11). Export about 14 minutes (18 with other
work running), 27 MB in 137 files, byte-identical between runs; the
`.jsonl` files are git-ignored and `port/golden/verify-report.json` is
kept. Verifying takes about 10 minutes.

**What the Rust port must watch for** (details in the `port/` files):

1. **The engine has no RNG.** Nothing in `engine/src` draws a random number
   during play, so `GameState` holds no RNG state and the plan's "one `Rng`
   per game inside the state" does not apply. Randomness is only the deal
   (mulberry32 `shuffle` via `mix(seed, seat, 1|2)`, battlefield
   `mix(seed, seat, 3) % 3`) and the agents' one stream per game
   (`mix(seed, 0xa11ce)`). The engine's own `matchup` deal uses a separate
   LCG (`port/RNG.md`).
2. **Record order is state.** `permanents` (above all), `players`,
   `facedown`, `facedownExtra` and `battlefields` are read in insertion
   order; use `IndexMap` with `shift_remove`, re-entry appends. The hash
   checks this for those and for `cards` and `runes` too.
3. **Power counts keep key order** (`costing.ts:112`, `actions.ts:763`):
   an ordered `(Domain, n)` list, zeros kept, not a `[i32; 6]`. The summary
   writes them as pairs so the hash sees it.
4. **Raw field presence counts.** The summary shows fields as TypeScript
   leaves them (`false` or absent, `[]` or absent), and the events of each
   action are hashed too: events drive triggers.
5. **Legal-move order** must match (`o` hash), not just the set, or a
   seeded random agent picks differently; `sim/moves.ts` dedupes with
   `JSON.stringify` keys and appends payments and group moves in a fixed
   order.
6. **Deck JSON key order** decides the shuffle (`instantiate` walks
   `Object.entries(spec.main)`), and the card pool's order comes from ES
   module namespaces, which list exports alphabetically: A2's `cards.json`
   should carry `CARD_POOL` order.
7. **Floor division** where a numerator can be negative
   (`conditions.ts:799`, `scoring.ts:95`); stable sorts with the same
   comparators everywhere (`sort_by`, never unstable).

**Open items for a person to decide:**

- **Layer memo blind spot:** closed on 2026-10-31. `facedown` and `facedownExtra`
  are in `INPUTS` in `layers.ts`, and in the Rust memo's key.
- **Committing the golden files** (26 MB) or regenerating them on demand
  from the tagged oracle.
- **The 742 tests that call engine internals** export nothing a port can
  replay. Most check one function on a built board (Might, keywords, a
  cost, legal targets, `execute` on one effect). If a module port wants
  them, the recorder's call census already finds them; exporting "function
  scenarios" (state, function, arguments, result) would be the next step.
  The action scenarios already check Might, keywords and control on every
  permanent after every action, through the summary.

### A0. Prepare (started 2026-10-29)

| Step | State |
|---|---|
| 1. `loop-5` arena "crash" | **Not a bug.** See below. The current arena runs to the end. |
| 2. TypeScript speed baseline | **Measured.** See below. |
| 3. Freeze benchmark bot | **Done:** `models/benchmark-v9` (README inside has the agent specs and checksums). |
| 4. R354, units skip the chain | **Settled: the engine was right**, the README was wrong. See below. |
| 5. README card count | **Done**, and the wrong "Units skip the chain" limit removed. |
| 6. Commit and tag the oracle | **Committed and tagged `oracle-v1`** in a new local git repo (nothing pushed). |

**6. The oracle.** Tag `oracle-v1` is the first commit of the local repo
(2026-10-29): engine 4,016/4,016 tests (137 files), simulator 114/114 (15
files), simulator typecheck clean, engine typecheck clean apart from the old
missing `ws`/React type packages. `.gitignore` keeps `runs/` local except
the project docs in `runs/card-todo/` and `runs/meta/`. Nothing is pushed:
whether the GitHub repo is public or private is still the user's call.

**1. loop-5.** The log's last line is `exit -1` with no error printed. On
Windows, -1 is the exit code `Stop-Process` (.NET `Process.Kill`) leaves, not
an exception (Node exits 1 for an uncaught error). The timestamps agree: the
log was last written at 10:15 on 3 October, `models/cand5` (the loop-5
candidate) was copied out at 10:16, and the arena was then run by hand
(`runs/cand5-arena.log`, 324 games, finished 11:13, 50.3%). The arena had
been running since about 21:55 the night before, so it was most likely stalled
by the PC sleeping (train.cmd warns about this) and then stopped. The arena
code has since been rewritten (per-matchup gate, cached baseline). A
one-generation smoke run of the current code (`--net entity --search tree`,
Yi and Vex, 4 games, 4 sims) went through self-play, training and the arena
and exited 0 on 2026-10-29. Nothing to fix; keep the PC awake for long runs.

**2. Speed baseline** (`npx tsx sim/cli/bench-engine.ts 1000 1`): random
against random on the four proper decks (Yi, Vex, Kennen, Irelia, every
pairing), one core, nothing logged, Node 22.15, this PC (16 logical cores).

| Measure | 2026-10-29 |
|---|---:|
| Games per second | **1.45** |
| Decisions per second | **264** |
| Decisions per game | 182 (median 175) |
| Legal moves per decision | 3.5 |
| Game time | median 568 ms, slowest 3.9 s |
| Unfinished (4,000-decision cap), errors | 0, 0 |
| Total | 1,000 games in 692 s |

Legal-move generation is the whole cost: `sim/moves.ts` applies every
candidate action to check it and keeps the resulting state, and the random
agent then just takes one of those states. That is the "try everything"
approach A3 replaces with direct generation. At 3.5 moves per decision it
comes to roughly 1 ms per candidate action applied. The plan's "about 4
random games/s per core" was optimistic for these decks: the Rust target of
1,000 games/s/core is about 700x this baseline, not 250x.

**4. R354.** A played card does go to the chain first (R354.1), but only
while it is pending: once its choices and costs are finalized, R359.2 says
"A Permanent leaves the Chain and becomes a Game Object", and only a spell
"lingers on the Chain" for Reactions (R359.3, R359.3.c). Both rules files
(the older one and 2026-10-09) say the same. So nobody can react to a unit or
gear being played, only to its triggers, which is what the engine does:
`playUnitFromHand` (`engine/src/actions.ts`) finalizes the play and calls
`enterBoard` (`engine/src/enter.ts`), citing R359.2. The README's "Units skip
the chain" limit misread R354 and is removed. No engine change.

## Phase B: Play AI

### The fifth rented run: the pilot check's focus decks (2026-11-18 to 2026-11-19, done)

Written up on 2026-12-26 from the `cloud-results-5` branch (no session recorded it when it finished). The config is
`python/rift/configs/cloud-run5.yaml`: run 4's settings, from run 4's network, with the pilot check's focus list
(`decks/focus-2026-11-17/`, Ezreal, Kha'Zix and Rengar, the decks the network played worst for their strength)
dealt in 15% of the episodes. It finished on its own at 2026-11-19 13:22 UTC: 560 updates in 23.5 hours, about 2.5
minutes an update. The branch holds the network (network alone, `init_from`-ready), `log.jsonl`, `summary.md`
(the evaluation every 40 updates) and the final evaluations; the full checkpoint with the optimizer state went
with the machine.

| Final network (update 560), greedy, 200 deals a set, each played twice | proper | exam | held-out |
|---|---:|---:|---:|
| Against `benchmark` | 0.943 (0.919, 0.966) | 0.782 (0.748, 0.817) | 0.950 (0.929, 0.971) |
| Against the network it started from (`runs/home/best.pt`, update 550) | 0.542 (0.501, 0.584) | 0.510 (0.484, 0.536) | 0.507 (0.464, 0.551) |

A little ahead of run 4 on the proper decks and level on the rest. Over the run the benchmark rates moved within
their intervals (exam 0.74 to 0.78, held-out 0.94 to 0.98): the focus list did not cost the general play anything.

**It lifted the three focus decks (measured 2026-12-28).** The pilot check's measurement with run 5's network as the
"tuned" one (run 4's on both seats, then run 5's piloting the deck against run 4's piloting the field, the same 200
units and field as on 2026-11-17; `decks/focus-2026-11-17/README.md`, "Did run 5 lift them?"): Ezreal 37.0% to 58.5%
(+21.5, standard error 3.4), Rengar 63.2% to 78.2% (+15.0, 3.3), Kha'Zix 65.2% to 76.5% (+11.2, 3.3), the Vex
control 83.0% to 85.8% (+2.8, 3.0). Above the control that is +18.7, +12.2 and +8.4, against +9.8, +2.2 and +4.7
from 30 updates of tuning on each deck. Dealing the worst-played decks more works, and costs the rest nothing. Whether
run 5 still underplays them, and which other decks it underplays, needs the pilot check with run 5 as the base. Turn order is nearly deterministic (its entropy 0.001); battlefield and sideboard still choose (0.33 and
1.72 nats).

### The fourth rented run: turn order, the builder's signal, the score penalty, a faster learner (started 2026-11-12, done)

Started 2026-11-12 about 11:05 UTC on vast.ai instance 60343824 (RTX 5090, machine 116630, $0.657/hr, about 37
CPUs of quota, 64 GB of RAM in its offer, 100 GB disk), `RUN=run4`, `HOURS=24`, results to `cloud-results-4`, from
the third run's final network (`init_from`, no warm start). The machine's clock runs about 18 minutes behind.
- **Config:** `cloud-run4.yaml` (its header lists the changes, from "What the third run showed" below) with
  `env.threads` 34 for this machine's threads, as `runs/cloud-job/run4-38cpu.yaml` on the machine; `nproc` 34.
- **The job:** `runs/cloud-job/run4-job.sh` runs the pipeline (no `STOP_COMMAND`), then `rift.deck_search` for
  Jayce, Volibear and Riven with run 4's `latest.pt` as the pilot (at most 2.5 hours each), pushes their small files
  to the `deck-search-4` branch with the job's deploy key, and stops the instance on exit whatever happened (a
  `trap`, unless `runs/cloud-job/no-stop` exists).
- **Update 0:** against `benchmark` exam 0.738, proper 0.916, held-out 0.953; the gate 0.543, 0.543, 0.527.
- **The learner, measured on the 5090:** 124 to 133 s an update (the third run 175 to 185), the actors waiting
  51 to 55 s for it (94): about 1.4 times, as estimated. Collecting about 72 to 84 s on 34 threads. 560 updates at
  this pace and the evaluations every 40 are about 21.5 hours, inside the 24.
- **Updates 1 to 4:** turn order chose first 0.93 to 0.99, its entropy 0.016 to 0.104, and its KL 0.27, 1.9, 47,
  81 (battlefield 1.6 to 77): the third run's match head is nearly sure, so the rare rows going the other way move by
  the cap's whole range, the largest log-ratio 10.4 (the cap's bound for two options is 10). Watch the share going
  first and the gate. `logit_beyond_margin` 0.212, 0.098, 0.082, 0.092 and the penalty a game row 32.1 to 2.5: the
  third run's steep scores pulled in. Every built game counted (69 counted, none lost, `builder.live_only`).

**A stall at update 29, found and fixed (2026-11-12).** The trainer wrote nothing for 60 minutes, its memory rising
from 10 GB to 67 GB, stood inside one `env.step`; the watchdog killed it and the job resumed (an hour lost).
`python -m rift.stall_hunt` (new: fast games on the Rust engine with Rust agents, the pool with half the seats random
legal decks, each step journaled, any step past 60 s replayed alone) caught one within minutes: two random legal
decks, turn 17, and the move list after an end of turn. Bellows Breath ("deal 1 to up to three units at the same
location", Repeat) in hand, paid with Seraphine's Legend whose cost exhausts three units, on a board of about 85
units: 202,681 candidates (1,534 target choices x 132 cost choices x with and without Repeat), each applied and
101,277 sent to payment planning, each plan keeping its states. The TypeScript move list hangs the same way; the
engine's actions are each a few milliseconds. Fix: `PLAY_VARIANT_CAP` (256) variants a play in both move lists
(`port/SIM.md`), the fewest targets first: the same position's next move list is 2,241 candidates and 1,088 moves in
11.7 s (TypeScript). One of the 120 `bots-cases` games changed and was re-recorded; Rust and TypeScript agree on it.

**Turn order: going second is learnt, and why is not settled (2026-11-12).** Run 4 went first in 0.93 to 0.99 of
its turn-order choices for 76 updates, then 0.42, then 0.37 to 0.44 from update 137 on, its entropy about 0.01.
Going first is better: at update 189, a copy that always goes first won 0.578 (+-0.062) of best-of-three matches
against the network's own choices (proper decks, 128 deals both ways). The environment is right (pick 0 put the
chooser first in 121, 126 and 45 games of games 1, 2 and 3, random agents).
- **A bias in the update, measured but not the cause.** Match rows' advantages were normalized together; in a
  local probe from update 189 (best-of-three only, 256 games, 8 updates) the raw means by kind were sideboard +0.022
  to +0.110, battlefield -0.028 to +0.076, turn order -0.059 to +0.099: the sideboard steps, about four rows in
  five, set the mean, often leaving every turn-order row below zero whichever way it went. `match.normalize: by_kind`
  (`ppo.normalized_advantages`, off by default) normalizes each kind apart. But the same probe with it moved the same
  way: going first 0.94, 0.89, 0.73, 0.52, 0.48, 0.52, 0.58 (together: 0.94, 0.85, 0.79, 0.42, 0.42, 0.51, 0.57).
- **What the rows show:** the network chooses by situation: it went first almost only as the side a game down with
  its match value at 0.01 to 0.1 (and those all lost), and second in the first game. A row's advantage there compares
  different situations, not the two choices in one, and a choice it makes 1% of the time is seldom tried again.
- **Next run:** turn order as a rule (go first), not learnt, until a measured way to learn it beats the rule; keep
  `by_kind` for the battlefield and sideboard rows. The log now has `order_first_share`, `order_adv_*`,
  `order_ret_*`, `order_value_*` and `match_adv_mean_<kind>` / `_std_<kind>` to watch it.

**Turn order came back by itself (checked 2026-11-13).** The share going first, in 40-update means: 0.93 (updates
0 to 39), 0.66, 0.54, 0.37 (160 to 199), 0.39, 0.84, then 0.99 to 1.00 from update 280 on. The gate rose with it
(proper 0.555 to 0.629 at updates 280 to 360), then 0.52 to 0.56. The rule for the next run matters less, but would
spare it the relearning. `logit_beyond_margin` crept from 0.046 to 0.094 over the run: at 1e-3 the penalty holds
it, but not down.

**Against `benchmark` at update 480:** exam 0.771, proper 0.934, held-out 0.971 (the third run's final 0.720, 0.917,
0.963). The deck builder's mean score stayed 0.04 to 0.09 all run, no trend.

**The instance stopped at update 491 and was resumed (2026-11-13).** It stopped about 11:00 UTC with nothing pushed
after 09:16 (the job's own stop pushes first), most likely the account's credit running out. Started again at
21:18 UTC, its onstart ran `pipeline.sh`, which counted 24 hours from 2026-11-12 and went straight to the final
evaluation; stopped by hand, `ppo.started` moved to leave 4.5 hours. Resuming then failed: `slot 1811 episode 101:
answer 78: 2 options, no option 2`. The trainer had loaded `librb_py.so` at 13:08 on 2026-11-12, before the move-list
bound was built into that file (23:40), so the whole run played without the bound, and its games in flight replay
differently with it. Resumed on the first library (`target/fast/deps`, kept as `target-run4/`) at update 486;
`runs/cloud-env.sh` points to the bound again for what follows. A library swapped under a running trainer applies
only at its next start, and a checkpoint's games in flight replay only on the library they were played with.

**After training** (`runs/cloud-job/run4b-job.sh`, its inputs `runs/cloud-job-run4b/meta/`): the final evaluation;
the metagame in best of three with run 4 piloting, 25 decks (each Legend with a list in the tournaments' field)
before the 2026-11-23 bans and after them (repaired, Phase C below), 32 seeds a pairing, with `nash`, `respond` and
`tournament` reports; deck searches after the bans for Jayce (repaired), Volibear, Master Yi (Wuju Bladesman,
repaired) and Fiora against the 25 post-ban decks weighted evenly, `--exclude 2026-11-23`; all of it pushed to
`deck-search-4`; then the instance stops, about 13:00 UTC 2026-11-14 at the latest.


### The third rented run: match head, deck builder in training (2026-11-10 to 2026-11-11, done)

**Result: a little stronger than the second run, so the new best network.** It reached update 388 of its 460 at
the 24-hour budget (about 213 s an update with the evaluations; 4.3 minutes an update near the end) and pushed its
final evaluation to `cloud-results-3` at 10:59 UTC on 2026-11-11, then stopped its own instance (`STOP_COMMAND`);
the results are on this PC in `runs/cloud3/final/`.

| Update 388, greedy, 200 deals a set | Proper | Exam | Held-out |
|---|---:|---:|---:|
| Against the second run's final network (update 304) | 0.540 (0.499, 0.581) | 0.507 (0.476, 0.539) | 0.570 (0.533, 0.607) |
| Against `benchmark` | 0.917 (0.891, 0.944) | 0.720 (0.686, 0.754) | 0.963 (0.944, 0.981) |
| The second run's final against `benchmark`, for comparison | 0.902 | 0.705 | 0.953 |

**Against two agent players** (four games on the proper decks, `runs/playtest/run3-yi.md` and
`run3-irelia-kennen.md`): 2-2. In all four it gave up battlefields it held, pulling its units home after scoring and
leaving the hold free (three of the four games); it spent its Legend and spells for nothing (an Assault on an exhausted
Kennen, Discipline on a dying Crab, a turn of Tideturner swaps); it played its champion with no runes up to guard it;
and it attacked into a trick it had seen in the agent's hand. Strong: reaction timing (Star-Crossed held until the
agent was spent, Defy saved for what mattered, an ambush with six runes kept up), chaining several attacks in one
turn, and finding the exact double conquest to win. Mostly looking one turn ahead, which search does.

About 0.54 against the second run over the 1,200 games, some +27 Elo (update 180 had 0.52). The match gate stayed
at 0.50 to 0.60 from update 20 to the end (0.453 to 0.539 at 380). Turn order ended nearly fixed, its entropy 0.04,
and its KL 146 at the last update (226 the mean of the last 10): the rare rows going second swing by their own
size, as in the cycle below. The deck builder scored 360 decks in 22 updates, means by block of 64 decks +0.015,
+0.015, -0.004, +0.061, +0.015, +0.006: no trend. Its best eight, five of them The Exile (Riven), at +0.30 to +0.39
(win rates 0.80 to 0.89 over 65 to 72 games), all of them within its first and last updates alike.


Started 2026-11-10 10:51 UTC on vast.ai instance 60056625 (RTX 5090, machine 51313 in Michigan, the second run's
machine, $0.684/hr, 64 CPUs, 100 GB disk), `RUN=cloud3`, `HOURS=24`, results to the `cloud-results-3` branch.
- **Config:** `cloud-next.yaml` from the second run's update 304 (`init_from`, no warm start): match decisions' own
  head and centred logit cap, best-of-three 0.5, `match.entropy` 0.02, the deck builder dealing a tenth of the games
  (`builder.init` the C7a warm start), the learning rate decaying to 3e-5 over the run's 460 updates.
- **Update 0:** held-out against `benchmark` 0.945 greedy, 0.938 sampled; the match gate 0.469 against random match
  decisions, as in the second run (the head starts untrained).
- **End:** the job stops its own instance after the final evaluation is pushed (`STOP_COMMAND`, the instance's own
  `CONTAINER_API_KEY` with `vastai stop instance`), so GPU billing ends even if no one is watching; the disk is
  billed until the instance is destroyed.
- **Update 180 against the second run's final network** (this PC, greedy, 200 deals a set, each played twice):
  proper 0.532 (0.487 to 0.578), exam 0.525 (0.492 to 0.558), held-out 0.507 (0.468 to 0.547); about 0.52 over
  the 1,200 games, a small edge at the limit of what that many games can show. Against `benchmark` flat since update
  0 (exam 0.72, proper 0.89, held-out 0.95); the match gate about 0.55 (0.46 at update 0); the deck builder's 164
  scored decks still average the field's result.
- **A first machine was dropped:** an India host (96 CPUs) whose internet took over 20 minutes on `apt-get update`
  and never opened SSH; destroyed after 25 minutes, about $0.35.

**What the third run showed, measured at update 200 to 218, and what the fourth changes** (`cloud-run4.yaml`):
- **Turn order cycles.** The share of turn-order decisions going first, by 10 updates: 0.61, 0.88, 0.93, 0.92,
  0.86, **0.37, 0.40**, 0.86, 0.94, 0.95, 0.94, 0.89, **0.42, 0.40**, 0.86, 0.97, 0.97, 0.90, **0.52**, 0.67, 0.93,
  0.97: about every 65 updates, its entropy 0.10 at the tops and 0.55 at the bottoms (0.69 is a coin). Going
  first wins (0.53 in training; 0.60 in update 180's head-to-head against the second run), and in the dips the
  first player's rate rose to 0.56, the chooser handing the edge away. The network itself moves, not just its
  sampling: greedy best-of-three on the proper decks went first in 1.00 of its choices at updates 100 and 150, 0.79
  at 180 and 0.90 at 200 (sampled 0.92, 0.99, 0.64, 0.83; 32 deals each). The match rows' entropy bonus (0.02) is not scaled by
  `match.policy_weight` (0.25) as their policy loss is, so against the signal it weighs 8 times what `ppo.entropy`
  does on game rows; near 0.97 it outpulls a 2-option decision's small edge, and the lag of match rows (trained
  when their match ends) with Adam's momentum makes the pull and the signal take turns. Fourth run: turn order's
  policy loss at full weight (`match.policy_weight_by_kind.order: 1.0`), the match entropy decaying to 0.005.
- **Greedy sideboarding swings too:** 0.00 swaps a plan at updates 100 and 150, 0.45 at 200 (sampled 0.15, 0.28,
  0.54). Not changed yet.
- **Game moves' scores are steep.** Update 180 in 128 self-play games on the pool (13,795 decisions with two or
  more moves): a decision's farthest move from its mean, percentiles 50/90/99/99.9, 6.0, 16.7, 68.5, 180.1 logits,
  260 at most. A small change of weights moves such a score by tens of logits, the `approx_kl` spikes (56 of 200
  updates above 1, up to 810: a single row at the log-ratio cap of 20 reads about 7,000 in its minibatch). A centred
  tanh cap was measured and rejected: at 10 it changes the policy by 0.039 nats a decision, mostly by squeezing
  the gap between the best two moves when many bad ones pull the mean down, and it would flatten the gradient of
  any move past it. Instead `ppo.logit_spread`: a penalty on scores more than `ppo.logit_margin` (15) from the
  mean, which leaves play alone (a move 15 logits down is never played) and every gradient intact.
- **The deck builder did not learn** in 164 decks and 10 updates: the score's mean stayed at the field's (-0.02
  to +0.03 a block of 32 decks) and its value head's explained variance swung from -1.06 to 0.70. A deck's
  Legend, dealt evenly and not chosen, set most of a score (Battle Mistress -0.49 over 8 decks, The Exile +0.35
  over 2), and only a third of a built deck's games counted (`league.live_share`). Fourth run:
  `builder.baseline: legend` (a deck learnt from against the mean score of its Legend's earlier decks; the score
  itself still against the whole field), `builder.live_only` (a slot dealt a built deck has the live network on
  both sides, `VecEnv.built_seats`), and a batch of 32.
- **Evaluations took 16% of the run**: each about 573 s more than an update (eleven in the first 11 hours, 1.75
  hours). Fourth run: every 40 updates, greedy against benchmark alone, the gate at 128 deals.
- **The learner sets the pace**: an update's actors played for about 90 s and waited 94 s for the learner's 183 s.

**The learner, faster (2026-11-11).** Profiled on this PC (RTX 3050 Ti, 4 GB, other work on the GPU, so chunks of
128) on a 20,078-decision window from update 180: a minibatch of 800 rows took 424 ms forward and 980 ms backward,
the body transformer half the forward and the card encoder more than a third (every chunk encoded nearly all 1,106
cards again with the same weights). Three changes, none changing what is computed:
- **The body reads each decision's own tokens end to end** (`RiftNet._packed_board`, a GPU only): table by table,
  about 40% of a chunk's tokens were padding at the rented run's chunk sizes. Nothing reads a token's place and
  padding is masked either way: outputs the same to about 1e-6 (fp32), gradients to 3.5e-5. The CPU keeps the old
  layout, so a deterministic CPU run repeats bit for bit (`test_builder_train`'s reference digests).
- **The cards are encoded once a minibatch** (`CardEncoder.hold` / `release`, a GPU only, the hidden names fixed for
  the window as in training): the chunks' gradients on the held vectors go back through the encoder once, the same
  gradient to 3.9e-7.
- **Only rows in use go to the GPU** (`CompactObs.take_rows`, `ppo.send`), padded there: a third of the CPU's packing
  time, half the bytes; the tensors identical. Also in `refresh_match_rows` and the proximal pass.

Forward 424 to 223 ms, backward 980 to 560 ms; a 4,000-row update 8.4 to 9.0 s before, 5.5 to 6.1 s after (old and
new alternated). On the 5090, an estimate, not a measurement: 1.35 to 1.45 times, the learner's 183 s to about 125
to 135 s. Its tests, the update against the reference on the CPU exactly and in float16 on the GPU, and the overlap
and match tests pass. `chunk: 1792, train_tokens: 320000` may now fit (packing frees 16 to 28% a chunk): not set,
until the 5090's peak memory is seen.

**A GPU crash, not reproduced (2026-11-11).** One of two `rift.meta matrix` workers sharing this PC's 4 GB GPU stopped
with "CUDA error: an illegal memory access" inside `RiftNet.score_actions`, after about 200 games with the packed
board. Not seen again: 300,067 decisions of self-play on the pool with half the seats random legal decks, every batch
through the packed and the unpacked board (`CUDA_LAUNCH_BLOCKING=1`), no error, the scores at most 0.625 logits
apart (float16 on scores in the hundreds) and the favourite move different in 0.10% of decisions, near ties; and the
matrix's other 3,212 games on one worker, synchronous, no error. A rented run's crash resumes from its checkpoint
(`CRASH_LIMIT`), so one would cost minutes; watch the fourth run's log for it.

**The fourth run's config, smoke-run on this PC** (`cloud-run4.yaml` at 128 games, 6 updates, a resume at 4, from
update 180): built decks dealt and scored, the builder learning at update 5 against its Legends' means, no built
game uncounted, the gate and the evaluations run. `ppo.logit_spread` 1e-3: the share of game rows with a move past
15 logits fell from 13.4% to 4.6% by update 4 and held (2.6% at 6), the penalty a game row from 18.8 to 3.6. Against
update 180 on the proper decks (200 deals, greedy) the smoke's update 6 won 0.460 (0.421, 0.499), and the same smoke
without the penalty 0.472 (0.434, 0.511): six updates on 128 games cost a little either way, and the penalty's part
is within the noise.

### The second rented run: from the first run's network, random decks, overlap (2026-11-09 to 2026-11-10, done)

A Michigan RTX 5090 ($0.628 an hour, 64 threads), `configs/cloud-continue.yaml`: `init_from` the first run's update
344, the 105-list pool, `deck_sampling.random` 0.25, lr 1e-4. 304 updates in 24 hours. Overlap with proximal
clipping from update 3 (updates 212-237 s to about 180 s); exploiter rounds off from update 60 after the first found
nothing (50.4% after 50 updates); the stall watchdog deployed at update 151 after a 3 h 14 min hang. The network is
`network.pt` on the `cloud-results-2` branch, copied to `runs/cloud2/network.pt`.

| Final evaluation, 200 pairs, greedy | proper | exam | heldout |
|---|---:|---:|---:|
| Against `benchmark` | 90.2% (87.4 to 93.1) | 70.5% (66.9 to 74.1) | 95.3% (93.2 to 97.3) |
| Against the first run's network (update 344) | 51.5% (47.5 to 55.5) | **58.0% (54.4 to 61.6)** | 53.0% (49.3 to 56.7) |

Exam against `benchmark` rose from 65.0% to 70.3% by update 120 and held near 70 to 71% after: the gain is in play
across Legends, the point of the random decks. The learning rate never decayed (its schedule spans `run.updates`
5,000, a day is about 450), which the next run should fix. In LLM games, update 130 went 1 to 2: tactics sharper,
the same strategic leaks (tapping out, leaving held battlefields for triggers, split attacks).

**What to bring, a first answer** (`runs/metagame/next-event/`, on the machine after training): 22 Legends' best
tournament lists, every pairing on 16 seeds both seats (7,392 games, 0 errors), this network piloting both sides.

| Deck | Against the field (observed shares) | Equilibrium weight | Top 8 of 512 (base 1.6%) |
|---|---:|---:|---:|
| Jayce, Defender of Tomorrow | 66.8% (60.0 to 73.5) | 0.60 | 11.5% (1.6 to 28.8) |
| Riven, The Exile | 62.1% (59.4 to 64.8) | 0.10 | 2.5% (0.8 to 4.6) |
| Master Yi, Wuju Bladesman | 57.6% | 0 | 1.9% |
| Volibear, Relentless Storm | 57.6% | 0 | 1.0% |
| Viktor, Herald of the Arcane | 44.5% each equally | 0.30 | 0.1% |

Jayce's ramp list leads now that Elder Dragon can be cast (the 4-Power fix); two Jayce lists made the Orlando top 8.
Caveats: one pilot, which plays some decks better than others (it rates Riven over Kai'Sa 72%, while Kai'Sa beat
Riven both times in the LLM exhibition); 32 games a pairing; best of three estimated from single games.

### Match decisions: the drag on their scores, a cap and a head of their own (built 2026-11-09, not yet run)

**Why:** in the second rented run the match decisions did not learn (the gate 0.50 to 0.59) while their largest
log-ratio was 200 to 380 every update (the section below). The question was whether game-move training, through the
shared trunk, moves their scores.

**The probe** (on this PC): a `test_match.match_config` trainer from that run's network (`runs/cloud2/network.pt`,
default preset, after-state), 16 games, every episode a best-of-three, decks irelia, yi, kennen and vex, 48 steps a
window, 3 epochs of 4 minibatches, lr 1e-4 with a fresh Adam and no warm-up, entropy 0.01 on every row, on the RTX 3050
Ti with float16. 16 windows; matches end from about the sixth, so 8 to 11 windows have match rows to train on, 108 to
211 rows in all. Each window: each match row's log-probability as recorded (after `refresh_match_rows`) against the
training pass before any step, then `ppo.update`, then the same rows again. The probe is harsh on the game rows too
(their KL 0.13 to 0.96 an update, the cloud runs' 0.01 to 0.04) because of the fresh Adam without warm-up; it is the
same in every row of the table.

**Found:**
- **Step 0 agrees** (within 0.0005 in float32 on the CPU; within 0.35 in float16, where scores near 200 are kept to
  0.125): no recording bug.
- **The trunk moves the scores, not the head.** In one update a match decision's scores (each option's change less
  the decision's mean change) move by 30 to 380 logits. Split in the five runs on the shared head: its own new
  weights, given the inputs of before, move them by 0.003 to 1.4; its inputs changing under it, by 1.3 to 217, as
  much as both together. The pooled board changes by 17 to 47% of its size in an update, the action tokens by 7 to
  50%. The trained head is steep there: a battlefield decision's options all score far past any cap tried, on the
  same side (the largest scores 130 to 350), and its turn-order decisions are certain (entropy 1e-13 or less).
- **Normalising the inputs does not help.** Layer norm without affine on each part the head reads (action token,
  pooled board, after-state vector), match rows alone: the drag stays 14 to 168. The inputs turn; their size is not it.
- **A cap bounds the ratio but freezes the decisions.** `cap * tanh(score / cap)` took the largest log-ratio from 344
  to under 2 x cap plus the log of the options, as it must. But with every option far past the cap the capped scores
  come out equal: every battlefield decision exactly uniform (0.896 nats, the mean of ln 2 and ln 3 as each match has one
  decision of each size), most turn orders too, with no gradient at all; many updates moved them by 0.0. Centred on
  the decision's mean, the scores keep their order, but tens of logits apart they sit at the cap, turn order certain
  (entropy 0.0005), and the drag throws them from one end of it to the other: the log-ratio was 8.4 to 10.0, near
  the bound of 2 x cap, in 5 of 8 windows.
- **A head of their own takes the drag away.** The same shape as the shared head on the same inputs, trained by the
  match rows alone and starting fresh: the drag fell to 0.13 to 0.83 a window, and most of that is the head's own
  learning (its new weights on the inputs of before), the inputs' share 0.03 to 0.34. The scores stay within a few
  logits, the ratio inside PPO's clip, and the entropy has its range: in one run turn order's fell from 0.67 to 0.27
  over 11 windows, in the other it stayed near 0.67 while sideboarding's moved between 1.1 and 1.7.

| Setup | Match log-ratio after update, median / max | Match KL, median / max | Game KL, median | Entropy: battlefield / turn order / sideboard | Drag on the scores |
|---|---|---|---|---|---|
| Off, as before | 26 / 344 | 7.7e4 / 1.9e8 | 0.25 | 0 to 0.12 / 0 / 0 to 1.6 | 30 to 380 |
| Cap 3, uncentred | 0.69 / 4.3 | 0.002 / 1.9 | 0.26 | 0.896 always / 0.02 to 0.69 / 1.3 to 2.4 | 12 to 126 |
| Cap 5, uncentred | 0.0001 / 0.69 | 2e-10 / 0.011 | 0.23 | 0.896 always / 0.42 to 0.69 / 2.2 to 2.4 | 3 to 141 |
| Cap 8, uncentred | 0.45 / 15.3 | 0.004 / 3.3e5 | 0.30 | 0.896 always / 0.07 to 0.69 / 1.5 to 2.5 | 18 to 182 |
| Layer norm + cap 5, uncentred | 0.69 / 8.6 | 0.03 / 290 | 0.25 | 0.896 but once / 0.0005 to 0.35 / 0 to 2.3 | 14 to 168 |
| Cap 5, centred | 8.8 / 10.0 | 27 / 904 | 0.28 | 0.02 to 0.38 / 0.0005 to 0.04 / 0.4 to 1.6 | 52 to 400 |
| Own head + cap 5, uncentred | 0.33 / 0.77 | 0.007 / 0.048 | 0.24 | 0.86 to 0.895 / 0.67 falling to 0.27 / 1.4 to 2.4 | 0.24 to 0.74 |
| **Own head + cap 5, centred** (`cloud-next.yaml`) | 0.31 / 0.45 | 0.004 / 0.013 | 0.34 | 0.85 to 0.895 / 0.65 to 0.69 / 1.1 to 1.7 | 0.13 to 0.83 |
| Off, with `cloud-next.yaml`'s `match` settings | 11 / 369 | 3.7 / 1.9e8 | 0.27 | 0.03 to 0.42 / 0 / 0 to 2.2 | 3.6 to 365 |
| **Own head + cap 5, centred, with them** | 0.16 / 0.40 | 0.0015 / 0.0023 | 0.22 | 0.89 to 0.896 / 0.69 falling to 0.43 / 1.3 to 1.9 | 0.08 to 0.41 |

The last two rows use the next run's own match settings (`match.policy_weight` 0.25, `match.entropy` 0.02 on the match
rows alone). Off, the bonus does not move a decision already certain: turn order stayed at entropy 0 in every window.

**The game rows' KL** moves with the games each run happens to play, so it was also compared from one state: a
window with 40 match rows, the same update repeated under each setting. Off 0.26, 0.29, 0.37; cap 5 0.25, 0.43; own
head 0.30, 0.43; own head and cap 5 0.29, 0.32, 0.54. The float16 update on the GPU does not repeat, and repeats of one
setting spread as wide as the settings do: no change from the setting shows. From that state the match rows read: off,
log-ratio 295 to 307 and KL 1.2e8; cap 5, 5.8 to 8.1 and 0.2; own head, with the cap or without, 0.82 to 0.88 and 0.03
to 0.04, with entropy 0.89 (battlefield), 0.61 (turn order) and 1.96 (sideboard) where off had 0.09 to 0.15, 0 and 1.3
to 1.5.

**Built** (`python/rift/README.md`, "Match decisions"; `port/OBS.md`, "How the network scores a match decision's
options"):
- **`net.overrides.match_logit_cap`:** `cap * tanh((score - mean) / cap)` on the match rows' scores, `mean` over the
  decision's legal options, after `side_done_bias`. No weights. No update can move a match row's log-probability by
  more than `net.match_log_ratio_bound(cap, options)`: 2 x cap with two options, under 2 x cap + log(options - 1).
- **`net.overrides.match_head`:** a policy head of the match rows' own (`match_policy`), the shared head's shape on
  the same inputs, which game rows never train. 0.2M weights in the default preset. It starts fresh, so the match
  decisions start at random; a checkpoint without it loads with the head fresh (`checkpoint.NEVER_RAN`), so
  `init_from` the second run's network works, and loading one with it into a network without it says so on stderr.
- Match rows are told apart by the action's verb (`net.MATCH_VERBS`), which no game decision uses.
- **`configs/cloud-next.yaml`:** `match_head: true`, `match_logit_cap: 5.0`.

**Today's behaviour is kept:** both default off, and off the network scores every row as the `score_actions` of
before, to the bit, and a small run trains to the same weights (`rift.test_match_learning.LogitCap`).

**Checked** (`rift.test_match_learning`): the bound's arithmetic, reached at the extremes and never passed, on scores
of the trained network's size; centring ignoring a shared score; on a tiny network made trained-like (its policy's last
layer 300 times larger) and trained at lr 3e-3, an update moves match rows far past the bound without the cap and
never past it with it, within the update and after it, row by row; game rows untouched by the cap and by the head to
the bit; game rows never training the head; checkpoints either way, and `init_from` an older one. The Python suite
passes on the CPU.

**Not measured:** whether the match decisions now learn in a real run (the gate, `eval.match_deals`, is the measure),
and what the head costs in time (it scores every action row, about 2% of the network's weights).

### The cloud job after the second rented run: crash rule, GPU wait, stall watchdog, exploiters' settings (2026-11-09)

The second rented run (RTX 5090, from the first run's network, `cloud-continue.yaml`) had two crashes in 9 hours, and
the job allowed three over all of PPO. `port/CLOUD.md`, "After a crash", has the details; the job's functions moved
to `python/rift/cloud/lib.sh`.

- **Crash rule:** the job stops at `CRASH_LIMIT` (3) crashes in a row with no new update between them; a crash after
  training has passed its newest update starts the count again. Updates replayed from a checkpoint do not count.
- **CUDA at start-up** ("CUDA driver initialization failed" as main started after an exploiter): a GPU probe before
  every trainer start, up to `GPU_TRIES` (5) with back-off, and 2 minutes instead of 30 seconds after such a crash.
- **The OOM kill was a stall.** The trainer logged update 32 at 9.3 GB, then nothing for 3 hours 14 minutes until the
  kernel killed it at the container's 171 GB; resumed, it passed update 33 as usual. Something within one update
  never finished while memory grew; the logs do not say what. Now a trainer silent for `STALL_MINUTES` (60) is
  killed and resumed, after its memory and every thread's stack (SIGUSR1, `faulthandler` in `rift.train`) go to the
  job's log; `runs/cloud-job/memory.tsv` samples memory each minute, and update rows gain `ram_peak_mb`,
  `cgroup_mb` and `cgroup_peak_mb`. Found on the way: `ram_free_mb` and `run.ram_stop_mb` read the host's memory in
  a container (about 400 GB free under a 171 GB limit), and the console's `ram` read 0 MB on Linux (fixed).
- **Exploiters' own settings:** `EXPLOITER_SETS`, `--set key=value`s for exploiter runs only. The first round, with
  main's settings, ended at 50.4% against frozen main after 50 updates and 149,209 games, found nothing and cost 1.8
  hours. Main's schedules also compress into the exploiter's 50 updates. Suggested, untried:
  `ppo.lr=3.0e-4 ppo.lr_final=1.5e-4 ppo.entropy=0.03 ppo.entropy_final=0.01`. `--set` now reads `3e-4` as a number
  (PyYAML read it as a string, which would have failed the trainer).

**Checked:** `rift.test_cloud` runs `pipeline.sh` whole with stubs for the trainer, the GPU probe, flock and a
cgroup: crashes after progress forgiven, replayed updates not, CUDA retried after the probe, a GPU that never
returns still stopping the job, a stall killed after its stack dump and resumed, an OOM kill named, the restart
file, `EXPLOITER_SETS` reaching only the exploiter. `rift.test_exploit` and `rift.test_ppo` pass with the DLL. Not
yet run on a rented machine.

### The match decisions' own KL and entropy (built 2026-11-09, not yet run)

**Why:** in the second rented run (`cloud-continue.yaml`) the in-game play kept improving (exam against `benchmark`
65.0% to 70.3% over 120 updates) while the match decisions did not learn: the gate evaluations (`eval.match_deals`, the
network's own battlefields, order and sideboarding against random ones) read 0.50 to 0.59, noise. About 100 to 150 match
rows an update against 500,000 game rows, `match_log_ratio_max` 200 to 380 every update, and `approx_kl` swinging from
-1.2 to +2.1 because those few rows set a mean over all rows, while `behaviour_kl`, which the game rows make, stayed
within about 0.1 of 0.

**Built** (`python/rift/README.md`, "Match decisions" and "Reading the log"):
- **The KL split:** `approx_kl` is now the game rows' alone and `match_approx_kl` the match rows', both k3, (r - 1) -
  log r, which cannot go negative (`ppo.kl_rows`), plus `match_entropy` and both per kind. The console line shows them,
  and the cloud summary has a "Match decisions" section with them and the gate. `ppo.target_kl` reads the game rows'.
- **`match.entropy`** (and `match.entropy_final`): an entropy bonus on the match rows alone. Once set, `ppo.entropy` is
  the game rows' alone.
- **`match.policy_weight_by_kind`:** `battlefield`, `order`, `sideboard`, each null (`match.policy_weight`) by default.
- **`configs/cloud-next.yaml`:** `cloud-continue.yaml` from the second run's final network, with `env.bo3_share` 0.5 and
  `match.entropy` 0.02.

**Today's behaviour is kept:** `match.entropy` defaults to null, not 0, because 0 would take away the `ppo.entropy` the
match rows get today; with the defaults a small run trains bit for bit as with the update of before (`reference_update`),
plain and overlapped with proximal clipping, and a checkpoint from before resumes as the run that did not stop.

**Checked** (`rift.test_match_learning`): the split on a constructed batch with one match row moved by e^300 either way,
and in a real update with one match row's old log-probability moved by 300 (the game rows' KL unchanged to the bit); the
match entropy changing the gradient on the match rows' logits and nothing else, and `ppo.entropy` the game rows' alone;
per-kind weights equal to the default changing nothing; the settings refused when wrong; resuming with the new settings
bit for bit; the summary's section (`rift.test_cloud`). The Python suite, 174 tests, passes on the CPU.

**Not measured:** whether the bonus and twice the best-of-threes make the gate rise, what 0.5 costs in time and memory
on the 5090 (bo3 episodes hold their match rows longer), and whether 0.02 is the right size. The cause of the extreme
log-ratios is still open: the bonus keeps probabilities from reaching 0 and 1, it does not pull back one already there.
### Four bugs found in play against the network (rules fix, 2026-11-08)

Found by LLM players in eleven games against the first rented run's network (the proper decks, and the
Orlando Showdown top 8 played twice, each deck once by each side), and by `rb-sim`'s `obs_hidden` after the
pool changed. Each is fixed in both engines with a test that failed before:

- **Deflect taxed a trigger that chooses nothing** (R809.1.c: "each time they choose [me]"). Vex, Apathetic's
  "[Stun] it" names the unit the condition saw played; `payTriggerDeflect` charged its controller a rune
  anyway. A trigger whose object its condition named (`targetsSubject`, `targetsSource`) now owes nothing,
  as `choosesFriendly` already read it. No such trigger in the pool chooses further targets.
- **No card costing 4 Power or more was ever offered** (`sim/moves.ts` `payFor`, `rb-sim` `pay_for`): the
  payment search tried at most 3 recycled runes, so Elder Dragon, Time Warp and Commander Ledros were dead
  in hand, to the bots, the network and the text client alike. It now searches as deep as the dearest Power
  cost among the plays it prices, never less than 3, so nothing else changes. Elder Dragon is in 7 pool lists;
  the near-zero Jayce and Aurora results of C5 were partly this.
- **Void Assault could not move both units to one battlefield** (its reminder text: "If they both move to a
  battlefield you don't control, you're the attacker"). Its second destination is its own instruction's
  choice, `again: true`. Its card-table row changed with it (below).
- **The List's "name a tag" showed the opponent's hidden tags.** It offered the tags of every card in the
  game, the opponent's deck and hand included, so the options themselves told what they held (`obs_hidden`'s
  twin runs: one unseen card swapped, the list changed). R763 allows any tag on a card or token in
  Riftbound: `engine/src/tags.ts` (`rb-engine/src/tags.rs`) holds the 137, kept equal to `port/cards.json` by
  a test on each side, and the chooser's own cards' tags come first, so the network's 96 actions keep them.
  This one was older than the pool change; the new pool's pairs exposed it.

Not bugs, checked: Riven, Broken Blade offering "spend my buff" with no buff follows the Radiance FAQ
(2026-10-26, item 8); the survey's line said otherwise and is corrected. Void Assault offering my base for
an enemy unit is R447.2.c's recall.

**Checked:** the engine's 4,412 tests; golden export and verify, 4,102 scenarios clean; Rust's harness on
those (4,102 of 4,102), states (3,222 of 3,222) and `port/traces` re-recorded (30 of 30); every `rb-sim` test
file with `RB_SIM_ALL=1`, with `fresh-games`, `bo3-matches`, `bots-cases` and `bots-games` re-recorded from
the fixed TypeScript (8 of 55 matches and some games changed); `rb-engine`'s oracle fixtures for ops 4 and the
pool's effects regenerated. `obs_hidden` passes again.

**The card table changed** (Void Assault's row), so the observation fingerprint is now `04caff1d168aeb8e`
(was `2fa08b10137d18b9`). `checkpoint.check_identity` now loads a network when the same cards are there and only
some cards' rows changed, saying so, since the table is what the network reads; anything else is refused.

### Exploiters in the league (built 2026-11-08; one round on 2026-11-09 found nothing, see above)

**Why:** the network trained on the 5090 is sharp tactically but has habits nothing in training punishes: it
spends every rune with no answer held back, pulls units off a battlefield it holds to fire "when I move" or "when
I become exhausted" triggers, misses that the opponent can take both battlefields next turn, and splits a winning
attack into waves. Self-play and its own snapshots share those blind spots. AlphaStar's answer is the main
exploiter: a network trained only to beat the frozen main one, whose snapshots then join the main league.

**Built** (`python/rift/README.md`, "Exploiters"; `port/CLOUD.md`, "Exploiters"):
- **An exploiter's run:** `league.target` is a frozen opponent for `league.target_share` of the games (all, by
  default), started from the same network with `init_from`, logging `target_win_rate` each update, and stopped by
  `run.stop_win_rate` after `run.stop_min_updates`, or at `run.updates`.
- **The main run:** `league.exploiter_dir` and `league.exploiter_share` (0 by default). Each file there joins the
  league as an `exploiter`, picked up between updates, drawn by PFSP, and kept across a resume; up to
  `league.active_exploiters` (1) of the `active_snapshots` networks a step runs are exploiters, so a step runs no
  more networks than before.
- **`rift.train --until N`** stops at an update without changing the schedules, and **`--set key=value`** sets any
  setting from the command line. **`rift.exploit`** copies a checkpoint's network alone and reads how a run ended.
- **The cloud job's league loop** (`pipeline.sh`, `EXPLOITER_EVERY`): main N updates, an exploiter against it up to
  M updates or the bar, its network into main's league, until the time is up; the summary gains a table of them.
  Unset, the job is as it was.
- **Today's behaviour is kept:** with no target and `exploiter_share` 0 the league draws and rotates exactly as
  before (held to a copy of the old code, `rift.test_exploit.Draws`), and a checkpoint from before resumes.

**Checked** (`rift.test_exploit`, `rift.test_cloud`): the draw shares with exploiters and with a target; rotation
keeping the count of networks and choosing exploiters by PFSP; a file joining at the next rotate, one from other
cards refused, a half-written one tried again; resuming with exploiters bit for bit, plain and overlapped; an old
checkpoint resuming; target mode with the target frozen; the stop rule, and a stopped run resumed stopping again;
`--until`; a whole round on the CPU, main to an update, an exploiter against it, and main resumed with it in its
league; the summary's table. `pipeline.sh` passes `bash -n` and has not run.

**Not measured:**
- Whether an exploiter reaches the bar at all, and how fast: from the same weights against a frozen copy, the
  first updates are a mirror at 50%.
- Whether its wins come from the blind spots above, or from something narrower; nothing here names what it found.
  Reading its games against main in the viewer (`net:` bot specs) is the way to tell.
- Whether main's rate against each exploiter rises once it is in the league, and whether that costs it anything
  against `benchmark` or on held-out decks. The summary's table and the final evaluation are where to read both.
- The bar (0.65), the share (0.15) and the round lengths are guesses. Exploiters play every game against the
  frozen target, a step's second network, so an exploiter's update should cost about what main's does.
### The first rented run: an RTX 5090 on vast.ai (2026-11-07 to 2026-11-08, done)

**Result:** PPO stopped by its time budget at update 344 (637 minutes of PPO, 24.1 hours in all). The network is
`network.pt` on the `cloud-results` branch, copied to `runs/cloud-results/` (the viewer offers it as
`cloud-results/network.pt`). Final evaluation, 200 pairs in both seats, greedy:

| Against | proper | exam | heldout |
|---|---:|---:|---:|
| `benchmark` (v9) | 87.5% (84.3 to 90.7) | 65.5% (61.6 to 69.4) | 96.5% (94.6 to 98.4) |
| the PC's best (`runs/home/best.pt`) | 84.0% (80.5 to 87.5) | 56.0% (52.5 to 59.5) | 88.5% (85.3 to 91.7) |

It beats both on every deck set. In the run's own checks, proper kept rising (90.8% at update 340) while exam peaked
at 66.0% at update 140 and settled near 62%: the gain since then is mostly in the pool's own matchups. The next run
mixes in random legal decks (`env.deck_sampling.random`) and the refreshed tournament pool for that.

Instance 59537518 (Vietnam, RTX 5090 32 GB, 64 threads of an EPYC 7742, 64 GB RAM), $0.737 an hour, the hands-off
job of `port/CLOUD.md` with `HOURS=24`, results force-pushed to the `cloud-results` branch.

- **Setup** passed first time: Torch 2.11 for CUDA 12.8 on sm_120, the Rust build, 66 Python tests, in 6 minutes.
- **Warm start** (`bc-cloud.yaml`, threads raised to 60 on the machine): 40,000 `policy@` games at 55 games/s, 10,000
  noisy, all 4,000 Gumbel games in 62 minutes, 10,000 for the refit, 0 engine errors. 54.7M decisions trained in 240
  minutes, 14 GB of GPU; policy top-1 89.2% on real choices (the PC's run: 86.9%), refit held-out log loss 0.494.
  Against `benchmark`, 512 pairs in both seats, greedy: **proper 51.4% (48.9 to 53.9), exam 51.4% (49.4 to 53.4)**.
- **PPO** (`cloud.yaml`, threads 60): about 4 minutes an update, about 3,000 games and 524,000 decisions an update,
  so about 1.1M games a day.
- **Stopped and resumed at update 13.** As the learning rate warmed up to 3e-4, KL went 0.046, 0.055, 0.107, 0.390
  over updates 9 to 12, and the match decisions' largest log-ratio in an update 34, 40, 88, 145; the in-game rows'
  gradient norm stayed about 0.45. Training was stopped with SIGTERM (it checkpoints), the job restarted with lr 1.5e-4
  (final 5e-5) and `match.policy_weight` 0.25, and resumed from update 13. Over updates 14 to 19 KL fell to 0.006 to
  0.037, the match rows' clip fraction from 0.26 to 0.12, and the training games' rate against `benchmark` rose from
  0.55 to 0.60. `cloud.yaml` in the repository now carries the same settings.
- **Not the cause:** a match decision's log-probability does not depend on the rows that share its batch (the same
  rows alone, mixed with 64 game rows, and one at a time agree to 0.0004). The swings happen within an update's 24
  optimizer steps: those rows' scores are very sensitive to the weights. Still open; the dual clip holds them.
- **The run's own checks against `benchmark`** (256 pairs, greedy): proper 59.0% at update 20, 70.7% at 40, 77.1% at
  60, 80.5% at 80, 86.3% at 140, 87.1% at 180; exam 56.6%, 60.2%, 63.3%, 65.4%, 66.0%, then 61.7% at 160 and 62.5% at
  180. The network the user beat 8 to 3 (the PC's u300) scored 67.2% and 59.8% on 200 pairs.
- **Speed.** Measured on the machine at update 80: the GPU about 33% busy while playing and 67% while training, the
  trainer on one core most of the time. Deployed at update 192 (stopped with SIGTERM, code copied, `rb-py` rebuilt,
  resumed): the update without host syncs (`ppo.update`, `net.py`), `labels()` on the env's threads, and bigger
  training chunks. Updates 189 to 192 against 193 to 196: training 163 s to 140 s, labels 4.7 s to 1.5 s, playing
  about 60 s either way, so an update about 223 s to 198 s, 11% faster; the GPU about 100% busy while training.
  `chunk` 2,048 and `train_tokens` 360,000 ran out of memory at once (27 GB allocated of 31.4); 1,536 and 280,000,
  with `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`, peak at 20 to 21 GB.
- **Overlap** (`ppo.overlap`, merged, off): on this PC 13% faster, both halves sharing few cores; with the clip
  measured against the actor it learned worse, with `ppo.overlap_clip: proximal` (decoupled PPO) as well as overlap
  off. Not switched on here: the 5090 is now busy while training, so playing at the same time would mostly compete
  for it (estimated 10 to 15% more), and it changes the update mid-run.

### PPO with the fix beats benchmark-v9 on every deck set (2026-11-07)

**The run:** `match-local.yaml` again, from the same warm start, with dual-clip PPO and the loss-scale floor (below),
300 updates in about 5 hours, `runs/ppo/b8-2026-11-07/u300.pt` (git-ignored). Single games, greedy, 200 deals each
played in both seats, interval over pairs, every game with a winner and no errors:

| Against | Decks | Update 300's score | 95% interval | Won both / split / lost both | As seat 1 / seat 2 |
|---|---|---:|---:|---:|---:|
| `benchmark` | proper | **67.2%** | 63.1 to 71.4 | 82 / 105 / 13 | 75.5% / 59.0% |
| `benchmark` | exam | **59.8%** | 56.1 to 63.4 | 51 / 137 / 12 | 62.0% / 57.5% |
| `benchmark` | held-out | **74.3%** | 70.0 to 78.5 | 110 / 77 / 13 | 78.0% / 70.5% |
| its warm start | proper | 68.8% | 64.6 to 72.9 | 88 / 99 / 13 | 76.5% / 61.0% |
| its warm start | exam | 58.0% | 54.6 to 61.4 | 43 / 146 / 11 | 58.5% / 57.5% |
| its warm start | held-out | 76.5% | 72.6 to 80.4 | 113 / 80 / 7 | 87.0% / 66.0% |

**B5's gate (the network alone beats benchmark-v9's networks) is passed on all three deck sets**, every interval clear
of 50%, and PPO is what did it: the warm start was level with the benchmark (50.2%, 49.0%, 50.7%). This is the first
network here to beat the benchmark on decks it was not scored on during training. Read with the caveats that still
hold: greedy single games only; the benchmark reads its own top card (After-state inputs) and was fitted to the rules
before the audit and the chain change; match decisions, search, and human opponents are not measured here.

**Training health:** no skipped steps, no non-finite chunk, the loss scale never floored (65,536, then 131,072 from
about update 200). The hidden-card loss fell from 7.0 to 3.7 and the deck-guess loss from 1.6 to 0.15, where the frozen
run's rose to 19 and 9. A match decision's log-ratio still reached 16.4 in one update and passed 5 in 30 of the 300;
the dual clip held every one, and why they move that far is still open. The run's own 40-deal checks against the
benchmark read 60 to 69% on proper from update 50 on, and 46 to 60% on exam.

### PPO from the new warm start froze at update 50 (2026-11-07)

**The run:** `match-local.yaml` (B8: battlefields, turn order, a quarter of the episodes best-of-three with sideboarding)
from B4's 2026-11-06 warm start, 300 updates, `runs/ppo/b8-2026-11-06/`. The rules fixes of 2026-11-06 were merged at
update 183, and the rest ran on them. **It learned nothing after update 50.** Updates 100, 200 and 300 play the same
games: against `benchmark`, 200 deals in both seats, greedy, all three score proper 49.0% (44.7 to 53.3) and held-out
59.3% (55.3 to 63.2), with the same won-both / split / lost-both counts. Update 300 scores exam 51.2% (47.7 to 54.8),
and against its own warm start 50.0% on proper and 52.5% on exam. The warm start itself scores held-out 50.7%
(46.6 to 54.9), so the held-out gain was made in the first 50 updates and then frozen in. No game without a winner,
no errors.

**Why:** the match decisions' policy loss had no bound.
- **The loss exploded:** a ratio far above 1 against a negative advantage is not clipped by PPO's surrogate. The
  match rows' loss went from about 0.06 to 709 at update 36, 2e10 at 38 and 4e25 at 44.
- **The scaler collapsed:** each overflowing step halved the float16 loss scale, from 65,536 to 2.3e-10 by update 100.
- **The network froze:** every gradient after that underflowed to zero (gradient norm about 0.001 from update 51 on,
  against 0.5 to 0.8 before). The scale grows only 2x per 2,000 clean steps, so it never came back.
- **The heads were damaged first:** the clipped steps in between went in no useful direction. The hidden-card loss
  rose from 4.9 to 19 and the deck-guess loss from 0.7 to 9, and they stayed there. From update 51 on, the total
  weight change is 0.14 over 2.3M parameters; it was 17,900 over the first 100 updates.

**Fixed** (`python/rift/ppo.py`):
- **Dual-clip PPO** (Ye et al. 2020, `ppo.dual_clip`, 3 by default): a row with a negative advantage is also held at
  3 times its advantage, and the log-ratio is capped at 20 (`clipped_policy_rows`).
- **Guards on the update:** a chunk whose loss is not finite is left out of the backward pass, and the loss scale is
  not let fall below 128 (`floor_loss_scale`).
- **Logging:** each update logs `loss_scale`, `skipped_steps`, `nonfinite_chunks`, `loss_scale_floored` and
  `match_log_ratio_max`, and the log line shows the first four, so a blow-up shows before it freezes a run.

Three tests (`rift.test_ppo.Masking`). Not found: why a match decision's probability moves by e^20 inside 12
optimizer steps. `match_log_ratio_max` will say whether it still does.

### The turn waits for a showdown, and Hidden in the 2026-10-09 rules (rules fix, 2026-11-06)

Two tasks, each read against the 2026-10-09 rules and fixed in both engines.

**R335: the turn's steps wait for a showdown.** R335 goes on to the next step outside the
Main Phase only with "no ongoing Showdown", and R335.1 gives the player with Focus priority
while one is. `runTasks` held a turn step only for the chain. A [Reaction] played into a
Beginning Phase chain (a [Temporary] unit's trigger is one every turn) can put a unit on a
battlefield an enemy holds; the cleanup after the chain opened the combat, and the Scoring,
Channel, Draw and Main steps ran inside it, the turn player scoring a hold on the battlefield
being fought over. An Ending Phase combat ran the Expiration Step and handed the turn over
with the combat open. Now a turn step waits at the head of the queue while a showdown is
open, and `closeShowdown` queues the combat's damage step ahead of it. The survey of the
pool: no phase trigger starts one alone, but Thrill of the Hunt, Siren's Song, Demon Shade
from facedown, and any unit played with [Reaction] into such a chain do; recorded games had
it (trace 13: Rengar, Trophy Hunter and a facedown Evelynn played into Master Yi's Beginning
Phase trigger). `tests/turn-waits-for-showdown.test.ts`: Thrill of the Hunt in the Beginning
Phase (a combat, a showdown) and in the Ending Phase; four of its five tests fail before.

**Hidden (R811), effective 16 October.** The four changes against the older rules:

| Change | Rule | Before | Now |
|---|---|---|---|
| [Reaction] "the turn after it is hidden" | R811.6 | already so: playable from facedown only after `hiddenOnTurn` | pinned |
| "A facedown card is not a card with Hidden" | R811.5.a | already so: what reads "a card with [Hidden]" reads a hand, trash, deck or the board; Show Off never offers a facedown card (Gutter Guardian ruling) | pinned (the existing Gutter Guardian test, and a survey of every reader) |
| d.2 and d.3 split: a spell chooses where played from, a play effect where played to | R811.1.d.2, d.3, d.3.a, R359.3.e.2.a | narrowed at the choice only; the play effect read where its permanent stood, and a source gone was not narrowed | the choice is held on resolution, so a target that moved away mistargets (Temporal Breach's example); a play effect reads the battlefield off its play (`hiddenAt` on the trigger) and mistargets once its source has gone, or has no legal target if it went before the choice |
| a unit a hidden spell plays goes "at that battlefield" | R811.1.d.5 (old d.3) | Sprite Call and Guards! right; Here to Help offered every battlefield its player controls | Here to Help plays it where the spell was played from |

The exception "unless it explicitly restricts targeting in a way that makes this impossible"
stays approximated from the board; which choices it freed is noted on the chain item
(`hiddenFree`), so only the others are held on resolution. R811.1.d.3.a's "before the play
effect finalizes" cannot arise here (a pending trigger's costs are paid after every pending
choice), so that half is tested on the narrowing alone. Noxus Saboteur's "[Hidden] cards
can't be revealed here" is kept as meaning the cards facedown there. All of it is in
`engine/reference/mechanic-survey.md`, whose R811 citations are renumbered.
`tests/hidden-2026-10-09.test.ts`: 13 tests, 7 of which fail before.

**Checks**, on the branch:

| Check | Result |
|---|---|
| `npm run typecheck`, root and `engine/` | clean |
| `npx vitest run`, `engine/` | 4,409 passed, 149 files (recording the golden export) |
| `npx vitest run`, root | 187 passed, 22 files |
| Soak, `soak-collection.ts 3 777` | 174 games, 0 unfinished, 0 errors |
| Parity, fresh export | golden 4,098 pass, traces 30 pass, states 3,218 pass, 0 unported, 0 mismatch |
| `cargo test --workspace` (optimized) | 111 passed, 0 failed, 1 ignored (the harness); Gumbel: 44 games, 5,419 decisions agree |
| Python, `RB_PY_DLL` set | `rift.test_match`, `test_search`, `test_ppo`, `test_meta`: 102 passed, 0 skipped |

Re-recorded, only what failed: `fresh-games` (68 of 464 games changed), `bo3-matches` (15 of
55), `bots-cases` (28 of 120), the 5 of 282 `bots-games` lines that changed beyond their
wall-clock time, and 14 of the 44 games in `gumbel-games` (judged one game at a time in Rust,
re-recorded one game a file and swapped in by index, `g`, `seed`, `refs` and `agents`
checked). The combat oracle fixture (one `closeShowdown` case), and the board and
abilities_core fixtures, whose generators follow the new signatures. **`port/traces`**: 8 of
the 30 changed (trace 13 is the Beginning Phase combat above). It is gitignored and lives in
the main checkout, so the branch's copy was re-recorded in the worktree
(`trace-check.ts --games 30 --from 0 --seed 1000 --out port/traces --keep`); the main
checkout's needs the same once this is merged, or its traces test fails.

**Schema.** No change. `obs_fingerprint()` is still `2fa08b10137d18b9`, so checkpoints and BC
shards carry over. The chain items gain two optional fields (`hiddenFree`; `hiddenAt` on a
trigger), which `generated.rs` follows and the observation does not read.

**Found and left alone** (survey): pending triggers are finalized choices first and costs
after, where R337.1 completes the oldest item, costs included, before the next. Changing it
moves every trigger cost in the pool, so it wants its own change and re-recording.

### Four rules bugs from the chain change (rules fix, 2026-11-04)

The chain change (below) found four rules bugs and wrote them down in
`engine/reference/mechanic-survey.md` without fixing them. Each was read against the
2026-10-09 rules first. Three were real and are fixed in both engines; the fourth was not a
bug.

| Bug | Rule | What changed |
|---|---|---|
| A winning Burn Out ended the game one action late | R319.2, R194.2 | The turn step that begins a phase queues a cleanup after its own tasks, ahead of the next step. The win comes in the Draw Phase on every path that runs a turn: ending it, a pass or an answer that resumes it, the first turn. `sim/sim.test.ts` no longer exempts the case. |
| An empty battlefield was lost in a Closed State | R190.4.c, R323.5, R190.4.b | The cleanup drops control only with no chain, and with no showdown or combat at that battlefield. Until then the controller keeps it, so a showdown's close conquers a battlefield its defender still controlled. |
| Curator of the Sands read the Energy paid | R206.1 (its own example) | `abilityResolved` carries `energyCost`, the ability's printed Energy, so a discount no longer takes a [7] ability under the threshold. The chain item lost `paidEnergy`, which nothing else read. |
| A spell's cost trigger was said to go below the spell | R354, R357, R337.1.b, R340.1 | Not a bug. The engine already appends what a play's costs raise above the spell, which is the rules' order. The survey entry and a misleading comment are corrected, and a test pins it. |

Two tests needed new boards, because a cleanup now runs where none did: a stolen unit
recalled at end of turn then goes to its controller's base (R323.6), and Mushroom Pouch's
battlefield needs a unit on it (R190.4.c). The survey's four entries are updated.

One more bug was found and left alone, because it is another rule: the turn's steps run on
through a showdown (R335 waits for "no ongoing Showdown"), so a Beginning Phase trigger that
starts a combat lets the turn player score and draw inside it. The base commit does the same;
the survey has it. (Fixed on 2026-11-06, above.)

**Checks**, on main with the branch merged:

| Check | Result |
|---|---|
| `npm run typecheck`, root and `engine/` | clean |
| `npx vitest run`, `engine/` | 4,391 passed, 147 files (recording the golden export) |
| `npx vitest run`, root | 187 passed, 22 files |
| Soak, `soak-collection.ts 3 777` | 174 games, 0 unfinished, 0 errors |
| Parity, fresh export | golden 4,076 pass, traces 30 pass, states 3,203 pass, 0 unported, 0 mismatch |
| `cargo test --workspace` (optimized) | 111 passed, 0 failed, 1 ignored (the harness); Gumbel: 44 games, 5,377 decisions agree |
| Python, `RB_PY_DLL` set | `rift.test_match`, `test_search`, `test_ppo`: 76 passed, 0 skipped |

Re-recorded: `bo3-matches`, `bots-cases`, `fresh-games`, `bots-games`, the combat and
triggers oracle fixtures, and 23 of the 44 games in `gumbel-games` (the other 21 still
agreed, so they were kept; one game a file, as `port/SIM.md` allows).

**Schema.** No change. `obs_schema()` and `obs_fingerprint()` are the same as main's build
(fingerprint `2fa08b10137d18b9`), so checkpoints and BC shards carry over. The memory row
of an `abilityResolved` event now holds the base cost where it held the Energy paid; the
two differ only for a discounted ability.

### Activated abilities use the chain (rules fix, 2026-11-03)

**What changed.** R377.3: "Activated Abilities use the chain." Both engines resolved an
activated ability the moment it was activated. Now its costs and choices are made as it is
activated (R403, R405, the Deflect tax included), it waits on the chain as a
`kind: "ability"` item carrying its own data, opponents may answer it (R377.3.b.2), and
`passPriority` resolves it the way it resolves a trigger. An ability that is nothing but Adds
still resolves at once (R337.2, R401.2), whatever its timing: runes, Seals, Gold, Malzahar,
Fanatic, Ancient Henge. [Equip] uses the chain (R818.1.c.2). A trigger raised by paying the
cost goes above the ability (R818.1.c.1). With the chain up only the priority holder may use
a [Reaction] ability (R338.1), and an Add stays usable (R430.3). In a showdown the chain an
ability opens passes Focus once it closes (R346, R347.1.b). Not So Fast and Repulse now
counter activated abilities. Prize of Progress and Curator of the Sands fire on the new
`abilityResolved` event (R377.2.a), so a countered ability fires neither. A source that
leaves in response does not stop the ability; what reads the source does nothing
(R355.9.c, R359.3.f.2.a). `viewOf` and the viewer conceal a facedown card an ability on the
chain has chosen (Pack of Wonders), which could not be seen before. Deviations and gaps are
at the end of `engine/reference/mechanic-survey.md`.

**Checks**, on the branch merged with main (B8):

| Check | Result |
|---|---|
| `npm run typecheck`, root and `engine/` | clean |
| `npx vitest run`, `engine/` | 4,381 passed, 145 files (`activated-chain.test.ts` adds 182, most of them a sweep over the 137 collection cards with an activated ability, 147 abilities, each resolved with its source still there and with it gone) |
| `npx vitest run`, root | 187 passed, 22 files |
| Soak, `soak-collection.ts 3 777` | 174 games, 0 unfinished, 0 errors |
| Parity, fresh export | golden 4,067 pass, traces 30 pass, states 3,195 pass, 0 mismatch |
| `cargo test --workspace` (optimized) | 111 passed, 0 failed, 1 ignored (the harness); Gumbel: 44 games, 5,347 decisions agree |
| Python, `RB_PY_DLL` set | `rift.test_search`, `test_ppo`, `test_match`: 76 passed, 0 skipped |

Re-recorded: `bo3-matches`, `bots-cases`, `fresh-games`, `bots-games`, `gumbel-games`
(in one-game shards, two workers), and `rb-engine/tests/triggers/fixture.json`.

**Numbers**, 48 games on the proper decks, `policy@` the benchmark on both seats, seed
424242, the same script before (607027a) and after:

| Per game | Before | After |
|---|---|---|
| Decisions | 171.7 | 177.2 |
| Turns | 13.96 | 13.90 |
| Decisions with one legal move | 67.2 | 71.4 |
| ...of which a pass | 45.0 | 49.7 |
| Decisions with an activated ability on top of the chain | 0 | 4.8, 3.4 of them with only a pass |
| Responses to one | 0 | 0.17 |

About 5.5 more decisions a game (3%), most of them a pass with nothing else legal. The engine
does ask: `legalActions` offers the pass alone (and concede), and `Game` counts it as a
decision. The viewer auto-passes for a person, and PPO's `skip_forced` (on by default) plays
it without the network or a row.

**What it invalidates.** One event kind was added (`AbilityResolved`), so
`obs_schema()["events"]` changed and every saved checkpoint fails `checkpoint.py`'s identity
check. `obs_fingerprint` now includes the event kinds, so BC shards from before are refused
too. All of them learned a game where an activated ability could not be answered.
`models/benchmark-v9` and the other old-bot files still load, but were fitted to the old
rules.

**Known gaps and bugs found, left alone** (survey; all but the first settled on
2026-11-04, above): a chain item is still named by its
source, so of two abilities from one source only the newer can be countered; Curator reads
the Energy paid, not R206.1's base cost; a cost's trigger still goes below a *spell*
(R354.1). Two other bugs, not about abilities: a winning Burn Out in a turn resumed from a
pass ends the game one action late (R319.2), and `sim/sim.test.ts` exempts exactly that
case; and a battlefield is lost in a Closed State (R190.4.c).

### B1 to B3. Deck pool, observations, network (2026-10-31)

**Built** (`port/OBS.md` is the format, for whoever writes the trainer):
- **B1:** `decks/pool/manifest.json`: `train` is now 80 real lists from `decks/tournament`
  (Radiance-format results, 2026-10-18 to 10-30), every one through `validate_spec`; none
  illegal; all 58 Legends have a list (52 from a tournament, 6 from Piltover Archive).
  `heldout` is 11 real lists the network never trains on, `decks="heldout"`. The older
  lists (`decks/meta`, `decks/proper`, the Yasuo lists) moved to `archive`, which nothing samples. Exam is
  exactly `decks/exam`: **still random legal decks, not real lists.** Riven is 16 of the 80
  and 53 Legends have one list each: drawn uniformly, a game sees one of those Legends at
  under 2% a seat. The trainer can weight by `legendLists`. `decks/tournament/README.md` has
  the events and tiers.
- **B2:** `rb-sim/src/obs`: one decision for the acting seat as 16 fixed tables of `int16`
  with masks, 15.7 KB per game allocated and about 2.1 KB in use. `env.observe()` fills
  NumPy arrays on the worker threads, interpreter released, no JSON.
- **B3:** all of B3's tokens, with match, sideboard and seen-before present and masked; the
  effect encoding (941-token vocabulary, longest card 77 tokens, none cut); gained abilities
  and chain triggers as tokens of their own; action tokens. `python/rift/net.py`: effect
  encoder, transformer, all seven heads, name dropout, side task. Default 9.7M parameters.
- **No hidden information:** `rb-sim/tests/obs_hidden.rs`, byte-identical arrays on real games
  when only hidden things change, through whole games too, and different arrays when public
  things do. Turning off either privacy rule fails it. What it does not cover is in `port/OBS.md`.

**Measured**, with other agents' builds running at 55 to 100% CPU, so noisy:

| Games | Steps/s with observations, random agent | Decisions/s |
|---|---|---|
| 64 | 52.6 | 3,366 |
| 512 | 9.8 | 5,003 |
| 4,096 | 1.26 | 5,147 |

**4,096 games fit in RAM: about 1.1 GB, 210 KB a game, plus Python.** Measured over only about
80 steps at that size; 512 games stayed flat over about 590. Training there does not fit: a padded
rollout of 64 steps is 4 GB, and `import torch` is another 850 MB. Only rows in use, 550 MB, might.

An untrained network playing real games: **4.6 games/s at 256 games, 6.9 at 1,024** (second half of
the run, inference included, 438 and 452 MB of GPU at chunks of 256), about 1,000 decisions/s
either way, with the network the bottleneck. A game runs about 150 decisions.

**Not done or not verified:** the trainer (B5); the side task only computed, not trained; 5 decisions
in 6,628 of random play had more than the 96 action rows, and moves past that are not offered.

### B5. PPO with a league (2026-10-31)

**Built:** `python -m rift.train`, `rift.evaluate`, `rift.curve`, under `python/rift/`
(`README.md` there). PPO and GAE over each seat's own decisions, compact rollouts, a league
with PFSP and fixed opponents, auxiliary heads, exact resume on the CPU, and all of it in
one config. **Does not pass the gate:** after 150 updates the small network beats random and
is close to greedy, and loses to benchmark-v9's networks about 30% to 70%.

```
cd python; export RB_PY_DLL=<target dir>/ppo-fast/rb_py.dll
python -m unittest rift.test_ppo                                   # 45 tests, about a minute
python -m rift.train --config rift/configs/overfit.yaml --run o    # is it learning? 10 minutes
python -m rift.train --config rift/configs/local.yaml --run mine   # add --resume to continue
python -m rift.curve ../runs/ppo/mine/log.jsonl
python -m rift.evaluate --a ../runs/ppo/mine/latest.pt --b benchmark
```

**Decided:**
- **A game with no winner scores 0 for both** (`ppo.no_winner`). At 0.5 a stall pays whoever
  is behind. It has not mattered yet: none in 18,260 games.
- **A seat's last decision in a window is held over**, not dropped, since dropping it would
  drop most often the decisions followed by the longest gaps.
- **A move with one legal option is not a row** (`ppo.skip_forced`). About half of all moves
  are like that, so this halves playing and training. The value head never trains there, and
  nothing reads it there. B6's search will want to check that.
- **Name dropout is drawn per window, not per batch.** Otherwise the update scores moves with
  a different network from the one that played them.
- **New games draw from 3 snapshots at a time**, because a network costs a forward pass per
  step. So PFSP chooses the set, every 8 updates, as well as the game.
- **`random` is `rb_sim::RandomAgent`** (`env.agent_picks`), which passes less than uniform
  picks do. Uniform picks are `uniform`, and much easier: the last checkpoint scores 0.96
  against them and 0.90 against `random`, on the proper decks.

**The overfit test** (`configs/overfit.yaml`, Yi in the first seat and Vex in the second, 2M
parameters): against `random`, argmax from **0.00 to 0.85** and sampled from **0.36 to 0.81**,
in 40 updates and 12 minutes.

**The real run** (`configs/local.yaml`, `runs/ppo/local/`): `pool`, 512 games, small network
(2M), 150 of a planned 300 updates, 18,260 games, 2.46M moves. Against the paired deals of the
training's own passes (40 deals, both seats, so about 10 points either way), argmax then sampled:

| Update | Random, exam | Random, proper | Benchmark, exam | Benchmark, proper |
|---:|---|---|---|---|
| 0 | 0.00 / 0.39 | 0.00 / 0.41 | 0.00 / 0.05 | 0.00 / 0.00 |
| 50 | 0.75 / 0.73 | 0.81 / 0.76 | 0.35 / 0.24 | 0.13 / 0.09 |
| 100 | 0.78 / 0.71 | 0.91 / 0.95 | 0.38 / 0.33 | 0.19 / 0.24 |
| 150 | 0.81 / 0.71 | 0.90 / 0.93 | 0.28 / 0.26 | 0.21 / 0.26 |

The last checkpoint with more games (`rift.evaluate`, 160 deals, both seats, argmax then
sampled, 95% about 4 points either way):

| Against | Exam | As p1 / p2 (sampled) | Proper | As p1 / p2 (sampled) |
|---|---|---|---|---|
| Untrained (u0) | 1.00 / 0.84 | 0.81 / 0.86 | 1.00 / 0.94 | 0.95 / 0.94 |
| u100 | 0.51 / 0.52 | 0.62 / 0.43 | 0.56 / 0.53 | 0.61 / 0.45 |
| `uniform` | 0.88 / 0.87 | 0.86 / 0.88 | 0.96 / 0.96 | 0.99 / 0.94 |
| `random` | 0.76 / 0.78 | 0.78 / 0.78 | 0.90 / 0.91 | 0.91 / 0.90 |
| `greedy` | 0.46 / 0.44 | 0.48 / 0.41 | 0.44 / 0.46 | 0.55 / 0.36 |
| **`benchmark`** | 0.32 / 0.33 | 0.38 / 0.28 | 0.31 / 0.30 | 0.39 / 0.20 |

The untrained network against `benchmark`, proper, sampled: 0.006.

**What else moved:** the league's own ladder at update 150 reads u0 0.87, u25 0.75, u50 0.67,
u75 0.54, u100 0.53, u125 0.48. Value head calling the winner over decisions of finished games
0.88, explained variance 0.79. Hidden cards 0.13 (from about 0.00, of 1,106 classes), opponent's
list, cards in it with the right copies 0.94, opponent's next verb 0.71, next card 0.40. Entropy
per real choice 1.6 to 0.52 nats. KL at most 0.016, clip fraction at most 0.12. Mean game
14 turns, down from 17.

**The curve flattens** against `benchmark` between updates 100 and 150, and u150 beats u100 by
only 0.51 to 0.56 on these numbers, with the intervals touching 0.5 on three of four. It may be a
plateau for this network, or the learning rate and entropy schedules' doing, or too few games:
this run cannot tell them apart, and no run has tried the default preset.

**Measured on this PC**, with another agent's data generation at most of 16 cores for part of
the run: a typical update 13 s playing and 14 s training, for 16,384 moves and 7,100 rows; best
16 s. **4.4 games/s median, 9.0 at best.** 2.6 KB per row in use, 23 MB for a whole window, 30 MB
allocated: at this size memory is not the problem. Peak GPU 1.6 GB allocated, 3.3 GB reserved of
4. Process working set at most 1.0 GB, private bytes 6.1 GB. Traced in steps at 512 games: NumPy's
OpenBLAS threads 500 MB (now turned off), `import torch` 850 MB, the first CUDA passes 1.2 GB, games
and arrays 170 MB. The rest grew during training and is not traced. Free RAM had a median of 860 MB
and a low of 170 MB.

**What the machine did to the run:** wall-clock was **3 hours, over the 2 asked for.** The RAM guard
stopped it cleanly at update 42 (free under 150 MB for 60 s, during another agent's run), and it
resumed from `latest.pt`, a real test of the resume path on the GPU. One update took an hour, with
memory paging or the machine asleep: the log cannot tell which. Evaluation passes took 3 to 8
minutes. So 68 minutes of ordinary training, not the 154 `seconds_total` says.

**Engine errors: none** in 18,260 games, nor any agent errors.

**Checked** (`rift.test_ppo`): advantages by hand on interleaved seats, across a window's end and a
redeal; rows held over; an errored game dropped; the opponent's-move labels; compact rows byte for
byte, and the network reading them the same; masking, with no NaN through an illegal row; the ratio
within 0.002 of 1 before any update, with names hidden; **a resumed run equal bit for bit to one
that did not stop, on the CPU**, weights, optimizer, RNG streams and games; a snapshot unchanged
while the live network trains; each game routed to its seat's controller; PFSP; atomic saves;
`env.restore` byte-identical, labels too; agent picks repeating after a replay; refusing another
vocabulary, card table, list of decks, `seed`, `env` or `net`.

**Not done or not verified:**
- **`configs/cloud.yaml` has never run.** The file lists what to check first.
- Resume on the GPU works, but only the CPU is shown to repeat exactly.
- The network's training has only ever been the small preset, so the plan's 5-10M is untried.
- `net.cards.side_task` trains at weight 0.05 and its loss falls (5.5 to 0.8); what it adds to play is
  not measured.
- Rust agents in the league are at 5% in all, so `league_benchmark_win_rate` (0.29) rests on 292
  games.
- A trainer resuming after the pool or a card changes refuses to go on. `init_from` starts a new run
  from the old network if the cards are the same. Remapping by name for changed cards is not built.
- Promotion through `gate.ts`, and the exam decks being random lists rather than real ones held out,
  as in B1 above.

### B4. Warm start (rerun 2026-11-06)

**Rerun on today's rules, because no checkpoint loaded.** Since activated abilities went on the chain
(2026-11-03), the observation holds `AbilityResolved`, and every earlier checkpoint and shard is refused by its
fingerprint (`2fa08b10137d18b9` now). The same config, `bc-small.yaml`, unchanged, 3 hours 45 minutes from the
repository root (`PYTHONPATH=python`, `CARGO_TARGET_DIR` set). The 2026-11-01 data moved to
`runs/bc-before-chain-2026-11-01/`. **Level with the old network again, not shown better:**

| Decks | New network's score | 95% interval | Won both / split / lost both | As seat 1 / seat 2 |
|---|---:|---:|---:|---:|
| proper | 50.2% | 46.1 to 54.4 | 36 / 129 / 35 | 57.0% / 43.5% |
| exam | 49.0% | 45.7 to 52.3 | 21 / 154 / 25 | 52.5% / 45.5% |

Every game had a winner, no errors. The same caveats as the run below: the old network was fitted to the rules
before the audit and the chain change, and reads its own top card.

| Validation, whole games | Top-1, real choices | Top-1, all | Policy loss | Value accuracy | Brier | Log loss |
|---|---:|---:|---:|---:|---:|---:|
| `policy@` games | 86.9% | 92.6% | 0.365 | 73.9% | 0.172 | 0.514 |
| noisy games | 87.0% | 92.8% | 0.361 | 71.6% | 0.188 | 0.556 |
| `gumbel:sims=8@` games | 69.2% | 83.3% | 1.461 | 74.0% | 0.171 | 0.510 |

The policy copies the benchmark better than the 2026-11-01 run did (86.9% against 84.6%), after 9.99M decisions
of training against 4.34M (the PC was quieter: 1,700 decisions/s). The value head is worse before the refit than
it was: `policy@` log loss 2.64 (constant 0.693) against 0.842, so the longer run overfits it further, and the
refit on 3,000 unseen games (76,583 decisions, held-out 0.523) is what makes it usable. That is still unexplained.

Dataset: 12,000 `policy@` games (2,005,438 decisions, 11.9 games/s on 8 threads), 3,000 noisy (503,328), 313
Gumbel in the hour (53,725), 3,000 kept out for the refit (503,984), 0 dropped on an engine error. Trained 30,052
steps, 9.99M decisions, 120 minutes, 0 out of memory, peak GPU 1.34 GB. `runs/bc/run-small/final.pt`,
git-ignored. Not measured: this network with search, and PPO from it.

The 2026-11-01 rerun, before the chain change, kept below:

**Level with the old network, not shown better.** The rerun, on the tournament pool, the errata and FAQ rules
and after-state inputs, the same small network, 120 minutes of training on this PC. Against `benchmark`
(`policy@...`), favourite move, 200 deals each played in both seats on one seed, interval over pairs:

| Decks | New network's score | 95% interval | Won both / split / lost both | As seat 1 / seat 2 |
|---|---:|---:|---:|---:|
| proper | 50.5% | 46.2 to 54.8 | 40 / 122 / 38 | 60.0% / 41.0% |
| exam | 50.8% | 47.2 to 54.3 | 27 / 149 / 24 | 54.5% / 47.0% |

50% is inside both intervals. Every game had a winner, no errors. **Read it with care:** the old network
trained on the rules before the audit, so it plays these rules worse than it played its own, and its move rows
read its own true top card on a draw (38 of 917 cards differ under deck order on one board), which the new network's
do not. Nothing here measures which of those matters more.

| Validation, whole games | Top-1, real choices | Top-1, all | Policy loss | Value accuracy | Brier | Log loss |
|---|---:|---:|---:|---:|---:|---:|
| `policy@` games | 84.6% | 91.1% | 0.431 | 75.4% | 0.166 | 0.498 |
| noisy games | 84.8% | 91.4% | 0.427 | 72.8% | 0.176 | 0.522 |
| `gumbel:sims=8@` games | 66.9% | 81.3% | 1.285 | 69.1% | 0.200 | 0.583 |

Value numbers are after the refit on 2,999 unseen games (75,519 decisions); before it the `policy@` log loss
was 0.842, worse than the constant 0.693. The value head is still weaker than the network without after-state
(below), and that stays unexplained. Top-1 on Gumbel games is low, as a copy of the favourite move should be:
those games are 0.8% of the data.

Dataset: 12,000 `policy@` games (1,926,414 decisions), 3,000 noisy (481,771), 224 Gumbel in the hour (36,585),
3,000 kept out for the refit, 0 dropped on an engine error. **No expert source:** `rb-bc-log expert` writes no
after-state tables, and it gave 254 decisions. Trained 13,064 steps, 4.34M decisions, no out-of-memory. The PC slept
for 84 minutes mid-run, and the clock does not count that. `runs/bc/run-small/final.pt`, git-ignored; PPO starts
from it with `init_from`. The old rules' run is in `runs/bc-old-rules/`. Not measured: this network with search.

The first run, kept below for what it found about the machinery:

**The check is not passed, narrowly.** The small network alone (2.0M parameters) against the old
network alone (`benchmark`, `policy@...`), favourite move, 200 deals each played in both seats on one
seed, interval over pairs, from `rift.evaluate`:

| Decks | New network's score | 95% interval | Won both / split / lost both | As seat 1 / seat 2 |
|---|---:|---:|---:|---:|
| proper | 45.5% | 41.4 to 49.6 | 26 / 130 / 44 | 54.0% / 37.0% |
| exam | 44.8% | 41.0 to 48.5 | 19 / 141 / 40 | 50.0% / 39.5% |

About 30 to 35 Elo short, and 50% is outside both intervals. No game lacked a winner. **The pool and an
errata audit are changing: this run proves the machinery, and the warm start has to be rerun.**

```
python -m rift.bc_warmstart --config python/rift/configs/bc-small.yaml    # from the repository root
```

Build, generate, train, check, from one file, each step resumable (`port/BC.md`). The checkpoint is
`runs/bc/run-small/final.pt`, also in the main checkout's `runs/bc/`; PPO starts from it with
`init_from`, which ran one update from it. `configs/bc-cloud.yaml` is the rented GPU's, **never run**.

**To rerun on a new pool or after a card changes:** all of it, with new paths. The shards hold card rows
and effect token ids, and the network's identity includes the table, so neither carries over; `rift.bc`
and `generate` refuse them, and `init_from` refuses the checkpoint. A change of lists alone leaves files
readable but on the wrong decks. Not to rerun: the code and its tests. `benchmark-v9` is also a teacher
that never trained on the new lists, so copying it there may teach less than these numbers suggest.

**The dataset**, on `decks="pool"`, both seats, from `rb-bc-log` on `bc-fast`, other agents running:

| Source | Why | Games | Decisions | Speed |
|---|---|---:|---:|---|
| `policy@` | what the check compares with, and cheap | 12,000 | 1,797,023 | 6.4 games/s on 8 threads |
| `policy@`, 5% random moves, labelled with the bot's choice | positions the network reaches after a mistake | 3,000 | 449,527 | about the same |
| `gumbel:sims=8@` | the bot as rated | 217 (an hour) | 31,429 | 0.057 games/s on 6 threads, about 90x slower |
| Expert | plan step 2 | 44 listed | 254 kept of 6,056 moves | |
| `policy@`, kept out of training | the value head, below | 3,000 | about 450,000 | |

**A thousand games: 17 MB on disk, 355 MB unpacked** (2.4 KB a decision unpacked, about 113 bytes
packed), so streaming costs little. No game ended in an engine error after the fix below.

**Expert games are mostly left out, because the rules moved.** They replay from seed and actions, and 43
of 44 stop on a rejected action, as early as move 3, in `sim/expert.ts` as in Rust. Rust keeps 334 decisions
before a rejection with 10 unmatched, the TypeScript's totals over all 44; game by game 43 were compared and
agree, one line being missed by the comparison. `rb-bc-log expert` keeps less, stopping at the first bot move
whose option count differs from the log's: **254**. That is about 0.01% of the data, with no weight on the
value because the human won every one. A person's own option count includes tapping runes by hand, so it says
nothing and is not compared. No guess is made past those points.

**Training:** `small` preset, 120 minutes, 5.04M decisions, 15,180 steps, 0 out of memory, peak GPU 1.2 GB,
about 1,500 decisions/s with the GPU to itself and down to about 300 while builds took the RAM (it pauses under
300 MB free, on the clock). Validation is whole shards, by game: 4 policy shards, 2 noisy, 3 Gumbel.

| On validation | Top-1, real choices | Top-1, all | Policy loss | Value Brier | Log loss | Winner accuracy |
|---|---:|---:|---:|---:|---:|---:|
| `policy@` games | **79.2%** | 87.6% | 0.570 | 0.161 | 0.485 | 76.1% |
| Noisy games | 78.9% | 87.8% | 0.582 | 0.174 | 0.514 | 73.2% |
| Gumbel games | 63.9% | 79.5% | 1.143 | 0.168 | 0.504 | 74.1% |
| Constant predictor | | | | 0.250 | 0.693 | |

**The Gumbel row flatters a little:** the split moved when `val_every` changed on resuming, so 2 of its 3
validation shards fed the first 21 minutes. The Gumbel bot is a different target too, which is why it is lower.

**Two value problems, found by validation.** (1) Groups of few games with all their decisions taught the head
who won those games: 0.19 in training, 1.09 on validation. Groups are now many games, a sixth of the decisions.
(2) Even so 15,000 games are 15,000 labels: log loss fell to 0.53 at 35 minutes and rose to 1.22 by the end, Brier
0.235, while policy kept improving. So training now ends by fitting a new value head, body frozen, on the 3,000
unseen games (`final-before-refit.json` is the 1.22). **`best.pt` keeps the overfitted head: use `final.pt`.**
The first 21 of the 120 minutes used the bad groups; that run was resumed, not restarted. The head has not been
tried as a PPO critic beyond one update.

**A bug in the observation, fixed:** `encode` panicked at 26 hidden cards (`at == HIDDEN_CAP`), which a pool game
reached, and would have failed `VecEnv.observe()` too. Not a rules change. `tests/obs.rs` holds it.

**Checks:** `cargo test -p rb-sim`, debug, all pass. `rb-py/bc_log_test.py`: 12,000-plus decisions across
random, the benchmark network, off-policy moves and Gumbel byte-identical to `VecEnv.observe()`, picks reproducing
winner, reason, steps, turn and points. Selecting a share of a shard gives the same arrays.

**What I would change, in order:** the default preset and more games (top-1 was still rising at the time limit,
and data is cheap); more noisy games or a real DAgger round, since the network is judged off the bot's path;
the Gumbel bot's improved policy as a soft target. One gap may not close: the old policy reads each move's settled
next position, and the new network sees only the current one and the action.

**Not verified:** the `build` step inside the one command (cargo was run directly); `sampled` mode; per-matchup
rates, which `rift.evaluate` does not give; a PPO run from this checkpoint past one update.

### B6. Play-time search (2026-11-01)

**Built:** `rb_sim::search` and `env.search(...)` (`rb-py/src/search.rs`), driven by `rift/search.py`;
`python -m rift.evaluate --agent net+search:sims=N,worlds=K`, settings in `python/rift/README.md`.
Each decision samples worlds, runs pUCT in each to the end of the opponent's next turn, averages
what the worlds would play and plays the best. Trees run on worker threads until they need the
network, then one pass answers every world of every game. No thread waits, so a fixed `sims`
repeats whatever the threads do. A position two worlds ask about is asked once, keyed by its observation.

**Around the third rented run's final network (2026-11-11): nothing at 256.** `net+search:sims=256,worlds=16` against
the same network alone, the proper decks, 32 pairs: 0.469 (0.408, 0.530); 28 of the 32 deals split, each side winning
its first-player seat. 1.21 searched decisions a second on this PC (RTX 3050 Ti), the network 68% of the time.
Against `runs/bc/final.pt` below the same setting gained about +50 Elo: the trained network's own choice is now as
good as what 16 simulations a world find with its value at the leaves. Untried: more simulations a world (fewer
worlds, or 1,024), which only a rented GPU makes affordable.

**What search gained over the network alone.** `runs/bc/final.pt` (2M, about 45% against
benchmark-v9's `policy@`), the proper decks (`yi`, `vex`, `kennen`, `irelia`, mirrors included),
paired deals in both seats, argmax for the network, uniform sampling, no payoff tables. 95% intervals:

| Search | Pairs | Against the network alone | Decisions/s | Time per decision |
|---|---:|---|---:|---:|
| `sims=16,worlds=4` | 96 | 0.490 (0.457, 0.522) | 15.9 | 63 ms |
| `sims=64,worlds=16` | 128 | 0.492 (0.466, 0.519) | 7.5 | 133 ms |
| `sims=64,worlds=4` | 64 | 0.523 (0.477, 0.569) | 8.8 | 114 ms |
| `sims=256,worlds=16` | 64 | **0.570 (0.517, 0.623)** | 3.3 | 300 ms |
| `sims=1024,worlds=16` | 24 | **0.625 (0.537, 0.713)** | 0.4 | 2.5 s |

So search gains nothing up to 64 simulations (4 to 16 per world), and gains at 256 and more: about
+50 Elo at 256 going by the win rate, and about +90 at 1024 on few games. Only a searched decision is
counted, in groups of 32 games at 16 and 64, 16 at 256, 8 at 1024, on this PC's GPU with other agents
running at times, so the times are rough and a bigger batch would be cheaper per decision.
The 16 and 64 rows ran with `table=8`, which their few visits never reach, so they are plain pUCT.

| Against | Network alone | `sims=64,worlds=16` | `sims=256,worlds=16` |
|---|---|---|---|
| `policy@` of benchmark-v9 | 0.443 (0.389, 0.497), 96 pairs | 0.458 (0.403, 0.514), 96 pairs | 0.521 (0.444, 0.598), 48 pairs |
| `greedy` | 0.648 (0.577, 0.720), 64 pairs | 0.641 (0.567, 0.715), 64 pairs | not run |

**Where the time goes:** the network 57% of the wall clock at 64 simulations, 71% at 256, 79% at
1024; the rest is Rust. Of Rust's CPU time the engine is 76% at 64 and 92% at 1024, encoding 4%, the
tree and the world building the rest (21% at 64, 4% at 1024). A decision at 256 asks about 133
positions, about half of its simulations, in batches of about 34.

**Regret matching does not earn its place, so it is off by default (`table=0`).** At first it solved
a table from the first visits: `sims=64,worlds=16` scored 0.441 (0.392, 0.491) against 0.492 without,
and `sims=16,worlds=4` 0.395 (0.345, 0.444). A table of one noisy visit a cell picks noise over the
priors. It now waits for two visits a cell, and at 256 it is 0.547 (0.495, 0.599) against 0.570 (0.517,
0.623) off: no gain, and 15% slower. It has not been tried past 256, nor with a network of good values.

**The heads do not earn theirs yet (`sampler=uniform`).** `sampler=heads` scored 0.418 (0.370, 0.466)
against uniform's 0.441 (0.392, 0.491), the same 128 deals, both with those first tables: no better,
and 40% slower in decisions per second. Not rerun on the final code, nor tried with a checkpoint
whose heads are better trained.

**The leak rule** (`surprise=0.65`), as implemented: an opponent's move at a node of the tree that shows
a card they held privately, hand or facedown, to play it, pay with it or answer with it, and that the
policy at that node gave under 65%, is evaluated and never searched past. The plan does not say which
head "the network gave" means; this is the policy, seen from their seat in that world. Moves that show
nothing are never cut. It fires about 2 times a decision at 64 simulations, 13 at 256 and 53 at 1024.
Its effect on strength has not been measured by itself.

**The test that matters most** (`rb-sim/tests/search_leak.rs`, with a network that hashes every byte of
every observation it is shown, for both seats). Whole search, fixed seed and count (24 simulations, 4
worlds, tables on), same move, same visits per world, same values to the last bit, on 209 states of 12
real games from the pool, a third of them sampling from hashed heads:

| Changed, nothing else | Times |
|---|---:|
| Both decks' order, both rune decks' order | 209 |
| Their hand for a card of their deck | 196 |
| Their hand's ids being other cards | 196 |
| A facedown card for one of their deck, or being another card | 19 each |
| What is in their rune deck | 124 |
| Through the whole game, states and events: a hand card with a deck card | 54 |
| The same with a facedown card | 19 |
| The same, two cards of their deck; of my deck; of a rune deck | 59; 57; 66 |
| A card they hold being another card since the deal, which changes the list in their memory | 59 |
| By hand: a second facedown card, Neeko's chosen legends, the ids drawn this turn | 1 each |
| Something public (their points), which has to change the search | 196 |

Four leaks put in on purpose all fail it or its neighbour: my deck's real order kept, their hand read as
known, their private events kept for their own view, no cut after a surprise. It found a real bug of mine:
a root past 96 moves read differently from the real decision, which is why worlds' roots are compared too.

**Also checked** (`tests/search.rs`, `rift/test_search.py`): 1,480 sampled worlds on 185 states: a legal list
by `validate_spec`, 40 cards, at most 3 copies, every card seen still there under its id, the same sizes,
board and trash, my hand the same and my deck the same cards, the public state hashing as the real one's,
the seat's observation byte-identical, the same move count, and every move applied. Random play goes on from
them without a throw. My deck reshuffles and the real order leaves no mark. One world and no simulations picks
what the network picks, from Rust and from Python on real arrays. Fixed counts repeat with 1 or 4 threads,
alone or batched with other games. Nothing is searched past a cut or the horizon. 0 engine errors and 0
root mismatches in every measured game.

**Not done or not verified:**
- Measured on proper decks with one behaviour-cloned checkpoint, which predates the new pool. Not on
  held-out decks, and not on a PPO network: the plan's +100 to 150 Elo was for a strong one.
- `sims=1024` is 24 pairs of a planned 32, stopped by the session, and the search's own cost there is not what a game could afford.
- Neeko's chosen legends are not sampled: in a world, a sampled Neeko has none to add. Lists that have them
  are left out of the legality test, and its legends' rule is unverified there.
- The unseen rune split is a guess from `randomDeck`'s 4 to 8, and has no head.
- What a seat knows of its own deck's top (a Predict) is forgotten by the reshuffle, conservatively.
- A world's opponent knows the world (strategy fusion), which the leak rule only limits.
- A time cap (`ms`) is tested as a cap, not measured for strength, as A8 says it should not be.
- Moves past the 96 action rows are not offered, as for the network alone.

Results: `runs/search/final/*.json` (local), the first tables and the heads in `runs/search/*.json`.
### After-state inputs (2026-11-01)

**It works, and it is on by default.** The new network now reads where each legal move leads, as the old
one does, computed so the seat learns nothing it could not know. **All on the rules before the errata audit:**
the audit changes the card data and the vocabulary, which refuses these shards and checkpoints, so the warm start
has to be rerun after it (done: B4 has the numbers, 50.5% and 50.8%). The gap to the old network is closed, not passed.

The A/B: `configs/bc-after-on.yaml` and `bc-after-off.yaml` differ in one setting. One set of shards, logged once with
after-state, `decks="pool"` (the tournament pool), the same seed, so the same groups and batches, 120 minutes each, the
same body (`small`; the arm with after-state has 2.17M parameters against 1.96M, for reading it). The hour of Gumbel
games and the expert games are left out of both, about 1.4% of the data in B4. Favourite move, 200 deals played in both
seats on one seed, interval over pairs, from `rift.evaluate`:

| Against `policy@` benchmark-v9 | Without | With |
|---|---:|---:|
| proper decks | 49.5% (45.2 to 53.8), 38 / 122 / 40 | **53.5% (49.0 to 58.0)**, 49 / 116 / 35 |
| exam decks | 40.5% (36.6 to 44.4), 16 / 130 / 54 | **50.5% (47.0 to 54.0)**, 26 / 150 / 24 |

Won both / split / lost both after each interval. Every game had a winner, no engine or agent errors. **With against
without, straight:** 56.0% (51.9 to 60.1) on proper, 60.5% (57.1 to 63.9) on exam. So against the old network it moved from
below 50% on exam and level on proper to level on both: 50% is inside both of its intervals, and it is not shown to be better.
The arms against the old network are not paired game for game, because the moves differ. The straight match is what
settles this one. As seat 1 and seat 2 the new network still scores 60.0% / 47.0% and 56.5% / 44.5%.

| On validation, whole games, same shards | Top-1, real choices | Top-1, all | Policy loss | Value accuracy | Brier | Log loss |
|---|---:|---:|---:|---:|---:|---:|
| Without, `policy@` games | 79.1% | 87.9% | 0.569 | **77.4%** | **0.153** | **0.465** |
| **With**, `policy@` games | **85.4%** | 91.5% | 0.405 | 75.0% | 0.167 | 0.500 |
| Without, noisy games | 79.1% | 88.2% | 0.570 | **75.7%** | **0.161** | **0.484** |
| **With**, noisy games | **85.8%** | 92.0% | 0.400 | 73.5% | 0.173 | 0.515 |

**The value head is worse with it, and I do not know why.** Both are after the refit on 3,000 unseen games, on 91,303 real
decisions. The value head does not read after-state, so the likely cause is that the shared body is spending itself on
the policy, or the arm's 17% fewer decisions (below), and neither was tested. It matters for a PPO critic and for search, and
not for the favourite-move matches above. The without arm was stopped by the PC at 71 minutes and resumed from `latest.pt`.
Trained: with 4.56M decisions, 13,768 steps, 9 waits for RAM; without 5.51M, 16,630 steps, 2 waits, the clock running through
them. Same budget in minutes, so the with arm's numbers are after fewer decisions. At equal decisions (about 4.45M) top-1 on the
quick sample was 86.0% against 79.2%.

**The design:** a row per action and a list of the cards it changes. `port/OBS.md` has all of it, and why not a full token
set. The row holds a settled position, per battlefield at rest and live, and the old bot's own 59 features from
`features.rs`. `settle.rs` is the same as the old bot's, because its rows come from a settled state. The list is what those
numbers cannot say: which card died or moved.

**No leak, by construction and by test.** Nothing resolves on the real state: `obs/after.rs`, `public_view`, makes every card the
seat cannot read a blank first, so the result cannot depend on them. `tests/obs_hidden.rs`, optimized: 2,241 states, 7,113 moves
looked into, 922 ending with an unknown card in hand, 125 whose real resolution reveals a card, the whole-game twins, all
byte-identical, and the view refused none of them. On 282 of those states the deck order would have shown had the moves resolved on the real state. Then every card of the pool, free, in hand on one real board: 953 cards tried, 917
playable, 4,418 moves, 90 ending with an unknown card in hand, none refused, all byte-identical under both decks' order, their hand
and facedown being other cards, and either deck being other cards. **Switching the rule off fails both tests at once**, tried by hand:
`f_handUnitsMe` differs on the first state. The test also resolves on the real state every time and requires differences (44 cards on
deck order, 42 on deck contents, 75 on their facedown cards, 1 on their hand), so it can see what it looks for.

**Could not be made fully true, so it reads as blank:** a card that looks into a deck. "Reveal the top card; if it is a unit..." reads
no, and a search finds nothing. The action token still names the card. Nothing else had to be dropped.

**The old bot leaks: it reads its own next card.** `move_row` resolves on the real state, so a move that draws shows the true top
card's type and cost in `handUnitsMe`, `handSpellsMe`, `affordableMe`, `reactionsReadyMe`, `actionsReadyMe`. Back Off in hand is enough:
`the_old_bots_rows_read_the_real_top_card` holds it. On the one board above, of 917 cards, its rows differ under the deck order for 38 and under
their hand being other cards for 1, a card I did not identify, and never under their facedown cards. `sim/` is frozen and was not changed. **So 50%
against it is against a bot that peeks at the next card when a move draws**, and the labels here were made by that bot, though no input
carries what it saw. How much the peek is worth was not measured.

**The price** (other agents running, so noisy; each pair measured in turn, more than once):

| | Without | With | |
|---|---:|---:|---|
| Logging the old bot's games, 8 threads, `after-rel` | 9.9 games/s | 6.3 games/s | 0.63x |
| Environment alone, random, 512 games | 4,830 decisions/s | 2,500 decisions/s | 0.52x; `observe` 15 to 125 ms a step |
| Network playing, untrained, small, 256 games | 1,296 decisions/s, 8.1 games/s | 772 decisions/s, 5.4 games/s | 0.60x and 0.67x; one busy round left out |
| A forward pass in that | 111 ms | 140 ms | |
| PPO, `local.yaml`, 8 updates | 14.1 s playing + 19.7 s training | 29.0 s + 24.4 s | 1.6x an update |
| Behaviour cloning, 120 minutes | 5.51M decisions | 4.56M decisions | 0.83x |
| Peak GPU: playing, PPO, cloning | 233, 1,448, 1,235 MB | 259, 1,528, 1,309 MB | |
| RAM: PPO process, cloning process (private bytes) | 5.8 GB, 4.6 GB | 6.0 GB, 5.1 GB | one reading each |
| A shard, 1,000 games | 17 MB on disk, 373 MB raw | 37 MB, 720 MB | |
| Arrays, allocated whichever way, per game | 54 KB, up from 15.7 KB | | 4,096 games is 160 MB more |

**Not verified:** a PPO run past 8 updates with it; whether the value head's loss holds with equal decisions; per-matchup rates;
`sampled` play; the `default` preset; `bc-small.yaml`'s `build` to `check` as the default, though `bc-after-on.yaml` ran all of it, and `rb-bc-log
expert` writing after-state, which compiles and has not run. Random agents and one board reach only part of what a card can do.
Every checkpoint from before this is refused, by design.

Both final checkpoints and results: `runs/after/` in the main checkout.

### Before B1

Plan v2.1 (2026-10-30) added B8, the match decisions: which
battlefield to present, whether to go first or second, and sideboarding
between games. Today none of them is made by the bot: training and arena
games use `duelSetup` (random battlefield by seed, first deck seated first),
and only the viewer's match mode (`sim/viewer/match.ts`, for humans and LLMs)
runs best-of-three.

**Hardware on this PC (2026-10-29), against the plan's section 11.3:** 16
logical cores; GPU an NVIDIA GeForce RTX 3050 Ti Laptop (4 GB), PyTorch
2.10 with CUDA 12.8 working; Rust 1.93 and Python 3.13 installed. The plan
budgets an RTX 4080/4090/5090-class card. A 5 to 10M-parameter network fits
in 4 GB, but batched inference for thousands of games and the PPO updates
will be several times slower than the plan's figures, so Phase B will need a
bigger GPU (rented or cloud) or a smaller network and longer runs.

### B8 learning: battlefield, turn order, sideboarding (2026-11-03)

**Built:** `MatchEnv.observe()` and `labels()`, filling the match, sideboard and seen tokens from
the `Match` and its `RevealTracker`, and the arrays of a decision between games (`rb-sim/src/obs/matched.rs`,
`port/OBS.md` "Between games"); `rift.train` over `MatchEnv` (`env.match`), every game opening with a
battlefield and a turn order to choose and `env.bo3_share` of the episodes (0.25) best-of-three with
sideboarding; the match value and opponent's-battlefield heads trained; `env.deck_sampling` (`lists`,
`legends` at `1/legendLists`, `mix` at 50%, the default); `rift.evaluate --match`, the gate; `rift.bftable`
and `rift.sideguide`. `python/rift/README.md`, "Match decisions", says how it works. The observation's schema
did not change, so the warm start loads (`checkpoint.load_network`).

**Decided:**
- **A sideboard exchange is two decisions**, the card to bring in and then what goes out (`side_steps`). 250
  exchanges will not fit 96 action rows, and every flat option is reachable in two steps on every pool list
  (`tests/bo3.rs`); all 10 can come in. A network that never sideboarded, offered 10 cards and "done", would swap at
  random, so `sideDone` starts with a +3 logit, a parameter (`side_done_bias`).
- **Match decisions wait for the match.** A side's battlefields, orders and sideboard steps of an episode are one
  trajectory, rewarded by the match (a single game's own result), critic `match_value`. Their rows are held until it
  ends, then their log-probabilities and values are read again with that window's network (`ppo.refresh_match_rows`),
  since after several updates and other hidden names the ratio would be noise. A small bias, written down in
  `rollout.py`. In-game decisions keep the game value and the game's result, as B5. Advantages are scaled per kind.
- **Their three battlefields are not known** until presented (R488.4.a, R488.5; `Match::view` agrees), so the
  `opp_bf` columns name only what they showed, and the guess head ranges over every battlefield but those they have
  shown and lost. `net.py` had assumed all three were known.
- **`game_number` 0 is a single game.** In a single game's own decisions the match tables are absent, as in
  `VecEnv`, so evaluation and search read a game the same either way.
- In-game, the opponent's champion from the last game is shown between games; `seen` keeps a row per card, the
  latest game it showed in, the most copies in one game.

**No hidden information across a Match** (`tests/obs_hidden.rs`, optimized):

| Check | Coverage |
|---|---|
| Every card row read between games, and in `match`, `sideboard`, `seen` during games, is the seat's own or shown by the other side; `seen` exactly what earlier games revealed | 24 whole Matches, 55 games, 711 decisions between games and 1,400 in games, 0 to 10 swaps a side; 29,707 of their cards that would have been caught |
| The Match twice in step, their list differing in an unused sideboard card / a main deck card never played / a card brought in and never played | 3,135 / 2,266 / 2,693 of the seat's decisions byte-identical, 15 / 13 / 15 of 16 twins reaching game 2, until the card was shown, the match ended, or their moves differed |
| Side a's battlefield and sideboard plan, from side b, before both are in | 10 battlefields, 20 questions after a plan; and the bytes differ once revealed (10) |
| `check_state` and whole-game twins in games 2 and 3, match tables filled | 471 states, 15 twins of each kind |
| Revealed cards, the game, the copies, who won, R488.5, your own plan: each changes the arrays | by hand |

**Five leaks put in on purpose** (their three battlefields; their pick before the reveal; one unshown main card in
`seen`; one sideboard card in `seen`; their plan in `seen`) **each fail at least one of these**, and the clean source
passes. Not covered: a twin stops when their options or moves differ, which payment by hand contents makes common, so a
leak that only shows after that is not reached; random agents and a scripted plan reach only some sideboards.

**The warm start, and a short run.** `runs/bc/run-small/final.pt` on the final rules (made in the main checkout:
policy top-1 84.6% on real choices; 0.505 (0.462, 0.548) and 0.507 (0.472, 0.543) against benchmark-v9 on proper and
exam). Then `runs/match/short.yaml` from it: 512 games, small network with after-state, lr 1e-4, **90 updates**, 9,145
games, 1.47M decisions, 0 engine or agent errors, no game without a winner. It stopped at update 97 on a CUDA "unknown
error" in the optimizer step, after the PC had slept twice during the run; `latest.pt` is update 90. What moved, over updates
1-20 and 81-96:

| | 1-20 | 81-96 |
|---|---:|---:|
| Chose to go first | 0.75 | 0.995 |
| Swaps per sideboard plan | 0.81 | 0.10 |
| Match value accuracy (on the match decisions it is the critic of) | 0.68 | 0.72 |
| Opponent's battlefield, top-1 | 0.07 | 0.35 |
| League: random, greedy, benchmark | 0.90, 0.55, 0.70 | 0.91, 0.69, 0.61 |

**The gate** (`rift.evaluate --match`, greedy, 100 deals each played twice with the deciding side swapped, interval over
pairs; the other side the same network with random battlefields, a random order and no sideboarding):

| Decks | Warm start, match decisions untrained | After 90 updates | Games won, after |
|---|---|---|---:|
| proper | 0.555 (0.496, 0.614) | **0.570 (0.511, 0.629)** | 0.540 |
| exam (no sideboards) | 0.470 (0.413, 0.527) | 0.510 (0.456, 0.564) | 0.511 |
| heldout | 0.530 (0.473, 0.587) | 0.495 (0.432, 0.558) | 0.498 |

**So the gate is not passed.** Proper is above 50% by a hair, with three sets looked at; exam and heldout are level. What
the network learned is mostly "go first", which is right in this pool on average (the first player wins 55-58%), and "do
not sideboard". **The sideboard policy collapsed to no change**: swaps per plan 0.81 to 0.10, and greedy makes none. That is
what the plan warned of: PPO alone sees only the whole plan's result, and random swaps lose. The guide-imitation step it
calls for is not built.

**In-game strength moved more than the match decisions did** (single games through `VecEnv`, 100 pairs, greedy): update 90
against the warm start 0.560 (0.504, 0.616) on proper and 0.605 (0.556, 0.654) on exam; against benchmark-v9's networks
**0.630 (0.567, 0.693) and 0.600 (0.552, 0.648)**, from the warm start's 0.505 and 0.507. That is B5's gate (network alone
beats benchmark-v9) on these 100 pairs, a small sample, and not checked on heldout; the benchmark is the one that peeks at
its next card (After-state inputs).

**Battlefield and order regret** (`rift.bftable`, the network as pilot, proper decks, 10 pairings, **8 games a cell**, so a
cell is about 35 points either way and a maximum over cells is biased high): update 90, battlefield 0.042 against 0.068 for
choosing at random, order 0.067 against 0.135; the warm start 0.059 against 0.060, and 0.105 against 0.112. Small samples.

**The Grove of the God-Willow mirror** (`models/first-player.json`, 20 of 20 for the first player, greedy): on the final
rules, with greedy, 150 games each way, the first player won 58% of the Yi mirror on Grove and Grove, the same as the
deck pair overall (58.4%, 2,700 games). Not reproduced. Star Spring against itself is the steep cell: 69% / 31%.

**The price** (`runs/match/speed*.json`, `speed-ppo.log`; the warm start's data generation running at 8 threads, so noisy):

| | `VecEnv` | `MatchEnv`, singles | `MatchEnv`, a quarter best-of-three |
|---|---:|---:|---:|
| Environment alone, random agent, 256 games, after-state, decisions/s (3 rounds) | 1,559 / 2,283 / 2,482 | 1,242 / 1,462 / 2,324 | 2,000 / 1,462 / 2,221 |
| PPO update, `local.yaml`, fresh network, 5 updates a round, play + train | 39.6 s, 41.2 s | 40.6 s, 43.2 s | 51.2 s, 37.5 s |
| Peak GPU | 1.43 GB | 1.38 GB | 1.61 GB |
| Process private bytes | 5.4 GB | 5.4 GB | 6.7 GB |

So **about 1.04x an update for singles and about 1.1x with best-of-threes**, within the noise of a busy PC, and 200 MB more
GPU. Private bytes grew to 8.4 GB over the short run and stayed there (what part is CUDA's reservation was not traced), with
free RAM down to 250 MB. **It does not fit beside the warm start's training on this PC:** a first try at a run with it going
paged both processes to a standstill, and was stopped.

**Not done, or not verified:**
- **Simulation targets** for the battlefield, order and sideboard heads, and the sideboard policy imitating the guide
  first: not built. PPO alone, and on these numbers it learns the order, a little of the battlefield, and to stop sideboarding.
- `match.policy_weight` 1.0 and the other new settings are untuned. The policy does not read the opponent's-battlefield guess.
- `rift.sideguide` was run once, small (Irelia against Yi, update 90 as pilot, 6 pairs a screen, 24 to confirm): no change
  0.146 over 24 pairs; the best single exchange, Ravenbloom Prefect for Scuttle Crab, 0.188 +- 0.115, a gain of +0.042 +- 0.166,
  that is nothing shown. It was stopped during size 2 after the PC slept, so sizes 2 and up and all-in were not reached. The tool
  runs end to end through size 1; its sample sizes there say nothing about Irelia's sideboard.
- Search does not play matches: `MatchEnv` has no `search`.
- A short run cannot show real strength. 90 updates on one seed say the machinery trains and nothing breaks; the gate's
  intervals are what they are.
- Resume over `MatchEnv` is exact on the CPU (`test_match`); on the GPU it was used twice in this run, not compared.

### B8 foundation (engine and tooling, 2026-10-31)

**Built:** `sim/match-runner.ts`, the viewer's best-of-three rules behind a
`MatchAgent` with `sideboard`, `battlefield` and `order` calls, and `runMatch`. The
viewer now uses that layer (`sim/viewer/match.ts` keeps its ids, host and view).
`RevealTracker` and `seenBefore` keep the cards revealed in each game, by owner,
for the seen-before tokens. `crates/rb-sim/src/bo3.rs` is the Rust port, and
`crates/rb-py/src/match_env.rs` is `MatchEnv`: single games with a battlefield and
turn-order choice, or best-of-three episodes, the match decisions listed like any
other. `npm run bfstats` also gives the first-player win rate. How Python uses it:
`port/SIM.md`. **Not built then:** the learned policy and observations for these decisions
(since built, "B8 learning" above), the simulation targets, generated sideboards for random decks.

| Check against the TypeScript (`tests/bo3.rs`, optimized) | Result |
|---|---|
| Whole Matches from their seeds, with the same seeded agents | 55 agree: 132 games, 19,699 decisions, every state hash, 0 mismatch |
| Every call, view and sideboard option list; winner, revealed cards, legal battlefields | 55 agree |
| The same Matches a question at a time (`Episode`, what `MatchEnv` runs) | 53 agree, end hash included (the 2 with no result are left out) |
| From Python, the same 53 through `MatchEnv` | all agree (129 games) |

The fixture has every sideboard size from 0 to 10 (8 to 20 times each), the champion
changing alone (10) and with its last copy going out (10), 30 matches of 2 games and
23 of 3, 260 battlefield removals, 4 lists with no sideboard, and 2 Matches stopped
by the move limit, at game 1 and at game 2. The test fails if any of that stops
being true. A throw from the engine has no recorded case, only a scripted one on each
side, because no game in the fixture throws.

**Decided, because the rules or the viewer left it open:**

- **A game with no winner** (move limit, no legal moves, an engine error) stops the
  Match with no winner: no game win, no battlefield removed. In the viewer such a game
  stays "playing" for ever. R486.5.a would allow replaying it on the same battlefields;
  nothing does yet.
- **A list with no sideboard** can't change its champion between games, as in the
  viewer, though 403.4.a reads as if it could.
- **Sideboard steps in `MatchEnv`:** a card brought in stays in, and one exchange names
  the new champion if it takes out the last copy. The viewer's swaps can go back and
  forth; every net plan can be reached both ways.
- **What counts as revealed:** in a public zone at a decision, or revealed (R424). A
  card in and out of a public zone within one decision can be missed; a look at a
  facedown card (Scuttle Crab) is not counted.

The Tournament Rules are not in `engine/reference`, so 403.4, 407 and 601.1.c were
read from the viewer's comments, `sim/playtest/PLAYTEST.md` and plan B8, not from their
text. R486 is the older rules file's number; the 2026-10-09 file has it as R488.

**First-player baseline (`npm run bfstats`, greedy against itself, proper decks):**
2,880 games, none without a winner, first player 57% (55-58%). Per deck pair, the
first player's rate averaged over both orders, which takes deck strength out:

| Pair | First player | The first deck wins, going first / second |
|---|---:|---|
| Yi mirror | 63% | |
| Yi, Vex | 60% | 64% / 44% |
| Yi, Kennen | 61% | 79% / 58% |
| Yi, Irelia | 57% | 87% / 73% |
| Vex mirror | 53% | |
| Vex, Kennen | 54% | 71% / 63% |
| Vex, Irelia | 50% | 61% / 61% |
| Kennen mirror | 65% | |
| Kennen, Irelia | 53% | 73% / 67% |
| Irelia mirror | 53% | |

Each is 180 or 360 games. Per battlefield pair it is 20 games a cell, about 22 points
either way, in `models/first-player.json`. Taken together the pairs do differ a little
more than chance (chi-square 167 on 128), and one looks worth a look: in the Yi mirror
with both on Grove of the God-Willow the first player won 20 of 20. This is greedy, not
the bot B8 will train, and it is a baseline, not a finding about the game.

## Phase C: Deck AI

### The events under the bans, and the field from them (2026-12-26)

Runes & Rift's top lists of the four events since the bans are in the pool (`decks/tournament/README.md`, "The events
since"): the Budapest Showdown (545 players) and the Manila Showdown (513), both 2026-11-28 to 29, the online $9K
Anniversary Tournament (171, its top 8), and the Qingdao Regional (1,240, 2026-12-05 to 06). 32 lists, all legal
under the bans. The importer now reads OGS-019 ("Wuju Bladesman - Starter" in the card data) as the engine's Wuju
Bladesman (`NAME_ALIASES`). Runes & Rift had nothing from the North America Regional (2026-12-11 to 13) yet.

- **The pool:** `train` 104 to 132, `heldout` 15 to 19 (25 of the new lists train, 7 held out; `illegal` unchanged at
  107). Adding lists moves the held-out draw: four old held-out lists went to `train`,
  and Diana's Melbourne 1st, which every network up to run 5 trained on, is held out now. Held-out rates from here
  on are not comparable with run 5's, and that list is not unseen by run 5. `rift.repair_pool` was not rerun: the
  new lists hold no banned card, and a rerun would count them in the card weights and change every stand-in.
- **The field after the bans, from real lists:** `python -m rift.bans --since 2026-11-14` (new: `meta.tournament_lists`
  and `observed_shares` take a date) writes `decks/postban-2026-12-26/`: 58 decks, one per Legend, the Legend's best
  list from the events under the bans (Open 26 and the four above) where it has one, else its best list of all (22
  repaired stand-ins). Weights from the 39 field lists under the bans alone: Irelia 13%, Azir, Fiora and Lillia 10%
  each, Nasus 8%, then 5% (Master Yi, Evelynn, Kennen, Vex, Diana, Kha'Zix) and 3% (Sett, Ornn, Kai'Sa, Riven,
  Akali, Rengar, Ezreal); the other 40 Legends weigh 0. Riven, a third of the field before the bans, has one list.
- **The play page's post-ban list** reads the new field (`sim/viewer/server.ts`, `POSTBAN`): the 18 Legends with a
  top list since the bans, by their share until a matrix ranks them. The pilot and finder jobs' default field is the
  new one; `decks/postban-2026-11-23/` stays as the field the checks of November played.
- **The matrix on it (2026-12-28):** the 18 weighted decks, run 5's network piloting both sides, best of three, 16
  seeds a pairing from both seats, 4,896 matches on the old PC's laptop GPU, no engine error, every match finished
  (`decks/postban-2026-12-26/`, `matrix.md`, `nash.md`, `ranking.json`, now the play page's order). Each against the
  others equally: Kai'Sa (Budapest 8th) 74.8%, Fiora (Anniversary 2nd) 73.0%, Vex (Manila 5th) 69.3%, Master Yi
  60.5%, Kha'Zix 58.5%, Evelynn 56.6%, Riven 55.3%, Nasus 53.7%, Azir 51.7%, Kennen 50.2%, Rengar 49.1%, Irelia
  47.8%, Ornn 46.0%, Akali 40.8%, Ezreal 38.1%, Diana 33.1%, Sett 22.1%, Lillia (Budapest 5th) 19.7% (about 4 either
  way). The equilibrium is Vex alone (the resamples give Vex 50%, Fiora 30%). The first player won 58.9% of 12,510
  games.
- **What it says, and the next focus list.** The network disagrees with the events most on Lillia (4 top 8s since
  the bans, last here; before the bans another Lillia list was its best deck at 72%), Diana (2, 33.1%) and Irelia
  (the most played, 47.8%). The new Lillia lists play cards the old pool barely held (Frigid Jewel, Hunker Down, Life
  from Stone, Irelia, Fervent, Consult the Past), none read approximately by the engine, so the likelier gap is the
  network's play. They are run 6's focus list, `decks/focus-2026-12-28/` (once for every 5 points under 50%: Lillia
  6, Diana 3, Irelia 1): the matrix's guess, which the pilot check with run 5 as the base would measure.

### The November bans and the field after them (2026-11-13)

**The real metagame before the bans.** The European Regional Championship (Stuttgart, 2026-11-06 to 08, 315
players): Kennen 1st, 7th and 8th, Riven 2nd, 3rd, 4th and 6th, Kai'Sa 5th (now in the pool, `decks/tournament`).
Riven was 43% of that field by Riot's count, and won the Sacramento and Orlando Showdowns. Community tier lists put
Riven, Kai'Sa and Kennen on top. Our own matrices disagree on two of them: with the third run piloting, Kennen 44.8%
and Kai'Sa 47.2% against the field (`runs/metagame/run3-built`), Jayce first at 69.8%. Either those lists ask for
play the network does not have (Kennen's trash engine, Kai'Sa's spells) or the engine reads a card of theirs
wrongly; worth finding before trusting the matrix on them.

**The bans** (Riot, "Radiance Ban List Updates (Effective November 23, 2026)", announced 2026-11-13): Riven, Broken
Blade; Zhonya's Hourglass; Stellacorn Herder; Nocturne, Horrifying; Rhasa the Sunderer; Brynhir Thundersong;
Dazzling Aurora; Baited Hook; the battlefields Emperor's Dais and Star Spring, in Standard and 2v2. Events before
2026-11-23 play without them (CCS 50K Houston 2026-11-13 to 15, the GenG Showdown in Los Angeles 2026-11-20 to 22);
the North America Regional (Las Vegas, 2026-12-11 to 13) plays with them. From 2027 bans come on the Friday two
weeks before and after each Continental. Every list we hold for Riven, Kennen, Kai'Sa and Jayce plays a banned card;
so does our one Vex list (three Zhonya's Hourglass, 2026-11-14: this line said none before); Volibear, Fiora,
Viktor, Azir, Lillia, Ornn, Diana and Rek'Sai's lists play none.

**What was built.** `rift/bans.py` holds the update (the engine's `BANNED_CARDS` does not: adding it is an oracle
change, and every pool list would turn illegal), repairs a deck by rule, and writes the field after the bans:
`decks/postban-2026-11-23/`, 58 decks, 32 repaired (Riven, The Exile to Riven, Deserter). `rift.deck_search
--exclude` keeps a search inside it. Run 4's machine plays the matrices before and after and four searches after
(above, Phase B).

**The matrices, run 4's final network piloting (2026-11-14).** Best of three, 32 seeds a pairing from both seats,
no engine error (`runs/metagame/run4-pre/`, 25 decks; `run4-post/`, the field after the bans plus the builder's two
legal decks, Fiora #413 and Volibear #532, 27 decks, 22,464 matches). Each deck against the others, equally:

| | Before the bans | | After the bans | |
|---:|---|---:|---|---:|
| 1 | Riven, The Exile | 77.6% | Lillia, Bashful Bloom | 72.4% |
| 2 | Jayce, Defender of Tomorrow | 72.1% | Rek'Sai, Void Burrower | 69.5% |
| 3 | Lillia, Bashful Bloom | 70.6% | Volibear, Relentless Storm | 65.6% |
| 4 | Master Yi, Wuju Bladesman | 64.6% | Master Yi (repaired) | 65.6% |
| 5 | Volibear, Relentless Storm | 63.1% | Kai'Sa (repaired) | 64.8% |
| 6 | Rek'Sai, Void Burrower | 62.8% | Fiora, Grand Duelist | 64.5% |
| 7 | Vex, Gloomist | 60.9% | Volibear, built #532 | 62.7% |
| 8 | Fiora, Grand Duelist | 58.7% | Fiora, built #413 | 62.3% |

About 2 points either way. The equilibrium before: Jayce 52%, Lillia 28%, Riven 20%; after: Fiora 57%, Lillia 39%,
Rek'Sai 4% (the resamples keep Lillia every time, Fiora 68%). Lillia beats Rek'Sai 91 to 9 and Kai'Sa 81 to 19;
her worst are Vex (repaired, 38) and Volibear (45). In a 128-player event drawn from the old field's shares, Lillia makes the
cut 34% and wins 9%; Volibear and Fiora 26 and 24%, both 5%; a deck of no note 6.2% and 0.8%.

What to trust. The builder's two decks are not better than the lists of their Legends (62.7 and 62.3 against
65.6 and 64.5), as before. Repaired Jayce fell from 72% to 10% and repaired Riven from 78% to 44%: a repair by rule
is no answer for a deck built around a banned card, and their places say nothing about those Legends after the
bans. With this network piloting, Kennen rose from 44.8% (run 3) to 54.2% and Kai'Sa from 47.2% to 52.0% before
the bans, which points to the pilot more than the engine for their low places. The field-weighted reports
(`respond-field`, `tournament-field`) keep the old shares, Riven 35%, so they overweigh a repaired Riven no one may
play. `python -m rift.bans rank` writes `decks/postban-2026-11-23/ranking.json`, the play page's order.

Next: the four searches (running), check their winners against their starts in agent games, then decide whether
the engine takes a dated ban list (the training pool after 2026-11-23 needs it).

**The engine takes the update (2026-11-15).** `BANNED_CARDS` holds the ten names in TypeScript and Rust (22 names
now), in force from today rather than 2026-11-23, with no dated list (`mechanic-survey.md`). Every built-in deck that
held one was mended by `bans.repair`'s rule (its sideboard first, then the Legend's most-played legal card in the
112 tournament lists as played; a battlefield, the Legend's most-played legal one): the authored Akali, Rengar,
Diana, Master Yi and Kennen lists (`engine/src/decks/index.ts` says what each lost and gained), `decks/proper`
(Irelia from her sideboard; `yi-bo3.json` from its sideboard, and the built-in Yi the same, so the two stay one list),
six `decks/evolved` lists and the three `decks/exam` decks (one card or battlefield each): **the exam changed, so
the promotion gate's comparison on it starts again.** `decks/meta` (23 lists) and `decks/yasuo` are real or
recorded lists and were left as they are: they are under `illegal` now, and the builder's "meta" field skips them.

**The pool after it** (`rb-deck-pool`): `train` 98 to 27 lists, one per Legend, 11 of them field lists (60 before);
`heldout` 14 to 4; `exam` 3 (repaired); `archive` 57 to 31; `illegal` 0 to 107 (81 tournament lists, 23 `decks/meta`,
3 Piltover Archive Yasuo lists). 31 of 58 Legends have no `train` list, Riven, Kennen, Kai'Sa, Akali, Jayce, Rengar
and both Master Yis among them. Nothing breaks outright, but everything that reads the pool sees less:
`VecEnv(decks="pool")` (`rift.train`) trains on 27 lists; the PPO evaluation's `heldout` is 4 lists; `meta.
tournament_lists` (`--decks tournament`, `deck_search --field tournament` and `--start <Legend>`, the deck finder's
meta islands, `bans.repair`'s weights) knows 27 Legends; the learning builder's `train` targets are 27.

**Decided (2026-11-16): every banned tournament list repaired, as a labelled stand-in.** `python -m rift.repair_pool` writes the 81 to `decks/tournament/repaired/`
(`<id>-repaired.json`: the list's provenance kept, `repaired`, `changes` and `played` naming the list as played),
by `bans.repair`'s rule with the weights of all 112 lists as played, so the 32 also in `decks/postban-2026-11-23/`
get the same repair there; `rb-deck-pool` reads the folder into `train` and `heldout`, `deck_pool.rs` checks a
stand-in keeps its list's tier, and `decklists.test.ts` that every list a ban refused has one in the pool. One repair
rule fix: a banned champion whose replacement the deck already plays three of leaves a slot to fill (community Riven).
The first event under the bans is in too: Runes & Rift Open 26 (2026-11-14, online, 51 players, the update applied
early), 7 of its top 8 (the 5th, Vex, prints 39 cards). **The pool now:** `train` 104 (71 stand-ins, 7 from Open 26, 26
legal as played), `heldout` 15 (10 stand-ins, 5 as played; adding lists moved one), every Legend in `train`.
A stand-in is a rule's guess: Riven and Jayce, built around a banned card, repair badly, and their stand-ins say nothing of what those players will bring.

**Re-recorded** for the new ban list and decks: `port/cards.json`, `rb-sim/data/sim-data.json`, `port/rng-vectors.json`,
`deck-oracle`, `deck-ops`, `fresh-games`, `bo3-matches`, `bots-cases`, `bots-games`, `gumbel-games`, the golden export
and `rb-engine`'s play fixture, and `port/traces` in the worktree (gitignored: the main checkout's need re-recording
once this is merged, or its traces test reads the old decks). Tests that named the old lists or counts follow the new
ones: the Kennen and Master Yi list tests, a legal Kennen list in `sim/decklists.test.ts`, `unreached.test.ts` firing
Akali, Deadly Weapon's move trigger and Disarming Rake (the soak stopped reaching them), `build_space.rs`'s floor of
pool lists (105 to 60; 65 now), `rift.test_bans` (the engine refuses a list played before the bans; an exclusion
the engine does not hold, five cards the Legend's search reaches, is never proposed), `rift.test_deck_search` (Lillia
for Riven, who has no legal list). `search_leak.rs`'s "another seed is another search" now keeps its memory from
the deal: with Yi's second Sabotage its decision is a choice from Vex's revealed hand, and a memory made only at that
step had not seen the reveal, so no world matched the root (with the game's own memory every world does).

### C11. The deck finder (built 2026-11-14; run twice on a rented machine)

**Why.** The four searches after the bans on run 4's machine (`runs/deck-search-4/`, the 25-deck field after the bans,
evenly weighted, run 4's network piloting) found little: Volibear one battlefield (Trifarian War Camp for Forgotten
Monument, 67.5% against 64.4% on 2,000 fresh units); repaired Jayce from about 21% to about 40% in 8 changes, cut off by
its 2.5 hours; Master Yi and Fiora nothing in four steps of 24 single changes each. One change at a time from one
list stalls, and the Legends and fields were chosen by hand. The learning builder's best still trail the real lists
(above). Plan C11 (v2.2) makes a population search the main engine of Phase C.

**Built:** `python/rift/deck_finder.py` (`python/rift/README.md`, "Deck finder"; the plan's C11):
- islands for each Legend (`--meta-islands` from its train-split tournament lists, repaired for `--exclude`;
  `--scratch-islands` from random legal decks, half around two cards its lists seldom play), mutation by
  `deck_search.Proposer` and crossover within a Legend, every deck checked by `validate_deck_json`;
- a ridge-regression ensemble on card counts, battlefields and the Legend as the screen (four made for each played,
  ranked by guess plus spread);
- `deck_search`'s paired units, successive halving inside each island (16, 32, 64 units), the leaders to 128;
- each island's archive of the best deck of each style: mean Energy cost, share of units, interaction copies (spells
  and gear that react, remove, counter, stun or move), each cut at the train lists' tertiles, 27 cells;
- migration every three generations, meta islands in a ring, scratch islands sending to their Legend's meta island
  and never receiving; a nursery for the first four generations, scratch islands playing each other's seeds, then
  their best six graduate to the field;
- new decks: no list of the Legend shares half the deck; their own leaderboard and a place in training;
- epochs: `decks` confirms each Legend's best against its field deck on 500 fresh units (two standard errors) and
  writes `train-decks.txt`; a training run deals them (`builder.found` with `env.deck_sampling.builder`,
  `FoundDecks` in the learning builder's place in `rift.train`); `next --pilot` rebuilds with the trained network,
  confirmed decks replacing their Legend's field deck and the finder's own best taking a quarter of the field;
- `check --pilots`: the best found and new decks, their starts and the field, best of three on fresh units under
  each pilot, ranked by the worst rate, an improvement only if ahead of its start under every pilot;
- `python/rift/cloud/finder-job.sh`: the epochs, the training turns, the check, the push and the stop on a rented
  machine.

**Checked** (`rift.test_deck_finder`, 9 tests, about two minutes with `RB_PY_DLL`): interaction and styles of real
cards, cells at the lists' tertiles, overlap and newness, the surrogate ranking a winning card and unsure of unseen
cards, crossover keeping size, copies and champion; on the engine (the greedy agent piloting, two Legends) two
epochs through the nursery, graduation, migration, a resume that plays nothing again, the close, `next`, the check
under two pilots and the report, with no tournament-based deck ever in a scratch island; and a training run of 8
updates dealing found decks with nothing of a builder learned. `rift.test_deck_search` and `rift.test_bans` still pass.

**Smoke run on this PC** (run 4's network, the field after the bans, Lillia and Volibear, a meta and a scratch island
each, rounds of 4 and 8 units, two generations): 568 games in 4 minutes on the RTX 3050 Ti, no engine error.

**Not built:** a penalty for dead cards (the engine does not report each card's plays); search pilots (`MatchEnv`
does not play them); `finder-job.sh`'s training turns resume after a crash only by running it again.

**The first run (2026-11-14 22:43 to 2026-11-15 08:26 UTC, a rented RTX 5090 in Oregon, about $7).** The 25 Legends
of the field after the bans (`decks/postban-2026-11-23`, the decks `weights.json` gives weight, evenly), a meta and a
scratch island each, two epochs of 8 generations (16 minutes a generation, 22 to 31 games a second, 5,162 decks), a
60-update training turn between them dealing the found decks in a quarter of its games, then the check (best of three,
200 units a deck under the trained network and run 3's). Results in `runs/finder-results` (the `finder-results` branch);
the decks in `decks/found-2026-11-15/`.

- **Confirmed against the Legend's field deck** (single games, 500 fresh units, two standard errors). First epoch:
  Ekko +14.3, Riven +11.4, Kennen +7.8, Diana +7.8, Orianna +6.8, Vex +6.0, Akali +6.0, Yi +5.3. Second, against
  those: Ekko +14.4, Riven +8.9, Pyke +5.9, Rek'Sai +4.6. The repaired decks gained most, as a repair by rule leaves
  them weak; among the strong Legends Vex, Yi and Rek'Sai.
- **The check, by the worse of the two networks:** Vex found 81.0%, Lillia found 76.5%, Fiora found 76.0%, Vex of
  the first epoch 75.5%, Volibear's list 74.2%, Fiora's list 71.8%, Rek'Sai found 70.2%, Lillia's list 68.8%. Lillia
  and Fiora's found decks are their lists with three to five cards changed; Vex's moved its runes to ten Chaos.
- **New decks** (from scratch, under half their Legend's lists' cards): the best, Kai'Sa and Yi builds, 41 to 49%,
  20 to 33 points below their Legend's best, as expected: a tuned list is hard to beat from nothing.
- **Two faults, fixed after it:** the second epoch's field gave its quarter of own decks to the best *new* decks,
  four weak ones (two Lillia), so every rate of the second epoch and the check is several points high (the order
  holds); and the check compared a found deck with its Legend's deck in the current field, for eight Legends already
  the first epoch's find, so its improvement column hid the first epoch's gains. Now the own decks are a Legend's
  best each, and the check measures against the tournament list (`rift.test_deck_finder` covers both).

**The second run (2026-11-15 11:39 to 2026-11-16 00:24 UTC, a rented RTX 5090 in Hungary, about $12).** With the
fixes and a held-out field in the check (`--heldout`): the same field and islands, run 4's network for the first
epoch, a 60-update training turn dealing the found decks (`pilot-1.pt`, on the branch; its greedy rate against the
held-out decks 0.975 before and 0.955 after, no gain), the second epoch with it, then the check under `pilot-1.pt`
and `runs/home/best.pt` (best of three, 200 units a deck, against the field and against 33 lists of Legends outside
it). Results in `runs/finder-results-2` (the `finder-results-2` branch); one deck a Legend in `decks/found-2026-11-16/`.

- **Confirmed** (single games, 500 fresh units, two standard errors). First epoch: Ekko +10.8, Riven +10.2, Diana
  +9.2, Orianna +8.3, Akali +7.0, Kennen +5.8, Rek'Sai +5.5, Volibear +4.8. Second: Viktor +8.1, Jayce +7.4, LeBlanc
  +6.5, Kai'Sa +6.3, Pyke +6.2, Mordekaiser +5.6, Ekko again +4.5.
- **The check, by the worse network:** Vex found 68.0%, Lillia found 66.2%, Vex's list 65.0%, Kai'Sa found 64.2%,
  Kai'Sa's list 63.7%, Volibear found 63.0%. Against its own tournament list only Akali's found deck is ahead under
  both networks (+10.0, +15.8); Vex's (+5.2, +2.8) and Lillia's (+4.5, +7.2) lead short of two standard errors;
  Fiora's is behind (-6.5, -7.8); Kai'Sa's, confirmed in single games, ties her list in best of three.
- **Held-out:** the order holds against decks the search never played (Kai'Sa's list 86.0%, Kai'Sa found 85.8%,
  Lillia's list 84.5%, Volibear's list 84.2%, Lillia found 84.0%), and so does Akali's gain (+7.2, +8.5): the search
  does not overfit its field.
- **New decks:** all 16 behind their Legend's list, by 4 to 43 points. From random decks the scratch islands do not
  reach a tuned list in 16 generations, in either run.

**Against Kai'Sa (2026-11-16, this PC).** Run 4's network piloting both seats, best of three with sideboards, 200
matches a pairing (about 7 points either way), against Kai'Sa's list and the second run's found Kai'Sa: found Lillia
(`decks/found-2026-11-15/found-bashful-bloom-6d558a8e57e797e0.json`) 81.5% and 85.5%, about 70% of its games even
going second; Lillia's list 74.0% and 75.0%; Fiora's found deck and list 59 to 65%, 44% of games going second;
Volibear's list about 60% from either seat; Vex found 50.0% and 62.0%; Rek'Sai's list 52.5% and 48.5%; Rumble 36 to
48%. Run 4's matrix had Rumble at 61% against Kai'Sa on 64 matches; on 200 it does not hold.

**The deck builder in the loop (built 2026-11-17, not yet run on a rented machine).** The learning builder trained
inside PPO (C7b below) never trended up: about 360 decks a 24-hour run, each scored on 64 games (about 12 points
either way) against the training mix, random decks in it. The finder measures some 5,000 decks a run on paired units
against the real field, so the builder now learns from the finder, and the finder proposes from the builder:
- `epoch-<k>/scores.jsonl` (`Finder.write_scores`, every generation and close): each deck the epoch played, its
  units and mean score on each field, pushed by `finder-job.sh`. Both runs so far lost these with their machines;
  only each island's best of each generation (`generations.jsonl`) and the decks (`state.json`) came back.
- `rift.builder_fit` (`python/rift/README.md`): decks compared within one run, epoch and Legend, weight
  `exp(score / 0.05)` over each group's best quarter, every Legend the same total, the pool's train lists 30% of the
  weight; teacher forcing from the warm start; a tenth of the groups held out to measure it.
- `deck_finder --builder`: the builder makes half of each meta island's new decks (`origin: builder`), screened and
  played like the rest; `next --builder` takes a refitted one; the check plays the builder's own greedy deck of each
  Legend against the Legend's tournament list (the C7c test). `finder-job.sh` with `BUILDER` fits after every epoch
  (`builder-<k>.pt`) and with `TRAIN_UPDATES=0` skips the PPO turns, which gained nothing in the second run.
- **First fit, on the two runs' island bests (2026-12-28):** `python -m rift.builder_fit --runs
  ../runs/finder-results,../runs/finder-results-2 --init ../runs/builder/warm/builder.pt --out
  ../runs/builder/finder/builder.pt` on the old PC's laptop GPU, 200 steps in 4 minutes. 632 decks (323 and 309 island
  bests, no `scores.jsonl`), 177 weighted after each group's best quarter, 25 Legends, 10 groups held out, and the
  pool's 132 train lists (28 of them the post-ban lists the warm start never saw). Held-out finder bests 138.9 to
  115.5 nats a deck (-23.4), train lists 133.7 to 117.2 (-16.5): it learned to build what the finder found without
  moving away from real lists. 100 of 100 samples legal. The builder and its `builder-fit.json` are on the
  `builder-fit-1` branch (`runs/builder/finder/`). Whether its decks win more is the finder run's question.
- Checked by `rift.test_builder_fit` (the weights, the reading, a fit that makes the deck that scored well likelier
  than the one that did not) and `rift.test_deck_finder`'s `WithADeckBuilder` (proposals, scores, a fit between two
  epochs, the builder's decks in the check), on the engine with the greedy agent piloting.

**Next:** a finder run with the builder in the loop and no PPO turns (the first fit as `BUILDER`, the two runs'
results as `FIT_RUNS`); the play page's post-ban list to take the found decks; scratch islands that start from better
than random decks.

### C7. Deck search beside the learning builder (built 2026-11-11; not yet run at scale)

`rift/deck_search.py` (`python/rift/README.md`, "Deck search"): from a real list, races one-change neighbours on
paired units against the weighted tournament field, a network piloting every seat, and keeps a change only when
it is ahead by two standard errors on fresh units its screen never used. Why: the learning builder's best decks
tied the tournament lists at best (below), its 64-game scores about 12 points either way against changes worth a
few. A unit (one opponent from the field's weights, one seed, both seat orders) is the same for every deck, so
two decks' difference is measured unit by unit, and each deck's result on each unit is kept, so nothing is played
twice and a stopped search goes on.

**Smoke run on this PC** (Riven from its tournament list, the third run's final network, 6 candidates a step,
screens of 16 and 32 units, 64 to confirm, 2 steps; 1,152 games at 3.3 a second, no engine error): the screens'
best at +0.125 (16 units) and +0.078 (32) were -0.016 (0.046) and -0.023 (0.032) on fresh units, nothing taken:
the winner's curse the confirmation is there for. At the defaults (24 candidates; 32, 64, 128 and 256 units;
1,000 to confirm) a step is about 10,400 games, some 7 minutes at an estimated 25 a second on the 5090 (not yet
measured there), 20 steps about 2.5 hours a Legend. At 1,000 units a confirmation's standard error is about 1.2
points, so a change of about 2.5 points or more is taken.

**Next:** run it on the rented machine for the Legends that matter to the next event (Jayce, Volibear, Riven, Yi,
Fiora), then check each result against its start in agent games, and use what it finds as the learning builder's
targets.

### C7b. Builder in training (built 2026-11-09, first stage; not yet run at scale)

**The third rented run's best built decks against real lists (2026-11-11).** `rift.meta matrix` with the third run's
final network piloting every deck: the 22 tournament lists of the next-event analysis (C5, one a Legend) and the
builder's best 8 (`runs/cloud3/built-decks/`), 8 seeds a pairing, 6,960 games (`runs/metagame/run3-built/`). Each
deck against the 22 lists alone, about 340 games, about 5 points either way:

| Legend | Tournament list | Built |
|---|---:|---:|
| Riven, The Exile | 64.3% | 64.8%, 63.6%, 63.6%, 60.8%, 58.0% |
| Fiora, Grand Duelist | 59.2% | 54.0% |
| Master Yi, Wuju Bladesman | 60.1% | 52.0% |
| Rumble, Mechanized Menace | 53.3% | 51.4% |

The builder's best match the human lists at best, most of them below: their +0.30 to +0.39 in the run were against
the training field (the pool mix and random legal decks, weaker than tournament lists) and the luckiest 8 of 360
noisy scores. The same matrix with this pilot: Jayce first (70.8%), Volibear second (67.0%, 58% with the second
run's pilot), then Riven (64.3%); Diana last (33.9%).


**Built:** plan C7's deck builder learning inside the PPO loop, from how its decks do (`python/rift/builder_train.py`;
`python/rift/README.md`, "Deck builder in training", has how it works, the settings and the log). Off by default:
`env.deck_sampling.builder` is the share of games with a built deck, and at 0 nothing of it runs.

- **Dealing, in Rust** (`rb_sim::deals::Built`, `VecEnv`/`MatchEnv`'s `builder_share`, `set_built`, `built_slots`,
  `restore(..., built=...)`): with that chance a game gives one seat, either one, a deck drawn evenly from the list
  the trainer last gave; the other seat is dealt as always (the pool mix with its random legal decks: the field).
  Its draws are a stream of their own, so the rest of every deal is unchanged, and with a share of 0 or no list
  nothing is drawn. The list changes between updates, so a deal is no longer the seed alone: the trainer keeps each
  game's built deck and `restore` deals it again. A Rust-only addition: the TypeScript oracle and the parity
  fixtures do not deal built decks. Every deck passes `validate_spec` on its way in.
- **The decks:** `builder.decks` (16) at a time, each a Legend drawn evenly, so every Legend is explored, then a
  list sampled from the builder at temperature 1, with a sideboard only where best-of-three is played.
- **The score:** a deck's games count when the live network plays both sides (`league.live_share`), so the pilot
  is the same and the deck is what differs. After `builder.min_games` (64) it is scored: its mean result minus the
  field's in the same seats, the field's being each seat's mean in counted games without a built deck, fading at
  0.999 a game. With `MatchEnv` a game is an episode and its result the episode's (a match, in best-of-three).
- **The update:** every `builder.batch` (16) scored decks, PPO over the decks' build steps: one reward a deck, the
  value head at each step as the baseline, advantages normalized, the clipped ratio against the log-probabilities
  recorded at sampling, an entropy bonus (0.01), and the plan's guard as a KL penalty (0.1) to the warm start, the
  exact KL over each step's legal candidates; the warm start's own loss on train lists can be mixed in
  (`builder.bc`, 0 by default). Its own Adam (3e-5, below), 4 epochs of 4 minibatches stopping early past a KL of 0.02 a step, dropout off.
- **Checkpoints** keep all of it; a deck is its choices and recorded log-probabilities, its steps rebuilt under the
  same Rust masks. Under `ppo.overlap` it is kept as the window not yet trained on began. The share alone of `env`
  may change on resuming, so the builder can join a run later (the plan: "only after the network passes B5's gate").
- **Guards:** the builder starts at a tenth of the games in `configs/cloud-next.yaml`; built decks live in the
  run's `builder/` (`scored.jsonl`, `best/`), never under `decks/`, so never in the pool, the exam or the held-out
  lists; evaluation and the gate deal from their own environments, and `cloud-next.yaml` adds `heldout` to the
  evaluations, which the cloud summary now shows beside proper and exam.
- **Logging:** the share of builder games, decks scored and their mean and best score, the builder's loss (and on
  the whole batch before and after its step), entropy, KL from the warm start (a step and a deck), KL from the
  sampled builder, clip fraction, its time between updates; the best decks as DeckSpec JSON in `builder/best/`; a
  "Deck builder" section in the cloud summary. The job pushes `builder/`.

**Checked** (`rift.test_builder_train`, 18 tests, about a quarter of an hour; `cargo test -p rb-sim --test deals`, 4 new):
- **A share of 0 is the run of before, bit for bit:** two small deterministic runs (`pool` with random decks,
  plain; `MatchEnv` best-of-three, overlapped with proximal clipping) give the digest the code of 262c53c gave on
  this PC (weights, totals, every game's moves, controllers, deals in progress); and the same with every builder
  setting given but the share 0, with nothing of a builder in the log or the checkpoint.
- **Dealing:** in Rust, a share of 0 or no decks deals what the source deals, seed for seed; a share deals about it,
  both seats, every deck evenly, and the other seat keeps the list it would have had; a restored game gets the deck
  it was named whatever the list is now; illegal decks and repeated ids are refused. In Python, through both
  environments: built decks dealt, reported in `info` and finished rows, and restored into the same games.
- **The score** is the result minus the field's in the same seats; games against another pilot and late games are
  not counted.
- **Resume with built decks in progress**, plain and overlapped: the run that stopped at update 4 and resumed ends
  at update 8 as the one that did not stop, play network and builder bit for bit, the builder's decks, scores,
  field, generator and best decks too.
- **Learning:** rebuilt steps are the sampled ones, array for array, and rescore to the recorded log-probabilities;
  a toy reward (a deck's score is its copies of one card) raises that card's copies a deck over 6 updates (an
  untrained small builder, 24 decks an update of the Legend `agonys-embrace`: `seraphic-wyvern` from 0.13 copies a
  deck to 0.83), and each update's loss on its batch is lower after it than before; an update stops past
  `target_kl`; the KL term starts at 0 and grows once the builder moves; the warm start's loss runs.
- Every dealt deck, scored deck and best deck passes `validate_deck_json`.
- The cloud summary's "Deck builder" section and held-out column. The whole Python suite passes on the CPU (216
  tests, 40 minutes, before the `target_kl` test), and so do `rb-py`'s `match_env_test.py` (recorded Matches
  replayed, all agree) and `smoke_test.py`. `cargo test -p rb-sim` passes whole, its TypeScript fixtures (fresh
  games, traces, bots, best-of-three) agreeing: the dealing is a Rust-only addition, and nothing there was re-recorded.

**Smoke run** (`runs/ppo/c7b-smoke`, local): `configs/match-local.yaml` on this PC's RTX 3050 Ti from the cloud
network in `runs/cloud-results` (default preset, after-state), 256 games, best-of-three a quarter, `match.entropy`
0.02, the builder at 0.4 of the episodes with C7a's warm start, 6 decks at a time scored after 3 counted games, a
batch of 6, and the builder's learning rate then 1e-4. 14 updates, then resumed to 16.
- **Dealt and scored:** built decks reach finished games from update 7 (only episodes dealt after the start can hold
  one, and an episode lasts several updates), then 29 to 44% of the games. Six decks were scored by update 13, at
  -0.50 to +0.10 (3 to 5 counted games each: noise), the best a Purifier list with Lucian, Merciless (`builder/best/`).
  Every deck legal.
- **One builder update** (update 13): 324 steps, its loss on the batch 0.007 before and -0.147 after, entropy 2.79
  nats a step, KL from the warm start 4.85 nats a deck, KL from the sampled builder 0.11 a step, **clip fraction
  0.55**. The builder's turn took 3.8 s with the update, at most 1.1 s without, against 25 to 100 s an update.
- **Resumed** at update 14 with built decks in games in progress, on the GPU, and went on.
- **Late games:** with 3 games to a score and many games of a deck in flight, 36 games had ended after their deck was
  scored by update 16. At 64 games, a tenth of the episodes and 16 decks, more like a quarter of a deck's games will
  end after it is scored; they still train the pilot.
- **The step size was too big,** so I measured it: one update on noise (16 decks of C7a's warm start scored as a
  64-game win rate's noise around 0, two orders each) moves the builder 3.0 nats a deck from where it was, KL 0.053 a
  step, clipping 46% at 1e-4; 0.6 nats, 0.012 and 18% at 3e-5; 0.13 nats, 0.003 and 3% at 1e-5. The default is now
  **3e-5**, with `builder.target_kl` 0.02 as a guard that 3e-5 does not reach on noise.
- **Not the builder's, seen on the way** (for `cloud-next.yaml`): from that network at `ppo.lr` 1e-4, the match rows'
  KL grew from 1e-11 to 1.4e6 within 14 updates despite `match.entropy` 0.02, and the game rows' `approx_kl` rose to
  0.06 to 0.09 with a clip fraction of 0.14 to 0.16. This PC's process sat at 6 to 9 GB of private bytes, as in B8's
  runs here, and an update in which a second torch process ran took half an hour of paging.

**Not measured:** whether the builder finds decks that beat the field, and whether the pilot's exam and held-out
results hold with built decks dealt (C7b's done-when); what 64 games a deck is worth against the noise (about 12
points either way); the cost on the 5090.

**Next:** the deck league with the Nash mix (C5's `metagame.py` has the solver): opponents' decks from the
equilibrium over the hall of fame and the builder's best, and the field summary fed to the builder from it; style
targets with rewards per style; the surrogate (C4); then the Legend chosen by the builder, games against snapshots
counted with a baseline per pilot, refreshing the card vectors as the play network's encoder moves, and the hall of
fame's entry rule (several pilot snapshots, C3).

### C7a. Builder warm start (2026-11-09)

**Built:** plan C7's learned deck builder, taught the tournament lists, and its tools: `python -m rift.builder
warmstart|sample|evaluate` (`python/rift/builder.py`, `builder_eval.py`), with its legality in Rust
(`rb_sim::build_space`, exposed as `rb_py.BuildSpace`). `python/rift/README.md`, "Deck builder (plan C7a)", has
how it works and the commands. Not built: C7b, dealing its decks in PPO games and learning from their results.

- **What it builds:** a whole registration for a Legend, one decision at a time: the champion (whose copy goes
  into the main deck at once), the main deck one copy at a time to 40, how many of the 12 runes are the first
  domain's, three battlefields, and a sideboard of up to 10 copies ending in "stop". One copy per step, not a card
  with a count: every step is the same kind of choice, the state is a multiset (so C10's "complete my deck" can
  start from any partial list), and a list's log-probability is a sum over steps.
- **Legal by construction:** every step's options come from Rust. `BuildSpace` holds a Legend's eligible
  champions, cards and battlefields and, from the copies so far, which cards may take one more copy (copies of a
  name, Unique, Spiderling, the three Signature cards, main deck and sideboard counted together, 40 and 10) and
  which battlefields are left. `rb-sim/tests/build_space.rs` holds those masks to `validate_spec` itself, asked
  about the list with each card added (the builder page's `blockedCards`), on random partial lists of all 58
  Legends. Every sampled list also goes through `validate_deck_json`. Python holds no deck rule.
- **Card knowledge:** the card vectors are the play network's card encoder (name, stats, tags and the effect
  transformer over the ability tree), read from `runs/cloud-results/network.pt` (the cloud run's update 344) and
  frozen. Some of that checkpoint's card rows differ from today's, for cards fixed after it was trained, which
  `checkpoint.py` allows: the encoder reads today's rows. Without a checkpoint it falls back to a fresh encoder
  taught the play network's side task.
- **The network:** 0.57M trainable parameters: a projection of the card vectors; a 2-layer transformer over a
  context token (Legend, style target, field summary, phase, progress, rune split) and one token per card held and
  per battlefield; and a pointer over the candidates' keys (a card at the count it already has, through an MLP; a
  rune split with the main deck's power-pip share of the first domain; "stop"), one query per phase. A value head
  for C7b, untrained.

**The warm start** (`runs/builder/warm/`, local): the 92 train lists only, of 58 Legends (Riven 22, Kennen 6,
Kai'Sa 5, Akali 3, Rengar and Jayce 2, the other 52 one each). The 13 held-out and 3 exam lists are never read.
Each epoch shows every list in fresh random orders of its main deck, battlefields and sideboard, and half the style
dimensions as the list's own. 10 lists (two each of Riven, Kennen, Kai'Sa and Akali, one each of Rengar and Jayce:
the held-out split's shape, another list of a Legend still trained on) chose the epoch count over an 80-epoch
cosine schedule: 164.4 nats a list at epoch 4, 126.0 at epoch 24 (2.86 a step: main deck 119.6, champion 0.02,
runes 1.24, battlefields 5.11; sideboard 35.8 apart), then flat (126.0 again at 76) while the training loss kept
falling. It then trained from scratch on all 92 for 24 epochs: 2.55 nats a step. **4.3 minutes on this PC's RTX
3050**, both fits. On the CPU a step is about 20 times slower; a whole warm start there was not timed.

A sweep on an earlier validation split (11 lists, 6 of them Riven, 60 epochs, before the rune feature) found
nothing that matters: the default 117.8 nats a list, label smoothing 0.1 119.2, no per-card residual 116.7,
dropout 0.3 and weight decay 0.1 117.7, those with smoothing and no residual 118.4, width 64 and one layer 118.9,
learning rate 3e-4 117.6, **a fresh card encoder instead of the play network's 118.6**. The residual is now off
by default; smoothing stays an option. The rune feature took the runes' validation from 2.2 nats (uniform over 13
is 2.56) to 1.2.

**Measured** (`python -m rift.builder evaluate`, `runs/builder/warm/eval.md`, 4.9 minutes):

| Gate | Builder | Reference |
|---|---|---|
| Sampled decks legal (`validate_spec`), 32 for each of the 58 Legends | **1,856 of 1,856** | |
| Held-out lists, log-likelihood a list (no sideboard) | **-55.8 nats** | random legal decks of the same Legends -298.6; the same lists under a uniform choice among legal options -148.1 |
| Held-out list more likely than each of its Legend's random legal decks | **52 of 52 pairs** | |
| Main-deck copies shared with the Legend's nearest train list, out of 40 | **31.3** (33.4 at temperature 0.7) | random legal decks 2.7 |
| The same with the Legend's held-out list (13 Legends) | **26.5** (27.8 at 0.7) | random legal decks 2.6 |
| Champion one of the real lists', battlefields shared | 0.98, 0.72 | random 0.46, 0.05 |
| Play: 8 Legends, a built deck and a real list of each, 8 games each against the same pool list, `greedy` both seats | **128 games, all won by someone, no engine or agent errors**; built decks won 30 of 64 | the Legends' real lists won 28 of 64 |

| Lists | Builder | Uniform over legal choices | Champion | Main deck | Runes | Battlefields | Sideboard |
|---|---:|---:|---:|---:|---:|---:|---:|
| Held out (13) | -55.8 | -148.1 | -0.02 | -50.2 | -0.77 | -4.81 | -34.1 |
| Random legal decks, same Legends (52) | -298.6 | -139.3 | -3.01 | -271.5 | -3.12 | -20.97 | - |
| Train (92) | -21.0 | -147.2 | -0.02 | -19.0 | -0.75 | -1.27 | -7.9 |
| Exam (3) | -285.5 | -139.4 | -2.86 | -260.5 | -2.29 | -19.87 | - |

A list's likelihood sums over every order of its copies; `builder_eval.py` estimates it by importance sampling over
12 random orders (a lower bound in expectation, exact for a builder indifferent to order, which random-order
training teaches), and sums the battlefields' six orders exactly. Twelve held-out lists score -19 to -88. The
thirteenth, Vex's community list, scores -180.6, below the uniform policy: the builder learned Vex's one train
list, a tournament list, and the community list shares only 9 of its 40 copies with what it builds. The exam lists
score like random decks, which they are (`npm run exam-decks` draws them with `randomDeck`).

**Example decks** (`python -m rift.builder sample`; the nearest real list in brackets):
- **Riven, The Exile** at temperature 0.7: champion Riven, Broken Blade; calm 5, chaos 7; Emperor's Dais, Star
  Spring, Rakelstake; 3 Defy, 2 Gust, 2 Battle Preparations, 3 Bedeviling Stranger, 3 Discipline, 2 Rebuke, 3
  Scuttle Crab, 1 Switcheroo, 2 Tideturner, 3 Zhonya's Hourglass, 3 Blade of the Exile, 3 Reckless Innovator, 1
  Star-Crossed, 1 Riven, 3 Stellacorn Herder, 2 Blitzcrank, Impassive, 3 Astral Heron (37 of 40 with the LDXP
  Sacramento winner; runes and battlefields are that list's). A second sample shares 39.
- **Kai'Sa, Daughter of the Void** at 0.7: Kai'Sa, Survivor; fury 7, mind 5; Rockfall Path, Frozen Fortress, Void
  Gate; 3 Hextech Ray, 3 Stupefy, 3 Falling Star, 3 Plundering Poro, 3 Temporal Breach, 3 Bilgewater Tracker, 3
  Lecturing Yordle, 3 Noxus Hopeful, 3 Brynhir Thundersong, 3 Thousand-Tailed Watcher, 2 The Empyrean, 2 Time Warp
  and the rest (35 and 36 of 40 with the 401 Games 3rd place list, which plays Watchful Sentry where these play
  Shock Blast or a third Hextech Ray).
- **Vex, Gloomist** at 0.7: Vex, Apathetic (3 copies, as its list); calm 5, chaos 7 and its list's three
  battlefields; Defy, Steel Paws, Mutated Mouser, Zhonya's, Boots of Swiftness, Sneaky Deckhand, Tornado Warrior,
  Astral Heron as its 401 Games list, plus a few calm and chaos cards the Riven lists play (Reckless Innovator,
  Tideturner, Stellacorn Herder): 30 to 34 of 40.

Judgment: **sensible, and close to the lists it learned.** Champions, rune splits and battlefields are the real
lists'; curves and card counts look like real decks (3-ofs of the core, 1-2 of flex cards); at temperature 1 a few
odd singles appear (a Blossoming Dreamroot in a Vex list). It is a reproducer, as C7a asks: samples of one Legend
share 28.4 of 40 copies with each other at temperature 1 (32.7 at 0.7), and a Legend with one train list gets that
list with variations. Finding new decks is C7b's job.

**What the warm start does not do:**
- **The play network's card knowledge did not measurably help.** Against a fresh encoder: 117.8 against 118.6 nats
  on the validation lists (above), and on 12 lists whose Legend has no other train list, left out so the Legend is
  unseen: 190.9 against 188.4 (uniform 237.7), each at its best epoch, 4 and 8. On unseen Legends both get worse with
  training, past uniform by epochs 40 and 52, as they learn lists by heart. Every Legend in today's pool has a train
  list, so this matters for new sets (C8), not for these numbers. The shared encoder is kept for C7b, where the
  play network and the builder learn from the same games.
- **The style input does not steer yet.** Shown the list's own style half the time, the builder learned to ignore
  it, because the Legend and the cards so far say the same: Riven's samples average 2.75 energy asked for nothing,
  2.4 or 3.6 (2.75, 2.77), and 0.48 to 0.49 units asked for 0.4 or 0.75. C7's style-conditioned rewards have to
  teach it.
- **The field input is a placeholder:** the share-weighted card vectors of the field's Legends, through a
  projection that starts at zero, so it changes nothing until C7b trains it (a test checks this).
- The value head is untrained. The play check used the `greedy` agent, not the network. Archive elites (plan C7) do
  not exist yet (C4), so only tournament lists taught it.

**Checked:** `cargo test -p rb-sim --test build_space` (3 tests, 23 seconds in a debug build): the masks against
`validate_spec` (all of one Legend's cards at five points of a build, and 10 refused and 10 allowed cards at random
at five points for each of the other 57 Legends), 174 random builds under the masks legal, and all 165 pool lists
(92 train, 13 held out, 3 exam, 57 archive) buildable step by step under them. `python -m unittest
rift.test_builder` (11 tests, one to two and a half minutes on the CPU, as busy as the PC is): at main and sideboard steps of sampled
builds the open candidates are exactly what `validate_spec` accepts one more copy of; sampled decks of all 58
Legends are legal, with 40 cards, 12 runes, 3 battlefields and at most 10 in the sideboard; every train, held-out
and exam list can be taught (each real choice open at its step); a built list reads like a tournament file and
deals into a `VecEnv`; a seed repeats a sample and a training run; the log-probability recorded while sampling is
what rescoring the steps gives (what C7b's PPO update relies on); a field changes nothing until trained, and a style
keeps decks legal; the warm start lowers its loss on a tiny run; save and load. TypeScript's `validateSpec` was not
run on built decks (this worktree has no `node_modules`); Rust's `validate_spec`, which `rb-sim/tests/deck.rs`
holds to it, passes them.

**What C7b needs next** (built since, apart from the field summary, the style rewards and refreshing the card vectors:
C7b above) (the README has the interface): a way to deal fresh lists into a running `VecEnv` (a
`DeckSource` is fixed when the environment is made); a batch of games per built deck and its reward (win rate
minus the field's); the PPO update over `Built.steps` with `Builder.step_log_probs` and the value head as baseline,
plus some of the warm start's loss or a KL penalty to this builder so it stays near real decks; style targets with
rewards per style, and the field summary from C5's equilibrium; and refreshing the card vectors when the play
network's encoder moves.

### C5. Metagame analysis (2026-11-05)

**Built:** `python -m rift.meta matrix|nash|respond|tournament` (`python/rift/meta.py`, the arithmetic in
`metagame.py`), on the Rust engine through `MatchEnv`. `python/rift/README.md`, "Metagame", says how each works.

| Command | What |
|---|---|
| `matrix` | Every deck against every other on the same seeds, each seed twice with the decks swapping sides; single games (the screen) or best-of-three matches (the confirmation); Wilson's 95% intervals over games. A folder per run, a line a game in each worker's own file, so it resumes; worker processes; `matrix.json` and `matrix.md` |
| `nash` | The deck-choice game as a symmetric zero-sum game, solved by linear programming (the simplex method in NumPy, Bland's rule), then again on 200 resamples of the games, a seed at a time |
| `respond` | Each deck's expected win rate against a field of shares (`uniform`, `nash`, `observed` from the tournaments, a file), with an interval from the cells' noise |
| `tournament` | Swiss rounds and a top cut, best of three, by Monte Carlo: each deck's chance to make the cut and to win when one player brings it, intervals over resampled matrices, repeatable by seed |

**The pilot is benchmark-v9's networks with no search (`policy@`), on both sides of every game. It is not the
trained network the plan wants, and every number below describes this pilot's metagame.** Every network checkpoint
(B4's warm start, B8's update 90) is refused since the observation gained `AbilityResolved` ("Activated abilities use
the chain"), network plus search (B6) does not play through `MatchEnv`, and Gumbel search is about 90 times slower.
So the strongest pilot that runs is the one B4's warm start measured level with (50.5%, 46.2 to 54.8). It was fitted
to the rules before the chain change. As a Rust agent it presents a battlefield and chooses the order at random and
never sideboards, so these best-of-threes have R488.5's battlefields and the loser's order choice made at random, and
no sideboarding. A network checkpoint trained on today's observation plays all three itself (`--pilot <file>.pt`);
B4's rerun of 2026-11-06 is one, level with this pilot, and C5 has not been run with it.

**The field:** one list per Legend from `decks/tournament`, 58 lists, each its Legend's best by the folder's README
(the same picks as its coverage table). Six are tier 2 (community lists), and many tier 1 lists are from small events.

**The screen**, single games: 1,653 pairings, 32 seeds each, so 64 games a pairing and 105,792 games, in 95 minutes
on 4 workers (18.6 games a second, the Python tests running for 6 of those minutes). **No engine errors and no game
without a winner.** The first player won 54.0% (53.7 to 54.3), 14.8 turns a game. A cell's interval is about 11 points
either way. Each deck against the other 57, each equally (`runs/metagame/pool-games/matrix.md`, local):

| | Deck | Win rate | 95% |  | Deck | Win rate | 95% |
|---:|---|---:|---:|---:|---|---:|---:|
| 1 | Rumble, Mechanized Menace | 74.7% | 73.4 to 76.0 | 12 | Riven, The Exile | 66.4% | 65.0 to 67.8 |
| 2 | Vex, Gloomist | 74.3% | 72.9 to 75.6 | 20 | Kennen, Heart of the Tempest | 59.7% | 58.3 to 61.2 |
| 3 | Volibear, Relentless Storm | 73.2% | 71.8 to 74.5 | 43 | Irelia, Blade Dancer | 41.3% | 39.8 to 42.7 |
| 4 | Fiora, Grand Duelist | 72.7% | 71.3 to 74.0 | 54 | Garen, Might of Demacia | 22.0% | 20.9 to 23.2 |
| 5 | Evelynn, Agony's Embrace | 71.6% | 70.2 to 72.9 | 55 | Pyke, Bloodharbor Ripper | 21.5% | 20.3 to 22.7 |
| 6 | Jhin, Virtuoso | 68.7% | 67.3 to 70.1 | 56 | Poppy, Keeper of the Hammer | 12.9% | 11.8 to 13.9 |
| 7 | Master Yi, Wuju Master | 68.6% | 67.2 to 70.0 | 57 | Sivir, Battle Mistress | 2.8% | 2.2 to 3.5 |
| 8 | Kai'Sa, Daughter of the Void | 68.6% | 67.2 to 69.9 | 58 | Jayce, Defender of Tomorrow | 1.9% | 1.3 to 2.6 |

Vex's 57 pairings: above 50% in 56, the interval wholly above 50% in 48, wholly below in none; its lowest are Riven
48% (37 to 60), Rumble 52% (40 to 63) and Fiora 55% (43 to 66). Rumble: above 50% in 54, wholly above in 46, below in
none. Riven, the Legend with 18 of the pool's 56 field lists: wholly below 50% in 3, among them Fiora 25% (16 to 37) and
Rumble 36% (25 to 48).

**The equilibrium of the single-game matrix:** Vex 0.818, Rumble 0.091, Riven 0.091; the other 55 have no weight.
**It is not stable.** Over 200 resamples the mix held 1 to 5 decks (3 in 115 of them, 1 in 35, 2 in 27, 5 in 20):

| Deck | Weight | Resampled mean | Middle 95% | Has weight | Against the mix |
|---|---:|---:|---:|---:|---:|
| Vex, Gloomist | 0.818 | 0.541 | 0 to 1 | 94% | 50.0% +- 1.5 |
| Rumble, Mechanized Menace | 0.091 | 0.180 | 0 to 0.752 | 48% | 50.0% +- 9.8 |
| Riven, The Exile | 0.091 | 0.033 | 0 to 0.231 | 22% | 50.0% +- 9.8 |
| Fiora, Grand Duelist | 0 | 0.174 | 0 to 0.643 | 63% | 48.9% +- 9.8 |
| Ivern, Green Father | 0 | 0.020 | 0 to 0.177 | 16% | 37.2% +- 9.4 |
| Volibear, Relentless Storm | 0 | 0.023 | 0 to 0.304 | 12% | 40.9% +- 9.6 |

No other deck had weight in a tenth of the resamples. So: Vex nearly always, and some of Rumble, Fiora and Riven;
which of those three, and how much, these 64 games a pairing cannot say.

**The confirmation**, best of three, on the twelve decks the screen put first (the six above and the next six by the
screen's average): 66 pairings, 48 seeds, 96 matches a pairing, 6,336 matches and 15,799 games, no errors and no match
without a winner. It was stopped by the PC overnight at 4,449 matches and resumed. The first player won 59.4% (58.6 to
60.2) of these games: the loser of a game chooses the order at random here, and these decks are closer to each other.
Each against the other eleven equally (`runs/metagame/top12-bo3/matrix.md`):

| Deck | Matches won | 95% | Single games, the same eleven | Their `p^2 (3 - 2p)` |
|---|---:|---:|---:|---:|
| Vex, Gloomist | 65.0% | 62.2 to 67.8 | 60.7% | 65.4% |
| Fiora, Grand Duelist | 62.6% | 59.8 to 65.4 | 58.7% | 62.3% |
| Rumble, Mechanized Menace | 61.6% | 58.7 to 64.4 | 56.0% | 58.8% |
| Volibear, Relentless Storm | 55.2% | 52.4 to 58.0 | 55.4% | 57.5% |
| Master Yi, Wuju Master | 51.9% | 49.0 to 54.8 | 50.3% | 50.4% |
| Ivern, Green Father | 51.4% | 48.5 to 54.3 | 51.7% | 52.4% |
| Evelynn, Agony's Embrace | 45.6% | 42.7 to 48.4 | 48.3% | 47.5% |
| Riven, The Exile | 44.3% | 41.4 to 47.2 | 45.9% | 44.2% |
| Draven, Glorious Executioner | 43.7% | 40.8 to 46.5 | 42.9% | 39.6% |
| Jhin, Virtuoso | 41.1% | 38.3 to 43.9 | 42.3% | 39.3% |
| Kai'Sa, Daughter of the Void | 39.4% | 36.5 to 42.2 | 43.5% | 40.7% |
| Akali, Rogue Assassin | 38.4% | 35.5 to 41.2 | 44.5% | 41.9% |

Treating a match as three independent games predicts each deck's match rate to within 4.1 points here (Draven), inside or near
the intervals, so the tournaments' conversion for the pairings not played as matches is not far off with this pilot.
With match decisions made at random that is what one would expect; a pilot that chooses them may differ.

Vex won more than half its matches against all eleven, the interval wholly above half against eight; Rumble 55%
(45 to 65), Fiora 53% (43 to 63) and Ivern 54% (44 to 64) are the three that are not. Riven against Vex moved from 52%
in single games to 38% (28 to 47) in matches, where `p^2 (3 - 2p)` says 53%, though the single games' interval
(37 to 60) is wide. **The best-of-three equilibrium of these twelve** is Vex alone; over 200 resamples Vex had weight
in 82%, Fiora 36%, Rumble 30%, Ivern 18%, the rest under a tenth. Against Vex alone, Fiora wins 46.9% +- 9.8, Ivern
45.8% +- 9.8, Rumble 44.8% +- 9.8.

**Against the field the tournaments showed** (`respond --field observed`: each Legend's share of the pool's 56 field
lists, Riven 32%, Kennen 11%, Akali and Kai'Sa 7%, Rengar 5%, 18 others at 2 to 4%), single games: Fiora 69.2% (65.2 to
73.1), Rumble 67.9% (63.7 to 72.1), Vex 64.4% (60.1 to 68.7), Volibear 63.8% (59.5 to 68.1), Ivern 62.6% (58.3 to
66.9), Evelynn 60.2% (55.9 to 64.6); Riven itself 55.7% (53.6 to 57.8). The top five's intervals overlap, so this does
not order them.

**Tournaments:** 64 players, 6 Swiss rounds, a top 8, best of three: the twelve decks' 66 pairings as played in
matches, every other pairing from single games by `p^2 (3 - 2p)`. One player brings the deck and the other 63 draw
theirs from the field; 2,000 events a deck, seed 1; intervals the middle 95% over 40 resampled matrices of 250 events a
deck each (which alone put about 4 points either way on a 12.5% chance). A player of no particular deck makes the cut
12.5% of the time and wins 1.6%. `runs/metagame/tournament-*.md` have every deck.

| Field | Deck | Makes the cut | 95% | Wins | 95% |
|---|---|---:|---:|---:|---:|
| Observed (Riven 32%) | Fiora, Grand Duelist | 54.4% | 46.7 to 60.0 | 16.6% | 13.6 to 23.2 |
| | Rumble, Mechanized Menace | 44.8% | 35.9 to 53.6 | 10.9% | 6.4 to 16.0 |
| | Vex, Gloomist | 42.6% | 34.8 to 56.0 | 11.1% | 6.4 to 17.3 |
| | Volibear, Relentless Storm | 34.5% | 25.9 to 39.8 | 6.0% | 3.6 to 10.4 |
| | Master Yi, Wuju Bladesman | 23.8% | 14.6 to 34.5 | 3.5% | 0.8 to 6.8 |
| | Riven, The Exile | 16.0% | 10.8 to 21.6 | 0.8% | 0.4 to 3.6 |
| The equilibrium (Vex 82%) | Vex, Gloomist | 13.9% | 10.4 to 19.2 | 2.0% | 0.4 to 3.6 |
| | Fiora, Grand Duelist | 11.6% | 7.2 to 18.9 | 0.9% | 0.0 to 3.3 |
| | Rumble, Mechanized Menace | 9.3% | 3.6 to 19.6 | 0.8% | 0.0 to 2.8 |
| | Ivern, Green Father | 8.8% | 4.0 to 13.3 | 0.8% | 0.0 to 2.0 |

Against the observed field, Fiora, Rumble and Vex each made the cut at over three times the base rate in this pilot's
games; their three intervals overlap, so this does not order them. Against the equilibrium no deck's
interval is clear of the base rate, which is what an equilibrium means. In the observed field Riven, a third of the
players, won 27.7% of the events the field won.

**The near-zero lists look pilot-limited, not shown to be engine gaps.** Jayce (1.9%), Sivir (2.8%) and Poppy (12.9%)
are all Dazzling Aurora ramp lists (Aurora at 9 Energy, Elder Dragon, Catalyst of Aeons, Mobilize). In one traced game
(Jayce against Vex, seed 424242) the pilot readied Vex's own exhausted Legend with Jayce's "ready something besides me"
and never cast Aurora, losing 0 to 8 in 10 turns. benchmark-v9 never trained on Radiance lists. One game proves nothing
about the engine; the survey's Aurora entries (recycling in revealed order, the banish errata) are the known
approximations. A network trained on the pool (C3's deck-general pilot) is the way to tell.

**Checked** (`rift.test_meta`, 26 tests, a few seconds): the solver on rock-paper-scissors (a third each), with a
dominated fourth deck (exactly no weight), on a pure equilibrium, an uneven cycle (1/4, 1/2, 1/4), a 2 by 2 game that is
not symmetric (3/7, 4/7, worth 1/7), and on random matrices up to 60 decks (nothing wins over a half against the mix);
regret matching agreeing; Wilson by hand and its coverage (93 to 98% on 4,000 draws); resampling keeping each cell's
seeds and repeating under a seed; best of three from games; tournaments repeating under a seed, even decks making the cut
at the cut's share, a deck winning every match winning every event (64, 63 and 10 players), each event one winner inside
its cut; the README's order of a Legend's lists; and a real matrix through `rb_py` that resumes, plays the same games
over one worker or two, refuses other decks, and plays best of three.

**Not done or not verified:**
- **The pilot.** Everything here is benchmark-v9's metagame. C3's checks (several pilots, older opponents) are not run,
  and a deck strong only against this pilot's blind spots would look strong here.
- 64 games a pairing are a screen: the equilibrium's weights move with the noise, as the table shows. More seeds
  extend the same run (`--seeds 64`).
- Best of three was played only among twelve decks; the tournaments use `p^2 (3 - 2p)` from single games for every
  other pairing.
- No sideboarding and random match decisions, as above.
- Not built: decks searched against a field (C5.3's second half, C4's job), tech cards (C5.4), and Riftbound's
  tiebreakers past opponents' match-win rate.

### C10a and C10b. The deck builder page and its first jobs (2026-10-31)

Built on the TypeScript engine. Open `/builder` in the viewer (`npm run viewer`,
or `PORT=5288 npm run viewer:fast`), from "Deck Builder" on the main menu or the
dev tools' tab.

**C10a, the page** (`sim/viewer/builder.html`, `builder.js`, `builder.css`):
- Choose a Legend, then see its pool (`eligibleMain`, as `npm run cards` reports
  it) with filters for domain, type, cost, keyword and text.
- Build the whole registration: champion, 40 cards, 12 runes, 3 battlefields, a
  sideboard of up to 10, and Neeko's chosen legends when the list holds Neeko.
- Legality is live and server-side (`sim/viewer/builder-rules.ts`): every edit
  goes through `validateSpec`, and a card's Main or Side button greys out when
  `validateSpec` says one more copy breaks a new rule. Between-games exchanges
  go through `sideboarded()`. The page holds no rule of its own. The curve and
  the domain, power and rune splits are counted on the server too.
- Import and export `DeckSpec` JSON. Save to `decks/custom/` only when legal,
  because the other tools read that folder as real decks; an unfinished deck
  stays in the browser's storage. Load any deck under `decks/`.
- "Test it": a background job against the proper decks, `decks/meta` or picked
  lists, with the greedy or tree search pilot. It shows progress and reports
  win rate with 95% intervals per opponent and overall, with links to replays.
  The first 10 games per opponent keep their moves, to bound the file size. Runs
  are in `runs/builder-*/`, and show on the Runs tab.

**C10b, the jobs** (`sim/viewer/jobs.ts`, one at a time, stoppable, remembered
across a server restart):
- "Build for me": `evolve`, seeded from `randomDeck`.
- "Complete my deck": keeps locked cards (optionally champion, runes and
  battlefields), seeds from the draft through `completeDeck`, and evolves the rest.
- "Deck doctor": `coach`. Its first round needs at least 2 games per opponent per
  change, and a deck has thousands of one-step changes, so the job screens a
  random sample that fits the budget and says how many it tried.
- Must-include and must-exclude apply to all three, and impossible ones are
  refused before the job starts.
- Each saves a legal deck and its report to `decks/built/`.

`evolve` and `coach` moved into `sim/builder/` as library functions with
constraints, progress and stopping, and `sim/cli/evolve.ts` and `coach.ts` call
them, so the command line and the page run the same search. Measured on this PC
with the greedy pilot on the proper decks: about 2.7 games a second, so a Quick
build (704 games) took 4.4 minutes.

**Rough, and said so on the page and in each report:** verdicts use today's
pilots. The sideboard a build returns is the cards that nearly made the deck,
untested. There are no sideboard packages, guide, or best-of-three numbers yet
(B8, C4). Not built: pasted text decklists, a collection constraint, a style
constraint, "Sideboard for me" (C10c).

`validateSpec` gained two checks the page exposed: a main-deck entry must be a
main-deck card and a battlefield entry a battlefield (hand-edited JSON could name
anything). A blank champion now reads `championNotInMain` rather than
`unknownCard:`, so an unfinished deck gets its other errors too.

### The rest of Phase C

C5's tools are built (above); the rest is not started. Plan v2.1 (2026-10-30) added C10, the deck builder: a whole
registration from a Legend (champion, 40 cards, runes, battlefields, 10-card
sideboard and its guide) with the evidence for each choice. C10c, the full
builder, needs the Rust engine, the network pilot and C4.

Plan v2.1 also moved the deck builder into training (C7): once the play
network passes B5's gate, a share of training games use the builder's fresh
decks, the builder learns from their results, and opponents' decks come from
a league of decks with a Nash metagame mix (PSRO applied to decks). Today's
training (`exit.ts`, `ci.ts`) only draws from fixed lists or `randomDeck`.

## Errata and FAQ audit (2026-10-31)

Bans confirmed against the Rules Hub. Errata audited card by card (`engine/reference/errata-audit.md`).
Radiance, Vendetta and part of the Unleashed and Spiritforged FAQs checked and fixed in both engines.
Play triggers now wait for the spell to resolve (R420.4.a), which changes games: fixtures re-recorded.
Parity after merging main: golden 3575, traces 30, states 2832, fuzz 500, all 0 mismatch. Stale until re-recorded: `rb-sim/tests/gumbel-games.jsonl` (`port/SIM.md`, hours in TypeScript), so `gumbel_games_agree_with_typescript` fails. The effect vocabulary changed, so saved checkpoints fail `python/rift/checkpoint.py`'s identity check.

