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
- **After a crash** training resumes from its last checkpoint, until `CRASH_LIMIT` (3) crashes in a row with no new
  update between them (below).
- **At the end:** `latest.pt` against `benchmark` and against `runs/home/best.pt`, 200 deals on proper, exam and
  held-out, pushed, then `STOP_COMMAND` if set. Without one the machine keeps billing until it is destroyed. On
  vast.ai the instance can stop itself with its own key, which vast.ai puts in `/etc/environment`:
  `STOP_COMMAND='. /etc/environment; vastai stop instance "$CONTAINER_ID" --api-key "$CONTAINER_API_KEY"'`. A stopped
  instance no longer bills the GPU; its disk (and the files on it) is billed until it is destroyed.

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

### After a crash

The job starts the trainer again from its last checkpoint, 30 seconds after it fails. **It stops at `CRASH_LIMIT`
(3) crashes in a row with no new update between them.** A crash after training has gone past the newest update it
had reached before that start counts as the first again, so a crash after 20 good updates starts the count over.
Updates replayed from the checkpoint are not new: a crash that comes back at the same update still runs out the
count. Before, three crashes over the whole of PPO stopped the job, and the second run had two in 9 hours, each
followed by normal training. Each crash gets a line saying why, as far as the job can tell (stalled, the kernel's OOM
killer, CUDA would not start, or the exit status), how far training got, and the count. The settings, in
`settings.sh`:

```bash
CRASH_LIMIT=3 STALL_MINUTES=60 GPU_TRIES=5
```

- **CUDA at start-up.** Before each trainer start a small process puts a tensor on the GPU, up to `GPU_TRIES` (5)
  times, 15, 30, 60 and 120 seconds apart; after the last the trainer starts anyway and the crash rule decides. A
  crash whose output shows CUDA failing to start waits 2 minutes rather than 30 seconds. On 2026-11-09 main
  started right after an exploiter's process had exited and got "CUDA driver initialization failed"; the retry 30
  seconds later worked. Nothing says why: at that run's other starts CUDA came up, the exploiter's too, which started
  a minute after main's process exited. `GPU_TRIES=0` skips the probe.
- **A stalled trainer.** One that has written nothing to its `log.jsonl` for `STALL_MINUTES` (60), since it started
  or last wrote, is killed and resumed, and that counts as a crash. First the job logs memory (below) and sends it
  SIGUSR1, on which `rift.train` writes every thread's stack to the job's log (`faulthandler`): where it hung.
  Then SIGKILL, not SIGTERM, which a trainer that came back would answer by finishing its update and exiting 0, read
  as done. An update is about 3 minutes there and an evaluation about 7; a config with much longer updates needs a
  larger value. 0 switches it off.
- **Memory.** While a trainer runs the job writes a line a minute to `runs/cloud-job/memory.tsv`: the trainer's
  resident memory and its peak (`/proc/<pid>/status`), and the container's (cgroup `memory.current` and
  `memory.peak`). After a crash or a stall it logs the cgroup's numbers, `memory.events` and `memory.stat` (anon,
  file, shmem and the rest), `free -m`, the processes holding the most, and memory.tsv's last 4 hours, a line every
  20 minutes. Each update in `log.jsonl` also has `ram_peak_mb`, the trainer's peak so far, and `cgroup_mb` and
  `cgroup_peak_mb`.

**The OOM kill of 2026-11-09, what the logs show.** The trainer logged update 32 at 02:33 at 9.3 GB resident, then
nothing at all for 3 hours 14 minutes, until the kernel killed it at 05:47 (`memory.events`: `oom_kill 1`, a 171 GB
limit). Its 32 updates before had been at most 9.3 GB, and the rest of the run stayed between 8.8 and 9.8 GB.
Resumed from update 30, it replayed 31 and 32 and went past 33 as usual. So it was not memory creeping up over
updates: something in one update never finished, and memory grew until the kernel killed the trainer, the largest
process, at the limit. When it grew, and what was working, the logs cannot say (the games, the engine or the
learner); memory.tsv and the stack dump will the next time, and the stall watchdog bounds the cost to about an hour. Two things it did show: `ram_free_mb` and `run.ram_stop_mb` read
the host's memory (psutil, `/proc/meminfo`), which said about 400 GB free under the container's 171 GB, so the
trainer's own RAM guard could not have stopped it cleanly; and the console's `ram` read 0 MB on Linux, where
`ram_private_mb` does not exist (it shows the resident memory there now).

### Deck search on a rented machine

`rift.deck_search` (plan C7, `python/rift/README.md`) needs only the network and the code: after `setup.sh`, one
search a Legend in `tmux`, one after another, and its folder brought home with `rsync` as the training run's. A
stopped search goes on where it was when started again with the same `--run`.

```bash
. runs/cloud-env.sh && cd python
for legend in defender-of-tomorrow relentless-storm the-exile wuju-bladesman grand-duelist; do
  python -m rift.deck_search --run ../runs/deck-search/$legend --start $legend --pilot ../runs/cloud-results/network.pt --device cuda --slots 512 --threads 56
done
```

### Starting from a trained network

A machine that is destroyed takes its checkpoints with it; what is kept is the pushed `network.pt` (the network
alone, without the optimizer or the league). A changed deck pool also refuses a resume. To go on from such a
network, the job's settings are `CONFIG=python/rift/configs/cloud-continue.yaml` and `WARM_START=0`: no behaviour
cloning, and a new run whose `init_from` is the network. The run after the second is
`CONFIG=python/rift/configs/cloud-next.yaml`, the same with twice the best-of-threes, `match.entropy`, and the deck
builder dealing a tenth of the games (plan C7b; its header says why). The fourth is `CONFIG=python/rift/configs/cloud-run4.yaml`
from the third run's network (the `cloud-results-3` branch): its header lists what changed and why. The fifth is
`cloud-run5.yaml` from the fourth's, and the sixth, ready to start, `cloud-run6.yaml` from the fifth's
(`cloud-results-5`, at `runs/cloud-results-5/network.pt`; `plan/handoff/HANDOFF.md`, "Continuing training"). Copy the network,
and for `cloud-next.yaml` and `cloud-run4.yaml` the deck builder, to the machine before the job starts:

```bash
git show origin/cloud-results:network.pt > runs/cloud-results/network.pt    # on this PC
scp -P PORT runs/cloud-results/network.pt root@HOST:D/runs/cloud-results/
scp -P PORT runs/cloud-results/network.pt root@HOST:D/runs/home/best.pt     # what the final evaluation compares with
ssh -p PORT root@HOST mkdir -p D/runs/builder/warm
scp -P PORT runs/builder/warm/builder.pt root@HOST:D/runs/builder/warm/     # cloud-next.yaml's builder.init
```

**The deck builder** (`builder.init: runs/builder/warm/builder.pt`, from the repository's root, where the job runs) is
C7a's warm start, `python -m rift.builder warmstart`'s file, git-ignored like every run. Without it the trainer stops
at once ("builder.init: no deck builder at ...") and the crash rule ends the job. It must be made from the same cards
as the commit the machine runs, or loading refuses it. The run copies it to `builder/warm.pt` in its own folder, so a
resume needs nothing more; the run's `builder/best/`, `best.json` and `scored.jsonl` are pushed with the results. Its
share alone of `env` may change on resuming: with `builder: 0` in the config's `deck_sampling` the run starts without
it, and it can join later by editing the share back and using the restart file ("Changing settings mid-run").

A network trained before a card was fixed still loads: when the same cards are there and only some cards' rows of
the card table changed, `checkpoint.check_identity` says so and goes on, because the table is what the network
reads, not its weights. Any other difference is still refused.

## Exploiters (the league loop)

**Run for one round, on the second rented run, which found nothing (below).** Off unless `EXPLOITER_EVERY` is in
`settings.sh`; without it PPO runs as above. With it, PPO goes in rounds, one process at a time on the one GPU, until
`HOURS` is used:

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
EXPLOITER_SETS="ppo.lr=3.0e-4 ppo.lr_final=1.5e-4 ppo.entropy=0.03 ppo.entropy_final=0.01"
```

**The exploiters' own settings:** `EXPLOITER_SETS` (empty by default) is a list of `rift.train --set key=value`,
separated by spaces, given to every exploiter after the job's own settings for it; main keeps `CONFIG`'s. Without
it an exploiter trains with main's settings, and that is what the first round did:

- **The first round found nothing.** On the second rented run (2026-11-09), with `cloud-continue.yaml`'s settings
  (lr 1e-4, entropy 0.01), the exploiter against main's update 50 stood at 50.4% against it after all 50 updates and
  149,209 games, and main's rate against it in its league ended near 50% too (50.3%). It cost 1.8 hours of the
  GPU, and the rounds were switched off mid-run.
- **Why main's settings may suit it badly** (reasoning, not measured): they are for fine-tuning a trained network,
  a small step and a small entropy weight, and an exploiter starts from those weights at 50%. The schedules also span the exploiter's own `run.updates` (`EXPLOITER_UPDATES`, 50), not main's
  5,000, so within its 50 updates its lr halves and its entropy weight falls tenfold, to 0.001.
- **A suggested start, not yet tried,** is the line above: three times main's step and entropy weight, with finals
  that keep them up to the end of the round. At lr 3e-4 the first rented run's KL ran away (plan/STATUS.md,
  2026-11-07); that was in the match decisions, which `match.policy_weight: 0.25` now holds, and an exploiter the
  watcher stops for going bad is dropped while main goes on. Watch its `kl` and `target` in the log.
- Any setting can go there, but not those the job sets for exploiters: `init_from`, `league.target`, `run.updates`,
  `run.stop_win_rate`, `run.stop_min_updates` and `eval.every` come from the settings above. Write the
  exponent either way: `--set` reads `3e-4` as the number, where PyYAML alone reads it as text.

- **The watcher** reads whichever run is training: the budget stops both, as before. An exploiter it stops for
  going bad is dropped (its verdict kept in `runs/cloud-job/league/`) and main goes on. The crash rule counts
  crashes across both kinds of run.
- **Stopping and restarting** work as before: SIGTERM checkpoints, and a restart goes on from the round it was in,
  resuming whichever run was training.
- **The summary** gains a table of the exploiters: what each was trained against, its updates, its win rate
  against main and why it stopped, and main's win rate against it now (`league_x-r<round>_win_rate`).
- **What it costs:** while an exploiter trains main does not. On the first rented run an update was about 4
  minutes, so 50 main updates and up to 50 an exploiter is up to about 6.7 hours a round, 3 to 4 rounds a day
  if every exploiter runs to its limit, and half of the day's updates go to exploiters. Fewer exploiter updates,
  or a bar they reach sooner, leave main more of it. On the second run main's updates were about 3 minutes and
  the exploiter's about 2.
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
