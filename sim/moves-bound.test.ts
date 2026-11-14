import { describe, expect, it } from "vitest";
import type { Action } from "./engine.js";
import { NO_TARGET } from "./engine.js";
import { boundPlayVariants, PLAY_VARIANT_CAP } from "./moves.js";

/**
 * The bound on a play's variants (`PLAY_VARIANT_CAP`): a spell with "up to three" targets on a board of 85 units,
 * paid with a cost that chooses units, had 202,000 variants, and the fourth rented run stood an hour in that step.
 */

const spell = (targets: string[], costChoices: string[][] = [], payRepeats: number[] = []): Action => ({
  type: "playSpell",
  playerId: "p1",
  cardId: "p1-bellows-breath",
  targets,
  payOptional: false,
  payRepeats,
  playFrom: 0,
  costChoices,
});

const units = Array.from({ length: 30 }, (_, i) => `u${i}`);

/** Every "up to three" choice, a declined slot written NO_TARGET, as the engine lists them. */
function upToThree(): string[][] {
  const out: string[][] = [];
  const slot = [...units, NO_TARGET];
  for (const a of slot) for (const b of slot) for (const c of slot) out.push([a, b, c]);
  return out;
}

describe("the bound on a play's variants", () => {
  it("leaves a play with few variants, and every other action, as they were", () => {
    const actions: Action[] = [{ type: "endTurn", playerId: "p1" }, ...units.slice(0, 10).map((u) => spell([u, NO_TARGET, NO_TARGET]))];
    expect(boundPlayVariants(actions)).toBe(actions);
  });

  it("keeps the fewest targets first, in the engine's order, as far as the cap", () => {
    const all = upToThree().map((t) => spell(t));
    const kept = boundPlayVariants([{ type: "endTurn", playerId: "p1" }, ...all]);
    expect(kept).toHaveLength(PLAY_VARIANT_CAP + 1);
    expect(kept[0]).toEqual({ type: "endTurn", playerId: "p1" });
    const real = (a: Action) => (a.type === "playSpell" ? (a.targets ?? []).filter((t) => t !== NO_TARGET).length : 0);
    const counts = kept.slice(1).map(real);
    // The none-at-all variant, then every single target (three slots each), then pairs.
    expect(counts.filter((n) => n === 0)).toHaveLength(1);
    expect(counts.filter((n) => n === 1)).toHaveLength(units.length * 3);
    expect(Math.max(...counts)).toBe(2);
    // Order kept: the survivors stand as they stood.
    const at = kept.slice(1).map((a) => all.indexOf(a));
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });

  it("bounds what a cost chooses too, and counts Repeat's variants apart", () => {
    const choices = units.map((u) => [[u, "x", "y"]]);
    const all = [
      ...choices.flatMap((c) => units.slice(0, 10).map((u) => spell([u, NO_TARGET, NO_TARGET], c))),
      ...choices.flatMap((c) => units.slice(0, 10).map((u) => spell([u, NO_TARGET, NO_TARGET, u, NO_TARGET, NO_TARGET], c, [1]))),
    ];
    expect(all).toHaveLength(600);
    const kept = boundPlayVariants(all);
    expect(kept).toHaveLength(2 * PLAY_VARIANT_CAP);
  });
});
