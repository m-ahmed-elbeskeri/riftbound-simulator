/** `npm run bench` — games/sec and sanity for each agent type. */
import { makeAgent } from "../agents/index.js";
import { stockDecks } from "../deck.js";
import { runGame } from "../game.js";
import { loadModel } from "../value.js";

const model = loadModel();
const decks = stockDecks();
const specs = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["random", "greedy"];
const games = Number(process.env.GAMES ?? 10);

for (const spec of specs) {
  const t0 = performance.now();
  let steps = 0;
  let unfinished = 0;
  let errors = 0;
  const wins = [0, 0];
  for (let g = 0; g < games; g += 1) {
    const a = decks[g % 5]!;
    const b = decks[(g + 1 + Math.floor(g / 5)) % 5]!;
    const rec = runGame({ seed: 1000 + g, decks: [a, b], agents: [makeAgent(spec, model), makeAgent(spec, model)], model });
    steps += rec.steps;
    if (rec.error) {
      errors += 1;
      console.log("  error:", rec.error);
    }
    if (rec.winner === null) unfinished += 1;
    else wins[rec.winner]! += 1;
  }
  const s = (performance.now() - t0) / 1000;
  console.log(
    `${spec.padEnd(24)} ${games} games in ${s.toFixed(1)}s  (${(games / s).toFixed(2)} games/s, ${(steps / games).toFixed(0)} moves/game)  first/second seat wins ${wins.join("/")}  unfinished ${unfinished}  errors ${errors}`,
  );
}
