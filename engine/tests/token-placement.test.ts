import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated } from "../src/builders.js";
import { legalActions } from "../src/legal.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { TOKEN_DEFINITIONS } from "../src/tokens.js";
import type { TokenKind } from "../src/tokens.js";
import { arise, desertsCall } from "../src/decks/calm-sfd.js";
import { flurryOfFeathers } from "../src/decks/calm-unl.js";
import { walkingRoost } from "../src/decks/chaos-unl.js";
import { spriteCall } from "../src/decks/leblanc.js";
import { ALL_CARDS } from "./all-cards.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * R185.2.a: a token is played "following all the applicable steps for playing
 * a card plus any restrictions or modifications from the effect that created
 * the token", and R355.2.a makes a unit's valid locations "the controller's
 * Base or a Battlefield the controller controls". So a unit token whose effect
 * names no location (R184.2) goes where its controller chooses; a gear token
 * goes to base (R149.2).
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { calm: 9, mind: 9, chaos: 9, order: 9 }, universalPower: 9 });

function take(state: GameState, action: Action): GameState {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return result.state;
}

/** Plays out answers and priority; `prefer` picks an answer where wanted. */
function settle(from: GameState, prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined): GameState {
  let state = from;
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
    state = take(state, next);
  }
  return state;
}

const spellDoing = (id: string, effect: Effect): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [activated([], effect)],
});
const named = (state: GameState, name: string) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });

/** Answers each location question from `places`, in order, and notes what was offered. */
function placing(places: string[], offered: string[][] = []) {
  let asked = 0;
  return (options: Action[], state: GameState): Action | undefined => {
    if (state.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
    offered.push([...state.pending.prompt.legal]);
    const want = places[asked];
    asked += 1;
    return options.find((a) => a.type === "decide" && a.targets?.[0] === want);
  };
}

/** p1 controls bf-north and bf-south (a unit stands on each); p2 has nothing. */
function board(cards: CardInstance[], hand: string[], extra: { cardId: string; location?: Location }[] = []): GameState {
  return makeState({
    p1: { hand, runePool: RICH },
    cards: [...cards, unit("g1"), unit("g2")],
    permanents: [{ cardId: "g1", location: NORTH }, { cardId: "g2", location: SOUTH }, ...extra],
    battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
  });
}

describe("createToken with no location named", () => {
  it("R355.2.a: each unit token is offered the base and every battlefield its controller controls", () => {
    const offered: string[][] = [];
    const state = board([spellDoing("s", { op: "createToken", token: "recruit", count: 3 })], ["s"]);
    const done = settle(play(state, "s"), placing(["bf-north", "p1", "bf-south"], offered));
    expect(offered).toEqual([["p1", "bf-north", "bf-south"], ["p1", "bf-north", "bf-south"], ["p1", "bf-north", "bf-south"]]);
    expect(named(done, "Recruit").map((p) => p.location)).toEqual([NORTH, BASE, SOUTH]);
  });
  it("never a battlefield someone else controls", () => {
    const state = makeState({
      p1: { hand: ["s"], runePool: RICH },
      cards: [spellDoing("s", { op: "createToken", token: "recruit", count: 1 }), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    const after = play(state, "s");
    const done = settle(after);
    expect(named(done, "Recruit").map((p) => p.location)).toEqual([BASE]);
  });
  it("with no battlefield to choose, it goes to base without a question", () => {
    const state = makeState({ p1: { hand: ["s"], runePool: RICH }, cards: [spellDoing("s", { op: "createToken", token: "mech", count: 2 })] });
    const offered: string[][] = [];
    const done = settle(play(state, "s"), placing([], offered));
    expect(offered).toEqual([]);
    expect(named(done, "Mech").map((p) => p.location)).toEqual([BASE, BASE]);
  });
  it("R184.2: `to: \"base\"` is the effect's restriction, so nothing is asked", () => {
    const offered: string[][] = [];
    const state = board([spellDoing("s", { op: "createToken", token: "mech", count: 2, to: "base" })], ["s"]);
    const done = settle(play(state, "s"), placing(["bf-north", "bf-north"], offered));
    expect(offered).toEqual([]);
    expect(named(done, "Mech").map((p) => p.location)).toEqual([BASE, BASE]);
  });
  it("R149.2: a gear token is played to base, with no choice", () => {
    const offered: string[][] = [];
    const state = board([spellDoing("s", { op: "createToken", token: "gold", count: 2 })], ["s"]);
    const done = settle(play(state, "s"), placing(["bf-north", "bf-north"], offered));
    expect(offered).toEqual([]);
    expect(named(done, "Gold").map((p) => p.location)).toEqual([BASE, BASE]);
  });
  it("carries the creating effect's other terms (ready, granted keywords) to wherever it is placed", () => {
    const state = board([spellDoing("s", { op: "createToken", token: "recruit", count: 2, ready: true, grants: ["temporary"] })], ["s"]);
    const done = settle(play(state, "s"), placing(["bf-south", "bf-north"]));
    const recruits = named(done, "Recruit");
    expect(recruits.map((p) => p.location)).toEqual([SOUTH, NORTH]);
    expect(recruits.every((p) => p.exhausted === false)).toBe(true);
    expect(done.modifiers.filter((m) => m.modification.op === "grantKeyword" && recruits.some((p) => p.cardId === m.targetId))).toHaveLength(2);
  });
});

describe("cards whose text names no location", () => {
  it("Desert's Call: the Sand Soldier may go to a battlefield you control", () => {
    const state = board([{ ...desertsCall, id: "dc" }], ["dc"]);
    expect(named(settle(play(state, "dc"), placing(["bf-north"])), "Sand Soldier").map((p) => p.location)).toEqual([NORTH]);
    expect(named(settle(play(state, "dc"), placing(["p1"])), "Sand Soldier").map((p) => p.location)).toEqual([BASE]);
  });
  it("Flurry of Feathers: four Birds, each placed on its own", () => {
    const state = board([{ ...flurryOfFeathers, id: "ff" }], ["ff"]);
    const started = take(state, { type: "playSpell", playerId: "p1", cardId: "ff", modes: [1] });
    const done = settle(started, placing(["bf-north", "bf-north", "p1", "bf-south"]));
    expect(named(done, "Bird").map((p) => p.location)).toEqual([NORTH, NORTH, BASE, SOUTH]);
  });
  it("Walking Roost: the opponent plays the Bird, so the opponent chooses among their own locations", () => {
    const state = makeState({
      p1: { hand: ["wr"], runePool: RICH },
      cards: [{ ...walkingRoost, id: "wr" }, unit("mine"), unit("theirs")],
      permanents: [{ cardId: "mine", location: NORTH }, { cardId: "theirs", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    const offered: string[][] = [];
    let asker: string | undefined;
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "wr" }), (options, s) => {
      if (s.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      asker = s.pending.player;
      offered.push([...s.pending.prompt.legal]);
      return options.find((a) => a.type === "decide" && a.targets?.[0] === "bf-south");
    });
    expect(asker).toBe("p2");
    expect(offered).toEqual([["p2", "bf-south"]]);
    expect(named(done, "Bird").map((p) => p.location)).toEqual([SOUTH]);
  });
  it("Arise!: the Sand Soldiers go where chosen, and which two ready is chosen when they are apart", () => {
    const equipment = (id: string) => unit(id, { type: "gear", tags: ["Equipment"] });
    const state = board([{ ...arise, id: "arise" }, equipment("e1"), equipment("e2"), equipment("e3")], ["arise"], [
      { cardId: "e1" },
      { cardId: "e2" },
      { cardId: "e3" },
    ]);
    let asked = 0;
    const places = ["p1", "bf-north", "bf-south"];
    const done = settle(play(state, "arise"), (options, s) => {
      if (s.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      asked += 1;
      if (asked <= 3) return options.find((a) => a.type === "decide" && a.targets?.[0] === places[asked - 1]);
      // Then "ready two of them": pick the two at battlefields, last first.
      const soldiers = Object.values(s.permanents).filter((p) => s.cards[p.cardId]?.name === "Sand Soldier" && p.exhausted && p.location.kind === "battlefield");
      const want = soldiers[soldiers.length - 1]?.cardId;
      return options.find((a) => a.type === "decide" && a.targets?.[0] === want);
    });
    const soldiers = named(done, "Sand Soldier");
    expect(soldiers.map((p) => p.location)).toEqual([BASE, NORTH, SOUTH]);
    expect(soldiers.map((p) => p.exhausted)).toEqual([true, false, false]);
  });
  it("R811.1.d.3: Sprite Call played from Hidden plays its Sprite at that battlefield, with no choice", () => {
    const base = board([{ ...spriteCall, id: "sc" }], []);
    const state: GameState = {
      ...base,
      turn: { ...base.turn, number: 2 },
      facedown: { "bf-south": { cardId: "sc", controller: "p1", hiddenOnTurn: 1 } },
    };
    const legal = legalActions(state, "p1").find((a) => a.type === "playSpell" && a.cardId === "sc");
    expect(legal).toBeDefined();
    const offered: string[][] = [];
    const done = settle(take(state, legal!), placing(["bf-north"], offered));
    expect(offered).toEqual([]);
    expect(named(done, "Sprite").map((p) => p.location)).toEqual([SOUTH]);
  });
});

describe("the whole pool against the card data", () => {
  interface Printed {
    name: string;
    text?: { richText?: { body?: string } };
  }
  const printed = JSON.parse(readFileSync(new URL("../reference/riftbound-cards-full.json", import.meta.url), "utf8")) as Printed[];
  const plain = (card: Printed) =>
    (card.text?.richText?.body ?? "")
      .replace(/<[^>]+>/g, " ")
      // Reminder text is not rules text: "(They can be played to your base or to battlefields you control.)"
      .replace(/\([^)]*\)/g, " ")
      .replace(/\s+/g, " ");
  type Place = "base" | "named" | "chosen";
  /** What each "unit token(s) ..." clause of the printed text says about where it goes. */
  const printedPlaces = (name: string): Place[] => {
    const places = new Set<Place>();
    for (const card of printed.filter((p) => p.name === name)) {
      for (const match of plain(card).matchAll(/unit tokens?([^.]*)/gi)) {
        const rest = match[1] ?? "";
        // Black Rose Sanctum: "they play a ... Recruit unit token to their base".
        places.add(/\b(your|their) base/i.test(rest) ? "base" : /\b(here|there)\b/i.test(rest) ? "named" : "chosen");
      }
    }
    return [...places].sort();
  };
  const authoredPlaces = (card: CardInstance): Place[] => {
    const places = new Set<Place>();
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if (Array.isArray(value)) return value.forEach(walk);
      const node = value as { op?: string; token?: TokenKind; to?: string; atTargetIndex?: number };
      if (node.op === "createToken" && node.token !== undefined && TOKEN_DEFINITIONS[node.token].type === "unit") {
        // Rally for War — "there": the battlefield the effect chose (`atTargetIndex`) is a named place.
        places.add(node.to === undefined && node.atTargetIndex === undefined ? "chosen" : node.to === "base" ? "base" : "named");
      }
      if (node.op === "createTokensAtChosen" || node.op === "soldiersPerEquipment") places.add("chosen");
      Object.values(value).forEach(walk);
    };
    walk(card.abilities);
    walk(card.attachment);
    return [...places].sort();
  };
  // Every deck file, the legend decks included: the pool is wider than COLLECTION.
  const pool = new Map<string, CardInstance>();
  for (const card of ALL_CARDS) {
    if (printed.some((p) => p.name === card.name)) pool.set(card.name, card);
  }

  it("covers the token makers", () => {
    const makers = [...pool.values()].filter((card) => authoredPlaces(card).length > 0);
    expect(makers.length).toBeGreaterThanOrEqual(40);
  });
  it("every card that plays unit tokens places them as its text says: base, a named place, or the player's choice", () => {
    const wrong: string[] = [];
    for (const card of pool.values()) {
      const authored = authoredPlaces(card);
      const text = printedPlaces(card.name);
      // Nothing printed about a unit token: the data has no such clause to hold it to.
      if (authored.length === 0 || text.length === 0) continue;
      if (JSON.stringify(authored) !== JSON.stringify(text)) wrong.push(`${card.name}: authored ${authored.join("/")}, printed ${text.join("/")}`);
    }
    expect(wrong).toEqual([]);
  });
});
