import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { Effect } from "../src/abilities.js";
import type { GameEvent } from "../src/events.js";
import { totalCostOf } from "../src/costing.js";
import { abilitiesOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as mind from "../src/decks/mind-ven.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { mind: 9, body: 9 }, universalPower: 9 });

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
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
/** Say yes to "you may", then name each of `ids` as it is asked for. */
const yesThen = (...ids: CardId[]) => (options: Action[]) => yes(options) ?? ids.map((id) => naming(id)(options)).find((a) => a !== undefined);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const empowerIndex = (state: GameState, id: CardId): number =>
  abilitiesOf(state, id).findIndex((a) => a.kind === "activated" && a.effect.op === "empowerSelf");
const withEmpowered = (state: GameState, id: CardId): GameState => ({
  ...state,
  permanents: { ...state.permanents, [id]: { ...state.permanents[id]!, empowered: true } },
});
const runesOf = (count: number) => Array.from({ length: count }, (_, i) => `r${i}`);
const endTurnOf = (state: GameState, playerId: "p1" | "p2") => take(state, { type: "endTurn", playerId });

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

describe("Applied Researchers", () => {
  const priced = (empowered: boolean, spellCost: Parameters<typeof cost>[0]) => {
    const base = makeState({
      p1: { hand: ["zap"], runePool: pool({ energy: 3 }) },
      cards: [as(mind.appliedResearchers, "ar"), unit("zap", { type: "spell", cost: cost(spellCost) })],
      permanents: [{ cardId: "ar" }],
    });
    return totalCostOf(empowered ? withEmpowered(base, "ar") : base, "p1", "zap");
  };
  it("[Empower] [3]", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 3 }) }, cards: [as(mind.appliedResearchers, "ar")], permanents: [{ cardId: "ar" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ar", abilityIndex: empowerIndex(state, "ar") })).state;
    expect(done.permanents.ar?.empowered).toBe(true);
  });
  it("empowered: your spells cost [1][A] less; the [A] comes off Domain Power", () => {
    expect(priced(false, { energy: 3, power: { mind: 1 } })).toEqual({ energy: 3, power: { mind: 1 }, anyPower: 0 });
    expect(priced(true, { energy: 3, power: { mind: 1 } })).toEqual({ energy: 2, power: { mind: 0 }, anyPower: 0 });
    expect(priced(true, { energy: 3, anyPower: 1 })).toEqual({ energy: 2, power: {}, anyPower: 0 });
  });
  it("your spells only: not your units or gear, not an opponent's spells", () => {
    const base = withEmpowered(
      makeState({
        p1: { hand: ["body", "tool"] },
        p2: { hand: ["theirs"] },
        cards: [
          as(mind.appliedResearchers, "ar"),
          unit("body", { cost: cost({ energy: 3, power: { mind: 1 } }) }),
          gear("tool", { cost: cost({ energy: 3, power: { mind: 1 } }) }),
          unit("theirs", { type: "spell", cost: cost({ energy: 3, power: { mind: 1 } }) }),
        ],
        permanents: [{ cardId: "ar" }],
      }),
      "ar",
    );
    const full = { energy: 3, power: { mind: 1 }, anyPower: 0 };
    expect(totalCostOf(base, "p1", "body")).toEqual(full);
    expect(totalCostOf(base, "p1", "tool")).toEqual(full);
    expect(totalCostOf(base, "p2", "theirs")).toEqual(full);
  });
  it("to a minimum of [1], which never raises a cheaper spell", () => {
    expect(priced(true, { energy: 1 }).energy).toBe(1);
    expect(priced(true, { energy: 0 }).energy).toBe(0);
  });
});

describe("Covert Informant", () => {
  const moving = (empowered: boolean) => {
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [as(mind.covertInformant, "ci"), unit("d1")],
      permanents: [{ cardId: "ci" }],
      battlefields: ["bf-north"],
    });
    return settle(take(empowered ? withEmpowered(base, "ci") : base, { type: "standardMove", playerId: "p1", cardId: "ci", destination: NORTH })).state;
  };
  it("[Empower] [3]", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 3 }) }, cards: [as(mind.covertInformant, "ci")], permanents: [{ cardId: "ci" }] });
    expect(settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ci", abilityIndex: empowerIndex(state, "ci") })).state.permanents.ci?.empowered).toBe(true);
  });
  it("empowered: when I move, draw 1", () => {
    expect(seatOf(moving(true), "p1").hand).toEqual(["d1"]);
    expect(seatOf(moving(false), "p1").hand).toEqual([]);
  });
});

describe("Grumpy Rockbear", () => {
  it("[Empower] [12], [1] less per rune; empowered: [Deflect] and [Shield 3]", () => {
    const board = (runes: number) =>
      makeState({ p1: { runes: runesOf(runes), runePool: pool({ energy: 3 }) }, cards: [as(mind.grumpyRockbear, "gr")], permanents: [{ cardId: "gr", location: NORTH, designation: "defender" }], battlefields: ["bf-north"] });
    expect(applyAction(board(8), { type: "activateAbility", playerId: "p1", sourceId: "gr", abilityIndex: empowerIndex(board(8), "gr") }).ok).toBe(false);
    expect(mightOf(board(9), "gr")).toBe(4);
    const done = settle(take(board(9), { type: "activateAbility", playerId: "p1", sourceId: "gr", abilityIndex: empowerIndex(board(9), "gr") })).state;
    expect(done.permanents.gr?.empowered).toBe(true);
    expect(keywordsOf(done, "gr")).toContain("deflect");
    expect(mightOf(done, "gr")).toBe(7);
  });
});

describe("Hextech Formula", () => {
  it("enters exhausted", () => {
    const state = makeState({ p1: { hand: ["hf"], runePool: RICH }, cards: [as(mind.hextechFormula, "hf")] });
    expect(settle(playUnit(state, "hf")).state.permanents.hf?.exhausted).toBe(true);
  });
  it("exhaust: empowers another gear", () => {
    const state = makeState({ cards: [as(mind.hextechFormula, "hf"), gear("relic")], permanents: [{ cardId: "hf" }, { cardId: "relic" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "hf", abilityIndex: 1, targets: ["relic"] })).state;
    expect(done.permanents.relic?.empowered).toBe(true);
    expect(done.permanents.hf?.exhausted).toBe(true);
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "hf", abilityIndex: 1, targets: ["hf"] }).ok).toBe(false);
  });
});

describe("Questionable Tome", () => {
  it("[Empower] by exhausting it; then disempower, [1], exhaust: draw 1", () => {
    const state = makeState({ p1: { mainDeck: ["d1"], runePool: pool({ energy: 1 }) }, cards: [as(mind.questionableTome, "qt"), unit("d1")], permanents: [{ cardId: "qt" }] });
    // Not empowered, so the draw cannot be paid for.
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "qt", abilityIndex: 1 }).ok).toBe(false);
    const empowered = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "qt", abilityIndex: empowerIndex(state, "qt") })).state;
    expect(empowered.permanents.qt?.empowered).toBe(true);
    expect(empowered.permanents.qt?.exhausted).toBe(true);
    const readied: GameState = { ...empowered, permanents: { ...empowered.permanents, qt: { ...empowered.permanents.qt!, exhausted: false } } };
    const done = settle(take(readied, { type: "activateAbility", playerId: "p1", sourceId: "qt", abilityIndex: 1 })).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(done.permanents.qt?.empowered).toBeUndefined();
  });
});

describe("Shock Blast", () => {
  const board = (empowered: boolean) => {
    const base = makeState({
      p1: { hand: ["sb"], runePool: pool({ energy: 1, power: { mind: 1 } }) },
      cards: [as(mind.shockBlast, "sb"), gear("relic"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "relic" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return empowered ? withEmpowered(base, "relic") : base;
  };
  it("costs [2] less if you control something empowered", () => {
    expect(totalCostOf(board(false), "p1", "sb").energy).toBe(3);
    expect(totalCostOf(board(true), "p1", "sb").energy).toBe(1);
    expect(applyAction(board(false), { type: "playSpell", playerId: "p1", cardId: "sb", targets: ["foe"] }).ok).toBe(false);
  });
  it("deals 4 to a unit at a battlefield, not one at a base", () => {
    expect(settle(play(board(true), "sb", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(4);
    const base = board(true);
    const withIdler: GameState = {
      ...base,
      cards: { ...base.cards, idler: unit("idler") },
      permanents: { ...base.permanents, idler: { cardId: "idler", controller: "p2", exhausted: false, location: { kind: "base", player: "p2" }, damage: 0 } },
    };
    expect(applyAction(withIdler, { type: "playSpell", playerId: "p1", cardId: "sb", targets: ["idler"] }).ok).toBe(false);
  });
  it("an Empowered Legend is something Empowered; an opponent's Empowered gear is not mine", () => {
    const plain = board(false);
    const legend: GameState = { ...plain, players: { ...plain.players, p1: { ...plain.players.p1!, legendEmpowered: true } } };
    expect(totalCostOf(legend, "p1", "sb").energy).toBe(1);
    const theirs: GameState = { ...board(true), permanents: { ...board(true).permanents, relic: { ...board(true).permanents.relic!, controller: "p2" } } };
    expect(totalCostOf(theirs, "p1", "sb").energy).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Gear matters.
// ---------------------------------------------------------------------------

describe("Jayce, Brilliant Inventor", () => {
  it("when you play me, may ready something else that's exhausted", () => {
    const state = makeState({
      p1: { hand: ["jayce"], runePool: RICH },
      cards: [as(mind.jayceBrilliantInventor, "jayce"), unit("tired")],
      permanents: [{ cardId: "tired", exhausted: true }],
    });
    const done = settle(playUnit(state, "jayce"), yesThen("tired")).state;
    expect(done.permanents.tired?.exhausted).toBe(false);
    // I enter exhausted myself, and "besides me" leaves me so.
    expect(done.permanents.jayce?.exhausted).toBe(true);
  });
  const withJayce = () => {
    const base = makeState({
      p1: { hand: ["jayce"], runes: ["r1", "r2", "r3"], legend: "leg", legendExhausted: true, runePool: RICH },
      p2: { runes: ["e1"], legend: "theirs", legendExhausted: true },
      cards: [
        as(mind.jayceBrilliantInventor, "jayce"),
        unit("leg", { type: "legend" }),
        unit("theirs", { type: "legend" }),
        ...["r1", "r2", "e1"].map((id) => runeCard(id, "mind")),
        runeCard("r3", "body"),
      ],
    });
    const rune = (id: string, domain: "mind" | "body", exhausted: boolean) => ({ [id]: { cardId: id, domain, exhausted } });
    return { ...base, runes: { ...rune("r1", "mind", true), ...rune("r2", "mind", true), ...rune("r3", "body", false), ...rune("e1", "mind", true) } };
  };
  it("something is a rune too: an exhausted one is readied", () => {
    const named: string[] = [];
    const done = settle(playUnit(withJayce(), "jayce"), (options) => {
      named.push(...options.flatMap((a) => (a.type === "decide" ? (a.targets ?? []) : [])));
      return yesThen("r1")(options);
    });
    // One exhausted rune per player and Domain; a ready one is not offered; nor am I.
    expect(named).toContain("r1");
    expect(named).not.toContain("r2");
    expect(named).not.toContain("r3");
    expect(named).toContain("e1");
    expect(named).not.toContain("jayce");
    expect(done.state.runes.r1?.exhausted).toBe(false);
    expect(done.state.runes.r2?.exhausted).toBe(true);
    expect(done.events.some((e) => e.type === "objectReadied" && e.cardId === "r1")).toBe(true);
  });
  it("something is a Legend too, either player's, if it is exhausted", () => {
    const mine = settle(playUnit(withJayce(), "jayce"), yesThen("leg")).state;
    expect(seatOf(mine, "p1").legendExhausted).toBe(false);
    expect(seatOf(mine, "p2").legendExhausted).toBe(true);
    const theirs = settle(playUnit(withJayce(), "jayce"), yesThen("theirs")).state;
    expect(seatOf(theirs, "p2").legendExhausted).toBe(false);
    const ready = withJayce();
    const rested: GameState = { ...ready, players: { ...ready.players, p1: { ...ready.players.p1!, legendExhausted: false } } };
    const named: string[] = [];
    settle(playUnit(rested, "jayce"), (options) => {
      named.push(...options.flatMap((a) => (a.type === "decide" ? (a.targets ?? []) : [])));
      return yesThen("theirs")(options);
    });
    expect(named).toContain("theirs");
    expect(named).not.toContain("leg");
  });
  it("declining readies nothing", () => {
    const done = settle(playUnit(withJayce(), "jayce"), no).state;
    expect(done.runes.r1?.exhausted).toBe(true);
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
  });
  it("a gear token is not a non-token gear", () => {
    const state = makeState({
      p1: { hand: ["tok"], runePool: RICH },
      cards: [as(mind.jayceBrilliantInventor, "jayce"), gear("tok", { isToken: true }), unit("tired")],
      permanents: [{ cardId: "jayce" }, { cardId: "tired", exhausted: true }],
    });
    const done = settle(playUnit(state, "tok"), yesThen("tired"));
    expect(done.state.permanents.tired?.exhausted).toBe(true);
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "jayce")).toBe(false);
  });
  it("the first time you play a non-token gear each turn, may ready something", () => {
    const state = makeState({
      p1: { hand: ["g1", "g2"], runePool: RICH },
      cards: [as(mind.jayceBrilliantInventor, "jayce"), gear("g1"), gear("g2"), unit("tired")],
      permanents: [{ cardId: "jayce" }, { cardId: "tired", exhausted: true }],
    });
    const first = settle(playUnit(state, "g1"), yesThen("tired")).state;
    expect(first.permanents.tired?.exhausted).toBe(false);
    const tiredAgain: GameState = { ...first, permanents: { ...first.permanents, tired: { ...first.permanents.tired!, exhausted: true } } };
    const second = settle(playUnit(tiredAgain, "g2"), yesThen("tired"));
    expect(second.state.permanents.tired?.exhausted).toBe(true);
    expect(second.events.some((e) => e.type === "abilityTriggered" && e.cardId === "jayce")).toBe(false);
  });
});

describe("Jayce, Man of Progress", () => {
  const board = () =>
    makeState({
      p1: { hand: ["jayce", "big", "huge"], runePool: pool({ energy: 4 }) },
      cards: [
        as(mind.jayceManOfProgress, "jayce"),
        gear("old"),
        gear("big", { cost: cost({ energy: 7 }) }),
        gear("huge", { cost: cost({ energy: 8 }) }),
      ],
      permanents: [{ cardId: "old" }],
    });
  it("may kill a friendly gear; then a gear costing [7] or less plays from hand ignoring its Energy", () => {
    const done = settle(playUnit(board(), "jayce"), yesThen("old")).state;
    expect(done.permanents.old).toBeUndefined();
    // The ordinary play is still unaffordable; the granted one is offered.
    expect(applyAction(done, { type: "playUnitFromHand", playerId: "p1", cardId: "big" }).ok).toBe(false);
    const offered = legalActions(done, "p1").filter((a) => a.type === "playUnitFromHand" && a.cardId === "big" && a.playFrom === 1);
    expect(offered.length).toBeGreaterThan(0);
    const played = settle(playUnit(done, "big", { playFrom: 1 })).state;
    expect(played.permanents.big).toBeDefined();
    // One gear: the permission is spent.
    expect(played.modifiers.some((m) => m.modification.op === "playFromHand")).toBe(false);
    // An [8] gear was never eligible.
    expect(legalActions(done, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "huge")).toBe(false);
  });
  it("ignores the Energy cost only: Power is still paid", () => {
    const base = board();
    const state: GameState = { ...base, cards: { ...base.cards, big: gear("big", { cost: cost({ energy: 7, power: { mind: 1 } }) }) } };
    const done = settle(playUnit(state, "jayce"), yesThen("old")).state;
    expect(legalActions(done, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "big")).toBe(false);
    const funded: GameState = { ...done, players: { ...done.players, p1: { ...done.players.p1!, runePool: pool({ power: { mind: 1 } }) } } };
    const played = settle(playUnit(funded, "big", { playFrom: 1 })).state;
    expect(played.permanents.big).toBeDefined();
    expect(seatOf(played, "p1").runePool.buckets.reduce((sum, b) => sum + (b.power.mind ?? 0), 0)).toBe(0);
  });
  it("declining kills nothing and grants nothing", () => {
    const done = settle(playUnit(board(), "jayce"), no).state;
    expect(done.permanents.old).toBeDefined();
    expect(done.modifiers.some((m) => m.modification.op === "playFromHand")).toBe(false);
  });
  it("the permission lapses at end of turn", () => {
    const done = settle(playUnit(board(), "jayce"), yesThen("old")).state;
    const next = settle(endTurnOf(done, "p1")).state;
    expect(next.modifiers.some((m) => m.modification.op === "playFromHand")).toBe(false);
  });
});

describe("Patched Porobot", () => {
  const playing = (gears: number) => {
    const ids = Array.from({ length: gears }, (_, i) => `g${i}`);
    const state = makeState({
      p1: { hand: ["pp"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(mind.patchedPorobot, "pp"), unit("d1"), ...ids.map((id) => gear(id))],
      permanents: ids.map((cardId) => ({ cardId })),
    });
    return settle(playUnit(state, "pp")).state;
  };
  it("with 3 or more other gear, draws 1 when played", () => {
    expect(seatOf(playing(3), "p1").hand).toEqual(["d1"]);
    expect(seatOf(playing(2), "p1").hand).toEqual([]);
  });
  it("enters exhausted", () => expect(playing(0).permanents.pp?.exhausted).toBe(true));
});

describe("Plaza Guardian", () => {
  it("costs [1] less for each gear you control, and has [Deflect]", () => {
    const state = makeState({
      p1: { hand: ["pg"] },
      cards: [as(mind.plazaGuardian, "pg"), gear("g1"), gear("g2"), gear("g3"), gear("theirs")],
      permanents: [{ cardId: "g1" }, { cardId: "g2" }, { cardId: "g3" }, { cardId: "theirs", controller: "p2" }],
    });
    expect(totalCostOf(state, "p1", "pg").energy).toBe(7);
    expect(mind.plazaGuardian.keywords).toContain("deflect");
  });
});

describe("Sky Cruiser", () => {
  const board = (hand: string[]) =>
    makeState({
      p1: { hand, runePool: pool({ energy: 1 }) },
      cards: [as(mind.skyCruiser, "sc"), gear("spare"), unit("notGear"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "sc" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("discard a gear, [1], exhaust: deal 4 to a unit at a battlefield", () => {
    const done = settle(take(board(["spare"]), { type: "activateAbility", playerId: "p1", sourceId: "sc", abilityIndex: 0, targets: ["foe"], costChoices: [["spare"]] })).state;
    expect(done.permanents.foe?.damage).toBe(4);
    expect(seatOf(done, "p1").trash).toEqual(["spare"]);
    expect(done.permanents.sc?.exhausted).toBe(true);
  });
  it("only a gear pays the discard", () => {
    expect(applyAction(board(["notGear"]), { type: "activateAbility", playerId: "p1", sourceId: "sc", abilityIndex: 0, targets: ["foe"], costChoices: [["notGear"]] }).ok).toBe(false);
  });
});

describe("Bottled Constellation", () => {
  const board = (allies: number) => {
    const ids = Array.from({ length: allies }, (_, i) => `a${i}`);
    const base = makeState({
      p1: { mainDeck: ["d1", "d2", "d3"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(mind.bottledConstellation, "bc"), unit("d1"), unit("d2"), unit("d3"), unit("e1"), unit("e2"), ...ids.map((id) => unit(id))],
      permanents: [{ cardId: "bc" }, ...ids.map((cardId) => ({ cardId }))],
    });
    // p2 ends their turn; p1's Main Phase opens with the ability's offer.
    return { ...base, turn: { player: "p2" as const, phase: "main" as const, number: 4 } };
  };
  it("at the start of your Main Phase, may kill 3 other friendly units to score 1", () => {
    const done = settle(endTurnOf(board(4), "p2"), yesThen("a0", "a1", "a2")).state;
    expect(seatOf(done, "p1").points).toBe(1);
    expect(["a0", "a1", "a2"].every((id) => done.permanents[id] === undefined)).toBe(true);
    expect(done.permanents.a3).toBeDefined();
    expect(done.permanents.bc).toBeDefined();
  });
  it("three different ones: with only two others there is nothing to score, and nothing dies", () => {
    const done = settle(endTurnOf(board(2), "p2"), yesThen("a0", "a1")).state;
    expect(seatOf(done, "p1").points).toBe(0);
    expect(done.permanents.a0).toBeDefined();
    expect(done.permanents.a1).toBeDefined();
  });
  it("units and/or gear: two gear and a unit pay it; never itself or an enemy unit", () => {
    const base = board(1);
    const mixed: GameState = {
      ...base,
      cards: { ...base.cards, g1: gear("g1"), g2: gear("g2"), foe: unit("foe") },
      permanents: {
        ...base.permanents,
        g1: { cardId: "g1", controller: "p1", exhausted: false, location: BASE, damage: 0 },
        g2: { cardId: "g2", controller: "p1", exhausted: false, location: BASE, damage: 0 },
        foe: { cardId: "foe", controller: "p2", exhausted: false, location: { kind: "base", player: "p2" }, damage: 0 },
      },
    };
    const named: string[] = [];
    const done = settle(endTurnOf(mixed, "p2"), (options) => {
      named.push(...options.flatMap((a) => (a.type === "decide" ? (a.targets ?? []) : [])));
      return yesThen("g1", "g2", "a0")(options);
    }).state;
    expect(named).not.toContain("bc");
    expect(named).not.toContain("foe");
    expect(seatOf(done, "p1").points).toBe(1);
    expect(["g1", "g2", "a0"].every((id) => done.permanents[id] === undefined)).toBe(true);
  });
  it("you may: declining kills nothing and scores nothing", () => {
    const done = settle(endTurnOf(board(4), "p2"), no).state;
    expect(seatOf(done, "p1").points).toBe(0);
    expect(done.permanents.a0).toBeDefined();
  });
  it("only at the start of your own Main Phase", () => {
    const base = board(4);
    const theirs = settle(endTurnOf({ ...base, turn: { player: "p1", phase: "main", number: 5 } }, "p1"), yesThen("a0", "a1", "a2"));
    expect(theirs.events.some((e) => e.type === "abilityTriggered" && e.cardId === "bc")).toBe(false);
    expect(seatOf(theirs.state, "p1").points).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Ahri, Inquisitive", () => {
  it("when I attack, an enemy unit here gets -2 [M] this turn", () => {
    const state = makeState({
      cards: [as(mind.ahriInquisitive, "ahri"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "ahri" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ahri", destination: NORTH }), naming("foe")).state;
    expect(mightOf(done, "foe")).toBe(7);
  });
  it("when I defend, the same, to a minimum of 1 [M]", () => {
    const base = makeState({
      cards: [as(mind.ahriInquisitive, "ahri"), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ahri", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const result = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "foe", destination: NORTH }), naming("foe"));
    // The foe dies in the combat that follows, and R124.1 ends what was
    // tracked on it, so the amount is read off the event rather than a
    // modifier left behind.
    const lowered = result.events.find((e) => e.type === "mightModified" && e.cardId === "foe");
    expect(lowered).toMatchObject({ amount: -1 });
    expect(result.events.some((e) => e.type === "abilityTriggered" && e.cardId === "ahri")).toBe(true);
  });
});

describe("Cloud Drake", () => {
  it("draws 1 when played", () => {
    const state = makeState({ p1: { hand: ["cd"], mainDeck: ["d1"], runePool: RICH }, cards: [as(mind.cloudDrake, "cd"), unit("d1")] });
    expect(seatOf(settle(playUnit(state, "cd")).state, "p1").hand).toEqual(["d1"]);
  });
});

describe("Nasus, Guardian of Knowledge", () => {
  const board = (foeAt: Location) =>
    makeState({
      p1: { hand: ["slay", "slay2"], runeDeck: ["r1", "r2"] },
      cards: [
        as(mind.nasusGuardianOfKnowledge, "nasus"),
        spellDoing("slay", kill(0), [{ type: "unit" }]),
        spellDoing("slay2", kill(0), [{ type: "unit" }]),
        unit("foe"),
        unit("foe2"),
        runeCard("r1", "mind"),
        runeCard("r2", "mind"),
      ],
      permanents: [{ cardId: "nasus", location: NORTH }, { cardId: "foe", controller: "p2", location: foeAt }, { cardId: "foe2", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
  it("once each turn, when an enemy unit here dies, channels 1 rune exhausted", () => {
    const once = settle(play(board(NORTH), "slay", { targets: ["foe"] })).state;
    expect(seatOf(once, "p1").runes).toEqual(["r1"]);
    expect(once.runes.r1?.exhausted).toBe(true);
    const twice = settle(play(once, "slay2", { targets: ["foe2"] })).state;
    expect(seatOf(twice, "p1").runes).toEqual(["r1"]);
  });
  it("not for an enemy unit dying elsewhere", () => {
    const done = settle(play(board({ kind: "base", player: "p2" }), "slay", { targets: ["foe"] })).state;
    expect(seatOf(done, "p1").runes).toEqual([]);
  });
});

describe("Otterpus", () => {
  /** p2 ends turn `number`; p1's next turn opens holding bf-north. */
  const holdOn = (number: number) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2", "d3"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(mind.otterpus, "otter"), unit("d1"), unit("d2"), unit("d3"), unit("e1"), unit("e2"), unit("guard")],
      // Either player's Otterpus: "a player".
      permanents: [{ cardId: "otter", controller: "p2" }, { cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    return settle(endTurnOf({ ...base, turn: { player: "p2", phase: "main", number } }, "p2")).state;
  };
  it("a point from holding in a player's first or second turn is a draw instead", () => {
    // Turn 3 is p1's second.
    const done = holdOn(2);
    expect(seatOf(done, "p1").points).toBe(0);
    // One for the Draw Phase, one for the hold.
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
  });
  it("from their third turn on, the point is scored", () => {
    const done = holdOn(4);
    expect(seatOf(done, "p1").points).toBe(1);
  });
  const conquerOn = (number: number) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [as(mind.otterpus, "otter"), unit("d1"), unit("d2"), unit("runner")],
      permanents: [{ cardId: "otter" }, { cardId: "runner" }],
      battlefields: ["bf-north"],
    });
    const state: GameState = { ...base, turn: { player: "p1", phase: "main", number } };
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "runner", destination: NORTH })).state;
  };
  it("a point from conquering is replaced the same way, its controller's included", () => {
    const early = conquerOn(3);
    expect(seatOf(early, "p1").points).toBe(0);
    expect(seatOf(early, "p1").hand).toEqual(["d1"]);
    // The battlefield is still conquered: only the point is replaced.
    expect(early.battlefields["bf-north"]?.controller).toBe("p1");
    const late = conquerOn(5);
    expect(seatOf(late, "p1").points).toBe(1);
    expect(seatOf(late, "p1").hand).toEqual([]);
  });
});

describe("Swain, Visionary", () => {
  const conquering = (played: string[]) => {
    const base = makeState({
      cards: [as(mind.swainVisionary, "swain"), unit("u"), gear("g"), unit("s", { type: "spell" }), gear("tok", { isToken: true })],
      permanents: [{ cardId: "swain" }],
      battlefields: ["bf-north"],
    });
    const state: GameState = { ...base, turn: { player: "p1", phase: "main", number: 5 }, playedThisTurn: { p1: played, p2: [] } };
    return seatOf(settle(take(state, { type: "standardMove", playerId: "p1", cardId: "swain", destination: NORTH })).state, "p1").points;
  };
  it("has [Vision]", () => expect(mind.swainVisionary.keywords).toContain("vision"));
  it("when I conquer, having played a non-token unit, a non-token gear and a spell, score 1", () => {
    // One for the conquer either way.
    expect(conquering(["u", "g", "s"])).toBe(2);
    expect(conquering(["u", "g"])).toBe(1);
    expect(conquering(["u", "tok", "s"])).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Clairvoyance", () => {
  it("[Predict 5], then draw 2", () => {
    const deck = ["d1", "d2", "d3", "d4", "d5", "d6"];
    const state = makeState({ p1: { hand: ["cv"], mainDeck: deck, runePool: RICH }, cards: [as(mind.clairvoyance, "cv"), ...deck.map((id) => unit(id))] });
    let looked: string[] = [];
    const result = settle(play(state, "cv"), (options, at) => {
      if (at.pending?.prompt.kind !== "predict") return undefined;
      looked = [...at.pending.prompt.legal];
      // Recycle exactly the top card.
      return options.find((a) => a.type === "decide" && a.targets?.length === 1 && a.targets[0] === "d1");
    });
    expect(looked).toEqual(["d1", "d2", "d3", "d4", "d5"]);
    // d1 went to the bottom, so the two drawn are the next two.
    expect(seatOf(result.state, "p1").hand).toEqual(["d2", "d3"]);
    expect(seatOf(result.state, "p1").mainDeck).toEqual(["d4", "d5", "d6", "d1"]);
    expect(result.events.some((e) => e.type === "spellResolved" && e.cardId === "cv")).toBe(true);
  });
  it("is a [Reaction]: playable on an opponent's turn in answer to their spell", () => {
    expect(mind.clairvoyance.keywords).toContain("reaction");
    const deck = ["d1", "d2", "d3"];
    const base = makeState({
      p1: { hand: ["cv"], mainDeck: deck, runePool: RICH },
      p2: { hand: ["bolt"], runePool: RICH },
      cards: [as(mind.clairvoyance, "cv"), spellDoing("bolt", kill(0), [{ type: "unit" }]), unit("mine"), ...deck.map((id) => unit(id))],
      permanents: [{ cardId: "mine" }],
    });
    const theirTurn: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const cast = take(theirTurn, { type: "playSpell", playerId: "p2", cardId: "bolt", targets: ["mine"] }).state;
    const answering = cast.priority === "p2" ? take(cast, { type: "passPriority", playerId: "p2" }).state : cast;
    expect(answering.chain).toHaveLength(1);
    expect(legalActions(answering, "p1").some((a) => a.type === "playSpell" && a.cardId === "cv")).toBe(true);
  });
});

describe("Decree of Insight", () => {
  const board = () =>
    makeState({
      p1: { hand: ["doi"], runePool: pool({ energy: 1 }) },
      cards: [
        as(mind.decreeOfInsight, "doi"),
        unit("brute", { might: 9, domains: ["body"], keywords: ["deflect"] }),
        unit("sage", { might: 9, domains: ["mind"] }),
      ],
      permanents: [{ cardId: "brute", controller: "p2" }, { cardId: "sage", controller: "p2" }],
    });
  it("ignores [Deflect] while paying, and gives an enemy Body unit -5 [M] this turn", () => {
    expect(totalCostOf(board(), "p1", "doi", { targets: ["brute"] })).toEqual({ energy: 1, power: {}, anyPower: 0 });
    expect(mightOf(settle(play(board(), "doi", { targets: ["brute"] })).state, "brute")).toBe(4);
  });
  it("only a Body unit", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "doi", targets: ["sage"] }).ok).toBe(false);
  });
});

describe("Iterative Design", () => {
  const mechs = (state: GameState) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === "Mech");
  it("plays a 3 [M] Mech unit token", () => {
    const state = makeState({ p1: { hand: ["id"], runePool: RICH }, cards: [as(mind.iterativeDesign, "id")] });
    const done = settle(play(state, "id")).state;
    expect(mechs(done)).toHaveLength(1);
    expect(mightOf(done, mechs(done)[0]!.cardId)).toBe(3);
  });
  it("names no place: the Mech goes to my base or a battlefield I control, my choice", () => {
    const state = makeState({ p1: { hand: ["id"], runePool: RICH }, cards: [as(mind.iterativeDesign, "id"), unit("holder")], permanents: [{ cardId: "holder", location: NORTH }], battlefields: [["bf-north", "p1"]] });
    const there = settle(play(state, "id"), naming("bf-north")).state;
    expect(mechs(there)[0]!.location).toEqual(NORTH);
    const home = settle(play(state, "id"), naming("p1")).state;
    expect(mechs(home)[0]!.location).toEqual(BASE);
    // Played, so it enters exhausted (R185.2.d).
    expect(mechs(home)[0]!.exhausted).toBe(true);
  });
  it("[Flow] [2][Mind]: from the trash, then banished", () => {
    const state = makeState({ p1: { trash: ["id"], runePool: pool({ energy: 2, power: { mind: 1 } }) }, cards: [as(mind.iterativeDesign, "id")] });
    const done = settle(play(state, "id")).state;
    expect(mechs(done)).toHaveLength(1);
    expect(seatOf(done, "p1").banished).toEqual(["id"]);
  });
});

describe("Mesmerize", () => {
  const board = () =>
    makeState({
      p1: { hand: ["mz"], runePool: RICH },
      cards: [as(mind.mesmerize, "mz"), unit("ally"), unit("foe", { might: 5 })],
      permanents: [{ cardId: "ally", location: BASE }, { cardId: "foe", controller: "p2" }],
    });
  it("returns a friendly unit to its owner's hand", () => {
    const done = settle(play(board(), "mz", { targets: ["ally"], modes: [0] })).state;
    expect(seatOf(done, "p1").hand).toEqual(["ally"]);
  });
  it("or gives an enemy unit -2 [M] this turn", () => {
    expect(mightOf(settle(play(board(), "mz", { targets: ["foe"], modes: [1] })).state, "foe")).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["mind-ven"] ?? [])].sort());
  });
});
