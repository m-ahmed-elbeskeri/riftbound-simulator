import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, createToken, dealDamage, draw, exhaustSelf, passive } from "../src/builders.js";
import { additionalCostsOf, totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import { startGame, validateDeck } from "../src/deck.js";
import type { Deck } from "../src/deck.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { legendExhausted, legendsOf, seatOf, withLegendStatus } from "../src/state.js";
import { viewOf } from "../src/view.js";
import { DECK_LISTS, instantiate } from "../src/decks/index.js";
import type { DeckList } from "../src/decks/index.js";
import * as legends from "../src/decks/legends.js";
import * as mindVen from "../src/decks/mind-ven.js";
import * as rad from "../src/decks/neutral-rad.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const THEIR_BASE: Location = { kind: "base", player: "p2" };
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
  for (let guard = 0; guard < 80; guard += 1) {
    let next: Action | undefined;
    if (state.winner !== null) break;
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

/** Passes priority and focus until the engine asks a question. */
function untilAsked(from: { state: GameState; events: GameEvent[] }): { state: GameState; events: GameEvent[] } {
  let run = from;
  for (let guard = 0; guard < 20 && run.state.pending === null; guard += 1) {
    const next: Action | undefined =
      run.state.chain.length > 0 && run.state.priority !== null
        ? { type: "passPriority", playerId: run.state.priority }
        : run.state.showdown !== null
          ? { type: "passFocus", playerId: run.state.showdown.focus }
          : undefined;
    if (next === undefined) break;
    const step = take(run.state, next);
    run = { state: step.state, events: [...run.events, ...step.events] };
  }
  return run;
}

const naming = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
const yesNaming = (id: CardId) => (options: Action[]) => yes(options) ?? naming(id)(options);

/** The card under test, stamped with an id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}
const field = (card: CardInstance, id = "bf-north") => as(card, id);

/** How many times `id`'s abilities went on the chain. */
const fired = (events: GameEvent[], id = "bf-north") =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === id).length;

const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const named = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const energyLeft = (state: GameState, player: PlayerId = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);

interface Setup {
  cards?: CardInstance[];
  here?: string[];
  permanents?: Parameters<typeof makeState>[0] extends infer O ? (O extends { permanents?: infer P } ? P : never) : never;
  p1?: Partial<GameState["players"]["p1"]>;
  p2?: Partial<GameState["players"]["p1"]>;
}

/** p1 holds bf-north through p2's turn; ending that turn brings p1's hold (R315.2.b). */
function hold(card: CardInstance, setup: Setup = {}, prefer?: Parameters<typeof settle>[1]) {
  const here = setup.here ?? ["ally"];
  const base = makeState({
    p1: { mainDeck: ["d1", "d2", "d3"], ...setup.p1 },
    p2: { mainDeck: ["e1", "e2"], ...setup.p2 },
    cards: [field(card), ...here.map((id) => unit(id, { might: 2 })), unit("d1"), unit("d2"), unit("d3"), unit("e1"), unit("e2"), ...(setup.cards ?? [])],
    permanents: [...here.map((cardId) => ({ cardId, location: NORTH })), ...(setup.permanents ?? [])],
    battlefields: [["bf-north", "p1"]],
  });
  const theirs: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
  return settle(take(theirs, { type: "endTurn", playerId: "p2" }), prefer);
}

/** p1 walks `ally` onto an open bf-north and conquers it (R441.2). */
function conquer(card: CardInstance, setup: Setup = {}, prefer?: Parameters<typeof settle>[1]) {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2", "d3"], runePool: RICH, ...setup.p1 },
    p2: { ...setup.p2 },
    cards: [field(card), unit("ally", { might: 2 }), unit("d1"), unit("d2"), unit("d3"), ...(setup.cards ?? [])],
    permanents: [{ cardId: "ally" }, ...(setup.permanents ?? [])],
    battlefields: ["bf-north"],
  });
  return settle(take(base, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), prefer);
}

// ---------------------------------------------------------------------------
// Bandle Scouts' Academy.
// ---------------------------------------------------------------------------

describe("Bandle Scouts' Academy", () => {
  const board = () =>
    makeState({
      p1: { hand: ["eve", "eve2"], runePool: pool({ universalPower: 2 }) },
      cards: [
        field(rad.bandleScoutsAcademy),
        unit("bf-south", { type: "battlefield" }),
        unit("eve", { might: 3, keywords: ["hidden"] }),
        unit("eve2", { might: 3, keywords: ["hidden"] }),
        unit("garrison"),
        unit("scout"),
      ],
      permanents: [
        { cardId: "garrison", location: NORTH },
        { cardId: "scout", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });

  it("when you hide a card here, play a Gold gear token exhausted", () => {
    const run = settle(take(board(), { type: "hide", playerId: "p1", cardId: "eve", battlefieldId: "bf-north" }));
    expect(fired(run.events)).toBe(1);
    const gold = named(run.state, "Gold");
    expect(gold).toHaveLength(1);
    expect(gold[0]?.exhausted).toBe(true);
    expect(gold[0]?.controller).toBe("p1");
    expect(gold[0]?.location).toEqual(BASE);
  });

  it("a card hidden at another battlefield makes nothing", () => {
    const run = settle(take(board(), { type: "hide", playerId: "p1", cardId: "eve2", battlefieldId: "bf-south" }));
    expect(fired(run.events)).toBe(0);
    expect(named(run.state, "Gold")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Black Market.
// ---------------------------------------------------------------------------

describe("Black Market", () => {
  const board = (controller: PlayerId | null) =>
    makeState({
      p1: { mainDeck: ["d1", "d2"], runePool: pool({ universalPower: 4 }) },
      p2: { mainDeck: ["e1", "e2"], runePool: pool({ universalPower: 4 }) },
      cards: [field(rad.blackMarket), unit("holder"), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
      permanents: controller === null ? [] : [{ cardId: "holder", controller, location: NORTH }],
      battlefields: [controller === null ? "bf-north" : ["bf-north", controller]],
    });
  const use = (player: PlayerId): Action => ({ type: "activateAbility", playerId: player, sourceId: "bf-north", abilityIndex: 0 });

  it("[A][A]: draw 1, for a player who does not control it", () => {
    const state = board("p2");
    expect(legalActions(state, "p1").some((a) => a.type === "activateAbility" && a.sourceId === "bf-north")).toBe(true);
    const done = settle(take(state, use("p1"))).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p2").hand).toEqual([]);
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0)).toBe(2);
  });

  it("once on each player's own turn, controlled or not", () => {
    for (const controller of ["p1", "p2", null] as const) {
      const once = settle(take(board(controller), use("p1"))).state;
      // "once on their turn": not again this turn.
      expect(applyAction(once, use("p1")).ok).toBe(false);
      // "on their turn": not on someone else's.
      expect(applyAction(board(controller), use("p2")).ok).toBe(false);
      // Their own turn, and it is theirs to use once too.
      // The next turn: R383.3.e's tallies are cleared as it opens (turn.ts).
      const theirs: GameState = { ...once, turn: { player: "p2", phase: "main", number: 2 }, triggeredThisTurn: {} };
      const after = settle(take(theirs, use("p2"))).state;
      expect(seatOf(after, "p2").hand).toEqual(["e1"]);
    }
  });

  it("is refused without [A][A] to pay", () => {
    const broke: GameState = { ...board("p2"), players: { ...board("p2").players, p1: { ...seatOf(board("p2"), "p1"), runePool: pool({ universalPower: 1 }) } } };
    expect(applyAction(broke, use("p1")).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Black Rose Sanctum.
// ---------------------------------------------------------------------------

describe("Black Rose Sanctum", () => {
  const board = (controller: PlayerId | null) =>
    makeState({
      p1: { hand: ["zap1", "zap2", "zap3", "zap4"], runePool: RICH },
      cards: [
        field(rad.blackRoseSanctum),
        spellDoing("zap1", dealDamage(9), [{ type: "unit" }]),
        spellDoing("zap2", dealDamage(9), [{ type: "unit" }]),
        spellDoing("zap3", dealDamage(9), [{ type: "unit" }]),
        spellDoing("zap4", dealDamage(9), [{ type: "unit" }]),
        unit("foe", { might: 2 }),
        unit("foe2", { might: 2 }),
        unit("away", { might: 2 }),
        unit("mine", { might: 2 }),
        unit("tok", { might: 1, isToken: true, name: "Recruit" }),
      ],
      permanents: [
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "foe2", controller: "p2", location: NORTH },
        { cardId: "away", controller: "p2" },
        { cardId: "mine", location: NORTH },
        { cardId: "tok", controller: "p2", location: NORTH },
      ],
      battlefields: [controller === null ? "bf-north" : ["bf-north", controller]],
    });
  const zap = (state: GameState, spell: string, target: string) =>
    settle(take(state, { type: "playSpell", playerId: "p1", cardId: spell, targets: [target] }));
  const recruitsOf = (state: GameState, player: PlayerId) =>
    named(state, "Recruit").filter((p) => p.controller === player && p.cardId !== "tok");

  it("the first non-token unit of a player to die here each turn gives that player a Recruit in their base", () => {
    const first = zap(board("p2"), "zap1", "foe");
    expect(fired(first.events)).toBe(1);
    const theirs = recruitsOf(first.state, "p2");
    expect(theirs).toHaveLength(1);
    expect(theirs[0]?.location).toEqual(THEIR_BASE);
    expect(mightOf(first.state, theirs[0]!.cardId)).toBe(1);
    // Only the first each turn, for that player.
    const second = zap(first.state, "zap2", "foe2");
    expect(fired(second.events)).toBe(0);
    expect(recruitsOf(second.state, "p2")).toHaveLength(1);
    // Each player has their own first: p1's unit dying here gives p1 one.
    const mine = zap(second.state, "zap3", "mine");
    expect(fired(mine.events)).toBe(1);
    expect(recruitsOf(mine.state, "p1")).toHaveLength(1);
    expect(recruitsOf(mine.state, "p1")[0]?.location).toEqual(BASE);
  });

  it("not for a token, not elsewhere, and it works with nobody in control", () => {
    expect(fired(zap(board("p2"), "zap1", "tok").events)).toBe(0);
    expect(fired(zap(board("p2"), "zap1", "away").events)).toBe(0);
    const open = zap(board(null), "zap1", "foe");
    expect(fired(open.events)).toBe(1);
    expect(recruitsOf(open.state, "p2")).toHaveLength(1);
  });

  it("'a unit they control': a unit taken over is its controller's, who gets the Recruit; its card goes to its owner's trash", () => {
    const base = board("p1");
    // p2's card, under p1's control (R56: p2 still owns it).
    const taken: GameState = { ...base, permanents: { ...base.permanents, foe: { ...base.permanents.foe!, controller: "p1", owner: "p2" } } };
    const run = zap(taken, "zap1", "foe");
    expect(run.events.some((e) => e.type === "unitKilled" && e.cardId === "foe" && e.playerId === "p2" && e.controller === "p1")).toBe(true);
    expect(fired(run.events)).toBe(1);
    expect(recruitsOf(run.state, "p1")).toHaveLength(1);
    expect(recruitsOf(run.state, "p1")[0]?.location).toEqual(BASE);
    expect(recruitsOf(run.state, "p2")).toHaveLength(0);
    expect(seatOf(run.state, "p2").trash).toContain("foe");
    // That was p1's first this turn; p2's own unit dying here is p2's first.
    const theirs = zap(run.state, "zap2", "foe2");
    expect(recruitsOf(theirs.state, "p2")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Cosmic Vista.
// ---------------------------------------------------------------------------

describe("Cosmic Vista", () => {
  it("when you hold here with an empty Rune Deck, you score 1 point more", () => {
    const run = hold(rad.cosmicVista);
    expect(fired(run.events)).toBe(1);
    // The hold's point and the Vista's.
    expect(seatOf(run.state, "p1").points).toBe(2);
  });
  it("with a rune still in the deck, only the hold scores", () => {
    const run = hold(rad.cosmicVista, { cards: [runeCard("r1", "calm")], p1: { runeDeck: ["r1"] } });
    expect(fired(run.events)).toBe(0);
    expect(seatOf(run.state, "p1").points).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Durand Memorial.
// ---------------------------------------------------------------------------

describe("Durand Memorial", () => {
  /** p1 holds bf-north with a 3-Might guard and a 1-Might pal; p2's 2-Might raider attacks. */
  const defend = (card: CardInstance, prefer?: Parameters<typeof settle>[1]) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [field(card), unit("guard", { might: 3 }), unit("pal", { might: 1 }), unit("raider", { might: 2 }), unit("d1"), unit("d2")],
      permanents: [
        { cardId: "guard", location: NORTH },
        { cardId: "pal", location: NORTH },
        { cardId: "raider", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const theirs: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    return settle(take(theirs, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH }), prefer);
  };

  it("when you defend here, a chosen unit of yours here has [Tank] this combat, and takes the damage first", () => {
    // Stays true unless an assignment question offers the pal first (R465.2.c.7 asks only with a choice to make).
    let tanked = true;
    const run = defend(rad.durandMemorial, (options, state) => {
      if (state.pending?.prompt.kind === "assignCombatDamage") {
        // The attacker would rather kill the 1-Might pal; [Tank] forbids it.
        const prompt = state.pending.prompt as { legal?: CardId[] };
        if ((prompt.legal ?? []).includes("pal")) tanked = false;
        return naming("pal")(options);
      }
      return naming("guard")(options);
    });
    expect(fired(run.events)).toBe(1);
    expect(run.events.some((e) => e.type === "keywordGranted" && e.cardId === "guard" && e.keyword === "tank")).toBe(true);
    expect(run.state.permanents.pal).toBeDefined();
    expect(run.state.permanents.guard).toBeDefined();
    expect(run.state.permanents.raider).toBeUndefined();
    expect(tanked).toBe(true);
    // "This combat": gone with it.
    expect(keywordsOf(run.state, "guard")).not.toContain("tank");
  });

  it("without it the attacker may kill the pal", () => {
    const run = defend(unit("plain", { type: "battlefield" }), naming("pal"));
    expect(run.state.permanents.pal).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Firelights' Hideout.
// ---------------------------------------------------------------------------

describe("Firelights' Hideout", () => {
  const fresh = unit("fresh", { might: 3, cost: cost({ energy: 2 }), domains: ["calm"] });
  const late = unit("late", { might: 3, cost: cost({ energy: 2 }), domains: ["calm"] });
  const setup: Setup = { cards: [fresh, late], p1: { hand: ["fresh", "late", "muster"] } };

  it("when you conquer here, the next unit you play this turn has [Accelerate]", () => {
    const run = conquer(rad.firelightsHideout, { ...setup, cards: [...setup.cards!, spellDoing("muster", draw(0))] });
    expect(fired(run.events)).toBe(1);
    expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
    // [Accelerate]'s optional [1][C] is offered for either unit in hand.
    expect(additionalCostsOf(run.state, "fresh").some((c) => c.optional)).toBe(true);
    expect(totalCostOf(run.state, "p1", "fresh", { payOptional: true })).toMatchObject({ energy: 3, power: { calm: 1 } });
    const played = settle(take(run.state, { type: "playUnitFromHand", playerId: "p1", cardId: "fresh", payOptional: true })).state;
    expect(played.permanents.fresh?.exhausted).toBe(false);
    expect(keywordsOf(played, "fresh")).toContain("accelerate");
    // Only the next unit: the second has nothing to pay for, and enters exhausted.
    expect(additionalCostsOf(played, "late").some((c) => c.optional)).toBe(false);
    const second = settle(take(played, { type: "playUnitFromHand", playerId: "p1", cardId: "late" })).state;
    expect(second.permanents.late?.exhausted).toBe(true);
  });

  it("without the conquer there is no [Accelerate], and it lapses with the turn", () => {
    const plain = makeState({ p1: { hand: ["fresh"] }, cards: [fresh] });
    expect(additionalCostsOf(plain, "fresh").some((c) => c.optional)).toBe(false);
    const run = conquer(rad.firelightsHideout, { ...setup, cards: [...setup.cards!, spellDoing("muster", draw(0))], p2: { mainDeck: ["e1"] } });
    const next = settle(take(run.state, { type: "endTurn", playerId: "p1" })).state;
    expect(next.modifiers.some((m) => m.modification.op === "nextUnitKeyword")).toBe(false);
  });

  it("a unit token played next is that unit: it is offered [Accelerate] and spends the grant", () => {
    const muster = spellDoing("muster", createToken("recruit", 1, { to: "base" }));
    const run = conquer(rad.firelightsHideout, { ...setup, cards: [...setup.cards!, muster] });
    const asked = untilAsked(take(run.state, { type: "playSpell", playerId: "p1", cardId: "muster" }));
    expect(asked.state.pending?.prompt.kind).toBe("chooseOne");
    const done = settle(take(asked.state, { type: "decide", playerId: "p1", targets: ["pay"] })).state;
    const recruit = named(done, "Recruit")[0];
    expect(recruit?.exhausted).toBe(false);
    expect(additionalCostsOf(done, "fresh").some((c) => c.optional)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Hunters' Circle.
// ---------------------------------------------------------------------------

describe("Hunters' Circle", () => {
  const board = (controller: PlayerId | null, energy = 9) =>
    makeState({
      p1: { hand: ["u1", "u2", "post"], runePool: pool({ energy }) },
      p2: { hand: ["u3"], runePool: pool({ energy }) },
      cards: [
        field(rad.huntersCircle),
        unit("u1", { cost: cost({ energy: 3 }) }),
        unit("u2", { cost: cost({ energy: 3 }) }),
        unit("u3", { cost: cost({ energy: 3 }) }),
        gearCard("post", { cost: cost({ energy: 2 }), keywords: ["deploy"] }),
        unit("holder"),
      ],
      permanents: controller === null ? [] : [{ cardId: "holder", controller, location: NORTH }],
      battlefields: [controller === null ? "bf-north" : ["bf-north", controller]],
    });

  it("the first unit a player plays here on their turn costs [1] less; one played elsewhere does not", () => {
    const state = board("p1");
    expect(totalCostOf(state, "p1", "u1", { destination: NORTH }).energy).toBe(2);
    expect(totalCostOf(state, "p1", "u1", { destination: BASE }).energy).toBe(3);
    const once = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "u1", destination: NORTH })).state;
    expect(energyLeft(once)).toBe(7);
    // The first only.
    expect(totalCostOf(once, "p1", "u2", { destination: NORTH }).energy).toBe(3);
  });

  it("a gear with [Deploy] counts, at a battlefield anyone controls or nobody does", () => {
    for (const controller of ["p1", "p2", null] as const) {
      const state = board(controller);
      expect(totalCostOf(state, "p1", "post", { destination: NORTH }).energy).toBe(1);
      const played = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "post", destination: NORTH })).state;
      expect(energyLeft(played)).toBe(8);
      // That was p1's first here; their unit after it pays in full.
      if (controller === "p1") expect(totalCostOf(played, "p1", "u1", { destination: NORTH }).energy).toBe(3);
    }
  });

  it("only on the player's own turn; each player has their own first", () => {
    const state = board("p2");
    // p2 on p1's turn: not their turn.
    expect(totalCostOf(state, "p2", "u3", { destination: NORTH }).energy).toBe(3);
    const after = settle(take(board("p1"), { type: "playUnitFromHand", playerId: "p1", cardId: "u1", destination: NORTH })).state;
    const theirs: GameState = { ...board("p2"), turn: { player: "p2", phase: "main", number: 2 }, triggeredThisTurn: after.triggeredThisTurn };
    expect(totalCostOf(theirs, "p2", "u3", { destination: NORTH }).energy).toBe(2);
  });

  it("a unit an effect plays here and pays for is priced here too, and is the first", () => {
    // "Play a unit from your hand" (Reinforce's effect, here with nothing off):
    // the player picks the unit, then this battlefield, and pays.
    const reinforce = spellDoing("reinforce", { op: "playUnitFromHandTo", reduceEnergy: 0 });
    const start = board("p1");
    const state: GameState = {
      ...start,
      cards: { ...start.cards, reinforce },
      players: { ...start.players, p1: { ...seatOf(start, "p1"), hand: ["reinforce", "u1", "u2"] } },
    };
    const run = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "reinforce" }), (options, at) => {
      const prompt = at.pending?.prompt;
      const legal: readonly unknown[] = prompt !== undefined && "legal" in prompt ? (prompt.legal as readonly unknown[]) : [];
      return naming(legal.includes("u1") ? "u1" : "bf-north")(options);
    });
    expect(run.state.permanents.u1?.location).toEqual(NORTH);
    expect(energyLeft(run.state)).toBe(7);
    // That was p1's first here this turn.
    expect(totalCostOf(run.state, "p1", "u2", { destination: NORTH }).energy).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Packed Amphitheater.
// ---------------------------------------------------------------------------

describe("Packed Amphitheater", () => {
  it("champion units here have +1 Might, either player's; others and those elsewhere do not", () => {
    const champ = (id: string) => unit(id, { might: 3, supertypes: ["champion"] });
    const state = makeState({
      cards: [field(rad.packedAmphitheater), champ("mine"), champ("theirs"), champ("away"), unit("plain", { might: 3 })],
      permanents: [
        { cardId: "mine", location: NORTH },
        { cardId: "theirs", controller: "p2", location: NORTH },
        { cardId: "away" },
        { cardId: "plain", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    expect(mightOf(state, "mine")).toBe(4);
    expect(mightOf(state, "theirs")).toBe(4);
    expect(mightOf(state, "away")).toBe(3);
    expect(mightOf(state, "plain")).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Rakelstake.
// ---------------------------------------------------------------------------

describe("Rakelstake", () => {
  const board = (controller: PlayerId | null) =>
    makeState({
      p1: { hand: ["u1", "u2", "post"], mainDeck: ["d1", "d2"], runePool: RICH },
      p2: { hand: ["post2"], mainDeck: ["e1", "e2"], runePool: RICH },
      cards: [
        field(rad.rakelstake),
        unit("u1"),
        unit("u2"),
        gearCard("post", { keywords: ["deploy"] }),
        gearCard("post2", { keywords: ["deploy"] }),
        unit("holder"),
        unit("d1"),
        unit("d2"),
        unit("e1"),
        unit("e2"),
      ],
      permanents: controller === null ? [] : [{ cardId: "holder", controller, location: NORTH }],
      battlefields: [controller === null ? "bf-north" : ["bf-north", controller]],
    });
  const play = (state: GameState, player: PlayerId, cardId: string) =>
    untilAsked(take(state, { type: "playUnitFromHand", playerId: player, cardId, destination: NORTH }));

  it("the first unit or gear a player plays here each turn: they Predict", () => {
    const asked = play(board("p1"), "p1", "u1");
    expect(fired(asked.events)).toBe(1);
    expect(asked.state.pending?.player).toBe("p1");
    expect(asked.state.pending?.prompt.kind).toBe("predict");
    // Recycle the top card.
    const done = settle(take(asked.state, { type: "decide", playerId: "p1", targets: ["d1"] }));
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "d1"]);
    // Not a second time this turn.
    const again = settle(play(done.state, "p1", "u2"));
    expect(fired(again.events)).toBe(0);
  });

  it("a [Deploy] gear counts, with nobody in control, and for the other player on their turn", () => {
    const gear = play(board(null), "p1", "post");
    expect(fired(gear.events)).toBe(1);
    expect(gear.state.pending?.prompt.kind).toBe("predict");
    const theirs: GameState = { ...board("p1"), turn: { player: "p2", phase: "main", number: 2 } };
    const p2 = play(theirs, "p2", "post2");
    expect(fired(p2.events)).toBe(1);
    expect(p2.state.pending?.player).toBe("p2");
  });

  it("a unit played to base sets nothing off", () => {
    const run = settle(take(board("p1"), { type: "playUnitFromHand", playerId: "p1", cardId: "u1", destination: BASE }));
    expect(fired(run.events)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Ruined Monastery.
// ---------------------------------------------------------------------------

describe("Ruined Monastery", () => {
  const setup: Setup = { cards: [unit("junk"), runeCard("r1", "calm")], p1: { hand: ["junk"], runeDeck: ["r1"] } };
  it("when you conquer here, you may discard 1 and channel 1 rune exhausted", () => {
    const run = conquer(rad.ruinedMonastery, setup, yesNaming("junk"));
    expect(fired(run.events)).toBe(1);
    expect(seatOf(run.state, "p1").hand).toEqual([]);
    expect(seatOf(run.state, "p1").trash).toContain("junk");
    expect(seatOf(run.state, "p1").runes).toEqual(["r1"]);
    expect(run.state.runes.r1?.exhausted).toBe(true);
  });
  it("declined, nothing happens", () => {
    const run = conquer(rad.ruinedMonastery, setup, no);
    expect(seatOf(run.state, "p1").hand).toEqual(["junk"]);
    expect(seatOf(run.state, "p1").runes).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Neeko, Blending In.
// ---------------------------------------------------------------------------

/** Test legends: one with an exhaust ability, one with an anthem. */
const alpha = unit("leg-a", { type: "legend", name: "Alpha Legend", abilities: [activated([exhaustSelf], draw(1))] });
const beta = unit("leg-b", {
  type: "legend",
  name: "Beta Legend",
  abilities: [passive({ target: "friendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 1 })],
});
const home = unit("home", { type: "legend", name: "Home Legend" });

function neekoBoard(chosen: CardId[] = ["leg-a", "leg-b"], hand: string[] = ["neeko"]) {
  return makeState({
    p1: { hand, mainDeck: ["d1", "d2", "d3"], legend: "home", chosenLegends: chosen, runePool: RICH },
    p2: { mainDeck: ["e1", "e2"] },
    cards: [
      as(rad.neekoBlendingIn, "neeko"),
      as(rad.neekoBlendingIn, "neeko2"),
      as(rad.neekoBlendingIn, "neeko3"),
      alpha,
      beta,
      home,
      unit("d1"),
      unit("d2"),
      unit("d3"),
      unit("e1"),
      unit("e2"),
      spellDoing("zap", dealDamage(9), [{ type: "unit" }]),
      spellDoing("rally", { op: "setLegend", who: "you", exhausted: false }),
    ],
  });
}
const playNeeko = (state: GameState, id = "neeko") => untilAsked(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: id }));

describe("Neeko, Blending In: when you play me, add one of the deck's legends", () => {
  it("asks which of the chosen legends, and adds it to the Legend Zone, ready", () => {
    const asked = playNeeko(neekoBoard());
    expect(fired(asked.events, "neeko")).toBe(1);
    const prompt = asked.state.pending?.prompt;
    expect(prompt?.kind).toBe("chooseFromRevealed");
    expect(prompt !== undefined && "legal" in prompt ? [...prompt.legal].sort() : []).toEqual(["leg-a", "leg-b"]);
    const done = settle(take(asked.state, { type: "decide", playerId: "p1", targets: ["leg-b"] }));
    expect(legendsOf(done.state, "p1")).toEqual(["home", "leg-b"]);
    expect(legendExhausted(done.state, "leg-b")).toBe(false);
    expect(done.events.some((e) => e.type === "legendAdded" && e.cardId === "leg-b")).toBe(true);
    // It is a legend in every respect: Beta's anthem reaches Neeko.
    expect(mightOf(done.state, "neeko")).toBe(5);
  });

  it("an added legend's activated ability can be used, exhausts it, and the Awaken Phase readies it", () => {
    const asked = playNeeko(neekoBoard());
    const done = settle(take(asked.state, { type: "decide", playerId: "p1", targets: ["leg-a"] })).state;
    expect(legalActions(done, "p1").some((a) => a.type === "activateAbility" && a.sourceId === "leg-a")).toBe(true);
    const used = settle(take(done, { type: "activateAbility", playerId: "p1", sourceId: "leg-a", abilityIndex: 0 })).state;
    expect(seatOf(used, "p1").hand).toEqual(["d1"]);
    expect(legendExhausted(used, "leg-a")).toBe(true);
    expect(applyAction(used, { type: "activateAbility", playerId: "p1", sourceId: "leg-a", abilityIndex: 0 }).ok).toBe(false);
    const theirs = settle(take(used, { type: "endTurn", playerId: "p1" })).state;
    const mine = settle(take(theirs, { type: "endTurn", playerId: "p2" })).state;
    expect(mine.turn.player).toBe("p1");
    expect(legendExhausted(mine, "leg-a")).toBe(false);
  });

  it("ruling: the legends are shared by every Neeko in the deck, and one already in the Legend Zone can't be added again", () => {
    const first = settle(playNeeko(neekoBoard(["leg-a", "leg-b"], ["neeko", "neeko2", "neeko3"])), naming("leg-a")).state;
    expect(legendsOf(first, "p1")).toEqual(["home", "leg-a"]);
    // The second Neeko has only Beta left to choose: no question, it is added.
    const second = settle(take(first, { type: "playUnitFromHand", playerId: "p1", cardId: "neeko2" }));
    expect(fired(second.events, "neeko2")).toBe(1);
    expect(legendsOf(second.state, "p1")).toEqual(["home", "leg-a", "leg-b"]);
    // A third finds nothing to add (R440.3.c, 2026-10-09: the creation is negated).
    const third = settle(take(second.state, { type: "playUnitFromHand", playerId: "p1", cardId: "neeko3" }));
    expect(third.state.pending).toBeNull();
    expect(legendsOf(third.state, "p1")).toEqual(["home", "leg-a", "leg-b"]);
  });

  it("ruling: the legend exists only while that Neeko is on the board", () => {
    const added = settle(playNeeko(neekoBoard(["leg-a", "leg-b"], ["neeko", "zap", "neeko2"])), naming("leg-b")).state;
    expect(mightOf(added, "neeko")).toBe(5);
    const killed = settle(take(added, { type: "playSpell", playerId: "p1", cardId: "zap", targets: ["neeko"] })).state;
    expect(killed.permanents.neeko).toBeUndefined();
    expect(legendsOf(killed, "p1")).toEqual(["home"]);
    // Gone, it can be chosen again by the next Neeko.
    const again = playNeeko(killed, "neeko2");
    const prompt = again.state.pending?.prompt;
    expect(prompt !== undefined && "legal" in prompt ? [...prompt.legal].sort() : []).toEqual(["leg-a", "leg-b"]);
  });

  it("a deck that chose no legends plays Neeko as a plain unit", () => {
    const run = settle(playNeeko(neekoBoard([])));
    expect(run.state.permanents.neeko).toBeDefined();
    expect(run.state.pending).toBeNull();
    expect(legendsOf(run.state, "p1")).toEqual(["home"]);
  });

  it("R355.10.g (2026-10-09): 'ready your legend' with two legends asks which", () => {
    const added = settle(playNeeko(neekoBoard(["leg-a"], ["neeko", "rally"]))).state;
    const tired: GameState = {
      ...added,
      players: {
        ...added.players,
        p1: {
          ...seatOf(added, "p1"),
          legendExhausted: true,
          addedLegends: seatOf(added, "p1").addedLegends!.map((l) => ({ ...l, exhausted: true })),
        },
      },
    };
    const asked = untilAsked(take(tired, { type: "playSpell", playerId: "p1", cardId: "rally" }));
    const prompt = asked.state.pending?.prompt;
    expect(prompt !== undefined && "legal" in prompt ? [...prompt.legal].sort() : []).toEqual(["home", "leg-a"]);
    const done = settle(take(asked.state, { type: "decide", playerId: "p1", targets: ["leg-a"] })).state;
    expect(legendExhausted(done, "leg-a")).toBe(false);
    expect(legendExhausted(done, "home")).toBe(true);
  });

  it("an 'exhaust your legend' cost is paid by an added legend once the Champion Legend is spent", () => {
    const added = settle(playNeeko(neekoBoard(["leg-a"], ["neeko"]))).state;
    const horn = gearCard("horn", { abilities: [activated([{ kind: "exhaustLegend" }], draw(1))] });
    const board: GameState = {
      ...added,
      cards: { ...added.cards, horn },
      permanents: { ...added.permanents, horn: { cardId: "horn", controller: "p1", exhausted: false, location: BASE, damage: 0 } },
      players: { ...added.players, p1: { ...seatOf(added, "p1"), legendExhausted: true } },
    };
    const used = settle(take(board, { type: "activateAbility", playerId: "p1", sourceId: "horn", abilityIndex: 0 })).state;
    expect(legendExhausted(used, "leg-a")).toBe(true);
    expect(seatOf(used, "p1").hand).toEqual(["d1"]);
    expect(applyAction(used, { type: "activateAbility", playerId: "p1", sourceId: "horn", abilityIndex: 0 }).ok).toBe(false);
  });

  it("R355.10.g (2026-10-09): with two ready legends, which one pays 'exhaust your legend' is the player's choice", () => {
    const added = settle(playNeeko(neekoBoard(["leg-a"], ["neeko"]))).state;
    // Bard, Mercurial's shape: "You may exhaust your legend as an additional cost to play me."
    const bard = unit("bard", { abilities: [{ kind: "additionalCost", optional: true, costs: [{ kind: "exhaustLegend" }] }] });
    const horn = gearCard("horn", { abilities: [activated([{ kind: "exhaustLegend" }], draw(1))] });
    const board: GameState = {
      ...added,
      cards: { ...added.cards, bard, horn },
      permanents: { ...added.permanents, horn: { cardId: "horn", controller: "p1", exhausted: false, location: BASE, damage: 0 } },
      players: { ...added.players, p1: { ...seatOf(added, "p1"), hand: ["bard"] } },
    };
    const offered = legalActions(board, "p1");
    const plays = offered.filter((a) => a.type === "playUnitFromHand" && a.cardId === "bard" && a.payOptional === true && a.destination?.kind === "base");
    expect(plays.map((a) => (a.type === "playUnitFromHand" ? a.exhaustLegend : undefined)).sort()).toEqual(["home", "leg-a"]);
    const uses = offered.filter((a) => a.type === "activateAbility" && a.sourceId === "horn");
    expect(uses.map((a) => (a.type === "activateAbility" ? a.exhaustLegend : undefined)).sort()).toEqual(["home", "leg-a"]);
    // A play that pays no such cost is not split.
    expect(offered.some((a) => a.type === "playUnitFromHand" && a.cardId === "bard" && a.payOptional === false && a.exhaustLegend !== undefined)).toBe(false);

    const paid = take(board, { type: "playUnitFromHand", playerId: "p1", cardId: "bard", payOptional: true, exhaustLegend: "leg-a" }).state;
    expect(legendExhausted(paid, "leg-a")).toBe(true);
    expect(legendExhausted(paid, "home")).toBe(false);
    const used = take(board, { type: "activateAbility", playerId: "p1", sourceId: "horn", abilityIndex: 0, exhaustLegend: "home" }).state;
    expect(legendExhausted(used, "home")).toBe(true);
    expect(legendExhausted(used, "leg-a")).toBe(false);
    // Absent, the Champion Legend pays first, as before.
    const unnamed = take(board, { type: "playUnitFromHand", playerId: "p1", cardId: "bard", payOptional: true }).state;
    expect(legendExhausted(unnamed, "home")).toBe(true);

    // Refused: an exhausted legend, something that is no legend of theirs, and a
    // legend named for a play that pays no "exhaust your legend".
    const spent = withLegendStatus(board, "leg-a", { exhausted: true });
    expect(applyAction(spent, { type: "playUnitFromHand", playerId: "p1", cardId: "bard", payOptional: true, exhaustLegend: "leg-a" }).ok).toBe(false);
    expect(applyAction(board, { type: "playUnitFromHand", playerId: "p1", cardId: "bard", payOptional: true, exhaustLegend: "horn" }).ok).toBe(false);
    expect(applyAction(board, { type: "playUnitFromHand", playerId: "p1", cardId: "bard", exhaustLegend: "leg-a" }).ok).toBe(false);
    // With one ready legend there is nothing to choose.
    expect(legalActions(spent, "p1").some((a) => "exhaustLegend" in a && a.exhaustLegend !== undefined)).toBe(false);
  });

  it("a legend's own 'exhaust me' on spells (Starry-Eyed Songstress's shape) exhausts that legend, never the other", () => {
    const singer = unit("leg-s", {
      type: "legend",
      name: "Singer Legend",
      abilities: [{ kind: "additionalCost", optional: true, forSpells: true, costs: [{ kind: "exhaustLegend" }], reduce: { energy: 2 } }],
    });
    const bolt = spellDoing("bolt", draw(1), [], { cost: cost({ energy: 3 }) });
    const start = neekoBoard(["leg-s"], ["neeko", "bolt"]);
    const added = settle(playNeeko({ ...start, cards: { ...start.cards, "leg-s": singer, bolt } })).state;
    expect(legendsOf(added, "p1")).toEqual(["home", "leg-s"]);
    // Nothing to choose: the cost names its legend.
    expect(legalActions(added, "p1").some((a) => a.type === "playSpell" && a.cardId === "bolt" && a.exhaustLegend !== undefined)).toBe(false);
    const before = energyLeft(added);
    const cast = take(added, { type: "playSpell", playerId: "p1", cardId: "bolt", payLegend: true }).state;
    expect(legendExhausted(cast, "leg-s")).toBe(true);
    expect(legendExhausted(cast, "home")).toBe(false);
    expect(energyLeft(cast)).toBe(before - 1);
    // With the singer spent, a ready Champion Legend does not pay "exhaust me".
    const spent = withLegendStatus(added, "leg-s", { exhausted: true });
    expect(applyAction(spent, { type: "playSpell", playerId: "p1", cardId: "bolt", payLegend: true }).ok).toBe(false);
  });

  it("Radiance FAQ (2026-10-26), item 1: a Neeko another player plays adds one of that player's chosen legends, never its owner's", () => {
    // Kharox's "Choose a unit in their trash and play it, ignoring its cost".
    const raid = spellDoing("raid", { op: "playFromOpponentTrash" });
    const start = neekoBoard(["leg-a"], []);
    const state: GameState = {
      ...start,
      turn: { player: "p2", phase: "main", number: 2 },
      cards: { ...start.cards, raid, "home-2": unit("home-2", { type: "legend", name: "Their Legend" }) },
      players: {
        ...start.players,
        p1: { ...seatOf(start, "p1"), trash: ["neeko"] },
        // p2's own deck has a Neeko, so p2 chose legends for it.
        p2: { ...seatOf(start, "p2"), legend: "home-2", hand: ["raid", "zap"], runePool: RICH, chosenLegends: ["leg-b"] },
      },
    };
    const run = settle(take(state, { type: "playSpell", playerId: "p2", cardId: "raid" }), naming("neeko"));
    expect(run.state.permanents.neeko?.controller).toBe("p2");
    // R56: still p1's card.
    expect(run.state.permanents.neeko?.owner).toBe("p1");
    expect(legendsOf(run.state, "p2")).toEqual(["home-2", "leg-b"]);
    expect(legendsOf(run.state, "p1")).toEqual(["home"]);
    // Gone, its legend goes with it, and the card to its owner's trash.
    const killed = settle(take(run.state, { type: "playSpell", playerId: "p2", cardId: "zap", targets: ["neeko"] })).state;
    expect(legendsOf(killed, "p2")).toEqual(["home-2"]);
    expect(seatOf(killed, "p1").trash).toContain("neeko");
  });

  it("an added legend that is Empowered is something its player controls that is Empowered (Shock Blast)", () => {
    const added = settle(playNeeko(neekoBoard(["leg-a"], ["neeko"]))).state;
    const board: GameState = { ...added, cards: { ...added.cards, sb: { ...mindVen.shockBlast, id: "sb" } } };
    expect(totalCostOf(board, "p1", "sb").energy).toBe(3);
    const empowered = withLegendStatus(board, "leg-a", { empowered: true });
    expect(totalCostOf(empowered, "p1", "sb").energy).toBe(1);
    // Not the opponent's.
    expect(totalCostOf(empowered, "p2", "sb").energy).toBe(3);
  });

  it("ruling: the chosen legends are hidden from the opponent until added", () => {
    const state = neekoBoard();
    const theirs = viewOf(state, "p2");
    expect(theirs.players.p1?.chosenLegends).toHaveLength(2);
    expect(theirs.players.p1?.chosenLegends).not.toContain("leg-a");
    expect(theirs.cards["leg-a"]).toBeUndefined();
    const mine = viewOf(state, "p1");
    expect(mine.players.p1?.chosenLegends).toEqual(["leg-a", "leg-b"]);
    expect(mine.cards["leg-a"]?.name).toBe("Alpha Legend");
    const added = settle(playNeeko(state), naming("leg-a")).state;
    expect(viewOf(added, "p2").cards["leg-a"]?.name).toBe("Alpha Legend");
  });
});

describe("Neeko, Blending In: the legends are chosen while building the deck (R103.1, 2026-10-09)", () => {
  const vex = DECK_LISTS[0]!;
  const withNeeko = (extra: CardInstance[], neeko = true): DeckList => {
    const main = vex.main.map(([card, n]) => [card, n] as [CardInstance, number]);
    if (neeko) {
      const last = main[main.length - 1]!;
      main[main.length - 1] = [last[0], last[1] - 1];
      main.push([rad.neekoBlendingIn, 1]);
    }
    return { ...vex, main, extraLegends: extra };
  };
  const errorsOf = (list: DeckList): string[] => {
    const { deck, cards } = instantiate(list, "p1");
    return validateDeck(deck, Object.fromEntries(cards.map((c) => [c.id, c])));
  };
  const three = [legends.darkChild, legends.handOfNoxus, legends.relentlessStorm];

  it("up to three different legends, or none, with Neeko in the deck", () => {
    expect(errorsOf(withNeeko(three))).toEqual([]);
    expect(errorsOf(withNeeko(three.slice(0, 1)))).toEqual([]);
    expect(errorsOf(withNeeko([]))).toEqual([]);
  });

  it("not four, not two of a name or the Champion Legend's, not a non-legend, and none without Neeko", () => {
    expect(errorsOf(withNeeko([...three, legends.butcherOfTheSands]))).toContain("tooManyExtraLegends");
    expect(errorsOf(withNeeko([legends.darkChild, { ...legends.darkChild, id: "dark-child-again" }]))).toContain("duplicateExtraLegend");
    expect(errorsOf(withNeeko([{ ...vex.legend, id: "gloomist-again" }]))).toContain("duplicateExtraLegend");
    expect(errorsOf(withNeeko([rad.neekoBlendingIn]))).toContain("extraLegendNotALegend");
    expect(errorsOf(withNeeko(three, false))).toContain("tooManyExtraLegends");
  });

  it("the choice goes into the game with the deck, one list for every copy", () => {
    const p1 = instantiate(withNeeko(three), "p1");
    const p2 = instantiate(DECK_LISTS[1]!, "p2");
    const deck: Deck = p1.deck;
    const started = startGame({
      cards: [...p1.cards, ...p2.cards],
      turnOrder: ["p1", "p2"],
      seats: { p1: { deck, battlefield: deck.battlefields[0]! }, p2: { deck: p2.deck, battlefield: p2.deck.battlefields[0]! } },
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(seatOf(started.state, "p1").chosenLegends).toEqual(["p1-dark-child", "p1-hand-of-noxus", "p1-relentless-storm"]);
    expect(seatOf(started.state, "p2").chosenLegends).toBeUndefined();
    // Chosen is not added: nothing is in the Legend Zone but the Champion Legend yet.
    expect(legendsOf(started.state, "p1")).toEqual([deck.legend]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["neutral-rad"] ?? [])].sort());
  });
});
