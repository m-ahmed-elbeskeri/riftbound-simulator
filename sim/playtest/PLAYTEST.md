# Playing against the bot (and mirror matches)

How an agent (Claude or any other) plays full games of Riftbound against the
bot through the text client, and how to run the **mirror-match test**: the
same deck on both sides, to find the deck the bot comes closest to beating
you with.

## 1. Start the game server

The client talks to the viewer server on port **5288**:

```bash
PORT=5288 npm run viewer:fast        # builds dist/, then serves; leave it running
```

Run it in the background and wait until `curl -s http://127.0.0.1:5288/`
answers. One server handles every game; several games can run side by side.

On Windows, a long session can be cut short by the PC sleeping. Keep it awake
until a log file gains a marker line:

```powershell
powershell -File sim/playtest/keep-awake.ps1 -Log runs/playtest/results.md -Done "ALL DONE"
```

## 2. The client

Always run from the repo root, always with your own slot (one per game in
flight), e.g. `RB_SLOT=a`. Game ids are kept in `runs/playtest/`.

- Start: `RB_SLOT=a node sim/playtest/rb.mjs new "<botSpec>" <seat 0|1> <yourDeck> <botDeck>`
  - `<botSpec>` for the strongest bot:
    `tree:ms=4000,sims=96@value=models/play/value.json;policy=models/play/policy.json`
  - Decks: `yi`, `vex`, `kennen` or `irelia` (see section 4). Seat 0 goes first.
- Look: `RB_SLOT=a node sim/playtest/rb.mjs v` (board, your hand, legal moves)
- Log: `RB_SLOT=a node sim/playtest/rb.mjs log 30`
- Move: `RB_SLOT=a node sim/playtest/rb.mjs m <index>` (several: `m 3 0 end`).
  Indexes renumber after every move; for anything that matters, pick by exact
  label instead, e.g. `m "=cast Defy -> Gust {tap 1, recycle 1}"` (run `v` first).
- End your turn: `m end` (a number never ends the turn). A turn ends only
  with no question open, an empty chain and no showdown; otherwise `m end`
  plays nothing and its ERROR line says what is open and what to send
  instead (with your trigger on the chain: `m "=pass priority"`, then `m end`
  once it is your decision again).
- A word that names no move (a label nothing has, an index past the end of the
  list) plays nothing and stops the command: the board is printed, the last
  line reads `ERROR no move labelled "..."; closest: ...` and the exit code
  is 1. A second copy of a unit renames the first ("Yasuo" becomes
  "Yasuo #1"), so take the label from the closest list and send it again.
  Identical tokens (Gold, Sprite) are numbered in the order they were made
  and keep their number: using "Gold #1" leaves "Gold #2" as it was.
- Your hand lists each card as `Name(cost mMight)[speed]`. `[main]`: only in
  your own main phase, with no showdown and an empty chain (Onslaught, Charm:
  cast them before the move that opens a fight). `[action]`: also in any
  showdown. `[reaction]`: whenever you have priority, the chain and the
  opponent's turn included. `ambush` added: a unit that can also be played as
  a reaction to a battlefield where you have units. Granted keywords count.
- A "yes" that will come to nothing says why: `(can't pay, fizzles)` when its
  cost can't be paid, `(no legal target, fizzles)` when it has nothing to
  choose.
- `wait` passes for you only when passing is your single legal move. When
  that lets an opponent's spell or ability through, the log says what was on
  the chain ("On the chain: ...").

Bot turns take a while (it thinks up to 4 seconds per decision): give `m end`
and passes during the bot's turn a timeout of at least 180000 ms, and if a
call times out, just run `v` again. A plain-text label like `m "Tideturner"`
matches the FIRST move whose label contains it, which may be a different move
(a hide, say): prefer indexes or `=exact label`.

Two moves can share a label when they target different units with the same
name (yours and the bot's, in a mirror). The label does not say whose; the
unit ids in the move do (`p1-...` is seat 0, `p2-...` is seat 1), so check
before you pick.

Rune letters: `c` chaos, `C` calm, `O` order, `b` body, `f` fury, `m` mind;
`*` = exhausted. Costs and the pool use the same letters: `(energy power)`,
e.g. `Defy(1 1C)` costs [1][Calm], `Ride the Wind(2 1c)` costs [2][Chaos].

## 3. Rules you need

- 8 points wins. You score a battlefield when you conquer it (take it in a
  showdown) or hold it (control it at the start of your turn). Each
  battlefield scores at most once per turn per player. The winning point by
  conquest needs every battlefield scored that turn; holding is fine.
- Units move base to battlefield or battlefield to base. Battlefield to
  battlefield needs [Ganking].
- Units played this turn are exhausted and can't move.
- Combat: each side deals its total Might, assigned to enemy units.
- Power costs are paid by recycling runes (they leave the board); energy by
  exhausting them.

Look a card up before relying on it:

```bash
grep -rh -A16 'name: "Card Name"' engine/src/ | grep -E "text:|cost:|might:" | head -3
```

`engine/reference/mechanic-survey.md` lists every place the engine reads a
card approximately.

## 4. Which decks

There are four **proper decks**: **Yi**, **Vex** and **Kennen** (built in) and
**Irelia** (`decks/proper/irelia.json`, a list sent by the user; its
sideboard is kept in the file). Pass them to the client by alias: `yi`,
`vex`, `kennen`, `irelia`. Add new proper decks to `decks/proper/` and give
them an alias in `PROPER_DECK_FILES` (`sim/logs.ts`).

Do **not** use the other built-in lists (`rengar`, `leblanc`, `akali`,
`diana`, `teemo`): they are starter decks, not proper decks. The
`decks/evolved/` lists were mutated from those starters, so they are not
proper decks either, and `decks/custom/` holds a sideboard, not a deck.

## 5. The mirror-match test

Goal: for each proper deck, play it against the bot playing the *same* deck,
and find which deck the bot comes closest to beating you with.

1. **Three games per deck**, so every deck gets the same number. Alternate
   seats: seat 0, seat 1, seat 0. Both sides use the same deck file:

   ```bash
   RB_SLOT=vex1 node sim/playtest/rb.mjs new "<botSpec>" 0 vex vex
   ```

2. **Play every game as well as you can**, to the end. Never concede or coast:
   the test measures the bot against your best play.
3. **Parallelism:** the bot's thinking is capped by wall-clock time, so too
   many games at once starve it of CPU and make it weaker. Run at most
   **3 games at the same time**. One sub-agent per deck, each playing its
   three games one after another; with four decks, run three agents and
   start the fourth when one finishes.
4. **Record each game** as a row in `runs/playtest/results.md` the moment it
   ends: deck, game number, your seat, seed (from the `v` header), winner,
   final score (yours and the bot's), and the model win% the header showed
   for the bot at its best point. After the last game, write `ALL DONE`.
5. **Rank the decks** by how close the bot came:
   1. bot wins (more is closer)
   2. then the smallest average margin (your points minus the bot's)
   3. then the bot's highest model win% reached

Report: the results table, the ranking, the deck the bot is closest with, and
for that deck the bot's best and worst decisions (with turn numbers), plus any
engine or rules bug you suspect (with the log line).

## 6. Matches (best of three, with sideboards)

A Match is three games at most between two people (or two LLMs): first to two
game wins (R486). A deck file may carry a `sideboard` of 10 or fewer Main Deck
cards (Tournament Rules 601.1.c); copy limits count main deck and sideboard
together.

```
node sim/playtest/rb.mjs match new <deckA> <deckB>   # you are side a
node sim/playtest/rb.mjs match join <matchId> b      # the other player
node sim/playtest/rb.mjs match                       # where the match stands, and what it needs from you
node sim/playtest/rb.mjs match wait 900              # block until it needs you
node sim/playtest/rb.mjs match deck                  # your current 40 and sideboard
```

Each game goes through the same steps; `NEEDS:` in the output says which one
you are on.

1. **Sideboard** (not before game 1). `match swap <in> <out>` exchanges one
   sideboard card for one main deck card, by card id; `match champion <id>`
   changes your Chosen Champion; `match reset` undoes this game's swaps. Swaps
   always start from the registered list. `match ready` confirms.
2. **Battlefield.** `match bf <id>`: one of your three, never one that was
   used in a game somebody won (R486.5). Both picks are revealed together.
3. **Turn order.** In game 1 a random player decides; after that the loser of
   the previous game does (Tournament Rules 407). `match first` or `match last`.
4. **Play.** The match prints `GAME ON` and sets this slot's game, so `wait`,
   `m` and `v` work as in a single game. Whoever plays first is `p1`. When the
   game ends, run `match` again: it records the result and opens the next game.

Finished matches are saved to `runs/matches/matches.jsonl`, and each
game to the usual game log.

## 7. Playing the trained network

The play network that `python -m rift.train` trains (plan Phase B) can be the bot:
the spec `net:<checkpoint>`, any file `rift.evaluate --a` accepts. It plays
greedily, as `rift.evaluate --modes greedy` does, with no search.

**With play-time search** (plan B6) the spec is
`net+search:<settings>@<checkpoint>`: `make_agent`'s shape (`kind:args@file`),
with the kind and settings `rift.evaluate --agent` takes
(`python/rift/README.md`, "Play-time search"), and `net+search@<checkpoint>`
for the search's own defaults. Before each decision with a choice it samples
worlds from what its own seat could know (your hand, your deck's order and
facedown cards stay unknown to it) and searches each to the end of your next
turn, so it sees threats a whole turn out that the network alone misses. It is
stronger and slower: see the numbers below.

```bash
# once: Python with torch, and rb_py built as python/rift/README.md says
export RB_PY_DLL=<target dir>/<profile>/rb_py.dll    # optional: see below
PORT=5288 npm run viewer:fast
RB_SLOT=n node sim/playtest/rb.mjs new "net:runs/cloud-results/network.pt" 0 yi vex
RB_SLOT=n node sim/playtest/rb.mjs new "net+search:sims=256,worlds=16@runs/cloud-results/network.pt" 0 yi vex
```

**Which checkpoint.** Today `runs/ppo/b8-2026-11-07/u300.pt`, the run that beat
benchmark-v9 on every deck set (`plan/STATUS.md`, Phase B). Later the cloud job's `network.pt`, which it
pushes to the `cloud-results` branch: fetch that file to
`runs/cloud-results/network.pt` and play `net:runs/cloud-results/network.pt`.
In the browser the main menu shows a "Trained network" tier for each
checkpoint the server finds (`RB_NET_CHECKPOINT`, `runs/cloud-results/network.pt`
and each run's newest `u*.pt` in `runs/ppo/`), and the developer "Play vs bot"
page lists them under Bot. The cloud checkpoint also gets a "Trained network +
search" tier, `net+search:sims=256,worlds=16@runs/cloud-results/network.pt`
(`DEFAULT_SEARCH` in `sim/viewer/netbot.ts`).

- **The first game** waits while the server starts the network's Python process
  (`python/rift/netplay.py`) and loads Torch: about 7 seconds on an idle PC, and
  40 were seen with tests filling the RAM. After that a move takes about 25 ms
  on the CPU. The process stays up 10 minutes after the last
  game ends, so the next game starts at once.
- **With search a move takes longer.** On this PC with the cloud network, a
  decision with a choice at `sims=256,worlds=16` took 1.5 s on average on the
  GPU (median 1.4, 9 in 10 under 2.0) and 2.9 s on the CPU; `sims=512` took
  2.4 s on the GPU and `sims=1024` 4.8 s. A turn of the bot's has several
  decisions, so its turns take several seconds. A searched game runs on the GPU
  when there is one (`--device auto`), the network alone on the CPU, so each
  has a process of its own. `plan/STATUS.md`, B6, "On a live game", has how
  much stronger each setting plays.
- **Battlefields:** with one chosen (the optional last argument of `new`), the
  network presents its own, as it learned to before a single game; at random
  (no argument) both are random (R485.5). You choose who goes first by seat.
- **The mirror.** The network's observation remembers what a state does not
  (recent events, cards seen, how long hidden cards were held), so the server
  plays every move of the game again in Rust (`rb_py.LiveGame`) and checks the
  two engines' state hashes after each. The TypeScript engine is the oracle: on
  the first move they disagree on, the game stops with an ERROR naming the move,
  and both states are in `runs/netplay/` (`npx tsx sim/cli/summary-diff.ts
  <ts.json> <rust.json>`). Report that as an engine bug.
- **Refused:** a checkpoint trained on another observation, card table or
  effect vocabulary is refused when the game starts, with what differs.
- `RB_NET_DEVICE=cuda` (or `cpu`, or `auto`) runs every network game there, `RB_PYTHON` names the Python, and
  `RB_PY_DLL` the build (by default the newest `rb_py.dll` under
  `riftbound-rs/target-shared/` or `riftbound-rs/target/`, profiles `netplay`,
  `ppo-fast`, `fast` and `release`).
- **What the search may know.** Its worlds are drawn from what the bot's seat
  could know: never your hand, your facedown cards, either deck's order or
  what is in your rune deck, as `rb-sim/tests/search_live.rs` checks through
  this very path (`rb_py.LiveGame.search`). Report a move that shows it knew a
  hidden card as a bug.
- Single games only: the match mode (section 6) does not play the network yet.

## Already known: do not report these

- Switcheroo does nothing when both units have equal Might (rule R433.1.c).
- A 0-Might unit needs 1 damage to die (R142.4.b).
- Both players may bring the same battlefield.
- `winner: p1` means seat 0, `p2` means seat 1.
- Units with the Hidden keyword show `hidden` even when face up (display only).
- Score can pass 8 when two holds score together.
- The bot's own card picks show as "chose a card" (private information).
- "Bot" prefix on a log line that resolves your trigger (display only).
- A trigger's "if" right after its condition (Kha'Zix: "if an enemy unit is
  alone here") is checked only as it triggers, not again on resolution
  (R383.2.a.1, whose Sona example says exactly this).
- A unit can survive two combats in one turn: each combat's cleanup heals
  every unit (R466.1.a.1: "Heal all Units"), including units that were not
  in that combat, such as one in base damaged by a spell earlier in the turn.
- Charm's "to base" is offered on an enemy unit at Vilemaw's Lair and then
  does nothing: the choice is legal and the move is ignored on resolution
  (R359.3.e.6, whose example is this battlefield). Pick the "to a
  battlefield" mode there.
- An ability with no [Action] or [Reaction] printed (Bloodharbor Ripper's
  "[1], Exhaust:") can be used only on your own turn with no showdown and no
  chain (R310.1.a), so it is not offered inside a showdown.
- "Ready up to 2 runes" readies them for you: every rune gives the same
  Energy, and Power is paid by recycling a rune whether it is ready or not.
- A battlefield where every unit died (both sides) is left uncontrolled: a
  player with no units there loses control of it (R190.4.c).
- "You may pay [1] to ready me" (Blade Dancer) is offered even while it is
  ready: the trigger still happens (R383), and saying yes just wastes the [1].
- [Hidden] cards can be flipped whenever their owner has priority, including
  while a trigger is on the chain in the other player's Awaken.
- A Power cost recycles exhausted runes of its Domain first. When every rune
  of that Domain is ready, each is tapped before it is recycled, so Punch
  First paid `{tap 2, recycle 2: 2 runes}` leaves 1 Energy in the pool: that
  Energy is free (the rune was leaving anyway), so spend it.
- The opponent's rune row can show every rune ready while their spell is on
  the chain: the runes that paid were recycled, so they left the row (it is
  shorter, and their rune deck count went up), and Energy from tapping them
  first may sit in their pool.
