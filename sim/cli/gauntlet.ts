/**
 * `npm run gauntlet -- [--decks vex,rengar,decks/my.json,decks/] [--games 20]
 *                      [--agents greedy:temp=0.02] [--name label]`
 *
 * Round-robin between decks, both seat orders, in parallel. Writes a win-rate
 * matrix, card stats, highlight play-by-plays and every game to runs/<name>/.
 */
import { statSync } from "node:fs";
import { describe } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { RunDir, cardStats, cardStatsTable, decksIn, highlightReport, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { num, parseArgs, progress, wilson } from "./args.js";

const args = parseArgs();
const refs = (args.decks ?? "vex,rengar,leblanc,akali,diana").split(",");
const decks: DeckSpec[] = refs.flatMap((r) => {
  try {
    if (statSync(r).isDirectory()) return decksIn(r);
  } catch {
    /* not a path */
  }
  return [resolveDeck(r)];
});

const games = num(args.games, 20);
const agentSpecs = (args.agents ?? "greedy:temp=0.02").split(",");
const agents: [string, string] = [agentSpecs[0]!, agentSpecs[1] ?? agentSpecs[0]!];
const run = new RunDir("gauntlet", args.name);

const tasks: GameTask[] = [];
let seed = num(args.seed, 1);
for (let i = 0; i < decks.length; i += 1) {
  for (let j = i + 1; j < decks.length; j += 1) {
    for (let g = 0; g < games; g += 1) {
      // Alternate who goes first: seat 0 takes the first turn.
      const flip = g % 2 === 1;
      tasks.push({
        seed: seed++,
        decks: flip ? [decks[j]!, decks[i]!] : [decks[i]!, decks[j]!],
        agents,
        keep: "full",
      });
    }
  }
}

console.log(`Gauntlet: ${decks.length} decks, ${tasks.length} games, agents ${agents.join(" vs ")} -> ${run.path}`);
const pool = new GamePool();
const t0 = Date.now();
const results = await pool.playAll(tasks, (r, done) => {
  run.append("games.jsonl", r.rec);
  progress(done, tasks.length, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
});
await pool.close();

// Matrix: row deck's win rate against column deck.
const name = (d: DeckSpec) => d.name;
const idx = new Map(decks.map((d, i) => [JSON.stringify(d), i]));
const W = decks.map(() => decks.map(() => 0));
const N = decks.map(() => decks.map(() => 0));
let firstSeatWins = 0;
let decided = 0;
let errors = 0;
for (const { rec } of results) {
  if (rec.error !== undefined) errors += 1;
  if (rec.winner === null) continue;
  decided += 1;
  if (rec.winner === 0) firstSeatWins += 1;
  const a = idx.get(JSON.stringify(rec.decks[0]))!;
  const b = idx.get(JSON.stringify(rec.decks[1]))!;
  N[a]![b]! += 1;
  N[b]![a]! += 1;
  if (rec.winner === 0) W[a]![b]! += 1;
  else W[b]![a]! += 1;
}

const lines: string[] = [
  `# Gauntlet — ${new Date().toISOString()}`,
  "",
  `${tasks.length} games (${games} per pairing, seats alternated), agents \`${agents.join("` vs `")}\`. ` +
    `First player won ${((100 * firstSeatWins) / Math.max(1, decided)).toFixed(1)}%. Unfinished ${tasks.length - decided}, errors ${errors}.`,
  "",
  "## Overall",
  "",
  "| Deck | W-L | Win rate | 95% CI |",
  "|---|---|---:|---|",
];
const overall = decks
  .map((d, i) => {
    const w = W[i]!.reduce((a, b) => a + b, 0);
    const n = N[i]!.reduce((a, b) => a + b, 0);
    return { d, w, n };
  })
  .sort((a, b) => b.w / Math.max(1, b.n) - a.w / Math.max(1, a.n));
for (const { d, w, n } of overall) {
  const [lo, hi] = wilson(w, n);
  lines.push(`| ${name(d)} | ${w}-${n - w} | ${((100 * w) / Math.max(1, n)).toFixed(1)}% | ${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}% |`);
}
lines.push("", "## Matchups (row's win rate vs column)", "", `| | ${decks.map((d, i) => `${i + 1}`).join(" | ")} |`, `|---|${decks.map(() => "---:").join("|")}|`);
decks.forEach((d, i) => {
  lines.push(
    `| ${i + 1}. ${name(d)} | ${decks.map((_, j) => (i === j ? "—" : N[i]![j] ? `${Math.round((100 * W[i]![j]!) / N[i]![j]!)}%` : "")).join(" | ")} |`,
  );
});
const games_ = results.map((r) => r.rec);
lines.push("", "## Cards", "", "Impact = win rate when the card got played minus win rate in its deck's games when it didn't.", "", cardStatsTable(cardStats(games_), Math.min(20, games)));
lines.push("", "## Deck lists", "", ...decks.map((d) => "```\n" + describe(d) + "\n```"));
run.write("report.md", lines.join("\n"));
run.write("highlights.md", highlightReport(games_, 5));

console.log(lines.slice(0, 12 + decks.length).join("\n"));
console.log(`\nWrote ${run.path}/report.md, highlights.md, games.jsonl`);
