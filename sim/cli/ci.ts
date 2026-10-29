/**
 * `node dist/ci.mjs <step> [options]` (or `npm run ci -- <step> ...`)
 *
 * One generation of bot training, the same loop as `sim/cli/exit.ts`
 * (self-play, train, arena, promote), cut into steps that separate machines
 * can run. The GitHub Actions workflow (.github/workflows/train.yml) runs
 * self-play and the arena as many parallel jobs ("shards"), trains in one job
 * and decides in another. Everything a step needs is in the training folder
 * (`--dir`, default models/ci) and the files the previous step left.
 *
 *   init      start a training line from existing networks (--from models/current)
 *   selfplay  this shard's share of the generation's self-play games, written as a dataset
 *   train     train the candidate networks on the newest datasets (PyTorch, python/entity_net.py)
 *   arena     this shard's share of the gate's games: the champion's baseline when it
 *             has none yet, and the candidate against the champion
 *   gate      add the shards up and decide (sim/gate.ts); a candidate that passes
 *             becomes the champion. Then the next generation begins.
 *   status    where the line stands
 *
 * Self-play decks: `--decks random` draws a fresh random legal deck (random
 * Legend, random cards) for each side of each game; `random,proper` mixes in
 * fixed decks (`--random-share` of draws random, default half). The gate is
 * measured on fixed decks (`--arena-decks`, default decks/exam, written by
 * `npm run exam-decks`), the same every generation, so a matchup means the
 * same thing for the candidate as it did for the champion.
 *
 * Every game's seed and decks come from (--seed, generation, game number), so
 * a shard plays the same games whichever machine runs it, and searches are
 * capped by simulations, not time, so a slow machine plays the same moves.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomDeck, stockDecks } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { writeDataset } from "../entitydata.js";
import type { PolicyExampleE, ValueExample } from "../entitydata.js";
import type { PolicySample } from "../game.js";
import { arenaPlan, baselineCovers, baselinePlan, baselineRate, completeBaseline, directedKey, directedPairs, duplicateLabels, playedRate, verdict } from "../gate.js";
import type { PlannedGame, Played, Tally } from "../gate.js";
import { decksIn, properDecks, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameResult, GameTask } from "../pool.js";
import { mix, rng } from "../rng.js";
import type { Rng } from "../rng.js";
import { num, parseArgs, wilson } from "./args.js";

const step = process.argv[2] ?? "";
const args = parseArgs(process.argv.slice(3));
const DIR = args.dir ?? "models/ci";
const SEED = num(args.seed, 2026);
const BEST_V = join(DIR, "best-value.json");
const BEST_P = join(DIR, "best-policy.json");
const CAND_V = join(DIR, "cand-value.json");
const CAND_P = join(DIR, "cand-policy.json");
const STATE = join(DIR, "state.json");
const BASELINE = join(DIR, "baseline.json");
const HISTORY = join(DIR, "history.jsonl");
const LEAGUE = join(DIR, "league");

interface LineState {
  /** The generation being played now; the gate moves it on. */
  generation: number;
  promotions: number;
  /** Where the first champion came from. */
  startedFrom: string;
}
const readState = (): LineState => {
  if (!existsSync(STATE)) throw new Error(`no training line in ${DIR}: run "ci init" first`);
  return JSON.parse(readFileSync(STATE, "utf8")) as LineState;
};
const pad = (n: number, w = 3) => String(n).padStart(w, "0");
const log = (line = "") => console.log(line);

// ---------------------------------------------------------------------------
// Searchers and decks
// ---------------------------------------------------------------------------

const searchKind = args.search ?? "tree";
const sims = num(args.sims, 64);
const arenaSims = num(args["arena-sims"], 32);
// A cap far above what the simulations take: the search stops on simulations,
// so a slower machine plays the same moves.
const ms = num(args.ms, 100_000);
const searcher = (v: string, p: string, explore: number, n = sims): string =>
  searchKind === "tree"
    ? `tree:ms=${ms},sims=${n},explore=${explore}@value=${v};policy=${p}`
    : searchKind === "gumbel"
      ? `gumbel:ms=${ms},sims=${n},explore=${explore}@value=${v};policy=${p}`
      : `expert:ms=${ms},sims=${n},temp=${explore}@value=${v};policy=${p}`;

const resolveDecks = (refs: string[]): DeckSpec[] =>
  refs.flatMap((ref) => {
    if (ref === "proper") return properDecks();
    if (ref === "stock") return stockDecks();
    if (existsSync(ref) && statSync(ref).isDirectory()) return decksIn(ref);
    return [resolveDeck(ref)];
  });

const arenaDecks = (): DeckSpec[] => {
  const decks = resolveDecks((args["arena-decks"] ?? "decks/exam").split(","));
  if (decks.length === 0) throw new Error(`no arena decks in ${args["arena-decks"] ?? "decks/exam"}: write some with npm run exam-decks`);
  if (duplicateLabels(decks).length > 0) throw new Error(`arena decks share a name: ${duplicateLabels(decks).join(", ")}`);
  return decks;
};
/** Games per directed matchup in the arena, even: each deal is played from both seats. */
const perMatchup = Math.ceil(num(args["per-matchup"], 100) / 2) * 2;

/** What identifies the champion and the exam: a baseline measured on another is no use. */
const fileStamp = (...paths: string[]): string => {
  const h = createHash("sha1");
  for (const p of paths) h.update(existsSync(p) ? readFileSync(p) : "none");
  return h.digest("hex");
};
const examStamp = (decks: DeckSpec[]): string => createHash("sha1").update(JSON.stringify(decks)).digest("hex");

interface StoredBaseline {
  champion: string;
  exam: string;
  perMatchup: number;
  rates: Record<string, Tally>;
}
const storedBaseline = (decks: DeckSpec[]): StoredBaseline | null => {
  if (!existsSync(BASELINE)) return null;
  const b = JSON.parse(readFileSync(BASELINE, "utf8")) as StoredBaseline;
  const fits = b.champion === fileStamp(BEST_V, BEST_P) && b.exam === examStamp(decks) && b.perMatchup === perMatchup && baselineCovers(decks, b.rates);
  return fits ? b : null;
};

/** Past champions kept as fixed self-play opponents, beside the hand-tuned greedy bot. */
const leagueAgents = (): string[] => {
  const past = existsSync(LEAGUE)
    ? readdirSync(LEAGUE)
        .filter((f) => f.endsWith("-value.json"))
        .sort()
        .map((f) => searcher(join(LEAGUE, f), join(LEAGUE, f.replace(/-value\.json$/, "-policy.json")), 0))
    : [];
  return ["greedy@models/baseline.json", ...past];
};

/** Seeds kept below 2^31, apart for each step: self-play, baseline and arena of one generation never share a deal. */
const seedOf = (generation: number, part: number, i = 0): number => mix(SEED, generation, part, i) >>> 1;

// ---------------------------------------------------------------------------
// Playing a shard
// ---------------------------------------------------------------------------

const shards = num(args.shards, 1);
const shard = num(args.shard, 0);
if (!(shard >= 0 && shard < shards)) throw new Error(`--shard must be from 0 to ${shards - 1}`);

interface Failure {
  seed: number;
  decks: [string, string];
  error: string;
}
/** Play tasks; a game that throws is noted (with what replays it) rather than ending the shard. */
async function playShard(pool: GamePool, tasks: GameTask[], onResult: (res: GameResult, i: number) => void, label: string): Promise<Failure[]> {
  const failures: Failure[] = [];
  let done = 0;
  const t0 = Date.now();
  const every = Math.max(1, Math.floor(tasks.length / 10));
  await Promise.all(
    tasks.map((task, i) =>
      pool
        .play(task)
        .then((res) => {
          // runGame stops a game the engine threw in and notes why; it counts as a failure, not a result.
          if (res.rec.error !== undefined) throw new Error(res.rec.error);
          onResult(res, i);
        })
        .catch((error: Error) => {
          failures.push({ seed: task.seed, decks: [task.decks[0].name, task.decks[1].name], error: (error.stack ?? String(error)).split("\n").slice(0, 6).join(" | ") });
        })
        .finally(() => {
          done += 1;
          if (done % every === 0 || done === tasks.length) log(`  ${label}: ${done}/${tasks.length} games, ${((Date.now() - t0) / 60000).toFixed(1)} min`);
        }),
    ),
  );
  return failures;
}

/** Writes the failures with the decks that replay them, and stops the step when too many games failed to mean anything. */
function reportFailures(failures: Failure[], tasks: GameTask[], file: string): void {
  if (failures.length === 0) return;
  const bySeed = new Map(tasks.map((t) => [t.seed, t]));
  writeFileSync(file, JSON.stringify(failures.map((f) => ({ ...f, deckSpecs: bySeed.get(f.seed)?.decks })), null, 2));
  log(`  ${failures.length} game${failures.length === 1 ? "" : "s"} threw (details in ${file}):`);
  for (const f of failures.slice(0, 5)) log(`    seed ${f.seed}, ${f.decks.join(" vs ")}: ${f.error.slice(0, 300)}`);
  if (failures.length > Math.max(2, tasks.length / 5)) throw new Error(`${failures.length} of ${tasks.length} games threw: too many for the results to count`);
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

function init(): void {
  if (existsSync(STATE)) {
    log(`${DIR} already holds a training line (generation ${readState().generation}); nothing to do`);
    return;
  }
  const from = args.from ?? "models/current";
  for (const f of ["best-value.json", "best-policy.json"]) {
    if (!existsSync(join(from, f))) throw new Error(`${from} has no ${f}: start from a folder with a champion's networks`);
  }
  mkdirSync(DIR, { recursive: true });
  copyFileSync(join(from, "best-value.json"), BEST_V);
  copyFileSync(join(from, "best-policy.json"), BEST_P);
  const state: LineState = { generation: 1, promotions: 0, startedFrom: from.replace(/\\/g, "/") };
  writeFileSync(STATE, JSON.stringify(state, null, 2) + "\n");
  log(`started a training line in ${DIR} from ${from}`);
}

async function selfplay(): Promise<void> {
  const { generation } = readState();
  const games = num(args.games, 240);
  const out = args.out ?? join(DIR, "data", `gen-${pad(generation)}`);
  const refs = (args.decks ?? "random").split(",");
  const fixed = resolveDecks(refs.filter((ref) => ref !== "random"));
  const randomShare = !refs.includes("random") ? 0 : fixed.length === 0 ? 1 : num(args["random-share"], 0.5);
  if (randomShare === 0 && fixed.length === 0) throw new Error("--decks lists no decks");
  const drawDeck = (r: Rng): DeckSpec => (randomShare > 0 && r() < randomShare ? randomDeck(r) : fixed[Math.floor(r() * fixed.length)]!);
  const leagueShare = num(args.league, 0.25);
  const league = leagueAgents();
  const champion = searcher(BEST_V, BEST_P, 1);

  // Game g belongs to shard g mod shards; its decks and opponent come from its own stream.
  const tasks: GameTask[] = [];
  for (let g = shard; g < games; g += shards) {
    const r = rng(seedOf(generation, 1, g));
    const decks: [DeckSpec, DeckSpec] = [drawDeck(r), drawDeck(r)];
    const opp = r() < leagueShare ? league[Math.floor(r() * league.length)]! : champion;
    const agents: [string, string] = g % 2 === 0 ? [champion, opp] : [opp, champion];
    tasks.push({ seed: seedOf(generation, 2, g), decks, agents, keep: "summary", samples: true, policyData: true, entities: true });
  }
  log(`Generation ${generation}, self-play shard ${shard + 1} of ${shards}: ${tasks.length} games (${randomShare === 1 ? "random decks" : `${Math.round(100 * randomShare)}% random decks`}), ${sims} simulations a move`);

  // Value targets mix the result with the search's own estimate (as exit.ts).
  const lambda = num(args.lambda, 0.5);
  const chunk = num(args.chunk, 25);
  const pool = new GamePool();
  const t0 = Date.now();
  let positions = 0;
  let decisions = 0;
  let unfinished = 0;
  const failures: Failure[] = [];
  for (let at = 0; at < tasks.length; at += chunk) {
    const slice = tasks.slice(at, at + chunk);
    const ev: ValueExample[] = [];
    const ep: PolicyExampleE[] = [];
    failures.push(
      ...(await playShard(
        pool,
        slice,
        (res) => {
          if (res.rec.winner === null || res.rec.winner === undefined) unfinished += 1;
          for (const s of res.samples ?? []) if (s.ent) ev.push({ ent: s.ent, x: s.x, y: s.y });
          for (const d of (res.policyData ?? []) as PolicySample[]) {
            const y = d.y === undefined ? undefined : d.q !== undefined ? lambda * d.y + (1 - lambda) * d.q : d.y;
            if (d.ent !== undefined && y !== undefined) ev.push({ ent: d.ent, x: d.x, y });
            if (d.ent !== undefined && d.tags !== undefined && d.rows.length > 1) ep.push({ ent: d.ent, x: d.x, rows: d.rows, tags: d.tags, target: d.target });
          }
        },
        `games ${at + 1} to ${at + slice.length}`,
      )),
    );
    if (ev.length + ep.length > 0) writeDataset(join(out, `shard-${pad(shard, 2)}-chunk-${pad(at / chunk)}`), ev, ep);
    positions += ev.length;
    decisions += ep.length;
  }
  await pool.close();
  mkdirSync(out, { recursive: true });
  reportFailures(failures, tasks, join(out, `shard-${pad(shard, 2)}-failures.json`));
  const minutes = (Date.now() - t0) / 60000;
  writeFileSync(join(out, `shard-${pad(shard, 2)}.json`), JSON.stringify({ generation, shard, shards, games: tasks.length, unfinished, failed: failures.length, positions, decisions, minutes: Number(minutes.toFixed(1)) }, null, 2));
  log(`done in ${minutes.toFixed(1)} min: ${tasks.length} games (${unfinished} without a winner, ${failures.length} threw), ${positions.toLocaleString()} positions, ${decisions.toLocaleString()} searched decisions`);
}

function train(): void {
  const { generation } = readState();
  // The newest --buffer generations of data under --data (default DIR/data);
  // older ones are deleted, so a cache of the folder stays the same size.
  const root = args.data ?? join(DIR, "data");
  const keep = num(args.buffer, 4);
  const gens = existsSync(root) ? readdirSync(root).filter((d) => /^gen-\d+$/.test(d)).sort() : [];
  for (const old of gens.slice(0, Math.max(0, gens.length - keep))) rmSync(join(root, old), { recursive: true, force: true });
  const dataDirs = gens.slice(-keep).map((d) => join(root, d));
  if (dataDirs.length === 0) throw new Error(`no self-play data under ${root}`);
  const init = join(DIR, "init");
  const outDir = join(DIR, "cand-train");
  mkdirSync(init, { recursive: true });
  copyFileSync(BEST_V, join(init, "value.json"));
  copyFileSync(BEST_P, join(init, "policy.json"));
  log(`Generation ${generation}: training on ${dataDirs.map((d) => d.replace(/\\/g, "/")).join(", ")}`);
  const python = args.python ?? "python";
  const res = spawnSync(python, ["python/entity_net.py", "--data", dataDirs.join(","), "--out", outDir, "--init", init, "--epochs", String(num(args.epochs, 6)), "--seed", String(seedOf(generation, 4))], { stdio: "inherit" });
  if (res.status !== 0) throw new Error(`entity training failed (exit ${res.status})`);
  copyFileSync(join(outDir, "value.json"), CAND_V);
  copyFileSync(join(outDir, "policy.json"), CAND_P);
  copyFileSync(join(outDir, "train-report.json"), join(DIR, "train-report.json"));
  rmSync(init, { recursive: true, force: true });
  rmSync(outDir, { recursive: true, force: true });
  log(`candidate written: ${CAND_V}, ${CAND_P}`);
}

interface ArenaShard {
  generation: number;
  shard: number;
  shards: number;
  champion: string;
  candidate: string;
  exam: string;
  perMatchup: number;
  /** Champion against itself, from the side of the first deck; empty when a stored baseline fits. */
  baseline: Record<string, Tally>;
  arena: Record<string, Played>;
  failed: number;
  minutes: number;
}

/** The generation's whole gate plan; every shard and the gate build the same one. */
function gatePlan(generation: number, decks: DeckSpec[]): { baseline: PlannedGame[]; arena: PlannedGame[] } {
  const deals = perMatchup / 2;
  const cur = searcher(BEST_V, BEST_P, 0, arenaSims);
  const cand = searcher(CAND_V, CAND_P, 0, arenaSims);
  return {
    baseline: storedBaseline(decks) === null ? baselinePlan(decks, deals, seedOf(generation, 3), cur) : [],
    arena: arenaPlan(decks, deals, seedOf(generation, 5), cand, cur),
  };
}

async function arena(): Promise<void> {
  const { generation } = readState();
  if (!existsSync(CAND_V) || !existsSync(CAND_P)) throw new Error(`no candidate in ${DIR}: run "ci train" first`);
  const decks = arenaDecks();
  const plan = gatePlan(generation, decks);
  // Deal d of the plan (both its seats) belongs to shard d mod shards.
  const mine = (games: PlannedGame[]) => games.filter((_, i) => Math.floor(i / 2) % shards === shard);
  const base = mine(plan.baseline);
  const cand = mine(plan.arena);
  log(`Generation ${generation}, arena shard ${shard + 1} of ${shards}: ${base.length} baseline games (champion against itself), ${cand.length} candidate games, on ${decks.length} decks, ${arenaSims} simulations a move`);
  const pool = new GamePool();
  const t0 = Date.now();
  const baseline: Record<string, Tally> = {};
  const played: Record<string, Played> = {};
  const baseFailures = await playShard(
    pool,
    base.map((p) => p.task),
    (res, i) => {
      if (res.rec.winner === null || res.rec.winner === undefined) return;
      const t = (baseline[base[i]!.key] ??= { w: 0, n: 0 });
      t.n += 1;
      if (res.rec.winner === base[i]!.seat) t.w += 1;
    },
    "baseline",
  );
  const candFailures = await playShard(
    pool,
    cand.map((p) => p.task),
    (res, i) => {
      const m = (played[cand[i]!.key] ??= { w: 0, n: 0, done: 0 });
      m.done += 1;
      if (res.rec.winner === null || res.rec.winner === undefined) return;
      m.n += 1;
      if (res.rec.winner === cand[i]!.seat) m.w += 1;
    },
    "candidate",
  );
  await pool.close();
  const failures = [...baseFailures, ...candFailures];
  const out = args.out ?? join(DIR, "arena");
  mkdirSync(out, { recursive: true });
  reportFailures(failures, [...base, ...cand].map((p) => p.task), join(out, `shard-${pad(shard, 2)}-failures.json`));
  // A candidate game that threw still counts as played, without a winner, as an unfinished game does.
  for (const f of candFailures) {
    const p = cand.find((g) => g.task.seed === f.seed && g.task.decks[0].name === f.decks[0]);
    if (p !== undefined) (played[p.key] ??= { w: 0, n: 0, done: 0 }).done += 1;
  }
  const minutes = (Date.now() - t0) / 60000;
  const result: ArenaShard = {
    generation,
    shard,
    shards,
    champion: fileStamp(BEST_V, BEST_P),
    candidate: fileStamp(CAND_V, CAND_P),
    exam: examStamp(decks),
    perMatchup,
    baseline,
    arena: played,
    failed: failures.length,
    minutes: Number(minutes.toFixed(1)),
  };
  writeFileSync(join(out, `shard-${pad(shard, 2)}.json`), JSON.stringify(result, null, 2));
  log(`done in ${minutes.toFixed(1)} min`);
}

function gate(): void {
  const state = readState();
  const { generation } = state;
  const decks = arenaDecks();
  const margin = num(args.margin, 5) / 100;
  const dir = args.tallies ?? join(DIR, "arena");
  const files = readdirSync(dir).filter((f) => /^shard-\d+\.json$/.test(f));
  const results = files.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as ArenaShard);
  const expected = results[0]?.shards ?? 0;
  const problems = [
    ...(results.length === 0 ? [`no arena results in ${dir}`] : []),
    ...(results.length !== expected ? [`${results.length} arena shards of ${expected}`] : []),
    ...(new Set(results.map((r) => r.shard)).size !== results.length ? ["an arena shard is there twice"] : []),
    ...(results.some((r) => r.generation !== generation) ? [`arena results are not all for generation ${generation}`] : []),
    ...(results.some((r) => r.champion !== fileStamp(BEST_V, BEST_P)) ? ["arena results were played against another champion"] : []),
    ...(results.some((r) => r.candidate !== fileStamp(CAND_V, CAND_P)) ? ["arena results were played by another candidate"] : []),
    ...(results.some((r) => r.exam !== examStamp(decks) || r.perMatchup !== perMatchup) ? ["arena results were played on other decks or another number of games"] : []),
  ];
  if (problems.length > 0) throw new Error(`can't decide generation ${generation}: ${problems.join("; ")}`);

  // The baseline: the stored one, or the one these shards just measured.
  const stored = storedBaseline(decks);
  let rates: Record<string, Tally>;
  if (stored !== null) rates = stored.rates;
  else {
    const sum: Record<string, Tally> = {};
    for (const r of results) {
      for (const [k, t] of Object.entries(r.baseline)) {
        const s = (sum[k] ??= { w: 0, n: 0 });
        s.w += t.w;
        s.n += t.n;
      }
    }
    rates = completeBaseline(decks, sum);
    const b: StoredBaseline = { champion: fileStamp(BEST_V, BEST_P), exam: examStamp(decks), perMatchup, rates };
    writeFileSync(BASELINE, JSON.stringify(b, null, 2));
  }

  const played = new Map<string, Played>();
  for (const r of results) {
    for (const [k, m] of Object.entries(r.arena)) {
      const s = played.get(k) ?? { w: 0, n: 0, done: 0 };
      played.set(k, { w: s.w + m.w, n: s.n + m.n, done: s.done + m.done });
    }
  }
  const planned = new Map<string, number>();
  const target = new Map<string, number>();
  for (const [a, b] of directedPairs(decks)) {
    planned.set(directedKey(a, b), perMatchup);
    target.set(directedKey(a, b), baselineRate(rates, a, b));
  }
  const v = verdict(planned, played, target, margin);
  const wins = [...played.values()].reduce((s, m) => s + m.w, 0);
  const n = [...played.values()].reduce((s, m) => s + m.n, 0);
  const [lo, hi] = wilson(wins, n);

  // The report: printed, written to the job summary on GitHub, kept in the history.
  const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
  const rows = [...planned.keys()].sort().map((k) => {
    const m = played.get(k) ?? { w: 0, n: 0, done: 0 };
    const r = playedRate(m);
    const t = target.get(k)!;
    const note = r >= t + margin ? `better by ${Math.round(100 * (r - t))}` : r < t ? `regressed ${Math.round(100 * (t - r))}` : "matched";
    return `| ${k} | ${m.w}/${m.n} | ${pct(r)} | ${pct(t)} | ${note} |`;
  });
  const trainReport = existsSync(join(DIR, "train-report.json")) ? (JSON.parse(readFileSync(join(DIR, "train-report.json"), "utf8")) as { value: { accuracy: number }; policy: { agreement: number } }) : null;
  const headline = v.promoted ? `Generation ${generation}: new champion` : `Generation ${generation}: champion kept`;
  const why = v.promoted
    ? `Every matchup matched its baseline and ${v.improved.length} beat it by ${Math.round(100 * margin)} points or more.`
    : !v.complete
      ? "Not every planned game was played."
      : v.regressed.length > 0
        ? `Below its baseline at ${v.regressed.join(", ")}.`
        : `No matchup beat its baseline by ${Math.round(100 * margin)} points.`;
  const report = [
    `## ${headline}`,
    "",
    why,
    "",
    `The candidate won ${wins} of ${n} decided games against the champion (${pct(wins / Math.max(1, n))}, likely range ${Math.round(100 * lo)} to ${Math.round(100 * hi)}%).${trainReport ? ` Its value network calls the winner ${pct(trainReport.value.accuracy)} of the time on held-out positions; its policy picks the search's move ${pct(trainReport.policy.agreement)} of the time.` : ""}`,
    "",
    "| Matchup (new plays the first deck) | Won | New | Baseline | |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
  log(report);
  if (args.summary !== undefined) appendFileSync(args.summary, report + "\n");

  if (v.promoted) {
    // The champion being replaced joins the league; the newest few are kept.
    mkdirSync(LEAGUE, { recursive: true });
    copyFileSync(BEST_V, join(LEAGUE, `gen-${pad(generation)}-value.json`));
    copyFileSync(BEST_P, join(LEAGUE, `gen-${pad(generation)}-policy.json`));
    const keep = num(args["league-size"], 2);
    const past = readdirSync(LEAGUE).filter((f) => f.endsWith("-value.json")).sort();
    for (const f of past.slice(0, Math.max(0, past.length - keep))) {
      rmSync(join(LEAGUE, f));
      rmSync(join(LEAGUE, f.replace(/-value\.json$/, "-policy.json")), { force: true });
    }
    copyFileSync(CAND_V, BEST_V);
    copyFileSync(CAND_P, BEST_P);
    // `--publish models/current`: the game plays each new champion.
    if (args.publish !== undefined) {
      mkdirSync(args.publish, { recursive: true });
      copyFileSync(BEST_V, join(args.publish, "best-value.json"));
      copyFileSync(BEST_P, join(args.publish, "best-policy.json"));
      writeFileSync(join(args.publish, "source.txt"), DIR.replace(/\\/g, "/"));
    }
  }
  appendFileSync(
    HISTORY,
    JSON.stringify({
      generation,
      date: new Date().toISOString(),
      promoted: v.promoted,
      wins,
      games: n,
      regressed: v.regressed,
      improved: v.improved,
      matchups: Object.fromEntries([...planned.keys()].map((k) => [k, { ...(played.get(k) ?? { w: 0, n: 0, done: 0 }), baseline: target.get(k) }])),
      ...(trainReport ? { valueAccuracy: trainReport.value.accuracy, policyAgreement: trainReport.policy.agreement } : {}),
      arenaMinutes: results.reduce((s, r) => s + r.minutes, 0),
      failed: results.reduce((s, r) => s + r.failed, 0),
    }) + "\n",
  );
  const next: LineState = { ...state, generation: generation + 1, promotions: state.promotions + (v.promoted ? 1 : 0) };
  writeFileSync(STATE, JSON.stringify(next, null, 2) + "\n");
  for (const f of [CAND_V, CAND_P, join(DIR, "train-report.json")]) rmSync(f, { force: true });
  rmSync(dir, { recursive: true, force: true });
  if (process.env.GITHUB_OUTPUT !== undefined) appendFileSync(process.env.GITHUB_OUTPUT, `promoted=${v.promoted}\ngeneration=${generation}\n`);
}

function status(): void {
  const state = readState();
  const history = existsSync(HISTORY)
    ? readFileSync(HISTORY, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { generation: number; promoted: boolean; wins: number; games: number; date: string })
    : [];
  log(`${DIR}: generation ${state.generation} next, ${state.promotions} promotion${state.promotions === 1 ? "" : "s"} so far (started from ${state.startedFrom})`);
  for (const h of history.slice(-10)) log(`  generation ${h.generation} (${h.date.slice(0, 10)}): ${h.promoted ? "new champion" : "champion kept"}, candidate won ${h.wins} of ${h.games}`);
}

const steps: Record<string, () => void | Promise<void>> = { init, selfplay, train, arena, gate, status };
const run = steps[step];
if (run === undefined) {
  console.error(`usage: ci <${Object.keys(steps).join("|")}> [options]; see the top of sim/cli/ci.ts`);
  process.exit(1);
}
await run();
