# Observations (plan B2, B3)

What the play network reads. Written for whoever builds the PPO trainer (B5) and
the match layer (B8).

| Where | What |
|---|---|
| `decks/pool/manifest.json`, `rb-sim/src/deck_pool.rs`, `bin/rb-deck-pool.rs` | the deck pool (B1) |
| `rb-sim/src/obs/mod.rs` | the tables, and `encode`: one decision for one seat |
| `rb-sim/src/obs/cards.rs` | the static card table and the effect encoding |
| `rb-sim/src/obs/memory.rs` | `ObsMemory`: the last events, how long cards were held, what was seen go to a hand; which events are private |
| `rb-sim/src/obs/after.rs`, `python/rift/after.py` | where each legal move leads: the view it is played on, the arrays, and how the network reads them |
| `rb-sim/src/obs/matched.rs` | the match layer: `match`, `sideboard`, `seen`, and the arrays of a decision between games |
| `rb-py/src/obs.rs`, `rb-py/src/lib.rs` | NumPy arrays filled from the worker threads |
| `python/rift/` | `net.py` the network, `env.py` loading and tensors, `smoke.py`, `bench.py`, `check.py` |
| `rb-sim/tests/obs.rs`, `obs_hidden.rs`, `deck_pool.rs` | the checks |

## The deck pool

`VecEnv(n, decks="pool")` draws both seats' lists from `train`, mirrors included;
`decks="exam"` from `exam`, which is exactly `decks/exam`; `decks="heldout"` from `heldout`.
Every list went through `validate_spec`, and `deck_pool::load` refuses the manifest if
one in those three stops passing.

`train` holds 92 lists from `decks/tournament` (`decks/tournament/README.md`: events,
tiers, the coverage table and how to add a tournament): 82 Radiance-format tournament
lists, 54 of them placed well enough to speak for the field (`field`), and 10 community
lists, for Legends with no such list and for the meta's top Legends. All 58 Legends have one: `legendsMissing` is empty.
Each entry says `legend`, `hasSideboard`, `sideboardCards`, `tier` and `legendLists`, how
many `train` lists play that Legend. The field's duplicates stay as they are (Riven has
22 lists and 52 Legends have one).

**Sampling.** `VecEnv` and `MatchEnv` take `deck_sampling`: `lists` (the default there) draws a
list evenly, `legends` a Legend evenly and then one of its lists, which is a weight of
`1 / legendLists`, and `mix` the second with chance `legend_share`, for each seat on its own. The
trainer's default is `mix` at 50% (`env.deck_sampling`): a seat is then Riven about 13% of the time
and not 24%, and any given one of the rare Legends about 1.4% and not 1.1%. It counts lists per
Legend in the list it is given, which on `pool` is the manifest's `legendLists`, and a test says so.
Where every Legend has one list the draw is the old one, seed for seed. Evaluation stays `lists`.
`random_share` (the trainer's `env.deck_sampling.random`, 0 by default) deals a seat the random legal
deck `decks="random"` would deal it instead, with that chance, drawn from a stream of its own
(`rb_sim::deals`): the other seat keeps the list it would have had, and at 0 nothing more is drawn, so
a seed deals what it always dealt. A random deck has no sideboard, so in `MatchEnv` its side is never
asked to sideboard. `info` and every finished game's row say which seats had one (`random_decks`).
`builder_share` (the trainer's `env.deck_sampling.builder`, 0 by default, plan C7b) gives one seat of that
share of the games, either one, a deck of the learned deck builder, drawn evenly from the list `set_built`
last gave; the other seat keeps what it would have had (`rb_sim::deals::Built`, a stream of its own). That
list changes between updates, so `built_slots` lists each game's built deck and `restore(games, built=...)`
deals it again. With a share of 0, or no list yet, nothing is drawn. `info` and every finished row say
each seat's built deck id, -1 for none (`built`).

`heldout` holds 13 real lists the network never trains on (about one in eight, fixed by a
seed in `rb-deck-pool`): spread a Legend at a time, never a Legend's only list, never more
than half of a Legend's, never one with a twin in `train`. `archive` holds the older lists
(`decks/meta`, `decks/proper`, the Piltover Archive Yasuo lists): nothing samples it. The proper decks
stay named deck sets for playtests by their aliases. Left out, listed in `skipped` with the reason:
`decks/evolved`, the LLM-tuned `decks/yasuo/yasuo-v*`, `decks/custom`, and files that
are the same list as another. `illegal` is empty today: a list that fails would be
written there with its errors, and `rb-deck-pool` prints it.

**The exam set is three random legal decks, not tournament lists** (`sim/cli/exam-decks.ts`).
It stays that way because changing `decks/exam` restarts the gate's comparison; `heldout`
is the real-list check.

After changing a list: `cargo run -p rb-sim --bin rb-deck-pool --profile <yours> -- <repository root>`.
`tests/deck_pool.rs` fails if a manifest entry and its source file disagree.

## Using it

```python
import torch
from rift.env import load_rb_py, observation_tensors
from rift.net import NetConfig, RiftNet

rb_py = load_rb_py("<target dir>/<profile>/rb_py.dll")      # or set RB_PY_DLL
net = RiftNet(rb_py.obs_schema(), rb_py.card_table(), NetConfig.preset("default")).cuda()
env = rb_py.VecEnv(1024, seed=1, decks="pool", threads=8)

obs = env.observe()                                  # dict of arrays, first dimension the games
games = obs["awaiting"].nonzero()[0]                 # normally all of them
t = observation_tensors(obs, "cuda", games)          # copies: env overwrites obs next call
policy, value = net.act(t, chunk=256)                # policy (B, A) logits, -inf where illegal
picks = torch.distributions.Categorical(logits=policy.float()).sample()
finished = env.step(dict(zip(games.tolist(), picks.tolist())))   # dicts with winner, reason, ...
```

- **`observe()` returns the same arrays every call, overwritten.** Copy what you keep.
- **An action row is a move index.** Row `i` of `action` is `env.moves(g)[i]`, in
  `legalMoves` order, and `env.step` takes that index. Rows past `ACTION_CAP` are not
  offered (see below).
- **`obs["actor"]`** is 0 or 1, the seat deciding in each game, for a league where a
  snapshot plays one seat. Tokens are relative to that seat: `mine`, player row 0 is them.
- **A finished game is dealt again inside `step`**, and its `ObsMemory` starts fresh, so
  a slot's next `observe` is a new game. `step`'s return says which slots finished.
- **`env.labels()`** gives targets for the auxiliary heads, as fresh arrays. **Never
  inputs.** `hidden_truth (B, HIDDEN_CAP)`: what each hidden row really is, as a table
  row. `opp_deck (B, 40, 2)`: the opponent's list as (table row, copies). `last_move
  (B, 3)`: (seat + 1, verb, card row) of each game's last move, the target of the
  opponent's-next-action head when the seat changes. Read them before stepping.
- **`rb_py.obs_schema()`** names everything: tables, columns, enums, vocabularies. Index
  columns by name. Do not hard-code numbers.

## The arrays

Every table is `int16 (games, capacity, columns)`, with a `<name>_mask` `bool (games,
capacity)`. Rows fill from the top with no holes. Everything is relative to the deciding
seat. The whole observation is **15.7 KB per game** as allocated, and about **2.1 KB in
use** on average.

| Table | Rows | Per plan B3 | Mean rows in use |
|---|---|---|---|
| `deck` | 40 | Your decklist: `copies_total`, `copies_in_deck`, `copies_in_hand` | 18 |
| `card` | 96 | Every card you can see, by `zone`: hand, base, battlefield, trash (newest 24 per side), banished (newest 8 per side), chain, revealed, facedown (your own, or both while `see_facedown`) | 21 |
| `hidden` | 24 | Opponent's unseen hand cards, oldest first, then their facedown cards: `zone`, `slot`, `turns_held`, nothing else | 3.3 |
| `battlefield` | 4 | Identity, controller, owner, contested, showdown, who scored, might, units, facedown counts | 2 |
| `legend` | 8 | Each Legend, Neeko's added ones included: exhausted, empowered, `used_this_turn` | 2 |
| `champion` | 2 | A chosen champion while it is in the Champion Zone | 0.9 |
| `ability` | 12 | Abilities on the chain, triggered and activated (R377.3): source, controller, targets, plus `ability_effect (games, 12, 48)`, which reads `kind=triggered` or `kind=activated`. An activated one has `costs_paid` 1 and `optional_answered` 0: its choices and costs were made as it was activated | 0.4 before activated abilities used the chain |
| `gained` | 8 | An ability a permanent has that it does not print: its row, plus `gained_effect (games, 8, 48)` | 0.7 |
| `player` | 2 | You, then them: score, runes by domain, pool, deck and hand sizes, counters | 2 |
| `opp_legend` | 1 | Their Legend, and how much of their list has shown; the network adds its archetype guess | 1 |
| `game` | 1 | Turn, phase, chain depth, showdown, the pending prompt, and how much was cut | 1 |
| `event` | 16 | Newest first: kind, player, two cards, amount, slot, age | 16 |
| `match` | 1 | **Masked out outside `MatchEnv`.** Game number, wins, who went first, battlefields | 0 |
| `sideboard` | 10 | **The same.** Your registered sideboard, copies still in it and in the current list | 0 |
| `seen` | 32 | **The same.** Opponent cards revealed in earlier games | 0 |
| `action` | 96 | One per legal move | 3.8 |
| `after` | 96 | **Empty unless asked for.** Where each legal move leads, row for row with `action` | 3.8 |
| `after_now` | 1 | **Empty unless asked for.** The same columns for the position now | 0.55 |
| `after_card` | 240 | **Empty unless asked for.** The cards a move changes, each naming its `action_row` | 8.7, in the old bot's games, where `action` is 5.1 |

**Column kinds, by name.** `*_idx` is a row of the static table: 0 nothing, 1 hidden, 2
unknown, 3 on a card. `*_ref` is a pointer: a token's place in `card`, `hidden`,
`battlefield`, `legend`, `champion` laid end to end, -1 for nothing. Slots are 0-based on
`card` and `battlefield`, 1-based (0 is none) on `action.dest_slot`, `event.slot`,
`game.showdown_slot`. `keyword_lo`, `keyword_hi` are the two halves of a bit mask in
`schema["keywords"]` order, current on the board and printed elsewhere. Relations
(`controller`, `owner`, `contested_by`, `attacker`) are 0 nobody, 1 you, 2 them.

**An action token** is `verb` (`schema["verbs"]`; the last five are reserved for B8),
source, destination, targets, the payment summary (`pay_tap`, `pay_recycle` and its
domain mask, optional costs, repeats, X, cost choices), `mode`, `perform` for yes or no,
`legal_pos` for where a decision's answer stands in the prompt's list. Rune payment is
automatic, as the plan says: tapping is part of the move, never a move.

**Caps and what overflows.** `game.cards_cut`, `hidden_cut`, `actions_cut`,
`abilities_cut`, `gained_cut` say so per game. Over 6,628 decisions of random play
(`tests/obs.rs`) the most rows seen were 66 cards, 8 hidden, 6 abilities, 7 gained. **The
most moves were 230, and 5 decisions in 6,628 had over 96.** Those moves past 96 are not
offered to the network; a decision that loses its best option there loses it silently
except for `actions_cut`. Raising `ACTION_CAP` costs 68 bytes per row per game. `card`
overflows the oldest trash first.

## After-state

`VecEnv(n, after=True)` or a shard logged with `after` fills three tables, for a network with
`after_state: true`. It costs playing time (`plan/STATUS.md`, "After-state inputs"), so the tables stay
empty otherwise, and a network that reads them refuses an environment that does not fill them.

**The rule: no move is resolved on the real state.** A next state computed there knows what the seat
does not: it draws the true top card and reveals the true deck order. `after::public_view` makes every
card the seat cannot read a blank, under its own id and in its own place: both main decks, both rune
decks (order and contents: which of your list comes next is not known), their hand, their facedown cards,
the legends they chose. What it has been shown stays named: a reveal, its own prompt's options, a
card it saw go to their hand, a chain item's source, facedown cards while Scuttle Crab lets it look.
Moves are then played on the view, so the result depends on nothing else, and the engine holds no random
stream past the deal that a move could read ahead on.

- A card a move draws is a blank in hand: `hand_unknown`. It costs too much to count as `affordable`, and
  is neither a unit nor a spell.
- **An effect that asks what is in a deck finds blanks.** "Reveal the top card; if it is a unit..." reads
  no, and a search finds nothing. The arrays understate such a card, and the action token still names it.
- A blank has no abilities, so their hand and facedown cards do nothing on their own, and nobody responds.
- A move the view refuses or panics on reads `resolved` 0 and all zeros: a move can name a card that is a
  blank here. Nothing is said about that move, and that it was refused is public too.
- One legal move is not looked into: its row is all zeros, because nobody asks.

**Settling is the old bot's** (`settle.rs`): after the move, chain and showdown resolve as if nobody
responds, stopping at a prompt or a winner. `wins_next` and `loses_next` are before settling, `wins` and
`loses` after.

**`after` columns:** `resolved`; what the position is (`pending_kind`, `pending_mine`, `turn_mine`, `phase`,
`chain_depth`, `showdown`, `showdown_slot`, `priority_mine`); both seats' points, hands, decks, trash, runes;
my ready runes by domain and my pool; `left_*`, units and Might that left the board; `cards_cut`; for each
of four battlefields `bf<i>_*`: who controls it, who contests it, showdown, scored, units, ready units,
facedown cards, and Might both **at rest** (this turn's effects worn off, as the old features judge it) and
**live**; and `f_*`, **the old bot's 59 features themselves**, computed by `features.rs` on the settled view, as
`round(x * 512)`. `after_now` is the same columns on the view now, so the network reads each as a difference too.

**`after_card` columns:** `action_row`, `card_idx`, `card_ref` into the board's tokens, `mine`, `zone_from`,
`zone_to`, `slot_to`, `might`, `might_delta`, `damage`, `exhausted`, `stunned`, the keywords. A row for each
visible card the move changes: what left the board first, 12 at most per move and 240 per decision, and
`cards_cut` says when some did not fit. A blank that turns up reads as `CARD_UNKNOWN`.

**The network** (`rift/after.py`, `NetConfig.after_state`): the numbers and their differences through a
small network, the changed cards as tokens summed over their action, both added to the action's token before
it attends to the board, and read again by the policy head. Value and auxiliary heads do not read it. **Why not a
full set of after-state tokens per move:** a decision's board is about 70 tokens and has 3.8 moves on average, so
that is one more body pass per move, about 5x the network's cost, and this PC trains on a time budget. The
vector holds all the old bot reads and the card list holds what it does not, what changes and to which card. The rest
of the position is the same as now, and the board's tokens are in view of the action already.

**Memory:** these tables take the arrays from 15.7 KB to 54 KB a game as allocated, on or off. On, they add about
2.1 KB a decision in use.

**What a checkpoint's identity says:** the schema changed, so every checkpoint from before this is refused.

**Activated abilities on the chain (2026-11-02)** need no new row or column, since the `ability` table already holds what they are. One event kind was added, `AbilityResolved` (`amount` is the Energy paid), appended so the older numbers keep their meaning. It is in `schema["events"]`, so every checkpoint from before it is refused, and in `obs_fingerprint`, so older BC shards are too: all of them learned a game where an activated ability could not be answered.

## Between games: `MatchEnv.observe()`

`MatchEnv(n, seed, decks, bo3_share, threads, max_steps, after, side_steps, deck_sampling, legend_share, random_share)`
fills the same arrays as `VecEnv`, plus `kind` per slot: 0 a game decision, 1 sideboard, 2 battlefield, 3
turn order, -1 nothing. **`actor` is the side (a or b), not the seat**: who is `p1` changes from game to
game, and a controller plays one side for a whole episode. `labels()` too: `last_move` names a side.

**In a game of a best-of-three** the arrays are `encode`'s with `match`, `sideboard` and `seen` filled. In a
single game's own decisions these are absent, exactly as `VecEnv` has them, so a network reads a game the
same way in either environment and `rift.evaluate` needs no second form.

**A decision between games** has no game state, so these tables say what there is. The network reads
them with the same readers, and the action token's `verb` is the kind of decision:

| Table | Between games |
|---|---|
| `deck` | The list as it stands with this game's plan: `copies_total` and `copies_in_deck` the same, none in hand. A card taken out is gone from here, and cannot come back (`port/SIM.md`) |
| `legend`, `player` | You and them, `mine` only |
| `opp_legend` | Their Legend, and the copies shown in earlier games by type |
| `champion` | Your champion as it stands; theirs as of the last game, if there has been one (it was in the Champion Zone, and may have changed since) |
| `battlefield` | Your legal ones, `owner` 1. At the turn order, the two presented, `owner` 1 and 2 |
| `game` | `pending_a`: 1 sideboard, 2 battlefield, 3 turn order; `n_moves`, `actions_cut`. Nothing else |
| `action` | `presentBattlefield`: `source_idx` the battlefield, `source_ref` and `dest_slot` its token. `orderFirst`, `orderSecond`: nothing else. `sideDone`. `sideSwap`: `source_idx` the card coming in, `target_idx0` what goes out, `target_idx1` a new champion if it takes out the last copy, or `mode` 1 with `target_idx1` for the champion alone |
| `after` | A row per action, all zeros, so `resolved` 0: where a match decision leads is the game |

**`match`:**

| Column | What |
|---|---|
| `game_number` | **0 in a single game**, whose battlefield and order are the same questions with no match behind them; 1 to 3 otherwise |
| `wins_me`, `wins_opp` | Games won |
| `g1_first`, `g1_winner`, `g2_first`, `g2_winner` | 0 not played, 1 you, 2 them |
| `my_bf0` to `2`, `my_bf_legal` | Your three, by table row, and a bit each for what R488.5 leaves |
| `opp_bf0` to `2`, `opp_bf_legal` | **Only what they have shown**, oldest first, this game's once both are in; a bit each for what they may still present, which is none of an earlier game's |
| `i_choose_order` | 407.1, 407.2, 407.4 |

`sideboard` (best-of-three only): each registered card, `copies_in_side` still there, `copies_in_main` in the
current list. `seen`: a row per card they have shown, newest first, `game_number` the latest game it showed
in, `copies` the most in any one game. **Their three battlefields are not listed until presented:** R488.4.a
has them in the deck and R488.5 has the others set aside, and `Match::view` does not show them either. An
earlier version of the network's comments assumed they were known.

**A sideboard question in two steps** (`side_steps=True`, what training uses): first `done`, a card to bring
in, or a champion alone; then what goes out for that card. A list of 10 and 25 has 250 exchanges flat, past
the 96 action rows, and every exchange has a row at one step or the other: at most 11 + 1 rows, then about
25. `tests/bo3.rs` holds that the two steps offer exactly the flat list on every list of the pool, and all 10
can come in. Without it, `moves` and `step` are the flat list, as the fixture has them, and only the first 96
are offered to a network.

**`side_done_bias`** (`net.py`): 3.0 on `sideDone`'s logit, a parameter. A network offered 10 cards and "done" with
nothing learned about either would bring in random cards for random cards in nearly every game 2. With it, an
untrained network says done about two times in three at each step. It can learn away from it.

**How the network scores a match decision's options** (`net.py`, 2026-11-09). The arrays are read as above; what
can differ is the head. By default the shared policy head scores them, as it scores game moves. Two `NetConfig`
options act on the match rows alone, told apart by the action's `verb` (`MATCH_VERBS`: the five above, which no game
decision uses): `match_head`, a policy head of their own on the same inputs (`match_policy`), and `match_logit_cap`,
a soft cap on their scores about the decision's mean, applied after `side_done_bias`. Why: `python/rift/README.md`,
"Match decisions", and `plan/STATUS.md`, "Match decisions: the drag on their scores".

## The static table

`rb_py.card_table()`: 1,106 rows (all cards, runes, tokens, Baron Pit and Brush, sorted by
id), `stats` (columns in `stat_columns`), `effects (cards, 96)`, `tags (cards, 4)`, `ids`,
`names`.

**The effect encoding** walks each ability's JSON form, the same data as
`port/cards.json`, and emits `key=value` for a string, `key` then a number bucket (`#0` to
`#10`, then `#11+`, `#16+`, `#31+`, `#101+`) for a number, `key` for `true`, `key:` for an
object with its fields a level deeper, `<ab>` before each ability, `<attach>` before a
gear's attachment. Defy reads:

```
<ab> kind=activated timing=reaction effect: op=counterSpell targetIndex #0 targeting: filters: type=spellOnChain maxEnergy #4 maxPower #1
```

A token packs its vocabulary id in the low 12 bits and depth (capped at 7) in the 3 above.
The vocabulary (941 tokens) is every token in the data, sorted, so **ids change when a
card adds a token**: a checkpoint has to store `schema["effect_vocab"]` and the names, and
remap by string on load, as `python/entity_net.py`'s `widen_embedding` does. No card is
cut today: the longest is 77 of 96 tokens. On the chain or gained in play an ability has
48 tokens, and 5 of 1,352 printed abilities are longer (the longest is 69), so those read cut.

## Hidden information

The rule is `engine/src/view.ts`. No array holds the opponent's hand, facedown cards,
either deck's order, or the opponent's list. Things worth knowing:

- Your own deck's **contents** are yours (`copies_in_deck`), its **order** is not read anywhere.
- A card you saw go to their hand (returned from the board, revealed) stays a `card` row,
  `revealed=1`, until it leaves the hand: `ObsMemory.known`. Not tracked: a seen card
  shuffled back into a deck, or which copy they mulliganed.
- **Events** are recorded with who may read their cards (`record_of`). `cardDrawn`,
  `cardHidden`, `cardRecycled`, `cardsSeen` are private to their player, and anything else
  naming a card now in a private zone is too: paying for a Hide names the card hidden,
  and `tests/obs_hidden.rs` fails without that rule.
- What your own prompt offers you is shown (`zone=revealed`), a peek at your deck included.
- A chain item's source is public, as in `viewOf`.

**Across a Match** (`rb-sim/tests/obs_hidden.rs`, the end of it, on pool lists):

- `a_match_reads_only_what_was_shown`: every decision of a whole Match, with 0 to 10 swaps a side: every card row in
  every table between games, and in `match`, `sideboard`, `seen` in a game, is the seat's own registration or
  something the other side has shown. `seen` is exactly what the earlier games revealed, card by card.
- `nothing_unrevealed_of_their_list_reaches_the_seat_across_a_match`: the Match played twice in step, the other side
  having another card (1) in its sideboard, never brought in; (2) in its main deck, never played; (3) brought in, never
  played. The bytes have to agree at every decision of the seat, all games, until that card is shown to it.
- `their_plan_and_pick_stay_secret_until_both_are_in`: side b's questions under side a's different battlefield and
  different plan. Once both are in the bytes have to differ.
- `games_of_a_match_hide_what_single_games_hide`: `check_state` and the whole-game twins, on games 2 and 3 with the match
  tables filled.
- `what_was_shown_does_reach_the_seat`: a card shown, the game it showed in, how many, who won, what R488.5 took, and
  your own plan all change the arrays. Otherwise the others would pass on a network told nothing.

`tests/obs_hidden.rs`, on real games between pool lists: reverse both decks; swap an unseen
hand card or a facedown card with one from the deck; make those ids other cards entirely;
then, through the whole game (the state and every event since the deal rewritten), exchange
two cards in their hand, facedown, either main deck or a rune deck. Moves are generated
again each time, and the arrays have to be byte-identical. Public changes (points, hand
size, a card in the trash, your own hand, a permanent's state) have to change them. An
optimized run checks about 2,200 states and 350 whole-game twins. Switching off either
privacy rule in `memory.rs` makes it fail, which was tried.

**The after-state tables are in every one of those arrays.** Past that, `every_card_played_against_swapped_hidden_cards`
puts every card of the pool, free, in the seat's hand on one real board and repeats the swaps: both decks' order,
their hand and facedown cards being other cards, every card of both decks being another. The same test resolves
the moves on the real state as well and requires that to change the bytes, so it proves it can see the leak it
looks for. `the_old_bots_rows_read_the_real_top_card` writes down that the frozen bot does read it.

**Not covered:** a target pointing at an unrevealed hand card reads as nothing rather than
as a hidden row. `Scuttle Crab`'s look and a second facedown card are checked on one
hand-built board, not in played games. Random agents reach only part of the card pool, so a
leak only certain cards trigger could be missed. `record_of`'s Rust `match` over event kinds
is exhaustive, so a new event kind will not compile until someone judges it.

**Not encoded at all** (public, but left out so far): the details of delayed effects and of
damage replacements (a count and a `temporary` flag), `lastCombatExcess`, what a modifier
does beyond its effect on might and keywords, a seat's own chosen legends before they are
added, the composition of a rune deck.

## The network

`python/rift/net.py`. `NetConfig.preset`: `default` 9.7M parameters (width 256, 6 layers),
`small` 2.0M (width 128, 3 layers), `large` 15M (width 320, past the plan's 5-10M). All sizes
are `NetConfig` fields.

Card vector = name embedding + tags + printed stats + effect encoding. **Name dropout**
(`name_dropout`, training only) replaces the name with a learned unknown. The effect
encoder is a small transformer over the packed tokens; outside training the whole table is
encoded once and cached. **While training the cache goes stale for the heads that score the
whole table: call `net.clear_cache()` after an optimizer step you want them to see.** The
table's vectors for the input tokens are computed per batch, with gradients.

| Head | Output | Train with |
|---|---|---|
| Policy | `policy (B, A)` logits, -inf on illegal rows; a match decision's from `match_policy` with `match_head` | PPO |
| Value | `value (B)` logit | win or loss; a draw at the move cap is 0.5 |
| Opponent's next action | `opp_next_verb (B, verbs)`, `opp_next_card (B, cards)` | `labels()["last_move"]` |
| Hidden cards | `hidden (B, H, cards)`, H the rows in use in that batch | `hidden_truth`, masked by `hidden_mask` |
| Opponent's decklist | `opp_deck (B, cards, 5)`, copies 0, 1, 2, 3, 4+ | `opp_deck` |
| Match value | `match_value (B)` logit | the match layer |
| Opponent's battlefield | `opp_battlefield (B, cards)`, -inf off battlefields, and off the three the `match` token names when it does | the match layer |

The **side task** is `net.cards.side_task()`: predict a card's Energy, Power, type and
keywords from its effect alone, returning `(loss, parts)`. Not yet tried to convergence.

`net(obs, heads="all")` computes all seven, `heads="policy_value"` the first two,
`heads="ppo"` all but the two that wait for B8. Tables are cut to the rows the batch uses,
which one outlier defeats: `net.act(obs, chunk)` sorts games by size and runs chunks, which
took a batch of 1,024 from 291 to about 1,000 decisions/s. `net.act_arrays(obs, games,
chunk, device, amp)` does that from the NumPy arrays, cutting on the CPU, so a pass moves
only rows in use and never waits on the GPU to learn a table's length: that is what the
trainer uses. A PPO update sorts each minibatch the same way (`rift/ppo.py`, `chunks_of`).

**A forward pass has a fixed cost:** on the small preset with the GPU idle, about 50 ms at
128 games and 116 ms at 1,024, so 2,600 and 8,800 decisions/s. That is why local training
uses hundreds of games and long chunks, and why a league can ask only a few snapshots per
step.

**While training, name dropout is fixed for a window:** `net.cards.hide_names(mask)` holds
through playing and that window's update, because PPO has to score a move with the network
that played it (`rift/test_ppo.py` checks the ratio is 1). `begin_batch` encodes each card
once per forward pass; before it, a training pass ran the effect encoder once per card
column.

## Measurements

On this PC (7.7 GB, 16 logical cores, RTX 3050 Ti 4 GB) on `obs-rel`, **with other agents' builds
running at 55 to 100% CPU, so these are noisy and low**. Bench: `python -m rift.bench`, random
agent, one step being `observe()` then `step_random()`, 8 threads.

| Games | Steps/s | Decisions/s | `observe` ms/step | engine ms/step | Arrays | Process private bytes, after the deal |
|---|---|---|---|---|---|---|
| 64 | 52.6 | 3,366 | 3.6 | 15.4 | 1 MB | +76 MB (mostly the card tables, once) |
| 512 | 9.8 | 5,003 | 13.3 | 89.0 | 7.9 MB | +109 MB on top |
| 4,096 | 1.26 | 5,147 | 82.2 | 714 | 63 MB | **+900 MB; 1,571 MB in all** |

**4,096 games fit in RAM here: about 1.1 GB with the arrays, about 210 KB a game**, 0.87 GB
working set after a short run. That is the environment alone. It was measured over about 80 steps
at 4,096, so a long run's mix of late-game states is inferred from 512 games, where memory
stayed flat over about 590 steps (games turn over at about 150 decisions). It is not room to train:

- **A rollout buffer does not fit padded.** 15.7 KB × 4,096 games × 64 steps is 4 GB. Keep only rows
  in use (2.1 KB, so 550 MB) or fewer games.
- `import torch` adds 850 MB of private bytes before any tensor.
- With the other agents running, this PC had between 100 MB and 1.8 GB free, so 4,096 games
  ran only when the free memory came and went at the right moment.

**With the network** (`python -m rift.smoke`), real games from `decks="pool"`, untrained network
choosing every move, `default` preset, float16, one forward pass per chunk of 256:

| Games | Games/s, second half | Decisions/s | Network ms/step | Peak GPU |
|---|---|---|---|---|
| 256 | 4.6 | 884 | 184 | 438 MB |
| 1,024 | 6.9 | 975 | 655 | 452 MB |

An untrained game runs about 150 decisions and 17 turns; every game ended with a winner. **The
network is the bottleneck, not the environment**, and the GPU's memory is not: a laptop GPU
under load gives about 1,000 decisions/s. The plan's 1,000 games/s would need about
150,000 decisions/s, and neither side is near it (`plan/STATUS.md` A7 on the engine).
