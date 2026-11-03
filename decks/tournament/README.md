# Tournament lists: the training pool

`decks/tournament` is the training pool (plan B1). `rb-deck-pool` writes these lists into
`decks/pool/manifest.json`: `train`, and about one in eight as `heldout`. Every list here
was read from a public page; nothing was completed or corrected by hand. All of it is
self-reported by players and organizers, third-party and unofficial.

Read on 2026-10-31.

## What counts

- **Radiance format:** the event ran on or after 2026-10-16 (Pre-Rift; Radiance entered
  Standard on 2026-10-23), and the source tags it Radiance or says so. Earlier events under the
  tag are previews and do not count (League Cup #4, Haven Online Challenger #5, Aserty's Creator
  Invitational, Fast Cup Radiance #1), nor do Vendetta events (Murcia, Chengdu). 78 of the 91
  lists hold a Radiance card; the other 13 are in by date alone.
- **The field:** `field: true` is top 8 of an event of 32 players or more, or the top three of 16
  to 31 (`inField` in `sim/decklists.ts`). Exact duplicates stay: the pool reflects the field.
- **Tiers,** in the file and the manifest, for every Legend:
  1. A Radiance-format tournament list, best placing first, at any event size. A list that is
     not in the field is here only so its Legend is in the pool (`field: false`), and most of
     these are poor results.
  2. A Radiance-era community list (`community/`), the most viewed with Radiance cards on the
     first page of Piltover Archive's browser for the Legend.
  3. The newest older tournament list still legal today (`pre-radiance/`). None is used.
- A list that cannot be read in full is skipped. A missing sideboard is fine and stays missing.

`legendLists` in the manifest is how many `train` lists play that Legend: Riven has many and
most Legends one, so a sampler wanting Legends evenly can weight a list by its inverse. The
trainer does, for half of each seat's draws: `env.deck_sampling` (`port/OBS.md`, "Sampling").

## Adding a tournament

1. Add the event to a file in `sources/`:

   ```text
   event: Riftbound Showdown Melbourne 2026
   slug: melbourne-showdown
   date: 2026-10-23
   players: 251
   source: https://...        # the event's page
   tier: 1                    # optional, 1 is the default

   list: 1st 10-1-1 | Soul    # placing | player
   name: Riven Top 4          # optional: the list's own published name
   url: https://...           # optional: this list's page
   L: 1 Diana, Scorn of the Moon
   C: 1 Diana, Lunari         # with a count: its own section. Without: an entry of M
   R: 6 Chaos Rune; 6 Mind Rune
   B: 1 Abandoned Hall; 1 Ravenbloom Conservatory; 1 Targon's Peak
   M: 3 Ravenbloom Student; 3 Tideturner; ...   # in the page's order: it decides shuffles
   S: 3 Decree of Insight; ...                  # optional
   X: 1 Vex, Gloomist; ...                      # optional: Neeko's chosen legends
   ```

   Entries are card names or codes (`RAD-149`). A name a page spells differently goes in
   `NAME_ALIASES`, `sim/decklists.ts`.
2. `npx tsx sim/cli/import-decklists.ts decks/tournament/sources/*.txt` writes the files and
   prints what it skipped and what is illegal.
3. `cargo run -p rb-sim --bin rb-deck-pool --profile <yours> -- <repository root>` writes the
   manifest. An illegal list goes under `illegal` with its errors and the loader refuses it.
4. `npx tsx sim/cli/soak-decks.ts --games 1` plays every list.

The held-out lists follow from a seed and the ids in `rb-deck-pool`, so adding lists can move
them. A network's "never trained on" holds only against the manifest it trained with.

## Events

| Event | Date | Players | Field lists | Coverage lists |
|---|---|---|---|---|
| Riftbound Showdown 25k, LDXP Sacramento | 2026-10-24 | 755 | 8 | 3 |
| Riftbound Showdown Melbourne 2026 | 2026-10-23 | 251 | 4 | 1 |
| 401 Games Vaughan, Riftbound Radiance 5k | 2026-10-25 | 126 | 8 | 1 |
| Riftbound $5k, CoolStuffCon Orlando 2026 | 2026-10-30 | 123 | 1 | 0 |
| Riftbound $10K, SCG CON Hartford | 2026-10-24 | 106 | 6 | 3 |
| Radiance Set Release Case Tournament, Runes & Rift | 2026-10-25 | 105 | 8 | 0 |
| NovaRiftbound's $2,000 Online Showdown 5 | 2026-10-18 | 74 | 5 | 0 |
| Nexus Night Constructed, LDXP Sacramento | 2026-10-24 | 64 | 6 | 4 |
| LDXP Sacramento, Radiance Win-A-Case | 2026-10-23 | 63 | 2 | 0 |
| Riftbound Online Series Season 5 Week 1 | 2026-10-25 | 52 | 2 | 2 |
| Vegas Singles Tuesday Nexus Night | 2026-10-27 | 41 | 1 | 0 |
| LDXP Sacramento, Riftbound Challenge | 2026-10-25 | 38 | 0 | 2 |
| Nexus Nights at Zulu's, Bo3 | 2026-10-27 | 37 | 1 | 0 |
| Riftbound $5K, SCG CON Hartford, Sunday | 2026-10-25 | 32 | 0 | 1 |
| Runes & Rift Open 25 | 2026-10-18 | 22 | 3 | 0 |
| Fast Cup Radiance #2, Circle TCG | 2026-10-20 | 21 | 0 | 2 |
| Riftbound BO3 Tournament, 卡之域卡牌 | 2026-10-24 | 16 | 1 | 0 |
| Riftbound BO3 Tournament, 沉淀桌游馆 | 2026-10-23 | 14 | 0 | 1 |
| Robo Hunters Weekly Tuesday Nexus Night | 2026-10-27 | 14 | 0 | 1 |
| Radiance First Match Set Release Tournament, Huage TCG | 2026-10-23 | 12 | 0 | 2 |
| Riftbound Release Tournament, BO1, POPBEES | 2026-10-25 | 12 | 0 | 1 |
| Riftbound Radiance Practice Tournament, 沈阳新蜂卡牌 | 2026-10-24 | 12 | 0 | 1 |
| Riftbound BO3 Tournament, 沉淀桌游馆 (10 players) | 2026-10-20 | 10 | 0 | 2 |
| Mint Meow Card Ranked Tournament, BO1 | 2026-10-28 | 10 | 0 | 2 |

Sources: [Runes & Rift's decklists](https://runesandrift.com/category/riftbound-decklists/) for
Sacramento's top 8, its Set Release tournament and Open 25; [riftdecks.com](https://riftdecks.com/riftbound-tournaments)
for the rest, each file's `source` naming its page; [Piltover Archive](https://piltoverarchive.com/decks)
for tier 2. The big events publish only some lists: Orlando has 1 of its top 8, Melbourne 4, and the
second Sacramento Win-A-Case and Hartford's Sunday top 8 were not read.

## Coverage, one row per Legend

Lists are `train` + held out. Field is how many are in the field. "Best list" is the one that
gave the Legend its tier.

| Legend | Lists | Field | Tier | Best list |
|---|---|---|---|---|
| Riven, The Exile | 16 + 2 | 18 | 1 | 1st of 755, LDXP Sacramento Showdown |
| Kennen, Heart of the Tempest | 4 + 2 | 6 | 1 | 1st of 22, Runes & Rift Open 25 |
| Akali, Rogue Assassin | 2 + 2 | 4 | 1 | 3rd of 755, LDXP Sacramento Showdown |
| Kai'Sa, Daughter of the Void | 3 + 1 | 4 | 1 | 2nd of 105, Radiance Set Release Case |
| Rengar, Pridestalker | 2 + 1 | 3 | 1 | 1st of 126, 401 Games Vaughan |
| Lillia, Bashful Bloom | 1 + 1 | 2 | 1 | 1st of 105, Radiance Set Release Case |
| Ornn, Fire Below the Mountain | 1 + 1 | 2 | 1 | 3rd of 105, Radiance Set Release Case |
| Viktor, Herald of the Arcane | 1 + 1 | 2 | 1 | 2nd of 755, LDXP Sacramento Showdown |
| Diana, Scorn of the Moon | 1 | 1 | 1 | 1st of 251, Melbourne Showdown |
| Rek'Sai, Void Burrower | 1 | 1 | 1 | 1st of 64, LDXP Sacramento Nexus Night |
| Evelynn, Agony's Embrace | 1 | 1 | 1 | 1st of 41, Vegas Singles Nexus Night |
| Fiora, Grand Duelist | 1 | 1 | 1 | 2nd of 52, Online Series S5 Week 1 |
| Master Yi, Wuju Bladesman | 1 | 1 | 1 | 3rd of 63, LDXP Sacramento Win-A-Case |
| Volibear, Relentless Storm | 1 | 1 | 1 | 3rd of 37, Zulu's Nexus Night |
| Orianna, Lady of Clockwork | 1 | 1 | 1 | 3rd of 16, BO3 at 卡之域卡牌 |
| Ekko, Boy Who Shattered Time | 1 | 1 | 1 | 5th of 64, LDXP Sacramento Nexus Night |
| Vex, Gloomist | 1 | 1 | 1 | 6th of 126, 401 Games Vaughan |
| LeBlanc, Deceiver | 1 | 1 | 1 | 6th of 105, Radiance Set Release Case |
| Irelia, Blade Dancer | 1 | 1 | 1 | 7th of 126, 401 Games Vaughan |
| Rumble, Mechanized Menace | 1 | 1 | 1 | 7th of 64, LDXP Sacramento Nexus Night |
| Azir, Emperor of the Sands | 1 | 1 | 1 | 8th of 126, 401 Games Vaughan |
| Mordekaiser, Iron Revenant | 1 | 1 | 1 | Top 8 of 63, LDXP Sacramento Win-A-Case |
| Pyke, Bloodharbor Ripper | 1 | 1 | 1 | Top 8 of 52, Online Series S5 Week 1 |
| Master Yi, Wuju Master | 1 | 0 | 1 | 2nd of 12, Huage TCG release |
| Ezreal, Prodigal Explorer | 1 | 0 | 1 | 2nd of 14, BO3 at 沉淀桌游馆 |
| Renata Glasc, Chem-Baroness | 1 | 0 | 1 | 2nd of 14, Robo Hunters Nexus Night |
| Ambessa, Matriarch of War | 1 | 0 | 1 | 3rd of 12, Huage TCG release |
| Jayce, Defender of Tomorrow | 1 | 0 | 1 | Top 4 of 12, Shenyang practice |
| Leona, Radiant Dawn | 1 | 0 | 1 | Top 4 of 12, POPBEES release |
| Seraphine, Starry-Eyed Songstress | 1 | 0 | 1 | Top 4 of 10, BO3 at 沉淀桌游馆 |
| Ivern, Green Father | 1 | 0 | 1 | 5th of 10, Mint Meow |
| K'Sante, Pride of Nazumah | 1 | 0 | 1 | 6th of 10, Mint Meow |
| Draven, Glorious Executioner | 1 | 0 | 1 | Top 8 of 10, BO3 at 沉淀桌游馆 |
| Teemo, Swift Scout | 1 | 0 | 1 | Top 8 of 21, Fast Cup Radiance #2 |
| Kha'Zix, Voidreaver | 1 | 0 | 1 | 11th of 106, SCG CON Hartford |
| Vi, Piltover Enforcer | 1 | 0 | 1 | 13th of 64, LDXP Sacramento Nexus Night |
| Jarvan IV, Exemplar of Demacia | 1 | 0 | 1 | Top 16 of 38, LDXP Sacramento Challenge |
| Lux, Lady of Luminosity | 1 | 0 | 1 | Top 16 of 38, LDXP Sacramento Challenge |
| Sett, The Boss | 1 | 0 | 1 | Top 16 of 52, Online Series S5 Week 1 |
| Sivir, Battle Mistress | 1 | 0 | 1 | Top 16 of 21, Fast Cup Radiance #2 |
| Nasus, Curator of the Sands | 1 | 0 | 1 | 19th of 126, 401 Games Vaughan |
| Ziggs, Hexplosives Expert | 1 | 0 | 1 | 19th of 52, Online Series S5 Week 1 |
| Jhin, Virtuoso | 1 | 0 | 1 | 27th of 755, LDXP Sacramento Showdown |
| Zed, Master of Shadows | 1 | 0 | 1 | 27th of 64, LDXP Sacramento Nexus Night |
| Ahri, Nine-Tailed Fox | 1 | 0 | 1 | 32nd of 32, SCG CON Hartford Sunday |
| Shen, Eye of Twilight | 1 | 0 | 1 | 46th of 64, LDXP Sacramento Nexus Night |
| Jax, Grandmaster at Arms | 1 | 0 | 1 | 49th of 64, LDXP Sacramento Nexus Night |
| Renekton, Butcher of the Sands | 1 | 0 | 1 | 49th of 251, Melbourne Showdown |
| Darius, Hand of Noxus | 1 | 0 | 1 | 61st of 106, SCG CON Hartford |
| Lucian, Purifier | 1 | 0 | 1 | 72nd of 106, SCG CON Hartford |
| Mel, Soul's Reflection | 1 | 0 | 1 | 121st of 755, LDXP Sacramento Showdown |
| Poppy, Keeper of the Hammer | 1 | 0 | 1 | 284th of 755, LDXP Sacramento Showdown |
| Jinx, Loose Cannon | 1 | 0 | 2 | 41.2k views, One False Move |
| Annie, Dark Child | 1 | 0 | 2 | 16.3k views, S5: Miracle Baron |
| Miss Fortune, Bounty Hunter | 1 | 0 | 2 | 12.2k views, Miss Fortune - F**K AURORA |
| Lee Sin, Blind Monk | 1 | 0 | 2 | 3.7k views, Lee Sin Ascetic |
| Garen, Might of Demacia | 1 | 0 | 2 | 2.3k views, Garen Control |
| Yasuo, Unforgiven | 1 | 0 | 2 | 1.9k views, Yasuo Windrider Movement |

The six in tier 2 had no Radiance-format tournament list dated on or after 2026-10-16 on
riftdecks.com; Jinx, Miss Fortune, Garen and Annie have lists there only from Aserty's Creator
Invitational on 2026-10-10, and Lee Sin and Yasuo none. Tier 3 and "no list" are empty.

## What to keep in mind

- **Placing rule for coverage, by the letter:** lowest rank, then the bigger event. It ranks Draven's
  "Top 8 of 10" above his 15th of 106. A "Top N" of at least the event's size (Top 16 of 12) sorts last.
- **Sacramento's standings differ between sources.** Runes & Rift prints 1st Nam Dang, 2nd Calvin
  Jin, 3rd Alex Gorica; riftdecks has 1st Nam Dang, 2nd Alex Gorica, 5th Calvin Jin. The same eight
  players; the files keep Runes & Rift's order.
- **Daniel Vu's Sacramento list differs by two cards between sources.** Runes & Rift: 2 Grim Apothecary,
  2 Pyke. riftdecks: 3 and 1. Both legal; the file holds Runes & Rift's.
- **Nam Dang (1st) and Arnon (7th) at Sacramento played the same list,** on both sites.
- **Tier 2 lists were read through a page summary** (the site's deck page would not render in the
  browser here), so a misread is possible; each section's count was checked against its printed total.
