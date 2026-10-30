//! Port of `engine/src/trash.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Endless Riches — "If a card would go to your trash from anywhere other than
/// your Main Deck, banish it instead." A replacement effect (R367) on the move
/// into a trash, active while a permanent its owner controls prints it.
///
/// TypeScript: `engine/src/trash.ts:10` (`banishesInsteadOfTrash`).
pub fn banishes_instead_of_trash(state: &GameState, player_id: &PlayerId) -> bool {
    todo!("port engine/src/trash.ts:10 banishesInsteadOfTrash")
}

/// Where `cardIds` land when they go to `player`'s trash from anywhere but
/// their Main Deck (a discard, a death, a spell leaving the chain): the trash,
/// or Banishment while Endless Riches says so. Spread into the player's seat in
/// place of a bare `trash: [...player.trash, ...cardIds]`. Moves out of the
/// Main Deck (Burn, "put it in your trash") do not come through here.
///
/// TypeScript: `engine/src/trash.ts:27` (`intoTrash`).
pub fn into_trash(state: &GameState, player: &PlayerState, card_ids: &[String]) -> IntoTrashResult {
    todo!("port engine/src/trash.ts:27 intoTrash")
}

/// The other half of `intoTrash`: the events of the move it replaced. While
/// Endless Riches has a card banished instead, that is a banish like any other
/// (R427), so "when you banish a card" (Master of Shadows) sees it. Empty when
/// the cards went to the trash after all. Ask it of the same state `intoTrash`
/// was asked of.
///
/// TypeScript: `engine/src/trash.ts:45` (`banishedInsteadOfTrash`).
pub fn banished_instead_of_trash(state: &GameState, player_id: &PlayerId, card_ids: &[String]) -> Vec<GameEvent> {
    todo!("port engine/src/trash.ts:45 banishedInsteadOfTrash")
}
