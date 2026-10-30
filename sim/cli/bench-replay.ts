/**
 * `npx tsx sim/cli/bench-replay.ts [--dir port/traces] [--rounds 1]`
 *
 * The TypeScript side of `rb-bench` (riftbound-rs/crates/rb-bench): replays
 * the same recorded games on one core, nothing hashed or logged, every action
 * through `applyAction` and `legalActions` at each decision, so the two
 * engines are compared on exactly the same work.
 */
import { readdirSync, readFileSync } from "node:fs";
import { legalActions } from "../../engine/src/legal.js";
import { applyAction } from "../engine.js";
import type { Action, GameState, PlayerId } from "../engine.js";
import { num, parseArgs } from "./args.js";

const args = parseArgs();
const dir = args.dir ?? "port/traces";
const rounds = num(args.rounds, 1);

interface Game {
  start: GameState;
  actor: PlayerId;
  steps: { actions: Action[]; next: PlayerId | null }[];
}

const games: Game[] = readdirSync(dir)
  .filter((f) => f.endsWith(".jsonl"))
  .sort()
  .map((f) => {
    const game: Game = { start: undefined as unknown as GameState, actor: "p1", steps: [] };
    for (const line of readFileSync(`${dir}/${f}`, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      const v = JSON.parse(line) as { type: string; state: GameState; actor: PlayerId; actions: Action[]; next: PlayerId | null };
      if (v.type === "start") {
        game.start = v.state;
        game.actor = v.actor;
      } else if (v.type === "step") game.steps.push({ actions: v.actions, next: v.next });
    }
    return game;
  });

let apply = 0;
let legal = 0;
let actions = 0;
let decisions = 0;
let options = 0;
const t0 = performance.now();
for (let round = 0; round < rounds; round += 1) {
  for (const game of games) {
    let state = game.start;
    let t = performance.now();
    options += legalActions(state, game.actor).length;
    legal += performance.now() - t;
    decisions += 1;
    for (const step of game.steps) {
      for (const action of step.actions) {
        t = performance.now();
        const result = applyAction(state, action);
        apply += performance.now() - t;
        actions += 1;
        if (!result.ok) throw new Error(`a recorded action was refused: ${result.reason}`);
        state = result.state;
      }
      if (step.next !== null) {
        t = performance.now();
        options += legalActions(state, step.next).length;
        legal += performance.now() - t;
        decisions += 1;
      }
    }
  }
}
const total = (performance.now() - t0) / 1000;
const played = rounds * games.length;
console.log(`${played} games, ${decisions} decisions, ${actions} actions in ${total.toFixed(2)}s on one core`);
console.log(`  ${(played / total).toFixed(2)} games/s  ${(decisions / total).toFixed(0)} decisions/s`);
console.log(`  applyAction: ${((apply * 1000) / actions).toFixed(1)} us each (${(apply / (total * 10)).toFixed(0)}% of the time)`);
console.log(`  legalActions: ${((legal * 1000) / decisions).toFixed(1)} us each (${(legal / (total * 10)).toFixed(0)}% of the time), ${(options / decisions).toFixed(1)} options per decision`);
