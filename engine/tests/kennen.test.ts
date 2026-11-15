import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { flowCostsOf, totalCostOf } from "../src/costing.js";
import { totals } from "../src/cost.js";
import { legalTargets, NO_TARGET } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { playZonesFor } from "../src/zones.js";
import type {
  CardId,
  CardInstance,
  GameState,
  Location,
  PlayerId,
} from "../src/state.js";
import {
  baronNashor,
  decreeOfUnity,
  existentialDread,
  ezrealProdigy,
  heartOfTheTempest,
  kennenStormOfShuriken,
  lacerate,
  lightningRush,
  minefield,
  ravenbloomPrefect,
  rhasaTheSunderer,
  salvage,
  sealOfDiscord,
  shadowOrderDisciple,
  shadowsOfThePast,
  shadowTemple,
  tailCloakedMatriarch,
  theHarrowing,
  tornadoWarrior,
  treasureHunter,
  zaunWarrens,
} from "../src/decks/kennen.js";
import {
  fizzTrickster,
  flash,
  hardBargain,
  lastRites,
  rideTheWind,
  travelingMerchant,
} from "../src/decks/diana.js";
import {
  gust,
  rebuke,
  starCrossed,
  switcheroo,
  tideturner,
} from "../src/decks/vex.js";
import { DECK_LISTS, instantiate } from "../src/decks/index.js";
import { validateDeck } from "../src/deck.js";
import { resolveTop, cost, makeState, pool, unit, runeCard } from "./fixtures.js";

/**
 * Deck 8 — Heart of the Tempest (Kennen). One block per card, each driving
 * the card through `applyAction` the way a game would and checking what its
 * printed text says happens — including the pieces that are easy to get
 * nearly right: a [Flow] spell cast from the trash is banished rather than
 * trashed again, a Burn takes from the top, Existential Dread's repeat returns
 * the unit its first execution stunned.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const P1_BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({
  energy: 30,
  power: { chaos: 9, order: 9 },
  universalPower: 9,
});

function take(
  state: GameState,
  action: Action,
): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) {
    throw new Error(`refused ${action.type}: ${result.reason}`);
  }
  return { state: result.state, events: result.events };
}

/**
 * Plays out whatever is left — answers, priority passes, focus passes — with
 * `prefer` picking an answer where one is wanted, and the first legal one
 * otherwise. Every event on the way is kept.
 */
function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[], state: GameState) => Action | undefined = () =>
    undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter(
        (action) => action.type === "decide",
      );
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

/** An answer naming `id`, for `settle`. */
const naming =
  (id: CardId) =>
  (options: Action[]): Action | undefined =>
    options.find(
      (action) => action.type === "decide" && action.targets?.includes(id),
    );

/** "Yes" to a "you may", for `settle`. */
const yes = (options: Action[]): Action | undefined =>
  options.find((action) => action.type === "decide" && action.perform === true);
const no = (options: Action[]): Action | undefined =>
  options.find((action) => action.type === "decide" && action.perform === false);

const triggered = (events: GameEvent[], cardId: CardId): boolean =>
  events.some(
    (event) => event.type === "abilityTriggered" && event.cardId === cardId,
  );

function as(card: CardInstance, id: string): CardInstance {
  return { ...card, id };
}

/** A card with a type and a cost, standing in for whatever sits in a trash. */
function spellCard(id: string, energy = 1): CardInstance {
  return { ...unit(id), type: "spell", cost: cost({ energy }) };
}

function theirTurn(state: GameState, number = 2): GameState {
  return { ...state, turn: { player: "p2", phase: "main", number } };
}

// ---------------------------------------------------------------------------
// The list itself.
// ---------------------------------------------------------------------------

describe("the Kennen list", () => {
  const list = DECK_LISTS.find((each) => each.legend.id === "heart-of-the-tempest")!;

  it("is registered, legal (R103) and forty cards with the champion in it", () => {
    expect(list).toBeDefined();
    const seated = instantiate(list, "p1");
    const registry = Object.fromEntries(seated.cards.map((card) => [card.id, card]));
    expect(validateDeck(seated.deck, registry)).toEqual([]);
    expect(seated.deck.mainDeck).toHaveLength(40);
    expect(seated.deck.runeDeck).toHaveLength(12);
  });

  it("links champions by Kennen alone: a Yordle is not its champion (R133.8.b)", () => {
    const seated = instantiate(list, "p1");
    const registry = Object.fromEntries(seated.cards.map((card) => [card.id, card]));
    // Fizz, Trickster is a Yordle champion unit already in the list.
    const fizz = seated.deck.mainDeck.find((id) => registry[id]?.name === fizzTrickster.name)!;
    expect(validateDeck({ ...seated.deck, champion: fizz }, registry)).toContain(
      "championTagMismatch",
    );
  });

  it("holds the exact list", () => {
    const counts = Object.fromEntries(list.main.map(([card, n]) => [card.name, n]));
    expect(counts).toEqual({
      "Kennen, Storm of Shuriken": 1,
      "Traveling Merchant": 3,
      // Rhasa the Sunderer, banned on 23 Nov 2026, became two Gust and a
      // Star-Crossed (rift/bans.py's repair rule).
      "Seal of Discord": 3,
      "Shadow Order Disciple": 3,
      "Lightning Rush": 3,
      Switcheroo: 2,
      "Last Rites": 2,
      "Star-Crossed": 3,
      "Tornado Warrior": 2,
      "Tail-Cloaked Matriarch": 2,
      Gust: 3,
      "Ride the Wind": 1,
      "The Harrowing": 1,
      Tideturner: 1,
      Salvage: 1,
      Flash: 1,
      "Treasure Hunter": 1,
      "Existential Dread": 1,
      "Baron Nashor": 1,
      "Shadows of the Past": 1,
      "Fizz, Trickster": 2,
      "Ezreal, Prodigy": 2,
    });
    expect(list.battlefields.map((card) => card.name)).toEqual([
      "Zaun Warrens",
      "Minefield",
      "Shadow Temple",
    ]);
    expect(list.runes).toEqual([["chaos", 9], ["order", 3]]);
  });
});

// ---------------------------------------------------------------------------
// Heart of the Tempest.
// ---------------------------------------------------------------------------

describe("Heart of the Tempest", () => {
  function board(extra: Partial<Parameters<typeof makeState>[0]> = {}): GameState {
    return makeState({
      p1: {
        legend: "legend",
        champion: "kennen",
        hand: ["merchant"],
        trash: ["rush"],
        mainDeck: ["d1", "d2", "d3", "d4", "d5"],
        runePool: RICH,
      },
      p2: { mainDeck: ["e1"] },
      cards: [
        as(heartOfTheTempest, "legend"),
        as(kennenStormOfShuriken, "kennen"),
        as(travelingMerchant, "merchant"),
        as(lightningRush, "rush"),
        unit("ally", { might: 3 }),
        unit("foe", { might: 3 }),
        ...["d1", "d2", "d3", "d4", "d5", "e1"].map((id) => unit(id)),
      ],
      permanents: [
        { cardId: "ally", controller: "p1", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
      ...extra,
    });
  }

  it("is empowered when the champion is played from its Champion Zone (R419.1.a)", () => {
    const played = take(board(), {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "kennen",
    });
    expect(triggered(played.events, "legend")).toBe(true);
    const done = settle(played);
    expect(done.state.players.p1?.legendEmpowered).toBe(true);
  });

  it("is not empowered by a card played from the hand", () => {
    const played = take(board(), {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "merchant",
    });
    expect(triggered(played.events, "legend")).toBe(false);
  });

  it("is empowered by a [Flow] spell played from the trash, once it has resolved (R420.4.a)", () => {
    const played = settle(take(board(), {
      type: "playSpell",
      playerId: "p1",
      cardId: "rush",
      playFrom: 0,
    }));
    expect(triggered(played.events, "legend")).toBe(true);
  });

  it("disempowers and exhausts to give a unit [Assault 2] this turn", () => {
    const state = board({});
    const empowered: GameState = {
      ...state,
      players: {
        ...state.players,
        p1: { ...state.players.p1!, legendEmpowered: true },
      },
    };
    const used = resolveTop(take(empowered, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "legend",
      abilityIndex: 1,
      targets: ["foe"],
    }));
    expect(used.state.players.p1?.legendEmpowered).toBe(false);
    expect(used.state.players.p1?.legendExhausted).toBe(true);
    // R807 — Assault is Might only while attacking, and any unit may be chosen.
    expect(characteristicsOf(used.state, "foe").assault).toBe(2);
    expect(mightOf(used.state, "foe")).toBe(3);
    const attacking: GameState = {
      ...used.state,
      permanents: {
        ...used.state.permanents,
        foe: { ...used.state.permanents.foe!, designation: "attacker" },
      },
    };
    expect(mightOf(attacking, "foe")).toBe(5);
  });

  it("cannot pay 'Disempower me' when not Empowered (R442.1.a)", () => {
    const result = applyAction(board(), {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "legend",
      abilityIndex: 1,
      targets: ["ally"],
    });
    expect(result.ok).toBe(false);
    expect(legalActions(board(), "p1").some(
      (action) => action.type === "activateAbility" && action.sourceId === "legend",
    )).toBe(false);
  });

  it("is an [Action]: on an opponent's turn only in a showdown (R806.1.c.2)", () => {
    const state = board();
    const ready: GameState = theirTurn({
      ...state,
      players: {
        ...state.players,
        p1: { ...state.players.p1!, legendEmpowered: true },
      },
    });
    const activate: Action = {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "legend",
      abilityIndex: 1,
      targets: ["ally"],
    };
    expect(applyAction(ready, activate).ok).toBe(false);
    const inShowdown: GameState = {
      ...ready,
      showdown: {
        battlefieldId: "bf-north",
        attacker: "p2",
        focus: "p1",
        consecutivePasses: 0,
      },
    };
    expect(applyAction(inShowdown, activate).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Kennen, Storm of Shuriken.
// ---------------------------------------------------------------------------

describe("Kennen, Storm of Shuriken", () => {
  it("burns the top 2 of his controller's Main Deck when played", () => {
    const state = makeState({
      p1: { hand: ["kennen"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(kennenStormOfShuriken, "kennen"), unit("d1"), unit("d2"), unit("d3")],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(
      take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "kennen" }),
    );
    expect(done.state.players.p1?.trash).toEqual(["d1", "d2"]);
    expect(done.state.players.p1?.mainDeck).toEqual(["d3"]);
    expect(done.events.filter((event) => event.type === "cardBurned")).toHaveLength(2);
  });

  function conquering(trash: CardId[]): GameState {
    return makeState({
      p1: { trash, mainDeck: ["d1", "d2"], runePool: RICH, hand: [] },
      p2: { mainDeck: ["e1"] },
      cards: [
        as(kennenStormOfShuriken, "kennen"),
        as(salvage, "salvage"),
        as(lacerate, "lacerate"),
        unit("dead"),
        unit("trinket-holder"),
        ...["d1", "d2", "e1"].map((id) => unit(id)),
      ],
      permanents: [{ cardId: "kennen", controller: "p1" }],
      battlefields: ["bf-north", "bf-south"],
    });
  }

  function conquer(state: GameState, prefer?: (options: Action[]) => Action | undefined) {
    return settle(
      take(state, {
        type: "standardMove",
        playerId: "p1",
        cardId: "kennen",
        destination: NORTH,
      }),
      prefer,
    );
  }

  it("gives a spell in the trash [Flow] equal to its cost when he conquers", () => {
    const done = conquer(conquering(["dead", "salvage"]));
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(triggered(done.events, "kennen")).toBe(true);
    // Salvage is [2][Order], so its Flow is exactly that.
    expect(flowCostsOf(done.state, "salvage", "p1")).toEqual([
      [{ kind: "pay", cost: salvage.cost }],
    ]);
    const zone = playZonesFor(done.state, "p1", "salvage")[0];
    expect(zone?.source).toBe("trash");
    expect(zone?.alternateCost).toEqual(salvage.cost);
  });

  it("lets that spell be played from the trash for it, then banishes it (R829.1.b)", () => {
    const granted = conquer(conquering(["salvage"])).state;
    const cast = settle(
      take(granted, {
        type: "playSpell",
        playerId: "p1",
        cardId: "salvage",
        targets: [NO_TARGET],
        playFrom: 0,
      }),
    );
    expect(cast.state.players.p1?.banished).toContain("salvage");
    expect(cast.state.players.p1?.trash).not.toContain("salvage");
  });

  it("asks which spell when there is more than one, and a Flow spell gets a second Flow", () => {
    const done = conquer(conquering(["salvage", "lacerate"]), naming("lacerate"));
    // R829.1.c.3 — Lacerate's own [4][Order][Order] and now [2][Order] too.
    expect(flowCostsOf(done.state, "lacerate", "p1")).toHaveLength(2);
    expect(flowCostsOf(done.state, "salvage", "p1")).toHaveLength(0);
    expect(playZonesFor(done.state, "p1", "lacerate")).toHaveLength(2);
  });

  it("gives the Flow for this turn only (R317.2.c)", () => {
    const granted = conquer(conquering(["salvage"])).state;
    const ended = take(granted, { type: "endTurn", playerId: "p1" }).state;
    expect(flowCostsOf(ended, "salvage", "p1")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Rhasa the Sunderer.
// ---------------------------------------------------------------------------

describe("Rhasa the Sunderer", () => {
  const priced = (trash: number) =>
    totalCostOf(
      makeState({
        p1: { hand: ["rhasa"], trash: Array.from({ length: trash }, (_, i) => `t${i}`) },
        cards: [as(rhasaTheSunderer, "rhasa")],
      }),
      "p1",
      "rhasa",
    );

  it("costs [1] less for each card in its controller's trash, never below zero", () => {
    expect(priced(0)).toEqual({ energy: 10, power: { chaos: 1 }, anyPower: 0 });
    expect(priced(4).energy).toBe(6);
    expect(priced(10).energy).toBe(0);
    expect(priced(15).energy).toBe(0);
    // Only the Energy: its [Chaos] is always owed.
    expect(priced(15).power).toEqual({ chaos: 1 });
  });

  it("can be played for what is left once the trash is full enough", () => {
    const state = makeState({
      p1: {
        hand: ["rhasa"],
        trash: Array.from({ length: 8 }, (_, i) => `t${i}`),
        runePool: pool({ energy: 2, power: { chaos: 1 } }),
      },
      cards: [as(rhasaTheSunderer, "rhasa")],
    });
    const played = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "rhasa" });
    expect(played.state.permanents.rhasa).toBeDefined();
    expect(mightOf(played.state, "rhasa")).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// Seal of Discord.
// ---------------------------------------------------------------------------

describe("Seal of Discord", () => {
  it("exhausts to add one Chaos Power, and cannot while exhausted", () => {
    const state = makeState({
      p1: { hand: ["seal"], runePool: pool({ power: { chaos: 1 } }) },
      cards: [as(sealOfDiscord, "seal")],
    });
    // [Chaos] to play; R359.2.d — gear enters ready.
    const played = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "seal" });
    expect(played.state.permanents.seal?.exhausted).toBe(false);
    expect(totals(played.state.players.p1!.runePool).power.chaos ?? 0).toBe(0);
    const tapped = take(played.state, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "seal",
      abilityIndex: 0,
    });
    expect(totals(tapped.state.players.p1!.runePool).power.chaos).toBe(1);
    expect(tapped.state.permanents.seal?.exhausted).toBe(true);
    expect(
      applyAction(tapped.state, {
        type: "activateAbility",
        playerId: "p1",
        sourceId: "seal",
        abilityIndex: 0,
      }).ok,
    ).toBe(false);
  });

  it("is a [Reaction]: usable on the opponent's turn", () => {
    const state = theirTurn(
      makeState({
        cards: [as(sealOfDiscord, "seal")],
        permanents: [{ cardId: "seal", controller: "p1" }],
      }),
    );
    expect(
      applyAction(state, {
        type: "activateAbility",
        playerId: "p1",
        sourceId: "seal",
        abilityIndex: 0,
      }).ok,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Shadow Order Disciple.
// ---------------------------------------------------------------------------

describe("Shadow Order Disciple", () => {
  function moving(): { state: GameState; events: GameEvent[] } {
    const state = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [as(shadowOrderDisciple, "disciple"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "disciple", controller: "p1" }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    return take(state, {
      type: "standardMove",
      playerId: "p1",
      cardId: "disciple",
      destination: NORTH,
    });
  }

  it("may burn 1 when it moves, and then has +1 [M] this turn", () => {
    const done = settle(moving(), yes);
    expect(done.state.players.p1?.trash).toEqual(["d1"]);
    expect(mightOf(done.state, "disciple")).toBe(3);
  });

  it("does neither when its controller declines", () => {
    const done = settle(moving(), no);
    expect(done.state.players.p1?.trash).toEqual([]);
    expect(mightOf(done.state, "disciple")).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Lightning Rush.
// ---------------------------------------------------------------------------

describe("Lightning Rush", () => {
  function board(where: "hand" | "trash", runePool = RICH): GameState {
    return makeState({
      p1: {
        hand: where === "hand" ? ["rush"] : [],
        trash: where === "trash" ? ["rush"] : [],
        mainDeck: ["d1", "d2", "d3", "d4"],
        runePool,
      },
      cards: [as(lightningRush, "rush"), ...["d1", "d2", "d3", "d4"].map((id) => unit(id))],
    });
  }

  it("draws one of the top 3 and puts the other two into the trash", () => {
    const cast = take(board("hand"), { type: "playSpell", playerId: "p1", cardId: "rush" });
    const done = settle(cast, naming("d2"));
    expect(done.state.players.p1?.hand).toEqual(["d2"]);
    expect([...done.state.players.p1!.trash].sort()).toEqual(["d1", "d3", "rush"]);
    expect(done.state.players.p1?.mainDeck).toEqual(["d4"]);
  });

  it("may choose none, and then all three go to the trash", () => {
    const cast = take(board("hand"), { type: "playSpell", playerId: "p1", cardId: "rush" });
    const done = settle(cast, naming(NO_TARGET));
    expect(done.state.players.p1?.hand).toEqual([]);
    expect([...done.state.players.p1!.trash].sort()).toEqual(["d1", "d2", "d3", "rush"]);
  });

  it("has [Flow] [2][A]: played from the trash for that, then banished", () => {
    const state = board("trash", pool({ energy: 2, universalPower: 1 }));
    expect(playZonesFor(state, "p1", "rush")[0]?.alternateCost).toEqual(
      cost({ energy: 2, anyPower: 1 }),
    );
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "rush", playFrom: 0 }),
      naming("d1"),
    );
    expect(done.state.players.p1?.banished).toEqual(["rush"]);
    expect(done.state.players.p1?.trash).not.toContain("rush");
    expect(done.state.players.p1?.hand).toEqual(["d1"]);
  });
});

// ---------------------------------------------------------------------------
// Switcheroo (re-verified).
// ---------------------------------------------------------------------------

describe("Switcheroo", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["swap"], runePool: RICH },
      cards: [
        as(switcheroo, "swap"),
        unit("big", { might: 6 }),
        unit("small", { might: 1 }),
        unit("elsewhere", { might: 2 }),
      ],
      permanents: [
        { cardId: "big", controller: "p1", location: NORTH },
        { cardId: "small", controller: "p2", location: NORTH },
        { cardId: "elsewhere", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  it("swaps the Might of two units at the same battlefield this turn", () => {
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "swap", targets: ["big", "small"] }),
    );
    expect(mightOf(done.state, "big")).toBe(1);
    expect(mightOf(done.state, "small")).toBe(6);
  });

  it("refuses two units at different battlefields (R355.5)", () => {
    const result = applyAction(board(), {
      type: "playSpell",
      playerId: "p1",
      cardId: "swap",
      targets: ["big", "elsewhere"],
    });
    expect(result.ok).toBe(false);
    const offered = legalActions(board(), "p1").filter(
      (action) => action.type === "playSpell" && action.cardId === "swap",
    );
    expect(offered.length).toBeGreaterThan(0);
    for (const action of offered) {
      if (action.type !== "playSpell") continue;
      expect(action.targets).not.toContain("elsewhere");
    }
  });
});

// ---------------------------------------------------------------------------
// Last Rites (re-verified; its Effect Text was missing).
// ---------------------------------------------------------------------------

describe("Last Rites", () => {
  function equipped(): GameState {
    const state = makeState({
      p1: {
        hand: ["rites"],
        trash: ["fodder1", "fodder2", "fallen"],
        mainDeck: ["d1"],
        runePool: RICH,
      },
      p2: { mainDeck: ["e1"] },
      cards: [
        as(lastRites, "rites"),
        unit("bearer", { might: 2 }),
        unit("fodder1"),
        unit("fodder2"),
        unit("fallen", { might: 3, cost: cost({ energy: 2 }) }),
        unit("d1"),
        unit("e1"),
      ],
      permanents: [{ cardId: "bearer", controller: "p1" }],
      battlefields: ["bf-north", "bf-south"],
    });
    const played = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "rites" });
    // [Equip] — [Chaos], recycle 2 cards from the trash.
    return resolveTop(take(played.state, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "rites",
      abilityIndex: 0,
      targets: ["bearer"],
      costChoices: [["fodder1", "fodder2"]],
    })).state;
  }

  it("equips for [Chaos] and two recycled trash cards, giving +2 [M]", () => {
    const state = equipped();
    expect(state.permanents.rites?.attachedTo).toBe("bearer");
    expect(mightOf(state, "bearer")).toBe(4);
    expect(state.players.p1?.trash).toEqual(["fallen"]);
    expect(state.players.p1?.mainDeck.slice(-2)).toEqual(["fodder1", "fodder2"]);
  });

  it("lets the unit it is on play a unit from the trash when it conquers, paying its cost", () => {
    const moved = take(equipped(), {
      type: "standardMove",
      playerId: "p1",
      cardId: "bearer",
      destination: NORTH,
    });
    const before = totals(moved.state.players.p1!.runePool).energy;
    const done = settle(moved, (options) => yes(options) ?? naming("fallen")(options));
    expect(triggered(done.events, "bearer")).toBe(true);
    expect(done.state.permanents.fallen?.controller).toBe("p1");
    expect(done.state.players.p1?.trash).not.toContain("fallen");
    // "You still pay its costs" — the [2].
    expect(totals(done.state.players.p1!.runePool).energy).toBe(before - 2);
  });
});

// ---------------------------------------------------------------------------
// Star-Crossed, Gust, Rebuke, Tideturner (re-verified).
// ---------------------------------------------------------------------------

describe("the returning spells", () => {
  function board(card: CardInstance): GameState {
    return makeState({
      p1: { hand: ["subject"], runePool: RICH },
      p2: { mainDeck: ["e1"] },
      cards: [
        as(card, "subject"),
        unit("mine", { might: 2 }),
        unit("small", { might: 3 }),
        unit("large", { might: 4 }),
        unit("home", { might: 1 }),
      ],
      permanents: [
        { cardId: "mine", controller: "p1", location: NORTH },
        { cardId: "small", controller: "p2", location: NORTH },
        { cardId: "large", controller: "p2", location: NORTH },
        { cardId: "home", controller: "p2", location: { kind: "base", player: "p2" } },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  it("Star-Crossed returns a friendly and an enemy unit to their owners' hands", () => {
    const done = settle(
      take(board(starCrossed), {
        type: "playSpell",
        playerId: "p1",
        cardId: "subject",
        targets: ["mine", "large"],
      }),
    );
    expect(done.state.players.p1?.hand).toContain("mine");
    expect(done.state.players.p2?.hand).toContain("large");
  });

  it("a returned token ceases to exist rather than reaching a hand (R186.1)", () => {
    const state = board(starCrossed);
    const withToken: GameState = {
      ...state,
      cards: {
        ...state.cards,
        recruit: { ...unit("recruit", { might: 1 }), name: "Recruit", isToken: true },
      },
      permanents: {
        ...state.permanents,
        recruit: {
          cardId: "recruit",
          controller: "p1",
          exhausted: false,
          location: NORTH,
          damage: 0,
        },
      },
    };
    const done = settle(
      take(withToken, {
        type: "playSpell",
        playerId: "p1",
        cardId: "subject",
        targets: ["recruit", "large"],
      }),
    );
    expect(done.state.permanents.recruit).toBeUndefined();
    expect(done.state.players.p1?.hand).not.toContain("recruit");
    expect(done.state.players.p2?.hand).toContain("large");
  });

  it("Gust returns a unit at a battlefield with 3 [M] or less, and nothing else", () => {
    const legal = legalTargets(board(gust), "p1", gust.abilities[0]!.kind === "activated"
      ? gust.abilities[0]!.targeting!.filters[0]!
      : { type: "unit" }, "subject");
    expect(legal.sort()).toEqual(["mine", "small"]);
    const done = settle(
      take(board(gust), { type: "playSpell", playerId: "p1", cardId: "subject", targets: ["small"] }),
    );
    expect(done.state.players.p2?.hand).toContain("small");
  });

  it("Rebuke returns any unit at a battlefield, but not one in a base", () => {
    expect(
      applyAction(board(rebuke), {
        type: "playSpell",
        playerId: "p1",
        cardId: "subject",
        targets: ["home"],
      }).ok,
    ).toBe(false);
    const done = settle(
      take(board(rebuke), { type: "playSpell", playerId: "p1", cardId: "subject", targets: ["large"] }),
    );
    expect(done.state.players.p2?.hand).toContain("large");
  });

  it("Tideturner may swap places with a friendly unit when played", () => {
    const state = makeState({
      p1: { hand: ["tide"], runePool: RICH },
      cards: [as(tideturner, "tide"), unit("far")],
      permanents: [{ cardId: "far", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const done = settle(
      take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "tide" }),
      (options) => yes(options) ?? naming("far")(options),
    );
    expect(done.state.permanents.tide?.location).toEqual(NORTH);
    expect(done.state.permanents.far?.location).toEqual(P1_BASE);
  });
});

// ---------------------------------------------------------------------------
// Tornado Warrior.
// ---------------------------------------------------------------------------

describe("Tornado Warrior", () => {
  function hidden(extra: CardInstance[] = [], permanents: NonNullable<Parameters<typeof makeState>[0]>["permanents"] = []) {
    const state = makeState({
      p1: { legend: "legend", mainDeck: ["d1"], trash: ["cheap"], runePool: RICH },
      p2: { mainDeck: ["e1"] },
      cards: [
        as(heartOfTheTempest, "legend"),
        as(tornadoWarrior, "tornado"),
        unit("cheap", { might: 2, cost: cost({ energy: 2 }) }),
        unit("d1"),
        unit("e1"),
        ...extra,
      ],
      permanents,
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    return {
      ...state,
      turn: { player: "p1" as PlayerId, phase: "main" as const, number: 3 },
      // R811.1.b — hidden on an earlier turn, so playable now.
      facedown: { "bf-north": { cardId: "tornado", controller: "p1" as PlayerId, hiddenOnTurn: 1 } },
    };
  }

  const fromFacedown: Action = {
    type: "playUnitFromHand",
    playerId: "p1",
    cardId: "tornado",
    destination: NORTH,
  };

  it("empowers something here when played from face down, and disempowers it at end of turn", () => {
    const state = hidden([unit("foe", { might: 3 })], [
      { cardId: "foe", controller: "p2", location: NORTH },
    ]);
    const played = take(state, fromFacedown);
    // Played from face down is "anywhere other than your hand" too.
    expect(triggered(played.events, "legend")).toBe(true);
    const done = settle(played, (options) => yes(options) ?? naming("foe")(options));
    expect(done.state.permanents.foe?.empowered).toBe(true);
    const ended = take(done.state, { type: "endTurn", playerId: "p1" }).state;
    expect(ended.permanents.foe?.empowered).toBeUndefined();
  });

  it("only offers things at its own battlefield", () => {
    const state = hidden([unit("away")], [
      { cardId: "away", controller: "p1", location: SOUTH },
    ]);
    const played = settle(take(state, fromFacedown), yes);
    // Nothing chosen elsewhere: the only object here is Tornado Warrior itself.
    expect(played.state.permanents.away?.empowered).toBeUndefined();
    expect(played.state.permanents.tornado?.empowered).toBe(true);
  });

  it("does nothing when played from the hand (R383.2.a.1)", () => {
    const state = makeState({
      p1: { hand: ["tornado"], runePool: RICH },
      cards: [as(tornadoWarrior, "tornado")],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const played = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "tornado" });
    expect(triggered(played.events, "tornado")).toBe(false);
  });

  it("empowering a Tail-Cloaked Matriarch sets off her trigger", () => {
    const state = hidden([as(tailCloakedMatriarch, "matriarch")], [
      { cardId: "matriarch", controller: "p1", location: NORTH },
    ]);
    const done = settle(take(state, fromFacedown), (options) =>
      yes(options) ?? naming("matriarch")(options) ?? naming("cheap")(options),
    );
    expect(done.state.permanents.matriarch?.empowered).toBe(true);
    expect(done.state.permanents.cheap?.location).toEqual(P1_BASE);
  });
});

// ---------------------------------------------------------------------------
// Tail-Cloaked Matriarch.
// ---------------------------------------------------------------------------

describe("Tail-Cloaked Matriarch", () => {
  function board(runePool = RICH): GameState {
    return makeState({
      p1: { legend: "legend", trash: ["cheap", "costly", "greedy"], mainDeck: ["d1"], runePool },
      p2: { mainDeck: ["e1"] },
      cards: [
        as(heartOfTheTempest, "legend"),
        as(tailCloakedMatriarch, "matriarch"),
        unit("cheap", { might: 2, cost: cost({ energy: 3, power: { chaos: 1 } }) }),
        unit("costly", { might: 5, cost: cost({ energy: 4 }) }),
        unit("greedy", { might: 3, cost: cost({ energy: 2, power: { chaos: 2 } }) }),
        unit("d1"),
        unit("e1"),
      ],
      permanents: [{ cardId: "matriarch", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  const empowerIt: Action = {
    type: "activateAbility",
    playerId: "p1",
    sourceId: "matriarch",
    abilityIndex: 2,
  };

  it("[Empower] [2][Chaos] empowers her, once (R827.1.c.1)", () => {
    const used = resolveTop(take(board(), empowerIt));
    expect(used.state.permanents.matriarch?.empowered).toBe(true);
    const settled = settle(used, no).state;
    expect(applyAction(settled, empowerIt).ok).toBe(false);
  });

  it("plays a unit costing no more than [3] and [A] from the trash to base, ignoring its cost", () => {
    const before = totals(board().players.p1!.runePool);
    const used = resolveTop(take(board(), empowerIt));
    expect(triggered(used.events, "matriarch")).toBe(true);
    const done = settle(used, yes);
    // "cheap" is the only eligible one, so there is nothing to ask.
    expect(done.state.permanents.cheap?.location).toEqual(P1_BASE);
    expect(done.state.permanents.cheap?.exhausted).toBe(true);
    expect(done.state.permanents.costly).toBeUndefined();
    expect(done.state.permanents.greedy).toBeUndefined();
    // Only the Empower cost was paid: [2][Chaos].
    const after = totals(done.state.players.p1!.runePool);
    expect(after.energy).toBe(before.energy - 2);
    expect(after.power.chaos).toBe((before.power.chaos ?? 0) - 1);
    // And playing it from the trash empowers the Legend.
    expect(done.state.players.p1?.legendEmpowered).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Ride the Wind and Flash (re-verified; Ride the Wind could only go to base).
// ---------------------------------------------------------------------------

describe("Ride the Wind", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["ride"], runePool: RICH },
      cards: [as(rideTheWind, "ride"), unit("walker"), unit("fighter")],
      permanents: [
        { cardId: "walker", controller: "p1", exhausted: true },
        { cardId: "fighter", controller: "p1", location: NORTH, exhausted: true },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  it("moves a unit from base to a battlefield, and readies it", () => {
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "ride", targets: ["walker", "bf-south"] }),
    );
    expect(done.state.permanents.walker?.location).toEqual(SOUTH);
    expect(done.state.permanents.walker?.exhausted).toBe(false);
  });

  // R359.3.e.6 — the rules' own example: a restriction makes Ride the Wind's
  // move impossible, so the move is ignored. Vex, Apathetic's "They can't move
  // it this turn" is such a restriction; Ride the Wind used to move the unit
  // anyway. The ready still happens.
  it("leaves a unit that can't move where it is, and still readies it", () => {
    const base = board();
    const state: GameState = {
      ...base,
      modifiers: [
        ...base.modifiers,
        {
          id: "noMove-test",
          targetId: "walker",
          modification: { layer: "ability", op: "restrict", restriction: { what: "move" } },
          duration: "thisTurn",
        },
      ],
    };
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "ride", targets: ["walker", "bf-south"] }),
    );
    expect(done.state.permanents.walker?.location).toEqual(P1_BASE);
    expect(done.state.permanents.walker?.exhausted).toBe(false);
  });

  it("moves a unit at a battlefield to its base", () => {
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "ride", targets: ["fighter", "p1"] }),
    );
    expect(done.state.permanents.fighter?.location).toEqual(P1_BASE);
    expect(done.state.permanents.fighter?.exhausted).toBe(false);
  });

  it("refuses the place the unit already stands (R446.1)", () => {
    expect(
      applyAction(board(), {
        type: "playSpell",
        playerId: "p1",
        cardId: "ride",
        targets: ["fighter", "bf-north"],
      }).ok,
    ).toBe(false);
  });
});

describe("Flash", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["flash"], runePool: RICH },
      cards: [as(flash, "flash"), unit("a"), unit("b"), unit("home")],
      permanents: [
        { cardId: "a", controller: "p1", location: NORTH },
        { cardId: "b", controller: "p1", location: SOUTH },
        { cardId: "home", controller: "p1" },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
  }

  it("moves up to 2 friendly units to base", () => {
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "flash", targets: ["a", "b"] }),
    );
    expect(done.state.permanents.a?.location).toEqual(P1_BASE);
    expect(done.state.permanents.b?.location).toEqual(P1_BASE);
  });

  it("may choose fewer, including none (R355.13)", () => {
    expect(
      applyAction(board(), {
        type: "playSpell",
        playerId: "p1",
        cardId: "flash",
        targets: [NO_TARGET, NO_TARGET],
      }).ok,
    ).toBe(true);
    // A unit already in base has no move to base to make.
    expect(
      applyAction(board(), {
        type: "playSpell",
        playerId: "p1",
        cardId: "flash",
        targets: ["home", NO_TARGET],
      }).ok,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The Harrowing.
// ---------------------------------------------------------------------------

describe("The Harrowing", () => {
  function board(runePool = RICH, extra: Partial<Parameters<typeof makeState>[0]> = {}): GameState {
    return makeState({
      p1: { legend: "legend", hand: ["harrowing"], trash: ["brute"], mainDeck: ["d1"], runePool },
      p2: { mainDeck: ["e1"] },
      cards: [
        as(heartOfTheTempest, "legend"),
        as(theHarrowing, "harrowing"),
        as(sealOfDiscord, "seal"),
        unit("brute", { might: 5, cost: cost({ energy: 5, power: { chaos: 1 } }) }),
        unit("holder"),
        unit("d1"),
        unit("e1"),
      ],
      battlefields: ["bf-north", "bf-south"],
      ...extra,
    });
  }

  it("plays a unit from the trash ignoring its Energy, paying its Power", () => {
    const state = board(pool({ energy: 6, power: { chaos: 3 } }));
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "harrowing" }),
    );
    expect(done.state.permanents.brute?.controller).toBe("p1");
    expect(done.state.permanents.brute?.exhausted).toBe(true);
    const left = totals(done.state.players.p1!.runePool);
    expect(left.energy).toBe(0);
    expect(left.power.chaos ?? 0).toBe(0);
    // From the trash, so the Legend is empowered.
    expect(done.state.players.p1?.legendEmpowered).toBe(true);
  });

  it("leaves the unit where it is when its Power cannot be paid (R444.2.a)", () => {
    const state = board(pool({ energy: 6, power: { chaos: 2 } }));
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "harrowing" }),
    );
    expect(done.state.permanents.brute).toBeUndefined();
    expect(done.state.players.p1?.trash).toContain("brute");
  });

  it("lets its controller add resources while choosing (R444.2.c)", () => {
    const state = board(pool({ energy: 6, power: { chaos: 2 } }), {
      permanents: [{ cardId: "seal", controller: "p1" }],
    });
    const cast = take(state, { type: "playSpell", playerId: "p1", cardId: "harrowing" });
    const resolving = take(cast.state, { type: "passPriority", playerId: "p1" });
    const asked = take(resolving.state, { type: "passPriority", playerId: "p2" });
    expect(asked.state.pending?.prompt.kind).toBe("chooseFromRevealed");
    const funded = take(asked.state, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "seal",
      abilityIndex: 0,
    });
    const done = settle(funded, naming("brute"));
    expect(done.state.permanents.brute?.controller).toBe("p1");
  });

  it("offers a battlefield its controller holds as well as the base (R355.2.a)", () => {
    // Held by a unit standing there: R190.4.c takes an empty one away in the
    // cleanup that runs before the choice is asked.
    const state = board(RICH, {
      battlefields: [["bf-north", "p1"], "bf-south"],
      permanents: [{ cardId: "holder", controller: "p1", location: NORTH }],
    });
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "harrowing" }),
      (options, now) =>
        now.pending?.prompt.kind === "chooseFromRevealed" &&
        now.pending.prompt.legal.includes("bf-north")
          ? naming("bf-north")(options)
          : undefined,
    );
    expect(done.state.permanents.brute?.location).toEqual(NORTH);
  });

  it("plays Baron Nashor for his [Chaos][Chaos][Chaos] alone", () => {
    const state = makeState({
      p1: { hand: ["harrowing"], trash: ["baron"], mainDeck: ["d1"], runePool: pool({ energy: 6, power: { chaos: 5 } }) },
      p2: { mainDeck: ["e1"] },
      cards: [as(theHarrowing, "harrowing"), as(baronNashor, "baron"), unit("d1"), unit("e1")],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "harrowing" }));
    const pit = done.state.battlefieldOrder.find((id) => done.state.cards[id]?.name === "Baron Pit");
    expect(pit).toBeDefined();
    expect(done.state.permanents.baron?.location).toEqual({ kind: "battlefield", id: pit });
  });

  /** His entry replacement decides where he goes, so no place is asked for. */
  it("does not ask where Baron Nashor goes, even with a battlefield to offer", () => {
    const state = makeState({
      p1: { hand: ["harrowing"], trash: ["baron"], mainDeck: ["d1"], runePool: pool({ energy: 6, power: { chaos: 5 } }) },
      p2: { mainDeck: ["e1"] },
      cards: [as(theHarrowing, "harrowing"), as(baronNashor, "baron"), unit("d1"), unit("e1")],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    let now = take(state, { type: "playSpell", playerId: "p1", cardId: "harrowing" }).state;
    for (let i = 0; i < 6 && now.chain.length > 0 && now.pending === null && now.priority !== null; i += 1) {
      now = take(now, { type: "passPriority", playerId: now.priority }).state;
    }
    // The only question is which unit; once named, Baron is in the Pit.
    const answered = settle({ state: now, events: [] }, (o) => o.find((a) => a.type === "decide" && a.targets?.includes("baron")));
    const pit = answered.state.battlefieldOrder.find((id) => answered.state.cards[id]?.name === "Baron Pit");
    expect(answered.state.permanents.baron?.location).toEqual({ kind: "battlefield", id: pit });
    expect(answered.events.filter((e) => e.type === "decisionRequired")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Salvage.
// ---------------------------------------------------------------------------

describe("Salvage", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["salvage"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(salvage, "salvage"), { ...unit("trinket"), type: "gear" }, unit("d1"), unit("d2")],
      permanents: [{ cardId: "trinket", controller: "p2" }],
    });
  }

  it("kills the chosen gear and draws 1", () => {
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "salvage", targets: ["trinket"] }),
    );
    expect(done.state.permanents.trinket).toBeUndefined();
    expect(done.state.players.p2?.trash).toContain("trinket");
    expect(done.state.players.p1?.hand).toEqual(["d1"]);
  });

  it("may kill nothing, and still draws 1", () => {
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "salvage", targets: [NO_TARGET] }),
    );
    expect(done.state.permanents.trinket).toBeDefined();
    expect(done.state.players.p1?.hand).toEqual(["d1"]);
  });
});

// ---------------------------------------------------------------------------
// Treasure Hunter and the Gold token.
// ---------------------------------------------------------------------------

describe("Treasure Hunter", () => {
  it("plays an exhausted Gold when it moves; Gold kills itself and exhausts for [A]", () => {
    const state = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [as(treasureHunter, "hunter"), unit("d1")],
      permanents: [{ cardId: "hunter", controller: "p1" }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const done = settle(
      take(state, { type: "standardMove", playerId: "p1", cardId: "hunter", destination: NORTH }),
    );
    const gold = Object.values(done.state.permanents).find(
      (permanent) => done.state.cards[permanent.cardId]?.name === "Gold",
    );
    expect(gold?.exhausted).toBe(true);
    expect(gold?.location).toEqual(P1_BASE);
    const use: Action = {
      type: "activateAbility",
      playerId: "p1",
      sourceId: gold!.cardId,
      abilityIndex: 0,
    };
    // R187.5 — the [E] is part of the cost, so not while exhausted.
    expect(applyAction(done.state, use).ok).toBe(false);
    const readied: GameState = {
      ...done.state,
      permanents: {
        ...done.state.permanents,
        [gold!.cardId]: { ...gold!, exhausted: false },
      },
    };
    const spent = take(readied, use);
    expect(spent.state.permanents[gold!.cardId]).toBeUndefined();
    expect(totals(spent.state.players.p1!.runePool).universalPower).toBe(1);
    // A token does not reach a trash (R186.1).
    expect(spent.state.players.p1?.trash).not.toContain(gold!.cardId);
  });
});

// ---------------------------------------------------------------------------
// Existential Dread.
// ---------------------------------------------------------------------------

describe("Existential Dread", () => {
  /**
   * The real sequence: p2 moves onto p1's battlefield, the Combat Showdown
   * opens with the designations handed out (R464.2.c.3), p2 passes focus, and
   * p1 casts Dread as an [Action] in the showdown.
   */
  function underAttack(extra: CardInstance[] = [], permanents: NonNullable<Parameters<typeof makeState>[0]>["permanents"] = []) {
    const state = makeState({
      p1: { hand: ["dread"], runePool: RICH, mainDeck: ["d1"] },
      p2: { mainDeck: ["e1"], runePool: RICH },
      cards: [
        as(existentialDread, "dread"),
        unit("raider", { might: 4 }),
        unit("guard", { might: 1 }),
        unit("d1"),
        unit("e1"),
        ...extra,
      ],
      permanents: [
        { cardId: "raider", controller: "p2" },
        { cardId: "guard", controller: "p1", location: NORTH },
        ...(permanents ?? []),
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const moved = take(theirTurn(state), {
      type: "standardMove",
      playerId: "p2",
      cardId: "raider",
      destination: NORTH,
    });
    expect(moved.state.permanents.raider?.designation).toBe("attacker");
    return take(moved.state, { type: "passFocus", playerId: "p2" }).state;
  }

  it("stuns an attacking enemy unit, which then deals no combat damage (R423.1.b)", () => {
    const state = underAttack();
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "dread", targets: ["raider"] }),
    );
    expect(done.events.some((event) => event.type === "stunned" && event.cardId === "raider")).toBe(true);
    // The 1-Might guard survives a stunned 4-Might attacker.
    expect(done.state.permanents.guard).toBeDefined();
  });

  it("chooses only an attacking enemy unit", () => {
    const state = underAttack();
    expect(
      applyAction(state, { type: "playSpell", playerId: "p1", cardId: "dread", targets: ["guard"] }).ok,
    ).toBe(false);
  });

  it("with [Repeat] [2], stuns and then returns the same unit to its owner's hand", () => {
    const state = underAttack();
    const before = totals(state.players.p1!.runePool).energy;
    const done = settle(
      take(state, {
        type: "playSpell",
        playerId: "p1",
        cardId: "dread",
        targets: ["raider", "raider"],
        payRepeats: [0],
      }),
    );
    expect(done.state.permanents.raider).toBeUndefined();
    expect(done.state.players.p2?.hand).toContain("raider");
    expect(totals(done.state.players.p1!.runePool).energy).toBe(before - 3);
  });

  /** R820.2.a — the repeat's own target is the one it asks "already stunned?" about. */
  it("with [Repeat] on two different attackers, stuns both and returns neither", () => {
    const base = makeState({
      p1: { hand: ["dread"], runePool: RICH, mainDeck: ["d1"] },
      p2: { mainDeck: ["e1"], runePool: RICH },
      cards: [as(existentialDread, "dread"), unit("raider", { might: 4 }), unit("raider2", { might: 3 }), unit("guard", { might: 1 }), unit("d1"), unit("e1")],
      permanents: [
        { cardId: "raider", controller: "p2" },
        { cardId: "raider2", controller: "p2" },
        { cardId: "guard", controller: "p1", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const moved = take(theirTurn(base), { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH, alsoMove: ["raider2"] });
    const state = take(moved.state, { type: "passFocus", playerId: "p2" }).state;
    const cast = take(state, { type: "playSpell", playerId: "p1", cardId: "dread", targets: ["raider", "raider2"], payRepeats: [0] });
    const stunned = settle(cast).events.filter((e) => e.type === "stunned").map((e) => (e as { cardId: string }).cardId).sort();
    expect(stunned).toEqual(["raider", "raider2"]);
  });

  it("with Ezreal, Prodigy in play the Repeat costs [1] (R356.4.c)", () => {
    const state = underAttack([as(ezrealProdigy, "ezreal")], [
      { cardId: "ezreal", controller: "p1" },
    ]);
    const before = totals(state.players.p1!.runePool).energy;
    const done = settle(
      take(state, {
        type: "playSpell",
        playerId: "p1",
        cardId: "dread",
        targets: ["raider", "raider"],
        payRepeats: [0],
      }),
    );
    expect(totals(done.state.players.p1!.runePool).energy).toBe(before - 2);
  });
});

// ---------------------------------------------------------------------------
// Baron Nashor.
// ---------------------------------------------------------------------------

describe("Baron Nashor", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["baron", "baron2"], runePool: RICH, mainDeck: ["d1"] },
      p2: { hand: ["gust2"], runePool: RICH, mainDeck: ["e1"] },
      cards: [
        as(baronNashor, "baron"),
        as(baronNashor, "baron2"),
        as(gust, "gust2"),
        unit("ally", { might: 2 }),
        unit("foe", { might: 2 }),
        unit("d1"),
        unit("e1"),
      ],
      permanents: [
        { cardId: "ally", controller: "p1", location: NORTH },
        { cardId: "foe", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  const pitOf = (state: GameState) =>
    state.battlefieldOrder.find((id) => state.cards[id]?.name === "Baron Pit");

  it("adds the Baron Pit and enters there, whatever location was chosen", () => {
    const played = take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "baron" });
    const pit = pitOf(played.state);
    expect(pit).toBeDefined();
    expect(played.state.permanents.baron?.location).toEqual({ kind: "battlefield", id: pit });
    // Arriving there contests it, and with nobody opposing, conquers it.
    const done = settle(played);
    expect(done.state.battlefields[pit!]?.controller).toBe("p1");
    expect(done.state.players.p1?.points).toBe(1);
  });

  it("enters where it was played if a Baron Pit is already there", () => {
    const first = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "baron" }));
    const second = take(first.state, {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "baron2",
      destination: P1_BASE,
    });
    expect(second.state.permanents.baron2?.location).toEqual(P1_BASE);
    expect(second.state.battlefieldOrder.filter((id) => second.state.cards[id]?.name === "Baron Pit")).toHaveLength(1);
  });

  it("gives other friendly units +2 [M], and not enemies or himself", () => {
    const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "baron" }));
    expect(mightOf(done.state, "ally")).toBe(4);
    expect(mightOf(done.state, "foe")).toBe(2);
    expect(mightOf(done.state, "baron")).toBe(12);
  });

  it("can't be chosen by enemy spells and abilities", () => {
    const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "baron" }));
    expect(legalTargets(done.state, "p2", { type: "unit" }, "gust2")).not.toContain("baron");
    expect(legalTargets(done.state, "p1", { type: "unit" }, "x")).toContain("baron");
  });

  it("the Baron Pit lets units move there from another battlefield without [Ganking]", () => {
    const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "baron" }));
    const pit = pitOf(done.state)!;
    expect(
      applyAction(done.state, {
        type: "standardMove",
        playerId: "p1",
        cardId: "ally",
        destination: { kind: "battlefield", id: pit },
      }).ok,
    ).toBe(true);
    // Only *to* the Pit: moving from it to another battlefield still needs it.
    const readied: GameState = {
      ...done.state,
      permanents: { ...done.state.permanents, baron: { ...done.state.permanents.baron!, exhausted: false } },
    };
    expect(
      applyAction(readied, {
        type: "standardMove",
        playerId: "p1",
        cardId: "baron",
        destination: SOUTH,
      }).ok,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Shadows of the Past.
// ---------------------------------------------------------------------------

describe("Shadows of the Past", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["shadows"], trash: ["mine", "spell"], runePool: RICH },
      p2: { trash: ["theirs", "other"] },
      cards: [
        as(shadowsOfThePast, "shadows"),
        unit("mine"),
        spellCard("spell"),
        unit("theirs"),
        unit("other"),
      ],
    });
  }

  it("returns up to 2 units from any trash to their owners' hands", () => {
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "shadows" }),
      (options, state) => {
        const legal = state.pending?.prompt.kind === "chooseFromRevealed" ? state.pending.prompt.legal : [];
        expect(legal).not.toContain("spell");
        return naming(legal.includes("mine") ? "mine" : "theirs")(options);
      },
    );
    expect(done.state.players.p1?.hand).toEqual(["mine"]);
    expect(done.state.players.p2?.hand).toEqual(["theirs"]);
    expect(done.state.players.p2?.trash).toEqual(["other"]);
  });

  it("may stop after one, or return none", () => {
    let picks = 0;
    const done = settle(
      take(board(), { type: "playSpell", playerId: "p1", cardId: "shadows" }),
      (options) => (picks++ === 0 ? naming("mine")(options) : naming(NO_TARGET)(options)),
    );
    expect(done.state.players.p1?.hand).toEqual(["mine"]);
    expect(done.state.players.p2?.hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Fizz, Trickster (re-verified).
// ---------------------------------------------------------------------------

describe("Fizz, Trickster", () => {
  function played(): GameState {
    const state = makeState({
      p1: { hand: ["fizz"], trash: ["rush", "salvage"], mainDeck: ["d1", "d2", "d3", "d4"], runePool: pool({ energy: 3, power: { chaos: 1, order: 2 } }) },
      cards: [
        as(fizzTrickster, "fizz"),
        as(lightningRush, "rush"),
        as(salvage, "salvage"),
        ...["d1", "d2", "d3", "d4"].map((id) => unit(id)),
      ],
    });
    return settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "fizz" })).state;
  }

  it("offers a spell from the trash, ignoring its Energy, and recycles it after", () => {
    const state = played();
    const offer = legalActions(state, "p1").find(
      (action) => action.type === "playSpell" && action.cardId === "salvage",
    );
    expect(offer).toBeDefined();
    const done = settle(take(state, offer!));
    // [2][Order] with the Energy waived: only the [Order] was paid.
    expect(totals(done.state.players.p1!.runePool).power.order).toBe(1);
    expect(done.state.players.p1?.mainDeck).toContain("salvage");
    expect(done.state.players.p1?.trash).not.toContain("salvage");
  });

  it("is for one spell, not every spell this turn", () => {
    const state = played();
    const first = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "salvage", targets: [NO_TARGET], playFrom: 0 }),
    ).state;
    // Lightning Rush's own [Flow] is still there; Fizz's permission is not.
    expect(playZonesFor(first, "p1", "rush")).toHaveLength(1);
    expect(playZonesFor(first, "p1", "rush")[0]?.banishOnLeave).toBe(true);
  });

  // The play belongs to the trigger's resolution: doing something else first
  // gives it up. It used to last the turn, and a player kept the free
  // Switcheroo for a combat several moves later.
  it("lapses once its holder does something else", () => {
    const state = makeState({
      p1: { hand: ["fizz", "extra"], trash: ["salvage"], mainDeck: ["d1", "d2", "d3", "d4"], runePool: pool({ energy: 9, power: { chaos: 1, order: 2 } }) },
      cards: [as(fizzTrickster, "fizz"), as(salvage, "salvage"), unit("extra"), ...["d1", "d2", "d3", "d4"].map((id) => unit(id))],
    });
    const granted = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "fizz" })).state;
    expect(playZonesFor(granted, "p1", "salvage")).toHaveLength(1);
    const after = settle(take(granted, { type: "playUnitFromHand", playerId: "p1", cardId: "extra" })).state;
    expect(playZonesFor(after, "p1", "salvage")).toHaveLength(0);
  });
  /** Paying for the play is part of the play: a rune recycled for its Power keeps the grant. */
  it("survives recycling a rune to pay the Power cost", () => {
    const base = makeState({
      p1: { hand: ["fizz"], trash: ["salvage"], runes: ["r1"], mainDeck: ["d1", "d2", "d3", "d4"], runePool: pool({ energy: 9, power: { chaos: 1 } }) },
      cards: [as(fizzTrickster, "fizz"), as(salvage, "salvage"), runeCard("r1", "order"), ...["d1", "d2", "d3", "d4"].map((id) => unit(id))],
    });
    const state: GameState = { ...base, runes: { r1: { cardId: "r1", domain: "order", exhausted: false } } };
    const granted = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "fizz" })).state;
    const funded = take(granted, { type: "activateAbility", playerId: "p1", sourceId: "r1", abilityIndex: 1 }).state;
    expect(playZonesFor(funded, "p1", "salvage")).toHaveLength(1);
    expect(applyAction(funded, { type: "playSpell", playerId: "p1", cardId: "salvage", targets: [NO_TARGET], playFrom: 0 }).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Ezreal, Prodigy.
// ---------------------------------------------------------------------------

describe("Ezreal, Prodigy", () => {
  it("discards 1, then draws 2, when played", () => {
    const state = makeState({
      p1: { hand: ["ezreal", "junk", "keep"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(ezrealProdigy, "ezreal"), unit("junk"), unit("keep"), unit("d1"), unit("d2"), unit("d3")],
    });
    const done = settle(
      take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "ezreal" }),
      naming("junk"),
    );
    expect(done.state.players.p1?.trash).toEqual(["junk"]);
    expect(done.state.players.p1?.hand).toEqual(["keep", "d1", "d2"]);
  });

  it("reduces each optional additional cost by [1], and two copies by [2]", () => {
    const board = (ezreals: number) =>
      makeState({
        p1: { hand: ["bargain"] },
        cards: [
          as(hardBargain, "bargain"),
          ...Array.from({ length: ezreals }, (_, i) => as(ezrealProdigy, `ez${i}`)),
        ],
        permanents: Array.from({ length: ezreals }, (_, i) => ({ cardId: `ez${i}`, controller: "p1" as PlayerId })),
      });
    // Hard Bargain is [2], with [Repeat] [2].
    expect(totalCostOf(board(0), "p1", "bargain", { payRepeats: [0] }).energy).toBe(4);
    expect(totalCostOf(board(1), "p1", "bargain", { payRepeats: [0] }).energy).toBe(3);
    expect(totalCostOf(board(2), "p1", "bargain", { payRepeats: [0] }).energy).toBe(2);
    // Not the base cost, which is not optional.
    expect(totalCostOf(board(2), "p1", "bargain").energy).toBe(2);
  });

  it("takes an [A] off an optional cost that has no Energy in it", () => {
    const cheapened = makeState({
      p1: { hand: ["subject"] },
      cards: [
        {
          ...unit("subject"),
          abilities: [
            { kind: "additionalCost", optional: true, costs: [{ kind: "pay", cost: cost({ power: { chaos: 1 } }) }] },
          ],
        },
        as(ezrealProdigy, "ez"),
      ],
      permanents: [{ cardId: "ez", controller: "p1" }],
    });
    const priced = totalCostOf(cheapened, "p1", "subject", { payOptional: true });
    expect(priced.energy).toBe(0);
    expect(priced.anyPower).toBe(0);
    expect(priced.power.chaos ?? 0).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The battlefields.
// ---------------------------------------------------------------------------

describe("the Kennen battlefields", () => {
  function conquerAt(card: CardInstance, hand: CardId[] = []) {
    const state = makeState({
      p1: { hand, mainDeck: ["d1", "d2", "d3", "d4"] },
      p2: { mainDeck: ["e1"] },
      cards: [as(card, "bf-north"), unit("walker"), ...hand.map((id) => unit(id)), ...["d1", "d2", "d3", "d4", "e1"].map((id) => unit(id))],
      permanents: [{ cardId: "walker", controller: "p1" }],
      battlefields: ["bf-north", "bf-south"],
    });
    return settle(
      take(state, { type: "standardMove", playerId: "p1", cardId: "walker", destination: NORTH }),
      naming("junk"),
    );
  }

  it("Zaun Warrens: when you conquer here, discard 1, then draw 1", () => {
    const done = conquerAt(zaunWarrens, ["junk", "keep"]);
    expect(triggered(done.events, "bf-north")).toBe(true);
    expect(done.state.players.p1?.trash).toEqual(["junk"]);
    expect(done.state.players.p1?.hand).toEqual(["keep", "d1"]);
  });

  it("Minefield: when you conquer here, the top 2 of your Main Deck go to the trash", () => {
    const done = conquerAt(minefield);
    expect(done.state.players.p1?.trash).toEqual(["d1", "d2"]);
    expect(done.state.players.p1?.mainDeck).toEqual(["d3", "d4"]);
  });

  it("Shadow Temple: when you hold here, [Burn 3] — and not on a conquer", () => {
    const conquered = conquerAt(shadowTemple);
    expect(conquered.state.players.p1?.trash).toEqual([]);
    const state = makeState({
      p1: { mainDeck: ["d1", "d2", "d3", "d4", "d5"] },
      p2: { mainDeck: ["e1"] },
      cards: [as(shadowTemple, "bf-north"), unit("holder"), ...["d1", "d2", "d3", "d4", "d5", "e1"].map((id) => unit(id))],
      permanents: [{ cardId: "holder", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    // p2 ends their turn; p1's Beginning Phase holds the Temple (R469.2).
    const held = settle(take(theirTurn(state), { type: "endTurn", playerId: "p2" }));
    expect(triggered(held.events, "bf-north")).toBe(true);
    // Three burned, then the Draw Phase draws the fourth.
    expect(held.state.players.p1?.trash).toEqual(["d1", "d2", "d3"]);
    expect(held.state.players.p1?.hand).toEqual(["d4"]);
  });

  it("Traveling Merchant: when it moves, discard 1, then draw 1", () => {
    const state = makeState({
      p1: { hand: ["junk"], mainDeck: ["d1"] },
      cards: [as(travelingMerchant, "merchant"), unit("junk"), unit("d1")],
      permanents: [{ cardId: "merchant", controller: "p1" }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const done = settle(
      take(state, { type: "standardMove", playerId: "p1", cardId: "merchant", destination: NORTH }),
    );
    expect(done.state.players.p1?.trash).toEqual(["junk"]);
    expect(done.state.players.p1?.hand).toEqual(["d1"]);
  });
});

// ---------------------------------------------------------------------------
// The sideboard.
// ---------------------------------------------------------------------------

describe("Ravenbloom Prefect", () => {
  it("may banish itself to banish a gear an opponent plays", () => {
    const state = theirTurn(
      makeState({
        p2: { hand: ["seal"], runePool: RICH },
        cards: [as(ravenbloomPrefect, "prefect"), as(sealOfDiscord, "seal")],
        permanents: [{ cardId: "prefect", controller: "p1" }],
      }),
    );
    const played = take(state, { type: "playUnitFromHand", playerId: "p2", cardId: "seal" });
    expect(triggered(played.events, "prefect")).toBe(true);
    const done = settle(played, yes);
    expect(done.state.permanents.prefect).toBeUndefined();
    expect(done.state.permanents.seal).toBeUndefined();
    expect(done.state.players.p1?.banished).toEqual(["prefect"]);
    expect(done.state.players.p2?.banished).toEqual(["seal"]);
  });

  it("ignores units, and its controller's own gear", () => {
    const state = makeState({
      p1: { hand: ["seal", "merchant"], runePool: RICH },
      cards: [as(ravenbloomPrefect, "prefect"), as(sealOfDiscord, "seal"), as(travelingMerchant, "merchant")],
      permanents: [{ cardId: "prefect", controller: "p1" }],
    });
    const own = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "seal" });
    expect(triggered(own.events, "prefect")).toBe(false);
    const unitPlay = take(own.state, { type: "playUnitFromHand", playerId: "p1", cardId: "merchant" });
    expect(triggered(unitPlay.events, "prefect")).toBe(false);
  });
});

describe("Decree of Unity", () => {
  it("kills an enemy Chaos unit or gear, and nothing else", () => {
    const state = makeState({
      p1: { hand: ["decree"], runePool: RICH },
      cards: [
        as(decreeOfUnity, "decree"),
        unit("chaos-unit", { domains: ["chaos"] }),
        { ...unit("chaos-gear", { domains: ["chaos"] }), type: "gear" },
        unit("order-unit", { domains: ["order"] }),
        unit("my-chaos", { domains: ["chaos"] }),
      ],
      permanents: [
        { cardId: "chaos-unit", controller: "p2" },
        { cardId: "chaos-gear", controller: "p2" },
        { cardId: "order-unit", controller: "p2" },
        { cardId: "my-chaos", controller: "p1" },
      ],
    });
    const offered = legalActions(state, "p1")
      .filter((action) => action.type === "playSpell" && action.cardId === "decree")
      .map((action) => (action.type === "playSpell" ? action.targets?.[0] : undefined))
      .sort();
    expect(offered).toEqual(["chaos-gear", "chaos-unit"]);
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "decree", targets: ["chaos-gear"] }));
    expect(done.state.permanents["chaos-gear"]).toBeUndefined();
  });
});

describe("Lacerate", () => {
  function board(where: "hand" | "trash", runePool = RICH): GameState {
    return makeState({
      p1: { hand: where === "hand" ? ["lacerate"] : [], trash: where === "trash" ? ["lacerate"] : [], runePool },
      cards: [
        as(lacerate, "lacerate"),
        unit("small", { might: 3 }),
        unit("big", { might: 4 }),
      ],
      permanents: [
        { cardId: "small", controller: "p2" },
        { cardId: "big", controller: "p2" },
      ],
    });
  }

  it("disempowers the unit and kills it if it has 3 [M] or less", () => {
    const state = board("hand");
    const empowered: GameState = {
      ...state,
      permanents: { ...state.permanents, small: { ...state.permanents.small!, empowered: true } },
    };
    const done = settle(take(empowered, { type: "playSpell", playerId: "p1", cardId: "lacerate", targets: ["small"] }));
    expect(done.state.permanents.small).toBeUndefined();
    expect(done.events.some((event) => event.type === "disempowered")).toBe(true);
  });

  it("leaves a bigger unit alive, disempowered", () => {
    const state = board("hand");
    const empowered: GameState = {
      ...state,
      permanents: { ...state.permanents, big: { ...state.permanents.big!, empowered: true } },
    };
    const done = settle(take(empowered, { type: "playSpell", playerId: "p1", cardId: "lacerate", targets: ["big"] }));
    expect(done.state.permanents.big?.empowered).toBeUndefined();
    expect(done.state.permanents.big).toBeDefined();
  });

  it("has [Flow] [4][Order][Order]", () => {
    const state = board("trash", pool({ energy: 4, power: { order: 2 } }));
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "lacerate", targets: ["small"], playFrom: 0 }),
    );
    expect(done.state.permanents.small).toBeUndefined();
    expect(done.state.players.p1?.banished).toEqual(["lacerate"]);
  });
});

describe("Hard Bargain (re-verified)", () => {
  it("counters a spell unless its controller pays [2] — any spell, its caster's own included", () => {
    const state = makeState({
      p1: { hand: ["bargain", "salvage"], runePool: RICH, mainDeck: ["d1"] },
      cards: [as(hardBargain, "bargain"), as(salvage, "salvage"), unit("d1")],
    });
    const cast = take(state, { type: "playSpell", playerId: "p1", cardId: "salvage", targets: [NO_TARGET] });
    const countered = settle(
      take(cast.state, { type: "playSpell", playerId: "p1", cardId: "bargain", targets: ["salvage"] }),
      // Decline to pay.
      (options) => options.find((action) => action.type === "decide" && (action.targets ?? []).length === 0),
    );
    expect(countered.state.players.p1?.trash).toContain("salvage");
    expect(countered.state.players.p1?.hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Rules the list leans on.
// ---------------------------------------------------------------------------

describe("R359.3.e — targets judged again as a spell resolves", () => {
  it("Gust leaves a unit alone that has grown past 3 [M] in the meantime", () => {
    const state = makeState({
      p1: { hand: ["gust"], runePool: RICH },
      cards: [as(gust, "gust"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    const cast = take(state, { type: "playSpell", playerId: "p1", cardId: "gust", targets: ["foe"] });
    // As if answered with a pump before it resolved.
    const pumped: GameState = {
      ...cast.state,
      modifiers: [
        ...cast.state.modifiers,
        {
          id: "pump",
          targetId: "foe",
          modification: { layer: "arithmetic", op: "addMight", amount: 2 },
          duration: "thisTurn",
        },
      ],
    };
    const done = settle({ state: pumped, events: [] });
    expect(done.state.permanents.foe).toBeDefined();
    expect(done.state.players.p2?.hand).toEqual([]);
  });

  it("Salvage still draws when the gear it chose is already gone (R359.3.e.5)", () => {
    const state = makeState({
      p1: { hand: ["salvage"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(salvage, "salvage"), { ...unit("trinket"), type: "gear" }, unit("d1")],
      permanents: [{ cardId: "trinket", controller: "p2" }],
    });
    const cast = take(state, { type: "playSpell", playerId: "p1", cardId: "salvage", targets: ["trinket"] });
    const { trinket: _gone, ...rest } = cast.state.permanents;
    const done = settle({ state: { ...cast.state, permanents: rest }, events: [] });
    expect(done.state.players.p1?.hand).toEqual(["d1"]);
  });
});

describe("R464.2 / R323.2 — the Combat Showdown's designations", () => {
  function combat(): GameState {
    const state = makeState({
      p1: { hand: ["dread"], runePool: RICH, mainDeck: ["d1"] },
      p2: { hand: ["flash"], runePool: RICH, mainDeck: ["e1"] },
      cards: [
        as(existentialDread, "dread"),
        as(flash, "flash"),
        unit("raider", { might: 4 }),
        unit("guard", { might: 1 }),
        unit("d1"),
        unit("e1"),
      ],
      permanents: [
        { cardId: "raider", controller: "p2" },
        { cardId: "guard", controller: "p1", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    return take(theirTurn(state), {
      type: "standardMove",
      playerId: "p2",
      cardId: "raider",
      destination: NORTH,
    }).state;
  }

  it("hands out Attacker and Defender as the showdown opens, before anyone passes", () => {
    const state = combat();
    expect(state.showdown?.combat).toBe(true);
    expect(state.showdown?.focus).toBe("p2");
    expect(state.permanents.raider?.designation).toBe("attacker");
    expect(state.permanents.guard?.designation).toBe("defender");
  });

  it("takes the designation off a unit that leaves, so it is no longer attacking", () => {
    const cast = take(combat(), {
      type: "playSpell",
      playerId: "p2",
      cardId: "flash",
      targets: ["raider", NO_TARGET],
    });
    const passed = take(cast.state, { type: "passPriority", playerId: "p2" });
    const fled = take(passed.state, { type: "passPriority", playerId: "p1" });
    // Still inside the showdown: the cleanup after Flash resolved did it.
    expect(fled.state.showdown?.combat).toBe(true);
    expect(fled.state.permanents.raider?.location).toEqual({ kind: "base", player: "p2" });
    expect(fled.state.permanents.raider?.designation).toBeUndefined();
    expect(
      applyAction(fled.state, {
        type: "playSpell",
        playerId: "p1",
        cardId: "dread",
        targets: ["raider"],
      }).ok,
    ).toBe(false);
  });
});
