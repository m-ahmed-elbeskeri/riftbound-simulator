/**
 * Canonical summaries of the simulator's `legalMoves` (`sim/moves.ts`), which
 * puts the cheapest rune payment in front of a play an agent could not
 * otherwise afford. Same form as the engine's legal actions
 * (`engine/referee/legal.ts`): each move is the canonical JSON of its list of
 * engine actions.
 */
import type { Move } from "../moves.js";
import { canon } from "../../engine/referee/canon.js";
import { optionsDetail } from "../../engine/referee/legal.js";
import type { LegalDetail } from "../../engine/referee/legal.js";

export { actionsDetail, brief } from "../../engine/referee/legal.js";
export type { LegalDetail, LegalSummary } from "../../engine/referee/legal.js";

/** The simulator's legal moves, each as the canonical JSON of its list of actions. */
export function movesDetail(moves: readonly Move[]): LegalDetail {
  return {
    ...optionsDetail(moves.map((m) => canon(m.actions))),
    labels: moves.map((m) => m.label),
    kinds: moves.map((m) => m.kind),
  };
}
