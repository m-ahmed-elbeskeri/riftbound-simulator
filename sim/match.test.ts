import { describe, expect, it } from "vitest";
import { resolveDeck } from "./logs.js";
import { sideboarded, validateSpec } from "./deck.js";
import type { DeckSpec } from "./deck.js";
import { matchAct, matchView, newMatch } from "./viewer/match.js";
import type { GameHost, Side } from "./viewer/match.js";
import type { PlayerId } from "./engine.js";

/** A stand-in for the game layer: games "finish" when the test says so. */
function fakeHost() {
  const started: { first: DeckSpec; second: DeckSpec; firstBattlefield: string; secondBattlefield: string }[] = [];
  const results = new Map<string, PlayerId>();
  const host: GameHost = {
    start: (opts) => {
      started.push(opts);
      return `g${started.length}`;
    },
    result: (id) => ({ winner: results.get(id) ?? null, points: results.get(id) === "p1" ? [8, 3] : [2, 8], turn: 12 }),
  };
  return { host, started, results };
}

const yi = (): DeckSpec => resolveDeck("yi");
/** Yi with a legal sideboard: cards the list already runs, one more copy each where room is left. */
function withSideboard(spec: DeckSpec): DeckSpec {
  const side: Record<string, number> = {};
  let left = 8;
  for (const [id, n] of Object.entries(spec.main)) {
    const room = Math.min(3 - n, left);
    if (room > 0 && validateSpec({ ...spec, sideboard: { ...side, [id]: room } }).length === 0) {
      side[id] = room;
      left -= room;
    }
    if (left === 0) break;
  }
  return { ...spec, sideboard: side };
}

describe("sideboards (Tournament Rules 601.1.c, 403.4)", () => {
  it("a sideboard is 10 or fewer cards", () => {
    const spec = withSideboard(yi());
    expect(validateSpec(spec)).toEqual([]);
    expect(validateSpec({ ...spec, sideboard: { [Object.keys(spec.sideboard!)[0]!]: 1 } })).toEqual([]);
    const twelve = Object.fromEntries(Object.keys(spec.main).slice(0, 4).map((id) => [id, 3]));
    expect(validateSpec({ ...spec, sideboard: twelve })).toContain("sideboardSize:12");
  });

  it("copy limits count the main deck and sideboard together", () => {
    const spec = yi();
    const full = Object.entries(spec.main).find(([, n]) => n === 3)![0];
    expect(validateSpec({ ...spec, sideboard: { [full]: 1 } })).toContain(`tooManyCopiesWithSideboard:${full}`);
  });

  it("a battlefield or legend can't sit in a sideboard", () => {
    const spec = yi();
    expect(validateSpec({ ...spec, sideboard: { [spec.battlefields[0]]: 1 } })).toContain(`sideboardNotMainDeckCard:${spec.battlefields[0]}`);
  });

  it("swaps are one for one and keep the main deck at 40", () => {
    const spec = withSideboard(yi());
    const into = Object.keys(spec.sideboard!)[0]!;
    const out = Object.keys(spec.main).find((id) => id !== into && id !== spec.champion)!;
    const { spec: next, errors } = sideboarded(spec, [[into, out]]);
    expect(errors).toEqual([]);
    expect(Object.values(next.main).reduce((a, b) => a + b, 0)).toBe(40);
    expect(next.main[into]).toBe((spec.main[into] ?? 0) + 1);
    expect(next.sideboard![out]).toBe(1);
    expect(sideboarded(spec, [["not-a-card", out]]).errors).toEqual(["notInSideboard:not-a-card"]);
  });
});

describe("a best-of-three Match (R486, Tournament Rules 407)", () => {
  const pickAndStart = (host: GameHost, id: string, first: boolean) => {
    for (const side of ["a", "b"] as Side[]) {
      const v = matchView(host, id, side);
      matchAct(host, id, side, { type: "battlefield", id: v.legalBattlefields[0]!.id });
    }
    const chooser: Side = matchView(host, id, "a").chooser === "me" ? "a" : "b";
    matchAct(host, id, chooser, { type: "order", first });
    return chooser;
  };

  it("game 1 has no sideboarding, and battlefields are revealed together", () => {
    const { host } = fakeHost();
    const id = newMatch(host, withSideboard(yi()), yi(), 5);
    expect(matchView(host, id, "a").phase).toBe("battlefield");
    expect(() => matchAct(host, id, "a", { type: "ready" })).toThrow();
    const a = matchView(host, id, "a");
    matchAct(host, id, "a", { type: "battlefield", id: a.legalBattlefields[1]!.id });
    // The opponent has not picked yet, and can't see mine.
    expect(matchView(host, id, "b").picks.opponent).toBeNull();
    matchAct(host, id, "b", { type: "battlefield", id: matchView(host, id, "b").legalBattlefields[0]!.id });
    expect(matchView(host, id, "b").picks.opponent).toBe(a.legalBattlefields[1]!.id);
    expect(matchView(host, id, "a").phase).toBe("order");
  });

  it("only the designated player chooses the turn order, and the first player is p1", () => {
    const { host, started } = fakeHost();
    const id = newMatch(host, yi(), yi(), 5);
    for (const side of ["a", "b"] as Side[]) matchAct(host, id, side, { type: "battlefield", id: matchView(host, id, side).legalBattlefields[0]!.id });
    const chooser: Side = matchView(host, id, "a").chooser === "me" ? "a" : "b";
    const waiting: Side = chooser === "a" ? "b" : "a";
    expect(() => matchAct(host, id, waiting, { type: "order", first: true })).toThrow();
    matchAct(host, id, chooser, { type: "order", first: false });
    expect(started).toHaveLength(1);
    // Choosing to play last makes the other side p1.
    expect(matchView(host, id, chooser).live!.seat).toBe("p2");
    expect(matchView(host, id, waiting).live!.seat).toBe("p1");
  });

  it("the loser chooses next, used battlefields are gone, and two wins end it", () => {
    const { host, results } = fakeHost();
    const id = newMatch(host, withSideboard(yi()), withSideboard(yi()), 9);
    const used = matchView(host, id, "a").legalBattlefields[0]!.id;
    pickAndStart(host, id, true);
    const g1 = matchView(host, id, "a");
    // Side a wins game 1, whichever seat it holds.
    results.set(g1.live!.gameId, g1.live!.seat);
    const after = matchView(host, id, "a");
    expect(after.wins).toEqual({ me: 1, opponent: 0 });
    expect(after.phase).toBe("sideboard");
    // 407.4: the loser (b) chooses.
    expect(matchView(host, id, "b").chooser).toBe("me");
    // R486.5: the battlefield a used is no longer offered.
    expect(after.legalBattlefields.map((b) => b.id)).not.toContain(used);

    // Sideboard: one swap, then both confirm.
    const into = after.sideboard[0]!.match(/\((.+)\)$/)![1]!;
    const out = after.main.map((line) => line.match(/\((.+)\)$/)![1]!).find((x) => x !== into && x !== after.champion)!;
    matchAct(host, id, "a", { type: "swap", in: into, out });
    expect(matchView(host, id, "a").swaps).toEqual([[into, out]]);
    expect(() => matchAct(host, id, "a", { type: "battlefield", id: after.legalBattlefields[0]!.id })).toThrow();
    matchAct(host, id, "a", { type: "ready" });
    matchAct(host, id, "b", { type: "ready" });
    pickAndStart(host, id, true);
    const g2 = matchView(host, id, "a");
    results.set(g2.live!.gameId, g2.live!.seat);
    const done = matchView(host, id, "a");
    expect(done.phase).toBe("over");
    expect(done.winner).toBe("me");
    expect(done.history).toHaveLength(2);
    expect(done.history[1]!.swaps.me).toEqual([[into, out]]);
  });
});
