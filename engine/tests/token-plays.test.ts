import { describe, expect, it } from "vitest";
import { execute } from "../src/abilities.js";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, attachSelf, createToken, draw } from "../src/builders.js";
import { FREE } from "../src/cost.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { seatOf } from "../src/state.js";
import type { CardInstance, Cost, GameState, Location, PlayerId } from "../src/state.js";
import type { TokenKind } from "../src/tokens.js";
import { collectTriggers } from "../src/triggers.js";
import { chainItemCardId } from "../src/chain.js";
import { viktorInnovator } from "../src/decks/champions.js";
import { rockfallPath } from "../src/decks/diana.js";
import { magmaWurm } from "../src/decks/fury-ogn.js";
import { ravenbloomPrefect } from "../src/decks/kennen.js";
import { namiHeadstrong } from "../src/decks/calm-unl.js";
import { emperorOfTheSands } from "../src/decks/legends.js";
import { valleyOfIdols } from "../src/decks/neutral.js";
import { emperorsDais, pridestalker, starSpring } from "../src/decks/rengar.js";
import { vexApathetic } from "../src/decks/vex.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * R185.2.a: "Tokens can be played by their owner if their card type is
 * played, following all the applicable steps for playing a card". R350.2:
 * "Tokens are not cards, but can still be Played." Every card that makes a
 * token says "play", so a token's arrival is a unit (or gear) played: its own
 * Play Effects fire (R383.4.a) and "when you play a unit" sees it. "Non-token"
 * cards and "when you play a card" (R185: "Tokens are not cards") do not.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 9, universalPower: 9 });

/** A permanent whose free ability plays `count` tokens (to base unless told). */
function maker(id: string, token: TokenKind, to?: "base" | "sourceLocation", count = 1): CardInstance {
  return {
    id,
    name: id,
    type: "gear",
    cost: FREE,
    keywords: [],
    abilities: [activated([], createToken(token, count, to === undefined ? {} : { to }))],
  };
}

/** An Equipment whose Equip costs `equipCost`, worth +2 Might attached. */
function equipment(id: string, equipCost: Partial<Cost>): CardInstance {
  return {
    id,
    name: id,
    type: "gear",
    cost: { ...FREE, energy: 1 },
    keywords: [],
    tags: ["Equipment"],
    abilities: [
      {
        kind: "activated",
        timing: "default",
        costs: [{ kind: "pay", cost: { ...FREE, ...equipCost } }],
        effect: attachSelf(),
        targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      },
    ],
    attachment: { mightBonus: 2, keywords: [] },
  };
}

interface Run {
  state: GameState;
  events: GameEvent[];
  /** Every prompt met on the way, in order. */
  prompts: { player: PlayerId; kind: string }[];
}

function take(state: GameState, action: Action): Run {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events, prompts: [] };
}

/** Plays out answers, priority and focus; `prefer` picks an answer where wanted. */
function settle(
  from: Run,
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): Run {
  let state = from.state;
  const events = [...from.events];
  const prompts = [...from.prompts];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      prompts.push({ player: state.pending.player, kind: state.pending.prompt.kind });
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options, state) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    } else if (state.showdown !== null) {
      next = { type: "passFocus", playerId: state.showdown.focus };
    }
    if (next === undefined) break;
    const result = applyAction(state, next);
    if (!result.ok) throw new Error(`refused ${next.type}: ${result.reason}`);
    state = result.state;
    events.push(...result.events);
  }
  return { state, events, prompts };
}

/** "Play a Recruit here", resolved by a source standing at `NORTH`, and what it triggers. */
function playedHere(state: GameState): { state: GameState; events: GameEvent[]; triggered: string[] } {
  const made = execute(state, createToken("recruit", 1, { to: "sourceLocation" }), {
    controller: "p1",
    sourceId: "caller",
    targets: [],
    sourceLocation: NORTH,
  });
  return { ...made, triggered: collectTriggers(made.state, made.events).map((item) => chainItemCardId(item)) };
}

const use = (playerId: PlayerId, sourceId: string): Action => ({ type: "activateAbility", playerId, sourceId, abilityIndex: 0 });
const yes = (options: Action[]): Action | undefined => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]): Action | undefined => options.find((a) => a.type === "decide" && a.perform === false);
const targeting = (id: string) => (options: Action[]): Action | undefined =>
  options.find((a) => a.type === "decide" && (a.targets ?? []).includes(id));
const tokens = (state: GameState, name: string): string[] =>
  Object.keys(state.permanents).filter((id) => state.cards[id]?.isToken === true && state.cards[id]?.name === name);
const triggeredBy = (events: GameEvent[], sourceId: string): number =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === sourceId).length;

// ---------------------------------------------------------------------------
// The token's own Play Effects: [Weaponmaster] on a Sand Soldier (R821.1.c).
// ---------------------------------------------------------------------------

describe("Emperor of the Sands: a Sand Soldier played by the legend gets its [Weaponmaster] (R821.1.c)", () => {
  const board = (options: { gearOnBoard?: boolean; energy?: number } = {}) =>
    makeState({
      // [1] for the legend's ability, and the rest for the Equip cost.
      p1: { legend: "azir", hand: ["blade"], runePool: pool({ energy: options.energy ?? 5, universalPower: 2 }) },
      cards: [{ ...emperorOfTheSands, id: "azir" }, equipment("blade", { energy: 0 }), equipment("sword", { energy: 1, anyPower: 1 })],
      permanents: options.gearOnBoard === false ? [] : [{ cardId: "sword", controller: "p1" }],
    });
  /** "Use only if you've played an Equipment this turn", then the ability. */
  const soldier = (state: GameState): Run => {
    const equipped = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "blade" })).state;
    return take(equipped, { type: "activateAbility", playerId: "p1", sourceId: "azir", abilityIndex: 1 });
  };

  it("offers the Equip, pays its cost reduced by [A], and attaches", () => {
    const made = settle(soldier(board()), (options) => yes(options) ?? targeting("sword")(options));
    const [id] = tokens(made.state, "Sand Soldier");

    expect(made.events.some((e) => e.type === "unitPlayed" && e.cardId === id && e.token === true)).toBe(true);
    expect(made.prompts.map((p) => p.kind)).toContain("confirmOptional");
    expect(made.state.permanents.sword?.attachedTo).toBe(id);
    expect(mightOf(made.state, id!)).toBe(4);
    // [1] for the blade, [1] for the legend, and [1][A] less [A] for the Equip.
    const left = seatOf(made.state, "p1").runePool.buckets[0]!;
    expect(left.energy).toBe(2);
    expect(left.universalPower).toBe(2);
  });

  it("can be declined", () => {
    const made = settle(soldier(board()), no);
    const [id] = tokens(made.state, "Sand Soldier");

    expect(made.prompts.map((p) => p.kind)).toContain("confirmOptional");
    expect(made.state.permanents.sword?.attachedTo).toBeUndefined();
    expect(mightOf(made.state, id!)).toBe(2);
    expect(seatOf(made.state, "p1").runePool.buckets[0]!.energy).toBe(3);
  });

  it("can choose the Equipment that was just played", () => {
    const made = settle(soldier(board({ gearOnBoard: false })), (options) => yes(options) ?? targeting("blade")(options));
    const [id] = tokens(made.state, "Sand Soldier");

    expect(made.state.permanents.blade?.attachedTo).toBe(id);
  });
});

describe("a Sand Soldier with nothing to attach", () => {
  it("is played with no offer when its controller has no Equipment", () => {
    const state = makeState({
      p1: { legend: "azir", runePool: RICH },
      cards: [{ ...emperorOfTheSands, id: "azir" }, maker("forge", "sandSoldier", "base")],
      permanents: [{ cardId: "forge", controller: "p1" }],
    });
    const made = settle(take(state, use("p1", "forge")), yes);
    const [id] = tokens(made.state, "Sand Soldier");

    expect(keywordsOf(made.state, id!)).toContain("weaponmaster");
    // R355.8: with no Equipment to choose, the ability does nothing.
    expect(Object.values(made.state.permanents).some((p) => p.attachedTo !== undefined)).toBe(false);
    expect(made.state.pending).toBeNull();
    expect(made.state.chain).toEqual([]);
  });
});

describe("Emperor's Dais: the Sand Soldier it plays gets the legend's [Weaponmaster]", () => {
  const DAIS: Location = { kind: "battlefield", id: "dais" };
  const board = () =>
    makeState({
      p1: { legend: "azir", runePool: pool({ energy: 5, universalPower: 2 }) },
      cards: [{ ...emperorOfTheSands, id: "azir" }, { ...emperorsDais, id: "dais" }, unit("scout", { might: 2 }), equipment("sword", { energy: 1, anyPower: 1 })],
      permanents: [
        { cardId: "scout", controller: "p1" },
        { cardId: "sword", controller: "p1" },
      ],
      battlefields: ["dais"],
    });
  const conquer = (prefer: (options: Action[]) => Action | undefined): Run =>
    settle(take(board(), { type: "standardMove", playerId: "p1", cardId: "scout", destination: DAIS }), prefer);

  it("pays the reduced Equip cost and attaches", () => {
    const made = conquer((options) => yes(options) ?? targeting("scout")(options) ?? targeting("sword")(options));
    const [id] = tokens(made.state, "Sand Soldier");

    expect(id).toBeDefined();
    expect(made.state.permanents[id!]?.location).toEqual(DAIS);
    expect(seatOf(made.state, "p1").hand).toContain("scout");
    expect(made.state.permanents.sword?.attachedTo).toBe(id);
    // [1] for the Dais, then [1][A] less [A] for the Equip.
    const left = seatOf(made.state, "p1").runePool.buckets[0]!;
    expect(left.energy).toBe(3);
    expect(left.universalPower).toBe(2);
  });

  it("can be declined after the Dais was accepted", () => {
    let asked = 0;
    const made = conquer((options) => {
      const perform = yes(options);
      if (perform === undefined) return targeting("scout")(options);
      asked += 1;
      return asked === 1 ? perform : no(options);
    });
    const [id] = tokens(made.state, "Sand Soldier");

    expect(asked).toBe(2);
    expect(id).toBeDefined();
    expect(made.state.permanents.sword?.attachedTo).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Other cards' "when you play a unit".
// ---------------------------------------------------------------------------

describe("\"when you play a unit\" sees a unit token (R185.2.a)", () => {
  it("Pridestalker: a Recruit an effect plays gives a unit +1 Might", () => {
    const state = makeState({
      p1: { legend: "rengar" },
      cards: [{ ...pridestalker, id: "rengar" }, maker("horn", "recruit", "base"), unit("ally", { might: 3 })],
      permanents: [{ cardId: "horn", controller: "p1" }, { cardId: "ally", controller: "p1" }],
    });
    const made = settle(take(state, use("p1", "horn")), targeting("ally"));

    expect(triggeredBy(made.events, "rengar")).toBe(1);
    expect(mightOf(made.state, "ally")).toBe(4);
  });

  it("Pridestalker: two tokens played by one effect are two plays", () => {
    const state = makeState({
      p1: { legend: "rengar" },
      cards: [{ ...pridestalker, id: "rengar" }, maker("horn", "recruit", "base", 2), unit("ally", { might: 3 })],
      permanents: [{ cardId: "horn", controller: "p1" }, { cardId: "ally", controller: "p1" }],
    });
    const made = settle(take(state, use("p1", "horn")), targeting("ally"));

    expect(tokens(made.state, "Recruit")).toHaveLength(2);
    expect(triggeredBy(made.events, "rengar")).toBe(2);
    expect(mightOf(made.state, "ally")).toBe(5);
  });

  it("Vex, Apathetic: stuns a unit token an opponent plays", () => {
    const start = makeState({
      cards: [{ ...vexApathetic, id: "vex" }, maker("horn", "recruit", "base")],
      permanents: [
        { cardId: "vex", controller: "p1", location: NORTH },
        { cardId: "horn", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const state = { ...start, turn: { ...start.turn, player: "p2" as PlayerId } };
    const made = settle(take(state, use("p2", "horn")));
    const [id] = tokens(made.state, "Recruit");

    expect(triggeredBy(made.events, "vex")).toBe(1);
    expect(made.state.permanents[id!]?.stunned).toBe(true);
  });

  it("Vex, Apathetic: not while she is in base", () => {
    const start = makeState({
      cards: [{ ...vexApathetic, id: "vex" }, maker("horn", "recruit", "base")],
      permanents: [
        { cardId: "vex", controller: "p1" },
        { cardId: "horn", controller: "p2" },
      ],
    });
    const state = { ...start, turn: { ...start.turn, player: "p2" as PlayerId } };
    const made = settle(take(state, use("p2", "horn")));
    const [id] = tokens(made.state, "Recruit");

    expect(made.state.permanents[id!]?.stunned).toBeUndefined();
  });

  it("Valley of Idols: \"a unit here\" sees a token played here", () => {
    const made = playedHere(
      makeState({
        cards: [{ ...valleyOfIdols, id: "bf-north" }, unit("caller")],
        permanents: [{ cardId: "caller", controller: "p1", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
    );
    const [id] = tokens(made.state, "Recruit");

    expect(made.state.permanents[id!]?.location).toEqual(NORTH);
    expect(made.triggered).toEqual(["bf-north"]);
  });

  it("Ravenbloom Prefect: an opponent's Gold token is a gear played", () => {
    const start = makeState({
      cards: [{ ...ravenbloomPrefect, id: "prefect" }, unit("miner", { abilities: [activated([], createToken("gold"))] })],
      permanents: [
        { cardId: "prefect", controller: "p1" },
        { cardId: "miner", controller: "p2" },
      ],
    });
    const state = { ...start, turn: { ...start.turn, player: "p2" as PlayerId } };
    const made = settle(take(state, use("p2", "miner")), yes);

    expect(tokens(made.state, "Gold")).toEqual([]);
    expect(made.state.permanents.prefect).toBeUndefined();
  });
});

describe("cards that exclude tokens keep excluding them", () => {
  it("Star Spring: \"a non-token unit here\" does not see a token played here", () => {
    const made = playedHere(
      makeState({
        cards: [{ ...starSpring, id: "bf-north" }, unit("caller")],
        permanents: [{ cardId: "caller", controller: "p1", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
    );
    const [id] = tokens(made.state, "Recruit");

    expect(made.state.permanents[id!]?.location).toEqual(NORTH);
    expect(made.events.some((e) => e.type === "unitPlayed" && e.cardId === id)).toBe(true);
    expect(made.triggered).toEqual([]);
  });

  it("Viktor, Innovator: \"when you play a card\" does not see a token (R185: tokens are not cards)", () => {
    const start = makeState({
      cards: [{ ...viktorInnovator, id: "viktor" }, unit("caller")],
      permanents: [{ cardId: "viktor", controller: "p1" }, { cardId: "caller", controller: "p1" }],
    });
    // "On an opponent's turn."
    const state = { ...start, turn: { ...start.turn, player: "p2" as PlayerId } };
    const made = execute(state, createToken("recruit", 1, { to: "base" }), { controller: "p1", sourceId: "caller", targets: [] });

    expect(made.events.some((e) => e.type === "unitPlayed" && e.token === true)).toBe(true);
    expect(collectTriggers(made.state, made.events)).toEqual([]);
    // The same board does answer a card being played.
    expect(
      collectTriggers(made.state, [{ type: "unitPlayed", playerId: "p1", cardId: "caller" }]).map((item) => chainItemCardId(item)),
    ).toEqual(["viktor"]);
  });

  it("[Legion]: a played token is not \"another card\" (R812.1.b.1)", () => {
    const legionnaire = unit("legionnaire", {
      abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, requires: { kind: "legion" }, effect: draw(1) }],
    });
    const state = makeState({
      p1: { hand: ["legionnaire"], mainDeck: ["d1"], runePool: RICH },
      cards: [legionnaire, unit("d1"), maker("horn", "recruit", "base")],
      permanents: [{ cardId: "horn", controller: "p1" }],
    });
    const made = settle(take(state, use("p1", "horn")));
    const played = settle(take(made.state, { type: "playUnitFromHand", playerId: "p1", cardId: "legionnaire" }));

    expect(seatOf(played.state, "p1").hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// How a played token enters.
// ---------------------------------------------------------------------------

describe("a unit token enters as a played unit does", () => {
  it("Magma Wurm: \"Other friendly units enter ready\" readies a token", () => {
    const state = makeState({
      cards: [{ ...magmaWurm, id: "wurm" }, maker("horn", "recruit", "base")],
      permanents: [{ cardId: "wurm", controller: "p1" }, { cardId: "horn", controller: "p1" }],
    });
    const made = settle(take(state, use("p1", "horn")));
    const [id] = tokens(made.state, "Recruit");

    expect(made.state.permanents[id!]?.exhausted).toBe(false);
  });

  it("without it, a token enters exhausted (R185.2.d)", () => {
    const state = makeState({
      cards: [maker("horn", "recruit", "base")],
      permanents: [{ cardId: "horn", controller: "p1" }],
    });
    const made = settle(take(state, use("p1", "horn")));
    const [id] = tokens(made.state, "Recruit");

    expect(made.state.permanents[id!]?.exhausted).toBe(true);
  });

  it("Nami, Headstrong: \"the next time you play a unit this turn\" readies and buffs a token, once", () => {
    const start = makeState({
      cards: [{ ...namiHeadstrong, id: "nami" }, maker("horn", "recruit", "base", 2)],
      permanents: [{ cardId: "nami", controller: "p1" }, { cardId: "horn", controller: "p1" }],
    });
    const state: GameState = {
      ...start,
      modifiers: [
        ...start.modifiers,
        { id: "next", targetId: "p1", modification: { layer: "ability", op: "nextUnitPlayedBonus" }, duration: "thisTurn" },
      ],
    };
    const made = settle(take(state, use("p1", "horn")));
    const [first, second] = tokens(made.state, "Recruit");

    expect(made.state.permanents[first!]).toMatchObject({ exhausted: false, buffed: true });
    expect(made.state.permanents[second!]?.exhausted).toBe(true);
    expect(made.state.permanents[second!]?.buffed).toBeUndefined();
    expect(made.state.modifiers.some((m) => m.modification.op === "nextUnitPlayedBonus")).toBe(false);
  });

  it("Rockfall Path: \"Units can't be played here\" stops a token played here", () => {
    const made = playedHere(
      makeState({
        cards: [{ ...rockfallPath, id: "bf-north" }, unit("caller")],
        permanents: [{ cardId: "caller", controller: "p1", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
    );

    expect(tokens(made.state, "Recruit")).toEqual([]);
    expect(made.events).toEqual([]);
  });

  it("Rockfall Path is not offered to a token that may go anywhere", () => {
    const state = makeState({
      cards: [{ ...rockfallPath, id: "bf-north" }, maker("horn", "recruit")],
      permanents: [{ cardId: "horn", controller: "p1" }],
      battlefields: [["bf-north", "p1"]],
    });
    const made = settle(take(state, use("p1", "horn")));
    const [id] = tokens(made.state, "Recruit");

    expect(made.prompts).toEqual([]);
    expect(made.state.permanents[id!]?.location).toEqual(BASE);
  });
});
