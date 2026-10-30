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

/// Consumes the discount that `totalCostOf` just applied, if there was one.
///
/// TypeScript: `engine/src/costing.ts:126` (`consumeDiscount`).
pub fn consume_discount(state: &GameState, player_id: &PlayerId, card_id: Option<&str>, declined: Option<bool>) -> GameState {
    todo!("port engine/src/costing.ts:126 consumeDiscount")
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
pub fn choice_pool_for(state: &GameState, controller: &PlayerId, cost: &RepeatCostsObj1, source_id: &str) -> Vec<String> {
    todo!("port engine/src/costing.ts:551 choicePoolFor")
}

/// The entries of `nonResourceCostsOf` that ask the player to choose something,
/// in the same order. One entry of the action's `costChoices` answers each.
///
/// TypeScript: `engine/src/costing.ts:592` (`choosingCostsOf`).
pub fn choosing_costs_of(state: &GameState, player_id: &PlayerId, card_id: &str, options: Option<&ChoosingCostsOfOptions>) -> Vec<RepeatCostsObj1> {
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

/// Kai'Sa, Rebel — "While I'm in a showdown, your spells have [Reaction]." The
/// timing keywords the board's `timingAura`s give `cardId` as `playerId` plays
/// it, wherever it is played from. Swept as `costKeywordsOf` sweeps Syndra's
/// [Repeat]: the card is off the board, where R711 reads printed values.
///
/// TypeScript: `engine/src/costing.ts:699` (`timingGrantsFor`).
pub fn timing_grants_for(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<AbilityTimingAuraKeyword> {
    todo!("port engine/src/costing.ts:699 timingGrantsFor")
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
