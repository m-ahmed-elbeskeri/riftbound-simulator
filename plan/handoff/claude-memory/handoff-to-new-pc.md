---
name: handoff-to-new-pc
description: "2026-12-26: user moving the project to another PC; handoff in plan/handoff, data in the GitHub release handoff-2026-12-26"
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
private release `handoff-2026-12-26` (`runs-data-2026-12-26.tar.gz`, 241 MB). Pushed: main (ce4ee42),
`viewer-play-ux`, and `viewer-net-search` (was the local branch worktree-agent-a6e97172fcdc6a678). viewer-play-ux was merged
into main the same day (0b61ab3) and the repository made public; viewer-net-search is not merged (three conflicts,
and it changes rb-py).

**Why:** the next sessions may run on the new PC with only the repository and that release.

**How to apply:** keep `plan/handoff/HANDOFF.md` current when the state it describes changes (branches merged,
next steps done). Related: [[v2-plan-rust-first]], [[vast-instances-not-mine]].
