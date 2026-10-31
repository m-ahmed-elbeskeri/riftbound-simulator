//! Port of `engine/src/trash.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

use crate::layers::controller_of;

/// Endless Riches — "If a card would go to your trash from anywhere other than
/// your Main Deck, banish it instead." A replacement effect (R367) on the move
/// into a trash, active while a permanent its owner controls prints it.
///
/// TypeScript: `engine/src/trash.ts:10` (`banishesInsteadOfTrash`).
pub fn banishes_instead_of_trash(state: &GameState, player_id: &PlayerId) -> bool {
    state.permanents.values().any(|permanent| {
        controller_of(state, &permanent.card_id) == *player_id
            && state.cards.get(&permanent.card_id).is_some_and(|card| {
                card.abilities.iter().any(|ability| {
                    matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::TrashToBanishment { .. }))
                })
            })
    })
}

/// Where `cardIds` land when they go to `player`'s trash from anywhere but
/// their Main Deck (a discard, a death, a spell leaving the chain): the trash,
/// or Banishment while Endless Riches says so. Spread into the player's seat in
/// place of a bare `trash: [...player.trash, ...cardIds]`. Moves out of the
/// Main Deck (Burn, "put it in your trash") do not come through here.
///
/// TypeScript: `engine/src/trash.ts:27` (`intoTrash`).
pub fn into_trash(state: &GameState, player: &PlayerState, card_ids: &[Str]) -> IntoTrashResult {
    if !card_ids.is_empty() && banishes_instead_of_trash(state, &player.id) {
        let mut banished = player.banished.clone();
        banished.extend(card_ids.iter().cloned());
        return IntoTrashResult { trash: player.trash.to_vec(), banished: banished.to_vec() };
    }
    let mut trash = player.trash.clone();
    trash.extend(card_ids.iter().cloned());
    IntoTrashResult { trash: trash.to_vec(), banished: player.banished.to_vec() }
}

/// The other half of `intoTrash`: the events of the move it replaced. While
/// Endless Riches has a card banished instead, that is a banish like any other
/// (R427), so "when you banish a card" (Master of Shadows) sees it. Empty when
/// the cards went to the trash after all. Ask it of the same state `intoTrash`
/// was asked of.
///
/// TypeScript: `engine/src/trash.ts:45` (`banishedInsteadOfTrash`).
pub fn banished_instead_of_trash(state: &GameState, player_id: &PlayerId, card_ids: &[Str]) -> Vec<GameEvent> {
    if card_ids.is_empty() || !banishes_instead_of_trash(state, player_id) {
        return Vec::new();
    }
    card_ids.iter().map(|card_id| GameEvent::Banished { player_id: *player_id, card_id: card_id.clone() }).collect()
}
