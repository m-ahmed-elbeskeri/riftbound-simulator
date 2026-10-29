import * as akali from "../engine/src/decks/akali.js";
import * as diana from "../engine/src/decks/diana.js";
import * as kennen from "../engine/src/decks/kennen.js";
import * as leblanc from "../engine/src/decks/leblanc.js";
import * as masteryi from "../engine/src/decks/masteryi.js";
import * as rengar from "../engine/src/decks/rengar.js";
import * as teemo from "../engine/src/decks/teemo.js";
import * as vex from "../engine/src/decks/vex.js";
import { COLLECTION } from "../engine/src/decks/collection.js";
import { BANNED_CARDS } from "./engine.js";
import type { CardInstance, Domain } from "./engine.js";

/**
 * Every card the engine can actually run — the ones authored as ability data
 * in `engine/src/decks/*`. A card that exists only in the 1,180-card JSON dump
 * has no abilities the engine understands, so it is not in the pool: letting
 * the deck search pick it would reward whatever the missing text failed to do.
 */
function collect(): Map<string, CardInstance> {
  const pool = new Map<string, CardInstance>();
  for (const module of [vex, rengar, leblanc, akali, diana, teemo, masteryi, kennen]) {
    for (const value of Object.values(module)) {
      if (!isCard(value)) continue;
      pool.set(value.id, value);
    }
  }
  // Cards authored outside any deck list (engine/src/decks/collection.ts).
  for (const card of COLLECTION) pool.set(card.id, card);
  return pool;
}

function isCard(value: unknown): value is CardInstance {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as CardInstance).id === "string" &&
    typeof (value as CardInstance).type === "string" &&
    Array.isArray((value as CardInstance).abilities)
  );
}

export const CARD_POOL: ReadonlyMap<string, CardInstance> = collect();

export function card(id: string): CardInstance {
  const found = CARD_POOL.get(id);
  if (found === undefined) throw new Error(`unknown card: ${id}`);
  return found;
}

export const isChampionUnit = (c: CardInstance): boolean =>
  c.type === "unit" && c.supertypes?.includes("champion") === true;
export const isSignature = (c: CardInstance): boolean =>
  c.supertypes?.includes("signature") === true;
export const isUnique = (c: CardInstance): boolean =>
  c.keywords.includes("unique");

/**
 * On the Standard ban list (engine `BANNED_CARDS`). Still looked up by
 * `card()` so old logs replay, but never offered to the deck search.
 */
export const isBanned = (c: CardInstance): boolean => BANNED_CARDS.includes(c.name);

/** R103.2 — cards that may sit in a main deck at all. */
export const isMainDeckCard = (c: CardInstance): boolean =>
  (c.type === "unit" || c.type === "spell" || c.type === "gear") &&
  c.isToken !== true;

/**
 * Legends a deck can be built around. R103.2.a.2 requires a Champion that
 * shares the Legend's tag, so a Legend whose champions are not in the pool
 * yet is left out rather than producing an illegal list.
 */
export const legends = (): CardInstance[] =>
  [...CARD_POOL.values()].filter((c) => c.type === "legend" && eligibleChampions(c).length > 0);
export const battlefields = (): CardInstance[] =>
  [...CARD_POOL.values()].filter((c) => c.type === "battlefield" && !isBanned(c));

/**
 * R103.1.b — Domain Identity: a card may go in a deck only if all its domains
 * are among the Legend's. The engine leaves this unchecked, so the deck search
 * enforces it here.
 */
export function withinIdentity(c: CardInstance, identity: Domain[]): boolean {
  return (c.domains ?? []).every((d) => identity.includes(d));
}

/** Champion-tag link (R103.2.a.2, R103.2.d.2). */
export function sharesTag(c: CardInstance, legend: CardInstance): boolean {
  // R133.8.b — only the Legend's Champion Tags link it to champions and
  // Signature cards (Heart of the Tempest prints Yordle beside Kennen).
  const linking = legend.championTags ?? legend.tags ?? [];
  return (c.tags ?? []).some((t) => linking.includes(t));
}

/** Main-deck cards a deck under `legend` may legally include. */
export function eligibleMain(legend: CardInstance): CardInstance[] {
  const identity = legend.domains ?? [];
  return [...CARD_POOL.values()].filter(
    (c) =>
      isMainDeckCard(c) &&
      !isBanned(c) &&
      withinIdentity(c, identity) &&
      (!isSignature(c) || sharesTag(c, legend)),
  );
}

export function eligibleChampions(legend: CardInstance): CardInstance[] {
  return eligibleMain(legend).filter(
    (c) => isChampionUnit(c) && sharesTag(c, legend),
  );
}
