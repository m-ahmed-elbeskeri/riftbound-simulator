//! Port of `engine/src/showdown.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// TODO(port): `unitsAtByController` (engine/src/showdown.ts:47): UnitsAtByControllerResultClear: function type; UnitsAtByControllerResultDelete: function type; UnitsAtByControllerResultForEach: function type; UnitsAtByControllerResultGet: function type; UnitsAtByControllerResultHas: function type; UnitsAtByControllerResultSet: function type; UnitsAtByControllerResultEntries: function type; UnitsAtByControllerResultKeys: function type; UnitsAtByControllerResultValues: function type; UnitsAtByControllerResultIterator11: function type. Write its Rust signature by hand.

/// R348.2 — on closing a non-combat showdown, if exactly one player has units
/// there and doesn't already control it, they establish Control, which is a
/// Conquer if they haven't scored that battlefield this turn (R348.2.a.1).
///
/// TypeScript: `engine/src/showdown.ts:68` (`closeShowdown`).
pub(crate) fn close_showdown(state: &GameState) -> Progress {
    todo!("port engine/src/showdown.ts:68 closeShowdown")
}

/// R323.8 — every contested battlefield has a showdown staged at it, and
/// R323.12 opens one "at Battlefields *without a Combat staged*". A combat runs
/// on past the showdown that opened it (R464.1) while Contested is still set, so
/// without that exclusion the cleanup would open a second showdown on top of a
/// combat already in progress.
///
/// TypeScript: `engine/src/showdown.ts:189` (`stagedBattlefields`).
pub fn staged_battlefields(state: &GameState) -> Vec<String> {
    todo!("port engine/src/showdown.ts:189 stagedBattlefields")
}

/// R447.2.a, R449.2 and R462.1–.2 — whether a battlefield is closed to a player
/// who is not already there. Three rules, one question, because they all draw
/// the same line around a fight that already has two sides.
///
/// R449.2 — "Units cannot Move to a Battlefield that already has units from 2
/// other players present by any means." Not gated on the mode: with two seats
/// there is never a second *other* player, so it is simply never true.
///
/// R447.2.a and R462.1 — "In Modes of Play with more than two players,
/// Battlefields with Staged Combats or Combats in Progress are Invalid
/// Destinations … by Units controlled by Players not involved in those Combats
/// or who don't already have Units at that Battlefield." Being involved in a
/// combat means having units there, so the two halves of that "or" name the
/// same set, and the operative question is whether this player is already
/// present.
///
/// R462.3 is the reason all of this exists: "All choices that would result in a
/// Combat occurring between more than two players simultaneously are invalid."
///
/// TypeScript: `engine/src/showdown.ts:218` (`closedToOutsiders`).
pub fn closed_to_outsiders(state: &GameState, battlefield_id: &str, player: &PlayerId) -> bool {
    todo!("port engine/src/showdown.ts:218 closedToOutsiders")
}

/// A combat that has opened but not yet reached the end of R466.
///
/// TypeScript: `engine/src/showdown.ts:245` (`combatInProgressAt`).
pub(crate) fn combat_in_progress_at(state: &GameState, battlefield_id: &str) -> bool {
    todo!("port engine/src/showdown.ts:245 combatInProgressAt")
}

/// R344.2/R323.12 — open a showdown at one of the staged battlefields.
///
/// TypeScript: `engine/src/showdown.ts:254` (`openShowdown`).
pub fn open_showdown(state: &GameState, battlefield_id: &str) -> Progress {
    todo!("port engine/src/showdown.ts:254 openShowdown")
}

/// R347.2 — the player with Focus passes. R347.2.a closes the Showdown once
/// "all Players have passed once in sequence", which is as many passes as there
/// are seats — two in a Duel, three in a Skirmish.
///
/// TypeScript: `engine/src/showdown.ts:301` (`passFocus`).
pub fn pass_focus(state: &GameState, player_id: &PlayerId) -> Progress {
    todo!("port engine/src/showdown.ts:301 passFocus")
}

/// Akshan, Mischievous — "You control it until I leave the board." Once the
/// card a modifier waits on is off the board, the modifier is dropped (the
/// card coming back later is a new object and takes nothing back), and a
/// released unattached permanent left in a base that
/// is no longer its controller's goes to its controller's own: R107.1.c,
/// "Permanents … controlled by a player reside in that player's Base".
///
/// TypeScript: `engine/src/showdown.ts:337` (`releaseUntilLeaves`).
pub(crate) fn release_until_leaves(state: &GameState) -> GameState {
    todo!("port engine/src/showdown.ts:337 releaseUntilLeaves")
}

/// A minimal Cleanup (R318/R323). Only the parts this slice needs: check for a
/// winner, open a showdown at a contested battlefield, and drop control of a
/// battlefield where the controller has no units left (R190.4.c).
///
/// Combat staging (R323.9) is absent until combat exists.
///
/// TypeScript: `engine/src/showdown.ts:363` (`runCleanup`).
pub fn run_cleanup(state: &GameState, chosen: Option<&IndexMap<String, String>>) -> Progress {
    todo!("port engine/src/showdown.ts:363 runCleanup")
}
