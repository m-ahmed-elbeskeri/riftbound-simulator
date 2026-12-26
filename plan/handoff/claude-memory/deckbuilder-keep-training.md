---
name: deckbuilder-keep-training
description: "user wants a strong learning deckbuilder; never propose dropping its training, propose better training instead"
metadata:
  node_type: memory
  type: feedback
  originSessionId: bc9c20fe-f737-4e26-995b-127d08427aa8
  modified: 2026-11-16T22:20:32.654Z
---

The user wants a good deckbuilder and pushed back (2026-11-16) when I suggested stopping the learning builder's
training because its in-PPO signal showed no gain. Proposed instead: train it on the deck finder's measured decks
and make it the finder's proposer (search finds, network learns, network proposes), so each finder run improves it.

**Why:** a strong builder is a goal of the v2 plan (phase C, C7c/C10c); a stalled signal means fix the signal, not
abandon the builder.

**How to apply:** when a learning component stalls, propose a better training signal or setup rather than cutting
it. See [[v2-plan-rust-first]] and [[continue-without-asking]].
