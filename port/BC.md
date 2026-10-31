# Behaviour cloning (plan B4)

Warm-starting the play network from the champion: games a Rust bot plays with every decision
written down, a trainer that copies the moves and predicts the winner, and the check that the
new network alone is about the old one alone. Measured numbers are in `plan/STATUS.md`, B4.

**All of it, from one config:**

```
python -m rift.bc_warmstart --config python/rift/configs/bc-small.yaml      # from the repository root
```

Build, generate, train, check, in that order; `--steps generate,train` for some of them. Each step
can be run again and goes on from where it stopped. `configs/bc-cloud.yaml` is the same at the plan's
size, for a rented GPU, and has never been run. Set `CARGO_TARGET_DIR` if the target directory is
not `riftbound-rs/target`.

**After the deck pool or a card changes,** rerun all of it, with new `path`s and a new `run_dir`:

- The pool and the cards are built into `rb-bc-log` and `rb_py`, so `build` has to come first.
- A shard holds card rows and effect token ids, which change when a card adds a token. Shards are
  stamped with `obs_fingerprint` (tables, card table, vocabulary), and `rift.bc` refuses another
  build's. `generate` refuses to add to a directory made with another pool or card table.
- A checkpoint is refused too (`bc_checkpoint.py`, `port/OBS.md`): loading does not remap yet.
- The expert games stop replaying further each time rules change, so their count may fall.

| Where | What |
|---|---|
| `python/rift/bc_warmstart.py`, `configs/bc-small.yaml`, `bc-cloud.yaml` | the whole run from one config |
| `rb-sim/src/bc_log.rs`, `bin/rb-bc-log.rs` | playing and writing shards, and reading them in Rust |
| `rb-sim/src/bc_expert.rs` | `models/expert/sources.json` replayed as observations |
| `rb-py/src/bc.rs` | `rb_py.log_games`, and `rb_py.DuelEnv`: one seat a Rust bot, one seat Python |
| `python/rift/bcdata.py` | reading shards in Python, batches |
| `python/rift/bc.py`, `configs/bc-small.yaml` | the trainer |
| `python/rift/bc_checkpoint.py` | the checkpoint, in one function |
| `python/rift/bc_eval.py` | the head-to-head |
| `rb-sim/tests/bc_log.rs`, `rb-py/bc_log_test.py` | the checks |

## Logging

Build with `bc-fast` (`port/PORT-LOG.md`, "Building on this PC"), and run from the repository
root, because paths in a spec are relative:

```
rb-bc-log play --spec "policy@value=...;policy=..." --out runs/bc/policy --games 6000 --source policy \
    --seed 1 --decks pool --threads 8 --shard-games 250
rb-bc-log expert --sources models/expert/sources.json --out runs/bc/expert --log <the log, if not where sources.json says>
```

From Python: `rb_py.log_games(out, spec, n_games, seed=1, decks="pool", threads=4, shard_games=250)`.

- **A game is a slot.** Slot `i` is `VecEnv(n, seed, decks)`'s slot `i`, episode 0: same seed, same
  decks. `--first` and `--games` name a range, so a run can be split.
- **Starting again goes on.** A run skips slots its directory already holds. A crash loses the
  games not yet in a shard, never part of one (a shard is written and then renamed).
- **`--max-seconds`** starts no game after that long, for a slow bot.
- **`--noise p`**: with chance `p` at a real decision, play a uniformly random move instead.
  The bot still chooses, on its own stream, and `label` says what it chose. So the network sees
  positions off the bot's own path with the bot's answer to them. The winner of such a game is
  a noisier value target.
- **An engine error drops the game**: it goes in the shard's `dropped` list with no decisions,
  and the run prints it. Stop and read it: none has happened.

## A shard

`shard-00000.rbbc`: `RBBC1\n`, a `u32` header length, a JSON header, then zlib blobs.

The header says `source`, `spec`, `base_seed`, `noise`, `tables` (name, capacity, columns),
`decks` (JSON text), `decisions`, `raw_bytes`, `arrays` (name, dtype, shape, offset, bytes), and
per game `index`, `seed`, `decks`, `winner` (a seat), `reason`, `steps`, `turn`, `points`, `first`,
`decisions`, `ms`.

| Array | Shape | What |
|---|---|---|
| `game_index` | `(n)` | which game of this shard (`game` is the table) |
| `step` | `(n)` | which decision of that game |
| `actor` | `(n)` | the seat deciding, 0 or 1 |
| `legal` | `(n)` | how many legal moves, past `ACTION_CAP` included |
| `pick` | `(n)` | the move played: these reproduce the game |
| `label` | `(n)` | the move the bot chose: differs from `pick` only with `--noise` |
| `result` | `(n)` | 1 if the seat deciding won, 0 if it lost, -1 if nobody did |
| `counts` | `(n, tables)` | each table's rows in use |
| each table | `(rows, columns)` | its rows in use, decision after decision |
| `ability_effect`, `gained_effect` | `(rows, 48)` | as the `ability` and `gained` rows |

The tables are `VecEnv.observe()`'s, cut to the rows in use: `port/OBS.md` says rows fill from the
top with no holes, and a logged game panics into `dropped` if one does not. `label >= 96` means the
bot chose a move past `ACTION_CAP`, which the network is not offered: such a decision teaches the
value only.

```python
from rift.bcdata import Decisions, batches_of, shards_in, to_device
data = Decisions(shards_in("runs/bc/policy")[:3])     # shards end to end, in RAM
batch = to_device(data.arrays(index_array), "cuda")   # padded to this batch's longest
out = net(batch, heads="policy_value", cut=True)
```

## Training

`python -m rift.bc --config python/rift/configs/bc-small.yaml [--resume]`, from the repository root,
with `RB_PY_DLL` set. `DEFAULTS` in `bc.py` is every setting; another key is refused.

- **Validation is whole shards**, every `val_every`th of each source, and a shard holds whole
  games. The trainer refuses a game on both sides.
- **Streaming.** A group reads `shards_per_group` from each source and keeps `keep` of their
  decisions, chosen at random, so it is many games and a few decisions of each. It is shuffled,
  then sorted by size within each `bucket` and cut into batches of at most `batch` decisions and
  `tokens` decisions x longest decision. **Few games with all their decisions does not work:**
  every decision of a game shares its winner, and the value head learned who won those games, 0.19
  in training and 1.09 on validation, against 0.69 for a constant. Watch the two together.
- **Targets.** Policy: cross-entropy over legal rows toward `label`, on decisions with a real
  choice and `label` under the cap. Value: the seat deciding won, 0.5 if nobody did. `forced_keep`
  keeps a share of one-move decisions, on top of `keep`, for the value.
- **The value head is fitted twice.** 15,000 games are 15,000 win or loss labels, and the network
  learns them: validation log loss fell to 0.53 and rose past a constant's 0.69 while the policy kept
  improving. So training ends by freezing the body and fitting a new value head on games kept out of
  training (`value_refit: true`), with a fifth of them saying when to stop. `final-before-refit.json`
  and `final.json` are the two. **The checkpoint to use is `final.pt`.** `best.pt` is chosen by
  policy loss and keeps the overfitted head.
- **Out of memory:** the batch splits and the limits drop by a fifth. At 32 decisions it waits
  and tries again until `max_minutes`.
- **Checkpoints:** `latest.pt` with the optimizer and streams for `--resume`, `best.pt` by policy
  loss on the validation sample, `final.pt` with the refitted value head. `log.jsonl` has every line.

**Starting PPO from one:** `network_state` in `bc_checkpoint.py` writes `identity` (schema, effect
vocabulary, card ids and names, hash of the card table) and `net` (a `state_dict`), the same keys
`rift.train` writes on the PPO branch. Check `identity`, then `net.load_state_dict(state["net"])`.
`net_config` says the preset's sizes.

## The head-to-head

```
python -m rift.bc_eval --checkpoint runs/bc/run-small/best.pt --sets proper,exam --deals 25 --out runs/bc/h2h.json
```

The schedule is `arenaPlan`'s: every directed matchup, `--deals` deals each, and each deal on one
seed with the network in each seat. So a deal is two games that share a shuffle, and the paired
interval, which takes a deal as one unit, is the one to read.

`rb_py.DuelEnv(slots, plan, spec, threads=4)`: `plan` is a list of `(seed, deck, deck, python seat)`.
`env.start()`, then `env.observe()` and `env.step({slot: move})` as `VecEnv`'s until `env.done`.
Finished games come back as dicts, with `plan`, `python_won`, `winner`, `reason`.

## Checks

`cargo test -p rb-sim --test bc_log`: from a shard alone, every decision's arrays byte for byte
(padding included) and the end of the game. `python riftbound-rs/crates/rb-py/bc_log_test.py <dll>`:
the same against `VecEnv.observe()` with the random agent, the benchmark network, off-policy moves
and Gumbel; then `DuelEnv`, answering each seat in turn from the log, gives the same games and arrays.
