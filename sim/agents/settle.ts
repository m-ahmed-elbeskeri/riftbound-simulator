import { applyAction } from "../engine.js";
import type { GameState } from "../engine.js";

/**
 * Let the dust settle on a move before judging it: resolve the chain and walk
 * through the showdown as if nobody else responds. Without this a spell is
 * judged while still on the chain (no effect yet) and every attack is judged
 * before combat happens.
 */
export function settle(state: GameState, limit = 40): GameState {
  let s = state;
  for (let i = 0; i < limit && s.winner === null && s.pending === null; i += 1) {
    let res;
    if (s.chain.length > 0 && s.priority !== null) {
      res = applyAction(s, { type: "passPriority", playerId: s.priority });
    } else if (s.showdown !== null) {
      res = applyAction(s, { type: "passFocus", playerId: s.showdown.focus });
    } else break;
    if (!res.ok) break;
    s = res.state;
  }
  return s;
}
