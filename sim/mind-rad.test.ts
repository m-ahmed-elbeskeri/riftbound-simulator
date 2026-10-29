import { describe, expect, it } from "vitest";
import { applyAction } from "../engine/src/actions.js";
import { activated } from "../engine/src/builders.js";
import { gravityField, oriannaMechanicalMarvel } from "../engine/src/decks/mind-rad.js";
import { cost, makeState, pool, unit } from "../engine/tests/fixtures.js";
import type { GameState } from "./engine.js";
import { legalMoves, whoActs } from "./moves.js";

/**
 * Two mind-rad choices as the move list shows them to a player or the bot:
 * Orianna, Mechanical Marvel's "you may pay [1][A] less" (a play passing the
 * discount up is its own move), and Gravity Field's question to a player made
 * to move a unit there (R204.4.c: they may choose not to pay).
 */

const labels = (state: GameState): string[] => legalMoves(state, whoActs(state)).map((m) => m.label);

describe("Orianna, Mechanical Marvel in the move list", () => {
  it("a gear play is offered with the discount and without it, and says which", () => {
    const state = makeState({
      p1: { hand: ["g1"], runePool: pool({ energy: 5, power: { mind: 2 } }) },
      cards: [
        { ...oriannaMechanicalMarvel, id: "ori" },
        unit("g1", { name: "Anvil", type: "gear", cost: cost({ energy: 3, power: { mind: 1 } }) }),
      ],
      permanents: [{ cardId: "ori", location: { kind: "battlefield", id: "bf-north" } }],
      battlefields: [["bf-north", "p1"]],
    });
    const plays = labels(state).filter((label) => label.startsWith("play Anvil"));
    expect(plays).toEqual(["play Anvil at base", "play Anvil at base without the discount"]);
  });
});

describe("Gravity Field in the move list", () => {
  it("the player made to move a unit there is asked to pay or let it stay, naming the unit", () => {
    const summon = {
      ...unit("summon", { name: "Summons", type: "spell" as const }),
      abilities: [
        {
          ...activated([], { op: "playerMovesOwnUnit", playerIndex: 0, battlefieldIndex: 1 }),
          targeting: { filters: [{ type: "player" as const, controller: "enemy" as const }, { type: "battlefield" as const }] },
        },
      ],
    };
    const start = makeState({
      p1: { hand: ["summon"] },
      p2: { runePool: pool({ energy: 2, universalPower: 2 }) },
      cards: [{ ...gravityField, id: "gf" }, summon, unit("r1", { name: "Raider" })],
      permanents: [
        { cardId: "gf", location: { kind: "battlefield", id: "bf-north" } },
        { cardId: "r1", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const cast = applyAction(start, { type: "playSpell", playerId: "p1", cardId: "summon", targets: ["p2", "bf-north"] });
    expect(cast.ok).toBe(true);
    let state = cast.ok ? cast.state : start;
    for (let guard = 0; guard < 10 && state.pending?.prompt.kind !== "chooseOne"; guard += 1) {
      const move = legalMoves(state, whoActs(state))[0];
      if (move === undefined) break;
      state = move.next;
    }
    expect(state.pending?.player).toBe("p2");
    const names = state.cards["bf-north"]?.name ?? "bf-north";
    expect(labels(state)).toEqual(
      expect.arrayContaining([`chooseOne pay to move Raider to ${names}`, "chooseOne don't pay (Raider stays)"]),
    );
  });
});
