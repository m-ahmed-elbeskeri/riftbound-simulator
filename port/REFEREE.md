# The referee: state summary, legal-move summary, traces

Plan A1, items 1 to 3. The TypeScript engine is the oracle; these formats
are how a Rust engine is checked against it, move by move. Code:
`engine/referee/` (canonical JSON, hash, state summary, legal-action
summary: engine-only, beside `engine/src` rather than in it),
`sim/referee/` (legal-move summary, traces, RNG vectors), and the CLIs
`sim/cli/trace-*.ts`, `sim/cli/summary-diff.ts`.
Golden scenarios from the engine tests are in `port/GOLDEN.md`, randomness
in `port/RNG.md`, iteration order in `port/DETERMINISM.md`.

## 1. Canonical JSON and the hash (`engine/referee/canon.ts`)

Every hash in these formats is **FNV-1a 64** over the **UTF-8 bytes** of a
value's **canonical JSON**, written as 16 lowercase hex digits.

Canonical JSON is `JSON.stringify` with object keys sorted and no
whitespace:

- object keys sorted by UTF-16 code unit (JS's default sort). Every key and
  id in the engine is ASCII, where this is plain byte order, which is what
  a Rust `BTreeMap<String, _>` gives;
- a property whose value is `undefined` is left out (in an array it is
  `null`), exactly as `JSON.stringify` does;
- numbers as JS prints them. The state holds integers only; the recorders
  count any non-integer, non-finite or Map/Set value they meet
  (`CANON_STATS`), and over every trace and golden scenario so far the
  count is zero;
- strings escaped as `JSON.stringify` does (`"`, `\`, control characters;
  non-ASCII as raw UTF-8). `serde_json` escapes the same way.

FNV-1a 64: start `h = 0xcbf29ce484222325`; for each byte `h ^= byte;
h = h.wrapping_mul(0x100000001b3)`. Check values: `""` gives
`cbf29ce484222325`, `"a"` gives `af63dc4c8601ec8c`, `"foobar"` gives
`85944171f73967e8`. A list of canonical strings is hashed by joining them
with `"\n"` (canonical JSON never contains a raw newline); the empty list
hashes like `""`.

## 2. The state summary (`engine/referee/summary.ts`, format `rb-summary/1`)

`summarize(state)` re-arranges a `GameState` so that every order the engine
reads is explicit, and adds the layer-derived values a port must agree on.
`stateHash(state)` is the hash of its canonical JSON.

| Field | What |
|---|---|
| `format` | `"rb-summary/1"` |
| `turn`, `mode`, `turnOrder`, `winner`, `priority`, `priorityPasses` | raw |
| `victoryScoreBonus`, `extraTurns`, `resumeAfterExtraTurns` | raw, `null` when absent |
| `players` | the `PlayerState`s in `state.players` key order, raw: zones (`mainDeck`, `hand`, `trash`, `banished`, `runeDeck`, `runes`; index 0 of a deck is its top), `runePool`, `points`, `xp`, legend and champion fields, per-turn tallies |
| `battlefieldOrder` | raw |
| `battlefields` | `state.battlefields` in key order, raw, plus `derived: { name, listed }` (`listed` is the index in `battlefieldOrder`, -1 if absent) |
| `facedown` | `state.facedown` in key order: `{ battlefield, cardId, controller, hiddenOnTurn }` |
| `facedownExtra` | `null`, or the extra Facedown Zone cards per battlefield in key order |
| `permanents` | `state.permanents` **in key (insertion) order**, each the raw `PermanentState` plus `derived: { name, type, mightPrinted, might, controlledBy, keywords, buffs }` |
| `runes` | `state.runes` in key order, raw (`cardId`, `domain`, `exhausted`) |
| `cards` | `state.cards` in key order as `{ id, name, type, h }`, `h` being the hash of the whole `CardInstance` |
| `chain`, `showdown`, `pending`, `tasks`, `modifiers`, `delayed`, `damageReplacements`, `pendingDiscounts`, `revealed` | raw |
| `playedThisTurn`, `triggeredThisTurn`, `tokensCreated`, `lastCombatExcess`, `banishedWith`, `spellOwners`, `mightSeen`, `reductionsSeen` | raw (lookup records, so their keys are simply sorted), `null` when absent |
| `other` | any top-level field this list does not know yet, raw |
| `rng` | always `null`: the engine has no RNG (`port/RNG.md`) |

What a port has to know about it:

- **Raw means raw.** A field TypeScript sets to `false` or `[]` where it
  could have left it out shows up, and a field it leaves out does not. A
  port must reproduce which optional fields are present, not just their
  meaning. (It needs that anyway to read the states in traces and golden
  scenarios.)
- **Order is part of the state.** `permanents`, `players`, `facedown`,
  `facedownExtra` and `battlefields` are JS objects whose key order the
  engine reads (`permanentsAt` is "in insertion order"; conceding replaces
  battlefields in key order); `cards` and `runes` are only ever rebuilt in
  order, never read in it. The summary turns all of them into arrays in key
  order, so a port with a different order fails the hash even when every
  value matches. Use an insertion-ordered map that keeps the order on
  removal (`IndexMap::shift_remove`, never `swap_remove`); details in
  `port/DETERMINISM.md`.
- **Power counts keep their key order.** A Power count (`cost.power`, a
  rune pool bucket's `power`, a discount's `reduce.power`) is the one value
  inside a record whose key order the engine reads: a leftover [A]
  reduction comes off the first domain listed (`costing.ts:112`) and
  recycled runes go to the bottom of the rune deck domain by domain
  (`actions.ts:763`). So every object whose keys are all domain names and
  whose values are numbers is written as `[domain, amount]` pairs in key
  order (`withOrderedPower`): `{ "calm": 1, "body": 2 }` becomes
  `[["calm",1],["body",2]]`. This applies inside card data too, before a
  card is hashed. Every other object has its keys sorted.
- **Derived values** come from the layer system (`mightOf`, `keywordsOf`
  sorted, `controllerOf`). `buffs` is `buffed ? 1 : 0` plus `extraBuffs`.
  A layer read that throws (possible only on hand-built test boards) is
  shown as `{ "error": "<message>" }`.
- The summary is computed on a shallow copy of the state with fresh
  identities for everything the layer memo is keyed on (`isolated`), so
  taking one never warms a cache the engine reads afterwards.

`diffSummaries(a, b)` prints one line per differing leaf, matching arrays of
objects by their `id` / `cardId` / `battlefield` and reporting a difference
in order alone as `order a,b -> b,a`:

```
permanents[p1-pit-rookie-2].damage: 1 -> 0
players[p1].hand[0]: "p1-scuttle-crab-1" -> "p1-charm-1"
```

`npx tsx sim/cli/summary-diff.ts a.json b.json` does this for two files,
each a summary or a raw `GameState`.

## 3. Legal-move summaries (`engine/referee/legal.ts`, `sim/referee/legal.ts`)

At a decision there are two lists to agree on:

- the engine's `legalActions(state, player)` (`engine/src/legal.ts`):
  candidates filtered through `applyAction`, `concede` included;
- the simulator's `legalMoves(state, player)` (`sim/moves.ts`): what agents
  choose between. Rune taps are never offered alone; an unaffordable play
  is offered with the cheapest rune payment in front of it, group moves are
  added, duplicates dropped. Each move is a list of engine actions.

Each option is written as canonical JSON (an action, or a move's array of
actions) and summarised as `{ n, h, o }`: the count, the hash of the
options **sorted**, and the hash of the options **in generated order**. `h`
says "the same set"; `o` says "the same list", which a port also needs
because a seeded agent picks a move by its index (`port/RNG.md` section 5).
Move labels are not hashed (they are for people), but the replayer prints
them when a list differs.

## 4. Traces (`sim/referee/trace.ts`, format `rb-trace/1`)

A trace is JSONL, one object per line, written with `JSON.stringify` (so
states keep their key order, which matters: see above).

1. `header`: `format`, `summaryFormat`, `seed`, `decks` (both `DeckSpec`s
   in full, key order kept: `port/RNG.md` section 4), `picks` (battlefield
   overrides or null), `agents` (spec strings), `agentSeed`
   (`mix(seed, 0xa11ce)`), `maxSteps`, `snapshotEvery`, `oracle` (git tree
   id of `engine/` that recorded it, `+dirty` if uncommitted).
2. `start`: the dealt state (`state`, raw), its hash `h`, the first `actor`,
   and `lm` / `la`: the `{ n, h, o }` of `legalMoves` / `legalActions` for
   that actor.
3. `step`, one per decision: `i` (from 0), `actor`, `pick` (index into
   `legalMoves`), `kind` and `label` of the move, `actions` (the engine
   actions in order: rune payments, then the move), `h` (the state hash
   **after each action**), `next` (who decides next, null when the game is
   over), and `lm` / `la` at that next decision.
4. `snapshot` every `snapshotEvery` steps (default 25): `i`, `h`, and the
   full raw `state` after step `i`.
5. `end`: `steps`, `reason` (`winner`, `maxSteps`, `noMoves`, `error`),
   `winner`, `points`, `turn`, final `h`, `error` if any, and the final
   `summary`.

The game loop is `runGame`'s (`sim/game.ts`): `whoActs`, falling back to the
first player in turn order with a move; one agent RNG per game; a
4,000-decision cap. The recorder reaches each next state by applying the
move's actions one at a time (checking it hashes like the `next` state
`legalMoves` computed), and the replayer does the same, so recording and
replaying are the same computation.

### Tools

```
npx tsx sim/cli/trace-record.ts --seed 7 --decks yi,vex --agents random,greedy --out runs/traces/g7.jsonl
npx tsx sim/cli/trace-replay.ts runs/traces/g7.jsonl --mode both
npx tsx sim/cli/trace-replay.ts runs/traces/g7.jsonl --dump 40 > ts-step40.json
npx tsx sim/cli/summary-diff.ts ts-step40.json rust-step40.json
npx tsx sim/cli/trace-check.ts --games 32 --from 0 --seed 1000
```

`--decks` takes `yi`, `vex`, `kennen`, `irelia` (the proper decks), a deck
`.json`, or `random` / `random:<legend id>` for a random legal deck drawn
from `rng(mix(seed, seat, 7))`. The replayer's `--mode setup` deals the game
again from the seed (checking the shuffles); `--mode json` starts from the
recorded state, which is how a port can begin before its setup exists. On a
mismatch it prints the step, the action within it, what differed, and a
summary diff against the state rebuilt from the nearest snapshot.

### How a port uses a trace

1. Load the `start` state (or deal from `header`), check its hash.
2. At each decision, generate legal actions and moves; compare `n`, `h`
   and `o` with the previous line's `la` / `lm`.
3. Apply each action of the next `step`, comparing the state hash after
   each with `h[k]`. The first difference is the bug: dump the port's
   summary there, `trace-replay --dump` the TypeScript one, diff them.
4. At each `snapshot`, compare the full summary of the snapshot's state
   with the port's (`summary-diff.ts` explains a difference). Dealt again
   from the seed, the TypeScript replayer goes further and requires the
   same `JSON.stringify` text, field order included, since it repeats the
   recording's own computation. From JSON it cannot: the dealt state holds
   `lastCombatExcess: undefined`, which JSON drops, so when the engine later
   sets that field it lands in another position. Nothing reads the order of
   fields inside an object (`port/DETERMINISM.md`, rule 8), so a port's
   structs need not reproduce it; only record (map) order matters, and the
   summary carries that.

## 5. The self-check (A1)

`sim/cli/trace-check.ts` records games, writes them to text, reads them
back and replays each from the seed and from the JSON. Game `g` uses seed
`1000 + g` and cycles through proper decks with random agents, proper
decks with greedy agents, and random legal decks for random Legends with
one greedy and one random agent. Results are in `plan/STATUS.md` (A1).
