# Determinism audit: iteration order, sorts and numbers

Plan A1, item 6. The Rust engine is checked against the TypeScript engine
move by move: state hashes (`port/REFEREE.md`) and legal-move lists **in
order**, because the seeded random agent picks
`moves[Math.floor(r() * moves.length)]`. Anything that makes TypeScript
produce an order Rust would not produce naturally is listed here, with the
rule the port must follow. Randomness itself is in `port/RNG.md`; this file
covers RNG only where the order of draws, or what is drawn from, depends on
an iteration order.

Scope: `engine/src/**` (not `ui/`, `demo/`; `server/` skimmed), and
`sim/moves.ts`, `sim/setup.ts`, `sim/deck.ts`, `sim/cards.ts`,
`sim/agents/index.ts` (random and greedy), `sim/agents/settle.ts`.
Everything below was read in the code unless marked **unverified**. Facts
marked "(probe)" were checked by loading the card pool with `tsx`.

## General rules for the port

1. **Records are insertion-ordered maps.** A JS object iterates
   integer-like keys first (ascending), then string keys in insertion
   order. Writing an existing key (`{ ...obj, [k]: v }`, `obj[k] = v`)
   keeps its position; deleting a key (`delete`, or
   `const { [k]: _, ...rest } = obj`) keeps the others in order; a key
   deleted and added again goes to the end. In Rust that is `IndexMap`:
   `insert` (keeps the position of an existing key, appends a new one),
   `shift_remove` (never `swap_remove`, which moves the last entry into the
   hole), and re-insertion after removal appends. Never `HashMap` for a
   record whose order is read; `BTreeMap` only where this file says order
   is not semantic.
2. **No integer-like keys exist, and the port should keep it that way.**
   Card ids are kebab-case and stamped (`p1-charm-2`, `token-gold-7`,
   `p1-fury-3`), player ids are `p1`..`p4`, tally keys are
   `xpGained:p1`, `<sourceId>#<index>`, `uses:<modifierId>`. None of the
   1,085 pool ids is integer-like and none is non-ASCII (probe); no test
   fixture uses a numeric id. Rust should reject, at load time, any record
   key matching `^(0|[1-9][0-9]*)$` below 2^32 - 1, since JS would move it
   to the front.
3. **Stable sorts, same comparator.** V8's `Array.prototype.sort` is stable
   (TimSort). Use `sort_by` / `sort_by_key` (stable), never
   `sort_unstable*`. Many comparators here are boolean keys
   (`(b ? 1 : 0) - (a ? 1 : 0)`) that rely on stability to keep board or
   channel order among ties. Every comparator in scope was checked: all
   return numbers, all are consistent and total preorders; none returns a
   boolean or NaN.
4. **String order is UTF-16 code units.** A comparator-less `.sort()` on
   strings compares UTF-16 code units. Every id, name and tag in the pool is
   ASCII (probe), where that equals Rust's byte-wise `str::cmp`. If
   non-ASCII text ever enters, compare `encode_utf16()` sequences (UTF-8
   byte order differs for U+E000..U+FFFF against astral characters).
   `localeCompare` (ICU, locale-dependent) appears only in `sim/deck.ts`
   for deck keys and printouts, never in game results.
5. **Input JSON keeps its key order.** Deck specs (`main`, `runes`),
   golden-scenario states and card data must be deserialized into ordered
   maps (`IndexMap`, or `serde_json` with `preserve_order`). The key order
   of a deck file changes the shuffle (section 5).
6. **`Set` and `Map` iterate in insertion order.** `[...new Set(xs)]` is
   "dedupe keeping the first occurrence", not sort-and-dedup.
7. **Integers only, with floor division.** Game state holds integers.
   `Math.floor(a / b)` with a possibly negative `a` is floor division
   (`div_euclid` for a positive divisor), not Rust's truncating `/`.
8. **Field order inside a value is never semantic.** Spreads and
   destructuring reorder the fields of a `PermanentState`
   (`combat.ts:263-290` drops and re-adds `designation`). The canonical
   summary sorts those keys; the port should use structs.

## 1. GameState records

| Record | Order read by the engine? | Evidence | Rust |
|---|---|---|---|
| `permanents` | **Yes, everywhere** | ~140 `Object.values/keys/entries` reads (abilities.ts 51, layers.ts 17, conditions.ts 7, combat.ts 7, triggers.ts 6, legal.ts 6, decisions.ts 6, and 19 other files). Drives trigger order (`triggers.ts:1203`), legal moves (`legal.ts:627`, `689`), target lists (`decisions.ts:833`), layer application order (section 2), event order (`combat.ts:263`, `turn.ts:48`, `showdown.ts:403`), and first-match picks (`layers.ts:1749` copy link, `abilities.ts:9807`, `11519` gear by name, `8446` fresh tokens). `permanentsAt` says "in insertion order" (`state.ts:995`). | `IndexMap`. A card that leaves the board and returns is appended (new object, R124). Moving or changing control keeps its place. |
| `players` | Yes | `Object.values(state.players)` orders legend triggers (`triggers.ts:1216`), cost-aura sources (`costing.ts:734`), restriction sources (`restrictions.ts:89`). Always inserted in turn order (`deck.ts:338-341` from `setup.turnOrder`, rebuilt in `turnOrder` each turn at `turn.ts:334`, a conceding seat removed at `concede.ts:165`); `match.ts:206` makes it `p2, p1` when p2 starts. | `IndexMap` in turn order (equivalently a `Vec` in `turnOrder` order). |
| `facedown` | Yes | `everyFacedown` (`hidden.ts:66-74`) walks `Object.keys(facedown)`, then keys only in `facedownExtra`. That orders playable cards (`legal.ts:452`), `sweepFacedown` (`hidden.ts:444`: trash order and events), `facedownAt`. `clearFacedown` (`hidden.ts:334-335`) removes the key when the zone empties, or overwrites it in place when a second card moves up. | `IndexMap`, `shift_remove`; re-hiding at that battlefield appends. |
| `facedownExtra` | Yes | `overfullFacedown` (`hidden.ts:400`) returns the first overfull zone in key order. The field is deleted outright when empty (`hidden.ts:342-344`). | `Option<IndexMap>`, `None` when empty (presence shows in the summary). |
| `runes`, `cards` | No | Rune order comes from `seat.runes`; `cards` is read in order only where the result is sorted (`abilities.ts:10068`, `10112`) or used as a set (`concede.ts:144`); both are rebuilt in order on concede (`concede.ts:110`, `144`). | Order is not semantic, **but** `REFEREE.md` hashes these in key order, so keep insertion order anyway (cheap with `IndexMap`). |
| `battlefields` | Once | Battlefield order comes from `battlefieldOrder`, except on concede: `concede.ts:133` walks `Object.entries(battlefields)` and emits `battlefieldReplaced` in that order. | `IndexMap`. |
| `triggeredThisTurn`, `playedThisTurn`, `mightSeen`, `reductionsSeen`, `banishedWith`, `spellOwners`, `lastCombatExcess.byPlayer` | No | Used as lookups; `leave.ts:61` filters keys then deletes (a set operation). The summary sorts their keys. | Any map. |
| Arrays: `turnOrder`, `battlefieldOrder`, `modifiers`, `chain`, `tasks`, `delayed`, `damageReplacements`, `revealed`, `pendingDiscounts`, seat zones | Yes (arrays) | e.g. `controllerOf` takes the **last** `setController` (`layers.ts:1523-1529`); damage replacements apply "in creation order" (`replacements.ts:661`). | `Vec`, same order, same append/filter behaviour. |

**`mightSeen` / `reductionsSeen` (`mighty.ts:97-108`).** `observeMight` keeps
the old `mightSeen` object when nothing changed, else writes a new one in
permanents order, and decides whether `reductionsSeen` changed with
`JSON.stringify(reducedNow) === JSON.stringify(reducedBefore)` (line 101),
which is key-order sensitive. Equal maps in a different order make TS
rewrite the record (same content, new order). Events are not affected and
the summary sorts these keys, so this cannot fail a hash; if the port wants
the identical record, compare with ordered iteration
(`a.iter().eq(b.iter())`), not `IndexMap`'s order-insensitive `==`.

### Records nested inside values

- **`PowerCount` (`cost.power`) order is semantic.** In `subtract`
  (`costing.ts:112`) and `discountOptionalCost` (`costing.ts:383`), an [A]
  reduction left over after the [A] part goes to the **first key** of
  `power` that has Power. When paying from runes, `actions.ts:763` and
  `pay-now.ts:56` pick recycles domain by domain in `Object.entries(cost.power)`
  order, and the recycled runes go to the bottom of the rune deck in that
  order (`actions.ts:768`, `pay-now.ts:71`), with `runeRecycled` events in
  that order too. Printed costs always list domains in `DOMAINS` order
  (probe: all 15 multi-domain costs), but `addCosts` (`cost.ts:100-110`,
  also `layers.ts:61-72`) appends a new domain at the end and `reducePower`
  (`costing.ts:187-194`) appends zero-valued keys, so a derived cost can be
  out of `DOMAINS` order. Rust: an ordered list of `(Domain, i32)` that
  keeps zero entries and insertion order; not a `[i32; 6]` walked in
  `DOMAINS` order. The state summary writes every Power count as
  `[domain, amount]` pairs in key order (`port/REFEREE.md`, section 2), so
  a divergence here fails the hash where it happens.
- **`reducedBy`** (Ahri, Confident) is built in arithmetic-step order
  (`layers.ts:906-912`) and iterated to emit `mightReduced` events
  (`mighty.ts:66`), whose order feeds triggers. Keep it ordered.
- Effect and action objects rebuilt by `shiftTargets` (`abilities.ts:3164`)
  keep their key order; not semantic.

## 2. Layers and the layer memo (`engine/src/layers.ts`)

### Is the memo pure? Answer

**Impure in principle, with no answer-changing path found today.** (Written
for A1. Since fixed: `facedown` and `facedownExtra` are in `INPUTS`, so the memo
is pure; see the A1 entry in `port/MISMATCHES.md`.)

`characteristicsOf` (`layers.ts:1860-1881`) caches results in a `Map` shared
by every state whose `INPUTS` (`layers.ts:1806-1818`) are the same objects:
`permanents`, `modifiers`, `cards`, `players`, `battlefields`,
`battlefieldOrder`, `turnOrder`, `triggeredThisTurn`. Everything
`computeCharacteristics` reaches was traced (`holds`, `countMatching`,
`passivesFor`, `passiveSources`, `inScope`, `attachedTags`, `attachmentsTo`,
`equipmentGrantsFrom`, `handGrantsFrom`, `reducerOf`, `controllerOf`,
`isUnit`, `copyRootOf`/`printOf`, and the `state.ts` helpers `seatOf`,
`legendsOf`, `legendSeat`, `sameLocation`). Every state read is in `INPUTS`
(seat fields such as `runes`, `xp`, `points`, `trash`, `hand`,
`powerSpentThisTurn`, `spellEnergyPeakThisTurn` live inside `players`)
**except two**:

| Read | Where | Reached from |
|---|---|---|
| `state.facedown`, `state.facedownExtra` | `layers.ts:2750` in `nextUnitGrantsFor` | `computeCharacteristics`, `layers.ts:1917`, for every card id, on or off the board |
| `state.facedown`, `state.facedownExtra` | `layers.ts:2783` in `offHandKeywordsFor` | same line |

They find which player holds a card in a Facedown Zone, to give it Rek'Sai,
Breacher's off-hand [Accelerate] (`fury-sfd.ts:254`, `offHandKeyword`) or
Firelights' Hideout's next-unit [Accelerate] (`neutral-rad.ts:148`,
`nextUnitKeyword`). Not read anywhere on the memo path: `turn`, `chain`,
`showdown`, `pending`, `tasks`, `runes`, `delayed`, `mightSeen`,
`revealed`, `damageReplacements` (only in `expireModifiers`,
`layers.ts:1665`, which is not on the path).

**Can it change an answer?** Only if a characteristics read lands on a
state that differs from an already-read one in `facedown` /
`facedownExtra` alone. The one producer of such a state is leaving the
Facedown Zone (`zones.ts:354-365`: changes only `revealed`, `facedown`,
`facedownExtra`). Its two callers, `playUnitFromHand` (`actions.ts:1830-1844`)
and `playSpell` (`actions.ts:2320-2330`), compute costs on the earlier state
and then immediately call `withPlayer` (`actions.ts:1605-1611`), which
replaces `players` and so starts a fresh memo. Every other facedown write
(`hide`, `hidden.ts:203-225`; `trashFacedown`, `hidden.ts:364-374`; concede)
also replaces `players`. So no read was found that returns a stale value,
and Rust computing without a memo will agree. **Unverified** beyond those
callers: any new code that reads keywords between `leaveZone` and
`withPlayer` would return the pre-move answer in TS. Recommended TS fix
before recording traces at scale: add `facedown` and `facedownExtra`
(with one shared empty sentinel for `undefined`) to `INPUTS`. Not done in
A1, which changes no engine code; it is listed as an open item in
`plan/STATUS.md`. The referee never warms this memo itself: the state
summary reads layers on a copy of the state with fresh identities for every
memo input (`isolated`, `engine/referee/summary.ts`), and the golden
recorder and trace replayer make the engine's own calls in the same order
as the run they check.

Rust: compute characteristics fresh, or cache on a key covering every
field read (including `facedown` / `facedownExtra`). Results must equal a
fresh TS computation.

### Other module-level caches

| Cache | Keyed on | Reads | Pure? |
|---|---|---|---|
| `PRINTS_PASSIVE` (`layers.ts:978-987`) | `CardInstance` object | `card.abilities` | Yes |
| `PASSIVE_INDEX` (`layers.ts:1005-1075`) | the shared memo `Map` (same key as the memo) | `permanents`, `battlefieldOrder`, `battlefields`, `turnOrder`, `players`, `cards`, `modifiers` | Yes (all in `INPUTS`) |
| `UNIT_GEARS` (`layers.ts:2835-2843`) | `state.modifiers` array | `modifiers` | Yes |
| `SEEN_KEYS` (`layers.ts:1848-1858`) | a `seen` set | sorts ids with default `.sort()` to build a cache key | Key only, not semantic |

All of these rely on state never being mutated in place. A grep for
in-place writes to state records (`state.x[k] = …`, `.push` on state arrays)
found none (not exhaustive). The sim has two module-level flags,
`FEATURE_OPTS.atRest` (`sim/features.ts:92`) and `ROLLOUT_SETTLE.on`
(`sim/agents/index.ts:323`), toggled by agent wrappers
(`sim/agents/index.ts:66-89`); pass them as parameters in Rust.

### Order inside the pipeline (semantic)

`computeCharacteristics` builds `pending` (`layers.ts:1947-2032`) in this
order, and applies it per layer (`trait`, `ability`, `arithmetic`,
`layers.ts:209`) in list order, repeating until a pass changes nothing
(`layers.ts:2098-2355`):

1. `handGrantsFrom` (permanents order, then each permanent's abilities);
2. `passivesFor`: passives on attached gear (permanents order,
   `layers.ts:1087`), then `passiveSources` (`layers.ts:1050-1054`):
   permanents in order, then battlefields in `battlefieldOrder`, then
   legends by `turnOrder` (`legendsOf`: Champion Legend first, then added
   ones); each source's abilities in order;
3. attachments (`attachmentsTo`, permanents order), each one's steps in
   the order written at `layers.ts:1960-2020`;
4. stored modifiers in array order; then passives pushed during the run
   (`copyOf` at `2185`, `grantAbility` at `2280`) at the end.

What the order decides: the last `setMight` / `becomeUnit` / `copyOf`
wins; `holds(…, currentMight())` is evaluated mid-pass, so a `mighty`
condition sees only the arithmetic applied so far; `runArithmetic`'s
decreases with a floor (`layers.ts:1503-1506`) do not commute; the order of
`keywords`, `costKeywords` and `granted` abilities, and so the index of every
ability in `abilitiesOf` (`layers.ts:2485-2583`), which is the
`abilityIndex` in actions (`legal.ts:642`) and the trigger tally key
(`triggers.ts:1384`). Port this pipeline with the same lists in the same
order; do not group modifications by type.

## 3. Engine candidate order (`legal.ts`, triggers, payments)

`legalActions` (`legal.ts:40-44`) is `candidates` filtered by
`applyAction(...).ok`, so its order is the candidate order. The sim calls
`candidates` directly (section 4).

| Step | Order | Where |
|---|---|---|
| Pending decision | answers first, then `fundingActions`: the payer's runes (channel order), permanents they control (insertion order), legends; abilities in `abilitiesOf` order | `legal.ts:313-320`, `283-311` |
| Answers | `prompt.legal` order. `subsets` lists by size, then by position (it finds positions with `indexOf`, so a duplicate id would behave as its first copy; port it literally). `orderings` lists permutations up to 4, else the list as given. `.slice(0, COST_CHOICE_MAX)` (32) cuts **after** enumeration, so order decides which answers exist. | `legal.ts:194-206`, `218-227`, `266`, `399`, `803` |
| No decision | `passPriority`, `passFocus`, `endTurn`, `concede`; then hide (hand order, then champion, times `battlefieldOrder`, times the alternative cost); then plays; then activated abilities; then standard moves | `legal.ts:427-436`, `469-482` |
| Plays | cards: hand, champion, `everyFacedown` (controller's), trash, banished (`legal.ts:448-462`). Units: `payOptional` false then true, play zones, cost-choice tuples, destination (base, then `battlefieldOrder`), Show Off answers (`{}` first; a second hand card of one name skipped), then the `declineDiscount` twin. Spells: zones, `payRepeats` subsets, mode combinations, `payLegend`, target tuples, cost tuples, Show Off, `payX` 0..n. | `legal.ts:487-620`, `763-782` |
| Ability sources | `Object.keys(permanents)`, the player's runes, their legends, battlefields with an activated ability; then each ability, arm, target tuple, cost tuple | `legal.ts:626-687` |
| Standard moves | `Object.keys(permanents)` times locations | `legal.ts:689-693` |
| Two legends | each action paying "exhaust your legend" is replaced in place by one copy per ready legend | `legal.ts:705-711` |
| Targets | `legalSubjects`: permanents in insertion order (plus the champion, legends, runes as the filter allows); `NO_TARGET` last | `decisions.ts:516-547`, `664`, `833` |

Prompt lists the engine builds: `nameTag` and `nameSpell` sort with default
`.sort()` (`abilities.ts:10068`, `10112-10113`; ASCII, so byte order);
`ambiguousDamage` dedupes sources keeping first appearance
(`replacements.ts:648-653`); answers are deduped the same way
(`abilities.ts:5451`, `5475`, `7103`, `8003`, `8928`, `8996`).

**Triggers** (`triggers.ts:1202-1304`, `1343-1535`): sources are permanents
(insertion order), legends (`Object.values(players)`), battlefields
(`battlefieldOrder`), sources noted on `unitKilled` / `leftBoard` /
`cardDiscarded` events (event order), trash then deck cards by `turnOrder`,
then `playerTrigger` modifiers (array order). For each source, abilities by
index; a trigger that is not per-event takes the **first** matching event
(`triggers.ts:1524`), which fixes its `eventLocation`, subject targets and
move endpoints. Echoes are pushed right after their item. The result is a
stable partition: the turn player's items, then the rest
(`triggers.ts:1528-1533`). So the order of events inside one action is
semantic everywhere: emit events in exactly the TS order.

**Paying from runes inside the engine**: ready runes sorted stably with
needed-domain runes first (`actions.ts:748-750`, `pay-now.ts:41-43`);
recycles per domain in `cost.power` key order (section 1), exhausted runes
first (stable, `actions.ts:756-758`, `pay-now.ts:47-51`). Recycling for
[A] sorts `seat.runes` exhausted-first, stable (`abilities.ts:9906`,
`12836`, `actions.ts:707`). `spend` puts restricted buckets first, stable
(`cost.ts:203-207`), then walks `DOMAINS` in fixed order.

**Other sorts**: `costing.ts:341` applies discounts highest floor first,
stable, so equal floors keep discovery order (`boardAuraSources`,
`costing.ts:725-745`: permanents, legends via `players`, battlefields).
`replacements.ts:689-696` orders replacements by position in the chosen
order, unlisted ones last and in creation order (a total preorder; stable).

## 4. `sim/moves.ts`: the move list the agents index into

`legalMoves` (`sim/moves.ts:57-82`), step by step:

1. Walk `candidates(state, player)` in order. Skip `concede`, rune
   abilities (collected as `runeActs`, in channel order) and other players'
   standard moves; keep legal ones as single-action moves; keep
   `cannotAffordCost` / `cannotPayAbilityCost` rejections as `unaffordable`.
2. Append `payFor` results, in `unaffordable` order (line 78).
3. Append `groupMoves` (line 80): a `Map` keyed by
   `JSON.stringify(a.destination)` (line 329) groups by destination in
   first-appearance order; `groupsOf` (lines 359-374) lists bitmask subsets
   (up to 4 units) or pairs, all-but-one, all.
4. `fundOptionalCosts` and `payAnswersFromSpareRunes` rewrite moves in
   place (no reordering).
5. `dedupe` (lines 994-1004) keeps the **first** move per `moveKey`
   (lines 977-991): `JSON.stringify(action)` with `cardId` (and a Show Off
   card still in hand) collapsed by `baseId`; a mulligan by its label.

Rules for Rust:

- **`moveKey` equality.** `JSON.stringify` drops `undefined` fields, keeps
  `[]` distinct from absent, and is key-order sensitive. Each action type
  is built at one site in `legal.ts` with a fixed key order, so TS and a
  struct comparison agree (**unverified** for every site; a site that
  spread the same fields in another order would make TS keep a duplicate).
  Serialize each variant with a fixed field order and skip `None`.
- `baseId` (`sim/moves.ts:48-50`) uses `/^p\d-/` and `/-\d+$/`; JS `\d` is
  ASCII only, so use `[0-9]` (Rust `regex`'s `\d` is Unicode).
- Mulligan dedupe compares labels, i.e. card names from `name()`
  (`sim/moves.ts:757-778`); port that part of the label exactly.
- `payFor` (lines 425-642): energy taps are `spareFirst` over the rune taps
  (comparator at line 706 ends in the index, so it is total); recycles
  sorted tapped-first by index (line 459); candidate domains are a `Set` in
  first-appearance order, then a stable sort by (exhausted runes, spare)
  descending (line 499); `recycleCombos` (lines 711-724) uses `indexOf` on
  that distinct list; `recycleFor` / `tight` pick the first rune after
  stable boolean sorts (lines 517-521, 549, 555); `k` is binary-searched
  (lines 624-634).
- **Plan cache key** (line 607): `payKey` (lines 405-418, embeds
  `JSON.stringify(costChoices)`), Deflect-taxed target ids sorted with
  default `.sort()` (line 592), and `JSON.stringify(totalCostOf(…))`
  (line 602). That last part is sensitive to `cost.power` key order
  (section 1): two equal costs with different domain order get separate
  plans in TS. A reused plan normally gives the same payment as a fresh
  one, but to be exact build the key from the cost in insertion order.
- `JSON.stringify(state.pending?.prompt)` before and after a rune use
  (lines 105, 215) decides whether the rune "raised a question of its
  own". TS compares text; Rust can compare structurally provided the engine
  never rebuilds an unchanged prompt with a different key order
  (**unverified**, looks true: the prompt object passes through).
- `fundOptionalCosts` tries Power sources as `resourcePermanents`
  (permanents order times ability index, lines 284-295) then runes sorted
  exhausted-first, stable (line 204).
- `copyNumber` (lines 744-755) and the rest of the labels affect only text
  (except mulligans, above). Its sorts: token creation number then string
  compare, and default `.sort()`; both ASCII.

## 5. Setup, decks and the card pool

- **Deck file key order decides the shuffle.** `instantiate`
  (`sim/deck.ts:85-121`) builds the main deck from
  `Object.entries(spec.main)` (line 92) and the rune deck from
  `Object.entries(spec.runes)` (line 96) before `duelSetup` shuffles them
  (`sim/setup.ts:33-34`). Reordering keys in `decks/proper/irelia.json`
  changes every game. Rust must read `main` and `runes` into ordered maps.
- `instantiate` returns cards as `[legend, ...main, ...battlefields,
  ...runes, ...extraLegends]` per seat (line 119), which becomes
  `state.cards` insertion order (`deck.ts:296-297`); not semantic, but
  hashed by the summary.
- `duelSetup` picks the battlefield by `mix(seed, at, 3) % bringing.length`
  over `spec.battlefields` (an array; `sim/setup.ts:26-30`).
- **Card pool order** (`sim/cards.ts:19-30`): deck modules in the listed
  order, then `COLLECTION` (`engine/src/decks/collection.ts:47-58`). Both
  use `Object.values(module)` on an ES module namespace, which lists exports
  **sorted by export name in UTF-16 order, not in declaration order**
  (probe: `vex.ts` declares `gloomist` first, but iteration starts
  `abandonedHall, astralHeron, backOff`). `Map.set` on an id already present
  keeps its first position. 1,085 cards, 139 of them only from deck modules
  (probe). `randomDeck` draws from lists in this order: `legends()`,
  `eligibleChampions`, `battlefields()`, `eligibleMain`
  (`sim/cards.ts:73-111`), and `syncExtraLegends` shuffles the pool
  (`sim/deck.ts:172-173`). Rust should not re-derive this order: A2's
  `cards.json` should list cards in `CARD_POOL` order and Rust load them in
  that order.
- `randomDeck` (`sim/deck.ts:318-339`): `spec.main` starts with the
  champion and grows by insertion; `fill` picks from
  `Object.keys(spec.main)` (line 311); `remove` deletes a key at zero
  (lines 296-300), so a card removed then re-added (in `mutate`) moves to
  the end. The rune literal at line 329 would collapse to one key if a
  legend had one domain; no legend does (probe).
- `crossover` shuffles the union of both decks' keys, `a`'s first
  (lines 417-418). `deckKey` (lines 430-440) and `describe` (line 455) use
  `localeCompare`; keys must not be compared across TS and Rust without
  re-deriving them with one rule.
- The engine's own `matchup` (`engine/src/decks/index.ts:466-526`) builds
  decks from arrays (`DECK_LISTS`), so no record order is involved.

## 6. Agents

- **Random** (`sim/agents/index.ts:154-163`): uniform index into the move
  list, or into the non-passive moves. With at least one non-passive move it
  draws twice (the 0.8 test, then the index); with none, the `&&`
  short-circuits and it draws **once** (line 159). The move list's order
  and kinds therefore decide both the pick and the RNG position.
- **Greedy** (lines 170-198): scores are `value(model, settle(next), me)`;
  ties go to the first move (strict `>`, line 191). With `temp > 0`:
  `Math.max(...scores)` (line 179) propagates NaN where Rust's `f64::max`
  ignores it; `Math.exp` may differ from Rust's libm in the last bit
  (**unverified**); the weight sum is a left fold from 0. The value model's
  own float order (`sim/value.ts`, `sim/features.ts`) is out of scope here
  but must be ported operation for operation.
- `settle` (`sim/agents/settle.ts`) passes priority/focus deterministically;
  no iteration.
- Search agents (not in scope) stop on `performance.now()` deadlines
  (`sim/agents/index.ts:277`, `393`, `535`, `690`), so they are not
  reproducible across machines whatever the port does.

## 7. Numbers, ids and environment

- **Floor division with a negative numerator**:
  `conditions.ts:799` (`ownTurnAtMost`) and `scoring.ts:95` (early-score
  draws) compute `Math.floor((turn.number - 1 - seat) / players) + 1`. On a
  hand-built board with p2 to act on turn 1 this is `floor(-0.5) + 1 = 0`;
  truncating division gives 1. Use floor division. `restrictions.ts:158`
  guards the negative case.
- `Infinity` is a sentinel only: `scoring.ts:96` (comparison),
  `sim/deck.ts:276` (copy cap). `Math.min(...[])` is guarded
  (`combat.ts:161-163`); at `abilities.ts:5960` it is unused when empty.
- Damage scaling multiplies (`replacements.ts:706`); the only factor in
  the data is 2 (`fury-unl.ts:404`).
- `-0` appears only transiently (`layers.ts:2342`, `amount * found` with
  `found = 0`), and is then skipped by both `> 0` and `< 0` tests, as Rust's
  `0` would be. JSON writes `-0` as `0`; no `Object.is` in the engine.
- Answers parsed with `Number(...)` (`abilities.ts:9552`, `9890`, `11545`;
  `actions.ts:1397`) accept forms like `"3.0"`, `" 3"`, `"1e1"`. Engine-made
  answers are plain decimals; if a golden scenario carries another form,
  mimic JS `Number` (**unverified** that any does).
- Ids built from array lengths: modifier ids such as
  `mod-${state.modifiers.length}-${targetId}` (`abilities.ts:4300` and ~30
  more) can repeat after removals, and removal by id (`zones.ts:334`,
  `381`, `400`) then removes every match. Build the same strings with the
  same formula; do not substitute a global counter.
- Environment: the engine core reads no clock, `Math.random`, `process.env`
  or locale. The server seeds games with `Date.now() % 100000`
  (`engine/src/server/index.ts:159`, `215`), so a server game is only
  replayable from its logged seed.

## Must watch

1. **`permanents` insertion order** (`IndexMap`, `shift_remove`, re-entry
   appends): it orders triggers, targets, legal moves, events, first-match
   picks and the layer pipeline.
2. **Event order and trigger harvesting**: first matching event per
   trigger (`triggers.ts:1524`), turn player's triggers first
   (`triggers.ts:1528-1533`).
3. **Layer pipeline order** (`layers.ts:1947-2032`, `2098-2355`): decides
   ability indices (`abilityIndex`), last-wins effects, floors, and
   mid-pass `mighty` conditions.
4. **`cost.power` key order**: leftover [A] reductions
   (`costing.ts:112`, `383`) and recycle order to the rune-deck bottom
   (`actions.ts:763`, `pay-now.ts:56`); the state hash writes Power counts
   as ordered pairs so it sees this.
5. **Legal-move order end to end**: engine nested loops and the
   `COST_CHOICE_MAX` cut (`legal.ts`), then `sim/moves.ts` appending
   `payFor` and `groupMoves` and keeping the first of each `moveKey`.
   Compare ordered lists, not only sorted ones.
6. **Deck JSON key order and card-pool order**: `Object.entries(spec.main)`
   before the shuffle (`sim/deck.ts:92`); module-namespace exports
   iterate alphabetically (`sim/cards.ts:22`,
   `engine/src/decks/collection.ts:48`).
7. **Facedown zone order** (`hidden.ts:66-74`, `334-335`, `400`), and the
   layer memo's one blind spot: `facedown` / `facedownExtra` read at
   `layers.ts:2750`, `2783` but missing from `INPUTS` (fix in TS).
8. **Stable boolean-key sorts** for rune choices (`actions.ts:707`,
   `748-758`, `pay-now.ts:41-51`, `abilities.ts:9906`, `12836`,
   `sim/moves.ts:204`, `459`, `517-555`).
9. **Floor division** at `conditions.ts:799` and `scoring.ts:95`.
