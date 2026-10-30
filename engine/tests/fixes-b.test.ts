/**
 * Group B of the fixes found while porting the engine to Rust (port/MISMATCHES.md).
 * Each test reproduces one entry on a board a real game could reach, through
 * `applyAction`, so the golden export replays it on the Rust port too.
 */
import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { zhonyasHourglass } from "../src/decks/akali.js";
import { cataclysmicDuel } from "../src/decks/body-ven.js";
import { sorakaWanderer } from "../src/decks/order-sfd.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const RICH = pool({ energy: 30, power: { body: 9, mind: 9, fury: 9, calm: 9, chaos: 9, order: 9 }, universalPower: 9 });

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus; `prefer` picks an answer where wanted. */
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

const naming = (id: CardId) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.includes(id));
const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const play = (state: GameState, cardId: string, playerId: PlayerId = "p1", extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });

describe("Cataclysmic Duel with a choice of replacement (R412, R373)", () => {
  // p1 keeps one of three while holding Zhonya's Hourglass: its one replacement
  // could save either of the two doomed units, so `replacementChoices` offers
  // a choice. The kill cannot be lost to it.
  it("the rest die: the Hourglass saves the first doomed unit, the other dies", () => {
    const state = makeState({
      p1: { hand: ["duel"], runePool: RICH },
      cards: [as(cataclysmicDuel, "duel"), as(zhonyasHourglass, "hourglass"), unit("a"), unit("b"), unit("c"), unit("x"), unit("y")],
      permanents: [
        { cardId: "hourglass" },
        { cardId: "a" },
        { cardId: "b" },
        { cardId: "c" },
        { cardId: "x", controller: "p2" },
        { cardId: "y", controller: "p2" },
      ],
    });
    const done = settle(play(state, "duel"), (options, s) => (s.pending?.player === "p1" ? naming("a")(options) : naming("x")(options))).state;
    expect(done.permanents.a).toBeDefined();
    expect(done.permanents.x).toBeDefined();
    expect(done.permanents.y).toBeUndefined();
    // One of the two doomed is saved and recalled; the other is dead.
    expect(done.permanents.hourglass).toBeUndefined();
    expect(done.permanents.b).toMatchObject({ exhausted: true, damage: 0 });
    expect(done.permanents.c).toBeUndefined();
  });
});

describe("'Kill me' with two contending death replacements (R372)", () => {
  // A [Temporary] unit standing beside Soraka, Wanderer (it is weaker) while
  // its controller holds Zhonya's Hourglass: two replacements for one death.
  it("the death is replaced, not lost", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"] },
      cards: [
        as(zhonyasHourglass, "hourglass"),
        as(sorakaWanderer, "soraka"),
        unit("temp", { might: 1, keywords: ["temporary"] }),
        unit("d1"),
        unit("d2"),
        unit("d3"),
        unit("d4"),
      ],
      permanents: [{ cardId: "hourglass" }, { cardId: "soraka", location: NORTH }, { cardId: "temp", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const step = settle(take(state, { type: "endTurn", playerId: "p2" }));
    // Taken unasked, as `kill` takes it (R372's deviation): the first offered,
    // the Hourglass, which is killed instead, and the unit is recalled.
    expect(step.state.permanents.hourglass).toBeUndefined();
    expect(step.state.permanents.temp).toMatchObject({ location: { kind: "base", player: "p1" } });
    expect(step.events.some((e) => e.type === "eventReplaced" && e.subject === "temp")).toBe(true);
  });
});
