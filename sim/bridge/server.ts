/**
 * JSON-lines environment server for training outside Node (Python, PyTorch).
 * One request per line on stdin, one response per line on stdout.
 *
 *   {"cmd":"reset","decks":["vex","akali"],"seat":0,"opponent":"greedy","seed":1}
 *   {"cmd":"step","move":3}
 *   {"cmd":"info"}
 *
 * Observations are from the learner's seat: a board feature vector plus one
 * row per legal move (the features of the position that move leads to, after
 * the chain and showdown settle, and a one-hot of the move kind). A policy
 * scores each row and picks one — the action space is whatever is legal, so
 * no fixed-size action table is needed. The opponent's turns are played by a
 * built-in agent between steps. Reward is +1 / -1 at the end, 0 otherwise.
 */
import { createInterface } from "node:readline";
import { makeAgent, settle } from "../agents/index.js";
import type { Agent } from "../agents/index.js";
import { CARD_POOL } from "../cards.js";
import { startGame } from "../engine.js";
import type { GameState, PlayerId } from "../engine.js";
import { FEATURE_NAMES, features } from "../features.js";
import { SEAT } from "../game.js";
import { resolveDeck } from "../logs.js";
import { legalMoves, whoActs } from "../moves.js";
import type { Move, MoveKind } from "../moves.js";
import { rng } from "../rng.js";
import type { Rng } from "../rng.js";
import { duelSetup } from "../setup.js";
import { loadModel } from "../value.js";

const KINDS: MoveKind[] = ["play", "spell", "ability", "move", "hide", "pass", "focus", "endTurn", "decide"];
const CARD_IDS = [...CARD_POOL.keys()].sort();

let state: GameState | null = null;
let me: PlayerId = "p1";
let opponent: Agent = makeAgent("greedy");
let moves: Move[] = [];
let r: Rng = rng(1);
let steps = 0;
const model = loadModel();

function advanceOpponent(): void {
  while (state !== null && state.winner === null && steps < 5000) {
    const actor = whoActs(state);
    const ms = legalMoves(state, actor);
    if (actor === me) {
      moves = ms;
      return;
    }
    if (ms.length === 0) break;
    state = ms[opponent.choose(state, actor, ms, r)]!.next;
    steps += 1;
  }
  moves = [];
}

function observation() {
  const done = state === null || state.winner !== null || moves.length === 0;
  const reward = state?.winner == null ? 0 : state.winner === me ? 1 : -1;
  return {
    done,
    reward,
    turn: state?.turn.number ?? 0,
    points: state ? [state.players.p1!.points, state.players.p2!.points] : [0, 0],
    features: state ? [...features(state, me)] : [],
    moves: moves.map((m) => ({
      label: m.label,
      kind: m.kind,
      card: m.card ?? null,
      cardIndex: m.card !== undefined ? CARD_IDS.indexOf(m.card) : -1,
      features: [...features(settle(m.next), me), ...KINDS.map((k) => (k === m.kind ? 1 : 0))],
    })),
  };
}

function handle(req: { cmd: string; [k: string]: unknown }): unknown {
  switch (req.cmd) {
    case "info":
      return { features: FEATURE_NAMES, moveKinds: KINDS, cards: CARD_IDS };
    case "reset": {
      const decks = (req.decks as string[] | undefined) ?? ["vex", "rengar"];
      const seed = (req.seed as number | undefined) ?? Math.floor(Math.random() * 1e9);
      me = SEAT[(req.seat as number | undefined) ?? 0]!;
      opponent = makeAgent((req.opponent as string | undefined) ?? "greedy", model);
      r = rng(seed ^ 0x5eed);
      steps = 0;
      const started = startGame(duelSetup(resolveDeck(decks[0]!), resolveDeck(decks[1]!), seed));
      if (!started.ok) return { error: started.errors };
      state = started.state;
      advanceOpponent();
      return observation();
    }
    case "step": {
      const i = req.move as number;
      const m = moves[i];
      if (state === null || m === undefined) return { error: `no move ${i}` };
      state = m.next;
      steps += 1;
      advanceOpponent();
      return observation();
    }
    default:
      return { error: `unknown cmd ${req.cmd}` };
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (line.trim() === "") return;
  let out: unknown;
  try {
    out = handle(JSON.parse(line));
  } catch (err) {
    out = { error: (err as Error).message };
  }
  process.stdout.write(JSON.stringify(out) + "\n");
});
