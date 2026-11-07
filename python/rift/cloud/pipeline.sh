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
# Everything it says goes to runs/cloud-job/log.txt too.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 2
JOB=runs/cloud-job
mkdir -p "$JOB"
exec > >(tee -a "$JOB/log.txt") 2>&1
exec 9>"$JOB/lock"
flock -n 9 || { echo "another copy of the job is running"; exit 0; }

HOURS=24 RUN=cloud PUSH_REMOTE="" PUSH_BRANCH=cloud-results PUSH_EMAIL=cloud-job@localhost PUSH_EVERY_MINUTES=120 STOP_COMMAND=""
[ -f "$JOB/settings.sh" ] && . "$JOB/settings.sh"
PPO_DIR="runs/ppo/$RUN"
say() { echo "$(date -u '+%F %T') $*"; }
fail() { say "STOPPED: $*"; push "stopped: $*"; exit 1; }
export GIT_SSH_COMMAND="ssh -i $PWD/$JOB/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"

push() {
    [ -n "$PUSH_REMOTE" ] && [ -f "$JOB/deploy_key" ] || return 0
    local out=runs/cloud-results
    rm -rf "$out" && mkdir -p "$out"
    if [ -d "$PPO_DIR" ]; then
        python -m rift.cloud.watch summary "$PPO_DIR" --started "$(cat "$JOB/ppo.started" 2>/dev/null || date +%s)" --out "$out/summary.md"
        cp "$PPO_DIR/log.jsonl" "$out/" 2>/dev/null
        # The network alone, with what loading it needs (`evaluate.network_from_checkpoint`).
        [ -f "$PPO_DIR/latest.pt" ] && python - "$PPO_DIR/latest.pt" "$out/network.pt" <<'EOF'
import sys, torch
state = torch.load(sys.argv[1], map_location="cpu", weights_only=False)
torch.save({k: state[k] for k in ("identity", "config", "net", "update")}, sys.argv[2])
EOF
    fi
    cp runs/bc/run-cloud/*.json "$out/" 2>/dev/null
    cp "$JOB"/*.json "$out/" 2>/dev/null
    tail -n 400 "$JOB/log.txt" > "$out/job-log.txt"
    echo "${1:-progress}" > "$out/status.txt"
    (
        cd "$out" && git init -q && git checkout -q -b "$PUSH_BRANCH" && git add -A &&
        git -c user.name="riftbound cloud job" -c user.email="$PUSH_EMAIL" commit -q -m "Cloud job: ${1:-progress}" &&
        git push -q -f "$PUSH_REMOTE" "$PUSH_BRANCH"
    ) && say "pushed: ${1:-progress}" || say "push failed (is the deploy key added?)"
}

# Runs a command in the background, pushing every PUSH_EVERY_MINUTES while it runs. With `ppo`
# first, it also asks the watcher each minute and stops training (SIGTERM: the trainer finishes
# its update and saves) when the budget is used or the run goes bad.
watched() {
    local watch_ppo=""
    [ "$1" = ppo ] && { watch_ppo=1; shift; }
    "$@" &
    local pid=$! last=$(date +%s) asked=""
    while kill -0 "$pid" 2>/dev/null; do
        sleep 60
        if [ -n "$watch_ppo" ] && [ -z "$asked" ]; then
            verdict=$(python -m rift.cloud.watch verdict "$PPO_DIR" --started "$(cat "$JOB/ppo.started")" --hours "$HOURS")
            if [ "$verdict" != go ]; then
                say "$verdict"
                echo "$verdict" > "$JOB/ppo.verdict"
                kill -TERM "$pid"
                asked=1
            fi
        fi
        if [ $(( $(date +%s) - last )) -ge $(( PUSH_EVERY_MINUTES * 60 )) ]; then
            push progress
            last=$(date +%s)
        fi
    done
    wait "$pid"
}

say "== job starts: run $RUN, $HOURS hours of PPO"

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

if [ ! -f runs/bc/run-cloud/check.json ]; then
    say "== warm start (resumes if stopped)"
    watched python -m rift.bc_warmstart --config python/rift/configs/bc-cloud.yaml || fail "the warm start"
    push "warm start done"
fi

if [ ! -f "$JOB/ppo.done" ]; then
    say "== PPO"
    [ -f "$JOB/ppo.started" ] || date +%s > "$JOB/ppo.started"
    crashes=0
    while true; do
        left=$(( HOURS * 60 - ( $(date +%s) - $(cat "$JOB/ppo.started") ) / 60 ))
        [ "$left" -gt 0 ] || break
        resume=()
        [ -f "$PPO_DIR/latest.pt" ] && resume=(--resume)
        if watched ppo python -m rift.train --config python/rift/configs/cloud.yaml --run "$RUN" "${resume[@]}" --max-minutes "$left"; then
            break
        fi
        # A crash (the PC run's CUDA "unknown error", say) resumes from the last checkpoint, three times.
        [ -f "$JOB/ppo.verdict" ] && break
        crashes=$((crashes + 1))
        say "training exited with an error ($crashes)"
        [ "$crashes" -lt 3 ] || fail "training crashed three times"
        sleep 30
    done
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
