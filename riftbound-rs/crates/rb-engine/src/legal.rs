//! Port of `engine/src/legal.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Everything `playerId` may legally do right now.
///
/// Legality is decided by running each candidate through `applyAction` rather
/// than by re-deriving the rules here. That is the point: a second copy of the
/// legality rules would drift from the first, and the two would disagree about
/// an edge case exactly when it mattered. Candidates are cheap to generate and
/// `applyAction` is pure, so asking it is both correct by construction and free
/// of a maintenance burden.
///
/// A UI needs this because it has to know what is clickable *before* the click;
/// discovering legality from a rejection only works once you have already acted.
///
/// TypeScript: `engine/src/legal.ts:40` (`legalActions`).
pub fn legal_actions(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    todo!("port engine/src/legal.ts:40 legalActions")
}

/// TypeScript: `engine/src/legal.ts:313` (`candidates`).
pub fn candidates(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    todo!("port engine/src/legal.ts:313 candidates")
}
