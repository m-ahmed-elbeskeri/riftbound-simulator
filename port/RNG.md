# Randomness: every generator, its algorithm and its call order

Plan A1, item 5. Test vectors: `port/rng-vectors.json`, written by
`npx tsx sim/cli/rng-vectors.ts` (source `sim/referee/rng-vectors.ts`;
`sim/referee.test.ts` checks the committed file still matches).

## The short version

- **The engine's rules code has no RNG.** Nothing in `engine/src` draws a
  random number during play: `applyAction` is a pure function of the state
  and the action. R431.2.b ("must be randomized") is met by the caller
  shuffling (`engine/src/draw.ts:12`), and turn order is taken as given
  (`engine/src/match.ts:179`). So `GameState` holds no RNG state, the state
  summary's `rng` field is always `null`, and the plan's "one `Rng` per game
  inside the state, exactly as in TypeScript" does not apply: Rust needs an
  RNG for dealing and for agents, never inside `rb-rules` or `rb-effects`.
- **Two generators exist**, both used only before play or to choose moves:
  1. `sim/rng.ts`: mulberry32 (`rng`), `shuffle`, `pick`, `mix`. The
     simulator deals every game with it (`sim/setup.ts`, `duelSetup`) and its
     agents choose with it.
  2. `engine/src/decks/index.ts:430-456`: a 32-bit LCG (`shuffled`) and a
     salt hash (`stream`), private to `matchup`, which deals the engine's own
     tests, CLI demo and server games.
- **All arithmetic is exact.** Every float a generator returns is
  `k / 2^32` for a `u32` k, and every index is `floor(k / 2^32 * n)`, which is
  exact in a double for n < 2^21. So Rust can use `u32` arithmetic plus the
  same division, or integer `((k as u64 * n as u64) >> 32)`; both agree.
- **Seeds are `ToUint32`'d.** `seed >>> 0` maps any JS number to `u32`
  (negative and fractional seeds included: -1 is 4294967295, 1.5 is 1,
  2^32 + 1 is 1). The vectors include such seeds.

## 1. mulberry32 (`sim/rng.ts:4`)

```
state a = ToUint32(seed); if a == 0 then a = 0x9e3779b9      // `seed >>> 0 || 0x9e3779b9`
next():
  a = a + 0x6d2b79f5                       (mod 2^32)
  t = a
  t = (t ^ (t >> 15)) * (t | 1)            (mod 2^32; Math.imul)
  t = t ^ (t + (t ^ (t >> 7)) * (t | 61))  (mod 2^32)
  return (t ^ (t >> 14)) / 2^32            (a double in [0, 1))
```

In Rust, all `u32` with `wrapping_add` / `wrapping_mul` and logical shifts:

```rust
pub struct Mulberry32 { a: u32 }
impl Mulberry32 {
    pub fn new(seed: u32) -> Self { Self { a: if seed == 0 { 0x9e3779b9 } else { seed } } }
    pub fn next_u32(&mut self) -> u32 {
        self.a = self.a.wrapping_add(0x6d2b79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }
    pub fn next_f64(&mut self) -> f64 { self.next_u32() as f64 / 4294967296.0 }
}
```

Why that matches: `Math.imul` is the low 32 bits of the product; in
`t ^= t + Math.imul(...)` the `+` is an exact double sum of two int32s and
the `^` truncates it to 32 bits, which is a wrapping add. Seed 0 and seed
0x9e3779b9 give the same stream (vectors: `mulberry32`, seeds 0 and
2654435769).

## 2. `mix(seed, ...salts)` (`sim/rng.ts:27`)

Derives an independent seed from a seed and salts:

```
s = ToUint32(seed)
for each salt:
  s = (s ^ (salt + 0x9e3779b9 + (s << 6) + (s >> 2))) * 0x85ebca6b     (all mod 2^32)
return s
```

`s << 6` is JS's int32 shift, which is the `u32` shift mod 2^32; the sum is
an exact double and the `^` truncates it, so every `+` is a wrapping add.
Salts must be integers (they all are). With no salts, `mix(seed)` is
`ToUint32(seed)`.

```rust
pub fn mix(seed: u32, salts: &[u32]) -> u32 {
    salts.iter().fold(seed, |s, &salt| {
        (s ^ salt.wrapping_add(0x9e3779b9).wrapping_add(s << 6).wrapping_add(s >> 2)).wrapping_mul(0x85ebca6b)
    })
}
```

## 3. `shuffle(xs, r)` and `pick(xs, r)` (`sim/rng.ts:15-25`)

`shuffle` copies the list and runs Fisher-Yates from the end:
`for i = n-1 down to 1: j = floor(r() * (i + 1)); swap(out[i], out[j])`.
It draws exactly `n - 1` numbers (none for n <= 1), in that order.

`pick` draws one number: `xs[floor(r() * xs.length)]`.

## 4. The simulator's deal: `duelSetup(a, b, seed, picks)` (`sim/setup.ts`)

For seat index `at` = 0 (`p1`, goes first) then 1 (`p2`):

1. `instantiate(spec, seat)` (`sim/deck.ts:85`) lists the cards **before**
   shuffling, and that order decides the result:
   - main deck: `Object.entries(spec.main)` in the deck JSON's key order,
     each card `n` times through the engine's `copies` (one copy keeps id
     `<seat>-<card>`, several are `<seat>-<card>-1` .. `-n`), skipping n = 0;
   - rune deck: `Object.entries(spec.runes)` in key order, each domain `d`
     as `<seat>-<d>-1` .. `-n`;
   - battlefields: `spec.battlefields` in order.
   So a deck spec must be read with its object key order kept (an
   insertion-ordered map), never re-sorted. Card ids are never integer-like,
   so JS does not reorder them.
2. Battlefield: `picks[at]` if it names one of the deck's three, else
   `battlefields[mix(seed, at, 3) % 3]` (no RNG draw, just `mix`). In a Duel
   both seats present one (`firstPlayerPresentsBattlefield` is true).
3. `mainDeck = shuffle(main, rng(mix(seed, at, 1)))`.
4. `runeDeck = shuffle(runes, rng(mix(seed, at, 2)))`.

Then `startGame(setup)` deals with no randomness at all. Vectors:
`duelSetup` gives both seats' shuffled decks and battlefield for the proper
decks at four seeds, plus `startHash`, the state hash of the dealt game
(`port/REFEREE.md`), which checks the whole deal in one string.

## 5. The agents' stream (`sim/game.ts:131`)

`runGame` and the trace recorder make **one** generator per game,
`rng(mix(seed, 0xa11ce))`, shared by both seats and consumed in decision
order. Per decision, given the moves in `legalMoves` order:

- `random` (`sim/agents/index.ts`, `randomAgent`): let `active` be the moves
  whose kind is not `pass`, `focus` or `endTurn`, in order. If `active` is
  non-empty, draw `x`; if `x < 0.8` return `active[floor(r() * active.length)]`
  (two draws), else return `floor(r() * moves.length)` (two draws). If
  `active` is empty, return `floor(r() * moves.length)` (one draw). A draw is
  made even when there is only one move.
- `greedy` (temperature 0): no draws. A single move is taken without
  scoring; otherwise the first move with the strictly highest value wins.
  Its value model is floating point (`sim/value.ts`), so a port that wants
  the same greedy choices needs the same model and float operations; traces
  record the moves, so replaying never needs the agent.
- `greedy:temp=T`: one draw, used for softmax sampling with `Math.exp`
  (V8's `exp` is fdlibm; Rust's libm may differ in the last bit).
- Search agents (`mcts`, `gumbel`, `tree`, `expert`) derive more streams
  (`rng(seed + it * 7919)`) and most stop on a wall-clock budget (`ms`), so
  they are not reproducible at all. Use traces, not re-runs, for them.

Because the random agent indexes into the move list, reproducing a random
game from its seed (rather than replaying its trace) needs the legal moves
in exactly TypeScript's order: that is what a trace's `lm.o` hash checks.

## 6. The engine's deal: `matchup({ seed, decks })` (`engine/src/decks/index.ts`)

Used by engine tests, the engine demo and the server, not by the simulator.
Without a seed it keeps list order and the first battlefield. With one, for
seat index `at`:

```
shuffled(ids, seed):            // a 32-bit LCG, Numerical Recipes constants
  s = ToUint32(seed || 1)       // 0 (and NaN) become 1
  next(): s = s * 1664525 + 1013904223 (mod 2^32); return s / 2^32
  Fisher-Yates from the end, exactly as `shuffle` above
stream(seed, ...salts):         // `mix` without the multiply
  s = ToUint32(seed); for each salt: s = s ^ (salt + 0x9e3779b9 + (s << 6) + (s >> 2))   (mod 2^32)

mainDeck   = shuffled(list.mainDeck, stream(seed, at, 1))
runeDeck   = shuffled(list.runeDeck, stream(seed, at, 2))
battlefield = list.battlefields[stream(seed, at, 3) % 3]
```

`s * 1664525` is a double product below 2^53, so it is exact and the
`>>> 0` is a wrapping multiply-add. `shuffled` and `stream` are private, so
`sim/referee/rng-vectors.ts` reimplements them and refuses to write vectors
unless the reimplementation reproduces `matchup` for three seeds. Vectors:
`engineLcg` (raw LCG states, shuffles, streams, and `matchup` deals).

Several engine test files carry their own copy of the same LCG for random
playthroughs (`tests/playthrough.test.ts:26` and others). Golden scenarios
record the actions those tests took, so a port never re-runs that RNG.

## 7. Elsewhere

`Math.random` appears only to pick a default seed when none is given
(`sim/cli/play.ts:21`, `sim/viewer/human.ts:129`, `sim/viewer/match.ts:76`,
`sim/bridge/server.ts:83`), never inside a game. Training, deck evolution
and the viewer derive further streams with `mix` (salts `0xbf`, `0xb07`,
`0x407`, `ci.ts`'s `(generation, part, i)`); the `mix` vectors cover those
salt shapes.
