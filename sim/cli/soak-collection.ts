/**
 * Soak the whole card pool: random legal decks for every Legend, played out
 * by fast agents, reporting any game that throws or never finishes. A smoke
 * test for the collection, not a strength test.
 *
 *   npx tsx sim/cli/soak-collection.ts [gamesPerLegend=4] [seed=1]
 */
import { makeAgent } from "../agents/index.js";
import { legends } from "../cards.js";
import { randomDeck } from "../deck.js";
import { runGame } from "../game.js";
import { rng } from "../rng.js";
import { loadModel } from "../value.js";

const perLegend = Number(process.argv[2] ?? 4);
const seed = Number(process.argv[3] ?? 1);
const model = loadModel();
const r = rng(seed);
const all = legends();
let played = 0;
let unfinished = 0;
const failures: string[] = [];

for (const legend of all) {
  for (let g = 0; g < perLegend; g += 1) {
    const other = all[Math.floor(r() * all.length)]!;
    const decks = [randomDeck(r, legend.id), randomDeck(r, other.id)] as const;
    const gameSeed = seed * 100_000 + played;
    const agents = [makeAgent(g % 2 === 0 ? "random" : "greedy", model), makeAgent("random", model)] as const;
    try {
      const rec = runGame({ seed: gameSeed, decks: [decks[0], decks[1]], agents: [agents[0], agents[1]], model, maxSteps: 3000 });
      // `runGame` catches an engine throw into `rec.error`: that is a crash,
      // not a game that ran out of steps.
      if (rec.error !== undefined) failures.push(`${legend.name} vs ${other.name} (seed ${gameSeed}): ${rec.error}`);
      else if (rec.winner === null || rec.winner === undefined) unfinished += 1;
    } catch (error) {
      failures.push(`${legend.name} vs ${other.name} (seed ${gameSeed}): ${(error as Error).stack?.split("\n").slice(0, 4).join(" | ")}`);
    }
    played += 1;
  }
}

console.log(`games ${played}, unfinished ${unfinished}, errors ${failures.length}`);
for (const line of failures.slice(0, 20)) console.log(line);
