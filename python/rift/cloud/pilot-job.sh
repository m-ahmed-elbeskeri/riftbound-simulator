#!/usr/bin/env bash
# The pilot check's job on a rented machine (plan C3, python/rift/pilot_check.py): for each deck, train the network a
# short while with that deck dealt to it in half its games, then play the deck against the field on the same deals
# with the base network and with the tuned one piloting it; results pushed, the machine stopped. Every step goes on
# from where it stopped. After pipeline.sh's setup (runs/cloud-env.sh), from the repository root:
#   tmux new -d -s pilot 'bash python/rift/cloud/pilot-job.sh'
# Settings, in runs/cloud-job/pilot-settings.sh (a shell file this sources):
#   PILOT=runs/home/network.pt       the base network, copied to the machine before the job starts
#   DECKS="name=path name=path"      the decks to check, paths from the repository root
#   FIELD_FILE=decks/postban-2026-12-26/decks.txt   the field, as rift.meta matrix's --decks (paths from python/);
#                                    the check of 2026-11-17 played decks/postban-2026-11-23, the field repaired by rule
#   TRAIN_CONFIG=python/rift/configs/cloud-run4.yaml TRAIN_UPDATES=30 TRAIN_SHARE=0.5 TRAIN_SETS=""
#   UNITS=200                        the measurement's units a deck (best of three, both seats, two arms)
#   SLOTS=512 THREADS=$(nproc)
#   PUSH_REMOTE= PUSH_BRANCH=pilot-check PUSH_EMAIL=   as pipeline.sh, with its deploy key
#   STOP_COMMAND=''                  run once everything is done and pushed, or the job has failed
# Touch runs/cloud-job/no-stop before stopping the job by hand, or it stops the machine.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 2
JOB=runs/cloud-job
OUT=runs/pilot-check
mkdir -p "$JOB" "$OUT"
exec > >(tee -a "$JOB/pilot-log.txt") 2>&1
exec 9>"$JOB/pilot-lock"
flock -n 9 || { echo "another copy of the pilot job is running"; exit 0; }

PILOT=runs/home/network.pt DECKS="" FIELD_FILE=decks/postban-2026-12-26/decks.txt
TRAIN_CONFIG=python/rift/configs/cloud-run4.yaml TRAIN_UPDATES=30 TRAIN_SHARE=0.5 TRAIN_SETS=""
UNITS=200 SLOTS=512 THREADS=$(nproc)
PUSH_REMOTE="" PUSH_BRANCH=pilot-check PUSH_EMAIL=cloud-job@localhost STOP_COMMAND=""
[ -f "$JOB/pilot-settings.sh" ] && . "$JOB/pilot-settings.sh"
. runs/cloud-env.sh
export GIT_SSH_COMMAND="ssh -i $PWD/$JOB/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"

say() { echo "$(date -u '+%F %T') pilot: $*"; }
stop_machine() {
    [ -n "$STOP_COMMAND" ] && [ ! -f "$JOB/no-stop" ] || return 0
    say "stopping the machine: $STOP_COMMAND"
    eval "$STOP_COMMAND"
}
push() {
    [ -n "$PUSH_REMOTE" ] && [ -f "$JOB/deploy_key" ] || return 0
    local out=runs/pilot-results
    rm -rf "$out" && mkdir -p "$out"
    cp "$OUT"/*.json "$out/" 2>/dev/null
    for t in runs/ppo/pilot-*; do
        [ -d "$t" ] && mkdir -p "$out/train/$(basename "$t")" && cp "$t/log.jsonl" "$out/train/$(basename "$t")/" 2>/dev/null
    done
    tail -n 300 "$JOB/pilot-log.txt" > "$out/job-log.txt"
    echo "$1" > "$out/status.txt"
    (
        cd "$out" && git init -q && git checkout -q -b "$PUSH_BRANCH" && git add -A &&
        git -c user.name="riftbound cloud job" -c user.email="$PUSH_EMAIL" commit -q -m "Pilot check: $1" &&
        git push -q -f "$PUSH_REMOTE" "$PUSH_BRANCH"
    ) && say "pushed: $1" || say "push failed (is the deploy key added?)"
}
fail() { say "STOPPED: $*"; push "stopped: $*"; stop_machine; exit 1; }
from_python() { case "$1" in /*) echo "$1" ;; *) echo "../$1" ;; esac; }
network_of() {
    python - "$1" "$2" <<'EOF'
import sys, torch
state = torch.load(sys.argv[1], map_location="cpu", weights_only=False)
torch.save({k: state[k] for k in ("identity", "config", "net", "update")}, sys.argv[2])
EOF
}

say "== starts: decks $DECKS; $TRAIN_UPDATES updates each at a share of $TRAIN_SHARE, base $PILOT"
for entry in $DECKS; do
    name=${entry%%=*} deck=${entry#*=}
    [ -f "$OUT/$name.json" ] && continue
    dir=runs/ppo/pilot-$name
    if [ ! -f "$OUT/$name.pt" ]; then
        say "== $name: training on $deck"
        from_python "$deck" > "$OUT/$name-deck.txt"
        resume=()
        [ -f "$dir/latest.pt" ] && resume=(--resume)
        # No evaluations inside the run: the measurement below is the evaluation.
        # shellcheck disable=SC2086
        python -m rift.train --config "$TRAIN_CONFIG" --run "pilot-$name" --set "init_from=$PILOT" \
            --set "env.deck_sampling.builder=$TRAIN_SHARE" --set "builder.found=$OUT/$name-deck.txt" \
            --set "run.updates=$TRAIN_UPDATES" --set "eval.every=0" $(for s in $TRAIN_SETS; do echo --set "$s"; done) "${resume[@]}" || fail "$name's training"
        network_of "$dir/latest.pt" "$OUT/$name.pt" || fail "$name's network"
    fi
    say "== $name: the deck against the field, the base network and the tuned one piloting it"
    (cd python && python -m rift.pilot_check --deck "$(from_python "$deck")" --base "$(from_python "$PILOT")" --tuned "$(from_python "$OUT/$name.pt")" \
        --field "$(cat "../$FIELD_FILE")" --units "$UNITS" --device cuda --slots "$SLOTS" --threads "$THREADS" --out "../$OUT/$name.json") || fail "$name's measurement"
    push "$name measured"
done
push "finished"
say "== finished"
stop_machine
