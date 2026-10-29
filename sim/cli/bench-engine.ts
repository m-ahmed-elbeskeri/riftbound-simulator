/**
 * `npx tsx sim/cli/bench-engine.ts [games=100] [seed=1] [maxSteps=4000]`
 *
 * The engine's own speed, the baseline a faster engine has to beat: random
 * against random on the proper decks (every pairing, mirrors included), one
 * core, nothing logged. Reports games and decisions per second, and how the
 * time splits between generating the legal moves (which applies every
 * candidate action to check it, so it is most of the engine's work) and the
 * rest (the agent's pick and moving on to the chosen state).
 */
import { randomAgent } from "../agents/index.js";
import { startGame } from "../engine.js";
import { properDecks } from "../logs.js";
import { legalMoves, whoActs } from "../moves.js";
import { mix, rng } from "../rng.js";
import { duelSetup } from "../setup.js";

const games = Number(process.argv[2] ?? 100);
const seed = Number(process.argv[3] ?? 1);
const maxSteps = Number(process.argv[4] ?? 4000);
const decks = properDecks();
const agent = randomAgent();

let decisions = 0;
let candidates = 0;
let unfinished = 0;
let errors = 0;
let legalMs = 0;
const gameMs: number[] = [];
const gameSteps: number[] = [];
const t0 = performance.now();

for (let g = 0; g < games; g += 1) {
  const a = decks[g % decks.length]!;
  const b = decks[Math.floor(g / decks.length) % decks.length]!;
  const g0 = performance.now();
  const started = startGame(duelSetup(a, b, seed * 100_000 + g));
  if (!started.ok) {
    errors += 1;
    continue;
  }
  let state = started.state;
  const r = rng(mix(seed * 100_000 + g, 0xa11ce));
  let step = 0;
  for (; step < maxSteps && state.winner === null; step += 1) {
    let actor = whoActs(state);
    const l0 = performance.now();
    let moves = legalMoves(state, actor);
    if (moves.length === 0) {
      for (const p of state.turnOrder) {
        moves = legalMoves(state, p);
        if (moves.length > 0) {
          actor = p;
          break;
        }
      }
    }
    legalMs += performance.now() - l0;
    if (moves.length === 0) {
      errors += 1;
      break;
    }
    candidates += moves.length;
    const move = moves[agent.choose(state, actor, moves, r)] ?? moves[0]!;
    state = move.next;
  }
  if (state.winner === null) unfinished += 1;
  decisions += step;
  gameSteps.push(step);
  gameMs.push(performance.now() - g0);
  if ((g + 1) % 10 === 0) process.stdout.write(`  ${g + 1}/${games} ${((performance.now() - t0) / 1000).toFixed(0)}s\n`);
}

const s = (performance.now() - t0) / 1000;
const sorted = (xs: number[]) => [...xs].sort((x, y) => x - y);
const median = (xs: number[]) => sorted(xs)[Math.floor(xs.length / 2)] ?? 0;
console.log(`random vs random, ${games} games on ${decks.map((d) => d.legend).join(", ")}, one core, seed ${seed}`);
console.log(`  ${(games / s).toFixed(2)} games/s  ${(decisions / s).toFixed(0)} decisions/s  (${s.toFixed(1)}s in all)`);
console.log(`  ${(decisions / games).toFixed(0)} decisions/game (median ${median(gameSteps)}), ${(candidates / decisions).toFixed(1)} legal moves per decision`);
console.log(`  game time: median ${median(gameMs).toFixed(0)}ms, slowest ${Math.max(...gameMs).toFixed(0)}ms`);
console.log(`  legal-move generation ${((100 * legalMs) / (s * 1000)).toFixed(0)}% of the time`);
console.log(`  unfinished (hit ${maxSteps} decisions) ${unfinished}, errors ${errors}`);
