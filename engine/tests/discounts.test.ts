import { describe, expect, it } from "vitest";
import { costAura } from "../src/builders.js";
import { totalCostOf } from "../src/costing.js";
import type { CardInstance, Cost, GameState, Location } from "../src/state.js";
import { heraldOfScales } from "../src/decks/body-ogn.js";
import { ireliaGraceful, vexCheerless } from "../src/decks/chaos-sfd.js";
import { skySplitter } from "../src/decks/fury-ogn.js";
import { batteringRam } from "../src/decks/fury-sfd.js";
import { eagerApprentice } from "../src/decks/mind-ogn.js";
import { appliedResearchers } from "../src/decks/mind-ven.js";
import { sandsweptTomb } from "../src/decks/neutral.js";
import { makeState, unit } from "./fixtures.js";

/**
 * Every discount card held to its text and to R356.4:
 *  - R135.2.e.5 / R356.4.f.1's example: "[A] less" comes off Power of any
 *    domain, a card's own [C] included;
 *  - R356.4.e: "If a discount applies a minimum cost, that minimum applies
 *    only to that discount", and never makes a card dearer;
 *  - R356.4.c.1 / R356.4.d.1: discounts "may be applied in any order", so the
 *    player gets the order that pays least (R356.4.e's own example).
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const price = (energy: number, power: Cost["power"] = {}, anyPower = 0): Cost => ({ energy, power, anyPower });
const spell = (id: string, cost: Cost): CardInstance => unit(id, { type: "spell", cost });

describe("Vex, Cheerless: friendly spells cost [1][A] less to a minimum of [1], enemy spells [1][A] more", () => {
  const board = (cost: Cost, inCombat = true) =>
    makeState({
      cards: [{ ...vexCheerless, id: "vex" }, spell("s", cost)],
      permanents: [{ cardId: "vex", location: NORTH, ...(inCombat ? { designation: "attacker" as const } : {}) }],
      battlefields: ["bf-north"],
    });
  it("the [A] comes off the spell's Domain Power when it has no [A] of its own", () => {
    expect(totalCostOf(board(price(3, { chaos: 1 })), "p1", "s")).toEqual(price(2, { chaos: 0 }));
    expect(totalCostOf(board(price(3, {}, 1)), "p1", "s")).toEqual(price(2));
    // One [A] only: a spell with two Power still owes one.
    expect(totalCostOf(board(price(3, { chaos: 2 })), "p1", "s")).toEqual(price(2, { chaos: 1 }));
  });
  it("the minimum of [1] is on the Energy: it stops there, the Power still comes off", () => {
    expect(totalCostOf(board(price(1, { chaos: 1 })), "p1", "s")).toEqual(price(1, { chaos: 0 }));
  });
  it("a spell already under the minimum is not made dearer", () => {
    expect(totalCostOf(board(price(0, { chaos: 1 })), "p1", "s")).toEqual(price(0, { chaos: 0 }));
  });
  it("enemy spells cost [1][A] more, and nothing changes while she is out of combat", () => {
    expect(totalCostOf(board(price(3, { chaos: 1 })), "p2", "s")).toEqual(price(4, { chaos: 1 }, 1));
    expect(totalCostOf(board(price(3, { chaos: 1 }), false), "p1", "s")).toEqual(price(3, { chaos: 1 }));
    expect(totalCostOf(board(price(3, { chaos: 1 }), false), "p2", "s")).toEqual(price(3, { chaos: 1 }));
  });
});

describe("Applied Researchers: empowered, your spells cost [1][A] less, to a minimum of [1]", () => {
  const board = (cost: Cost) => {
    const base = makeState({ cards: [{ ...appliedResearchers, id: "ar" }, spell("s", cost)], permanents: [{ cardId: "ar" }] });
    return { ...base, permanents: { ...base.permanents, ar: { ...base.permanents.ar!, empowered: true as const } } };
  };
  it("reads as Vex does: Energy floored at [1] and never raised, [A] off Domain Power", () => {
    expect(totalCostOf(board(price(2, { mind: 1 })), "p1", "s")).toEqual(price(1, { mind: 0 }));
    expect(totalCostOf(board(price(1, { mind: 1 })), "p1", "s")).toEqual(price(1, { mind: 0 }));
    expect(totalCostOf(board(price(0, { mind: 1 })), "p1", "s")).toEqual(price(0, { mind: 0 }));
    // An opponent's spells are not "your spells".
    expect(totalCostOf(board(price(2, { mind: 1 })), "p2", "s")).toEqual(price(2, { mind: 1 }));
  });
});

describe("Herald of Scales: your Dragons' Energy costs are reduced by [2], to a minimum of [1]", () => {
  const board = (energy: number, tags: string[] = ["Dragon"]) =>
    makeState({ cards: [{ ...heraldOfScales, id: "hs" }, unit("d", { tags, cost: price(energy, { body: 1 }) })], permanents: [{ cardId: "hs" }] });
  it("Energy only, floored at [1], a cheaper Dragon untouched, a non-Dragon untouched", () => {
    expect(totalCostOf(board(5), "p1", "d")).toEqual(price(3, { body: 1 }));
    expect(totalCostOf(board(2), "p1", "d")).toEqual(price(1, { body: 1 }));
    expect(totalCostOf(board(1), "p1", "d")).toEqual(price(1, { body: 1 }));
    expect(totalCostOf(board(0), "p1", "d")).toEqual(price(0, { body: 1 }));
    expect(totalCostOf(board(5, ["Cat"]), "p1", "d")).toEqual(price(5, { body: 1 }));
  });
});

describe("Irelia, Graceful: your spells that choose me cost [1] or [A] less", () => {
  const board = (cost: Cost) =>
    makeState({ cards: [{ ...ireliaGraceful, id: "ir" }, spell("s", cost), unit("other")], permanents: [{ cardId: "ir" }, { cardId: "other" }] });
  it("one or the other: the Energy when there is any, a Power when there is none", () => {
    expect(totalCostOf(board(price(2, { chaos: 1 })), "p1", "s", { targets: ["ir"] })).toEqual(price(1, { chaos: 1 }));
    expect(totalCostOf(board(price(0, { chaos: 1 })), "p1", "s", { targets: ["ir"] })).toEqual(price(0, { chaos: 0 }));
    expect(totalCostOf(board(price(2, { chaos: 1 })), "p1", "s", { targets: ["other"] })).toEqual(price(2, { chaos: 1 }));
  });
});

describe("Sandswept Tomb: a spell choosing a unit here friendly to it costs [A] less", () => {
  it("the [A] comes off the spell's Domain Power", () => {
    const state = makeState({
      cards: [{ ...sandsweptTomb, id: "bf-north" }, spell("s", price(2, { calm: 1 })), unit("mine")],
      permanents: [{ cardId: "mine", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(totalCostOf(state, "p1", "s", { targets: ["mine"] })).toEqual(price(2, { calm: 0 }));
    expect(totalCostOf(state, "p1", "s", { targets: [] })).toEqual(price(2, { calm: 1 }));
  });
});

describe("a waiting 'your next card costs [2][A][A] less' (Astral Heron)", () => {
  it("takes the [A][A] off Domain Power", () => {
    const base = makeState({ cards: [spell("s", price(3, { calm: 2 }))] });
    const state: GameState = { ...base, pendingDiscounts: [{ player: "p1", reduce: price(2, {}, 2) }] };
    expect(totalCostOf(state, "p1", "s")).toEqual(price(1, { calm: 0 }));
  });
});

describe("R356.4.e: a minimum belongs to its own discount, and the order is the player's", () => {
  it("the rule's example: Eager Apprentice first (8 to 7), then Sky Splitter's own (to 0)", () => {
    const state = makeState({
      cards: [{ ...eagerApprentice, id: "ea" }, { ...skySplitter, id: "sky" }, unit("big", { might: 7 })],
      permanents: [{ cardId: "ea", location: NORTH }, { cardId: "big" }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(totalCostOf(state, "p1", "sky").energy).toBe(0);
  });
  it("Eager Apprentice only at a battlefield, and never below its own [1]", () => {
    const at = (location: Location | undefined, energy: number) =>
      totalCostOf(
        makeState({
          cards: [{ ...eagerApprentice, id: "ea" }, spell("s", price(energy))],
          permanents: [{ cardId: "ea", ...(location !== undefined ? { location } : {}) }],
          battlefields: [["bf-north", "p1"]],
        }),
        "p1",
        "s",
      ).energy;
    expect(at(NORTH, 3)).toBe(2);
    expect(at(NORTH, 1)).toBe(1);
    expect(at(NORTH, 0)).toBe(0);
    expect(at(undefined, 3)).toBe(3);
  });
  it("one aura's minimum does not hold back another aura's discount", () => {
    // Eager Apprentice takes the [2] spell to its floor of [1]; Irelia's
    // discount has no floor, so it takes the last Energy.
    const state = makeState({
      cards: [{ ...eagerApprentice, id: "ea" }, { ...ireliaGraceful, id: "ir" }, spell("s", price(2))],
      permanents: [{ cardId: "ea", location: NORTH }, { cardId: "ir" }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(totalCostOf(state, "p1", "s", { targets: ["ir"] }).energy).toBe(0);
  });
  it("whatever order the board lists them in", () => {
    const loose = unit("loose", { abilities: [costAura({ affects: "friendly", match: { type: "spell" }, reduce: { energy: 1 } })] });
    for (const order of [["loose", "ea"], ["ea", "loose"]]) {
      const state = makeState({
        cards: [{ ...eagerApprentice, id: "ea" }, loose, spell("s", price(2))],
        permanents: order.map((cardId) => ({ cardId, location: NORTH })),
        battlefields: [["bf-north", "p1"]],
      });
      expect(totalCostOf(state, "p1", "s").energy, order.join(" then ")).toBe(0);
    }
  });
  it("two floors: the higher one is applied first", () => {
    const high = unit("high", { abilities: [costAura({ affects: "friendly", match: { type: "spell" }, reduce: { energy: 3 }, minimum: { energy: 2 } })] });
    const low = unit("low", { abilities: [costAura({ affects: "friendly", match: { type: "spell" }, reduce: { energy: 1 }, minimum: { energy: 1 } })] });
    for (const order of [["high", "low"], ["low", "high"]]) {
      const state = makeState({ cards: [high, low, spell("s", price(4))], permanents: order.map((cardId) => ({ cardId })) });
      expect(totalCostOf(state, "p1", "s").energy, order.join(" then ")).toBe(1);
    }
  });
  it("Battering Ram's own 'to a minimum of [1]' does not hold back a board discount with no floor", () => {
    const loose = unit("loose", { abilities: [costAura({ affects: "friendly", match: { type: "unit" }, reduce: { energy: 1 } })] });
    const base = makeState({ p1: { hand: ["ram"] }, cards: [{ ...batteringRam, id: "ram" }, loose], permanents: [{ cardId: "loose" }] });
    const played = (count: number): GameState => ({ ...base, playedThisTurn: { p1: Array.from({ length: count }, (_, i) => `c${i}`) } });
    // Printed [5]. Nothing played: only the board's [1].
    expect(totalCostOf(played(0), "p1", "ram").energy).toBe(4);
    // Nine played: its own discount stops at [1], then the board's takes that.
    expect(totalCostOf(played(9), "p1", "ram").energy).toBe(0);
    // Without the board discount, [1] is where it stops.
    const alone: GameState = { ...played(9), permanents: {} };
    expect(totalCostOf(alone, "p1", "ram").energy).toBe(1);
  });
});
