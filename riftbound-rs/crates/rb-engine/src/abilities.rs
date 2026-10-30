//! Port of `engine/src/abilities.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `PAY_MOVE_TAX` (engine/src/abilities.ts:3294)
// - `DECLINE_MOVE_TAX` (engine/src/abilities.ts:3295)

/// What an ability actually does and chooses, once its mode is known. A card
/// with no "Choose one —" has one implicit mode: its own effect and targeting.
///
/// Everything downstream — finalization, `legalActions`, resolution — asks this
/// rather than reading `effect` directly, so a modal card is not a special case
/// at any of those sites.
///
/// TypeScript: `engine/src/abilities.ts:3144` (`modeOf`).
pub fn mode_of(ability: &ModeOfAbility, index: Option<i64>) -> Mode {
    todo!("port engine/src/abilities.ts:3144 modeOf")
}

// TODO(port): `shiftTargets` (engine/src/abilities.ts:3156): it is generic. Write its Rust signature by hand.

/// The one interpreter. R124 — whatever an instruction takes off the board
/// becomes a new object, so everything tracked on it by id is dropped as it
/// goes (`forgetObjects`), here rather than at each verb that can remove a
/// permanent, so a verb written later cannot forget to.
///
/// TypeScript: `engine/src/abilities.ts:3555` (`execute`).
pub fn execute(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:3555 execute")
}

/// Runeblade Anvil — "when this leaves the board". A `leftBoard` event for
/// each permanent that was on the board in `before` and is not in `after`, if
/// its rules text as it stood watches for that. A death is left out: it is
/// reported as `unitKilled`, which the same trigger answers to. `already` is
/// what has been reported so far, so a step inside a `seq` and the `seq`
/// itself do not both speak for one departure.
///
/// A permanent that left and came back inside one instruction (Thrill of the
/// Hunt's banish-then-play) is on the board on both sides and is not seen.
///
/// TypeScript: `engine/src/abilities.ts:3581` (`leftBoardEvents`).
pub fn left_board_events(before: &GameState, after: &GameState, already: &[GameEvent]) -> Vec<GameEvent> {
    todo!("port engine/src/abilities.ts:3581 leftBoardEvents")
}

/// Undertitan — "**As** I'm revealed from your deck, [Add] [2]." R369.1 makes
/// "as" a replacement-style instruction rather than a trigger, so it never
/// reaches the chain: each reveal from a Main Deck runs the revealed card's
/// `revealedFromDeck` abilities on the spot, for the deck's owner, before the
/// revealing effect goes on. Cards no longer in that deck are skipped.
///
/// TypeScript: `engine/src/abilities.ts:12019` (`revealedFromDeck`).
pub fn revealed_from_deck(state: &GameState, owner: &PlayerId, card_ids: &[String]) -> RevealedFromDeckResult {
    todo!("port engine/src/abilities.ts:12019 revealedFromDeck")
}

/// Lady of Clockwork — "until you choose another gear with me": every gear
/// `sourceId` made a unit gear, other than `except`, stops being a unit. It
/// keeps what is attached to it and stays where it is (radiance-rules-update.md;
/// a non-[Deploy] gear at a battlefield goes home in the next cleanup, R149.3),
/// and sheds what only a unit carries: marked damage (R142, nothing to kill a
/// gear with Might of nothing) and a combat designation (R323.2).
///
/// TypeScript: `engine/src/abilities.ts:12536` (`endUnitGearsOf`).
pub fn end_unit_gears_of(state: &GameState, source_id: &str, except: Option<&str>) -> GameState {
    todo!("port engine/src/abilities.ts:12536 endUnitGearsOf")
}

/// Chem-Baroness — "While your score is within 3 points of the Victory Score,
/// your Gold [Add] an additional [1]." Read off the Gold's controller's Legend
/// as the Gold's own ability resolves.
///
/// TypeScript: `engine/src/abilities.ts:12690` (`goldBonus`).
pub fn gold_bonus(state: &GameState, context: &EffectContext) -> i64 {
    todo!("port engine/src/abilities.ts:12690 goldBonus")
}
