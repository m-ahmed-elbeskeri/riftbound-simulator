/**
 * `npm run coach -- --deck decks/evolved/akali-best.json [--opponents stock,decks/evolved]
 *                   [--budget 6000] [--climb 3] [--agents greedy:temp=0.02] [--max-candidates 200]`
 *
 * "What should I change?" (`sim/builder/coach.ts`), saved to decks/coached/ with
 * its report in runs/.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { coachDeck } from "../builder/coach.js";
import { stockDecks } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { RunDir, decksIn, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import { num, parseArgs } from "./args.js";

const args = parseArgs();
const start = resolveDeck(args.deck ?? "akali");
const agents = (args.agents ?? "greedy:temp=0.02").split(",");
const run = new RunDir("coach", args.name);
const opponents: DeckSpec[] = (args.opponents ?? "stock,decks/evolved").split(",").flatMap((ref) => {
  if (ref === "stock") return stockDecks();
  if (existsSync(ref) && statSync(ref).isDirectory()) return decksIn(ref);
  if (!existsSync(ref) && ref.includes("/")) return [];
  return [resolveDeck(ref)];
});

const pool = new GamePool();
const result = await coachDeck(
  {
    deck: start,
    opponents,
    agents: [agents[0]!, agents[1] ?? agents[0]!],
    run,
    pool,
    budget: num(args.budget, 6000),
    climbs: num(args.climb, 1),
    confirmGames: num(args.confirm, 24),
    seed: num(args.seed, 4242),
    ...(args["max-candidates"] !== undefined ? { maxCandidates: num(args["max-candidates"], 0) } : {}),
  },
  { log: (line) => console.log(line) },
);
await pool.close();

mkdirSync("decks/coached", { recursive: true });
const out = `decks/coached/${start.legend}-coached.json`;
writeFileSync(out, JSON.stringify(result.improved, null, 2));
console.log(`\n${result.report.split("\n").slice(0, 12).join("\n")}\nWrote ${run.path}/report.md and ${out}`);
