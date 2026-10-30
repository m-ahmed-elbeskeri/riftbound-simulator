/**
 * Canonical summaries of what may be done at a decision (plan A1, item 2).
 * This half covers the engine's `legalActions`; the simulator's `legalMoves`
 * (automatic rune payment, `sim/moves.ts`) is summarised the same way in
 * `sim/referee/legal.ts`.
 *
 * Each option is written as canonical JSON. `h` is over that list sorted, so
 * it asks "the same set of options"; `o` is over the list as generated,
 * which a port also has to match because a seeded agent picks a move by its
 * index.
 */
import type { Action } from "../src/actions.js";
import { canon, hashLines } from "./canon.js";

export interface LegalSummary {
  /** How many options. */
  n: number;
  /** Hash of the canonical options sorted (UTF-16 code unit order). */
  h: string;
  /** Hash of the canonical options in the order they were generated. */
  o: string;
}

export interface LegalDetail extends LegalSummary {
  /** The canonical options in generated order. */
  items: string[];
  /** The simulator's labels and kinds, in the same order (moves only). */
  labels?: string[];
  kinds?: string[];
}

/** The summary of options already written as canonical JSON, in generated order. */
export function optionsDetail(items: string[]): LegalDetail {
  return { n: items.length, h: hashLines([...items].sort()), o: hashLines(items), items };
}

/** The engine's legal actions at a decision, each as canonical JSON. */
export function actionsDetail(actions: readonly Action[]): LegalDetail {
  return optionsDetail(actions.map((a) => canon(a)));
}

/** The three numbers a trace keeps, without the list. */
export function brief(detail: LegalDetail): LegalSummary {
  return { n: detail.n, h: detail.h, o: detail.o };
}
