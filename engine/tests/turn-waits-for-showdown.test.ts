import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { readyRunes } from "../src/builders.js";
import { thrillOfTheHunt } from "../src/decks/rengar.js";
import { legalActions } from "../src/legal.js";
import type { CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * R335 (2026-10-09) — "If there are no Outstanding Tasks, no pending Chain
 * Items, no ongoing Showdown, and it is any other phase of the turn, proceed
 * to the next substep, step, phase, or turn." R335.1: "If there are no
 * Outstanding Tasks, no pending Chain Items, and there is an ongoing
 * Showdown, the player with Focus receives priority."
 *
 * A showdown opens outside the Main Phase when a [Reaction] puts a unit on a
 * battlefield while a trigger of another phase holds the chain: here Thrill
 * of the Hunt, "Banish a friendly unit, then its owner plays it to any
 * battlefield", answering a Beginning or Ending Phase trigger.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const THRILL: CardInstance = { ...thrillOfTheHunt, id: "thrill" };

/** "At the start of your Beginning Phase, ready a rune": with none, a trigger that only holds the chain. */
const EARLY: CardInstance = unit("early", {
  abilities: [{ kind: "triggered", trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" }, effect: readyRunes(1) }],
});
/** The same at the start of the Ending Phase. */
const LATE: CardInstance = unit("late", {
  abilities: [{ kind: "triggered", trigger: { on: "phaseBegan", phase: "ending", subject: "controller" }, effect: readyRunes(1) }],
});

function take(state: GameState, action: Action): GameState {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return result.state;
}

function pass(state: GameState): GameState {
  return take(state, { type: "passPriority", playerId: state.priority! });
}

function passFocus(state: GameState): GameState {
  return take(state, { type: "passFocus", playerId: state.showdown!.focus });
}

/** Gives a player what Thrill of the Hunt costs, as tapping their runes would. */
function fund(state: GameState, player: PlayerId): GameState {
  const seat = seatOf(state, player);
  return {
    ...state,
    players: { ...state.players, [player]: { ...seat, runePool: pool({ energy: 2, power: { body: 1 } }) } },
  };
}

/**
 * p2 is ending turn 2. p1 holds bf-north with a 2 [M] "guard"; p2 has a 5 [M]
 * "raider" in base and Thrill of the Hunt in hand. `holder` is the unit whose
 * phase trigger will hold the chain.
 */
function board(holder: CardInstance, holderController: PlayerId): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"] },
    p2: { hand: ["thrill"], mainDeck: ["d3", "d4"] },
    cards: [THRILL, holder, unit("guard", { might: 2 }), unit("raider", { might: 5 }), unit("d1"), unit("d2"), unit("d3"), unit("d4")],
    permanents: [
      { cardId: holder.id, controller: holderController },
      { cardId: "guard", controller: "p1", location: NORTH },
      { cardId: "raider", controller: "p2" },
    ],
    battlefields: [["bf-north", "p1"], "bf-south"],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

/**
 * p1's turn 3 held in its Beginning Phase by EARLY, answered by p2 with Thrill
 * of the Hunt onto `where`, and the chain then resolved: the cleanup after it
 * opens the showdown.
 */
function thrilledInBeginningPhase(where: string): GameState {
  let state = take(board(EARLY, "p1"), { type: "endTurn", playerId: "p2" });
  expect(state.turn).toMatchObject({ player: "p1", phase: "beginning", number: 3 });
  expect(state.chain.map((item) => item.kind)).toEqual(["trigger"]);
  state = fund(pass(state), "p2");
  state = take(state, { type: "playSpell", playerId: "p2", cardId: "thrill", targets: ["raider", where] });
  while (state.chain.length > 0 && state.pending === null) state = pass(state);
  return state;
}

describe("the turn's steps wait for a showdown opened outside the Main Phase (R335)", () => {
  it("a combat in the Beginning Phase holds the Scoring, Channel, Draw and Main steps", () => {
    const state = thrilledInBeginningPhase("bf-north");

    expect(state.showdown).toMatchObject({ battlefieldId: "bf-north", attacker: "p2", focus: "p2", combat: true });
    expect(state.turn.phase).toBe("beginning");
    // Before, the Scoring Step ran inside the showdown: p1 held the
    // battlefield being fought over for a point, and drew.
    expect(seatOf(state, "p1").points).toBe(0);
    expect(seatOf(state, "p1").hand).toEqual([]);
    expect(state.tasks.map((task) => task.kind)).toEqual(["turnStep"]);
  });

  it("the player with Focus receives priority (R335.1), and the turn cannot be ended", () => {
    const state = thrilledInBeginningPhase("bf-north");

    expect(legalActions(state, "p2")).toContainEqual({ type: "passFocus", playerId: "p2" });
    expect(applyAction(state, { type: "passFocus", playerId: "p1" })).toMatchObject({ ok: false, reason: "notYourFocus" });
    expect(applyAction(state, { type: "endTurn", playerId: "p1" }).ok).toBe(false);
  });

  it("the combat is fought before the Scoring Step, so p1 cannot hold what p2 conquered", () => {
    let state = thrilledInBeginningPhase("bf-north");
    state = passFocus(passFocus(state));

    expect(state.permanents.guard).toBeUndefined();
    expect(state.battlefields["bf-north"]?.controller).toBe("p2");
    // The conquest is p2's point; the hold p1 would have scored is gone.
    expect(seatOf(state, "p2").points).toBe(1);
    expect(seatOf(state, "p1").points).toBe(0);
    // Then the turn goes on to its Main Phase: p1 drew.
    expect(state.showdown).toBeNull();
    expect(state.tasks).toEqual([]);
    expect(state.turn).toMatchObject({ player: "p1", phase: "main" });
    expect(seatOf(state, "p1").hand).toEqual(["d1"]);
  });

  it("a showdown without a combat holds the turn as well", () => {
    let state = thrilledInBeginningPhase("bf-south");

    expect(state.showdown).toMatchObject({ battlefieldId: "bf-south", attacker: "p2" });
    expect(state.showdown?.combat).toBeUndefined();
    expect(state.turn.phase).toBe("beginning");
    expect(seatOf(state, "p1").points).toBe(0);

    state = passFocus(passFocus(state));
    expect(state.battlefields["bf-south"]?.controller).toBe("p2");
    expect(seatOf(state, "p2").points).toBe(1);
    // p1 still holds bf-north in the Scoring Step that follows.
    expect(seatOf(state, "p1").points).toBe(1);
    expect(state.turn.phase).toBe("main");
  });

  it("a combat in the Ending Phase holds the Expiration Step and the next turn", () => {
    // p2 ends turn 2 with LATE out; p2 answers its own trigger.
    let state = take(board(LATE, "p2"), { type: "endTurn", playerId: "p2" });
    expect(state.turn).toMatchObject({ player: "p2", phase: "ending", number: 2 });
    state = fund(state, "p2");
    state = take(state, { type: "playSpell", playerId: "p2", cardId: "thrill", targets: ["raider", "bf-north"] });
    while (state.chain.length > 0 && state.pending === null) state = pass(state);

    expect(state.showdown).toMatchObject({ battlefieldId: "bf-north", attacker: "p2", combat: true });
    // Before, the turn passed to p1 with the combat still open.
    expect(state.turn).toMatchObject({ player: "p2", phase: "ending", number: 2 });

    state = passFocus(passFocus(state));
    expect(state.battlefields["bf-north"]?.controller).toBe("p2");
    expect(seatOf(state, "p2").points).toBe(1);
    // The Expiration Step healed the survivor after the combat, and p1's turn began.
    expect(state.permanents.raider?.damage).toBe(0);
    expect(state.turn).toMatchObject({ player: "p1", number: 3, phase: "main" });
  });
});
