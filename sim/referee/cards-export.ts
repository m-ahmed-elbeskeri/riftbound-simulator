/**
 * Phase A2 of the v2 plan: the card pool as data, for the Rust port to load
 * (`port/cards.json`, loaded by `riftbound-rs/crates/rb-data`).
 *
 * Every card the simulator can build with (`CARD_POOL`: the authored decks
 * and `COLLECTION`), plus the cards the engine makes itself during a game:
 * one basic rune per domain, every token kind, the Baron Pit and the Brush.
 * Their ids are placeholders; the engine stamps real ones (`instantiate`,
 * `tokenCard`).
 *
 * Abilities are already plain data (engine/CLAUDE.md), so this is
 * JSON.stringify with nothing added: key order is the order the builders
 * wrote, which is the order the engine reads Records in (port/DETERMINISM.md).
 * It refuses anything JSON would change: a function, `undefined` in an array,
 * a non-finite number, a class instance, or a value that does not survive a
 * parse/stringify round trip unchanged.
 *
 * `sim/cli/export-cards.ts` writes the file; `sim/port-data.test.ts` fails
 * when the committed file is out of date.
 */
import { basicRune } from "../../engine/src/builders.js";
import { TOKEN_DEFINITIONS, baronPitCard, brushCard, tokenCard } from "../../engine/src/tokens.js";
import type { TokenKind } from "../../engine/src/tokens.js";
import { CARD_POOL } from "../cards.js";
import { BANNED_CARDS } from "../engine.js";
import type { CardInstance, Domain } from "../engine.js";

export const CARDS_FILE = "port/cards.json";
const DOMAINS: Domain[] = ["fury", "calm", "mind", "body", "chaos", "order"];

/**
 * The text of `port/cards.json`. `oracle` names the engine it came from
 * (`oracleId()`); it is the one line that changes without the cards changing.
 */
export function cardsExport(oracle: string | null): { text: string; summary: string } {
  const problems: string[] = [];
  let floats = 0;
  const check = (value: unknown, path: string): void => {
    if (typeof value === "function") problems.push(`${path}: function`);
    else if (typeof value === "number") {
      if (!Number.isFinite(value)) problems.push(`${path}: ${value}`);
      else if (!Number.isInteger(value)) floats += 1;
    } else if (typeof value === "bigint" || typeof value === "symbol") problems.push(`${path}: ${typeof value}`);
    else if (Array.isArray(value)) value.forEach((v, i) => (v === undefined ? problems.push(`${path}[${i}]: undefined`) : check(v, `${path}[${i}]`)));
    else if (value !== null && typeof value === "object") {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) problems.push(`${path}: ${proto?.constructor?.name ?? "unknown"} object`);
      for (const [k, v] of Object.entries(value)) if (v !== undefined) check(v, `${path}.${k}`);
    }
  };

  // Sorted by id: `CARD_POOL`'s own order comes from iterating module
  // namespaces, which Node lists alphabetically (as the ES spec says) and
  // vitest's loader lists in declaration order, so it is not the same
  // everywhere (port/CARDS.md).
  const cards: CardInstance[] = [...CARD_POOL.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const runes = Object.fromEntries(DOMAINS.map((d) => [d, basicRune(`<${d}-rune>`, d)]));
  const tokens = Object.fromEntries((Object.keys(TOKEN_DEFINITIONS) as TokenKind[]).map((kind) => [kind, tokenCard(kind, `<${kind}>`)]));
  const battlefieldTokens = { baronPit: baronPitCard("<baron-pit>"), brush: brushCard("<brush>") };

  cards.forEach((c) => check(c, c.id));
  Object.entries(runes).forEach(([d, c]) => check(c, `rune:${d}`));
  Object.entries(tokens).forEach(([k, c]) => check(c, `token:${k}`));
  Object.entries(battlefieldTokens).forEach(([k, c]) => check(c, `token:${k}`));
  const ids = new Set<string>();
  for (const c of cards) {
    if (ids.has(c.id)) problems.push(`${c.id}: duplicate id`);
    ids.add(c.id);
  }

  const doc = {
    format: "riftbound-cards/1",
    oracle,
    counts: { cards: cards.length, runes: DOMAINS.length, tokens: Object.keys(tokens).length + Object.keys(battlefieldTokens).length },
    banned: [...BANNED_CARDS],
    cards,
    runes,
    tokens,
    battlefieldTokens,
  };
  const text = `${JSON.stringify(doc, null, 1)}\n`;
  if (`${JSON.stringify(JSON.parse(text), null, 1)}\n` !== text) problems.push("the export does not survive a parse/stringify round trip");
  if (floats > 0) problems.push(`${floats} non-integer numbers (rb-data reads every number as i64)`);
  if (problems.length > 0) throw new Error(`${problems.length} values JSON or rb-data would change:\n  ${problems.slice(0, 40).join("\n  ")}`);

  const byType = new Map<string, number>();
  for (const c of cards) byType.set(c.type, (byType.get(c.type) ?? 0) + 1);
  return {
    text,
    summary: `${cards.length} cards (${[...byType].map(([t, n]) => `${n} ${t}`).join(", ")}), ${DOMAINS.length} runes, ${doc.counts.tokens} tokens, ${(text.length / 1e6).toFixed(1)} MB`,
  };
}
