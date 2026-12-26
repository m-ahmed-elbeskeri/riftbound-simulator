---
name: tier-tuning-upgrade-only
description: "Tiers should each beat the previous one 95%+; close gaps by upgrading the stronger tier, never nerfing"
metadata:
  node_type: memory
  type: feedback
  originSessionId: b9cdf6b9-2e92-4bbc-97d2-4ce72dadbfbb
  modified: 2026-09-27T20:39:27.992Z
---

For the Riftbound Gauntlet difficulty tiers (Novice, Adept, Veteran, Master, Grandmaster, Impossible), the target is each tier winning 95%+ against the tier below. Fix a too-small gap by making the upper tier stronger (more search, better models, cheats), never by weakening the lower tier.

**Why:** User said "dont want to nerf something want to upgrade next thing" and "aim for 95% + winrate over last thing realistically thats where it should be at" (2026-09-27). The user also beats even Impossible nearly every game, so the top tiers need real strength gains.

**How to apply:** Measure with a ladder of neighbouring pairs (sim/cli/ladder.ts --neighbours 1). If draw luck caps a matchup below 95%, show the data rather than argue.
