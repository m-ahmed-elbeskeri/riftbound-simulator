import { describe, expect, it } from "vitest";
import type { DeckSpec } from "./deck.js";
import { arenaPlan, baselineCovers, baselinePlan, baselineRate, completeBaseline, deckLabel, directedKey, duplicateLabels, verdict } from "./gate.js";
import type { Played } from "./gate.js";

const deck = (name: string): DeckSpec => ({ name, legend: "l", champion: "c", main: {}, battlefields: ["a", "b", "c"], runes: {} });
const yi = deck("Wuju Bladesman (Master Yi)");
const vex = deck("Gloomist (Vex)");
const kennen = deck("Kennen, Heart of the Tempest");

describe("the promotion gate", () => {
  it("names a deck the way people know it", () => {
    expect(deckLabel(yi)).toBe("Master Yi");
    expect(deckLabel(kennen)).toBe("Kennen");
    expect(directedKey(vex, yi)).toBe("Vex vs Master Yi");
    expect(duplicateLabels([yi, vex, deck("Other (Vex)")])).toEqual(["Vex"]);
  });

  it("plays each cross pairing once for the baseline, from both seats, and reads it from both sides", () => {
    const plan = baselinePlan([yi, vex, kennen], 2, 100, "champ");
    // 3 cross pairings, 2 deals, 2 seats; mirrors need no games.
    expect(plan).toHaveLength(12);
    expect(plan[0]).toMatchObject({ key: "Master Yi vs Vex", seat: 0, task: { seed: 100, decks: [yi, vex] } });
    expect(plan[1]).toMatchObject({ key: "Master Yi vs Vex", seat: 1, task: { seed: 100, decks: [vex, yi] } });
    expect(new Set(plan.map((p) => p.task.seed)).size).toBe(6);
    const rates = completeBaseline([yi, vex, kennen], { "Master Yi vs Vex": { w: 3, n: 4 }, "Master Yi vs Kennen": { w: 1, n: 4 }, "Vex vs Kennen": { w: 2, n: 4 } });
    expect(rates["Vex vs Master Yi"]).toEqual({ w: 1, n: 4 });
    expect(baselineCovers([yi, vex, kennen], rates)).toBe(true);
    expect(baselineRate(rates, vex, yi)).toBe(0.25);
    expect(baselineRate(rates, vex, vex)).toBe(0.5);
  });

  it("measures the candidate on every directed matchup, mirrors included", () => {
    const plan = arenaPlan([yi, vex], 3, 7, "cand", "champ");
    expect(plan).toHaveLength(4 * 3 * 2);
    expect(plan[0]).toMatchObject({ key: "Master Yi vs Master Yi", seat: 0, task: { agents: ["cand", "champ"] } });
    expect(plan[1]).toMatchObject({ key: "Master Yi vs Master Yi", seat: 1, task: { agents: ["champ", "cand"] } });
  });

  // The user's rule: every matchup at or above the champion's own rate there,
  // and at least one above it by the margin.
  const planned = new Map([
    ["A vs B", 10],
    ["B vs A", 10],
  ]);
  const target = new Map([
    ["A vs B", 0.3],
    ["B vs A", 0.7],
  ]);
  const played = (a: Played, b: Played) =>
    new Map([
      ["A vs B", a],
      ["B vs A", b],
    ]);

  it("promotes when nothing regresses and one matchup beats its baseline by the margin", () => {
    // 30% to 40% in one matchup, the other held at 70%.
    expect(verdict(planned, played({ w: 4, n: 10, done: 10 }, { w: 7, n: 10, done: 10 }), target, 0.05).promoted).toBe(true);
  });

  it("keeps the champion when any matchup falls below its baseline", () => {
    const v = verdict(planned, played({ w: 6, n: 10, done: 10 }, { w: 6, n: 10, done: 10 }), target, 0.05);
    expect(v.promoted).toBe(false);
    expect(v.regressed).toEqual(["B vs A"]);
  });

  it("keeps the champion when nothing beats its baseline by the margin", () => {
    expect(verdict(planned, played({ w: 3, n: 10, done: 10 }, { w: 7, n: 10, done: 10 }), target, 0.05).promoted).toBe(false);
  });

  it("never promotes on an unfinished arena", () => {
    const v = verdict(planned, played({ w: 9, n: 9, done: 9 }, { w: 7, n: 10, done: 10 }), target, 0.05);
    expect(v.complete).toBe(false);
    expect(v.promoted).toBe(false);
  });

  it("reads games without a winner as not won, by leaving them out of the rate", () => {
    // 4 wins in 8 decided games of 10 played: 50%.
    expect(verdict(planned, played({ w: 4, n: 8, done: 10 }, { w: 7, n: 10, done: 10 }), target, 0.05).improved).toEqual(["A vs B"]);
  });
});
