//! Port of `engine/src/zones.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R811.1.d — "that battlefield": where a card played out of a Facedown Zone
/// was hidden. R811.1.d.1 already fixed it as the destination, so it is read
/// back off the zone rather than looked up again.
///
/// TypeScript: `engine/src/zones.ts:85` (`hiddenBattlefieldOf`).
pub fn hidden_battlefield_of(zone: &PlayZone) -> Option<String> {
    todo!("port engine/src/zones.ts:85 hiddenBattlefieldOf")
}

/// Every way `cardId` could be played right now, most-ordinary first. A card is
/// in exactly one zone, so this is usually zero or one entry — R829.1.c.3 is
/// the exception, where a spell with several [Flow] costs offers one entry per
/// cost and "its controller may choose which cost to apply as they play it".
///
/// TypeScript: `engine/src/zones.ts:97` (`playZonesFor`).
pub fn play_zones_for(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayZone> {
    todo!("port engine/src/zones.ts:97 playZonesFor")
}

/// The trash plays a granted permission opens, if any reaches this card.
///
/// Read off the player's modifiers rather than the card's keywords, because the
/// permission belongs to whoever was granted it — R711 keeps the card in the
/// trash on printed values either way.
///
/// TypeScript: `engine/src/zones.ts:202` (`grantedTrashPlays`).
pub(crate) fn granted_trash_plays(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayZone> {
    todo!("port engine/src/zones.ts:202 grantedTrashPlays")
}

/// Jhin, Meticulous Killer — "If you've spent [4] or more to play a spell this
/// turn, you may play me for [Mind]." R356.1.a's "for [Cost]", printed on the
/// card and offered as a second way to play it (from hand, or from the Champion
/// Zone, since the text names neither) while its condition
/// holds. It replaces the base cost; additional costs still apply.
///
/// TypeScript: `engine/src/zones.ts:266` (`alternatePlays`).
pub(crate) fn alternate_plays(state: &GameState, player_id: &PlayerId, card_id: &str, source: &AlternatePlaysSource) -> Vec<PlayZone> {
    todo!("port engine/src/zones.ts:266 alternatePlays")
}

/// TypeScript: `engine/src/zones.ts:280` (`grantedHandPlays`).
pub(crate) fn granted_hand_plays(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayZone> {
    todo!("port engine/src/zones.ts:280 grantedHandPlays")
}

/// Takes the card out of the zone it was played from. R359.1 moves it to the
/// chain either way; this is only the half that empties the zone behind it.
///
/// Returns events as well as state because of R421.4: leaving a Facedown Zone
/// is a zone change, and "if a facedown card would change zones … its owner
/// reveals it to all players".
///
/// TypeScript: `engine/src/zones.ts:316` (`leaveZone`).
pub fn leave_zone(state: &GameState, player_id: &PlayerId, card_id: &str, zone: &PlayZone) -> LeaveZoneResult {
    todo!("port engine/src/zones.ts:316 leaveZone")
}
