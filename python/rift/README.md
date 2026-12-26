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
python -m rift.evaluate --a ../runs/ppo/mine/latest.pt --match --decks proper,exam,heldout   # plan B8's gate
python -m rift.bftable --a ../runs/ppo/mine/latest.pt --decks proper  # what each battlefield pair and turn order is worth
python -m rift.sideguide --a ../runs/ppo/mine/latest.pt --deck irelia --against yi   # a sideboard guide
python -m rift.meta matrix --decks tournament --seeds 32 --run ../runs/metagame/pool   # plan C5, below
python -m unittest rift.test_ppo                                     # the machinery, about a minute
python -m unittest rift.test_match                                   # the match layer, about three
python -m unittest rift.test_match_learning                          # the match rows' KL, entropy and weights, a few
python -m unittest rift.test_meta                                    # the metagame tools, seconds
python -m rift.builder warmstart                                     # the deck builder (C7a), below
python -m unittest rift.test_builder                                 # the deck builder, a minute or two
python -m unittest rift.test_builder_train                           # the deck builder in training (C7b), about a quarter of an hour
python -m unittest rift.test_netplay                                 # the viewer's network bot, under a minute
python -m unittest rift.test_exploit                                 # exploiters, below, a few minutes
python -m rift.check                                                 # the network
tensorboard --logdir ../runs/ppo
```

`--updates` and `--max-minutes` override the config's. A run stops by itself at either, on
Ctrl-C, or when free RAM stays under `run.ram_stop_mb`, and checkpoints first. `--until N` stops
it the same way at update N without changing `run.updates`, which the learning-rate and entropy
schedules are spread over. `--set key.path=value`, as often as needed, sets anything a config can,
read as YAML (`--set league.target=../runs/x.pt --set eval.every=0`); the checkpoint keeps the
merged settings, and `config.yaml` lists the `--set`s under the file.

| Config | For |
|---|---|
| `configs/overfit.yaml` | Yi against Vex: is it learning at all? About 10 minutes |
| `configs/local.yaml` | This PC, on `pool` |
| `configs/match-local.yaml` | This PC, on `pool`, with the match decisions and a quarter of the episodes best-of-three |
| `configs/cloud.yaml` | A rented GPU at the plan's size: the first rented run |
| `configs/cloud-continue.yaml` | The second rented run, from the first's network, overlapped |
| `configs/cloud-next.yaml` | The next one, from the second's network: twice the best-of-threes, `match.entropy` (below), and the deck builder at a tenth of the games (C7b, below), with the held-out lists in each evaluation. Not run |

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
side task. Match value and battlefield train on match decisions, below.

**Name dropout is drawn once per window** and holds for playing and for that window's
update. Otherwise the update would score moves with a different network from the one that
played them, and the policy ratio would be noise.

**Decks.** `env.decks: pool` deals the tournament lists, each seat drawn by `env.deck_sampling`
(`port/OBS.md`, "Sampling"). `env.deck_sampling.random`, 0 by default, is the share of seats dealt a
random legal deck instead, so the network learns Riftbound beyond the pool's matchups; the log's
`random_deck_games` (either seat) and `random_deck_seats` count them. At 0 every deal is what it was,
and a checkpoint from before the setting resumes as 0. `env.deck_sampling.builder`, 0 by default, is the share of
games with a deck of the learned deck builder in one seat ("Deck builder in training", below).

**The league.** `league.py`: `live_share` self-play, `snapshot_share` against snapshots by
PFSP, `fixed_share` against fixed opponents. New games draw from `active_snapshots` at a
time, changing every `rotate_every` updates, because every network asked per step costs a
forward pass of its own.

**Exploiters** (AlphaStar's main exploiters, `rift/exploit.py`). Self-play and snapshots share the
live network's blind spots, so nothing in them punishes, say, spending every rune with no answer held
back. An exploiter is a run trained only to beat a frozen copy of the main network; its network then
joins the main run's league, and the main network has to fix what it found.

| Setting | Default | What |
|---|---|---|
| `league.target` | null | An exploiter's run: a checkpoint, or a network file, whose network is a frozen opponent (`NetworkOpponent`). Copied to `league/target.pt` in the run's folder. Start from it too, with `init_from` |
| `league.target_share` | null | The share of games against the target; null is all of them once a target is set. The other shares split the rest |
| `run.stop_win_rate` | null | With a target: checkpoint and stop once the live network's win rate against it reaches this. The rate is `league_target_win_rate`'s, decayed by `pfsp_decay` (0.995: about the last 200 games) with a prior of one win in two |
| `run.stop_min_updates` | 0 | Not before this many updates, and never before the first. Otherwise it stops at `run.updates` |
| `league.exploiter_dir` | null | The main run: every `.pt` file there joins the league as an `exploiter`, named `x-` and the file's name |
| `league.exploiter_share` | 0 | The main run's games against exploiters, by PFSP among the active ones. The live, snapshot and fixed shares split the rest in their proportions |
| `league.active_exploiters` | 1 | How many of the `active_snapshots` networks a step runs may be exploiters, so exploiters cost no extra forward passes |

The main run looks in `exploiter_dir` between updates (at the start, on resuming, and after every update),
so the next `rotate` can choose a new one. A file's weights are copied to `league/` in the run's folder,
so a checkpoint needs nothing outside it, and the folder's names it has seen are in the checkpoint, so none
joins twice. A file trained on other cards or of another shape is refused and logged (`exploiter_refused`);
one that does not read is tried again next time (`exploiter_unreadable`), so write files there atomically, as
`rift.exploit export` does. Exploiters are never retired. A checkpoint from before exploiters resumes, with
none.

The log gains `target_win_rate` and `target_games` in an exploiter's run, and `exploiters` (how many are in
the league) and `league_x-<name>_win_rate` (the main network against each) in the main run. One round by hand,
from `python/`:

```
python -m rift.exploit export ../runs/ppo/mine/latest.pt ../runs/ppo/mine-r1.pt
python -m rift.train --config rift/configs/local.yaml --run mine-x1 --set init_from=../runs/ppo/mine-r1.pt --set league.target=../runs/ppo/mine-r1.pt --set run.updates=50 --set run.stop_win_rate=0.65 --set run.stop_min_updates=10 --set eval.every=0
python -m rift.exploit export ../runs/ppo/mine-x1/latest.pt ../runs/ppo/mine-exploiters/r1.pt
python -m rift.train --config rift/configs/local.yaml --run mine --resume --set league.exploiter_dir=../runs/ppo/mine-exploiters --set league.exploiter_share=0.15
```

The cloud job does this in a loop (`port/CLOUD.md`, "Exploiters").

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
different `seed`, `env` (but for `env.deck_sampling.builder`) or `net`, or games in progress on other lists: `decks: pool` is whatever
`decks/pool/manifest.json` says that day, through `rb_py`. After the lists change, start a new run
with `init_from`, which keeps the network if the cards are the same. After a card changes, that is
refused too, and it needs remapping by name, as `python/entity_net.py`'s `widen_embedding` does,
which is not built.

**The file.** `torch.load(path, weights_only=False)`: a dict with `format` (`rift-ppo/1`),
`update`, `config`, `identity` (`schema`, `effect_vocab`, `card_ids`, `card_names`,
`card_table_sha256`), `net` (a state dict on the CPU), and the rest for resuming. `rift.evaluate`
and `init_from` read only `config`, `identity`, `net`, so a behaviour-cloning run that writes those
can be played and trained on.

## Playing it in the viewer

`net:<checkpoint>` is the viewer's bot spec for a network (`sim/playtest/PLAYTEST.md`, section 7). The
server starts `python -m rift.netplay` once per checkpoint, which follows each game in Rust
(`rb_py.LiveGame`: the viewer sends every move's engine actions and its state hash, and the observation keeps
a `VecEnv` slot's memory) and answers each decision greedily. `rift.test_netplay` checks that a followed game
reads byte for byte as a `VecEnv` slot; `sim/viewer/netbot.test.ts` plays whole games through the viewer.

## Match decisions (plan B8)

`env.match: true` plays through `MatchEnv` instead of `VecEnv`. Every game opens with a battlefield and a turn
order to choose, and `env.bo3_share` of the episodes (0.25) are whole best-of-threes, with sideboarding, R488.5's
removal and the loser choosing the order. The first player of `seat0_win_rate` is then whoever chose or was
told to go first.

**One network.** A match decision is a decision like any other: the options are action tokens, chosen by the same
policy head (`port/OBS.md`, "Between games"), or with `net.overrides.match_head` by a head of their own (below). It
goes through the same `act` batch as the game decisions, and the league's opponents and snapshots make their own.

**What each decision is trained on:**

| Decisions | Critic | Reward | When |
|---|---|---|---|
| In a game | `value` | that game's result, as B5 | as B5, windows and all |
| Battlefield, turn order, sideboard steps | `match_value` | the match's result; a single game's own | when the match ends |

A side's match decisions in an episode are one trajectory, with GAE at `match.lam`, and all its rows wait in the
rollout until the match ends (`rollout.py` says why). Then `ppo.refresh_match_rows` reads their log-probabilities and
values again, with this window's network and hidden names, because rows that old would otherwise have a policy
ratio made mostly of noise. A row played a few updates ago is treated as played now, a small bias. Their advantages
are scaled apart from the game rows' in each minibatch.

**Their own weights.** Match rows are rare (about 100 to 150 an update in the second rented run, against 500,000 game
rows), and their log-ratios move far: `match_log_ratio_max` read 200 to 380 every update there. These settings are
theirs alone, and their defaults leave the trainer exactly as it was (`rift.test_match_learning`):

| Setting | Default | What |
|---|---|---|
| `match.policy_weight` | 1.0 | On each match row's policy loss |
| `match.policy_weight_by_kind` | all null | `battlefield`, `order`, `sideboard`: that kind's weight instead; null is `policy_weight` |
| `match.entropy` | null | An entropy bonus on the match rows alone, to keep their probabilities off 0 and 1, where a tiny change of weights is a huge ratio. A number, 0 included, also takes them out of `ppo.entropy`, which is then the game rows' alone. Null: `ppo.entropy` on every row, as before |
| `match.entropy_final` | null | Where `match.entropy` ends, linearly over `run.updates` as `ppo.entropy_final`; null keeps it at `match.entropy` |
| `match.value_weight`, `match.opp_battlefield`, `match.lam` | 0.5, 0.1, 0.95 | The match value head, the opponent's-battlefield head, GAE's lambda |

`configs/cloud-next.yaml`, the next rented run, sets `match.entropy` 0.02 and `env.bo3_share` 0.5. Whether either
makes the match decisions learn is not measured.

**Why their log-ratios move so far** (`plan/STATUS.md`, "Match decisions: the drag on their scores"). A match
decision's options are scored from a between-games observation, far from the positions the trunk trains on. From the
second rented run's network, one update moves those scores by 30 to 380 logits, and almost all of it is the trunk's
inputs changing under the shared policy head: the head's own new weights, given the inputs of before, move them by
1.4 at most. The trained head is steep there, a battlefield decision's options all scoring far past any cap tried,
on the same side. Two network
settings (`net.overrides`) act on the match rows alone, told apart by the action's verb (`net.MATCH_VERBS`). Off, the
network is what it was, to the bit (`rift.test_match_learning`):

| Setting | Default | What |
|---|---|---|
| `match_head` | false | A policy head of their own (`match_policy`), the shared head's shape on the same inputs, which only match rows train. It starts as a new network's head, scores near 0, so the match decisions start at random. 0.2M weights in the default preset. A checkpoint without it loads with the head fresh (`checkpoint.NEVER_RAN`), so `init_from` an older network works; a network without it drops one a checkpoint has |
| `match_logit_cap` | null | `cap * tanh((score - mean) / cap)`, `mean` over the decision's legal options, after `side_done_bias`. No weights. No update can then move a match row's log-probability by more than `net.match_log_ratio_bound(cap, options)`: 2 x cap with two options, under 2 x cap + log(options - 1) with more. Centred because a softmax ignores what every option shares: uncentred, the battlefield decisions, their scores all far past the cap on one side, came out exactly uniform, with no gradient |

The cap alone bounds the ratio but cannot make the decisions learn: on the trained head the scores still swing by tens
of logits an update, and the capped ones sit saturated where the gradient is about zero. The head is what takes the
drag away. `configs/cloud-next.yaml` sets both, `match_head: true` and `match_logit_cap: 5.0`.

**The opponent's-battlefield head** (`opp_battlefield`, `match.opp_battlefield`): on a battlefield decision, which one
they presented, once both are shown. Over all battlefields, less those they have shown and can no longer present,
because their three are not known (R488.5). The policy does not read it yet.

**Rust agents and `uniform` in the league** present and order at random, and Rust agents never sideboard. Snapshots do
all of it.

**Sideboarding is learned by PPO alone.** The plan has it imitate the guide's plans first, because a long sequence where only
the whole plan is scored is hard for PPO. That is not built, and `side_done_bias` keeps an untrained network from wrecking
its list meanwhile. Nor are `bftable`'s numbers fed back as simulation targets. **Search does not play matches:** `net+search`
works on `VecEnv` only, and `MatchEnv` has no `search`.

**Checkpoints from before this** load through `checkpoint.load_network`: the three tables' readers and the bias never ran in
such a network, as their tables were masked out, so they start fresh. Everything else has to fit, and the identity
check is as before. The observation's schema did not change.

| Tool | What |
|---|---|
| `rift.evaluate --match` | **The gate.** Best-of-three, one network in every game, each deal twice with the deciding side swapped. One side makes its own match decisions, the other leaves `--baseline` to chance (`battlefield,order,sideboard`, the last meaning no swaps). Interval over pairs, per matchup in `--json` |
| `rift.bftable` | A pilot's win rate by pair of battlefields and turn order, each cell on the same seeds, for each pairing of decks. Solves the battlefield game by regret matching, and with a checkpoint gives the regret of what the network picks against choosing at random |
| `rift.sideguide` | For one list against one other, the best plan of each size by simulation, with its gain against no change |

The log gains `decisions_battlefield`, `decisions_order`, `decisions_sideboard`, `episodes`, `matches`, `chose_first_rate`, `side_done_rate`,
`swaps_per_plan`, `side_done_bias`, `match_value_loss`, `match_value_accuracy`, `match_policy_loss`, `match_clip_fraction`, `opp_battlefield_accuracy`,
`match_log_ratio_max`, and the match rows' health: `match_approx_kl` and `match_entropy` (nats a row), each also per kind
(`match_approx_kl_battlefield`, `match_entropy_order`, ...), and `match_entropy_weight` once `match.entropy` is set. The console line
shows `match kl` and `ent` after `hidden`, and the cloud job's summary has a "Match decisions" section with them and every gate
evaluation (`eval.match_deals`). A random guess at `opp_battlefield` is about 1 in the number of battlefields of the pool.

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

## Metagame (plan C5)

`rift.meta` turns a set of decks into a picture of the metagame: a matchup matrix played on the engine, the
equilibrium of the deck-choice game, each deck's expected win rate against a field, and tournaments.
`plan/STATUS.md`, C5, has a real run.

```
python -m rift.meta matrix --decks tournament --seeds 32 --run ../runs/metagame/pool           # single games, the screen
python -m rift.meta matrix --run ../runs/metagame/pool --seeds 48                              # go on, with more seeds
python -m rift.meta matrix --run ../runs/metagame/pool --report                                # matrix.json and .md from what is played
python -m rift.meta matrix --decks the-exile,gloomist,yi --format match --seeds 64 --run ../runs/metagame/bo3   # best of three
python -m rift.meta nash --matrix ../runs/metagame/pool/matrix.json --resamples 200 --out ../runs/metagame/pool/nash
python -m rift.meta respond --matrix ../runs/metagame/pool/matrix.json --field observed
python -m rift.meta tournament --matrix ../runs/metagame/pool/matrix.json --matches ../runs/metagame/bo3/matrix.json --field nash
```

| Command | What |
|---|---|
| `matrix` | Every deck against every other on the same seeds, each seed twice with the decks swapping sides, as single games (`--format game`) or best-of-three matches (`match`). One pilot plays both sides, so mirrors are a half and are not played. Win rates with Wilson's 95% intervals, over games |
| `nash` | The equilibrium of the deck-choice game: the matrix as a symmetric zero-sum game, solved by linear programming. Decks with weight are the ones worth bringing; a deck with none wins under a half against the mix. Then the same on resampled games, for how stable each weight is |
| `respond` | Each deck's expected win rate against a field of given shares, with an interval from the cells' own noise |
| `tournament` | Swiss rounds and a top cut, best of three, by Monte Carlo: for each deck, the chance that a player bringing it makes the cut and wins, the others drawing their decks from the field |

**Decks** (`--decks`): `tournament` is one list per Legend from `decks/tournament`, its best by that folder's
README (lowest tier, then the lowest placing, then the bigger event); `proper` is the four proper decks; or a
comma-separated list of proper aliases, manifest ids, Legend ids (that Legend's tournament list) and deck files.

**The pilot** (`--pilot`): `benchmark` by default, benchmark-v9's networks with no search, on the engine's threads.
It is the strongest that runs today: every network checkpoint is refused since the observation gained an event
kind (`AbilityResolved`, plan/STATUS.md), and search does not play through `MatchEnv`. A checkpoint plays the
network, greedy unless `--sampled`, and makes its own battlefield, turn-order and sideboard decisions; a Rust agent
presents a battlefield and chooses the order at random and never sideboards. `greedy`, `random`, `uniform` and
any `make_agent` spec work too.

**A run** is a folder. `run.json` and `decks.json` say what it plays, and it refuses other decks, another pilot,
format or first seed. Each worker (`--workers`, processes; `--threads` engine threads each; `--slots` games at
once each) appends a line per game or match to its own `games-w<k>.jsonl` as it ends, so a run stopped by the PC
sleeping or a kill loses only the games in progress, and running it again plays only what is missing. Seeds come
first in the order, so a run stopped early has about as many in every cell. A worker playing a Rust agent does not
load torch (500 MB on this PC), and takes about 130 MB on the pool. A worker waits while free RAM is under
`--ram-pause-mb` (300). Starting the same run twice at once would play some games twice: don't.
A Rust agent's picks come from a stream named by the game's seed, so a game repeats whichever worker plays it;
`uniform` and a sampling network do not.

**The arithmetic** is `rift/metagame.py`, NumPy alone, so `nash`, `respond` and `tournament` need neither torch
nor `rb_py`.

- **A seed** is a pairing's two games on it, and its score is the row deck's mean of the two: 0, 1/4, 1/2, 3/4 or 1
  (a game with no winner is a half). A cell keeps how many seeds ended at each, which is what resampling draws from:
  a seed at a time, with replacement, every cell keeping its count. A cell won every time stays won.
- **Intervals:** a cell's is Wilson's over its games. Over games rather than seeds errs wide, because swapping sides
  takes out the first player's edge. `respond`'s adds the cells' variances (Agresti and Coull's, Wilson's centre)
  weighted by the shares, which are taken as known. `nash` gives each weight's middle 95% over the resamples and
  how often it is above zero.
- **The equilibrium:** the simplex method on the classic form of a zero-sum game, with Bland's rule; it gives a
  vertex, so a weight of zero is zero, which regret matching (`regret_matching`, also here) would only approach.
  A noisy matrix has one equilibrium; a matrix with exact ties may have others, and this finds one.
- **Best of three from single games:** `p^2 (3 - 2p)`, as if the games were independent, which leaves out the
  loser's choice of order, the battlefields used up and sideboarding. `tournament --matches` takes the pairings a
  best-of-three matrix played from it instead.
- **Tournaments:** three points a win, no draws. Each round pairs the top unpaired player with the highest below
  who has not met them (the highest left if all have), and gives a bye, worth a win, to the lowest player without
  one when the count is odd. The cut ranks by points, then opponents' match-win rate (at least a third each, byes
  left out), then by lot, and plays a seeded bracket. The intervals are the middle 95% over resampled matrices,
  each with `--resample-sims` events, so they hold both kinds of noise. `--seed` repeats everything.

**Fields** (`--field`): `uniform`; `nash`, the equilibrium; `observed`, each Legend's share of the pool's field
lists (top 8 of 32 players or more, top 3 of 16 to 31), from the tournaments; a JSON file of `{deck or Legend id:
share}`; or `id=share,...`.

**Not built:** decks searched against a field (C5.3's second half, which is C4's job), tech cards (C5.4), a network
or search pilot until a network is retrained on today's observation, and Riftbound's own tiebreakers past
opponents' match-win rate (game-win rates need the games of a match).

## Deck builder (plan C7a)

`rift/builder.py` is plan C7's learned deck builder, at its first stage, C7a ("Builder warm start"): a network
that builds a whole registration for a Legend, taught first to reproduce the tournament lists, that only ever
produces legal decks. `plan/STATUS.md`, C7a, has what it measured.

```
python -m rift.builder warmstart                                      # ../runs/builder/warm/; card encoder of ../runs/cloud-results/network.pt
python -m rift.builder warmstart --play-net <a play checkpoint> --run ../runs/builder/mine
python -m rift.builder sample --legend the-exile --n 10 --show        # ../runs/builder/warm/samples/the-exile/*.json
python -m rift.builder sample --legend all --n 4 --temperature 0.8 --style cost=2.6,units=0.6
python -m rift.builder evaluate                                      # eval.md, eval.json, eval-examples.txt beside the checkpoint
python -m unittest rift.test_builder
```

**The steps**, each "choose one of these candidates":

| Step | Candidates | Done when |
|---|---|---|
| Champion | the Legend's eligible champions; its copy goes into the main deck at once (R103.2.a.1) | one chosen |
| Main deck | one more copy of any card the masks allow | the masks allow none: 40 cards |
| Runes | how many of the 12 are the Legend's first domain (0 to 12) | one chosen |
| Battlefields | any battlefield whose name is not taken | three |
| Sideboard | one more copy of an allowed card, or stop | stop, or 10 cards |

One copy per step rather than a card with a count: every step is the same kind of choice, the state is a
multiset (so C10's "complete my deck" can start from any partial list), and a list's log-probability is a sum
over steps. A list has many orders, so the warm start shows each in a fresh random order every epoch, and the
battlefields and sideboard too: the builder learns the list, not an order. The champion comes first because it
sets the archetype, the runes after the main deck because they serve its costs.

**Legality is Rust's.** Every mask comes from `rb_py.BuildSpace` (`rb_sim::build_space`): copies of a name
(three, one for Unique, any for Spiderling), the three Signature cards, main deck and sideboard counted together
(Tournament Rules 601.1.c.3), 40 and 10, battlefield names. Those are `validate_spec`'s rules for one more copy,
and `riftbound-rs/crates/rb-sim/tests/build_space.rs` holds them to `validate_spec` itself: asked about the list
with each card added, as the builder page's `blockedCards` does (`addable_by_validation`), on random partial
lists of every Legend; whole builds under the masks are legal; every pool list builds step by step under them.
Every sampled list also goes through `validate_deck_json`. Python holds no deck rule.

**The network** (`DeckBuilderNet`, 0.6M trainable parameters):
- **Card vectors** from the play network's card encoder (`net.CardEncoder`: name, stats, tags and the effect
  transformer over the ability tree), loaded from a play checkpoint (`--play-net`; a training checkpoint or an
  exported network) and frozen, so the builder starts out knowing what cards do. A checkpoint trained on other
  cards or another effect vocabulary is refused (`checkpoint.identity_differences`), and so is a missing one:
  then a fresh encoder, taught the play network's side task (cost, power, type and keywords from the effect) for
  `--side-steps` steps. A trainable projection sits on top (`--residual` adds a trainable vector per card;
  the validation was no better with it).
- **Context:** the Legend's card vector; a style target (`--style`: average energy cost, unit, spell and gear
  shares, any subset; the warm start shows each list's own, but the builder learns to ignore it, so it does not
  steer yet: `plan/STATUS.md`, C7a); a field summary (`--field`: Legends with shares, as the share-weighted card vectors of
  those Legends; its projection starts at zero, so it does nothing until C7b trains it); the phase; how full each
  part is; the rune split once chosen.
- **The deck so far:** a token per card held (copies in the main deck and sideboard, the champion marked) and per
  battlefield, through a small transformer: a set, so order-free.
- **Scoring:** a pointer. A candidate card's key is the card at the count it already has, through an MLP (so
  "this card is a 1-of" is the card's own); a rune split's is its value plus the main deck's power-pip share of
  the first domain; "stop" has its own. One query per phase from the context token. A value head on the context
  token is there for C7b and untrained here.

**The warm start** reads `decks/pool/manifest.json`'s `train` split only; `heldout` and `exam` lists are never
read by it. It sets aside up to two lists each of Legends with several (`valid_split`: the held-out split's
shape), trains on the rest over the whole schedule (`--epochs`, 80, a cosine), and keeps the epoch the
validation liked best; then it trains again from scratch on every train list, on the same schedule, stopping at
that epoch (`--no-refit` keeps the first fit). `--patience N` stops the first fit after N evaluations without
improvement instead; the default runs it all, because the validation plateaus mid-way and improves again as the
learning rate anneals. Each epoch shows every list in fresh random orders, and half the style dimensions as the
list's own, so the style input means something. Label smoothing (`--smoothing`) spreads a little of each step's
target over its legal candidates. On this PC's RTX 3050 it takes about four minutes; `--device cpu` works, about
20 times slower a step.

**Sampled decks** are DeckSpec JSON as `decks/tournament/*.json` are, plus `source` and a `builder` block (seed,
temperature, log-probability), so `validateSpec`, `rb_py` and the viewer read them. They go to the run's
`samples/` folder, not under `decks/`, because the other tools take that folder's files as real decks.
`--temperature 0` takes the likeliest choice at each step.

**`evaluate`** (`rift/builder_eval.py`) measures plan C7a's gate:
- **Legality:** `--samples` decks for every Legend the engine knows, each through `validate_deck_json`.
- **Likelihood:** each held-out list's log-probability, against random legal decks of the same Legends
  (`random_deck_json`) and against a policy choosing uniformly among the legal options; train and exam lists
  beside. A list's probability sums over every order of its copies, so it is estimated by importance sampling
  over `--orders` random orders: log N + log of the mean probability of an order, N the number of distinct
  orders. That is a lower bound in expectation, and exact for a builder that gives every order the same
  probability, which random-order training teaches. The battlefields' six orders are summed exactly.
- **Overlap:** main-deck copies a sampled deck shares with the nearest real list of its Legend, out of 40,
  against random legal decks; also the champion and battlefields, and how alike the samples are to each other.
- **Play:** for `--play-legends` Legends, a built deck and a real list of that Legend each play `--games` games
  against the same pool list of another Legend, both seats `--agent` (`greedy`): no crashes, every game ends.

**C7b uses** `Builder.sample(legend, n, temperature, seed, style, field)`, which returns one `Built` per
registration (the DeckSpec, `validate_deck_json`'s verdict, its log-probability, and its `steps`, each a `State`
with the chosen candidate and its log-probability when sampled, at temperature 1), and `Builder.step_log_probs`,
which rescores those steps with gradients (`test_builder` checks it gives back what sampling recorded). The next
section is how.

## Deck builder in training (plan C7b)

`rift/builder_train.py` puts the C7a builder inside PPO: the trainer deals its decks into a share of the games, each
deck's games score it, and the builder learns from the scores by a PPO update of its own. Off by default; with
`env.deck_sampling.builder` at 0 nothing of it runs and a run is the run of before, bit for bit
(`rift.test_builder_train`, against digests of the code before it). `plan/STATUS.md`, C7b, has what it measured.

```
python -m rift.train --config rift/configs/local.yaml --run mine --set env.deck_sampling.builder=0.1 --set builder.init=../runs/builder/warm/builder.pt
python -m unittest rift.test_builder_train                           # about a quarter of an hour on the CPU
```

**Dealing** is Rust's (`rb_sim::deals::Built`): with chance `env.deck_sampling.builder` a game gives one seat,
either one, a deck drawn evenly from the list the trainer last gave (`env.set_built`), and the other seat is dealt
as always: the pool mix with its random legal decks, the field. Its draws have a stream of their own, so the rest of
a deal does not change. `builder.decks` decks are dealt at a time, each Legend drawn evenly (every Legend is
explored) and the list sampled at temperature 1, with a sideboard only when best-of-three is played. Every deck
passes `validate_spec` on its way into the environment. A finished game's row and `env.info` say each seat's built
deck id, -1 for none.

**Which games count:** a deck's games where the live network plays both sides (`league.live_share`), so the pilot is
the same and the deck is what differs. With `env.match` a game is an episode, scored by its result: a single game's,
or a best-of-three's.

**The score:** once a deck has `builder.min_games` counted games it is no longer dealt and is scored: its mean result
minus the field's in the same seats. The field's is each seat's mean result in counted games with no built deck,
fading at `builder.field_decay` a game (a half by symmetry, off it by the first player's edge), read as each game of
the deck ends. A fresh deck takes its place; its games still in progress are left out (`builder_late_games`).

**The update**, once `builder.batch` decks are scored: each deck is one episode of build decisions with its score as
the one reward. Each step's advantage is the score minus the value head at that step, normalized over the batch;
PPO's clipped ratio of the builder's probability to the one recorded at sampling; `builder.entropy` on the entropy;
`builder.kl` on the exact KL from the warm start (a frozen copy of the builder as loaded), over each step's legal
candidates; optionally `builder.bc` on the warm start's own loss over `builder.bc_lists` train-split lists a pass. A
step with one legal choice is left out. Its own Adam, with dropout off, so the ratio starts at 1; the update's
passes stop early past `builder.target_kl`.

**Checkpoints** keep the builder, its optimizer and generator, every deck (as its choices and their recorded
log-probabilities: `rebuild_steps` makes its states again under the same Rust masks) and the field, and each game in
progress's built deck (`env.built_slots`), which `env.restore(..., built=...)` deals again, since the list has moved on.
Under `ppo.overlap` all of it is kept as the window not yet trained on began, like the rest of the playing side.
`builder.init` is copied to `builder/warm.pt` in the run's folder. **The share may change on resuming** (alone of
`env`): a run can start without the builder and take it on later, from `builder.init`; a share of 0 drops it.

| Setting | Default | What |
|---|---|---|
| `env.deck_sampling.builder` | 0 | The share of games with a built deck in one seat. 0: no builder |
| `builder.init` | null | The warm-started builder, `python -m rift.builder warmstart`'s `builder.pt`; needed above 0. Read as given, then from the repository's root |
| `builder.decks` | 16 | Decks dealt at a time |
| `builder.min_games` | 64 | Counted games before a deck is scored and replaced |
| `builder.batch` | 16 | Scored decks per update of the builder |
| `builder.epochs`, `builder.minibatches` | 4, 4 | Its PPO's passes |
| `builder.lr`, `builder.clip`, `builder.grad_clip` | 3e-5, 0.2, 1.0 | At 3e-5 an update on noise moves the warm start about 0.6 nats a deck; 1e-4 moved it 3 (`plan/STATUS.md`, C7b) |
| `builder.target_kl` | 0.02 | The update stops once the builder is 1.5 times this (k3, a step) from the one that built its decks; null never |
| `builder.entropy` | 0.01 | The entropy bonus, nats a step |
| `builder.kl` | 0.1 | On the KL from the warm start, nats a step |
| `builder.bc`, `builder.bc_lists` | 0, 8 | On the warm start's loss on tournament lists (train split), and how many a pass |
| `builder.value_weight` | 0.5 | The value head's squared error |
| `builder.normalize` | true | Advantages normalized over each update |
| `builder.field_decay` | 0.999 | How fast the field's results fade, a game |
| `builder.baseline`, `builder.legend_prior` | value, 4 | What a score is learnt against: `value`, the value head at each step; or `legend`, the mean score of the decks of its Legend learnt from before, drawn toward all decks' mean by `legend_prior` decks. A score is always against the whole field; `legend` takes the Legend's own strength, which the builder does not choose, out of the advantage |
| `builder.live_only` | false | Every game a built deck is dealt to has the live network on both sides (`Trainer.live_for_built`, by `VecEnv.built_seats`), so all its games count, not the league's live share of them |
| `builder.best` | 8 | Best decks kept as files |

**Files**, in the run's `builder/`: `scored.jsonl`, a line per scored deck (its id, Legend, games, win rate, the
field's, score, log-probability and list; after a crash, decks scored since the checkpoint appear twice, as in
`log.jsonl`); `best/`, the best decks so far as DeckSpec JSON with a `builder` block, and `best.json`. The cloud job
pushes them. **Built decks never enter the pool, the exam or the held-out lists**: nothing is written under `decks/`,
and evaluation and the gate deal from their own environments.

**The log** gains `builder_games` and `builder_game_share` (games with a built deck); `builder_counted_games` and
`builder_other_games` (since the last update); `builder_scored`, `builder_score_mean` and `builder_score_best` when
decks were scored; `builder_active`, `builder_waiting`, `builder_scored_total`, `builder_updates`,
`builder_late_games`, `builder_field_seat0`, `builder_seconds` (its turn between updates); and on a learning step `builder_loss` (with `builder_loss_before` and
`_after` on the whole batch), `builder_policy_loss`, `builder_value_loss`, `builder_entropy` (nats a step),
`builder_kl_warm` (a step) and `builder_kl_warm_deck` (a deck), `builder_approx_kl`, `builder_clip_fraction`,
`builder_grad_norm`, `builder_explained_variance`, `builder_passes` and `builder_stopped_early`. The console shows `built` (the share), `scored n mean` and `bkl`,
`bent`; the cloud summary has a "Deck builder" section.

**Not built yet** (C7b's next stages): the league of decks with the Nash mix (opponents' decks from C5's equilibrium
over the hall of fame and the builder's best, `metagame.py` has the solver) and the field summary from it; style
targets with rewards per style; the surrogate; the Legend chosen by the builder rather than evenly; games against
snapshots counted with a baseline per pilot; refreshing the card vectors as the play network's encoder moves; a
deck entering the hall of fame only after several pilot snapshots agree.

## Deck search (plan C7, beside the learning builder)

`rift/deck_search.py` improves one deck against the field it will meet, and keeps only changes it can show are
better. The learning builder learns from one noisy score a deck; its best decks of the third rented run tied the
tournament lists at best (plan/STATUS.md, C7b). The search starts from a real list instead.

```bash
python -m rift.deck_search --run ../runs/deck-search/riven --start the-exile --pilot ../runs/cloud3/final/network.pt --device cuda --slots 512 --threads 56
python -m rift.deck_search --run ../runs/deck-search/riven --report     # report.md from what the run has
```

- **A unit** is one opponent, drawn from the field's weights (`--field` tournament, `--weights` observed), and one
  seed, played twice with the seats swapped. Every deck tested on unit `u` meets the same opponent on the same deal,
  so two decks are compared unit by unit: most of the opponent's and the deal's noise cancels.
- **A step** races `--candidates` (24) one-change neighbours of the incumbent (a card swapped, two copies swapped, a
  battlefield, a rune moved; every one legal, `validate_deck_json`), the card added drawn by how often the tournament
  lists play it. Successive halving over `--rounds` (32, 64, 128, 256 units, cumulative), then the best two
  confirmed on `--confirm` (1,000) units no screen used, new for each step. Taken if ahead by `--z` (2) standard
  errors there.
- **It stops** after `--steps` (20) or `--patience` (4) steps in a row with nothing taken, then plays the deck it has
  against the start on `--final` (2,000) fresh units.
- **Files** in `--run`: `run.json`, `games.jsonl` (each deck's result on each unit: nothing is played twice, and a
  stopped run goes on where it was), `steps.jsonl`, `best.json`, `final.json`, `report.md`.
- **The pilot plays every seat**, so a deck is judged by how that network plays it. Check what it finds in agent games
  before trusting it.

### Ban list updates (`rift/bans.py`)

The engine now holds the 2026-11-23 Standard update (since 2026-11-15, in `BANNED_CARDS`, engine/src/deck.ts and
rb-engine's deck.rs): Riven, Broken Blade; Zhonya's Hourglass; Stellacorn Herder; Nocturne, Horrifying; Rhasa the
Sunderer; Brynhir Thundersong; Dazzling Aurora; Baited Hook; Emperor's Dais; Star Spring. `rb_py` never offers
them and `validate_deck_json` refuses them, so the lists that hold one are under `illegal` in
`decks/pool/manifest.json`, as they were played. `rift/bans.py` keeps the update by date (`UPDATES`), for the next
one announced before the engine takes it.

    python -m rift.repair_pool [--bans 2026-11-23]

writes each of those lists repaired by the rule below to `decks/tournament/repaired/<id>-repaired.json`, with its
provenance (event, placing, player, tier, field) and what was changed (`repaired`, `changes`, `played` naming the
list as played); `rb-deck-pool` takes them into `train` and `heldout`, so the pool keeps its size and every Legend.
The card weights it repairs by are those of every list as played, so a list in `decks/postban-2026-11-23` gets the
same repair in both. Rerun it, then `rb-deck-pool`, when a list holding a banned card is added or the update
changes. It was not rerun for the 32 lists of 2026-12-26: they hold none, and a rerun would count them in the card
weights and change the stand-ins' repairs.

    python -m rift.bans --bans 2026-11-23 --out ../decks/postban-2026-11-23

wrote the field after them, before the engine held the update: one tournament list per Legend, a list holding a
banned card repaired by rule (a banned champion becomes the Legend's most played legal one; banned copies are
replaced from the deck's own sideboard first, then by the cards the tournament lists play most; banned battlefields
by the Legend's most played), with `decks.txt` for `rift.meta matrix --decks` and `--field`, and `weights.json`
(each Legend's share of the field before the bans). The built-in decks were mended by the same rule when the engine
took the update. Run again now, it reads only the lists still legal, so it repairs nothing; `decks/postban-2026-11-23/`
was the field after the bans until real lists came.

    python -m rift.bans --bans 2026-11-23 --decks tournament --since 2026-11-14 --out ../decks/postban-2026-12-26

writes it from the events played under the bans (2026-12-26: Runes & Rift Open 26 and the four events since): each
Legend's best list from them where it has one (18 Legends), else its best list of all, a repaired stand-in where the
bans hit it; `weights.json` from those events' field lists alone, 0 for the other 40 Legends. It is the field to use
from now on (`--field "$(cat ../decks/postban-2026-12-26/decks.txt)"`) and the play page's post-ban list.
`rift.deck_search --exclude 2026-11-23` stays valid and is harmless now (the engine
excludes those cards already); `--exclude` with another update or card ids never proposes those cards, refuses a
start deck that holds one, warns when the field holds one, and keeps the exclusion in `run.json`. A repair is a
rule, not a search: it is where the deck search starts.

## Deck finder (plan C11)

`rift/deck_finder.py` finds each Legend's best decks, and new ones, for every Legend at once: islands of decks that
evolve with the bot piloting them, between turns of training the bot on what they find. Its docstring has every
detail; `rift.test_deck_finder` checks it (a tiny run through two epochs on the engine, and training dealing found
decks).

```bash
python -m rift.deck_finder build --run ../runs/finder/f1 --pilot ../runs/cloud-results-4/network.pt --generations 8 \
    --field "$(cat ../decks/postban-2026-12-26/decks.txt)" --weights uniform --exclude 2026-11-23 --device cuda
python -m rift.deck_finder decks --run ../runs/finder/f1      # close the epoch: confirm, write train-decks.txt
python -m rift.deck_finder next --run ../runs/finder/f1 --pilot <a network trained with them>
python -m rift.deck_finder check --run ../runs/finder/f1 --pilots <network>,<an older one>
python -m rift.deck_finder report --run ../runs/finder/f1
```

- **Islands**: a meta island a Legend starts from its tournament lists (train split, repaired for `--exclude`), a
  scratch island from random legal decks, half of them around two cards its lists seldom play.
- **A generation**: new decks from each island's archive (one to three `Proposer` changes, or two parents crossed),
  screened by a ridge-regression ensemble on card counts (`--oversample` made for each played, the best by guess
  plus `--explore` times the ensemble's spread), played on `deck_search` units with successive halving inside the
  island (`--rounds` 16, 32, 64), kept as the best of their style (Energy curve, unit share, interaction, cut at the
  tournament lists' tertiles: 27 cells), the leaders measured deeper, and every `--migrate-every` generations each
  island's best sent on (meta islands in a ring; scratch islands send to their Legend's meta island and never receive).
- **New decks get a fair start**: for the first `--nursery` generations scratch islands play each other's seeds, not
  the tuned lists; then their best `--graduate` decks play the real field. A deck is new if no list of its Legend
  shares `--new-overlap` (half) of it; new decks have their own leaderboard.
- **Epochs**: `decks` confirms each Legend's best against its field deck on `--confirm` fresh units and writes the
  confirmed and the best new decks to `epoch-<k>/train-decks.txt`. Training deals them with
  `--set builder.found=<that file> --set env.deck_sampling.builder=0.25` (`FoundDecks` in place of the learning
  builder). `next --pilot` starts the next epoch with the trained network: islands begin again from their best decks,
  confirmed improvements replace their Legend's field deck, and the finder's own best take `--own-share` of the field.
- **The check** plays the best found and new decks, their starts and the field under every `--pilots`, best of three;
  a deck's place is its worst rate over the pilots, and a found deck is an improvement only if it beats its start
  under every pilot by `--z` standard errors.
- **The deck builder in the loop** (`--builder`, a `rift.builder` checkpoint): it makes `--builder-share` (half) of
  each meta island's new decks (`--builder-temperature` 0.8; scratch islands too with `--builder-islands all`), marked
  `origin: builder`, screened and played like the rest; `generations.jsonl` counts them (`built`, `built_taken`).
  Every generation and close write `epoch-<k>/scores.jsonl`: each deck the epoch played, its units and mean score on
  each field, which `rift.builder_fit` learns from (below). `next --builder` gives the next epoch a refitted builder;
  without it the last epoch's goes on. The check plays the builder's own deck of each Legend too (built greedily, no
  search, `kind: builder`), paired against the Legend's tournament list: whether the builder alone beats the lists
  (`--no-builder-decks` leaves them out, `--builder` names another builder).
- **On a rented machine**: `python/rift/cloud/finder-job.sh` runs the epochs, the training turns between them (none
  with `TRAIN_UPDATES=0`), with `BUILDER` set a builder fit after each epoch (`builder-<k>.pt`, the next epoch's
  proposer and the check's builder), the check, pushes the results (scores and builders included) and stops the
  machine (its header lists the settings).
- **Not built**: a penalty for dead cards (often drawn, seldom played), which needs the engine to report each card's
  plays; search pilots, which `MatchEnv` does not play.

## The deck builder taught by the deck finder (`rift/builder_fit.py`)

The learning builder trained inside PPO (C7b, above) had about 360 decks a 24-hour run, each scored on 64 noisy games
against the training mix, and never trended up. The deck finder measures about 5,000 decks a run on paired units
against the real field: `rift.builder_fit` teaches the builder from that, and the finder then proposes from the
builder, so each run's search trains the builder and the next run starts from a better one.

```bash
python -m rift.builder_fit --runs ../runs/finder-results,../runs/finder-results-2 \
    --init ../runs/builder/warm/builder.pt --out ../runs/builder/finder/builder.pt --device cuda
```

- **Data**: each run's `epoch-<k>/scores.jsonl` (decks played against the real field, at least `--min-units`), or, for
  runs from before that file, `generations.jsonl`'s best deck of each island each generation; cards from `state.json`.
- **Weights**: decks are compared only within a group of one run, epoch and Legend (the same field and pilot): weight
  `exp(score / --tau)` over the group's best `--top` share, every Legend the same total. The pool's train lists take
  `--lists` (0.3) of the weight, the warm start's lesson that keeps the builder near real decks.
- **The fit**: teacher forcing from `--init` on decks drawn by weight, each in a fresh random order (`--steps` of
  `--decks`). A tenth of the groups (`--held`) are held out: their best decks' negative log-likelihood, before and
  after, says whether the builder learned to build what wins; the train lists' says how far it moved from real decks.
  `--out` gets the builder and `<out>-fit.json` the numbers and samples of each Legend.
- **The test that matters** is the finder's check: the builder's own decks against the tournament lists (plan C7c).
  `rift.test_builder_fit` checks the weights, the reading, and that a fit makes a deck that scored well likelier.

## Reading the log

`log.jsonl` has a line per update, `eval` pass, `engine_error`, `resume`, `end`, and `exploiter`,
`exploiter_refused` or `exploiter_unreadable` for each file of `league.exploiter_dir`. TensorBoard
has the same numbers. After a crash, updates between the last checkpoint and the crash appear
twice; the later line is the one that counts.

- **`ratio` is not logged, it is tested.** `approx_kl` over about 0.02 or `clip_fraction` over
  about 0.2 mean the updates are too big.
- **`approx_kl` is the game rows' alone, and `match_approx_kl` the match rows'** (since 2026-11-09). Both are the k3
  estimator, the mean of (r - 1) - log r with r = new / old probability of the move played (`ppo.kl_rows`): never
  negative, unbiased over the old policy's moves, and close to the old mean of log(old / new) when r is near 1. The
  old one went over every row, so a hundred match rows with log-ratios of 300 set its sign and size (-1.2 to +2.1 in
  the second rented run). A match row's log-ratio is capped at 20 for it, as for the loss, so one row can read e^20.
  "Old" is what the ratio is clipped against: the network as the update began under `ppo.overlap_clip: proximal`,
  the one that played otherwise. `ppo.target_kl` reads `approx_kl`. `behaviour_kl` (proximal clipping) is still the
  mean of log(behaviour / proximal) over every row, so it can read below 0.
- **`value_accuracy`:** over decisions in games that ended this window, how often the value head
  called the winner. Early moves are hard to call, so 1.0 is not the goal.
- **`explained_variance`** of the value head on the returns.
- **`entropy_choices`:** nats per real choice.
- **`league_<name>_win_rate`:** the live network against that opponent, fading old results,
  with a prior of 1 win in 2 games. It is what PFSP reads.
- **`eval`** is the number to trust: fixed deals, both seats, argmax and sampled, against random
  with a paired confidence interval, on `exam` and `proper`.
