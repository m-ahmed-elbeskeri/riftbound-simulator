import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated } from "../src/builders.js";
import type { Effect } from "../src/abilities.js";
import { totalCostOf } from "../src/costing.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as fury from "../src/decks/fury-sfd.js";
import { reckonersArena } from "../src/decks/neutral.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { fury: 9 }, universalPower: 9 });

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
  options.find((a) => a.type === "decide" && a.targets?.length === 1 && a.targets[0] === id);
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

/** p1 holds bf-north at the start of their turn, with `here` standing on it. */
function holding(cards: CardInstance[], here: string[], extra: Partial<GameState["players"]["p1"]> = {}): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2", "d3"], ...extra },
    cards: [...cards, unit("d1"), unit("d2"), unit("d3")],
    permanents: here.map((cardId) => ({ cardId, location: NORTH })),
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const move = (state: GameState, cardId: string, destination: Location = NORTH) =>
  take(state, { type: "standardMove", playerId: "p1", cardId, destination });
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [activated([], effect)],
});
const damageTo = (events: GameEvent[], id: string): number[] =>
  events.filter((e) => e.type === "damageDealt" && e.cardId === id).map((e) => (e as { amount: number }).amount);

/** An Equipment on the board, equipped onto `ally` through its [Equip]. */
function equipped(card: CardInstance, id: string, ally: CardInstance = unit("ally", { might: 2 }), extra: CardInstance[] = []): GameState {
  const state = makeState({
    p1: { runePool: RICH, mainDeck: ["d1", "d2", "d3"] },
    p2: { mainDeck: ["e9"] },
    cards: [as(card, id), ally, ...extra, unit("d1"), unit("d2"), unit("d3"), unit("e9")],
    permanents: [{ cardId: id }, { cardId: ally.id }],
    battlefields: ["bf-north"],
  });
  return settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: id, abilityIndex: 0, targets: [ally.id] })).state;
}

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Armed Assailant and Sentinel Adept", () => {
  it("Armed Assailant has [Accelerate] and [Weaponmaster]: paying [1][Fury] more, it enters ready", () => {
    const state = makeState({ p1: { hand: ["aa"], runePool: RICH }, cards: [as(fury.armedAssailant, "aa")] });
    const done = settle(playUnit(state, "aa", { payOptional: true }), no).state;
    expect(keywordsOf(done, "aa")).toEqual(expect.arrayContaining(["accelerate", "weaponmaster"]));
    expect(done.permanents.aa?.exhausted).toBe(false);
  });
  it("Sentinel Adept's [Weaponmaster] equips one of your Equipment to it for [A] less", () => {
    const state = makeState({
      p1: { hand: ["sa"], runePool: pool({ energy: 3, power: { fury: 1 } }) },
      cards: [as(fury.sentinelAdept, "sa"), as(fury.recurveBow, "bow")],
      permanents: [{ cardId: "bow" }],
    });
    // R821.1.c: the Bow's [Equip] is [Fury]; [A] is Power of any Domain (R135.2.e.5), so it costs nothing.
    const done = settle(playUnit(state, "sa"), (o) => yes(o) ?? naming("bow")(o)).state;
    expect(done.permanents.bow?.attachedTo).toBe("sa");
  });
});

describe("Eager Drakehound", () => {
  it("enters ready", () => {
    const state = makeState({ p1: { hand: ["ed"], runePool: RICH }, cards: [as(fury.eagerDrakehound, "ed")] });
    expect(settle(playUnit(state, "ed")).state.permanents.ed?.exhausted).toBe(false);
  });
});

describe("Battering Ram", () => {
  const board = (played: string[]) => {
    const base = makeState({ p1: { hand: ["ram"] }, cards: [as(fury.batteringRam, "ram")] });
    return { ...base, playedThisTurn: { p1: played, p2: [] } };
  };
  it("costs [1] less for each card you've played this turn", () => {
    expect(totalCostOf(board([]), "p1", "ram").energy).toBe(5);
    expect(totalCostOf(board(["a", "b"]), "p1", "ram").energy).toBe(3);
  });
  it("to a minimum of [1]", () => {
    expect(totalCostOf(board(["a", "b", "c", "d", "e", "f"]), "p1", "ram").energy).toBe(1);
  });
});

describe("Blast Corps Cadet", () => {
  const board = () =>
    makeState({
      p1: { hand: ["bcc"], runePool: RICH },
      cards: [as(fury.blastCorpsCadet, "bcc"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("with the additional cost paid, deals 2 to a unit at a battlefield", () => {
    expect(settle(playUnit(board(), "bcc", { payOptional: true }), naming("foe")).state.permanents.foe?.damage).toBe(2);
  });
  it("without it, does nothing", () => {
    expect(settle(playUnit(board(), "bcc")).state.permanents.foe?.damage).toBe(0);
  });
});

describe("Dunebreaker", () => {
  const entering = (hand: string[]) => {
    const state = makeState({ p1: { hand: ["db", ...hand], runePool: RICH }, cards: [as(fury.dunebreaker, "db"), ...hand.map((id) => unit(id))] });
    return settle(playUnit(state, "db")).state.permanents.db?.exhausted;
  };
  it("enters ready with two or fewer cards in hand", () => {
    expect(entering(["a", "b"])).toBe(false);
    expect(entering(["a", "b", "c"])).toBe(true);
  });
  it("when it holds, draws 2", () => {
    const state = holding([as(fury.dunebreaker, "db")], ["db"]);
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(seatOf(done, "p1").hand).toEqual(expect.arrayContaining(["d1", "d2"]));
  });
});

describe("Gem Jammer", () => {
  it("when played, gives a unit [Ganking] this turn", () => {
    const state = makeState({ p1: { hand: ["gj"], runePool: RICH }, cards: [as(fury.gemJammer, "gj"), unit("ally")], permanents: [{ cardId: "ally" }] });
    expect(keywordsOf(settle(playUnit(state, "gj"), naming("ally")).state, "ally")).toContain("ganking");
  });
});

describe("Minotaur Reckoner", () => {
  it("units can't move to base, on either side", () => {
    const state = makeState({
      cards: [as(fury.minotaurReckoner, "mr"), unit("ally")],
      permanents: [{ cardId: "mr" }, { cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(applyAction(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: BASE }).ok).toBe(false);
    const without: GameState = { ...state, permanents: { ally: state.permanents.ally! } };
    expect(applyAction(without, { type: "standardMove", playerId: "p1", cardId: "ally", destination: BASE }).ok).toBe(true);
  });
  it("the enemy's units can't either", () => {
    const base = makeState({
      cards: [as(fury.minotaurReckoner, "mr"), unit("foe")],
      permanents: [{ cardId: "mr" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const home: Action = { type: "standardMove", playerId: "p2", cardId: "foe", destination: { kind: "base", player: "p2" } };
    expect(applyAction(state, home).ok).toBe(false);
    const without: GameState = { ...state, permanents: { foe: state.permanents.foe! } };
    expect(applyAction(without, home).ok).toBe(true);
  });
});

describe("Perched Grimwyrm", () => {
  const board = () =>
    makeState({
      p1: { hand: ["pg"], runePool: RICH },
      cards: [as(fury.perchedGrimwyrm, "pg"), unit("ally")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
  it("can be played only to a battlefield you conquered this turn", () => {
    const before = board();
    expect(applyAction(before, { type: "playUnitFromHand", playerId: "p1", cardId: "pg", destination: BASE }).ok).toBe(false);
    expect(applyAction(before, { type: "playUnitFromHand", playerId: "p1", cardId: "pg", destination: NORTH }).ok).toBe(false);
    const conquered = settle(move(before, "ally")).state;
    expect(conquered.battlefields["bf-north"]?.controller).toBe("p1");
    expect(applyAction(conquered, { type: "playUnitFromHand", playerId: "p1", cardId: "pg", destination: BASE }).ok).toBe(false);
    expect(settle(playUnit(conquered, "pg", { destination: NORTH })).state.permanents.pg?.location).toEqual(NORTH);
  });
  it("a battlefield merely held does not count", () => {
    const base = makeState({ p1: { hand: ["pg"], runePool: RICH }, cards: [as(fury.perchedGrimwyrm, "pg")], battlefields: [["bf-north", "p1"]] });
    expect(applyAction(base, { type: "playUnitFromHand", playerId: "p1", cardId: "pg", destination: NORTH }).ok).toBe(false);
  });
});

describe("Void Drone", () => {
  it("costs [2] less from anywhere other than your hand", () => {
    const inHand = makeState({ p1: { hand: ["vd"] }, cards: [as(fury.voidDrone, "vd")] });
    expect(totalCostOf(inHand, "p1", "vd").energy).toBe(3);
    const champion = makeState({ p1: { champion: "vd", runePool: pool({ energy: 1 }) }, cards: [as(fury.voidDrone, "vd")] });
    expect(totalCostOf(champion, "p1", "vd").energy).toBe(1);
    expect(settle(playUnit(champion, "vd")).state.permanents.vd).toBeDefined();
  });
});

describe("Void Hatchling", () => {
  const reveal: Effect = { op: "revealTopDrawIf", cardType: "gear" };
  const board = (withHatchling: boolean) =>
    makeState({
      p1: { hand: ["peek"], mainDeck: ["junk", "g1"] },
      cards: [as(fury.voidHatchling, "vh"), spellDoing("peek", reveal), unit("junk"), gear("g1")],
      permanents: withHatchling ? [{ cardId: "vh" }] : [],
    });
  it("before a reveal from your deck, look at the top card and you may recycle it", () => {
    const done = settle(play(board(true), "peek"), naming("junk")).state;
    expect(seatOf(done, "p1").hand).toEqual(["g1"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["junk"]);
  });
  it("keeping it, the reveal goes ahead as it would have", () => {
    const done = settle(play(board(true), "peek"), naming("none")).state;
    expect(seatOf(done, "p1").hand).toEqual([]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["g1", "junk"]);
  });
  it("without it, nothing is asked", () => {
    const after = play(board(false), "peek").state;
    const done = settle({ state: after, events: [] }).state;
    expect(seatOf(done, "p1").mainDeck).toEqual(["g1", "junk"]);
  });
});

// ---------------------------------------------------------------------------
// Champions.
// ---------------------------------------------------------------------------

/** p1's `attacker` at base, an enemy at bf-north (p2's), one move from a fight. */
function attackBoard(cards: CardInstance[], attacker: string, extra: { p1?: Partial<GameState["players"]["p1"]>; permanents?: { cardId: string }[] } = {}) {
  return makeState({
    p1: { runePool: RICH, mainDeck: ["d1"], ...extra.p1 },
    cards: [...cards, unit("e1", { might: 9 }), unit("d1")],
    permanents: [{ cardId: attacker }, { cardId: "e1", controller: "p2", location: NORTH }, ...(extra.permanents ?? [])],
    battlefields: [["bf-north", "p2"]],
  });
}

describe("Lucian, Gunslinger", () => {
  it("when he attacks, deals damage equal to his [Assault] to an enemy unit here", () => {
    const done = settle(move(attackBoard([as(fury.lucianGunslinger, "luc")], "luc"), "luc"), naming("e1"));
    expect(damageTo(done.events, "e1")[0]).toBe(1);
  });
  it("granted Assault adds to it (R807.2)", () => {
    const on = equipped(fury.serratedDirk, "dirk", as(fury.lucianGunslinger, "luc"));
    const state: GameState = {
      ...on,
      cards: { ...on.cards, e1: unit("e1", { might: 9 }) },
      permanents: { ...on.permanents, e1: { cardId: "e1", controller: "p2", exhausted: false, location: NORTH, damage: 0 } },
      battlefields: { "bf-north": { cardId: "bf-north", controller: "p2", contestedBy: null } },
    };
    const done = settle(move(state, "luc"), naming("e1"));
    expect(damageTo(done.events, "e1")[0]).toBe(3);
  });
});

describe("Rek'Sai, Breacher", () => {
  it("has [Accelerate] and [Assault]", () => {
    const state = makeState({ p1: { hand: ["rs"], runePool: RICH }, cards: [as(fury.rekSaiBreacher, "rs")] });
    const done = settle(playUnit(state, "rs", { payOptional: true })).state;
    expect(done.permanents.rs?.exhausted).toBe(false);
    expect(keywordsOf(done, "rs")).toContain("assault");
  });
  it("friendly units played from anywhere other than a hand have [Accelerate]", () => {
    const board = (champion: boolean) =>
      makeState({
        p1: { runePool: RICH, ...(champion ? { champion: "champ" } : { hand: ["champ"] }) },
        cards: [as(fury.rekSaiBreacher, "rs"), unit("champ", { domains: ["fury"] })],
        permanents: [{ cardId: "rs" }],
      });
    // From the Champion Zone: the Accelerate cost may be paid, and it enters ready.
    const done = settle(playUnit(board(true), "champ", { payOptional: true })).state;
    expect(done.permanents.champ?.exhausted).toBe(false);
    expect(totalCostOf(board(true), "p1", "champ", { payOptional: true }).energy).toBe(1);
    // From the hand there is no such cost to pay.
    expect(applyAction(board(false), { type: "playUnitFromHand", playerId: "p1", cardId: "champ", payOptional: true }).ok).toBe(false);
    // And without Rek'Sai, not from the Champion Zone either.
    const alone = { ...board(true), permanents: {} };
    expect(applyAction(alone, { type: "playUnitFromHand", playerId: "p1", cardId: "champ", payOptional: true }).ok).toBe(false);
  });
});

describe("Rell, Magnetic", () => {
  it("when she attacks, may play an Equipment costing [2] or less from hand, free, attached to her", () => {
    const state = attackBoard([as(fury.rellMagnetic, "rell"), as(fury.recurveBow, "bow")], "rell", { p1: { hand: ["bow"], runePool: pool({}) } });
    const done = settle(move(state, "rell"), (o) => yes(o) ?? naming("e1")(o));
    // Attached as she attacks; the combat that follows is another matter.
    expect(done.events.some((e) => e.type === "attached" && e.cardId === "bow" && e.to === "rell")).toBe(true);
    expect(done.state.permanents.bow).toBeDefined();
    expect(seatOf(done.state, "p1").hand).toEqual([]);
  });
  it("she may decline", () => {
    const state = attackBoard([as(fury.rellMagnetic, "rell"), as(fury.recurveBow, "bow")], "rell", { p1: { hand: ["bow"], runePool: pool({}) } });
    const done = settle(move(state, "rell"), no).state;
    expect(seatOf(done, "p1").hand).toEqual(["bow"]);
    expect(done.permanents.bow).toBeUndefined();
  });
  it("an Equipment costing more is not offered", () => {
    const big = gear("big", { tags: ["Equipment"], cost: { energy: 3, power: {}, anyPower: 0 } });
    const state = attackBoard([as(fury.rellMagnetic, "rell"), big], "rell", { p1: { hand: ["big"] } });
    const done = settle(move(state, "rell"), yes).state;
    expect(seatOf(done, "p1").hand).toEqual(["big"]);
  });
});

describe("Rengar, Pouncing", () => {
  it("has [Reaction] and [Assault 2], and can be played to a battlefield you're attacking", () => {
    const state = makeState({
      p1: { hand: ["ren", "plain"], runePool: RICH },
      cards: [as(fury.rengarPouncing, "ren"), unit("plain"), unit("ally"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "ally", location: NORTH, designation: "attacker" }, { cardId: "foe", controller: "p2", location: NORTH, designation: "defender" }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "plain", destination: NORTH }).ok).toBe(false);
    const done = playUnit(state, "ren", { destination: NORTH }).state;
    expect(done.permanents.ren?.location).toEqual(NORTH);
    expect(characteristicsOf(done, "ren").assault).toBe(2);
    expect(keywordsOf(done, "ren")).toContain("reaction");
  });
  it("not to a battlefield nobody is attacking", () => {
    const state = makeState({ p1: { hand: ["ren"], runePool: RICH }, cards: [as(fury.rengarPouncing, "ren"), unit("foe")], permanents: [{ cardId: "foe", controller: "p2", location: NORTH }], battlefields: [["bf-north", "p2"]] });
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "ren", destination: NORTH }).ok).toBe(false);
  });
});

describe("Rumble, Hotheaded", () => {
  it("your Mechs each have [Assault]", () => {
    const state = makeState({ cards: [as(fury.rumbleHotheaded, "rum"), unit("mech", { tags: ["Mech"] }), unit("plain")], permanents: [{ cardId: "rum" }, { cardId: "mech" }, { cardId: "plain" }] });
    expect(keywordsOf(state, "mech")).toContain("assault");
    expect(keywordsOf(state, "rum")).toContain("assault");
    expect(keywordsOf(state, "plain")).not.toContain("assault");
  });
  it("when he conquers, may recycle another friendly unit to play a Mech from the trash for that much less", () => {
    const state = makeState({
      p1: { trash: ["old"], runePool: pool({ energy: 2 }) },
      cards: [as(fury.rumbleHotheaded, "rum"), unit("fodder", { might: 3 }), unit("old", { tags: ["Mech"], cost: { energy: 5, power: {}, anyPower: 0 } })],
      permanents: [{ cardId: "rum" }, { cardId: "fodder" }],
      battlefields: ["bf-north"],
    });
    const done = settle(move(state, "rum"), (o) => yes(o) ?? naming("fodder")(o) ?? naming("old")(o)).state;
    expect(done.permanents.fodder).toBeUndefined();
    expect(seatOf(done, "p1").mainDeck).toContain("fodder");
    expect(done.permanents.old).toBeDefined();
    // [5] less the recycled unit's 3 Might: the [2] in the pool, all of it.
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(0);
  });
  const rumbleBoard = (energy: number) =>
    makeState({
      p1: { trash: ["old"], runePool: pool({ energy }) },
      cards: [as(fury.rumbleHotheaded, "rum"), unit("fodder", { might: 3 }), unit("old", { tags: ["Mech"], cost: { energy: 5, power: {}, anyPower: 0 } })],
      permanents: [{ cardId: "rum" }, { cardId: "fodder" }],
      battlefields: ["bf-north"],
    });
  it("the reduction is the recycled unit's Might and no more", () => {
    const done = settle(move(rumbleBoard(1), "rum"), (o) => yes(o) ?? naming("fodder")(o) ?? naming("old")(o)).state;
    expect(done.permanents.old).toBeUndefined();
    expect(seatOf(done, "p1").trash).toContain("old");
  });
  it("he may decline, and nothing is recycled", () => {
    const done = settle(move(rumbleBoard(2), "rum"), no).state;
    expect(done.permanents.fodder).toBeDefined();
    expect(seatOf(done, "p1").trash).toEqual(["old"]);
  });
});

describe("Vayne, Hunter", () => {
  it("enters ready if an opponent controls a battlefield", () => {
    const board = (theirs: boolean) =>
      makeState({ p1: { hand: ["vay"], runePool: RICH }, cards: [as(fury.vayneHunter, "vay")], battlefields: [theirs ? ["bf-north", "p2"] : "bf-north"] });
    expect(settle(playUnit(board(true), "vay")).state.permanents.vay?.exhausted).toBe(false);
    expect(settle(playUnit(board(false), "vay")).state.permanents.vay?.exhausted).toBe(true);
  });
  it("when she conquers, may pay [1] to return to her owner's hand", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 1 }) }, cards: [as(fury.vayneHunter, "vay")], permanents: [{ cardId: "vay" }], battlefields: ["bf-north"] });
    const done = settle(move(state, "vay"), yes).state;
    expect(done.permanents.vay).toBeUndefined();
    expect(seatOf(done, "p1").hand).toEqual(["vay"]);
    expect(characteristicsOf(state, "vay").assault).toBe(3);
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(0);
  });
  it("declining, she stays and nothing is paid", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 1 }) }, cards: [as(fury.vayneHunter, "vay")], permanents: [{ cardId: "vay" }], battlefields: ["bf-north"] });
    const done = settle(move(state, "vay"), no).state;
    expect(done.permanents.vay?.location).toEqual(NORTH);
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Against the Odds", () => {
  it("gives a friendly unit at a battlefield +2 Might this turn for each enemy unit there", () => {
    const state = makeState({
      p1: { hand: ["ato"], runePool: RICH },
      cards: [as(fury.againstTheOdds, "ato"), unit("ally", { might: 1 }), unit("f1"), unit("f2"), unit("f3")],
      permanents: [
        { cardId: "ally", location: NORTH },
        { cardId: "f1", controller: "p2", location: NORTH },
        { cardId: "f2", controller: "p2", location: NORTH },
        { cardId: "f3", controller: "p2" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    expect(mightOf(settle(play(state, "ato", { targets: ["ally"] })).state, "ally")).toBe(5);
  });
});

describe("Angle Shot", () => {
  const board = (attached: boolean, theirs = false) =>
    makeState({
      p1: { hand: ["as"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(fury.angleShot, "as"), unit("ally"), gear("blade", { tags: ["Equipment"], attachment: { mightBonus: 2 } }), unit("d1")],
      permanents: [{ cardId: "ally" }, { cardId: "blade", controller: theirs ? "p2" : "p1", ...(attached ? { attachedTo: "ally" } : {}) }],
    });
  it("attaches an Equipment to a unit with the same controller, then draws 1", () => {
    const done = settle(play(board(false), "as", { targets: ["ally", "blade"], modes: [0] })).state;
    expect(done.permanents.blade?.attachedTo).toBe("ally");
    expect(mightOf(done, "ally")).toBe(2);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("or detaches it from that unit", () => {
    const done = settle(play(board(true), "as", { targets: ["ally", "blade"], modes: [1] })).state;
    expect(done.permanents.blade?.attachedTo).toBeUndefined();
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("an opponent's unit and Equipment will do as well", () => {
    const state = makeState({
      p1: { hand: ["as"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(fury.angleShot, "as"), unit("foe"), gear("blade", { tags: ["Equipment"], attachment: { mightBonus: 2 } }), unit("d1")],
      permanents: [{ cardId: "foe", controller: "p2" }, { cardId: "blade", controller: "p2", attachedTo: "foe" }],
    });
    const done = settle(play(state, "as", { targets: ["foe", "blade"], modes: [1] })).state;
    expect(done.permanents.blade?.attachedTo).toBeUndefined();
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("detaching needs the Equipment to be on that unit", () => {
    expect(applyAction(board(false), { type: "playSpell", playerId: "p1", cardId: "as", targets: ["ally", "blade"], modes: [1] }).ok).toBe(false);
  });
  it("the two must share a controller", () => {
    expect(applyAction(board(false, true), { type: "playSpell", playerId: "p1", cardId: "as", targets: ["ally", "blade"], modes: [0] }).ok).toBe(false);
  });
});

describe("Blood Rush", () => {
  it("gives a unit [Assault 2]; [Repeat] [1] gives another one too", () => {
    const state = makeState({ p1: { hand: ["br"], runePool: RICH }, cards: [as(fury.bloodRush, "br"), unit("a"), unit("b")], permanents: [{ cardId: "a" }, { cardId: "b" }] });
    const done = settle(play(state, "br", { targets: ["a", "b"], payRepeats: [0] })).state;
    expect(characteristicsOf(done, "a").assault).toBe(2);
    expect(characteristicsOf(done, "b").assault).toBe(2);
  });
});

describe("Bushwhack", () => {
  it("friendly units enter ready this turn, and a Gold gear token enters exhausted", () => {
    const state = makeState({ p1: { hand: ["bw", "grunt"], runePool: RICH }, cards: [as(fury.bushwhack, "bw"), unit("grunt")] });
    const cast = settle(play(state, "bw")).state;
    const gold = Object.values(cast.permanents).find((p) => cast.cards[p.cardId]?.name === "Gold");
    expect(gold?.exhausted).toBe(true);
    expect(settle(playUnit(cast, "grunt")).state.permanents.grunt?.exhausted).toBe(false);
  });
});

describe("Detonate", () => {
  it("kills a gear, and its controller draws 2", () => {
    const state = makeState({
      p1: { hand: ["det"], runePool: RICH },
      p2: { mainDeck: ["e1", "e2", "e3"] },
      cards: [as(fury.detonate, "det"), gear("relic"), unit("e1"), unit("e2"), unit("e3")],
      permanents: [{ cardId: "relic", controller: "p2" }],
    });
    const done = settle(play(state, "det", { targets: ["relic"] })).state;
    expect(done.permanents.relic).toBeUndefined();
    expect(seatOf(done, "p2").hand).toEqual(["e1", "e2"]);
  });
  it("a unit is not a gear", () => {
    const state = makeState({ p1: { hand: ["det"], runePool: RICH }, cards: [as(fury.detonate, "det"), unit("foe")], permanents: [{ cardId: "foe", controller: "p2" }] });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "det", targets: ["foe"] }).ok).toBe(false);
  });
});

describe("Piercing Light", () => {
  const board = () =>
    makeState({
      p1: { hand: ["pl"], runePool: RICH },
      cards: [as(fury.piercingLight, "pl"), ...["a", "b", "c", "d"].map((id) => unit(id, { might: 9 }))],
      permanents: [
        { cardId: "a", controller: "p2", location: NORTH },
        { cardId: "b", controller: "p2" },
        { cardId: "c", controller: "p2", location: NORTH },
        { cardId: "d", controller: "p2" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
  it("deals 2 to a unit at a battlefield, then 2 to up to one other unit", () => {
    const done = settle(play(board(), "pl", { targets: ["a", "b"] })).state;
    expect(done.permanents.a?.damage).toBe(2);
    expect(done.permanents.b?.damage).toBe(2);
  });
  it("the first must be at a battlefield, and the second may be declined", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "pl", targets: ["b", "a"] }).ok).toBe(false);
    expect(settle(play(board(), "pl", { targets: ["a", "none"] })).state.permanents.a?.damage).toBe(2);
  });
  it("the second must be another unit", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "pl", targets: ["a", "a"] }).ok).toBe(false);
  });
  it("[Repeat] [2][Fury] does it again", () => {
    const done = settle(play(board(), "pl", { targets: ["a", "b", "c", "d"], payRepeats: [0] })).state;
    expect(["a", "b", "c", "d"].map((id) => done.permanents[id]?.damage)).toEqual([2, 2, 2, 2]);
  });
});

describe("Sudden Storm", () => {
  const board = (designation?: "attacker" | "defender") =>
    makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(fury.suddenStorm, "ss"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH, ...(designation ? { designation } : {}) }],
      battlefields: [["bf-north", "p2"]],
    });
  it("deals 2 to a unit at a battlefield", () => {
    expect(settle(play(board(), "ss", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(2);
  });
  it("4 instead if it's attacking", () => {
    expect(settle(play(board("attacker"), "ss", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Assembly Rig", () => {
  it("[1][Fury], recycle a unit from your trash, exhaust: play a 3 Might Mech token to your base", () => {
    const state = makeState({
      p1: { trash: ["dead", "spent"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(fury.assemblyRig, "rig"), unit("dead"), unit("spent", { type: "spell" }), unit("d1")],
      permanents: [{ cardId: "rig" }],
    });
    // Only a unit will do.
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "rig", abilityIndex: 0, costChoices: [["spent"]] }).ok).toBe(false);
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "rig", abilityIndex: 0, costChoices: [["dead"]] })).state;
    const mech = Object.values(done.permanents).find((p) => done.cards[p.cardId]?.name === "Mech");
    expect(mech?.location).toEqual(BASE);
    expect(mightOf(done, mech!.cardId)).toBe(3);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1", "dead"]);
    expect(done.permanents.rig?.exhausted).toBe(true);
  });
});

describe("Seal of Rage", () => {
  it("exhaust: [Add] [Fury]", () => {
    const state = makeState({ cards: [as(fury.sealOfRage, "sor")], permanents: [{ cardId: "sor" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sor", abilityIndex: 0 })).state;
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + (b.power.fury ?? 0), 0)).toBe(1);
  });
});

describe("Recurve Bow", () => {
  it("[Equip] [Fury]; when its unit attacks, deals 2 to an enemy unit here", () => {
    const on = equipped(fury.recurveBow, "bow");
    expect(on.permanents.bow?.attachedTo).toBe("ally");
    const state: GameState = {
      ...on,
      cards: { ...on.cards, e1: unit("e1", { might: 9 }) },
      permanents: { ...on.permanents, e1: { cardId: "e1", controller: "p2", exhausted: false, location: NORTH, damage: 0 } },
      battlefields: { "bf-north": { cardId: "bf-north", controller: "p2", contestedBy: null } },
    };
    const done = settle(move(state, "ally"), naming("e1"));
    expect(damageTo(done.events, "e1")[0]).toBe(2);
  });
  it("and when its unit defends", () => {
    const base = makeState({
      cards: [as(fury.recurveBow, "bow"), unit("ally", { might: 9 }), unit("e1", { might: 9 })],
      permanents: [
        { cardId: "ally", location: NORTH },
        { cardId: "bow", location: NORTH, attachedTo: "ally" },
        { cardId: "e1", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "e1", destination: NORTH }), naming("e1"));
    expect(damageTo(done.events, "e1")[0]).toBe(2);
  });
});

describe("Serrated Dirk", () => {
  it("[Equip] [Fury]: its unit has [Assault 2]", () => {
    const on = equipped(fury.serratedDirk, "dirk");
    expect(characteristicsOf(on, "ally").assault).toBe(2);
    const attacking: GameState = { ...on, permanents: { ...on.permanents, ally: { ...on.permanents.ally!, designation: "attacker" } } };
    expect(mightOf(attacking, "ally")).toBe(4);
  });
});

describe("Skyfall of Areion", () => {
  it("[Equip] [1][Fury]: +2 Might, and its unit's hold effects are also conquer effects", () => {
    const on = equipped(fury.skyfallOfAreion, "sky", as(fury.dunebreaker, "db"));
    expect(mightOf(on, "db")).toBe(9);
    const done = settle(move(on, "db")).state;
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
  });
  it("and its conquer effects are also hold effects", () => {
    // A unit whose only text is "When I conquer, draw 1".
    const conqueror = unit("conq", { abilities: [{ kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "conquer" }, effect: { op: "draw", count: 1 } }] });
    const run = (equippedWith: boolean) => {
      const base = holding([conqueror, as(fury.skyfallOfAreion, "sky")], ["conq"]);
      const state: GameState = equippedWith
        ? { ...base, permanents: { ...base.permanents, sky: { cardId: "sky", controller: "p1", exhausted: false, location: NORTH, damage: 0, attachedTo: "conq" } } }
        : base;
      return seatOf(settle(take(state, { type: "endTurn", playerId: "p2" })).state, "p1").hand.length;
    };
    // One card more than the turn's own draw.
    expect(run(true)).toBe(run(false) + 1);
  });
  it("so an effect that activates conquer effects reaches its hold effects (Reckoner's Arena)", () => {
    const deck = ["x1", "x2", "x3", "x4", "x5", "x6"];
    const run = (equippedWith: boolean) => {
      const base = holding(
        [as(fury.dunebreaker, "db"), as(fury.skyfallOfAreion, "sky"), { ...reckonersArena, id: "bf-north" }, ...deck.map((id) => unit(id))],
        ["db"],
        { mainDeck: deck },
      );
      const state: GameState = equippedWith
        ? { ...base, permanents: { ...base.permanents, sky: { cardId: "sky", controller: "p1", exhausted: false, location: NORTH, damage: 0, attachedTo: "db" } } }
        : base;
      return seatOf(settle(take(state, { type: "endTurn", playerId: "p2" })).state, "p1").hand.length;
    };
    // Dunebreaker's "when I hold, draw 2" once more, as a conquer effect.
    expect(run(true)).toBe(run(false) + 2);
  });
  it("without it, a hold effect does not answer a conquest", () => {
    const state = makeState({ p1: { mainDeck: ["d1", "d2"] }, cards: [as(fury.dunebreaker, "db"), unit("d1"), unit("d2")], permanents: [{ cardId: "db" }], battlefields: ["bf-north"] });
    expect(seatOf(settle(move(state, "db")).state, "p1").hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["fury-sfd"] ?? [])].sort());
  });
});
