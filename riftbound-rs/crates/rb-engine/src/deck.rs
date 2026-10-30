//! Port of `engine/src/deck.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `MAIN_DECK_MINIMUM` (engine/src/deck.ts:59)
// - `RUNE_DECK_SIZE` (engine/src/deck.ts:60)
// - `BATTLEFIELDS_PER_DECK` (engine/src/deck.ts:61)
// - `MAX_COPIES` (engine/src/deck.ts:62)
// - `MAX_SIGNATURE_CARDS` (engine/src/deck.ts:64)
// - `BANNED_CARDS` (engine/src/deck.ts:71)
// - `OPENING_HAND` (engine/src/deck.ts:90)

/// R103's countable requirements. Domain Identity (R103.1.b) is *not* checked;
/// everything else in R103.2 is, including both halves of R103.2.a.2 and all of
/// R103.2.d's Signature-card limits.
///
/// TypeScript: `engine/src/deck.ts:97` (`validateDeck`).
pub fn validate_deck(deck: &Deck, cards: &IndexMap<String, CardInstance>, options: Option<&ValidateDeckOptions>) -> Vec<DeckError> {
    todo!("port engine/src/deck.ts:97 validateDeck")
}

/// Mints `n` distinct instances of one card, since R103.2.b counts by name.
///
/// TypeScript: `engine/src/deck.ts:221` (`copies`).
pub fn copies(card: &CardInstance, n: i64) -> Vec<CardInstance> {
    todo!("port engine/src/deck.ts:221 copies")
}

// TODO(port): `emptyPlayer` (engine/src/deck.ts:264): EmptyPlayerResultTrash: unsupported type never; EmptyPlayerResultBanished: unsupported type never; EmptyPlayerResultRunes: unsupported type never; EmptyPlayerResultRunePoolBuckets: unsupported type never; EmptyPlayerResultScoredThisTurn: unsupported type never. Write its Rust signature by hand.

/// R103/R104/R485 — validate both decks and lay out a legal starting board.
/// Deck order is taken as given rather than shuffled, so a game is reproducible;
/// a caller that wants randomness shuffles before calling.
///
/// TypeScript: `engine/src/deck.ts:295` (`startGame`).
pub fn start_game(setup: &GameSetup) -> SetupResult {
    todo!("port engine/src/deck.ts:295 startGame")
}
