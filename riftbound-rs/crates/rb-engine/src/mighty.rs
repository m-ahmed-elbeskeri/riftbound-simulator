//! Port of `engine/src/mighty.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R709 — "A Unit 'becomes Mighty' at the moment its Might changes from being
/// less than 5 to being 5 or greater." R370.1.a calls that moment an event
/// "that results from ... a Game Object changing state", and R710 has a unit on
/// the board "evaluated according to [its] current Might". So the crossing
/// belongs to the derived number, whatever moved it: a Might modifier, a buff,
/// an Equipment arriving or leaving, [Empowered] text switching on (R828.1.b.1),
/// an aura's source arriving, [Assault] while attacking, a "this turn" bonus
/// lapsing and being given again.
///
/// None of those can be trusted to report it themselves (most of them are
/// passives nobody "applies"), so the crossing is found by looking: the state
/// remembers the Might each unit on the board was last seen with
/// (`mightSeen`), and `observeMight` compares that with the Might the layers
/// give now. It is the only place `becameMighty` and `mightReached` are made,
/// which is what keeps one crossing to one event however many effects took
/// part in it. A unit that is still Mighty raises nothing, and one that dropped
/// under 5 and came back raises it again, because the drop was seen too.
///
/// A unit seen for the first time is compared with its printed Might: R711
/// evaluates it by that number until it is on the board. A printed 5 that
/// arrives was Mighty already and does not become it; a printed 4 that arrives
/// under a +1 does (mechanic-survey.md).
///
/// The record is plain data rebuilt from the board each time, so it is
/// deterministic and serializes with the rest of the state.
///
/// TypeScript: `engine/src/mighty.ts:35` (`observeMight`).
pub fn observe_might(state: &GameState) -> Progress {
    todo!("port engine/src/mighty.ts:35 observeMight")
}

/// What each player's static passives take off each unit's Might right now.
///
/// TypeScript: `engine/src/mighty.ts:115` (`currentReductions`).
pub(crate) fn current_reductions(state: &GameState) -> IndexMap<String, IndexMap<String, i64>> {
    todo!("port engine/src/mighty.ts:115 currentReductions")
}

/// The Might of every unit on the board, as the layers give it now (R710).
///
/// TypeScript: `engine/src/mighty.ts:126` (`currentMights`).
pub(crate) fn current_mights(state: &GameState) -> IndexMap<String, i64> {
    todo!("port engine/src/mighty.ts:126 currentMights")
}

/// Notes the board as it stands before an action, for a state that has no
/// record yet. Without it the first look would come after the action, and a
/// crossing the action itself caused would have nothing to be measured from.
///
/// TypeScript: `engine/src/mighty.ts:140` (`withMightSeen`).
pub fn with_might_seen(state: &GameState) -> GameState {
    todo!("port engine/src/mighty.ts:140 withMightSeen")
}
