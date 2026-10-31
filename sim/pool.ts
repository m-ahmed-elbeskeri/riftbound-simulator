import { cpus, freemem } from "node:os";
import { Worker } from "node:worker_threads";
import type { DeckSpec } from "./deck.js";
import type { GameRecord, PolicySample, Sample } from "./game.js";

export interface GameTask {
  seed: number;
  decks: [DeckSpec, DeckSpec];
  agents: [string, string];
  /** "full" keeps actions + move records (for replays and insight mining). */
  keep: "summary" | "full";
  samples?: boolean;
  /** Return search results for policy training. */
  policyData?: boolean;
  /** Record the board as entities with samples (entity network training). */
  entities?: boolean;
  maxSteps?: number;
  /** Battlefield each seat chose; random by seed when absent. */
  picks?: [string | undefined, string | undefined];
}

export interface GameResult {
  task: GameTask;
  rec: GameRecord;
  samples?: Sample[];
  policyData?: PolicySample[];
}

export const defaultWorkers = (): number =>
  process.env.WORKERS === "auto" ? autoWorkers() : Math.max(1, Number(process.env.WORKERS ?? cpus().length - 1));

/**
 * `WORKERS=auto`: up to one worker per physical core (searches are timed, so
 * two sharing a core each get fewer simulations). Past 6, only as many as free
 * memory holds, at ~150MB a worker with 1.5GB kept back for the trainer.
 */
export function autoWorkers(): number {
  const logical = cpus().length;
  const physical = logical >= 4 ? Math.floor(logical / 2) : logical;
  const byMemory = Math.floor((freemem() / 2 ** 20 - 1536) / 150);
  // Never below 6, what training ran with before this existed.
  return Math.min(physical, Math.max(6, byMemory));
}

/**
 * Plays games on worker threads. Each worker loads the rules engine once and
 * the value model from disk, so `reloadModel()` after a training step is all
 * it takes for every agent to start playing with the new weights.
 */
export class GamePool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: { task: GameTask; resolve: (r: GameResult) => void; reject: (e: Error) => void }[] = [];
  private busy = new Map<Worker, { resolve: (r: GameResult) => void; reject: (e: Error) => void; task: GameTask }>();

  constructor(size = defaultWorkers(), modelPath = "models/value.json") {
    for (let i = 0; i < size; i += 1) {
      // Under tsx the worker needs the loader registered first; in the
      // prebuilt bundle (npm run build:sim) the worker is plain JS beside us.
      const entry = import.meta.url.endsWith(".ts") ? "./worker-entry.mjs" : "./worker.mjs";
      const w = new Worker(new URL(entry, import.meta.url), {
        workerData: { modelPath },
      });
      w.on("message", (msg: GameResult | { task: GameTask; error: string }) => {
        const job = this.busy.get(w);
        this.busy.delete(w);
        this.idle.push(w);
        // A game that threw: its promise rejects, the worker carries on.
        if ("error" in msg) job?.reject(new Error(msg.error));
        else job?.resolve(msg);
        this.pump();
      });
      w.on("error", (err) => {
        const job = this.busy.get(w);
        this.busy.delete(w);
        job?.reject(err);
      });
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  get size(): number {
    return this.workers.length;
  }

  play(task: GameTask): Promise<GameResult> {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.pump();
    });
  }

  async playAll(tasks: GameTask[], onResult?: (r: GameResult, done: number) => void): Promise<GameResult[]> {
    let done = 0;
    return Promise.all(
      tasks.map((t) =>
        this.play(t).then((r) => {
          done += 1;
          onResult?.(r, done);
          return r;
        }),
      ),
    );
  }

  /**
   * Stop starting queued games: each one resolves as `null`. Games already on
   * a worker finish normally. For a match whose result is already decided.
   */
  dropQueued(): void {
    const dropped = this.queue.splice(0);
    for (const job of dropped) (job.resolve as (r: GameResult | null) => void)(null);
  }

  /**
   * Stop now: queued games and games on a worker all resolve as `null`, and
   * the workers are gone. For a cancelled job, where a search game can take
   * minutes to finish on its own.
   */
  async abort(): Promise<void> {
    this.dropQueued();
    const running = [...this.busy.values()];
    this.busy.clear();
    this.idle = [];
    await this.close();
    for (const job of running) (job.resolve as (r: GameResult | null) => void)(null);
  }

  reloadModel(): void {
    for (const w of this.workers) w.postMessage({ type: "reload" });
  }

  private pump(): void {
    while (this.idle.length > 0 && this.queue.length > 0) {
      const w = this.idle.pop()!;
      const job = this.queue.shift()!;
      this.busy.set(w, job);
      w.postMessage({ type: "game", task: job.task });
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
