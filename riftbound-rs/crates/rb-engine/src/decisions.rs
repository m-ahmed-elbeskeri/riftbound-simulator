//! Port of `engine/src/decisions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(clippy::too_many_arguments)]

use indexmap::IndexSet;

use crate::chain::chain_item_card_id;
use crate::cost::{domain_key, parse_player, player_key};
use crate::layers::{chars, characteristics_of, controller_of, is_unit, might_of, tags_of, targeting_restricted};
use crate::prelude::*;
use crate::state::{legend_empowered, legend_exhausted, legends_of, opponents_of, same_location, seat_of, turn_order_from};

/// What an optional filter is answered with when it is declined.
///
/// TypeScript: `engine/src/decisions.ts:514` (`NO_TARGET`).
pub const NO_TARGET: &str = "none";

/// `chosen[index]` for a JS array: anything outside it is `undefined`.
fn at(chosen: &[Str], index: i64) -> Option<&Str> {
    if index < 0 {
        return None;
    }
    chosen.get(index as usize)
}

/// A chain item's controller, either kind.
fn item_controller(item: &ChainItem) -> PlayerId {
    match item {
        ChainItem::Spell { controller, .. } => *controller,
        ChainItem::Trigger { controller, .. } => *controller,
        ChainItem::Ability { controller, .. } => *controller,
    }
}

/// A chain item's own R355 choices, as `targets` holds them.
fn item_targets(item: &ChainItem) -> &Vec<Str> {
    match item {
        ChainItem::Spell { targets, .. } => targets,
        ChainItem::Trigger { targets, .. } => targets,
        ChainItem::Ability { targets, .. } => targets,
    }
}

/// What the item chose: none for a trigger whose object was named by its
/// condition rather than chosen (`targetsSubject`, `targetsSource`).
fn item_picks(item: &ChainItem) -> &[Str] {
    match item {
        ChainItem::Trigger { ability, .. } if ability.targets_subject.is_some() || ability.targets_source.is_some() => &[],
        _ => item_targets(item),
    }
}

/// A target filter's `type` as the card type it matches, if it names one.
fn filter_card_type(t: TargetFilterType) -> Option<CardType> {
    match t {
        TargetFilterType::Unit => Some(CardType::Unit),
        TargetFilterType::Gear => Some(CardType::Gear),
        TargetFilterType::Battlefield => Some(CardType::Battlefield),
        TargetFilterType::Legend => Some(CardType::Legend),
        TargetFilterType::SpellOnChain | TargetFilterType::Player | TargetFilterType::Location | TargetFilterType::TrashUnit => None,
    }
}

fn or_type_card(t: TargetFilterOrType) -> CardType {
    match t {
        TargetFilterOrType::Unit => CardType::Unit,
        TargetFilterOrType::Gear => CardType::Gear,
    }
}

/// TypeScript: `engine/src/decisions.ts:516` (`legalTargets`).
pub fn legal_targets(state: &GameState, controller: &PlayerId, filter: &TargetFilter, source_id: Option<&str>, event_location: Option<&Location>, move_endpoints: Option<&[Location]>, event_subjects: Option<&[Str]>, chosen_so_far: Option<&[Str]>) -> Vec<Str> {
    let subjects = event_subjects.unwrap_or(&[]);
    let chosen = chosen_so_far.unwrap_or(&[]);
    let mut candidates = legal_subjects(state, controller, filter, source_id, event_location, move_endpoints);
    if filter.or_facedown.is_some() {
        candidates.extend(own_facedown(state, controller));
    }
    let mut found: Vec<Str> = candidates
        .into_iter()
        .filter(|id| !(filter.exclude_event_subject.is_some() && subjects.contains(id)))
        .filter(|id| relative_to_earlier(state, filter, id, chosen))
        .collect();
    // R355.8 — declining is one of the valid choices, so it belongs in the list
    // the prompt offers rather than being a separate question.
    if filter.optional.is_some() {
        found.push(NO_TARGET.to_string().into());
    }
    found
}

/// Pack of Wonders — the facedown cards `controller` may choose. R421.4 makes
/// the reveal a prerequisite of a facedown card changing zones, so one that
/// cannot be revealed where it is (Noxus Saboteur) cannot be chosen to leave.
///
/// TypeScript: `engine/src/decisions.ts` (`ownFacedown`).
fn own_facedown(state: &GameState, controller: &PlayerId) -> Vec<Str> {
    let mut zones: Vec<Str> = state.facedown.keys().cloned().collect();
    if let Some(extra) = &state.facedown_extra {
        for id in extra.keys() {
            if !zones.contains(id) {
                zones.push(id.clone());
            }
        }
    }
    let mut out: Vec<Str> = Vec::new();
    for battlefield_id in zones {
        if crate::restrictions::cannot_be_revealed(state, controller, &battlefield_id) {
            continue;
        }
        if let Some(entry) = state.facedown.get(&battlefield_id) {
            if entry.controller == *controller {
                out.push(entry.card_id.clone());
            }
        }
        if let Some(more) = state.facedown_extra.as_ref().and_then(|extra| extra.get(&battlefield_id)) {
            for entry in more {
                if entry.controller == *controller {
                    out.push(entry.card_id.clone());
                }
            }
        }
    }
    out
}

/// The half of a filter that is about an earlier choice rather than the board.
/// With the earlier choice not yet made — `legalActions` enumerating the first
/// position — nothing is known to rule a candidate out.
///
/// TypeScript: `engine/src/decisions.ts:554` (`relativeToEarlier`).
pub(crate) fn relative_to_earlier(state: &GameState, filter: &TargetFilter, id: &str, chosen: &[Str]) -> bool {
    let where_is = |index: Option<i64>| -> Option<Location> {
        let earlier = at(chosen, index?)?;
        // Dragon's Rage — "at its destination": an earlier choice that is a place
        // (a battlefield, or a base named by its player) rather than a unit.
        if state.battlefields.contains_key(earlier.as_str()) {
            return Some(Location::Battlefield { id: earlier.clone() });
        }
        if state.players.contains_key(earlier.as_str()) {
            if let Some(player) = parse_player(earlier) {
                return Some(Location::Base { player });
            }
        }
        state.permanents.get(earlier.as_str()).map(|p| p.location.clone())
    };
    let location_of = |id: &str| state.permanents.get(id).map(|p| &p.location);

    if let Some(same_location_as) = filter.same_location_as {
        let there = where_is(Some(same_location_as));
        let here = location_of(id);
        if at(chosen, same_location_as).is_some() {
            let (Some(there), Some(here)) = (there, here) else {
                return false;
            };
            if !same_location(&there, here) {
                return false;
            }
        }
    }
    if let Some(chooses_only_friendly_at) = filter.chooses_only_friendly_at {
        if let Some(unit) = at(chosen, chooses_only_friendly_at) {
            let Some(item) = state.chain.iter().find(|each| chain_item_card_id(each) == id) else {
                return false;
            };
            let picks = item_picks(item);
            if !picks.contains(unit) {
                return false;
            }
            let side = controller_of(state, unit);
            let others = picks.iter().filter(|pick| {
                *pick != unit
                    && state.permanents.contains_key(pick.as_str())
                    && is_unit(state, pick)
                    && controller_of(state, pick) == side
            });
            if others.count() > 0 {
                return false;
            }
        }
    }
    if let Some(same_controller_as) = filter.same_controller_as {
        if let Some(earlier) = at(chosen, same_controller_as) {
            if state.permanents.contains_key(earlier.as_str()) && controller_of(state, earlier) != controller_of(state, id) {
                return false;
            }
        }
    }
    if let Some(attached_to_chosen) = filter.attached_to_chosen {
        if let Some(earlier) = at(chosen, attached_to_chosen) {
            if state.permanents.get(id).and_then(|p| p.attached_to.as_ref()) != Some(earlier) {
                return false;
            }
        }
    }
    // Public Execution — "with less Might than it": both read through the
    // layers as they stand (R355.9.b), and again on resolution (R359.3.e.2).
    if let Some(less_might_than) = filter.less_might_than {
        if let Some(earlier) = at(chosen, less_might_than) {
            if !state.permanents.contains_key(earlier.as_str()) {
                return false;
            }
            if might_of(state, id) >= might_of(state, earlier) {
                return false;
            }
        }
    }
    if let Some(not_chosen) = filter.not_chosen {
        if at(chosen, not_chosen).is_some_and(|earlier| earlier == id) {
            return false;
        }
    }
    // Bottled Constellation — "kill 3 other friendly units and/or gear": three
    // different ones, so none of the earlier choices again.
    if filter.distinct.is_some() && chosen.iter().any(|each| each == id) {
        return false;
    }
    if let Some(not_at) = filter.not_at {
        if at(chosen, not_at).is_some() {
            let there = where_is(Some(not_at));
            let here = location_of(id);
            if let (Some(there), Some(here)) = (there, here) {
                if same_location(&there, here) {
                    return false;
                }
            }
        }
    }
    if let Some(to_or_from_base_of) = filter.to_or_from_base_of {
        let unit = at(chosen, to_or_from_base_of);
        let from = unit.and_then(|unit| location_of(unit));
        if let (Some(from), Some(unit)) = (from, unit) {
            let at_battlefield = matches!(from, Location::Battlefield { .. });
            let refused = if at_battlefield {
                id != player_key(&controller_of(state, unit))
            } else {
                !state.battlefields.contains_key(id)
            };
            if refused {
                return false;
            }
        }
    }
    if let Some(not_location_of) = filter.not_location_of {
        let there = where_is(Some(not_location_of));
        let unit = at(chosen, not_location_of);
        if let (Some(there), Some(unit)) = (there, unit) {
            let destination = location_named_by(state, id, &controller_of(state, unit));
            if let Some(destination) = destination {
                if same_location(&there, &destination) {
                    return false;
                }
            }
        }
    }
    true
}

/// What a `location` answer names. A battlefield is itself; a seated player
/// stands for their base, which is the only way a place with no object of its
/// own can be chosen at all. "Its base" is the mover's, so the player is read
/// as the base of whoever `mover` is (R454's base, R446.1's move).
///
/// TypeScript: `engine/src/decisions.ts:654` (`locationNamedBy`).
pub fn location_named_by(state: &GameState, id: &str, mover: &PlayerId) -> Option<Location> {
    if state.battlefields.contains_key(id) {
        return Some(Location::Battlefield { id: id.to_string().into() });
    }
    if id == player_key(mover) {
        return Some(Location::Base { player: *mover });
    }
    None
}

/// TypeScript: `engine/src/decisions.ts:664` (`legalSubjects`).
pub(crate) fn legal_subjects(state: &GameState, controller: &PlayerId, filter: &TargetFilter, source_id: Option<&str>, event_location: Option<&Location>, move_endpoints: Option<&[Location]>) -> Vec<Str> {
    let card_type_of = |id: &str| state.cards.get(id).map(|card| card.r#type);
    let no_tags: Vec<Str> = Vec::new();
    let printed_tags = |id: &str| -> &Vec<Str> {
        state.cards.get(id).and_then(|card| card.tags.as_ref()).unwrap_or(&no_tags)
    };
    let printed_domains = |id: &str| -> &[Domain] {
        state.cards.get(id).and_then(|card| card.domains.as_deref()).unwrap_or(&[])
    };

    // A spell on the chain is not a permanent, so it is a different search: only
    // the controller filter means anything for one.
    if filter.r#type == TargetFilterType::SpellOnChain {
        let first: Vec<&ChainItem> = state
            .chain
            .iter()
            .filter(|item| {
                let is_spell = matches!(item, ChainItem::Spell { .. });
                if !is_spell && filter.or_ability.is_none() {
                    return false;
                }
                let item_controller = item_controller(item);
                if filter.controller == Some(ConditionAloneThereUnits::Enemy) && item_controller == *controller {
                    return false;
                }
                if filter.controller == Some(ConditionAloneThereUnits::Friendly) && item_controller != *controller {
                    return false;
                }
                if let Some(chooses_friendly) = &filter.chooses_friendly {
                    let chosen = item_picks(item);
                    let hits = chosen.iter().any(|target_id| {
                        if !state.permanents.contains_key(target_id.as_str()) {
                            return false;
                        }
                        let kind = card_type_of(target_id);
                        // A unit gear (Lady of Clockwork) is a friendly unit as well.
                        let as_unit = chooses_friendly.contains(&TargetFilterOrType::Unit) && is_unit(state, target_id);
                        let by_type = match kind {
                            Some(CardType::Unit) => chooses_friendly.contains(&TargetFilterOrType::Unit),
                            Some(CardType::Gear) => chooses_friendly.contains(&TargetFilterOrType::Gear),
                            _ => false,
                        };
                        (as_unit || by_type) && controller_of(state, target_id) == *controller
                    });
                    if !hits {
                        return false;
                    }
                }
                true
            })
            .collect();
        return first
            .into_iter()
            .filter(|item| {
                // Defy's ceilings, read from the card's current cost (R356.1.c keeps
                // "base cost" separate, and Defy asks what it *costs*).
                let cost = characteristics_of(state, &chain_item_card_id(item), None).cost;
                if let Some(max_energy) = filter.max_energy {
                    if cost.energy > max_energy {
                        return false;
                    }
                }
                if filter.max_power.is_some() || filter.min_power.is_some() {
                    let power = cost.any_power + cost.power.values().sum::<i64>();
                    if filter.max_power.is_some_and(|max| power > max) {
                        return false;
                    }
                    if filter.min_power.is_some_and(|min| power < min) {
                        return false;
                    }
                }
                true
            })
            .map(chain_item_card_id)
            .collect();
    }

    // R355.9.a.4 (2026-10-09) — a legend in a Legend Zone, and nothing else.
    if filter.r#type == TargetFilterType::Legend {
        let mut as_legend = filter.clone();
        as_legend.or_legend = Some(True);
        return legends_for(state, controller, &as_legend);
    }

    // R446.1 — a destination for a Move: the chooser's own base, named by the
    // chooser, or any battlefield. R447.2.c's recall covers one it cannot enter.
    if filter.r#type == TargetFilterType::Location {
        // Blast Cone, Void Assault — moving an *enemy* unit, whose base is its
        // controller's: every player names their own base.
        let mut out: Vec<Str> = if filter.any_base.is_some() {
            turn_order_from(state, controller).iter().map(|p| Str::from(player_key(p))).collect()
        } else {
            vec![player_key(controller).to_string().into()]
        };
        out.extend(state.battlefield_order.iter().cloned());
        return out;
    }

    // Not a search over permanents: the two players are simply there.
    if filter.r#type == TargetFilterType::Player {
        // R483.2.b — "the number of opponents" is a property of the mode, so
        // "enemy" is a list. In a Duel it holds one, which is why this used to
        // read as a flip.
        let players: Vec<PlayerId> = match filter.controller {
            Some(ConditionAloneThereUnits::Friendly) => vec![*controller],
            Some(ConditionAloneThereUnits::Enemy) => opponents_of(state, controller),
            None => turn_order_from(state, controller),
        };
        return players.iter().map(|p| Str::from(player_key(p))).collect();
    }

    // Undying Loyalty — a unit card in the chooser's trash, on printed values.
    if filter.r#type == TargetFilterType::TrashUnit {
        return seat_of(state, controller)
            .trash
            .into_iter()
            .filter(|card_id| {
                let Some(card) = state.cards.get(card_id.as_str()) else {
                    return false;
                };
                if card.r#type != CardType::Unit {
                    return false;
                }
                if filter.max_energy.is_some_and(|max| card.cost.energy > max) {
                    return false;
                }
                if let Some(max_power) = filter.max_power {
                    let pips = card.cost.any_power + card.cost.power.values().sum::<i64>();
                    if pips > max_power {
                        return false;
                    }
                }
                if let Some(any_tag) = &filter.any_tag {
                    if !card.tags.as_ref().is_some_and(|tags| tags.iter().any(|tag| any_tag.contains(tag))) {
                        return false;
                    }
                }
                true
            })
            .collect();
    }

    if filter.r#type == TargetFilterType::Battlefield {
        return state
            .battlefield_order
            .iter()
            .filter(|battlefield_id| {
                let its = state.battlefields.get(battlefield_id.as_str()).and_then(|b| b.controller);
                if filter.controller == Some(ConditionAloneThereUnits::Friendly) && its != Some(*controller) {
                    return false;
                }
                if filter.controller == Some(ConditionAloneThereUnits::Enemy) && its == Some(*controller) {
                    return false;
                }
                if filter.open.is_some() && its.is_some() {
                    return false;
                }
                let spot = Location::Battlefield { id: (*battlefield_id).clone() };
                // R170.11.a — occupied means a unit is present there.
                if filter.unoccupied.is_some()
                    && state
                        .permanents
                        .values()
                        .any(|permanent| is_unit(state, &permanent.card_id) && same_location(&permanent.location, &spot))
                {
                    return false;
                }
                // Cataclysm — "an occupied enemy battlefield": an opponent's, with a
                // unit present (R170.11.a), whoever's unit it is.
                if filter.occupied_enemy.is_some() {
                    if its.is_none() || its == Some(*controller) {
                        return false;
                    }
                    let occupied = state
                        .permanents
                        .values()
                        .any(|permanent| is_unit(state, &permanent.card_id) && same_location(&permanent.location, &spot));
                    if !occupied {
                        return false;
                    }
                }
                // "…where you have units" — R190.4.a's control is a different question
                // from simply standing there, and this asks the second one.
                if filter.with_your_units.is_some() {
                    let mine = state.permanents.values().any(|permanent| {
                        is_unit(state, &permanent.card_id)
                            && same_location(&permanent.location, &spot)
                            && controller_of(state, &permanent.card_id) == *controller
                    });
                    if !mine {
                        return false;
                    }
                }
                true
            })
            .cloned()
            .collect();
    }

    // A battlefield is not a permanent, but its "here" is itself: Emperor's
    // Dais's "a unit you control here" means the units standing on the Dais.
    let here: Option<Location> = source_id.and_then(|source_id| {
        state.permanents.get(source_id).map(|p| p.location.clone()).or_else(|| {
            if state.battlefields.contains_key(source_id) {
                Some(Location::Battlefield { id: source_id.to_string().into() })
            } else {
                None
            }
        })
    });

    // R108.3.d — the chosen champion, if it is still waiting in its zone. R711
    // leaves it on printed values, so its printed type and tags are what match.
    let waiting: Option<Str> = if filter.or_champion_zone.is_some() { seat_of(state, controller).champion } else { None };
    // Decree of Unity's "unit or gear" — either type answers the same search.
    // R178.3 — a card with two types answers to either.
    let type_matches = |card_id: &str| -> bool {
        let card = state.cards.get(card_id);
        filter_card_type(filter.r#type).is_some_and(|kind| crate::state::card_is_type(card, kind))
            || filter.or_type.is_some_and(|or| crate::state::card_is_type(card, or_type_card(or)))
    };
    let champion: Vec<Str> = match &waiting {
        Some(waiting)
            if filter.controller != Some(ConditionAloneThereUnits::Enemy)
                && type_matches(waiting)
                && filter.tag.as_ref().is_none_or(|tag| printed_tags(waiting).contains(tag)) =>
        {
            vec![waiting.clone()]
        }
        _ => Vec::new(),
    };
    let wants_unit = filter.r#type == TargetFilterType::Unit || filter.or_type == Some(TargetFilterOrType::Unit);

    let mut out: Vec<Str> = state
        .permanents
        .values()
        .filter(|permanent| {
            let card_id = permanent.card_id.as_str();
            if !type_matches(card_id)
                // Lady of Clockwork — a gear that is a unit as well answers "a unit".
                && !(wants_unit && is_unit(state, card_id))
            {
                return false;
            }
            if let Some(domain) = filter.domain {
                if !printed_domains(card_id).contains(&domain) {
                    return false;
                }
            }
            // "I can't be chosen by enemy spells and abilities" (R355.5).
            if targeting_restricted(state, card_id, controller) {
                return false;
            }
            // R133.8 — a tag the card carries, or currently copies.
            if let Some(tag) = &filter.tag {
                if !tags_of(state, card_id).contains(tag) {
                    return false;
                }
            }
            if filter.exclude_source.is_some() && Some(card_id) == source_id {
                return false;
            }

            let its = controller_of(state, card_id);
            if filter.controller == Some(ConditionAloneThereUnits::Enemy) && its == *controller {
                return false;
            }
            if filter.controller == Some(ConditionAloneThereUnits::Friendly) && its != *controller {
                return false;
            }
            if filter.location == Some(TargetFilterLocation::Battlefield)
                && !matches!(permanent.location, Location::Battlefield { .. })
            {
                return false;
            }
            if filter.location == Some(TargetFilterLocation::Base) && !matches!(permanent.location, Location::Base { .. }) {
                return false;
            }
            // Pickpocket — "a gear with Energy cost no more than [1]": the printed
            // cost, which a token's is zero of (R185.3.a.1).
            let printed_energy = state.cards.get(card_id).map(|card| card.cost.energy).unwrap_or(0);
            if filter.max_energy.is_some_and(|max| printed_energy > max) {
                return false;
            }
            // Read through the layers: Gust asks what a unit's Might *is*, which an
            // anthem or a buff has already had its say in (R477.3).
            if let Some(max_might) = filter.max_might {
                if might_of(state, card_id) > max_might {
                    return false;
                }
            }
            if let Some(not_tag) = &filter.not_tag {
                if printed_tags(card_id).contains(not_tag) {
                    return false;
                }
            }
            if filter.weaker_than_source.is_some() {
                let Some(source_id) = source_id.filter(|source_id| state.permanents.contains_key(*source_id)) else {
                    return false;
                };
                if might_of(state, card_id) >= might_of(state, source_id) {
                    return false;
                }
            }
            if let Some(named) = &filter.named {
                if state.cards.get(card_id).map(|card| &card.name) != Some(named) {
                    return false;
                }
            }
            if let Some(any_tag) = &filter.any_tag {
                if !tags_of(state, card_id).iter().any(|tag| any_tag.contains(tag)) {
                    return false;
                }
            }
            if let Some(min_might) = filter.min_might {
                if might_of(state, card_id) < min_might {
                    return false;
                }
            }
            if filter.max_energy_source_might.is_some() {
                let Some(source_id) = source_id.filter(|source_id| state.permanents.contains_key(*source_id)) else {
                    return false;
                };
                if printed_energy > might_of(state, source_id) {
                    return false;
                }
            }
            if let Some(empowered) = filter.empowered {
                if permanent.empowered.is_some() != empowered {
                    return false;
                }
            }
            if filter.source_named_tag.is_some() {
                let tag = source_id.and_then(|source_id| state.permanents.get(source_id)).and_then(|p| p.named_tag.as_ref());
                let Some(tag) = tag else {
                    return false;
                };
                if !printed_tags(card_id).contains(tag) {
                    return false;
                }
            }
            if filter.exhausted.is_some() && !permanent.exhausted {
                return false;
            }
            if filter.moved_this_turn.is_some() && permanent.moves_this_turn.unwrap_or(0) == 0 {
                return false;
            }
            if filter.buffed.is_some() && permanent.buffed.is_none() {
                return false;
            }
            if filter.ready.is_some() && permanent.exhausted {
                return false;
            }
            if let Some(attached) = filter.attached {
                if permanent.attached_to.is_some() != attached {
                    return false;
                }
            }
            if filter.equipped.is_some()
                && !state.permanents.values().any(|other| {
                    other.attached_to.as_deref() == Some(card_id)
                        && tags_of(state, &other.card_id).iter().any(|tag| tag == "Equipment")
                })
            {
                return false;
            }
            // "…without [Temporary]" — asked of the current keywords, not printed.
            if let Some(without) = filter.without_keyword {
                if chars(state, card_id).keywords.contains(&without) {
                    return false;
                }
            }
            if let Some(with) = filter.with_keyword {
                if !chars(state, card_id).keywords.contains(&with) {
                    return false;
                }
            }
            // A source that is nowhere has no location to differ from, so nothing
            // qualifies rather than everything.
            if filter.away_from_source.is_some() {
                let Some(here) = &here else {
                    return false;
                };
                if same_location(here, &permanent.location) {
                    return false;
                }
            }
            if filter.at_source.is_some() {
                let Some(here) = &here else {
                    return false;
                };
                if !same_location(here, &permanent.location) {
                    return false;
                }
            }
            // "…another unit *there*". With no event location in hand nothing
            // qualifies, the same reading `atSource` takes for a source that is
            // nowhere.
            if filter.at_event_location.is_some() {
                let Some(event_location) = event_location else {
                    return false;
                };
                if !same_location(event_location, &permanent.location) {
                    return false;
                }
            }
            // "…at a battlefield I moved to or from" — either end will do.
            if filter.at_move_endpoint.is_some() {
                let Some(move_endpoints) = move_endpoints else {
                    return false;
                };
                if !move_endpoints.iter().any(|end| same_location(end, &permanent.location)) {
                    return false;
                }
            }
            if let Some(domain) = filter.menaced_by_domain {
                let enemy_of = |id: &str| controller_of(state, id) != its;
                // "in combat with an enemy [domain] unit" — both wearing R323.2's
                // designations at the same battlefield.
                let in_combat_with = permanent.designation.is_some()
                    && state.permanents.values().any(|other| {
                        other.designation.is_some()
                            && other.designation != permanent.designation
                            && same_location(&other.location, &permanent.location)
                            && enemy_of(&other.card_id)
                            && printed_domains(&other.card_id).contains(&domain)
                    });
                // "being chosen by an enemy [domain] spell" — a spell on the chain
                // whose choices include it.
                let chosen_by = state.chain.iter().any(|item| match item {
                    ChainItem::Spell { card_id: spell_id, controller: spell_controller, targets, .. } => {
                        *spell_controller != its
                            && targets.iter().any(|t| t == card_id)
                            && printed_domains(spell_id).contains(&domain)
                    }
                    _ => false,
                });
                if !in_combat_with && !chosen_by {
                    return false;
                }
            }
            // R323.2's designations, read off the permanent: a unit is attacking
            // because it is wearing the designation, not because a combat exists.
            if let Some(wanted) = filter.designation {
                let Some(worn) = permanent.designation else {
                    return false;
                };
                let matches_worn = match wanted {
                    TargetFilterDesignation::Either => true,
                    TargetFilterDesignation::Attacker => worn == Designation::Attacker,
                    TargetFilterDesignation::Defender => worn == Designation::Defender,
                };
                if !matches_worn {
                    return false;
                }
            }
            true
        })
        .map(|permanent| permanent.card_id.clone())
        .collect();
    out.extend(champion);
    out.extend(legends_for(state, controller, filter));
    out.extend(runes_for(state, controller, filter));
    out
}

/// Jayce, Brilliant Inventor — the runes an `orRune` filter also offers.
///
/// TypeScript: `engine/src/decisions.ts:994` (`runesFor`).
pub(crate) fn runes_for(state: &GameState, controller: &PlayerId, filter: &TargetFilter) -> Vec<Str> {
    if filter.or_rune.is_none() {
        return Vec::new();
    }
    let mut out: Vec<Str> = Vec::new();
    for player_id in turn_order_from(state, controller) {
        let Some(seat) = state.players.get(player_key(&player_id)) else {
            continue;
        };
        if filter.controller == Some(ConditionAloneThereUnits::Friendly) && player_id != *controller {
            continue;
        }
        if filter.controller == Some(ConditionAloneThereUnits::Enemy) && player_id == *controller {
            continue;
        }
        let mut seen: IndexSet<Str> = IndexSet::new();
        for rune_id in &seat.runes {
            let Some(rune) = state.runes.get(rune_id.as_str()) else {
                continue;
            };
            if filter.exhausted.is_some() && !rune.exhausted {
                continue;
            }
            if filter.ready.is_some() && rune.exhausted {
                continue;
            }
            let alike = format!("{}:{}", domain_key(&rune.domain), rune.exhausted);
            if seen.contains(alike.as_str()) {
                continue;
            }
            seen.insert(alike.into());
            out.push(rune_id.clone());
        }
    }
    out
}

/// Profiteer — the Champion Legends an `orLegend` filter also offers (R107.4.c).
///
/// TypeScript: `engine/src/decisions.ts:1016` (`legendsFor`).
pub(crate) fn legends_for(state: &GameState, controller: &PlayerId, filter: &TargetFilter) -> Vec<Str> {
    if filter.or_legend.is_none() {
        return Vec::new();
    }
    let mut out: Vec<Str> = Vec::new();
    for player_id in turn_order_from(state, controller) {
        if filter.controller == Some(ConditionAloneThereUnits::Friendly) && player_id != *controller {
            continue;
        }
        if filter.controller == Some(ConditionAloneThereUnits::Enemy) && player_id == *controller {
            continue;
        }
        // Every legend in that Legend Zone, one Neeko added included (R107.4.d.1,
        // 2026-10-09), each with its own statuses.
        for legend_id in legends_of(state, &player_id) {
            if filter.empowered.is_some_and(|empowered| legend_empowered(state, &legend_id) != empowered) {
                continue;
            }
            if filter.exhausted.is_some() && !legend_exhausted(state, &legend_id) {
                continue;
            }
            if filter.ready.is_some() && legend_exhausted(state, &legend_id) {
                continue;
            }
            out.push(legend_id);
        }
    }
    out
}
