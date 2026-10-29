import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, kill } from "../src/builders.js";
import type { GameEvent } from "../src/events.js";
import { totalCostOf } from "../src/costing.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as irelia from "../src/decks/irelia.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { calm: 9, mind: 9 }, universalPower: 9 });

// ---------------------------------------------------------------------------
// The ledger: what this file fires, checked against `collection-abilities.ts`.
// ---------------------------------------------------------------------------

const EXERCISED = new Set<string>();
const UNDER_TEST = new Map<string, CardInstance>();

function record(events: GameEvent[]): void {
  for (const event of events) {
    if (event.type !== "abilityTriggered" && event.type !== "spellResolved") continue;
    const card = UNDER_TEST.get(event.cardId);
    if (card === undefined) continue;
    const kind = event.type === "abilityTriggered" ? "triggered" : "activated";
    card.abilities.forEach((ability, index) => {
      if (ability.kind === kind) EXERCISED.add(`${card.name}#${index}`);
    });
  }
}

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  record(result.events);
  if (action.type === "activateAbility") {
    const card = UNDER_TEST.get(action.sourceId);
    if (card?.abilities[action.abilityIndex]?.kind === "activated") {
      EXERCISED.add(`${card.name}#${action.abilityIndex}`);
    }
  }
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus, `prefer` picking an answer where wanted. */
function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options, state) ?? options[0];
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

const naming = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

/** p1 holds bf-north at the start of their turn, with `here` standing on it. */
function holding(cards: CardInstance[], here: string[], extra: Partial<GameState["players"]["p1"]> = {}): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"], ...extra },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: here.map((cardId) => ({ cardId, location: NORTH })),
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });


describe("Pyke, Returned", () => {
  const board = (at: Location) =>
    makeState({
      p1: { hand: ["k1", "k2"], runePool: RICH },
      cards: [as(irelia.pykeReturned, "pyke"), ...["k1", "k2"].map((id) => ({ ...unit(id, { type: "spell" as const }), abilities: [{ ...activated([], kill(0)), targeting: { filters: [{ type: "unit" as const }] } }] })), unit("e1"), unit("e2")],
      permanents: [{ cardId: "pyke", location: at }, { cardId: "e1", controller: "p2" }, { cardId: "e2", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
  it("at a battlefield: once each turn, an enemy unit dying plays a Gold", () => {
    const one = settle(play(board(NORTH), "k1", { targets: ["e1"] })).state;
    expect(unitsNamed(one, "Gold")).toHaveLength(1);
    const two = settle(play(one, "k2", { targets: ["e2"] })).state;
    expect(unitsNamed(two, "Gold")).toHaveLength(1);
  });
  it("not from base", () => {
    expect(unitsNamed(settle(play(board(BASE), "k1", { targets: ["e1"] })).state, "Gold")).toHaveLength(0);
  });
});

describe("Sunken Temple", () => {
  const conquer = (might: number) => {
    const state = makeState({
      p1: { mainDeck: ["d1"], runePool: pool({ energy: 1 }) },
      cards: [{ ...as(irelia.sunkenTemple, "bf-north") }, unit("ally", { might }), unit("d1")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), yes).state;
  };
  it("conquering here with a [Mighty] unit: may pay [1] to draw 1", () => expect(seatOf(conquer(5), "p1").hand).toEqual(["d1"]));
  it("not without one", () => expect(seatOf(conquer(4), "p1").hand).toEqual([]));
});

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["irelia"] ?? [])].sort());
  });
});
