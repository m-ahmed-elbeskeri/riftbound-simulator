import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import { kill, ready } from "../src/builders.js";
import type { Action } from "../src/actions.js";
import { totalCostOf } from "../src/costing.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as calm from "../src/decks/calm-ogn.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const RICH = pool({ energy: 30, power: { calm: 9, chaos: 9 }, universalPower: 9 });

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

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

// ---------------------------------------------------------------------------
// Units with keywords only.
// ---------------------------------------------------------------------------

describe("keyword and vanilla units", () => {
  it("Playful Phantom is a 5-Might unit with no text", () => {
    const state = makeState({ cards: [as(calm.playfulPhantom, "pp")], permanents: [{ cardId: "pp" }] });
    expect(mightOf(state, "pp")).toBe(5);
  });

  it("Stalwart Poro has [Shield]: +1 Might while a defender (R814)", () => {
    const state = makeState({
      cards: [as(calm.stalwartPoro, "poro")],
      permanents: [{ cardId: "poro", location: NORTH, designation: "defender" }],
      battlefields: ["bf-north"],
    });
    expect(mightOf(state, "poro")).toBe(3);
  });

  it("Sunlit Guardian has [Shield] and [Tank]", () => {
    const state = makeState({ cards: [as(calm.sunlitGuardian, "sg")], permanents: [{ cardId: "sg" }] });
    expect(keywordsOf(state, "sg")).toEqual(expect.arrayContaining(["shield", "tank"]));
  });

  it("Taric, Protector gives other friendly units here [Shield], and not elsewhere", () => {
    const state = makeState({
      cards: [as(calm.taricProtector, "taric"), unit("near"), unit("far")],
      permanents: [
        { cardId: "taric", location: NORTH },
        { cardId: "near", location: NORTH },
        { cardId: "far", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    expect(keywordsOf(state, "near")).toContain("shield");
    expect(keywordsOf(state, "far")).not.toContain("shield");
  });
});

// ---------------------------------------------------------------------------
// Play triggers and spells.
// ---------------------------------------------------------------------------

describe("Clockwork Keeper", () => {
  function holding(): GameState {
    return makeState({
      p1: { hand: ["ck"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(calm.clockworkKeeper, "ck"), unit("d1")],
    });
  }

  it("draws 1 when the optional [Calm] is paid", () => {
    const done = settle(take(holding(), { type: "playUnitFromHand", playerId: "p1", cardId: "ck", payOptional: true }));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
  });

  it("draws nothing when it isn't", () => {
    const done = settle(take(holding(), { type: "playUnitFromHand", playerId: "p1", cardId: "ck", payOptional: false }));
    expect(seatOf(done.state, "p1").hand).toEqual([]);
  });
});

describe("Find Your Center", () => {
  function holding(opponentPoints: number): GameState {
    return makeState({
      p1: { hand: ["fyc"], mainDeck: ["d1"], runeDeck: ["r1"], runePool: RICH },
      p2: { points: opponentPoints },
      cards: [as(calm.findYourCenter, "fyc"), unit("d1"), runeCard("r1", "calm")],
    });
  }

  it("costs [2] less only while an opponent is within 3 points of the Victory Score", () => {
    expect(totalCostOf(holding(4), "p1", "fyc").energy).toBe(3);
    expect(totalCostOf(holding(5), "p1", "fyc").energy).toBe(1);
  });

  it("draws 1 and channels 1 rune exhausted", () => {
    const done = settle(take(holding(0), { type: "playSpell", playerId: "p1", cardId: "fyc" }));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done.state, "p1").runes).toContain("r1");
    expect(done.state.runes.r1?.exhausted).toBe(true);
  });
});

describe("stunning", () => {
  it("Rune Prison stuns a unit", () => {
    const state = makeState({
      p1: { hand: ["rp"], runePool: RICH },
      cards: [as(calm.runePrison, "rp"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["foe"] }));
    expect(done.state.permanents.foe?.stunned).toBe(true);
  });

  it("Solari Shieldbearer stuns a unit when played", () => {
    const state = makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(calm.solariShieldbearer, "ss"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "ss" }), naming("foe"));
    expect(done.state.permanents.foe?.stunned).toBe(true);
  });
});

describe("Wind Wall", () => {
  it("counters a spell", () => {
    const base = makeState({
      p1: { hand: ["ww"], runePool: RICH },
      cards: [as(calm.windWall, "ww"), { ...unit("zap"), type: "spell" }],
    });
    const state: GameState = {
      ...base,
      chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets: [] }],
      priority: "p1",
    };
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "ww", targets: ["zap"] }));
    expect(done.events.map((e) => e.type)).toContain("spellCountered");
  });
});

describe("Whiteflame Protector", () => {
  it("gives a unit +8 Might this turn when played", () => {
    const state = makeState({
      p1: { hand: ["wf"], runePool: RICH },
      cards: [as(calm.whiteflameProtector, "wf"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "wf" }), naming("ally"));
    expect(mightOf(done.state, "ally")).toBe(10);
  });
});

describe("Last Stand", () => {
  it("doubles a friendly unit's Might this turn and gives it [Temporary]", () => {
    const state = makeState({
      p1: { hand: ["ls"], runePool: RICH },
      cards: [as(calm.lastStand, "ls"), unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "ls", targets: ["ally"] }));
    expect(mightOf(done.state, "ally")).toBe(6);
    expect(keywordsOf(done.state, "ally")).toContain("temporary");
  });
});

describe("Last Breath", () => {
  it("readies a friendly unit, which deals its Might to an enemy unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["lb"], runePool: RICH },
      cards: [as(calm.lastBreath, "lb"), unit("ally", { might: 4 }), unit("foe", { might: 5 })],
      permanents: [
        { cardId: "ally", exhausted: true },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "lb", targets: ["ally", "foe"] }));
    expect(done.state.permanents.ally?.exhausted).toBe(false);
    expect(done.state.permanents.foe?.damage).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Combat, death and scoring.
// ---------------------------------------------------------------------------

describe("Yasuo, Remorseful", () => {
  it("deals damage equal to his Might to an enemy unit here when he attacks", () => {
    const state = makeState({
      cards: [as(calm.yasuoRemorseful, "yasuo"), unit("foe", { might: 9 })],
      permanents: [
        { cardId: "yasuo" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "yasuo", destination: NORTH });
    const done = settle(moved, naming("foe"));
    // 6 from the trigger, then whatever combat adds: at least the 6.
    expect(done.events.some((e) => e.type === "damageDealt" && (e as { cardId?: string }).cardId === "foe" && (e as { amount?: number }).amount === 6)).toBe(true);
  });

  /** R809.1.c — a triggered ability choosing a Deflecting unit pays [A], by recycling a rune if it must. */
  const deflecting = (runes: string[]) => {
    const state = makeState({
      p1: { runes },
      cards: [as(calm.yasuoRemorseful, "yasuo"), unit("foe", { might: 9, keywords: ["deflect"] }), ...runes.map((id) => runeCard(id, "calm"))],
      permanents: [
        { cardId: "yasuo" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "yasuo", destination: NORTH });
    return settle(moved, naming("foe"));
  };
  // The trigger deals 6, and so does combat: count the hits.
  const hitsOf6 = (events: { type: string }[]) =>
    events.filter((e) => e.type === "damageDealt" && (e as { cardId?: string }).cardId === "foe" && (e as { amount?: number }).amount === 6);
  it("pays [Deflect] by recycling a rune", () => {
    const done = deflecting(["r1"]);
    expect(seatOf(done.state, "p1").runes).toEqual([]);
    expect(hitsOf6(done.events).length).toBe(2);
  });
  it("with no way to pay [Deflect], deals nothing to that unit", () => {
    expect(hitsOf6(deflecting([]).events).length).toBe(1);
  });
});

describe("Caitlyn, Patrolling", () => {
  function board(at: Location): GameState {
    return makeState({
      cards: [as(calm.caitlynPatrolling, "cait"), unit("foe", { might: 5 })],
      permanents: [
        { cardId: "cait", location: at },
        { cardId: "foe", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  it("is [Backline] (assigned combat damage last)", () => {
    expect(keywordsOf(board(NORTH), "cait")).toContain("backline");
  });

  it("deals damage equal to her Might to a unit at a battlefield, while she is at one", () => {
    const done = settle(take(board(NORTH), { type: "activateAbility", playerId: "p1", sourceId: "cait", abilityIndex: 0, targets: ["foe"] }));
    expect(done.state.permanents.foe?.damage).toBe(3);
    expect(done.state.permanents.cait?.exhausted).toBe(true);
  });

  it("can't be used from base", () => {
    const result = applyAction(board({ kind: "base", player: "p1" }), {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "cait",
      abilityIndex: 0,
      targets: ["foe"],
    });
    expect(result.ok).toBe(false);
  });
});

describe("Tasty Faefolk", () => {
  it("has [Accelerate], and on death channels 2 runes exhausted and draws 1", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"], runeDeck: ["r1", "r2"] },
      cards: [as(calm.tastyFaefolk, "tf"), unit("walker"), unit("d1"), runeCard("r1", "calm"), runeCard("r2", "calm")],
      permanents: [
        { cardId: "tf", location: NORTH, damage: 6 },
        { cardId: "walker" },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    expect(keywordsOf(state, "tf")).toContain("accelerate");
    // Any cleanup kills the lethally damaged unit (R428.1.a.2).
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "walker", destination: SOUTH }));
    expect(done.state.permanents.tf).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done.state, "p1").runes.sort()).toEqual(["r1", "r2"]);
    expect(done.state.runes.r1?.exhausted && done.state.runes.r2?.exhausted).toBe(true);
  });
});

describe("Ahri, Alluring", () => {
  it("scores 1 more point when she holds", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(calm.ahriAlluring, "ahri"), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "ahri", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), yes);
    // One for the hold, one from Ahri.
    expect(seatOf(done.state, "p1").points).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Conditions: buffed, alone, Poro, stunned.
// ---------------------------------------------------------------------------

describe("Wizened Elder", () => {
  it("has an additional +1 while buffed (5 from the buff, 6 with this)", () => {
    const base = makeState({ cards: [as(calm.wizenedElder, "we")], permanents: [{ cardId: "we" }] });
    expect(mightOf(base, "we")).toBe(4);
    const buffed: GameState = { ...base, permanents: { ...base.permanents, we: { ...base.permanents.we!, buffed: true } } };
    expect(mightOf(buffed, "we")).toBe(6);
  });
});

describe("Wielder of Water", () => {
  function board(company: boolean): GameState {
    return makeState({
      cards: [as(calm.wielderOfWater, "ww"), unit("pal")],
      permanents: [
        { cardId: "ww", location: NORTH, designation: "attacker" },
        ...(company ? [{ cardId: "pal", location: NORTH, designation: "attacker" as const }] : []),
      ],
      battlefields: ["bf-north"],
    });
  }
  it("has +2 Might attacking alone, and not with company", () => {
    expect(mightOf(board(false), "ww")).toBe(4);
    expect(mightOf(board(true), "ww")).toBe(2);
  });
});

describe("Poro Herder", () => {
  function holding(withPoro: boolean): GameState {
    return makeState({
      p1: { hand: ["ph"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(calm.poroHerder, "ph"), unit("d1"), { ...unit("poro"), tags: ["Poro"] }],
      permanents: withPoro ? [{ cardId: "poro" }] : [],
    });
  }
  it("buffs itself and draws 1 when you control a Poro", () => {
    const done = settle(take(holding(true), { type: "playUnitFromHand", playerId: "p1", cardId: "ph" }));
    expect(done.state.permanents.ph?.buffed).toBe(true);
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
  });
  it("does nothing without one", () => {
    const done = settle(take(holding(false), { type: "playUnitFromHand", playerId: "p1", cardId: "ph" }));
    expect(done.state.permanents.ph?.buffed).not.toBe(true);
    expect(seatOf(done.state, "p1").hand).toEqual([]);
  });
});

describe("Leona, Zealot", () => {
  it("enters ready while an opponent is within 3 points of the Victory Score", () => {
    const holding = (points: number) =>
      makeState({ p1: { hand: ["leona"], runePool: RICH }, p2: { points }, cards: [as(calm.leonaZealot, "leona")] });
    const near = settle(take(holding(5), { type: "playUnitFromHand", playerId: "p1", cardId: "leona" }));
    const far = settle(take(holding(2), { type: "playUnitFromHand", playerId: "p1", cardId: "leona" }));
    expect(near.state.permanents.leona?.exhausted).toBe(false);
    expect(far.state.permanents.leona?.exhausted).toBe(true);
  });
  it("gives stunned enemy units here -8 Might, to a minimum of 1", () => {
    const board = (stunned: boolean) =>
      makeState({
        cards: [as(calm.leonaZealot, "leona"), unit("foe", { might: 9 })],
        permanents: [
          { cardId: "leona", location: NORTH },
          { cardId: "foe", controller: "p2", location: NORTH, ...(stunned ? { stunned: true as const } : {}) },
        ],
        battlefields: ["bf-north"],
      });
    expect(mightOf(board(true), "foe")).toBe(1);
    expect(mightOf(board(false), "foe")).toBe(9);
  });
});

// ---------------------------------------------------------------------------
// "When you stun" and "when you kill a stunned unit".
// ---------------------------------------------------------------------------

describe("stun triggers", () => {
  function withStun(extra: CardInstance[], permanents: NonNullable<Parameters<typeof makeState>[0]>["permanents"], legend?: string): GameState {
    return makeState({
      p1: { hand: ["rp"], runePool: RICH, ...(legend !== undefined ? { legend } : {}) },
      cards: [as(calm.runePrison, "rp"), unit("foe", { might: 3 }), ...extra],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, ...(permanents ?? [])],
      battlefields: ["bf-north"],
    });
  }

  it("Eclipse Herald readies and gets +1 Might when you stun an enemy unit", () => {
    const state = withStun([as(calm.eclipseHerald, "eh")], [{ cardId: "eh", exhausted: true }]);
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["foe"] }));
    expect(done.state.permanents.eh?.exhausted).toBe(false);
    expect(mightOf(done.state, "eh")).toBe(8);
  });

  it("Radiant Dawn buffs a friendly unit when you stun an enemy unit", () => {
    const state = withStun([as(calm.radiantDawn, "rd"), unit("ally")], [{ cardId: "ally" }], "rd");
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["foe"] }), naming("ally"));
    expect(done.state.permanents.ally?.buffed).toBe(true);
  });

  it("Solari Shrine may be exhausted to draw 1 when a stunned enemy unit dies", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [as(calm.solariShrine, "shrine"), unit("foe", { might: 3 }), unit("walker"), unit("d1")],
      permanents: [
        { cardId: "shrine" },
        { cardId: "walker" },
        { cardId: "foe", controller: "p2", location: NORTH, stunned: true, damage: 3 },
      ],
      battlefields: [["bf-north", "p2"], ["bf-south", "p1"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "walker", destination: SOUTH }), yes);
    expect(done.state.permanents.foe).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(done.state.permanents.shrine?.exhausted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Attacks: alone, and into a battlefield you control.
// ---------------------------------------------------------------------------

describe("Mask of Foresight", () => {
  it("gives a friendly unit that attacks alone +1 Might this turn", () => {
    const state = makeState({
      cards: [as(calm.maskOfForesight, "mask"), unit("ally", { might: 5 }), unit("foe", { might: 1 })],
      permanents: [
        { cardId: "mask" },
        { cardId: "ally" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }));
    expect(done.state.permanents.ally).toBeDefined();
    expect(mightOf(done.state, "ally")).toBe(6);
  });
});

describe("Nine-Tailed Fox", () => {
  it("gives an enemy unit attacking your battlefield -1 Might this turn", () => {
    const base = makeState({
      p1: { legend: "fox" },
      cards: [as(calm.nineTailedFox, "fox"), unit("guard", { might: 1 }), unit("raider", { might: 5 })],
      permanents: [
        { cardId: "guard", location: NORTH },
        { cardId: "raider", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH }));
    expect(done.state.permanents.raider).toBeDefined();
    expect(mightOf(done.state, "raider")).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Gear, legends and the rest.
// ---------------------------------------------------------------------------

describe("Spirit's Refuge", () => {
  it("buffs a friendly unit when played, and buffed friendly units have [Deflect]", () => {
    const state = makeState({
      p1: { hand: ["sr"], runePool: RICH },
      cards: [as(calm.spiritsRefuge, "sr"), unit("ally"), unit("other")],
      permanents: [{ cardId: "ally" }, { cardId: "other" }],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sr" }), naming("ally"));
    expect(done.state.permanents.ally?.buffed).toBe(true);
    expect(keywordsOf(done.state, "ally")).toContain("deflect");
    expect(keywordsOf(done.state, "other")).not.toContain("deflect");
  });
});

describe("Blitzcrank, Impassive", () => {
  it("may move an enemy unit to his battlefield when played there", () => {
    const state = makeState({
      p1: { hand: ["blitz"], runePool: RICH },
      cards: [as(calm.blitzcrankImpassive, "blitz"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "blitz", destination: NORTH } as Action), (o) => yes(o) ?? naming("foe")(o));
    // Pulled in, then fought: the move is what the card did.
    expect(done.events.some((e) => e.type === "unitMoved" && (e as { cardId?: string }).cardId === "foe" && (e as { to?: Location }).to?.kind === "battlefield")).toBe(true);
  });

  it("returns to his owner's hand when he holds", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(calm.blitzcrankImpassive, "blitz"), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "blitz", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }));
    expect(done.state.permanents.blitz).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toContain("blitz");
  });
});

describe("Adaptatron", () => {
  it("may kill a gear when it conquers, and is buffed if it does", () => {
    const state = makeState({
      cards: [as(calm.adaptatron, "adapt"), { ...unit("trinket"), type: "gear" }],
      permanents: [{ cardId: "adapt" }, { cardId: "trinket", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "adapt", destination: NORTH }), (o) => yes(o) ?? naming("trinket")(o));
    expect(done.state.permanents.trinket).toBeUndefined();
    expect(done.state.permanents.adapt?.buffed).toBe(true);
  });
});

describe("Blind Monk", () => {
  it("[1], exhaust: buffs a friendly unit", () => {
    const state = makeState({
      p1: { legend: "monk", runePool: pool({ energy: 1 }) },
      cards: [as(calm.blindMonk, "monk"), unit("ally")],
      permanents: [{ cardId: "ally" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "monk", abilityIndex: 0, targets: ["ally"] }));
    expect(done.state.permanents.ally?.buffed).toBe(true);
  });
});

describe("Unforgiven", () => {
  function board(at: Location): GameState {
    return makeState({
      p1: { legend: "unf", runePool: pool({ energy: 2 }) },
      cards: [as(calm.unforgiven, "unf"), unit("ally")],
      permanents: [{ cardId: "ally", location: at }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }
  it("[2], exhaust: moves a friendly unit from its base to a battlefield", () => {
    const done = settle(take(board({ kind: "base", player: "p1" }), { type: "activateAbility", playerId: "p1", sourceId: "unf", abilityIndex: 0, targets: ["ally", "bf-north"] }));
    expect(done.state.permanents.ally?.location).toEqual(NORTH);
  });
  it("does not offer a move from one battlefield to another", () => {
    const result = applyAction(board(NORTH), { type: "activateAbility", playerId: "p1", sourceId: "unf", abilityIndex: 0, targets: ["ally", "bf-south"] });
    expect(result.ok).toBe(false);
    const back = applyAction(board(NORTH), { type: "activateAbility", playerId: "p1", sourceId: "unf", abilityIndex: 0, targets: ["ally", "p1"] });
    expect(back.ok).toBe(true);
  });
  /** R308.1.a — no [Action] or [Reaction], so not during a showdown. */
  it("can't be used during a showdown", () => {
    const base = board({ kind: "base", player: "p1" });
    const showdown: GameState = { ...base, showdown: { battlefieldId: "bf-north", attacker: "p1", focus: "p1", consecutivePasses: 0 } };
    const result = applyAction(showdown, { type: "activateAbility", playerId: "p1", sourceId: "unf", abilityIndex: 0, targets: ["ally", "bf-north"] });
    expect(result.ok).toBe(false);
  });
});

describe("Meditation", () => {
  function holding(): GameState {
    return makeState({
      p1: { hand: ["med"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(calm.meditation, "med"), unit("ally"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "ally" }],
    });
  }
  it("draws 2 when a friendly unit is exhausted to pay for it", () => {
    const done = settle(take(holding(), { type: "playSpell", playerId: "p1", cardId: "med", payOptional: true, costChoices: [["ally"]] } as Action));
    expect(seatOf(done.state, "p1").hand).toHaveLength(2);
    expect(done.state.permanents.ally?.exhausted).toBe(true);
  });
  it("draws 1 otherwise", () => {
    const done = settle(take(holding(), { type: "playSpell", playerId: "p1", cardId: "med", payOptional: false } as Action));
    expect(seatOf(done.state, "p1").hand).toHaveLength(1);
  });
});

describe("Zenith Blade", () => {
  it("stuns an enemy unit at a battlefield and may move a friendly unit there", () => {
    const state = makeState({
      p1: { hand: ["zb"], runePool: RICH },
      cards: [as(calm.zenithBlade, "zb"), unit("ally"), unit("foe")],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "zb", targets: ["foe", "ally"] }));
    expect(done.state.permanents.foe?.stunned).toBe(true);
    // Moved in, then the fight it started sent it home (R466.1.a.2's recall).
    expect(done.events.some((e) => e.type === "unitMoved" && (e as { cardId?: string }).cardId === "ally" && (e as { to?: Location }).to?.kind === "battlefield")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Buffs that stack or are worth more, restrictions, an opponent's choice.
// ---------------------------------------------------------------------------

describe("Stand United", () => {
  it("buffs a friendly unit, and buffs are worth +2 to your units this turn", () => {
    const state = makeState({
      p1: { hand: ["su"], runePool: RICH },
      cards: [as(calm.standUnited, "su"), unit("ally", { might: 3 }), unit("old", { might: 3 }), unit("foe", { might: 3 })],
      permanents: [{ cardId: "ally" }, { cardId: "old" }, { cardId: "foe", controller: "p2" }],
    });
    const withBuffs: GameState = {
      ...state,
      permanents: {
        ...state.permanents,
        old: { ...state.permanents.old!, buffed: true },
        foe: { ...state.permanents.foe!, buffed: true },
      },
    };
    const done = settle(take(withBuffs, { type: "playSpell", playerId: "p1", cardId: "su", targets: ["ally"] }));
    expect(done.state.permanents.ally?.buffed).toBe(true);
    expect(mightOf(done.state, "ally")).toBe(5);
    expect(mightOf(done.state, "old")).toBe(5);
    // Friendly units only: the opponent's buff is still worth +1.
    expect(mightOf(done.state, "foe")).toBe(4);
  });
});

describe("Lee Sin, Ascetic", () => {
  it("buffs himself with [Exhaust], and can hold more than one buff", () => {
    const state = makeState({ cards: [as(calm.leeSinAscetic, "lee")], permanents: [{ cardId: "lee" }] });
    const once = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "lee", abilityIndex: 0 }));
    expect(mightOf(once.state, "lee")).toBe(6);
    const readied: GameState = { ...once.state, permanents: { ...once.state.permanents, lee: { ...once.state.permanents.lee!, exhausted: false } } };
    const twice = settle(take(readied, { type: "activateAbility", playerId: "p1", sourceId: "lee", abilityIndex: 0 }));
    expect(mightOf(twice.state, "lee")).toBe(7);
  });

  it("an ordinary unit still holds only one buff (R426.1.b)", () => {
    const state = makeState({
      p1: { hand: ["su"], runePool: RICH },
      cards: [as(calm.standUnited, "su"), unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally" }],
    });
    const buffed: GameState = { ...state, permanents: { ...state.permanents, ally: { ...state.permanents.ally!, buffed: true } } };
    const done = settle(take(buffed, { type: "playSpell", playerId: "p1", cardId: "su", targets: ["ally"] }));
    expect(done.state.permanents.ally?.extraBuffs ?? 0).toBe(0);
  });
});

describe("Mageseeker Warden", () => {
  function board(wardenAt: Location): GameState {
    const base = makeState({
      p2: { hand: ["newbie"], runePool: RICH },
      cards: [as(calm.mageseekerWarden, "warden"), unit("newbie"), unit("tired")],
      permanents: [
        { cardId: "warden", location: wardenAt },
        { cardId: "tired", controller: "p2", exhausted: true },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
  }

  it("at a battlefield, opponents can play units only to their base", () => {
    const toBattlefield = applyAction(board(NORTH), { type: "playUnitFromHand", playerId: "p2", cardId: "newbie", destination: SOUTH });
    expect(toBattlefield.ok).toBe(false);
    const toBase = applyAction(board(NORTH), { type: "playUnitFromHand", playerId: "p2", cardId: "newbie" });
    expect(toBase.ok).toBe(true);
  });

  it("in base, it restricts nothing", () => {
    const toBattlefield = applyAction(board({ kind: "base", player: "p1" }), { type: "playUnitFromHand", playerId: "p2", cardId: "newbie", destination: SOUTH });
    expect(toBattlefield.ok).toBe(true);
  });

  it("at a battlefield, spells and abilities can't ready enemy units", () => {
    const state = board(NORTH);
    const readied = execute(state, ready(0), { controller: "p2", sourceId: "x", targets: ["tired"] });
    expect(readied.state.permanents.tired?.exhausted).toBe(true);
  });
});

describe("Party Favors", () => {
  function holding(): GameState {
    return makeState({
      p1: { hand: ["pf"], mainDeck: ["d1"], runeDeck: ["r1"], runePool: RICH },
      p2: { mainDeck: ["e1"], runeDeck: ["r2"] },
      cards: [as(calm.partyFavors, "pf"), unit("d1"), unit("e1"), runeCard("r1", "calm"), runeCard("r2", "calm")],
    });
  }
  const answering = (name: string) => (options: Action[]) =>
    options.find((a) => a.type === "decide" && a.targets?.[0] === name);

  it("asks the opponent; Cards: you and they each draw 1", () => {
    const done = settle(take(holding(), { type: "playSpell", playerId: "p1", cardId: "pf" }), answering("Cards"));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done.state, "p2").hand).toEqual(["e1"]);
  });

  it("Runes: you and they each channel 1 rune exhausted", () => {
    const done = settle(take(holding(), { type: "playSpell", playerId: "p1", cardId: "pf" }), answering("Runes"));
    expect(seatOf(done.state, "p1").runes).toEqual(["r1"]);
    expect(seatOf(done.state, "p2").runes).toEqual(["r2"]);
    expect(done.state.runes.r1?.exhausted && done.state.runes.r2?.exhausted).toBe(true);
  });

  it("the question goes to the opponent, not the caster", () => {
    let state = take(holding(), { type: "playSpell", playerId: "p1", cardId: "pf" }).state;
    for (let i = 0; i < 10 && state.pending === null; i += 1) {
      if (state.chain.length > 0 && state.priority !== null) state = take(state, { type: "passPriority", playerId: state.priority }).state;
    }
    expect(state.pending?.player).toBe("p2");
    expect(state.pending?.prompt.kind).toBe("chooseOne");
  });
});

// ---------------------------------------------------------------------------
// Looking, killing within a total, moving to fight, and taking a spell.
// ---------------------------------------------------------------------------

describe("Reinforce", () => {
  function cast(): GameState {
    const state = makeState({
      p1: { hand: ["rf"], mainDeck: ["big", "zap", "d3", "d4", "d5", "d6"], runePool: RICH },
      cards: [as(calm.reinforce, "rf"), unit("big", { cost: { energy: 7, power: {}, anyPower: 0 }, might: 7 }), { ...unit("zap"), type: "spell" }, unit("d3"), unit("d4"), unit("d5"), unit("d6")],
    });
    return take(state, { type: "playSpell", playerId: "p1", cardId: "rf" }).state;
  }
  it("offers only units from the top 5", () => {
    let state = cast();
    for (let i = 0; i < 10 && state.pending === null; i += 1) {
      if (state.chain.length > 0 && state.priority !== null) state = take(state, { type: "passPriority", playerId: state.priority }).state;
    }
    const offered = legalActions(state, "p1").filter((a) => a.type === "decide").flatMap((a) => a.targets ?? []);
    expect(offered).toContain("big");
    expect(offered).not.toContain("zap");
  });
  it("banishes the chosen unit and lets you play it for [5] less; the rest are recycled", () => {
    const done = settle({ state: cast(), events: [] }, naming("big")).state;
    expect(seatOf(done, "p1").banished).toEqual(["big"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d6", "zap", "d3", "d4", "d5"]);
    const poor: GameState = { ...done, players: { ...done.players, p1: { ...seatOf(done, "p1"), runePool: pool({ energy: 2 }) } } };
    const played = settle(take(poor, { type: "playUnitFromHand", playerId: "p1", cardId: "big" })).state;
    expect(played.permanents.big).toBeDefined();
  });
  it("\"Look at\": the five are seen by their controller, not revealed", () => {
    const run = settle({ state: cast(), events: [] }, naming("big"));
    expect(run.events.some((e) => e.type === "cardRevealed")).toBe(false);
    expect(run.events.some((e) => e.type === "cardsSeen" && e.playerId === "p1")).toBe(true);
  });
});

describe("Fox-Fire", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["ff"], runePool: RICH },
      cards: [as(calm.foxFire, "ff"), unit("a", { might: 2 }), unit("b", { might: 2 }), unit("c", { might: 3 })],
      permanents: [
        { cardId: "a", controller: "p2", location: NORTH },
        { cardId: "b", controller: "p2", location: NORTH },
        { cardId: "c", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
  }
  const pick = (ids: string[]) => (options: Action[]) =>
    options.find((a) => a.type === "decide" && [...(a.targets ?? [])].sort().join() === [...ids].sort().join());
  it("kills any number of units at a battlefield with total Might 4 or less", () => {
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "ff", targets: ["bf-north"] }), pick(["a", "b"])).state;
    expect(done.permanents.a).toBeUndefined();
    expect(done.permanents.b).toBeUndefined();
    expect(done.permanents.c).toBeDefined();
  });
  it("never offers a set over the total", () => {
    let state = take(board(), { type: "playSpell", playerId: "p1", cardId: "ff", targets: ["bf-north"] }).state;
    for (let i = 0; i < 10 && state.pending === null; i += 1) {
      if (state.chain.length > 0 && state.priority !== null) state = take(state, { type: "passPriority", playerId: state.priority }).state;
    }
    const sets = legalActions(state, "p1").filter((a) => a.type === "decide").map((a) => [...(a.targets ?? [])].sort().join());
    expect(sets).toContain("a,b");
    expect(sets).not.toContain("a,c");
    expect(sets).not.toContain("a,b,c");
  });
});

describe("Dragon's Rage", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["dr"], runePool: RICH },
      cards: [as(calm.dragonsRage, "dr"), unit("x", { might: 3 }), unit("y", { might: 2 }), unit("z", { might: 2 })],
      permanents: [
        { cardId: "x", controller: "p2" },
        { cardId: "y", controller: "p2", location: NORTH },
        { cardId: "z", controller: "p2" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
  }
  it("moves an enemy unit, then it and another enemy unit there deal their Might to each other", () => {
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "dr", targets: ["x", "bf-north"] }), naming("y")).state;
    expect(done.permanents.x?.location).toEqual(NORTH);
    expect(done.permanents.y).toBeUndefined();
    expect(done.permanents.x?.damage).toBe(2);
  });
  it("(erratad) the second unit is chosen after the move, from those at the destination", () => {
    let state = take(board(), { type: "playSpell", playerId: "p1", cardId: "dr", targets: ["x", "bf-north"] }).state;
    for (let i = 0; i < 10 && state.pending === null; i += 1) {
      if (state.chain.length > 0 && state.priority !== null) state = take(state, { type: "passPriority", playerId: state.priority }).state;
    }
    expect(state.permanents.x?.location).toEqual(NORTH);
    const offered = legalActions(state, "p1").filter((a) => a.type === "decide").flatMap((a) => a.targets ?? []);
    expect(offered).toEqual(["y"]);
  });
});

describe("Mystic Reversal", () => {
  function board(): GameState {
    const zap: CardInstance = {
      ...unit("zap"),
      type: "spell",
      abilities: [{ kind: "activated", timing: "default", costs: [], targeting: { filters: [{ type: "unit", controller: "enemy" }] }, effect: { op: "kill", targetIndex: 0 } }],
    };
    const base = makeState({
      p1: { hand: ["mr"], runePool: RICH },
      cards: [as(calm.mysticReversal, "mr"), zap, unit("mine"), unit("theirs")],
      permanents: [{ cardId: "mine" }, { cardId: "theirs", controller: "p2" }],
    });
    return { ...base, chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets: ["mine"] }], priority: "p1" };
  }
  it("takes control of a spell and may make new choices for it", () => {
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "mr", targets: ["zap"] }), naming("theirs")).state;
    expect(done.permanents.mine).toBeDefined();
    expect(done.permanents.theirs).toBeUndefined();
  });
  // Kept, the old target is now a *friendly* unit to the new controller, so
  // the "enemy unit" choice is illegal on resolution (R359.3) and nothing dies.
  it("keeping the old choice is allowed, and leaves the spell nothing legal to hit", () => {
    const keep = (options: Action[]) => options.find((a) => a.type === "decide" && !(a.targets ?? []).includes("theirs"));
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "mr", targets: ["zap"] }), keep).state;
    expect(done.chain).toHaveLength(0);
    expect(done.permanents.mine).toBeDefined();
    expect(done.permanents.theirs).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// The Origins starter decks (OGS).
// ---------------------------------------------------------------------------

describe("Zephyr Sage", () => {
  it("is a 6-Might unit with [Shield]", () => {
    const state = makeState({
      cards: [as(calm.zephyrSage, "zs")],
      permanents: [{ cardId: "zs", location: NORTH, designation: "defender" }],
      battlefields: ["bf-north"],
    });
    expect(mightOf(state, "zs")).toBe(7);
  });
});

describe("Yi, Meditative", () => {
  const at = (runes: number) =>
    makeState({
      p1: { runes: Array.from({ length: runes }, (_, i) => `r${i}`) },
      cards: [as(calm.yiMeditative, "yi")],
      permanents: [{ cardId: "yi" }],
    });
  it("has +4 Might while you have 8+ runes", () => {
    expect(mightOf(at(7), "yi")).toBe(4);
    expect(mightOf(at(8), "yi")).toBe(8);
  });
});

describe("Highlander", () => {
  it("the next time the chosen unit would die this turn, it is healed, exhausted and recalled instead; only the next", () => {
    const slay = (id: string): CardInstance => ({
      ...unit(id, { type: "spell" }),
      abilities: [{ kind: "activated", timing: "reaction", costs: [], targeting: { filters: [{ type: "unit" }] }, effect: kill(0) }],
    });
    const state = makeState({
      p1: { hand: ["hl", "k1", "k2"], runePool: RICH },
      cards: [as(calm.highlander, "hl"), slay("k1"), slay("k2"), unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const shielded = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "hl", targets: ["ally"] })).state;
    const hurt: GameState = { ...shielded, permanents: { ...shielded.permanents, ally: { ...shielded.permanents.ally!, damage: 1 } } };
    const once = settle(take(hurt, { type: "playSpell", playerId: "p1", cardId: "k1", targets: ["ally"] })).state;
    expect(once.permanents.ally?.location).toEqual({ kind: "base", player: "p1" });
    expect(once.permanents.ally?.exhausted).toBe(true);
    expect(once.permanents.ally?.damage).toBe(0);
    const twice = settle(take(once, { type: "playSpell", playerId: "p1", cardId: "k2", targets: ["ally"] })).state;
    expect(twice.permanents.ally).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("what this file covers", () => {
  it("matches its entry in the collection ledger", () => {
    expect([...EXERCISED].sort()).toEqual([...COLLECTION_TARGETED["calm-ogn"]!].sort());
  });
});
