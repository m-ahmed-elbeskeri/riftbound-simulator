//! Port of `engine/src/legal.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! The order of every list here is semantic: a seeded agent picks a move by
//! its index (port/DETERMINISM.md section 3), so candidates are built with the
//! same nested loops, in the same order, as the TypeScript.

use crate::prelude::*;

use crate::abilities::{mode_arm, mode_of};
use crate::actions::{adds_resources, apply_action_now, mode_count_of};
use crate::costing::{
    additional_costs_of, choice_pool_for, choosing_costs_of, discount_choice_reaches, flow_costs_of, legend_spell_cost, non_resource_costs_of, optional_discount_reaches,
    pays_any_amount_of_power, repeat_costs_of,
};
use crate::decisions::legal_targets;
use crate::hidden::{alternative_hide_cost, every_facedown, narrow_to_hidden_battlefield};
use crate::layers::{abilities_of, controller_of, has_keyword, is_unit, might_of};
use crate::mighty::with_might_seen;
use crate::show_off::show_off_choices;
use crate::state::{legend_exhausted, legends_in, player_key, seat_ref};
use crate::zones::{hidden_battlefield_of, play_zones_for};

use crate::decisions::NO_TARGET;

use crate::tasks::MULLIGAN_MAX;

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
    let candidates = offers(state, player_id, true);
    if candidates.is_empty() {
        return candidates;
    }
    let _probing = crate::tasks::Probing::start();
    // What `applyAction` does before and after these never refuses: it notes the
    // board once for all of them, and lapsing a grant only changes the state.
    let noted: GameState;
    let before: &GameState = if state.might_seen.is_some() {
        state
    } else {
        noted = with_might_seen(state);
        &noted
    };
    candidates.into_iter().filter(|action| matches!(apply_action_now(before, action), ActionResult::Ok(_))).collect()
}

/// Every location a permanent could be asked to go to.
///
/// TypeScript: `engine/src/legal.ts:47` (`locations`).
pub(crate) fn locations(state: &GameState, player_id: &PlayerId) -> Vec<Location> {
    let mut out = vec![Location::Base { player: *player_id }];
    out.extend(state.battlefield_order.iter().map(|id| Location::Battlefield { id: id.clone() }));
    out
}

/// Ids a spell might be asked to target: everything on the board or the chain.
///
/// TypeScript: `engine/src/legal.ts:57` (`targetable`). Unused there too.
#[allow(dead_code)]
pub(crate) fn targetable(state: &GameState) -> Vec<Str> {
    let mut out: Vec<Str> = state.permanents.keys().cloned().collect();
    out.extend(state.chain.iter().map(|item| match item {
        ChainItem::Spell { card_id, .. } => card_id.clone(),
        ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => source_id.clone(),
    }));
    out
}

/// `modeOf`'s argument for an activated or triggered ability; `None` for any
/// other kind.
fn mode_input(ability: &Ability) -> Option<ModeOfAbility> {
    match ability {
        Ability::Activated { effect, targeting, modes, .. } | Ability::Triggered { effect, targeting, modes, .. } => {
            Some(ModeOfAbility { effect: (**effect).clone(), targeting: targeting.clone(), modes: modes.clone() })
        }
        _ => None,
    }
}

/// The filters a card's own rules text names, if any (R355.5). Read off the
/// printed card, because it is still in hand.
///
/// TypeScript: `engine/src/legal.ts:70` (`filtersOf`).
pub(crate) fn filters_of(state: &GameState, card_id: &str, mode: Option<i64>) -> Vec<TargetFilter> {
    let Some(card) = state.cards.get(card_id) else { return Vec::new() };
    let Some(ability) = card.abilities.iter().find_map(mode_input) else { return Vec::new() };
    mode_of(&ability, Some(mode.unwrap_or(0))).targeting.map(|targeting| targeting.filters).unwrap_or_default()
}

/// Whether a candidate target may extend `prefix`: declining is not an object,
/// so it may answer two positions; nor is a separate instruction's own choice
/// bound by an earlier one.
fn extends(id: &str, filter: &TargetFilter, prefix: &[Str]) -> bool {
    id == NO_TARGET || filter.again.is_some() || !prefix.iter().any(|each| each == id)
}

/// `[...prefix, id]`.
fn appended(prefix: &[Str], id: Str) -> Vec<Str> {
    let mut out = prefix.to_vec();
    out.push(id);
    out
}

/// Every tuple of targets a card could legally be pointed at: one choice per
/// filter, in the order the card names them, never reusing an object. A spell
/// that names two things has to be offered as a pair — offering each half alone
/// would mean it never appeared at all.
///
/// TypeScript: `engine/src/legal.ts:89` (`targetTuples`).
pub(crate) fn target_tuples(state: &GameState, player_id: &PlayerId, card_id: &str, mode: Option<i64>, zone: Option<&PlayZone>) -> Vec<Vec<Str>> {
    let filters = filters_of(state, card_id, Some(mode.unwrap_or(0)));
    if filters.is_empty() {
        return vec![Vec::new()];
    }

    // Icathian Rain — the same choice six times over is n^6 answers.
    if filters.len() > 2 && filters[1..].iter().all(|filter| filter.again.is_some()) {
        let legal = legal_targets(state, player_id, &filters[0], Some(card_id), None, None, None, None);
        let hidden_at = zone.and_then(hidden_battlefield_of);
        let units = narrow_to_hidden_battlefield(state, &legal, hidden_at.as_deref(), false);
        return spread_tuples(state, player_id, &units, filters.len());
    }

    let mut tuples: Vec<Vec<Str>> = vec![Vec::new()];
    for filter in &filters {
        // R811.1.d.2 — played from facedown, each filter chooses at the
        // battlefield it was played from, as `playSpell` will insist.
        // Relative filters (Switcheroo's "at the same battlefield") are judged
        // against each prefix, so the list is worked out per prefix.
        let mut next: Vec<Vec<Str>> = Vec::new();
        for prefix in &tuples {
            let legal = legal_targets(state, player_id, filter, Some(card_id), None, None, None, Some(prefix));
            let hidden_at = zone.and_then(hidden_battlefield_of);
            for id in narrow_to_hidden_battlefield(state, &legal, hidden_at.as_deref(), false) {
                if extends(&id, filter, prefix) {
                    next.push(appended(prefix, id));
                }
            }
        }
        tuples = next;
        if tuples.is_empty() {
            break;
        }
    }
    tuples
}

/// How many ways of spreading a repeated choice over enemy units are offered.
const SPREAD_TUPLE_MAX: usize = 64;

/// Icathian Rain's offered answers. The order of the choices changes nothing, so
/// only how many fall on each unit is enumerated: first every even split over
/// each set of enemy units, fewest units first, then the uneven splits while
/// under the bound, then every friendly unit taking all of them. Like a repeated
/// spell's bound (`REPEAT_TUPLE_MAX`), this keeps the card discoverable without
/// listing every answer; `applyAction` accepts any legal combination.
///
/// TypeScript: `engine/src/legal.ts` (`spreadTuples`).
fn spread_tuples(state: &GameState, player_id: &PlayerId, units: &[Str], choices: usize) -> Vec<Vec<Str>> {
    let foes: Vec<&Str> = units.iter().filter(|id| controller_of(state, id) != *player_id).collect();
    let friends: Vec<&Str> = units.iter().filter(|id| controller_of(state, id) == *player_id).collect();
    fn sets<'a>(foes: &[&'a Str], size: usize, start: usize, picked: &mut Vec<&'a Str>, out: &mut Vec<Vec<&'a Str>>) {
        if picked.len() == size {
            out.push(picked.clone());
            return;
        }
        for index in start..foes.len() {
            picked.push(foes[index]);
            sets(foes, size, index + 1, picked, out);
            picked.pop();
        }
    }
    fn shares(parts: usize, total: usize) -> Vec<Vec<usize>> {
        if parts == 1 {
            return vec![vec![total]];
        }
        let mut out = Vec::new();
        for first in 1..=(total - parts + 1) {
            for rest in shares(parts - 1, total - first) {
                let mut share = vec![first];
                share.extend(rest);
                out.push(share);
            }
        }
        out
    }
    let widest = choices.min(foes.len());
    let mut offered: Vec<Vec<Str>> = Vec::new();
    let offer = |tuple: Vec<Str>, offered: &mut Vec<Vec<Str>>| {
        if offered.len() < SPREAD_TUPLE_MAX && !offered.contains(&tuple) {
            offered.push(tuple);
        }
    };
    // Even splits: the earlier units take any remainder.
    for size in 1..=widest {
        let mut all = Vec::new();
        sets(&foes, size, 0, &mut Vec::new(), &mut all);
        for set in all {
            let mut tuple: Vec<Str> = Vec::new();
            for (index, id) in set.iter().enumerate() {
                let count = choices / size + if index < choices % size { 1 } else { 0 };
                tuple.extend(std::iter::repeat_n((*id).clone(), count));
            }
            offer(tuple, &mut offered);
        }
    }
    // Uneven splits, with `choices` shared out over the set in every way.
    for size in 2..=widest {
        if offered.len() >= SPREAD_TUPLE_MAX {
            break;
        }
        let mut all = Vec::new();
        sets(&foes, size, 0, &mut Vec::new(), &mut all);
        for set in all {
            for share in shares(size, choices) {
                let mut tuple: Vec<Str> = Vec::new();
                for (index, id) in set.iter().enumerate() {
                    tuple.extend(std::iter::repeat_n((*id).clone(), share[index]));
                }
                offer(tuple, &mut offered);
            }
        }
    }
    for id in friends {
        offered.push(std::iter::repeat_n(id.clone(), choices).collect());
    }
    offered
}

/// How many target tuples a repeated spell will have its executions enumerated
/// independently for. R820.2.a lets each execution choose freely, so k
/// executions over n tuples is n^k answers. Past the bound every execution is
/// offered the same choice as the first, which keeps the *spell* discoverable
/// even where the full space of choices is not. Nothing stops `applyAction`
/// accepting any legal combination the UI builds.
const REPEAT_TUPLE_MAX: usize = 64;

/// Every combination of arms a play could take. `count` of 0 means the card is
/// not modal, which still has exactly one way to be played.
///
/// TypeScript: `engine/src/legal.ts:144` (`modeChoices`).
pub(crate) fn mode_choices(count: i64, executions: i64) -> Vec<Vec<i64>> {
    if count == 0 {
        return vec![vec![0; executions.max(0) as usize]];
    }
    let mut out: Vec<Vec<i64>> = vec![Vec::new()];
    for _run in 0..executions {
        let mut next: Vec<Vec<i64>> = Vec::new();
        for prefix in &out {
            for mode in 0..count.max(0) {
                let mut each = prefix.clone();
                each.push(mode);
                next.push(each);
            }
        }
        out = next;
    }
    out
}

/// R820.2 — with [Repeat] paid, the choices for every execution are made as the
/// spell is played, so one action carries them all: one tuple per execution,
/// laid end to end. The tuples are per *mode*, because two arms of the same
/// card can want different things.
///
/// TypeScript: `engine/src/legal.ts:161` (`repeatedTargetTuples`).
pub(crate) fn repeated_target_tuples(state: &GameState, player_id: &PlayerId, card_id: &str, modes: &[i64], zone: Option<&PlayZone>) -> Vec<Vec<Str>> {
    let per_run: Vec<Vec<Vec<Str>>> = modes.iter().map(|mode| target_tuples(state, player_id, card_id, Some(*mode), zone)).collect();
    let first: Vec<Vec<Str>> = per_run.first().cloned().unwrap_or_else(|| vec![Vec::new()]);
    if per_run.len() <= 1 {
        return first;
    }

    let total = per_run.iter().fold(1usize, |product, each| product.saturating_mul(each.len()));
    if total > REPEAT_TUPLE_MAX {
        // Past the bound every execution repeats the first one's choice, which
        // only works when the arms want the same things; otherwise the first
        // tuple alone is offered and the rest is left to the UI.
        if per_run.iter().all(|each| each.len() == first.len()) {
            return first.iter().map(|tuple| (0..per_run.len()).flat_map(|_| tuple.iter().cloned()).collect()).collect();
        }
        return vec![per_run.iter().flat_map(|each| each.first().cloned().unwrap_or_default()).collect()];
    }

    let mut out = first;
    for next in &per_run[1..] {
        let mut grown: Vec<Vec<Str>> = Vec::new();
        for prefix in &out {
            for tuple in next {
                let mut each = prefix.clone();
                each.extend(tuple.iter().cloned());
                grown.push(each);
            }
        }
        out = grown;
    }
    out
}

/// Every subset of `ids` up to `max` in size, including the empty one.
///
/// TypeScript: `engine/src/legal.ts:194` (`subsets`), generic there too. It
/// finds where a subset's last member sits with `indexOf`, so a duplicate in
/// `ids` behaves as its first copy; ported literally.
pub(crate) fn subsets<T: Clone + PartialEq>(ids: &[T], max: i64) -> Vec<Vec<T>> {
    let mut out: Vec<Vec<T>> = vec![Vec::new()];
    let mut size: i64 = 1;
    while size <= max {
        let previous: Vec<Vec<T>> = out.iter().filter(|s| s.len() as i64 == size - 1).cloned().collect();
        for base in &previous {
            let from = match base.last() {
                None => 0,
                Some(last) => ids.iter().position(|id| id == last).map_or(0, |at| at + 1),
            };
            for id in ids.iter().skip(from) {
                let mut each = base.clone();
                each.push(id.clone());
                out.push(each);
            }
        }
        size += 1;
    }
    out
}

/// How long a list this will enumerate every ordering of. A prompt answered
/// with a whole order has n! answers, so it needs a bound; past it the only
/// candidate offered is the order the prompt already lists them in. The UI
/// never relies on this — it stages clicks and sends the order the player
/// built — so the bound only limits what the CLI and the tests can discover.
const ORDER_ENUMERATION_MAX: usize = 4;

/// Every ordering of `ids`, or just `ids` itself once that gets too long.
///
/// TypeScript: `engine/src/legal.ts:218` (`orderings`).
pub(crate) fn orderings(ids: &[Str]) -> Vec<Vec<Str>> {
    if ids.len() > ORDER_ENUMERATION_MAX {
        return vec![ids.to_vec()];
    }
    if ids.len() <= 1 {
        return vec![ids.to_vec()];
    }
    let mut out: Vec<Vec<Str>> = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        let mut rest: Vec<Str> = ids[..i].to_vec();
        rest.extend(ids[i + 1..].iter().cloned());
        for tail in orderings(&rest) {
            let mut each = vec![id.clone()];
            each.extend(tail);
            out.push(each);
        }
    }
    out
}

/// How many answers one choosing cost is enumerated with. "Kill any number of
/// friendly units" has 2^n of them, and each one multiplies every other choice
/// on the play, so a wide board needs a bound. The UI never relies on this — it
/// stages the clicks and sends what the player built — so this only limits what
/// the CLI and the tests can discover.
const COST_CHOICE_MAX: usize = 32;

/// The answers to one choosing cost over its pool: any number of it (R355.8,
/// none included), or exactly the stated count; cut to `COST_CHOICE_MAX` after
/// enumeration, so the order decides which answers exist.
fn cost_answers(pool: &[Str], count: &AbilityCostChosenCount) -> Vec<Vec<Str>> {
    let mut answers = match count {
        AbilityCostChosenCount::Literal(AbilityCostChosenCountLiteral::Any) => subsets(pool, pool.len() as i64),
        AbilityCostChosenCount::Number(n) => subsets(pool, *n).into_iter().filter(|each| each.len() as i64 == *n).collect(),
    };
    answers.truncate(COST_CHOICE_MAX);
    answers
}

/// `out.flatMap((prefix) => answers.map((answer) => [...prefix, answer]))`.
fn extend_tuples(out: &[Vec<Vec<Str>>], answers: &[Vec<Str>]) -> Vec<Vec<Vec<Str>>> {
    let mut next: Vec<Vec<Vec<Str>>> = Vec::new();
    for prefix in out {
        for answer in answers {
            let mut each = prefix.clone();
            each.push(answer.clone());
            next.push(each);
        }
    }
    next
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
/// The options are `choosingCostsOf`'s own: the TypeScript declares a narrower
/// type but `candidates` spreads `payLegend` into it, and it reaches
/// `choosingCostsOf` (port/PORT-LOG.md, play).
///
/// TypeScript: `engine/src/legal.ts:248` (`costChoiceTuples`).
pub(crate) fn cost_choice_tuples(state: &GameState, player_id: &PlayerId, card_id: &str, options: &ChoosingCostsOfOptions) -> Vec<Vec<Vec<Str>>> {
    let costs = choosing_costs_of(state, player_id, card_id, Some(options));
    if costs.is_empty() {
        return vec![Vec::new()];
    }

    let mut out: Vec<Vec<Vec<Str>>> = vec![Vec::new()];
    for cost in &costs {
        let pool = choice_pool_for(state, player_id, cost, card_id);
        // R355.8 — "any number" includes none, so the empty subset is an answer;
        // a stated count admits only the subsets of exactly that size.
        let answers = cost_answers(&pool, &cost.count);
        out = extend_tuples(&out, &answers);
    }
    out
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
    let Some(pending) = &state.pending else { return Vec::new() };
    let fundable = match &pending.prompt {
        DecisionPrompt::ConfirmOptional { .. }
        | DecisionPrompt::ChooseTargets { .. }
        | DecisionPrompt::ChooseMode { .. }
        | DecisionPrompt::ChooseCost { .. }
        | DecisionPrompt::PayOrDecline { .. } => true,
        DecisionPrompt::ChooseFromRevealed { may_fund, .. } | DecisionPrompt::ChooseOne { may_fund, .. } => may_fund.is_some(),
        _ => false,
    };
    if !fundable {
        return Vec::new();
    }
    let player = seat_ref(state, player_id);
    let mut sources: Vec<Str> = player.runes.to_vec();
    sources.extend(
        state
            .permanents
            .values()
            .filter(|permanent| controller_of(state, &permanent.card_id) == *player_id)
            .map(|permanent| permanent.card_id.clone()),
    );
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    sources.extend(legends_in(player));
    let mut out: Vec<Action> = Vec::new();
    for source_id in &sources {
        for (ability_index, ability) in abilities_of(state, source_id).iter().enumerate() {
            if !matches!(ability, Ability::Activated { .. }) || !adds_resources(state, source_id, ability_index as i64) {
                continue;
            }
            out.push(Action::ActivateAbility {
                targets: None,
                mode: None,
                player_id: *player_id,
                source_id: source_id.clone(),
                ability_index: ability_index as i64,
                cost_choices: None,
                exhaust_legend: None,
            });
        }
    }
    out
}

/// TypeScript: `engine/src/legal.ts:313` (`candidates`).
pub fn candidates(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    offers(state, player_id, false)
}

/// `candidates` without what `applyAction` refuses on sight, in the same order.
/// Everything left out would be refused for a reason other than its cost, so a
/// caller that tells "not now" from "can't afford it" (`sim/moves.ts`) sees no
/// difference but the time.
pub fn plausible_candidates(state: &GameState, player_id: &PlayerId) -> Vec<Action> {
    offers(state, player_id, true)
}

/// `candidates`. With `only_plausible`, for `legalActions`, it leaves out what
/// `applyAction` refuses on sight whatever else the action says: a spell played
/// as a unit, a move outside the Main Phase. Each test below repeats the first
/// checks of the function that would refuse, and everything those checks stand
/// in front of is skipped too, so what is left keeps its order.
fn offers(state: &GameState, player_id: &PlayerId, only_plausible: bool) -> Vec<Action> {
    // R320.1 — while a decision is outstanding, answering it is the only move,
    // apart from adding the resources it may be paid with.
    if let Some(pending) = &state.pending {
        if pending.player == *player_id {
            let mut out = answers_to(state, player_id, only_plausible);
            out.extend(funding_actions(state, player_id));
            return out;
        }
    }
    answers_to(state, player_id, only_plausible)
}

/// `{ type: "decide", playerId, targets }`.
fn decide(player_id: &PlayerId, targets: Vec<Str>) -> Action {
    Action::Decide { player_id: *player_id, targets: Some(targets), perform: None }
}

/// TypeScript: `engine/src/legal.ts:322` (`answersTo`).
pub(crate) fn answers_to(state: &GameState, player_id: &PlayerId, only_plausible: bool) -> Vec<Action> {
    if let Some(pending) = &state.pending {
        if pending.player != *player_id {
            return Vec::new();
        }
        let answer = |targets: Vec<Str>| decide(player_id, targets);

        return match &pending.prompt {
            DecisionPrompt::ConfirmOptional { .. } => vec![
                Action::Decide { player_id: *player_id, targets: None, perform: Some(true) },
                Action::Decide { player_id: *player_id, targets: None, perform: Some(false) },
            ],
            // Bounded by R117.1's "up to two", so this stays small.
            DecisionPrompt::Mulligan { max, legal } => subsets(legal, (*max).min(MULLIGAN_MAX)).into_iter().map(answer).collect(),
            // Only single-target abilities exist so far; a wider count would need
            // combinations here the way the mulligan does.
            DecisionPrompt::ChooseTargets { legal, .. } => legal.iter().map(|id| answer(vec![id.clone()])).collect(),
            // R372/R436.1.a — answered with the whole list in the order it should
            // apply, so a single id is never a legal answer. Enumerating one id at a
            // time offered nothing `applyAction` would accept, which left the CLI
            // with no move at all once two damage replacements met on one unit.
            DecisionPrompt::OrderDamage { legal, .. } | DecisionPrompt::OrderPredicted { legal } => {
                orderings(legal).into_iter().map(answer).collect()
            }
            // Fox-Fire — every set of the offered units within the Might total.
            DecisionPrompt::ChooseUnitsWithin { legal, max_might } => subsets(legal, legal.len() as i64)
                .into_iter()
                .filter(|targets| targets.iter().map(|id| might_of(state, id)).sum::<i64>() <= *max_might)
                .map(answer)
                .collect(),
            // R436.1 — "Recycle any number", so every subset is an answer and the
            // empty one means "keep them all". Hard Bargain's pay-or-decline is the
            // same two-answer shape: the spell, or nothing.
            DecisionPrompt::Predict { legal } | DecisionPrompt::PayOrDecline { legal, .. } => {
                subsets(legal, legal.len() as i64).into_iter().map(answer).collect()
            }
            // A mode index rather than a card, but the same shape of answer.
            DecisionPrompt::ChooseMode { legal, .. } => legal.iter().map(|mode| answer(vec![mode.to_string().into()])).collect(),
            // "Discard 2", "keep 2" — an answer names exactly that many (R422.1.a).
            DecisionPrompt::ChooseFromRevealed { legal, keep, .. } => {
                if *keep > 1 {
                    subsets(legal, *keep).into_iter().filter(|targets| targets.len() as i64 == *keep).map(answer).collect()
                } else {
                    legal.iter().map(|id| answer(vec![id.clone()])).collect()
                }
            }
            // R383.3.b — what pays a trigger's choosing cost: exactly `count` of
            // the pool, or any number of it (R355.13). Bounded like every other
            // cost choice.
            DecisionPrompt::ChooseCost { legal, count, .. } => cost_answers(legal, count).into_iter().map(answer).collect(),
            // Ki Barrier — a unit behind a prevention may be assigned lethal, or
            // lethal and the extra that gets through it (`perform`).
            DecisionPrompt::AssignCombatDamage { legal, extra, .. } => {
                let mut out: Vec<Action> = Vec::new();
                for id in legal {
                    out.push(answer(vec![id.clone()]));
                    if extra.as_ref().is_some_and(|extra| extra.contains_key(id)) {
                        out.push(Action::Decide { player_id: *player_id, targets: Some(vec![id.clone()]), perform: Some(true) });
                    }
                }
                out
            }
            DecisionPrompt::ChooseOne { legal, .. }
            | DecisionPrompt::OrderReplacements { legal, .. }
            | DecisionPrompt::ChooseStagedBattlefield { legal } => legal.iter().map(|id| answer(vec![id.clone()])).collect(),
            DecisionPrompt::ChooseOpponent { legal } => legal.iter().map(|id| answer(vec![player_key(id).into()])).collect(),
        };
    }

    let player = seat_ref(state, player_id);
    let mut out: Vec<Action> = vec![
        Action::PassPriority { player_id: *player_id },
        Action::PassFocus { player_id: *player_id },
        Action::EndTurn { player_id: *player_id },
        // R650 — "A player may concede at any time", so it is always legal and
        // belongs here rather than being a rule the UI knows on its own. A caller
        // that does not want it offered filters it out; the engine does not
        // decide that anyone would rather keep playing.
        Action::Concede { player_id: *player_id },
    ];

    // R108.3.d — the Chosen Champion is playable from its zone alongside the hand.
    let mut held: Vec<Str> = player.hand.to_vec();
    if let Some(champion) = &player.champion {
        held.push(champion.clone());
    }
    // R811.1.b — and a card facedown at a battlefield is playable from there.
    // R829.1.b — and a spell in the trash with [Flow] is playable from there,
    // as is one a granted permission reaches (Fizz, Trickster). Asking
    // `playZonesFor` rather than `flowCostsOf` is what catches the second: the
    // permission is on the player, not the card, and was never offered.
    let mut playable: Vec<Str> = held.clone();
    // Every card of a zone, a second one hidden beside the first included
    // (Bushwhack Trap, R107.3.b.1, 2026-10-09).
    playable.extend(every_facedown(state).into_iter().filter(|entry| entry.controller == *player_id).map(|entry| entry.card_id));
    playable.extend(
        player
            .trash
            .iter()
            .filter(|card_id| {
                !flow_costs_of(state, card_id, Some(player_id)).is_empty() || !play_zones_for(state, player_id, card_id).is_empty()
            })
            .cloned(),
    );
    // Void Burrower — a banished card a permission reaches.
    playable.extend(player.banished.iter().filter(|card_id| !play_zones_for(state, player_id, card_id).is_empty()).cloned());

    // R421 — Hide, offered for every held card against every battlefield. The
    // prerequisites are left to `applyAction`, like everything else here.
    // Swift Scout's "[1] instead of [A]" is a second way to pay, so it is a
    // second offer — made only to a player whose Legend prints it.
    let alternative = alternative_hide_cost(state, player_id).is_some();
    for card_id in &held {
        // `hide`: R811.1.a's keyword is its first check of a known card.
        if only_plausible && state.cards.contains_key(card_id.as_str()) && !has_keyword(state, card_id, Keyword::Hidden) {
            continue;
        }
        for battlefield_id in &state.battlefield_order {
            out.push(Action::Hide {
                player_id: *player_id,
                card_id: card_id.clone(),
                battlefield_id: battlefield_id.clone(),
                alternative_cost: None,
            });
            if alternative {
                out.push(Action::Hide {
                    player_id: *player_id,
                    card_id: card_id.clone(),
                    battlefield_id: battlefield_id.clone(),
                    alternative_cost: Some(True),
                });
            }
        }
    }

    // R355.1.a — paying an optional additional cost is a choice made while
    // playing, so each play is offered both ways and `applyAction` prices them.
    let optional_auras = optional_cost_aura_in_play(state);
    // Ezreal, Prodigy: whether any "[1] or [A] less" is on the board at all, asked once.
    let either_discount = state.permanents.keys().chain(state.battlefield_order.iter()).any(|id| {
        state.cards.get(id.as_str()).is_some_and(|card| {
            card.abilities.iter().any(|a| matches!(a, Ability::OptionalCostDiscount { energy, any_power, .. } if *energy > 0 && *any_power > 0))
        })
    });
    for card_id in &playable {
        // R832.1.c — [Show Off] is one more choice made as the card is played:
        // every play is offered without it and once for each thing it could show.
        let shows = show_off_answers(state, player_id, card_id);
        // Orianna, Mechanical Marvel — "you may pay [1][A] less": where such a
        // discount reaches the card, each play is offered once more passing it
        // up (R355.1), asked once per destination.
        let mut declines: IndexMap<Str, bool> = IndexMap::default();
        let mut declinable = |destination: &Location| -> bool {
            if !optional_auras {
                return false;
            }
            let key = match destination {
                Location::Base { .. } => "base".into(),
                Location::Battlefield { id } => id.clone(),
            };
            if let Some(known) = declines.get(&key) {
                return *known;
            }
            let known = optional_discount_reaches(state, player_id, card_id, Some(destination));
            declines.insert(key, known);
            known
        };
        // What refuses a whole kind of play on sight: `playSpell` and
        // `playUnitFromHand` check the card's type first, and each refuses an
        // optional cost the card does not have (R355.1.a).
        let card_type = state.cards.get(card_id.as_str()).map(|card| card.r#type);
        let plausibly_unit = !only_plausible || matches!(card_type, Some(CardType::Unit | CardType::Gear));
        let plausibly_spell = !only_plausible || card_type == Some(CardType::Spell);
        let plausibly_optional = !only_plausible || additional_costs_of(state, card_id).iter().any(|extra| extra.optional);
        for pay_optional in [false, true] {
            if pay_optional && !plausibly_optional {
                continue;
            }
            // Jayce, Man of Progress — a granted second way to play it from hand is
            // a second play (`playFrom`); index 0 is the ordinary one.
            let unit_zones = if plausibly_unit { play_zones_for(state, player_id, card_id) } else { Vec::new() };
            for unit_from in 0..if plausibly_unit { unit_zones.len().max(1) } else { 0 } {
                let unit_zone = unit_zones.get(unit_from);
                let options = ChoosingCostsOfOptions { zone: unit_zone.cloned(), pay_optional: Some(pay_optional), pay_repeats: None, pay_legend: None };
                for cost_choices in cost_choice_tuples(state, player_id, card_id, &options) {
                    for destination in locations(state, player_id) {
                        for show in &shows {
                            let play = Action::PlayUnitFromHand {
                                player_id: *player_id,
                                card_id: card_id.clone(),
                                destination: Some(destination.clone()),
                                pay_optional: Some(pay_optional),
                                play_from: if unit_from > 0 { Some(unit_from as i64) } else { None },
                                cost_choices: Some(cost_choices.clone()),
                                show_off: show.show_off.clone(),
                                decline_discount: None,
                                discount_power: None,
                                exhaust_legend: None,
                            };
                            let decline = declinable(&destination);
                            if decline {
                                let mut declined = play.clone();
                                if let Action::PlayUnitFromHand { decline_discount, .. } = &mut declined {
                                    *decline_discount = Some(True);
                                }
                                out.push(play.clone());
                                out.push(declined);
                            } else {
                                out.push(play.clone());
                            }
                            // Ezreal, Prodigy — "[1] or [A] less": once more taking the [A].
                            if either_discount && discount_choice_reaches(state, player_id, card_id, pay_optional, &[]) {
                                let mut powered = play;
                                if let Action::PlayUnitFromHand { discount_power, .. } = &mut powered {
                                    *discount_power = Some(True);
                                }
                                out.push(powered);
                            }
                        }
                    }
                }
            }
            if !plausibly_spell {
                continue;
            }
            // R820.1.c.2 — each [Repeat] cost is paid or not on its own, so every
            // subset of them is a different play at a different price.
            let repeats: Vec<i64> = (0..repeat_costs_of(state, card_id, Some(player_id)).len() as i64).collect();
            // R829.1.c.3 — and a spell with several [Flow] costs is several plays.
            let zones = play_zones_for(state, player_id, card_id).len().max(1);
            // "Choose one —": every arm is a different play, and with [Repeat] every
            // *combination* of arms is (R820.2.a).
            let mode_count = mode_count_of(state, card_id);
            let printed: &[Ability] = state.cards.get(card_id.as_str()).map(|card| card.abilities.as_slice()).unwrap_or(&[]);
            let distinct_modes =
                printed.iter().any(|each| matches!(each, Ability::Activated { distinct_modes: Some(True), .. }));
            let legend_cost = legend_spell_cost(state, player_id, card_id).is_some();
            // Chronobreak — "pay any amount of Power": every amount up to the units
            // its player controls, past which more Power banishes nothing more.
            // `applyAction` accepts any amount the UI builds.
            let amounts: Vec<i64> = if pays_any_amount_of_power(state, card_id) {
                let units = state
                    .permanents
                    .values()
                    .filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == *player_id)
                    .count() as i64;
                (0..1 + units).collect()
            } else {
                vec![0]
            };
            // Encore — "Choose two": that many arms per execution, in printed order.
            let picks: i64 = match printed.iter().find(|each| matches!(each, Ability::Activated { .. })) {
                Some(Ability::Activated { choose_modes, .. }) => choose_modes.unwrap_or(1),
                _ => 1,
            };
            for play_from in 0..zones {
                for pay_repeats in subsets(&repeats, repeats.len() as i64) {
                    // Ezreal, Prodigy — "[1] or [A] less": where a cost this play pays
                    // has both, the play is offered once more taking the [A] (R355.1.a).
                    let power_choice = either_discount && discount_choice_reaches(state, player_id, card_id, pay_optional, &pay_repeats);
                    let executions = (1 + pay_repeats.len() as i64) * picks;
                    for modes in mode_choices(mode_count, executions) {
                        if picks > 1 && modes.iter().enumerate().any(|(i, m)| (i as i64) % picks > 0 && *m <= modes[i - 1]) {
                            continue;
                        }
                        // Curtain Call — "Choose one you haven't already chosen": a
                        // combination repeating an arm is never legal, and with three
                        // [Repeat]s there are hundreds of them to skip unpriced.
                        // The arms are then offered in printed order only: every ordering
                        // of four distinct arms is a separate play, which multiplied by
                        // their targets reached thousands. `applyAction` still accepts
                        // any order the UI builds (mechanic-survey.md).
                        if distinct_modes && modes.iter().enumerate().any(|(i, m)| i > 0 && *m <= modes[i - 1]) {
                            continue;
                        }
                        let spell_zone = play_zones_for(state, player_id, card_id).into_iter().nth(play_from);
                        // Starry-Eyed Songstress — the Legend's cost, paid or not (R355.1.a).
                        let legend_choices: &[bool] = if legend_cost { &[false, true] } else { &[false] };
                        for &pay_legend in legend_choices {
                            let options = ChoosingCostsOfOptions {
                                zone: spell_zone.clone(),
                                pay_optional: Some(pay_optional),
                                pay_repeats: Some(pay_repeats.clone()),
                                pay_legend: if pay_legend { Some(true) } else { None },
                            };
                            let cost_tuples = cost_choice_tuples(state, player_id, card_id, &options);
                            for chosen in repeated_target_tuples(state, player_id, card_id, &modes, spell_zone.as_ref()) {
                                for cost_choices in &cost_tuples {
                                    for show in &shows {
                                        for &pay_x in &amounts {
                                            let spell = Action::PlaySpell {
                                                player_id: *player_id,
                                                card_id: card_id.clone(),
                                                targets: Some(chosen.clone()),
                                                pay_optional: Some(pay_optional),
                                                pay_repeats: Some(pay_repeats.clone()),
                                                modes: if mode_count > 0 { Some(modes.clone()) } else { None },
                                                play_from: Some(play_from as i64),
                                                cost_choices: Some(cost_choices.clone()),
                                                show_off: show.show_off.clone(),
                                                pay_legend: if pay_legend { Some(true) } else { None },
                                                pay_x: if pay_x > 0 { Some(pay_x) } else { None },
                                                discount_power: None,
                                                exhaust_legend: None,
                                            };
                                            if power_choice {
                                                let mut powered = spell.clone();
                                                if let Action::PlaySpell { discount_power, .. } = &mut powered {
                                                    *discount_power = Some(True);
                                                }
                                                out.push(spell);
                                                out.push(powered);
                                            } else {
                                                out.push(spell);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Anything on the board, among this player's runes, or in their Legend Zone
    // may have an ability. The Legend is the one that is not a permanent —
    // R107.4.b makes its zone not a location — so walking `state.permanents`
    // alone walked straight past every Legend with an activated ability.
    let mut sources: Vec<Str> = state.permanents.keys().cloned().collect();
    sources.extend(player.runes.iter().cloned());
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    sources.extend(legends_in(player));
    // Black Market — a battlefield's own activated ability, which "each
    // player may use ... even if they don't control this battlefield"
    // (`ActivatedAbility.anyPlayer`); `activateAbility` says who may.
    sources.extend(
        state
            .battlefield_order
            .iter()
            .filter(|id| {
                state.cards.get(id.as_str()).is_some_and(|card| card.abilities.iter().any(|ability| matches!(ability, Ability::Activated { .. })))
            })
            .cloned(),
    );
    for source_id in &sources {
        // Read through the layers, not off the printed card: `activateAbility`
        // indexes `abilitiesOf`, so anything else here would disagree with it. It
        // did — a keyword that expands into an *activated* ability ([Empower]) was
        // playable but never offered, and a copied one indexed the wrong ability.
        let abilities = abilities_of(state, source_id);
        for (ability_index, ability) in abilities.iter().enumerate() {
            let Ability::Activated { costs, effect, modes, targeting, .. } = ability else { continue };
            let ability_index = ability_index as i64;
            // "Choose one —": one offer per arm, each with its own choices.
            let arms: i64 = modes.as_ref().map_or(1, |modes| modes.len() as i64);
            // R355.1 — an ability's choosing costs are answered as it is activated,
            // the same way a played card's are. Its costs are its own, so the list is
            // `ability.costs` rather than a play's assembled one.
            let cost_tuples = cost_list_choice_tuples(state, player_id, source_id, costs);
            for mode in 0..arms {
                let (_, arm_targeting) = mode_arm(effect, targeting.as_ref(), modes.as_deref(), mode);
                let filters: &[TargetFilter] = arm_targeting.map_or(&[], |t| t.filters.as_slice());
                let mode_field = if modes.is_some() { Some(mode) } else { None };
                if filters.is_empty() {
                    for cost_choices in &cost_tuples {
                        out.push(Action::ActivateAbility {
                            targets: None,
                            mode: mode_field,
                            player_id: *player_id,
                            source_id: source_id.clone(),
                            ability_index,
                            cost_choices: Some(cost_choices.clone()),
                            exhaust_legend: None,
                        });
                    }
                    continue;
                }
                for chosen in filter_target_tuples(state, player_id, source_id, filters) {
                    for cost_choices in &cost_tuples {
                        out.push(Action::ActivateAbility {
                            targets: Some(chosen.clone()),
                            mode: mode_field,
                            player_id: *player_id,
                            source_id: source_id.clone(),
                            ability_index,
                            cost_choices: Some(cost_choices.clone()),
                            exhaust_legend: None,
                        });
                    }
                }
            }
        }
    }

    // `standardMove`'s first four checks.
    let moves_refused = only_plausible && (state.turn.player != *player_id || state.turn.phase != Phase::Main || state.showdown.is_some() || !state.chain.is_empty());
    if !moves_refused {
        for card_id in state.permanents.keys() {
            for destination in locations(state, player_id) {
                out.push(Action::StandardMove { player_id: *player_id, card_id: card_id.clone(), destination, also_move: None });
            }
        }
    }

    with_legend_choices(state, player_id, out)
}

/// R355.10.g (2026-10-09) — "If a player controls multiple legends, they
/// choose one": a play or activation that pays "exhaust your legend" is
/// offered once for each ready legend (`exhaustLegend`), to a player with two
/// or more of them ready (Neeko, Blending In adds one). With one, nothing is
/// asked and the candidates are as they were.
///
/// TypeScript: `engine/src/legal.ts:705` (`withLegendChoices`).
pub(crate) fn with_legend_choices(state: &GameState, player_id: &PlayerId, actions: Vec<Action>) -> Vec<Action> {
    let ready: Vec<Str> = legends_in(seat_ref(state, player_id)).into_iter().filter(|id| !legend_exhausted(state, id)).collect();
    if ready.len() < 2 {
        return actions;
    }
    let mut out: Vec<Action> = Vec::new();
    for action in actions {
        if !pays_your_legend(state, player_id, &action) {
            out.push(action);
            continue;
        }
        for legend in &ready {
            let mut each = action.clone();
            match &mut each {
                Action::PlayUnitFromHand { exhaust_legend, .. }
                | Action::PlaySpell { exhaust_legend, .. }
                | Action::ActivateAbility { exhaust_legend, .. } => *exhaust_legend = Some(legend.clone()),
                // `paysYourLegend` is true only of the three above.
                _ => {}
            }
            out.push(each);
        }
    }
    out
}

/// Whether `action` pays an "exhaust your legend" that names no legend of its own.
///
/// TypeScript: `engine/src/legal.ts:714` (`paysYourLegend`).
pub(crate) fn pays_your_legend(state: &GameState, player_id: &PlayerId, action: &Action) -> bool {
    let open = |costs: &[AbilityCost]| costs.iter().any(|cost| matches!(cost, AbilityCost::ExhaustLegend { legend: None, .. }));
    match action {
        Action::PlayUnitFromHand { card_id, play_from, pay_optional, .. } => {
            let zone = js_at(&play_zones_for(state, player_id, card_id), play_from.unwrap_or(0));
            open(&non_resource_costs_of(
                state,
                player_id,
                card_id,
                Some(&NonResourceCostsOfOptions { zone, pay_optional: Some(*pay_optional == Some(true)), pay_repeats: None, pay_legend: None }),
            ))
        }
        Action::PlaySpell { card_id, play_from, pay_optional, pay_repeats, pay_legend, .. } => {
            let zone = js_at(&play_zones_for(state, player_id, card_id), play_from.unwrap_or(0));
            open(&non_resource_costs_of(
                state,
                player_id,
                card_id,
                Some(&NonResourceCostsOfOptions {
                    zone,
                    pay_optional: Some(*pay_optional == Some(true)),
                    pay_repeats: Some(pay_repeats.clone().unwrap_or_default()),
                    pay_legend: Some(*pay_legend == Some(true)),
                }),
            ))
        }
        Action::ActivateAbility { source_id, ability_index, .. } => {
            let abilities = abilities_of(state, source_id);
            match usize::try_from(*ability_index).ok().and_then(|at| abilities.get(at)) {
                Some(Ability::Activated { costs, .. }) => open(costs),
                _ => false,
            }
        }
        _ => false,
    }
}

/// `list[index]`, `undefined` for a negative or missing index.
fn js_at<T: Clone>(list: &[T], index: i64) -> Option<T> {
    usize::try_from(index).ok().and_then(|at| list.get(at)).cloned()
}

/// Orianna, Mechanical Marvel — whether any "you may pay less" cost aura
/// (`CostAuraAbility.optional`) is printed on a permanent, legend or
/// battlefield in play, the places `costAurasFor` sweeps. Asked once per
/// `candidates` call so a board without one pays nothing for the offer.
///
/// TypeScript: `engine/src/legal.ts:746` (`optionalCostAuraInPlay`).
pub(crate) fn optional_cost_aura_in_play(state: &GameState) -> bool {
    let mut sources: Vec<Str> = state.permanents.keys().cloned().collect();
    sources.extend(state.battlefield_order.iter().cloned());
    for id in &state.turn_order {
        if let Some(seat) = state.players.get(player_key(id)) {
            sources.extend(legends_in(seat));
        }
    }
    sources.iter().any(|id| {
        state.cards.get(id.as_str()).is_some_and(|card| {
            card.abilities.iter().any(|ability| matches!(ability, Ability::CostAura { optional: Some(True), .. }))
        })
    })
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
    let choices = show_off_choices(state, player_id, card_id);
    if choices.is_empty() {
        return vec![ShowOffAnswersResult { show_off: None }];
    }
    let hand = &seat_ref(state, player_id).hand;
    let mut revealed: indexmap::IndexSet<Str> = indexmap::IndexSet::new();
    let mut out = vec![ShowOffAnswersResult { show_off: None }];
    for id in choices {
        if hand.contains(&id) {
            let name = state.cards.get(&id).map(|card| card.name.clone()).unwrap_or_else(|| id.clone());
            if revealed.contains(&name) {
                continue;
            }
            revealed.insert(name);
        }
        out.push(ShowOffAnswersResult { show_off: Some(id) });
    }
    out
}

/// `Extract<AbilityCost, { kind: "chosen" }>`, as the generated struct the
/// costing functions take.
fn chosen_cost_of(cost: &AbilityCost) -> Option<TriggerCostPoolCost> {
    let AbilityCost::Chosen { does, from, from_trash, trash_type, or_trash_type, hand_type, count, reduce_play_cost, reduce_by_its_cost } = cost
    else {
        return None;
    };
    Some(TriggerCostPoolCost {
        kind: TriggerCostPoolCostKind::Chosen,
        does: *does,
        from: from.clone(),
        from_trash: *from_trash,
        trash_type: *trash_type,
        or_trash_type: *or_trash_type,
        hand_type: *hand_type,
        count: count.clone(),
        reduce_play_cost: reduce_play_cost.clone(),
        reduce_by_its_cost: *reduce_by_its_cost,
    })
}

/// Every way an activated ability could answer its own choosing costs. The same
/// shape as `costChoiceTuples`, over the ability's printed cost list rather than
/// over the ordered costs a *play* assembles from four rules.
///
/// TypeScript: `engine/src/legal.ts:789` (`abilityCostChoiceTuples`).
fn cost_list_choice_tuples(state: &GameState, player_id: &PlayerId, source_id: &str, costs: &[AbilityCost]) -> Vec<Vec<Vec<Str>>> {
    let mut out: Vec<Vec<Vec<Str>>> = vec![Vec::new()];
    for cost in costs {
        let Some(cost) = chosen_cost_of(cost) else { continue };
        let pool = choice_pool_for(state, player_id, &cost, source_id);
        let answers = cost_answers(&pool, &cost.count);
        out = extend_tuples(&out, &answers);
    }
    out
}

/// The tuples an *activated* ability's chosen arm could take. Separate from
/// `targetTuples`, which reads a card's first ability off the printed card: an
/// ability being offered here is already in hand, mode and all.
///
/// TypeScript: `engine/src/legal.ts:814` (`abilityTargetTuples`).
fn filter_target_tuples(state: &GameState, player_id: &PlayerId, source_id: &str, filters: &[TargetFilter]) -> Vec<Vec<Str>> {
    if filters.is_empty() {
        return vec![Vec::new()];
    }

    let mut tuples: Vec<Vec<Str>> = vec![Vec::new()];
    for filter in filters {
        let mut next: Vec<Vec<Str>> = Vec::new();
        for prefix in &tuples {
            for id in legal_targets(state, player_id, filter, Some(source_id), None, None, None, Some(prefix)) {
                if extends(&id, filter, prefix) {
                    next.push(appended(prefix, id));
                }
            }
        }
        tuples = next;
        if tuples.is_empty() {
            break;
        }
    }
    tuples
}

/// Checked against the TypeScript oracle: `tests/play/` holds the fixture,
/// its generator and the test (every file of the play part, not only this one).
#[cfg(test)]
#[path = "../tests/play/oracle.rs"]
mod oracle;
