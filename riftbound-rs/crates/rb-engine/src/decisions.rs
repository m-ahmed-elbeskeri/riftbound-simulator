//! Port of `engine/src/decisions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `NO_TARGET` (engine/src/decisions.ts:514)

/// TypeScript: `engine/src/decisions.ts:516` (`legalTargets`).
pub fn legal_targets(state: &GameState, controller: &PlayerId, filter: &TargetFilter, source_id: Option<&str>, event_location: Option<&Location>, move_endpoints: Option<&[Location]>, event_subjects: Option<&[String]>, chosen_so_far: Option<&[String]>) -> Vec<String> {
    todo!("port engine/src/decisions.ts:516 legalTargets")
}

/// What a `location` answer names. A battlefield is itself; a seated player
/// stands for their base, which is the only way a place with no object of its
/// own can be chosen at all. "Its base" is the mover's, so the player is read
/// as the base of whoever `mover` is (R454's base, R446.1's move).
///
/// TypeScript: `engine/src/decisions.ts:654` (`locationNamedBy`).
pub fn location_named_by(state: &GameState, id: &str, mover: &PlayerId) -> Option<Location> {
    todo!("port engine/src/decisions.ts:654 locationNamedBy")
}
