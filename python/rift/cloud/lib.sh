# The cloud job's pieces (port/CLOUD.md). pipeline.sh sets its settings and then sources this file. The tests
# (rift.test_cloud) source it too, with stub commands, to run the crash rule, the GPU wait, the stall watchdog and
# the league loop without a GPU. It needs JOB, PPO_DIR, EXPLOITER_DIR, WATCH_DIR and pipeline.sh's settings.

# Timings the tests shorten; on the machine they stay as here.
POLL_SECONDS=${POLL_SECONDS:-60}                # how often the watcher looks at a trainer
RETRY_SECONDS=${RETRY_SECONDS:-30}              # the wait before a crashed trainer is started again
CUDA_RETRY_SECONDS=${CUDA_RETRY_SECONDS:-120}   # the wait instead when CUDA would not start
GPU_WAIT_SECONDS=${GPU_WAIT_SECONDS:-15}        # the GPU probe's first wait, doubled at each try
DUMP_SECONDS=${DUMP_SECONDS:-5}                 # a stalled trainer's time to write its stacks before SIGKILL
CGROUP=${CGROUP:-/sys/fs/cgroup}                # the container's memory counters (cgroup v2; v1 under memory/)
# What a trainer prints when CUDA would not start. On 2026-11-09 it was the first of these, as main started
# right after an exploiter's process had exited; the retry 30 seconds later worked.
CUDA_START_ERRORS='CUDA driver initialization failed|CUDA error: initialization error|cudaErrorInitializationError|no CUDA-capable device|Found no NVIDIA driver|CUDA unknown error - this may be due to'
# Crashes in a row with no new update between them, and in all. STALLED: the watcher killed the trainer as stalled.
crashes=${crashes:-0} crashes_total=${crashes_total:-0} STALLED=""

say() { echo "$(date -u '+%F %T') $*"; }
# The machine is stopped (STOP_COMMAND) when the job ends, finished or failed: a failed job left running bills an
# idle GPU until someone looks (2026-11-10). A stopped machine keeps its disk, so nothing is lost.
stop_machine() {
    [ -n "$STOP_COMMAND" ] || return 0
    say "stopping the machine: $STOP_COMMAND"
    eval "$STOP_COMMAND"
}
fail() { say "STOPPED: $*"; push "stopped: $*"; stop_machine; exit 1; }

push() {
    [ -n "$PUSH_REMOTE" ] && [ -f "$JOB/deploy_key" ] || return 0
    local out=runs/cloud-results
    rm -rf "$out" && mkdir -p "$out"
    if [ -d "$PPO_DIR" ]; then
        local league=()
        [ -f "$JOB/league.jsonl" ] && league=(--league "$JOB/league.jsonl") && cp "$JOB/league.jsonl" "$out/"
        python -m rift.cloud.watch summary "$PPO_DIR" --started "$(cat "$JOB/ppo.started" 2>/dev/null || date +%s)" "${league[@]}" --out "$out/summary.md"
        cp "$PPO_DIR/log.jsonl" "$out/" 2>/dev/null
        # The deck builder's best decks and every scored deck (plan C7b), when the run has one.
        [ -d "$PPO_DIR/builder" ] && mkdir -p "$out/builder" &&
            cp -r "$PPO_DIR/builder/best" "$PPO_DIR/builder/best.json" "$PPO_DIR/builder/scored.jsonl" "$out/builder/" 2>/dev/null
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

# The container's memory counter: $1 in cgroup v2, else $2 in v1, in MB ("max" for no limit; nothing if unreadable).
cgroup_mb() {
    local file value
    for file in "$CGROUP/$1" "$CGROUP/memory/$2"; do
        [ -r "$file" ] || continue
        value=$(cat "$file" 2>/dev/null)
        case "$value" in
            max) echo max ;;
            "" | *[!0-9]*) continue ;;
            *) echo $(( value / 1048576 )) ;;
        esac
        return 0
    done
}

# How many processes the kernel's OOM killer has ended in this container: memory.events, or v1's memory.oom_control.
# Nothing when neither can be read.
oom_kills() { cat "$CGROUP/memory.events" "$CGROUP/memory/memory.oom_control" 2>/dev/null | awk '$1 == "oom_kill" { print $2; exit }'; }

# A process's line from /proc/<pid>/status ($2: VmRSS now, VmHWM its peak), in MB.
proc_mb() { awk -v key="$2:" '$1 == key { print int($2 / 1024) }' "/proc/$1/status" 2>/dev/null; }

# A line a minute in runs/cloud-job/memory.tsv while a trainer runs: its resident memory and its peak, and the
# container's. On 2026-11-09 a trainer at 9.3 GB wrote nothing for 3 hours and was then killed for memory; this
# shows how it got there, and memory_report puts it in the log.
memory_sample() {
    [ -f "$JOB/memory.tsv" ] || printf 'time\tpid\trss_mb\trss_peak_mb\tcontainer_mb\tcontainer_peak_mb\n' > "$JOB/memory.tsv"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$(date -u '+%F %T')" "$1" "$(proc_mb "$1" VmRSS)" "$(proc_mb "$1" VmHWM)" \
        "$(cgroup_mb memory.current memory.usage_in_bytes)" "$(cgroup_mb memory.peak memory.max_usage_in_bytes)" >> "$JOB/memory.tsv"
}

# Into the log after a crash or a stall: the container's memory as the kernel counts it against its limit, the
# processes holding the most, and the trainer's last hours from memory.tsv. `free` reads the host's memory in a
# container, as psutil does for the trainer's ram_free_mb; the cgroup's numbers are the ones its limit applies to.
memory_report() {
    local now peak limit rows
    now=$(cgroup_mb memory.current memory.usage_in_bytes)
    peak=$(cgroup_mb memory.peak memory.max_usage_in_bytes)
    limit=$(cgroup_mb memory.max memory.limit_in_bytes)
    [ -n "$now$peak$limit" ] && say "memory: the container holds ${now:-?} MB, at most ${peak:-?} MB so far, of ${limit:-?} MB"
    [ -r "$CGROUP/memory.events" ] && say "memory.events: $(tr '\n' ' ' < "$CGROUP/memory.events")"
    [ -r "$CGROUP/memory.stat" ] && say "memory.stat: $(awk '$1 ~ /^(anon|file|kernel|shmem|sock|slab|unevictable)$/ { printf "%s %d MB  ", $1, $2 / 1048576 }' "$CGROUP/memory.stat")"
    command -v free > /dev/null && free -m
    ps -eo pid,rss,etime,args --sort=-rss 2> /dev/null | head -n 6 | cut -c 1-200
    if [ -f "$JOB/memory.tsv" ]; then
        say "the trainer's memory in MB, every 20 minutes over the last 4 hours, then the last 5 (runs/cloud-job/memory.tsv):"
        head -n 1 "$JOB/memory.tsv"
        rows=$(grep -v '^time' "$JOB/memory.tsv" | tail -n 245)
        printf '%s\n' "$rows" | head -n -5 | awk 'NR % 20 == 1'
        printf '%s\n' "$rows" | tail -n 5
    fi
    return 0
}

# Whether CUDA takes work, in a process of its own.
gpu_probe() { python -c 'import torch; torch.cuda.init(); torch.zeros(1).cuda(); torch.cuda.synchronize()'; }

# Before each trainer start: up to GPU_TRIES probes, GPU_WAIT_SECONDS apart and doubling (15, 30, 60, 120 s). After
# the last it starts the trainer anyway, and the crash rule decides. GPU_TRIES=0 skips it.
gpu_ready() {
    [ "${GPU_TRIES:-0}" -gt 0 ] || return 0
    local try=1 wait=$GPU_WAIT_SECONDS out
    until out=$(gpu_probe 2>&1); do
        if [ "$try" -ge "$GPU_TRIES" ]; then
            say "the GPU still fails after $try tries ($(printf '%s\n' "$out" | tail -n 1)); starting the trainer anyway"
            return 1
        fi
        say "the GPU is not ready ($(printf '%s\n' "$out" | tail -n 1)); trying again in ${wait}s"
        sleep "$wait"
        try=$((try + 1)) wait=$((wait * 2))
    done
    [ "$try" = 1 ] || say "the GPU is ready (try $try)"
    return 0
}

# The newest update in a run's log, 0 for none: what the crash rule counts as progress.
reached() { python -m rift.cloud.watch reached "$1" 2>/dev/null || echo 0; }

log_lines() { wc -l < "$JOB/log.txt" 2>/dev/null || echo 0; }

# A trainer that has written nothing to its log for STALL_MINUTES: what memory looks like, every thread's stack
# (SIGUSR1, which rift.train gives to faulthandler), then SIGKILL. Never SIGTERM: a trainer that came back from it
# would finish its update and exit 0, which reads as done. The caller counts it as a crash.
stop_stalled() {
    STALLED=1
    memory_report
    say "asking the trainer ($1) for its threads' stacks, then killing it"
    kill -USR1 "$1" 2> /dev/null && sleep "$DUMP_SECONDS"
    kill -KILL "$1" 2> /dev/null
    return 0
}

# Runs a command in the background, pushing every PUSH_EVERY_MINUTES while it runs. With `ppo` first, it also asks
# the watcher each minute, and stops training (SIGTERM: the trainer finishes its update and saves) when the budget is
# used or the run goes bad, or kills it when it has stalled (stop_stalled). It samples the trainer's memory too.
watched() {
    local watch_ppo=""
    [ "$1" = ppo ] && { watch_ppo=1; shift; }
    "$@" &
    local pid=$! last began asked="" verdict
    last=$(date +%s)
    began=$last
    while kill -0 "$pid" 2>/dev/null; do
        sleep "$POLL_SECONDS"
        if [ -n "$watch_ppo" ] && kill -0 "$pid" 2>/dev/null; then
            memory_sample "$pid"
            verdict=$(python -m rift.cloud.watch verdict "$WATCH_DIR" --started "$(cat "$JOB/ppo.started")" --hours "$HOURS" --launched "$began" --stall-minutes "$STALL_MINUTES")
            case "$verdict" in
                go) ;;
                # Acted on even after a SIGTERM: a stalled trainer cannot answer one.
                stall:*)
                    say "$verdict"
                    stop_stalled "$pid"
                    ;;
                *)
                    if [ -z "$asked" ]; then
                        say "$verdict"
                        echo "$verdict" > "$JOB/ppo.verdict"
                        kill -TERM "$pid"
                        asked=1
                    fi
                    ;;
            esac
        fi
        if [ $(( $(date +%s) - last )) -ge $(( PUSH_EVERY_MINUTES * 60 )) ]; then
            push progress
            last=$(date +%s)
        fi
    done
    wait "$pid"
}

minutes_left() { echo $(( HOURS * 60 - ( $(date +%s) - $(cat "$JOB/ppo.started") ) / 60 )); }

# After a trainer exits with an error: why, as far as the job can tell, what memory looks like, then the crash rule.
# CRASH_LIMIT crashes in a row with no new update between them stop the job; a crash after the run has passed the
# newest update it had reached before starts the count again at 1. Updates replayed from the last checkpoint are not
# new, so a crash that comes back at the same update still runs out the count. Arguments: the run's folder, the exit
# status, the newest update before the start, the log's length then, and the OOM kills then.
crashed() {
    local dir=$1 status=$2 before=$3 mark=$4 oom=$5 now oom_now why progress wait=$RETRY_SECONDS
    now=$(reached "$dir")
    now=${now:-0}
    oom_now=$(oom_kills)
    if [ -n "$STALLED" ]; then
        why="it wrote nothing to its log for $STALL_MINUTES minutes and was killed"
    elif [ -n "$oom" ] && [ -n "$oom_now" ] && [ "$oom_now" -gt "$oom" ]; then
        why="the kernel's OOM killer ended it (memory.events oom_kill $oom, now $oom_now)"
    elif tail -n +"$((mark + 1))" "$JOB/log.txt" 2>/dev/null | grep -q -E "$CUDA_START_ERRORS"; then
        why="CUDA would not start"
        wait=$CUDA_RETRY_SECONDS
    elif [ "$status" = 137 ]; then
        why="killed (SIGKILL)${oom_now:+, though memory.events counts no new OOM kill}"
    else
        why="exit status $status"
    fi
    crashes_total=$((crashes_total + 1))
    if [ "$now" -gt "$before" ]; then
        crashes=1 progress="past $before, so the count starts again"
    else
        crashes=$((crashes + 1)) progress="nothing past $before"
    fi
    say "training exited with an error: $why. It reached update $now, $progress: crash $crashes of CRASH_LIMIT $CRASH_LIMIT in a row, $crashes_total in all"
    [ -n "$STALLED" ] || memory_report
    [ "$crashes" -lt "$CRASH_LIMIT" ] || fail "training crashed $crashes times in a row without a new update"
    say "starting it again in ${wait}s"
    sleep "$wait"
}

# One training run, watched, and resumed after a crash: PPO's only run, or one of the league loop's. The run's
# folder, then the trainer's arguments. Returns 0 when it stopped by itself, 1 when time is up or the watcher
# stopped it.
train_phase() {
    local dir=$1
    shift
    while true; do
        local left resume=() before mark oom status
        [ "$(minutes_left)" -gt 0 ] || return 1
        gpu_ready
        left=$(minutes_left)
        [ "$left" -gt 0 ] || return 1
        # u0.pt: stopped before its first checkpoint, which a new start would refuse.
        if [ -f "$dir/latest.pt" ]; then resume=(--resume); elif [ -f "$dir/u0.pt" ]; then resume=(--resume u0.pt); fi
        before=$(reached "$dir")
        before=${before:-0}
        mark=$(log_lines)
        oom=$(oom_kills)
        STALLED=""
        WATCH_DIR="$dir"
        watched ppo python -m rift.train "$@" "${resume[@]}" --max-minutes "$left"
        status=$?
        WATCH_DIR="$PPO_DIR"
        [ -f "$JOB/ppo.verdict" ] && return 1
        if [ "$status" = 0 ]; then
            # Stopped by hand to change its settings (port/CLOUD.md): resumed with them, and the round goes on.
            if [ -f "$JOB/restart" ]; then
                rm -f "$JOB/restart"
                say "restarting $dir with its settings as they are now"
                continue
            fi
            return 0
        fi
        crashed "$dir" "$status" "$before" "$mark" "$oom"
    done
}

# AlphaStar's main exploiters, in rounds until the time is up: main trains to the round's update; an
# exploiter starts from main's network and trains against it frozen until it wins EXPLOITER_BAR of its
# games or has had EXPLOITER_UPDATES; its network goes to main's league (rift.exploit). A finished round
# is in league.round, so a restart goes on from the round it was in. EXPLOITER_SETS go to the exploiters
# alone, after the job's own settings for them.
league_loop() {
    mkdir -p "$EXPLOITER_DIR" "$JOB/league"
    local main=(--config "$CONFIG" --run "$RUN" --set "league.exploiter_dir=$EXPLOITER_DIR" --set "league.exploiter_share=$EXPLOITER_SHARE")
    local own=() words=() word
    read -r -a words <<< "$EXPLOITER_SETS"
    for word in "${words[@]}"; do own+=(--set "$word"); done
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
        say "== league round $k: exploiter $run against main's update $goal${EXPLOITER_SETS:+, with $EXPLOITER_SETS}"
        if train_phase "$dir" --config "$CONFIG" --run "$run" --set "init_from=$target" --set "league.target=$target" \
            --set "run.updates=$EXPLOITER_UPDATES" --set "run.stop_win_rate=$EXPLOITER_BAR" --set "run.stop_min_updates=$EXPLOITER_MIN_UPDATES" --set eval.every=0 \
            "${own[@]}"; then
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
