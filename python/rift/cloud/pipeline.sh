#!/usr/bin/env bash
# The whole training job on a rented machine, hands off (port/CLOUD.md): setup, the warm start,
# PPO, a summary and the newest network pushed to GitHub every few hours, a final evaluation,
# then an optional command that stops the machine. Each step goes on from where it stopped, so the
# provider's on-start script can run this again after a reboot. From the repository root:
#   tmux new -d -s job 'bash python/rift/cloud/pipeline.sh'
# Settings, all optional, in runs/cloud-job/settings.sh (a shell file this sources):
#   HOURS=24                PPO's time budget, counted from PPO's first start
#   RUN=cloud               the run's name under runs/ppo/
#   PUSH_REMOTE=git@github.com:owner/repo.git    where results go; needs the deploy key below
#   PUSH_BRANCH=cloud-results   force-pushed each time: one commit, the newest results only
#   PUSH_EMAIL=...          the commits' author email
#   PUSH_EVERY_MINUTES=120
#   STOP_COMMAND='...'      run once everything is done and pushed, e.g. the provider's stop command
#   CONFIG=python/rift/configs/cloud.yaml   the trainer's settings, main's and the exploiters'
#   WARM_START=1            0 skips behaviour cloning: for a CONFIG whose init_from is a network already
#                           trained, copied to the machine before the job starts (port/CLOUD.md)
# When training fails (port/CLOUD.md, "After a crash"):
#   CRASH_LIMIT=3           the job stops at this many crashes in a row with no new update between them;
#                           a crash after training has gone past its newest update starts the count again
#   STALL_MINUTES=60        a trainer that writes nothing to its log for this long is killed, its stacks
#                           and memory logged first, and resumed as after a crash; 0 never
#   GPU_TRIES=5             before each trainer start, probe CUDA up to this many times, 15, 30, 60 and
#                           120 seconds apart, until it works; 0 starts the trainer without asking
# The league loop (exploiters, port/CLOUD.md), off unless EXPLOITER_EVERY is set:
#   EXPLOITER_EVERY=50      main trains this many updates a round, then an exploiter trains against it
#                           frozen, and its network joins main's league in runs/ppo/$RUN-exploiters
#   EXPLOITER_UPDATES=50    an exploiter's most updates
#   EXPLOITER_BAR=0.65      it stops sooner once its win rate against main reaches this
#   EXPLOITER_MIN_UPDATES=10    and not before this many updates
#   EXPLOITER_SHARE=0.15    the share of main's games against exploiters
#   EXPLOITER_SETS=""       the exploiters' own settings, rift.train's --set key=value, space-separated,
#                           e.g. "ppo.lr=3.0e-4 ppo.entropy=0.03"; main keeps CONFIG's
# Everything it says goes to runs/cloud-job/log.txt too. The functions are in lib.sh, next to this.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 2
JOB=runs/cloud-job
mkdir -p "$JOB"
exec > >(tee -a "$JOB/log.txt") 2>&1
exec 9>"$JOB/lock"
flock -n 9 || { echo "another copy of the job is running"; exit 0; }

HOURS=24 RUN=cloud PUSH_REMOTE="" PUSH_BRANCH=cloud-results PUSH_EMAIL=cloud-job@localhost PUSH_EVERY_MINUTES=120 STOP_COMMAND=""
CONFIG=python/rift/configs/cloud.yaml WARM_START=1
CRASH_LIMIT=3 STALL_MINUTES=60 GPU_TRIES=5
EXPLOITER_EVERY="" EXPLOITER_UPDATES=50 EXPLOITER_BAR=0.65 EXPLOITER_MIN_UPDATES=10 EXPLOITER_SHARE=0.15 EXPLOITER_SETS=""
[ -f "$JOB/settings.sh" ] && . "$JOB/settings.sh"
PPO_DIR="runs/ppo/$RUN"
EXPLOITER_DIR="runs/ppo/$RUN-exploiters"
# The run the watcher reads (`watched ppo`): main's, or an exploiter's while one trains.
WATCH_DIR="$PPO_DIR"
. python/rift/cloud/lib.sh
export GIT_SSH_COMMAND="ssh -i $PWD/$JOB/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"

say "== job starts: run $RUN, $HOURS hours of PPO from $CONFIG${EXPLOITER_EVERY:+, an exploiter every $EXPLOITER_EVERY updates${EXPLOITER_SETS:+ with $EXPLOITER_SETS}}"

if [ ! -f "$JOB/setup.done" ]; then
    say "== setup"
    bash python/rift/cloud/setup.sh || fail "setup"
    touch "$JOB/setup.done"
fi
. runs/cloud-env.sh
nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader

# A deploy key of this machine's own: its public half goes in the repository's Settings, Deploy keys,
# with write access. Until it is there, pushes fail and say so; nothing else waits on them.
if [ -n "$PUSH_REMOTE" ] && [ ! -f "$JOB/deploy_key" ]; then
    ssh-keygen -q -t ed25519 -N "" -C "riftbound-cloud-job" -f "$JOB/deploy_key"
fi
[ -f "$JOB/deploy_key.pub" ] && say "deploy key: $(cat "$JOB/deploy_key.pub")"

if [ "$WARM_START" = 1 ] && [ ! -f runs/bc/run-cloud/check.json ]; then
    say "== warm start (resumes if stopped)"
    watched python -m rift.bc_warmstart --config python/rift/configs/bc-cloud.yaml || fail "the warm start"
    push "warm start done"
fi

if [ ! -f "$JOB/ppo.done" ]; then
    say "== PPO"
    [ -f "$JOB/ppo.started" ] || date +%s > "$JOB/ppo.started"
    crashes=0 crashes_total=0
    if [ -n "$EXPLOITER_EVERY" ]; then
        league_loop
    else
        # Until the time is up, the watcher stops it or it stops by itself; resumed after a crash (the PC run's
        # CUDA "unknown error", say) and after a stop by hand with the restart file.
        train_phase "$PPO_DIR" --config "$CONFIG" --run "$RUN"
    fi
    touch "$JOB/ppo.done"
    push "PPO done"
fi

if [ ! -f "$JOB/final.done" ]; then
    say "== final evaluation"
    threads=$(nproc)
    python -m rift.evaluate --a "$PPO_DIR/latest.pt" --b benchmark --decks proper,exam,heldout --deals 200 --modes greedy --threads "$threads" --json "$JOB/final-vs-benchmark.json"
    # This PC's best network, copied here when the job was set up (port/CLOUD.md).
    [ -f runs/home/best.pt ] && python -m rift.evaluate --a "$PPO_DIR/latest.pt" --b runs/home/best.pt --decks proper,exam,heldout --deals 200 --modes greedy --threads "$threads" --json "$JOB/final-vs-home.json"
    touch "$JOB/final.done"
fi

push "finished"
say "== finished"
if [ -n "$STOP_COMMAND" ]; then
    say "stopping the machine: $STOP_COMMAND"
    eval "$STOP_COMMAND"
fi
