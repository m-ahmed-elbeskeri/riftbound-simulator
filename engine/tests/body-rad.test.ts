import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, channel, createToken, grantKeywordFor, kill } from "../src/builders.js";
import { channelRunes } from "../src/channel.js";
import { totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, dealsCombatDamage, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { cannotPlay } from "../src/restrictions.js";
import { showOffChoices } from "../src/show-off.js";
import type { CardId, CardInstance, Domain, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as body from "../src/decks/body-rad.js";
import { jhinMurderousArtist } from "../src/decks/akali.js";
import { thresholdOfTheGray } from "../src/decks/vex.js";
import { akaliBrash } from "../src/decks/fury-rad.js";
import { undertitan } from "../src/decks/order-sfd.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

/**
 * body-rad: the Body cards of Radiance. Every triggered or activated ability
 * is fired here and recorded for the ledger (`tests/ledger/body-rad.ts`);
 * the engine mechanics this group added (runs/card-todo/ENGINE-LOG.md,
 * "body-rad:") each have a focused test beside the card that needed it.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { body: 9 }, universalPower: 9 });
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

const naming = (id: CardId) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
/** "Yes" to a "you may", then this target. */
const yesThen = (id: CardId) => (options: Action[]) => yes(options) ?? naming(id)(options);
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
const deployGear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => gear(id, { keywords: ["deploy"], ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect), ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
});
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playUnitFromHand", playerId, cardId, ...extra });
const playSpell = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const move = (state: GameState, cardId: string, destination: Location, playerId: PlayerId = "p1") =>
  take(state, { type: "standardMove", playerId, cardId, destination });
const turnOf = (state: GameState, player: PlayerId, number = 3): GameState => ({ ...state, turn: { player, phase: "main", number } });
const universalPower = (state: GameState, player: PlayerId = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, bucket) => sum + bucket.universalPower, 0);
const dealtTo = (events: GameEvent[], cardId: CardId) =>
  events.filter((e) => e.type === "damageDealt" && e.cardId === cardId).map((e) => (e.type === "damageDealt" ? e.amount : 0));
const triggered = (events: GameEvent[], cardId: CardId) => events.filter((e) => e.type === "abilityTriggered" && e.cardId === cardId).length;
const energyIn = (state: GameState, player: PlayerId = "p1") => seatOf(state, player).runePool.buckets.reduce((sum, bucket) => sum + bucket.energy, 0);
const powerIn = (state: GameState, domain: Domain, player: PlayerId = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, bucket) => sum + (bucket.power[domain] ?? 0), 0);

/** Like `settle`, but stops at the first step whose events `stop` accepts, and returns that step. */
function until(from: Step, stop: (events: GameEvent[]) => boolean): Step {
  if (stop(from.events)) return from;
  let state = from.state;
  for (let guard = 0; guard < 80; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) next = legalActions(state, state.pending.player).find((a) => a.type === "decide");
    else if (state.chain.length > 0 && state.priority !== null) next = { type: "passPriority", playerId: state.priority };
    else if (state.showdown !== null) next = { type: "passFocus", playerId: state.showdown.focus };
    if (next === undefined) break;
    const step = take(state, next);
    if (stop(step.events)) return step;
    state = step.state;
  }
  throw new Error("the awaited event never happened");
}

// ---------------------------------------------------------------------------
// Units with keywords only, and passives.
// ---------------------------------------------------------------------------

describe("keyword units", () => {
  it("Staunch Survivor has +2 [M] while attacking and +2 [M] while defending (R807, R814)", () => {
    const state = makeState({
      cards: [as(body.staunchSurvivor, "ss"), as(body.staunchSurvivor, "ss2"), as(body.staunchSurvivor, "ss3")],
      permanents: [{ cardId: "ss" }, { cardId: "ss2", designation: "attacker" }, { cardId: "ss3", designation: "defender" }],
    });
    expect([mightOf(state, "ss"), mightOf(state, "ss2"), mightOf(state, "ss3")]).toEqual([2, 4, 4]);
  });

  it("Wrath of the Freljord enters ready and has [Shield 3]", () => {
    const state = makeState({ p1: { hand: ["wrath"], runePool: RICH }, cards: [as(body.wrathOfTheFreljord, "wrath")] });
    const done = settle(playUnit(state, "wrath"));
    expect(done.state.permanents.wrath?.exhausted).toBe(false);
    const defending: GameState = { ...done.state, permanents: { ...done.state.permanents, wrath: { ...done.state.permanents.wrath!, designation: "defender" } } };
    expect(mightOf(defending, "wrath")).toBe(10);
  });

  it("Stalwart Goatherd has [Shield 2]; K'Sante, Courageous has [Accelerate] and [Shield 2]", () => {
    const state = makeState({ cards: [as(body.stalwartGoatherd, "goat"), as(body.kSanteCourageous, "ks")], permanents: [{ cardId: "goat" }, { cardId: "ks" }] });
    expect(characteristicsOf(state, "goat").shield).toBe(2);
    expect(keywordsOf(state, "ks")).toEqual(expect.arrayContaining(["accelerate", "shield"]));
    expect(characteristicsOf(state, "ks").shield).toBe(2);
  });

  it("K'Sante's [Accelerate]: pay [1][Body] more to have him enter ready (R805)", () => {
    const state = makeState({ p1: { hand: ["ks"], runePool: pool({ energy: 6, power: { body: 1 } }) }, cards: [as(body.kSanteCourageous, "ks")] });
    expect(totalCostOf(state, "p1", "ks", { payOptional: true })).toEqual({ energy: 6, power: { body: 1 }, anyPower: 0 });
    expect(settle(playUnit(state, "ks", { payOptional: true })).state.permanents.ks?.exhausted).toBe(false);
    expect(settle(playUnit(state, "ks")).state.permanents.ks?.exhausted).toBe(true);
  });
});

describe("Overloaded Traveler", () => {
  const board = (traveler: Location, banner: Location | null, bannerOwner: PlayerId = "p1", bannerCard = deployGear("banner")): GameState =>
    makeState({
      cards: [as(body.overloadedTraveler, "ot"), bannerCard],
      permanents: [{ cardId: "ot", location: traveler }, ...(banner === null ? [] : [{ cardId: "banner", controller: bannerOwner, location: banner }])],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

  it("has +1 [M] while a friendly gear with [Deploy] is at its battlefield", () => {
    expect(mightOf(board(NORTH, NORTH), "ot")).toBe(3);
    expect(mightOf(board(NORTH, null), "ot")).toBe(2);
  });

  it("not for a gear at another battlefield, an enemy's gear, or a gear without [Deploy]; never in a base", () => {
    expect(mightOf(board(NORTH, SOUTH), "ot")).toBe(2);
    expect(mightOf(board(NORTH, NORTH, "p2"), "ot")).toBe(2);
    expect(mightOf(board(BASE, BASE, "p1", gear("banner")), "ot")).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Commons.
// ---------------------------------------------------------------------------

describe("Hold 'Em (Condition playedToBattlefieldThisTurn)", () => {
  const board = (hand: string[], extra: CardInstance[] = []): GameState =>
    makeState({
      p1: { hand: ["holdem", ...hand], runePool: RICH, mainDeck: DECK },
      p2: { hand: ["theirs"], runePool: RICH, mainDeck: DECK2 },
      cards: [
        as(body.holdEm, "holdem"),
        unit("grunt", { might: 2 }),
        unit("theirs", { might: 1 }),
        unit("post", { might: 1 }),
        unit("warden", { might: 1 }),
        deployGear("banner"),
        ...extra,
        ...FILLER,
      ],
      // Each side keeps a unit on its battlefield, so control stays put.
      permanents: [
        { cardId: "post", location: NORTH },
        { cardId: "warden", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
  const energy = (state: GameState) => totalCostOf(state, "p1", "holdem").energy;

  it("costs [3] until you have played a unit to a battlefield this turn, then [1]", () => {
    const state = board(["grunt"]);
    expect(energy(state)).toBe(3);
    const played = settle(playUnit(state, "grunt", { destination: NORTH }));
    expect(energy(played.state)).toBe(1);
    // tasks.ts `noteMoves`: the one play feeds this tally and neutral-rad's
    // Hunters' Circle tally alike (its branch used to `continue` first).
    expect(played.state.triggeredThisTurn["playedToBattlefield:p1"]).toBe(1);
    expect(played.state.triggeredThisTurn["playedAt:bf-north:p1"]).toBe(1);
  });

  it("a unit played to base does not count; a gear with [Deploy] played to a battlefield does", () => {
    expect(energy(settle(playUnit(board(["grunt"]), "grunt", { destination: BASE })).state)).toBe(3);
    expect(energy(settle(playUnit(board(["banner"]), "banner", { destination: SOUTH })).state)).toBe(1);
  });

  it("a token played to a battlefield counts (R185.2.a); an opponent's play does not", () => {
    const muster = spellDoing("muster", createToken("recruit"));
    const tokened = settle(playSpell(board(["muster"], [muster]), "muster"), naming("bf-north"));
    expect(Object.values(tokened.state.permanents).some((p) => p.location.kind === "battlefield" && p.cardId.startsWith("token-"))).toBe(true);
    expect(energy(tokened.state)).toBe(1);
    const theirs = settle(playUnit(turnOf(board([]), "p2"), "theirs", { destination: SOUTH }, "p2"));
    expect(energy(turnOf(theirs.state, "p1"))).toBe(3);
  });

  it("the play is remembered after the unit has left the board (R205)", () => {
    const played = settle(playUnit(board(["grunt"]), "grunt", { destination: NORTH }));
    const gone = execute(played.state, kill(0), { controller: "p2", sourceId: "x", targets: ["grunt"] }).state;
    expect(gone.permanents.grunt).toBeUndefined();
    expect(energy(gone)).toBe(1);
  });

  it("paying [1], it gives a unit +3 [M] this turn; the tally ends with the turn", () => {
    const played = settle(playUnit(board(["grunt"]), "grunt", { destination: NORTH }));
    const done = settle(playSpell(played.state, "holdem", { targets: ["grunt"] }));
    expect(mightOf(done.state, "grunt")).toBe(5);
    expect(seatOf(done.state, "p1").runePool.buckets[0]?.energy).toBe(30 - 1);
    const next = settle(take(done.state, { type: "endTurn", playerId: "p1" }));
    expect(next.state.triggeredThisTurn["playedToBattlefield:p1"]).toBeUndefined();
  });
});

describe("Nazuman Ntofo", () => {
  it("[Equip] [1]: the unit it is attached to has [Shield 2], and no Might bonus", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 1 }) },
      cards: [as(body.nazumanNtofo, "ntofo"), unit("grunt", { might: 3 })],
      permanents: [{ cardId: "ntofo" }, { cardId: "grunt" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ntofo", abilityIndex: 0, targets: ["grunt"] }));
    expect(done.state.permanents.ntofo?.attachedTo).toBe("grunt");
    expect(characteristicsOf(done.state, "grunt").shield).toBe(2);
    expect(mightOf(done.state, "grunt")).toBe(3);
    const defending: GameState = { ...done.state, permanents: { ...done.state.permanents, grunt: { ...done.state.permanents.grunt!, designation: "defender" } } };
    expect(mightOf(defending, "grunt")).toBe(5);
  });
});

describe("Pillaged Armory", () => {
  const board = (): GameState =>
    makeState({
      p1: { hand: ["armory"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(body.pillagedArmory, "armory"), unit("ally", { might: 2 }), unit("runner", { might: 2 }), ...FILLER],
      permanents: [{ cardId: "ally" }, { cardId: "runner" }],
      battlefields: ["bf-north", "bf-south"],
    });

  it("[Deploy]: played only to a battlefield, any of them", () => {
    expect(reason(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "armory", destination: BASE })).toBe("invalidDestination");
  });

  it("when you play this, [Buff] a friendly unit", () => {
    const done = settle(playUnit(board(), "armory", { destination: NORTH }), naming("ally"));
    expect(done.state.permanents.armory?.location).toEqual(NORTH);
    expect(done.state.permanents.ally?.buffed).toBe(true);
    expect(mightOf(done.state, "ally")).toBe(3);
  });

  it("when you conquer here, [Buff] a friendly unit", () => {
    const placed = settle(playUnit(board(), "armory", { destination: NORTH }), naming("ally"));
    const conquered = settle(move(placed.state, "runner", NORTH), naming("runner"));
    expect(conquered.events.some((e) => e.type === "battlefieldScored" && e.method === "conquer" && e.battlefieldId === "bf-north")).toBe(true);
    expect(triggered(conquered.events, "armory")).toBe(1);
    expect(conquered.state.permanents.runner?.buffed).toBe(true);
  });

  it("not when you conquer a battlefield where it is not", () => {
    const placed = settle(playUnit(board(), "armory", { destination: NORTH }), naming("ally"));
    const elsewhere = settle(move(placed.state, "runner", SOUTH));
    expect(triggered(elsewhere.events, "armory")).toBe(0);
  });
});

describe("Raving Witness (revealTopDrawIf mighty)", () => {
  const board = (top: CardInstance): GameState =>
    makeState({
      p1: { mainDeck: [top.id, "d1", "d2"] },
      cards: [as(body.ravingWitness, "witness"), top, unit("d1"), unit("d2")],
      permanents: [{ cardId: "witness" }],
      battlefields: [["bf-north", "p1"]],
    });

  it("when it moves, a [Mighty] unit on top of the Main Deck is drawn (printed Might 5+, R708)", () => {
    const done = settle(move(board(unit("brute", { might: 5 })), "witness", NORTH));
    expect(done.events).toContainEqual({ type: "cardRevealed", playerId: "p1", cardId: "brute" });
    expect(seatOf(done.state, "p1").hand).toEqual(["brute"]);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d1", "d2"]);
  });

  it("revealing Undertitan draws it (printed 5 [M]) and keeps its 'As I'm revealed, [Add] [2]'", () => {
    // Not `as(...)`: Undertitan is an order-sfd card and stays out of this ledger.
    const done = settle(move(board({ ...undertitan, id: "titan" }), "witness", NORTH));
    expect(seatOf(done.state, "p1").hand).toEqual(["titan"]);
    // The seat was read before the reveal and written back over the [2].
    expect(energyIn(done.state)).toBe(2);
  });

  it("anything else is recycled to the bottom: a 4 [M] unit, a spell", () => {
    for (const top of [unit("small", { might: 4 }), unit("zap", { type: "spell" })]) {
      const done = settle(move(board(top), "witness", NORTH));
      expect(seatOf(done.state, "p1").hand).toEqual([]);
      expect(seatOf(done.state, "p1").mainDeck).toEqual(["d1", "d2", top.id]);
      expect(done.events).toContainEqual({ type: "cardRecycled", playerId: "p1", cardId: top.id });
    }
  });
});

describe("Skystrike Squadron", () => {
  const board = (energy: number): GameState =>
    makeState({
      p1: { hand: ["squad"], runePool: pool({ energy }) },
      cards: [as(body.skystrikeSquadron, "squad"), deployGear("relic", { cost: { energy: 3, power: {}, anyPower: 0 } })],
      permanents: [{ cardId: "relic", location: NORTH }],
      battlefields: ["bf-north"],
    });

  it("you may return a friendly gear to its owner's hand as an additional cost; if you do, it costs [2] less", () => {
    expect(reason(board(3), { type: "playUnitFromHand", playerId: "p1", cardId: "squad" })).toBe("cannotAffordCost");
    const done = playUnit(board(3), "squad", { payOptional: true, costChoices: [["relic"]] });
    expect(done.state.permanents.squad?.location).toEqual(BASE);
    expect(done.state.permanents.relic).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toEqual(["relic"]);
    expect(playUnit(board(5), "squad").state.permanents.relic?.location).toEqual(NORTH);
  });

  it("has [Deflect]", () => {
    const state = makeState({ cards: [as(body.skystrikeSquadron, "squad")], permanents: [{ cardId: "squad" }] });
    expect(characteristicsOf(state, "squad").deflect).toBe(1);
  });
});

describe("Sneaky Zeebles", () => {
  it("when it conquers, [Add] [A]", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(body.sneakyZeebles, "zeebles"), ...FILLER],
      permanents: [{ cardId: "zeebles" }],
      battlefields: ["bf-north"],
    });
    const done = settle(move(state, "zeebles", NORTH));
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(triggered(done.events, "zeebles")).toBe(1);
    expect(done.events.some((e) => e.type === "powerAdded" && e.playerId === "p1")).toBe(true);
    expect(universalPower(done.state)).toBe(1);
  });

  it("R430.2 (2026-10-09): the [Add] resolves as it triggers; it never waits on the chain, so nobody can react to it", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2, hand: ["zap"], runePool: RICH },
      cards: [as(body.sneakyZeebles, "zeebles"), unit("zap", { type: "spell", keywords: ["reaction"] }), ...FILLER],
      permanents: [{ cardId: "zeebles" }],
      battlefields: ["bf-north"],
    });
    const conquered = until(move(state, "zeebles", NORTH), (events) => events.some((e) => e.type === "battlefieldScored" && e.method === "conquer"));
    // The very action that conquered has already added the Power.
    expect(conquered.state.chain).toEqual([]);
    expect(conquered.state.priority).toBeNull();
    expect(universalPower(conquered.state)).toBe(1);
    const at = conquered.events.findIndex((e) => e.type === "abilityTriggered" && e.cardId === "zeebles");
    expect(conquered.events.slice(at, at + 3).map((e) => e.type)).toEqual(["abilityTriggered", "powerAdded", "triggerResolved"]);
    // No window: the opponent's [Reaction] has nothing to answer.
    expect(legalActions(conquered.state, "p2").some((a) => a.type === "playSpell")).toBe(false);
  });

  it("R430.2 for cards already in the engine: Jhin, Murderous Artist's 'When I move, [Add] [1][A]'", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2, hand: ["zap"], runePool: RICH },
      // Not `as(...)`: Jhin is not a body-rad card and stays out of this ledger.
      cards: [{ ...jhinMurderousArtist, id: "jhin" }, unit("zap", { type: "spell", keywords: ["reaction"] }), ...FILLER],
      permanents: [{ cardId: "jhin" }],
      battlefields: [["bf-north", "p1"]],
    });
    const moved = move(state, "jhin", NORTH);
    expect(moved.state.chain).toEqual([]);
    expect(triggered(moved.events, "jhin")).toBe(1);
    // [1][A]: an Energy and a Power of any domain (it used to add no Power).
    expect(energyIn(moved.state)).toBe(1);
    expect(universalPower(moved.state)).toBe(1);
    expect(legalActions(moved.state, "p2").some((a) => a.type === "playSpell")).toBe(false);
  });

  it("R430.2 for fury-rad's Akali, Brash: 'The first time I move each turn, [Add] [1][A]'", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2, hand: ["zap"], runePool: RICH },
      // Not `as(...)`: a fury-rad card, out of this ledger.
      cards: [{ ...akaliBrash, id: "akali" }, unit("zap", { type: "spell", keywords: ["reaction"] }), ...FILLER],
      permanents: [{ cardId: "akali" }],
      battlefields: [["bf-north", "p1"]],
    });
    const moved = move(state, "akali", NORTH);
    expect(moved.state.chain).toEqual([]);
    expect(triggered(moved.events, "akali")).toBe(1);
    expect([energyIn(moved.state), universalPower(moved.state)]).toEqual([1, 1]);
    expect(legalActions(moved.state, "p2").some((a) => a.type === "playSpell")).toBe(false);
  });

  it("R430.2 for a battlefield: Threshold of the Gray's 'the attacker and defender each [Add] [1]' lands as combat starts", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [{ ...thresholdOfTheGray, id: "bf-north" }, unit("raider", { might: 3 }), unit("guard", { might: 1 }), ...FILLER],
      permanents: [{ cardId: "raider" }, { cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const started = until(move(state, "raider", NORTH), (events) => events.some((e) => e.type === "combatOpened"));
    expect(triggered(started.events, "bf-north")).toBe(1);
    expect(started.state.chain.some((item) => item.kind === "trigger" && item.sourceId === "bf-north")).toBe(false);
    expect([energyIn(started.state, "p1"), energyIn(started.state, "p2")]).toEqual([1, 1]);
    // The combat goes on as usual.
    const done = settle(started);
    expect(done.state.permanents.guard).toBeUndefined();
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p1");
  });
});

// ---------------------------------------------------------------------------
// Uncommons.
// ---------------------------------------------------------------------------

describe("Armored Tusker (dealDamage shieldOfSource)", () => {
  const board = (extraShield = 0): GameState => {
    const state = makeState({
      p1: { mainDeck: DECK },
      cards: [as(body.armoredTusker, "tusker"), unit("foe", { might: 9 }), unit("homebody", { might: 9 }), ...FILLER],
      permanents: [{ cardId: "tusker" }, { cardId: "foe", controller: "p2", location: SOUTH }, { cardId: "homebody", controller: "p2" }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    if (extraShield === 0) return state;
    return execute(state, grantKeywordFor("shield", "thisTurn", extraShield), { controller: "p1", sourceId: "x", targets: ["tusker"] }).state;
  };

  it("when it moves, you may deal damage equal to its [Shield] to a unit at a battlefield", () => {
    const done = settle(move(board(), "tusker", NORTH), yesThen("foe"));
    expect(dealtTo(done.events, "foe")).toEqual([3]);
  });

  it("the Shield Value is summed with any granted (R814.2), and read whether or not it defends", () => {
    const done = settle(move(board(2), "tusker", NORTH), yesThen("foe"));
    expect(dealtTo(done.events, "foe")).toEqual([5]);
  });

  it("a unit in a base is not at a battlefield; and 'you may' can be declined", () => {
    const asked: CardId[][] = [];
    settle(move(board(), "tusker", NORTH), (options, state) => {
      if (state.pending?.prompt.kind === "chooseTargets") asked.push([...state.pending.prompt.legal]);
      return yesThen("foe")(options);
    });
    expect(asked[0]).toContain("foe");
    expect(asked[0]).not.toContain("homebody");
    const declined = settle(move(board(), "tusker", NORTH), no);
    expect(dealtTo(declined.events, "foe")).toEqual([]);
  });

  it("has [Tank]", () => {
    expect(keywordsOf(board(), "tusker")).toContain("tank");
  });
});

describe("Avalanche (eachUnitHere inBases)", () => {
  it("deals 3 to every unit in every base, and to none at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["avalanche"], runePool: RICH },
      cards: [as(body.avalanche, "avalanche"), unit("mine", { might: 3 }), unit("theirs", { might: 5 }), unit("away", { might: 5 }), gear("trinket")],
      permanents: [
        { cardId: "mine" },
        { cardId: "theirs", controller: "p2" },
        { cardId: "away", controller: "p2", location: NORTH },
        { cardId: "trinket" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(playSpell(state, "avalanche"));
    expect(dealtTo(done.events, "mine")).toEqual([3]);
    expect(dealtTo(done.events, "theirs")).toEqual([3]);
    expect(dealtTo(done.events, "away")).toEqual([]);
    expect(dealtTo(done.events, "trinket")).toEqual([]);
    expect(done.state.permanents.mine).toBeUndefined();
    expect(done.state.permanents.theirs?.damage).toBe(3);
  });
});

describe("Bloodscent Swarm (CostModifier perConqueredThisTurn)", () => {
  const board = (): GameState =>
    makeState({
      p1: { hand: ["swarm"], mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(body.bloodscentSwarm, "swarm"), unit("a1", { might: 2 }), unit("a2", { might: 2 }), ...FILLER],
      permanents: [{ cardId: "a1" }, { cardId: "a2" }],
      battlefields: ["bf-north", "bf-south"],
    });

  it("costs [2] less for each battlefield you've conquered this turn", () => {
    const state = board();
    expect(totalCostOf(state, "p1", "swarm")).toEqual({ energy: 8, power: { body: 2 }, anyPower: 0 });
    const one = settle(move(state, "a1", NORTH)).state;
    expect(totalCostOf(one, "p1", "swarm").energy).toBe(6);
    const two = settle(move(one, "a2", SOUTH)).state;
    expect(totalCostOf(two, "p1", "swarm")).toEqual({ energy: 4, power: { body: 2 }, anyPower: 0 });
  });

  it("an opponent's conquest is not yours, and the count is gone next turn", () => {
    const state = board();
    const theirs: GameState = { ...state, triggeredThisTurn: { "conquered:p2:bf-north": 1 } };
    expect(totalCostOf(theirs, "p1", "swarm").energy).toBe(8);
    const one = settle(move(state, "a1", NORTH)).state;
    const later = settle(take(one, { type: "endTurn", playerId: "p1" })).state;
    expect(totalCostOf(later, "p1", "swarm").energy).toBe(8);
  });
});

describe("Elnuk Herd (Effect recyclePermanent)", () => {
  const board = (hidden: boolean): GameState => ({
    ...makeState({
      p1: { hand: hidden ? [] : ["herd"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(body.elnukHerd, "herd"), unit("ally", { might: 2 }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    }),
    turn: { player: "p1", phase: "main", number: 3 },
    facedown: hidden ? { "bf-north": { cardId: "herd", controller: "p1", hiddenOnTurn: 1 } } : {},
  });

  it("from hand: gives a friendly unit +3 [M] this turn, itself included (the errata), and stays", () => {
    const self = settle(playUnit(board(false), "herd", { destination: NORTH }), naming("herd"));
    expect(mightOf(self.state, "herd")).toBe(8);
    const other = settle(playUnit(board(false), "herd", { destination: NORTH }), naming("ally"));
    expect(mightOf(other.state, "ally")).toBe(5);
    expect(other.state.permanents.herd?.location).toEqual(NORTH);
  });

  it("from face down: the +3 [M], then it is recycled to the bottom of its owner's Main Deck (R416.1)", () => {
    const done = settle(playUnit(board(true), "herd", { destination: NORTH }), naming("ally"));
    expect(mightOf(done.state, "ally")).toBe(5);
    expect(done.state.permanents.herd).toBeUndefined();
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d1", "d2", "herd"]);
    expect(seatOf(done.state, "p1").trash).toEqual([]);
    expect(done.events).toContainEqual({ type: "cardRecycled", playerId: "p1", cardId: "herd" });
  });

  it("from face down, its play effect chooses a friendly unit at that battlefield only (R811.1.d.3 (2026-10-09))", () => {
    const base = board(true);
    const state: GameState = {
      ...base,
      cards: { ...base.cards, homer: unit("homer", { might: 2 }) },
      permanents: { ...base.permanents, homer: { cardId: "homer", controller: "p1", exhausted: false, location: BASE, damage: 0 } },
    };
    const asked: CardId[][] = [];
    settle(playUnit(state, "herd", { destination: NORTH }), (options, now) => {
      if (now.pending?.prompt.kind === "chooseTargets") asked.push([...now.pending.prompt.legal]);
      return naming("ally")(options);
    });
    expect(asked[0]?.sort()).toEqual(["ally", "herd"]);
  });

  it("recyclePermanent: to its owner's deck whoever controls it; a token ceases to exist (R186.1)", () => {
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      p2: { mainDeck: ["e1"] },
      cards: [unit("stolen"), unit("d1"), unit("e1"), { ...unit("token-recruit-0"), isToken: true }],
      permanents: [{ cardId: "stolen", controller: "p1" }, { cardId: "token-recruit-0" }],
    });
    const owned: GameState = { ...base, permanents: { ...base.permanents, stolen: { ...base.permanents.stolen!, owner: "p2" } } };
    const recycled = execute(owned, { op: "recyclePermanent", targetIndex: 0 }, { controller: "p1", sourceId: "x", targets: ["stolen"] });
    expect(seatOf(recycled.state, "p2").mainDeck).toEqual(["e1", "stolen"]);
    expect(seatOf(recycled.state, "p1").mainDeck).toEqual(["d1"]);
    const token = execute(owned, { op: "recyclePermanent", targetIndex: 0 }, { controller: "p1", sourceId: "x", targets: ["token-recruit-0"] });
    expect(token.state.permanents["token-recruit-0"]).toBeUndefined();
    expect(seatOf(token.state, "p1").mainDeck).toEqual(["d1"]);
  });
});

describe("Primordial Roar ([Show Off], radiance-rules-update.md)", () => {
  const board = (): GameState =>
    makeState({
      p1: { hand: ["roar", "handBig"], runePool: RICH },
      cards: [as(body.primordialRoar, "roar"), unit("handBig", { might: 6 }), unit("big", { might: 4 }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "big" }, { cardId: "foe", controller: "p2" }],
    });

  it("shows off a unit from hand or a friendly unit on the board", () => {
    expect(showOffChoices(board(), "p1", "roar")).toEqual(["handBig", "big"]);
  });

  it("deals damage equal to the shown unit's Might; without showing off, nothing", () => {
    expect(dealtTo(settle(playSpell(board(), "roar", { targets: ["foe"], showOff: "big" })).events, "foe")).toEqual([4]);
    expect(dealtTo(settle(playSpell(board(), "roar", { targets: ["foe"], showOff: "handBig" })).events, "foe")).toEqual([6]);
    expect(dealtTo(settle(playSpell(board(), "roar", { targets: ["foe"] })).events, "foe")).toEqual([]);
  });

  it("the ruling: -[M] given to the shown unit after it was shown changes nothing (R832.1.d.1)", () => {
    const played = playSpell(board(), "roar", { targets: ["foe"], showOff: "big" });
    const weakened: GameState = {
      ...played.state,
      modifiers: [...played.state.modifiers, { id: "frigid", targetId: "big", modification: { layer: "arithmetic", op: "addMight", amount: -2 }, duration: "thisTurn" }],
    };
    expect(mightOf(weakened, "big")).toBe(2);
    expect(dealtTo(settle({ state: weakened, events: [] }).events, "foe")).toEqual([4]);
  });

  it("the ruling: the shown unit returned to hand (Star-Crossed), or the revealed card discarded (Lunar Boon), still deals damage", () => {
    const played = playSpell(board(), "roar", { targets: ["foe"], showOff: "big" });
    const { big: _gone, ...permanents } = played.state.permanents;
    const returned: GameState = { ...played.state, permanents, players: { ...played.state.players, p1: { ...seatOf(played.state, "p1"), hand: ["handBig", "big"] } } };
    expect(dealtTo(settle({ state: returned, events: [] }).events, "foe")).toEqual([4]);

    const revealed = playSpell(board(), "roar", { targets: ["foe"], showOff: "handBig" });
    const discarded: GameState = { ...revealed.state, players: { ...revealed.state.players, p1: { ...seatOf(revealed.state, "p1"), hand: [], trash: ["handBig"] } } };
    expect(dealtTo(settle({ state: discarded, events: [] }).events, "foe")).toEqual([6]);
  });
});

describe("Stalwart Goatherd", () => {
  const board = (): GameState =>
    makeState({
      p1: { hand: ["goat"], runePool: RICH },
      cards: [
        as(body.stalwartGoatherd, "goat"),
        gear("cheap", { cost: { energy: 4, power: {}, anyPower: 0 } }),
        gear("dear", { cost: { energy: 5, power: {}, anyPower: 0 } }),
      ],
      permanents: [{ cardId: "cheap", controller: "p2" }, { cardId: "dear", controller: "p2" }],
    });

  it("when you play it, you may kill a gear with Energy cost [4] or less", () => {
    const asked: CardId[][] = [];
    const done = settle(playUnit(board(), "goat"), (options, state) => {
      if (state.pending?.prompt.kind === "chooseTargets") asked.push([...state.pending.prompt.legal]);
      return yesThen("cheap")(options);
    });
    expect(asked[0]).toEqual(["cheap"]);
    expect(done.state.permanents.cheap).toBeUndefined();
    expect(seatOf(done.state, "p2").trash).toContain("cheap");
    expect(done.state.permanents.dear).toBeDefined();
  });

  it("'you may': declined, nothing dies", () => {
    const done = settle(playUnit(board(), "goat"), no);
    expect(done.state.permanents.cheap).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Rares.
// ---------------------------------------------------------------------------

describe("Cataclysm (TargetFilter occupiedEnemy)", () => {
  const board = (): GameState =>
    makeState({
      p1: { hand: ["cata", "mine"], runePool: RICH, mainDeck: DECK },
      p2: { hand: ["zap", "recruit"], runePool: RICH, mainDeck: DECK2 },
      cards: [
        as(body.cataclysm, "cata"),
        unit("ally", { might: 3 }),
        unit("guard", { might: 1 }),
        unit("lurker", { might: 1 }),
        unit("recruit", { might: 1 }),
        unit("zap", { type: "spell", keywords: ["reaction"] }),
        unit("mine", { type: "spell" }),
        ...FILLER,
      ],
      permanents: [
        { cardId: "ally" },
        { cardId: "guard", controller: "p2", location: NORTH },
        { cardId: "lurker", controller: "p2", location: { kind: "battlefield", id: "bf-west" } },
      ],
      // bf-north: theirs and occupied. bf-south: theirs, empty. bf-west: nobody's, with a unit.
      battlefields: ["bf-west", ["bf-north", "p2"], ["bf-south", "p2"]],
    });

  it("chooses a friendly unit and an occupied battlefield an opponent controls", () => {
    const plays = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "cata");
    expect(plays.map((a) => (a.type === "playSpell" ? a.targets : undefined))).toEqual([["ally", "bf-north"]]);
  });

  it("opponents can't play spells this turn; the unit moves there and fights", () => {
    const done = settle(playSpell(board(), "cata", { targets: ["ally", "bf-north"] }));
    expect(done.events.some((e) => e.type === "unitMoved" && e.cardId === "ally" && e.to.kind === "battlefield" && e.to.id === "bf-north")).toBe(true);
    expect(done.events.some((e) => e.type === "combatOpened")).toBe(true);
    expect(done.state.permanents.guard).toBeUndefined();
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(cannotPlay(done.state, "p2", "zap")).toBe(true);
    // Spells only, and only opponents.
    expect(cannotPlay(done.state, "p2", "recruit")).toBe(false);
    expect(cannotPlay(done.state, "p1", "mine")).toBe(false);
    const next = settle(take(done.state, { type: "endTurn", playerId: "p1" })).state;
    expect(cannotPlay(next, "p2", "zap")).toBe(false);
  });
});

describe("Graves, Blasting Through", () => {
  it("when he attacks, deals damage equal to his Might to all enemy units here; he deals no combat damage", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(body.gravesBlastingThrough, "graves"), unit("small", { might: 3 }), unit("tough", { might: 6 }), unit("elsewhere", { might: 3 }), ...FILLER],
      permanents: [
        { cardId: "graves" },
        { cardId: "small", controller: "p2", location: NORTH },
        { cardId: "tough", controller: "p2", location: NORTH },
        { cardId: "elsewhere", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p2"], ["bf-south", "p2"]],
    });
    expect(dealsCombatDamage(state, "graves")).toBe(false);
    const done = settle(move(state, "graves", NORTH));
    expect(triggered(done.events, "graves")).toBe(1);
    expect(dealtTo(done.events, "small")).toEqual([4]);
    // 4 from the trigger and nothing from combat: the 6 [M] unit lives.
    expect(dealtTo(done.events, "tough").reduce((a, b) => a + b, 0)).toBe(4);
    expect(done.state.permanents.small).toBeUndefined();
    expect(done.state.permanents.tough).toBeDefined();
    expect(done.state.permanents.graves).toBeUndefined();
    expect(dealtTo(done.events, "elsewhere")).toEqual([]);
  });

  it("when he defends, too", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [as(body.gravesBlastingThrough, "graves"), unit("raider", { might: 3 }), ...FILLER],
        permanents: [{ cardId: "graves", location: NORTH }, { cardId: "raider", controller: "p2" }],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const done = settle(move(state, "raider", NORTH, "p2"));
    expect(triggered(done.events, "graves")).toBe(1);
    expect(dealtTo(done.events, "raider")).toEqual([4]);
    expect(done.state.permanents.raider).toBeUndefined();
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p1");
  });
});

describe("K'Sante, Courageous", () => {
  it("when he holds, channel 1 rune", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK, runeDeck: ["r1", "r2", "r3", "r4"] },
        p2: { mainDeck: DECK2 },
        cards: [as(body.kSanteCourageous, "ks"), runeCard("r1", "body"), runeCard("r2", "body"), runeCard("r3", "body"), runeCard("r4", "body"), ...FILLER],
        permanents: [{ cardId: "ks", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
      2,
    );
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }));
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.playerId === "p1" && e.method === "hold")).toBe(true);
    expect(triggered(done.events, "ks")).toBe(1);
    // The hold's rune, then the Channel Phase's two.
    expect(seatOf(done.state, "p1").runes).toEqual(["r1", "r2", "r3"]);
  });
});

describe("Portable Portal", () => {
  const board = (): GameState =>
    makeState({
      p1: { hand: ["portal"], runePool: RICH, mainDeck: DECK },
      cards: [as(body.portablePortal, "portal"), unit("tired", { might: 2 }), unit("home", { might: 2 }), unit("foe", { might: 2 }), ...FILLER],
      permanents: [
        { cardId: "tired", location: NORTH, exhausted: true },
        { cardId: "home" },
        { cardId: "foe", controller: "p2", location: NORTH, exhausted: true },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

  it("when you play it, you may pay [Body] to ready a unit here", () => {
    const asked: CardId[][] = [];
    const done = settle(playUnit(board(), "portal", { destination: NORTH }), (options, state) => {
      if (state.pending?.prompt.kind === "chooseTargets") asked.push([...state.pending.prompt.legal]);
      return yesThen("tired")(options);
    });
    expect(asked[0]?.sort()).toEqual(["foe", "tired"]);
    expect(done.state.permanents.tired?.exhausted).toBe(false);
    expect(seatOf(done.state, "p1").runePool.buckets[0]?.power.body).toBe(8);
  });

  it("declined, nothing is paid and nothing readied", () => {
    const done = settle(playUnit(board(), "portal", { destination: NORTH }), no);
    expect(done.state.permanents.tired?.exhausted).toBe(true);
    expect(seatOf(done.state, "p1").runePool.buckets[0]?.power.body).toBe(9);
  });

  it("friendly units here have [Ganking]: they may move battlefield to battlefield", () => {
    const done = settle(playUnit(board(), "portal", { destination: NORTH }), yesThen("tired"));
    expect(keywordsOf(done.state, "tired")).toContain("ganking");
    expect(keywordsOf(done.state, "home")).not.toContain("ganking");
    expect(keywordsOf(done.state, "foe")).not.toContain("ganking");
    const moved = settle(move(done.state, "tired", SOUTH));
    expect(moved.state.permanents.tired?.location).toEqual(SOUTH);
  });
});

describe("Titanic Shrine (unitPlayed mightiest)", () => {
  const board = (exhausted = false): GameState =>
    makeState({
      p1: { hand: ["giant", "peer"], runePool: RICH, mainDeck: DECK },
      p2: { hand: ["theirGiant"], runePool: RICH, mainDeck: DECK2 },
      cards: [
        as(body.titanicShrine, "shrine"),
        unit("giant", { might: 5 }),
        unit("peer", { might: 4 }),
        unit("theirGiant", { might: 7 }),
        unit("rival", { might: 4 }),
        unit("pet", { might: 1 }),
        ...FILLER,
      ],
      permanents: [{ cardId: "shrine", exhausted }, { cardId: "rival", controller: "p2" }, { cardId: "pet" }],
    });

  it("when you play a unit with Might greater than each other unit on the board, exhaust it to draw 1", () => {
    const done = settle(playUnit(board(), "giant"));
    expect(triggered(done.events, "shrine")).toBe(1);
    expect(done.state.permanents.shrine?.exhausted).toBe(true);
    expect(seatOf(done.state, "p1").hand).toEqual(["peer", "d1"]);
  });

  it("a tie is not greater; an opponent's unit is not yours", () => {
    expect(triggered(settle(playUnit(board(), "peer")).events, "shrine")).toBe(0);
    const theirs = settle(playUnit(turnOf(board(), "p2"), "theirGiant", {}, "p2"));
    expect(triggered(theirs.events, "shrine")).toBe(0);
  });

  it("already exhausted, it can't pay: no card (R383.3.b.1)", () => {
    const done = settle(playUnit(board(true), "giant"));
    expect(seatOf(done.state, "p1").hand).toEqual(["peer"]);
  });
});

// ---------------------------------------------------------------------------
// Epics.
// ---------------------------------------------------------------------------

describe("Evelynn, Consuming", () => {
  const board = (hidden: string | undefined, hand: string[]): GameState => ({
    ...makeState({
      p1: { hand, mainDeck: DECK, runePool: RICH },
      cards: [as(body.evelynnConsuming, "eve"), unit("lurker", { might: 2, keywords: ["hidden"] }), ...FILLER],
      permanents: [{ cardId: "eve", location: NORTH, exhausted: true }],
      battlefields: [["bf-north", "p1"]],
    }),
    turn: { player: "p1", phase: "main", number: 3 },
    facedown: hidden === undefined ? {} : { "bf-north": { cardId: hidden, controller: "p1", hiddenOnTurn: 1 } },
  });

  it("when you play a card from face down, ready her and give her +1 [M] this turn", () => {
    const done = settle(playUnit(board("lurker", []), "lurker", { destination: NORTH }));
    expect(triggered(done.events, "eve")).toBe(1);
    expect(done.state.permanents.eve?.exhausted).toBe(false);
    expect(mightOf(done.state, "eve")).toBe(6);
  });

  it("not for a card played from hand", () => {
    const done = settle(playUnit(board(undefined, ["lurker"]), "lurker", { destination: NORTH }));
    expect(triggered(done.events, "eve")).toBe(0);
  });

  it("has [Ambush]", () => {
    expect(keywordsOf(board(undefined, []), "eve")).toContain("ambush");
  });
});

describe("Jarvan IV, Martial Paragon", () => {
  const board = (withGear: boolean): GameState =>
    makeState({
      p1: { hand: ["banner", "trinket"], runePool: RICH, mainDeck: DECK, runeDeck: ["r1", "r2"] },
      p2: { mainDeck: DECK2 },
      cards: [
        as(body.jarvanIvMartialParagon, "jarvan"),
        deployGear("banner"),
        deployGear("flag"),
        gear("trinket"),
        unit("runner", { might: 2 }),
        runeCard("r1", "body"),
        runeCard("r2", "body"),
        ...FILLER,
      ],
      permanents: [{ cardId: "jarvan" }, { cardId: "runner" }, ...(withGear ? [{ cardId: "flag", location: NORTH }] : [])],
      battlefields: ["bf-north", "bf-south"],
    });

  it("your gear with [Deploy] have [Action]: one may be played in a showdown", () => {
    const state = board(false);
    expect(keywordsOf(state, "banner")).toContain("action");
    expect(keywordsOf(state, "trinket")).not.toContain("action");
    const showdown = take(state, { type: "standardMove", playerId: "p1", cardId: "runner", destination: SOUTH }).state;
    expect(showdown.showdown).not.toBeNull();
    expect(reason(showdown, { type: "playUnitFromHand", playerId: "p1", cardId: "banner", destination: NORTH })).toBeUndefined();
  });

  it("when he conquers, if there is a friendly gear with [Deploy] here, channel 1 rune exhausted", () => {
    const done = settle(move(board(true), "jarvan", NORTH));
    expect(triggered(done.events, "jarvan")).toBe(1);
    expect(seatOf(done.state, "p1").runes).toEqual(["r1"]);
    expect(done.state.runes.r1?.exhausted).toBe(true);
  });

  it("without one there, it does not trigger", () => {
    const done = settle(move(board(false), "jarvan", NORTH));
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.method === "conquer")).toBe(true);
    expect(triggered(done.events, "jarvan")).toBe(0);
    expect(seatOf(done.state, "p1").runes).toEqual([]);
  });
});

describe("Seraphic Wyvern (Modification channelExtraExhausted)", () => {
  const RUNES = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const board = (wyverns: { id: string; controller: PlayerId }[]): GameState =>
    makeState({
      p1: { mainDeck: DECK, runeDeck: RUNES },
      p2: { mainDeck: DECK2 },
      cards: [...wyverns.map((w) => as(body.seraphicWyvern, w.id)), ...RUNES.map((id) => runeCard(id, "body")), ...FILLER],
      permanents: wyverns.map((w) => ({ cardId: w.id, controller: w.controller })),
    });
  const runes = (state: GameState) => seatOf(state, "p1").runes.map((id) => (state.runes[id]?.exhausted ? `${id}*` : id));

  it("'channel 1 rune' channels that rune and 1 more, exhausted", () => {
    const done = execute(board([{ id: "wyv", controller: "p1" }]), channel(1), { controller: "p1", sourceId: "x", targets: [] });
    expect(runes(done.state)).toEqual(["r1", "r2*"]);
  });

  it("the Channel Phase's two become two and one exhausted", () => {
    const state = turnOf(board([{ id: "wyv", controller: "p1" }]), "p2", 2);
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }));
    expect(runes(done.state)).toEqual(["r1", "r2", "r3*"]);
  });

  it("two of them add two (R370.2); an opponent's adds none; channelling none is no channel", () => {
    const two = channelRunes(board([{ id: "w1", controller: "p1" }, { id: "w2", controller: "p1" }]), "p1", 1, true);
    expect(runes(two.state)).toEqual(["r1*", "r2*", "r3*"]);
    expect(two.channelled).toBe(3);
    expect(runes(channelRunes(board([{ id: "w1", controller: "p2" }]), "p1", 2).state)).toEqual(["r1", "r2"]);
    expect(runes(channelRunes(board([{ id: "w1", controller: "p1" }]), "p1", 0).state)).toEqual([]);
  });

  it("R430.3: as many as there are, the instruction's own first", () => {
    const short: GameState = (() => {
      const state = board([{ id: "wyv", controller: "p1" }]);
      return { ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), runeDeck: ["r1", "r2"] } } };
    })();
    const done = channelRunes(short, "p1", 2);
    expect(runes(done.state)).toEqual(["r1", "r2"]);
    expect(done.channelled).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["body-rad"] ?? [])].sort());
  });
});

