import { describe, expect, it } from "vitest";
import { applyAction } from "../engine/src/actions.js";
import { bushwhackTrap } from "../engine/src/decks/chaos-rad.js";
import { makeState, unit } from "../engine/tests/fixtures.js";
import type { CardInstance, GameState } from "./engine.js";
import { HIDDEN, entities } from "./entities.js";
import { FEATURE_NAMES, features } from "./features.js";
import { legalMoves } from "./moves.js";
import { facedownText } from "./playtest/board.mjs";
import { boardView } from "./viewer/frames.js";

/**
 * Bushwhack Trap (R107.3.b.1, 2026-10-09) lets a Facedown Zone hold a second
 * card (`GameState.facedownExtra`). What a player and a bot see of it: the
 * summary features and the entities count both cards, the board view lists
 * the second beside the first (known to its controller only), the text client
 * says how many, and both can be played from face down.
 */

const fields: CardInstance[] = [unit("bf-north", { name: "North Ridge", type: "battlefield" })];
const NORTH = { kind: "battlefield", id: "bf-north" } as const;

/** p1 holds bf-north with a Trap there and two cards hidden at it, hidden last turn. */
function board(): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1"] },
    p2: { mainDeck: ["e1"] },
    cards: [
      ...fields,
      { ...bushwhackTrap, id: "trap" },
      unit("guard", { name: "Guard", might: 2 }),
      unit("h1", { name: "First Shade", keywords: ["hidden"], might: 2 }),
      unit("h2", { name: "Second Shade", keywords: ["hidden"], might: 3 }),
      unit("d1"),
      unit("e1"),
    ],
    permanents: [
      { cardId: "guard", location: NORTH },
      { cardId: "trap", location: NORTH },
    ],
    battlefields: [["bf-north", "p1"]],
  });
  return {
    ...base,
    turn: { player: "p1", phase: "main", number: 3 },
    facedown: { "bf-north": { cardId: "h1", controller: "p1", hiddenOnTurn: 2 } },
    facedownExtra: { "bf-north": [{ cardId: "h2", controller: "p1", hiddenOnTurn: 2 }] },
  };
}

const feature = (state: GameState, seat: "p1" | "p2", name: (typeof FEATURE_NAMES)[number]) =>
  features(state, seat)[FEATURE_NAMES.indexOf(name)];

describe("a second facedown card at one battlefield", () => {
  it("is counted by the summary features and listed as its own entity", () => {
    expect(feature(board(), "p1", "facedownMe")).toBe(2);
    expect(feature(board(), "p2", "facedownOpp")).toBe(2);
    expect(entities(board(), "p1").names.filter((n) => n === "First Shade" || n === "Second Shade")).toHaveLength(2);
    expect(entities(board(), "p2").names.filter((n) => n === HIDDEN)).toHaveLength(2);
  });

  it("shows in the board view beside the first, named only to its controller, and in the text client", () => {
    const mine = boardView(board(), [], "p2").battlefields[0]!;
    expect(mine.facedownCard?.name).toBe("First Shade");
    expect(mine.facedownExtra.map((c) => c?.name)).toEqual(["Second Shade"]);
    expect(facedownText(mine, "p1")).toBe(", facedown by ME 2 cards: First Shade, Second Shade");

    const theirs = boardView(board(), [], "p1").battlefields[0]!;
    expect(theirs.facedownCard).toBeNull();
    expect(theirs.facedownExtra).toEqual([null]);
    expect(facedownText(theirs, "p2")).toBe(", facedown by BOT 2 cards: hidden, hidden");
  });

  it("shows the other player's facedown cards while they may look at them (Scuttle Crab)", () => {
    const looking: GameState = {
      ...board(),
      modifiers: [{ id: "look-0-p2", targetId: "p2", modification: { layer: "ability", op: "seeFacedown" }, duration: "thisTurn" }],
    };
    const theirs = boardView(looking, [], "p1").battlefields[0]!;
    expect(theirs.facedownCard?.name).toBe("First Shade");
    expect(theirs.facedownExtra.map((c) => c?.name)).toEqual(["Second Shade"]);
    // The permission is the looker's own: the other player gains nothing from it.
    const other: GameState = { ...looking, modifiers: [{ ...looking.modifiers[0]!, targetId: "p1" }] };
    expect(boardView(other, [], "p1").battlefields[0]!.facedownCard).toBeNull();
  });

  it("a battlefield with one facedown card reads as it always did", () => {
    const one: GameState = { ...board() };
    delete one.facedownExtra;
    const view = boardView(one, [], "p2").battlefields[0]!;
    expect(view.facedownExtra).toEqual([]);
    expect(facedownText(view, "p1")).toBe(", facedown by ME First Shade");
  });

  it("both cards are offered as plays from face down", () => {
    const labels = legalMoves(board(), "p1")
      .filter((m) => m.kind === "play")
      .map((m) => m.label);
    expect(labels.some((l) => l.includes("First Shade"))).toBe(true);
    expect(labels.some((l) => l.includes("Second Shade"))).toBe(true);
  });

  it("when the Trap leaves, the choice of which card to trash is labelled as such", () => {
    // Take the Trap off the board by hand, then let a cleanup ask (R107.3.b.2).
    const state = board();
    const { trap: _trap, ...rest } = state.permanents;
    const result = applyAction({ ...state, permanents: rest }, { type: "endTurn", playerId: "p1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.pending?.prompt.kind).toBe("chooseFromRevealed");
    const labels = legalMoves(result.state, "p1").map((m) => m.label);
    expect(labels).toEqual(["chooseFromRevealed trash from face down [First Shade]", "chooseFromRevealed trash from face down [Second Shade]"]);
  });
});
