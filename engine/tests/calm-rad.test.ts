import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, exhaust, kill, modifyMight, stun } from "../src/builders.js";
import { totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import { legalTargets } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import {
  abilitiesOf,
  characteristicsOf,
  dealsCombatDamage,
  expireModifiers,
  keywordsOf,
  mightOf,
  movementRestricted,
} from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { gearPlayLocations } from "../src/play.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as calm from "../src/decks/calm-rad.js";
import { leonaZealot } from "../src/decks/calm-ogn.js";
import { discipline } from "../src/decks/vex.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { calm: 9, fury: 9 }, universalPower: 9 });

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
const either =
  (...picks: ((options: Action[], state: GameState) => Action | undefined)[]) =>
  (options: Action[], state: GameState) => {
    for (const pick of picks) {
      const found = pick(options, state);
      if (found !== undefined) return found;
    }
    return undefined;
  };
/** Answers a "choose one" prompt with arm `n`, noting what it offered. */
const arm = (n: number, offered: number[][] = []) => (options: Action[], state: GameState) => {
  if (state.pending?.prompt.kind !== "chooseMode") return undefined;
  offered.push([...state.pending.prompt.legal]);
  return options.find((a) => a.type === "decide" && a.targets?.[0] === String(n));
};

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect, extra.keywords?.includes("reaction") ? "reaction" : "default"), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const onTurn = (state: GameState, player: PlayerId, number = 2): GameState => ({ ...state, turn: { player, phase: "main", number } });
const patch = (state: GameState, cardId: CardId, change: Partial<GameState["permanents"][string]>): GameState => ({
  ...state,
  permanents: { ...state.permanents, [cardId]: { ...state.permanents[cardId]!, ...change } },
});
/** Runes on the board for p1, each `exhausted` as given. */
function withRunes(state: GameState, ids: string[], exhausted: boolean): GameState {
  const runes = { ...state.runes };
  const cards = { ...state.cards };
  for (const id of ids) {
    runes[id] = { cardId: id, domain: "calm", exhausted };
    cards[id] = runeCard(id, "calm");
  }
  const seat = seatOf(state, "p1");
  return { ...state, runes, cards, players: { ...state.players, p1: { ...seat, runes: [...seat.runes, ...ids] } } };
}
const triggersOf = (events: GameEvent[], cardId: CardId) =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === cardId).length;
const declined = (events: GameEvent[], cardId: CardId) =>
  events.some((e) => e.type === "abilityDeclined" && e.cardId === cardId);
const hand = (state: GameState, player: PlayerId = "p1") => seatOf(state, player).hand;

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Blossoming Dreamroot", () => {
  it("[Deploy]: played only to a battlefield (R830.1.b, 2026-10-09)", () => {
    const state = makeState({
      p1: { hand: ["dr"], runePool: RICH },
      cards: [as(calm.blossomingDreamroot, "dr")],
      battlefields: ["bf-north", "bf-south"],
    });
    expect(gearPlayLocations(state, "p1", "dr")).toEqual([NORTH, SOUTH]);
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "dr", destination: BASE }).ok).toBe(false);
    const done = settle(playUnit(state, "dr", { destination: NORTH })).state;
    expect(done.permanents.dr?.location).toEqual(NORTH);
  });

  it("when you win a combat here, draw 1", () => {
    const state = onTurn(
      makeState({
        p1: { mainDeck: ["d1"] },
        cards: [as(calm.blossomingDreamroot, "dr"), unit("wall", { might: 5 }), unit("pawn", { might: 1 }), unit("d1")],
        permanents: [{ cardId: "dr", location: NORTH }, { cardId: "wall", location: NORTH }, { cardId: "pawn", controller: "p2" }],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const done = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "pawn", destination: NORTH }));
    expect(done.events.some((e) => e.type === "combatResolved" && e.winner === "p1")).toBe(true);
    expect(hand(done.state)).toEqual(["d1"]);
  });

  it("a combat won at another battlefield draws nothing", () => {
    const state = onTurn(
      makeState({
        p1: { mainDeck: ["d1"] },
        cards: [as(calm.blossomingDreamroot, "dr"), unit("wall", { might: 5 }), unit("pawn", { might: 1 }), unit("d1")],
        permanents: [{ cardId: "dr", location: SOUTH }, { cardId: "wall", location: NORTH }, { cardId: "pawn", controller: "p2" }],
        battlefields: [["bf-north", "p1"], "bf-south"],
      }),
      "p2",
    );
    const done = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "pawn", destination: NORTH }));
    expect(done.events.some((e) => e.type === "combatResolved" && e.winner === "p1")).toBe(true);
    expect(hand(done.state)).toEqual([]);
  });
});

describe("Hunting Blind", () => {
  const board = () =>
    makeState({
      p1: { hand: ["hb"], runePool: RICH },
      cards: [as(calm.huntingBlind, "hb"), unit("ally", { might: 2 }), unit("home", { might: 2 }), unit("foe", { might: 3 })],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "home" }, { cardId: "foe", controller: "p2" }],
      battlefields: ["bf-north", "bf-south"],
    });

  it("[Deploy]: played only to a battlefield", () => {
    expect(gearPlayLocations(board(), "p1", "hb")).toEqual([NORTH, SOUTH]);
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "hb", destination: BASE }).ok).toBe(false);
  });

  it("when you play this, you may move an enemy unit to this battlefield", () => {
    const done = settle(playUnit(board(), "hb", { destination: NORTH }), either(yes, naming("foe")));
    expect(done.state.permanents.hb?.location).toEqual(NORTH);
    expect(done.events.some((e) => e.type === "unitMoved" && e.cardId === "foe" && e.to.kind === "battlefield" && e.to.id === "bf-north")).toBe(true);
  });

  it("the unit moved in fights the friendly unit here, which defends with [Shield 2]", () => {
    // foe (3) attacks ally (2, +2 as a defender): ally survives, foe dies.
    const done = settle(playUnit(board(), "hb", { destination: NORTH }), either(yes, naming("foe")));
    expect(done.events.some((e) => e.type === "combatDamageDealt" && e.defenderMight === 4)).toBe(true);
    expect(done.state.permanents.foe).toBeUndefined();
    expect(done.state.permanents.ally?.location).toEqual(NORTH);
  });

  it("the move is optional", () => {
    const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
    const done = settle(playUnit(board(), "hb", { destination: NORTH }), no).state;
    expect(done.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });

  it("friendly units here have [Shield 2]; units elsewhere and enemy units do not", () => {
    const done = settle(playUnit(board(), "hb", { destination: NORTH }), either(yes, naming("foe"))).state;
    expect(characteristicsOf(done, "ally").shield).toBe(2);
    expect(characteristicsOf(done, "home").shield ?? 0).toBe(0);
    expect(characteristicsOf(done, "foe").shield ?? 0).toBe(0);
  });
});

describe("Invigorating Bloom", () => {
  const board = (allyMight: number) =>
    makeState({
      p1: { hand: ["ib"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(calm.invigoratingBloom, "ib"), unit("ally", { might: allyMight }), unit("d1")],
      permanents: [{ cardId: "ally" }],
    });

  it("when you play this, give a friendly unit +3 [M] this turn; that makes a 2 [M] unit [Mighty], which pays for a draw", () => {
    const played = settle(playUnit(board(2), "ib"), naming("ally")).state;
    expect(mightOf(played, "ally")).toBe(5);
    const drawn = settle(take(played, { type: "activateAbility", playerId: "p1", sourceId: "ib", abilityIndex: 1, costChoices: [["ally"]] })).state;
    expect(hand(drawn)).toEqual(["d1"]);
    expect(drawn.permanents.ally?.exhausted).toBe(true);
    expect(drawn.permanents.ib?.exhausted).toBe(true);
  });

  it("a unit below 5 [M] can't pay the exhaust cost (R708)", () => {
    const state = makeState({
      cards: [as(calm.invigoratingBloom, "ib"), unit("ally", { might: 4 })],
      permanents: [{ cardId: "ib" }, { cardId: "ally" }],
    });
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "ib", abilityIndex: 1, costChoices: [["ally"]] }).ok).toBe(false);
  });
});

describe("Ephemeral Ward", () => {
  const board = () =>
    makeState({
      p1: { hand: ["newbie", "trinket"], runePool: RICH },
      cards: [as(calm.ephemeralWard, "ew"), unit("ally", { might: 2 }), unit("foe", { might: 2 }), unit("newbie", { might: 1 }), gearCard("trinket")],
      permanents: [{ cardId: "ew" }, { cardId: "ally" }, { cardId: "foe", controller: "p2" }],
    });

  it("your units have +2 [M]; an enemy unit does not", () => {
    const state = board();
    expect(mightOf(state, "ally")).toBe(4);
    expect(mightOf(state, "foe")).toBe(2);
  });

  it("when you play a unit, kill this; playing a gear does not", () => {
    const geared = settle(playUnit(board(), "trinket")).state;
    expect(geared.permanents.ew).toBeDefined();
    const done = settle(playUnit(geared, "newbie"));
    expect(done.state.permanents.ew).toBeUndefined();
    expect(seatOf(done.state, "p1").trash).toContain("ew");
    expect(mightOf(done.state, "ally")).toBe(2);
  });
});

describe("Resplendent Rostrum", () => {
  const board = () =>
    makeState({
      p1: { mainDeck: ["d1"], runeDeck: ["r1"], runePool: RICH },
      cards: [as(calm.resplendentRostrum, "rr"), unit("ally", { might: 2 }), unit("d1"), runeCard("r1", "calm")],
      permanents: [{ cardId: "rr" }, { cardId: "ally" }],
    });

  it("Exhaust: draw 1 and channel 1 rune exhausted; becoming exhausted gives a friendly unit +3 [M] this turn", () => {
    const done = settle(take(board(), { type: "activateAbility", playerId: "p1", sourceId: "rr", abilityIndex: 0 }), naming("ally")).state;
    expect(hand(done)).toEqual(["d1"]);
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
    expect(mightOf(done, "ally")).toBe(5);
  });

  it("exhausted by anything else, it still gives the +3", () => {
    const state = makeState({
      p1: { hand: ["tire"], runePool: RICH },
      cards: [as(calm.resplendentRostrum, "rr"), unit("ally", { might: 2 }), spellDoing("tire", exhaust(0), [{ type: "gear" }])],
      permanents: [{ cardId: "rr" }, { cardId: "ally" }],
    });
    const done = settle(play(state, "tire", { targets: ["rr"] }), naming("ally")).state;
    expect(done.permanents.rr?.exhausted).toBe(true);
    expect(mightOf(done, "ally")).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Consult the Heavens", () => {
  it("gives a unit [Shield 2] this turn, then [Predict]", () => {
    const state = makeState({
      p1: { hand: ["ch"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(calm.consultTheHeavens, "ch"), unit("ally", { might: 2 }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "ally" }],
    });
    // R436.1 — the top card is looked at, and recycled here.
    const recycle = (options: Action[], at: GameState) =>
      at.pending?.prompt.kind === "predict" ? options.find((a) => a.type === "decide" && a.targets?.join() === "d1") : undefined;
    const done = settle(play(state, "ch", { targets: ["ally"] }), recycle);
    expect(characteristicsOf(done.state, "ally").shield).toBe(2);
    expect(keywordsOf(done.state, "ally")).toContain("shield");
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "d1"]);
    expect(characteristicsOf(expireModifiers(done.state, "thisTurn"), "ally").shield).toBe(0);
  });
});

describe("Ki Burst", () => {
  const board = (allyExhausted = false) =>
    makeState({
      p1: { hand: ["kb"], runePool: RICH },
      cards: [as(calm.kiBurst, "kb"), unit("ally", { might: 2 }), unit("foe", { might: 3 })],
      permanents: [{ cardId: "ally", exhausted: allyExhausted }, { cardId: "foe", controller: "p2" }],
    });

  it("as an additional cost, exhaust a friendly unit; [Stun] a unit", () => {
    const done = settle(play(board(), "kb", { targets: ["foe"], costChoices: [["ally"]] })).state;
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(done.permanents.foe?.stunned).toBe(true);
  });

  it("the cost is mandatory: without a ready friendly unit it can't be played (R356.2.a, R414.1.b)", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "kb", targets: ["foe"] }).ok).toBe(false);
    expect(applyAction(board(true), { type: "playSpell", playerId: "p1", cardId: "kb", targets: ["foe"], costChoices: [["ally"]] }).ok).toBe(false);
  });
});

describe("Life from Stone", () => {
  it("as an additional cost, exhaust a friendly unit; draw 1 and channel 1 rune exhausted", () => {
    const state = makeState({
      p1: { hand: ["lfs"], mainDeck: ["d1"], runeDeck: ["r1"], runePool: RICH },
      cards: [as(calm.lifeFromStone, "lfs"), unit("ally", { might: 2 }), unit("d1"), runeCard("r1", "calm")],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(play(state, "lfs", { costChoices: [["ally"]] })).state;
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(hand(done)).toEqual(["d1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
  });
});

describe("Battle Preparations", () => {
  const board = () =>
    withRunes(
      makeState({
        p1: { hand: ["bp", "trinket"], runePool: RICH },
        cards: [as(calm.battlePreparations, "bp"), unit("ally", { might: 2 }), gearCard("trinket"), gearCard("relic")],
        permanents: [{ cardId: "ally" }, { cardId: "relic" }],
      }),
      ["r1", "r2", "r3"],
      true,
    );
  const readyRunes = (state: GameState) => seatOf(state, "p1").runes.filter((id) => state.runes[id]?.exhausted === false).length;

  it("[Show Off] a gear from hand: +2 [M] this turn, and ready up to 2 runes", () => {
    const done = settle(play(board(), "bp", { targets: ["ally"], showOff: "trinket" }));
    expect(done.events.some((e) => e.type === "showedOff")).toBe(true);
    expect(mightOf(done.state, "ally")).toBe(4);
    expect(readyRunes(done.state)).toBe(2);
    expect(hand(done.state)).toEqual(["trinket"]);
  });

  it("a friendly gear on the board shows off as well", () => {
    const done = settle(play(board(), "bp", { targets: ["ally"], showOff: "relic" }));
    expect(readyRunes(done.state)).toBe(2);
  });

  it("without showing off, only the +2 [M]", () => {
    const done = settle(play(board(), "bp", { targets: ["ally"] }));
    expect(mightOf(done.state, "ally")).toBe(4);
    expect(readyRunes(done.state)).toBe(0);
  });

  it("a unit is no gear to show off", () => {
    const state = { ...board(), cards: { ...board().cards, extra: unit("extra") }, players: { ...board().players, p1: { ...seatOf(board(), "p1"), hand: ["bp", "extra"] } } };
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "bp", targets: ["ally"], showOff: "extra" }).ok).toBe(false);
  });
});

describe("Command: Attack", () => {
  it("moves a friendly gear with [Deploy] to another battlefield (R830.1.b.2, 2026-10-09)", () => {
    const state = makeState({
      p1: { hand: ["ca"], runePool: RICH },
      cards: [as(calm.commandAttack, "ca"), as(calm.blossomingDreamroot, "dr"), gearCard("plain")],
      permanents: [{ cardId: "dr", location: NORTH }, { cardId: "plain" }],
      battlefields: ["bf-north", "bf-south"],
    });
    // Its own battlefield is no destination, and a gear without [Deploy] is no choice.
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "ca", modes: [0], targets: ["dr", "bf-north"] }).ok).toBe(false);
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "ca", modes: [0], targets: ["plain", "bf-south"] }).ok).toBe(false);
    const done = settle(play(state, "ca", { modes: [0], targets: ["dr", "bf-south"] })).state;
    expect(done.permanents.dr?.location).toEqual(SOUTH);
  });

  it("or looks at the top 5 and draws a gear from among them, recycling the rest", () => {
    const deck = ["d1", "g1", "d2", "d3", "d4", "d5"];
    const state = makeState({
      p1: { hand: ["ca"], mainDeck: deck, runePool: RICH },
      cards: [as(calm.commandAttack, "ca"), unit("d1"), gearCard("g1"), unit("d2"), unit("d3"), unit("d4"), unit("d5")],
    });
    const done = settle(play(state, "ca", { modes: [1] }), naming("g1")).state;
    expect(hand(done)).toEqual(["g1"]);
    expect(seatOf(done, "p1").mainDeck[0]).toBe("d5");
    expect(seatOf(done, "p1").mainDeck).toHaveLength(5);
  });

  it("brings a [Deploy] gear in base back to a battlefield (radiance-rules-update.md, Orianna, Lady of Clockwork)", () => {
    const state = makeState({
      p1: { hand: ["ca"], runePool: RICH },
      cards: [as(calm.commandAttack, "ca"), as(calm.blossomingDreamroot, "dr")],
      permanents: [{ cardId: "dr", location: BASE }],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(play(state, "ca", { modes: [0], targets: ["dr", "bf-north"] })).state;
    expect(done.permanents.dr?.location).toEqual(NORTH);
  });
});

describe("Hunker Down", () => {
  it("readies a friendly unit, which can't move this turn, and draws 1", () => {
    const state = makeState({
      p1: { hand: ["hd"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(calm.hunkerDown, "hd"), unit("ally", { might: 2 }), unit("d1")],
      permanents: [{ cardId: "ally", exhausted: true }],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "hd", { targets: ["ally"] })).state;
    expect(done.permanents.ally?.exhausted).toBe(false);
    expect(movementRestricted(done, "ally")).toBe(true);
    expect(applyAction(done, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }).ok).toBe(false);
    expect(hand(done)).toEqual(["d1"]);
    expect(movementRestricted(expireModifiers(done, "thisTurn"), "ally")).toBe(false);
  });
});

describe("Hush", () => {
  const board = (power: number) => {
    const base = makeState({
      p1: { hand: ["hush"], runePool: RICH },
      cards: [
        as(calm.hush, "hush"),
        unit("zap", { type: "spell", cost: cost({ energy: 1, power: power > 1 ? { fury: 1 } : {}, anyPower: power > 1 ? power - 1 : power }) }),
      ],
    });
    return { ...base, chain: [{ kind: "spell" as const, cardId: "zap", controller: "p2" as const, targets: [] }], priority: "p1" as const };
  };

  it("counters a spell with Power cost [A][A] or more, of any Domain", () => {
    const done = settle(play(board(2), "hush", { targets: ["zap"] }));
    expect(done.events.map((e) => e.type)).toContain("spellCountered");
    expect(seatOf(done.state, "p2").trash).toContain("zap");
  });

  it("a spell with one Power pip is no target", () => {
    const state = board(1);
    expect(legalTargets(state, "p1", { type: "spellOnChain", minPower: 2 })).toEqual([]);
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "hush", targets: ["zap"] }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Entrenched Boar", () => {
  const board = () =>
    makeState({
      p1: { hand: ["boar"], runePool: RICH },
      cards: [as(calm.entrenchedBoar, "boar")],
      battlefields: ["bf-north"],
    });

  it("legalActions offers the play both ways (R371.2: its controller chooses)", () => {
    const plays = legalActions(board(), "p1").filter((a) => a.type === "playUnitFromHand" && a.cardId === "boar");
    expect(plays.some((a) => a.type === "playUnitFromHand" && a.payOptional === true)).toBe(true);
    expect(plays.some((a) => a.type === "playUnitFromHand" && a.payOptional !== true)).toBe(true);
  });

  it("you may have me enter ready; if you do, I can't move this turn", () => {
    const done = settle(playUnit(board(), "boar", { payOptional: true })).state;
    expect(done.permanents.boar?.exhausted).toBe(false);
    expect(movementRestricted(done, "boar")).toBe(true);
    expect(applyAction(done, { type: "standardMove", playerId: "p1", cardId: "boar", destination: NORTH }).ok).toBe(false);
    // "This turn" (R317.2.c).
    expect(movementRestricted(expireModifiers(done, "thisTurn"), "boar")).toBe(false);
  });

  it("if you don't, I enter exhausted and nothing stops me moving", () => {
    const done = settle(playUnit(board(), "boar")).state;
    expect(done.permanents.boar?.exhausted).toBe(true);
    expect(movementRestricted(done, "boar")).toBe(false);
  });

  it("entering ready for another reason is not this replacement: no restriction", () => {
    const state = { ...board(), modifiers: [{ id: "c", targetId: "p1", modification: { layer: "ability" as const, op: "unitsEnterReady" as const }, duration: "thisTurn" as const }] };
    const done = settle(playUnit(state, "boar")).state;
    expect(done.permanents.boar?.exhausted).toBe(false);
    expect(movementRestricted(done, "boar")).toBe(false);
  });

  it("played by an effect (R419.3.b), its controller is asked too", () => {
    const state = makeState({
      p1: { hand: ["raise"], trash: ["boar"], runePool: RICH },
      cards: [as(calm.entrenchedBoar, "boar"), spellDoing("raise", { op: "playFromTrash" })],
    });
    const pay = (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === "pay");
    const done = settle(play(state, "raise"), pay).state;
    expect(done.permanents.boar?.exhausted).toBe(false);
    expect(movementRestricted(done, "boar")).toBe(true);
  });
});

describe("Iridescent Avian", () => {
  it("Exhaust: [Buff] a unit; if it's already buffed, give it +2 [M] this turn instead", () => {
    const state = makeState({
      cards: [as(calm.iridescentAvian, "ia"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ia" }, { cardId: "ally" }],
    });
    const once = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ia", abilityIndex: 0, targets: ["ally"] })).state;
    expect(once.permanents.ally?.buffed).toBe(true);
    expect(mightOf(once, "ally")).toBe(3);
    const twice = settle(take(patch(once, "ia", { exhausted: false }), { type: "activateAbility", playerId: "p1", sourceId: "ia", abilityIndex: 0, targets: ["ally"] })).state;
    expect(twice.permanents.ally?.buffed).toBe(true);
    expect(mightOf(twice, "ally")).toBe(5);
    expect(mightOf(expireModifiers(twice, "thisTurn"), "ally")).toBe(3);
  });
});

describe("Sanctum Conservator", () => {
  const board = (big: CardInstance) =>
    makeState({
      p1: { hand: [big.id], runePool: RICH },
      cards: [as(calm.sanctumConservator, "sc"), big],
      permanents: [{ cardId: "sc", exhausted: true }],
    });

  it("when you play a card with Energy cost [7] or more, ready me (Resplendent Rostrum costs [8])", () => {
    const done = settle(playUnit(board(as(calm.resplendentRostrum, "rr")), "rr")).state;
    expect(done.permanents.sc?.exhausted).toBe(false);
  });

  it("a spell counts, and the printed cost is read whatever was paid", () => {
    const spell = { ...unit("bigSpell", { type: "spell", cost: cost({ energy: 9 }) }), abilities: [activated([], { op: "draw", count: 0 })] };
    const state = board(spell);
    const free: GameState = { ...state, pendingDiscounts: [{ player: "p1", reduce: { energy: 9, power: {}, anyPower: 0 } }] };
    const done = settle(play(free, "bigSpell")).state;
    expect(done.permanents.sc?.exhausted).toBe(false);
  });

  it("a card costing [6] does not", () => {
    const done = settle(playUnit(board(unit("six", { cost: cost({ energy: 6 }) })), "six")).state;
    expect(done.permanents.sc?.exhausted).toBe(true);
  });
});

describe("Stoic Ferryman", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sf"], runePool: RICH },
      cards: [as(calm.stoicFerryman, "sf"), unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });

  it("[Shield 3]", () => {
    expect(characteristicsOf(makeState({ cards: [as(calm.stoicFerryman, "sf")], permanents: [{ cardId: "sf" }] }), "sf").shield).toBe(3);
  });

  it("when you play me to a battlefield, you may move another unit you control here to your base", () => {
    const done = settle(playUnit(board(), "sf", { destination: NORTH }), either(yes, naming("ally"))).state;
    expect(done.permanents.ally?.location).toEqual(BASE);
    expect(done.permanents.sf?.location).toEqual(NORTH);
  });

  it("played to base, nothing triggers", () => {
    const done = settle(playUnit(board(), "sf"));
    expect(triggersOf(done.events, "sf")).toBe(0);
    expect(done.state.permanents.ally?.location).toEqual(NORTH);
  });
});

describe("Storm Raptor", () => {
  const board = (foe: { location?: Location; stunned?: true }) =>
    makeState({
      p1: { hand: ["slay"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(calm.stormRaptor, "raptor"), unit("foe", { might: 2 }), unit("d1"), spellDoing("slay", kill(0), [{ type: "unit" }])],
      permanents: [
        { cardId: "raptor", location: NORTH },
        { cardId: "foe", controller: "p2", location: foe.location ?? NORTH, ...(foe.stunned ? { stunned: true as const } : {}) },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

  it("[Deflect]", () => {
    expect(characteristicsOf(board({}), "raptor").deflect).toBe(1);
  });

  it("when a stunned enemy unit dies here, draw 1", () => {
    const done = settle(play(board({ stunned: true }), "slay", { targets: ["foe"] })).state;
    expect(hand(done)).toEqual(["d1"]);
  });

  it("not for an unstunned unit, nor a stunned one elsewhere", () => {
    expect(hand(settle(play(board({}), "slay", { targets: ["foe"] })).state)).toEqual([]);
    expect(hand(settle(play(board({ stunned: true, location: SOUTH }), "slay", { targets: ["foe"] })).state)).toEqual([]);
  });

  it("stunned and killed in combat here", () => {
    const state = makeState({
      p1: { hand: ["st"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(calm.stormRaptor, "raptor"), unit("foe", { might: 2 }), unit("d1"), spellDoing("st", stun(0), [{ type: "unit" }])],
      permanents: [{ cardId: "raptor" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const stunned = settle(play(state, "st", { targets: ["foe"] })).state;
    const done = settle(take(stunned, { type: "standardMove", playerId: "p1", cardId: "raptor", destination: NORTH })).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(hand(done)).toEqual(["d1"]);
  });

  it("dying in the same combat, it is not there to see it (R383.2.c.2, 2026-10-09)", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [as(calm.stormRaptor, "raptor"), unit("foe", { might: 2 }), unit("brute", { might: 9 }), unit("d1")],
      permanents: [{ cardId: "raptor" }, { cardId: "foe", controller: "p2", location: NORTH, stunned: true }, { cardId: "brute", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "raptor", destination: NORTH }), naming("foe")).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(done.permanents.raptor).toBeUndefined();
    expect(hand(done)).toEqual([]);
  });
});

describe("Watchful Curator", () => {
  const board = (curator = true) =>
    makeState({
      p2: { hand: ["slay"], runePool: pool({ energy: 5 }) },
      cards: [
        ...(curator ? [as(calm.watchfulCurator, "wc")] : []),
        gearCard("trinket"),
        gearCard("blade", { tags: ["Equipment"], attachment: { mightBonus: 1 } }),
        gearCard("post", { keywords: ["deploy"] }),
        gearCard("theirs"),
        unit("ally", { might: 2 }),
        spellDoing("slay", kill(0), [{ type: "gear" }]),
      ],
      permanents: [
        ...(curator ? [{ cardId: "wc" }] : []),
        { cardId: "trinket" },
        { cardId: "ally" },
        { cardId: "blade", attachedTo: "ally" },
        { cardId: "post", location: NORTH },
        { cardId: "theirs", controller: "p2" },
      ],
      battlefields: ["bf-north"],
    });

  it("your gear have [Deflect]: in base, attached, at a battlefield; not units, not an opponent's gear", () => {
    const state = board();
    expect(characteristicsOf(state, "trinket").deflect).toBe(1);
    expect(characteristicsOf(state, "blade").deflect).toBe(1);
    expect(characteristicsOf(state, "post").deflect).toBe(1);
    expect(characteristicsOf(state, "ally").deflect).toBe(0);
    expect(characteristicsOf(state, "wc").deflect).toBe(0);
    expect(characteristicsOf(state, "theirs").deflect).toBe(0);
    expect(characteristicsOf(board(false), "trinket").deflect).toBe(0);
  });

  it("an opponent's spell choosing one of them pays [A] more (R809.1.c)", () => {
    const state = onTurn(board(), "p2");
    expect(totalCostOf(state, "p2", "slay", { targets: ["trinket"] }).anyPower).toBe(1);
    expect(applyAction(state, { type: "playSpell", playerId: "p2", cardId: "slay", targets: ["trinket"] }).ok).toBe(false);
    const paid = { ...state, players: { ...state.players, p2: { ...seatOf(state, "p2"), runePool: pool({ energy: 5, universalPower: 1 }) } } };
    const done = settle(play(paid, "slay", { targets: ["trinket"] }, "p2")).state;
    expect(done.permanents.trinket).toBeUndefined();
    expect(applyAction(onTurn(board(false), "p2"), { type: "playSpell", playerId: "p2", cardId: "slay", targets: ["trinket"] }).ok).toBe(true);
  });
});

describe("Heartening Soul", () => {
  const board = () =>
    makeState({
      p1: { hand: ["hs"], legend: "leg", legendExhausted: true, runePool: RICH },
      cards: [as(calm.hearteningSoul, "hs"), unit("leg", { type: "legend" }), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ally" }],
    });

  it("when you play me, ready a friendly legend (R355.10.g, 2026-10-09: it targets the legend)", () => {
    const state = board();
    expect(legalTargets(state, "p1", { type: "legend", controller: "friendly" })).toEqual(["leg"]);
    expect(legalTargets(state, "p1", { type: "legend", controller: "enemy" })).toEqual([]);
    const done = settle(playUnit(state, "hs"));
    expect(triggersOf(done.events, "hs")).toBe(1);
    expect(seatOf(done.state, "p1").legendExhausted).toBe(false);
  });

  it("friendly legends have \"Exhaust: Give a unit +3 [M] this turn\" while I'm on the board", () => {
    const before = { ...board(), players: { ...board().players, p1: { ...seatOf(board(), "p1"), legendExhausted: false } } };
    expect(abilitiesOf(before, "leg").some((a) => a.kind === "activated")).toBe(false);
    const state = settle(playUnit(before, "hs")).state;
    const index = abilitiesOf(state, "leg").findIndex((a) => a.kind === "activated");
    expect(index).toBeGreaterThanOrEqual(0);
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "leg", abilityIndex: index, targets: ["ally"] })).state;
    expect(mightOf(done, "ally")).toBe(5);
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
    // Gone with Heartening Soul.
    const without: GameState = { ...done, permanents: Object.fromEntries(Object.entries(done.permanents).filter(([id]) => id !== "hs")) };
    expect(abilitiesOf(without, "leg").some((a) => a.kind === "activated")).toBe(false);
  });

  it("an opponent's legend gains nothing", () => {
    const state = makeState({
      p2: { legend: "theirLeg" },
      cards: [as(calm.hearteningSoul, "hs"), unit("theirLeg", { type: "legend" })],
      permanents: [{ cardId: "hs" }],
    });
    expect(abilitiesOf(state, "theirLeg").some((a) => a.kind === "activated")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Champions.
// ---------------------------------------------------------------------------

describe("Ahri, Confident", () => {
  it("[Disarm]: attacking, she gives an enemy unit here -1 [M], and that reduction gives her +1 [M]", () => {
    const state = makeState({
      cards: [as(calm.ahriConfident, "ahri"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "ahri" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(characteristicsOf(state, "ahri").disarm).toBe(1);
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ahri", destination: NORTH }), naming("foe"));
    expect(mightOf(done.state, "foe")).toBe(8);
    expect(done.events.some((e) => e.type === "mightModified" && e.cardId === "ahri" && e.amount === 1)).toBe(true);
  });

  it("a spell of yours giving an enemy unit here -[M] gives her +1 [M]; one elsewhere does not", () => {
    const board = (where: Location) =>
      makeState({
        p1: { hand: ["w"], runePool: RICH },
        cards: [as(calm.ahriConfident, "ahri"), unit("foe", { might: 5 }), spellDoing("w", modifyMight(-2, "thisTurn"), [{ type: "unit" }])],
        permanents: [{ cardId: "ahri", location: NORTH }, { cardId: "foe", controller: "p2", location: where }],
        battlefields: [["bf-north", "p1"], "bf-south"],
      });
    expect(mightOf(settle(play(board(NORTH), "w", { targets: ["foe"] })).state, "ahri")).toBe(5);
    expect(mightOf(settle(play(board(SOUTH), "w", { targets: ["foe"] })).state, "ahri")).toBe(4);
  });

  describe("radiance-rules-update.md: Discipline on a stunned unit beside an enemy Leona, Zealot", () => {
    // The ruling's own cards: p2 plays Discipline ("Give a unit +2 [M] this
    // turn") on their stunned unit at the battlefield where p1's Leona, Zealot
    // ("Stunned enemy units here have -8 [M], to a minimum of 1 [M]") and
    // p1's Ahri stand.
    const board = (foeMight: number) =>
      onTurn(
        makeState({
          p2: { hand: ["disc"], mainDeck: ["d1"], runePool: RICH },
          cards: [as(calm.ahriConfident, "ahri"), { ...leonaZealot, id: "leona" }, { ...discipline, id: "disc" }, unit("foe", { might: foeMight }), unit("d1")],
          permanents: [
            { cardId: "ahri", location: NORTH },
            { cardId: "leona", location: NORTH },
            { cardId: "foe", controller: "p2", location: NORTH, stunned: true },
          ],
          battlefields: [["bf-north", "p1"]],
        }),
        "p2",
      );

    it("a 1 [M] unit goes from a -0 [M] effect to a -2 [M] effect: their Ahri triggers", () => {
      const state = board(1);
      expect(mightOf(state, "foe")).toBe(1);
      const done = settle(play(state, "disc", { targets: ["foe"] }, "p2"));
      expect(mightOf(done.state, "foe")).toBe(1);
      expect(triggersOf(done.events, "ahri")).toBe(1);
      expect(mightOf(done.state, "ahri")).toBe(5);
    });

    it("a 3 [M] unit already had its -2 [M]; no new reduction, no trigger", () => {
      const state = board(3);
      expect(mightOf(state, "foe")).toBe(1);
      const done = settle(play(state, "disc", { targets: ["foe"] }, "p2"));
      expect(mightOf(done.state, "foe")).toBe(1);
      expect(triggersOf(done.events, "ahri")).toBe(0);
      expect(mightOf(done.state, "ahri")).toBe(4);
    });
  });
});

describe("Orianna, Exquisite", () => {
  const board = (gear: { cardId: string; controller?: PlayerId; location?: Location; attachedTo?: string }[]) =>
    makeState({
      cards: [as(calm.oriannaExquisite, "ori"), gearCard("post", { keywords: ["deploy"] }), gearCard("blade", { tags: ["Equipment"], attachment: { mightBonus: 1 } }), unit("ally")],
      permanents: [{ cardId: "ori", location: NORTH }, { cardId: "ally", location: NORTH }, ...gear],
      battlefields: [["bf-north", "p1"]],
    });

  it("[Shield]; she deals no combat damage unless there's a friendly gear here", () => {
    expect(characteristicsOf(board([]), "ori").shield).toBe(1);
    expect(dealsCombatDamage(board([]), "ori")).toBe(false);
    expect(dealsCombatDamage(board([{ cardId: "post", location: NORTH }]), "ori")).toBe(true);
    // An Equipment attached to a unit here is a gear here (R718).
    expect(dealsCombatDamage(board([{ cardId: "blade", location: NORTH, attachedTo: "ally" }]), "ori")).toBe(true);
    // A friendly gear elsewhere, or an enemy gear here, is not one.
    expect(dealsCombatDamage(board([{ cardId: "post", location: BASE }]), "ori")).toBe(false);
    expect(dealsCombatDamage(board([{ cardId: "post", controller: "p2", location: NORTH }]), "ori")).toBe(false);
  });

  it("in a combat without a gear here, she deals nothing", () => {
    const state = makeState({
      cards: [as(calm.oriannaExquisite, "ori"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "ori" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ori", destination: NORTH })).state;
    expect(done.permanents.foe?.damage ?? 0).toBe(0);
    expect(done.permanents.foe).toBeDefined();
  });
});

describe("Riven, Broken Blade", () => {
  /** `tire` exhausts a unit: the ways she becomes exhausted, three times over. */
  const board = (options: { buffed?: true; foe?: boolean } = {}) => {
    const state = makeState({
      p1: { hand: ["tire1", "tire2", "tire3", "hd"], mainDeck: ["d1"], runePool: RICH },
      cards: [
        as(calm.rivenBrokenBlade, "riven"),
        unit("foe", { might: 3 }),
        unit("d1"),
        spellDoing("tire1", exhaust(0), [{ type: "unit" }]),
        spellDoing("tire2", exhaust(0), [{ type: "unit" }]),
        spellDoing("tire3", exhaust(0), [{ type: "unit" }]),
        as(calm.hunkerDown, "hd"),
      ],
      permanents: [{ cardId: "riven" }, ...(options.foe === false ? [] : [{ cardId: "foe", controller: "p2" as const }])],
    });
    return options.buffed === true ? patch(state, "riven", { buffed: true }) : state;
  };

  it("unbuffed, any arm can be chosen, since a spend is paid as it resolves (Radiance FAQ, item 8); \"[Buff] me\" buffs her", () => {
    const offered: number[][] = [];
    const done = settle(play(board(), "tire1", { targets: ["riven"] }), arm(0, offered));
    expect(offered).toEqual([[0, 1, 2]]);
    expect(done.state.permanents.riven?.buffed).toBe(true);
  });

  it("buffed: spend her buff to [Stun] an enemy unit (R383.3.b: paid as it resolves, Radiance FAQ, item 8)", () => {
    const offered: number[][] = [];
    const done = settle(play(board({ buffed: true }), "tire1", { targets: ["riven"] }), either(arm(1, offered), naming("foe")));
    expect(offered).toEqual([[0, 1, 2]]);
    expect(done.state.permanents.foe?.stunned).toBe(true);
    expect(done.state.permanents.riven?.buffed).toBeUndefined();
    expect(done.events.some((e) => e.type === "buffSpent" && e.cardId === "riven")).toBe(true);
  });

  it("an arm with no enemy unit to [Stun] is not offered (R355.8)", () => {
    const offered: number[][] = [];
    settle(play(board({ buffed: true, foe: false }), "tire1", { targets: ["riven"] }), arm(0, offered));
    expect(offered).toEqual([[0, 2]]);
  });

  it("an arm chosen this turn is not offered again; spend her buff to ready her; with nothing left the ability does nothing", () => {
    const first = settle(play(board(), "tire1", { targets: ["riven"] }), arm(0));
    expect(first.state.permanents.riven?.buffed).toBe(true);
    // Hunker Down readies her (and keeps her from moving).
    const readied = settle(play(first.state, "hd", { targets: ["riven"] })).state;
    expect(readied.permanents.riven?.exhausted).toBe(false);

    const offered: number[][] = [];
    const second = settle(play(readied, "tire2", { targets: ["riven"] }), arm(2, offered));
    expect(offered).toEqual([[1, 2]]);
    expect(second.state.permanents.riven?.exhausted).toBe(false);
    expect(second.state.permanents.riven?.buffed).toBeUndefined();

    // The stun arm alone is left, and with no buff left to spend it does nothing.
    const third = settle(play(second.state, "tire3", { targets: ["riven"] }), arm(1, offered));
    expect(offered[1]).toEqual([1]);
    expect(third.state.permanents.riven?.exhausted).toBe(true);
    expect(third.state.permanents.riven?.buffed).toBeUndefined();
    expect(third.state.permanents.foe?.stunned).toBeUndefined();
  });

  it("becoming exhausted by a cost counts: Ki Burst's", () => {
    const state = makeState({
      p1: { hand: ["kb"], runePool: RICH },
      cards: [as(calm.rivenBrokenBlade, "riven"), as(calm.kiBurst, "kb"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "riven" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(play(state, "kb", { targets: ["foe"], costChoices: [["riven"]] }), arm(0));
    expect(done.state.permanents.riven?.buffed).toBe(true);
    expect(done.state.permanents.foe?.stunned).toBe(true);
  });

  it("a Standard Move exhausts her too", () => {
    const state = makeState({
      cards: [as(calm.rivenBrokenBlade, "riven")],
      permanents: [{ cardId: "riven" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "riven", destination: NORTH }), arm(0));
    expect(done.state.permanents.riven?.buffed).toBe(true);
  });
});

describe("an arm's own cost on a triggered ability (Mode.costs, R383.3.b)", () => {
  // Test-local: "When I become exhausted, choose one: Draw 1. / Pay [2] to draw 2."
  const tinker: CardInstance = unit("tinker", {
    might: 2,
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "exhausted", subject: "self" },
        effect: { op: "draw", count: 1 },
        modes: [{ effect: { op: "draw", count: 1 } }, { effect: { op: "draw", count: 2 }, costs: [{ kind: "pay", cost: cost({ energy: 2 }) }] }],
      },
    ],
  });
  const board = (energy: number) =>
    makeState({
      p1: { hand: ["tire"], mainDeck: ["d1", "d2", "d3"], runePool: pool({ energy: energy + 1 }) },
      cards: [tinker, spellDoing("tire", exhaust(0), [{ type: "unit" }], { cost: cost({ energy: 1 }) }), unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "tinker" }],
    });

  it("is paid when that arm is taken", () => {
    const offered: number[][] = [];
    const done = settle(play(board(2), "tire", { targets: ["tinker"] }), arm(1, offered));
    expect(offered).toEqual([[0, 1]]);
    expect(hand(done.state)).toEqual(["d1", "d2"]);
    expect(done.state.players.p1?.runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(0);
  });

  it("an arm whose cost can't be paid is not offered", () => {
    const offered: number[][] = [];
    const done = settle(play(board(0), "tire", { targets: ["tinker"] }), arm(0, offered));
    expect(offered).toEqual([[0]]);
    expect(hand(done.state)).toEqual(["d1"]);
  });
});

describe("K'Sante, Dauntless", () => {
  it("when I attack, double the [Shield] of a unit you control here this turn: himself", () => {
    const state = makeState({
      cards: [as(calm.kSanteDauntless, "ks"), unit("foe", { might: 1 })],
      permanents: [{ cardId: "ks" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(characteristicsOf(state, "ks").shield).toBe(1);
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ks", destination: NORTH }), naming("ks"));
    expect(triggersOf(done.events, "ks")).toBe(1);
    expect(characteristicsOf(done.state, "ks").shield).toBe(2);
  });

  it("when I defend: a [Shield 2] unit here goes to [Shield 4], and defends with it", () => {
    const state = onTurn(
      makeState({
        cards: [as(calm.kSanteDauntless, "ks"), unit("guard", { might: 1, keywords: ["shield"], shield: 2 }), unit("raider", { might: 1 })],
        permanents: [{ cardId: "ks", location: NORTH }, { cardId: "guard", location: NORTH }, { cardId: "raider", controller: "p2" }],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const done = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH }), naming("guard"));
    expect(characteristicsOf(done.state, "guard").shield).toBe(4);
    expect(done.state.permanents.raider).toBeUndefined();
  });

  it("a unit with no [Shield] gains none: twice nothing is nothing", () => {
    const state = makeState({
      cards: [as(calm.kSanteDauntless, "ks"), unit("plain", { might: 2 }), unit("foe", { might: 1 })],
      permanents: [{ cardId: "ks" }, { cardId: "plain" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ks", destination: NORTH, alsoMove: ["plain"] }), naming("plain"));
    expect(triggersOf(done.events, "ks")).toBe(1);
    expect(keywordsOf(done.state, "plain")).not.toContain("shield");
  });
});

// ---------------------------------------------------------------------------
// R355.8: a trigger with no legal target leaves the chain alone, not with the
// triggers above it (actions.ts `awaitDecisions`).
// ---------------------------------------------------------------------------

describe("a targetless trigger under newer ones from the same batch", () => {
  // Test-local: "When you play me, deal 1 to an enemy unit. When you play me,
  // draw 1." Both trigger together (R383.3.d) and go on in board order, so
  // the targeting one is the older, and is asked first (R337.1.b).
  const twin: CardInstance = unit("twin", {
    might: 2,
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "unitPlayed", subject: "self" },
        targeting: { filters: [{ type: "unit", controller: "enemy" }] },
        effect: { op: "dealDamage", amount: 1, targetIndex: 0 },
      },
      { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: { op: "draw", count: 1 } },
    ],
  });
  /** A second source in the same batch: "When you play a unit, draw 1." */
  const scribe: CardInstance = unit("scribe", {
    might: 1,
    abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "friendly" }, effect: { op: "draw", count: 1 } }],
  });

  it("with no enemy unit, only the targeting trigger is dropped; the draw still resolves", () => {
    const state = makeState({
      p1: { hand: ["twin"], mainDeck: ["d1"], runePool: RICH },
      cards: [twin, unit("d1")],
    });
    const played = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "twin" });
    expect(played.events.filter((e) => e.type === "abilityDeclined" && e.cardId === "twin")).toHaveLength(1);
    expect(played.state.chain).toHaveLength(1);
    const done = settle(played);
    expect(hand(done.state)).toEqual(["d1"]);
  });

  it("and another card's trigger above it survives too", () => {
    const state = makeState({
      p1: { hand: ["twin"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [twin, scribe, unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "scribe" }],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "twin" }));
    expect(hand(done.state)).toEqual(["d1", "d2"]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["calm-rad"] ?? [])].sort());
  });
});
