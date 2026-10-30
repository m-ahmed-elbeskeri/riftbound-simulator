//! Port of `engine/src/leave.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R124 — "A Game Object that changes zones to or from a Non-Board Zone becomes
/// a new object for the purposes of tracking that object." R124.1 — "all
/// Temporary Modifications of all kinds cease to be tracked on it in all
/// capacities. Examples: Damage is cleared. Counters are removed. Granted
/// Keywords are no longer granted. Statuses are cleared."
///
/// A permanent's own record (`PermanentState`: damage, buff, stun, Empowered,
/// "attached this turn", moves this turn) goes with the permanent. Everything
/// the engine tracks *by card id* outside that record has to be dropped by
/// hand, because the id outlives the object: a unit returned to hand and
/// played again the same turn has the id it had before, and without this it
/// came back wearing Punch First's +5.
///
/// What is dropped for each card that left the board:
///
/// - every modifier applied to it (Might, granted keywords and abilities,
///   control changes, copy effects, restrictions, death shields), whatever its
///   duration. R801.3.a.3 says the same of a keyword granted with no duration:
///   it lasts "as long as that Game Object remains on the Board";
/// - damage replacements that watch it (R437.1.b);
/// - the turn's tallies kept under its id (R383.3.e's "once each turn", a
///   per-turn activation limit, modes already chosen): the new object has
///   triggered and chosen nothing;
/// - its last-seen Might (R709 — a new arrival is read against its printed
///   Might again, R711);
/// - it as a target of anything waiting to resolve. R359.3.e.4 — "If a target
///   changes Zones to or from a Non-Board Zone and then returns to its
///   original zone, it is no longer a legal target, because it's not treated
///   as the same object." Chain items and delayed effects that chose it lose
///   the choice, so coming back does not put it under them again.
///
/// Modifiers that belong to a *player* (a play permission, a cost change) and
/// modifiers this card was only the source of are left alone: R124 is about
/// what is tracked on the object, not about what it did.
///
/// Returns the same state when nothing was tracked, so the layer memo, which
/// keys on the identity of `modifiers`, survives the common case.
///
/// TypeScript: `engine/src/leave.ts:43` (`forgetObjects`).
pub fn forget_objects(state: &GameState, card_ids: &[String]) -> GameState {
    todo!("port engine/src/leave.ts:43 forgetObjects")
}

/// Whether a turn tally is kept under this card's id. The keys are built as
/// `<id>#<ability>`, `<label>:<id>`, `<label>:<id>#<ability>` and
/// `<label>:<id>:<mode>`, so the id is always bounded by the start of the key
/// or a `:` on one side and by `#`, `:` or the end on the other. Tallies kept
/// under a player (`unitDied:p1`) never match a card.
///
/// TypeScript: `engine/src/leave.ts:121` (`tallyNames`).
pub(crate) fn tally_names(key: &str, id: &str) -> bool {
    todo!("port engine/src/leave.ts:121 tallyNames")
}

/// The cards that were permanents in `before` and are not in `after`: what an
/// effect, a kill or a cost just took off the board.
///
/// TypeScript: `engine/src/leave.ts:136` (`departed`).
pub fn departed(before: &GameState, after: &GameState) -> Vec<String> {
    todo!("port engine/src/leave.ts:136 departed")
}

/// `forgetObjects` for whatever left the board between two states.
///
/// TypeScript: `engine/src/leave.ts:146` (`forgetDeparted`).
pub fn forget_departed(before: &GameState, after: &GameState) -> GameState {
    todo!("port engine/src/leave.ts:146 forgetDeparted")
}
