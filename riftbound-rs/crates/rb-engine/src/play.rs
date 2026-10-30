//! Port of `engine/src/play.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Last Caress — "The next unit you play this turn, even from face down, can
/// be played to any battlefield." A permission (R355.2.b) its player holds
/// until a unit of theirs is played (`takeNextUnitRiders`, enter.ts).
///
/// TypeScript: `engine/src/play.ts:69` (`nextUnitAnywhere`).
pub fn next_unit_anywhere(state: &GameState, player_id: &PlayerId) -> bool {
    todo!("port engine/src/play.ts:69 nextUnitAnywhere")
}

/// Perched Grimwyrm — noted by `score` as a conquest happens (scoring.ts).
///
/// TypeScript: `engine/src/play.ts:76` (`conqueredThisTurn`).
pub(crate) fn conquered_this_turn(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    todo!("port engine/src/play.ts:76 conqueredThisTurn")
}

/// TypeScript: `engine/src/play.ts:80` (`unitsAt`).
pub(crate) fn units_at(state: &GameState, location: &Location) -> Vec<PermanentState> {
    todo!("port engine/src/play.ts:80 unitsAt")
}

/// Every permission a card carries. Read off printed keywords and rules text
/// rather than through the layer pipeline: a card in hand has no permanent, and
/// R711 reads anything off the board on its printed values.
///
/// TypeScript: `engine/src/play.ts:91` (`playPermissionsOf`).
pub fn play_permissions_of(state: &GameState, card_id: &str) -> Vec<PlayPermission> {
    todo!("port engine/src/play.ts:91 playPermissionsOf")
}

/// Whether one permission makes `location` valid right now.
///
/// TypeScript: `engine/src/play.ts:113` (`grants`).
pub(crate) fn grants(state: &GameState, player_id: &PlayerId, permission: &PlayPermission, location: &Location) -> bool {
    todo!("port engine/src/play.ts:113 grants")
}

/// Dragon Roost — the price this battlefield puts on playing `cardId` to it,
/// if it offers that. Printed tags, the card being in a hand (R711); it names
/// "any player", so it holds whoever controls the battlefield or nobody.
///
/// TypeScript: `engine/src/play.ts:166` (`roostFor`).
pub(crate) fn roost_for(state: &GameState, card_id: &str, battlefield_id: &str) -> Option<Cost> {
    todo!("port engine/src/play.ts:166 roostFor")
}

/// Whether `location` is valid for this play without a battlefield's own paid permission.
///
/// TypeScript: `engine/src/play.ts:177` (`validUnpaid`).
pub(crate) fn valid_unpaid(state: &GameState, player_id: &PlayerId, card_id: &str, location: &Location) -> bool {
    todo!("port engine/src/play.ts:177 validUnpaid")
}

/// Miss Fortune, Buccaneer; Arachnoid Horror — permissions a friendly permanent
/// grants every unit its controller plays.
///
/// TypeScript: `engine/src/play.ts:193` (`grantedPermissions`).
pub(crate) fn granted_permissions(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayPermission> {
    todo!("port engine/src/play.ts:193 grantedPermissions")
}

/// R356.2 — the additional cost a battlefield charges for being played to
/// (Dragon Roost's [A][A]): owed only when its permission is what makes the
/// destination valid, since "may pay" leaves an already-valid play free.
///
/// TypeScript: `engine/src/play.ts:209` (`permissionSurcharge`).
pub fn permission_surcharge(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location) -> Option<Cost> {
    todo!("port engine/src/play.ts:209 permissionSurcharge")
}

/// Where a gear may be played or created. R149.2: "Gear can only be played to
/// a player's Base unless an effect specifies otherwise." [Deploy] is the
/// effect that does (R830.1.b, 2026-10-09): "This may be played or created to
/// any battlefield" and "Play or create this only to a battlefield", so a gear
/// with it goes to any battlefield on the board, enemy occupied and open ones
/// included (R830.1.b.1), and never to a base.
///
/// `keywordsOf` reads a card that is not on the board as printed (R711), with
/// whatever its holder's permanents grant it there; a token not yet made is
/// asked by the `deploy` it will print.
///
/// TypeScript: `engine/src/play.ts:233` (`gearPlayLocations`).
pub fn gear_play_locations(state: &GameState, player_id: &PlayerId, card_id: &str, deploy: Option<bool>) -> Vec<Location> {
    todo!("port engine/src/play.ts:233 gearPlayLocations")
}

/// R355.2 — where a unit may be played. R355.2.a is the default: "the
/// controller's Base or a Battlefield the controller controls." A gear is
/// answered by `gearPlayLocations` instead.
///
/// TypeScript: `engine/src/play.ts:249` (`validPlayLocations`).
pub fn valid_play_locations(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<Location> {
    todo!("port engine/src/play.ts:249 validPlayLocations")
}

/// TypeScript: `engine/src/play.ts:291` (`isValidPlayLocation`).
pub fn is_valid_play_location(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location) -> bool {
    todo!("port engine/src/play.ts:291 isValidPlayLocation")
}

/// Whether this particular play may use Reaction timing (R813).
///
/// Two shapes reach it. A card that has [Reaction] outright — R819.1.b's
/// [Quick-Draw] gear — is answered by the keyword alone. R822.1.b's [Ambush] is
/// conditional: "I have [Reaction] as long as I'm being played to a battlefield
/// where you control Units", so the grant is tied to *this* play and asked
/// about a destination rather than answered once. R822.3 is why: a location
/// that stops qualifying before finalization stops being valid.
///
/// TypeScript: `engine/src/play.ts:312` (`playedWithReactionTiming`).
pub fn played_with_reaction_timing(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location) -> bool {
    todo!("port engine/src/play.ts:312 playedWithReactionTiming")
}
