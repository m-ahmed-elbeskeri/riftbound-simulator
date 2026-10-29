import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, kill } from "../src/builders.js";
import type { Effect } from "../src/abilities.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { dealsCombatDamage, keywordsOf, mightOf, tagsOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as order from "../src/decks/order-unl.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { order: 9 }, universalPower: 9 });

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

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string, extra: Partial<CardInstance> = {}): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, ...extra, id };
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
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const slay = spellDoing("slay", kill(0), [{ type: "unit" }]);
/** Ends p2's turn, so p1's turn opens (Beginning Phase, then holds). */
const toP1Turn = (state: GameState): GameState => ({ ...state, turn: { player: "p2", phase: "main", number: 2 } });

// ---------------------------------------------------------------------------
// Printed values, against the card data.
// ---------------------------------------------------------------------------

describe("printed values", () => {
  interface Printed {
    name: string;
    set: { value: { id: string } };
    cardType: { type: { id: string }[] };
    domain: { values: { id: string }[] };
    energy?: { value: { id: number } };
    power?: { value: { id: number } };
    might?: { value: { id: number } };
    tags?: { tags: string[] };
  }
  const data = JSON.parse(readFileSync(new URL("../reference/riftbound-cards-full.json", import.meta.url), "utf8")) as Printed[];
  const printed = new Map(data.filter((c) => c.set.value.id === "UNL").map((c) => [c.name, c]));
  const cards = Object.values(order).filter((c): c is CardInstance => typeof c === "object" && c !== null && "abilities" in c);

  it("covers the whole group", () => expect(cards).toHaveLength(28));
  it.each(cards.map((c) => [c.name, c] as const))("%s matches its Energy, Power, Might, type, domain and tags", (_name, card) => {
    const its = printed.get(card.name);
    expect(its).toBeDefined();
    expect(card.cost.energy).toBe(its!.energy?.value.id ?? 0);
    const pips = card.cost.anyPower + Object.values(card.cost.power).reduce((sum, n) => sum + (n ?? 0), 0);
    expect(pips).toBe(its!.power?.value.id ?? 0);
    // A card's Power cost is in its own Domain.
    expect(Object.keys(card.cost.power).every((d) => (card.domains as string[]).includes(d))).toBe(true);
    expect(card.might).toBe(its!.might?.value.id);
    expect(its!.cardType.type.map((t) => t.id)).toContain(card.type);
    expect(card.domains).toEqual(its!.domain.values.map((d) => d.id));
    expect(card.tags ?? []).toEqual(its!.tags?.tags ?? []);
  });
});

// ---------------------------------------------------------------------------
// Keywords and passives.
// ---------------------------------------------------------------------------

describe("Bandle Soldier", () => {
  const board = (xp: number) =>
    makeState({ p1: { hand: ["bs"], xp, runePool: RICH }, cards: [as(order.bandleSoldier, "bs")] });
  it("[Level 3]: enters ready", () => {
    expect(playUnit(board(3), "bs").state.permanents.bs?.exhausted).toBe(false);
  });
  it("below 3 XP it enters exhausted", () => {
    expect(playUnit(board(2), "bs").state.permanents.bs?.exhausted).toBe(true);
  });
});

describe("Crimson Pigeons", () => {
  const board = (other: boolean) =>
    makeState({
      cards: [as(order.crimsonPigeons, "cp"), unit("ally")],
      permanents: [
        { cardId: "cp", location: NORTH, designation: "attacker" },
        ...(other ? [{ cardId: "ally", location: NORTH, designation: "attacker" as const }] : []),
      ],
      battlefields: ["bf-north"],
    });
  it("+2 [M] while attacking with another unit", () => expect(mightOf(board(true), "cp")).toBe(5));
  it("no bonus attacking alone", () => expect(mightOf(board(false), "cp")).toBe(3));
});

describe("Galio, Indefatigable", () => {
  it("has [Deflect] and [Tank], and deals no combat damage", () => {
    const state = makeState({ cards: [as(order.galioIndefatigable, "gal")], permanents: [{ cardId: "gal" }] });
    expect(keywordsOf(state, "gal")).toEqual(expect.arrayContaining(["deflect", "tank"]));
    expect(dealsCombatDamage(state, "gal")).toBe(false);
  });
});

describe("Mageseeker Investigator", () => {
  const board = (universalPower: number) => {
    const base = makeState({
      p2: { runePool: pool({ universalPower }) },
      cards: [as(order.mageseekerInvestigator, "mi"), unit("a"), unit("b")],
      permanents: [{ cardId: "mi", location: NORTH }, { cardId: "a", controller: "p2" }, { cardId: "b", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    return { ...base, turn: { player: "p2" as const, phase: "main" as const, number: 2 } };
  };
  const move: Action = { type: "standardMove", playerId: "p2", cardId: "a", destination: NORTH, alsoMove: ["b"] };
  it("an opponent moving two units together to its battlefield pays [A] for the second", () => {
    expect(applyAction(board(0), move).ok).toBe(false);
    const moved = applyAction(board(1), move);
    expect(moved.ok).toBe(true);
    if (moved.ok) expect(seatOf(moved.state, "p2").runePool.buckets.every((b) => b.universalPower === 0)).toBe(true);
  });
  it("a single unit moves free", () => {
    expect(applyAction(board(0), { type: "standardMove", playerId: "p2", cardId: "a", destination: NORTH }).ok).toBe(true);
  });
  it("its controller's own group move is not taxed", () => {
    const base = makeState({
      cards: [as(order.mageseekerInvestigator, "mi"), unit("a"), unit("b")],
      permanents: [{ cardId: "mi", location: NORTH }, { cardId: "a" }, { cardId: "b" }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(applyAction(base, { type: "standardMove", playerId: "p1", cardId: "a", destination: NORTH, alsoMove: ["b"] }).ok).toBe(true);
  });
});

describe("Poppy, Defender of the Meek", () => {
  const board = () =>
    makeState({ p1: { hand: ["pop"], xp: 3, runePool: pool({ energy: 3, power: { order: 1 } }) }, cards: [as(order.poppyDefenderOfTheMeek, "pop")] });
  it("spending 3 XP makes her cost [3] less", () => {
    const done = playUnit(board(), "pop", { payOptional: true }).state;
    expect(done.permanents.pop).toBeDefined();
    expect(seatOf(done, "p1").xp).toBe(0);
  });
  it("without the XP she costs her full [6]", () => {
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "pop" }).ok).toBe(false);
  });
  it("has [Ambush] and [Tank]", () => {
    expect(order.poppyDefenderOfTheMeek.keywords).toEqual(["ambush", "tank"]);
  });
});

// ---------------------------------------------------------------------------
// [Deathknell].
// ---------------------------------------------------------------------------

describe("Deathknell units", () => {
  it("Black Rose Dignitary channels 1 rune exhausted", () => {
    const state = makeState({
      p1: { hand: ["slay"], runeDeck: ["r1"] },
      cards: [as(order.blackRoseDignitary, "brd"), slay, runeCard("r1", "order")],
      permanents: [{ cardId: "brd" }],
    });
    const done = settle(play(state, "slay", { targets: ["brd"] })).state;
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
  });

  it("Carrion Dredger plays a 1 [M] Bird with [Deflect] to your base", () => {
    const state = makeState({ p1: { hand: ["slay"] }, cards: [as(order.carrionDredger, "cd"), slay], permanents: [{ cardId: "cd", location: NORTH }], battlefields: ["bf-north"] });
    const done = settle(play(state, "slay", { targets: ["cd"] })).state;
    const birds = Object.values(done.permanents).filter((p) => done.cards[p.cardId]?.name === "Bird");
    expect(birds).toHaveLength(1);
    expect(birds[0]!.location).toEqual(BASE);
    expect(keywordsOf(done, birds[0]!.cardId)).toContain("deflect");
  });

  it("LeBlanc, Fragmented draws 1 on a Main Phase death", () => {
    const state = makeState({ p1: { hand: ["slay"], mainDeck: ["d1", "d2"] }, cards: [as(order.leblancFragmented, "lb"), slay, unit("d1"), unit("d2")], permanents: [{ cardId: "lb" }] });
    expect(seatOf(settle(play(state, "slay", { targets: ["lb"] })).state, "p1").hand).toEqual(["d1"]);
  });

  it("LeBlanc, Fragmented draws 2 instead in your Beginning Phase", () => {
    // [Temporary] kills her at the start of p1's Beginning Phase (R816.1.c).
    const state = toP1Turn(
      makeState({
        p1: { mainDeck: ["d1", "d2", "d3"] },
        cards: [as(order.leblancFragmented, "lb", { keywords: ["assault", "temporary"] }), unit("d1"), unit("d2"), unit("d3")],
        permanents: [{ cardId: "lb" }],
      }),
    );
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(done.permanents.lb).toBeUndefined();
    // Two from the Deathknell, then the Draw Phase's one.
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2", "d3"]);
  });

  const poroBoard = (company: boolean) =>
    makeState({
      p1: { hand: ["slay"], mainDeck: ["d1"] },
      cards: [as(order.loyalPoro, "lp"), slay, unit("ally"), unit("d1")],
      permanents: [{ cardId: "lp", location: NORTH }, ...(company ? [{ cardId: "ally", location: NORTH }] : [])],
      battlefields: [["bf-north", "p1"]],
    });
  it("Loyal Poro draws 1 if it didn't die alone", () => {
    expect(seatOf(settle(play(poroBoard(true), "slay", { targets: ["lp"] })).state, "p1").hand).toEqual(["d1"]);
  });
  it("Loyal Poro draws nothing if it died alone", () => {
    expect(seatOf(settle(play(poroBoard(false), "slay", { targets: ["lp"] })).state, "p1").hand).toEqual([]);
  });
});

describe("Rift Herald", () => {
  it("moving to a battlefield: look at the top 3, reveal a unit and draw it, recycle the rest", () => {
    const state = makeState({
      p1: { mainDeck: ["s1", "u1", "s2", "d4"] },
      cards: [as(order.riftHerald, "rh"), unit("s1", { type: "spell" }), unit("u1"), unit("s2", { type: "spell" }), unit("d4")],
      permanents: [{ cardId: "rh" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "rh", destination: NORTH }), naming("u1")).state;
    expect(seatOf(done, "p1").hand).toEqual(["u1"]);
    expect(seatOf(done, "p1").mainDeck[0]).toBe("d4");
  });
  it("[Deathknell]: plays a unit from your hand to your base, ignoring its Energy cost", () => {
    const state = makeState({
      p1: { hand: ["slay", "big"], runePool: pool({ power: { order: 1 } }) },
      cards: [as(order.riftHerald, "rh"), slay, unit("big", { cost: { energy: 7, power: { order: 1 }, anyPower: 0 }, might: 7 })],
      permanents: [{ cardId: "rh", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "slay", { targets: ["rh"] }), naming("big")).state;
    expect(done.permanents.big?.location).toEqual(BASE);
    expect(seatOf(done, "p1").hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Played, and what playing does.
// ---------------------------------------------------------------------------

describe("Ashe, Focused", () => {
  it("banishes a card from the opponent's revealed hand; it returns when they hold", () => {
    const state = makeState({
      p1: { hand: ["ashe"], runePool: RICH },
      p2: { hand: ["a", "b"], mainDeck: ["e1", "e2"] },
      cards: [as(order.asheFocused, "ashe"), unit("a"), unit("b"), unit("e1"), unit("e2"), unit("guard")],
      permanents: [{ cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const played = settle(playUnit(state, "ashe"), naming("b")).state;
    expect(seatOf(played, "p2").hand).toEqual(["a"]);
    expect(seatOf(played, "p2").banished).toEqual(["b"]);
    // p2's turn: they hold bf-north and get it back.
    const theirs = settle(take(played, { type: "endTurn", playerId: "p1" })).state;
    expect(seatOf(theirs, "p2").banished).toEqual([]);
    expect(seatOf(theirs, "p2").hand).toContain("b");
  });
});

describe("Atakhan", () => {
  it("killing a friendly unit as the additional cost takes its cost off his", () => {
    // 10 + 3 Order, less 4 and 1 Order for the unit killed: 6 + 2 Order.
    const state = makeState({
      p1: { hand: ["atk"], runePool: pool({ energy: 6, power: { order: 2 } }) },
      cards: [as(order.atakhan, "atk"), unit("fodder", { cost: { energy: 4, power: { calm: 1 }, anyPower: 0 } })],
      permanents: [{ cardId: "fodder" }],
    });
    const done = playUnit(state, "atk", { payOptional: true, costChoices: [["fodder"]] }).state;
    expect(done.permanents.atk).toBeDefined();
    expect(done.permanents.fodder).toBeUndefined();
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "atk" }).ok).toBe(false);
  });

  it("the kill is optional: without it he costs his full [10] and three Order, and has [Ganking]", () => {
    const board = (energy: number) =>
      makeState({
        p1: { hand: ["atk"], runePool: pool({ energy, power: { order: 3 } }) },
        cards: [as(order.atakhan, "atk"), unit("fodder", { cost: { energy: 4, power: {}, anyPower: 0 } })],
        permanents: [{ cardId: "fodder" }],
      });
    expect(applyAction(board(9), { type: "playUnitFromHand", playerId: "p1", cardId: "atk" }).ok).toBe(false);
    const done = playUnit(board(10), "atk").state;
    expect(done.permanents.fodder).toBeDefined();
    expect(keywordsOf(done, "atk")).toContain("ganking");
  });

  it("when he attacks, the defender kills one of their units there", () => {
    const state = makeState({
      cards: [as(order.atakhan, "atk"), unit("e1", { might: 20 }), unit("e2", { might: 20 })],
      permanents: [{ cardId: "atk" }, { cardId: "e1", controller: "p2", location: NORTH }, { cardId: "e2", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "atk", destination: NORTH }), naming("e2"));
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "atk")).toBe(true);
    expect(done.state.permanents.e2).toBeUndefined();
    expect(done.state.permanents.e1).toBeDefined();
  });
});

describe("Ivern, Friend to All", () => {
  it("as he is played, gains the tag chosen from Bird, Cat, Dog, or Poro", () => {
    const state = makeState({ p1: { hand: ["iv"], runePool: RICH }, cards: [as(order.ivernFriendToAll, "iv")] });
    const done = settle(playUnit(state, "iv"), naming("Dog")).state;
    expect(tagsOf(done, "iv")).toContain("Dog");
  });
  const hold = (tags: string[]) => {
    const state = holding(
      [as(order.ivernFriendToAll, "iv"), ...tags.map((tag) => unit(`u-${tag}`, { tags: [tag] }))],
      ["iv", ...tags.map((tag) => `u-${tag}`)],
    );
    return seatOf(settle(take(state, { type: "endTurn", playerId: "p2" })).state, "p1").points;
  };
  it("holding with all four tags among your units scores 1 more point", () => {
    expect(hold(["Bird", "Cat", "Dog", "Poro"])).toBe(2);
  });
  it("missing one, only the hold scores", () => {
    expect(hold(["Bird", "Cat", "Dog"])).toBe(1);
  });
  it("the tag he gained counts as one of the four", () => {
    const state = makeState({
      p1: { hand: ["iv"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(order.ivernFriendToAll, "iv"), ...["Bird", "Cat", "Dog"].map((tag) => unit(`u-${tag}`, { tags: [tag] })), unit("d1"), unit("d2")],
      permanents: ["Bird", "Cat", "Dog"].map((tag) => ({ cardId: `u-${tag}`, location: NORTH })),
      battlefields: [["bf-north", "p1"]],
    });
    const named = settle(playUnit(state, "iv", { destination: NORTH }), naming("Poro")).state;
    expect(tagsOf(named, "iv")).toEqual(expect.arrayContaining(["Ivern", "Ionia", "Poro"]));
    const before = seatOf(named, "p1").points;
    const held = settle(take(toP1Turn(named), { type: "endTurn", playerId: "p2" })).state;
    expect(seatOf(held, "p1").points).toBe(before + 2);
  });
});

describe("Safety Inspector", () => {
  const board = () =>
    makeState({
      p1: { hand: ["si"], xp: 3, runePool: RICH },
      cards: [as(order.safetyInspector, "si"), unit("ally"), unit("foe")],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2" }],
    });
  it("each player kills one of their units", () => {
    const done = settle(playUnit(board(), "si"), naming("ally")).state;
    expect(done.permanents.ally).toBeUndefined();
    expect(done.permanents.si).toBeDefined();
    expect(done.permanents.foe).toBeUndefined();
  });
  it("having spent 3 XP, you don't kill one", () => {
    const done = settle(playUnit(board(), "si", { payOptional: true }), naming("ally")).state;
    expect(done.permanents.ally).toBeDefined();
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p1").xp).toBe(0);
  });
});

describe("Scrutinizing Sergeant", () => {
  it("gains 1 XP for each friendly unit", () => {
    const state = makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(order.scrutinizingSergeant, "ss"), unit("a"), unit("b"), unit("foe")],
      permanents: [{ cardId: "a" }, { cardId: "b", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(seatOf(settle(playUnit(state, "ss")).state, "p1").xp).toBe(3);
  });
});

describe("Stalking Wolf", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sw"], runePool: RICH },
      cards: [as(order.stalkingWolf, "sw"), unit("poro", { tags: ["Poro"] }), unit("plain")],
      permanents: [{ cardId: "poro", location: NORTH }, { cardId: "plain" }],
      battlefields: ["bf-north"],
    });
  it("kills a Poro you control as its cost and may be played to its battlefield", () => {
    const done = playUnit(board(), "sw", { destination: NORTH, costChoices: [["poro"]] }).state;
    expect(done.permanents.poro).toBeUndefined();
    expect(done.permanents.sw?.location).toEqual(NORTH);
  });
  it("the cost names only a Bird, Cat, Dog, or Poro", () => {
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "sw", costChoices: [["plain"]] }).ok).toBe(false);
  });
});

describe("Starhound", () => {
  it("returns a Bird, Cat, Dog, or Poro from your trash to your hand", () => {
    const state = makeState({
      p1: { hand: ["sh"], trash: ["plain", "cat"], runePool: RICH },
      cards: [as(order.starhound, "sh"), unit("plain"), unit("cat", { tags: ["Cat"] })],
    });
    const done = settle(playUnit(state, "sh")).state;
    expect(seatOf(done, "p1").hand).toEqual(["cat"]);
    expect(seatOf(done, "p1").trash).toEqual(["plain"]);
  });
});

describe("Ultrasoft Poro", () => {
  const board = (where: Location) =>
    makeState({ cards: [as(order.ultrasoftPoro, "up")], permanents: [{ cardId: "up", location: where }], battlefields: [["bf-north", "p1"]] });
  const activate: Action = { type: "activateAbility", playerId: "p1", sourceId: "up", abilityIndex: 0 };
  it("at a battlefield: exhaust to play two Bird tokens with [Deflect]", () => {
    const done = settle(take(board(NORTH), activate)).state;
    const birds = Object.values(done.permanents).filter((p) => done.cards[p.cardId]?.name === "Bird");
    expect(birds).toHaveLength(2);
    for (const bird of birds) {
      expect(bird.location).toEqual(BASE);
      expect(mightOf(done, bird.cardId)).toBe(1);
      expect(keywordsOf(done, bird.cardId)).toContain("deflect");
    }
    expect(done.permanents.up?.exhausted).toBe(true);
  });
  it("each Bird goes to your base or a battlefield you control, as you choose (R355.2)", () => {
    let asked = 0;
    const done = settle(take(board(NORTH), activate), (options) => {
      asked += 1;
      // The first to the battlefield it stands on, the second to base.
      return options.find((a) => a.type === "decide" && a.targets?.includes(asked === 1 ? "bf-north" : "p1"));
    }).state;
    const birds = Object.values(done.permanents).filter((p) => done.cards[p.cardId]?.name === "Bird");
    expect(birds.map((b) => b.location.kind).sort()).toEqual(["base", "battlefield"]);
  });
  it("not from its base", () => {
    expect(applyAction(board(BASE), activate).ok).toBe(false);
  });
});

describe("Enthralling Protector", () => {
  it("spend 2 XP: buff me", () => {
    const state = makeState({ p1: { xp: 2 }, cards: [as(order.enthrallingProtector, "ep")], permanents: [{ cardId: "ep" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ep", abilityIndex: 0 })).state;
    expect(done.permanents.ep?.buffed).toBe(true);
    expect(seatOf(done, "p1").xp).toBe(0);
    expect(keywordsOf(done, "ep")).toContain("hunt");
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Divining Shells", () => {
  it("has [Vision]; kill this, exhaust: a unit gets +2 [M] this turn", () => {
    const state = makeState({ cards: [as(order.diviningShells, "ds"), unit("ally", { might: 2 })], permanents: [{ cardId: "ds" }, { cardId: "ally" }] });
    expect(keywordsOf(state, "ds")).toContain("vision");
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ds", abilityIndex: 0, targets: ["ally"] })).state;
    expect(mightOf(done, "ally")).toBe(4);
    expect(done.permanents.ds).toBeUndefined();
  });
});

describe("Divining Shells [Vision]", () => {
  it("played, it looks at the top card of your Main Deck, which you may recycle", () => {
    const state = makeState({
      p1: { hand: ["ds"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(order.diviningShells, "ds"), unit("d1"), unit("d2")],
    });
    const done = settle(playUnit(state, "ds"), naming("d1")).state;
    expect(done.permanents.ds).toBeDefined();
    expect(seatOf(done, "p1").mainDeck).toEqual(["d2", "d1"]);
  });
});

describe("Shard of Undoing", () => {
  it("the first friendly unit to die in your Beginning Phase makes each opponent kill a unit", () => {
    const state = toP1Turn(
      makeState({
        p1: { mainDeck: ["d1"] },
        cards: [as(order.shardOfUndoing, "shard"), unit("temp", { keywords: ["temporary"] }), unit("f1"), unit("f2"), unit("d1")],
        permanents: [{ cardId: "shard" }, { cardId: "temp" }, { cardId: "f1", controller: "p2" }, { cardId: "f2", controller: "p2" }],
      }),
    );
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), naming("f2")).state;
    expect(done.permanents.temp).toBeUndefined();
    expect(done.permanents.f2).toBeUndefined();
    expect(done.permanents.f1).toBeDefined();
  });
  it("only the first such death each turn", () => {
    const state = toP1Turn(
      makeState({
        p1: { mainDeck: ["d1"] },
        cards: [
          as(order.shardOfUndoing, "shard"),
          unit("t1", { keywords: ["temporary"] }),
          unit("t2", { keywords: ["temporary"] }),
          unit("f1"),
          unit("f2"),
          unit("d1"),
        ],
        permanents: [{ cardId: "shard" }, { cardId: "t1" }, { cardId: "t2" }, { cardId: "f1", controller: "p2" }, { cardId: "f2", controller: "p2" }],
      }),
    );
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(done.permanents.t1).toBeUndefined();
    expect(done.permanents.t2).toBeUndefined();
    expect(["f1", "f2"].filter((id) => done.permanents[id] !== undefined)).toHaveLength(1);
  });
  it("a death in the Main Phase does nothing", () => {
    const state = makeState({
      p1: { hand: ["slay"] },
      cards: [as(order.shardOfUndoing, "shard"), slay, unit("ally"), unit("f1")],
      permanents: [{ cardId: "shard" }, { cardId: "ally" }, { cardId: "f1", controller: "p2" }],
    });
    expect(settle(play(state, "slay", { targets: ["ally"] })).state.permanents.f1).toBeDefined();
  });
});

describe("Shepherd's Heirloom", () => {
  it("gains 1 XP when played, and equips for 1 XP (+2 [M])", () => {
    const state = makeState({ p1: { hand: ["sh"], runePool: RICH }, cards: [as(order.shepherdsHeirloom, "sh"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] });
    const played = settle(playUnit(state, "sh")).state;
    expect(seatOf(played, "p1").xp).toBe(1);
    const equipped = settle(take(played, { type: "activateAbility", playerId: "p1", sourceId: "sh", abilityIndex: 1, targets: ["ally"] })).state;
    expect(equipped.permanents.sh?.attachedTo).toBe("ally");
    expect(mightOf(equipped, "ally")).toBe(4);
    expect(seatOf(equipped, "p1").xp).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Heroic Charge", () => {
  const board = () =>
    makeState({
      p1: { hand: ["hc"], runePool: RICH },
      cards: [as(order.heroicCharge, "hc"), unit("ally", { might: 2 }), unit("foe"), unit("far")],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "foe", controller: "p2", location: NORTH }, { cardId: "far", controller: "p2" }],
      battlefields: ["bf-north"],
    });
  it("gives a friendly unit +1 [M] and stuns an enemy unit at its location", () => {
    const done = settle(play(board(), "hc", { targets: ["ally", "foe"] })).state;
    expect(mightOf(done, "ally")).toBe(3);
    expect(done.permanents.foe?.stunned).toBe(true);
  });
  it("the enemy must be at the friendly unit's location", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "hc", targets: ["ally", "far"] }).ok).toBe(false);
  });
});

describe("Sacrifice", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sac"], mainDeck: ["d1", "d2"], runeDeck: ["r1"], runePool: RICH },
      cards: [as(order.sacrifice, "sac"), unit("big", { might: 5 }), unit("small", { might: 4 }), unit("d1"), unit("d2"), runeCard("r1", "order")],
      permanents: [{ cardId: "big" }, { cardId: "small" }],
    });
  it("kills a friendly [Mighty] unit as its cost; draw 2 and channel 1 rune exhausted", () => {
    const done = settle(play(board(), "sac", { costChoices: [["big"]] })).state;
    expect(done.permanents.big).toBeUndefined();
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
    expect(done.runes.r1?.exhausted).toBe(true);
  });
  it("a unit under 5 Might can't pay it", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "sac", costChoices: [["small"]] }).ok).toBe(false);
  });
});

describe("Soul Harvest", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sh"], runePool: RICH },
      cards: [as(order.soulHarvest, "sh"), unit("weak", { might: 3 }), unit("strong", { might: 4 })],
      permanents: [{ cardId: "weak", controller: "p2", location: NORTH }, { cardId: "strong", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
  it("kills a unit at a battlefield with 3 [M] or less", () => {
    expect(settle(play(board(), "sh", { targets: ["weak"] })).state.permanents.weak).toBeUndefined();
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "sh", targets: ["strong"] }).ok).toBe(false);
  });
});

describe("Tactical Retreat", () => {
  it("the next time the unit would die this turn, it is healed, exhausted and recalled instead", () => {
    const state = makeState({
      p1: { hand: ["tr", "slay"], runePool: RICH },
      cards: [as(order.tacticalRetreat, "tr"), slay, unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally", location: NORTH, damage: 1 }],
      battlefields: [["bf-north", "p1"]],
    });
    const shielded = settle(play(state, "tr", { targets: ["ally"] })).state;
    const done = settle(play(shielded, "slay", { targets: ["ally"] })).state;
    expect(done.permanents.ally?.location).toEqual(BASE);
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(done.permanents.ally?.damage).toBe(0);
  });
  it("only the next time: a second kill that turn takes the unit", () => {
    const state = makeState({
      p1: { hand: ["tr", "slay", "slay2"], runePool: RICH },
      cards: [as(order.tacticalRetreat, "tr"), slay, { ...slay, id: "slay2" }, unit("ally")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const once = settle(play(settle(play(state, "tr", { targets: ["ally"] })).state, "slay", { targets: ["ally"] })).state;
    expect(once.permanents.ally).toBeDefined();
    expect(settle(play(once, "slay2", { targets: ["ally"] })).state.permanents.ally).toBeUndefined();
  });
});

describe("The Ruination", () => {
  it("kills all units, both sides', together", () => {
    const state = makeState({
      p1: { hand: ["ruin"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(order.theRuination, "ruin"), as(order.loyalPoro, "lp"), unit("ally"), unit("foe"), unit("d1"), unit("gear", { type: "gear" })],
      permanents: [{ cardId: "lp", location: NORTH }, { cardId: "ally", location: NORTH }, { cardId: "foe", controller: "p2" }, { cardId: "gear" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "ruin")).state;
    expect(done.permanents.lp).toBeUndefined();
    expect(done.permanents.ally).toBeUndefined();
    expect(done.permanents.foe).toBeUndefined();
    expect(done.permanents.gear).toBeDefined();
    // Loyal Poro died beside its ally, not alone.
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

describe("Undying Loyalty", () => {
  const board = (energy: number) =>
    makeState({
      p1: { hand: ["ul"], trash: ["poro", "plain", "pricey"], runePool: pool({ energy, power: { order: 1 } }) },
      cards: [
        as(order.undyingLoyalty, "ul"),
        unit("poro", { tags: ["Poro"], cost: { energy: 2, power: {}, anyPower: 0 } }),
        unit("plain", { cost: { energy: 2, power: { order: 1 }, anyPower: 0 } }),
        unit("pricey", { cost: { energy: 3, power: {}, anyPower: 0 } }),
      ],
    });
  it("choosing a Poro, it costs [2] less and plays it from the trash", () => {
    const done = settle(play(board(0), "ul", { targets: ["poro"] })).state;
    expect(done.permanents.poro?.location).toEqual(BASE);
    expect(seatOf(done, "p1").trash).not.toContain("poro");
  });
  it("any other unit costs the full [2], ignoring the unit's own cost", () => {
    expect(applyAction(board(0), { type: "playSpell", playerId: "p1", cardId: "ul", targets: ["plain"] }).ok).toBe(false);
    const done = settle(play(board(2), "ul", { targets: ["plain"] })).state;
    expect(done.permanents.plain).toBeDefined();
  });
  it("a unit costing more than [2] can't be chosen", () => {
    expect(applyAction(board(5), { type: "playSpell", playerId: "p1", cardId: "ul", targets: ["pricey"] }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["order-unl"] ?? [])].sort());
  });
});
