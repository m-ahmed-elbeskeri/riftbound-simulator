/**
 * "What should I change?" Every legal one-card swap, rune-split nudge and
 * battlefield change to a deck is tried against the field, by successive
 * halving: all candidates get a few games, the better half get more, and so
 * on, so the budget lands on the changes that might actually be good. Every
 * candidate plays the same seeds as the unchanged deck, so a difference is the
 * change and not the draws.
 *
 * With `climbs` above 1 it then applies the best confirmed change and searches
 * again, printing the path: a list of edits, each with its measured gain.
 *
 * `npm run coach` and the deck builder page's Deck doctor both run this.
 */
import { battlefields, card, eligibleMain, isSignature, isUnique } from "../cards.js";
import { clone, describe, diffDecks, mainCount, RUNES, satisfies, validateSpec } from "../deck.js";
import type { DeckConstraints, DeckSpec } from "../deck.js";
import type { Domain } from "../engine.js";
import type { RunDir } from "../logs.js";
import type { GamePool, GameTask } from "../pool.js";
import { rng, shuffle } from "../rng.js";
import { wilson } from "../cli/args.js";
import { playBatch } from "./play.js";
import type { SearchHooks } from "./play.js";

export interface CoachOptions {
  deck: DeckSpec;
  opponents: DeckSpec[];
  agents: [string, string];
  run: RunDir;
  pool: GamePool;
  budget: number;
  climbs: number;
  confirmGames: number;
  seed: number;
  constraints?: DeckConstraints;
  /**
   * Screen a random sample of this many changes. A deck has thousands of
   * one-step changes and each needs at least two games per opponent, so a small
   * budget cannot try them all.
   */
  maxCandidates?: number;
}

export interface CoachStep {
  label: string;
  rate: number;
  gain: number;
  lo: number;
  hi: number;
  games: number;
}

export interface CoachResult {
  improved: DeckSpec;
  path: CoachStep[];
  /** The unchanged list on the first confirmation run. */
  baseline: { rate: number; games: number; lo: number; hi: number } | null;
  /** The closest alternatives from the last step, kept or not. */
  finalists: CoachStep[];
  /** One-step changes that exist, and how many were screened. */
  candidates: { total: number; screened: number };
  report: string;
  failedGames: number;
}

interface Cand {
  label: string;
  spec: DeckSpec;
  w: number;
  n: number;
}

/** Every one-step legal edit of `spec`. */
function neighbours(spec: DeckSpec, constraints: DeckConstraints): Cand[] {
  const out: Cand[] = [];
  const legend = card(spec.legend);
  const pool = eligibleMain(legend);
  const sig = (s: DeckSpec) => Object.entries(s.main).filter(([id]) => isSignature(card(id))).reduce((a, [, n]) => a + n, 0);
  const push = (label: string, s: DeckSpec) => {
    if (satisfies(s, constraints) && validateSpec(s).length === 0) out.push({ label, spec: s, w: 0, n: 0 });
  };
  for (const outId of Object.keys(spec.main)) {
    if (outId === spec.champion && (spec.main[outId] ?? 0) <= 1) continue;
    for (const inCard of pool) {
      if (inCard.id === outId) continue;
      const have = spec.main[inCard.id] ?? 0;
      if (have >= (isUnique(inCard) ? 1 : 3)) continue;
      const s = clone(spec);
      s.main[outId] = (s.main[outId] ?? 0) - 1;
      if (s.main[outId] === 0) delete s.main[outId];
      s.main[inCard.id] = have + 1;
      if (isSignature(inCard) && sig(s) > 3) continue;
      if (mainCount(s) !== 40) continue;
      push(`-1 ${card(outId).name}, +1 ${inCard.name}`, s);
    }
  }
  const ids = legend.domains ?? [];
  if (ids.length === 2) {
    const [a, b] = ids as [Domain, Domain];
    for (const d of [-1, 1]) {
      const na = (spec.runes[a] ?? 0) + d;
      if (na < 2 || na > RUNES - 2) continue;
      const s = clone(spec);
      s.runes = { [a]: na, [b]: RUNES - na };
      push(`runes ${na} ${a} / ${RUNES - na} ${b}`, s);
    }
  }
  for (let slot = 0; slot < 3; slot += 1) {
    for (const bf of battlefields()) {
      if (spec.battlefields.includes(bf.id)) continue;
      const s = clone(spec);
      s.battlefields[slot] = bf.id;
      push(`battlefield -${card(spec.battlefields[slot]!).name} +${bf.name}`, s);
    }
  }
  return out;
}

export async function coachDeck(opts: CoachOptions, hooks: SearchHooks = {}): Promise<CoachResult> {
  const { deck: start, opponents, run, pool, budget, climbs, confirmGames } = opts;
  const agentPair = opts.agents;
  const constraints = opts.constraints ?? {};
  const log = hooks.log ?? (() => {});
  const r = rng(opts.seed);
  let seedBase = opts.seed * 7919;
  let done = 0;
  let failedGames = 0;
  // A plan, not a count: successive halving spends about `budget`, then confirms.
  const total = climbs * (budget + 6 * opponents.length * confirmGames);

  /** Play `games` more per opponent for each candidate (and the baseline) on shared seeds. */
  const evaluate = async (cands: Cand[], gamesPerOpp: number, phase: string): Promise<void> => {
    const seeds = Array.from({ length: gamesPerOpp }, (_, g) => seedBase + g);
    seedBase += gamesPerOpp;
    const tasks: { c: Cand; seat: 0 | 1; task: GameTask }[] = [];
    for (const c of cands) {
      for (const opp of opponents) {
        seeds.forEach((seed, g) => {
          const seat = (g % 2) as 0 | 1;
          tasks.push({ c, seat, task: { seed, decks: seat === 0 ? [c.spec, opp] : [opp, c.spec], agents: agentPair, keep: "summary" } });
        });
      }
    }
    const { results, failed } = await playBatch(pool, tasks.map((t) => t.task), hooks, () => {
      done += 1;
      hooks.progress?.({ done: Math.min(done, total), total, phase });
    });
    failedGames += failed;
    results.forEach((res, i) => {
      if (res === null) return;
      const { c, seat } = tasks[i]!;
      if (res.rec.winner === null) return;
      c.n += 1;
      if (res.rec.winner === seat) c.w += 1;
    });
  };

  const rate = (c: Cand) => c.w / Math.max(1, c.n);
  const report: string[] = [`# Coach: ${start.name}`, "", `Field: ${opponents.map((o) => o.name).join(", ")}. Agents \`${agentPair.join("` vs `")}\`.`, ""];
  let current = clone(start);
  const path: CoachStep[] = [];
  let baseline: CoachResult["baseline"] = null;
  let lastFinalists: CoachStep[] = [];
  let totalCandidates = 0;
  let screened = 0;

  for (let step = 1; step <= climbs; step += 1) {
    const base: Cand = { label: "(no change)", spec: current, w: 0, n: 0 };
    const every = neighbours(current, constraints);
    const cands = opts.maxCandidates !== undefined && every.length > opts.maxCandidates ? shuffle(every, r).slice(0, opts.maxCandidates) : every;
    const count = cands.length;
    totalCandidates += every.length;
    screened += count;
    const sampled = count < every.length ? ` (a random ${count} of ${every.length})` : "";
    log(`Step ${step}: ${count} one-step changes${sampled} to try against ${opponents.length} opponents, budget ~${budget} games`);
    // Successive halving: rounds x survivors x opponents x games ~= budget per round.
    const rounds = Math.max(2, Math.ceil(Math.log2(Math.max(1, count) / 4)));
    let alive = [base, ...cands];
    for (let round = 1; round <= rounds && alive.length > 2; round += 1) {
      const phase = `Step ${step} of ${climbs}: screening changes, round ${round} of ${rounds}`;
      const perOpp = Math.max(2, Math.round(budget / rounds / alive.length / opponents.length / 2) * 2);
      await evaluate(alive, perOpp, phase);
      alive.sort((a, b) => rate(b) - rate(a));
      const keep = Math.max(4, Math.ceil(alive.length / 2));
      const kept = alive.slice(0, keep);
      if (!kept.includes(base)) kept.push(base);
      log(`  round ${round}: ${alive.length} candidates x ${perOpp} games/opponent; leader "${alive[0]!.label}" ${(100 * rate(alive[0]!)).toFixed(1)}% vs baseline ${(100 * rate(base)).toFixed(1)}%`);
      alive = kept;
    }
    // A final, bigger confirmation run for the top few and the baseline, on fresh seeds.
    const finalists = alive.filter((c) => c !== base).slice(0, 5);
    for (const c of [base, ...finalists]) {
      c.w = 0;
      c.n = 0;
    }
    await evaluate([base, ...finalists], confirmGames, `Step ${step} of ${climbs}: confirming the best changes`);
    finalists.sort((a, b) => rate(b) - rate(a));

    if (baseline === null) {
      const [lo, hi] = wilson(base.w, base.n);
      baseline = { rate: rate(base), games: base.n, lo, hi };
    }
    lastFinalists = finalists.map((c) => {
      const [lo, hi] = wilson(c.w, c.n);
      return { label: c.label, rate: rate(c), gain: rate(c) - rate(base), lo, hi, games: c.n };
    });

    report.push(`## Step ${step}`, "", `Baseline win rate against the field: **${(100 * rate(base)).toFixed(1)}%** (${base.n} games). ${count} changes screened${sampled}.`, "", "| Change | Win rate | vs baseline | 95% CI |", "|---|---:|---:|---|");
    for (const c of finalists) {
      const [lo, hi] = wilson(c.w, c.n);
      report.push(`| ${c.label} | ${(100 * rate(c)).toFixed(1)}% | ${((rate(c) - rate(base)) * 100 >= 0 ? "+" : "")}${((rate(c) - rate(base)) * 100).toFixed(1)} | ${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)}% |`);
    }
    report.push("");
    const best = finalists[0];
    if (best === undefined || rate(best) <= rate(base)) {
      report.push("No change beat the current list on the confirmation run: it looks locally optimal for this field and these pilots.", "");
      log("  no improving change confirmed; stopping");
      break;
    }
    const [lo, hi] = wilson(best.w, best.n);
    path.push({ label: best.label, gain: rate(best) - rate(base), lo, hi, rate: rate(best), games: best.n });
    log(`  apply "${best.label}": ${(100 * rate(base)).toFixed(1)}% to ${(100 * rate(best)).toFixed(1)}%`);
    current = best.spec;
  }

  report.splice(4, 0, "## Recommended changes, in order", "", ...(path.length ? path.map((p, i) => `${i + 1}. **${p.label}**: win rate ${(100 * p.rate).toFixed(1)}% (${p.gain >= 0 ? "+" : ""}${(100 * p.gain).toFixed(1)} pts; 95% CI ${(100 * p.lo).toFixed(0)} to ${(100 * p.hi).toFixed(0)}%)`) : ["(none confirmed)"]), "", `Net change from the list you gave: ${diffDecks(start, current) || "none"}`, "", "```", describe(current), "```", "");
  if (failedGames > 0) report.push(`${failedGames} games threw an error and were not counted.`, "");
  const improved = { ...current, name: `${start.name} (coached)` };
  const text = report.join("\n");
  run.write("report.md", text);
  run.write("best-deck.json", improved);
  return { improved, path, baseline, finalists: lastFinalists, candidates: { total: totalCandidates, screened }, report: text, failedGames };
}
