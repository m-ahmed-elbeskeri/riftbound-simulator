/**
 * Replay exported golden scenarios on the TypeScript engine (plan A1, item 4;
 * format in port/GOLDEN.md) and say how many tests export cleanly and why
 * the rest don't. This is what the Rust harness will do, run here first so
 * the format is proven on the engine it came from.
 *
 *   npx tsx sim/cli/golden-verify.ts [port/golden] [--report port/golden/verify-report.json] [--show 20]
 *
 * A scenario is clean when, starting from its state parsed from JSON, every
 * action gets the same verdict (the same state hash and event hash, or the
 * same refusal, or the same error), every legal-action question the same
 * answer, and the last state the recorded final hash.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyAction, legalActions } from "../engine.js";
import type { Action, GameState, PlayerId } from "../engine.js";
import { parseArgs, num } from "./args.js";
import { hashOf } from "../../engine/referee/canon.js";
import { actionsDetail, brief } from "../referee/legal.js";
import { diffSummaries, stateHash, summarize } from "../../engine/referee/summary.js";

interface Step {
  action?: Action;
  ok?: boolean;
  h?: string;
  ev?: string;
  reason?: string;
  throws?: string;
  legal?: PlayerId;
  n?: number;
  o?: string;
}

interface Scenario {
  initial: string;
  steps: Step[];
  finalHash: string;
  final: unknown;
  tags: { modules: number[] };
  recorderError?: string;
}

interface TestLine {
  type: "test";
  file: string;
  name: string;
  applyCalls: number;
  legalCalls: number;
  /** Other engine functions the test called itself, by `module.function`. */
  calls?: Record<string, number>;
  scenarios: Scenario[];
}

/**
 * Functions a test calls to build its board rather than to test something:
 * card and ability builders, the mode table, deck stamping. Left out when
 * saying what a test without scenarios exercises.
 */
const SETUP = /^(builders\.|modes-of-play\.|decks\/|deck\.copies$|deck\.instantiate$)/;

/** What a test that records no scenario exercises: the engine module it calls most, setup aside. */
function subjectOf(test: TestLine): string {
  const calls = Object.entries(test.calls ?? {}).filter(([key]) => !SETUP.test(key));
  if (calls.length === 0) return Object.keys(test.calls ?? {}).length === 0 ? "(no engine call)" : "(setup only)";
  const byModule = new Map<string, number>();
  for (const [key, n] of calls) byModule.set(key.split(".")[0]!, (byModule.get(key.split(".")[0]!) ?? 0) + n);
  return [...byModule.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0];
}

const args = parseArgs();
const dir = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !(all[i - 1] ?? "").startsWith("--")) ?? "port/golden";
const show = num(args.show, 15);

/** Replays one scenario; undefined when clean, else what differed first. */
function verify(states: Map<string, string>, scenario: Scenario): { what: string; detail: string } | undefined {
  if (scenario.recorderError !== undefined) return { what: "recorder error", detail: scenario.recorderError };
  const json = states.get(scenario.initial);
  if (json === undefined) return { what: "missing state", detail: scenario.initial };
  let state = JSON.parse(json) as GameState;
  if (stateHash(state) !== scenario.initial) return { what: "start hash", detail: `${scenario.initial} -> ${stateHash(state)}` };
  for (let i = 0; i < scenario.steps.length; i += 1) {
    const step = scenario.steps[i]!;
    if (step.legal !== undefined) {
      const got = brief(actionsDetail(legalActions(state, step.legal)));
      if (got.n !== step.n || got.h !== step.h || got.o !== step.o) {
        return { what: "legal actions", detail: `step ${i}: n ${step.n} h ${step.h} o ${step.o} -> n ${got.n} h ${got.h} o ${got.o}` };
      }
      continue;
    }
    const action = step.action!;
    let res;
    try {
      res = applyAction(state, action);
    } catch (err) {
      const message = (err as Error).message;
      if (step.throws === message) continue;
      return { what: "threw", detail: `step ${i} ${action.type}: ${message}${step.throws !== undefined ? ` (recorded: ${step.throws})` : ""}` };
    }
    if (step.throws !== undefined) return { what: "did not throw", detail: `step ${i} ${action.type}: recorded ${step.throws}` };
    if (step.ok === false) {
      if (res.ok || res.reason !== step.reason) return { what: "verdict", detail: `step ${i} ${action.type}: refused ${step.reason} -> ${res.ok ? "accepted" : `refused ${res.reason}`}` };
      continue;
    }
    if (!res.ok) return { what: "verdict", detail: `step ${i} ${action.type}: accepted -> refused ${res.reason}` };
    const h = stateHash(res.state);
    if (h !== step.h) return { what: "state hash", detail: `step ${i} ${action.type}: ${step.h} -> ${h}` };
    if (hashOf(res.events) !== step.ev) return { what: "events hash", detail: `step ${i} ${action.type}` };
    state = res.state;
  }
  const h = stateHash(state);
  if (h !== scenario.finalHash) {
    const diff = scenario.final === null ? [] : diffSummaries(scenario.final, summarize(state), 5);
    return { what: "final hash", detail: `${scenario.finalHash} -> ${h} ${diff.join(" | ")}` };
  }
  return undefined;
}

const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort();
let tests = 0;
let withScenarios = 0;
let clean = 0;
let partial = 0;
let failed = 0;
let scenarios = 0;
let cleanScenarios = 0;
let steps = 0;
let none = 0;
const noneByFile: Record<string, number> = {};
const noneBySubject: Record<string, number> = {};
const noneFunctions: Record<string, number> = {};
const failures: Record<string, number> = {};
const examples: string[] = [];
const byModule: Record<string, number> = {};
const t0 = performance.now();

for (const file of files) {
  const states = new Map<string, string>();
  const lines = readFileSync(join(dir, file), "utf8").split("\n").filter((l) => l !== "");
  for (const text of lines) {
    if (text.startsWith('{"type":"state"')) {
      const line = JSON.parse(text) as { h: string; state: unknown };
      states.set(line.h, JSON.stringify(line.state));
      continue;
    }
    const test = JSON.parse(text) as TestLine;
    tests += 1;
    if (test.scenarios.length === 0) {
      none += 1;
      noneByFile[file] = (noneByFile[file] ?? 0) + 1;
      const subject = subjectOf(test);
      noneBySubject[subject] = (noneBySubject[subject] ?? 0) + 1;
      for (const key of Object.keys(test.calls ?? {})) if (!SETUP.test(key)) noneFunctions[key] = (noneFunctions[key] ?? 0) + 1;
      continue;
    }
    withScenarios += 1;
    let good = 0;
    for (const scenario of test.scenarios) {
      scenarios += 1;
      steps += scenario.steps.length;
      const bad = verify(states, scenario);
      if (bad === undefined) {
        good += 1;
        cleanScenarios += 1;
        const top = Math.max(0, ...scenario.tags.modules);
        byModule[top] = (byModule[top] ?? 0) + 1;
      } else {
        failures[bad.what] = (failures[bad.what] ?? 0) + 1;
        if (examples.length < show) examples.push(`${test.file} > ${test.name}: ${bad.what}: ${bad.detail}`);
      }
    }
    if (good === test.scenarios.length) clean += 1;
    else if (good > 0) partial += 1;
    else failed += 1;
  }
}

const report = {
  dir,
  files: files.length,
  tests,
  testsWithScenarios: withScenarios,
  testsClean: clean,
  testsPartial: partial,
  testsFailed: failed,
  testsWithoutScenarios: none,
  scenarios,
  scenariosClean: cleanScenarios,
  steps,
  failures,
  /** Clean scenarios by the highest A4 port step they need (0: no module tagged). */
  cleanByTopModule: byModule,
  /** Tests without scenarios, by the engine module they call most (setup helpers aside). */
  testsWithoutScenariosBySubject: Object.fromEntries(Object.entries(noneBySubject).sort((a, b) => b[1] - a[1])),
  /** How many tests without scenarios call each engine function directly. */
  testsWithoutScenariosByFunction: Object.fromEntries(Object.entries(noneFunctions).sort((a, b) => b[1] - a[1])),
  testsWithoutScenariosByFile: noneByFile,
  seconds: Math.round((performance.now() - t0) / 1000),
};
if (args.report !== undefined) writeFileSync(args.report, `${JSON.stringify(report, null, 1)}\n`);
console.log(`${tests} tests in ${files.length} files; ${withScenarios} export scenarios, ${none} make no engine call to record`);
console.log(`clean ${clean}, partly clean ${partial}, failed ${failed}; scenarios ${cleanScenarios}/${scenarios} clean, ${steps} steps (${report.seconds}s)`);
if (Object.keys(failures).length > 0) console.log(`failures: ${JSON.stringify(failures)}`);
console.log(`without scenarios, by what they call instead: ${JSON.stringify(report.testsWithoutScenariosBySubject)}`);
for (const e of examples) console.log(`  ${e}`);
if (partial + failed > 0) process.exitCode = 1;
