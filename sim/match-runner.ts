/**
 * A best-of-three Match without a screen (plan B8). Two layers:
 *
 * - **The rules** (`createMatch` ... `recordResult`): what the Tournament Rules
 *   put around the games, on top of the engine's R486 bookkeeping in
 *   `engine/src/match.ts`. Sideboarding between games (403.4, 601.1.c), who
 *   decides the turn order (407.1, 407.2, 407.4), both battlefields chosen
 *   before either is revealed (R486.5). `sim/viewer/match.ts` is this layer with
 *   a game host and a view for people and LLMs.
 * - **The runner** (`runMatch`): the same rules asked of two `MatchAgent`s, with
 *   `sideboard`, `battlefield` and `order` calls, the games played by whatever
 *   `GamePlayer` the caller gives it. `crates/rb-sim/src/bo3.rs` is its Rust
 *   port, checked against `sim/cli/sim-diff.ts matches`.
 *
 * Match players are sides "a" and "b" for the whole Match. Which of them is
 * `p1` changes from game to game, because `p1` is whoever plays first.
 *
 * R486 is the older rules file's number, which `engine/src/match.ts` keeps; the
 * 2026-10-09 file has the same text as R488. The Tournament Rules are not in
 * `engine/reference`: their numbers here are the ones the viewer and plan B8 cite.
 *
 * **A game that ends without a winner** (the move limit, no legal moves, an
 * engine error) gives no game win and removes no battlefield, as in the viewer,
 * where such a game stays "playing" for ever: `recordResult` is never called
 * for it. There a person can walk away; here the runner has to stop, so the
 * Match ends with `winner: null` and the reason in `noResult`. R486.5.a would
 * also allow the game to be replayed on the same battlefields; nothing does that
 * today.
 */
import { gameWins, legalBattlefields, matchWinner, recordGame } from "../engine/src/match.js";
import type { MatchState } from "../engine/src/match.js";
import type { Agent } from "./agents/index.js";
import { card, eligibleChampions } from "./cards.js";
import { sideboarded, sideboardCount, validateSpec } from "./deck.js";
import type { DeckSpec } from "./deck.js";
import type { GameEvent, GameState, PlayerId } from "./engine.js";
import { runGame } from "./game.js";
import { baseId } from "./moves.js";
import { mix, rng } from "./rng.js";
import type { ValueModel } from "./value.js";

export type Side = "a" | "b";
export const SIDES: readonly Side[] = ["a", "b"];
export const other = (s: Side): Side => (s === "a" ? "b" : "a");
/** The engine's Match is keyed by `p1`/`p2`; here those are just the two sides. */
const KEY = { a: "p1", b: "p2" } as const;

/** Salts: who decides game 1's turn order, as the viewer has always drawn it, and each side's random agent. */
export const CHOOSER_SALT = 0x407;
export const RANDOM_AGENT_SALT = 0xb08;

export type Phase = "sideboard" | "battlefield" | "order" | "playing" | "over";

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

/** A game's end, in seats. */
export interface GameResult {
  winner: PlayerId;
  points: [number, number];
  turn: number;
}

/** What opens a game: the two lists in seat order, their picks and the game's seed. */
export interface GameStart {
  first: DeckSpec;
  second: DeckSpec;
  firstBattlefield: string;
  secondBattlefield: string;
  seed: number;
}

/**
 * The cards of one player that the other has seen in a game: base card id to
 * the most copies seen, Main Deck cards only (the Legend, and the battlefields
 * in each game's record, are public anyway). `RevealTracker` says what counts.
 */
export type SeenCards = Record<string, number>;

/** Why a Match stopped with no winner: the game that had none. */
export interface NoResult {
  game: number;
  reason: string;
  error?: string;
  steps: number;
}

export interface MatchCore {
  seed: number;
  registered: Record<Side, DeckSpec>;
  state: MatchState;
  /** Sideboard swaps for the coming game, as [in, out] pairs off the registered list. */
  swaps: Record<Side, [string, string][]>;
  champion: Partial<Record<Side, string>>;
  ready: Record<Side, boolean>;
  picks: Partial<Record<Side, string>>;
  /** 407.1 / 407.4: who decides whether to play first or last this game. */
  chooser: Side;
  live: { sessionId: string; first: Side; presented: Record<Side, string> } | null;
  history: PlayedGame[];
  /** Per finished game, by owner: what the opponent saw. Filled when the caller tracks it. */
  revealed: Record<Side, SeenCards>[];
  noResult: NoResult | null;
}

export function createMatch(a: DeckSpec, b: DeckSpec, seed: number): MatchCore {
  for (const [side, spec] of [["a", a], ["b", b]] as const) {
    const errors = validateSpec(spec);
    if (errors.length > 0) throw new Error(`deck ${side} (${spec.name}) is not legal: ${errors.join(", ")}`);
  }
  return {
    seed,
    registered: { a, b },
    state: { bestOf: 3, pools: { p1: [...a.battlefields], p2: [...b.battlefields] }, games: [] },
    swaps: { a: [], b: [] },
    champion: {},
    // 403.4: sideboards are used between games, so not before game 1.
    ready: { a: true, b: true },
    picks: {},
    // 407.2: any random method picks the designated player; the seed is ours.
    chooser: mix(seed, CHOOSER_SALT) % 2 === 0 ? "a" : "b",
    live: null,
    history: [],
    revealed: [],
    noResult: null,
  };
}

export function matchWinnerOf(m: MatchCore): Side | null {
  const w = matchWinner(m.state);
  return w === null ? null : w === "p1" ? "a" : "b";
}

export function matchPhase(m: MatchCore): Phase {
  if (matchWinnerOf(m) !== null || m.noResult !== null) return "over";
  if (m.live !== null) return "playing";
  if (!m.ready.a || !m.ready.b) return "sideboard";
  if (m.picks.a === undefined || m.picks.b === undefined) return "battlefield";
  return "order";
}

/** The list a side plays the coming game with. */
export function currentList(m: MatchCore, side: Side): DeckSpec {
  return sideboarded(m.registered[side], m.swaps[side], m.champion[side]).spec;
}

export function matchWins(m: MatchCore, side: Side): number {
  return gameWins(m.state, KEY[side]);
}

/** R486.5: one of your three, never one used in a game somebody won. */
export function battlefieldsFor(m: MatchCore, side: Side): string[] {
  return legalBattlefields(m.state, KEY[side]);
}

/** Set a side's whole plan for the coming game. An illegal plan throws, and nothing changes. */
export function changeSideboard(m: MatchCore, side: Side, swaps: [string, string][], champion: string | undefined): void {
  if (matchPhase(m) !== "sideboard" || m.ready[side]) throw new Error("sideboarding is only between games, before you say ready");
  const tried = sideboarded(m.registered[side], swaps, champion);
  if (tried.errors.length > 0) throw new Error(`not a legal change: ${tried.errors.join(", ")}`);
  m.swaps[side] = swaps;
  if (champion === undefined) delete m.champion[side];
  else m.champion[side] = champion;
}

export function confirmSideboard(m: MatchCore, side: Side): void {
  if (matchPhase(m) !== "sideboard") throw new Error("nothing to confirm right now");
  m.ready[side] = true;
}

/** Choose a battlefield. It stays secret until both are in (R486.5: placed simultaneously). */
export function presentBattlefield(m: MatchCore, side: Side, id: string): void {
  if (matchPhase(m) !== "battlefield") throw new Error("battlefields are chosen after sideboarding and before the game");
  if (m.picks[side] !== undefined) throw new Error("you have already chosen your battlefield");
  if (!battlefieldsFor(m, side).includes(id)) throw new Error(`you can't present ${id} (not yours, or already used this match)`);
  m.picks[side] = id;
}

/** The designated player decides, once both battlefields are revealed, and the game opens. */
export function chooseOrder(m: MatchCore, side: Side, first: boolean, open: (start: GameStart) => string): void {
  if (matchPhase(m) !== "order") throw new Error("the turn order is chosen once both battlefields are revealed");
  if (side !== m.chooser) throw new Error("the other player chooses the turn order this game");
  const going: Side = first ? side : other(side);
  const presented = { a: m.picks.a!, b: m.picks.b! };
  const sessionId = open({
    first: currentList(m, going),
    second: currentList(m, other(going)),
    firstBattlefield: presented[going],
    secondBattlefield: presented[other(going)],
    seed: mix(m.seed, m.history.length + 1),
  });
  m.live = { sessionId, first: going, presented };
}

/** Record a finished game and open the next one's setup. Returns who has now taken the Match. */
export function recordResult(m: MatchCore, result: GameResult, revealed: Record<Side, SeenCards> = { a: {}, b: {} }): Side | null {
  const first = m.live!.first;
  const winner: Side = result.winner === "p1" ? first : other(first);
  const points = { [first]: result.points[0], [other(first)]: result.points[1] } as Record<Side, number>;
  m.history.push({ game: m.history.length + 1, sessionId: m.live!.sessionId, first, presented: m.live!.presented, winner, points, turns: result.turn, swaps: { a: [...m.swaps.a], b: [...m.swaps.b] } });
  m.revealed.push(revealed);
  // R486.5: with a winner, the battlefields that were used are removed.
  m.state = recordGame(m.state, { p1: m.live!.presented.a, p2: m.live!.presented.b }, KEY[winner]);
  m.live = null;
  m.picks = {};
  // 403.4: each game's swaps start again from the registered list.
  m.swaps = { a: [], b: [] };
  m.champion = {};
  const hasSideboard = (s: Side): boolean => Object.keys(m.registered[s].sideboard ?? {}).length > 0;
  m.ready = { a: !hasSideboard("a"), b: !hasSideboard("b") };
  // 407.4: the loser of the previous game chooses to play first or last.
  m.chooser = other(winner);
  return matchWinnerOf(m);
}

// ---------------------------------------------------------------------------
// Information between games
// ---------------------------------------------------------------------------

/**
 * What one game shows each player of the other's list (the plan's seen-before
 * tokens). A card counts once the opponent has seen that instance: it has been
 * in a public zone at a decision (R107: the board, the trash, banishment, the
 * Champion Zone, the chain), or revealed (R424). Hands, decks and Facedown Zones
 * are private (R107.1.b, R107.2, R107.3.f), so a card only hidden does not count.
 * Looking is not revealing (R424.2.b): `cardsSeen` is a player's look at their own
 * deck, and Scuttle Crab's look at a facedown card is ignored here.
 *
 * Public zones are read at each decision, not after each engine action, so a
 * card that enters and leaves one inside a single decision can be missed.
 */
export class RevealTracker {
  private readonly noted = new Set<string>();
  private readonly seen: Record<PlayerId, SeenCards> = { p1: {}, p2: {} } as Record<PlayerId, SeenCards>;

  /** The lists the two seats play this game: only their Main Deck cards count, so tokens don't. */
  constructor(private readonly decks: [DeckSpec, DeckSpec]) {}

  private note(id: string): void {
    if (this.noted.has(id)) return;
    this.noted.add(id);
    const seat: PlayerId | null = id.startsWith("p1-") ? "p1" : id.startsWith("p2-") ? "p2" : null;
    if (seat === null) return;
    const base = baseId(id);
    if ((this.decks[seat === "p1" ? 0 : 1].main[base] ?? 0) < 1) return;
    const cards = this.seen[seat]!;
    cards[base] = (cards[base] ?? 0) + 1;
  }

  observe(state: GameState, events: readonly GameEvent[] = []): void {
    for (const p of state.turnOrder) {
      const player = state.players[p]!;
      for (const id of player.trash) this.note(id);
      for (const id of player.banished) this.note(id);
      if (player.champion !== null) this.note(player.champion);
    }
    for (const id of Object.keys(state.permanents)) this.note(id);
    for (const item of state.chain) this.note(item.kind === "spell" ? item.cardId : item.sourceId);
    for (const id of state.revealed) this.note(id);
    for (const e of events) if (e.type === "cardRevealed") this.note(e.cardId);
  }

  cards(): Record<PlayerId, SeenCards> {
    return this.seen;
  }
}

/** What `viewer` has seen of the opponent's list in the games so far: the most copies in any one game. */
export function seenBefore(m: MatchCore, viewer: Side): SeenCards {
  const out: SeenCards = {};
  for (const game of m.revealed) {
    for (const [id, n] of Object.entries(game[other(viewer)])) out[id] = Math.max(out[id] ?? 0, n);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sideboarding, one decision at a time
// ---------------------------------------------------------------------------

/** A side's plan for one game: exchanges off the registered list, and maybe a new champion. */
export interface SideboardPlan {
  swaps: [string, string][];
  champion?: string;
}

/**
 * One step of building a plan (B8: "take out X, bring in Y", or "done"). An
 * exchange taking out the champion's last copy names the new champion with it,
 * because 403.4.a needs a champion in the deck at every step.
 */
export type SideboardOption =
  | { kind: "done" }
  | { kind: "exchange"; in: string; out: string; champion?: string }
  | { kind: "champion"; id: string };

/**
 * The legal next steps of a plan, every one checked by `sideboarded`. A card
 * brought in stays in and each registered sideboard card comes in at most once,
 * so a plan is at most 10 exchanges (601.1.c.1) and always ends; the champion
 * alone changes at most once. Any legal plan can be reached this way, by more
 * than one route.
 */
export function sideboardOptions(registered: DeckSpec, plan: SideboardPlan): SideboardOption[] {
  const now = sideboarded(registered, plan.swaps, plan.champion);
  if (now.errors.length > 0) throw new Error(`not a legal plan: ${now.errors.join(", ")}`);
  const list = now.spec;
  const left: Record<string, number> = { ...(registered.sideboard ?? {}) };
  const brought: Record<string, number> = {};
  for (const [into] of plan.swaps) {
    left[into] = (left[into] ?? 0) - 1;
    brought[into] = (brought[into] ?? 0) + 1;
  }
  const champions = eligibleChampions(card(registered.legend)).map((c) => c.id);
  const legal = (swaps: [string, string][], champion: string | undefined): boolean => sideboarded(registered, swaps, champion).errors.length === 0;
  const options: SideboardOption[] = [{ kind: "done" }];
  for (const into of Object.keys(registered.sideboard ?? {})) {
    if ((left[into] ?? 0) < 1) continue;
    for (const out of Object.keys(list.main)) {
      if (out === into || (list.main[out] ?? 0) - (brought[out] ?? 0) < 1) continue;
      const swaps: [string, string][] = [...plan.swaps, [into, out]];
      if (out === list.champion && list.main[out] === 1) {
        for (const c of champions) {
          if (c === out || (c !== into && (list.main[c] ?? 0) < 1)) continue;
          if (legal(swaps, c)) options.push({ kind: "exchange", in: into, out, champion: c });
        }
      } else if (legal(swaps, plan.champion)) {
        options.push({ kind: "exchange", in: into, out });
      }
    }
  }
  if (plan.champion === undefined) {
    for (const c of champions) {
      if (c !== list.champion && (list.main[c] ?? 0) >= 1 && legal(plan.swaps, c)) options.push({ kind: "champion", id: c });
    }
  }
  return options;
}

/** The plan after taking this step. `done` leaves it as it is. */
export function takeOption(plan: SideboardPlan, option: SideboardOption): SideboardPlan {
  if (option.kind === "exchange") {
    const champion = option.champion ?? plan.champion;
    return { swaps: [...plan.swaps, [option.in, option.out]], ...(champion !== undefined ? { champion } : {}) };
  }
  if (option.kind === "champion") return { ...plan, champion: option.id };
  return plan;
}

/** An option as text, for logs and for comparing lists between languages. */
export function optionKey(option: SideboardOption): string {
  if (option.kind === "exchange") return `${option.in}<${option.out}${option.champion !== undefined ? `!${option.champion}` : ""}`;
  return option.kind === "champion" ? `!${option.id}` : "done";
}

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

/** What each call may read: nothing the opponent has kept secret. */
export interface MatchView {
  side: Side;
  game: number;
  wins: { me: number; opponent: number };
  /** The list you registered: the 40, the sideboard, the three battlefields. */
  registered: DeckSpec;
  opponentLegend: string;
  /** What you have seen of the opponent's list in earlier games. */
  seen: SeenCards;
  history: { game: number; won: boolean; wentFirst: boolean; presented: { me: string; opponent: string }; points: { me: number; opponent: number }; turns: number }[];
}

export interface BattlefieldCall extends MatchView {
  /** The legal picks (R486.5). */
  options: string[];
}

export interface OrderCall extends MatchView {
  presented: { me: string; opponent: string };
}

/**
 * A player's decisions around the games. `sideboard` is called before games 2
 * and 3 if the list has a sideboard (a list without one is ready at once, as in
 * the viewer, so it can't change its champion either). `battlefield` before every
 * game; both sides' views are built before either is asked, so neither answer
 * can reach the other. `order` for the designated player: true is "I play first".
 */
export interface MatchAgent {
  name: string;
  sideboard(view: MatchView): SideboardPlan;
  battlefield(view: BattlefieldCall): string;
  order(view: OrderCall): boolean;
}

export type EndReason = "winner" | "maxSteps" | "noMoves" | "error";

/** A game as a `GamePlayer` hands it back. */
export interface PlayedOut {
  winner: PlayerId | null;
  points: [number, number];
  turn: number;
  steps: number;
  reason: EndReason;
  error?: string;
  /** By seat, as `RevealTracker.cards()` gives it. */
  revealed: Record<PlayerId, SeenCards>;
}

/** Plays one game to its end. `first` is the side in seat p1; `game` counts from 1. */
export type GamePlayer = (start: GameStart, info: { game: number; first: Side }) => PlayedOut;

/** One game of a finished Match: the viewer's record, and what only the runner knows. */
export interface RunnerGame extends PlayedGame {
  /** Who decided the turn order. */
  chooser: Side;
  champion: Record<Side, string>;
  steps: number;
  /** By owner. */
  revealed: Record<Side, SeenCards>;
  /** What each side may present next, once this game has been recorded. */
  legalAfter: Record<Side, string[]>;
}

export interface MatchResult {
  seed: number;
  decks: Record<Side, string>;
  winner: Side | null;
  reason: "decided" | "noResult";
  noResult: NoResult | null;
  wins: Record<Side, number>;
  games: RunnerGame[];
  /** The game after the last, as the next observation would read it. */
  seen: Record<Side, SeenCards>;
}

function viewFor(m: MatchCore, side: Side): MatchView {
  const opp = other(side);
  return {
    side,
    game: m.history.length + 1,
    wins: { me: matchWins(m, side), opponent: matchWins(m, opp) },
    registered: m.registered[side],
    opponentLegend: m.registered[opp].legend,
    seen: seenBefore(m, side),
    history: m.history.map((g) => ({
      game: g.game,
      won: g.winner === side,
      wentFirst: g.first === side,
      presented: { me: g.presented[side], opponent: g.presented[opp] },
      points: { me: g.points[side], opponent: g.points[opp] },
      turns: g.turns,
    })),
  };
}

/**
 * Play one Match. An agent's illegal answer throws, as `matchAct` does for a
 * person: that is a bug in the agent, and there is nothing to play on with.
 */
export function runMatch(opts: { a: DeckSpec; b: DeckSpec; seed: number; agents: Record<Side, MatchAgent>; play: GamePlayer }): MatchResult {
  const m = createMatch(opts.a, opts.b, opts.seed);
  const games: RunnerGame[] = [];
  for (;;) {
    const phase = matchPhase(m);
    if (phase === "over") break;
    if (phase === "sideboard") {
      // Neither side's call reads the other's plan, whichever is asked first.
      const views = { a: viewFor(m, "a"), b: viewFor(m, "b") };
      for (const side of SIDES) {
        if (m.ready[side]) continue;
        const plan = opts.agents[side].sideboard(views[side]);
        changeSideboard(m, side, plan.swaps, plan.champion);
        confirmSideboard(m, side);
      }
    } else if (phase === "battlefield") {
      // R486.5: chosen before either is revealed, so both views come first.
      const calls = { a: { ...viewFor(m, "a"), options: battlefieldsFor(m, "a") }, b: { ...viewFor(m, "b"), options: battlefieldsFor(m, "b") } };
      const picks = { a: opts.agents.a.battlefield(calls.a), b: opts.agents.b.battlefield(calls.b) };
      for (const side of SIDES) presentBattlefield(m, side, picks[side]);
    } else if (phase === "order") {
      // 407.4 (407.1 and 407.2 for game 1): after the battlefields are revealed.
      const chooser = m.chooser;
      const going = opts.agents[chooser].order({ ...viewFor(m, chooser), presented: { me: m.picks[chooser]!, opponent: m.picks[other(chooser)]! } });
      const champion = { a: currentList(m, "a").champion, b: currentList(m, "b").champion };
      const game = m.history.length + 1;
      let played: PlayedOut | undefined;
      chooseOrder(m, chooser, going, (start) => {
        played = opts.play(start, { game, first: going ? chooser : other(chooser) });
        return `${game}`;
      });
      const out = played!;
      if (out.winner === null) {
        // No win and no battlefield removed: see the top of this file.
        m.noResult = { game, reason: out.reason, ...(out.error !== undefined ? { error: out.error } : {}), steps: out.steps };
        m.live = null;
        break;
      }
      const first = m.live!.first;
      const revealed = { [first]: out.revealed.p1 ?? {}, [other(first)]: out.revealed.p2 ?? {} } as Record<Side, SeenCards>;
      recordResult(m, { winner: out.winner, points: out.points, turn: out.turn }, revealed);
      games.push({ ...m.history[m.history.length - 1]!, chooser, champion, steps: out.steps, revealed, legalAfter: { a: battlefieldsFor(m, "a"), b: battlefieldsFor(m, "b") } });
    }
  }
  return {
    seed: m.seed,
    decks: { a: m.registered.a.name, b: m.registered.b.name },
    winner: matchWinnerOf(m),
    reason: m.noResult !== null ? "noResult" : "decided",
    noResult: m.noResult,
    wins: { a: matchWins(m, "a"), b: matchWins(m, "b") },
    games,
    seen: { a: seenBefore(m, "a"), b: seenBefore(m, "b") },
  };
}

/** Plays each game with `runGame` and these in-game agents, one per side. */
export function agentGames(agents: Record<Side, Agent>, model: ValueModel, maxSteps?: number): GamePlayer {
  return (start, { first }) => {
    const tracker = new RevealTracker([start.first, start.second]);
    const rec = runGame({
      seed: start.seed,
      decks: [start.first, start.second],
      agents: [agents[first], agents[other(first)]],
      model,
      picks: [start.firstBattlefield, start.secondBattlefield],
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      observe: (state, events) => tracker.observe(state, events),
    });
    const winner: PlayerId | null = rec.winner === null ? null : rec.winner === 0 ? "p1" : "p2";
    const reason: EndReason = winner !== null ? "winner" : rec.error === undefined ? "maxSteps" : rec.error.startsWith("no legal moves") ? "noMoves" : "error";
    return { winner, points: rec.points, turn: rec.turns, steps: rec.steps, reason, ...(rec.error !== undefined ? { error: rec.error } : {}), revealed: tracker.cards() };
  };
}

// ---------------------------------------------------------------------------
// Scripted and random agents
// ---------------------------------------------------------------------------

/** Pin down what a random agent does, so a test can reach every sideboard size. */
export interface MatchScript {
  /** How many exchanges before game 2, then game 3. Fewer if the list runs out. */
  sizes?: [number, number];
  /** "change": the champion alone. "out": an exchange taking out its last copy. */
  champion?: "change" | "out" | "none";
}

/**
 * Random battlefield, turn order and sideboarding: the baseline, and the agent
 * of the differential test. Each side draws from its own stream
 * (`rng(mix(seed, 0xb08, side))`), so one side's answers change nothing about the
 * other's. Rust's `RandomMatchAgent` makes the same draws.
 *
 * `log` hears every list of options the agent chose from.
 */
export function randomMatchAgent(seed: number, side: Side, script: MatchScript = {}, log?: (line: string) => void): MatchAgent {
  const r = rng(mix(seed, RANDOM_AGENT_SALT, side === "a" ? 0 : 1));
  const below = (n: number): number => Math.floor(r() * n);
  const say = (what: string, options: SideboardOption[]): void => log?.(`${side} ${what} ${options.map(optionKey).join(",")}`);
  return {
    name: "random",
    sideboard(view) {
      const registered = view.registered;
      let plan: SideboardPlan = { swaps: [] };
      let size = script.sizes !== undefined ? script.sizes[view.game - 2] ?? 0 : below(sideboardCount(registered) + 1);
      const champion = script.champion ?? (script.sizes !== undefined ? "none" : r() < 0.25 ? "change" : "none");
      if (champion === "out") {
        const options = sideboardOptions(registered, plan);
        say("out", options);
        const out = options.filter((o) => o.kind === "exchange" && o.champion !== undefined);
        if (out.length > 0) {
          plan = takeOption(plan, out[below(out.length)]!);
          size -= 1;
        }
      }
      for (; size > 0; size -= 1) {
        const options = sideboardOptions(registered, plan);
        say("exchange", options);
        const exchanges = options.filter((o) => o.kind === "exchange" && o.champion === undefined);
        if (exchanges.length === 0) break;
        plan = takeOption(plan, exchanges[below(exchanges.length)]!);
      }
      if (champion === "change") {
        const options = sideboardOptions(registered, plan);
        say("champion", options);
        const champions = options.filter((o) => o.kind === "champion");
        if (champions.length > 0) plan = takeOption(plan, champions[below(champions.length)]!);
      }
      return plan;
    },
    battlefield: (view) => view.options[below(view.options.length)]!,
    order: () => r() < 0.5,
  };
}
