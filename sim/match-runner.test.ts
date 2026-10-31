import { describe, expect, it } from "vitest";
import { randomAgent } from "./agents/index.js";
import { CARD_POOL, eligibleChampions, eligibleMain, isSignature } from "./cards.js";
import { sideboarded, validateSpec } from "./deck.js";
import type { DeckSpec } from "./deck.js";
import type { PlayerId } from "./engine.js";
import { resolveDeck } from "./logs.js";
import { agentGames, CHOOSER_SALT, optionKey, randomMatchAgent, RevealTracker, runMatch, sideboardOptions, takeOption } from "./match-runner.js";
import type { BattlefieldCall, GamePlayer, GameStart, MatchAgent, MatchView, OrderCall, SideboardPlan, Side } from "./match-runner.js";
import { mix } from "./rng.js";
import { loadModel } from "./value.js";
import { matchAct, matchView, newMatch } from "./viewer/match.js";
import type { GameHost } from "./viewer/match.js";

const yi = (): DeckSpec => resolveDeck("decks/proper/yi-bo3.json");
const irelia = (): DeckSpec => resolveDeck("irelia");
const vex = (): DeckSpec => resolveDeck("vex");

/** Ten legal sideboard cards for any list. */
function fullSideboard(spec: DeckSpec): DeckSpec {
  const side: Record<string, number> = {};
  let held = 0;
  for (const c of eligibleMain(CARD_POOL.get(spec.legend)!)) {
    if (held === 10) break;
    if (isSignature(c)) continue;
    const next = { ...side, [c.id]: 1 };
    if (validateSpec({ ...spec, sideboard: next }).length > 0) continue;
    side[c.id] = 1;
    held += 1;
  }
  return { ...spec, sideboard: side };
}

/** Takes the first legal choice at every call, or what the test says. */
function scripted(over: Partial<MatchAgent> = {}): MatchAgent {
  return {
    name: "scripted",
    sideboard: () => ({ swaps: [] }),
    battlefield: (view) => view.options[0]!,
    order: () => true,
    ...over,
  };
}

/** Games decided by a list of winning sides, recording what each game started with. */
function fakeGames(winners: (Side | null)[]) {
  const starts: (GameStart & { game: number; firstSide: Side })[] = [];
  const play: GamePlayer = (start, { game, first }) => {
    starts.push({ ...start, game, firstSide: first });
    const side = winners[game - 1] ?? null;
    if (side === null) return { winner: null, points: [3, 4], turn: 30, steps: 4000, reason: "maxSteps", revealed: { p1: {}, p2: {} } as Record<PlayerId, Record<string, number>> };
    const winner: PlayerId = side === first ? "p1" : "p2";
    return { winner, points: winner === "p1" ? [8, 2] : [2, 8], turn: 12, steps: 100, reason: "winner", revealed: { p1: { [`p1-card-g${game}`]: 1 }, p2: { [`p2-card-g${game}`]: 2 } } as Record<PlayerId, Record<string, number>> };
  };
  return { play, starts };
}

describe("the runner (R486, Tournament Rules 403.4, 407)", () => {
  it("does not sideboard before game 1, and calls sideboard before games 2 and 3 only for a list that has one", () => {
    const calls: [Side, number][] = [];
    const sideboard = (view: MatchView): SideboardPlan => {
      calls.push([view.side, view.game]);
      return { swaps: [] };
    };
    const { play } = fakeGames(["a", "b", "a"]);
    const result = runMatch({ a: yi(), b: vex(), seed: 1, agents: { a: scripted({ sideboard }), b: scripted({ sideboard }) }, play });
    expect(calls).toEqual([["a", 2], ["a", 3]]);
    expect(result.games).toHaveLength(3);
    expect(result.winner).toBe("a");
    expect(result.wins).toEqual({ a: 2, b: 1 });
    expect(result.reason).toBe("decided");
  });

  it("ends at two wins: matches of 2 and 3 games", () => {
    for (const [winners, n, winner] of [[["b", "b"], 2, "b"], [["a", "b", "b"], 3, "b"], [["a", "b", "a"], 3, "a"]] as const) {
      const { play } = fakeGames([...winners]);
      const result = runMatch({ a: yi(), b: irelia(), seed: 3, agents: { a: scripted(), b: scripted() }, play });
      expect(result.games).toHaveLength(n);
      expect(result.winner).toBe(winner);
    }
  });

  it("starts each game from the registered list, whatever the last game's plan was (403.4)", () => {
    const registered = yi();
    const into = Object.keys(registered.sideboard!)[0]!;
    const out = Object.keys(registered.main).find((id) => id !== into && id !== registered.champion)!;
    const sideboard = (view: MatchView): SideboardPlan => {
      // Each call sees the registered list, however the game before was played.
      expect(view.registered).toEqual(registered);
      return view.game === 2 ? { swaps: [[into, out]] } : { swaps: [] };
    };
    const { play, starts } = fakeGames(["a", "b", "a"]);
    const result = runMatch({ a: registered, b: irelia(), seed: 4, agents: { a: scripted({ sideboard }), b: scripted() }, play });
    const list = (game: number): DeckSpec => {
      const s = starts[game - 1]!;
      return s.firstSide === "a" ? s.first : s.second;
    };
    expect(list(1).main).toEqual(registered.main);
    expect(list(2).main[into]).toBe((registered.main[into] ?? 0) + 1);
    expect(list(2).main[out] ?? 0).toBe(registered.main[out]! - 1);
    expect(list(3).main).toEqual(registered.main);
    expect(result.games[1]!.swaps.a).toEqual([[into, out]]);
    expect(result.games[2]!.swaps.a).toEqual([]);
  });

  it("takes both battlefields of a game somebody won out of the match (R486.5)", () => {
    const offered: Record<Side, string[][]> = { a: [], b: [] };
    const battlefield = (view: BattlefieldCall): string => {
      offered[view.side].push(view.options);
      return view.options[view.options.length - 1]!;
    };
    const a = yi();
    const b = irelia();
    const { play } = fakeGames(["a", "b", "a"]);
    const result = runMatch({ a, b, seed: 5, agents: { a: scripted({ battlefield }), b: scripted({ battlefield }) }, play });
    expect(offered.a).toEqual([a.battlefields, a.battlefields.slice(0, 2), a.battlefields.slice(0, 1)]);
    expect(offered.b).toEqual([b.battlefields, b.battlefields.slice(0, 2), b.battlefields.slice(0, 1)]);
    expect(result.games[0]!.legalAfter.a).toEqual(a.battlefields.slice(0, 2));
    expect(result.games[0]!.presented).toEqual({ a: a.battlefields[2], b: b.battlefields[2] });
    // The Match is over: nothing is legal any more.
    expect(result.games[2]!.legalAfter).toEqual({ a: [], b: [] });
  });

  it("chooses battlefields before either is revealed (R486.5)", () => {
    const seen: BattlefieldCall[] = [];
    const orders: OrderCall[] = [];
    const battlefield = (view: BattlefieldCall): string => {
      seen.push(structuredClone(view));
      return view.options[1] ?? view.options[0]!;
    };
    const order = (view: OrderCall): boolean => {
      orders.push(view);
      return true;
    };
    const { play } = fakeGames(["a", "a"]);
    const a = yi();
    const b = irelia();
    runMatch({ a, b, seed: 6, agents: { a: scripted({ battlefield, order }), b: scripted({ battlefield, order }) }, play });
    // Nothing in a call names the other side's pick for this game.
    const second = seen[1]!;
    expect(second.side).toBe("b");
    expect(JSON.stringify(second)).not.toContain(a.battlefields[1]);
    // The order call comes after, and shows both.
    expect(orders[0]!.presented.opponent).toBe(orders[0]!.side === "a" ? b.battlefields[1] : a.battlefields[1]);
  });

  it("gives game 1's turn order to a random player and later games' to the last game's loser (407.1, 407.2, 407.4)", () => {
    const decided: [number, Side][] = [];
    const order = (view: OrderCall): boolean => {
      decided.push([view.game, view.side]);
      return true;
    };
    for (const seed of [10, 11, 12, 13]) {
      decided.length = 0;
      const { play, starts } = fakeGames(["a", "b", "b"]);
      runMatch({ a: yi(), b: irelia(), seed, agents: { a: scripted({ order }), b: scripted({ order }) }, play });
      const random: Side = mix(seed, CHOOSER_SALT) % 2 === 0 ? "a" : "b";
      expect(decided).toEqual([[1, random], [2, "b"], [3, "a"]]);
      // "First" makes the decider p1, in the seat the game's first deck takes.
      expect(starts.map((s) => s.firstSide)).toEqual([random, "b", "a"]);
      expect(starts.map((s) => s.seed)).toEqual([1, 2, 3].map((g) => mix(seed, g)));
    }
  });

  it("seats the side that goes second in p2 when the decider plays last", () => {
    const { play, starts } = fakeGames(["a", "a"]);
    const a = yi();
    const b = irelia();
    const result = runMatch({ a, b, seed: 14, agents: { a: scripted({ order: () => false }), b: scripted({ order: () => false }) }, play });
    const chooser = result.games[0]!.chooser;
    expect(result.games[0]!.first).toBe(chooser === "a" ? "b" : "a");
    expect(starts[0]!.first.legend).toBe(chooser === "a" ? b.legend : a.legend);
  });

  it("takes any number of exchanges up to all 10, and a new champion", () => {
    const a = fullSideboard(yi());
    const b = irelia();
    expect(validateSpec(a)).toEqual([]);
    for (const size of [0, 1, 5, 10]) {
      const sideboard = (view: MatchView): SideboardPlan => {
        let plan: SideboardPlan = { swaps: [] };
        for (let i = 0; i < size; i += 1) {
          const next = sideboardOptions(view.registered, plan).find((o) => o.kind === "exchange" && o.champion === undefined)!;
          plan = takeOption(plan, next);
        }
        return plan;
      };
      const { play, starts } = fakeGames(["a", "b", "a"]);
      const result = runMatch({ a, b, seed: 20 + size, agents: { a: scripted({ sideboard }), b: scripted() }, play });
      expect(result.games[1]!.swaps.a).toHaveLength(size);
      const s = starts[1]!;
      const list = s.firstSide === "a" ? s.first : s.second;
      expect(Object.values(list.main).reduce((x, y) => x + y, 0)).toBe(40);
      expect(validateSpec(list)).toEqual([]);
    }
  });

  it("throws on an illegal answer", () => {
    const { play } = fakeGames(["a", "b"]);
    expect(() => runMatch({ a: yi(), b: irelia(), seed: 2, agents: { a: scripted({ sideboard: () => ({ swaps: [["no-such-card", "no-such-card"]] }) }), b: scripted() }, play })).toThrow(/not a legal change/);
    const { play: play2 } = fakeGames(["a", "b"]);
    expect(() => runMatch({ a: yi(), b: irelia(), seed: 2, agents: { a: scripted({ battlefield: () => "no-such-battlefield" }), b: scripted() }, play: play2 })).toThrow(/can't present/);
  });

  it("stops the match on a game with no winner: no win, no battlefield removed", () => {
    const { play } = fakeGames([null]);
    const first = runMatch({ a: yi(), b: irelia(), seed: 30, agents: { a: scripted(), b: scripted() }, play });
    expect(first.winner).toBeNull();
    expect(first.reason).toBe("noResult");
    expect(first.noResult).toEqual({ game: 1, reason: "maxSteps", steps: 4000 });
    expect(first.games).toHaveLength(0);
    expect(first.wins).toEqual({ a: 0, b: 0 });

    const { play: second } = fakeGames(["a", null]);
    const later = runMatch({ a: yi(), b: irelia(), seed: 31, agents: { a: scripted(), b: scripted() }, play: second });
    expect(later.winner).toBeNull();
    expect(later.noResult?.game).toBe(2);
    expect(later.games).toHaveLength(1);
    expect(later.wins).toEqual({ a: 1, b: 0 });
  });

  it("keeps revealed cards per owner, across seat changes, for the next game", () => {
    const seen: Record<Side, Record<string, number>[]> = { a: [], b: [] };
    const battlefield = (view: BattlefieldCall): string => {
      seen[view.side].push(view.seen);
      return view.options[0]!;
    };
    const { play } = fakeGames(["a", "b", "a"]);
    const result = runMatch({ a: yi(), b: irelia(), seed: 40, agents: { a: scripted({ battlefield }), b: scripted({ battlefield }) }, play });
    expect(seen.a[0]).toEqual({});
    // Each side's own cards are filed under it, whichever seat it held.
    const firstSide = result.games[0]!.first;
    expect(result.games[0]!.revealed[firstSide]).toEqual({ "p1-card-g1": 1 });
    // What a side has seen is the other side's cards so far, most copies in one game.
    expect(Object.keys(seen.a[2]!).length).toBe(2);
    expect(result.seen.a).toEqual(Object.assign({}, ...result.games.map((g) => g.revealed.b)));
  });
});

describe("sideboard options", () => {
  const legalPlans = (spec: DeckSpec): void => {
    let plan: SideboardPlan = { swaps: [] };
    for (let step = 0; step < 30; step += 1) {
      const options = sideboardOptions(spec, plan);
      expect(options[0]).toEqual({ kind: "done" });
      for (const o of options) expect(sideboarded(spec, takeOption(plan, o).swaps, takeOption(plan, o).champion).errors).toEqual([]);
      const exchanges = options.filter((o) => o.kind === "exchange");
      if (exchanges.length === 0) break;
      plan = takeOption(plan, exchanges[step % exchanges.length]!);
    }
    expect(plan.swaps.length).toBeLessThanOrEqual(Object.values(spec.sideboard ?? {}).reduce((x, y) => x + y, 0));
  };

  it("offers only legal steps, ends, and never brings in more than the sideboard holds", () => {
    legalPlans(yi());
    legalPlans(irelia());
    legalPlans(fullSideboard(yi()));
    expect(sideboardOptions(vex(), { swaps: [] }).map(optionKey)).toEqual(["done"]);
  });

  it("names a new champion with an exchange taking out the last copy (403.4.a)", () => {
    // A list with one copy of its champion and another eligible one in the sideboard.
    const legend = [...CARD_POOL.values()].find((c) => c.type === "legend" && eligibleChampions(c).length >= 2)!;
    const [c1, c2] = eligibleChampions(legend);
    const base = yi();
    const filler = eligibleMain(legend).filter((c) => c.id !== c1!.id && c.id !== c2!.id && !isSignature(c)).slice(0, 13);
    const main: Record<string, number> = { [c1!.id]: 1 };
    let total = 1;
    for (const c of filler) {
      const n = Math.min(3, 40 - total);
      if (n <= 0) break;
      main[c.id] = n;
      total += n;
    }
    const domains = legend.domains ?? [];
    const spec: DeckSpec = { ...base, name: "test", legend: legend.id, champion: c1!.id, main, runes: { [domains[0]!]: 6, [domains[1] ?? domains[0]!]: 6 }, sideboard: { [c2!.id]: 1 } };
    expect(validateSpec(spec)).toEqual([]);
    const options = sideboardOptions(spec, { swaps: [] });
    const out = options.filter((o) => o.kind === "exchange" && o.out === c1!.id);
    expect(out).toEqual([{ kind: "exchange", in: c2!.id, out: c1!.id, champion: c2!.id }]);
    const plan = takeOption({ swaps: [] }, out[0]!);
    const { spec: after, errors } = sideboarded(spec, plan.swaps, plan.champion);
    expect(errors).toEqual([]);
    expect(after.champion).toBe(c2!.id);
    expect(after.main[c1!.id]).toBeUndefined();
  });

  it("lets the champion change alone once, to one already in the deck", () => {
    const legend = [...CARD_POOL.values()].find((c) => c.type === "legend" && eligibleChampions(c).length >= 2)!;
    const [c1, c2] = eligibleChampions(legend);
    const filler = eligibleMain(legend).filter((c) => c.id !== c1!.id && c.id !== c2!.id && !isSignature(c)).slice(0, 13);
    const main: Record<string, number> = { [c1!.id]: 1, [c2!.id]: 1 };
    let total = 2;
    for (const c of filler) {
      const n = Math.min(3, 40 - total);
      if (n <= 0) break;
      main[c.id] = n;
      total += n;
    }
    const domains = legend.domains ?? [];
    const spec: DeckSpec = { ...yi(), name: "test", legend: legend.id, champion: c1!.id, main, runes: { [domains[0]!]: 6, [domains[1] ?? domains[0]!]: 6 }, sideboard: {} };
    expect(validateSpec(spec)).toEqual([]);
    const options = sideboardOptions(spec, { swaps: [] });
    expect(options).toContainEqual({ kind: "champion", id: c2!.id });
    const changed = takeOption({ swaps: [] }, { kind: "champion", id: c2!.id });
    expect(sideboardOptions(spec, changed).filter((o) => o.kind === "champion")).toEqual([]);
  });
});

describe("whole matches with real games", () => {
  it("plays a best-of-three of random agents and files what was revealed", () => {
    const a = yi();
    const b = irelia();
    const play = agentGames({ a: randomAgent(), b: randomAgent() }, loadModel(), 400);
    const result = runMatch({ a, b, seed: 77, agents: { a: randomMatchAgent(77, "a"), b: randomMatchAgent(77, "b") }, play });
    expect(result.games.length + (result.noResult !== null ? 1 : 0)).toBeGreaterThan(0);
    for (const g of result.games) {
      for (const side of ["a", "b"] as Side[]) {
        const spec = side === "a" ? a : b;
        for (const [id, n] of Object.entries(g.revealed[side])) {
          // Only cards the registered 48 holds, no tokens, and no more copies than exist.
          expect((spec.main[id] ?? 0) + (spec.sideboard?.[id] ?? 0)).toBeGreaterThanOrEqual(n);
        }
        // The champion is in a public zone from the deal.
        expect(g.revealed[side][g.champion[side]]).toBeGreaterThanOrEqual(1);
      }
    }
  }, 120_000);

  it("the tracker reads public zones and reveals, not hands", () => {
    const a = yi();
    const b = irelia();
    const tracker = new RevealTracker([a, b]);
    const someCard = Object.keys(a.main).find((id) => id !== a.champion)!;
    const id = `p1-${someCard}`;
    const state = {
      turnOrder: ["p1", "p2"],
      players: {
        p1: { trash: [], banished: [], champion: null, hand: [id] },
        p2: { trash: [], banished: [], champion: null, hand: [] },
      },
      permanents: {},
      chain: [],
      revealed: [],
    } as unknown as Parameters<RevealTracker["observe"]>[0];
    tracker.observe(state);
    expect(tracker.cards().p1).toEqual({});
    tracker.observe(state, [{ type: "cardRevealed", playerId: "p1", cardId: id }]);
    expect(tracker.cards().p1).toEqual({ [someCard]: 1 });
    // Seen twice is still one copy; a token, or a card not in the list, is nothing.
    tracker.observe(state, [{ type: "cardRevealed", playerId: "p1", cardId: id }, { type: "cardRevealed", playerId: "p1", cardId: "p1-no-such-card" }, { type: "cardRevealed", playerId: "p1", cardId: "token-1" }]);
    expect(tracker.cards().p1).toEqual({ [someCard]: 1 });
  });
});

describe("the viewer on the same rules", () => {
  it("gives the same turn order, seeds and lists as the runner for the same answers", () => {
    const a = yi();
    const b = irelia();
    const winners: Side[] = ["a", "b", "b"];
    const seed = 88;

    const starts: GameStart[] = [];
    const results = new Map<string, PlayerId>();
    const host: GameHost = {
      start: (opts) => {
        starts.push(opts);
        return `g${starts.length}`;
      },
      result: (id) => ({ winner: results.get(id) ?? null, points: [8, 3], turn: 10 }),
    };
    const id = newMatch(host, a, b, seed);
    for (const winner of winners) {
      const start = matchView(host, id, "a");
      if (start.phase === "sideboard") {
        matchAct(host, id, "a", { type: "ready" });
        matchAct(host, id, "b", { type: "ready" });
      }
      for (const side of ["a", "b"] as Side[]) matchAct(host, id, side, { type: "battlefield", id: matchView(host, id, side).legalBattlefields[0]!.id });
      const chooser: Side = matchView(host, id, "a").chooser === "me" ? "a" : "b";
      matchAct(host, id, chooser, { type: "order", first: true });
      const live = matchView(host, id, winner).live!;
      results.set(live.gameId, live.seat);
    }
    expect(matchView(host, id, "a").winner).toBe("opponent");

    const { play, starts: runnerStarts } = fakeGames(winners);
    const result = runMatch({ a, b, seed, agents: { a: scripted(), b: scripted() }, play });
    expect(result.winner).toBe("b");
    expect(runnerStarts.map(({ first, second, firstBattlefield, secondBattlefield, seed: s }) => ({ first, second, firstBattlefield, secondBattlefield, seed: s }))).toEqual(starts);
  });
});
