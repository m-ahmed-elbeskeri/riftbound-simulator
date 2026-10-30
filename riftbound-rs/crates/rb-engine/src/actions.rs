//! Port of `engine/src/actions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Whether a chain item still owes its controller a choice before it can be
/// finalized. The same three questions `nextDecision` asks, in the same order,
/// so that "which item is next" and "what does it want" cannot disagree.
///
/// TypeScript: `engine/src/actions.ts:599` (`owesDecision`).
pub fn owes_decision(item: &ChainItem) -> bool {
    todo!("port engine/src/actions.ts:599 owesDecision")
}

/// How many modes a card offers. Zero means it is not modal, which is not the
/// same as one: a non-modal card's single implicit mode is index 0.
///
/// TypeScript: `engine/src/actions.ts:663` (`modeCountOf`).
pub fn mode_count_of(state: &GameState, card_id: &str) -> i64 {
    todo!("port engine/src/actions.ts:663 modeCountOf")
}

/// R355.8 / R383.3.a — resolve the outstanding choice.
///
/// TypeScript: `engine/src/actions.ts:1260` (`decide`).
pub fn decide(state: &GameState, player_id: &PlayerId, choice: &DecideChoice) -> ActionResult {
    todo!("port engine/src/actions.ts:1260 decide")
}

/// A harness action, not a rules action: Riftbound has no "draw a card" move.
/// Drawing happens in the Draw Phase or from an effect, both of which go through
/// `drawCards` and can Burn Out (R431). This rejects on an empty deck instead,
/// so tests using it as a generic "make something happen" stay honest.
///
/// TypeScript: `engine/src/actions.ts:1619` (`drawCard`).
pub fn draw_card(state: &GameState, player_id: &PlayerId) -> ActionResult {
    todo!("port engine/src/actions.ts:1619 drawCard")
}

/// TypeScript: `engine/src/actions.ts:1644` (`playUnitFromHand`).
pub fn play_unit_from_hand(state: &GameState, player_id: &PlayerId, card_id: &str, destination: Option<&Location>, pay_optional: Option<bool>, cost_choices: Option<&[Vec<String>]>, play_from: Option<i64>, show_off: Option<&str>, decline_discount: Option<bool>, exhaust_legend: Option<&str>) -> ActionResult {
    todo!("port engine/src/actions.ts:1644 playUnitFromHand")
}

/// R144 — a unit's inherent Standard Move. Costs exhausting the unit, is Main
/// Phase only, and may go base→battlefield or battlefield→base. Battlefield to
/// battlefield needs Ganking (R144.4.c / R810).
///
/// TypeScript: `engine/src/actions.ts:1950` (`standardMove`).
pub fn standard_move(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location, also_move: Option<&[String]>) -> ActionResult {
    todo!("port engine/src/actions.ts:1950 standardMove")
}

/// R347.2 — the player with Focus passes; two passes in sequence close it.
///
/// TypeScript: `engine/src/actions.ts:2116` (`passFocus`).
pub fn pass_focus(state: &GameState, player_id: &PlayerId) -> ActionResult {
    todo!("port engine/src/actions.ts:2116 passFocus")
}

/// R421 — Hide. R811.1.c.2 keeps it off the chain, so it takes effect at once;
/// a cleanup still follows because the board changed.
///
/// TypeScript: `engine/src/actions.ts:2136` (`hide`).
pub fn hide(state: &GameState, player_id: &PlayerId, card_id: &str, battlefield_id: &str, alternative_cost: Option<bool>) -> ActionResult {
    todo!("port engine/src/actions.ts:2136 hide")
}

/// R354–359 — playing a spell. Steps 1–6 run atomically here: the card moves to
/// the chain, targets are taken from the action, the cost is paid, and it
/// finalizes. A spell then *lingers* on the chain (R359.3) rather than resolving,
/// which is what gives the opponent a window to react.
///
/// TypeScript: `engine/src/actions.ts:2160` (`playSpell`).
pub fn play_spell(state: &GameState, player_id: &PlayerId, card_id: &str, targets: Option<&[String]>, pay_optional: Option<bool>, pay_repeats: Option<&[i64]>, play_from: Option<i64>, modes: Option<&[i64]>, cost_choices: Option<&[Vec<String>]>, show_off: Option<&str>, pay_legend: Option<bool>, pay_x: Option<i64>, exhaust_legend: Option<&str>) -> ActionResult {
    todo!("port engine/src/actions.ts:2160 playSpell")
}

/// R339/R340 — passing priority. Once both players pass in sequence the newest
/// finalized item resolves; the chain is LIFO.
///
/// TypeScript: `engine/src/actions.ts:2561` (`passPriority`).
pub fn pass_priority(state: &GameState, player_id: &PlayerId) -> ActionResult {
    todo!("port engine/src/actions.ts:2561 passPriority")
}

/// TypeScript: `engine/src/actions.ts:2744` (`endTurn`).
pub fn end_turn(state: &GameState, player_id: &PlayerId) -> ActionResult {
    todo!("port engine/src/actions.ts:2744 endTurn")
}

/// What a "pay" cost comes to as it is paid: the printed amount less the
/// reductions the cost itself names (R356.4), Energy only and never below zero.
/// Shared with [Weaponmaster], which prices an Equip cost "as though that Equip
/// ability was being activated" (R821.1.c.2) without activating it.
///
/// TypeScript: `engine/src/actions.ts:2942` (`owedOn`).
pub fn owed_on(state: &GameState, cost: &OwedOnCost, context: &EffectContext) -> Cost {
    todo!("port engine/src/actions.ts:2942 owedOn")
}

/// Pays one ability cost, or returns undefined if it can't be paid. Only rune
/// sources are handled so far — recycling a main-deck card as a cost (Ekko,
/// Recurrent's "Recycle me") needs permanents to be recyclable first.
///
/// TypeScript: `engine/src/actions.ts:2973` (`payAbilityCost`).
pub fn pay_ability_cost(state: &GameState, cost: &AbilityCost, context: &EffectContext, chosen: Option<&[String]>) -> Option<PayAbilityCostResult> {
    todo!("port engine/src/actions.ts:2973 payAbilityCost")
}

/// TypeScript: `engine/src/actions.ts:3283` (`activateAbility`).
pub fn activate_ability(state: &GameState, player_id: &PlayerId, source_id: &str, ability_index: i64, targets: Option<&[String]>, mode: Option<i64>, cost_choices: Option<&[Vec<String>]>, exhaust_legend: Option<&str>) -> ActionResult {
    todo!("port engine/src/actions.ts:3283 activateAbility")
}

/// R429 / R444.2.c — an ability that Adds resources with [Reaction]: a rune's
/// two, Seal of Discord's, a Gold token's. These are the ones a player may use
/// while paying for something else.
///
/// TypeScript: `engine/src/actions.ts:3481` (`addsResources`).
pub fn adds_resources(state: &GameState, source_id: &str, ability_index: i64) -> bool {
    todo!("port engine/src/actions.ts:3481 addsResources")
}

/// TypeScript: `engine/src/actions.ts:3495` (`applyAction`).
pub fn apply_action(state: &GameState, action: &Action) -> ActionResult {
    todo!("port engine/src/actions.ts:3495 applyAction")
}
