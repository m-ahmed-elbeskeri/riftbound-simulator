---
name: worktree-junction-hazard
description: "git worktree remove --force deletes through a node_modules junction; check for links before removing a worktree, and agents must npm ci instead of junctioning"
metadata:
  node_type: memory
  type: feedback
  originSessionId: bc9c20fe-f737-4e26-995b-127d08427aa8
  modified: 2026-10-31T03:00:58.441Z
---

On 2026-10-31 my `git worktree remove --force` cleanup emptied the main checkout's `node_modules` and `engine/node_modules`, because agent worktrees had junctioned them in (I had told those agents to). Restored with `npm ci --legacy-peer-deps` in both.

**Why:** the force removal follows the junction on Windows and deletes the target's contents.

**How to apply:** never tell an agent to junction or symlink into a worktree; have it run `npm ci --legacy-peer-deps` there. Before removing any worktree, check `(Get-Item path).LinkType` on its `node_modules` and `engine/node_modules`, and remove a junction with `cmd /c rmdir` first. Rule is in `port/PORT-LOG.md`, "Building on this PC".
