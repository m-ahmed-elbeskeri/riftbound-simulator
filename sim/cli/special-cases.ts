/**
 * `npx tsx sim/cli/special-cases.ts`
 *
 * Phase A2's audit: engine code that names a card. Abilities are data
 * (engine/CLAUDE.md), but a card id or name written into the engine itself
 * is behaviour the card JSON does not carry, so the Rust port has to copy it
 * by hand. Prints every string literal in `engine/src` (outside the card
 * files, the UI, the demo and the server) that equals a card's id or printed
 * name, with its file and line. Comments are skipped: the engine names cards
 * in comments all the time, as citations.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CARD_POOL } from "../cards.js";

const ROOT = "engine/src";
const SKIP = new Set(["decks", "ui", "demo", "server"]);

const byId = new Map<string, string>();
const byName = new Map<string, string>();
for (const c of CARD_POOL.values()) {
  byId.set(c.id, c.name);
  byName.set(c.name, c.id);
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return SKIP.has(entry) ? [] : files(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** The source with comments blanked out (string contents kept), so line numbers still match. */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") (out += " "), (i += 1);
    } else if (ch === "/" && next === "*") {
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) (out += src[i] === "\n" ? "\n" : " "), (i += 1);
      out += "  ";
      i += 2;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      out += ch;
      i += 1;
      while (i < src.length && src[i] !== ch) {
        if (src[i] === "\\") (out += src[i]!), (i += 1);
        out += src[i]!;
        i += 1;
      }
      out += ch;
      i += 1;
    } else (out += ch), (i += 1);
  }
  return out;
}

const hits: { file: string; line: number; literal: string; card: string; code: string }[] = [];
for (const file of files(ROOT)) {
  const lines = stripComments(readFileSync(file, "utf8")).split("\n");
  const raw = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, n) => {
    for (const m of line.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
      const literal = m[2]!;
      const card = byId.has(literal) ? `${byId.get(literal)} (${literal})` : byName.has(literal) ? `${literal} (${byName.get(literal)})` : undefined;
      if (card !== undefined) hits.push({ file: relative(".", file).replace(/\\/g, "/"), line: n + 1, literal, card, code: raw[n]!.trim() });
    }
  });
}

const byCard = new Map<string, typeof hits>();
for (const h of hits) byCard.set(h.card, [...(byCard.get(h.card) ?? []), h]);
console.log(`${hits.length} literals naming ${byCard.size} cards in ${new Set(hits.map((h) => h.file)).size} files`);
for (const [card, list] of [...byCard].sort((a, b) => a[0].localeCompare(b[0]))) {
  console.log(`\n${card}`);
  for (const h of list) console.log(`  ${h.file}:${h.line}  ${h.code.slice(0, 140)}`);
}
