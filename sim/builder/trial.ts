/**
 * "Test it": one deck against a field, every opponent the same number of games,
 * seats alternating, on shared seeds. The deck builder page's first job.
 */
import { describe } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import type { GameRecord } from "../game.js";
import { cardStats, cardStatsTable, highlightReport } from "../logs.js";
import type { RunDir } from "../logs.js";
import type { GamePool, GameTask } from "../pool.js";
import { wilson } from "../cli/args.js";
import { playBatch } from "./play.js";
import type { SearchHooks } from "./play.js";

export interface TrialOptions {
  deck: DeckSpec;
  /** `key` tells two opponents with the same name apart. */
  field: { key: string; spec: DeckSpec }[];
  agent: string;
  gamesPerOpp: number;
  seed: number;
  run: RunDir;
  pool: GamePool;
  /** Per opponent, how many games keep their moves for replays. */
  keepFull: number;
}

export interface TrialMatchup {
  key: string;
  name: string;
  wins: number;
  games: number;
  lo: number;
  hi: number;
  /** Wins and decided games with this deck going first, then second. */
  seats: [[number, number], [number, number]];
  replays: { i: number; won: boolean }[];
}

export interface TrialResult {
  wins: number;
  games: number;
  lo: number;
  hi: number;
  matchups: TrialMatchup[];
  unfinished: number;
  failed: number;
  report: string;
}

export async function testDeck(opts: TrialOptions, hooks: SearchHooks = {}): Promise<TrialResult> {
  const { deck, field, agent, gamesPerOpp, seed, run, pool, keepFull } = opts;
  const tasks: { opp: number; mySeat: 0 | 1; task: GameTask }[] = [];
  field.forEach((opp, o) => {
    for (let g = 0; g < gamesPerOpp; g += 1) {
      const mySeat = (g % 2) as 0 | 1;
      tasks.push({
        opp: o,
        mySeat,
        task: { seed: seed + g, decks: mySeat === 0 ? [deck, opp.spec] : [opp.spec, deck], agents: [agent, agent], keep: g < keepFull ? "full" : "summary" },
      });
    }
  });
  const matchups: TrialMatchup[] = field.map((opp) => ({ key: opp.key, name: opp.spec.name, wins: 0, games: 0, lo: 0, hi: 1, seats: [[0, 0], [0, 0]], replays: [] }));
  const phase = `Playing ${field.length} ${field.length === 1 ? "opponent" : "opponents"}, ${gamesPerOpp} games each`;
  hooks.progress?.({ done: 0, total: tasks.length, phase });

  const games: GameRecord[] = [];
  let unfinished = 0;
  let done = 0;
  const { failed } = await playBatch(pool, tasks.map((t) => t.task), hooks, (r, index) => {
    const { opp, mySeat } = tasks[index]!;
    const m = matchups[opp]!;
    // Appended as they finish, so a stopped job keeps what it played.
    const i = games.length;
    games.push(r.rec);
    run.append("games.jsonl", r.rec);
    done += 1;
    hooks.progress?.({ done, total: tasks.length, phase });
    if (r.rec.moves.length > 0) m.replays.push({ i, won: r.rec.winner === mySeat });
    if (r.rec.winner === null) {
      unfinished += 1;
      return;
    }
    const won = r.rec.winner === mySeat ? 1 : 0;
    m.wins += won;
    m.games += 1;
    m.seats[mySeat]![0] += won;
    m.seats[mySeat]![1] += 1;
  });
  for (const m of matchups) [m.lo, m.hi] = wilson(m.wins, m.games);

  const wins = matchups.reduce((a, m) => a + m.wins, 0);
  const decided = matchups.reduce((a, m) => a + m.games, 0);
  const [lo, hi] = wilson(wins, decided);
  const pc = (x: number) => `${(100 * x).toFixed(1)}%`;
  const report = [
    `# Test: ${deck.name}`,
    "",
    `Pilot on both sides: \`${agent}\`. ${gamesPerOpp} games against each of ${field.length} opponents, seats alternating. Unfinished ${unfinished}, errors ${failed}.`,
    "",
    `Win rate **${pc(wins / Math.max(1, decided))}** (95% CI ${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)}%) over ${decided} decided games.`,
    "",
    "| Opponent | W-L | Win rate | 95% CI | Going first | Going second |",
    "|---|---|---:|---|---:|---:|",
    ...matchups.map((m) => `| ${m.name} | ${m.wins}-${m.games - m.wins} | ${pc(m.wins / Math.max(1, m.games))} | ${(100 * m.lo).toFixed(0)} to ${(100 * m.hi).toFixed(0)}% | ${m.seats[0][0]}/${m.seats[0][1]} | ${m.seats[1][0]}/${m.seats[1][1]} |`),
    "",
    "```",
    describe(deck),
    "```",
    "",
    "## Cards in these games",
    "",
    "Impact = win rate when the card got played minus win rate in its deck's games when it didn't.",
    "",
    cardStatsTable(cardStats(games).filter((s) => deck.main[s.card] !== undefined), 5),
  ].join("\n");
  run.write("report.md", report);
  run.write("deck.json", deck);
  run.write("highlights.md", highlightReport(games, 4));
  return { wins, games: decided, lo, hi, matchups, unfinished, failed, report };
}
