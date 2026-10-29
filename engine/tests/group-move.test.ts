import { describe, expect, it } from "vitest";
import { applyAction, standardMove } from "../src/actions.js";
import type { GameState, Location } from "../src/state.js";
import { makeState, unit } from "./fixtures.js";

const BASE: Location = { kind: "base", player: "p1" };
const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };

/** Two ready units in p1's base, and an enemy holding North. */
function board(): GameState {
  return makeState({
    cards: [unit("u1", { might: 2 }), unit("u2", { might: 2 }), unit("e1", { might: 1 })],
    permanents: [
      { cardId: "u1", controller: "p1", location: BASE },
      { cardId: "u2", controller: "p1", location: BASE },
      { cardId: "e1", controller: "p2", location: NORTH },
    ],
    battlefields: [["bf-north", "p2"], "bf-south"],
  });
}

/**
 * R144.3 — "Players may perform multiple Units' standard move simultaneously.
 * This is treated as one game action performed on multiple Units."
 */
describe("a group standard move (R144.3)", () => {
  it("moves and exhausts every unit in the group", () => {
    const result = standardMove(board(), "p1", "u1", NORTH, ["u2"]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const id of ["u1", "u2"]) {
      expect(result.state.permanents[id]?.location).toEqual(NORTH);
      expect(result.state.permanents[id]?.exhausted).toBe(true);
    }
    expect(result.events).toEqual([
      // R144.3 — one game action on several units: they are exhausted together.
      { type: "exhausted", playerId: "p1", cardIds: ["u1", "u2"] },
      { type: "unitMoved", playerId: "p1", cardId: "u1", from: BASE, to: NORTH },
      { type: "unitMoved", playerId: "p1", cardId: "u2", from: BASE, to: NORTH },
    ]);
  });

  /**
   * One action, one arrival: R190.3.a contests the battlefield once and the
   * cleanup after the action opens one showdown, with both movers in it —
   * not a showdown for the first unit that the second then walks into.
   */
  it("opens one showdown, not one per unit", () => {
    const result = applyAction(board(), {
      type: "standardMove",
      playerId: "p1",
      cardId: "u1",
      destination: NORTH,
      alsoMove: ["u2"],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events.filter((event) => event.type === "showdownOpened")).toHaveLength(1);
    expect(result.state.showdown).not.toBeNull();
    expect(result.state.battlefields["bf-north"]?.contestedBy).toBe("p1");
    expect(result.state.permanents.u1?.location).toEqual(NORTH);
    expect(result.state.permanents.u2?.location).toEqual(NORTH);
  });

  /** R144.3.b — the units need not share an origin, only a destination. */
  it("accepts different origins: one from base, one ganking from another battlefield", () => {
    const state = makeState({
      cards: [unit("u1"), unit("ganker", { keywords: ["ganking"] })],
      permanents: [
        { cardId: "u1", controller: "p1", location: BASE },
        { cardId: "ganker", controller: "p1", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });

    const result = standardMove(state, "p1", "u1", NORTH, ["ganker"]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.permanents.u1?.location).toEqual(NORTH);
    expect(result.state.permanents.ganker?.location).toEqual(NORTH);
    expect(result.events).toEqual([
      { type: "exhausted", playerId: "p1", cardIds: ["u1", "ganker"] },
      { type: "unitMoved", playerId: "p1", cardId: "u1", from: BASE, to: NORTH },
      { type: "unitMoved", playerId: "p1", cardId: "ganker", from: SOUTH, to: NORTH },
    ]);
  });

  /**
   * Each unit is still judged by its own origin: a group does not lend
   * Ganking to a unit that lacks it (R810.1.b).
   */
  it("refuses the group when one member would need Ganking it lacks", () => {
    const state = makeState({
      cards: [unit("u1"), unit("walker")],
      permanents: [
        { cardId: "u1", controller: "p1", location: BASE },
        { cardId: "walker", controller: "p1", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });

    expect(standardMove(state, "p1", "u1", NORTH, ["walker"])).toEqual({
      ok: false,
      reason: "invalidDestination",
    });
  });

  /** All or nothing: one member that cannot pay its exhaust sinks the action. */
  it("rejects the whole action if any unit is exhausted, and nothing moves", () => {
    const state = board();
    const tired: GameState = {
      ...state,
      permanents: {
        ...state.permanents,
        u2: { ...state.permanents.u2!, exhausted: true },
      },
    };

    const result = applyAction(tired, {
      type: "standardMove",
      playerId: "p1",
      cardId: "u1",
      destination: NORTH,
      alsoMove: ["u2"],
    });

    expect(result).toEqual({ ok: false, reason: "alreadyExhausted" });
    // State is immutable, so the fixture itself shows nothing moved.
    expect(tired.permanents.u1?.location).toEqual(BASE);
    expect(tired.permanents.u1?.exhausted).toBe(false);
  });

  it("rejects the whole action if any unit belongs to the opponent", () => {
    expect(standardMove(board(), "p1", "u1", NORTH, ["e1"])).toEqual({
      ok: false,
      reason: "sourceNotControlled",
    });
  });
});

/**
 * R144.1.b — "This action cannot be performed during a Closed State." A chain
 * with anything on it closes the state (R354.1).
 */
describe("a standard move while the chain is up (R144.1.b)", () => {
  function withChain(): GameState {
    const state = board();
    return {
      ...state,
      cards: { ...state.cards, spell: { ...unit("spell"), type: "spell" } },
      chain: [{ kind: "spell", cardId: "spell", controller: "p1", targets: [] }],
      priority: "p1",
    };
  }

  it("is refused for a single unit", () => {
    expect(
      applyAction(withChain(), {
        type: "standardMove",
        playerId: "p1",
        cardId: "u1",
        destination: SOUTH,
      }),
    ).toEqual({ ok: false, reason: "notOpenState" });
  });

  it("is refused for a group", () => {
    expect(standardMove(withChain(), "p1", "u1", SOUTH, ["u2"])).toEqual({
      ok: false,
      reason: "notOpenState",
    });
  });

  it("is allowed again once the chain is empty", () => {
    expect(standardMove({ ...withChain(), chain: [], priority: null }, "p1", "u1", SOUTH).ok).toBe(
      true,
    );
  });
});
