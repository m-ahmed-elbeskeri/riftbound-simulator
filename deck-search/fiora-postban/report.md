# Deck search: grand-duelist

Pilot `../runs/ppo/run4/latest.pt`. The field: 25 decks with weight (of 25), the largest Riven, The Exile at 4%; each unit one opponent and one seed, played with the seats swapped. Screen rounds 32,64,128,256 units, the best 2 confirmed on 1000 fresh units, taken above 2.0 standard errors. Never proposed: baited-hook, brynhir-thundersong, dazzling-aurora, emperors-dais, nocturne-horrifying, rhasa-the-sunderer, riven-broken-blade, star-spring, stellacorn-herder, zhonyas-hourglass.

| Step | Candidates | Best screened | Confirmed | Taken |
|---:|---:|---|---|---|
| 0 | 24 | +0.027 (0.013) on 256 | +0.004 (0.008), +0.013 (0.011) | nothing |
| 1 | 24 | +0.012 (0.018) on 256 | +0.011 (0.011), +0.009 (0.009) | nothing |
| 2 | 24 | +0.002 (0.018) on 256 | +0.003 (0.011), +0.010 (0.010) | nothing |
| 3 | 24 | +0.008 (0.019) on 256 | +0.001 (0.011) | nothing |

## The deck now, against the start

No change taken yet.

```json
{
  "battlefields": [
    "black-market",
    "risen-altar",
    "sunken-temple"
  ],
  "champion": "fiora-victorious",
  "legend": "grand-duelist",
  "main": {
    "akshan-mischievous": 3,
    "dorans-blade": 2,
    "elder-dragon": 3,
    "fiora-victorious": 1,
    "kayle-justified": 3,
    "kinkou-initiate": 2,
    "mordekaiser-dominating": 2,
    "pit-rookie": 3,
    "punch-first": 3,
    "rampage": 3,
    "rengar-trophy-hunter": 3,
    "rift-herald": 3,
    "riposte": 3,
    "sacrifice": 3,
    "shepherds-heirloom": 3
  },
  "name": "Fiora - BigBoys (riftdecks.com, oORolleOo)",
  "runes": {
    "body": 7,
    "order": 5
  },
  "sideboard": {
    "challenge": 1,
    "decree-of-strength": 2,
    "flurry-of-blades": 2,
    "repulse": 1,
    "sabotage": 2,
    "salvage": 2
  }
}
```
