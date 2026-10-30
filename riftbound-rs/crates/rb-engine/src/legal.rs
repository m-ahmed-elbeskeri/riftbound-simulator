//! Port of `engine/src/legal.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// Everything `playerId` may legally do right now.
///
/// Legality is decided by running each candidate through `applyAction` rather
/// than by re-deriving the rules here. That is the point: a second copy of the
/// legality rules would drift from the first, and the two would disagree about
/// an edge case exactly when it mattered. Candidates are cheap to generate and
/// `applyAction` is pure, so asking it is both correct by construction and free
/// of a maintenance burden.
///
/// A UI needs this because it has to know what is clickable *before* the click;
/// discovering legality from a rejection only works once you have already acted.
///
/// TypeScript: `engine/src/legal.ts:40` (`legalActions`).
pub fn legal_actions(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    todo!("port engine/src/legal.ts:40 legalActions")
}

/// Every location a permanent could be asked to go to.
///
/// TypeScript: `engine/src/legal.ts:47` (`locations`).
pub(crate) fn locations(state: &GameState, player_id: &PlayerId) -> Vec<Location> {
    todo!("port engine/src/legal.ts:47 locations")
}

/// Ids a spell might be asked to target: everything on the board or the chain.
///
/// TypeScript: `engine/src/legal.ts:57` (`targetable`).
pub(crate) fn targetable(state: &GameState) -> Vec<String> {
    todo!("port engine/src/legal.ts:57 targetable")
}

/// The filters a card's own rules text names, if any (R355.5). Read off the
/// printed card, because it is still in hand.
///
/// TypeScript: `engine/src/legal.ts:70` (`filtersOf`).
pub(crate) fn filters_of(state: &GameState, card_id: &str, mode: Option<i64>) -> Vec<TargetFilter> {
    todo!("port engine/src/legal.ts:70 filtersOf")
}

/// Every tuple of targets a card could legally be pointed at: one choice per
/// filter, in the order the card names them, never reusing an object. A spell
/// that names two things has to be offered as a pair — offering each half alone
/// would mean it never appeared at all.
///
/// TypeScript: `engine/src/legal.ts:89` (`targetTuples`).
pub(crate) fn target_tuples(state: &GameState, player_id: &PlayerId, card_id: &str, mode: Option<i64>, zone: Option<&PlayZone>) -> Vec<Vec<String>> {
    todo!("port engine/src/legal.ts:89 targetTuples")
}

/// Every combination of arms a play could take. `count` of 0 means the card is
/// not modal, which still has exactly one way to be played.
///
/// TypeScript: `engine/src/legal.ts:144` (`modeChoices`).
pub(crate) fn mode_choices(count: i64, executions: i64) -> Vec<Vec<i64>> {
    todo!("port engine/src/legal.ts:144 modeChoices")
}

/// R820.2 — with [Repeat] paid, the choices for every execution are made as the
/// spell is played, so one action carries them all: one tuple per execution,
/// laid end to end. The tuples are per *mode*, because two arms of the same
/// card can want different things.
///
/// TypeScript: `engine/src/legal.ts:161` (`repeatedTargetTuples`).
pub(crate) fn repeated_target_tuples(state: &GameState, player_id: &PlayerId, card_id: &str, modes: &[i64], zone: Option<&PlayZone>) -> Vec<Vec<String>> {
    todo!("port engine/src/legal.ts:161 repeatedTargetTuples")
}

// TODO(port): `subsets` (engine/src/legal.ts:194): it is generic. Write its Rust signature by hand.

/// Every ordering of `ids`, or just `ids` itself once that gets too long.
///
/// TypeScript: `engine/src/legal.ts:218` (`orderings`).
pub(crate) fn orderings(ids: &[String]) -> Vec<Vec<String>> {
    todo!("port engine/src/legal.ts:218 orderings")
}

/// R355.1 — every way this play could answer its choosing costs, as one entry
/// per cost in `choosingCostsOf`'s order.
///
/// The pool is read from the state as it stands *before* the play, so a
/// "discard 1" cost is offered the card being played. `applyAction` computes
/// the same pool after R354 step 1 has emptied its zone and refuses that one —
/// which is the point of filtering candidates through it rather than second-
/// guessing here.
///
/// TypeScript: `engine/src/legal.ts:248` (`costChoiceTuples`).
pub(crate) fn cost_choice_tuples(state: &GameState, player_id: &PlayerId, card_id: &str, options: &CostChoiceTuplesOptions) -> Vec<Vec<Vec<String>>> {
    todo!("port engine/src/legal.ts:248 costChoiceTuples")
}

/// R357.1.a — while paying a cost, its payer "can use activated abilities with
/// the Reaction tag that Add resources", and R444.2.c says the same of any
/// instruction to pay. `applyAction` has always accepted those while one of
/// the questions below stands; they were never *offered*, so the only way to
/// fund a "you may pay [1]" was to say yes and let the runes be tapped. A
/// Legend that Adds (Scorn of the Moon, whose Energy is for exactly the
/// showdown Diana, Lunari's trigger opens) could not be used at all.
///
/// The answers come first, so "the first legal action" is still an answer.
///
/// TypeScript: `engine/src/legal.ts:283` (`fundingActions`).
pub(crate) fn funding_actions(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    todo!("port engine/src/legal.ts:283 fundingActions")
}

/// TypeScript: `engine/src/legal.ts:313` (`candidates`).
pub fn candidates(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    todo!("port engine/src/legal.ts:313 candidates")
}

/// TypeScript: `engine/src/legal.ts:322` (`answersTo`).
pub(crate) fn answers_to(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    todo!("port engine/src/legal.ts:322 answersTo")
}

/// R355.10.g (2026-10-09) — "If a player controls multiple legends, they
/// choose one": a play or activation that pays "exhaust your legend" is
/// offered once for each ready legend (`exhaustLegend`), to a player with two
/// or more of them ready (Neeko, Blending In adds one). With one, nothing is
/// asked and the candidates are as they were.
///
/// TypeScript: `engine/src/legal.ts:705` (`withLegendChoices`).
pub(crate) fn with_legend_choices(state: &GameState, player_id: &PlayerId, actions: &[Action]) -> Vec<Action> {
    todo!("port engine/src/legal.ts:705 withLegendChoices")
}

/// Whether `action` pays an "exhaust your legend" that names no legend of its own.
///
/// TypeScript: `engine/src/legal.ts:714` (`paysYourLegend`).
pub(crate) fn pays_your_legend(state: &GameState, player_id: &PlayerId, action: &Action) -> bool {
    todo!("port engine/src/legal.ts:714 paysYourLegend")
}

/// Orianna, Mechanical Marvel — whether any "you may pay less" cost aura
/// (`CostAuraAbility.optional`) is printed on a permanent, legend or
/// battlefield in play, the places `costAurasFor` sweeps. Asked once per
/// `candidates` call so a board without one pays nothing for the offer.
///
/// TypeScript: `engine/src/legal.ts:746` (`optionalCostAuraInPlay`).
pub(crate) fn optional_cost_aura_in_play(state: &GameState) -> bool {
    todo!("port engine/src/legal.ts:746 optionalCostAuraInPlay")
}

/// R832.1.c (2026-10-09) — every answer to a card's [Show Off]: not showing
/// off, which "you may" always leaves open and which is the only answer for a
/// card without the keyword, or each thing it could show (`showOffChoices`).
/// Two cards of one name in hand reveal the same thing, so the first stands
/// for both; objects on the board are each their own answer, since two units
/// of one name need not have the same Might.
///
/// TypeScript: `engine/src/legal.ts:763` (`showOffAnswers`).
pub(crate) fn show_off_answers(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<ShowOffAnswersResult> {
    todo!("port engine/src/legal.ts:763 showOffAnswers")
}

/// Every way an activated ability could answer its own choosing costs. The same
/// shape as `costChoiceTuples`, over the ability's printed cost list rather than
/// over the ordered costs a *play* assembles from four rules.
///
/// TypeScript: `engine/src/legal.ts:789` (`abilityCostChoiceTuples`).
pub(crate) fn ability_cost_choice_tuples(state: &GameState, player_id: &PlayerId, source_id: &str, ability: &ActivatedAbility) -> Vec<Vec<Vec<String>>> {
    todo!("port engine/src/legal.ts:789 abilityCostChoiceTuples")
}

/// The tuples an *activated* ability's chosen arm could take. Separate from
/// `targetTuples`, which reads a card's first ability off the printed card: an
/// ability being offered here is already in hand, mode and all.
///
/// TypeScript: `engine/src/legal.ts:814` (`abilityTargetTuples`).
pub(crate) fn ability_target_tuples(state: &GameState, player_id: &PlayerId, source_id: &str, ability: &ActivatedAbility, mode: i64) -> Vec<Vec<String>> {
    todo!("port engine/src/legal.ts:814 abilityTargetTuples")
}
