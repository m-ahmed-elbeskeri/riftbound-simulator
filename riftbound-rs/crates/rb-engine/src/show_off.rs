//! Port of `engine/src/show-off.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// The [Show Off] a card prints (R832.3: having it is a characteristic of the card).
///
/// TypeScript: `engine/src/show-off.ts:26` (`showOffOf`).
pub fn show_off_of(state: &GameState, card_id: &str) -> Option<ShowOffAbility> {
    todo!("port engine/src/show-off.ts:26 showOffOf")
}

/// Whether one object answers the requirement. Read through the layers, which
/// for a card in a hand is its printed values (R711) and for an object on the
/// board is what it is now: a unit made a Mech by its Equipment is "a Mech".
///
/// TypeScript: `engine/src/show-off.ts:38` (`answers`).
pub(crate) fn answers(state: &GameState, card_id: &str, r#match: &ShowOffMatch) -> bool {
    todo!("port engine/src/show-off.ts:38 answers")
}

/// Everything `playerId` could show off as they play `cardId`: nothing, if the
/// card has no [Show Off].
///
/// - A card in their hand. The card being played is not there to be shown:
///   R354 moves it to the chain before any choice is made.
/// - A friendly object on the board (R107): a unit or gear they control, or
///   their Legend. A unit cannot pick itself, being nowhere on the board yet.
///   A facedown card is not offered at all: its front side "cannot be
///   referenced" (R129.4, R811.5.a; radiance-rules-update.md, Gutter
///   Guardian), and it stands in no zone this looks at.
///
/// Runes and a controlled battlefield are friendly objects on the board too.
/// They could only ever answer a bare "[Show Off] a card", where the Legend
/// already does, and they show the same thing it does (no Might, no cost), so
/// they are not offered as further answers.
///
/// TypeScript: `engine/src/show-off.ts:71` (`showOffChoices`).
pub fn show_off_choices(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<String> {
    todo!("port engine/src/show-off.ts:71 showOffChoices")
}

/// R832.1.d.1 — "The information referenced in this way is checked when the
/// card/s in question are shown off during finalization. Any later changes to
/// the shown off objects will not be considered." What is kept is therefore a
/// copy of the numbers and not the object: Primordial Roar deals the Might its
/// unit had as it was shown, whether that unit has since been weakened,
/// returned to hand or discarded (radiance-rules-update.md).
///
/// TypeScript: `engine/src/show-off.ts:93` (`snapshotShownOff`).
pub fn snapshot_shown_off(state: &GameState, player_id: &PlayerId, shown_id: &str) -> ShownOff {
    todo!("port engine/src/show-off.ts:93 snapshotShownOff")
}
