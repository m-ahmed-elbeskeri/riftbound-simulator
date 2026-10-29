import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, draw } from "../src/builders.js";
import type { GameEvent } from "../src/events.js";
import { totalCostOf } from "../src/costing.js";
import { keywordsOf, mightOf, restricted } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as calm from "../src/decks/calm-ven.js";
import * as sfd from "../src/decks/calm-sfd.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, runeCard, unit } from "./fixtures.js";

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
const equipment = (id: string): CardInstance => gear(id, { tags: ["Equipment"], attachment: {} });
const aimed = (id: string, side: "friendly" | "enemy", effect: Effect = draw(0)): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), targeting: { filters: [{ type: "unit", controller: side }] } }],
});

/** p1's `attacker` moves on p2's battlefield, held by `defender`. */
function attack(cards: CardInstance[], attacker: string, defender: string, extra: Partial<GameState["players"]["p1"]> = {}, defenderStunned = false): { state: GameState; events: GameEvent[] } {
  const state = makeState({
    p1: { mainDeck: ["d1", "d2"], ...extra },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: [{ cardId: attacker }, { cardId: defender, controller: "p2", location: NORTH, ...(defenderStunned ? { stunned: true as const } : {}) }],
    battlefields: [["bf-north", "p2"]],
  });
  return settle(take(state, { type: "standardMove", playerId: "p1", cardId: attacker, destination: NORTH }), naming(defender));
}

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

describe("Frostcoat Mother", () => {
  const board = (runes: number) =>
    makeState({ p1: { runes: runesOf(runes), runePool: pool({ energy: 3 }) }, cards: [as(calm.frostcoatMother, "fm")], permanents: [{ cardId: "fm" }] });
  it("[Empower] [12], [1] less per rune you control; empowered, +3 Might", () => {
    expect(applyAction(board(8), { type: "activateAbility", playerId: "p1", sourceId: "fm", abilityIndex: 2 }).ok).toBe(false);
    const done = settle(take(board(9), { type: "activateAbility", playerId: "p1", sourceId: "fm", abilityIndex: 2 })).state;
    expect(done.permanents.fm?.empowered).toBe(true);
    expect(mightOf(done, "fm")).toBe(6);
  });
});

describe("Steel Paws", () => {
  it("[Empower] [7]: +7 Might", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 7 }) }, cards: [as(calm.steelPaws, "sp")], permanents: [{ cardId: "sp" }] });
    expect(mightOf(state, "sp")).toBe(0);
    expect(mightOf(settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sp", abilityIndex: 2 })).state, "sp")).toBe(7);
  });
});

describe("Serene Ascetic", () => {
  it("empowered: [Deflect] and [Shield 3]", () => {
    const base = makeState({ cards: [as(calm.sereneAscetic, "sa")], permanents: [{ cardId: "sa", location: NORTH, designation: "defender" }], battlefields: ["bf-north"] });
    expect(mightOf(base, "sa")).toBe(3);
    const on: GameState = { ...base, permanents: { ...base.permanents, sa: { ...base.permanents.sa!, empowered: true } } };
    expect(keywordsOf(on, "sa")).toContain("deflect");
    expect(mightOf(on, "sa")).toBe(6);
  });
});

describe("Mournful Witness", () => {
  it("empowers when a combat it was in ends: +2 Might", () => {
    const done = attack([as(calm.mournfulWitness, "mw"), unit("weak", { might: 1 })], "mw", "weak").state;
    expect(done.permanents.mw?.empowered).toBe(true);
    expect(mightOf(done, "mw")).toBe(4);
  });
});

describe("Helm of Suppression", () => {
  const priced = (empowered: boolean) => {
    const base = makeState({ p2: { hand: ["zap"] }, cards: [as(calm.helmOfSuppression, "helm"), unit("zap", { type: "spell", cost: cost({ energy: 2 }) })], permanents: [{ cardId: "helm" }] });
    const state: GameState = empowered ? { ...base, permanents: { ...base.permanents, helm: { ...base.permanents.helm!, empowered: true } } } : base;
    const total = totalCostOf(state, "p2", "zap");
    return [total.energy, total.anyPower];
  };
  it("opponents' spells cost [1] more; [1][A] more once it is empowered", () => {
    expect(priced(false)).toEqual([3, 0]);
    expect(priced(true)).toEqual([3, 1]);
  });
});

describe("Sanction", () => {
  const board = (empowered: boolean) => {
    const base = makeState({ p1: { hand: ["sanction"], runePool: RICH }, cards: [as(calm.sanction, "sanction"), unit("ally")], permanents: [{ cardId: "ally" }] });
    return empowered ? { ...base, permanents: { ...base.permanents, ally: { ...base.permanents.ally!, empowered: true as const } } } : base;
  };
  const endTurn = (state: GameState) => settle(take(state, { type: "endTurn", playerId: "p1" })).state;
  it("empowers a unit until the end of the turn", () => {
    const now = settle(play(board(false), "sanction", { targets: ["ally"], modes: [0] })).state;
    expect(now.permanents.ally?.empowered).toBe(true);
    expect(endTurn(now).permanents.ally?.empowered).toBeUndefined();
  });
  it("or disempowers an empowered one until the end of the turn", () => {
    const now = settle(play(board(true), "sanction", { targets: ["ally"], modes: [1] })).state;
    expect(now.permanents.ally?.empowered).toBeUndefined();
    expect(endTurn(now).permanents.ally?.empowered).toBe(true);
  });
});

describe("Tomb-Raider Barbara", () => {
  const playing = (runes: number, empowered: boolean) => {
    const base = makeState({
      p1: { hand: ["trb"], runes: runesOf(runes), runePool: RICH },
      cards: [as(calm.tombRaiderBarbara, "trb"), gear("relic")],
      permanents: [{ cardId: "relic", controller: "p2" }],
    });
    const state: GameState = empowered ? { ...base, permanents: { ...base.permanents, relic: { ...base.permanents.relic!, empowered: true } } } : base;
    return settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "trb" }), naming("relic")).state;
  };
  it("with 7+ runes: kills an enemy gear", () => expect(playing(7, false).permanents.relic).toBeUndefined());
  it("or disempowers it if it is empowered", () => {
    const done = playing(7, true);
    expect(done.permanents.relic).toBeDefined();
    expect(done.permanents.relic?.empowered).toBeUndefined();
  });
  it("nothing with fewer runes", () => expect(playing(6, false).permanents.relic).toBeDefined());
});

// ---------------------------------------------------------------------------
// Combat and moving.
// ---------------------------------------------------------------------------

describe("Affectionate Poro", () => {
  it("a combat it was in ends with no damage on it: draws 1", () => {
    const done = attack([as(calm.affectionatePoro, "ap"), unit("dozer", { might: 1 })], "ap", "dozer", {}, true).state;
    expect(seatOf(done, "p1").hand).toContain("d1");
  });
  it("not once it has been dealt damage", () => {
    const done = attack([as(calm.affectionatePoro, "ap"), unit("biter", { might: 1 })], "ap", "biter").state;
    expect(seatOf(done, "p1").hand).toEqual([]);
  });
});

describe("Riven, Shattered", () => {
  it("attacking: deals 2 to an enemy unit there for each Equipment on her", () => {
    const state = makeState({
      cards: [as(calm.rivenShattered, "riven"), equipment("e1"), equipment("e2"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "riven" }, { cardId: "e1", attachedTo: "riven" }, { cardId: "e2", attachedTo: "riven" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "riven", destination: NORTH }), naming("foe"));
    expect(done.events.some((e) => e.type === "damageDealt" && e.cardId === "foe" && e.amount === 4)).toBe(true);
  });
});

describe("Pakaa Protector", () => {
  const moving = (top: CardInstance) => {
    const state = makeState({ p1: { mainDeck: [top.id] }, cards: [as(calm.pakaaProtector, "pp"), top], permanents: [{ cardId: "pp" }], battlefields: ["bf-north"] });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "pp", destination: NORTH })).state;
  };
  it("moving: draws the top card if it's a unit", () => expect(seatOf(moving(unit("u1")), "p1").hand).toEqual(["u1"]));
  it("otherwise trashes it and gets +2 Might this turn", () => {
    const done = moving(unit("s1", { type: "spell" }));
    expect(seatOf(done, "p1").trash).toEqual(["s1"]);
    expect(mightOf(done, "pp")).toBe(6);
  });
});

describe("Resonating Strike", () => {
  const board = () =>
    makeState({
      p1: { hand: ["rs"], runePool: RICH },
      cards: [as(calm.resonatingStrike, "rs"), unit("home", { might: 2 }), unit("there")],
      permanents: [{ cardId: "home" }, { cardId: "there", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
  it("moves a unit of yours to a battlefield you control, +2 Might this turn", () => {
    const done = settle(play(board(), "rs", { targets: ["bf-north", "home"] })).state;
    expect(done.permanents.home?.location).toEqual(NORTH);
    expect(mightOf(done, "home")).toBe(4);
  });
  it("the unit has to be somewhere else", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "rs", targets: ["bf-north", "there"] }).ok).toBe(false);
  });
});

describe("Shadow Dash", () => {
  it("moves an enemy unit to your battlefield; with exactly two of yours there, each gets +1 Might", () => {
    const state = makeState({
      p1: { hand: ["dash"], runePool: RICH },
      cards: [as(calm.shadowDash, "dash"), unit("a", { might: 5 }), unit("b", { might: 5 }), unit("foe", { might: 1 })],
      permanents: [{ cardId: "a", location: NORTH }, { cardId: "b", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "dash", { targets: ["foe", "bf-north"] }));
    expect(done.events.some((e) => e.type === "unitMoved" && e.cardId === "foe")).toBe(true);
    const pumped = done.events.filter((e) => e.type === "mightModified" && e.amount === 1).map((e) => (e as { cardId: string }).cardId).sort();
    expect(pumped).toEqual(["a", "b"]);
  });
});

// ---------------------------------------------------------------------------
// Runes, holding, and the rest.
// ---------------------------------------------------------------------------

describe("Esteemed Hierophant", () => {
  const hit = (runes: number, by: "p1" | "p2") => {
    const state = makeState({ p1: { runes: runesOf(runes) }, cards: [as(calm.esteemedHierophant, "eh")], permanents: [{ cardId: "eh" }] });
    return execute(state, dealDamage(3, 0), { controller: by, sourceId: "x", targets: ["eh"] }).state.permanents.eh?.damage;
  };
  it("with 7+ runes, enemy spells and abilities deal it no damage", () => {
    expect(hit(7, "p2")).toBe(0);
    expect(hit(6, "p2")).toBe(3);
    expect(hit(7, "p1")).toBe(3);
  });
});

describe("Siphoning Strike", () => {
  const cast = (runes: number, might: number) => {
    const state = makeState({
      p1: { hand: ["ss"], runes: runesOf(runes), runeDeck: ["fresh"], runePool: RICH },
      cards: [as(calm.siphoningStrike, "ss"), unit("foe", { might }), runeCard("fresh", "calm")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(play(state, "ss", { targets: ["foe"] }));
  };
  it("deals 4 to a unit at a battlefield; when it dies, you channel 1 rune exhausted", () => {
    const done = cast(0, 4).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p1").runes).toContain("fresh");
    expect(done.runes.fresh?.exhausted).toBe(true);
  });
  it("7 instead with 7+ runes", () => {
    expect(cast(0, 6).state.permanents.foe?.damage).toBe(4);
    expect(cast(7, 7).state.permanents.foe).toBeUndefined();
  });
});

describe("Sandstone Chimera", () => {
  const theirChannel = (at: Location) => {
    const state = makeState({
      p2: { runeDeck: ["q1", "q2", "q3"], mainDeck: ["e1"] },
      cards: [as(calm.sandstoneChimera, "sc"), runeCard("q1", "fury"), runeCard("q2", "fury"), runeCard("q3", "fury"), unit("e1")],
      permanents: [{ cardId: "sc", location: at }],
      battlefields: [["bf-north", "p1"]],
    });
    return seatOf(settle(take(state, { type: "endTurn", playerId: "p1" })).state, "p2").runes.length;
  };
  it("at a battlefield, players channel only 1 rune in their Channel Phase", () => {
    expect(theirChannel(BASE)).toBe(3);
    expect(theirChannel(NORTH)).toBe(1);
  });
});

describe("Sona, Harmonious", () => {
  const ending = (at: Location) => {
    const base = makeState({
      p1: { runes: ["r1", "r2"] },
      cards: [as(calm.sonaHarmonious, "sona"), runeCard("r1", "calm"), runeCard("r2", "calm")],
      permanents: [{ cardId: "sona", location: at }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, runes: { r1: { cardId: "r1", domain: "calm", exhausted: true }, r2: { cardId: "r2", domain: "calm", exhausted: true } } };
    return settle(take(state, { type: "endTurn", playerId: "p1" })).state;
  };
  it("at a battlefield at the end of your turn: readies your runes", () => {
    expect(ending(NORTH).runes.r1?.exhausted).toBe(false);
    expect(ending(BASE).runes.r1?.exhausted).toBe(true);
  });
});

describe("Shen, Scourge of Shadows", () => {
  const hold = (others: string[]) => {
    const state = holding([as(calm.shenScourgeOfShadows, "shen"), ...others.map((id) => unit(id))], ["shen", ...others], { mainDeck: ["d1", "d2", "d3"] });
    const withDeck: GameState = { ...state, cards: { ...state.cards, d3: unit("d3") } };
    return seatOf(settle(take(withDeck, { type: "endTurn", playerId: "p2" })).state, "p1").hand.length;
  };
  it("holding with exactly one other unit of yours there: draws 1", () => {
    expect(hold(["a"])).toBe(hold(["a", "b"]) + 1);
  });
});

describe("Irelia, Fervent", () => {
  it("+1 Might this turn when you choose her, and when you ready her", () => {
    const state = makeState({
      p1: { hand: ["pick", "wake"] },
      cards: [as(calm.ireliaFervent, "irelia"), aimed("pick", "friendly"), aimed("wake", "friendly", { op: "ready", targetIndex: 0 })],
      permanents: [{ cardId: "irelia", exhausted: true }],
    });
    const chosen = settle(play(state, "pick", { targets: ["irelia"] })).state;
    expect(mightOf(chosen, "irelia")).toBe(5);
    // Choosing her again with the readying spell, and readying her: +1 each.
    expect(mightOf(settle(play(chosen, "wake", { targets: ["irelia"] })).state, "irelia")).toBe(7);
  });
});

describe("Irelia, Fervent (chosen by a trigger)", () => {
  it("a triggered ability choosing her counts as choosing her", () => {
    const state = makeState({
      cards: [as(calm.ireliaFervent, "irelia"), { ...sfd.ribbonDancer, id: "rd" }],
      permanents: [{ cardId: "irelia" }, { cardId: "rd" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "rd", destination: NORTH }), naming("irelia")).state;
    // +1 from Ribbon Dancer, +1 from being chosen.
    expect(mightOf(done, "irelia")).toBe(6);
  });
});

describe("Ol' Poro", () => {
  const onTurn = (number: number) => {
    const base = makeState({ p1: { hand: ["op"], runePool: RICH }, cards: [as(calm.olPoro, "op")] });
    return applyAction({ ...base, turn: { player: "p1", phase: "main", number } }, { type: "playUnitFromHand", playerId: "p1", cardId: "op" }).ok;
  };
  it("can't be played on your first three turns", () => {
    expect(onTurn(1)).toBe(false);
    expect(onTurn(5)).toBe(false);
    expect(onTurn(7)).toBe(true);
  });
});

describe("Field Musicians", () => {
  it("played: a unit gets +3 Might this turn", () => {
    const state = makeState({ p1: { hand: ["fm"], runePool: RICH }, cards: [as(calm.fieldMusicians, "fm"), unit("ally", { might: 1 })], permanents: [{ cardId: "ally" }] });
    expect(mightOf(settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "fm" }), naming("ally")).state, "ally")).toBe(4);
  });
});

describe("Crumbling Sands", () => {
  const board = (theyPlayedAnother: boolean) => {
    const base = makeState({ p1: { hand: ["cs"], runePool: RICH }, cards: [as(calm.crumblingSands, "cs"), unit("zap", { type: "spell" }), unit("earlier", { type: "spell" })] });
    return {
      ...base,
      chain: [{ kind: "spell" as const, cardId: "zap", controller: "p2" as const, targets: [] }],
      priority: "p1" as const,
      playedThisTurn: { p1: [], p2: theyPlayedAnother ? ["earlier", "zap"] : ["zap"] },
    };
  };
  it("counters a spell if an opponent has played another spell this turn", () => {
    expect(settle(play(board(true), "cs", { targets: ["zap"] })).events.map((e) => e.type)).toContain("spellCountered");
  });
  it("otherwise does nothing", () => {
    expect(settle(play(board(false), "cs", { targets: ["zap"] })).events.map((e) => e.type)).not.toContain("spellCountered");
  });
});

describe("Twilight Shroud", () => {
  it("+1 Might, and enemy spells and abilities can't choose it this turn", () => {
    const state = makeState({ p1: { hand: ["ts"], runePool: RICH }, cards: [as(calm.twilightShroud, "ts"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] });
    const done = settle(play(state, "ts", { targets: ["ally"] })).state;
    expect(mightOf(done, "ally")).toBe(3);
    expect(restricted(done, "ally", "beChosen", { actor: "p2" })).toBe(true);
    expect(restricted(done, "ally", "beChosen", { actor: "p1" })).toBe(false);
  });
});

describe("Hand Hammer", () => {
  const swinging = (others: number) => {
    const ids = Array.from({ length: others }, (_, i) => `o${i}`);
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(calm.handHammer, "hh"), unit("ally", { might: 2 }), ...ids.map((id) => unit(id))],
      permanents: [{ cardId: "hh", location: NORTH }, { cardId: "ally", location: NORTH }, ...ids.map((cardId) => ({ cardId, location: NORTH }))],
      battlefields: [["bf-north", "p1"]],
    });
    return mightOf(settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "hh", abilityIndex: 0, targets: ["ally"] })).state, "ally");
  };
  it("+1 Might, and +2 more with exactly one other unit of yours at its battlefield", () => {
    expect(swinging(1)).toBe(5);
    expect(swinging(2)).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["calm-ven"] ?? [])].sort());
  });
});
