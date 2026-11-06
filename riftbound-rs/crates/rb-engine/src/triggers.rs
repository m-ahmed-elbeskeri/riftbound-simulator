//! Port of `engine/src/triggers.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R383 — finding the triggered abilities a batch of events fires, and the
//! chain items they become, in the order they go on the chain. The order is
//! part of the game (port/DETERMINISM.md section 3): sources are permanents in
//! insertion order, legends by `players`, battlefields by `battlefieldOrder`,
//! the sources events name (in event order), trash then deck cards by
//! `turnOrder`, then `playerTrigger` modifiers; each source's abilities by
//! index; a trigger that is not per-event takes the first matching event; and
//! the turn player's items come first (a stable partition).

use crate::conditions::holds;
use crate::events::{event_battlefield_id, event_card_id, event_player_id};
use crate::hidden::hidden_play_effect_battlefield;
use crate::layers::{chars, abilities_of, controller_of, is_unit, might_of, tags_of};
use crate::prelude::*;
use crate::state::{is_seated, legends_in, parse_player, player_key, same_location};

/// Whether an event about `eventCardId`, caused by `eventPlayer`, is the one
/// this subject watches. `self` is about identity; the other two are about
/// whose card it was, which is how the card text reads.
///
/// TypeScript: `engine/src/triggers.ts:567` (`subjectMatches`).
pub(crate) fn subject_matches(subject: &TriggerSubject, event_card_id: &str, event_player: &PlayerId, source_id: &str, controller: &PlayerId) -> bool {
    match subject {
        TriggerSubject::SelfRef => event_card_id == source_id,
        TriggerSubject::Friendly => event_player == controller,
        TriggerSubject::Enemy => event_player != controller,
        // Abandoned Hall and Star Spring watch *a player*, either one.
        TriggerSubject::Any => true,
    }
}

/// Where a source stands right now, or undefined if it is not on the board.
///
/// TypeScript: `engine/src/triggers.ts:592` (`locationOf`).
pub(crate) fn location_of(state: &GameState, source_id: &str) -> Option<Location> {
    state.permanents.get(source_id).map(|permanent| permanent.location.clone())
}

/// "Here" for a permanent: at the source's battlefield, where the source is the
/// battlefield itself or something standing on one.
///
/// TypeScript: `engine/src/triggers.ts:600` (`standsHere`).
pub(crate) fn stands_here(state: &GameState, card_id: &str, source_id: &str) -> bool {
    let Some(Location::Battlefield { id }) = state.permanents.get(card_id).map(|permanent| &permanent.location) else {
        return false;
    };
    id == source_id || at_battlefield(state, source_id, id)
}

/// TypeScript: `engine/src/triggers.ts:606` (`atBattlefield`).
pub(crate) fn at_battlefield(state: &GameState, source_id: &str, battlefield_id: &str) -> bool {
    matches!(location_of(state, source_id), Some(Location::Battlefield { id }) if id == battlefield_id)
}

/// The battlefield an event happened at, when it names one. This is what an
/// ability's "there" resolves to — Deceiver's "when you conquer or hold … play
/// a Reflection token there". Distinct from the source's own location, which is
/// what "here" resolves to and which a Legend does not have (R107.4.b).
///
/// TypeScript: `engine/src/triggers.ts:621` (`locationNamedBy`).
pub(crate) fn location_named_by(event: &GameEvent) -> Option<Location> {
    if let Some(battlefield_id) = event_battlefield_id(event) {
        return Some(Location::Battlefield { id: battlefield_id.into() });
    }
    match event {
        // R323.4 — a death notes where it stood, so "there" still means something
        // for an ability watching one.
        GameEvent::UnitKilled { location, .. } => Some(location.clone()),
        // Where a permanent was played to, for "here" read after a cleanup may
        // already have moved it — Edge of Night, recalled by R149.3 before its own
        // play trigger can choose.
        GameEvent::UnitPlayed { location: Some(location @ Location::Battlefield { .. }), .. } => Some(location.clone()),
        // R359.3.f.3 — "information a trigger reads off its condition is noted
        // when the condition is fulfilled". Irresistible Faefolk's "when I move to a
        // battlefield, you may move an enemy unit to *that* battlefield" names the
        // move's destination, and it means that battlefield whatever becomes of the
        // Faefolk afterwards — bounced to hand by Gust before the trigger resolved,
        // it used to mean nothing at all.
        GameEvent::UnitMoved { to: to @ Location::Battlefield { .. }, .. } => Some(to.clone()),
        _ => None,
    }
}

/// `state.cards[cardId]?.cost.energy ?? 0`.
fn printed_energy(state: &GameState, card_id: &str) -> i64 {
    state.cards.get(card_id).map(|card| card.cost.energy).unwrap_or(0)
}

/// Skyfall of Areion — a gear attached to the source whose hold effects are
/// conquer effects too (and vice versa).
fn hold_is_conquer_on(state: &GameState, source_id: &str) -> bool {
    state.permanents.values().any(|gear| {
        gear.attached_to.as_deref() == Some(source_id)
            && state.cards.get(&gear.card_id).and_then(|card| card.attachment.as_ref()).and_then(|attachment| attachment.hold_is_conquer).is_some()
    })
}

/// The `designated` condition's narrower subject, as a `TriggerSubject`.
fn designated_subject(subject: &TriggerConditionDesignatedSubject) -> TriggerSubject {
    match subject {
        TriggerConditionDesignatedSubject::SelfRef => TriggerSubject::SelfRef,
        TriggerConditionDesignatedSubject::Friendly => TriggerSubject::Friendly,
        TriggerConditionDesignatedSubject::Enemy => TriggerSubject::Enemy,
    }
}

/// TypeScript: `engine/src/triggers.ts:646` (`matches`).
pub(crate) fn matches(state: &GameState, condition: &TriggerCondition, event: &GameEvent, source_id: &str, controller: &PlayerId, batch: Option<&[GameEvent]>) -> bool {
    // `batch` defaults to `[event]`: every event scanned with this one (Zero
    // Point Inflection's "other cards").
    let batch: &[GameEvent] = match batch {
        Some(batch) => batch,
        None => std::slice::from_ref(event),
    };
    match condition {
        TriggerCondition::UnitPlayed { subject, here, non_token, card_type, mighty, mightiest, token, min_energy, other, tag, with_keyword } => {
            // A token an effect plays is reported here too (R185.2.a, R350.2), so
            // "when you play a unit" sees unit tokens unless the card says
            // "non-token", and Lillia's "a token unit" sees only them.
            let GameEvent::UnitPlayed { player_id, card_id, no_play_effects, .. } = event else { return false };
            // A Reflection does not get the copied card's play effects (R383.4.a:
            // those whose condition includes their own permanent being played).
            if no_play_effects.is_some() && card_id == source_id {
                return false;
            }
            let card = state.cards.get(card_id);
            // R185.1 — "token" is intrinsic, so this is a property of the card.
            if non_token.is_some() && card.is_some_and(|card| card.is_token.is_some()) {
                return false;
            }
            // "here" is about where the *played* unit landed, not where its
            // controller is: the battlefield is watching its own space.
            if here.is_some() && !at_battlefield(state, card_id, source_id) {
                return false;
            }
            if let Some(card_type) = card_type {
                if card.map(|card| card.r#type) != Some(*card_type) {
                    return false;
                }
            }
            if mighty.is_some() && !(state.permanents.contains_key(card_id) && might_of(state, card_id) >= 5) {
                return false;
            }
            // Titanic Shrine — "greater than each other unit on the board": a tie
            // with any of them is not greater.
            if mightiest.is_some() {
                if !state.permanents.contains_key(card_id) || !is_unit(state, card_id) {
                    return false;
                }
                let played = might_of(state, card_id);
                let outdone = state
                    .permanents
                    .values()
                    .any(|other| other.card_id != *card_id && is_unit(state, &other.card_id) && might_of(state, &other.card_id) >= played);
                if outdone {
                    return false;
                }
            }
            if let Some(min_energy) = min_energy {
                if printed_energy(state, card_id) < *min_energy {
                    return false;
                }
            }
            if token.is_some() && !card.is_some_and(|card| card.is_token.is_some()) {
                return false;
            }
            if other.is_some() && card_id == source_id {
                return false;
            }
            if let Some(tag) = tag {
                let tags: Vec<Str> = if state.permanents.contains_key(card_id) {
                    tags_of(state, card_id)
                } else {
                    card.and_then(|card| card.tags.clone()).unwrap_or_default()
                };
                if !tags.contains(tag) {
                    return false;
                }
            }
            // Exemplar of Demacia — "a gear with [Deploy]": through the layers
            // while it is on the board, as printed if it has already left (R711).
            if let Some(keyword) = with_keyword {
                let keywords: Vec<Keyword> = if state.permanents.contains_key(card_id) {
                    chars(state, card_id).keywords.clone()
                } else {
                    card.map(|card| card.keywords.clone()).unwrap_or_default()
                };
                if !keywords.contains(keyword) {
                    return false;
                }
            }
            subject_matches(subject, card_id, player_id, source_id, controller)
        }
        // Runeblade Anvil — a death is a way of leaving the board too.
        TriggerCondition::LeftBoard { .. } => match event {
            GameEvent::LeftBoard { card_id, .. } | GameEvent::UnitKilled { card_id, .. } => card_id == source_id,
            _ => false,
        },
        TriggerCondition::AttachedTo { .. } => {
            matches!(event, GameEvent::Attached { to, player_id, .. } if to == source_id && player_id == controller)
        }
        TriggerCondition::BuffSpent { subject } => {
            // "When **you** spend a buff": the spender is this trigger's controller.
            matches!(event, GameEvent::BuffSpent { player_id, card_id } if player_id == controller && (*subject != TriggerSubject::SelfRef || card_id == source_id))
        }
        TriggerCondition::Buffed { subject } => {
            let GameEvent::Buffed { player_id, card_id } = event else { return false };
            player_id == controller
                && (*subject != TriggerSubject::SelfRef || card_id == source_id)
                && (*subject == TriggerSubject::SelfRef || subject_matches(subject, card_id, player_id, source_id, controller))
                // Mistfall — "When you buff **a friendly unit**": the unit is yours too.
                && (*subject != TriggerSubject::Friendly || (state.permanents.contains_key(card_id) && controller_of(state, card_id) == *controller))
        }
        TriggerCondition::CardsSeen { .. } => {
            // Nocturne, Horrifying (erratad) — "As you look at **or reveal** me":
            // a reveal from his owner's Main Deck counts too. The event's player is
            // whoever's zone it was (R425.3), so an opponent revealing the top of
            // Nocturne's deck for him ("each opponent reveals") is him revealing it.
            // One trigger for the batch, however many of the two events name him.
            match event {
                GameEvent::CardsSeen { player_id, card_ids } => player_id == controller && card_ids.iter().any(|id| id == source_id),
                GameEvent::CardRevealed { player_id, card_id } => player_id == controller && card_id == source_id,
                _ => false,
            }
        }
        // Applied as the card is revealed (see the condition), never harvested.
        TriggerCondition::RevealedFromDeck { .. } => false,
        TriggerCondition::CardRecycled { subject } => {
            matches!(event, GameEvent::CardRecycled { player_id, card_id } if subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::Damaged { subject } => {
            matches!(event, GameEvent::DamageDealt { player_id, card_id, amount } if *amount > 0 && subject_matches(subject, card_id, player_id, source_id, controller))
        }
        // Jinx, Rebel, Scrapheap, Flame Chompers and the rest: the event named
        // by the condition itself.
        TriggerCondition::CardDiscarded { subject } => {
            matches!(event, GameEvent::CardDiscarded { player_id, card_id } if subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::RuneRecycled { subject } => {
            matches!(event, GameEvent::RuneRecycled { player_id, card_id } if subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::Banished { subject } => {
            matches!(event, GameEvent::Banished { player_id, card_id } if subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::BecameMighty { subject } => {
            matches!(event, GameEvent::BecameMighty { player_id, card_id } if subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::MightReached { at_least: wanted, .. } => {
            matches!(event, GameEvent::MightReached { card_id, at_least, .. } if card_id == source_id && at_least == wanted)
        }
        TriggerCondition::Readied { subject } => {
            if *subject == TriggerConditionUnitChosenSubject::Friendly {
                return matches!(event, GameEvent::ObjectReadied { player_id, card_id }
                    if player_id == controller
                        && state.permanents.contains_key(card_id)
                        && is_unit(state, card_id)
                        && controller_of(state, card_id) == *controller);
            }
            matches!(event, GameEvent::ObjectReadied { player_id, card_id } if card_id == source_id && player_id == controller)
        }
        TriggerCondition::CardHidden { subject, here } => {
            // The hider is the event's player; "you" is the trigger's controller.
            matches!(event, GameEvent::CardHidden { player_id, card_id, battlefield_id }
                if (here.is_none() || battlefield_id == source_id || at_battlefield(state, source_id, battlefield_id))
                    && subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::Exhausted { subject, other, card_type, at_least, by_you } => {
            let GameEvent::Exhausted { player_id, card_ids } = event else { return false };
            if by_you.is_some() && player_id != controller {
                return false;
            }
            let counted = card_ids
                .iter()
                .filter(|card_id| {
                    if *subject == TriggerSubject::SelfRef {
                        return card_id.as_str() == source_id;
                    }
                    if other.is_some() && card_id.as_str() == source_id {
                        return false;
                    }
                    if !state.permanents.contains_key(card_id.as_str()) {
                        return false;
                    }
                    // A unit gear (Lady of Clockwork) is a unit as well as a gear.
                    if let Some(card_type) = card_type {
                        if state.cards.get(card_id.as_str()).map(|card| card.r#type) != Some(*card_type)
                            && !(*card_type == CardType::Unit && is_unit(state, card_id))
                        {
                            return false;
                        }
                    }
                    // Whose object it is, read off whoever controls it now.
                    subject_matches(subject, card_id, &controller_of(state, card_id), source_id, controller)
                })
                .count() as i64;
            counted >= at_least.unwrap_or(1)
        }
        TriggerCondition::MightReduced { subject, here } => {
            // "You reduce": the reducer is the trigger's controller. The unit's
            // side is the subject, read off whoever controls it now.
            matches!(event, GameEvent::MightReduced { player_id, card_id, .. }
                if player_id == controller
                    && state.permanents.contains_key(card_id)
                    && subject_matches(subject, card_id, &controller_of(state, card_id), source_id, controller)
                    && (here.is_none() || stands_here(state, card_id, source_id)))
        }
        TriggerCondition::CardDrawn { nth, others_in_hand, .. } => {
            let GameEvent::CardDrawn { player_id, card_id } = event else { return false };
            if player_id != controller {
                return false;
            }
            let seat = state.players.get(player_key(controller));
            // The tally is in draw order, so the nth entry is the nth card drawn.
            if let Some(nth) = nth {
                let drawn = seat.and_then(|seat| seat.drawn_this_turn.as_ref()).and_then(|drawn| {
                    let at = nth - 1;
                    if at < 0 {
                        None
                    } else {
                        drawn.get(at as usize)
                    }
                });
                if drawn != Some(card_id) {
                    return false;
                }
            }
            // Zero Point Inflection — "with 9 or more **other** cards in your hand":
            // the hand as it is once these draws are done, less what they drew
            // (R414.1: each card drawn is added to the hand).
            if let Some(others_in_hand) = others_in_hand {
                let drawn: Vec<&Str> = batch
                    .iter()
                    .filter_map(|each| match each {
                        GameEvent::CardDrawn { player_id, card_id } if player_id == controller => Some(card_id),
                        _ => None,
                    })
                    .collect();
                let hand: &[Str] = seat.map(|seat| seat.hand.as_slice()).unwrap_or(&[]);
                let others = hand.iter().filter(|card_id| !drawn.contains(card_id)).count() as i64;
                if others < *others_in_hand {
                    return false;
                }
            }
            true
        }
        TriggerCondition::CombatEnded { .. } => {
            matches!(event, GameEvent::CombatResolved { battlefield_id, .. } if at_battlefield(state, source_id, battlefield_id))
        }
        TriggerCondition::UnitChosen { subject, by_spell, any_player, here } => {
            if by_spell.is_some() {
                let by_a_spell = match event {
                    GameEvent::UnitChosen { source_id: chooser, .. } => state.cards.get(chooser).map(|card| card.r#type) == Some(CardType::Spell),
                    _ => false,
                };
                if !by_a_spell {
                    return false;
                }
            }
            let GameEvent::UnitChosen { player_id, card_id, .. } = event else { return false };
            if *subject == TriggerConditionUnitChosenSubject::SelfRef {
                return card_id == source_id && player_id == controller;
            }
            // The Dreaming Tree — any chooser, a unit friendly to them, here.
            if any_player.is_some() || here.is_some() {
                return (any_player.is_some() || player_id == controller)
                    && state.permanents.contains_key(card_id)
                    && controller_of(state, card_id) == *player_id
                    && is_unit(state, card_id)
                    && (here.is_none() || stands_here(state, card_id, source_id));
            }
            player_id == controller && state.permanents.contains_key(card_id) && controller_of(state, card_id) == *controller && is_unit(state, card_id)
        }
        TriggerCondition::AbilityActivated { subject, source_type } => {
            // R377.2.a — fulfilled as the ability resolves, so a countered one never is.
            matches!(event, GameEvent::AbilityResolved { player_id, card_id, .. }
                if source_type.is_none_or(|kind| crate::state::card_is_type(state.cards.get(card_id), kind))
                    && subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::AbilityPaid { subject, min_energy } => {
            // R377.2.a — "play" is fulfilled as the ability resolves, and only an
            // activated ability reports that, so a card's own play cost is never
            // read as one (Curator of the Sands asked twice for Nasus when it was).
            matches!(event, GameEvent::AbilityResolved { player_id, card_id, energy_cost }
                if *energy_cost >= *min_energy
                    && subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::Empowered { subject, not_self } => {
            matches!(event, GameEvent::Empowered { player_id, card_id }
                if (not_self.is_none() || card_id != source_id)
                    && subject_matches(subject, card_id, player_id, source_id, controller))
        }

        TriggerCondition::CardPlayed { subject, from_facedown, not_from_hand, min_power, min_energy } => {
            let (player_id, card_id) = match event {
                // R185: "Tokens are not cards", so a played token is no card played.
                GameEvent::UnitPlayed { token: Some(_), .. } => return false,
                GameEvent::UnitPlayed { player_id, card_id, .. } | GameEvent::SpellCompleted { player_id, card_id, .. } => (player_id, card_id),
                _ => return false,
            };
            let noted_facedown = matches!(event, GameEvent::UnitPlayed { from: Some(PlaySource::Facedown), .. } | GameEvent::SpellCompleted { from: Some(PlaySource::Facedown), .. });
            (from_facedown.is_none() || noted_facedown || played_from_facedown(state, card_id))
                && (not_from_hand.is_none() || played_from_zone(state, &played_event_of(event)) != Some(PlaySource::Hand))
                && (min_power.is_none() || printed_power_pips(state, card_id) >= min_power.unwrap_or(0))
                && (min_energy.is_none() || printed_energy(state, card_id) >= min_energy.unwrap_or(0))
                && subject_matches(subject, card_id, player_id, source_id, controller)
        }
        TriggerCondition::SpellPlayed { subject, min_energy, min_energy_spent } => {
            matches!(event, GameEvent::SpellCompleted { player_id, card_id, spent_energy, .. }
                if (min_energy.is_none() || printed_energy(state, card_id) >= min_energy.unwrap_or(0))
                    && (min_energy_spent.is_none() || spent_energy.unwrap_or(0) >= min_energy_spent.unwrap_or(0))
                    && subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::PermanentKilled { subject, by_spell, stunned, other, in_combat, here, card_type, buffed, not_tag, first_this_turn, at_battlefield: at_a_battlefield, non_token } => {
            let GameEvent::UnitKilled {
                player_id,
                card_id,
                location,
                stunned: died_stunned,
                in_combat: died_in_combat,
                buffed: died_buffed,
                unit_gear,
                by_spell_of,
                first_this_turn: died_first,
                ..
            } = event
            else {
                return false;
            };
            let card = state.cards.get(card_id);
            (by_spell.is_none() || *by_spell_of == Some(*controller))
                && (stunned.is_none() || *died_stunned == Some(true))
                && (other.is_none() || card_id != source_id)
                && (in_combat.is_none() || died_in_combat.is_some())
                && (card_type.is_none()
                    || card_type.is_some_and(|kind| crate::state::card_is_type(card, kind))
                    // Lady of Clockwork — a unit gear died as a unit too.
                    || (*card_type == Some(CardType::Unit) && unit_gear.is_some()))
                && (buffed.is_none() || died_buffed.is_some())
                && (first_this_turn.is_none() || died_first.is_some())
                && (at_a_battlefield.is_none() || matches!(location, Location::Battlefield { .. }))
                && (not_tag.as_ref().is_none_or(|tag| !card.and_then(|card| card.tags.as_ref()).is_some_and(|tags| tags.contains(tag))))
                && (non_token.is_none() || !card.is_some_and(|card| card.is_token.is_some()))
                && (here.is_none()
                    || state.permanents.get(source_id).is_some_and(|source| same_location(&source.location, location))
                    // Black Rose Sanctum — a battlefield's "here" is itself.
                    || (state.battlefields.contains_key(source_id) && matches!(location, Location::Battlefield { id } if id == source_id)))
                && subject_matches(subject, card_id, player_id, source_id, controller)
        }
        TriggerCondition::BattlefieldScored { subject, method, uncontrolled, by } => {
            // Reckoner's Arena — "activate the conquer effects of units here": the
            // named units' conquer abilities fire as if they had conquered there,
            // and nothing else that watches a conquest does.
            if let GameEvent::ConquerEffectsActivated { card_ids, .. } = event {
                // Nothing "an opponent" did: these are the unit's own conquer effects.
                if by.is_some() {
                    return false;
                }
                // Unleashed FAQ (2026-04-29), Yone, Blademaster — the rest of the
                // condition is still checked, and a battlefield you hold was not
                // uncontrolled.
                if uncontrolled.is_some() {
                    return false;
                }
                // Skyfall of Areion — its unit's hold effects are conquer effects too.
                return (*method != Some(ScoreMethod::Hold) || hold_is_conquer_on(state, source_id))
                    && card_ids.iter().any(|id| id == source_id)
                    && controller_of(state, source_id) == *controller;
            }
            let GameEvent::BattlefieldScored { player_id, battlefield_id, method: scored_by, uncontrolled: was_uncontrolled } = event else {
                return false;
            };
            // "When you hold here", or [Deploy]'s "when an opponent holds here".
            let wrong_player = if by.is_some() { player_id == controller } else { player_id != controller };
            if wrong_player
                || (method.is_some()
                    && *method != Some(*scored_by)
                    // Skyfall of Areion — its unit's hold effects are also conquer
                    // effects, and vice versa.
                    && !hold_is_conquer_on(state, source_id))
                || (uncontrolled.is_some() && was_uncontrolled.is_none())
            {
                return false;
            }
            // R471.2 — the battlefield that scored, or anything standing on it.
            *subject == TriggerConditionBattlefieldScoredSubject::Controller || battlefield_id == source_id || at_battlefield(state, source_id, battlefield_id)
        }
        TriggerCondition::PhaseBegan { phase, subject, first_turn } => {
            matches!(event, GameEvent::PhaseBegan { player_id, phase: began }
                if began == phase
                    && (*subject == TriggerConditionPhaseBeganSubject::Any || player_id == controller)
                    // Each seat's first turn comes before anyone's second (R485.6).
                    && (first_turn.is_none() || state.turn.number <= state.turn_order.len() as i64))
        }
        TriggerCondition::ReturnedToHand { subject, here } => {
            matches!(event, GameEvent::ReturnedToHand { player_id, card_id, from }
                if (here.is_none()
                    || matches!(from, Some(Location::Battlefield { id }) if id == source_id || at_battlefield(state, source_id, id)))
                    && subject_matches(subject, card_id, player_id, source_id, controller))
        }
        TriggerCondition::Designated { subject, designation, alone, at_controlled, here } => {
            let GameEvent::Designated { player_id, card_id, designation: given } = event else { return false };
            if designation.is_some_and(|wanted| wanted != *given) {
                return false;
            }
            if !subject_matches(&designated_subject(subject), card_id, player_id, source_id, controller) {
                return false;
            }
            let place = state.permanents.get(card_id).map(|permanent| &permanent.location);
            if here.is_some() {
                let Some(Location::Battlefield { id }) = place else { return false };
                if id != source_id && !at_battlefield(state, source_id, id) {
                    return false;
                }
            }
            if at_controlled.is_some() {
                let Some(Location::Battlefield { id }) = place else { return false };
                if state.battlefields.get(id).and_then(|battlefield| battlefield.controller) != Some(*controller) {
                    return false;
                }
            }
            if alone.is_some() {
                let Some(place) = place else { return false };
                let company = state.permanents.values().any(|other| {
                    other.card_id != *card_id
                        && is_unit(state, &other.card_id)
                        && same_location(&other.location, place)
                        && controller_of(state, &other.card_id) == *player_id
                });
                if company {
                    return false;
                }
            }
            true
        }
        TriggerCondition::Stunned { subject } => {
            // "You stun": the stun's controller is the trigger's. The unit's side
            // is the subject, read off whoever controls it now.
            matches!(event, GameEvent::Stunned { player_id, card_id }
                if player_id == controller
                    && state.permanents.contains_key(card_id)
                    && subject_matches(subject, card_id, &controller_of(state, card_id), source_id, controller))
        }
        TriggerCondition::CombatStarted { .. } => {
            // "Here" is the battlefield itself when the source *is* one, and the
            // battlefield it stands at when the source is a unit — the same reading
            // `battlefieldScored` and `combatWon` already take. Matching only the
            // first meant a unit could never carry this trigger at all: Diana,
            // Lunari's ability had no path to the chain, and nothing said so,
            // because the pool's other user of it is a battlefield.
            matches!(event, GameEvent::CombatOpened { battlefield_id, .. }
                if battlefield_id == source_id || at_battlefield(state, source_id, battlefield_id))
        }

        TriggerCondition::ShowdownOpened { .. } => {
            matches!(event, GameEvent::ShowdownOpened { battlefield_id, .. }
                if battlefield_id == source_id || at_battlefield(state, source_id, battlefield_id))
        }

        TriggerCondition::CombatWon { subject } => {
            matches!(event, GameEvent::CombatResolved { battlefield_id, winner, .. }
                if *winner == Some(*controller)
                    && (*subject == TriggerConditionCombatWonSubject::Controller || at_battlefield(state, source_id, battlefield_id)))
        }
        TriggerCondition::UnitMoved { subject, from_source_location, by_you, from_battlefield, not_to_source, to, from } => {
            let GameEvent::UnitMoved { player_id, card_id, from: moved_from, to: moved_to, by, gear } = event else { return false };
            let source = state.permanents.get(source_id);
            // R830.1.b.2 (2026-10-09) — a non-unit gear moved by an effect is no
            // unit moving: only "when you … move **this**" (The Ball) sees it.
            (gear.is_none() || *subject == TriggerSubject::SelfRef)
                && (by_you.is_none() || *by == Some(*controller))
                && (from_battlefield.is_none() || matches!(moved_from, Location::Battlefield { .. }))
                && (from_source_location.is_none()
                    || (card_id != source_id && source.is_some_and(|source| same_location(moved_from, &source.location))))
                && (not_to_source.is_none() || source.is_none_or(|source| !same_location(moved_to, &source.location)))
                && (to.is_none() || matches!(moved_to, Location::Battlefield { .. }))
                // "from here" is about where the move *started*, so it is read off the
                // event rather than off where the unit stands now.
                && (from.is_none() || matches!(moved_from, Location::Battlefield { id } if id == source_id))
                && subject_matches(subject, card_id, player_id, source_id, controller)
        }
    }
}

/// Yordle Explorer — a card's printed Power pips, every domain and [A] together.
///
/// TypeScript: `engine/src/triggers.ts:1120` (`printedPowerPips`).
pub(crate) fn printed_power_pips(state: &GameState, card_id: &str) -> i64 {
    let Some(card) = state.cards.get(card_id) else { return 0 };
    card.cost.any_power + card.cost.power.values().sum::<i64>()
}

/// Whether a card that has just been played came out of a Facedown Zone. A
/// permanent records it as it enters; a spell is still on the chain when its
/// play is harvested, and its chain item carries it (R811.3).
///
/// TypeScript: `engine/src/triggers.ts:1131` (`playedFromFacedown`).
pub(crate) fn played_from_facedown(state: &GameState, card_id: &str) -> bool {
    if let Some(permanent) = state.permanents.get(card_id) {
        return permanent.played_from == Some(PlaySource::Facedown);
    }
    state.chain.iter().any(|item| matches!(item, ChainItem::Spell { card_id: id, played_from: Some(PlaySource::Facedown), .. } if id == card_id))
}

/// The zone a just-played card came from. The event notes it as the card is
/// played (R359.3.f.3); a permanent or a chain item is asked only for an event
/// that predates the note. A card with no record at all was played from
/// somewhere no `PlaySource` names — Thrill of the Hunt's banishment — which is
/// certainly not the hand.
///
/// TypeScript: `engine/src/triggers.ts:1149` (`playedFromZone`).
pub(crate) fn played_from_zone(state: &GameState, event: &PlayedFromZoneEvent) -> Option<PlaySource> {
    let (card_id, from) = match event {
        PlayedFromZoneEvent::UnitPlayed { card_id, from, .. } | PlayedFromZoneEvent::SpellCompleted { card_id, from, .. } => (card_id, from),
    };
    if from.is_some() {
        return *from;
    }
    if let Some(permanent) = state.permanents.get(card_id) {
        return permanent.played_from;
    }
    for item in &state.chain {
        if let ChainItem::Spell { card_id: id, played_from, .. } = item {
            if id == card_id {
                return *played_from;
            }
        }
    }
    None
}

/// `Extract<GameEvent, { type: "unitPlayed" | "spellPlayed" }>` as the
/// generated `PlayedFromZoneEvent`: the same event, field for field. Only
/// called with one of the two.
fn played_event_of(event: &GameEvent) -> PlayedFromZoneEvent {
    match event {
        GameEvent::UnitPlayed { player_id, card_id, location, from, token, no_play_effects } => PlayedFromZoneEvent::UnitPlayed {
            player_id: *player_id,
            card_id: card_id.clone(),
            location: location.clone(),
            from: *from,
            token: *token,
            no_play_effects: *no_play_effects,
        },
        GameEvent::SpellCompleted { player_id, card_id, from, spent_energy } => {
            PlayedFromZoneEvent::SpellCompleted { player_id: *player_id, card_id: card_id.clone(), from: *from, spent_energy: *spent_energy }
        }
        _ => unreachable!("played_event_of: not a play event"),
    }
}

/// What an event is *about*, for a trigger whose effect says "it".
///
/// TypeScript: `engine/src/triggers.ts:1165` (`subjectOf`).
pub(crate) fn subject_of(event: &GameEvent) -> Vec<Str> {
    // Riven, Deserter's "another friendly unit becomes exhausted": the event
    // names several, and the harvest hands this one of them at a time.
    if let GameEvent::Exhausted { card_ids, .. } = event {
        return card_ids.clone();
    }
    match event_card_id(event) {
        Some(card_id) => vec![card_id.into()],
        None => Vec::new(),
    }
}

/// Everything that could be watching. Permanents, battlefields and each player's
/// Champion Legend are the live sources; a killed permanent is included via the
/// event itself, because R428.1.a.1.b puts a death trigger on the chain even
/// though its source has already left the board.
///
/// TypeScript: `engine/src/triggers.ts:1202` (`triggerSources`).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn trigger_sources(state: &GameState, events: &[GameEvent]) -> Vec<TriggerSource> {
    let mut sources = board_sources(state);
    off_board_sources(state, events, &mut sources);
    sources
}

/// A source with nothing on it but its id and controller.
fn plain_source(source_id: Str, controller: PlayerId) -> TriggerSource {
    TriggerSource { source_id, controller, location: None, might: None, alone: None, abilities: None, unheld: None, only: None, killed: None, uses: None }
}

/// `triggerSources` for a harvest: of the board, only what has a triggered
/// ability, since nothing else can come of the rest; kept per set of memo inputs.
fn listening_sources(state: &GameState, events: &[GameEvent]) -> Vec<TriggerSource> {
    let board = crate::layers::memo_slot(
        state,
        |entry| &mut entry.listeners,
        || {
            let mut listening = board_sources(state);
            listening.retain(|source| abilities_of(state, &source.source_id).iter().any(|ability| matches!(ability, Ability::Triggered { .. })));
            std::rc::Rc::new(listening)
        },
    );
    let mut sources = (*board).clone();
    off_board_sources(state, events, &mut sources);
    sources
}

/// The permanents, then the legends, then the battlefields.
fn board_sources(state: &GameState) -> Vec<TriggerSource> {
    let source = plain_source;
    let mut sources: Vec<TriggerSource> =
        state.permanents.values().map(|permanent| source(permanent.card_id, controller_of(state, &permanent.card_id))).collect();

    // R107.4.c — the Champion Legend in the Legend Zone is a Game Object, and it
    // never leaves (R107.4.d), so its abilities are always watching. It is not a
    // permanent, so its controller is the player whose zone it sits in rather
    // than anything `controllerOf` could tell us.
    // R107.4.d.1 (2026-10-09) — a legend added to the Legend Zone (Neeko,
    // Blending In) watches as the Champion Legend does, while it is there.
    for player in state.players.values() {
        for legend_id in legends_in(player) {
            sources.push(source(legend_id, player.id));
        }
    }

    for battlefield_id in &state.battlefield_order {
        let controller = state.battlefields.get(battlefield_id).and_then(|battlefield| battlefield.controller);
        // R190.6.d — with no controller, "you" refers to nobody and the ability's
        // instructions are ignored, so an uncontrolled battlefield watches nothing.
        match controller {
            Some(controller) => sources.push(source(*battlefield_id, controller)),
            None => {
                // R190.6.b — unless the ability needs no "you" or names its own player;
                // then the Turn Player stands in as its controller.
                sources.push(TriggerSource { unheld: Some(True), ..source(*battlefield_id, state.turn.player) });
            }
        }
    }
    sources
}

thread_local! {
    /// Which cards of a game's `cards` trigger from the trash or the Main Deck:
    /// nearly always none, and otherwise every harvest walks both whole decks.
    static ZONE_WATCHERS: std::cell::RefCell<Option<(Shared<IndexMap<Str, Shared<CardInstance>>>, bool)>> = const { std::cell::RefCell::new(None) };
}

fn any_zone_watchers(state: &GameState) -> bool {
    ZONE_WATCHERS.with(|known| {
        let mut known = known.borrow_mut();
        if let Some((cards, any)) = known.as_ref() {
            if Shared::ptr_eq(cards, &state.cards) {
                return *any;
            }
        }
        let any = state.cards.values().any(|card| {
            card.abilities.iter().any(|ability| matches!(ability, Ability::Triggered { from_trash, from_deck, .. } if from_trash.is_some() || from_deck.is_some()))
        });
        *known = Some((state.cards.clone(), any));
        any
    })
}

/// What can trigger from off the board: what the events say left it, and cards
/// in other zones.
fn off_board_sources(state: &GameState, events: &[GameEvent], sources: &mut Vec<TriggerSource>) {
    let source = plain_source;
    for event in events {
        if let GameEvent::UnitKilled { player_id, card_id, location, alone, might, abilities, .. } = event {
            sources.push(TriggerSource {
                location: Some(location.clone()),
                might: Some(*might),
                alone: *alone,
                abilities: Some(abilities.clone()),
                killed: Some(True),
                ..source(*card_id, *player_id)
            });
        }
        // Runeblade Anvil — "when this leaves the board", for a way out that is
        // not a death: the rules text it had on the board (R124: it is a new
        // object now), of which only that trigger still watches anything.
        if let GameEvent::LeftBoard { player_id, card_id, location, abilities } = event {
            sources.push(TriggerSource {
                location: Some(location.clone()),
                abilities: Some(abilities.clone()),
                only: Some(TriggerSourceOnly::LeftBoard),
                ..source(*card_id, *player_id)
            });
        }
        // Scrapheap — "when this is discarded": a card in the trash can watch
        // its own discard, and only that (R383.2.c.1).
        if let GameEvent::CardDiscarded { player_id, card_id } = event {
            let own: Vec<Ability> = state
                .cards
                .get(card_id)
                .map(|card| card.abilities.as_slice())
                .unwrap_or(&[])
                .iter()
                .filter(|ability| {
                    matches!(ability, Ability::Triggered { trigger: TriggerCondition::CardDiscarded { subject: TriggerSubject::SelfRef }, .. })
                })
                .cloned()
                .collect();
            if !own.is_empty() {
                sources.push(TriggerSource { abilities: Some(own), ..source(*card_id, *player_id) });
            }
        }
    }

    // Abilities that work from a zone other than the board: Super Mega Death
    // Rocket! from the trash, Nocturne, Horrifying from the Main Deck. Only the
    // abilities marked for that zone are read there.
    if any_zone_watchers(state) {
        for player_id in state.turn_order.iter() {
            let Some(seat) = state.players.get(player_key(player_id)) else { continue };
            for (from_trash, cards) in [(true, &seat.trash), (false, &seat.main_deck)] {
                for card_id in cards {
                    let own: Vec<Ability> = state
                        .cards
                        .get(card_id)
                        .map(|card| card.abilities.as_slice())
                        .unwrap_or(&[])
                        .iter()
                        .filter(|ability| match ability {
                            Ability::Triggered { from_trash: trash, from_deck: deck, .. } => {
                                if from_trash {
                                    trash.is_some()
                                } else {
                                    deck.is_some()
                                }
                            }
                            _ => false,
                        })
                        .cloned()
                        .collect();
                    if !own.is_empty() {
                        sources.push(TriggerSource { abilities: Some(own), ..source(*card_id, *player_id) });
                    }
                }
            }
        }
    }

    // Rally the Troops — "When a friendly unit is played this turn, buff it."
    // A trigger a resolved spell left on its player for a while: watched for as
    // long as the modifier lasts (R317.2.c ends it), named by the card that made
    // it, and controlled by the player it was given to.
    for modifier in &state.modifiers {
        let Modification::PlayerTrigger { ability, source_id, times, .. } = &modifier.modification else { continue };
        if !is_seated(state, Some(&modifier.target_id)) {
            continue;
        }
        let controller = parse_player(&modifier.target_id).expect("a seated player id");
        sources.push(TriggerSource {
            abilities: Some(vec![(**ability).clone()]),
            // R383.1 — "the next three times": counted per grant, by its id.
            uses: times.map(|most| TriggerSourceUses { key: format!("uses:{}", modifier.id).into(), most }),
            ..source(*source_id, controller)
        });
    }
}

/// How many "hold effects here trigger an additional time" `player` has at `battlefieldId`.
///
/// TypeScript: `engine/src/triggers.ts:1321` (`holdEchoes`).
pub(crate) fn hold_echoes(state: &GameState, player: &PlayerId, battlefield_id: &str, on: Option<&HoldEchoesOn>) -> i64 {
    // Red Brambleback — "Your conquer effects for conquering here …".
    let wanted = match on.copied().unwrap_or(HoldEchoesOn::HoldHere) {
        HoldEchoesOn::HoldHere => AbilityTriggerEchoOn::HoldHere,
        HoldEchoesOn::ConquerHere => AbilityTriggerEchoOn::ConquerHere,
    };
    let mut echoes = 0;
    for permanent in state.permanents.values() {
        if !matches!(&permanent.location, Location::Battlefield { id } if id == battlefield_id) {
            continue;
        }
        if controller_of(state, &permanent.card_id) != *player {
            continue;
        }
        for ability in abilities_of(state, &permanent.card_id).iter() {
            if matches!(ability, Ability::TriggerEcho { on } if *on == wanted) {
                echoes += 1;
            }
        }
    }
    echoes
}

/// TypeScript: `engine/src/triggers.ts:1339` (`collectTriggers`).
pub fn collect_triggers(state: &GameState, events: &[GameEvent]) -> Vec<ChainItem> {
    harvest_triggers(state, events).items
}

/// What `condition.on` says, as the `only` a source can carry.
pub(crate) fn trigger_on(condition: &TriggerCondition) -> TriggerSourceOnly {
    match condition {
        TriggerCondition::UnitPlayed { .. } => TriggerSourceOnly::UnitPlayed,
        TriggerCondition::SpellPlayed { .. } => TriggerSourceOnly::SpellPlayed,
        TriggerCondition::CardPlayed { .. } => TriggerSourceOnly::CardPlayed,
        TriggerCondition::Exhausted { .. } => TriggerSourceOnly::Exhausted,
        TriggerCondition::MightReduced { .. } => TriggerSourceOnly::MightReduced,
        TriggerCondition::BuffSpent { .. } => TriggerSourceOnly::BuffSpent,
        TriggerCondition::CombatStarted { .. } => TriggerSourceOnly::CombatStarted,
        TriggerCondition::ShowdownOpened { .. } => TriggerSourceOnly::ShowdownOpened,
        TriggerCondition::PermanentKilled { .. } => TriggerSourceOnly::PermanentKilled,
        TriggerCondition::LeftBoard { .. } => TriggerSourceOnly::LeftBoard,
        TriggerCondition::Stunned { .. } => TriggerSourceOnly::Stunned,
        TriggerCondition::AttachedTo { .. } => TriggerSourceOnly::AttachedTo,
        TriggerCondition::Buffed { .. } => TriggerSourceOnly::Buffed,
        TriggerCondition::CardDiscarded { .. } => TriggerSourceOnly::CardDiscarded,
        TriggerCondition::CardsSeen { .. } => TriggerSourceOnly::CardsSeen,
        TriggerCondition::CardDrawn { .. } => TriggerSourceOnly::CardDrawn,
        TriggerCondition::RuneRecycled { .. } => TriggerSourceOnly::RuneRecycled,
        TriggerCondition::CardRecycled { .. } => TriggerSourceOnly::CardRecycled,
        TriggerCondition::RevealedFromDeck { .. } => TriggerSourceOnly::RevealedFromDeck,
        TriggerCondition::Banished { .. } => TriggerSourceOnly::Banished,
        TriggerCondition::BecameMighty { .. } => TriggerSourceOnly::BecameMighty,
        TriggerCondition::Damaged { .. } => TriggerSourceOnly::Damaged,
        TriggerCondition::MightReached { .. } => TriggerSourceOnly::MightReached,
        TriggerCondition::UnitChosen { .. } => TriggerSourceOnly::UnitChosen,
        TriggerCondition::ReturnedToHand { .. } => TriggerSourceOnly::ReturnedToHand,
        TriggerCondition::Readied { .. } => TriggerSourceOnly::Readied,
        TriggerCondition::CardHidden { .. } => TriggerSourceOnly::CardHidden,
        TriggerCondition::CombatEnded { .. } => TriggerSourceOnly::CombatEnded,
        TriggerCondition::AbilityPaid { .. } => TriggerSourceOnly::AbilityPaid,
        TriggerCondition::AbilityActivated { .. } => TriggerSourceOnly::AbilityActivated,
        TriggerCondition::Empowered { .. } => TriggerSourceOnly::Empowered,
        TriggerCondition::BattlefieldScored { .. } => TriggerSourceOnly::BattlefieldScored,
        TriggerCondition::PhaseBegan { .. } => TriggerSourceOnly::PhaseBegan,
        TriggerCondition::Designated { .. } => TriggerSourceOnly::Designated,
        TriggerCondition::CombatWon { .. } => TriggerSourceOnly::CombatWon,
        TriggerCondition::UnitMoved { .. } => TriggerSourceOnly::UnitMoved,
    }
}

/// `Extract<Ability, { kind: "triggered" }>` as the generated `TriggeredAbility`
/// (a chain item stores the latter): the same ability, field for field.
pub(crate) fn triggered_of(ability: &Ability) -> Option<TriggeredAbility> {
    let Ability::Triggered {
        trigger,
        from_trash,
        from_deck,
        each_event,
        requires,
        effect,
        modes,
        distinct_modes,
        modes_once_per_turn,
        optional,
        targeting,
        targets_subject,
        targets_source,
        targets_banished_with,
        costs,
        once_per_turn,
        controller_is_event_player,
        uncontrolled,
    } = ability
    else {
        return None;
    };
    Some(TriggeredAbility {
        kind: TriggeredAbilityKind::Triggered,
        trigger: trigger.clone(),
        from_trash: *from_trash,
        from_deck: *from_deck,
        each_event: *each_event,
        requires: requires.clone(),
        effect: effect.clone(),
        modes: modes.clone(),
        distinct_modes: *distinct_modes,
        modes_once_per_turn: *modes_once_per_turn,
        optional: *optional,
        targeting: targeting.clone(),
        targets_subject: *targets_subject,
        targets_source: *targets_source,
        targets_banished_with: *targets_banished_with,
        costs: costs.clone(),
        once_per_turn: *once_per_turn,
        controller_is_event_player: *controller_is_event_player,
        uncontrolled: *uncontrolled,
    })
}

/// R383.3.d.1 — when several trigger at once, the turn player adds theirs first,
/// then the other player. Order within one player's own set is that player's
/// choice; board order is used, which is one of the legal orderings.
///
/// TypeScript: `engine/src/triggers.ts:1343` (`harvestTriggers`).
/// Where `inciting` falls among `events`. An `exhausted` event read one object
/// at a time is a copy (`harvest_triggers`), so it is found by what it names.
fn event_order(events: &[GameEvent], inciting: &GameEvent) -> i64 {
    // `inciting` is an element of `events` unless it is such a copy: by address,
    // as `indexOf` is by identity.
    if let Some(index) = events.iter().position(|event| std::ptr::eq(event, inciting)) {
        return index as i64;
    }
    if let GameEvent::Exhausted { card_ids, .. } = inciting {
        return events
            .iter()
            .position(|event| matches!(event, GameEvent::Exhausted { card_ids: all, .. } if all.contains(&card_ids[0])))
            .map_or(-1, |index| index as i64);
    }
    -1
}

/// Vendetta FAQ (2026-08-14), R370.1.b.1 — Svellsongur's and Shady Spectacles'
/// copy comes after the attach event it replaces it with, so text copied by this
/// attach is too late to see it: Aphelios does not trigger twice for his own
/// Svellsongur, and a unit that has just become his copy does not trigger at all.
/// Earlier Svellsongurs' copies are there already, so only the last copy of the
/// ability is passed over.
fn copied_by_this_attach(state: &GameState, event: &GameEvent, trigger: &TriggerCondition, printed: &Ability, abilities: &[Ability], index: usize) -> bool {
    let GameEvent::Attached { card_id, to, .. } = event else { return false };
    if !matches!(trigger, TriggerCondition::AttachedTo { .. }) {
        return false;
    }
    let Some(gear) = state.cards.get(card_id.as_str()).and_then(|card| card.attachment.as_ref()) else { return false };
    if gear.copies_linked_unit.is_some() && state.permanents.get(card_id.as_str()).and_then(|p| p.linked_copy.as_ref()).is_some_and(|linked| linked.host == *to) {
        return true;
    }
    if gear.copies_host_text.is_none() {
        return false;
    }
    abilities.iter().rposition(|each| each == printed) == Some(index)
}

pub fn harvest_triggers(state: &GameState, events: &[GameEvent]) -> TriggerHarvest {
    let mut found: Vec<(PlayerId, ChainItem, i64)> = Vec::new();
    // Copied only when a count changes, as in TypeScript: the layers' memo is keyed
    // on it.
    let mut counts: Shared<IndexMap<Str, i64>> = state.triggered_this_turn.clone();

    for TriggerSource { source_id, controller, location, might, alone, abilities, unheld, only, killed, uses } in listening_sources(state, events) {
        let source_id = source_id.as_str();
        // A killed source uses the rules text noted before it left the board;
        // anything still there is read live through the layers.
        let mut harvest_one = |ability: &TriggeredAbility, index: usize, inciting: &GameEvent, counts: &mut Shared<IndexMap<Str, i64>>| {
            // Abandoned Hall's "when a player plays a spell, **they** may…" — the
            // ability belongs to whoever acted, and every "you" in it follows.
            // A death's player is its controller as it died (Black Rose Sanctum's
            // "a unit they control dies ... they play"), which the event names
            // only when that is not its owner.
            let actor: PlayerId = match (ability.controller_is_event_player.is_some(), event_player_id(inciting)) {
                (true, Some(player_id)) => match inciting {
                    GameEvent::UnitKilled { controller: died_under, .. } => died_under.unwrap_or(player_id),
                    _ => player_id,
                },
                _ => controller,
            };

            // R383.3.e.1 — already performed its allowance this turn, so it "does
            // not trigger" rather than triggering and doing nothing. An ability
            // that belongs to whichever player acted (The Dreaming Tree's "the
            // first time each turn … they draw") keeps an allowance per player.
            let tally = if ability.controller_is_event_player.is_some() {
                format!("{source_id}#{index}:{}", player_key(&actor))
            } else {
                format!("{source_id}#{index}")
            };
            if ability.once_per_turn.is_some() && counts.get(tally.as_str()).copied().unwrap_or(0) >= 1 {
                return;
            }
            // Fanfare — "the next three times": spent, it no longer triggers.
            if let Some(uses) = &uses {
                if counts.get(&uses.key).copied().unwrap_or(0) >= uses.most {
                    return;
                }
            }

            let event_location = location_named_by(inciting);
            // R383.2.a.1 — the gate is part of the Condition, so a false one means
            // the ability never triggered at all rather than resolving to nothing.
            if let Some(requires) = &ability.requires {
                let context = ConditionContext {
                    controller: actor,
                    source_id: source_id.into(),
                    // Targets are chosen at finalization (R355.5), so a gate can only ask
                    // about the source and the board.
                    targets: Vec::new(),
                    source_location: location.clone(),
                    // Lonely Poro's gate: alone as it died, not as the board is now.
                    source_alone: alone,
                    paid_additional_cost: None,
                    played_from: None,
                    // Piltover Enforcer's "if you assigned … excess damage" there.
                    event_location: event_location.clone(),
                    // Unsung Hero's "if I was [Mighty]": its Might as it died.
                    source_might: might,
                    shown_off: None,
                };
                if !holds(state, requires, &context) {
                    return;
                }
            }

            if ability.once_per_turn.is_some() {
                let next = counts.get(tally.as_str()).copied().unwrap_or(0) + 1;
                counts.insert(tally.clone().into(), next);
            }
            if let Some(uses) = &uses {
                let next = counts.get(&uses.key).copied().unwrap_or(0) + 1;
                counts.insert(uses.key.clone(), next);
            }

            // "There" — the battlefield the inciting event names, for the abilities
            // whose effect points at it rather than at their own source.
            // R359.3.f.3 — information a trigger reads off its condition is noted
            // when the condition is fulfilled, not when the ability resolves. Where
            // a unit moved *from* is gone by then.
            let move_endpoints = match inciting {
                GameEvent::UnitMoved { from, to, .. } => Some(vec![from.clone(), to.clone()]),
                _ => None,
            };
            let subjects = subject_of(inciting);

            let targets: Vec<Str> = if ability.targets_subject.is_some() {
                subjects.clone()
            } else if ability.targets_source.is_some() {
                vec![source_id.into()]
            } else if ability.targets_banished_with.is_some() {
                state.permanents.get(source_id).and_then(|permanent| permanent.banished_with.clone()).unwrap_or_default()
            } else {
                Vec::new()
            };
            found.push((
                actor,
                ChainItem::Trigger {
                    source_id: source_id.into(),
                    ability: ability.clone(),
                    controller: actor,
                    targets,
                    optional_resolved: None,
                    mode: None,
                    costs_paid: None,
                    cost_choices: None,
                    source_location: location.clone(),
                    event_location,
                    move_endpoints,
                    event_subjects: if subjects.is_empty() { None } else { Some(subjects) },
                    source_might: might,
                    source_alone: alone,
                    // R832.1.d (2026-10-09) — what its source showed off as it was
                    // played, for "if you showed off" and what that text reads.
                    shown_off: state.permanents.get(source_id).and_then(|permanent| permanent.shown_off.clone()),
                    // R811.1.d.3 — a play effect of a permanent played from facedown
                    // chooses at the battlefield it was played to, as the play named it.
                    hidden_at: hidden_play_effect_battlefield(ability, inciting),
                    hidden_free: None,
                },
                event_order(events, inciting),
            ));

            // Each echo is the item just found, again (`{ ...last.item }`).
            fn echo(found: &mut Vec<(PlayerId, ChainItem, i64)>, echoes: i64) {
                let last = found.last().expect("the item just found").clone();
                for _ in 0..echoes {
                    found.push(last.clone());
                }
            }
            // Blue Sentinel — "Your hold effects for holding here trigger an
            // additional time": the same item again, once per such ability there.
            // [Deploy]'s "when an opponent holds here" is no hold effect of its
            // controller's, who did not hold: it is never echoed.
            let their_hold = matches!(&ability.trigger, TriggerCondition::BattlefieldScored { by: Some(TriggerConditionBattlefieldScoredBy::Opponent), .. });
            if let GameEvent::BattlefieldScored { battlefield_id, method: ScoreMethod::Hold, .. } = inciting {
                if !their_hold {
                    echo(&mut found, hold_echoes(state, &actor, battlefield_id, None));
                }
            }
            // Red Brambleback — "Your conquer effects for conquering here trigger an
            // additional time" (R383.3): the conquer form of the same echo.
            if let GameEvent::BattlefieldScored { battlefield_id, method: ScoreMethod::Conquer, .. } = inciting {
                echo(&mut found, hold_echoes(state, &actor, battlefield_id, Some(&HoldEchoesOn::ConquerHere)));
            }
            // Karthus, Eternal — "Your [Deathknell] effects trigger an additional
            // time". R808.1.c makes a Deathknell "when I die", so any trigger on its
            // own source's death counts. R808.1.d.2 adds that trigger "before the
            // card ... is moved to the trash", so the count is the one noted on the
            // kill, off the board as it stood before any unit of that kill left it:
            // a Karthus dying in the same combat or to the same instruction still
            // doubles the Deathknells dying beside him (R370.4 gives a replacement
            // effect leaving with its events the same reach). One killed by an
            // earlier action is gone and adds nothing.
            if let GameEvent::UnitKilled { card_id, deathknell_echoes, .. } = inciting {
                if card_id == source_id && matches!(&ability.trigger, TriggerCondition::PermanentKilled { subject: TriggerSubject::SelfRef, .. }) {
                    echo(&mut found, deathknell_echoes.unwrap_or(0));
                }
            }
        };

        let live;
        let abilities: &[Ability] = match &abilities {
            Some(abilities) => abilities,
            None => {
                live = abilities_of(state, source_id);
                &live
            }
        };
        for (index, printed) in abilities.iter().enumerate() {
            let Ability::Triggered { trigger, uncontrolled, each_event, .. } = printed else { continue };
            if unheld.is_some() && uncontrolled.is_none() {
                continue;
            }
            if only.is_some_and(|only| trigger_on(trigger) != only) {
                continue;
            }
            // "When another friendly unit becomes exhausted" is asked of each unit
            // an `exhausted` event names, so the event is read one object at a
            // time; "three or more at the same time" (`atLeast`) reads it whole.
            let per_object = matches!(trigger, TriggerCondition::Exhausted { at_least: None, .. });
            let split: Vec<GameEvent>;
            let scanned: &[GameEvent] = if per_object {
                split = events
                    .iter()
                    .flat_map(|event| match event {
                        GameEvent::Exhausted { player_id, card_ids } if card_ids.len() > 1 => card_ids
                            .iter()
                            .map(|card_id| GameEvent::Exhausted { player_id: *player_id, card_ids: vec![card_id.clone()] })
                            .collect::<Vec<_>>(),
                        _ => vec![event.clone()],
                    })
                    .collect();
                &split
            } else {
                events
            };
            let matching: Vec<&GameEvent> = scanned
                .iter()
                .filter(|event| {
                    (killed.is_none() || matches!(event, GameEvent::UnitKilled { card_id, .. } if card_id == source_id))
                        && matches(state, trigger, event, source_id, &controller, Some(events))
                        && !copied_by_this_attach(state, event, trigger, printed, abilities, index)
                })
                .collect();
            // Imperial Decree — "When any unit takes damage": one trigger for each
            // matching event rather than one for the batch (`eachEvent`).
            // Each play is its own event (R350.1), so "when you play a unit"
            // triggers once per unit played: an effect that plays two tokens
            // (R185.2.a) is two plays, where a card is only ever one. Each unit
            // becoming exhausted, and each unit whose Might is reduced, is likewise
            // its own occurrence of the condition. "When you play a card" and "when
            // you play a spell" too: Chronobreak plays several units back in one
            // resolution, and each is a card played.
            if matching.is_empty() {
                continue;
            }
            let Some(ability) = triggered_of(printed) else { continue };
            let per_event = each_event.is_some()
                || matches!(
                    trigger,
                    TriggerCondition::UnitPlayed { .. } | TriggerCondition::CardPlayed { .. } | TriggerCondition::SpellPlayed { .. } | TriggerCondition::MightReduced { .. }
                )
                || per_object;
            let take = if per_event { matching.len() } else { matching.len().min(1) };
            for inciting in &matching[..take] {
                harvest_one(&ability, index, inciting, &mut counts);
            }
        }
    }

    // Radiance FAQ (2026-10-26), item 9 (R203) — triggers go on the chain in the
    // order of the events that fired them: a Standard Move's exhaust triggers,
    // from its cost, before its move triggers. Stable, so triggers of one event
    // stay in source order.
    found.sort_by_key(|(_, _, at)| *at);
    let turn_player = state.turn.player;
    let mut items: Vec<ChainItem> = found.iter().filter(|(controller, _, _)| *controller == turn_player).map(|(_, item, _)| item.clone()).collect();
    items.extend(found.iter().filter(|(controller, _, _)| *controller != turn_player).map(|(_, item, _)| item.clone()));
    TriggerHarvest { items, triggered_this_turn: counts }
}

/// Checked against the TypeScript oracle: `tests/triggers/` holds the cases
/// (`fixture.json`, made by `gen-fixture.ts` from the calls the engine makes
/// on the golden scenarios) and this test module, kept there beside its data.
/// It covers `events.rs` and `tasks.rs` too.
#[cfg(test)]
#[path = "../tests/triggers/oracle.rs"]
mod oracle;
