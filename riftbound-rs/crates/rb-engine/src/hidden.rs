//! Port of `engine/src/hidden.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `HIDE_COST` (engine/src/hidden.ts:22)

/// R107.3 — the cards in one battlefield's Facedown Zone, in the order they
/// were hidden. One at most (R107.3.b) unless something has raised the zone's
/// maximum occupancy (R107.3.b.1, 2026-10-09: Bushwhack Trap), and then the
/// rest are in `GameState.facedownExtra`.
///
/// TypeScript: `engine/src/hidden.ts:52` (`facedownCardsAt`).
pub fn facedown_cards_at(state: &GameState, battlefield_id: &str) -> Vec<FacedownCard> {
    todo!("port engine/src/hidden.ts:52 facedownCardsAt")
}

/// Every card in every Facedown Zone. The one walk of the zones: anything that
/// asks "which cards are face down" reads this, so a second card at a
/// battlefield is seen wherever the first would be.
///
/// TypeScript: `engine/src/hidden.ts:66` (`everyFacedown`).
pub fn every_facedown(state: &GameState) -> Vec<FacedownEntry> {
    todo!("port engine/src/hidden.ts:66 everyFacedown")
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
    todo!("port engine/src/hidden.ts:86 facedownCapacity")
}

/// Swift Scout — "You may pay [1] to hide a card with [Hidden] instead of [A]."
/// The alternative a player's Legend offers, if it offers one. R107.4.c keeps
/// the Legend in play for the whole game, so it is always there to be read.
///
/// TypeScript: `engine/src/hidden.ts:109` (`alternativeHideCost`).
pub fn alternative_hide_cost(state: &GameState, player_id: &PlayerId) -> Option<Cost> {
    todo!("port engine/src/hidden.ts:109 alternativeHideCost")
}

/// Guerilla Warfare — "You can hide cards ignoring costs this turn." A
/// permission on the player, carried on the modifier list until R317.2.c.
///
/// TypeScript: `engine/src/hidden.ts:126` (`hidesForFree`).
pub fn hides_for_free(state: &GameState, player_id: &PlayerId) -> bool {
    todo!("port engine/src/hidden.ts:126 hidesForFree")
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
    todo!("port engine/src/hidden.ts:144 hide")
}

/// Which battlefield, if any, has `cardId` facedown at it.
///
/// TypeScript: `engine/src/hidden.ts:234` (`facedownAt`).
pub fn facedown_at(state: &GameState, card_id: &str) -> Option<String> {
    todo!("port engine/src/hidden.ts:234 facedownAt")
}

/// R811.1.b — "Beginning on the next turn, this gains [Reaction] and you may
/// play this, ignoring its base cost." The turn it was hidden on is the one turn
/// it cannot be played, whoever's turn it is now.
///
/// TypeScript: `engine/src/hidden.ts:246` (`playableFromFacedown`).
pub fn playable_from_facedown(state: &GameState, player_id: &PlayerId, card_id: &str) -> Option<String> {
    todo!("port engine/src/hidden.ts:246 playableFromFacedown")
}

/// R811.1.d.1 — "A hidden permanent must be played to that battlefield."
///
/// TypeScript: `engine/src/hidden.ts:272` (`forcedDestination`).
pub fn forced_destination(battlefield_id: &str) -> Location {
    todo!("port engine/src/hidden.ts:272 forcedDestination")
}

/// R421.4 — "If a facedown card would change zones or if the game ends, its
/// owner reveals it to all players."
///
/// The only reveal of a facedown card the game has. R424.1.a makes Revealed a
/// temporary *state* rather than a move, and R424.1.a.1 lets other cards
/// reference the act — which is what makes this worth emitting even though the
/// card is on its way somewhere public anyway.
///
/// *Its lifetime is not defined by the rules.** R424.1.a.3 gives a duration
/// only for a reveal "caused by a Reveal action as instructed by a spell or
/// ability", and this one is caused by the rules. It is treated as lasting to
/// the end of the current resolution, like every other reveal here, because
/// the card is leaving for a public zone and the state has nothing left to
/// describe once it arrives. Written up as a deviation.
///
/// TypeScript: `engine/src/hidden.ts:292` (`revealFacedown`).
pub fn reveal_facedown(state: &GameState, card_id: &str, battlefield_id: &str, owner: &PlayerId) -> HideOutcome {
    todo!("port engine/src/hidden.ts:292 revealFacedown")
}

/// Takes a card out of its zone, leaving the rest of the state alone: the one
/// named by `cardId`, or with no `cardId` every card the zone holds. When the
/// zone's first card goes and another is hidden beside it (Bushwhack Trap),
/// that one moves up, so `facedown[battlefieldId]` stays set for as long as
/// the zone holds anything.
///
/// TypeScript: `engine/src/hidden.ts:324` (`clearFacedown`).
pub fn clear_facedown(state: &GameState, battlefield_id: &str, card_id: Option<&str>) -> GameState {
    todo!("port engine/src/hidden.ts:324 clearFacedown")
}

/// R421.4 then the trash: a facedown card leaving its zone for its owner's
/// trash, revealed on the way. What R323.7 does to every card at a battlefield
/// its controller lost, and what R107.3.b.2 does to the ones a shrunken zone
/// no longer holds.
///
/// TypeScript: `engine/src/hidden.ts:355` (`trashFacedown`).
pub(crate) fn trash_facedown(state: &GameState, entry: &FacedownEntry) -> HideOutcome {
    todo!("port engine/src/hidden.ts:355 trashFacedown")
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
    todo!("port engine/src/hidden.ts:397 overfullFacedown")
}

/// R107.3.b.2 — puts the named cards of one Facedown Zone into their owner's
/// trash (revealed on the way, R421.4). Cards that are not in that zone are
/// passed over.
///
/// TypeScript: `engine/src/hidden.ts:415` (`trimFacedown`).
pub fn trim_facedown(state: &GameState, battlefield_id: &str, card_ids: &[String]) -> HideOutcome {
    todo!("port engine/src/hidden.ts:415 trimFacedown")
}

/// R323.7 — "Remove all Hidden cards from all Battlefields that are not
/// controlled by the same player and place them in their owner's Trash."
/// R107.3.d says the same thing from the zone's side: losing control of the
/// battlefield costs you what you hid there.
///
/// TypeScript: `engine/src/hidden.ts:438` (`sweepFacedown`).
pub fn sweep_facedown(state: &GameState) -> HideOutcome {
    todo!("port engine/src/hidden.ts:438 sweepFacedown")
}

/// R811.1.d.2 — "If a hidden spell or a play effect of a hidden permanent
/// chooses any targets, those targets must be chosen from among options at that
/// battlefield, unless the ability explicitly restricts targeting in a way that
/// makes this impossible." R811.1.d.2.a judges each target on its own, so this
/// narrows one filter's `legal` list at a time.
///
/// "At that battlefield" is a permanent standing there, or the battlefield
/// itself. A player or a chain item is at no battlefield.
///
/// *The exception is approximated.** The rule asks whether the *wording* makes
/// choosing there impossible — "an enemy unit in a base", "a player". What is
/// checked instead is whether anything there qualifies right now: a filter with
/// no legal choice at the battlefield keeps its full list. That covers every
/// wording that rules the battlefield out, and also lets a filter whose wording
/// merely *happens* to find nothing there reach elsewhere. Written up as a
/// deviation. Declining an optional target (`NO_TARGET`) is always kept.
///
/// TypeScript: `engine/src/hidden.ts:474` (`narrowToHiddenBattlefield`).
pub fn narrow_to_hidden_battlefield(state: &GameState, legal: &[String], battlefield_id: Option<&str>) -> Vec<String> {
    todo!("port engine/src/hidden.ts:474 narrowToHiddenBattlefield")
}

/// R811.1.d.2 — the battlefield a triggered ability's targets are held to, if
/// it is the *play effect* of a permanent played from facedown: "When you play
/// me" on the card itself. The permanent recorded `playedFrom` as it entered,
/// and R811.1.d.1 already put it at the battlefield it was hidden at, so where
/// it stands is "that battlefield". A source that has since left the board has
/// no record left to read, and its targets go unrestricted.
///
/// TypeScript: `engine/src/hidden.ts:498` (`hiddenPlayEffectBattlefield`).
pub fn hidden_play_effect_battlefield(state: &GameState, source_id: &str, ability: &TriggeredAbility) -> Option<String> {
    todo!("port engine/src/hidden.ts:498 hiddenPlayEffectBattlefield")
}
