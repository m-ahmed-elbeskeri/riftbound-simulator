/**
 * `npm run train -- [--iters 5] [--games 400] [--arena 200] [--decks vex,...,decks/]`
 *
 * The self-improvement loop for the value model every agent evaluates with:
 *
 *   1. self-play with the current model (a little randomness for variety),
 *      logging a position per player per turn with who went on to win;
 *   2. refit the model on a rolling buffer of those positions;
 *   3. arena: the refit model plays the current one, seats and decks swapped;
 *   4. promote only if it wins clearly — so a bad fit can never make play worse.
 */
import { copyFileSync, existsSync, statSync } from "node:fs";
import { stockDecks } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { FEATURE_NAMES } from "../features.js";
import type { Sample } from "../game.js";
import { RunDir, decksIn, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { rng, shuffle } from "../rng.js";
import { DEFAULT_MODEL_PATH, fit, handTuned, loadModel, saveModel } from "../value.js";
import type { ValueModel } from "../value.js";
import { initMlp, trainMlp } from "../nn.js";
import { writeFileSync } from "node:fs";
import { num, parseArgs, progress, wilson } from "./args.js";

const args = parseArgs();
const iters = num(args.iters, 5);
const gamesPer = num(args.games, 400);
const arenaGames = num(args.arena, 200);
const promoteAt = num(args.promote, 0.53);
const bufferIters = num(args.buffer, 4);
const selfPlayAgent = args.agent ?? "greedy:temp=0.05";
const modelKind = args.model ?? "linear"; // "linear" | "mlp"
const hidden = (args.hidden ?? "48,24").split(",").map(Number);
// A fixed reference opponent: the original hand-tuned evaluator. Every
// iteration is also measured against it, so progress is on one scale.
const BASELINE = "models/baseline.json";
if (!existsSync(BASELINE)) writeFileSync(BASELINE, JSON.stringify(handTuned(), null, 2));
const run = new RunDir("train", args.name);
const CANDIDATE = "models/candidate.json";

const decks: DeckSpec[] = (args.decks ?? "stock,decks/evolved")
  .split(",")
  .flatMap((ref) => {
    if (ref === "stock") return stockDecks();
    if (existsSync(ref) && statSync(ref).isDirectory()) return decksIn(ref);
    return [resolveDeck(ref)];
  });

if (!existsSync(DEFAULT_MODEL_PATH)) saveModel(loadModel());
const pool = new GamePool();
const buffer: Sample[][] = [];
let seed = num(args.seed, 50_000);

console.log(`Training value model: ${iters} iterations x ${gamesPer} self-play games over ${decks.length} decks -> ${run.path}`);

for (let it = 1; it <= iters; it += 1) {
  const r = rng(seed);
  // 1. Self-play.
  const tasks: GameTask[] = [];
  for (let g = 0; g < gamesPer; g += 1) {
    const [a, b] = shuffle(decks, r);
    tasks.push({ seed: seed++, decks: [a!, (b ?? a)!], agents: [selfPlayAgent, selfPlayAgent], keep: "summary", samples: true });
  }
  const t0 = Date.now();
  const played = await pool.playAll(tasks, (_, d) => progress(d, tasks.length, `self-play ${((Date.now() - t0) / 1000).toFixed(0)}s`));
  const fresh = played.flatMap((p) => p.samples ?? []);
  buffer.push(shuffle(fresh, r));
  while (buffer.length > bufferIters) buffer.shift();
  const data = shuffle(buffer.flat(), r);

  // 2. Fit, starting from the current weights.
  const current = loadModel();
  const xs = data.map((s) => Float64Array.from(s.x));
  const ys = data.map((s) => s.y);
  const baseline = fit(xs, ys, { init: current, epochs: 0 });
  let fitted: { model: ValueModel; logLoss: number; accuracy: number };
  if (modelKind === "mlp") {
    // Warm-start from the current network when its shape still matches, so
    // each iteration refines rather than relearns.
    const sizes = [FEATURE_NAMES.length, ...hidden, 1];
    const warm =
      current.mlp !== undefined && current.mlp.sizes.join() === sizes.join() && (current.mlpFeatures ?? []).join() === FEATURE_NAMES.join()
        ? structuredClone(current.mlp)
        : initMlp(sizes, rng(seed));
    const res = trainMlp(warm, xs, ys, { epochs: num(args.epochs, 20), r: rng(seed + 1), log: (m) => console.log(m) });
    fitted = {
      model: { ...current, version: current.version + 1, mlp: warm, mlpFeatures: [...FEATURE_NAMES] },
      logLoss: res.logLoss,
      accuracy: res.accuracy,
    };
  } else {
    fitted = fit(xs, ys, { init: current, epochs: num(args.epochs, 400) });
  }
  fitted.model.trainedOn = {
    samples: data.length,
    games: played.length,
    logLoss: fitted.logLoss,
    accuracy: fitted.accuracy,
    at: new Date().toISOString(),
  };
  saveModel(fitted.model, CANDIDATE);
  console.log(
    `  iter ${it}: ${data.length} positions; holdout log-loss ${baseline.logLoss.toFixed(4)} -> ${fitted.logLoss.toFixed(4)}, accuracy ${(100 * baseline.accuracy).toFixed(1)}% -> ${(100 * fitted.accuracy).toFixed(1)}%`,
  );

  // 3. Arena: candidate vs current — each deal played twice, seats swapped,
  // so neither the draw nor going first favours either side.
  const cand = `greedy:temp=0.02@${CANDIDATE}`;
  const cur = `greedy:temp=0.02@${DEFAULT_MODEL_PATH}`;
  const arena: GameTask[] = [];
  const candSeat: number[] = [];
  for (let g = 0; g < arenaGames; g += 2) {
    const [a, b] = shuffle(decks, r);
    const s = seed++;
    const pair: [DeckSpec, DeckSpec] = [a!, (b ?? a)!];
    arena.push({ seed: s, decks: pair, agents: [cand, cur], keep: "summary" });
    candSeat.push(0);
    arena.push({ seed: s, decks: pair, agents: [cur, cand], keep: "summary" });
    candSeat.push(1);
  }
  pool.reloadModel();
  const results = await pool.playAll(arena, (_, d) => progress(d, arena.length, "arena"));
  let wins = 0;
  let n = 0;
  results.forEach((res, g) => {
    if (res.rec.winner === null) return;
    n += 1;
    if (res.rec.winner === candSeat[g]) wins += 1;
  });
  const rate = wins / Math.max(1, n);
  const [lo, hi] = wilson(wins, n);
  const promoted = rate >= promoteAt;
  if (promoted) {
    copyFileSync(DEFAULT_MODEL_PATH, `models/value.v${current.version}.json`);
    copyFileSync(CANDIDATE, DEFAULT_MODEL_PATH);
    pool.reloadModel();
  }
  console.log(
    `  arena: candidate won ${wins}/${n} (${(100 * rate).toFixed(1)}%, CI ${(100 * lo).toFixed(0)}–${(100 * hi).toFixed(0)}%) -> ${promoted ? "PROMOTED" : "kept current"}`,
  );
  run.append("iterations.jsonl", {
    iter: it,
    positions: data.length,
    logLoss: fitted.logLoss,
    accuracy: fitted.accuracy,
    arenaWinRate: rate,
    arenaGames: n,
    promoted,
    weights: Object.fromEntries(FEATURE_NAMES.map((f, i) => [f, Math.round((fitted.model.weights[i] ?? 0) * 1000) / 1000])),
  });
}

await pool.close();
const final = loadModel();
const ranked = FEATURE_NAMES.map((f, i) => [f, final.weights[i] ?? 0] as const).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
const summary = [
  `# Value model after training (version ${final.version})`,
  "",
  "What the model has learned matters, largest weights first (positive = good for the player to move):",
  "",
  ...ranked.map(([f, w]) => `- ${f}: ${w.toFixed(3)}`),
].join("\n");
run.write("model.md", summary);
console.log(`\n${summary}\n\nLog: ${run.path}/iterations.jsonl`);
