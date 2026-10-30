//! Port of `engine/src/enter.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// TypeScript: `engine/src/enter.ts:37` (`enterBoard`).
pub fn enter_board(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location, options: &EnterBoardOptions) -> Entered {
    todo!("port engine/src/enter.ts:37 enterBoard")
}

/// "The next unit you play this turn" (Boy Who Shattered Time, Last Caress):
/// the player's `nextUnitPlayed` riders are spent on `unitId`, the unit now
/// being played (a card, or a unit token, R185.2.a), and each ability they
/// grant becomes the unit's for the turn: the ruling on Ekko reads "at end of
/// turn" as "at the end of this turn", and R124.1 drops a granted ability
/// with the object if it leaves the board. A waiting "the next unit you play
/// costs less" (`pendingDiscounts` typed `unit`) is spent by the same unit,
/// so a unit played without paying (a token, an effect's free play) uses it
/// up rather than leaving it for a later one.
///
/// TypeScript: `engine/src/enter.ts:232` (`takeNextUnitRiders`).
pub fn take_next_unit_riders(given: &GameState, player_id: &PlayerId, unit_id: &str) -> GameState {
    todo!("port engine/src/enter.ts:232 takeNextUnitRiders")
}

/// Firelights' Hideout — "the next unit you play this turn has [Accelerate]":
/// the player's waiting `nextUnitKeyword` grants are spent on `unitId`, which
/// keeps the keyword (R801.3.a.3: for as long as it stays on the board).
/// Whether it entered ready was asked before this, while the grant still
/// stood (`entersReady`, `createToken`).
///
/// TypeScript: `engine/src/enter.ts:260` (`takeNextUnitKeywords`).
pub(crate) fn take_next_unit_keywords(state: &GameState, player_id: &PlayerId, unit_id: &str) -> GameState {
    todo!("port engine/src/enter.ts:260 takeNextUnitKeywords")
}

/// R187.9 — the Baron Pit is one battlefield, whoever's Baron made it.
///
/// TypeScript: `engine/src/enter.ts:284` (`baronPitOnBoard`).
pub fn baron_pit_on_board(state: &GameState) -> bool {
    todo!("port engine/src/enter.ts:284 baronPitOnBoard")
}

/// R190.3.a — arriving at a battlefield you don't already control applies
/// Contested, which R323.8 then turns into a showdown.
///
/// TypeScript: `engine/src/enter.ts:294` (`contested`).
pub(crate) fn contested(state: &GameState, destination: &Location, mover: &PlayerId) -> IndexMap<String, BattlefieldState> {
    todo!("port engine/src/enter.ts:294 contested")
}
