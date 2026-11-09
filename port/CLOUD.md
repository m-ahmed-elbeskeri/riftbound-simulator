# Training on a rented GPU

**Nothing here has run yet.** The Ubuntu install on this PC does not start
(`Wsl/Service/CreateInstance/CreateVm/MountDisk/HCS/ERROR_NOT_SUPPORTED`), so `setup.sh` is first tested on the
rented machine. The Rust workspace and `rb-py` do compile for `x86_64-unknown-linux-gnu` (`cargo check` from this PC,
with `zig cc` as the C compiler for mimalloc, 2026-11-04), so the code has no Windows-only gap; linking, Torch on CUDA
and the scripts themselves (`setup.sh`, `pipeline.sh`) are untested, though `rift.cloud.watch`, which the job's
decisions rest on, has tests (`rift.test_cloud`). The first hour there is for finding what this PC could not show.

## The machine

A verified RTX 4090, at least 32 vCPU, 64 GB RAM and 200 GB disk, on demand rather than interruptible, on a
Linux image with NVIDIA drivers. The owner of the account rents it and gives SSH access.
Stop it when a run ends: it bills by the hour, and check whether a stopped machine's disk still bills.

## Setting up

A container is enough (no systemd, no Docker inside is needed). Take a PyTorch image with CUDA 12.8 or later for an
RTX 50-series card. Put the repository under `/workspace` where there is one: on RunPod only that volume survives a
restart. `setup.sh` keeps the Rust toolchain and the virtual environment inside the repository for the same reason.

From this PC, at the repository root, with `HOST` and `PORT` from the rental (`D` is `/workspace/riftbound-simulator`,
or `riftbound-simulator` in root's home where there is no `/workspace`). Git-ignored files are not needed, except this
PC's best network, which the final evaluation plays against:

```bash
ssh -p PORT root@HOST mkdir -p D/runs/home D/runs/cloud-job
git archive HEAD | ssh -p PORT root@HOST tar x -C D
scp -P PORT runs/ppo/b8-2026-11-07/u300.pt root@HOST:D/runs/home/best.pt
```

## The hands-off job

`python/rift/cloud/pipeline.sh` does everything in order and needs nothing from this PC once started: `setup.sh`, the
warm start, PPO, a final evaluation, then an optional stop command. Each step goes on from where it stopped, and a
lock keeps two copies from running. Its settings go in `D/runs/cloud-job/settings.sh`, for example:

```bash
HOURS=24
PUSH_REMOTE=git@github.com:m-ahmed-elbeskeri/riftbound-simulator.git
PUSH_EMAIL=131454742+m-ahmed-elbeskeri@users.noreply.github.com
```

Start it in `tmux` (`ssh -p PORT root@HOST "cd D && tmux new -d -s job 'bash python/rift/cloud/pipeline.sh'"`), and
put the same `cd D && tmux new -d -s job 'bash python/rift/cloud/pipeline.sh'` in the provider's on-start script so it
carries on after a reboot.

- **Results:** every `PUSH_EVERY_MINUTES` (120) it force-pushes one commit to the `cloud-results` branch:
  `summary.md` (pace, health, every evaluation), `log.jsonl`, the warm start's checks, the final evaluations, the
  job's log, and `network.pt` (the newest network alone, loadable by `rift.evaluate`).
- **The deploy key:** it makes its own and prints the public half in `runs/cloud-job/log.txt`. Add it to the
  repository's Settings, Deploy keys, with write access. Until then a push fails and says so; training does not wait.
- **When PPO stops:** at `HOURS`, counted from PPO's first start, or when `rift.cloud.watch` sees the run going bad
  (5 of the last 10 updates with skipped steps or a floored loss scale, or gradient norms fallen under 2% of the
  run's start, as in the frozen run of 2026-11-06). Whether another day is worth paying for is decided from the
  summary, not by the job.
- **After a crash** training resumes from its last checkpoint, three times, then the job stops and says so.
- **At the end:** `latest.pt` against `benchmark` and against `runs/home/best.pt`, 200 deals on proper, exam and
  held-out, pushed, then `STOP_COMMAND` if set. Without one the machine keeps billing until it is destroyed.

### Changing settings mid-run

Edit the config on the machine, then ask the job to resume the trainer rather than move on, and stop the trainer the
usual way (it finishes its update and checkpoints):

```bash
touch runs/cloud-job/restart
kill -TERM $(pgrep -f '^python -m rift.train')
```

The job resumes it with the new settings (only `seed`, `env` and `net` must stay the same). **Never kill the job's
shell or its tmux session to do this:** the session ends with it, the trainer dies without a checkpoint, and a
`sleep` left behind holds the job's lock for up to a minute, so a new job started at once exits ("another copy of
the job is running"). That is how the second run lost two updates when overlap was switched on (2026-11-09).

### Starting from a trained network

A machine that is destroyed takes its checkpoints with it; what is kept is the pushed `network.pt` (the network
alone, without the optimizer or the league). A changed deck pool also refuses a resume. To go on from such a
network, the job's settings are `CONFIG=python/rift/configs/cloud-continue.yaml` and `WARM_START=0`: no behaviour
cloning, and a new run whose `init_from` is the network. The run after the second is
`CONFIG=python/rift/configs/cloud-next.yaml`, the same with twice the best-of-threes and `match.entropy` (its header
says why). Copy the network to the machine before the job starts:

```bash
git show origin/cloud-results:network.pt > runs/cloud-results/network.pt    # on this PC
scp -P PORT runs/cloud-results/network.pt root@HOST:D/runs/cloud-results/
scp -P PORT runs/cloud-results/network.pt root@HOST:D/runs/home/best.pt     # what the final evaluation compares with
```

A network trained before a card was fixed still loads: when the same cards are there and only some cards' rows of
the card table changed, `checkpoint.check_identity` says so and goes on, because the table is what the network
reads, not its weights. Any other difference is still refused.

## Exploiters (the league loop)

**Never run yet, here or on a rented machine.** Off unless `EXPLOITER_EVERY` is in `settings.sh`; without it PPO
runs as above. With it, PPO goes in rounds, one process at a time on the one GPU, until `HOURS` is used:

1. **Main** trains `EXPLOITER_EVERY` updates (`rift.train --until`, which leaves its schedules alone), with
   `league.exploiter_dir` set to `runs/ppo/$RUN-exploiters` and `EXPLOITER_SHARE` (0.15) of its games against
   the exploiters there.
2. **An exploiter**, `runs/ppo/$RUN-x<round>`, starts from main's network (copied to
   `runs/cloud-job/league/main-r<round>.pt`) and trains against it frozen (`league.target`), every game, until its
   win rate against it reaches `EXPLOITER_BAR` (0.65) after at least `EXPLOITER_MIN_UPDATES` (10), or for
   `EXPLOITER_UPDATES` (50). No evaluations.
3. Its network goes to `runs/ppo/$RUN-exploiters/r<round>.pt`, where main finds it between updates and adds
   it to its league as `x-r<round>`. A line for the round goes to `runs/cloud-job/league.jsonl`, and
   `runs/cloud-job/league.round` counts the rounds done.

```bash
HOURS=24
EXPLOITER_EVERY=50
EXPLOITER_UPDATES=50 EXPLOITER_BAR=0.65 EXPLOITER_MIN_UPDATES=10 EXPLOITER_SHARE=0.15
```

- **The watcher** reads whichever run is training: the budget stops both, as before. An exploiter it stops for
  going bad is dropped (its verdict kept in `runs/cloud-job/league/`) and main goes on. Crashes are three in
  all, across both kinds of run.
- **Stopping and restarting** work as before: SIGTERM checkpoints, and a restart goes on from the round it was in,
  resuming whichever run was training.
- **The summary** gains a table of the exploiters: what each was trained against, its updates, its win rate
  against main and why it stopped, and main's win rate against it now (`league_x-r<round>_win_rate`).
- **What it costs:** while an exploiter trains main does not. On the first rented run an update was about 4
  minutes, so 50 main updates and up to 50 an exploiter is up to about 6.7 hours a round, 3 to 4 rounds a day
  if every exploiter runs to its limit, and half of the day's updates go to exploiters. Fewer exploiter updates,
  or a bar they reach sooner, leave main more of it.
- **Main's network at the end** is still `runs/ppo/$RUN/latest.pt`, which the final evaluation plays.

## Running by hand

Each in `tmux`, from the repository root, after `bash python/rift/cloud/setup.sh` and `source runs/cloud-env.sh`.

1. **The warm start at the plan's size** (9.7M parameters):
   ```bash
   python -m rift.bc_warmstart --config python/rift/configs/bc-cloud.yaml
   ```
   It resumes if stopped. Scaled from this PC, and not measured: 40,000 policy games under an hour on 16 threads,
   2 hours of Gumbel games by the config's cap, 4 hours of training.
2. **PPO:**
   ```bash
   python -m rift.train --config python/rift/configs/cloud.yaml --run cloud
   ```
   Starts from the warm start through `init_from`. Go through the list at the top of `cloud.yaml` in its first ten
   minutes. Watch `time_labels`, `time_store`, GPU memory and RAM in the log.

## How long

Rented by the day, and only while it gains. None of this is measured there yet:

| Step | Time | From |
|---|---|---|
| Setup and tests | about 1 hour | the script, plus Torch's download |
| Warm start, `bc-cloud.yaml` | 7 to 8 hours | 40,000 + 10,000 + 10,000 policy games, 2 hours of Gumbel games, 4 hours of training |
| PPO, `cloud.yaml` | the rest of the day, then by the day | 5,000 updates is a cap, not a plan |

An update there is 8,192 games x 64 steps on the default preset, 32 times this PC's rows on a network four times
the size. Scaled from this PC, about 5 to 15 minutes an update, and the first hour measures it. After each day,
`rift.evaluate` against `benchmark` and against `runs/ppo/b8-2026-11-07/u300.pt` (this PC's best) decides whether
another day is worth it.

## Bringing results home

Before stopping the machine, and every few hours during a run:

```bash
rsync -az -e "ssh -p PORT" --include "*/" --include "*.pt" --include "*.json" --include "*.jsonl" --include "*.txt" --exclude "*" root@HOST:riftbound-simulator/runs/ runs/cloud/
```

This skips the training shards, which are large and regenerate from the config. `.pt` files load on either system.

## To measure there

- The slowdown from after-state at this size. On this PC, playing was 0.67x and a PPO update 1.6x as long.
- Search with an after-state network: `rift.evaluate --agent net+search:sims=256,worlds=16 --b net`.
- After-state as full tokens rather than a row per move. **Not built.** It costs about 5x the network, and is worth
  building only if the row version stops gaining.
