import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, discard, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { controllerOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as bf from "../src/decks/battlefields-extra.js";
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
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });

const CHAOS_RICH = pool({ energy: 30, power: { chaos: 9, fury: 9 }, universalPower: 9 });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });

const legendCard = (id: string): CardInstance => ({ ...unit(id), type: "legend" });

describe("Startipped Peak", () => {
  it("when you hold here, may channel 1 rune exhausted", () => {
    const base = makeState({
      p1: { runeDeck: ["r1"] },
      cards: [as(bf.startippedPeak, "bf-north"), unit("ally"), runeCard("r1", "calm")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const theirs: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(theirs, { type: "endTurn", playerId: "p2" }), yes).state;
    expect(seatOf(done, "p1").runes).toContain("r1");
  });
});

describe("Hall of Legends", () => {
  it("when you conquer here, may pay [1] to ready your legend", () => {
    const state = makeState({
      p1: { legend: "leg", legendExhausted: true, runePool: pool({ energy: 1 }) },
      cards: [as(bf.hallOfLegends, "bf-north"), legendCard("leg"), unit("ally")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), yes).state;
    expect(seatOf(done, "p1").legendExhausted).toBe(false);
  });
});

describe("Amateur Recital", () => {
  it("when you hold here, may move a unit at a battlefield to its base", () => {
    const base = makeState({
      cards: [as(bf.amateurRecital, "bf-north"), unit("ally"), unit("foe")],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "foe", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    const theirs: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(theirs, { type: "endTurn", playerId: "p2" }), (o) => yes(o) ?? naming("foe")(o)).state;
    expect(done.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });
});

describe("Forbidding Waste", () => {
  it("a unit defending alone here has -2 Might", () => {
    const state = makeState({
      cards: [as(bf.forbiddingWaste, "bf-north"), unit("guard", { might: 5 }), unit("pair", { might: 5 }), unit("mate", { might: 1 })],
      permanents: [
        { cardId: "guard", controller: "p2", location: NORTH, designation: "defender" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    expect(mightOf(state, "guard")).toBe(3);
    const two: GameState = {
      ...state,
      permanents: { ...state.permanents, mate: { ...state.permanents.guard!, cardId: "mate" } },
    };
    expect(mightOf(two, "guard")).toBe(5);
  });
});

describe("Bandle Tree", () => {
  it("is a battlefield with no built ability yet", () => {
    expect(bf.bandleTree.type).toBe("battlefield");
  });
});

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["battlefields-extra"] ?? [])].sort());
  });
});
