import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { abilitiesOf, mightOf } from "../src/layers.js";
import { activated, createToken, dealDamage, draw, kill } from "../src/builders.js";
import type { Effect } from "../src/abilities.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as mind from "../src/decks/mind-ogn.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { mind: 9 }, universalPower: 9 });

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
  stopWhen: (state: GameState) => boolean = () => false,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 80; guard += 1) {
    if (stopWhen(state)) break;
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
const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra });
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const slayer = (id = "slay") => spellDoing(id, kill(0), [{ type: "unit" }]);
/** p2's turn, ready to hand the next one to p1 with `endTurn`. */
const theirTurn = (state: GameState): GameState => ({ ...state, turn: { player: "p2", phase: "main", number: 2 } });
const energy = (state: GameState, player: "p1" | "p2" = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, bucket) => sum + bucket.energy, 0);

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Mega-Mech", () => {
  it("is an 8-Might Mech", () => {
    const state = makeState({ cards: [as(mind.megaMech, "mm")], permanents: [{ cardId: "mm" }] });
    expect(mightOf(state, "mm")).toBe(8);
    expect(mind.megaMech.tags).toContain("Mech");
  });
});

describe("Ava Achiever", () => {
  const attack = (payable: boolean) => {
    const state = makeState({
      p1: { hand: ["hu", "plain"], runePool: payable ? pool({ power: { mind: 1 } }) : pool() },
      cards: [
        as(mind.avaAchiever, "ava"),
        unit("hu", { keywords: ["hidden"], cost: { energy: 5, power: { mind: 1 }, anyPower: 0 }, might: 2 }),
        unit("plain", { might: 2 }),
        unit("foe", { might: 9 }),
      ],
      permanents: [{ cardId: "ava" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const offered = (s: GameState) =>
      s.pending === null &&
      s.chain.length === 0 &&
      legalActions(s, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "hu" && (a.playFrom ?? 0) > 0);
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ava", destination: NORTH }), yes, offered);
  };

  it("when she attacks, pay [Mind] to play a [Hidden] card from hand here, ignoring its cost", () => {
    const mid = attack(true).state;
    const free = legalActions(mid, "p1").find(
      (a): a is Extract<Action, { type: "playUnitFromHand" }> => a.type === "playUnitFromHand" && a.cardId === "hu" && (a.playFrom ?? 0) > 0,
    );
    expect(free?.destination).toEqual(NORTH);
    // Only the card with [Hidden] is offered the free play.
    expect(legalActions(mid, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "plain")).toBe(false);
    const done = take(mid, free!).state;
    expect(done.permanents.hu?.location).toEqual(NORTH);
    expect(seatOf(done, "p1").hand).toEqual(["plain"]);
  });

  it("without [Mind] to pay, nothing is granted", () => {
    const done = attack(false).state;
    expect(done.modifiers.some((m) => m.modification.op === "playFromHand")).toBe(false);
  });
});

describe("Dr. Mundo, Expert", () => {
  it("has +1 Might per card in your trash", () => {
    const state = makeState({ p1: { trash: ["a", "b", "c"] }, cards: [as(mind.drMundoExpert, "mundo"), unit("a"), unit("b"), unit("c")], permanents: [{ cardId: "mundo" }] });
    expect(mightOf(state, "mundo")).toBe(9);
  });

  it("at the start of your Beginning Phase, recycles 3 from your trash", () => {
    const trash = ["t1", "t2", "t3", "t4", "t5"];
    const state = theirTurn(
      makeState({
        p1: { trash, mainDeck: ["d1", "d2"] },
        cards: [as(mind.drMundoExpert, "mundo"), ...trash.map((id) => unit(id)), unit("d1"), unit("d2")],
        permanents: [{ cardId: "mundo" }],
      }),
    );
    const picks = ["t2", "t4", "t5"];
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), (o) => picks.map((id) => naming(id)(o)).find((a) => a !== undefined)).state;
    expect(seatOf(done, "p1").trash).toEqual(["t1", "t3"]);
    expect(seatOf(done, "p1").mainDeck.slice(-3)).toEqual(picks);
    expect(mightOf(done, "mundo")).toBe(8);
  });

  it("with 3 or fewer in the trash, recycles them all without asking", () => {
    const state = theirTurn(
      makeState({
        p1: { trash: ["t1", "t2"], mainDeck: ["d1"] },
        cards: [as(mind.drMundoExpert, "mundo"), unit("t1"), unit("t2"), unit("d1")],
        permanents: [{ cardId: "mundo" }],
      }),
    );
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(seatOf(done, "p1").trash).toEqual([]);
  });
});

describe("Eager Apprentice", () => {
  const board = (where: Location, spellCost: number, have: number) =>
    makeState({
      p1: { hand: ["sp"], mainDeck: ["d1"], runePool: pool({ energy: have }) },
      cards: [as(mind.eagerApprentice, "ea"), spellDoing("sp", draw(1), [], { cost: { energy: spellCost, power: {}, anyPower: 0 } }), unit("d1")],
      permanents: [{ cardId: "ea", location: where }],
      battlefields: [["bf-north", "p1"]],
    });
  it("at a battlefield, your spells cost [1] less", () => {
    expect(applyAction(board(NORTH, 3, 2), { type: "playSpell", playerId: "p1", cardId: "sp" }).ok).toBe(true);
    expect(applyAction(board(BASE, 3, 2), { type: "playSpell", playerId: "p1", cardId: "sp" }).ok).toBe(false);
  });
  it("to a minimum of [1]", () => {
    expect(applyAction(board(NORTH, 1, 0), { type: "playSpell", playerId: "p1", cardId: "sp" }).ok).toBe(false);
    expect(applyAction(board(NORTH, 1, 1), { type: "playSpell", playerId: "p1", cardId: "sp" }).ok).toBe(true);
  });
});

describe("Ekko, Recurrent", () => {
  it("has [Accelerate]", () => expect(mind.ekkoRecurrent.keywords).toContain("accelerate"));
  it("[Deathknell]: recycle him from the trash to ready your runes", () => {
    const base = makeState({
      p1: { hand: ["slay"], mainDeck: ["d1"], runes: ["r1", "r2"] },
      cards: [as(mind.ekkoRecurrent, "ekko"), slayer(), unit("d1"), runeCard("r1", "mind"), runeCard("r2", "mind")],
      permanents: [{ cardId: "ekko" }],
    });
    const state: GameState = {
      ...base,
      runes: { r1: { cardId: "r1", domain: "mind", exhausted: true }, r2: { cardId: "r2", domain: "mind", exhausted: true } },
    };
    const done = settle(play(state, "slay", { targets: ["ekko"] })).state;
    expect(done.runes.r1?.exhausted).toBe(false);
    expect(done.runes.r2?.exhausted).toBe(false);
    expect(seatOf(done, "p1").trash).not.toContain("ekko");
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1", "ekko"]);
  });
});

describe("Heimerdinger, Inventor", () => {
  it("has the [Exhaust] abilities of friendly gear, units and the legend, and uses them by exhausting himself", () => {
    const tap = { ...unit("tapper"), abilities: [activated([{ kind: "exhaustSelf" }], draw(1))] };
    const legend: CardInstance = { ...unit("leg", { type: "legend" }), abilities: [activated([{ kind: "exhaustSelf" }], draw(1))] };
    const enemyConduit = gearCard("theirs", { abilities: mind.energyConduit.abilities });
    const state = makeState({
      p1: { legend: "leg", mainDeck: ["d1", "d2"] },
      cards: [as(mind.heimerdingerInventor, "heim"), as(mind.energyConduit, "ec"), tap, legend, enemyConduit, unit("d1"), unit("d2")],
      permanents: [{ cardId: "heim" }, { cardId: "ec" }, { cardId: "tapper" }, { cardId: "theirs", controller: "p2" }],
    });
    const copied = abilitiesOf(state, "heim");
    // The conduit's, the unit's and the legend's: three, and not the enemy's.
    expect(copied.filter((a) => a.kind === "activated")).toHaveLength(3);
    const index = copied.findIndex((a) => a.kind === "activated" && a.effect.op === "addEnergy");
    const done = activate(state, "heim", index).state;
    expect(done.permanents.heim?.exhausted).toBe(true);
    expect(done.permanents.ec?.exhausted).toBe(false);
    expect(energy(done)).toBe(1);
    // Exhausted, he can't use another.
    const drawIndex = copied.findIndex((a) => a.kind === "activated" && a.effect.op === "draw");
    expect(applyAction(done, { type: "activateAbility", playerId: "p1", sourceId: "heim", abilityIndex: drawIndex }).ok).toBe(false);
  });
  it("two of him do not copy each other round and round", () => {
    const state = makeState({
      cards: [as(mind.heimerdingerInventor, "h1"), as(mind.heimerdingerInventor, "h2"), as(mind.energyConduit, "ec")],
      permanents: [{ cardId: "h1" }, { cardId: "h2" }, { cardId: "ec" }],
    });
    expect(abilitiesOf(state, "h1").filter((a) => a.kind === "activated")).toHaveLength(1);
  });
});

describe("Kai'Sa, Evolutionary", () => {
  it("has [Ganking]", () => expect(mind.kaiSaEvolutionary.keywords).toContain("ganking"));
  it("when she conquers, may play a spell from the trash costing less than your points without its Energy cost, then recycle it", () => {
    const state = makeState({
      p1: { points: 3, trash: ["cheap", "dear"], mainDeck: ["d1", "d2"] },
      cards: [
        as(mind.kaiSaEvolutionary, "kai"),
        spellDoing("cheap", draw(1), [], { cost: { energy: 3, power: {}, anyPower: 0 } }),
        spellDoing("dear", draw(1), [], { cost: { energy: 4, power: {}, anyPower: 0 } }),
        unit("d1"),
        unit("d2"),
      ],
      permanents: [{ cardId: "kai" }],
      battlefields: ["bf-north"],
    });
    const mid = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "kai", destination: NORTH }), yes).state;
    expect(seatOf(mid, "p1").points).toBe(4);
    const spells = legalActions(mid, "p1").filter((a) => a.type === "playSpell");
    expect(spells.some((a) => a.type === "playSpell" && a.cardId === "cheap")).toBe(true);
    expect(spells.some((a) => a.type === "playSpell" && a.cardId === "dear")).toBe(false);
    const done = settle(play(mid, "cheap", { playFrom: 0 })).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d2", "cheap"]);
  });
});

describe("Malzahar, Fanatic", () => {
  it("kill a friendly unit or gear and exhaust him: add two Power of any domain", () => {
    const state = makeState({
      cards: [as(mind.malzaharFanatic, "malz"), unit("fodder")],
      permanents: [{ cardId: "malz" }, { cardId: "fodder" }],
    });
    const done = activate(state, "malz", 0, { costChoices: [["fodder"]] }).state;
    expect(done.permanents.fodder).toBeUndefined();
    expect(done.permanents.malz?.exhausted).toBe(true);
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0)).toBe(2);
  });
  it("a friendly gear pays too; an enemy's does not, and nothing killed is nothing added", () => {
    const state = makeState({
      cards: [as(mind.malzaharFanatic, "malz"), gearCard("trinket"), gearCard("theirs")],
      permanents: [{ cardId: "malz" }, { cardId: "trinket" }, { cardId: "theirs", controller: "p2" }],
    });
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "malz", abilityIndex: 0, costChoices: [["theirs"]] }).ok).toBe(false);
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "malz", abilityIndex: 0 }).ok).toBe(false);
    const done = activate(state, "malz", 0, { costChoices: [["trinket"]] }).state;
    expect(done.permanents.trinket).toBeUndefined();
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0)).toBe(2);
  });
});

describe("Pit Crew", () => {
  it("readies when you play a gear", () => {
    const state = makeState({
      p1: { hand: ["g"] },
      cards: [as(mind.pitCrew, "pc"), gearCard("g")],
      permanents: [{ cardId: "pc", exhausted: true }],
    });
    const done = settle(playUnit(state, "g", { destination: BASE })).state;
    expect(done.permanents.pc?.exhausted).toBe(false);
  });
  it("a gear token an effect plays counts; a unit token does not", () => {
    const board = (token: "gold" | "recruit") =>
      makeState({
        p1: { hand: ["mint"] },
        cards: [as(mind.pitCrew, "pc"), spellDoing("mint", createToken(token))],
        permanents: [{ cardId: "pc", exhausted: true }],
      });
    expect(settle(play(board("gold"), "mint")).state.permanents.pc?.exhausted).toBe(false);
    expect(settle(play(board("recruit"), "mint")).state.permanents.pc?.exhausted).toBe(true);
  });
});

describe("Riptide Rex", () => {
  it("deals 6 to an enemy unit at a battlefield when played", () => {
    const state = makeState({
      p1: { hand: ["rex"], runePool: RICH },
      cards: [as(mind.riptideRex, "rex"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(settle(playUnit(state, "rex", { destination: BASE }), naming("foe")).state.permanents.foe?.damage).toBe(6);
  });
});

describe("Watchful Sentry", () => {
  it("[Deathknell]: draw 1", () => {
    const state = makeState({ p1: { hand: ["slay"], mainDeck: ["d1"] }, cards: [as(mind.watchfulSentry, "ws"), slayer(), unit("d1")], permanents: [{ cardId: "ws" }] });
    expect(seatOf(settle(play(state, "slay", { targets: ["ws"] })).state, "p1").hand).toEqual(["d1"]);
  });
});

describe("Wraith of Echoes", () => {
  it("draws 1 the first time a friendly unit dies each turn, and not again", () => {
    const state = makeState({
      p1: { hand: ["s1", "s2", "s3"], mainDeck: ["d1", "d2", "d3"] },
      cards: [as(mind.wraithOfEchoes, "wr"), slayer("s1"), slayer("s2"), spellDoing("s3", kill(0), [{ type: "gear" }]), unit("a"), unit("b"), gearCard("g")],
      permanents: [{ cardId: "wr" }, { cardId: "a" }, { cardId: "b" }, { cardId: "g" }],
    });
    // A gear dying is not a unit dying.
    const afterGear = settle(play(state, "s3", { targets: ["g"] })).state;
    expect(seatOf(afterGear, "p1").hand).toEqual(["s1", "s2"]);
    const first = settle(play(afterGear, "s1", { targets: ["a"] })).state;
    expect(seatOf(first, "p1").hand).toEqual(["s2", "d1"]);
    const second = settle(play(first, "s2", { targets: ["b"] })).state;
    expect(seatOf(second, "p1").hand).toEqual(["d1"]);
  });
  it("a friendly unit that died before it arrived was the first", () => {
    const state = makeState({
      p1: { hand: ["s1", "s2", "wr"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(mind.wraithOfEchoes, "wr"), slayer("s1"), slayer("s2"), unit("a"), unit("b")],
      permanents: [{ cardId: "a" }, { cardId: "b" }],
    });
    const early = settle(play(state, "s1", { targets: ["a"] })).state;
    const arrived = settle(playUnit(early, "wr", { destination: BASE })).state;
    const late = settle(play(arrived, "s2", { targets: ["b"] })).state;
    expect(seatOf(late, "p1").hand).toEqual([]);
  });
  it("two friendly units dying together draw once", () => {
    const state = makeState({
      p1: { hand: ["boom"], mainDeck: ["d1", "d2"] },
      cards: [as(mind.wraithOfEchoes, "wr"), spellDoing("boom", { op: "seq", steps: [kill(0), kill(1)] }, [{ type: "unit" }, { type: "unit" }]), unit("a"), unit("b")],
      permanents: [{ cardId: "wr" }, { cardId: "a" }, { cardId: "b" }],
    });
    const done = settle(play(state, "boom", { targets: ["a", "b"] })).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Energy Conduit", () => {
  it("exhaust: add [1]", () => {
    const state = makeState({ cards: [as(mind.energyConduit, "ec")], permanents: [{ cardId: "ec" }] });
    const done = activate(state, "ec", 0).state;
    expect(energy(done)).toBe(1);
    expect(done.permanents.ec?.exhausted).toBe(true);
  });
});

describe("Garbage Grabber", () => {
  it("recycle 3 from your trash, [1], exhaust: draw 1", () => {
    const state = makeState({
      p1: { trash: ["t1", "t2", "t3"], mainDeck: ["d1"], runePool: pool({ energy: 1 }) },
      cards: [as(mind.garbageGrabber, "gg"), unit("t1"), unit("t2"), unit("t3"), unit("d1")],
      permanents: [{ cardId: "gg" }],
    });
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "gg", abilityIndex: 0, costChoices: [["t1", "t2"]] }).ok).toBe(false);
    const done = settle(activate(state, "gg", 0, { costChoices: [["t1", "t2", "t3"]] })).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p1").trash).toEqual([]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["t1", "t2", "t3"]);
  });
});

describe("Mushroom Pouch", () => {
  const start = (facedown: boolean) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2", "d3"] },
      cards: [as(mind.mushroomPouch, "mp"), unit("d1"), unit("d2"), unit("d3"), unit("hidden-one", { keywords: ["hidden"] }), unit("keeper")],
      // A unit holds north: with none there p1 would lose it in a cleanup
      // (R190.4.c), and the facedown card with it (R323.6.a).
      permanents: [{ cardId: "mp" }, { cardId: "keeper", location: { kind: "battlefield", id: "bf-north" } }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = theirTurn({
      ...base,
      facedown: facedown ? { "bf-north": { cardId: "hidden-one", controller: "p1", hiddenOnTurn: 1 } } : {},
    });
    return settle(take(state, { type: "endTurn", playerId: "p2" })).state;
  };
  it("draws 1 at the start of your Beginning Phase if you control a facedown card at a battlefield", () => {
    expect(seatOf(start(true), "p1").hand).toHaveLength(2);
  });
  it("and not otherwise", () => {
    expect(seatOf(start(false), "p1").hand).toHaveLength(1);
  });
});

describe("Orb of Regret", () => {
  it("exhaust: give a unit -1 Might this turn, to a minimum of 1", () => {
    const state = makeState({
      cards: [as(mind.orbOfRegret, "orb"), unit("big", { might: 3 }), unit("small", { might: 1 })],
      permanents: [{ cardId: "orb" }, { cardId: "big", controller: "p2" }, { cardId: "small", controller: "p2" }],
    });
    expect(mightOf(settle(activate(state, "orb", 0, { targets: ["big"] })).state, "big")).toBe(2);
    expect(mightOf(settle(activate(state, "orb", 0, { targets: ["small"] })).state, "small")).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Convergent Mutation", () => {
  const board = () =>
    makeState({
      p1: { hand: ["cm"], runePool: RICH },
      cards: [as(mind.convergentMutation, "cm"), unit("small", { might: 2 }), unit("big", { might: 5 })],
      permanents: [{ cardId: "small" }, { cardId: "big" }],
    });
  it("increases a friendly unit's Might to another friendly unit's this turn", () => {
    expect(mightOf(settle(play(board(), "cm", { targets: ["small", "big"] })).state, "small")).toBe(5);
  });
  it("never lowers it", () => {
    expect(mightOf(settle(play(board(), "cm", { targets: ["big", "small"] })).state, "big")).toBe(5);
  });
  it("the other unit must be another one", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "cm", targets: ["small", "small"] }).ok).toBe(false);
  });
});

describe("Falling Comet", () => {
  it("deals 6 to a unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["fc"], runePool: RICH },
      cards: [as(mind.fallingComet, "fc"), unit("foe", { might: 9 }), unit("home", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, { cardId: "home", controller: "p2" }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "fc", targets: ["home"] }).ok).toBe(false);
    expect(settle(play(state, "fc", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(6);
  });
});

describe("Portal Rescue", () => {
  it("banishes a friendly unit, then plays it to base, ignoring its cost", () => {
    const state = makeState({
      p1: { hand: ["pr"], runePool: RICH },
      cards: [as(mind.portalRescue, "pr"), unit("ally", { might: 4 })],
      permanents: [{ cardId: "ally", location: NORTH, damage: 3 }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "pr", { targets: ["ally"] }));
    expect(done.state.permanents.ally?.location).toEqual(BASE);
    expect(done.state.permanents.ally?.damage).toBe(0);
    expect(done.events.some((e) => e.type === "unitPlayed" && e.cardId === "ally")).toBe(true);
  });
});

describe("Progress Day", () => {
  it("draws 4", () => {
    const state = makeState({
      p1: { hand: ["pd"], mainDeck: ["d1", "d2", "d3", "d4", "d5"], runePool: RICH },
      cards: [as(mind.progressDay, "pd"), ...["d1", "d2", "d3", "d4", "d5"].map((id) => unit(id))],
    });
    expect(seatOf(settle(play(state, "pd")).state, "p1").hand).toEqual(["d1", "d2", "d3", "d4"]);
  });
});

describe("Promising Future", () => {
  it("each player picks one of their top 5 and recycles the rest; starting with the next player, each plays theirs ignoring Energy", () => {
    const mine = ["a", "b", "c", "d", "e", "f"];
    const theirs = ["u", "v", "w", "x", "y", "z"];
    const state = makeState({
      p1: { hand: ["pf"], mainDeck: mine, runePool: pool({ energy: 5, power: { mind: 1 } }) },
      p2: { mainDeck: theirs },
      cards: [
        as(mind.promisingFuture, "pf"),
        ...mine.filter((id) => id !== "c").map((id) => unit(id)),
        unit("c", { cost: { energy: 6, power: {}, anyPower: 0 }, might: 6 }),
        ...theirs.filter((id) => id !== "w").map((id) => unit(id)),
        spellDoing("w", draw(1), [], { cost: { energy: 4, power: {}, anyPower: 0 } }),
      ],
    });
    const order: string[] = [];
    const done = settle(play(state, "pf"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed") order.push(s.pending.player);
      return s.pending?.player === "p1" ? naming("c")(o) : naming("w")(o);
    }).state;
    // Each player chose for themselves.
    expect(order).toEqual(["p1", "p2"]);
    expect(done.permanents.c?.location).toEqual(BASE);
    expect(seatOf(done, "p1").mainDeck).toEqual(["f", "a", "b", "d", "e"]);
    // p2's spell resolved for p2: they drew the new top card.
    expect(seatOf(done, "p2").hand).toEqual(["z"]);
    expect(seatOf(done, "p2").trash).toEqual(["w"]);
    expect(seatOf(done, "p2").mainDeck).toEqual(["u", "v", "x", "y"]);
  });

  it("a spell played this way chooses its own targets, by the player playing it", () => {
    const state = makeState({
      p1: { hand: ["pf"], mainDeck: ["a"], runePool: pool({ energy: 5, power: { mind: 1 } }) },
      p2: { mainDeck: ["zap"] },
      cards: [as(mind.promisingFuture, "pf"), unit("a"), spellDoing("zap", dealDamage(2, 0), [{ type: "unit" }]), unit("m1", { might: 5 }), unit("m2", { might: 5 })],
      permanents: [{ cardId: "m1" }, { cardId: "m2" }],
    });
    const asked: string[] = [];
    const done = settle(play(state, "pf"), (o, s) => {
      if (s.pending?.player === "p2" && s.pending.prompt.kind === "chooseFromRevealed" && s.pending.prompt.legal.includes("m2")) asked.push("p2");
      return naming("m2")(o);
    }).state;
    expect(asked).toEqual(["p2"]);
    expect(done.permanents.m2?.damage).toBe(2);
    expect(done.permanents.m1?.damage).toBe(0);
  });

  it("a unit played this way goes where its player chooses (R355.2)", () => {
    const state = makeState({
      p1: { hand: ["pf"], mainDeck: ["a"], runePool: pool({ energy: 5, power: { mind: 1 } }) },
      cards: [as(mind.promisingFuture, "pf"), unit("a"), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "pf"), (o, s) =>
      s.pending?.prompt.kind === "chooseFromRevealed" && s.pending.prompt.legal.includes("bf-north") ? naming("bf-north")(o) : naming("a")(o),
    ).state;
    expect(done.permanents.a?.location).toEqual(NORTH);
  });

  it("R738 — the spells go on the chain, so the player who plays later resolves first", () => {
    // p2 (the next player) plays first, then p1; p1's Time Warp resolves
    // first, and p2's turn is inserted ahead of it.
    const state = makeState({
      p1: { hand: ["pf"], mainDeck: ["tw1"], runePool: pool({ energy: 5, power: { mind: 5 } }) },
      p2: { mainDeck: ["tw2"], runePool: pool({ power: { mind: 4 } }) },
      cards: [as(mind.promisingFuture, "pf"), as(mind.timeWarp, "tw1"), as(mind.timeWarp, "tw2")],
    });
    const cast = settle(play(state, "pf"), undefined, (s) => s.chain.length === 2);
    expect(cast.state.chain.map((item) => item.kind === "spell" && item.cardId)).toEqual(["tw2", "tw1"]);
    const done = settle(cast).state;
    expect(done.extraTurns).toEqual(["p2", "p1"]);
    expect(seatOf(done, "p1").banished).toEqual(["tw1"]);
    expect(seatOf(done, "p2").banished).toEqual(["tw2"]);
  });

  describe("the Power cost is still paid", () => {
    const board = (): GameState => ({
      ...makeState({
        p1: { hand: ["pf"], mainDeck: ["a"], runePool: pool({ energy: 5, power: { mind: 1 } }) },
        p2: { mainDeck: ["pw", "z"], runes: ["r1"] },
        cards: [
          as(mind.promisingFuture, "pf"),
          unit("a"),
          unit("z"),
          spellDoing("pw", draw(1), [], { cost: { energy: 3, power: { mind: 1 }, anyPower: 0 } }),
          runeCard("r1", "mind"),
        ],
      }),
      runes: { r1: { cardId: "r1", domain: "mind", exhausted: false } },
    });
    const pickPw = (o: Action[]) => naming("pw")(o) ?? naming("a")(o);
    const p2Asked = (s: GameState) => s.pending?.player === "p2";

    it("unpaid, the card is not played and stays banished", () => {
      const done = settle(play(board(), "pf"), pickPw).state;
      expect(seatOf(done, "p2").banished).toEqual(["pw"]);
      expect(seatOf(done, "p2").hand).toEqual([]);
    });

    it("and may be funded while choosing (R444.2.c)", () => {
      const asked = settle(play(board(), "pf"), pickPw, p2Asked);
      // Recycle the rune for its Power, then choose.
      const funded = take(asked.state, { type: "activateAbility", playerId: "p2", sourceId: "r1", abilityIndex: 1 });
      const done = settle(funded, pickPw).state;
      expect(seatOf(done, "p2").trash).toEqual(["pw"]);
      expect(seatOf(done, "p2").hand).toHaveLength(1);
    });
  });

  it("a modal spell played this way has its mode chosen by its player (R820.2)", () => {
    const modal: CardInstance = {
      ...unit("modal", { type: "spell" }),
      abilities: [
        {
          ...activated([], draw(1)),
          modes: [{ effect: draw(1) }, { effect: dealDamage(2, 0), targeting: { filters: [{ type: "unit" }] } }],
        },
      ],
    };
    const state = makeState({
      p1: { hand: ["pf"], mainDeck: ["a"], runePool: pool({ energy: 5, power: { mind: 1 } }) },
      p2: { mainDeck: ["modal", "z"] },
      cards: [as(mind.promisingFuture, "pf"), unit("a"), unit("z"), modal, unit("m1", { might: 5 }), unit("m2", { might: 5 })],
      permanents: [{ cardId: "m1" }, { cardId: "m2" }],
    });
    const done = settle(play(state, "pf"), (o) => naming("Mode 2")(o) ?? naming("m2")(o) ?? naming("modal")(o) ?? naming("a")(o)).state;
    expect(done.permanents.m2?.damage).toBe(2);
    expect(seatOf(done, "p2").hand).toEqual([]);
    expect(seatOf(done, "p2").trash).toEqual(["modal"]);
  });
});

describe("Retreat", () => {
  it("returns a friendly unit to its owner's hand; its owner channels 1 rune exhausted", () => {
    const state = makeState({
      p1: { hand: ["rt"], runeDeck: ["r1"], runePool: RICH },
      cards: [as(mind.retreat, "rt"), unit("ally"), runeCard("r1", "mind")],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(play(state, "rt", { targets: ["ally"] })).state;
    expect(seatOf(done, "p1").hand).toEqual(["ally"]);
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
  });
});

describe("Singularity", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sg"], runePool: RICH },
      cards: [as(mind.singularity, "sg"), unit("e1", { might: 9 }), unit("e2", { might: 9 })],
      permanents: [{ cardId: "e1", controller: "p2" }, { cardId: "e2", controller: "p2" }],
    });
  it("deals 6 to each of up to two units", () => {
    const done = settle(play(board(), "sg", { targets: ["e1", "e2"] })).state;
    expect(done.permanents.e1?.damage).toBe(6);
    expect(done.permanents.e2?.damage).toBe(6);
  });
  it("one, or two different ones", () => {
    expect(settle(play(board(), "sg", { targets: ["e1", "none"] })).state.permanents.e1?.damage).toBe(6);
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "sg", targets: ["e1", "e1"] }).ok).toBe(false);
  });
});

describe("Smoke Screen", () => {
  it("gives a unit -4 Might this turn, to a minimum of 1", () => {
    const state = makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(mind.smokeScreen, "ss"), unit("big", { might: 6 }), unit("small", { might: 3 })],
      permanents: [{ cardId: "big", controller: "p2" }, { cardId: "small", controller: "p2" }],
    });
    expect(mightOf(settle(play(state, "ss", { targets: ["big"] })).state, "big")).toBe(2);
    expect(mightOf(settle(play(state, "ss", { targets: ["small"] })).state, "small")).toBe(1);
  });
});

describe("Time Warp", () => {
  it("takes a turn after this one, and is banished", () => {
    const state = makeState({
      p1: { hand: ["tw"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(mind.timeWarp, "tw"), unit("d1"), unit("d2"), unit("d3"), unit("e1"), unit("e2")],
    });
    const cast = settle(play(state, "tw")).state;
    expect(seatOf(cast, "p1").banished).toEqual(["tw"]);
    expect(seatOf(cast, "p1").trash).toEqual([]);
    const extra = settle(take(cast, { type: "endTurn", playerId: "p1" })).state;
    expect(extra.turn.player).toBe("p1");
    expect(extra.turn.number).toBe(2);
    // R737 — the Turn Order is unchanged: then it is p2's turn as usual.
    const after = settle(take(extra, { type: "endTurn", playerId: "p1" })).state;
    expect(after.turn.player).toBe("p2");
    const back = settle(take(after, { type: "endTurn", playerId: "p2" })).state;
    expect(back.turn.player).toBe("p1");
  });

  it("R738 — an Additional Turn for another player comes next, then the queue resumes", () => {
    // [> p1 > p2* > p2 > p1 >]: p2's extra turn, then p2's regular one.
    const state: GameState = {
      ...makeState({ p1: { mainDeck: ["d1", "d2"] }, p2: { mainDeck: ["e1", "e2", "e3"] }, cards: ["d1", "d2", "e1", "e2", "e3"].map((id) => unit(id)) }),
      extraTurns: ["p2"],
    };
    const first = settle(take(state, { type: "endTurn", playerId: "p1" })).state;
    expect(first.turn.player).toBe("p2");
    const second = settle(take(first, { type: "endTurn", playerId: "p2" })).state;
    expect(second.turn.player).toBe("p2");
    const third = settle(take(second, { type: "endTurn", playerId: "p2" })).state;
    expect(third.turn.player).toBe("p1");
  });
});

describe("Unchecked Power", () => {
  it("exhausts all friendly units, then deals 12 to all units at battlefields", () => {
    const state = makeState({
      p1: { hand: ["up"], runePool: RICH },
      cards: [as(mind.uncheckedPower, "up"), unit("home", { might: 20 }), unit("mine", { might: 20 }), unit("foe", { might: 20 }), unit("theirHome", { might: 20 })],
      permanents: [
        { cardId: "home" },
        { cardId: "mine", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "theirHome", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "up")).state;
    expect(done.permanents.home?.exhausted).toBe(true);
    expect(done.permanents.mine?.exhausted).toBe(true);
    expect(done.permanents.foe?.exhausted).toBe(false);
    expect(done.permanents.mine?.damage).toBe(12);
    expect(done.permanents.foe?.damage).toBe(12);
    expect(done.permanents.home?.damage).toBe(0);
    expect(done.permanents.theirHome?.damage).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["mind-ogn"] ?? [])].sort());
  });
});

