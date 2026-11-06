//! Port of `engine/src/hidden.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
#![allow(clippy::too_many_arguments)]

use crate::cost::spend;
use crate::decisions::NO_TARGET;
use crate::layers::{has_keyword, abilities_of, controller_of};
use crate::prelude::*;
use crate::restrictions::cannot_be_revealed;
use crate::state::{legends_of, player_key, seat_ref, FACEDOWN_CAPACITY};
use crate::trash::{banished_instead_of_trash, into_trash};

/// R811.1.b — the Hide cost is "[A]": one Power of any domain. R811.3 leaves the
/// card's own cost alone; hiding is an alternative to playing it, not a discount.
///
/// A function because an `IndexMap` cannot be a `const`.
///
/// TypeScript: `engine/src/hidden.ts:22` (`HIDE_COST`).
pub fn hide_cost() -> Cost {
    Cost { energy: 0, power: IndexMap::default(), any_power: 1 }
}

/// R107.3 — the cards in one battlefield's Facedown Zone, in the order they
/// were hidden. One at most (R107.3.b) unless something has raised the zone's
/// maximum occupancy (R107.3.b.1, 2026-10-09: Bushwhack Trap), and then the
/// rest are in `GameState.facedownExtra`.
///
/// TypeScript: `engine/src/hidden.ts:52` (`facedownCardsAt`).
pub fn facedown_cards_at(state: &GameState, battlefield_id: &str) -> Vec<FacedownCard> {
    let more: &[FacedownCard] = state.facedown_extra.as_ref().and_then(|extra| extra.get(battlefield_id)).map(Vec::as_slice).unwrap_or(&[]);
    match state.facedown.get(battlefield_id) {
        None => more.to_vec(),
        Some(first) => {
            let mut out = vec![first.clone()];
            out.extend(more.iter().cloned());
            out
        }
    }
}

/// Every card in every Facedown Zone. The one walk of the zones: anything that
/// asks "which cards are face down" reads this, so a second card at a
/// battlefield is seen wherever the first would be.
///
/// TypeScript: `engine/src/hidden.ts:66` (`everyFacedown`).
pub fn every_facedown(state: &GameState) -> Vec<FacedownEntry> {
    let mut battlefield_ids: Vec<Str> = state.facedown.keys().cloned().collect();
    if let Some(extra) = &state.facedown_extra {
        for battlefield_id in extra.keys() {
            if !battlefield_ids.contains(battlefield_id) {
                battlefield_ids.push(battlefield_id.clone());
            }
        }
    }
    battlefield_ids
        .iter()
        .flat_map(|battlefield_id| {
            facedown_cards_at(state, battlefield_id).into_iter().map(move |entry| FacedownEntry {
                battlefield_id: battlefield_id.clone(),
                card_id: entry.card_id,
                controller: entry.controller,
                hidden_on_turn: entry.hidden_on_turn,
            })
        })
        .collect()
}

/// R107.3.b — "Each Facedown Zone has a maximum occupancy of one card", and
/// R107.3.b.1 (2026-10-09): "The maximum occupancy of a Facedown Zone can
/// increase or decrease." Bushwhack Trap is what does: "While you or an ally
/// control this battlefield, that player may hide an additional card here", so
/// each `facedownCapacity` ability on a permanent standing at the battlefield
/// counts while that permanent's controller is the one who controls the
/// battlefield. An uncontrolled battlefield has nobody to hide there at all
/// (R107.3.c).
///
/// TypeScript: `engine/src/hidden.ts:86` (`facedownCapacity`).
pub fn facedown_capacity(state: &GameState, battlefield_id: &str) -> i64 {
    let mut capacity = FACEDOWN_CAPACITY;
    let Some(holder) = state.battlefields.get(battlefield_id).and_then(|battlefield| battlefield.controller) else {
        return capacity;
    };
    for permanent in state.permanents.values() {
        let Location::Battlefield { id } = &permanent.location else { continue };
        if id != battlefield_id {
            continue;
        }
        if controller_of(state, &permanent.card_id) != holder {
            continue;
        }
        for ability in abilities_of(state, &permanent.card_id).iter() {
            if let Ability::FacedownCapacity { extra } = ability {
                capacity += extra;
            }
        }
    }
    capacity
}

/// Swift Scout — "You may pay [1] to hide a card with [Hidden] instead of [A]."
/// The alternative a player's Legend offers, if it offers one. R107.4.c keeps
/// the Legend in play for the whole game, so it is always there to be read.
///
/// TypeScript: `engine/src/hidden.ts:109` (`alternativeHideCost`).
pub fn alternative_hide_cost(state: &GameState, player_id: &PlayerId) -> Option<Cost> {
    // Any legend in their Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
    for legend in legends_of(state, player_id) {
        for ability in abilities_of(state, &legend).iter() {
            if let Ability::HideCost { cost } = ability {
                return Some(cost.clone());
            }
        }
    }
    None
}

/// Guerilla Warfare — "You can hide cards ignoring costs this turn." A
/// permission on the player, carried on the modifier list until R317.2.c.
///
/// TypeScript: `engine/src/hidden.ts:126` (`hidesForFree`).
pub fn hides_for_free(state: &GameState, player_id: &PlayerId) -> bool {
    let key = player_key(player_id);
    state
        .modifiers
        .iter()
        .any(|modifier| modifier.target_id == key && matches!(modifier.modification, Modification::HideIgnoringCost { .. }))
}

/// R421 — Hide places a card facedown at a battlefield you control. R811.1.c.2
/// is why this is not part of playing a card: hiding does not open a chain, so
/// it resolves immediately and the opponent never gets a window on it.
///
/// `alternativeCost` pays the Legend's alternative (Swift Scout) instead of
/// R811.1.b's [A]. With the cost waived altogether there is nothing to choose
/// between, so asking for the alternative then is refused rather than offered
/// as a second way to do the same thing.
///
/// TypeScript: `engine/src/hidden.ts:144` (`hide`).
pub fn hide(state: &GameState, player_id: &PlayerId, card_id: &str, battlefield_id: &str, alternative_cost: Option<bool>) -> HideResult {
    let alternative_cost = alternative_cost.unwrap_or(false);
    let reject = HideResult::Literal;
    let player = seat_ref(state, player_id);

    if !state.cards.contains_key(card_id) {
        return reject(HideResultLiteral::CardNotFound);
    }
    // R811.1.a — the keyword is the prerequisite for the action (R811.1).
    if !has_keyword(state, card_id, Keyword::Hidden) {
        return reject(HideResultLiteral::NotHidden);
    }

    // R811.1.b — "while this card is in your hand or in your Champion Zone".
    let from_champion_zone = player.champion.as_deref() == Some(card_id);
    if !player.hand.iter().any(|id| id == card_id) && !from_champion_zone {
        return reject(HideResultLiteral::NotInHand);
    }

    // R811.1.b — "on your turn during an Open State".
    if state.turn.player != *player_id {
        return reject(HideResultLiteral::NotYourTurn);
    }
    if state.turn.phase != Phase::Main {
        return reject(HideResultLiteral::WrongPhase);
    }
    if state.showdown.is_some() || !state.chain.is_empty() {
        return reject(HideResultLiteral::NotOpenState);
    }

    // R107.3.c — the controller of the card must control the battlefield.
    if state.battlefields.get(battlefield_id).and_then(|battlefield| battlefield.controller) != Some(*player_id) {
        return reject(HideResultLiteral::BattlefieldNotControlled);
    }
    // R107.3.b / R811.1.b — "that doesn't already have a facedown card hidden
    // there", up to the zone's maximum occupancy: one, or more while a Bushwhack
    // Trap lets this player "hide an additional card here" (R107.3.b.1,
    // 2026-10-09).
    let there = facedown_cards_at(state, battlefield_id);
    if there.len() as i64 >= facedown_capacity(state, battlefield_id) {
        return reject(HideResultLiteral::FacedownZoneOccupied);
    }

    let free = hides_for_free(state, player_id);
    let alternative = if alternative_cost { alternative_hide_cost(state, player_id) } else { None };
    if alternative_cost && (free || alternative.is_none()) {
        return reject(HideResultLiteral::NoAlternativeCost);
    }
    let price: Cost = if free { Cost { energy: 0, power: IndexMap::default(), any_power: 0 } } else { alternative.unwrap_or_else(hide_cost) };

    let remaining_pool = if free {
        Some(player.rune_pool.clone())
    } else {
        spend(&player.rune_pool, &price, &PaymentPurpose::Hide { in_showdown: Some(state.showdown.is_some()) })
    };
    let Some(remaining_pool) = remaining_pool else { return reject(HideResultLiteral::CannotAffordCost) };

    let facedown = FacedownCard { card_id: card_id.into(), controller: *player_id, hidden_on_turn: state.turn.number };

    let mut next = state.clone();
    let mut seat = player.clone();
    seat.hand.retain(|id| id != card_id);
    if from_champion_zone {
        seat.champion = None;
    }
    seat.rune_pool = remaining_pool;
    next.players.insert(player_key(player_id).into(), seat);
    // The zone's first card is `facedown`'s; one hidden beside it is listed
    // after it in `facedownExtra`.
    if there.is_empty() {
        next.facedown.insert(battlefield_id.into(), facedown);
    } else {
        let mut extra = state.facedown_extra.clone().unwrap_or_default();
        let mut beside = extra.get(battlefield_id).cloned().unwrap_or_default();
        beside.push(facedown);
        extra.insert(battlefield_id.into(), beside);
        next.facedown_extra = Some(extra);
    }

    HideResult::HideOutcome(HideOutcome {
        state: next,
        events: vec![
            GameEvent::CostPaid { player_id: *player_id, card_id: card_id.into(), cost: price, for_ability: None },
            GameEvent::CardHidden { player_id: *player_id, card_id: card_id.into(), battlefield_id: battlefield_id.into() },
        ],
    })
}

/// Which battlefield, if any, has `cardId` facedown at it.
///
/// TypeScript: `engine/src/hidden.ts:234` (`facedownAt`).
pub fn facedown_at(state: &GameState, card_id: &str) -> Option<Str> {
    every_facedown(state).into_iter().find(|entry| entry.card_id == card_id).map(|entry| entry.battlefield_id)
}

/// R811.1.b — "Beginning on the next turn, this gains [Reaction] and you may
/// play this, ignoring its base cost." The turn it was hidden on is the one turn
/// it cannot be played, whoever's turn it is now.
///
/// TypeScript: `engine/src/hidden.ts:246` (`playableFromFacedown`).
pub fn playable_from_facedown(state: &GameState, player_id: &PlayerId, card_id: &str) -> Option<Str> {
    let entry = every_facedown(state).into_iter().find(|each| each.card_id == card_id)?;
    if entry.controller != *player_id {
        return None;
    }
    let battlefield_id = entry.battlefield_id;
    if state.turn.number <= entry.hidden_on_turn {
        return None;
    }

    // Noxus Saboteur — "Your opponents' [Hidden] cards can't be revealed here."
    //
    // R421.4 is a prerequisite of the move, not a remark about it: "if a
    // facedown card *would* change zones … its owner reveals it to all
    // players." The reveal is the flip. An action whose required consequence is
    // forbidden cannot be taken, so a card that cannot be revealed here cannot
    // be played from here either — which is the whole of what the card does.
    // Reading it as forbidding only the disclosure makes it forbid nothing:
    // R108.1.b would make the card Public Information on the Chain a moment
    // later regardless.
    if cannot_be_revealed(state, player_id, &battlefield_id) {
        return None;
    }

    Some(battlefield_id)
}

/// R811.1.d.1 — "A hidden permanent must be played to that battlefield."
///
/// TypeScript: `engine/src/hidden.ts:272` (`forcedDestination`).
pub fn forced_destination(battlefield_id: &str) -> Location {
    Location::Battlefield { id: battlefield_id.into() }
}

/// R421.4 — "If a facedown card would change zones or if the game ends, its
/// owner reveals it to all players."
///
/// The only reveal of a facedown card the game has. R424.1.a makes Revealed a
/// temporary *state* rather than a move, and R424.1.a.1 lets other cards
/// reference the act — which is what makes this worth emitting even though the
/// card is on its way somewhere public anyway.
///
/// **Its lifetime is not defined by the rules.** R424.1.a.3 gives a duration
/// only for a reveal "caused by a Reveal action as instructed by a spell or
/// ability", and this one is caused by the rules. It is treated as lasting to
/// the end of the current resolution, like every other reveal here, because
/// the card is leaving for a public zone and the state has nothing left to
/// describe once it arrives. Written up as a deviation.
///
/// TypeScript: `engine/src/hidden.ts:292` (`revealFacedown`).
pub fn reveal_facedown(state: &GameState, card_id: &str, battlefield_id: &str, owner: &PlayerId) -> HideOutcome {
    // Noxus Saboteur — "Your opponents' [Hidden] cards can't be revealed here."
    //
    // A play that would need this reveal never gets here: `playableFromFacedown`
    // refuses it, so the card stays facedown. What still reaches this is the
    // forced removal — R323.7 sweeps a facedown card to the trash when its
    // controller loses the battlefield, and that is the game removing the card
    // rather than a player taking an action, so there is no action to forbid.
    // The reveal is skipped and the removal proceeds. Written up: the rules do
    // not say which of "can't be revealed" and "must be removed" gives way.
    if cannot_be_revealed(state, owner, battlefield_id) {
        return HideOutcome { state: state.clone(), events: Vec::new() };
    }

    let mut next = state.clone();
    next.revealed.push(card_id.into());
    HideOutcome { state: next, events: vec![GameEvent::CardRevealed { player_id: *owner, card_id: card_id.into() }] }
}

/// Takes a card out of its zone, leaving the rest of the state alone: the one
/// named by `cardId`, or with no `cardId` every card the zone holds. When the
/// zone's first card goes and another is hidden beside it (Bushwhack Trap),
/// that one moves up, so `facedown[battlefieldId]` stays set for as long as
/// the zone holds anything.
///
/// TypeScript: `engine/src/hidden.ts:324` (`clearFacedown`).
pub fn clear_facedown(state: &GameState, battlefield_id: &str, card_id: Option<&str>) -> GameState {
    let kept: Vec<FacedownCard> = match card_id {
        None => Vec::new(),
        Some(card_id) => facedown_cards_at(state, battlefield_id).into_iter().filter(|entry| entry.card_id != card_id).collect(),
    };
    let mut kept = kept.into_iter();
    let first = kept.next();
    let more: Vec<FacedownCard> = kept.collect();

    // `{ [battlefieldId]: _gone, ...rest }`, or the zone's key set in place.
    let mut facedown = state.facedown.clone();
    match first {
        None => {
            facedown.shift_remove(battlefield_id);
        }
        Some(first) => {
            facedown.insert(battlefield_id.into(), first);
        }
    }
    let mut next = state.clone();
    next.facedown = facedown;
    let Some(extra) = &state.facedown_extra else { return next };

    // `{ ...others, [battlefieldId]: more }` with the key taken out first, so a
    // zone that still holds a second card goes to the end of the record.
    let mut facedown_extra = extra.clone();
    facedown_extra.shift_remove(battlefield_id);
    if !more.is_empty() {
        facedown_extra.insert(battlefield_id.into(), more);
    }
    // No zone holds a second card any more: the field goes with the last of
    // them, so the state reads as one that never had it.
    next.facedown_extra = if facedown_extra.is_empty() { None } else { Some(facedown_extra) };
    next
}

/// R421.4 then the trash: a facedown card leaving its zone for its owner's
/// trash, revealed on the way. What R323.7 does to every card at a battlefield
/// its controller lost, and what R107.3.b.2 does to the ones a shrunken zone
/// no longer holds.
///
/// TypeScript: `engine/src/hidden.ts:355` (`trashFacedown`).
pub(crate) fn trash_facedown(state: &GameState, entry: &FacedownEntry) -> HideOutcome {
    // R421.4 — it is changing zones, so its owner reveals it first.
    let shown = reveal_facedown(state, &entry.card_id, &entry.battlefield_id, &entry.controller);
    // Read off the state as it stands, not as the sweep began: one player may
    // lose several facedown cards in a single cleanup.
    let owner = seat_ref(&shown.state, &entry.controller);
    let gone = [entry.card_id.clone()];
    let landed = into_trash(&shown.state, owner, &gone);
    let mut seat = owner.clone();
    seat.trash = landed.trash.into();
    seat.banished = landed.banished.into();

    let mut next = clear_facedown(&shown.state, &entry.battlefield_id, Some(&entry.card_id));
    let mut players = shown.state.players.clone();
    players.insert(player_key(&entry.controller).into(), seat);
    next.players = players;

    let mut events = shown.events.clone();
    events.push(GameEvent::FacedownRemoved {
        player_id: entry.controller,
        card_id: entry.card_id.clone(),
        battlefield_id: entry.battlefield_id.clone(),
    });
    // Endless Riches — banished instead: a banish (Master of Shadows).
    events.extend(banished_instead_of_trash(&shown.state, &entry.controller, &gone));
    HideOutcome { state: next, events }
}

/// R107.3.b.2 (2026-10-09) — "If the maximum occupancy of a Facedown Zone
/// decreases to a number less than the number of cards currently located
/// there, the controller of that Facedown Zone must put a number of cards
/// equal to the difference in the trash from the Facedown Zone." The first
/// zone holding more than it may (a Bushwhack Trap left, or changed hands),
/// with how many cards have to go; undefined when every zone fits.
///
/// TypeScript: `engine/src/hidden.ts:397` (`overfullFacedown`).
pub fn overfull_facedown(state: &GameState) -> Option<OverfullFacedownResult> {
    let extra = state.facedown_extra.as_ref()?;
    for battlefield_id in extra.keys() {
        let cards = facedown_cards_at(state, battlefield_id);
        let excess = cards.len() as i64 - facedown_capacity(state, battlefield_id);
        let Some(controller) = cards.first().map(|entry| entry.controller) else { continue };
        if excess <= 0 {
            continue;
        }
        return Some(OverfullFacedownResult {
            battlefield_id: battlefield_id.clone(),
            controller,
            cards: cards.into_iter().map(|entry| entry.card_id).collect(),
            excess,
        });
    }
    None
}

/// R107.3.b.2 — puts the named cards of one Facedown Zone into their owner's
/// trash (revealed on the way, R421.4). Cards that are not in that zone are
/// passed over.
///
/// TypeScript: `engine/src/hidden.ts:415` (`trimFacedown`).
pub fn trim_facedown(state: &GameState, battlefield_id: &str, card_ids: &[Str]) -> HideOutcome {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for card_id in card_ids {
        let Some(entry) = facedown_cards_at(&current, battlefield_id).into_iter().find(|each| each.card_id == *card_id) else {
            continue;
        };
        let entry = FacedownEntry {
            battlefield_id: battlefield_id.into(),
            card_id: entry.card_id,
            controller: entry.controller,
            hidden_on_turn: entry.hidden_on_turn,
        };
        let gone = trash_facedown(&current, &entry);
        current = gone.state;
        events.extend(gone.events);
    }
    HideOutcome { state: current, events }
}

/// R323.7 — "Remove all Hidden cards from all Battlefields that are not
/// controlled by the same player and place them in their owner's Trash."
/// R107.3.d says the same thing from the zone's side: losing control of the
/// battlefield costs you what you hid there.
///
/// TypeScript: `engine/src/hidden.ts:438` (`sweepFacedown`).
pub fn sweep_facedown(state: &GameState) -> HideOutcome {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();

    // Every card of the zone goes, a second one hidden beside the first
    // included (R107.3.d: "any cards in the Facedown Zone").
    for entry in every_facedown(state) {
        if state.battlefields.get(&entry.battlefield_id).and_then(|battlefield| battlefield.controller) == Some(entry.controller) {
            continue;
        }
        let gone = trash_facedown(&current, &entry);
        current = gone.state;
        events.extend(gone.events);
    }

    HideOutcome { state: current, events }
}

/// "At that battlefield" (R811.1.d.2, R811.1.d.3): a permanent standing there,
/// or the battlefield itself. A player or a chain item is at no battlefield.
///
/// TypeScript: `engine/src/hidden.ts:460` (`atHiddenBattlefield`).
pub fn at_hidden_battlefield(state: &GameState, id: &str, battlefield_id: &str) -> bool {
    if id == battlefield_id {
        return true;
    }
    matches!(state.permanents.get(id).map(|permanent| &permanent.location), Some(Location::Battlefield { id }) if id == battlefield_id)
}

/// R811.1.d.2 (2026-10-09) — "If a hidden spell chooses any targets, those
/// targets must be chosen from among options at the battlefield it was played
/// from, unless it explicitly restricts targeting in such a way that makes this
/// impossible." R811.1.d.3 says the same of a hidden permanent's play effect and
/// "the battlefield it was played to". R811.1.d.4 judges each target on its
/// own, so this narrows one filter's `legal` list at a time.
///
/// **The exception is approximated.** The rule asks whether the *wording* makes
/// choosing there impossible — "an enemy unit in a base", "a player". What is
/// checked instead is whether anything there qualifies right now: a filter with
/// no legal choice at the battlefield keeps its full list. That covers every
/// wording that rules the battlefield out, and also lets a filter whose wording
/// merely *happens* to find nothing there reach elsewhere. Written up as a
/// deviation. Declining an optional target (`NO_TARGET`) is always kept.
///
/// `source_gone`: R811.1.d.3.a — a play effect reads where it was played off its
/// source, and "if the unit is no longer on the board when the play effect
/// attempts to finalize, it will not be able to choose a legal target". A
/// filter the exception does not free has nothing left to choose.
///
/// TypeScript: `engine/src/hidden.ts:487` (`narrowToHiddenBattlefield`).
pub fn narrow_to_hidden_battlefield(state: &GameState, legal: &[Str], battlefield_id: Option<&str>, source_gone: bool) -> Vec<Str> {
    let Some(battlefield_id) = battlefield_id else { return legal.to_vec() };
    let there: Vec<Str> = legal.iter().filter(|id| id.as_str() != NO_TARGET && at_hidden_battlefield(state, id, battlefield_id)).cloned().collect();
    if there.is_empty() {
        return legal.to_vec();
    }
    let mut kept = if source_gone { Vec::new() } else { there };
    if legal.iter().any(|id| id == NO_TARGET) {
        kept.push(NO_TARGET.into());
    }
    kept
}

/// R811.1.d.3 (2026-10-09) — the battlefield a triggered ability's targets are
/// held to, if it is the *play effect* of a permanent played from facedown:
/// "When you play me" on the card itself, raised by that play. "The battlefield
/// it was played to", which the play names: R811.1.d.1 puts it where it was
/// hidden, and Last Caress anywhere ("even from face down, can be played to any
/// battlefield", the rule's own Blastcone Fae example). Noted as it triggers
/// (`hiddenAt` on the chain item), where it stands afterwards does not change it.
///
/// TypeScript: `engine/src/hidden.ts:509` (`hiddenPlayEffectBattlefield`).
pub fn hidden_play_effect_battlefield(ability: &TriggeredAbility, inciting: &GameEvent) -> Option<Str> {
    let subject = match &ability.trigger {
        TriggerCondition::UnitPlayed { subject, .. } | TriggerCondition::CardPlayed { subject, .. } => subject,
        _ => return None,
    };
    if *subject != TriggerSubject::SelfRef {
        return None;
    }
    let GameEvent::UnitPlayed { location, from: Some(PlaySource::Facedown), .. } = inciting else { return None };
    match location {
        Some(Location::Battlefield { id }) => Some(id.clone()),
        _ => None,
    }
}

/// R359.3.e.2.a (2026-10-09) — a hidden spell's restriction is a targeting
/// requirement it is judged on again as it resolves: "If the unit it chooses
/// moves to a different location, that unit will be an illegal target on
/// resolution of Temporal Breach." R811.1.d.3.a holds a play effect the same
/// way, and once its source is off the board it "will not be able to reference
/// the information of where the unit was played from, and it will mistarget".
///
/// Whether the target at `index` of an item R811.1.d held to `hidden_at` has
/// lost its place: it was chosen there (not one of `hidden_free`, which the
/// exception let reach elsewhere) and is not there now, or the play effect's
/// source has gone.
///
/// TypeScript: `engine/src/hidden.ts:535` (`leftHiddenBattlefield`).
pub fn left_hidden_battlefield(state: &GameState, hidden_at: Option<&str>, hidden_free: Option<&[i64]>, index: usize, target_id: &str, source_gone: bool) -> bool {
    let Some(hidden_at) = hidden_at else { return false };
    if target_id == NO_TARGET {
        return false;
    }
    if hidden_free.is_some_and(|free| free.contains(&(index as i64))) {
        return false;
    }
    source_gone || !at_hidden_battlefield(state, target_id, hidden_at)
}
