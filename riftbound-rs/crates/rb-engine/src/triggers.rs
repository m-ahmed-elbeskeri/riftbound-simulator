//! Port of `engine/src/triggers.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Whether an event about `eventCardId`, caused by `eventPlayer`, is the one
/// this subject watches. `self` is about identity; the other two are about
/// whose card it was, which is how the card text reads.
///
/// TypeScript: `engine/src/triggers.ts:567` (`subjectMatches`).
pub(crate) fn subject_matches(subject: &TriggerSubject, event_card_id: &str, event_player: &PlayerId, source_id: &str, controller: &PlayerId) -> bool {
    todo!("port engine/src/triggers.ts:567 subjectMatches")
}

/// Where a source stands right now, or undefined if it is not on the board.
///
/// TypeScript: `engine/src/triggers.ts:592` (`locationOf`).
pub(crate) fn location_of(state: &GameState, source_id: &str) -> Option<Location> {
    todo!("port engine/src/triggers.ts:592 locationOf")
}

/// "Here" for a permanent: at the source's battlefield, where the source is the
/// battlefield itself or something standing on one.
///
/// TypeScript: `engine/src/triggers.ts:600` (`standsHere`).
pub(crate) fn stands_here(state: &GameState, card_id: &str, source_id: &str) -> bool {
    todo!("port engine/src/triggers.ts:600 standsHere")
}

/// TypeScript: `engine/src/triggers.ts:606` (`atBattlefield`).
pub(crate) fn at_battlefield(state: &GameState, source_id: &str, battlefield_id: &str) -> bool {
    todo!("port engine/src/triggers.ts:606 atBattlefield")
}

/// The battlefield an event happened at, when it names one. This is what an
/// ability's "there" resolves to — Deceiver's "when you conquer or hold … play
/// a Reflection token there". Distinct from the source's own location, which is
/// what "here" resolves to and which a Legend does not have (R107.4.b).
///
/// TypeScript: `engine/src/triggers.ts:621` (`locationNamedBy`).
pub(crate) fn location_named_by(event: &GameEvent) -> Option<Location> {
    todo!("port engine/src/triggers.ts:621 locationNamedBy")
}

/// TypeScript: `engine/src/triggers.ts:646` (`matches`).
pub(crate) fn matches(state: &GameState, condition: &TriggerCondition, event: &GameEvent, source_id: &str, controller: &PlayerId, batch: Option<&[GameEvent]>) -> bool {
    todo!("port engine/src/triggers.ts:646 matches")
}

/// Yordle Explorer — a card's printed Power pips, every domain and [A] together.
///
/// TypeScript: `engine/src/triggers.ts:1120` (`printedPowerPips`).
pub(crate) fn printed_power_pips(state: &GameState, card_id: &str) -> i64 {
    todo!("port engine/src/triggers.ts:1120 printedPowerPips")
}

/// Whether a card that has just been played came out of a Facedown Zone. A
/// permanent records it as it enters; a spell is still on the chain when its
/// play is harvested, and its chain item carries it (R811.3).
///
/// TypeScript: `engine/src/triggers.ts:1131` (`playedFromFacedown`).
pub(crate) fn played_from_facedown(state: &GameState, card_id: &str) -> bool {
    todo!("port engine/src/triggers.ts:1131 playedFromFacedown")
}

/// The zone a just-played card came from. The event notes it as the card is
/// played (R359.3.f.3); a permanent or a chain item is asked only for an event
/// that predates the note. A card with no record at all was played from
/// somewhere no `PlaySource` names — Thrill of the Hunt's banishment — which is
/// certainly not the hand.
///
/// TypeScript: `engine/src/triggers.ts:1149` (`playedFromZone`).
pub(crate) fn played_from_zone(state: &GameState, event: &PlayedFromZoneEvent) -> Option<PlaySource> {
    todo!("port engine/src/triggers.ts:1149 playedFromZone")
}

/// What an event is *about*, for a trigger whose effect says "it".
///
/// TypeScript: `engine/src/triggers.ts:1165` (`subjectOf`).
pub(crate) fn subject_of(event: &GameEvent) -> Vec<String> {
    todo!("port engine/src/triggers.ts:1165 subjectOf")
}

/// Everything that could be watching. Permanents, battlefields and each player's
/// Champion Legend are the live sources; a killed permanent is included via the
/// event itself, because R428.1.a.1.b puts a death trigger on the chain even
/// though its source has already left the board.
///
/// TypeScript: `engine/src/triggers.ts:1202` (`triggerSources`).
pub(crate) fn trigger_sources(state: &GameState, events: &[GameEvent]) -> Vec<TriggerSource> {
    todo!("port engine/src/triggers.ts:1202 triggerSources")
}

/// How many "hold effects here trigger an additional time" `player` has at `battlefieldId`.
///
/// TypeScript: `engine/src/triggers.ts:1321` (`holdEchoes`).
pub(crate) fn hold_echoes(state: &GameState, player: &PlayerId, battlefield_id: &str, on: Option<&HoldEchoesOn>) -> i64 {
    todo!("port engine/src/triggers.ts:1321 holdEchoes")
}

/// TypeScript: `engine/src/triggers.ts:1339` (`collectTriggers`).
pub fn collect_triggers(state: &GameState, events: &[GameEvent]) -> Vec<ChainItem> {
    todo!("port engine/src/triggers.ts:1339 collectTriggers")
}

/// TypeScript: `engine/src/triggers.ts:1343` (`harvestTriggers`).
pub fn harvest_triggers(state: &GameState, events: &[GameEvent]) -> TriggerHarvest {
    todo!("port engine/src/triggers.ts:1343 harvestTriggers")
}
