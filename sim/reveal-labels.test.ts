import { describe, expect, it } from "vitest";
import { lightningRush } from "../engine/src/decks/kennen.js";
import { abandonedHall } from "../engine/src/decks/vex.js";
import { makeState, unit } from "../engine/tests/fixtures.js";
import type { GameState } from "./engine.js";
import { legalMoves, whoActs } from "./moves.js";

/**
 * A card chosen while an effect resolves (`chooseFromRevealed`: Lightning Rush's "choose a card and draw it",
 * Sabotage's) leads to no payment unless the question says so (`mayFund`). An optional trigger of the same player
 * declined in that move is another ability's (Abandoned Hall's "+1 [M]" with no unit of theirs there): the choice
 * itself did not fizzle. Playtest 2026-11-16: every Lightning Rush and Sabotage card read "(can't pay, fizzles)"
 * with Abandoned Hall in play, though the card was drawn.
 */
function cast(): GameState {
  return makeState({
    p1: {
      hand: ["lightning-rush"],
      mainDeck: ["d1", "d2", "d3"],
      runePool: { buckets: [{ restriction: null, energy: 1, power: {}, universalPower: 0 }] },
    },
    cards: [lightningRush, abandonedHall, unit("d1", { name: "First Find" }), unit("d2", { name: "Second Find" }), unit("d3", { name: "Third Find" }), unit("u1", { name: "Holder" })],
    // The opponent holds the Hall; the caster has no unit there, so its "+1 [M]" has nothing to give and is declined.
    permanents: [{ cardId: "u1", controller: "p2", location: { kind: "battlefield", id: "abandoned-hall" } }],
    battlefields: [["abandoned-hall", "p2"]],
  });
}

describe("card choices while an effect resolves", () => {
  it("are not marked as fizzling when another trigger of the same player is declined in the move", () => {
    let state = cast();
    const labels: string[] = [];
    for (let guard = 0; guard < 30; guard += 1) {
      const moves = legalMoves(state, whoActs(state));
      if (state.pending?.prompt.kind === "chooseFromRevealed") {
        labels.push(...moves.map((m) => `[reveal] ${m.label}`));
        state = moves.find((m) => m.label.includes("First Find"))?.next ?? moves[0]!.next;
        break;
      }
      labels.push(...moves.map((m) => `[${state.pending?.prompt.kind ?? "none"}] ${m.label}`));
      const play =
        moves.find((m) => m.label.startsWith("cast Lightning Rush")) ??
        moves.find((m) => / no$/.test(m.label)) ??
        moves.find((m) => m.label.startsWith("pass")) ??
        moves[0];
      if (play === undefined) break;
      state = play.next;
    }
    expect(labels.some((l) => l.includes("First Find")), labels.join("\n")).toBe(true);
    expect(labels.filter((l) => l.includes("fizzles")), labels.join("\n")).toEqual([]);
    expect(state.players.p1?.hand).toContain("d1");
  });
});
