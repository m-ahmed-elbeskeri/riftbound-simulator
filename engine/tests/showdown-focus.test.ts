import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, draw } from "../src/builders.js";
import type { GameState, Location } from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };

function take(state: GameState, action: Action): GameState {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return result.state;
}

/**
 * A non-combat showdown at bf-north: p1 has Focus, p2 has already passed once,
 * and p1 holds a spell that can be played in a showdown.
 */
function board(): GameState {
  const base = makeState({
    p1: { hand: ["quick"], runePool: pool({ energy: 5 }), mainDeck: ["d1"] },
    cards: [
      unit("quick", { type: "spell", keywords: ["action"], abilities: [activated([], draw(1), "action")] }),
      unit("a"),
      unit("d1"),
    ],
    permanents: [{ cardId: "a", location: NORTH }],
    battlefields: ["bf-north"],
  });
  return { ...base, showdown: { battlefieldId: "bf-north", attacker: "p1", focus: "p1", consecutivePasses: 1 } };
}

describe("R346 / R347 — Focus during a showdown", () => {
  it("a play breaks the run of passes, so one more pass does not close the showdown", () => {
    let state = take(board(), { type: "playSpell", playerId: "p1", cardId: "quick" });
    expect(state.showdown?.consecutivePasses).toBe(0);
    state = take(state, { type: "passPriority", playerId: "p1" });
    state = take(state, { type: "passPriority", playerId: "p2" });
    expect(state.chain).toHaveLength(0);
    // R346 — the chain a play opened has resolved, so Focus passes on.
    expect(state.showdown?.focus).toBe("p2");
    state = take(state, { type: "passFocus", playerId: "p2" });
    expect(state.showdown).not.toBeNull();
    expect(state.showdown?.focus).toBe("p1");
    state = take(state, { type: "passFocus", playerId: "p1" });
    expect(state.showdown).toBeNull();
  });

  it("without a play, every player passing once closes it (R347.2.a)", () => {
    const state = take(board(), { type: "passFocus", playerId: "p1" });
    expect(state.showdown).toBeNull();
  });
});
