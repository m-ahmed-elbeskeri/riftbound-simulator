import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { legalActions } from "../src/legal.js";
import { packOfWonders, treasureTrove } from "../src/decks/chaos-ogn.js";
import { abandon } from "../src/decks/diana.js";
import { thrillOfTheHunt } from "../src/decks/rengar.js";
import type { GameState } from "../src/state.js";
import { makeState, runeCard, unit } from "./fixtures.js";

/**
 * Four cards read against their printed text after Runes & Rift Open 26 (2026-11-14), whose top lists the bot rated
 * low: each made a real deck weaker than it is.
 */
const pool = (energy: number, power: Record<string, number> = {}) => ({ buckets: [{ restriction: null, energy, power, universalPower: 0 }] });

describe("the 2026-11-17 card audit", () => {
  it("Thrill of the Hunt's Power is paid by Fury or by Body (R135.2.e.6: the card is both)", () => {
    for (const domain of ["fury", "body"]) {
      const state = makeState({
        p1: { hand: ["thrill"], runePool: pool(2, { [domain]: 1 }) },
        cards: [{ ...thrillOfTheHunt, id: "thrill" }, unit("ally", { name: "Ally" })],
        permanents: [{ cardId: "ally" }],
        battlefields: ["bf-north"],
      });
      const plays = legalActions(state, "p1").filter((a) => a.type === "playSpell" && a.cardId === "thrill");
      expect(plays.length, domain).toBeGreaterThan(0);
    }
  });

  it("Abandon counters a spell of either player", () => {
    expect(JSON.stringify(abandon.abilities)).not.toContain('"controller":"enemy"');
  });

  it("Treasure Trove draws and channels when it leaves the board for a hand, not only when it dies", () => {
    expect(treasureTrove.abilities.some((a) => a.kind === "triggered" && a.trigger.on === "leftBoard")).toBe(true);
    const state: GameState = makeState({
      p1: { mainDeck: ["d1", "d2"], runeDeck: ["r1"] },
      cards: [{ ...packOfWonders, id: "pack" }, { ...treasureTrove, id: "trove" }, unit("d1"), unit("d2"), runeCard("r1", "chaos")],
      permanents: [{ cardId: "pack" }, { cardId: "trove" }],
      battlefields: ["bf-north"],
    });
    const use: Action = { type: "activateAbility", playerId: "p1", sourceId: "pack", abilityIndex: 0, targets: ["trove"] };
    let res = applyAction(state, use);
    expect(res.ok, res.ok ? "" : res.reason).toBe(true);
    let current = res.ok ? res.state : state;
    // Both players pass until the chain is empty: the return, then Trove's trigger.
    for (let guard = 0; guard < 12 && (current.chain.length > 0 || current.pending !== null); guard += 1) {
      const who = current.pending?.playerId ?? current.priority ?? "p1";
      const next = legalActions(current, who).find((a) => a.type === "passPriority") ?? legalActions(current, who)[0];
      if (next === undefined) break;
      res = applyAction(current, next);
      if (!res.ok) break;
      current = res.state;
    }
    expect(current.players.p1!.hand).toContain("trove");
    expect(current.players.p1!.hand).toContain("d1");
    expect(current.players.p1!.runes).toContain("r1");
  });
});
