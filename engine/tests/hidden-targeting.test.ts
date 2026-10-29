import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, dealDamage, spell } from "../src/builders.js";
import { FREE } from "../src/cost.js";
import { blastconeFae, wagesOfPain } from "../src/decks/teemo.js";
import { legalActions } from "../src/legal.js";
import { seatOf } from "../src/state.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const P1_BASE: Location = { kind: "base", player: "p1" };

/** Wages of Pain — "Deal 3 to a unit at a battlefield." */
const WAGES: CardInstance = { ...wagesOfPain, id: "wages" };
/** Blastcone Fae — "When you play me, give a unit -2 [M] this turn…" */
const FAE: CardInstance = { ...blastconeFae, id: "fae" };
/** A [Hidden] spell whose only choice is an enemy unit, none of which is north. */
const SNIPE: CardInstance = {
  ...spell("snipe", "Snipe", FREE, dealDamage(1), ["hidden", "action"]),
  abilities: [
    {
      ...activated([], dealDamage(1), "action"),
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
    },
  ],
};

function run(state: GameState, actions: Action[]) {
  let current = state;
  for (const action of actions) {
    const result = applyAction(current, action);
    if (!result.ok) throw new Error(`rejected: ${result.reason}`);
    current = result.state;
  }
  return current;
}

/**
 * p1 holds bf-north with "guard" there; p2 holds bf-south with "foe" there
 * and "sentry" in base. `card` is either in p1's hand or hidden at bf-north
 * since last turn.
 */
function board(card: CardInstance, where: "hand" | "facedown"): GameState {
  const base = makeState({
    p1: {
      hand: where === "hand" ? [card.id] : [],
      mainDeck: ["a"],
      runePool: pool({ energy: 5, power: { mind: 2 } }),
    },
    p2: { mainDeck: ["b"] },
    cards: [
      card,
      unit("guard", { might: 4 }),
      unit("foe", { might: 4 }),
      unit("sentry", { might: 4 }),
      unit("a"),
      unit("b"),
    ],
    permanents: [
      { cardId: "guard", controller: "p1", location: NORTH },
      { cardId: "foe", controller: "p2", location: SOUTH },
      { cardId: "sentry", controller: "p2" },
    ],
    battlefields: [
      ["bf-north", "p1"],
      ["bf-south", "p2"],
    ],
  });
  return {
    ...base,
    turn: { ...base.turn, number: 2 },
    facedown:
      where === "facedown"
        ? { "bf-north": { cardId: card.id, controller: "p1", hiddenOnTurn: 1 } }
        : {},
  };
}

function castTargets(state: GameState, cardId: CardId): CardId[][] {
  return legalActions(state, "p1").flatMap((action) =>
    action.type === "playSpell" && action.cardId === cardId
      ? [action.targets ?? []]
      : [],
  );
}

function cast(cardId: CardId, target: CardId): Action {
  return { type: "playSpell", playerId: "p1", cardId, targets: [target] };
}

/**
 * R811.1.d.2 — "If a hidden spell … chooses any targets, those targets must be
 * chosen from among options at that battlefield…"
 */
describe("a hidden spell chooses at its battlefield (R811.1.d.2)", () => {
  it("may target a unit at the battlefield it was hidden at", () => {
    const state = run(board(WAGES, "facedown"), [cast("wages", "guard")]);

    expect(state.chain).toHaveLength(1);
  });

  it("may not reach a unit elsewhere while one qualifies there", () => {
    expect(applyAction(board(WAGES, "facedown"), cast("wages", "foe"))).toEqual({
      ok: false,
      reason: "invalidTarget",
    });
  });

  it("is offered only the battlefield's unit by legalActions", () => {
    expect(castTargets(board(WAGES, "facedown"), "wages")).toEqual([["guard"]]);
  });

  /**
   * "…unless the ability explicitly restricts targeting in a way that makes
   * this impossible." Approximated as: nothing there qualifies.
   */
  it("reaches anywhere when nothing at its battlefield qualifies", () => {
    const hidden = board(SNIPE, "facedown");

    expect(castTargets(hidden, "snipe").sort()).toEqual([["foe"], ["sentry"]]);
    expect(run(hidden, [cast("snipe", "sentry")]).chain).toHaveLength(1);
  });

  it("keeps its full reach when played from hand", () => {
    const fromHand = board(WAGES, "hand");

    expect(castTargets(fromHand, "wages").sort()).toEqual([["foe"], ["guard"]]);
    expect(run(fromHand, [cast("wages", "foe")]).chain).toHaveLength(1);
  });
});

/**
 * R811.1.d.2 — "…or a play effect of a hidden permanent…". Blastcone Fae's
 * "When you play me" is that play effect.
 */
describe("a hidden permanent's play effect chooses at its battlefield (R811.1.d.2)", () => {
  function played(where: "hand" | "facedown"): GameState {
    return run(board(FAE, where), [
      {
        type: "playUnitFromHand",
        playerId: "p1",
        cardId: "fae",
        destination: where === "facedown" ? NORTH : P1_BASE,
      },
    ]);
  }

  /** Passes priority until the play-effect's target prompt comes up. */
  function untilPrompt(state: GameState): GameState {
    let current = state;
    for (let step = 0; step < 6 && current.pending === null; step += 1) {
      const player = current.priority;
      if (player === null) break;
      current = run(current, [{ type: "passPriority", playerId: player }]);
    }
    return current;
  }

  it("is offered only what stands at that battlefield", () => {
    const state = untilPrompt(played("facedown"));

    expect(state.pending?.prompt.kind).toBe("chooseTargets");
    const legal =
      state.pending?.prompt.kind === "chooseTargets" ? state.pending.prompt.legal : [];
    expect([...legal].sort()).toEqual(["fae", "guard"]);
  });

  it("refuses a unit elsewhere", () => {
    const state = untilPrompt(played("facedown"));

    expect(
      applyAction(state, { type: "decide", playerId: "p1", targets: ["foe"] }),
    ).toMatchObject({ ok: false });
    expect(
      applyAction(state, { type: "decide", playerId: "p1", targets: ["guard"] }).ok,
    ).toBe(true);
  });

  it("reaches every unit when played from hand", () => {
    const state = untilPrompt(played("hand"));

    const legal =
      state.pending?.prompt.kind === "chooseTargets" ? state.pending.prompt.legal : [];
    expect([...legal].sort()).toEqual(["fae", "foe", "guard", "sentry"]);
    expect(seatOf(state, "p1").hand).toEqual([]);
  });
});
