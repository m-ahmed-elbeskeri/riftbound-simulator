import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { additionalCost, chosenCost, draw, activated } from "../src/builders.js";
import { FREE } from "../src/cost.js";
import type { GameEvent } from "../src/events.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/**
 * R190.4.c — "If a player has no Units at a Battlefield and the turn is in an
 * Open state, they lose Control of that Battlefield in the following cleanup
 * unless there is a Combat or Showdown ongoing there." R323.5 says the same as
 * the cleanup's fourth step, and R190.4.b: while a Combat or Showdown is ongoing
 * there, control "cannot change until instructed by steps of the Combat or
 * Showdown".
 */
describe("a battlefield is lost only in an Open State with no showdown there (R190.4.c, R323.5)", () => {
  /** Sacrifice — "[Reaction] As an additional cost, kill a friendly unit. Draw 1." */
  const sacrifice: CardInstance = {
    id: "sacrifice",
    name: "Sacrifice",
    type: "spell",
    cost: FREE,
    keywords: ["reaction"],
    abilities: [activated([], draw(1)), additionalCost([chosenCost("kill", { type: "unit", controller: "friendly" })], false)],
  };

  const board = (): GameState => {
    const base = makeState({
      p1: { hand: ["sacrifice"], mainDeck: ["d1", "d2"], runePool: pool({ energy: 9 }) },
      p2: { mainDeck: ["d3"] },
      cards: [sacrifice, unit("lone"), unit("d1"), unit("d2"), unit("d3"), { ...unit("zap"), type: "spell" }],
      permanents: [{ cardId: "lone", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    // p2's spell is on the chain and p1 holds priority: a Closed State.
    return { ...base, chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets: [] }], priority: "p1" };
  };

  it("in a Closed State the controller keeps it, and loses it once the chain is gone", () => {
    const { state, events } = take(board(), { type: "playSpell", playerId: "p1", cardId: "sacrifice", costChoices: [["lone"]] });
    expect(state.permanents.lone).toBeUndefined();
    expect(state.chain.length).toBeGreaterThan(0);
    expect(state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(events.some((e) => e.type === "battlefieldControlLost")).toBe(false);

    let s = state;
    for (let guard = 0; guard < 10 && s.chain.length > 0; guard += 1) {
      s = take(s, { type: "passPriority", playerId: s.priority! }).state;
    }
    expect(s.chain).toEqual([]);
    expect(s.battlefields["bf-north"]?.controller).toBeNull();
  });

  it("with a showdown there the controller keeps it until the showdown settles it", () => {
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      p2: { mainDeck: ["d3"] },
      cards: [unit("raider"), unit("d1"), unit("d3")],
      permanents: [{ cardId: "raider", controller: "p2", location: NORTH, designation: "attacker" }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = {
      ...base,
      turn: { player: "p2", phase: "main", number: 2 },
      battlefields: { "bf-north": { cardId: "bf-north", controller: "p1", contestedBy: "p2" } },
      showdown: { battlefieldId: "bf-north", attacker: "p2", focus: "p2", consecutivePasses: 0, combat: true },
    };
    // p2 passes Focus: a cleanup in a Showdown Open State, with the showdown at north.
    const passed = take(state, { type: "passFocus", playerId: "p2" });
    expect(passed.state.showdown?.battlefieldId).toBe("bf-north");
    expect(passed.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(passed.events.some((e) => e.type === "battlefieldControlLost")).toBe(false);

    // p1 passes too: the showdown closes, and R348.2.a hands it to p2 as a
    // conquest of a battlefield p1 still controlled.
    const closed = take(passed.state, { type: "passFocus", playerId: "p1" });
    expect(closed.state.showdown).toBeNull();
    expect(closed.state.battlefields["bf-north"]?.controller).toBe("p2");
    expect(closed.events.some((e) => e.type === "battlefieldControlLost")).toBe(false);
    expect(closed.events.some((e) => e.type === "battlefieldScored" && e.playerId === "p2" && e.method === "conquer")).toBe(true);
  });

  it("in an Open State with no showdown there it is lost in the cleanup", () => {
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      p2: { mainDeck: ["d3"] },
      cards: [unit("walker"), unit("d1"), unit("d3")],
      permanents: [{ cardId: "walker", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const { state, events } = take(base, { type: "standardMove", playerId: "p1", cardId: "walker", destination: { kind: "base", player: "p1" } });
    expect(state.battlefields["bf-north"]?.controller).toBeNull();
    expect(events.some((e) => e.type === "battlefieldControlLost" && e.battlefieldId === "bf-north")).toBe(true);
  });
});
