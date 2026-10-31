/**
 * What the deck builder page asks the server (plan C10a). The page only draws:
 * the pool, the legality verdict and the numbers all come from here, and the
 * verdict comes from `validateSpec` and `sideboarded` in `sim/deck.ts`, so a
 * deck the page calls legal is one the engine and the searches accept.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { battlefields, card, CARD_POOL, eligibleChampions, eligibleMain, legends } from "../cards.js";
import { legendSlots, mainCount, MAIN_SIZE, RUNES, sideboardCount, SIDEBOARD_MAX, sideboarded, stockDecks, validateSpec } from "../deck.js";
import type { DeckConstraints, DeckSpec } from "../deck.js";
import type { CardInstance, Domain } from "../engine.js";
import { PROPER_DECKS, resolveDeck } from "../logs.js";

/** A request the page should show as a message rather than a server fault. */
export class BuilderError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

const DOMAINS: Domain[] = ["fury", "calm", "mind", "body", "chaos", "order"];

/** Folder under which saved and built decks go. Tests point it somewhere disposable. */
export const decksRoot = (): string => process.env.RB_BUILDER_DECKS ?? "decks";

// ---------------------------------------------------------------------------
// Pool
// ---------------------------------------------------------------------------

export interface PoolCard {
  id: string;
  name: string;
  type: string;
  domains: string[];
  energy: number;
  /** "1 fury", "2 any": the power part of the cost. */
  power: string[];
  might: number | null;
  keywords: string[];
  tags: string[];
  text: string;
  champion: boolean;
  signature: boolean;
}

function poolCard(c: CardInstance): PoolCard {
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    domains: c.domains ?? [],
    energy: c.cost?.energy ?? 0,
    power: [
      ...Object.entries(c.cost?.power ?? {}).map(([d, n]) => `${n} ${d}`),
      ...(c.cost?.anyPower ? [`${c.cost.anyPower} any`] : []),
    ],
    might: c.might ?? null,
    keywords: c.keywords ?? [],
    tags: c.tags ?? [],
    text: c.text ?? "",
    champion: c.supertypes?.includes("champion") === true,
    signature: c.supertypes?.includes("signature") === true,
  };
}

export function legendOptions() {
  return legends()
    .map((l) => ({ id: l.id, name: l.name, domains: l.domains ?? [], tags: l.championTags ?? l.tags ?? [], text: l.text ?? "" }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Everything a deck under this Legend may hold: the pool `npm run cards` reports. */
export function poolFor(legendId: string) {
  const legend = legendOf(legendId);
  return {
    legend: { id: legend.id, name: legend.name, domains: legend.domains ?? [], tags: legend.championTags ?? legend.tags ?? [], text: legend.text ?? "" },
    main: eligibleMain(legend).map(poolCard).sort((a, b) => a.energy - b.energy || a.name.localeCompare(b.name)),
    champions: eligibleChampions(legend).map((c) => c.id),
    battlefields: battlefields().map(poolCard).sort((a, b) => a.name.localeCompare(b.name)),
    // Neeko, Blending In: any other legend may be chosen (R103.1, 2026-10-09).
    legends: [...CARD_POOL.values()].filter((c) => c.type === "legend" && c.name !== legend.name).map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)),
    limits: { main: MAIN_SIZE, runes: RUNES, sideboard: SIDEBOARD_MAX, battlefields: 3 },
  };
}

function legendOf(id: string): CardInstance {
  const legend = legends().find((l) => l.id === id);
  if (legend === undefined) throw new BuilderError(400, `No such Legend: ${id}`);
  return legend;
}

// ---------------------------------------------------------------------------
// Reading a deck the page sent
// ---------------------------------------------------------------------------

export function counts(raw: unknown, what: string): Record<string, number> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new BuilderError(400, `${what} should map card ids to copies.`);
  const out: Record<string, number> = {};
  for (const [id, n] of Object.entries(raw)) {
    if (!Number.isInteger(n) || (n as number) < 0) throw new BuilderError(400, `${what}: ${id} has ${String(n)} copies, which is not a whole number.`);
    if ((n as number) > 0) out[id] = n as number;
  }
  return out;
}

/**
 * Turn JSON into a `DeckSpec`, unfinished ones included (no champion, fewer than
 * three battlefields). Only the shape is judged here; `validateSpec` judges the deck.
 */
export function parseSpec(raw: unknown): DeckSpec {
  const o = (raw !== null && typeof raw === "object" && "deck" in raw ? (raw as { deck: unknown }).deck : raw) as Record<string, unknown> | null;
  if (o === null || typeof o !== "object" || Array.isArray(o)) throw new BuilderError(400, "That is not a deck: expected a JSON object.");
  if (typeof o.legend !== "string" || o.legend === "") throw new BuilderError(400, "A deck needs a legend.");
  if (CARD_POOL.get(o.legend)?.type !== "legend") throw new BuilderError(400, `Unknown legend: ${o.legend}`);
  const bfs = o.battlefields ?? [];
  if (!Array.isArray(bfs) || bfs.some((b) => typeof b !== "string")) throw new BuilderError(400, "battlefields should be a list of card ids.");
  const extra = o.extraLegends ?? [];
  if (!Array.isArray(extra) || extra.some((b) => typeof b !== "string")) throw new BuilderError(400, "extraLegends should be a list of card ids.");
  const runes = counts(o.runes, "runes");
  for (const d of Object.keys(runes)) {
    if (!DOMAINS.includes(d as Domain)) throw new BuilderError(400, `runes: ${d} is not a domain.`);
  }
  const side = counts(o.sideboard, "sideboard");
  return {
    name: typeof o.name === "string" && o.name.trim() !== "" ? o.name.trim() : "Untitled deck",
    legend: o.legend,
    champion: typeof o.champion === "string" ? o.champion : "",
    main: counts(o.main, "main"),
    battlefields: (bfs as string[]).filter((b) => b !== "") as [string, string, string],
    runes,
    ...(Object.keys(side).length > 0 ? { sideboard: side } : {}),
    ...((extra as string[]).length > 0 ? { extraLegends: extra as string[] } : {}),
  };
}

// ---------------------------------------------------------------------------
// Legality, in words
// ---------------------------------------------------------------------------

const nameOf = (id: string): string => CARD_POOL.get(id)?.name ?? id;

/** One `validateSpec` code as a sentence for a person. */
function explain(code: string, spec: DeckSpec): string {
  const [head, arg = ""] = code.split(":");
  switch (head) {
    case "unknownCard": return `${arg || "A card"} is not a card the engine knows.`;
    case "outsideDomainIdentity": return `${nameOf(arg)} is outside this Legend's domains.`;
    case "notAMainDeckCard": return `${nameOf(arg)} cannot go in a main deck.`;
    case "notABattlefield": return `${nameOf(arg)} is not a battlefield.`;
    case "runeOutsideIdentity": return `${arg} runes are outside this Legend's domains.`;
    case "mainDeckSize":
    case "mainDeckTooSmall": return `The main deck has ${mainCount(spec)} of ${MAIN_SIZE} cards.`;
    case "championNotInMain":
    case "championNotInMainDeck": return spec.champion ? `The chosen champion, ${nameOf(spec.champion)}, must be in the main deck.` : "Choose a champion.";
    case "championNotAChampionUnit": return `${nameOf(spec.champion)} is not a champion unit.`;
    case "championTagMismatch": return `${nameOf(spec.champion)} does not share this Legend's champion tag.`;
    case "tooManySignatureCards":
    case "tooManySignaturesWithSideboard": return "No more than 3 Signature cards, main deck and sideboard together.";
    case "signatureTagMismatch": return "A Signature card has the wrong champion tag for this Legend.";
    case "tooManyCopies": return "No more than 3 copies of a card with the same name.";
    case "tooManyUniqueCopies": return "A Unique card can only have one copy.";
    case "tooManyCopiesWithSideboard": return `Too many copies of ${nameOf(arg)} across the main deck and sideboard.`;
    case "wrongRuneCount": return `The rune deck has ${Object.values(spec.runes).reduce((a, n) => a + (n ?? 0), 0)} of ${RUNES} runes.`;
    case "notARune": return "The rune deck holds something that is not a rune.";
    case "wrongBattlefieldCount": return `There are ${spec.battlefields.length} of 3 battlefields.`;
    case "duplicateBattlefieldName": return "Two battlefields have the same name.";
    case "bannedCard": return arg ? `${nameOf(arg)} is on the ban list.` : "The deck holds a card on the ban list.";
    case "legendNotALegend": return `${nameOf(spec.legend)} is not a legend.`;
    case "sideboardNotMainDeckCard": return `${nameOf(arg)} cannot go in a sideboard.`;
    case "sideboardSize": return `The sideboard has ${sideboardCount(spec)} cards; the limit is ${SIDEBOARD_MAX}.`;
    case "tooManyExtraLegends": return `This list may choose ${legendSlots(spec)} extra legends.`;
    case "duplicateExtraLegend": return "The chosen legends must all have different names.";
    case "extraLegendNotALegend": return "A chosen extra legend is not a legend.";
    case "notInSideboard": return `${nameOf(arg)} is not in the sideboard.`;
    case "notInMainDeck": return `${nameOf(arg)} is not in the main deck.`;
    default: return code;
  }
}

export function explainAll(errors: string[], spec: DeckSpec): string[] {
  return [...new Set(errors.map((e) => explain(e, spec)))];
}

/** Sizes the deck does not reach yet are not a reason to refuse one more card. */
const isSizeError = (e: string) => e.startsWith("mainDeckSize:") || e === "mainDeckTooSmall";

/**
 * For every card the Legend may hold: would one more copy break a rule the deck
 * does not break now? Answered by asking `validateSpec` about the deck with that
 * copy added, so the page never holds a rule of its own.
 */
function blockedCards(spec: DeckSpec, baseErrors: string[]): { main: Record<string, string>; side: Record<string, string> } {
  const base = new Set(baseErrors);
  const main: Record<string, string> = {};
  const side: Record<string, string> = {};
  if (baseErrors.some((e) => e.startsWith("unknownCard"))) return { main, side };
  const full = mainCount(spec) >= MAIN_SIZE;
  for (const c of eligibleMain(card(spec.legend))) {
    const inMain = { ...spec, main: { ...spec.main, [c.id]: (spec.main[c.id] ?? 0) + 1 } };
    const mainNew = validateSpec(inMain).filter((e) => !base.has(e) && !isSizeError(e));
    if (full) main[c.id] = `The main deck already has ${MAIN_SIZE} cards.`;
    else if (mainNew.length > 0) main[c.id] = explain(mainNew[0]!, inMain);
    const inSide = { ...spec, sideboard: { ...(spec.sideboard ?? {}), [c.id]: (spec.sideboard?.[c.id] ?? 0) + 1 } };
    const sideNew = validateSpec(inSide).filter((e) => !base.has(e) && !isSizeError(e));
    if (sideNew.length > 0) side[c.id] = explain(sideNew[0]!, inSide);
  }
  return { main, side };
}

/** The curve and the splits, counted here so the page shows the same deck the rules saw. */
function deckStats(spec: DeckSpec) {
  const curve = Array.from({ length: 8 }, (_, cost) => ({ cost, unit: 0, spell: 0, gear: 0 }));
  const types: Record<string, number> = { unit: 0, spell: 0, gear: 0 };
  const domains: Record<string, number> = {};
  const pips: Record<string, number> = {};
  let energy = 0;
  let cards = 0;
  for (const [id, n] of Object.entries(spec.main)) {
    const c = CARD_POOL.get(id);
    if (c === undefined) continue;
    cards += n;
    energy += (c.cost?.energy ?? 0) * n;
    const slot = curve[Math.min(7, c.cost?.energy ?? 0)]!;
    if (c.type === "unit" || c.type === "spell" || c.type === "gear") {
      slot[c.type] += n;
      types[c.type]! += n;
    }
    for (const d of c.domains?.length ? c.domains : ["colorless"]) domains[d] = (domains[d] ?? 0) + n;
    for (const [d, p] of Object.entries(c.cost?.power ?? {})) pips[d] = (pips[d] ?? 0) + (p ?? 0) * n;
  }
  return {
    main: mainCount(spec),
    sideboard: sideboardCount(spec),
    runes: Object.values(spec.runes).reduce((a, n) => a + (n ?? 0), 0),
    averageCost: cards > 0 ? energy / cards : 0,
    curve,
    types,
    domains,
    pips,
  };
}

export function checkDeck(spec: DeckSpec) {
  const errors = validateSpec(spec);
  return {
    legal: errors.length === 0,
    errors: explainAll(errors, spec),
    codes: errors,
    blocked: blockedCards(spec, errors),
    stats: deckStats(spec),
    legendSlots: errors.some((e) => e.startsWith("unknownCard")) ? 0 : legendSlots(spec),
  };
}

/** 403.4: is this between-games exchange allowed? `sideboarded` is the only judge. */
export function checkSwaps(spec: DeckSpec, swaps: [string, string][], champion?: string) {
  const out = sideboarded(spec, swaps, champion);
  const after = out.errors.length === 0 ? out.spec : spec;
  return {
    legal: out.errors.length === 0,
    errors: explainAll(out.errors, spec),
    main: mainCount(after),
    sideboard: sideboardCount(after),
    champion: after.champion,
  };
}

// ---------------------------------------------------------------------------
// Saved decks and fields
// ---------------------------------------------------------------------------

export const slug = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "deck";

/**
 * Only a legal deck goes to `decks/custom/`: the training and viewer tools read
 * that folder as a list of real decks. An unfinished one stays in the browser.
 */
export function saveDeck(spec: DeckSpec, overwrite: boolean): { ref: string } {
  const errors = validateSpec(spec);
  if (errors.length > 0) throw new BuilderError(400, "Only a legal deck can be saved.", explainAll(errors, spec));
  const dir = join(decksRoot(), "custom");
  mkdirSync(dir, { recursive: true });
  const ref = `${decksRoot()}/custom/${slug(spec.name)}.json`;
  if (existsSync(ref) && !overwrite) throw new BuilderError(409, `${ref} already exists.`);
  writeFileSync(ref, JSON.stringify(spec, null, 2));
  return { ref };
}

/** A deck the page may name: a built-in alias, or a file in a decks folder. */
function checkRef(ref: string): string {
  const alias = /^\d+$/.test(ref) || (PROPER_DECKS as readonly string[]).includes(ref);
  const inDecks = [`decks/`, `${decksRoot()}/`].some((root) => ref.startsWith(root)) && ref.endsWith(".json") && !ref.includes("..");
  if (!alias && !inDecks) throw new BuilderError(400, `Not a deck reference: ${ref}`);
  return ref;
}

export function loadDeck(ref: string): DeckSpec {
  checkRef(ref);
  try {
    return parseSpec(resolveDeck(ref));
  } catch (err) {
    if (err instanceof BuilderError) throw err;
    throw new BuilderError(404, `No such deck: ${ref}`);
  }
}

const DECK_FOLDERS: { group: string; dir: () => string }[] = [
  { group: "Saved", dir: () => `${decksRoot()}/custom` },
  { group: "Built", dir: () => `${decksRoot()}/built` },
  { group: "Meta", dir: () => "decks/meta" },
  { group: "Exam", dir: () => "decks/exam" },
  { group: "Evolved", dir: () => "decks/evolved" },
  { group: "Coached", dir: () => "decks/coached" },
  { group: "Yasuo", dir: () => "decks/yasuo" },
];

export interface DeckEntry {
  ref: string;
  name: string;
  legend: string;
  legendName: string;
  group: string;
  legal: boolean;
}

function entry(ref: string, group: string, spec: DeckSpec): DeckEntry {
  return { ref, name: spec.name, legend: spec.legend, legendName: nameOf(spec.legend), group, legal: validateSpec(spec).length === 0 };
}

/** Every deck on disk the page can load or test against, by folder. */
export function listDecks(): DeckEntry[] {
  const out: DeckEntry[] = PROPER_DECKS.map((alias) => entry(alias, "Proper", resolveDeck(alias)));
  const stock = stockDecks();
  stock.forEach((spec, i) => out.push(entry(String(i), "Starter", spec)));
  for (const { group, dir } of DECK_FOLDERS) {
    const folder = dir();
    if (!existsSync(folder)) continue;
    for (const f of readdirSync(folder).filter((x) => x.endsWith(".json")).sort()) {
      const ref = `${folder}/${f}`;
      try {
        // Other JSON can live next to decks (a sideboard on its own); skip it.
        out.push(entry(ref, group, parseSpec(resolveDeck(ref))));
      } catch {
        continue;
      }
    }
  }
  return out;
}

export type FieldChoice = { kind: "proper" } | { kind: "meta" } | { kind: "picked"; refs: string[] };

export interface FieldDeck {
  key: string;
  spec: DeckSpec;
}

/** The decks a job plays against. A list that is not legal is left out and named. */
export function resolveField(raw: unknown): { decks: FieldDeck[]; skipped: string[]; label: string } {
  const choice = (raw ?? { kind: "proper" }) as FieldChoice;
  let refs: string[];
  let label: string;
  if (choice.kind === "proper") {
    refs = [...PROPER_DECKS];
    label = "the proper decks";
  } else if (choice.kind === "meta") {
    refs = readdirSync("decks/meta").filter((f) => f.endsWith(".json")).sort().map((f) => `decks/meta/${f}`);
    label = "decks/meta";
  } else if (choice.kind === "picked") {
    refs = [...new Set(choice.refs ?? [])];
    label = "picked lists";
  } else {
    throw new BuilderError(400, "Choose a field: proper, meta or picked.");
  }
  const decks: FieldDeck[] = [];
  const skipped: string[] = [];
  for (const ref of refs) {
    const spec = loadDeck(ref);
    if (validateSpec(spec).length > 0) skipped.push(spec.name);
    else decks.push({ key: ref, spec });
  }
  if (decks.length === 0) throw new BuilderError(400, "The field has no legal decks in it. Pick at least one.");
  return { decks, skipped, label };
}

/**
 * Whether anything could satisfy these constraints under this Legend. Copy
 * limits are asked of `validateSpec`, on a main deck of just the required cards.
 */
export function constraintProblems(legendId: string, c: DeckConstraints): string[] {
  const legend = legendOf(legendId);
  const out: string[] = [];
  const pool = new Set(eligibleMain(legend).map((x) => x.id));
  const never = new Set(c.exclude ?? []);
  const include = c.include ?? {};
  for (const id of Object.keys(include)) {
    if (!pool.has(id)) out.push(`${nameOf(id)} cannot go in a ${legend.name} deck.`);
    if (never.has(id)) out.push(`${nameOf(id)} is both required and excluded.`);
  }
  const required = Object.values(include).reduce((a, n) => a + n, 0);
  if (required > MAIN_SIZE) out.push(`${required} cards are required, and a main deck holds ${MAIN_SIZE}.`);
  const champions = eligibleChampions(legend).map((x) => x.id);
  if (c.champion !== undefined) {
    if (!champions.includes(c.champion)) out.push(`${nameOf(c.champion)} cannot be this Legend's champion.`);
    if (never.has(c.champion)) out.push(`${nameOf(c.champion)} is both the champion and excluded.`);
  } else if (champions.every((id) => never.has(id))) {
    out.push("Every champion this Legend can use is excluded.");
  }
  if (out.length > 0) return out;
  const trial: DeckSpec = { name: "", legend: legendId, champion: "", main: include, battlefields: (c.battlefields ?? []) as [string, string, string], runes: c.runes ?? {} };
  const keep = validateSpec(trial).filter((e) => {
    if (isSizeError(e) || e.startsWith("championNotIn") || e === "wrongBattlefieldCount") return false;
    return e !== "wrongRuneCount" || c.runes !== undefined;
  });
  return explainAll(keep, trial);
}
