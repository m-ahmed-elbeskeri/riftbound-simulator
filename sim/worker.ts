import { parentPort, workerData } from "node:worker_threads";
import { clearModelCache, makeAgent } from "./agents/index.js";
import { runGame } from "./game.js";
import type { PolicySample, Sample } from "./game.js";
import { clearPolicyCache } from "./policy.js";
import { clearEntityNetCache } from "./entitynet.js";
import type { GameTask } from "./pool.js";
import { loadModel } from "./value.js";

const modelPath = (workerData as { modelPath: string }).modelPath;
let model = loadModel(modelPath);

parentPort!.on("message", (msg: { type: "game"; task: GameTask } | { type: "reload" }) => {
  if (msg.type === "reload") {
    model = loadModel(modelPath);
    clearModelCache();
    clearPolicyCache();
    clearEntityNetCache();
    return;
  }
  const { task } = msg;
  // A game that throws is reported back as that game's failure. Left uncaught
  // it would end this worker, and a pool that has lost every worker never
  // finishes its queue.
  try {
    play(task);
  } catch (error) {
    parentPort!.postMessage({ task, error: (error as Error).stack ?? String(error) });
  }
});

function play(task: GameTask): void {
  const samples: Sample[] | undefined = task.samples === true ? [] : undefined;
  const policyData: PolicySample[] | undefined = task.policyData === true ? [] : undefined;
  const rec = runGame({
    seed: task.seed,
    decks: task.decks,
    agents: [makeAgent(task.agents[0], model), makeAgent(task.agents[1], model)],
    model,
    recordMoves: task.keep === "full",
    ...(samples !== undefined ? { samples } : {}),
    ...(policyData !== undefined ? { policyData } : {}),
    ...(task.maxSteps !== undefined ? { maxSteps: task.maxSteps } : {}),
    ...(task.picks !== undefined ? { picks: task.picks } : {}),
    ...(task.entities === true ? { entities: true } : {}),
  });
  if (task.keep === "summary") {
    rec.actions = [];
    rec.moves = [];
  }
  parentPort!.postMessage({ task, rec, ...(samples !== undefined ? { samples } : {}), ...(policyData !== undefined ? { policyData } : {}) });
}
