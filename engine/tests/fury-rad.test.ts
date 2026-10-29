import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, draw, kill, ready, returnToHand } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as fury from "../src/decks/fury-rad.js";
import { warwickHunter } from "../src/decks/body-ogn.js";
import { cataclysmicDuel } from "../src/decks/body-ven.js";
import { annieFiery } from "../src/decks/champions.js";
import { disintegrate } from "../src/decks/fury-ogn.js";
import { noxianGuillotine } from "../src/decks/multi.js";
import { deathgrip } from "../src/decks/order-sfd.js";
import { theRuination } from "../src/decks/order-unl.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { fury: 9 }, universalPower: 9 });
const DECK = ["d1", "d2", "d3", "d4", "d5", "d6"];
const DECK2 = ["e1", "e2", "e3", "e4", "e5", "e6"];
const FILLER = [...DECK, ...DECK2].map((id) => unit(id));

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
/** Answers each question with the first of `ids` it offers. */
const answering = (...ids: CardId[]) => (options: Action[]) => {
  for (const id of ids) {
    const found = options.find((a) => a.type === "decide" && a.targets?.includes(id));
    if (found !== undefined) return found;
  }
  return options.find((a) => a.type === "decide" && a.perform === true);
};

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playUnitFromHand", playerId, cardId, ...extra });
const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const named = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const turnOf = (state: GameState, player: PlayerId): GameState => ({ ...state, turn: { player, phase: "main", number: 2 } });
const poolOf = (state: GameState, player: PlayerId = "p1") => {
  const buckets = seatOf(state, player).runePool.buckets;
  return {
    energy: buckets.reduce((sum, b) => sum + b.energy, 0),
    any: buckets.reduce((sum, b) => sum + b.universalPower, 0),
  };
};

// ---------------------------------------------------------------------------
// Bombs: Amateur Demolitionist, Ziggs, Short-Fused.
// ---------------------------------------------------------------------------

describe("Amateur Demolitionist", () => {
  const board = (battlefields: string[]) =>
    makeState({
      p1: { hand: ["demo"], runePool: RICH, mainDeck: DECK },
      cards: [as(fury.amateurDemolitionist, "demo"), ...FILLER],
      battlefields,
    });

  it("plays a Bomb gear token to the only battlefield", () => {
    const done = settle(playUnit(board(["bf-north"]), "demo")).state;
    expect(named(done, "Bomb").map((p) => p.location)).toEqual([NORTH]);
    expect(done.permanents.demo?.location).toEqual(BASE);
  });

  it("asks which battlefield when there are two (R830.1.b)", () => {
    const asked: string[][] = [];
    const done = settle(playUnit(board(["bf-north", "bf-south"]), "demo"), (options, state) => {
      if (state.pending?.prompt.kind === "chooseFromRevealed") asked.push([...state.pending.prompt.legal]);
      return naming("bf-south")(options);
    }).state;
    expect(asked).toEqual([["bf-north", "bf-south"]]);
    expect(named(done, "Bomb").map((p) => p.location)).toEqual([SOUTH]);
  });
});

describe("Ziggs, Short-Fused", () => {
  /** A Bomb of p1's at bf-north beside an enemy, and a spell that kills a gear. */
  const board = (withZiggs: boolean, extra: CardInstance[] = []) =>
    makeState({
      p1: { hand: ["smash", "zap"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [
        as(fury.ziggsShortFused, "ziggs"),
        spellDoing("smash", kill(0), [{ type: "gear" }]),
        spellDoing("zap", dealDamage(2, 0), [{ type: "unit" }]),
        unit("foe", { might: 9 }),
        ...extra,
        ...FILLER,
      ],
      permanents: [
        ...(withZiggs ? [{ cardId: "ziggs" }] : []),
        { cardId: "foe", controller: "p2" as const, location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
  const withBomb = (state: GameState): GameState =>
    settle({ state: execute(state, { op: "createToken", token: "bomb", count: 1 }, { controller: "p1", sourceId: "x", targets: [] }).state, events: [] }).state;
  const bombId = (state: GameState) => named(state, "Bomb")[0]!.cardId;

  it("plays a Bomb gear token to a battlefield", () => {
    const state = makeState({ p1: { hand: ["ziggs"], runePool: RICH, mainDeck: DECK }, cards: [as(fury.ziggsShortFused, "ziggs"), ...FILLER], battlefields: ["bf-north"] });
    const done = settle(playUnit(state, "ziggs")).state;
    expect(named(done, "Bomb").map((p) => p.location)).toEqual([NORTH]);
  });

  it("a friendly gear's ability deals 1 Bonus Damage: a Bomb's Deathknell deals 3 (R712)", () => {
    const state = withBomb(board(true));
    const done = settle(play(state, "smash", { targets: [bombId(state)] })).state;
    expect(done.permanents.foe?.damage).toBe(3);
  });

  it("without Ziggs the Bomb deals 2", () => {
    const state = withBomb(board(false));
    const done = settle(play(state, "smash", { targets: [bombId(state)] })).state;
    expect(done.permanents.foe?.damage).toBe(2);
  });

  it("a spell's damage, and an enemy gear's, get no Bonus Damage from him", () => {
    const zapped = settle(play(board(true), "zap", { targets: ["foe"] })).state;
    expect(zapped.permanents.foe?.damage).toBe(2);
    const rod = gearCard("rod", { abilities: [activated([], dealDamage(1, 0))] });
    const theirs = makeState({
      cards: [as(fury.ziggsShortFused, "ziggs"), rod, unit("mine", { might: 5 })],
      permanents: [{ cardId: "ziggs" }, { cardId: "mine" }, { cardId: "rod", controller: "p2" }],
    });
    const hit = execute(theirs, dealDamage(1, 0), { controller: "p2", sourceId: "rod", targets: ["mine"] }).state;
    expect(hit.permanents.mine?.damage).toBe(1);
    const own = execute({ ...theirs, permanents: { ...theirs.permanents, rod: { ...theirs.permanents.rod!, controller: "p1" } } }, dealDamage(1, 0), {
      controller: "p1",
      sourceId: "rod",
      targets: ["mine"],
    }).state;
    expect(own.permanents.mine?.damage).toBe(2);
  });

  it("a friendly unit's ability gets none; a friendly [Deploy] gear's at a battlefield gets it", () => {
    const state = makeState({
      cards: [
        as(fury.ziggsShortFused, "ziggs"),
        unit("slinger", { abilities: [activated([], dealDamage(1, 0))] }),
        gearCard("tower", { keywords: ["deploy"], abilities: [activated([], dealDamage(1, 0))] }),
        unit("foe", { might: 9 }),
      ],
      permanents: [
        { cardId: "ziggs" },
        { cardId: "slinger" },
        { cardId: "tower", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const byUnit = execute(state, dealDamage(1, 0), { controller: "p1", sourceId: "slinger", targets: ["foe"] }).state;
    expect(byUnit.permanents.foe?.damage).toBe(1);
    const byGear = execute(state, dealDamage(1, 0), { controller: "p1", sourceId: "tower", targets: ["foe"] }).state;
    expect(byGear.permanents.foe?.damage).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Units played: Bilgewater Tracker, War Scout, Antagonistic Apparatus,
// Incorrigible Construct, Lingering Animus, Shimmering Swimmer.
// ---------------------------------------------------------------------------

describe("Bilgewater Tracker", () => {
  const board = () =>
    makeState({
      p1: { hand: ["bt"], runePool: RICH },
      cards: [as(fury.bilgewaterTracker, "bt"), unit("a", { might: 3 }), unit("b", { might: 3 }), unit("c", { might: 3 })],
      permanents: [
        { cardId: "a", controller: "p2" },
        { cardId: "b", controller: "p2" },
        { cardId: "c", controller: "p2" },
      ],
    });

  it("deals 1 to each of two units", () => {
    const done = settle(playUnit(board(), "bt"), (options, state) => {
      const prompt = state.pending?.prompt;
      if (prompt?.kind !== "chooseTargets") return undefined;
      return naming(prompt.index === 0 ? "a" : "b")(options);
    }).state;
    expect([done.permanents.a?.damage, done.permanents.b?.damage, done.permanents.c?.damage]).toEqual([1, 1, 0]);
  });

  it("'up to 2': it may choose none, and never the same unit twice (R355.13)", () => {
    const seen: string[][] = [];
    const done = settle(playUnit(board(), "bt"), (options, state) => {
      const prompt = state.pending?.prompt;
      if (prompt?.kind === "chooseTargets" && prompt.index === 1) seen.push([...prompt.legal]);
      return prompt?.kind === "chooseTargets" && prompt.index === 0 ? naming("a")(options) : naming("none")(options);
    }).state;
    expect(seen[0]).not.toContain("a");
    expect(seen[0]).toContain("none");
    expect(done.permanents.a?.damage).toBe(1);
    expect(done.permanents.b?.damage).toBe(0);
  });
});

describe("War Scout", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ws"], runePool: pool({ energy: 4, power: { fury: 1 } }) },
      cards: [as(fury.warScout, "ws"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ally" }],
    });

  it("gives a unit +2 [M] this turn", () => {
    const done = settle(playUnit(board(), "ws"), naming("ally")).state;
    expect(mightOf(done, "ally")).toBe(4);
    expect(done.permanents.ws?.exhausted).toBe(true);
  });

  it("[Accelerate]: paying [1][Fury] more has it enter ready (R805)", () => {
    const step = playUnit(board(), "ws", { payOptional: true });
    expect(step.events).toContainEqual({ type: "costPaid", playerId: "p1", cardId: "ws", cost: { energy: 4, power: { fury: 1 }, anyPower: 0 } });
    expect(settle(step, naming("ally")).state.permanents.ws?.exhausted).toBe(false);
  });
});

describe("Antagonistic Apparatus", () => {
  it("enters ready, and plays a ready 3 [M] Mech token where it was played", () => {
    const state = makeState({
      p1: { hand: ["aa"], runePool: RICH },
      cards: [as(fury.antagonisticApparatus, "aa"), unit("held")],
      permanents: [{ cardId: "held", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playUnit(state, "aa", { destination: NORTH })).state;
    expect(done.permanents.aa).toMatchObject({ exhausted: false, location: NORTH });
    const mechs = named(done, "Mech");
    expect(mechs.map((p) => ({ at: p.location, exhausted: p.exhausted, might: mightOf(done, p.cardId) }))).toEqual([
      { at: NORTH, exhausted: false, might: 3 },
    ]);
  });
});

describe("Incorrigible Construct", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ic", "spare"], runePool: RICH },
      cards: [as(fury.incorrigibleConstruct, "ic"), unit("spare", { tags: ["Mech"] }), unit("onBoard", { tags: ["Mech"] }), unit("plain")],
      permanents: [{ cardId: "onBoard" }, { cardId: "plain" }],
    });

  it("[Show Off] a Mech from hand: it enters ready (R832.1.c.1)", () => {
    const done = settle(playUnit(board(), "ic", { showOff: "spare" }));
    expect(done.state.permanents.ic?.exhausted).toBe(false);
    expect(done.events.some((e) => e.type === "showedOff")).toBe(true);
  });

  it("or a friendly Mech on the board; a non-Mech is no answer", () => {
    expect(settle(playUnit(board(), "ic", { showOff: "onBoard" })).state.permanents.ic?.exhausted).toBe(false);
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "ic", showOff: "plain" }).ok).toBe(false);
  });

  it("not showing off, it enters exhausted", () => {
    expect(settle(playUnit(board(), "ic")).state.permanents.ic?.exhausted).toBe(true);
  });
});

describe("Lingering Animus", () => {
  const board = () =>
    makeState({
      p1: { hand: ["smash", "la"], runePool: RICH },
      cards: [as(fury.lingeringAnimus, "la"), spellDoing("smash", kill(0), [{ type: "gear" }]), gearCard("trinket"), gearCard("theirs")],
      permanents: [{ cardId: "trinket" }, { cardId: "theirs", controller: "p2" }],
    });

  it("enters exhausted when nothing of yours has died this turn", () => {
    expect(settle(playUnit(board(), "la")).state.permanents.la?.exhausted).toBe(true);
  });

  it("enters ready once a friendly gear has died this turn", () => {
    const killed = settle(play(board(), "smash", { targets: ["trinket"] })).state;
    expect(settle(playUnit(killed, "la")).state.permanents.la?.exhausted).toBe(false);
  });

  it("an enemy gear dying does not count", () => {
    const killed = settle(play(board(), "smash", { targets: ["theirs"] })).state;
    expect(settle(playUnit(killed, "la")).state.permanents.la?.exhausted).toBe(true);
  });
});

describe("Shimmering Swimmer", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(fury.shimmeringSwimmer, "ss"), gearCard("trinket"), unit("foe", { might: 5 })],
      permanents: [{ cardId: "trinket" }, { cardId: "foe", controller: "p2" }],
    });

  it("killing a friendly gear as it is played, it deals 2 to a unit", () => {
    const done = settle(playUnit(board(), "ss", { payOptional: true, costChoices: [["trinket"]] }), naming("foe")).state;
    expect(done.permanents.trinket).toBeUndefined();
    expect(done.permanents.foe?.damage).toBe(2);
  });

  it("without the additional cost, nothing is dealt", () => {
    const done = settle(playUnit(board(), "ss")).state;
    expect(done.permanents.trinket).toBeDefined();
    expect(done.permanents.foe?.damage).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Akali, Brash; Coalesced Energy; Drakehound Packmaster.
// ---------------------------------------------------------------------------

describe("Akali, Brash", () => {
  const board = (movedBefore: number) => {
    const base = makeState({
      p1: { mainDeck: ["top", "d2"] },
      cards: [as(fury.akaliBrash, "akali"), unit("top", { cost: cost({ energy: 1 }) }), unit("d2")],
      permanents: [{ cardId: "akali" }],
      battlefields: [["bf-north", "p1"]],
    });
    return { ...base, permanents: { ...base.permanents, akali: { ...base.permanents.akali!, movesThisTurn: movedBefore } } };
  };
  const move = (state: GameState) => settle(take(state, { type: "standardMove", playerId: "p1", cardId: "akali", destination: NORTH })).state;

  it("the first time she moves each turn, [Add] [1][A]", () => {
    const done = move(board(0));
    expect(poolOf(done)).toEqual({ energy: 1, any: 1 });
    expect(seatOf(done, "p1").banished).toEqual([]);
  });

  it("the [Add] resolves as it triggers, off the chain (R430.2 / R430.2.a (2026-10-09))", () => {
    const step = take(board(0), { type: "standardMove", playerId: "p1", cardId: "akali", destination: NORTH });
    expect(poolOf(step.state)).toEqual({ energy: 1, any: 1 });
    expect(step.state.chain.some((item) => item.kind === "trigger" && item.sourceId === "akali")).toBe(false);
  });

  it("the second time, banish the top card of your Main Deck; you may play it", () => {
    const done = move(board(1));
    expect(poolOf(done)).toEqual({ energy: 0, any: 0 });
    expect(seatOf(done, "p1").banished).toEqual(["top"]);
    const withEnergy: GameState = { ...done, players: { ...done.players, p1: { ...seatOf(done, "p1"), runePool: pool({ energy: 1 }) } } };
    expect(legalActions(withEnergy, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "top")).toBe(true);
  });

  it("a third move does neither", () => {
    const done = move(board(2));
    expect(poolOf(done)).toEqual({ energy: 0, any: 0 });
    expect(seatOf(done, "p1").banished).toEqual([]);
  });
});

describe("Coalesced Energy", () => {
  it("at the end of your turn, recycles all your runes, then channels 4 runes exhausted", () => {
    const base = makeState({
      p1: { mainDeck: DECK, runes: ["r1", "r2", "r3"], runeDeck: ["n1", "n2", "n3", "n4", "n5"] },
      p2: { mainDeck: DECK2 },
      cards: [
        as(fury.coalescedEnergy, "ce"),
        ...["r1", "r2", "r3", "n1", "n2", "n3", "n4", "n5"].map((id) => runeCard(id, "fury")),
        ...FILLER,
      ],
      permanents: [{ cardId: "ce" }],
    });
    const state: GameState = {
      ...base,
      runes: {
        r1: { cardId: "r1", domain: "fury", exhausted: true },
        r2: { cardId: "r2", domain: "fury", exhausted: false },
        r3: { cardId: "r3", domain: "fury", exhausted: true },
      },
    };
    const done = settle(take(state, { type: "endTurn", playerId: "p1" }));
    const p1 = seatOf(done.state, "p1");
    expect(p1.runes).toEqual(["n1", "n2", "n3", "n4"]);
    expect(p1.runes.every((id) => done.state.runes[id]?.exhausted === true)).toBe(true);
    expect(p1.runeDeck).toEqual(["n5", "r1", "r2", "r3"]);
    expect(done.events.filter((e) => e.type === "runeRecycled").length).toBe(3);
  });

  it("runes of different Domains go under the deck in the order their owner chooses (R417.5.a (2026-10-09))", () => {
    const base = makeState({
      p1: { mainDeck: DECK, runes: ["r1", "r2", "r3", "r4"], runeDeck: ["n1", "n2", "n3", "n4"] },
      p2: { mainDeck: DECK2 },
      cards: [
        as(fury.coalescedEnergy, "ce"),
        runeCard("r1", "fury"),
        runeCard("r2", "chaos"),
        runeCard("r3", "fury"),
        runeCard("r4", "chaos"),
        ...["n1", "n2", "n3", "n4"].map((id) => runeCard(id, "fury")),
        ...FILLER,
      ],
      permanents: [{ cardId: "ce" }],
    });
    const state: GameState = {
      ...base,
      runes: {
        r1: { cardId: "r1", domain: "fury", exhausted: true },
        r2: { cardId: "r2", domain: "chaos", exhausted: true },
        r3: { cardId: "r3", domain: "fury", exhausted: false },
        r4: { cardId: "r4", domain: "chaos", exhausted: true },
      },
    };
    const asked: string[][] = [];
    const done = settle(take(state, { type: "endTurn", playerId: "p1" }), (options, s) => {
      if (s.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      asked.push([...s.pending.prompt.legal]);
      return naming(["r2", "r1", "r4"][asked.length - 1]!)(options);
    }).state;
    // One of each Domain is offered; once the rest agree, nothing is asked.
    expect(asked).toEqual([
      ["r1", "r2"],
      ["r1", "r4"],
      ["r3", "r4"],
    ]);
    expect(seatOf(done, "p1").runeDeck).toEqual(["r2", "r1", "r4", "r3"]);
    expect(seatOf(done, "p1").runes).toEqual(["n1", "n2", "n3", "n4"]);
  });
});

describe("Drakehound Packmaster", () => {
  it("reveals the top of each opponent's deck, banishes the one chosen and plays it for you, ignoring its cost", () => {
    const state = makeState({
      p1: { hand: ["dp"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: ["loot", "e2"] },
      cards: [as(fury.drakehoundPackmaster, "dp"), unit("loot", { might: 4, cost: cost({ energy: 6 }) }), ...FILLER],
    });
    const done = settle(playUnit(state, "dp"), naming("loot")).state;
    expect(done.permanents.loot).toMatchObject({ controller: "p1", owner: "p2", location: BASE });
    expect(seatOf(done, "p2").mainDeck).toEqual(["e2"]);
  });

  it("with three opponents, the ones not chosen are recycled", () => {
    const state = makeState({
      p1: { hand: ["dp"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: ["a2", "b2"] },
      p3: { mainDeck: ["a3", "b3"] },
      p4: { mainDeck: ["a4", "b4"] },
      cards: [as(fury.drakehoundPackmaster, "dp"), ...["a2", "b2", "a3", "b3", "a4", "b4"].map((id) => unit(id)), ...FILLER],
    });
    const asked: string[][] = [];
    const done = settle(playUnit(state, "dp"), (options, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed" && s.pending.prompt.legal.includes("a3")) asked.push([...s.pending.prompt.legal]);
      return naming("a3")(options);
    }).state;
    expect(asked[0]?.sort()).toEqual(["a2", "a3", "a4"]);
    expect(done.permanents.a3?.controller).toBe("p1");
    expect(seatOf(done, "p2").mainDeck).toEqual(["b2", "a2"]);
    expect(seatOf(done, "p4").mainDeck).toEqual(["b4", "a4"]);
  });
});

// ---------------------------------------------------------------------------
// Firebrand Raider.
// ---------------------------------------------------------------------------

describe("Firebrand Raider", () => {
  const board = (raiderOnBoard: boolean) =>
    makeState({
      p1: { hand: ["fr", "mine"], runePool: RICH, mainDeck: DECK },
      p2: { hand: ["theirs"], runePool: RICH, mainDeck: DECK2 },
      cards: [as(fury.firebrandRaider, "fr"), unit("mine"), unit("theirs"), unit("tiredFoe"), unit("tiredMine"), ...FILLER],
      permanents: [
        ...(raiderOnBoard ? [{ cardId: "fr" }] : []),
        { cardId: "tiredFoe", controller: "p2" as const, exhausted: true },
        { cardId: "tiredMine", exhausted: true },
      ],
    });

  it("enters ready, and readies all enemy units as it is played", () => {
    const done = settle(playUnit(board(false), "fr")).state;
    expect(done.permanents.fr?.exhausted).toBe(false);
    expect(done.permanents.tiredFoe?.exhausted).toBe(false);
    expect(done.permanents.tiredMine?.exhausted).toBe(true);
  });

  it("other units enter ready, whoever plays them", () => {
    const mine = settle(playUnit(board(true), "mine")).state;
    expect(mine.permanents.mine?.exhausted).toBe(false);
    const theirs = settle(playUnit(turnOf(board(true), "p2"), "theirs", {}, "p2")).state;
    expect(theirs.permanents.theirs?.exhausted).toBe(false);
  });

  it("a unit token is a unit and enters ready; a gear token is not one and is unchanged", () => {
    const made = execute(board(true), { op: "createToken", token: "recruit", count: 1, to: "base" }, { controller: "p2", sourceId: "x", targets: [] }).state;
    expect(named(made, "Recruit").map((p) => p.exhausted)).toEqual([false]);
    const gold = execute(board(true), { op: "createToken", token: "gold", count: 1 }, { controller: "p1", sourceId: "x", targets: [] }).state;
    expect(named(gold, "Gold").map((p) => p.exhausted)).toEqual([true]);
  });

  it("units don't ready during the Awaken Phase; runes still do, and an effect may still ready a unit", () => {
    const base = turnOf(board(true), "p2");
    const state: GameState = {
      ...base,
      cards: { ...base.cards, rune: runeCard("rune", "fury") },
      runes: { rune: { cardId: "rune", domain: "fury", exhausted: true } },
      players: { ...base.players, p1: { ...seatOf(base, "p1"), runes: ["rune"] } },
      permanents: { ...base.permanents, fr: { ...base.permanents.fr!, exhausted: true } },
    };
    const mine = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(mine.turn.player).toBe("p1");
    expect(mine.permanents.tiredMine?.exhausted).toBe(true);
    expect(mine.permanents.fr?.exhausted).toBe(true);
    expect(mine.runes.rune?.exhausted).toBe(false);
    const readied = execute(mine, ready(0), { controller: "p1", sourceId: "x", targets: ["tiredMine"] }).state;
    expect(readied.permanents.tiredMine?.exhausted).toBe(false);
  });

  it("gone from the board, the Awaken Phase readies units again", () => {
    const state = turnOf(board(false), "p2");
    const mine = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(mine.permanents.tiredMine?.exhausted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Mordekaiser, Twice Slain.
// ---------------------------------------------------------------------------

describe("Mordekaiser, Twice Slain", () => {
  const board = (friends: string[] = ["friend"], turn: PlayerId = "p1") =>
    turnOf(
      makeState({
        p1: { hand: ["zap", "zap2"], runePool: RICH, mainDeck: DECK },
        p2: { hand: ["axe"], runePool: RICH, mainDeck: DECK2 },
        cards: [
          as(fury.mordekaiserTwiceSlain, "mord"),
          spellDoing("zap", dealDamage(9, 0), [{ type: "unit" }]),
          spellDoing("zap2", dealDamage(9, 0), [{ type: "unit" }]),
          spellDoing("axe", kill(0), [{ type: "unit" }]),
          unit("friend", { might: 2 }),
          unit("other", { might: 2 }),
          ...FILLER,
        ],
        permanents: [{ cardId: "mord", location: NORTH }, ...friends.map((cardId) => ({ cardId }))],
        battlefields: [["bf-north", "p1"]],
      }),
      turn,
    );
  const prompts: { legal: string[]; kills?: string[] }[] = [];
  const watching = (pick: string) => (options: Action[], state: GameState) => {
    const prompt = state.pending?.prompt;
    if (prompt?.kind === "orderReplacements") prompts.push({ legal: [...prompt.legal], ...(prompt.kills ? { kills: [...prompt.kills] } : {}) });
    return naming(pick)(options);
  };

  it("has [Accelerate] and [Assault 3]", () => {
    const state = board();
    expect(keywordsOf(state, "mord")).toEqual(expect.arrayContaining(["accelerate", "assault"]));
    expect(characteristicsOf(state, "mord").assault).toBe(3);
  });

  it("if he would die, his controller may kill a friendly unit to heal, exhaust and recall him instead (R371.2, R372)", () => {
    prompts.length = 0;
    const done = settle(play(board(), "zap", { targets: ["mord"] }), watching("friend")).state;
    expect(prompts).toEqual([{ legal: ["none", "friend"], kills: ["friend"] }]);
    expect(done.permanents.friend).toBeUndefined();
    expect(seatOf(done, "p1").trash).toContain("friend");
    expect(done.permanents.mord).toMatchObject({ damage: 0, exhausted: true, location: BASE });
  });

  it("declining lets him die", () => {
    const done = settle(play(board(), "zap", { targets: ["mord"] }), naming("none")).state;
    expect(done.permanents.mord).toBeUndefined();
    expect(done.permanents.friend).toBeDefined();
  });

  it("once each turn: the second death that turn is not replaced (R371.1)", () => {
    const saved = settle(play(board(["friend", "other"]), "zap", { targets: ["mord"] }), naming("friend")).state;
    expect(saved.permanents.mord).toBeDefined();
    prompts.length = 0;
    const again = settle(play(saved, "zap2", { targets: ["mord"] }), watching("other")).state;
    expect(prompts).toEqual([]);
    expect(again.permanents.mord).toBeUndefined();
    expect(again.permanents.other).toBeDefined();
  });

  it("with no other friendly unit, there is nothing to ask", () => {
    prompts.length = 0;
    const done = settle(play(board([]), "zap", { targets: ["mord"] }), watching("none")).state;
    expect(prompts).toEqual([]);
    expect(done.permanents.mord).toBeUndefined();
  });

  it("a 'kill a unit' spell stops to ask his controller too", () => {
    prompts.length = 0;
    const state = board(["friend"], "p2");
    const askedWho: PlayerId[] = [];
    const done = settle(play(state, "axe", { targets: ["mord"] }, "p2"), (options, s) => {
      if (s.pending?.prompt.kind === "orderReplacements") askedWho.push(s.pending.player);
      return watching("friend")(options, s);
    });
    // R371.2.a / R372: Mordekaiser's controller, though the kill is p2's.
    expect(askedWho).toEqual(["p1"]);
    expect(prompts).toEqual([{ legal: ["none", "friend"], kills: ["friend"] }]);
    expect(done.state.permanents.friend).toBeUndefined();
    expect(done.state.permanents.mord).toMatchObject({ exhausted: true, location: BASE });
    expect(done.events.some((e) => e.type === "eventReplaced" && e.subject === "mord")).toBe(true);
  });

  it("and the kill spell's answer can be none", () => {
    const done = settle(play(board(["friend"], "p2"), "axe", { targets: ["mord"] }, "p2"), naming("none")).state;
    expect(done.permanents.mord).toBeUndefined();
    expect(seatOf(done, "p1").trash).toContain("mord");
  });

  it("dying in combat, he is saved and recalled; the defender keeps the battlefield", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [as(fury.mordekaiserTwiceSlain, "mord"), unit("friend", { might: 1 }), unit("wall", { might: 12 }), ...FILLER],
        permanents: [{ cardId: "mord" }, { cardId: "friend" }, { cardId: "wall", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      }),
      "p1",
    );
    prompts.length = 0;
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "mord", destination: NORTH }), watching("friend")).state;
    expect(prompts.length).toBe(1);
    expect(done.permanents.friend).toBeUndefined();
    expect(done.permanents.mord).toMatchObject({ location: BASE, exhausted: true, damage: 0 });
    expect(done.battlefields["bf-north"]?.controller).toBe("p2");
    expect(done.permanents.wall).toBeDefined();
  });

  /** Two of him and a friend, both of him dealt lethal damage at once. */
  const twoOfHim = () =>
    makeState({
      p1: { hand: ["blast"], runePool: RICH, mainDeck: DECK },
      cards: [
        as(fury.mordekaiserTwiceSlain, "mord"),
        as(fury.mordekaiserTwiceSlain, "mord2"),
        unit("friend", { might: 2 }),
        spellDoing("blast", { op: "seq", steps: [dealDamage(9, 0), dealDamage(9, 1)] }, [{ type: "unit" }, { type: "unit", notChosen: 0 }]),
        ...FILLER,
      ],
      permanents: [{ cardId: "mord" }, { cardId: "mord2" }, { cardId: "friend" }],
    });

  it("two of him: a unit the first kills to pay is not offered to the second (R373.1, R203.3)", () => {
    prompts.length = 0;
    const done = settle(play(twoOfHim(), "blast", { targets: ["mord", "mord2"] }), watching("friend")).state;
    // The first may kill the friend or the other Mordekaiser; the second, once
    // the friend is named, only the first (healed and recalled by then).
    expect(prompts).toEqual([
      { legal: ["none", "mord2", "friend"], kills: ["mord2", "friend"] },
      { legal: ["none", "mord"], kills: ["mord"] },
    ]);
    expect(done.permanents.friend).toBeUndefined();
    expect(done.permanents.mord).toBeDefined();
    expect(done.permanents.mord2).toBeUndefined();
    expect(done.pending).toBeNull();
  });

  it("two of him: the second may kill the first, already saved once this turn, to save himself", () => {
    const done = settle(play(twoOfHim(), "blast", { targets: ["mord", "mord2"] }), answering("friend", "mord")).state;
    expect(done.permanents.friend).toBeUndefined();
    expect(done.permanents.mord).toBeUndefined();
    expect(done.permanents.mord2).toMatchObject({ damage: 0, exhausted: true });
  });

  it("two of him: one killed to pay for the other is not asked about his own death", () => {
    prompts.length = 0;
    const done = settle(play(twoOfHim(), "blast", { targets: ["mord", "mord2"] }), watching("mord2")).state;
    expect(prompts.length).toBe(1);
    expect(done.permanents.mord2).toBeUndefined();
    expect(done.permanents.mord).toMatchObject({ damage: 0, exhausted: true });
    expect(done.permanents.friend).toBeDefined();
  });
});

describe("Mordekaiser, Twice Slain: every kill an effect makes asks his controller", () => {
  /**
   * p1's Mordekaiser and a friend at bf-north, both damaged (as Warwick wants),
   * another friend in base; two p2 units. `hand2` is p2's, `hand1` p1's.
   */
  const scene = (turn: PlayerId, hand2: CardInstance[] = [], hand1: CardInstance[] = [], mordDamage = 1) =>
    turnOf(
      makeState({
        p1: { hand: hand1.map((c) => c.id), runePool: RICH, mainDeck: DECK },
        p2: { hand: hand2.map((c) => c.id), runePool: RICH, mainDeck: DECK2 },
        cards: [
          as(fury.mordekaiserTwiceSlain, "mord"),
          unit("friend", { might: 2 }),
          unit("other", { might: 3 }),
          unit("foe", { might: 4 }),
          unit("foe2", { might: 4 }),
          ...hand1,
          ...hand2,
          ...FILLER,
        ],
        permanents: [
          { cardId: "mord", location: NORTH, damage: mordDamage },
          { cardId: "friend", location: NORTH, damage: 1 },
          { cardId: "other" },
          { cardId: "foe", controller: "p2" },
          { cardId: "foe2", controller: "p2" },
        ],
        battlefields: [["bf-north", "p1"]],
      }),
      turn,
    );
  /** Answers his question with `pick` (and anything else with `others`), noting who was asked what. */
  const asking = (pick: string, log: { player: PlayerId; legal: string[] }[], others: (o: Action[], s: GameState) => Action | undefined = () => undefined) =>
    (options: Action[], state: GameState) => {
      const pending = state.pending;
      if (pending?.prompt.kind !== "orderReplacements") return others(options, state);
      log.push({ player: pending.player, legal: [...pending.prompt.legal] });
      return naming(pick)(options);
    };
  const saved = (state: GameState) => expect(state.permanents.mord).toMatchObject({ location: BASE, exhausted: true, damage: 0 });

  it("Noxian Guillotine's 'kill it the next time it takes damage' (a `killSelf`): asked, and saved", () => {
    const ping = spellDoing("ping", dealDamage(1, 0), [{ type: "unit" }]);
    let step = settle(play(scene("p2", [{ ...noxianGuillotine, id: "guillotine" }, ping]), "guillotine", { targets: ["mord"] }, "p2"));
    const log: { player: PlayerId; legal: string[] }[] = [];
    step = settle(play(step.state, "ping", { targets: ["mord"] }, "p2"), asking("other", log));
    expect(log).toEqual([{ player: "p1", legal: ["none", "friend", "other"] }]);
    expect(step.state.permanents.other).toBeUndefined();
    saved(step.state);
  });

  it("[Temporary]'s 'kill me', answered none: he dies", () => {
    const temporary = { ...fury.mordekaiserTwiceSlain, id: "mord", keywords: [...fury.mordekaiserTwiceSlain.keywords, "temporary" as const] };
    const base = scene("p2");
    const state: GameState = { ...base, cards: { ...base.cards, mord: temporary } };
    const log: { player: PlayerId; legal: string[] }[] = [];
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), asking("none", log)).state;
    expect(log).toEqual([{ player: "p1", legal: ["none", "friend", "other"] }]);
    expect(done.permanents.mord).toBeUndefined();
    expect(done.permanents.friend).toBeDefined();
  });

  it("Warwick, Hunter's 'kill all damaged enemy units here': one kill, and he may pay with a unit dying beside him (R373.1.a)", () => {
    const state = scene("p2");
    const withWarwick: GameState = {
      ...state,
      cards: { ...state.cards, warwick: { ...warwickHunter, id: "warwick" } },
      permanents: { ...state.permanents, warwick: { cardId: "warwick", controller: "p2", exhausted: false, location: { kind: "base", player: "p2" }, damage: 0 } },
    };
    const log: { player: PlayerId; legal: string[] }[] = [];
    const done = settle(take(withWarwick, { type: "standardMove", playerId: "p2", cardId: "warwick", destination: NORTH }), asking("friend", log)).state;
    expect(log).toEqual([{ player: "p1", legal: ["none", "friend", "other"] }]);
    expect(done.permanents.friend).toBeUndefined();
    expect(done.permanents.other).toBeDefined();
    saved(done);
  });

  it("Cataclysmic Duel: he may kill the unit his controller kept; the rest still die", () => {
    const log: { player: PlayerId; legal: string[] }[] = [];
    const keep = (options: Action[], state: GameState) =>
      state.pending?.prompt.kind === "chooseFromRevealed" ? answering("friend", "foe")(options) : undefined;
    const done = settle(play(scene("p2", [{ ...cataclysmicDuel, id: "duel" }]), "duel", {}, "p2"), asking("friend", log, keep)).state;
    expect(log).toEqual([{ player: "p1", legal: ["none", "friend", "other"] }]);
    expect(done.permanents.friend).toBeUndefined();
    expect(done.permanents.other).toBeUndefined();
    expect(done.permanents.foe2).toBeUndefined();
    expect(done.permanents.foe).toBeDefined();
    saved(done);
  });

  it("The Ruination's 'kill all units': asked, not answered 'none' for him", () => {
    const log: { player: PlayerId; legal: string[] }[] = [];
    const done = settle(play(scene("p2", [{ ...theRuination, id: "ruin" }]), "ruin", {}, "p2"), asking("other", log)).state;
    expect(log).toEqual([{ player: "p1", legal: ["none", "friend", "other"] }]);
    expect(Object.keys(done.permanents).filter((id) => ["mord", "friend", "other", "foe", "foe2"].includes(id))).toEqual(["mord"]);
    saved(done);
  });

  it("Deathgrip, answered none: he dies and his Might is still given", () => {
    const log: { player: PlayerId; legal: string[] }[] = [];
    const done = settle(play(scene("p1", [], [{ ...deathgrip, id: "grip" }]), "grip", { targets: ["mord", "friend"] }), asking("none", log)).state;
    expect(log).toEqual([{ player: "p1", legal: ["none", "friend", "other"] }]);
    expect(done.permanents.mord).toBeUndefined();
    expect(mightOf(done, "friend")).toBe(7);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });

  it("Scorched Earth's lethal split: the others die as it resolves, and he is asked once, in the cleanup", () => {
    const log: { player: PlayerId; legal: string[] }[] = [];
    let placed = 0;
    const place = (options: Action[], s: GameState) => {
      if (s.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      placed += 1;
      return naming(placed <= 4 ? "mord" : "friend")(options);
    };
    const done = settle(play(scene("p2", [{ ...fury.scorchedEarth, id: "se" }]), "se", {}, "p2"), asking("other", log, place)).state;
    // The friend died with the split, so it is no longer there to pay with.
    expect(log).toEqual([{ player: "p1", legal: ["none", "other"] }]);
    expect(done.permanents.friend).toBeUndefined();
    expect(done.permanents.other).toBeUndefined();
    saved(done);
  });

  it("Disintegrate's 'if this kills it, draw 1': asked once, in the cleanup, so letting him die draws nothing (mechanic-survey.md)", () => {
    const log: { player: PlayerId; legal: string[] }[] = [];
    const done = settle(play(scene("p2", [{ ...disintegrate, id: "dis" }], [], 2), "dis", { targets: ["mord"] }, "p2"), asking("none", log)).state;
    expect(log).toEqual([{ player: "p1", legal: ["none", "friend", "other"] }]);
    expect(done.permanents.mord).toBeUndefined();
    expect(seatOf(done, "p2").hand).toEqual([]);
  });
});

describe("Mordekaiser, Twice Slain: kills that cannot stop to ask", () => {
  it("killed as a cost, he is not asked and dies (R203.2; mechanic-survey.md)", () => {
    const state = makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(fury.shimmeringSwimmer, "ss"), as(fury.mordekaiserTwiceSlain, "mord"), unit("friend"), unit("foe", { might: 5 })],
      permanents: [{ cardId: "mord" }, { cardId: "friend" }, { cardId: "foe", controller: "p2" }],
    });
    const asked: string[] = [];
    const done = settle(playUnit(state, "ss", { payOptional: true, costChoices: [["mord"]] }), (options, s) => {
      if (s.pending?.prompt.kind === "orderReplacements") asked.push(s.pending.prompt.subject);
      return naming("foe")(options);
    }).state;
    expect(asked).toEqual([]);
    expect(done.permanents.mord).toBeUndefined();
    expect(done.permanents.friend).toBeDefined();
    expect(done.permanents.foe?.damage).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Ekko, Revolutionary.
// ---------------------------------------------------------------------------

describe("Ekko, Revolutionary", () => {
  const board = () =>
    makeState({
      p1: { hand: ["junk"], runePool: pool({ energy: 1, power: { fury: 1 } }), mainDeck: DECK },
      cards: [as(fury.ekkoRevolutionary, "ekko"), unit("junk"), ...FILLER],
      permanents: [{ cardId: "ekko", location: NORTH, exhausted: true, damage: 2 }],
      battlefields: [["bf-north", "p1"]],
    });

  it("enters ready and has [Assault]", () => {
    const state = makeState({ p1: { hand: ["ekko"], runePool: RICH }, cards: [as(fury.ekkoRevolutionary, "ekko")] });
    const done = settle(playUnit(state, "ekko")).state;
    expect(done.permanents.ekko?.exhausted).toBe(false);
    expect(keywordsOf(done, "ekko")).toContain("assault");
  });

  it("[Action] discard 1, [1][Fury]: banish him, then play him to base, ignoring his cost; he enters ready, undamaged", () => {
    const step = activate(board(), "ekko", 1, { costChoices: [["junk"]] });
    expect(step.events).toContainEqual(expect.objectContaining({ type: "costPaid", playerId: "p1", cardId: "ekko", cost: { energy: 1, power: { fury: 1 }, anyPower: 0 } }));
    const done = settle(step).state;
    expect(seatOf(done, "p1").trash).toContain("junk");
    expect(done.permanents.ekko).toMatchObject({ location: BASE, exhausted: false, damage: 0, playedFrom: "banished" });
    expect(seatOf(done, "p1").banished).toEqual([]);
  });

  it("with an empty hand the cost can't be paid (R423 (2026-10-09))", () => {
    const state = { ...board(), players: { ...board().players, p1: { ...seatOf(board(), "p1"), hand: [] } } };
    expect(legalActions(state, "p1").some((a) => a.type === "activateAbility" && a.sourceId === "ekko")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Brawl", () => {
  it("gives a unit [Assault] this turn equal to its Might", () => {
    const state = makeState({
      p1: { hand: ["brawl"], runePool: RICH },
      cards: [as(fury.brawl, "brawl"), unit("ally", { might: 4 })],
      permanents: [{ cardId: "ally", designation: "attacker" }],
    });
    const done = settle(play(state, "brawl", { targets: ["ally"] })).state;
    expect(characteristicsOf(done, "ally").assault).toBe(4);
    expect(mightOf(done, "ally")).toBe(8);
  });

  it("the value is read as it resolves and kept (R477.3.b)", () => {
    const state = makeState({
      p1: { hand: ["brawl"], runePool: RICH },
      cards: [as(fury.brawl, "brawl"), unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(play(state, "brawl", { targets: ["ally"] })).state;
    const pumped = execute(done, { op: "modifyMight", amount: 5, duration: "thisTurn", targetIndex: 0 }, { controller: "p1", sourceId: "x", targets: ["ally"] }).state;
    expect(characteristicsOf(pumped, "ally").assault).toBe(3);
  });
});

describe("Scorched Earth", () => {
  const board = () =>
    makeState({
      p1: { hand: ["se"], runePool: RICH },
      cards: [as(fury.scorchedEarth, "se"), unit("n1", { might: 9 }), unit("n2", { might: 9 }), unit("s1", { might: 9 }), unit("home", { might: 9 })],
      permanents: [
        { cardId: "n1", controller: "p2", location: NORTH },
        { cardId: "n2", controller: "p2", location: NORTH },
        { cardId: "s1", controller: "p2", location: SOUTH },
        { cardId: "home", controller: "p2" },
      ],
      battlefields: [["bf-north", "p2"], ["bf-south", "p2"]],
    });

  it("deals 5 split among units at a single battlefield", () => {
    const asked: string[][] = [];
    let placed = 0;
    const done = settle(play(board(), "se"), (options, state) => {
      if (state.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      asked.push([...state.pending.prompt.legal]);
      placed += 1;
      return naming(placed <= 3 ? "n1" : "n2")(options);
    }).state;
    // The first point may go to any unit at a battlefield; after it, only there.
    expect(asked[0]?.sort()).toEqual(["n1", "n2", "s1"]);
    expect(asked.slice(1).every((legal) => [...legal].sort().join() === "n1,n2")).toBe(true);
    expect([done.permanents.n1?.damage, done.permanents.n2?.damage, done.permanents.s1?.damage, done.permanents.home?.damage]).toEqual([3, 2, 0, 0]);
  });

  it("a battlefield with one unit takes all 5", () => {
    const done = settle(play(board(), "se"), naming("s1")).state;
    expect(done.permanents.s1?.damage).toBe(5);
    expect(done.permanents.n1?.damage).toBe(0);
  });

  it("Bonus Damage is added to the 5 before it is split, once (R715.3 (2026-10-09))", () => {
    const base = board();
    const state: GameState = {
      ...base,
      cards: { ...base.cards, annie: annieFiery },
      permanents: { ...base.permanents, annie: { cardId: "annie", controller: "p1", exhausted: false, location: BASE, damage: 0 } },
    };
    let points = 0;
    const done = settle(play(state, "se"), (options, s) => {
      if (s.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      points += 1;
      return naming(points <= 3 ? "n1" : "n2")(options);
    }).state;
    // Annie, Fiery's 1 makes it 6 to split: 6 points placed, 6 dealt in all,
    // not 5 with 1 more on each of the two units given any.
    expect(points).toBe(6);
    expect([done.permanents.n1?.damage, done.permanents.n2?.damage]).toEqual([3, 3]);
  });
});

describe("Rally for War", () => {
  const board = () =>
    makeState({
      p1: { hand: ["rally"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(fury.rallyForWar, "rally"), unit("foe", { might: 2 }), unit("mine"), ...FILLER],
      permanents: [
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "mine", location: SOUTH },
      ],
      battlefields: [["bf-north", "p2"], ["bf-south", "p1"], "bf-east"],
    });

  it("chooses only an occupied enemy battlefield (R170.11.a)", () => {
    const plays = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "rally");
    expect(plays.map((a) => (a.type === "playSpell" ? a.targets : undefined))).toEqual([["bf-north"]]);
  });

  it("plays three 1 [M] Recruit unit tokens there, and they fight for it", () => {
    let step = play(board(), "rally", { targets: ["bf-north"] });
    step = take(step.state, { type: "passPriority", playerId: "p1" });
    step = take(step.state, { type: "passPriority", playerId: "p2" });
    const made = step.events.filter((e) => e.type === "tokenCreated");
    expect(made.length).toBe(3);
    const done = settle(step).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(named(done, "Recruit").every((p) => p.location.kind === "battlefield" && p.location.id === "bf-north")).toBe(true);
  });
});

describe("Forbidden Technique", () => {
  const seven = unit("seven", { might: 7, cost: cost({ energy: 7 }) });
  const board = (where: "hand" | "trash", runePool = RICH) =>
    makeState({
      p1: { hand: where === "hand" ? ["ft", "seven"] : ["seven"], trash: where === "trash" ? ["ft"] : [], runePool },
      cards: [as(fury.forbiddenTechnique, "ft"), seven, unit("tired")],
      permanents: [{ cardId: "tired", exhausted: true }],
    });

  it("readies a unit", () => {
    const done = settle(play(board("hand"), "ft", { targets: ["tired"] })).state;
    expect(done.permanents.tired?.exhausted).toBe(false);
    expect(seatOf(done, "p1").trash).toEqual(["ft"]);
  });

  it("when you play a card with Energy cost [7] or more, it may be played from the trash for [1][Fury][Fury], then banished", () => {
    const played = settle(playUnit(board("trash", pool({ energy: 8, power: { fury: 2 } })), "seven"));
    const recast = legalActions(played.state, "p1").find((a) => a.type === "playSpell" && a.cardId === "ft" && a.targets?.[0] === "seven");
    expect(recast).toBeDefined();
    const cast = take(played.state, recast!);
    expect(cast.events).toContainEqual({ type: "costPaid", playerId: "p1", cardId: "ft", cost: { energy: 1, power: { fury: 2 }, anyPower: 0 } });
    const done = settle(cast).state;
    expect(done.permanents.seven?.exhausted).toBe(false);
    expect(seatOf(done, "p1").banished).toEqual(["ft"]);
    expect(seatOf(done, "p1").trash).toEqual([]);
  });
});

describe("Lost to the Sands", () => {
  const board = () =>
    makeState({
      p1: { hand: ["lts"], runePool: RICH },
      cards: [as(fury.lostToTheSands, "lts"), unit("far", { might: 9 }), unit("home", { might: 9 }), gearCard("trinket")],
      permanents: [
        { cardId: "far", controller: "p2", location: NORTH },
        { cardId: "home", controller: "p2" },
        { cardId: "trinket", controller: "p2" },
      ],
      battlefields: [["bf-north", "p2"]],
    });

  it("first mode: deal 4 to a unit at a battlefield, not one in a base", () => {
    const offered = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "lts" && a.modes?.[0] === 0);
    expect(offered.map((a) => (a.type === "playSpell" ? a.targets : undefined))).toEqual([["far"]]);
    expect(settle(play(board(), "lts", { modes: [0], targets: ["far"] })).state.permanents.far?.damage).toBe(4);
  });

  it("second mode: kill a gear", () => {
    expect(settle(play(board(), "lts", { modes: [1], targets: ["trinket"] })).state.permanents.trinket).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Banner of Conquest", () => {
  it("[Deploy]: friendly units here have [Assault]; others don't", () => {
    const state = makeState({
      p1: { hand: ["banner"], runePool: RICH },
      cards: [as(fury.bannerOfConquest, "banner"), unit("here"), unit("away"), unit("foe")],
      permanents: [
        { cardId: "here", location: NORTH },
        { cardId: "away", location: SOUTH },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "banner", destination: BASE }).ok).toBe(false);
    const done = settle(playUnit(state, "banner", { destination: NORTH })).state;
    expect(done.permanents.banner?.location).toEqual(NORTH);
    expect(keywordsOf(done, "here")).toContain("assault");
    expect(keywordsOf(done, "away")).not.toContain("assault");
    expect(keywordsOf(done, "foe")).not.toContain("assault");
  });
});

describe("Runeblade Anvil", () => {
  const board = (where: "hand" | "board") =>
    makeState({
      p1: { hand: where === "hand" ? ["anvil", "bounce"] : ["bounce"], mainDeck: ["t1", "t2", "t3"], runePool: RICH },
      cards: [as(fury.runebladeAnvil, "anvil"), spellDoing("bounce", returnToHand(0), [{ type: "gear" }]), unit("t1"), unit("t2"), unit("t3")],
      permanents: where === "board" ? [{ cardId: "anvil" }] : [],
    });

  it("when played, banishes the top card of your Main Deck, which you may play", () => {
    const done = settle(playUnit(board("hand"), "anvil")).state;
    expect(seatOf(done, "p1").banished).toEqual(["t1"]);
    expect(legalActions(done, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "t1")).toBe(true);
  });

  it("[2][Fury], [Exhaust]: kill this; leaving the board, it banishes the next one", () => {
    const step = activate(board("board"), "anvil", 2);
    expect(step.events).toContainEqual(expect.objectContaining({ type: "costPaid", playerId: "p1", cardId: "anvil", cost: { energy: 2, power: { fury: 1 }, anyPower: 0 } }));
    const done = settle(step).state;
    expect(done.permanents.anvil).toBeUndefined();
    expect(seatOf(done, "p1").trash).toContain("anvil");
    expect(seatOf(done, "p1").banished).toEqual(["t1"]);
  });

  it("returned to hand is leaving the board too", () => {
    const done = settle(play(board("board"), "bounce", { targets: ["anvil"] })).state;
    expect(seatOf(done, "p1").hand).toContain("anvil");
    expect(seatOf(done, "p1").banished).toEqual(["t1"]);
  });
});

describe("Detonation Amplifier", () => {
  const board = () =>
    makeState({
      p1: { hand: ["amp", "axe"], runePool: RICH, mainDeck: DECK },
      cards: [
        as(fury.detonationAmplifier, "amp"),
        unit("pawn"),
        unit("martyr", { abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: draw(1) }] }),
        spellDoing("axe", kill(0), [{ type: "unit" }]),
        ...FILLER,
      ],
      permanents: [{ cardId: "pawn" }, { cardId: "martyr", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

  it("[Deploy]; when played, you may kill another friendly unit or gear to draw 1", () => {
    const asked: string[][] = [];
    const done = settle(playUnit(board(), "amp", { destination: SOUTH }), (options, state) => {
      if (state.pending?.prompt.kind === "chooseCost") asked.push([...state.pending.prompt.legal]);
      return answering("pawn")(options);
    }).state;
    expect(asked[0]?.sort()).toEqual(["martyr", "pawn"]);
    expect(done.permanents.pawn).toBeUndefined();
    expect(seatOf(done, "p1").hand).toEqual(["axe", "d1"]);
  });

  it("declined, nothing is killed and nothing drawn", () => {
    const done = settle(playUnit(board(), "amp", { destination: SOUTH }), (options) => options.find((a) => a.type === "decide" && a.perform === false)).state;
    expect(done.permanents.pawn).toBeDefined();
    expect(seatOf(done, "p1").hand).toEqual(["axe"]);
  });

  it("friendly [Deathknell] effects here trigger an additional time", () => {
    const placed = settle(playUnit(board(), "amp", { destination: NORTH }), (options) => options.find((a) => a.type === "decide" && a.perform === false)).state;
    const done = settle(play(placed, "axe", { targets: ["martyr"] })).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
  });
});

describe("Whirling Twirligig", () => {
  const board = () =>
    makeState({
      p1: { runePool: RICH },
      cards: [as(fury.whirlingTwirligig, "wt"), gearCard("trinket"), unit("pawn")],
      permanents: [{ cardId: "wt" }, { cardId: "trinket" }, { cardId: "pawn" }],
    });

  it("[Exhaust]: play a Gold gear token exhausted", () => {
    const done = settle(activate(board(), "wt", 0)).state;
    expect(named(done, "Gold").map((p) => ({ at: p.location, exhausted: p.exhausted }))).toEqual([{ at: BASE, exhausted: true }]);
    expect(done.permanents.wt?.exhausted).toBe(true);
  });

  it("kill a friendly gear, [Exhaust]: play a 1 [M] Recruit unit token", () => {
    const done = settle(activate(board(), "wt", 1, { costChoices: [["trinket"]] })).state;
    expect(done.permanents.trinket).toBeUndefined();
    expect(named(done, "Recruit").map((p) => mightOf(done, p.cardId))).toEqual([1]);
  });

  it("kill a friendly unit, [Exhaust]: play a 3 [M] Mech unit token", () => {
    const done = settle(activate(board(), "wt", 2, { costChoices: [["pawn"]] })).state;
    expect(done.permanents.pawn).toBeUndefined();
    expect(named(done, "Mech").map((p) => mightOf(done, p.cardId))).toEqual([3]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["fury-rad"] ?? [])].sort());
  });
});
