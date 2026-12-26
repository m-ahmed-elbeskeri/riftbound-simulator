# Riftbound AI: Best-in-Class Plan (v2: Rust first, with deck building)

*How to take `riftbound-simulator` to the level of the #1 Pokémon Showdown bots (mikumiku37 and Jaxcalibur), and beyond them into deck building. Version 2, 29 October 2026; v2.1, 30 October 2026.*

> Saved as given on 2026-10-29. Progress, measured numbers and corrections to
> this document are in `plan/STATUS.md`, which wins where the two disagree.

**What changed in v2.1 (30 October 2026):**
- The bot also learns the **match decisions** around each game: **which battlefield to present**, **whether to go first or second**, and **how to sideboard** between games of a best-of-three. They get their own section, [B8](#b8-match-decisions-battlefield-turn-order-sideboarding), and the network, deck AI, milestones and risks are updated to match. Sideboard plans range from no change to all 10 cards in.
- The **deck builder trains inside the main training loop** ([C7](#c7-deck-building-inside-training)): a share of training games use its fresh decks, it learns from their results, and opponents' decks come from a league of decks with a Nash metagame mix. The pilot and the decks improve together.
- The network **reads each card's effect**, not just its name and stats: the ability data the engine runs on is encoded into every card token, and Legends, champions, battlefields and abilities on the chain get tokens of their own (B3).
- Phase C ends in a **proper deck builder** ([C10](#c10-the-deck-builder)): it builds a complete registration from a Legend (champion, 40 cards, runes, battlefields, sideboard and its guide) with the evidence for each choice, and has its own page in the viewer.

**What changed from v1:**
- The **Rust engine comes first**, ported with AI agents and checked move by move against your TypeScript engine.
- **Deck building is a full pillar** of the plan, not an add-on.
- The play network is now **deck-conditioned**, so it can pilot any deck the deck builder invents.

---

## Contents

1. [Summary](#1-summary)
2. [Background: the bots that reached #1](#2-background-the-bots-that-reached-1)
3. [Where your simulator stands today](#3-where-your-simulator-stands-today)
4. [The gap, side by side](#4-the-gap-side-by-side)
5. [How the pieces fit together](#5-how-the-pieces-fit-together)
6. [Phase A: The Rust engine (AI-assisted port)](#6-phase-a-the-rust-engine-ai-assisted-port)
7. [Phase B: The play AI](#7-phase-b-the-play-ai)
8. [Phase C: The deck-building AI](#8-phase-c-the-deck-building-ai)
9. [Reusing what you already have](#9-reusing-what-you-already-have)
10. [Milestones and go/no-go gates](#10-milestones-and-gono-go-gates)
11. [Compute budget](#11-compute-budget)
12. [Risks and how to handle them](#12-risks-and-how-to-handle-them)
13. [Glossary](#13-glossary)
14. [Sources](#14-sources)

---

## 1. Summary

The strongest Pokémon bots of 2026 share one recipe: a **very fast, exact simulator**, a **small transformer network**, **self-play PPO over hundreds of millions of games without search**, and **search added only at play time**.

Your project has the hard part most people lack: a rules engine covering all six Riftbound sets with 3,981 passing tests. Its weakness is speed (about 4 random games per second per core) and a training loop that has stalled at a 50% win rate against its own champion.

The plan has three phases:

| Phase | Goal | Key idea |
|---|---|---|
| **A. Rust engine** | 250×+ faster games with identical rules | AI agents port the engine module by module. Every move is checked against the TypeScript engine (differential testing). Card abilities are already data, so the **cards export as JSON** and only the interpreter needs porting. |
| **B. Play AI** | A bot that plays any deck at expert level, and makes the match decisions around the games | Deck-conditioned transformer → warm start from your champion → PPO self-play with a league → play-time search. Battlefield, turn order and sideboarding are learned in best-of-three episodes, with simulation targets (B8). |
| **C. Deck AI** | Find the best decks, explain the metagame, prepare for tournaments, and build any deck you ask for | Use the play AI as pilot for quality-diversity search (MAP-Elites) with a learned surrogate model, plus metagame analysis (matchup matrix, equilibrium, best response). It co-evolves with the play AI. It ends in a deck builder with its own page (C10). |

**Order:** A → B → C, with C's simpler tools (your existing `evolve` and `coach`) switched onto the new engine and pilot as soon as each is ready. *(v2.1)* B and C do not run one after the other: once the play network passes its first gate (B5), the deck builder trains inside the same loop (C7), so the pilot and the decks improve together.

---

## 2. Background: the bots that reached #1

### 2.1 mikumiku37 (VGC doubles, October 2026)

- **Result:** #1 on the *[Gen 9] Champions VGC 2026 Reg M-C* ladder on 1 October 2026, at 1857 Elo, 81.2% GXE, 1775 ± 25 Glicko. Built by Shao.
- **Network:** a transformer of about 8.7M parameters, trained from scratch.
  - It sees only its own side's game state plus static data. No damage calculator, usage stats or speed resolver.
  - Doubles actions are chosen in sequence (slot 2 conditioned on slot 1), with legality masks and targets.
- **Training:**
  - PPO self-play, **no human replays**, **reward only at game end**.
  - About half of games are against the current policy. The rest are against past snapshots, weighted toward those it still loses to (PFSP).
  - About 1,260 public tournament teams.
  - **Rust simulator**: about 7,000 random battles/s per core, roughly 650× faster than Showdown.
  - 8,192 battles in parallel, 32 steps per update.
  - **48.3 hours on one RTX 5090**, about **330 million games**. The PPO update took ~70% of wall time.
- **Search (play time only):**
  - One turn of look-ahead in 16 sampled worlds.
  - A top-8 × top-8 payoff table per world, solved with **regret matching**.
  - Chance handled by several RNG seeds per cell. 4 seeds caused odd plays; 16 is used now; 64–128 is thought better.
  - Deeper endgame search gave no significant gain.
- **Results:** network alone peaked at 1747. With search it went 248–110 (69.3%) and reached #1 in game 358. The author says the network is not saturated.
- **Does not build teams.** It plays a rotation of tournament teams.

### 2.2 Jaxcalibur (Random Battles, August 2026)

- **Result:** peak 2557 Elo, 95.3 GXE (6–27 August 2026). Top of the ladder about 20% of the time; 68% wins against top players. The previous best bot (Foul Play) peaked around 2341. One human did slightly better over the same period.
- **Network:** an 8.5M-parameter non-causal transformer with pre-RMSNorm and mixture-of-experts layers.
  - **Inputs:** battlefield, active Pokémon, candidate moves, both teams (opponent masked until revealed), the **last 16 events**, matchup tokens.
  - **Outputs:** actions, win probability, the opponent's next action, and the opponent's hidden items, abilities, moves and Tera types.
- **Training:**
  - PPO + GAE, reward 1/0, undiscounted.
  - Entropy regularisation plus a pull toward uniform.
  - Auxiliary losses; **no search in training**.
  - ~1 week on one H100, ~100M games, with the engine rewritten in JAX for the GPU.
- **Search:**
  - A pUCT tree for simultaneous moves.
  - Re-simulated rollouts with different seeds; a hash table with HP grouped into 10 buckets.
  - Depth 4, 20,480 rollouts over **32 worlds**.
  - **Opponent search cut off after a "surprising" action** (under 65% predicted), to avoid leaking hidden information.
  - Search adds **~100–150 Elo**. Most strength is the network.
- **Does not build teams.** Random Battles only.

### 2.3 Deck building research in other card games

Neither Pokémon bot builds teams, but deck building has been studied in Hearthstone:

- **MAP-Elites with Sliding Boundaries (Fontaine et al., GECCO 2019):** a **quality-diversity** algorithm that evolves a whole *map* of strong decks across play-style dimensions, rather than a single "best" deck. It was used both to find good decks and to help rebalance the game.
- **Deep Surrogate Assisted MAP-Elites, DSA-ME (Zhang et al., 2022):** adds a **neural network that predicts how a deck will perform**, trained online. MAP-Elites searches the cheap predictor; only promising decks are verified in the real simulator; the predictor retrains on the results. It needed far fewer expensive simulations, and the code is public (EvoStone2).

Phase C builds on both.

### 2.4 Earlier Pokémon approaches (for comparison)

| Approach | Example | Level reached |
|---|---|---|
| Hand-written rules + search | Foul Play | ~2341 Elo, Random Battles |
| LLM + minimax | PokéChamp (2025) | projected 1300–1500 Elo |
| Offline RL on human replays | Metamon | 83rd percentile |
| **Massive PPO self-play + play-time search** | **Jaxcalibur, mikumiku37** | **#1 on the ladder** |

---

## 3. Where your simulator stands today

*From the project files in `riftbound-simulator`, read 29 October 2026.*

### 3.1 Strengths

- **Rules engine:** vendored from nwc232/RiftboundPlayer (MIT). It models priority, the chain, showdowns, combat, triggers, layers and replacements, and cites rule numbers in code.
- **Card abilities are data, not code.** Card files (e.g. `engine/src/decks/body-rad.ts`) build abilities from helpers in `builders.ts` (`activated`, `passive`, `dealDamage`, `seq`, `ifThen`…). One interpreter executes them, and game state is JSON-serialisable by design. **This is what makes a Rust port practical:** cards can be exported to JSON and loaded by Rust.
- **Card pool:** `runs/card-todo/STATUS.md` reports every card from all six sets implemented and reviewed clause by clause, including Radiance's 166 cards. The exception is **RAD-044**, which was missing from both public sources. Latest checks: engine 3,981/3,981 tests, simulator 101/101, soak games clean. *(The main README still says "94 cards". Update it.)*
- **Size of the engine:**
  - ~1.5 MB of core TypeScript in `engine/src/*.ts` (`abilities.ts` alone ~556 KB);
  - ~0.75 MB of card definitions in `engine/src/decks/`;
  - several MB of tests.
- **AI:**
  - entity-transformer networks;
  - Gumbel/tree search that re-deals hidden cards;
  - expert iteration with a statistical promotion gate (`gate.ts`);
  - expert games in training;
  - an Elo ladder with paired deals.
- **Deck tools:** `evolve` (genetic algorithm over legal lists, same-seed fair comparison, re-test of top decks), `coach` (tries every single swap, rune split and battlefield), and `insights` (per-card impact like 17lands' GIH WR).
- **Extras:** viewer and replays, play-vs-bot, playtest and mirror-match setup, LLM-vs-LLM matches with a playbook, GitHub Actions training.

### 3.2 Current results

**Difficulty ladder (29 Sept 2026, random = 1000):**

| Agent | Elo |
|---|---:|
| Gumbel, 96 simulations | 1610 |
| Gumbel, 96 sims, **cheating** (sees hidden cards) | 1596 |
| Gumbel, 40 simulations | 1592 |
| Greedy | 1455 |
| Greedy, temperature 0.08 | 1170 |
| Random | 1000 |

**Recent training:**
- `exit-v9` gen 1: promoted at 177/306 (57.8%).
- `loop-5`: **300 games in 3h 21m on 6 workers**. Value net 91.9%, policy net 74.1%. Expert-move match fell from 59.4% to 54.5%. Then it **exited with an error (`exit -1`) in the arena step**.
- `cand5` arena: **163/324 (50.3%, 95% CI 45–56%)**, no improvement.

### 3.3 What this means

1. **Training has plateaued**, and more search or even cheating doesn't help. **The network is the ceiling.**
2. **The network is starved of data** at ~1.5 games a minute.
3. **Only three decks** are trained on.
4. **Deck tools are limited by the pilot.** `evolve` and `coach` use greedy or slow search pilots, so their deck rankings are only as good as those pilots.

### 3.4 Open rules question

The README lists **"Units skip the chain"** (R354: played units and gear should go on the chain so opponents can respond). **Confirm whether it's fixed before porting.** If not, fix it in TypeScript first, so the Rust port copies the correct behaviour.

---

## 4. The gap, side by side

| | mikumiku37 | Jaxcalibur | Your simulator now |
|---|---|---|---|
| Simulator | Rust, ~7,000 games/s/core | JAX on GPU | TypeScript, ~4 random games/s/core |
| Games trained | ~330M | ~100M | a few thousand |
| Training method | PPO, no search | PPO, no search | expert iteration, search every move |
| Opponents | 50% self / 50% past (PFSP) | self-play | self + 1–2 older |
| Decks/teams | ~1,260 tournament teams | random teams | 3 decks |
| Network | 8.7M transformer | 8.5M transformer | similar ✓ |
| Hidden-info predictions | — | yes | no |
| Play-time search | 1-turn, 16 worlds, regret matching | depth-4 pUCT, 32 worlds | Gumbel / tree ✓ |
| Rule accuracy | high | high | high ✓ |
| **Deck building** | none | none | GA + coach, weak pilots |
| **Match decisions** (battlefield, turn order, sideboard) | none learned (fixed team rotation) | none (random teams) | none in bot games: random battlefield, fixed seats, no best-of-three; humans and LLMs make them in the viewer's match mode |

---

## 5. How the pieces fit together

```
                 ┌───────────────────────────────────────────┐
                 │  TypeScript engine  (source of truth)     │
                 │  rules + 3,981 tests + card data           │
                 └───────────────┬───────────────────────────┘
                                 │ differential tests (every move)
                                 ▼
┌───────────────────────────────────────────────────────────────────┐
│ PHASE A   Rust engine  rb-*                                        │
│   card JSON loader · rules · effect interpreter · legal moves      │
│   bindings:  Python (PyO3)   Node (napi-rs)   browser (WASM, later)│
└───────┬───────────────────────────────┬───────────────────────────┘
        │ thousands of games at once    │ same engine for your
        ▼                               ▼ existing tools/viewer
┌────────────────────────────┐   ┌──────────────────────────────────┐
│ PHASE B  Play AI           │   │ PHASE C  Deck AI                 │
│  deck-conditioned net      │◄─►│  pilot = play AI                 │
│  warm start → PPO + league │   │  coach / evolve → MAP-Elites     │
│  → play-time search        │   │  + surrogate model (DSA-ME)      │
│                            │   │  metagame: matchups, equilibrium,│
│                            │   │  best response, tournament sims  │
└────────────────────────────┘   └──────────────────────────────────┘
        ▲                                  │
        └──── the deck builder trains in the same loop; its decks are dealt in training (C7)
```

---

## 6. Phase A: The Rust engine (AI-assisted port)

**Goal:** a Rust engine that produces **exactly the same game** as the TypeScript engine for every seed and action, at **≥1,000 random games per second per core**.

**Why AI agents make this realistic:** you already ran a multi-agent workflow for cards (`runs/card-todo/BRIEF.md`, `ENGINE-LOG.md`, review briefs). Porting is a well-specified task with an automatic referee: the TypeScript engine. Agents are good at "make this match exactly"; the differential harness catches what they get wrong.

**The rule that makes it safe:** the TypeScript engine and its tests are the **oracle**. Agents may never edit the oracle to make Rust pass. A mismatch means Rust is wrong, unless a human confirms a TypeScript bug, which is then fixed in **both** engines with a test.

### A0. Prepare (1–3 days)

1. **Fix the `loop-5` crash** (arena step, `exit -1`) and add a test.
2. **Benchmark the TypeScript engine:** random vs random, 1,000 games, logging off. Record games/s/core and decisions/s/core. This is the baseline Rust must beat.
3. **Freeze a benchmark bot:** copy `models/current` (Gumbel, 96 sims) to `models/benchmark-v9`.
4. **Resolve R354** (section 3.4) in TypeScript first.
5. **Update the README** card count.
6. **Commit everything.** `STATUS.md` notes "Nothing committed". The port needs a fixed, versioned oracle. Tag it, e.g. `oracle-v1`.

### A1. Build the referee first (1 week)

Before any Rust code, make the TypeScript engine produce **traces** Rust can be checked against.

**1. Canonical state summary.** A function that turns `GameState` into a stable form: every zone in order, each card's id, owner, controller, location, might (printed and current), damage, exhausted, buffs, keywords, temporary effects, facedown status; scores, rune pools, chain items, showdown state, phase, priority, turn, RNG state. Hash it (e.g. 64-bit) for quick comparison, and keep the full form for showing differences.

**2. Legal-move summary.** The sorted list of legal actions at each decision, in a canonical form.

**3. Trace recorder.** For a seed and two decks, play a game (random or agent moves) and record:
`seed, decks, [ (action, state-hash-after, legal-moves-hash-after) … ]`, plus the full state every N moves.

**4. Scenario export from the tests.** Wrap the test fixtures (`engine/tests/fixtures.ts`) so every test that builds a state and applies actions also writes a **golden scenario** file: initial state (JSON) + actions + expected final state. This turns your 3,981 tests into Rust tests **without porting them by hand**.

**5. Exact RNG.** `sim/rng.ts` uses mulberry32 (`Math.imul`, unsigned shifts, divide by 2³²) plus `shuffle`, `pick` and `mix`. Port these **bit for bit** (`wrapping_mul`, `u32` arithmetic, the same float division), and make sure the engine itself uses the same RNG stream in the same order. Shuffles must match exactly or every trace diverges at turn 1.

**6. Determinism audit.** List everywhere the TypeScript engine's result depends on iteration order: object key order, `Map`/`Set` insertion order, sort comparators. Rust must reproduce the same order (use `Vec` or `IndexMap`, and stable sorts with the same comparator).

### A2. Cards and types as data (1–2 weeks)

1. **Export the card pool.** A script that loads `COLLECTION` and the built-in decks and writes `cards.json`. Abilities are already plain objects, and the existing round-trip test already checks they survive JSON.
2. **Audit for special cases.** Search the engine for card names or ids mentioned in engine code (hard-coded behaviour outside the data). Each one is either moved into data or listed in `PORT-SPECIAL-CASES.md` for hand-porting.
3. **Rust types for the vocabulary.** The `Ability`, `Effect`, `Cost`, `TargetFilter`, `Condition` and related TypeScript types become Rust `enum`s/`struct`s with `serde`, using tagged unions to match the JSON shapes (`"kind": "activated"` → `Ability::Activated {…}`). Options:
   - generate a JSON Schema from the TypeScript types and generate Rust from it (e.g. with `typify`), then tidy by hand; or
   - have an agent write the types, with a test that **every card in `cards.json` deserialises and re-serialises identically**.
4. **Compile at load time.** Convert the JSON into a fast internal form: card names → integer ids; strings interned; filters pre-resolved.

**Done when:** all ~1,400 printings load in Rust and round-trip exactly.

### A3. Rust architecture

Suggested workspace (`riftbound-rs/`):

| Crate | Contents |
|---|---|
| `rb-data` | card JSON types, loading, compiling to internal ids |
| `rb-core` | `GameState`, zones, cards, players, RNG, events (as enums) |
| `rb-rules` | turn structure, channel/draw, costs and rune payment, play, chain and priority, showdowns, combat, scoring, concede, match (Bo3) |
| `rb-effects` | the ability interpreter (`execute`), conditions, triggers, replacements, layers, restrictions, tokens, hidden/facedown |
| `rb-legal` | legal-move generation (generated directly, not "try everything"), automatic rune payment from `moves.ts` |
| `rb-diff` | differential harness: replays TypeScript traces and golden scenarios, reports the first mismatch with a readable diff |
| `rb-bench` | speed benchmarks |
| `rb-py` | Python module (PyO3): vectorised games, observations as numpy arrays |
| `rb-node` | Node module (napi-rs), so your existing `arena`, `evolve`, `coach` and viewer can run on Rust |
| `rb-wasm` | *(later)* browser build, if you want the UI on the Rust engine |

**Design for speed from day one:**
- Cards as small structs in `Vec`s, indexed by `u16`/`u32`; no `HashMap` lookups in hot paths.
- **Cheap copying:** state should be a few KB and copy quickly (important for search).
- **No strings in hot paths.** Events are enums; text is generated only on request (viewer/debug).
- `smallvec` for short lists (targets, keywords).
- Legal moves generated directly by rules, with `applyAction`-style full checking only in debug builds or the diff harness.
- One `Rng` per game inside the state, exactly as in TypeScript.

**Correctness first, speed second:** the first version can be straightforward. Optimise only after it matches (A6).

### A4. Port order

Port in dependency order so each layer can be tested before the next:

| Order | TypeScript files (`engine/src/`) | Rust | Parallelisable? |
|---|---|---|---|
| 1 | `state.ts`, `zones.ts`, `tokens.ts`, RNG | `rb-core` | no |
| 2 | `turn.ts`, `channel.ts`, `draw.ts`, `trash.ts`, `scoring.ts`, `concede.ts`, `match.ts`, `modes-of-play.ts` | `rb-rules` (turn flow) | partly |
| 3 | `cost.ts`, `costing.ts`, `pay-now.ts` + `sim/moves.ts` payment | `rb-rules` (costs) | yes, with step 2 |
| 4 | `play.ts`, `enter.ts`, `leave.ts`, `chain.ts`, `tasks.ts`, `decisions.ts` | `rb-rules` (playing and the chain) | no |
| 5 | `combat.ts`, `showdown.ts`, `mighty.ts` | `rb-rules` (combat) | yes |
| 6 | `abilities.ts` (`execute`), `builders.ts` semantics, `conditions.ts` | `rb-effects` | **yes, split by effect kind** |
| 7 | `triggers.ts`, `events.ts` | `rb-effects` | partly |
| 8 | `layers.ts`, `restrictions.ts` | `rb-effects` | no (subtle) |
| 9 | `replacements.ts` | `rb-effects` | no (subtle) |
| 10 | `hidden.ts`, `show-off.ts` | `rb-effects` | yes |
| 11 | `legal.ts`, `actions.ts` | `rb-legal` | no |
| 12 | special cases from A2 | wherever they belong | yes |

**Test at each step:** golden scenarios that only touch ported parts must pass before moving on. Mark each scenario with the mechanics it uses, so you can run "everything that only needs steps 1–5".

### A5. The agent workflow

Reuse the shape of your card workflow.

**Files:**
- `port/BRIEF.md`: conventions for all porting agents (below).
- `port/modules/<n>-<name>.md`: one brief per module: TypeScript files, Rust target, the golden scenarios it must pass, and its dependencies.
- `port/PORT-LOG.md`: agents **claim** a module or shared type before editing, and record decisions.
- `port/MISMATCHES.md`: open differences found by the harness, each with the seed, the action and the first differing field.

**Rules for porting agents:**
1. **Port behaviour, not intent.** Copy what the TypeScript code *does*, including odd orderings. Don't "fix" anything while porting.
2. **Never edit the oracle** (`engine/`, its tests, the traces or the golden scenarios). A suspected TypeScript bug goes in `MISMATCHES.md` for a human.
3. **Never weaken a test** or add tolerances to the diff harness.
4. **Cite the rule number** in comments, as the TypeScript engine does.
5. **Keep shared files small and additive.** Re-read before editing; never revert another agent's work.
6. **Finish with:** `cargo test`, the module's golden scenarios, and the full diff suite for everything ported so far.

**Review agents:** after a module passes, a separate agent reads the Rust and TypeScript side by side (like your clause-by-clause card reviews), looking for untested paths: branches no scenario reaches. Each one gets a new scenario, exported from TypeScript.

**Human checkpoints:** after steps 4 (the chain), 8 (layers) and 11 (legal moves), play a few games through `rb-node` in your viewer and check them yourself.

### A6. Parity burn-down (2+ weeks, overlapping)

Once everything is ported:

1. **Fuzz with random games.** Random legal decks for every legend, random moves, millions of games, comparing the state hash and legal-move hash after **every** action.
2. **Fuzz with agent games.** Greedy and the current champion produce more realistic positions than random play.
3. **Triage each mismatch:** shrink it to the shortest action sequence that reproduces it, export it as a golden scenario, fix Rust (or both engines if TypeScript was wrong), and re-run.
4. **Track the mismatch rate** per million games. The target is **zero** across 10M+ games before Phase B uses the engine for real training.
5. **Keep the diff suite in CI forever.** Every rules change goes into TypeScript first (with tests), then Rust, and CI proves they still agree.

### A7. Speed (after parity)

1. Profile Rust with random play.
2. The usual wins: avoid allocation per action, compute layers incrementally rather than from scratch, cache legal moves until something changes, and make copying cheap.
3. **Target ≥1,000 random games/s per core**, and re-measure with the network in the loop (Phase B).
4. Re-run the full diff suite after every optimisation.

### A8. Switch-over

1. **`rb-node`:** add an `--engine rust` flag to `arena`, `ladder`, `evolve`, `coach`, `play` and the viewer. Your existing tools get faster immediately, before any new AI exists.
2. **`rb-py`:** the vectorised environment for Phase B.
3. **Keep TypeScript as the oracle** and as the UI engine until the WASM build exists (optional).
4. **New cards from now on:** implement in TypeScript with tests (your current workflow), export to JSON, and add any new effect kinds to Rust with golden scenarios.

**Rough time for Phase A with AI agents:** 4–10 weeks. Most of it is the parity burn-down, not the initial port. The hard modules are layers, replacements and the chain.

---

## 7. Phase B: The play AI

### B1. Fix the deck pool for training

- Collect **20–40 real tournament decklists** across all legends (Piltover Archive tournament decks, `decks/meta`, `decks/proper`).
- Split into a **training pool** (grows over time, including Phase C's decks) and a fixed **exam set** for the promotion gate (`decks/exam`).
- Record each deck's legend. Legends are public, so the bot can use them to guess the opponent's list.

### B2. Thousands of games at once

- A vectorised environment in `rb-py` holding **4,096–8,192 games**, stepped together on CPU threads.
- Each step: collect all games awaiting a decision, **batch the observations**, run **one GPU forward pass**, return actions.
- Finished games restart with fresh decks and seeds. Each game knows which opponent (current network or snapshot) controls each seat.

### B3. The network: deck-conditioned

Start from `python/entity_net.py`.

**After-state (2026-11-01):** each action also reads the position it leads to, resolved on a state where what the seat cannot read is blank (`port/OBS.md`, `plan/STATUS.md` "After-state inputs"). On by default.

**Inputs: one token per thing, from the player's own seat only:**

| Token | Contents |
|---|---|
| **Your decklist** *(new)* | One token per distinct card in your deck, with copies in total and **copies still in the deck**. This is what lets one network play *any* deck, which Phase C needs. |
| **Card tokens** | Every card you can see: your hand, both boards, battlefields, trashes, revealed opponent cards, the chain. Each has a learned card-name embedding plus card stats (cost, might, domain, type, keywords, tags) plus *(v2.1)* the **effect encoding** of its abilities (below) plus state (owner, zone, location, current might, damage, exhausted, buffs, temporary effects, facedown). |
| **Hidden-card tokens** | Opponent hand and facedown cards: a "hidden" marker and only public facts (location, turns held). |
| **Battlefield tokens** | Identity, *(v2.1)* its effect encoding (battlefields have abilities), controller, contesting players, showdown state. |
| **Legend tokens** *(v2.1)* | Each player's Legend as a card token of its own (today's entity network already does this, with name, exhausted and empowered): its effect encoding, ready or exhausted, empowered, and what it has done this turn. A Legend's ability shapes the whole game, so it gets a token, not a field on the player token. Neeko's added legends get one each. |
| **Chosen champion tokens** *(v2.1)* | Each player's champion in the Champion Zone, with its effect encoding, while it is there. |
| **Ability tokens** *(v2.1)* | Triggered and activated abilities waiting on the chain: the ability's effect encoding, its source card, its controller, its targets. |
| **Player tokens** | Score, rune pool by domain, ready/exhausted runes, rune deck, deck and hand sizes, counters. |
| **Opponent legend token** | Their legend, plus a learned "archetype guess" from what they've shown. |
| **Game token** | Turn, phase, priority, chain depth, showdown in progress. |
| **Event tokens** | The last 16 events (type, source, target). |
| **Match token** *(v2.1)* | In a best-of-three: game number, games won by each side, who went first and who won each earlier game, the battlefields each side presented, which battlefields are still legal for each side (R486.5), and whether you choose the turn order. Absent in a single game. |
| **Sideboard tokens** *(v2.1)* | Your registered sideboard (up to 10 cards, Tournament Rules 601.1.c), with how many copies are in and out of the current list. |
| **Seen-before tokens** *(v2.1)* | Opponent cards revealed in earlier games of the match, marked with the game they were seen in. They tell the pilot and the decklist-guess head what the opponent's list (and sideboard) probably holds. |

Using **both** a learned name embedding **and** the card's stats helps the network play cards it has rarely seen, which matters once the deck builder starts inventing lists.

**The effect encoding** *(v2.1)*. A name embedding only learns what a card does by playing it many times, and stats and keywords say nothing about "when this attacks, stun a unit". Every card's abilities are already data: the same tree of triggers, conditions, targets and effects the engine executes, exported in `port/cards.json` and typed in Rust (`rb-data`). So the network reads the effect itself:
- **Encoder:** each ability tree is flattened into a short sequence of tokens (ability kind, trigger, condition, each effect's op, its fields, enum values, numbers in buckets) and read by a small transformer into one vector per card. It is computed once per card and cached, because a card's printed abilities do not change; abilities a card gains in play are tokens of their own.
- **Training:** end to end with the play network. Name dropout (sometimes hiding the name embedding) makes the network rely on the effect, so a card it has never played still means something. A side task, predicting a card's cost, keywords and type from its effect, gives the encoder a head start.
- **Who else uses it:** the deck builder and the surrogate (C4, C7) and the decklist-guess head, so a new card or a new set is understood from its text-as-data before anyone has played it, which is what the new-set preview (C8) needs.

**Outputs: score every legal action.** Each legal action is a token (verb, source card, destination/target, payment summary). The network scores it by attending to the board, and the policy is a softmax over legal actions. Keep **automatic rune payment**. Multi-step choices (targets, mulligans, yes/no) are separate decisions scored the same way. So are the match decisions (B8): a battlefield to present, "go first" or "go second", and each sideboard swap ("take out X, bring in Y", or "done").

**Heads:**
1. Policy (score per legal action).
2. Value (win probability).
3. Opponent's next action.
4. Hidden cards: for each hidden opponent card, a distribution over which card it is.
5. *(new)* **Opponent decklist guess:** a distribution over card counts in their deck, conditioned on legend and everything seen. Used by search and by Phase C's scouting tools. In games 2 and 3 it also conditions on the game number and the seen-before tokens, because the opponent may have sideboarded.
6. *(v2.1)* **Match value:** the chance of winning the match, not just this game. It is the critic for the match decisions (B8); in-game decisions keep the game value.
7. *(v2.1)* **Opponent battlefield guess:** a distribution over which of their legal battlefields the opponent will present. Battlefields are chosen at the same time, so this is what the battlefield decision plays against (B8).

**Size:** ~5–10M parameters (4–8 layers, width 256–384).

### B4. Warm start from your champion

1. Run the current champion (Gumbel + `exit9` networks) for a few thousand games on the **Rust engine**, logging positions, chosen moves and winners.
2. Add your expert games (`models/expert/sources.json`).
3. Train the new network to copy those moves and predict winners (behaviour cloning).
4. **Check:** the new network alone ≈ the old network alone.

### B5. PPO self-play with a league

**Algorithm:**
- PPO + GAE. Reward +1 win / 0 loss at game end only, **no shaping**.
- Move-limit games count as a draw (0.5) or a loss for both, so stalling never pays.
- **No search during training.**

**League:**
- ~50% of games against the current network.
- ~50% against snapshots (one every ~50 updates), picked more often the more the current network loses to them (**PFSP**).
- Old champions and greedy stay in at low weight as sanity checks.

**Decks:**
- Each game draws both decks at random from the training pool, mirrors included.
- *(v2.1)* Once the network passes this section's gate, the deck builder joins training (C7): a share of games use its fresh lists, a share use random legal decks, and opponents' decks come from the metagame mix.
- *(v2.1)* Episodes start as single games. The match decisions and best-of-three episodes join in the order B8 gives.

**Starting hyperparameters** *(standard PPO defaults, not from mikumiku or Jaxcalibur; tune them):*

| Setting | Start |
|---|---|
| Parallel games | 4,096–8,192 |
| Steps per game per update | 32–64 |
| γ | 1.0 |
| GAE λ | 0.95 |
| Clip | 0.2 |
| Epochs / minibatches | 2–4 / 4–8 |
| Learning rate | 3e-4, warm-up then slow decay |
| Entropy bonus | 0.01, decaying |
| Value / auxiliary loss weights | 0.5 / 0.1–0.5 each |
| Gradient clip | 1.0 |
| Snapshot every | 50 updates |

**Watch:** win rate against benchmark-v9 (network only), against the league and on held-out decks; entropy; value accuracy; hidden-card accuracy; game length.

**Promotion:** keep `gate.ts` (better overall with confidence, not clearly worse in any exam matchup).

**Gate:** the **network alone (no search) beats benchmark-v9**.

### B6. Play-time search

Riftbound mostly alternates decisions, so Jaxcalibur's tree search is the main method, with mikumiku's payoff-table trick for simultaneous moments.

1. **Worlds:** sample 16–32 fillings of the opponent's hidden hand, facedown cards and deck, from the hidden-card and decklist heads, consistent with what's been seen (≤3 copies, minus revealed ones). Shuffle your own deck per world, never using its real order.
2. **Tree search per world:** pUCT with network priors and value at the leaves; depth to the end of the opponent's next turn; ≥16 RNG seeds for draws; a hash table of positions; a time cap per decision.
3. **Simultaneous moments** (chain responses, showdowns): top 6–8 options per side → payoff table → regret matching.
4. **No information leaks:** cut off the opponent's side of the search after a surprising action (e.g. a card the network gave under ~65%).
5. **Combine:** average over worlds, play the best action.

**Expected gain:** roughly +100–150 Elo over the network alone.

### B7. Evaluate and widen

1. Elo ladder: network alone; network + search; benchmark-v9; greedy; random. Paired deals, confidence intervals.
2. Held-out exam decks.
3. Humans: playtest and mirror-match setup; best-of-three against strong players; review odd plays in the viewer.
4. Keep training from the current network as cards and decks are added. No restart needed.

### B8. Match decisions: battlefield, turn order, sideboarding

*(Added in v2.1.)* A tournament game is part of a best-of-three, and three choices around each game can swing it as much as a play inside it. The bot should make all three itself.

**What a player decides in a best-of-three.** `sim/viewer/match.ts` already runs these rules for human and LLM matches:

1. **Sideboarding**, before games 2 and 3 (Tournament Rules 403.4): exchange Main Deck cards one for one with the registered sideboard of up to 10 cards (601.1.c), as many exchanges as you like, so anything from no change to all 10 sideboard cards in for 10 main-deck cards out. The chosen champion may change too. Each game starts again from the registered list. (`sideboarded()` in `sim/deck.ts`: the copy limit counts main deck and sideboard together.)
2. **Battlefield** (R486.5): both players secretly choose one of their three battlefields, then reveal. A battlefield used in a game somebody won is gone for the rest of the match, so game 1's choice also decides what is left for a decider.
3. **Turn order** (407.1, 407.2, 407.4): for game 1 a random player decides; after that the loser of the previous game decides. They decide after the battlefields are revealed. Going second channels an extra rune on the first turn, so the right answer depends on both decks and both battlefields.
4. **Mulligan**, already a decision inside the game.

Today the bot makes none of 1 to 3. Training and arena games go through `duelSetup` (`sim/setup.ts`), which picks battlefields at random by seed and always seats the first deck first, and nothing plays best-of-three.

**One network, one more kind of decision.** These are scored like any other decision (B3): the legal options become action tokens, and the match, sideboard and seen-before tokens give the context. What makes them different is that they are rare (two or three per game) and their result is noisy (one match outcome), so each also gets a target from simulation, which the Rust engine makes cheap:

**Battlefield and turn order** (at most 3 and 2 options):
- **Critic:** the match value head, because R486.5 makes the battlefield a match-level resource.
- **Simulation targets:** for an exam matchup, play paired games from each setup with the network pilot. For the battlefield that is a 3 × 3 table (my battlefield against theirs, each cell a win rate). Because the picks are simultaneous, solve it with regret matching against the opponent battlefield guess (head 7), mikumiku's payoff-table trick in a new place. For the turn order, compare "first" and "second" once both battlefields are known. Train the heads toward these numbers, and let PPO refine them in best-of-three episodes.
- **At play time:** the same simulation can run live, because these decisions are rare. A few hundred games per option is a fraction of a second at the target engine speed.

**Sideboarding** (anything from 0 to 10 exchanges, plus the champion, so it gets the most help):

A plan is a set of k cards in from the sideboard and k cards out of the main deck, k from 0 to 10. The space is large (with all 10 in, the outs alone are 10 of 40), and the best plans are often **packages**: cards that only pay off together, such as a full switch to a slower plan against aggro. Swapping one card at a time misses those, because each card alone may not help, so the search has to work on whole plans:

1. **Sideboard guide by simulation.** For each pairing of my deck against an opponent deck or archetype:
   - **Rank the outs first.** Per-card impact in that matchup (`insights`, like 17lands' GIH WR) orders the main deck from least to most useful, so a plan of size k takes out the k weakest cards unless the search finds better.
   - **Start from several plans:** no change; every sideboard card in (all 10 for the 10 weakest); each package the sideboard was built with (C4); and the best single exchanges.
   - **Move between plans:** add an exchange, drop one, change the card in, change the card out, bring a whole package in or out, change the champion.
   - **Score** each plan by win rate against that opponent with the network pilot (paired seeds, both seats). Screen many plans with few games, and spend more games only on the best few. Keep the best plan of each size k, so the guide shows how much each extra exchange is worth.

   The result is a table of the form "against Yi: bring in 2 of card A and 1 of card B, take out 3 of card C", or "against Kennen: all 10 in, these 10 out". This is Phase C's machinery on a small problem.
2. **Sideboard policy.** The network proposes exchanges one at a time ("take out X, bring in Y"), up to 10, then "done", plus the champion choice. It reads its deck, its sideboard, the match token and what it has seen of the opponent. A long sequence where only the whole plan is ever scored is hard for PPO to learn from, so the policy is first trained to imitate the guide's plans, then fine-tuned by PPO on match results. At play time the exact opponent list is unknown, so the guide plans are scored against opponent lists sampled from the decklist-guess head.
3. **The opponent sideboards too.** Training opponents sideboard, and the decklist-guess head conditions on the game number, so the pilot learns that the game 2 list is not the game 1 list.
4. **Playing the new list** needs nothing extra: the network is deck-conditioned (B3), so the decklist tokens just change.

**Training order:**
1. B5 as written: single games, random battlefields, random seats.
2. Add the battlefield and turn-order decisions to every single game: the designated player chooses the order. This costs almost nothing and gives these decisions millions of examples.
3. Make a share of episodes full best-of-three matches (start around 25%), with sideboarding, R486.5's battlefield removal and the loser choosing the turn order. Every deck in the training pool needs a registered sideboard: the meta lists that have one keep it, and the deck AI builds the rest (C4).
4. **Expert data** for a sanity check, not as targets: the 46 LLM best-of-three matches in `runs/matches/matches.jsonl` (swaps, battlefields, turn order, results), and the sideboard plans in `sim/playtest/playbook/`.

**Engine and tooling work:**
- **A headless best-of-three runner for agents.** Take the rules out of `sim/viewer/match.ts` (the engine's `match.ts` for R486, the 403.4 and 407 layer, `sideboarded()` legality from `sim/deck.ts`) behind an agent interface with `sideboard`, `battlefield` and `order` calls, so the arena, ladder, `evolve`, `coach` and training can all play matches. Write it in TypeScript first (it is part of the oracle), then port it to Rust with differential tests: the match layer in `rb-rules`, sideboard legality in `rb-data` with the deck checks (C1).
- **Information between games:** cards revealed in a game are kept for the next game's observation (the seen-before tokens).
- **Today's data:** `npm run bfstats` already measures win rate by battlefield for each matchup. Extend it to turn order (first-player win rate per matchup and battlefield pair), as the baseline the bot must beat.

**How to measure it:**
- **Battlefield and turn-order regret:** for each exam matchup, the win-rate gap between the bot's choice and the best option, the best measured with many paired games per option. Compare with choosing at random.
- **Sideboarding gain:** best-of-three win rate of the bot that sideboards against the same bot that never does, on the same decks and paired seeds, per matchup. Also compare with the guide table and with the LLM players' plans.
- **Gate:** the bot with learned match decisions beats the same network with random battlefields, a random turn order and no sideboarding, in best-of-three on the exam decks, through `gate.ts`.

---

## 8. Phase C: The deck-building AI

### C0. What "best deck" means

There is no single best deck. A deck's strength depends on:
- **the field:** which decks it will face, and how often;
- **the pilot:** a deck only looks as good as whoever plays it;
- **the format:** best-of-one or best-of-three, battlefield choices, tournament structure.

So the deck AI produces **a set of strong decks and a picture of the metagame**, not one answer. All of it rests on a strong, **deck-general** pilot from Phase B.

### C1. Deck representation and legality

A deck is a `DeckSpec` (your existing JSON): legend, chosen champion, main deck, 12 runes (domain split), 3 battlefields, and *(v2.1)* a registered sideboard of up to 10 cards. Legality is already enforced in `sim/deck.ts`: domain identity, champion tag, signature cap, max 3 copies per name, Unique, 12 runes, 3 battlefields, the sideboard rules (601.1.c) and what a sideboarded list may become (`sideboarded()`). The three battlefields and the sideboard are part of the deck the deck AI builds: they only pay off in best-of-three, so they are judged there (C2). **Port these checks to Rust** (`rb-data`) so deck search runs entirely in Rust/Python at full speed, with a differential test against `deck.ts` on random decks.

### C2. Measuring a deck

**Expected win rate against a field:**
`score(deck) = Σ over field decks d of share(d) × winrate(deck vs d)`

*(v2.1)* Once B8 exists, `winrate` for a finished deck is its **best-of-three match** win rate, with both pilots making their own battlefield, turn-order and sideboard decisions. Single games stay the cheap screen; matches confirm.

Measure it carefully:
- **Paired seeds:** every candidate plays the same seeds against the same field (`evolve` already does this). This cancels much of the luck when comparing candidates.
- **Both seats** for every pairing.
- **Enough games.** The 95% margin of error on a win rate near 50%:

| Games | ± margin |
|---:|---:|
| 100 | ±9.8 pp |
| 400 | ±4.9 pp |
| 1,600 | ±2.5 pp |
| 6,400 | ±1.2 pp |

- **Spend games adaptively:** screen many candidates cheaply, give more games only to the promising ones, and re-test the top few on fresh seeds (`coach` and `evolve` already do versions of this).
- **Two pilots:**
  - **Network only** for search: fast, thousands of games.
  - **Network + search** to confirm finalists.

### C3. The pilot problem (and fixing it)

A deck can look bad because the pilot has never seen it, or look good because it exploits the pilot's blind spots.

1. **Deck-general pilot:** Phase B trains on many decks and takes the decklist as input (B3), so it can play new lists sensibly.
2. **Fine-tune on candidates:** before final judgement, give promising new decks a short burst of self-play so the pilot learns them. Compare before and after; a big jump means the first number was pilot-limited.
3. **Robustness check:** test finalists with **several pilot snapshots** and against **older opponents**. A deck that only wins against the latest snapshot is exploiting it.
4. **Humans** for the final word on anything you'd take to a tournament.

### C4. Search methods, from simplest to strongest

**1. Local search (`coach`), available now.** Try every legal single-card swap, rune split and battlefield change; keep improvements; climb. Good for tuning one list. Switch it to the Rust engine and network pilot as soon as both exist.

**2. Genetic algorithm (`evolve`), available now.** A population of legal lists, mutation and crossover, same-seed fairness, champions carried forward, final re-test. Good for finding the best list under one legend. Same switch-over.

*(v2.1)* In every method, the battlefields and the sideboard are part of what is searched. A sideboard is built for a field: for each likely opponent, run the sideboard guide (B8), and keep the 10 cards that add the most match win rate across the field. The 10 may be several small packages for different opponents, or one 10-card package that turns the deck into something else for its worst matchup; search both shapes, and record the packages so the guide can bring each in whole.

**3. Quality diversity: MAP-Elites (new).** Instead of one winner, keep an **archive**: a grid where each cell holds the best deck with a given *style*.
- **Style dimensions** (pick 2–3), for example:
  - average energy cost (curve);
  - share of units vs spells vs gear;
  - aggression, measured from play: average turn of first point scored, or share of points from conquering;
  - interaction: number of reactions and removal spells.
- **Use sliding boundaries** (Fontaine et al.): cell boundaries follow the actual spread of decks found, so cells aren't wasted on empty regions.
- **Why:** you get the best aggro deck, the best control deck, the best midrange deck… in one run. That's a map of the metagame, and much more robust than chasing a single number that may reflect a pilot quirk.

**4. Surrogate-assisted MAP-Elites: DSA-ME (new, the main engine of Phase C).** Simulating every candidate is expensive even with Rust. So:
1. Train a **deck surrogate network**: input a deck (and optionally the opponent deck); output predicted win rate and predicted style values.
2. Run MAP-Elites **on the surrogate** (thousands of candidates per second).
3. Verify only the archive's best candidates in the **real simulator** with the real pilot.
4. Add the results to the surrogate's training data and retrain.
5. Repeat.

Zhang et al. (2022) showed this cuts the number of real simulations sharply. In your setup, the surrogate can reuse the play network's card embeddings, so it starts out knowing what cards do.

**5. A learned deck builder.** A policy that builds a deck card by card, rewarded by the surrogate's or simulator's verdict. Nobody has shown it beating search-based deck building at this level, so *(v2.1)* it is used as the **proposer** in the deck builder (C10): it supplies good starting decks for the search, and the search and real games still decide. It is trained inside the main training loop (C7), not as a separate experiment.

### C5. Metagame analysis

With a set of strong decks, compute:

1. **Matchup matrix:** win rate of every deck against every other, with confidence intervals, network+search pilot, paired seeds, both seats.
2. **Metagame equilibrium:** treat "which deck to bring" as a game and solve for the **Nash equilibrium** mix of decks (e.g. by linear programming or regret matching on the matrix). Decks with weight in the equilibrium are the true "tier 1". Decks with zero weight are dominated.
3. **Best response to a field:** given an expected field (from tournament results or your own guess), find the deck with the highest expected win rate against it, including decks found by searching specifically against that field.
4. **Tech cards:** for a chosen deck and field, which single-card changes help most against the decks you expect (`coach` aimed at a specific field).
5. **Tournament simulation:** simulate Swiss rounds plus a top cut in **best-of-three** (`engine/src/match.ts` models Bo3 battlefield rules) against a field, many times, and report each deck's chance of making the cut and winning. Bo3 behaves differently from single games: consistency and the ability to win a decider matter. *(v2.1)* Both sides use the learned battlefield, turn-order and sideboard decisions (B8), through the headless best-of-three runner.

### C6. Deck-related decisions inside a game

Some "deck" choices are made during play, and they belong to the play network:
- **Mulligan** (already a decision in your engine).
- **Battlefield choice, turn order and sideboarding** in each game of a match: learned in B8, with simulation targets and best-of-three episodes.
- **Opponent scouting:** the decklist-guess head (B3) tells the pilot and the deck tools what the opponent is likely playing, including what they may have sideboarded in. That feeds search (B6) and the match decisions.

The deck AI and the play AI meet here: the deck AI chooses which three battlefields and which ten sideboard cards to register, and the play AI decides how to use them in each match.

### C7. Deck building inside training

*(Rewritten in v2.1. v2 ran a deck-search round every few days and added its winners to the pool. Now the deck builder learns inside the training loop, from the same games.)*

```
              one stream of games (thousands in parallel, B2)
   ┌───────────────────────────┼──────────────────────────────┐
   ▼                           ▼                              ▼
 play network (PPO, B5)     deck builder (C7)             surrogate (C4)
 learns to play every       learns to build decks         predicts a deck's
 deck it is dealt           that win against the field    win rate vs the field
   ▲                           │                              │
   │                           ▼                              │
   └──── decks dealt ◄──── deck population ◄──────────────────┘
         in training        (hall of fame, archive, metagame mix)
```

**Three learners, one stream of games:**
1. **The play network** (B5) learns to play every deck it is dealt.
2. **The deck builder**, a network that builds a whole registration: champion, the 40 cards one at a time, runes, battlefields and, once B8 runs, the sideboard. It is conditioned on the Legend, a style target and a summary of the current field, and it reuses the play network's card embeddings, so it starts out knowing what cards do. It is the same network as C10's proposer.
3. **The surrogate** (C4 method 4) predicts a deck's win rate against the field, and learns from every game played.

**Where each training game's decks come from** (starting shares, to tune):
- **About 40% from the training pool:** tournament lists and the hall of fame, so the pilot stays good at real decks. The exam set never enters training.
- **About 40% from the builder:** fresh lists, sampled with some randomness.
- **About 20% random legal decks** (`randomDeck`), so the pilot keeps seeing unusual lists.
- **Opponents** draw their decks from the metagame mix (below).

**How the builder learns:**
- **Warm start:** first it learns to reproduce tournament lists and the archive's elites, so its first decks make sense.
- **Reward:** each built deck plays a batch of games (64 to 256, both seats, against the field mix) before it is scored. Its reward is its win rate (best-of-three once B8 runs) minus the field's average. Each deck is one sequence of build decisions with one reward, which PPO handles like any other episode.
- **Less noise:** the surrogate's prediction is combined with the measured rate. Between real evaluations the builder can also practise against the surrogate, while real games keep the surrogate honest.
- **Diversity:** style targets (the archive's dimensions: curve, card types, aggression, interaction) make it build aggro, midrange and control for every Legend, rewarded for beating the best deck of its own style. Together with an entropy bonus, this stops it collapsing onto one archetype. Its decks also update the archive.

**The field is a league of decks**, the deck-level version of the play network's PFSP league:
- The population is the hall of fame plus the archive's elites.
- From the games already being played (topped up where a pairing is thin), keep the matchup matrix current and recompute its Nash equilibrium (C5) on a schedule. Opponents' decks are drawn from that mix, plus some uniform and PFSP weight toward decks the current builder loses to.
- The builder then learns a best response to the current metagame, its best decks join the population, and the mix is recomputed. This is the PSRO idea (and AlphaStar's league) applied to decks: it heads toward a metagame no single deck exploits, instead of chasing rock-paper-scissors cycles.

**Why inside training:**
- **Almost free:** the games are played anyway, so deck evaluation rides on PPO's games. The builder's own update is tiny next to the play network's.
- **A tougher pilot:** the builder hunts for decks that beat the current pilot, and the pilot then trains against exactly those decks, so its blind spots get found and fixed.
- **No stale pilot:** the pilot learns new decks as they appear, so most of C3's pilot problem goes away.

**Guards:**
- **Pilot first:** the builder joins only after the network passes B5's gate, at about 10% of games, growing as the training numbers stay stable. A weak pilot would give the builder misleading rewards.
- **Held-out tests:** the promotion gate measures the pilot on the exam set, on held-out tournament lists, and on recent builder decks it has not trained on.
- **No exploit decks in the hall of fame:** a builder deck enters it only after scoring well against several pilot snapshots and older opponents (C3).
- **Engine gaps:** builder decks with surprising win rates get their play-by-plays reviewed (C9).
- **Deep searches still run:** MAP-Elites with the surrogate (C4) every week or so, seeded with the builder's current decks, for anything the builder's sampling misses; their elites join the population.

### C8. Tools this gives you

| Tool | What it answers |
|---|---|
| **Deck doctor** (`coach` + network pilot) | "What should I change in my list?" with confidence intervals |
| **Meta map** (MAP-Elites archive) | "What are the strongest decks in each style?" |
| **Tier list with evidence** (equilibrium) | "Which decks are really tier 1, and why?" |
| **Field prep** (best response + tech cards) | "What should I bring to this tournament, and what should I tech?" |
| **Matchup guide** | "How does my deck do against each opponent, and how should I play it?" (replays of the bot playing the matchup) |
| **Card impact** (`insights`) | "Which cards are pulling their weight?" |
| **New-set preview** | When new cards are revealed, implement them, rerun the deck search, and see which cards are strong **before release**. |
| **Sideboard guide** *(v2.1)* | "What do I bring in and take out against each deck?" (B8's guide tables, with the gain each plan buys) |
| **Battlefield and turn-order advice** *(v2.1)* | "Which battlefield do I present in this matchup, and do I go first?" (B8's payoff tables) |

### C9. Pitfalls

- **Exploit decks:** strong only against the current pilot. Use the robustness checks (C3).
- **Engine-gap decks:** strong only because of a rules deviation. Check the play-by-plays; fix the engine.
- **Noise:** promote only with confidence intervals; use paired seeds.
- **Overfitting to the field:** a best response to one guessed field can be weak against another. Report results against several plausible fields.
- **Too narrow a search:** pure win-rate search collapses onto one archetype. Quality diversity (MAP-Elites) prevents that.

### C10. The deck builder

*(Added in v2.1.)* Phase C ends in one thing you use: a **deck builder** that turns a Legend (and whatever you want to pin down) into a complete, tournament-ready registration, and a page in the viewer to drive it. Everything above is its engine.

**What it hands back** for a Legend:
- the chosen champion, the 40-card main deck, the 12 runes and their domain split, and the 3 battlefields;
- the 10-card sideboard, with its packages and the sideboard guide for each likely opponent (B8);
- battlefield and turn-order advice per matchup (B8);
- the evidence: expected win rate against the field with intervals, the matchup table, best-of-one and best-of-three numbers, its style cell in the archive (C4), the impact of each card, and the cards that nearly made it (the flex slots).

**What you can ask of it:**
- **Build for me:** a whole deck from just a Legend.
- **Complete my deck:** keep the cards you chose and fill the rest.
- **Deck doctor:** what to change in a finished list, with intervals (`coach`).
- **Sideboard for me:** the best 10 for a field, and the guide.
- **Test it:** best-of-one or best-of-three runs against a field you pick, with replays.

**Constraints you can set:** cards that must be in or must stay out; the cards you own (a collection); the field to beat (the meta lists, tournament results or your own guess); best-of-one or best-of-three; a style (aggro, midrange, control: a region of the archive).

**How it builds a deck:**
1. **Propose.** Many complete candidates, fast, from three sources: the archive's elites for that Legend (C4), your own list if you gave one, and the **learned deck builder** trained inside the training loop (C7), conditioned on the Legend, the field, a style and your constraints (cards it must use or avoid are masked in or out as it builds). It does not have to beat search, only to give the search good places to start.
2. **Refine.** Surrogate-assisted search and local search over the whole registration: main deck, runes, champion, battlefields and sideboard together.
3. **Verify.** Real games: a best-of-one screen, then best-of-three with the network-plus-search pilot, fresh seeds, and several pilot snapshots (C3).
4. **Explain.** Per-card impact, the curve, the matchup table, the flex slots and the sideboard guide, so every choice comes with a reason you can check in a replay.

**The page in the viewer:**
- Choose a Legend and see its legal pool, with filters for domain, type, cost, keywords and text. Every edit is checked live by the same rules the engine uses (`validateSpec` and `sideboarded()` in `sim/deck.ts`), with the curve, the domain split and the rune split shown as you build.
- The buttons above (build, complete, doctor, sideboard, test) run as background jobs on the server, because a search takes minutes to hours. Progress and results stay in `runs/`, like `evolve`'s, and finished decks save to `decks/`.
- Import and export as the project's `DeckSpec` JSON, plus pasted text decklists.
- UI text follows the project's style: no em dashes or arrows.

**When each part becomes useful:**
- **Now, on the TypeScript engine:** the page itself, live legality, "Test it" (with the current pilots), and first versions of "build", "complete" and "doctor" on top of today's `evolve`, `coach` and `randomDeck`. Their pilot is weak and slow (C3), so their results are rough, but the tool and its formats exist early.
- **After A8 (Rust behind `rb-node`):** the same buttons with many more games, so tighter intervals.
- **After B5 and B8:** the network pilot and match decisions, so best-of-three verdicts and sideboard guides mean something.
- **After C4:** the archive, the surrogate and the learned proposer: the full builder.

### C11. The deck finder *(v2.2, 2026-11-14)*

v2.1 made the learning builder (C7) the main engine of Phase C. In the third and fourth rented runs its decks did not
beat the tournament lists: one score a deck from 64 games is about 12 points either way, a card change worth 2 or 3.
`rift.deck_search` (beside it) is sound but improves one list by one change, stalls where no single change helps (Yi
and Fiora after the 2026-11-23 bans), and its Legends and fields were chosen by hand. The deck finder
(`python/rift/deck_finder.py`) takes over as the main engine, built from this plan's own parts:

- **Islands of evolving decks for every Legend** (C4 methods 2 and 3): populations from the tournament lists and
  from scratch, mutation and crossover within a Legend, migration between islands, the best deck of each style kept
  (Energy curve, unit share, interaction).
- **A surrogate screen** (C4 method 4, small): a ridge-regression ensemble guesses each new deck's score; only the
  promising ones, with a bonus for what it is unsure of, are played.
- **Real games with paired units and successive halving** (C2), inside each island, so weak islands are not culled
  by strong ones.
- **A fair start for new ideas:** scratch islands play each other first and never receive tournament-based decks; a
  deck counts as new only if no list of its Legend shares half its cards, and new decks have their own leaderboard.
- **Training on what it finds** (C3's fine-tune check, C7's league idea): epochs of finding, each followed by a turn of
  training with the found decks dealt (`builder.found`); the next epoch rebuilds with the trained network, so a deck
  survives only if it keeps winning as the bot learns to play it and against it.
- **The verdict under several pilots** (C3): the best decks, their starts and the field replayed on fresh units under
  two networks, best of three; ranked by the worst rate over the pilots; an improvement only if it beats its start
  under every pilot.

The learning builder stays as a possible proposer of starting decks. Not built yet: a dead-card penalty (the engine
does not report each card's plays) and search pilots (`MatchEnv` does not play them).

---

## 9. Reusing what you already have

| What you have | Use in v2 |
|---|---|
| **TypeScript engine + 3,981 tests** | The oracle. Traces and golden scenarios for the Rust port; CI parity forever. |
| **Cards as data (`builders.ts`, `COLLECTION`)** | Exported to `cards.json` and loaded by Rust. No hand-porting of 1,400 printings. |
| **Card agent workflow (`BRIEF.md`, `ENGINE-LOG.md`, reviews)** | Template for the porting agents (A5). |
| **`sim/rng.ts`** | Ported bit for bit (A1). |
| **`sim/moves.ts` rune payment** | Ported into `rb-legal`. |
| **`sim/deck.ts` legality, mutation, crossover** | Ported to Rust for deck search (C1). |
| **`python/entity_net.py`, `exit9` networks, expert games** | Starting network design; behaviour-cloning teacher; benchmark. |
| **`gate.ts`, arena, ladder, paired deals, intervals** | Evaluation and promotion for both play and decks. |
| **`evolve`, `coach`, `insights`** | Phase C methods 1–2 and card impact. Switched to Rust + network pilot (A8). *(v2.1)* Also the first jobs behind the deck builder page (C10b). |
| **`validateSpec`, `sideboarded()`, `randomDeck` (`sim/deck.ts`)** *(v2.1)* | Live legality on the deck builder page, and the starting point for "complete my deck" (C10). |
| **`decks/meta`, `exam`, `proper`, `evolved`** | Starting deck pool, exam set and first hall of fame. |
| **Viewer, replays, play-vs-bot** | Checking Rust games (via `rb-node`), bot behaviour and matchup guides. |
| **Playtest, mirror-match, LLM matches, playbook** | Human and LLM evaluation. |
| **`sim/viewer/match.ts`, `engine/src/match.ts`, `sideboarded()`** *(v2.1)* | The best-of-three rules (sideboarding, battlefields, turn order), taken out into the headless match runner (B8). |
| **`runs/matches/matches.jsonl`, `npm run bfstats`** *(v2.1)* | 46 LLM best-of-three matches as a sanity check for match decisions; battlefield win rates as the first baseline. |
| **GitHub Actions** | Parity suite on every change; evaluations. Heavy training stays on your GPU. |
| **`engine/reference/`** (rules, errata, card data, deviations) | What both engines are written against. |

---

## 10. Milestones and go/no-go gates

### Phase A: Rust engine

| # | Milestone | Done when | Rough time |
|---|---|---|---|
| A0 | Prepared | `loop-5` crash fixed; TS speed measured; benchmark-v9 frozen; R354 settled; oracle tagged and committed | 1–3 days |
| A1 | Referee | Trace recorder, state/legal-move hashes, golden scenarios from all tests, exact RNG, determinism audit | ~1 week |
| A2 | Cards as data | All printings load in Rust and round-trip; special cases listed | 1–2 weeks |
| A3–A5 | Port | All modules ported; all golden scenarios pass | 2–6 weeks |
| A6 | Parity | **Zero mismatches in 10M+ fuzzed games** (random + agent play) | 2+ weeks, overlapping |
| A7 | Speed | ≥1,000 random games/s/core; parity still zero | 1–2 weeks |
| A8 | Switch-over | `--engine rust` in arena/evolve/coach/viewer; `rb-py` ready | ~1 week |

### Phase B: Play AI

| # | Milestone | Done when | Rough time |
|---|---|---|---|
| B1–B2 | Pool + vectorised env | 20–40 decks; 4,096+ parallel games, stable 24h | ~1 week |
| B3–B4 | Network + warm start | Deck-conditioned network alone ≈ old network alone | 1–2 weeks |
| B5 | **PPO beats old approach** | Network alone beats benchmark-v9 on exam decks; gate passed | 1–4 weeks training |
| B6 | Search | Network + search clearly beats network alone | 1–3 weeks |
| B7 | Humans | Wins Bo3 series against strong players; no unexplained odd plays | ongoing |
| B8a | Match runner | Headless best-of-three runner for agents (TypeScript, then Rust with differential tests); bfstats extended to turn order | ~1 week |
| B8b | Battlefield + turn order | Small regret against the measured best choice on exam matchups; clearly better than random choices | 1–2 weeks |
| B8c | Sideboarding | Sideboard guides for the exam matchups; the sideboarding bot beats the same bot without sideboarding in best-of-three; gate passed | 2–3 weeks |

### Phase C: Deck AI

| # | Milestone | Done when | Rough time |
|---|---|---|---|
| C-early | Old tools on new engine | `coach`/`evolve` on Rust with current pilot (after A8) | days |
| C1–C2 | Measurement | Rust legality; field scoring with paired seeds and intervals | ~1 week |
| C3 | Pilot checks | Fine-tune check and multi-snapshot robustness in the pipeline | ~1 week |
| C4a | MAP-Elites | Archive of strong decks across chosen styles for each legend | 1–2 weeks |
| C4b | DSA-ME | Surrogate cuts real simulations needed for the same archive quality | 2–3 weeks |
| C5 | Metagame | Matchup matrix, equilibrium, best response, Bo3 tournament simulation | 1–2 weeks |
| C-match | Whole registration | Deck search picks the three battlefields and the sideboard too, scored in best-of-three (after B8) | 1–2 weeks |
| C7a | Builder warm start | The deck builder reproduces tournament lists and archive elites; its sampled decks are legal and sensible | ~1 week |
| C7b | Builder in training | Builder decks dealt in training (after B5's gate); deck league with the Nash mix running; the pilot's exam and held-out results do not drop | 1–2 weeks, then ongoing |
| C7c | Builder pays off | Builder decks earn weight in the metagame equilibrium, and the pilot trained with them beats the pilot trained without them on held-out decks; since 2026-11-17 the builder learns from the deck finder (`rift.builder_fit`), and its own decks must beat the tournament lists in the finder's check | ongoing |
| C-human | Validation | A bot-found deck or tech choice holds up in human play | ongoing |
| C10a | Deck builder page | Viewer page: legal pool with filters, live legality, curve and rune split, import/export, "Test it" jobs (TypeScript engine, today's pilots) | 1–2 weeks, can start now |
| C10b | First builder | "Build", "complete" and "doctor" jobs on today's `evolve`/`coach`; results saved to `decks/` with reports | ~1 week, can start now |
| C11 | Deck finder | Every Legend searched in one job, between training turns; found decks beat their starts under two pilots, and the report ranks new decks | built 2026-11-14; two runs (2026-11-15, 2026-11-16): Akali beats its list under both pilots; new decks trail the lists; the deck builder in its loop (proposes, refitted each epoch) built 2026-11-17, not yet run |
| C10c | Full builder | Proposer + surrogate search + best-of-three verification + explanations, on Rust and the network pilot; a built deck holds up in human play | after C4, B8 |

**If Phase A slips:** move `coach`/`evolve`/arena onto whatever is ported (via `rb-node`) as soon as golden scenarios for the needed cards pass. Speed-ups arrive early even if full parity takes longer.

---

## 11. Compute budget

*Rough estimates for planning, not promises. Riftbound games are longer and branchier than a Pokémon battle, so expect more games for the same strength.*

### 11.1 Training time vs simulator speed

| Total speed (all cores) | 10M games | 100M games | 330M games (mikumiku) |
|---|---|---|---|
| 25 games/s (optimised TS) | ~4.6 days | ~46 days | ~153 days |
| 250 games/s | ~11 hours | ~4.6 days | ~15 days |
| 2,500 games/s | ~1.1 hours | ~11 hours | ~37 hours |
| 10,000 games/s | ~17 minutes | ~2.8 hours | ~9 hours |

Once the simulator is fast, the **GPU becomes the limit** (inference + PPO updates). mikumiku's update took ~70% of wall time. Budget **days** for a strong network.

### 11.2 Deck search cost

Real cost of evaluating one candidate ≈ *(field size) × (games per pairing) × (cost per game with the network pilot)*.

Example: a field of 20 decks × 200 games each = **4,000 games per candidate**. Screening 1,000 candidates this way is 4 million games. That's very manageable with a fast engine and batched inference, and the surrogate (C4b) cuts the number of candidates that need real games by a large factor. Spend the most games on finalists (network + search pilot, fresh seeds).

*(v2.1)* With the deck builder inside training (C7), most deck evaluation rides on games PPO plays anyway. At 250 games/s, a 40% builder share with 128 games per deck scores about 2,800 built decks an hour. The separate deep searches (C4) are what still cost extra.

*(v2.1)* Match decisions add little: a battlefield table is 9 setups and turn order 2, so a few thousand games per matchup. A sideboard guide for one pairing, say 500 plans screened at 40 games and the best 20 confirmed at 1,000, is 40,000 games, about 800,000 for a field of 20. A best-of-three match costs about 2.5 games.

### 11.3 Hardware

- **GPU:** one modern NVIDIA card (RTX 4080/4090/5090 class) for a 5–10M-parameter network.
- **CPU:** 12–16+ cores.
- **RAM:** 32 GB+.
- **Disk:** keep summaries of training games and full records of evaluation games.
- **Keep the PC awake** (`keep-awake.ps1`).

---

## 12. Risks and how to handle them

| Risk | What happens | How to handle it |
|---|---|---|
| **AI-ported code subtly wrong** | Rust differs in rare situations; the bot learns a different game | Differential testing on every action; zero-mismatch gate; golden scenarios from all tests; review agents for untested paths |
| **Agents "fix" the oracle or tests** | Mismatches hidden, not solved | Oracle and harness are read-only for porting agents; humans approve every TypeScript change |
| **Determinism differences** (RNG, ordering) | Every trace diverges early | Bit-exact RNG port; determinism audit (A1) |
| **Remaining rules deviations** (e.g. R354) | Bot and decks exploit an engine gap | Fix important ones in TypeScript before porting; keep `mechanic-survey.md` current |
| **Port takes longer than planned** | Phases B and C wait | Use `rb-node` early for whatever is ported; keep training the old way meanwhile |
| **Overfitting to the deck pool** | Pilot weak on new decks; deck search misled | Deck-conditioned network; many decks; held-out exam set; fine-tune check (C3) |
| **Exploit decks** | "Best" decks only beat the current bot | Multi-snapshot robustness; hall of fame; humans |
| **Strategy cycles** | Win rates look fine while strength stalls | PFSP league; frozen benchmark; metagame equilibrium |
| **Stalling** | Bot drags games out | Move-limit games scored as draw/loss; watch game length |
| **Match decisions learn too little** *(v2.1)* | Two or three choices per game and one noisy match result: battlefield, turn order and sideboard stay near random | Simulation targets and sideboard guides (B8); the match value head; measure regret directly instead of trusting PPO alone |
| **Sideboard plans that only beat the pilot** *(v2.1)* | A plan wins because the pilot misplays against it | The same checks as exploit decks (C3): several snapshots, older opponents, humans |
| **Builder and pilot feed each other's mistakes** *(v2.1)* | Training inside one loop, the builder learns decks the pilot misplays and the pilot drifts toward builder decks; both look better than they are | Builder joins only after B5's gate; exam set and held-out tournament lists never trained on; hall-of-fame entry needs several pilot snapshots; random and tournament decks keep their share |
| **Builder collapses or cycles** *(v2.1)* | Every Legend converges to one list, or the top deck keeps flipping | Style targets and the archive; entropy bonus; opponents from the Nash mix of the deck league (C7) |
| **Policy collapse** | Bot stops exploring | Entropy bonus; monitor entropy |
| **Search leaks hidden information** | Strong in tests, weak in real play | Proper world sampling; cut off after surprising actions; compare with cheating search |
| **Evaluation noise** | Promoting lucky candidates (bots or decks) | Paired seeds, intervals, adaptive game budgets, fresh-seed re-tests |
| **New sets** | Engine and bot fall behind | Same pipeline: TypeScript + tests → JSON → Rust effect kinds → continue training; new-set preview tool |

---

## 13. Glossary

- **Oracle:** the trusted reference implementation, here the TypeScript engine.
- **Differential testing:** running the same inputs through two implementations and checking they agree after every step.
- **Golden scenario:** a saved test case (start state + actions + expected result) exported from an existing test.
- **PyO3 / napi-rs / WASM:** ways to call Rust from Python, from Node.js, and in a web browser.
- **PPO:** a standard reinforcement learning algorithm that nudges the network toward moves that led to wins, in small safe steps.
- **GAE:** a way of estimating how much better a move was than expected, used inside PPO.
- **League / PFSP:** training against a pool of past versions, favouring the ones the current version struggles with.
- **Behaviour cloning:** training a network to copy another player's moves.
- **Deck-conditioned network:** a play network that takes its own decklist as input, so one network can play any deck.
- **Auxiliary head:** an extra network output (e.g. guessing hidden cards) that improves training and helps search.
- **pUCT:** AlphaZero's tree-search rule, balancing the network's favourite moves against exploration.
- **World / determinization:** one full guess at hidden information; search runs many and averages.
- **Regret matching:** a simple algorithm for good mixed strategies when both players choose at once.
- **Quality diversity / MAP-Elites:** search that keeps the best solution for each *style* rather than one overall best.
- **Surrogate model:** a fast network that predicts what an expensive simulation would say.
- **Matchup matrix:** every deck's win rate against every other deck.
- **Nash equilibrium (metagame):** a mix of decks that no single deck choice can exploit.
- **PSRO (league of decks)** *(v2.1)*: keep a population, solve for its Nash mix, train a best response to that mix, add it to the population, repeat. C7 does this with decks.
- **Best response:** the best deck against a specific expected field.
- **Elo / GXE / Glicko:** ratings; GXE is roughly the chance of beating a random ladder opponent.

---

## 14. Sources

**Bots and write-ups**
- mikumiku37 Smogon thread: https://www.smogon.com/forums/threads/3789199/
- Shao's announcement: https://x.com/shaokthx/status/2106149313466564815
- mikumiku37 profile: https://pokemonshowdown.com/users/mikumiku37
- Jaxcalibur Smogon thread: https://www.smogon.com/forums/threads/jaxcalibur-a-gen-9-randbats-bot-that-reached-1-on-the-ladder.3787537/
- Jaxcalibur technical write-up: https://jaxcalibur.github.io/
- pkmn.ai project list: https://pkmn.ai/projects/

**Deck building research**
- Fontaine et al., *Mapping Hearthstone Deck Spaces through MAP-Elites with Sliding Boundaries* (GECCO 2019): https://arxiv.org/abs/1904.10656
- Zhang et al., *Deep Surrogate Assisted MAP-Elites for Automated Hearthstone Deckbuilding* (2022): https://arxiv.org/abs/2112.03534. Code: https://github.com/icaros-usc/EvoStone2

**Leagues and metagames** *(v2.1)*
- Lanctot et al., *A Unified Game-Theoretic Approach to Multiagent Reinforcement Learning* (PSRO, NeurIPS 2017): https://arxiv.org/abs/1711.00832
- Vinyals et al., *Grandmaster level in StarCraft II using multi-agent reinforcement learning* (AlphaStar's league, Nature 2019)

**Earlier Pokémon AI work**
- PokéChamp: https://arxiv.org/html/2503.04094v1
- Metamon summary: https://www.aimodels.fyi/papers/arxiv/human-level-competitive-pokemon-via-scalable-offline
- VGC-Bench: https://arxiv.org/html/2506.10326v2
- PokéAgent Challenge: https://arxiv.org/html/2603.15563v1
- Foul Play: https://github.com/pmariglia/foul-play
- MIT thesis (PPO, Random Battles): https://dspace.mit.edu/bitstream/handle/1721.1/153888/wang-jett-meng-eecs-2024-thesis.pdf

**Card games**
- Pokémon TCG AI Battle Challenge: https://www.kaggle.com/competitions/pokemon-tcg-ai-battle
- PokeBeach coverage: https://www.pokebeach.com/2026/06/the-pokemon-company-launches-ai-competition-to-build-the-strongest-pokemon-tcg-player-featuring-300000-in-prizes

**Riftbound engines**
- nwc232/RiftboundPlayer (your vendored engine): https://github.com/nwc232/RiftboundPlayer
- chorlick/alpharune: https://github.com/chorlick/alpharune

**Your project files referenced**
- `README.md`, `CLAUDE.md`, `train.cmd`, `package.json`, `sim/rng.ts`
- `engine/README.md`, `engine/VENDORED.md`, `engine/CLAUDE.md`
- `engine/src/decks/collection.ts`, `engine/src/decks/body-rad.ts`
- `engine/reference/CARD-DATA-SOURCE.md`, `engine/reference/mechanic-survey.md`
- `runs/card-todo/STATUS.md`, `runs/card-todo/REVIEW.md`, `runs/tier-ladder/report.md`
- `runs/exit-v9-loop1.log`, `runs/loop-5.log`, `runs/cand5-arena.log`
- `models/exit9/cand-train/train-report.json`
