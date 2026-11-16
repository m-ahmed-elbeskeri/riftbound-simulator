/**
 * Every list in a folder plays: a smoke test for real decks, as
 * `soak-collection.ts` is for random ones. Each list meets the next `games` lists
 * in name order, from both seats. Reports any game that throws or never finishes.
 * A list the deck rules refuse (a banned card: the pool keeps it as played, under
 * `illegal`, and plays its repaired stand-in) is left out and counted.
 *
 *   npx tsx sim/cli/soak-decks.ts [--decks decks/tournament,decks/tournament/community] [--games 2] [--agent greedy] [--seed 1]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makeAgent } from "../agents/index.js";
import { validateSpec } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { runGame } from "../game.js";
import { loadModel } from "../value.js";
import { num, parseArgs } from "./args.js";

const args = parseArgs();
const folders = (args.decks ?? "decks/tournament,decks/tournament/community,decks/tournament/pre-radiance,decks/tournament/repaired").split(",");
const games = num(args.games, 2);
const seed = num(args.seed, 1);
const agent = args.agent ?? "greedy";
const model = loadModel();

const lists: { file: string; spec: DeckSpec }[] = [];
let refused = 0;
for (const folder of folders) {
  let names: string[] = [];
  try {
    names = readdirSync(folder).filter((f) => f.endsWith(".json"));
  } catch {
    continue;
  }
  for (const name of names.sort()) {
    const spec = JSON.parse(readFileSync(join(folder, name), "utf8")) as DeckSpec;
    if (validateSpec(spec).length > 0) refused += 1;
    else lists.push({ file: join(folder, name), spec });
  }
}
console.log(`${lists.length} lists to play; ${refused} the deck rules refuse, left out`);

let played = 0;
let unfinished = 0;
let steps = 0;
const failures: string[] = [];
const neverEnded: string[] = [];
const start = Date.now();
for (let i = 0; i < lists.length; i += 1) {
  for (let g = 1; g <= games; g += 1) {
    const a = lists[i]!;
    const b = lists[(i + g) % lists.length]!;
    for (const [first, second] of [[a, b], [b, a]] as const) {
      const gameSeed = seed * 100_000 + played;
      const agents = [makeAgent(agent, model), makeAgent(agent, model)] as const;
      played += 1;
      try {
        const rec = runGame({ seed: gameSeed, decks: [first.spec, second.spec], agents: [agents[0], agents[1]], model, maxSteps: 3000 });
        steps += rec.steps ?? 0;
        if (rec.error !== undefined) failures.push(`${first.file} vs ${second.file} (seed ${gameSeed}): ${rec.error}`);
        else if (rec.winner === null || rec.winner === undefined) {
          unfinished += 1;
          neverEnded.push(`${first.file} vs ${second.file} (seed ${gameSeed})`);
        }
      } catch (error) {
        failures.push(`${first.file} vs ${second.file} (seed ${gameSeed}): ${(error as Error).stack?.split("\n").slice(0, 4).join(" | ")}`);
      }
    }
  }
}

console.log(`lists ${lists.length}, games ${played}, unfinished ${unfinished}, errors ${failures.length}, ${Math.round((Date.now() - start) / 1000)}s`);
for (const line of failures.slice(0, 30)) console.log(`error: ${line}`);
for (const line of neverEnded.slice(0, 30)) console.log(`unfinished: ${line}`);
