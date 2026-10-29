import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { FEATURE_NAMES, N_FEATURES, features } from "./features.js";
import type { FeatureName } from "./features.js";
import { victoryScore } from "./engine.js";
import type { GameState, PlayerId } from "./engine.js";
import { mlpPredict, widenInputs } from "./nn.js";
import { entityValueOf, loadEntityNet } from "./entitynet.js";
import type { EntityNet } from "./entitynet.js";
import type { Mlp } from "./nn.js";

/**
 * P(win | position) as a logistic model over `features`. Starts from
 * hand-set weights; `npm run train` refits it on self-play logs, and every
 * agent that evaluates positions picks the fitted one up from
 * `models/value.json`. That file is the loop: play → log → fit → play better.
 */
export interface ValueModel {
  version: number;
  weights: number[];
  names: string[];
  trainedOn?: { samples: number; games: number; logLoss: number; accuracy: number; at: string };
  /** When present, the network is the evaluator and `weights` are only a fallback. */
  mlp?: Mlp;
  /** Feature names the network was trained on, in its input order. */
  mlpFeatures?: string[];
  /** When present, the entity network (sim/entitynet.ts) is the evaluator. */
  entity?: EntityNet;
  /** `false` turns the hold-threat check in `value` off (agent spec `hold=0`, for A/B tests). */
  holdCheck?: boolean;
}

const HAND_TUNED: Partial<Record<FeatureName, number>> = {
  pointsMe: 5,
  pointsOpp: -5,
  toWinMe: 1.5,
  toWinOpp: -1.5,
  bfControlMe: 0.7,
  bfControlOpp: -0.7,
  unitsBfMe: 0.4,
  unitsBfOpp: -0.4,
  mightBfMe: 1.2,
  mightBfOpp: -1.2,
  mightBaseMe: 0.6,
  mightBaseOpp: -0.6,
  unitsBaseMe: 0.2,
  unitsBaseOpp: -0.2,
  gearMe: 0.2,
  gearOpp: -0.2,
  handMe: 0.5,
  handOpp: -0.5,
  runesMe: 1.2,
  runesOpp: -1.2,
  championInZoneMe: -0.1,
  championInZoneOpp: 0.1,
  facedownMe: 0.15,
  facedownOpp: -0.15,
  xpMe: 0.3,
  xpOpp: -0.3,
  deckMe: 0.1,
  deckOpp: -0.1,
};

export function handTuned(): ValueModel {
  return {
    version: 0,
    names: [...FEATURE_NAMES],
    weights: FEATURE_NAMES.map((n) => HAND_TUNED[n] ?? 0),
  };
}

export const DEFAULT_MODEL_PATH = "models/value.json";

export function loadModel(path = DEFAULT_MODEL_PATH): ValueModel {
  if (!existsSync(path)) return handTuned();
  const raw = JSON.parse(readFileSync(path, "utf8")) as ValueModel & { kind?: string };
  // An entity network file: the network evaluates, hand-tuned weights stand behind it.
  if (raw.kind === "entity-value") {
    const net = loadEntityNet(path);
    return net === null ? handTuned() : { ...handTuned(), version: 1, entity: net };
  }
  const model = raw as ValueModel;
  // A model fitted against an older feature list is realigned by name, so
  // adding a feature doesn't silently scramble every weight after it.
  if (model.names.join() !== FEATURE_NAMES.join()) {
    const byName = new Map(model.names.map((n, i) => [n, model.weights[i] ?? 0]));
    model.weights = FEATURE_NAMES.map((n) => byName.get(n) ?? HAND_TUNED[n] ?? 0);
    model.names = [...FEATURE_NAMES];
  }
  // Likewise a network: widened to today's features, new inputs at zero weight.
  const known = new Set<string>(FEATURE_NAMES);
  if (model.mlp !== undefined && model.mlpFeatures !== undefined && model.mlpFeatures.join() !== FEATURE_NAMES.join() && model.mlpFeatures.every((n) => known.has(n))) {
    model.mlp = widenInputs(model.mlp, model.mlpFeatures, FEATURE_NAMES);
    model.mlpFeatures = [...FEATURE_NAMES];
  }
  return model;
}

export function saveModel(model: ValueModel, path = DEFAULT_MODEL_PATH): void {
  writeFileSync(path, JSON.stringify(model, null, 2));
}

export const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

/** Where each of the network's inputs lives in the current feature vector. */
const inputMaps = new WeakMap<ValueModel, number[]>();
function inputMap(model: ValueModel): number[] {
  let map = inputMaps.get(model);
  if (map === undefined) {
    const names = model.mlpFeatures ?? [...FEATURE_NAMES];
    map = names.map((n) => FEATURE_NAMES.indexOf(n as FeatureName));
    inputMaps.set(model, map);
  }
  return map;
}

export function predict(model: ValueModel, f: Float64Array): number {
  if (model.mlp !== undefined) {
    const map = inputMap(model);
    const x = new Float64Array(map.length);
    for (let i = 0; i < map.length; i += 1) x[i] = map[i]! >= 0 ? f[map[i]!]! : 0;
    return mlpPredict(model.mlp, x);
  }
  let z = 0;
  for (let i = 0; i < N_FEATURES; i += 1) z += (model.weights[i] ?? 0) * f[i]!;
  return sigmoid(z);
}

/**
 * The player who wins at the start of their next turn on holds alone, if the
 * board stays as it is: the one not on turn, whose points plus the
 * battlefields they control uncontested reach the Victory Score (R470: each
 * held battlefield scores as their turn begins; R471.1.a.1: a hold may be the
 * winning point).
 */
export function holdThreat(state: GameState): PlayerId | null {
  for (const p of state.turnOrder) {
    if (p === state.turn.player) continue;
    let held = 0;
    for (const id of state.battlefieldOrder) {
      const b = state.battlefields[id];
      if (b !== undefined && b.controller === p && b.contestedBy == null) held += 1;
    }
    if (held > 0 && (state.players[p]?.points ?? 0) + held >= victoryScore(state)) return p;
  }
  return null;
}

/** What a position is worth to a player who loses as their turn ends unless the board changes. */
const UNDER_HOLD_THREAT = 0.04;

export function value(model: ValueModel, state: GameState, me: PlayerId): number {
  if (state.winner !== null) return state.winner === me ? 1 : 0;
  const v = model.entity !== undefined ? entityValueOf(model.entity, state, me) : predict(model, features(state, me));
  // The networks rate "the opponent is on 7 and holds a battlefield" as a bad
  // position, not as a lost one, so the search spent the last turn on moves
  // that left the hold standing (five of nine test games ended that way).
  // This is a fact of the rules, one step past where the search stops: while
  // the hold stands, the position is worth what ending the turn is worth.
  if (model.holdCheck !== false && state.turn.player === me) {
    const threat = holdThreat(state);
    if (threat !== null && threat !== me) return Math.min(v, UNDER_HOLD_THREAT);
  }
  return v;
}

/**
 * Fit by full-batch gradient descent with L2 — a few thousand to a few hundred
 * thousand rows of ~36 features, which this handles in seconds without a
 * dependency. Samples from late in a game carry more signal about the result,
 * but early ones are what the agent most needs to judge, so all count equally.
 */
export function fit(
  xs: Float64Array[],
  ys: number[],
  opts: { epochs?: number; lr?: number; l2?: number; init?: ValueModel; holdout?: number } = {},
): { model: ValueModel; logLoss: number; accuracy: number; trainLoss: number } {
  const epochs = opts.epochs ?? 400;
  const lr = opts.lr ?? 0.5;
  const l2 = opts.l2 ?? 1e-4;
  const cut = Math.floor(xs.length * (1 - (opts.holdout ?? 0.15)));
  const w = [...(opts.init ?? handTuned()).weights];
  const m = new Array(N_FEATURES).fill(0);
  const v = new Array(N_FEATURES).fill(0);
  const b1 = 0.9;
  const b2 = 0.999;
  let trainLoss = 0;

  for (let epoch = 1; epoch <= epochs; epoch += 1) {
    const grad = new Array(N_FEATURES).fill(0);
    trainLoss = 0;
    for (let i = 0; i < cut; i += 1) {
      const x = xs[i]!;
      let z = 0;
      for (let j = 0; j < N_FEATURES; j += 1) z += w[j]! * x[j]!;
      const p = sigmoid(z);
      const y = ys[i]!;
      trainLoss -= y * Math.log(p + 1e-9) + (1 - y) * Math.log(1 - p + 1e-9);
      const e = p - y;
      for (let j = 0; j < N_FEATURES; j += 1) grad[j] += e * x[j]!;
    }
    trainLoss /= Math.max(1, cut);
    // Adam: the features sit on very different scales, and plain descent crawls.
    for (let j = 0; j < N_FEATURES; j += 1) {
      const g = grad[j]! / Math.max(1, cut) + l2 * w[j]!;
      m[j] = b1 * m[j]! + (1 - b1) * g;
      v[j] = b2 * v[j]! + (1 - b2) * g * g;
      const mh = m[j]! / (1 - b1 ** epoch);
      const vh = v[j]! / (1 - b2 ** epoch);
      w[j] = w[j]! - (lr * 0.1 * mh) / (Math.sqrt(vh) + 1e-8);
    }
  }

  let loss = 0;
  let correct = 0;
  const n = xs.length - cut;
  const model: ValueModel = { version: (opts.init?.version ?? 0) + 1, names: [...FEATURE_NAMES], weights: w };
  for (let i = cut; i < xs.length; i += 1) {
    const p = predict(model, xs[i]!);
    const y = ys[i]!;
    loss -= y * Math.log(p + 1e-9) + (1 - y) * Math.log(1 - p + 1e-9);
    if ((p >= 0.5 ? 1 : 0) === y) correct += 1;
  }
  return { model, logLoss: loss / Math.max(1, n), accuracy: correct / Math.max(1, n), trainLoss };
}
