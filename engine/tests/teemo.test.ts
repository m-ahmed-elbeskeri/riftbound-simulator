import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { validateDeck } from "../src/deck.js";
import { DECK_LISTS, instantiate, matchup } from "../src/decks/index.js";
import {
  blastconeFae,
  consultThePast,
  edgeOfNight,
  emberMonk,
  fightOrFlight,
  guerillaWarfare,
  spiderling,
  swiftScout,
  teemoScout,
  teemoStrategist,
  temporalBreach,
  wagesOfPain,
} from "../src/decks/teemo.js";
import { totals } from "../src/cost.js";
import { NO_TARGET } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { seatOf } from "../src/state.js";
import type {
  CardId,
  CardInstance,
  GameState,
  Location,
  PlayerId,
} from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";
import { startGame } from "../src/deck.js";
import { checkInvariants } from "./invariants.js";
import { chooseAction } from "./random-play.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const RICH = pool({
  energy: 20,
  power: { mind: 9, chaos: 9 },
  universalPower: 9,
});

/** A [Hidden] filler card, to be revealed or returned. */
const hiddenFiller = (id: string): CardInstance =>
  unit(id, { keywords: ["hidden"] });

function take(
  state: GameState,
  action: Action,
): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/**
 * Answers every outstanding decision and lets the chain empty. `prefer` picks
 * among a decision's answers; the first legal one is the default.
 */
function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[]) => Action | undefined = () => undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter(
        (action) => action.type === "decide",
      );
      next = prefer(options) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    }
    if (next === undefined) break;
    const step = take(state, next);
    state = step.state;
    events.push(...step.events);
  }
  return { state, events };
}

const choosing =
  (id: CardId) =>
  (options: Action[]): Action | undefined =>
    options.find(
      (action) => action.type === "decide" && action.targets?.includes(id),
    );

function withSeat(
  state: GameState,
  id: PlayerId,
  patch: Partial<GameState["players"][PlayerId]>,
): GameState {
  return {
    ...state,
    players: { ...state.players, [id]: { ...seatOf(state, id), ...patch } },
  };
}

// ---------------------------------------------------------------------------
// The list.
// ---------------------------------------------------------------------------

const SEATED = DECK_LISTS.map((list) => instantiate(list, "p1"));
const registry: Record<CardId, CardInstance> = Object.fromEntries(
  SEATED.flatMap((each) => each.cards).map((card) => [card.id, card]),
);
const TEEMO_AT = DECK_LISTS.findIndex(
  (list) => list.name === "Swift Scout (Teemo)",
);

describe("the Teemo deck is legal", () => {
  it("is appended after the first five", () => {
    expect(TEEMO_AT).toBe(5);
  });

  it("passes every R103 check", () => {
    expect(validateDeck(SEATED[TEEMO_AT]!.deck, registry)).toEqual([]);
  });

  it("is 40 cards, 12 runes and 3 battlefields", () => {
    const deck = SEATED[TEEMO_AT]!.deck;
    expect(deck.mainDeck).toHaveLength(40);
    expect(deck.runeDeck).toHaveLength(12);
    expect(deck.battlefields).toHaveLength(3);
  });

  /** R103.1.b — every main-deck card inside the Legend's Mind / Chaos. */
  it("stays inside Mind and Chaos", () => {
    const list = DECK_LISTS[TEEMO_AT]!;
    for (const [card] of list.main) {
      for (const domain of card.domains ?? []) {
        expect(["mind", "chaos"]).toContain(domain);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Swift Scout.
// ---------------------------------------------------------------------------

/** p1 controls bf-north, holds a [Hidden] card, and plays Swift Scout. */
function scoutBoard(runePool = pool({ energy: 1 })): GameState {
  return makeState({
    p1: {
      hand: ["fae"],
      legend: "scout",
      runePool,
      mainDeck: ["d1"],
    },
    p2: { mainDeck: ["d2"] },
    cards: [
      { ...swiftScout, id: "scout" },
      { ...blastconeFae, id: "fae" },
      unit("garrison"),
      unit("d1"),
      unit("d2"),
    ],
    permanents: [{ cardId: "garrison", controller: "p1", location: NORTH }],
    battlefields: [["bf-north", "p1"], "bf-south"],
  });
}

const HIDE_FAE: Action = {
  type: "hide",
  playerId: "p1",
  cardId: "fae",
  battlefieldId: "bf-north",
};

describe("Swift Scout — hiding for [1] instead of [A]", () => {
  it("hides with Energy when asked to", () => {
    const { state, events } = take(scoutBoard(), {
      ...HIDE_FAE,
      alternativeCost: true,
    });

    expect(state.facedown["bf-north"]?.cardId).toBe("fae");
    expect(totals(seatOf(state, "p1").runePool).energy).toBe(0);
    expect(events).toContainEqual({
      type: "costPaid",
      playerId: "p1",
      cardId: "fae",
      cost: { energy: 1, power: {}, anyPower: 0 },
    });
  });

  it("still takes [A] by default, which one Energy cannot pay", () => {
    expect(applyAction(scoutBoard(), HIDE_FAE)).toEqual({
      ok: false,
      reason: "cannotAffordCost",
    });
  });

  it("is refused to a player whose Legend does not print it", () => {
    const plain = withSeat(scoutBoard(), "p1", { legend: null });
    expect(applyAction(plain, { ...HIDE_FAE, alternativeCost: true })).toEqual({
      ok: false,
      reason: "noAlternativeCost",
    });
  });

  it("is offered as a second way to hide", () => {
    const hides = legalActions(scoutBoard(), "p1").filter(
      (action) => action.type === "hide",
    );
    expect(hides).toEqual([{ ...HIDE_FAE, alternativeCost: true }]);
  });
});

describe("Swift Scout — [1], [T]: a Teemo unit back to hand", () => {
  function board(): GameState {
    return makeState({
      p1: {
        legend: "scout",
        champion: "teemo-waiting",
        runePool: pool({ energy: 1 }),
      },
      cards: [
        { ...swiftScout, id: "scout" },
        { ...teemoScout, id: "teemo-board" },
        { ...teemoStrategist, id: "teemo-waiting" },
        unit("not-teemo"),
      ],
      permanents: [
        { cardId: "teemo-board", controller: "p1", location: NORTH },
        { cardId: "not-teemo", controller: "p1", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  const activate = (target: CardId): Action => ({
    type: "activateAbility",
    playerId: "p1",
    sourceId: "scout",
    abilityIndex: 1,
    targets: [target],
  });

  it("offers the Teemo on the board and the one in the Champion Zone", () => {
    const offered = legalActions(board(), "p1")
      .filter((action) => action.type === "activateAbility")
      .map((action) => (action as { targets?: CardId[] }).targets?.[0]);

    expect(offered.sort()).toEqual(["teemo-board", "teemo-waiting"]);
  });

  it("returns one from the board", () => {
    const { state } = settle(take(board(), activate("teemo-board")));

    expect(state.permanents["teemo-board"]).toBeUndefined();
    expect(seatOf(state, "p1").hand).toEqual(["teemo-board"]);
    expect(seatOf(state, "p1").legendExhausted).toBe(true);
  });

  /** R108.3.d — the Champion Zone is a zone of its own, not the board. */
  it("returns one from the Champion Zone", () => {
    const { state } = settle(take(board(), activate("teemo-waiting")));

    expect(seatOf(state, "p1").champion).toBeNull();
    expect(seatOf(state, "p1").hand).toEqual(["teemo-waiting"]);
  });
});

// ---------------------------------------------------------------------------
// The two Teemos.
// ---------------------------------------------------------------------------

describe("Teemo, Scout", () => {
  it("gets +3 [M] this turn when played", () => {
    const state = makeState({
      p1: { hand: ["teemo"], runePool: RICH },
      cards: [{ ...teemoScout, id: "teemo" }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const after = settle(
      take(state, {
        type: "playUnitFromHand",
        playerId: "p1",
        cardId: "teemo",
        destination: NORTH,
      }),
    );

    expect(mightOf(after.state, "teemo")).toBe(4);
  });
});

describe("Teemo, Strategist", () => {
  /**
   * Teemo facedown at bf-north since turn 1, an enemy unit there, and a Main
   * Deck whose top five hold three [Hidden] cards.
   */
  function hidden(turn = 2): GameState {
    const base = makeState({
      p1: {
        mainDeck: ["h1", "plain1", "h2", "h3", "plain2", "under"],
        runePool: pool(),
      },
      p2: { mainDeck: ["e1"] },
      cards: [
        { ...teemoStrategist, id: "teemo" },
        unit("garrison"),
        unit("victim", { might: 5 }),
        hiddenFiller("h1"),
        hiddenFiller("h2"),
        hiddenFiller("h3"),
        unit("plain1"),
        unit("plain2"),
        unit("under"),
        unit("e1"),
      ],
      permanents: [
        { cardId: "garrison", controller: "p1", location: NORTH },
        { cardId: "victim", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    return {
      ...base,
      turn: { ...base.turn, number: turn },
      facedown: {
        "bf-north": { cardId: "teemo", controller: "p1", hiddenOnTurn: 1 },
      },
    };
  }

  const PLAY: Action = {
    type: "playUnitFromHand",
    playerId: "p1",
    cardId: "teemo",
    destination: NORTH,
  };

  /** Erratad 2025-10-21: "When I defend" only; playing it from [Hidden] is no trigger. */
  it("does nothing when played from [Hidden]", () => {
    const { state, events } = settle(take(hidden(), PLAY), choosing("victim"));

    expect(events.some((event) => event.type === "abilityTriggered" && event.cardId === "teemo")).toBe(false);
    expect(state.permanents.victim?.damage).toBe(0);
    expect(seatOf(state, "p1").mainDeck[0]).toBe("h1");
  });

  /** R811.3 — played normally, it is not "played from [Hidden]". */
  it("does nothing when played from hand", () => {
    const base = hidden();
    const inHand: GameState = withSeat(
      { ...base, facedown: {} },
      "p1",
      { hand: ["teemo"], runePool: RICH },
    );
    const { state, events } = settle(take(inHand, PLAY), choosing("victim"));

    expect(events.some((event) => event.type === "abilityTriggered")).toBe(
      false,
    );
    expect(state.permanents.victim?.damage).toBe(0);
  });

  /** R464.2.e — "when I defend" is the defender designation arriving. */
  it("fires when it defends", () => {
    const state = makeState({
      p1: { mainDeck: ["h1", "h2", "plain1"] },
      p2: { runePool: RICH, mainDeck: ["e1"] },
      cards: [
        { ...teemoStrategist, id: "teemo" },
        unit("raider", { might: 6 }),
        hiddenFiller("h1"),
        hiddenFiller("h2"),
        unit("plain1"),
        unit("e1"),
      ],
      permanents: [
        { cardId: "teemo", controller: "p1", location: NORTH },
        {
          cardId: "raider",
          controller: "p2",
          location: { kind: "base", player: "p2" },
        },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const theirTurn: GameState = {
      ...state,
      turn: { player: "p2", phase: "main", number: 2 },
    };

    let current = take(theirTurn, {
      type: "standardMove",
      playerId: "p2",
      cardId: "raider",
      destination: NORTH,
    });
    const events = [...current.events];
    // R464.2.c.3 — the Combat Showdown opens with the designations already
    // handed out, so "when I defend" is on the chain before anyone has passed
    // focus. It is answered and resolved first; then the showdown closes.
    for (let guard = 0; guard < 8 && current.state.showdown !== null; guard += 1) {
      const answered = settle(current, choosing("raider"));
      events.push(...answered.events.slice(current.events.length));
      current = answered;
      if (current.state.showdown === null) break;
      current = take(current.state, {
        type: "passFocus",
        playerId: current.state.showdown.focus,
      });
      events.push(...current.events);
    }
    const done = settle(current, choosing("raider"));
    events.push(...done.events.slice(current.events.length));

    expect(
      events.some(
        (event) => event.type === "abilityTriggered" && event.cardId === "teemo",
      ),
    ).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === "damageDealt" &&
          event.cardId === "raider" &&
          event.amount === 2,
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Guerilla Warfare.
// ---------------------------------------------------------------------------

describe("Guerilla Warfare", () => {
  function board(trash: CardId[]): GameState {
    return makeState({
      p1: {
        hand: ["gw", "fae"],
        trash,
        runePool: pool({ energy: 2, power: { mind: 1 } }),
      },
      cards: [
        { ...guerillaWarfare, id: "gw" },
        { ...blastconeFae, id: "fae" },
        hiddenFiller("t1"),
        hiddenFiller("t2"),
        hiddenFiller("t3"),
        unit("plain"),
        unit("garrison"),
      ],
      permanents: [{ cardId: "garrison", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  const CAST: Action = {
    type: "playSpell",
    playerId: "p1",
    cardId: "gw",
    targets: [],
  };

  it("returns the [Hidden] cards from the trash, and only those", () => {
    const { state } = settle(take(board(["t1", "plain", "t2"]), CAST));

    expect(seatOf(state, "p1").hand.sort()).toEqual(["fae", "t1", "t2"]);
    expect(seatOf(state, "p1").trash).toEqual(["plain", "gw"]);
  });

  it("asks which two when there are more than two", () => {
    const { state } = settle(
      take(board(["t1", "t2", "t3"]), CAST),
      (options) =>
        options.find(
          (action) =>
            action.type === "decide" &&
            (action.targets?.includes("t3") || action.targets?.includes("t1")),
        ),
    );

    expect(seatOf(state, "p1").hand.sort()).toEqual(["fae", "t1", "t3"]);
    expect(seatOf(state, "p1").trash).toContain("t2");
  });

  it("lets its caster hide for nothing for the rest of the turn", () => {
    const { state } = settle(take(board([]), CAST));

    // The pool is empty by now — Guerilla Warfare spent all of it.
    expect(totals(seatOf(state, "p1").runePool).energy).toBe(0);
    const hidden = take(state, HIDE_FAE);
    expect(hidden.state.facedown["bf-north"]?.cardId).toBe("fae");
    expect(hidden.events).toContainEqual({
      type: "costPaid",
      playerId: "p1",
      cardId: "fae",
      cost: { energy: 0, power: {}, anyPower: 0 },
    });
  });
});

// ---------------------------------------------------------------------------
// The support cards.
// ---------------------------------------------------------------------------

function holding(card: CardInstance, extra: Partial<GameState["players"][PlayerId]> = {}): GameState {
  return makeState({
    p1: { hand: [card.id], runePool: RICH, mainDeck: ["d1", "d2", "d3"], ...extra },
    p2: { mainDeck: ["e1"] },
    cards: [
      card,
      unit("ally", { might: 3 }),
      unit("enemy", { might: 5 }),
      unit("d1"),
      unit("d2"),
      unit("d3"),
      unit("e1"),
    ],
    permanents: [
      { cardId: "ally", controller: "p1", location: NORTH },
      { cardId: "enemy", controller: "p2", location: NORTH },
    ],
    battlefields: [["bf-north", "p1"], "bf-south"],
  });
}

describe("Blastcone Fae", () => {
  it("gives a unit -2 [M] this turn, to a minimum of 1", () => {
    const fae = { ...blastconeFae, id: "fae" };
    const { state } = settle(
      take(holding(fae), {
        type: "playUnitFromHand",
        playerId: "p1",
        cardId: "fae",
        destination: NORTH,
      }),
      choosing("ally"),
    );

    // 3 Might, -2, floored at 1 — the floor does not bite here.
    expect(mightOf(state, "ally")).toBe(1);
  });
});

describe("Consult the Past", () => {
  it("draws 2", () => {
    const card = { ...consultThePast, id: "ctp" };
    const { state } = settle(
      take(holding(card), { type: "playSpell", playerId: "p1", cardId: "ctp", targets: [] }),
    );

    expect(seatOf(state, "p1").hand).toEqual(["d1", "d2"]);
  });
});

describe("Fight or Flight", () => {
  it("moves a unit from a battlefield to its base", () => {
    const card = { ...fightOrFlight, id: "fof" };
    const { state } = settle(
      take(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "fof",
        targets: ["enemy"],
      }),
    );

    expect(state.permanents.enemy?.location).toEqual({ kind: "base", player: "p2" });
  });
});

describe("Wages of Pain", () => {
  it("deals 3 and leaves an exhausted Gold behind", () => {
    const card = { ...wagesOfPain, id: "wop" };
    const { state } = settle(
      take(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "wop",
        targets: ["enemy"],
      }),
    );

    expect(state.permanents.enemy?.damage).toBe(3);
    const gold = Object.values(state.permanents).find(
      (permanent) => state.cards[permanent.cardId]?.name === "Gold",
    );
    expect(gold?.exhausted).toBe(true);
    expect(gold?.controller).toBe("p1");
  });
});

describe("Temporal Breach", () => {
  it("banishes a unit and plays it back where it stood, fresh", () => {
    const card = { ...temporalBreach, id: "tb" };
    const state = holding(card);
    const hurt: GameState = {
      ...state,
      permanents: {
        ...state.permanents,
        enemy: { ...state.permanents.enemy!, damage: 2 },
      },
    };
    const { state: after, events } = settle(
      take(hurt, { type: "playSpell", playerId: "p1", cardId: "tb", targets: ["enemy"] }),
    );

    expect(after.permanents.enemy?.location).toEqual(NORTH);
    expect(after.permanents.enemy?.damage).toBe(0);
    expect(after.permanents.enemy?.exhausted).toBe(true);
    // R419.3.b — played as any unit is, so the event says where and from what.
    expect(events).toContainEqual({ type: "unitPlayed", playerId: "p2", cardId: "enemy", location: NORTH, from: "banished" });
  });

  it("plays a Teemo, Scout back and so fires its play trigger again", () => {
    const card = { ...temporalBreach, id: "tb" };
    const base = holding(card);
    const state: GameState = {
      ...base,
      cards: { ...base.cards, teemo: { ...teemoScout, id: "teemo" } },
      permanents: {
        ...base.permanents,
        teemo: {
          cardId: "teemo",
          controller: "p1",
          exhausted: false,
          location: SOUTH,
          damage: 0,
        },
      },
    };
    const { state: after } = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "tb", targets: ["teemo"] }),
    );

    expect(after.permanents.teemo?.location).toEqual(SOUTH);
    expect(mightOf(after, "teemo")).toBe(4);
  });
});

describe("Ember Monk", () => {
  function board(fromFacedown: boolean): GameState {
    const base = makeState({
      p1: {
        hand: fromFacedown ? [] : ["ctp"],
        runePool: RICH,
        mainDeck: ["d1", "d2"],
      },
      p2: { mainDeck: ["e1"] },
      cards: [
        { ...emberMonk, id: "monk" },
        { ...consultThePast, id: "ctp" },
        unit("d1"),
        unit("d2"),
        unit("e1"),
      ],
      permanents: [{ cardId: "monk", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    return {
      ...base,
      turn: { ...base.turn, number: 2 },
      facedown: fromFacedown
        ? { "bf-north": { cardId: "ctp", controller: "p1", hiddenOnTurn: 1 } }
        : {},
    };
  }

  const CAST: Action = { type: "playSpell", playerId: "p1", cardId: "ctp", targets: [] };

  it("gets +2 [M] when a card is played from facedown", () => {
    const { state } = settle(take(board(true), CAST));
    expect(mightOf(state, "monk")).toBe(6);
  });

  it("ignores the same card played from hand", () => {
    const { state } = settle(take(board(false), CAST));
    expect(mightOf(state, "monk")).toBe(4);
  });
});

describe("Spiderling", () => {
  it("has +1 [M] for each other Spiderling you control here", () => {
    const state = makeState({
      cards: [
        { ...spiderling, id: "s1" },
        { ...spiderling, id: "s2" },
        { ...spiderling, id: "s3" },
        { ...spiderling, id: "far" },
        { ...spiderling, id: "theirs" },
      ],
      permanents: [
        { cardId: "s1", controller: "p1", location: NORTH },
        { cardId: "s2", controller: "p1", location: NORTH },
        { cardId: "s3", controller: "p1", location: NORTH },
        { cardId: "far", controller: "p1", location: SOUTH },
        { cardId: "theirs", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });

    expect(mightOf(state, "s1")).toBe(3);
    expect(mightOf(state, "far")).toBe(1);
    expect(mightOf(state, "theirs")).toBe(1);
  });
});

describe("Edge of Night", () => {
  it("attaches itself to a unit here when played from facedown", () => {
    const base = holding({ ...edgeOfNight, id: "eon" }, { hand: [] });
    const state: GameState = {
      ...base,
      turn: { ...base.turn, number: 2 },
      facedown: {
        "bf-north": { cardId: "eon", controller: "p1", hiddenOnTurn: 1 },
      },
    };
    const { state: after } = settle(
      take(state, {
        type: "playUnitFromHand",
        playerId: "p1",
        cardId: "eon",
        destination: NORTH,
      }),
      choosing("ally"),
    );

    expect(after.permanents.eon?.attachedTo).toBe("ally");
    expect(mightOf(after, "ally")).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Whole games.
// ---------------------------------------------------------------------------

/**
 * The new list against every other, played out by the same random driver the
 * other decks' playthroughs use. What this catches is a decision nobody can
 * answer or a loop that never ends — the shapes a new mechanism breaks in.
 */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function whoActs(state: GameState): PlayerId {
  if (state.pending !== null) return state.pending.player;
  if (state.chain.length > 0 && state.priority !== null) return state.priority;
  if (state.showdown !== null) return state.showdown.focus;
  return state.turn.player;
}

/** `playthrough.test.ts`'s driver: uniform over `legalActions`, invariants checked. */
function play(
  seed: number,
  maxSteps: number,
  decks: [number, number],
): { state: GameState; stuck: boolean } {
  const started = startGame(matchup({ decks, seed }));
  if (!started.ok) throw new Error(`setup failed: ${JSON.stringify(started.errors)}`);
  let state = started.state;
  const rand = lcg(seed);
  for (let steps = 0; state.winner === null && steps < maxSteps; steps += 1) {
    const actor = whoActs(state);
    let options = legalActions(state, actor);
    if (options.length === 0) {
      options = legalActions(state, actor === "p1" ? "p2" : "p1");
      if (options.length === 0) return { state, stuck: true };
    }
    const action = chooseAction(state, options, rand);
    if (action === undefined) return { state, stuck: true };
    const before = state;
    const result = applyAction(state, action);
    if (!result.ok) {
      throw new Error(
        `legalActions offered an illegal action: ${JSON.stringify(action)} → ${result.reason}`,
      );
    }
    state = result.state;
    checkInvariants(state, action, before);
  }
  return { state, stuck: false };
}

describe("full games with the Teemo deck", () => {
  const seeds = [1, 2, 3];
  for (const against of [0, 1, 2, 3, 4]) {
    it.each(seeds)(`against list ${against}, seed %i`, (seed) => {
      const { state, stuck } = play(seed, 4000, [TEEMO_AT, against]);

      expect(stuck).toBe(false);
      expect(state.winner).not.toBeNull();
      expect(state.pending).toBeNull();
    });
  }
});
