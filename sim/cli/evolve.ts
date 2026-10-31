/**
 * `npm run evolve -- --legend akali [--pop 16] [--gens 15] [--games 6]
 *                    [--opponents stock,decks/evolved] [--agents greedy:temp=0.02]`
 *
 * A genetic search for the best list under one Legend (`sim/builder/evolve.ts`),
 * saved to decks/evolved/ with its report in runs/.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { card, legends } from "../cards.js";
import { stockDecks } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { evolveDeck } from "../builder/evolve.js";
import { RunDir, decksIn, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import { num, parseArgs } from "./args.js";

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
const gamesPerOpp = num(args.games, 6);
const agents = (args.agents ?? "greedy:temp=0.02").split(",");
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

const pool = new GamePool();
const result = await evolveDeck(
  {
    legend: legendId,
    opponents,
    agents: [agents[0]!, agents[1] ?? agents[0]!],
    run,
    pool,
    popSize: num(args.pop, 16),
    gens: num(args.gens, 15),
    gamesPerOpp,
    ...(args.elites !== undefined ? { elites: num(args.elites, 0) } : {}),
    finalGames: num(args.final, Math.max(20, gamesPerOpp * 3)),
    seed: num(args.seed, 7),
    useStock: true,
    champName: `${legend.name} (evolved ${new Date().toISOString().slice(0, 10)})`,
  },
  { log: (line) => console.log(line) },
);
await pool.close();

mkdirSync("decks/evolved", { recursive: true });
const champPath = `decks/evolved/${legendArg}-best.json`;
writeFileSync(champPath, JSON.stringify(result.champion, null, 2));
console.log(`\n${result.report.split("## Against")[0]}`);
console.log(`Saved champion to ${champPath}. Full report: ${run.path}/report.md, highlights.md`);
