# v2 plan: status

Where each milestone of `plan/PLAN.md` stands. Newest first within a phase.
Where this file and the plan disagree, this file is the measured one.

## Phase A: Rust engine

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

Not started.
