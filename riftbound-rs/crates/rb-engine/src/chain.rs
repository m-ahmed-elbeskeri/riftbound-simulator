//! Port of `engine/src/chain.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R327–331. The Chain is a single LIFO zone that exists only while something is
//! on it. Its existence is what makes the turn a Closed State (R331.1), which is
//! why cards need [Reaction] to be played while it is up.
//!
//! Index 0 is the oldest item; the last entry is the newest and resolves first
//! (R340.1).

use crate::prelude::*;

use crate::channel::channel_runes;
use crate::draw::draw_cards;
use crate::layers::might_of;
use crate::state::{player_key, seat_of};
use crate::trash::{banished_instead_of_trash, into_trash};

/// R359.3.d — a spell that leaves the chain goes to its owner's trash. The one
/// place that happens, so that a replacement has one place to intercede: today
/// only [Flow]'s R829.1.b.1, recorded on the item as it was played.
///
/// A triggered ability has no card to move, so this is spells only; its source
/// stays wherever it is.
///
/// TypeScript: `engine/src/chain.ts` (`leaveChain`).
pub fn leave_chain(state: &GameState, item: &ChainItem, reason: &ChainExit) -> LeaveChainResult {
    let ChainItem::Spell { card_id, controller, recycle_on_leave, banish_on_leave, .. } = item else {
        return LeaveChainResult { state: state.clone(), events: Vec::new() };
    };

    // Blind Fury — a spell taken from another player's deck is still theirs.
    let owner = state.spell_owners.as_ref().and_then(|owners| owners.get(card_id.as_str())).copied().unwrap_or(*controller);
    let player = seat_of(state, &owner);

    // R829.1.b.1 — "if the spell would leave the chain after becoming a
    // finalized chain item, and leaving the chain wasn't instructed by its own
    // execution, banish it instead."
    // R416.1 — to the bottom of the Main Deck instead of the trash.
    if recycle_on_leave.is_some() && *reason != ChainExit::ItsOwnExecution {
        let mut next = state.clone();
        let mut seat = player.clone();
        seat.main_deck.push(card_id.clone());
        next.players.insert(player_key(&owner).into(), seat);
        return LeaveChainResult {
            state: next,
            events: vec![GameEvent::CardRecycled { player_id: owner, card_id: card_id.clone() }],
        };
    }

    if banish_on_leave.is_some() && *reason != ChainExit::ItsOwnExecution {
        let mut next = state.clone();
        let mut seat = player.clone();
        seat.banished.push(card_id.clone());
        next.players.insert(player_key(&owner).into(), seat);
        return LeaveChainResult {
            state: next,
            events: vec![
                GameEvent::EventReplaced {
                    player_id: owner,
                    card_id: card_id.clone(),
                    subject: card_id.clone(),
                    replaced: GameEventEventReplacedReplaced::LeavesChain,
                },
                GameEvent::Banished { player_id: owner, card_id: card_id.clone() },
            ],
        };
    }

    let moved = into_trash(state, &player, std::slice::from_ref(card_id));
    let mut next = state.clone();
    let mut seat = player.clone();
    seat.trash = moved.trash.into();
    seat.banished = moved.banished.into();
    next.players.insert(player_key(&owner).into(), seat);
    LeaveChainResult {
        state: next,
        // Endless Riches — banished instead: a banish (Master of Shadows).
        events: banished_instead_of_trash(state, &owner, std::slice::from_ref(card_id)),
    }
}

/// What a chain item is identified by on the board — its card either way.
///
/// TypeScript: `engine/src/chain.ts:262` (`chainItemCardId`).
pub fn chain_item_card_id(item: &ChainItem) -> Str {
    match item {
        ChainItem::Spell { card_id, .. } => card_id.clone(),
        ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => source_id.clone(),
    }
}

/// What "here" resolves to for a chain item: where its source is, or where it
/// stood when it triggered if it has since died (R323.4). Answering both cases
/// the same way means an effect never has to ask whether its source survived.
///
/// TypeScript: `engine/src/chain.ts:271` (`sourceLocationOf`).
pub fn source_location_of(state: &GameState, item: &ChainItem) -> Option<Location> {
    let id = chain_item_card_id(item);
    if let Some(live) = state.permanents.get(&id) {
        return Some(live.location.clone());
    }
    // A battlefield's own abilities happen at the battlefield.
    if state.battlefields.contains_key(&id) {
        return Some(Location::Battlefield { id });
    }
    match item {
        ChainItem::Trigger { source_location, .. } => source_location.clone(),
        ChainItem::Spell { .. } | ChainItem::Ability { .. } => None,
    }
}

/// A chain item's source's Might: current if it is still on the board, else the
/// value noted when it died (R323.4). R711 would give printed Might for a card
/// sitting in the trash, which is a different question from what this one was
/// when its own death trigger fired.
///
/// TypeScript: `engine/src/chain.ts:290` (`sourceMightOf`).
pub fn source_might_of(state: &GameState, item: &ChainItem) -> Option<i64> {
    let card_id = chain_item_card_id(item);
    if state.permanents.contains_key(&card_id) {
        return Some(might_of(state, &card_id));
    }
    match item {
        ChainItem::Trigger { source_might, .. } => *source_might,
        ChainItem::Spell { .. } | ChainItem::Ability { .. } => None,
    }
}

/// TypeScript: `engine/src/chain.ts:299` (`chainExists`).
pub fn chain_exists(state: &GameState) -> bool {
    !state.chain.is_empty()
}

/// R331 — Closed while a chain exists, Open otherwise.
///
/// TypeScript: `engine/src/chain.ts:304` (`isClosedState`).
pub fn is_closed_state(state: &GameState) -> bool {
    chain_exists(state)
}

/// TypeScript: `engine/src/chain.ts:308` (`newestItem`).
pub fn newest_item(state: &GameState) -> Option<ChainItem> {
    state.chain.last().cloned()
}

/// Virtuoso — "you may banish it. Then, if there are four spells banished with
/// me, put each in its trash, channel 4 runes, and draw 1." R420.4.a: the trigger
/// comes after the spell has resolved, so "it" is in its owner's trash by now, or
/// already banished if Endless Riches sent it there instead.
///
/// TypeScript: `engine/src/chain.ts` (`banishSpellWith`).
pub fn banish_spell_with(state: &GameState, card_id: &Str, source_id: &Str, controller: &PlayerId) -> LeaveChainResult {
    let owner = state.spell_owners.as_ref().and_then(|owners| owners.get(card_id.as_str())).copied().unwrap_or(*controller);
    let player = seat_of(state, &owner);
    let in_trash = player.trash.contains(card_id);
    if !in_trash && !player.banished.contains(card_id) {
        return LeaveChainResult { state: state.clone(), events: Vec::new() };
    }
    let mut pile: Vec<Str> = state.banished_with.as_ref().and_then(|all| all.get(source_id.as_str())).cloned().unwrap_or_default();
    pile.push(card_id.clone());
    let mut next = state.clone();
    if in_trash {
        let mut seat = player.clone();
        seat.trash.retain(|id| id != card_id);
        seat.banished.push(card_id.clone());
        next.players.insert(player_key(&owner).into(), seat);
    }
    let mut banished_with = state.banished_with.clone().unwrap_or_default();
    banished_with.insert(source_id.clone(), pile.clone());
    next.banished_with = Some(banished_with);
    let events = if in_trash { vec![GameEvent::Banished { player_id: owner, card_id: card_id.clone() }] } else { Vec::new() };
    if pile.len() < 4 {
        return LeaveChainResult { state: next, events };
    }
    for each in &pile {
        let holder = next.players.values().find(|p| p.banished.contains(each)).cloned();
        let Some(holder) = holder else { continue };
        // Endless Riches — bound for the trash from Banishment, so it is banished instead (`intoTrash`).
        // It never leaves Banishment, so no new `banished` event: nothing was banished that was not already.
        let mut without = holder.clone();
        without.banished.retain(|id| id != each);
        let moved = into_trash(&next, &without, std::slice::from_ref(each));
        let mut seat = holder.clone();
        seat.trash = moved.trash.into();
        seat.banished = moved.banished.into();
        next.players.insert(player_key(&holder.id).into(), seat);
    }
    let mut banished_with = next.banished_with.clone().unwrap_or_default();
    banished_with.insert(source_id.clone(), Vec::new());
    next.banished_with = Some(banished_with);
    let channelled = channel_runes(&next, controller, 4, None);
    let drawn = draw_cards(&channelled.state, controller, 1);
    let mut all = events;
    all.extend(channelled.events);
    all.extend(drawn.events);
    LeaveChainResult { state: drawn.state, events: all }
}
