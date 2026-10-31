//! Port of `engine/src/channel.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R430 — Channel.
//!
//! "Channeling is the action of taking one or more Runes from the top of a
//! player's Rune Deck and putting them on the board" (R430.1). It happens in
//! two quite different places, which is why it lives here rather than inside
//! the turn: R430.4.a is the Channel Phase's two, and R430.4.b is "Players may
//! also Channel runes when Game Effects direct them to do so".
//!
//! R430.2.a — "By default, runes are channeled readied", and R430.2's example
//! is a spell reading "Channel 1 rune exhausted", so the state a rune enters in
//! belongs to the instruction rather than to the action.
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

use crate::layers::{abilities_of, controller_of};
use crate::state::{player_key, seat_ref};

fn is_channel_extra(ability: &Ability) -> bool {
    matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::ChannelExtraExhausted { .. }))
}

/// Seraphic Wyvern — "If you would channel runes, channel that many runes plus
/// 1 exhausted rune instead." R369's replacement, on the Channel action of the
/// player who controls it: how many extra exhausted runes this channel owes.
/// R370.2 — each replacement applies once to an event, so two Wyverns add two.
/// Read through the layers, so a copy of the Wyvern replaces too (R477.1.b) and
/// an Attached card's Inactive text does not (R718.2).
///
/// TypeScript: `engine/src/channel.ts:41` (`extraExhaustedRunes`).
pub(crate) fn extra_exhausted_runes(state: &GameState, player_id: &PlayerId) -> i64 {
    // Every Channel Phase asks this, so the layers are only consulted when a
    // card that prints the replacement is on the board or is being copied.
    let prints = |card_id: &str| -> bool { state.cards.get(card_id).is_some_and(|card| card.abilities.iter().any(is_channel_extra)) };
    let possible = state
        .permanents
        .values()
        .any(|permanent| prints(&permanent.card_id) || permanent.linked_copy.as_ref().is_some_and(|copy| prints(&copy.of)))
        || state.modifiers.iter().any(|modifier| match &modifier.modification {
            Modification::CopyOf { source_id, .. } => prints(source_id),
            _ => false,
        });
    if !possible {
        return 0;
    }

    let mut extra = 0;
    for permanent in state.permanents.values() {
        if controller_of(state, &permanent.card_id) != *player_id {
            continue;
        }
        for ability in abilities_of(state, &permanent.card_id).iter() {
            if is_channel_extra(&ability) {
                extra += 1;
            }
        }
    }
    extra
}

/// TypeScript: `engine/src/channel.ts:65` (`channelRunes`).
pub fn channel_runes(state: &GameState, player_id: &PlayerId, count: i64, exhausted: Option<bool>) -> Channelled {
    let exhausted = exhausted.unwrap_or(false);
    let mut events: Vec<GameEvent> = Vec::new();
    let mut current = state.clone();
    let mut channelled = 0;

    // R370.1.c — a replacement is applied before the event it replaces happens,
    // so the board is read as it stands now. "If you would channel runes":
    // being told to channel none is no channel to replace. The instruction's
    // own runes come first, in the state it names; the extra ones follow,
    // exhausted (R430.3: "channel as many as possible", in that order).
    let mut entering: Vec<bool> = Vec::new();
    for _ in 0..count.max(0) {
        entering.push(exhausted);
    }
    if count > 0 {
        let extra = extra_exhausted_runes(state, player_id);
        for _ in 0..extra.max(0) {
            entering.push(true);
        }
    }

    for enters_exhausted in entering {
        let player = seat_ref(&current, player_id);
        // R430.3 — as many as possible, then stop. Not an error, and not a Burn
        // Out either: R431 is about the *Main* Deck.
        let Some(rune_id) = player.rune_deck.first().cloned() else { break };

        let Some(domain) = current.cards.get(&rune_id).and_then(|card| card.domain) else { break };

        let mut seat = player.clone();
        seat.rune_deck.remove(0);
        seat.runes.push(rune_id.clone());
        current.players.insert(player_key(player_id).into(), seat);
        current.runes.insert(rune_id.clone(), RuneState { card_id: rune_id.clone(), domain, exhausted: enters_exhausted });
        events.push(GameEvent::RuneChanneled { player_id: *player_id, card_id: rune_id });
        channelled += 1;
    }

    Channelled { state: current, events, channelled }
}
