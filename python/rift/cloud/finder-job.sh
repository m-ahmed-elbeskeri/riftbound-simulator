#!/usr/bin/env bash
# The deck finder's job on a rented machine (plan C11, python/rift/deck_finder.py): epochs of finding decks with
# the bot piloting, each but the last followed by a turn of training the bot with the decks found, each followed by a
# fit of the deck builder on every deck the run has measured (rift.builder_fit; the next epoch's builder proposes
# half of each meta island's new decks), then the check under several pilots, the results pushed to GitHub and the
# machine stopped. Every step goes on from where it
# stopped, so the provider's on-start script can run this again after a reboot. After pipeline.sh's setup
# (runs/cloud-env.sh), from the repository root:
#   tmux new -d -s finder 'bash python/rift/cloud/finder-job.sh'
# Settings, in runs/cloud-job/finder-settings.sh (a shell file this sources):
#   FINDER=runs/finder/main         the finder's run folder
#   PILOT=runs/home/network.pt      the first epoch's pilot: a network, copied to the machine before the job starts
#   EPOCHS=2                        epochs, a training turn between each two
#   GENERATIONS=8                   generations an epoch
#   FINDER_ARGS="..."               the first build's settings (rift.deck_finder build --help), paths from python/:
#                                   --field "$(cat ../decks/postban-2026-12-26/decks.txt)" --weights uniform --exclude 2026-11-23
#   BUILDER=""                      a deck builder (rift.builder, e.g. runs/builder/warm/builder.pt, copied to the
#                                   machine): the first epoch's proposer, and every fit's start. Empty: no builder
#   FIT_RUNS=""                     earlier finder results the fits learn from too, from python/, comma-separated
#   FIT_ARGS=""                     more of rift.builder_fit's options
#   TRAIN_CONFIG=python/rift/configs/cloud-run4.yaml   a training turn's settings, from init_from the epoch's pilot
#   TRAIN_UPDATES=60                a training turn's updates; 0: no training turns, every epoch the same pilot
#   TRAIN_SHARE=0.25                the share of its games that deal a found deck (env.deck_sampling.builder)
#   TRAIN_SETS=""                   more of rift.train's --set key=value, space-separated
#   CHECK_PILOTS=""                 networks the check plays besides the last pilot, comma-separated, from python/
#   CHECK_UNITS=200                 the check's units a deck and pilot (best of three, both seats)
#   CHECK_HELDOUT=""                a file (from the repository root) listing decks the search never plays, as
#                                   --field's, paths from python/: the check plays the found decks against them too
#   SLOTS=512 THREADS=$(nproc)      games at once, and the engine's threads
#   PUSH_REMOTE= PUSH_BRANCH=finder-results PUSH_EMAIL=   as pipeline.sh, with its deploy key
#   STOP_COMMAND=''                 run once everything is done and pushed, or the job has failed
# Touch runs/cloud-job/no-stop before stopping the job by hand, or it stops the machine.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 2
JOB=runs/cloud-job
mkdir -p "$JOB"
exec > >(tee -a "$JOB/finder-log.txt") 2>&1
exec 9>"$JOB/finder-lock"
flock -n 9 || { echo "another copy of the finder job is running"; exit 0; }

FINDER=runs/finder/main PILOT=runs/home/network.pt EPOCHS=2 GENERATIONS=8 FINDER_ARGS=""
BUILDER="" FIT_RUNS="" FIT_ARGS=""
TRAIN_CONFIG=python/rift/configs/cloud-run4.yaml TRAIN_UPDATES=60 TRAIN_SHARE=0.25 TRAIN_SETS=""
CHECK_PILOTS="" CHECK_UNITS=200 CHECK_HELDOUT="" SLOTS=512 THREADS=$(nproc)
PUSH_REMOTE="" PUSH_BRANCH=finder-results PUSH_EMAIL=cloud-job@localhost STOP_COMMAND=""
[ -f "$JOB/finder-settings.sh" ] && . "$JOB/finder-settings.sh"
. runs/cloud-env.sh
export GIT_SSH_COMMAND="ssh -i $PWD/$JOB/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"

say() { echo "$(date -u '+%F %T') finder: $*"; }
stop_machine() {
    [ -n "$STOP_COMMAND" ] && [ ! -f "$JOB/no-stop" ] || return 0
    say "stopping the machine: $STOP_COMMAND"
    eval "$STOP_COMMAND"
}
push() {
    [ -n "$PUSH_REMOTE" ] && [ -f "$JOB/deploy_key" ] || return 0
    local out=runs/finder-results
    rm -rf "$out" && mkdir -p "$out"
    (cd "$FINDER" && find . -maxdepth 1 -type f \( -name '*.json' -o -name '*.jsonl' -o -name '*.md' \) -exec cp {} "$OLDPWD/$out/" \;)
    for e in "$FINDER"/epoch-*; do
        [ -d "$e" ] || continue
        mkdir -p "$out/$(basename "$e")"
        cp -r "$e"/train-decks "$e"/train-decks.txt "$e"/check.json "$e"/scores.jsonl "$out/$(basename "$e")/" 2>/dev/null
    done
    for t in runs/ppo/finder-*; do
        [ -d "$t" ] && mkdir -p "$out/train/$(basename "$t")" && cp "$t/log.jsonl" "$out/train/$(basename "$t")/" 2>/dev/null
    done
    # The networks each training turn made (the network alone, about 44 MB): the first run pushed none, and the
    # trained network went with the machine (2026-11-15).
    cp "$FINDER"/pilot-*.pt "$out/" 2>/dev/null
    # The deck builders the fits made (about 6 MB each) and their numbers.
    cp "$FINDER"/builder-*.pt "$FINDER"/builder-*-fit.json "$out/" 2>/dev/null
    tail -n 400 "$JOB/finder-log.txt" > "$out/job-log.txt"
    echo "$1" > "$out/status.txt"
    (
        cd "$out" && git init -q && git checkout -q -b "$PUSH_BRANCH" && git add -A &&
        git -c user.name="riftbound cloud job" -c user.email="$PUSH_EMAIL" commit -q -m "Deck finder: $1" &&
        git push -q -f "$PUSH_REMOTE" "$PUSH_BRANCH"
    ) && say "pushed: $1" || say "push failed (is the deploy key added?)"
}
fail() { say "STOPPED: $*"; push "stopped: $*"; stop_machine; exit 1; }
finder() { (cd python && python -m rift.deck_finder "$@" --run "../$FINDER" --device cuda --slots "$SLOTS" --threads "$THREADS"); }
# A path from the repository root as python/ sees it.
from_python() { case "$1" in /*) echo "$1" ;; *) echo "../$1" ;; esac; }
# The first build, its settings read in python/ (FINDER_ARGS may hold $(cat ...) of a file there).
first_build() {
    local with_builder=""
    [ -n "$BUILDER" ] && with_builder="--builder $(from_python "$BUILDER")"
    (cd python && eval "python -m rift.deck_finder build --run ../$FINDER --device cuda --slots $SLOTS --threads $THREADS --pilot $(from_python "$pilot") --generations $GENERATIONS $with_builder $FINDER_ARGS")
}
# The deck builder fitted on every deck the run has measured so far (and FIT_RUNS'), from BUILDER, to builder-<k>.pt.
fit_builder() {
    # shellcheck disable=SC2086
    (cd python && python -m rift.builder_fit --runs "../$FINDER${FIT_RUNS:+,$FIT_RUNS}" --init "$(from_python "$BUILDER")"         --out "../$FINDER/builder-$1.pt" --device cuda $FIT_ARGS)
}
# A checkpoint's network alone, as a pilot and the next turn's init_from (what pipeline.sh's push keeps).
network_of() {
    python - "$1" "$2" <<'EOF'
import sys, torch
state = torch.load(sys.argv[1], map_location="cpu", weights_only=False)
torch.save({k: state[k] for k in ("identity", "config", "net", "update")}, sys.argv[2])
EOF
}

mkdir -p "$FINDER"
pilot=$PILOT
[ -f "$FINDER/pilot.txt" ] && pilot=$(cat "$FINDER/pilot.txt")
say "== starts: $EPOCHS epochs of $GENERATIONS generations, pilot $pilot"
for (( k = 0; k < EPOCHS; k++ )); do
    if [ ! -f "$FINDER/epoch-$k.closed" ]; then
        if [ "$k" = 0 ]; then
            first_build || fail "epoch $k's build"
        else
            finder build --generations "$GENERATIONS" || fail "epoch $k's build"
        fi
        finder decks || fail "epoch $k's close"
        touch "$FINDER/epoch-$k.closed"
        push "epoch $k found"
    fi
    if [ -n "$BUILDER" ] && [ ! -f "$FINDER/builder-$k.pt" ]; then
        say "== the deck builder's fit $k: every deck measured so far, from $BUILDER"
        fit_builder "$k" || fail "the deck builder's fit $k"
        push "epoch $k builder"
    fi
    [ "$k" = $(( EPOCHS - 1 )) ] && break
    dir=runs/ppo/finder-$k
    if [ "$TRAIN_UPDATES" -gt 0 ] && [ ! -f "$FINDER/epoch-$k.trained" ]; then
        say "== training turn $k: $TRAIN_UPDATES updates from $pilot, $TRAIN_SHARE of games with a found deck"
        resume=()
        [ -f "$dir/latest.pt" ] && resume=(--resume)
        # shellcheck disable=SC2086
        python -m rift.train --config "$TRAIN_CONFIG" --run "finder-$k" --set "init_from=$pilot" \
            --set "env.deck_sampling.builder=$TRAIN_SHARE" --set "builder.found=$FINDER/epoch-$k/train-decks.txt" \
            --set "run.updates=$TRAIN_UPDATES" $(for s in $TRAIN_SETS; do echo --set "$s"; done) "${resume[@]}" || fail "training turn $k"
        network_of "$dir/latest.pt" "$FINDER/pilot-$(( k + 1 )).pt" || fail "training turn $k's network"
        touch "$FINDER/epoch-$k.trained"
    fi
    if [ ! -f "$FINDER/epoch-$(( k + 1 )).started" ]; then
        [ "$TRAIN_UPDATES" -gt 0 ] && pilot="$FINDER/pilot-$(( k + 1 )).pt"
        next_builder=()
        [ -n "$BUILDER" ] && next_builder=(--builder "$(from_python "$FINDER/builder-$k.pt")")
        finder next --pilot "$(from_python "$pilot")" "${next_builder[@]}" || fail "epoch $(( k + 1 ))'s start"
        echo "$pilot" > "$FINDER/pilot.txt"
        touch "$FINDER/epoch-$(( k + 1 )).started"
    fi
done

if [ ! -f "$FINDER/check.done" ]; then
    pilots="$(from_python "$pilot")${CHECK_PILOTS:+,$CHECK_PILOTS}"
    say "== the check: $pilots"
    held=()
    [ -n "$CHECK_HELDOUT" ] && held=(--heldout "$(cat "$CHECK_HELDOUT")")
    # The newest deck builder's own decks too, fitted on every epoch.
    [ -n "$BUILDER" ] && held+=(--builder "$(from_python "$FINDER/builder-$(( EPOCHS - 1 )).pt")")
    finder check --pilots "$pilots" --units "$CHECK_UNITS" "${held[@]}" || fail "the check"
    touch "$FINDER/check.done"
fi
(cd python && python -m rift.deck_finder report --run "../$FINDER")
push "finished"
say "== finished"
stop_machine
