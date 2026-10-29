/**
 * `npm run ladder -- --agents "random,greedy@models/baseline.json,greedy,mcts:ms=800" [--games 40] [--decks ...]`
 * `npm run ladder -- --agents "random|greedy|gumbel:ms=1000,sims=40" --neighbours 1` (tiers: adjacent pairs only)
 *
 * Round-robin between agents on paired deals (same seed and decks, seats
 * swapped), then Elo ratings from all the results at once (Bradley–Terry,
 * anchored so the first agent is 1000). One number per bot, on one scale.
 */
import { existsSync, statSync } from "node:fs";
import { stockDecks } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { RunDir, decksIn, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { rng } from "../rng.js";
import { num, parseArgs, wilson } from "./args.js";
import { say, setTitle, tracker } from "./status.js";

const args = parseArgs();
// Agent specs can hold commas themselves ("gumbel:ms=2200,sims=96"), so a
// list containing "|" is split on that instead.
const agentList = args.agents ?? "random,greedy@models/baseline.json,greedy";
const agents = agentList.split(agentList.includes("|") ? "|" : ",");
// --neighbours 1: only adjacent pairs (a ladder of tiers), not a round robin.
const neighboursOnly = num(args.neighbours, 0) > 0;
const games = num(args.games, 40);
const decks: DeckSpec[] = (args.decks ?? "stock,decks/evolved").split(",").flatMap((ref) => {
  if (ref === "stock") return stockDecks();
  if (existsSync(ref) && statSync(ref).isDirectory()) return decksIn(ref);
  return [resolveDeck(ref)];
});
const run = new RunDir("ladder", args.name);
const r = rng(num(args.seed, 777));

const tasks: { task: GameTask; a: number; b: number; aSeat: 0 | 1 }[] = [];
let seed = num(args.seed, 777) * 1000;
for (let a = 0; a < agents.length; a += 1) {
  for (let b = a + 1; b < (neighboursOnly ? Math.min(a + 2, agents.length) : agents.length); b += 1) {
    for (let g = 0; g < games; g += 2) {
      const s = seed++;
      // Each side's deck drawn on its own: mirrors and cross-matchups alike.
      const pair: [DeckSpec, DeckSpec] = [decks[Math.floor(r() * decks.length)]!, decks[Math.floor(r() * decks.length)]!];
      tasks.push({ a, b, aSeat: 0, task: { seed: s, decks: pair, agents: [agents[a]!, agents[b]!], keep: "summary" } });
      tasks.push({ a, b, aSeat: 1, task: { seed: s, decks: pair, agents: [agents[b]!, agents[a]!], keep: "summary" } });
    }
  }
}

console.log(`Ladder: ${agents.length} agents, ${tasks.length} games. Log: ${run.path}`);
const pool = new GamePool();
const t0 = Date.now();
const bar = tracker("Ladder", tasks.length);
const results = await pool.playAll(tasks.map((t) => t.task), (_, d) => {
  bar.draw(d);
  setTitle(`Tier ladder: ${d}/${tasks.length} games`);
});
bar.draw(tasks.length, "", true);
say();
await pool.close();

const W = agents.map(() => agents.map(() => 0));
const N = agents.map(() => agents.map(() => 0));
results.forEach((res, i) => {
  const { a, b, aSeat } = tasks[i]!;
  if (res.rec.winner === null) return;
  N[a]![b]! += 1;
  N[b]![a]! += 1;
  if (res.rec.winner === aSeat) W[a]![b]! += 1;
  else W[b]![a]! += 1;
});

// Bradley–Terry by minorisation–maximisation, with a light prior (one virtual
// draw against an average opponent) so a clean sweep doesn't run off to infinity.
const k = agents.length;
let p = new Array(k).fill(1);
for (let iter = 0; iter < 500; iter += 1) {
  const next = p.map((pi, i) => {
    let wins = 0.5;
    let denom = 1 / (pi + 1);
    for (let j = 0; j < k; j += 1) {
      if (i === j || N[i]![j] === 0) continue;
      wins += W[i]![j]!;
      denom += N[i]![j]! / (pi + p[j]!);
    }
    return wins / denom;
  });
  const g = Math.exp(next.reduce((s, x) => s + Math.log(x), 0) / k);
  p = next.map((x) => x / g);
}
const elo = p.map((x) => 400 * Math.log10(x));
const shift = 1000 - elo[0]!;
const ratings = agents.map((a, i) => ({ agent: a, elo: Math.round(elo[i]! + shift) })).sort((x, y) => y.elo - x.elo);

const lines = [
  `# Ladder: ${new Date().toISOString()}`,
  "",
  `${tasks.length} games, ${games} per pairing on paired deals. Elo anchored: \`${agents[0]}\` = 1000.`,
  "",
  "| Agent | Elo |",
  "|---|---:|",
  ...ratings.map((x) => `| \`${x.agent}\` | ${x.elo} |`),
  "",
  "## Head to head (row's wins vs column)",
  "",
  `| | ${agents.map((_, i) => i + 1).join(" | ")} |`,
  `|---|${agents.map(() => "---:").join("|")}|`,
  ...agents.map((a, i) => `| ${i + 1}. \`${a}\` | ${agents.map((_, j) => (i === j ? "-" : N[i]![j] ? `${W[i]![j]}/${N[i]![j]} (${Math.round((100 * W[i]![j]!) / N[i]![j]!)}%)` : "")).join(" | ")} |`),
  "",
  ...agents.flatMap((a, i) =>
    agents.slice(i + 1).flatMap((b, jj) => {
      const j = i + 1 + jj;
      if (!N[i]![j]) return [];
      const [lo, hi] = wilson(W[i]![j]!, N[i]![j]!);
      return [`- \`${a}\` vs \`${b}\`: ${W[i]![j]}/${N[i]![j]} (95% CI ${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)}%)`];
    }),
  ),
];
run.write("report.md", lines.join("\n"));
console.log(lines.join("\n"));
