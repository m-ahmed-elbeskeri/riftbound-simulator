# Deck search: relentless-storm

Pilot `../runs/ppo/run4/latest.pt`. The field: 25 decks with weight (of 25), the largest Riven, The Exile at 4%; each unit one opponent and one seed, played with the seats swapped. Screen rounds 32,64,128,256 units, the best 2 confirmed on 1000 fresh units, taken above 2.0 standard errors. Never proposed: baited-hook, brynhir-thundersong, dazzling-aurora, emperors-dais, nocturne-horrifying, rhasa-the-sunderer, riven-broken-blade, star-spring, stellacorn-herder, zhonyas-hourglass.

| Step | Candidates | Best screened | Confirmed | Taken |
|---:|---:|---|---|---|
| 0 | 24 | +0.016 (0.042) on 64 | +0.015 (0.012) | nothing |
| 1 | 24 | +0.016 (0.017) on 128 | +0.011 (0.010) | nothing |
| 2 | 24 | +0.027 (0.017) on 256 | +0.057 (0.009) | battlefield forgotten-monument for trifarian-war-camp |
| 3 | 24 | +0.033 (0.023) on 256 | -0.021 (0.011), -0.028 (0.013) | nothing |
| 4 | 24 | +0.039 (0.046) on 64 | +0.002 (0.010), -0.021 (0.013) | nothing |
| 5 | 24 | +0.031 (0.048) on 64 | -0.005 (0.010) | nothing |
| 6 | 24 | +0.039 (0.030) on 64 | +0.017 (0.012), -0.009 (0.011) | nothing |

## The deck now, against the start

- battlefields: ['dragon-roost', 'forgotten-monument', 'sigil-of-the-storm'] to ['dragon-roost', 'sigil-of-the-storm', 'trifarian-war-camp']

**Final check** on 2000 fresh units: the deck now 67.5% against the field, the start 64.4%, a paired difference of +3.1 points (0.6 standard error).

```json
{
  "battlefields": [
    "dragon-roost",
    "sigil-of-the-storm",
    "trifarian-war-camp"
  ],
  "champion": "volibear-furious",
  "legend": "relentless-storm",
  "main": {
    "bilgewater-tracker": 3,
    "blazing-scorcher": 3,
    "challenge": 2,
    "direwing": 2,
    "dune-drake": 3,
    "elder-dragon": 3,
    "falling-star": 1,
    "gentle-gemdragon": 3,
    "herald-of-scales": 2,
    "kadregrin-the-infernal": 3,
    "kinkou-initiate": 3,
    "minotaur-reckoner": 1,
    "portable-portal": 1,
    "rengar-trophy-hunter": 3,
    "seraphic-wyvern": 3,
    "sky-splitter": 3,
    "volibear-furious": 1
  },
  "name": "Voli Dragons (riftdecks.com, dan in progress)",
  "runes": {
    "body": 6,
    "fury": 6
  },
  "sideboard": {
    "avalanche": 1,
    "challenge": 1,
    "falling-star": 1,
    "minotaur-reckoner": 1,
    "punch-first": 1,
    "repulse": 2,
    "sabotage": 2,
    "thermo-beam": 1
  }
}
```
