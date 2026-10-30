//! Port of `engine/src/scoring.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R483.3 — "The point total a player or team must reach to win", which every
/// mode defines for itself. Every sanctioned mode without teams says 8; R489's
/// Magma Chamber says 11, which is why this is asked of the game rather than
/// written down once.
///
/// TypeScript: `engine/src/scoring.ts:15` (`victoryScore`).
pub fn victory_score(state: &GameState) -> i64 {
    todo!("port engine/src/scoring.ts:15 victoryScore")
}

/// Aspirant's Climb — "Increase the points needed to win the game by 1." A
/// battlefield's own static rule, so it holds while that battlefield is on the
/// board, whoever controls it (it names no "you", R190.6.b).
///
/// TypeScript: `engine/src/scoring.ts:24` (`boardVictoryScoreBonus`).
pub(crate) fn board_victory_score_bonus(state: &GameState) -> i64 {
    todo!("port engine/src/scoring.ts:24 boardVictoryScoreBonus")
}

/// R468–471. A player scores at most once per battlefield per turn (R470).
///
/// R471.1.b adds a restriction that applies to Conquer only: within 1 point of
/// the Victory Score, conquering gains the final point only if that player has
/// scored *every* battlefield this turn — otherwise they draw instead. Points
/// from other sources, including Hold, are explicitly exempt (R471.1.a.1).
///
/// TypeScript: `engine/src/scoring.ts:46` (`score`).
pub fn score(state: &GameState, player_id: &PlayerId, battlefield_id: &str, method: &ScoreMethod, uncontrolled: Option<True>) -> Progress {
    todo!("port engine/src/scoring.ts:46 score")
}

/// R194.2 / R323.1 — checked during a cleanup: at or past the Victory Score, and
/// strictly ahead of every opponent.
///
/// TypeScript: `engine/src/scoring.ts:150` (`checkForWinner`).
pub fn check_for_winner(state: &GameState) -> Progress {
    todo!("port engine/src/scoring.ts:150 checkForWinner")
}

/// R315.2.b — the turn player Holds every battlefield they control.
///
/// TypeScript: `engine/src/scoring.ts:186` (`holdControlledBattlefields`).
pub fn hold_controlled_battlefields(state: &GameState, player_id: &PlayerId) -> Progress {
    todo!("port engine/src/scoring.ts:186 holdControlledBattlefields")
}

/// R421.4's second clause — "or if the game ends, its owner reveals it to all
/// players". The one moment Noxus Saboteur's "can't be revealed here" has a
/// visible effect in the current pool: every other reveal it could stop is of
/// a card already on its way to a public zone.
///
/// TypeScript: `engine/src/scoring.ts:209` (`revealEveryFacedown`).
pub(crate) fn reveal_every_facedown(state: &GameState) -> Progress {
    todo!("port engine/src/scoring.ts:209 revealEveryFacedown")
}
