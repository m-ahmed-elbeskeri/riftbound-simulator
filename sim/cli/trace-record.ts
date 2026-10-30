/**
 * Record one game as a referee trace (plan A1; format in port/REFEREE.md).
 *
 *   npx tsx sim/cli/trace-record.ts --seed 7 --decks yi,vex --agents random,greedy --out runs/traces/g7.jsonl
 *
 * `--decks` takes anything `resolveDeck` does (yi, vex, kennen, irelia, a
 * .json path), or `random` / `random:<legend id>` for a random legal deck
 * drawn from the seed. `--every N` snapshots the full state every N steps
 * (default 25); `--max` caps the decisions (default 4000).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { makeAgent } from "../agents/index.js";
import { parseArgs, num } from "./args.js";
import { deckFor, oracleId } from "../referee/cli-common.js";
import { recordTrace } from "../referee/trace.js";
import type { TraceLine } from "../referee/trace.js";
import { loadModel } from "../value.js";

const args = parseArgs();
const seed = num(args.seed, 1);
const [d0 = "yi", d1 = "vex"] = (args.decks ?? "yi,vex").split(",");
const [a0 = "random", a1 = "random"] = (args.agents ?? "random,random").split(",");
const out = args.out ?? `runs/traces/seed-${seed}.jsonl`;
const model = loadModel();

const lines: string[] = [];
const end = recordTrace({
  seed,
  decks: [deckFor(d0, seed, 0), deckFor(d1, seed, 1)],
  agents: [makeAgent(a0, model), makeAgent(a1, model)],
  agentSpecs: [a0, a1],
  maxSteps: num(args.max, 4000),
  snapshotEvery: num(args.every, 25),
  ...(oracleId() !== undefined ? { oracle: oracleId()! } : {}),
  write: (line: TraceLine) => lines.push(JSON.stringify(line)),
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${lines.join("\n")}\n`);
console.log(`${out}: ${end.steps} steps, ${end.reason}${end.winner !== null ? ` (${end.winner} won ${end.points.join("-")})` : ""}${end.error !== undefined ? `: ${end.error}` : ""}, final ${end.h}`);
