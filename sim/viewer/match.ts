/**
 * A best-of-three Match between two people (or two LLMs), on top of the
 * single-game sessions in `human.ts`.
 *
 * The engine's `match.ts` already owns R486's battlefield bookkeeping; this
 * file adds what the Tournament Rules put around the games: sideboarding
 * between games (403.4), who decides the turn order (407.1, 407.4), and
 * starting each game with both players' picks.
 *
 * Match players are sides "a" and "b" for the whole Match. Which of them is
 * `p1` changes from game to game, because `p1` is whoever plays first.
 */
import { legalBattlefields, matchWinner, recordGame, gameWins } from "../../engine/src/match.js";
import type { MatchState } from "../../engine/src/match.js";
import { card } from "../cards.js";
import { sideboarded, validateSpec } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import type { PlayerId } from "../engine.js";
import { mix } from "../rng.js";

export type Side = "a" | "b";
const SIDES: readonly Side[] = ["a", "b"];
const other = (s: Side): Side => (s === "a" ? "b" : "a");
/** The engine's Match is keyed by `p1`/`p2`; here those are just the two sides. */
const KEY = { a: "p1", b: "p2" } as const;

/** What a Match needs from the game layer, so tests can stand in for it. */
export interface GameHost {
  start(opts: { first: DeckSpec; second: DeckSpec; firstBattlefield: string; secondBattlefield: string; seed: number }): string;
  result(id: string): { winner: PlayerId | null; points: [number, number]; turn: number } | undefined;
  /** Called once, when the Match is decided, so the host can keep the record. */
  finished?(record: { id: string; seed: number; decks: Record<Side, string>; winner: Side; games: PlayedGame[] }): void;
}

export interface PlayedGame {
  game: number;
  sessionId: string;
  /** Who played first (and so was `p1`). */
  first: Side;
  presented: Record<Side, string>;
  winner: Side;
  points: Record<Side, number>;
  turns: number;
  swaps: Record<Side, [string, string][]>;
}

interface Match {
  id: string;
  seed: number;
  registered: Record<Side, DeckSpec>;
  state: MatchState;
  /** Sideboard swaps for the coming game, as [in, out] pairs off the registered list. */
  swaps: Record<Side, [string, string][]>;
  champion: Partial<Record<Side, string>>;
  ready: Record<Side, boolean>;
  picks: Partial<Record<Side, string>>;
  /** 407.1 / 407.4 — who decides whether to play first or last this game. */
  chooser: Side;
  live: { sessionId: string; first: Side; presented: Record<Side, string> } | null;
  history: PlayedGame[];
}

export type MatchAction =
  | { type: "swap"; in: string; out: string }
  | { type: "champion"; id: string }
  | { type: "reset" }
  | { type: "ready" }
  | { type: "battlefield"; id: string }
  | { type: "order"; first: boolean };

export type Phase = "sideboard" | "battlefield" | "order" | "playing" | "over";

const matches = new Map<string, Match>();
let counter = 0;

export function newMatch(host: GameHost, a: DeckSpec, b: DeckSpec, seed = Math.floor(Math.random() * 1e9)): string {
  for (const [side, spec] of [["a", a], ["b", b]] as const) {
    const errors = validateSpec(spec);
    if (errors.length > 0) throw new Error(`deck ${side} (${spec.name}) is not legal: ${errors.join(", ")}`);
  }
  const id = `m${Date.now().toString(36)}${counter++}`;
  matches.set(id, {
    id,
    seed,
    registered: { a, b },
    state: { bestOf: 3, pools: { p1: [...a.battlefields], p2: [...b.battlefields] }, games: [] },
    swaps: { a: [], b: [] },
    champion: {},
    // 403.4: sideboards are used between games, so not before game 1.
    ready: { a: true, b: true },
    picks: {},
    // 407.2: any random method picks the designated player; the seed is ours.
    chooser: mix(seed, 0x407) % 2 === 0 ? "a" : "b",
    live: null,
    history: [],
  });
  advance(host, matches.get(id)!);
  return id;
}

function winnerOf(m: Match): Side | null {
  const w = matchWinner(m.state);
  return w === null ? null : w === "p1" ? "a" : "b";
}

function phaseOf(m: Match): Phase {
  if (winnerOf(m) !== null) return "over";
  if (m.live !== null) return "playing";
  if (!m.ready.a || !m.ready.b) return "sideboard";
  if (m.picks.a === undefined || m.picks.b === undefined) return "battlefield";
  return "order";
}

/** The list a side plays the coming game with. */
function current(m: Match, side: Side): DeckSpec {
  return sideboarded(m.registered[side], m.swaps[side], m.champion[side]).spec;
}

/** Record a finished game and open the next one's setup. */
function advance(host: GameHost, m: Match): void {
  if (m.live === null) return;
  const result = host.result(m.live.sessionId);
  if (result === undefined || result.winner === null) return;
  const first = m.live.first;
  const winner: Side = result.winner === "p1" ? first : other(first);
  const points = { [first]: result.points[0], [other(first)]: result.points[1] } as Record<Side, number>;
  m.history.push({ game: m.history.length + 1, sessionId: m.live.sessionId, first, presented: m.live.presented, winner, points, turns: result.turn, swaps: { a: [...m.swaps.a], b: [...m.swaps.b] } });
  // R486.5: with a winner, the battlefields that were used are removed.
  m.state = recordGame(m.state, { p1: m.live.presented.a, p2: m.live.presented.b }, KEY[winner]);
  m.live = null;
  m.picks = {};
  // 403.4: each game's swaps start again from the registered list.
  m.swaps = { a: [], b: [] };
  m.champion = {};
  const hasSideboard = (s: Side): boolean => Object.keys(m.registered[s].sideboard ?? {}).length > 0;
  m.ready = { a: !hasSideboard("a"), b: !hasSideboard("b") };
  // 407.4: the loser of the previous game chooses to play first or last.
  m.chooser = other(winner);
  const decided = winnerOf(m);
  if (decided !== null) host.finished?.({ id: m.id, seed: m.seed, decks: { a: m.registered.a.name, b: m.registered.b.name }, winner: decided, games: m.history });
}

export function matchAct(host: GameHost, id: string, side: Side, action: MatchAction): void {
  const m = matches.get(id);
  if (m === undefined) throw new Error("no such match");
  advance(host, m);
  const phase = phaseOf(m);
  switch (action.type) {
    case "swap":
    case "champion":
    case "reset": {
      if (phase !== "sideboard" || m.ready[side]) throw new Error("sideboarding is only between games, before you say ready");
      const swaps: [string, string][] = action.type === "swap" ? [...m.swaps[side], [action.in, action.out]] : action.type === "reset" ? [] : m.swaps[side];
      const champion = action.type === "champion" ? action.id : action.type === "reset" ? undefined : m.champion[side];
      const tried = sideboarded(m.registered[side], swaps, champion);
      if (tried.errors.length > 0) throw new Error(`not a legal change: ${tried.errors.join(", ")}`);
      m.swaps[side] = swaps;
      if (champion === undefined) delete m.champion[side];
      else m.champion[side] = champion;
      return;
    }
    case "ready":
      if (phase !== "sideboard") throw new Error("nothing to confirm right now");
      m.ready[side] = true;
      return;
    case "battlefield": {
      if (phase !== "battlefield") throw new Error("battlefields are chosen after sideboarding and before the game");
      if (m.picks[side] !== undefined) throw new Error("you have already chosen your battlefield");
      // R486.5: one of your three, never one used in a game somebody won.
      if (!legalBattlefields(m.state, KEY[side]).includes(action.id)) throw new Error(`you can't present ${action.id} (not yours, or already used this match)`);
      m.picks[side] = action.id;
      return;
    }
    case "order": {
      if (phase !== "order") throw new Error("the turn order is chosen once both battlefields are revealed");
      if (side !== m.chooser) throw new Error("the other player chooses the turn order this game");
      const first: Side = action.first ? side : other(side);
      const presented = { a: m.picks.a!, b: m.picks.b! };
      const sessionId = host.start({
        first: current(m, first),
        second: current(m, other(first)),
        firstBattlefield: presented[first],
        secondBattlefield: presented[other(first)],
        seed: mix(m.seed, m.history.length + 1),
      });
      m.live = { sessionId, first, presented };
      return;
    }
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
  const phase = phaseOf(m);
  const opp = other(side);
  const mine = current(m, side);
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
    wins: { me: gameWins(m.state, KEY[side]), opponent: gameWins(m.state, KEY[opp]) },
    winner: winnerOf(m) === null ? null : winnerOf(m) === side ? "me" : "opponent",
    decks: { me: m.registered[side].name, opponent: m.registered[opp].name },
    chooser: m.chooser === side ? "me" : "opponent",
    main: named(mine.main),
    sideboard: named(mine.sideboard ?? {}),
    champion: mine.champion,
    swaps: m.swaps[side],
    legalBattlefields: legalBattlefields(m.state, KEY[side]).map((b) => ({ id: b, name: card(b).name, text: card(b).text })),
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
