/**
 * The referee's self-check (plan A1): record games as traces, write them to
 * text, read them back and replay them, from the seed and from the recorded
 * JSON, and count the games that replay identically.
 *
 *   npx tsx sim/cli/trace-check.ts --games 40 --from 0 [--seed 1000] [--out runs/traces/check] [--keep]
 *
 * Game g (seed `seed + g`) cycles through three kinds: proper decks with
 * random agents, proper decks with greedy agents, and random legal decks for
 * random Legends with one greedy and one random agent. `--from` lets several
 * processes split one run; each writes `report-<from>.json` to `--out`.
 * Traces are kept only for failures unless `--keep` is given.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeAgent } from "../agents/index.js";
import { PROPER_DECKS } from "../logs.js";
import { canon, CANON_STATS } from "../../engine/referee/canon.js";
import { deckFor, oracleId } from "../referee/cli-common.js";
import { readTrace, recordTrace, replayTrace } from "../referee/trace.js";
import type { TraceLine } from "../referee/trace.js";
import { loadModel } from "../value.js";
import { parseArgs, num } from "./args.js";

const args = parseArgs();
const games = num(args.games, 30);
const from = num(args.from, 0);
const base = num(args.seed, 1000);
const out = args.out ?? "runs/traces/check";
const keep = args.keep === "true";
const model = loadModel();
mkdirSync(out, { recursive: true });

interface Row {
  game: number;
  seed: number;
  decks: [string, string];
  agents: [string, string];
  steps: number;
  reason: string;
  error?: string;
  setup: string;
  json: string;
  ms: number;
}

const rows: Row[] = [];
for (let g = from; g < from + games; g += 1) {
  const t0 = performance.now();
  const seed = base + g;
  const kind = g % 3;
  const proper = (k: number): string => PROPER_DECKS[k % PROPER_DECKS.length]!;
  const deckRefs: [string, string] = kind === 2 ? ["random", "random"] : [proper(g), proper(Math.floor(g / 4) + kind)];
  const agentSpecs: [string, string] = kind === 0 ? ["random", "random"] : kind === 1 ? ["greedy", "greedy"] : g % 2 === 0 ? ["greedy", "random"] : ["random", "greedy"];
  const decks: [ReturnType<typeof deckFor>, ReturnType<typeof deckFor>] = [deckFor(deckRefs[0], seed, 0), deckFor(deckRefs[1], seed, 1)];
  const text: string[] = [];
  const end = recordTrace({
    seed,
    decks,
    agents: [makeAgent(agentSpecs[0], model), makeAgent(agentSpecs[1], model)],
    agentSpecs,
    ...(oracleId() !== undefined ? { oracle: oracleId()! } : {}),
    write: (line: TraceLine) => text.push(JSON.stringify(line)),
  });
  const body = `${text.join("\n")}\n`;
  const lines = readTrace(body);
  const verdict = (mode: "setup" | "json"): string => {
    const res = replayTrace(lines, mode);
    if (res.ok) return "ok";
    const m = res.mismatch!;
    return `step ${m.step}${m.action !== undefined ? `.${m.action}` : ""} ${m.what}: expected ${canon(m.expected).slice(0, 80)} got ${canon(m.got).slice(0, 80)}${(m.diff ?? []).length > 0 ? ` | ${(m.diff ?? []).slice(0, 5).join(" | ")}` : ""}`;
  };
  const setup = verdict("setup");
  const json = verdict("json");
  const row: Row = {
    game: g,
    seed,
    decks: [decks[0].legend, decks[1].legend],
    agents: agentSpecs,
    steps: end.steps,
    reason: end.reason,
    ...(end.error !== undefined ? { error: end.error } : {}),
    setup,
    json,
    ms: Math.round(performance.now() - t0),
  };
  rows.push(row);
  if (keep || setup !== "ok" || json !== "ok") writeFileSync(join(out, `game-${g}.jsonl`), body);
  console.log(`${setup === "ok" && json === "ok" ? "ok  " : "FAIL"} game ${g} seed ${seed} ${row.decks.join(" v ")} ${agentSpecs.join("/")}: ${end.steps} steps, ${end.reason}${setup !== "ok" ? ` | setup: ${setup}` : ""}${json !== "ok" ? ` | json: ${json}` : ""} (${(row.ms / 1000).toFixed(1)}s)`);
}

const passed = rows.filter((r) => r.setup === "ok" && r.json === "ok").length;
const report = {
  games: rows.length,
  passed,
  steps: rows.reduce((a, r) => a + r.steps, 0),
  reasons: rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.reason]: (acc[r.reason] ?? 0) + 1 }), {}),
  canonStats: CANON_STATS,
  oracle: oracleId() ?? null,
  rows,
};
writeFileSync(join(out, `report-${from}.json`), JSON.stringify(report, null, 1));
console.log(`${passed}/${rows.length} games replayed identically (${report.steps} steps); canon: ${JSON.stringify(CANON_STATS)}`);
if (passed !== rows.length) process.exitCode = 1;
