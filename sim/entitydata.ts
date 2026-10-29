import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_POOL } from "./cards.js";
import { ENTITY_FEATURES, HIDDEN, N_ENTITY_FEATURES } from "./entities.js";
import type { EntitySet, MoveTag } from "./entities.js";
import { FEATURE_NAMES } from "./features.js";
import { ROW_SIZE, rowNames } from "./policy.js";
import { TOKEN_DEFINITIONS } from "../engine/src/tokens.js";

/**
 * Training data for the entity network, written as flat binary arrays that
 * numpy reads directly (python/entity_net.py). JSON would be ~10x larger and
 * slow to parse at a few hundred thousand board entities per generation.
 *
 * Value set: one board (entities + summary features) and a target per example.
 * Policy set: one board per decision, then every candidate move's summary row
 * (policy.ts) and tag (the card it's made with, its targets, where it goes),
 * and the search's (or an expert's) distribution over them.
 */
export interface ValueExample {
  ent: EntitySet;
  x: ArrayLike<number>;
  y: number;
}

export interface PolicyExampleE {
  ent: EntitySet;
  x: ArrayLike<number>;
  rows: number[][];
  tags: MoveTag[];
  target: number[];
  /** Expert examples can be weighted up without being duplicated on disk. */
  weight?: number;
}

/** Every name the network can meet: the card pool, tokens, the hidden marker, and "" for none. */
export function baseVocab(): string[] {
  const names = new Set<string>(["", HIDDEN]);
  for (const c of CARD_POOL.values()) names.add(c.name);
  for (const t of Object.values(TOKEN_DEFINITIONS)) names.add((t as { name: string }).name);
  return [...names];
}

class Vocab {
  names: string[];
  private index: Map<string, number>;
  constructor(names: string[]) {
    this.names = [...names];
    this.index = new Map(this.names.map((n, i) => [n, i]));
  }
  id(name: string): number {
    let i = this.index.get(name);
    if (i === undefined) {
      i = this.names.length;
      this.names.push(name);
      this.index.set(name, i);
    }
    return i;
  }
}

const f32 = (a: number[] | Float32Array) => Buffer.from(Float32Array.from(a).buffer);
const i32 = (a: number[]) => Buffer.from(Int32Array.from(a).buffer);

export function writeDataset(dir: string, values: ValueExample[], policies: PolicyExampleE[]): void {
  mkdirSync(dir, { recursive: true });
  const vocab = new Vocab(baseVocab());
  const G = FEATURE_NAMES.length;

  // Value set.
  {
    const off = [0];
    const names: number[] = [];
    const feats: Float32Array[] = [];
    const glob: number[] = [];
    const y: number[] = [];
    for (const v of values) {
      for (const n of v.ent.names) names.push(vocab.id(n));
      feats.push(v.ent.feats);
      off.push(off[off.length - 1]! + v.ent.names.length);
      for (let k = 0; k < G; k += 1) glob.push(v.x[k] ?? 0);
      y.push(v.y);
    }
    writeFileSync(join(dir, "val_ent_names.i32"), i32(names));
    writeFileSync(join(dir, "val_ent_feats.f32"), Buffer.concat(feats.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))));
    writeFileSync(join(dir, "val_ent_off.i32"), i32(off));
    writeFileSync(join(dir, "val_glob.f32"), f32(glob));
    writeFileSync(join(dir, "val_y.f32"), f32(y));
  }

  // Policy set.
  {
    const entOff = [0];
    const moveOff = [0];
    const names: number[] = [];
    const feats: Float32Array[] = [];
    const glob: number[] = [];
    const rows: number[] = [];
    const tags: number[] = [];
    const target: number[] = [];
    const weight: number[] = [];
    for (const p of policies) {
      for (const n of p.ent.names) names.push(vocab.id(n));
      feats.push(p.ent.feats);
      entOff.push(entOff[entOff.length - 1]! + p.ent.names.length);
      for (let k = 0; k < G; k += 1) glob.push(p.x[k] ?? 0);
      p.rows.forEach((row, m) => {
        for (let k = 0; k < ROW_SIZE; k += 1) rows.push(row[k] ?? 0);
        const t = p.tags[m] ?? { source: "", targets: [], dest: -1 };
        tags.push(vocab.id(t.source), vocab.id(t.targets[0] ?? ""), vocab.id(t.targets[1] ?? ""), t.dest + 1);
        target.push(p.target[m] ?? 0);
      });
      moveOff.push(moveOff[moveOff.length - 1]! + p.rows.length);
      weight.push(p.weight ?? 1);
    }
    writeFileSync(join(dir, "pol_ent_names.i32"), i32(names));
    writeFileSync(join(dir, "pol_ent_feats.f32"), Buffer.concat(feats.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))));
    writeFileSync(join(dir, "pol_ent_off.i32"), i32(entOff));
    writeFileSync(join(dir, "pol_glob.f32"), f32(glob));
    writeFileSync(join(dir, "pol_move_off.i32"), i32(moveOff));
    writeFileSync(join(dir, "pol_rows.f32"), f32(rows));
    writeFileSync(join(dir, "pol_tags.i32"), i32(tags));
    writeFileSync(join(dir, "pol_target.f32"), f32(target));
    writeFileSync(join(dir, "pol_weight.f32"), f32(weight));
  }

  writeFileSync(
    join(dir, "meta.json"),
    JSON.stringify({
      values: values.length,
      policies: policies.length,
      entityFeatures: ENTITY_FEATURES,
      nEntityFeatures: N_ENTITY_FEATURES,
      globalFeatures: [...FEATURE_NAMES],
      rowSize: ROW_SIZE,
      rowNames: rowNames(FEATURE_NAMES),
      vocab: vocab.names,
    }),
  );
}
