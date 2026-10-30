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

/// Whose static -[M] this is, when a passive's modification lowers Might.
///
/// TypeScript: `engine/src/layers.ts:872` (`reducerOf`).
pub(crate) fn reducer_of(state: &GameState, modification: &Modification, source: &PermanentState) -> ReducerOfResult {
    todo!("port engine/src/layers.ts:872 reducerOf")
}

/// Ahri, Confident — how much each player's static passives lower this unit's
/// Might right now. `runArithmetic`'s own order (R477.3.e: increases, then
/// "increased to", then each decrease in turn against its floor), noting what
/// every tagged decrease actually took off: a "-8, to a minimum of 1" on a
/// 1 [M] unit takes nothing, and is no reduction at all.
///
/// TypeScript: `engine/src/layers.ts:893` (`reductionsBy`).
pub(crate) fn reductions_by(base: i64, steps: &[ArithmeticStep], by: &[ReductionsByBy]) -> ReductionsByResult {
    todo!("port engine/src/layers.ts:893 reductionsBy")
}

/// The `seen` set for reading one source's rules text: everything on the board
/// except that source.
///
/// Reading a source through the pipeline is what catches copied rules text
/// (R477.1.b). Letting *that* read recurse into every other permanent is what
/// made the pipeline exponential — memoising bounds recomputing the same
/// (card, seen) pair, but the number of distinct pairs is the number of
/// reachable subsets of the board, which is not bounded at all.
///
/// So the read is stopped one level down: the source's own text is resolved
/// through the layers, and the sources *it* would read are resolved on printed
/// values, which is what R711 gives anything the pipeline declines to enter.
/// A copy of a copy therefore resolves; a passive granted to a card by another
/// card's passive, where that grant then changes a third card, does not.
/// Written up as a deviation.
///
/// TypeScript: `engine/src/layers.ts:934` (`oneLevel`).
pub(crate) fn one_level(state: &GameState, seen: &PaidDeathChoiceNamed, except: &str) -> PaidDeathChoiceNamed {
    todo!("port engine/src/layers.ts:934 oneLevel")
}

/// Whether a source's rules text could differ from what it printed.
///
/// R477.1.b's copy and R477.2's granted ability are the only two things that
/// rewrite it — a copy modifier or a granted one aimed at this card, or a
/// printed passive that grants an ability to itself ([Empowered], [Level]).
/// Anything else reads the same off the card as it does through the pipeline,
/// at a fraction of the cost.
///
/// TypeScript: `engine/src/layers.ts:955` (`rulesTextCanDiffer`).
pub(crate) fn rules_text_can_differ(state: &GameState, source: &PermanentState, card: &CardInstance) -> bool {
    todo!("port engine/src/layers.ts:955 rulesTextCanDiffer")
}

/// TypeScript: `engine/src/layers.ts:980` (`printsPassive`).
pub(crate) fn prints_passive(card: &CardInstance) -> bool {
    todo!("port engine/src/layers.ts:980 printsPassive")
}

/// TypeScript: `engine/src/layers.ts:1007` (`passiveSources`).
pub(crate) fn passive_sources(state: &GameState) -> Vec<PassiveSource> {
    todo!("port engine/src/layers.ts:1007 passiveSources")
}

/// TypeScript: `engine/src/layers.ts:1077` (`passivesFor`).
pub(crate) fn passives_for(state: &GameState, subject: &PermanentState, seen: &PaidDeathChoiceNamed) -> Vec<PendingModification> {
    todo!("port engine/src/layers.ts:1077 passivesFor")
}

/// TypeScript: `engine/src/layers.ts:1148` (`inScope`).
pub(crate) fn in_scope(state: &GameState, ability: &PassiveAbility, source: &PermanentState, subject: &PermanentState, seen: &PaidDeathChoiceNamed) -> bool {
    todo!("port engine/src/layers.ts:1148 inScope")
}

/// TypeScript: `engine/src/layers.ts:1280` (`holds`).
pub(crate) fn holds(state: &GameState, condition: Option<&PassiveCondition>, subject: &PermanentState, might: i64) -> bool {
    todo!("port engine/src/layers.ts:1280 holds")
}

/// How many permanents match, for the "for each" Might modifications.
///
/// Read through the pipeline on the counted objects too — Petal Pixie counts
/// units *with [Temporary]*, and a unit given [Temporary] by Shadow's Call
/// counts as surely as one that printed it. `seen` is what keeps that safe
/// inside the copy layer's recursion.
///
/// TypeScript: `engine/src/layers.ts:1422` (`countMatching`).
pub(crate) fn count_matching(state: &GameState, subject: &PermanentState, count: &ModificationGrantKeywordPer, seen: &PaidDeathChoiceNamed) -> i64 {
    todo!("port engine/src/layers.ts:1422 countMatching")
}

/// R477.3.e — increases are applied before decreases.
///
/// Within the increases, fixed amounts go before `increaseMightTo`, which is
/// R478/479's dependency made concrete: "increased to 5" alongside a "+2" yields
/// a different number depending on which lands first, and R479 says the effect
/// whose evaluation is altered by the sequence is the one that depends — so it
/// applies last. General dependency detection (R478.1.a/b, effects that alter
/// whether another effect exists or how many objects it reaches) is not
/// modelled; nothing in the vocabulary can do that yet.
///
/// TypeScript: `engine/src/layers.ts:1487` (`runArithmetic`).
pub(crate) fn run_arithmetic(base: i64, steps: &[ArithmeticStep]) -> i64 {
    todo!("port engine/src/layers.ts:1487 runArithmetic")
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

/// Experimental Hexplate — tags an attached card's effect text gives its unit
/// ("I am a Mech"), read straight off the attachments. A tag scope asks about
/// its subject from inside the pipeline, where the `seen` guard returns
/// printed values; this is the part of the answer that guard hides.
///
/// TypeScript: `engine/src/layers.ts:1627` (`attachedTags`).
pub(crate) fn attached_tags(state: &GameState, card_id: &str) -> Vec<String> {
    todo!("port engine/src/layers.ts:1627 attachedTags")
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

/// The cost-valued keywords a card prints. Authored as ability entries rather
/// than as a card field, because each carries a whole `Cost` and a card may
/// print several of the same one.
///
/// TypeScript: `engine/src/layers.ts:1693` (`printedCostKeywords`).
pub(crate) fn printed_cost_keywords(card: Option<&CardInstance>) -> Vec<CostKeyword> {
    todo!("port engine/src/layers.ts:1693 printedCostKeywords")
}

/// R477.1.b.1.b — the print a copy of `cardId` takes its printed keywords from:
/// the card itself, or, where it is a copy in its turn, the print behind that.
///
/// TypeScript: `engine/src/layers.ts:1715` (`printOf`).
pub(crate) fn print_of(state: &GameState, card_id: &str, seen: Option<&PaidDeathChoiceNamed>) -> Option<CardInstance> {
    todo!("port engine/src/layers.ts:1715 printOf")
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

/// R802 — one instance of each printed keyword to start with.
///
/// TypeScript: `engine/src/layers.ts:1763` (`printedCounts`).
pub(crate) fn printed_counts(keywords: &[Keyword]) -> IndexMap<String, i64> {
    todo!("port engine/src/layers.ts:1763 printedCounts")
}

/// TypeScript: `engine/src/layers.ts:1771` (`withDerivedKeywords`).
pub(crate) fn with_derived_keywords(keywords: &[Keyword]) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:1771 withDerivedKeywords")
}

// TODO(port): `sharedMemo` (engine/src/layers.ts:1821): SharedMemoResultClear: function type; SharedMemoResultDelete: function type; SharedMemoResultForEach: function type; SharedMemoResultGet: function type; SharedMemoResultHas: function type; SharedMemoResultSet: function type; SharedMemoResultEntries: function type; SharedMemoResultKeys: function type; SharedMemoResultValues: function type; SharedMemoResultIterator11: function type. Write its Rust signature by hand.

/// TypeScript: `engine/src/layers.ts:1850` (`seenKeyOf`).
pub(crate) fn seen_key_of(seen: &PaidDeathChoiceNamed) -> String {
    todo!("port engine/src/layers.ts:1850 seenKeyOf")
}

/// TypeScript: `engine/src/layers.ts:1860` (`characteristicsOf`).
pub fn characteristics_of(state: &GameState, card_id: &str, seen: Option<&PaidDeathChoiceNamed>) -> Characteristics {
    todo!("port engine/src/layers.ts:1860 characteristicsOf")
}

/// TypeScript: `engine/src/layers.ts:1883` (`computeCharacteristics`).
pub(crate) fn compute_characteristics(state: &GameState, card_id: &str, seen: &PaidDeathChoiceNamed) -> Characteristics {
    todo!("port engine/src/layers.ts:1883 computeCharacteristics")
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

/// Forge of the Fluft — "While you control this battlefield, friendly legends
/// have '…'." A Legend is no permanent (R107.4.c), so this is swept here rather
/// than layered: each battlefield its player controls, for a `friendlyLegend`
/// grant. R190.6.d — an uncontrolled battlefield has no "you" to be friendly to.
///
/// TypeScript: `engine/src/layers.ts:2591` (`legendGrantsFor`).
pub(crate) fn legend_grants_for(state: &GameState, card_id: &str) -> Vec<Ability> {
    todo!("port engine/src/layers.ts:2591 legendGrantsFor")
}

/// TypeScript: `engine/src/layers.ts:2625` (`copiesExhaustAbilities`).
pub(crate) fn copies_exhaust_abilities(abilities: &[Ability]) -> bool {
    todo!("port engine/src/layers.ts:2625 copiesExhaustAbilities")
}

/// What Heimerdinger copies: other friendly objects' activated abilities that cost "exhaust me".
///
/// TypeScript: `engine/src/layers.ts:2632` (`exhaustAbilitiesAround`).
pub(crate) fn exhaust_abilities_around(state: &GameState, card_id: &str) -> Vec<Ability> {
    todo!("port engine/src/layers.ts:2632 exhaustAbilitiesAround")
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

/// Purifier — "Your Equipment each give [Assault]": each Equipment attached to a
/// unit adds one instance of the keyword (R817.2) while its controller's Legend
/// says so.
///
/// TypeScript: `engine/src/layers.ts:2670` (`equipmentGrantsFrom`).
pub(crate) fn equipment_grants_from(state: &GameState, gear_id: &str) -> Vec<PendingModification> {
    todo!("port engine/src/layers.ts:2670 equipmentGrantsFrom")
}

/// Jax, Unmatched — keywords granted to a card in its holder's hand by their
/// permanents. Off the board R711 reads printed values, so this is the only
/// way in, and it reaches nothing that is not in a hand.
///
/// TypeScript: `engine/src/layers.ts:2693` (`handKeywordsFor`).
pub(crate) fn hand_keywords_for(state: &GameState, card_id: &str) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2693 handKeywordsFor")
}

/// Rek'Sai, Breacher — keywords `playerId`'s permanents grant a card of theirs
/// that is played from anywhere other than a hand. The caller says it is.
///
/// TypeScript: `engine/src/layers.ts:2703` (`offHandGrantsFrom`).
pub fn off_hand_grants_from(state: &GameState, player_id: &PlayerId, card_id: &str, type_of: Option<&CardType>) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2703 offHandGrantsFrom")
}

/// Firelights' Hideout — "the next unit you play this turn has [Accelerate]":
/// what a player's waiting grant gives each unit they could play next, from
/// whichever zone (hand, Champion Zone, trash, banishment, Main Deck, Facedown
/// Zone). R711 hands back printed values off the board, so this is where the
/// grant reaches the card being paid for.
///
/// TypeScript: `engine/src/layers.ts:2730` (`nextUnitGrantsFor`).
pub(crate) fn next_unit_grants_for(state: &GameState, card_id: &str) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2730 nextUnitGrantsFor")
}

/// The keywords `playerId`'s next unit played this turn will have (Firelights' Hideout).
///
/// TypeScript: `engine/src/layers.ts:2758` (`nextUnitKeywords`).
pub fn next_unit_keywords(state: &GameState, player_id: &PlayerId) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2758 nextUnitKeywords")
}

/// A card that is neither on the board nor in a hand — in a Champion Zone, a
/// trash, a Main Deck, banishment or a Facedown Zone — is one that can only be
/// played from somewhere other than a hand. Its holder's grants reach it.
///
/// TypeScript: `engine/src/layers.ts:2769` (`offHandKeywordsFor`).
pub(crate) fn off_hand_keywords_for(state: &GameState, card_id: &str) -> Vec<Keyword> {
    todo!("port engine/src/layers.ts:2769 offHandKeywordsFor")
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

/// TypeScript: `engine/src/layers.ts:2836` (`unitGearsOf`).
pub(crate) fn unit_gears_of(state: &GameState) -> PaidDeathChoiceNamed {
    todo!("port engine/src/layers.ts:2836 unitGearsOf")
}
