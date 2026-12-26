---
name: no-em-dashes
description: "User wants no em dashes or arrow symbols anywhere in UI text (or output); use words like \"Resolves on:\" instead"
metadata:
  node_type: memory
  type: feedback
  originSessionId: b9cdf6b9-2e92-4bbc-97d2-4ce72dadbfbb
  modified: 2026-09-27T17:44:23.156Z
---

Never use em dashes (—) or arrows (→) in user-facing text; rephrase with colons, commas, periods, or words ("Resolves on: X", "Cast on X").

**Why:** User said "dont like the arrow, make it resolves on: and no em dashes anywhere please" (2026-09-27) about the Riftbound Gauntlet viewer.

**How to apply:** Applies to viewer UI strings, log text, toasts, and new UI work. Engine event text is sanitised in `eventLinesOf` (sim/viewer/frames.ts); keep it that way. See [[riftbound-ui-style]].
