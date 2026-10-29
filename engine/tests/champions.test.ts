import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import { activated, dealDamage, draw, modifyMight, ready } from "../src/builders.js";
import type { GameEvent } from "../src/events.js";
import { totalCostOf } from "../src/costing.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as champs from "../src/decks/champions.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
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

/** p1 holds bf-north at the start of their turn, with `here` standing on it. */
function holding(cards: CardInstance[], here: string[], extra: Partial<GameState["players"]["p1"]> = {}): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"], ...extra },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: here.map((cardId) => ({ cardId, location: NORTH })),
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });

const runesOf = (count: number) => Array.from({ length: count }, (_, i) => `r${i}`);
const spellCard = (id: string, energy: number): CardInstance => unit(id, { type: "spell", cost: cost({ energy }), abilities: [activated([], draw(0))] });

/** p1's `attacker` moves onto p2's battlefield, held by `defenders`. */
function attack(cards: CardInstance[], attacker: string, defenders: string[], extra: Partial<GameState["players"]["p1"]> = {}, prefer?: (o: Action[]) => Action | undefined) {
  const state = makeState({
    p1: { mainDeck: ["d1", "d2"], runePool: RICH, ...extra },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: [{ cardId: attacker }, ...defenders.map((cardId) => ({ cardId, controller: "p2" as const, location: NORTH }))],
    battlefields: [["bf-north", "p2"]],
  });
  return settle(take(state, { type: "standardMove", playerId: "p1", cardId: attacker, destination: NORTH }), prefer);
}

// ---------------------------------------------------------------------------
// Fury.
// ---------------------------------------------------------------------------

describe("Renekton, Rage Fueled", () => {
  const swing = (runes: number) =>
    attack([as(champs.renektonRageFueled, "ren"), unit("e1", { might: 9 }), unit("e2", { might: 9 })], "ren", ["e1", "e2"], { runes: runesOf(runes) });
  it("attacking with 4 or fewer runes: 2 to every enemy unit there", () => {
    const hit = swing(4).events.filter((e) => e.type === "damageDealt" && e.amount === 2).map((e) => (e as { cardId: string }).cardId).sort();
    expect(hit).toEqual(["e1", "e2"]);
  });
  it("not with 5", () => {
    expect(swing(5).events.some((e) => e.type === "damageDealt" && e.amount === 2)).toBe(false);
  });
});

describe("Annie, Fiery", () => {
  it("your spells deal 1 Bonus Damage", () => {
    const zap: CardInstance = { ...unit("zap", { type: "spell" }), abilities: [{ ...activated([], dealDamage(2, 0)), targeting: { filters: [{ type: "unit" }] } }] };
    const state = makeState({ p1: { hand: ["zap"] }, cards: [as(champs.annieFiery, "annie"), zap, unit("foe", { might: 9 })], permanents: [{ cardId: "annie" }, { cardId: "foe", controller: "p2" }] });
    expect(settle(play(state, "zap", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(3);
  });
});

describe("Draven, Vanquisher", () => {
  it("winning a combat: a Gold; attacking: may pay [Fury] for +2 Might", () => {
    const done = attack([as(champs.dravenVanquisher, "draven"), unit("weak", { might: 5 })], "draven", ["weak"], {}, yes);
    expect(done.events.some((e) => e.type === "mightModified" && e.cardId === "draven" && e.amount === 2)).toBe(true);
    expect(unitsNamed(done.state, "Gold")).toHaveLength(1);
  });
});

describe("Jinx, Demolitionist", () => {
  it("discards 2 when played", () => {
    const state = makeState({ p1: { hand: ["jinx", "h1", "h2", "h3"], runePool: RICH }, cards: [as(champs.jinxDemolitionist, "jinx"), unit("h1"), unit("h2"), unit("h3")] });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "jinx" })).state;
    expect(seatOf(done, "p1").hand).toHaveLength(1);
    expect(seatOf(done, "p1").trash).toHaveLength(2);
  });
});

describe("Zed, From the Shadows", () => {
  it("discarding 1 as he is played: a Shadow Clone, which may banish a unit from your trash for [Assault 4]", () => {
    const state = makeState({
      p1: { hand: ["zed", "h1"], trash: ["dead"], runePool: RICH },
      cards: [as(champs.zedFromTheShadows, "zed"), unit("h1"), unit("dead")],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "zed", payOptional: true, costChoices: [["h1"]] })).state;
    const [clone] = unitsNamed(done, "Shadow Clone");
    expect(clone).toBeDefined();
    expect(mightOf(done, clone!.cardId)).toBe(0);
    const fight: GameState = {
      ...done,
      cards: { ...done.cards, foe: unit("foe", { might: 9 }) },
      permanents: { ...done.permanents, [clone!.cardId]: { ...clone!, exhausted: false }, foe: { cardId: "foe", controller: "p2", exhausted: false, location: NORTH, damage: 0 } },
      battlefields: { ...done.battlefields, "bf-north": { cardId: "bf-north", controller: "p2", contestedBy: null } },
      battlefieldOrder: [...done.battlefieldOrder, "bf-north"],
    };
    const swung = settle(take(fight, { type: "standardMove", playerId: "p1", cardId: clone!.cardId, destination: NORTH }), naming("dead"));
    expect(seatOf(swung.state, "p1").banished).toContain("dead");
    expect(swung.events.some((e) => e.type === "keywordGranted" && e.cardId === clone!.cardId)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Body.
// ---------------------------------------------------------------------------

describe("Sivir, Ambitious", () => {
  it("conquering with 5+ excess damage: may deal that much to an enemy unit", () => {
    const state = makeState({
      cards: [as(champs.sivirAmbitious, "sivir"), unit("weak", { might: 1 }), unit("far", { might: 9 })],
      permanents: [{ cardId: "sivir" }, { cardId: "weak", controller: "p2", location: NORTH }, { cardId: "far", controller: "p2" }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "sivir", destination: NORTH }), (o) => yes(o) ?? naming("far")(o));
    expect(done.state.permanents.far?.damage).toBe(6);
  });
});

describe("Miss Fortune, Captain", () => {
  it("the first time she moves each turn: may ready something else", () => {
    const state = makeState({
      cards: [as(champs.missFortuneCaptain, "mf"), unit("tired")],
      permanents: [{ cardId: "mf" }, { cardId: "tired", exhausted: true }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "mf", destination: NORTH }), (o) => yes(o) ?? naming("tired")(o)).state;
    expect(done.permanents.tired?.exhausted).toBe(false);
  });
  it("something else is a Legend too, when it is exhausted", () => {
    const state = makeState({
      p1: { legend: "leg", legendExhausted: true },
      cards: [as(champs.missFortuneCaptain, "mf"), { ...unit("leg"), type: "legend" as const }],
      permanents: [{ cardId: "mf" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "mf", destination: NORTH }), (o) => yes(o) ?? naming("leg")(o)).state;
    expect(done.players.p1!.legendExhausted).toBe(false);
  });
});

describe("Jayce, Hammer in Hand", () => {
  it("becoming ready: chooses [Assault 2], [Deflect 2] or [Ganking] for the turn", () => {
    const wake: CardInstance = { ...unit("wake", { type: "spell" }), abilities: [{ ...activated([], ready(0)), targeting: { filters: [{ type: "unit" }] } }] };
    const state = makeState({ p1: { hand: ["wake"] }, cards: [as(champs.jayceHammerInHand, "jayce"), wake], permanents: [{ cardId: "jayce", exhausted: true }] });
    const done = settle(play(state, "wake", { targets: ["jayce"] }), naming("2")).state;
    expect(keywordsOf(done, "jayce")).toContain("ganking");
  });
});

describe("Ambessa, The Wolf", () => {
  it("empowered: +3 Might and no damage outside combat", () => {
    const base = makeState({ cards: [as(champs.ambessaTheWolf, "amb")], permanents: [{ cardId: "amb" }] });
    const on: GameState = { ...base, permanents: { ...base.permanents, amb: { ...base.permanents.amb!, empowered: true } } };
    expect(mightOf(on, "amb")).toBe(7);
    expect(execute(on, dealDamage(3, 0), { controller: "p2", sourceId: "x", targets: ["amb"] }).state.permanents.amb?.damage).toBe(0);
    expect(execute(base, dealDamage(3, 0), { controller: "p2", sourceId: "x", targets: ["amb"] }).state.permanents.amb?.damage).toBe(3);
  });
});

describe("Garen, Rugged", () => {
  it("[Assault 2] and [Shield 2]", () => {
    const at = (designation: "attacker" | "defender") =>
      mightOf(makeState({ cards: [as(champs.garenRugged, "garen")], permanents: [{ cardId: "garen", location: NORTH, designation }], battlefields: ["bf-north"] }), "garen");
    expect(at("attacker")).toBe(7);
    expect(at("defender")).toBe(7);
  });
});

describe("Lucian, Merciless", () => {
  it("readies the first time he conquers each turn", () => {
    const state = makeState({ cards: [as(champs.lucianMerciless, "luc")], permanents: [{ cardId: "luc" }], battlefields: ["bf-north"] });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "luc", destination: NORTH })).state;
    expect(done.permanents.luc?.exhausted).toBe(false);
  });
});

describe("Volibear, Imposing", () => {
  it("an opponent moving to a battlefield other than his: draw 1", () => {
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [as(champs.volibearImposing, "voli"), unit("runner"), unit("d1")],
      permanents: [{ cardId: "voli", location: NORTH }, { cardId: "runner", controller: "p2" }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const away = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "runner", destination: SOUTH })).state;
    expect(seatOf(away, "p1").hand).toEqual(["d1"]);
  });
});

describe("Sett, Brawler", () => {
  it("buffs himself when played and when he conquers; spends it for +4 Might", () => {
    const state = makeState({ p1: { hand: ["sett"], runePool: RICH }, cards: [as(champs.settBrawler, "sett")], battlefields: ["bf-north"] });
    const played = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sett" })).state;
    expect(played.permanents.sett?.buffed).toBe(true);
    const spent = settle(take(played, { type: "activateAbility", playerId: "p1", sourceId: "sett", abilityIndex: 2 })).state;
    expect(spent.permanents.sett?.buffed).toBeUndefined();
    expect(mightOf(spent, "sett")).toBe(8);
    const ready: GameState = { ...spent, permanents: { ...spent.permanents, sett: { ...spent.permanents.sett!, exhausted: false } } };
    const conquered = settle(take(ready, { type: "standardMove", playerId: "p1", cardId: "sett", destination: NORTH })).state;
    expect(conquered.permanents.sett?.buffed).toBe(true);
  });
});

describe("Poppy, Paragon", () => {
  it("played while an opponent is within 3 of victory: ready, and 3 XP", () => {
    const state = makeState({ p1: { hand: ["poppy"], runePool: RICH }, p2: { points: 5 }, cards: [as(champs.poppyParagon, "poppy")] });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "poppy" })).state;
    expect(done.permanents.poppy?.exhausted).toBe(false);
    expect(seatOf(done, "p1").xp).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Mind.
// ---------------------------------------------------------------------------

describe("Renata Glasc, Mastermind", () => {
  const at = (where: Location) =>
    makeState({ p1: { mainDeck: ["d1"], runePool: RICH }, cards: [as(champs.renataGlascMastermind, "ren"), unit("d1")], permanents: [{ cardId: "ren", location: where }], battlefields: [["bf-north", "p1"]] });
  it("at a battlefield: [1][Mind] draws 1, and [4][Mind]x4, exhaust scores 1 point", () => {
    expect(seatOf(settle(take(at(NORTH), { type: "activateAbility", playerId: "p1", sourceId: "ren", abilityIndex: 0 })).state, "p1").hand).toEqual(["d1"]);
    expect(seatOf(settle(take(at(NORTH), { type: "activateAbility", playerId: "p1", sourceId: "ren", abilityIndex: 1 })).state, "p1").points).toBe(1);
  });
  it("not in base", () => {
    expect(applyAction(at(BASE), { type: "activateAbility", playerId: "p1", sourceId: "ren", abilityIndex: 0 }).ok).toBe(false);
  });
});

describe("Lux, Illuminated", () => {
  it("+3 Might this turn when you play a [5]+ spell", () => {
    const state = makeState({ p1: { hand: ["big"], runePool: RICH }, cards: [as(champs.luxIlluminated, "lux"), spellCard("big", 5)], permanents: [{ cardId: "lux" }] });
    expect(mightOf(settle(play(state, "big")).state, "lux")).toBe(8);
  });
});

describe("Viktor, Innovator", () => {
  it("playing a card on an opponent's turn: a Recruit", () => {
    const fast = unit("fast", { type: "spell", keywords: ["reaction"], abilities: [activated([], draw(0), "reaction")] });
    const base = makeState({ p1: { hand: ["fast"] }, cards: [as(champs.viktorInnovator, "vik"), fast], permanents: [{ cardId: "vik" }] });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 }, priority: "p1", chain: [{ kind: "spell", cardId: "zip", controller: "p2", targets: [] }], cards: { ...base.cards, zip: unit("zip", { type: "spell" }) } };
    expect(unitsNamed(settle(play(state, "fast")).state, "Recruit")).toHaveLength(1);
  });
});

describe("Mel, Newly Awakened", () => {
  it("draws 1 when played", () => {
    const state = makeState({ p1: { hand: ["mel"], mainDeck: ["d1"], runePool: RICH }, cards: [as(champs.melNewlyAwakened, "mel"), unit("d1")] });
    expect(seatOf(settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "mel" })).state, "p1").hand).toEqual(["d1"]);
  });
  it("empowered: your -Might effects give an additional -1", () => {
    const shrink: CardInstance = { ...unit("shrink", { type: "spell" }), abilities: [{ ...activated([], modifyMight(-2, "thisTurn")), targeting: { filters: [{ type: "unit" }] } }] };
    const base = makeState({ p1: { hand: ["shrink"] }, cards: [as(champs.melNewlyAwakened, "mel"), shrink, unit("foe", { might: 5 })], permanents: [{ cardId: "mel" }, { cardId: "foe", controller: "p2" }] });
    const on: GameState = { ...base, permanents: { ...base.permanents, mel: { ...base.permanents.mel!, empowered: true } } };
    expect(mightOf(settle(play(base, "shrink", { targets: ["foe"] })).state, "foe")).toBe(3);
    expect(mightOf(settle(play(on, "shrink", { targets: ["foe"] })).state, "foe")).toBe(2);
  });
});

describe("Rumble, Scrapper", () => {
  it("your Mechs have +1 Might; holding plays a Mech", () => {
    const state = holding([as(champs.rumbleScrapper, "rumble")], ["rumble"]);
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    const [mech] = unitsNamed(done, "Mech");
    expect(mightOf(done, mech!.cardId)).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Order.
// ---------------------------------------------------------------------------

describe("Darius, Executioner", () => {
  it("[Legion]: enters ready; other friendly units here have +1 Might", () => {
    const state = makeState({ p1: { hand: ["first", "darius"], runePool: RICH }, cards: [as(champs.dariusExecutioner, "darius"), unit("first", { might: 2 })] });
    const one = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "first" })).state;
    const done = settle(take(one, { type: "playUnitFromHand", playerId: "p1", cardId: "darius" })).state;
    expect(done.permanents.darius?.exhausted).toBe(false);
    expect(mightOf(done, "first")).toBe(3);
  });
});

describe("Vi, Peacekeeper", () => {
  it("attacking: stuns an enemy unit there", () => {
    const done = attack([as(champs.viPeacekeeper, "vi"), unit("foe", { might: 9 })], "vi", ["foe"]);
    expect(done.events.some((e) => e.type === "stunned" && e.cardId === "foe")).toBe(true);
  });
});

describe("Rek'Sai, Swarm Queen", () => {
  it("attacking: may reveal 2 and play one of them", () => {
    const done = attack([as(champs.rekSaiSwarmQueen, "rek"), unit("foe", { might: 1 }), unit("top", { might: 2 })], "rek", ["foe"], { mainDeck: ["top", "d1", "d2"] }, (o) => yes(o) ?? naming("top")(o));
    expect(done.events.some((e) => e.type === "unitPlayed" && e.cardId === "top")).toBe(true);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "d1"]);
  });
  it("(erratad) a revealed spell is banished and can be played at once, even mid-combat", () => {
    const zap = unit("zap", { type: "spell", abilities: [activated([], draw(1))] });
    const done = attack([as(champs.rekSaiSwarmQueen, "rek"), unit("foe", { might: 9 }), zap], "rek", ["foe"], { mainDeck: ["zap", "d1", "d2"] }, (o) => yes(o) ?? naming("zap")(o));
    void done;
    // Stop at the moment the trigger has resolved: the spell is banished
    // and playable through the permission.
    const state = makeState({
      p1: { mainDeck: ["zap", "d1", "d2"], runePool: RICH },
      cards: [as(champs.rekSaiSwarmQueen, "rek"), unit("foe", { might: 9 }), zap, unit("d1"), unit("d2")],
      permanents: [{ cardId: "rek" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    let now = take(state, { type: "standardMove", playerId: "p1", cardId: "rek", destination: NORTH }).state;
    for (let i = 0; i < 30 && !seatOf(now, "p1").banished.includes("zap"); i += 1) {
      const next: Action | undefined = now.pending !== null
        ? (yes(legalActions(now, now.pending.player).filter((a) => a.type === "decide")) ?? naming("zap")(legalActions(now, now.pending.player).filter((a) => a.type === "decide")) ?? legalActions(now, now.pending.player).find((a) => a.type === "decide"))
        : now.chain.length > 0 && now.priority !== null
          ? { type: "passPriority", playerId: now.priority }
          : now.showdown !== null
            ? { type: "passFocus", playerId: now.showdown.focus }
            : undefined;
      if (next === undefined) break;
      now = take(now, next).state;
    }
    expect(seatOf(now, "p1").banished).toEqual(["zap"]);
    expect(applyAction(now, { type: "playSpell", playerId: "p1", cardId: "zap" }).ok).toBe(true);
  });
  it("(Spiritforged errata) a unit is banished, then played: here by default", () => {
    const done = attack([as(champs.rekSaiSwarmQueen, "rek"), unit("foe", { might: 1 }), unit("top", { might: 2 })], "rek", ["foe"], { mainDeck: ["top", "d1", "d2"] }, (o) => yes(o) ?? naming("top")(o));
    const banishedAt = done.events.findIndex((e) => e.type === "banished" && e.cardId === "top");
    const playedAt = done.events.findIndex((e) => e.type === "unitPlayed" && e.cardId === "top");
    expect(banishedAt).toBeGreaterThanOrEqual(0);
    expect(playedAt).toBeGreaterThan(banishedAt);
    expect(done.state.permanents.top?.location).toEqual(NORTH);
  });
  it("(Spiritforged errata) \"you may play it here\": base is offered too", () => {
    const done = attack([as(champs.rekSaiSwarmQueen, "rek"), unit("foe", { might: 1 }), unit("top", { might: 2 })], "rek", ["foe"], { mainDeck: ["top", "d1", "d2"] }, (o) => yes(o) ?? naming("top")(o) ?? naming("p1")(o));
    expect(done.state.permanents.top?.location).toEqual({ kind: "base", player: "p1" });
  });
  it("(Spiritforged errata) a unit that can't be paid for stays banished, not recycled", () => {
    const done = attack(
      [as(champs.rekSaiSwarmQueen, "rek"), unit("foe", { might: 1 }), unit("top", { might: 2, cost: { energy: 9, power: {}, anyPower: 0 } })],
      "rek",
      ["foe"],
      { mainDeck: ["top", "d1", "d2"], runePool: pool({ energy: 1 }) },
      (o) => yes(o) ?? naming("top")(o),
    );
    expect(done.state.permanents.top).toBeUndefined();
    expect(seatOf(done.state, "p1").banished).toEqual(["top"]);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "d1"]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["champions"] ?? [])].sort());
  });
});
