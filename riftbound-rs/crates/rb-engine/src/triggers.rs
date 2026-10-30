//! Port of `engine/src/triggers.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// TypeScript: `engine/src/triggers.ts:1339` (`collectTriggers`).
pub fn collect_triggers(state: &GameState, events: &[GameEvent]) -> Vec<ChainItem> {
    todo!("port engine/src/triggers.ts:1339 collectTriggers")
}

/// TypeScript: `engine/src/triggers.ts:1343` (`harvestTriggers`).
pub fn harvest_triggers(state: &GameState, events: &[GameEvent]) -> TriggerHarvest {
    todo!("port engine/src/triggers.ts:1343 harvestTriggers")
}
