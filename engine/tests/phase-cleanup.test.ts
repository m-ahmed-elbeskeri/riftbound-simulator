import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { readyRunes } from "../src/builders.js";
import type { GameEvent } from "../src/events.js";
import type { CardInstance, GameState } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { beginTurn } from "../src/tasks.js";
import { makeState, unit } from "./fixtures.js";

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/**
 * R319.2 — "After the game transitions between Phases" a Cleanup is
 * outstanding, and R194.2 wins in a cleanup. The Draw Phase of a player with an
 * empty deck burns them out (R315.4.b.1), and the point R432.2.c gives the
 * opponent has to be won in the cleanup that follows, whichever action ran the
 * turn up to its Main Phase.
 */
describe("a winning Burn Out ends the game in the action that scores it (R319.2, R194.2)", () => {
  /** "At the start of your Beginning Phase, ready a rune": with none, a trigger that only holds the turn. */
  const early: CardInstance = unit("early", {
    abilities: [{ kind: "triggered", trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" }, effect: readyRunes(1) }],
  });

  /** p2 is on 7 and ending their turn; p1's Main Deck is empty, one card in the trash. */
  const board = (withTrigger: boolean): GameState => {
    const base = makeState({
      p1: { mainDeck: [], trash: ["old"] },
      p2: { mainDeck: ["d1", "d2"], points: 7 },
      cards: [early, unit("old"), unit("d1"), unit("d2")],
      permanents: withTrigger ? [{ cardId: "early" }] : [],
    });
    return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
  };

  it("with nothing to hold the turn, ending it wins at once", () => {
    const { state, events } = take(board(false), { type: "endTurn", playerId: "p2" });
    expect(events.some((e) => e.type === "burnedOut")).toBe(true);
    expect(seatOf(state, "p2").points).toBe(8);
    expect(state.winner).toBe("p2");
  });

  it("a turn held by a Beginning Phase trigger and resumed by a pass wins in that pass", () => {
    const held = take(board(true), { type: "endTurn", playerId: "p2" }).state;
    expect(held.chain.map((item) => item.kind)).toEqual(["trigger"]);
    expect(held.winner).toBeNull();
    const first = take(held, { type: "passPriority", playerId: held.priority! }).state;
    const { state, events } = take(first, { type: "passPriority", playerId: first.priority! });
    expect(events.some((e) => e.type === "burnedOut")).toBe(true);
    expect(seatOf(state, "p2").points).toBe(8);
    expect(state.winner).toBe("p2");
  });

  it("the game's own turn start (beginTurn) wins too", () => {
    const { state } = beginTurn({ ...board(false), turn: { player: "p2", phase: "ending", number: 2 } }, "p1", 3);
    expect(seatOf(state, "p2").points).toBe(8);
    expect(state.winner).toBe("p2");
  });

  it("the win comes in the Draw Phase, before the Main Phase begins", () => {
    const { state, events } = take(board(false), { type: "endTurn", playerId: "p2" });
    expect(state.turn.phase).toBe("draw");
    expect(events.some((e) => e.type === "phaseBegan" && e.phase === "main")).toBe(false);
  });
});
