//! Port of `engine/src/layers.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// The resource half of a compound cost, which is the only half R356's pricing
/// pipeline can see. `payAbilityCost` handles the rest.
///
/// TypeScript: `engine/src/layers.ts:61` (`resourcePartOf`).
pub fn resource_part_of(costs: &[AbilityCost]) -> Cost {
    todo!("port engine/src/layers.ts:61 resourcePartOf")
}

/// Who currently controls a permanent (R477.1.a). Deliberately not the full
/// pipeline: control is read while *computing* characteristics — the layer
/// pipeline asks who controls a source to decide whether its anthem is friendly
/// — so this reads only stored trait-layer effects and cannot recur.
///
/// A consequence is that a *passive* granting control is not supported; every
/// control-changing card in the pool works through a resolved effect instead.
///
/// TypeScript: `engine/src/layers.ts:1519` (`controllerOf`).
pub fn controller_of(state: &GameState, card_id: &str) -> PlayerId {
    todo!("port engine/src/layers.ts:1519 controllerOf")
}

/// Whether some game action is forbidden for `cardId` right now.
///
/// The single reader for every "can't" in the pool. It goes through
/// `characteristicsOf` rather than scanning `state.modifiers`, which is what
/// lets a *passive* restrict an action — Minotaur Reckoner's "Units can't move
/// to base" is a passive over every unit, and the old flat scan could not see
/// it. A durational restriction (Vex's "this turn") is a stored modifier and
/// reaches the same pipeline, so both shapes answer here.
///
/// TypeScript: `engine/src/layers.ts:1544` (`restricted`).
pub fn restricted(state: &GameState, card_id: &str, what: &RestrictedAction, context: Option<&RestrictedContext>) -> bool {
    todo!("port engine/src/layers.ts:1544 restricted")
}

/// Vex, Apathetic — "They can't move it this turn." Determined Sentry — "I
/// can't move to base."
///
/// TypeScript: `engine/src/layers.ts:1591` (`movementRestricted`).
pub fn movement_restricted(state: &GameState, card_id: &str, destination: Option<&Location>, by_effect_of: Option<&PlayerId>) -> bool {
    todo!("port engine/src/layers.ts:1591 movementRestricted")
}

/// Whether `chooser` may choose `cardId` at all (R355.5). Read through the
/// layers, so a printed "I can't be chosen by enemy spells and abilities", a
/// granted one, and one gated on "unless I'm in combat" are the same question.
///
/// TypeScript: `engine/src/layers.ts:1613` (`targetingRestricted`).
pub fn targeting_restricted(state: &GameState, card_id: &str, chooser: &PlayerId) -> bool {
    todo!("port engine/src/layers.ts:1613 targetingRestricted")
}

/// R719 — every card Attached to `cardId`, which is its Top-Most Card.
///
/// TypeScript: `engine/src/layers.ts:1645` (`attachmentsTo`).
pub fn attachments_to(state: &GameState, card_id: &str) -> Vec<PermanentState> {
    todo!("port engine/src/layers.ts:1645 attachmentsTo")
}

/// R317.2.c / R466.7.c — drop every modifier whose lifetime has ended.
///
/// TypeScript: `engine/src/layers.ts:1655` (`expireModifiers`).
pub fn expire_modifiers(state: &GameState, duration: &Duration) -> GameState {
    todo!("port engine/src/layers.ts:1655 expireModifiers")
}

/// R477.1.b.1.b — "When a Game Object becomes a copy of something, its
/// copyable traits are updated to the new traits it has received", and a later
/// copy of *it* "copies all of the copyable traits of the original Reflection
/// token - which are currently those of Honest Broker which it is a copy of".
/// Copyable traits are printed traits unless a copy effect replaced them, so
/// what a copy of `cardId` receives is the print at the end of `cardId`'s own
/// copy chain. This names that card.
///
/// A copy effect records this id, taken as the effect is applied, instead of
/// the object it was pointed at. It used to record the object, and read the
/// traits back through it each time: a Reflection made as a copy of another
/// Reflection (itself a copy of Master Yi) fell back to a bare 0 [M]
/// Reflection the moment the first one died, because R711 reads a card that
/// is off the board as printed and the middle of the chain was a token.
///
/// TypeScript: `engine/src/layers.ts:1739` (`copyRootOf`).
pub fn copy_root_of(state: &GameState, card_id: &str, seen: Option<&PaidDeathChoiceNamed>) -> String {
    todo!("port engine/src/layers.ts:1739 copyRootOf")
}

/// TypeScript: `engine/src/layers.ts:1860` (`characteristicsOf`).
pub fn characteristics_of(state: &GameState, card_id: &str, seen: Option<&PaidDeathChoiceNamed>) -> Characteristics {
    todo!("port engine/src/layers.ts:1860 characteristicsOf")
}

/// Vilemaw — whether this unit contributes its Might to combat damage.
///
/// TypeScript: `engine/src/layers.ts:2398` (`dealsCombatDamage`).
pub fn deals_combat_damage(state: &GameState, card_id: &str) -> bool {
    todo!("port engine/src/layers.ts:2398 dealsCombatDamage")
}

/// A unit's Might right now, after every layer effect (R710).
///
/// TypeScript: `engine/src/layers.ts:2406` (`mightOf`).
pub fn might_of(state: &GameState, card_id: &str) -> i64 {
    todo!("port engine/src/layers.ts:2406 mightOf")
}

/// A permanent's rules text as it currently stands: copied text rather than
/// printed where a copy applies, plus the abilities that keywords stand for.
///
/// TypeScript: `engine/src/layers.ts:2485` (`abilitiesOf`).
pub fn abilities_of(state: &GameState, card_id: &str) -> Vec<Ability> {
    todo!("port engine/src/layers.ts:2485 abilitiesOf")
}

/// A card's tags right now — printed, or the ones it is currently copying.
///
/// TypeScript: `engine/src/layers.ts:2656` (`tagsOf`).
pub fn tags_of(state: &GameState, card_id: &str) -> Vec<String> {
    todo!("port engine/src/layers.ts:2656 tagsOf")
}

/// A unit's keywords right now, printed plus granted (R477.2).
///
/// TypeScript: `engine/src/layers.ts:2661` (`keywordsOf`).
pub fn keywords_of(state: &GameState, card_id: &str) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2661 keywordsOf")
}

/// Rek'Sai, Breacher — keywords `playerId`'s permanents grant a card of theirs
/// that is played from anywhere other than a hand. The caller says it is.
///
/// TypeScript: `engine/src/layers.ts:2703` (`offHandGrantsFrom`).
pub fn off_hand_grants_from(state: &GameState, player_id: &PlayerId, card_id: &str, type_of: Option<&CardType>) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2703 offHandGrantsFrom")
}

/// The keywords `playerId`'s next unit played this turn will have (Firelights' Hideout).
///
/// TypeScript: `engine/src/layers.ts:2758` (`nextUnitKeywords`).
pub fn next_unit_keywords(state: &GameState, player_id: &PlayerId) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2758 nextUnitKeywords")
}

/// What `playerId`'s permanents grant `cardId` while it is in their hand.
///
/// TypeScript: `engine/src/layers.ts:2791` (`handGrantsFrom`).
pub fn hand_grants_from(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2791 handGrantsFrom")
}

/// Whether a permanent is a Unit right now. The one place the Radiance
/// mechanics ask it: R830.1.b.3's "If this is not a unit, it is not recalled",
/// R323.6's recall of "non-Unit Gear", whether a gear at a battlefield moves as
/// a unit does (2026-10-09). A card has one `CardType` today, so this is the
/// printed type; an effect that makes a gear a unit as well (Lady of Clockwork)
/// teaches this function and those readers follow.
///
/// TypeScript: `engine/src/layers.ts:2820` (`isUnit`).
pub fn is_unit(state: &GameState, card_id: &str) -> bool {
    todo!("port engine/src/layers.ts:2820 isUnit")
}
