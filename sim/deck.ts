import {
  CARD_POOL,
  battlefields,
  card,
  eligibleChampions,
  eligibleMain,
  isBanned,
  isMainDeckCard,
  isSignature,
  isUnique,
  legends,
  withinIdentity,
} from "./cards.js";
import { DECK_LISTS, basicRune, copies, validateDeck } from "./engine.js";
import type { CardInstance, Deck, DeckList, Domain, PlayerId } from "./engine.js";
import type { Rng } from "./rng.js";
import { pick, shuffle } from "./rng.js";

/**
 * A deck as plain JSON, by card id. This is the unit the deck search mutates,
 * the thing written into every game log, and what a person pastes back in to
 * replay a game — so it holds nothing an engine upgrade could invalidate
 * except the ids themselves.
 */
export interface DeckSpec {
  name: string;
  legend: string;
  /** Counted inside `main` too, as R103.2.a.1 counts it inside the 40. */
  champion: string;
  main: Record<string, number>;
  battlefields: [string, string, string];
  runes: Partial<Record<Domain, number>>;
  /**
   * Tournament Rules 601.1.c: the registered sideboard, 10 or fewer Main
   * Deck cards. Used only between games of a Match (403.4), so a single game
   * never reads it.
   */
  sideboard?: Record<string, number>;
  /**
   * R103.1 (2026-10-09): a choice made while building the deck because a card
   * in it asks for one. Neeko, Blending In: "choose up to 3 different legends
   * in addition to your starting legend" (legend card ids). One list for the
   * deck, shared by every copy, whether Neeko is in the main deck or only the
   * sideboard (radiance-rules-update.md). Absent is a legal deck with none.
   */
  extraLegends?: string[];
}

export const MAIN_SIZE = 40;
export const SIDEBOARD_MAX = 10;

export function sideboardCount(spec: DeckSpec): number {
  return Object.values(spec.sideboard ?? {}).reduce((a, b) => a + b, 0);
}
export const RUNES = 12;

export function mainCount(spec: DeckSpec): number {
  return Object.values(spec.main).reduce((a, b) => a + b, 0);
}

/** The five hand-built lists the engine ships, as specs. */
export function stockDecks(): DeckSpec[] {
  return DECK_LISTS.map((list) => fromDeckList(list));
}

export function fromDeckList(list: DeckList): DeckSpec {
  const main: Record<string, number> = {};
  for (const [c, n] of list.main) main[c.id] = (main[c.id] ?? 0) + n;
  const runes: Partial<Record<Domain, number>> = {};
  for (const [d, n] of list.runes) runes[d] = (runes[d] ?? 0) + n;
  return {
    name: list.name,
    legend: list.legend.id,
    champion: list.champion.id,
    main,
    battlefields: list.battlefields.map((b) => b.id) as [string, string, string],
    runes,
    ...((list.extraLegends ?? []).length > 0 ? { extraLegends: list.extraLegends!.map((c) => c.id) } : {}),
  };
}

/**
 * One seat's copy of a spec, ids stamped per seat — same scheme as the engine's
 * own `instantiate`, so a mirror match is two distinct sets of cards.
 */
export function instantiate(
  spec: DeckSpec,
  seat: PlayerId,
): { deck: Deck; cards: CardInstance[] } {
  const stamp = (c: CardInstance): CardInstance => ({ ...c, id: `${seat}-${c.id}` });
  const legend = stamp(card(spec.legend));
  const main: CardInstance[] = [];
  for (const [id, n] of Object.entries(spec.main)) {
    if (n > 0) main.push(...copies(stamp(card(id)), n));
  }
  const bfs = spec.battlefields.map((id) => stamp(card(id)));
  const runeCards = Object.entries(spec.runes).flatMap(([d, n]) =>
    Array.from({ length: n ?? 0 }, (_, i) => basicRune(`${seat}-${d}-${i + 1}`, d as Domain)),
  );
  // `copies` leaves a lone copy's id alone and suffixes several, so the
  // champion is whichever copy carries its id.
  const base = `${seat}-${spec.champion}`;
  const championId =
    main.find((c) => c.id === base)?.id ?? main.find((c) => c.id.startsWith(`${base}-`))?.id ?? base;
  // R103.1 (2026-10-09): Neeko's chosen legends go into the game with the
  // deck while a card in this game's main deck asks for them. Registered
  // with Neeko only in the sideboard, they mean nothing to this game.
  const extra = legendSlotsIn(Object.keys(spec.main).filter((id) => (spec.main[id] ?? 0) > 0)) > 0
    ? (spec.extraLegends ?? []).filter((id) => CARD_POOL.has(id)).map((id) => stamp(card(id)))
    : [];
  return {
    deck: {
      legend: legend.id,
      champion: championId,
      mainDeck: main.map((c) => c.id),
      runeDeck: runeCards.map((c) => c.id),
      battlefields: bfs.map((c) => c.id),
      ...(extra.length > 0 ? { extraLegends: extra.map((c) => c.id) } : {}),
    },
    cards: [legend, ...main, ...bfs, ...runeCards, ...extra],
  };
}

/** The most legends any of these cards lets a deck choose (Neeko, Blending In: 3). */
function legendSlotsIn(ids: string[]): number {
  return Math.max(0, ...ids.filter((id) => CARD_POOL.has(id)).map((id) => card(id).legendChoices ?? 0));
}

/** How many extra legends this list may register: main deck and sideboard both count. */
export function legendSlots(spec: DeckSpec): number {
  const held = [...Object.entries(spec.main), ...Object.entries(spec.sideboard ?? {})].filter(([, n]) => n > 0).map(([id]) => id);
  return legendSlotsIn(held);
}

/**
 * R103.1 (2026-10-09), Neeko, Blending In: "choose up to 3 different legends
 * in addition to your starting legend. (Different means none match names.)"
 * Checked against the registered list, sideboard included, which the
 * engine's deck (one game's) cannot see.
 */
function extraLegendErrors(spec: DeckSpec): string[] {
  const extra = spec.extraLegends ?? [];
  if (extra.length === 0) return [];
  const errors: string[] = [];
  for (const id of extra) {
    if (!CARD_POOL.has(id)) errors.push(`unknownCard:${id}`);
    else if (card(id).type !== "legend") errors.push("extraLegendNotALegend");
  }
  const names = [spec.legend, ...extra].map((id) => (CARD_POOL.has(id) ? card(id).name : id));
  if (new Set(names).size !== names.length) errors.push("duplicateExtraLegend");
  if (extra.length > legendSlots(spec)) errors.push("tooManyExtraLegends");
  return errors;
}

/**
 * Up to `legendSlots` legends for a list that asks for them (none for one
 * that does not): distinct names, none the deck's own legend. A list that
 * already has its choice keeps it, trimmed to what it may hold.
 */
export function syncExtraLegends(spec: DeckSpec, r: Rng): void {
  const slots = legendSlots(spec);
  if (slots === 0) {
    delete spec.extraLegends;
    return;
  }
  if ((spec.extraLegends ?? []).length > 0) {
    spec.extraLegends = spec.extraLegends!.slice(0, slots);
    return;
  }
  const own = card(spec.legend).name;
  const seen = new Set<string>([own]);
  const chosen: string[] = [];
  const pool = [...CARD_POOL.values()].filter((c) => c.type === "legend" && !isBanned(c));
  for (const c of shuffle(pool, r)) {
    if (chosen.length >= slots) break;
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    chosen.push(c.id);
  }
  spec.extraLegends = chosen;
}

/**
 * Everything wrong with a spec: the engine's R103 checks, plus Domain Identity
 * (R103.1.b) which the engine deliberately leaves to its callers, and the
 * exact-40 size the search holds itself to.
 */
export function validateSpec(spec: DeckSpec): string[] {
  const errors: string[] = [];
  // A deck still being built has no champion yet: `championNotInMain` below says so.
  for (const id of [spec.legend, ...(spec.champion ? [spec.champion] : []), ...Object.keys(spec.main), ...spec.battlefields, ...(spec.extraLegends ?? [])]) {
    if (!CARD_POOL.has(id)) errors.push(`unknownCard:${id}`);
  }
  if (errors.length > 0) return errors;
  const legend = card(spec.legend);
  const identity = legend.domains ?? [];
  for (const id of Object.keys(spec.main)) {
    if ((spec.main[id] ?? 0) <= 0) continue;
    if (!withinIdentity(card(id), identity)) errors.push(`outsideDomainIdentity:${id}`);
    // R103.2: units, spells and gear only. Hand-edited JSON can name anything.
    if (!isMainDeckCard(card(id))) errors.push(`notAMainDeckCard:${id}`);
  }
  for (const id of spec.battlefields) {
    if (card(id).type !== "battlefield") errors.push(`notABattlefield:${id}`);
  }
  for (const [d, n] of Object.entries(spec.runes)) {
    if ((n ?? 0) > 0 && !identity.includes(d as Domain)) errors.push(`runeOutsideIdentity:${d}`);
  }
  if (mainCount(spec) !== MAIN_SIZE) errors.push(`mainDeckSize:${mainCount(spec)}`);
  if ((spec.main[spec.champion] ?? 0) < 1) errors.push("championNotInMain");
  const { deck, cards } = instantiate(spec, "p1");
  const byId = Object.fromEntries(cards.map((c) => [c.id, c]));
  errors.push(...validateDeck(deck, byId));
  errors.push(...sideboardErrors(spec));
  errors.push(...extraLegendErrors(spec));
  // The engine reports the extra legends of a main deck holding Neeko too.
  return [...new Set(errors)];
}

/**
 * Tournament Rules 601.1.c — a sideboard is 10 or fewer cards (601.1.c.1), Main Deck cards
 * only (601.1.c.2), and copy limits count the main deck and sideboard
 * together (601.1.c.3). Signature cards share their limit of three the same way.
 */
function sideboardErrors(spec: DeckSpec): string[] {
  const side = Object.entries(spec.sideboard ?? {}).filter(([, n]) => n > 0);
  if (side.length === 0) return [];
  const errors: string[] = [];
  const identity = card(spec.legend).domains ?? [];
  let signatures = signatureCount(spec);
  for (const [id, n] of side) {
    if (!CARD_POOL.has(id)) {
      errors.push(`unknownCard:${id}`);
      continue;
    }
    const c = card(id);
    if (c.type !== "unit" && c.type !== "spell" && c.type !== "gear") errors.push(`sideboardNotMainDeckCard:${id}`);
    if (!withinIdentity(c, identity)) errors.push(`outsideDomainIdentity:${id}`);
    if (isBanned(c)) errors.push(`bannedCard:${id}`);
    if ((spec.main[id] ?? 0) + n > copyCap(c)) errors.push(`tooManyCopiesWithSideboard:${id}`);
    if (isSignature(c)) signatures += n;
  }
  if (signatures > 3) errors.push("tooManySignaturesWithSideboard");
  if (sideboardCount(spec) > SIDEBOARD_MAX) errors.push(`sideboardSize:${sideboardCount(spec)}`);
  return errors;
}

/**
 * Tournament Rules 403.4 — between games of a Match, sideboard cards are
 * exchanged one for one with Main Deck cards, and the Chosen Champion may
 * change to another legal one (403.4.a). `swaps` are [in, out] pairs applied
 * to the *registered* list, so each game starts from the same 48 cards.
 */
export function sideboarded(registered: DeckSpec, swaps: [string, string][], champion?: string): { spec: DeckSpec; errors: string[] } {
  const spec = clone(registered);
  const side = { ...(spec.sideboard ?? {}) };
  const errors: string[] = [];
  for (const [into, out] of swaps) {
    if ((side[into] ?? 0) < 1) errors.push(`notInSideboard:${into}`);
    else if ((spec.main[out] ?? 0) < 1) errors.push(`notInMainDeck:${out}`);
    else {
      side[into] = side[into]! - 1;
      if (side[into] === 0) delete side[into];
      side[out] = (side[out] ?? 0) + 1;
      remove(spec, out);
      add(spec, into);
    }
  }
  spec.sideboard = side;
  if (champion !== undefined) spec.champion = champion;
  if (errors.length > 0) return { spec: registered, errors };
  const invalid = validateSpec(spec);
  return invalid.length > 0 ? { spec: registered, errors: invalid } : { spec, errors: [] };
}

// ---------------------------------------------------------------------------
// Deck search operators
// ---------------------------------------------------------------------------

function copyCap(c: CardInstance): number {
  // Spiderling: "your deck can have any number of cards named Spiderling".
  if (c.anyNumberInDeck === true) return Number.POSITIVE_INFINITY;
  return isUnique(c) ? 1 : 3;
}

function signatureCount(spec: DeckSpec): number {
  return Object.entries(spec.main)
    .filter(([id]) => isSignature(card(id)))
    .reduce((a, [, n]) => a + n, 0);
}

function canAdd(spec: DeckSpec, c: CardInstance): boolean {
  // 601.1.c.3: registered sideboard copies count against the same limits.
  const side = spec.sideboard ?? {};
  if ((spec.main[c.id] ?? 0) + (side[c.id] ?? 0) >= copyCap(c)) return false;
  if (isSignature(c)) {
    const sideSignatures = Object.entries(side).filter(([id]) => CARD_POOL.has(id) && isSignature(card(id))).reduce((a, [, n]) => a + n, 0);
    if (signatureCount(spec) + sideSignatures >= 3) return false;
  }
  return true;
}

function add(spec: DeckSpec, id: string): void {
  spec.main[id] = (spec.main[id] ?? 0) + 1;
}

function remove(spec: DeckSpec, id: string): void {
  const n = (spec.main[id] ?? 0) - 1;
  if (n <= 0) delete spec.main[id];
  else spec.main[id] = n;
}

export function clone(spec: DeckSpec): DeckSpec {
  return structuredClone(spec);
}

/** Top a deck up to 40 with random legal cards, leaning toward more copies of what's there. */
function fill(spec: DeckSpec, r: Rng): void {
  const pool = eligibleMain(card(spec.legend));
  let guard = 0;
  while (mainCount(spec) < MAIN_SIZE && guard++ < 2000) {
    const inDeck = Object.keys(spec.main).map(card);
    const from = inDeck.length > 0 && r() < 0.5 ? inDeck : pool;
    const c = pick(from, r);
    if (canAdd(spec, c)) add(spec, c.id);
  }
}

export function randomDeck(r: Rng, legendId?: string): DeckSpec {
  const legend = legendId !== undefined ? card(legendId) : pick(legends(), r);
  const champion = pick(eligibleChampions(legend), r);
  const identity = legend.domains ?? [];
  const first = 4 + Math.floor(r() * 5);
  const spec: DeckSpec = {
    name: `${legend.name} (random)`,
    legend: legend.id,
    champion: champion.id,
    main: { [champion.id]: 1 },
    battlefields: shuffle(battlefields(), r).slice(0, 3).map((b) => b.id) as [string, string, string],
    runes: { [identity[0]!]: first, [identity[1] ?? identity[0]!]: RUNES - first },
  };
  // Distinct names first, so a random list has some breadth before depth.
  for (const c of shuffle(eligibleMain(legend), r).slice(0, 12 + Math.floor(r() * 6))) {
    if (canAdd(spec, c)) add(spec, c.id);
  }
  fill(spec, r);
  // Neeko, Blending In in the list: choose its legends (R103.1, 2026-10-09).
  syncExtraLegends(spec, r);
  return spec;
}

/**
 * What a person pinned down when asking for a deck (plan C10). A search keeps
 * to these by throwing away any candidate that breaks them (`satisfies`), so
 * the mutation and crossover operators stay the same for everybody.
 */
export interface DeckConstraints {
  /** At least this many copies in the main deck. */
  include?: Record<string, number>;
  /** Never in the main deck or the sideboard. */
  exclude?: string[];
  champion?: string;
  runes?: Partial<Record<Domain, number>>;
  /** These must be among the three battlefields. */
  battlefields?: string[];
}

export function satisfies(spec: DeckSpec, c: DeckConstraints): boolean {
  for (const [id, n] of Object.entries(c.include ?? {})) {
    if ((spec.main[id] ?? 0) < n) return false;
  }
  for (const id of c.exclude ?? []) {
    if ((spec.main[id] ?? 0) > 0 || (spec.sideboard?.[id] ?? 0) > 0) return false;
  }
  if (c.champion !== undefined && spec.champion !== c.champion) return false;
  if (c.runes !== undefined) {
    const domains = new Set([...Object.keys(c.runes), ...Object.keys(spec.runes)]) as Set<Domain>;
    for (const d of domains) if ((spec.runes[d] ?? 0) !== (c.runes[d] ?? 0)) return false;
  }
  return (c.battlefields ?? []).every((b) => spec.battlefields.includes(b));
}

/** The part of a registration a person may already have when asking for the rest. */
export interface DeckDraft {
  name?: string;
  legend: string;
  champion?: string;
  main?: Record<string, number>;
  battlefields?: string[];
  runes?: Partial<Record<Domain, number>>;
  sideboard?: Record<string, number>;
  extraLegends?: string[];
}

/**
 * Fill a partial registration with random legal choices: `randomDeck` that
 * starts from what is already chosen and stays inside the constraints. The
 * result still goes through `validateSpec`, because a draft can ask for
 * something no filling can make legal.
 */
export function completeDeck(draft: DeckDraft, r: Rng, c: DeckConstraints = {}): DeckSpec {
  const legend = card(draft.legend);
  const banned = new Set(c.exclude ?? []);
  const identity = legend.domains ?? [];
  const champions = eligibleChampions(legend).filter((x) => !banned.has(x.id));
  const championId = c.champion ?? (draft.champion || (champions.length > 0 ? pick(champions, r).id : ""));
  const spec: DeckSpec = {
    name: draft.name ?? `${legend.name} (completed)`,
    legend: legend.id,
    champion: championId,
    main: { ...(draft.main ?? {}) },
    battlefields: fillBattlefields(draft.battlefields ?? [], c, r),
    runes: fillRunes(c.runes ?? draft.runes ?? {}, identity, r),
    ...(draft.sideboard !== undefined ? { sideboard: { ...draft.sideboard } } : {}),
    ...(draft.extraLegends !== undefined ? { extraLegends: [...draft.extraLegends] } : {}),
  };
  for (const id of banned) delete spec.main[id];
  for (const [id, n] of Object.entries(c.include ?? {})) spec.main[id] = Math.max(spec.main[id] ?? 0, n);
  if (championId && (spec.main[championId] ?? 0) < 1) spec.main[championId] = 1;
  // Too many cards: drop random ones the person did not pin down.
  while (mainCount(spec) > MAIN_SIZE) {
    const spare = Object.keys(spec.main).filter((id) => (spec.main[id] ?? 0) > (c.include?.[id] ?? (id === championId ? 1 : 0)));
    if (spare.length === 0) break;
    remove(spec, pick(spare, r));
  }
  const pool = eligibleMain(legend).filter((x) => !banned.has(x.id));
  // Distinct names first, as in `randomDeck`, when the draft has little breadth.
  for (const x of shuffle(pool, r).slice(0, Math.max(0, 12 - Object.keys(spec.main).length))) {
    if (mainCount(spec) < MAIN_SIZE && canAdd(spec, x)) add(spec, x.id);
  }
  let guard = 0;
  while (mainCount(spec) < MAIN_SIZE && guard++ < 2000) {
    const inDeck = Object.keys(spec.main).map(card).filter((x) => !banned.has(x.id));
    const x = pick(inDeck.length > 0 && r() < 0.5 ? inDeck : pool, r);
    if (canAdd(spec, x)) add(spec, x.id);
  }
  syncExtraLegends(spec, r);
  return spec;
}

function fillBattlefields(chosen: string[], c: DeckConstraints, r: Rng): [string, string, string] {
  const out = [...new Set([...(c.battlefields ?? []), ...chosen])].slice(0, 3);
  for (const b of shuffle(battlefields(), r)) {
    if (out.length >= 3) break;
    if (!out.includes(b.id) && !(c.exclude ?? []).includes(b.id)) out.push(b.id);
  }
  return out as [string, string, string];
}

function fillRunes(chosen: Partial<Record<Domain, number>>, identity: Domain[], r: Rng): Partial<Record<Domain, number>> {
  const runes: Partial<Record<Domain, number>> = {};
  let total = 0;
  for (const d of identity) {
    const n = Math.min(chosen[d] ?? 0, RUNES - total);
    if (n > 0) runes[d] = n;
    total += n;
  }
  if (total === 0 && identity.length > 0) {
    const first = 4 + Math.floor(r() * 5);
    return identity.length > 1 ? { [identity[0]!]: first, [identity[1]!]: RUNES - first } : { [identity[0]!]: RUNES };
  }
  // The rest go to whichever domain has fewest, so a half-set split evens out.
  for (; total < RUNES && identity.length > 0; total += 1) {
    const low = [...identity].sort((a, b) => (runes[a] ?? 0) - (runes[b] ?? 0))[0]!;
    runes[low] = (runes[low] ?? 0) + 1;
  }
  return runes;
}

export interface Mutation {
  kind: string;
  detail: string;
}

/**
 * One small legal edit. Returns the copy and what changed, so the evolution
 * log can say *why* a lineage improved ("-1 Gust +1 Defy").
 */
export function mutate(parent: DeckSpec, r: Rng): { spec: DeckSpec; mutation: Mutation } {
  const out = mutateOnce(parent, r);
  // A swap that brings Neeko in chooses its legends; one that takes the last
  // copy out drops them (R103.1, 2026-10-09).
  syncExtraLegends(out.spec, r);
  return out;
}

function mutateOnce(parent: DeckSpec, r: Rng): { spec: DeckSpec; mutation: Mutation } {
  const spec = clone(parent);
  const legend = card(spec.legend);
  const roll = r();

  if (roll < 0.72) {
    const n = 1 + Math.floor(r() * r() * 3);
    const changes: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const removable = Object.keys(spec.main).filter(
        (id) => id !== spec.champion || (spec.main[id] ?? 0) > 1,
      );
      const out = pick(removable, r);
      remove(spec, out);
      const options = eligibleMain(legend).filter((c) => c.id !== out && canAdd(spec, c));
      if (options.length === 0) {
        add(spec, out);
        continue;
      }
      const inCard = pick(options, r);
      add(spec, inCard.id);
      changes.push(`-${card(out).name} +${inCard.name}`);
    }
    return { spec, mutation: { kind: "swap", detail: changes.join("; ") } };
  }
  const identity = legend.domains ?? [];
  if (roll < 0.84 && identity.length === 2) {
    const [a, b] = identity as [Domain, Domain];
    const delta = r() < 0.5 ? 1 : -1;
    const na = Math.min(RUNES - 2, Math.max(2, (spec.runes[a] ?? 0) + delta));
    spec.runes = { [a]: na, [b]: RUNES - na };
    return { spec, mutation: { kind: "runes", detail: `${a} ${na} / ${b} ${RUNES - na}` } };
  }
  if (roll < 0.94) {
    const unused = battlefields().filter((b) => !spec.battlefields.includes(b.id));
    const slot = Math.floor(r() * 3);
    const before = card(spec.battlefields[slot]!).name;
    const after = pick(unused, r);
    spec.battlefields[slot] = after.id;
    return { spec, mutation: { kind: "battlefield", detail: `-${before} +${after.name}` } };
  }
  const champions = eligibleChampions(legend).filter((c) => c.id !== spec.champion);
  if (champions.length > 0) {
    const next = pick(champions, r);
    spec.champion = next.id;
    if ((spec.main[next.id] ?? 0) === 0) {
      remove(spec, pick(Object.keys(spec.main).filter((id) => id !== next.id), r));
      add(spec, next.id);
    }
    return { spec, mutation: { kind: "champion", detail: `champion ${next.name}` } };
  }
  return mutateOnce(parent, r);
}

/** Uniform crossover of two same-legend parents, repaired to 40. */
export function crossover(a: DeckSpec, b: DeckSpec, r: Rng): DeckSpec {
  const child = clone(r() < 0.5 ? a : b);
  if (a.legend !== b.legend) return child;
  child.main = { [child.champion]: 1 };
  const ids = new Set([...Object.keys(a.main), ...Object.keys(b.main)]);
  for (const id of shuffle([...ids], r)) {
    const n = r() < 0.5 ? (a.main[id] ?? 0) : (b.main[id] ?? 0);
    for (let i = 0; i < n && mainCount(child) < MAIN_SIZE; i += 1) {
      if (canAdd(child, card(id))) add(child, id);
    }
  }
  fill(child, r);
  syncExtraLegends(child, r);
  return child;
}

/** A stable fingerprint, so identical decks found twice are recognised. */
export function deckKey(spec: DeckSpec): string {
  const main = Object.entries(spec.main)
    .filter(([, n]) => n > 0)
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([id, n]) => `${id}x${n}`)
    .join(",");
  const runes = Object.entries(spec.runes).sort().map(([d, n]) => `${d}${n}`).join("");
  // Neeko's chosen legends make a different list; a list without them keeps its old key.
  const extra = (spec.extraLegends ?? []).length > 0 ? `|legends:${[...spec.extraLegends!].sort().join(",")}` : "";
  return `${spec.legend}|${spec.champion}|${[...spec.battlefields].sort().join(",")}|${runes}|${main}${extra}`;
}

/** Card-by-card difference between two lists, e.g. "+2 Defy, -1 Gust". */
export function diffDecks(from: DeckSpec, to: DeckSpec): string {
  const ids = new Set([...Object.keys(from.main), ...Object.keys(to.main)]);
  const parts: string[] = [];
  for (const id of ids) {
    const d = (to.main[id] ?? 0) - (from.main[id] ?? 0);
    if (d !== 0) parts.push(`${d > 0 ? "+" : ""}${d} ${card(id).name}`);
  }
  return parts.sort().join(", ");
}

export function describe(spec: DeckSpec): string {
  const lines = Object.entries(spec.main)
    .sort(([x], [y]) => card(x).cost.energy - card(y).cost.energy || x.localeCompare(y))
    .map(([id, n]) => `  ${n}x ${card(id).name}${id === spec.champion ? " (champion)" : ""}`);
  return [
    `${spec.name}: legend ${card(spec.legend).name}`,
    `  battlefields: ${spec.battlefields.map((b) => card(b).name).join(", ")}`,
    `  runes: ${Object.entries(spec.runes).map(([d, n]) => `${n} ${d}`).join(", ")}`,
    ...((spec.extraLegends ?? []).length > 0 ? [`  extra legends: ${spec.extraLegends!.map((id) => card(id).name).join(", ")}`] : []),
    ...lines,
  ].join("\n");
}
