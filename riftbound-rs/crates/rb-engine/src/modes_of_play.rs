//! Port of `engine/src/modes-of-play.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `DUEL` (engine/src/modes-of-play.ts:43)
// - `SKIRMISH` (engine/src/modes-of-play.ts:53)
// - `WAR` (engine/src/modes-of-play.ts:63)
// - `MODES` (engine/src/modes-of-play.ts:75)

/// TypeScript: `engine/src/modes-of-play.ts:77` (`modeById`).
pub fn mode_by_id(id: &ModeId) -> ModeOfPlay {
    todo!("port engine/src/modes-of-play.ts:77 modeById")
}

/// The mode that seats this many players. R485 and R486 both seat two and agree
/// on everything a *game* cares about — R486's differences are all between
/// games — so a Match's games are Duels here.
///
/// TypeScript: `engine/src/modes-of-play.ts:88` (`modeFor`).
pub fn mode_for(players: i64) -> ModeOfPlay {
    todo!("port engine/src/modes-of-play.ts:88 modeFor")
}

/// R115.1 — the seats a mode uses, in turn order, before it is shuffled.
///
/// TypeScript: `engine/src/modes-of-play.ts:97` (`seatsFor`).
pub fn seats_for(mode: &ModeOfPlay) -> Vec<PlayerId> {
    todo!("port engine/src/modes-of-play.ts:97 seatsFor")
}
