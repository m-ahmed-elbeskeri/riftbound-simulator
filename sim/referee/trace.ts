/**
 * Game traces (plan A1, item 3): a seeded game written down so that another
 * engine can be checked against it move by move, and the replayer that
 * proves the format on the TypeScript engine itself.
 *
 * A trace is JSONL, one object per line (`port/REFEREE.md` has the field
 * list): a `header` (seed, both decks in full, agents), a `start` (the dealt
 * state, its hash and what may be done first), one `step` per decision (the
 * engine actions taken, the state hash after each, and the legal-move and
 * legal-action hashes at the next decision), a `snapshot` of the full state
 * every N steps, and an `end` with the final summary.
 *
 * The game loop is `runGame`'s (sim/game.ts): the same decision rule, the
 * same agent RNG stream (`mix(seed, 0xa11ce)`), the same 4,000-decision cap.
 * One difference, on purpose: the next state is reached by applying the
 * move's actions one at a time rather than taking the `next` that
 * `legalMoves` computed, and the two are checked to hash alike. The replayer
 * does the same, so recording and replaying are the same computation.
 */
import { applyAction, legalActions, startGame } from "../engine.js";
import type { Action, GameEvent, GameState, PlayerId } from "../engine.js";
import type { Agent } from "../agents/index.js";
import type { DeckSpec } from "../deck.js";
import { legalMoves, whoActs } from "../moves.js";
import type { Move } from "../moves.js";
import { mix, rng } from "../rng.js";
import { duelSetup } from "../setup.js";
import { canon } from "../../engine/referee/canon.js";
import { brief, actionsDetail, movesDetail } from "./legal.js";
import type { LegalSummary } from "./legal.js";
import { diffSummaries, stateHash, summarize, summaryText, SUMMARY_FORMAT } from "../../engine/referee/summary.js";
import type { Summary } from "../../engine/referee/summary.js";

export const TRACE_FORMAT = "rb-trace/1";

/** The agent RNG salt `runGame` uses: `rng(mix(seed, AGENT_SALT))`. */
export const AGENT_SALT = 0xa11ce;

export interface TraceHeader {
  type: "header";
  format: typeof TRACE_FORMAT;
  summaryFormat: typeof SUMMARY_FORMAT;
  seed: number;
  decks: [DeckSpec, DeckSpec];
  /** Battlefield each seat chose (`duelSetup`'s `picks`); null is "by seed". */
  picks: [string | null, string | null];
  agents: [string, string];
  /** `mix(seed, 0xa11ce)`: the agents' mulberry32 seed. */
  agentSeed: number;
  maxSteps: number;
  snapshotEvery: number;
  /** Which oracle recorded it (a git object id), when known. */
  oracle?: string;
}

export interface TraceStart {
  type: "start";
  h: string;
  /** Who decides first; null when nobody can (a game over at setup). */
  actor: PlayerId | null;
  /** The simulator's `legalMoves` for the actor. */
  lm: LegalSummary;
  /** The engine's `legalActions` for the actor. */
  la: LegalSummary;
  state: GameState;
}

export interface TraceStep {
  type: "step";
  /** Decision number, from 0. */
  i: number;
  actor: PlayerId;
  /** Index of the chosen move in `legalMoves`' order. */
  pick: number;
  kind: string;
  label: string;
  /** The engine actions, in order: rune payments first, the move last. */
  actions: Action[];
  /** State hash after each action. */
  h: string[];
  /** Who decides next; null once the game is over or nobody can. */
  next: PlayerId | null;
  lm: LegalSummary;
  la: LegalSummary;
}

export interface TraceSnapshot {
  type: "snapshot";
  /** Taken after step `i`. */
  i: number;
  h: string;
  state: GameState;
}

export type EndReason = "winner" | "maxSteps" | "noMoves" | "error";

export interface TraceEnd {
  type: "end";
  steps: number;
  reason: EndReason;
  winner: PlayerId | null;
  points: number[];
  turn: number;
  h: string;
  error?: string;
  summary: Summary;
}

export type TraceLine = TraceHeader | TraceStart | TraceStep | TraceSnapshot | TraceEnd;

export interface Decision {
  actor: PlayerId;
  moves: Move[];
}

/**
 * Who decides now and what they may do: `whoActs`, and if that player has no
 * move, the first player in turn order who has one (sim/game.ts's rule).
 * Null once the game is over.
 */
export function decisionAt(state: GameState): Decision | null {
  if (state.winner !== null) return null;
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
  }
  return { actor, moves };
}

const NONE: LegalSummary = brief(movesDetail([]));

/** The two legal summaries a trace keeps at a decision. */
function legalAt(state: GameState, decision: Decision | null): { lm: LegalSummary; la: LegalSummary } {
  if (decision === null) return { lm: NONE, la: NONE };
  return { lm: brief(movesDetail(decision.moves)), la: brief(actionsDetail(legalActions(state, decision.actor))) };
}

/** Apply actions one at a time, hashing after each. Throws if the engine refuses one. */
function applyAll(state: GameState, actions: readonly Action[]): { state: GameState; hashes: string[] } {
  let s = state;
  const hashes: string[] = [];
  for (const a of actions) {
    const res = applyAction(s, a);
    if (!res.ok) throw new Error(`engine refused ${canon(a)}: ${res.reason}`);
    s = res.state;
    hashes.push(stateHash(s));
  }
  return { state: s, hashes };
}

export interface RecordOptions {
  seed: number;
  decks: [DeckSpec, DeckSpec];
  picks?: [string | undefined, string | undefined];
  agents: [Agent, Agent];
  agentSpecs: [string, string];
  maxSteps?: number;
  snapshotEvery?: number;
  oracle?: string;
  write: (line: TraceLine) => void;
  /** Told the dealt state, then each state a move reached and that move's events. */
  observe?: (state: GameState, events: readonly GameEvent[]) => void;
}

const points = (state: GameState): number[] => state.turnOrder.map((p) => state.players[p]?.points ?? 0);

/** Play one game and write its trace. Returns the `end` line. */
export function recordTrace(opts: RecordOptions): TraceEnd {
  const { seed, decks, agents, write } = opts;
  const maxSteps = opts.maxSteps ?? 4000;
  const snapshotEvery = opts.snapshotEvery ?? 25;
  const picks = opts.picks ?? [undefined, undefined];
  write({
    type: "header",
    format: TRACE_FORMAT,
    summaryFormat: SUMMARY_FORMAT,
    seed,
    decks,
    picks: [picks[0] ?? null, picks[1] ?? null],
    agents: opts.agentSpecs,
    agentSeed: mix(seed, AGENT_SALT),
    maxSteps,
    snapshotEvery,
    ...(opts.oracle !== undefined ? { oracle: opts.oracle } : {}),
  });

  const finish = (state: GameState | undefined, steps: number, reason: EndReason, error?: string): TraceEnd => {
    const end: TraceEnd = {
      type: "end",
      steps,
      reason,
      winner: state?.winner ?? null,
      points: state === undefined ? [] : points(state),
      turn: state?.turn.number ?? 0,
      h: state === undefined ? "" : stateHash(state),
      ...(error !== undefined ? { error } : {}),
      summary: state === undefined ? {} : summarize(state),
    };
    write(end);
    return end;
  };

  const started = startGame(duelSetup(decks[0], decks[1], seed, picks));
  if (!started.ok) return finish(undefined, 0, "error", `setup: ${JSON.stringify(started.errors)}`);
  let state = started.state;
  opts.observe?.(state, []);
  const r = rng(mix(seed, AGENT_SALT));
  let step = 0;
  try {
    let decision = decisionAt(state);
    write({ type: "start", h: stateHash(state), actor: decision?.actor ?? null, ...legalAt(state, decision), state });
    for (; step < maxSteps && state.winner === null; step += 1) {
      if (decision === null || decision.moves.length === 0) return finish(state, step, "noMoves");
      const { actor, moves } = decision;
      const chosen = agents[actor === "p1" ? 0 : 1].choose(state, actor, moves, r);
      const pick = moves[chosen] !== undefined ? chosen : 0;
      const move = moves[pick]!;
      const after = applyAll(state, move.actions);
      const viaMoves = stateHash(move.next);
      if (after.hashes[after.hashes.length - 1] !== viaMoves) {
        throw new Error(`step ${step}: applying the move's actions one by one gave ${after.hashes[after.hashes.length - 1]}, legalMoves' next state ${viaMoves}`);
      }
      state = after.state;
      opts.observe?.(state, move.events);
      decision = decisionAt(state);
      write({
        type: "step",
        i: step,
        actor,
        pick,
        kind: move.kind,
        label: move.label,
        actions: move.actions,
        h: after.hashes,
        next: decision?.actor ?? null,
        ...legalAt(state, decision),
      });
      if ((step + 1) % snapshotEvery === 0) write({ type: "snapshot", i: step, h: after.hashes[after.hashes.length - 1]!, state });
    }
  } catch (err) {
    return finish(state, step, "error", (err as Error).message);
  }
  return finish(state, step, state.winner !== null ? "winner" : "maxSteps");
}

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

export interface Mismatch {
  /** The step it happened at (-1 for setup), and the action within it. */
  step: number;
  action?: number;
  what: string;
  expected: unknown;
  got: unknown;
  /** A readable diff of the two summaries, when there is one to show. */
  diff?: string[];
}

export interface ReplayResult {
  ok: boolean;
  steps: number;
  mismatch?: Mismatch;
}

export function readTrace(text: string): TraceLine[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as TraceLine);
}

const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * The summary the trace says should hold after `actionIndex` of step `step`,
 * rebuilt from the nearest earlier snapshot (or the start) by replaying the
 * recorded actions. Used only to explain a mismatch.
 */
function expectedSummary(lines: TraceLine[], step: number, actionIndex: number): { summary: Summary; hash: string } | undefined {
  let from: GameState | undefined;
  let fromStep = -1;
  for (const line of lines) {
    if (line.type === "start") from = jsonCopy(line.state);
    if (line.type === "snapshot" && line.i < step) {
      from = jsonCopy(line.state);
      fromStep = line.i;
    }
  }
  if (from === undefined) return undefined;
  let s = from;
  for (const line of lines) {
    if (line.type !== "step" || line.i <= fromStep || line.i > step) continue;
    const actions = line.i === step ? line.actions.slice(0, actionIndex + 1) : line.actions;
    for (const a of actions) {
      const res = applyAction(s, a);
      if (!res.ok) return undefined;
      s = res.state;
    }
  }
  return { summary: summarize(s), hash: stateHash(s) };
}

/**
 * Re-run a trace and stop at the first thing that differs. `mode` says where
 * the game starts: "setup" deals it again from the seed and decks (which also
 * checks the shuffles), "json" starts from the recorded state as parsed JSON
 * (which is how a port can start before its setup and RNG exist).
 */
export function replayTrace(lines: TraceLine[], mode: "setup" | "json" = "setup"): ReplayResult {
  const header = lines[0];
  if (header?.type !== "header" || header.format !== TRACE_FORMAT) {
    return { ok: false, steps: 0, mismatch: { step: -1, what: "header", expected: TRACE_FORMAT, got: header?.type } };
  }
  const start = lines.find((l): l is TraceStart => l.type === "start");
  const end = lines.find((l): l is TraceEnd => l.type === "end");
  if (start === undefined) {
    // A trace whose setup failed has only a header and an end.
    const started = startGame(duelSetup(header.decks[0], header.decks[1], header.seed, [header.picks[0] ?? undefined, header.picks[1] ?? undefined]));
    const same = !started.ok && end?.reason === "error";
    return same ? { ok: true, steps: 0 } : { ok: false, steps: 0, mismatch: { step: -1, what: "setup", expected: end?.error, got: started.ok ? "setup succeeded" : started.errors } };
  }

  let state: GameState;
  if (mode === "setup") {
    const started = startGame(duelSetup(header.decks[0], header.decks[1], header.seed, [header.picks[0] ?? undefined, header.picks[1] ?? undefined]));
    if (!started.ok) return { ok: false, steps: 0, mismatch: { step: -1, what: "setup", expected: "a game", got: started.errors } };
    state = started.state;
    if (JSON.stringify(state) !== JSON.stringify(start.state)) {
      return { ok: false, steps: 0, mismatch: { step: -1, what: "dealt state", expected: start.h, got: stateHash(state), diff: diffSummaries(summarize(jsonCopy(start.state)), summarize(state)) } };
    }
  } else {
    state = jsonCopy(start.state);
  }
  if (stateHash(state) !== start.h) {
    return { ok: false, steps: 0, mismatch: { step: -1, what: "start hash", expected: start.h, got: stateHash(state) } };
  }

  const checkDecision = (at: number, decision: Decision | null, line: { lm: LegalSummary; la: LegalSummary }, actor: PlayerId | null): Mismatch | undefined => {
    if ((decision?.actor ?? null) !== actor) return { step: at, what: "next actor", expected: actor, got: decision?.actor ?? null };
    const legal = legalAt(state, decision);
    if (canon(legal.lm) !== canon(line.lm)) {
      return { step: at, what: "legal moves", expected: line.lm, got: legal.lm, diff: decision === null ? [] : movesDetail(decision.moves).labels!.map((l, k) => `${k}: ${l}`) };
    }
    if (canon(legal.la) !== canon(line.la)) {
      return { step: at, what: "legal actions", expected: line.la, got: legal.la, diff: decision === null ? [] : actionsDetail(legalActions(state, decision.actor)).items };
    }
    return undefined;
  };

  let decision = decisionAt(state);
  const first = checkDecision(-1, decision, start, start.actor);
  if (first !== undefined) return { ok: false, steps: 0, mismatch: first };

  let steps = 0;
  for (const line of lines) {
    if (line.type === "snapshot") {
      // Dealt again from the seed, the replay is the recording's own computation,
      // so its JSON must match to the byte. From JSON it cannot: the dealt state
      // holds `lastCombatExcess: undefined`, which JSON drops, so the field comes
      // back later in another position. Field order inside an object is never
      // read (port/DETERMINISM.md, rule 8), so there the full summary decides.
      const same = mode === "setup" ? JSON.stringify(state) === JSON.stringify(line.state) : summaryText(state) === summaryText(jsonCopy(line.state));
      if (!same) {
        return { ok: false, steps, mismatch: { step: line.i, what: "snapshot", expected: line.h, got: stateHash(state), diff: diffSummaries(summarize(jsonCopy(line.state)), summarize(state)) } };
      }
      continue;
    }
    if (line.type !== "step") continue;
    if (decision === null) return { ok: false, steps, mismatch: { step: line.i, what: "decision", expected: line.actor, got: "game over" } };
    const offered = decision.moves[line.pick];
    if (offered === undefined || canon(offered.actions) !== canon(line.actions)) {
      return { ok: false, steps, mismatch: { step: line.i, what: "move at pick", expected: line.actions, got: offered?.actions ?? null } };
    }
    let s = state;
    for (let k = 0; k < line.actions.length; k += 1) {
      const res = applyAction(s, line.actions[k]!);
      if (!res.ok) return { ok: false, steps, mismatch: { step: line.i, action: k, what: "action refused", expected: "ok", got: res.reason } };
      s = res.state;
      const h = stateHash(s);
      if (h !== line.h[k]) {
        const want = expectedSummary(lines, line.i, k);
        return {
          ok: false,
          steps,
          mismatch: {
            step: line.i,
            action: k,
            what: "state hash",
            expected: line.h[k],
            got: h,
            diff: want === undefined ? [] : [...(want.hash === line.h[k] ? [] : [`(the snapshot path gives ${want.hash}, not the recorded hash either)`]), ...diffSummaries(want.summary, summarize(s))],
          },
        };
      }
    }
    state = s;
    steps += 1;
    decision = decisionAt(state);
    const after = checkDecision(line.i, decision, line, line.next);
    if (after !== undefined) return { ok: false, steps, mismatch: after };
  }

  if (end !== undefined) {
    if (end.steps !== steps) return { ok: false, steps, mismatch: { step: steps, what: "step count", expected: end.steps, got: steps } };
    if (end.h !== stateHash(state)) {
      return { ok: false, steps, mismatch: { step: steps, what: "final hash", expected: end.h, got: stateHash(state), diff: diffSummaries(end.summary, summarize(state)) } };
    }
    if (end.winner !== state.winner) return { ok: false, steps, mismatch: { step: steps, what: "winner", expected: end.winner, got: state.winner } };
  }
  return { ok: true, steps };
}
