import { existsSync, readFileSync } from "node:fs";
import { applyAction, startGame } from "./engine.js";
import type { Action, GameState, PlayerId } from "./engine.js";
import type { GameRecord } from "./game.js";
import { SEAT } from "./game.js";
import { legalMoves } from "./moves.js";
import type { PolicyExample } from "./nn.js";
import { moveRows } from "./policy.js";
import { entities, moveTag } from "./entities.js";
import type { EntitySet, MoveTag } from "./entities.js";
import { features } from "./features.js";
import { duelSetup } from "./setup.js";

/**
 * Expert decisions for policy training: every real choice a person (or
 * Claude, playing as a person) made in a logged game, as a policy example
 * whose target is the move they chose. Self-play only ever learns what its
 * own search prefers, so where the search is blind (a Charm pulling a unit
 * in, an open battlefield at match point) it keeps teaching the blind spot;
 * expert games are the one source of the right answer there.
 *
 * Which games and moves count is curated in a sources file (see
 * models/expert/sources.json): games named by seed, and single moves left out
 * with the reason (misclicks, mostly).
 */
export interface ExpertSources {
  file: string;
  games: { seed: number; note?: string }[];
  excludeMoves?: { seed: number; move: number; reason?: string }[];
}

export interface ExpertDecision extends PolicyExample {
  seed: number;
  move: number;
  label: string;
  /** For the entity network: the board as entities, summary features, and each move's tag. */
  ent: EntitySet;
  x: number[];
  tags: MoveTag[];
}

export interface ExpertSet {
  decisions: ExpertDecision[];
  /** Seeds listed but not found in the log. */
  missing: number[];
  /** Games that stopped replaying part way (engine changed since): seed and move. */
  diverged: { seed: number; at: number; of: number }[];
  /** Human moves that couldn't be matched to a bot-visible move (e.g. a hand-picked rune payment). */
  unmatched: number;
}

/** The part of an action that says what was done, not how it was paid for. */
function key(a: Action): string {
  const x = a as Action & { alsoMove?: string[] };
  return JSON.stringify(x.alsoMove !== undefined ? { ...x, alsoMove: [...x.alsoMove].sort() } : x);
}

const isRuneTap = (state: GameState, a: Action): boolean =>
  a.type === "activateAbility" && state.runes[a.sourceId] !== undefined;

/** Replay one logged game and collect the human seat's real decisions. */
/**
 * The engine keeps improving, so an old game can stop replaying part way (a
 * rules fix changes what's legal). Decisions up to that point still happened
 * as logged, so they're kept and `divergedAt` says where the replay stopped.
 */
export function expertDecisions(rec: GameRecord, skip: ReadonlySet<number> = new Set()): { decisions: ExpertDecision[]; unmatched: number; divergedAt: number | null } {
  const seat = rec.agents.indexOf("human");
  if (seat < 0) return { decisions: [], unmatched: 0, divergedAt: null };
  const human: PlayerId = SEAT[seat]!;
  const started = startGame({ ...duelSetup(rec.decks[0], rec.decks[1], rec.seed, rec.battlefields), allowBanned: true });
  if (!started.ok) throw new Error(`setup failed for seed ${rec.seed}`);
  let state = started.state;
  let cursor = 0;
  const decisions: ExpertDecision[] = [];
  let unmatched = 0;
  for (let i = 0; i < rec.moves.length; i += 1) {
    const m = rec.moves[i]!;
    const actions = rec.actions.slice(cursor, cursor + m.n);
    cursor += m.n;
    const last = actions[actions.length - 1];
    const real = m.p === seat && m.options > 1 && last !== undefined && !isRuneTap(state, last) && m.kind !== "pass" && m.kind !== "focus";
    if (real && !skip.has(i)) {
      const legal = legalMoves(state, human);
      const want = key(last!);
      const j = legal.findIndex((x) => key(x.actions[x.actions.length - 1]!) === want);
      if (j >= 0 && legal.length > 1) {
        const target = legal.map((_, k) => (k === j ? 1 : 0));
        decisions.push({
          rows: moveRows(state, human, legal),
          target,
          seed: rec.seed,
          move: i,
          label: m.label,
          ent: entities(state, human),
          x: [...features(state, human)],
          tags: legal.map((x) => moveTag(state, x.actions[x.actions.length - 1]!)),
        });
      } else if (j < 0) unmatched += 1;
    }
    for (const a of actions) {
      const res = applyAction(state, a);
      if (!res.ok) return { decisions, unmatched, divergedAt: i };
      state = res.state;
    }
  }
  return { decisions, unmatched, divergedAt: null };
}

export function loadExpert(sourcesPath: string): ExpertSet {
  const src = JSON.parse(readFileSync(sourcesPath, "utf8")) as ExpertSources;
  const out: ExpertSet = { decisions: [], missing: [], diverged: [], unmatched: 0 };
  if (!existsSync(src.file)) return { ...out, missing: src.games.map((g) => g.seed) };
  const bySeed = new Map<number, GameRecord>();
  for (const line of readFileSync(src.file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    const rec = JSON.parse(line) as GameRecord;
    bySeed.set(rec.seed, rec);
  }
  for (const { seed } of src.games) {
    const rec = bySeed.get(seed);
    if (rec === undefined || rec.moves.length === 0) {
      out.missing.push(seed);
      continue;
    }
    const skip = new Set((src.excludeMoves ?? []).filter((x) => x.seed === seed).map((x) => x.move));
    const got = expertDecisions(rec, skip);
    out.decisions.push(...got.decisions);
    out.unmatched += got.unmatched;
    if (got.divergedAt !== null) out.diverged.push({ seed, at: got.divergedAt, of: rec.moves.length });
  }
  return out;
}

/** Every curated expert decision, for the entity network's dataset. */
export function expertEntityDecisions(sourcesPath: string): ExpertDecision[] {
  return loadExpert(sourcesPath).decisions;
}

/** Share of decisions where a scorer's favourite move is the expert's. */
export function expertAgreement(decisions: ExpertDecision[], score: (d: ExpertDecision) => number[]): number {
  if (decisions.length === 0) return 0;
  let agree = 0;
  for (const d of decisions) {
    const s = score(d);
    const pick = s.indexOf(Math.max(...s));
    if (d.target[pick] === 1) agree += 1;
  }
  return agree / decisions.length;
}
