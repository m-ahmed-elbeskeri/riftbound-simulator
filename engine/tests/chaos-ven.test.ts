import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, discard, draw } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { controllerOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as chaos from "../src/decks/chaos-ven.js";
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

const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra });
const playable = (state: GameState, cardId: string) =>
  legalActions(state, "p1").some((a) => (a.type === "playSpell" || a.type === "playUnitFromHand") && a.cardId === cardId);

describe("Gust Monk", () => {
  it("paid [1]: banishes a card from any trash to give a unit [Assault 2]", () => {
    const state = makeState({
      p1: { hand: ["gm"], runePool: CHAOS_RICH },
      p2: { trash: ["old"] },
      cards: [as(chaos.gustMonk, "gm"), unit("old"), unit("ally")],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(playUnit(state, "gm", { payOptional: true }), (o) => naming("ally")(o) ?? naming("old")(o)).state;
    expect(seatOf(done, "p2").banished).toEqual(["old"]);
    expect(keywordsOf(done, "ally")).toContain("assault");
  });
});

describe("Illaoi, Prophet of the Great Kraken", () => {
  it("plays a Tentacle when played, and has +1 Might per token unit you control", () => {
    const state = makeState({ p1: { hand: ["il"], runePool: CHAOS_RICH }, cards: [as(chaos.illaoiProphet, "il")] });
    const done = settle(playUnit(state, "il")).state;
    expect(unitsNamed(done, "Tentacle").length).toBe(1);
    expect(mightOf(done, "il")).toBe(5);
  });
  it("and another when she scores", () => {
    const state = makeState({ cards: [as(chaos.illaoiProphet, "il")], permanents: [{ cardId: "il" }], battlefields: ["bf-north"] });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "il", destination: NORTH })).state;
    expect(unitsNamed(done, "Tentacle").length).toBe(1);
  });
});

describe("Kharox", () => {
  it("empowered: the opponent burns 3, then you may play a unit from their trash", () => {
    const state = makeState({
      p1: { runePool: CHAOS_RICH },
      p2: { mainDeck: ["u1", "s1", "s2", "x"] },
      cards: [as(chaos.kharox, "kh"), unit("u1"), unit("s1", { type: "spell" }), unit("s2", { type: "spell" }), unit("x")],
      permanents: [{ cardId: "kh" }],
    });
    const done = settle(activate(state, "kh", 2), naming("u1")).state;
    expect(done.permanents.kh?.empowered).toBe(true);
    expect(done.permanents.u1).toBeDefined();
    expect(controllerOf(done, "u1")).toBe("p1");
    expect(seatOf(done, "p2").trash.sort()).toEqual(["s1", "s2"]);
  });
});

describe("Kinkou Lifeblade", () => {
  it("[Empower] [2]: empowered, +1 Might and [Ganking]", () => {
    const state = makeState({ p1: { runePool: CHAOS_RICH }, cards: [as(chaos.kinkouLifeblade, "kl")], permanents: [{ cardId: "kl" }] });
    const done = settle(activate(state, "kl", 3)).state;
    expect(mightOf(done, "kl")).toBe(5);
    expect(keywordsOf(done, "kl")).toContain("ganking");
  });
});

describe("Mask Mother", () => {
  it("discarded, may pay [1] to give a friendly unit +2 Might this turn", () => {
    const state = makeState({
      p1: { hand: ["dump", "mm"], runePool: CHAOS_RICH },
      cards: [as(chaos.maskMother, "mm"), spellDoing("dump", discard(1)), unit("ally")],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(play(state, "dump"), (o) => yes(o) ?? naming("mm")(o) ?? naming("ally")(o)).state;
    expect(mightOf(done, "ally")).toBe(2);
  });
});

describe("Mel, Defiant Soul", () => {
  it("[Empower] by discarding a spell; empowered, banishes a small enemy unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["sp", "un"] },
      cards: [as(chaos.melDefiantSoul, "mel"), unit("sp", { type: "spell" }), unit("un"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "mel" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "mel", abilityIndex: 2, costChoices: [["un"]] }).ok).toBe(false);
    const done = settle(activate(state, "mel", 2, { costChoices: [["sp"]] }), naming("foe")).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p2").banished).toEqual(["foe"]);
  });
});

describe("Minah Swiftfoot", () => {
  it("moving to a battlefield: each player draws 1, or each discards 1", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"] },
      p2: { mainDeck: ["e1"] },
      cards: [as(chaos.minahSwiftfoot, "mi"), unit("d1"), unit("e1")],
      permanents: [{ cardId: "mi" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "mi", destination: NORTH }), (o) =>
      naming("1")(o),
    ).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p2").hand).toEqual(["e1"]);
  });
});

describe("Ocean Drake", () => {
  it("may be played to an open battlefield; may return a non-Dragon unit", () => {
    const state = makeState({
      p1: { hand: ["od"], runePool: CHAOS_RICH },
      cards: [as(chaos.oceanDrake, "od"), unit("drake", { tags: ["Dragon"] }), unit("foe")],
      permanents: [{ cardId: "drake", controller: "p2" }, { cardId: "foe", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    const now = playUnit(state, "od", { destination: NORTH }).state;
    const options = legalActions(now, "p1").filter((a) => a.type === "decide");
    expect(options.some((a) => a.type === "decide" && a.targets?.includes("drake"))).toBe(false);
    const done = settle({ state: now, events: [] }, (o) => yes(o) ?? naming("foe")(o)).state;
    expect(seatOf(done, "p2").hand).toEqual(["foe"]);
    expect(done.permanents.od?.location).toEqual(NORTH);
  });
});

describe("Shadowblade Lurker", () => {
  it("costs [2] less per card with its name in your trash", () => {
    const state = makeState({
      p1: { hand: ["sl"], trash: ["sl2"], runePool: pool({ energy: 3 }) },
      cards: [as(chaos.shadowbladeLurker, "sl"), { ...chaos.shadowbladeLurker, id: "sl2" }],
    });
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sl" }).ok).toBe(true);
  });
});

describe("Stargazer", () => {
  it("spells with [Flow] you play from your trash cost [2] less, to a minimum of [1]", () => {
    const state = makeState({
      p1: { trash: ["fs"] },
      cards: [as(chaos.stargazer, "sg"), { ...unit("fs", { type: "spell", cost: { energy: 5, power: {}, anyPower: 0 } }), abilities: [activated([], draw(0)), { kind: "flow", costs: [] }] }],
      permanents: [{ cardId: "sg" }],
    });
    expect(totalCostOf(state, "p1", "fs").energy).toBe(3);
  });
});

describe("Zed, Without a Sound", () => {
  it("conquering plays a Shadow Clone to base; [1][Chaos]: swap with it", () => {
    const state = makeState({ p1: { runePool: CHAOS_RICH }, cards: [as(chaos.zedWithoutASound, "zed")], permanents: [{ cardId: "zed" }], battlefields: ["bf-north"] });
    let now = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "zed", destination: NORTH })).state;
    const clone = unitsNamed(now, "Shadow Clone")[0]!;
    expect(clone.location).toEqual(BASE);
    now = settle(activate(now, "zed", 1, { targets: [clone.cardId] })).state;
    expect(now.permanents.zed?.location).toEqual(BASE);
    expect(now.permanents[clone.cardId]?.location).toEqual(NORTH);
  });
});

describe("spells", () => {
  it("Death Mark burns 3 and plays a Shadow Clone", () => {
    const state = makeState({ p1: { hand: ["dm"], mainDeck: ["a", "b", "c", "d"], runePool: CHAOS_RICH }, cards: [as(chaos.deathMark, "dm"), ...["a", "b", "c", "d"].map((id) => unit(id))] });
    const done = settle(play(state, "dm")).state;
    expect(seatOf(done, "p1").mainDeck).toEqual(["d"]);
    expect(unitsNamed(done, "Shadow Clone").length).toBe(1);
  });
  it("Decree of Discord returns enemy Order units with total Might 5 or less", () => {
    const state = makeState({
      p1: { hand: ["dd"], runePool: CHAOS_RICH },
      cards: [as(chaos.decreeOfDiscord, "dd"), unit("o1", { might: 2, domains: ["order"] }), unit("o2", { might: 3, domains: ["order"] }), unit("c1", { might: 1, domains: ["chaos"] })],
      permanents: [{ cardId: "o1", controller: "p2" }, { cardId: "o2", controller: "p2" }, { cardId: "c1", controller: "p2" }],
    });
    const done = settle(play(state, "dd"), (o) => o.find((a) => a.type === "decide" && a.targets?.length === 2)).state;
    expect(seatOf(done, "p2").hand.sort()).toEqual(["o1", "o2"]);
    expect(done.permanents.c1).toBeDefined();
  });
  it("Rebuttal counters a cheap spell, or takes it if [A] was paid", () => {
    const zap = { ...spellDoing("zap", dealDamage(1, 0), [{ type: "unit" }]), cost: { energy: 4, power: {}, anyPower: 0 } };
    const base = makeState({
      p1: { hand: ["rb"], runePool: CHAOS_RICH },
      p2: { hand: ["zap"], runePool: pool({ energy: 9 }) },
      cards: [as(chaos.rebuttal, "rb"), zap, unit("mine", { might: 5 })],
      permanents: [{ cardId: "mine" }],
    });
    const theirTurn: GameState = { ...base, turn: { ...base.turn, player: "p2" } };
    const cast = take(take(theirTurn, { type: "playSpell", playerId: "p2", cardId: "zap", targets: ["mine"] }).state, { type: "passPriority", playerId: "p2" }).state;
    const countered = settle(take(cast, { type: "playSpell", playerId: "p1", cardId: "rb", targets: ["zap"] })).state;
    expect(countered.permanents.mine?.damage).toBe(0);
    expect(seatOf(countered, "p2").trash).toContain("zap");
    const taken = take(cast, { type: "playSpell", playerId: "p1", cardId: "rb", targets: ["zap"], payOptional: true });
    let now = taken.state;
    for (let i = 0; i < 4 && now.chain.length > 1 && now.priority !== null; i += 1) now = take(now, { type: "passPriority", playerId: now.priority }).state;
    expect(now.chain.find((c) => c.kind === "spell" && c.cardId === "zap")?.controller).toBe("p1");
  });
  it("Twilight Step moves a unit with 3 Might or less", () => {
    const state = makeState({ p1: { hand: ["ts"], runePool: CHAOS_RICH }, cards: [as(chaos.twilightStep, "ts"), unit("u", { might: 3 })], permanents: [{ cardId: "u" }], battlefields: ["bf-north"] });
    expect(settle(play(state, "ts", { targets: ["u", "bf-north"] })).state.permanents.u?.location).toEqual(NORTH);
  });
  it("Up from the Deep plays two Tentacles", () => {
    const state = makeState({ p1: { hand: ["up"], runePool: CHAOS_RICH }, cards: [as(chaos.upFromTheDeep, "up")] });
    expect(unitsNamed(settle(play(state, "up")).state, "Tentacle").length).toBe(2);
  });
  it("Wind and Ghosts banishes a small unit, returns a big one", () => {
    const state = makeState({
      p1: { hand: ["wg"], runePool: CHAOS_RICH },
      cards: [as(chaos.windAndGhosts, "wg"), unit("small", { might: 3 }), unit("big", { might: 4 })],
      permanents: [{ cardId: "small", controller: "p2", location: NORTH }, { cardId: "big", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(seatOf(settle(play(state, "wg", { targets: ["small"] })).state, "p2").banished).toEqual(["small"]);
    expect(seatOf(settle(play(state, "wg", { targets: ["big"] })).state, "p2").hand).toEqual(["big"]);
  });
  it("Flow spells can be played from the trash", () => {
    const state = makeState({ p1: { trash: ["up"], runePool: CHAOS_RICH }, cards: [as(chaos.upFromTheDeep, "up")] });
    expect(playable(state, "up")).toBe(true);
  });
});

describe("Forgotten Relic", () => {
  it("played: burns 1; a burned unit pumps a friendly unit by its Might", () => {
    const state = makeState({
      p1: { hand: ["fr"], mainDeck: ["big"], runePool: CHAOS_RICH },
      cards: [as(chaos.forgottenRelic, "fr"), unit("big", { might: 4 }), unit("ally", { might: 1 })],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(playUnit(state, "fr"), naming("ally")).state;
    expect(seatOf(done, "p1").trash).toEqual(["big"]);
    expect(mightOf(done, "ally")).toBe(5);
  });
  it("and again at the start of your Beginning Phase", () => {
    const base = makeState({
      p1: { mainDeck: ["big", "d2", "d3"] },
      cards: [as(chaos.forgottenRelic, "fr"), unit("big", { might: 2 }), unit("d2"), unit("d3"), unit("ally", { might: 1 })],
      permanents: [{ cardId: "fr" }, { cardId: "ally" }],
    });
    const theirs: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(theirs, { type: "endTurn", playerId: "p2" } as Action), naming("ally")).state;
    expect(seatOf(done, "p1").trash).toContain("big");
  });
});

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["chaos-ven"] ?? [])].sort());
  });
});
