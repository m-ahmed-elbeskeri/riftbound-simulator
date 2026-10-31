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
| `rb-sim/src/agents.rs` | `sim/agents/index.ts` | the `Agent` trait and `RandomAgent` |
| `rb-sim/src/game.rs` | `sim/game.ts`, `decisionAt` in `sim/referee/trace.ts` | `Game`: one game between decisions, `apply(pick)` or `play(agents, rng)`; the 4,000-decision cap; a throw ends the game as `error` |
| `rb-sim/src/bin/rb-sim-bench.rs` | `sim/cli/bench-engine.ts` | the same measure, one core |
| `rb-sim/src/deck_pool.rs`, `bin/rb-deck-pool.rs` | none | the training pool and exam set (plan B1), `decks/pool/manifest.json`: `port/OBS.md` |
| `rb-sim/src/obs/` | none | one decision as fixed tables of integers (plan B2, B3): `port/OBS.md` |
| `rb-py/src/lib.rs`, `obs.rs` | none | `VecEnv`, and `play_random`, `random_deck_json`, `validate_deck_json`, `proper_deck`, `mix`, `obs_schema`, `card_table` |

**Not ported yet:** `mutate`, `crossover`, `deckKey`, `diffDecks`, `describe`
(the deck search, plan C1), `runeMoves` (for people), and every agent but random
(greedy needs the value model). `--engine rust` and `rb-node` (A8 item 1) do not
exist.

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

`port/traces` lives only in the main checkout, and the tests look for it up the
tree; they skip with a message if it is absent. When the oracle's behaviour
changes, re-record `port/traces` and regenerate both fixtures:

```
npx tsx sim/cli/export-sim-data.ts
npx tsx sim/cli/sim-diff.ts decks --seed 90000 --out riftbound-rs/crates/rb-sim/tests/deck-oracle.jsonl
npx tsx sim/cli/sim-diff.ts games --games 464 --from 0 --seed 70000 --out riftbound-rs/crates/rb-sim/tests/fresh-games.jsonl
```

`games` takes `--from`, so several processes can split a run (concatenate their
files in order), and `RB_SIM_FRESH=<file or folder>` points the test at another
run. A game that disagrees can be recorded in full with
`trace-record.ts --seed S --decks random:A,random:B --agents random,random`.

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
env = rb_py.VecEnv(4096, seed=1, decks="pool", threads=8)   # or "random", "exam", a list of aliases or deck JSON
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
