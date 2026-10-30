/**
 * The oracle's answers for the triggers part of the Rust port (`triggers.rs`,
 * `events.rs`, `tasks.rs`): `fixture.json` beside this file, read by
 * `oracle.rs` (a test module of `triggers.rs`).
 *
 * Run from the main checkout, where `port/golden` exists:
 *
 *   npx tsx <this file> [--golden port/golden] [--engine engine/src] [--cards port/cards.json] [--out <fixture.json>]
 *
 * The engine (not ui/demo/server) is copied to a temporary directory, and
 * the copies of `triggers.ts`, `tasks.ts` and `events.ts` are changed in two
 * ways: their internal functions are exported, and the functions under test
 * are wrapped so every call is reported to a recorder (internal calls too,
 * since a module's own calls go through the wrapper's name). Nothing in
 * `engine/` is changed. Then every action of every golden scenario is
 * replayed on that copy (the `legal` questions are skipped), so the calls
 * recorded are the ones the engine really makes, on real boards.
 *
 * Calls are bucketed by a signature (what they did, roughly) and only the
 * smallest few boards per bucket are kept. A state is written as a diff
 * against the golden state its scenario started from (`bases`): top-level
 * fields that changed, and for the records (`cards`, `permanents`, ...) the
 * key order and the entries that changed (`{"$rec": {keys, set}}`). A state
 * in a result is a diff against the call's input state, the same way.
 *
 * Each kept `harvestTriggers` call also gets the internals it rests on, run
 * on the same input: `triggerSources` (an FNV-1a hash of its sorted-key
 * JSON), `matches` for every source, triggered ability and event (a string
 * of 0 and 1), `holdEchoes`, `subjectOf`, `locationNamedBy` and the play
 * helpers per event, and `noteMoves`. `addsAtOnce` runs on every triggered
 * ability in the card pool.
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
const cardsFile = resolve(opt("cards", "port/cards.json"));
const outFile = resolve(opt("out", join(import.meta.dirname, "fixture.json")));

type Json = any;

// ---- the engine, instrumented ---------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), "rb-triggers-oracle-"));
cpSync(engineDir, tmp, {
  recursive: true,
  filter: (src) => !/[\\/](ui|demo|server)([\\/]|$)/.test(src.slice(engineDir.length)),
});
function instrument(file: string, wrap: string[], alsoExport: string[]): void {
  const path = join(tmp, file);
  let text = readFileSync(path, "utf8");
  let tail = "\n";
  for (const name of wrap) {
    const re = new RegExp(`^(export )?function ${name}\\(`, "m");
    if (!re.test(text)) throw new Error(`${file}: no function ${name}`);
    text = text.replace(re, `function __orig_${name}(`);
    tail += `export function ${name}(...a: any[]): any { return (globalThis as any).__rbRec("${name}", a, () => (__orig_${name} as any)(...a)); }\n`;
  }
  if (alsoExport.length > 0) tail += `export { ${alsoExport.join(", ")} };\n`;
  writeFileSync(path, text + tail);
}
instrument(
  "triggers.ts",
  ["harvestTriggers"],
  ["subjectMatches", "locationOf", "standsHere", "atBattlefield", "locationNamedBy", "matches", "printedPowerPips", "playedFromFacedown", "playedFromZone", "subjectOf", "triggerSources", "holdEchoes"],
);
instrument(
  "tasks.ts",
  [
    "askAboutReplacement",
    "unassigned",
    "runTask",
    "applyCombatAssignment",
    "applyMulligan",
    "applyStagedShowdown",
    "applyDamageOrder",
    "applyReplacementOrder",
    "park",
    "applyResumeAnswer",
    "enqueue",
    "enqueueNext",
    "resolveAddsAtOnce",
    "runTasks",
    "endTurn",
    "beginTurn",
    "noteMoves",
  ],
  ["addsAtOnce"],
);
instrument("events.ts", ["exhaustedTogether"], []);

// ---- recording ------------------------------------------------------------------------
let base: Json = undefined; // the state the current golden scenario started from
let depth = 0;
interface Kept {
  f: string;
  size: number;
  base: Json;
  args: Json[];
  result: Json;
  threw?: string;
}
const buckets = new Map<string, Kept[]>();
const MAX_CARDS = 100;
const calls: Record<string, number> = {};

const isState = (v: Json) => v !== null && typeof v === "object" && "turnOrder" in v && "permanents" in v && "chain" in v;
const sizeOf = (state: Json) => Object.keys(state.cards).length + 2 * Object.keys(state.permanents).length + state.chain.length;
const types = (events: Json[]) => [...new Set(events.map((e: Json) => e.type))].sort().join(",");
const kinds = (tasks: Json[]) => tasks.map((t: Json) => t.kind).join(",");
const changed = (a: Json, b: Json) => a !== b && JSON.stringify(a) !== JSON.stringify(b);

/** A trigger condition's shape: what it watches and which options it sets. */
const shape = (trigger: Json) =>
  `${trigger.on}{${Object.keys(trigger)
    .filter((k) => k !== "on")
    .sort()
    .map((k) => (typeof trigger[k] === "string" ? `${k}=${trigger[k]}` : k))
    .join(",")}}`;
/** The events each condition reads (what a near miss is near to). */
const NATURAL: Record<string, string[]> = {
  unitPlayed: ["unitPlayed"],
  spellPlayed: ["spellPlayed"],
  cardPlayed: ["unitPlayed", "spellPlayed"],
  exhausted: ["exhausted"],
  mightReduced: ["mightReduced"],
  buffSpent: ["buffSpent"],
  combatStarted: ["combatOpened"],
  showdownOpened: ["showdownOpened"],
  permanentKilled: ["unitKilled"],
  leftBoard: ["leftBoard", "unitKilled"],
  stunned: ["stunned"],
  attachedTo: ["attached"],
  buffed: ["buffed"],
  cardDiscarded: ["cardDiscarded"],
  cardsSeen: ["cardsSeen", "cardRevealed"],
  cardDrawn: ["cardDrawn"],
  runeRecycled: ["runeRecycled"],
  cardRecycled: ["cardRecycled"],
  revealedFromDeck: ["cardRevealed"],
  banished: ["banished"],
  becameMighty: ["becameMighty"],
  damaged: ["damageDealt"],
  mightReached: ["mightReached"],
  unitChosen: ["unitChosen"],
  returnedToHand: ["returnedToHand"],
  readied: ["objectReadied"],
  cardHidden: ["cardHidden"],
  combatEnded: ["combatResolved"],
  abilityPaid: ["costPaid"],
  abilityActivated: ["abilityActivated"],
  empowered: ["empowered"],
  battlefieldScored: ["battlefieldScored", "conquerEffectsActivated"],
  phaseBegan: ["phaseBegan"],
  designated: ["designated"],
  combatWon: ["combatResolved"],
  unitMoved: ["unitMoved"],
};
/** The triggered abilities printed on what could be watching (a cheap stand-in for `triggerSources`). */
function printedTriggers(state: Json, events: Json[]): Json[] {
  const ids = [...Object.keys(state.permanents), ...state.battlefieldOrder];
  for (const seat of Object.values(state.players) as Json[]) if (seat.legend) ids.push(seat.legend);
  const out: Json[] = [];
  for (const id of ids) for (const a of state.cards[id]?.abilities ?? []) if (a.kind === "triggered") out.push(a);
  for (const e of events) if (e.type === "unitKilled" || e.type === "leftBoard") for (const a of e.abilities) if (a.kind === "triggered") out.push(a);
  for (const m of state.modifiers) if (m.modification.op === "playerTrigger") out.push(m.modification.ability);
  return out;
}

/** How many calls to keep per feature, and a call's features. */
const policy: Record<string, [number, (a: Json[], r: Json, threw?: string) => string[]]> = {
  harvestTriggers: [
    1,
    (a, r) => {
      const features: string[] = [];
      const firedShapes = new Set(r.items.map((i: Json) => shape(i.ability.trigger)));
      for (const s of firedShapes) features.push(`fired:${s}`);
      const present = new Set(a[1].map((e: Json) => e.type));
      for (const type of present) features.push(`event:${type}`);
      for (const ability of printedTriggers(a[0], a[1])) {
        const s = shape(ability.trigger);
        if (!firedShapes.has(s) && (NATURAL[ability.trigger.on] ?? []).some((t) => present.has(t))) features.push(`miss:${s}`);
      }
      features.push(`items:${Math.min(r.items.length, 3)}`);
      if (changed(a[0].triggeredThisTurn, r.triggeredThisTurn)) features.push("counts");
      const players = new Set(r.items.map((i: Json) => i.controller));
      if (players.size > 1) features.push("both players");
      for (const item of r.items) {
        for (const key of Object.keys(item)) if (!["kind", "ability", "controller", "sourceId", "targets"].includes(key)) features.push(`item.${key}`);
        if (item.targets.length > 0) features.push("item.targets");
        for (const key of ["controllerIsEventPlayer", "requires", "eachEvent", "oncePerTurn", "uncontrolled", "fromTrash", "fromDeck"]) {
          if (item.ability[key] !== undefined) features.push(`ability.${key}`);
        }
      }
      for (let i = 1; i < r.items.length; i += 1) if (JSON.stringify(r.items[i]) === JSON.stringify(r.items[i - 1])) features.push("echo");
      return features;
    },
  ],
  noteMoves: [
    2,
    (a, r) => {
      if (r === a[0]) return ["same"];
      const features = a[1].map((e: Json) => (e.type === "unitPlayed" ? `unitPlayed:${e.location?.kind}` : e.type === "costPaid" ? `costPaid:${a[0].cards[e.cardId]?.type}` : e.type));
      return [...new Set<string>(features)];
    },
  ],
  runTasks: [
    2,
    (a, r) => [
      `head:${a[0].tasks[0]?.kind}`,
      `seed:${(a[1] ?? []).length > 0}`,
      `pending:${r.state.pending?.prompt.kind ?? "-"}`,
      `chain:${r.state.chain.length > 0}`,
      ...(r.state.winner !== null ? ["winner"] : []),
      ...(r.events.some((e: Json) => e.type === "triggerResolved") ? ["adds"] : []),
    ],
  ],
  runTask: [2, (a, r, threw) => [`${a[1].kind}|${threw ?? ""}|${r?.suspend?.decision.prompt.kind ?? "-"}|${kinds(r?.push ?? [])}`]],
  askAboutReplacement: [3, (a, r) => [`${a[2].kind}|${r === undefined ? "none" : "asks"}`]],
  unassigned: [3, (a, r) => [`${r}`]],
  applyCombatAssignment: [3, (a, r) => [`${a[0].tasks[0]?.kind}|${r === a[0]}|${a[2] ?? "-"}`]],
  applyMulligan: [1, (a) => [`${a[0].tasks[0]?.kind}|${a[2].length}`]],
  applyStagedShowdown: [3, (a) => [`${a[0].tasks[0]?.kind}`]],
  applyDamageOrder: [3, (a) => [`${a[0].tasks[0]?.kind}`]],
  applyReplacementOrder: [3, (a) => [`${a[0].tasks[0]?.kind}`]],
  park: [2, (a) => [`${a[0].pause !== undefined}|${a[0].state.tasks[0]?.kind}`]],
  applyResumeAnswer: [2, (a, r) => [`${r === undefined}|${kinds(a[0].tasks)}`]],
  enqueue: [2, (a) => [`${a[0].tasks.length > 0}|${kinds(a.slice(1))}`]],
  enqueueNext: [2, (a) => [`${a[0].tasks.length > 0}|${kinds(a.slice(1))}`]],
  resolveAddsAtOnce: [3, (a, r) => [`${a[1].length > 1}|${r.items.length > 0}|${r.events.length > 0 ? "resolved" : "-"}`]],
  endTurn: [3, (a, r) => [`${r.state.pending?.prompt.kind ?? "-"}|${r.state.turn.phase}`]],
  beginTurn: [3, (a, r) => [`${r.state.pending?.prompt.kind ?? "-"}|${r.state.turn.phase}`]],
  exhaustedTogether: [3, (a, r) => [`${a[0].filter((e: Json) => e.type === "exhausted").length}|${r.length !== a[0].length}`]],
};

(globalThis as any).__rbRec = (f: string, a: Json[], run: () => Json): Json => {
  depth += 1;
  let result: Json;
  let threw: string | undefined;
  try {
    result = run();
  } catch (error) {
    threw = (error as Error).message;
  } finally {
    depth -= 1;
  }
  calls[f] = (calls[f] ?? 0) + 1;
  const rule = policy[f];
  // Whole-game boards (the soaks) are left out: a fixture of them would be
  // tens of megabytes, and every feature but a handful of near misses also
  // shows on a test's small board. A mulligan happens only in a whole game.
  if (rule !== undefined && base !== undefined && (Object.keys(base.cards).length <= MAX_CARDS || f === "applyMulligan")) {
    const first = a.find(isState) ?? a.find((x) => x !== null && typeof x === "object" && isState(x.state))?.state;
    // The base is written in full, so a small one is worth more than a small state.
    const size = (first === undefined ? 0 : sizeOf(first)) + sizeOf(base);
    let kept: Kept | undefined;
    for (const feature of rule[1](a, result, threw)) {
      const sig = `${f}|${feature}`;
      const list = buckets.get(sig) ?? [];
      if (list.length < rule[0] || list.some((k) => k.size > size)) {
        kept ??= { f, size, base, args: a, result, ...(threw !== undefined ? { threw } : {}) };
        list.push(kept);
        list.sort((x, y) => x.size - y.size);
        if (list.length > rule[0]) list.pop();
        buckets.set(sig, list);
      }
    }
  }
  if (threw !== undefined) throw new Error(threw);
  return result;
};

const actions: Json = await import(pathToFileURL(join(tmp, "actions.ts")).href);
const T: Json = await import(pathToFileURL(join(tmp, "triggers.ts")).href);
const K: Json = await import(pathToFileURL(join(tmp, "tasks.ts")).href);
const L: Json = await import(pathToFileURL(join(tmp, "layers.ts")).href);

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
/** A result with every state in it written against `input`. */
function encode(result: Json, input: Json): Json {
  if (result === undefined) return null;
  if (isState(result)) return diff(input, result);
  if (result !== null && typeof result === "object" && !Array.isArray(result) && isState(result.state)) {
    return clean({ ...result, state: diff(input, result.state) });
  }
  return clean(result);
}

const bases: Json[] = [];
const baseIndex = new Map<Json, number>();
const baseOf = (state: Json) => {
  if (!baseIndex.has(state)) {
    baseIndex.set(state, bases.length);
    bases.push(state);
  }
  return baseIndex.get(state)!;
};

function fnv(v: Json): string {
  const canonical = (x: Json): Json => {
    if (Array.isArray(x)) return x.map(canonical);
    if (x !== null && typeof x === "object") {
      const out: Json = {};
      for (const key of Object.keys(x).sort()) if (x[key] !== undefined) out[key] = canonical(x[key]);
      return out;
    }
    return x;
  };
  let h = 0x811c9dc5;
  for (const byte of Buffer.from(JSON.stringify(canonical(v ?? null)), "utf8")) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The internals `harvestTriggers` rests on, on the same input. */
function probes(state: Json, events: Json[]): Json {
  const sources = T.triggerSources(state, events);
  let bits = "";
  for (const source of sources) {
    for (const ability of source.abilities ?? L.abilitiesOf(state, source.sourceId)) {
      if (ability.kind !== "triggered") continue;
      const split = events.flatMap((e: Json) => (e.type === "exhausted" && e.cardIds.length > 1 ? e.cardIds.map((id: string) => ({ ...e, cardIds: [id] })) : [e]));
      for (const event of split) bits += T.matches(state, ability.trigger, event, source.sourceId, source.controller, events) ? "1" : "0";
    }
  }
  const echoes: number[] = [];
  for (const player of state.turnOrder) {
    for (const battlefieldId of state.battlefieldOrder) {
      echoes.push(T.holdEchoes(state, player, battlefieldId), T.holdEchoes(state, player, battlefieldId, "conquerHere"));
    }
  }
  const perEvent = events.map((event: Json) => {
    const out: Json = { subjectOf: T.subjectOf(event), locationNamedBy: clean(T.locationNamedBy(event)) };
    if (event.type === "unitPlayed" || event.type === "spellPlayed") {
      out.playedFromFacedown = T.playedFromFacedown(state, event.cardId);
      out.playedFromZone = clean(T.playedFromZone(state, event));
      out.printedPowerPips = T.printedPowerPips(state, event.cardId);
    }
    return out;
  });
  const ids = [...Object.keys(state.permanents).slice(0, 6), ...state.battlefieldOrder];
  const here: Json[] = [];
  for (const card of ids) for (const source of ids) here.push(T.standsHere(state, card, source) ? 1 : 0, T.atBattlefield(state, card, source) ? 1 : 0);
  return { sources: fnv(sources), sourceCount: sources.length, matches: bits, echoes, perEvent, here, noteMoves: encode(K.noteMoves(state, events), state) };
}

const cases: Json[] = [];
let probed = 0;
const written = new Set<Kept>();
for (const [sig, list] of [...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
  for (const kept of list) {
    // One call can be the smallest for several features: written once, under the first.
    if (written.has(kept)) continue;
    written.add(kept);
    const b = baseOf(kept.base);
    const input = kept.args.find(isState) ?? kept.args.find((x: Json) => x !== null && typeof x === "object" && isState(x.state))?.state;
    // Arguments: states as diffs against the base, the rest as JSON (`undefined` is null).
    const args = kept.args.map((a: Json) => {
      if (isState(a)) return diff(kept.base, a);
      if (a !== null && typeof a === "object" && !Array.isArray(a) && isState(a.state)) return { ...clean({ ...a, state: null }), state: diff(kept.base, a.state) };
      return clean(a);
    });
    const r = kept.threw !== undefined ? { $throws: kept.threw } : encode(kept.result, input);
    const entry: Json = { f: kept.f, sig, b, a: args, r };
    if (kept.f === "harvestTriggers") {
      entry.p = probes(kept.args[0], kept.args[1]);
      probed += 1;
    }
    cases.push(entry);
  }
}

// ---- the card pool --------------------------------------------------------------------
const pool = JSON.parse(readFileSync(cardsFile, "utf8"));
const poolCases: Json[] = [];
for (const card of pool.cards) {
  const adds = card.abilities.map((a: Json) => (a.kind === "triggered" ? K.addsAtOnce(a) : null));
  if (adds.some((x: Json) => x !== null)) poolCases.push({ card: card.id, adds });
}

writeFileSync(outFile, JSON.stringify({ format: "triggers-oracle/1", bases, cases, pool: poolCases }) + "\n");
rmSync(tmp, { recursive: true, force: true });
const by: Record<string, number> = {};
for (const c of cases) by[c.f] = (by[c.f] ?? 0) + 1;
console.log(`${replayed} scenarios replayed, ${bases.length} bases, ${cases.length} cases (${probed} probed harvests), ${poolCases.length} pool cards -> ${outFile}`);
console.log("kept", by);
console.log("calls", calls);
