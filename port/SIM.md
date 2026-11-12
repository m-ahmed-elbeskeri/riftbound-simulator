# The simulator layer in Rust (plan A8)

`riftbound-rs/crates/rb-sim` is what `sim/` does around the engine, so whole
games can be dealt and played without TypeScript. `riftbound-rs/crates/rb-py`
is that from Python (plan B2). The TypeScript stays the oracle, as for
`rb-engine` (`port/BRIEF.md`).

## What exists

| Rust | TypeScript | What |
|---|---|---|
| `rb-sim/src/pool.rs` | `sim/cards.ts` | the card pool in Node's order, `legends`, `battlefields`, `eligibleMain`, `eligibleChampions` |
| `rb-sim/src/deck.rs` | `sim/deck.ts` | `DeckSpec` (key order kept), `instantiate`, `validate_spec`, `sideboard_errors`, `sideboarded`, `random_deck`, `sync_extra_legends` |
| `rb-sim/src/setup.rs` | `sim/setup.ts` | `duel_setup`, and `deal` for `startGame(duelSetup(...))` |
| `rb-sim/src/moves.rs`, `labels.rs` | `sim/moves.ts` | `who_acts`, `legal_moves`: rune payment, group moves, dedupe, same order; labels on request |
| `rb-sim/src/deck.rs` | `sim/deck.ts` | also `mutate`, `crossover`, `deck_key`, `diff_decks` (the deck search, plan C1) |
| `rb-sim/src/agents.rs` | `sim/agents/index.ts` | the `Agent` trait, `make_agent(spec)`, `RandomAgent`, `GreedyAgent`, `PolicyAgent`, `GumbelAgent`, `determinize` |
| `rb-sim/src/game.rs` | `sim/game.ts`, `decisionAt` in `sim/referee/trace.ts` | `Game`: one game between decisions, `apply(pick)`, `step(agents, rng)` or `play(agents, rng)`; the 4,000-decision cap; a throw, from the engine or an agent's look-ahead, ends the game as `error` |
| `rb-sim/src/features.rs`, `entities.rs` | `sim/features.ts`, `sim/entities.ts` | a position as numbers and as entities, read through the layered controller (R477.1.a) |
| `rb-sim/src/settle.rs` | `sim/agents/settle.ts` | `settle` |
| `rb-sim/src/value.rs`, `policy.rs` | `sim/value.ts`, `sim/policy.ts` | loading the model files, `value`, `hold_threat`, `move_rows`, `is_own_goal`, `priors` |
| `rb-sim/src/nn.rs`, `entitynet.rs` | `sim/nn.ts`, `sim/entitynet.ts` | the small networks and the entity networks, forward only |
| `rb-sim/src/jsmath.rs` | V8's `base/ieee754.cc` | `Math.exp`, `log`, `expm1`, `tanh` to the last bit |
| `rb-sim/src/bin/rb-sim-bench.rs` | `sim/cli/bench-engine.ts` | the same measure, one core |
| `rb-sim/src/bin/rb-sim-arena.rs` | `sim/cli/arena.ts`, `arenaPlan` in `sim/gate.ts` | two agent specs on N threads: win rates per matchup, confidence intervals, games/s |
| `rb-sim/src/bo3.rs` | `sim/match-runner.ts` | a best-of-three Match (plan B8): `Match` (the rules), `run_match` (agents with `sideboard`, `battlefield` and `order` calls), `sideboard_options`, `RevealTracker`, and `Episode` (a question at a time) |
| `rb-sim/src/deck_pool.rs`, `bin/rb-deck-pool.rs` | none | the training pool and exam set (plan B1), `decks/pool/manifest.json`: `port/OBS.md` |
| `rb-sim/src/obs/` | none | one decision as fixed tables of integers (plan B2, B3): `port/OBS.md` |
| `rb-sim/src/search/` | none | play-time search around the network (plan B6): `world.rs` the worlds, `tree.rs` pUCT and the leak rule, `regret.rs` payoff tables, `mod.rs` `SearchJob`, a round at a time. `rb-py/src/search.rs` is `env.search(...)`. `plan/STATUS.md`, B6 |
| `rb-py/src/lib.rs`, `obs.rs` | none | `VecEnv`, and `play_random`, `random_deck_json`, `validate_deck_json`, `proper_deck`, `mix`, `obs_schema`, `card_table` |
| `rb-py/src/match_env.rs` | none | `MatchEnv`: single games with a battlefield and turn-order choice, or best-of-three episodes |
| `rb-sim/src/bc_log.rs`, `bc_expert.rs`, `bin/rb-bc-log.rs`, `rb-py/src/bc.rs` | none | games a bot plays, written to shards for behaviour cloning (plan B4): `port/BC.md` |

**Not ported yet:** `describe` (a deck as text), `runeMoves` (for people), the
`mcts`, `expert`, `tree` and `oracle` agents (`make_agent` refuses them by name),
training of any kind (`fit`, `trainMlp`, `trainPolicy`). `--engine rust` and
`rb-node` (A8 item 1) do not exist.

## The pool's order

`port/cards.json` is sorted by id so that its export is the same under vitest;
`randomDeck` indexes into `CARD_POOL`, whose order under Node is per module,
alphabetical by export name (`port/CARDS.md`). Rust does not re-derive that.
`npx tsx sim/cli/export-sim-data.ts` writes the order, as read from `CARD_POOL`
under tsx, into `rb-sim/data/sim-data.json`, with the proper decks (three of
the four are built-in lists, not files). `Pool::standard()` builds both into the
binary, and refuses to load if the two files disagree about which cards exist.
**Run it after `export-cards.ts` whenever a card changes**, and not from vitest.
The random-deck oracle below is what shows the order is right: a wrong one gives
different decks at once.

## A play's variants are bounded, in both

`legalMoves` and `legal_moves` keep at most `PLAY_VARIANT_CAP` (256) variants of one play, variants differing only in
their targets and in what a cost chooses (`boundPlayVariants`, `bound_play_variants`): past it, those with the
fewest targets (`NO_TARGET` is none), then the fewest cards a cost chooses, in the engine's order. Bellows Breath's
"up to three units" with a Legend's three-unit cost, on a board of 85 units, was 202,000 variants; the fourth rented
run's trainer stood an hour in that one step, its memory at 67 GB (`plan/STATUS.md`). The engine's `candidates` and
`legalActions` are unchanged: a bot chooses from fewer, a rule allows the same. `python -m rift.stall_hunt` found the
game: it plays fast games on the Rust engine and replays any step that runs past its limit alone.

## How the move list differs from TypeScript's, on purpose

`legalMoves` keeps every move's next state and label. A Rust `Move` is its
actions, kind and card. `Move::label(&state)` builds the text on request, and
`Move::resolve(&state)` or `into_outcome(&state)` give the next state, taking the
result if generating the list already had it and applying the actions otherwise
(`drop_result` forgets it; the tests check both routes hash alike).
`legal_moves_with_next` is TypeScript's shape, for a search that reads them all.
The list is the same either way: only a mulligan's identity reads a label, and
only an answer or a Show Off's identity reads a result.

`try_action` in `moves.rs` asks `rb_engine::actions::probe_action` when
`needs_result` is false, so an accepted action costs no full application unless
its result is read. One difference from TypeScript's order of events: a throw in
what an accepted action would go on to do appears when the move is applied, not
while the list is built. Either way the game ends as `error`.

`payFor` also remembers each target's answer per rune sequence, and works out
"every rune recycled" only for a target tapping cannot pay. The engine is a pure
function, so this changes the work and not the answers.

## How it is checked

All in `cargo test -p rb-sim` (see below for what a debug build leaves out):

| Test | Against |
|---|---|
| `tests/deck.rs` | `tests/deck-oracle.jsonl` (`sim-diff.ts decks`): the same `randomDeck` text from the same seed, for every Legend and for no Legend; `validateSpec`'s errors in order on broken variants; `sideboarded`'s result |
| `tests/setup.rs` | `port/rng-vectors.json`'s `duelSetup`: both seats' shuffled decks, battlefields, start hash |
| `tests/traces.rs` | `port/traces`, reproduced from seed and decks: start hash, every `lm`, the agent stream's pick for random seats (a greedy seat takes the recorded pick and draws nothing), kind, label, actions, the hash after each action, end hash |
| `tests/fresh_games.rs` | `tests/fresh-games.jsonl` (`sim-diff.ts games`): random-agent games on random legal decks for every Legend, deck text, start and end hash, winner, points, and a hash of every decision |
| `tests/bo3.rs` | `tests/bo3-matches.jsonl` (`sim-diff.ts matches`): whole Matches from their seeds, with the same seeded agents making the three calls. Every call, view and list of sideboard options; each game's seat order, lists, start and end hash and every decision; the winner, what was revealed, and which battlefields stay legal. Then the same Matches through `Episode`, a question at a time. It also fails if the fixture stops covering a sideboard size from 0 to 10, a champion change either way, matches of 2 and 3 games, a removal, or a game with no winner |
| `tests/deck.rs`, `deck_operators_agree` | `tests/deck-ops.jsonl` (`sim-diff.ts deckops`): `mutate` chains from a random deck of every Legend, `crossover`s of them, a Neeko list keeping its legends in step; each list's hash, the mutation's text, `deckKey`, `diffDecks`, `validateSpec` |
| `tests/bots.rs` | see "The bots" below |

`tests/traces.rs` also holds a greedy seat to the recorded pick, with `models/value.json`.

`port/traces` lives only in the main checkout, and the tests look for it up the
tree; they skip with a message if it is absent. When the oracle's behaviour
changes, re-record `port/traces` and regenerate the fixtures:

```
npx tsx sim/cli/export-sim-data.ts
npx tsx sim/cli/sim-diff.ts decks --seed 90000 --out riftbound-rs/crates/rb-sim/tests/deck-oracle.jsonl
npx tsx sim/cli/sim-diff.ts games --games 464 --from 0 --seed 70000 --out riftbound-rs/crates/rb-sim/tests/fresh-games.jsonl
npx tsx sim/cli/sim-diff.ts matches --seed 80000 --out riftbound-rs/crates/rb-sim/tests/bo3-matches.jsonl
npx tsx sim/cli/sim-diff.ts deckops --seed 130000 --out riftbound-rs/crates/rb-sim/tests/deck-ops.jsonl
```

and the bots' recordings, below. `games` takes `--from`, so several processes can
split a run (concatenate their files in order), and `RB_SIM_FRESH=<file or folder>`
points the test at another run. `matches` takes `--from` and `--count`, and
`RB_SIM_BO3=<file>` does the same for its test. A game that disagrees can be recorded
in full with
`trace-record.ts --seed S --decks random:A,random:B --agents random,random`.

## The bots

`greedy` (any model), `policy@value=...;policy=...` (the "network only" spec the
plan's gate names), `gumbel:...@...` and `random` play in Rust, consuming the game's
RNG exactly as TypeScript does. Specs read as they do in `makeAgent`, `hold=0`,
`rest=0` and `settle=1` included; model paths are relative to the working directory,
so run from the repository root. Every model file the differential loads is read as
TypeScript reads it: entity networks, small networks widened to today's features,
linear models realigned by name, a missing policy falling back on the value model.

**Floats agree bit for bit,** everywhere checked. What that took:

- `Math.exp` and friends are V8's fdlibm (`jsmath.rs`): a platform's `exp` may differ
  in the last place. `x ** 2` is `x * x`: fdlibm's `pow` special-cases 2, and
  `sim-diff.ts math` checks that on this Node. Those bits are Node 22's; if a Node
  upgrade changes V8's `ieee754.cc`, `math_agrees_with_v8` fails.
- Model files parse exactly because `serde_json`'s `float_roundtrip` is on.
- Entity rows are `f32`, as the TypeScript's `Float32Array`s are, widened when read.
- Rust does not fuse multiply-adds or reorder sums. `entitynet.rs` does vectorise (AVX2
  if the CPU has it, detected at run time), by running matrix products input by input
  across all outputs: each output's sum still adds the same terms in the same order.

**Differences on purpose:** `usesMight` is not cached per card, because a hand is rarely
walked. An effect is read as JSON in `is_own_goal`, since the TypeScript reads it as an
untyped node. `Math.log2` in the search's round count is an integer ceiling, exact for
the counts it sees. A panic inside an agent ends the game as `error`, as `runGame`'s `try`
does (`Game::step`); the panic's text is not the TypeScript's message.

**A time cap means something else here.** `gumbel:ms=2200,sims=96` is
the benchmark bot as frozen, and Rust gets more simulations in those 2.2 seconds than
TypeScript did: see "Numbers" in `plan/STATUS.md`, A8. The cap is checked after at least
one pass over the live moves, so strength depends on the machine. To measure against the
bot as it was, name the number of simulations, not the milliseconds.

**What looks odd in the TypeScript, copied as written:**

- `sim/agents/index.ts` says of `ROLLOUT_MODEL` that playouts use "a cheap linear model" and
  the value network "judges only the leaf". That holds only for a small network: the test is
  `model.mlp !== undefined`, and an entity model has no `mlp`, so the benchmark bot calls its
  entity network on every legal move at every playout step. It is why 2.2 s buys so few
  simulations, and it may not be what was meant.
- `entities.ts` has inputs `slot0` and `slot1` only, so a unit at a third battlefield (Baron
  Pit) is marked "at a battlefield" with no slot; `moveTag` does tell the slots apart.
- `targetSigns` in `policy.ts` declares `effect?` on its node type and never walks it, so an
  effect wrapped that way is not seen by the own-goal check.
- `gumbelAgent` takes the parent's value unsettled, where `treeAgent` settles it first.

### How it is checked

All in `tests/bots.rs`, `cargo test -p rb-sim --test bots` (a debug build checks
`Math`, the model numbers, 10 decisions of one game and one whole game; `RB_SIM_ALL=1` or an
optimized profile runs everything, about half an hour with other work running):

| Test | Against | What |
|---|---|---|
| `math_agrees_with_v8` | `bots-math.jsonl` (`sim-diff.ts math`) | 4,000,000 seeded values and 105 special inputs (`exp`, `log`, `tanh`, `expm1`, `sqrt`) |
| `models_load_exactly` | `bots-models.jsonl` (`sim-diff.ts models`) | every number in `models/benchmark-v9`, `models/value.json`, `models/exit2/best-*` |
| `decisions_agree_with_typescript` | `bots-cases.jsonl` (`sim-diff.ts cases`) | at every decision: features and entities for both seats, values under the benchmark and linear models, `holdThreat`, kinds, tags, own-goal flags, rows, logits, priors with and without a policy, greedy's scores under both models, next state hash: all as exact bits |
| `games_agree_with_typescript` | `bots-games.jsonl` (`sim-diff.ts botgames --set core`) | 14 pairs of agents through `runGame`, both seats, the proper decks and random legal decks: pick, list size, kind, `lastValue` at every decision; steps, reason, winner, points, turn, end hash |
| `gumbel_games_agree_with_typescript` | `gumbel-games.jsonl` (`botgames --set gumbel`, `--set gumbel96`) | the same, also `lastSearch` (rows, improved policy, q), with a simulation cap and a fixed seed |

To regenerate (each takes `--from` and `--games`, to split over processes and concatenate
in order; run from the repository root, with tsx):

```
T=riftbound-rs/crates/rb-sim/tests
npx tsx sim/cli/sim-diff.ts math --out $T/bots-math.jsonl
npx tsx sim/cli/sim-diff.ts models --out $T/bots-models.jsonl
npx tsx sim/cli/sim-diff.ts cases --games 120 --from 0 --seed 110000 --out $T/bots-cases.jsonl
npx tsx sim/cli/sim-diff.ts botgames --set core --games 282 --from 0 --seed 120000 --out $T/bots-games.jsonl
# gumbel-games.jsonl is these, concatenated. TypeScript took hours on this PC.
npx tsx sim/cli/sim-diff.ts botgames --set gumbel --games 32 --from 0 --seed 120000 --out a.jsonl
npx tsx sim/cli/sim-diff.ts botgames --set gumbel --games 8 --from 128 --max-steps 50 --seed 120000 --out b.jsonl
npx tsx sim/cli/sim-diff.ts botgames --set gumbel96 --games 2 --from 0 --max-steps 30 --seed 120000 --out c.jsonl
npx tsx sim/cli/sim-diff.ts botgames --set gumbel96 --games 2 --from 8 --seed 120000 --out d.jsonl
```

Each game has its own seed (`seed + g`), so the Gumbel recording can be made one game a
file (`--games 1 --from <g>`, the same `--set` and `--max-steps` as its batch) and the files
concatenated in the batches' order: a reboot then costs the game in progress, and skipping
the files already written resumes it. Two processes can split the games between them. That
is how it was re-recorded on 2026-11-03 (44 games, from 30 s to 30 min each), and the result
matches Rust's games line for line.

When a hash differs: `--dump <dir>` writes the text behind it, one file a game, and
`RB_BOTS_DUMP=<dir>` with `RB_BOTS_ONLY=<g,...>` writes Rust's, to `diff`. `RB_BOTS_CASES`,
`RB_BOTS_GAMES` and `RB_GUMBEL_GAMES` point the tests at other recordings.

### The arena

```
rb-sim-arena --a <spec> --b <spec> [--decks yi,vex,kennen,irelia] [--deals 4] [--seed 31000]
             [--threads 8] [--schedule matchups|arena] [--games 40] [--out games.jsonl]
```

Run from the repository root. `--schedule matchups` (the default) is `arenaPlan`, the
gate's: A plays the first deck of every directed matchup, `--deals` deals each, both seats,
one seed a deal. `--schedule arena` is `sim/cli/arena.ts`'s rotation, to compare with `npm
run arena` game for game. `--out` writes one line a game, with a hash of its actions.
`RB_SAMPLE=<out.txt>` profiles the first thread (build with `debug="line-tables-only"`,
and set `_NT_SYMBOL_PATH` to the folder of the `.pdb` if names do not resolve).

## How to run it

From `riftbound-rs/`, with the shared target directory and a profile of your own
(`port/PORT-LOG.md`, "Building on this PC"):

```
cargo test -p rb-sim                                    # debug: all the deck and setup checks, 2 traces for 40 steps, 1 fresh game
RB_SIM_ALL=1 cargo test -p rb-sim                       # debug, everything (slow)
cargo test -p rb-sim --config 'profile.sim-rel.inherits="release"' --profile sim-rel -- --nocapture
cargo run -p rb-sim --bin rb-sim-bench --config 'profile.sim-rel.inherits="release"' --profile sim-rel -- 100 1
```

The optimized run reproduced all 30 traces in about 2 minutes and all 464 fresh
games in 44, on this PC with other builds running: the fresh games take a state
hash after every action, which is most of that. The engine recurses as the
TypeScript does, so run game code through `rb_sim::on_big_stack`, as the tests and
the bench do.

## Python

`rb-py` is outside the workspace's `default-members`, because it links against a
Python install; PyO3 0.30 came from crates.io with nothing vendored.

```
cargo build -p rb-py --config 'profile.sim-rel.inherits="release"' --profile sim-rel
python riftbound-rs/crates/rb-py/smoke_test.py <target dir>/sim-rel/rb_py.dll
```

Cargo writes a `.dll` and Python imports a `.pyd`, so the smoke test copies it to a
temporary folder under that name. A training script would do the same or use
maturin.

```python
env = rb_py.VecEnv(4096, seed=1, decks="pool", threads=8)   # or "random", "exam", a list of aliases or deck JSON, {"p1": [...], "p2": [...]}
env.observe()             # every decision as NumPy arrays, port/OBS.md: what training reads
env.labels()              # training labels for the auxiliary heads, never inputs
env.awaiting()            # the games waiting on a decision: normally all of them
env.move_counts()         # each game's number of legal moves
env.actor(g)              # "p1" or "p2"
env.moves(g)              # [{kind, card, actions (JSON text), label}], labels=False skips the text
env.state_json(g)         # the whole state as JSON text
env.info(g)               # seed, episode, steps, turn, both decks as JSON
finished = env.step({g: move_index, ...})   # or a list with one index per awaiting game
finished = env.step_random()                # every game takes the random agent's move
env.restore([(g, episode, moves), ...])     # deal that episode again and replay its moves: a resumed trainer's games
picks = env.agent_picks(spec, games)        # a make_agent spec's move per game, on the threads, to send to step
env.set_built([(id, deck_json), ...])       # with VecEnv(..., builder_share=s): the deck builder's decks for new games (plan C7b)
env.built_slots()                           # [(g, seat, id, deck_json)] of games holding one; restore(..., built=that) deals them again
env.built_seats()                           # [(g, seat, id)]: the same without the deck, cheap enough for every step
```

`step` releases the interpreter and works on `threads` scoped threads, each on a
big stack. A finished game comes back as a dict (`winner`, `reason`, `steps`, ...)
and its slot is dealt again at once with a seed from `mix(seed, 0x9a3e, slot,
episode)`. An engine panic ends that game with reason `error`; it does not take
the process down.

**The cost of JSON, measured by the smoke test:** `state_json` takes 0.29 ms and
62 KB for a state, and `moves` 0.14 ms for a list with labels. That is for looking
at, not for training: read for 4,096 games at every step it would be about 250 MB
and over a second per step on one core, under the interpreter lock. `env.observe()`
replaces it with arrays filled in the worker threads (`port/OBS.md`).

### Matches: `MatchEnv`

```python
env = rb_py.MatchEnv(1024, seed=1, decks=["yi", "irelia", deck_json], bo3_share=0.25, threads=8)
env.awaiting()            # the slots waiting on a decision: normally all of them
env.kinds()               # each slot's kind: "sideboard", "battlefield", "order", "game"
env.move_counts()         # each slot's number of options
env.actor(g)              # the side deciding: "a" or "b" (env.seat(g) is "p1" or "p2" in a game)
env.moves(g)              # the options, in order, for every kind
env.match_view(g, "a")    # what a side may see: wins, its list and plan, legal battlefields, seen_before
env.seen_before(g, "a")   # base card id to copies: side a's seen-before tokens
env.state_json(g)         # the game as JSON text, or None between games
env.start(g, seed, a, b, bo3=True)   # put a chosen episode in a slot, for paired seeds and replays
finished = env.step({g: option, ...})   # or a list with one option per awaiting slot
finished = env.step_random()
```

`bo3_share` is the share of episodes that are whole Matches, the rest being one
game with a battlefield and turn-order choice (plan B8's training order, step 2):
0.0 is that alone, 1.0 is all Matches. Match decisions are ordinary decisions: the
same `moves`, `step` and answer by index, with a `kind` to read. `done`, `exchange`
and `champion` for sideboarding, `battlefield`, `first` and `last`.

**Simultaneous picks.** A slot asks one question at a time: battlefields of side a
and then side b, sideboards likewise. Python answers each like any other decision.
The first answer is held back: nothing shown for side b (`moves`, `decision`,
`match_view`) changes until both battlefields are in, when `picks.opponent` fills in
for both at once. So score side b without side a's answer in its input, and it is
as if they chose together. To score both in one batch, read both `match_view`s at
side a's question, and send side b's answer on the next step.

A list with no `sideboard` has no sideboard decisions. Sideboarding is steps: each
`exchange` brings in one registered sideboard card (at most once, so 10 steps at
most, and a card brought in stays) and `done` ends it. An exchange that takes out
the champion's last copy names the new champion in `champion`, because the deck
needs one at every step; the `champion` kind changes it alone, once. Any legal plan
can be reached.

`step` returns a dict per finished game (`type: "game"`, with `record` or
`no_result`) and per finished episode (`type: "episode"`, with `winner`, `wins`,
`games`, `kind`), and that slot is dealt again at once. A game with no winner, at
the move limit, with no legal move or from an engine error, stops the Match with
`winner: None`: no win, no battlefield removed (`sim/match-runner.ts`, top comment).

**As arrays:** `env.observe()`, `env.labels()`, `env.restore(...)`, `env.agent_picks(spec, slots)`
as `VecEnv`'s, with a `kind` per slot and `actor` the side (`port/OBS.md`, "Between games"). `after=True`
fills the after-state tables. `side_steps=True` asks a sideboard exchange in two steps, a card and then
what goes out, and `moves` lists `bring_in` at the first: what a network chooses from, since 250 exchanges
will not fit its 96 action rows. A Rust agent has no idea about match decisions, so `agent_picks` presents a
battlefield and chooses the order at random, from a stream named by the slot's seed, and never sideboards.
`deck_sampling`, `legend_share`, `random_share` and `builder_share` (with `set_built`, `built_slots` and `restore`'s
`built`) as `VecEnv`'s (`port/OBS.md`, "Sampling").

A check: `python riftbound-rs/crates/rb-py/match_env_test.py <dll> [matches to replay]`
replays recorded Matches through the environment and checks the hidden picks, R486.5
and single games. **Not there yet:** generated sideboards for `decks="random"` (no
random list has one, so no sideboard decisions), and simulation targets as a training
signal (plan B8): `python/rift/README.md` says what is learned and how.

**Threads:** the same 1,280 early-game decisions on 32 games took 3.8 to 5.5 s on 1
thread, 1.4 to 2.3 s on 4 and 1.4 s on 8, with other agents' builds running. That
is noisy, and it is early-game decisions, which are cheaper than the average one.
Only 32 games at once have been run, not the plan's 4,096, and not for 24 hours.

## Speed

Measured in `plan/STATUS.md`, section A7: about 18x the TypeScript's move list on
the `fast` profile. Train on `--profile fast`; a full build takes about 8 minutes.
Getting to the plan's 1,000 games/s is design work (integer ids in the hot paths,
incremental characteristics, direct legal-move generation), written up in that
section.

`rb-sim` uses only `rb-engine`'s public functions.
