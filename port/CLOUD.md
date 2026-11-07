# Training on a rented GPU

**Nothing here has run yet.** The Ubuntu install on this PC does not start
(`Wsl/Service/CreateInstance/CreateVm/MountDisk/HCS/ERROR_NOT_SUPPORTED`), so `setup.sh` is first tested on the
rented machine. The Rust workspace and `rb-py` do compile for `x86_64-unknown-linux-gnu` (`cargo check` from this PC,
with `zig cc` as the C compiler for mimalloc, 2026-11-04), so the code has no Windows-only gap; linking, Torch on CUDA
and the script itself are untested. The first hour there is for finding what this PC could not show.

## The machine

A verified RTX 4090, at least 32 vCPU, 64 GB RAM and 200 GB disk, on demand rather than interruptible, on a
Linux image with NVIDIA drivers. The owner of the account rents it and gives SSH access.
Stop it when a run ends: it bills by the hour, and check whether a stopped machine's disk still bills.

## Setting up

From this PC, at the repository root, with `HOST` and `PORT` from the rental. Git-ignored files are not needed: the
recordings and `runs/` are all regenerated or sent separately.

```bash
ssh -p PORT root@HOST mkdir -p riftbound-simulator
git archive HEAD | ssh -p PORT root@HOST tar x -C riftbound-simulator
ssh -p PORT root@HOST "cd riftbound-simulator && bash python/rift/cloud/setup.sh"
```

`setup.sh` installs what is missing, builds `rb-py` on the `fast` profile, checks that Torch sees the GPU, and runs the
Python tests. Those use the CPU and take about a minute here.

## Running

Each in `tmux`, from the repository root, after `source runs/cloud-env.sh`.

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
