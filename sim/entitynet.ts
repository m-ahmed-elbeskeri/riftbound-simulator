import { existsSync, readFileSync } from "node:fs";
import { ENTITY_FEATURES, entities, HIDDEN, moveTag, N_ENTITY_FEATURES } from "./entities.js";
import type { EntitySet, MoveTag } from "./entities.js";
import type { GameState, PlayerId } from "./engine.js";
import { features } from "./features.js";

/**
 * The entity networks (python/entity_net.py) run in plain JavaScript: the
 * same operations in the same order, so the bot plays with exactly what
 * PyTorch trained. A parity test (sim.test.ts) checks the two agree.
 */
interface Linear {
  w: Float64Array; // out × in, row-major (PyTorch's layout)
  b: Float64Array;
  in: number;
  out: number;
}
interface Norm {
  w: Float64Array;
  b: Float64Array;
}
interface Block {
  ln1: Norm;
  q: Linear;
  k: Linear;
  v: Linear;
  o: Linear;
  ln2: Norm;
  f1: Linear;
  f2: Linear;
}
interface Encoder {
  emb: Float64Array; // vocab × D
  feat: Linear;
  cls: Float64Array;
  blocks: Block[];
  lnf: Norm;
}

export interface EntityNet {
  kind: "entity-value" | "entity-policy";
  D: number;
  heads: number;
  vocab: Map<string, number>;
  hidden: number;
  enc: Encoder;
  h1: Linear;
  h2: Linear;
  // value
  gmean?: Float64Array;
  gstd?: Float64Array;
  // policy
  row?: Linear;
  dest?: Float64Array; // 4 × D
  ak?: Linear;
  rmean?: Float64Array;
  rstd?: Float64Array;
}

type W = Record<string, number[] | number[][]>;
const flat = (x: number[] | number[][]): Float64Array => Float64Array.from((x as number[][]).flat ? (x as number[][]).flat() : (x as number[]));
const lin = (w: W, name: string): Linear => {
  const m = w[`${name}.weight`] as number[][];
  return { w: flat(m), b: flat(w[`${name}.bias`]!), out: m.length, in: m[0]!.length };
};
const norm = (w: W, name: string): Norm => ({ w: flat(w[`${name}.weight`]!), b: flat(w[`${name}.bias`]!) });

/**
 * A network trained before an entity feature was added reads today's rows:
 * its known columns keep their weights (matched by name), new ones start at
 * zero, so it plays exactly as it did until retrained.
 */
function widenFeat(l: Linear, names: string[] | undefined): Linear {
  if (names === undefined || names.join() === ENTITY_FEATURES.join()) return l;
  const from = new Map(names.map((n, i) => [n, i]));
  const w = new Float64Array(l.out * N_ENTITY_FEATURES);
  for (let o = 0; o < l.out; o += 1) {
    ENTITY_FEATURES.forEach((n, c) => {
      const k = from.get(n);
      if (k !== undefined) w[o * N_ENTITY_FEATURES + c] = l.w[o * l.in + k]!;
    });
  }
  return { ...l, w, in: N_ENTITY_FEATURES };
}

const cache = new Map<string, EntityNet | null>();

export function loadEntityNet(path: string): EntityNet | null {
  if (cache.has(path)) return cache.get(path)!;
  if (!existsSync(path)) {
    cache.set(path, null);
    return null;
  }
  const j = JSON.parse(readFileSync(path, "utf8")) as { kind: EntityNet["kind"]; arch: { D: number; heads: number; layers: number }; vocab: string[]; entityFeatures?: string[]; weights: W };
  const w = j.weights;
  const blocks: Block[] = [];
  for (let l = 0; l < j.arch.layers; l += 1) {
    const p = `enc.blocks.${l}`;
    blocks.push({ ln1: norm(w, `${p}.ln1`), q: lin(w, `${p}.q`), k: lin(w, `${p}.k`), v: lin(w, `${p}.v`), o: lin(w, `${p}.o`), ln2: norm(w, `${p}.ln2`), f1: lin(w, `${p}.f1`), f2: lin(w, `${p}.f2`) });
  }
  const vocab = new Map(j.vocab.map((n, i) => [n, i]));
  const net: EntityNet = {
    kind: j.kind,
    D: j.arch.D,
    heads: j.arch.heads,
    vocab,
    hidden: vocab.get(HIDDEN) ?? 0,
    enc: { emb: flat(w["enc.emb.weight"]!), feat: widenFeat(lin(w, "enc.feat"), j.entityFeatures), cls: flat(w["enc.cls"]!), blocks, lnf: norm(w, "enc.lnf") },
    h1: lin(w, "h1"),
    h2: lin(w, "h2"),
  };
  if (j.kind === "entity-value") {
    net.gmean = flat(w.gmean!);
    net.gstd = flat(w.gstd!);
  } else {
    net.row = lin(w, "row");
    net.dest = flat(w["dest.weight"]!);
    net.ak = lin(w, "ak");
    net.rmean = flat(w.rmean!);
    net.rstd = flat(w.rstd!);
  }
  cache.set(path, net);
  return net;
}

export function clearEntityNetCache(): void {
  cache.clear();
}

function apply(l: Linear, x: Float64Array, xo = 0, out = new Float64Array(l.out)): Float64Array {
  for (let o = 0; o < l.out; o += 1) {
    let z = l.b[o]!;
    const row = o * l.in;
    for (let i = 0; i < l.in; i += 1) z += l.w[row + i]! * x[xo + i]!;
    out[o] = z;
  }
  return out;
}

function layerNorm(n: Norm, x: Float64Array, xo: number, D: number, out: Float64Array, oo: number): void {
  let mean = 0;
  for (let i = 0; i < D; i += 1) mean += x[xo + i]!;
  mean /= D;
  let v = 0;
  for (let i = 0; i < D; i += 1) v += (x[xo + i]! - mean) ** 2;
  const inv = 1 / Math.sqrt(v / D + 1e-5);
  for (let i = 0; i < D; i += 1) out[oo + i] = (x[xo + i]! - mean) * inv * n.w[i]! + n.b[i]!;
}

/** The encoder: token states after the final LayerNorm ((n+1) × D, CLS first) and the pooled vector (2D). */
function encode(net: EntityNet, e: EntitySet): { out: Float64Array; n: number; pooled: Float64Array } {
  const { D, heads, enc } = net;
  const n = e.names.length;
  const T = n + 1;
  const x = new Float64Array(T * D);
  x.set(enc.cls, 0);
  const fr = new Float64Array(N_ENTITY_FEATURES);
  const tmp = new Float64Array(D);
  for (let t = 0; t < n; t += 1) {
    const id = net.vocab.get(e.names[t]!) ?? net.hidden;
    for (let k = 0; k < N_ENTITY_FEATURES; k += 1) fr[k] = e.feats[t * N_ENTITY_FEATURES + k]!;
    apply(enc.feat, fr, 0, tmp);
    for (let d = 0; d < D; d += 1) x[(t + 1) * D + d] = tmp[d]! + enc.emb[id * D + d]!;
  }
  const h = new Float64Array(T * D);
  const q = new Float64Array(T * D);
  const k = new Float64Array(T * D);
  const v = new Float64Array(T * D);
  const att = new Float64Array(T * D);
  const dh = D / heads;
  const scale = 1 / Math.sqrt(dh);
  const s = new Float64Array(T);
  const ff = new Float64Array(enc.blocks[0]?.f1.out ?? 0);
  const row = new Float64Array(D);
  for (const b of enc.blocks) {
    for (let t = 0; t < T; t += 1) layerNorm(b.ln1, x, t * D, D, h, t * D);
    for (let t = 0; t < T; t += 1) {
      apply(b.q, h, t * D, row);
      q.set(row, t * D);
      apply(b.k, h, t * D, row);
      k.set(row, t * D);
      apply(b.v, h, t * D, row);
      v.set(row, t * D);
    }
    for (let hd = 0; hd < heads; hd += 1) {
      const o0 = hd * dh;
      for (let t = 0; t < T; t += 1) {
        let mx = -Infinity;
        for (let u = 0; u < T; u += 1) {
          let z = 0;
          for (let d = 0; d < dh; d += 1) z += q[t * D + o0 + d]! * k[u * D + o0 + d]!;
          s[u] = z * scale;
          if (s[u]! > mx) mx = s[u]!;
        }
        let sum = 0;
        for (let u = 0; u < T; u += 1) {
          s[u] = Math.exp(s[u]! - mx);
          sum += s[u]!;
        }
        for (let d = 0; d < dh; d += 1) {
          let z = 0;
          for (let u = 0; u < T; u += 1) z += s[u]! * v[u * D + o0 + d]!;
          att[t * D + o0 + d] = z / sum;
        }
      }
    }
    for (let t = 0; t < T; t += 1) {
      apply(b.o, att, t * D, row);
      for (let d = 0; d < D; d += 1) x[t * D + d] = x[t * D + d]! + row[d]!;
    }
    for (let t = 0; t < T; t += 1) {
      layerNorm(b.ln2, x, t * D, D, h, t * D);
      apply(b.f1, h, t * D, ff);
      for (let i = 0; i < ff.length; i += 1) if (ff[i]! < 0) ff[i] = 0;
      apply(b.f2, ff, 0, row);
      for (let d = 0; d < D; d += 1) x[t * D + d] = x[t * D + d]! + row[d]!;
    }
  }
  const out = new Float64Array(T * D);
  for (let t = 0; t < T; t += 1) layerNorm(enc.lnf, x, t * D, D, out, t * D);
  const pooled = new Float64Array(2 * D);
  for (let d = 0; d < D; d += 1) pooled[d] = out[d]!;
  if (n > 0) {
    for (let t = 1; t < T; t += 1) for (let d = 0; d < D; d += 1) pooled[D + d] = pooled[D + d]! + out[t * D + d]!;
    for (let d = 0; d < D; d += 1) pooled[D + d] = pooled[D + d]! / n;
  }
  return { out, n, pooled };
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** P(win) for `me` from the entity value network. */
export function entityValue(net: EntityNet, e: EntitySet, glob: ArrayLike<number>): number {
  const { pooled } = encode(net, e);
  const G = net.gmean!.length;
  const z = new Float64Array(pooled.length + G);
  z.set(pooled, 0);
  for (let i = 0; i < G; i += 1) z[pooled.length + i] = ((glob[i] ?? 0) - net.gmean![i]!) / net.gstd![i]!;
  const h = apply(net.h1, z);
  for (let i = 0; i < h.length; i += 1) if (h[i]! < 0) h[i] = 0;
  return sigmoid(apply(net.h2, h)[0]!);
}

export function entityValueOf(net: EntityNet, state: GameState, me: PlayerId): number {
  return entityValue(net, entities(state, me), features(state, me));
}

/** One logit per candidate move from the entity policy network. */
export function entityPolicyLogits(net: EntityNet, e: EntitySet, rows: number[][], tags: MoveTag[]): number[] {
  const { D } = net;
  const { out, n, pooled } = encode(net, e);
  const emb = net.enc.emb;
  const id = (name: string) => net.vocab.get(name) ?? net.hidden;
  // Keys for the board tokens, once per decision.
  const keys = new Float64Array(n * D);
  const kr = new Float64Array(D);
  for (let t = 0; t < n; t += 1) {
    apply(net.ak!, out, (t + 1) * D, kr);
    keys.set(kr, t * D);
  }
  const R = net.rmean!.length;
  const r = new Float64Array(R);
  const q = new Float64Array(D);
  const z = new Float64Array(4 * D);
  const p = new Float64Array(Math.max(1, n));
  return rows.map((rowv, m) => {
    for (let i = 0; i < R; i += 1) r[i] = ((rowv[i] ?? 0) - net.rmean![i]!) / net.rstd![i]!;
    apply(net.row!, r, 0, q);
    const tag = tags[m] ?? { source: "", targets: [], dest: -1 };
    const s0 = id(tag.source);
    const t1 = id(tag.targets[0] ?? "");
    const t2 = id(tag.targets[1] ?? "");
    const dd = tag.dest + 1;
    for (let d = 0; d < D; d += 1) q[d] = q[d]! + emb[s0 * D + d]! + 0.5 * (emb[t1 * D + d]! + emb[t2 * D + d]!) + net.dest![dd * D + d]!;
    z.fill(0);
    z.set(q, 0);
    if (n > 0) {
      let mx = -Infinity;
      for (let t = 0; t < n; t += 1) {
        let s = 0;
        for (let d = 0; d < D; d += 1) s += keys[t * D + d]! * q[d]!;
        p[t] = s / Math.sqrt(D);
        if (p[t]! > mx) mx = p[t]!;
      }
      let sum = 0;
      for (let t = 0; t < n; t += 1) {
        p[t] = Math.exp(p[t]! - mx);
        sum += p[t]!;
      }
      for (let t = 0; t < n; t += 1) for (let d = 0; d < D; d += 1) z[D + d] = z[D + d]! + (p[t]! / sum) * out[(t + 1) * D + d]!;
    }
    z.set(pooled, 2 * D);
    const h = apply(net.h1, z);
    for (let i = 0; i < h.length; i += 1) if (h[i]! < 0) h[i] = 0;
    return apply(net.h2, h)[0]!;
  });
}

export function entityPolicyLogitsOf(net: EntityNet, state: GameState, me: PlayerId, rows: number[][], lastActions: { type: string; [k: string]: unknown }[]): number[] {
  return entityPolicyLogits(net, entities(state, me), rows, lastActions.map((a) => moveTag(state, a)));
}
