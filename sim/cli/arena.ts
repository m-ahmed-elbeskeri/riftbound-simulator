/**
 * `npm run arena -- --a mcts:iters=32 --b greedy [--games 40] [--decks vex,rengar,...]`
 *
 * Agent A vs agent B: same deck pairs and seeds both ways round, so neither
 * deck strength nor going first favours either side. Games are kept in full,
 * so the viewer can replay them.
 */
import { stockDecks } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { RunDir, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { num, parseArgs, progress, wilson } from "./args.js";

const args = parseArgs();
const A = args.a ?? "greedy";
const B = args.b ?? "random";
const games = num(args.games, 40);
const decks: DeckSpec[] = args.decks ? args.decks.split(",").map(resolveDeck) : stockDecks();
const run = new RunDir("arena", args.name);

const tasks: { task: GameTask; aSeat: 0 | 1 }[] = [];
let seed = num(args.seed, 31_000);
for (let g = 0; g < games; g += 2) {
  const d1 = decks[g % decks.length]!;
  const d2 = decks[(g + 1 + Math.floor(g / decks.length)) % decks.length]!;
  const s = seed++;
  // The same seed and decks twice, with the agents swapped.
  tasks.push({ aSeat: 0, task: { seed: s, decks: [d1, d2], agents: [A, B], keep: "full" } });
  tasks.push({ aSeat: 1, task: { seed: s, decks: [d1, d2], agents: [B, A], keep: "full" } });
}

console.log(`Arena: ${A} vs ${B}, ${tasks.length} games -> ${run.path}`);
const pool = new GamePool();
const t0 = Date.now();
const results = await pool.playAll(tasks.map((t) => t.task), (r, d) => {
  run.append("games.jsonl", r.rec);
  progress(d, tasks.length, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
});
await pool.close();

let w = 0;
let n = 0;
results.forEach((r, i) => {
  if (r.rec.winner === null) return;
  n += 1;
  if (r.rec.winner === tasks[i]!.aSeat) w += 1;
});
const [lo, hi] = wilson(w, n);
const line = `${A} beat ${B} in ${w}/${n} games (${((100 * w) / Math.max(1, n)).toFixed(1)}%, 95% CI ${(100 * lo).toFixed(0)}–${(100 * hi).toFixed(0)}%), ${((Date.now() - t0) / 1000).toFixed(0)}s`;
run.write("report.md", `# Arena\n\n${line}\n`);
console.log(line);
