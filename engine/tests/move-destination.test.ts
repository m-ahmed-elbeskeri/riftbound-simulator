import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, moveUnit } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import { NO_TARGET } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { shurikenFlip } from "../src/decks/akali.js";
import { dragonsRage } from "../src/decks/calm-ogn.js";
import { apprenticeSmith } from "../src/decks/calm-sfd.js";
import { skywardStrike } from "../src/decks/calm-unl.js";
import { charm } from "../src/decks/masteryi.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * R446.1 — "A Permanent changing its position from any space on the Board to
 * another space on the Board is a Move" (R420.1: "between two Locations").
 * So a destination the unit already stands at is no Move: it is not offered
 * where the player chooses one (R355.16), and an effect that names it does
 * nothing, with no `unitMoved` for "when I move" to see.
 *
 * Found in a match: Shuriken Flip's "move a friendly unit" was authored as a
 * move to base, and Apprentice Smith drew cards off moves from base to base.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const P1_BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 20, power: { calm: 5, fury: 5, body: 5, chaos: 5 }, universalPower: 9 });

type Step = { state: GameState; events: GameEvent[] };

function take(state: GameState, action: Action): Step {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/** Passes priority and answers with the first legal answer until nothing is left. */
function settle(from: Step): Step {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      next = legalActions(state, state.pending.player).find((a) => a.type === "decide");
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

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const moved = (events: GameEvent[], cardId?: string) =>
  events.filter((e) => e.type === "unitMoved" && (cardId === undefined || e.cardId === cardId));
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[]): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), targeting: { filters } }],
});
/** The targets of every legal way to play `cardId`. */
const plays = (state: GameState, cardId: string): string[][] =>
  legalActions(state, "p1").flatMap((a) => (a.type === "playSpell" && a.cardId === cardId ? [a.targets ?? []] : []));

describe("Shuriken Flip: 'move a friendly unit' goes where its controller chooses", () => {
  function board(): GameState {
    return makeState({
      p1: { hand: ["flip"], runePool: RICH, mainDeck: ["d1", "d2"] },
      cards: [as(shurikenFlip, "flip"), unit("walker"), unit("fighter"), unit("foe", { might: 5 }), unit("d1"), unit("d2")],
      permanents: [
        { cardId: "walker", controller: "p1" },
        { cardId: "fighter", controller: "p1", location: NORTH },
        { cardId: "foe", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
  }
  const flip = (targets: string[]): Action => ({ type: "playSpell", playerId: "p1", cardId: "flip", targets });

  it("moves a unit in base to a battlefield, not back to its base", () => {
    const done = settle(take(board(), flip([NO_TARGET, "walker", "bf-north"])));

    expect(done.state.permanents.walker?.location).toEqual(NORTH);
    expect(moved(done.events, "walker")).toHaveLength(1);
  });

  it("moves a unit from one battlefield to another, or to its base, and deals its 2 first", () => {
    const across = settle(take(board(), flip(["foe", "fighter", "bf-south"])));
    // It arrives beside the enemy there (and then fights it, which is not this test's business).
    expect(moved(across.events, "fighter")).toMatchObject([{ from: NORTH, to: SOUTH }]);
    expect(across.events.some((e) => e.type === "damageDealt" && e.cardId === "foe" && e.amount === 2)).toBe(true);

    const home = settle(take(board(), flip([NO_TARGET, "fighter", "p1"])));
    expect(home.state.permanents.fighter?.location).toEqual(P1_BASE);
  });

  it("offers every other location and never the one the unit stands at (R355.16)", () => {
    const offered = plays(board(), "flip").filter((targets) => targets[0] === NO_TARGET);
    const destinations = (unitId: string) =>
      offered.filter((targets) => targets[1] === unitId).map((targets) => targets[2]).sort();

    expect(destinations("walker")).toEqual(["bf-north", "bf-south"]);
    expect(destinations("fighter")).toEqual(["bf-south", "p1"]);
  });

  it("refuses a destination that is where the unit already is", () => {
    expect(applyAction(board(), flip([NO_TARGET, "walker", "p1"]))).toMatchObject({ ok: false, reason: "invalidTarget" });
    expect(applyAction(board(), flip([NO_TARGET, "fighter", "bf-north"]))).toMatchObject({ ok: false, reason: "invalidTarget" });
  });
});

describe("a destination the unit already stands at is not a Move (R446.1)", () => {
  /** Apprentice Smith: "When I move, reveal the top card of your Main Deck. If it's a gear, draw it." */
  function board(at: Location): GameState {
    const toBase = spellDoing("home", moveUnit("base", 0), [{ type: "unit", controller: "friendly" }]);
    const gear: CardInstance = { ...unit("top", { type: "gear" }) };
    return makeState({
      p1: { hand: ["home"], runePool: RICH, mainDeck: ["top", "next"] },
      cards: [toBase, as(apprenticeSmith, "smith"), gear, unit("next")],
      permanents: [{ cardId: "smith", controller: "p1", location: at }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }
  const home: Action = { type: "playSpell", playerId: "p1", cardId: "home", targets: ["smith"] };

  it("'move it to base' on a unit in its base: no unitMoved, no 'when I move', no card drawn", () => {
    const done = settle(take(board(P1_BASE), home));

    expect(moved(done.events)).toEqual([]);
    expect(done.events.filter((e) => e.type === "abilityTriggered" && e.cardId === "smith")).toEqual([]);
    expect(done.state.players.p1!.hand).toEqual([]);
    expect(done.state.players.p1!.mainDeck).toEqual(["top", "next"]);
    expect(done.state.permanents.smith?.movesThisTurn ?? 0).toBe(0);
  });

  it("the same effect from a battlefield is a Move, and Apprentice Smith draws the gear", () => {
    const done = settle(take(board(NORTH), home));

    expect(moved(done.events, "smith")).toHaveLength(1);
    expect(done.state.permanents.smith?.location).toEqual(P1_BASE);
    expect(done.state.players.p1!.hand).toEqual(["top"]);
    expect(done.state.permanents.smith?.movesThisTurn).toBe(1);
  });

  it("every way an effect names a destination: 'here', 'there', a chosen battlefield, a chosen location", () => {
    const state = board(NORTH);
    const context = { controller: "p1" as const, sourceId: "smith", targets: ["smith", "bf-north"], sourceLocation: NORTH, eventLocation: NORTH };
    const effects: Effect[] = [
      moveUnit("sourceLocation", 0),
      moveUnit("eventLocation", 0),
      { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
      { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
    ];
    for (const effect of effects) {
      const outcome = execute(state, effect, context);
      expect(outcome.events).toEqual([]);
      expect(outcome.state).toBe(state);
    }
  });
});

describe("cards that choose a destination do not offer the unit's own location", () => {
  const board = (card: CardInstance): GameState =>
    makeState({
      p1: { hand: ["spell"], runePool: RICH },
      cards: [as(card, "spell"), unit("foe"), unit("other")],
      permanents: [
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "other", controller: "p2", location: { kind: "base", player: "p2" } },
      ],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
  /** The destinations offered for `foe`, over every mode. */
  const destinationsFor = (card: CardInstance): string[] => [
    ...new Set(
      plays(board(card), "spell")
        .filter((targets) => targets[0] === "foe" && targets[1] !== undefined)
        .map((targets) => targets[1]!),
    ),
  ];

  it("Charm", () => {
    expect(destinationsFor(charm).sort()).toEqual(["bf-south"]);
  });
  it("Skyward Strike", () => {
    expect(destinationsFor(skywardStrike)).not.toContain("bf-north");
    expect(destinationsFor(skywardStrike)).toContain("bf-south");
  });
  it("Dragon's Rage", () => {
    // A player's id names a base, always the moved unit's own (`locationNamedBy`).
    expect(destinationsFor(dragonsRage).sort()).toEqual(["bf-south", "p1"]);
  });
});
