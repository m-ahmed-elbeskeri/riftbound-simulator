import { describe, expect, it } from "vitest";
import { boneshiver } from "../engine/src/decks/body-sfd.js";
import { brutalizer } from "../engine/src/decks/calm-sfd.js";
import { emperorOfTheSands } from "../engine/src/decks/legends.js";
import { makeState, pool, runeCard } from "../engine/tests/fixtures.js";
import { applyAction } from "./engine.js";
import type { CardInstance, GameState } from "./engine.js";
import { legalMoves, whoActs } from "./moves.js";
import type { Move } from "./moves.js";

/**
 * [Weaponmaster] (R821) through the move list a player or a bot sees.
 *
 * In matches an Azir deck's Sand Soldier said yes, chose an Equipment, and
 * nothing attached: the Equip cost was taken from the pool alone, as the play
 * effect resolved, with the pool long empty. The engine now asks "pay" or
 * "skip" when the pool can't cover it, and "pay" reaches the runes.
 */

/** Emperor of the Sands has just played a Sand Soldier; `gear` sits unattached in base. */
function soldierPlayed(gear: CardInstance, runes: number): GameState {
  const runeIds = Array.from({ length: runes }, (_, i) => `rune${i + 1}`);
  const base = makeState({
    p1: { legend: "azir", runes: runeIds, runePool: pool({ energy: 1 }) },
    cards: [{ ...emperorOfTheSands, id: "azir" }, { ...gear, id: "gear" }, ...runeIds.map((id) => runeCard(id, "calm"))],
    permanents: [{ cardId: "gear", controller: "p1" }],
  });
  const state: GameState = {
    ...base,
    runes: Object.fromEntries(runeIds.map((id) => [id, { cardId: id, domain: "calm" as const, exhausted: false }])),
    playedThisTurn: { ...base.playedThisTurn, p1: ["gear"] },
  };
  const made = applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "azir", abilityIndex: 1 });
  if (!made.ok) throw new Error(made.reason);
  return made.state;
}

/** Plays moves until the game stops asking: yes, then "pay" where it is asked, else the first move. */
function play(start: GameState): { state: GameState; seen: string[] } {
  let state = start;
  const seen: string[] = [];
  for (let guard = 0; guard < 40; guard += 1) {
    if (state.pending === null && state.chain.length === 0 && state.showdown === null) break;
    const moves = legalMoves(state, whoActs(state));
    seen.push(...moves.map((m) => m.label));
    const move: Move | undefined =
      moves.find((m) => m.label.endsWith("yes")) ?? moves.find((m) => m.label.includes("[pay]")) ?? moves[0];
    if (move === undefined) break;
    state = move.next;
  }
  return { state, seen };
}

const soldierOf = (state: GameState): string =>
  Object.keys(state.permanents).find((id) => state.cards[id]?.name === "Sand Soldier")!;

describe("[Weaponmaster] in the move list", () => {
  it("Brutalizer attaches with an empty pool: nothing is asked about paying and nothing fizzles", () => {
    const run = play(soldierPlayed(brutalizer, 2));

    expect(run.state.permanents.gear?.attachedTo).toBe(soldierOf(run.state));
    expect(run.seen.filter((label) => label.includes("fizzles"))).toEqual([]);
    expect(run.seen.filter((label) => label.includes("[pay]"))).toEqual([]);
  });

  it("Boneshiver's [1] is offered as a payable answer and paid from a rune", () => {
    const run = play(soldierPlayed(boneshiver, 2));

    expect(run.seen.some((label) => label.includes("[pay]") && !label.includes("fizzles"))).toBe(true);
    expect(run.seen.some((label) => label.includes("[skip]"))).toBe(true);
    expect(run.state.permanents.gear?.attachedTo).toBe(soldierOf(run.state));
    expect(Object.values(run.state.runes).filter((rune) => rune.exhausted)).toHaveLength(1);
  });

  it("with nothing to pay it, the 'pay' answer says it comes to nothing, and 'skip' does not", () => {
    const run = play(soldierPlayed(boneshiver, 0));

    expect(run.seen.some((label) => label.includes("[pay]") && label.endsWith("(can't pay, fizzles)"))).toBe(true);
    expect(run.seen.some((label) => label.includes("[skip]") && label.includes("fizzles"))).toBe(false);
    expect(run.state.permanents.gear?.attachedTo).toBeUndefined();
  });
});
