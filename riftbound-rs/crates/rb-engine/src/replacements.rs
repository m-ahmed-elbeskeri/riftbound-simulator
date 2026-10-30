//! Port of `engine/src/replacements.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Every entry replacement on a card. R805.1.a's [Accelerate] — "If you do, I
/// enter ready" — is derived from the keyword rather than written out per card,
/// which is what lets it stop being a special case at the play site.
///
/// TypeScript: `engine/src/replacements.ts:98` (`entryReplacementsOf`).
pub fn entry_replacements_of(state: &GameState, card_id: &str) -> Vec<EntryReplacement> {
    todo!("port engine/src/replacements.ts:98 entryReplacementsOf")
}

/// Whether `cardId` enters ready rather than exhausted. R370.1.c — replacement
/// effects are applied "before any qualifying event has actually occurred", so
/// this is asked while the permanent is still being built, not corrected after.
///
/// TypeScript: `engine/src/replacements.ts:122` (`entersReady`).
pub fn enters_ready(state: &GameState, player_id: &PlayerId, card_id: &str, context: &EntersReadyContext) -> bool {
    todo!("port engine/src/replacements.ts:122 entersReady")
}

/// Entrenched Boar — whether `cardId` arrives unable to move this turn: one of
/// its own "enters ready" replacements that applies to this entry says so
/// (`EntryReplacement.thenCantMove`). Asked beside `entersReady`, of the same
/// entry, and never of a replacement another card grants.
///
/// TypeScript: `engine/src/replacements.ts:231` (`entersUnableToMove`).
pub fn enters_unable_to_move(state: &GameState, player_id: &PlayerId, card_id: &str, context: &EntersUnableToMoveContext) -> bool {
    todo!("port engine/src/replacements.ts:231 entersUnableToMove")
}

/// Renata Glasc, Industrialist — "Your tokens enter ready." R184.1 lets the
/// creating effect say how a token enters; this is the board saying it for
/// every token `playerId` makes, gear as well as units. Read off the player's
/// Legend and the permanents they control, each asked as its own source.
///
/// TypeScript: `engine/src/replacements.ts:261` (`tokensEnterReady`).
pub fn tokens_enter_ready(state: &GameState, player_id: &PlayerId) -> bool {
    todo!("port engine/src/replacements.ts:261 tokensEnterReady")
}

/// The name an option goes by in R372's prompt (`orderReplacements`).
///
/// TypeScript: `engine/src/replacements.ts:367` (`answerOf`).
pub fn answer_of(option: &ApplicableReplacement) -> String {
    todo!("port engine/src/replacements.ts:367 answerOf")
}

/// Every replacement that could apply to `cardId` dying. R374 — a replacement's
/// controller is the controller of its source, which is who R372 may have to
/// ask about ordering.
///
/// TypeScript: `engine/src/replacements.ts:376` (`deathReplacementsFor`).
pub fn death_replacements_for(state: &GameState, card_id: &str) -> Vec<ApplicableReplacement> {
    todo!("port engine/src/replacements.ts:376 deathReplacementsFor")
}

/// Honeyfruit — a gear that enters exhausted rather than ready (R359.2.d).
///
/// TypeScript: `engine/src/replacements.ts:528` (`entersExhausted`).
pub fn enters_exhausted(state: &GameState, card_id: &str) -> bool {
    todo!("port engine/src/replacements.ts:528 entersExhausted")
}

/// Whether a replacement's scope covers this dying unit. The same shapes a
/// passive uses, because they ask the same question — "is this one of mine,
/// here, weaker than me".
///
/// TypeScript: `engine/src/replacements.ts:537` (`replacementCovers`).
pub(crate) fn replacement_covers(state: &GameState, scope: &PassiveScope, source: &PermanentState, dying: &PermanentState) -> bool {
    todo!("port engine/src/replacements.ts:537 replacementCovers")
}

/// R369.2 / R437 — every replacement watching damage of this kind headed at
/// this unit, in creation order and before any has been applied.
///
/// TypeScript: `engine/src/replacements.ts:625` (`damageReplacementsFor`).
pub fn damage_replacements_for(state: &GameState, card_id: &str, from: &DamageReplacementsForFrom) -> Vec<DamageReplacement> {
    todo!("port engine/src/replacements.ts:625 damageReplacementsFor")
}

/// R372's question: do several replacements apply to this damage, so that the
/// controller of the unit has an order to choose? The order changes the number
/// — the rules' own example has prevent-then-double landing differently from
/// double-then-prevent.
///
/// TypeScript: `engine/src/replacements.ts:643` (`ambiguousDamage`).
pub fn ambiguous_damage(state: &GameState, card_id: &str, from: &DamageReplacementsForFrom) -> Option<Vec<String>> {
    todo!("port engine/src/replacements.ts:643 ambiguousDamage")
}

/// Damage on its way to a unit, after every replacement has had its say.
/// R437.2.a allows the result to be 0 — "equivalent to not dealing damage".
///
/// `order` is R372's answer, as source card ids. Without one the replacements
/// apply in creation order, which is only reached when there is nothing to
/// choose between.
///
/// TypeScript: `engine/src/replacements.ts:664` (`replaceDamage`).
pub fn replace_damage(state: &GameState, card_id: &str, amount: i64, from: &DamageReplacementsForFrom, order: Option<&[String]>, actor: Option<&PlayerId>) -> ReplaceDamageResult {
    todo!("port engine/src/replacements.ts:664 replaceDamage")
}
