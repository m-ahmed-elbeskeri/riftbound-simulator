import { applyAction, controllerOf, isUnit, keywordsOf, mightOf, renderEvent, startGame } from "../engine.js";
import type { GameEvent, GameState, PlayerId } from "../engine.js";
import type { GameRecord } from "../game.js";
import { baseId, copyNumber } from "../moves.js";
import { duelSetup } from "../setup.js";

/**
 * A game turned into snapshots the browser can draw: one frame per decision,
 * each with the board after it, the decision's label and the engine's own
 * event text. Everything is visible (a spectator's "god view") — the point is
 * to see what the agents did and why, including what was in hand.
 */
export interface UnitView {
  id: string;
  token?: boolean;
  /** Card id without seat/copy stamps — what moves refer to. */
  base: string;
  name: string;
  /** Its number among same-named permanents, when there is more than one. */
  dup?: number;
  might: number;
  damage: number;
  exhausted: boolean;
  owner: PlayerId;
  type: string;
  keywords: string[];
  /** Printed rules text and cost, for the hover card. */
  text: string;
  cost: string;
  printedMight: number | null;
  /** Keywords printed on the card, so the table can show only the granted ones. */
  printedKeywords: string[];
  attachedTo?: string;
  buffed?: boolean;
  stunned?: boolean;
  /** A gear that Lady of Clockwork has made a unit: it has a Might and fights. */
  unitGear?: boolean;
}

/** Just enough of a card to draw it and explain it on hover. */
export interface CardFace {
  /** Card id without seat/copy stamps — what moves refer to. */
  base: string;
  name: string;
  type: string;
  cost: string;
  might: number | null;
  keywords: string[];
  text: string;
}

export interface PlayerView {
  id: PlayerId;
  deckName: string;
  points: number;
  xp: number;
  /** Null entries are cards the viewer isn't allowed to see. */
  hand: ({ id: string; seen?: boolean; name: string; cost: string; type: string; base: string; text: string; might: number | null; keywords: string[]; speed: CardSpeed; ambush?: true } | null)[];
  deck: number;
  trash: number;
  runes: { id: string; domain: string; exhausted: boolean }[];
  pool: string;
  legend: string;
  legendText: string;
  legendBase: string;
  legendExhausted: boolean;
  /** R107.4.d.1 (2026-10-09): legends an effect added beside the Champion Legend (Neeko, Blending In). */
  addedLegends: { name: string; text: string; base: string; exhausted: boolean }[];
  champion: string | null;
  championCard: CardFace | null;
  base: UnitView[];
  runeDeck: number;
  /** Public: the trash, oldest first. */
  trashCards: CardFace[];
  /** What's left in the main deck, sorted by name — null where the viewer may not know. */
  deckRemaining: CardFace[] | null;
  poolDetail: { energy: number; power: Record<string, number>; universal: number };
}

export interface BoardView {
  turn: number;
  phase: string;
  active: PlayerId;
  victory: number;
  players: PlayerView[];
  battlefields: {
    id: string;
    name: string;
    text: string;
    controller: PlayerId | null;
    contestedBy: PlayerId | null;
    units: UnitView[];
    facedown: PlayerId | null;
    /** The facedown card itself, when the viewer is allowed to know it. */
    facedownCard: (CardFace & { id: string }) | null;
    /**
     * Cards hidden beside the first (Bushwhack Trap: "that player may hide an
     * additional card here"), one entry each, `null` where the viewer may not
     * know it. Empty for every other battlefield.
     */
    facedownExtra: ((CardFace & { id: string }) | null)[];
  }[];
  chain: { name: string; controller: string; kind: string; text: string; targets: string[]; extra: boolean; repeats: number }[];
  /** Who may act while the chain is up (R338). */
  priority: PlayerId | null;
  showdown: { at: string; attacker: PlayerId; focus: PlayerId } | null;
  winner: PlayerId | null;
}

export interface Frame {
  i: number;
  mover: PlayerId | null;
  label: string;
  kind: string;
  options: number;
  /** p1's estimated win chance after this move (from the mover's estimate). */
  p1Win: number | null;
  swing: number | null;
  events: string[];
  board: BoardView;
}

/**
 * One letter per domain, the same as the rune line: Calm and Chaos both start
 * with C, so Calm is "C", Order "O", and the rest lower case ("c" Chaos).
 */
export function domainLetter(domain: string): string {
  return domain === "calm" ? "C" : domain === "order" ? "O" : domain[0]!;
}

/**
 * When a card in hand can be played (R806, R813), read from its keywords as
 * the engine sees them, grants included ([Quick-Draw] gives a gear
 * [Reaction]; Jax, Unmatched grants keywords in hand):
 *   "reaction"  whenever its player has priority, the chain and the other
 *               player's turn included
 *   "action"    in its player's own main phase, and in any showdown
 *   "main"      only in its player's own main phase, with no showdown and an
 *               empty chain: a spell like Onslaught must be cast before the
 *               move that opens the fight
 * `ambush`: a unit that may also be played as a Reaction to a battlefield
 * where its player has units (R822.1.b).
 */
export type CardSpeed = "main" | "action" | "reaction";

function speedOf(state: GameState, id: string): { speed: CardSpeed; ambush?: true } {
  const keywords = keywordsOf(state, id);
  const speed: CardSpeed = keywords.includes("reaction") ? "reaction" : keywords.includes("action") ? "action" : "main";
  return speed !== "reaction" && keywords.includes("ambush") ? { speed, ambush: true } : { speed };
}

function costText(c: { energy: number; power: Partial<Record<string, number>>; anyPower: number }): string {
  const p = Object.entries(c.power)
    .filter(([, n]) => (n ?? 0) > 0)
    .map(([d, n]) => `${n}${domainLetter(d)}`)
    .join("");
  return `${c.energy}${p ? ` ${p}` : ""}${c.anyPower ? ` ${c.anyPower}A` : ""}`;
}

function face(state: GameState, id: string): CardFace {
  const c = state.cards[id];
  return {
    base: baseId(id),
    name: c?.name ?? id,
    type: c?.type ?? "?",
    cost: c ? costText(c.cost) : "",
    might: c?.might ?? null,
    keywords: (c?.keywords ?? []).filter((k) => k !== "action" && k !== "reaction"),
    text: c?.text ?? "",
  };
}

/**
 * Two copies of a unit on the board are numbered in move labels ("Rengar #2",
 * see `copyNumber` in moves.ts); the board shows the same number so a player
 * can tell which is which.
 */
function dupOf(state: GameState, id: string): { dup?: number } {
  const dup = copyNumber(state, id);
  return dup !== undefined ? { dup } : {};
}

function unit(state: GameState, id: string): UnitView {
  const perm = state.permanents[id]!;
  const card = state.cards[id];
  const u: UnitView = {
    id,
    token: card?.isToken === true,
    base: baseId(id),
    name: card?.name ?? id,
    ...dupOf(state, id),
    might: isUnit(state, id) ? mightOf(state, id) : 0,
    damage: perm.damage,
    exhausted: perm.exhausted,
    owner: controllerOf(state, perm.cardId),
    type: card?.type ?? "?",
    keywords: keywordsOf(state, id).filter((k) => k !== "action" && k !== "reaction"),
    text: card?.text ?? "",
    cost: card ? costText(card.cost) : "",
    printedMight: card?.might ?? null,
    printedKeywords: card?.keywords ?? [],
  };
  if (perm.attachedTo !== undefined) u.attachedTo = perm.attachedTo;
  if (card?.type === "gear" && isUnit(state, id)) u.unitGear = true;
  if (perm.buffed) u.buffed = true;
  if (perm.stunned) u.stunned = true;
  return u;
}

export function boardView(state: GameState, deckNames: string[], hideHandOf?: PlayerId, known?: ReadonlySet<string>): BoardView {
  // Scuttle Crab, "You can look at their facedown cards this turn": the one looking (the player whose cards are not
  // hidden) sees the other's facedown cards while the permission lasts, as the engine's own view does (`viewOf`).
  const viewer = hideHandOf === undefined ? undefined : (Object.keys(state.players) as PlayerId[]).find((id) => id !== hideHandOf);
  const mayLook =
    viewer !== undefined &&
    state.modifiers.some((modifier) => modifier.targetId === viewer && modifier.modification.op === "seeFacedown");
  const players = state.turnOrder.map((pid, i): PlayerView => {
    const p = state.players[pid]!;
    const pool = p.runePool.buckets.reduce(
      (acc, b) => {
        acc.e += b.energy;
        // Spent power stays in the bucket as a 0; it is not worth showing.
        for (const [d, n] of Object.entries(b.power)) if (n > 0) acc.p += `${n}${domainLetter(d)}`;
        acc.u += b.universalPower;
        return acc;
      },
      { e: 0, p: "", u: 0 },
    );
    return {
      id: pid,
      deckName: deckNames[i] ?? pid,
      points: p.points,
      xp: p.xp,
      hand: p.hand.map((id) => {
        const seenBefore = known?.has(id) === true;
        if (pid === hideHandOf && !state.revealed.includes(id) && !seenBefore) return null;
        const c = state.cards[id];
        return {
          id,
          /** Seen through a reveal earlier and still in that hand. */
          seen: pid === hideHandOf,
          name: c?.name ?? id,
          cost: c ? costText(c.cost) : "",
          type: c?.type ?? "?",
          base: baseId(id),
          text: c?.text ?? "",
          might: c?.might ?? null,
          keywords: c?.keywords ?? [],
          ...speedOf(state, id),
        };
      }),
      deck: p.mainDeck.length,
      trash: p.trash.length,
      runes: p.runes.map((id) => ({ id, domain: state.runes[id]?.domain ?? "?", exhausted: state.runes[id]?.exhausted ?? false })),
      pool: `${pool.e}${pool.p ? ` ${pool.p}` : ""}${pool.u ? ` ${pool.u}A` : ""}`,
      legend: p.legend ? (state.cards[p.legend]?.name ?? p.legend) : "",
      legendText: p.legend ? (state.cards[p.legend]?.text ?? "") : "",
      legendBase: p.legend ? baseId(p.legend) : "",
      legendExhausted: p.legendExhausted === true,
      addedLegends: (p.addedLegends ?? []).map((l) => ({
        name: state.cards[l.cardId]?.name ?? l.cardId,
        text: state.cards[l.cardId]?.text ?? "",
        base: baseId(l.cardId),
        exhausted: l.exhausted,
      })),
      champion: p.champion ? (state.cards[p.champion]?.name ?? null) : null,
      championCard: p.champion ? face(state, p.champion) : null,
      runeDeck: p.runeDeck.length,
      trashCards: p.trash.map((id) => face(state, id)),
      deckRemaining: pid === hideHandOf ? null : p.mainDeck.map((id) => face(state, id)).sort((a, b) => a.name.localeCompare(b.name)),
      poolDetail: p.runePool.buckets.reduce(
        (acc, bkt) => {
          acc.energy += bkt.energy;
          for (const [d, n] of Object.entries(bkt.power)) acc.power[d] = (acc.power[d] ?? 0) + (n ?? 0);
          acc.universal += bkt.universalPower;
          return acc;
        },
        { energy: 0, power: {} as Record<string, number>, universal: 0 },
      ),
      base: Object.entries(state.permanents)
        .filter(([, perm]) => perm.location.kind === "base" && controllerOf(state, perm.cardId) === pid)
        .map(([id]) => unit(state, id)),
    };
  });
  const battlefields = state.battlefieldOrder.map((bid) => {
    const bf = state.battlefields[bid]!;
    const plain = state.cards[bid]?.name ?? bid;
    // Both players may bring the same battlefield: then say whose, as the
    // move labels do, or the two are impossible to tell apart.
    const twin = state.battlefieldOrder.some((other) => other !== bid && state.cards[other]?.name === plain);
    return {
      id: bid,
      name: twin ? `${plain} (${bf.owner ?? bid.split("-")[0]})` : plain,
      text: state.cards[bid]?.text ?? "",
      controller: bf.controller,
      contestedBy: bf.contestedBy,
      units: Object.entries(state.permanents)
        .filter(([, perm]) => perm.location.kind === "battlefield" && perm.location.id === bid)
        .map(([id]) => unit(state, id)),
      facedown: state.facedown[bid]?.controller ?? null,
      facedownCard:
        state.facedown[bid] !== undefined && (state.facedown[bid]!.controller !== hideHandOf || mayLook)
          ? { ...face(state, state.facedown[bid]!.cardId), id: state.facedown[bid]!.cardId }
          : null,
      facedownExtra: (state.facedownExtra?.[bid] ?? []).map((entry) =>
        entry.controller !== hideHandOf || mayLook ? { ...face(state, entry.cardId), id: entry.cardId } : null,
      ),
    };
  });
  return {
    turn: state.turn.number,
    phase: state.turn.phase,
    active: state.turn.player,
    victory: 8 + (state.victoryScoreBonus ?? 0),
    players,
    battlefields,
    chain: state.chain.map((item) => {
      const id = item.kind === "spell" ? item.cardId : (item as { sourceId: string }).sourceId;
      // Pack of Wonders can be waiting with a facedown card chosen: R421.4 reveals
      // it only as it resolves, so the person it is hidden from reads no name.
      const concealed = (t: string): boolean =>
        [state.facedown, ...Object.values(state.facedownExtra ?? {})].some((zone) =>
          Object.values(zone).some((entry) => entry.cardId === t && entry.controller === hideHandOf),
        );
      const targets = ((item as { targets?: string[] }).targets ?? []).map((t) => (concealed(t) ? "a facedown card" : (state.cards[t]?.name ?? t)));
      // Whether the optional additional cost was paid (Rampage's +2) and how many
      // [Repeat]s: a player answering the spell needs both to judge it.
      const paid = item as { paidAdditionalCost?: true; repeats?: number };
      return { name: state.cards[id]?.name ?? id, controller: item.controller, kind: item.kind, text: state.cards[id]?.text ?? "", targets, extra: paid.paidAdditionalCost === true, repeats: paid.repeats ?? 0 };
    }),
    priority: state.priority,
    showdown: state.showdown
      ? { at: state.cards[state.showdown.battlefieldId]?.name ?? "", attacker: state.showdown.attacker, focus: state.showdown.focus }
      : null,
    winner: state.winner,
  };
}

export function eventLinesOf(events: GameEvent[], state: GameState): string[] {
  return events
    .filter((e) => e.type !== "phaseBegan")
    .map((e) => renderEvent(e, state.cards).trim().replace(/\s*\u2014\s*/g, ": "))
    .filter(Boolean);
}

/** Replay a full game record into frames. Needs `moves` (keep: "full"). */
export function framesOf(rec: GameRecord): Frame[] {
  const started = startGame({ ...duelSetup(rec.decks[0], rec.decks[1], rec.seed, rec.battlefields), allowBanned: true });
  if (!started.ok) throw new Error(`setup failed: ${JSON.stringify(started.errors)}`);
  const names = [rec.decks[0].name, rec.decks[1].name];
  let state = started.state;
  const frames: Frame[] = [
    { i: 0, mover: null, label: "setup", kind: "setup", options: 0, p1Win: 0.5, swing: null, events: [], board: boardView(state, names) },
  ];
  let at = 0;
  let lastP1: number | null = 0.5;
  rec.moves.forEach((m, k) => {
    const events: GameEvent[] = [];
    for (let j = 0; j < m.n && at < rec.actions.length; j += 1) {
      const res = applyAction(state, rec.actions[at]!);
      at += 1;
      if (!res.ok) throw new Error(`replay diverged at move ${k}: ${res.reason}`);
      state = res.state;
      events.push(...res.events);
    }
    if (m.v1 !== undefined) lastP1 = m.p === 0 ? m.v1 : 1 - m.v1;
    if (state.winner !== null) lastP1 = state.winner === "p1" ? 1 : 0;
    frames.push({
      i: k + 1,
      mover: m.p === 0 ? "p1" : "p2",
      label: m.label,
      kind: m.kind,
      options: m.options,
      p1Win: lastP1,
      swing: m.v0 !== undefined && m.v1 !== undefined ? m.v1 - m.v0 : null,
      events: eventLinesOf(events, state),
      board: boardView(state, names),
    });
  });
  return frames;
}
