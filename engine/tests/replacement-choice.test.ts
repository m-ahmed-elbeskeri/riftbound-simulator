import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, dealDamage, seq } from "../src/builders.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { killUnits } from "../src/combat.js";
import { zhonyasHourglass } from "../src/decks/akali.js";
import { guardianAngel } from "../src/decks/calm-sfd.js";
import { tacticalRetreat } from "../src/decks/order-unl.js";
import type { CardInstance } from "../src/state.js";
import { legalActions } from "../src/legal.js";
import type { GameState } from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";

const effectOfSpell = (card: CardInstance): Effect => {
  const ability = card.abilities.find((each) => each.kind === "activated");
  if (ability === undefined || ability.kind !== "activated") throw new Error(`${card.name} has no spell effect`);
  return ability.effect;
};

function take(state: GameState, action: Action): GameState {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return result.state;
}

/** Plays a spell that deals lethal damage to both friendly units at once. */
function bothDying(): GameState {
  const zap = unit("zap", {
    type: "spell",
    abilities: [{ ...activated([], seq(dealDamage(5, 0), dealDamage(5, 1))), targeting: { filters: [{ type: "unit" }, { type: "unit" }] } }],
  });
  let state = makeState({
    p1: { hand: ["zap"], runePool: pool({ energy: 5 }) },
    cards: [{ ...zhonyasHourglass, id: "zh" }, zap, unit("cheap", { might: 1 }), unit("star", { might: 4 })],
    permanents: [{ cardId: "zh" }, { cardId: "cheap" }, { cardId: "star" }],
  });
  state = take(state, { type: "playSpell", playerId: "p1", cardId: "zap", targets: ["cheap", "star"] });
  for (let i = 0; i < 6 && state.pending === null && state.chain.length > 0 && state.priority !== null; i += 1) {
    state = take(state, { type: "passPriority", playerId: state.priority });
  }
  return state;
}

describe("R372 — which of two simultaneous deaths a one-use replacement saves", () => {
  it("asks the controller, who can save the second unit instead of the first", () => {
    const asked = bothDying();
    expect(asked.pending?.prompt.kind).toBe("orderReplacements");
    const decline = legalActions(asked, "p1").find((a) => a.type === "decide" && a.targets?.[0] === "none");
    expect(decline).toBeDefined();
    let state = take(asked, decline!);
    for (let i = 0; i < 6 && state.pending !== null; i += 1) {
      state = take(state, legalActions(state, state.pending.player).find((a) => a.type === "decide")!);
    }
    expect(state.permanents.cheap).toBeUndefined();
    expect(state.permanents.star).toBeDefined();
    expect(state.permanents.zh).toBeUndefined();
  });

  it("asks only once: saving the first unit is final", () => {
    const asked = bothDying();
    const save = legalActions(asked, "p1").find((a) => a.type === "decide" && a.targets?.[0] === "zh");
    expect(save).toBeDefined();
    const state = take(asked, save!);
    expect(state.pending?.prompt.kind).not.toBe("orderReplacements");
    expect(state.permanents.zh).toBeUndefined();
    expect(Object.keys(state.permanents).filter((id) => id === "cheap" || id === "star")).toHaveLength(1);
  });
});

/**
 * R371.1 / R373.2 — only a replacement with no limit serves every death of a
 * batch (Soraka, Wanderer; Altar of Blood). These three say "the next time" or
 * spend themselves, so each saves one unit and no more.
 */
describe("one-use death replacements still save only once", () => {
  const friendly = (state: GameState) => ["a", "b", "c"].filter((id) => state.permanents[id] !== undefined);
  const killAll = (state: GameState, ids: string[] = ["a", "b", "c"]): GameState => {
    let outcome = killUnits(state, ids);
    const picks: Record<string, string> = {};
    for (let guard = 0; outcome.choice !== undefined && guard < 6; guard += 1) {
      // Take the real replacement whenever one is offered.
      picks[outcome.choice.cardId] = (outcome.choice.options.find((o) => o.sourceId !== "none") ?? outcome.choice.options[0]!).sourceId;
      outcome = killUnits(state, ids, picks);
    }
    return outcome.state;
  };
  const board = (extra: Parameters<typeof makeState>[0] = {}) =>
    makeState({
      ...extra,
      cards: [unit("a", { might: 2 }), unit("b", { might: 2 }), unit("c", { might: 2 }), ...(extra.cards ?? [])],
      permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }, ...(extra.permanents ?? [])],
    });

  it("Zhonya's Hourglass: three die together, one is recalled", () => {
    const done = killAll(board({ cards: [{ ...zhonyasHourglass, id: "zh" }], permanents: [{ cardId: "zh" }] }));
    expect(friendly(done)).toHaveLength(1);
    expect(done.permanents.zh).toBeUndefined();
  });
  it("Guardian Angel: only the unit wearing it, and only the once", () => {
    const done = killAll(board({ cards: [{ ...guardianAngel, id: "ga" }], permanents: [{ cardId: "ga", attachedTo: "a" }] }));
    expect(friendly(done)).toEqual(["a"]);
    expect(done.permanents.ga).toBeUndefined();
    // The Angel is gone: the next death is a death.
    expect(friendly(killAll(done, ["a"]))).toEqual([]);
  });
  it("Tactical Retreat: 'the next time it would die this turn', so the time after that it dies", () => {
    const shielded = execute(board(), effectOfSpell(tacticalRetreat), { controller: "p1", sourceId: "tr", targets: ["a"] }).state;
    const once = killAll(shielded);
    expect(friendly(once)).toEqual(["a"]);
    expect(friendly(killAll(once, ["a"]))).toEqual([]);
  });
});
