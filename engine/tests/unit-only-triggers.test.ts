import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { GameEvent } from "../src/events.js";
import type { CardId, CardInstance, GameState } from "../src/state.js";
import { sealOfDiscord } from "../src/decks/kennen.js";
import { travelingMerchant } from "../src/decks/diana.js";
import { vexApathetic } from "../src/decks/vex.js";
import { makeState, pool, runeCard } from "./fixtures.js";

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

  /**
   * R809.1.c — Deflect taxes "each time they choose [me]". "[Stun] it" names
   * the unit the condition saw played; nothing is chosen, so Vex's controller
   * pays nothing for stunning a Deflecting unit. Found in a playtest, where the
   * stun recycled one of Vex's runes.
   */
  it("stuns a Deflecting unit without paying its Deflect", () => {
    const start = board();
    const state: GameState = {
      ...start,
      cards: { ...start.cards, merchant: { ...start.cards.merchant!, keywords: [...(start.cards.merchant!.keywords ?? []), "deflect"] }, r1: runeCard("r1", "chaos"), r2: runeCard("r2", "chaos") },
      players: { ...start.players, p1: { ...start.players.p1!, runes: ["r1", "r2"] } },
      runes: { r1: { cardId: "r1", domain: "chaos", exhausted: true }, r2: { cardId: "r2", domain: "chaos", exhausted: false } },
    };
    const played = take(state, { type: "playUnitFromHand", playerId: "p2", cardId: "merchant" });
    let after = played;
    // Pass until Vex's stun has resolved.
    for (let i = 0; i < 6 && after.state.chain.length > 0; i += 1) {
      const next = applyAction(after.state, { type: "passPriority", playerId: after.state.priority ?? "p1" } as Action);
      if (!next.ok) break;
      after = { state: next.state, events: [...after.events, ...next.events] };
    }

    expect(triggered(played.events, "vex")).toBe(true);
    expect(after.state.permanents.merchant?.stunned).toBe(true);
    expect(after.state.players.p1!.runes).toEqual(["r1", "r2"]);
    expect(after.events.some((event) => event.type === "runeRecycled")).toBe(false);
  });
});
