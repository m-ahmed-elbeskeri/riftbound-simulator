/**
 * The oracle's answers for `abilities_ops_4.rs`, the `executeEffect` cases on
 * `engine/src/abilities.ts` lines 9932-12004: `fixture.json` beside this file,
 * read by `oracle.rs` (a test module of `abilities_ops_4.rs`).
 *
 * Run from the main checkout, where `port/golden` exists:
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--out <fixture.json>]
 *
 * The engine (not ui/demo/server) is copied to a temporary directory, and the
 * copy of `abilities.ts` has `executeEffect` wrapped so every call is reported
 * to a recorder (nested calls too, since `execute` goes through the wrapper's
 * name). Nothing in `engine/` is changed. Then every action of every golden
 * scenario is replayed on that copy, so the calls recorded are the ones the
 * engine really makes, on real boards. Only the calls of the ops in `OPS` are
 * kept.
 *
 * Calls are bucketed per op by what they did (the shape of the outcome, the
 * options on the effect, the kind of answer) and only the smallest boards per
 * bucket are kept. A state is written as a diff against the golden state its
 * scenario started from (`bases`): top-level fields that changed, and for the
 * records (`cards`, `permanents`, ...) the key order and the entries that
 * changed (`{"$rec": {keys, set}}`). The state in a result is a diff against
 * the call's input state, the same way.
 *
 * Then `synthetic.ts` runs the ops no scenario reaches, or reaches only
 * partly, on small golden boards, through the same recorder: the answers are
 * still the TypeScript's, on boards it never produced by playing. Those cases
 * are marked `"syn": true`, and the Rust test counts them apart.
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? fallback : argv[at + 1]!;
};
const goldenDir = resolve(opt("golden", "port/golden"));
const engineDir = resolve(opt("engine", "engine/src"));
const outFile = resolve(opt("out", join(import.meta.dirname, "fixture.json")));

type Json = any;

/** Every op whose `case` is on abilities.ts lines 9932-12004. */
const OPS = new Set(
  `moveSourceWithUnit opponentPlaysFromHand opponentPlaysChosen playFromTrashUpToPaid investigateHand investigatePick isolate moveSourceIfStronger
   nameTag setNamedTag nameSpell setNamedSpell giveSourceControl linkCopy banishTrashUnitsWithSource playBanishedWithSource grantBanishmentPlay
   banishWithSource playBanishedTarget asOpponent pickUnitsWithin actOnChosenWithin burnThenPump playFromOpponentTrash playTheirTrashChosen
   moveToAllyLocation dealDamageUnless grantDeathShield payCost playSourceFromTrash discardThenDealCost dealDiscardedCost damageUnlessDraw
   revealOpponentsTopToPlay banishOpponentRevealedToPlay placeBanishedPlay resolveDamageUnlessDraw nextUnitKeyword nextUnitPlayedBonus
   nextSpellBonusDamage unitsEnterReadyThisTurn revealUntilUnitPlay spendBuffsToReady readyChosenSpendingBuffs modifyMightPerTags pullEnemyHere
   moveChosenHere moveSourceToUnit moveUnitsWithin moveChosenWithin replaceWithBrush restoreBattlefield banishSpellWithSource killUnitsWithin
   killChosenWithin takeControlOfSpell retargetSpell eachUnitHere recycleFromTrash takeTrashRecycled raiseMightTo takeExtraTurn promiseLook
   promiseChosen promisePlay promisePlace promiseCast readySelf payLegendCost killToGiveMight removeBuff attachGear eachOpponentChooses opponentChose
   buffBonus onSource detachNamedFromSource payXEnergyAddPower takeXEnergyAddPower playUnitFromHandTo takeHandPlay placeHandPlay payHandPlayExtra
   playExtraAnswered lendKeywordsAndMight stealGear detachOneFrom dancingGrenade grenadeAgain seq putFromHandOnDeck putChosenOnDeck placeOnDeck
   moveFriendlyTokensHere mayPayThen paidThen createTokensAtChosen grantPlayerTrigger`.split(/\s+/),
);

// ---- the engine, instrumented ---------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-ops4-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
{
  const path = join(tmp, "abilities.ts");
  const text = readFileSync(path, "utf8");
  const re = /^function executeEffect\(/m;
  if (!re.test(text)) throw new Error("abilities.ts: no function executeEffect");
  writeFileSync(
    path,
    text.replace(re, "function __orig_executeEffect(") +
      `\nexport function executeEffect(...a: any[]): any { return (globalThis as any).__rbRec(a, () => (__orig_executeEffect as any)(...a)); }\n`,
  );
}

// ---- recording ------------------------------------------------------------------------
let base: Json = undefined; // the state the current golden scenario started from
let synthetic = false;
interface Kept {
  op: string;
  size: number;
  base: Json;
  args: Json[];
  result: Json;
  threw?: string;
  syn: boolean;
}
const buckets = new Map<string, Kept[]>();
const MAX_CARDS = 100;
const PER_FEATURE = 2;
const calls: Record<string, number> = {};

const sizeOf = (state: Json) => Object.keys(state.cards).length + 2 * Object.keys(state.permanents).length + state.chain.length;

/** What a call did, as bucket names. */
function features(state: Json, effect: Json, context: Json, r: Json, threw?: string): string[] {
  const out: string[] = [];
  if (threw !== undefined) return [`threw:${threw}`];
  const eventTypes = [...new Set<string>(r.events.map((e: Json) => e.type))].sort().join("+");
  const changed = r.state !== state && JSON.stringify(r.state) !== JSON.stringify(state);
  const prompt = r.pause?.decision.prompt;
  out.push(`shape:${prompt?.kind ?? "-"}|${r.pause?.resume.op ?? "-"}|${changed ? "changed" : "same"}|${eventTypes}`);
  if (prompt !== undefined && prompt.mayFund === true) out.push("mayFund");
  if (r.pause !== undefined && r.pause.decision.player !== context.controller) out.push("asks another player");
  for (const key of Object.keys(effect)) {
    if (key !== "op" && effect[key] !== undefined) {
      const value = effect[key];
      out.push(`opt:${key}${typeof value === "string" || typeof value === "boolean" ? `=${value}` : ""}`);
    }
  }
  if (effect.op === "seq") out.push(`seq:${effect.steps.length === 1 ? "one" : effect.steps.length === 2 ? "two" : "more"}|${effect.steps[0]?.op}`);
  if (effect.op === "eachUnitHere" || effect.op === "onSource" || effect.op === "asOpponent") out.push(`inner:${effect.effect.op}`);
  if (effect.op === "paidThen" || effect.op === "mayPayThen" || effect.op === "playExtraAnswered") out.push(`then:${effect.then.op}`);
  const answer = context.answer;
  out.push(`answer:${answer === undefined ? "absent" : answer.length === 0 ? "empty" : answer[0] === "none" ? "none" : answer.length > 1 ? "several" : "one"}`);
  if (Array.isArray(effect.legal) && answer?.[0] !== undefined) out.push(`answer in legal:${effect.legal.includes(answer[0])}`);
  if (context.controller !== state.turn.player) out.push("not the turn player's");
  for (const key of ["sourceLocation", "eventLocation", "tollPaid", "playExtras", "deckPeeked"]) if (context[key] !== undefined) out.push(`ctx.${key}`);
  if (r.pause !== undefined && r.pause.context.answer !== undefined) out.push("pause keeps the answer");
  return out;
}

let depth = 0;
let synLabel = "";
(globalThis as any).__rbRec = (a: Json[], run: () => Json): Json => {
  const op = a[1].op;
  if (!OPS.has(op)) return run();
  const top = depth === 0;
  let result: Json;
  let threw: string | undefined;
  depth += 1;
  try {
    result = run();
  } catch (error) {
    threw = (error as Error).message;
  }
  depth -= 1;
  calls[op] = (calls[op] ?? 0) + 1;
  // Whole-game boards (the soaks) are left out: a fixture of them would be
  // tens of megabytes. A synthetic call is kept as itself, under its own name
  // (the calls it makes in turn have no scenario to answer to).
  if (base !== undefined && (synthetic ? top : Object.keys(base.cards).length <= MAX_CARDS)) {
    // The base is written in full, so a small one is worth more than a small state.
    const size = sizeOf(a[0]) + sizeOf(base);
    let kept: Kept | undefined;
    for (const feature of synthetic ? [`synthetic ${synLabel}`] : features(a[0], a[1], a[2], result, threw)) {
      const sig = `${op}|${feature}`;
      const list = buckets.get(sig) ?? [];
      const limit = op === "seq" ? 1 : PER_FEATURE; // Sequences are the most common op by far; one board per bucket is enough.
      if (list.length < limit || list.some((k) => k.size > size)) {
        kept ??= { op, size, base, args: a, result, ...(threw !== undefined ? { threw } : {}), syn: synthetic };
        list.push(kept);
        list.sort((x, y) => x.size - y.size);
        if (list.length > limit) list.pop();
        buckets.set(sig, list);
      }
    }
  }
  if (threw !== undefined) throw new Error(threw);
  return result;
};

const actions: Json = await import(pathToFileURL(join(tmp, "actions.ts")).href);
const A: Json = await import(pathToFileURL(join(tmp, "abilities.ts")).href);

// ---- replaying the golden scenarios ---------------------------------------------------
let replayed = 0;
const smallBases: Json[] = [];
for (const file of readdirSync(goldenDir).sort()) {
  if (!file.endsWith(".jsonl")) continue;
  const states = new Map<string, string>();
  for (const text of readFileSync(join(goldenDir, file), "utf8").split("\n")) {
    if (text === "") continue;
    if (text.startsWith('{"type":"state"')) {
      const line = JSON.parse(text);
      states.set(line.h, JSON.stringify(line.state));
      continue;
    }
    const test = JSON.parse(text);
    for (const scenario of test.scenarios) {
      const json = states.get(scenario.initial);
      if (json === undefined || scenario.recorderError !== undefined) continue;
      let state = JSON.parse(json);
      base = state;
      if (smallBases.length < 400 && Object.keys(state.cards).length <= 40) smallBases.push(state);
      for (const step of scenario.steps) {
        if (step.action === undefined) continue;
        try {
          const res = actions.applyAction(state, step.action);
          if (res.ok) state = res.state;
        } catch {
          // recorded as a throw in the scenario; the state stands
        }
      }
      base = undefined;
      replayed += 1;
    }
  }
}
const reachedByScenarios: Record<string, number> = { ...calls };

// ---- the ops no scenario reaches, or reaches only partly ------------------------------
const SYN = (await import(pathToFileURL(join(import.meta.dirname, "synthetic.ts")).href)) as Json;
synthetic = true;
SYN.runSynthetic(smallBases, (state: Json, effect: Json, context: Json, label: string, from: Json) => {
  base = from;
  synLabel = label;
  try {
    A.executeEffect(state, effect, context);
  } catch {
    // recorded as a throw
  }
  base = undefined;
});

// ---- encoding -------------------------------------------------------------------------
const RECORDS = ["cards", "permanents", "players", "battlefields", "runes", "facedown", "triggeredThisTurn"];
function diff(from: Json, to: Json): Json {
  const changedFields: Json = {};
  const removed: string[] = [];
  for (const key of Object.keys(to)) {
    if (to[key] === undefined) continue;
    if (from[key] !== undefined && JSON.stringify(from[key]) === JSON.stringify(to[key])) continue;
    const a = from[key];
    const b = to[key];
    if (RECORDS.includes(key) && a !== null && typeof a === "object" && b !== null && typeof b === "object") {
      const set: Json = {};
      for (const k of Object.keys(b)) if (a[k] === undefined || JSON.stringify(a[k]) !== JSON.stringify(b[k])) set[k] = b[k];
      changedFields[key] = { $rec: { keys: Object.keys(b), set } };
    } else {
      changedFields[key] = b;
    }
  }
  for (const key of Object.keys(from)) if (from[key] !== undefined && to[key] === undefined) removed.push(key);
  return { $diff: { changed: changedFields, removed } };
}
const clean = (v: Json): Json => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

const bases: Json[] = [];
const baseIndex = new Map<Json, number>();
const baseOf = (state: Json) => {
  if (!baseIndex.has(state)) {
    baseIndex.set(state, bases.length);
    bases.push(state);
  }
  return baseIndex.get(state)!;
};

const cases: Json[] = [];
const written = new Set<Kept>();
for (const [sig, list] of [...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
  for (const kept of list) {
    // One call can be the smallest for several features: written once, under the first.
    if (written.has(kept)) continue;
    written.add(kept);
    const b = baseOf(kept.base);
    const r = kept.threw !== undefined ? { $throws: kept.threw } : clean({ ...kept.result, state: diff(kept.args[0], kept.result.state) });
    cases.push({ op: kept.op, sig, b, s: diff(kept.base, kept.args[0]), e: clean(kept.args[1]), c: clean(kept.args[2]), r, ...(kept.syn ? { syn: true } : {}) });
  }
}

writeFileSync(outFile, JSON.stringify({ format: "ops4-oracle/1", bases, cases, reached: Object.keys(reachedByScenarios).sort() }) + "\n");
rmSync(tmp, { recursive: true, force: true });
const kept: Record<string, number> = {};
for (const c of cases) kept[c.op] = (kept[c.op] ?? 0) + 1;
const unreached = [...OPS].filter((op) => reachedByScenarios[op] === undefined);
const never = [...OPS].filter((op) => calls[op] === undefined);
console.log(`${replayed} scenarios replayed, ${bases.length} bases, ${cases.length} cases -> ${outFile}`);
console.log("kept", kept);
console.log("calls by scenarios", reachedByScenarios);
console.log(`ops no scenario reaches (${unreached.length}):`, unreached.join(" "));
console.log(`ops with no case at all (${never.length}):`, never.join(" "));
