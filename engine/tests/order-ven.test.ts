import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, detach, kill, passive, preventDamage, stun } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { totalCostOf } from "../src/costing.js";
import { abilitiesOf, characteristicsOf, controllerOf, dealsCombatDamage, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PermanentState } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as order from "../src/decks/order-ven.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, unit } from "./fixtures.js";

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
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
const yesThen = (id: CardId) => (options: Action[]) => yes(options) ?? naming(id)(options);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const patch = (state: GameState, id: string, extra: Partial<PermanentState>): GameState => ({
  ...state,
  permanents: { ...state.permanents, [id]: { ...state.permanents[id]!, ...extra } },
});
const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra });
const tryActivate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  applyAction(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra });
/** The index of the activated ability [Empower] expands into (`abilitiesOf`). */
const empowerIndex = (state: GameState, id: string): number =>
  abilitiesOf(state, id).findIndex((a) => a.kind === "activated" && (a.effect.op === "empowerSelf"));
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const playSpell = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });

/** p1's `attacker` moves on p2's battlefield, held by `defenders`. */
function attack(
  cards: CardInstance[],
  attacker: string,
  defenders: string[],
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
  setup: (state: GameState) => GameState = (s) => s,
): { state: GameState; events: GameEvent[] } {
  const state = makeState({
    p1: { mainDeck: ["d1", "d2"], runePool: RICH },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: [{ cardId: attacker }, ...defenders.map((cardId) => ({ cardId, controller: "p2" as const, location: NORTH }))],
    battlefields: [["bf-north", "p2"]],
  });
  return settle(take(setup(state), { type: "standardMove", playerId: "p1", cardId: attacker, destination: NORTH }), prefer);
}

// ---------------------------------------------------------------------------
// Engine mechanics added for this group.
// ---------------------------------------------------------------------------

describe("engine: multi-Empower (Kayle, Justified)", () => {
  const board = () =>
    makeState({ p1: { runePool: RICH }, cards: [as(order.kayleJustified, "ky"), spellDoing("sap", { op: "disempower", targetIndex: 0 }, [{ type: "unit" }])], permanents: [{ cardId: "ky" }] });
  it("empowers up to three times, +2 [M] each; Deflect 3 and Ganking at three; no fourth", () => {
    let state = board();
    const index = empowerIndex(state, "ky");
    expect(mightOf(state, "ky")).toBe(3);
    state = settle(activate(state, "ky", index)).state;
    expect(mightOf(state, "ky")).toBe(5);
    expect(keywordsOf(state, "ky")).not.toContain("ganking");
    state = settle(activate(state, "ky", index)).state;
    expect(mightOf(state, "ky")).toBe(7);
    state = settle(activate(state, "ky", index)).state;
    expect(mightOf(state, "ky")).toBe(9);
    expect(keywordsOf(state, "ky")).toEqual(expect.arrayContaining(["deflect", "ganking"]));
    expect(characteristicsOf(state, "ky").deflect).toBe(3);
    // Vendetta FAQ (2026-08-14), Radiance rules update: it can still be
    // activated at three, and then nothing happens.
    const fourth = settle(activate(state, "ky", index)).state;
    expect(mightOf(fourth, "ky")).toBe(9);
    expect(characteristicsOf(fourth, "ky").deflect).toBe(3);
  });
  it("disempowering clears the count", () => {
    let state = board();
    const index = empowerIndex(state, "ky");
    state = settle(activate(state, "ky", index)).state;
    state = settle(activate(state, "ky", index)).state;
    state = { ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), hand: ["sap"] } } };
    state = settle(playSpell(state, "sap", { targets: ["ky"] })).state;
    expect(mightOf(state, "ky")).toBe(3);
    expect(state.permanents.ky?.empowerCount).toBeUndefined();
  });
});

describe("engine: unitPlayed `other`, choseEnemyUnit tally, weakerThanSource, notChosen", () => {
  it("weakerThanSource only offers units with less Might than the source", () => {
    const done = attack(
      [as(order.ambessaRespectedAndFeared, "amb"), unit("weak", { might: 6 }), unit("big", { might: 7 })],
      "amb",
      ["weak", "big"],
      naming("weak"),
      (s) => patch(s, "amb", { empowered: true }),
    );
    // Ambessa attacks at 5 + [Assault 2] = 7: the 6 qualifies, the 7 does not.
    expect(done.state.permanents.weak).toBeUndefined();
    expect(seatOf(done.state, "p2").trash).toContain("weak");
  });
});

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

describe("Ambessa, Respected and Feared", () => {
  it("[Empower] [1][Order][Order]: [Assault 2] once empowered", () => {
    let state = makeState({ p1: { runePool: RICH }, cards: [as(order.ambessaRespectedAndFeared, "amb")], permanents: [{ cardId: "amb" }] });
    expect(characteristicsOf(state, "amb").assault).toBe(0);
    state = settle(activate(state, "amb", empowerIndex(state, "amb"))).state;
    expect(state.permanents.amb?.empowered).toBe(true);
    expect(characteristicsOf(state, "amb").assault).toBe(2);
  });
  it("empowered, attacking: kills an enemy unit here with less Might; not without the status", () => {
    const cards = () => [as(order.ambessaRespectedAndFeared, "amb"), unit("small", { might: 2 })];
    const empoweredRun = attack(cards(), "amb", ["small"], naming("small"), (s) => patch(s, "amb", { empowered: true }));
    expect(empoweredRun.events.some((e) => e.type === "unitKilled" && e.cardId === "small")).toBe(true);
    const plain = attack(cards(), "amb", ["small"]);
    expect(plain.events.some((e) => e.type === "abilityTriggered" && e.cardId === "amb")).toBe(false);
  });
});

describe("Aurok General", () => {
  it("empowered: your Empowered units have +2 [M], including itself", () => {
    const base = makeState({
      p1: { runePool: RICH },
      cards: [as(order.aurokGeneral, "ag"), unit("lit", { might: 2 }), unit("dim", { might: 2 }), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ag" }, { cardId: "lit" }, { cardId: "dim" }, { cardId: "foe", controller: "p2" }],
    });
    let state = patch(patch(base, "lit", { empowered: true }), "foe", { empowered: true });
    expect(mightOf(state, "lit")).toBe(2);
    state = settle(activate(state, "ag", empowerIndex(state, "ag"))).state;
    expect(mightOf(state, "ag")).toBe(7);
    expect(mightOf(state, "lit")).toBe(4);
    expect(mightOf(state, "dim")).toBe(2);
    expect(mightOf(state, "foe")).toBe(2);
  });
});

describe("Escaped Grayback", () => {
  it("[Empower] by killing a friendly unit: +2 [M]", () => {
    const state = makeState({ cards: [as(order.escapedGrayback, "eg"), unit("fodder")], permanents: [{ cardId: "eg" }, { cardId: "fodder" }] });
    const done = settle(activate(state, "eg", empowerIndex(state, "eg"), { costChoices: [["fodder"]] })).state;
    expect(done.permanents.fodder).toBeUndefined();
    expect(mightOf(done, "eg")).toBe(5);
  });
});

describe("Noxian Emissary", () => {
  const dies = (empowered: boolean) => {
    const base = makeState({
      p1: { hand: ["slay"] },
      cards: [as(order.noxianEmissary, "ne"), spellDoing("slay", kill(0), [{ type: "unit" }])],
      permanents: [{ cardId: "ne" }],
    });
    const state = empowered ? patch(base, "ne", { empowered: true }) : base;
    const done = settle(playSpell(state, "slay", { targets: ["ne"] })).state;
    return Object.values(done.permanents).filter((p) => done.cards[p.cardId]?.name === "Recruit" && p.controller === "p1").length;
  };
  it("[Empower] [1][Order] sets the status", () => {
    const state = makeState({ p1: { runePool: RICH }, cards: [as(order.noxianEmissary, "ne")], permanents: [{ cardId: "ne" }] });
    expect(settle(activate(state, "ne", empowerIndex(state, "ne"))).state.permanents.ne?.empowered).toBe(true);
  });
  it("empowered [Deathknell]: two Recruit tokens to base; nothing otherwise", () => {
    expect(dies(true)).toBe(2);
    expect(dies(false)).toBe(0);
  });
});

describe("Glowstone", () => {
  const board = () =>
    makeState({
      p1: { runePool: RICH },
      cards: [as(order.glowstone, "gs"), unit("mine", { might: 6 }), unit("small", { might: 3 }), unit("theirs", { might: 3 })],
      permanents: [{ cardId: "gs" }, { cardId: "mine" }, { cardId: "small" }, { cardId: "theirs", controller: "p2" }],
    });
  it("disempower, exhaust: the chosen player gains control of it and recalls it; needs the status", () => {
    let state = board();
    expect(tryActivate(state, "gs", 1, { targets: ["p2"] }).ok).toBe(false);
    state = settle(activate(state, "gs", empowerIndex(state, "gs"))).state;
    const done = settle(activate(state, "gs", 1, { targets: ["p2"] })).state;
    expect(controllerOf(done, "gs")).toBe("p2");
    expect(done.permanents.gs?.location).toEqual({ kind: "base", player: "p2" });
    expect(done.permanents.gs?.empowered).toBeUndefined();
    expect(done.permanents.gs?.exhausted).toBe(true);
  });
  it("at the end of your turn: kill it and deal 5 to all units you control", () => {
    const done = settle(take(board(), { type: "endTurn", playerId: "p1" })).state;
    expect(done.permanents.gs).toBeUndefined();
    expect(done.permanents.small).toBeUndefined();
    expect(done.permanents.mine?.damage ?? 0).toBe(0); // healed at end of turn, but alive
    expect(done.permanents.mine).toBeDefined();
    expect(done.permanents.theirs).toBeDefined();
  });
  it("given away, it goes off at the end of its new controller's turn, on their units", () => {
    let state = board();
    state = settle(activate(state, "gs", empowerIndex(state, "gs"))).state;
    state = settle(activate(state, "gs", 1, { targets: ["p2"] })).state;
    // My own turn ends first: it is no longer mine, so nothing happens.
    const mine = settle(take(state, { type: "endTurn", playerId: "p1" })).state;
    expect(mine.permanents.gs).toBeDefined();
    expect(mine.permanents.small).toBeDefined();
    const theirTurn: GameState = { ...state, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(theirTurn, { type: "endTurn", playerId: "p2" })).state;
    expect(done.permanents.gs).toBeUndefined();
    expect(done.permanents.theirs).toBeUndefined();
    expect(done.permanents.small).toBeDefined();
  });
  it("choosing yourself keeps it and recalls it to your own base", () => {
    let state = board();
    state = settle(activate(state, "gs", empowerIndex(state, "gs"))).state;
    const done = settle(activate(state, "gs", 1, { targets: ["p1"] })).state;
    expect(controllerOf(done, "gs")).toBe("p1");
    expect(done.permanents.gs?.location).toEqual(BASE);
    expect(done.permanents.gs?.empowered).toBeUndefined();
  });
});

describe("Kayle, Justified", () => {
  it("is a 3 [M] champion with nothing until empowered", () => {
    const state = makeState({ cards: [as(order.kayleJustified, "ky")], permanents: [{ cardId: "ky" }] });
    expect(mightOf(state, "ky")).toBe(3);
    expect(keywordsOf(state, "ky")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Stuns and combat.
// ---------------------------------------------------------------------------

describe("Kennen, Keeper of Balance", () => {
  it("when played, may pay [2] to stun a unit", () => {
    const state = makeState({
      p1: { hand: ["ken"], runePool: pool({ energy: 5 }) },
      cards: [as(order.kennenKeeperOfBalance, "ken"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(playUnit(state, "ken"), yesThen("foe")).state;
    expect(done.permanents.foe?.stunned).toBe(true);
    // 3 for Kennen and 2 for the stun.
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(0);
    const declined = settle(playUnit(state, "ken"), no).state;
    expect(declined.permanents.foe?.stunned).toBeUndefined();
  });
  it("when attacking, may pay [2] to stun a unit; +2 [M] while a stunned enemy unit is here", () => {
    const done = attack([as(order.kennenKeeperOfBalance, "ken"), unit("foe", { might: 9 })], "ken", ["foe"], yesThen("foe"));
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "ken")).toBe(true);
    expect(done.events.some((e) => e.type === "stunned" && e.cardId === "foe")).toBe(true);
  });
  it("the passive: +2 [M] only with a stunned enemy unit at its battlefield", () => {
    const at = (stunned: boolean) =>
      mightOf(
        makeState({
          cards: [as(order.kennenKeeperOfBalance, "ken"), unit("foe")],
          permanents: [{ cardId: "ken", location: NORTH }, { cardId: "foe", controller: "p2", location: NORTH, ...(stunned ? { stunned: true as const } : {}) }],
          battlefields: ["bf-north"],
        }),
        "ken",
      );
    expect(at(true)).toBe(4);
    expect(at(false)).toBe(2);
  });
  it("has [Hidden]", () => {
    expect(order.kennenKeeperOfBalance.keywords).toContain("hidden");
  });
});

describe("Leona, Determined", () => {
  it("[Shield]; when attacking, stuns an enemy unit here", () => {
    const done = attack([as(order.leonaDetermined, "leo"), unit("foe", { might: 9 })], "leo", ["foe"], naming("foe"));
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "leo")).toBe(true);
    expect(done.events.some((e) => e.type === "stunned" && e.cardId === "foe")).toBe(true);
    expect(order.leonaDetermined.keywords).toContain("shield");
  });
});

describe("Masa, Crashing Thunder", () => {
  const played = (payOptional: boolean) => {
    const state = makeState({
      p1: { hand: ["masa"], runePool: RICH },
      cards: [as(order.masaCrashingThunder, "masa"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(playUnit(state, "masa", { payOptional }), naming("foe")).state;
  };
  it("paid [Order]: stuns an enemy unit at a battlefield; unpaid: nothing", () => {
    expect(played(true).permanents.foe?.stunned).toBe(true);
    expect(played(false).permanents.foe?.stunned).toBeUndefined();
  });
});

describe("Hungry Wolf", () => {
  const board = () =>
    makeState({
      p1: { hand: ["poke"], runePool: RICH },
      cards: [as(order.hungryWolf, "wolf"), unit("foe"), spellDoing("poke", stun(0), [{ type: "unit" }])],
      permanents: [{ cardId: "wolf", exhausted: true }, { cardId: "foe", controller: "p2" }],
    });
  it("[Order]: ready me, +1 [M]; only after choosing an enemy unit, and once a turn", () => {
    const state = board();
    expect(tryActivate(state, "wolf", 0).ok).toBe(false);
    const chose = settle(playSpell(state, "poke", { targets: ["foe"] })).state;
    const done = settle(activate(chose, "wolf", 0)).state;
    expect(done.permanents.wolf?.exhausted).toBe(false);
    expect(mightOf(done, "wolf")).toBe(5);
    expect(tryActivate(done, "wolf", 0).ok).toBe(false);
  });
  it("choosing only a friendly unit does not count", () => {
    const state = makeState({
      p1: { hand: ["poke"], runePool: RICH },
      cards: [as(order.hungryWolf, "wolf"), unit("pal"), spellDoing("poke", stun(0), [{ type: "unit" }])],
      permanents: [{ cardId: "wolf", exhausted: true }, { cardId: "pal" }],
    });
    const chose = settle(playSpell(state, "poke", { targets: ["pal"] })).state;
    expect(tryActivate(chose, "wolf", 0).ok).toBe(false);
  });
});

describe("Reluctant Leader", () => {
  it("+2 [M] this turn when you play another unit, not when it is played itself", () => {
    const state = makeState({
      p1: { hand: ["rl", "pal"], runePool: RICH },
      cards: [as(order.reluctantLeader, "rl"), unit("pal")],
    });
    const self = settle(playUnit(state, "rl")).state;
    expect(mightOf(self, "rl")).toBe(3);
    const other = settle(playUnit(self, "pal")).state;
    expect(mightOf(other, "rl")).toBe(5);
  });
});

describe("Sacred Protector", () => {
  const deals = (others: number) => {
    const ids = Array.from({ length: others }, (_, i) => `o${i}`);
    const state = makeState({
      cards: [as(order.sacredProtector, "sp"), ...ids.map((id) => unit(id))],
      permanents: [{ cardId: "sp", location: NORTH }, ...ids.map((cardId) => ({ cardId, location: NORTH }))],
      battlefields: ["bf-north"],
    });
    return dealsCombatDamage(state, "sp");
  };
  it("deals combat damage only with exactly one other friendly unit at its battlefield", () => {
    expect(deals(0)).toBe(false);
    expect(deals(1)).toBe(true);
    expect(deals(2)).toBe(false);
  });
});

describe("Disciple of Shen", () => {
  const shield = (others: number) => {
    const ids = Array.from({ length: others }, (_, i) => `o${i}`);
    const state = makeState({
      cards: [as(order.discipleOfShen, "ds"), ...ids.map((id) => unit(id))],
      permanents: [{ cardId: "ds", location: NORTH }, ...ids.map((cardId) => ({ cardId, location: NORTH }))],
      battlefields: ["bf-north"],
    });
    return characteristicsOf(state, "ds").shield;
  };
  it("[Shield 3] with exactly one other friendly unit at its battlefield; [Hidden]", () => {
    expect(shield(1)).toBe(3);
    expect(shield(0)).toBe(0);
    expect(shield(2)).toBe(0);
    expect(order.discipleOfShen.keywords).toContain("hidden");
  });
});

describe("Shen, Leader of the Kinkou Order", () => {
  const hold = (others: string[]) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [as(order.shenLeaderOfTheKinkouOrder, "shen"), ...others.map((id) => unit(id)), unit("d1"), unit("d2")],
      permanents: ["shen", ...others].map((cardId) => ({ cardId, location: NORTH })),
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    return seatOf(settle(take(state, { type: "endTurn", playerId: "p2" })).state, "p1").points;
  };
  it("holding with exactly one other unit of yours there: scores 1 more point", () => {
    expect(hold(["a"])).toBe(hold(["a", "b"]) + 1);
    expect(hold([])).toBe(hold(["a", "b"]));
  });
});

describe("keyword units", () => {
  it("Horns of the Dragon has [Tank]; Soulspinner has [Ambush]", () => {
    const state = makeState({ cards: [as(order.hornsOfTheDragon, "hd"), as(order.soulspinner, "ssp")], permanents: [{ cardId: "hd" }, { cardId: "ssp" }] });
    expect(keywordsOf(state, "hd")).toContain("tank");
    expect(mightOf(state, "hd")).toBe(6);
    expect(keywordsOf(state, "ssp")).toContain("ambush");
  });
});

// ---------------------------------------------------------------------------
// Costs, resources and restrictions.
// ---------------------------------------------------------------------------

describe("Keeper of Law", () => {
  const priced = (unitsThere: number, controlled = true) => {
    const ids = Array.from({ length: unitsThere }, (_, i) => `o${i}`);
    const state = makeState({
      p1: { hand: ["kol"] },
      cards: [as(order.keeperOfLaw, "kol"), ...ids.map((id) => unit(id))],
      permanents: ids.map((cardId, i) => ({ cardId, location: NORTH, controller: i === 0 ? ("p1" as const) : ("p2" as const) })),
      battlefields: [["bf-north", controlled ? "p1" : "p2"]],
    });
    const total = totalCostOf(state, "p1", "kol");
    return [total.energy, total.power.order ?? 0];
  };
  it("costs [2][Order] less while you control a battlefield with exactly two units there", () => {
    expect(priced(2)).toEqual([3, 0]);
    expect(priced(1)).toEqual([5, 1]);
    expect(priced(3)).toEqual([5, 1]);
    expect(priced(2, false)).toEqual([5, 1]);
  });
});

describe("Lux, Crownguard", () => {
  it("exhaust: [Add] [2] usable only on spells", () => {
    const state = makeState({ cards: [as(order.luxCrownguard, "lux")], permanents: [{ cardId: "lux" }] });
    const done = settle(activate(state, "lux", 0)).state;
    const bucket = seatOf(done, "p1").runePool.buckets.find((b) => b.energy === 2);
    expect(bucket?.restriction).toEqual({ kind: "onlyCardType", cardType: "spell" });
    expect(done.permanents.lux?.exhausted).toBe(true);
  });
});

describe("Fallen Feline", () => {
  const named = (to: Location) => {
    const base = makeState({
      p1: { hand: ["ff"], runePool: RICH },
      p2: { hand: ["bolt", "zap"], runePool: RICH },
      cards: [
        as(order.fallenFeline, "ff"),
        unit("bolt", { type: "spell", name: "Bolt", abilities: [activated([], dealDamage(0, 0))] }),
        unit("zap", { type: "spell", name: "Zap", abilities: [activated([], dealDamage(0, 0))] }),
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playUnit(base, "ff", { destination: to }), naming("Bolt")).state;
    return { ...done, turn: { player: "p2" as const, phase: "main" as const, number: 2 } };
  };
  it("names a spell as it is played; at a battlefield, opponents can't play spells with that name", () => {
    const there = named(NORTH);
    expect(there.permanents.ff?.namedSpell).toBe("Bolt");
    expect(applyAction(there, { type: "playSpell", playerId: "p2", cardId: "bolt" })).toEqual({ ok: false, reason: "cannotPlay" });
    expect(applyAction(there, { type: "playSpell", playerId: "p2", cardId: "zap" }).ok).toBe(true);
  });
  it("in base, it restricts nothing", () => {
    const home = named(BASE);
    expect(applyAction(home, { type: "playSpell", playerId: "p2", cardId: "bolt" }).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Dragon Form", () => {
  it("a unit's base Might becomes 5 this turn; other modifiers still apply on top", () => {
    const state = makeState({
      p1: { hand: ["df"], runePool: RICH },
      cards: [as(order.dragonForm, "df"), unit("tiny", { might: 1 })],
      permanents: [{ cardId: "tiny" }],
    });
    const buffed = patch(state, "tiny", { buffed: true });
    const done = settle(playSpell(buffed, "df", { targets: ["tiny"] })).state;
    expect(mightOf(done, "tiny")).toBe(6);
    expect(seatOf(done, "p1").trash).toContain("df");
  });
  it("[Flow] [3]: playable from the trash", () => {
    const state = makeState({
      p1: { trash: ["df"], runePool: RICH },
      cards: [as(order.dragonForm, "df"), unit("tiny", { might: 1 })],
      permanents: [{ cardId: "tiny" }],
    });
    const option = legalActions(state, "p1").find((a) => a.type === "playSpell" && a.cardId === "df" && a.targets?.includes("tiny"));
    expect(option).toBeDefined();
    const done = settle(take(state, option!)).state;
    expect(mightOf(done, "tiny")).toBe(5);
    // R829 — "Then banish it."
    expect(seatOf(done, "p1").banished).toContain("df");
    expect(seatOf(done, "p1").trash).not.toContain("df");
    // [3] for the Flow cost.
    expect(30 - seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(3);
  });
  it("wears off at the end of the turn", () => {
    const state = makeState({
      p1: { hand: ["df"], runePool: RICH, mainDeck: ["d1", "d2"] },
      cards: [as(order.dragonForm, "df"), unit("tiny", { might: 1 }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "tiny" }],
    });
    const cast = settle(playSpell(state, "df", { targets: ["tiny"] })).state;
    expect(mightOf(cast, "tiny")).toBe(5);
    const next = settle(take(cast, { type: "endTurn", playerId: "p1" })).state;
    expect(mightOf(next, "tiny")).toBe(1);
  });
});

describe("Ki Barrier", () => {
  it("prevents the next 7 damage to the chosen unit this turn", () => {
    const state = makeState({
      p1: { hand: ["kb"], runePool: RICH },
      cards: [as(order.kiBarrier, "kb"), unit("wall", { might: 20 })],
      permanents: [{ cardId: "wall" }],
    });
    const shielded = settle(playSpell(state, "kb", { targets: ["wall"] })).state;
    const hit = (s: GameState, amount: number) => execute(s, dealDamage(amount, 0), { controller: "p2", sourceId: "x", targets: ["wall"] }).state;
    const once = hit(shielded, 5);
    expect(once.permanents.wall?.damage).toBe(0);
    const twice = hit(once, 4);
    expect(twice.permanents.wall?.damage).toBe(2);
  });
  it("is a [Reaction]: playable in answer to a spell on the chain", () => {
    const state = makeState({
      p1: { hand: ["zap"], runePool: RICH },
      p2: { hand: ["kb"], runePool: RICH },
      cards: [as(order.kiBarrier, "kb"), unit("wall", { might: 3 }), spellDoing("zap", dealDamage(3, 0), [{ type: "unit" }])],
      permanents: [{ cardId: "wall", controller: "p2" }],
    });
    const cast = take(playSpell(state, "zap", { targets: ["wall"] }).state, { type: "passPriority", playerId: "p1" }).state;
    const answered = take(cast, { type: "playSpell", playerId: "p2", cardId: "kb", targets: ["wall"] });
    const done = settle(answered).state;
    expect(done.permanents.wall?.damage).toBe(0);
  });
  describe("in combat: opponents can assign it extra damage to kill it", () => {
    const barrier = (s: GameState) =>
      execute(s, preventDamage(7, "thisTurn", { targetIndex: 0 }), { controller: "p2", sourceId: "kb", targets: ["wall"] }).state;
    const cards = () => [unit("ram", { might: 12 }), unit("wall", { might: 3 }), unit("pal", { might: 2 })];
    const extraOn = (id: CardId) => (options: Action[]) =>
      options.find((a) => a.type === "decide" && a.perform === true && a.targets?.includes(id));
    const plainOn = (id: CardId) => (options: Action[]) =>
      options.find((a) => a.type === "decide" && a.perform !== true && a.targets?.includes(id));
    it("lethal plus the 7 gets through the barrier and still leaves the rest for the next unit", () => {
      const done = attack(cards(), "ram", ["wall", "pal"], extraOn("wall"), barrier).state;
      expect(done.permanents.wall).toBeUndefined();
      expect(done.permanents.pal).toBeUndefined();
    });
    it("only lethal assigned: the barrier takes it all and the unit lives", () => {
      const done = attack(cards(), "ram", ["wall", "pal"], plainOn("wall"), barrier).state;
      expect(done.permanents.wall).toBeDefined();
      expect(done.permanents.wall?.damage ?? 0).toBe(0);
      expect(done.permanents.pal).toBeUndefined();
    });
    it("no barrier, no such option", () => {
      const state = makeState({
        cards: cards(),
        permanents: [{ cardId: "ram" }, { cardId: "wall", controller: "p2", location: NORTH }, { cardId: "pal", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      });
      let seen = false;
      settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ram", destination: NORTH }), (options) => {
        if (options.some((a) => a.type === "decide" && a.perform === true)) seen = true;
        return undefined;
      });
      expect(seen).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Shady Spectacles", () => {
  const model = (id: string, name: string, might: number): CardInstance =>
    unit(id, { might, name, abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 })] });
  const board = (extra: CardInstance[] = []) =>
    makeState({
      p1: { runePool: RICH },
      cards: [as(order.shadySpectacles, "ss"), unit("host", { might: 2, name: "Host" }), model("model", "Model", 6), unit("foe", { might: 9, name: "Foe" }), ...extra],
      permanents: [{ cardId: "ss" }, { cardId: "host" }, { cardId: "model" }, { cardId: "foe", controller: "p2" }, ...extra.map((card) => ({ cardId: card.id }))],
    });
  it("[Equip] [1][Order]: the equipped unit becomes a copy of another friendly unit while attached", () => {
    const done = settle(activate(board(), "ss", 0, { targets: ["host"] })).state;
    expect(done.permanents.ss?.attachedTo).toBe("host");
    expect(characteristicsOf(done, "host").name).toBe("Model");
    // Printed Might 6, and the copied rules text's own +1.
    expect(mightOf(done, "host")).toBe(7);
    // [1] and [Order] for the Equip.
    expect(30 - seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(1);
    const off = execute(done, detach(0), { controller: "p1", sourceId: "x", targets: ["ss"] }).state;
    expect(characteristicsOf(off, "host").name).toBe("Host");
    expect(mightOf(off, "host")).toBe(2);
  });
  it("with several other friendly units, its controller chooses which as it attaches; never the host or an enemy", () => {
    const paused = activate(board([model("other", "Other", 4)]), "ss", 0, { targets: ["host"] });
    const asked = settle(paused, (options, state) => {
      if (state.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      expect(options.map((a) => (a.type === "decide" ? a.targets?.[0] : undefined)).sort()).toEqual(["model", "other"]);
      return naming("other")(options);
    }).state;
    expect(asked.permanents.ss?.linkedCopy).toEqual({ host: "host", of: "other" });
    expect(characteristicsOf(asked, "host").name).toBe("Other");
    expect(mightOf(asked, "host")).toBe(5);
  });
  it("with no other friendly unit it attaches and copies nothing", () => {
    const alone = makeState({
      p1: { runePool: RICH },
      cards: [as(order.shadySpectacles, "ss"), unit("host", { might: 2, name: "Host" }), unit("foe", { name: "Foe" })],
      permanents: [{ cardId: "ss" }, { cardId: "host" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(activate(alone, "ss", 0, { targets: ["host"] })).state;
    expect(done.permanents.ss?.attachedTo).toBe("host");
    expect(done.permanents.ss?.linkedCopy).toBeUndefined();
    expect(characteristicsOf(done, "host").name).toBe("Host");
  });
  it("attached by another effect, it still asks for its copy; moved on, it asks again", () => {
    const state = board([model("other", "Other", 4)]);
    const context = { controller: "p1" as const, sourceId: "x", targets: ["ss", "host"] };
    const attached = execute(state, { op: "attachGear", gearIndex: 0, unitIndex: 1 }, context);
    expect(attached.pause?.decision.prompt).toMatchObject({ kind: "chooseFromRevealed", legal: ["model", "other"] });
    // The answer comes back under the attaching effect's own context.
    expect(attached.pause?.context.sourceId).toBe("x");
    const linked = execute(attached.state, attached.pause!.resume, { ...attached.pause!.context, answer: ["model"] }).state;
    expect(characteristicsOf(linked, "host").name).toBe("Model");
    // Re-equipped to the unit it was copying: the old copy ends with the old attachment.
    const moved = execute(linked, { op: "attachGear", gearIndex: 0, unitIndex: 1 }, { ...context, targets: ["ss", "model"] });
    expect(characteristicsOf(moved.state, "host").name).toBe("Host");
    expect(moved.pause?.decision.prompt).toMatchObject({ legal: ["host", "other"] });
    const again = execute(moved.state, moved.pause!.resume, { ...moved.pause!.context, answer: ["other"] }).state;
    expect(characteristicsOf(again, "model").name).toBe("Other");
    expect(characteristicsOf(again, "host").name).toBe("Host");
  });
});

describe("engine: a copy carries the source's printed keywords", () => {
  it("takes the copied unit's [Tank] and [Shield 2], drops its own printed [Deflect], keeps a granted keyword", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [
        as(order.shadySpectacles, "ss"),
        unit("host", { might: 2, name: "Host", keywords: ["deflect"], deflect: 2 }),
        unit("model", { might: 6, name: "Model", keywords: ["tank", "shield"], shield: 2 }),
        unit("aura", { abilities: [passive({ target: "friendlyUnits" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" })] }),
      ],
      permanents: [{ cardId: "ss" }, { cardId: "host" }, { cardId: "model" }, { cardId: "aura", controller: "p2" }],
    });
    const granted: GameState = {
      ...state,
      modifiers: [...state.modifiers, { id: "g", targetId: "host", modification: { layer: "ability", op: "grantKeyword", keyword: "ganking" }, duration: "permanent" }],
    };
    expect(keywordsOf(granted, "host").sort()).toEqual(["deflect", "ganking"]);
    const done = settle(activate(granted, "ss", 0, { targets: ["host"] })).state;
    expect(keywordsOf(done, "host").sort()).toEqual(["ganking", "shield", "tank"]);
    const now = characteristicsOf(done, "host");
    expect(now.shield).toBe(2);
    expect(now.deflect).toBe(0);
    // The original is untouched, and the host is itself again once detached.
    expect(keywordsOf(done, "model").sort()).toEqual(["shield", "tank"]);
    const off = execute(done, detach(0), { controller: "p1", sourceId: "x", targets: ["ss"] }).state;
    expect(keywordsOf(off, "host").sort()).toEqual(["deflect", "ganking"]);
    expect(characteristicsOf(off, "host").deflect).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["order-ven"] ?? [])].sort());
  });
});
