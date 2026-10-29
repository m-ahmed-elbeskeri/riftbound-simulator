# Playbook: what earlier games taught

Read this before you play, and your Legend's own file in `playbook/` if there
is one. It is the memory of every match played so far: the mistakes that lost
games and the lines that won them. When your match ends you add to it (see
"Adding what you learned" at the bottom).

Every lesson here came from a real game. If one turns out wrong in your game,
say so in your lessons file: wrong advice is worse than none.

## Mistakes that keep losing games

These decided more games than any card did. Check each one before you end a
turn.

1. **Tapping out the turn before the opponent swings.** Runes (and Gold) you
   spend on your turn stay exhausted through the opponent's turn. Most
   blowouts were one pump spell or one Charm into a player with nothing open.
   Keep 2 runes (and the right Domain) for your cheapest answer on any turn
   that matters, from turn 2 on: open runes were worth more than one more
   body every time it was tested.
2. **Choosing to go second "for the extra rune".** Scoring first matters
   more. Challengers who switched to going first did better in almost every
   match; in several matches the first player won all three games. Go first
   unless your deck truly cannot use a first turn (a first turn of only gear,
   or a hand with no 2-cost unit: mulligan for one). When each player sits on
   one battlefield, whoever scored first wins the race by one turn: if that
   is not you, plan one attack on their battlefield from the start. Going
   first does not excuse mistake 1.
3. **Leaving a unit, or a stack, that one attacker beats.** A lone unit of 3
   Might or less (6 or less against a deck with a big [Ambush] unit such as
   Rengar) on a battlefield (or sitting in base when the opponent has a move
   effect such as Charm) is a free kill and a lost battlefield. Two units
   are not enough either: stacks of 4 to 10 Might with no ready rune behind
   them died to one pumped attacker in five matches. A stack holds only if
   its Might beats their best attacker plus what their open runes add (+5 or
   +6 for a pump, +6 for an ambushing Rengar), or if you keep a reaction up.
   A few big bodies beat many small ones, which die to split damage and
   sweepers.
4. **Attacking into open runes with nothing behind it.** If the defender's
   controller has runes ready, assume a pump, an [Ambush] unit, or
   [Quick-Draw] Equipment (a reaction that no counterspell stops). Only zero
   ready runes is safe: one rune is a 1-cost pump, or a 2-Power spell paid by
   recycling exhausted runes. Otherwise bring a second trick or stun the
   defender first. Count the damage coming back: attackers with less total
   Might than the pumped defender all die. Exact damage from a spell loses to
   a 1-rune pump the same way. If a battlefield is empty, take it.
5. **Running your key spell into a counter.** Cast a lesser spell first to
   draw the counter out, then the one that matters; with only one spell,
   expect the counter and make sure the turn does not lose to it. Check what
   their cheap counter can and cannot hit (cost limits, Power limits), and
   read the Domains in their rune row: a counter needs a rune of its Domain
   there, so no Calm rune means no Defy, Not So Fast or Charm. Your own pump
   or counter can be countered as well, and they may hold a second copy of
   the trick you just stopped: do not rest a fight on one cheap reaction.
6. **Not reading the opponent's Legend and battlefields before game 1.**
   You can see their Legend and battlefields on the board. Read their text
   first: several game 1s were lost to a bonus the player had not noticed.
   Read your own battlefields as if the opponent held them, too.
7. **Attacking or splitting when one hold wins.** At 7 points holding one
   battlefield, the hold is the win: attack nothing and do not split (a
   split lost a 7-7 game; two spare units thrown into an attack would have
   made the defence 13 against 9). Keep pumps, runes and one ready unit in
   base. How much to stack there is contested: four units (14 Might) all
   died to one 16-Might attack with an ambushing unit, so count their reach
   first. Holding both battlefields, put two bodies on each: they must clear
   both in one turn.
8. **Leaving both battlefields empty at 6 or 7 points.** The opponent wins
   by conquering both in one turn (from 6 the two conquests are points 7 and
   8). They need no board for it: an [Accelerate] unit or ready Sprite
   tokens from hand count. Keep a body on at least one, and from their 5th
   point put that before anything else, your own sweeper included.
9. **Playing your champion with no protection.** Champions died the turn
   after they were played, over and over, to removal that reaches units in
   base. Play the champion with a counter up, or on a turn it can act.
   "Each player kills one of their units" (Cull the Weak) chooses nothing,
   so "cannot be chosen" and a counter for targeted spells do not help: have
   a cheaper second unit out first.
10. **Mulliganing away or sideboarding out your answers.** Decide what beats
    you first, then keep the cards that stop it. Players cut their one answer
    and lost to exactly that card.
11. **Ending a turn with no ready unit in base.** A unit on one battlefield
    cannot reach the other, and a unit you play next turn enters exhausted.
    With an empty base you cannot touch a lone holder on the other
    battlefield, whatever runes and pumps you hold: eight players in one
    round lost a game this way. From the opponent's 5th point, and whenever
    you are at 6 or 7, keep one ready unit home (a 0-Might Scuttle Crab will
    do) and a unit in hand; sweepers that hit battlefields miss the base.
    Never end a turn with no unit anywhere and none in hand. The same rule
    limits the opponent: count only their base units, [Ambush] and
    [Accelerate] units and ready tokens as attackers.

## Reading the client correctly

- **Move numbers change after every move.** Never send two bare numbers in a
  row, and never chain `m 0` after another move. Use `m "=exact label"`, and
  look at the list again when a label's cost part may have changed.
- **Read a prompt before answering it.** A "may" prompt with one legal target
  picks that target for you, and it can be your own unit, or the opponent's.
  First Mate's "ready another unit" must ready an enemy unit if that is the
  only other unit. A spell with modes (Charm) has a move per mode.
- **Payment labels.** `{tap 1, recycle 1: 1 rune}` is one rune: tapped for
  Energy, then recycled for Power. A ready rune recycled for Power is tapped
  first, so spare Energy may be left in your pool: spend it.
- **Power can come from an exhausted rune** (`{tap 0, recycle 1}`): after
  tapping out you can still hide a card, and a reaction needs only its Energy
  ready, in any Domain. It still needs that many runes of its Domain on the
  board (two Body runes for Punch First): count ready runes before each
  spell, not once before the fight. A recycled rune returns to the rune deck
  and is channelled again: Power is cheap late, but paid every turn early it
  leaves you 3 or more runes behind.
- **Each Power cost recycles a rune of that Domain**, so a two-Domain deck
  can run out of one Domain on the board. Pay Power from Gold (any Domain)
  or a Seal first: a Seal enters ready, so use it the turn it is played.
- **The client chooses which runes to tap**, sometimes the Domain you need
  later. Check your rune row after each payment.
- **`use Gold` adds Power, not Energy.** Resource abilities say what they add.
- **A face-down card does nothing until you flip it**, it can only choose
  things at its own battlefield, and it is trashed if you lose your last unit
  there or move it away. Flip it before the damage, or in response to the
  move effect (Charm) that is pulling your last unit out. A hidden spell that
  needs two units there (Switcheroo) cannot answer removal on a lone unit:
  hide a unit or a removal spell behind a lone body.
- **The chain line shows `extra cost paid`** when a spell's optional cost was
  bought (Rampage's +2). Read it before you respond.
- **Your own log hides the opponent's private choices.** Do not look for them.

## Rules that surprise people

- A unit that is moved onto a battlefield by the opponent's effect is the
  **attacker** there, on their turn, with its [Assault], and a lone
  defender's bonuses apply against it. Moving an enemy unit onto an **empty**
  battlefield hands its owner a conquest.
- Units enter exhausted and cannot move the turn they are played unless
  something readies them. A unit at one battlefield cannot move to the other
  without [Ganking]: play the unit you want to attack with to base. Star
  Spring and Amateur Recital send a unit home still ready, so it can attack
  the other battlefield that turn.
- A unit played at reaction speed on the opponent's turn ([Ambush],
  [Reaction] units) is ready on yours, paid for with runes that sat idle.
- A spell with neither [Action] nor [Reaction] (Onslaught, Charm, Falling
  Star, Shadow Dash) is main phase only. Moving into defenders opens the
  showdown at once: cast it before the move.
- "When I attack" fires for a unit that ambushes into an attack under way.
- A stunned unit deals no combat damage, but a pump still keeps it alive.
- Damage equal to a unit's Might kills it, including Might it only has this
  turn: read buffs before a damage spell (a Rengar buffed to 7 survived 6).
  The end of every combat heals all units everywhere, spell damage from
  earlier in the turn included: you cannot finish a unit off in a second
  fight.
- "-N Might, to a minimum of 1" (Smoke Screen, Stupefy, Thousand-Tailed
  Watcher) fixes its size as it resolves. Cast after their pump has resolved
  it takes the pump away too; cast in response, the pump lands on top. On a
  lone defender, cast it in the showdown, when the defending bonus is on.
  Against it, cast your cheaper pump first.
- [Shield] is extra Might while defending: add it to the damage coming back.
  It does nothing against spell damage or for a unit moved in as an attacker.
- A battlefield scores once per turn: a second unit sent there gains nothing.
- Holding scores at the start of your turn; a conquest scores at once. A
  [Temporary] token dies before that scoring, so it never holds.
- **The last point.** At 7 points a conquest wins only if you scored every
  battlefield that turn: a hold at the start of the turn plus a conquest of
  the other wins at once, and so do two conquests. Otherwise the conquest
  gives a card and control, and the hold next turn wins. A fight that kills
  everything leaves the battlefield to nobody: it stops a hold when you
  cannot conquer.
- Tokens count as played: "when you play a unit" and such stuns see them.
- A unit that leaves the board comes back new: no buffs, damage or bonuses.
- An [Action] can be cast in a showdown where you have no units. Focus comes
  back after each spell: cast pumps one at a time and keep the spare.

## What wins

- **Tempo first.** Cheap units onto empty battlefields early, then make the
  opponent attack you.
- **Contest from turn 2.** A hold lead compounds: an opponent holding both
  battlefields at 3 points is at 7 two turns later, and then you must clear
  both in one turn. Fight for one battlefield every turn, even at a bad
  trade, rather than building a board in base, but never by tapping out
  (mistake 1).
- **Attack one battlefield at a time** and choose the second attack after
  seeing what the first drew out. Into a face-down card, or an opponent who
  passed with every rune open, send the cheap unit first, or pass focus
  before pumping if your unit wins without the pump. With one attacker and a
  choice, kill their holder before walking onto the empty battlefield: the
  holder keeps scoring.
- **[Ambush] works on both turns.** With the runes open on their turn, the
  unit joins whichever battlefield they attack, after they have committed,
  or comes in as a response to a removal spell; a pump on top still beats
  it, so do it when they are short of runes. On your own attack, move one
  unit in and ambush a second attacker into the showdown: that broke a
  14-Might stack.
- **Use a revealed hand.** If you have seen their hand and nothing in it
  answers, attacking into open runes is safe. It is exact only until their
  next draw.
- **Count the swing turn.** Before you end a turn, ask what the opponent's
  best turn is against the runes you are leaving open. At the start of yours,
  read their rune row: no ready rune and no face-down card means no answer.
- **Trade up with reactions.** A 1-rune answer to a 4-rune play wins games.
  Play on the opponent's tapped-out turns and answer on yours. When Sabotage
  is on the chain, cast the cheap reaction it would take.
- **Remove the unit that carries the plan** (their champion, their engine
  unit) while they are tapped out, even at a small cost. Break a stack that
  multiplies hold points the turn it forms.
- **Save your one stun for the big attacker**, not the small unit they send
  in first to draw it out.
- **Save a doomed unit, or cash it in.** If they will conquer a battlefield
  whatever you do, move your unit home first. Hidden Blade on your own unit
  that is about to die, or is being Charmed away, draws you 2.
- **Use the sideboard on purpose.** After game 1 you know their deck: bring in
  what answers it, cut what did nothing. No change is fine if nothing helps.
- **Pick battlefields for the matchup.** A battlefield helps whoever holds or
  conquers it, the opponent included: bring none that helps them more, and do
  not leave your worst for game 3. Power Nexus's paid point wins games at 7.

## Adding what you learned

When your match ends, write `sim/playtest/playbook/inbox/<your slot>.md`
(create the folder if needed). Do **not** edit this file or any other shared
playbook file: other matches are running, and they would overwrite each other.
The lessons are merged in after each round.

Write at most ten short entries, each one a lesson a future player can act on:

```
## General
- <lesson>. Evidence: game 2 turn 7, <what happened>.

## <My Legend> (my deck)
- <how to play this deck, what to sideboard, which battlefield, mulligans>.

## Against <their Legend>
- <what their deck does and what beats it>.

## Corrections
- <a line in the playbook that was wrong or misleading in my game, and why>.
```

Good entries are specific and say why ("keep 2 runes for Defy when they hold
Hidden Blade; I lost Yi to it on turn 5"). Skip anything already in the
playbook unless your game confirms or contradicts it: then say which.
