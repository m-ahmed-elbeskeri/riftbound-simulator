//! Port of `engine/src/tokens.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `TOKEN_DEFINITIONS` (engine/src/tokens.ts:36)

/// R185.3.a.1 — tokens have no cost, but their cost is treated as 0 for all
/// purposes, which is exactly what FREE is. A copy effect can append a real
/// cost later (R185.3.a.2).
///
/// TypeScript: `engine/src/tokens.ts:172` (`tokenCard`).
pub fn token_card(kind: &TokenKind, id: &str) -> CardInstance {
    todo!("port engine/src/tokens.ts:172 tokenCard")
}

/// R187.9 — "The Baron Pit battlefield token is a domainless battlefield token
/// with 'Units can move here from anywhere.'" Not a `TokenKind`: those are
/// permanents `createToken` puts at a location, and a battlefield *is* a
/// location. Baron Nashor's entry replacement is the only thing that makes one.
///
/// TypeScript: `engine/src/tokens.ts:193` (`baronPitCard`).
pub fn baron_pit_card(id: &str) -> CardInstance {
    todo!("port engine/src/tokens.ts:193 baronPitCard")
}

/// R187.8 — "A Brush battlefield token is a domainless battlefield token with
/// 'Bird, Cat, Dog, Poro, and Ivern units here have +1 [M]' and 'When you score
/// here, you may replace this with the battlefield it replaced.'" Green Father
/// is what makes one; like the Baron Pit it is a card, not a `TokenKind`.
///
/// TypeScript: `engine/src/tokens.ts:213` (`brushCard`).
pub fn brush_card(id: &str) -> CardInstance {
    todo!("port engine/src/tokens.ts:213 brushCard")
}
