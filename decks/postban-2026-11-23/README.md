# The field after the 2026-11-23 bans

`python -m rift.bans --bans 2026-11-23 --decks tournament --out ../decks/postban-2026-11-23`: 58 decks, one per Legend, 32 of them repaired by rule (`rift/bans.py`). Banned: baited-hook, brynhir-thundersong, dazzling-aurora, emperors-dais, nocturne-horrifying, rhasa-the-sunderer, riven-broken-blade, star-spring, stellacorn-herder, zhonyas-hourglass.

Each deck's weight (`weights.json`) is its Legend's share of the tournaments' field lists before the bans: a guess that players keep their Legend, with what the bans left it.

## Repairs

- Sivir, Battle Mistress (`fast-cup-radiance-2-top16-battle-mistress`): -3 dazzling-aurora; +1 anivia-primal; +2 star-crossed.
- Irelia, Blade Dancer (`401-games-vaughan-5k-7th-blade-dancer`): -3 stellacorn-herder; +1 decree-of-focus; +1 gust; +1 star-crossed.
- Lee Sin, Blind Monk (`community-blind-monk`): -3 zhonyas-hourglass; +1 disarming-rake; +2 sabotage; battlefield star-spring to abandoned-hall.
- Ekko, Boy Who Shattered Time (`ldxp-sacramento-nexus-night-5th-boy-who-shattered-time`): -2 brynhir-thundersong; +1 brittle-steel; +1 unchecked-power.
- Renekton, Butcher of the Sands (`melbourne-showdown-49th-butcher-of-the-sands`): -2 brynhir-thundersong (sideboard).
- Nasus, Curator of the Sands (`401-games-vaughan-5k-19th-curator-of-the-sands`): -1 zhonyas-hourglass; +1 not-so-fast.
- Annie, Dark Child (`community-dark-child`): -3 rhasa-the-sunderer; +1 decree-of-rage; +1 noxus-saboteur; +1 switcheroo.
- Kai'Sa, Daughter of the Void (`radiance-set-release-case-2nd-daughter-of-the-void`): -3 brynhir-thundersong; +1 decree-of-rage; +1 ferrous-forerunner; +1 singularity.
- LeBlanc, Deceiver (`radiance-set-release-case-6th-deceiver`): -3 baited-hook; +1 decree-of-unity; +1 salvage; +1 thousand-tailed-watcher; battlefield star-spring to abandoned-hall.
- Jayce, Defender of Tomorrow (`shenyang-radiance-practice-top4-defender-of-tomorrow`): -3 dazzling-aurora; +1 disposal-order; +1 rocket-barrage; +1 sprite-burst.
- Vex, Gloomist (`401-games-vaughan-5k-6th-gloomist`): -3 zhonyas-hourglass; +1 ravenbloom-prefect; +1 star-crossed; +1 tomb-raider-barbara.
- Draven, Glorious Executioner (`chen-dian-bo3-1020-top8-glorious-executioner`): -1 brynhir-thundersong; -1 brynhir-thundersong (sideboard); +1 ravenbloom-prefect.
- Jax, Grandmaster at Arms (`ldxp-sacramento-nexus-night-49th-grandmaster-at-arms`): -2 stellacorn-herder; +2 not-so-fast; battlefield star-spring to abandoned-hall.
- Darius, Hand of Noxus (`scg-con-hartford-10k-61st-hand-of-noxus`): -3 baited-hook; +1 bilgewater-tracker; +1 cleave; +1 salvage.
- Kennen, Heart of the Tempest (`regional-europe-stuttgart-1st-heart-of-the-tempest`): -3 nocturne-horrifying; -3 rhasa-the-sunderer; +1 an-offer-you-cant-refuse; +1 decree-of-unity; +1 fizz-trickster; +1 ravenbloom-prefect; +1 ride-the-wind; +1 the-good-stuff.
- Mordekaiser, Iron Revenant (`ldxp-sacramento-win-a-case-top8-iron-revenant`): -1 brynhir-thundersong; -1 brynhir-thundersong (sideboard); +1 ferrous-forerunner.
- Poppy, Keeper of the Hammer (`ldxp-sacramento-showdown-284th-keeper-of-the-hammer`): -3 dazzling-aurora; +1 repulse; +1 sabotage; +1 salvage.
- Orianna, Lady of Clockwork (`ka-zhi-yu-bo3-3rd-lady-of-clockwork`): -3 stellacorn-herder; -3 zhonyas-hourglass; +1 bellows-breath; +1 charm; +1 decree-of-focus; +1 decree-of-insight; +1 not-so-fast; +1 tomb-raider-barbara.
- Zed, Master of Shadows (`ldxp-sacramento-nexus-night-27th-master-of-shadows`): -1 brynhir-thundersong; -3 rhasa-the-sunderer; +1 gust; +2 kaisa; +1 rebuke.
- Vi, Piltover Enforcer (`ldxp-sacramento-nexus-night-13th-piltover-enforcer`): battlefield star-spring to abandoned-hall.
- K'Sante, Pride of Nazumah (`mint-meow-ranked-6th-pride-of-nazumah`): -3 stellacorn-herder; -2 zhonyas-hourglass; +2 ruin-runner; +1 sabotage; +1 stoic-ferryman; +1 unyielding-spirit.
- Rengar, Pridestalker (`401-games-vaughan-5k-1st-pridestalker`): -2 brynhir-thundersong (sideboard); battlefield emperors-dais to abandoned-hall.
- Lucian, Purifier (`scg-con-hartford-10k-72nd-purifier`): -1 brynhir-thundersong (sideboard).
- Leona, Radiant Dawn (`popbees-release-top4-radiant-dawn`): -1 riven-broken-blade; +1 salvage.
- Akali, Rogue Assassin (`ldxp-sacramento-showdown-3rd-rogue-assassin`): -3 stellacorn-herder; -3 zhonyas-hourglass; +1 decree-of-rage; +1 ferrous-forerunner; +2 irelia-fervent; +1 not-so-fast; +1 tomb-raider-barbara.
- Teemo, Swift Scout (`fast-cup-radiance-2-top8-swift-scout`): -3 nocturne-horrifying; +2 acceptable-losses; +1 ravenbloom-prefect.
- Riven, The Exile (`ldxp-sacramento-showdown-1st-the-exile`): champion riven-broken-blade to riven-deserter; -3 stellacorn-herder; -3 zhonyas-hourglass; +1 an-offer-you-cant-refuse; +1 baron-nashor; +1 decree-of-focus; +1 not-so-fast; +1 rebuke; +1 star-crossed; battlefield emperors-dais to hunters-circle; battlefield star-spring to valley-of-idols.
- Yasuo, Unforgiven (`community-unforgiven`): -3 stellacorn-herder; +2 back-off; +1 vex-apathetic.
- Jhin, Virtuoso (`ldxp-sacramento-showdown-27th-virtuoso`): -2 brynhir-thundersong (sideboard).
- Kha'Zix, Voidreaver (`orlando-showdown-3rd-voidreaver`): battlefield star-spring to abandoned-hall.
- Master Yi, Wuju Bladesman (`ldxp-sacramento-win-a-case-3rd-wuju-bladesman`): -1 zhonyas-hourglass; +1 graves-blasting-through; battlefield emperors-dais to grove-of-the-god-willow; battlefield star-spring to abandoned-hall.
- Master Yi, Wuju Master (`huage-tcg-release-2nd-wuju-master`): -3 zhonyas-hourglass; +1 akshan-mischievous; +1 alpha-strike; +1 disarming-rake.
