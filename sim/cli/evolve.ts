/**
 * `npm run evolve -- --legend akali [--pop 16] [--gens 15] [--games 6]
 *                    [--opponents stock,decks/evolved] [--agents greedy:temp=0.02]`
 *
 * A genetic search for the best list under one Legend. Every candidate plays
 * the same field of opponents on the same seeds (common random numbers, so
 * two lists are compared on identical draws), elites carry their record
 * forward and keep adding games so a lucky streak washes out, and the
 * children are small, legal edits or crossovers of good parents.
 *
 * Everything is logged: each candidate's lineage and the edit that made it,
 * the best list per generation, which card changes tended to help, and full
 * play-by-plays of the final champion's most eventful games.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { card, legends } from "../cards.js";
import {
  crossover,
  deckKey,
  describe,
  diffDecks,
  mutate,
  randomDeck,
  stockDecks,
  validateSpec,
} from "../deck.js";
import type { DeckSpec } from "../deck.js";
import type { GameRecord } from "../game.js";
import { RunDir, cardStats, cardStatsTable, decksIn, highlightReport, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { pick, rng } from "../rng.js";
import { num, parseArgs, wilson } from "./args.js";

const args = parseArgs();
const LEGEND_ALIASES: Record<string, string> = {
  vex: "gloomist",
  rengar: "pridestalker",
  leblanc: "deceiver",
  akali: "rogue-assassin",
  diana: "scorn-of-the-moon",
  teemo: "swift-scout",
  yi: "wuju-bladesman",
  masteryi: "wuju-bladesman",
  kennen: "heart-of-the-tempest",
};
const legendArg = (args.legend ?? "akali").toLowerCase();
const legendId = LEGEND_ALIASES[legendArg] ?? legendArg;
if (!legends().some((l) => l.id === legendId)) {
  throw new Error(`unknown legend '${legendArg}'. Options: ${Object.keys(LEGEND_ALIASES).join(", ")} or ${legends().map((l) => l.id).join(", ")}`);
}
const legend = card(legendId);
const popSize = num(args.pop, 16);
const gens = num(args.gens, 15);
const gamesPerOpp = num(args.games, 6);
const elites = num(args.elites, Math.max(2, Math.floor(popSize / 4)));
const agents = (args.agents ?? "greedy:temp=0.02").split(",");
const agentPair: [string, string] = [agents[0]!, agents[1] ?? agents[0]!];
const r = rng(num(args.seed, 7));
const run = new RunDir("evolve", args.name ?? `evolve-${legendArg}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`);

// The field: stock lists (any legend) plus anything evolved before.
const opponents: DeckSpec[] = (args.opponents ?? "stock,decks/evolved")
  .split(",")
  .flatMap((ref) => {
    if (ref === "stock") return stockDecks();
    if (existsSync(ref) && statSync(ref).isDirectory()) return decksIn(ref);
    if (!existsSync(ref) && ref.includes("/")) return [];
    return [resolveDeck(ref)];
  });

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

let nextId = 0;
const newId = () => `d${(nextId++).toString().padStart(4, "0")}`;

function individual(spec: DeckSpec, origin: string, born: number, parent?: string): Individual {
  const id = newId();
  return { id, spec: { ...spec, name: `${legend.name} ${id}` }, origin, born, wins: 0, games: 0, perOpp: {}, ...(parent ? { parent } : {}) };
}

// Seed population: the stock list for this legend (if any), its mutants, and randoms.
const stock = stockDecks().find((d) => d.legend === legendId);
const population: Individual[] = [];
const seen = new Set<string>();
const admit = (ind: Individual): boolean => {
  const errors = validateSpec(ind.spec);
  if (errors.length > 0) return false;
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
let guard = 0;
while (population.length < popSize && guard++ < 500) admit(individual(randomDeck(r, legendId), "random", 0));

const fitness = (x: Individual): number => (x.wins + 1) / (x.games + 2);
const lower = (x: Individual): number => wilson(x.wins, x.games)[0];

console.log(
  `Evolving ${legend.name} [${(legend.domains ?? []).join("/")}]: pop ${popSize}, ${gens} generations, ` +
    `${opponents.length} opponents x ${gamesPerOpp} games, ${agentPair.join(" vs ")} -> ${run.path}`,
);

const pool = new GamePool();
let seedBase = num(args.seed, 7) * 1_000_003;
const history: { gen: number; best: string; bestRate: number; meanRate: number; stockRate?: number }[] = [];
const edits: { detail: string; delta: number; kind: string }[] = [];
const all = new Map<string, Individual>();

for (let gen = 1; gen <= gens; gen += 1) {
  const t0 = Date.now();
  // Common random numbers: this generation's seeds are shared by every candidate.
  const seeds = Array.from({ length: gamesPerOpp }, (_, g) => seedBase + g);
  seedBase += gamesPerOpp;
  const tasks: { ind: Individual; opp: DeckSpec; task: GameTask; mySeat: 0 | 1 }[] = [];
  for (const ind of population) {
    all.set(ind.id, ind);
    for (const opp of opponents) {
      seeds.forEach((seed, g) => {
        const mySeat = (g % 2) as 0 | 1;
        tasks.push({
          ind,
          opp,
          mySeat,
          task: { seed, decks: mySeat === 0 ? [ind.spec, opp] : [opp, ind.spec], agents: agentPair, keep: "summary" },
        });
      });
    }
  }
  const results = await pool.playAll(tasks.map((t) => t.task));
  results.forEach((res, i) => {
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
  console.log(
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
const finalGames = num(args.final, Math.max(20, gamesPerOpp * 3));
const finalTasks: { ind: Individual; task: GameTask; mySeat: 0 | 1 }[] = [];
for (const ind of finalists) {
  for (const opp of opponents) {
    for (let g = 0; g < finalGames; g += 1) {
      const mySeat = (g % 2) as 0 | 1;
      finalTasks.push({
        ind,
        mySeat,
        task: { seed: 900_000_000 + g, decks: mySeat === 0 ? [ind.spec, opp] : [opp, ind.spec], agents: agentPair, keep: "full" },
      });
    }
  }
}
console.log(`\nFinal re-test: ${finalists.length} finalists x ${opponents.length} opponents x ${finalGames} fresh games...`);
const finalResults = await pool.playAll(finalTasks.map((t) => t.task));
await pool.close();

const finalScore = new Map<string, { w: number; n: number; games: GameRecord[] }>();
finalResults.forEach((res, i) => {
  const { ind, mySeat } = finalTasks[i]!;
  const s = finalScore.get(ind.id) ?? { w: 0, n: 0, games: [] };
  if (res.rec.winner !== null) {
    s.n += 1;
    if (res.rec.winner === mySeat) s.w += 1;
  }
  s.games.push(res.rec);
  finalScore.set(ind.id, s);
});
const ranked = finalists
  .map((ind) => ({ ind, ...finalScore.get(ind.id)! }))
  .sort((a, b) => b.w / Math.max(1, b.n) - a.w / Math.max(1, a.n));
const champ = ranked[0]!;
for (const g of champ.games) run.append("games.jsonl", g);

mkdirSync("decks/evolved", { recursive: true });
const champPath = `decks/evolved/${legendArg}-best.json`;
const champSpec = { ...champ.ind.spec, name: `${legend.name} (evolved ${new Date().toISOString().slice(0, 10)})` };
writeFileSync(champPath, JSON.stringify(champSpec, null, 2));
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
const report = [
  `# Evolution: ${legend.name}`,
  "",
  `Population ${popSize}, ${gens} generations, ${opponents.length} opponents x ${gamesPerOpp} games per generation, agents \`${agentPair.join("` vs `")}\`.`,
  "",
  "## Result",
  "",
  `Champion **${champ.ind.id}** won **${((100 * champ.w) / Math.max(1, champ.n)).toFixed(1)}%** (95% CI ${(100 * lo).toFixed(0)}–${(100 * hi).toFixed(0)}%) of ${champ.n} fresh games against the field.`,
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
  ...opponents.map((opp) => {
    let w = 0;
    let n = 0;
    champ.games.forEach((g) => {
      const seat = g.decks[0].name === champ.ind.spec.name ? 0 : 1;
      if (g.decks[1 - seat]!.name !== opp.name || g.winner === null) return;
      n += 1;
      if (g.winner === seat) w += 1;
    });
    return `- vs ${opp.name}: ${w}/${n}`;
  }),
  "",
  "## Progress",
  "",
  "| Gen | Best | Best WR | Pop mean | Stock list |",
  "|---:|---|---:|---:|---:|",
  ...history.map((h) => `| ${h.gen} | ${h.best} | ${(100 * h.bestRate).toFixed(1)}% | ${(100 * h.meanRate).toFixed(1)}% | ${h.stockRate !== undefined ? `${(100 * h.stockRate).toFixed(1)}%` : ""} |`),
  "",
  "## Edits the search liked (and didn't)",
  "",
  "Average change in win rate of a child versus its parent, for each single-card edit seen at least twice. Noisy — read it as a lead, not a verdict.",
  "",
  ...editRows.slice(0, 12).map((e) => `- ${e.k}: ${(100 * e.avg).toFixed(1)} pts (${e.n}x)`),
  "  ...",
  ...editRows.slice(-8).map((e) => `- ${e.k}: ${(100 * e.avg).toFixed(1)} pts (${e.n}x)`),
  "",
  "## Cards in the champion's games",
  "",
  cardStatsTable(cardStats(champ.games).filter((s) => champ.ind.spec.main[s.card] !== undefined), 5),
].join("\n");
run.write("report.md", report);
run.write("highlights.md", highlightReport(champ.games, 4));
console.log(`\n${report.split("## Against")[0]}`);
console.log(`Saved champion to ${champPath}. Full report: ${run.path}/report.md, highlights.md`);
