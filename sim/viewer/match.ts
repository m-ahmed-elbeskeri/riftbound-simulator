/**
 * A best-of-three Match between two people (or two LLMs), on top of the
 * single-game sessions in `human.ts`.
 *
 * The rules live in `../match-runner.ts`, which the headless runner shares; this
 * file adds the game host, the match ids and the view people read.
 *
 * Match players are sides "a" and "b" for the whole Match. Which of them is
 * `p1` changes from game to game, because `p1` is whoever plays first.
 */
import { card } from "../cards.js";
import type { DeckSpec } from "../deck.js";
import type { PlayerId } from "../engine.js";
import {
  battlefieldsFor,
  changeSideboard,
  chooseOrder,
  confirmSideboard,
  createMatch,
  currentList,
  matchPhase,
  matchWinnerOf,
  matchWins,
  other,
  presentBattlefield,
  recordResult,
} from "../match-runner.js";
import type { MatchCore, Phase, PlayedGame, Side } from "../match-runner.js";

export type { Phase, PlayedGame, Side };

/** What a Match needs from the game layer, so tests can stand in for it. */
export interface GameHost {
  start(opts: { first: DeckSpec; second: DeckSpec; firstBattlefield: string; secondBattlefield: string; seed: number }): string;
  result(id: string): { winner: PlayerId | null; points: [number, number]; turn: number } | undefined;
  /** Called once, when the Match is decided, so the host can keep the record. */
  finished?(record: { id: string; seed: number; decks: Record<Side, string>; winner: Side; games: PlayedGame[] }): void;
}

interface Match extends MatchCore {
  id: string;
}

export type MatchAction =
  | { type: "swap"; in: string; out: string }
  | { type: "champion"; id: string }
  | { type: "reset" }
  | { type: "ready" }
  | { type: "battlefield"; id: string }
  | { type: "order"; first: boolean };

const matches = new Map<string, Match>();
let counter = 0;

export function newMatch(host: GameHost, a: DeckSpec, b: DeckSpec, seed = Math.floor(Math.random() * 1e9)): string {
  const core = createMatch(a, b, seed);
  const id = `m${Date.now().toString(36)}${counter++}`;
  matches.set(id, { id, ...core });
  advance(host, matches.get(id)!);
  return id;
}

/** Record a finished game and open the next one's setup. A game with no winner yet stays live. */
function advance(host: GameHost, m: Match): void {
  if (m.live === null) return;
  const result = host.result(m.live.sessionId);
  if (result === undefined || result.winner === null) return;
  const decided = recordResult(m, { winner: result.winner, points: result.points, turn: result.turn });
  if (decided !== null) host.finished?.({ id: m.id, seed: m.seed, decks: { a: m.registered.a.name, b: m.registered.b.name }, winner: decided, games: m.history });
}

export function matchAct(host: GameHost, id: string, side: Side, action: MatchAction): void {
  const m = matches.get(id);
  if (m === undefined) throw new Error("no such match");
  advance(host, m);
  switch (action.type) {
    case "swap":
      return changeSideboard(m, side, [...m.swaps[side], [action.in, action.out]], m.champion[side]);
    case "champion":
      return changeSideboard(m, side, m.swaps[side], action.id);
    case "reset":
      return changeSideboard(m, side, [], undefined);
    case "ready":
      return confirmSideboard(m, side);
    case "battlefield":
      return presentBattlefield(m, side, action.id);
    case "order":
      return chooseOrder(m, side, action.first, (start) => host.start(start));
  }
}

const named = (ids: Record<string, number>): string[] =>
  Object.entries(ids)
    .filter(([, n]) => n > 0)
    .map(([id, n]) => `${n} ${card(id).name} (${id})`);

export function matchView(host: GameHost, id: string, side: Side) {
  const m = matches.get(id);
  if (m === undefined) throw new Error("no such match");
  advance(host, m);
  const phase = matchPhase(m);
  const opp = other(side);
  const mine = currentList(m, side);
  const bothPicked = m.picks.a !== undefined && m.picks.b !== undefined;
  const needs: string =
    phase === "over"
      ? "nothing: the match is over"
      : phase === "playing"
        ? "play the game"
        : phase === "sideboard"
          ? m.ready[side]
            ? "wait: the opponent is sideboarding"
            : "sideboard (swap / champion / reset), then ready"
          : phase === "battlefield"
            ? m.picks[side] === undefined
              ? "choose your battlefield"
              : "wait: the opponent is choosing a battlefield"
            : m.chooser === side
              ? "choose to play first or last"
              : "wait: the opponent is choosing the turn order";
  return {
    id: m.id,
    side,
    phase,
    needs,
    game: m.history.length + 1,
    wins: { me: matchWins(m, side), opponent: matchWins(m, opp) },
    winner: matchWinnerOf(m) === null ? null : matchWinnerOf(m) === side ? "me" : "opponent",
    decks: { me: m.registered[side].name, opponent: m.registered[opp].name },
    chooser: m.chooser === side ? "me" : "opponent",
    main: named(mine.main),
    sideboard: named(mine.sideboard ?? {}),
    champion: mine.champion,
    swaps: m.swaps[side],
    legalBattlefields: battlefieldsFor(m, side).map((b) => ({ id: b, name: card(b).name, text: card(b).text })),
    // Battlefields are revealed together (R486.5), so the opponent's shows only once both are in.
    picks: { me: m.picks[side] ?? null, opponent: bothPicked ? m.picks[opp]! : null },
    live: m.live === null ? null : { gameId: m.live.sessionId, seat: (m.live.first === side ? "p1" : "p2") as PlayerId },
    history: m.history.map((g) => ({
      game: g.game,
      winner: g.winner === side ? "me" : "opponent",
      score: `${g.points[side]}-${g.points[opp]}`,
      turns: g.turns,
      first: g.first === side ? "me" : "opponent",
      battlefields: { me: g.presented[side], opponent: g.presented[opp] },
      swaps: { me: g.swaps[side], opponent: g.swaps[opp].length },
      gameId: g.sessionId,
    })),
  };
}
