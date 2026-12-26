---
name: playbook-learning-loop
description: "User wants the AI match players to learn from mistakes over time; a playbook they read and add to, merged after each round"
metadata:
  node_type: memory
  type: feedback
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-09T22:06:04.635Z
---

AI players in LLM-vs-LLM matches must get better over time: they read a playbook before playing and write lessons after, and the lessons are merged in after each round.

**Why:** user, 2026-10-09: "can you add to agents.md or whatever the agents use to help over time stop making mistakes... avoiding issues in the future and learning from mistakes and becoming a better player over time". Most losses in the [[meta-gauntlet-goal]] matches were the same avoidable errors (tapping out, going second by choice, lone small units).

**How to apply:** players follow `sim/playtest/MATCH-BRIEF.md`, read `sim/playtest/PLAYBOOK.md` and `sim/playtest/playbook/<legend id>.md`, and write `sim/playtest/playbook/inbox/<slot>.md` at the end (never the shared files: matches run in parallel). After every round, merge the inbox into the shared files, correct advice shown wrong, keep files short, delete merged inbox files. The steps are also in the project CLAUDE.md. Engine or client bugs get fixed, not written into the playbook.
