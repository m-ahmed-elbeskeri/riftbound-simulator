import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Ability, Effect } from "../src/abilities.js";
import { activated, dealDamage, draw, recall, replacesDeath, seq } from "../src/builders.js";
import { spend } from "../src/cost.js";
import { choicePoolFor, totalCostOf } from "../src/costing.js";
import { legalTargets } from "../src/decisions.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, characteristicsOf, isUnit, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as rad from "../src/decks/multi-rad.js";
// Other groups' cards, read only: what a unit gear changes about them.
import * as akali from "../src/decks/akali.js";
import * as chaosSfd from "../src/decks/chaos-sfd.js";
import * as orderOgn from "../src/decks/order-ogn.js";
import * as orderRad from "../src/decks/order-rad.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const BASE2: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 30, universalPower: 12 });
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

type Step = { state: GameState; events: GameEvent[] };

function take(state: GameState, action: Action): Step {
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
function settle(from: Step, prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined): Step {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 120; guard += 1) {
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

const naming = (...ids: string[]) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && ids.every((id) => a.targets?.includes(id)) && a.targets?.length === ids.length);
const reason = (state: GameState, action: Action): string | undefined => {
  const result = applyAction(state, action);
  return result.ok ? undefined : result.reason;
};

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect), ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
});
const turnOf = (state: GameState, player: PlayerId, number = 2): GameState => ({ ...state, turn: { player, phase: "main", number } });
const playUnit = (state: GameState, cardId: string, destination: Location = BASE, playerId: PlayerId = "p1", extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId, cardId, destination, ...extra });
const playSpell = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "activateAbility", playerId, sourceId, abilityIndex, ...extra });
const endTurn = (state: GameState, playerId: PlayerId, prefer?: (options: Action[], state: GameState) => Action | undefined) =>
  settle(take(state, { type: "endTurn", playerId }), prefer);
const withPermanent = (state: GameState, cardId: string, patch: Partial<GameState["permanents"][string]>): GameState => ({
  ...state,
  permanents: { ...state.permanents, [cardId]: { ...state.permanents[cardId]!, ...patch } },
});
/** Ready runes for `player`, on the board and in `state.runes`. */
function withRunes(state: GameState, player: PlayerId, count: number): GameState {
  const ids = Array.from({ length: count }, (_, i) => `rune-${player}-${i}`);
  return {
    ...state,
    cards: { ...state.cards, ...Object.fromEntries(ids.map((id) => [id, runeCard(id, "calm")])) },
    runes: { ...state.runes, ...Object.fromEntries(ids.map((id) => [id, { cardId: id, domain: "calm" as const, exhausted: false }])) },
    players: { ...state.players, [player]: { ...seatOf(state, player), runes: [...seatOf(state, player).runes, ...ids] } },
  };
}
const unitsPlayed = (events: GameEvent[]) => events.filter((e): e is Extract<GameEvent, { type: "unitPlayed" }> => e.type === "unitPlayed").map((e) => e.cardId);

// ---------------------------------------------------------------------------
// Ekko.
// ---------------------------------------------------------------------------

describe("Boy Who Shattered Time", () => {
  const board = (extraCards: CardInstance[] = [], extraPermanents: NonNullable<Parameters<typeof makeState>[0]>["permanents"] = []) =>
    makeState({
      p1: { legend: "ekko", legendEmpowered: true, hand: ["pricey", "cheap"], mainDeck: DECK, runePool: pool({ energy: 1 }) },
      p2: { mainDeck: DECK2 },
      cards: [
        as(rad.boyWhoShatteredTime, "ekko"),
        unit("pricey", { might: 3, cost: { energy: 3, power: {}, anyPower: 1 } }),
        unit("cheap", { might: 1 }),
        ...extraCards,
        ...FILLER,
      ],
      permanents: extraPermanents,
    });

  it("[Empower]: [1], exhaust: Empowers the Legend, only while it is not Empowered (R827.1.c.1)", () => {
    const state: GameState = { ...board(), players: { ...board().players, p1: { ...seatOf(board(), "p1"), legendEmpowered: false } } };
    const empowerIndex = abilitiesOf(state, "ekko").findIndex((a) => a.kind === "activated" && a.effect.op === "empowerSelf");
    const done = take(state, { type: "activateAbility", playerId: "p1", sourceId: "ekko", abilityIndex: empowerIndex }).state;
    const settled = settle({ state: done, events: [] }).state;
    expect(seatOf(settled, "p1").legendEmpowered).toBe(true);
    expect(seatOf(settled, "p1").legendExhausted).toBe(true);
    // Already Empowered: the [Empower] ability is not offered.
    const ready = { ...settled, players: { ...settled.players, p1: { ...seatOf(settled, "p1"), legendExhausted: false, runePool: pool({ energy: 1 }) } } };
    expect(reason(ready, { type: "activateAbility", playerId: "p1", sourceId: "ekko", abilityIndex: empowerIndex })).toBeDefined();
  });

  it("Disempower me, exhaust: the next unit costs [2][A] less, and dies at end of turn", () => {
    const used = settle(activate(board(), "ekko", 1)).state;
    expect(seatOf(used, "p1").legendEmpowered).toBe(false);
    // [3][A] less [2][A] is [1], and the pool holds exactly [1].
    expect(totalCostOf(used, "p1", "pricey")).toMatchObject({ energy: 1, anyPower: 0 });
    const played = settle(playUnit(used, "pricey")).state;
    expect(played.permanents.pricey).toBeDefined();
    expect(abilitiesOf(played, "pricey").some((a) => a.kind === "triggered" && a.effect.op === "killSelf")).toBe(true);
    // Spent: the next unit gets neither.
    expect(played.pendingDiscounts).toEqual([]);
    expect(played.modifiers.some((m) => m.modification.op === "nextUnitPlayed")).toBe(false);
    const ended = endTurn(played, "p1").state;
    expect(ended.permanents.pricey).toBeUndefined();
    expect(seatOf(ended, "p1").trash).toContain("pricey");
  });

  it("ruling: \"Kill me at end of turn\" is this turn only; a replaced death leaves a unit that never triggers again", () => {
    // A test-local Unlicensed Armory: its death is replaced by a recall.
    const armory: CardInstance = gear("armory", { abilities: [replacesDeath({ target: "friendlyUnits" }, seq(recall(0)))] });
    const used = settle(activate(board([armory], [{ cardId: "armory" }]), "ekko", 1)).state;
    const played = settle(playUnit(used, "pricey")).state;
    const ended = endTurn(played, "p1").state;
    expect(ended.permanents.pricey).toBeDefined();
    expect(abilitiesOf(ended, "pricey").some((a) => a.kind === "triggered" && a.effect.op === "killSelf")).toBe(false);
    // A whole round later it is still there.
    const later = endTurn(endTurn(ended, "p2").state, "p1").state;
    expect(later.permanents.pricey).toBeDefined();
  });

  it("ruling: a unit that changes zones before the end of turn loses the granted text (R124.1)", () => {
    const used = settle(activate(board(), "ekko", 1)).state;
    const played = settle(playUnit(used, "pricey")).state;
    const bounced = execute(played, { op: "returnToHand", targetIndex: 0 }, { controller: "p1", sourceId: "x", targets: ["pricey"] }).state;
    const rich: GameState = { ...bounced, players: { ...bounced.players, p1: { ...seatOf(bounced, "p1"), runePool: RICH } } };
    const again = settle(playUnit(rich, "pricey")).state;
    expect(abilitiesOf(again, "pricey").some((a) => a.kind === "triggered" && a.effect.op === "killSelf")).toBe(false);
    expect(endTurn(again, "p1").state.permanents.pricey).toBeDefined();
  });

  it("a unit token played first is \"the next unit\": it takes the text and the discount is gone", () => {
    const tokens: CardInstance = spellDoing("muster", { op: "createToken", token: "recruit", count: 1, to: "base" });
    const state: GameState = { ...board([tokens]), players: { ...board().players, p1: { ...seatOf(board(), "p1"), hand: ["muster", "pricey"], runePool: RICH } } };
    const used = settle(activate(state, "ekko", 1)).state;
    const made = settle(playSpell(used, "muster")).state;
    const token = Object.keys(made.permanents).find((id) => made.cards[id]?.name === "Recruit")!;
    expect(abilitiesOf(made, token).some((a) => a.kind === "triggered" && a.effect.op === "killSelf")).toBe(true);
    expect(made.pendingDiscounts).toEqual([]);
    expect(totalCostOf(made, "p1", "pricey")).toMatchObject({ energy: 3, anyPower: 1 });
  });
});

describe("Chronobreak", () => {
  /** p1 controls a, b at bf-north and c in base; bf-north is p1's. */
  const board = (): GameState =>
    makeState({
      p1: { hand: ["chrono"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.chronobreak, "chrono"), unit("a", { might: 2 }), unit("b", { might: 3 }), unit("c", { might: 1 }), ...FILLER],
      permanents: [
        { cardId: "a", location: NORTH, damage: 1 },
        { cardId: "b", location: NORTH },
        { cardId: "c", location: BASE },
      ],
      battlefields: [["bf-north", "p1"]],
    });

  it("offers every amount of Power up to the units its player controls, and prices each", () => {
    const plays = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "chrono");
    expect(plays.map((a) => (a.type === "playSpell" ? (a.payX ?? 0) : -1)).sort()).toEqual([0, 1, 2, 3]);
    expect(totalCostOf(board(), "p1", "chrono", { payX: 2 })).toMatchObject({ energy: 2, anyPower: 2 });
    // R356.2.a: "pay any amount" belongs to this card alone.
    const other: GameState = { ...board(), cards: { ...board().cards, plain: spellDoing("plain", draw(1)) }, players: { ...board().players, p1: { ...seatOf(board(), "p1"), hand: ["chrono", "plain"] } } };
    expect(reason(other, { type: "playSpell", playerId: "p1", cardId: "plain", payX: 1 })).toBe("noAdditionalCost");
  });

  it("any amount is legal, more than the units too (R356.2.a.1); the play list stops at the units", () => {
    const played = playSpell(board(), "chrono", { payX: 5 });
    expect(played.state.chain[0]).toMatchObject({ kind: "spell", paidX: 5 });
    const done = settle(played, (options, state) => {
      const prompt = state.pending?.prompt;
      if (prompt?.kind === "chooseFromRevealed" && prompt.legal.includes("p1")) return naming("p1")(options);
      return undefined;
    });
    expect(done.events.filter((e) => e.type === "banished")).toHaveLength(3);
    expect(reason(board(), { type: "playSpell", playerId: "p1", cardId: "chrono", payX: -1 })).toBe("noAdditionalCost");
  });

  it("banishes that many units you control, then each comes back where it stood or to base, as a new object", () => {
    const played = playSpell(board(), "chrono", { payX: 2 });
    expect(played.state.chain[0]).toMatchObject({ kind: "spell", paidX: 2 });
    // Three units, two to banish: which two is picked as it resolves; then
    // a, which stood at bf-north, goes back there; b's owner picks base.
    const done = settle(played, (options, state) => {
      const prompt = state.pending?.prompt;
      if (prompt?.kind === "chooseFromRevealed" && prompt.keep === 2) return naming("a", "b")(options);
      if (prompt?.kind === "chooseFromRevealed" && prompt.legal.includes("a") && prompt.legal.includes("b")) return naming("a")(options);
      if (prompt?.kind === "chooseFromRevealed" && prompt.legal.includes("p1")) {
        return naming(state.permanents.a === undefined ? "bf-north" : "p1")(options);
      }
      return undefined;
    });
    expect(done.events.filter((e) => e.type === "banished").map((e) => (e.type === "banished" ? e.cardId : ""))).toEqual(["a", "b"]);
    expect(unitsPlayed(done.events)).toEqual(["a", "b"]);
    expect(done.state.permanents.a).toMatchObject({ location: NORTH, damage: 0, exhausted: true });
    expect(done.state.permanents.b).toMatchObject({ location: BASE });
    expect(done.state.permanents.c).toMatchObject({ location: BASE });
    expect(seatOf(done.state, "p1").banished).toEqual([]);
  });

  it("each unit played back is a card played: \"when you play a card\" triggers once for each (R350.1, R383.3)", () => {
    const watcher: CardInstance = unit("watcher", {
      abilities: [{ kind: "triggered", trigger: { on: "cardPlayed", subject: "friendly" }, effect: draw(1) }],
    });
    const spells: CardInstance = unit("spells", {
      abilities: [{ kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly" }, effect: draw(1) }],
    });
    const base = board();
    const state: GameState = {
      ...base,
      cards: { ...base.cards, watcher, spells },
      permanents: {
        ...base.permanents,
        watcher: { cardId: "watcher", controller: "p1", owner: "p1", exhausted: false, location: BASE, damage: 0 },
        spells: { cardId: "spells", controller: "p1", owner: "p1", exhausted: false, location: BASE, damage: 0 },
      },
    };
    const cast = playSpell(state, "chrono", { payX: 2 });
    const done = settle(cast, (options, s) => {
      const prompt = s.pending?.prompt;
      if (prompt?.kind === "chooseFromRevealed" && prompt.keep === 2) return naming("a", "c")(options);
      if (prompt?.kind === "chooseFromRevealed" && prompt.legal.includes("p1")) return naming("p1")(options);
      return undefined;
    });
    expect(unitsPlayed(done.events)).toEqual(expect.arrayContaining(["a", "c"]));
    // `settle` keeps the cast's own events at the front of its list.
    const fired = (id: string) => done.events.filter((e) => e.type === "abilityTriggered" && e.cardId === id).length;
    // Chronobreak itself, then a and c played back: three cards.
    expect(fired("watcher")).toBe(3);
    // One spell among them.
    expect(fired("spells")).toBe(1);
  });

  it("ruling: the turn player's own units are played back first, in their order, then the opponent's", () => {
    // p1 controls s, a unit p2 owns, at bf-north beside a.
    const base = board();
    const state: GameState = {
      ...base,
      cards: { ...base.cards, s: unit("s", { might: 2 }) },
      permanents: { ...base.permanents, s: { cardId: "s", controller: "p1", owner: "p2", exhausted: false, location: NORTH, damage: 0 } },
    };
    const done = settle(playSpell(state, "chrono", { payX: 4 }), (options, s) => {
      const prompt = s.pending?.prompt;
      // p1 picks the order of their own three: c, then b, then a.
      if (prompt?.kind === "chooseFromRevealed" && s.pending?.player === "p1" && prompt.legal.includes("c")) return naming("c")(options);
      if (prompt?.kind === "chooseFromRevealed" && s.pending?.player === "p1" && prompt.legal.includes("b") && !prompt.legal.includes("bf-north")) return naming("b")(options);
      // p2 plays theirs back to their own base.
      if (prompt?.kind === "chooseFromRevealed" && s.pending?.player === "p2") return naming("p2")(options);
      return undefined;
    });
    expect(unitsPlayed(done.events)).toEqual(["c", "b", "a", "s"]);
    // The owner plays it, so it is theirs again (R56).
    expect(done.state.permanents.s).toMatchObject({ controller: "p2", location: BASE2 });
  });
});

// ---------------------------------------------------------------------------
// Ziggs.
// ---------------------------------------------------------------------------

describe("Hexplosives Expert and Hexplosive Minefield", () => {
  const board = (extra: { hand?: string[] } = {}) =>
    makeState({
      p1: { legend: "ziggs", hand: extra.hand ?? ["mine"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.hexplosivesExpert, "ziggs"), as(rad.hexplosiveMinefield, "mine"), unit("foe", { might: 6 }), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
  const bombs = (state: GameState) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === "Bomb");

  it("[1][A], exhaust: plays a Bomb gear token to a battlefield of its controller's choice", () => {
    const done = settle(activate(board(), "ziggs", 0), (options) => naming("bf-north")(options));
    expect(bombs(done.state).map((b) => b.location)).toEqual([NORTH]);
    expect(seatOf(done.state, "p1").legendExhausted).toBe(true);
  });

  it("[Action]: kills any number of friendly Bombs, then at end of turn plays that many to a single battlefield", () => {
    let state = board();
    for (let i = 0; i < 2; i += 1) {
      state = settle(activate(state, "ziggs", 0), (options) => naming("bf-north")(options)).state;
      state = { ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), legendExhausted: false } } };
    }
    expect(bombs(state)).toHaveLength(2);
    const ids = bombs(state).map((b) => b.cardId);
    const cast = settle(playSpell(state, "mine"), (options, s) => (s.pending?.prompt.kind === "chooseUnitsWithin" ? naming(...ids)(options) : undefined));
    // Each Bomb's Deathknell dealt 2 to the enemy unit there.
    expect(bombs(cast.state)).toHaveLength(0);
    expect(cast.state.permanents.foe?.damage).toBe(4);
    expect(cast.state.delayed).toHaveLength(1);
    const ended = endTurn(cast.state, "p1", (options, s) => (s.pending?.prompt.kind === "chooseFromRevealed" ? naming("bf-south")(options) : undefined));
    expect(bombs(ended.state).map((b) => b.location)).toEqual([SOUTH, SOUTH]);
  });

  it("killing none plays none", () => {
    const cast = settle(playSpell(board(), "mine"));
    expect(cast.state.delayed).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Mordekaiser.
// ---------------------------------------------------------------------------

describe("Iron Revenant", () => {
  const board = () =>
    makeState({
      p1: { legend: "morde", trash: ["dead-unit", "dead-spell", "dead-gear"], hand: ["helm", "zap"], mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [
        as(rad.ironRevenant, "morde"),
        unit("dead-unit"),
        spellDoing("dead-spell", draw(1)),
        gear("dead-gear"),
        gear("helm", { cost: { energy: 0, power: {}, anyPower: 1 } }),
        spellDoing("zap", draw(1), [], { cost: { energy: 0, power: {}, anyPower: 1 } }),
        ...FILLER,
      ],
    });

  it("[Reaction] banish a unit or gear from your trash, exhaust: [Add] [A] that only plays units or gear", () => {
    const cost = rad.ironRevenant.abilities[0];
    const chosen = cost?.kind === "activated" ? cost.costs[0] : undefined;
    expect(chosen?.kind === "chosen" ? choicePoolFor(board(), "p1", chosen, "morde") : []).toEqual(["dead-unit", "dead-gear"]);
    const done = activate(board(), "morde", 0, { costChoices: [["dead-gear"]] });
    expect(seatOf(done.state, "p1").banished).toEqual(["dead-gear"]);
    expect(seatOf(done.state, "p1").trash).toEqual(["dead-unit", "dead-spell"]);
    expect(done.events.some((e) => e.type === "banished" && e.cardId === "dead-gear")).toBe(true);
    const poolNow = seatOf(done.state, "p1").runePool;
    expect(spend(poolNow, { energy: 0, power: {}, anyPower: 1 }, { kind: "playCard", cardType: "gear" })).toBeDefined();
    expect(spend(poolNow, { energy: 0, power: {}, anyPower: 1 }, { kind: "playCard", cardType: "unit" })).toBeDefined();
    expect(spend(poolNow, { energy: 0, power: {}, anyPower: 1 }, { kind: "playCard", cardType: "spell" })).toBeUndefined();
    expect(reason(done.state, { type: "playSpell", playerId: "p1", cardId: "zap" })).toBe("cannotAffordCost");
    expect(playUnit(done.state, "helm").state.permanents.helm).toBeDefined();
    // A spell in the trash pays nothing.
    expect(reason(board(), { type: "activateAbility", playerId: "p1", sourceId: "morde", abilityIndex: 0, costChoices: [["dead-spell"]] })).toBeDefined();
  });
});

describe("Realm of Death", () => {
  it("-2 to an enemy unit and +2 to a friendly one, then they deal their Mights to each other", () => {
    const state = makeState({
      p1: { hand: ["realm"], runePool: RICH },
      cards: [as(rad.realmOfDeath, "realm"), unit("mine", { might: 3 }), unit("foe", { might: 5 })],
      permanents: [{ cardId: "mine" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(playSpell(state, "realm", { targets: ["foe", "mine"] })).state;
    // foe 5-2 = 3 deals 3 to mine (5); mine deals 5 to foe (3): foe dies.
    expect(done.permanents.foe).toBeUndefined();
    expect(done.permanents.mine?.damage).toBe(3);
    expect(mightOf(done, "mine")).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Orianna.
// ---------------------------------------------------------------------------

describe("Lady of Clockwork: a gear that becomes a unit", () => {
  const becomeUnit = (state: GameState, gearId: string, sourceId = "lady") =>
    execute(state, { op: "becomeUnitGear", targetIndex: 0 }, { controller: "p1", sourceId, targets: [gearId] });

  const board = (extraCards: CardInstance[] = [], permanents: NonNullable<Parameters<typeof makeState>[0]>["permanents"] = []) =>
    makeState({
      p1: { legend: "lady", mainDeck: DECK, runeDeck: ["r1", "r2"] },
      p2: { mainDeck: DECK2 },
      cards: [
        as(rad.ladyOfClockwork, "lady"),
        gear("cog", { cost: { energy: 3, power: {}, anyPower: 0 } }),
        gear("spring", { cost: { energy: 2, power: {}, anyPower: 0 } }),
        runeCard("r1", "calm"),
        runeCard("r2", "mind"),
        ...extraCards,
        ...FILLER,
      ],
      permanents: [{ cardId: "cog" }, { cardId: "spring" }, ...permanents],
      battlefields: ["bf-north", "bf-south"],
    });

  it("at the start of its Main Phase, may pay [1] to choose a friendly gear: a unit with Might equal to its Energy cost", () => {
    const start = turnOf(board(), "p2");
    const done = endTurn(start, "p2", (options, state) =>
      state.pending?.prompt.kind === "chooseTargets" ? naming("cog")(options) : undefined,
    ).state;
    expect(done.turn).toMatchObject({ player: "p1", phase: "main" });
    expect(isUnit(done, "cog")).toBe(true);
    expect(isUnit(done, "spring")).toBe(false);
    expect(mightOf(done, "cog")).toBe(3);
    expect(done.cards.cog?.type).toBe("gear");
    // It moves like a unit (R152.2, 2026-10-09) and contests where it goes.
    const moved = take(done, { type: "standardMove", playerId: "p1", cardId: "cog", destination: NORTH }).state;
    expect(moved.permanents.cog?.location).toEqual(NORTH);
    const settled = settle({ state: moved, events: [] }).state;
    expect(settled.battlefields["bf-north"]?.controller).toBe("p1");
  });

  it("until you choose another gear with me: the old one stops being a unit as the new one is chosen", () => {
    const first = becomeUnit(withPermanent(board(), "cog", { location: NORTH }), "cog").state;
    expect(isUnit(first, "cog")).toBe(true);
    // Choosing the same one again changes nothing.
    expect(isUnit(becomeUnit(first, "cog").state, "cog")).toBe(true);
    // The next Main Phase chooses spring: cog is no unit from the choice on,
    // and as a non-[Deploy] gear at a battlefield it goes home (R149.3).
    const start = turnOf(withPermanent(first, "cog", { damage: 1 }), "p2");
    const done = endTurn(start, "p2", (options, state) =>
      state.pending?.prompt.kind === "chooseTargets" ? naming("spring")(options) : undefined,
    ).state;
    expect(isUnit(done, "spring")).toBe(true);
    expect(isUnit(done, "cog")).toBe(false);
    expect(done.permanents.cog).toMatchObject({ location: BASE, damage: 0 });
  });

  it("ruling: an attached Equipment detaches as it becomes a unit, and its Equip then does nothing (R143.5.b, R143.5.a)", () => {
    const blade = as(rad.bladeOfTheExile, "blade");
    const state = board([blade, unit("host", { might: 2 })], [
      { cardId: "host", location: NORTH },
      { cardId: "blade", location: NORTH, attachedTo: "host" },
    ]);
    expect(mightOf(state, "host")).toBe(5);
    const done = becomeUnit(state, "blade");
    expect(done.state.permanents.blade?.attachedTo).toBeUndefined();
    expect(done.state.permanents.blade?.location).toEqual(NORTH);
    expect(done.events.some((e) => e.type === "detached")).toBe(true);
    expect(mightOf(done.state, "blade")).toBe(3);
    expect(mightOf(done.state, "host")).toBe(2);
    // R143.5.a — "If a Unit would be Attached, nothing happens."
    const rich = { ...done.state, players: { ...done.state.players, p1: { ...seatOf(done.state, "p1"), runePool: RICH } } };
    const equipped = settle(activate(rich, "blade", 0, { targets: ["host"] })).state;
    expect(equipped.permanents.blade?.attachedTo).toBeUndefined();
  });

  it("ruling: a [Deploy] gear that becomes a unit at an enemy battlefield contests it, and fights", () => {
    const ball = as(rad.theBall, "ball");
    const state = makeState({
      p1: { legend: "lady", mainDeck: DECK, runeDeck: ["r1", "r2"] },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.ladyOfClockwork, "lady"), ball, unit("foe", { might: 3 }), runeCard("r1", "calm"), runeCard("r2", "mind"), ...FILLER],
      permanents: [{ cardId: "ball", location: NORTH }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const made = becomeUnit(state, "ball");
    expect(made.state.battlefields["bf-north"]?.contestedBy).toBe("p1");
    // Through the trigger: the cleanup after it stages the combat, and the
    // Ball (5) beats foe (3) and conquers.
    const fought = endTurn(turnOf(state, "p2"), "p2", (options, s) =>
      s.pending?.prompt.kind === "chooseTargets" ? naming("ball")(options) : undefined,
    );
    expect(fought.events.some((e) => e.type === "combatOpened")).toBe(true);
    expect(fought.state.permanents.foe).toBeUndefined();
    expect(fought.state.battlefields["bf-north"]?.controller).toBe("p1");
  });

  it("ruling: once another gear is chosen, Equipment stays attached to the old one, and a [Deploy] gear in base stays in base", () => {
    const ball = as(rad.theBall, "ball");
    const sword = gear("sword", { tags: ["Equipment"], attachment: { mightBonus: 2 } });
    const state = board([ball, sword], [{ cardId: "ball", location: BASE }, { cardId: "sword", attachedTo: "ball" }]);
    const made = becomeUnit(state, "ball").state;
    expect(mightOf(made, "ball")).toBe(7);
    // Lady of Clockwork chooses cog: the Ball is a gear again, where it was,
    // still wearing the sword (R137.3.b: its Might bonus has nothing to add to).
    const next = becomeUnit(made, "cog").state;
    expect(isUnit(next, "ball")).toBe(false);
    expect(next.permanents.sword?.attachedTo).toBe("ball");
    expect(next.permanents.ball?.location).toEqual(BASE);
    const settled = settle({ state: next, events: [] }).state;
    expect(settled.permanents.ball?.location).toEqual(BASE);
  });

  it("a unit gear dies to lethal damage, as a unit and as a gear", () => {
    const made = becomeUnit(board(), "spring").state;
    const zap = spellDoing("zap", dealDamage(2, 0), [{ type: "unit" }]);
    const withZap: GameState = { ...made, cards: { ...made.cards, zap }, players: { ...made.players, p1: { ...seatOf(made, "p1"), hand: ["zap"], runePool: RICH } } };
    const done = settle(playSpell(withZap, "zap", { targets: ["spring"] }));
    expect(done.state.permanents.spring).toBeUndefined();
    expect(done.events.some((e) => e.type === "unitKilled" && e.cardId === "spring" && e.unitGear === true)).toBe(true);
    expect(done.state.triggeredThisTurn["unitDied:p1"]).toBe(1);
    expect(done.state.triggeredThisTurn["gearDied:p1"]).toBe(1);
  });

  it("ruling: the gap, in which the old unit gear has stopped being one and the new one is not one yet", () => {
    // cog is the unit gear; the next Main Phase opens and spring is chosen.
    const first = becomeUnit(board(), "cog").state;
    let state = take(turnOf(first, "p2"), { type: "endTurn", playerId: "p2" }).state;
    const asked: string[] = [];
    while (state.pending !== null) {
      const prompt = state.pending.prompt.kind;
      asked.push(prompt);
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      const pick = prompt === "chooseTargets" ? naming("spring")(options) : options.find((a) => a.type === "decide" && a.perform === true);
      state = take(state, pick ?? options[0]!).state;
    }
    // "You may" first, then the gear (R383.3.a), then the [1] paid: finalized.
    expect(asked).toEqual(["confirmOptional", "chooseTargets"]);
    expect(state.chain).toHaveLength(1);
    // Finalized, not yet resolved: "neither gear is a unit".
    expect(isUnit(state, "cog")).toBe(false);
    expect(isUnit(state, "spring")).toBe(false);
    const resolved = settle({ state, events: [] }).state;
    expect(isUnit(resolved, "spring")).toBe(true);
    expect(isUnit(resolved, "cog")).toBe(false);
  });

  it("becoming a unit gear with 5 Might is not becoming Mighty (R709, R137.3.b)", () => {
    const ball = as(rad.theBall, "ball");
    const state = turnOf(board([ball], [{ cardId: "ball", location: NORTH }]), "p2");
    const done = endTurn(state, "p2", (options, s) => (s.pending?.prompt.kind === "chooseTargets" ? naming("ball")(options) : undefined));
    expect(isUnit(done.state, "ball")).toBe(true);
    expect(mightOf(done.state, "ball")).toBe(5);
    expect(done.events.some((e) => e.type === "becameMighty")).toBe(false);
  });

  it("\"a unit\" filters and friendly-unit anthems reach it; \"a gear\" filters still do", () => {
    const anthem: CardInstance = unit("captain", { abilities: [{ kind: "passive", scope: { target: "otherFriendlyUnits" }, modification: { layer: "arithmetic", op: "addMight", amount: 1 } }] });
    const made = becomeUnit(board([anthem], [{ cardId: "captain" }]), "cog").state;
    expect(mightOf(made, "cog")).toBe(4);
    const zap = spellDoing("zap", dealDamage(1, 0), [{ type: "unit" }]);
    const withZap: GameState = { ...made, cards: { ...made.cards, zap }, players: { ...made.players, p1: { ...seatOf(made, "p1"), hand: ["zap"], runePool: RICH } } };
    const targets = legalActions(withZap, "p1").flatMap((a) => (a.type === "playSpell" && a.cardId === "zap" ? (a.targets ?? []) : []));
    expect(targets).toContain("cog");
    expect(targets).not.toContain("spring");
  });
});

describe("a unit gear is a unit wherever the rules count units (R152.2, 2026-10-09)", () => {
  const makeUnitGear = (state: GameState, gearId: string, controller: PlayerId = "p1") =>
    execute(state, { op: "becomeUnitGear", targetIndex: 0 }, { controller, sourceId: `lady-${controller}`, targets: [gearId] }).state;
  const cog = (id: string, energy = 3, extra: Partial<CardInstance> = {}) => gear(id, { cost: { energy, power: {}, anyPower: 0 }, ...extra });

  it("Seraphine, Not Alone counts an exhausted unit gear among \"other exhausted units you control\"", () => {
    const state = makeState({
      cards: [orderRad.seraphineNotAlone, cog("cog"), cog("spring")],
      permanents: [{ cardId: "seraphine-not-alone" }, { cardId: "cog", exhausted: true }, { cardId: "spring", exhausted: true }],
    });
    expect(mightOf(state, "seraphine-not-alone")).toBe(1);
    // cog becomes a unit; spring, exhausted, is still only a gear.
    expect(mightOf(makeUnitGear(state, "cog"), "seraphine-not-alone")).toBe(2);
  });

  it("Ancient Warmonger counts enemy units here, a unit gear among them, and no other gear", () => {
    const deployGear = cog("standard", 2, { keywords: ["deploy"] });
    const sword = cog("sword", 1, { tags: ["Equipment"], attachment: { mightBonus: 1 } });
    const state = makeState({
      cards: [chaosSfd.ancientWarmonger, unit("foe", { might: 3 }), deployGear, sword, cog("theirs", 2, { keywords: ["deploy"] })],
      permanents: [
        { cardId: "ancient-warmonger", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "standard", controller: "p2", location: NORTH },
        { cardId: "sword", controller: "p2", location: NORTH, attachedTo: "foe" },
        { cardId: "theirs", controller: "p2", location: NORTH },
      ],
    });
    const attacking = withPermanent(state, "ancient-warmonger", { designation: "attacker" });
    // Printed 4, one enemy unit: neither the [Deploy] gear nor the Equipment counts.
    expect(mightOf(attacking, "ancient-warmonger")).toBe(5);
    expect(mightOf(makeUnitGear(attacking, "theirs", "p2"), "ancient-warmonger")).toBe(6);
  });

  it("Cull the Weak: a unit gear is one of its controller's units to kill", () => {
    const state = makeState({
      p1: { hand: ["cull"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [{ ...orderOgn.cullTheWeak, id: "cull" }, cog("cog"), unit("foe"), ...FILLER],
      permanents: [{ cardId: "cog" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(playSpell(makeUnitGear(state, "cog"), "cull")).state;
    expect(done.permanents.cog).toBeUndefined();
    expect(done.permanents.foe).toBeUndefined();
  });

  it("Divine Judgment: a unit gear may be kept as one of the 2 units, and is then not asked about among the gear", () => {
    const state = makeState({
      p1: { hand: ["judgment"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [{ ...orderOgn.divineJudgment, id: "judgment" }, unit("u1"), unit("u2"), cog("cog"), cog("spring"), cog("gizmo"), ...FILLER],
      permanents: [{ cardId: "u1" }, { cardId: "u2" }, { cardId: "cog" }, { cardId: "spring" }, { cardId: "gizmo" }],
    });
    const asked: string[][] = [];
    const done = settle(playSpell(makeUnitGear(state, "cog"), "judgment"), (options, s) => {
      const prompt = s.pending?.prompt;
      if (prompt?.kind !== "chooseFromRevealed") return undefined;
      asked.push([...prompt.legal]);
      return naming("u1", "cog")(options);
    }).state;
    // One question: the units, the unit gear among them. The gear left are two.
    expect(asked).toEqual([["u1", "u2", "cog"]]);
    expect(Object.keys(done.permanents).sort()).toEqual(["cog", "gizmo", "spring", "u1"]);
    expect(seatOf(done, "p1").mainDeck).toContain("u2");
  });

  it("Not So Fast's \"chooses a friendly unit\" sees a spell choosing a unit gear", () => {
    const zap = spellDoing("zap", dealDamage(1, 0), [{ type: "unit" }]);
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { hand: ["zap"], mainDeck: DECK2, runePool: RICH },
      cards: [zap, cog("cog"), ...FILLER],
      permanents: [{ cardId: "cog" }],
    });
    const cast = playSpell({ ...makeUnitGear(state, "cog"), turn: { player: "p2", phase: "main", number: 2 } }, "zap", { targets: ["cog"] }, "p2").state;
    expect(legalTargets(cast, "p1", { type: "spellOnChain", controller: "enemy", choosesFriendly: ["unit"] })).toEqual(["zap"]);
  });

  it("Zhonya's Hourglass as a unit gear: its \"kill this instead\" is not replaced again, so it dies (R370.2, 2026-10-09)", () => {
    const zap = spellDoing("zap", dealDamage(5, 0), [{ type: "unit" }]);
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { hand: ["zap"], mainDeck: DECK2, runePool: RICH },
      cards: [akali.zhonyasHourglass, zap, unit("guard", { might: 2 }), ...FILLER],
      permanents: [{ cardId: "zhonyas-hourglass", location: NORTH }, { cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const made = { ...makeUnitGear(state, "zhonyas-hourglass"), turn: { player: "p2" as const, phase: "main" as const, number: 2 } };
    expect(mightOf(made, "zhonyas-hourglass")).toBe(2);
    const done = settle(playSpell(made, "zap", { targets: ["zhonyas-hourglass"] }, "p2"));
    // Its own death is replaced by "kill this", which it cannot replace again.
    expect(done.state.permanents["zhonyas-hourglass"]).toBeUndefined();
    expect(seatOf(done.state, "p1").trash).toContain("zhonyas-hourglass");
    expect(done.events.filter((e) => e.type === "eventReplaced")).toHaveLength(1);
    // It died once, as a unit gear: a unit and a gear (R152.2).
    expect(done.events.filter((e) => e.type === "unitKilled" && e.cardId === "zhonyas-hourglass")).toHaveLength(1);
    expect(done.state.triggeredThisTurn["unitDied:p1"]).toBe(1);
  });

  it("Prodigal Explorer: a unit gear's ability choosing an enemy unit is a unit ability", () => {
    const lance = cog("lance", 2, { abilities: [{ ...activated([{ kind: "exhaustSelf" }], dealDamage(1, 0)), targeting: { filters: [{ type: "unit", controller: "enemy" }] } }] });
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [lance, unit("foe", { might: 3 }), ...FILLER],
      permanents: [{ cardId: "lance" }, { cardId: "foe", controller: "p2" }],
    });
    // As a plain gear its ability is no unit's.
    expect(activate(state, "lance", 0, { targets: ["foe"] }).state.triggeredThisTurn["choseEnemies:p1"]).toBeUndefined();
    expect(activate(makeUnitGear(state, "lance"), "lance", 0, { targets: ["foe"] }).state.triggeredThisTurn["choseEnemies:p1"]).toBe(1);
  });
});

describe("The Ball", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ball"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.theBall, "ball"), unit("foe", { might: 4 }), unit("foe2", { might: 4 }), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, { cardId: "foe2", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p2"], ["bf-south", "p2"]],
    });

  it("[Deploy]: played to a battlefield; when played, choose one: draw 1, or deal 2 to enemy units here", () => {
    const drew = settle(playUnit(board(), "ball", NORTH), (options, s) => (s.pending?.prompt.kind === "chooseMode" ? naming("0")(options) : undefined));
    expect(seatOf(drew.state, "p1").hand).toEqual(["d1"]);
    const hit = settle(playUnit(board(), "ball", NORTH), (options, s) => (s.pending?.prompt.kind === "chooseMode" ? naming("1")(options) : undefined));
    expect(hit.state.permanents.foe?.damage).toBe(2);
    expect(hit.state.permanents.foe2?.damage).toBe(0);
  });

  it("when moved, choose one again: by an effect as a gear, and by its own [Ganking] move once a unit", () => {
    const placed = settle(playUnit(board(), "ball", NORTH), (options, s) => (s.pending?.prompt.kind === "chooseMode" ? naming("0")(options) : undefined)).state;
    const shove = spellDoing("shove", { op: "moveGear", targetIndex: 0, atTargetIndex: 1 }, [{ type: "gear", controller: "friendly", withKeyword: "deploy" }, { type: "battlefield", notLocationOf: 0 }]);
    const state: GameState = { ...placed, cards: { ...placed.cards, shove }, players: { ...placed.players, p1: { ...seatOf(placed, "p1"), hand: ["shove"] } } };
    const moved = settle(playSpell(state, "shove", { targets: ["ball", "bf-south"] }), (options, s) => (s.pending?.prompt.kind === "chooseMode" ? naming("1")(options) : undefined));
    expect(moved.state.permanents.ball?.location).toEqual(SOUTH);
    expect(moved.state.permanents.foe2?.damage).toBe(2);
    // As a unit (Lady of Clockwork), [Ganking] takes it battlefield to battlefield.
    const unitBall = execute(moved.state, { op: "becomeUnitGear", targetIndex: 0 }, { controller: "p1", sourceId: "lady", targets: ["ball"] }).state;
    expect(keywordsOf(unitBall, "ball")).toContain("ganking");
    const ganked = take({ ...unitBall, battlefields: { ...unitBall.battlefields, "bf-south": { ...unitBall.battlefields["bf-south"]!, contestedBy: null } } }, {
      type: "standardMove",
      playerId: "p1",
      cardId: "ball",
      destination: NORTH,
    });
    expect(ganked.events.some((e) => e.type === "abilityTriggered" && e.cardId === "ball")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// K'Sante.
// ---------------------------------------------------------------------------

describe("Pride of Nazumah", () => {
  it("[1], exhaust: a friendly unit has [Assault] equal to its [Shield] this turn", () => {
    const state = makeState({
      p1: { legend: "ksante", runePool: RICH },
      cards: [as(rad.prideOfNazumah, "ksante"), unit("wall", { might: 3, keywords: ["shield"], shield: 2 })],
      permanents: [{ cardId: "wall" }],
    });
    const done = settle(activate(state, "ksante", 0, { targets: ["wall"] })).state;
    expect(characteristicsOf(done, "wall").assault).toBe(2);
    expect(keywordsOf(done, "wall")).toContain("assault");
    expect(mightOf(withPermanent(done, "wall", { designation: "attacker" }), "wall")).toBe(5);
    // More Shield later in the turn is more Assault.
    const more = execute(done, { op: "grantKeywordFor", keyword: "shield", value: 1, duration: "thisTurn", targetIndex: 0 }, { controller: "p1", sourceId: "x", targets: ["wall"] }).state;
    expect(characteristicsOf(more, "wall").assault).toBe(3);
  });
});

describe("Ntofo Strikes", () => {
  it("[Action] gives a friendly unit [Shield 2] this turn, then deals its [Shield] to an enemy unit", () => {
    const state = makeState({
      p1: { hand: ["ntofo"], runePool: RICH },
      cards: [as(rad.ntofoStrikes, "ntofo"), unit("wall", { might: 2, keywords: ["shield"] }), unit("foe", { might: 5 })],
      permanents: [{ cardId: "wall" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(playSpell(state, "ntofo", { targets: ["wall", "foe"] })).state;
    // Printed [Shield] 1 plus [Shield 2]: 3.
    expect(characteristicsOf(done, "wall").shield).toBe(3);
    expect(done.permanents.foe?.damage).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Riven.
// ---------------------------------------------------------------------------

describe("The Exile", () => {
  const board = () =>
    makeState({
      p1: { legend: "riven", hand: ["u1", "u2"], runePool: RICH },
      cards: [as(rad.theExile, "riven"), unit("u1"), unit("u2"), unit("theirs")],
      permanents: [{ cardId: "theirs", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });

  it("units you play to battlefields you control enter ready; to base they enter exhausted", () => {
    expect(playUnit(board(), "u1", NORTH).state.permanents.u1?.exhausted).toBe(false);
    expect(playUnit(board(), "u1", BASE).state.permanents.u1?.exhausted).toBe(true);
  });

  it("a unit token played to a battlefield you control enters ready too", () => {
    const muster = spellDoing("muster", { op: "createToken", token: "recruit", count: 1, to: "sourceLocation" });
    const state: GameState = { ...board(), cards: { ...board().cards, muster } };
    const made = execute(state, { op: "createToken", token: "recruit", count: 1 }, { controller: "p1", sourceId: "x", targets: [], answer: ["bf-north"] });
    const done = made.pause !== undefined ? execute(made.state, made.pause.resume, { ...made.pause.context, answer: ["bf-north"] }) : made;
    const token = Object.keys(done.state.permanents).find((id) => done.state.cards[id]?.name === "Recruit")!;
    expect(done.state.permanents[token]).toMatchObject({ location: NORTH, exhausted: false });
  });
});

describe("Blade of the Exile", () => {
  const board = () =>
    makeState({
      p1: { hand: [], runePool: RICH },
      cards: [as(rad.bladeOfTheExile, "blade"), unit("host", { might: 2 }), unit("helper", { might: 1 })],
      permanents: [{ cardId: "blade" }, { cardId: "host", location: NORTH }, { cardId: "helper" }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

  it("[Equip] [A]: +3 [M] and [Ganking]", () => {
    const done = settle(activate(board(), "blade", 0, { targets: ["host"] })).state;
    expect(done.permanents.blade?.attachedTo).toBe("host");
    expect(mightOf(done, "host")).toBe(5);
    expect(keywordsOf(done, "host")).toContain("ganking");
    // Ganking: battlefield to battlefield.
    expect(reason(done, { type: "standardMove", playerId: "p1", cardId: "host", destination: SOUTH })).toBeUndefined();
  });

  it("[Equip] by exhausting a friendly unit instead", () => {
    const state: GameState = { ...board(), players: { ...board().players, p1: { ...seatOf(board(), "p1"), runePool: pool() } } };
    expect(reason(state, { type: "activateAbility", playerId: "p1", sourceId: "blade", abilityIndex: 0, targets: ["host"] })).toBe("cannotPayAbilityCost");
    const done = settle(activate(state, "blade", 1, { targets: ["host"], costChoices: [["helper"]] }));
    expect(done.state.permanents.blade?.attachedTo).toBe("host");
    expect(done.state.permanents.helper?.exhausted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Seraphine.
// ---------------------------------------------------------------------------

describe("Starry-Eyed Songstress", () => {
  const board = (units = 3) =>
    makeState({
      p1: { legend: "sera", hand: ["bolt"], mainDeck: DECK, runePool: pool({ energy: 1 }) },
      cards: [
        as(rad.starryEyedSongstress, "sera"),
        spellDoing("bolt", draw(1), [], { cost: { energy: 3, power: {}, anyPower: 0 } }),
        ...["u1", "u2", "u3", "u4"].map((id) => unit(id)),
        ...FILLER,
      ],
      permanents: ["u1", "u2", "u3", "u4"].slice(0, units).map((cardId) => ({ cardId })),
    });

  it("a spell may be played exhausting the Legend and three friendly units, for [2] less", () => {
    expect(totalCostOf(board(), "p1", "bolt", { payLegend: true })).toMatchObject({ energy: 1 });
    const offered = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "bolt");
    expect(offered.some((a) => a.type === "playSpell" && a.payLegend === true)).toBe(true);
    // Without it, [3] is more than the pool holds.
    expect(reason(board(), { type: "playSpell", playerId: "p1", cardId: "bolt" })).toBe("cannotAffordCost");
    const played = playSpell(board(), "bolt", { payLegend: true, costChoices: [["u1", "u2", "u3"]] });
    expect(seatOf(played.state, "p1").legendExhausted).toBe(true);
    expect(["u1", "u2", "u3"].every((id) => played.state.permanents[id]?.exhausted)).toBe(true);
    // The three are exhausted together: one event (Seraphine, Inspiring).
    expect(played.events.filter((e) => e.type === "exhausted")).toEqual([{ type: "exhausted", playerId: "p1", cardIds: ["u1", "u2", "u3"] }]);
  });

  it("added by Neeko beside another Champion Legend, \"exhaust me\" exhausts Seraphine herself (R107.4.d.1)", () => {
    const base = board();
    const state: GameState = {
      ...base,
      cards: { ...base.cards, champ: { ...unit("champ"), type: "legend" }, neeko: unit("neeko") },
      permanents: { ...base.permanents, neeko: { cardId: "neeko", controller: "p1", owner: "p1", exhausted: false, location: BASE, damage: 0 } },
      players: {
        ...base.players,
        p1: { ...seatOf(base, "p1"), legend: "champ", addedLegends: [{ cardId: "sera", whileOnBoard: "neeko", exhausted: false, empowered: false }] },
      },
    };
    expect(legalActions(state, "p1").some((a) => a.type === "playSpell" && a.cardId === "bolt" && a.payLegend === true)).toBe(true);
    const played = playSpell(state, "bolt", { payLegend: true, costChoices: [["u1", "u2", "u3"]] }).state;
    expect(seatOf(played, "p1").legendExhausted).not.toBe(true);
    expect(seatOf(played, "p1").addedLegends?.[0]?.exhausted).toBe(true);
    // Spent, she cannot pay it again with the Champion Legend.
    const again: GameState = {
      ...played,
      cards: { ...played.cards, bolt2: { ...played.cards.bolt!, id: "bolt2" } },
      permanents: Object.fromEntries(Object.entries(played.permanents).map(([id, p]) => [id, { ...p, exhausted: false }])),
      players: { ...played.players, p1: { ...seatOf(played, "p1"), hand: ["bolt2"], runePool: pool({ energy: 1 }) } },
    };
    expect(reason(again, { type: "playSpell", playerId: "p1", cardId: "bolt2", payLegend: true, costChoices: [["u1", "u2", "u3"]] })).toBeDefined();
  });

  it("needs three ready friendly units and a ready Legend", () => {
    expect(reason(board(2), { type: "playSpell", playerId: "p1", cardId: "bolt", payLegend: true, costChoices: [["u1", "u2"]] })).toBeDefined();
    const tired: GameState = { ...board(), players: { ...board().players, p1: { ...seatOf(board(), "p1"), legendExhausted: true } } };
    expect(reason(tired, { type: "playSpell", playerId: "p1", cardId: "bolt", payLegend: true, costChoices: [["u1", "u2", "u3"]] })).toBe("cannotAffordCost");
  });
});

describe("Encore", () => {
  const board = () =>
    makeState({
      p1: { hand: ["encore"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.encore, "encore"), unit("mine", { might: 2 }), unit("foe", { might: 3 }), ...FILLER],
      permanents: [{ cardId: "mine" }, { cardId: "foe", controller: "p2" }],
    });

  it("choose two: deal 2 to a unit, and play two Recruits", () => {
    const done = settle(playSpell(board(), "encore", { modes: [0, 1], targets: ["foe"] })).state;
    expect(done.permanents.foe?.damage).toBe(2);
    expect(Object.values(done.permanents).filter((p) => done.cards[p.cardId]?.name === "Recruit")).toHaveLength(2);
  });

  it("choose two: +1 [M] to up to two units, and look at the top 2, draw 1, recycle the other", () => {
    const done = settle(playSpell(board(), "encore", { modes: [2, 3], targets: ["mine", "foe"] }), (options, s) =>
      s.pending?.prompt.kind === "chooseFromRevealed" ? naming("d2")(options) : undefined,
    );
    expect(mightOf(done.state, "mine")).toBe(3);
    expect(mightOf(done.state, "foe")).toBe(4);
    expect(seatOf(done.state, "p1").hand).toEqual(["d2"]);
    expect(seatOf(done.state, "p1").mainDeck.at(-1)).toBe("d1");
    expect(done.events.some((e) => e.type === "cardDrawn" && e.cardId === "d2")).toBe(true);
  });

  it("exactly two different arms, in printed order, and every pair is offered", () => {
    expect(reason(board(), { type: "playSpell", playerId: "p1", cardId: "encore", modes: [1] })).toBe("wrongModeCount");
    expect(reason(board(), { type: "playSpell", playerId: "p1", cardId: "encore", modes: [1, 1] })).toBe("invalidMode");
    expect(reason(board(), { type: "playSpell", playerId: "p1", cardId: "encore", modes: [3, 1] })).toBe("invalidMode");
    const pairs = new Set(
      legalActions(board(), "p1").flatMap((a) => (a.type === "playSpell" && a.cardId === "encore" ? [(a.modes ?? []).join()] : [])),
    );
    expect([...pairs].sort()).toEqual(["0,1", "0,2", "0,3", "1,2", "1,3", "2,3"]);
  });
});

// ---------------------------------------------------------------------------
// Evelynn.
// ---------------------------------------------------------------------------

describe("Agony's Embrace", () => {
  /** p1 controls bf-north with a [Hidden] spell facedown there, hidden last turn. */
  const board = (turnPlayer: PlayerId) => {
    const base = makeState({
      p1: { legend: "eve", hand: ["keep"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [
        as(rad.agonysEmbrace, "eve"),
        spellDoing("trick", draw(0), [], { keywords: ["hidden"] }),
        spellDoing("trick2", draw(0), [], { keywords: ["hidden"] }),
        unit("keep"),
        unit("guard1"),
        unit("guard2"),
        spellDoing("their-spell", draw(0)),
        ...FILLER,
      ],
      // R190.4.c — units hold the battlefields, so the cleanup keeps them p1's.
      permanents: [{ cardId: "guard1", location: NORTH }, { cardId: "guard2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    return {
      ...base,
      turn: { player: turnPlayer, phase: "main" as const, number: 3 },
      facedown: {
        "bf-north": { cardId: "trick", controller: "p1" as const, hiddenOnTurn: 1 },
        "bf-south": { cardId: "trick2", controller: "p1" as const, hiddenOnTurn: 1 },
      },
    };
  };

  it("once each turn, when you play a card from face down, draw 1; on your turn, nothing more", () => {
    const first = settle(playSpell(board("p1"), "trick"));
    expect(seatOf(first.state, "p1").hand).toEqual(["keep", "d1"]);
    const second = settle(playSpell(first.state, "trick2"));
    expect(seatOf(second.state, "p1").hand).toEqual(["keep", "d1"]);
  });

  it("on an opponent's turn, draw 1 and then discard 1", () => {
    // p2 plays a spell; p1 answers it from face down ([Hidden] grants [Reaction]).
    const state: GameState = { ...board("p2"), players: { ...board("p2").players, p2: { ...seatOf(board("p2"), "p2"), hand: ["their-spell"] } } };
    const opened = playSpell(state, "their-spell", {}, "p2");
    const answered = take(opened.state, { type: "passPriority", playerId: "p2" }).state;
    const done = settle(playSpell(answered, "trick"), (options, s) => (s.pending?.prompt.kind === "chooseFromRevealed" ? naming("keep")(options) : undefined));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done.state, "p1").trash).toContain("keep");
  });
});

describe("Last Caress", () => {
  const board = () => {
    const base = makeState({
      p1: { hand: ["caress", "u1", "u2"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.lastCaress, "caress"), unit("u1", { might: 2 }), unit("u2", { might: 2 }), unit("sneak", { might: 2, keywords: ["hidden"] }), unit("foe", { might: 1 }), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    return { ...base, turn: { ...base.turn, number: 3 } };
  };

  it("the next unit you play may go to any battlefield, and is buffed when played; the one after may not", () => {
    expect(reason(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "u1", destination: SOUTH })).toBe("invalidDestination");
    const cast = settle(playSpell(board(), "caress")).state;
    const played = settle(playUnit(cast, "u1", SOUTH));
    expect(played.state.permanents.u1?.buffed).toBe(true);
    expect(played.events.some((e) => e.type === "combatOpened")).toBe(true);
    const again = { ...played.state, battlefields: { ...played.state.battlefields, "bf-south": { ...played.state.battlefields["bf-south"]!, controller: "p2" as const } } };
    expect(reason(again, { type: "playUnitFromHand", playerId: "p1", cardId: "u2", destination: SOUTH })).toBe("invalidDestination");
  });

  it("\"even from face down\": a hidden unit may be played to a battlefield other than its own", () => {
    const cast = settle(playSpell(board(), "caress")).state;
    const state: GameState = { ...cast, facedown: { "bf-north": { cardId: "sneak", controller: "p1", hiddenOnTurn: 1 } } };
    const played = settle(playUnit(state, "sneak", SOUTH));
    expect(played.state.permanents.sneak?.buffed).toBe(true);
    expect(played.state.permanents.sneak?.location ?? BASE2).not.toEqual(NORTH);
  });
});

// ---------------------------------------------------------------------------
// Jarvan IV.
// ---------------------------------------------------------------------------

describe("Exemplar of Demacia and Demacian Standard", () => {
  const board = () =>
    makeState({
      p1: { legend: "jarvan", hand: ["standard"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.exemplarOfDemacia, "jarvan"), as(rad.demacianStandard, "standard"), unit("knight", { might: 3 }), unit("squire", { might: 1 }), unit("foe", { might: 3 }), ...FILLER],
      permanents: [{ cardId: "knight" }, { cardId: "squire" }, { cardId: "foe", controller: "p2", location: SOUTH }],
      battlefields: ["bf-north", ["bf-south", "p2"]],
    });

  it("when you play a gear with [Deploy], you may exhaust me and pay [A] to move a friendly unit to that battlefield", () => {
    const done = settle(playUnit(board(), "standard", NORTH), (options, s) =>
      s.pending?.prompt.kind === "chooseTargets" ? naming("knight")(options) : undefined,
    ).state;
    expect(done.permanents.standard?.location).toEqual(NORTH);
    expect(done.permanents.knight?.location).toEqual(NORTH);
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
  });

  it("when friendly units attack here, one of them gets +2 [M] this turn", () => {
    const placed = settle(playUnit(board(), "standard", SOUTH), (options, s) => {
      if (s.pending?.prompt.kind === "confirmOptional") return options.find((a) => a.type === "decide" && a.perform === false);
      return undefined;
    }).state;
    const fought = settle(take(placed, { type: "standardMove", playerId: "p1", cardId: "knight", destination: SOUTH, alsoMove: ["squire"] }), (options, s) =>
      s.pending?.prompt.kind === "chooseTargets" ? naming("squire")(options) : undefined,
    );
    expect(fought.events.some((e) => e.type === "abilityTriggered" && e.cardId === "standard")).toBe(true);
    // knight 3 + squire 1 + 2 = 6 against foe's 3: foe dies, squire survives.
    expect(fought.state.permanents.foe).toBeUndefined();
    expect(mightOf(fought.state, "squire")).toBe(3);
  });

  it("when you hold here, you may return it to its owner's hand", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(rad.demacianStandard, "standard"), unit("knight"), ...FILLER],
      permanents: [{ cardId: "standard", location: NORTH }, { cardId: "knight", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = endTurn(turnOf(state, "p2"), "p2").state;
    expect(done.permanents.standard).toBeUndefined();
    expect(seatOf(done, "p1").hand).toContain("standard");
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["multi-rad"] ?? [])].sort());
  });
});

// Referenced so the type-only helpers above are not flagged as unused.
export type { Ability, CardId };
