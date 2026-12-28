---
name: handoff-to-new-pc
description: "2026-12-26: user moving the project to another PC; handoff in plan/handoff, data in the GitHub release handoff-2026-12-26; post-ban pool, field and run 6 focus list done 2026-12-28"
metadata:
  node_type: memory
  type: project
  originSessionId: f13e59ee-c5d2-4bfe-8eda-8fee3a0d7992
  modified: 2026-12-26T16:44:16.572Z
---

User, 2026-12-26: "update github etc so i can run this on a different pc and pass everything there", "have
handoff notes etc and full details in it so can continue from all learnings".

Done 2026-12-26: `plan/handoff/HANDOFF.md` (setup, branches, state, next steps, lessons), a copy of this memory in
`plan/handoff/claude-memory/` with `install-memory.ps1`, `play.cmd` and `launch.json` (the old PC's `.claude`
launchers are untracked). The gitignored data the work needs (run 5's, run 4's and run 1's networks, the finder's
pilots and runs, the warm builder, `runs/human/games.jsonl`, metagame matrices, about 650 small run reports) is the
release `handoff-2026-12-26` (public with the repository) (`runs-data-2026-12-26.tar.gz`, 241 MB). Pushed: main (ce4ee42),
`viewer-play-ux`, and `viewer-net-search` (was the local branch worktree-agent-a6e97172fcdc6a678). viewer-play-ux was merged
into main the same day (0b61ab3) and the repository made public; viewer-net-search is not merged (three conflicts,
and it changes rb-py).

Then (ab52a60): `python/rift/configs/cloud-run6.yaml` ready (run 5's settings from run 5's network), HANDOFF
section 5 "Continuing training (run 6)" with the rented and home-PC commands; the user asked for it "so we can continue
training from there". viewer-net-search deferred: search scored 0.469 against run 3's network alone at sims=256, so it
waits until search beats run 5's network alone.

2026-12-26 to 28 (user: "yes i guess and add to github", then "continue"): the post-ban events are in the pool
(713ded9: Budapest, Manila, $9K Anniversary, Qingdao, 32 lists from Runes & Rift), `decks/postban-2026-12-26` is the
field from real lists (`rift.bans --since`) and the play page's list; run 5's focus list measured as working
(8286851, +8 to +19 above the control); the post-ban matrix with run 5 ranks Lillia last (19.7%) though she has four
top 8s, so run 6's focus list is `decks/focus-2026-12-28` (Lillia, Diana, Irelia, provisional); the first builder fit
is on the `builder-fit-1` branch. The old PC's laptop sleeps when left alone, which stretches long jobs. Next: run 6
on a rented GPU (ask first), optionally with the pilot check under run 5 first.

**Why:** the next sessions may run on the new PC with only the repository and that release.

**How to apply:** keep `plan/handoff/HANDOFF.md` current when the state it describes changes (branches merged,
next steps done). Related: [[v2-plan-rust-first]], [[vast-instances-not-mine]].
