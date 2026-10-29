import { describe, expect, it } from "vitest";
import { checkInvariants } from "../engine/tests/invariants.js";
import { makeAgent } from "./agents/index.js";
import { CARD_POOL } from "./cards.js";
import { stockDecks, validateSpec } from "./deck.js";
import { applyAction, startGame } from "./engine.js";
import type { GameState } from "./engine.js";
import { narrate, runGame } from "./game.js";
import { resolveDeck } from "./logs.js";
import { legalMoves, whoActs } from "./moves.js";
import { rng } from "./rng.js";
import { duelSetup } from "./setup.js";
import { loadModel } from "./value.js";

/**
 * The Heart of the Tempest (Kennen) list, end to end through the simulator:
 * it resolves as a stock deck, it is legal, and whole games with it — against
 * itself and against Master Yi, with random and greedy agents — finish without
 * an engine error, a stuck position or a broken invariant.
 */

describe("the Kennen stock deck", () => {
  it("resolves by name and by index, and is legal", () => {
    const byName = resolveDeck("kennen");
    expect(byName.name).toBe("Heart of the Tempest (Kennen)");
    expect(resolveDeck("7")).toEqual(byName);
    expect(stockDecks()[7]).toEqual(byName);
    expect(validateSpec(byName)).toEqual([]);
  });

  it("puts every Kennen card, sideboard included, in the card pool", () => {
    for (const id of [
      "heart-of-the-tempest",
      "kennen-storm-of-shuriken",
      "rhasa-the-sunderer",
      "seal-of-discord",
      "shadow-order-disciple",
      "lightning-rush",
      "tornado-warrior",
      "tail-cloaked-matriarch",
      "the-harrowing",
      "salvage",
      "treasure-hunter",
      "existential-dread",
      "baron-nashor",
      "shadows-of-the-past",
      "ezreal-prodigy",
      "zaun-warrens",
      "minefield",
      "shadow-temple",
      "ravenbloom-prefect",
      "decree-of-unity",
      "lacerate",
    ]) {
      expect(CARD_POOL.has(id), id).toBe(true);
    }
  });
});

describe("Kennen games", () => {
  const model = loadModel();

  it("random and greedy games finish, Kennen against Kennen and against Yi", () => {
    const kennen = resolveDeck("kennen");
    const yi = resolveDeck("yi");
    const pairs = [
      [kennen, kennen],
      [kennen, yi],
      [yi, kennen],
    ] as const;
    const agents = [
      ["random", "random"],
      ["greedy", "random"],
      ["greedy", "greedy:temp=0.1"],
    ] as const;
    let finished = 0;
    for (const [p, [a, b]] of pairs.entries()) {
      for (const [g, [x, y]] of agents.entries()) {
        const rec = runGame({
          seed: 700 + p * 10 + g,
          decks: [a, b],
          agents: [makeAgent(x, model), makeAgent(y, model)],
          model,
          recordMoves: true,
        });
        expect(rec.error, `${a.name} v ${b.name}, ${x} v ${y}`).toBeUndefined();
        if (rec.winner !== null) finished += 1;
        expect(narrate(rec)).not.toContain("diverged");
      }
    }
    // Every one of them reaches a result.
    expect(finished).toBe(pairs.length * agents.length);
  }, 300_000);

  it("every offered move is legal and keeps the engine's invariants", () => {
    const kennen = resolveDeck("kennen");
    const yi = resolveDeck("yi");
    const r = rng(17);
    for (const [g, decks] of [
      [kennen, kennen],
      [kennen, yi],
      [yi, kennen],
      [kennen, kennen],
    ].entries()) {
      const started = startGame(duelSetup(decks[0]!, decks[1]!, 40 + g));
      if (!started.ok) throw new Error("setup");
      let state: GameState = started.state;
      for (let step = 0; step < 1500 && state.winner === null; step += 1) {
        const moves = legalMoves(state, whoActs(state));
        expect(moves.length).toBeGreaterThan(0);
        const move = moves[Math.floor(r() * moves.length)]!;
        let s = state;
        for (const action of move.actions) {
          const before = s;
          const res = applyAction(s, action);
          expect(res.ok, `${move.label}: ${JSON.stringify(action)}`).toBe(true);
          if (!res.ok) return;
          s = res.state;
          checkInvariants(s, action, before);
        }
        state = s;
      }
    }
  }, 300_000);
});
