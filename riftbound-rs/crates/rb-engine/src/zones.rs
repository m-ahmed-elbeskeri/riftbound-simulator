//! Port of `engine/src/zones.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R354.1 — a card is played from its controller's hand by default. Four rules
//! widen that, and each widens it differently:
//!
//! - **Champion Zone** (R108.3.d) changes only where the card comes from.
//! - **Facedown Zone** (R811.1.b) grants [Reaction], zeroes the base cost, and
//!   R811.1.d.1 fixes the destination to the battlefield it was hidden at.
//! - **Trash**, via [Flow] (R829.1.b), replaces the base cost outright
//!   (R829.1.c.1) and redirects the card on its way off the chain
//!   (R829.1.b.1).
//!
//! `PlayZone` (generated into `rb_data`) names the differences in one shape.
#![allow(clippy::too_many_arguments)]

use crate::conditions::holds;
use crate::costing::flow_costs_of;
use crate::hidden::{clear_facedown, facedown_at, playable_from_facedown, reveal_facedown};
use crate::layers::{controller_of, resource_part_of};
use crate::prelude::*;
use crate::state::{player_key, seat_ref};

/// A `PlayZone` with only its source set: `{ source }`.
fn zone(source: PlaySource) -> PlayZone {
    PlayZone {
        source,
        grants_reaction: None,
        ignore_base_cost: None,
        alternate_cost: None,
        extra_costs: None,
        destination: None,
        banish_on_leave: None,
        waive_energy: None,
        recycle_on_leave: None,
        reduce_energy: None,
        empower_on_enter: None,
        consumes_grant: None,
    }
}

/// `{ controller: playerId, sourceId: cardId, targets: [] }`, the context the
/// printed play conditions here are asked with.
fn play_context(player_id: &PlayerId, card_id: &str) -> ConditionContext {
    ConditionContext {
        controller: *player_id,
        source_id: card_id.to_owned(),
        targets: Vec::new(),
        source_location: None,
        source_alone: None,
        paid_additional_cost: None,
        played_from: None,
        event_location: None,
        source_might: None,
        shown_off: None,
    }
}

/// R811.1.d — "that battlefield": where a card played out of a Facedown Zone
/// was hidden. R811.1.d.1 already fixed it as the destination, so it is read
/// back off the zone rather than looked up again.
///
/// TypeScript: `engine/src/zones.ts:85` (`hiddenBattlefieldOf`).
pub fn hidden_battlefield_of(zone: &PlayZone) -> Option<String> {
    if zone.source != PlaySource::Facedown {
        return None;
    }
    match &zone.destination {
        Some(Location::Battlefield { id }) => Some(id.clone()),
        _ => None,
    }
}

/// Every way `cardId` could be played right now, most-ordinary first. A card is
/// in exactly one zone, so this is usually zero or one entry — R829.1.c.3 is
/// the exception, where a spell with several [Flow] costs offers one entry per
/// cost and "its controller may choose which cost to apply as they play it".
///
/// TypeScript: `engine/src/zones.ts:97` (`playZonesFor`).
pub fn play_zones_for(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayZone> {
    let player = seat_ref(state, player_id);

    // Jayce, Man of Progress — a granted way to play one card from hand,
    // offered after the ordinary one so index 0 stays the plain play.
    if player.hand.iter().any(|id| id == card_id) {
        let mut out = vec![zone(PlaySource::Hand)];
        out.extend(granted_hand_plays(state, player_id, card_id));
        out.extend(alternate_plays(state, player_id, card_id, &AlternatePlaysSource::Hand));
        return out;
    }

    // R108.3.d — the Chosen Champion is played from the Champion Zone "following
    // the same rules as any other card": an always-available extra card rather
    // than an inert marker.
    // Jhin, Meticulous Killer's "you may play me for [Mind]" names no zone, so
    // it holds for the Chosen Champion too.
    if player.champion.as_deref() == Some(card_id) {
        let mut out = vec![zone(PlaySource::Champion)];
        out.extend(alternate_plays(state, player_id, card_id, &AlternatePlaysSource::Champion));
        return out;
    }

    if let Some(hidden_at) = playable_from_facedown(state, player_id, card_id) {
        let mut play = zone(PlaySource::Facedown);
        play.grants_reaction = Some(True);
        play.ignore_base_cost = Some(True);
        play.destination = Some(Location::Battlefield { id: hidden_at });
        return vec![play];
    }

    // R829.1.b — "You may play this from your trash for its flow cost. Then
    // banish it." R829.1.b.2 is the limit of what the keyword changes: the zone,
    // and nothing about timing or any other permission.
    if player.trash.iter().any(|id| id == card_id) {
        let flow: Vec<PlayZone> = flow_costs_of(state, card_id, Some(player_id))
            .into_iter()
            .map(|costs| {
                let mut play = zone(PlaySource::Trash);
                play.alternate_cost = Some(resource_part_of(&costs));
                play.extra_costs = Some(costs.iter().filter(|each| !matches!(each, AbilityCost::Pay { .. })).cloned().collect());
                play.banish_on_leave = Some(True);
                play
            })
            .collect();

        // Fizz, Trickster — "you may play a spell from your trash with Energy cost
        // no more than [3], ignoring its Energy cost… Recycle that spell after you
        // play it." A granted permission rather than a keyword, so it is read off
        // the player rather than off the card, but it opens the same door [Flow]
        // does and is offered beside it.
        let granted = granted_trash_plays(state, player_id, card_id);
        // Undying Legion — "[Legion][>] You may play me from your trash for
        // [3][Fury]": printed on the card (R711), its cost replacing the base
        // cost as [Flow]'s does (R829.1.c.1), but with no banishment after.
        let mut printed: Vec<PlayZone> = Vec::new();
        if let Some(card) = state.cards.get(card_id) {
            for ability in &card.abilities {
                let Ability::TrashPlay { cost, when } = ability else { continue };
                let open = match when {
                    None => true,
                    Some(when) => holds(state, when, &play_context(player_id, card_id)),
                };
                if open {
                    let mut play = zone(PlaySource::Trash);
                    play.alternate_cost = Some(cost.clone());
                    printed.push(play);
                }
            }
        }
        let mut out = flow;
        out.extend(granted);
        out.extend(printed);
        return out;
    }

    // Void Burrower — the one card it banished, while the permission lasts.
    if player.banished.iter().any(|id| id == card_id) {
        let key = player_key(player_id);
        return state
            .modifiers
            .iter()
            .filter(|modifier| {
                modifier.target_id == key
                    && matches!(&modifier.modification, Modification::PlayFromBanishment { card_id: granted, .. } if granted == card_id)
            })
            .map(|modifier| {
                let mut play = zone(PlaySource::Banished);
                play.consumes_grant = Some(modifier.id.clone());
                if let Modification::PlayFromBanishment {
                    ignore_cost,
                    reduce_energy,
                    any_timing,
                    empower,
                    waive_energy,
                    alternate_cost,
                    ..
                } = &modifier.modification
                {
                    // Blind Fury — "ignoring its cost" (R356.1.b.1).
                    if ignore_cost.is_some() {
                        play.ignore_base_cost = Some(True);
                    }
                    if let Some(reduce) = reduce_energy {
                        play.reduce_energy = Some(*reduce);
                    }
                    if any_timing.is_some() {
                        play.grants_reaction = Some(True);
                    }
                    if empower.is_some() {
                        play.empower_on_enter = Some(True);
                    }
                    // Clocktower Guardian — "ignoring its Energy cost" (R356.1.b.2).
                    if waive_energy.is_some() {
                        play.waive_energy = Some(True);
                    }
                    // Nocturne, Horrifying — "play me for [A]" (R356.1.a).
                    if let Some(cost) = alternate_cost {
                        play.alternate_cost = Some(cost.clone());
                    }
                }
                play
            })
            .collect();
    }

    Vec::new()
}

/// The trash plays a granted permission opens, if any reaches this card.
///
/// Read off the player's modifiers rather than the card's keywords, because the
/// permission belongs to whoever was granted it — R711 keeps the card in the
/// trash on printed values either way.
///
/// TypeScript: `engine/src/zones.ts:202` (`grantedTrashPlays`).
pub(crate) fn granted_trash_plays(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayZone> {
    let Some(card) = state.cards.get(card_id) else { return Vec::new() };
    let key = player_key(player_id);

    let mut out: Vec<PlayZone> = Vec::new();
    for modifier in &state.modifiers {
        if modifier.target_id != key {
            continue;
        }
        let Modification::PlayFromTrash {
            card_type,
            card_id: only,
            max_energy,
            waive_energy,
            recycle_on_leave,
            alternate_cost,
            banish_on_leave,
            any_timing,
            ..
        } = &modifier.modification
        else {
            continue;
        };
        if let Some(card_type) = card_type {
            if card.r#type != *card_type {
                continue;
            }
        }
        if let Some(only) = only {
            if only != card_id {
                continue;
            }
        }
        // "…with Energy cost no more than [3]", read as printed: R711 leaves a
        // card in the trash on its printed values.
        if let Some(max_energy) = max_energy {
            if card.cost.energy > *max_energy {
                continue;
            }
        }
        let mut play = zone(PlaySource::Trash);
        play.consumes_grant = Some(modifier.id.clone());
        if waive_energy.is_some() {
            play.waive_energy = Some(True);
        }
        if recycle_on_leave.is_some() {
            play.recycle_on_leave = Some(True);
        }
        // Forbidden Technique — "for [1][C][C]" replaces the base cost
        // (R356.1.a), "Then banish this", and the play is made as the trigger
        // that granted it resolves.
        if let Some(cost) = alternate_cost {
            play.alternate_cost = Some(cost.clone());
        }
        if banish_on_leave.is_some() {
            play.banish_on_leave = Some(True);
        }
        if any_timing.is_some() {
            play.grants_reaction = Some(True);
        }
        out.push(play);
    }

    // Endless Riches — "You may play cards from your trash." Printed on a
    // permanent rather than granted, so it is read off the board for as long as
    // its controller keeps it, and playing through it spends nothing. Every
    // other step of play, costs included, is as normal.
    let from_board = state.permanents.values().any(|permanent| {
        state.cards.get(&permanent.card_id).is_some_and(|card| {
            card.abilities.iter().any(|ability| {
                matches!(
                    ability,
                    Ability::Passive { modification, scope: PassiveScope::SelfRef {}, .. }
                        if matches!(**modification, Modification::PlayFromTrash { .. })
                )
            })
        })
            // R477.1.a — "your" is whoever controls it now: Akshan can take this gear.
            && controller_of(state, &permanent.card_id) == *player_id
    });
    if from_board {
        out.push(zone(PlaySource::Trash));
    }
    out
}

/// Jhin, Meticulous Killer — "If you've spent [4] or more to play a spell this
/// turn, you may play me for [Mind]." R356.1.a's "for [Cost]", printed on the
/// card and offered as a second way to play it (from hand, or from the Champion
/// Zone, since the text names neither) while its condition
/// holds. It replaces the base cost; additional costs still apply.
///
/// TypeScript: `engine/src/zones.ts:266` (`alternatePlays`).
pub(crate) fn alternate_plays(state: &GameState, player_id: &PlayerId, card_id: &str, source: &AlternatePlaysSource) -> Vec<PlayZone> {
    let Some(card) = state.cards.get(card_id) else { return Vec::new() };
    let source = match source {
        AlternatePlaysSource::Hand => PlaySource::Hand,
        AlternatePlaysSource::Champion => PlaySource::Champion,
    };
    card.abilities
        .iter()
        .filter_map(|ability| match ability {
            Ability::AlternateCost { cost, when } => Some((cost, when)),
            _ => None,
        })
        .filter(|(_, when)| match when {
            None => true,
            Some(when) => holds(state, when, &play_context(player_id, card_id)),
        })
        .map(|(cost, _)| {
            let mut play = zone(source);
            play.alternate_cost = Some(cost.clone());
            play
        })
        .collect()
}

/// Jayce, Man of Progress — "you may play a gear with Energy cost no more than
/// [7] from hand this turn, ignoring its Energy cost." The hand's counterpart
/// of `grantedTrashPlays`: one PlayZone per permission that reaches the card,
/// each spent by the play that uses it. The cap is read as printed (R711).
///
/// TypeScript: `engine/src/zones.ts:280` (`grantedHandPlays`).
pub(crate) fn granted_hand_plays(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<PlayZone> {
    let Some(card) = state.cards.get(card_id) else { return Vec::new() };
    let key = player_key(player_id);
    let mut out: Vec<PlayZone> = Vec::new();
    for modifier in &state.modifiers {
        if modifier.target_id != key {
            continue;
        }
        let Modification::PlayFromHand {
            card_type,
            max_energy,
            waive_energy,
            keyword,
            ignore_cost,
            destination,
            any_timing,
            ..
        } = &modifier.modification
        else {
            continue;
        };
        if let Some(card_type) = card_type {
            if card.r#type != *card_type {
                continue;
            }
        }
        if let Some(max_energy) = max_energy {
            if card.cost.energy > *max_energy {
                continue;
            }
        }
        if let Some(keyword) = keyword {
            if !card.keywords.contains(keyword) {
                continue;
            }
        }
        let mut play = zone(PlaySource::Hand);
        play.consumes_grant = Some(modifier.id.clone());
        if waive_energy.is_some() {
            play.waive_energy = Some(True);
        }
        if ignore_cost.is_some() {
            play.ignore_base_cost = Some(True);
        }
        if any_timing.is_some() {
            play.grants_reaction = Some(True);
        }
        // Ava Achiever's "here" is where a *unit* goes; a gear still goes to base.
        if let Some(destination) = destination {
            if card.r#type == CardType::Unit {
                play.destination = Some(destination.clone());
            }
        }
        out.push(play);
    }
    out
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
    let player = seat_ref(state, player_id);
    let key = player_key(player_id);
    let plain = |next: GameState| LeaveZoneResult { state: next, events: Vec::new() };
    // The modifiers without the permission this play spent (`modifier.id !== zone.consumesGrant`).
    let without_grant = || -> Vec<Modifier> {
        state.modifiers.iter().filter(|modifier| zone.consumes_grant.as_deref() != Some(modifier.id.as_str())).cloned().collect()
    };

    match zone.source {
        PlaySource::Hand => {
            let Some(index) = player.hand.iter().position(|id| id == card_id) else { return plain(state.clone()) };
            let mut next = state.clone();
            // Jayce, Man of Progress — the permission was for one gear.
            if zone.consumes_grant.is_some() {
                next.modifiers = without_grant().into();
            }
            let mut seat = player.clone();
            seat.hand.remove(index);
            next.players.insert(key.to_owned(), seat);
            plain(next)
        }
        // R108.3.c — the Champion Zone cannot be refilled by normal means, so it
        // empties for good once the champion is played.
        PlaySource::Champion => {
            let mut next = state.clone();
            let mut seat = player.clone();
            seat.champion = None;
            next.players.insert(key.to_owned(), seat);
            plain(next)
        }
        PlaySource::Facedown => {
            let Some(battlefield_id) = facedown_at(state, card_id) else { return plain(state.clone()) };
            // R421.4 — it is leaving the Facedown Zone, so its owner reveals it.
            // The reveal is a consequence of the move rather than a permission for
            // it: Noxus Saboteur can stop the disclosure and cannot stop the play.
            let shown = reveal_facedown(state, card_id, &battlefield_id, player_id);
            LeaveZoneResult {
                // Only this card: another may be hidden beside it (Bushwhack Trap).
                state: clear_facedown(&shown.state, &battlefield_id, Some(card_id)),
                events: shown.events,
            }
        }
        PlaySource::Trash => {
            let mut next = state.clone();
            let mut seat = player.clone();
            seat.trash.retain(|id| id != card_id);
            next.players.insert(key.to_owned(), seat);
            // Fizz's permission was for one spell, and this is it.
            if zone.consumes_grant.is_some() {
                next.modifiers = without_grant().into();
            }
            plain(next)
        }
        // Nocturne, Horrifying is played by his own ability, never through a
        // play zone; listed so the switch stays complete.
        PlaySource::MainDeck => {
            let mut next = state.clone();
            let mut seat = player.clone();
            seat.main_deck.retain(|id| id != card_id);
            next.players.insert(key.to_owned(), seat);
            plain(next)
        }
        PlaySource::Banished => {
            let mut next = state.clone();
            let mut seat = player.clone();
            seat.banished.retain(|id| id != card_id);
            next.players.insert(key.to_owned(), seat);
            next.modifiers = without_grant().into();
            plain(next)
        }
    }
}

/// Checked against the TypeScript oracle: `tests/board/` holds the cases
/// (`fixture.json`, made by `gen-fixture.ts`) and this test module, kept there
/// beside its data. It covers zones, enter, leave, hidden, show-off and builders.
#[cfg(test)]
#[path = "../tests/board/oracle.rs"]
mod oracle;
