/**
 * The TypeScript half of `rb-sim`'s differential checks (port/SIM.md).
 *
 *   npx tsx sim/cli/sim-diff.ts games --games 348 --from 0 --seed 70000 --out games.jsonl
 *   npx tsx sim/cli/sim-diff.ts decks --seed 90000 --out deck-oracle.jsonl
 *   npx tsx sim/cli/sim-diff.ts matches --from 0 --count 55 --seed 80000 --out bo3-matches.jsonl
 *
 * `matches`: whole best-of-three Matches (sim-diff-matches.ts).
 *
 * `games` plays seeded random-agent games on random legal decks, cycling
 * through every Legend in both seats, and writes one line per game: the deck
 * text, the start and end state hashes, the winner, and a hash of every
 * decision (pick, kind, label, the state hash after each action, the legal-move
 * summary). `--from` lets several processes split one run. It records through
 * `recordTrace`, so a game that disagrees can be recorded in full with
 * `trace-record.ts --seed S --decks random:A,random:B --agents random,random`.
 *
 * `decks` writes `validateSpec` and `sideboarded` verdicts for random decks and
 * broken variants of them, the specs inline, and the same `randomDeck` draws.
 *
 * The bots (port/SIM.md, "The bots"):
 *
 *   npx tsx sim/cli/sim-diff.ts math --out bots-math.jsonl
 *   npx tsx sim/cli/sim-diff.ts models --out bots-models.jsonl
 *   npx tsx sim/cli/sim-diff.ts cases --games 120 --from 0 --seed 110000 --out bots-cases.jsonl [--dump dir]
 *   npx tsx sim/cli/sim-diff.ts botgames --set core --games 300 --from 0 --seed 120000 --out bots-games.jsonl [--dump dir]
 *   npx tsx sim/cli/sim-diff.ts deckops --seed 130000 --out deck-ops.jsonl
 *
 * `math` hashes `Math.exp` and friends on seeded inputs. `models` hashes every
 * number of the model files. `cases` plays games and at every decision records
 * features and entities for both seats, values, and policy rows, logits and
 * priors, the own-goal flags, greedy's scores and each move's tag, as exact bits.
 * `botgames` plays whole games through `runGame`, the agents picking. `deckops`
 * draws `mutate` and `crossover` chains. `--dump` also writes the text behind each
 * game's hashes, one file a game, to find where a port first differs.
 *
 * Run with tsx, never under vitest: `randomDeck` draws from the pool in order,
 * and that order differs under vitest (port/CARDS.md).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { makeAgent, randomAgent, settle } from "../agents/index.js";
import type { Agent } from "../agents/index.js";
import { card, CARD_POOL, eligibleMain, isSignature, legends } from "../cards.js";
import { clone, crossover, deckKey, diffDecks, mutate, randomDeck, sideboarded, validateSpec } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { applyAction, BANNED_CARDS, startGame } from "../engine.js";
import type { GameState, PlayerId } from "../engine.js";
import { entities, moveTag } from "../entities.js";
import { entityPolicyLogitsOf } from "../entitynet.js";
import { features } from "../features.js";
import { runGame } from "../game.js";
import type { Move } from "../moves.js";
import { isOwnGoal, loadPolicy, moveRows, priors } from "../policy.js";
import { mix, rng } from "../rng.js";
import { deckFor } from "../referee/cli-common.js";
import { decisionAt, recordTrace } from "../referee/trace.js";
import type { TraceLine } from "../referee/trace.js";
import { duelSetup } from "../setup.js";
import { holdThreat, loadModel, value } from "../value.js";
import { fnv64, hashLines } from "../../engine/referee/canon.js";
import { stateHash } from "../../engine/referee/summary.js";
import { num, parseArgs } from "./args.js";
import { recordMatches } from "./sim-diff-matches.js";

const mode = process.argv[2] ?? "games";
const args = parseArgs(process.argv.slice(3));
const legendIds = legends().map((c) => c.id);

function playGames(): void {
  const games = num(args.games, legendIds.length);
  const from = num(args.from, 0);
  const base = num(args.seed, 70000);
  const out: string[] = [];
  for (let g = from; g < from + games; g += 1) {
    const seed = base + g;
    const pair: [string, string] = [legendIds[g % legendIds.length]!, legendIds[(g * 7 + 3) % legendIds.length]!];
    const decks: [DeckSpec, DeckSpec] = [deckFor(`random:${pair[0]}`, seed, 0), deckFor(`random:${pair[1]}`, seed, 1)];
    let start = "";
    const stepLines: string[] = [];
    const end = recordTrace({
      seed,
      decks,
      agents: [randomAgent(), randomAgent()],
      agentSpecs: ["random", "random"],
      write: (line: TraceLine) => {
        if (line.type === "start") start = line.h;
        if (line.type === "step") {
          stepLines.push(`${line.i}|${line.actor}|${line.pick}|${line.kind}|${line.label}|${line.h.join(",")}|${line.next}|${line.lm.n}|${line.lm.h}|${line.lm.o}`);
        }
      },
    });
    out.push(
      JSON.stringify({
        g,
        seed,
        legends: pair,
        decks: decks.map((d) => fnv64(JSON.stringify(d))),
        start,
        steps: end.steps,
        reason: end.reason,
        winner: end.winner,
        points: end.points,
        turn: end.turn,
        h: end.h,
        ...(end.error !== undefined ? { error: end.error } : {}),
        decisions: hashLines(stepLines),
      }),
    );
    console.log(`game ${g} seed ${seed} ${pair.join(" v ")}: ${end.steps} steps, ${end.reason}${end.error !== undefined ? ` (${end.error})` : ""}`);
  }
  writeFileSync(args.out ?? "sim-diff-games.jsonl", `${out.join("\n")}\n`);
}

/** The cases: what a list can get wrong, and each thing `sideboarded` checks. */
function deckCases(): void {
  const base = num(args.seed, 90000);
  const lines: string[] = [];
  const write = (row: unknown): void => {
    lines.push(JSON.stringify(row));
  };
  const check = (kind: string, spec: DeckSpec): void => write({ kind, spec, errors: validateSpec(spec) });

  // The same draws: Rust repeats `randomDeck` and must get this text and this verdict.
  legendIds.forEach((legend, i) => {
    const seed = mix(base + i, 7);
    const spec = randomDeck(rng(seed), legend);
    write({ kind: "random", seed, legend, spec, errors: validateSpec(spec) });
  });
  for (let i = 0; i < 40; i += 1) {
    const seed = mix(base + 1000 + i, 7);
    const spec = randomDeck(rng(seed));
    write({ kind: "random", seed, spec, errors: validateSpec(spec) });
  }

  const banned = [...CARD_POOL.values()].find((c) => BANNED_CARDS.includes(c.name))!;
  const neeko = [...CARD_POOL.values()].find((c) => (c.legendChoices ?? 0) > 0);
  const otherLegends = legendIds.slice(0, 5);
  legendIds.slice(0, 6).forEach((legend, i) => {
    const r = rng(mix(base + 2000 + i, 7));
    const spec = randomDeck(r, legend);
    const ids = Object.keys(spec.main).filter((id) => id !== spec.champion);
    const first = ids[0]!;
    const variant = (edit: (s: DeckSpec) => void): DeckSpec => {
      const s = clone(spec);
      edit(s);
      return s;
    };
    check("short", variant((s) => { delete s.main[first]; }));
    check("fourthCopy", variant((s) => { s.main[first] = 4; }));
    check("unknownCard", variant((s) => { s.main["no-such-card"] = 1; }));
    check("unknownBattlefield", variant((s) => { s.battlefields[0] = "no-such-battlefield"; }));
    check("badRuneDomain", variant((s) => { s.runes = { ...s.runes, nope: 1 } as DeckSpec["runes"]; }));
    check("runeCount", variant((s) => { const d = Object.keys(s.runes)[0] as keyof DeckSpec["runes"]; s.runes[d] = (s.runes[d] ?? 0) + 1; }));
    check("banned", variant((s) => { s.main[banned.id] = 1; }));
    check("championAbsent", variant((s) => { delete s.main[s.champion]; }));
    check("sameBattlefields", variant((s) => { s.battlefields[1] = s.battlefields[0]!; }));
    check("extraLegends", variant((s) => { s.extraLegends = otherLegends; }));
    if (neeko !== undefined) {
      check("neekoExtra", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = otherLegends.slice(0, 2); }));
      check("neekoTooMany", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = otherLegends; }));
      check("neekoDuplicate", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = [otherLegends[0]!, otherLegends[0]!]; }));
      check("neekoNotALegend", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = [first]; }));
      check("neekoInSideboard", variant((s) => { s.sideboard = { [neeko.id]: 1 }; s.extraLegends = otherLegends.slice(0, 1); }));
    }

    // Sideboards: ten legal cards not in the main deck, then what breaks one.
    const fresh = eligibleMain(CARD_POOL.get(legend)!).filter((c) => spec.main[c.id] === undefined && !isSignature(c)).map((c) => c.id);
    const side: Record<string, number> = {};
    for (const id of fresh.slice(0, 10)) side[id] = 1;
    const registered = variant((s) => { s.sideboard = side; });
    check("sideboard", registered);
    check("sideboardTooBig", variant((s) => { s.sideboard = { ...side, [fresh[10]!]: 1 }; }));
    check("sideboardCopies", variant((s) => { s.sideboard = { [first]: 3 }; }));
    check("sideboardBattlefield", variant((s) => { s.sideboard = { [s.battlefields[0]!]: 1 }; }));
    check("sideboardUnknown", variant((s) => { s.sideboard = { "no-such-card": 1 }; }));
    check("sideboardBanned", variant((s) => { s.sideboard = { [banned.id]: 1 }; }));
    const swap = (kind: string, swaps: [string, string][], champion?: string): void => {
      const { spec: after, errors } = sideboarded(registered, swaps, champion);
      write({ kind: "sideboarded", case: kind, spec: registered, swaps, ...(champion !== undefined ? { champion } : {}), after, errors });
    };
    const inCard = fresh[0]!;
    swap("one", [[inCard, first]]);
    swap("two", [[inCard, first], [fresh[1]!, ids[1]!]]);
    swap("notInSideboard", [[first, ids[1]!]]);
    swap("notInMain", [[inCard, fresh[1]!]]);
    swap("champion", [], spec.champion);
    swap("championGone", [[inCard, spec.champion]]);
    swap("championUnknown", [], "no-such-card");
    swap("backAndForth", [[inCard, first], [first, inCard]]);
  });
  writeFileSync(args.out ?? "deck-oracle.jsonl", `${lines.join("\n")}\n`);
  console.log(`${lines.length} cases`);
}

// ---------------------------------------------------------------------------
// The bots
// ---------------------------------------------------------------------------

const BITS = new DataView(new ArrayBuffer(8));
/** A number's exact bits as 16 hex digits: `-0` and the last bit show, as JSON would not. */
function hex64(x: number): string {
  BITS.setFloat64(0, x);
  return BITS.getUint32(0).toString(16).padStart(8, "0") + BITS.getUint32(4).toString(16).padStart(8, "0");
}
function hex32(x: number): string {
  BITS.setFloat32(0, x);
  return BITS.getUint32(0).toString(16).padStart(8, "0");
}
const hexes = (xs: ArrayLike<number>): string => Array.from(xs, (x) => hex64(x)).join("");

/** Seeded inputs for each function, over the ranges the networks can reach and past them. */
function mathVectors(): void {
  const lines: string[] = [];
  const special = [0, -0, 1, -1, 2, 0.5, -0.5, 1e-300, 5e-324, 1e-10, -1e-10, 709.7, 709.8, -745, -746, 22, -22, 1e300, Infinity, -Infinity, NaN];
  const fns: [string, (x: number) => number][] = [["exp", Math.exp], ["log", Math.log], ["tanh", Math.tanh], ["expm1", Math.expm1], ["sqrt", Math.sqrt]];
  fns.forEach(([name, fn], f) => {
    lines.push(JSON.stringify({ fn: name, kind: "special", inputs: special.map(hex64), outputs: special.map((x) => hex64(fn(x))) }));
    [1e-9, 1e-4, 0.3, 1, 3, 30, 300, 800].forEach((scale, i) => {
      const r = rng(mix(num(args.seed, 100000), f, i));
      const text: string[] = [];
      for (let k = 0; k < num(args.n, 100000); k += 1) {
        const x = (r() * 2 - 1) * scale;
        // log and sqrt only have a real answer for positive inputs.
        text.push(hex64(fn(name === "log" || name === "sqrt" ? Math.abs(x) : x)));
      }
      lines.push(JSON.stringify({ fn: name, kind: "range", f, i, scale, n: text.length, h: fnv64(text.join("")) }));
    });
  });
  // `layerNorm` writes `x ** 2`, which the Rust writes `x * x`: fdlibm's pow special-cases 2.
  const two = num(args.two, 2);
  const r = rng(num(args.seed, 100000));
  let differ = 0;
  for (let k = 0; k < 1000000; k += 1) {
    const x = (r() * 2 - 1) * 8;
    if (Math.pow(x, two) !== x * x) differ += 1;
  }
  lines.push(JSON.stringify({ fn: "pow2", differ }));
  writeFileSync(args.out ?? "bots-math.jsonl", `${lines.join("\n")}\n`);
  console.log(`${lines.length} rows; pow(x, 2) != x * x on ${differ} of 1000000`);
}

/** The files the differential loads: entity networks, a linear model, small networks. */
const MODEL_FILES = ["models/benchmark-v9/best-value.json", "models/benchmark-v9/best-policy.json", "models/value.json", "models/exit2/best-value.json", "models/exit2/best-policy.json"];

/** Every number in a parsed JSON value, in key order: what the Rust loader has to read exactly. */
function numbersOf(x: unknown, out: string[]): void {
  if (typeof x === "number") out.push(hex64(x));
  else if (Array.isArray(x)) for (const item of x) numbersOf(item, out);
  else if (x !== null && typeof x === "object") for (const v of Object.values(x)) numbersOf(v, out);
}

function modelHashes(): void {
  const lines = MODEL_FILES.map((path) => {
    const out: string[] = [];
    numbersOf(JSON.parse(readFileSync(path, "utf8")), out);
    return JSON.stringify({ path, numbers: out.length, h: fnv64(out.join("")) });
  });
  writeFileSync(args.out ?? "bots-models.jsonl", `${lines.join("\n")}\n`);
  console.log(lines.join("\n"));
}

const BENCH = "value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json";
const SMALL = "value=models/exit2/best-value.json;policy=models/exit2/best-policy.json";
const PROPER = ["yi", "vex", "kennen", "irelia"];

/** Everything the bots read at one decision, as the text its hash is taken over. */
function decisionText(state: GameState, actor: PlayerId, moves: Move[]): string {
  const benchValue = loadModel(BENCH_VALUE);
  const linear = LINEAR;
  const policy = loadPolicy("models/benchmark-v9/best-policy.json");
  const lines: string[] = [];
  for (const p of ["p1", "p2"] as PlayerId[]) {
    lines.push(`F ${p} ${hexes(features(state, p))}`);
    const e = entities(state, p);
    lines.push(`E ${p} ${e.names.join(",")} ${Array.from(e.feats, (x) => hex32(x)).join("")}`);
    lines.push(`V ${p} ${hex64(value(benchValue, state, p))} ${hex64(value(linear, state, p))}`);
  }
  lines.push(`T ${holdThreat(state)}`);
  const last = moves.map((m) => m.actions[m.actions.length - 1] as unknown as { type: string; [k: string]: unknown });
  lines.push(`K ${moves.map((m) => m.kind).join(",")}`);
  lines.push(`M ${last.map((a) => { const t = moveTag(state, a); return `${t.source}/${t.targets.join("+")}/${t.dest}`; }).join(";")}`);
  lines.push(`O ${moves.map((m) => (isOwnGoal(state, actor, m) ? 1 : 0)).join("")}`);
  const rows = moveRows(state, actor, moves);
  lines.push(`R ${rows.map(hexes).join(" ")}`);
  lines.push(`L ${hexes(entityPolicyLogitsOf(policy!.entity!, state, actor, rows, last))}`);
  lines.push(`P ${hexes(priors(state, actor, moves, policy, benchValue).p)}`);
  lines.push(`N ${hexes(priors(state, actor, moves, null, benchValue).p)}`);
  lines.push(`G ${hexes(moves.map((m) => value(benchValue, settle(m.next), actor)))}`);
  lines.push(`H ${hexes(moves.map((m) => value(linear, settle(m.next), actor)))}`);
  return lines.join("\n");
}

const BENCH_VALUE = "models/benchmark-v9/best-value.json";
const LINEAR = loadModel("models/value.json");

/** Game `g` of `cases`: which decks and agents reach which states. */
function caseSetup(g: number, seed: number): { decks: [DeckSpec, DeckSpec]; specs: [string, string]; refs: [string, string] } {
  let refs: [string, string];
  let specs: [string, string];
  if (g % 3 === 1) {
    const k = Math.floor(g / 3) % 16;
    refs = [PROPER[k % 4]!, PROPER[Math.floor(k / 4)]!];
    specs = [`policy@${BENCH}`, "greedy"];
  } else {
    refs = [`random:${legendIds[g % legendIds.length]!}`, `random:${legendIds[(g * 7 + 3) % legendIds.length]!}`];
    specs = g % 3 === 0 ? ["random", "random"] : ["greedy", "random"];
  }
  return { refs, specs, decks: [deckFor(refs[0], seed, 0), deckFor(refs[1], seed, 1)] };
}

function playCases(): void {
  const games = num(args.games, 120);
  const from = num(args.from, 0);
  const base = num(args.seed, 110000);
  if (args.dump !== undefined) mkdirSync(args.dump, { recursive: true });
  const out: string[] = [];
  for (let g = from; g < from + games; g += 1) {
    const seed = base + g;
    const { decks, specs, refs } = caseSetup(g, seed);
    const agents = specs.map((spec) => makeAgent(spec, LINEAR)) as [Agent, Agent];
    const started = startGame(duelSetup(decks[0], decks[1], seed));
    if (!started.ok) throw new Error(`setup: ${JSON.stringify(started.errors)}`);
    let state = started.state;
    const r = rng(mix(seed, 0xa11ce));
    const texts: string[] = [];
    const hashes: string[] = [];
    let reason = "maxSteps";
    let error: string | undefined;
    let step = 0;
    try {
      for (; step < 4000; step += 1) {
        if (state.winner !== null) {
          reason = "winner";
          break;
        }
        const decision = decisionAt(state);
        if (decision === null || decision.moves.length === 0) {
          reason = "noMoves";
          break;
        }
        const { actor, moves } = decision;
        const chosen = agents[actor === "p1" ? 0 : 1]!.choose(state, actor, moves, r);
        const pick = moves[chosen] !== undefined ? chosen : 0;
        const text = `${step} ${actor} ${pick} ${moves.length}\n${decisionText(state, actor, moves)}\nS ${stateHash(moves[pick]!.next)}`;
        hashes.push(fnv64(text));
        if (args.dump !== undefined) texts.push(text);
        state = moves[pick]!.next;
      }
    } catch (err) {
      reason = "error";
      error = (err as Error).message;
    }
    if (args.dump !== undefined) writeFileSync(`${args.dump}/case-${g}.txt`, `${texts.join("\n")}\n`);
    out.push(JSON.stringify({ g, seed, refs, agents: specs, decks: decks.map((d) => fnv64(JSON.stringify(d))), steps: step, reason, winner: state.winner, turn: state.turn.number, h: stateHash(state), ...(error !== undefined ? { error } : {}), decisions: hashLines(hashes), first10: hashLines(hashes.slice(0, 10)) }));
    console.log(`case ${g} seed ${seed} ${refs.join(" v ")}: ${step} decisions, ${reason}${error !== undefined ? ` (${error})` : ""}`);
  }
  writeFileSync(args.out ?? "bots-cases.jsonl", `${out.join("\n")}\n`);
}

/** The pairs of agents `botgames` cycles through. */
function agentPairs(set: string): [string, string][] {
  const cap = "ms=100000000";
  if (set === "gumbel") {
    return [
      [`gumbel:${cap},sims=8@${BENCH}`, `policy@${BENCH}`],
      [`policy@${BENCH}`, `gumbel:${cap},sims=8@${BENCH}`],
      [`gumbel:${cap},sims=8,explore=1@${BENCH}`, `gumbel:${cap},sims=8,depth=0@${BENCH}`],
      [`gumbel:${cap},sims=16,m=4,depth=1@${BENCH}`, `greedy@${BENCH}`],
      [`greedy`, `gumbel:${cap},sims=8,reply=1@${BENCH}`],
      [`gumbel:${cap},sims=8,rollout=1,settle=1@${BENCH}`, `random`],
      [`gumbel:${cap},sims=8,cheat=1@${SMALL}`, `gumbel:${cap},sims=8,rollout=1@${SMALL}`],
      [`gumbel:${cap},sims=8`, `gumbel:${cap},sims=8,depth=0,eps=0.3`],
    ];
  }
  if (set === "gumbel96") {
    const full = `gumbel:${cap},sims=96@${BENCH}`;
    return [
      [full, `policy@${BENCH}`],
      [`policy@${BENCH}`, full],
    ];
  }
  return [
    ["greedy", "greedy"],
    [`greedy@${BENCH}`, `greedy@${BENCH}`],
    [`policy@${BENCH}`, `policy@${BENCH}`],
    [`policy@${BENCH}`, `greedy@${BENCH}`],
    [`greedy@${BENCH}`, `policy@${BENCH}`],
    [`policy@${BENCH}`, "random"],
    ["random", `policy@${BENCH}`],
    [`greedy@${BENCH}`, "random"],
    ["random", `greedy@${BENCH}`],
    [`greedy:temp=0.05@${BENCH}`, `policy@${BENCH}`],
    [`policy@${BENCH}`, "greedy:temp=0.1"],
    [`policy:rest=0@${BENCH}`, `greedy:hold=0@${BENCH}`],
    [`policy@${SMALL}`, "greedy@models/exit2/best-value.json"],
    ["policy", "greedy:rest=0"],
  ];
}

/**
 * Whole games through `runGame`, the agents picking. `g` below `16 * pairs` plays
 * the proper decks, every directed pairing with every pair of agents; past that,
 * random legal decks, cycling through the Legends.
 */
function playBotGames(): void {
  const set = args.set ?? "core";
  const pairs = agentPairs(set);
  const games = num(args.games, 16 * pairs.length + legendIds.length);
  const from = num(args.from, 0);
  const base = num(args.seed, 120000);
  // A search is slow in TypeScript: a game can stop early, and agree up to there.
  const maxSteps = args["max-steps"] !== undefined ? Number(args["max-steps"]) : undefined;
  if (args.dump !== undefined) mkdirSync(args.dump, { recursive: true });
  const out: string[] = [];
  for (let g = from; g < from + games; g += 1) {
    const seed = base + g;
    const specs = pairs[g % pairs.length]!;
    let refs: [string, string];
    if (g < 16 * pairs.length) {
      const k = Math.floor(g / pairs.length) % 16;
      refs = [PROPER[k % 4]!, PROPER[Math.floor(k / 4)]!];
    } else {
      refs = [`random:${legendIds[g % legendIds.length]!}`, `random:${legendIds[(g * 7 + 3) % legendIds.length]!}`];
    }
    const decks: [DeckSpec, DeckSpec] = [deckFor(refs[0], seed, 0), deckFor(refs[1], seed, 1)];
    const lines: string[] = [];
    const watched = specs.map((spec): Agent => {
      const agent = makeAgent(spec, LINEAR);
      const choose = agent.choose.bind(agent);
      agent.choose = (state, me, moves, r) => {
        const i = choose(state, me, moves, r);
        const search = agent.lastSearch === undefined ? "-" : `${hexes(agent.lastSearch.target)}/${agent.lastSearch.q === undefined ? "-" : hex64(agent.lastSearch.q)}/${agent.lastSearch.rows.map(hexes).join("")}`;
        lines.push(`${me} ${i} ${moves.length} ${moves[i]?.kind} ${agent.lastValue === undefined ? "-" : hex64(agent.lastValue)} ${search}`);
        return i;
      };
      return agent;
    }) as [Agent, Agent];
    const t0 = Date.now();
    const rec = runGame({ seed, decks, agents: watched, model: LINEAR, ...(maxSteps !== undefined ? { maxSteps } : {}) });
    const ms = Date.now() - t0;
    const started = startGame(duelSetup(decks[0], decks[1], seed));
    if (!started.ok) throw new Error(`setup: ${JSON.stringify(started.errors)}`);
    let state = started.state;
    for (const a of rec.actions) {
      const res = applyAction(state, a);
      if (!res.ok) throw new Error(`game ${g}: replay refused: ${res.reason}`);
      state = res.state;
    }
    const reason = rec.error !== undefined ? (rec.error.startsWith("no legal moves") ? "noMoves" : "error") : rec.winner !== null ? "winner" : "maxSteps";
    if (args.dump !== undefined) writeFileSync(`${args.dump}/game-${g}.txt`, `${lines.join("\n")}\n`);
    out.push(JSON.stringify({ g, seed, refs, agents: specs, ...(maxSteps !== undefined ? { maxSteps } : {}), decks: decks.map((d) => fnv64(JSON.stringify(d))), steps: rec.steps, reason, winner: rec.winner, points: rec.points, turn: rec.turns, h: stateHash(state), ...(rec.error !== undefined ? { error: rec.error } : {}), picks: hashLines(lines), ms }));
    console.log(`bot game ${g} seed ${seed} ${refs.join(" v ")} [${specs.join(" | ")}]: ${rec.steps} decisions, ${reason}, winner ${rec.winner}, ${ms} ms`);
  }
  writeFileSync(args.out ?? "bots-games.jsonl", `${out.join("\n")}\n`);
}

const specHash = (spec: DeckSpec): string => fnv64(JSON.stringify(spec));

/** One `mutate` chain: each step's list by hash, with what `deckKey`, `diffDecks` and `validateSpec` say of it. */
function mutateChain(start: DeckSpec, steps: number, r: ReturnType<typeof rng>): { steps: unknown[]; last: DeckSpec } {
  const row: unknown[] = [];
  let spec = start;
  for (let k = 0; k < steps; k += 1) {
    const { spec: next, mutation } = mutate(spec, r);
    row.push({ h: specHash(next), mutation, key: fnv64(deckKey(next)), diff: diffDecks(spec, next), errors: validateSpec(next) });
    spec = next;
  }
  return { steps: row, last: spec };
}

/** `mutate` chains from a random deck of every Legend, `crossover`s of them, and the keys. */
function deckOps(): void {
  const base = num(args.seed, 130000);
  const lines: string[] = [];
  const legendsAndNone = [...legendIds, ...Array.from({ length: 20 }, () => undefined)];
  legendsAndNone.forEach((legend, i) => {
    const seed = mix(base + i, 11);
    const r = rng(seed);
    const first = randomDeck(r, legend);
    const { steps, last } = mutateChain(first, 12, r);
    const child = crossover(first, last, r);
    const otherLegend = legendIds[(i * 5 + 1) % legendIds.length]!;
    const other = randomDeck(r, otherLegend);
    const foreign = crossover(child, other, r);
    lines.push(JSON.stringify({ seed, legend: legend ?? null, first: specHash(first), firstKey: deckKey(first), steps, child: specHash(child), childKey: fnv64(deckKey(child)), childDiff: diffDecks(first, child), childErrors: validateSpec(child), otherLegend, other: specHash(other), foreign: specHash(foreign), foreignKey: fnv64(deckKey(foreign)) }));
  });
  // A list holding Neeko, Blending In, whose chosen legends `mutate` keeps in step.
  const neeko = [...CARD_POOL.values()].find((c) => (c.legendChoices ?? 0) > 0)!;
  const able = legendIds.filter((id) => eligibleMain(card(id)).some((c) => c.id === neeko.id));
  for (let i = 0; i < 12; i += 1) {
    const seed = mix(base + 5000 + i, 11);
    const r = rng(seed);
    const legend = able[i % able.length]!;
    const first = randomDeck(r, legend);
    const out = Object.keys(first.main).find((id) => id !== first.champion && id !== neeko.id)!;
    if (first.main[out]! > 1) first.main[out] = first.main[out]! - 1;
    else delete first.main[out];
    first.main[neeko.id] = (first.main[neeko.id] ?? 0) + 1;
    const { steps, last } = mutateChain(first, 30, r);
    const child = crossover(first, last, r);
    lines.push(JSON.stringify({ seed, legend, neeko: { out, card: neeko.id }, first: specHash(first), firstKey: deckKey(first), steps, child: specHash(child), childKey: fnv64(deckKey(child)), childDiff: diffDecks(first, child), childErrors: validateSpec(child) }));
  }
  writeFileSync(args.out ?? "deck-ops.jsonl", `${lines.join("\n")}\n`);
  console.log(`${lines.length} rows`);
}

if (mode === "games") playGames();
else if (mode === "decks") deckCases();
else if (mode === "matches") recordMatches(args);
else if (mode === "math") mathVectors();
else if (mode === "models") modelHashes();
else if (mode === "cases") playCases();
else if (mode === "botgames") playBotGames();
else if (mode === "deckops") deckOps();
else throw new Error(`unknown mode '${mode}' (games, decks, matches, math, models, cases, botgames, deckops)`);
