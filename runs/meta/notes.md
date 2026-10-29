# Meta gauntlet: every Legend's community deck vs Yi (best of three)

User, 2026-10-05: go Legend by Legend, find good decks for each, play them
against the Yi deck, with real best-of-three and sideboards.

- Decks: `decks/meta/<legend-id>.json`, one per Legend (49), imported from
  piltoverarchive.com with sideboards; index in `runs/meta-decks/index.md`.
- Gauntlet deck: `decks/proper/yi-bo3.json` = the proper Yi main deck plus
  the sideboard of the imported tournament Yi list (RQ Vancouver top 3):
  2 Sabotage, 3 Disarming Rake, Disposal Order, Unyielding Spirit, Alpha
  Strike. (`decks/meta/wuju-bladesman.json` is that whole tournament list.)
- Matches: `rb.mjs match ...` (PLAYTEST.md section 6); players follow
  `runs/meta/brief-match.md`; results land in `runs/matches/matches.jsonl`.
- Server: `PORT=5293 node dist/server.mjs` (log `runs/meta/server-5293.log`).
  Matches live in memory: a server restart loses the ones in progress.
- Known gap: Spiderling's "any number of copies" isn't known to the deck
  validator, so Spiderling-swarm lists (the top Sivir list) fail validation.

## Results

| Legend | Deck | Match | Games | Notes |
|---|---|---|---|---|
| Blade Dancer (Irelia) | #1 WIN IRELIA UTRECHT | **Yi 2-0** | 9-2 (11 turns), 8-3 (12 turns) | Irelia sided out Not So Fast, then lost Irelia to Rampage; Yi spends almost no Power so it kept 8-9 runes to Irelia's 3-6; two Disciplines per combat beat one Defy |
| Loose Cannon (Jinx) | One False Move | **Yi 2-0** | 8-2 (11 turns), 9-7 (16 turns) | Jinx's removal is damage or capped at 3 Might; Discipline, Defy and Unyielding Spirit beat it for one rune. Rampage punished every tapped-out turn. Vi, Destructive (sideboard) was her best card |
| Green Father (Ivern) | Ivern Zoo | **Ivern 2-1** | Yi 9-3 (15 turns), **Ivern 8-6** (15), **Ivern 8-7** (16) | First deck to beat Yi. Stacks of 20-30 Might on a Brush that no pumped unit can wipe; Vilemaw's Lair so units there can't be Charmed out; hidden Back Off, Vi and Hidden Blade on the one pumped attacker; Defy on Alpha Strike; attacks while Yi was tapped out (Punch First recycles two runes each time) |
| Gloomist (Vex) | 76.86% Win Rate Vex List | **Yi 2-1** | 8-5 (14 turns), **Vex 8-5** (13 turns), 9-1 (11 turns) | First game taken off Yi. G2: Sona re-readies runes so Vex countered on Yi's turn for free (Defy, Hard Bargain x2); Gust + Rebuke emptied Dais; Star-Crossed on Rengar for the last point. G3: no unit in the opening hand, Alpha Strike off Ruin Runner killed Vex and Ahri. Ruin Runner can't be chosen by anything Vex runs |
| Dark Child (Annie) | S4: POST BAN Annie tempo | **Yi 2-0** | 9-3 (13 turns), 9-6 (14 turns) | Charm into a lone Yi defender is removal vs her 2-3 Might units; Gust can't touch units over 3 Might. G2: Annie led 5-4, then Onslaught + Alpha Strike (Defy on her Star-Crossed) wiped three units |
| Emperor of the Sands (Azir) | Green Azir, Protect the Emperor | **Azir 2-1** | **Azir 9-7** (15 turns), Yi 8-4 (13), **Azir 8-6** (13) | Gear stacked on Sand Soldiers stays when the soldier dies; Azir swaps into any fight at 9-16 Might, which no lone defender (+2) survives. Yi's G2 win: 3 Disarming Rake from the sideboard killed B.F. Sword and Brutalizer. G3 lost by 1 Might (15 vs 16) after Yi pulled a unit off the battlefield |
| Deceiver (LeBlanc) | 1st Place Newrof | **Yi 2-0, VOID: replay** | 8-1 (11 turns), 9-4 (14 turns) | Engine bug: the Deceiver legend's "discard 1" cost could never be paid (triggers could not carry a chosen cost), so LeBlanc played without her legend. Replay after the fix |
| Bashful Bloom (Lillia) | HyperAggro | **Yi 2-1** | 8-5 (11 turns), **Lillia 8-7** (14 turns), 9-3 (11 turns) | G2: Charm pulled a lone Rengar off Dais; the Dais trigger turned a temporary Sprite into a permanent Sand Soldier that held; Brutalizer Sprites dealt 11. Yi had sided out Not So Fast and Ruin Runner (a mistake). G3: Disarming Rake killed Sprite Fountain; Punch First on defence won two showdowns |
| Virtuoso (Jhin) | Jhin Infinite Cycle Mind Control | **Yi 2-0** (replay after fix) | 8-3 (13 turns), 8-3 (12 turns) | Jhin's removal costs 4 or less (Defy) or targets (fails vs Ruin Runner); few bodies, so each wipe cost two turns of scoring. Bug: Jhin's "play me for [Mind]" was not offered from the Champion Zone, so the deck paid full price for its champion. One stray pass landed in this match from the script collision |
| Bounty Hunter (Miss Fortune) | Miss Fortune | **Yi 2-0** | 8-3 (11 turns), 9-2 (11 turns) | MF led 2-0 and 2-1 early both games, then tapped out; First Mate + Punch First and a Rengar ambush with En Garde took everything back. Charm into a lone Rengar (8) killed Lucian |
| Keeper of the Hammer (Poppy) | Tempo Poppy (unleashed) | **Poppy 2-1** | **Poppy 8-3** (13 turns), Yi 9-3 (15), **Poppy 8-6** (13) | Vi's stun makes a lone defender deal nothing, so Yi's +2 is wasted; Rengar and Vi ambush on top of a normal attack; Keeper's Verdict (2 Power, so Defy can't counter) removes the holder; Poppy's own Punch First off one open rune. Yi's G2 win: Sabotage, Charm into a lone Rengar, Rampage on Poppy |

## Bugs found by the gauntlet

- **Deceiver (LeBlanc legend) never payable**: `payTriggerCosts` had no way to ask which card a triggered ability's chosen cost names. Fix in progress (2026-10-06); replay LeBlanc afterwards. Needs a server rebuild and restart, which ends matches in progress.
- Spiderling's "any number of copies" was unknown to the validator: fixed (`anyNumberInDeck`); the 18-Spiderling Sivir list is now `decks/meta/battle-mistress.json` (needs the rebuilt server).
- Client: the `payOrDecline` prompt (Hard Bargain) reads `payOrDecline []` / `payOrDecline [Sabotage]` with no word for which one pays; a Yi player picked the wrong one. Fix the label.
- Client: Alpha Strike's split damage is ten identical prompts with no running tally.
- Reported, under investigation: Perfect Execution's [Assault 3] not counted in combat (Annie G2 T11); Sandswept Tomb's discount not applied when Star-Crossed chose Grim Apothecary there.
- Process: two players in different matches overwrote each other's helper script (`g.sh`) in the shared scratch folder; one `pass priority` from the Vex match may have landed in the Jhin match (game 2 of Vex, turn 12). Brief now requires slot-named temp files. Treat the Jhin result with that in mind.
- Log text: Gust on a token says it "returns to hand" (the token correctly ceases to exist).
- Client: the `#1/#2` numbers on same-name units (sorted by card id) don't match the order the board prints them, so players still had to read ids. Show the number on the board too.
- Client: an `=exact label` match fails silently when the payment part of a label changes after an earlier move in the same command (Brutalizer equip).
- **Perfect Execution gave no [Assault 3], Block gave no [Shield 3]** (swapped builder arguments in `akali.ts`): fixed 2026-10-06, tests in `engine/tests/gauntlet-bugs.test.ts`. Games before the next server restart were played with the broken cards.
- **Auto-payer overpays target-priced spells** (`payFor` in `sim/moves.ts` caches one rune plan per card, keyed without the targets): Star-Crossed choosing a unit at Sandswept Tomb recycled a rune it didn't need. To fix (also check Irelia, Graceful's `choosingSource` discount).
- **Tokens aren't treated as played** (R185.2.a says they are): the Emperor of the Sands legend gives Sand Soldiers [Weaponmaster] (a "when you play me" effect, R821.1.c) and it never fired in the Azir match; "when you play a unit" triggers ignore unit tokens generally (Rally the Troops and Pit Crew were special-cased with `tokensToo`). Systemic fix queued after the chosen-cost work. Azir won 2-1 without it.
- Duplicate Equipment on one unit (three Guardian Angels on Azir): no rule limits it; legal.
- Checked (Poppy G3 T11): Vi went back to base first, then First Mate readied her; the opponent's log just doesn't show the recall. Not a bug.
- **Jhin, Meticulous Killer's alternate cost wasn't offered from the Champion Zone** (only from hand): fixed 2026-10-06 (`alternatePlays` in `zones.ts`), test in `mind-unl.test.ts`. Replay Jhin.
- Fixed 2026-10-06: triggers can pay chosen costs (Deceiver works; `chooseCost` prompt); the auto-payer keys its plan on the target-dependent price (`sim/payer.test.ts`); Hard Bargain's prompt says which answer pays. All need the server rebuilt.
- Fixed 2026-10-06: unit and gear tokens are played (R185.2.a), so Weaponmaster fires on Sand Soldiers and "when you play a unit" sees unit tokens; "card" wording and [Legion] still exclude tokens.

## Round 2 (server rebuilt 2026-10-06 with every fix above)

| Legend | Deck | Match | Games | Notes |
|---|---|---|---|---|
| Deceiver (LeBlanc), replay | 1st Place Newrof | running | | Legend now payable |
| Virtuoso (Jhin), replay | Jhin Infinite Cycle Mind Control | **Yi 2-0** | 8-3 (11 turns), 8-4 (16 turns) | Alternate cost worked (1-Power Jhin). Jhin led 2-0 in G2; then Defy, Not So Fast, Zhonya's and Unyielding Spirit stopped four removal spells aimed at Yi. Virtuoso fired once in two games (see bug: it reads printed cost, not Energy spent) |
| Emperor of the Sands (Azir), rematch | Green Azir | **Azir 2-0** | 9-4 (14 turns), 8-4 (13 turns) | Weaponmaster was still dead (see bugs): the prompt appears but attaches nothing, so Azir equipped by hand and still swept. Gear returns to base when its soldier dies and is re-attached, so Brutalizer's "+2 the turn it is attached" repeats every turn (check errata). Charm x3 turned lone defenders into attackers; Azir swapped into a fight and took the soldier's Brutalizer (12). Yi's 3 Disarming Rake were not enough |
| Battle Mistress (Sivir) | sawadika (18 Spiderling) | **Yi 2-0** (replay after fix) | 8-3 (10 turns), 8-3 (11 turns) | Spiderlings enter exhausted and only matter in a pile; Yi held both battlefields by turn 4-5 and Charm pulled Spiderlings out one at a time. Sivir played without auto-payment (bug below) and lost a rune to a misclick in G1 |
| Voidreaver (Kha'Zix) | Kha'zix Vendetta post ban | **Kha'Zix 2-0** | 8-3 (11 turns), 8-6 (14 turns) | Kha'Zix gets +2 and 2 XP vs a unit alone at its battlefield, cancelling Yi's legend; attacking two Yi units together turns the bonus off; Voidreaver makes each combat win a permanent +1; ambushes while Yi was tapped out; then a 14-Might stack on Zaun that Yi can't break. Yi never cast a counterspell (about 30 units) |
| Mechanized Menace (Rumble) | Budget Mech Rumble | **Yi 2-0** | 9-1 (11 turns), 8-6 (14 turns) | Rengar ambushes on lone Mechs; Rampage killed Rumble at base; two Defy on Decree of Insight and Stupefy. G2 close: two Rumbles + Scrapper + Breakneck made a 13-Might attack; Discipline saved Rengar from Singularity on the last turn |
| Grand Duelist (Fiora) | Bologna Best of Fiora | **Yi 2-0** (replay if the bug is real) | 8-2 (11 turns), 9-1 (12 turns) | Slow; taps out to Empower + Rampage; Charm dragged 3-Might units into lone defenders. Reported bug: Empower did not fire "becomes Mighty" for her legend or Fiora, Worthy |
| Rogue Assassin (Akali) | G R E E D | **Yi 2-0** | 9-4 (13 turns), 8-4 (14 turns) | One tall geared unit plus tricks; recycles many runes and ends turns tapped out. Rampage killed Akali twice; Rengar ambush popped her Zhonya's; Disarming Rake (sideboard) killed Long Sword. Akali's Charm pulling a unit in to switch off Yi's alone bonus was her best line |
| Master of Shadows (Zed) | Look at the MOVES | **Yi 2-0** | 9-2 (12 turns), 8-4 (11 turns) | Power costs kept Zed at 2-5 runes vs 6-9; two Charms fed units to a lone Poro and trashed a hidden Switcheroo; G2 T9 an 11-v-11 fight left a 0-Might Crab alive to conquer |
- **Auto-payer offered no plays at all for a Battle Mistress (Sivir) deck**: its payability pre-check recycled every rune, the legend's "when you recycle a rune, you may..." raised a prompt, and the check failed for every card. Fixed 2026-10-06 for Energy-only cards (`sim/payer.test.ts`); cards with a Power cost still need a manual recycle with this legend (the Gold question must be answered mid-payment). Needs a server rebuild; replay Sivir.
- Reported, under investigation: Empower does not fire "becomes Mighty" (Fiora G1 T4, G2 T9); Falling Star never offers the same unit twice; Shadow Clone token gaining Assault.
- **Weaponmaster offers but never attaches** (Azir rematch, every soldier): `equipChosen` in `engine/src/abilities.ts` pays only from the pool (no rune funding), reduces only an any-Power cost (a [Calm] Equip cost is not reduced; R821.1.c.3 vs "[A] less" off any domain, R135.2.e.5.b), and skips non-resource Equip costs (Shepherd's Heirloom's "spend 1 XP"). To fix after the Mighty work.
- To check: Brutalizer's "+2 the turn it is attached" repeating each turn via re-attach (errata?).
- **A move to the unit's own location counts as a move** (Akali G1 T10, G2 T5/T11): Shuriken Flip moved a unit "from base to base" and Apprentice Smith's "when I move" fired. To fix: a move needs a different destination (or must not trigger).
- **Shuriken Flip always moves its friendly unit to base** (`akali.ts`, `moveUnit("base", 1)`); the text names no destination, so the controller should choose. Root of the base-to-base move above.
- Client: the chain line doesn't say whether a spell's optional additional cost was paid (Rampage's +2), so the responder can't see it.
- Client: Emperor's Dais's [1] was auto-paid with the only Calm rune when Fury runes were free (rune choice again).
- **Virtuoso (Jhin legend) reads a spell's printed Energy cost, not what was spent** (`legends.ts`, deliberate comment): a 2-cost spell paid to 4 with [Repeat] doesn't count, while Jhin, Meticulous Killer's own condition counts Energy actually spent. Text says "spent"; make them agree. Also check a free cast from Hidden (printed 4+, spent 0) which currently counts.
- Client: `use Gold` doesn't say it adds Power, not Energy (two players wasted one).

## Stopped 2026-10-06 (usage limit)

- Standings: Yi 13, field 5 over 18 matches that count (beat Yi: Ivern, Azir x2, Poppy, Kha'Zix).
- Stopped mid-work: the "becomes Mighty via Empower" engine fix (agent stopped; engine sources may be half-edited: run `npm run typecheck` and the engine suite in `engine/` first), and the LeBlanc replay match (lost with the stop; replay).
- Server on port 5293 still runs the older build (before the Sivir payer fix).
- Next: finish the Mighty fix; fix Weaponmaster's attach payment, Shuriken Flip's destination and same-place moves, Virtuoso's "spent" reading, the chain label for paid optional costs; rebuild and restart; replay LeBlanc, Sivir, Fiora, Akali; then the remaining Legends (about 30 not yet played).

## Resumed 2026-10-06

- Client fixes (need the server rebuild): the chain line shows "extra cost paid" and repeats; resource abilities say what they add ("use Gold#0 (adds 1 Power)"); the board shows the same `#n` on duplicate units as the move labels.
- One agent is finishing the engine list in order: becomes-Mighty detection (half-done, broke Raging Soul's test), Weaponmaster's attach payment, Shuriken Flip's destination and same-place moves, Virtuoso's "spent" reading, a Brutalizer rules check.
- Fixed 2026-10-09 (engine 3313 tests, sim 42): "becomes Mighty" is observed centrally (`engine/src/mighty.ts`: Empower, Equipment, passives); Weaponmaster pays (runes via a pay/skip prompt, "[A] less" off any Domain's Power, non-resource Equip costs) and counts as attached this turn; Shuriken Flip's controller chooses the destination and a move to the same place is no move; Virtuoso reads Energy actually spent. Brutalizer's re-attach bonus is correct by the rules.

## Round 3 (server rebuilt 2026-10-09)

| Legend | Deck | Match | Games | Notes |
|---|---|---|---|---|
| Deceiver (LeBlanc), replay | 1st Place Newrof | **Yi 2-1** | 9-4 (13 turns), **LeBlanc 8-7** (23), 9-1 (11) | Legend worked. LeBlanc's win: two Mirror Images copying Yi killed a level-6 Yi; Unchecked Power cleared both battlefields at 7-7; a Rex Reflection plus Deathgrip scored both battlefields on the last turn. Losses: Onslaught and Alpha Strike into stacked small units, Charm, Defy on Hidden Blade, Rengar ambush |
| Battle Mistress (Sivir), replay | sawadika (18 Spiderling) | **Yi 2-0** | 9-2 (11 turns), 9-3 (14 turns) | Charm pulls the stack apart (Fan home, then Yi + En Garde killed two Spiderlings); Alpha Strike off an 11-Might Yi wiped four stacked units; Sivir tied G2 3-3 by killing Yi but lost Sivir doing it |
| Grand Duelist (Fiora), replay | Bologna Best of Fiora | **Fiora 2-1** | Yi 8-2 (11 turns), **Fiora 8-2** (14), **Fiora 8-1** (9) | Lost 0-2 before the Mighty fix. Sideboard: +2 Akshan (free B.F. Sword on entry fires Mighty), +1 Vi. Two Vi stuns made an ambushing Rengar deal 0; a hidden Kennen stunned Rengar on attack; two or more units per battlefield; Punch First answered Charm |
| Rogue Assassin (Akali), replay | G R E E D | **Yi 2-1** | 8-7 (15 turns), **Akali 8-5** (13), 8-3 (13) | Akali's engine: empowered Akali pings 2 moving in, the legend pulls her home, 2 again. Her win: Jhin + Long Sword re-attacked via the legend with Mask of Foresight stacking to 9. Yi won by killing Akali by turn 5-6 (Charm + pump, Rampage at base, En Garde + Defy); G1 won at 7-7 off a card drawn from the no-point conquest |
| Scorn of the Moon (Diana) | Diana Hwei v100 | **Yi 2-0** (replay after fixes) | 8-2 (11 turns), 8-3 (12 turns) | Small units and -Might tricks could not beat a lone defender plus one pump; Defy/Not So Fast/Sabotage answered Moonfall and Smoke Screen. Bugs hurt Diana: Moonfall lacked [Action] (uncastable in showdowns), and paying for Hard Bargain didn't work |
| Heart of the Tempest (Kennen) | Koko pre q LA Kennen | **Yi 2-1** | 8-2 (11 turns), **Kennen 9-3** (13), 8-3 (13) | The first player won all three games. Kennen's win: a free Rhasa by turn 5 off Minefield and burn, Switcheroo with the legend's Assault, and a hidden Tornado Warrior flipped in response to Charm. Punch First killed Kennen three times while he was tapped out |
| Pridestalker (Rengar) | 1st Place Guangzhou | **Rengar 2-1** | Yi 9-1 (11 turns), **Rengar 8-4** (11), **Rengar 9-3** (12) | Went first after G1 and held first; Irresistible Faefolk dragged an exhausted Yi into a fight so nothing was "alone"; held Rengar, Pouncing back as a reaction to answer Yi's pump; Star Spring (Yi's own battlefield) sent Pouncing home ready for the winning walk-in; Challenge and Kai'Sa with Accelerate |
| Daughter of the Void (Kai'Sa) | Best Of Kai'sa Las Vegas | **Yi 2-1** | 9-2 (13 turns), **Kai'Sa 8-6** (19), 8-3 (11) | Burn-control. Kai'Sa's win: two Thousand-Tailed Watchers (-3 to Yi's board) and Ferrous Forerunner stacked 13 Might; Yi misplayed (missed hiding Zhonya's). Yi's wins: early points, Charm into a boosted defender, Defy and Sabotage on the burn |
| Piltover Enforcer (Vi) | Violence is the Answer | **Yi 2-0** | 9-3 (14 turns), 8-1 (11 turns) | Slow 3-4 cost bodies and equipment; each died to one cheap spell. Onslaught Yi (13) killed two and Charm fed him a third in one turn. The legend's "3 excess damage" never fired into lone defenders with +2 and a pump |
- Client fixes 2026-10-09 (need a rebuild): an any-Domain cost recycles the Domain with most to spare (`sim/payer.test.ts`); the payer no longer spends a rune on an optional answer when the rune use raises a new question (Battle Mistress while exhausted cost Sivir a rune). Engine side still to do: don't offer an optional trigger whose cost (exhaust an already exhausted Legend) can't be paid.
- Checked: "When I attack" on a unit played by Ambush into a showdown under way is correct (R383.4.e: an attack trigger fires when a unit gains the Attacker designation for the first time in a combat). The Shadow Clone token's trigger is its printed text (R187.11).
- Client: an attached Equipment shows on the board as a separate `B.F. Sword[0]` entry beside the unit.
- **Moonfall had no [Action] keyword** (`diana.ts`): fixed 2026-10-09. **Paying for Hard Bargain with untapped runes was impossible** (the engine refused rune use during the `payOrDecline` prompt; the payer didn't fund it): fixed in `actions.ts` and `sim/moves.ts`, test in `sim/payer.test.ts`. Replay Diana.
- Reported in round 3, to fix: Thrill of the Hunt played a unit onto an enemy-held battlefield and no showdown opened (units played by an effect don't contest); a "this turn" buff (Punch First) survived the unit returning to hand via Emperor's Dais and being replayed; the opponent's private Candlelit Sanctum look and choices were printed in the other player's log; Thousand-Tailed Watcher's -3 raised a 0-Might unit to 1; Hwei's discard was chosen without a prompt on the opponent's turn; Diana's legend Energy isn't offered for her "pay [1]" at showdown start; Emperor's Dais offers a plain yes with no runes; Ravenbloom Student's +1 after a countered spell.
- Reported (LeBlanc G1 T9): a Reflection copying another Reflection (a copy of Yi) fell to 0 Might with no keywords when the first Reflection died; a copy should keep its copied values. Passed to the engine agent.

**After round 3: Yi 20, field 7 over 27 matches that count.** Beat Yi: Ivern, Azir (x2), Poppy, Kha'Zix, Fiora, Rengar. Took a game: Vex, Lillia, Kai'Sa, Kennen, LeBlanc, Akali. Not yet played: Teemo, Lee Sin, Ahri, Leona, Yasuo, Pyke, Renekton, Renata, Nasus, Jayce, Shen, Ornn, Draven, Jax, Darius, Viktor, Lux, Ambessa, Garen, Ezreal, Lucian, Volibear, Mel, Sett, Wuju Master. Replay: Diana.
- To check: Forgotten Monument conquered via Charm scored nothing and gave no Hunt XP (Akali G2 T5); Mask of Foresight's +1 stacking per attack in one turn.
- Fixed 2026-10-09 (engine 3358 tests, sim 44; server rebuilt): effect-played units and tokens contest a battlefield; a unit leaving the board comes back as a new object (no buffs, damage or "this turn" bonuses); a floored debuff never raises Might; Hwei's discard asks; optional triggers with unpayable costs aren't offered; Legend/Gold/Seal funding is listed during payment questions; Ravenbloom Student's +1 lands on her; Falling Star may hit the same unit twice; a copy keeps its values after its source leaves.

## Plan (user, 2026-10-09)

1. Gate every remaining Legend against Yi (bar: take at least one game; Yasuo is out without playing).
2. Play the qualifiers against each other to rank them.
Players now follow `sim/playtest/MATCH-BRIEF.md` and the playbook (`sim/playtest/PLAYBOOK.md`, `sim/playtest/playbook/`); merge `playbook/inbox/` after each round. The React board (UI) check was dropped from the plan.

## Gate round 1 (2026-10-09)

| Legend | Deck | Match | Games | Notes |
|---|---|---|---|---|
| Scorn of the Moon (Diana), replay | Diana Hwei v100 | **Yi 2-0** (out) | 9-3 (13 turns), 8-3 (12 turns) | Moonfall and Hard Bargain fixed; still lost both. No report (players cut off after the match ended) |
| Swift Scout (Teemo) | hartford speedMO | **Teemo 2-1** | 8-5, 2-8, 8-5 | Sprites onto empty battlefields; Singularity and Unchecked Power on Yi's tapped-out turns |
| Blind Monk (Lee Sin) | Lee Sin Sona | Yi 2-1 (in) | 8-6, 2-8, 2-8 | |
| Nine-Tailed Fox (Ahri) | Ahri Alluring | Yi 2-1 (in) | 4-8, 8-5, 2-8 | Blue Sentinel stacks Ahri's hold triggers |
| Radiant Dawn (Leona) | Leona Movement | **Yi 2-0** (out) | 3-9, 5-8 | |
| Bloodharbor Ripper (Pyke) | Competitive Pyke | **Yi 2-0** (out) | 4-8, 7-8 (18 turns) | Game 2 was one point away |
| Butcher of the Sands (Renekton) | Renekton Dragons | **Yi 2-0** (out) | 9-3 (11 turns), 8-2 (12 turns) | Far too slow: first real attacker on turn 6-8 with Yi already on 3-5. Lone dragons died to Rengar ambushes and Punch First; Rampage and Sabotage were Defied |
| Chem-Baroness (Renata Glasc) | The Aristocrat | Yi 2-1 (in) | 5-8, 8-7, 3-8 | |
| Curator of the Sands (Nasus) | We will live, they will die | Yi 2-1 (in) | 1-9, 8-7, 3-9 | |

**Stopped 2026-10-09 (usage limit):** the other eight gate-round-1 matches (Diana, Teemo, Lee Sin, Ahri, Leona, Pyke, Renata, Nasus) were cut off mid-play. Diana had in fact finished (record saved). The server kept the other seven alive and they were resumed on 2026-10-10 with fresh players taking over the same slots (Teemo was 1-0 up; Ahri, Leona, Pyke, Renata, Nasus 0-1 down; Lee Sin in game 1). Renekton lessons merged. Lessons file from Renekton is in `sim/playtest/playbook/inbox/` (not merged yet). Server on 5293 runs the current build.

**Gate round 1 result:** Yi 8, field 1. In: Teemo (won), Lee Sin, Ahri, Renata, Nasus (a game each). Out: Diana, Renekton, Leona, Pyke. Seven of these matches were finished by fresh players taking over mid-match.

Reported in gate round 1, being checked: Energy payment taps Calm runes while Body runes are ready (five players; no way to choose); Charm offers "to base" on a unit at Vilemaw's Lair; Karthus did not double deathknells of units dying in the same combat as him; second damage-assignment prompt labels options "(can't pay, fizzles)"; combat cleanup heals units not in that combat (check R466); Curator of the Sands asks twice when Nasus is played and picks the runes itself; Emperor's Dais still offers yes with no runes; exact-label moves fail silently after a unit is renamed "#1"; `wait` auto-passes past the chain; Pyke's legend not offered in a showdown (check its speed).

- Fixed 2026-10-10 (engine 3372 tests, sim 66; server rebuilt before gate round 3): Energy is paid from the runes needed least; Karthus doubles Deathknells of units dying with him; Curator of the Sands triggers once per play; Emperor's Dais not offered when only Gold could "pay"; "(can't pay, fizzles)" no longer shown on damage assignment; a wrong move label or index prints an error. Confirmed correct: Charm "to base" at Vilemaw's Lair is ignored (R359.3.e.6); combat cleanup heals all units (R466.1.a.1); Pyke's legend has no speed; `wait` auto-passes only when passing is the only move.

## Gate round 2 (2026-10-10, played on the build before the fixes above)

| Legend | Deck | Match | Games (challenger-Yi) | Gate |
|---|---|---|---|---|
| Fire Below the Mountain (Ornn) | Aggro Ornn | **Ornn 2-1** | 3-8, 8-4, 8-7 | in |
| Grandmaster at Arms (Jax) | Protect the... (Best of Jax Hartford) | **Jax 2-1** | 2-9, 8-6, 8-7 | in |
| Lady of Luminosity (Lux) | Lux Control | **Lux 2-1** | 8-4, 4-8, 8-5 | in |
| Hand of Noxus (Darius) | control darius | Yi 2-1 | 3-8, 8-6, 3-8 | in |
| Glorious Executioner (Draven) | RIP STACKED DECK | Yi 2-1 | 8-5, 3-8, 2-8 | in |
| Eye of Twilight (Shen) | You're Wrong About Shen | Yi 2-1 | 8-7, 5-8, 5-8 | in |
| Void Burrower (Rek'Sai) | 2nd Place Rek'Sai List | Yi 2-1 | 3-9, 8-5, 2-8 | in |
| Defender of Tomorrow (Jayce) | Gearslop jayce | Yi 2-0 | 4-8, 6-8 | out |
| Herald of the Arcane (Viktor) | Top 4 Bologna Yellow Viktor | Yi 2-0 | 7-8, 5-8 | out |

**Gate round 2 result:** Yi 6, field 3. Running total against Yi: Yi 34, field 11 over 45 matches.

Reported in gate round 2, being checked: the twelve items first listed here are now in the list under "Round 2 bugs reported by players (not yet fixed)" at the end of this file, merged with what the inbox files added.

**Paused 2026-10-13.** Gate round 3 (Ambessa, Garen, Ezreal, Lucian, Volibear, Mel, Sett, the second Yi Legend) was launched on 2026-10-10 but the session ended before any game was played: no matches recorded, the round 2 lessons (18 files in `sim/playtest/playbook/inbox/`) are still unmerged, and the round 2 bug list above was not worked. The server is down. The user then asked for the Radiance set to be added first (`runs/card-todo/STATUS.md`), and for training on GitHub Actions after that; the gate and the tournament resume afterwards, on a build that includes Radiance (which brings nine more Legends to gate).

**2026-10-14: gate round 2 lessons merged.** The 18 inbox files are folded into `sim/playtest/PLAYBOOK.md` (now 11 numbered mistakes), `sim/playtest/playbook/wuju-bladesman.md` (record 34 of 45) and nine new Legend files (Ornn, Jax, Lux, Darius, Draven, Shen, Rek'Sai, Jayce, Viktor); the inbox is empty. The bugs are below, still not worked.

## Round 2 bugs reported by players: worked 2026-10-15

Each was reproduced first (engine tests in `engine/tests/gate-round2-bugs.test.ts`; client and payer tests in `sim/payer.test.ts`, `sim/playtest/pick.test.ts`, `sim/playtest/board.test.ts`; the logged round 2 games were replayed on the new build).

Fixed:
- Blood Rush gave [Assault 2] for good: the Spiritforged errata (2026-01-14) says "this turn". Fixed; this led to the errata audit in `engine/reference/errata.md`.
- Sterak's Gage and any unit or gear played in a showdown kept Focus with its player, so the opponent could only answer with [Reaction] cards. Focus now passes when that play's chain closes (R347.1.b, R346, R340.2.a).
- Void Burrower's prompt read "can't pay" because another trigger's unpaid cost in the same move was blamed on it; optional triggers with no legal target also read "can't pay". Labels now say which: "(can't pay, fizzles)" or "(no legal target, fizzles)".
- `m end` with a trigger on the chain was refused with an unhelpful message; it now says what is open and to send `m "=pass priority"` first.
- Identical tokens kept renaming ("Gold #1"); tokens now keep the number they were made with.
- The hand listing now shows each card's speed: `[main]`, `[action]` or `[reaction]`, granted keywords included (Onslaught shows `[main]`).

Already fixed by the 2026-10-10 payment change (test added): an Energy cost tapping the Body runes Repulse needed (Jayce game 2 turn 11).

Not bugs:
- Punch First "recycling a ready rune": every Body rune was ready in the reported casts; tapping then recycling two is the cheapest payment, and the 1 Energy left is extra.
- The opponent's rune row "all ready": the runes that paid were recycled and left the row.
- Equip on an attached Equipment: an attached card's own abilities are inactive (R718.2, R435.1.e, R721.2); only Grandmaster at Arms moves it.
- The empty Star Spring showdown: moving onto an uncontrolled battlefield contests it and opens a showdown both players pass (R190.3.a.1, R344.2).
- Hand of Noxus without [Legion]: not offered on the current build; a countered card still counts for [Legion].
- Hidden Blade: the trashed one cannot be played from the trash, so the cast one was another copy.
- Void Burrower's Divining Shells: no copy vanishes; the banished one stays in Banishment if the player does something else first (a known approximation in `mechanic-survey.md`).

Also fixed: an optional trigger with no legal target was still asked its "you may" question, though R355.8 takes it off the chain whatever the answer; it is no longer asked (`engine/src/actions.ts`, test `engine/tests/optional-no-target.test.ts`).
