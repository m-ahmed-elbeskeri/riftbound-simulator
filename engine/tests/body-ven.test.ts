import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, modifyMight, returnToHand, stun } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as body from "../src/decks/body-ven.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { body: 9, mind: 9 }, universalPower: 9 });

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
/** An answer naming exactly these, in any order. */
const namingAll = (ids: CardId[]) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets !== undefined && a.targets.length === ids.length && ids.every((id) => a.targets!.includes(id)));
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
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...(targets.length > 0 ? { targets } : {}) });
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);

/** The same state with these permanents Empowered. */
function empoweredOn(state: GameState, ...ids: string[]): GameState {
  const permanents = { ...state.permanents };
  for (const id of ids) permanents[id] = { ...permanents[id]!, empowered: true };
  return { ...state, permanents };
}

/** Where the [Empower] keyword's activated abilities sit in a permanent's current rules text. */
function empowerIndices(state: GameState, cardId: string): number[] {
  return abilitiesOf(state, cardId).flatMap((ability, index) =>
    ability.kind === "activated" && ability.effect.op === "empowerSelf" ? [index] : [],
  );
}

/** p1's `attacker` moves from base onto p2's battlefield, held by `defenders`. */
function attack(
  cards: CardInstance[],
  attacker: string,
  defenders: string[],
  options: { p1?: Partial<GameState["players"]["p1"]>; tweak?: (state: GameState) => GameState; prefer?: (options: Action[], state: GameState) => Action | undefined } = {},
): { state: GameState; events: GameEvent[] } {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"], ...options.p1 },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: [{ cardId: attacker }, ...defenders.map((cardId) => ({ cardId, controller: "p2" as const, location: NORTH }))],
    battlefields: [["bf-north", "p2"]],
  });
  const state = options.tweak === undefined ? base : options.tweak(base);
  return settle(take(state, { type: "standardMove", playerId: "p1", cardId: attacker, destination: NORTH }), options.prefer);
}

// ---------------------------------------------------------------------------
// Empower units.
// ---------------------------------------------------------------------------

describe("Baccai Witherclaw", () => {
  const board = () =>
    makeState({
      p1: { hand: ["slay"], runeDeck: ["r1", "r2", "r3"], runePool: pool({ energy: 1, universalPower: 2 }) },
      cards: [as(body.baccaiWitherclaw, "bw"), spellDoing("slay", { op: "kill", targetIndex: 0 }, [{ type: "unit" }]), runeCard("r1", "body"), runeCard("r2", "body"), runeCard("r3", "body")],
      permanents: [{ cardId: "bw" }],
    });
  it("[Empower] [1][A][A]: empowered, +2 Might", () => {
    const state = board();
    expect(mightOf(state, "bw")).toBe(4);
    const done = settle(activate(state, "bw", empowerIndices(state, "bw")[0]!)).state;
    expect(done.permanents.bw?.empowered).toBe(true);
    expect(mightOf(done, "bw")).toBe(6);
  });
  it("empowered [Deathknell]: channels 2 runes exhausted when it dies", () => {
    const done = settle(play(empoweredOn(board(), "bw"), "slay", { targets: ["bw"] })).state;
    expect(done.permanents.bw).toBeUndefined();
    expect(seatOf(done, "p1").runes).toEqual(["r1", "r2"]);
  });
  it("no Deathknell when it dies unempowered", () => {
    const done = settle(play(board(), "slay", { targets: ["bw"] })).state;
    expect(seatOf(done, "p1").runes).toEqual([]);
  });
});

describe("Brutal Hunter", () => {
  it("[Empower] [3]: +2 Might and [Ganking]", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 3 }) }, cards: [as(body.brutalHunter, "bh")], permanents: [{ cardId: "bh" }] });
    expect(keywordsOf(state, "bh")).not.toContain("ganking");
    const done = settle(activate(state, "bh", empowerIndices(state, "bh")[0]!)).state;
    expect(mightOf(done, "bh")).toBe(6);
    expect(keywordsOf(done, "bh")).toContain("ganking");
  });
});

describe("Legion Marauder", () => {
  const board = (spend: { energy?: number; power?: { body: number } }) =>
    makeState({ p1: { runePool: pool(spend) }, cards: [as(body.legionMarauder, "lm")], permanents: [{ cardId: "lm" }] });
  it("[Empower] [1]: +1 Might", () => {
    const state = board({ energy: 1 });
    expect(mightOf(settle(activate(state, "lm", empowerIndices(state, "lm")[0]!)).state, "lm")).toBe(3);
  });
  it("or [Empower] [Body]", () => {
    const state = board({ power: { body: 1 } });
    const done = settle(activate(state, "lm", empowerIndices(state, "lm")[1]!)).state;
    expect(done.permanents.lm?.empowered).toBe(true);
    expect(mightOf(done, "lm")).toBe(3);
  });
});

describe("Dame the Despoiler", () => {
  const cards = () => [as(body.dameTheDespoiler, "dame"), unit("foe", { might: 9 })];
  it("[Empower] [5][Body]", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 5, power: { body: 1 } }) }, cards: cards(), permanents: [{ cardId: "dame" }] });
    expect(settle(activate(state, "dame", empowerIndices(state, "dame")[0]!)).state.permanents.dame?.empowered).toBe(true);
  });
  it("empowered, when it attacks: its Might is increased to the chosen unit's, then +1", () => {
    const done = attack(cards(), "dame", ["foe"], { tweak: (s) => empoweredOn(s, "dame"), prefer: naming("foe") }).state;
    expect(mightOf(done, "dame")).toBe(10);
    // 10 against 9: the defender dies and Dame survives its 9 damage.
    expect(done.permanents.foe).toBeUndefined();
    expect(done.permanents.dame).toBeDefined();
  });
  it("unempowered, nothing happens", () => {
    const done = attack(cards(), "dame", ["foe"]).state;
    expect(done.permanents.dame).toBeUndefined();
  });
});

describe("Gangplank, Naval", () => {
  const board = (empowered: boolean) => {
    const state = makeState({ p1: { runePool: pool({ power: { body: 2 } }) }, cards: [as(body.gangplankNaval, "gp")], permanents: [{ cardId: "gp" }] });
    return empowered ? empoweredOn(state, "gp") : state;
  };
  const enemy = { controller: "p2" as const, sourceId: "zap", targets: ["gp"] };
  it("[Empower] [Body][Body]", () => {
    const state = board(false);
    expect(settle(activate(state, "gp", empowerIndices(state, "gp")[0]!)).state.permanents.gp?.empowered).toBe(true);
  });
  it("empowered: a stun that chooses him gives him +3 Might instead", () => {
    const after = execute(board(true), stun(0), enemy).state;
    expect(after.permanents.gp?.stunned).toBeUndefined();
    expect(mightOf(after, "gp")).toBe(9);
  });
  it("empowered: -Might that chooses him becomes +3 Might", () => {
    expect(mightOf(execute(board(true), modifyMight(-4, "thisTurn"), enemy).state, "gp")).toBe(9);
  });
  it("empowered: a return to hand that chooses him becomes +3 Might", () => {
    const after = execute(board(true), returnToHand(0), enemy).state;
    expect(after.permanents.gp).toBeDefined();
    expect(mightOf(after, "gp")).toBe(9);
  });
  it("unempowered: the stun lands", () => {
    expect(execute(board(false), stun(0), enemy).state.permanents.gp?.stunned).toBe(true);
  });
  it("(Vendetta errata) the +3 Might is \"this turn\": gone once the turn ends", () => {
    const after = execute(board(true), stun(0), enemy).state;
    expect(mightOf(after, "gp")).toBe(9);
    const ended = settle(take(after, { type: "endTurn", playerId: "p1" })).state;
    expect(mightOf(ended, "gp")).toBe(6);
  });
});

describe("Renekton, Brute", () => {
  const board = (bonus: number) => {
    const state = makeState({ p1: { runePool: pool({ energy: 1 }) }, cards: [as(body.renektonBrute, "ren")], permanents: [{ cardId: "ren" }] });
    return { ...state, modifiers: [{ id: "pre", targetId: "ren", modification: { layer: "arithmetic" as const, op: "addMight" as const, amount: bonus }, duration: "thisTurn" as const }] };
  };
  it("[1]: +1 Might this turn", () => {
    expect(mightOf(settle(activate(board(0), "ren", 0)).state, "ren")).toBe(5);
  });
  it("when his Might becomes 10 or more, he is empowered: [Ganking] and [Deflect]", () => {
    const done = settle(activate(board(5), "ren", 0)).state;
    expect(mightOf(done, "ren")).toBe(10);
    expect(done.permanents.ren?.empowered).toBe(true);
    expect(keywordsOf(done, "ren")).toEqual(expect.arrayContaining(["ganking", "deflect"]));
  });
  it("not below 10", () => {
    expect(settle(activate(board(4), "ren", 0)).state.permanents.ren?.empowered).toBeUndefined();
  });
  it("an Equipment's Might bonus carrying him to 10 empowers him too", () => {
    const base = makeState({
      p1: { runePool: pool({ power: { body: 1 } }) },
      cards: [as(body.renektonBrute, "ren"), as(body.jaggedCutlass, "jc")],
      permanents: [{ cardId: "ren" }, { cardId: "jc" }],
    });
    const state: GameState = { ...base, modifiers: [{ id: "pre", targetId: "ren", modification: { layer: "arithmetic", op: "addMight", amount: 4 }, duration: "thisTurn" }] };
    const done = settle(activate(state, "jc", 0, ["ren"])).state;
    expect(mightOf(done, "ren")).toBe(10);
    expect(done.permanents.ren?.empowered).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Other units.
// ---------------------------------------------------------------------------

describe("Corrupted Dragon", () => {
  const entering = (points: number) => {
    const state = makeState({ p1: { hand: ["cd"], points, runePool: RICH }, cards: [as(body.corruptedDragon, "cd")] });
    return settle(playUnit(state, "cd")).state.permanents.cd?.exhausted;
  };
  it("enters ready unless your score is within 3 points of the Victory Score", () => {
    expect(entering(0)).toBe(false);
    expect(entering(5)).toBe(true);
  });
  it("when it attacks, may move enemy units here with 5 Might or less to their base", () => {
    const done = attack([as(body.corruptedDragon, "cd"), unit("small", { might: 3 }), unit("tiny", { might: 1 }), unit("large", { might: 7 })], "cd", ["small", "tiny", "large"], {
      prefer: (options, state) => (state.pending?.prompt.kind === "chooseUnitsWithin" ? namingAll(["small", "tiny"])(options) : undefined),
    }).state;
    expect(done.permanents.small?.location).toEqual({ kind: "base", player: "p2" });
    expect(done.permanents.tiny?.location).toEqual({ kind: "base", player: "p2" });
    expect(done.permanents.large).toBeUndefined();
  });
});

describe("Fretful Feline", () => {
  it("when it becomes ready, +2 Might this turn", () => {
    const state = makeState({
      p1: { hand: ["wake"] },
      cards: [as(body.fretfulFeline, "ff"), spellDoing("wake", { op: "ready", targetIndex: 0 }, [{ type: "unit" }])],
      permanents: [{ cardId: "ff", exhausted: true }],
    });
    const done = settle(play(state, "wake", { targets: ["ff"] })).state;
    expect(done.permanents.ff?.exhausted).toBe(false);
    expect(mightOf(done, "ff")).toBe(7);
  });
});

describe("Kha'Zix, Evolving Hunter", () => {
  const run = (xp: number) =>
    attack([as(body.khaZixEvolvingHunter, "kz"), unit("foe", { might: 9 })], "kz", ["foe"], { p1: { xp }, prefer: (o) => yes(o) ?? naming("foe")(o) });
  it("has [Hunt]", () => {
    const state = makeState({ cards: [as(body.khaZixEvolvingHunter, "kz")], permanents: [{ cardId: "kz" }] });
    expect(keywordsOf(state, "kz")).toContain("hunt");
  });
  // Combat then deals his 5 as well, so the ability is the second hit.
  const hits = (events: GameEvent[]) => events.filter((e) => e.type === "damageDealt" && e.cardId === "foe" && e.amount === 5).length;
  it("when he attacks, may spend 3 XP to deal his Might to an enemy unit here", () => {
    const { state, events } = run(3);
    expect(hits(events)).toBe(2);
    expect(seatOf(state, "p1").xp).toBe(0);
  });
  it("not without 3 XP", () => {
    const { state, events } = run(2);
    expect(hits(events)).toBe(1);
    expect(seatOf(state, "p1").xp).toBe(2);
  });
});

describe("Noxian Demolitionist", () => {
  it("when it conquers, may kill a gear with Energy cost no more than its Might", () => {
    const state = makeState({
      cards: [as(body.noxianDemolitionist, "nd"), gearCard("cheap", { cost: { energy: 1, power: {}, anyPower: 0 } }), gearCard("dear", { cost: { energy: 3, power: {}, anyPower: 0 } })],
      permanents: [{ cardId: "nd" }, { cardId: "cheap", controller: "p2" }, { cardId: "dear", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "nd", destination: NORTH });
    let offered: CardId[] = [];
    const done = settle(moved, (options, now) => {
      if (now.pending?.prompt.kind === "chooseTargets") offered = options.flatMap((a) => (a.type === "decide" ? (a.targets ?? []) : []));
      return yes(options) ?? naming("cheap")(options);
    }).state;
    expect(offered).toContain("cheap");
    expect(offered).not.toContain("dear");
    expect(done.permanents.cheap).toBeUndefined();
    expect(done.permanents.dear).toBeDefined();
  });
});

describe("Profiteer", () => {
  const board = () =>
    empoweredOn(
      makeState({
        p1: { hand: ["pr"], legend: "leg", runePool: RICH },
        cards: [as(body.profiteer, "pr"), gearCard("relic"), unit("ally"), unit("leg", { type: "legend" as CardInstance["type"] })],
        permanents: [{ cardId: "relic" }, { cardId: "ally" }],
      }),
      "relic",
    );
  it("may disempower something you control to empower a unit", () => {
    const done = settle(playUnit(board(), "pr"), (o, s) =>
      yes(o) ?? (s.pending?.prompt.kind === "chooseTargets" && s.pending.prompt.index === 0 ? naming("relic")(o) : naming("ally")(o)),
    ).state;
    expect(done.permanents.relic?.empowered).toBeUndefined();
    expect(done.permanents.ally?.empowered).toBe(true);
  });
  it("or a legend", () => {
    const done = settle(playUnit(board(), "pr"), (o, s) =>
      yes(o) ?? (s.pending?.prompt.kind === "chooseTargets" && s.pending.prompt.index === 0 ? naming("relic")(o) : naming("leg")(o)),
    ).state;
    expect(done.permanents.relic?.empowered).toBeUndefined();
    expect(seatOf(done, "p1").legendEmpowered).toBe(true);
  });
});

describe("Repair Specialist", () => {
  const board = (gear: number) =>
    makeState({
      cards: [as(body.repairSpecialist, "rs"), gearCard("g1"), gearCard("g2"), gearCard("theirs")],
      permanents: [{ cardId: "rs", designation: "attacker", location: NORTH }, ...["g1", "g2"].slice(0, gear).map((cardId) => ({ cardId })), { cardId: "theirs", controller: "p2" }],
      battlefields: ["bf-north"],
    });
  it("has [Assault] equal to the number of gear you control", () => {
    expect(keywordsOf(board(2), "rs")).toContain("assault");
    expect(mightOf(board(2), "rs")).toBe(5);
    expect(mightOf(board(1), "rs")).toBe(4);
  });
  it("and none with no gear", () => {
    expect(keywordsOf(board(0), "rs")).not.toContain("assault");
    expect(mightOf(board(0), "rs")).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Cataclysmic Duel", () => {
  it("each player chooses a unit they control; the rest die", () => {
    const state = makeState({
      p1: { hand: ["cd"], runePool: RICH },
      cards: [as(body.cataclysmicDuel, "cd"), ...["a", "b", "c", "d", "e"].map((id) => unit(id))],
      permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c", controller: "p2" }, { cardId: "d", controller: "p2" }, { cardId: "e", controller: "p2" }],
    });
    const done = settle(play(state, "cd"), (o, s) => (s.pending?.player === "p1" ? naming("b")(o) : naming("d")(o))).state;
    expect(Object.keys(done.permanents).sort()).toEqual(["b", "d"]);
  });
  it("a player with one unit keeps it without being asked", () => {
    const state = makeState({
      p1: { hand: ["cd"], runePool: RICH },
      cards: [as(body.cataclysmicDuel, "cd"), unit("a"), unit("c"), unit("d")],
      permanents: [{ cardId: "a" }, { cardId: "c", controller: "p2" }, { cardId: "d", controller: "p2" }],
    });
    const done = settle(play(state, "cd"), naming("c")).state;
    expect(Object.keys(done.permanents).sort()).toEqual(["a", "c"]);
  });
});

describe("Decree of Strength", () => {
  it("the opponent reveals their hand; you choose a Mind card and they recycle it", () => {
    const state = makeState({
      p1: { hand: ["ds"], runePool: RICH },
      p2: { hand: ["thought", "fist"], mainDeck: ["x"] },
      cards: [as(body.decreeOfStrength, "ds"), unit("thought", { type: "spell", domains: ["mind"] }), unit("fist", { domains: ["body"] }), unit("x")],
    });
    const done = settle(play(state, "ds", { targets: ["p2"] })).state;
    expect(seatOf(done, "p2").hand).toEqual(["fist"]);
    expect(seatOf(done, "p2").mainDeck).toEqual(["x", "thought"]);
  });
});

describe("Guttural Roar", () => {
  const board = (empowered: boolean) => {
    const state = makeState({ p1: { hand: ["gr"], runePool: RICH }, cards: [as(body.gutturalRoar, "gr"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] });
    return empowered ? empoweredOn(state, "ally") : state;
  };
  it("+2 Might this turn, or +4 if the unit is Empowered", () => {
    expect(mightOf(settle(play(board(false), "gr", { targets: ["ally"] })).state, "ally")).toBe(4);
    expect(mightOf(settle(play(board(true), "gr", { targets: ["ally"] })).state, "ally")).toBe(6);
  });
});

describe("Wild Claw", () => {
  const cast = () => {
    const state = makeState({
      p1: { hand: ["wc"], mainDeck: ["big", "relic", "zap", "d4", "d5", "d6"], runePool: pool({ energy: 8, power: { body: 1 } }) },
      cards: [
        as(body.wildClaw, "wc"),
        unit("big", { cost: { energy: 6, power: {}, anyPower: 0 }, might: 6 }),
        gearCard("relic", { cost: { energy: 5, power: {}, anyPower: 0 } }),
        unit("zap", { type: "spell" }),
        unit("d4"),
        unit("d5"),
        unit("d6"),
      ],
    });
    let now = play(state, "wc").state;
    for (let i = 0; i < 10 && now.pending === null && now.chain.length > 0 && now.priority !== null; i += 1) {
      now = take(now, { type: "passPriority", playerId: now.priority }).state;
    }
    return now;
  };
  it("offers a unit or gear from the top 5, looked at rather than revealed", () => {
    const now = cast();
    const offered = legalActions(now, "p1").filter((a) => a.type === "decide").flatMap((a) => a.targets ?? []);
    expect(offered).toEqual(expect.arrayContaining(["big", "relic"]));
    expect(offered).not.toContain("zap");
    expect(now.revealed).not.toContain("big");
  });
  it("the banished unit is played for [5] less and enters Empowered; the rest are recycled", () => {
    const chosen = settle({ state: cast(), events: [] }, naming("big")).state;
    expect(seatOf(chosen, "p1").banished).toEqual(["big"]);
    expect(seatOf(chosen, "p1").mainDeck).toEqual(["d6", "relic", "zap", "d4", "d5"]);
    const done = settle(playUnit(chosen, "big", { destination: BASE })).state;
    expect(done.permanents.big?.empowered).toBe(true);
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(0);
  });
  it("a gear works the same way", () => {
    const chosen = settle({ state: cast(), events: [] }, naming("relic")).state;
    const done = settle(playUnit(chosen, "relic", { destination: BASE })).state;
    expect(done.permanents.relic?.empowered).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Hextech Disc", () => {
  it("[Empower] by exhausting it; then disempower it, [1], exhaust: a 3 Might Mech token", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 1 }) }, cards: [as(body.hextechDisc, "hd")], permanents: [{ cardId: "hd" }] });
    const empowered = settle(activate(state, "hd", empowerIndices(state, "hd")[0]!)).state;
    expect(empowered.permanents.hd?.empowered).toBe(true);
    expect(empowered.permanents.hd?.exhausted).toBe(true);
    const readied: GameState = { ...empowered, permanents: { ...empowered.permanents, hd: { ...empowered.permanents.hd!, exhausted: false } } };
    const done = settle(activate(readied, "hd", 1)).state;
    expect(done.permanents.hd?.empowered).toBeUndefined();
    const mechs = unitsNamed(done, "Mech");
    expect(mechs).toHaveLength(1);
    expect(mightOf(done, mechs[0]!.cardId)).toBe(3);
  });
  it("can't make a Mech unless it is Empowered", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 1 }) }, cards: [as(body.hextechDisc, "hd")], permanents: [{ cardId: "hd" }] });
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "hd", abilityIndex: 1 }).ok).toBe(false);
  });
});

describe("Jagged Cutlass", () => {
  const board = () =>
    makeState({
      p1: { hand: ["shove"], runePool: pool({ power: { body: 1 } }) },
      p2: { hand: ["yank"] },
      cards: [
        as(body.jaggedCutlass, "jc"),
        unit("ally", { might: 2 }),
        unit("foe"),
        spellDoing("shove", { op: "moveUnit", targetIndex: 0, to: "base" }, [{ type: "unit" }]),
        spellDoing("yank", { op: "moveUnit", targetIndex: 0, to: "base" }, [{ type: "unit" }]),
      ],
      permanents: [{ cardId: "jc" }, { cardId: "ally", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
  const equipped = () => settle(activate(board(), "jc", 0, ["ally"])).state;
  it("[Equip] [Body]: +2 Might", () => {
    const done = equipped();
    expect(done.permanents.jc?.attachedTo).toBe("ally");
    expect(mightOf(done, "ally")).toBe(4);
  });
  it("its unit can't be moved by enemy spells and abilities", () => {
    const after = execute(equipped(), { op: "moveUnit", targetIndex: 0, to: "base" }, { controller: "p2", sourceId: "yank", targets: ["ally"] }).state;
    expect(after.permanents.ally?.location).toEqual(NORTH);
  });
  it("nor swapped away by an enemy ability", () => {
    const after = execute(equipped(), { op: "swapLocations", targetIndex: 0 }, { controller: "p2", sourceId: "foe", targets: ["ally"] }).state;
    expect(after.permanents.ally?.location).toEqual(NORTH);
    expect(after.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });
  it("but its own controller's may move it", () => {
    const done = settle(play(equipped(), "shove", { targets: ["ally"] })).state;
    expect(done.permanents.ally?.location).toEqual(BASE);
  });
});

describe("Platewyrm Egg", () => {
  it("enters exhausted", () => {
    const state = makeState({ p1: { hand: ["egg"], runePool: RICH }, cards: [as(body.platewyrmEgg, "egg")] });
    expect(settle(playUnit(state, "egg", { destination: BASE })).state.permanents.egg?.exhausted).toBe(true);
  });
  it("exhaust: [Add] [1]; [2] once Empowered", () => {
    const state = makeState({ cards: [as(body.platewyrmEgg, "egg")], permanents: [{ cardId: "egg" }] });
    const energy = (s: GameState) => seatOf(s, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0);
    expect(energy(activate(state, "egg", 2).state)).toBe(1);
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "egg", abilityIndex: 3 }).ok).toBe(false);
    expect(energy(activate(empoweredOn(state, "egg"), "egg", 3).state)).toBe(2);
    expect(applyAction(empoweredOn(state, "egg"), { type: "activateAbility", playerId: "p1", sourceId: "egg", abilityIndex: 2 }).ok).toBe(false);
  });
  it("[Empower] — [1], exhaust", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 1 }) }, cards: [as(body.platewyrmEgg, "egg")], permanents: [{ cardId: "egg" }] });
    const done = settle(activate(state, "egg", empowerIndices(state, "egg")[0]!)).state;
    expect(done.permanents.egg?.empowered).toBe(true);
    expect(done.permanents.egg?.exhausted).toBe(true);
  });
});

describe("Tools of Empire", () => {
  const board = (empowered: boolean) => {
    const state = makeState({ p1: { runePool: pool({ energy: 2 }) }, cards: [as(body.toolsOfEmpire, "toe"), unit("ally", { might: 2 })], permanents: [{ cardId: "toe" }, { cardId: "ally" }] });
    return empowered ? empoweredOn(state, "toe") : state;
  };
  it("exhaust: +2 Might this turn; +4 once Empowered", () => {
    expect(mightOf(settle(activate(board(false), "toe", 1, ["ally"])).state, "ally")).toBe(4);
    expect(mightOf(settle(activate(board(true), "toe", 1, ["ally"])).state, "ally")).toBe(6);
  });
  it("[Empower] [2]", () => {
    const state = board(false);
    expect(settle(activate(state, "toe", empowerIndices(state, "toe")[0]!)).state.permanents.toe?.empowered).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["body-ven"] ?? [])].sort());
  });
});
