/**
 * `npm run exit -- [--gens 6] [--games 240] [--per-matchup 60] [--margin 5] [--decks proper] [--sims 48] [--ms 600]`
 *
 * Expert iteration — the loop behind AlphaZero-style game bots, sized for a
 * laptop:
 *
 *   1. SELF-PLAY with the current best searcher (`expert`). Every decision
 *      records every move's feature row and how much the search visited it;
 *      every position records who went on to win.
 *   2. TRAIN a policy network to predict the search's choices, and a value
 *      network to predict the winner, on a rolling buffer of recent games.
 *   3. ARENA: the searcher with the new networks plays the searcher with the
 *      current best, on paired deals (same shuffle, seats swapped).
 *   4. PROMOTE per directed deck matchup ("Kennen vs Yi": the side playing
 *      Kennen against the side playing Yi), measured against the champion on
 *      the other deck. Its baseline is the champion's own record there (the
 *      champion vs itself, cached until the next promotion). Every matchup
 *      must match or beat its baseline, so nothing regresses, and at least one
 *      must beat it by --margin points (default 5): if the champion as Kennen
 *      beat Yi 30% of the time and the new version manages 35%, that counts.
 *      Each matchup plays --per-matchup games (deals from both seats), and the
 *      arena stops as soon as the result can no longer pass.
 *      The best networks live in models/exit/.
 *
 * Each generation's searcher leans on better networks, so it plays better,
 * so the next generation learns from better games. `expert@value=…;policy=…`
 * and the fast `policy@…` pilot use whatever is promoted.
 */
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { randomDeck, stockDecks } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { arenaPlan, baselineCovers, baselinePlan, baselineRate, completeBaseline, deckLabel, directedKey, directedPairs as directedPairsOf, duplicateLabels, verdict } from "../gate.js";
import type { Tally } from "../gate.js";
import { FEATURE_NAMES } from "../features.js";
import type { PolicySample, Sample } from "../game.js";
import { RunDir, decksIn, properDecks, resolveDeck } from "../logs.js";
import { initMlp, mlpLogit, trainMlp, trainPolicy } from "../nn.js";
import { expertAgreement, loadExpert } from "../expert.js";
import type { PolicyExample } from "../nn.js";
import { ROW_SIZE, clearPolicyCache, loadPolicy, savePolicy } from "../policy.js";
import type { PolicyModel } from "../policy.js";
import { GamePool, defaultWorkers } from "../pool.js";
import type { GameResult, GameTask } from "../pool.js";
import { rng, shuffle } from "../rng.js";
import { loadModel, saveModel } from "../value.js";
import type { ValueModel } from "../value.js";
import { lowerBound, num, parseArgs, wilson } from "./args.js";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { writeDataset } from "../entitydata.js";
import type { PolicyExampleE, ValueExample } from "../entitydata.js";
import { clearEntityNetCache, entityPolicyLogits } from "../entitynet.js";
import type { ExpertDecision } from "../expert.js";
import { bar, c, duration, say, setTitle, tracker } from "./status.js";

const args = parseArgs();
const gens = num(args.gens, 6);
const gamesPer = num(args.games, 240);
// Games per deck matchup in the arena (rounded up to an even number: each
// deal is played from both seats). Every matchup has to clear the bar on its
// own, so it needs enough games to mean something.
const perMatchup = Math.ceil(num(args["per-matchup"], 60) / 2) * 2;
// Percentage points the candidate must beat its baseline by in at least one
// matchup; every other matchup only has to match its baseline.
const margin = num(args.margin, 5) / 100;
const sims = num(args.sims, 48);
const ms = num(args.ms, 600);
// Promote when the candidate is better with this much confidence (one-sided
// Wilson lower bound above 50%): 1.28 = 90%. A fixed win-rate bar over ~100
// games rejected real small gains as often as it caught them.
const promoteZ = num(args.confidence, 1.28);
const bufferGens = num(args.buffer, 3);
// v2 (state of practice): Gumbel sequential-halving search, value targets mixed
// with the search's own estimate, and a league of past versions in self-play.
const searchKind = args.search ?? "gumbel";
const lambda = num(args.lambda, 0.5); // value target = λ·result + (1−λ)·search Q
const leagueShare = num(args.league, 0.25); // share of self-play games against the league
const DIR = args.dir ?? "models/exit";
// `--net entity`: the entity networks (sim/entitynet.ts), trained in PyTorch by
// python/entity_net.py, instead of the small in-process MLPs.
const ENTITY = args.net === "entity";
const depth = args.depth !== undefined ? num(args.depth, 2) : undefined;
const python = args.python ?? "python";
// `--publish models/current`: copy each new champion there as it's promoted,
// so the game plays the best so far even if training is stopped early.
const PUBLISH = args.publish;
const publish = (): void => {
  if (PUBLISH === undefined) return;
  mkdirSync(PUBLISH, { recursive: true });
  copyFileSync(BEST_V, `${PUBLISH}/best-value.json`);
  copyFileSync(BEST_P, `${PUBLISH}/best-policy.json`);
  writeFileSync(`${PUBLISH}/source.txt`, DIR.replace(/\\/g, "/"));
};
mkdirSync(DIR, { recursive: true });
const BEST_V = `${DIR}/best-value.json`;
const BEST_P = `${DIR}/best-policy.json`;
const CAND_V = `${DIR}/cand-value.json`;
const CAND_P = `${DIR}/cand-policy.json`;
if (!existsSync(BEST_V)) copyFileSync(args.value ?? "models/value.json", BEST_V);
// Optionally start from another run's champion policy (e.g. v2 continuing from v1).
if (!existsSync(BEST_P) && args.policy !== undefined && existsSync(args.policy)) copyFileSync(args.policy, BEST_P);

// The proper decks by default (sim/playtest/PLAYTEST.md); "stock" is the
// built-in starter lists.
const resolveDecks = (refs: string[]): DeckSpec[] =>
  refs.flatMap((ref) => {
    if (ref === "proper") return properDecks();
    if (ref === "stock") return stockDecks();
    if (existsSync(ref) && statSync(ref).isDirectory()) return decksIn(ref);
    return [resolveDeck(ref)];
  });
// `--decks random`: self-play draws a fresh random legal deck (random Legend,
// random cards) for each side of each game. Listed with fixed decks
// (`random,proper`), `--random-share` of the draws are random (default half).
const deckRefs = (args.decks ?? "proper").split(",");
const decks: DeckSpec[] = resolveDecks(deckRefs.filter((ref) => ref !== "random"));
const randomShare = !deckRefs.includes("random") ? 0 : decks.length === 0 ? 1 : num(args["random-share"], 0.5);
// `--arena-decks`: the decks the promotion gate is measured on. They have to
// be the same from one generation to the next, so random self-play needs a
// fixed set here (`npm run exam-decks` writes one).
const arenaDecks: DeckSpec[] = args["arena-decks"] !== undefined ? resolveDecks(args["arena-decks"].split(",")) : decks;
if (arenaDecks.length === 0) throw new Error("self-play on random decks needs fixed decks for the arena: --arena-decks <deck names or a folder> (npm run exam-decks writes a folder of them)");
if (duplicateLabels(arenaDecks).length > 0) throw new Error(`arena decks share a name, so their matchups can't be told apart: ${duplicateLabels(arenaDecks).join(", ")}`);
/**
 * Each side's deck is drawn on its own, so with N decks a game is a mirror 1
 * time in N and a cross-matchup otherwise: the networks learn every pairing,
 * not just one deck against itself.
 */
const drawDeck = (): DeckSpec => (randomShare > 0 && r() < randomShare ? randomDeck(r) : decks[Math.floor(r() * decks.length)]!);
const pickPair = (): [DeckSpec, DeckSpec] => [drawDeck(), drawDeck()];
const run = new RunDir("exit", args.name);
const pool = new GamePool();
const r = rng(num(args.seed, 2026));
let seed = num(args.seed, 2026) * 100_000;
const valueBuf: Sample[][] = [];
const policyBuf: PolicyExample[][] = [];
/** Entity mode keeps its buffer on disk, one dataset folder per generation, not in memory. */
const entityGenDirs: string[] = [];
const pFreshCounts: number[] = [];
/** Searched decisions in the entity buffer: the older sets still in it, plus this generation's. */
let epCount = 0;
const bufferedDecisions = (): number => pFreshCounts.slice(pFreshCounts.length - (entityGenDirs.length - 1)).reduce((n, k) => n + k, 0) + epCount;
// `--seed-data dir1,dir2`: earlier entity datasets (e.g. the bootstrap games)
// that start the buffer, aging out like any generation's data.
if (ENTITY && args["seed-data"] !== undefined) {
  for (const d of args["seed-data"].split(",")) {
    const metas = existsSync(`${d}/meta.json`) ? [`${d}/meta.json`] : readdirSync(d).map((c) => `${d}/${c}/meta.json`).filter((m) => existsSync(m));
    entityGenDirs.push(d);
    pFreshCounts.push(metas.reduce((n, m) => n + (JSON.parse(readFileSync(m, "utf8")) as { policies: number }).policies, 0));
  }
}

// `--arena-sims` / `--arena-depth`: the arena only has to tell two networks
// apart, so it can use a cheaper search than self-play, whose targets are what
// the networks learn from and are worth a stronger (slower) search.
const arenaSims = num(args["arena-sims"], sims);
const arenaDepth = args["arena-depth"] !== undefined ? num(args["arena-depth"], 0) : depth;
const searcher = (v: string, p: string, explore: number, n = sims, d = depth) =>
  searchKind === "tree"
    ? `tree:ms=${ms},sims=${n},explore=${explore}@value=${v};policy=${p}`
    : searchKind === "gumbel"
      ? `gumbel:ms=${ms},sims=${n},explore=${explore}${d !== undefined ? `,depth=${d}` : ""}@value=${v};policy=${p}`
      : `expert:ms=${ms},sims=${n},temp=${explore}@value=${v};policy=${p}`;
/** Past champions and the hand-tuned greedy bot: opponents that keep self-play honest. */
const league: string[] = ["greedy@models/baseline.json"];

// Expert games (`--expert models/expert/sources.json`): every fourth listed
// game is held out to measure how often the networks pick the expert's move;
// the rest are mixed into policy training at `--expert-share` of it.
const expertShare = num(args["expert-share"], 0.2);
const expert = args.expert !== undefined ? loadExpert(args.expert) : null;
const expertSeeds = expert ? [...new Set(expert.decisions.map((d) => d.seed))] : [];
const heldSeeds = new Set(expertSeeds.filter((_, i) => i % 4 === 3));
const expertTrain = expert ? expert.decisions.filter((d) => !heldSeeds.has(d.seed)) : [];
const expertHeld = expert ? expert.decisions.filter((d) => heldSeeds.has(d.seed)) : [];
const policyScore = (p: PolicyModel | null) => (d: ExpertDecision) =>
  p === null ? d.rows.map(() => 0) : p.entity !== undefined ? entityPolicyLogits(p.entity, d.ent, d.rows, d.tags) : d.rows.map((row) => mlpLogit(p.mlp, row));

const history: { gen: number; rate: number; promoted: boolean; mins: number }[] = [];
const runStart = Date.now();
const label = deckLabel;
const selfPlayDecks = [...(randomShare > 0 ? [`random decks${randomShare < 1 ? ` (${Math.round(100 * randomShare)}% of draws)` : ""}`] : []), ...decks.map(label)].join(", ");
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
/** Directed deck matchups, mirrors included: N² of them (Kennen vs Yi and Yi vs Kennen are two). */
const directedPairs: [DeckSpec, DeckSpec][] = directedPairsOf(arenaDecks);
const arenaSize = directedPairs.length * perMatchup;

say(c.bold("Riftbound bot training (expert iteration)"));
say(`  Decks       self-play on ${selfPlayDecks}; arena on ${arenaDecks.map(label).join(", ")} (${directedPairs.length} directed matchups, mirrors included)`);
say(`  Plan        ${gens} generations. Each: ${gamesPer} self-play games, train the networks, then an arena of up to ${arenaSize} games`);
say(`  Search      ${searchKind}, self-play ${sims} simulations${depth !== undefined ? ` (playout depth ${depth})` : ""}, arena ${arenaSims}${arenaDepth !== undefined ? ` (depth ${arenaDepth})` : ""}, cap ${ms}ms per decision, ${defaultWorkers()} workers${process.env.WORKERS === "auto" && defaultWorkers() < Math.floor(cpus().length / 2) ? c.yellow(" (free memory allows no more: close other apps and restart for up to " + Math.floor(cpus().length / 2) + ")") : ""}`);
say(`  Promotion   each matchup measured against the champion's own record there: none may fall below it, and at least one must beat it by ${Math.round(100 * margin)} points (${perMatchup} games each)`);
say(`  Networks    ${DIR}${PUBLISH !== undefined ? `; each new champion is copied to ${PUBLISH}, which the game plays` : ""}`);
say(`  Log         ${run.path}`);
if (expert) say(`  Expert      ${expert.decisions.length} decisions from ${expertSeeds.length} games (${expertHeld.length} held out to measure); ${Math.round(100 * expertShare)}% of policy training${expert.diverged.length ? c.dim(`; ${expert.diverged.length} older games replay only part way`) : ""}`);

for (let gen = 1; gen <= gens; gen += 1) {
  const t0 = Date.now();
  const doneMins = history.reduce((a, h) => a + h.mins, 0);
  const perGen = history.length > 0 ? doneMins / history.length : null;
  say();
  say(c.bold(`=== Generation ${gen} of ${gens} ${"=".repeat(44)}`) + c.dim(`  running ${duration(Date.now() - runStart)}${perGen !== null ? `, about ${duration(perGen * (gens - gen + 1) * 60000)} to go` : ""}`));
  const titleBase = `Training gen ${gen}/${gens}`;

  // 1. Self-play with the current best, exploring early moves by visit count.
  const tasks: GameTask[] = [];
  let mirrors = 0;
  for (let g = 0; g < gamesPer; g += 1) {
    const [a, b] = pickPair();
    if (a === b) mirrors += 1;
    const s = searcher(BEST_V, BEST_P, 1);
    // Mostly self-play; some games against a league member, seat alternating.
    const vsLeague = r() < leagueShare && league.length > 0;
    const opp = vsLeague ? league[Math.floor(r() * league.length)]! : s;
    const agents: [string, string] = g % 2 === 0 ? [s, opp] : [opp, s];
    tasks.push({ seed: seed++, decks: [a, b], agents, keep: "summary", samples: true, policyData: true, ...(ENTITY ? { entities: true } : {}) });
  }
  say(`  ${c.bold("[1/3] Self-play")}  the champion plays itself (and ${league.length} older version${league.length === 1 ? "" : "s"}) to make training data`);
  pool.reloadModel();
  const sp = tracker("Self-play", tasks.length);
  // Played in chunks; entity mode writes each chunk's dataset to disk as it
  // goes, so a generation's board encodings never pile up in memory.
  const vFresh: Sample[] = [];
  const pFresh: PolicyExample[] = [];
  epCount = 0;
  let evCount = 0;
  let playedCount = 0;
  const genDir = `${run.path}/data/gen-${String(gen).padStart(2, "0")}`;
  const chunkSize = ENTITY ? num(args.chunk, 25) : tasks.length;
  for (let at = 0; at < tasks.length; at += chunkSize) {
    const played = await pool.playAll(tasks.slice(at, at + chunkSize), () => {
      playedCount += 1;
      sp.draw(playedCount);
      setTitle(`${titleBase}: self-play ${playedCount}/${tasks.length}`);
    });
    const evFresh: ValueExample[] = [];
    const epFresh: PolicyExampleE[] = [];
    for (const res of played) {
      for (const s of res.samples ?? []) {
        if (s.ent) evFresh.push({ ent: s.ent, x: s.x, y: s.y });
        else vFresh.push(s);
      }
      for (const d of (res.policyData ?? []) as PolicySample[]) {
        const y = d.y === undefined ? undefined : d.q !== undefined ? lambda * d.y + (1 - lambda) * d.q : d.y;
        if (ENTITY) {
          if (d.ent !== undefined && y !== undefined) evFresh.push({ ent: d.ent, x: d.x, y });
          if (d.ent !== undefined && d.tags !== undefined && d.rows.length > 1) epFresh.push({ ent: d.ent, x: d.x, rows: d.rows, tags: d.tags, target: d.target });
        } else {
          if (y !== undefined) vFresh.push({ x: d.x, y });
          if (d.rows.length > 1) pFresh.push({ rows: d.rows, target: d.target });
        }
      }
    }
    if (ENTITY) {
      writeDataset(`${genDir}/chunk-${String(at / chunkSize).padStart(3, "0")}`, evFresh, epFresh);
      evCount += evFresh.length;
      epCount += epFresh.length;
    }
  }
  sp.draw(tasks.length, "", true);
  if (ENTITY) {
    entityGenDirs.push(genDir);
    while (entityGenDirs.length > bufferGens) entityGenDirs.shift();
  }
  // Entity mode trains from its dataset folders; the small networks' buffers would only hold memory.
  if (!ENTITY) {
    valueBuf.push(shuffle(vFresh, r));
    policyBuf.push(shuffle(pFresh, r));
  }
  while (valueBuf.length > bufferGens) valueBuf.shift();
  while (policyBuf.length > bufferGens) policyBuf.shift();
  const vData = shuffle(valueBuf.flat(), r);
  const selfData = policyBuf.flat();
  // Expert decisions repeated to make up `expertShare` of what the policy trains on.
  const expertCopies = expertTrain.length === 0 ? 0 : Math.max(1, Math.round((expertShare * selfData.length) / ((1 - expertShare) * expertTrain.length)));
  const pData = shuffle([...selfData, ...Array.from({ length: expertCopies }, () => expertTrain).flat()], r);
  say(`  ${c.green("done")} in ${duration(sp.elapsed())}: ${tasks.length} games (${mirrors} mirrors, ${tasks.length - mirrors} cross-matchups), ${(ENTITY ? evCount : vFresh.length).toLocaleString()} positions, ${(ENTITY ? epCount : pFresh.length).toLocaleString()} searched decisions`);

  // 2. Train: value network (warm from the best if it's already a network) and policy network.
  const trainSets = ENTITY ? entityGenDirs.length : valueBuf.length;
  const trainDecisions = ENTITY ? bufferedDecisions() : pData.length;
  say(`  ${c.bold("[2/3] Training")}  on the last ${trainSets} dataset${trainSets === 1 ? "" : "s"} of games${ENTITY ? " (from disk)" : `: ${vData.length.toLocaleString()} positions`}, ${trainDecisions.toLocaleString()} searched decisions${expertTrain.length ? ` plus ${expertTrain.length} expert` : ""}`);
  const vEpochs = num(args.vepochs, 12);
  const pEpochs = num(args.pepochs, 12);
  const tt = tracker("Networks", vEpochs + pEpochs, "epochs");
  tt.draw(0, "value net", true);
  setTitle(`${titleBase}: training`);
  let vRes = { accuracy: 0, logLoss: 0 };
  let pRes = { agreement: 0, crossEntropy: 0 };
  let bestPolicy = loadPolicy(BEST_P);
  let candPolicy: PolicyModel | null = null;
  if (ENTITY) {
    // Train on the last few generations' dataset folders plus the expert
    // decisions, warm from the champion. Expert decisions are weighted to
    // make up `expertShare` of the policy's training weight.
    const selfCount = bufferedDecisions();
    const expertW = expertTrain.length === 0 ? 0 : (expertShare * selfCount) / ((1 - expertShare) * expertTrain.length);
    const dataDirs = [...entityGenDirs];
    if (expertTrain.length > 0) {
      const ex = `${run.path}/data/expert`;
      writeDataset(ex, [], expertTrain.map((d) => ({ ent: d.ent, x: d.x, rows: d.rows, tags: d.tags, target: d.target, weight: expertW })));
      dataDirs.push(ex);
    }
    const data = dataDirs.join(",");
    const init = `${DIR}/init`;
    const outDir = `${DIR}/cand-train`;
    mkdirSync(init, { recursive: true });
    copyFileSync(BEST_V, `${init}/value.json`);
    copyFileSync(BEST_P, `${init}/policy.json`);
    pFreshCounts.push(epCount);
    const res = spawnSync(python, ["python/entity_net.py", "--data", data, "--out", outDir, "--init", init, "--epochs", String(num(args.epochs, 4)), "--seed", String(seed)], { encoding: "utf8" });
    if (res.status !== 0) throw new Error(`entity training failed: ${res.stderr || res.stdout}`);
    copyFileSync(`${outDir}/value.json`, CAND_V);
    copyFileSync(`${outDir}/policy.json`, CAND_P);
    const rep = JSON.parse(readFileSync(`${outDir}/train-report.json`, "utf8")) as { value: { accuracy: number; logLoss: number }; policy: { agreement: number; crossEntropy: number } };
    vRes = rep.value;
    pRes = rep.policy;
    clearPolicyCache();
    clearEntityNetCache();
    bestPolicy = loadPolicy(BEST_P);
    candPolicy = loadPolicy(CAND_P);
  } else {
  const best = loadModel(BEST_V);
  const vSizes = [FEATURE_NAMES.length, 64, 32, 1];
  const vNet = best.mlp !== undefined && best.mlp.sizes.join() === vSizes.join() ? structuredClone(best.mlp) : initMlp(vSizes, rng(seed));
  vRes = trainMlp(vNet, vData.map((s) => Float64Array.from(s.x)), vData.map((s) => s.y), {
    epochs: vEpochs,
    r: rng(seed + 1),
    onEpoch: (e) => tt.draw(e, "value net", true),
  });
  const candValue: ValueModel = { ...best, version: best.version + 1, mlp: vNet, mlpFeatures: [...FEATURE_NAMES] };
  saveModel(candValue, CAND_V);

  const pSizes = [ROW_SIZE, 64, 32, 1];
  const pNet = bestPolicy !== null && bestPolicy.mlp.sizes.join() === pSizes.join() ? structuredClone(bestPolicy.mlp) : initMlp(pSizes, rng(seed + 2));
  pRes = trainPolicy(pNet, pData, { epochs: pEpochs, r: rng(seed + 3), onEpoch: (e) => tt.draw(vEpochs + e, "policy net", true) });
  candPolicy = { version: (bestPolicy?.version ?? 0) + 1, mlp: pNet, features: [...FEATURE_NAMES] };
  savePolicy(candPolicy, CAND_P);
  }
  say(`  ${c.green("done")} in ${duration(tt.elapsed())}: value net calls the winner ${pct(vRes.accuracy)} of the time on held-out positions; policy net picks the search's move ${pct(pRes.agreement)} of the time`);
  const expertBest = expertHeld.length ? expertAgreement(expertHeld, policyScore(bestPolicy)) : null;
  const expertCand = expertHeld.length ? expertAgreement(expertHeld, policyScore(candPolicy)) : null;
  if (expertCand !== null) say(`  expert moves (held-out games): new policy picks the expert's move ${pct(expertCand)}, champion ${pct(expertBest!)} ${c.dim(`(${expertHeld.length} decisions)`)}`);

  // 3. Arena, no exploration. Measured per DIRECTED matchup, from the side of
  // the deck being tested: "Kennen vs Yi" is how often the side playing
  // Kennen beats the side playing Yi. The opponent is always the champion.
  //
  //   baseline  the champion playing Kennen vs the champion playing Yi
  //             (cached per champion: it only changes on a promotion)
  //   new       the candidate playing Kennen vs the champion playing Yi
  //
  // So "last time Kennen won 30% against Yi, now 35%" is an improvement in
  // that matchup, measured against the same opponent. Every deal is played
  // from both seats, so the seat that goes first favours neither side.
  const directed = directedKey;
  const deals = perMatchup / 2;
  const cur = searcher(BEST_V, BEST_P, 0, arenaSims, arenaDepth);
  const cand = searcher(CAND_V, CAND_P, 0, arenaSims, arenaDepth);

  // The baseline: champion vs champion on every directed cross matchup. A
  // mirror needs no games: one champion against itself on the same deck is
  // 50% by symmetry.
  // A fresh run may have no champion policy yet; what exists is the champion.
  const stampOf = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "none");
  const championStamp = createHash("sha1").update(stampOf(BEST_V)).update(stampOf(BEST_P)).digest("hex");
  const BASELINE = `${DIR}/baseline.json`;
  let baseline: Record<string, Tally> = {};
  const cached = existsSync(BASELINE) ? (JSON.parse(readFileSync(BASELINE, "utf8")) as { stamp: string; perMatchup: number; rates: Record<string, Tally> }) : null;
  if (cached !== null && cached.stamp === championStamp && cached.perMatchup === perMatchup && baselineCovers(arenaDecks, cached.rates)) {
    baseline = cached.rates;
    say(`  ${c.bold("[3/3] Arena")}  baseline: the champion's own record in each matchup (cached from when it was crowned)`);
  } else {
    // Each cross pairing once: "Yi vs Vex" and "Vex vs Yi" are the same games
    // read from either side (filled in below).
    const sideOf = baselinePlan(arenaDecks, deals, seed, cur);
    const tasks: GameTask[] = sideOf.map((p) => p.task);
    seed += tasks.length / 2;
    say(`  ${c.bold("[3/3] Arena")}  baseline first: the champion plays itself in every cross matchup (${tasks.length} games, once per champion)`);
    pool.reloadModel();
    const bt = tracker("Baseline", tasks.length);
    let done = 0;
    await Promise.all(
      tasks.map((task, i) =>
        pool.play(task).then((played) => {
          const res = played as GameResult | null;
          done += 1;
          bt.draw(done, "");
          if (res === null || res.rec.winner === null) return;
          const t = baseline[sideOf[i]!.key] ?? { w: 0, n: 0 };
          t.n += 1;
          if (res.rec.winner === sideOf[i]!.seat) t.w += 1;
          baseline[sideOf[i]!.key] = t;
        }),
      ),
    );
    bt.draw(done, "", true);
    baseline = completeBaseline(arenaDecks, baseline);
    writeFileSync(BASELINE, JSON.stringify({ stamp: championStamp, perMatchup, rates: baseline }, null, 2));
  }

  // The candidate: it plays the first deck, the champion the second.
  const arenaGames = arenaPlan(arenaDecks, deals, seed, cand, cur);
  seed += arenaGames.length / 2;
  const arena: GameTask[] = arenaGames.map((p) => p.task);
  const candSeat: number[] = arenaGames.map((p) => p.seat);
  const matchupOf: string[] = arenaGames.map((p) => p.key);
  const planned = new Map<string, number>();
  const target = new Map<string, number>();
  for (const key of matchupOf) planned.set(key, (planned.get(key) ?? 0) + 1);
  for (const [a, b] of directedPairs) target.set(directed(a, b), baselineRate(baseline, a, b));
  say(`  ${c.bold("[3/3] Arena")}  the new networks play each matchup's first deck against the champion on the second: same deals from both seats`);
  pool.reloadModel();
  let wins = 0;
  let n = 0;
  let finished = 0;
  let stopped = false;
  let stoppedAt = "";
  const byMatchup = new Map<string, { w: number; n: number; done: number }>();
  /** The best rate a matchup can still finish on: every game left a win. */
  const best = (key: string): number => {
    const m = byMatchup.get(key) ?? { w: 0, n: 0, done: 0 };
    const left = (planned.get(key) ?? 0) - m.done;
    return (m.w + left) / Math.max(1, m.n + left);
  };
  // Stop early once the result can no longer pass: a matchup that can't get
  // back to its baseline, or none that can still beat its baseline by the
  // margin. Games without a winner count against it: they are not wins.
  const decided = (): boolean => {
    if (arena.length - finished === 0) return false;
    for (const key of planned.keys()) {
      if ((byMatchup.get(key)?.done ?? 0) > 0 && best(key) < target.get(key)!) {
        stoppedAt = `${key} could no longer get back to its baseline ${pct(target.get(key)!)}`;
        return true;
      }
    }
    if ([...planned.keys()].every((key) => best(key) < target.get(key)! + margin)) {
      stoppedAt = `no matchup could still beat its baseline by ${Math.round(100 * margin)} points`;
      return true;
    }
    return false;
  };
  const at = tracker("Arena", arena.length);
  const score = (): string => (n === 0 ? "" : `new won ${wins} of ${n} (${pct(wins / n)})`);
  await Promise.all(
    arena.map((task, i) =>
      pool.play(task).then((played) => {
        const res = played as GameResult | null; // null: dropped once decided
        if (res === null) return;
        finished += 1;
        const m = byMatchup.get(matchupOf[i]!) ?? { w: 0, n: 0, done: 0 };
        m.done += 1;
        if (res.rec.winner !== null) {
          n += 1;
          m.n += 1;
          if (res.rec.winner === candSeat[i]) {
            wins += 1;
            m.w += 1;
          }
        }
        byMatchup.set(matchupOf[i]!, m);
        at.draw(finished, score());
        setTitle(`${titleBase}: arena ${finished}/${arena.length}, new ${n ? Math.round((100 * wins) / n) : 0}%`);
        if (!stopped && decided()) {
          stopped = true;
          pool.dropQueued();
        }
      }),
    ),
  );
  at.draw(finished, score(), true);
  const rate = wins / Math.max(1, n);
  const [lo, hi] = wilson(wins, n);
  // Every matchup matched or better (no regression), and at least one better
  // than its baseline by the margin. An unfinished matchup does not count.
  const { regressed, promoted: passed } = verdict(planned, byMatchup, target, margin);
  const promoted = !stopped && passed;
  if (promoted) {
    copyFileSync(CAND_V, BEST_V);
    copyFileSync(CAND_P, BEST_P);
    // loadPolicy caches by path: without this the next generation would
    // warm-start from (and compare against) the champion just dethroned.
    clearPolicyCache();
    clearEntityNetCache();
    copyFileSync(CAND_V, `${DIR}/gen${gen}-value.json`);
    copyFileSync(CAND_P, `${DIR}/gen${gen}-policy.json`);
    // The dethroned champion joins the league as a fixed opponent.
    league.push(searcher(`${DIR}/gen${gen}-value.json`, `${DIR}/gen${gen}-policy.json`, 0));
    publish();
  }
  const mins = (Date.now() - t0) / 60000;
  say(`  ${stopped ? c.yellow("stopped early") : c.green("done")} in ${duration(at.elapsed())}: new won ${wins} of ${n} (${pct(rate)}, likely range ${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)}%)${stopped ? `; stopped: ${stoppedAt}` : ""}`);
  say(c.dim(`      matchup (new plays the first deck)   new      baseline`));
  for (const [k, m] of [...byMatchup].sort()) {
    const r_ = m.w / Math.max(1, m.n);
    const t = target.get(k)!;
    const note = r_ >= t + margin ? c.green(`  better by ${Math.round(100 * (r_ - t))}`) : r_ < t ? c.red(`  regressed ${Math.round(100 * (t - r_))}`) : c.dim("  matched");
    say(`      ${k.padEnd(28)} ${bar(r_, 10)} ${String(m.w).padStart(3)}/${String(m.n).padEnd(3)} ${pct(r_).padStart(6)}   ${pct(t).padStart(6)}${note}`);
  }
  if (promoted) say(c.green(c.bold(`  PROMOTED: generation ${gen} is the new champion.`)) + (PUBLISH !== undefined ? ` The game now plays it.` : ""));
  else say(c.yellow(`  Kept the champion: ${stopped ? stoppedAt : regressed.length > 0 ? `below its baseline at ${regressed.join(", ")}` : `no matchup beat its baseline by ${Math.round(100 * margin)} points`}.`));
  history.push({ gen, rate, promoted, mins });
  say(c.dim(`  Generation ${gen} took ${duration(mins * 60000)}. Promoted so far: ${history.filter((h) => h.promoted).length} of ${history.length}.`));
  run.append("iterations.jsonl", {
    iter: gen,
    positions: vData.length,
    decisions: pData.length,
    accuracy: vRes.accuracy,
    logLoss: vRes.logLoss,
    policyAgreement: pRes.agreement,
    policyCrossEntropy: pRes.crossEntropy,
    ...(expertCand !== null ? { expertAgreement: expertCand, expertAgreementChampion: expertBest } : {}),
    arenaWinRate: rate,
    arenaGames: n,
    matchups: Object.fromEntries(byMatchup),
    regressed,
    promoted,
    minutes: Number(mins.toFixed(1)),
  });
}
await pool.close();
writeFileSync(`${DIR}/README.txt`, `best-value.json + best-policy.json are the current champion networks.\nUse them with: gumbel@value=${DIR}/best-value.json;policy=${DIR}/best-policy.json\n`);
say();
say(c.bold("=== Training finished ===") + c.dim(`  ${duration(Date.now() - runStart)} in all`));
for (const h of history) say(`  Generation ${h.gen}: new won ${pct(h.rate)} of its arena, ${h.promoted ? c.green("promoted") : "champion kept"} ${c.dim(`(${duration(h.mins * 60000)})`)}`);
say(`  Champion networks: ${BEST_V}, ${BEST_P}`);
say(`  Full log: ${run.path}/iterations.jsonl`);
setTitle("Training finished");
