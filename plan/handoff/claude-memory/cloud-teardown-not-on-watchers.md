---
name: cloud-teardown-not-on-watchers
description: Session restarts kill local watchers; a rented machine waiting on one bills idle for hours
metadata:
  node_type: memory
  type: feedback
  originSessionId: bc9c20fe-f737-4e26-995b-127d08427aa8
  modified: 2026-11-14T22:44:46.786Z
---

On 2026-11-10 the meta analysis on the rented 5090 finished at 01:58 UTC, but the session restarted and the local
watcher that would have copied results home and destroyed the instance died with it. The machine sat idle until
09:38, about 7.5 hours and $4.70 wasted.

**Why:** background watchers and agents in this app do not survive session restarts, which happen often here.

**How to apply:** after any session restart, first check every rented machine's state (vast.ai Instances page or
ssh), before anything else. For a job whose end should free the machine, prefer finishing steps that run on the
machine itself (push results to GitHub, then stop), and tell the user the expected end time so an idle machine is
noticed. On vast.ai the job's settings get
`STOP_COMMAND='. /etc/environment; vastai stop instance "$CONTAINER_ID" --api-key "$CONTAINER_API_KEY"'` (the
instance's own key; first used for run 3 on 2026-11-10, documented in port/CLOUD.md). Stopping keeps the disk
billed, so still destroy it once results are home. Run 4 (2026-11-12) instead runs `runs/cloud-job/run4-job.sh` in
tmux: the pipeline, then deck searches, then a `trap` that stops the instance on exit; `touch runs/cloud-job/no-stop`
before killing that tmux session by hand, or it stops the machine. On 2026-11-13 run 4's instance stopped at
about 11:00 UTC (credit ran out, most likely) and nobody noticed for 10 hours; check `date -u` against the
expected end before assuming a job is still running. After its restart the job is `runs/cloud-job/run4b-job.sh`
(onstart.sh starts it on boot), same `no-stop` rule.

A stopped vast.ai machine gives its GPU back: on 2026-11-14 run 4's machine could not start again ("Scheduling",
GPU rented by someone else) and was destroyed. The template's boot command runs pipeline.sh, whose last step stops
the machine, so a finished pipeline stops a machine within a minute of every boot. Test a new rental's download
speed (GitHub, static.rust-lang.org) before setting up: a Taiwan host had 40 KB/s and was destroyed. Uploads from
this PC can crawl too; let the machine clone and `git show origin/cloud-results-N:network.pt` with its deploy key.

The deck finder's first run (2026-11-14 22:43 to 2026-11-15 08:26 UTC, Oregon 60703879) pushed to
`finder-results` and stopped itself as designed; destroyed afterwards and its deploy key removed. Its settings
pattern (`runs/cloud-job/finder-settings.sh`, and a `settings.sh` that turns the boot-time pipeline.sh into a no-op
that resumes the finder) is the one to reuse. The extension's Chrome often loses the vast.ai sign-in; ask the user to
sign in inside the Claude tab group's own tab.
Related: [[vast-instances-not-mine]], [[continue-without-asking]].
