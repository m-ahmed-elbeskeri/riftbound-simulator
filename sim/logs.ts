import { fileURLToPath } from "node:url";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_POOL } from "./cards.js";
import { stockDecks } from "./deck.js";
import type { DeckSpec } from "./deck.js";
import type { GameRecord } from "./game.js";
import { narrate } from "./game.js";

// ---------------------------------------------------------------------------
// Run folders
// ---------------------------------------------------------------------------

export class RunDir {
  readonly path: string;
  constructor(kind: string, name?: string) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    this.path = join("runs", name ?? `${kind}-${stamp}`);
    mkdirSync(this.path, { recursive: true });
  }
  file(name: string): string {
    return join(this.path, name);
  }
  write(name: string, content: string | object): void {
    writeFileSync(this.file(name), typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  append(name: string, row: object): void {
    appendFileSync(this.file(name), JSON.stringify(row) + "\n");
  }
}

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as T);
}

/** Every games.jsonl under a run folder (or a single file). */
export function loadGames(path: string): GameRecord[] {
  if (path.endsWith(".jsonl")) return readJsonl<GameRecord>(path);
  const out: GameRecord[] = [];
  for (const f of readdirSync(path)) {
    if (f.endsWith(".jsonl") && f.startsWith("games")) out.push(...readJsonl<GameRecord>(join(path, f)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Deck references on the command line
// ---------------------------------------------------------------------------

const STOCK_ALIASES: Record<string, number> = { vex: 0, rengar: 1, leblanc: 2, akali: 3, diana: 4, teemo: 5, yi: 6, masteryi: 6, kennen: 7 };

/**
 * Proper decks kept as files rather than built-in lists, by alias. Both sim/
 * and the bundled dist/ sit one level under the repo root.
 */
const PROPER_DECK_FILES: Record<string, string> = { irelia: "../decks/proper/irelia.json" };

/**
 * The proper decks: the lists the bot is measured on (sim/playtest/PLAYTEST.md).
 * The other built-in lists are starter decks.
 */
export const PROPER_DECKS = ["yi", "vex", "kennen", "irelia"] as const;

export function properDecks(): DeckSpec[] {
  return PROPER_DECKS.map((alias) => resolveDeck(alias));
}

/** "vex", "2", or a path to a deck .json (a DeckSpec or {deck: DeckSpec}). */
export function resolveDeck(ref: string): DeckSpec {
  const stock = stockDecks();
  const alias = STOCK_ALIASES[ref.toLowerCase()];
  if (alias !== undefined) return stock[alias]!;
  const proper = PROPER_DECK_FILES[ref.toLowerCase()];
  if (proper !== undefined) ref = fileURLToPath(new URL(proper, import.meta.url));
  if (/^\d+$/.test(ref) && stock[Number(ref)] !== undefined) return stock[Number(ref)]!;
  if (existsSync(ref)) {
    const raw = JSON.parse(readFileSync(ref, "utf8")) as DeckSpec | { deck: DeckSpec };
    return "deck" in raw ? raw.deck : raw;
  }
  throw new Error(`can't resolve deck '${ref}' — use vex/rengar/leblanc/akali/diana/teemo/yi/kennen/irelia, 0-7, or a .json path`);
}

/** All deck .json files in a folder. */
export function decksIn(dir: string): DeckSpec[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => resolveDeck(join(dir, f)));
}

// ---------------------------------------------------------------------------
// Card statistics
// ---------------------------------------------------------------------------

export interface CardStat {
  card: string;
  name: string;
  /** Seat-games where the card was in the deck. */
  inDeck: number;
  inDeckWins: number;
  /** Seat-games where it was actually played at least once. */
  played: number;
  playedWins: number;
  timesPlayed: number;
}

/**
 * Per-card numbers in the spirit of 17lands' "games in hand win rate": a card
 * that wins when it gets played, compared with its own deck's games where it
 * didn't, is doing something. A high in-deck rate alone only says the deck is
 * good. Small samples lie; the report shows counts next to every rate.
 */
export function cardStats(games: GameRecord[]): CardStat[] {
  const by = new Map<string, CardStat>();
  const get = (id: string): CardStat => {
    let s = by.get(id);
    if (s === undefined) {
      s = { card: id, name: CARD_POOL.get(id)?.name ?? id, inDeck: 0, inDeckWins: 0, played: 0, playedWins: 0, timesPlayed: 0 };
      by.set(id, s);
    }
    return s;
  };
  for (const g of games) {
    if (g.winner === null) continue;
    for (const seat of [0, 1] as const) {
      const won = g.winner === seat ? 1 : 0;
      for (const id of Object.keys(g.decks[seat].main)) {
        const s = get(id);
        s.inDeck += 1;
        s.inDeckWins += won;
      }
      for (const [id, n] of Object.entries(g.played[seat])) {
        if (!CARD_POOL.has(id)) continue;
        const s = get(id);
        s.played += 1;
        s.playedWins += won;
        s.timesPlayed += n;
      }
    }
  }
  return [...by.values()];
}

const pct = (a: number, b: number) => (b === 0 ? "  -  " : `${((100 * a) / b).toFixed(1)}%`.padStart(6));

export function cardStatsTable(stats: CardStat[], minGames = 20): string {
  const rows = stats
    .filter((s) => s.inDeck >= minGames)
    .map((s) => {
      const notPlayed = s.inDeck - s.played;
      const notPlayedWins = s.inDeckWins - s.playedWins;
      const impact =
        s.played > 0 && notPlayed > 0 ? s.playedWins / s.played - notPlayedWins / notPlayed : 0;
      return { s, impact };
    })
    .sort((a, b) => b.impact - a.impact);
  const lines = [
    "| Card | in deck | WR in deck | played | WR when played | WR when not played | impact |",
    "|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const { s, impact } of rows) {
    const notPlayed = s.inDeck - s.played;
    lines.push(
      `| ${s.name} | ${s.inDeck} | ${pct(s.inDeckWins, s.inDeck)} | ${s.played} | ${pct(s.playedWins, s.played)} | ${pct(s.inDeckWins - s.playedWins, notPlayed)} | ${(impact * 100).toFixed(1)} |`,
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Highlights
// ---------------------------------------------------------------------------

const TAG_WEIGHT: Record<string, number> = { comeback: 3, swing: 2, bigTurn: 2, deepChain: 1.5, lastStand: 1, stall: 0 };

export function interestingness(g: GameRecord): number {
  return g.highlights.reduce((a, h) => a + (TAG_WEIGHT[h.tag] ?? 1), 0);
}

/** The `n` most eventful games, written out as play-by-play. Needs full records. */
export function highlightReport(games: GameRecord[], n = 5): string {
  const full = games.filter((g) => g.actions.length > 0 && g.moves.length > 0);
  const top = [...full].sort((a, b) => interestingness(b) - interestingness(a)).slice(0, n);
  const counts = new Map<string, number>();
  for (const g of games) for (const h of g.highlights) counts.set(h.tag, (counts.get(h.tag) ?? 0) + 1);
  const swings = full
    .flatMap((g) => g.highlights.filter((h) => h.tag === "swing").map((h) => ({ g, h })))
    .slice(0, 40);
  const out = [
    "# Highlights",
    "",
    `Across ${games.length} games: ${[...counts].map(([t, c]) => `${c} ${t}`).join(", ") || "nothing flagged"}.`,
    "",
    "## Biggest single-move swings",
    "The mover's own estimated win chance jumped by 30+ points on one decision, with at least 3 alternatives on offer.",
    "",
    ...swings.map(({ g, h }) => `- ${g.decks[h.seat].name} vs ${g.decks[1 - h.seat]!.name} (seed ${g.seed}), turn ${h.turn}: ${h.note}`),
    "",
    "## Full play-by-play of the most eventful games",
  ];
  for (const g of top) out.push("", "---", "", narrate(g));
  return out.join("\n");
}
