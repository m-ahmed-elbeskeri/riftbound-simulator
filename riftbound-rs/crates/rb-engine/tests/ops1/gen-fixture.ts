/**
 * The oracle's answers for the first part of the effect ops
 * (`abilities_ops_1.rs`, `executeEffect`'s cases on `abilities.ts` lines
 * 3603-5710): `fixture.json` beside this file, read by `oracle.rs` (a test
 * module of `abilities_ops_1.rs`).
 *
 * Run from the main checkout, where `port/golden` exists:
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--out <fixture.json>] [--keep 2]
 *
 * The engine (not ui/demo/server) is copied to a temporary directory and the
 * copy of `abilities.ts` has `executeEffect` wrapped, so every call the engine
 * makes is reported, nested ones included. Nothing in `engine/` is changed.
 * Then every action of every golden scenario is replayed on that copy (the
 * `legal` questions are skipped), so what is recorded is what the engine
 * really does on real boards.
 *
 * Calls are bucketed by op and a feature (a field of the effect, a field of
 * the context, the kind of thing targeted, an event or a pause in the result,
 * a part of the state it changed) and only the smallest boards per bucket are
 * kept. A state is written as a diff against the golden state its scenario
 * started from (`bases`): top-level fields that changed, and for the records
 * (`cards`, `permanents`, ...) the key order and the entries that changed
 * (`{"$rec": {keys, set}}`). The state in a result is a diff against the
 * call's input state, the same way. A base's `cards` are indices into `table`,
 * since most bases share most cards.
 *
 * Only `state`, `events` and `pause` of a result are written: an op that hands
 * back a `KillOutcome` also carries its `choice`, which no caller reads.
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
const KEEP = Number(opt("keep", "2"));

type Json = any;

/** The ops of this part, in source order. */
const OPS = [
  "addEnergy", "addPower", "dealDamage", "applyDamage", "draw", "counterSpell", "grantPlayFromTrash", "banishTopToPlay",
  "setBaseMight", "withShownOff", "counterUnlessPaid", "resolveUnlessPaid", "branchOnCardType", "modifyMightEach",
  "modifyMight", "grantKeywordFor", "takeControl", "createToken", "delay", "recall", "returnToHand", "banish",
  "recyclePermanent", "banishZones", "ready", "buff", "stun", "moveUnit", "kill", "killSelf", "killBatch", "killAllUnits",
  "killOthersNamedHere", "becomeUnitGear", "killAnyNumber", "banishThenReplayMany", "replayBanished", "moveGear",
  "defenderKillsHere", "banishFromOpponentHand", "banishPickedUntilHold",
];
const MINE = new Set(OPS);

// ---- the engine, instrumented ---------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-ops1-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
{
  const path = join(tmp, "abilities.ts");
  let text = readFileSync(path, "utf8");
  const re = /^function executeEffect\(/m;
  if (!re.test(text)) throw new Error("abilities.ts: no function executeEffect");
  text = text.replace(re, "function __orig_executeEffect(");
  text += `\nfunction executeEffect(...a: any[]): any { return (globalThis as any).__rbRec(a, () => (__orig_executeEffect as any)(...a)); }\n`;
  writeFileSync(path, text);
}

// ---- recording ------------------------------------------------------------------------
let base: Json = undefined; // the state the current golden scenario started from
interface Kept {
  size: number;
  base: Json;
  state: Json;
  effect: Json;
  context: Json;
  result: Json;
  threw?: string;
}
const buckets = new Map<string, Kept[]>();
const MAX_CARDS = 100;
const calls: Record<string, number> = {};

const sizeOf = (state: Json) => Object.keys(state.cards).length + 2 * Object.keys(state.permanents).length + state.chain.length;

/** String fields whose value is a feature; any other field counts by being there. */
const VALUE_FIELDS = new Set(["to", "until", "of", "read", "who", "domain", "token", "at", "asking", "keyword", "duration"]);

/** What a target id names, on this board. */
function targetKind(state: Json, id: string | undefined): string {
  if (id === undefined) return "undefined";
  if (state.permanents[id] !== undefined) return "permanent";
  if (state.runes[id] !== undefined) return "rune";
  if (state.battlefields[id] !== undefined) return "battlefield";
  if (state.players[id] !== undefined) return "player";
  if (state.chain.some((i: Json) => i.cardId === id || i.sourceId === id)) return "chain";
  if (Object.values(state.players).some((p: Json) => p.legend === id)) return "legend";
  if (Object.values(state.players).some((p: Json) => p.champion === id)) return "champion";
  return state.cards[id] !== undefined ? "card" : "unknown";
}

function features(state: Json, effect: Json, context: Json, r: Json, threw: string | undefined): string[] {
  const out = ["any"];
  if (threw !== undefined) out.push(`throw:${threw}`);
  for (const key of Object.keys(effect)) {
    if (key === "op" || effect[key] === undefined) continue;
    out.push(VALUE_FIELDS.has(key) && typeof effect[key] === "string" ? `e.${key}=${effect[key]}` : `e.${key}`);
  }
  for (const key of Object.keys(context)) {
    if (["controller", "sourceId", "targets"].includes(key) || context[key] === undefined) continue;
    out.push(`c.${key}`);
  }
  out.push(`targets:${Math.min(context.targets.length, 3)}`);
  for (const key of ["targetIndex", "atTargetIndex", "playerIndex"]) {
    if (typeof effect[key] === "number") out.push(`${key}:${targetKind(state, context.targets[effect[key]])}`);
  }
  if (state.showdown !== null) out.push("showdown");
  if (r !== undefined) {
    if (r.pause !== undefined) {
      out.push(`pause:${r.pause.decision.prompt.kind}`);
      out.push(`resume:${r.pause.resume.op}`);
      if (r.events.length > 0) out.push("pause+events");
    } else if (r.events.length === 0 && r.state === state) {
      out.push("nothing");
    }
    for (const type of new Set(r.events.map((e: Json) => e.type))) out.push(`ev:${type}`);
    if (r.events.length > 1) out.push(`events:${Math.min(r.events.length, 4)}`);
    if (r.choice !== undefined) out.push("choice");
    for (const key of Object.keys(r.state)) if (r.state[key] !== state[key]) out.push(`s.${key}`);
  }
  return out;
}

(globalThis as any).__rbRec = (a: Json[], run: () => Json): Json => {
  let result: Json;
  let threw: string | undefined;
  try {
    result = run();
  } catch (error) {
    threw = (error as Error).message;
  }
  const [state, effect, context] = a;
  const op = effect.op;
  if (MINE.has(op)) {
    calls[op] = (calls[op] ?? 0) + 1;
    if (base !== undefined) {
      const small = Object.keys(base.cards).length <= MAX_CARDS;
      const size = sizeOf(state) + sizeOf(base);
      let kept: Kept | undefined;
      for (const feature of features(state, effect, context, result, threw)) {
        // Whole-game boards are too big to keep, unless it is all an op has.
        if (!small && feature !== "any") continue;
        const sig = `${op}|${feature}`;
        const list = buckets.get(sig) ?? [];
        if (list.length < KEEP || list.some((k) => k.size > size)) {
          kept ??= { size, base, state, effect, context, result, ...(threw !== undefined ? { threw } : {}) };
          list.push(kept);
          list.sort((x, y) => x.size - y.size);
          if (list.length > KEEP) list.pop();
          buckets.set(sig, list);
        }
      }
    }
  }
  if (threw !== undefined) throw new Error(threw);
  return result;
};

const actions: Json = await import(pathToFileURL(join(tmp, "actions.ts")).href);

// ---- replaying the golden scenarios ---------------------------------------------------
let replayed = 0;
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

const table: Json[] = [];
const tableIndex = new Map<string, number>();
const tabled = (card: Json): number => {
  const text = JSON.stringify(card);
  if (!tableIndex.has(text)) {
    tableIndex.set(text, table.length);
    table.push(card);
  }
  return tableIndex.get(text)!;
};
const bases: Json[] = [];
const baseIndex = new Map<Json, number>();
const baseOf = (state: Json) => {
  if (!baseIndex.has(state)) {
    baseIndex.set(state, bases.length);
    const cards: Json = {};
    for (const [id, card] of Object.entries(state.cards)) cards[id] = tabled(card);
    bases.push({ ...state, cards });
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
    const r =
      kept.threw !== undefined
        ? { $throws: kept.threw }
        : clean({
            state: diff(kept.state, kept.result.state),
            events: kept.result.events,
            ...(kept.result.pause !== undefined ? { pause: kept.result.pause } : {}),
          });
    cases.push({ sig, b: baseOf(kept.base), s: diff(kept.base, kept.state), e: clean(kept.effect), c: clean(kept.context), r });
  }
}

writeFileSync(outFile, JSON.stringify({ format: "ops1-oracle/1", ops: OPS, calls, table, bases, cases }) + "\n");
rmSync(tmp, { recursive: true, force: true });
const by: Record<string, number> = {};
for (const c of cases) {
  const op = c.sig.split("|")[0];
  by[op] = (by[op] ?? 0) + 1;
}
console.log(`${replayed} scenarios replayed, ${bases.length} bases, ${table.length} distinct cards, ${cases.length} cases -> ${outFile}`);
console.log("calls", calls);
console.log("kept", by);
console.log("no call", OPS.filter((op) => calls[op] === undefined));
