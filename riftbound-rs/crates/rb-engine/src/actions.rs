//! Port of `engine/src/actions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// TypeScript: `engine/src/actions.ts:284` (`rejected`).
pub(crate) fn rejected(reason: &RejectionReason) -> ActionResult {
    todo!("port engine/src/actions.ts:284 rejected")
}

/// R832.1.c (2026-10-09) — what showing off tells the table. A card from the
/// hand is revealed (R425: every player sees it); an object picked on the
/// board is only named, being public already ("you don't reveal the friendly
/// objects on the board that you're Showing Off", radiance-rules-update.md).
/// The reveal is the event and nothing more: it is not kept in `revealed`,
/// which belongs to whatever is resolving (R425.1.a.3).
///
/// TypeScript: `engine/src/actions.ts:296` (`showOffEvents`).
pub(crate) fn show_off_events(player_id: &PlayerId, card_id: &str, shown: Option<&ShownOff>) -> Vec<GameEvent> {
    todo!("port engine/src/actions.ts:296 showOffEvents")
}

/// R812.1.c — note a card as Finalized by this player on this turn.
///
/// TypeScript: `engine/src/actions.ts:305` (`recordFinalized`).
pub(crate) fn record_finalized(state: &GameState, player_id: &PlayerId, card_id: &str) -> IndexMap<String, Vec<String>> {
    todo!("port engine/src/actions.ts:305 recordFinalized")
}

/// Triggers are collected inside the task driver now, between steps, because
/// R335 makes a pending chain item block the next step. All that is left here is
/// to surface any choice the newest chain item still owes.
///
/// TypeScript: `engine/src/actions.ts:326` (`afterTasks`).
pub(crate) fn after_tasks(current: &GameState, events: &[GameEvent]) -> ActionResult {
    todo!("port engine/src/actions.ts:326 afterTasks")
}

/// R347 — a play during a Showdown. Playing breaks R347.2.a's run of passes,
/// so the count starts again; and when the play opens the chain, R346 passes
/// Focus once that chain has resolved (see `passPriority`), unless it is an
/// Add ability (R346.1).
///
/// TypeScript: `engine/src/actions.ts:351` (`showdownPlay`).
pub(crate) fn showdown_play(before: &GameState, is_add: bool, result: &ActionResult) -> ActionResult {
    todo!("port engine/src/actions.ts:351 showdownPlay")
}

/// R347.1.b — "When that Chain closes, the next Player in Turn Order gains
/// Focus", for a unit or gear played in a Showdown too. R337.2 resolves a
/// finalized Unit or Gear at once, so by the time `showdownPlay` looks, the
/// chain the play opened (R328.1) is empty again, and a play trigger raised as
/// it resolved ([Quick-Draw]'s attach, R819.1.d) is put on the chain only by
/// the cleanup after it. So this reads the state after that cleanup: a chain
/// still up passes Focus once it has resolved (R346, as a spell's does); a
/// chain already closed passes it now (R340.2.a).
///
/// TypeScript: `engine/src/actions.ts:377` (`permanentPlayFocus`).
pub(crate) fn permanent_play_focus(before: &GameState, result: &ActionResult) -> ActionResult {
    todo!("port engine/src/actions.ts:377 permanentPlayFocus")
}

/// Hungry Wolf — "if you've chosen an enemy unit this turn". R355.5's choosing
/// by anything the player controls, a triggered ability's included; tallied on
/// `triggeredThisTurn` so it clears as the turn opens.
///
/// TypeScript: `engine/src/actions.ts:398` (`noteEnemyUnitChosen`).
pub(crate) fn note_enemy_unit_chosen(state: &GameState, player_id: &PlayerId, targets: &[String], before: Option<&GameState>) -> GameState {
    todo!("port engine/src/actions.ts:398 noteEnemyUnitChosen")
}

/// TypeScript: `engine/src/actions.ts:415` (`withChoices`).
pub(crate) fn with_choices(before: &GameState, player_id: &PlayerId, source_id: &str, targets: Option<&[String]>, result: &ActionResult) -> ActionResult {
    todo!("port engine/src/actions.ts:415 withChoices")
}

/// TypeScript: `engine/src/actions.ts:443` (`thenCleanup`).
pub(crate) fn then_cleanup(result: &ActionResult, __1: Option<&ThenCleanupN1>) -> ActionResult {
    todo!("port engine/src/actions.ts:443 thenCleanup")
}

/// Records an answer a task was waiting on, then lets the queue carry on.
///
/// TypeScript: `engine/src/actions.ts:457` (`resumeTasks`).
pub(crate) fn resume_tasks(state: &GameState, card_id: &str, player_id: &PlayerId, with_extra: Option<bool>) -> ActionResult {
    todo!("port engine/src/actions.ts:457 resumeTasks")
}

/// R329.2 — a chain item stays Pending until its choices are made. Returns the
/// decision its controller still owes, if any, for the newest item on the chain.
///
/// TypeScript: `engine/src/actions.ts:476` (`nextDecision`).
pub(crate) fn next_decision(state: &GameState) -> Option<PendingDecision> {
    todo!("port engine/src/actions.ts:476 nextDecision")
}

/// What a trigger's next target may be, given the targets it already has.
///
/// TypeScript: `engine/src/actions.ts:563` (`triggerTargetChoices`).
pub(crate) fn trigger_target_choices(state: &GameState, item: &TriggerTargetChoicesItem, filter: &TargetFilter) -> Vec<String> {
    todo!("port engine/src/actions.ts:563 triggerTargetChoices")
}

/// Whether an optional trigger is certain to come off the chain for want of a
/// target: it has a single way to be played (no "choose one"), and its first
/// target has no legal choice. R355.8 keeps it off the chain whatever the
/// answer, so the "you may" would decide nothing.
///
/// TypeScript: `engine/src/actions.ts:588` (`optionalTriggerHasNoTarget`).
pub(crate) fn optional_trigger_has_no_target(state: &GameState, item: &TriggerTargetChoicesItem) -> bool {
    todo!("port engine/src/actions.ts:588 optionalTriggerHasNoTarget")
}

/// Whether a chain item still owes its controller a choice before it can be
/// finalized. The same three questions `nextDecision` asks, in the same order,
/// so that "which item is next" and "what does it want" cannot disagree.
///
/// TypeScript: `engine/src/actions.ts:599` (`owesDecision`).
pub fn owes_decision(item: &ChainItem) -> bool {
    todo!("port engine/src/actions.ts:599 owesDecision")
}

/// R809.1.c — the Power an ability owes for choosing Deflecting objects an
/// opponent controls, "for each time they choose [me]". R809.1.c.1 makes it any
/// Domain, so it is always `[A]`.
///
/// TypeScript: `engine/src/actions.ts:613` (`deflectTax`).
pub(crate) fn deflect_tax(state: &GameState, player_id: &PlayerId, targets: &[String]) -> Option<AbilityCost> {
    todo!("port engine/src/actions.ts:613 deflectTax")
}

/// The filters a spell's own rules text names, if it names any (R355.5).
///
/// TypeScript: `engine/src/actions.ts:630` (`spellAbility`).
pub(crate) fn spell_ability(state: &GameState, card_id: &str) -> Option<SpellAbilityResult> {
    todo!("port engine/src/actions.ts:630 spellAbility")
}

/// What a spell chooses, for one execution taking `mode`. Modal cards ask for
/// different things per arm — Rocket Barrage's "a unit in a base" against "a
/// gear" — so the filters cannot be read once for the whole play.
///
/// TypeScript: `engine/src/actions.ts:645` (`spellTargeting`).
pub(crate) fn spell_targeting(state: &GameState, card_id: &str, mode: Option<i64>) -> Option<Vec<TargetFilter>> {
    todo!("port engine/src/actions.ts:645 spellTargeting")
}

/// R355.5 — how many choices one execution of this spell owes.
///
/// TypeScript: `engine/src/actions.ts:655` (`targetCountFor`).
pub(crate) fn target_count_for(state: &GameState, card_id: &str, mode: i64) -> i64 {
    todo!("port engine/src/actions.ts:655 targetCountFor")
}

/// How many modes a card offers. Zero means it is not modal, which is not the
/// same as one: a non-modal card's single implicit mode is index 0.
///
/// TypeScript: `engine/src/actions.ts:663` (`modeCountOf`).
pub fn mode_count_of(state: &GameState, card_id: &str) -> i64 {
    todo!("port engine/src/actions.ts:663 modeCountOf")
}

/// R809.1.c for a triggered ability: each Deflecting object an opponent
/// controls that it chose owes its Deflect value in [A]. A trigger is finalized
/// by the engine, not submitted as an action, so the payment is made here:
/// Power already in the pool first, then by recycling the controller's runes
/// (R357.1.a lets resources be added while paying), exhausted ones first since
/// they have no Energy left to give. A target whose tax can't be paid is one
/// the ability could not have chosen (a Mandatory Additional Cost it can't
/// pay), so it is dropped to `NO_TARGET` and the rest of the ability goes on.
///
/// TypeScript: `engine/src/actions.ts:682` (`payTriggerDeflect`).
pub(crate) fn pay_trigger_deflect(state: &GameState, chain_index: i64, item: &TriggerTargetChoicesItem) -> PayTriggerDeflectResult {
    todo!("port engine/src/actions.ts:682 payTriggerDeflect")
}

/// R357.1.a — a triggered ability's resource cost comes due as the engine
/// finalizes it, when the player has no step of their own to tap runes in.
/// When the pool can't cover it, the runes pay directly: ready runes are
/// exhausted for the Energy, then runes are recycled for the Power (a rune
/// exhausted for Energy may still be recycled, as a player could). Runes of a
/// Domain the Power needs are exhausted first so they can pay both halves.
/// Without this, answering "yes" to Blade Dancer while another trigger was
/// still being decided left its [A] unpaid and the trigger declined.
///
/// TypeScript: `engine/src/actions.ts:739` (`payFromRunes`).
pub(crate) fn pay_from_runes(state: &GameState, controller: &PlayerId, source_id: &str, cost: &Cost) -> Option<PayFromRunesResult> {
    todo!("port engine/src/actions.ts:739 payFromRunes")
}

/// R383.3.b — a trigger's base cost: the ability's own, then the cost of the
/// arm it took, if that arm prints one (`Mode.costs`; Riven, Broken Blade's
/// "Spend my buff to …"). Before an arm is taken only the ability's own is
/// known.
///
/// TypeScript: `engine/src/actions.ts:787` (`triggerCostsOf`).
pub(crate) fn trigger_costs_of(item: &TriggerTargetChoicesItem) -> Vec<AbilityCost> {
    todo!("port engine/src/actions.ts:787 triggerCostsOf")
}

/// Whether a trigger could take this arm and reach the chain with it: its cost
/// can be paid (R383.3.b.1), and every choice it must make has a valid answer
/// (R355.8). Each filter is asked on its own, with nothing chosen before it:
/// what an earlier choice would rule out is not known yet.
///
/// TypeScript: `engine/src/actions.ts:799` (`armCanBeTaken`).
pub(crate) fn arm_can_be_taken(state: &GameState, item: &TriggerTargetChoicesItem, mode: i64) -> bool {
    todo!("port engine/src/actions.ts:799 armCanBeTaken")
}

/// What one of a trigger's choosing costs may be paid with, as its controller
/// is asked: `choicePoolFor`'s pool, less anything an earlier cost of the same
/// ability already named (R355.5.a: one object cannot answer two of them).
///
/// R357.3 — "A player may not pay costs during this step that will
/// deterministically result in illegal choices or actions later in this
/// process unless they have no choice." A cost that takes its object off the
/// board is therefore not offered the ability's own chosen targets, unless
/// nothing else can pay.
///
/// TypeScript: `engine/src/actions.ts:826` (`triggerCostPool`).
pub(crate) fn trigger_cost_pool(state: &GameState, item: &TriggerTargetChoicesItem, cost: &TriggerCostPoolCost, already: &[Vec<String>]) -> Vec<String> {
    todo!("port engine/src/actions.ts:826 triggerCostPool")
}

/// Pays a trigger's whole cost list in printed order, or returns undefined if
/// any of it cannot be paid. `choices` answers the `chosen` costs in order.
/// With `assume`, a choosing cost nobody has answered yet takes the first
/// cards its pool offers: the dry run that says whether the cost can be paid
/// at all, before its controller is asked what to pay it with.
///
/// TypeScript: `engine/src/actions.ts:848` (`payTriggerCostList`).
pub(crate) fn pay_trigger_cost_list(state: &GameState, item: &TriggerTargetChoicesItem, context: &EffectContext, choices: &[Vec<String>], assume: bool) -> Option<PayTriggerCostListResult> {
    todo!("port engine/src/actions.ts:848 payTriggerCostList")
}

/// Whether an optional trigger's cost could be paid at all, asked before its
/// "you may" is put to its controller. R383.3.b.1: "The cost must be paid in
/// order to finalize the Triggered Ability", and R383.3.a.2 takes an ability
/// its controller does not perform off the chain as though it never
/// triggered. A "may" whose cost cannot be paid has one real answer, so it is
/// not asked: Battle Mistress with the Legend already exhausted, Emperor's
/// Dais's [1] with no runes and an empty pool, Blade Dancer's [A] likewise.
///
/// R357.1.a lets the payer add resources while paying, and the question is
/// where that happens, so the cost is tried against everything the player
/// could have by then: the pool, a point of Energy from each ready rune, a
/// point of Power from every rune (a rune exhausted for Energy can still be
/// recycled, R164), and what each [Reaction] ability that Adds would give
/// (`addsResources`: the only other thing allowed while answering). It errs
/// toward asking: a resource ability is counted unless it needs an exhausted
/// source exhausted again, whatever else it costs, and a
/// cost that depends on a choice not made yet is taken as payable. A question
/// that should not have been asked still declines in `payTriggerCosts`; one
/// wrongly withheld would take a real option away.
///
/// One pass over the player's runes and permanents, no search.
///
/// TypeScript: `engine/src/actions.ts:909` (`triggerCostPayable`).
pub(crate) fn trigger_cost_payable(state: &GameState, item: &TriggerTargetChoicesItem) -> bool {
    todo!("port engine/src/actions.ts:909 triggerCostPayable")
}

/// R383.3.b.1 — pays the base cost of the newest chain item, once it owes no
/// other choice. R383.3: "a Triggered Ability behaves like an Activated
/// Ability", so the order is R354's: choices first (R355), costs after (R357).
///
/// A cost that names something to choose ("discard 1", "kill a unit you
/// control here") is the controller's to answer: R422.1.a for a discard,
/// R355.10.c.1 for the rest (a cost within "[do X] to [do Y]" is chosen, not
/// targeted). A trigger is finalized here rather than by an action, so there
/// is nothing to carry the choice in; `ask` hands back a `chooseCost` decision
/// instead and the item waits, unpaid, for the answer.
///
/// TypeScript: `engine/src/actions.ts:977` (`payTriggerCosts`).
pub(crate) fn pay_trigger_costs(state: &GameState) -> Option<PayTriggerCostsResult> {
    todo!("port engine/src/actions.ts:977 payTriggerCosts")
}

/// Attaches any outstanding decision to the state, blocking other actions.
///
/// TypeScript: `engine/src/actions.ts:1083` (`awaitDecisions`).
pub(crate) fn await_decisions(result: &ActionResult) -> ActionResult {
    todo!("port engine/src/actions.ts:1083 awaitDecisions")
}

/// Whether a question is about a chain item rather than about the queue. The
/// three that are carry the item they are for; everything else was raised by a
/// task, and belongs to whatever suspended.
///
/// TypeScript: `engine/src/actions.ts:1249` (`aboutAChainItem`).
pub(crate) fn about_a_chain_item(pending: &PendingDecision) -> bool {
    todo!("port engine/src/actions.ts:1249 aboutAChainItem")
}

/// R355.8 / R383.3.a — resolve the outstanding choice.
///
/// TypeScript: `engine/src/actions.ts:1260` (`decide`).
pub fn decide(state: &GameState, player_id: &PlayerId, choice: &DecideChoice) -> ActionResult {
    todo!("port engine/src/actions.ts:1260 decide")
}

/// TypeScript: `engine/src/actions.ts:1605` (`withPlayer`).
pub(crate) fn with_player(state: &GameState, player_id: &PlayerId, player: &PlayerState) -> GameState {
    todo!("port engine/src/actions.ts:1605 withPlayer")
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

/// R190.3.a — arriving at a battlefield you don't already control applies
/// Contested. Establishing control needs a Showdown or Combat (R190.4), which
/// doesn't exist yet, so control itself is never set here.
///
/// TypeScript: `engine/src/actions.ts:1925` (`applyContested`).
pub(crate) fn apply_contested(state: &GameState, destination: &Location, mover: &PlayerId) -> IndexMap<String, BattlefieldState> {
    todo!("port engine/src/actions.ts:1925 applyContested")
}

/// R144 — a unit's inherent Standard Move. Costs exhausting the unit, is Main
/// Phase only, and may go base→battlefield or battlefield→base. Battlefield to
/// battlefield needs Ganking (R144.4.c / R810).
///
/// TypeScript: `engine/src/actions.ts:1950` (`standardMove`).
pub fn standard_move(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location, also_move: Option<&[String]>) -> ActionResult {
    todo!("port engine/src/actions.ts:1950 standardMove")
}

/// R187.9 — "Units can move here from anywhere."
///
/// TypeScript: `engine/src/actions.ts:2034` (`movableHereFromAnywhere`).
pub(crate) fn movable_here_from_anywhere(state: &GameState, battlefield_id: &str) -> bool {
    todo!("port engine/src/actions.ts:2034 movableHereFromAnywhere")
}

/// Why one unit may not make this standard move, or `null` if it may.
///
/// TypeScript: `engine/src/actions.ts:2043` (`standardMoveProblem`).
pub(crate) fn standard_move_problem(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location) -> Option<RejectionReason> {
    todo!("port engine/src/actions.ts:2043 standardMoveProblem")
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

/// R359.3.e.2 — "A target is illegal as the spell resolves if it no longer
/// meets the targeting requirements of the spell, or if it has changed Zones";
/// R359.3.e.5 — "those game objects … are unaffected by the spell as it
/// resolves", while the rest of it still happens (Salvage still draws). Each
/// target is asked its own filter again, against the board as the spell begins
/// resolving (R359.3.e.7), and one that fails is replaced with `NO_TARGET`,
/// which every effect already reads as nothing to act on.
///
/// A target that left for a non-board zone and came back is a new object
/// (R359.3.e.4); the engine keeps card ids across zones, so that one case is
/// not caught — see the survey.
///
/// TypeScript: `engine/src/actions.ts:2483` (`stillLegalTargets`).
pub(crate) fn still_legal_targets(state: &GameState, item: &StillLegalTargetsItem) -> Vec<String> {
    todo!("port engine/src/actions.ts:2483 stillLegalTargets")
}

/// The same check for an ability on the chain (R376.3, R383.3: abilities
/// resolve as spells do). Windsinger's "return another unit … with 3 [M] or
/// less" must not return a unit pumped past 3 in response. Only targets laid
/// out one per filter are rechecked: an ability whose first target is the
/// triggering event's subject, or one with modes, keeps its targets as chosen.
///
/// TypeScript: `engine/src/actions.ts:2520` (`stillLegalAbilityTargets`).
pub(crate) fn still_legal_ability_targets(state: &GameState, item: &TriggerTargetChoicesItem) -> Vec<String> {
    todo!("port engine/src/actions.ts:2520 stillLegalAbilityTargets")
}

/// R806 / R813 — a spell needs [Reaction] to be played while the chain is up
/// (a Closed State), and [Action] or [Reaction] during a showdown. Otherwise it
/// needs a Neutral Open State on its controller's own Main Phase.
///
/// TypeScript: `engine/src/actions.ts:2545` (`canPlayAtThisTiming`).
pub(crate) fn can_play_at_this_timing(state: &GameState, player_id: &PlayerId, keywords: &[String]) -> bool {
    todo!("port engine/src/actions.ts:2545 canPlayAtThisTiming")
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

/// Performs the game action a paid `chosen` cost names, on what it named.
///
/// TypeScript: `engine/src/actions.ts:2770` (`performChosenCost`).
pub(crate) fn perform_chosen_cost(state: &GameState, controller: &PlayerId, does: &AbilityCostChosenDoes, chosen: &[String]) -> PerformChosenCostResult {
    todo!("port engine/src/actions.ts:2770 performChosenCost")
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

/// TypeScript: `engine/src/actions.ts:3252` (`controlsSource`).
pub(crate) fn controls_source(state: &GameState, player_id: &PlayerId, source_id: &str) -> bool {
    todo!("port engine/src/actions.ts:3252 controlsSource")
}

/// R355.10.g (2026-10-09) — "If a player controls multiple legends, they
/// choose one": the legend a play or activation named to pay "exhaust your
/// legend", as that cost's answer. Only an `exhaustLegend` cost that names no
/// legend of its own takes it (Starry-Eyed Songstress's "exhaust me" does).
///
/// TypeScript: `engine/src/actions.ts:3279` (`legendAnswer`).
pub(crate) fn legend_answer(cost: &AbilityCost, legend: Option<&str>) -> Vec<String> {
    todo!("port engine/src/actions.ts:3279 legendAnswer")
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

/// Fizz's "you may play a spell from your trash" is a grant standing in for a
/// play made as the ability resolves, so it lapses once its holder does
/// anything else with the chain empty. Only grants that were there before the
/// action are touched: Fizz played in this same action keeps the one it just
/// gave, and a grant used by this action is already gone.
///
/// TypeScript: `engine/src/actions.ts:3513` (`lapseImmediateGrants`).
pub(crate) fn lapse_immediate_grants(before: &GameState, action: &Action, after: &GameState) -> GameState {
    todo!("port engine/src/actions.ts:3513 lapseImmediateGrants")
}

/// TypeScript: `engine/src/actions.ts:3534` (`applyActionNow`).
pub(crate) fn apply_action_now(state: &GameState, action: &Action) -> ActionResult {
    todo!("port engine/src/actions.ts:3534 applyActionNow")
}
