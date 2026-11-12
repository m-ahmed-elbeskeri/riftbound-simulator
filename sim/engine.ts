/**
 * The one place the simulator reaches into the vendored rules engine
 * (`engine/`, nwc232/RiftboundPlayer, MIT). Everything else imports from here,
 * so an engine upgrade only has to be reconciled in one file.
 */
export { applyAction } from "../engine/src/actions.js";
export type { Action, ActionResult } from "../engine/src/actions.js";
export { candidates, legalActions } from "../engine/src/legal.js";
export { BANNED_CARDS, startGame, validateDeck, copies } from "../engine/src/deck.js";
export type { Deck, GameSetup, DeckError } from "../engine/src/deck.js";
export { basicRune } from "../engine/src/builders.js";
export { DECK_LISTS } from "../engine/src/decks/index.js";
export type { DeckList } from "../engine/src/decks/index.js";
export { modeFor } from "../engine/src/modes-of-play.js";
export { viewOf } from "../engine/src/view.js";
export { renderEvent } from "../engine/src/event-text.js";
export { victoryScore } from "../engine/src/scoring.js";
export { abilitiesOf, controllerOf, isUnit, keywordsOf, mightOf } from "../engine/src/layers.js";
export { totalCostOf } from "../engine/src/costing.js";
// Gravity Field's answers to "pay to move it there?" (R204.4.c), for move labels.
export { PAY_MOVE_TAX } from "../engine/src/abilities.js";
// A declined target slot, for the move list's bound on a play's variants (`sim/moves.ts`).
export { NO_TARGET } from "../engine/src/decisions.js";
// Every card in every Facedown Zone, a second one hidden at a battlefield
// (Bushwhack Trap) included.
export { everyFacedown, facedownCardsAt } from "../engine/src/hidden.js";
export type { GameEvent } from "../engine/src/events.js";
export {
  DOMAINS,
  SEATS,
  // Every legend in a Legend Zone, one Neeko, Blending In added included.
  legendsOf,
  opponentsOf,
  seatOf,
} from "../engine/src/state.js";
export type {
  CardId,
  CardInstance,
  Cost,
  Domain,
  GameState,
  Keyword,
  PlayerId,
} from "../engine/src/state.js";
