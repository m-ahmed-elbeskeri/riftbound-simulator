//! Port of `engine/src/costing.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// `cost` less `by`, as R356.4 applies a discount. Exported for a reduction
/// applied outside the playing of a card ([Weaponmaster], R821.1.c).
///
/// TypeScript: `engine/src/costing.ts:103` (`lessCost`).
pub fn less_cost(cost: &Cost, by: &Cost) -> Cost {
    todo!("port engine/src/costing.ts:103 lessCost")
}

/// TypeScript: `engine/src/costing.ts:105` (`subtract`).
pub(crate) fn subtract(cost: &Cost, by: &Cost) -> Cost {
    todo!("port engine/src/costing.ts:105 subtract")
}

/// Consumes the discount that `totalCostOf` just applied, if there was one.
///
/// TypeScript: `engine/src/costing.ts:126` (`consumeDiscount`).
pub fn consume_discount(state: &GameState, player_id: &PlayerId, card_id: Option<&str>, declined: Option<bool>) -> GameState {
    todo!("port engine/src/costing.ts:126 consumeDiscount")
}

/// Whether a waiting "your next card costs less" is for this player and card.
///
/// TypeScript: `engine/src/costing.ts:147` (`discountReaches`).
pub(crate) fn discount_reaches(state: &GameState, entry: &GameStatePendingDiscounts, player_id: &PlayerId, card_id: Option<&str>) -> bool {
    todo!("port engine/src/costing.ts:147 discountReaches")
}

/// Ravenborn Tome — "The next spell you play this turn deals 1 Bonus Damage."
/// The player's waiting grant becomes the played spell's own (R712), so it is
/// that spell's damage alone that grows, wherever it is when it resolves.
///
/// TypeScript: `engine/src/costing.ts:163` (`nextSpellBonusSpent`).
pub(crate) fn next_spell_bonus_spent(state: &GameState, player_id: &PlayerId, card_id: Option<&str>) -> GameState {
    todo!("port engine/src/costing.ts:163 nextSpellBonusSpent")
}

/// TypeScript: `engine/src/costing.ts:187` (`reducePower`).
pub(crate) fn reduce_power(power: &IndexMap<String, i64>, by: &IndexMap<String, i64>) -> IndexMap<String, i64> {
    todo!("port engine/src/costing.ts:187 reducePower")
}

/// Sky Splitter — the highest Might among units `playerId` controls; 0 with none.
///
/// TypeScript: `engine/src/costing.ts:197` (`highestFriendlyMight`).
pub(crate) fn highest_friendly_might(state: &GameState, player_id: &PlayerId) -> i64 {
    todo!("port engine/src/costing.ts:197 highestFriendlyMight")
}

/// What `cardId` costs `playerId` right now. Starts from the card's current
/// cost rather than its printed one — R477.1.b.1.a lists Cost among the
/// copyable traits, so a copy pays what it copied.
///
/// TypeScript: `engine/src/costing.ts:212` (`applyDiscounts`).
pub(crate) fn apply_discounts(state: &GameState, player_id: &PlayerId, card_id: &str, starting: &Cost, targets: Option<&[String]>, pay_optional: Option<bool>, played_from: Option<&PlaySource>, destination: Option<&Location>, decline_optional: Option<bool>) -> Cost {
    todo!("port engine/src/costing.ts:212 applyDiscounts")
}

/// Ezreal, Prodigy — "Optional additional costs you pay cost [1] or [A] less."
/// R356.4.c: a component discount, applied to one optional additional cost as
/// it is added in R356.2 — so each [Repeat] paid, and each "you may pay … as an
/// additional cost", is reduced on its own, and two copies reduce it twice.
/// R356.4.f allows the reduction to reach zero, and R356.4.f.1 keeps a cost
/// reduced to nothing "paid" all the same.
///
/// "[1] or [A]" is a choice. The Energy is taken whenever the cost has any,
/// and the [A] — one Power of any domain — only when it has none; see the
/// survey's deviations.
///
/// TypeScript: `engine/src/costing.ts:356` (`discountOptionalCost`).
pub(crate) fn discount_optional_cost(state: &GameState, player_id: &PlayerId, part: &Cost, is_repeat: Option<bool>) -> Cost {
    todo!("port engine/src/costing.ts:356 discountOptionalCost")
}

/// R135.2.e.6.c — `[C]` is "any power of that card's Domains". A single-domain
/// card resolves it to that domain; a multi-domain card would need a cost
/// component meaning "one of these", which `spend` cannot express, so it falls
/// back to `[A]`. Recorded as a deviation — it is strictly more permissive.
///
/// TypeScript: `engine/src/costing.ts:413` (`ownDomainPower`).
pub(crate) fn own_domain_power(state: &GameState, card_id: &str, amount: i64) -> Cost {
    todo!("port engine/src/costing.ts:413 ownDomainPower")
}

/// Every additional cost attached to playing `cardId`, in no particular order.
///
/// TypeScript: `engine/src/costing.ts:422` (`additionalCostsOf`).
pub fn additional_costs_of(state: &GameState, card_id: &str) -> Vec<AdditionalCost> {
    todo!("port engine/src/costing.ts:422 additionalCostsOf")
}

/// Starry-Eyed Songstress — the optional additional cost one of `playerId`'s
/// Legends puts on a spell they play, if there is one (R356.2.b): "As an
/// additional cost to play a spell, you may exhaust me and three friendly
/// units to reduce the cost of that spell by [2]."
///
/// TypeScript: `engine/src/costing.ts:486` (`legendSpellCost`).
pub fn legend_spell_cost(state: &GameState, player_id: &PlayerId, card_id: &str) -> Option<LegendSpellCostResult> {
    todo!("port engine/src/costing.ts:486 legendSpellCost")
}

/// Chronobreak — whether the card asks for "any amount of Power" as it is played.
///
/// TypeScript: `engine/src/costing.ts:508` (`paysAnyAmountOfPower`).
pub fn pays_any_amount_of_power(state: &GameState, card_id: &str) -> bool {
    todo!("port engine/src/costing.ts:508 paysAnyAmountOfPower")
}

/// TypeScript: `engine/src/costing.ts:514` (`nonResourceCostsOf`).
pub fn non_resource_costs_of(state: &GameState, player_id: &PlayerId, card_id: &str, options: Option<&NonResourceCostsOfOptions>) -> Vec<AbilityCost> {
    todo!("port engine/src/costing.ts:514 nonResourceCostsOf")
}

/// What a `chosen` cost will accept. The filter says what may be named; the
/// verb adds its own requirement on top, because R414.1.b's "an exhausted
/// object cannot be exhausted" and R704's "you have no buff to spend" are
/// conditions of the *game action*, not of the choice.
///
/// TypeScript: `engine/src/costing.ts:551` (`choicePoolFor`).
pub fn choice_pool_for(state: &GameState, controller: &PlayerId, cost: &TriggerCostPoolCost, source_id: &str) -> Vec<String> {
    todo!("port engine/src/costing.ts:551 choicePoolFor")
}

/// The entries of `nonResourceCostsOf` that ask the player to choose something,
/// in the same order. One entry of the action's `costChoices` answers each.
///
/// TypeScript: `engine/src/costing.ts:592` (`choosingCostsOf`).
pub fn choosing_costs_of(state: &GameState, player_id: &PlayerId, card_id: &str, options: Option<&ChoosingCostsOfOptions>) -> Vec<TriggerCostPoolCost> {
    todo!("port engine/src/costing.ts:592 choosingCostsOf")
}

/// R820.1.c — every [Repeat] cost printed on a card, in the order it prints
/// them, which is what `payRepeats` indexes into. R820.1.c.2 makes them
/// independent: Curtain Call's three are paid or not paid one at a time.
///
/// TypeScript: `engine/src/costing.ts:614` (`repeatCostsOf`).
pub fn repeat_costs_of(state: &GameState, card_id: &str, player_id: Option<&PlayerId>) -> Vec<Vec<AbilityCost>> {
    todo!("port engine/src/costing.ts:614 repeatCostsOf")
}

/// R829.1.c — every [Flow] cost printed on a card, in printed order. R829.1.c.3:
/// "If a spell has multiple instances of the Flow keyword with different costs,
/// its controller may choose which cost to apply as they play it."
///
/// TypeScript: `engine/src/costing.ts:627` (`flowCostsOf`).
pub fn flow_costs_of(state: &GameState, card_id: &str, player_id: Option<&PlayerId>) -> Vec<Vec<AbilityCost>> {
    todo!("port engine/src/costing.ts:627 flowCostsOf")
}

/// Read through the layer pipeline, not off the printed card: R820.4 and R829.2
/// make these characteristics, so Syndra's "your spells have [Repeat] [2][C]"
/// has to count for as much as a printed one. R711 still applies — a card in
/// hand has no permanent, so the pipeline hands back its printed values.
///
/// TypeScript: `engine/src/costing.ts:641` (`costKeywordsOf`).
pub(crate) fn cost_keywords_of(state: &GameState, card_id: &str, keyword: &ModificationGrantCostKeywordKeyword, player_id: Option<&PlayerId>) -> Vec<Vec<AbilityCost>> {
    todo!("port engine/src/costing.ts:641 costKeywordsOf")
}

/// Kai'Sa, Rebel — "While I'm in a showdown, your spells have [Reaction]." The
/// timing keywords the board's `timingAura`s give `cardId` as `playerId` plays
/// it, wherever it is played from. Swept as `costKeywordsOf` sweeps Syndra's
/// [Repeat]: the card is off the board, where R711 reads printed values.
///
/// TypeScript: `engine/src/costing.ts:699` (`timingGrantsFor`).
pub fn timing_grants_for(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<AbilityTimingAuraKeyword> {
    todo!("port engine/src/costing.ts:699 timingGrantsFor")
}

/// Every board ability that changes what `cardId` costs `playerId` to play.
///
/// Swept rather than layered: the card is in a hand, and R711 reads anything
/// off the board on printed values. R190.6.d is why an uncontrolled battlefield
/// contributes nothing — "you" refers to nobody, so its instructions are
/// ignored.
///
/// TypeScript: `engine/src/costing.ts:725` (`boardAuraSources`).
pub(crate) fn board_aura_sources(state: &GameState) -> Vec<BoardAuraSourcesResult> {
    todo!("port engine/src/costing.ts:725 boardAuraSources")
}

/// TypeScript: `engine/src/costing.ts:747` (`costAurasFor`).
pub(crate) fn cost_auras_for(state: &GameState, player_id: &PlayerId, card_id: &str, targets: Option<&[String]>, destination: Option<&Location>) -> Vec<CostAuraAbility> {
    todo!("port engine/src/costing.ts:747 costAurasFor")
}

/// `costAurasFor`, with the source and index of each (a once-each-turn aura's tally).
///
/// TypeScript: `engine/src/costing.ts:758` (`costAuraEntriesFor`).
pub(crate) fn cost_aura_entries_for(state: &GameState, player_id: &PlayerId, card_id: &str, targets: Option<&[String]>, destination: Option<&Location>) -> Vec<CostAuraEntriesForResult> {
    todo!("port engine/src/costing.ts:758 costAuraEntriesFor")
}

/// Orianna, Mechanical Marvel — "Once each turn … you may pay [1][A] less to
/// play a gear." Each once-each-turn aura that reached this play is spent, if
/// the card had a cost for it to take something off (a play of a card that
/// costs nothing uses no discount). R383.3.e's tally, under the aura's own
/// `<source>#<index>`, cleared as the turn opens.
///
/// TypeScript: `engine/src/costing.ts:885` (`spendOncePerTurnAuras`).
pub(crate) fn spend_once_per_turn_auras(state: &GameState, player_id: &PlayerId, card_id: &str, declined: Option<bool>) -> GameState {
    todo!("port engine/src/costing.ts:885 spendOncePerTurnAuras")
}

/// Orianna, Mechanical Marvel — whether a "you may pay less" (`optional`) cost
/// aura reaches `cardId` as `playerId` plays it, with a cost for it to take
/// something off: only then is passing it up (`declineDiscount`) a choice
/// that exists (R355.1.a), and only then does `legalActions` offer it.
///
/// TypeScript: `engine/src/costing.ts:905` (`optionalDiscountReaches`).
pub fn optional_discount_reaches(state: &GameState, player_id: &PlayerId, card_id: &str, destination: Option<&Location>) -> bool {
    todo!("port engine/src/costing.ts:905 optionalDiscountReaches")
}

/// The tally of gear abilities a player has activated this turn (Piltovan Forge).
///
/// TypeScript: `engine/src/costing.ts:920` (`gearAbilityTally`).
pub fn gear_ability_tally(player_id: &PlayerId) -> String {
    todo!("port engine/src/costing.ts:920 gearAbilityTally")
}

/// What a battlefield takes off an *activated ability's* resource cost as it is
/// activated (R356.4): Piltovan Forge's "the first friendly gear activated
/// ability played each turn costs [1] less" and Risen Altar's "[Empower] costs
/// of your units here cost [1] or [A] less". "Friendly" and "your" are the
/// battlefield's controller (R190.6.d), so an uncontrolled one does nothing.
///
/// TypeScript: `engine/src/costing.ts:929` (`discountAbilityCost`).
pub fn discount_ability_cost(state: &GameState, player_id: &PlayerId, source_id: &str, is_empower: bool, cost: &Cost) -> Cost {
    todo!("port engine/src/costing.ts:929 discountAbilityCost")
}

/// Kraken Hunter — "As you play me, you may spend any number of buffs as an
/// additional cost. Reduce my cost by [Body] for each buff you spend." A chosen
/// cost carrying `reducePlayCost` earns that reduction once per object it
/// names. Walks `nonResourceCostsOf` the way the play does, so the answers line
/// up with `costChoices`.
///
/// TypeScript: `engine/src/costing.ts:1029` (`chosenCostReduction`).
pub fn chosen_cost_reduction(state: &GameState, player_id: &PlayerId, card_id: &str, options: &ChosenCostReductionOptions, cost_choices: &[Vec<String>]) -> Option<Cost> {
    todo!("port engine/src/costing.ts:1029 chosenCostReduction")
}

/// R356's full pipeline, in its order: base cost modifications, then additional
/// costs, then discounts. R356.1.b.3 is why the order matters — an additional
/// cost can raise a card played "ignoring its cost" back above zero.
///
/// TypeScript: `engine/src/costing.ts:1071` (`totalCostOf`).
pub fn total_cost_of(state: &GameState, player_id: &PlayerId, card_id: &str, options: Option<&CostOptions>) -> Cost {
    todo!("port engine/src/costing.ts:1071 totalCostOf")
}
