/**
 * `npm run exam-decks -- [--count 3] [--seed 2026] [--out decks/exam] [--force]`
 *
 * Writes a fixed set of random legal decks (a random Legend each, random
 * cards) for the promotion gate to be measured on. Training on random decks
 * draws new ones for every self-play game, but the gate compares a new
 * version with the champion matchup by matchup, so its decks have to stay the
 * same from one generation to the next: these are that exam.
 *
 * The Legends are all different, so every deck has its own name in the
 * matchup table. Changing the exam restarts the comparison (the champion's
 * baseline is measured again), so an existing folder is left alone unless
 * `--force` is given.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { legends } from "../cards.js";
import { randomDeck, validateSpec } from "../deck.js";
import { rng, shuffle } from "../rng.js";
import { num, parseArgs } from "./args.js";

const args = parseArgs();
const count = num(args.count, 3);
const seed = num(args.seed, 2026);
const out = args.out ?? "decks/exam";

const existing = existsSync(out) ? readdirSync(out).filter((f) => f.endsWith(".json")) : [];
if (existing.length > 0 && args.force === undefined) {
  console.error(`${out} already holds ${existing.length} deck${existing.length === 1 ? "" : "s"}. Pass --force to replace them (the gate's baseline is then measured again).`);
  process.exit(1);
}
const r = rng(seed);
const all = legends();
if (count < 2 || count > all.length) {
  console.error(`--count must be between 2 and ${all.length} (one deck per Legend)`);
  process.exit(1);
}
mkdirSync(out, { recursive: true });
for (const f of existing) rmSync(join(out, f));

shuffle(all, r)
  .slice(0, count)
  .forEach((legend, i) => {
    const spec = randomDeck(r, legend.id);
    spec.name = `Exam deck ${i + 1} (${legend.name})`;
    const errors = validateSpec(spec);
    if (errors.length > 0) throw new Error(`random deck for ${legend.name} is not legal: ${errors.join(", ")}`);
    const file = join(out, `exam-${i + 1}-${legend.id}.json`);
    writeFileSync(file, JSON.stringify(spec, null, 2) + "\n");
    console.log(`${file}: ${legend.name}, champion ${spec.champion}, ${Object.keys(spec.main).length} different cards`);
  });
console.log(`${count} exam decks written to ${out} (seed ${seed}). Use them with --arena-decks ${out}`);
