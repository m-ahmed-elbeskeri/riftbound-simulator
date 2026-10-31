import { describe, expect, it } from "vitest";
import { makeState, unit } from "../engine/tests/fixtures.js";
import type { GameState } from "./engine.js";
import { entities, ENTITY_FEATURES } from "./entities.js";
import { FEATURE_NAMES, features } from "./features.js";
import { legalMoves } from "./moves.js";
import { boardView } from "./viewer/frames.js";

/**
 * R477.1.a: Controller is a trait the layers change, so taking a unit adds a
 * `setController` modifier and never writes `permanent.controller`. What the
 * simulator offers and shows has to read the layered one: a stolen unit is
 * the taker's to move, and it counts on the taker's side of the bot's inputs
 * and of the board.
 */
const NORTH = { kind: "battlefield", id: "bf-north" } as const;

/** p2's Brute stands in p1's base, taken by p1. */
function stolen(): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1"] },
    p2: { mainDeck: ["e1"] },
    cards: [unit("bf-north", { name: "North Ridge", type: "battlefield" }), unit("brute", { name: "Brute", might: 4 }), unit("d1"), unit("e1")],
    permanents: [{ cardId: "brute", controller: "p2", location: { kind: "base", player: "p1" } }],
    battlefields: [["bf-north", "p2"]],
  });
  return {
    ...base,
    turn: { player: "p1", phase: "main", number: 3 },
    modifiers: [
      {
        id: "control-0-brute",
        targetId: "brute",
        modification: { layer: "trait", op: "setController", player: "p1" },
        duration: "permanent",
      },
    ],
  };
}

describe("a stolen unit belongs to its taker in the simulator (R477.1.a)", () => {
  it("the taker is offered its standard move, the player who lost it is not", () => {
    const state = stolen();
    expect(state.permanents.brute?.controller).toBe("p2");
    const moves = legalMoves(state, "p1").filter((m) => m.kind === "move" && m.card === "brute");
    expect(moves.map((m) => m.actions[m.actions.length - 1])).toContainEqual(expect.objectContaining({ type: "standardMove", cardId: "brute", destination: NORTH }));
    expect(legalMoves(state, "p2").some((m) => m.card === "brute" && m.kind === "move")).toBe(false);
  });

  it("the bot's summary features count it on the taker's side", () => {
    const state = stolen();
    const units = FEATURE_NAMES.indexOf("unitsBaseMe");
    expect(units).toBeGreaterThanOrEqual(0);
    expect(features(state, "p1")[units]).toBeGreaterThan(0);
    expect(features(state, "p2")[units]).toBe(0);
  });

  it("the bot's entities mark it as the taker's", () => {
    const state = stolen();
    const mine = ENTITY_FEATURES.indexOf("mine");
    const opp = ENTITY_FEATURES.indexOf("opp");
    const set = entities(state, "p1");
    const row = set.names.findIndex((name) => name === "Brute");
    expect(row).toBeGreaterThanOrEqual(0);
    const width = set.feats.length / set.names.length;
    expect(set.feats[row * width + mine]).toBe(1);
    expect(set.feats[row * width + opp]).toBe(0);
  });

  it("the board view shows it in the taker's base", () => {
    const view = boardView(stolen(), ["p1 deck", "p2 deck"]);
    const p1Base = view.players[0]?.base.map((u) => u.id);
    const p2Base = view.players[1]?.base.map((u) => u.id);
    expect(p1Base).toContain("brute");
    expect(p2Base).not.toContain("brute");
  });
});
