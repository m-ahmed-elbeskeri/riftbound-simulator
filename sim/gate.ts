/**
 * The promotion gate: how a newly trained version is measured against the
 * champion, and when it replaces it. One definition, used by local training
 * (`sim/cli/exit.ts`) and by the split-up run on GitHub Actions
 * (`sim/cli/ci.ts`).
 *
 * The measure is the DIRECTED deck matchup, read from the side of the deck
 * being tested: "Kennen vs Yi" is how often the side playing Kennen beats the
 * side playing Yi. The opponent is always the champion.
 *
 *   baseline  the champion playing Kennen vs the champion playing Yi
 *   new       the candidate playing Kennen vs the champion playing Yi
 *
 * A candidate is promoted when every matchup matches or beats its baseline, so
 * nothing regresses, and at least one beats it by the margin. Every deal is
 * played from both seats, so going first favours neither side.
 */
import type { DeckSpec } from "./deck.js";
import type { GameTask } from "./pool.js";

export interface Tally {
  w: number;
  n: number;
}
/** A matchup's games so far: `done` counts every finished game, `n` only those with a winner. */
export interface Played extends Tally {
  done: number;
}

/** The name people know a deck by: "Wuju Bladesman (Master Yi)" is "Master Yi". */
export const deckLabel = (d: DeckSpec): string => {
  const inParens = d.name.match(/\(([^)]+)\)\s*$/);
  return inParens ? inParens[1]! : d.name.replace(/,.*$/, "");
};

export const directedKey = (a: DeckSpec, b: DeckSpec): string => `${deckLabel(a)} vs ${deckLabel(b)}`;

/** Directed deck matchups, mirrors included: N² of them (Kennen vs Yi and Yi vs Kennen are two). */
export const directedPairs = (decks: readonly DeckSpec[]): [DeckSpec, DeckSpec][] => decks.flatMap((a) => decks.map((b): [DeckSpec, DeckSpec] => [a, b]));

/** Two decks with one label would be counted as a single matchup. */
export function duplicateLabels(decks: readonly DeckSpec[]): string[] {
  const seen = new Map<string, number>();
  for (const d of decks) seen.set(deckLabel(d), (seen.get(deckLabel(d)) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([label]) => label);
}

/** One game of a plan: which matchup it counts for, and the seat of the side being measured. */
export interface PlannedGame {
  task: GameTask;
  key: string;
  seat: number;
}

/**
 * The baseline: the champion against itself on every cross pairing, `deals`
 * deals each, both seats. Each pairing is played once: "Yi vs Vex" and
 * "Vex vs Yi" are the same games read from either side (`completeBaseline`).
 * A mirror needs no games: one champion against itself on one deck is 50% by
 * symmetry. Seeds run from `firstSeed`, one per deal and pairing.
 */
export function baselinePlan(decks: readonly DeckSpec[], deals: number, firstSeed: number, champion: string): PlannedGame[] {
  const plan: PlannedGame[] = [];
  let seed = firstSeed;
  for (let d = 0; d < deals; d += 1) {
    for (const [a, b] of directedPairs(decks)) {
      if (a === b || decks.indexOf(a) > decks.indexOf(b)) continue;
      const s = seed++;
      const key = directedKey(a, b);
      // The side playing `a` from seat 0, then from seat 1, on the same deal.
      plan.push({ task: { seed: s, decks: [a, b], agents: [champion, champion], keep: "summary" }, key, seat: 0 });
      plan.push({ task: { seed: s, decks: [b, a], agents: [champion, champion], keep: "summary" }, key, seat: 1 });
    }
  }
  return plan;
}

/** Fill in the reverse direction of each pairing a baseline played: what one side won, the other lost. */
export function completeBaseline(decks: readonly DeckSpec[], rates: Record<string, Tally>): Record<string, Tally> {
  const out: Record<string, Tally> = { ...rates };
  for (const [a, b] of directedPairs(decks)) {
    if (a === b || decks.indexOf(a) < decks.indexOf(b)) continue;
    const t = out[directedKey(b, a)] ?? { w: 0, n: 0 };
    out[directedKey(a, b)] = { w: t.n - t.w, n: t.n };
  }
  return out;
}

/** Whether a stored baseline covers every cross matchup of these decks. */
export const baselineCovers = (decks: readonly DeckSpec[], rates: Record<string, Tally>): boolean =>
  directedPairs(decks).every(([a, b]) => a === b || rates[directedKey(a, b)] !== undefined);

/** A matchup's baseline rate: 50% for a mirror, and for a pairing with no decided game. */
export function baselineRate(rates: Record<string, Tally>, a: DeckSpec, b: DeckSpec): number {
  if (a === b) return 0.5;
  const t = rates[directedKey(a, b)];
  return t === undefined || t.n === 0 ? 0.5 : t.w / t.n;
}

/**
 * The candidate's games: it plays the first deck of every directed matchup,
 * the champion the second, `deals` deals each, both seats.
 */
export function arenaPlan(decks: readonly DeckSpec[], deals: number, firstSeed: number, candidate: string, champion: string): PlannedGame[] {
  const plan: PlannedGame[] = [];
  let seed = firstSeed;
  for (let d = 0; d < deals; d += 1) {
    for (const [a, b] of directedPairs(decks)) {
      const s = seed++;
      const key = directedKey(a, b);
      plan.push({ task: { seed: s, decks: [a, b], agents: [candidate, champion], keep: "summary" }, key, seat: 0 });
      plan.push({ task: { seed: s, decks: [b, a], agents: [champion, candidate], keep: "summary" }, key, seat: 1 });
    }
  }
  return plan;
}

export interface Verdict {
  /** Every planned game of every matchup was played. */
  complete: boolean;
  /** Matchups below their baseline. */
  regressed: string[];
  /** Matchups that beat their baseline by the margin. */
  improved: string[];
  promoted: boolean;
}

/** A matchup's rate over its decided games; a matchup with none counts as 0. */
export const playedRate = (m: Played | undefined): number => (m === undefined ? 0 : m.w / Math.max(1, m.n));

/**
 * The decision. Every matchup matched or better (no regression), and at least
 * one better than its baseline by `margin` (a fraction: 0.05 is five points).
 * An unfinished arena never promotes.
 */
export function verdict(planned: ReadonlyMap<string, number>, played: ReadonlyMap<string, Played>, target: ReadonlyMap<string, number>, margin: number): Verdict {
  const keys = [...planned.keys()];
  const complete = keys.every((key) => (played.get(key)?.done ?? 0) >= (planned.get(key) ?? 0));
  const regressed = keys.filter((key) => playedRate(played.get(key)) < target.get(key)!);
  const improved = keys.filter((key) => playedRate(played.get(key)) >= target.get(key)! + margin);
  return { complete, regressed, improved, promoted: complete && regressed.length === 0 && improved.length > 0 };
}
