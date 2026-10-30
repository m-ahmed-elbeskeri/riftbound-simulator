//! Port of `engine/src/conditions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// TypeScript: `engine/src/conditions.ts:379` (`locationOf`).
pub(crate) fn location_of(state: &GameState, card_id: &str, context: &ConditionContext) -> Option<Location> {
    todo!("port engine/src/conditions.ts:379 locationOf")
}

/// TypeScript: `engine/src/conditions.ts:389` (`unitsAtLocation`).
pub(crate) fn units_at_location(state: &GameState, location: &Location) -> Vec<PermanentState> {
    todo!("port engine/src/conditions.ts:389 unitsAtLocation")
}

/// TypeScript: `engine/src/conditions.ts:395` (`holds`).
pub fn holds(state: &GameState, condition: &Condition, context: &ConditionContext) -> bool {
    todo!("port engine/src/conditions.ts:395 holds")
}

/// Friendship, Daisy! — how many of `tags` appear among a player's units
/// ("for each of the following tags among your units — Bird, Cat, Dog, and Poro").
///
/// TypeScript: `engine/src/conditions.ts:942` (`tagsAmongUnits`).
pub fn tags_among_units(state: &GameState, player_id: &PlayerId, tags: &[String]) -> i64 {
    todo!("port engine/src/conditions.ts:942 tagsAmongUnits")
}
