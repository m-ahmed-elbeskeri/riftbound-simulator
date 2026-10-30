//! Port of `engine/src/turn.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// A phase begins once, even though several steps belong to it — R315.2's
/// Beginning Phase holds both the Beginning Step and the Scoring Step.
///
/// TypeScript: `engine/src/turn.ts:33` (`enterPhase`).
pub(crate) fn enter_phase(progress: &Progress, player: &PlayerId, phase: &Phase) -> Progress {
    todo!("port engine/src/turn.ts:33 enterPhase")
}

/// R423.1.a.2 — every Stunned unit loses the status in the Expiration Step.
///
/// TypeScript: `engine/src/turn.ts:46` (`clearStuns`).
pub(crate) fn clear_stuns(state: &GameState) -> GameState {
    todo!("port engine/src/turn.ts:46 clearStuns")
}

/// R315.1 — the turn player readies every game object they control.
///
/// TypeScript: `engine/src/turn.ts:57` (`awaken`).
pub(crate) fn awaken(progress: &Progress, player: &PlayerId) -> Progress {
    todo!("port engine/src/turn.ts:57 awaken")
}

/// R315.2.b — the turn player Holds every battlefield they control.
///
/// TypeScript: `engine/src/turn.ts:122` (`scoringStep`).
pub(crate) fn scoring_step(progress: &Progress, player: &PlayerId) -> Progress {
    todo!("port engine/src/turn.ts:122 scoringStep")
}

/// TypeScript: `engine/src/turn.ts:137` (`fireWhenHolds`).
pub(crate) fn fire_when_holds(progress: &Progress, holder: &PlayerId) -> Progress {
    todo!("port engine/src/turn.ts:137 fireWhenHolds")
}

/// R315.3 — the turn player channels 2 runes, or as many as remain.
///
/// R485.7 is the 1v1 First Turn Process: "the player going second channels an
/// extra Rune from their Rune Deck during their first Channel Phase of the
/// game" — their first Channel Phase being turn 2.
///
/// TypeScript: `engine/src/turn.ts:159` (`channelTwo`).
pub(crate) fn channel_two(progress: &Progress, player: &PlayerId, number: i64) -> Progress {
    todo!("port engine/src/turn.ts:159 channelTwo")
}

/// Endless Riches — "Skip your Draw Phase", printed on a permanent `player` controls.
///
/// TypeScript: `engine/src/turn.ts:189` (`skipsDrawPhase`).
pub(crate) fn skips_draw_phase(state: &GameState, player: &PlayerId) -> bool {
    todo!("port engine/src/turn.ts:189 skipsDrawPhase")
}

/// R315.4 — the turn player draws one.
///
/// R487.7 and R488.7 open with "The player going first does not draw a card
/// during their first Draw Phase of the game" — the free-for-all modes' answer
/// to going first being worth more with three or four players than with two.
/// R485.7's Duel has no such clause, so the flag rides on the mode rather than
/// on the seat.
///
/// TypeScript: `engine/src/turn.ts:209` (`drawOne`).
pub(crate) fn draw_one(progress: &Progress, player: &PlayerId, number: i64) -> Progress {
    todo!("port engine/src/turn.ts:209 drawOne")
}

/// R317.1.a — run everything scheduled for this moment, then drop it. Each
/// delayed effect fires once; its targets were frozen when it was scheduled.
///
/// TypeScript: `engine/src/turn.ts:234` (`fireDelayed`).
pub(crate) fn fire_delayed(progress: &Progress, at: &DelayedTiming, only: Option<&PlayerId>) -> Progress {
    todo!("port engine/src/turn.ts:234 fireDelayed")
}

/// R316.3 and R317.2.e — every player's pool empties, not just the turn player's.
///
/// TypeScript: `engine/src/turn.ts:262` (`emptyAllPools`).
pub(crate) fn empty_all_pools(progress: &Progress) -> Progress {
    todo!("port engine/src/turn.ts:262 emptyAllPools")
}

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
