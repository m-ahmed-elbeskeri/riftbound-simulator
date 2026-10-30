/**
 * Golden-scenario export (plan A1, item 4): the per-test-file setup, loaded
 * only when `RB_GOLDEN` names an output folder (see vitest.config.ts).
 *
 * Each test file writes `<RB_GOLDEN>/<file>.jsonl`: one `state` line per
 * distinct starting state, then one `test` line per test with its scenarios.
 * `port/GOLDEN.md` documents the format; `sim/cli/golden-verify.ts` replays it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterAll, afterEach, beforeEach } from "vitest";
import { GoldenRecorder } from "./recorder.js";

const out = process.env.RB_GOLDEN;
if (out !== undefined && out !== "") {
  const recorder = new GoldenRecorder();
  (globalThis as { __rbGolden?: GoldenRecorder }).__rbGolden = recorder;
  let file: string | undefined;

  beforeEach((context) => {
    const task = context.task;
    file ??= task.file?.name;
    const names: string[] = [];
    for (let t: { name: string; suite?: unknown } | undefined = task; t !== undefined; t = t.suite as typeof t) {
      if (t.name !== "" && t !== task.file) names.unshift(t.name);
    }
    recorder.begin(names.join(" > "));
  });

  afterEach(() => recorder.end());

  afterAll(() => {
    recorder.end();
    delete (globalThis as { __rbGolden?: GoldenRecorder }).__rbGolden;
    if (file === undefined) return;
    const lines: string[] = [];
    for (const [h, json] of recorder.states) lines.push(`{"type":"state","h":${JSON.stringify(h)},"state":${json}}`);
    for (const test of recorder.tests) lines.push(JSON.stringify({ type: "test", file: file.replace(/\\/g, "/"), ...test }));
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${basename(file).replace(/\.test\.ts$/, "")}.jsonl`), `${lines.join("\n")}\n`);
  });
}
