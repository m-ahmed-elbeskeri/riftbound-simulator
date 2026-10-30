//! Port of `engine/src/match.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// TypeScript: `engine/src/match.ts:57` (`startMatch`).
pub fn start_match(decks: &IndexMap<String, Deck>, best_of: Option<&BestOf>) -> MatchState {
    todo!("port engine/src/match.ts:57 startMatch")
}

/// R486.6 — two game wins takes a best of three; three takes a best of five.
///
/// TypeScript: `engine/src/match.ts:69` (`winsNeeded`).
pub fn wins_needed(r#match: &MatchState) -> i64 {
    todo!("port engine/src/match.ts:69 winsNeeded")
}

/// TypeScript: `engine/src/match.ts:73` (`gameWins`).
pub fn game_wins(r#match: &MatchState, player: &DuelSeat) -> i64 {
    todo!("port engine/src/match.ts:73 gameWins")
}

/// The player who has taken the Match, or `null` while it is still on.
///
/// TypeScript: `engine/src/match.ts:78` (`matchWinner`).
pub fn match_winner(r#match: &MatchState) -> Option<DuelSeat> {
    todo!("port engine/src/match.ts:78 matchWinner")
}

/// R486.5 — "if a player won, the Battlefields that were used are to be removed
/// and not selected again for this Match". Both battlefields go, not just the
/// winner's: the rule is about the pair that were in play. R486.5.a exempts a
/// game nobody won.
///
/// TypeScript: `engine/src/match.ts:89` (`removedFrom`).
pub fn removed_from(r#match: &MatchState, player: &DuelSeat) -> Vec<String> {
    todo!("port engine/src/match.ts:89 removedFrom")
}

/// TypeScript: `engine/src/match.ts:95` (`timesPresented`).
pub(crate) fn times_presented(r#match: &MatchState, player: &DuelSeat, battlefield: &str) -> i64 {
    todo!("port engine/src/match.ts:95 timesPresented")
}

/// R486.6.a.1 — the gate on reusing a removed battlefield: "Players may only
/// re-use a battlefield in this way if they have already presented each of
/// their battlefields at least once during the match."
///
/// TypeScript: `engine/src/match.ts:109` (`hasPresentedAll`).
pub(crate) fn has_presented_all(r#match: &MatchState, player: &DuelSeat) -> bool {
    todo!("port engine/src/match.ts:109 hasPresentedAll")
}

/// R486.6.a — reuse is a best-of-five affair, and only in games 4 and 5.
/// `match.games.length` is how many are already finished, so three finished
/// games means the next one is the fourth.
///
/// TypeScript: `engine/src/match.ts:120` (`mayReuse`).
pub(crate) fn may_reuse(r#match: &MatchState, player: &DuelSeat) -> bool {
    todo!("port engine/src/match.ts:120 mayReuse")
}

/// What `player` may present for the next game. Empty means the Match is over —
/// in a legal best of three it never empties while games remain, because three
/// battlefields cover three games.
///
/// TypeScript: `engine/src/match.ts:131` (`legalBattlefields`).
pub fn legal_battlefields(r#match: &MatchState, player: &DuelSeat) -> Vec<String> {
    todo!("port engine/src/match.ts:131 legalBattlefields")
}

/// Why `battlefield` may not be presented, or `undefined` if it may.
///
/// TypeScript: `engine/src/match.ts:151` (`checkPresent`).
pub fn check_present(r#match: &MatchState, player: &DuelSeat, battlefield: &str) -> Option<PresentError> {
    todo!("port engine/src/match.ts:151 checkPresent")
}

/// Presents both battlefields and builds the next game's `GameSetup` from a
/// base holding the decks and cards — the same object `matchup()` returns, with
/// its seats' battlefields replaced.
///
/// R486 gives no First Turn Process beyond R485.7's extra rune for the player
/// going second, and says nothing about who goes first in later games, so
/// R115's "any fair random method" stands and the caller decides. Passing it
/// in also keeps a Match reproducible, which the whole engine is built for.
///
/// The returned `match` is unchanged apart from nothing — a game is recorded
/// when it *ends*, by `recordGame`, since its winner is what R486.5 turns on.
///
/// TypeScript: `engine/src/match.ts:185` (`setupFor`).
pub fn setup_for(r#match: &MatchState, base: &GameSetup, presented: &IndexMap<String, String>, starting_player: Option<&DuelSeat>) -> SetupOutcome {
    todo!("port engine/src/match.ts:185 setupFor")
}

/// R486.6 — the game is over, so it joins the record. Everything the next game
/// needs (what is removed, who is ahead, whether the Match is done) is read
/// back off this list.
///
/// TypeScript: `engine/src/match.ts:220` (`recordGame`).
pub fn record_game(r#match: &MatchState, presented: &IndexMap<String, String>, winner: Option<&DuelSeat>) -> MatchState {
    todo!("port engine/src/match.ts:220 recordGame")
}
