//! Port of `engine/src/play.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R355.2.b — "some Game Effects may grant players permission to play Units to
//! locations that are not normally Valid. Such locations become Valid for the
//! purposes of Playing the Unit."
//!
//! Each `PlayPermission` is one printed permission, not a general predicate:
//! R822.1.d says a card may *expand* Ambush's permissions, and Rengar is the
//! card that does.

use crate::prelude::*;

use crate::layers::{has_keyword, controller_of, is_unit, keywords_of};
use crate::state::{permanents_at, player_key, same_location};

/// Last Caress — "The next unit you play this turn, even from face down, can
/// be played to any battlefield." A permission (R355.2.b) its player holds
/// until a unit of theirs is played (`takeNextUnitRiders`, enter.ts).
///
/// TypeScript: `engine/src/play.ts:69` (`nextUnitAnywhere`).
pub fn next_unit_anywhere(state: &GameState, player_id: &PlayerId) -> bool {
    state.modifiers.iter().any(|m| {
        m.target_id == player_key(player_id)
            && matches!(&m.modification, Modification::NextUnitPlayed { any_battlefield: Some(True), .. })
    })
}

/// Perched Grimwyrm — noted by `score` as a conquest happens (scoring.ts).
///
/// TypeScript: `engine/src/play.ts:76` (`conqueredThisTurn`).
pub(crate) fn conquered_this_turn(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    let key = format!("conquered:{}:{}", player_key(player_id), battlefield_id);
    state.triggered_this_turn.get(key.as_str()).copied().unwrap_or(0) > 0
}

/// TypeScript: `engine/src/play.ts:80` (`unitsAt`).
pub(crate) fn units_at(state: &GameState, location: &Location) -> Vec<PermanentState> {
    permanents_at(state, location).into_iter().filter(|permanent| is_unit(state, &permanent.card_id)).collect()
}

/// The abilities printed on a card, or none for an unknown id
/// (`state.cards[cardId]?.abilities ?? []`).
fn printed_abilities<'a>(state: &'a GameState, card_id: &str) -> &'a [Ability] {
    state.cards.get(card_id).map(|card| card.abilities.as_slice()).unwrap_or(&[])
}

/// `state.cards[cardId]?.type`.
fn card_type(state: &GameState, card_id: &str) -> Option<CardType> {
    state.cards.get(card_id).map(|card| card.r#type)
}

/// Every permission a card carries. Read off printed keywords and rules text
/// rather than through the layer pipeline: a card in hand has no permanent, and
/// R711 reads anything off the board on its printed values.
///
/// TypeScript: `engine/src/play.ts:91` (`playPermissionsOf`).
pub fn play_permissions_of(state: &GameState, card_id: &str) -> Vec<PlayPermission> {
    let mut permissions: Vec<PlayPermission> = Vec::new();

    // R822.1.b — the keyword's own permission. R822.2 makes duplicates
    // redundant, which falls out of asking whether the keyword is present.
    if has_keyword(state, card_id, Keyword::Ambush) {
        permissions.push(PlayPermission::WhereYouHaveUnits {});
    }

    for ability in printed_abilities(state, card_id) {
        if let Ability::PlayPermission { permission, .. } = ability {
            permissions.push(permission.clone());
        }
    }

    permissions
}

/// Whether one permission makes `location` valid right now.
///
/// TypeScript: `engine/src/play.ts:113` (`grants`).
pub(crate) fn grants(state: &GameState, player_id: &PlayerId, permission: &PlayPermission, location: &Location) -> bool {
    let Location::Battlefield { id } = location else { return false };
    let present = units_at(state, location);

    match permission {
        PlayPermission::WhereYouHaveUnits {} => present.iter().any(|unit| controller_of(state, &unit.card_id) == *player_id),
        PlayPermission::WhereEnemyUnits {} => present.iter().any(|unit| controller_of(state, &unit.card_id) != *player_id),
        PlayPermission::OpenBattlefield {} => state.battlefields.get(id).and_then(|battlefield| battlefield.controller).is_none(),
        PlayPermission::EnemyAlone {} => {
            let enemies: Vec<&PermanentState> =
                present.iter().filter(|unit| controller_of(state, &unit.card_id) != *player_id).collect();
            enemies.iter().any(|unit| {
                let theirs = controller_of(state, &unit.card_id);
                enemies.iter().filter(|other| controller_of(state, &other.card_id) == theirs).count() == 1
            })
        }
        PlayPermission::OccupiedEnemyBattlefield {} => {
            let its = state.battlefields.get(id).and_then(|battlefield| battlefield.controller);
            matches!(its, Some(its) if its != *player_id) && !present.is_empty()
        }
        PlayPermission::AttackingBattlefield {} => {
            state.battlefields.get(id).and_then(|battlefield| battlefield.contested_by) == Some(*player_id)
                || present.iter().any(|unit| {
                    unit.designation == Some(Designation::Attacker) && controller_of(state, &unit.card_id) == *player_id
                })
        }
        PlayPermission::OnlyConqueredThisTurn {} => conquered_this_turn(state, player_id, id),
        // The battlefield's own permission, asked of the battlefield (`roostFor`).
        PlayPermission::TaggedHere { .. } => false,
    }
}

/// Dragon Roost — the price this battlefield puts on playing `cardId` to it,
/// if it offers that. Printed tags, the card being in a hand (R711); it names
/// "any player", so it holds whoever controls the battlefield or nobody.
///
/// TypeScript: `engine/src/play.ts:166` (`roostFor`).
pub(crate) fn roost_for(state: &GameState, card_id: &str, battlefield_id: &str) -> Option<Cost> {
    let card = state.cards.get(card_id)?;
    if card.r#type != CardType::Unit {
        return None;
    }
    for ability in printed_abilities(state, battlefield_id) {
        let Ability::PlayPermission { permission: PlayPermission::TaggedHere { tag, cost }, .. } = ability else { continue };
        if card.tags.as_deref().unwrap_or(&[]).contains(tag) {
            return Some(cost.clone());
        }
    }
    None
}

/// Whether `location` is valid for this play without a battlefield's own paid permission.
///
/// TypeScript: `engine/src/play.ts:177` (`validUnpaid`).
pub(crate) fn valid_unpaid(state: &GameState, player_id: &PlayerId, card_id: &str, location: &Location) -> bool {
    let Location::Battlefield { id } = location else { return true };
    if state.battlefields.get(id).and_then(|battlefield| battlefield.controller) == Some(*player_id) {
        return true;
    }
    // Last Caress — any battlefield, for the next unit played.
    if card_type(state, card_id) == Some(CardType::Unit) && next_unit_anywhere(state, player_id) {
        return true;
    }
    // A permission a friendly permanent grants (Miss Fortune, Arachnoid Horror)
    // makes the place valid just as the card's own does (R355.2.b).
    let mut permissions = play_permissions_of(state, card_id);
    permissions.extend(granted_permissions(state, player_id, card_id));
    permissions.iter().any(|permission| grants(state, player_id, permission, location))
}

/// Miss Fortune, Buccaneer; Arachnoid Horror — permissions a friendly permanent
/// grants every unit its controller plays.
///
/// TypeScript: `engine/src/play.ts:193` (`grantedPermissions`).
pub(crate) fn granted_permissions(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayPermission> {
    if card_type(state, card_id) != Some(CardType::Unit) {
        return Vec::new();
    }
    friendly_unit_permissions(state, player_id)
}

/// The permissions friendly permanents print `forFriendlyUnits`, in board order.
/// R477.1.a — the permanent's current controller: a stolen Miss Fortune helps her taker.
fn friendly_unit_permissions(state: &GameState, player_id: &PlayerId) -> Vec<PlayPermission> {
    state
        .permanents
        .values()
        .filter(|permanent| controller_of(state, &permanent.card_id) == *player_id)
        .flat_map(|permanent| {
            printed_abilities(state, &permanent.card_id).iter().filter_map(|ability| match ability {
                Ability::PlayPermission { permission, for_friendly_units: Some(True) } => Some(permission.clone()),
                _ => None,
            })
        })
        .collect()
}

/// R356.2 — the additional cost a battlefield charges for being played to
/// (Dragon Roost's [A][A]): owed only when its permission is what makes the
/// destination valid, since "may pay" leaves an already-valid play free.
///
/// TypeScript: `engine/src/play.ts:209` (`permissionSurcharge`).
pub fn permission_surcharge(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location) -> Option<Cost> {
    let Location::Battlefield { id } = destination else { return None };
    let price = roost_for(state, card_id, id)?;
    if valid_unpaid(state, player_id, card_id, destination) {
        return None;
    }
    Some(price)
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
    let deploy = match deploy {
        Some(deploy) => deploy,
        None => has_keyword(state, card_id, Keyword::Deploy),
    };
    if !deploy {
        return vec![Location::Base { player: *player_id }];
    }
    state.battlefield_order.iter().map(|id| Location::Battlefield { id: id.clone() }).collect()
}

/// R355.2 — where a unit may be played. R355.2.a is the default: "the
/// controller's Base or a Battlefield the controller controls." A gear is
/// answered by `gearPlayLocations` instead.
///
/// TypeScript: `engine/src/play.ts:249` (`validPlayLocations`).
pub fn valid_play_locations(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<Location> {
    if card_type(state, card_id) == Some(CardType::Gear) {
        return gear_play_locations(state, player_id, card_id, None);
    }
    // Perched Grimwyrm — only where it was conquered this turn, and nowhere else.
    if play_permissions_of(state, card_id).iter().any(|permission| matches!(permission, PlayPermission::OnlyConqueredThisTurn {})) {
        return state
            .battlefield_order
            .iter()
            .filter(|id| conquered_this_turn(state, player_id, id))
            .map(|id| Location::Battlefield { id: id.clone() })
            .collect();
    }
    let mut locations: Vec<Location> = vec![Location::Base { player: *player_id }];
    // Last Caress — "can be played to any battlefield": every one is valid.
    if card_type(state, card_id) == Some(CardType::Unit) && next_unit_anywhere(state, player_id) {
        locations.extend(state.battlefield_order.iter().map(|id| Location::Battlefield { id: id.clone() }));
        return locations;
    }

    // Miss Fortune, Buccaneer — permissions a friendly permanent grants every
    // unit its controller plays.
    let granted: Vec<PlayPermission> =
        if card_type(state, card_id) != Some(CardType::Unit) { Vec::new() } else { friendly_unit_permissions(state, player_id) };
    for battlefield_id in &state.battlefield_order {
        let location = Location::Battlefield { id: battlefield_id.clone() };
        let controlled = state.battlefields.get(battlefield_id).and_then(|battlefield| battlefield.controller) == Some(*player_id);
        let mut permissions = play_permissions_of(state, card_id);
        permissions.extend(granted.iter().cloned());
        let permitted = permissions.iter().any(|permission| grants(state, player_id, permission, &location));
        if controlled || permitted || roost_for(state, card_id, battlefield_id).is_some() {
            locations.push(location);
        }
    }

    locations
}

/// TypeScript: `engine/src/play.ts:291` (`isValidPlayLocation`).
pub fn is_valid_play_location(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location) -> bool {
    valid_play_locations(state, player_id, card_id).iter().any(|location| same_location(location, destination))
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
    let keywords = keywords_of(state, card_id);
    // R813 — a permanent that simply *has* [Reaction] may be played at Reaction
    // timing, with no condition attached. R819.1.b's [Quick-Draw] arrives here
    // that way, because `characteristicsOf` derives the keyword from it.
    if keywords.contains(&Keyword::Reaction) {
        return true;
    }
    if !keywords.contains(&Keyword::Ambush) {
        return false;
    }
    // R822.1.d — "[Ambush]" as a verb means "play with the permissions of the
    // Ambush keyword", and R822.1.b's permissions include [Reaction]. Rengar's
    // "I can [Ambush] to a battlefield where there are enemy units" therefore
    // pounces at Reaction speed there too, not only on his controller's turn.
    // Sneaky Deckhand's "open battlefield" is not an Ambush permission.
    play_permissions_of(state, card_id).iter().any(|permission| {
        !matches!(
            permission,
            PlayPermission::OpenBattlefield {} | PlayPermission::EnemyAlone {} | PlayPermission::OccupiedEnemyBattlefield {}
        ) && grants(state, player_id, permission, destination)
    })
}
