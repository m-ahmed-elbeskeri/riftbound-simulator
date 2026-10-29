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
import * as chaos from "../src/decks/chaos-ogn.js";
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

// ---------------------------------------------------------------------------
// Units with keywords only.
// ---------------------------------------------------------------------------

describe("keyword and vanilla units", () => {
  it("Mystic Poro has [Vision]; Shipyard Skulker is a 3-Might unit", () => {
    const state = makeState({ cards: [as(chaos.mysticPoro, "mp"), as(chaos.shipyardSkulker, "ss")], permanents: [{ cardId: "mp" }, { cardId: "ss" }] });
    expect(keywordsOf(state, "mp")).toContain("vision");
    expect(mightOf(state, "ss")).toBe(3);
  });
});

describe("Sai Scout and Miss Fortune, Buccaneer", () => {
  const board = (extra: CardInstance[], permanents: { cardId: string }[], hand: string) =>
    makeState({ p1: { hand: [hand], runePool: CHAOS_RICH }, cards: [...extra, unit("plain")], permanents, battlefields: ["bf-north"] });
  it("Sai Scout may be played to an open battlefield", () => {
    expect(applyAction(board([as(chaos.saiScout, "sai")], [], "sai"), { type: "playUnitFromHand", playerId: "p1", cardId: "sai", destination: NORTH }).ok).toBe(true);
    expect(applyAction(board([], [], "plain"), { type: "playUnitFromHand", playerId: "p1", cardId: "plain", destination: NORTH }).ok).toBe(false);
  });
  it("with Miss Fortune on the board, your units may be played to open battlefields", () => {
    const state = board([as(chaos.missFortuneBuccaneer, "mf")], [{ cardId: "mf" }], "plain");
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "plain", destination: NORTH }).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Moving.
// ---------------------------------------------------------------------------

describe("Kayn, Unleashed", () => {
  it("takes no damage once he has moved twice this turn", () => {
    const base = makeState({ cards: [as(chaos.kaynUnleashed, "kayn")], permanents: [{ cardId: "kayn" }] });
    const moved = (n: number): GameState => ({ ...base, permanents: { ...base.permanents, kayn: { ...base.permanents.kayn!, movesThisTurn: n } } });
    const hit = (s: GameState) => execute(s, dealDamage(3, 0), { controller: "p2", sourceId: "x", targets: ["kayn"] }).state.permanents.kayn?.damage;
    expect(hit(moved(1))).toBe(3);
    expect(hit(moved(2))).toBe(0);
  });
  it("moves are counted as they happen", () => {
    const state = makeState({ cards: [as(chaos.kaynUnleashed, "kayn")], permanents: [{ cardId: "kayn" }], battlefields: ["bf-north"] });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "kayn", destination: NORTH })).state;
    expect(done.permanents.kayn?.movesThisTurn).toBe(1);
  });
});

describe("Yasuo, Windrider", () => {
  it("the third time he moves in a turn, you score 1 point", () => {
    const run = (before: number) => {
      const base = makeState({ cards: [as(chaos.yasuoWindrider, "yas")], permanents: [{ cardId: "yas" }], battlefields: ["bf-north"] });
      const state: GameState = { ...base, permanents: { ...base.permanents, yas: { ...base.permanents.yas!, movesThisTurn: before } } };
      return seatOf(settle(take(state, { type: "standardMove", playerId: "p1", cardId: "yas", destination: NORTH })).state, "p1").points;
    };
    // One for the conquer either way; the third move adds one.
    expect(run(0)).toBe(1);
    expect(run(2)).toBe(2);
  });
});

describe("Stealthy Pursuer", () => {
  it("may follow a friendly unit that moves from its location", () => {
    const state = makeState({ cards: [as(chaos.stealthyPursuer, "sp"), unit("ally")], permanents: [{ cardId: "sp" }, { cardId: "ally" }], battlefields: [["bf-north", "p1"]] });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), yes).state;
    expect(done.permanents.sp?.location).toEqual(NORTH);
  });
});

describe("Maddened Marauder and Zaunite Bouncer", () => {
  const board = (card: CardInstance, id: string) =>
    makeState({
      p1: { hand: [id], runePool: CHAOS_RICH },
      cards: [as(card, id), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("Maddened Marauder moves a unit from a battlefield to its base", () => {
    const done = settle(playUnit(board(chaos.maddenedMarauder, "mm"), "mm"), naming("foe")).state;
    expect(done.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });
  it("Zaunite Bouncer returns a unit at a battlefield to its owner's hand", () => {
    const done = settle(playUnit(board(chaos.zauniteBouncer, "zb"), "zb"), naming("foe")).state;
    expect(seatOf(done, "p2").hand).toEqual(["foe"]);
  });
});

// ---------------------------------------------------------------------------
// The trash.
// ---------------------------------------------------------------------------

describe("returning from the trash", () => {
  const board = (card: CardInstance, id: string) =>
    makeState({ p1: { hand: [id], trash: ["oldSpell", "oldUnit"], runePool: CHAOS_RICH }, cards: [as(card, id), unit("oldSpell", { type: "spell" }), unit("oldUnit")] });
  it("Annie, Stubborn returns a spell", () => {
    expect(seatOf(settle(playUnit(board(chaos.annieStubborn, "annie"), "annie"), naming("oldSpell")).state, "p1").hand).toEqual(["oldSpell"]);
  });
  it("Cemetery Attendant returns a unit", () => {
    expect(seatOf(settle(playUnit(board(chaos.cemeteryAttendant, "ca"), "ca"), naming("oldUnit")).state, "p1").hand).toEqual(["oldUnit"]);
  });
  it("Morbid Return returns a unit", () => {
    expect(seatOf(settle(play(board(chaos.morbidReturn, "mr"), "mr"), naming("oldUnit")).state, "p1").hand).toEqual(["oldUnit"]);
  });
});

describe("Soulgorger", () => {
  it("may play a unit from your trash, ignoring its Energy cost", () => {
    const state = makeState({
      p1: { hand: ["sg"], trash: ["big"], runePool: pool({ energy: 8, power: { chaos: 2 } }) },
      cards: [as(chaos.soulgorger, "sg"), unit("big", { cost: { energy: 6, power: {}, anyPower: 0 }, might: 6 })],
    });
    const done = settle(playUnit(state, "sg"), (o) => yes(o) ?? naming("big")(o)).state;
    expect(done.permanents.big).toBeDefined();
  });
});

describe("Super Mega Death Rocket!", () => {
  it("deals 5 to a unit", () => {
    const state = makeState({ p1: { hand: ["rocket"], runePool: CHAOS_RICH }, cards: [as(chaos.superMegaDeathRocket, "rocket"), unit("foe", { might: 9 })], permanents: [{ cardId: "foe", controller: "p2" }] });
    expect(settle(play(state, "rocket", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(5);
  });
  it("from the trash: when you conquer, may discard 1 to return it to your hand", () => {
    const state = makeState({
      p1: { hand: ["junk"], trash: ["rocket"] },
      cards: [as(chaos.superMegaDeathRocket, "rocket"), unit("junk"), unit("ally")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), (o) => yes(o) ?? naming("junk")(o)).state;
    expect(seatOf(done, "p1").hand).toEqual(["rocket"]);
    expect(seatOf(done, "p1").trash).toEqual(["junk"]);
  });
});

// ---------------------------------------------------------------------------
// Hands and discards.
// ---------------------------------------------------------------------------

describe("Jinx, Rebel", () => {
  it("when you discard, readies and gets +1 Might this turn (once per discard)", () => {
    const state = makeState({
      p1: { hand: ["dump", "a", "b"] },
      cards: [as(chaos.jinxRebel, "jinx"), spellDoing("dump", discard(2)), unit("a"), unit("b")],
      permanents: [{ cardId: "jinx", exhausted: true }],
    });
    const done = settle(play(state, "dump")).state;
    expect(done.permanents.jinx?.exhausted).toBe(false);
    expect(mightOf(done, "jinx")).toBe(6);
  });
});

describe("Invert Timelines", () => {
  it("each player discards their hand, then draws 4", () => {
    const state = makeState({
      p1: { hand: ["it", "a"], mainDeck: ["d1", "d2", "d3", "d4", "d5"], runePool: CHAOS_RICH },
      p2: { hand: ["b", "c"], mainDeck: ["e1", "e2", "e3", "e4"] },
      cards: [as(chaos.invertTimelines, "it"), ...["a", "b", "c", "d1", "d2", "d3", "d4", "d5", "e1", "e2", "e3", "e4"].map((id) => unit(id))],
    });
    const done = settle(play(state, "it")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2", "d3", "d4"]);
    expect(seatOf(done, "p2").hand).toEqual(["e1", "e2", "e3", "e4"]);
    expect(seatOf(done, "p2").trash).toEqual(["b", "c"]);
  });
});

describe("Mindsplitter", () => {
  it("you choose a card from the opponent's revealed hand; they discard it", () => {
    const state = makeState({ p1: { hand: ["ms"], runePool: CHAOS_RICH }, p2: { hand: ["a", "b"] }, cards: [as(chaos.mindsplitter, "ms"), unit("a"), unit("b")] });
    const done = settle(playUnit(state, "ms"), naming("b")).state;
    expect(seatOf(done, "p2").hand).toEqual(["a"]);
    expect(seatOf(done, "p2").trash).toEqual(["b"]);
  });
});

describe("Undercover Agent", () => {
  it("[Deathknell]: discard 2, then draw 2", () => {
    const state = makeState({
      p1: { hand: ["slay", "h1", "h2"], mainDeck: ["d1", "d2"] },
      cards: [as(chaos.undercoverAgent, "ua"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("h1"), unit("h2"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "ua" }],
    });
    const done = settle(play(state, "slay", { targets: ["ua"] })).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
  });
});

// ---------------------------------------------------------------------------
// Everyone's board.
// ---------------------------------------------------------------------------

describe("Acceptable Losses", () => {
  it("each player kills one of their gear, chosen by its controller", () => {
    const state = makeState({
      p1: { hand: ["al"], runePool: CHAOS_RICH },
      cards: [as(chaos.acceptableLosses, "al"), gearCard("g1"), gearCard("g2"), gearCard("g3")],
      permanents: [{ cardId: "g1" }, { cardId: "g2", controller: "p2" }, { cardId: "g3", controller: "p2" }],
    });
    const done = settle(play(state, "al"), naming("g3")).state;
    expect(done.permanents.g1).toBeUndefined();
    expect(done.permanents.g2).toBeDefined();
    expect(done.permanents.g3).toBeUndefined();
  });
});

describe("Whirlwind", () => {
  it("starting with the next player, each player may return a unit to its owner's hand", () => {
    const state = makeState({
      p1: { hand: ["ww"], runePool: CHAOS_RICH },
      cards: [as(chaos.whirlwind, "ww"), unit("mine"), unit("theirs")],
      permanents: [{ cardId: "mine" }, { cardId: "theirs", controller: "p2" }],
    });
    let now = play(state, "ww").state;
    for (let i = 0; i < 6 && now.pending === null && now.chain.length > 0 && now.priority !== null; i += 1) now = take(now, { type: "passPriority", playerId: now.priority }).state;
    expect(now.pending?.player).toBe("p2");
    const done = settle({ state: now, events: [] }, (o, s) => (s.pending?.player === "p2" ? naming("mine")(o) : naming("none")(o))).state;
    expect(seatOf(done, "p1").hand).toEqual(["mine"]);
    expect(done.permanents.theirs).toBeDefined();
  });
});

describe("Kog'Maw, Caustic", () => {
  it("[Deathknell]: deals 4 to all units at his battlefield", () => {
    const state = makeState({
      p1: { hand: ["slay"] },
      cards: [as(chaos.kogMawCaustic, "kog"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("ally", { might: 9 }), unit("foe", { might: 9 }), unit("away", { might: 9 })],
      permanents: [{ cardId: "kog", location: NORTH }, { cardId: "ally", location: NORTH }, { cardId: "foe", controller: "p2", location: NORTH }, { cardId: "away" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "slay", { targets: ["kog"] })).state;
    expect(done.permanents.ally?.damage).toBe(4);
    expect(done.permanents.foe?.damage).toBe(4);
    expect(done.permanents.away?.damage).toBe(0);
  });
});

describe("Tibbers", () => {
  it("deals 3 to all units at battlefields when played", () => {
    const state = makeState({
      p1: { hand: ["tib"], runePool: CHAOS_RICH },
      cards: [as(chaos.tibbers, "tib"), unit("north", { might: 9 }), unit("home", { might: 9 })],
      permanents: [{ cardId: "north", controller: "p2", location: NORTH }, { cardId: "home" }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(playUnit(state, "tib")).state;
    expect(done.permanents.north?.damage).toBe(3);
    expect(done.permanents.home?.damage).toBe(0);
  });
});

describe("Bullet Time", () => {
  it("pay any amount of [A]: that much damage to each enemy unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["bt"], runePool: pool({ energy: 1, power: { chaos: 2 } }) },
      cards: [as(chaos.bulletTime, "bt"), unit("f1", { might: 9 }), unit("f2", { might: 9 }), unit("ally", { might: 9 })],
      permanents: [{ cardId: "f1", controller: "p2", location: NORTH }, { cardId: "f2", controller: "p2", location: NORTH }, { cardId: "ally", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "bt", { targets: ["bf-north"] }), naming("2")).state;
    expect(done.permanents.f1?.damage).toBe(2);
    expect(done.permanents.f2?.damage).toBe(2);
    expect(done.permanents.ally?.damage).toBe(0);
  });
});

describe("Possession", () => {
  it("takes control of an enemy unit at a battlefield and recalls it", () => {
    const state = makeState({
      p1: { hand: ["pos"], runePool: CHAOS_RICH },
      cards: [as(chaos.possession, "pos"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "pos", { targets: ["foe"] })).state;
    expect(controllerOf(done, "foe")).toBe("p1");
    expect(done.permanents.foe?.location).toEqual(BASE);
  });
});

describe("Fading Memories", () => {
  it("gives a unit at a battlefield [Temporary]", () => {
    const state = makeState({
      p1: { hand: ["fm"], runePool: CHAOS_RICH },
      cards: [as(chaos.fadingMemories, "fm"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(keywordsOf(settle(play(state, "fm", { targets: ["foe"], modes: [0] })).state, "foe")).toContain("temporary");
  });
});

describe("Twisted Fate, Gambler", () => {
  const attack = (domain: "fury" | "mind" | "order") => {
    const state = makeState({
      p1: { runeDeck: ["top"], mainDeck: ["d1"] },
      cards: [as(chaos.twistedFateGambler, "tf"), runeCard("top", domain), unit("e1", { might: 9 }), unit("e2", { might: 9 }), unit("d1")],
      permanents: [{ cardId: "tf" }, { cardId: "e1", controller: "p2", location: NORTH }, { cardId: "e2", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "tf", destination: NORTH }), naming("e1"));
  };
  it("Fury: 2 to the chosen enemy unit, 1 to the others there", () => {
    const events = attack("fury").events.filter((e) => e.type === "damageDealt") as { cardId: string; amount: number }[];
    expect(events.some((e) => e.cardId === "e1" && e.amount === 2)).toBe(true);
    expect(events.some((e) => e.cardId === "e2" && e.amount === 1)).toBe(true);
  });
  it("Mind: draw 1", () => expect(attack("mind").events.some((e) => e.type === "cardDrawn")).toBe(true));
  it("Order: stun the chosen enemy unit", () => expect(attack("order").events.some((e) => e.type === "stunned" && e.cardId === "e1")).toBe(true));
});

describe("Nocturne, Horrifying", () => {
  const peek = spellDoing("peek", { op: "lookAtTop", count: 2, keep: 1, optional: true });
  // Reveals without anyone "seeing" (no `cardsSeen`): a reveal that offers
  // nothing to keep, as Void Rush's would with no unit on top.
  const flip = spellDoing("flip", { op: "revealBanishPlay", count: 1, onlyType: "spell" });
  const board = (spell: CardInstance) =>
    makeState({
      p1: { hand: [spell.id], mainDeck: ["noc", "d1"], runePool: pool({ universalPower: 1 }) },
      cards: [as(chaos.nocturneHorrifying, "noc"), spell, unit("d1")],
    });
  it("(Origins errata) looked at from the top of your deck: you may banish him, then play him for [A]", () => {
    const banished = settle(play(board(peek), "peek"), (o) => yes(o) ?? naming("none")(o)).state;
    // Banished first; the old wording played him straight from the deck.
    expect(seatOf(banished, "p1").banished).toEqual(["noc"]);
    expect(banished.permanents.noc).toBeUndefined();
    // "For [A]" replaces his [4][Chaos]: the one [A] in the pool pays it.
    const played = settle(take(banished, { type: "playUnitFromHand", playerId: "p1", cardId: "noc" })).state;
    expect(played.permanents.noc?.location).toEqual(BASE);
    expect(seatOf(played, "p1").banished).toEqual([]);
  });
  it("(Origins errata) revealed from the top counts too, not only looked at", () => {
    const done = settle(play(board(flip), "flip"), (o) => yes(o) ?? naming("none")(o)).state;
    expect(seatOf(done, "p1").banished).toEqual(["noc"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1"]);
  });
  it("banished and not played, he stays banished", () => {
    const banished = settle(play(board(peek), "peek"), (o) => yes(o) ?? naming("none")(o)).state;
    const moved = take(banished, { type: "endTurn", playerId: "p1" }).state;
    expect(seatOf(moved, "p1").banished).toEqual(["noc"]);
    expect(moved.permanents.noc).toBeUndefined();
  });
  it("declining to banish him leaves him in the deck", () => {
    const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
    const done = settle(play(board(peek), "peek"), (o) => no(o) ?? naming("none")(o)).state;
    expect(seatOf(done, "p1").mainDeck).toContain("noc");
    expect(seatOf(done, "p1").banished).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Pack of Wonders", () => {
  it("exhaust: returns another friendly unit or gear to its owner's hand", () => {
    const state = makeState({ cards: [as(chaos.packOfWonders, "pow"), unit("ally")], permanents: [{ cardId: "pow" }, { cardId: "ally" }] });
    expect(seatOf(settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "pow", abilityIndex: 0, targets: ["ally"] })).state, "p1").hand).toEqual(["ally"]);
  });
});

describe("Scrapheap", () => {
  it("draws 1 when played", () => {
    const state = makeState({ p1: { hand: ["sh"], mainDeck: ["d1"], runePool: CHAOS_RICH }, cards: [as(chaos.scrapheap, "sh"), unit("d1")] });
    expect(seatOf(settle(playUnit(state, "sh")).state, "p1").hand).toEqual(["d1"]);
  });
  it("draws 1 when discarded", () => {
    const state = makeState({ p1: { hand: ["dump", "sh"], mainDeck: ["d1"] }, cards: [as(chaos.scrapheap, "sh"), spellDoing("dump", discard(1)), unit("d1")] });
    expect(seatOf(settle(play(state, "dump")).state, "p1").hand).toEqual(["d1"]);
  });
  it("draws 1 when killed", () => {
    const state = makeState({ p1: { hand: ["slay"], mainDeck: ["d1"] }, cards: [as(chaos.scrapheap, "sh"), spellDoing("slay", kill(0), [{ type: "gear" }]), unit("d1")], permanents: [{ cardId: "sh" }] });
    expect(seatOf(settle(play(state, "slay", { targets: ["sh"] })).state, "p1").hand).toEqual(["d1"]);
  });
});

describe("Treasure Trove", () => {
  it("[Chaos], exhaust: kill it; leaving, it draws 1 and channels 1 rune exhausted", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"], runeDeck: ["r1"], runePool: CHAOS_RICH },
      cards: [as(chaos.treasureTrove, "tt"), unit("d1"), runeCard("r1", "chaos")],
      permanents: [{ cardId: "tt" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "tt", abilityIndex: 1 })).state;
    expect(done.permanents.tt).toBeUndefined();
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["chaos-ogn"] ?? [])].sort());
  });
});
