import { makeAgent, settle } from "../agents/index.js";
import type { Agent } from "../agents/index.js";
import { applyAction, everyFacedown, mightOf, startGame } from "../engine.js";
import type { Action, GameState, PlayerId } from "../engine.js";
import type { DeckSpec } from "../deck.js";
import { SEAT } from "../game.js";
import type { GameRecord, MoveRecord } from "../game.js";
import { RunDir } from "../logs.js";
import { legalMoves, runeMoves, whoActs } from "../moves.js";
import type { Move } from "../moves.js";
import { mix, rng } from "../rng.js";
import type { Rng } from "../rng.js";
import { duelSetup } from "../setup.js";
import { loadModel, value } from "../value.js";
import { autoPassNote, onlyPassing } from "./autopass.js";
import { boardView, eventLinesOf } from "./frames.js";
import type { BoardView } from "./frames.js";
import { chooseBattlefield } from "../battlefields.js";
import { eventsFor } from "../../engine/src/view.js";
import { NetBot, isNetSpec } from "./netbot.js";

/**
 * A game between a person in the browser and a bot. The bot's turns, and any
 * moment where the only thing the person could do is pass, play themselves;
 * the person is asked only when they have a real choice. The bot's hand is
 * hidden from the view the browser gets.
 */
/** A log line as the player reads it: who, what (in words), and what came of it. */
interface LogEntry {
  who: PlayerId | "game";
  /** Raw move label (dev use). */
  label: string;
  /** Plain-language sentence, safe for the viewer (no hidden-card names). */
  text: string;
  kind: string;
  turn: number;
  /** Outcomes worth reading, already phrased for the viewer. */
  events: { text: string; tag: string }[];
}

/**
 * One log line with the board as it stood right after it, as the seat reading the log
 * may see it. The server plays the bot's whole reply inside one request; the browser
 * replays these at a pace a person can follow. Nothing here decides anything.
 */
export interface Step {
  seq: number;
  entry: LogEntry;
  board: BoardView;
}

/** How many steps a seat keeps: far more than one bot turn makes. */
const STEP_CAP = 400;

/** Engine event lines that are pure bookkeeping for a reader. */
const NOISE = /added \d+ (energy|\w+ power)|rune pool emptied|readied|paid |channeled|passes( priority| focus)?$|phase|thisTurn effects expire|must decide|turn \d+:|to the bottom of the rune/i;

function tagOf(line: string): string {
  if (/scores|conquers|holds/i.test(line)) return "score";
  if (/dies|killed|destroy/i.test(line)) return "death";
  if (/combat|deals \d|takes \d|damage/i.test(line)) return "combat";
  if (/showdown/i.test(line)) return "showdown";
  if (/draws?\b|drew/i.test(line)) return "draw";
  return "info";
}

/** What a move did, in words, and nothing the viewer isn't allowed to know. */
function friendlyText(move: Move, mine: boolean): string {
  const l = move.label.replace(/\s*\{[^}]*\}\s*$/, "").replace(/\s*\+extra/, "").replace(/\s*mode \d+(\/\d+)*/, "");
  let m: RegExpMatchArray | null;
  if ((m = l.match(/^mulligan \[(.*)\]$/))) {
    const n = m[1] ? m[1].split(", ").length : 0;
    if (n === 0) return "kept their opening hand";
    return mine ? `sent back ${m[1]}` : `mulliganed ${n} card${n > 1 ? "s" : ""}`;
  }
  if ((m = l.match(/^play (.+) at base$/))) return `played **${m[1]}** to base`;
  if ((m = l.match(/^play (.+) at (.+)$/))) return `played **${m[1]}** at ${m[2]}`;
  if ((m = l.match(/^cast (.+?) -> (.+)$/))) return `cast **${m[1]}** on ${m[2]}`;
  if ((m = l.match(/^cast (.+)$/))) return `cast **${m[1]}**`;
  if ((m = l.match(/^hide (.+) at (.+)$/))) return mine ? `hid **${m[1]}** face-down at ${m[2]}` : `hid a card face-down at ${m[2]}`;
  if ((m = l.match(/^move (.+) to base$/))) return `pulled ${m[1]!.split(" + ").map((x) => `**${x}**`).join(", ")} back to base`;
  if ((m = l.match(/^move (.+) to (.+)$/))) return `moved ${m[1]!.split(" + ").map((x) => `**${x}**`).join(", ")} to ${m[2]}`;
  if ((m = l.match(/^use (.+?)#\d+ -> (.+)$/))) return `used **${m[1]}** on ${m[2]}`;
  if ((m = l.match(/^use (.+?)#\d+/))) return `used **${m[1]}**`;
  if ((m = l.match(/^tap (.+?) \(/))) return `tapped a ${m[1]}`;
  if ((m = l.match(/^recycle (.+?) \(/))) return `recycled a ${m[1]}`;
  if (l === "end turn") return "ended the turn";
  if ((m = l.match(/^confirmOptional(?: \((.+?)\))? (yes|no)/))) return m[2] === "yes" ? `used ${m[1] ? `**${m[1]}**` : "an optional ability"}` : `declined ${m[1] ? `**${m[1]}**` : "an optional ability"}`;
  // What a trigger's cost was paid with (Deceiver's discard): public once paid.
  if ((m = l.match(/^chooseCost(?: \((.+?)\))? (.+) \[(.*)\]/))) return `paid for ${m[1] ? `**${m[1]}**` : "an ability"}: ${m[2]} ${m[3] || "nothing"}`;
  // A pick among cards only the bot was shown (Stacked Deck, Lightning Rush)
  // is private: the events still say anything public, like a discard.
  if (!mine && l.startsWith("chooseFromRevealed")) return "chose a card";
  // So is what they kept or recycled off the top of their own deck (Predict,
  // The Candlelit Sanctum's look) and what they sent back in a mulligan: the
  // other player's log printed the card names.
  if (!mine && /^(predict|mulligan|look)/.test(l)) return "looked at cards and chose";
  if ((m = l.match(/^\w+ \[(.*)\]$/))) return `chose ${m[1]}`;
  return l;
}

interface Session {
  id: string;
  state: GameState;
  human: PlayerId;
  /**
   * Null when both seats are people (bot spec "human"): two LLMs, or two players. A
   * `NetBot` is the trained network (`net:<checkpoint>`), which answers asynchronously.
   */
  bot: Agent | NetBot | null;
  /** What stopped a network game, kept so every later request says it. */
  failure: string | null;
  /** Seats a person plays. One normally; both when `bot` is null. */
  humans: PlayerId[];
  /** The second person's own log, filtered to what that seat may see. */
  logs: Partial<Record<PlayerId, LogEntry[]>>;
  /** Whose decision `moves` belongs to. */
  waiting: PlayerId | null;
  decks: [DeckSpec, DeckSpec];
  seed: number;
  r: Rng;
  log: LogEntry[];
  moves: Move[];
  record: GameRecord;
  autoPass: boolean;
  /** Bot cards the person has seen through reveals (kept while they stay in hand). */
  known: Set<string>;
  /** End the turn automatically when ending it (or passing) is all that's left. */
  autoEnd: boolean;
  saved: boolean;
  /** Append the finished game to `runs/human/` (not for tests). */
  keep: boolean;
  /** Each person's log lines with the board after each one (`Step`), newest last. */
  steps: Partial<Record<PlayerId, Step[]>>;
  /** The last step's number, shared by both seats. */
  stepSeq: number;
}

const sessions = new Map<string, Session>();
const model = loadModel();
let counter = 0;

interface SessionOptions {
  deck: DeckSpec;
  botDeck: DeckSpec;
  bot: string;
  seat: 0 | 1;
  seed?: number;
  autoPass?: boolean;
  autoEnd?: boolean;
  /** The person's battlefield (a card id), or absent for the R485.5 random pick. When they choose, the bot chooses too. */
  battlefield?: string;
  /** Two people (a Match): the other seat's own pick, in place of the bot's. */
  otherBattlefield?: string;
  /** False: the finished game is not logged to `runs/human/` (tests). */
  keep?: boolean;
}

/** The person's own battlefield, if they chose one of theirs. */
function personPick(opts: SessionOptions): string | undefined {
  return opts.battlefield !== undefined && opts.deck.battlefields.includes(opts.battlefield) ? opts.battlefield : undefined;
}

/** A game with a TypeScript bot, or two people: dealt and played up to the person's first decision. */
export function newSession(opts: SessionOptions): string {
  if (isNetSpec(opts.bot)) throw new Error("a net: bot answers asynchronously: start it with startSession");
  const seed = opts.seed ?? Math.floor(Math.random() * 1e9);
  const chosen = personPick(opts);
  // Both choose at once: the bot knows the person's legend, not their pick.
  const botPick = opts.otherBattlefield !== undefined && opts.botDeck.battlefields.includes(opts.otherBattlefield) ? opts.otherBattlefield : chosen !== undefined ? chooseBattlefield(opts.botDeck, opts.deck.legend, rng(mix(seed, 0xbf))) : undefined;
  const s = deal(opts, seed, chosen, botPick, opts.bot === "human" ? null : makeAgent(opts.bot, model));
  advance(s);
  return s.id;
}

/**
 * Any game, the trained network's included (`net:<checkpoint>`): its process is loaded first,
 * so a checkpoint it refuses is refused here. When the person chooses a battlefield, the
 * network presents its own, as it learned to before a single game (`MatchEnv`); if it cannot
 * (a list `MatchEnv` refuses), `chooseBattlefield` does, and the log says so.
 */
export async function startSession(opts: SessionOptions): Promise<string> {
  if (!isNetSpec(opts.bot)) return newSession(opts);
  const net = new NetBot(opts.bot);
  try {
    await net.ready();
    const seed = opts.seed ?? Math.floor(Math.random() * 1e9);
    const chosen = personPick(opts);
    let botPick: string | undefined;
    let note: string | null = null;
    if (chosen !== undefined) {
      try {
        botPick = await net.battlefield(opts.botDeck, opts.deck, seed);
      } catch (e) {
        botPick = chooseBattlefield(opts.botDeck, opts.deck.legend, rng(mix(seed, 0xbf)));
        note = `The network could not choose a battlefield (${(e as Error).message}), so the usual table chose for it.`;
      }
    }
    const s = deal(opts, seed, chosen, botPick, net);
    if (note !== null) writeLog(s, s.human, { who: "game", label: "", text: note, kind: "info", turn: 0, events: [] });
    await net.start(s.decks, seed, opts.seat === 0 ? [chosen, botPick] : [botPick, chosen], s.state);
    await play(s);
    return s.id;
  } catch (e) {
    net.close();
    throw e;
  }
}

function deal(opts: SessionOptions, seed: number, chosen: string | undefined, botPick: string | undefined, bot: Agent | NetBot | null): Session {
  const decks: [DeckSpec, DeckSpec] = opts.seat === 0 ? [opts.deck, opts.botDeck] : [opts.botDeck, opts.deck];
  const picks: [string | undefined, string | undefined] = opts.seat === 0 ? [chosen, botPick] : [botPick, chosen];
  const started = startGame(duelSetup(decks[0], decks[1], seed, picks));
  if (!started.ok) throw new Error(`setup failed: ${JSON.stringify(started.errors)}`);
  const id = `g${Date.now().toString(36)}${counter++}`;
  const human = SEAT[opts.seat]!;
  const twoHumans = bot === null;
  const other: PlayerId = human === "p1" ? "p2" : "p1";
  const s: Session = {
    id,
    state: started.state,
    human,
    bot,
    failure: null,
    humans: twoHumans ? [human, other] : [human],
    logs: twoHumans
      ? { [other]: [{ who: "game", label: "", text: `You go ${opts.seat === 0 ? "second" : "first"}. Good luck.`, kind: "info", turn: 0, events: [] }] }
      : {},
    waiting: null,
    decks,
    seed,
    r: rng(mix(seed, 0xb07)),
    log: [{ who: "game", label: "", text: `You go ${opts.seat === 0 ? "first" : "second"}. Good luck.`, kind: "info", turn: 0, events: [] }],
    moves: [],
    autoPass: opts.autoPass ?? true,
    known: new Set<string>(),
    autoEnd: opts.autoEnd ?? true,
    saved: false,
    keep: opts.keep ?? true,
    steps: {},
    stepSeq: 0,
    record: {
      seed,
      decks,
      agents: opts.seat === 0 ? ["human", opts.bot] : [opts.bot, "human"],
      ...(chosen !== undefined ? { battlefields: picks } : {}),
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
    },
  };
  sessions.set(id, s);
  return s;
}

function apply(s: Session, move: Move, who: PlayerId, options: number): void {
  const turnBefore = s.state.turn.number;
  const seat = who === "p1" ? 0 : 1;
  const rec: MoveRecord = { t: s.state.turn.number, p: seat, kind: move.kind, label: move.label, options, n: move.actions.length };
  if (move.card !== undefined) rec.card = move.card;
  if (options > 1 && move.kind !== "decide") {
    rec.v0 = round(value(model, s.state, who));
    rec.v1 = round(value(model, settle(move.next), who));
  }
  s.record.moves.push(rec);
  s.record.actions.push(...move.actions);
  if (move.card !== undefined && move.kind !== "move" && move.kind !== "decide") {
    const played = s.record.played[seat];
    played[move.card] = (played[move.card] ?? 0) + 1;
  }
  s.state = move.next;
  s.record.steps += 1;
  // The network's mirror applies every move, whoever made it, and checks the hash.
  if (s.bot instanceof NetBot) s.bot.forward(move.actions, s.state);
  // Anything revealed is now known to everyone; remember it (R424's reveal is
  // temporary on the board, but a player doesn't forget what they saw).
  for (const e of move.events) if (e.type === "cardRevealed") s.known.add(e.cardId);
  for (const id of s.state.revealed) s.known.add(id);
  const quiet = move.kind === "pass" || move.kind === "focus";
  // Each viewer's own log: the other side's draws and hidden cards stay hidden.
  // Always the viewer's view: the opponent's draws often happen inside *your*
  // moves (ending your turn runs its draw step), so filter every move.
  for (const viewer of s.humans) {
    const seen = eventsFor(move.events, viewer);
    const otherId = viewer === "p1" ? "p2" : "p1";
    const events = eventLinesOf(seen, s.state)
      .filter((line) => !NOISE.test(line))
      .map((line) => line.replace(/\s*\u2014\s*/g, ": "))
      .map((line) => line.replace(new RegExp(`\\b${viewer}\\b`, "g"), "You").replace(new RegExp(`\\b${otherId}\\b`, "g"), s.bot === null ? "Opponent" : "Bot"))
      .map((line) => ({ text: line, tag: tagOf(line) }));
    const text = quiet ? "" : friendlyText(move, who === viewer);
    // The raw label can name a private pick, so only its own player sees it.
    if (!quiet || events.length > 0) writeLog(s, viewer, { who, label: quiet || who !== viewer ? "" : move.label, text, kind: move.kind, turn: turnBefore, events });
  }
}

/** The log a seat reads: the creator's is `s.log`, a second person's its own. */
function logOf(s: Session, seat: PlayerId): LogEntry[] {
  if (seat === s.human) return s.log;
  return (s.logs[seat] ??= []);
}

/** The board as `seat` may see it: the other seat's hand hidden, reveals remembered. */
function boardFor(s: Session, seat: PlayerId): BoardView {
  return boardView(s.state, [s.decks[0].name, s.decks[1].name], seat === "p1" ? "p2" : "p1", s.known);
}

/** A line in a seat's log, kept with the board as that seat sees it right after (`Step`). */
function writeLog(s: Session, seat: PlayerId, entry: LogEntry): void {
  logOf(s, seat).push(entry);
  const steps = (s.steps[seat] ??= []);
  s.stepSeq += 1;
  steps.push({ seq: s.stepSeq, entry, board: boardFor(s, seat) });
  if (steps.length > STEP_CAP) steps.splice(0, steps.length - STEP_CAP);
}

const round =(x: number) => Math.round(x * 1000) / 1000;
const PASSIVE = new Set(["pass", "focus"]);

/**
 * R426.1.b/c: a unit holds at most one buff, and choosing one that already
 * has it is legal but does nothing. When the question is "which unit gets
 * the buff" (Pit Rookie), leave those out of the person's list, unless they
 * are all that is left (the buff isn't optional, so something must be named).
 */
function withoutWastedBuffs(state: GameState, moves: Move[]): Move[] {
  const prompt = state.pending?.prompt;
  if (prompt?.kind !== "chooseTargets") return moves;
  const item = state.chain[prompt.chainIndex] as { ability?: { effect?: unknown } } | undefined;
  const buffsThisTarget = JSON.stringify(item?.ability?.effect ?? null).includes(`"op":"buff","targetIndex":${prompt.index}`);
  if (!buffsThisTarget) return moves;
  const wasted = (m: Move): boolean => {
    const a = m.actions[m.actions.length - 1] as { type: string; targets?: string[] } | undefined;
    const id = a?.type === "decide" ? a.targets?.[0] : undefined;
    return id !== undefined && state.permanents[id]?.buffed === true;
  };
  const useful = moves.filter((m) => !wasted(m));
  return useful.some((m) => m.kind === "decide") ? useful : moves;
}

/** A decision the network has to make, which `play` waits for. */
interface NetTurn {
  net: NetBot;
  actor: PlayerId;
  moves: Move[];
}

/**
 * Let the bot (and forced passes) play until the person has a real decision, or until the
 * network has one: a TypeScript bot answers at once, the network through `play`.
 */
function advance(s: Session): NetTurn | null {
  for (let guard = 0; guard < 3000 && s.state.winner === null; guard += 1) {
    const actor = whoActs(s.state);
    const all = legalMoves(s.state, actor);
    if (all.length === 0) break;
    const isHuman = s.humans.includes(actor);
    const moves = isHuman ? withoutWastedBuffs(s.state, all) : all;
    if (isHuman) {
      // A decision with exactly one legal answer isn't a choice: answer it.
      if (moves.length === 1 && moves[0]!.kind === "decide") {
        apply(s, moves[0]!, actor, 1);
        continue;
      }
      // Passes for the person only when passing is the single thing the rules
      // allow (`onlyPassing`): any play, ability or answer in the list stops here.
      if (s.autoPass && onlyPassing(moves)) {
        // An opponent's spell or ability going by unanswered looks like the
        // game skipping you: say what was on the chain, and which Reactions in
        // hand could not be used, so it is still seen.
        const note = autoPassNote(s.state, actor, s.bot === null ? "Opponent" : "Bot");
        if (note !== null) writeLog(s, actor, { who: "game", label: "", text: note, kind: "info", turn: s.state.turn.number, events: [] });
        apply(s, moves[0]!, actor, moves.length);
        continue;
      }
      // Nothing to do but end the turn: do it, and say so in the log.
      const onlyEnding = moves.every((m) => PASSIVE.has(m.kind) || m.kind === "endTurn");
      if (s.autoEnd && onlyEnding) {
        const end = moves.find((m) => m.kind === "endTurn") ?? moves[0]!;
        writeLog(s, actor, { who: "game", label: "", text: "Nothing left to do, so your turn was ended for you.", kind: "info", turn: s.state.turn.number, events: [] });
        apply(s, end, actor, moves.length);
        continue;
      }
      // People may also tap or recycle a specific rune themselves.
      s.moves = [...moves, ...runeMoves(s.state, actor)];
      s.waiting = actor;
      return null;
    }
    if (s.bot instanceof NetBot) return { net: s.bot, actor, moves };
    apply(s, moves[s.bot!.choose(s.state, actor, moves, s.r)] ?? moves[0]!, actor, moves.length);
  }
  s.moves = [];
  s.waiting = null;
  finish(s);
  return null;
}

/**
 * `advance`, waiting for the network's moves. Anything that stops it (the process, a hash
 * the two engines disagree on) stops the game: it is kept in `failure` and said in the log,
 * and every later request on the game fails with it.
 */
async function play(s: Session): Promise<void> {
  try {
    for (let turn = advance(s); turn !== null; turn = advance(s)) {
      const pick = await turn.net.choose(turn.actor, turn.moves);
      apply(s, turn.moves[pick]!, turn.actor, turn.moves.length);
    }
    if (s.bot instanceof NetBot && s.state.winner !== null) {
      await s.bot.settled();
      s.bot.close();
    }
  } catch (e) {
    if (!(s.bot instanceof NetBot)) throw e;
    s.failure = `The network stopped this game: ${(e as Error).message}`;
    s.waiting = null;
    s.moves = [];
    writeLog(s, s.human, { who: "game", label: "", text: s.failure, kind: "info", turn: s.state.turn.number, events: [] });
    if (s.bot instanceof NetBot) s.bot.close();
    throw new Error(s.failure);
  }
}

function finish(s: Session): void {
  if (s.saved || s.state.winner === null) return;
  s.saved = true;
  s.record.winner = s.state.winner === "p1" ? 0 : 1;
  s.record.points = [s.state.players.p1!.points, s.state.players.p2!.points];
  s.record.turns = s.state.turn.number;
  for (const seat of s.humans) {
    writeLog(s, seat, { who: "game", label: "", text: s.state.winner === seat ? "Victory!" : "Defeat.", kind: "end", turn: s.state.turn.number, events: [] });
  }
  if (s.keep) new RunDir("human", s.bot === null ? "llm-vs-llm" : "human").append("games.jsonl", s.record);
}

function live(id: string): Session {
  const s = sessions.get(id);
  if (s === undefined) throw new Error("no such game");
  if (s.failure !== null) throw new Error(s.failure);
  return s;
}

/** The person's move `i`. With the network as the bot, resolves once it has replied. */
export async function act(id: string, i: number, as?: PlayerId): Promise<void> {
  const s = live(id);
  const seat = as ?? s.human;
  if (s.waiting !== seat) throw new Error("not your decision; wait for the opponent");
  const move = s.moves[i];
  if (move === undefined) throw new Error(`no move ${i}`);
  // Nobody else may move while the reply is played, which with the network takes a while.
  const options = s.moves.length;
  s.waiting = null;
  s.moves = [];
  apply(s, move, seat, options);
  await play(s);
}

/**
 * Move several of the person's units to one destination as one action
 * (R144.3). The engine judges it; nothing is offered here that it refuses.
 */
export async function groupMove(id: string, uids: string[], where: string): Promise<void> {
  const s = live(id);
  if (s.waiting !== s.human) throw new Error("not your decision; wait for the opponent");
  if (uids.length === 0) throw new Error("no units");
  const destination =
    where === "base"
      ? ({ kind: "base", player: s.human } as const)
      : (() => {
          const bid = s.state.battlefieldOrder.find((b) => b === where) ?? s.state.battlefieldOrder.find((b) => s.state.cards[b]?.name === where);
          if (bid === undefined) throw new Error(`no battlefield ${where}`);
          return { kind: "battlefield", id: bid } as const;
        })();
  const action: Action = { type: "standardMove", playerId: s.human, cardId: uids[0]!, destination, alsoMove: uids.slice(1) };
  const res = applyAction(s.state, action);
  if (!res.ok) throw new Error(`can't move those together: ${res.reason}`);
  const label = `move ${uids.map((u) => s.state.cards[u]?.name ?? u).join(" + ")} to ${where === "base" ? "base" : (s.state.cards[destination.kind === "battlefield" ? destination.id : ""]?.name ?? where)}`;
  const options = s.moves.length;
  s.waiting = null;
  s.moves = [];
  apply(s, { actions: [action], next: res.state, events: res.events, kind: "move", label, card: uids[0]! }, s.human, options);
  await play(s);
}

export function endSession(id: string): void {
  const s = sessions.get(id);
  if (s?.bot instanceof NetBot) s.bot.close();
  sessions.delete(id);
}

/**
 * Where a move's card is: the exact instance and the zone it's played or used
 * from. Two Pit Rookies — one in hand, one on the board — share a name, so the
 * name alone can't say which one a move belongs to.
 */
function sourceOf(state: GameState, me: PlayerId, m: Move): { uid: string | null; zone: string | null } {
  const a = m.actions[m.actions.length - 1]!;
  const id =
    a.type === "playSpell" || a.type === "playUnitFromHand" || a.type === "hide" || a.type === "standardMove"
      ? a.cardId
      : a.type === "activateAbility"
        ? a.sourceId
        : null;
  if (id === null) return { uid: null, zone: null };
  const p = state.players[me]!;
  if (state.runes[id] !== undefined) return { uid: id, zone: "rune" };
  const zone = state.permanents[id] !== undefined
    ? "board"
    : p.hand.includes(id)
      ? "hand"
      : p.legend === id || (p.addedLegends ?? []).some((l) => l.cardId === id)
        ? "legend"
        : p.champion === id
          ? "champion"
          : everyFacedown(state).some((f) => f.cardId === id)
            ? "facedown"
            : p.trash.includes(id)
              ? "trash"
              : null;
  return { uid: id, zone };
}

/**
 * What a move points at, as instance ids the board can highlight: the units
 * or cards it targets (or moves, or picks in a decision), and the battlefield
 * it goes to.
 */
function targetsOf(state: GameState, m: Move): { targets: string[]; dest: string | null } {
  const a = m.actions[m.actions.length - 1]!;
  const bfName = (loc: { kind: string; id?: string } | undefined) =>
    loc === undefined ? null : loc.kind === "base" ? "base" : (loc.id ?? null);
  switch (a.type) {
    case "playSpell":
    case "activateAbility":
      return { targets: a.targets ?? [], dest: null };
    case "decide":
      return { targets: (a.targets ?? []).filter((t) => state.cards[t] !== undefined), dest: null };
    case "standardMove":
      return { targets: [a.cardId, ...(a.alsoMove ?? [])], dest: bfName(a.destination) };
    case "playUnitFromHand":
      return { targets: [], dest: bfName(a.destination) };
    case "hide":
      return { targets: [], dest: a.battlefieldId };
    default:
      return { targets: [], dest: null };
  }
}

/**
 * "Deal damage split among…" (Alpha Strike) is asked one point at a time by
 * the engine. Find the split in progress so the browser can show one dialog:
 * how many points in total, how many are left, and where the rest went.
 */
function splitInProgress(state: GameState): { source: string; remaining: number; assigned: Record<string, number>; enemies: { id: string; name: string; might: number; damage: number }[] } | null {
  // A spell's effect is a sequence ending in R420.4.a's completion: the split is
  // the first step of what is left.
  const headOf = (effect: unknown): { op?: string; steps?: unknown[]; remaining?: number; assigned?: string[] } | undefined => {
    let head = effect as { op?: string; steps?: unknown[]; remaining?: number; assigned?: string[] } | undefined;
    while (head?.op === "seq" && head.steps?.[0] !== undefined) head = head.steps[0] as typeof head;
    return head;
  };
  const task = state.tasks.find(
    (t) => (t as { kind: string }).kind === "resumeEffect" && headOf((t as { effect?: unknown }).effect)?.op === "splitDamageRest",
  ) as { effect: unknown; context: { sourceId: string } } | undefined;
  if (task === undefined || state.pending?.prompt.kind !== "chooseFromRevealed") return null;
  const split = headOf(task.effect) as { remaining: number; assigned: string[] };
  const assigned: Record<string, number> = {};
  for (const id of split.assigned) assigned[id] = (assigned[id] ?? 0) + 1;
  const legal = (state.pending.prompt as { legal: string[] }).legal;
  return {
    source: state.cards[task.context.sourceId]?.name ?? "",
    remaining: split.remaining,
    assigned,
    enemies: legal.map((id) => ({ id, name: state.cards[id]?.name ?? id, might: mightOf(state, id), damage: state.permanents[id]?.damage ?? 0 })),
  };
}

/** The network's advice for one move list (`NetBot.advise`): each move's probability, and its win estimate. */
interface Coach {
  moves: Move[];
  p: (number | null)[];
  win: number;
}

/** Advice asked once a decision, kept with the move list it is about (a new decision is a new list). */
const coaching = new WeakMap<Move[], Coach | null>();

/**
 * `view`, its coach the network when the bot is one: what the network would play from this seat
 * (the policy over the seat's moves, the same observation it plays from) and its estimate that the
 * seat wins. Against a TypeScript bot, or when the network cannot answer, the coach is the value
 * model as before.
 */
export async function viewWithCoach(id: string, withHints: boolean, as?: PlayerId, since?: number) {
  const s = sessions.get(id);
  if (s === undefined || !withHints || !(s.bot instanceof NetBot)) return view(id, withHints, as, since);
  const me = as !== undefined && s.humans.includes(as) ? as : s.human;
  const moves = s.waiting === me ? s.moves : [];
  if (moves.length > 0 && s.failure === null && !coaching.has(moves)) {
    try {
      coaching.set(moves, { moves, ...(await s.bot.advise(me, moves)) });
    } catch (e) {
      console.error(`net coach: ${(e as Error).message}`);
      coaching.set(moves, null);
    }
  }
  return view(id, withHints, as, since, coaching.get(moves) ?? undefined);
}

/**
 * What the seat `as` sees. `since`: the last step number the browser has drawn; the steps
 * after it come back in `steps` (oldest first) so it can replay them. Without it, none do.
 */
export function view(id: string, withHints: boolean, as?: PlayerId, since?: number, coach?: Coach) {
  const s = sessions.get(id);
  if (s === undefined) throw new Error("no such game");
  const me = as !== undefined && s.humans.includes(as) ? as : s.human;
  // Only the seat being asked sees the moves; the other is waiting.
  const mine = s.waiting === me ? s.moves : [];
  // The network's advice when it was asked about this very list (`viewWithCoach`), else the value model's
  // estimate after each move.
  const net = withHints && coach !== undefined && coach.moves === mine ? coach : undefined;
  const hints: (number | null)[] | null = !withHints ? null : net ? net.p : mine.map((m) => value(model, settle(m.next), me));
  let best = -1;
  hints?.forEach((h, i) => {
    if (h !== null && (best < 0 || h > hints[best]!)) best = i;
  });
  return {
    id: s.id,
    seed: s.seed,
    human: me,
    twoHumans: s.bot === null,
    waitingFor: s.waiting,
    /** Why a game against the network stopped, or null. */
    error: s.failure,
    winner: s.state.winner,
    prompt: s.state.pending?.player === me ? s.state.pending.prompt.kind : null,
    board: boardFor(s, me),
    stepSeq: s.stepSeq,
    steps: since === undefined ? [] : (s.steps[me] ?? []).filter((st) => st.seq > since),
    split: splitInProgress(s.state),
    winChance: net ? net.win : value(model, s.state, me),
    /** Who the coach is: the network the bot plays with, or the TypeScript value model. */
    coach: net ? "network" : "value model",
    moves: mine.map((m, i) => ({
      i,
      label: m.label,
      kind: m.kind,
      card: m.card ?? null,
      ...sourceOf(s.state, me, m),
      ...targetsOf(s.state, m),
      hint: hints ? hints[i] : null,
      best: i === best,
    })),
    log: logOf(s, me).slice(-80),
  };
}

/** The decision waiting on the person, with the moves `act` takes an index into (tests). */
export function decisionOf(id: string): { state: GameState; actor: PlayerId; moves: Move[] } | null {
  const s = sessions.get(id);
  return s === undefined || s.waiting === null ? null : { state: s.state, actor: s.waiting, moves: s.moves };
}

/** What the network's mirror of a game has checked: moves sent, hashes agreed, lists that differed. */
export function netStatus(id: string): { sent: number; checked: number; listsDiffered: number; steps: number; winner: PlayerId | null; failure: string | null } | undefined {
  const s = sessions.get(id);
  if (s === undefined || !(s.bot instanceof NetBot)) return undefined;
  return { sent: s.bot.sent, checked: s.bot.checked, listsDiffered: s.bot.listsDiffered, steps: s.record.steps, winner: s.state.winner, failure: s.failure };
}

/** How a game stands, for the Match layer: who won (if anyone yet) and the score. */
export function sessionResult(id: string): { winner: PlayerId | null; points: [number, number]; turn: number } | undefined {
  const s = sessions.get(id);
  if (s === undefined) return undefined;
  return { winner: s.state.winner, points: [s.state.players.p1!.points, s.state.players.p2!.points], turn: s.state.turn.number };
}

/** Debug: what every live game looks like right now (for diagnosing "why can't I play X"). */
export function debugSessions() {
  return [...sessions.values()].map((s) => {
    const p = s.state.players[s.human]!;
    return {
      id: s.id,
      human: s.human,
      turn: s.state.turn,
      chain: s.state.chain.length,
      showdown: s.state.showdown !== null,
      pending: s.state.pending?.prompt.kind ?? null,
      priority: s.state.priority,
      hand: p.hand.map((id) => s.state.cards[id]?.name ?? id),
      runes: p.runes.map((id) => `${s.state.runes[id]?.domain}${s.state.runes[id]?.exhausted ? "(tapped)" : ""}`),
      pool: p.runePool,
      moves: s.moves.map((m) => m.label),
      net: netStatus(s.id) ?? null,
    };
  });
}
