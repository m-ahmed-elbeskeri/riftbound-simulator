//! Port of `engine/src/turn.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R470 is per turn, so both players' scoring records reset as it starts.
///
/// TypeScript: `engine/src/turn.ts:323` (`openTurn`).
pub fn open_turn(state: &GameState, player: &PlayerId, number: i64) -> Progress {
    todo!("port engine/src/turn.ts:323 openTurn")
}

/// TypeScript: `engine/src/turn.ts:356` (`runTurnStep`).
pub fn run_turn_step(state: &GameState, player: &PlayerId, step: &TurnStep, number: i64) -> TurnStepOutcome {
    todo!("port engine/src/turn.ts:356 runTurnStep")
}
