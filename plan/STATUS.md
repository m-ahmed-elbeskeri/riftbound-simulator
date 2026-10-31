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

**Parity on everything recorded:**

| Check | Result |
|---|---|
| Golden scenarios from the engine tests | 3,360 pass, 0 unported, 0 mismatch |
| Whole games, every decision's state hash and legal list | 30 pass (4,763 decisions), 0 mismatch |
| Recorded states, hash with layer-derived values | 2,643 pass, 0 mismatch |
| Fresh fuzz games (a third random legal decks, a third greedy, a third random play) | 1,000 pass (161,564 decisions), 0 mismatch |

The plan asks for zero mismatches over 10M+ fuzzed games before Phase B
trains for real. The limit is recording them: the TypeScript makes about 7
games/s on this PC, so that is weeks of machine time. To extend the fuzz:
`npx tsx sim/cli/trace-check.ts --games 200 --from 0 --seed 50000 --out runs/fuzz/t0 --keep true`,
then `rb-diff traces --dir runs/fuzz/t0 --jobs 8`.



### A7. Speed (started 2026-10-30)

Same 30 recorded games, one core, nothing hashed (`rb-bench`,
`sim/cli/bench-replay.ts`):

| Engine | Decisions/s | Note |
|---|---:|---|
| TypeScript | 290 | the baseline |
| Rust, straight port | 9 | every clone deep-copied every card's abilities; no layer memo |
| + copy-on-write fields (`Shared<T>`) | 196 | |
| + layer memo keyed by field identity | 265 | key wider than TypeScript's, so a hit equals computing afresh |
| + legality probe (`tasks::Probing`), shared characteristics | 475 | `legal_actions` skips the task queue, which never decides acceptance |

Each step is rechecked against the recordings. The plan's target is 1,000
random games/s per core; today's 468 decisions/s is about 3 games/s. Cost is
now spread across deep clones of effects and abilities, string ids, and
`compute_characteristics`. Direct legal-move generation (A3's design) is still
open: `legal_actions` tries 76 candidates per decision.

Build notes for this low-memory PC are in `port/PORT-LOG.md`. Suspected
TypeScript bugs found while porting are in `port/MISMATCHES.md` (24 so far);
the Rust copies the TypeScript as written until a person decides.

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

- **Layer memo blind spot** (`port/DETERMINISM.md` section 2): the memo in
  `layers.ts` is keyed on `INPUTS`, which omit `facedown` and
  `facedownExtra`, though `layers.ts:2750` and `2783` read them. No path
  returns a stale value today (every facedown change also replaces
  `players`), so it does not affect any trace. Adding both to `INPUTS` is a
  one-line engine change and was left alone because A1 changes no engine
  code.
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

Not started. Plan v2.1 (2026-10-30) added B8, the match decisions: which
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

## Phase C: Deck AI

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

Not started. Plan v2.1 (2026-10-30) added C10, the deck builder: a whole
registration from a Legend (champion, 40 cards, runes, battlefields, 10-card
sideboard and its guide) with the evidence for each choice. C10c, the full
builder, needs the Rust engine, the network pilot and C4.

Plan v2.1 also moved the deck builder into training (C7): once the play
network passes B5's gate, a share of training games use the builder's fresh
decks, the builder learns from their results, and opponents' decks come from
a league of decks with a Nash metagame mix (PSRO applied to decks). Today's
training (`exit.ts`, `ci.ts`) only draws from fixed lists or `randomDeck`.
