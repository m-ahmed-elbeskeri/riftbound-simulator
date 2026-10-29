/**
 * `npm run play -- --a vex --b decks/evolved/akali-best.json
 *                 [--agents mcts:iters=48,greedy] [--seed 3] [--out game.md]`
 *
 * One game, told move by move — with each mover's estimated win chance before
 * and after, so the decisions that mattered stand out.
 */
import { writeFileSync } from "node:fs";
import { makeAgent } from "../agents/index.js";
import { narrate, runGame } from "../game.js";
import { resolveDeck } from "../logs.js";
import { loadModel } from "../value.js";
import { num, parseArgs } from "./args.js";

const args = parseArgs();
const a = resolveDeck(args.a ?? "vex");
const b = resolveDeck(args.b ?? "rengar");
const specs = (args.agents ?? "greedy").split(",");
const model = loadModel();
const rec = runGame({
  seed: num(args.seed, Math.floor(Math.random() * 1e9)),
  decks: [a, b],
  agents: [makeAgent(specs[0]!, model), makeAgent(specs[1] ?? specs[0]!, model)],
  model,
  recordMoves: true,
});
const text = narrate(rec);
if (args.out !== undefined) {
  writeFileSync(args.out, text);
  writeFileSync(args.out.replace(/\.\w+$/, "") + ".json", JSON.stringify(rec));
  console.log(`Wrote ${args.out} (and the replayable record as .json). ${rec.winner === null ? "No winner" : `Winner: ${rec.decks[rec.winner].name}`} ${rec.points.join("-")}`);
} else {
  console.log(text);
}
