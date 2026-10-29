# Brief: play a best-of-three Match

You play one side of a best-of-three Riftbound Match against another AI
player. Play to win the Match: think about every decision, in the games and
between them. Your deck, your side (`a` or `b`), the match id, the port and
your slot are in your prompt.

## Before you play

- Repo root: `C:\Users\A\Downloads\riftbound-simulator`. Run every command
  from there, in Bash, with `RB_PORT=<port> RB_SLOT=<your slot>` in front.
- Read `sim/playtest/PLAYTEST.md`: sections 2 and 3 (the client, the rules
  you need), section 6 (Matches) and the "Already known" list. Ignore the
  server-start and bot parts: the match exists and your opponent is an AI.
- **Read `sim/playtest/PLAYBOOK.md` in full.** It is what every earlier match
  taught: the mistakes that lost games and the lines that won. Most losses so
  far were one of its listed mistakes.
- **Read your Legend's file**, `sim/playtest/playbook/<your legend id>.md`, if
  it exists: how your deck has been played, what to sideboard, which
  battlefield to bring.
- Read your deck file, and the text of every card in it and in its sideboard
  (search `engine/src/decks/*.ts` by name). You do not get the opponent's
  list; you learn their deck by playing.
- First command: `node sim/playtest/rb.mjs match join <matchId> <side>`.
- Once you see the opponent's Legend on the board, read the
  **"Playing against it"** section of its playbook file, if it has one. Both
  players may do this. Do not read the rest of their file.

## The loop

Repeat until the match prints a winner:

1. `node sim/playtest/rb.mjs match wait 900` (Bash timeout 960000 ms). Read
   `NEEDS:`.
2. **Sideboard** (games 2 and 3): `match deck` shows your 40 and sideboard.
   Swap with `match swap <in id> <out id>`, one for one; `match ready` when
   done. Sideboard for what you saw: answers to the cards that beat you, out
   with cards that did nothing in this matchup. No change is a fine answer if
   nothing in the sideboard helps.
3. **Battlefield:** `match bf <id>`. Each can be used in one game you or the
   opponent won, so think about which you want for game 3 too. A battlefield
   helps whoever holds or conquers it, so pick for the matchup.
4. **Turn order** (only if it is your choice): `match first` or `match last`.
   The second player channels an extra rune on their first turn; the playbook
   says what that has been worth.
5. **Play the game:** when you see `GAME ON`, use
   `node sim/playtest/rb.mjs wait 900` to block until it is your decision,
   `m <index or "=exact label">` to move, `m end` to end your turn. Prefer
   `=exact label`; indexes renumber after each move. Loop until the board
   shows a winner, then go back to step 1.

Before you end each turn, run the playbook's check: what is the opponent's
best turn against the runes and units I am leaving?

**Other matches run at the same time and share your scratch folder.** If you
write a helper script or any temporary file, put your slot name in its
filename (for example `rb-<your slot>.sh`), and always pass `RB_PORT` and
`RB_SLOT` explicitly on the command line. A script named `g.sh` was
overwritten by another match's player and sent moves to the wrong game.

Fair play: read only your own slot files, never call `/api/debug/sessions`,
never try to see the opponent's hand or list.

## When the match ends

**First, write your lessons file**:
`sim/playtest/playbook/inbox/<your slot>.md`, in the format at the end of
`PLAYBOOK.md`. At most ten entries, each one something a future player can
act on, with the game and turn it came from. Include a "Corrections" entry
for any playbook advice that was wrong or misleading in your match. Write
only that file: never edit `PLAYBOOK.md` or a Legend's playbook file
yourself.

Then send back this report:

1. Match result and each game's result: score, turns, who went first, the
   battlefields.
2. Your sideboard changes each game and why; your battlefield and turn-order
   choices and why.
3. The 3-5 moments that decided the match.
4. What the opponent's deck does, what beat you or what you beat it with.
5. Which playbook mistakes you made (by number) and which advice you used.
6. How strong your deck felt, and concrete changes (main and sideboard) for
   this matchup.
7. Any engine bug or rules oddity (game, turn, what happened). Check the card
   text first.
