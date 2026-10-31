//! Port of `engine/src/state.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Most of `state.ts` is types, generated into `rb_data`. This is the rest:
//! its constants and the small helpers every module reads the state through.
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

/// Every seat a game could use, in the order a mode fills them.
///
/// TypeScript: `engine/src/state.ts:24` (`SEATS`).
pub const SEATS: [PlayerId; 4] = [PlayerId::P1, PlayerId::P2, PlayerId::P3, PlayerId::P4];

/// TypeScript: `engine/src/state.ts:33` (`DOMAINS`).
pub const DOMAINS: [Domain; 6] = [Domain::Fury, Domain::Calm, Domain::Mind, Domain::Body, Domain::Chaos, Domain::Order];

/// R107.3.b — "Each Facedown Zone has a maximum occupancy of one card."
/// R107.3.b.1 (2026-10-09): "The maximum occupancy of a Facedown Zone can
/// increase or decrease" (Bushwhack Trap); `facedownCapacity` in hidden.ts is
/// the number as it stands for one battlefield, and this is where it starts.
///
/// TypeScript: `engine/src/state.ts:677` (`FACEDOWN_CAPACITY`).
pub const FACEDOWN_CAPACITY: i64 = 1;

/// A `PlayerId` as TypeScript writes it (`"p1"`): the key of `players`,
/// `playedThisTurn` and every other record keyed by player, and what a player
/// is when it stands in a list of targets (`PlayerId` is structurally a
/// `CardId` in TypeScript). Not in `state.ts`; the Rust form of using the id
/// as a string.
pub fn player_key(id: &PlayerId) -> &'static str {
    match id {
        PlayerId::P1 => "p1",
        PlayerId::P2 => "p2",
        PlayerId::P3 => "p3",
        PlayerId::P4 => "p4",
    }
}

/// The `PlayerId` a string names, if it names one of the four seats (whether
/// or not that seat is in this game: ask `is_seated` for that). The inverse of
/// [`player_key`], for a target read back as a player (`as PlayerId`).
pub fn parse_player(id: &str) -> Option<PlayerId> {
    match id {
        "p1" => Some(PlayerId::P1),
        "p2" => Some(PlayerId::P2),
        "p3" => Some(PlayerId::P3),
        "p4" => Some(PlayerId::P4),
        _ => None,
    }
}

/// The name of a `Domain` as TypeScript writes it (`"fury"`): the key of a
/// `PowerCount` (`cost.power`, a pool bucket's `power`).
pub fn domain_key(domain: &Domain) -> &'static str {
    match domain {
        Domain::Fury => "fury",
        Domain::Calm => "calm",
        Domain::Mind => "mind",
        Domain::Body => "body",
        Domain::Chaos => "chaos",
        Domain::Order => "order",
    }
}

/// TypeScript: `engine/src/state.ts:339` (`sameLocation`).
pub fn same_location(a: &Location, b: &Location) -> bool {
    match (a, b) {
        (Location::Base { player: pa }, Location::Base { player: pb }) => pa == pb,
        (Location::Battlefield { id: ia }, Location::Battlefield { id: ib }) => ia == ib,
        _ => false,
    }
}

/// `seatOf` without the copy: the same lookup and the same throw, borrowed.
/// [`seat_of`] keeps the stub's owned signature for callers that want one.
pub fn seat_ref<'a>(state: &'a GameState, player_id: &PlayerId) -> &'a PlayerState {
    match seat_named(state, player_key(player_id)) {
        Some(player) => player,
        None => panic!("no player {} in this game", player_key(player_id)),
    }
}

/// `state.players[key]`: a walk over at most four keys beats hashing one.
#[inline]
pub(crate) fn seat_named<'a>(state: &'a GameState, key: &str) -> Option<&'a PlayerState> {
    state.players.iter().find(|(seat, _)| seat.as_str() == key).map(|(_, player)| player)
}

/// The `PlayerState` for a seated player. Throws for one who is not in this
/// game, which is a programming error rather than a game state: `turnOrder`
/// is the list of who can be asked for.
///
/// TypeScript: `engine/src/state.ts:842` (`seatOf`).
pub fn seat_of(state: &GameState, player_id: &PlayerId) -> PlayerState {
    seat_ref(state, player_id).clone()
}

/// Every legend in a player's Legend Zone: their Champion Legend first, then
/// any an effect has added (R107.4.d.1, 2026-10-09). The one way to ask "which
/// legends does this player have", so a legend Neeko added is read wherever
/// the Champion Legend is.
///
/// TypeScript: `engine/src/state.ts:856` (`legendsOf`).
pub fn legends_of(state: &GameState, player_id: &PlayerId) -> Vec<Str> {
    match seat_named(state, player_key(player_id)) {
        None => Vec::new(),
        Some(seat) => legends_in(seat),
    }
}

/// `legendsOf`, for a caller that already holds the seat.
///
/// TypeScript: `engine/src/state.ts:862` (`legendsIn`).
pub fn legends_in(seat: &PlayerState) -> Vec<Str> {
    let added: &[AddedLegend] = seat.added_legends.as_deref().unwrap_or(&[]);
    if added.is_empty() {
        return match &seat.legend {
            None => Vec::new(),
            Some(legend) => vec![legend.clone()],
        };
    }
    let mut out: Vec<Str> = match &seat.legend {
        None => Vec::new(),
        Some(legend) => vec![legend.clone()],
    };
    out.extend(added.iter().map(|legend| legend.card_id.clone()));
    out
}

/// Whose Legend Zone `cardId` stands in, if it is a legend in one. That player
/// controls it (R191.1; R440.4.a for a legend that was Created).
///
/// TypeScript: `engine/src/state.ts:872` (`legendSeat`).
pub fn legend_seat(state: &GameState, card_id: Option<&str>) -> Option<PlayerId> {
    let card_id = card_id?;
    state
        .turn_order
        .iter()
        .find(|id| match seat_named(state, player_key(id)) {
            None => false,
            Some(seat) => {
                seat.legend.as_deref() == Some(card_id)
                    || seat.added_legends.as_deref().unwrap_or(&[]).iter().any(|legend| legend.card_id == card_id)
            }
        })
        .copied()
}

/// Whether the legend `cardId` is exhausted (R414). False for anything that is no legend in a Legend Zone.
///
/// TypeScript: `engine/src/state.ts:881` (`legendExhausted`).
pub fn legend_exhausted(state: &GameState, card_id: &str) -> bool {
    let owner = legend_seat(state, Some(card_id));
    let seat = owner.and_then(|owner| state.players.get(player_key(&owner)));
    let Some(seat) = seat else { return false };
    if seat.legend.as_deref() == Some(card_id) {
        return seat.legend_exhausted == Some(true);
    }
    seat.added_legends.as_deref().unwrap_or(&[]).iter().any(|legend| legend.card_id == card_id && legend.exhausted)
}

/// Whether the legend `cardId` is Empowered (R441).
///
/// TypeScript: `engine/src/state.ts:890` (`legendEmpowered`).
pub fn legend_empowered(state: &GameState, card_id: &str) -> bool {
    let owner = legend_seat(state, Some(card_id));
    let seat = owner.and_then(|owner| state.players.get(player_key(&owner)));
    let Some(seat) = seat else { return false };
    if seat.legend.as_deref() == Some(card_id) {
        return seat.legend_empowered == Some(true);
    }
    seat.added_legends.as_deref().unwrap_or(&[]).iter().any(|legend| legend.card_id == card_id && legend.empowered)
}

/// The state with the legend `cardId` exhausted or readied, Empowered or not.
/// The Champion Legend keeps its statuses on the player (R107.4.c); an added
/// legend keeps its own. Returns the same state for anything that is no legend.
///
/// TypeScript: `engine/src/state.ts:903` (`withLegendStatus`).
pub fn with_legend_status(state: &GameState, card_id: &str, status: &WithLegendStatusStatus) -> GameState {
    let Some(owner) = legend_seat(state, Some(card_id)) else { return state.clone() };
    let Some(seat) = state.players.get(player_key(&owner)) else { return state.clone() };
    let mut next = seat.clone();
    if seat.legend.as_deref() == Some(card_id) {
        if let Some(exhausted) = status.exhausted {
            next.legend_exhausted = Some(exhausted);
        }
        if let Some(empowered) = status.empowered {
            next.legend_empowered = Some(empowered);
        }
    } else {
        next.added_legends = Some(
            seat.added_legends
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(|legend| {
                    if legend.card_id == card_id {
                        AddedLegend {
                            exhausted: status.exhausted.unwrap_or(legend.exhausted),
                            empowered: status.empowered.unwrap_or(legend.empowered),
                            ..legend.clone()
                        }
                    } else {
                        legend.clone()
                    }
                })
                .collect(),
        );
    }
    let mut out = state.clone();
    out.players.insert(player_key(&owner).into(), next);
    out
}

/// Narrows a chosen id to a player who is actually in this game.
///
/// `PlayerId` is structurally a `CardId`, which is what lets a card target a
/// player at all (ROADMAP §6c) — so an effect that reads a target back has to
/// ask whether it named a seat. This used to be written inline as
/// `id !== "p1" && id !== "p2"`, which stopped being a narrowing and started
/// being a silent two-player restriction the moment a third seat existed: a
/// discard aimed at p3 did nothing at all, and the compiler had no way to say
/// so, because it is a comparison rather than a type.
///
/// TypeScript: `engine/src/state.ts:944` (`isSeated`).
pub fn is_seated(state: &GameState, id: Option<&str>) -> bool {
    state.turn_order.iter().any(|seat| Some(player_key(seat)) == id)
}

/// R812.1.c — what this player has finalized this turn; nothing, by default.
///
/// TypeScript: `engine/src/state.ts:952` (`playedBy`).
pub fn played_by(state: &GameState, player_id: &PlayerId) -> Vec<Str> {
    state.played_this_turn.get(player_key(player_id)).cloned().unwrap_or_default()
}

/// R115.1.c — "The Turn Order generates a looping queue of turns", so the next
/// player wraps around the end. In a Duel this is the opponent; with three
/// seats it is not, which is the whole reason this is not a flip.
///
/// TypeScript: `engine/src/state.ts:961` (`nextInTurnOrder`).
pub fn next_in_turn_order(state: &GameState, player_id: &PlayerId) -> PlayerId {
    let Some(at) = state.turn_order.iter().position(|id| id == player_id) else {
        panic!("no player {} in this game", player_key(player_id));
    };
    state.turn_order[(at + 1) % state.turn_order.len()]
}

/// R483.2.b — a mode defines "the number of opponents", and only a Duel makes
/// that one. Everyone seated who is not this player, in turn order.
///
/// TypeScript: `engine/src/state.ts:974` (`opponentsOf`).
pub fn opponents_of(state: &GameState, player_id: &PlayerId) -> Vec<PlayerId> {
    state.turn_order.iter().filter(|id| *id != player_id).copied().collect()
}

/// Turn order rotated to start at `playerId` — R303.2.a sequences everything
/// simultaneous this way, "starting with the current Turn Player".
///
/// TypeScript: `engine/src/state.ts:982` (`turnOrderFrom`).
pub fn turn_order_from(state: &GameState, player_id: &PlayerId) -> Vec<PlayerId> {
    let Some(at) = state.turn_order.iter().position(|id| id == player_id) else {
        return (*state.turn_order).clone();
    };
    let mut out = state.turn_order[at..].to_vec();
    out.extend_from_slice(&state.turn_order[..at]);
    out
}

/// R178.3 — whether a card is of this type, as either of its types.
///
/// TypeScript: `engine/src/state.ts` (`cardIsType`).
pub fn card_is_type<C: std::ops::Deref<Target = CardInstance>>(card: Option<&C>, card_type: CardType) -> bool {
    card.is_some_and(|card| {
        let card: &CardInstance = card;
        card.r#type == card_type || card.also_type == Some(card_type)
    })
}

/// R56 / R183 — where a card goes when it leaves the board.
///
/// TypeScript: `engine/src/state.ts:992` (`ownerOf`).
pub fn owner_of(permanent: &PermanentState) -> PlayerId {
    permanent.owner.unwrap_or(permanent.controller)
}

/// Every permanent at a location, in insertion order.
///
/// TypeScript: `engine/src/state.ts:997` (`permanentsAt`).
pub fn permanents_at(state: &GameState, location: &Location) -> Vec<PermanentState> {
    state.permanents.values().filter(|permanent| same_location(&permanent.location, location)).cloned().collect()
}

/// TypeScript: `engine/src/state.ts:1006` (`permanentsControlledBy`).
pub fn permanents_controlled_by(state: &GameState, player_id: &PlayerId) -> Vec<PermanentState> {
    state
        .permanents
        .values()
        .filter(|permanent| crate::layers::controller_of(state, &permanent.card_id) == *player_id)
        .cloned()
        .collect()
}
