import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import { activated, buff, dealDamage, kill, scorePoint } from "../src/builders.js";
import type { GameEvent } from "../src/events.js";
import { totalCostOf } from "../src/costing.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as calm from "../src/decks/calm-sfd.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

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

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Navori Scout", () => {
  it("has [Deflect]", () => {
    const state = makeState({ cards: [as(calm.navoriScout, "ns")], permanents: [{ cardId: "ns" }] });
    expect(keywordsOf(state, "ns")).toContain("deflect");
  });
});

describe("Simian Ancestor", () => {
  it("readies when you buff it", () => {
    const pump: CardInstance = { ...unit("pump", { type: "spell" }), abilities: [{ ...activated([], buff(0)), targeting: { filters: [{ type: "unit" }] } }] };
    const state = makeState({ p1: { hand: ["pump"] }, cards: [as(calm.simianAncestor, "sa"), pump], permanents: [{ cardId: "sa", exhausted: true }] });
    expect(settle(play(state, "pump", { targets: ["sa"] })).state.permanents.sa?.exhausted).toBe(false);
  });
});

describe("Ribbon Dancer", () => {
  it("moving to a battlefield: another friendly unit gets +1 Might this turn", () => {
    const state = makeState({
      cards: [as(calm.ribbonDancer, "rd"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "rd" }, { cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "rd", destination: NORTH }), naming("ally")).state;
    expect(mightOf(done, "ally")).toBe(3);
    expect(mightOf(done, "rd")).toBe(3);
  });
});

describe("Apprentice Smith", () => {
  const moving = (top: CardInstance) => {
    const state = makeState({
      p1: { mainDeck: [top.id, "other"] },
      cards: [as(calm.apprenticeSmith, "smith"), top, unit("other")],
      permanents: [{ cardId: "smith" }],
      battlefields: ["bf-north"],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "smith", destination: NORTH })).state;
  };
  it("moving: draws the top card if it's a gear", () => expect(seatOf(moving(gear("g1")), "p1").hand).toEqual(["g1"]));
  it("otherwise recycles it", () => {
    const done = moving(unit("u1"));
    expect(seatOf(done, "p1").hand).toEqual([]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["other", "u1"]);
  });
});

describe("Royal Entourage", () => {
  const playing = (mode: string) => {
    const state = makeState({
      p1: { hand: ["re"], legend: "mine", legendExhausted: true, runePool: RICH },
      p2: { legend: "theirs" },
      cards: [as(calm.royalEntourage, "re"), { ...unit("mine"), type: "legend" }, { ...unit("theirs"), type: "legend" }],
    });
    return settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "re" }), naming(mode)).state;
  };
  it("readies your legend", () => expect(seatOf(playing("0"), "p1").legendExhausted).toBe(false));
  it("or exhausts theirs", () => expect(seatOf(playing("3"), "p2").legendExhausted).toBe(true));
});

describe("Guardian of the Passage", () => {
  it("holding: may return a unit or gear from your trash to your hand", () => {
    const state = holding([as(calm.guardianOfThePassage, "gotp"), gear("old"), unit("spell", { type: "spell" })], ["gotp"], { trash: ["spell", "old"] });
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), (o) => yes(o) ?? naming("old")(o)).state;
    expect(seatOf(done, "p1").hand).toContain("old");
    expect(seatOf(done, "p1").trash).toEqual(["spell"]);
  });
});

describe("Tianna Crownguard", () => {
  const theirTurn = (tiannaAt: Location) => {
    const state = makeState({
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(calm.tiannaCrownguard, "tianna"), unit("holder"), unit("e1"), unit("e2")],
      permanents: [{ cardId: "tianna", location: tiannaAt }, { cardId: "holder", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    return settle(take(state, { type: "endTurn", playerId: "p1" })).state;
  };
  it("at a battlefield, opponents can't score", () => expect(seatOf(theirTurn(NORTH), "p2").points).toBe(0));
  it("in base, they can", () => expect(seatOf(theirTurn(BASE), "p2").points).toBe(1));
  it("(erratad: \"gain\") nor gain points any other way", () => {
    const state = makeState({ cards: [as(calm.tiannaCrownguard, "tianna")], permanents: [{ cardId: "tianna", location: NORTH }], battlefields: [["bf-north", "p1"]] });
    const gained = (by: "p1" | "p2") => seatOf(execute(state, scorePoint(1), { controller: by, sourceId: "x", targets: [] }).state, by).points;
    expect(gained("p2")).toBe(0);
    expect(gained("p1")).toBe(1);
  });
});

describe("Legion Quartermaster", () => {
  it("returning a friendly gear to hand is part of its cost", () => {
    const board = (withGear: boolean) =>
      makeState({
        p1: { hand: ["lq"], runePool: RICH },
        cards: [as(calm.legionQuartermaster, "lq"), gear("trinket")],
        permanents: withGear ? [{ cardId: "trinket" }] : [],
      });
    expect(applyAction(board(false), { type: "playUnitFromHand", playerId: "p1", cardId: "lq" }).ok).toBe(false);
    const done = settle(take(board(true), { type: "playUnitFromHand", playerId: "p1", cardId: "lq", costChoices: [["trinket"]] })).state;
    expect(done.permanents.lq).toBeDefined();
    expect(seatOf(done, "p1").hand).toEqual(["trinket"]);
  });
});

describe("Ornn, Blacksmith", () => {
  it("played: may draw a gear from the top 4, recycling the rest", () => {
    const state = makeState({
      p1: { hand: ["ornn"], mainDeck: ["u1", "g1", "u2", "u3", "u4"], runePool: RICH },
      cards: [as(calm.ornnBlacksmith, "ornn"), unit("u1"), gear("g1"), unit("u2"), unit("u3"), unit("u4")],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "ornn" }), naming("g1")).state;
    expect(seatOf(done, "p1").hand).toEqual(["g1"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["u4", "u1", "u2", "u3"]);
  });
  it("does the same when he holds", () => {
    const base = holding([as(calm.ornnBlacksmith, "ornn"), gear("g1")], ["ornn"]);
    const state: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), mainDeck: ["g1", "d1", "d2"] } } };
    expect(seatOf(settle(take(state, { type: "endTurn", playerId: "p2" }), naming("g1")).state, "p1").hand).toContain("g1");
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Desert's Call", () => {
  it("[Repeat] [2]: one Sand Soldier, or two", () => {
    const state = makeState({ p1: { hand: ["dc"], runePool: RICH }, cards: [as(calm.desertsCall, "dc")] });
    expect(unitsNamed(settle(play(state, "dc")).state, "Sand Soldier")).toHaveLength(1);
    expect(unitsNamed(settle(play(state, "dc", { payRepeats: [0] })).state, "Sand Soldier")).toHaveLength(2);
  });
});

describe("Feral Strength", () => {
  it("+2 Might this turn, +4 repeated", () => {
    const state = makeState({ p1: { hand: ["fs"], runePool: RICH }, cards: [as(calm.feralStrength, "fs"), unit("ally", { might: 1 })], permanents: [{ cardId: "ally" }] });
    expect(mightOf(settle(play(state, "fs", { targets: ["ally"] })).state, "ally")).toBe(3);
    expect(mightOf(settle(play(state, "fs", { targets: ["ally", "ally"], payRepeats: [0] })).state, "ally")).toBe(5);
  });
});

describe("Defiant Dance", () => {
  it("+2 to one unit and -2 to another this turn", () => {
    const state = makeState({
      p1: { hand: ["dd"], runePool: RICH },
      cards: [as(calm.defiantDance, "dd"), unit("ally", { might: 2 }), unit("foe", { might: 4 })],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(play(state, "dd", { targets: ["ally", "foe"] })).state;
    expect(mightOf(done, "ally")).toBe(4);
    expect(mightOf(done, "foe")).toBe(2);
  });
});

describe("Counter Strike", () => {
  it("prevents the next damage to the unit this turn, only the next, and draws 1", () => {
    const zap = (id: string): CardInstance => ({ ...unit(id, { type: "spell" }), abilities: [{ ...activated([], dealDamage(2, 0)), targeting: { filters: [{ type: "unit" }] } }] });
    const state = makeState({
      p1: { hand: ["cs", "z1", "z2"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(calm.counterStrike, "cs"), zap("z1"), zap("z2"), unit("ally", { might: 5 }), unit("d1")],
      permanents: [{ cardId: "ally" }],
    });
    const guarded = settle(play(state, "cs", { targets: ["ally"] })).state;
    expect(seatOf(guarded, "p1").hand).toContain("d1");
    const first = settle(play(guarded, "z1", { targets: ["ally"] })).state;
    expect(first.permanents.ally?.damage).toBe(0);
    const second = settle(play(first, "z2", { targets: ["ally"] })).state;
    expect(second.permanents.ally?.damage).toBe(2);
  });
});

describe("Emperor's Divide", () => {
  it("moves any number of your units at a battlefield to base", () => {
    const state = makeState({
      p1: { hand: ["ed"], runePool: RICH },
      cards: [as(calm.emperorsDivide, "ed"), unit("a"), unit("b")],
      permanents: [{ cardId: "a", location: NORTH }, { cardId: "b", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const just = (options: Action[]) => options.find((a) => a.type === "decide" && (a.targets ?? []).join() === "a");
    const done = settle(play(state, "ed", { targets: ["bf-north"] }), just).state;
    expect(done.permanents.a?.location).toEqual(BASE);
    expect(done.permanents.b?.location).toEqual(NORTH);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Heart of Dark Ice", () => {
  it("exhaust: +3 Might this turn", () => {
    const state = makeState({ cards: [as(calm.heartOfDarkIce, "hdi"), unit("ally", { might: 1 })], permanents: [{ cardId: "hdi" }, { cardId: "ally" }] });
    expect(mightOf(settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "hdi", abilityIndex: 0, targets: ["ally"] })).state, "ally")).toBe(4);
  });
});

describe("Seal of Focus", () => {
  it("exhaust: [Add] [Calm]", () => {
    const state = makeState({ cards: [as(calm.sealOfFocus, "sof")], permanents: [{ cardId: "sof" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sof", abilityIndex: 0 })).state;
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + (b.power.calm ?? 0), 0)).toBe(1);
  });
});

describe("Poro Snax", () => {
  it("draws 1 when played; [1][Calm], exhaust, kill it: draws 1", () => {
    const state = makeState({ p1: { hand: ["snax"], mainDeck: ["d1", "d2"], runePool: RICH }, cards: [as(calm.poroSnax, "snax"), unit("d1"), unit("d2")] });
    const played = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "snax" })).state;
    expect(seatOf(played, "p1").hand).toEqual(["d1"]);
    const eaten = settle(take(played, { type: "activateAbility", playerId: "p1", sourceId: "snax", abilityIndex: 1 })).state;
    expect(eaten.permanents.snax).toBeUndefined();
    expect(seatOf(eaten, "p1").hand).toEqual(["d1", "d2"]);
  });
});

/** An Equipment on the board, equipped onto `ally` through its [Equip]. */
function equipped(card: CardInstance, id: string, allyAt: Location = BASE): GameState {
  const state = makeState({
    p1: { runePool: RICH },
    cards: [as(card, id), unit("ally", { might: 2 })],
    permanents: [{ cardId: id, location: allyAt }, { cardId: "ally", location: allyAt }],
    battlefields: [["bf-north", "p1"]],
  });
  return settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: id, abilityIndex: 0, targets: ["ally"] })).state;
}

describe("Doran's Shield", () => {
  it("[Equip] [Calm]: +1 Might and [Tank]", () => {
    const done = equipped(calm.doransShield, "ds");
    expect(mightOf(done, "ally")).toBe(3);
    expect(keywordsOf(done, "ally")).toContain("tank");
  });
});

describe("Sterak's Gage", () => {
  it("[Equip] [Calm]: +3 Might", () => expect(mightOf(equipped(calm.steraksGage, "sg"), "ally")).toBe(5));
  it("[Quick-Draw]: attaches as it is played", () => {
    const state = makeState({ p1: { hand: ["sg"], runePool: RICH }, cards: [as(calm.steraksGage, "sg"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sg" }), naming("ally")).state;
    expect(done.permanents.sg?.attachedTo).toBe("ally");
  });
});

describe("Guardian Angel", () => {
  it("if the unit would die, the Angel dies instead and the unit is healed, exhausted and recalled", () => {
    const on = equipped(calm.guardianAngel, "ga", NORTH);
    expect(mightOf(on, "ally")).toBe(3);
    const slay: CardInstance = { ...unit("slay", { type: "spell" }), abilities: [{ ...activated([], kill(0)), targeting: { filters: [{ type: "unit" }] } }] };
    const ready: GameState = {
      ...on,
      cards: { ...on.cards, slay },
      players: { ...on.players, p1: { ...seatOf(on, "p1"), hand: ["slay"] } },
      permanents: { ...on.permanents, ally: { ...on.permanents.ally!, damage: 1 } },
    };
    const done = settle(play(ready, "slay", { targets: ["ally"] })).state;
    expect(done.permanents.ga).toBeUndefined();
    expect(done.permanents.ally?.location).toEqual(BASE);
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(done.permanents.ally?.damage).toBe(0);
  });
});

/** Pass priority until a decision is pending (or nothing is left to pass). */
function untilAsked(state: GameState): GameState {
  let current = state;
  for (let i = 0; i < 20 && current.pending === null; i += 1) {
    if (current.chain.length > 0 && current.priority !== null) {
      current = take(current, { type: "passPriority", playerId: current.priority }).state;
    } else break;
  }
  return current;
}

const offered = (state: GameState) =>
  legalActions(state, state.pending!.player)
    .filter((a) => a.type === "decide")
    .map((a) => [...(a.targets ?? [])].sort().join());

// ---------------------------------------------------------------------------
// Equipment that does more, and the champions built around it.
// ---------------------------------------------------------------------------

const equipment = (id: string): CardInstance => gear(id, { tags: ["Equipment"], attachment: {} });

describe("Brutalizer", () => {
  it("+1 Might, and +2 more on the turn it was attached", () => {
    const on = equipped(calm.brutalizer, "brut");
    expect(mightOf(on, "ally")).toBe(5);
    const later: GameState = { ...on, permanents: { ...on.permanents, brut: (({ attachedThisTurn: _gone, ...rest }) => rest)(on.permanents.brut!) } };
    expect(mightOf(later, "ally")).toBe(3);
  });

  // Seen in a match: an Azir deck re-attached it turn after turn. That is the
  // card. "If this was attached to me this turn" asks about each attach, an
  // attached Equipment's [Equip] is Inactive (R718.2) so it cannot hop on its
  // own, and when its unit dies it detaches (R719.5) and is recalled to base
  // (R457.1), where it may be Equipped again for another turn's +2.
  it("its unit dying frees it: back in base, attached again on a later turn for the +2 again", () => {
    const on = equipped(calm.brutalizer, "brut", NORTH);
    // The Expiration Step: this turn's attach is no longer "this turn".
    const next: GameState = { ...on, permanents: { ...on.permanents, brut: (({ attachedThisTurn: _gone, ...rest }) => rest)(on.permanents.brut!) } };
    expect(mightOf(next, "ally")).toBe(3);
    // Still attached, it has no [Equip] to use.
    expect(legalActions(next, "p1").some((a) => a.type === "activateAbility" && a.sourceId === "brut")).toBe(false);

    const slay: CardInstance = { ...unit("slay", { type: "spell" }), abilities: [{ ...activated([], kill(0)), targeting: { filters: [{ type: "unit" }] } }] };
    const armed: GameState = {
      ...next,
      cards: { ...next.cards, slay, heir: unit("heir", { might: 2 }) },
      players: { ...next.players, p1: { ...seatOf(next, "p1"), hand: ["slay"] } },
      permanents: { ...next.permanents, heir: { cardId: "heir", controller: "p1", exhausted: false, location: BASE, damage: 0 } },
    };
    const freed = settle(take(armed, { type: "playSpell", playerId: "p1", cardId: "slay", targets: ["ally"] })).state;
    expect(freed.permanents.ally).toBeUndefined();
    expect(freed.permanents.brut?.attachedTo).toBeUndefined();
    expect(freed.permanents.brut?.location).toEqual(BASE);

    const again = settle(take(freed, { type: "activateAbility", playerId: "p1", sourceId: "brut", abilityIndex: 0, targets: ["heir"] })).state;
    expect(mightOf(again, "heir")).toBe(5);
  });
});

describe("Svellsongur", () => {
  it("copies its unit's text, so the unit's own abilities count twice", () => {
    const proud = unit("proud", { might: 2, abilities: [{ kind: "passive", scope: { target: "self" }, modification: { layer: "arithmetic", op: "addMight", amount: 1 } }] });
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(calm.svellsongur, "sv"), proud],
      permanents: [{ cardId: "sv" }, { cardId: "proud" }],
    });
    expect(mightOf(state, "proud")).toBe(3);
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sv", abilityIndex: 0, targets: ["proud"] })).state;
    expect(mightOf(done, "proud")).toBe(4);
  });
});

describe("Forgefire Cape", () => {
  it("+3 Might; when its unit attacks, deals 2 to every enemy unit there", () => {
    const on = equipped(calm.forgefireCape, "cape");
    expect(mightOf(on, "ally")).toBe(5);
    const state: GameState = {
      ...on,
      cards: { ...on.cards, e1: unit("e1", { might: 9 }), e2: unit("e2", { might: 9 }) },
      permanents: {
        ...on.permanents,
        e1: { cardId: "e1", controller: "p2", exhausted: false, location: SOUTH, damage: 0 },
        e2: { cardId: "e2", controller: "p2", exhausted: false, location: SOUTH, damage: 0 },
      },
      battlefields: { ...on.battlefields, "bf-south": { cardId: "bf-south", controller: "p2", contestedBy: null } },
      battlefieldOrder: [...on.battlefieldOrder, "bf-south"],
    };
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: SOUTH }));
    const hit = done.events.filter((e) => e.type === "damageDealt" && e.amount === 2).map((e) => (e as { cardId: string }).cardId).sort();
    expect(hit).toEqual(["e1", "e2"]);
  });
});

describe("Rabadon's Deathcrown", () => {
  it("+3 Might, and your spells deal 3 Bonus Damage while it is attached", () => {
    const on = equipped(calm.rabadonsDeathcrown, "rd");
    expect(mightOf(on, "ally")).toBe(5);
    const zap: CardInstance = { ...unit("zap", { type: "spell" }), abilities: [{ ...activated([], dealDamage(2, 0)), targeting: { filters: [{ type: "unit" }] } }] };
    const state: GameState = {
      ...on,
      cards: { ...on.cards, zap, foe: unit("foe", { might: 9 }) },
      permanents: { ...on.permanents, foe: { cardId: "foe", controller: "p2", exhausted: false, location: { kind: "base", player: "p2" }, damage: 0 } },
      players: { ...on.players, p1: { ...seatOf(on, "p1"), hand: ["zap"] } },
    };
    expect(settle(play(state, "zap", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(5);
  });
});

describe("Shurelya's Requiem", () => {
  it("readies your units when played", () => {
    const state = makeState({
      p1: { hand: ["sr"], runePool: RICH },
      cards: [as(calm.shurelyasRequiem, "sr"), unit("a"), unit("b")],
      permanents: [{ cardId: "a", exhausted: true }, { cardId: "b", exhausted: true, location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sr" })).state;
    expect(done.permanents.a?.exhausted).toBe(false);
    expect(done.permanents.b?.exhausted).toBe(false);
  });
  it("+2 Might; your units where its unit is have [Ganking]", () => {
    const on = equipped(calm.shurelyasRequiem, "sr", NORTH);
    const state: GameState = {
      ...on,
      cards: { ...on.cards, near: unit("near"), far: unit("far") },
      permanents: {
        ...on.permanents,
        near: { cardId: "near", controller: "p1", exhausted: false, location: NORTH, damage: 0 },
        far: { cardId: "far", controller: "p1", exhausted: false, location: BASE, damage: 0 },
      },
    };
    expect(mightOf(state, "ally")).toBe(4);
    expect(keywordsOf(state, "near")).toContain("ganking");
    expect(keywordsOf(state, "far")).not.toContain("ganking");
  });
});

describe("Aphelios, Exalted", () => {
  it("attaching an Equipment to him: one mode, never one already chosen this turn", () => {
    const state = makeState({
      p1: { runeDeck: ["r1", "r2"], runePool: RICH },
      cards: [as(calm.apheliosExalted, "aph"), equipment("e1"), equipment("e2"), runeCard("r1", "calm"), runeCard("r2", "calm")],
      permanents: [{ cardId: "aph" }, { cardId: "e1" }, { cardId: "e2" }],
    });
    const attach = (s: GameState, gearId: string) =>
      take(s, { type: "activateAbility", playerId: "p1", sourceId: "aph", abilityIndex: 0, targets: [] });
    void attach;
    const equip = (s: GameState, gearId: string): GameState => {
      const withEquip: GameState = {
        ...s,
        cards: { ...s.cards, [gearId]: { ...s.cards[gearId]!, abilities: [{ kind: "activated", timing: "default", costs: [], targeting: { filters: [{ type: "unit", controller: "friendly" }] }, effect: { op: "attachSelf", targetIndex: 0 } }] } },
      };
      return untilAsked(take(withEquip, { type: "activateAbility", playerId: "p1", sourceId: gearId, abilityIndex: 0, targets: ["aph"] }).state);
    };
    const first = equip(state, "e1");
    expect(offered(first)).toEqual(expect.arrayContaining(["0", "1", "2"]));
    const channeled = settle({ state: first, events: [] }, naming("1")).state;
    expect(seatOf(channeled, "p1").runes).toEqual(["r1"]);
    const second = equip(channeled, "e2");
    expect(offered(second)).not.toContain("1");
  });
});

describe("Jax, Unmatched", () => {
  it("gives Equipment in your hand [Quick-Draw]: it can be played as a reaction and attaches as it is played", () => {
    const state = makeState({
      p1: { hand: ["blade"], runePool: RICH },
      cards: [as(calm.jaxUnmatched, "jax"), equipment("blade"), unit("ally")],
      permanents: [{ cardId: "jax" }, { cardId: "ally" }],
    });
    expect(keywordsOf(state, "blade")).toEqual(expect.arrayContaining(["quickDraw", "reaction"]));
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "blade" }), naming("ally")).state;
    expect(done.permanents.blade?.attachedTo).toBe("ally");
  });
  it("(erratad: \"everywhere\") Equipment on the board has it too", () => {
    const state = makeState({ cards: [as(calm.jaxUnmatched, "jax"), equipment("blade")], permanents: [{ cardId: "jax" }, { cardId: "blade" }] });
    expect(keywordsOf(state, "blade")).toContain("quickDraw");
  });
  it("only while Jax is on your board", () => {
    const state = makeState({ p1: { hand: ["blade"] }, cards: [equipment("blade")] });
    expect(keywordsOf(state, "blade")).not.toContain("quickDraw");
  });
});

describe("Azir, Ascendant", () => {
  const board = () =>
    makeState({
      p1: { runePool: RICH },
      cards: [as(calm.azirAscendant, "azir"), unit("ally"), equipment("spear")],
      permanents: [{ cardId: "azir" }, { cardId: "ally", location: NORTH }, { cardId: "spear", location: NORTH, attachedTo: "ally" }],
      battlefields: [["bf-north", "p1"]],
    });
  it("[Calm]: swaps places with a unit of yours and may take one of its Equipment; once a turn", () => {
    const done = settle(take(board(), { type: "activateAbility", playerId: "p1", sourceId: "azir", abilityIndex: 0, targets: ["ally"] }), naming("spear")).state;
    expect(done.permanents.azir?.location).toEqual(NORTH);
    expect(done.permanents.ally?.location).toEqual(BASE);
    expect(done.permanents.spear?.attachedTo).toBe("azir");
    expect(applyAction(done, { type: "activateAbility", playerId: "p1", sourceId: "azir", abilityIndex: 0, targets: ["ally"] }).ok).toBe(false);
  });
});

describe("Arise!", () => {
  it("a Sand Soldier per Equipment you control, two of them ready", () => {
    const state = makeState({
      p1: { hand: ["arise"], runePool: RICH },
      cards: [as(calm.arise, "arise"), equipment("e1"), equipment("e2"), equipment("e3")],
      permanents: [{ cardId: "e1" }, { cardId: "e2" }, { cardId: "e3" }],
    });
    const soldiers = unitsNamed(settle(play(state, "arise")).state, "Sand Soldier");
    expect(soldiers).toHaveLength(3);
    expect(soldiers.filter((s) => !s.exhausted)).toHaveLength(2);
  });
});

describe("Janna, Savior", () => {
  it("played: heals your units there, then moves an enemy unit from there to its base", () => {
    const state = makeState({
      p1: { hand: ["janna"], runePool: RICH },
      cards: [as(calm.jannaSavior, "janna"), unit("ally", { might: 3 }), unit("foe")],
      permanents: [{ cardId: "ally", location: NORTH, damage: 2 }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "janna", destination: NORTH }), naming("foe")).state;
    expect(done.permanents.ally?.damage).toBe(0);
    expect(done.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });
});

describe("Needlessly Large Yordle", () => {
  it("costs [2][Calm] less for each point you scored from holding this turn", () => {
    const base = makeState({ p1: { hand: ["nly"] }, cards: [as(calm.needlesslyLargeYordle, "nly")] });
    const priced = (held: number) => {
      const total = totalCostOf({ ...base, triggeredThisTurn: { "holdPoints:p1": held } }, "p1", "nly");
      return [total.energy, total.power.calm ?? 0];
    };
    expect(priced(0)).toEqual([10, 3]);
    expect(priced(2)).toEqual([6, 1]);
  });
  it("a hold is tallied as it scores", () => {
    const state = holding([unit("ally")], ["ally"]);
    expect(settle(take(state, { type: "endTurn", playerId: "p2" })).state.triggeredThisTurn["holdPoints:p1"]).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["calm-sfd"] ?? [])].sort());
  });
});
