/**
 * A genetic search for the best list under one Legend. Every candidate plays
 * the same field of opponents on the same seeds (common random numbers, so
 * two lists are compared on identical draws), elites carry their record
 * forward and keep adding games so a lucky streak washes out, and the
 * children are small, legal edits or crossovers of good parents.
 *
 * Everything is logged: each candidate's lineage and the edit that made it,
 * the best list per generation, which card changes tended to help, and full
 * play-by-plays of the final champion's most eventful games.
 *
 * `npm run evolve` and the deck builder page's jobs both run this.
 */
import { card } from "../cards.js";
import {
  crossover,
  deckKey,
  describe,
  diffDecks,
  mutate,
  randomDeck,
  satisfies,
  stockDecks,
  validateSpec,
} from "../deck.js";
import type { DeckConstraints, DeckSpec } from "../deck.js";
import type { GameRecord } from "../game.js";
import { cardStats, cardStatsTable, highlightReport } from "../logs.js";
import type { RunDir } from "../logs.js";
import type { GamePool, GameTask } from "../pool.js";
import { pick, rng } from "../rng.js";
import type { Rng } from "../rng.js";
import { wilson } from "../cli/args.js";
import { playBatch } from "./play.js";
import type { SearchHooks } from "./play.js";

export interface EvolveOptions {
  legend: string;
  opponents: DeckSpec[];
  agents: [string, string];
  run: RunDir;
  pool: GamePool;
  popSize: number;
  gens: number;
  gamesPerOpp: number;
  elites?: number;
  finalGames?: number;
  seed: number;
  /** Start from the Legend's stock list and its mutants (the command line does). */
  useStock?: boolean;
  /** Where starting decks come from once any stock ones are in; `randomDeck` by default. */
  seedDeck?: (r: Rng) => DeckSpec;
  constraints?: DeckConstraints;
  /** Name for the deck the search returns. */
  champName?: string;
  /** Per opponent, how many final games keep moves for replays (the rest are summaries). */
  keepFull?: number;
}

export interface Matchup {
  name: string;
  wins: number;
  games: number;
  /** Games with moves kept: index into the run's games.jsonl, and who won. */
  replays: { i: number; won: boolean }[];
}

export interface EvolveResult {
  champion: DeckSpec;
  wins: number;
  games: number;
  matchups: Matchup[];
  /** The lists that lost out, best first: what a champion's sideboard can draw on. */
  runnersUp: DeckSpec[];
  report: string;
  failedGames: number;
}

interface Individual {
  id: string;
  spec: DeckSpec;
  parent?: string;
  origin: string;
  born: number;
  wins: number;
  games: number;
  perOpp: Record<string, [number, number]>;
}

export async function evolveDeck(opts: EvolveOptions, hooks: SearchHooks = {}): Promise<EvolveResult> {
  const { opponents, run, pool, popSize, gens, gamesPerOpp, seed } = opts;
  const legend = card(opts.legend);
  const legendId = legend.id;
  const elites = opts.elites ?? Math.max(2, Math.floor(popSize / 4));
  const agentPair = opts.agents;
  const r = rng(seed);
  const constraints = opts.constraints ?? {};
  const log = hooks.log ?? (() => {});

  let nextId = 0;
  const newId = () => `d${(nextId++).toString().padStart(4, "0")}`;
  const individual = (spec: DeckSpec, origin: string, born: number, parent?: string): Individual => {
    const id = newId();
    return { id, spec: { ...spec, name: `${legend.name} ${id}` }, origin, born, wins: 0, games: 0, perOpp: {}, ...(parent ? { parent } : {}) };
  };

  // Seed population: the stock list for this legend (if any), its mutants, and randoms.
  const stock = opts.useStock === true ? stockDecks().find((d) => d.legend === legendId) : undefined;
  const population: Individual[] = [];
  const seen = new Set<string>();
  let lastRejection: string[] = [];
  const admit = (ind: Individual): boolean => {
    const errors = validateSpec(ind.spec);
    if (errors.length > 0) {
      lastRejection = errors;
      return false;
    }
    if (!satisfies(ind.spec, constraints)) {
      lastRejection = ["brokeConstraints"];
      return false;
    }
    const key = deckKey(ind.spec);
    if (seen.has(key)) return false;
    seen.add(key);
    population.push(ind);
    return true;
  };
  if (stock !== undefined) {
    const base = individual(stock, "stock list", 0);
    base.spec.name = `${stock.name} (stock)`;
    admit(base);
    for (let i = 0; i < popSize / 2 && population.length < popSize; i += 1) {
      const m = mutate(stock, r);
      admit(individual(m.spec, `stock ${m.mutation.kind}: ${m.mutation.detail}`, 0, base.id));
    }
  }
  const seedDeck = opts.seedDeck ?? ((x: Rng) => randomDeck(x, legendId));
  let guard = 0;
  while (population.length < popSize && guard++ < 500) admit(individual(seedDeck(r), "random", 0));
  if (population.length === 0) throw new Error(`no legal starting deck could be made: ${lastRejection.join(", ")}`);

  const fitness = (x: Individual): number => (x.wins + 1) / (x.games + 2);
  const lower = (x: Individual): number => wilson(x.wins, x.games)[0];

  log(
    `Evolving ${legend.name} [${(legend.domains ?? []).join("/")}]: pop ${popSize}, ${gens} generations, ` +
      `${opponents.length} opponents x ${gamesPerOpp} games, ${agentPair.join(" vs ")} in ${run.path}`,
  );

  const finalGames = opts.finalGames ?? Math.max(20, gamesPerOpp * 3);
  const finalCount = Math.min(4, popSize);
  const total = gens * popSize * opponents.length * gamesPerOpp + finalCount * opponents.length * finalGames;
  let done = 0;
  let failedGames = 0;
  const report_ = (phase: string) => hooks.progress?.({ done, total, phase });

  let seedBase = seed * 1_000_003;
  const history: { gen: number; best: string; bestRate: number; meanRate: number; stockRate?: number }[] = [];
  const edits: { detail: string; delta: number; kind: string }[] = [];
  const all = new Map<string, Individual>();

  for (let gen = 1; gen <= gens; gen += 1) {
    const t0 = Date.now();
    const phase = `Generation ${gen} of ${gens}`;
    report_(phase);
    // Common random numbers: this generation's seeds are shared by every candidate.
    const seeds = Array.from({ length: gamesPerOpp }, (_, g) => seedBase + g);
    seedBase += gamesPerOpp;
    const tasks: { ind: Individual; opp: DeckSpec; task: GameTask; mySeat: 0 | 1 }[] = [];
    for (const ind of population) {
      all.set(ind.id, ind);
      for (const opp of opponents) {
        seeds.forEach((s, g) => {
          const mySeat = (g % 2) as 0 | 1;
          tasks.push({
            ind,
            opp,
            mySeat,
            task: { seed: s, decks: mySeat === 0 ? [ind.spec, opp] : [opp, ind.spec], agents: agentPair, keep: "summary" },
          });
        });
      }
    }
    const { results, failed } = await playBatch(pool, tasks.map((t) => t.task), hooks, () => {
      done += 1;
      report_(phase);
    });
    failedGames += failed;
    results.forEach((res, i) => {
      if (res === null) return;
      const { ind, opp, mySeat } = tasks[i]!;
      if (res.rec.winner === null) return;
      const won = res.rec.winner === mySeat ? 1 : 0;
      ind.wins += won;
      ind.games += 1;
      const tally = (ind.perOpp[opp.name] ??= [0, 0]);
      tally[0] += won;
      tally[1] += 1;
    });

    population.sort((a, b) => fitness(b) - fitness(a));
    const best = population[0]!;
    const mean = population.reduce((a, x) => a + x.wins / Math.max(1, x.games), 0) / population.length;
    const stockInd = population.find((x) => x.origin === "stock list");
    history.push({
      gen,
      best: best.id,
      bestRate: best.wins / Math.max(1, best.games),
      meanRate: mean,
      ...(stockInd ? { stockRate: stockInd.wins / Math.max(1, stockInd.games) } : {}),
    });
    for (const ind of population) {
      run.append("candidates.jsonl", {
        gen,
        id: ind.id,
        parent: ind.parent,
        origin: ind.origin,
        wins: ind.wins,
        games: ind.games,
        rate: ind.wins / Math.max(1, ind.games),
        perOpp: ind.perOpp,
        deck: ind.spec,
      });
    }
    log(
      `gen ${gen}: best ${best.id} ${(100 * best.wins / Math.max(1, best.games)).toFixed(1)}% over ${best.games} games (${best.origin.slice(0, 70)}), ` +
        `pop mean ${(100 * mean).toFixed(1)}%${stockInd ? `, stock ${(100 * stockInd.wins / Math.max(1, stockInd.games)).toFixed(1)}%` : ""}  [${((Date.now() - t0) / 1000).toFixed(0)}s]`,
    );

    // Credit each edit with how its child did against its parent on shared seeds.
    for (const ind of population) {
      if (ind.parent === undefined || ind.born !== gen - 1 || gen === 1) continue;
      const parent = all.get(ind.parent);
      if (parent === undefined || parent.games === 0 || ind.games === 0) continue;
      edits.push({ kind: ind.origin.split(":")[0] ?? "", detail: diffDecks(parent.spec, ind.spec), delta: ind.wins / ind.games - parent.wins / parent.games });
    }

    if (gen === gens) break;

    // Next generation: elites survive and keep accumulating games; the rest are children.
    const survivors = population.slice(0, elites);
    const next: Individual[] = [...survivors];
    population.length = 0;
    population.push(...next);
    const tournament = (): Individual => {
      const a = pick(survivors.concat(next), r);
      const b = pick(survivors.concat(next), r);
      return lower(a) >= lower(b) ? a : b;
    };
    let tries = 0;
    while (population.length < popSize && tries++ < 1000) {
      const p1 = tournament();
      if (r() < 0.25) {
        const p2 = tournament();
        if (p2.id === p1.id) continue;
        const child = crossover(p1.spec, p2.spec, r);
        const m = mutate(child, r);
        admit(individual(m.spec, `crossover ${p1.id}x${p2.id} + ${m.mutation.kind}: ${m.mutation.detail}`, gen, p1.id));
      } else {
        const m = mutate(p1.spec, r);
        admit(individual(m.spec, `${m.mutation.kind}: ${m.mutation.detail}`, gen, p1.id));
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Final: re-test the top few on fresh seeds, pick the champion, write it all up.
  // ---------------------------------------------------------------------------
  const finalists = population.slice(0, Math.min(4, population.length));
  const keepFull = opts.keepFull ?? Number.POSITIVE_INFINITY;
  const finalTasks: { ind: Individual; opp: DeckSpec; task: GameTask; mySeat: 0 | 1 }[] = [];
  for (const ind of finalists) {
    for (const opp of opponents) {
      for (let g = 0; g < finalGames; g += 1) {
        const mySeat = (g % 2) as 0 | 1;
        finalTasks.push({
          ind,
          opp,
          mySeat,
          task: { seed: 900_000_000 + g, decks: mySeat === 0 ? [ind.spec, opp] : [opp, ind.spec], agents: agentPair, keep: g < keepFull ? "full" : "summary" },
        });
      }
    }
  }
  log(`Final re-test: ${finalists.length} finalists x ${opponents.length} opponents x ${finalGames} fresh games...`);
  const finalPhase = "Final re-test on fresh seeds";
  report_(finalPhase);
  const finalRun = await playBatch(pool, finalTasks.map((t) => t.task), hooks, () => {
    done += 1;
    report_(finalPhase);
  });
  failedGames += finalRun.failed;

  const finalScore = new Map<string, { w: number; n: number; games: { rec: GameRecord; opp: string; mySeat: 0 | 1 }[] }>();
  finalRun.results.forEach((res, i) => {
    if (res === null) return;
    const { ind, opp, mySeat } = finalTasks[i]!;
    const s = finalScore.get(ind.id) ?? { w: 0, n: 0, games: [] };
    if (res.rec.winner !== null) {
      s.n += 1;
      if (res.rec.winner === mySeat) s.w += 1;
    }
    s.games.push({ rec: res.rec, opp: opp.name, mySeat });
    finalScore.set(ind.id, s);
  });
  const ranked = finalists
    .map((ind) => ({ ind, ...(finalScore.get(ind.id) ?? { w: 0, n: 0, games: [] }) }))
    .sort((a, b) => b.w / Math.max(1, b.n) - a.w / Math.max(1, a.n));
  const champ = ranked[0]!;

  const matchups = new Map<string, Matchup>(opponents.map((o) => [o.name, { name: o.name, wins: 0, games: 0, replays: [] }]));
  champ.games.forEach((g, i) => {
    run.append("games.jsonl", g.rec);
    const m = matchups.get(g.opp)!;
    if (g.rec.moves.length > 0) m.replays.push({ i, won: g.rec.winner === g.mySeat });
    if (g.rec.winner === null) return;
    m.games += 1;
    if (g.rec.winner === g.mySeat) m.wins += 1;
  });

  const champSpec = { ...champ.ind.spec, name: opts.champName ?? champ.ind.spec.name };
  run.write("best-deck.json", champSpec);

  // Which edits helped, summed over every child judged against its parent.
  const byCard = new Map<string, { delta: number; n: number }>();
  for (const e of edits) {
    for (const part of e.detail.split(", ").filter(Boolean)) {
      const s = byCard.get(part) ?? { delta: 0, n: 0 };
      s.delta += e.delta;
      s.n += 1;
      byCard.set(part, s);
    }
  }
  const editRows = [...byCard]
    .filter(([, s]) => s.n >= 2)
    .map(([k, s]) => ({ k, avg: s.delta / s.n, n: s.n }))
    .sort((a, b) => b.avg - a.avg);

  const [lo, hi] = wilson(champ.w, champ.n);
  const champGames = champ.games.map((g) => g.rec);
  const report = [
    `# Evolution: ${legend.name}`,
    "",
    `Population ${popSize}, ${gens} generations, ${opponents.length} opponents x ${gamesPerOpp} games per generation, agents \`${agentPair.join("` vs `")}\`.`,
    "",
    "## Result",
    "",
    `Champion **${champ.ind.id}** won **${((100 * champ.w) / Math.max(1, champ.n)).toFixed(1)}%** (95% CI ${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)}%) of ${champ.n} fresh games against the field.`,
    "",
    "| Finalist | Fresh-seed win rate | Games |",
    "|---|---:|---:|",
    ...ranked.map((x) => `| ${x.ind.id}${x.ind.origin === "stock list" ? " (stock list)" : ""} | ${((100 * x.w) / Math.max(1, x.n)).toFixed(1)}% | ${x.n} |`),
    "",
    stock ? `Changes from the stock list: ${diffDecks(stock, champ.ind.spec) || "none"}` : "",
    "",
    "```",
    describe(champSpec),
    "```",
    "",
    "## Against each opponent (final re-test)",
    "",
    ...[...matchups.values()].map((m) => `- vs ${m.name}: ${m.wins}/${m.games}`),
    "",
    "## Progress",
    "",
    "| Gen | Best | Best WR | Pop mean | Stock list |",
    "|---:|---|---:|---:|---:|",
    ...history.map((h) => `| ${h.gen} | ${h.best} | ${(100 * h.bestRate).toFixed(1)}% | ${(100 * h.meanRate).toFixed(1)}% | ${h.stockRate !== undefined ? `${(100 * h.stockRate).toFixed(1)}%` : ""} |`),
    "",
    "## Edits the search liked (and didn't)",
    "",
    "Average change in win rate of a child versus its parent, for each single-card edit seen at least twice. Noisy: read it as a lead, not a verdict.",
    "",
    ...editRows.slice(0, 12).map((e) => `- ${e.k}: ${(100 * e.avg).toFixed(1)} pts (${e.n}x)`),
    "  ...",
    ...editRows.slice(-8).map((e) => `- ${e.k}: ${(100 * e.avg).toFixed(1)} pts (${e.n}x)`),
    "",
    "## Cards in the champion's games",
    "",
    cardStatsTable(cardStats(champGames).filter((s) => champ.ind.spec.main[s.card] !== undefined), 5),
    ...(failedGames > 0 ? ["", `${failedGames} games threw an error and were not counted.`] : []),
  ].join("\n");
  run.write("report.md", report);
  run.write("highlights.md", highlightReport(champGames, 4));
  return {
    champion: champSpec,
    wins: champ.w,
    games: champ.n,
    matchups: [...matchups.values()],
    runnersUp: [...ranked.slice(1).map((x) => x.ind.spec), ...population.slice(finalists.length).map((x) => x.spec)],
    report,
    failedGames,
  };
}
