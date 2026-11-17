import { describe, expect, it } from "vitest";
import { alphaWildclaw } from "../src/decks/calm-unl.js";
import { vilemaw } from "../src/decks/vex.js";
import { characteristicsOf } from "../src/layers.js";
import type { GameState } from "../src/state.js";
import { makeState, unit } from "./fixtures.js";

/**
 * "With less Might than me" compares Might as it stands: R143.2.a.1 (2026-10-09), "Might" is Effective Might, every
 * Might-altering effect counted. The subject's Might is what the layer pipeline is computing when it asks, and it
 * used to read the subject's printed Might there: in a playtest against run 4 (2026-11-16) a 6 Might Rengar with
 * Onslaught (12) attacked Vilemaw (8) and dealt no combat damage.
 */
const NORTH = { kind: "battlefield" as const, id: "bf-north" };

function board(source: typeof vilemaw, sourceOwner: "p1" | "p2", subjectMight: number, buff: number): GameState {
  const state = makeState({
    cards: [{ ...source, id: "src" }, unit("subject", { name: "Subject", might: subjectMight })],
    permanents: [
      { cardId: "src", controller: sourceOwner, location: NORTH },
      { cardId: "subject", controller: "p1", location: NORTH },
    ],
    battlefields: ["bf-north"],
  });
  if (buff === 0) return state;
  return { ...state, modifiers: [{ id: "buff", targetId: "subject", modification: { layer: "arithmetic", op: "addMight", amount: buff }, duration: "thisTurn" }] };
}

describe("less Might than me, as Might stands", () => {
  it("Vilemaw silences a weaker enemy unit, and not one a buff has raised to its Might or past it", () => {
    expect(characteristicsOf(board(vilemaw, "p2", 6, 0), "subject").silenced).toBe(true);
    const raised = board(vilemaw, "p2", 6, 6);
    expect(characteristicsOf(raised, "subject").might).toBe(12);
    expect(characteristicsOf(raised, "subject").silenced).toBe(false);
    expect(characteristicsOf(board(vilemaw, "p2", 6, 2), "subject").silenced, "8 is not less than 8").toBe(false);
  });

  it("Vilemaw silences a unit a debuff has brought below it, though its printed Might is higher", () => {
    const lowered = board(vilemaw, "p2", 9, -2);
    expect(characteristicsOf(lowered, "subject").might).toBe(7);
    expect(characteristicsOf(lowered, "subject").silenced).toBe(true);
  });

  it("Alpha Wildclaw shields a weaker friendly unit here, and not one a buff has raised to its Might", () => {
    const shielded = (state: GameState) => characteristicsOf(state, "subject").restrictions.some((r) => r.what === "beChosen");
    expect(shielded(board(alphaWildclaw, "p1", 2, 0))).toBe(true);
    expect(shielded(board(alphaWildclaw, "p1", 2, 5))).toBe(false);
    expect(shielded(board(alphaWildclaw, "p1", 9, -3))).toBe(true);
  });
});
