/**
 * `npm run insights -- runs/<some-run> [more runs...] [--min 20] [--top 5]`
 *
 * Mines logged games after the fact: card impact, the plays that swung games
 * most, and full play-by-plays of the most eventful ones. Works on any run
 * that kept full records (gauntlet, the evolve final re-test, `play --out`).
 */
import { CARD_POOL } from "../cards.js";
import type { GameRecord } from "../game.js";
import { cardStats, cardStatsTable, highlightReport, loadGames, RunDir } from "../logs.js";
import { num, parseArgs } from "./args.js";

const args = parseArgs();
const paths = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
if (paths.length === 0) {
  console.log("usage: npm run insights -- runs/<run-folder> [...] [--min 20] [--top 5]");
  process.exit(1);
}
const games: GameRecord[] = paths.flatMap((p) => loadGames(p));
console.log(`Loaded ${games.length} games from ${paths.join(", ")}`);

// Which plays by card showed up in the biggest swings — a lead on "cool ideas".
const swingByCard = new Map<string, { n: number; total: number; example: string }>();
for (const g of games) {
  for (const m of g.moves) {
    if (m.card === undefined || m.v0 === undefined || m.v1 === undefined || m.options < 3) continue;
    const d = m.v1 - m.v0;
    const s = swingByCard.get(m.card) ?? { n: 0, total: 0, example: "" };
    s.n += 1;
    s.total += d;
    if (d > 0.25 && s.example === "") s.example = `${m.label} (seed ${g.seed}, turn ${m.t})`;
    swingByCard.set(m.card, s);
  }
}
const swingRows = [...swingByCard]
  .filter(([, s]) => s.n >= 5)
  .map(([id, s]) => ({ name: CARD_POOL.get(id)?.name ?? id, avg: s.total / s.n, n: s.n, example: s.example }))
  .sort((a, b) => b.avg - a.avg);

const firstSeat = games.filter((g) => g.winner === 0).length / Math.max(1, games.filter((g) => g.winner !== null).length);
const avgTurns = games.reduce((a, g) => a + g.turns, 0) / Math.max(1, games.length);
const out = new RunDir("insights", args.name);
const report = [
  `# Insights from ${games.length} games`,
  "",
  `First player won ${(100 * firstSeat).toFixed(1)}%. Average game length ${avgTurns.toFixed(1)} turns.`,
  "",
  "## Plays that move the needle",
  "",
  "Average change in the mover's own estimated win chance when this card was played or used (value model). High = the card tends to be a strong play when the agent chooses it.",
  "",
  "| Card | avg swing | uses | example of a big one |",
  "|---|---:|---:|---|",
  ...swingRows.map((r) => `| ${r.name} | ${(100 * r.avg).toFixed(1)} | ${r.n} | ${r.example} |`),
  "",
  "## Card impact",
  "",
  cardStatsTable(cardStats(games), num(args.min, 20)),
].join("\n");
out.write("insights.md", report);
out.write("highlights.md", highlightReport(games, num(args.top, 5)));
console.log(report.slice(0, 3000));
console.log(`\nWrote ${out.path}/insights.md and highlights.md`);
