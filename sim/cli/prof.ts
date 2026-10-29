// A fixed-work Yi mirror (sims cap, no clock) for timing and CPU profiling.
import { makeAgent } from "../agents/index.js";
import { runGame } from "../game.js";
import { resolveDeck } from "../logs.js";
import { handTuned } from "../value.js";

const spec = "gumbel:sims=16,ms=100000@value=models/exit6/best-value.json;policy=models/exit6/best-policy.json";
const d = resolveDeck("6");
const t0 = performance.now();
const rec = runGame({ seed: 7, decks: [d, d], agents: [makeAgent(spec), makeAgent(spec)], model: handTuned(), maxSteps: 60 });
console.log(`steps ${rec.steps}, turns ${rec.turns}, ${((performance.now() - t0) / 1000).toFixed(1)}s`);
