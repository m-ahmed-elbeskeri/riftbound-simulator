import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, draw, kill } from "../src/builders.js";
import { totalCostOf } from "../src/costing.js";
import { totals } from "../src/cost.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, controllerOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as body from "../src/decks/body-sfd.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 30, power: { body: 9 }, universalPower: 9 });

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
  for (let guard = 0; guard < 80; guard += 1) {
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

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const activate = (state: GameState, sourceId: string, abilityIndex: number, targets: string[] = []) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, targets });
const move = (state: GameState, cardId: string, destination: Location = NORTH) =>
  take(state, { type: "standardMove", playerId: "p1", cardId, destination });
const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const slayer = (): CardInstance => ({ ...unit("slay", { type: "spell" }), abilities: [{ ...activated([], kill(0)), targeting: { filters: [{ type: "unit" }] } }] });

// ---------------------------------------------------------------------------
// Units with keywords only, and [Weaponmaster].
// ---------------------------------------------------------------------------

describe("keyword units", () => {
  it("Combat Chef and Veteran Poro have [Weaponmaster]; Laurent Bladekeeper has [Ganking]", () => {
    const state = makeState({
      cards: [as(body.combatChef, "cc"), as(body.veteranPoro, "vp"), as(body.laurentBladekeeper, "lb")],
      permanents: [{ cardId: "cc" }, { cardId: "vp" }, { cardId: "lb" }],
    });
    expect(keywordsOf(state, "cc")).toContain("weaponmaster");
    expect(keywordsOf(state, "vp")).toContain("weaponmaster");
    expect(keywordsOf(state, "lb")).toContain("ganking");
  });
  it("[Weaponmaster]: Combat Chef equips Doran's Blade as he is played for [A] less: its [Body] costs nothing (R821.1.c, R135.2.e.5)", () => {
    const state = makeState({
      p1: { hand: ["cc"], runePool: pool({ energy: 5, power: { body: 1 } }) },
      cards: [as(body.combatChef, "cc"), as(body.doransBlade, "blade")],
      permanents: [{ cardId: "blade" }],
    });
    const done = settle(playUnit(state, "cc"), naming("blade")).state;
    expect(done.permanents.blade?.attachedTo).toBe("cc");
    expect(mightOf(done, "cc")).toBe(7);
  });
});

describe("Dauntless Vanguard", () => {
  it("may be played to an occupied enemy battlefield", () => {
    const board = (card: CardInstance, id: string) =>
      makeState({
        p1: { hand: [id], runePool: RICH },
        cards: [card, unit("foe")],
        permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      });
    expect(applyAction(board(as(body.dauntlessVanguard, "dv"), "dv"), { type: "playUnitFromHand", playerId: "p1", cardId: "dv", destination: NORTH }).ok).toBe(true);
    expect(applyAction(board(unit("plain"), "plain"), { type: "playUnitFromHand", playerId: "p1", cardId: "plain", destination: NORTH }).ok).toBe(false);
  });
});

describe("Direwing", () => {
  const playing = (withDragon: boolean) =>
    settle(
      playUnit(
        makeState({
          p1: { hand: ["dw"], runePool: RICH },
          cards: [as(body.direwing, "dw"), unit("other", { tags: withDragon ? ["Dragon"] : [] })],
          permanents: [{ cardId: "other" }],
        }),
        "dw",
      ),
    ).state;
  it("enters ready if you control another Dragon", () => expect(playing(true).permanents.dw?.exhausted).toBe(false));
  it("otherwise enters exhausted", () => expect(playing(false).permanents.dw?.exhausted).toBe(true));
});

describe("Jaull-Fish", () => {
  it("costs [2] less for each of your [Mighty] units", () => {
    const state = makeState({
      p1: { hand: ["jf"] },
      cards: [as(body.jaullFish, "jf"), unit("big1", { might: 5 }), unit("big2", { might: 6 }), unit("small", { might: 4 }), unit("theirs", { might: 9 })],
      permanents: [{ cardId: "big1" }, { cardId: "big2" }, { cardId: "small" }, { cardId: "theirs", controller: "p2" }],
    });
    expect(totalCostOf(state, "p1", "jf").energy).toBe(3);
    expect(keywordsOf({ ...state, permanents: { ...state.permanents, jf: { cardId: "jf", controller: "p1", exhausted: false, location: BASE, damage: 0 } } }, "jf")).toContain("accelerate");
  });
});

describe("Buhru Captain", () => {
  const board = () =>
    makeState({ p1: { hand: ["bc"], mainDeck: ["d1"], runePool: RICH }, cards: [as(body.buhruCaptain, "bc"), unit("d1")] });
  it("may draw 1", () => {
    const done = settle(playUnit(board(), "bc"), (o) => yes(o) ?? naming("0")(o)).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(done.permanents.bc?.buffed).toBeUndefined();
  });
  it("or buff itself", () => {
    const done = settle(playUnit(board(), "bc"), (o) => yes(o) ?? naming("1")(o)).state;
    expect(seatOf(done, "p1").hand).toEqual([]);
    expect(mightOf(done, "bc")).toBe(4);
  });
});

describe("Sea Monkey", () => {
  const playing = (payOptional: boolean) =>
    settle(playUnit(makeState({ p1: { hand: ["sm"], runePool: RICH }, cards: [as(body.seaMonkey, "sm")] }), "sm", { payOptional })).state;
  it("paying the additional [1] buffs it", () => {
    const done = playing(true);
    expect(done.permanents.sm?.buffed).toBe(true);
    expect(mightOf(done, "sm")).toBe(3);
  });
  it("not paying, no buff", () => expect(playing(false).permanents.sm?.buffed).toBeUndefined());
});

describe("Fae Dragon", () => {
  it("buffs up to four friendly units as it is played", () => {
    const state = makeState({
      p1: { hand: ["fd"], runePool: RICH },
      cards: [as(body.faeDragon, "fd"), unit("a"), unit("b"), unit("foe")],
      permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(playUnit(state, "fd"), (o) => naming("a")(o) ?? naming("b")(o) ?? naming("none")(o)).state;
    expect(done.permanents.a?.buffed).toBe(true);
    expect(done.permanents.b?.buffed).toBe(true);
    expect(done.permanents.foe?.buffed).toBeUndefined();
  });
  it("when you spend a buff, plays a Gold gear token exhausted (a buffSpent event)", () => {
    const spender = unit("spender", { abilities: [activated([{ kind: "spendBuff" }], draw(1))] });
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [as(body.faeDragon, "fd"), spender, unit("d1")],
      permanents: [{ cardId: "fd" }, { cardId: "spender" }],
    });
    const state: GameState = { ...base, permanents: { ...base.permanents, spender: { ...base.permanents.spender!, buffed: true } } };
    const first = take(state, { type: "activateAbility", playerId: "p1", sourceId: "spender", abilityIndex: 0 });
    expect(first.events.some((e) => e.type === "buffSpent" && e.cardId === "spender")).toBe(true);
    const done = settle(first).state;
    const golds = unitsNamed(done, "Gold");
    expect(golds.length).toBe(1);
    expect(golds[0]?.exhausted).toBe(true);
  });
  it("an effect that spends several buffs (Albus Ferros) plays a Gold for each", () => {
    const spender: CardInstance = { ...unit("spendall", { type: "spell" }), abilities: [activated([], { op: "spendBuffsFor", each: draw(1) })] };
    const base = makeState({
      p1: { hand: ["spendall"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(body.faeDragon, "fd"), spender, unit("a"), unit("b"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "fd" }, { cardId: "a" }, { cardId: "b" }],
    });
    const state: GameState = {
      ...base,
      permanents: { ...base.permanents, a: { ...base.permanents.a!, buffed: true }, b: { ...base.permanents.b!, buffed: true } },
    };
    const done = settle(play(state, "spendall"), (o) => o.find((a) => a.type === "decide" && a.targets?.length === 2));
    expect(done.events.filter((e) => e.type === "buffSpent").length).toBe(2);
    expect(done.state.permanents.a?.buffed).toBeUndefined();
    expect(unitsNamed(done.state, "Gold").length).toBe(2);
  });
});

describe("Kato the Arm", () => {
  it("moving to a battlefield, gives a friendly unit his keywords and his Might this turn", () => {
    const state = makeState({
      cards: [as(body.katoTheArm, "kato"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "kato" }, { cardId: "ally" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(move(state, "kato"), naming("ally")).state;
    expect(mightOf(done, "ally")).toBe(5);
    expect(keywordsOf(done, "ally")).toContain("deflect");
  });
  it("(Spiritforged errata) \"another\" friendly unit: never Kato himself", () => {
    const state = makeState({
      cards: [as(body.katoTheArm, "kato"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "kato" }, { cardId: "ally" }],
      battlefields: [["bf-north", "p1"]],
    });
    const offered: string[] = [];
    const done = settle(move(state, "kato"), (options) => {
      offered.push(...options.flatMap((a) => (a.type === "decide" ? (a.targets ?? []) : [])));
      return naming("ally")(options);
    }).state;
    expect(offered).not.toContain("kato");
    expect(mightOf(done, "kato")).toBe(3);
    // Alone, he has nobody to give it to.
    const alone = makeState({ cards: [as(body.katoTheArm, "kato")], permanents: [{ cardId: "kato" }], battlefields: [["bf-north", "p1"]] });
    expect(mightOf(settle(move(alone, "kato")).state, "kato")).toBe(3);
  });
});

describe("Yordle Explorer", () => {
  const playing = (power: number) => {
    const state = makeState({
      p1: { hand: ["pricey"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(body.yordleExplorer, "ye"), unit("pricey", { cost: { energy: 1, power: { body: power }, anyPower: 0 } }), unit("d1")],
      permanents: [{ cardId: "ye" }],
    });
    return seatOf(settle(playUnit(state, "pricey")).state, "p1").hand;
  };
  it("playing a card with Power cost [A][A] or more draws 1", () => expect(playing(2)).toEqual(["d1"]));
  it("a card with less does not", () => expect(playing(1)).toEqual([]));
});

describe("Jax, Unrelenting", () => {
  it("when an Equipment is attached to him, may pay [1] to draw 1", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"], runePool: RICH },
      cards: [as(body.jaxUnrelenting, "jax"), as(body.doransBlade, "blade"), unit("d1")],
      permanents: [{ cardId: "jax" }, { cardId: "blade" }],
    });
    const done = settle(activate(state, "blade", 0, ["jax"]), yes).state;
    expect(done.permanents.blade?.attachedTo).toBe("jax");
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("has [Weaponmaster]", () => {
    const state = makeState({ cards: [as(body.jaxUnrelenting, "jax")], permanents: [{ cardId: "jax" }] });
    expect(keywordsOf(state, "jax")).toContain("weaponmaster");
  });
});

describe("Yone, Blademaster", () => {
  it("conquering an uncontrolled battlefield, deals his Might to an enemy unit in a base", () => {
    const state = makeState({
      cards: [as(body.yoneBlademaster, "yone"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "yone" }, { cardId: "foe", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    const done = settle(move(state, "yone"), naming("foe"));
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.uncontrolled === true)).toBe(true);
    expect(done.state.permanents.foe?.damage).toBe(5);
  });
  it("(Spiritforged errata) uncontrolled but occupied, won by combat: it counts (\"open\" did not)", () => {
    const state = makeState({
      cards: [as(body.yoneBlademaster, "yone"), unit("guard", { might: 1 }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "yone" }, { cardId: "guard", controller: "p2", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    const done = settle(move(state, "yone"), naming("foe"));
    expect(done.state.permanents.guard).toBeUndefined();
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.playerId === "p1" && e.uncontrolled === true)).toBe(true);
    expect(done.state.permanents.foe?.damage).toBe(5);
  });
  it("a battlefield the enemy controlled is not uncontrolled", () => {
    const state = makeState({
      cards: [as(body.yoneBlademaster, "yone"), unit("guard", { might: 1 }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "yone" }, { cardId: "guard", controller: "p2", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(move(state, "yone"), naming("foe"));
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.playerId === "p1")).toBe(true);
    expect(done.state.permanents.foe?.damage).toBe(0);
  });
});

describe("Akshan, Mischievous", () => {
  const board = (stolen: CardInstance) =>
    makeState({
      p1: { hand: ["ak", "slay"], runePool: RICH },
      cards: [as(body.akshanMischievous, "ak"), stolen, unit("foe"), slayer()],
      permanents: [{ cardId: "foe", controller: "p2" }, { cardId: stolen.id, controller: "p2", attachedTo: "foe" }],
    });
  const enemyBlade = { ...body.doransBlade, id: "eblade" };
  it("paying [Body][Body]: takes an enemy Equipment and attaches it to himself, until he leaves the board", () => {
    const taken = settle(playUnit(board(enemyBlade), "ak", { payOptional: true }), naming("eblade")).state;
    expect(controllerOf(taken, "eblade")).toBe("p1");
    expect(taken.permanents.eblade?.attachedTo).toBe("ak");
    expect(mightOf(taken, "ak")).toBe(6);
    expect(mightOf(taken, "foe")).toBe(0);
    // He dies: control goes back, and the gear goes home (R107.1.c).
    const after = settle(play(taken, "slay", { targets: ["ak"] })).state;
    expect(after.permanents.ak).toBeUndefined();
    expect(controllerOf(after, "eblade")).toBe("p2");
    expect(after.permanents.eblade?.attachedTo).toBeUndefined();
    expect(after.permanents.eblade?.location).toEqual(P2_BASE);
    expect(after.modifiers.some((m) => m.untilLeaves === "ak")).toBe(false);
  });
  it("a gear that is not an Equipment comes to your base unattached", () => {
    const taken = settle(playUnit(board(gear("trinket")), "ak", { payOptional: true }), naming("trinket")).state;
    expect(controllerOf(taken, "trinket")).toBe("p1");
    expect(taken.permanents.trinket?.location).toEqual(BASE);
    expect(taken.permanents.trinket?.attachedTo).toBeUndefined();
  });
  it("without paying, nothing is taken", () => {
    const done = settle(playUnit(board(enemyBlade), "ak", { payOptional: false })).state;
    expect(controllerOf(done, "eblade")).toBe("p2");
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Here to Help", () => {
  it("plays a unit from hand to a battlefield you control for [3] less", () => {
    const state = makeState({
      p1: { hand: ["hth", "big"], runePool: pool({ energy: 4, power: { body: 1 } }) },
      cards: [as(body.hereToHelp, "hth"), unit("big", { might: 5, cost: { energy: 5, power: {}, anyPower: 0 } }), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "hth"), naming("big")).state;
    expect(done.permanents.big?.location).toEqual(NORTH);
    expect(totals(seatOf(done, "p1").runePool).energy).toBe(0);
  });
  it("is optional", () => {
    const state = makeState({
      p1: { hand: ["hth", "big"], runePool: pool({ energy: 4, power: { body: 1 } }) },
      cards: [as(body.hereToHelp, "hth"), unit("big", { cost: { energy: 5, power: {}, anyPower: 0 } }), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "hth"), naming("none")).state;
    expect(seatOf(done, "p1").hand).toEqual(["big"]);
  });
  // R356.2.b — the unit's own optional additional cost is still the player's to pay.
  const helping = (card: CardInstance, id: string, energy: number) =>
    makeState({
      p1: { hand: ["hth", id], runePool: pool({ energy, power: { body: 2 } }) },
      cards: [as(body.hereToHelp, "hth"), as(card, id), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
  it("offers the unit's optional additional cost: Sea Monkey, paid, is buffed", () => {
    const done = settle(play(helping(body.seaMonkey, "sm", 3), "hth"), (o) => naming("sm")(o) ?? naming("pay")(o)).state;
    expect(done.permanents.sm?.location).toEqual(NORTH);
    expect(done.permanents.sm?.buffed).toBe(true);
    expect(totals(seatOf(done, "p1").runePool).energy).toBe(0);
  });
  it("and skipped, it is not", () => {
    const done = settle(play(helping(body.seaMonkey, "sm", 3), "hth"), (o) => naming("sm")(o) ?? naming("skip")(o)).state;
    expect(done.permanents.sm?.location).toEqual(NORTH);
    expect(done.permanents.sm?.buffed).toBeUndefined();
    expect(totals(seatOf(done, "p1").runePool).energy).toBe(1);
  });
  it("a cost that can't be paid plays the unit without it", () => {
    const done = settle(play(helping(body.seaMonkey, "sm", 2), "hth"), (o) => naming("sm")(o) ?? naming("pay")(o)).state;
    expect(done.permanents.sm?.location).toEqual(NORTH);
    expect(done.permanents.sm?.buffed).toBeUndefined();
  });
  it("[Accelerate] paid through it: Jaull-Fish enters ready", () => {
    // [7][Body][Body] less [3], plus [1][Body] to Accelerate: [5] and three [Body] with the spell's own.
    const state = makeState({
      p1: { hand: ["hth", "jf"], runePool: pool({ energy: 7, power: { body: 4 } }) },
      cards: [as(body.hereToHelp, "hth"), as(body.jaullFish, "jf"), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "hth"), (o) => naming("jf")(o) ?? naming("pay")(o)).state;
    expect(done.permanents.jf?.location).toEqual(NORTH);
    expect(done.permanents.jf?.exhausted).toBe(false);
    expect(totals(seatOf(done, "p1").runePool).energy).toBe(0);
  });
});

describe("Marching Orders", () => {
  it("a friendly unit anywhere and an enemy unit at a battlefield deal their Mights to each other", () => {
    const state = makeState({
      p1: { hand: ["mo"], runePool: RICH },
      cards: [as(body.marchingOrders, "mo"), unit("ally", { might: 3 }), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "mo", { targets: ["ally", "foe"] })).state;
    expect(done.permanents.ally?.damage).toBe(2);
    expect(done.permanents.foe).toBeUndefined();
  });
  it("[Repeat] [3]: the exchange happens twice", () => {
    const state = makeState({
      p1: { hand: ["mo"], runePool: pool({ energy: 6 }) },
      cards: [as(body.marchingOrders, "mo"), unit("ally", { might: 3 }), unit("foe", { might: 7 })],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const twice = { targets: ["ally", "foe", "ally", "foe"], payRepeats: [0] };
    const short: GameState = { ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), runePool: pool({ energy: 5 }) } } };
    const refused = applyAction(short, { type: "playSpell", playerId: "p1", cardId: "mo", ...twice });
    expect(refused.ok === false && refused.reason).toBe("cannotAffordCost");
    const done = settle(play(state, "mo", twice)).state;
    expect(done.permanents.foe?.damage).toBe(6);
    expect(totals(seatOf(done, "p1").runePool).energy).toBe(0);
  });
  it("the enemy unit must be at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["mo"], runePool: RICH },
      cards: [as(body.marchingOrders, "mo"), unit("ally"), unit("home")],
      permanents: [{ cardId: "ally" }, { cardId: "home", controller: "p2" }],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "mo", targets: ["ally", "home"] }).ok).toBe(false);
  });
});

describe("Show of Strength", () => {
  it("draws 1 for each of your [Mighty] units", () => {
    const state = makeState({
      p1: { hand: ["sos"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(body.showOfStrength, "sos"), unit("m1", { might: 5 }), unit("m2", { might: 7 }), unit("small", { might: 2 }), unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "m1" }, { cardId: "m2" }, { cardId: "small" }],
    });
    expect(seatOf(settle(play(state, "sos")).state, "p1").hand).toEqual(["d1", "d2"]);
  });
});

describe("Strike Down", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sd"], runePool: RICH },
      cards: [as(body.strikeDown, "sd"), as(body.doransBlade, "blade"), unit("ally", { might: 2 }), unit("bare", { might: 9 }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "ally" }, { cardId: "blade", attachedTo: "ally" }, { cardId: "bare" }, { cardId: "foe", controller: "p2" }],
    });
  it("an equipped friendly unit deals its Might to an enemy unit, then an Equipment is detached", () => {
    const done = settle(play(board(), "sd", { targets: ["ally", "foe"] })).state;
    expect(done.permanents.foe?.damage).toBe(4);
    expect(done.permanents.blade?.attachedTo).toBeUndefined();
    expect(mightOf(done, "ally")).toBe(2);
  });
  it("an unequipped unit can't be chosen", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "sd", targets: ["bare", "foe"] }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Ancient Henge", () => {
  it("exhaust: pay any amount of Energy (pool, then runes) to add that much [A]", () => {
    const state = makeState({
      p1: { runes: ["r1", "r2"], runePool: pool({ energy: 2 }) },
      cards: [as(body.ancientHenge, "henge"), runeCard("r1", "body"), runeCard("r2", "body")],
      permanents: [{ cardId: "henge" }],
    });
    const withRunes: GameState = {
      ...state,
      runes: { r1: { cardId: "r1", domain: "body", exhausted: false }, r2: { cardId: "r2", domain: "body", exhausted: false } },
    };
    // R429.2 — an Add ability never waits on the chain: the amount is asked at once.
    const asked = activate(withRunes, "henge", 0).state;
    expect(asked.chain.length).toBe(0);
    expect(asked.pending?.prompt.kind).toBe("chooseOne");
    const done = settle(activate(withRunes, "henge", 0), naming("3")).state;
    const left = totals(seatOf(done, "p1").runePool);
    expect(left.universalPower).toBe(3);
    expect(left.energy).toBe(0);
    expect(done.permanents.henge?.exhausted).toBe(true);
    expect([done.runes.r1?.exhausted, done.runes.r2?.exhausted].filter(Boolean).length).toBe(1);
  });
});

describe("Seal of Strength", () => {
  it("exhaust: [Add] [Body]", () => {
    const state = makeState({ cards: [as(body.sealOfStrength, "seal")], permanents: [{ cardId: "seal" }] });
    const done = settle(activate(state, "seal", 0)).state;
    expect(totals(seatOf(done, "p1").runePool).power.body).toBe(1);
  });
});

describe("Petricite Monument", () => {
  it("friendly units have [Deflect]; enemy units do not", () => {
    const state = makeState({
      cards: [as(body.petriciteMonument, "pm"), unit("ally"), unit("foe")],
      permanents: [{ cardId: "pm" }, { cardId: "ally" }, { cardId: "foe", controller: "p2" }],
    });
    expect(keywordsOf(state, "ally")).toContain("deflect");
    expect(characteristicsOf(state, "ally").deflect).toBe(1);
    expect(keywordsOf(state, "foe")).not.toContain("deflect");
    expect(keywordsOf(state, "pm")).toContain("temporary");
  });
});

describe("Equipment", () => {
  const board = (card: CardInstance, id: string) =>
    makeState({
      p1: { mainDeck: ["d1"], runeDeck: ["r1"], runePool: RICH },
      cards: [as(card, id), unit("host", { might: 1 }), unit("d1"), runeCard("r1", "body")],
      permanents: [{ cardId: id }, { cardId: "host" }],
      battlefields: ["bf-north"],
    });
  const equipped = (card: CardInstance, id: string) => settle(activate(board(card, id), id, 0, ["host"])).state;
  it("Doran's Blade: [Equip] [Body], +2 Might", () => expect(mightOf(equipped(body.doransBlade, "db"), "host")).toBe(3));
  it("Hexdrinker: +1 Might and [Deflect]", () => {
    const done = equipped(body.hexdrinker, "hex");
    expect(mightOf(done, "host")).toBe(2);
    expect(keywordsOf(done, "host")).toContain("deflect");
    expect(characteristicsOf(done, "host").deflect).toBe(1);
  });
  it("Warmog's Armor: +1 Might, and the unit is buffed when it conquers", () => {
    const done = settle(move(equipped(body.warmogsArmor, "wa"), "host")).state;
    expect(done.permanents.host?.buffed).toBe(true);
    expect(mightOf(done, "host")).toBe(3);
  });
  it("Boneshiver: [Equip] [1][Body], +2 Might, and channels 1 rune exhausted when the unit conquers", () => {
    const done = settle(move(equipped(body.boneshiver, "bs"), "host")).state;
    expect(mightOf(done, "host")).toBe(3);
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
  });
  it("Trinity Force: +2 Might, and the unit's controller scores 1 more when it holds", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [as(body.trinityForce, "tf"), unit("host", { might: 1 }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "host", location: NORTH }, { cardId: "tf", location: NORTH, attachedTo: "host" }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(mightOf(base, "host")).toBe(3);
    const theirTurn: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(theirTurn, { type: "endTurn", playerId: "p2" })).state;
    expect(seatOf(done, "p1").points).toBe(2);
    // Its [Equip] [Body].
    const fresh = makeState({ p1: { runePool: RICH }, cards: [as(body.trinityForce, "tf"), unit("host")], permanents: [{ cardId: "tf" }, { cardId: "host" }] });
    expect(settle(activate(fresh, "tf", 0, ["host"])).state.permanents.tf?.attachedTo).toBe("host");
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["body-sfd"] ?? [])].sort());
  });
});

