import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, draw, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as mind from "../src/decks/mind-unl.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { mind: 9 }, universalPower: 9 });

// ---------------------------------------------------------------------------
// The ledger: what this file fires, checked against `ledger/mind-unl.ts`.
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
    p1: { mainDeck: ["d1", "d2", "d3", "d4"], ...extra },
    cards: [...cards, unit("d1"), unit("d2"), unit("d3"), unit("d4")],
    permanents: here.map((cardId) => ({ cardId, location: NORTH })),
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], energy = 0): CardInstance => ({
  ...unit(id, { type: "spell", cost: { energy, power: {}, anyPower: 0 } }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const universal = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((n, b) => n + b.universalPower, 0);

// ---------------------------------------------------------------------------
// Holding, and the battlefield.
// ---------------------------------------------------------------------------

describe("Blue Sentinel", () => {
  it("holding: its own hold effect twice, so [A][A] arrives at the start of the Main Phase", () => {
    const done = settle(take(holding([as(mind.blueSentinel, "bs")], ["bs"]), { type: "endTurn", playerId: "p2" })).state;
    expect(done.turn.phase).toBe("main");
    expect(universal(done)).toBe(2);
  });
  it("your other hold effects here trigger an additional time; not at another battlefield", () => {
    const holder = unit("holder", {
      abilities: [{ kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: draw(1) }],
    });
    const run = (sentinelAt: Location) => {
      const base = holding([as(mind.blueSentinel, "bs"), holder], ["holder"]);
      const state: GameState = { ...base, permanents: { ...base.permanents, bs: { cardId: "bs", controller: "p1", exhausted: false, location: sentinelAt, damage: 0 } } };
      return seatOf(settle(take(state, { type: "endTurn", playerId: "p2" })).state, "p1").hand.length;
    };
    // The turn's own draw, plus the holder's draws.
    expect(run(NORTH)).toBe(3);
    expect(run(BASE)).toBe(2);
  });
  it("a keyword hold effect counts too: [Hunt 2] here is gained twice", () => {
    const done = settle(take(holding([as(mind.blueSentinel, "bs"), as(mind.gustwalker, "gw")], ["bs", "gw"]), { type: "endTurn", playerId: "p2" })).state;
    expect(seatOf(done, "p1").xp).toBe(4);
  });
  it("has [Shield 2]", () => {
    const state = makeState({ cards: [as(mind.blueSentinel, "bs")], permanents: [{ cardId: "bs", location: NORTH, designation: "defender" }], battlefields: ["bf-north"] });
    expect(mightOf(state, "bs")).toBe(6);
  });
});

describe("Gustwalker", () => {
  const at = (xp: number) => makeState({ p1: { xp }, cards: [as(mind.gustwalker, "gw")], permanents: [{ cardId: "gw" }] });
  it("[Level 3]: +1 Might and [Ganking]", () => {
    expect(mightOf(at(2), "gw")).toBe(3);
    expect(keywordsOf(at(2), "gw")).not.toContain("ganking");
    expect(mightOf(at(3), "gw")).toBe(4);
    expect(keywordsOf(at(3), "gw")).toContain("ganking");
  });
  it("[Hunt 2]: holding gains 2 XP", () => {
    const done = settle(take(holding([as(mind.gustwalker, "gw")], ["gw"]), { type: "endTurn", playerId: "p2" })).state;
    expect(seatOf(done, "p1").xp).toBe(2);
  });
});

describe("Gutter Palace", () => {
  const board = (unitsThere: number, handSize: number) => {
    const ids = ["u1", "u2", "u3", "u4"].slice(0, unitsThere);
    const hand = ["h1", "h2", "h3", "h4", "h5"].slice(0, handSize);
    return holding([as(mind.gutterPalace, "gp"), ...ids.map((id) => unit(id)), ...hand.map((id) => unit(id))], ids, { hand });
  };
  const begin = (state: GameState) => {
    const withGear: GameState = { ...state, permanents: { ...state.permanents, gp: { cardId: "gp", controller: "p1", exhausted: false, location: BASE, damage: 0 } } };
    return settle(take(withGear, { type: "endTurn", playerId: "p2" })).state;
  };
  it("exactly 4 cards in hand and exactly 4 units at battlefields: you win at the start of your Beginning Phase", () => {
    expect(begin(board(4, 4)).winner).toBe("p1");
  });
  it("not with 3 units, nor with 5 cards", () => {
    expect(begin(board(3, 4)).winner).toBeNull();
    expect(begin(board(4, 5)).winner).toBeNull();
  });
  it("Discard 1, exhaust: plays a 1-Might Bird with [Deflect]", () => {
    const state = makeState({ p1: { hand: ["junk"] }, cards: [as(mind.gutterPalace, "gp"), unit("junk")], permanents: [{ cardId: "gp" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "gp", abilityIndex: 1, costChoices: [["junk"]] })).state;
    const [bird] = unitsNamed(done, "Bird");
    expect(bird).toBeDefined();
    expect(keywordsOf(done, bird!.cardId)).toContain("deflect");
    expect(mightOf(done, bird!.cardId)).toBe(1);
    expect(bird!.location).toEqual(BASE);
    expect(seatOf(done, "p1").trash).toEqual(["junk"]);
    expect(done.permanents.gp?.exhausted).toBe(true);
  });
  it("the Bird may be played to a battlefield you control (R355.2.a)", () => {
    const state = makeState({
      p1: { hand: ["junk"] },
      cards: [as(mind.gutterPalace, "gp"), unit("junk"), unit("guard")],
      permanents: [{ cardId: "gp" }, { cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "gp", abilityIndex: 1, costChoices: [["junk"]] }), naming("bf-north")).state;
    const [bird] = unitsNamed(done, "Bird");
    expect(bird?.location).toEqual(NORTH);
    expect(bird?.exhausted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Chakram Dancer", () => {
  it("[Ambush]; played: your other units here get [Shield] this turn", () => {
    const state = makeState({
      p1: { hand: ["cd"], runePool: RICH },
      cards: [as(mind.chakramDancer, "cd"), unit("ally"), unit("away")],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "away" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playUnit(state, "cd", { destination: NORTH })).state;
    expect(keywordsOf(done, "ally")).toContain("shield");
    expect(keywordsOf(done, "away")).not.toContain("shield");
    expect(keywordsOf(done, "cd")).not.toContain("shield");
    expect(keywordsOf(done, "cd")).toContain("ambush");
    // [Shield] is +1 Might while defending (R815), and only that.
    const defending = (id: string): GameState => ({ ...done, permanents: { ...done.permanents, [id]: { ...done.permanents[id]!, designation: "defender" } } });
    expect(mightOf(done, "ally")).toBe(mightOf(state, "ally"));
    expect(mightOf(defending("ally"), "ally")).toBe(mightOf(state, "ally") + 1);
    expect(mightOf(defending("cd"), "cd")).toBe(3);
  });
  it("the [Shield] lasts this turn only", () => {
    const state = makeState({
      p1: { hand: ["cd"], mainDeck: ["d1", "d2"], runePool: RICH },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(mind.chakramDancer, "cd"), unit("ally"), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const played = settle(playUnit(state, "cd", { destination: NORTH })).state;
    const next = settle(take(played, { type: "endTurn", playerId: "p1" })).state;
    expect(next.turn.player).toBe("p2");
    expect(keywordsOf(next, "ally")).not.toContain("shield");
  });
});

describe("Dramatic Visionary", () => {
  it("[Deathknell]: [Predict 2]", () => {
    const state = makeState({
      p1: { hand: ["slay"], mainDeck: ["d1", "d2", "d3"] },
      cards: [as(mind.dramaticVisionary, "dv"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "dv" }],
    });
    const done = settle(play(state, "slay", { targets: ["dv"] }), (o, s) => (s.pending?.prompt.kind === "predict" ? naming("d1")(o) : undefined));
    // d1 was recycled to the bottom; d2 stays on top, d3 was never seen.
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "d3", "d1"]);
  });
});

describe("Fate Weaver", () => {
  it("looks at 4 and may draw a spell costing [4] or more; the rest are recycled", () => {
    const state = makeState({
      p1: { hand: ["fw"], mainDeck: ["cheap", "big", "body", "huge", "fifth"], runePool: RICH },
      cards: [
        as(mind.fateWeaver, "fw"),
        unit("cheap", { type: "spell", cost: { energy: 3, power: {}, anyPower: 0 } }),
        unit("big", { type: "spell", cost: { energy: 4, power: {}, anyPower: 0 } }),
        unit("body", { cost: { energy: 6, power: {}, anyPower: 0 } }),
        unit("huge", { type: "spell", cost: { energy: 7, power: {}, anyPower: 0 } }),
        unit("fifth"),
      ],
    });
    const offered: string[][] = [];
    const done = settle(playUnit(state, "fw"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed") offered.push([...s.pending.prompt.legal]);
      return naming("big")(o);
    }).state;
    expect(offered[0]?.sort()).toEqual(["big", "huge", "none"]);
    expect(seatOf(done, "p1").hand).toEqual(["big"]);
    expect(seatOf(done, "p1").mainDeck[0]).toBe("fifth");
  });
});

describe("Icevale Archer", () => {
  it("attacking: may pay [1] to give a unit here -1 Might this turn", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 1 }) },
      cards: [as(mind.icevaleArcher, "ia"), unit("foe", { might: 5 })],
      permanents: [{ cardId: "ia" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ia", destination: NORTH }), (o) => yes(o) ?? naming("foe")(o)).state;
    expect(mightOf(done, "foe")).toBe(4);
    expect(seatOf(done, "p1").runePool.buckets.reduce((n, b) => n + b.energy, 0)).toBe(0);
  });
  it("without [1] to pay, nothing happens", () => {
    const state = makeState({
      cards: [as(mind.icevaleArcher, "ia"), unit("foe", { might: 5 })],
      permanents: [{ cardId: "ia" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const moved = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ia", destination: NORTH }), (o) => yes(o) ?? naming("foe")(o));
    expect(mightOf(moved.state, "foe")).toBe(5);
  });
});

describe("Jhin, Meticulous Killer", () => {
  const board = (spellEnergy: number) =>
    makeState({
      p1: { hand: ["spell", "jhin"], mainDeck: ["d1"], runePool: pool({ energy: spellEnergy, power: { mind: 1 } }) },
      cards: [as(mind.jhinMeticulousKiller, "jhin"), spellDoing("spell", { op: "draw", count: 0 }, [], spellEnergy), unit("d1")],
    });
  it("after spending [4] on a spell this turn, may be played for [Mind]", () => {
    const cast = settle(play(board(4), "spell")).state;
    expect(seatOf(cast, "p1").spellEnergyPeakThisTurn).toBe(4);
    const done = settle(playUnit(cast, "jhin", { playFrom: 1 })).state;
    expect(done.permanents.jhin?.location).toEqual(BASE);
  });
  it("the same holds for the Chosen Champion in the Champion Zone", () => {
    const base = board(4);
    const zoned: GameState = { ...base, players: { ...base.players, p1: { ...base.players.p1!, hand: ["spell"], champion: "jhin" } } };
    const cast = settle(play(zoned, "spell")).state;
    const done = settle(playUnit(cast, "jhin", { playFrom: 1 })).state;
    expect(done.permanents.jhin?.location).toEqual(BASE);
    expect(seatOf(done, "p1").champion).toBeNull();
    // Without the spell, only the full cost is offered.
    expect(applyAction(zoned, { type: "playUnitFromHand", playerId: "p1", cardId: "jhin", playFrom: 1 }).ok).toBe(false);
  });
  it("not after a cheaper spell", () => {
    const cast = settle(play(board(3), "spell")).state;
    expect(applyAction(cast, { type: "playUnitFromHand", playerId: "p1", cardId: "jhin", playFrom: 1 }).ok).toBe(false);
  });
  it("has [Vision]", () => {
    const state = makeState({ cards: [as(mind.jhinMeticulousKiller, "jhin")], permanents: [{ cardId: "jhin" }] });
    expect(keywordsOf(state, "jhin")).toContain("vision");
  });
});

describe("Lillia, Fae Fawn", () => {
  it("moving from a location plays a 3-Might Sprite with [Temporary] there", () => {
    const state = makeState({ cards: [as(mind.lilliaFaeFawn, "lil")], permanents: [{ cardId: "lil" }], battlefields: ["bf-north"] });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "lil", destination: NORTH })).state;
    const [sprite] = unitsNamed(done, "Sprite");
    expect(sprite?.location).toEqual(BASE);
    expect(sprite?.exhausted).toBe(true);
    expect(keywordsOf(done, sprite!.cardId)).toContain("temporary");
    expect(done.permanents.lil?.location).toEqual(NORTH);
  });
  it("'there' is where it moved from: leaving a battlefield leaves the Sprite at that battlefield", () => {
    const state = makeState({ cards: [as(mind.lilliaFaeFawn, "lil")], permanents: [{ cardId: "lil", location: NORTH }], battlefields: [["bf-north", "p1"]] });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "lil", destination: BASE })).state;
    const [sprite] = unitsNamed(done, "Sprite");
    expect(sprite?.location).toEqual(NORTH);
    expect(mightOf(done, sprite!.cardId)).toBe(3);
    expect(done.permanents.lil?.location).toEqual(BASE);
  });
  it("has [Accelerate]", () => {
    const state = makeState({ cards: [as(mind.lilliaFaeFawn, "lil")], permanents: [{ cardId: "lil" }] });
    expect(keywordsOf(state, "lil")).toContain("accelerate");
  });
});

describe("Ruined Rex", () => {
  it("[Deathknell]: deals 4 to an enemy unit", () => {
    const state = makeState({
      p1: { hand: ["slay"] },
      cards: [as(mind.ruinedRex, "rex"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("foe", { might: 9 })],
      permanents: [{ cardId: "rex" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(play(state, "slay", { targets: ["rex"] }), naming("foe")).state;
    expect(done.permanents.foe?.damage).toBe(4);
  });
});

describe("Soul Shepherd", () => {
  it("your token units have +1 Might", () => {
    const state = makeState({
      p1: { hand: ["burst"], runePool: RICH },
      cards: [as(mind.soulShepherd, "ss"), as(mind.spriteBurst, "burst"), unit("plain", { might: 2 })],
      permanents: [{ cardId: "ss" }, { cardId: "plain" }],
    });
    const done = settle(play(state, "burst")).state;
    const sprites = unitsNamed(done, "Sprite");
    expect(sprites).toHaveLength(2);
    expect(mightOf(done, sprites[0]!.cardId)).toBe(4);
    expect(mightOf(done, "plain")).toBe(2);
    expect(mightOf(done, "ss")).toBe(3);
  });
});

describe("Spectral Centaur", () => {
  it("another friendly unit dying gives it +2 Might this turn", () => {
    const state = makeState({
      p1: { hand: ["slay"] },
      cards: [as(mind.spectralCentaur, "sc"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("ally"), unit("foe")],
      permanents: [{ cardId: "sc" }, { cardId: "ally" }, { cardId: "foe", controller: "p2" }],
    });
    expect(mightOf(settle(play(state, "slay", { targets: ["ally"] })).state, "sc")).toBe(7);
    expect(mightOf(settle(play(state, "slay", { targets: ["foe"] })).state, "sc")).toBe(5);
  });
});

describe("Sprite Queen", () => {
  it("played: a ready Sprite to your base", () => {
    const state = makeState({ p1: { hand: ["sq"], runePool: RICH }, cards: [as(mind.spriteQueen, "sq")] });
    const [sprite] = unitsNamed(settle(playUnit(state, "sq")).state, "Sprite");
    expect(sprite?.location).toEqual(BASE);
    expect(sprite?.exhausted).toBe(false);
  });
  it("at the start of your Beginning Phase: another", () => {
    const base = holding([as(mind.spriteQueen, "sq")], []);
    const state: GameState = { ...base, permanents: { sq: { cardId: "sq", controller: "p1", exhausted: false, location: BASE, damage: 0 } } };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(unitsNamed(done, "Sprite")).toHaveLength(1);
  });
});

describe("Zilean, Time Mage", () => {
  const board = (at: Location) =>
    makeState({
      p1: { hand: ["b1", "b2"], runePool: RICH },
      cards: [as(mind.zileanTimeMage, "zil"), as(mind.spriteBurst, "b1"), as(mind.spriteBurst, "b2")],
      permanents: [{ cardId: "zil", location: at }],
      battlefields: [["bf-north", "p1"]],
    });
  it("at a battlefield, once each turn: a token unit comes with an additional copy", () => {
    const one = settle(play(board(NORTH), "b1")).state;
    expect(unitsNamed(one, "Sprite")).toHaveLength(3);
    expect(unitsNamed(one, "Sprite").every((s) => s.exhausted === false)).toBe(true);
    const two = settle(play(one, "b2")).state;
    expect(unitsNamed(two, "Sprite")).toHaveLength(5);
  });
  it("not from its base", () => {
    expect(unitsNamed(settle(play(board(BASE), "b1")).state, "Sprite")).toHaveLength(2);
  });
  it("R371.2.b: it is a 'may'; declining keeps the allowance for a later token this turn", () => {
    const decline = (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === "Decline");
    const asked: string[][] = [];
    const one = settle(play(board(NORTH), "b1"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseOne") asked.push([...s.pending.prompt.legal]);
      return decline(o);
    }).state;
    // Asked for each of the two Sprites, since each is placed on its own.
    expect(asked).toEqual([["Play an additional copy", "Decline"], ["Play an additional copy", "Decline"]]);
    expect(unitsNamed(one, "Sprite")).toHaveLength(2);
    const two = settle(play(one, "b2")).state;
    expect(unitsNamed(two, "Sprite")).toHaveLength(5);
  });
  it("a gear token is not a token unit: no question, no copy", () => {
    const state = makeState({
      p1: { hand: ["g"], runePool: RICH },
      cards: [as(mind.zileanTimeMage, "zil"), spellDoing("g", { op: "createToken", token: "gold", count: 1 })],
      permanents: [{ cardId: "zil", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "g")).state;
    expect(unitsNamed(done, "Gold")).toHaveLength(1);
  });
  it("the copy of Lillia's Sprite is played to the same place", () => {
    const state = makeState({
      cards: [as(mind.zileanTimeMage, "zil"), as(mind.lilliaFaeFawn, "lil")],
      permanents: [{ cardId: "zil", location: NORTH }, { cardId: "lil", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "lil", destination: BASE })).state;
    const sprites = unitsNamed(done, "Sprite");
    expect(sprites).toHaveLength(2);
    expect(sprites.every((s) => s.location.kind === "battlefield" && s.exhausted)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Crescent Strike", () => {
  it("4 to the chosen enemy unit at the chosen battlefield, 1 to each other enemy unit there", () => {
    const state = makeState({
      p1: { hand: ["cs"], runePool: RICH },
      cards: [as(mind.crescentStrike, "cs"), unit("f1", { might: 9 }), unit("f2", { might: 9 }), unit("ally", { might: 9 }), unit("home", { might: 9 })],
      permanents: [
        { cardId: "f1", controller: "p2", location: NORTH },
        { cardId: "f2", controller: "p2", location: NORTH },
        { cardId: "ally", location: NORTH },
        { cardId: "home", controller: "p2" },
      ],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "cs", { targets: ["bf-north", "f1"] })).state;
    expect(done.permanents.f1?.damage).toBe(4);
    expect(done.permanents.f2?.damage).toBe(1);
    expect(done.permanents.ally?.damage).toBe(0);
    expect(done.permanents.home?.damage).toBe(0);
  });
  it("the unit must be at the chosen battlefield", () => {
    const state = makeState({
      p1: { hand: ["cs"], runePool: RICH },
      cards: [as(mind.crescentStrike, "cs"), unit("home", { might: 9 })],
      permanents: [{ cardId: "home", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "cs", targets: ["bf-north", "home"] }).ok).toBe(false);
  });
});

describe("Deadly Flourish", () => {
  it("deals 3 to an enemy unit; when it dies this turn, you play a Gold exhausted", () => {
    const state = makeState({
      p1: { hand: ["df"], runePool: RICH },
      cards: [as(mind.deadlyFlourish, "df"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const done = settle(play(state, "df", { targets: ["foe"] })).state;
    expect(done.permanents.foe).toBeUndefined();
    const [gold] = unitsNamed(done, "Gold");
    expect(gold?.controller).toBe("p1");
    expect(gold?.exhausted).toBe(true);
  });
  it("a unit that survives and dies later this turn still pays out", () => {
    const state = makeState({
      p1: { hand: ["df", "slay"], runePool: RICH },
      cards: [as(mind.deadlyFlourish, "df"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const hit = settle(play(state, "df", { targets: ["foe"] })).state;
    expect(hit.permanents.foe?.damage).toBe(3);
    expect(unitsNamed(hit, "Gold")).toHaveLength(0);
    const done = settle(play(hit, "slay", { targets: ["foe"] })).state;
    expect(unitsNamed(done, "Gold")[0]?.controller).toBe("p1");
  });
  it("'this turn': the watch is gone once the turn ends", () => {
    const state = makeState({
      p1: { hand: ["df"], mainDeck: ["d1", "d2"], runePool: RICH },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(mind.deadlyFlourish, "df"), unit("foe", { might: 9 }), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const granted = (s: GameState) => s.modifiers.some((m) => m.targetId === "foe" && m.modification.op === "grantAbility");
    const hit = settle(play(state, "df", { targets: ["foe"] })).state;
    expect(granted(hit)).toBe(true);
    const next = settle(take(hit, { type: "endTurn", playerId: "p1" })).state;
    expect(next.turn.player).toBe("p2");
    expect(granted(next)).toBe(false);
  });
  it("cannot choose a friendly unit", () => {
    const state = makeState({ p1: { hand: ["df"], runePool: RICH }, cards: [as(mind.deadlyFlourish, "df"), unit("mine")], permanents: [{ cardId: "mine" }] });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "df", targets: ["mine"] }).ok).toBe(false);
  });
});

describe("Moonlight Affliction", () => {
  it("gives a unit -10 Might this turn", () => {
    const state = makeState({ p1: { hand: ["ma"], runePool: RICH }, cards: [as(mind.moonlightAffliction, "ma"), unit("big", { might: 12 })], permanents: [{ cardId: "big", controller: "p2" }] });
    expect(mightOf(settle(play(state, "ma", { targets: ["big"] })).state, "big")).toBe(2);
  });
});

describe("Smoke and Mirrors", () => {
  const board = (temporary: boolean) =>
    makeState({
      p1: { hand: ["sm"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(mind.smokeAndMirrors, "sm"), unit("here", { keywords: temporary ? ["temporary"] : [] }), unit("there"), unit("d1")],
      permanents: [{ cardId: "here" }, { cardId: "there", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
  it("with a [Temporary] unit among them, they trade places; draw 1", () => {
    const done = settle(play(board(true), "sm", { targets: ["here", "there"] })).state;
    expect(done.permanents.here?.location).toEqual(NORTH);
    expect(done.permanents.there?.location).toEqual(BASE);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("without one, nobody moves; still draw 1", () => {
    const done = settle(play(board(false), "sm", { targets: ["here", "there"] })).state;
    expect(done.permanents.here?.location).toEqual(BASE);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("the second unit must be at a different location", () => {
    const state = makeState({
      p1: { hand: ["sm"], runePool: RICH },
      cards: [as(mind.smokeAndMirrors, "sm"), unit("a"), unit("b")],
      permanents: [{ cardId: "a" }, { cardId: "b" }],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "sm", targets: ["a", "b"] }).ok).toBe(false);
  });
});

describe("Sprite Burst", () => {
  it("plays two ready Sprites with [Temporary]", () => {
    const state = makeState({ p1: { hand: ["sb"], runePool: RICH }, cards: [as(mind.spriteBurst, "sb")] });
    const sprites = unitsNamed(settle(play(state, "sb")).state, "Sprite");
    expect(sprites).toHaveLength(2);
    expect(sprites.every((s) => s.exhausted === false)).toBe(true);
    expect(sprites.every((s) => keywordsOf(settle(play(state, "sb")).state, s.cardId).includes("temporary"))).toBe(true);
  });
  it("R355.2.a: each goes to your base or a battlefield you control, chosen one at a time; never an enemy battlefield", () => {
    const state = makeState({
      p1: { hand: ["sb"], runePool: RICH },
      cards: [as(mind.spriteBurst, "sb"), unit("guard"), unit("foe")],
      // R190 — a battlefield is held while a unit of its controller's stands there.
      permanents: [{ cardId: "guard", location: NORTH }, { cardId: "foe", controller: "p2", location: { kind: "battlefield", id: "bf-south" } }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    const offered: string[][] = [];
    let asked = 0;
    const done = settle(play(state, "sb"), (o, s) => {
      if (s.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      offered.push([...s.pending.prompt.legal]);
      asked += 1;
      return naming(asked === 1 ? "bf-north" : "p1")(o);
    }).state;
    expect(offered).toEqual([["p1", "bf-north"], ["p1", "bf-north"]]);
    const sprites = unitsNamed(done, "Sprite");
    expect(sprites.map((s) => s.location)).toEqual([NORTH, BASE]);
    expect(sprites.every((s) => s.exhausted === false)).toBe(true);
  });
});

describe("Turn to Dust", () => {
  it("gives a gear [Temporary]", () => {
    const state = makeState({ p1: { hand: ["td"], runePool: RICH }, cards: [as(mind.turnToDust, "td"), gearCard("relic")], permanents: [{ cardId: "relic", controller: "p2" }] });
    expect(keywordsOf(settle(play(state, "td", { targets: ["relic"] })).state, "relic")).toContain("temporary");
  });
  it("the gear is then killed at the start of its controller's Beginning Phase, not before", () => {
    const state = makeState({
      p1: { hand: ["td"], mainDeck: ["d1", "d2"], runePool: RICH },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(mind.turnToDust, "td"), gearCard("relic"), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "relic", controller: "p2" }],
    });
    const cast = settle(play(state, "td", { targets: ["relic"] })).state;
    expect(cast.permanents.relic).toBeDefined();
    const theirs = settle(take(cast, { type: "endTurn", playerId: "p1" })).state;
    expect(theirs.turn.player).toBe("p2");
    expect(theirs.permanents.relic).toBeUndefined();
    expect(seatOf(theirs, "p2").trash).toContain("relic");
  });
  it("cannot choose a unit", () => {
    const state = makeState({ p1: { hand: ["td"], runePool: RICH }, cards: [as(mind.turnToDust, "td"), unit("body")], permanents: [{ cardId: "body", controller: "p2" }] });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "td", targets: ["body"] }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Frigid Jewel", () => {
  const board = (spells: CardInstance[]) =>
    makeState({
      p1: { hand: spells.map((s) => s.id), mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(mind.frigidJewel, "fj"), ...spells, unit("ally", { might: 2 }), unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "fj" }, { cardId: "ally" }],
    });
  it("drawing your second card this turn gives a friendly unit +2 Might this turn", () => {
    const done = settle(play(board([spellDoing("dr", draw(2))]), "dr"), naming("ally")).state;
    expect(mightOf(done, "ally")).toBe(4);
  });
  it("only the second: a first draw does nothing, and a third does nothing more", () => {
    const first = settle(play(board([spellDoing("one", draw(1)), spellDoing("two", draw(2))]), "one"), naming("ally")).state;
    expect(mightOf(first, "ally")).toBe(2);
    const done = settle(play(first, "two"), naming("ally")).state;
    expect(mightOf(done, "ally")).toBe(4);
  });
});

describe("Sprite Fountain", () => {
  it("played: a ready Sprite to your base; dying: another", () => {
    const state = makeState({
      p1: { hand: ["sf", "slay"], runePool: RICH },
      cards: [as(mind.spriteFountain, "sf"), spellDoing("slay", kill(0), [{ type: "gear" }])],
    });
    const played = settle(playUnit(state, "sf")).state;
    expect(unitsNamed(played, "Sprite")).toHaveLength(1);
    expect(keywordsOf(played, "sf")).toContain("temporary");
    const done = settle(play(played, "slay", { targets: ["sf"] })).state;
    expect(done.permanents.sf).toBeUndefined();
    expect(unitsNamed(done, "Sprite")).toHaveLength(2);
  });
  it("its own [Temporary] kills it at your Beginning Phase, and the [Deathknell] plays a ready Sprite to base", () => {
    const base = holding([as(mind.spriteFountain, "sf")], []);
    const state: GameState = { ...base, permanents: { sf: { cardId: "sf", controller: "p1", exhausted: false, location: BASE, damage: 0 } } };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(done.permanents.sf).toBeUndefined();
    const sprites = unitsNamed(done, "Sprite");
    expect(sprites).toHaveLength(1);
    expect(sprites[0]?.location).toEqual(BASE);
    expect(sprites[0]?.exhausted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["mind-unl"] ?? [])].sort());
  });
});
