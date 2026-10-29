import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { totalCostOf } from "../src/costing.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { GameState, Location } from "../src/state.js";
import { block, perfectExecution } from "../src/decks/akali.js";
import { annieStubborn } from "../src/decks/chaos-ogn.js";
import { sandsweptTomb } from "../src/decks/neutral.js";
import { grimApothecary, kaisa } from "../src/decks/rengar.js";
import { starCrossed } from "../src/decks/vex.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * Two reports from real games, each reproduced through real actions.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/** Passes priority and focus (answering "no"/first to anything asked) until the game is quiet. */
function settle(from: { state: GameState; events: GameEvent[] }): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = options.find((a) => a.type === "decide" && a.perform === false) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    } else if (state.showdown !== null) {
      next = { type: "passFocus", playerId: state.showdown.focus };
    }
    if (next === undefined) break;
    const step = take(state, next);
    state = step.state;
    events.push(...step.events);
  }
  return { state, events };
}

// ---------------------------------------------------------------------------
// Report 1 — Perfect Execution's [Assault 3] in combat.
// ---------------------------------------------------------------------------

describe("Perfect Execution: a granted [Assault 3] counts in the combat damage total (R807)", () => {
  const board = (extra: Partial<Parameters<typeof makeState>[0]> = {}) =>
    makeState({
      p1: { hand: ["pe"], runePool: pool({ energy: 3, power: { fury: 1 } }) },
      cards: [
        { ...perfectExecution, id: "pe" },
        { ...kaisa, id: "kaisa" },
        { ...annieStubborn, id: "annie" },
        unit("yi", { might: 20 }),
      ],
      permanents: [{ cardId: "kaisa" }, { cardId: "annie" }, { cardId: "yi", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
      ...extra,
    });
  const combat = (events: GameEvent[]) => {
    const dealt = events.find((e) => e.type === "combatDamageDealt");
    if (dealt === undefined || dealt.type !== "combatDamageDealt") throw new Error("no combat damage");
    return dealt;
  };

  it("cast at base, then both units move in together: 4 + 3 (Assault) + 3 = 10", () => {
    const cast = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "pe", targets: ["kaisa"] }));
    // R807.1.b — the keyword and its value are on the unit, but worth nothing
    // until it is an attacker.
    expect(characteristicsOf(cast.state, "kaisa").assault).toBe(3);
    expect(mightOf(cast.state, "kaisa")).toBe(4);

    const moved = take(cast.state, { type: "standardMove", playerId: "p1", cardId: "kaisa", destination: NORTH, alsoMove: ["annie"] });
    // In the showdown, designated: the Might on show already includes it.
    expect(moved.state.permanents.kaisa?.designation).toBe("attacker");
    expect(mightOf(moved.state, "kaisa")).toBe(7);
    expect(mightOf(moved.state, "annie")).toBe(3);

    const fought = settle(moved);
    expect(combat(fought.events).attackerMight).toBe(10);
    expect(fought.state.permanents.yi?.damage ?? 0).toBe(0); // healed after combat (R466.1.a.1)
    expect(fought.events.find((e) => e.type === "damageDealt" && e.cardId === "yi")).toMatchObject({ amount: 10 });
  });

  it("the same with Annie named first in the move, and with Kai'Sa attacking alone", () => {
    const cast = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "pe", targets: ["kaisa"] }));
    const together = settle(take(cast.state, { type: "standardMove", playerId: "p1", cardId: "annie", destination: NORTH, alsoMove: ["kaisa"] }));
    expect(combat(together.events).attackerMight).toBe(10);
    const alone = settle(take(cast.state, { type: "standardMove", playerId: "p1", cardId: "kaisa", destination: NORTH }));
    expect(combat(alone.events).attackerMight).toBe(7);
  });

  it("cast on the unit that then stays home, it adds nothing: only an attacker has Assault's Might", () => {
    const cast = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "pe", targets: ["annie"] }));
    const fought = settle(take(cast.state, { type: "standardMove", playerId: "p1", cardId: "kaisa", destination: NORTH }));
    expect(combat(fought.events).attackerMight).toBe(4);
  });

  it("during the showdown it cannot be cast at all: it has neither [Action] nor [Reaction]", () => {
    const moved = take(board(), { type: "standardMove", playerId: "p1", cardId: "kaisa", destination: NORTH, alsoMove: ["annie"] });
    expect(moved.state.showdown).not.toBeNull();
    const result = applyAction(moved.state, { type: "playSpell", playerId: "p1", cardId: "pe", targets: ["kaisa"] });
    expect(result.ok).toBe(false);
    expect(legalActions(moved.state, "p1").some((a) => a.type === "playSpell" && a.cardId === "pe")).toBe(false);
    // Unbuffed, the two deal 4 + 3 = 7: what the game's log showed.
    expect(combat(settle(moved).events).attackerMight).toBe(7);
  });

  it("Block, the same slip: [Shield 3] is worth 3 to a defender (R814)", () => {
    const base = makeState({
      p1: { hand: ["block"], runePool: pool({ energy: 2 }) },
      cards: [{ ...block, id: "block" }, { ...kaisa, id: "kaisa" }],
      permanents: [{ cardId: "kaisa", location: NORTH, designation: "defender" }],
      battlefields: [["bf-north", "p1"]],
    });
    const cast = settle(take(base, { type: "playSpell", playerId: "p1", cardId: "block", targets: ["kaisa"] }));
    expect(characteristicsOf(cast.state, "kaisa").shield).toBe(3);
    expect(mightOf(cast.state, "kaisa")).toBe(7);
  });

  it("on a defender it adds nothing either: 4 + 3 = 7 with the keyword on Kai'Sa (R807.1.b)", () => {
    // p2's turn; p1's Kai'Sa and Annie hold the battlefield and are attacked.
    const base = board({
      permanents: [
        { cardId: "kaisa", location: NORTH },
        { cardId: "annie", location: NORTH },
        { cardId: "yi", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const granted: GameState = {
      ...base,
      turn: { ...base.turn, player: "p2" },
      modifiers: [
        { id: "pe-grant", targetId: "kaisa", modification: { layer: "ability", op: "grantKeyword", keyword: "assault", value: 3 }, duration: "thisTurn" },
      ],
    };
    const fought = settle(take(granted, { type: "standardMove", playerId: "p2", cardId: "yi", destination: NORTH }));
    expect(combat(fought.events).defenderMight).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// Report 2 — Sandswept Tomb and Star-Crossed.
// ---------------------------------------------------------------------------

describe("Sandswept Tomb: Star-Crossed choosing a friendly unit here costs [A] less (R356.4)", () => {
  /** p1's `fan` at the Tomb; `home` at p1's base and `foe` at p2's. */
  const board = (controller: "p1" | "p2" | null, energy = 3) =>
    makeState({
      p1: { hand: ["sc", "grim"], runePool: pool({ energy }) },
      cards: [
        { ...sandsweptTomb, id: "bf-north" },
        { ...starCrossed, id: "sc" },
        { ...grimApothecary, id: "grim" },
        unit("fan", { might: 2 }),
        unit("home", { might: 2 }),
        unit("foe", { might: 9 }),
      ],
      permanents: [{ cardId: "fan", location: NORTH }, { cardId: "home" }, { cardId: "foe", controller: "p2" }],
      battlefields: [controller === null ? "bf-north" : ["bf-north", controller]],
    });

  it("the [A] comes off Star-Crossed's [Chaos], its only Power (R135.2.e.5, R356.4.f.1's example)", () => {
    for (const controller of ["p1", "p2", null] as const) {
      const state = board(controller);
      expect(totalCostOf(state, "p1", "sc", { targets: ["fan", "foe"] })).toEqual({ energy: 3, power: { chaos: 0 }, anyPower: 0 });
      // The friendly choice is elsewhere, so nothing chosen is "here".
      expect(totalCostOf(state, "p1", "sc", { targets: ["home", "foe"] })).toEqual({ energy: 3, power: { chaos: 1 }, anyPower: 0 });
    }
  });

  it("a unit played here by [Ambush] earns the discount like any other, paid with Energy alone", () => {
    // Six Energy and no Power: [3] for Grim Apothecary, [3] for the spell.
    const played = settle(take(board("p1", 6), { type: "playUnitFromHand", playerId: "p1", cardId: "grim", destination: NORTH }));
    expect(played.state.permanents.grim?.location).toEqual(NORTH);
    expect(totalCostOf(played.state, "p1", "sc", { targets: ["grim", "foe"] })).toEqual({ energy: 3, power: { chaos: 0 }, anyPower: 0 });

    for (const friendly of ["grim", "fan"]) {
      const cast = settle(take(played.state, { type: "playSpell", playerId: "p1", cardId: "sc", targets: [friendly, "foe"] }));
      expect(cast.state.permanents[friendly], friendly).toBeUndefined();
      expect(cast.state.permanents.foe, friendly).toBeUndefined();
    }
    // Without a friendly unit here among its choices, the [Chaos] is owed.
    const refused = applyAction(played.state, { type: "playSpell", playerId: "p1", cardId: "sc", targets: ["home", "foe"] });
    expect(refused.ok).toBe(false);
  });

  it("an enemy unit here is not friendly to the spell, whoever holds the battlefield", () => {
    const base = board("p2");
    const state: GameState = { ...base, permanents: { ...base.permanents, foe: { ...base.permanents.foe!, location: NORTH } } };
    expect(totalCostOf(state, "p1", "sc", { targets: ["home", "foe"] }).power).toEqual({ chaos: 1 });
    // Both chosen units here, one of them friendly: once, not once per unit.
    expect(totalCostOf(state, "p1", "sc", { targets: ["fan", "foe"] }).power).toEqual({ chaos: 0 });
    // The opponent casting it the other way round: `foe` is the friendly one.
    expect(totalCostOf(state, "p2", "sc", { targets: ["foe", "fan"] }).power).toEqual({ chaos: 0 });
  });

  it("legalActions offers exactly the discounted casts to a player with no Power", () => {
    const state = board("p1", 3);
    const offered = legalActions(state, "p1")
      .filter((a) => a.type === "playSpell" && a.cardId === "sc")
      .map((a) => (a.type === "playSpell" ? a.targets : []));
    expect(offered).toEqual([["fan", "foe"]]);
  });
});
