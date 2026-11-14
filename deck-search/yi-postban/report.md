# Deck search: wuju-bladesman

Pilot `../runs/ppo/run4/latest.pt`. The field: 25 decks with weight (of 25), the largest Riven, The Exile at 4%; each unit one opponent and one seed, played with the seats swapped. Screen rounds 32,64,128,256 units, the best 2 confirmed on 1000 fresh units, taken above 2.0 standard errors. Never proposed: baited-hook, brynhir-thundersong, dazzling-aurora, emperors-dais, nocturne-horrifying, rhasa-the-sunderer, riven-broken-blade, star-spring, stellacorn-herder, zhonyas-hourglass.

| Step | Candidates | Best screened | Confirmed | Taken |
|---:|---:|---|---|---|
| 0 | 24 | +0.117 (0.047) on 64 | -0.004 (0.014), +0.004 (0.012) | nothing |
| 1 | 24 | +0.102 (0.046) on 64 | +0.010 (0.014), -0.043 (0.014) | nothing |
| 2 | 24 | +0.094 (0.057) on 32 | +0.017 (0.013), +0.004 (0.013) | nothing |
| 3 | 24 | +0.094 (0.052) on 32 | +0.011 (0.014), -0.026 (0.013) | nothing |

## The deck now, against the start

No change taken yet.

```json
{
  "battlefields": [
    "abandoned-hall",
    "grove-of-the-god-willow",
    "seat-of-power"
  ],
  "champion": "master-yi-tempered",
  "legend": "wuju-bladesman",
  "main": {
    "charm": 3,
    "defy": 3,
    "discipline": 3,
    "en-garde": 2,
    "first-mate": 3,
    "graves-blasting-through": 1,
    "legion-marauder": 1,
    "lonely-poro": 2,
    "master-yi-tempered": 1,
    "onslaught": 1,
    "pit-rookie": 3,
    "punch-first": 3,
    "rampage": 3,
    "rengar-trophy-hunter": 3,
    "ruin-runner": 2,
    "sabotage": 3,
    "scuttle-crab": 3
  },
  "name": "LDXP Sacramento, Radiance Win-A-Case 3rd (riftdecks.com, Jim Wei) (repaired for the 2026-11-23 bans)",
  "runes": {
    "body": 7,
    "calm": 5
  },
  "sideboard": {
    "alpha-strike": 1,
    "decree-of-focus": 2,
    "decree-of-strength": 1,
    "disarming-rake": 2,
    "graves-blasting-through": 1,
    "repulse": 1,
    "ruin-runner": 1
  }
}
```
