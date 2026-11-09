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
# The league loop (exploiters, port/CLOUD.md), off unless EXPLOITER_EVERY is set:
#   EXPLOITER_EVERY=50      main trains this many updates a round, then an exploiter trains against it
#                           frozen, and its network joins main's league in runs/ppo/$RUN-exploiters
#   EXPLOITER_UPDATES=50    an exploiter's most updates
#   EXPLOITER_BAR=0.65      it stops sooner once its win rate against main reaches this
#   EXPLOITER_MIN_UPDATES=10    and not before this many updates
#   EXPLOITER_SHARE=0.15    the share of main's games against exploiters
# Everything it says goes to runs/cloud-job/log.txt too.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 2
JOB=runs/cloud-job
mkdir -p "$JOB"
exec > >(tee -a "$JOB/log.txt") 2>&1
exec 9>"$JOB/lock"
flock -n 9 || { echo "another copy of the job is running"; exit 0; }

HOURS=24 RUN=cloud PUSH_REMOTE="" PUSH_BRANCH=cloud-results PUSH_EMAIL=cloud-job@localhost PUSH_EVERY_MINUTES=120 STOP_COMMAND=""
CONFIG=python/rift/configs/cloud.yaml WARM_START=1
EXPLOITER_EVERY="" EXPLOITER_UPDATES=50 EXPLOITER_BAR=0.65 EXPLOITER_MIN_UPDATES=10 EXPLOITER_SHARE=0.15
[ -f "$JOB/settings.sh" ] && . "$JOB/settings.sh"
PPO_DIR="runs/ppo/$RUN"
EXPLOITER_DIR="runs/ppo/$RUN-exploiters"
# The run the watcher reads (`watched ppo`): main's, or an exploiter's while one trains.
WATCH_DIR="$PPO_DIR"
say() { echo "$(date -u '+%F %T') $*"; }
fail() { say "STOPPED: $*"; push "stopped: $*"; exit 1; }
export GIT_SSH_COMMAND="ssh -i $PWD/$JOB/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"

push() {
    [ -n "$PUSH_REMOTE" ] && [ -f "$JOB/deploy_key" ] || return 0
    local out=runs/cloud-results
    rm -rf "$out" && mkdir -p "$out"
    if [ -d "$PPO_DIR" ]; then
        local league=()
        [ -f "$JOB/league.jsonl" ] && league=(--league "$JOB/league.jsonl") && cp "$JOB/league.jsonl" "$out/"
        python -m rift.cloud.watch summary "$PPO_DIR" --started "$(cat "$JOB/ppo.started" 2>/dev/null || date +%s)" "${league[@]}" --out "$out/summary.md"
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
            verdict=$(python -m rift.cloud.watch verdict "$WATCH_DIR" --started "$(cat "$JOB/ppo.started")" --hours "$HOURS")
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

minutes_left() { echo $(( HOURS * 60 - ( $(date +%s) - $(cat "$JOB/ppo.started") ) / 60 )); }

# One training run of the league loop, watched, and resumed after a crash (three in all over PPO): the run's
# folder, then the trainer's arguments. Returns 0 when it stopped by itself, 1 when time is up or the
# watcher stopped it.
train_phase() {
    local dir=$1
    shift
    while true; do
        local left resume=()
        left=$(minutes_left)
        [ "$left" -gt 0 ] || return 1
        # u0.pt: stopped before its first checkpoint, which a new start would refuse.
        if [ -f "$dir/latest.pt" ]; then resume=(--resume); elif [ -f "$dir/u0.pt" ]; then resume=(--resume u0.pt); fi
        WATCH_DIR="$dir"
        if watched ppo python -m rift.train "$@" "${resume[@]}" --max-minutes "$left"; then
            WATCH_DIR="$PPO_DIR"
            [ -f "$JOB/ppo.verdict" ] && return 1
            # Stopped by hand to change its settings (port/CLOUD.md): resumed with them, and the round goes on.
            if [ -f "$JOB/restart" ]; then
                rm -f "$JOB/restart"
                say "restarting $dir with its settings as they are now"
                continue
            fi
            return 0
        fi
        WATCH_DIR="$PPO_DIR"
        [ -f "$JOB/ppo.verdict" ] && return 1
        crashes=$((crashes + 1))
        say "training exited with an error ($crashes)"
        [ "$crashes" -lt 3 ] || fail "training crashed three times"
        sleep 30
    done
}

# AlphaStar's main exploiters, in rounds until the time is up: main trains to the round's update; an
# exploiter starts from main's network and trains against it frozen until it wins EXPLOITER_BAR of its
# games or has had EXPLOITER_UPDATES; its network goes to main's league (rift.exploit). A finished round
# is in league.round, so a restart goes on from the round it was in.
league_loop() {
    mkdir -p "$EXPLOITER_DIR" "$JOB/league"
    local main=(--config "$CONFIG" --run "$RUN" --set "league.exploiter_dir=$EXPLOITER_DIR" --set "league.exploiter_share=$EXPLOITER_SHARE")
    while true; do
        local round k goal run dir target
        round=$(cat "$JOB/league.round" 2>/dev/null || echo 0)
        k=$((round + 1))
        goal=$((k * EXPLOITER_EVERY))
        say "== league round $k: main to update $goal"
        train_phase "$PPO_DIR" "${main[@]}" --until "$goal" || return 0
        # Short of its goal it stopped for good: run.updates, or short of RAM.
        [ "$(python -m rift.exploit ended "$PPO_DIR")" = "$goal until update $goal" ] || return 0
        run="$RUN-x$k" dir="runs/ppo/$RUN-x$k" target="$JOB/league/main-r$k.pt"
        [ -f "$target" ] || python -m rift.exploit export "$PPO_DIR/latest.pt" "$target" || fail "copying main's network"
        say "== league round $k: exploiter $run against main's update $goal"
        if train_phase "$dir" --config "$CONFIG" --run "$run" --set "init_from=$target" --set "league.target=$target" \
            --set "run.updates=$EXPLOITER_UPDATES" --set "run.stop_win_rate=$EXPLOITER_BAR" --set "run.stop_min_updates=$EXPLOITER_MIN_UPDATES" --set eval.every=0; then
            python -m rift.exploit export "$dir/latest.pt" "$EXPLOITER_DIR/r$k.pt" || fail "copying exploiter $k's network"
            python -m rift.exploit record "$dir" --round "$k" --main-update "$goal" --file "$EXPLOITER_DIR/r$k.pt" >> "$JOB/league.jsonl"
            say "exploiter $k stopped at $(python -m rift.exploit ended "$dir")"
        elif [ "$(minutes_left)" -gt 0 ] && [ -f "$JOB/ppo.verdict" ]; then
            # The watcher stopped it as a run gone bad, not for the time: main goes on without it.
            say "exploiter $k dropped: $(cat "$JOB/ppo.verdict")"
            mv "$JOB/ppo.verdict" "$JOB/league/x$k.verdict"
        else
            return 0
        fi
        echo "$k" > "$JOB/league.round"
        push "league round $k"
    done
}

say "== job starts: run $RUN, $HOURS hours of PPO from $CONFIG${EXPLOITER_EVERY:+, an exploiter every $EXPLOITER_EVERY updates}"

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
    crashes=0
    if [ -n "$EXPLOITER_EVERY" ]; then
        league_loop
    else
        while true; do
            left=$(minutes_left)
            [ "$left" -gt 0 ] || break
            resume=()
            [ -f "$PPO_DIR/latest.pt" ] && resume=(--resume)
            if watched ppo python -m rift.train --config "$CONFIG" --run "$RUN" "${resume[@]}" --max-minutes "$left"; then
                # Stopped by hand to change its settings (port/CLOUD.md): resumed with them.
                if [ -f "$JOB/restart" ] && [ ! -f "$JOB/ppo.verdict" ]; then
                    rm -f "$JOB/restart"
                    say "restarting with the settings as they are now"
                    continue
                fi
                break
            fi
            # A crash (the PC run's CUDA "unknown error", say) resumes from the last checkpoint, three times.
            [ -f "$JOB/ppo.verdict" ] && break
            crashes=$((crashes + 1))
            say "training exited with an error ($crashes)"
            [ "$crashes" -lt 3 ] || fail "training crashed three times"
            sleep 30
        done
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
