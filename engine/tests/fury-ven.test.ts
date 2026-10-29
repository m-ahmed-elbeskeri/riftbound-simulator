import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, counterSpell, discard, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as fury from "../src/decks/fury-ven.js";
import { masterOfShadows, virtuoso } from "../src/decks/legends.js";
import { sweepFacedown } from "../src/hidden.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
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

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra });
const moveTo = (state: GameState, cardId: string, destination: Location = NORTH) =>
  take(state, { type: "standardMove", playerId: "p1", cardId, destination });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const runesOf = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);
/** p2 ends their turn, so p1's turn runs from Awaken through to their Main Phase. */
const intoMyTurn = (state: GameState, prefer?: (options: Action[]) => Action | undefined) =>
  settle(take({ ...state, turn: { player: "p2", phase: "main", number: 2 } }, { type: "endTurn", playerId: "p2" }), prefer).state;

// ---------------------------------------------------------------------------
// Attacking.
// ---------------------------------------------------------------------------

describe("Baccai Reaper", () => {
  it("when it attacks, you may pay [Fury] to give it [Assault 2] this turn", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(fury.baccaiReaper, "br"), unit("foe", { might: 1 })],
      permanents: [{ cardId: "br" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(moveTo(state, "br"), yes).state;
    expect(keywordsOf(done, "br")).toContain("assault");
    expect(characteristicsOf(done, "br").assault).toBe(2);
    // The [Fury] was paid.
    expect(seatOf(done, "p1").runePool.buckets[0]?.power.fury).toBe(8);
  });
  it("declining pays nothing and gives no [Assault]; it can't be taken without the [Fury]", () => {
    const board = (runePool = RICH) =>
      makeState({
        p1: { runePool },
        cards: [as(fury.baccaiReaper, "br"), unit("foe", { might: 9 })],
        permanents: [{ cardId: "br" }, { cardId: "foe", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      });
    let sawAssault = false;
    const declined = settle(moveTo(board(), "br"), (options, s) => {
      sawAssault ||= keywordsOf(s, "br").includes("assault");
      return options.find((a) => a.type === "decide" && a.perform === false);
    });
    expect(sawAssault).toBe(false);
    expect(declined.events.some((e) => e.type === "costPaid" && e.cardId === "br")).toBe(false);
    // With nothing to pay with, "yes" buys nothing.
    let broke = false;
    settle(moveTo(board(pool({ energy: 5 })), "br"), (options, s) => {
      broke ||= keywordsOf(s, "br").includes("assault");
      return yes(options);
    });
    expect(broke).toBe(false);
  });
});

describe("Twilight Reveler", () => {
  it("when it attacks, readies another friendly unit", () => {
    const state = makeState({
      cards: [as(fury.twilightReveler, "tr"), unit("ally"), unit("foe", { might: 1 })],
      permanents: [{ cardId: "tr" }, { cardId: "ally", exhausted: true }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    // "Another": the Reveler itself is never offered.
    let offeredSelf = false;
    const done = settle(moveTo(state, "tr"), (options) => {
      offeredSelf ||= naming("tr")(options) !== undefined;
      return naming("ally")(options);
    }).state;
    expect(offeredSelf).toBe(false);
    expect(done.permanents.ally?.exhausted).toBe(false);
  });
});

describe("Dune Surfer", () => {
  // p1 attacks a Tank and a 2-Might unit with 3 Might. R465.2.c.6 forces the
  // Tank to take it first; Dune Surfer lets p1 kill the other one instead.
  const attackWith = (attacker: CardInstance) => {
    const state = makeState({
      cards: [attacker, unit("tank", { might: 5, keywords: ["tank"] }), unit("weak", { might: 2 })],
      permanents: [
        { cardId: attacker.id },
        { cardId: "tank", controller: "p2", location: NORTH },
        { cardId: "weak", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(moveTo(state, attacker.id), (options, s) => (s.pending?.player === "p1" ? naming("weak")(options) : undefined)).state;
  };
  it("its controller ignores [Tank] while assigning combat damage there", () => {
    expect(attackWith(as(fury.duneSurfer, "ds")).permanents.weak).toBeUndefined();
    expect(attackWith(unit("plain", { might: 3 })).permanents.weak).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Moving.
// ---------------------------------------------------------------------------

describe("Blade Twirler", () => {
  const moving = (movedBefore: number, who = "p2") => {
    const base = makeState({
      p1: { mainDeck: ["m1", "m2"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(fury.bladeTwirler, "bt"), unit("e1"), unit("e2"), unit("m1"), unit("m2")],
      permanents: [{ cardId: "bt" }],
      battlefields: ["bf-north"],
    });
    const state: GameState = { ...base, permanents: { ...base.permanents, bt: { ...base.permanents.bt!, movesThisTurn: movedBefore } } };
    return settle(moveTo(state, "bt"), naming(who)).state;
  };
  it("the first time it moves each turn, a chosen player burns 1", () => {
    expect(seatOf(moving(0), "p2").trash).toEqual(["e1"]);
    expect(seatOf(moving(1), "p2").trash).toEqual([]);
  });
  it("any player may be chosen, its controller included", () => {
    const mine = moving(0, "p1");
    expect(seatOf(mine, "p1").trash).toEqual(["m1"]);
    expect(seatOf(mine, "p2").trash).toEqual([]);
  });
});

describe("Eclipse Dragon", () => {
  const moving = (runes: number) => {
    const state = makeState({
      p1: { mainDeck: ["d1"], runes: runesOf("r", runes) },
      cards: [as(fury.eclipseDragon, "ed"), unit("d1")],
      permanents: [{ cardId: "ed" }],
      battlefields: ["bf-north"],
    });
    return seatOf(settle(moveTo(state, "ed")).state, "p1").hand;
  };
  it("when it moves with 4 or fewer runes, draws 1", () => {
    expect(moving(4)).toEqual(["d1"]);
    expect(moving(5)).toEqual([]);
  });
  it("[Accelerate]: enters ready when the extra is paid", () => {
    const state = makeState({ p1: { hand: ["ed"], runePool: RICH }, cards: [as(fury.eclipseDragon, "ed")] });
    expect(settle(playUnit(state, "ed", { payOptional: true })).state.permanents.ed?.exhausted).toBe(false);
    expect(settle(playUnit(state, "ed")).state.permanents.ed?.exhausted).toBe(true);
  });
});

describe("Pendulum Blade", () => {
  it("[Equip] [Fury] (+1 Might); its unit gets +2 Might this turn when it moves to a battlefield", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(fury.pendulumBlade, "pb"), unit("host", { might: 2 })],
      permanents: [{ cardId: "pb" }, { cardId: "host" }],
      battlefields: ["bf-north"],
    });
    const equipped = settle(activate(state, "pb", 0, { targets: ["host"] })).state;
    expect(equipped.permanents.pb?.attachedTo).toBe("host");
    expect(mightOf(equipped, "host")).toBe(3);
    const moved = settle(moveTo(equipped, "host")).state;
    expect(mightOf(moved, "host")).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Runes and the Beginning Phase.
// ---------------------------------------------------------------------------

describe("Forsaken Baccai and Oasis Raider", () => {
  const begin = (card: CardInstance, id: string, theirRunes: number) =>
    intoMyTurn(
      makeState({
        p1: { mainDeck: ["d1", "d2"], runes: runesOf("m", 1) },
        p2: { runes: runesOf("t", theirRunes) },
        cards: [as(card, id), unit("d1"), unit("d2")],
        permanents: [{ cardId: id }],
      }),
    );
  it("Forsaken Baccai: +1 Might this turn while behind on runes", () => {
    expect(mightOf(begin(fury.forsakenBaccai, "fb", 2), "fb")).toBe(3);
    expect(mightOf(begin(fury.forsakenBaccai, "fb", 1), "fb")).toBe(2);
  });
  it("Oasis Raider: +2 Might and [Ganking] this turn while behind on runes", () => {
    const behind = begin(fury.oasisRaider, "or", 2);
    expect(mightOf(behind, "or")).toBe(6);
    expect(keywordsOf(behind, "or")).toContain("ganking");
    expect(keywordsOf(begin(fury.oasisRaider, "or", 0), "or")).not.toContain("ganking");
  });
});

describe("Draven, Showboat", () => {
  it("his Might is increased by your points", () => {
    const state = makeState({ p1: { points: 3 }, cards: [as(fury.dravenShowboat, "dr")], permanents: [{ cardId: "dr" }] });
    expect(mightOf(state, "dr")).toBe(6);
    expect(mightOf({ ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), points: 0 } } }, "dr")).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

describe("Baccai Sandspinner", () => {
  const board = (runes: number, energy: number) =>
    makeState({ p1: { runes: runesOf("r", runes), runePool: pool({ energy }) }, cards: [as(fury.baccaiSandspinner, "bs")], permanents: [{ cardId: "bs" }] });
  it("[Empower] [5], [3] less with 4 or fewer runes; empowered, [Deflect] and [Assault 2]", () => {
    expect(applyAction(board(5, 2), { type: "activateAbility", playerId: "p1", sourceId: "bs", abilityIndex: 3 }).ok).toBe(false);
    expect(applyAction(board(5, 5), { type: "activateAbility", playerId: "p1", sourceId: "bs", abilityIndex: 3 }).ok).toBe(true);
    const done = settle(take(board(4, 2), { type: "activateAbility", playerId: "p1", sourceId: "bs", abilityIndex: 3 })).state;
    expect(done.permanents.bs?.empowered).toBe(true);
    expect(keywordsOf(done, "bs")).toEqual(expect.arrayContaining(["deflect", "assault"]));
    expect(characteristicsOf(done, "bs").assault).toBe(2);
    expect(characteristicsOf(done, "bs").deflect).toBe(1);
    // Neither keyword before it is Empowered, and [2] was all the discounted cost took.
    expect(keywordsOf(board(4, 2), "bs")).not.toEqual(expect.arrayContaining(["deflect"]));
    expect(keywordsOf(board(4, 2), "bs")).not.toEqual(expect.arrayContaining(["assault"]));
    expect(applyAction(board(4, 1), { type: "activateAbility", playerId: "p1", sourceId: "bs", abilityIndex: 3 }).ok).toBe(false);
    // R827.1.c.1 — only while not Empowered.
    expect(applyAction({ ...done, players: { ...done.players, p1: { ...seatOf(done, "p1"), runePool: RICH } } }, { type: "activateAbility", playerId: "p1", sourceId: "bs", abilityIndex: 3 }).ok).toBe(false);
  });
});

describe("Punching Poro", () => {
  it("[Empower] by discarding 1; empowered, +1 Might", () => {
    const state = makeState({ p1: { hand: ["junk"] }, cards: [as(fury.punchingPoro, "pp"), unit("junk")], permanents: [{ cardId: "pp" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "pp", abilityIndex: 2, costChoices: [["junk"]] })).state;
    expect(done.permanents.pp?.empowered).toBe(true);
    expect(mightOf(done, "pp")).toBe(3);
    expect(seatOf(done, "p1").trash).toEqual(["junk"]);
  });
});

describe("Shadow Fiend", () => {
  it("[Empower] [2][Fury]; empowered, [Assault 3]", () => {
    const state = makeState({ p1: { runePool: pool({ energy: 2, power: { fury: 1 } }) }, cards: [as(fury.shadowFiend, "sf")], permanents: [{ cardId: "sf" }] });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sf", abilityIndex: 2 })).state;
    expect(done.permanents.sf?.empowered).toBe(true);
    expect(characteristicsOf(done, "sf").assault).toBe(3);
  });
});

describe("Rage Amplifier", () => {
  it("your units have +1 Might; +2 instead once it is empowered", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 6, power: { fury: 1 } }) },
      cards: [as(fury.rageAmplifier, "ra"), unit("ally", { might: 2 }), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ra" }, { cardId: "ally" }, { cardId: "foe", controller: "p2" }],
    });
    expect(mightOf(state, "ally")).toBe(3);
    expect(mightOf(state, "foe")).toBe(2);
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ra", abilityIndex: 3 })).state;
    expect(done.permanents.ra?.empowered).toBe(true);
    expect(mightOf(done, "ally")).toBe(4);
    expect(mightOf(done, "foe")).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Playing and the trash.
// ---------------------------------------------------------------------------

describe("Morgana, Vindictive", () => {
  it("[Ambush]; when played, deals a unit damage equal to the damage marked on it", () => {
    const state = makeState({
      p1: { hand: ["mo"], runePool: RICH },
      cards: [as(fury.morganaVindictive, "mo"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH, damage: 3 }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(keywordsOf({ ...state, permanents: { ...state.permanents, mo: { cardId: "mo", controller: "p1", exhausted: false, location: { kind: "base", player: "p1" }, damage: 0 } } }, "mo")).toContain("ambush");
    expect(settle(playUnit(state, "mo"), naming("foe")).state.permanents.foe?.damage).toBe(6);
  });
});

describe("Shadow Assassin", () => {
  const playing = (trash: string[]) => {
    const state = makeState({
      p1: { hand: ["sa"], trash, runePool: RICH },
      cards: [as(fury.shadowAssassin, "sa"), { ...fury.shadowAssassin, id: "sa2" }, unit("other")],
    });
    return settle(playUnit(state, "sa")).state.permanents.sa?.exhausted;
  };
  it("enters ready if a card with its name is in your trash", () => {
    expect(playing(["sa2"])).toBe(false);
    expect(playing(["other"])).toBe(true);
  });
});

describe("Vi, Destructive", () => {
  it("[Ganking]; recycle 1 from your trash: +1 Might this turn", () => {
    const state = makeState({ p1: { trash: ["old"], mainDeck: ["d1"] }, cards: [as(fury.viDestructive, "vi"), unit("old"), unit("d1")], permanents: [{ cardId: "vi" }] });
    expect(keywordsOf(state, "vi")).toContain("ganking");
    const done = settle(activate(state, "vi", 0, { costChoices: [["old"]] })).state;
    expect(mightOf(done, "vi")).toBe(4);
    expect(seatOf(done, "p1").trash).toEqual([]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1", "old"]);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Consuming Curse", () => {
  const cast = (trash: string[]) => {
    const state = makeState({
      p1: { hand: ["cc"], trash, runePool: RICH },
      cards: [as(fury.consumingCurse, "cc"), { ...fury.consumingCurse, id: "cc2" }, { ...fury.consumingCurse, id: "cc3" }, unit("junk"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(play(state, "cc", { targets: ["foe"] })).state.permanents.foe?.damage;
  };
  it("deals 2 to a unit at a battlefield, +1 Bonus Damage per copy in your trash", () => {
    expect(cast([])).toBe(2);
    expect(cast(["junk"])).toBe(2);
    expect(cast(["cc2", "cc3", "junk"])).toBe(4);
  });
});

describe("Decree of Rage", () => {
  const board = () =>
    makeState({
      p1: { hand: ["dr"], runePool: RICH },
      cards: [as(fury.decreeOfRage, "dr"), unit("calmFoe", { might: 9, domains: ["calm"] }), unit("furyFoe", { might: 9, domains: ["fury"] })],
      permanents: [{ cardId: "calmFoe", controller: "p2" }, { cardId: "furyFoe", controller: "p2" }],
    });
  it("deals 4 to an enemy Calm unit, and only a Calm one", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "dr", targets: ["furyFoe"] }).ok).toBe(false);
    expect(settle(play(board(), "dr", { targets: ["calmFoe"] })).state.permanents.calmFoe?.damage).toBe(4);
  });
  it("can't be countered", () => {
    const onChain = play(board(), "dr", { targets: ["calmFoe"] }).state;
    const tried = execute(onChain, counterSpell(0), { controller: "p2", sourceId: "x", targets: ["dr"] }).state;
    expect(tried.chain.some((item) => item.kind === "spell" && item.cardId === "dr")).toBe(true);
  });
});

describe("Ruthless Strike", () => {
  const cast = (extra: Partial<Extract<Action, { type: "playSpell" }>>) => {
    const state = makeState({
      p1: { hand: ["rs", "junk"], runePool: RICH },
      cards: [as(fury.ruthlessStrike, "rs"), unit("junk"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(play(state, "rs", { targets: ["foe"], ...extra })).state;
  };
  it("deals 3 to a unit at a battlefield, or 5 if you discarded 1 as you played it", () => {
    expect(cast({}).permanents.foe?.damage).toBe(3);
    const paid = cast({ payOptional: true, costChoices: [["junk"]] });
    expect(paid.permanents.foe?.damage).toBe(5);
    expect(seatOf(paid, "p1").trash).toContain("junk");
  });
});

// ---------------------------------------------------------------------------
// Endless Riches.
// ---------------------------------------------------------------------------

describe("Endless Riches", () => {
  const deck = runesOf("deck", 8);
  const withRiches = (extra: Partial<GameState["players"]["p1"]> = {}, more: CardInstance[] = []) =>
    makeState({
      p1: { mainDeck: [...deck], runePool: RICH, ...extra },
      cards: [as(fury.endlessRiches, "er"), ...deck.map((id) => unit(id)), unit("h1"), unit("t1"), ...more],
      permanents: [{ cardId: "er" }],
    });

  it("when played, banishes your hand and trash, then burns 7", () => {
    const state = makeState({
      p1: { hand: ["er", "h1"], trash: ["t1"], mainDeck: [...deck], runePool: RICH },
      cards: [as(fury.endlessRiches, "er"), ...deck.map((id) => unit(id)), unit("h1"), unit("t1")],
    });
    const done = settle(playUnit(state, "er")).state;
    expect(seatOf(done, "p1").hand).toEqual([]);
    expect(seatOf(done, "p1").banished).toEqual(expect.arrayContaining(["h1", "t1"]));
    // Burned out of the Main Deck, so the replacement leaves them in the trash.
    expect(seatOf(done, "p1").trash).toEqual(deck.slice(0, 7));
    expect(seatOf(done, "p1").mainDeck).toEqual(deck.slice(7));
  });

  it("skip your Draw Phase", () => {
    const skipped = intoMyTurn(withRiches());
    expect(seatOf(skipped, "p1").hand).toEqual([]);
    const plain = makeState({ p1: { mainDeck: [...deck] }, cards: deck.map((id) => unit(id)) });
    expect(seatOf(intoMyTurn(plain), "p1").hand).toEqual(["deck0"]);
  });

  it("you may play cards from your trash, paying their costs", () => {
    const priced = unit("t1", { cost: { energy: 2, power: {}, anyPower: 0 } });
    const state = makeState({ p1: { trash: ["t1"], runePool: RICH }, cards: [as(fury.endlessRiches, "er"), priced], permanents: [{ cardId: "er" }] });
    const done = settle(playUnit(state, "t1")).state;
    expect(done.permanents.t1).toBeDefined();
    expect(seatOf(done, "p1").trash).toEqual([]);
    const without = makeState({ p1: { trash: ["t1"], runePool: RICH }, cards: [priced] });
    expect(applyAction(without, { type: "playUnitFromHand", playerId: "p1", cardId: "t1" }).ok).toBe(false);
    // Costs are paid as normal: no Energy, no play.
    expect(applyAction({ ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), runePool: pool({ energy: 1 }) } } }, { type: "playUnitFromHand", playerId: "p1", cardId: "t1" }).ok).toBe(false);
    expect(seatOf(done, "p1").runePool.buckets[0]?.energy).toBe(28);
  });

  it("a spell or gear in your trash is playable too, is offered by legalActions, and a spell is banished after", () => {
    const zap = { ...spellDoing("zap", { op: "dealDamage", amount: 2, targetIndex: 0 }, [{ type: "unit" }]), cost: { energy: 1, power: {}, anyPower: 0 } };
    const trinket = unit("trinket", { type: "gear" });
    const state = makeState({
      p1: { trash: ["zap", "trinket"], runePool: RICH },
      cards: [as(fury.endlessRiches, "er"), zap, trinket, unit("foe", { might: 9 })],
      permanents: [{ cardId: "er" }, { cardId: "foe", controller: "p2" }],
    });
    const offered = legalActions(state, "p1");
    expect(offered.some((a) => a.type === "playSpell" && a.cardId === "zap")).toBe(true);
    expect(offered.some((a) => a.type === "playUnitFromHand" && a.cardId === "trinket")).toBe(true);
    // The opponent's trash is not opened, and neither is yours without the gear in play.
    const bare = makeState({ p1: { trash: ["zap"], runePool: RICH }, cards: [zap, unit("foe", { might: 9 })], permanents: [{ cardId: "foe", controller: "p2" }] });
    expect(legalActions(bare, "p1").some((a) => a.type === "playSpell" && a.cardId === "zap")).toBe(false);

    const cast = settle(play(state, "zap", { targets: ["foe"] })).state;
    expect(cast.permanents.foe?.damage).toBe(2);
    // It left the chain for the trash, so it is banished instead.
    expect(seatOf(cast, "p1").trash).toEqual(["trinket"]);
    expect(seatOf(cast, "p1").banished).toEqual(["zap"]);

    const geared = settle(playUnit(state, "trinket")).state;
    expect(geared.permanents.trinket).toBeDefined();
    expect(seatOf(geared, "p1").trash).toEqual(["zap"]);
  });

  it("Virtuoso's four banished spells, put in their trash, stay banished", () => {
    const spell = (id: string): CardInstance => ({ ...spellDoing(id, { op: "draw", count: 0 } as Effect), cost: { energy: 4, power: {}, anyPower: 0 } });
    const base = makeState({
      p1: { legend: "jhin", hand: ["big"], banished: ["s1", "s2", "s3"], mainDeck: ["d1"], runeDeck: ["r1", "r2", "r3", "r4"], runePool: RICH },
      cards: [
        as(fury.endlessRiches, "er"),
        { ...virtuoso, id: "jhin" },
        ...["big", "s1", "s2", "s3"].map(spell),
        unit("d1"),
        ...["r1", "r2", "r3", "r4"].map((id) => runeCard(id, "fury")),
      ],
      permanents: [{ cardId: "er" }],
    });
    const done = settle(play({ ...base, banishedWith: { jhin: ["s1", "s2", "s3"] } }, "big"), yes).state;
    expect(done.banishedWith?.jhin).toEqual([]);
    expect(seatOf(done, "p1").trash).toEqual([]);
    expect(seatOf(done, "p1").banished).toEqual(expect.arrayContaining(["s1", "s2", "s3", "big"]));
    // The rest of Virtuoso's payoff still happens.
    expect(seatOf(done, "p1").runes).toHaveLength(4);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });

  it("an opponent's cards still go to their own trash", () => {
    const slay = spellDoing("slay", kill(0), [{ type: "unit" }]);
    const state = makeState({
      p1: { hand: ["slay"], runePool: RICH },
      cards: [as(fury.endlessRiches, "er"), slay, unit("foe")],
      permanents: [{ cardId: "er" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(play(state, "slay", { targets: ["foe"] })).state;
    expect(seatOf(done, "p2").trash).toEqual(["foe"]);
    expect(seatOf(done, "p2").banished).toEqual([]);
  });

  it("a card that would go to your trash from anywhere but the Main Deck is banished instead", () => {
    const dump = spellDoing("dump", discard(1));
    const discarded = settle(play(withRiches({ hand: ["dump", "h1"] }, [dump]), "dump")).state;
    // The discarded card and the resolved spell, both.
    expect(seatOf(discarded, "p1").banished).toEqual(expect.arrayContaining(["h1", "dump"]));
    expect(seatOf(discarded, "p1").trash).toEqual([]);

    const slay = spellDoing("slay", kill(0), [{ type: "unit" }]);
    const base = withRiches({ hand: ["slay"] }, [slay, unit("ally")]);
    const killed = settle(play({ ...base, permanents: { ...base.permanents, ally: { cardId: "ally", controller: "p1", exhausted: false, location: { kind: "base", player: "p1" }, damage: 0 } } }, "slay", { targets: ["ally"] })).state;
    expect(seatOf(killed, "p1").banished).toEqual(expect.arrayContaining(["ally", "slay"]));
    expect(seatOf(killed, "p1").trash).toEqual([]);
  });

  // R427 — banished instead of trashed is a banish, so "when you banish a
  // card you own" (Master of Shadows) sees each one.
  describe("a card banished instead of trashed is a banish", () => {
    const banishedIn = (events: GameEvent[]) => events.flatMap((e) => (e.type === "banished" ? [e.cardId] : []));
    const withMaster = (extra: Partial<GameState["players"]["p1"]>, more: CardInstance[], permanents: string[] = []) =>
      makeState({
        p1: { legend: "mos", runePool: RICH, ...extra },
        cards: [as(fury.endlessRiches, "er"), { ...masterOfShadows, id: "mos" }, ...more],
        permanents: [{ cardId: "er" }, ...permanents.map((cardId) => ({ cardId }))],
      });

    it("a resolved spell leaving the chain: Master of Shadows is empowered", () => {
      const noop = spellDoing("noop", { op: "draw", count: 0 } as Effect);
      const run = settle(play(withMaster({ hand: ["noop"] }, [noop]), "noop"));
      expect(banishedIn(run.events)).toEqual(["noop"]);
      expect(run.events.filter((e) => e.type === "abilityTriggered" && e.cardId === "mos")).toHaveLength(1);
      expect(seatOf(run.state, "p1").legendEmpowered).toBe(true);
    });
    it("without Endless Riches the same spell goes to the trash: no banish, no empower", () => {
      const noop = spellDoing("noop", { op: "draw", count: 0 } as Effect);
      const state = makeState({ p1: { legend: "mos", hand: ["noop"], runePool: RICH }, cards: [{ ...masterOfShadows, id: "mos" }, noop] });
      const run = settle(play(state, "noop"));
      expect(banishedIn(run.events)).toEqual([]);
      expect(seatOf(run.state, "p1").legendEmpowered).not.toBe(true);
    });
    it("an opponent's card going to their own trash is not your banish", () => {
      const slay = spellDoing("slay", kill(0), [{ type: "unit" }]);
      const base = withMaster({ hand: ["slay"] }, [slay, unit("foe")]);
      const state: GameState = { ...base, permanents: { ...base.permanents, foe: { cardId: "foe", controller: "p2", exhausted: false, location: { kind: "base", player: "p2" }, damage: 0 } } };
      const run = settle(play(state, "slay", { targets: ["foe"] }));
      // Only the spell itself.
      expect(banishedIn(run.events)).toEqual(["slay"]);
    });
    it("a unit of yours that dies", () => {
      const slay = spellDoing("slay", kill(0), [{ type: "unit" }]);
      const run = settle(play(withMaster({ hand: ["slay"] }, [slay, unit("ally")], ["ally"]), "slay", { targets: ["ally"] }));
      expect(banishedIn(run.events).sort()).toEqual(["ally", "slay"]);
    });
    it("a card discarded by an effect", () => {
      const state = withMaster({ hand: ["h1", "h2"] }, [unit("h1"), unit("h2")]);
      const asked = execute(state, discard(1), { controller: "p1", sourceId: "er", targets: [] });
      const done = asked.pause === undefined ? asked : execute(asked.state, asked.pause.resume, { ...asked.pause.context, answer: ["h2"] });
      expect(done.events.map((e) => e.type)).toEqual(["cardDiscarded", "banished"]);
      expect(banishedIn(done.events)).toEqual(["h2"]);
      expect(seatOf(done.state, "p1").banished).toEqual(["h2"]);
    });
    it("a card discarded off the front of the hand (discardOne)", () => {
      const state = withMaster({ hand: ["h1"] }, [unit("h1")]);
      const done = execute(state, { op: "branchOnCardType", of: "discardOne", arms: {} }, { controller: "p1", sourceId: "er", targets: [] });
      expect(banishedIn(done.events)).toEqual(["h1"]);
    });
    it("a card discarded as a chosen cost", () => {
      const payer = unit("payer", { abilities: [activated([{ kind: "chosen", does: "discard", count: 1 }], { op: "draw", count: 0 } as Effect)] });
      const state = withMaster({ hand: ["h1"] }, [payer, unit("h1")], ["payer"]);
      const paid = activate(state, "payer", 0, { costChoices: [["h1"]] });
      expect(banishedIn(paid.events)).toEqual(["h1"]);
      expect(seatOf(settle(paid).state, "p1").legendEmpowered).toBe(true);
    });
    it("a hidden card swept off a battlefield you no longer control (R323.7)", () => {
      const base = withMaster({}, [unit("secret", { keywords: ["hidden"] })]);
      const state: GameState = {
        ...base,
        battlefieldOrder: ["bf-north"],
        battlefields: { "bf-north": { cardId: "bf-north", controller: "p2", contestedBy: null } },
        facedown: { "bf-north": { cardId: "secret", controller: "p1", hiddenOnTurn: 0 } },
      };
      const swept = sweepFacedown(state);
      expect(seatOf(swept.state, "p1").banished).toEqual(["secret"]);
      expect(banishedIn(swept.events)).toEqual(["secret"]);
    });
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["fury-ven"] ?? [])].sort());
  });
});
