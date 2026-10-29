/**
 * `npm run entity-data -- --games 400 --decks yi,vex,kennen --out runs/entity-boot/data [--agent spec] [--expert models/expert/sources.json]`
 *
 * Self-play games that record the board as entities, written as a dataset for
 * python/entity_net.py. Used to bootstrap the entity networks from the current
 * champion's play (its search targets and game results), plus expert games.
 */
import { resolveDeck } from "../logs.js";
import type { DeckSpec } from "../deck.js";
import { writeDataset } from "../entitydata.js";
import type { PolicyExampleE, ValueExample } from "../entitydata.js";
import { expertEntityDecisions } from "../expert.js";
import type { PolicySample, Sample } from "../game.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { rng } from "../rng.js";
import { num, parseArgs } from "./args.js";
import { c, say, setTitle, tracker } from "./status.js";

const args = parseArgs();
const games = num(args.games, 100);
const out = args.out ?? "runs/entity-data";
const agent = args.agent ?? "gumbel:ms=250,sims=24,explore=1@value=models/current/best-value.json;policy=models/current/best-policy.json";
const decks: DeckSpec[] = (args.decks ?? "yi,vex,kennen").split(",").map(resolveDeck);
const lambda = num(args.lambda, 0.5);
const expertWeight = num(args["expert-weight"], 5);
const r = rng(num(args.seed, 77));

const tasks: GameTask[] = [];
for (let g = 0; g < games; g += 1) {
  const a = decks[Math.floor(r() * decks.length)]!;
  const b = decks[Math.floor(r() * decks.length)]!;
  tasks.push({ seed: num(args.seed, 77) * 1000 + g, decks: [a, b], agents: [agent, agent], keep: "summary", samples: true, policyData: true, entities: true });
}

const chunkSize = num(args.chunk, 25);
say(c.bold(`Entity data: ${games} games with ${agent.replace(/@.*/, "")} -> ${out}`));
say(c.dim(`  written in chunks of ${chunkSize} games, so memory stays flat however many games are played`));
const pool = new GamePool();
const bar = tracker("Games", tasks.length);
let done = 0;
let totalV = 0;
let totalP = 0;
for (let start = 0; start < tasks.length; start += chunkSize) {
  const chunk = tasks.slice(start, start + chunkSize);
  const played = await pool.playAll(chunk, () => {
    done += 1;
    bar.draw(done);
    setTitle(`Entity data ${done}/${tasks.length}`);
  });
  const values: ValueExample[] = [];
  const policies: PolicyExampleE[] = [];
  for (const res of played) {
    for (const s of (res.samples ?? []) as Sample[]) if (s.ent) values.push({ ent: s.ent, x: s.x, y: s.y });
    for (const d of (res.policyData ?? []) as PolicySample[]) {
      if (d.ent === undefined || d.tags === undefined) continue;
      if (d.y !== undefined) values.push({ ent: d.ent, x: d.x, y: d.q !== undefined ? lambda * d.y + (1 - lambda) * d.q : d.y });
      if (d.rows.length > 1) policies.push({ ent: d.ent, x: d.x, rows: d.rows, tags: d.tags, target: d.target });
    }
  }
  writeDataset(`${out}/chunk-${String(start / chunkSize).padStart(3, "0")}`, values, policies);
  totalV += values.length;
  totalP += policies.length;
}
bar.draw(tasks.length, "", true);
await pool.close();

let expert = 0;
if (args.expert !== undefined) {
  const decisions = expertEntityDecisions(args.expert).map((e) => ({ ...e, weight: expertWeight }));
  writeDataset(`${out}/chunk-expert`, [], decisions);
  expert = decisions.length;
}
say(`  ${totalV.toLocaleString()} value positions, ${totalP.toLocaleString()} policy decisions, plus ${expert} expert decisions (weight ${expertWeight})`);
say(c.green(`  written to ${out}`));
