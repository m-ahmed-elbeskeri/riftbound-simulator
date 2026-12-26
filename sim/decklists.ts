import { readFileSync } from "node:fs";
import { CARD_POOL } from "./cards.js";
import type { DeckSpec } from "./deck.js";
import { MAIN_SIZE, RUNES, legendSlots, validateSpec } from "./deck.js";
import type { Domain } from "./engine.js";

/**
 * Plain text decklists from tournament pages, turned into deck files. One source
 * file holds any number of events (`decks/tournament/sources/`, format in that
 * folder's README). A list that cannot be read in full is skipped with the reason,
 * never completed: the pool holds what was played or nothing.
 */

/** Where a list came from, best first; plan/PLAN.md B1, `decks/tournament/README.md`. */
export type Tier = 1 | 2 | 3;

export interface TournamentDeck extends DeckSpec {
  source: string;
  event: string;
  date: string;
  /** Absent for a list that was not played at an event (tier 2). */
  players?: number;
  placing: string;
  player: string;
  tier: Tier;
  /** Placed well enough to speak for the field; see {@link inField}. */
  field: boolean;
}

export interface SourceList {
  placing: string;
  player: string;
  /** The list's own published name, when it has one. */
  name?: string;
  url?: string;
  sections: Partial<Record<"L" | "C" | "R" | "B" | "M" | "S" | "X", string>>;
}

export interface SourceEvent {
  event: string;
  slug: string;
  date: string;
  players?: number;
  source: string;
  tier: Tier;
  lists: SourceList[];
}

export function parseSource(text: string): SourceEvent[] {
  const events: SourceEvent[] = [];
  let event: SourceEvent | undefined;
  let list: SourceList | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const at = line.indexOf(":");
    if (at < 0) throw new Error(`no field in: ${line}`);
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (key === "event") {
      event = { event: value, slug: "", date: "", source: "", tier: 1, lists: [] };
      events.push(event);
      list = undefined;
      continue;
    }
    if (event === undefined) throw new Error(`a line before any event: ${line}`);
    if (key === "list") {
      const [placing, player] = value.split("|").map((s) => s.trim());
      list = { placing: placing ?? "", player: player ?? "", sections: {} };
      event.lists.push(list);
    } else if (list !== undefined) {
      if (key === "name") list.name = value;
      else if (key === "url") list.url = value;
      else if (["L", "C", "R", "B", "M", "S", "X"].includes(key)) list.sections[key as "L"] = value;
      else throw new Error(`unknown field in a list: ${key}`);
    } else if (key === "slug") event.slug = value;
    else if (key === "date") event.date = value;
    else if (key === "players") event.players = Number(value);
    else if (key === "source") event.source = value;
    else if (key === "tier") event.tier = Number(value) as Tier;
    else if (key !== "checks") throw new Error(`unknown field in an event: ${key}`);
  }
  return events;
}

/**
 * Sites swap Latin letters for Cyrillic lookalikes in player names ("Nаm Dаng"),
 * and sometimes print curly quotes. Folded so a name reads and compares as itself.
 */
export function foldLookalikes(text: string): string {
  const map: Record<string, string> = { "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "ј": "j", "А": "A", "Е": "E", "О": "O", "Р": "P", "С": "C", "Х": "X", "’": "'" };
  return [...text].map((ch) => map[ch] ?? ch).join("");
}

function nameKey(name: string): string {
  return foldLookalikes(name)
    .replace(/\(chosen\)/i, "")
    .trim()
    .toLowerCase();
}

/** Names a page prints differently from the card; each one seen on a real page. */
export const NAME_ALIASES: Readonly<Record<string, string>> = {
  "hunter's circle": "hunters' circle",
  // Piltover Archive, RAD-114 (2026-11-08).
  "riven deserter": "riven, deserter",
  // The card data's name for OGS-019, the engine's Wuju Bladesman: the suffix
  // is the product it shipped in (engine/src/decks/masteryi.ts). Runes & Rift's
  // card entries give the code (2026-12-26).
  "wuju bladesman - starter": "wuju bladesman",
};

export interface CardIndex {
  byName: Map<string, string>;
  legends: Map<string, string>;
  /** "RAD-149" to its printed name. */
  byCode: Map<string, string>;
}

export function cardIndex(cardsJson = "engine/reference/riftbound-cards-full.json"): CardIndex {
  const byName = new Map<string, string>();
  const legends = new Map<string, string>();
  for (const c of CARD_POOL.values()) {
    byName.set(nameKey(c.name), c.id);
    if (c.type === "legend") {
      legends.set(nameKey(c.name), c.id);
      for (const tag of c.tags ?? []) legends.set(nameKey(`${tag}, ${c.name}`), c.id);
    }
  }
  const byCode = new Map<string, string>();
  const rows = JSON.parse(readFileSync(cardsJson, "utf8")) as { publicCode: string; name: string }[];
  for (const row of rows) byCode.set(row.publicCode.split("/")[0]!, row.name);
  return { byName, legends, byCode };
}

const CODE = /^[A-Z]{3}-\d{3}$/;

function resolve(entry: string, index: CardIndex, from: Map<string, string>): string | undefined {
  const printed = CODE.test(entry) ? index.byCode.get(entry) : entry;
  if (printed === undefined) return undefined;
  const key = nameKey(printed);
  return from.get(NAME_ALIASES[key] ?? key);
}

/** "3 Foo; 2 Bar, Baz" or "3 RAD-001, 2 OGN-002" to count and text, in the order written. */
export function entries(text: string | undefined): { n: number; what: string }[] {
  if (text === undefined || text.trim() === "") return [];
  return text
    .split(/;|,\s+(?=\d+\s)/)
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => {
      const m = s.match(/^(\d+)\s+(.+)$/);
      return m === null ? { n: 0, what: s } : { n: Number(m[1]), what: m[2]!.trim() };
    });
}

/** "1st 12-0-2" and "Top8" to 1 and 8; anything else, such as a view count, is no placing. */
export function rankOf(placing: string): number {
  const m = placing.match(/^(?:top\s*(\d+)|(\d+)(?:st|nd|rd|th))\b/i);
  return m === null ? Number.POSITIVE_INFINITY : Number(m[1] ?? m[2]);
}

/**
 * Whether a placing speaks for the field: top 8 of an event of 32 players or more,
 * the top three of an event of 16 to 31. Below that a list can still cover its
 * Legend, but it says little about what wins.
 */
export function inField(tier: Tier, placing: string, players: number | undefined): boolean {
  if (tier !== 1 || players === undefined) return false;
  const rank = rankOf(placing);
  if (players >= 32) return rank <= 8;
  if (players >= 16) return rank <= 3;
  return false;
}

export interface Converted {
  deck?: TournamentDeck;
  /** Why the list was not converted: it could not be read in full. */
  skipped?: string;
  /** `validateSpec`'s errors: a complete list that is not legal. */
  errors: string[];
}

export function convert(event: SourceEvent, list: SourceList, index: CardIndex): Converted {
  const problems: string[] = [];
  const lookup = (what: string, from: Map<string, string>): string | undefined => {
    const id = resolve(what, index, from);
    if (id === undefined) problems.push(`card not in the engine: ${what}`);
    return id;
  };
  const counted = (text: string | undefined, label: string, from: Map<string, string> = index.byName): [string, number][] => {
    const out = new Map<string, number>();
    for (const { n, what } of entries(text)) {
      if (n <= 0) problems.push(`no count in ${label}: ${what}`);
      const id = lookup(what, from);
      if (id !== undefined) out.set(id, (out.get(id) ?? 0) + n);
    }
    return [...out.entries()];
  };

  const [legendRow] = entries(list.sections.L);
  const legend = legendRow === undefined ? undefined : lookup(legendRow.what, index.legends);
  if (legendRow === undefined) problems.push("no Legend");

  // A count means the Champion is its own section and not yet in `M`. No count
  // only names the entry of `M` that is the Champion.
  const championText = list.sections.C?.trim() ?? "";
  const championRow = championText.match(/^(\d+)\s+(.+)$/);
  const championName = championRow === null ? championText : championRow[2]!;
  const champion = championName === "" ? undefined : lookup(championName, index.byName);
  if (championName === "") problems.push("no Champion");

  const mainRows = counted(list.sections.M, "the main deck");
  const main: Record<string, number> = {};
  if (championRow !== null && champion !== undefined) main[champion] = Number(championRow[1]);
  for (const [id, n] of mainRows) main[id] = (main[id] ?? 0) + n;
  const mainTotal = Object.values(main).reduce((a, b) => a + b, 0);
  if (mainTotal !== MAIN_SIZE) problems.push(`main deck holds ${mainTotal} cards, not ${MAIN_SIZE}`);

  const runes: Partial<Record<Domain, number>> = {};
  let runeTotal = 0;
  for (const { n, what } of entries(list.sections.R)) {
    const domain = what.match(/^(fury|calm|mind|body|chaos|order) rune$/i)?.[1]?.toLowerCase();
    if (domain === undefined) problems.push(`not a rune: ${what}`);
    else runes[domain as Domain] = (runes[domain as Domain] ?? 0) + n;
    runeTotal += n;
  }
  if (runeTotal !== RUNES) problems.push(`rune deck holds ${runeTotal} cards, not ${RUNES}`);

  const battlefields = counted(list.sections.B, "the battlefields").flatMap(([id, n]) => Array.from({ length: n }, () => id));
  if (battlefields.length !== 3) problems.push(`${battlefields.length} battlefields, not 3`);

  const sideboard = Object.fromEntries(counted(list.sections.S, "the sideboard"));
  const extra = entries(list.sections.X).map((row) => row.what);
  const extraLegends = extra.map((what) => lookup(what, index.legends)).filter((id): id is string => id !== undefined);
  // R103.1 (2026-10-09): Neeko's chosen legends are part of the list. "None" is legal,
  // but a page that does not print them has not said none.
  if (extra.length === 0 && legendSlots({ main, sideboard } as unknown as DeckSpec) > 0) {
    problems.push("holds a card that chooses legends, and the source does not name them");
  }

  if (problems.length > 0 || legend === undefined || champion === undefined) {
    return { skipped: problems.join("; "), errors: [] };
  }
  const player = foldLookalikes(list.player);
  const site = new URL(list.url ?? event.source).hostname.replace(/^www\./, "");
  const deck: TournamentDeck = {
    name: list.name !== undefined ? `${list.name} (${site}, ${player})` : `${event.event} ${list.placing} (${site}, ${player})`,
    legend,
    champion,
    main,
    battlefields: battlefields as [string, string, string],
    runes,
    ...(Object.keys(sideboard).length > 0 ? { sideboard } : {}),
    ...(extraLegends.length > 0 ? { extraLegends } : {}),
    source: list.url ?? event.source,
    event: event.event,
    date: event.date,
    ...(event.players !== undefined ? { players: event.players } : {}),
    placing: list.placing,
    player,
    tier: event.tier,
    field: inField(event.tier, list.placing, event.players),
  };
  return { deck, errors: validateSpec(deck) };
}

/** Tournament lists go in the folder; other tiers apart, so a count of the folder counts only them. */
export const TIER_FOLDER: Readonly<Record<Tier, string>> = { 1: "", 2: "community", 3: "pre-radiance" };

/** `<event-slug>-<place>-<legend>`; `taken` keeps two lists of one placing apart. */
export function fileStem(event: SourceEvent, list: SourceList, legend: string, taken: Set<string>): string {
  const place = (list.placing.split(/\s+/)[0] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const base = event.tier === 1 ? `${event.slug}-${place}-${legend}` : legend;
  let stem = base;
  for (let i = 2; taken.has(stem); i += 1) stem = `${base}-${i}`;
  taken.add(stem);
  return stem;
}
