import { describe, expect, it } from "vitest";
import { tokenCard } from "../../engine/src/tokens.js";
import { makeState, runeCard, unit } from "../../engine/tests/fixtures.js";
import type { CardInstance, GameState } from "../engine.js";
import { legalMoves } from "../moves.js";
import { boardView } from "../viewer/frames.js";
import { handText, unitText } from "./board.mjs";

/**
 * What the client prints for a card in hand and for identical tokens, read
 * from the board view the server sends (sim/viewer/frames.ts).
 */

describe("the hand listing says when each card can be played", () => {
  /** p1 holds `hand`; `board` are p1's permanents in base. */
  const handOf = (hand: CardInstance[], board: CardInstance[] = []): string[] => {
    const state = makeState({
      p1: { hand: hand.map((c) => c.id) },
      cards: [...hand, ...board],
      permanents: board.map((c) => ({ cardId: c.id })),
    });
    return boardView(state, ["a", "b"], "p2").players[0]!.hand.map((c) => handText(c!));
  };

  it("main phase only, [Action], [Reaction] and [Ambush], from the printed keywords", async () => {
    const { onslaught, charm } = await import("../../engine/src/decks/masteryi.js");
    const { punchFirst, rengarTrophyHunter } = await import("../../engine/src/decks/rengar.js");
    const { defy } = await import("../../engine/src/decks/vex.js");
    expect(handOf([onslaught, charm, punchFirst, defy, rengarTrophyHunter])).toEqual([
      // Two Yi players moved a unit first and then could not cast Onslaught in the showdown.
      "Onslaught(4)[main]",
      "Charm(1 1C)[main]",
      "Punch First(1 2b)[action]",
      "Defy(1 1C)[reaction]",
      "Rengar, Trophy Hunter(5 1b m6)[main, ambush]",
    ]);
  });

  it("a granted keyword counts: Jax, Unmatched gives an Equipment in hand [Quick-Draw], so [Reaction]", async () => {
    const { brutalizer, jaxUnmatched, steraksGage } = await import("../../engine/src/decks/calm-sfd.js");
    expect(handOf([brutalizer])).toEqual(["Brutalizer(2)[main]"]);
    expect(handOf([brutalizer], [jaxUnmatched])).toEqual(["Brutalizer(2)[reaction]"]);
    // Printed [Quick-Draw] is [Reaction] too (R819.1.b).
    expect(handOf([steraksGage])[0]).toMatch(/\[reaction\]$/);
  });

  it("the opponent's hand stays hidden, and a view without a speed prints as before", () => {
    const state = makeState({ p2: { hand: ["secret"] }, cards: [unit("secret")] });
    expect(boardView(state, ["a", "b"], "p2").players[1]!.hand).toEqual([null]);
    expect(handText({ name: "Old", cost: "2", might: 3 })).toBe("Old(2 m3)");
  });
});

/**
 * Identical tokens are numbered by when they were made, and keep the number:
 * with two Golds, using "Gold #1" used to rename the other one "Gold", so the
 * label a player had planned ("=use Gold #2#0 (adds 1 Power)") named no move.
 */
describe("identical tokens keep their numbers", () => {
  const golds = (ids: string[]): GameState => {
    const base = makeState({
      p1: { runes: ["r1"], hand: ["pricey"] },
      cards: [...ids.map((id) => tokenCard("gold", id)), runeCard("r1", "calm"), unit("pricey", { cost: { energy: 0, power: { calm: 3 }, anyPower: 0 } })],
      permanents: ids.map((id) => ({ cardId: id })),
    });
    return { ...base, runes: { r1: { cardId: "r1", domain: "calm", exhausted: false } }, tokensCreated: ids.length };
  };
  const goldLabels = (state: GameState): string[] => legalMoves(state, "p1").map((m) => m.label).filter((l) => l.startsWith("use Gold"));
  const goldText = (state: GameState): string[] =>
    boardView(state, ["a", "b"], "p2").players[0]!.base.filter((u) => u.name === "Gold").map(unitText);

  it("using one Gold leaves the other's label and board number as they were", () => {
    for (const used of [0, 1]) {
      const state = golds(["token-gold-0", "token-gold-1"]);
      expect(goldLabels(state)).toEqual(["use Gold #1#0 (adds 1 Power)", "use Gold #2#0 (adds 1 Power)"]);
      expect(goldText(state)).toEqual(["Gold #1[gear]", "Gold #2[gear]"]);
      const after = legalMoves(state, "p1").find((m) => m.label === `use Gold #${used + 1}#0 (adds 1 Power)`)!.next;
      const left = used === 0 ? 2 : 1;
      expect(goldLabels(after), `after using #${used + 1}`).toEqual([`use Gold #${left}#0 (adds 1 Power)`]);
      expect(goldText(after)).toEqual([`Gold #${left}[gear]`]);
    }
  });

  it("numbers follow the order they were made, not the order of their ids as text", () => {
    // token-gold-10 sorts before token-gold-9 as text; it was made later.
    const state = golds(["token-gold-9", "token-gold-10"]);
    expect(goldLabels(state).sort()).toEqual(["use Gold #1#0 (adds 1 Power)", "use Gold #2#0 (adds 1 Power)"]);
    expect(legalMoves(state, "p1").find((m) => m.label.startsWith("use Gold #1"))!.actions[0]).toMatchObject({ sourceId: "token-gold-9" });
  });

  it("the game's only Gold so far has no number", () => {
    expect(goldLabels(golds(["token-gold-0"]))).toEqual(["use Gold#0 (adds 1 Power)"]);
    expect(goldText(golds(["token-gold-0"]))).toEqual(["Gold[gear]"]);
  });
});
