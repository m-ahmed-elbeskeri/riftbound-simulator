/**
 * `npx tsx sim/cli/entityparity.ts <dataset dir> <model dir> <reference.json>`
 * Checks the JavaScript entity networks against PyTorch on the same examples.
 * Make the reference with: python python/entity_net.py --reference --data <dir> --out <model dir> > ref.json
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { entityPolicyLogits, entityValue, loadEntityNet } from "../entitynet.js";
const dir = process.argv[2]!, net = process.argv[3]!, ref = JSON.parse(readFileSync(process.argv[4]!, "utf8"));
const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
const F = meta.nEntityFeatures, G = meta.globalFeatures.length, R = meta.rowSize;
const rd = (n: string, T: any) => { const b = readFileSync(join(dir, n)); return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const ent = (pre: string, i: number) => {
  const off = rd(`${pre}_ent_off.i32`, Int32Array), names = rd(`${pre}_ent_names.i32`, Int32Array), feats = rd(`${pre}_ent_feats.f32`, Float32Array);
  const a = off[i], b = off[i + 1];
  return { names: [...names.slice(a, b)].map((k: number) => meta.vocab[k]), feats: feats.slice(a * F, b * F) };
};
let worst = 0;
const v = loadEntityNet(join(net, "value.json"))!;
const vg = rd("val_glob.f32", Float32Array);
ref.value.forEach((pv: number, i: number) => { const js = entityValue(v, ent("val", i), vg.slice(i * G, (i + 1) * G)); worst = Math.max(worst, Math.abs(js - pv)); });
const p = loadEntityNet(join(net, "policy.json"))!;
const moff = rd("pol_move_off.i32", Int32Array), rows = rd("pol_rows.f32", Float32Array), tags = rd("pol_tags.i32", Int32Array);
ref.policy.forEach((pl: number[], i: number) => {
  const a = moff[i], b = moff[i + 1];
  const rr = [], tt = [];
  for (let m = a; m < b; m++) { rr.push([...rows.slice(m * R, (m + 1) * R)]); tt.push({ source: meta.vocab[tags[m * 4]], targets: [meta.vocab[tags[m * 4 + 1]], meta.vocab[tags[m * 4 + 2]]].filter((x: string) => x !== ""), dest: tags[m * 4 + 3] - 1 }); }
  const js = entityPolicyLogits(p, ent("pol", i), rr, tt);
  js.forEach((x, k) => { worst = Math.max(worst, Math.abs(x - pl[k]!)); });
});
console.log(`parity: ${ref.value.length} values, ${ref.policy.length} policy decisions, max abs difference ${worst.toExponential(2)}`);
