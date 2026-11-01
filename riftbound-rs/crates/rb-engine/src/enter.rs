//! Port of `engine/src/enter.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R359.2 — a permanent "leaves the Chain and becomes a Game Object": it enters
//! the board, at the location that was chosen, in the state its type enters in.
//!
//! One place for it because two paths arrive here. A card a player plays
//! (R354) and a card an effect plays as it resolves (R419.3) differ in how the
//! card was chosen and paid for; R419.3.b is explicit that everything after
//! that is "all steps of Play as normal". Keeping the entry itself shared is
//! what stops The Harrowing's unit from entering differently from the same
//! unit played from hand — ready when it should be exhausted, or at the chosen
//! battlefield when Baron Nashor's replacement says otherwise.
#![allow(clippy::too_many_arguments)]

use crate::layers::hand_grants_from;
use crate::prelude::*;
use crate::replacements::{enters_exhausted, enters_ready, enters_unable_to_move, entry_replacements_of};
use crate::showdown::closed_to_outsiders;
use crate::state::{played_by, player_key};
use crate::tokens::baron_pit_card;

/// TypeScript: `engine/src/enter.ts:37` (`enterBoard`).
pub fn enter_board(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location, options: &EnterBoardOptions) -> Entered {
    let card = state.cards.get(card_id);
    let is_gear = card.is_some_and(|card| card.r#type == CardType::Gear);
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let mut location = destination.clone();
    // R355.2 — where the unit was played, which is what "units you play to
    // battlefields you control" reads (Riven, the Exile). Baron Nashor's
    // replacement changes where he enters, not where he was played: he enters
    // ready at the Pit either way (Radiance FAQ, 2026-10-26, item 7).
    let mut played_to = destination.clone();

    // Baron Nashor — R369's own example: "The last sentence of his ability is a
    // replacement effect that replaces the event of him entering at his original
    // play location with him entering at the Baron Pit if it was created." If a
    // Baron Pit is already on the board nothing is created, and he enters where
    // he was played like anything else.
    let pit = !is_gear
        && entry_replacements_of(&current, card_id)
            .iter()
            .any(|replacement| replacement.enter_at == Some(AbilityEntryReplacementEnterAt::BaronPit));
    if pit && !baron_pit_on_board(&current) {
        let pit_id = format!("baron-pit-{}", current.tokens_created);
        current.tokens_created += 1;
        current.cards.insert(pit_id.clone().into(), baron_pit_card(&pit_id).into());
        // R183 — a token's owner is whoever controlled the effect that made
        // it. R190's control starts with nobody, as any battlefield's does.
        current.battlefields.insert(
            pit_id.clone().into(),
            BattlefieldState { card_id: pit_id.clone().into(), controller: None, contested_by: None, owner: Some(*player_id), replaced: None },
        );
        current.battlefield_order.push(pit_id.clone().into());
        events.push(GameEvent::BattlefieldCreated { player_id: *player_id, battlefield_id: pit_id.clone().into() });
        location = Location::Battlefield { id: pit_id.into() };
    }

    // R462.2.a — "If an effect would require a Unit be played to a Battlefield
    // with a Staged Combat or a Combat in Progress, where the controller of the
    // played unit is not a participant, instead the Unit is played to its
    // controller's Base." A player choosing one is refused before this; an
    // effect's play is redirected here.
    if let Location::Battlefield { id } = &location {
        if closed_to_outsiders(&current, id, player_id) {
            location = Location::Base { player: *player_id };
            played_to = location.clone();
        }
    }

    let mut permanent = PermanentState {
        card_id: card_id.into(),
        controller: *player_id,
        owner: None,
        // R359.2.c — a unit enters exhausted; R359.2.d — gear enters ready. R369.3
        // is the family of replacements that alter *how* a unit enters, and
        // [Accelerate] is one of them rather than a case spelled out here.
        exhausted: if is_gear {
            enters_exhausted(&current, card_id)
        } else {
            !enters_ready(
                &current,
                player_id,
                card_id,
                &EntersReadyContext {
                    paid_additional_cost: options.paid_additional_cost,
                    shown_off: options.shown_off.clone(),
                    entry_location: Some(played_to.clone()),
                    played_from: Some(options.played_from),
                },
            )
        },
        location: location.clone(),
        damage: 0,
        designation: None,
        // R205 — a later "if you paid the additional cost" checks whether the
        // game action happened, so it is recorded rather than re-derived.
        paid_additional_cost: if options.paid_additional_cost == Some(true) { Some(True) } else { None },
        paid_with: None,
        played_from: Some(options.played_from),
        attached_to: None,
        detached_from: None,
        buffed: None,
        attached_this_turn: None,
        moves_this_turn: None,
        named_tag: None,
        banished_with: None,
        damaged_this_turn: None,
        damaged_by: None,
        spell_lethal: None,
        extra_buffs: None,
        stunned: None,
        empowered: None,
        empower_count: None,
        named_spell: None,
        linked_copy: None,
        // R832.1.d.1 (2026-10-09) — noted as it was shown, for the unit's own
        // "if you showed off" text to read once it is on the board.
        shown_off: options.shown_off.clone(),
    };

    // Entrenched Boar — "You may have me enter ready. If you do, I can't move
    // this turn." R370.1.b: the same replacement that readies it, so it is on
    // the unit as it arrives, with nothing in between for anyone to act in.
    // Ended with the turn like any "this turn" restriction (R317.2.c).
    if !is_gear
        && enters_unable_to_move(
            &current,
            player_id,
            card_id,
            &EntersUnableToMoveContext {
                paid_additional_cost: options.paid_additional_cost,
                shown_off: options.shown_off.clone(),
                entry_location: Some(played_to.clone()),
            },
        )
    {
        let id = format!("noMove-{}-{}", current.modifiers.len(), card_id);
        current.modifiers.push(Modifier {
            id: id.into(),
            target_id: card_id.into(),
            modification: Modification::Restrict {
                layer: ModificationGrantKeywordLayer::Ability,
                restriction: Restriction { what: RestrictedAction::Move, by: None, to: None, source: None, keyword: None },
            },
            duration: Duration::ThisTurn,
            until_leaves: None,
            until_ending_phase_of: None,
        });
    }

    let carried: Vec<Keyword> =
        if is_gear && options.played_from == PlaySource::Hand { hand_grants_from(state, player_id, card_id) } else { Vec::new() };
    if carried.contains(&Keyword::QuickDraw) && !card.is_some_and(|card| card.keywords.contains(&Keyword::QuickDraw)) {
        let id = format!("handGrant-{}-{}", current.modifiers.len(), card_id);
        current.modifiers.push(Modifier {
            id: id.into(),
            target_id: card_id.into(),
            modification: Modification::GrantKeyword {
                layer: ModificationGrantKeywordLayer::Ability,
                keyword: Keyword::QuickDraw,
                value: None,
                per: None,
            },
            duration: Duration::ThisTurn,
            until_leaves: None,
            until_ending_phase_of: None,
        });
    }

    // Nami, Headstrong — "the next time you play a unit this turn, ready it
    // and [Buff] it." Applied as the unit arrives (mechanic-survey.md).
    let key = player_key(player_id);
    let bonus: Option<Modifier> = if is_gear {
        None
    } else {
        current
            .modifiers
            .iter()
            .find(|m| m.target_id == key && matches!(m.modification, Modification::NextUnitPlayedBonus { .. }))
            .cloned()
    };
    if let Some(bonus) = bonus {
        permanent.exhausted = false;
        current.modifiers.retain(|m| m.id != bonus.id);
        // Sun Disc — "enters ready", and nothing more.
        let ready_only = matches!(bonus.modification, Modification::NextUnitPlayedBonus { ready_only: Some(True), .. });
        if !ready_only {
            permanent.buffed = Some(True);
            events.push(GameEvent::Buffed { player_id: *player_id, card_id: card_id.into() });
        }
    }

    // Confront — "Units you play this turn enter ready." A player modifier for
    // the turn, applied as each unit arrives (R369.3's entering replacement).
    if !is_gear && current.modifiers.iter().any(|m| m.target_id == key && matches!(m.modification, Modification::UnitsEnterReady { .. })) {
        permanent.exhausted = false;
    }

    // Boy Who Shattered Time, Last Caress — "the next unit you play this
    // turn": what its player was holding for it is this unit's now.
    if !is_gear {
        current = take_next_unit_riders(&current, player_id, card_id);
    }

    // R149.2 — gear goes to a base, and only a *unit* applies Contested.
    let battlefields = if is_gear { current.battlefields.clone() } else { contested(&current, &location, player_id).into() };
    // R812.1.c — Finalized by this player on this turn.
    let mut played = played_by(&current, player_id);
    played.push(card_id.into());
    current.permanents.insert(card_id.into(), permanent);
    current.battlefields = battlefields;
    current.played_this_turn.insert(key.into(), played);

    events.push(GameEvent::UnitPlayed {
        player_id: *player_id,
        card_id: card_id.into(),
        location: Some(location.clone()),
        from: Some(options.played_from),
        token: None,
        no_play_effects: None,
    });
    Entered { state: current, events, location }
}

/// "The next unit you play this turn" (Boy Who Shattered Time, Last Caress):
/// the player's `nextUnitPlayed` riders are spent on `unitId`, the unit now
/// being played (a card, or a unit token, R185.2.a), and each ability they
/// grant becomes the unit's for the turn: the ruling on Ekko reads "at end of
/// turn" as "at the end of this turn", and R124.1 drops a granted ability
/// with the object if it leaves the board. A waiting "the next unit you play
/// costs less" (`pendingDiscounts` typed `unit`) is spent by the same unit,
/// so a unit played without paying (a token, an effect's free play) uses it
/// up rather than leaving it for a later one.
///
/// TypeScript: `engine/src/enter.ts:232` (`takeNextUnitRiders`).
pub fn take_next_unit_riders(given: &GameState, player_id: &PlayerId, unit_id: &str) -> GameState {
    let state = take_next_unit_keywords(given, player_id, unit_id);
    let key = player_key(player_id);
    let is_rider = |m: &Modifier| m.target_id == key && matches!(m.modification, Modification::NextUnitPlayed { .. });
    let riders: Vec<&Modifier> = state.modifiers.iter().filter(|m| is_rider(m)).collect();
    let spent = |entry: &GameStatePendingDiscounts| entry.player == *player_id && entry.card_type == Some(CardType::Unit);
    if riders.is_empty() && !state.pending_discounts.iter().any(spent) {
        return state;
    }
    let grants: Vec<Ability> = riders
        .iter()
        .flat_map(|m| match &m.modification {
            Modification::NextUnitPlayed { grants, .. } => grants.clone().unwrap_or_default(),
            _ => Vec::new(),
        })
        .collect();
    let count = state.modifiers.len();
    let mut next = state.clone();
    next.pending_discounts = state.pending_discounts.iter().filter(|entry| !spent(entry)).cloned().collect::<Vec<_>>().into();
    // `!riders.includes(m)`: the riders are the modifiers the test picked out,
    // so keeping the rest is keeping what the test rejects.
    let mut modifiers: Vec<Modifier> = state.modifiers.iter().filter(|m| !is_rider(m)).cloned().collect();
    modifiers.extend(grants.into_iter().enumerate().map(|(n, ability)| Modifier {
        id: format!("nextUnit-{}-{}-{}", count, n, unit_id).into(),
        target_id: unit_id.into(),
        modification: Modification::GrantAbility { layer: ModificationGrantKeywordLayer::Ability, ability: Box::new(ability) },
        duration: Duration::ThisTurn,
        until_leaves: None,
        until_ending_phase_of: None,
    }));
    next.modifiers = modifiers.into();
    next
}

/// Firelights' Hideout — "the next unit you play this turn has [Accelerate]":
/// the player's waiting `nextUnitKeyword` grants are spent on `unitId`, which
/// keeps the keyword (R801.3.a.3: for as long as it stays on the board).
/// Whether it entered ready was asked before this, while the grant still
/// stood (`entersReady`, `createToken`).
///
/// TypeScript: `engine/src/enter.ts:260` (`takeNextUnitKeywords`).
pub(crate) fn take_next_unit_keywords(state: &GameState, player_id: &PlayerId, unit_id: &str) -> GameState {
    let key = player_key(player_id);
    let is_waiting = |m: &Modifier| m.target_id == key && matches!(m.modification, Modification::NextUnitKeyword { .. });
    let waiting: Vec<&Modifier> = state.modifiers.iter().filter(|m| is_waiting(m)).collect();
    if waiting.is_empty() {
        return state.clone();
    }
    let count = state.modifiers.len();
    let mut modifiers: Vec<Modifier> = state.modifiers.iter().filter(|m| !is_waiting(m)).cloned().collect();
    for (n, m) in waiting.iter().enumerate() {
        let Modification::NextUnitKeyword { keyword, .. } = &m.modification else { continue };
        modifiers.push(Modifier {
            id: format!("nextUnitKeyword-{}-{}-{}", count, n, unit_id).into(),
            target_id: unit_id.into(),
            modification: Modification::GrantKeyword {
                layer: ModificationGrantKeywordLayer::Ability,
                keyword: *keyword,
                value: None,
                per: None,
            },
            duration: Duration::Permanent,
            until_leaves: None,
            until_ending_phase_of: None,
        });
    }
    let mut next = state.clone();
    next.modifiers = modifiers.into();
    next
}

/// R187.9 — the Baron Pit is one battlefield, whoever's Baron made it.
///
/// TypeScript: `engine/src/enter.ts:284` (`baronPitOnBoard`).
pub fn baron_pit_on_board(state: &GameState) -> bool {
    state.battlefield_order.iter().any(|id| state.cards.get(id).is_some_and(|card| card.name == "Baron Pit"))
}

/// R190.3.a — arriving at a battlefield you don't already control applies
/// Contested, which R323.8 then turns into a showdown.
///
/// TypeScript: `engine/src/enter.ts:294` (`contested`).
pub(crate) fn contested(state: &GameState, destination: &Location, mover: &PlayerId) -> IndexMap<Str, BattlefieldState> {
    let Location::Battlefield { id } = destination else { return (*state.battlefields).clone() };
    let Some(battlefield) = state.battlefields.get(id) else { return (*state.battlefields).clone() };
    // R190.3.a.1 — "…if that battlefield is not already Contested and that
    // Unit's controller does not already control that battlefield."
    if battlefield.controller == Some(*mover) || battlefield.contested_by.is_some() {
        return (*state.battlefields).clone();
    }
    let mut battlefields = (*state.battlefields).clone();
    let mut contested = battlefield.clone();
    contested.contested_by = Some(*mover);
    battlefields.insert(id.clone(), contested);
    battlefields
}
