/**
 * A small multilayer perceptron for position evaluation: inputs are
 * standardised, hidden layers use tanh, the output is a sigmoid P(win).
 * Plain arrays and Adam — the sizes here (a few dozen inputs, two hidden
 * layers) train in seconds to minutes on self-play data without a dependency.
 */
import type { Rng } from "./rng.js";

export interface Mlp {
  kind: "mlp";
  sizes: number[]; // [inputs, h1, h2, ..., 1]
  /** weights[l][o * in + i], biases[l][o] */
  weights: number[][];
  biases: number[][];
  mean: number[];
  std: number[];
}

export function initMlp(sizes: number[], r: Rng): Mlp {
  const weights: number[][] = [];
  const biases: number[][] = [];
  for (let l = 0; l < sizes.length - 1; l += 1) {
    const nin = sizes[l]!;
    const nout = sizes[l + 1]!;
    const scale = Math.sqrt(1 / nin);
    weights.push(Array.from({ length: nin * nout }, () => (r() * 2 - 1) * scale * 1.7));
    biases.push(new Array(nout).fill(0));
  }
  return { kind: "mlp", sizes, weights, biases, mean: new Array(sizes[0]).fill(0), std: new Array(sizes[0]).fill(1) };
}

/**
 * The same network over a new input list: inputs are matched by name, and a
 * new input starts with zero weight, so the widened network computes exactly
 * what the old one did until training finds a use for it. This is how a
 * trained network survives new features without starting over.
 */
export function widenInputs(m: Mlp, oldNames: readonly string[], newNames: readonly string[]): Mlp {
  const from = newNames.map((n) => oldNames.indexOf(n));
  const nin = newNames.length;
  const oldIn = m.sizes[0]!;
  const h = m.sizes[1]!;
  const W0 = new Array<number>(nin * h).fill(0);
  for (let o = 0; o < h; o += 1) {
    for (let i = 0; i < nin; i += 1) if (from[i]! >= 0) W0[o * nin + i] = m.weights[0]![o * oldIn + from[i]!]!;
  }
  return {
    kind: "mlp",
    sizes: [nin, ...m.sizes.slice(1)],
    weights: [W0, ...m.weights.slice(1).map((w) => [...w])],
    biases: m.biases.map((b) => [...b]),
    mean: from.map((j) => (j >= 0 ? m.mean[j]! : 0)),
    std: from.map((j) => (j >= 0 ? m.std[j]! : 1)),
  };
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Forward pass; returns every layer's activations (index 0 = standardised input). */
function forward(m: Mlp, x: ArrayLike<number>): Float64Array[] {
  const acts: Float64Array[] = [];
  const x0 = new Float64Array(m.sizes[0]!);
  for (let i = 0; i < x0.length; i += 1) x0[i] = ((x[i] ?? 0) - m.mean[i]!) / m.std[i]!;
  acts.push(x0);
  for (let l = 0; l < m.weights.length; l += 1) {
    const nin = m.sizes[l]!;
    const nout = m.sizes[l + 1]!;
    const W = m.weights[l]!;
    const b = m.biases[l]!;
    const prev = acts[l]!;
    const out = new Float64Array(nout);
    const last = l === m.weights.length - 1;
    for (let o = 0; o < nout; o += 1) {
      let z = b[o]!;
      const row = o * nin;
      for (let i = 0; i < nin; i += 1) z += W[row + i]! * prev[i]!;
      out[o] = last ? z : Math.tanh(z);
    }
    acts.push(out);
  }
  return acts;
}

export function mlpPredict(m: Mlp, x: ArrayLike<number>): number {
  const acts = forward(m, x);
  return sigmoid(acts[acts.length - 1]![0]!);
}

/** Minibatch Adam on log-loss. Returns held-out log-loss and accuracy. */
export function trainMlp(
  m: Mlp,
  xs: Float64Array[],
  ys: number[],
  opts: { epochs?: number; lr?: number; batch?: number; l2?: number; holdout?: number; r: Rng; log?: (s: string) => void; onEpoch?: (epoch: number, epochs: number) => void },
): { logLoss: number; accuracy: number } {
  const epochs = opts.epochs ?? 25;
  const lr = opts.lr ?? 0.002;
  const batch = opts.batch ?? 256;
  const l2 = opts.l2 ?? 1e-5;
  const cut = Math.floor(xs.length * (1 - (opts.holdout ?? 0.1)));

  // Standardise on the training split.
  const n0 = m.sizes[0]!;
  const mean = new Array(n0).fill(0);
  const sq = new Array(n0).fill(0);
  for (let k = 0; k < cut; k += 1) for (let i = 0; i < n0; i += 1) mean[i] += xs[k]![i]! / cut;
  for (let k = 0; k < cut; k += 1) for (let i = 0; i < n0; i += 1) sq[i] += (xs[k]![i]! - mean[i]) ** 2 / cut;
  m.mean = mean;
  m.std = sq.map((v) => Math.max(1e-3, Math.sqrt(v)));

  const mW = m.weights.map((w) => new Float64Array(w.length));
  const vW = m.weights.map((w) => new Float64Array(w.length));
  const mB = m.biases.map((b) => new Float64Array(b.length));
  const vB = m.biases.map((b) => new Float64Array(b.length));
  let t = 0;
  const order = Array.from({ length: cut }, (_, i) => i);

  for (let epoch = 1; epoch <= epochs; epoch += 1) {
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(opts.r() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    let loss = 0;
    for (let start = 0; start < cut; start += batch) {
      const end = Math.min(cut, start + batch);
      const gW = m.weights.map((w) => new Float64Array(w.length));
      const gB = m.biases.map((b) => new Float64Array(b.length));
      for (let k = start; k < end; k += 1) {
        const idx = order[k]!;
        const acts = forward(m, xs[idx]!);
        const out = acts[acts.length - 1]![0]!;
        const p = sigmoid(out);
        const y = ys[idx]!;
        loss -= y * Math.log(p + 1e-9) + (1 - y) * Math.log(1 - p + 1e-9);
        // Backprop: dL/dz_out = p - y.
        let delta = new Float64Array([p - y]);
        for (let l = m.weights.length - 1; l >= 0; l -= 1) {
          const nin = m.sizes[l]!;
          const nout = m.sizes[l + 1]!;
          const prev = acts[l]!;
          const W = m.weights[l]!;
          const gw = gW[l]!;
          const gb = gB[l]!;
          const next = new Float64Array(nin);
          for (let o = 0; o < nout; o += 1) {
            const d = delta[o]!;
            gb[o] = gb[o]! + d;
            const row = o * nin;
            for (let i = 0; i < nin; i += 1) {
              gw[row + i] = gw[row + i]! + d * prev[i]!;
              next[i] = next[i]! + d * W[row + i]!;
            }
          }
          if (l > 0) for (let i = 0; i < nin; i += 1) next[i] = next[i]! * (1 - prev[i]! * prev[i]!); // tanh'
          delta = next;
        }
      }
      t += 1;
      const bs = end - start;
      const b1 = 0.9;
      const b2 = 0.999;
      const c1 = 1 - b1 ** t;
      const c2 = 1 - b2 ** t;
      for (let l = 0; l < m.weights.length; l += 1) {
        const W = m.weights[l]!;
        const gw = gW[l]!;
        for (let i = 0; i < W.length; i += 1) {
          const g = gw[i]! / bs + l2 * W[i]!;
          mW[l]![i] = b1 * mW[l]![i]! + (1 - b1) * g;
          vW[l]![i] = b2 * vW[l]![i]! + (1 - b2) * g * g;
          W[i] = W[i]! - (lr * (mW[l]![i]! / c1)) / (Math.sqrt(vW[l]![i]! / c2) + 1e-8);
        }
        const B = m.biases[l]!;
        const gb = gB[l]!;
        for (let i = 0; i < B.length; i += 1) {
          const g = gb[i]! / bs;
          mB[l]![i] = b1 * mB[l]![i]! + (1 - b1) * g;
          vB[l]![i] = b2 * vB[l]![i]! + (1 - b2) * g * g;
          B[i] = B[i]! - (lr * (mB[l]![i]! / c1)) / (Math.sqrt(vB[l]![i]! / c2) + 1e-8);
        }
      }
    }
    if (opts.log && (epoch % 5 === 0 || epoch === epochs)) opts.log(`    epoch ${epoch}: train log-loss ${(loss / cut).toFixed(4)}`);
    opts.onEpoch?.(epoch, epochs);
  }

  let loss = 0;
  let correct = 0;
  const n = xs.length - cut;
  for (let k = cut; k < xs.length; k += 1) {
    const p = mlpPredict(m, xs[k]!);
    const y = ys[k]!;
    loss -= y * Math.log(p + 1e-9) + (1 - y) * Math.log(1 - p + 1e-9);
    // Targets are blended (result and search value), so compare sides of 0.5.
    if ((p >= 0.5) === (y >= 0.5)) correct += 1;
  }
  return { logLoss: loss / Math.max(1, n), accuracy: correct / Math.max(1, n) };
}

// ---------------------------------------------------------------------------
// Policy: the same network shape scores each legal move; a softmax across the
// moves of one decision gives the move distribution. Trained to match the
// search's visit counts (expert iteration).
// ---------------------------------------------------------------------------

/** Raw (pre-sigmoid) output: the move's score/logit. */
export function mlpLogit(m: Mlp, x: ArrayLike<number>): number {
  const acts = forward(m, x);
  return acts[acts.length - 1]![0]!;
}

export function softmax(zs: number[]): number[] {
  const mx = Math.max(...zs);
  const es = zs.map((z) => Math.exp(z - mx));
  const s = es.reduce((a, b) => a + b, 0);
  return es.map((e) => e / s);
}

/** Accumulate gradients for one input given dL/d(output logit). */
function backprop(m: Mlp, acts: Float64Array[], dOut: number, gW: Float64Array[], gB: Float64Array[]): void {
  let delta = new Float64Array([dOut]);
  for (let l = m.weights.length - 1; l >= 0; l -= 1) {
    const nin = m.sizes[l]!;
    const nout = m.sizes[l + 1]!;
    const prev = acts[l]!;
    const W = m.weights[l]!;
    const gw = gW[l]!;
    const gb = gB[l]!;
    const next = new Float64Array(nin);
    for (let o = 0; o < nout; o += 1) {
      const d = delta[o]!;
      gb[o] = gb[o]! + d;
      const row = o * nin;
      for (let i = 0; i < nin; i += 1) {
        gw[row + i] = gw[row + i]! + d * prev[i]!;
        next[i] = next[i]! + d * W[row + i]!;
      }
    }
    if (l > 0) for (let i = 0; i < nin; i += 1) next[i] = next[i]! * (1 - prev[i]! * prev[i]!);
    delta = next;
  }
}

export interface PolicyExample {
  rows: number[][];
  /** Target distribution over the rows (visit counts, normalised). */
  target: number[];
}

export function trainPolicy(
  m: Mlp,
  data: PolicyExample[],
  opts: { epochs?: number; lr?: number; batch?: number; l2?: number; holdout?: number; r: Rng; log?: (s: string) => void; onEpoch?: (epoch: number, epochs: number) => void },
): { crossEntropy: number; agreement: number } {
  const epochs = opts.epochs ?? 15;
  const lr = opts.lr ?? 0.002;
  const batch = opts.batch ?? 64;
  const l2 = opts.l2 ?? 1e-5;
  const cut = Math.floor(data.length * (1 - (opts.holdout ?? 0.1)));

  // Standardise inputs over every training row.
  const n0 = m.sizes[0]!;
  const mean = new Array(n0).fill(0);
  const sq = new Array(n0).fill(0);
  let count = 0;
  for (let k = 0; k < cut; k += 1) for (const row of data[k]!.rows) { count += 1; for (let i = 0; i < n0; i += 1) mean[i] += row[i] ?? 0; }
  for (let i = 0; i < n0; i += 1) mean[i] /= Math.max(1, count);
  for (let k = 0; k < cut; k += 1) for (const row of data[k]!.rows) for (let i = 0; i < n0; i += 1) sq[i] += ((row[i] ?? 0) - mean[i]) ** 2;
  m.mean = mean;
  m.std = sq.map((v) => Math.max(1e-3, Math.sqrt(v / Math.max(1, count))));

  const mW = m.weights.map((w) => new Float64Array(w.length));
  const vW = m.weights.map((w) => new Float64Array(w.length));
  const mB = m.biases.map((b) => new Float64Array(b.length));
  const vB = m.biases.map((b) => new Float64Array(b.length));
  let t = 0;
  const order = Array.from({ length: cut }, (_, i) => i);

  for (let epoch = 1; epoch <= epochs; epoch += 1) {
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(opts.r() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    let loss = 0;
    for (let start = 0; start < cut; start += batch) {
      const end = Math.min(cut, start + batch);
      const gW = m.weights.map((w) => new Float64Array(w.length));
      const gB = m.biases.map((b) => new Float64Array(b.length));
      for (let k = start; k < end; k += 1) {
        const ex = data[order[k]!]!;
        const acts = ex.rows.map((row) => forward(m, row));
        const logits = acts.map((a) => a[a.length - 1]![0]!);
        const p = softmax(logits);
        for (let i = 0; i < p.length; i += 1) {
          loss -= (ex.target[i] ?? 0) * Math.log(p[i]! + 1e-9);
          backprop(m, acts[i]!, p[i]! - (ex.target[i] ?? 0), gW, gB);
        }
      }
      t += 1;
      const bs = end - start;
      const c1 = 1 - 0.9 ** t;
      const c2 = 1 - 0.999 ** t;
      for (let l = 0; l < m.weights.length; l += 1) {
        const W = m.weights[l]!;
        for (let i = 0; i < W.length; i += 1) {
          const g = gW[l]![i]! / bs + l2 * W[i]!;
          mW[l]![i] = 0.9 * mW[l]![i]! + 0.1 * g;
          vW[l]![i] = 0.999 * vW[l]![i]! + 0.001 * g * g;
          W[i] = W[i]! - (lr * (mW[l]![i]! / c1)) / (Math.sqrt(vW[l]![i]! / c2) + 1e-8);
        }
        const B = m.biases[l]!;
        for (let i = 0; i < B.length; i += 1) {
          const g = gB[l]![i]! / bs;
          mB[l]![i] = 0.9 * mB[l]![i]! + 0.1 * g;
          vB[l]![i] = 0.999 * vB[l]![i]! + 0.001 * g * g;
          B[i] = B[i]! - (lr * (mB[l]![i]! / c1)) / (Math.sqrt(vB[l]![i]! / c2) + 1e-8);
        }
      }
    }
    if (opts.log && (epoch % 5 === 0 || epoch === epochs)) opts.log(`    policy epoch ${epoch}: train cross-entropy ${(loss / Math.max(1, cut)).toFixed(4)}`);
    opts.onEpoch?.(epoch, epochs);
  }

  let ce = 0;
  let agree = 0;
  const n = data.length - cut;
  for (let k = cut; k < data.length; k += 1) {
    const ex = data[k]!;
    const p = softmax(ex.rows.map((row) => mlpLogit(m, row)));
    for (let i = 0; i < p.length; i += 1) ce -= (ex.target[i] ?? 0) * Math.log(p[i]! + 1e-9);
    const argP = p.indexOf(Math.max(...p));
    const argT = ex.target.indexOf(Math.max(...ex.target));
    if (argP === argT) agree += 1;
  }
  return { crossEntropy: ce / Math.max(1, n), agreement: agree / Math.max(1, n) };
}
