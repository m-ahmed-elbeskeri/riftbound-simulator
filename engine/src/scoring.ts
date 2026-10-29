import { cannotScore } from "./restrictions.js";
import { everyFacedown, revealFacedown } from "./hidden.js";
import type { GameEvent, Progress } from "./events.js";
import type { CardId, GameState, PlayerId } from "./state.js";
import { opponentsOf, seatOf } from "./state.js";
import { modeById } from "./modes-of-play.js";

/** R194.3 — 8 by default. Modes of play and card effects can change it. */
/**
 * R483.3 — "The point total a player or team must reach to win", which every
 * mode defines for itself. Every sanctioned mode without teams says 8; R489's
 * Magma Chamber says 11, which is why this is asked of the game rather than
 * written down once.
 */
export function victoryScore(state: GameState): number {
  return modeById(state.mode).victoryScore + (state.victoryScoreBonus ?? 0) + boardVictoryScoreBonus(state);
}

/**
 * Aspirant's Climb — "Increase the points needed to win the game by 1." A
 * battlefield's own static rule, so it holds while that battlefield is on the
 * board, whoever controls it (it names no "you", R190.6.b).
 */
function boardVictoryScoreBonus(state: GameState): number {
  let bonus = 0;
  for (const battlefieldId of state.battlefieldOrder) {
    for (const ability of state.cards[battlefieldId]?.abilities ?? []) {
      if (ability.kind === "passive" && ability.modification.op === "victoryScoreBonus") {
        bonus += ability.modification.amount;
      }
    }
  }
  return bonus;
}

export type ScoreMethod = "conquer" | "hold";

/**
 * R468–471. A player scores at most once per battlefield per turn (R470).
 *
 * R471.1.b adds a restriction that applies to Conquer only: within 1 point of
 * the Victory Score, conquering gains the final point only if that player has
 * scored *every* battlefield this turn — otherwise they draw instead. Points
 * from other sources, including Hold, are explicitly exempt (R471.1.a.1).
 */
export function score(
  state: GameState,
  playerId: PlayerId,
  battlefieldId: CardId,
  method: ScoreMethod,
  /** Conquered while it had no controller (Yone, Blademaster); noted on the event. */
  uncontrolled?: true,
): Progress {
  // Perched Grimwyrm — "a battlefield you conquered this turn". Conquering is
  // the control change, not the point (R470), so it is noted whether or not a
  // point follows. Cleared with the other per-turn tallies as a turn opens.
  if (method === "conquer") {
    state = {
      ...state,
      triggeredThisTurn: { ...state.triggeredThisTurn, [`conquered:${playerId}:${battlefieldId}`]: 1 },
    };
  }
  const player = seatOf(state, playerId);

  if (player.scoredThisTurn.includes(battlefieldId)) {
    return { state, events: [] };
  }

  // Tianna Crownguard — "opponents can't score points"; Forgotten Monument —
  // "players can't score here until their third turn". R470's scoring is the
  // consequence of holding, so a forbidden score is a hold that pays nothing
  // rather than a hold that does not happen.
  if (cannotScore(state, playerId, battlefieldId)) {
    return { state, events: [] };
  }

  const scoredThisTurn = [...player.scoredThisTurn, battlefieldId];
  const events: GameEvent[] = [
    { type: "battlefieldScored", playerId, battlefieldId, method, ...(uncontrolled === true ? { uncontrolled } : {}) },
  ];

  const withinOneOfVictory = player.points >= victoryScore(state) - 1;
  const scoredEverything = state.battlefieldOrder.every((id) =>
    scoredThisTurn.includes(id),
  );

  // The final-point restriction: conquer can't close out the game unless you
  // hold the whole board this turn.
  // Otterpus — "If a player would score 1 point from conquering or holding
  // during their first or second turn, they draw 1 instead." The same
  // replacement of the point by a draw, for a different reason: the
  // battlefield is still scored (R470), only the point becomes a card.
  const ownTurn =
    state.turn.player === playerId
      ? Math.floor((state.turn.number - 1 - state.turnOrder.indexOf(playerId)) / state.turnOrder.length) + 1
      : Infinity;
  const earlyDraw = Object.values(state.permanents).some((permanent) =>
    (state.cards[permanent.cardId]?.abilities ?? []).some(
      (ability) =>
        ability.kind === "passive" &&
        ability.modification.op === "earlyScoreDraws" &&
        ownTurn <= ability.modification.throughTurn,
    ),
  );
  if (earlyDraw || (method === "conquer" && withinOneOfVictory && !scoredEverything)) {
    const [drawnId, ...restOfDeck] = player.mainDeck;
    const drew = drawnId !== undefined;
    if (drew) {
      events.push({ type: "cardDrawn", playerId, cardId: drawnId });
    }
    return {
      state: {
        ...state,
        players: {
          ...state.players,
          [playerId]: {
            ...player,
            scoredThisTurn,
            ...(drew ? { mainDeck: restOfDeck, hand: [...player.hand, drawnId] } : {}),
          },
        },
      },
      events,
    };
  }

  events.push({ type: "pointGained", playerId, points: player.points + 1 });

  // Needlessly Large Yordle — "for each point you scored from holding this turn".
  const tally = `holdPoints:${playerId}`;
  return {
    state: {
      ...state,
      players: {
        ...state.players,
        [playerId]: { ...player, points: player.points + 1, scoredThisTurn },
      },
      ...(method === "hold"
        ? { triggeredThisTurn: { ...state.triggeredThisTurn, [tally]: (state.triggeredThisTurn[tally] ?? 0) + 1 } }
        : {}),
    },
    events,
  };
}

/**
 * R194.2 / R323.1 — checked during a cleanup: at or past the Victory Score, and
 * strictly ahead of every opponent.
 */
export function checkForWinner(state: GameState): Progress {
  if (state.winner !== null) {
    return { state, events: [] };
  }

  for (const playerId of state.turnOrder) {
    const points = seatOf(state, playerId).points;
    // R194.2 — "more points than any other player". With one opponent that is
    // a comparison; with three it is a maximum, and a tie at the top wins for
    // nobody.
    const best = Math.max(
      ...opponentsOf(state, playerId).map((id) => seatOf(state, id).points),
    );

    if (points >= victoryScore(state) && points > best) {
      const shown = revealEveryFacedown(state);
      return {
        // R194.2 — setting the winner is the whole of this. Stopping the
        // game is `runTasks` and `awaitDecisions`' business: clearing state
        // here looked like a fix and was not one, because the triggers the
        // winning score itself raised are collected *after* this returns and
        // put a decision straight back.
        //
        // R421.4's other clause is the exception — "or if the game ends, its
        // owner reveals it to all players" — so what is still hidden comes up
        // here, where the game ending is known.
        state: { ...shown.state, winner: playerId },
        events: [{ type: "gameWon", playerId, points }, ...shown.events],
      };
    }
  }

  return { state, events: [] };
}

/** R315.2.b — the turn player Holds every battlefield they control. */
export function holdControlledBattlefields(
  state: GameState,
  playerId: PlayerId,
): Progress {
  let current = state;
  const events: GameEvent[] = [];

  for (const battlefieldId of state.battlefieldOrder) {
    if (current.battlefields[battlefieldId]?.controller !== playerId) continue;
    const held = score(current, playerId, battlefieldId, "hold");
    current = held.state;
    events.push(...held.events);
  }

  return { state: current, events };
}

/**
 * R421.4's second clause — "or if the game ends, its owner reveals it to all
 * players". The one moment Noxus Saboteur's "can't be revealed here" has a
 * visible effect in the current pool: every other reveal it could stop is of
 * a card already on its way to a public zone.
 */
function revealEveryFacedown(state: GameState): Progress {
  let current = state;
  const events: GameEvent[] = [];

  for (const entry of everyFacedown(state)) {
    const shown = revealFacedown(
      current,
      entry.cardId,
      entry.battlefieldId,
      entry.controller,
    );
    current = shown.state;
    events.push(...shown.events);
  }

  return { state: current, events };
}
