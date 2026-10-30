/**
 * A readable diff of two states: each file holds a canonical summary
 * (`rb-summary/1`, as `trace-replay.ts --dump` prints it, or as a port emits
 * it) or a raw `GameState`, which is summarised first.
 *
 *   npx tsx sim/cli/summary-diff.ts ts-step40.json rust-step40.json [--limit 200]
 */
import { readFileSync } from "node:fs";
import type { GameState } from "../engine.js";
import { parseArgs, num } from "./args.js";
import { fnv64, canon } from "../../engine/referee/canon.js";
import { diffSummaries, summarize, SUMMARY_FORMAT } from "../../engine/referee/summary.js";

const args = parseArgs();
const files = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(all[i - 1] ?? "").startsWith("--"));
if (files.length !== 2) {
  console.error("usage: summary-diff.ts a.json b.json [--limit N]");
  process.exit(2);
}
const load = (path: string): Record<string, unknown> => {
  const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  return value.format === SUMMARY_FORMAT ? value : summarize(value as unknown as GameState);
};
const [a, b] = files.map(load) as [Record<string, unknown>, Record<string, unknown>];
console.log(`${files[0]}: ${fnv64(canon(a))}`);
console.log(`${files[1]}: ${fnv64(canon(b))}`);
const lines = diffSummaries(a, b, num(args.limit, 200));
console.log(lines.length === 0 ? "identical" : lines.join("\n"));
