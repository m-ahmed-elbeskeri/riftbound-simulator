import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as order from "../src/decks/order-ogn.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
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
/** The answer naming exactly these, in any order. */
const exactly = (...ids: CardId[]) => (options: Action[]) =>
  options.find(
    (a) => a.type === "decide" && a.targets?.length === ids.length && ids.every((id) => a.targets!.includes(id)),
  );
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
const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const slay = () => spellDoing("slay", kill(0), [{ type: "unit" }]);

/** R426 — these permanents carry a buff. */
function withBuffs(state: GameState, ...ids: string[]): GameState {
  const permanents = { ...state.permanents };
  for (const id of ids) permanents[id] = { ...permanents[id]!, buffed: true };
  return { ...state, permanents };
}

/** Runes on the board for `player`, ready. */
function withRunes(state: GameState, player: "p1" | "p2", ids: string[]): GameState {
  const runes = { ...state.runes };
  for (const id of ids) runes[id] = { cardId: id, domain: "order", exhausted: false };
  const seat = seatOf(state, player);
  return { ...state, runes, players: { ...state.players, [player]: { ...seat, runes: [...seat.runes, ...ids] } } };
}

// ---------------------------------------------------------------------------
// Units with keywords only, or no text.
// ---------------------------------------------------------------------------

describe("keyword and vanilla units", () => {
  it("Daring Poro and Petty Officer have [Assault]; Vanguard Sergeant is a 4-Might unit", () => {
    const state = makeState({
      cards: [as(order.daringPoro, "dp"), as(order.pettyOfficer, "po"), as(order.vanguardSergeant, "vs")],
      permanents: [
        { cardId: "dp", designation: "attacker", location: NORTH },
        { cardId: "po" },
        { cardId: "vs" },
      ],
      battlefields: ["bf-north"],
    });
    expect(mightOf(state, "dp")).toBe(3);
    expect(keywordsOf(state, "po")).toContain("assault");
    expect(mightOf(state, "vs")).toBe(4);
  });

  it("Shen, Kinkou has [Reaction], [Shield 2] and [Tank]", () => {
    const state = makeState({
      cards: [as(order.shenKinkou, "shen")],
      permanents: [{ cardId: "shen", designation: "defender", location: NORTH }],
      battlefields: ["bf-north"],
    });
    expect(keywordsOf(state, "shen")).toEqual(expect.arrayContaining(["reaction", "shield", "tank"]));
    expect(mightOf(state, "shen")).toBe(5);
  });

  it("Shen, Kinkou can be played at [Reaction] speed, on the opponent's turn", () => {
    const base = makeState({ p1: { hand: ["shen"], runePool: RICH }, cards: [as(order.shenKinkou, "shen"), spellDoing("theirs", { op: "draw", count: 0 })], p2: { hand: ["theirs"] } });
    const theirTurn: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const cast = take(theirTurn, { type: "playSpell", playerId: "p2", cardId: "theirs" }).state;
    const passed = take(cast, { type: "passPriority", playerId: "p2" }).state;
    expect(applyAction(passed, { type: "playUnitFromHand", playerId: "p1", cardId: "shen", destination: BASE }).ok).toBe(true);
  });

  it("Vanguard Attendant enters ready", () => {
    const state = makeState({ p1: { hand: ["va"], runePool: RICH }, cards: [as(order.vanguardAttendant, "va")] });
    expect(settle(playUnit(state, "va")).state.permanents.va?.exhausted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Passives.
// ---------------------------------------------------------------------------

describe("Fiora, Victorious", () => {
  it("has [Deflect], [Ganking] and [Shield] only while [Mighty]", () => {
    const state = makeState({ cards: [as(order.fioraVictorious, "fiora")], permanents: [{ cardId: "fiora" }] });
    expect(keywordsOf(state, "fiora")).not.toContain("ganking");
    const mighty = withBuffs(state, "fiora");
    expect(mightOf(mighty, "fiora")).toBe(5);
    expect(keywordsOf(mighty, "fiora")).toEqual(expect.arrayContaining(["deflect", "ganking", "shield"]));
  });
});

describe("Garen, Commander", () => {
  it("other friendly units have +1 Might at his location", () => {
    const state = makeState({
      cards: [as(order.garenCommander, "garen"), unit("near", { might: 2 }), unit("far", { might: 2 }), unit("foe", { might: 2 })],
      permanents: [
        { cardId: "garen", location: NORTH },
        { cardId: "near", location: NORTH },
        { cardId: "far" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    expect(mightOf(state, "near")).toBe(3);
    expect(mightOf(state, "far")).toBe(2);
    expect(mightOf(state, "foe")).toBe(2);
    expect(mightOf(state, "garen")).toBe(5);
  });
});

describe("Sett, Kingpin", () => {
  it("has [Tank] and +1 Might for each buffed friendly unit at his battlefield", () => {
    const base = makeState({
      cards: [as(order.settKingpin, "sett"), unit("a"), unit("b"), unit("c"), unit("foe")],
      permanents: [
        { cardId: "sett", location: NORTH },
        { cardId: "a", location: NORTH },
        { cardId: "b", location: NORTH },
        { cardId: "c" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    expect(keywordsOf(base, "sett")).toContain("tank");
    expect(mightOf(base, "sett")).toBe(5);
    expect(mightOf(withBuffs(base, "a", "b", "c", "foe"), "sett")).toBe(7);
  });
});

describe("Karthus, Eternal", () => {
  it("your Deathknell effects trigger an additional time", () => {
    const board = (withKarthus: boolean) =>
      makeState({
        p1: { hand: ["slay"], runeDeck: ["r1", "r2", "r3"] },
        cards: [
          as(order.karthusEternal, "karthus"),
          as(order.soaringScout, "scout"),
          slay(),
          runeCard("r1", "order"),
          runeCard("r2", "order"),
          runeCard("r3", "order"),
        ],
        permanents: [{ cardId: "scout" }, ...(withKarthus ? [{ cardId: "karthus" }] : [])],
      });
    const without = settle(play(board(false), "slay", { targets: ["scout"] })).state;
    expect(seatOf(without, "p1").runes).toEqual(["r1"]);
    const doubled = settle(play(board(true), "slay", { targets: ["scout"] })).state;
    expect(seatOf(doubled, "p1").runes).toEqual(["r1", "r2"]);
  });

  it("an opponent's Deathknell is not doubled", () => {
    const state = makeState({
      p1: { hand: ["slay"] },
      p2: { runeDeck: ["r1", "r2"] },
      cards: [as(order.karthusEternal, "karthus"), as(order.soaringScout, "scout"), slay(), runeCard("r1", "order"), runeCard("r2", "order")],
      permanents: [{ cardId: "karthus" }, { cardId: "scout", controller: "p2" }],
    });
    expect(seatOf(settle(play(state, "slay", { targets: ["scout"] })).state, "p2").runes).toEqual(["r1"]);
  });
});

/**
 * R808.1.d.2: "The trigger will be added to the chain as a Pending Item
 * before the card with an ability that triggers on its own death is moved to
 * the trash." Units that die together are all still on the board as those
 * triggers are added, Karthus among them, so his "trigger an additional
 * time" applies to a Deathknell of a unit dying beside him (R370.4 says the
 * same of a replacement effect leaving with the events it applies to).
 */
describe("Karthus, Eternal dying together with other Deathknell units", () => {
  const cards = () => [
    as(order.karthusEternal, "karthus"),
    as(order.soaringScout, "scout"),
    unit("wall", { might: 9 }),
    runeCard("r1", "order"),
    runeCard("r2", "order"),
    runeCard("r3", "order"),
  ];

  it("in the same combat: the other unit's Deathknell triggers twice", () => {
    const state = makeState({
      p1: { runeDeck: ["r1", "r2", "r3"] },
      cards: cards(),
      permanents: [{ cardId: "karthus" }, { cardId: "scout" }, { cardId: "wall", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const fought = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "karthus", destination: NORTH, alsoMove: ["scout"] }));
    expect(fought.state.permanents.karthus).toBeUndefined();
    expect(fought.state.permanents.scout).toBeUndefined();
    expect(seatOf(fought.state, "p1").runes).toEqual(["r1", "r2"]);
  });

  it("killed by one instruction (kill all units): twice as well", () => {
    const state = makeState({
      p1: { hand: ["wipe"], runeDeck: ["r1", "r2", "r3"] },
      cards: [...cards(), spellDoing("wipe", { op: "killAllUnits" })],
      permanents: [{ cardId: "karthus" }, { cardId: "scout" }],
    });
    expect(seatOf(settle(play(state, "wipe")).state, "p1").runes).toEqual(["r1", "r2"]);
  });

  it("Karthus killed first, by an earlier action: the later Deathknell triggers once", () => {
    const state = makeState({
      p1: { hand: ["slay", "slay2"], runeDeck: ["r1", "r2", "r3"] },
      cards: [...cards(), slay(), { ...slay(), id: "slay2" }],
      permanents: [{ cardId: "karthus" }, { cardId: "scout" }],
    });
    const first = settle(play(state, "slay", { targets: ["karthus"] })).state;
    expect(seatOf(settle(play(first, "slay2", { targets: ["scout"] })).state, "p1").runes).toEqual(["r1"]);
  });
});

describe("Symbol of the Solari", () => {
  /** p1 attacks bf-north, held by p2, into a defender that survives (a tie). */
  const tie = (withSymbol: boolean) => {
    const state = makeState({
      cards: [as(order.symbolOfTheSolari, "symbol"), unit("mine", { might: 2 }), unit("theirs", { might: 5 })],
      permanents: [
        { cardId: "mine" },
        { cardId: "theirs", controller: "p2", location: NORTH, stunned: true },
        ...(withSymbol ? [{ cardId: "symbol" }] : []),
      ],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "mine", destination: NORTH })).state;
  };

  it("without it, only the attacker is recalled", () => {
    const done = tie(false);
    expect(done.permanents.mine?.location).toEqual(BASE);
    expect(done.permanents.theirs?.location).toEqual(NORTH);
    expect(done.battlefields["bf-north"]?.controller).toBe("p2");
  });

  it("with it, a tie recalls ALL units, leaving the battlefield uncontrolled", () => {
    const done = tie(true);
    expect(done.permanents.mine?.location).toEqual(BASE);
    expect(done.permanents.theirs?.location).toEqual({ kind: "base", player: "p2" });
    expect(done.battlefields["bf-north"]?.controller).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Additional costs.
// ---------------------------------------------------------------------------

describe("Cruel Patron", () => {
  const board = () =>
    makeState({ p1: { hand: ["patron"], runePool: RICH }, cards: [as(order.cruelPatron, "patron"), unit("ally")], permanents: [{ cardId: "ally" }] });
  it("kills a friendly unit as an additional cost", () => {
    const done = settle(playUnit(board(), "patron", { costChoices: [["ally"]] })).state;
    expect(done.permanents.ally).toBeUndefined();
    expect(done.permanents.patron).toBeDefined();
  });
  it("cannot be played without paying it", () => {
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "patron", destination: BASE, costChoices: [[]] }).ok).toBe(false);
  });
});

describe("Commander Ledros", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ledros"], runePool: pool({ energy: 6, power: { order: 2 } }) },
      cards: [as(order.commanderLedros, "ledros"), unit("a"), unit("b"), unit("c")],
      permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }],
    });
  it("each friendly unit killed as he is played takes [Order] off his cost", () => {
    const done = settle(playUnit(board(), "ledros", { payOptional: true, costChoices: [["a", "b"]] })).state;
    expect(done.permanents.ledros).toBeDefined();
    expect(done.permanents.a).toBeUndefined();
    expect(done.permanents.b).toBeUndefined();
    expect(done.permanents.c).toBeDefined();
    expect(keywordsOf(done, "ledros")).toEqual(expect.arrayContaining(["deflect", "ganking"]));
  });
  it("killing too few leaves him unaffordable", () => {
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "ledros", destination: BASE, payOptional: true, costChoices: [["a"]] }).ok).toBe(false);
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "ledros", destination: BASE }).ok).toBe(false);
  });
});

describe("Call to Glory", () => {
  it("gives a unit +3 Might this turn", () => {
    const state = makeState({ p1: { hand: ["ctg"], runePool: RICH }, cards: [as(order.callToGlory, "ctg"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] });
    expect(mightOf(settle(play(state, "ctg", { targets: ["ally"] })).state, "ally")).toBe(5);
  });
  it("spending a buff as it is played ignores its cost", () => {
    const state = withBuffs(
      makeState({ p1: { hand: ["ctg"] }, cards: [as(order.callToGlory, "ctg"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] }),
      "ally",
    );
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "ctg", targets: ["ally"] }).ok).toBe(false);
    const done = settle(play(state, "ctg", { targets: ["ally"], payOptional: true, costChoices: [["ally"]] })).state;
    expect(done.permanents.ally?.buffed).toBeUndefined();
    expect(mightOf(done, "ally")).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Play effects.
// ---------------------------------------------------------------------------

describe("Albus Ferros", () => {
  it("spends any number of buffs and channels 1 rune exhausted for each", () => {
    const state = withBuffs(
      makeState({
        p1: { hand: ["albus"], runePool: RICH, runeDeck: ["r1", "r2", "r3"] },
        cards: [as(order.albusFerros, "albus"), unit("a"), unit("b"), unit("c"), runeCard("r1", "order"), runeCard("r2", "order"), runeCard("r3", "order")],
        permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }],
      }),
      "a",
      "b",
      "c",
    );
    const done = settle(playUnit(state, "albus"), exactly("a", "b")).state;
    expect(seatOf(done, "p1").runes).toEqual(["r1", "r2"]);
    expect(done.runes.r1?.exhausted).toBe(true);
    expect(done.permanents.a?.buffed).toBeUndefined();
    expect(done.permanents.b?.buffed).toBeUndefined();
    expect(done.permanents.c?.buffed).toBe(true);
  });
});

describe("Faithful Manufactor", () => {
  it("plays a Recruit token where it was played", () => {
    const state = makeState({ p1: { hand: ["fm"], runePool: RICH }, cards: [as(order.faithfulManufactor, "fm")], battlefields: [["bf-north", "p1"]] });
    const done = settle(playUnit(state, "fm", { destination: NORTH })).state;
    const recruits = unitsNamed(done, "Recruit");
    expect(recruits).toHaveLength(1);
    expect(recruits[0]?.location).toEqual(NORTH);
    expect(mightOf(done, recruits[0]!.cardId)).toBe(1);
  });
});

describe("Harnessed Dragon", () => {
  it("kills an enemy unit when played", () => {
    const state = makeState({ p1: { hand: ["hd"], runePool: RICH }, cards: [as(order.harnessedDragon, "hd"), unit("foe", { might: 9 })], permanents: [{ cardId: "foe", controller: "p2" }] });
    expect(settle(playUnit(state, "hd"), naming("foe")).state.permanents.foe).toBeUndefined();
  });
});

describe("Peak Guardian", () => {
  it("buffs itself, then every other friendly unit at its battlefield", () => {
    const state = makeState({
      p1: { hand: ["pg"], runePool: RICH },
      cards: [as(order.peakGuardian, "pg"), unit("there"), unit("home"), unit("foe")],
      permanents: [{ cardId: "there", location: NORTH }, { cardId: "home" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playUnit(state, "pg", { destination: NORTH })).state;
    expect(done.permanents.pg?.buffed).toBe(true);
    expect(done.permanents.there?.buffed).toBe(true);
    expect(done.permanents.home?.buffed).toBeUndefined();
    expect(done.permanents.foe?.buffed).toBeUndefined();
  });
  it("at base, buffs only itself", () => {
    const state = makeState({ p1: { hand: ["pg"], runePool: RICH }, cards: [as(order.peakGuardian, "pg"), unit("home")], permanents: [{ cardId: "home" }] });
    const done = settle(playUnit(state, "pg")).state;
    expect(done.permanents.pg?.buffed).toBe(true);
    expect(done.permanents.home?.buffed).toBeUndefined();
  });
});

describe("Solari Chief", () => {
  const board = (stunned: boolean) =>
    makeState({
      p1: { hand: ["chief"], runePool: RICH },
      cards: [as(order.solariChief, "chief"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", ...(stunned ? { stunned: true as const } : {}) }],
    });
  it("kills a stunned enemy unit", () => {
    expect(settle(playUnit(board(true), "chief"), naming("foe")).state.permanents.foe).toBeUndefined();
  });
  it("stuns one that isn't", () => {
    expect(settle(playUnit(board(false), "chief"), naming("foe")).state.permanents.foe?.stunned).toBe(true);
  });
});

describe("Spectral Matron", () => {
  it("may play a unit costing [3] and [A] or less from your trash, ignoring its cost", () => {
    const state = makeState({
      p1: { hand: ["sm"], trash: ["small", "big"], runePool: pool({ energy: 4, power: { order: 2 } }) },
      cards: [
        as(order.spectralMatron, "sm"),
        unit("small", { cost: { energy: 3, power: { order: 1 }, anyPower: 0 }, might: 3 }),
        unit("big", { cost: { energy: 4, power: {}, anyPower: 0 }, might: 4 }),
      ],
    });
    const offered: string[] = [];
    const done = settle(playUnit(state, "sm"), (options) => {
      for (const o of options) if (o.type === "decide") offered.push(...(o.targets ?? []));
      return yes(options) ?? naming("small")(options);
    }).state;
    expect(done.permanents.small).toBeDefined();
    expect(offered).not.toContain("big");
  });
});

describe("Trifarian Gloryseeker", () => {
  const board = (legion: boolean) => {
    const state = makeState({ p1: { hand: ["tg"], runePool: RICH }, cards: [as(order.trifarianGloryseeker, "tg"), unit("earlier")] });
    return legion ? { ...state, playedThisTurn: { p1: ["earlier"], p2: [] } } : state;
  };
  it("[Legion]: buffs itself", () => {
    expect(settle(playUnit(board(true), "tg")).state.permanents.tg?.buffed).toBe(true);
  });
  it("without another card played this turn, does nothing", () => {
    expect(settle(playUnit(board(false), "tg")).state.permanents.tg?.buffed).toBeUndefined();
  });
});

describe("Vanguard Captain", () => {
  it("[Legion]: plays two Recruit tokens here", () => {
    const base = makeState({ p1: { hand: ["vc"], runePool: RICH }, cards: [as(order.vanguardCaptain, "vc"), unit("earlier")], battlefields: [["bf-north", "p1"]] });
    const state: GameState = { ...base, playedThisTurn: { p1: ["earlier"], p2: [] } };
    const done = settle(playUnit(state, "vc", { destination: NORTH })).state;
    const recruits = unitsNamed(done, "Recruit");
    expect(recruits).toHaveLength(2);
    expect(recruits.every((r) => r.location.kind === "battlefield")).toBe(true);
    expect(unitsNamed(settle(playUnit(base, "vc", { destination: NORTH })).state, "Recruit")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Other triggers.
// ---------------------------------------------------------------------------

describe("Machine Evangel and Soaring Scout", () => {
  it("Machine Evangel's [Deathknell] plays three Recruit tokens into your base", () => {
    const state = makeState({ p1: { hand: ["slay"] }, cards: [as(order.machineEvangel, "me"), slay()], permanents: [{ cardId: "me", location: NORTH }], battlefields: [["bf-north", "p1"]] });
    const recruits = unitsNamed(settle(play(state, "slay", { targets: ["me"] })).state, "Recruit");
    expect(recruits).toHaveLength(3);
    expect(recruits.every((r) => r.location.kind === "base")).toBe(true);
  });
  it("Soaring Scout's [Deathknell] channels 1 rune exhausted", () => {
    const state = makeState({ p1: { hand: ["slay"], runeDeck: ["r1"] }, cards: [as(order.soaringScout, "ss"), slay(), runeCard("r1", "order")], permanents: [{ cardId: "ss" }] });
    const done = settle(play(state, "slay", { targets: ["ss"] })).state;
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
  });
});

describe("Noxian Drummer", () => {
  it("when it moves to a battlefield, plays a Recruit token there", () => {
    const state = makeState({ cards: [as(order.noxianDrummer, "nd")], permanents: [{ cardId: "nd" }], battlefields: [["bf-north", "p1"]] });
    const recruits = unitsNamed(settle(take(state, { type: "standardMove", playerId: "p1", cardId: "nd", destination: NORTH })).state, "Recruit");
    expect(recruits).toHaveLength(1);
    expect(recruits[0]?.location).toEqual(NORTH);
  });
});

describe("Viktor, Leader", () => {
  const board = (dying: CardInstance) =>
    makeState({ p1: { hand: ["slay"] }, cards: [as(order.viktorLeader, "viktor"), slay(), dying], permanents: [{ cardId: "viktor" }, { cardId: dying.id }] });
  it("when another non-Recruit unit you control dies, plays a Recruit token into your base", () => {
    expect(unitsNamed(settle(play(board(unit("ally")), "slay", { targets: ["ally"] })).state, "Recruit")).toHaveLength(1);
  });
  it("a Recruit dying does not count", () => {
    const recruit = unit("rec", { name: "Recruit", tags: ["Recruit"], isToken: true, might: 1 });
    expect(unitsNamed(settle(play(board(recruit), "slay", { targets: ["rec"] })).state, "Recruit")).toHaveLength(0);
  });
});

describe("Vanguard Helm", () => {
  const board = () =>
    makeState({
      p1: { hand: ["slay"] },
      cards: [as(order.vanguardHelm, "helm"), slay(), unit("dying"), unit("heir")],
      permanents: [{ cardId: "helm" }, { cardId: "dying" }, { cardId: "heir" }],
    });
  it("when a buffed friendly unit dies, buffs another friendly unit", () => {
    const done = settle(play(withBuffs(board(), "dying"), "slay", { targets: ["dying"] }), naming("heir")).state;
    expect(done.permanents.heir?.buffed).toBe(true);
  });
  it("an unbuffed one dying does nothing", () => {
    const done = settle(play(board(), "slay", { targets: ["dying"] }), naming("heir")).state;
    expect(done.permanents.heir?.buffed).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Gear with abilities.
// ---------------------------------------------------------------------------

describe("Seal of Unity", () => {
  it("exhaust: [Add] [Order]", () => {
    const state = makeState({ cards: [as(order.sealOfUnity, "seal")], permanents: [{ cardId: "seal" }] });
    const done = take(state, { type: "activateAbility", playerId: "p1", sourceId: "seal", abilityIndex: 0 }).state;
    const power = seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + (b.power.order ?? 0), 0);
    expect(power).toBe(1);
    expect(done.permanents.seal?.exhausted).toBe(true);
  });
});

describe("Forge of the Future", () => {
  it("plays a Recruit token at your base when played", () => {
    const state = makeState({ p1: { hand: ["forge"], runePool: RICH }, cards: [as(order.forgeOfTheFuture, "forge")] });
    const recruits = unitsNamed(settle(playUnit(state, "forge")).state, "Recruit");
    expect(recruits).toHaveLength(1);
    expect(recruits[0]?.location).toEqual(BASE);
  });
  it("kill this: recycles up to 4 cards from trashes, yours and theirs", () => {
    const state = makeState({
      p1: { trash: ["m1", "m2"], mainDeck: ["d1"] },
      p2: { trash: ["t1", "t2", "t3"] },
      cards: [as(order.forgeOfTheFuture, "forge"), ...["m1", "m2", "t1", "t2", "t3", "d1"].map((id) => unit(id))],
      permanents: [{ cardId: "forge" }],
    });
    const picks = ["m1", "t1", "t2"];
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "forge", abilityIndex: 1 }), (options) =>
      options.find((o) => o.type === "decide" && picks.some((id) => o.targets?.includes(id) && (picks.splice(picks.indexOf(id), 1), true))) ??
      naming("none")(options),
    ).state;
    expect(done.permanents.forge).toBeUndefined();
    expect(seatOf(done, "p1").trash).toEqual(["m2", "forge"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1", "m1"]);
    expect(seatOf(done, "p2").trash).toEqual(["t3"]);
    expect(seatOf(done, "p2").mainDeck).toEqual(["t1", "t2"]);
  });
});

describe("Baited Hook", () => {
  it("kills a friendly unit, then may play a unit from the top 5 with Might up to 1 more, ignoring its cost", () => {
    const state = makeState({
      p1: { mainDeck: ["big", "fish", "x1"], runePool: pool({ energy: 1, power: { order: 1 } }) },
      cards: [
        as(order.baitedHook, "hook"),
        unit("bait", { might: 2 }),
        unit("big", { might: 4, cost: { energy: 9, power: {}, anyPower: 0 } }),
        unit("fish", { might: 3, cost: { energy: 9, power: {}, anyPower: 0 } }),
        unit("x1"),
      ],
      permanents: [{ cardId: "hook" }, { cardId: "bait" }],
    });
    const offered: string[] = [];
    let now = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "hook", abilityIndex: 0, targets: ["bait"] }), (options) => {
      for (const o of options) if (o.type === "decide") offered.push(...(o.targets ?? []));
      return naming("fish")(options);
    }).state;
    expect(now.permanents.bait).toBeUndefined();
    expect(offered).not.toContain("big");
    expect(seatOf(now, "p1").banished).toEqual(["fish"]);
    now = settle(playUnit(now, "fish")).state;
    expect(now.permanents.fish).toBeDefined();
    // R416.1 — the rest to the bottom, in order.
    expect(seatOf(now, "p1").mainDeck).toEqual(["big", "x1"]);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Back to Back", () => {
  it("gives two friendly units each +2 Might this turn", () => {
    const state = makeState({ p1: { hand: ["btb"], runePool: RICH }, cards: [as(order.backToBack, "btb"), unit("a", { might: 1 }), unit("b", { might: 1 })], permanents: [{ cardId: "a" }, { cardId: "b" }] });
    const done = settle(play(state, "btb", { targets: ["a", "b"] })).state;
    expect(mightOf(done, "a")).toBe(3);
    expect(mightOf(done, "b")).toBe(3);
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "btb", targets: ["a", "a"] }).ok).toBe(false);
  });
});

describe("Blast of Power and Vengeance", () => {
  const board = (card: CardInstance, id: string) =>
    makeState({
      p1: { hand: [id], runePool: RICH },
      cards: [as(card, id), unit("there"), unit("home")],
      permanents: [{ cardId: "there", controller: "p2", location: NORTH }, { cardId: "home", controller: "p2" }],
      battlefields: [["bf-north", "p2"]],
    });
  it("Blast of Power kills a unit at a battlefield, and only there", () => {
    expect(settle(play(board(order.blastOfPower, "bop"), "bop", { targets: ["there"] })).state.permanents.there).toBeUndefined();
    expect(applyAction(board(order.blastOfPower, "bop"), { type: "playSpell", playerId: "p1", cardId: "bop", targets: ["home"] }).ok).toBe(false);
  });
  it("Vengeance kills a unit anywhere", () => {
    expect(settle(play(board(order.vengeance, "ven"), "ven", { targets: ["home"] })).state.permanents.home).toBeUndefined();
  });
});

describe("Cull the Weak", () => {
  it("each player kills one of their own units", () => {
    const state = makeState({
      p1: { hand: ["cull"], runePool: RICH },
      cards: [as(order.cullTheWeak, "cull"), unit("m1"), unit("m2"), unit("t1"), unit("t2")],
      permanents: [{ cardId: "m1" }, { cardId: "m2" }, { cardId: "t1", controller: "p2" }, { cardId: "t2", controller: "p2" }],
    });
    const done = settle(play(state, "cull"), (o, s) => (s.pending?.player === "p1" ? naming("m2")(o) : naming("t1")(o))).state;
    expect(Object.keys(done.permanents).sort()).toEqual(["m1", "t2"]);
  });
});

describe("Divine Judgment", () => {
  it("each player keeps 2 units, 2 gear, 2 runes and 2 cards in hand, and recycles the rest", () => {
    const base = makeState({
      p1: { hand: ["dj", "h1", "h2", "h3"], mainDeck: ["d1"], runePool: RICH },
      p2: { hand: ["e1"], mainDeck: [] },
      cards: [
        as(order.divineJudgment, "dj"),
        ...["u1", "u2", "u3", "v1", "h1", "h2", "h3", "e1", "d1"].map((id) => unit(id)),
        unit("g1", { type: "gear" }),
        unit("tok", { isToken: true, name: "Recruit", tags: ["Recruit"], might: 1 }),
        runeCard("r1", "order"),
        runeCard("r2", "order"),
        runeCard("r3", "order"),
      ],
      permanents: [{ cardId: "u1" }, { cardId: "u2" }, { cardId: "u3" }, { cardId: "tok" }, { cardId: "g1" }, { cardId: "v1", controller: "p2" }],
    });
    const state = withRunes(base, "p1", ["r1", "r2", "r3"]);
    const done = settle(play(state, "dj"), (options, s) => {
      if (s.pending?.player !== "p1") return undefined;
      return exactly("u1", "tok")(options) ?? exactly("r1", "r3")(options) ?? exactly("h1", "h3")(options);
    }).state;
    expect(Object.keys(done.permanents).sort()).toEqual(["g1", "tok", "u1", "v1"]);
    expect(seatOf(done, "p1").runes).toEqual(["r1", "r3"]);
    expect(seatOf(done, "p1").runeDeck).toEqual(["r2"]);
    expect(seatOf(done, "p1").hand).toEqual(["h1", "h3"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1", "u2", "u3", "h2"]);
    // p2 had no more than two of anything, so kept everything.
    expect(seatOf(done, "p2").hand).toEqual(["e1"]);
  });
});

describe("Facebreaker", () => {
  const board = () =>
    makeState({
      p1: { hand: ["fb"], runePool: RICH },
      cards: [as(order.facebreaker, "fb"), unit("mine"), unit("foe"), unit("away")],
      permanents: [
        { cardId: "mine", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "away", controller: "p2", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
  it("stuns a friendly unit and an enemy unit at the same battlefield", () => {
    const done = settle(play(board(), "fb", { targets: ["mine", "foe"] })).state;
    expect(done.permanents.mine?.stunned).toBe(true);
    expect(done.permanents.foe?.stunned).toBe(true);
  });
  it("the enemy unit has to be at the friendly unit's battlefield", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "fb", targets: ["mine", "away"] }).ok).toBe(false);
  });
  it("has [Hidden]", () => {
    expect(order.facebreaker.keywords).toContain("hidden");
  });
});

describe("Grand Strategem", () => {
  it("gives friendly units +5 Might this turn", () => {
    const state = makeState({ p1: { hand: ["gs"], runePool: RICH }, cards: [as(order.grandStrategem, "gs"), unit("a", { might: 1 }), unit("foe", { might: 1 })], permanents: [{ cardId: "a" }, { cardId: "foe", controller: "p2" }] });
    const done = settle(play(state, "gs")).state;
    expect(mightOf(done, "a")).toBe(6);
    expect(mightOf(done, "foe")).toBe(1);
  });
});

describe("Hidden Blade", () => {
  it("kills a unit at a battlefield; its controller draws 2", () => {
    const state = makeState({
      p1: { hand: ["hb"], runePool: RICH },
      p2: { mainDeck: ["e1", "e2", "e3"] },
      cards: [as(order.hiddenBlade, "hb"), unit("foe"), unit("e1"), unit("e2"), unit("e3")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "hb", { targets: ["foe"] })).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p2").hand).toEqual(["e1", "e2"]);
  });
});

describe("Imperial Decree", () => {
  it("for the rest of the turn, any unit that takes damage is killed: every one of them", () => {
    const state = makeState({
      p1: { hand: ["decree", "spray", "poke"], runePool: RICH },
      cards: [
        as(order.imperialDecree, "decree"),
        spellDoing("spray", { op: "eachUnitHere", anywhere: true, controller: "enemy", effect: dealDamage(1, 0) }),
        spellDoing("poke", dealDamage(1, 0), [{ type: "unit" }]),
        unit("f1", { might: 9 }),
        unit("f2", { might: 9 }),
        unit("mine", { might: 9 }),
      ],
      permanents: [{ cardId: "f1", controller: "p2" }, { cardId: "f2", controller: "p2" }, { cardId: "mine" }],
    });
    let now = settle(play(state, "decree")).state;
    now = settle(play(now, "spray")).state;
    expect(now.permanents.f1).toBeUndefined();
    expect(now.permanents.f2).toBeUndefined();
    now = settle(play(now, "poke", { targets: ["mine"] })).state;
    expect(now.permanents.mine).toBeUndefined();
  });

  it("combat damage counts too", () => {
    const state = makeState({
      p1: { hand: ["decree"], runePool: RICH },
      cards: [as(order.imperialDecree, "decree"), unit("mine", { might: 2 }), unit("theirs", { might: 5 })],
      permanents: [{ cardId: "mine" }, { cardId: "theirs", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    let now = settle(play(state, "decree")).state;
    now = settle(take(now, { type: "standardMove", playerId: "p1", cardId: "mine", destination: NORTH })).state;
    expect(now.permanents.mine).toBeUndefined();
    expect(now.permanents.theirs).toBeUndefined();
  });
});

describe("King's Edict", () => {
  it("starting with the next player, each other player picks a unit you don't control; it dies", () => {
    const state = makeState({
      p1: { hand: ["ke"], runePool: RICH },
      cards: [as(order.kingsEdict, "ke"), unit("mine"), unit("t1"), unit("t2")],
      permanents: [{ cardId: "mine" }, { cardId: "t1", controller: "p2" }, { cardId: "t2", controller: "p2" }],
    });
    let now = play(state, "ke").state;
    for (let i = 0; i < 4 && now.pending === null && now.chain.length > 0 && now.priority !== null; i += 1) {
      now = take(now, { type: "passPriority", playerId: now.priority }).state;
    }
    expect(now.pending?.player).toBe("p2");
    const offered = legalActions(now, "p2").flatMap((a) => (a.type === "decide" ? (a.targets ?? []) : []));
    expect(offered).not.toContain("mine");
    const done = settle({ state: now, events: [] }, naming("t2")).state;
    expect(done.permanents.t2).toBeUndefined();
    expect(done.permanents.t1).toBeDefined();
    expect(done.permanents.mine).toBeDefined();
  });
});

describe("Recruit the Vanguard", () => {
  it("plays four Recruit tokens, each to your base or a battlefield you control", () => {
    const state = makeState({
      p1: { hand: ["rtv"], runePool: RICH },
      cards: [as(order.recruitTheVanguard, "rtv"), unit("guard"), unit("foe")],
      // R190 — a battlefield is held only while a unit of its controller stands there.
      permanents: [{ cardId: "guard", location: NORTH }, { cardId: "foe", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    let n = 0;
    const done = settle(play(state, "rtv"), (options) => {
      n += 1;
      const offered = options.flatMap((o) => (o.type === "decide" ? (o.targets ?? []) : []));
      expect(offered).not.toContain("bf-south");
      return naming(n % 2 === 0 ? "bf-north" : "p1")(options);
    }).state;
    const recruits = unitsNamed(done, "Recruit");
    expect(recruits).toHaveLength(4);
    expect(recruits.filter((r) => r.location.kind === "battlefield")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["order-ogn"] ?? [])].sort());
  });
});
