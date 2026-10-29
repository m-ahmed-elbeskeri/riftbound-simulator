import { describe, expect, it } from "vitest";
import { autoPassNote, onlyPassing } from "./autopass.js";
import { applyAction } from "../engine.js";
import type { Action, CardInstance, GameState } from "../engine.js";
import { legalMoves, whoActs } from "../moves.js";
import { makeState, runeCard, unit } from "../../engine/tests/fixtures.js";
import { defy } from "../../engine/src/decks/vex.js";

/**
 * The text client's `wait` (and the browser) pass for a person only when
 * passing is the single legal move, and the log then says what was on the
 * chain, so a spell that went by unanswered is still seen.
 */
describe("automatic passes", () => {
  const zap = { ...unit("zap"), name: "Zap", type: "spell", abilities: [{ kind: "activated", timing: "default", costs: [], effect: { op: "dealDamage", amount: 1, targetIndex: 0 }, targeting: { filters: [{ type: "unit" }] } }] } as unknown as CardInstance;
  /** p2 casts Zap on p1's unit and passes: p1 has priority with Defy in hand and `runes` on the board. */
  const facingZap = (runes: ("calm" | "body")[], hand: string[] = ["defy"]): GameState => {
    const ids = runes.map((_, i) => `r${i}`);
    const base = makeState({
      p1: { hand, runes: ids },
      p2: { hand: ["zap"] },
      cards: [{ ...defy, id: "defy" }, zap, unit("ally", { name: "Ally", might: 3 }), ...runes.map((d, i) => runeCard(`r${i}`, d))],
      permanents: [{ cardId: "ally" }],
    });
    let state: GameState = {
      ...base,
      turn: { ...base.turn, player: "p2" },
      runes: Object.fromEntries(runes.map((d, i) => [`r${i}`, { cardId: `r${i}`, domain: d, exhausted: false }])),
    };
    const actions: Action[] = [
      { type: "playSpell", playerId: "p2", cardId: "zap", targets: ["ally"] },
      { type: "passPriority", playerId: "p2" },
    ];
    for (const action of actions) {
      const res = applyAction(state, action);
      if (!res.ok) throw new Error(`${action.type}: ${res.reason}`);
      state = res.state;
    }
    expect(whoActs(state)).toBe("p1");
    expect(state.chain).toHaveLength(1);
    return state;
  };

  it("passing is forced only when it is the single legal move", () => {
    // No runes: Defy can't be paid, and passing is all there is.
    const stuck = facingZap([]);
    const forced = legalMoves(stuck, "p1");
    expect(forced.map((m) => m.label)).toEqual(["pass priority"]);
    expect(onlyPassing(forced)).toBe(true);
    // One Calm rune pays Defy's [1][Calm]: a real choice, so no automatic pass.
    const able = legalMoves(facingZap(["calm"]), "p1");
    expect(able.some((m) => m.label.startsWith("cast Defy"))).toBe(true);
    expect(onlyPassing(able)).toBe(false);
    expect(onlyPassing([])).toBe(false);
  });

  it("the note names what was on the chain, its target, and the Reactions that could not be used", () => {
    const note = autoPassNote(facingZap([]), "p1", "Opponent");
    expect(note).toBe("On the chain: Opponent's Zap (spell) on Ally. You couldn't use Defy right now (no legal target, or not enough runes). Passing was your only legal move, so you passed.");
  });

  it("the chain is shown with no Reaction in hand too", () => {
    expect(autoPassNote(facingZap([], []), "p1", "Bot")).toBe("On the chain: Bot's Zap (spell) on Ally. Passing was your only legal move, so you passed.");
  });

  it("says nothing when the chain is empty or the player's own item is on top", () => {
    const state = facingZap([]);
    expect(autoPassNote({ ...state, chain: [] }, "p1", "Opponent")).toBeNull();
    expect(autoPassNote(state, "p2", "Opponent")).toBeNull();
  });

  it("uses no em dash or arrow", () => {
    expect(autoPassNote(facingZap([]), "p1", "Opponent")).not.toMatch(/[—→]|->/);
  });
});
