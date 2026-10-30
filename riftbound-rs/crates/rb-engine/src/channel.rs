//! Port of `engine/src/channel.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Seraphic Wyvern — "If you would channel runes, channel that many runes plus
/// 1 exhausted rune instead." R369's replacement, on the Channel action of the
/// player who controls it: how many extra exhausted runes this channel owes.
/// R370.2 — each replacement applies once to an event, so two Wyverns add two.
/// Read through the layers, so a copy of the Wyvern replaces too (R477.1.b) and
/// an Attached card's Inactive text does not (R718.2).
///
/// TypeScript: `engine/src/channel.ts:41` (`extraExhaustedRunes`).
pub(crate) fn extra_exhausted_runes(state: &GameState, player_id: &PlayerId) -> i64 {
    todo!("port engine/src/channel.ts:41 extraExhaustedRunes")
}

/// TypeScript: `engine/src/channel.ts:65` (`channelRunes`).
pub fn channel_runes(state: &GameState, player_id: &PlayerId, count: i64, exhausted: Option<bool>) -> Channelled {
    todo!("port engine/src/channel.ts:65 channelRunes")
}
