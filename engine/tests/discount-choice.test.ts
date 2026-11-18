import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import { totalCostOf } from "../src/costing.js";
import { totals } from "../src/cost.js";
import { legalActions } from "../src/legal.js";
import type { GameState } from "../src/state.js";
import { ezrealProdigy } from "../src/decks/kennen.js";
import { bellowsBreath } from "../src/decks/mind-sfd.js";
import { makeState, pool, unit } from "./fixtures.js";

// Ezreal, Prodigy: "Optional additional costs you pay cost [1] or [A] less."
// The player chooses which (R355.1.a), where the cost has both: Bellows
// Breath's [Repeat] is [1][Mind].
describe("Ezreal, Prodigy's [1] or [A]", () => {
  const as = <T extends { id: string }>(card: T, id: string): T => ({ ...card, id });
  function board(withEzreal: boolean): GameState {
    return makeState({
      p1: { hand: ["breath"], runePool: pool({ energy: 6, power: { mind: 4 } }), mainDeck: ["d1"] },
      p2: { mainDeck: ["e1"] },
      cards: [as(bellowsBreath, "breath"), as(ezrealProdigy, "ezreal"), unit("foe", { might: 3 }), unit("d1"), unit("e1")],
      permanents: [
        ...(withEzreal ? [{ cardId: "ezreal", controller: "p1" as const }] : []),
        { cardId: "foe", controller: "p2" as const },
      ],
    });
  }
  const repeated = (state: GameState) =>
    legalActions(state, "p1").filter((a) => a.type === "playSpell" && a.cardId === "breath" && (a.payRepeats ?? []).length === 1);

  it("takes the [1] off the Repeat unless the play chooses the [A]", () => {
    const state = board(true);
    const energy = totalCostOf(state, "p1", "breath", { payRepeats: [0] });
    expect([energy.energy, energy.power.mind]).toEqual([1, 2]);
    const power = totalCostOf(state, "p1", "breath", { payRepeats: [0], discountPower: true });
    expect([power.energy, power.power.mind ?? 0, power.anyPower]).toEqual([2, 1, 0]);
  });

  it("offers the repeated play both ways, and pays what was chosen", () => {
    const state = board(true);
    const plays = repeated(state);
    expect(plays.some((a) => a.type === "playSpell" && a.discountPower === true)).toBe(true);
    expect(plays.some((a) => a.type === "playSpell" && a.discountPower === undefined)).toBe(true);
    const chosen = plays.find((a) => a.type === "playSpell" && a.discountPower === true)!;
    const res = applyAction(state, chosen);
    expect(res.ok, res.ok ? "" : res.reason).toBe(true);
    if (!res.ok) return;
    const left = totals(res.state.players.p1!.runePool);
    expect([left.energy, left.power.mind]).toEqual([4, 3]);
  });

  it("is no choice on the unrepeated play, nor without Ezreal", () => {
    const state = board(true);
    const plain = legalActions(state, "p1").filter((a) => a.type === "playSpell" && a.cardId === "breath" && (a.payRepeats ?? []).length === 0);
    expect(plain.length).toBeGreaterThan(0);
    expect(plain.some((a) => a.type === "playSpell" && a.discountPower === true)).toBe(false);
    const bare = board(false);
    expect(repeated(bare).some((a) => a.type === "playSpell" && a.discountPower === true)).toBe(false);
    const forced = applyAction(bare, { type: "playSpell", playerId: "p1", cardId: "breath", targets: [], payRepeats: [0], discountPower: true });
    expect(forced.ok).toBe(false);
  });
});
