# Riftbound Simulator

Self-play, AI agents, a self-improving evaluator, and deck evolution for the
Riftbound TCG, with logs that let you read back the interesting games.

> Riftbound Simulator was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games.
> Riot Games does not endorse or sponsor this project.

This is a free, non-commercial fan project. Riftbound, its card names, card text, rules text and art belong to
Riot Games; `engine/reference/` keeps copies of the card data and rules as the reference the engine is checked
against, and the viewer loads card images from Riot's own servers. If Riot asks for any of it to be removed, it
will be.

It is built on the rules engine from
[nwc232/RiftboundPlayer](https://github.com/nwc232/RiftboundPlayer) (MIT),
vendored in `engine/` with one one-word patch (see `engine/VENDORED.md`).
That engine was the strongest open-source option found (Sept 2026): it follows
the official Core Rules closely, including priority, the chain, showdowns,
combat, triggers and layers, and has 1,341 passing tests. See **Choosing the
engine** below for the alternatives.

## Quick start

Needs Node 22+.

```bash
npm install --legacy-peer-deps
npm test                    # simulator tests (the engine's own suite: npm run test:engine)
npm run cards               # what the deck search can build with
npm run bench               # speed check

# One game, narrated move by move, with each mover's win estimate
npm run play -- --a vex --b akali --agents greedy,mcts:iters=48 --out runs/game.md

# Agent vs agent, seats and decks balanced
npm run arena -- --a mcts:iters=32 --b greedy --games 40

# Round-robin between decks (stock names, .json paths, or a folder of them)
npm run gauntlet -- --decks vex,rengar,leblanc,akali,diana,decks/evolved --games 40

# Improve the evaluator all agents share (self-play -> fit -> arena -> promote)
npm run train -- --iters 5 --games 600 --arena 300

# "What should I change?" — tries every legal single-card swap / rune split / battlefield,
# spends games on the promising ones, confirms, and can climb N steps
npm run coach -- --deck decks/evolved/vex-best.json --climb 3

# Search for the best list under a legend
npm run evolve -- --legend akali --pop 16 --gens 12 --games 6

# Mine logged games for card impact, big plays and full play-by-plays
npm run insights -- runs/<run-folder>

# Watch it all in the browser: http://localhost:5174
npm run viewer
```

## Visualiser

`npm run viewer` starts a local web app on http://localhost:5174 (`PORT=` to change it).

- **Runs:** every folder in `runs/`.
  - **Evolution runs:** a chart of best and mean win rate per generation, with every candidate plotted as a dot, and how each generation's best was made.
  - **Training runs:** each round's head-to-head win rate and accuracy.
  - **Every run:** its report, its highlights, and a list of its games (most eventful first).
  - An open run page refreshes itself while the run is still being written, so you can watch an evolution in progress.
- **Replay:** click any game to step through it on a board.
  - Both hands, runes coloured by domain, units with their current might and damage (tilted when exhausted), battlefield control, the chain, and showdowns.
  - The engine's event text for each move.
  - The move list, with each mover's win-chance swing.
  - A p1 win-chance line you can click to jump to any point.
  - Controls: Play/Pause, arrow keys, "next turn", and "next big play".
- **Watch bots:** pick two decks (stock, evolved or coached) and two agents; the game runs on a worker thread and opens as a replay. The game is saved to `runs/live/`.
- **Play vs bot:** a full-screen game client in a League-client style. The board scales to fill your window.
  - Bots: greedy, search, random, or **oracle**, which cheats: it sees your hand and both decks.
  - **Drag a card** from your hand onto a battlefield or your base to play it, drag a unit to move it, or drag a spell onto a unit to target it. Or **click** a glowing card for a menu of just that card's options (e.g. "Play at base", "Hide face-down at …", "Cast → target").
  - Decisions (mulligan, "use this ability?", targets) open as dialogs that say which ability is asking. For the mulligan, click the cards to redraw, click again to keep, then confirm.
  - **The chain** appears centre stage. Items run left to right with "responds to" arrows, each showing whose it is, its type and its targets; the top item is marked RESOLVES NEXT. The priority holder is shown, and the big button becomes PASS · RESOLVE.
  - Bot plays pop up as notifications. The game log is a slide-out drawer, and Coach is an optional corner box.
  - The bot takes its turns automatically, and you're only asked when you have a real choice (auto-pass is optional).
  - The bot's hand is shown as card backs.
  - Click a card in your hand or on the board to see what you can do with it.
  - Coach hints (optional) show the model's win chance after each of your options and mark the best with ★.
  - Your games are saved to `runs/human/` for replay.
- **The table:** replays and live games share the same game board.
  - **Each side:** a framed play-mat with your legend and chosen champion; a diamond score track; your runes as real rune cards, turned sideways when tapped, with the rune pool shown as energy and domain-power pips.
  - **Units:** turned fully sideways when exhausted, and dropping onto the board with a short animation when played.
  - **Card overlays:** only what the art can't show — might that differs from printed (green gem up, red gem down), damage, buffs and stuns, and keywords granted by an effect.
  - **Piles:** deck, trash and rune-deck piles. Click the deck to see what's left in it (your own only), or the trash to browse it.
  - **Hands:** yours fanned along the bottom and zooming on hover; the opponent's as a fan of card backs.
  - **Board:** battlefields drawn with their own art and a glow in the controller's colour; the chain as a stack of cards; the current phase highlighted; a glowing END TURN / PASS button.
- **Hover any card** (in hand, on the board, battlefields, legends, chain items or move buttons) for the full image plus a panel with its type, cost, might (current and printed), keywords with plain-English reminders, full rules text, and live state.
- **Card images:** everywhere, from the official card gallery's CDN (the URL map is in `engine/src/ui/card-art.ts`). Hover any card for a full-size view.

Only games logged as full records can be replayed. That covers gauntlets, the evolution final re-test, live games, and `play --out`. The thousands of fitness games inside an evolution are kept as summaries.

Every command writes to `runs/<name>/`: a `report.md`, a `highlights.md`, and
`games.jsonl` with every game (seed + both decks + every engine action, so each
game replays exactly).

## How it fits together

```
engine/          rules engine (vendored, MIT) — pure applyAction(state, action)
sim/
  cards.ts       the 94 engine-runnable cards; domain identity + champion rules
  deck.ts        DeckSpec (plain JSON), validation, random decks, mutate/crossover
  setup.ts       seeded 1v1 setup for any two decks
  moves.ts       legal moves for agents, with automatic rune payment
  features.ts    36-number board summary from one seat's view
  value.ts       logistic P(win) model: load / save / fit
  agents/        random, greedy, determinized Monte Carlo search (mcts)
  game.ts        runs a game, records moves, win-estimate swings, highlights; narrate()
  pool.ts        worker-thread pool (defaults to cores-2, max 12; WORKERS=n to change)
  logs.ts        run folders, card stats, highlight reports
  cli/           play, gauntlet, train, evolve, insights, bench, cards
  bridge/        JSON-lines env server for Python
  viewer/        local web visualiser (server.ts, frames.ts, index.html)
python/          Gym-style wrapper + a tiny REINFORCE example (stdlib only)
models/          value.json (the current evaluator), older versions, candidate
decks/evolved/   best lists found by `evolve`; each becomes an opponent for later runs
```

### Moves and rune payment

The engine makes you exhaust or recycle runes into a pool and then pay, one
action at a time. Offered raw, rune taps are half of every move list, so
`moves.ts` hides them. Any play that becomes affordable after tapping is
offered as a single move that carries the cheapest payment in front of it:
fewest runes exhausted, and recycling (which costs you the rune) only when
Power is needed. The engine still checks every move, so it stays the only
judge of what's legal. This also made random play about 2.3x faster.

### Agents

| Spec | What it does | Speed (1 core) |
|---|---|---|
| `random` | uniform, but rarely passes when it could act | ~4 games/s |
| `greedy` | tries every move, lets the chain and showdown resolve, picks the best by the value model | ~2 games/s |
| `greedy:temp=0.05` | same, picks by softmax so self-play games vary | ~2 games/s |
| `oracle` | **cheats**: the same search, but on the true state — it sees every hand and both decks in their real order, so its look-ahead knows exactly what everyone draws. Pick it in *Play vs bot* for a brutal opponent | ~2s per real decision |
| `mcts:iters=48,depth=2,ms=1500,width=6` | re-deals hidden cards, plays a candidate, rolls both sides forward `depth` turn changes, and scores the result. UCB1 at the root over the top `width` greedy candidates, capped at `ms` per decision. Obvious decisions (a clear favourite, or only yes/no answers) skip the search | about 1.5s per real decision |

Append `@path/to/model.json` to give one agent a different evaluator, e.g.
`greedy@models/candidate.json`.

What agents can see: the evaluator only reads public information (counts of
hands and decks, never their contents). The search re-deals the opponent's
hand and deck from their known list every iteration, and shuffles its own
deck, so it doesn't peek. One small leak remains: when greedy resolves its own
spell to judge it, a "draw" inside that spell really happens in the look-ahead.

### Learning loop

`npm run train` repeats four steps:

1. Self-play with the current model.
2. Log one position per player per turn, labelled with who won.
3. Refit the logistic model on a rolling buffer of those positions.
4. Play the refit model against the current one. It's promoted only if it wins at least 53% (`--promote`).

Old versions are kept as `models/value.vN.json`. Every agent in every command
picks up `models/value.json`, so better evaluation means better self-play,
better deck-search fitness, and better training data on the next round.

### Deck evolution

`npm run evolve` runs a genetic algorithm under one legend. Every deck it
generates is legal: it respects domain identity, the champion-tag link, the
signature cap, 3 copies per name, Unique, 12 runes, and 3 battlefields.

- **Starting population:** the stock list, mutations of it, and random lists.
- **Edits:** swap 1 to 3 cards, shift the rune split, change a battlefield, change the champion, or cross two parents over.
- **Fair comparison:** every deck in a generation plays the same field on the same seeds, so decks are compared on identical draws.
- **Surviving on luck:** the best decks carry their record into the next generation and keep adding games, so a lucky streak washes out.
- **Final check:** the top 4 are re-tested on fresh seeds before a winner is named.

It writes:

- `decks/evolved/<legend>-best.json`, which joins the opponent field for later runs, so the search co-evolves.
- `report.md`: the win curve, the champion's changes from the stock list, its record against each opponent, and which single-card edits tended to help.
- `candidates.jsonl`: the full lineage.

### Logs and "cool plays"

Every recorded move stores the mover's estimated win chance before and after.
Games are tagged automatically:

- `comeback`: won from 3 or more points behind
- `bigTurn`: 3 or more points in one turn
- `deepChain`: the chain reached 3 or more deep
- `swing`: one decision raised the mover's own estimate by 30 or more points, with at least 3 options on offer
- `lastStand`: won while the opponent was one point away
- `stall`: the game hit the move limit with no winner

`highlights.md` lists the swings and gives full play-by-plays of the most
eventful games. `insights` adds per-card "impact" (win rate when played minus
win rate when drawn but not played, like 17lands' GIH WR) and the cards whose
plays shift win estimates most.

### Python / neural nets

`python/riftbound_env.py` runs `sim/bridge/server.ts` and speaks JSON lines.
Each observation holds:

- a board feature vector
- one feature row per legal move (the position after that move settles, plus the move type)

A policy scores rows and picks one, so there's no fixed-size action table to
design. The opponent is any built-in agent. `python/example_linear_policy.py`
is a stdlib-only REINFORCE loop that shows the plumbing; swap in PyTorch and
PPO to go further.

## Limits — read before trusting a result

- **Card pool.** Every card from all six sets (Origins to Radiance) is
  authored: 1,085 cards (58 legends, 74 battlefields, 550 units, 271 spells,
  132 gear; `npm run cards` prints the current count), about 300 legal
  main-deck cards per legend. Progress and checks are in
  `runs/card-todo/STATUS.md`. Each new card authored in `engine/src/decks/*.ts`
  becomes available to the search automatically. `engine/reference/` has the
  full card JSON and the rules to author against.
- **Engine gaps.** Some rules are still missing upstream, listed in
  `engine/reference/mechanic-survey.md` and `engine/reference/ROADMAP.md`.
  A deck that "wins" by leaning on a gap is a finding about the engine, not
  the game. The play-by-plays are the way to spot that.
- **Agent strength.** Deck results are only as good as the pilots. Greedy
  plays one move ahead and assumes the opponent won't respond to a spell or
  attack. A deck that wins under greedy pilots may do so by punishing that.
  For conclusions you care about, confirm with `mcts` pilots
  (`--agents mcts:iters=32`), which is slower but sees replies coming.
- **Evaluator.** The original linear model over 36 features predicts the
  winner of a logged position about 70% of the time. `npm run train -- --model mlp`
  trains a small neural network over 49 features instead (`sim/nn.ts`, no
  dependencies). It's the easy thing to upgrade:
  richer features in `features.ts`, or a network through the Python bridge.
- **Noise.** With 100 games, a win rate is about ±10 percentage points. Every
  report shows 95% intervals, so read those, not just the headline number.

## Choosing the engine

Candidates reviewed in September 2026:

- **[nwc232/RiftboundPlayer](https://github.com/nwc232/RiftboundPlayer)** (TypeScript, MIT) — **used**.
  - Most faithful rules: chain, showdowns, layers, triggers.
  - 1,341 tests; pure and replayable.
  - No ML tooling, so this repo adds it.
- **[chorlick/alpharune](https://github.com/chorlick/alpharune)** (C++, OpenSpiel):
  - ~787 cards, MCTS/ISMCTS, OpenSpiel integration.
  - **No license** ("TBD"), so it can't be reused without the author's permission.
  - About 41% of its cards had gaps in its own May 2026 audit.
  - Linux and Boost build.
- **[Sean-Osman/Riftbound-Gym](https://github.com/Sean-Osman/Riftbound-Gym)** (Python):
  - Good Gym environment and PPO.
  - Only the Kai'Sa mirror (~18 cards).
  - No license.
- **[gabezmcmillan/riftbound-ai](https://github.com/gabezmcmillan/riftbound-ai)** (Python):
  - MCTS and PPO.
  - No chain or reactions.
  - About 33 cards.
  - No license.
- **[TheCardGoat/tcg-engines](https://github.com/TheCardGoat/tcg-engines):** Riftbound there is card data only, with no rules engine yet.

## License

The simulator code is yours to license. The vendored engine in `engine/` is MIT
© 2026 Nicholas Waterhouse-Currie (`engine/LICENSE`). Riftbound and its card
names and text belong to Riot Games. This is an unofficial fan project.
