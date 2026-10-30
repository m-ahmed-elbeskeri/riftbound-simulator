/**
 * The canonical state summary and its hash (plan A1, item 1).
 *
 * A `GameState` re-arranged so that everything whose order the engine reads
 * is an array in that order, with the layer-derived values a port must agree
 * on (current Might, keywords, controller) beside the raw fields. Hashing it
 * compares two engines in one string compare; diffing two of them says where
 * they part. `port/REFEREE.md` documents every field.
 *
 * - Records holding game objects (`permanents`, `cards`, `runes`,
 *   `battlefields`, `facedown`, `facedownExtra`, `players`) become arrays in
 *   their key (insertion) order, because the engine iterates them in that
 *   order: `permanentsAt` is "in insertion order".
 * - Everything else is kept raw, so a field the engine sets to `false` where
 *   it could have left it out still shows. Lookup-only records
 *   (`triggeredThisTurn`, `mightSeen`, ...) are canonical JSON, keys sorted.
 * - `cards` holds a hash per card rather than every ability: the card data is
 *   static, so it only shows when a token is made or a card replaced.
 * - A Power count (`{ calm: 1, body: 2 }`) is the one value inside a record
 *   whose key order the engine reads: a leftover [A] reduction comes off the
 *   first domain listed (costing.ts:112) and recycled runes go to the bottom
 *   of the rune deck domain by domain (actions.ts:763). Sorting its keys
 *   would hide that, so it is written as `[["calm", 1], ["body", 2]]`.
 * - The engine has no RNG (`port/RNG.md`), so there is no RNG state to show.
 *   The field is there, always null, so the format says so.
 */
import { controllerOf, keywordsOf, mightOf } from "../src/layers.js";
import { DOMAINS } from "../src/state.js";
import type { CardInstance, GameState } from "../src/state.js";
import { canon, fnv64, hashOf } from "./canon.js";

export const SUMMARY_FORMAT = "rb-summary/1";

/** Every top-level `GameState` field the summary places on purpose; the rest go to `other`. */
const PLACED = new Set([
  "turn",
  "mode",
  "victoryScoreBonus",
  "turnOrder",
  "players",
  "cards",
  "permanents",
  "runes",
  "battlefields",
  "battlefieldOrder",
  "facedown",
  "facedownExtra",
  "playedThisTurn",
  "triggeredThisTurn",
  "pendingDiscounts",
  "revealed",
  "damageReplacements",
  "showdown",
  "winner",
  "chain",
  "priority",
  "priorityPasses",
  "pending",
  "tasks",
  "modifiers",
  "tokensCreated",
  "delayed",
  "lastCombatExcess",
  "banishedWith",
  "spellOwners",
  "extraTurns",
  "resumeAfterExtraTurns",
  "mightSeen",
  "reductionsSeen",
]);

export type Summary = Record<string, unknown>;

const DOMAIN_KEYS = new Set<string>(DOMAINS);

/**
 * The value with every Power count written as `[domain, amount]` pairs in key
 * order: any object whose keys are all domain names and whose defined values
 * are all numbers (at least one). Everything else is copied as it is.
 */
export function withOrderedPower(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(withOrderedPower);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const defined = keys.filter((k) => record[k] !== undefined);
  if (defined.length > 0 && keys.every((k) => DOMAIN_KEYS.has(k)) && defined.every((k) => typeof record[k] === "number")) {
    return defined.map((k) => [k, record[k]]);
  }
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = withOrderedPower(record[k]);
  return out;
}

/** A card's data, hashed once per object: the engine never mutates one, it replaces it. */
const CARD_HASH = new WeakMap<CardInstance, string>();

function cardHash(card: CardInstance): string {
  let h = CARD_HASH.get(card);
  if (h === undefined) {
    h = hashOf(withOrderedPower(card));
    CARD_HASH.set(card, h);
  }
  return h;
}

/**
 * The state with fresh identities for everything the layer memo is keyed on
 * (`INPUTS` and `unitGearsOf` in layers.ts), so that reading Might and
 * keywords for the summary fills a memo of its own and never one the engine
 * will consult afterwards. Same contents, so the same answers.
 */
function isolated(state: GameState): GameState {
  return {
    ...state,
    permanents: { ...state.permanents },
    modifiers: [...state.modifiers],
    cards: { ...state.cards },
    players: { ...state.players },
    battlefields: { ...state.battlefields },
    battlefieldOrder: [...state.battlefieldOrder],
    turnOrder: [...state.turnOrder],
    triggeredThisTurn: { ...state.triggeredThisTurn },
  };
}

/** A layer read that a hand-built test board may not support: the error is the answer. */
function read<T>(f: () => T): T | { error: string } {
  try {
    return f();
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** Raw JSON-able copy: what `JSON.stringify` keeps, keys in canonical order later. */
const raw = (value: unknown): unknown => (value === undefined ? null : value);

export function summarize(state: GameState): Summary {
  const view = isolated(state);
  const nameOf = (id: string): string | null => state.cards[id]?.name ?? null;

  const players = Object.keys(state.players).map((id) => state.players[id as keyof typeof state.players]);

  const battlefields = Object.keys(state.battlefields).map((id) => ({
    ...state.battlefields[id]!,
    derived: { name: nameOf(id), listed: state.battlefieldOrder.indexOf(id) },
  }));

  const facedown = Object.keys(state.facedown).map((battlefield) => ({ battlefield, ...state.facedown[battlefield]! }));
  const facedownExtra =
    state.facedownExtra === undefined
      ? null
      : Object.keys(state.facedownExtra).map((battlefield) => ({ battlefield, cards: state.facedownExtra![battlefield]! }));

  const permanents = Object.keys(state.permanents).map((id) => {
    const permanent = state.permanents[id]!;
    const card = state.cards[id];
    const keywords = read(() => [...keywordsOf(view, id)].sort());
    return {
      ...permanent,
      derived: {
        name: card?.name ?? null,
        type: card?.type ?? null,
        mightPrinted: card?.might ?? null,
        might: read(() => mightOf(view, id)),
        controlledBy: read(() => controllerOf(view, id)),
        keywords,
        buffs: (permanent.buffed === true ? 1 : 0) + (permanent.extraBuffs ?? 0),
      },
    };
  });

  const runes = Object.keys(state.runes).map((id) => state.runes[id]!);

  const cards = Object.keys(state.cards).map((id) => {
    const card = state.cards[id]!;
    return { id, name: card.name, type: card.type, h: cardHash(card) };
  });

  const other: Record<string, unknown> = {};
  for (const key of Object.keys(state)) {
    if (!PLACED.has(key)) other[key] = (state as unknown as Record<string, unknown>)[key];
  }

  return withOrderedPower({
    format: SUMMARY_FORMAT,
    turn: state.turn,
    mode: state.mode,
    turnOrder: state.turnOrder,
    winner: state.winner,
    priority: state.priority,
    priorityPasses: state.priorityPasses,
    victoryScoreBonus: raw(state.victoryScoreBonus),
    extraTurns: raw(state.extraTurns),
    resumeAfterExtraTurns: raw(state.resumeAfterExtraTurns),
    players,
    battlefieldOrder: state.battlefieldOrder,
    battlefields,
    facedown,
    facedownExtra,
    permanents,
    runes,
    cards,
    chain: state.chain,
    showdown: state.showdown,
    pending: state.pending,
    tasks: state.tasks,
    modifiers: state.modifiers,
    delayed: state.delayed,
    damageReplacements: state.damageReplacements,
    pendingDiscounts: state.pendingDiscounts,
    revealed: state.revealed,
    playedThisTurn: state.playedThisTurn,
    triggeredThisTurn: state.triggeredThisTurn,
    tokensCreated: state.tokensCreated,
    lastCombatExcess: raw(state.lastCombatExcess),
    banishedWith: raw(state.banishedWith),
    spellOwners: raw(state.spellOwners),
    mightSeen: raw(state.mightSeen),
    reductionsSeen: raw(state.reductionsSeen),
    other,
    rng: null,
  }) as Summary;
}

/** The summary's canonical JSON: the exact string the hash is taken over. */
export function summaryText(state: GameState): string {
  return canon(summarize(state));
}

/** The 64-bit state hash: FNV-1a 64 of the summary's canonical JSON. */
export function stateHash(state: GameState): string {
  return fnv64(summaryText(state));
}

// ---------------------------------------------------------------------------
// Diff
// ---------------------------------------------------------------------------

/** What identifies an element of an array of objects, for matching two lists by identity. */
function keyOf(item: unknown): string | undefined {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return undefined;
  const o = item as Record<string, unknown>;
  for (const k of ["id", "cardId", "battlefield"]) if (typeof o[k] === "string") return o[k] as string;
  return undefined;
}

const short = (value: unknown, max = 160): string => {
  const text = value === undefined ? "(absent)" : canon(value);
  return text.length > max ? `${text.slice(0, max)}... (${text.length} chars)` : text;
};

/**
 * Where two summaries (or any two JSON values) differ, one line per leaf:
 * `permanents[p1-yi].derived.might: 3 -> 4`. Arrays of objects with an id are
 * matched by id, and a difference in their order alone is reported as such.
 * Stops after `limit` lines.
 */
export function diffSummaries(a: unknown, b: unknown, limit = 200): string[] {
  const out: string[] = [];
  const walk = (x: unknown, y: unknown, path: string): void => {
    if (out.length >= limit) return;
    // Absent and null print alike in canonical JSON but differ in a parent's text.
    if ((x === undefined) !== (y === undefined)) {
      out.push(`${path || "(root)"}: ${short(x)} -> ${short(y)}`);
      return;
    }
    if (canon(x) === canon(y)) return;
    const bothObjects = x !== null && y !== null && typeof x === "object" && typeof y === "object";
    if (!bothObjects || Array.isArray(x) !== Array.isArray(y)) {
      out.push(`${path || "(root)"}: ${short(x)} -> ${short(y)}`);
      return;
    }
    if (Array.isArray(x) && Array.isArray(y)) {
      const kx = x.map(keyOf);
      const ky = y.map(keyOf);
      const keyed = kx.every((k) => k !== undefined) && ky.every((k) => k !== undefined) && new Set(kx).size === kx.length && new Set(ky).size === ky.length;
      if (keyed && (x.length > 0 || y.length > 0)) {
        const ix = new Map(kx.map((k, i) => [k!, i]));
        const iy = new Map(ky.map((k, i) => [k!, i]));
        for (const k of kx) if (!iy.has(k!)) out.push(`${path}[${k}]: removed (was ${short(x[ix.get(k!)!])})`);
        for (const k of ky) if (!ix.has(k!)) out.push(`${path}[${k}]: added ${short(y[iy.get(k!)!])}`);
        const common = kx.filter((k) => iy.has(k!));
        const commonY = ky.filter((k) => ix.has(k!));
        if (common.join("\n") !== commonY.join("\n")) out.push(`${path}: order ${common.join(",")} -> ${commonY.join(",")}`);
        for (const k of common) walk(x[ix.get(k!)!], y[iy.get(k!)!], `${path}[${k}]`);
        return;
      }
      if (x.length !== y.length) out.push(`${path}.length: ${x.length} -> ${y.length}`);
      for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
        if (i >= x.length) out.push(`${path}[${i}]: added ${short(y[i])}`);
        else if (i >= y.length) out.push(`${path}[${i}]: removed (was ${short(x[i])})`);
        else walk(x[i], y[i], `${path}[${i}]`);
        if (out.length >= limit) return;
      }
      return;
    }
    const ox = x as Record<string, unknown>;
    const oy = y as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(ox), ...Object.keys(oy)])].sort();
    for (const k of keys) walk(ox[k], oy[k], path === "" ? k : `${path}.${k}`);
  };
  walk(a, b, "");
  if (out.length >= limit) out.push(`... (stopped at ${limit} lines)`);
  return out;
}
