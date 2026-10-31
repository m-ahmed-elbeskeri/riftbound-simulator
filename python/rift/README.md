# rift: the play network and its trainer

Plan B3 and B5 (`plan/PLAN.md`). `port/OBS.md` is the observation; `plan/STATUS.md`, section
B5, has what has been measured. Everything runs from `python/`, with Python's torch, numpy,
pyyaml, psutil and tensorboard, and a built `rb_py`:

```
cargo build -p rb-py --config 'profile.ppo-fast.inherits="fast"' --profile ppo-fast    # in riftbound-rs/, port/PORT-LOG.md
export RB_PY_DLL=<target dir>/ppo-fast/rb_py.dll
```

## Commands

```
python -m rift.train --config rift/configs/local.yaml --run mine     # runs/ppo/mine/
python -m rift.train --config rift/configs/local.yaml --run mine --resume
python -m rift.curve ../runs/ppo/mine/log.jsonl                      # the curve, as a table
python -m rift.evaluate --a ../runs/ppo/mine/latest.pt --b random    # or --b <another checkpoint>
python -m unittest rift.test_ppo                                     # the machinery, about a minute
python -m rift.check                                                 # the network
tensorboard --logdir ../runs/ppo
```

`--updates` and `--max-minutes` override the config's. A run stops by itself at either, on
Ctrl-C, or when free RAM stays under `run.ram_stop_mb`, and checkpoints first.

| Config | For |
|---|---|
| `configs/overfit.yaml` | Yi against Vex: is it learning at all? About 10 minutes |
| `configs/local.yaml` | This PC, on `pool` |
| `configs/cloud.yaml` | A rented GPU at the plan's size. **Never run**; it says what to check |

Every setting is in `config.py`, with the plan's table as the defaults. A key it does not
know is refused.

## How it works

**A step.** `env.observe()`, then each game's deciding seat goes to whoever controls it:
the live network (kept), or an opponent (not kept). Each is one batched call. A move with
one legal option needs nobody (`ppo.skip_forced`).

**Rollouts.** `rollout.py` keeps rows in use, about 2.6 KB a decision on `pool`. A seat's
last decision in a window is held over, because nobody has seen its successor yet: it
bootstraps the one before it now, and is trained on next window. GAE runs over a seat's
own decisions. Game end gives +1 or 0, and no reward otherwise. A game with no winner
gives both seats 0 (`ppo.no_winner: loss`), because at 0.5 a stall would pay whoever is
behind. An engine error drops the game's rows in that window, and it is logged and counted.

**The update.** `ppo.py`: random minibatches, each sorted into chunks of about the same size
so one long game does not pad the rest, gradients added over chunks. Auxiliary heads: the
opponent's next verb and card, hidden cards, the opponent's list, and the effect encoder's
side task. Match value and battlefield wait for B8.

**Name dropout is drawn once per window** and holds for playing and for that window's
update. Otherwise the update would score moves with a different network from the one that
played them, and the policy ratio would be noise.

**The league.** `league.py`: `live_share` self-play, `snapshot_share` against snapshots by
PFSP, `fixed_share` against fixed opponents. New games draw from `active_snapshots` at a
time, changing every `rotate_every` updates, because every network asked per step costs a
forward pass of its own.

**Opponents.** Anything with `act(ctx, games)` returning a move per game is one. Name a fixed
one in `league.fixed`, `eval.opponents` or `rift.evaluate --b`:

| Name | What |
|---|---|
| `random` | The project's random agent, `rb_sim::RandomAgent`: 80% of the time a move that is not a pass |
| `uniform` | Uniform over legal moves. It ends its turn so often that it is much easier to beat |
| `greedy` | `models/value.json`, one ply |
| `benchmark` | `models/benchmark-v9` with no search: **B5's gate** |
| anything else | A `rb_sim::make_agent` spec, with paths from the repository's root |

Rust agents run through `env.agent_picks(spec, games)`, on the worker threads. A pick draws from
a stream named by the game's seed and step, so a resumed game goes on the same way.
`make_agent` plays a hand-tuned model if a file is missing, so `league.agent_spec` refuses that
first. These agents are much slower than a network's batch at low game counts (about 3 ms a
decision for `benchmark`), so they stay at low weight.

**Checkpoints.** `latest.pt`, `u0.pt`, every `keep_every` updates a copy, and each snapshot once
in `snapshots/`, which a checkpoint needs beside it: keep the run's folder together. Network,
optimizer, scaler, league, RNG streams, update count, rows held over, and each game in
progress as its seed and moves, which `env.restore` replays. On CPU in deterministic mode a
resumed run is bit-for-bit the run that did not stop (`test_ppo`). On a GPU it is the same
games and the same state, but floating point is not promised to repeat. Loading refuses a
checkpoint from another observation, card table or effect vocabulary, and resuming refuses a
different `seed`, `env` or `net`, or games in progress on other lists: `decks: pool` is whatever
`decks/pool/manifest.json` says that day, through `rb_py`. After the lists change, start a new run
with `init_from`, which keeps the network if the cards are the same. After a card changes, that is
refused too, and it needs remapping by name, as `python/entity_net.py`'s `widen_embedding` does,
which is not built.

**The file.** `torch.load(path, weights_only=False)`: a dict with `format` (`rift-ppo/1`),
`update`, `config`, `identity` (`schema`, `effect_vocab`, `card_ids`, `card_names`,
`card_table_sha256`), `net` (a state dict on the CPU), and the rest for resuming. `rift.evaluate`
and `init_from` read only `config`, `identity`, `net`, so a behaviour-cloning run that writes those
can be played and trained on.

## Play-time search (plan B6)

`net+search:sims=N,worlds=K` is the network with search around it, for `rift.evaluate`:

```
python -m rift.evaluate --a ../runs/ppo/mine/latest.pt --agent net+search:sims=64,worlds=16 --b net --decks proper --modes greedy --group 16
python -m rift.evaluate --a ../runs/ppo/mine/latest.pt --agent net+search:sims=64,worlds=16 --b benchmark --decks proper --modes greedy --group 16
python -m unittest rift.test_search
```

`--b net` is the same checkpoint alone. `--group` plays that many deals at a time, each group
on a seed of its own, because a search holds a tree per world per game. `--json` is written
after every group, with what the search cost.

| Setting | Default | What |
|---|---|---|
| `sims` | 64 | Simulations per decision, over all its worlds. The root's own evaluation is free |
| `worlds` | 16 | Fillings of what the seat cannot see. Each is also a deck order, so a draw's "RNG seed" |
| `sampler` | `uniform` | `uniform`: `randomDeck`'s recipe around what has been seen. `heads`: the hidden-card and decklist heads, within the same limits |
| `c_puct` | 1.5 | pUCT's exploration |
| `fpu` | 0 | How far below the network's value an unvisited move reads |
| `surprise` | 0.65 | The opponent shows a private card that the network gave under this: nothing below is searched. 0 is off |
| `table` | 0 | Options per side at a chain or a showdown, solved by regret matching once a table has about two visits a cell. 0 is plain pUCT there, and measured no worse |
| `rm_iterations` | 64 | Regret matching's iterations (four times that for the final answer at the root) |
| `ms` | 0 | A time cap per decision, checked between batches. **Measure with `sims`**: a time cap does not carry over between machines, and breaks repeating (`plan/STATUS.md`, A8) |
| `transpositions` | 1 | Lines that reach one position share a node |
| `seed` | 0 | With the game's seed and step, what every world is drawn from |

**How it runs.** `rift/search.py` calls `env.search(games, ...)`, then answers `job.requests()`
with one network pass until it returns 0. The trees run in Rust between calls (`rb_sim::search`),
each until it needs the network, so one batch covers every world of every game, and a position
two worlds ask about, or one seen before, is asked once. `plan/STATUS.md`, B6, has what it costs.

## Reading the log

`log.jsonl` has a line per update, `eval` pass, `engine_error`, `resume` and `end`. TensorBoard
has the same numbers. After a crash, updates between the last checkpoint and the crash appear
twice; the later line is the one that counts.

- **`ratio` is not logged, it is tested.** `approx_kl` over about 0.02 or `clip_fraction` over
  about 0.2 mean the updates are too big.
- **`value_accuracy`:** over decisions in games that ended this window, how often the value head
  called the winner. Early moves are hard to call, so 1.0 is not the goal.
- **`explained_variance`** of the value head on the returns.
- **`entropy_choices`:** nats per real choice.
- **`league_<name>_win_rate`:** the live network against that opponent, fading old results,
  with a prior of 1 win in 2 games. It is what PFSP reads.
- **`eval`** is the number to trust: fixed deals, both seats, argmax and sampled, against random
  with a paired confidence interval, on `exam` and `proper`.
