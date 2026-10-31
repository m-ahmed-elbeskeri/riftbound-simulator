import type { GamePool, GameResult, GameTask } from "../pool.js";

/** How a long deck search reports to whoever started it (the CLI or a viewer job). */
export interface SearchHooks {
  log?: (line: string) => void;
  /** Games finished so far, the games planned, and what is happening now. */
  progress?: (p: { done: number; total: number; phase: string }) => void;
  /** Asked between batches; true ends the search with `Stopped`. */
  stopped?: () => boolean;
}

export class Stopped extends Error {
  constructor() {
    super("stopped");
  }
}

/**
 * `pool.playAll` that survives a game that throws (it comes back `null` and is
 * counted, so a long search keeps its results) and notices a stop request.
 */
export async function playBatch(
  pool: GamePool,
  tasks: GameTask[],
  hooks: SearchHooks,
  onResult?: (r: GameResult, index: number) => void,
): Promise<{ results: (GameResult | null)[]; failed: number }> {
  if (hooks.stopped?.() === true) throw new Stopped();
  let failed = 0;
  const results = await Promise.all(
    tasks.map((task, i) =>
      pool
        .play(task)
        .then((r: GameResult | null) => {
          // `null`: the pool dropped this game because the job was stopped.
          if (r !== null) onResult?.(r, i);
          return r;
        })
        .catch((err: Error) => {
          failed += 1;
          hooks.log?.(`a game failed (seed ${task.seed}): ${err.message.split("\n")[0]}`);
          return null;
        }),
    ),
  );
  if (hooks.stopped?.() === true) throw new Stopped();
  return { results, failed };
}
