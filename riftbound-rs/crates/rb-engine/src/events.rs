//! Port of `engine/src/events.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! `events.ts` is the `GameEvent` union and `Progress` (both generated into
//! `rb_data`) plus `exhaustedTogether`, ported here.

use crate::prelude::*;

/// R414 — objects one game action exhausts become exhausted together, so the
/// `exhausted` events it raised piecemeal (one per cost of a play, one per unit
/// an "each" instruction reaches) are one event: every one by the same player
/// is folded into the first, where that one stood. Seraphine, Inspiring's
/// "three or more friendly units at the same time" reads the result.
///
/// TypeScript: `engine/src/events.ts:431` (`exhaustedTogether`).
pub fn exhausted_together(events: &[GameEvent]) -> Vec<GameEvent> {
    let mut first: IndexMap<PlayerId, usize> = IndexMap::default();
    let mut out: Vec<GameEvent> = Vec::new();
    for event in events {
        let GameEvent::Exhausted { player_id, card_ids } = event else {
            out.push(event.clone());
            continue;
        };
        let at = first.get(player_id).copied();
        let earlier_exhausted = at.and_then(|at| out.get(at)).is_some_and(|earlier| matches!(earlier, GameEvent::Exhausted { .. }));
        let Some(at) = at.filter(|_| earlier_exhausted) else {
            first.insert(*player_id, out.len());
            out.push(event.clone());
            continue;
        };
        if let GameEvent::Exhausted { card_ids: earlier, .. } = &mut out[at] {
            // Filtered against the earlier list as it stood, not deduplicated
            // within this event's own list.
            let added: Vec<Str> = card_ids.iter().filter(|card_id| !earlier.contains(card_id)).cloned().collect();
            earlier.extend(added);
        }
    }
    out
}

// ---- What an event names, read as TypeScript's `"cardId" in event` ----------
//
// Not in `events.ts`: TypeScript asks whether a field is on the event object
// (`"cardId" in event`, `"playerId" in event`, `"battlefieldId" in event`).
// Every variant that declares the field has it, and as a required field, so
// these list exactly the variants that declare it (written out from
// `rb_data`'s `GameEvent`; a new variant must be added by hand).

/// The event's `cardId`, if its type has one.
pub(crate) fn event_card_id(event: &GameEvent) -> Option<&str> {
    match event {
        GameEvent::CardDrawn { card_id, .. }
        | GameEvent::UnitPlayed { card_id, .. }
        | GameEvent::RuneChanneled { card_id, .. }
        | GameEvent::RuneRecycled { card_id, .. }
        | GameEvent::CardRecycled { card_id, .. }
        | GameEvent::CostPaid { card_id, .. }
        | GameEvent::ObjectReadied { card_id, .. }
        | GameEvent::ObjectExhausted { card_id, .. }
        | GameEvent::MightReduced { card_id, .. }
        | GameEvent::ShowedOff { card_id, .. }
        | GameEvent::Healed { card_id, .. }
        | GameEvent::EventReplaced { card_id, .. }
        | GameEvent::UnitMoved { card_id, .. }
        | GameEvent::Designated { card_id, .. }
        | GameEvent::CardRevealed { card_id, .. }
        | GameEvent::CardDiscarded { card_id, .. }
        | GameEvent::CardBurned { card_id, .. }
        | GameEvent::CardHidden { card_id, .. }
        | GameEvent::FacedownRemoved { card_id, .. }
        | GameEvent::UnitKilled { card_id, .. }
        | GameEvent::GearRecalled { card_id, .. }
        | GameEvent::LeftBoard { card_id, .. }
        | GameEvent::UnitRecalled { card_id, .. }
        | GameEvent::ReturnedToHand { card_id, .. }
        | GameEvent::Banished { card_id, .. }
        | GameEvent::PlacedInDeck { card_id, .. }
        | GameEvent::LegendAdded { card_id, .. }
        | GameEvent::Detached { card_id, .. }
        | GameEvent::Attached { card_id, .. }
        | GameEvent::Buffed { card_id, .. }
        | GameEvent::BuffSpent { card_id, .. }
        | GameEvent::BecameMighty { card_id, .. }
        | GameEvent::MightReached { card_id, .. }
        | GameEvent::UnitChosen { card_id, .. }
        | GameEvent::Stunned { card_id, .. }
        | GameEvent::Empowered { card_id, .. }
        | GameEvent::Disempowered { card_id, .. }
        | GameEvent::DamageDealt { card_id, .. }
        | GameEvent::AbilityActivated { card_id, .. }
        | GameEvent::AbilityResolved { card_id, .. }
        | GameEvent::DamageReplaced { card_id, .. }
        | GameEvent::SpellPlayed { card_id, .. }
        | GameEvent::SpellCompleted { card_id, .. }
        | GameEvent::SpellResolved { card_id, .. }
        | GameEvent::SpellCountered { card_id, .. }
        | GameEvent::AbilityTriggered { card_id, .. }
        | GameEvent::TriggerResolved { card_id, .. }
        | GameEvent::AbilityDeclined { card_id, .. }
        | GameEvent::MightModified { card_id, .. }
        | GameEvent::KeywordGranted { card_id, .. }
        | GameEvent::EffectScheduled { card_id, .. }
        | GameEvent::ControlTaken { card_id, .. }
        | GameEvent::TokenCreated { card_id, .. } => Some(card_id.as_str()),
        _ => None,
    }
}

/// The event's `playerId`, if its type has one.
pub(crate) fn event_player_id(event: &GameEvent) -> Option<PlayerId> {
    match event {
        GameEvent::CardDrawn { player_id, .. }
        | GameEvent::DrawSkipped { player_id, .. }
        | GameEvent::UnitPlayed { player_id, .. }
        | GameEvent::RuneChanneled { player_id, .. }
        | GameEvent::RuneRecycled { player_id, .. }
        | GameEvent::CardRecycled { player_id, .. }
        | GameEvent::EnergyAdded { player_id, .. }
        | GameEvent::PowerAdded { player_id, .. }
        | GameEvent::CostPaid { player_id, .. }
        | GameEvent::TurnBegan { player_id, .. }
        | GameEvent::PhaseBegan { player_id, .. }
        | GameEvent::ObjectReadied { player_id, .. }
        | GameEvent::ObjectExhausted { player_id, .. }
        | GameEvent::Exhausted { player_id, .. }
        | GameEvent::MightReduced { player_id, .. }
        | GameEvent::ShowedOff { player_id, .. }
        | GameEvent::Healed { player_id, .. }
        | GameEvent::EventReplaced { player_id, .. }
        | GameEvent::PoolEmptied { player_id, .. }
        | GameEvent::UnitMoved { player_id, .. }
        | GameEvent::Designated { player_id, .. }
        | GameEvent::FocusPassed { player_id, .. }
        | GameEvent::BattlefieldControlled { player_id, .. }
        | GameEvent::BattlefieldControlLost { player_id, .. }
        | GameEvent::BattlefieldScored { player_id, .. }
        | GameEvent::PointGained { player_id, .. }
        | GameEvent::XpGained { player_id, .. }
        | GameEvent::CardRevealed { player_id, .. }
        | GameEvent::CardDiscarded { player_id, .. }
        | GameEvent::CardsSeen { player_id, .. }
        | GameEvent::CardBurned { player_id, .. }
        | GameEvent::BurnedOut { player_id, .. }
        | GameEvent::Mulliganed { player_id, .. }
        | GameEvent::CardHidden { player_id, .. }
        | GameEvent::FacedownRemoved { player_id, .. }
        | GameEvent::GameWon { player_id, .. }
        | GameEvent::UnitKilled { player_id, .. }
        | GameEvent::GearRecalled { player_id, .. }
        | GameEvent::LeftBoard { player_id, .. }
        | GameEvent::UnitRecalled { player_id, .. }
        | GameEvent::ReturnedToHand { player_id, .. }
        | GameEvent::ConquerEffectsActivated { player_id, .. }
        | GameEvent::Banished { player_id, .. }
        | GameEvent::PlacedInDeck { player_id, .. }
        | GameEvent::BattlefieldCreated { player_id, .. }
        | GameEvent::LegendAdded { player_id, .. }
        | GameEvent::Detached { player_id, .. }
        | GameEvent::Attached { player_id, .. }
        | GameEvent::Buffed { player_id, .. }
        | GameEvent::BuffSpent { player_id, .. }
        | GameEvent::BecameMighty { player_id, .. }
        | GameEvent::MightReached { player_id, .. }
        | GameEvent::UnitChosen { player_id, .. }
        | GameEvent::Stunned { player_id, .. }
        | GameEvent::Empowered { player_id, .. }
        | GameEvent::Disempowered { player_id, .. }
        | GameEvent::DamageDealt { player_id, .. }
        | GameEvent::AbilityActivated { player_id, .. }
        | GameEvent::AbilityResolved { player_id, .. }
        | GameEvent::SpellPlayed { player_id, .. }
        | GameEvent::SpellCompleted { player_id, .. }
        | GameEvent::SpellResolved { player_id, .. }
        | GameEvent::SpellCountered { player_id, .. }
        | GameEvent::Conceded { player_id, .. }
        | GameEvent::PlayerRemoved { player_id, .. }
        | GameEvent::PriorityPassed { player_id, .. }
        | GameEvent::AbilityTriggered { player_id, .. }
        | GameEvent::TriggerResolved { player_id, .. }
        | GameEvent::DecisionRequired { player_id, .. }
        | GameEvent::TargetsChosen { player_id, .. }
        | GameEvent::AbilityDeclined { player_id, .. }
        | GameEvent::MightModified { player_id, .. }
        | GameEvent::KeywordGranted { player_id, .. }
        | GameEvent::EffectScheduled { player_id, .. }
        | GameEvent::ControlTaken { player_id, .. }
        | GameEvent::TokenCreated { player_id, .. } => Some(*player_id),
        _ => None,
    }
}

/// The event's `battlefieldId`, if its type has one.
pub(crate) fn event_battlefield_id(event: &GameEvent) -> Option<&str> {
    match event {
        GameEvent::ShowdownOpened { battlefield_id, .. }
        | GameEvent::CombatResolved { battlefield_id, .. }
        | GameEvent::ShowdownClosed { battlefield_id, .. }
        | GameEvent::CombatOpened { battlefield_id, .. }
        | GameEvent::BattlefieldControlled { battlefield_id, .. }
        | GameEvent::BattlefieldControlLost { battlefield_id, .. }
        | GameEvent::BattlefieldScored { battlefield_id, .. }
        | GameEvent::CardHidden { battlefield_id, .. }
        | GameEvent::FacedownRemoved { battlefield_id, .. }
        | GameEvent::CombatDamageDealt { battlefield_id, .. }
        | GameEvent::ConquerEffectsActivated { battlefield_id, .. }
        | GameEvent::BattlefieldCreated { battlefield_id, .. }
        | GameEvent::BattlefieldReplaced { battlefield_id, .. } => Some(battlefield_id.as_str()),
        _ => None,
    }
}
