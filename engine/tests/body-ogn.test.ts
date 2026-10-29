import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, buff, dealDamage, kill, ready } from "../src/builders.js";
import { totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { replaceDamage } from "../src/replacements.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as body from "../src/decks/body-ogn.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { body: 9 }, universalPower: 9 });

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
const exactly = (...ids: CardId[]) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.length === ids.length && ids.every((id) => a.targets?.includes(id)));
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
const activate = (state: GameState, sourceId: string, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex: 0, ...extra });
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
/** Gives each named permanent a buff, as if one had been placed (R426). */
const withBuffs = (state: GameState, ...ids: string[]): GameState => ({
  ...state,
  permanents: Object.fromEntries(
    Object.entries(state.permanents).map(([id, p]) => [id, ids.includes(id) ? { ...p, buffed: true as const } : p]),
  ),
});
const damageTo = (events: GameEvent[], id: string, amount: number) =>
  events.some((e) => e.type === "damageDealt" && e.cardId === id && e.amount === amount);
/** p1 moves `mover` from base to bf-north, which p2 holds with `foes` there. */
function attack(cards: CardInstance[], mover: string, foes: { cardId: string; exhausted?: boolean; damage?: number }[], prefer?: (o: Action[]) => Action | undefined) {
  const state = makeState({
    p1: { mainDeck: ["d1", "d2"] },
    p2: { mainDeck: ["e1", "e2"] },
    cards: [...cards, unit("d1"), unit("d2"), unit("e1"), unit("e2")],
    permanents: [{ cardId: mover }, ...foes.map((f) => ({ ...f, controller: "p2" as const, location: NORTH }))],
    battlefields: [["bf-north", "p2"]],
  });
  return settle(take(state, { type: "standardMove", playerId: "p1", cardId: mover, destination: NORTH }), prefer);
}

// ---------------------------------------------------------------------------
// Vanilla and keyword units.
// ---------------------------------------------------------------------------

describe("vanilla and keyword units", () => {
  it("Mountain Drake is a 10-Might Dragon; Pakaa Cub has [Hidden]", () => {
    const state = makeState({ cards: [as(body.mountainDrake, "md"), as(body.pakaaCub, "pc")], permanents: [{ cardId: "md" }, { cardId: "pc" }] });
    expect(mightOf(state, "md")).toBe(10);
    expect(keywordsOf(state, "pc")).toContain("hidden");
  });
  it("Yi, Honed has [Ganking] and enters ready", () => {
    const state = makeState({ p1: { hand: ["yi"], runePool: RICH }, cards: [as(body.yiHoned, "yi")] });
    const done = settle(playUnit(state, "yi")).state;
    expect(done.permanents.yi?.exhausted).toBe(false);
    expect(keywordsOf(done, "yi")).toContain("ganking");
  });
});

describe("Deadbloom Predator", () => {
  const board = (hand: string, foeThere: boolean) =>
    makeState({
      p1: { hand: [hand], runePool: RICH },
      cards: [as(body.deadbloomPredator, "dp"), unit("plain"), unit("foe")],
      permanents: foeThere ? [{ cardId: "foe", controller: "p2", location: NORTH }] : [],
      battlefields: [["bf-north", "p2"]],
    });
  it("may be played to an occupied enemy battlefield, and has [Deflect]", () => {
    const state = board("dp", true);
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "dp", destination: NORTH }).ok).toBe(true);
    expect(applyAction(board("plain", true), { type: "playUnitFromHand", playerId: "p1", cardId: "plain", destination: NORTH }).ok).toBe(false);
  });
  it("not to an enemy battlefield nobody occupies", () => {
    expect(applyAction(board("dp", false), { type: "playUnitFromHand", playerId: "p1", cardId: "dp", destination: NORTH }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Buffs.
// ---------------------------------------------------------------------------

describe("Bilgewater Bully", () => {
  it("has [Ganking] only while buffed", () => {
    const state = makeState({ cards: [as(body.bilgewaterBully, "bb")], permanents: [{ cardId: "bb" }] });
    expect(keywordsOf(state, "bb")).not.toContain("ganking");
    expect(keywordsOf(withBuffs(state, "bb"), "bb")).toContain("ganking");
  });
});

describe("Lee Sin, Centered", () => {
  it("other buffed friendly units at his battlefield have +2 Might", () => {
    const state = withBuffs(
      makeState({
        cards: [as(body.leeSinCentered, "lee"), unit("near", { might: 2 }), unit("plain", { might: 2 }), unit("far", { might: 2 })],
        permanents: [{ cardId: "lee", location: NORTH }, { cardId: "near", location: NORTH }, { cardId: "plain", location: NORTH }, { cardId: "far" }],
        battlefields: [["bf-north", "p1"]],
      }),
      "near",
      "far",
    );
    expect(mightOf(state, "near")).toBe(5);
    expect(mightOf(state, "plain")).toBe(2);
    expect(mightOf(state, "far")).toBe(3);
    expect(keywordsOf(state, "lee")).toContain("accelerate");
  });
});

describe("Cithria of Cloudfield", () => {
  it("buffs herself when you play another unit, not when she is played", () => {
    const state = makeState({ p1: { hand: ["cith", "plain"], runePool: RICH }, cards: [as(body.cithriaOfCloudfield, "cith"), unit("plain")] });
    const first = settle(playUnit(state, "cith")).state;
    expect(first.permanents.cith?.buffed).not.toBe(true);
    const second = settle(playUnit(first, "plain")).state;
    expect(second.permanents.cith?.buffed).toBe(true);
  });
});

describe("Kinkou Monk", () => {
  it("buffs up to two other friendly units", () => {
    const state = makeState({
      p1: { hand: ["km"], runePool: RICH },
      cards: [as(body.kinkouMonk, "km"), unit("a"), unit("b"), unit("c")],
      permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }],
    });
    const done = settle(playUnit(state, "km"), (o) => naming("a")(o) ?? naming("b")(o)).state;
    expect(done.permanents.a?.buffed).toBe(true);
    expect(done.permanents.b?.buffed).toBe(true);
    expect(done.permanents.c?.buffed).not.toBe(true);
    expect(done.permanents.km?.buffed).not.toBe(true);
  });
});

describe("Wildclaw Shaman", () => {
  it("may spend a buff to buff and ready itself", () => {
    const state = withBuffs(
      makeState({ p1: { hand: ["ws"], runePool: RICH }, cards: [as(body.wildclawShaman, "ws"), unit("ally")], permanents: [{ cardId: "ally" }] }),
      "ally",
    );
    const done = settle(playUnit(state, "ws"), (o) => yes(o) ?? naming("ally")(o)).state;
    expect(done.permanents.ally?.buffed).not.toBe(true);
    expect(done.permanents.ws?.buffed).toBe(true);
    expect(done.permanents.ws?.exhausted).toBe(false);
  });
});

describe("Kraken Hunter", () => {
  const board = () =>
    withBuffs(
      makeState({
        p1: { hand: ["kh"], runePool: pool({ energy: 3 }) },
        cards: [as(body.krakenHunter, "kh"), unit("a"), unit("b")],
        permanents: [{ cardId: "a" }, { cardId: "b" }],
      }),
      "a",
      "b",
    );
  it("each buff spent as it is played takes [Body] off its cost", () => {
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "kh", costChoices: [[]] }).ok).toBe(false);
    expect(applyAction(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "kh", costChoices: [["a"]] }).ok).toBe(false);
    const done = settle(playUnit(board(), "kh", { costChoices: [["a", "b"]] })).state;
    expect(done.permanents.kh).toBeDefined();
    expect(done.permanents.a?.buffed).not.toBe(true);
    expect(done.permanents.b?.buffed).not.toBe(true);
  });
  it("has [Accelerate] and [Assault]", () => {
    const state = makeState({ cards: [as(body.krakenHunter, "kh")], permanents: [{ cardId: "kh", designation: "attacker", location: NORTH }], battlefields: ["bf-north"] });
    expect(keywordsOf(state, "kh")).toEqual(expect.arrayContaining(["accelerate", "assault"]));
    expect(mightOf(state, "kh")).toBe(6);
  });
});

describe("Arena Bar", () => {
  it("exhaust: buffs an exhausted friendly unit", () => {
    const state = makeState({ cards: [as(body.arenaBar, "bar"), unit("tired")], permanents: [{ cardId: "bar" }, { cardId: "tired", exhausted: true }] });
    const done = settle(activate(state, "bar", { targets: ["tired"] })).state;
    expect(done.permanents.tired?.buffed).toBe(true);
    expect(done.permanents.bar?.exhausted).toBe(true);
  });
});

describe("Mistfall", () => {
  it("when you buff a friendly unit, you may pay [Body] and exhaust it to ready that unit", () => {
    const state = makeState({
      p1: { hand: ["pump"], runePool: pool({ power: { body: 1 } }) },
      cards: [as(body.mistfall, "mf"), spellDoing("pump", buff(0), [{ type: "unit" }]), unit("tired")],
      permanents: [{ cardId: "mf" }, { cardId: "tired", exhausted: true }],
    });
    const done = settle(play(state, "pump", { targets: ["tired"] }), yes).state;
    expect(done.permanents.tired?.buffed).toBe(true);
    expect(done.permanents.tired?.exhausted).toBe(false);
    expect(done.permanents.mf?.exhausted).toBe(true);
  });
});

describe("Overt Operation", () => {
  it("chosen units spend their buff to ready, then every friendly unit is buffed", () => {
    const state = withBuffs(
      makeState({
        p1: { hand: ["oo"], runePool: RICH },
        cards: [as(body.overtOperation, "oo"), unit("a"), unit("b"), unit("c")],
        permanents: [{ cardId: "a", exhausted: true }, { cardId: "b", exhausted: true }, { cardId: "c", exhausted: true }],
      }),
      "a",
      "b",
    );
    const done = settle(play(state, "oo"), exactly("a")).state;
    expect(done.permanents.a?.exhausted).toBe(false);
    expect(done.permanents.b?.exhausted).toBe(true);
    expect(done.permanents.c?.exhausted).toBe(true);
    expect(["a", "b", "c"].every((id) => done.permanents[id]?.buffed === true)).toBe(true);
  });
});

describe("Wallop", () => {
  const board = () =>
    withBuffs(
      makeState({ p1: { hand: ["wal"] }, cards: [as(body.wallop, "wal"), unit("ally"), unit("tired")], permanents: [{ cardId: "ally" }, { cardId: "tired", exhausted: true }] }),
      "ally",
    );
  it("spending a buff ignores its cost; it readies a unit", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "wal", targets: ["tired"] }).ok).toBe(false);
    const done = settle(play(board(), "wal", { targets: ["tired"], payOptional: true, costChoices: [["ally"]] })).state;
    expect(done.permanents.tired?.exhausted).toBe(false);
    expect(done.permanents.ally?.buffed).not.toBe(true);
  });
});

describe("Udyr, Wildman", () => {
  const board = () =>
    withBuffs(
      makeState({
        p1: { mainDeck: ["d1"] },
        cards: [as(body.udyrWildman, "udyr"), unit("foe", { might: 9 }), unit("d1")],
        permanents: [{ cardId: "udyr", location: NORTH, exhausted: true }, { cardId: "foe", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
      "udyr",
    );
  it("spend my buff: each mode once a turn", () => {
    let state = settle(activate(board(), "udyr", { mode: 0, targets: ["foe"] })).state;
    expect(state.permanents.foe?.damage).toBe(2);
    expect(state.permanents.udyr?.buffed).not.toBe(true);
    // Without a buff the cost cannot be paid.
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "udyr", abilityIndex: 0, mode: 2 }).ok).toBe(false);
    state = withBuffs(state, "udyr");
    // The damage arm has been chosen this turn.
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "udyr", abilityIndex: 0, mode: 0, targets: ["foe"] }).ok).toBe(false);
    state = settle(activate(state, "udyr", { mode: 1, targets: ["foe"] })).state;
    expect(state.permanents.foe?.stunned).toBe(true);
    state = settle(activate(withBuffs(state, "udyr"), "udyr", { mode: 2 })).state;
    expect(state.permanents.udyr?.exhausted).toBe(false);
    state = settle(activate(withBuffs(state, "udyr"), "udyr", { mode: 3 })).state;
    expect(keywordsOf(state, "udyr")).toContain("ganking");
  });
});

// ---------------------------------------------------------------------------
// Fights.
// ---------------------------------------------------------------------------

describe("Challenge and Gentlemen's Duel", () => {
  const board = (card: CardInstance, id: string, mine: number, theirs: number) =>
    makeState({
      p1: { hand: [id], runePool: RICH },
      cards: [as(card, id), unit("mine", { might: mine }), unit("foe", { might: theirs })],
      permanents: [{ cardId: "mine" }, { cardId: "foe", controller: "p2" }],
    });
  it("Challenge: a friendly and an enemy unit deal their Mights to each other", () => {
    const done = settle(play(board(body.challenge, "ch", 5, 3), "ch", { targets: ["mine", "foe"] })).state;
    expect(done.permanents.mine?.damage).toBe(3);
    expect(done.permanents.foe).toBeUndefined();
  });
  it("Gentlemen's Duel: +3 to the friendly unit first, then the trade", () => {
    const done = settle(play(board(body.gentlemensDuel, "gd", 2, 4), "gd", { targets: ["mine", "foe"] })).state;
    expect(done.permanents.mine?.damage).toBe(4);
    expect(done.permanents.foe).toBeUndefined();
  });
});

describe("Carnivorous Snapvine", () => {
  it("trades Mights with an enemy unit at a battlefield when played", () => {
    const state = makeState({
      p1: { hand: ["snap"], runePool: RICH },
      cards: [as(body.carnivorousSnapvine, "snap"), unit("foe", { might: 4 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(playUnit(state, "snap"), naming("foe")).state;
    expect(done.permanents.snap?.damage).toBe(4);
    expect(done.permanents.foe).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Attacks.
// ---------------------------------------------------------------------------

describe("attack triggers", () => {
  it("Anivia, Primal deals 3 to all enemy units here when she attacks", () => {
    const { events } = attack([as(body.aniviaPrimal, "ani"), unit("f1", { might: 9 }), unit("f2", { might: 9 })], "ani", [{ cardId: "f1" }, { cardId: "f2" }]);
    expect(damageTo(events, "f1", 3)).toBe(true);
    expect(damageTo(events, "f2", 3)).toBe(true);
  });
  it("Crackshot Corsair deals 1 to an enemy unit here", () => {
    const { events } = attack([as(body.crackshotCorsair, "cc"), unit("f1", { might: 9 }), unit("f2", { might: 9 })], "cc", [{ cardId: "f1" }, { cardId: "f2" }], naming("f2"));
    expect(damageTo(events, "f2", 1)).toBe(true);
    expect(damageTo(events, "f1", 1)).toBe(false);
  });
  it("Dune Drake gets +2 this turn only if a ready enemy unit is here", () => {
    const pumped = (exhausted: boolean) =>
      attack([as(body.duneDrake, "dd"), unit("f1", { might: 9 })], "dd", [{ cardId: "f1", exhausted }]).events.some(
        (e) => e.type === "mightModified" && e.cardId === "dd" && e.amount === 2,
      );
    expect(pumped(false)).toBe(true);
    expect(pumped(true)).toBe(false);
  });
  it("Warwick, Hunter kills all damaged enemy units here when he attacks", () => {
    const { events, state } = attack([as(body.warwickHunter, "ww"), unit("hurt", { might: 9 }), unit("whole", { might: 9 })], "ww", [{ cardId: "hurt", damage: 1 }, { cardId: "whole" }]);
    expect(events.some((e) => e.type === "unitKilled" && e.cardId === "hurt")).toBe(true);
    expect(state.permanents.whole).toBeDefined();
  });
  it("Warwick, Hunter enters ready", () => {
    const state = makeState({ p1: { hand: ["ww"], runePool: RICH }, cards: [as(body.warwickHunter, "ww")] });
    expect(settle(playUnit(state, "ww")).state.permanents.ww?.exhausted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Damage spells.
// ---------------------------------------------------------------------------

describe("Cannon Barrage", () => {
  it("deals 2 to all enemy units in combat, and no others", () => {
    const state = makeState({
      p1: { hand: ["cb"], runePool: RICH },
      cards: [as(body.cannonBarrage, "cb"), unit("fighting", { might: 9 }), unit("idle", { might: 9 }), unit("ally", { might: 9 })],
      permanents: [
        { cardId: "fighting", controller: "p2", location: NORTH, designation: "defender" },
        { cardId: "ally", location: NORTH, designation: "attacker" },
        { cardId: "idle", controller: "p2", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(play(state, "cb")).state;
    expect(done.permanents.fighting?.damage).toBe(2);
    expect(done.permanents.idle?.damage).toBe(0);
    expect(done.permanents.ally?.damage).toBe(0);
  });
});

describe("Flurry of Blades", () => {
  it("deals 1 to all units at battlefields", () => {
    const state = makeState({
      p1: { hand: ["fb"], runePool: RICH },
      cards: [as(body.flurryOfBlades, "fb"), unit("foe", { might: 9 }), unit("ally", { might: 9 }), unit("home", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, { cardId: "ally", location: NORTH }, { cardId: "home" }],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "fb")).state;
    expect(done.permanents.foe?.damage).toBe(1);
    expect(done.permanents.ally?.damage).toBe(1);
    expect(done.permanents.home?.damage).toBe(0);
  });
});

describe("Unyielding Spirit", () => {
  it("prevents all spell and ability damage this turn", () => {
    const state = makeState({
      p1: { hand: ["us", "zap"], runePool: RICH },
      cards: [as(body.unyieldingSpirit, "us"), spellDoing("zap", dealDamage(3), [{ type: "unit" }]), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const shielded = settle(play(state, "us")).state;
    expect(settle(play(shielded, "zap", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(0);
  });
});

describe("Primal Strength", () => {
  it("gives a unit +7 Might this turn", () => {
    const state = makeState({ p1: { hand: ["ps"], runePool: RICH }, cards: [as(body.primalStrength, "ps"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] });
    expect(mightOf(settle(play(state, "ps", { targets: ["ally"] })).state, "ally")).toBe(9);
  });
});

// ---------------------------------------------------------------------------
// Runes and cards.
// ---------------------------------------------------------------------------

describe("channelling spells", () => {
  const board = (card: CardInstance, id: string, runes: string[]) =>
    makeState({
      p1: { hand: [id], mainDeck: ["d1"], runeDeck: runes, runePool: RICH },
      cards: [as(card, id), unit("d1"), ...runes.map((r) => runeCard(r, "body"))],
    });
  it("Catalyst of Aeons channels 2 exhausted; short of 2, it also draws 1", () => {
    const full = settle(play(board(body.catalystOfAeons, "cat", ["r1", "r2"]), "cat")).state;
    expect(seatOf(full, "p1").runes).toEqual(["r1", "r2"]);
    expect(full.runes.r1?.exhausted).toBe(true);
    expect(seatOf(full, "p1").hand).toEqual([]);
    const short = settle(play(board(body.catalystOfAeons, "cat", ["r1"]), "cat")).state;
    expect(seatOf(short, "p1").hand).toEqual(["d1"]);
  });
  it("Mobilize channels 1 exhausted, or draws 1 if it can't", () => {
    const full = settle(play(board(body.mobilize, "mob", ["r1"]), "mob")).state;
    expect(seatOf(full, "p1").runes).toEqual(["r1"]);
    expect(full.runes.r1?.exhausted).toBe(true);
    const empty = settle(play(board(body.mobilize, "mob", []), "mob")).state;
    expect(seatOf(empty, "p1").hand).toEqual(["d1"]);
  });
  it("Stormclaw Ursine has [Tank] and channels 1 rune exhausted when played", () => {
    const done = settle(playUnit(board(body.stormclawUrsine, "su", ["r1"]), "su")).state;
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
    expect(keywordsOf(done, "su")).toContain("tank");
  });
});

describe("Qiyana, Victorious", () => {
  const conquer = (mode: string) => {
    const state = makeState({
      p1: { mainDeck: ["d1"], runeDeck: ["r1"] },
      cards: [as(body.qiyanaVictorious, "qi"), unit("d1"), runeCard("r1", "body")],
      permanents: [{ cardId: "qi" }],
      battlefields: ["bf-north"],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "qi", destination: NORTH }), naming(mode)).state;
  };
  it("when she conquers: draw 1", () => expect(seatOf(conquer("0"), "p1").hand).toEqual(["d1"]));
  it("or channel 1 rune exhausted", () => {
    const done = conquer("1");
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(done.runes.r1?.exhausted).toBe(true);
    expect(keywordsOf(done, "qi")).toContain("deflect");
  });
});

describe("Confront", () => {
  it("units you play this turn enter ready; draw 1", () => {
    const state = makeState({
      p1: { hand: ["con", "u1", "u2"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(body.confront, "con"), unit("u1"), unit("u2"), unit("d1")],
    });
    const after = settle(play(state, "con")).state;
    expect(seatOf(after, "p1").hand).toEqual(["u1", "u2", "d1"]);
    const one = settle(playUnit(after, "u1")).state;
    const two = settle(playUnit(one, "u2")).state;
    expect(two.permanents.u1?.exhausted).toBe(false);
    expect(two.permanents.u2?.exhausted).toBe(false);
  });
});

describe("Spoils of War", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sow", "slay"], mainDeck: ["d1", "d2"], runePool: pool({ energy: 2, power: { body: 1 } }) },
      cards: [as(body.spoilsOfWar, "sow"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("foe"), unit("mine"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "foe", controller: "p2" }, { cardId: "mine" }],
    });
  it("costs [2] less once an enemy unit has died this turn; draws 2", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "sow" }).ok).toBe(false);
    const ownDied = settle(play(board(), "slay", { targets: ["mine"] })).state;
    expect(applyAction(ownDied, { type: "playSpell", playerId: "p1", cardId: "sow" }).ok).toBe(false);
    const enemyDied = settle(play(board(), "slay", { targets: ["foe"] })).state;
    const done = settle(play(enemyDied, "sow")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
  });
});

// ---------------------------------------------------------------------------
// Gear and auras.
// ---------------------------------------------------------------------------

describe("Herald of Scales", () => {
  it("your Dragons cost [2] less, to a minimum of [1]; others are untouched", () => {
    const state = makeState({
      p1: { hand: ["big", "small", "plain"] },
      p2: { hand: ["theirs"] },
      cards: [
        as(body.heraldOfScales, "hs"),
        unit("big", { tags: ["Dragon"], cost: { energy: 5, power: {}, anyPower: 0 } }),
        unit("small", { tags: ["Dragon"], cost: { energy: 2, power: {}, anyPower: 0 } }),
        unit("plain", { cost: { energy: 5, power: {}, anyPower: 0 } }),
        unit("theirs", { tags: ["Dragon"], cost: { energy: 5, power: {}, anyPower: 0 } }),
      ],
      permanents: [{ cardId: "hs" }],
    });
    expect(totalCostOf(state, "p1", "big").energy).toBe(3);
    expect(totalCostOf(state, "p1", "small").energy).toBe(1);
    expect(totalCostOf(state, "p1", "plain").energy).toBe(5);
    expect(totalCostOf(state, "p2", "theirs").energy).toBe(5);
  });
});

describe("Pirate's Haven", () => {
  it("when you ready a friendly unit, it gets +1 Might this turn", () => {
    const state = makeState({
      p1: { hand: ["rouse"] },
      cards: [as(body.piratesHaven, "ph"), spellDoing("rouse", ready(0), [{ type: "unit" }]), unit("ally", { might: 2 }), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ph" }, { cardId: "ally", exhausted: true }, { cardId: "foe", controller: "p2", exhausted: true }],
    });
    const done = settle(play(state, "rouse", { targets: ["ally"] })).state;
    expect(mightOf(done, "ally")).toBe(3);
  });
  it("the Awaken Phase's readying counts too (R415.3.a)", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(body.piratesHaven, "ph"), unit("ally", { might: 2 }), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "ph" }, { cardId: "ally", exhausted: true }],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(done.turn.player).toBe("p1");
    expect(mightOf(done, "ally")).toBe(3);
  });
});

describe("Dazzling Aurora", () => {
  const board = (battlefields: [string, "p1"][]) =>
    makeState({
      p1: { mainDeck: ["s1", "g1", "u1", "d4"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [
        as(body.dazzlingAurora, "da"),
        unit("s1", { type: "spell" }),
        gearCard("g1"),
        unit("u1", { might: 3, cost: { energy: 9, power: {}, anyPower: 0 } }),
        unit("d4"),
        unit("e1"),
        unit("e2"),
        unit("guard"),
      ],
      // A unit holds bf-north, or the cleanup takes control of it away.
      permanents: [{ cardId: "da" }, { cardId: "guard", location: battlefields.length > 0 ? NORTH : BASE }],
      battlefields,
    });
  it("at the end of your turn: reveals to a unit, plays it free, recycles the rest", () => {
    const done = settle(take(board([]), { type: "endTurn", playerId: "p1" })).state;
    expect(done.permanents.u1?.location).toEqual(BASE);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d4", "s1", "g1"]);
  });
  it("the unit may be played to a battlefield you control", () => {
    const done = settle(take(board([["bf-north", "p1"]]), { type: "endTurn", playerId: "p1" }), naming("bf-north")).state;
    expect(done.permanents.u1?.location).toEqual(NORTH);
  });
  it("(Origins errata) \"until you reveal a unit and banish it\": banished, then played from Banishment", () => {
    const run = settle(take(board([]), { type: "endTurn", playerId: "p1" }));
    const banishedAt = run.events.findIndex((e) => e.type === "banished" && e.cardId === "u1");
    const playedAt = run.events.findIndex((e) => e.type === "unitPlayed" && e.cardId === "u1");
    expect(banishedAt).toBeGreaterThanOrEqual(0);
    expect(playedAt).toBeGreaterThan(banishedAt);
    expect(run.state.permanents.u1?.location).toEqual(BASE);
    expect(seatOf(run.state, "p1").banished).not.toContain("u1");
  });
});

// ---------------------------------------------------------------------------
// Review: the edges of each card's wording ("may", "up to", who, where).
// ---------------------------------------------------------------------------

describe("review: optional, bounded and scoped wording", () => {
  const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
  const bodyPowerLeft = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((sum, b) => sum + (b.power.body ?? 0), 0);

  it("Deadbloom Predator has [Deflect]", () => {
    const state = makeState({ cards: [as(body.deadbloomPredator, "dp")], permanents: [{ cardId: "dp" }] });
    expect(keywordsOf(state, "dp")).toContain("deflect");
  });

  it("Lee Sin, Centered gives nothing while he is in his base", () => {
    const state = withBuffs(
      makeState({ cards: [as(body.leeSinCentered, "lee"), unit("home", { might: 2 })], permanents: [{ cardId: "lee" }, { cardId: "home" }] }),
      "home",
      "lee",
    );
    expect(mightOf(state, "home")).toBe(3);
    // "Other": his own buff is +1 and no more.
    expect(mightOf(state, "lee")).toBe(7);
  });

  it("Kinkou Monk: 'up to two' may be one", () => {
    const state = makeState({
      p1: { hand: ["km"], runePool: RICH },
      cards: [as(body.kinkouMonk, "km"), unit("a"), unit("b")],
      permanents: [{ cardId: "a" }, { cardId: "b" }],
    });
    let picked = 0;
    const done = settle(playUnit(state, "km"), (o) => (picked++ === 0 ? naming("a")(o) : naming("none")(o))).state;
    expect(done.permanents.a?.buffed).toBe(true);
    expect(done.permanents.b?.buffed).not.toBe(true);
  });

  describe("Wildclaw Shaman", () => {
    const board = () =>
      withBuffs(
        makeState({ p1: { hand: ["ws"], runePool: RICH }, cards: [as(body.wildclawShaman, "ws"), unit("ally")], permanents: [{ cardId: "ally" }] }),
        "ally",
      );
    it("declining spends nothing and does nothing", () => {
      const done = settle(playUnit(board(), "ws"), no).state;
      expect(done.permanents.ally?.buffed).toBe(true);
      expect(done.permanents.ws?.buffed).not.toBe(true);
      expect(done.permanents.ws?.exhausted).toBe(true);
    });
    it("with no buff to spend there is nothing to choose, so nothing happens", () => {
      const state = makeState({ p1: { hand: ["ws"], runePool: RICH }, cards: [as(body.wildclawShaman, "ws"), unit("ally")], permanents: [{ cardId: "ally" }] });
      const done = settle(playUnit(state, "ws"), yes).state;
      expect(done.permanents.ws?.buffed).not.toBe(true);
      expect(done.permanents.ws?.exhausted).toBe(true);
    });
    it("R383.3.b.1: the buff is spent as the trigger finalizes, before it resolves", () => {
      // Answer the "may", leaving the trigger on the chain. One buff: no question.
      let step = playUnit(board(), "ws");
      const asked: string[] = [];
      while (step.state.pending !== null) {
        asked.push(step.state.pending.prompt.kind);
        const options = legalActions(step.state, step.state.pending.player).filter((a) => a.type === "decide");
        step = take(step.state, (yes(options) ?? naming("ally")(options))!);
      }
      expect(asked).toEqual(["confirmOptional"]);
      expect(step.state.chain.length).toBe(1);
      expect(step.state.permanents.ally?.buffed).not.toBe(true);
      expect(step.events.some((e) => e.type === "buffSpent" && e.cardId === "ally")).toBe(true);
      expect(step.state.permanents.ws?.buffed).not.toBe(true);
      const done = settle(step);
      expect(done.state.permanents.ws?.buffed).toBe(true);
      expect(done.state.permanents.ws?.exhausted).toBe(false);
    });
    it("with two buffs to spend, the controller says which (R355.10.c.1: chosen as a cost)", () => {
      const base = makeState({
        p1: { hand: ["ws"], runePool: RICH },
        cards: [as(body.wildclawShaman, "ws"), unit("ally"), unit("other")],
        permanents: [{ cardId: "ally" }, { cardId: "other" }],
      });
      let step = playUnit(withBuffs(withBuffs(base, "ally"), "other"), "ws");
      step = take(step.state, yes(legalActions(step.state, "p1"))!);
      expect(step.state.pending?.prompt).toMatchObject({ kind: "chooseCost", does: "spendBuff", count: 1, legal: ["ally", "other"] });
      const done = settle(take(step.state, { type: "decide", playerId: "p1", targets: ["other"] })).state;
      expect(done.permanents.ally?.buffed).toBe(true);
      expect(done.permanents.other?.buffed).not.toBe(true);
      expect(done.permanents.ws?.buffed).toBe(true);
    });
  });

  it("Kraken Hunter: spending more buffs than it has [Body] pips takes nothing off its Energy", () => {
    const board = (energy: number) =>
      withBuffs(
        makeState({
          p1: { hand: ["kh"], runePool: pool({ energy }) },
          cards: [as(body.krakenHunter, "kh"), unit("a"), unit("b"), unit("c")],
          permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }],
        }),
        "a",
        "b",
        "c",
      );
    const all: Action = { type: "playUnitFromHand", playerId: "p1", cardId: "kh", costChoices: [["a", "b", "c"]] };
    expect(applyAction(board(2), all).ok).toBe(false);
    const done = settle(take(board(3), all)).state;
    expect(["a", "b", "c"].some((id) => done.permanents[id]?.buffed === true)).toBe(false);
    expect(done.permanents.kh?.exhausted).toBe(true);
  });

  it("Kraken Hunter: a third buff pays the [Body] of [Accelerate] (mechanic-survey.md)", () => {
    const state = withBuffs(
      makeState({
        p1: { hand: ["kh"], runePool: pool({ energy: 4 }) },
        cards: [as(body.krakenHunter, "kh"), unit("a"), unit("b"), unit("c")],
        permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }],
      }),
      "a",
      "b",
      "c",
    );
    const fast = (ids: string[]): Action => ({ type: "playUnitFromHand", playerId: "p1", cardId: "kh", payOptional: true, costChoices: [ids] });
    expect(applyAction(state, fast(["a", "b"])).ok).toBe(false);
    expect(settle(take(state, fast(["a", "b", "c"]))).state.permanents.kh?.exhausted).toBe(false);
  });

  it("Arena Bar can't choose a ready unit, or an enemy one", () => {
    const state = makeState({
      cards: [as(body.arenaBar, "bar"), unit("fresh"), unit("foe")],
      permanents: [{ cardId: "bar" }, { cardId: "fresh" }, { cardId: "foe", controller: "p2", exhausted: true }],
    });
    const use = (target: string) => applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "bar", abilityIndex: 0, targets: [target] }).ok;
    expect(use("fresh")).toBe(false);
    expect(use("foe")).toBe(false);
  });

  describe("Mistfall", () => {
    const board = (power: number, mistfallExhausted = false) =>
      makeState({
        p1: { hand: ["pump"], runePool: pool({ power: { body: power } }) },
        cards: [as(body.mistfall, "mf"), spellDoing("pump", buff(0), [{ type: "unit" }]), unit("tired")],
        permanents: [{ cardId: "mf", exhausted: mistfallExhausted }, { cardId: "tired", exhausted: true }],
      });
    it("declining pays nothing and readies nothing", () => {
      const done = settle(play(board(1), "pump", { targets: ["tired"] }), no).state;
      expect(done.permanents.tired?.buffed).toBe(true);
      expect(done.permanents.tired?.exhausted).toBe(true);
      expect(done.permanents.mf?.exhausted).toBe(false);
      expect(bodyPowerLeft(done)).toBe(1);
    });
    it("without [Body] to pay, the unit stays exhausted", () => {
      const done = settle(play(board(0), "pump", { targets: ["tired"] }), yes).state;
      expect(done.permanents.tired?.exhausted).toBe(true);
      expect(done.permanents.mf?.exhausted).toBe(false);
    });
    it("an exhausted Mistfall can't pay its own exhaust", () => {
      const done = settle(play(board(1, true), "pump", { targets: ["tired"] }), yes).state;
      expect(done.permanents.tired?.exhausted).toBe(true);
      expect(bodyPowerLeft(done)).toBe(1);
    });
    it("buffing a unit that already has a buff is not buffing it (R426.1.b.1)", () => {
      const done = settle(play(withBuffs(board(1), "tired"), "pump", { targets: ["tired"] }), yes).state;
      expect(done.permanents.tired?.exhausted).toBe(true);
      expect(done.permanents.mf?.exhausted).toBe(false);
    });
  });

  it("Overt Operation: spending no buff still buffs every friendly unit, and no enemy one", () => {
    const state = withBuffs(
      makeState({
        p1: { hand: ["oo"], runePool: RICH },
        cards: [as(body.overtOperation, "oo"), unit("a"), unit("b"), unit("foe")],
        permanents: [{ cardId: "a", exhausted: true }, { cardId: "b", exhausted: true }, { cardId: "foe", controller: "p2" }],
      }),
      "a",
    );
    const done = settle(play(state, "oo"), exactly()).state;
    expect(done.permanents.a?.exhausted).toBe(true);
    expect(done.permanents.a?.buffed).toBe(true);
    expect(done.permanents.b?.buffed).toBe(true);
    expect(done.permanents.foe?.buffed).not.toBe(true);
  });

  it("Wallop paid for in full spends no buff", () => {
    const state = withBuffs(
      makeState({
        p1: { hand: ["wal"], runePool: pool({ energy: 2 }) },
        cards: [as(body.wallop, "wal"), unit("ally"), unit("tired")],
        permanents: [{ cardId: "ally" }, { cardId: "tired", exhausted: true }],
      }),
      "ally",
    );
    const done = settle(play(state, "wal", { targets: ["tired"] })).state;
    expect(done.permanents.tired?.exhausted).toBe(false);
    expect(done.permanents.ally?.buffed).toBe(true);
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(0);
  });

  it("Udyr, Wildman's damage and stun reach only units at a battlefield", () => {
    const state = withBuffs(
      makeState({
        cards: [as(body.udyrWildman, "udyr"), unit("home", { might: 9 })],
        permanents: [{ cardId: "udyr" }, { cardId: "home", controller: "p2" }],
      }),
      "udyr",
    );
    for (const mode of [0, 1]) {
      expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "udyr", abilityIndex: 0, mode, targets: ["home"] }).ok).toBe(false);
    }
  });

  it("Udyr, Wildman may choose each mode again on a later turn", () => {
    const base = withBuffs(
      makeState({
        p1: { mainDeck: ["d1", "d2"] },
        p2: { mainDeck: ["e1", "e2"] },
        cards: [as(body.udyrWildman, "udyr"), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
        permanents: [{ cardId: "udyr" }],
      }),
      "udyr",
    );
    const used = settle(activate(base, "udyr", { mode: 3 })).state;
    const again = { type: "activateAbility", playerId: "p1", sourceId: "udyr", abilityIndex: 0, mode: 3 } as const;
    expect(applyAction(withBuffs(used, "udyr"), again).ok).toBe(false);
    const theirs = settle(take(used, { type: "endTurn", playerId: "p1" })).state;
    // [Ganking] was for that turn only.
    expect(keywordsOf(theirs, "udyr")).not.toContain("ganking");
    const mine = settle(take(theirs, { type: "endTurn", playerId: "p2" })).state;
    expect(mine.turn.player).toBe("p1");
    expect(applyAction(withBuffs(mine, "udyr"), again).ok).toBe(true);
  });

  it("Carnivorous Snapvine can't choose an enemy unit in its base", () => {
    const state = makeState({
      p1: { hand: ["snap"], runePool: RICH },
      cards: [as(body.carnivorousSnapvine, "snap"), unit("foe", { might: 4 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const done = settle(playUnit(state, "snap")).state;
    expect(done.permanents.snap?.damage).toBe(0);
    expect(done.permanents.foe?.damage).toBe(0);
  });

  it("Unyielding Spirit protects both sides, and leaves combat damage alone", () => {
    const state = makeState({
      p1: { hand: ["us", "zap"], runePool: RICH },
      cards: [as(body.unyieldingSpirit, "us"), spellDoing("zap", dealDamage(3), [{ type: "unit" }]), unit("mine", { might: 9 }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "mine" }, { cardId: "foe", controller: "p2" }],
    });
    const shielded = settle(play(state, "us")).state;
    expect(settle(play(shielded, "zap", { targets: ["mine"] })).state.permanents.mine?.damage).toBe(0);
    expect(replaceDamage(shielded, "foe", 3, "spellOrAbility").amount).toBe(0);
    expect(replaceDamage(shielded, "foe", 3, "combat").amount).toBe(3);
  });

  it("Pirate's Haven ignores an enemy unit you ready", () => {
    const state = makeState({
      p1: { hand: ["rouse"] },
      cards: [as(body.piratesHaven, "ph"), spellDoing("rouse", ready(0), [{ type: "unit" }]), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ph" }, { cardId: "foe", controller: "p2", exhausted: true }],
    });
    const done = settle(play(state, "rouse", { targets: ["foe"] })).state;
    expect(done.permanents.foe?.exhausted).toBe(false);
    expect(mightOf(done, "foe")).toBe(2);
  });

  describe("Dazzling Aurora", () => {
    const board = (deck: string[]) =>
      makeState({
        p1: { mainDeck: deck },
        p2: { mainDeck: ["e1", "e2", "e3"] },
        cards: [
          as(body.dazzlingAurora, "da"),
          unit("s1", { type: "spell" }),
          gearCard("g1"),
          unit("u1"),
          unit("e1"),
          unit("e2"),
          unit("e3"),
        ],
        permanents: [{ cardId: "da" }],
      });
    it("with no unit in the deck, every card is revealed and recycled", () => {
      const done = settle(take(board(["s1", "g1"]), { type: "endTurn", playerId: "p1" }));
      expect(done.events.filter((e) => e.type === "cardRevealed").length).toBe(2);
      expect(Object.keys(done.state.permanents)).toEqual(["da"]);
      expect([...seatOf(done.state, "p1").mainDeck].sort()).toEqual(["g1", "s1"]);
    });
    it("does nothing at the end of an opponent's turn", () => {
      const base = board(["s1", "u1"]);
      const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
      const done = settle(take(state, { type: "endTurn", playerId: "p2" }));
      expect(done.events.some((e) => e.type === "cardRevealed")).toBe(false);
      expect(done.state.permanents.u1).toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["body-ogn"] ?? [])].sort());
  });
});
