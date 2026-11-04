import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, banish, buff, draw, kill, repeat } from "../src/builders.js";
import { brushCard, tokenCard } from "../src/tokens.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, Cost, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as legends from "../src/decks/legends.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, resolveTop, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };

// ---------------------------------------------------------------------------
// The ledger: what this file fires, checked against `collection-abilities.ts`.
// ---------------------------------------------------------------------------

const EXERCISED = new Set<string>();
const UNDER_TEST = new Map<string, CardInstance>();

function record(events: GameEvent[]): void {
  for (const event of events) {
    if (event.type !== "abilityTriggered") continue;
    const card = UNDER_TEST.get(event.cardId);
    if (card === undefined) continue;
    card.abilities.forEach((ability, index) => {
      if (ability.kind === "triggered") EXERCISED.add(`${card.name}#${index}`);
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

const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const activate = (state: GameState, sourceId: string, abilityIndex: number, targets?: CardId[]) =>
  settle(take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...(targets ? { targets } : {}) }));

const energyIn = (state: GameState, player: "p1" | "p2" = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, bucket) => sum + bucket.energy, 0);

const spellCard = (id: string, price: Partial<Cost>): CardInstance =>
  unit(id, { type: "spell", cost: cost(price), abilities: [activated([], draw(0))] });

/** p1's unit beats a lone weaker defender at p2's battlefield. */
function combat(legendCard: CardInstance, legendId: string, extra: Partial<GameState["players"]["p1"]> = {}): GameState {
  return makeState({
    p1: { legend: legendId, mainDeck: ["d1", "d2"], ...extra },
    cards: [as(legendCard, legendId), unit("champ", { might: 5 }), unit("weak", { might: 1 }), unit("d1"), unit("d2")],
    permanents: [{ cardId: "champ" }, { cardId: "weak", controller: "p2", location: NORTH }],
    battlefields: [["bf-north", "p2"]],
  });
}

// ---------------------------------------------------------------------------
// Resources.
// ---------------------------------------------------------------------------

describe("Butcher of the Sands", () => {
  function charged(): GameState {
    const state = makeState({
      p1: { legend: "bos", hand: ["u2", "s2"], runePool: pool({ universalPower: 2 }) },
      cards: [as(legends.butcherOfTheSands, "bos"), unit("u2", { cost: cost({ energy: 2 }) }), spellCard("s2", { energy: 2 })],
    });
    return activate(state, "bos", 0).state;
  }
  it("[A][A], exhaust: adds [2] that can pay for a unit", () => {
    expect(energyIn(charged())).toBe(2);
    expect(applyAction(charged(), { type: "playUnitFromHand", playerId: "p1", cardId: "u2" }).ok).toBe(true);
  });
  it("but not for a spell", () => {
    expect(applyAction(charged(), { type: "playSpell", playerId: "p1", cardId: "s2" }).ok).toBe(false);
  });
});

describe("Daughter of the Void", () => {
  function charged(): GameState {
    const state = makeState({
      p1: { legend: "dov", hand: ["s1", "u1"] },
      cards: [as(legends.daughterOfTheVoid, "dov"), spellCard("s1", { anyPower: 1 }), unit("u1", { cost: cost({ anyPower: 1 }) })],
    });
    return activate(state, "dov", 0).state;
  }
  it("exhaust: adds [A] that pays for a spell", () => {
    expect(applyAction(charged(), { type: "playSpell", playerId: "p1", cardId: "s1" }).ok).toBe(true);
  });
  it("and not for a unit", () => {
    expect(applyAction(charged(), { type: "playUnitFromHand", playerId: "p1", cardId: "u1" }).ok).toBe(false);
  });
});

describe("Fire Below the Mountain", () => {
  function charged(): GameState {
    const state = makeState({
      p1: { legend: "fbm", hand: ["g1", "s1"] },
      cards: [as(legends.fireBelowTheMountain, "fbm"), unit("g1", { type: "gear", cost: cost({ anyPower: 1 }) }), spellCard("s1", { anyPower: 1 })],
    });
    return activate(state, "fbm", 0).state;
  }
  it("exhaust: adds [A] that pays for gear", () => {
    expect(applyAction(charged(), { type: "playUnitFromHand", playerId: "p1", cardId: "g1" }).ok).toBe(true);
  });
  it("and not for a spell", () => {
    expect(applyAction(charged(), { type: "playSpell", playerId: "p1", cardId: "s1" }).ok).toBe(false);
  });
});

describe("Hand of Noxus", () => {
  const board = () =>
    makeState({
      p1: { legend: "hon", hand: ["u0"] },
      cards: [as(legends.handOfNoxus, "hon"), unit("u0")],
    });
  it("[Legion]: can't be used before you've played a card this turn", () => {
    expect(applyAction(board(), { type: "activateAbility", playerId: "p1", sourceId: "hon", abilityIndex: 0 }).ok).toBe(false);
  });
  it("adds [1] once you have", () => {
    const played = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "u0" })).state;
    expect(energyIn(activate(played, "hon", 0).state)).toBe(1);
  });
});

describe("Dark Child", () => {
  function board(withLegend: boolean): GameState {
    const state = makeState({
      p1: { ...(withLegend ? { legend: "dc" } : {}), runes: ["r1", "r2"] },
      cards: [as(legends.darkChild, "dc"), runeCard("r1", "fury"), runeCard("r2", "fury")],
    });
    return {
      ...state,
      runes: {
        r1: { cardId: "r1", domain: "fury", exhausted: true },
        r2: { cardId: "r2", domain: "fury", exhausted: true },
      },
    };
  }
  it("readies 2 runes at the end of your turn", () => {
    const done = settle(take(board(true), { type: "endTurn", playerId: "p1" }));
    expect(done.state.runes.r1?.exhausted).toBe(false);
    expect(done.state.runes.r2?.exhausted).toBe(false);
  });
  it("(without it they stay exhausted through the opponent's turn)", () => {
    const done = settle(take(board(false), { type: "endTurn", playerId: "p1" }));
    expect(done.state.runes.r1?.exhausted).toBe(true);
  });
});

describe("Relentless Storm", () => {
  function board(): GameState {
    return makeState({
      p1: { legend: "rs", hand: ["big", "small"], runeDeck: ["r1"] },
      cards: [as(legends.relentlessStorm, "rs"), unit("big", { might: 5 }), unit("small", { might: 3 }), runeCard("r1", "fury")],
    });
  }
  it("playing a [Mighty] unit: may exhaust to channel 1 rune exhausted", () => {
    const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "big" }), yes);
    expect(seatOf(done.state, "p1").runes).toEqual(["r1"]);
    expect(done.state.runes.r1?.exhausted).toBe(true);
  });
  it("a unit under 5 Might does not trigger it", () => {
    const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "small" }), yes);
    expect(seatOf(done.state, "p1").runes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Cards.
// ---------------------------------------------------------------------------

describe("Glorious Executioner", () => {
  it("draws 1 when you win a combat", () => {
    const done = settle(take(combat(legends.gloriousExecutioner, "ge"), { type: "standardMove", playerId: "p1", cardId: "champ", destination: NORTH }));
    expect(done.state.permanents.weak).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toContain("d1");
  });
});

describe("Lady of Luminosity", () => {
  function board(): GameState {
    return makeState({
      p1: { legend: "lol", hand: ["s5", "s4"], mainDeck: ["d1"], runePool: pool({ energy: 9 }) },
      cards: [as(legends.ladyOfLuminosity, "lol"), spellCard("s5", { energy: 5 }), spellCard("s4", { energy: 4 }), unit("d1")],
    });
  }
  it("draws 1 when you play a spell that costs [5] or more", () => {
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "s5" }));
    expect(seatOf(done.state, "p1").hand).toEqual(["s4", "d1"]);
  });
  it("not for a [4] spell", () => {
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "s4" }));
    expect(seatOf(done.state, "p1").hand).toEqual(["s5"]);
  });
});

describe("Loose Cannon", () => {
  function nextTurn(withLegend: boolean, hand: string[]): GameState {
    const base = makeState({
      p1: { ...(withLegend ? { legend: "lc" } : {}), hand, mainDeck: ["d1", "d2", "d3"] },
      cards: [as(legends.looseCannon, "lc"), unit("h1"), unit("h2"), unit("d1"), unit("d2"), unit("d3")],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    return settle(take(state, { type: "endTurn", playerId: "p2" })).state;
  }
  it("draws an extra card at the start of your turn with one or fewer in hand", () => {
    expect(seatOf(nextTurn(true, ["h1"]), "p1").hand.length).toBe(seatOf(nextTurn(false, ["h1"]), "p1").hand.length + 1);
  });
  it("not with two", () => {
    expect(seatOf(nextTurn(true, ["h1", "h2"]), "p1").hand.length).toBe(seatOf(nextTurn(false, ["h1", "h2"]), "p1").hand.length);
  });
});

describe("Might of Demacia", () => {
  function conquer(count: number): GameState {
    const ids = ["a", "b", "c", "d"].slice(0, count);
    const state = makeState({
      p1: { legend: "mod", mainDeck: ["d1", "d2", "d3"] },
      cards: [as(legends.mightOfDemacia, "mod"), ...ids.map((id) => unit(id)), unit("d1"), unit("d2"), unit("d3")],
      permanents: ids.map((cardId) => ({ cardId })),
      battlefields: ["bf-north"],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: ids[0]!, destination: NORTH, alsoMove: ids.slice(1) })).state;
  }
  it("draws 2 on a conquer with 4 units there", () => {
    const done = conquer(4);
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(done, "p1").hand).toEqual(expect.arrayContaining(["d1", "d2"]));
  });
  it("not with 3", () => {
    const done = conquer(3);
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(done, "p1").hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Units and tokens.
// ---------------------------------------------------------------------------

describe("Bashful Bloom", () => {
  function board(energy: number, temporaries: number): GameState {
    const ids = Array.from({ length: temporaries }, (_, i) => `t${i}`);
    return makeState({
      p1: { legend: "bb", runePool: pool({ energy }) },
      cards: [as(legends.bashfulBloom, "bb"), ...ids.map((id) => unit(id, { keywords: ["temporary"] }))],
      permanents: ids.map((cardId) => ({ cardId })),
    });
  }
  const sprites = (state: GameState) =>
    Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === "Sprite");
  it("[4], exhaust: plays a ready 3-Might Sprite with [Temporary]", () => {
    const done = activate(board(4, 0), "bb", 0).state;
    const [sprite] = sprites(done);
    expect(sprite?.exhausted).toBe(false);
    expect(mightOf(done, sprite!.cardId)).toBe(3);
    expect(keywordsOf(done, sprite!.cardId)).toContain("temporary");
  });
  it("costs [1] less for each friendly unit with [Temporary]", () => {
    expect(applyAction(board(3, 0), { type: "activateAbility", playerId: "p1", sourceId: "bb", abilityIndex: 0 }).ok).toBe(false);
    expect(sprites(activate(board(2, 2), "bb", 0).state)).toHaveLength(1);
  });
});

describe("Herald of the Arcane", () => {
  it("[1], exhaust: plays a 1-Might Recruit", () => {
    const state = makeState({ p1: { legend: "hota", runePool: pool({ energy: 1 }) }, cards: [as(legends.heraldOfTheArcane, "hota")] });
    const done = activate(state, "hota", 0).state;
    const recruit = Object.values(done.permanents).find((p) => done.cards[p.cardId]?.name === "Recruit");
    expect(recruit?.location).toEqual(BASE);
    expect(mightOf(done, recruit!.cardId)).toBe(1);
  });
});

describe("Bloodharbor Ripper", () => {
  it("[1], exhaust: returns a friendly unit at a battlefield to hand and plays a Gold", () => {
    const state = makeState({
      p1: { legend: "br", runePool: pool({ energy: 1 }) },
      cards: [as(legends.bloodharborRipper, "br"), unit("ally")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = activate(state, "br", 0, ["ally"]).state;
    expect(seatOf(done, "p1").hand).toEqual(["ally"]);
    const gold = Object.values(done.permanents).find((p) => done.cards[p.cardId]?.name === "Gold");
    expect(gold?.exhausted).toBe(true);
  });
});

describe("Mechanized Menace", () => {
  it("your Mechs have [Shield]; other units don't", () => {
    const state = makeState({
      p1: { legend: "mm" },
      cards: [as(legends.mechanizedMenace, "mm"), unit("mech", { tags: ["Mech"] }), unit("plain"), unit("theirs", { tags: ["Mech"] })],
      permanents: [{ cardId: "mech" }, { cardId: "plain" }, { cardId: "theirs", controller: "p2" }],
    });
    expect(keywordsOf(state, "mech")).toContain("shield");
    expect(keywordsOf(state, "plain")).not.toContain("shield");
    expect(keywordsOf(state, "theirs")).not.toContain("shield");
  });
});

describe("Wuju Master", () => {
  const board = (xp: number) =>
    makeState({
      p1: { legend: "wm", xp, hand: ["new"] },
      cards: [as(legends.wujuMaster, "wm"), unit("ally", { might: 2 }), unit("new")],
      permanents: [{ cardId: "ally" }],
    });
  it("[Level 6]: your units have +1 Might", () => {
    expect(mightOf(board(5), "ally")).toBe(2);
    expect(mightOf(board(6), "ally")).toBe(3);
  });
  it("[Level 11]: your units enter ready", () => {
    const at10 = settle(take(board(10), { type: "playUnitFromHand", playerId: "p1", cardId: "new" })).state;
    expect(at10.permanents.new?.exhausted).toBe(true);
    const at11 = settle(take(board(11), { type: "playUnitFromHand", playerId: "p1", cardId: "new" })).state;
    expect(at11.permanents.new?.exhausted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Keywords and Might.
// ---------------------------------------------------------------------------

describe("Bounty Hunter", () => {
  it("exhaust: gives a unit [Ganking] this turn", () => {
    const state = makeState({ p1: { legend: "bh" }, cards: [as(legends.bountyHunter, "bh"), unit("ally")], permanents: [{ cardId: "ally" }] });
    expect(keywordsOf(activate(state, "bh", 0, ["ally"]).state, "ally")).toContain("ganking");
  });
});

describe("Eye of Twilight", () => {
  it("exhaust: gives a friendly unit [Tank] this turn", () => {
    const state = makeState({ p1: { legend: "eot" }, cards: [as(legends.eyeOfTwilight, "eot"), unit("ally")], permanents: [{ cardId: "ally" }] });
    expect(keywordsOf(activate(state, "eot", 0, ["ally"]).state, "ally")).toContain("tank");
  });
});

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

describe("Defender of Tomorrow", () => {
  const board = (empowered: boolean) =>
    makeState({
      p1: { legend: "dot", runePool: pool({ energy: 1 }), ...(empowered ? { legendEmpowered: true } : {}) },
      cards: [as(legends.defenderOfTomorrow, "dot"), unit("g1", { type: "gear" }), unit("g2", { type: "gear" })],
      permanents: [{ cardId: "g1", exhausted: true }, { cardId: "g2", exhausted: true }],
    });
  it("[1], exhaust: readies a gear", () => {
    const done = activate(board(false), "dot", 1, ["g1"]).state;
    expect(done.permanents.g1?.exhausted).toBe(false);
  });
  it("[Empowered]: [1], exhaust readies 2 gear; refused when not empowered", () => {
    expect(applyAction(board(false), { type: "activateAbility", playerId: "p1", sourceId: "dot", abilityIndex: 2, targets: ["g1", "g2"] }).ok).toBe(false);
    const done = activate(board(true), "dot", 2, ["g1", "g2"]).state;
    expect(done.permanents.g1?.exhausted).toBe(false);
    expect(done.permanents.g2?.exhausted).toBe(false);
  });
});

/** A spell that empowers a friendly unit: "something else" for the Legend. */
const empowering: CardInstance = unit("emp", {
  type: "spell",
  abilities: [{ ...activated([], { op: "empower", targetIndex: 0 }), targeting: { filters: [{ type: "unit", controller: "friendly" }] } }],
});

describe("Matriarch of War", () => {
  function board(): GameState {
    return makeState({
      p1: { legend: "mow", hand: ["emp"], runePool: pool({ universalPower: 1 }) },
      cards: [as(legends.matriarchOfWar, "mow"), empowering, unit("ally"), unit("tired")],
      permanents: [{ cardId: "ally" }, { cardId: "tired", exhausted: true }],
    });
  }
  it("empowers itself when you empower something else, then disempowers to ready a unit", () => {
    const empowered = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "emp", targets: ["ally"] })).state;
    expect(seatOf(empowered, "p1").legendEmpowered).toBe(true);
    const done = activate(empowered, "mow", 1, ["tired"]).state;
    expect(done.permanents.tired?.exhausted).toBe(false);
    expect(seatOf(done, "p1").legendEmpowered).not.toBe(true);
  });
});

describe("Soul's Reflection", () => {
  it("empowers itself when you empower something else, then disempowers for -2 Might at a battlefield", () => {
    const state = makeState({
      p1: { legend: "sr", hand: ["emp"] },
      cards: [as(legends.soulsReflection, "sr"), empowering, unit("ally"), unit("foe", { might: 4 })],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const empowered = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "emp", targets: ["ally"] })).state;
    expect(seatOf(empowered, "p1").legendEmpowered).toBe(true);
    expect(mightOf(activate(empowered, "sr", 1, ["foe"]).state, "foe")).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// XP.
// ---------------------------------------------------------------------------

describe("Keeper of the Hammer", () => {
  it("gains 1 XP when you hold", () => {
    const base = makeState({
      p1: { legend: "koth", mainDeck: ["d1", "d2"] },
      cards: [as(legends.keeperOfTheHammer, "koth"), unit("ally"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    expect(seatOf(settle(take(state, { type: "endTurn", playerId: "p2" })).state, "p1").xp).toBe(1);
  });
  it("spend 3 XP, exhaust: draw 1", () => {
    const state = makeState({ p1: { legend: "koth", xp: 3, mainDeck: ["d1"] }, cards: [as(legends.keeperOfTheHammer, "koth"), unit("d1")] });
    const done = activate(state, "koth", 1).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p1").xp).toBe(0);
  });
});

describe("Voidreaver", () => {
  it("gains 1 XP when you win a combat", () => {
    const done = settle(take(combat(legends.voidreaver, "vr"), { type: "standardMove", playerId: "p1", cardId: "champ", destination: NORTH }));
    expect(seatOf(done.state, "p1").xp).toBe(1);
  });
  it("spend 1 XP, exhaust: buff a unit", () => {
    const state = makeState({ p1: { legend: "vr", xp: 1 }, cards: [as(legends.voidreaver, "vr"), unit("ally")], permanents: [{ cardId: "ally" }] });
    expect(activate(state, "vr", 1, ["ally"]).state.permanents.ally?.buffed).toBe(true);
  });
  it("spend 2 XP, exhaust: move an exhausted friendly unit from a battlefield to base", () => {
    const state = makeState({
      p1: { legend: "vr", xp: 2 },
      cards: [as(legends.voidreaver, "vr"), unit("tired"), unit("fresh")],
      permanents: [{ cardId: "tired", location: NORTH, exhausted: true }, { cardId: "fresh", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "vr", abilityIndex: 2, targets: ["fresh"] }).ok).toBe(false);
    expect(activate(state, "vr", 2, ["tired"]).state.permanents.tired?.location).toEqual(BASE);
  });
});

// ---------------------------------------------------------------------------
// Legends that watch the game for a new kind of moment.
// ---------------------------------------------------------------------------

/** A spell that targets a unit, by side, and does nothing else. */
const aimed = (id: string, side: "friendly" | "enemy", effect = draw(0)): CardInstance =>
  unit(id, {
    type: "spell",
    abilities: [{ ...activated([], effect), targeting: { filters: [{ type: "unit", controller: side }] } }],
  });

/** Yes to every optional question, then the named card for any choice. */
const yesThen = (id?: CardId) => (options: Action[]) =>
  yes(options) ?? (id === undefined ? undefined : options.find((a) => a.type === "decide" && a.targets?.includes(id)));

describe("Battle Mistress", () => {
  it("recycling a rune: may exhaust to play a Gold exhausted", () => {
    const base = makeState({
      p1: { legend: "bm", runes: ["r1"] },
      cards: [as(legends.battleMistress, "bm"), runeCard("r1", "body")],
    });
    const state: GameState = { ...base, runes: { r1: { cardId: "r1", domain: "body", exhausted: false } } };
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "r1", abilityIndex: 1 }), yes).state;
    const gold = Object.values(done.permanents).find((p) => done.cards[p.cardId]?.name === "Gold");
    expect(gold?.exhausted).toBe(true);
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
  });
  it("readies when an enemy unit dies", () => {
    const state = combat(legends.battleMistress, "bm", { legendExhausted: true });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "champ", destination: NORTH }));
    expect(done.state.permanents.weak).toBeUndefined();
    expect(seatOf(done.state, "p1").legendExhausted).toBe(false);
  });
});

describe("Blade Dancer", () => {
  it("choosing a friendly unit: may exhaust and pay [A] to ready it", () => {
    const state = makeState({
      p1: { legend: "bd", hand: ["pick"], runePool: pool({ universalPower: 1 }) },
      cards: [as(legends.bladeDancer, "bd"), aimed("pick", "friendly"), unit("ally")],
      permanents: [{ cardId: "ally", exhausted: true }],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pick", targets: ["ally"] }), yes).state;
    expect(done.permanents.ally?.exhausted).toBe(false);
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
  });
  /** R357.1.a — with nothing in the pool, the [A] is paid by recycling a rune as the trigger finalizes. */
  it("pays [A] from a rune when the pool is empty", () => {
    const state = makeState({
      p1: { legend: "bd", hand: ["pick"], runes: ["r1"] },
      cards: [as(legends.bladeDancer, "bd"), aimed("pick", "friendly"), unit("ally"), runeCard("r1", "calm")],
      permanents: [{ cardId: "ally", exhausted: true }],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pick", targets: ["ally"] }), yes).state;
    expect(done.permanents.ally?.exhausted).toBe(false);
    expect(seatOf(done, "p1").runes).toEqual([]);
  });
  it("conquering: may pay [1] to ready it", () => {
    const state = makeState({
      p1: { legend: "bd", legendExhausted: true, runePool: pool({ energy: 1 }) },
      cards: [as(legends.bladeDancer, "bd"), unit("ally")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), yes).state;
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(done, "p1").legendExhausted).toBe(false);
  });
});

describe("Grand Duelist", () => {
  function buffing(might: number): GameState {
    return makeState({
      p1: { legend: "gd", hand: ["pump"], runeDeck: ["r1"] },
      cards: [as(legends.grandDuelist, "gd"), aimed("pump", "friendly", buff(0)), unit("ally", { might }), runeCard("r1", "body")],
      permanents: [{ cardId: "ally" }],
    });
  }
  it("a unit becoming [Mighty]: may exhaust to channel 1 rune exhausted", () => {
    const done = settle(take(buffing(4), { type: "playSpell", playerId: "p1", cardId: "pump", targets: ["ally"] }), yes).state;
    expect(mightOf(done, "ally")).toBe(5);
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
  });
  it("not when it stays under 5 (R709)", () => {
    const done = settle(take(buffing(3), { type: "playSpell", playerId: "p1", cardId: "pump", targets: ["ally"] }), yes).state;
    expect(seatOf(done, "p1").runes).toEqual([]);
  });
});

describe("Curator of the Sands", () => {
  function board(extra: CardInstance[], hand: string[], permanents: { cardId: string }[] = []): GameState {
    const base = makeState({
      p1: { legend: "cos", hand, runes: ["r1", "r2"], runePool: pool({ energy: 9 }) },
      cards: [as(legends.curatorOfTheSands, "cos"), runeCard("r1", "calm"), runeCard("r2", "calm"), ...extra],
      permanents,
    });
    return {
      ...base,
      runes: { r1: { cardId: "r1", domain: "calm", exhausted: true }, r2: { cardId: "r2", domain: "calm", exhausted: true } },
    };
  }
  it("playing a [7]-cost unit: may exhaust to ready 2 runes", () => {
    const done = settle(take(board([unit("big", { cost: cost({ energy: 7 }) })], ["big"]), { type: "playUnitFromHand", playerId: "p1", cardId: "big" }), yes).state;
    expect(done.runes.r1?.exhausted).toBe(false);
    expect(done.runes.r2?.exhausted).toBe(false);
  });
  it("using a [7]-cost activated ability does too", () => {
    const engine = unit("engine", { abilities: [activated([{ kind: "pay", cost: cost({ energy: 7 }) }], draw(0))] });
    const state = board([engine], [], [{ cardId: "engine" }]);
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "engine", abilityIndex: 0 }), yes).state;
    expect(done.runes.r1?.exhausted).toBe(false);
  });
  it("not a [6]-cost unit", () => {
    const done = settle(take(board([unit("mid", { cost: cost({ energy: 6 }) })], ["mid"]), { type: "playUnitFromHand", playerId: "p1", cardId: "mid" }), yes).state;
    expect(done.runes.r1?.exhausted).toBe(true);
  });
  // "When you play a unit, gear, or activated ability": one play is one
  // trigger. The unit's own play cost was also read as an ability's cost
  // (the unit is on the board by the time the payment is looked at), so
  // playing Nasus asked the question twice.
  const curatorTriggers = (state: GameState) => state.chain.filter((item) => item.kind === "trigger" && item.sourceId === "cos").length;
  it("playing a [7]-cost unit is one trigger, asked once", () => {
    const played = take(board([unit("big", { cost: cost({ energy: 7 }) })], ["big"]), { type: "playUnitFromHand", playerId: "p1", cardId: "big" });
    expect(curatorTriggers(played.state)).toBe(1);
    expect(played.state.pending?.prompt.kind).toBe("confirmOptional");
    const declined = take(played.state, { type: "decide", playerId: "p1", perform: false });
    expect(curatorTriggers(declined.state)).toBe(0);
    expect(declined.state.pending).toBeNull();
    expect(declined.state.runes.r1?.exhausted).toBe(true);
  });
  it("using a [7]-cost activated ability is one trigger too", () => {
    const engine = unit("engine", { abilities: [activated([{ kind: "pay", cost: cost({ energy: 7 }) }], draw(0))] });
    const used = take(board([engine], [], [{ cardId: "engine" }]), { type: "activateAbility", playerId: "p1", sourceId: "engine", abilityIndex: 0 });
    // R377.2.a — "play" is fulfilled as it resolves, not as it is paid for.
    expect(curatorTriggers(used.state)).toBe(0);
    expect(curatorTriggers(resolveTop(used).state)).toBe(1);
  });
  it("a [7]-cost gear is one trigger", () => {
    const relic = unit("relic", { type: "gear", cost: cost({ energy: 7 }) });
    const played = take(board([relic], ["relic"]), { type: "playUnitFromHand", playerId: "p1", cardId: "relic" });
    expect(curatorTriggers(played.state)).toBe(1);
  });
  // R206.1 — "Effects that need to determine an ability's cost for any purpose
  // use its base cost, ignoring any alterations to that base cost", whose own
  // example is this card. Frostcoat Mother's "costs [1] less for each rune you
  // control" takes this [7] ability to [5] with two runes; it is still a [7].
  it("an ability's base cost counts, not what a discount left to pay (R206.1)", () => {
    const engine = unit("engine", { abilities: [activated([{ kind: "pay", cost: cost({ energy: 7 }), lessPerRune: true }], draw(0))] });
    const used = take(board([engine], [], [{ cardId: "engine" }]), { type: "activateAbility", playerId: "p1", sourceId: "engine", abilityIndex: 0 });
    expect(used.events).toContainEqual(expect.objectContaining({ type: "costPaid", cardId: "engine", cost: expect.objectContaining({ energy: 5 }) }));
    const resolved = resolveTop(used);
    expect(resolved.events).toContainEqual({ type: "abilityResolved", playerId: "p1", cardId: "engine", energyCost: 7 });
    expect(curatorTriggers(resolved.state)).toBe(1);
  });
  it("and a [6] ability is not a [7] however it is paid", () => {
    const engine = unit("engine", { abilities: [activated([{ kind: "pay", cost: cost({ energy: 6 }) }], draw(0))] });
    const used = take(board([engine], [], [{ cardId: "engine" }]), { type: "activateAbility", playerId: "p1", sourceId: "engine", abilityIndex: 0 });
    expect(curatorTriggers(resolveTop(used).state)).toBe(0);
  });
});

describe("Master of Shadows", () => {
  it("empowers when you banish a card you own, then disempowers to discard 1 and draw 1", () => {
    const state = makeState({
      p1: { legend: "mos", hand: ["exile", "h1"], mainDeck: ["d1"] },
      cards: [as(legends.masterOfShadows, "mos"), aimed("exile", "friendly", banish(0)), unit("ally"), unit("h1"), unit("d1")],
      permanents: [{ cardId: "ally" }],
    });
    const empowered = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "exile", targets: ["ally"] })).state;
    expect(seatOf(empowered, "p1").banished).toContain("ally");
    expect(seatOf(empowered, "p1").legendEmpowered).toBe(true);
    const done = activate(empowered, "mos", 1).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p1").trash).toContain("h1");
  });
});

describe("Prodigal Explorer", () => {
  function board(): GameState {
    return makeState({
      p1: { legend: "pe", hand: ["a1", "a2"], mainDeck: ["d1"] },
      cards: [as(legends.prodigalExplorer, "pe"), aimed("a1", "enemy"), aimed("a2", "enemy"), unit("foe"), unit("d1")],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
  }
  it("can't be used before you've chosen enemies twice this turn", () => {
    const once = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "a1", targets: ["foe"] })).state;
    expect(applyAction(once, { type: "activateAbility", playerId: "p1", sourceId: "pe", abilityIndex: 0 }).ok).toBe(false);
  });
  it("draws 1 after the second", () => {
    const once = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "a1", targets: ["foe"] })).state;
    const twice = settle(take(once, { type: "playSpell", playerId: "p1", cardId: "a2", targets: ["foe"] })).state;
    expect(seatOf(activate(twice, "pe", 0).state, "p1").hand).toEqual(["d1"]);
  });
});

describe("Virtuoso", () => {
  function board(already: string[]): GameState {
    const state = makeState({
      p1: { legend: "jhin", hand: ["big", "small"], banished: already, mainDeck: ["d1", "d2"], runeDeck: ["r1", "r2", "r3", "r4"], runePool: pool({ energy: 9 }) },
      cards: [
        as(legends.virtuoso, "jhin"),
        unit("big", { type: "spell", cost: cost({ energy: 4 }), abilities: [activated([], draw(1))] }),
        spellCard("small", { energy: 3 }),
        ...already.map((id) => spellCard(id, { energy: 4 })),
        unit("d1"),
        unit("d2"),
        ...["r1", "r2", "r3", "r4"].map((id) => runeCard(id, "fury")),
      ],
    });
    return { ...state, banishedWith: { jhin: already } };
  }
  it("playing a [4]+ spell: it resolves, then is banished with him instead of trashed", () => {
    const done = settle(take(board([]), { type: "playSpell", playerId: "p1", cardId: "big" }), yes).state;
    expect(seatOf(done, "p1").hand).toEqual(["small", "d1"]);
    expect(seatOf(done, "p1").trash).toEqual([]);
    expect(seatOf(done, "p1").banished).toEqual(["big"]);
    expect(done.banishedWith?.jhin).toEqual(["big"]);
  });
  it("the fourth: all four go to the trash, channel 4 runes and draw 1", () => {
    const done = settle(take(board(["s1", "s2", "s3"]), { type: "playSpell", playerId: "p1", cardId: "big" }), yes).state;
    expect(seatOf(done, "p1").banished).toEqual([]);
    expect(seatOf(done, "p1").trash).toEqual(expect.arrayContaining(["s1", "s2", "s3", "big"]));
    expect(seatOf(done, "p1").runes).toHaveLength(4);
    expect(seatOf(done, "p1").hand).toEqual(["small", "d1", "d2"]);
  });
  it("not for a [3] spell", () => {
    const done = settle(take(board([]), { type: "playSpell", playerId: "p1", cardId: "small" }), yes).state;
    expect(seatOf(done, "p1").banished).toEqual([]);
  });

  // "If you spent [4] or more" is what was paid for that spell (R356's total,
  // paid in R357.1), not what is printed on it.
  describe("reads the Energy actually spent on the spell", () => {
    const asked = (events: GameEvent[]) => events.filter((e) => e.type === "abilityTriggered" && e.cardId === "jhin");
    function withSpell(spell: CardInstance, extra: (state: GameState) => GameState = (s) => s): GameState {
      const state = makeState({
        p1: { legend: "jhin", hand: [spell.id], mainDeck: ["d1", "d2"], runePool: pool({ energy: 9 }) },
        cards: [as(legends.virtuoso, "jhin"), spell, unit("d1"), unit("d2"), unit("big-unit", { might: 3 })],
        battlefields: [["bf-north", "p1"]],
      });
      return extra(state);
    }

    it("a [2] spell paid to [4] with its [Repeat] counts (R820.1.c.1: an additional cost, R356.2)", () => {
      const cheap: CardInstance = { ...spellCard("cheap", { energy: 2 }), abilities: [repeat({ energy: 2 }), activated([], draw(0))] };
      const done = settle(take(withSpell(cheap), { type: "playSpell", playerId: "p1", cardId: "cheap", payRepeats: [0] }), yes);
      expect(energyIn(done.state)).toBe(5);
      expect(seatOf(done.state, "p1").banished).toEqual(["cheap"]);
      expect(done.state.banishedWith?.jhin).toEqual(["cheap"]);
    });

    it("the same spell without its [Repeat] spent [2] and does not", () => {
      const cheap: CardInstance = { ...spellCard("cheap", { energy: 2 }), abilities: [repeat({ energy: 2 }), activated([], draw(0))] };
      const done = settle(take(withSpell(cheap), { type: "playSpell", playerId: "p1", cardId: "cheap" }), yes);
      expect(asked(done.events)).toEqual([]);
      expect(seatOf(done.state, "p1").banished).toEqual([]);
      expect(seatOf(done.state, "p1").trash).toEqual(["cheap"]);
    });

    it("a printed [4] spell played from Hidden for nothing spent [0] and does not (R811.1.b, R356.1.b)", () => {
      const sneaky: CardInstance = { ...spellCard("sneaky", { energy: 4 }), keywords: ["hidden"] };
      const state = withSpell(sneaky, (s) => ({
        ...s,
        turn: { ...s.turn, number: 3 },
        players: { ...s.players, p1: { ...seatOf(s, "p1"), hand: [] } },
        facedown: { "bf-north": { cardId: "sneaky", controller: "p1", hiddenOnTurn: 1 } },
      }));
      const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "sneaky" }), yes);
      // Nothing was paid for it.
      expect(energyIn(done.state)).toBe(9);
      expect(asked(done.events)).toEqual([]);
      expect(seatOf(done.state, "p1").banished).toEqual([]);
      expect(seatOf(done.state, "p1").trash).toEqual(["sneaky"]);
    });

    it("a printed [5] spell made [2] cheaper spent [3] and does not (R356.4)", () => {
      const pricey: CardInstance = {
        ...spellCard("pricey", { energy: 5 }),
        abilities: [{ kind: "costModifier", reduce: { energy: 2 } }, activated([], draw(0))],
      };
      const done = settle(take(withSpell(pricey), { type: "playSpell", playerId: "p1", cardId: "pricey" }), yes);
      expect(energyIn(done.state)).toBe(6);
      expect(asked(done.events)).toEqual([]);
      expect(seatOf(done.state, "p1").banished).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// Conquer and hold.
// ---------------------------------------------------------------------------

/** p1 holds bf-north at the start of their turn. */
function holding(legendCard: CardInstance, legendId: string, extra: Partial<GameState["players"]["p1"]> = {}): GameState {
  const base = makeState({
    p1: { legend: legendId, mainDeck: ["d1", "d2"], ...extra },
    cards: [as(legendCard, legendId), unit("ally"), unit("d1"), unit("d2")],
    permanents: [{ cardId: "ally", location: NORTH }],
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

describe("Chem-Baroness", () => {
  it("holding: may exhaust to play a Gold exhausted", () => {
    const done = settle(take(holding(legends.chemBaroness, "cb"), { type: "endTurn", playerId: "p2" }), yes).state;
    expect(Object.values(done.permanents).some((p) => done.cards[p.cardId]?.name === "Gold")).toBe(true);
  });
  it("within 3 points of victory, a Gold adds [1] as well", () => {
    const at = (points: number) => {
      const state = makeState({
        p1: { legend: "cb", points },
        cards: [as(legends.chemBaroness, "cb"), { ...tokenCard("gold", "gold"), isToken: true }],
        permanents: [{ cardId: "gold" }],
      });
      return activate(state, "gold", 0).state;
    };
    expect(energyIn(at(4))).toBe(0);
    expect(energyIn(at(5))).toBe(1);
  });
});

describe("Green Father", () => {
  it("conquering: may exhaust to replace that battlefield with a Brush (Poro +1 there)", () => {
    const state = makeState({
      p1: { legend: "gf" },
      cards: [as(legends.greenFather, "gf"), unit("poro", { tags: ["Poro"], might: 2 }), { ...unit("bf-north"), type: "battlefield", name: "Old Field" }],
      permanents: [{ cardId: "poro" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "poro", destination: NORTH }), yes).state;
    expect(done.cards["bf-north"]?.name).toBe("Brush");
    expect(done.battlefields["bf-north"]?.replaced?.name).toBe("Old Field");
    expect(mightOf(done, "poro")).toBe(3);
  });
  it("the Brush: scoring there may put the old battlefield back", () => {
    const base = holding(legends.greenFather, "gf");
    const state: GameState = {
      ...base,
      players: { ...base.players, p1: { ...base.players.p1!, legend: null } },
      cards: { ...base.cards, "bf-north": brushCard("bf-north") },
      battlefields: { ...base.battlefields, "bf-north": { ...base.battlefields["bf-north"]!, replaced: { ...unit("bf-north"), type: "battlefield", name: "Old Field" } } },
    };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), yes).state;
    expect(done.cards["bf-north"]?.name).toBe("Old Field");
  });
});

describe("Piltover Enforcer", () => {
  function conquer(might: number): GameState {
    const state = makeState({
      p1: { legend: "vi" },
      cards: [as(legends.piltoverEnforcer, "vi"), unit("champ", { might }), unit("weak", { might: 1 })],
      permanents: [{ cardId: "champ" }, { cardId: "weak", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "champ", destination: NORTH }), yesThen("champ")).state;
  }
  it("conquering with 3+ excess damage: may exhaust to ready a unit", () => {
    const done = conquer(5);
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(done.permanents.champ?.exhausted).toBe(false);
  });
  it("not with 2 excess", () => {
    const done = conquer(3);
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(done.permanents.champ?.exhausted).toBe(true);
  });
});

describe("Void Burrower", () => {
  function conquered(): GameState {
    const state = makeState({
      p1: { legend: "vb", hand: ["h1"], mainDeck: ["d1", "d2", "d3"] },
      cards: [as(legends.voidBurrower, "vb"), unit("ally"), unit("h1"), unit("d1", { might: 4 }), unit("d2"), unit("d3")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), yesThen("d1")).state;
  }
  it("conquering: reveals 2, banishes one to play, recycles the rest", () => {
    const done = conquered();
    expect(seatOf(done, "p1").banished).toEqual(["d1"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d3", "d2"]);
    const played = settle(take(done, { type: "playUnitFromHand", playerId: "p1", cardId: "d1" })).state;
    expect(played.permanents.d1).toBeDefined();
    expect(seatOf(played, "p1").banished).toEqual([]);
  });
  it("the permission lapses once you do something else", () => {
    const other = settle(take(conquered(), { type: "playUnitFromHand", playerId: "p1", cardId: "h1" })).state;
    expect(applyAction(other, { type: "playUnitFromHand", playerId: "p1", cardId: "d1" }).ok).toBe(false);
  });
});

describe("The Boss", () => {
  function killing(buffed: boolean): GameState {
    const state = makeState({
      p1: { legend: "boss", hand: ["slay"], runePool: pool({ universalPower: 1 }) },
      cards: [as(legends.theBoss, "boss"), aimed("slay", "friendly", kill(0)), unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const ready: GameState = buffed ? { ...state, permanents: { ...state.permanents, ally: { ...state.permanents.ally!, buffed: true, damage: 1 } } } : state;
    return settle(take(ready, { type: "playSpell", playerId: "p1", cardId: "slay", targets: ["ally"] })).state;
  }
  it("a buffed unit that would die: pays [A], exhausts, spends the buff, and heals, exhausts and recalls it", () => {
    const done = killing(true);
    expect(done.permanents.ally?.damage).toBe(0);
    expect(done.permanents.ally?.location).toEqual(BASE);
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(done.permanents.ally?.buffed).toBeUndefined();
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
  });
  it("an unbuffed one dies", () => {
    expect(killing(false).permanents.ally).toBeUndefined();
  });
  it("readies on a conquer", () => {
    const state = makeState({
      p1: { legend: "boss", legendExhausted: true },
      cards: [as(legends.theBoss, "boss"), unit("ally")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH })).state;
    expect(seatOf(done, "p1").legendExhausted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Equipment and Sand Soldiers.
// ---------------------------------------------------------------------------

const equipment = (id: string): CardInstance => unit(id, { type: "gear", tags: ["Equipment"], attachment: {} });

describe("Purifier", () => {
  it("each attached Equipment gives its unit [Assault]", () => {
    const state = makeState({
      p1: { legend: "luc" },
      cards: [as(legends.purifier, "luc"), unit("one", { might: 2 }), unit("two", { might: 2 }), equipment("e1"), equipment("e2"), equipment("e3")],
      permanents: [
        { cardId: "one", designation: "attacker", location: NORTH },
        { cardId: "two", designation: "attacker", location: NORTH },
        { cardId: "e1", attachedTo: "one", location: NORTH },
        { cardId: "e2", attachedTo: "two", location: NORTH },
        { cardId: "e3", attachedTo: "two", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    expect(mightOf(state, "one")).toBe(3);
    expect(mightOf(state, "two")).toBe(4);
  });
});

describe("Grandmaster at Arms", () => {
  const board = () =>
    makeState({
      p1: { legend: "jax", runePool: pool({ energy: 1 }) },
      cards: [as(legends.grandmasterAtArms, "jax"), unit("a"), unit("b"), equipment("loose"), equipment("worn")],
      permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "loose" }, { cardId: "worn", attachedTo: "a" }],
    });
  it("[1], exhaust: attaches a detached Equipment", () => {
    expect(activate(board(), "jax", 0, ["loose", "b"]).state.permanents.loose?.attachedTo).toBe("b");
  });
  it("exhaust: moves an attached Equipment to another unit", () => {
    expect(activate(board(), "jax", 1, ["worn", "b"]).state.permanents.worn?.attachedTo).toBe("b");
  });
});

describe("Emperor of the Sands", () => {
  const board = () =>
    makeState({
      p1: { legend: "azir", hand: ["blade"], runePool: pool({ energy: 1 }) },
      cards: [as(legends.emperorOfTheSands, "azir"), equipment("blade")],
    });
  it("can't make a Sand Soldier before you've played an Equipment this turn", () => {
    expect(applyAction(board(), { type: "activateAbility", playerId: "p1", sourceId: "azir", abilityIndex: 1 }).ok).toBe(false);
  });
  it("[1], exhaust: a 2-Might Sand Soldier in base, which has [Weaponmaster]", () => {
    const equipped = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "blade" })).state;
    const done = activate(equipped, "azir", 1).state;
    const soldier = Object.values(done.permanents).find((p) => done.cards[p.cardId]?.name === "Sand Soldier");
    expect(soldier?.location).toEqual(BASE);
    expect(mightOf(done, soldier!.cardId)).toBe(2);
    expect(keywordsOf(done, soldier!.cardId)).toContain("weaponmaster");
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every legend ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["legends"] ?? [])].sort());
  });
});

void no;
