//! Port of `engine/src/concede.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// The card that stands in for a battlefield whose owner has gone (R652.2.a).
///
/// TypeScript: `engine/src/concede.ts:27` (`tokenBattlefield`).
pub(crate) fn token_battlefield(card_id: &str) -> CardInstance {
    todo!("port engine/src/concede.ts:27 tokenBattlefield")
}

/// R650/R651 — one player concedes.
///
/// The `winner` branch is R651.1: "If only one other player is remaining after
/// a player has conceded, the player remaining Wins." Note that it is written
/// about who *remains*, not about points — a concession hands the game over
/// regardless of the score.
///
/// TypeScript: `engine/src/concede.ts:51` (`concede`).
pub fn concede(state: &GameState, player_id: &PlayerId) -> Progress {
    todo!("port engine/src/concede.ts:51 concede")
}

/// R652 — the Removal of a Player, step by step. R651.3 is the standard it has
/// to meet: the removed player is "no longer being able to make choices or
/// otherwise influence the game", so anything of theirs that could still be
/// asked a question, or still be answered, has to go.
///
/// TypeScript: `engine/src/concede.ts:84` (`removePlayer`).
pub fn remove_player(state: &GameState, gone: &PlayerId) -> Progress {
    todo!("port engine/src/concede.ts:84 removePlayer")
}

/// Who owns a card, for R652.3. Ids are stamped with the seat that brought
/// them (`instantiate(list, seat)`), which is the only record of ownership for
/// a card that is not on the board — one sitting in a hand, a deck or a trash.
///
/// TypeScript: `engine/src/concede.ts:257` (`cardOwner`).
pub(crate) fn card_owner(state: &GameState, card_id: &str) -> Option<PlayerId> {
    todo!("port engine/src/concede.ts:257 cardOwner")
}

/// TypeScript: `engine/src/concede.ts:281` (`chainSourceOf`).
pub(crate) fn chain_source_of(item: &ChainItem) -> String {
    todo!("port engine/src/concede.ts:281 chainSourceOf")
}

/// A queued task only the removed player could carry out.
///
/// TypeScript: `engine/src/concede.ts:286` (`belongsTo`).
pub(crate) fn belongs_to(task: &Task, gone: &PlayerId) -> bool {
    todo!("port engine/src/concede.ts:286 belongsTo")
}
