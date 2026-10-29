import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, discard, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { revealFacedown } from "../src/hidden.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { cannotPlay } from "../src/restrictions.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as fury from "../src/decks/fury-ogn.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { fury: 9 }, universalPower: 9 });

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
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const damageEvents = (events: GameEvent[]) =>
  events.filter((e): e is Extract<GameEvent, { type: "damageDealt" }> => e.type === "damageDealt");

// ---------------------------------------------------------------------------
// Units with keywords only.
// ---------------------------------------------------------------------------

describe("keyword units", () => {
  it("Blazing Scorcher and Legion Rearguard have [Accelerate]: paying it, they enter ready", () => {
    for (const [card, id] of [[fury.blazingScorcher, "bs"], [fury.legionRearguard, "lr"]] as const) {
      const state = makeState({ p1: { hand: [id], runePool: RICH }, cards: [as(card, id)] });
      expect(settle(playUnit(state, id, { payOptional: true })).state.permanents[id]?.exhausted).toBe(false);
      expect(settle(playUnit(state, id)).state.permanents[id]?.exhausted).toBe(true);
    }
  });
  it("Pouty Poro has [Deflect]", () => {
    const state = makeState({ cards: [as(fury.poutyPoro, "pp")], permanents: [{ cardId: "pp" }] });
    expect(keywordsOf(state, "pp")).toContain("deflect");
  });
});

// ---------------------------------------------------------------------------
// Board abilities.
// ---------------------------------------------------------------------------

describe("Captain Farron", () => {
  it("other friendly units here have [Assault] (+1 Might while attacking)", () => {
    const state = makeState({
      cards: [as(fury.captainFarron, "cf"), unit("ally", { might: 3 }), unit("away", { might: 3 })],
      permanents: [
        { cardId: "cf", location: NORTH },
        { cardId: "ally", location: NORTH, designation: "attacker" },
        { cardId: "away", location: SOUTH, designation: "attacker" },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    expect(keywordsOf(state, "ally")).toContain("assault");
    expect(mightOf(state, "ally")).toBe(4);
    expect(mightOf(state, "away")).toBe(3);
    expect(keywordsOf(state, "cf")).not.toContain("assault");
  });
});

describe("Magma Wurm", () => {
  it("other friendly units enter ready", () => {
    const state = makeState({
      p1: { hand: ["mw", "plain"], runePool: RICH },
      cards: [as(fury.magmaWurm, "mw"), unit("plain")],
    });
    const wurm = settle(playUnit(state, "mw")).state;
    expect(wurm.permanents.mw?.exhausted).toBe(true);
    expect(settle(playUnit(wurm, "plain")).state.permanents.plain?.exhausted).toBe(false);
  });
});

describe("Noxus Saboteur", () => {
  it("an opponent's facedown card here can't be revealed", () => {
    const board = (saboteurAt: Location) =>
      makeState({
        cards: [as(fury.noxusSaboteur, "ns"), unit("secret", { keywords: ["hidden"] })],
        permanents: [{ cardId: "ns", location: saboteurAt }],
        battlefields: [["bf-north", "p2"], "bf-south"],
      });
    expect(revealFacedown(board(NORTH), "secret", "bf-north", "p2").events).toEqual([]);
    expect(revealFacedown(board(SOUTH), "secret", "bf-north", "p2").events).toHaveLength(1);
  });
});

describe("Raging Soul", () => {
  it("has [Assault] and [Ganking] once you've discarded a card this turn", () => {
    const state = makeState({
      p1: { hand: ["dump", "junk"] },
      cards: [as(fury.ragingSoul, "rs"), spellDoing("dump", discard(1)), unit("junk")],
      permanents: [{ cardId: "rs" }],
    });
    expect(keywordsOf(state, "rs")).not.toContain("ganking");
    const done = settle(play(state, "dump")).state;
    expect(keywordsOf(done, "rs")).toContain("assault");
    expect(keywordsOf(done, "rs")).toContain("ganking");
  });
});

describe("discards paid as costs", () => {
  it("count for Raging Soul, and set off Flame Chompers", () => {
    const state = makeState({
      p1: { hand: ["bb", "fc"], runePool: pool({ energy: 4, power: { fury: 1 } }) },
      cards: [as(fury.brazenBuccaneer, "bb"), as(fury.flameChompers, "fc"), as(fury.ragingSoul, "rs")],
      permanents: [{ cardId: "rs" }],
    });
    const done = settle(playUnit(state, "bb", { payOptional: true, costChoices: [["fc"]] }), (o) => yes(o) ?? naming("fc")(o)).state;
    expect(keywordsOf(done, "rs")).toContain("ganking");
    expect(done.permanents.fc).toBeDefined();
  });
});

describe("Brazen Buccaneer", () => {
  it("discarding 1 as an additional cost reduces its cost by [2]", () => {
    const state = makeState({
      p1: { hand: ["bb", "junk"], runePool: pool({ energy: 4 }) },
      cards: [as(fury.brazenBuccaneer, "bb"), unit("junk")],
    });
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "bb" }).ok).toBe(false);
    const done = settle(playUnit(state, "bb", { payOptional: true, costChoices: [["junk"]] })).state;
    expect(done.permanents.bb).toBeDefined();
    expect(seatOf(done, "p1").trash).toEqual(["junk"]);
  });
});

// ---------------------------------------------------------------------------
// Play effects.
// ---------------------------------------------------------------------------

describe("Brynhir Thundersong", () => {
  it("when played, opponents can't play cards this turn", () => {
    const state = makeState({
      p1: { hand: ["bt"], runePool: RICH },
      p2: { hand: ["theirs"] },
      cards: [as(fury.brynhirThundersong, "bt"), unit("theirs")],
    });
    expect(cannotPlay(state, "p2", "theirs")).toBe(false);
    const done = settle(playUnit(state, "bt")).state;
    expect(cannotPlay(done, "p2", "theirs")).toBe(true);
    expect(cannotPlay(done, "p1", "theirs")).toBe(false);
  });
});

describe("Chemtech Enforcer", () => {
  it("has [Assault 2]; when played, discard 1", () => {
    const state = makeState({ p1: { hand: ["ce", "junk"], runePool: RICH }, cards: [as(fury.chemtechEnforcer, "ce"), unit("junk")] });
    const done = settle(playUnit(state, "ce")).state;
    expect(seatOf(done, "p1").trash).toEqual(["junk"]);
    const attacking: GameState = { ...done, permanents: { ...done.permanents, ce: { ...done.permanents.ce!, designation: "attacker" } } };
    expect(mightOf(attacking, "ce")).toBe(4);
  });
});

describe("Dangerous Duo", () => {
  const board = (playedBefore: string[]) => {
    const base = makeState({
      p1: { hand: ["dd"], runePool: RICH },
      cards: [as(fury.dangerousDuo, "dd"), unit("ally", { might: 2 }), unit("earlier")],
      permanents: [{ cardId: "ally" }],
    });
    return { ...base, playedThisTurn: { p1: playedBefore, p2: [] } };
  };
  it("[Legion]: when played, give a unit +2 Might this turn", () => {
    expect(mightOf(settle(playUnit(board(["earlier"]), "dd"), naming("ally")).state, "ally")).toBe(4);
  });
  it("without another card played this turn, nothing", () => {
    expect(mightOf(settle(playUnit(board([]), "dd"), naming("ally")).state, "ally")).toBe(2);
  });
});

describe("Scrapyard Champion", () => {
  it("[Legion]: when played, discard 2, then draw 2", () => {
    const base = makeState({
      p1: { hand: ["sc", "h1", "h2"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(fury.scrapyardChampion, "sc"), unit("h1"), unit("h2"), unit("d1"), unit("d2"), unit("earlier")],
    });
    const state = { ...base, playedThisTurn: { p1: ["earlier"], p2: [] } };
    const done = settle(playUnit(state, "sc")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
    expect(seatOf(done, "p1").trash).toEqual(["h1", "h2"]);
  });
});

describe("Kadregrin the Infernal", () => {
  it("draws 1 for each of your [Mighty] units, itself included", () => {
    const state = makeState({
      p1: { hand: ["kad"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(fury.kadregrinTheInfernal, "kad"), unit("big", { might: 5 }), unit("small", { might: 4 }), unit("foe", { might: 9 }), unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "big" }, { cardId: "small" }, { cardId: "foe", controller: "p2" }],
    });
    expect(seatOf(settle(playUnit(state, "kad")).state, "p1").hand).toEqual(["d1", "d2"]);
  });
});

describe("Raging Firebrand", () => {
  it("the next spell you play this turn costs [5] less; a unit does not use it up", () => {
    const state = makeState({
      p1: { hand: ["rf", "five", "bolt"], runePool: pool({ energy: 6, power: { fury: 1 } }) },
      cards: [
        as(fury.ragingFirebrand, "rf"),
        unit("five", { cost: { energy: 5, power: {}, anyPower: 0 } }),
        { ...spellDoing("bolt", { op: "draw", count: 0 }), cost: { energy: 5, power: {}, anyPower: 0 } },
      ],
    });
    const after = settle(playUnit(state, "rf")).state;
    expect(applyAction(after, { type: "playUnitFromHand", playerId: "p1", cardId: "five" }).ok).toBe(false);
    const cast = settle(play(after, "bolt")).state;
    expect(seatOf(cast, "p1").trash).toContain("bolt");
    expect(cast.pendingDiscounts).toEqual([]);
  });
});

describe("Darius, Trifarian", () => {
  it("when you play your second card in a turn, +2 Might this turn and ready him", () => {
    const base = makeState({
      p1: { hand: ["second"] },
      cards: [as(fury.dariusTrifarian, "dar"), spellDoing("second", { op: "draw", count: 0 }), unit("first")],
      permanents: [{ cardId: "dar", exhausted: true }],
    });
    const state = { ...base, playedThisTurn: { p1: ["first"], p2: [] } };
    const done = settle(play(state, "second")).state;
    expect(done.permanents.dar?.exhausted).toBe(false);
    expect(mightOf(done, "dar")).toBe(7);
  });
  it("played as your second card himself, he readies", () => {
    const base = makeState({
      p1: { hand: ["dar"], runePool: RICH },
      cards: [as(fury.dariusTrifarian, "dar"), unit("first")],
    });
    const done = settle(playUnit({ ...base, playedThisTurn: { p1: ["first"], p2: [] } }, "dar")).state;
    expect(done.permanents.dar?.exhausted).toBe(false);
    expect(mightOf(done, "dar")).toBe(7);
  });
  it("an opponent's second card does nothing", () => {
    const base = makeState({
      p2: { hand: ["theirs"], runePool: RICH },
      cards: [as(fury.dariusTrifarian, "dar"), spellDoing("theirs", { op: "draw", count: 0 }), unit("first")],
      permanents: [{ cardId: "dar", exhausted: true }],
    });
    const state: GameState = { ...base, turn: { ...base.turn, player: "p2" }, playedThisTurn: { p1: ["first"], p2: ["first"] } };
    const done = settle(take(state, { type: "playSpell", playerId: "p2", cardId: "theirs" })).state;
    expect(done.permanents.dar?.exhausted).toBe(true);
  });
  it("not on the first or the third", () => {
    for (const before of [[], ["a", "b"]]) {
      const base = makeState({
        p1: { hand: ["next"] },
        cards: [as(fury.dariusTrifarian, "dar"), spellDoing("next", { op: "draw", count: 0 }), unit("a"), unit("b")],
        permanents: [{ cardId: "dar", exhausted: true }],
      });
      const done = settle(play({ ...base, playedThisTurn: { p1: before, p2: [] } }, "next")).state;
      expect(done.permanents.dar?.exhausted).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// The trash.
// ---------------------------------------------------------------------------

describe("Flame Chompers", () => {
  it("when you discard it, you may pay [Fury] to play it", () => {
    const state = makeState({
      p1: { hand: ["dump", "fc"], runePool: pool({ power: { fury: 1 } }) },
      cards: [as(fury.flameChompers, "fc"), spellDoing("dump", discard(1))],
    });
    const done = settle(play(state, "dump"), (o) => yes(o) ?? naming("fc")(o)).state;
    expect(done.permanents.fc?.location).toEqual(BASE);
    expect(seatOf(done, "p1").trash).toEqual(["dump"]);
  });
});

describe("Immortal Phoenix", () => {
  const board = (hand: string, extra: CardInstance[] = []) =>
    makeState({
      p1: { hand: [hand], trash: ["ip"], runePool: pool({ energy: 5, power: { fury: 3 } }) },
      cards: [as(fury.immortalPhoenix, "ip"), as(fury.hextechRay, "ray"), as(fury.incinerate, "inc"), unit("foe", { might: 3 }), ...extra],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("when you kill a unit with a spell, you may pay [1][Fury] to play it from your trash", () => {
    const done = settle(play(board("ray"), "ray", { targets: ["foe"] }), (o) => yes(o) ?? naming("ip")(o)).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(done.permanents.ip?.location).toEqual(BASE);
  });
  it("a spell that kills outright counts; an opponent's spell killing a unit does not", () => {
    const slay = spellDoing("slay", kill(0), [{ type: "unit" }]);
    const mine = makeState({
      p1: { hand: ["slay"], trash: ["ip"], runePool: pool({ energy: 5, power: { fury: 3 } }) },
      cards: [as(fury.immortalPhoenix, "ip"), slay, unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(mine, "slay", { targets: ["foe"] }), (o) => yes(o) ?? naming("ip")(o)).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(done.permanents.ip).toBeDefined();
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(4);

    const base = makeState({
      p1: { trash: ["ip"], runePool: pool({ energy: 5, power: { fury: 3 } }) },
      p2: { hand: ["slay"] },
      cards: [as(fury.immortalPhoenix, "ip"), slay, unit("ally", { might: 3 })],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const theirs: GameState = { ...base, turn: { ...base.turn, player: "p2" } };
    const after = settle(take(theirs, { type: "playSpell", playerId: "p2", cardId: "slay", targets: ["ally"] }), yes).state;
    expect(after.permanents.ally).toBeUndefined();
    expect(after.permanents.ip).toBeUndefined();
  });
  it("Disintegrate's kill and Firestorm's count as yours", () => {
    for (const [card, id, targets] of [[fury.disintegrate, "dis", ["foe"]], [fury.firestorm, "fs", ["bf-north"]]] as const) {
      const state = makeState({
        p1: { hand: [id], trash: ["ip"], mainDeck: ["d1"], runePool: RICH },
        cards: [as(fury.immortalPhoenix, "ip"), as(card, id), unit("foe", { might: 3 }), unit("d1")],
        permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      });
      const done = settle(play(state, id, { targets: [...targets] }), (o) => yes(o) ?? naming("ip")(o)).state;
      expect(done.permanents.foe).toBeUndefined();
      expect(done.permanents.ip).toBeDefined();
    }
  });
  it("a spell that does not kill, or a kill that is not a spell's, does nothing", () => {
    const survived = settle(play(board("inc"), "inc", { targets: ["foe"] }), yes).state;
    expect(survived.permanents.ip).toBeUndefined();
    const byGear = makeState({
      p1: { trash: ["ip"], runePool: pool({ energy: 5, power: { fury: 3 } }) },
      cards: [as(fury.immortalPhoenix, "ip"), as(fury.ironBallista, "ib"), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ib" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(activate(byGear, "ib", 1, { targets: ["foe"] }), yes).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(done.permanents.ip).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Combat.
// ---------------------------------------------------------------------------

describe("Tryndamere, Barbarian", () => {
  const conquer = (foeMight: number) => {
    const state = makeState({
      cards: [as(fury.tryndamereBarbarian, "tryn"), unit("foe", { might: foeMight })],
      permanents: [{ cardId: "tryn" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "tryn", destination: NORTH })).state;
  };
  it("conquering with 5 or more excess damage assigned scores 1 more point", () => {
    expect(seatOf(conquer(3), "p1").points).toBe(2);
  });
  it("with less excess, only the conquer", () => {
    expect(seatOf(conquer(4), "p1").points).toBe(1);
  });
});

describe("Volibear, Furious", () => {
  it("has [Deflect 2]; when he attacks, 5 damage split among enemy units here", () => {
    const state = makeState({
      cards: [as(fury.volibearFurious, "voli"), unit("e1", { might: 20 }), unit("e2", { might: 20 })],
      permanents: [{ cardId: "voli" }, { cardId: "e1", controller: "p2", location: NORTH }, { cardId: "e2", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(keywordsOf(state, "voli")).toContain("deflect");
    // Points go one at a time: three to e1, then the rest to e2.
    let placed = 0;
    const pick = (options: Action[]) => {
      const choice = options.find((a) => a.type === "decide" && a.targets?.includes(placed < 3 ? "e1" : "e2"));
      if (choice !== undefined && options.some((a) => a.type === "decide" && a.targets?.includes("e2"))) placed += 1;
      return choice;
    };
    const events = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "voli", destination: NORTH }), pick).events;
    const hits = damageEvents(events);
    expect(hits.some((e) => e.cardId === "e1" && e.amount === 3)).toBe(true);
    expect(hits.some((e) => e.cardId === "e2" && e.amount === 2)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Blind Fury", () => {
  it("a unit on top of the opponent's deck is banished and played to your base, free; still theirs to own", () => {
    const state = makeState({
      p1: { hand: ["bf"], runePool: pool({ energy: 4, power: { fury: 2 } }) },
      p2: { mainDeck: ["loot", "next"] },
      cards: [as(fury.blindFury, "bf"), unit("loot", { might: 4, cost: { energy: 7, power: {}, anyPower: 0 } }), unit("next")],
    });
    const done = settle(play(state, "bf"), naming("loot")).state;
    expect(done.permanents.loot?.controller).toBe("p1");
    expect(done.permanents.loot?.location).toEqual(BASE);
    expect(done.permanents.loot?.owner).toBe("p2");
    expect(seatOf(done, "p2").mainDeck).toEqual(["next"]);
  });
  it("with a battlefield you control, you choose where the unit is played", () => {
    const state = makeState({
      p1: { hand: ["bf"], runePool: pool({ energy: 4, power: { fury: 2 } }) },
      p2: { mainDeck: ["loot", "next"] },
      cards: [as(fury.blindFury, "bf"), unit("loot", { might: 4 }), unit("next"), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const asked: string[][] = [];
    const done = settle(play(state, "bf"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed") asked.push([...s.pending.prompt.legal]);
      return naming("loot")(o) ?? naming("bf-north")(o);
    }).state;
    expect(asked).toContainEqual(["p1", "bf-north"]);
    expect(done.permanents.loot?.location).toEqual(NORTH);
    expect(done.permanents.loot?.owner).toBe("p2");
    expect(seatOf(done, "p1").banished).toEqual([]);
  });
  it("a spell is banished and may then be played, ignoring its cost", () => {
    const bolt = { ...spellDoing("bolt", { op: "draw", count: 1 }), cost: { energy: 9, power: {}, anyPower: 0 } };
    const state = makeState({
      p1: { hand: ["bf"], mainDeck: ["mine"], runePool: pool({ energy: 4, power: { fury: 2 } }) },
      p2: { mainDeck: ["bolt"] },
      cards: [as(fury.blindFury, "bf"), bolt, unit("mine")],
    });
    const resolved = settle(play(state, "bf"), naming("bolt")).state;
    expect(seatOf(resolved, "p2").mainDeck).toEqual([]);
    expect(legalActions(resolved, "p1").some((a) => a.type === "playSpell" && a.cardId === "bolt")).toBe(true);
    const cast = settle(play(resolved, "bolt")).state;
    expect(seatOf(cast, "p1").hand).toEqual(["mine"]);
    // R359.3.d — resolved, it goes to its owner's trash.
    expect(seatOf(cast, "p2").trash).toEqual(["bolt"]);
    expect(seatOf(cast, "p1").trash).toEqual(["bf"]);
  });
});

describe("Cleave", () => {
  it("gives a unit [Assault 3] this turn", () => {
    const state = makeState({
      p1: { hand: ["cl"], runePool: RICH },
      cards: [as(fury.cleave, "cl"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ally", location: NORTH, designation: "attacker" }],
      battlefields: ["bf-north"],
    });
    const done = settle(play(state, "cl", { targets: ["ally"] })).state;
    expect(mightOf(done, "ally")).toBe(5);
  });
});

describe("unit-at-a-battlefield burn", () => {
  const board = (card: CardInstance, id: string, foeMight = 9) =>
    makeState({
      p1: { hand: [id], mainDeck: ["d1"], runePool: RICH },
      cards: [as(card, id), unit("foe", { might: foeMight }), unit("home", { might: 9 }), unit("d1")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, { cardId: "home", controller: "p2" }],
      battlefields: [["bf-north", "p2"]],
    });
  it("Hextech Ray deals 3, Incinerate 2, only to units at a battlefield", () => {
    expect(settle(play(board(fury.hextechRay, "hr"), "hr", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(3);
    expect(settle(play(board(fury.incinerate, "inc"), "inc", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(2);
    expect(applyAction(board(fury.incinerate, "inc"), { type: "playSpell", playerId: "p1", cardId: "inc", targets: ["home"] }).ok).toBe(false);
  });
  it("Void Seeker deals 4 and draws 1", () => {
    const done = settle(play(board(fury.voidSeeker, "vs"), "vs", { targets: ["foe"] })).state;
    expect(done.permanents.foe?.damage).toBe(4);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
  it("Disintegrate deals 3, and draws 1 only if that kills it", () => {
    const killed = settle(play(board(fury.disintegrate, "dis", 3), "dis", { targets: ["foe"] })).state;
    expect(killed.permanents.foe).toBeUndefined();
    expect(seatOf(killed, "p1").hand).toEqual(["d1"]);
    const survived = settle(play(board(fury.disintegrate, "dis", 4), "dis", { targets: ["foe"] })).state;
    expect(survived.permanents.foe?.damage).toBe(3);
    expect(seatOf(survived, "p1").hand).toEqual([]);
  });
});

describe("Firestorm", () => {
  it("deals 3 to all enemy units at the chosen battlefield", () => {
    const state = makeState({
      p1: { hand: ["fs"], runePool: RICH },
      cards: [as(fury.firestorm, "fs"), unit("e1", { might: 9 }), unit("e2", { might: 9 }), unit("ally", { might: 9 }), unit("away", { might: 9 })],
      permanents: [
        { cardId: "e1", controller: "p2", location: NORTH },
        { cardId: "e2", controller: "p2", location: NORTH },
        { cardId: "ally", location: NORTH },
        { cardId: "away", controller: "p2", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(play(state, "fs", { targets: ["bf-north"] })).state;
    expect(done.permanents.e1?.damage).toBe(3);
    expect(done.permanents.e2?.damage).toBe(3);
    expect(done.permanents.ally?.damage).toBe(0);
    expect(done.permanents.away?.damage).toBe(0);
  });
});

describe("Get Excited!", () => {
  it("discard 1, then deal its Energy cost to a unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["ge", "pricey"], runePool: RICH },
      cards: [as(fury.getExcited, "ge"), unit("pricey", { cost: { energy: 4, power: { fury: 2 }, anyPower: 0 } }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "ge", { targets: ["foe"] })).state;
    expect(done.permanents.foe?.damage).toBe(4);
    expect(seatOf(done, "p1").trash).toEqual(["pricey", "ge"]);
  });
  it("with several cards in hand, you choose which", () => {
    const state = makeState({
      p1: { hand: ["ge", "one", "six"], runePool: RICH },
      cards: [as(fury.getExcited, "ge"), unit("one", { cost: { energy: 1, power: {}, anyPower: 0 } }), unit("six", { cost: { energy: 6, power: {}, anyPower: 0 } }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "ge", { targets: ["foe"] }), naming("six")).state;
    expect(done.permanents.foe?.damage).toBe(6);
    expect(seatOf(done, "p1").hand).toEqual(["one"]);
  });
});

describe("Sky Splitter", () => {
  const board = (allyMight: number | undefined) =>
    makeState({
      p1: { hand: ["ss"], runePool: pool({ energy: 2, power: { fury: 1 } }) },
      cards: [as(fury.skySplitter, "ss"), unit("ally", { might: allyMight ?? 1 }), unit("foe", { might: 9 })],
      permanents: [...(allyMight === undefined ? [] : [{ cardId: "ally" }]), { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("costs [1] less per point of your highest Might, and deals 5", () => {
    expect(settle(play(board(6), "ss", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(5);
  });
  it("without a big enough unit it can't be afforded", () => {
    expect(applyAction(board(5), { type: "playSpell", playerId: "p1", cardId: "ss", targets: ["foe"] }).ok).toBe(false);
    expect(applyAction(board(undefined), { type: "playSpell", playerId: "p1", cardId: "ss", targets: ["foe"] }).ok).toBe(false);
  });
});

describe("Shakedown", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sd"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(fury.shakedown, "sd"), unit("foe", { might: 9 }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
  it("its controller may take 6 damage", () => {
    const done = settle(play(board(), "sd", { targets: ["foe"] }), naming("Take 6 damage")).state;
    expect(done.permanents.foe?.damage).toBe(6);
    expect(seatOf(done, "p1").hand).toEqual([]);
  });
  it("or have you draw 2", () => {
    const asked: string[] = [];
    const done = settle(play(board(), "sd", { targets: ["foe"] }), (o, s) => {
      asked.push(s.pending?.player ?? "");
      return naming("Let them draw 2")(o);
    }).state;
    expect(asked).toContain("p2");
    expect(done.permanents.foe?.damage).toBe(0);
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2"]);
  });
});

describe("Thermo Beam", () => {
  it("kills all gear, and no units", () => {
    const state = makeState({
      p1: { hand: ["tb"], runePool: RICH },
      cards: [as(fury.thermoBeam, "tb"), gearCard("g1"), gearCard("g2"), unit("u")],
      permanents: [{ cardId: "g1" }, { cardId: "g2", controller: "p2" }, { cardId: "u" }],
    });
    const done = settle(play(state, "tb")).state;
    expect(done.permanents.g1).toBeUndefined();
    expect(done.permanents.g2).toBeUndefined();
    expect(done.permanents.u).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Iron Ballista", () => {
  it("enters exhausted; exhaust: deal 2 to a unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["ib"], runePool: RICH },
      cards: [as(fury.ironBallista, "ib"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const played = settle(playUnit(state, "ib")).state;
    expect(played.permanents.ib?.exhausted).toBe(true);
    const readied: GameState = { ...played, permanents: { ...played.permanents, ib: { ...played.permanents.ib!, exhausted: false } } };
    expect(settle(activate(readied, "ib", 1, { targets: ["foe"] })).state.permanents.foe?.damage).toBe(2);
  });
});

describe("Ravenborn Tome", () => {
  it("exhaust: the next spell you play this turn deals 1 Bonus Damage, and only that one", () => {
    const state = makeState({
      p1: { hand: ["inc1", "inc2"], runePool: RICH },
      cards: [as(fury.ravenbornTome, "rt"), as(fury.incinerate, "inc1"), as(fury.incinerate, "inc2"), unit("foe", { might: 20 })],
      permanents: [{ cardId: "rt" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const tomed = settle(activate(state, "rt", 0)).state;
    const first = settle(play(tomed, "inc1", { targets: ["foe"] }));
    expect(damageEvents(first.events).map((e) => e.amount)).toEqual([3]);
    const second = settle(play(first.state, "inc2", { targets: ["foe"] }));
    expect(damageEvents(second.events).map((e) => e.amount)).toEqual([2]);
  });
});

describe("Sun Disc", () => {
  const board = (playedBefore: string[]) => {
    const base = makeState({
      p1: { hand: ["plain"], runePool: RICH },
      cards: [as(fury.sunDisc, "sd"), unit("plain"), unit("earlier")],
      permanents: [{ cardId: "sd" }],
    });
    return { ...base, playedThisTurn: { p1: playedBefore, p2: [] } };
  };
  it("exhaust, [Legion]: the next unit you play this turn enters ready (and is not buffed)", () => {
    const disc = settle(activate(board(["earlier"]), "sd", 0)).state;
    const done = settle(playUnit(disc, "plain")).state;
    expect(done.permanents.plain?.exhausted).toBe(false);
    expect(done.permanents.plain?.buffed).toBeUndefined();
  });
  it("can't be used without another card played this turn", () => {
    expect(applyAction(board([]), { type: "activateAbility", playerId: "p1", sourceId: "sd", abilityIndex: 0 }).ok).toBe(false);
  });
});

describe("Unlicensed Armory", () => {
  const board = (runes: string[]) =>
    makeState({
      p1: { hand: ["junk", "slay"], runes },
      cards: [as(fury.unlicensedArmory, "ua"), unit("junk"), unit("ally", { might: 3 }), spellDoing("slay", kill(0), [{ type: "unit" }]), runeCard("r1", "fury")],
      permanents: [{ cardId: "ua" }, { cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
  const withRunes = (state: GameState, ids: string[]): GameState => ({
    ...state,
    runes: Object.fromEntries(ids.map((id) => [id, { cardId: id, domain: "fury" as const, exhausted: false }])),
  });
  it("discard 1, exhaust: the next time the unit would die this turn, pay [Fury] to heal it, exhaust it, and recall it instead", () => {
    const shielded = settle(activate(withRunes(board(["r1"]), ["r1"]), "ua", 0, { targets: ["ally"], costChoices: [["junk"]] })).state;
    expect(seatOf(shielded, "p1").trash).toEqual(["junk"]);
    const done = settle(play(shielded, "slay", { targets: ["ally"] })).state;
    expect(done.permanents.ally?.location).toEqual(BASE);
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(seatOf(done, "p1").runes).toEqual([]);
    expect(seatOf(done, "p1").runeDeck).toEqual(["r1"]);
  });
  it("dying of damage, you are asked, and may decline to pay", () => {
    const hurt = (answer: string) => {
      const base = board(["r1"]);
      const state: GameState = { ...base, cards: { ...base.cards, zap: { ...as(fury.incinerate, "zap") } }, players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["junk", "zap"], runePool: pool({ energy: 2 }) } } };
      const shielded = settle(activate(withRunes(state, ["r1"]), "ua", 0, { targets: ["ally"], costChoices: [["junk"]] })).state;
      const weak: GameState = { ...shielded, permanents: { ...shielded.permanents, ally: { ...shielded.permanents.ally!, damage: 1 } } };
      const kinds: string[] = [];
      const done = settle(play(weak, "zap", { targets: ["ally"] }), (o, s) => {
        kinds.push(s.pending?.prompt.kind ?? "");
        return naming(answer)(o);
      }).state;
      expect(kinds).toContain("orderReplacements");
      return done;
    };
    const saved = hurt("ally");
    expect(saved.permanents.ally?.location).toEqual(BASE);
    expect(saved.permanents.ally?.exhausted).toBe(true);
    // Origins errata: "heal it, exhaust it, and recall it". The recall alone
    // kept the 3 damage that had been lethal.
    expect(saved.permanents.ally?.damage ?? 0).toBe(0);
    expect(seatOf(saved, "p1").runes).toEqual([]);
    const lost = hurt("none");
    expect(lost.permanents.ally).toBeUndefined();
    expect(seatOf(lost, "p1").runes).toEqual(["r1"]);
  });
  it("with no [Fury] to pay, it dies", () => {
    const shielded = settle(activate(board([]), "ua", 0, { targets: ["ally"], costChoices: [["junk"]] })).state;
    const done = settle(play(shielded, "slay", { targets: ["ally"] })).state;
    expect(done.permanents.ally).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The engine mechanics these cards added, on their own.
// ---------------------------------------------------------------------------

describe("engine: a spell's kill is noted on the unit", () => {
  it("a spell whose damage makes it lethal reports its controller; an ability's does not", () => {
    const state = makeState({
      cards: [unit("foe", { might: 2 }), unit("spellcard", { type: "spell" }), unit("gun", { type: "gear" })],
      permanents: [{ cardId: "foe", controller: "p2" }, { cardId: "gun" }],
    });
    const bySpell = execute(state, { op: "dealDamage", amount: 2, targetIndex: 0 }, { controller: "p1", sourceId: "spellcard", targets: ["foe"] }).state;
    expect(bySpell.permanents.foe?.spellLethal).toEqual({ player: "p1", damage: 2 });
    const byGun = execute(state, { op: "dealDamage", amount: 2, targetIndex: 0 }, { controller: "p1", sourceId: "gun", targets: ["foe"] }).state;
    expect(byGun.permanents.foe?.spellLethal).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["fury-ogn"] ?? [])].sort());
  });
});
