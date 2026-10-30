//! Port of `engine/src/pay-now.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// A price paid in the middle of something else, where the player has no step
/// of their own to tap runes in: Unlicensed Armory's "you may pay [Fury] to heal
/// it, exhaust it, and recall it instead", paid as a death is being replaced.
///
/// R357.1.a lets resources be added while paying, so the pool pays first and,
/// when it can't, the runes pay directly: ready runes are exhausted for the
/// Energy, then runes are recycled for the Power, exhausted ones first. The
/// same reading the engine takes for a triggered ability's cost; the player
/// does not pick which runes.
///
/// TypeScript: `engine/src/pay-now.ts:17` (`payNow`).
pub fn pay_now(state: &GameState, controller: &PlayerId, source_id: &str, cost: &Cost) -> Option<PayNowResult> {
    todo!("port engine/src/pay-now.ts:17 payNow")
}
