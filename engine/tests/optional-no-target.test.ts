import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { dealDamage } from "../src/builders.js";
import type { CardInstance, GameState } from "../src/state.js";
import { makeState, unit } from "./fixtures.js";

/**
 * An optional trigger whose first target has no legal choice is not asked its
 * "you may": R355.8 keeps it off the chain whatever the answer. Players in the
 * gate matches were asked such questions and the answer did nothing.
 */

// "When you play me, you may deal 1 to an enemy unit."
const sniper: CardInstance = unit("sniper", {
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
      effect: dealDamage(1),
    },
  ],
});

function play(state: GameState): GameState {
  const result = applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sniper" } as Action);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.state;
}

describe("an optional trigger with no legal target", () => {
  it("is not asked, and does not go on the chain", () => {
    const state = makeState({ cards: [sniper], p1: { hand: ["sniper"] } });
    const after = play(state);
    expect(after.pending?.prompt.kind).not.toBe("confirmOptional");
    expect(after.chain.some((item) => item.kind === "trigger" && item.sourceId === "sniper")).toBe(false);
  });

  it("is still asked when there is something to target", () => {
    const state = makeState({
      cards: [sniper, unit("foe", { might: 2 })],
      p1: { hand: ["sniper"] },
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const after = play(state);
    expect(after.pending?.prompt.kind).toBe("confirmOptional");
  });
});
