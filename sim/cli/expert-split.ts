/**
 * `npx tsx sim/cli/expert-split.ts [--share 0.4] [--self 37795] [--out runs/expert-train]`
 *
 * Writes the expert decisions as an entity dataset for python/entity_net.py,
 * holding out every fourth game (by order in sources.json) to measure on, and
 * weights them so they make up `--share` of policy training against `--self`
 * self-play decisions.
 */
import { writeDataset } from "../entitydata.js";
import { loadExpert } from "../expert.js";
import { num, parseArgs } from "./args.js";

const args = parseArgs();
const share = num(args.share, 0.4);
const self = num(args.self, 37795);
const out = args.out ?? "runs/expert-train";
const { decisions } = loadExpert("models/expert/sources.json");
const seeds = [...new Set(decisions.map((d) => d.seed))];
const held = new Set(seeds.filter((_, i) => i % 4 === 3));
const train = decisions.filter((d) => !held.has(d.seed));
const weight = (share * self) / ((1 - share) * train.length);
writeDataset(out, [], train.map((d) => ({ ent: d.ent, x: d.x, rows: d.rows, tags: d.tags, target: d.target, weight })));
console.log(`train ${train.length} decisions from ${seeds.length - held.size} games at weight ${weight.toFixed(1)}; held out ${decisions.length - train.length} from ${held.size} games -> ${out}`);
