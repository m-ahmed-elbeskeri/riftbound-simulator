//! Port of `engine/src/draw.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// TypeScript: `engine/src/draw.ts:18` (`burnOut`).
pub(crate) fn burn_out(state: &GameState, player_id: &PlayerId) -> Progress {
    todo!("port engine/src/draw.ts:18 burnOut")
}

/// Draw `count` cards, burning out (R431.1.a) whenever the deck runs dry
/// mid-draw rather than silently drawing fewer.
///
/// TypeScript: `engine/src/draw.ts:68` (`drawCards`).
pub fn draw_cards(state: &GameState, player_id: &PlayerId, count: i64) -> Progress {
    todo!("port engine/src/draw.ts:68 drawCards")
}
