//! Port of `engine/src/state.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `SEATS` (engine/src/state.ts:24)
// - `DOMAINS` (engine/src/state.ts:33)
// - `FACEDOWN_CAPACITY` (engine/src/state.ts:677)

/// TypeScript: `engine/src/state.ts:339` (`sameLocation`).
pub fn same_location(a: &Location, b: &Location) -> bool {
    todo!("port engine/src/state.ts:339 sameLocation")
}

/// The `PlayerState` for a seated player. Throws for one who is not in this
/// game, which is a programming error rather than a game state: `turnOrder`
/// is the list of who can be asked for.
///
/// TypeScript: `engine/src/state.ts:842` (`seatOf`).
pub fn seat_of(state: &GameState, player_id: &PlayerId) -> PlayerState {
    todo!("port engine/src/state.ts:842 seatOf")
}

/// Every legend in a player's Legend Zone: their Champion Legend first, then
/// any an effect has added (R107.4.d.1, 2026-10-09). The one way to ask "which
/// legends does this player have", so a legend Neeko added is read wherever
/// the Champion Legend is.
///
/// TypeScript: `engine/src/state.ts:856` (`legendsOf`).
pub fn legends_of(state: &GameState, player_id: &PlayerId) -> Vec<String> {
    todo!("port engine/src/state.ts:856 legendsOf")
}

/// `legendsOf`, for a caller that already holds the seat.
///
/// TypeScript: `engine/src/state.ts:862` (`legendsIn`).
pub fn legends_in(seat: &PlayerState) -> Vec<String> {
    todo!("port engine/src/state.ts:862 legendsIn")
}

/// Whose Legend Zone `cardId` stands in, if it is a legend in one. That player
/// controls it (R191.1; R440.4.a for a legend that was Created).
///
/// TypeScript: `engine/src/state.ts:872` (`legendSeat`).
pub fn legend_seat(state: &GameState, card_id: Option<&str>) -> Option<PlayerId> {
    todo!("port engine/src/state.ts:872 legendSeat")
}

/// Whether the legend `cardId` is exhausted (R414). False for anything that is no legend in a Legend Zone.
///
/// TypeScript: `engine/src/state.ts:881` (`legendExhausted`).
pub fn legend_exhausted(state: &GameState, card_id: &str) -> bool {
    todo!("port engine/src/state.ts:881 legendExhausted")
}

/// Whether the legend `cardId` is Empowered (R441).
///
/// TypeScript: `engine/src/state.ts:890` (`legendEmpowered`).
pub fn legend_empowered(state: &GameState, card_id: &str) -> bool {
    todo!("port engine/src/state.ts:890 legendEmpowered")
}

/// The state with the legend `cardId` exhausted or readied, Empowered or not.
/// The Champion Legend keeps its statuses on the player (R107.4.c); an added
/// legend keeps its own. Returns the same state for anything that is no legend.
///
/// TypeScript: `engine/src/state.ts:903` (`withLegendStatus`).
pub fn with_legend_status(state: &GameState, card_id: &str, status: &WithLegendStatusStatus) -> GameState {
    todo!("port engine/src/state.ts:903 withLegendStatus")
}

/// Narrows a chosen id to a player who is actually in this game.
///
/// `PlayerId` is structurally a `CardId`, which is what lets a card target a
/// player at all (ROADMAP §6c) — so an effect that reads a target back has to
/// ask whether it named a seat. This used to be written inline as
/// `id !== "p1" && id !== "p2"`, which stopped being a narrowing and started
/// being a silent two-player restriction the moment a third seat existed: a
/// discard aimed at p3 did nothing at all, and the compiler had no way to say
/// so, because it is a comparison rather than a type.
///
/// TypeScript: `engine/src/state.ts:944` (`isSeated`).
pub fn is_seated(state: &GameState, id: Option<&str>) -> bool {
    todo!("port engine/src/state.ts:944 isSeated")
}

/// R812.1.c — what this player has finalized this turn; nothing, by default.
///
/// TypeScript: `engine/src/state.ts:952` (`playedBy`).
pub fn played_by(state: &GameState, player_id: &PlayerId) -> Vec<String> {
    todo!("port engine/src/state.ts:952 playedBy")
}

/// R115.1.c — "The Turn Order generates a looping queue of turns", so the next
/// player wraps around the end. In a Duel this is the opponent; with three
/// seats it is not, which is the whole reason this is not a flip.
///
/// TypeScript: `engine/src/state.ts:961` (`nextInTurnOrder`).
pub fn next_in_turn_order(state: &GameState, player_id: &PlayerId) -> PlayerId {
    todo!("port engine/src/state.ts:961 nextInTurnOrder")
}

/// R483.2.b — a mode defines "the number of opponents", and only a Duel makes
/// that one. Everyone seated who is not this player, in turn order.
///
/// TypeScript: `engine/src/state.ts:974` (`opponentsOf`).
pub fn opponents_of(state: &GameState, player_id: &PlayerId) -> Vec<PlayerId> {
    todo!("port engine/src/state.ts:974 opponentsOf")
}

/// Turn order rotated to start at `playerId` — R303.2.a sequences everything
/// simultaneous this way, "starting with the current Turn Player".
///
/// TypeScript: `engine/src/state.ts:982` (`turnOrderFrom`).
pub fn turn_order_from(state: &GameState, player_id: &PlayerId) -> Vec<PlayerId> {
    todo!("port engine/src/state.ts:982 turnOrderFrom")
}

/// R56 / R183 — where a card goes when it leaves the board.
///
/// TypeScript: `engine/src/state.ts:992` (`ownerOf`).
pub fn owner_of(permanent: &PermanentState) -> PlayerId {
    todo!("port engine/src/state.ts:992 ownerOf")
}

/// Every permanent at a location, in insertion order.
///
/// TypeScript: `engine/src/state.ts:997` (`permanentsAt`).
pub fn permanents_at(state: &GameState, location: &Location) -> Vec<PermanentState> {
    todo!("port engine/src/state.ts:997 permanentsAt")
}

/// TypeScript: `engine/src/state.ts:1006` (`permanentsControlledBy`).
pub fn permanents_controlled_by(state: &GameState, player_id: &PlayerId) -> Vec<PermanentState> {
    todo!("port engine/src/state.ts:1006 permanentsControlledBy")
}
