import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, draw } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { controllerOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as multi from "../src/decks/multi.js";
import { COLLECTION } from "../src/decks/collection.js";
import { rumbleScrapper } from "../src/decks/champions.js";
import { DECK_LISTS } from "../src/decks/index.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 30, power: { fury: 9, mind: 9, body: 9, order: 9 }, universalPower: 9 });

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
  options.find((a) => a.type === "decide" && a.targets?.length === 1 && a.targets[0] === id);
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], energy = 0): CardInstance => ({
  ...unit(id, { type: "spell", cost: { energy, power: {}, anyPower: 0 } }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });

// ---------------------------------------------------------------------------
// Might.
// ---------------------------------------------------------------------------

describe("Decisive Strike", () => {
  it("gives friendly units +2 Might this turn, and no one else", () => {
    const state = makeState({
      p1: { hand: ["ds"], runePool: RICH },
      cards: [as(multi.decisiveStrike, "ds"), unit("a", { might: 2 }), unit("b", { might: 3 }), unit("foe", { might: 3 })],
      permanents: [{ cardId: "a" }, { cardId: "b", location: NORTH }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "ds")).state;
    expect(mightOf(done, "a")).toBe(4);
    expect(mightOf(done, "b")).toBe(5);
    expect(mightOf(done, "foe")).toBe(3);
  });
});

describe("Danger Zone", () => {
  const board = () =>
    makeState({
      p1: { hand: ["dz"], runePool: RICH },
      cards: [as(multi.dangerZone, "dz"), unit("mech", { might: 3, tags: ["Mech"] }), unit("plain", { might: 3 }), unit("theirs", { might: 3, tags: ["Mech"] })],
      permanents: [{ cardId: "mech" }, { cardId: "plain" }, { cardId: "theirs", controller: "p2" }],
    });
  it("gives your Mechs +1 Might this turn", () => {
    const done = settle(play(board(), "dz")).state;
    expect(mightOf(done, "mech")).toBe(4);
    expect(mightOf(done, "plain")).toBe(3);
    expect(mightOf(done, "theirs")).toBe(3);
  });
  it("[Repeat] [1][A]: twice over", () => {
    const done = settle(play(board(), "dz", { payRepeats: [0] })).state;
    expect(mightOf(done, "mech")).toBe(5);
  });
});

describe("Siphon Power", () => {
  it("friendly units there +1, enemy units there -1 to a minimum of 1", () => {
    const state = makeState({
      p1: { hand: ["sp"], runePool: RICH },
      cards: [as(multi.siphonPower, "sp"), unit("mine", { might: 3 }), unit("big", { might: 4 }), unit("tiny", { might: 1 }), unit("away", { might: 4 })],
      permanents: [
        { cardId: "mine", location: NORTH },
        { cardId: "big", controller: "p2", location: NORTH },
        { cardId: "tiny", controller: "p2", location: NORTH },
        { cardId: "away", controller: "p2", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(play(state, "sp", { targets: ["bf-north"] })).state;
    expect(mightOf(done, "mine")).toBe(4);
    expect(mightOf(done, "big")).toBe(3);
    expect(mightOf(done, "tiny")).toBe(1);
    expect(mightOf(done, "away")).toBe(4);
  });
});

describe("Dominus", () => {
  it("doubles a unit's Might this turn and gives it \"[A][A]: Ready me.\"", () => {
    const state = makeState({
      p1: { hand: ["dom"], runePool: RICH },
      cards: [as(multi.dominus, "dom"), unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally", exhausted: true }],
    });
    const resolved = settle(play(state, "dom", { targets: ["ally"] })).state;
    expect(mightOf(resolved, "ally")).toBe(6);
    const withPool = (p: ReturnType<typeof pool>): GameState => ({ ...resolved, players: { ...resolved.players, p1: { ...seatOf(resolved, "p1"), runePool: p } } });
    const activate: Action = { type: "activateAbility", playerId: "p1", sourceId: "ally", abilityIndex: 0 };
    expect(applyAction(withPool(pool({ universalPower: 1 })), activate).ok).toBe(false);
    const readied = settle(take(withPool(pool({ universalPower: 2 })), activate)).state;
    expect(readied.permanents.ally?.exhausted).toBe(false);
  });
});

describe("Riposte", () => {
  it("counters a spell and gives the friendly unit +Might equal to its Energy cost", () => {
    const state = makeState({
      p1: { hand: ["zap", "rip"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(multi.riposte, "rip"), spellDoing("zap", draw(1), [], 3), unit("ally", { might: 2 }), unit("d1")],
      permanents: [{ cardId: "ally" }],
    });
    const cast = play(state, "zap").state;
    const done = settle(play(cast, "rip", { targets: ["ally", "zap"] })).state;
    expect(mightOf(done, "ally")).toBe(5);
    expect(seatOf(done, "p1").hand).toEqual([]);
    expect(seatOf(done, "p1").trash).toContain("zap");
  });
});

// ---------------------------------------------------------------------------
// Damage and removal.
// ---------------------------------------------------------------------------

describe("Final Spark", () => {
  it("deals 8 to a unit", () => {
    const state = makeState({
      p1: { hand: ["fs"], runePool: RICH },
      cards: [as(multi.finalSpark, "fs"), unit("foe", { might: 10 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    expect(settle(play(state, "fs", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(8);
  });
});

describe("Icathian Rain", () => {
  it("six separate 2s, each to a unit chosen as it resolves; one unit may take several", () => {
    const state = makeState({
      p1: { hand: ["ir"], runePool: RICH },
      cards: [as(multi.icathianRain, "ir"), unit("e1", { might: 20 }), unit("e2", { might: 20 })],
      permanents: [{ cardId: "e1", controller: "p2" }, { cardId: "e2", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    let asked = 0;
    const done = settle(play(state, "ir"), (options) => {
      asked += 1;
      return naming(asked <= 4 ? "e1" : "e2")(options);
    }).state;
    expect(asked).toBe(6);
    expect(done.permanents.e1?.damage).toBe(8);
    expect(done.permanents.e2?.damage).toBe(4);
  });
});

describe("Stormbringer", () => {
  it("deals its Might to every enemy unit at the battlefield, then moves it there", () => {
    const state = makeState({
      p1: { hand: ["sb"], runePool: RICH },
      cards: [as(multi.stormbringer, "sb"), unit("bear", { might: 4 }), unit("e1", { might: 3 }), unit("e2", { might: 4 }), unit("away", { might: 9 })],
      permanents: [
        { cardId: "bear" },
        { cardId: "e1", controller: "p2", location: NORTH },
        { cardId: "e2", controller: "p2", location: NORTH },
        { cardId: "away", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    const done = settle(play(state, "sb", { targets: ["bear", "bf-north"] })).state;
    expect(done.permanents.e1).toBeUndefined();
    expect(done.permanents.e2).toBeUndefined();
    expect(done.permanents.away?.damage).toBe(0);
    expect(done.permanents.bear?.location).toEqual(NORTH);
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
  });
  it("only a friendly unit in your base may be chosen", () => {
    const state = makeState({
      p1: { hand: ["sb"], runePool: RICH },
      cards: [as(multi.stormbringer, "sb"), unit("out", { might: 4 })],
      permanents: [{ cardId: "out", location: SOUTH }],
      battlefields: ["bf-north", "bf-south"],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "sb", targets: ["out", "bf-north"] }).ok).toBe(false);
  });
});

describe("Noxian Guillotine", () => {
  const board = (playedAlready: string[]) => {
    const base = makeState({
      p1: { hand: ["ng", "ping"], runePool: RICH },
      cards: [as(multi.noxianGuillotine, "ng"), spellDoing("ping", dealDamage(1), [{ type: "unit" }]), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    return { ...base, playedThisTurn: { ...base.playedThisTurn, p1: playedAlready } };
  };
  it("kills the unit the next time it takes damage this turn", () => {
    const marked = settle(play(board([]), "ng", { targets: ["foe"] })).state;
    expect(marked.permanents.foe).toBeDefined();
    const done = settle(play(marked, "ping", { targets: ["foe"] })).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p2").trash).toContain("foe");
  });
  it("[Legion]: kills it now instead", () => {
    const done = settle(play(board(["earlier"]), "ng", { targets: ["foe"] })).state;
    expect(done.permanents.foe).toBeUndefined();
  });
  it("the mark lapses at the end of the turn", () => {
    const marked = settle(play(board([]), "ng", { targets: ["foe"] })).state;
    const next = settle(take(marked, { type: "endTurn", playerId: "p1" })).state;
    expect(next.modifiers.some((m) => m.targetId === "foe")).toBe(false);
  });
});

describe("Public Execution", () => {
  const board = (zone: "hand" | "trash") =>
    makeState({
      p1: { [zone]: ["pe"], runePool: RICH },
      cards: [as(multi.publicExecution, "pe"), unit("ally", { might: 4 }), unit("small", { might: 3 }), unit("equal", { might: 4 })],
      permanents: [{ cardId: "ally" }, { cardId: "small", controller: "p2" }, { cardId: "equal", controller: "p2" }],
    });
  it("kills an enemy unit with less Might than the chosen friendly unit", () => {
    const done = settle(play(board("hand"), "pe", { targets: ["ally", "small"] })).state;
    expect(done.permanents.small).toBeUndefined();
    expect(done.permanents.equal).toBeDefined();
  });
  it("not one with equal Might", () => {
    expect(applyAction(board("hand"), { type: "playSpell", playerId: "p1", cardId: "pe", targets: ["ally", "equal"] })).toEqual({ ok: false, reason: "invalidTarget" });
  });
  it("an enemy unit pumped past the friendly one in response escapes (R359.3.e.2)", () => {
    const cast = play(board("hand"), "pe", { targets: ["ally", "small"] }).state;
    const pumped: GameState = {
      ...cast,
      modifiers: [...cast.modifiers, { id: "pump", targetId: "small", modification: { layer: "arithmetic", op: "addMight", amount: 5 }, duration: "thisTurn" }],
    };
    const done = settle({ state: pumped, events: [] }).state;
    expect(done.permanents.small).toBeDefined();
    expect(seatOf(done, "p1").trash).toContain("pe");
  });
  it("[Flow]: playable from the trash for [5][A][A], then banished", () => {
    const done = settle(play(board("trash"), "pe", { targets: ["ally", "small"], playFrom: 0 })).state;
    expect(done.permanents.small).toBeUndefined();
    expect(seatOf(done, "p1").banished).toContain("pe");
  });
});

describe("Keeper's Verdict", () => {
  const board = () =>
    makeState({
      p1: { hand: ["kv"], runePool: RICH },
      p2: { mainDeck: ["x1", "x2"] },
      cards: [as(multi.keepersVerdict, "kv"), unit("foe", { might: 5 }), unit("x1"), unit("x2")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("its owner chooses: the top of their Main Deck", () => {
    const resolved = settle(play(board(), "kv", { targets: ["foe"] }), (options, state) => {
      expect(state.pending?.player).toBe("p2");
      return naming("top")(options);
    }).state;
    expect(resolved.permanents.foe).toBeUndefined();
    expect(seatOf(resolved, "p2").mainDeck).toEqual(["foe", "x1", "x2"]);
  });
  it("reports where the unit went", () => {
    const events = settle(play(board(), "kv", { targets: ["foe"] }), naming("bottom")).events;
    expect(events).toContainEqual({ type: "placedInDeck", playerId: "p2", cardId: "foe", position: "bottom" });
  });
  it("or the bottom", () => {
    const resolved = settle(play(board(), "kv", { targets: ["foe"] }), naming("bottom")).state;
    expect(seatOf(resolved, "p2").mainDeck).toEqual(["x1", "x2", "foe"]);
  });
  it("only an enemy unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["kv"], runePool: RICH },
      cards: [as(multi.keepersVerdict, "kv"), unit("home")],
      permanents: [{ cardId: "home", controller: "p2" }],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "kv", targets: ["home"] }).ok).toBe(false);
  });
});

describe("Hostile Takeover", () => {
  it("takes control of a lone enemy unit, readies it and conquers; at end of turn it goes home", () => {
    const state = makeState({
      p1: { hand: ["ht"], runePool: RICH },
      cards: [as(multi.hostileTakeover, "ht"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH, exhausted: true }],
      battlefields: [["bf-north", "p2"]],
    });
    const taken = settle(play(state, "ht", { targets: ["foe"] })).state;
    expect(controllerOf(taken, "foe")).toBe("p1");
    expect(taken.permanents.foe?.exhausted).toBe(false);
    expect(taken.battlefields["bf-north"]?.controller).toBe("p1");

    const after = settle(take(taken, { type: "endTurn", playerId: "p1" })).state;
    expect(controllerOf(after, "foe")).toBe("p2");
    expect(after.permanents.foe?.location).toEqual(P2_BASE);
  });
  it("with other enemies there, a combat starts instead", () => {
    const state = makeState({
      p1: { hand: ["ht"], runePool: RICH },
      cards: [as(multi.hostileTakeover, "ht"), unit("foe", { might: 3 }), unit("guard", { might: 1 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, { cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const events = settle(play(state, "ht", { targets: ["foe"] })).events;
    expect(events.some((e) => e.type === "combatOpened" || e.type === "showdownOpened")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Choose one.
// ---------------------------------------------------------------------------

describe("Curtain Call", () => {
  const board = () =>
    makeState({
      p1: { hand: ["cc"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(multi.curtainCall, "cc"), unit("e1", { might: 9 }), unit("home", { might: 9 }), unit("e2", { might: 9 }), unit("d1")],
      permanents: [
        { cardId: "e1", controller: "p2", location: NORTH },
        { cardId: "home", controller: "p2" },
        { cardId: "e2", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
  it("with all three Repeats paid, runs each mode once", () => {
    const done = settle(play(board(), "cc", { payRepeats: [0, 1, 2], modes: [0, 1, 2, 3], targets: ["e1", "home", "e2"] })).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(done.permanents.e1?.damage).toBe(2);
    expect(done.permanents.home?.damage).toBe(3);
    expect(mightOf(done, "e2")).toBe(5);
  });
  it("never the same mode twice", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "cc", payRepeats: [0], modes: [1, 1], targets: ["e1", "e2"] })).toEqual({
      ok: false,
      reason: "invalidMode",
    });
  });
  it("\"at a base\" means a base", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "cc", modes: [2], targets: ["e1"] }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Moving and readying.
// ---------------------------------------------------------------------------

describe("Showstopper", () => {
  it("buffs a friendly unit in your base, then moves it to a battlefield", () => {
    const state = makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(multi.showstopper, "ss"), unit("sett", { might: 3 })],
      permanents: [{ cardId: "sett" }],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "ss", { targets: ["sett", "bf-north"] })).state;
    expect(done.permanents.sett?.buffed).toBe(true);
    expect(done.permanents.sett?.location).toEqual(NORTH);
    expect(mightOf(done, "sett")).toBe(4);
  });
});

describe("Relentless Pursuit", () => {
  it("moves a friendly unit, may attach your Equipment, and grants \"when I conquer, you may move me to my base\"", () => {
    const state = makeState({
      p1: { hand: ["rp"], runePool: RICH },
      cards: [as(multi.relentlessPursuit, "rp"), unit("lucian", { might: 3 }), gearCard("blade", { tags: ["Equipment"], attachment: { mightBonus: 1 } })],
      permanents: [{ cardId: "lucian" }, { cardId: "blade" }],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "rp", { targets: ["lucian", "bf-north", "blade"] }), yes).state;
    // Conquered (a point), then home again.
    expect(seatOf(done, "p1").points).toBe(1);
    expect(done.permanents.blade?.attachedTo).toBe("lucian");
    expect(done.permanents.lucian?.location).toEqual(BASE);
  });
  it("the Equipment is optional, and the move home may be declined", () => {
    const state = makeState({
      p1: { hand: ["rp"], runePool: RICH },
      cards: [as(multi.relentlessPursuit, "rp"), unit("lucian", { might: 3 })],
      permanents: [{ cardId: "lucian" }],
      battlefields: ["bf-north"],
    });
    const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
    const done = settle(play(state, "rp", { targets: ["lucian", "bf-north", "none"] }), no).state;
    expect(done.permanents.lucian?.location).toEqual(NORTH);
  });
});

describe("Acceleration Gate", () => {
  const board = () => {
    const base = makeState({
      p1: { hand: ["ag"], runes: ["r1"], runePool: RICH },
      cards: [as(multi.accelerationGate, "ag"), unit("u1"), unit("u2"), gearCard("g1"), unit("fresh"), runeCard("r1", "mind")],
      permanents: [{ cardId: "u1", exhausted: true }, { cardId: "u2", exhausted: true }, { cardId: "g1", exhausted: true }, { cardId: "fresh" }],
    });
    return { ...base, runes: { r1: { cardId: "r1", domain: "mind" as const, exhausted: true } } };
  };
  it("readies up to 4 units, gear and/or runes, chosen one at a time", () => {
    const offered: CardId[][] = [];
    const done = settle(play(board(), "ag"), (options) => {
      offered.push(options.flatMap((a) => (a.type === "decide" ? (a.targets ?? []) : [])));
      return undefined;
    }).state;
    // Only exhausted things are offered; a ready one would change nothing.
    expect(offered[0]).not.toContain("fresh");
    expect(offered[0]).toEqual(expect.arrayContaining(["u1", "u2", "g1", "r1", "none"]));
    expect(done.permanents.u1?.exhausted).toBe(false);
    expect(done.permanents.u2?.exhausted).toBe(false);
    expect(done.permanents.g1?.exhausted).toBe(false);
    expect(done.runes.r1?.exhausted).toBe(false);
  });
  it("declining stops early", () => {
    let picks = 0;
    const done = settle(play(board(), "ag"), (options) => {
      picks += 1;
      return naming(picks === 1 ? "r1" : "none")(options);
    }).state;
    expect(done.runes.r1?.exhausted).toBe(false);
    expect(done.permanents.u1?.exhausted).toBe(true);
    expect(picks).toBe(2);
  });
});

describe("Void Rush", () => {
  it("reveals 2: you may play one for [2] less, and draw the other", () => {
    const state = makeState({
      p1: { hand: ["vr"], mainDeck: ["big", "d2", "d3"], runePool: RICH },
      cards: [as(multi.voidRush, "vr"), unit("big", { cost: { energy: 4, power: {}, anyPower: 0 }, might: 4 }), unit("d2"), unit("d3")],
    });
    const done = settle(play(state, "vr"), naming("big")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d2"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d3"]);
    const poor: GameState = { ...done, players: { ...done.players, p1: { ...seatOf(done, "p1"), runePool: pool({ energy: 2 }) } } };
    const played = settle(take(poor, { type: "playUnitFromHand", playerId: "p1", cardId: "big" })).state;
    expect(played.permanents.big).toBeDefined();
  });
  it("(Spiritforged errata) \"Draw any you didn't banish\": one banished but not played stays banished", () => {
    const state = makeState({
      p1: { hand: ["vr"], mainDeck: ["big", "d2", "d3"], runePool: RICH },
      cards: [as(multi.voidRush, "vr"), unit("big", { cost: { energy: 4, power: {}, anyPower: 0 }, might: 4 }), unit("d2"), unit("d3")],
    });
    const chosen = settle(play(state, "vr"), naming("big")).state;
    expect(seatOf(chosen, "p1").banished).toContain("big");
    // Doing anything else gives up the play. The old wording ("Draw any you
    // did not play this way") drew it then.
    const moved = take(chosen, { type: "endTurn", playerId: "p1" });
    expect(seatOf(moved.state, "p1").banished).toContain("big");
    expect(seatOf(moved.state, "p1").hand).not.toContain("big");
    expect(moved.events).not.toContainEqual({ type: "cardDrawn", playerId: "p1", cardId: "big" });
  });
  it("playing neither draws both", () => {
    const state = makeState({
      p1: { hand: ["vr"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(multi.voidRush, "vr"), unit("d1"), unit("d2"), unit("d3")],
    });
    const done = settle(play(state, "vr"), naming("none")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d3"]);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Hextech Gauntlets", () => {
  const board = (might: number) =>
    makeState({
      p1: { mainDeck: ["d1"], runePool: pool({ universalPower: 1 }) },
      cards: [as(multi.hextechGauntlets, "hg"), unit("vi", { might }), unit("weak", { might: 1 }), unit("d1")],
      permanents: [{ cardId: "hg" }, { cardId: "vi" }, { cardId: "weak", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("[Equip] [3][A], the Energy reduced by the chosen unit's Might", () => {
    expect(applyAction(board(2), { type: "activateAbility", playerId: "p1", sourceId: "hg", abilityIndex: 0, targets: ["vi"] }).ok).toBe(false);
    const done = settle(take(board(3), { type: "activateAbility", playerId: "p1", sourceId: "hg", abilityIndex: 0, targets: ["vi"] })).state;
    expect(done.permanents.hg?.attachedTo).toBe("vi");
    expect(mightOf(done, "vi")).toBe(6);
  });
  it("when the equipped unit conquers with 3 or more excess damage assigned, draw 1", () => {
    const equipped = settle(take(board(3), { type: "activateAbility", playerId: "p1", sourceId: "hg", abilityIndex: 0, targets: ["vi"] })).state;
    const done = settle(take(equipped, { type: "standardMove", playerId: "p1", cardId: "vi", destination: NORTH })).state;
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("not with less excess", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [as(multi.hextechGauntlets, "hg"), unit("vi", { might: 0 }), unit("tough", { might: 2 }), unit("d1")],
      permanents: [{ cardId: "hg", attachedTo: "vi" }, { cardId: "vi" }, { cardId: "tough", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "vi", destination: NORTH })).state;
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(done, "p1").hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Deck building: Signature cards and champions as the card data prints them.
// ---------------------------------------------------------------------------

describe("Signature cards and champions against the card data", () => {
  interface Printed {
    name: string;
    cardType?: { type?: { id: string }[]; superType?: { id: string }[] };
    tags?: { tags?: string[] };
  }
  const printed = JSON.parse(readFileSync(new URL("../reference/riftbound-cards-full.json", import.meta.url), "utf8")) as Printed[];
  const supers = (card: Printed) => (card.cardType?.superType ?? []).map((each) => each.id);
  const byName = new Map<string, Printed[]>();
  for (const card of printed) byName.set(card.name, [...(byName.get(card.name) ?? []), card]);
  const authored = COLLECTION.filter((card) => card.isToken !== true && byName.has(card.name));

  const printedTags = (name: string) => [...new Set((byName.get(name) ?? []).flatMap((p) => p.tags?.tags ?? []))].sort();
  const legends = [...COLLECTION, ...DECK_LISTS.map((list) => list.legend)].filter((card) => card.type === "legend");
  const linked = (card: CardInstance) =>
    legends.filter(
      (legend) =>
        (card.tags ?? []).some((tag) => (legend.championTags ?? legend.tags ?? []).includes(tag)) &&
        (card.domains ?? []).every((domain) => (legend.domains ?? []).includes(domain)),
    );

  it("every group card is a Signature card with its printed tags and two domains (R103.2.d)", () => {
    const group = Object.values(multi).filter((value): value is CardInstance => typeof value === "object" && value !== null && "abilities" in value);
    expect(group).toHaveLength(18);
    for (const card of group) {
      expect(card.supertypes, card.name).toEqual(["signature"]);
      expect(card.domains, card.name).toHaveLength(2);
      expect([...(card.tags ?? [])].sort(), card.name).toEqual(printedTags(card.name));
    }
  });
  it("a printed Signature card is authored as one, and nothing else is", () => {
    const wrong = authored
      .filter((card) => byName.get(card.name)!.some((p) => supers(p).includes("signature")) !== (card.supertypes?.includes("signature") === true))
      .map((card) => card.name);
    expect(wrong).toEqual([]);
  });
  it("every Signature card belongs to a Legend, and every Legend has a champion to be built around (R103.2.a.2, R103.2.d.2)", () => {
    const signatures = COLLECTION.filter((card) => card.supertypes?.includes("signature") === true);
    expect(signatures.filter((card) => linked(card).length === 0).map((card) => card.name)).toEqual([]);
    const champions = COLLECTION.filter((card) => card.type === "unit" && card.supertypes?.includes("champion") === true);
    const bare = legends.filter((legend) => !champions.some((champion) => linked(champion).includes(legend)) && !DECK_LISTS.some((list) => list.legend === legend));
    expect(bare.map((legend) => legend.name)).toEqual([]);
  });
  it("each group card's Legend is in the pool with a champion", () => {
    const champions = COLLECTION.filter((card) => card.type === "unit" && card.supertypes?.includes("champion") === true);
    for (const card of Object.values(multi)) {
      const owners = linked(card);
      expect(owners, card.name).toHaveLength(1);
      expect(champions.filter((champion) => linked(champion).includes(owners[0]!)).length, card.name).toBeGreaterThanOrEqual(1);
    }
  });
  it("Rumble, Scrapper is a Mech, so Danger Zone reaches him", () => {
    const state = makeState({
      p1: { hand: ["dz"], runePool: RICH },
      cards: [as(multi.dangerZone, "dz"), { ...rumbleScrapper, id: "rumble" }],
      permanents: [{ cardId: "rumble" }],
    });
    const before = mightOf(state, "rumble");
    expect(mightOf(settle(play(state, "dz")).state, "rumble")).toBe(before + 1);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["multi"] ?? [])].sort());
  });
});
