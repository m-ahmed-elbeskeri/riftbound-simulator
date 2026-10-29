import { describe, expect, it } from "vitest";
import { deceiver } from "../engine/src/decks/leblanc.js";
import { makeState, unit } from "../engine/tests/fixtures.js";
import { applyAction } from "./engine.js";
import type { GameState } from "./engine.js";
import { legalMoves, whoActs } from "./moves.js";
import type { Move } from "./moves.js";

/**
 * Deceiver (LeBlanc) through the move list a player or a bot sees.
 *
 * Its "discard 1 and exhaust me to" is a triggered ability's base cost
 * (R383.3.b) that names a card to choose (R422.1.a). The engine used to have
 * no way to ask which, so the ability was declined every time and the client
 * showed `chooseTargets (Deceiver) [...] (can't pay, fizzles)` with cards in
 * hand. It asks now (`chooseCost`), and the move list says what is paid.
 */

/** p1's Legend is Deceiver; `Ally` has just conquered the open battlefield. */
function conquered(hand: string[]): GameState {
  const state = makeState({
    p1: { legend: "dc", hand },
    cards: [{ ...deceiver, id: "dc" }, unit("ally", { name: "Ally", might: 2 }), unit("h1", { name: "Spare One" }), unit("h2", { name: "Spare Two" })],
    permanents: [{ cardId: "ally" }],
    battlefields: ["bf-north"],
  });
  const moved = applyAction(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: { kind: "battlefield", id: "bf-north" } });
  if (!moved.ok) throw new Error(moved.reason);
  return moved.state;
}

/** Plays moves until the game stops asking, taking `pick`'s choice at each question. */
function play(start: GameState, pick: (moves: Move[], state: GameState) => Move | undefined): { state: GameState; seen: string[] } {
  let state = start;
  const seen: string[] = [];
  for (let guard = 0; guard < 40; guard += 1) {
    if (state.pending === null && state.chain.length === 0 && state.showdown === null) break;
    const moves = legalMoves(state, whoActs(state));
    seen.push(...moves.map((m) => m.label));
    const move = pick(moves, state) ?? moves[0];
    if (move === undefined) break;
    state = move.next;
  }
  return { state, seen };
}

const tokens = (state: GameState) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.isToken === true);

describe("Deceiver in the move list", () => {
  it("is payable with a card in hand: no answer is marked as fizzling, and the discard is a labelled choice", () => {
    const run = play(conquered(["h1", "h2"]), (moves, state) => {
      const kind = state.pending?.prompt.kind;
      if (kind === "confirmOptional") return moves.find((m) => m.label === "confirmOptional (Deceiver) yes");
      if (kind === "chooseCost") return moves.find((m) => m.label.includes("Spare Two"));
      return undefined;
    });
    expect(run.seen).toContain("confirmOptional (Deceiver) yes");
    expect(run.seen).toContain("chooseTargets (Deceiver) [Ally]");
    expect(run.seen).toContain("chooseCost (Deceiver) discard [Spare One]");
    expect(run.seen).toContain("chooseCost (Deceiver) discard [Spare Two]");
    expect(run.seen.filter((label) => label.includes("fizzles"))).toEqual([]);
    // And it did what it says: the token is there, the named card is gone.
    expect(tokens(run.state)).toHaveLength(1);
    expect(run.state.players.p1!.hand).toEqual(["h1"]);
    expect(run.state.players.p1!.trash).toEqual(["h2"]);
    expect(run.state.players.p1!.legendExhausted).toBe(true);
  });

  it("with one card in hand there is no cost question, and still nothing fizzles", () => {
    const run = play(conquered(["h1"]), (moves, state) =>
      state.pending?.prompt.kind === "confirmOptional" ? moves.find((m) => m.label.endsWith("yes")) : undefined,
    );
    expect(run.seen.some((label) => label.startsWith("chooseCost"))).toBe(false);
    expect(run.seen.filter((label) => label.includes("fizzles"))).toEqual([]);
    expect(tokens(run.state)).toHaveLength(1);
    expect(run.state.players.p1!.trash).toEqual(["h1"]);
  });

  // The engine no longer asks a "you may" whose cost cannot be paid
  // (R383.3.b.1): with nothing to discard there is no yes to offer, so the
  // question that used to be listed as "(can't pay, fizzles)" is not there.
  it("with an empty hand the question is not asked at all", () => {
    const run = play(conquered([]), (moves, state) =>
      state.pending?.prompt.kind === "confirmOptional" ? moves.find((m) => m.label.includes("yes")) : undefined,
    );
    expect(run.seen.filter((label) => label.includes("(Deceiver)"))).toEqual([]);
    expect(tokens(run.state)).toHaveLength(0);
    expect(run.state.players.p1!.legendExhausted).not.toBe(true);
  });
});
