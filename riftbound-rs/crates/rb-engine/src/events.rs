//! Port of `engine/src/events.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R414 — objects one game action exhausts become exhausted together, so the
/// `exhausted` events it raised piecemeal (one per cost of a play, one per unit
/// an "each" instruction reaches) are one event: every one by the same player
/// is folded into the first, where that one stood. Seraphine, Inspiring's
/// "three or more friendly units at the same time" reads the result.
///
/// TypeScript: `engine/src/events.ts:431` (`exhaustedTogether`).
pub fn exhausted_together(events: &[GameEvent]) -> Vec<GameEvent> {
    todo!("port engine/src/events.ts:431 exhaustedTogether")
}
