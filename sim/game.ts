import type { Agent } from "./agents/index.js";
import { applyAction, renderEvent, startGame } from "./engine.js";
import type { Action, GameEvent, GameState, PlayerId } from "./engine.js";
import { features } from "./features.js";
import { entities, moveTag } from "./entities.js";
import type { EntitySet, MoveTag } from "./entities.js";
import { legalMoves, whoActs } from "./moves.js";
import type { DeckSpec } from "./deck.js";
import { duelSetup } from "./setup.js";
import { mix, rng } from "./rng.js";
import type { ValueModel } from "./value.js";
import { predict } from "./value.js";

export const SEAT: readonly PlayerId[] = ["p1", "p2"];

/** One decision, as the log keeps it. */
export interface MoveRecord {
  /** Turn number and who acted. */
  t: number;
  p: 0 | 1;
  kind: string;
  card?: string;
  label: string;
  /** How many moves were on offer — a forced move is not an interesting one. */
  options: number;
  /** Engine actions this move took (rune payments + the move). */
  n: number;
  /** Mover's P(win) before and after, by the value model — where swings come from. */
  v0?: number;
  v1?: number;
}

export interface GameRecord {
  seed: number;
  decks: [DeckSpec, DeckSpec];
  agents: [string, string];
  /** Battlefields the seats chose (R485.5 picks at random when absent). */
  battlefields?: [string | undefined, string | undefined];
  /** 0 = first seat (goes first), 1 = second, null = unfinished. */
  winner: 0 | 1 | null;
  turns: number;
  steps: number;
  points: [number, number];
  /** Score after each turn — the shape of the game. */
  timeline: [number, number][];
  /** Every engine action in order: with seed + decks, the complete game. */
  actions: Action[];
  moves: MoveRecord[];
  /** Base card ids each seat actually played / used. */
  played: [Record<string, number>, Record<string, number>];
  highlights: Highlight[];
  maxChain: number;
  ms: number;
  error?: string;
}

export interface Highlight {
  tag: "comeback" | "deepChain" | "bigTurn" | "swing" | "lastStand" | "stall";
  turn: number;
  seat: 0 | 1;
  note: string;
}

/** A training row: a position from one seat's side, and whether that seat won. */
export interface Sample {
  x: number[];
  y: number;
  /** The board as entities, when the run asked for them (entity network training). */
  ent?: EntitySet;
}

export interface RunOptions {
  seed: number;
  decks: [DeckSpec, DeckSpec];
  agents: [Agent, Agent];
  model: ValueModel;
  maxSteps?: number;
  /** Battlefield each seat chose; random by seed when absent. */
  picks?: [string | undefined, string | undefined];
  /** Keep per-move records (labels, values). Off for bulk fitness games. */
  recordMoves?: boolean;
  /** Collect value-model training rows at each turn start. */
  samples?: Sample[];
  /** Collect search results (policy targets) from agents that search. */
  policyData?: PolicySample[];
  /** Also record the board as entities with each sample (for the entity network). */
  entities?: boolean;
  /** Told the dealt state, then each state a move reached and that move's events. */
  observe?: (state: GameState, events: readonly GameEvent[]) => void;
}

/** One searched decision: every move's row, the search's visit shares, and who won. */
export interface PolicySample {
  rows: number[][];
  target: number[];
  seat: 0 | 1;
  /** The position the decision was made in, from the mover's side — extra value data. */
  x: number[];
  y?: number;
  /** The search's estimate of this position (its chosen move's Q), when it has one. */
  q?: number;
  /** The board as entities and each move's tag, when the run asked for them. */
  ent?: EntitySet;
  tags?: MoveTag[];
}

export function runGame(opts: RunOptions): GameRecord {
  const t0 = performance.now();
  const { seed, decks, agents, model } = opts;
  const started = startGame(duelSetup(decks[0], decks[1], seed, opts.picks));
  const rec: GameRecord = {
    seed,
    decks,
    ...(opts.picks !== undefined ? { battlefields: opts.picks } : {}),
    agents: [agents[0].name, agents[1].name],
    winner: null,
    turns: 0,
    steps: 0,
    points: [0, 0],
    timeline: [],
    actions: [],
    moves: [],
    played: [{}, {}],
    highlights: [],
    maxChain: 0,
    ms: 0,
  };
  if (!started.ok) {
    rec.error = `setup: ${JSON.stringify(started.errors)}`;
    return rec;
  }
  let state = started.state;
  opts.observe?.(state, []);
  const r = rng(mix(seed, 0xa11ce));
  const maxSteps = opts.maxSteps ?? 4000;
  const pending: { f: Float64Array; seat: 0 | 1; ent?: EntitySet }[] = [];
  let lastTurn = -1;
  let turnStartPoints: [number, number] = [0, 0];
  let maxDeficit: [number, number] = [0, 0];

  const seatOf = (p: PlayerId): 0 | 1 => (p === "p1" ? 0 : 1);
  const pts = (s: GameState): [number, number] => [s.players.p1!.points, s.players.p2!.points];

  try {
    for (let step = 0; step < maxSteps && state.winner === null; step += 1) {
      if (state.turn.number !== lastTurn) {
        // Turn boundary: score line, big-turn check, training rows.
        const now = pts(state);
        if (lastTurn >= 0) {
          rec.timeline.push(now);
          const prevPlayer = seatOf(state.turn.player) === 0 ? 1 : 0;
          const gained = now[prevPlayer] - turnStartPoints[prevPlayer];
          if (gained >= 3) {
            rec.highlights.push({ tag: "bigTurn", turn: lastTurn, seat: prevPlayer, note: `scored ${gained} points in one turn` });
          }
        }
        turnStartPoints = now;
        lastTurn = state.turn.number;
        for (const s of [0, 1] as const) {
          maxDeficit[s] = Math.max(maxDeficit[s], now[1 - s]! - now[s]);
        }
        if (opts.samples !== undefined) {
          for (const s of [0, 1] as const) pending.push({ f: features(state, SEAT[s]!), seat: s, ...(opts.entities ? { ent: entities(state, SEAT[s]!) } : {}) });
        }
      }

      let actor = whoActs(state);
      let moves = legalMoves(state, actor);
      if (moves.length === 0) {
        for (const p of state.turnOrder) {
          moves = legalMoves(state, p);
          if (moves.length > 0) {
            actor = p;
            break;
          }
        }
        if (moves.length === 0) {
          rec.error = `no legal moves at step ${step}`;
          break;
        }
      }
      const seat = seatOf(actor);
      const agent = agents[seat];
      const i = agent.choose(state, actor, moves, r);
      const move = moves[i] ?? moves[0]!;
      if (opts.policyData !== undefined && agent.lastSearch !== undefined) {
        opts.policyData.push({
          rows: agent.lastSearch.rows,
          target: agent.lastSearch.target,
          seat,
          x: [...features(state, actor)],
          ...(agent.lastSearch.q !== undefined ? { q: agent.lastSearch.q } : {}),
          ...(opts.entities ? { ent: entities(state, actor), tags: moves.map((m) => moveTag(state, m.actions[m.actions.length - 1]!)) } : {}),
        });
      }

      if (opts.recordMoves === true) {
        const m: MoveRecord = { t: state.turn.number, p: seat, kind: move.kind, label: move.label, options: moves.length, n: move.actions.length };
        if (move.card !== undefined) m.card = move.card;
        if (moves.length > 1 && move.kind !== "decide") {
          m.v0 = round(predict(model, features(state, actor)));
          m.v1 = round(
            move.next.winner !== null ? (move.next.winner === actor ? 1 : 0) : predict(model, features(move.next, actor)),
          );
        }
        rec.moves.push(m);
      }
      if (move.card !== undefined && move.kind !== "move" && move.kind !== "decide") {
        const played = rec.played[seat];
        played[move.card] = (played[move.card] ?? 0) + 1;
      }
      rec.actions.push(...move.actions);
      state = move.next;
      opts.observe?.(state, move.events);
      rec.steps += 1;
      rec.maxChain = Math.max(rec.maxChain, state.chain.length);
    }
  } catch (err) {
    rec.error = `engine threw: ${(err as Error).message}`;
  }

  rec.points = pts(state);
  rec.turns = state.turn.number;
  rec.winner = state.winner === null ? null : seatOf(state.winner);
  rec.ms = Math.round(performance.now() - t0);
  if (rec.winner === null && rec.error === undefined) {
    rec.highlights.push({ tag: "stall", turn: rec.turns, seat: 0, note: `no winner after ${rec.steps} moves` });
  }

  if (rec.winner !== null) {
    const w = rec.winner;
    if (maxDeficit[w] >= 3) {
      rec.highlights.push({ tag: "comeback", turn: rec.turns, seat: w, note: `won from ${maxDeficit[w]} points behind` });
    }
    const loserPts = rec.points[1 - w]!;
    if (loserPts >= 7) {
      rec.highlights.push({ tag: "lastStand", turn: rec.turns, seat: w, note: `won ${rec.points[w]}-${loserPts}, opponent one point away` });
    }
    if (opts.samples !== undefined) {
      for (const p of pending) opts.samples.push({ x: [...p.f], y: p.seat === w ? 1 : 0, ...(p.ent ? { ent: p.ent } : {}) });
    }
    if (opts.policyData !== undefined) {
      for (const d of opts.policyData) d.y = d.seat === w ? 1 : 0;
    }
  }
  if (rec.maxChain >= 3) {
    rec.highlights.push({ tag: "deepChain", turn: rec.turns, seat: 0, note: `chain reached ${rec.maxChain} deep` });
  }
  for (const m of rec.moves) {
    // A single decision that moved the mover's own win estimate a lot, when it
    // had real alternatives: the plays worth reading.
    if (m.v0 !== undefined && m.v1 !== undefined && m.options >= 3 && m.v1 - m.v0 >= 0.3) {
      rec.highlights.push({ tag: "swing", turn: m.t, seat: m.p, note: `${m.label} (${pct(m.v0)} -> ${pct(m.v1)})` });
    }
  }
  return rec;
}

const round = (x: number) => Math.round(x * 1000) / 1000;
const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Re-run a logged game and tell it as text: the engine's own event log,
 * interleaved with which decision each block came from. The engine is
 * deterministic, so this reproduces the game exactly.
 */
export function narrate(rec: GameRecord): string {
  const started = startGame({ ...duelSetup(rec.decks[0], rec.decks[1], rec.seed, rec.battlefields), allowBanned: true });
  if (!started.ok) return `setup failed: ${JSON.stringify(started.errors)}`;
  let state = started.state;
  const lines: string[] = [
    `# ${rec.decks[0].name} (${rec.agents[0]}) vs ${rec.decks[1].name} (${rec.agents[1]}) — seed ${rec.seed}`,
    `Winner: ${rec.winner === null ? "none" : `${rec.winner === 0 ? "p1" : "p2"} (${rec.decks[rec.winner].name})`}, ${rec.points.join("-")} in ${rec.turns} turns`,
    ...rec.highlights.map((h) => `* [${h.tag}] turn ${h.turn}, p${h.seat + 1}: ${h.note}`),
    "",
  ];
  let moveIdx = 0;
  let actionIdx = 0;
  let turn = -1;
  const moves = rec.moves;
  while (actionIdx < rec.actions.length) {
    if (state.turn.number !== turn) {
      turn = state.turn.number;
      lines.push(`\n## Turn ${turn} — ${state.turn.player}  (score ${state.players.p1!.points}-${state.players.p2!.points})`);
    }
    const m = moves[moveIdx];
    const n = m?.n ?? rec.actions.length;
    if (m !== undefined) {
      const val = m.v0 !== undefined ? `   [${pct(m.v0)} -> ${pct(m.v1 ?? m.v0)}]` : "";
      if (m.kind !== "pass" && m.kind !== "focus") lines.push(`> p${m.p + 1}: ${m.label}${val}`);
    }
    const events: GameEvent[] = [];
    for (let k = 0; k < n && actionIdx < rec.actions.length; k += 1) {
      const res = applyAction(state, rec.actions[actionIdx]!);
      actionIdx += 1;
      if (!res.ok) {
        lines.push(`!! replay diverged: ${res.reason}`);
        return lines.join("\n");
      }
      state = res.state;
      events.push(...res.events);
    }
    for (const e of events) {
      if (e.type === "phaseBegan") continue;
      const text = renderEvent(e, state.cards);
      if (text) lines.push(`    ${text}`);
    }
    moveIdx += 1;
  }
  return lines.join("\n");
}
