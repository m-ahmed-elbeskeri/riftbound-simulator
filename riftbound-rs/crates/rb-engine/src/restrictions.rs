//! Port of `engine/src/restrictions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Every restriction aura on the board, with where it is and whose it is.
///
/// Unlike `boardAuraSources`, an *uncontrolled* battlefield is included.
/// R190.6.d ignores a battlefield's instructions when they say "you" and nobody
/// holds it — but Rockfall Path's "Units can't be played here" says no such
/// thing, and an aura naming a side is filtered out below on its own.
///
/// TypeScript: `engine/src/restrictions.ts:38` (`auras`).
pub(crate) fn auras(state: &GameState, what: &EffectRestrictPlayerRestrictionWhat) -> Vec<AuraSource> {
    todo!("port engine/src/restrictions.ts:38 auras")
}

/// Whether an aura naming a side reaches `playerId`.
///
/// TypeScript: `engine/src/restrictions.ts:104` (`reaches`).
pub(crate) fn reaches(source: &AuraSource, player_id: &PlayerId) -> bool {
    todo!("port engine/src/restrictions.ts:104 reaches")
}

/// "…*here*" — the aura only reaches its own battlefield. A source that is
/// nowhere reaches nothing rather than everything, the same reading
/// `awayFromSource` takes in `legalTargets`.
///
/// TypeScript: `engine/src/restrictions.ts:116` (`coversLocation`).
pub(crate) fn covers_location(source: &AuraSource, location: Option<&Location>) -> bool {
    todo!("port engine/src/restrictions.ts:116 coversLocation")
}

/// Tianna Crownguard — "While I'm at a battlefield, opponents can't score
/// points." Forgotten Monument — "Players can't score here until their third
/// turn."
///
/// R470 makes scoring the usual consequence of holding a battlefield, so this
/// is asked of the battlefield being scored rather than of the player alone.
///
/// TypeScript: `engine/src/restrictions.ts:130` (`cannotScore`).
pub fn cannot_score(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    todo!("port engine/src/restrictions.ts:130 cannotScore")
}

/// How many turns `playerId` has had, the current one included. R115.1's turn
/// queue visits the seats in order, so turn N belongs to seat (N - 1) mod
/// seats, and a seat has had one turn for each time the queue reached it.
///
/// TypeScript: `engine/src/restrictions.ts:154` (`ownTurnsStarted`).
pub(crate) fn own_turns_started(state: &GameState, player_id: &PlayerId) -> i64 {
    todo!("port engine/src/restrictions.ts:154 ownTurnsStarted")
}

/// Tianna Crownguard — "opponents can't gain points", from any source.
///
/// TypeScript: `engine/src/restrictions.ts:162` (`cannotGainPoints`).
pub fn cannot_gain_points(state: &GameState, player_id: &PlayerId) -> bool {
    todo!("port engine/src/restrictions.ts:162 cannotGainPoints")
}

/// Brynhir Thundersong — "opponents can't play cards this turn"; Lilting
/// Lullaby — "its controller can't play spells this turn"; Fallen Feline —
/// "opponents can't play spells with that name"; Mageseeker Warden —
/// "opponents can only play units to their base"; Rockfall Path — "Units can't
/// be played here".
///
/// One question, because they differ only in what they name: the player, the
/// card, and the destination are all qualifiers on the same restriction.
///
/// TypeScript: `engine/src/restrictions.ts:176` (`cannotPlay`).
pub fn cannot_play(state: &GameState, player_id: &PlayerId, card_id: &str, destination: Option<&Location>) -> bool {
    todo!("port engine/src/restrictions.ts:176 cannotPlay")
}

/// Mel, Newly Awakened — "your spells and abilities can't be countered".
///
/// Decree of Rage's printed "This can't be countered" is the [Uncounterable]
/// keyword instead, read straight off the card: R711 leaves a spell on the
/// chain on its printed values, and a keyword is one.
///
/// TypeScript: `engine/src/restrictions.ts:223` (`cannotBeCountered`).
pub fn cannot_be_countered(state: &GameState, card_id: &str, controller: &PlayerId) -> bool {
    todo!("port engine/src/restrictions.ts:223 cannotBeCountered")
}

/// Noxus Saboteur — "Your opponents' [Hidden] cards can't be revealed here."
///
/// R421.4 is the whole of what this can forbid: nothing else in the pool
/// reveals a facedown card. Scuttle Crab's "you can look at their facedown
/// cards" is not a reveal — R424.2.b says showing Private information "does
/// not count as revealing and does not trigger any effects that trigger when
/// cards are revealed" — and Monster Harpoon only reaches your own.
///
/// `playerId` is whose facedown card it is, which is what "your opponents'"
/// names.
///
/// TypeScript: `engine/src/restrictions.ts:245` (`cannotBeRevealed`).
pub fn cannot_be_revealed(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    todo!("port engine/src/restrictions.ts:245 cannotBeRevealed")
}
