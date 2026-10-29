import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, discard, draw, kill, modifyMight } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { controllerOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as chaos from "../src/decks/chaos-sfd.js";
import { totalCostOf } from "../src/costing.js";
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

const move = (state: GameState, cardId: string, destination: Location = NORTH) =>
  take(state, { type: "standardMove", playerId: "p1", cardId, destination });
const activate = (state: GameState, sourceId: string, abilityIndex: number, targets?: string[]) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...(targets ? { targets } : {}) });

describe("Ancient Warmonger", () => {
  it("has [Assault] equal to the enemy units here", () => {
    const base = makeState({
      cards: [as(chaos.ancientWarmonger, "aw"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "aw", location: NORTH, designation: "attacker" }, { cardId: "e1", controller: "p2", location: NORTH }, { cardId: "e2", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    expect(mightOf(base, "aw")).toBe(6);
  });
});

describe("Beast Below", () => {
  it("returns another friendly unit and an enemy unit", () => {
    const state = makeState({
      p1: { hand: ["bb"], runePool: CHAOS_RICH },
      cards: [as(chaos.beastBelow, "bb"), unit("mine"), unit("foe")],
      permanents: [{ cardId: "mine" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(playUnit(state, "bb"), (o) => naming("mine")(o) ?? naming("foe")(o)).state;
    expect(seatOf(done, "p1").hand).toEqual(["mine"]);
    expect(seatOf(done, "p2").hand).toEqual(["foe"]);
  });
});

describe("Black Market Broker", () => {
  it("a card played from face down makes a Gold token", () => {
    const base = makeState({
      p1: { runePool: CHAOS_RICH },
      cards: [as(chaos.blackMarketBroker, "bmb"), unit("hidden-one", { keywords: ["hidden"] })],
      permanents: [{ cardId: "bmb", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { ...base.turn, number: 2 }, facedown: { "bf-north": { cardId: "hidden-one", controller: "p1", hiddenOnTurn: 1 } } };
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "hidden-one", destination: NORTH })).state;
    expect(unitsNamed(done, "Gold").length).toBe(1);
  });
});

describe("Corrupt Enforcer", () => {
  it("discards when it moves to a battlefield, draws when it wins a combat", () => {
    const state = makeState({
      p1: { hand: ["junk"], mainDeck: ["d1"] },
      cards: [as(chaos.corruptEnforcer, "ce"), unit("junk"), unit("d1"), unit("foe", { might: 1 })],
      permanents: [{ cardId: "ce" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(move(state, "ce")).state;
    expect(seatOf(done, "p1").trash).toContain("junk");
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

describe("Draven, Audacious", () => {
  it("scores the first combat he wins each turn", () => {
    const state = makeState({
      cards: [as(chaos.dravenAudacious, "dr"), unit("foe", { might: 1 })],
      permanents: [{ cardId: "dr" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    // One for the conquer, one for his win.
    expect(seatOf(settle(move(state, "dr")).state, "p1").points).toBe(2);
  });
  it("when he dies in combat, the opponent scores 1", () => {
    const state = makeState({
      cards: [as(chaos.dravenAudacious, "dr"), unit("wall", { might: 20 })],
      permanents: [{ cardId: "dr" }, { cardId: "wall", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(seatOf(settle(move(state, "dr")).state, "p2").points).toBe(1);
  });
});

describe("Fae Porter", () => {
  it("moving to a battlefield, may pay [Chaos] to bring a friendly unit along", () => {
    const state = makeState({
      p1: { runePool: CHAOS_RICH },
      cards: [as(chaos.faePorter, "fp"), unit("ally")],
      permanents: [{ cardId: "fp" }, { cardId: "ally" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(move(state, "fp"), (o) => yes(o) ?? naming("ally")(o)).state;
    expect(done.permanents.ally?.location).toEqual(NORTH);
  });
});

describe("Harpoon Squad", () => {
  it("gets +2 Might this turn when it moves from a battlefield", () => {
    const state = makeState({ cards: [as(chaos.harpoonSquad, "hs")], permanents: [{ cardId: "hs", location: NORTH }], battlefields: [["bf-north", "p1"]] });
    expect(mightOf(settle(move(state, "hs", BASE)).state, "hs")).toBe(6);
  });
});

describe("Irelia, Graceful", () => {
  it("your spells that choose her cost [1] less", () => {
    const pump = spellDoing("pump", modifyMight(1, "thisTurn"), [{ type: "unit" }]);
    const state = makeState({
      p1: { hand: ["pump"], runePool: pool({ energy: 1 }) },
      cards: [as(chaos.ireliaGraceful, "ir"), { ...pump, cost: { energy: 2, power: {}, anyPower: 0 } }, unit("other")],
      permanents: [{ cardId: "ir" }, { cardId: "other" }],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "pump", targets: ["ir"] }).ok).toBe(true);
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "pump", targets: ["other"] }).ok).toBe(false);
  });
});

describe("Jae Medarda and Spirit Wheel", () => {
  it("Jae draws 1 when you choose him with a spell; Spirit Wheel may pay [1] to draw too", () => {
    const pump = spellDoing("pump", modifyMight(1, "thisTurn"), [{ type: "unit" }]);
    const state = makeState({
      p1: { hand: ["pump"], mainDeck: ["d1", "d2"], runePool: CHAOS_RICH },
      cards: [as(chaos.jaeMedarda, "jae"), as(chaos.spiritWheel, "sw"), pump, unit("d1"), unit("d2")],
      permanents: [{ cardId: "jae" }, { cardId: "sw" }],
    });
    const done = settle(play(state, "pump", { targets: ["jae"] }), yes).state;
    expect(seatOf(done, "p1").hand.length).toBe(2);
    expect(done.permanents.sw?.exhausted).toBe(true);
  });
});

describe("Loyal Pup", () => {
  it("when you defend at a battlefield, may move there", () => {
    const state = makeState({
      cards: [as(chaos.loyalPup, "pup"), unit("guard", { might: 9 }), unit("raider")],
      permanents: [{ cardId: "pup", controller: "p2" }, { cardId: "guard", controller: "p2", location: NORTH }, { cardId: "raider" }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(move(state, "raider"), yes).state;
    expect(done.permanents.pup?.location).toEqual(NORTH);
  });
});

describe("Master Bingwen", () => {
  it("has [Weaponmaster]", () => {
    const state = makeState({ cards: [as(chaos.masterBingwen, "mb")], permanents: [{ cardId: "mb" }] });
    expect(keywordsOf(state, "mb")).toContain("weaponmaster");
  });
});

describe("Overzealous Fan", () => {
  it("defending, may kill itself to send an attacker home", () => {
    const state = makeState({
      cards: [as(chaos.overzealousFan, "fan"), unit("raider", { might: 9 })],
      permanents: [{ cardId: "fan", controller: "p2", location: NORTH }, { cardId: "raider" }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(move(state, "raider"), (o) => yes(o) ?? naming("raider")(o)).state;
    expect(done.permanents.fan).toBeUndefined();
    expect(done.permanents.raider?.location).toEqual(BASE);
  });
});

describe("Sivir, Mercenary", () => {
  it("+2 Might and [Ganking] once you have spent [A][A] this turn", () => {
    const base = makeState({ cards: [as(chaos.sivirMercenary, "siv")], permanents: [{ cardId: "siv" }] });
    expect(mightOf(base, "siv")).toBe(4);
    const spent: GameState = { ...base, players: { ...base.players, p1: { ...base.players.p1!, powerSpentThisTurn: 2 } } };
    expect(mightOf(spent, "siv")).toBe(6);
    expect(keywordsOf(spent, "siv")).toContain("ganking");
  });
  it("Power paid for a play is counted", () => {
    const state = makeState({ p1: { hand: ["s"], runePool: pool({ power: { chaos: 2 } }) }, cards: [{ ...spellDoing("s", draw(0)), cost: { energy: 0, power: { chaos: 2 }, anyPower: 0 } }] });
    expect(seatOf(play(state, "s").state, "p1").powerSpentThisTurn).toBe(2);
  });
});

describe("Windsinger", () => {
  it("may return another unit at a battlefield with 3 Might or less", () => {
    const state = makeState({
      p1: { hand: ["ws"], runePool: CHAOS_RICH },
      cards: [as(chaos.windsinger, "ws"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(seatOf(settle(playUnit(state, "ws"), (o) => yes(o) ?? naming("foe")(o)).state, "p2").hand).toEqual(["foe"]);
  });
  /** R359.3.e, for abilities — a target pumped past 3 Might in response is no longer legal. */
  it("leaves a unit pumped past 3 Might in response", () => {
    const pump: CardInstance = { ...unit("pump", { type: "spell", keywords: ["reaction"] }), abilities: [{ ...activated([], modifyMight(1, "thisTurn"), "reaction"), targeting: { filters: [{ type: "unit" }] } }] };
    const state = makeState({
      p1: { hand: ["ws"], runePool: CHAOS_RICH },
      p2: { hand: ["pump"], runePool: pool({ energy: 9 }) },
      cards: [as(chaos.windsinger, "ws"), pump, unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    // Stop with the trigger on the chain, let p2 pump in response, then resolve.
    let step = playUnit(state, "ws");
    for (let i = 0; i < 6 && step.state.pending !== null; i += 1) {
      const o = legalActions(step.state, step.state.pending.player).filter((a) => a.type === "decide");
      step = take(step.state, (yes(o) ?? naming("foe")(o) ?? o[0])!);
    }
    while (step.state.priority === "p1") step = take(step.state, { type: "passPriority", playerId: "p1" });
    step = take(step.state, { type: "playSpell", playerId: "p2", cardId: "pump", targets: ["foe"] });
    const now = settle(step).state;
    expect(now.permanents.foe?.location).toEqual(NORTH);
    expect(seatOf(now, "p2").hand).toEqual([]);
  });
});

describe("Vex, Cheerless", () => {
  it("in combat: friendly spells [1][A] cheaper (to a minimum of [1]), enemy spells [1][A] dearer", () => {
    const base = makeState({
      cards: [as(chaos.vexCheerless, "vex"), unit("s", { type: "spell", cost: { energy: 3, power: {}, anyPower: 1 } })],
      permanents: [{ cardId: "vex", location: NORTH, designation: "attacker" }],
      battlefields: ["bf-north"],
    });
    expect(totalCostOf(base, "p1", "s")).toEqual({ energy: 2, power: {}, anyPower: 0 });
    expect(totalCostOf(base, "p2", "s")).toEqual({ energy: 4, power: {}, anyPower: 2 });
  });
});

describe("spells", () => {
  it("Arcane Shift banishes and replays a friendly unit, deals 3, and banishes itself", () => {
    const state = makeState({
      p1: { hand: ["as"], runePool: CHAOS_RICH },
      cards: [as(chaos.arcaneShift, "as"), unit("mine"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "mine", exhausted: true }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "as", { targets: ["mine", "foe"] })).state;
    expect(done.permanents.mine).toBeDefined();
    expect(done.permanents.foe?.damage).toBe(3);
    expect(seatOf(done, "p1").banished).toContain("as");
    expect(seatOf(done, "p1").trash).not.toContain("as");
  });
  it("Called Shot looks at 2, draws one", () => {
    const state = makeState({ p1: { hand: ["cs"], mainDeck: ["d1", "d2"], runePool: CHAOS_RICH }, cards: [as(chaos.calledShot, "cs"), unit("d1"), unit("d2")] });
    expect(seatOf(settle(play(state, "cs")).state, "p1").hand.length).toBe(1);
  });
  it("Downwell returns all units and gear", () => {
    const state = makeState({
      p1: { hand: ["dw"], runePool: CHAOS_RICH },
      cards: [as(chaos.downwell, "dw"), unit("mine"), unit("foe"), gearCard("g")],
      permanents: [{ cardId: "mine" }, { cardId: "foe", controller: "p2" }, { cardId: "g", controller: "p2" }],
    });
    const done = settle(play(state, "dw")).state;
    expect(Object.keys(done.permanents)).toEqual([]);
    expect(seatOf(done, "p2").hand.sort()).toEqual(["foe", "g"]);
  });
  it("Factory Recall returns a gear", () => {
    const state = makeState({ p1: { hand: ["fr"], runePool: CHAOS_RICH }, cards: [as(chaos.factoryRecall, "fr"), gearCard("g")], permanents: [{ cardId: "g", controller: "p2" }] });
    expect(seatOf(settle(play(state, "fr", { targets: ["g"] })).state, "p2").hand).toEqual(["g"]);
  });
  it("On the Hunt readies your units", () => {
    const state = makeState({ p1: { hand: ["oth"], runePool: CHAOS_RICH }, cards: [as(chaos.onTheHunt, "oth"), unit("a")], permanents: [{ cardId: "a", exhausted: true }] });
    expect(settle(play(state, "oth")).state.permanents.a?.exhausted).toBe(false);
  });
  it("Temptation moves an enemy unit only to where it has a friend", () => {
    const state = makeState({
      p1: { hand: ["tm"], runePool: CHAOS_RICH },
      cards: [as(chaos.temptation, "tm"), unit("foe"), unit("friend")],
      permanents: [{ cardId: "foe", controller: "p2" }, { cardId: "friend", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    expect(settle(play(state, "tm", { targets: ["foe", "bf-north"] })).state.permanents.foe?.location).toEqual(NORTH);
    expect(settle(play(state, "tm", { targets: ["foe", "bf-south"] })).state.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });
});

describe("gear", () => {
  const conquering = (card: CardInstance, id: string) =>
    makeState({
      p1: { hand: ["junk"], mainDeck: ["d1"], runePool: CHAOS_RICH },
      cards: [as(card, id), unit("host", { might: 1 }), unit("junk"), unit("d1")],
      permanents: [{ cardId: id }, { cardId: "host" }],
      battlefields: ["bf-north"],
    });
  const equipThenConquer = (state: GameState, id: string) => {
    const equipped = settle(activate(state, id, 0, ["host"])).state;
    return settle(move(equipped, "host"));
  };
  it("Cull: +1 Might, and a Gold token when the unit conquers", () => {
    const done = equipThenConquer(conquering(chaos.cull, "cull"), "cull").state;
    expect(mightOf(done, "host")).toBe(2);
    expect(unitsNamed(done, "Gold").length).toBe(1);
  });
  it("Doran's Ring: discard 1, then draw 1 when the unit conquers", () => {
    const done = equipThenConquer(conquering(chaos.doransRing, "ring"), "ring").state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("Spinning Axe: +3 Might, equip [A]", () => {
    const done = settle(activate(conquering(chaos.spinningAxe, "axe"), "axe", 0, ["host"])).state;
    expect(mightOf(done, "host")).toBe(4);
  });
});

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["chaos-sfd"] ?? [])].sort());
  });
});
