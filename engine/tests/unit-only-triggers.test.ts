import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { GameEvent } from "../src/events.js";
import type { CardId, CardInstance, GameState } from "../src/state.js";
import { sealOfDiscord } from "../src/decks/kennen.js";
import { travelingMerchant } from "../src/decks/diana.js";
import { vexApathetic } from "../src/decks/vex.js";
import { makeState, pool } from "./fixtures.js";

/**
 * "When an opponent plays a unit" and "When you play a unit" name units: a
 * gear being played is not one. The engine's `unitPlayed` event covers every
 * permanent played, so these triggers narrow it with `cardType: "unit"`.
 */
const RICH = pool({ energy: 30, power: { chaos: 9, order: 9 }, universalPower: 9 });

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

const triggered = (events: GameEvent[], cardId: CardId): boolean =>
  events.some((event) => event.type === "abilityTriggered" && event.cardId === cardId);

describe("Vex, Apathetic", () => {
  const board = () => ({
    ...makeState({
      p2: { hand: ["seal", "merchant"], runePool: RICH },
      cards: [as(vexApathetic, "vex"), as(sealOfDiscord, "seal"), as(travelingMerchant, "merchant")],
      battlefields: [["bf", "p1"]],
      permanents: [{ cardId: "vex", controller: "p1", location: { kind: "battlefield", id: "bf" } }],
    }),
    turn: { player: "p2" as const, phase: "main" as const, number: 2 },
  });

  it("stuns a unit an opponent plays", () => {
    const played = take(board(), { type: "playUnitFromHand", playerId: "p2", cardId: "merchant" });
    expect(triggered(played.events, "vex")).toBe(true);
  });

  it("ignores gear an opponent plays", () => {
    const played = take(board(), { type: "playUnitFromHand", playerId: "p2", cardId: "seal" });
    expect(triggered(played.events, "vex")).toBe(false);
  });
});
