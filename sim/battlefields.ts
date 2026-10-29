import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { DeckSpec } from "./deck.js";
import type { Rng } from "./rng.js";

/**
 * Choosing a battlefield. R485.5 has Duel players pick theirs at random; played
 * the tournament way, each player chooses one of their three, knowing only the
 * opponent's legend (the battlefields go down together). The bot chooses by
 * a table of how each of its battlefields has done against that legend,
 * averaged over whatever the opponent brought. `npm run bfstats` fills it.
 */
export interface BattlefieldTable {
  /** legend -> opponent legend -> battlefield -> games won / played. */
  [legend: string]: { [oppLegend: string]: { [battlefield: string]: { w: number; n: number } } };
}

export const BF_TABLE_PATH = "models/battlefields.json";

let cached: BattlefieldTable | null = null;

export function loadBfTable(path = BF_TABLE_PATH): BattlefieldTable {
  if (cached !== null) return cached;
  cached = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as BattlefieldTable) : {};
  return cached;
}

export function saveBfTable(table: BattlefieldTable, path = BF_TABLE_PATH): void {
  writeFileSync(path, JSON.stringify(table, null, 2));
  cached = table;
}

/** Win rate with one win and one loss added, so a battlefield with few games isn't trusted too far. */
const rate = (s: { w: number; n: number } | undefined): number => (s === undefined ? 0.5 : (s.w + 1) / (s.n + 2));

/** The battlefield `deck` should bring against `oppLegend`: the best by the table, random among ties or without data. */
export function chooseBattlefield(deck: DeckSpec, oppLegend: string, r: Rng, table = loadBfTable()): string {
  const row = table[deck.legend]?.[oppLegend];
  const scored = deck.battlefields.map((bf) => ({ bf, v: rate(row?.[bf]) }));
  const best = Math.max(...scored.map((s) => s.v));
  const top = scored.filter((s) => s.v >= best - 1e-9);
  return top[Math.floor(r() * top.length)]!.bf;
}
