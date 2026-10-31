/**
 * `npm run bfstats -- [--decks yi,vex,kennen,irelia] [--games 20] [--agent greedy] [--table false]`
 *
 * How each battlefield does for each deck against each legend, for the bot's
 * battlefield choice (sim/battlefields.ts). Every pair of decks (mirrors
 * included) plays every pairing of their battlefields, both seats, and the
 * results are added into models/battlefields.json. `--table false` leaves that
 * file alone, because the bot reads it.
 *
 * The same games give the first-player win rate per matchup and battlefield pair
 * (plan B8: the baseline for the turn-order decision, with these agents and no
 * choosing). It is added into models/first-player.json, kept per agent, and
 * reported per matchup with a Wilson interval.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { DeckSpec } from "../deck.js";
import { loadBfTable, saveBfTable } from "../battlefields.js";
import { RunDir, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { num, parseArgs, progress, wilson } from "./args.js";

const args = parseArgs();
const decks: DeckSpec[] = (args.decks ?? "yi,vex,kennen,irelia").split(",").flatMap((ref) => {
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

/** agent -> first player's legend -> second player's legend -> "their battlefield|theirs" -> first player's wins / games. */
type FirstTable = Record<string, Record<string, Record<string, Record<string, { w: number; n: number }>>>>;
const FIRST_PATH = "models/first-player.json";
const firstTable: FirstTable = existsSync(FIRST_PATH) ? (JSON.parse(readFileSync(FIRST_PATH, "utf8")) as FirstTable) : {};
/** This run alone, for the report: games with no winner are left out, as in the battlefield table. */
const thisRun: FirstTable[string] = {};
let unfinished = 0;

const addFirst = (table: FirstTable[string], first: string, second: string, pair: string, won: boolean): void => {
  const cell = (((table[first] ??= {})[second] ??= {})[pair] ??= { w: 0, n: 0 });
  cell.n += 1;
  if (won) cell.w += 1;
};

const table = loadBfTable();
for (const res of results) {
  const { decks: [d0, d1], picks } = res.task;
  const winner = res.rec.winner;
  if (winner === null) unfinished += 1;
  if (winner === null || picks === undefined) continue;
  for (const seat of [0, 1] as const) {
    const me = seat === 0 ? d0 : d1;
    const opp = seat === 0 ? d1 : d0;
    const bf = picks[seat]!;
    const cell = (((table[me.legend] ??= {})[opp.legend] ??= {})[bf] ??= { w: 0, n: 0 });
    cell.n += 1;
    if (winner === seat) cell.w += 1;
  }
  // Seat 0 is the first player: `duelSetup` seats the first deck first.
  const pair = `${picks[0]}|${picks[1]}`;
  addFirst(thisRun, d0.legend, d1.legend, pair, winner === 0);
  addFirst((firstTable[agent] ??= {}), d0.legend, d1.legend, pair, winner === 0);
}
if (args.table !== "false") saveBfTable(table);
writeFileSync(FIRST_PATH, JSON.stringify(firstTable, null, 2));

const percent = (w: number, n: number): string => `${((100 * w) / Math.max(1, n)).toFixed(0)}%`;
const interval = (w: number, n: number): string => {
  const [lo, hi] = wilson(w, n);
  return `${(100 * lo).toFixed(0)}-${(100 * hi).toFixed(0)}%`;
};

const lines = ["# Battlefield stats", ""];
lines.push("## First-player win rate (this run)", "", `${agent} against itself; ${unfinished} games with no winner left out.`, "");
lines.push("| First | Second | First player won | Games | Rate | 95% interval |", "|---|---|---:|---:|---:|---|");
let allW = 0;
let allN = 0;
const summaries: { first: string; second: string; w: number; n: number; pairs: Record<string, { w: number; n: number }> }[] = [];
for (const [first, bySecond] of Object.entries(thisRun)) {
  for (const [second, pairs] of Object.entries(bySecond)) {
    const w = Object.values(pairs).reduce((a, s) => a + s.w, 0);
    const n = Object.values(pairs).reduce((a, s) => a + s.n, 0);
    summaries.push({ first, second, w, n, pairs });
    allW += w;
    allN += n;
    lines.push(`| ${first} | ${second} | ${w} | ${n} | ${percent(w, n)} | ${interval(w, n)} |`);
  }
}
lines.push(`| all | all | ${allW} | ${allN} | ${percent(allW, allN)} | ${interval(allW, allN)} |`, "");
for (const { first, second, pairs } of summaries) {
  lines.push(`### ${first} first, ${second} second`, "", "| First's battlefield | Second's battlefield | First player won | Games | Rate |", "|---|---|---:|---:|---:|");
  for (const [pair, s] of Object.entries(pairs).sort((x, y) => y[1].w / y[1].n - x[1].w / x[1].n)) {
    const [bfFirst, bfSecond] = pair.split("|");
    lines.push(`| ${bfFirst} | ${bfSecond} | ${s.w} | ${s.n} | ${percent(s.w, s.n)} |`);
  }
  lines.push("");
}
lines.push("## Win rate by battlefield (all runs)", "");
for (const [legend, byOpp] of Object.entries(table)) {
  for (const [opp, byBf] of Object.entries(byOpp)) {
    lines.push(`### ${legend} vs ${opp}`, "", "| Battlefield | Won | Played | Rate |", "|---|---:|---:|---:|");
    for (const [bf, s] of Object.entries(byBf).sort((x, y) => y[1].w / y[1].n - x[1].w / x[1].n)) {
      lines.push(`| ${bf} | ${s.w} | ${s.n} | ${percent(s.w, s.n)} |`);
    }
    lines.push("");
  }
}
run.write("report.md", lines.join("\n"));
run.write("first-player.json", JSON.stringify({ agent, games, unfinished, table: thisRun }, null, 2));
for (const { first, second, w, n } of summaries) console.log(`  ${first} first, ${second} second: ${percent(w, n)} of ${n} (${interval(w, n)})`);
console.log(`  all: ${percent(allW, allN)} of ${allN} (${interval(allW, allN)}); ${unfinished} with no winner`);
console.log(`${args.table !== "false" ? "Saved models/battlefields.json and" : "Saved"} ${FIRST_PATH}. Report: ${run.path}/report.md`);
