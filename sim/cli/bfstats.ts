/**
 * `npm run bfstats -- [--decks yi,vex,kennen] [--games 20] [--agent greedy]`
 *
 * How each battlefield does for each deck against each legend, for the bot's
 * battlefield choice (sim/battlefields.ts). Every pair of decks (mirrors
 * included) plays every pairing of their battlefields, both seats, and the
 * results are added into models/battlefields.json.
 */
import type { DeckSpec } from "../deck.js";
import { loadBfTable, saveBfTable } from "../battlefields.js";
import { RunDir, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { num, parseArgs, progress } from "./args.js";

const args = parseArgs();
const decks: DeckSpec[] = (args.decks ?? "yi,vex,kennen").split(",").flatMap((ref) => {
  try {
    return [resolveDeck(ref)];
  } catch {
    console.log(`skipping ${ref}: not a known deck`);
    return [];
  }
});
const games = num(args.games, 20);
const agent = args.agent ?? "greedy";
const run = new RunDir("bfstats", args.name);

const tasks: GameTask[] = [];
let seed = num(args.seed, 55_000);
for (const a of decks) {
  for (const b of decks) {
    for (const bfA of a.battlefields) {
      for (const bfB of b.battlefields) {
        for (let g = 0; g < games; g += 2) {
          const s = seed++;
          tasks.push({ seed: s, decks: [a, b], agents: [agent, agent], keep: "summary", picks: [bfA, bfB] });
          tasks.push({ seed: s, decks: [b, a], agents: [agent, agent], keep: "summary", picks: [bfB, bfA] });
        }
      }
    }
  }
}

console.log(`Battlefield stats: ${decks.map((d) => d.name).join(", ")}; ${tasks.length} games with ${agent} -> ${run.path}`);
const pool = new GamePool();
const t0 = Date.now();
const results = await pool.playAll(tasks, (_, d) => progress(d, tasks.length, `${((Date.now() - t0) / 1000).toFixed(0)}s`));
await pool.close();

const table = loadBfTable();
for (const res of results) {
  const { decks: [d0, d1], picks } = res.task;
  const winner = res.rec.winner;
  if (winner === null || picks === undefined) continue;
  for (const seat of [0, 1] as const) {
    const me = seat === 0 ? d0 : d1;
    const opp = seat === 0 ? d1 : d0;
    const bf = picks[seat]!;
    const cell = (((table[me.legend] ??= {})[opp.legend] ??= {})[bf] ??= { w: 0, n: 0 });
    cell.n += 1;
    if (winner === seat) cell.w += 1;
  }
}
saveBfTable(table);

const lines = ["# Battlefield stats", ""];
for (const [legend, byOpp] of Object.entries(table)) {
  for (const [opp, byBf] of Object.entries(byOpp)) {
    lines.push(`## ${legend} vs ${opp}`, "", "| Battlefield | Won | Played | Rate |", "|---|---:|---:|---:|");
    for (const [bf, s] of Object.entries(byBf).sort((x, y) => y[1].w / y[1].n - x[1].w / x[1].n)) {
      lines.push(`| ${bf} | ${s.w} | ${s.n} | ${((100 * s.w) / Math.max(1, s.n)).toFixed(0)}% |`);
    }
    lines.push("");
  }
}
run.write("report.md", lines.join("\n"));
console.log(`Saved models/battlefields.json. Report: ${run.path}/report.md`);
