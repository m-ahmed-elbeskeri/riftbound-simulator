/**
 * `npm run coach -- --deck decks/evolved/akali-best.json [--opponents stock,decks/evolved]
 *                   [--budget 6000] [--climb 3] [--agents greedy:temp=0.02]`
 *
 * "What should I change?" Every legal one-card swap, rune-split nudge and
 * battlefield change to a deck is tried against the field, by successive
 * halving: all candidates get a few games, the better half get more, and so
 * on, so the budget lands on the changes that might actually be good. Every
 * candidate plays the same seeds as the unchanged deck, so a difference is the
 * change and not the draws.
 *
 * With --climb N it then applies the best confirmed change and searches again,
 * N times, printing the path — a list of edits, each with its measured gain.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { battlefields, card, eligibleMain, isSignature, isUnique } from "../cards.js";
import { clone, describe, diffDecks, mainCount, RUNES, stockDecks, validateSpec } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { RunDir, decksIn, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import type { GameTask } from "../pool.js";
import { num, parseArgs, wilson } from "./args.js";
import { existsSync, statSync } from "node:fs";
import type { Domain } from "../engine.js";

const args = parseArgs();
const start = resolveDeck(args.deck ?? "akali");
const agents = (args.agents ?? "greedy:temp=0.02").split(",");
const agentPair: [string, string] = [agents[0]!, agents[1] ?? agents[0]!];
const budget = num(args.budget, 6000);
const climbs = num(args.climb, 1);
const run = new RunDir("coach", args.name);
const opponents: DeckSpec[] = (args.opponents ?? "stock,decks/evolved").split(",").flatMap((ref) => {
  if (ref === "stock") return stockDecks();
  if (existsSync(ref) && statSync(ref).isDirectory()) return decksIn(ref);
  if (!existsSync(ref) && ref.includes("/")) return [];
  return [resolveDeck(ref)];
});

interface Cand {
  label: string;
  spec: DeckSpec;
  w: number;
  n: number;
}

/** Every one-step legal edit of `spec`. */
function neighbours(spec: DeckSpec): Cand[] {
  const out: Cand[] = [];
  const legend = card(spec.legend);
  const pool = eligibleMain(legend);
  const sig = (s: DeckSpec) => Object.entries(s.main).filter(([id]) => isSignature(card(id))).reduce((a, [, n]) => a + n, 0);
  const push = (label: string, s: DeckSpec) => {
    if (validateSpec(s).length === 0) out.push({ label, spec: s, w: 0, n: 0 });
  };
  for (const outId of Object.keys(spec.main)) {
    if (outId === spec.champion && (spec.main[outId] ?? 0) <= 1) continue;
    for (const inCard of pool) {
      if (inCard.id === outId) continue;
      const have = spec.main[inCard.id] ?? 0;
      if (have >= (isUnique(inCard) ? 1 : 3)) continue;
      const s = clone(spec);
      s.main[outId] = (s.main[outId] ?? 0) - 1;
      if (s.main[outId] === 0) delete s.main[outId];
      s.main[inCard.id] = have + 1;
      if (isSignature(inCard) && sig(s) > 3) continue;
      if (mainCount(s) !== 40) continue;
      push(`-1 ${card(outId).name}, +1 ${inCard.name}`, s);
    }
  }
  const ids = legend.domains ?? [];
  if (ids.length === 2) {
    const [a, b] = ids as [Domain, Domain];
    for (const d of [-1, 1]) {
      const na = (spec.runes[a] ?? 0) + d;
      if (na < 2 || na > RUNES - 2) continue;
      const s = clone(spec);
      s.runes = { [a]: na, [b]: RUNES - na };
      push(`runes ${na} ${a} / ${RUNES - na} ${b}`, s);
    }
  }
  for (let slot = 0; slot < 3; slot += 1) {
    for (const bf of battlefields()) {
      if (spec.battlefields.includes(bf.id)) continue;
      const s = clone(spec);
      s.battlefields[slot] = bf.id;
      push(`battlefield -${card(spec.battlefields[slot]!).name} +${bf.name}`, s);
    }
  }
  return out;
}

const pool = new GamePool();
let seedBase = num(args.seed, 4242) * 7919;

/** Play `games` more per opponent for each candidate (and the baseline) on shared seeds. */
async function evaluate(cands: Cand[], gamesPerOpp: number): Promise<void> {
  const seeds = Array.from({ length: gamesPerOpp }, (_, g) => seedBase + g);
  seedBase += gamesPerOpp;
  const tasks: { c: Cand; seat: 0 | 1; task: GameTask }[] = [];
  for (const c of cands) {
    for (const opp of opponents) {
      seeds.forEach((seed, g) => {
        const seat = (g % 2) as 0 | 1;
        tasks.push({ c, seat, task: { seed, decks: seat === 0 ? [c.spec, opp] : [opp, c.spec], agents: agentPair, keep: "summary" } });
      });
    }
  }
  const res = await pool.playAll(tasks.map((t) => t.task));
  res.forEach((r, i) => {
    const { c, seat } = tasks[i]!;
    if (r.rec.winner === null) return;
    c.n += 1;
    if (r.rec.winner === seat) c.w += 1;
  });
}

const rate = (c: Cand) => c.w / Math.max(1, c.n);
const report: string[] = [`# Coach: ${start.name}`, "", `Field: ${opponents.map((o) => o.name).join(", ")}. Agents \`${agentPair.join("` vs `")}\`.`, ""];
let current = clone(start);
const path: { label: string; gain: number; lo: number; hi: number; rate: number }[] = [];

for (let step = 1; step <= climbs; step += 1) {
  const base: Cand = { label: "(no change)", spec: current, w: 0, n: 0 };
  let cands = neighbours(current);
  const total = cands.length;
  console.log(`\nStep ${step}: ${total} one-step changes to try against ${opponents.length} opponents, budget ~${budget} games`);
  // Successive halving: rounds x survivors x opponents x games ~= budget per round.
  const rounds = Math.max(2, Math.ceil(Math.log2(total / 4)));
  let alive = [base, ...cands];
  for (let round = 1; round <= rounds && alive.length > 2; round += 1) {
    const perOpp = Math.max(2, Math.round(budget / rounds / alive.length / opponents.length / 2) * 2);
    await evaluate(alive, perOpp);
    alive.sort((a, b) => rate(b) - rate(a));
    const keep = Math.max(4, Math.ceil(alive.length / 2));
    const kept = alive.slice(0, keep);
    if (!kept.includes(base)) kept.push(base);
    console.log(`  round ${round}: ${alive.length} candidates x ${perOpp} games/opponent; leader "${alive[0]!.label}" ${(100 * rate(alive[0]!)).toFixed(1)}% vs baseline ${(100 * rate(base)).toFixed(1)}%`);
    alive = kept;
  }
  // A final, bigger confirmation run for the top few and the baseline, on fresh seeds.
  const finalists = alive.filter((c) => c !== base).slice(0, 5);
  for (const c of [base, ...finalists]) {
    c.w = 0;
    c.n = 0;
  }
  await evaluate([base, ...finalists], num(args.confirm, 24));
  finalists.sort((a, b) => rate(b) - rate(a));

  report.push(`## Step ${step}`, "", `Baseline win rate against the field: **${(100 * rate(base)).toFixed(1)}%** (${base.n} games). ${total} changes screened.`, "", "| Change | Win rate | vs baseline | 95% CI |", "|---|---:|---:|---|");
  for (const c of finalists) {
    const [lo, hi] = wilson(c.w, c.n);
    report.push(`| ${c.label} | ${(100 * rate(c)).toFixed(1)}% | ${((rate(c) - rate(base)) * 100 >= 0 ? "+" : "")}${((rate(c) - rate(base)) * 100).toFixed(1)} | ${(100 * lo).toFixed(0)}–${(100 * hi).toFixed(0)}% |`);
  }
  report.push("");
  const best = finalists[0];
  if (best === undefined || rate(best) <= rate(base)) {
    report.push("No change beat the current list on the confirmation run — it looks locally optimal for this field and these pilots.", "");
    console.log("  no improving change confirmed; stopping");
    break;
  }
  const [lo, hi] = wilson(best.w, best.n);
  path.push({ label: best.label, gain: rate(best) - rate(base), lo, hi, rate: rate(best) });
  console.log(`  -> apply "${best.label}": ${(100 * rate(base)).toFixed(1)}% -> ${(100 * rate(best)).toFixed(1)}%`);
  current = best.spec;
}
await pool.close();

report.splice(4, 0, "## Recommended changes, in order", "", ...(path.length ? path.map((p, i) => `${i + 1}. **${p.label}** — win rate ${(100 * p.rate).toFixed(1)}% (${p.gain >= 0 ? "+" : ""}${(100 * p.gain).toFixed(1)} pts; 95% CI ${(100 * p.lo).toFixed(0)}–${(100 * p.hi).toFixed(0)}%)`) : ["(none confirmed)"]), "", `Net change from the list you gave: ${diffDecks(start, current) || "none"}`, "", "```", describe(current), "```", "");
const improved = { ...current, name: `${start.name} (coached)` };
run.write("report.md", report.join("\n"));
run.write("best-deck.json", improved);
mkdirSync("decks/coached", { recursive: true });
const out = `decks/coached/${start.legend}-coached.json`;
writeFileSync(out, JSON.stringify(improved, null, 2));
console.log(`\n${report.slice(0, 12).join("\n")}\nWrote ${run.path}/report.md and ${out}`);
