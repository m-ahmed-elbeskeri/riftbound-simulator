/**
 * Replay referee traces on the TypeScript engine and report the first
 * mismatch in each (plan A1; format in port/REFEREE.md).
 *
 *   npx tsx sim/cli/trace-replay.ts runs/traces/*.jsonl [--mode setup|json|both]
 *   npx tsx sim/cli/trace-replay.ts trace.jsonl --dump 40 > step40.json
 *
 * `--mode setup` (default) deals the game again from the seed and decks;
 * `json` starts from the recorded state; `both` does each. `--dump K` prints
 * the canonical summary after step K (-1: the dealt state), for diffing
 * against another engine's with `summary-diff.ts`.
 */
import { readFileSync } from "node:fs";
import { applyAction } from "../engine.js";
import type { GameState } from "../engine.js";
import { parseArgs } from "./args.js";
import { canon } from "../../engine/referee/canon.js";
import { summarize } from "../../engine/referee/summary.js";
import { readTrace, replayTrace } from "../referee/trace.js";
import type { TraceLine } from "../referee/trace.js";

const args = parseArgs();
const files = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(all[i - 1] ?? "").startsWith("--"));
const modes: ("setup" | "json")[] = args.mode === "both" ? ["setup", "json"] : [args.mode === "json" ? "json" : "setup"];

function dump(lines: TraceLine[], k: number): GameState {
  const start = lines.find((l) => l.type === "start");
  if (start?.type !== "start") throw new Error("no start line");
  let state = JSON.parse(JSON.stringify(start.state)) as GameState;
  for (const line of lines) {
    if (line.type !== "step" || line.i > k) continue;
    for (const a of line.actions) {
      const res = applyAction(state, a);
      if (!res.ok) throw new Error(`step ${line.i}: refused (${res.reason})`);
      state = res.state;
    }
  }
  return state;
}

if (args.dump !== undefined) {
  const lines = readTrace(readFileSync(files[0]!, "utf8"));
  console.log(canon(summarize(dump(lines, Number(args.dump)))));
} else {
  let bad = 0;
  for (const file of files) {
    const lines = readTrace(readFileSync(file, "utf8"));
    for (const mode of modes) {
      const res = replayTrace(lines, mode);
      if (res.ok) {
        console.log(`ok   ${file} (${mode}): ${res.steps} steps`);
        continue;
      }
      bad += 1;
      const m = res.mismatch!;
      console.log(`FAIL ${file} (${mode}): step ${m.step}${m.action !== undefined ? ` action ${m.action}` : ""}: ${m.what}`);
      console.log(`  expected ${canon(m.expected)}`);
      console.log(`  got      ${canon(m.got)}`);
      for (const d of m.diff ?? []) console.log(`  ${d}`);
    }
  }
  if (bad > 0) process.exitCode = 1;
}
