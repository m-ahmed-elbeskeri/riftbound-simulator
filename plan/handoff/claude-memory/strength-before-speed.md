---
name: strength-before-speed
description: "For the bot, the user wants maximum playing strength first, even if slower; speed gets figured out later"
metadata:
  node_type: memory
  type: feedback
  originSessionId: bc9c20fe-f737-4e26-995b-127d08427aa8
  modified: 2026-10-31T17:22:44.302Z
---

User, 2026-10-31, on giving the new network the position each move leads to: "isnt that better we want to go to that level and make it unbeatable even if slower and figure out speed later?"

User, right after: "but i mean = the best player in the world". That is the real target: stronger than the best human players, not just better than our own benchmarks.

**Why:** the goal is the strongest possible bot, and training time on a rented GPU is an acceptable price for it.

**How to apply:** on the v2 plan ([[v2-plan-rust-first]]), when a design choice trades speed for playing strength, take strength and report the measured slowdown. Do not treat the plan's speed targets as blockers. Still measure that a change really adds strength, and never promise "unbeatable": state what it beat, on which decks, with intervals.
