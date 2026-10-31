/**
 * The deck builder page's background jobs: "Test it", "Build for me", "Complete
 * my deck" and "Deck doctor" (plan C10a, C10b). One runs at a time, because each
 * takes every core. Progress and results stay in `runs/<job id>/` like any other
 * run, so they outlive the server, show up on the Runs tab, and replay from there;
 * a deck a job built goes to `decks/built/` with its report next to it.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coachDeck } from "../builder/coach.js";
import { evolveDeck } from "../builder/evolve.js";
import { Stopped } from "../builder/play.js";
import type { SearchHooks } from "../builder/play.js";
import { testDeck } from "../builder/trial.js";
import { card, eligibleMain } from "../cards.js";
import { wilson } from "../cli/args.js";
import { clone, completeDeck, satisfies, validateSpec } from "../deck.js";
import type { DeckConstraints, DeckSpec } from "../deck.js";
import type { Domain } from "../engine.js";
import { RunDir } from "../logs.js";
import { GamePool } from "../pool.js";
import { BuilderError, constraintProblems, counts, decksRoot, explainAll, parseSpec, resolveField, slug } from "./builder-rules.js";
import type { FieldDeck } from "./builder-rules.js";

/** Said on the page and at the top of every report these jobs write. */
export const ROUGH_NOTE =
  "These verdicts use today's pilots (greedy or tree search) and are rough until the network pilot exists.";

const LEARNED = "value=models/current/best-value.json;policy=models/current/best-policy.json";

/** Who plays both sides of a job's games. The search pilots think per move, so they take far longer. */
export const PILOTS = [
  { id: "greedy", label: "Greedy", spec: "greedy:temp=0.02", needsModels: false, note: "Fast. Takes the move that looks best now." },
  { id: "tree-fast", label: "Tree search, quick", spec: `tree:ms=300,sims=32@${LEARNED}`, needsModels: true, note: "Slow. Looks ahead with the trained networks, 0.3 seconds a move." },
  { id: "tree-full", label: "Tree search, full", spec: `tree:ms=2200,sims=96@${LEARNED}`, needsModels: true, note: "Very slow. The Grandmaster setting, 2.2 seconds a move." },
];

export function pilotOptions() {
  const models = existsSync("models/current/best-value.json") && existsSync("models/current/best-policy.json");
  return PILOTS.filter((p) => !p.needsModels || models).map(({ id, label, note }) => ({ id, label, note }));
}

function pilotSpec(id: unknown): string {
  const known = pilotOptions().find((p) => p.id === id);
  if (known === undefined) throw new BuilderError(400, `No such pilot: ${String(id)}`);
  return PILOTS.find((p) => p.id === known.id)!.spec;
}

export type JobKind = "test" | "build" | "complete" | "doctor";
export type Effort = "quick" | "standard" | "deep";

interface EvolveEffort { pop: number; gens: number; games: number; final: number }
interface DoctorEffort { budget: number; climb: number; confirm: number }

export const EFFORTS: {
  test: Record<Effort, { games: number }>;
  search: Record<Effort, EvolveEffort>;
  doctor: Record<Effort, DoctorEffort>;
} = {
  test: { quick: { games: 20 }, standard: { games: 60 }, deep: { games: 200 } },
  search: {
    quick: { pop: 8, gens: 4, games: 4, final: 12 },
    standard: { pop: 16, gens: 10, games: 6, final: 24 },
    deep: { pop: 24, gens: 20, games: 8, final: 40 },
  },
  doctor: {
    quick: { budget: 1500, climb: 1, confirm: 12 },
    standard: { budget: 4000, climb: 2, confirm: 24 },
    deep: { budget: 12000, climb: 3, confirm: 40 },
  },
};

/** Games with moves kept, per opponent: enough to watch, without gigabytes of replays. */
const KEEP_FULL = 10;

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";

export interface Job {
  id: string;
  kind: JobKind;
  title: string;
  status: JobStatus;
  created: string;
  started?: string;
  finished?: string;
  /** Games finished, games planned, what is happening now. */
  progress: { done: number; total: number; phase: string };
  log: string[];
  fieldLabel: string;
  skippedField: string[];
  pilot: string;
  effort: Effort;
  error?: string;
  result?: Record<string, unknown>;
}

/** What `POST /api/builder/jobs` carries, read in `prepare`. */
export interface JobRequest {
  kind?: unknown;
  spec?: unknown;
  legend?: unknown;
  field?: unknown;
  pilot?: unknown;
  effort?: unknown;
  constraints?: unknown;
  seed?: unknown;
  /** Exact sizes instead of an effort preset; the tests use small ones. */
  sizes?: Partial<EvolveEffort & DoctorEffort>;
}

interface Prepared {
  job: Job;
  run: (pool: GamePool, hooks: SearchHooks, run: RunDir) => Promise<Record<string, unknown>>;
}

function parseConstraints(raw: unknown): DeckConstraints {
  if (raw === undefined || raw === null) return {};
  const o = raw as Record<string, unknown>;
  const out: DeckConstraints = {};
  const include = counts(o.include, "must include");
  if (Object.keys(include).length > 0) out.include = include;
  if (Array.isArray(o.exclude) && o.exclude.length > 0) out.exclude = o.exclude.map(String);
  if (typeof o.champion === "string" && o.champion !== "") out.champion = o.champion;
  if (o.runes !== undefined && o.runes !== null) out.runes = counts(o.runes, "runes") as Partial<Record<Domain, number>>;
  if (Array.isArray(o.battlefields) && o.battlefields.length > 0) out.battlefields = o.battlefields.map(String);
  return out;
}

function requireLegal(spec: DeckSpec): void {
  const errors = validateSpec(spec);
  if (errors.length > 0) throw new BuilderError(400, "This job needs a legal deck.", explainAll(errors, spec));
}

function requireSatisfiable(legend: string, c: DeckConstraints): void {
  const problems = constraintProblems(legend, c);
  if (problems.length > 0) throw new BuilderError(400, "These constraints cannot be met.", problems);
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** Up to 10 sideboard cards from the lists that nearly won, each copy checked by `validateSpec`. */
function roughSideboard(champion: DeckSpec, runnersUp: DeckSpec[], c: DeckConstraints): { spec: DeckSpec; added: string[] } {
  const spec = clone(champion);
  const legal = new Set(eligibleMain(card(spec.legend)).map((x) => x.id));
  const never = new Set(c.exclude ?? []);
  const wanted = new Map<string, number>();
  for (const list of runnersUp) {
    for (const [id, n] of Object.entries(list.main)) {
      const spare = n - (spec.main[id] ?? 0);
      if (spare > 0 && legal.has(id) && !never.has(id)) wanted.set(id, (wanted.get(id) ?? 0) + spare);
    }
  }
  const added: string[] = [];
  const size = () => Object.values(spec.sideboard ?? {}).reduce((a, n) => a + n, 0);
  // Most wanted first, a copy at a time, going round until it is full or nothing fits.
  const order = [...wanted].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  for (let round = 0; round < 3; round += 1) {
    for (const id of order) {
      if (size() >= 10) break;
      const trial = { ...spec, sideboard: { ...(spec.sideboard ?? {}), [id]: (spec.sideboard?.[id] ?? 0) + 1 } };
      if (validateSpec(trial).length > 0) continue;
      spec.sideboard = trial.sideboard;
      if (!added.includes(card(id).name)) added.push(card(id).name);
    }
  }
  return { spec, added };
}

function matchupRows(matchups: { name: string; wins: number; games: number; replays: { i: number; won: boolean }[] }[]) {
  return matchups.map((m) => {
    const [lo, hi] = wilson(m.wins, m.games);
    return { ...m, lo, hi };
  });
}

/** Write the deck and its report under `decks/built/`, and the composed report into the run. */
function saveBuilt(run: RunDir, kind: JobKind, spec: DeckSpec, report: string): { deckRef: string; reportRef: string } {
  const dir = `${decksRoot()}/built`;
  mkdirSync(dir, { recursive: true });
  const base = `${slug(card(spec.legend).name)}-${kind}-${stamp()}`;
  const deckRef = `${dir}/${base}.json`;
  const reportRef = `${dir}/${base}.md`;
  writeFileSync(deckRef, JSON.stringify(spec, null, 2));
  writeFileSync(reportRef, report);
  run.write("report.md", report);
  run.write("best-deck.json", spec);
  return { deckRef, reportRef };
}

function constraintLines(c: DeckConstraints): string[] {
  const out: string[] = [];
  const list = Object.entries(c.include ?? {}).map(([id, n]) => `${n}x ${card(id).name}`);
  if (list.length > 0) out.push(`Had to include: ${list.join(", ")}.`);
  if ((c.exclude ?? []).length > 0) out.push(`Had to leave out: ${c.exclude!.map((id) => card(id).name).join(", ")}.`);
  if (c.champion !== undefined) out.push(`Champion kept: ${card(c.champion).name}.`);
  if (c.runes !== undefined) out.push(`Runes kept: ${Object.entries(c.runes).map(([d, n]) => `${n} ${d}`).join(", ")}.`);
  if ((c.battlefields ?? []).length > 0) out.push(`Battlefields kept: ${c.battlefields!.map((id) => card(id).name).join(", ")}.`);
  return out;
}

function prepare(req: JobRequest): Prepared {
  const kind = req.kind as JobKind;
  if (!["test", "build", "complete", "doctor"].includes(kind)) throw new BuilderError(400, `No such job: ${String(req.kind)}`);
  const effort: Effort = req.effort === "standard" || req.effort === "deep" ? req.effort : "quick";
  const agent = pilotSpec(req.pilot ?? "greedy");
  const { decks: field, skipped, label } = resolveField(req.field);
  const opponents = field.map((f: FieldDeck) => f.spec);
  const seed = typeof req.seed === "number" ? req.seed : Date.now() % 1_000_000;
  const constraints = parseConstraints(req.constraints);
  const base = {
    id: `builder-${kind}-${stamp()}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    status: "queued" as JobStatus,
    created: new Date().toISOString(),
    progress: { done: 0, total: 0, phase: "Waiting for its turn" },
    log: [],
    fieldLabel: `${label}, ${field.length} ${field.length === 1 ? "deck" : "decks"}`,
    skippedField: skipped,
    pilot: String(req.pilot ?? "greedy"),
    effort,
  };
  const note = [
    `**${ROUGH_NOTE}**`,
    "",
    `Field: ${label} (${opponents.map((o) => o.name).join(", ")}).${skipped.length > 0 ? ` Left out as not legal: ${skipped.join(", ")}.` : ""} Pilot \`${agent}\`. Seed ${seed}.`,
    "",
  ];

  if (kind === "test") {
    const deck = parseSpec(req.spec);
    requireLegal(deck);
    const games = req.sizes?.games ?? EFFORTS.test[effort].games;
    return {
      job: { ...base, title: `Test: ${deck.name}` },
      run: async (pool, hooks, run) => {
        const r = await testDeck({ deck, field, agent, gamesPerOpp: games, seed, run, pool, keepFull: KEEP_FULL }, hooks);
        run.write("report.md", [...note, r.report].join("\n"));
        return { wins: r.wins, games: r.games, lo: r.lo, hi: r.hi, matchups: r.matchups, unfinished: r.unfinished, failed: r.failed, spec: deck, run: run.path };
      },
    };
  }

  if (kind === "doctor") {
    const deck = parseSpec(req.spec);
    requireLegal(deck);
    requireSatisfiable(deck.legend, constraints);
    if (!satisfies(deck, constraints)) throw new BuilderError(400, "This deck does not meet its own constraints: add the required cards or remove the excluded ones first.");
    const e = { ...EFFORTS.doctor[effort], ...req.sizes };
    // Two games per opponent per change in the first round, on half the budget.
    const maxCandidates = Math.max(8, Math.floor(e.budget / 2 / (opponents.length * 2)));
    return {
      job: { ...base, title: `Doctor: ${deck.name}` },
      run: async (pool, hooks, run) => {
        const r = await coachDeck({ deck, opponents, agents: [agent, agent], run, pool, budget: e.budget, climbs: e.climb, confirmGames: e.confirm, seed, constraints, maxCandidates }, hooks);
        const report = [...note, ...constraintLines(constraints), "", r.report].join("\n");
        const improved = { ...r.improved, name: `${deck.name} (doctor)` };
        const saved = saveBuilt(run, kind, improved, report);
        return { ...saved, spec: improved, changes: r.path, baseline: r.baseline, finalists: r.finalists, candidates: r.candidates, failed: r.failedGames, run: run.path };
      },
    };
  }

  // "Build for me" starts from nothing but a Legend; "Complete my deck" from the draft.
  const draft = kind === "complete" ? parseSpec(req.spec) : null;
  const legendId = draft?.legend ?? String(req.legend ?? "");
  if (legendId === "") throw new BuilderError(400, "Choose a Legend first.");
  requireSatisfiable(legendId, constraints);
  const legend = card(legendId);
  const e = { ...EFFORTS.search[effort], ...req.sizes };
  const name = kind === "complete" ? `${draft!.name} (completed)` : `${legend.name} (built ${new Date().toISOString().slice(0, 10)})`;
  const hasConstraints = Object.keys(constraints).length > 0;
  return {
    job: { ...base, title: kind === "complete" ? `Complete: ${draft!.name}` : `Build: ${legend.name}` },
    run: async (pool, hooks, run) => {
      const r = await evolveDeck(
        {
          legend: legendId,
          opponents,
          agents: [agent, agent],
          run,
          pool,
          popSize: e.pop,
          gens: e.gens,
          gamesPerOpp: e.games,
          finalGames: e.final,
          seed,
          constraints,
          champName: name,
          keepFull: KEEP_FULL,
          // Plain `randomDeck` when nothing is pinned down.
          ...(draft !== null
            ? { seedDeck: (x) => completeDeck(draft, x, constraints) }
            : hasConstraints
              ? { seedDeck: (x) => completeDeck({ legend: legendId }, x, constraints) }
              : {}),
        },
        hooks,
      );
      const side = roughSideboard(r.champion, r.runnersUp, constraints);
      const [lo, hi] = wilson(r.wins, r.games);
      const report = [
        ...note,
        ...constraintLines(constraints),
        "",
        r.report,
        "",
        "## Sideboard",
        "",
        side.added.length > 0
          ? `Rough and untested: the cards that nearly made the deck (${side.added.join(", ")}). Sideboard plans and the guide come with plan section B8.`
          : "No cards were added to the sideboard.",
      ].join("\n");
      const saved = saveBuilt(run, kind, side.spec, report);
      return { ...saved, spec: side.spec, wins: r.wins, games: r.games, lo, hi, matchups: matchupRows(r.matchups), sideboardAdded: side.added, failed: r.failedGames, run: run.path };
    },
  };
}

export class JobManager {
  private jobs = new Map<string, Job>();
  private runners = new Map<string, Prepared["run"]>();
  private queue: string[] = [];
  private running: { id: string; pool: GamePool | null; stop: boolean } | null = null;
  private lastSaved = 0;
  /** Resolves when nothing is queued or running; the tests wait on it. */
  private settled: Promise<void> = Promise.resolve();

  constructor() {
    this.loadOld();
  }

  /** Earlier jobs from `runs/`. One that was going when the server stopped did not finish. */
  private loadOld(): void {
    if (!existsSync("runs")) return;
    for (const dir of readdirSync("runs")) {
      if (!dir.startsWith("builder-")) continue;
      const file = join("runs", dir, "job.json");
      if (!existsSync(file)) continue;
      try {
        const job = JSON.parse(readFileSync(file, "utf8")) as Job;
        if (job.status === "queued" || job.status === "running") {
          job.status = "interrupted";
          job.progress.phase = "The server stopped before this job finished";
          writeFileSync(file, JSON.stringify(job, null, 2));
        }
        this.jobs.set(job.id, job);
      } catch {
        continue;
      }
    }
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.created.localeCompare(a.created)).slice(0, 40);
  }

  get(id: string): Job {
    const job = this.jobs.get(id);
    if (job === undefined) throw new BuilderError(404, `No such job: ${id}`);
    return job;
  }

  submit(req: JobRequest): Job {
    const { job, run } = prepare(req);
    new RunDir("builder", job.id);
    this.jobs.set(job.id, job);
    this.runners.set(job.id, run);
    this.queue.push(job.id);
    this.save(job, true);
    this.pump();
    return job;
  }

  /** Ask a job to stop. One still waiting never starts; a running one ends within moments. */
  async cancel(id: string): Promise<Job> {
    const job = this.get(id);
    if (job.status === "queued") {
      this.queue = this.queue.filter((q) => q !== id);
      this.finish(job, "cancelled");
    } else if (job.status === "running" && this.running?.id === id) {
      job.progress.phase = "Stopping";
      this.running.stop = true;
      await this.running.pool?.abort();
    }
    return job;
  }

  async idle(): Promise<void> {
    while (this.running !== null || this.queue.length > 0) await this.settled;
  }

  private pump(): void {
    if (this.running !== null) return;
    const id = this.queue.shift();
    if (id === undefined) return;
    this.settled = this.execute(id).finally(() => {
      this.running = null;
      this.pump();
    });
  }

  private async execute(id: string): Promise<void> {
    const job = this.jobs.get(id)!;
    const runner = this.runners.get(id)!;
    this.runners.delete(id);
    this.running = { id, pool: null, stop: false };
    job.status = "running";
    job.started = new Date().toISOString();
    job.progress.phase = "Starting the game workers";
    this.save(job, true);
    const state = this.running;
    const hooks: SearchHooks = {
      log: (line) => {
        job.log.push(line);
        if (job.log.length > 30) job.log.shift();
      },
      progress: ({ done, total, phase }) => {
        if (!state.stop) job.progress = { done, total, phase };
        this.save(job);
      },
      stopped: () => state.stop,
    };
    let pool: GamePool | null = null;
    try {
      pool = new GamePool();
      state.pool = pool;
      job.result = await runner(pool, hooks, new RunDir("builder", id));
      this.finish(job, "done");
    } catch (err) {
      if (err instanceof Stopped || state.stop) this.finish(job, "cancelled");
      else {
        job.error = (err as Error).message;
        this.finish(job, "failed");
      }
    } finally {
      await pool?.close();
    }
  }

  private finish(job: Job, status: JobStatus): void {
    job.status = status;
    job.finished = new Date().toISOString();
    if (status === "done") job.progress = { done: job.progress.total, total: job.progress.total, phase: "Finished" };
    else if (status === "cancelled") job.progress.phase = "Stopped";
    else if (status === "failed") job.progress.phase = "Failed";
    this.save(job, true);
  }

  /** At most once a second while games are finishing; always on a change of state. */
  private save(job: Job, force = false): void {
    const now = Date.now();
    if (!force && now - this.lastSaved < 1000) return;
    this.lastSaved = now;
    const dir = join("runs", job.id);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  }
}
