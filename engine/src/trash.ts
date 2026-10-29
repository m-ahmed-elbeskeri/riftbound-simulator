import { controllerOf } from "./layers.js";
import type { GameEvent } from "./events.js";
import type { CardId, GameState, PlayerId, PlayerState } from "./state.js";

/**
 * Endless Riches — "If a card would go to your trash from anywhere other than
 * your Main Deck, banish it instead." A replacement effect (R367) on the move
 * into a trash, active while a permanent its owner controls prints it.
 */
export function banishesInsteadOfTrash(state: GameState, playerId: PlayerId): boolean {
  return Object.values(state.permanents).some(
    (permanent) =>
      controllerOf(state, permanent.cardId) === playerId &&
      (state.cards[permanent.cardId]?.abilities ?? []).some(
        (ability) => ability.kind === "passive" && ability.modification.op === "trashToBanishment",
      ),
  );
}

/**
 * Where `cardIds` land when they go to `player`'s trash from anywhere but
 * their Main Deck (a discard, a death, a spell leaving the chain): the trash,
 * or Banishment while Endless Riches says so. Spread into the player's seat in
 * place of a bare `trash: [...player.trash, ...cardIds]`. Moves out of the
 * Main Deck (Burn, "put it in your trash") do not come through here.
 */
export function intoTrash(
  state: GameState,
  player: PlayerState,
  cardIds: readonly CardId[],
): Pick<PlayerState, "trash" | "banished"> {
  if (cardIds.length > 0 && banishesInsteadOfTrash(state, player.id)) {
    return { trash: player.trash, banished: [...player.banished, ...cardIds] };
  }
  return { trash: [...player.trash, ...cardIds], banished: player.banished };
}

/**
 * The other half of `intoTrash`: the events of the move it replaced. While
 * Endless Riches has a card banished instead, that is a banish like any other
 * (R427), so "when you banish a card" (Master of Shadows) sees it. Empty when
 * the cards went to the trash after all. Ask it of the same state `intoTrash`
 * was asked of.
 */
export function banishedInsteadOfTrash(state: GameState, playerId: PlayerId, cardIds: readonly CardId[]): GameEvent[] {
  if (cardIds.length === 0 || !banishesInsteadOfTrash(state, playerId)) return [];
  return cardIds.map((cardId) => ({ type: "banished" as const, playerId, cardId }));
}
