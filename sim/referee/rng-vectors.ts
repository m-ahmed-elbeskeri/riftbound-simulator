/**
 * RNG test vectors for the Rust port (plan A1, item 5; algorithms and call
 * order in port/RNG.md). Every random number a game uses comes from one of
 * two generators, both outside the engine's rules code:
 *
 * - `sim/rng.ts`: mulberry32, `shuffle`, `pick`, `mix`. The simulator deals
 *   with it (`duelSetup`) and its agents choose with it.
 * - `engine/src/decks/index.ts`: a 32-bit LCG `shuffled` and the salt hash
 *   `stream`, private to `matchup`, which deals the engine's own tests, demo
 *   and server games. Reimplemented here and checked against `matchup`.
 *
 * `rngVectors()` is deterministic: the JSON it returns is committed as
 * port/rng-vectors.json and a test checks the two still agree.
 */
import { startGame } from "../../engine/src/deck.js";
import { DECK_LISTS, matchup } from "../../engine/src/decks/index.js";
import { properDecks } from "../logs.js";
import { mix, pick, rng, shuffle } from "../rng.js";
import { duelSetup } from "../setup.js";
import { stateHash } from "../../engine/referee/summary.js";

/** engine/src/decks/index.ts `shuffled`, line for line. */
export function lcgShuffled<T>(ids: readonly T[], seed: number): T[] {
  let s = (seed || 1) >>> 0;
  const next = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** engine/src/decks/index.ts `stream`, line for line. */
export function lcgStream(seed: number, ...salts: number[]): number {
  let s = seed >>> 0;
  for (const salt of salts) {
    s = (s ^ (salt + 0x9e3779b9 + (s << 6) + (s >>> 2))) >>> 0;
  }
  return s;
}

/** The raw u32 states of the LCG from a seed, as `shuffled` steps it. */
function lcgStates(seed: number, n: number): number[] {
  let s = (seed || 1) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out.push(s);
  }
  return out;
}

const SEEDS = [0, 1, 2, 42, 1000, 1001, 123456789, 0x9e3779b9, 0xdeadbeef, 0x7fffffff, 0x80000000, 0xffffffff];
/** Seeds that are not u32: `>>> 0` maps them (ToUint32), and 0 falls back to a constant. */
const ODD_SEEDS = [-1, -2, 4294967296, 4294967297, 1.5, 100000.9];
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

export function rngVectors(): unknown {
  const mulberry = [...SEEDS, ...ODD_SEEDS].map((seed) => {
    const r = rng(seed);
    const floats = range(20).map(() => r());
    return { seed, u32: floats.map((x) => x * 4294967296), floats };
  });

  // Every salt list the simulator passes in game code: the deal (seat, 1|2|3),
  // the agents (0xa11ce), the referee's random decks (seat, 7), the viewer's
  // battlefield and bot streams, ci.ts's generation seeds.
  const saltLists: number[][] = [[], [0], [1], [0, 1], [0, 2], [0, 3], [1, 1], [1, 2], [1, 3], [0xa11ce], [0, 7], [1, 7], [0xbf], [0xb07], [0x407], [3, 1, 17], [0xffffffff], [123456, 654321]];
  const mixVectors = [0, 1, 7, 1000, 1001, 0x9e3779b9, 0xdeadbeef, 0xffffffff].flatMap((seed) => saltLists.map((salts) => ({ seed, salts, out: mix(seed, ...salts) })));

  const shuffles = [1, 42, 1000, 0xdeadbeef].flatMap((seed) =>
    [0, 1, 2, 5, 12, 40].map((n) => ({ seed, n, out: shuffle(range(n), rng(seed)) })),
  );
  const picks = [1, 42].map((seed) => {
    const r = rng(seed);
    const xs = range(7);
    return { seed, from: xs, out: range(20).map(() => pick(xs, r)) };
  });

  // The simulator's deal: what `duelSetup` does with each proper deck pairing.
  const decks = properDecks();
  const duel = [1, 2, 1000, 0xdeadbeef].flatMap((seed) =>
    [
      [0, 1],
      [2, 3],
      [3, 3],
    ].map(([a, b]) => {
      const setup = duelSetup(decks[a!]!, decks[b!]!, seed);
      const started = startGame(setup);
      return {
        seed,
        decks: [decks[a!]!.legend, decks[b!]!.legend],
        seats: Object.fromEntries(
          Object.entries(setup.seats).map(([seat, s]) => [seat, { battlefield: s!.battlefield ?? null, mainDeck: s!.deck.mainDeck, runeDeck: s!.deck.runeDeck }]),
        ),
        startHash: started.ok ? stateHash(started.state) : null,
      };
    }),
  );

  // The engine's own deal (`matchup`), and the LCG it uses, checked against it.
  const lcg = [0, 1, 2, 42, 0xdeadbeef, 0xffffffff].map((seed) => ({ seed, states: lcgStates(seed, 12) }));
  const lcgShuffles = [1, 42, 1000].flatMap((seed) => [0, 1, 2, 5, 12, 40].map((n) => ({ seed, n, out: lcgShuffled(range(n), seed) })));
  const streams = [0, 1, 7, 1000, 0xdeadbeef].flatMap((seed) => [[0, 1], [0, 2], [0, 3], [1, 1], [1, 2], [1, 3], [3, 3]].map((salts) => ({ seed, salts, out: lcgStream(seed, ...salts) })));
  const engineDeals = [1, 7, 1000].map((seed) => {
    const setup = matchup({ seed, decks: [0, 1] });
    const unshuffled = matchup({ decks: [0, 1] });
    for (const [at, seat] of (["p1", "p2"] as const).entries()) {
      const want = setup.seats[seat]!.deck;
      const from = unshuffled.seats[seat]!.deck;
      const main = lcgShuffled(from.mainDeck, lcgStream(seed, at, 1));
      const runes = lcgShuffled(from.runeDeck, lcgStream(seed, at, 2));
      if (main.join() !== want.mainDeck.join() || runes.join() !== want.runeDeck.join()) {
        throw new Error(`lcgShuffled/lcgStream no longer reproduce matchup (seed ${seed}, ${seat}): engine/src/decks/index.ts changed`);
      }
    }
    return {
      seed,
      decks: [DECK_LISTS[0]!.name, DECK_LISTS[1]!.name],
      seats: Object.fromEntries(Object.entries(setup.seats).map(([seat, s]) => [seat, { battlefield: s!.battlefield ?? null, mainDeck: s!.deck.mainDeck, runeDeck: s!.deck.runeDeck }])),
    };
  });

  return {
    format: "rb-rng-vectors/1",
    note: "Generated by sim/referee/rng-vectors.ts; algorithms in port/RNG.md. u32 = float * 2^32 (exact).",
    mulberry32: mulberry,
    mix: mixVectors,
    shuffle: shuffles,
    pick: picks,
    duelSetup: duel,
    engineLcg: { states: lcg, shuffled: lcgShuffles, stream: streams, matchup: engineDeals },
  };
}
