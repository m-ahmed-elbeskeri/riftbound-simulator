/**
 * `sim-diff.ts matches`: whole best-of-three Matches written down for Rust's
 * `tests/bo3.rs` to reproduce from their seeds (port/SIM.md).
 *
 * One line per Match: both registered lists in full, what scripts the agents ran,
 * and for each game the turn order, battlefields, swaps, the lists played, the
 * start and end hashes, a hash of every decision, what was revealed, and what
 * each side may present next. `calls` hashes every match decision, every list of
 * options offered and every view an agent was given.
 *
 * The cases cover every sideboard size from 0 to 10, the champion changing both
 * ways, a list with no sideboard, the proper decks with their own sideboards,
 * and games that end with no winner at game 1 and at game 2.
 */
import { writeFileSync } from "node:fs";
import { randomAgent } from "../agents/index.js";
import { CARD_POOL, eligibleChampions, eligibleMain, isSignature, legends } from "../cards.js";
import { randomDeck, validateSpec } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { resolveDeck } from "../logs.js";
import { randomMatchAgent, RevealTracker, runMatch } from "../match-runner.js";
import type { BattlefieldCall, GamePlayer, MatchAgent, MatchResult, MatchScript, MatchView, SeenCards, Side } from "../match-runner.js";
import { mix, rng, shuffle } from "../rng.js";
import type { Rng } from "../rng.js";
import { recordTrace } from "../referee/trace.js";
import type { TraceEnd, TraceLine } from "../referee/trace.js";
import { fnv64, hashLines } from "../../engine/referee/canon.js";
import { num } from "./args.js";

/** Lists and scripts for one Match. `maxSteps` is per game, from game 1; the default is the usual cap. */
export interface MatchCase {
  kind: string;
  a: DeckSpec;
  b: DeckSpec;
  scripts: Record<Side, MatchScript>;
  maxSteps?: number[];
}

/** A deck as Rust's `DeckSpec` serializes it: the fields in one order, whichever way this copy was built. */
export function listText(spec: DeckSpec): string {
  return JSON.stringify({
    name: spec.name,
    legend: spec.legend,
    champion: spec.champion,
    main: spec.main,
    battlefields: spec.battlefields,
    runes: spec.runes,
    ...(spec.sideboard !== undefined ? { sideboard: spec.sideboard } : {}),
    ...(spec.extraLegends !== undefined ? { extraLegends: spec.extraLegends } : {}),
  });
}

/** Up to `size` legal sideboard cards, `first` first: a generated sideboard is fine in a differential test. */
function withSideboard(spec: DeckSpec, r: Rng, size = 10, first: string[] = []): DeckSpec {
  const side: Record<string, number> = {};
  let held = 0;
  const pool = shuffle(eligibleMain(CARD_POOL.get(spec.legend)!), r).filter((c) => !isSignature(c)).map((c) => c.id);
  for (const id of [...first, ...pool, ...pool]) {
    if (held >= size) break;
    const next = { ...side, [id]: (side[id] ?? 0) + 1 };
    if (validateSpec({ ...spec, sideboard: next }).length > 0) continue;
    side[id] = next[id]!;
    held += 1;
  }
  return { ...spec, sideboard: side };
}

/** The first random list for this legend that passes `test`. */
function deckWhere(legend: string, seed: number, test: (spec: DeckSpec) => boolean): DeckSpec | undefined {
  for (let i = 0; i < 200; i += 1) {
    const spec = randomDeck(rng(mix(seed, i, 11)), legend);
    if (test(spec)) return spec;
  }
  return undefined;
}

export function matchCases(base: number): MatchCase[] {
  const out: MatchCase[] = [];
  const ids = legends().map((c) => c.id);
  const generated = (legend: string, seed: number): DeckSpec => withSideboard(randomDeck(rng(mix(seed, 7)), legend), rng(mix(seed, 8)));

  // Every size from 0 to 10, on both sides, before games 2 and 3.
  for (let i = 0; i < 33; i += 1) {
    const seed = base + i;
    out.push({
      kind: "sizes",
      a: generated(ids[(i * 5) % ids.length]!, mix(seed, 0)),
      b: generated(ids[(i * 11 + 3) % ids.length]!, mix(seed, 1)),
      scripts: { a: { sizes: [i % 11, (i + 6) % 11] }, b: { sizes: [(i * 3 + 5) % 11, (i * 5 + 2) % 11] } },
    });
  }

  // The champion changes: alone (403.4.a), and with an exchange taking out its last copy.
  const champions = ids.filter((id) => eligibleChampions(CARD_POOL.get(id)!).length >= 2);
  if (champions.length === 0) throw new Error("no legend has two eligible champions");
  for (let i = 0; i < 8; i += 1) {
    const seed = base + 100 + i;
    const legend = champions[i % champions.length]!;
    const others = (spec: DeckSpec): string[] => eligibleChampions(CARD_POOL.get(legend)!).map((c) => c.id).filter((c) => c !== spec.champion);
    const change = deckWhere(legend, mix(seed, 2), (s) => others(s).some((c) => (s.main[c] ?? 0) > 0));
    const lastCopy = deckWhere(legend, mix(seed, 3), (s) => s.main[s.champion] === 1);
    if (change === undefined || lastCopy === undefined) throw new Error(`no list for ${legend}'s champion cases`);
    out.push({
      kind: "champion",
      a: withSideboard(change, rng(mix(seed, 4))),
      b: withSideboard(lastCopy, rng(mix(seed, 5)), 10, others(lastCopy)),
      scripts: { a: { sizes: [i % 4, 2], champion: "change" }, b: { sizes: [1 + (i % 3), 1], champion: "out" } },
    });
  }

  // Nothing pinned down: the agent draws its own plan.
  for (let i = 0; i < 6; i += 1) {
    const seed = base + 200 + i;
    out.push({ kind: "free", a: generated(ids[(i * 9 + 1) % ids.length]!, mix(seed, 0)), b: generated(ids[(i * 13 + 7) % ids.length]!, mix(seed, 1)), scripts: { a: {}, b: {} } });
  }

  // The proper decks, with the sideboards their lists have, and without.
  const yi = resolveDeck("decks/proper/yi-bo3.json");
  const irelia = resolveDeck("irelia");
  const pairs: [DeckSpec, DeckSpec][] = [[yi, irelia], [irelia, yi], [resolveDeck("vex"), irelia], [resolveDeck("kennen"), yi], [resolveDeck("vex"), resolveDeck("kennen")], [yi, yi]];
  for (const [a, b] of pairs) out.push({ kind: "proper", a, b, scripts: { a: {}, b: {} } });

  // No winner: the cap reached in game 1, and in game 2 after a removal.
  out.push({ kind: "noResult", a: generated(ids[2]!, base + 300), b: generated(ids[3]!, base + 301), scripts: { a: {}, b: {} }, maxSteps: [20] });
  out.push({ kind: "noResult", a: generated(ids[4]!, base + 302), b: generated(ids[5]!, base + 303), scripts: { a: { sizes: [10, 10] }, b: { sizes: [3, 3] } }, maxSteps: [4000, 25] });
  return out;
}

const sortedSeen = (seen: SeenCards): [string, number][] => Object.entries(seen).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));

function viewLine(view: MatchView): string {
  const history = view.history.map((g) => `${g.game}${g.won ? "w" : "l"}${g.wentFirst ? "f" : "s"}:${g.presented.me}:${g.presented.opponent}:${g.points.me}:${g.points.opponent}:${g.turns}`).join(";");
  const seen = sortedSeen(view.seen).map(([id, n]) => `${id}=${n}`).join(",");
  return `view ${view.side} g${view.game} ${view.wins.me}-${view.wins.opponent} ${view.opponentLegend} [${history}] [${seen}]`;
}

/** Every call and its answer into `log`, around any agent. */
function logged(agent: MatchAgent, log: (line: string) => void): MatchAgent {
  return {
    name: agent.name,
    sideboard(view) {
      log(viewLine(view));
      const plan = agent.sideboard(view);
      log(`plan ${view.side} ${JSON.stringify(plan.swaps)} ${plan.champion ?? "-"}`);
      return plan;
    },
    battlefield(view: BattlefieldCall) {
      log(`${viewLine(view)} options ${view.options.join(",")}`);
      const pick = agent.battlefield(view);
      log(`bf ${view.side} ${pick}`);
      return pick;
    },
    order(view) {
      log(`${viewLine(view)} presented ${view.presented.me} ${view.presented.opponent}`);
      const first = agent.order(view);
      log(`order ${view.side} ${first}`);
      return first;
    },
  };
}

/** One Match as a line of the fixture. */
export function recordMatch(m: number, c: MatchCase, seed: number): { row: Record<string, unknown>; result: MatchResult } {
  const calls: string[] = [];
  const log = (line: string): void => void calls.push(line);
  const agents = { a: logged(randomMatchAgent(seed, "a", c.scripts.a, log), log), b: logged(randomMatchAgent(seed, "b", c.scripts.b, log), log) };
  const games: Record<string, unknown>[] = [];
  const play: GamePlayer = (start, { game, first }) => {
    const tracker = new RevealTracker([start.first, start.second]);
    let startHash = "";
    const stepLines: string[] = [];
    const maxSteps = c.maxSteps?.[game - 1];
    const end: TraceEnd = recordTrace({
      seed: start.seed,
      decks: [start.first, start.second],
      picks: [start.firstBattlefield, start.secondBattlefield],
      agents: [randomAgent(), randomAgent()],
      agentSpecs: ["random", "random"],
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      observe: (state, events) => tracker.observe(state, events),
      write: (line: TraceLine) => {
        if (line.type === "start") startHash = line.h;
        if (line.type === "step") {
          stepLines.push(`${line.i}|${line.actor}|${line.pick}|${line.kind}|${line.label}|${line.h.join(",")}|${line.next}|${line.lm.n}|${line.lm.h}|${line.lm.o}`);
        }
      },
    });
    games.push({
      game,
      seed: start.seed,
      first,
      lists: [fnv64(listText(start.first)), fnv64(listText(start.second))],
      start: startHash,
      steps: end.steps,
      reason: end.reason,
      seatWinner: end.winner,
      points: end.points,
      turn: end.turn,
      h: end.h,
      ...(end.error !== undefined ? { error: end.error } : {}),
      decisions: hashLines(stepLines),
    });
    return {
      winner: end.winner,
      points: [end.points[0] ?? 0, end.points[1] ?? 0],
      turn: end.turn,
      steps: end.steps,
      reason: end.reason,
      ...(end.error !== undefined ? { error: end.error } : {}),
      revealed: tracker.cards(),
    };
  };
  const result = runMatch({ a: c.a, b: c.b, seed, agents, play });
  for (const [i, g] of result.games.entries()) {
    Object.assign(games[i]!, {
      chooser: g.chooser,
      presented: g.presented,
      swaps: g.swaps,
      champion: g.champion,
      winner: g.winner,
      sidePoints: g.points,
      revealed: { a: sortedSeen(g.revealed.a), b: sortedSeen(g.revealed.b) },
      legalAfter: g.legalAfter,
    });
  }
  const row = {
    m,
    kind: c.kind,
    seed,
    scripts: c.scripts,
    ...(c.maxSteps !== undefined ? { maxSteps: c.maxSteps } : {}),
    decks: { a: c.a, b: c.b },
    games,
    winner: result.winner,
    reason: result.reason,
    noResult: result.noResult,
    wins: result.wins,
    seen: { a: sortedSeen(result.seen.a), b: sortedSeen(result.seen.b) },
    calls: hashLines(calls),
    callCount: calls.length,
  };
  return { row, result };
}

/** `sim-diff.ts matches --from 0 --count 55 --seed 80000 --out bo3-matches.jsonl`. */
export function recordMatches(args: Record<string, string>): void {
  const base = num(args.seed, 80000);
  const cases = matchCases(base);
  const from = num(args.from, 0);
  const count = num(args.count, cases.length);
  const lines: string[] = [];
  for (let m = from; m < Math.min(cases.length, from + count); m += 1) {
    const t0 = Date.now();
    const { row, result } = recordMatch(m, cases[m]!, mix(base, 0xb03, m));
    lines.push(JSON.stringify(row));
    console.log(`match ${m} (${cases[m]!.kind}): ${result.winner ?? "no result"}, ${result.games.length} games, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
  writeFileSync(args.out ?? "sim-diff-matches.jsonl", `${lines.join("\n")}\n`);
  console.log(`${lines.length} of ${cases.length} cases`);
}
