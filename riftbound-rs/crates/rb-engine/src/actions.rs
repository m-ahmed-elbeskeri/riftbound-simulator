//! Port of `engine/src/actions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! `applyAction`, the entry point for every player action, and the action
//! handlers. Ported function by function in source order; the private helpers
//! at the bottom (`pid`, the chain-item conversions,
//! `js_number`) stand in for TypeScript language features or for generated
//! types that split one TypeScript type in two (`port/PORT-LOG.md`, actions).
#![allow(clippy::too_many_arguments)]

use std::collections::HashSet;

use serde::Serialize;

use crate::prelude::*;

use crate::abilities::{mode_arm, end_unit_gears_of, execute, gold_bonus, left_board_events, mode_of};
use crate::chain::{chain_exists, leave_chain, newest_item, source_location_of};
use crate::combat::kill_units;
use crate::concede::concede;
use crate::cost::{add_costs, add_energy as credit_energy, add_power as credit_power, add_universal_power as credit_universal_power, spend};
use crate::costing::{
    additional_costs_of, choice_pool_for, chosen_cost_reduction, consume_discount, discount_ability_cost, gear_ability_tally, legend_spell_cost,
    discount_choice_reaches, non_resource_costs_of, optional_discount_reaches, pays_any_amount_of_power, repeat_costs_of, timing_grants_for, total_cost_of,
};
use crate::decisions::legal_targets;
use crate::enter::enter_board;
use crate::events::exhausted_together;
use crate::hidden::{at_hidden_battlefield, hide as run_hide, left_hidden_battlefield, narrow_to_hidden_battlefield};
use crate::layers::{chars, has_keyword, abilities_of, controller_of, is_unit, keywords_of, might_of, movement_restricted};
use crate::leave::{forget_departed, forget_objects};
use crate::mighty::with_might_seen;
use crate::play::{gear_play_locations, is_valid_play_location, next_unit_anywhere, played_with_reaction_timing};
use crate::restrictions::cannot_play;
use crate::show_off::{show_off_choices, snapshot_shown_off};
use crate::showdown::{closed_to_outsiders, pass_focus as run_pass_focus};
use crate::state::{seat_ref, 
    legend_empowered, legend_exhausted, legend_seat, legends_in, next_in_turn_order, owner_of, played_by, same_location, seat_of, with_legend_status,
};
use crate::tasks::{
    apply_combat_assignment, apply_damage_order, apply_mulligan, apply_replacement_order, apply_resume_answer, apply_staged_showdown, enqueue, enqueue_next,
    park, run_tasks,
};
use crate::trash::{banished_instead_of_trash, into_trash};
use crate::zones::{hidden_battlefield_of, leave_zone, play_zones_for};

use crate::decisions::NO_TARGET;

/// TypeScript: `engine/src/actions.ts:284` (`rejected`).
pub(crate) fn rejected(reason: &RejectionReason) -> ActionResult {
    ActionResult::Rejected(ActionResultRejected { ok: False, reason: *reason })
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
    let Some(shown) = shown else { return Vec::new() };
    let mut events = Vec::new();
    if shown.from == ShownOffFrom::Hand {
        events.push(GameEvent::CardRevealed { player_id: *player_id, card_id: shown.card_id.clone() });
    }
    events.push(GameEvent::ShowedOff {
        player_id: *player_id,
        card_id: card_id.into(),
        shown_id: shown.card_id.clone(),
        name: shown.name.clone(),
        from: shown.from,
    });
    events
}

/// R812.1.c — note a card as Finalized by this player on this turn.
///
/// TypeScript: `engine/src/actions.ts:305` (`recordFinalized`).
pub(crate) fn record_finalized(state: &GameState, player_id: &PlayerId, card_id: &str) -> IndexMap<Str, Vec<Str>> {
    let mut played = (*state.played_this_turn).clone();
    let mut mine = played_by(state, player_id);
    mine.push(card_id.into());
    played.insert(pid(player_id).into(), mine);
    played
}

/// R453 — a cleanup runs when a move (or any board change) completes. Triggered
/// abilities are then evaluated against everything that just happened, because
/// R383.2.c checks a trigger's condition after the inciting event is processed.
///
/// Triggers are collected inside the task driver now, between steps, because
/// R335 makes a pending chain item block the next step. All that is left here is
/// to surface any choice the newest chain item still owes.
///
/// TypeScript: `engine/src/actions.ts:326` (`afterTasks`).
pub(crate) fn after_tasks(current: GameState, events: Vec<GameEvent>) -> ActionResult {
    await_decisions(ok_result(current, events))
}

/// R347 — a play during a Showdown. Playing breaks R347.2.a's run of passes,
/// so the count starts again; and when the play opens the chain, R346 passes
/// Focus once that chain has resolved (see `passPriority`), unless it is an
/// Add ability (R346.1).
///
/// TypeScript: `engine/src/actions.ts:351` (`showdownPlay`).
pub(crate) fn showdown_play(before: &GameState, is_add: bool, result: ActionResult) -> ActionResult {
    let ActionResult::Ok(mut ok) = result else { return result };
    if before.showdown.is_none() {
        return ActionResult::Ok(ok);
    }
    let opened = before.chain.is_empty() && !ok.state.chain.is_empty() && !is_add;
    let Some(showdown) = &mut ok.state.showdown else { return ActionResult::Ok(ok) };
    showdown.consecutive_passes = 0;
    if opened {
        showdown.focus_pass_on_close = Some(True);
    }
    ActionResult::Ok(ok)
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
pub(crate) fn permanent_play_focus(before: &GameState, result: ActionResult) -> ActionResult {
    let ActionResult::Ok(mut ok) = result else { return result };
    let Some(before_showdown) = &before.showdown else { return ActionResult::Ok(ok) };
    if !before.chain.is_empty() {
        return ActionResult::Ok(ok);
    }
    let Some(showdown) = &ok.state.showdown else { return ActionResult::Ok(ok) };
    if showdown.battlefield_id != before_showdown.battlefield_id {
        return ActionResult::Ok(ok);
    }
    if !ok.state.chain.is_empty() {
        let showdown = ok.state.showdown.as_mut().expect("read above");
        showdown.focus_pass_on_close = Some(True);
        return ActionResult::Ok(ok);
    }
    let focus = next_in_turn_order(&ok.state, &showdown.focus);
    let showdown = ok.state.showdown.as_mut().expect("read above");
    showdown.focus = focus;
    showdown.consecutive_passes = 0;
    ActionResult::Ok(ok)
}

/// Hungry Wolf — "if you've chosen an enemy unit this turn". R355.5's choosing
/// by anything the player controls, a triggered ability's included; tallied on
/// `triggeredThisTurn` so it clears as the turn opens.
///
/// TypeScript: `engine/src/actions.ts:398` (`noteEnemyUnitChosen`).
pub(crate) fn note_enemy_unit_chosen(state: &GameState, player_id: &PlayerId, targets: &[Str], before: Option<&GameState>) -> GameState {
    let before = before.unwrap_or(state);
    let enemy_unit = targets
        .iter()
        .any(|id| is_unit(before, id) && before.permanents.contains_key(id) && controller_of(before, id) != *player_id);
    if !enemy_unit {
        return state.clone();
    }
    let key = format!("choseEnemyUnit:{}", pid(player_id));
    let mut next = state.clone();
    let count = state.triggered_this_turn.get(key.as_str()).copied().unwrap_or(0) + 1;
    next.triggered_this_turn.insert(key.into(), count);
    next
}

/// R355.5 — the targets a spell or ability was played with were *chosen*, and
/// two Legends watch that: Blade Dancer ("When you choose a friendly unit") and
/// Prodigal Explorer ("if you've chosen enemy units and/or gear twice this turn
/// with spells or unit abilities"), whose tally rides `triggeredThisTurn`.
/// Read off the state from before the play: a spell's source was in hand.
///
/// TypeScript: `engine/src/actions.ts:415` (`withChoices`).
pub(crate) fn with_choices(before: &GameState, player_id: &PlayerId, source_id: &str, targets: Option<&[Str]>, result: ActionResult) -> ActionResult {
    let ActionResult::Ok(ok) = result else { return result };
    let Some(targets) = targets else { return ActionResult::Ok(ok) };
    if targets.is_empty() {
        return ActionResult::Ok(ok);
    }
    let chosen: Vec<Str> = targets
        .iter()
        .filter(|id| ok.state.permanents.contains_key(*id) || before.permanents.contains_key(*id))
        .cloned()
        .collect();
    let events: Vec<GameEvent> = chosen
        .iter()
        .filter(|id| is_unit(before, id))
        .map(|card_id| GameEvent::UnitChosen { player_id: *player_id, card_id: card_id.clone(), source_id: source_id.into() })
        .collect();
    let source_type = before.cards.get(source_id).map(|card| card.r#type);
    let enemy = chosen.iter().any(|id| {
        let kind = before.cards.get(id).map(|card| card.r#type);
        (kind == Some(CardType::Unit) || kind == Some(CardType::Gear)) && before.permanents.contains_key(id) && controller_of(before, id) != *player_id
    });
    let mut state = note_enemy_unit_chosen(&ok.state, player_id, &chosen, Some(before));
    // "With spells or unit abilities": a unit gear's (Lady of Clockwork) ability
    // is a unit's.
    let unit_source = source_type == Some(CardType::Unit) || (before.permanents.contains_key(source_id) && is_unit(before, source_id));
    if enemy && (source_type == Some(CardType::Spell) || unit_source) {
        let key = format!("choseEnemies:{}", pid(player_id));
        let count = state.triggered_this_turn.get(key.as_str()).copied().unwrap_or(0) + 1;
        state.triggered_this_turn.insert(key.into(), count);
    }
    let mut all = ok.events;
    all.extend(events);
    ok_result(state, all)
}

/// Runs the cleanup R319 makes outstanding after an action, then lets the queue
/// carry on.
///
/// `scanned` says the events have already been through `collectTriggers` — true
/// for an action that drove the queue itself. Re-seeding those would collect the
/// same triggers a second time and put two copies on the chain.
///
/// TypeScript: `engine/src/actions.ts:443` (`thenCleanup`).
pub(crate) fn then_cleanup(result: ActionResult, __1: Option<&ThenCleanupN1>) -> ActionResult {
    let ActionResult::Ok(ok) = result else { return result };
    // A legality probe stops here: the action is already accepted (`tasks::Probing`).
    if crate::tasks::probing() {
        return ActionResult::Ok(ok);
    }
    let scanned = __1.and_then(|options| options.scanned).unwrap_or(false);
    let seed: &[GameEvent] = if scanned { &[] } else { &ok.events };
    let mut queued = ok.state;
    let waiting: Shared<Vec<Task>> = queued.tasks;
    queued.tasks = std::iter::once(Task::Cleanup { chosen: None }).chain(waiting.iter().cloned()).collect();
    let worked = crate::tasks::run_tasks_owned(queued, Some(seed));
    let mut events = ok.events;
    events.extend(worked.events);
    after_tasks(worked.state, events)
}

/// Records an answer a task was waiting on, then lets the queue carry on.
///
/// TypeScript: `engine/src/actions.ts:457` (`resumeTasks`).
pub(crate) fn resume_tasks(state: &GameState, card_id: &str, player_id: &PlayerId, with_extra: Option<bool>) -> ActionResult {
    let with_extra = with_extra.unwrap_or(false);
    let chosen = GameEvent::TargetsChosen { player_id: *player_id, targets: vec![card_id.into()] };
    let worked = run_tasks(&apply_combat_assignment(state, card_id, Some(with_extra)), Some(&[chosen.clone()]));
    let mut events = vec![chosen];
    events.extend(worked.events);
    after_tasks(worked.state, events)
}

/// R329.2 — a chain item stays Pending until its choices are made. Returns the
/// decision its controller still owes, if any, for the newest item on the chain.
///
/// TypeScript: `engine/src/actions.ts:476` (`nextDecision`).
pub(crate) fn next_decision(state: &GameState) -> Option<PendingDecision> {
    // R337.1 — "the controller of the *oldest* Pending Chain Item must complete
    // the steps of Playing that Pending Item", and R337.1.b: "Chain Items are
    // Finalized in the order they were appended to the Chain."
    //
    // This used to read the newest, which is the same item whenever a player
    // adds one by hand, because everything under it is already finalized. It is
    // *not* the same when several triggers arrive together — R383.3.d has one
    // player order them onto the chain at once — and the older ones were then
    // never asked for their targets at all. A unit played under Pit Rookie and
    // Pridestalker triggered both, and only the newer of the two got a choice.
    let position = state.chain.iter().position(owes_decision)?;
    let item = trigger_of(&state.chain[position])?;
    let chain_index = position as i64;
    let ability = &item.ability;

    // R383.3.a is decided before targets are chosen — declining removes the
    // item, so there is no point choosing targets for it first.
    if ability.optional == Some(true) && !item.optional_resolved.unwrap_or(false) {
        return Some(PendingDecision { player: item.controller, prompt: DecisionPrompt::ConfirmOptional { chain_index } });
    }

    // "Choose one —" comes before the targets, because which targets the ability
    // even wants depends on which arm was taken.
    if let (Some(modes), None) = (&ability.modes, item.mode) {
        // Aphelios, Exalted — "choose one that hasn't been chosen this turn".
        let all: Vec<i64> = (0..modes.len() as i64).collect();
        let untaken = |index: i64| -> bool {
            state.triggered_this_turn.get(format!("modeChosen:{}:{}", item.source_id, index).as_str()).copied().unwrap_or(0) == 0
        };
        // Riven, Broken Blade — the same sentence, held to the letter: only an
        // arm not yet taken this turn that can still be put on the chain. With
        // none, `awaitDecisions` takes the ability off the chain.
        if ability.modes_once_per_turn.is_some() {
            let legal = all.iter().copied().filter(|&index| untaken(index) && arm_can_be_taken(state, &item, index)).collect();
            return Some(PendingDecision { player: item.controller, prompt: DecisionPrompt::ChooseMode { chain_index, legal } });
        }
        let fresh: Vec<i64> = if ability.distinct_modes.is_some() { all.iter().copied().filter(|&index| untaken(index)).collect() } else { all.clone() };
        // Every arm already taken leaves nothing new to choose; the card is
        // then read as choosing among them all (mechanic-survey.md).
        let offered = if !fresh.is_empty() { fresh } else { all };
        // R383.3.b.1 — an arm with a cost of its own (`Mode.costs`) that
        // can't be paid could not be finalized, so it is no choice.
        let legal = offered
            .into_iter()
            .filter(|&index| {
                modes.get(index as usize).map_or(true, |mode| mode.costs.is_none()) || {
                    let mut arm = item.clone();
                    arm.mode = Some(index);
                    trigger_cost_payable(state, &arm)
                }
            })
            .collect();
        return Some(PendingDecision { player: item.controller, prompt: DecisionPrompt::ChooseMode { chain_index, legal } });
    }

    // R355.5 — one target at a time, in the order the card names them. Each has
    // its own filter, so "a friendly unit and an enemy unit" cannot be answered
    // by two friendly ones.
    let filters = mode_of(&triggered_mode_input(ability), Some(item.mode.unwrap_or(0))).targeting.map(|t| t.filters).unwrap_or_default();
    let index = item.targets.len();
    if let Some(filter) = filters.get(index) {
        return Some(PendingDecision {
            player: item.controller,
            prompt: DecisionPrompt::ChooseTargets {
                chain_index,
                index: index as i64,
                remaining: (filters.len() - index) as i64,
                legal: trigger_target_choices(state, &item, filter),
            },
        });
    }

    None
}

/// What a trigger's next target may be, given the targets it already has.
///
/// TypeScript: `engine/src/actions.ts:563` (`triggerTargetChoices`).
pub(crate) fn trigger_target_choices(state: &GameState, item: &TriggerTargetChoicesItem, filter: &TargetFilter) -> Vec<Str> {
    // `chainItemCardId` of a trigger is its `sourceId`.
    let source_id = &item.source_id;
    let legal = legal_targets(
        state,
        &item.controller,
        filter,
        Some(source_id),
        item.event_location.as_ref(),
        item.move_endpoints.as_deref(),
        item.event_subjects.as_deref(),
        Some(&item.targets),
    );
    // R811.1.d.3 — a hidden permanent's play effect chooses at the
    // battlefield it was played to, which R811.1.d.3.a reads off its source.
    narrow_to_hidden_battlefield(state, &legal, item.hidden_at.as_deref(), !state.permanents.contains_key(source_id.as_str()))
}

/// Whether an optional trigger is certain to come off the chain for want of a
/// target: it has a single way to be played (no "choose one"), and its first
/// target has no legal choice. R355.8 keeps it off the chain whatever the
/// answer, so the "you may" would decide nothing.
///
/// TypeScript: `engine/src/actions.ts:588` (`optionalTriggerHasNoTarget`).
pub(crate) fn optional_trigger_has_no_target(state: &GameState, item: &TriggerTargetChoicesItem) -> bool {
    if item.ability.modes.is_some() || !item.targets.is_empty() {
        return false;
    }
    let first = mode_of(&triggered_mode_input(&item.ability), Some(0)).targeting.and_then(|t| t.filters.into_iter().next());
    match first {
        Some(first) => trigger_target_choices(state, item, &first).is_empty(),
        None => false,
    }
}

/// Whether a chain item still owes its controller a choice before it can be
/// finalized. The same three questions `nextDecision` asks, in the same order,
/// so that "which item is next" and "what does it want" cannot disagree.
///
/// TypeScript: `engine/src/actions.ts:599` (`owesDecision`).
pub fn owes_decision(item: &ChainItem) -> bool {
    let ChainItem::Trigger { ability, optional_resolved, mode, targets, .. } = item else { return false };
    if ability.optional == Some(true) && !optional_resolved.unwrap_or(false) {
        return true;
    }
    if ability.modes.is_some() && mode.is_none() {
        return true;
    }
    let filters = mode_of(&triggered_mode_input(ability), Some(mode.unwrap_or(0))).targeting.map_or(0, |t| t.filters.len());
    filters > targets.len()
}

/// R809.1.c — the Power an ability owes for choosing Deflecting objects an
/// opponent controls, "for each time they choose [me]". R809.1.c.1 makes it any
/// Domain, so it is always `[A]`.
///
/// TypeScript: `engine/src/actions.ts:613` (`deflectTax`).
pub(crate) fn deflect_tax(state: &GameState, player_id: &PlayerId, targets: &[Str]) -> Option<AbilityCost> {
    let mut owed = 0;
    if crate::layers::deflect_ignored_for(state, targets) {
        return None;
    }
    for target_id in targets {
        if !state.permanents.contains_key(target_id) {
            continue;
        }
        if controller_of(state, target_id) == *player_id {
            continue;
        }
        owed += chars(state, target_id).deflect;
    }
    if owed == 0 {
        None
    } else {
        Some(AbilityCost::Pay {
            cost: Cost { energy: 0, power: IndexMap::default(), any_power: owed },
            less_per_friendly: None,
            less_per_rune: None,
            less_by_might_of_target: None,
            less_if: None,
        })
    }
}

/// The filters a spell's own rules text names, if it names any (R355.5).
///
/// TypeScript: `engine/src/actions.ts:630` (`spellAbility`).
pub(crate) fn spell_ability(state: &GameState, card_id: &str) -> Option<SpellAbilityResult> {
    abilities_of(state, card_id).iter().find_map(spell_ability_of)
}

/// What a spell chooses, for one execution taking `mode`. Modal cards ask for
/// different things per arm — Rocket Barrage's "a unit in a base" against "a
/// gear" — so the filters cannot be read once for the whole play.
///
/// TypeScript: `engine/src/actions.ts:645` (`spellTargeting`).
pub(crate) fn spell_targeting(state: &GameState, card_id: &str, mode: Option<i64>) -> Option<Vec<TargetFilter>> {
    let mode = mode.unwrap_or(0);
    let ability = spell_ability(state, card_id)?;
    mode_of(&spell_mode_input(&ability), Some(mode)).targeting.map(|t| t.filters)
}

/// R355.5 — how many choices one execution of this spell owes.
///
/// TypeScript: `engine/src/actions.ts:655` (`targetCountFor`). Unused in the
/// TypeScript too; kept so the module matches it function for function.
#[allow(dead_code)]
pub(crate) fn target_count_for(state: &GameState, card_id: &str, mode: i64) -> i64 {
    spell_targeting(state, card_id, Some(mode)).map_or(0, |filters| filters.len() as i64)
}

/// How many modes a card offers. Zero means it is not modal, which is not the
/// same as one: a non-modal card's single implicit mode is index 0.
///
/// TypeScript: `engine/src/actions.ts:663` (`modeCountOf`).
pub fn mode_count_of(state: &GameState, card_id: &str) -> i64 {
    match spell_ability(state, card_id) {
        Some(SpellAbilityResult::Activated { modes, .. }) | Some(SpellAbilityResult::Triggered { modes, .. }) => modes.map_or(0, |m| m.len() as i64),
        None => 0,
    }
}

/// R383.3.b.1 — a triggered ability's base cost "must be paid in order to
/// finalize the Triggered Ability to the Chain". Paid once every choice it owed
/// has been answered; an unpayable cost takes the item back off the chain.
///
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
    let mut targets = item.targets.clone();
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let source_id = item.source_id.clone();
    // R809.1.c taxes "each time they choose [me]". A trigger whose object its
    // condition named (Vex, Apathetic's "[Stun] it") chooses nothing, as
    // `chooses_friendly` and `chooses_only_friendly_at` already read it, so it
    // owes nothing. No such trigger in the pool chooses further targets.
    let named = item.ability.targets_subject.is_some() || item.ability.targets_source.is_some();
    let deflect_ignored = named || crate::layers::deflect_ignored_for(state, &targets);
    for index in 0..targets.len() {
        if deflect_ignored {
            break;
        }
        let target_id = targets[index].clone();
        if target_id == NO_TARGET || !current.permanents.contains_key(&target_id) {
            continue;
        }
        if controller_of(&current, &target_id) == item.controller {
            continue;
        }
        let owed = chars(&current, &target_id).deflect;
        if owed <= 0 {
            continue;
        }
        let mut seat = seat_of(&current, &item.controller);
        // Power in the pool first, as much of it as will go.
        let mut left = owed;
        let mut k = left;
        while k > 0 {
            let pool = spend(
                &seat.rune_pool,
                &Cost { energy: 0, power: IndexMap::default(), any_power: k },
                &PaymentPurpose::ActivateAbility { source_type: None, in_showdown: Some(current.showdown.is_some()) },
            );
            if let Some(pool) = pool {
                seat.rune_pool = pool;
                left -= k;
                break;
            }
            k -= 1;
        }
        let mut order = seat.runes.clone();
        order.sort_by_key(|id| !current.runes.get(id).is_some_and(|rune| rune.exhausted));
        if (order.len() as i64) < left {
            targets[index] = NO_TARGET.into();
            continue;
        }
        let gone = js_take(&order, left);
        let mut runes = current.runes.clone();
        for id in &gone {
            runes.shift_remove(id);
        }
        seat.runes.retain(|id| !gone.contains(id));
        seat.rune_deck.extend(gone.iter().cloned());
        current.runes = runes;
        current.players.insert(pid(&item.controller).into(), seat);
        events.extend(gone.iter().map(|card_id| GameEvent::RuneRecycled { player_id: item.controller, card_id: card_id.clone() }));
        events.push(GameEvent::CostPaid {
            player_id: item.controller,
            card_id: source_id.clone(),
            cost: Cost { energy: 0, power: IndexMap::default(), any_power: owed },
            for_ability: None,
        });
    }
    if chain_index >= 0 {
        if let Some(ChainItem::Trigger { targets: entry_targets, .. }) = current.chain.get_mut(chain_index as usize) {
            *entry_targets = targets.clone();
        }
    }
    PayTriggerDeflectResult { state: current, events, targets }
}

/// R357.1.a — a triggered ability's resource cost comes due as the engine
/// finalizes it, when the player has no step of their own to tap runes in.
/// When the pool can't cover it, it pays what it can (R357.1) and the runes pay
/// the rest directly: ready runes are exhausted for the Energy, then runes are
/// recycled for the Power (a rune
/// exhausted for Energy may still be recycled, as a player could). Runes of a
/// Domain the Power needs are exhausted first so they can pay both halves.
/// Without this, answering "yes" to Blade Dancer while another trigger was
/// still being decided left its [A] unpaid and the trigger declined.
///
/// TypeScript: `engine/src/actions.ts:739` (`payFromRunes`).
pub(crate) fn pay_from_runes(state: &GameState, controller: &PlayerId, source_id: &str, cost: &Cost) -> Option<PayFromRunesResult> {
    let mut seat = seat_of(state, controller);
    let (rest, owed) = crate::pay_now::spend_what_it_can(
        &seat.rune_pool,
        cost,
        // As `payAbilityCost` asks: Fire Below the Mountain's "…or use gear abilities".
        &PaymentPurpose::ActivateAbility { source_type: state.cards.get(source_id).map(|card| card.r#type), in_showdown: Some(state.showdown.is_some()) },
    );
    let mut runes = state.runes.clone();
    let needed: HashSet<&str> = owed.power.iter().filter(|(_, n)| **n > 0).map(|(d, _)| d.as_str()).collect();
    let mut ready: Vec<Str> = seat.runes.iter().filter(|id| runes.get(*id).is_some_and(|rune| !rune.exhausted)).cloned().collect();
    ready.sort_by_key(|id| !needed.contains(domain_str(&runes[id.as_str()].domain)));
    if (ready.len() as i64) < owed.energy {
        return None;
    }
    for id in js_take(&ready, owed.energy) {
        if let Some(rune) = runes.get_mut(&id) {
            rune.exhausted = true;
        }
    }
    let mut recycled: Vec<Str> = Vec::new();
    // Exhausted runes first: a ready one still has Energy to give.
    let pick_recycle = |recycled: &mut Vec<Str>, runes: &IndexMap<Str, RuneState>, domain: Option<&str>, count: i64| -> bool {
        let mut pool: Vec<Str> = seat
            .runes
            .iter()
            .filter(|id| !recycled.contains(id) && (domain.is_none() || runes.get(*id).map(|rune| domain_str(&rune.domain)) == domain))
            .cloned()
            .collect();
        pool.sort_by_key(|id| !runes.get(id).is_some_and(|rune| rune.exhausted));
        if (pool.len() as i64) < count {
            return false;
        }
        recycled.extend(js_take(&pool, count));
        true
    };
    for (domain, n) in &owed.power {
        if !pick_recycle(&mut recycled, &runes, Some(domain.as_str()), *n) {
            return None;
        }
    }
    if !pick_recycle(&mut recycled, &runes, None, owed.any_power) {
        return None;
    }
    for id in &recycled {
        runes.shift_remove(id);
    }
    seat.rune_pool = rest;
    seat.runes.retain(|id| !recycled.contains(id));
    seat.rune_deck.extend(recycled.iter().cloned());
    let mut next = state.clone();
    next.runes = runes;
    next.players.insert(pid(controller).into(), seat);
    let mut events: Vec<GameEvent> = recycled.iter().map(|card_id| GameEvent::RuneRecycled { player_id: *controller, card_id: card_id.clone() }).collect();
    events.push(GameEvent::CostPaid { player_id: *controller, card_id: source_id.into(), cost: cost.clone(), for_ability: None });
    Some(PayFromRunesResult { state: next, events })
}

/// R383.3.b — a trigger's base cost: the ability's own, then the cost of the
/// arm it took, if that arm prints one (`Mode.costs`; Riven, Broken Blade's
/// "Spend my buff to …"). Before an arm is taken only the ability's own is
/// known.
///
/// TypeScript: `engine/src/actions.ts:787` (`triggerCostsOf`).
pub(crate) fn trigger_costs_of(item: &TriggerTargetChoicesItem) -> Vec<AbilityCost> {
    let own = item.ability.costs.clone().unwrap_or_default();
    let arm = item.mode.and_then(|mode| {
        if mode < 0 {
            return None;
        }
        item.ability.modes.as_ref().and_then(|modes| modes.get(mode as usize)).and_then(|m| m.costs.clone())
    });
    match arm {
        Some(arm) if !arm.is_empty() => {
            let mut all = own;
            all.extend(arm);
            all
        }
        _ => own,
    }
}

/// Whether a trigger could take this arm and reach the chain with it: its cost
/// can be paid (R383.3.b.1), and every choice it must make has a valid answer
/// (R355.8). Each filter is asked on its own, with nothing chosen before it:
/// what an earlier choice would rule out is not known yet.
///
/// TypeScript: `engine/src/actions.ts:799` (`armCanBeTaken`).
pub(crate) fn arm_can_be_taken(state: &GameState, item: &TriggerTargetChoicesItem, mode: i64) -> bool {
    let mut arm = item.clone();
    arm.mode = Some(mode);
    if !trigger_cost_payable(state, &arm) {
        return false;
    }
    let source_id = &item.source_id;
    let filters = mode_of(&triggered_mode_input(&item.ability), Some(mode)).targeting.map(|t| t.filters).unwrap_or_default();
    filters.iter().all(|filter| {
        if filter.optional.is_some() {
            return true;
        }
        let legal = legal_targets(
            state,
            &item.controller,
            filter,
            Some(source_id),
            item.event_location.as_ref(),
            item.move_endpoints.as_deref(),
            item.event_subjects.as_deref(),
            Some(&[]),
        );
        !narrow_to_hidden_battlefield(state, &legal, item.hidden_at.as_deref(), !state.permanents.contains_key(source_id.as_str())).is_empty()
    })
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
pub(crate) fn trigger_cost_pool(state: &GameState, item: &TriggerTargetChoicesItem, cost: &TriggerCostPoolCost, already: &[Vec<Str>]) -> Vec<Str> {
    let taken: HashSet<&Str> = already.iter().flatten().collect();
    let pool: Vec<Str> = choice_pool_for(state, &item.controller, cost, &item.source_id).into_iter().filter(|card_id| !taken.contains(card_id)).collect();
    if cost.from.is_none() || cost.does == AbilityCostChosenDoes::Exhaust || cost.does == AbilityCostChosenDoes::SpendBuff {
        return pool;
    }
    let spare: Vec<Str> = pool.iter().filter(|card_id| !item.targets.contains(card_id)).cloned().collect();
    if (spare.len() as i64) >= count_of(&cost.count).unwrap_or(0) {
        spare
    } else {
        pool
    }
}

/// Pays a trigger's whole cost list in printed order, or returns undefined if
/// any of it cannot be paid. `choices` answers the `chosen` costs in order.
/// With `assume`, a choosing cost nobody has answered yet takes the first
/// cards its pool offers: the dry run that says whether the cost can be paid
/// at all, before its controller is asked what to pay it with.
///
/// TypeScript: `engine/src/actions.ts:848` (`payTriggerCostList`).
pub(crate) fn pay_trigger_cost_list(state: &GameState, item: &TriggerTargetChoicesItem, context: &EffectContext, choices: &[Vec<Str>], assume: bool) -> Option<PayTriggerCostListResult> {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let mut answers: Vec<Vec<Str>> = Vec::new();
    for cost in trigger_costs_of(item) {
        let mut chosen: Vec<Str> = Vec::new();
        if let Some(chosen_cost) = chosen_cost_of(&cost) {
            let named = choices.get(answers.len());
            if let Some(named) = named {
                chosen = named.clone();
            } else if !assume {
                return None;
            } else if let Some(count) = count_of(&chosen_cost.count) {
                // R422.3 — a cost "must be able to be completed for the cost to be
                // paid": fewer objects than it asks for is no payment at all.
                let pool = trigger_cost_pool(&current, item, &chosen_cost, &answers);
                if (pool.len() as i64) < count {
                    return None;
                }
                chosen = js_take(&pool, count);
            }
            answers.push(chosen.clone());
        }
        let paid = match pay_ability_cost(&current, &cost, context, Some(&chosen)) {
            Some(paid) => Some((paid.state, paid.events)),
            None => match &cost {
                AbilityCost::Pay { cost: owed, .. } => pay_from_runes(&current, &item.controller, &context.source_id, owed).map(|paid| (paid.state, paid.events)),
                _ => None,
            },
        };
        let (paid_state, paid_events) = paid?;
        current = paid_state;
        events.extend(paid_events);
    }
    // One cost list, paid as one: what it exhausts is exhausted together.
    Some(PayTriggerCostListResult { state: current, events: exhausted_together(&events) })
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
    let costs = trigger_costs_of(item);
    if costs.is_empty() {
        return true;
    }
    if costs.iter().any(|cost| matches!(cost, AbilityCost::Pay { less_by_might_of_target: Some(_), .. })) {
        return true;
    }

    let controller = item.controller;
    let seat = seat_of(state, &controller);
    let mut pool = seat.rune_pool.clone();
    for rune_id in &seat.runes {
        // A rune with no record of its own (a hand-built board) is still one
        // `payFromRunes` would recycle for [A].
        let Some(rune) = state.runes.get(rune_id) else {
            pool = credit_universal_power(&pool, 1, None);
            continue;
        };
        if !rune.exhausted {
            pool = credit_energy(&pool, 1, None);
        }
        pool = credit_power(&pool, &rune.domain, 1, None);
    }
    let mut sources: Vec<Str> = state
        .permanents
        .values()
        .filter(|permanent| controller_of(state, &permanent.card_id) == controller)
        .map(|permanent| permanent.card_id.clone())
        .collect();
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    sources.extend(legends_in(&seat));
    for source_id in &sources {
        for ability in abilities_of(state, source_id).iter() {
            let Ability::Activated { timing, costs: ability_costs, effect, .. } = &ability else { continue };
            if *timing != AbilityTiming::Reaction {
                continue;
            }
            // R414.1.b — an exhausted source cannot be exhausted again to pay.
            let spent = if legend_seat(state, Some(source_id)).is_some() {
                legend_exhausted(state, source_id)
            } else {
                state.permanents.get(source_id).is_some_and(|permanent| permanent.exhausted)
            };
            if spent && ability_costs.iter().any(|cost| matches!(cost, AbilityCost::ExhaustSelf {})) {
                continue;
            }
            match effect.as_ref() {
                Effect::AddEnergy { amount, restriction } => {
                    pool = credit_energy(&pool, *amount, restriction.as_ref());
                }
                Effect::AddPower { amount, restriction, .. } => {
                    // Counted as Universal Power. Power pays no Energy (R163), so the
                    // only Energy counted is the [1] a Gold adds beside it while
                    // Chem-Baroness says so. Counting a point of Energy for every Gold
                    // asked Emperor's Dais's "pay [1]" of a player who could only decline.
                    pool = credit_universal_power(&pool, *amount, restriction.as_ref());
                    let bonus = gold_bonus(state, &effect_context(&controller, source_id, Vec::new()));
                    if bonus > 0 {
                        pool = credit_energy(&pool, bonus, None);
                    }
                }
                _ => {}
            }
        }
    }
    // Every rune is spent into the pool above, so `payFromRunes` must not
    // count them a second time.
    let mut funded = state.clone();
    let mut funded_seat = seat.clone();
    funded_seat.rune_pool = pool;
    funded_seat.runes = Vec::new().into();
    funded.players.insert(pid(&controller).into(), funded_seat);
    let context = effect_context(&controller, &item.source_id, item.targets.clone());
    pay_trigger_cost_list(&funded, item, &context, item.cost_choices.as_deref().unwrap_or(&[]), true).is_some()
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
    let chain_index = state.chain.len().checked_sub(1)?;
    let item = trigger_of(&state.chain[chain_index])?;
    if item.costs_paid.is_some() {
        return None;
    }

    // R809.1.c — Deflect taxes a triggered ability that chooses it, as it does
    // a spell. Paid first, before the ability's own costs.
    let untaxed = state;
    let taxed = pay_trigger_deflect(state, chain_index as i64, &item);
    let state = &taxed.state;

    let costs = trigger_costs_of(&item);
    if costs.is_empty() {
        let mut next = state.clone();
        if let Some(ChainItem::Trigger { costs_paid, .. }) = next.chain.get_mut(chain_index) {
            *costs_paid = Some(True);
        }
        return Some(PayTriggerCostsResult { state: next, events: taxed.events.clone(), removed: false, ask: None });
    }

    let context = effect_context(&item.controller, &item.source_id, taxed.targets.clone());

    // Unpayable, so it never finalizes: off the chain, like a declined
    // "you may" (R383.3.a.2).
    let declined = |from: &GameState| -> PayTriggerCostsResult {
        let mut next = from.clone();
        next.chain.truncate(chain_index);
        PayTriggerCostsResult {
            state: next,
            events: vec![GameEvent::AbilityDeclined { player_id: item.controller, card_id: context.source_id.clone() }],
            removed: true,
            ask: None,
        }
    };

    let choosing: Vec<TriggerCostPoolCost> = costs.iter().filter_map(chosen_cost_of).collect();
    let mut choices: Vec<Vec<Str>> = item.cost_choices.clone().unwrap_or_default();
    if choices.len() < choosing.len() {
        // Asked only of a cost that can be paid: an exhausted Legend or an empty
        // hand declines the ability here rather than after a pointless question.
        if pay_trigger_cost_list(state, &item, &context, &choices, true).is_none() {
            return Some(declined(untaxed));
        }
        while choices.len() < choosing.len() {
            let cost = &choosing[choices.len()];
            let pool = trigger_cost_pool(untaxed, &item, cost, &choices);
            // No real choice: a pool of exactly what the cost needs pays itself.
            let count = count_of(&cost.count);
            let no_choice = match count {
                None => pool.is_empty(),
                Some(count) => (pool.len() as i64) <= count,
            };
            if no_choice {
                choices.push(if count.is_none() { Vec::new() } else { pool });
                continue;
            }
            // Nothing is paid, Deflect included, until every choice is in.
            let mut next = untaxed.clone();
            if let Some(ChainItem::Trigger { cost_choices, .. }) = next.chain.get_mut(chain_index) {
                *cost_choices = Some(choices.clone());
            }
            return Some(PayTriggerCostsResult {
                state: next,
                events: Vec::new(),
                removed: false,
                ask: Some(PendingDecision {
                    player: item.controller,
                    prompt: DecisionPrompt::ChooseCost { chain_index: chain_index as i64, does: cost.does, count: cost.count.clone(), legal: pool },
                }),
            });
        }
    }

    let Some(paid) = pay_trigger_cost_list(state, &item, &context, &choices, false) else {
        // R383.3.b.1 — it does not finalize, and R809.1.c's tax is part of that cost:
        // an ability that never finalized has paid nothing.
        return Some(declined(untaxed));
    };

    let mut next = paid.state;
    if let Some(ChainItem::Trigger { costs_paid, cost_choices, .. }) = next.chain.get_mut(chain_index) {
        *costs_paid = Some(True);
        if !choosing.is_empty() {
            *cost_choices = Some(choices.clone());
        }
    }
    let mut events = taxed.events.clone();
    events.extend(paid.events);
    Some(PayTriggerCostsResult { state: next, events, removed: false, ask: None })
}

/// Attaches any outstanding decision to the state, blocking other actions.
///
/// TypeScript: `engine/src/actions.ts:1083` (`awaitDecisions`).
pub(crate) fn await_decisions(result: ActionResult) -> ActionResult {
    let ActionResult::Ok(ok) = result else { return result };
    // It never refuses, only asks: a legality probe has its answer (`tasks::Probing`).
    if crate::tasks::probing() {
        return ActionResult::Ok(ok);
    }

    // R194.2 — with a winner decided there is nothing left to decide. Asking
    // anyway leaves a prompt nobody can answer: every action is refused once the
    // game is over, so `legalActions` offers nothing back.
    if ok.state.winner.is_some() {
        return ActionResult::Ok(ok);
    }

    // R320.1 — a task-raised decision outranks anything on the chain, because
    // the queue has to drain before a chain item may be finalized at all.
    //
    // Only while there *is* no chain, though. `runTasks` has already run
    // everything it could by the time this is reached, so a task still queued
    // alongside a pending chain item is one R335 is holding back until that item
    // resolves — the turn's next step, or a step of combat. Letting it stop the
    // item from being finalized left both waiting on each other, and the only
    // way out was passing priority to resolve a trigger that had never been
    // asked what it wanted.
    if !ok.state.tasks.is_empty() && ok.state.chain.is_empty() {
        return ActionResult::Ok(ok);
    }

    let mut current = ok.state;
    let mut extra: Vec<GameEvent> = Vec::new();
    let mut pending = next_decision(&current);
    // Whether a trigger came off the chain without resolving (no legal target,
    // or a cost it can't pay). See the cleanup below.
    let mut dropped = false;
    // What paying a trigger's cost did (a discard, a kill, a spent buff).
    let mut cost_events: Vec<GameEvent> = Vec::new();

    // Finalizing one item can uncover the next: an unpayable cost or an
    // impossible choice removes its trigger, and the item beneath may still owe
    // choices of its own.
    loop {
        // R355.8 — "In order to put a spell or ability on the chain, valid choices
        // must be made for all targets." With nothing legal to choose, there are
        // none to be made, so the ability does not go on the chain at all.
        //
        // R355.3 — "make the appropriate choices now": with no arm left to take
        // (Riven, Broken Blade once each of hers was chosen this turn, or with
        // only arms whose cost or target is missing) there is no choice to make,
        // so the ability does not go on the chain (R355.8, R383.3.b.1).
        let empty_choice = match &pending {
            Some(PendingDecision { prompt: DecisionPrompt::ChooseTargets { chain_index, legal, .. }, .. }) if legal.is_empty() => Some(*chain_index),
            Some(PendingDecision { prompt: DecisionPrompt::ChooseMode { chain_index, legal }, .. }) if legal.is_empty() => Some(*chain_index),
            _ => None,
        };
        if let Some(chain_index) = empty_choice {
            // Only this item: the one asked is the *oldest* pending (R337.1.b), and
            // newer triggers from the same batch above it still go on.
            let item = usize::try_from(chain_index).ok().and_then(|i| current.chain.get(i)).cloned();
            remove_chain_index(&mut current.chain, chain_index);
            dropped = true;
            if let Some(item) = item {
                extra.push(GameEvent::AbilityDeclined { player_id: chain_item_controller(&item), card_id: chain_item_id(&item) });
            }
            pending = next_decision(&current);
            continue;
        }
        // A "you may" whose cost cannot be paid is not asked (see
        // `triggerCostPayable`): the ability comes off the chain as a declined
        // one does (R383.3.a.2). Nor is one with no legal target, which R355.8
        // would take off the chain right after the answer.
        if let Some(PendingDecision { prompt: DecisionPrompt::ConfirmOptional { chain_index }, .. }) = &pending {
            let chain_index = *chain_index;
            let item = usize::try_from(chain_index).ok().and_then(|i| current.chain.get(i)).and_then(trigger_of);
            if let Some(item) = item {
                if !trigger_cost_payable(&current, &item) || optional_trigger_has_no_target(&current, &item) {
                    remove_chain_index(&mut current.chain, chain_index);
                    dropped = true;
                    extra.push(GameEvent::AbilityDeclined { player_id: item.controller, card_id: item.source_id.clone() });
                    pending = next_decision(&current);
                    continue;
                }
            }
        }
        if pending.is_some() {
            break;
        }

        let Some(paid) = pay_trigger_costs(&current) else { break };
        current = paid.state;
        // R383.3.b — the cost names something to choose, so its controller is
        // asked what pays before anything is paid.
        if let Some(ask) = paid.ask {
            pending = Some(ask);
            break;
        }
        if paid.removed {
            dropped = true;
        } else {
            cost_events.extend(paid.events.iter().cloned());
        }
        extra.extend(paid.events);
        pending = next_decision(&current);
    }

    let mut events = ok.events;
    if !extra.is_empty() {
        events.extend(extra);
    }

    // R383.2.c — a cost is a game action like any other, and what it did is
    // evaluated the same way: a card discarded to Deceiver is a discard its
    // "when you discard me" sees, a unit killed for Dusk Rose Lab dies with its
    // Deathknell, and R319's cleanup follows the kill. The trigger's cost is
    // paid here rather than inside an action, so the events are handed to the
    // queue here. Not while a task's own question stands: the queue is parked
    // on it and takes nothing until it is answered.
    if !cost_events.is_empty() && current.pending.as_ref().map_or(true, about_a_chain_item) {
        let mut cleared = current;
        cleared.pending = None;
        let worked = run_tasks(&enqueue_next(&cleared, &[Task::Cleanup { chosen: None }]), Some(&cost_events));
        let mut all = events;
        all.extend(worked.events);
        return after_tasks(worked.state, all);
    }

    // R323.8 stages a showdown at a contested battlefield during a cleanup, so
    // a trigger dropped off an otherwise empty chain needs one, just as a
    // declined "you may" gets (see the confirmOptional answer). Without it a
    // unit Ambushed onto a contested battlefield, whose Star Spring trigger had
    // nothing to move, never fought: the turn ended with the battlefield
    // Contested and its controller scored a hold on it.
    if dropped && pending.is_none() && current.chain.is_empty() {
        let mut cleared = current;
        cleared.pending = None;
        return then_cleanup(ok_result(cleared, events), Some(&ThenCleanupN1 { scanned: Some(true) }));
    }

    let Some(pending) = pending else {
        // Only a question about a *chain item* is this function's to withdraw.
        // The queue raises its own — R321's "an effect that stopped to ask
        // mid-resolution" — and `runTasks` has already put one on the table by the
        // time this is reached. Clearing it unconditionally erased it: Hard
        // Bargain's "unless its controller pays [2]" was asked and silently
        // unasked in the same action, priority went on passing, and the spell it
        // was countering resolved and dealt its damage. The opponent was finally
        // asked whether to pay for it once the chain was already empty.
        if let Some(standing) = &current.pending {
            if !about_a_chain_item(standing) {
                return ok_result(current, events);
            }
        }
        let mut cleared = current;
        cleared.pending = None;
        return ok_result(cleared, events);
    };

    let player = pending.player;
    let kind = prompt_kind(&pending.prompt).into();
    let mut next = current;
    next.pending = Some(pending);
    events.push(GameEvent::DecisionRequired { player_id: player, kind });
    ok_result(next, events)
}

/// Whether a question is about a chain item rather than about the queue. The
/// three that are carry the item they are for; everything else was raised by a
/// task, and belongs to whatever suspended.
///
/// TypeScript: `engine/src/actions.ts:1249` (`aboutAChainItem`).
pub(crate) fn about_a_chain_item(pending: &PendingDecision) -> bool {
    matches!(
        pending.prompt,
        DecisionPrompt::ConfirmOptional { .. } | DecisionPrompt::ChooseMode { .. } | DecisionPrompt::ChooseTargets { .. } | DecisionPrompt::ChooseCost { .. }
    )
}

/// R355.8 / R383.3.a — resolve the outstanding choice.
///
/// TypeScript: `engine/src/actions.ts:1260` (`decide`).
pub fn decide(state: &GameState, player_id: &PlayerId, choice: &DecideChoice) -> ActionResult {
    let Some(pending) = &state.pending else { return rejected(&RejectionReason::NoDecision) };
    if pending.player != *player_id {
        return rejected(&RejectionReason::NotYourDecision);
    }

    let prompt = &pending.prompt;
    let chosen: Vec<Str> = choice.targets.clone().unwrap_or_default();
    let all_legal = |legal: &[Str]| chosen.iter().all(|id| legal.contains(id));
    let distinct = || chosen.iter().collect::<HashSet<_>>().len() == chosen.len();
    // The common tail of a task-raised answer: record it, then let the queue
    // carry on from where it suspended.
    let resume = |answer: &[Str]| -> ActionResult {
        let Some(answered) = apply_resume_answer(state, answer) else { return rejected(&RejectionReason::NoDecision) };
        let worked = run_tasks(&answered, None);
        after_tasks(worked.state, worked.events)
    };

    match prompt {
        // R117 — the setup Mulligan. Zero cards is a legal answer ("keep").
        DecisionPrompt::Mulligan { max, legal } => {
            if chosen.len() as i64 > *max {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            if !all_legal(legal) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            let done = apply_mulligan(state, player_id, &chosen);
            let worked = run_tasks(&done.state, Some(&done.events));
            let mut events = done.events.clone();
            events.extend(worked.events);
            return after_tasks(worked.state, events);
        }
        // R323.12 — the Turn Player picks which staged battlefield opens.
        DecisionPrompt::ChooseStagedBattlefield { legal } => {
            let battlefield_id = chosen.first();
            if chosen.len() != 1 {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            let Some(battlefield_id) = battlefield_id.filter(|id| legal.contains(id)) else { return rejected(&RejectionReason::InvalidTarget) };
            let opened = apply_staged_showdown(state, battlefield_id);
            let worked = run_tasks(&opened.state, Some(&opened.events));
            let mut events = opened.events.clone();
            events.extend(worked.events);
            return after_tasks(worked.state, events);
        }
        // A task-raised decision belongs to the queue, not to a chain item: answer
        // it, then let the queue carry on from where it suspended.
        DecisionPrompt::AssignCombatDamage { legal, extra, .. } => {
            if chosen.len() != 1 {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            let Some(card_id) = chosen.first().filter(|id| legal.contains(id)) else { return rejected(&RejectionReason::InvalidTarget) };
            // Ki Barrier — `perform` asks for the extra past lethal, where one is on offer.
            let with_extra = choice.perform == Some(true);
            if with_extra && extra.as_ref().map_or(true, |extra| !extra.contains_key(card_id)) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume_tasks(state, card_id, player_id, Some(with_extra));
        }
        // R372 — which replacement applies to a death. Belongs to the queue: the
        // cleanup stopped half-way to ask and resumes with the answer recorded.
        DecisionPrompt::OrderReplacements { subject, legal, .. } => {
            let source_id = chosen.first();
            if chosen.len() != 1 {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            let Some(source_id) = source_id.filter(|id| legal.contains(id)) else { return rejected(&RejectionReason::InvalidTarget) };
            // Mordekaiser, Twice Slain — a `kill` effect that stopped mid-resolution
            // to ask (`paidDeathChoice`) is waiting on this too, as a paused effect.
            if let Some(head) = state.tasks.first() {
                if !matches!(head, Task::Cleanup { .. } | Task::CombatResolution { .. }) {
                    let Some(answered) = apply_resume_answer(state, &[source_id.clone()]) else { return rejected(&RejectionReason::NoDecision) };
                    let resumed = run_tasks(&answered, None);
                    return after_tasks(resumed.state, resumed.events);
                }
            }
            let worked = run_tasks(&apply_replacement_order(state, subject, source_id), None);
            return after_tasks(worked.state, worked.events);
        }
        // A choice made mid-resolution belongs to the queue, like combat assignment.
        // R372 for damage — the full order, since which is applied first changes
        // the number that lands.
        DecisionPrompt::OrderDamage { subject, legal, .. } => {
            if chosen.len() != legal.len() {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            if !all_legal(legal) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            // Two things can be waiting on this: an effect that paused mid-resolution,
            // or the combat damage task, which asks before dealing.
            let answered = if matches!(state.tasks.first(), Some(Task::CombatDamage { .. })) {
                Some(apply_damage_order(state, subject, &chosen))
            } else {
                apply_resume_answer(state, &chosen)
            };
            // Nothing was waiting on it. See `applyResumeAnswer`: accepting an answer
            // that lands nowhere leaves the same prompt on the table for ever.
            let Some(answered) = answered else { return rejected(&RejectionReason::NoDecision) };
            let worked = run_tasks(&answered, None);
            return after_tasks(worked.state, worked.events);
        }
        // R436.1 — a Predict's Recycle choice. "Any number" includes none, so the
        // only check is that every named card was one of the revealed ones.
        DecisionPrompt::Predict { legal } => {
            if !all_legal(legal) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            if !distinct() {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume(&chosen);
        }
        // R436.1.a — the order the kept cards go back in. The whole list, top first.
        DecisionPrompt::OrderPredicted { legal } => {
            if chosen.len() != legal.len() {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            if !distinct() || !all_legal(legal) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume(&chosen);
        }
        // "Choose one —" on a trigger. The answer is a mode index rather than a
        // card, so it arrives on `targets` as a number in string form.
        DecisionPrompt::ChooseMode { chain_index, legal } => {
            if chosen.len() != 1 {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            let mode = js_number(&chosen[0]);
            let is_integer = mode.is_finite() && mode.fract() == 0.0;
            if !is_integer || !legal.iter().any(|&each| each as f64 == mode) {
                return rejected(&RejectionReason::InvalidMode);
            }
            let mode = mode as i64;
            let Some(item) = usize::try_from(*chain_index).ok().and_then(|i| state.chain.get(i)).and_then(trigger_of) else {
                return rejected(&RejectionReason::NoDecision);
            };
            let tally = format!("modeChosen:{}:{}", item.source_id, mode);
            let mut next = state.clone();
            if let Some(entry) = next.chain.get_mut(*chain_index as usize) {
                if let ChainItem::Trigger { mode: entry_mode, .. } = entry {
                    *entry_mode = Some(mode);
                }
            }
            next.pending = None;
            if item.ability.distinct_modes.is_some() || item.ability.modes_once_per_turn.is_some() {
                let count = state.triggered_this_turn.get(tally.as_str()).copied().unwrap_or(0) + 1;
                next.triggered_this_turn.insert(tally.into(), count);
            }
            return await_decisions(ok_result(next, Vec::new()));
        }
        // R431.2.c — which opponent gains the point from a Burn Out. The recycle
        // has already happened; this is the sequence's third step.
        // Fox-Fire — any number of the offered units, within the Might total.
        DecisionPrompt::ChooseUnitsWithin { legal, max_might } => {
            if !distinct() || !all_legal(legal) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            if chosen.iter().map(|id| might_of(state, id)).sum::<i64>() > *max_might {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume(&chosen);
        }
        // Party Favors — one of the named options.
        DecisionPrompt::ChooseOne { legal, .. } => {
            if chosen.len() != 1 || !legal.contains(&chosen[0]) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume(&chosen);
        }
        DecisionPrompt::ChooseOpponent { legal } => {
            if chosen.len() != 1 {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            let opponent = &chosen[0];
            if !legal.iter().any(|each| pid(each) == opponent) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume(&chosen);
        }
        DecisionPrompt::ChooseFromRevealed { legal, keep, .. } => {
            if chosen.len() as i64 != (*keep).max(1) {
                return rejected(&RejectionReason::WrongTargetCount);
            }
            if !all_legal(legal) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume(&chosen);
        }
        // Hard Bargain — answered with the spell to pay for it, or with nothing to
        // decline. R320.1 already put the decision in front of the right player;
        // this only checks the answer is one of the two it offered.
        DecisionPrompt::PayOrDecline { legal, .. } => {
            if !all_legal(legal) {
                return rejected(&RejectionReason::InvalidTarget);
            }
            return resume(&chosen);
        }
        DecisionPrompt::ConfirmOptional { .. } | DecisionPrompt::ChooseCost { .. } | DecisionPrompt::ChooseTargets { .. } => {}
    }

    let chain_index = match prompt {
        DecisionPrompt::ConfirmOptional { chain_index } | DecisionPrompt::ChooseCost { chain_index, .. } | DecisionPrompt::ChooseTargets { chain_index, .. } => *chain_index,
        _ => unreachable!("every other prompt returned above"),
    };
    let at = usize::try_from(chain_index).ok();
    let Some(item) = at.and_then(|i| state.chain.get(i)).and_then(trigger_of) else { return rejected(&RejectionReason::NoDecision) };
    let at = at.expect("the item was found at this index");

    if let DecisionPrompt::ConfirmOptional { .. } = prompt {
        // R383.3.a.2 — declining removes it from the chain; it never triggered.
        //
        // Through the cleanup, not straight to `awaitDecisions`: removing the item
        // can empty the chain, and R323.8 stages a showdown at a contested
        // battlefield *during a cleanup*. Declining used to skip that, so a unit
        // that contested a battlefield and declined its own trigger left the
        // battlefield Contested with no showdown and nothing to open one.
        if choice.perform == Some(false) {
            let mut next = state.clone();
            next.chain.remove(at);
            next.priority_passes = 0;
            // The question has been answered. `awaitDecisions` used to recompute
            // this on the way out, which only worked because nothing was queued
            // behind it; with a cleanup to run, a stale `pending` stops the
            // queue dead before it starts.
            next.pending = None;
            return then_cleanup(ok_result(next, vec![GameEvent::AbilityDeclined { player_id: *player_id, card_id: item.source_id.clone() }]), None);
        }

        // Through the queue, not straight to `awaitDecisions`: R334's HOT comes
        // before FEPR, and an effect that stopped mid-resolution to ask something
        // is sitting there parked. Answering *this* question and going straight
        // back to the chain left that one unasked, so the next thing offered was
        // passing priority — which resolves the item under it while a question it
        // owes is still outstanding.
        let mut next = state.clone();
        if let Some(ChainItem::Trigger { optional_resolved, .. }) = next.chain.get_mut(at) {
            *optional_resolved = Some(true);
        }
        next.pending = None;
        let worked = run_tasks(&next, None);
        return after_tasks(worked.state, worked.events);
    }

    // R383.3.b — what one of the ability's choosing costs is paid with. Only
    // recorded here: `awaitDecisions` pays the whole cost once every choice is
    // in, so a cost answered in two parts is still paid as one.
    if let DecisionPrompt::ChooseCost { count, legal, .. } = prompt {
        // R355.13 — "any number" includes none; a stated count is exact (R422.3).
        if let Some(count) = count_of(count) {
            if chosen.len() as i64 != count {
                return rejected(&RejectionReason::WrongTargetCount);
            }
        }
        if !distinct() || !all_legal(legal) {
            return rejected(&RejectionReason::InvalidTarget);
        }
        let mut next = state.clone();
        if let Some(ChainItem::Trigger { cost_choices, .. }) = next.chain.get_mut(at) {
            let mut all = cost_choices.clone().unwrap_or_default();
            all.push(chosen.clone());
            *cost_choices = Some(all);
        }
        next.pending = None;
        return await_decisions(ok_result(next, Vec::new()));
    }

    // One answer per prompt, appended in the order the card asks for them.
    let DecisionPrompt::ChooseTargets { legal, .. } = prompt else { unreachable!("chooseTargets is all that is left") };
    let targets = chosen.clone();
    if targets.len() != 1 {
        return rejected(&RejectionReason::WrongTargetCount);
    }
    if !targets.iter().all(|id| legal.contains(id)) {
        return rejected(&RejectionReason::InvalidTarget);
    }

    // Blade Dancer, Irelia, Fervent — "when you choose" a unit counts a
    // triggered ability's choice too, not only a spell's or an activation's.
    let chooser = &state.chain[at];
    let chosen_units: Vec<GameEvent> = targets
        .iter()
        .filter(|id| state.permanents.contains_key(*id) && is_unit(state, id))
        .map(|card_id| GameEvent::UnitChosen { player_id: *player_id, card_id: card_id.clone(), source_id: chain_item_id(chooser) })
        .collect();
    // Lady of Clockwork — "until you choose another gear with me": choosing is
    // what ends the last one, so it stops being a unit now, before the ability
    // resolves (radiance-rules-update.md: the gap in which neither gear is one).
    let chose = match chooser {
        ChainItem::Trigger { ability, mode, source_id, .. }
            if matches!(mode_of(&triggered_mode_input(ability), Some(mode.unwrap_or(0))).effect, Effect::BecomeUnitGear { .. }) =>
        {
            end_unit_gears_of(state, source_id, Some(&targets[0]))
        }
        _ => state.clone(),
    };
    let mut next = note_enemy_unit_chosen(&chose, player_id, &targets, None);
    next.chain = chose.chain.clone();
    if let Some(entry) = next.chain.get_mut(at) {
        let mut all = chain_item_targets(entry).clone();
        let index = all.len() as i64;
        all.extend(targets.iter().cloned());
        set_chain_item_targets(entry, all);
        // R811.1.d.3 — a hidden play effect's choice away from the
        // battlefield it was played to was the exception's to make.
        if let ChainItem::Trigger { hidden_at: Some(hidden_at), hidden_free, .. } = entry {
            if targets[0] != NO_TARGET && !at_hidden_battlefield(state, &targets[0], hidden_at) {
                hidden_free.get_or_insert_with(Vec::new).push(index);
            }
        }
    }
    let mut events = vec![GameEvent::TargetsChosen { player_id: *player_id, targets: targets.clone() }];
    events.extend(chosen_units);
    await_decisions(then_cleanup(ok_result(next, events), None))
}

/// TypeScript: `engine/src/actions.ts:1605` (`withPlayer`).
pub(crate) fn with_player(state: &GameState, player_id: &PlayerId, player: &PlayerState) -> GameState {
    let mut next = state.clone();
    next.players.insert(pid(player_id).into(), player.clone());
    next
}

/// A harness action, not a rules action: Riftbound has no "draw a card" move.
/// Drawing happens in the Draw Phase or from an effect, both of which go through
/// `drawCards` and can Burn Out (R431). This rejects on an empty deck instead,
/// so tests using it as a generic "make something happen" stay honest.
///
/// TypeScript: `engine/src/actions.ts:1619` (`drawCard`).
pub fn draw_card(state: &GameState, player_id: &PlayerId) -> ActionResult {
    let player = seat_of(state, player_id);
    let Some(drawn_id) = player.main_deck.first().cloned() else { return rejected(&RejectionReason::DeckEmpty) };
    let mut seat = player.clone();
    seat.main_deck = player.main_deck[1..].to_vec().into();
    seat.hand.push(drawn_id.clone());
    ok_result(with_player(state, player_id, &seat), vec![GameEvent::CardDrawn { player_id: *player_id, card_id: drawn_id }])
}

/// TypeScript: `engine/src/actions.ts:1644` (`playUnitFromHand`).
pub fn play_unit_from_hand(
    state: &GameState,
    player_id: &PlayerId,
    card_id: &str,
    destination: Option<&Location>,
    pay_optional: Option<bool>,
    cost_choices: Option<&[Vec<Str>]>,
    play_from: Option<i64>,
    show_off: Option<&str>,
    decline_discount: Option<bool>,
    exhaust_legend: Option<&str>,
    discount_power: Option<bool>,
) -> ActionResult {
    let destination: Location = destination.cloned().unwrap_or(Location::Base { player: *player_id });
    let probing = crate::tasks::probing();
    let pay_optional = pay_optional.unwrap_or(false);
    let cost_choices: &[Vec<Str>] = cost_choices.unwrap_or(&[]);
    let play_from = play_from.unwrap_or(0);
    // R832.1.c (2026-10-09) — what [Show Off] shows, if the player shows anything.
    // Orianna, Mechanical Marvel — the "you may pay less" discount is passed up.
    let decline_discount = decline_discount.unwrap_or(false);

    let player = seat_ref(state, player_id);
    let Some(card) = state.cards.get(card_id) else { return rejected(&RejectionReason::CardNotFound) };
    // R355.1.a — passing up a discount that does not reach this play is not a
    // choice that exists, as `payLegend` and `payX` are refused on a card
    // without them.
    if decline_discount && !optional_discount_reaches(state, player_id, card_id, Some(&destination)) {
        return rejected(&RejectionReason::NoAdditionalCost);
    }
    // Ezreal, Prodigy — "[1] or [A] less": the [A] is taken off (`discountPower`).
    let discount_power = discount_power.unwrap_or(false);
    if discount_power && !discount_choice_reaches(state, player_id, card_id, pay_optional, &[]) {
        return rejected(&RejectionReason::NoAdditionalCost);
    }
    // R359.2.d — non-unit Gear "enters the Board Ready at the player's Base",
    // so it is played through here too, with no location to choose.
    let is_gear = card.r#type == CardType::Gear;
    if card.r#type != CardType::Unit && !is_gear {
        return rejected(&RejectionReason::WrongCardType);
    }

    // R832.1.c — "As you play me, you may reveal … or pick …": one of R355.1's
    // choices, made before any cost is paid (R832.1.c.4 lets the object shown go
    // on to pay one). What it shows is noted now, as it stands (R832.1.d.1).
    if let Some(show_off) = show_off {
        if !show_off_choices(state, player_id, card_id).iter().any(|id| id == show_off) {
            return rejected(&RejectionReason::InvalidTarget);
        }
    }
    let shown = show_off.map(|show_off| snapshot_shown_off(state, player_id, show_off));

    // R355.1.a — offering to pay an optional additional cost the card does not
    // have is not a choice that exists, so it is rejected rather than ignored.
    if pay_optional && !additional_costs_of(state, card_id).iter().any(|extra| extra.optional) {
        return rejected(&RejectionReason::NoAdditionalCost);
    }

    // R354.1 and the rules that widen it: hand, Champion Zone (R108.3.d) and
    // Facedown Zone (R811.1.b) are one shape, so what the zone changes about the
    // play is read off it rather than branched on here.
    let zone: Option<PlayZone> = js_index(&play_zones_for(state, player_id, card_id), play_from);

    if zone.as_ref().is_some_and(|zone| zone.grants_reaction.is_some()) {
        let zone = zone.as_ref().expect("checked above");
        // R811.1.d.1 — a hidden permanent must go back to the battlefield it was
        // hidden at, and nowhere else.
        if let Some(forced) = &zone.destination {
            if !same_location(&destination, forced)
                // Last Caress — "even from face down, can be played to any battlefield".
                && !(card.r#type == CardType::Unit && matches!(destination, Location::Battlefield { .. }) && next_unit_anywhere(state, player_id))
            {
                return rejected(&RejectionReason::InvalidDestination);
            }
        }
        if !can_play_at_this_timing(state, player_id, &["reaction".into()]) {
            return rejected(&RejectionReason::WrongTiming);
        }
        if chain_exists(state) && state.priority != Some(*player_id) {
            return rejected(&RejectionReason::NotYourPriority);
        }
    } else if played_with_reaction_timing(state, player_id, card_id, &destination) {
        // R822.1.b — an Ambushing unit "has [Reaction] as long as I'm being played
        // to a battlefield where you control Units", so the timing it may be played
        // at depends on where it is going, not on the card alone.
        if !can_play_at_this_timing(state, player_id, &["reaction".into()]) {
            return rejected(&RejectionReason::WrongTiming);
        }
        // R338.1 — while the chain is up, only the priority holder may act.
        if chain_exists(state) && state.priority != Some(*player_id) {
            return rejected(&RejectionReason::NotYourPriority);
        }
    } else if has_keyword(state, card_id, Keyword::Action) {
        // R806.1.c.1 — a permanent with [Action] "can be played during showdowns
        // on any player's turn", as an [Action] spell is. Jarvan IV, Martial
        // Paragon gives it to gear in hand ("Your gear with [Deploy] have
        // [Action]"); `keywordsOf` reads that grant where R711 hands back the
        // printed card. With a chain up only [Reaction] may act (R813).
        if !can_play_at_this_timing(state, player_id, &["action".into()]) {
            return rejected(&RejectionReason::WrongTiming);
        }
    } else {
        if state.turn.player != *player_id {
            return rejected(&RejectionReason::NotYourTurn);
        }
        if state.turn.phase != Phase::Main {
            return rejected(&RejectionReason::WrongPhase);
        }
        // R343.1.a — cards can't be played during a showdown state by default.
        if state.showdown.is_some() {
            return rejected(&RejectionReason::ShowdownInProgress);
        }
        // A chain up is a Closed State; playing a unit needs [Reaction] (R813).
        if chain_exists(state) {
            return rejected(&RejectionReason::WrongTiming);
        }
    }

    let Some(zone) = zone else { return rejected(&RejectionReason::NotInHand) };
    // Brynhir, Rockfall Path, Mageseeker Warden — a restriction on *playing*,
    // swept off the board because the card is still in a hand (R711). Asked of
    // every zone, not just the hand: R811.1.d.1's forced destination does not
    // make a play the board has forbidden legal again.
    if cannot_play(state, player_id, card_id, Some(&destination)) {
        return rejected(&RejectionReason::CannotPlay);
    }
    // R462.2 — "Battlefields with Staged Combats or Combats in Progress are
    // Invalid to be chosen as a location to play one or more Units by a player
    // not involved in that Combat by any means." R462.2.a's redirect to Base is
    // for effects that *force* the play; a player choosing one is simply
    // refused.
    if card.r#type == CardType::Unit {
        if let Location::Battlefield { id } = &destination {
            if closed_to_outsiders(state, id, player_id) {
                return rejected(&RejectionReason::InvalidDestination);
            }
        }
    }
    if zone.destination.is_none() {
        // R355.2 — the chosen location has to be a valid one. R355.2.a's default is
        // "the controller's Base or a Battlefield the controller controls"; anything
        // beyond that is a permission the card carries (R355.2.b). R811.1.d.1.a is
        // the one exception, and the zone answers for it above.
        if !is_gear && !is_valid_play_location(state, player_id, card_id, &destination) {
            return rejected(&RejectionReason::InvalidDestination);
        }
        // R149.2 — a gear goes to its controller's base. R830.1.b (2026-10-09) —
        // one with [Deploy] goes to a battlefield of its controller's choosing,
        // any of them (R830.1.b.1), and nowhere else.
        if is_gear && !gear_play_locations(state, player_id, card_id, None).iter().any(|place| same_location(place, &destination)) {
            return rejected(&RejectionReason::InvalidDestination);
        }
    }

    // R356 — the Total Cost, not the printed one: base modifications, then any
    // additional cost the player chose to pay, then discounts. R356.1.b.3 is why
    // a hidden card can still owe something: an additional cost raises a base
    // cost of zero back above it.
    // Kraken Hunter — what this play's chosen costs earn off its total.
    let unit_chosen_discount = chosen_cost_reduction(
        state,
        player_id,
        card_id,
        &ChosenCostReductionOptions { zone: Some(zone.clone()), pay_optional: Some(pay_optional), pay_repeats: None, pay_legend: None },
        cost_choices,
    );
    let cost = total_cost_of(
        state,
        player_id,
        card_id,
        Some(&CostOptions {
            played_from: Some(zone.source),
            pay_optional: Some(pay_optional),
            // Dragon Roost — the battlefield's own price for being played to; Hunters'
            // Circle's discount on the first unit or gear played there (a gear with
            // [Deploy] goes to a battlefield, R830.1.b).
            destination: if card.r#type == CardType::Unit || card.r#type == CardType::Gear { Some(destination.clone()) } else { None },
            ignore_base_cost: Some(zone.ignore_base_cost.is_some()),
            // Jayce, Man of Progress — "ignoring its Energy cost" (R356.1.b.2).
            waive_energy: if zone.waive_energy.is_some() { Some(true) } else { None },
            reduce_energy: zone.reduce_energy,
            alternate_cost: zone.alternate_cost.clone(),
            chosen_discount: unit_chosen_discount,
            // Orianna, Mechanical Marvel — "you may pay less", passed up.
            decline_discount: if decline_discount { Some(true) } else { None },
            discount_power: if discount_power { Some(true) } else { None },
            effect_play: None,
            targets: None,
            pay_repeats: None,
            pay_legend: None,
            pay_x: None,
        }),
    );
    let remaining_pool = spend(
        &player.rune_pool,
        &cost,
        &PaymentPurpose::PlayCard {
            card_type: card.r#type,
            // Scorn of the Moon — "spend this Energy only during showdowns" (R323).
            in_showdown: Some(state.showdown.is_some()),
        },
    );
    let Some(remaining_pool) = remaining_pool else { return rejected(&RejectionReason::CannotAffordCost) };

    let extra_costs = non_resource_costs_of(
        state,
        player_id,
        card_id,
        Some(&NonResourceCostsOfOptions { zone: Some(zone.clone()), pay_optional: Some(pay_optional), pay_repeats: None, pay_legend: None }),
    );
    // A legality probe: nothing past this point can refuse a play with no other
    // cost to pay and no answer to place (`tasks::Probing`).
    if probing && extra_costs.is_empty() && cost_choices.is_empty() && exhaust_legend.is_none() {
        return accepted(state);
    }

    let played_from: PlaySource = zone.source;
    // Whatever a waiting "your next card costs less" gave, it gave it to this
    // card and is spent. R354 step 1 then takes the card out of wherever it
    // came from — "move the card from its current zone to the Chain".
    let left = leave_zone(&consume_discount(state, player_id, Some(card_id), Some(decline_discount)), player_id, card_id, &zone);
    let left_zone = &left.state;

    // R356.2's non-resource half — "you may discard 1", "you may exhaust your
    // legend". Paid after the card has left its zone, so a discard cannot help
    // itself to the card being played.
    let mut seat = seat_of(left_zone, player_id);
    seat.rune_pool = remaining_pool;
    let mut after_extras = with_player(left_zone, player_id, &seat);
    // R421.4's reveal, if the card was coming out of a Facedown Zone.
    let mut extra_events: Vec<GameEvent> = left.events.clone();
    let mut choice_index = 0usize;
    let mut legend_asked = false;
    for each in &extra_costs {
        // R355.1 — only a cost that names something consumes an answer, so the
        // cursor advances on those alone. `choosingCostsOf` walks the same list.
        let legend = legend_answer(each, exhaust_legend);
        if !legend.is_empty() {
            legend_asked = true;
        }
        let chosen = if matches!(each, AbilityCost::Chosen { .. }) {
            let answer = cost_choices.get(choice_index).cloned().unwrap_or_default();
            choice_index += 1;
            answer
        } else {
            legend
        };
        let Some(paid) = pay_ability_cost(&after_extras, each, &effect_context(player_id, card_id, Vec::new()), Some(&chosen)) else {
            return rejected(&RejectionReason::CannotAffordCost);
        };
        after_extras = paid.state;
        extra_events.extend(paid.events);
    }
    // An answer with no cost to answer is a malformed action, not a spare one.
    if cost_choices.len() > choice_index || (exhaust_legend.is_some() && !legend_asked) {
        return rejected(&RejectionReason::WrongCostChoiceCount);
    }
    if probing {
        return accepted(state);
    }

    // R359.2 — it leaves the chain and enters the board. Built on
    // `afterExtras`, not on `state`: R356's costs are paid before the card
    // enters, and a cost that kills, exhausts or returns something has already
    // changed the board. Rebuilding from `state` here once silently undid every
    // one of those — the unit named by "kill a friendly unit as an additional
    // cost" came back to life as the card it paid for landed. The entry itself
    // is shared with R419.3's effect-driven plays; see `enterBoard`.
    let placed = enter_board(
        &after_extras,
        player_id,
        card_id,
        &destination,
        &EnterBoardOptions { played_from, paid_additional_cost: Some(pay_optional), shown_off: shown.clone() },
    );
    // Wild Claw — "…and play it… Then you may do this: Empower it." R441: the
    // permanent it became is Empowered once it is on the board.
    let mut entered_state = placed.state;
    let mut entered_events = placed.events;
    if zone.empower_on_enter.is_some() {
        if let Some(landed) = entered_state.permanents.get_mut(card_id) {
            if landed.empowered.is_none() {
                landed.empowered = Some(True);
                entered_events.push(GameEvent::Empowered { player_id: *player_id, card_id: card_id.into() });
            }
        }
    }
    // R355.1 — what this play's choosing costs named, kept on the permanent for
    // a play effect that reads them back (Spirit of the Forge: "the Energy cost
    // of the gear you returned").
    let paid_with: Vec<Str> = cost_choices.iter().flatten().cloned().collect();
    if !paid_with.is_empty() {
        if let Some(arrived) = entered_state.permanents.get_mut(card_id) {
            arrived.paid_with = Some(paid_with);
        }
    }

    let mut events = show_off_events(player_id, card_id, shown.as_ref());
    events.push(GameEvent::CostPaid { player_id: *player_id, card_id: card_id.into(), cost, for_ability: None });
    // Costs of one play are paid as one: what they exhaust goes together.
    events.extend(exhausted_together(&extra_events));
    // R383.4.a.4 — a gear's own "when you play this" is a play effect too,
    // and `unitPlayed`'s subject filters are what tell the two apart.
    events.extend(entered_events);
    ok_result(entered_state, events)
}

/// R190.3.a — arriving at a battlefield you don't already control applies
/// Contested. Establishing control needs a Showdown or Combat (R190.4), which
/// doesn't exist yet, so control itself is never set here.
///
/// TypeScript: `engine/src/actions.ts:1925` (`applyContested`).
pub(crate) fn apply_contested(state: &GameState, destination: &Location, mover: &PlayerId) -> IndexMap<Str, BattlefieldState> {
    let Location::Battlefield { id } = destination else { return (*state.battlefields).clone() };
    let Some(battlefield) = state.battlefields.get(id) else { return (*state.battlefields).clone() };
    if battlefield.controller == Some(*mover) {
        return (*state.battlefields).clone();
    }
    let mut battlefields = (*state.battlefields).clone();
    let mut contested = battlefield.clone();
    contested.contested_by = Some(*mover);
    battlefields.insert(id.clone(), contested);
    battlefields
}

/// R144 — a unit's inherent Standard Move. Costs exhausting the unit, is Main
/// Phase only, and may go base→battlefield or battlefield→base. Battlefield to
/// battlefield needs Ganking (R144.4.c / R810).
///
/// TypeScript: `engine/src/actions.ts:1950` (`standardMove`).
pub fn standard_move(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location, also_move: Option<&[Str]>) -> ActionResult {
    let also_move: &[Str] = also_move.unwrap_or(&[]);
    if state.turn.player != *player_id {
        return rejected(&RejectionReason::NotYourTurn);
    }
    if state.turn.phase != Phase::Main {
        return rejected(&RejectionReason::WrongPhase);
    }
    // R144.1.c — a standard move can't be performed during a showdown or combat.
    if state.showdown.is_some() {
        return rejected(&RejectionReason::ShowdownInProgress);
    }
    // R144.1.b — "This action cannot be performed during a Closed State": while
    // anything is on the chain (R354.1 closes the state), units stay put.
    if !state.chain.is_empty() {
        return rejected(&RejectionReason::NotOpenState);
    }

    // R144.3 — every unit in a group move is judged against the board as it
    // stands before any of them moves, and the move is one action: either all
    // of them go (R144.3.c pays every exhaust together) or none does.
    let mut movers: Vec<Str> = vec![card_id.into()];
    movers.extend(also_move.iter().filter(|id| id.as_str() != card_id).cloned());
    if movers.len() > 1 && movers.iter().collect::<HashSet<_>>().len() != movers.len() {
        return rejected(&RejectionReason::InvalidTarget);
    }
    for id in &movers {
        if let Some(reason) = standard_move_problem(state, player_id, id, destination) {
            return rejected(&reason);
        }
    }

    // Mageseeker Investigator — an opponent's unit at the destination taxes a
    // group move there: its cost for each unit beyond the first.
    let probing = crate::tasks::probing();
    let mut taxed: GameState = state.clone();
    if matches!(destination, Location::Battlefield { .. }) {
        let mut tax = Cost { energy: 0, power: IndexMap::default(), any_power: 0 };
        for permanent in state.permanents.values() {
            if !same_location(&permanent.location, destination) {
                continue;
            }
            if controller_of(state, &permanent.card_id) == *player_id {
                continue;
            }
            // A lone unit owes only a `moveTax`, which is printed on the gear that
            // has it; the layers are not asked for every unit standing there (this
            // runs for each candidate move `legalActions` tries).
            if movers.len() < 2
                && !state
                    .cards
                    .get(&permanent.card_id)
                    .is_some_and(|card| card.abilities.iter().any(|a| matches!(a, Ability::MoveTax { .. })))
            {
                continue;
            }
            for ability in abilities_of(state, &permanent.card_id).iter() {
                // Gravity Field — "Opponents must pay [1][A] to move one or more units
                // to this battlefield": once for the move, however many units make it.
                if let Ability::MoveTax { cost } = ability {
                    tax = add_costs(&tax, cost);
                }
                let Ability::GroupMoveTax { per_extra_unit } = ability else { continue };
                for _extra in 1..movers.len() {
                    tax = add_costs(&tax, per_extra_unit);
                }
            }
        }
        if tax.energy > 0 || tax.any_power > 0 || tax.power.values().any(|n| *n > 0) {
            let pool = spend(&seat_of(state, player_id).rune_pool, &tax, &PaymentPurpose::ActivateAbility { source_type: None, in_showdown: Some(false) });
            let Some(pool) = pool else { return rejected(&RejectionReason::CannotAffordCost) };
            let mut seat = seat_of(state, player_id);
            seat.rune_pool = pool;
            taxed = with_player(state, player_id, &seat);
        }
    }
    // A legality probe: the tax was the last thing that could refuse.
    if probing {
        return accepted(state);
    }

    let mut permanents = taxed.permanents.clone();
    // R144.2 — exhausting the unit is the move's cost, and R144.3 makes a group
    // move "one game action performed on multiple Units": they all become
    // exhausted at the same time, which is one `exhausted` event.
    let mut events: Vec<GameEvent> = vec![GameEvent::Exhausted { player_id: *player_id, card_ids: movers.clone() }];
    for id in &movers {
        let permanent = state.permanents.get(id).expect("checked by standardMoveProblem");
        let mut moved = permanent.clone();
        moved.exhausted = true;
        moved.location = destination.clone();
        permanents.insert(id.clone(), moved);
        events.push(GameEvent::UnitMoved {
            player_id: *player_id,
            card_id: id.clone(),
            from: permanent.location.clone(),
            to: destination.clone(),
            by: None,
            gear: None,
        });
    }
    let mut next = taxed;
    next.permanents = permanents;
    next.battlefields = apply_contested(state, destination, player_id).into();
    ok_result(next, events)
}

/// R187.9 — "Units can move here from anywhere."
///
/// TypeScript: `engine/src/actions.ts:2034` (`movableHereFromAnywhere`).
pub(crate) fn movable_here_from_anywhere(state: &GameState, battlefield_id: &str) -> bool {
    state.cards.get(battlefield_id).is_some_and(|card| {
        card.abilities
            .iter()
            .any(|ability| matches!(ability, Ability::MovePermission { permission: AbilityMovePermissionPermission::HereFromAnywhere }))
    })
}

/// Why one unit may not make this standard move, or `null` if it may.
///
/// TypeScript: `engine/src/actions.ts:2043` (`standardMoveProblem`).
pub(crate) fn standard_move_problem(state: &GameState, player_id: &PlayerId, card_id: &str, destination: &Location) -> Option<RejectionReason> {
    let card = state.cards.get(card_id);
    let permanent = state.permanents.get(card_id);
    if card.is_none() {
        return Some(RejectionReason::CardNotFound);
    }
    let Some(permanent) = permanent else { return Some(RejectionReason::NotOnBoard) };
    // R152.2 (2026-10-09) — "A Gear that is a Unit can move to a
    // Battlefield": a unit gear (Lady of Clockwork) has the Standard Move.
    if !is_unit(state, card_id) {
        return Some(RejectionReason::NotAPermanent);
    }
    if controller_of(state, &permanent.card_id) != *player_id {
        return Some(RejectionReason::SourceNotControlled);
    }
    // R144.2 — exhausting the unit is the cost, so it must be ready.
    if permanent.exhausted {
        return Some(RejectionReason::AlreadyExhausted);
    }
    // Vex, Apathetic — "They can't move it this turn."
    if movement_restricted(state, card_id, Some(destination), None) {
        return Some(RejectionReason::CannotMove);
    }
    if same_location(&permanent.location, destination) {
        return Some(RejectionReason::AlreadyThere);
    }

    let origin = &permanent.location;
    let to_own_base = matches!(destination, Location::Base { player } if player == player_id);
    let to_battlefield = matches!(destination, Location::Battlefield { id } if state.battlefields.contains_key(id));

    if !to_own_base && !to_battlefield {
        return Some(RejectionReason::InvalidDestination);
    }
    // R810.1.b — "I may move to a battlefield from another battlefield with a
    // standard move." R810.3 makes having Ganking a characteristic, so it is
    // read through the layers: Boots of Swiftness grants it by being attached
    // (R477.2.c), and a unit wearing them can gank as surely as one that prints
    // the keyword.
    //
    // R187.9 — the Baron Pit's "Units can move here from anywhere" is the one
    // battlefield that widens this from its own side.
    if let (Location::Battlefield { .. }, Location::Battlefield { id }) = (origin, destination) {
        if !has_keyword(state, card_id, Keyword::Ganking) && !movable_here_from_anywhere(state, id) {
            return Some(RejectionReason::InvalidDestination);
        }
    }
    // R447.2.a / R449.2 — a fight that already has two sides is closed to
    // anyone not in it, and so is a battlefield two other players are standing
    // on. Vacuous in a Duel; the whole point of it in a Skirmish or a War.
    if let Location::Battlefield { id } = destination {
        if closed_to_outsiders(state, id, player_id) {
            return Some(RejectionReason::InvalidDestination);
        }
    }
    None
}

/// R347.2 — the player with Focus passes; two passes in sequence close it.
///
/// TypeScript: `engine/src/actions.ts:2116` (`passFocus`).
pub fn pass_focus(state: &GameState, player_id: &PlayerId) -> ActionResult {
    let Some(showdown) = &state.showdown else { return rejected(&RejectionReason::NoShowdown) };
    if showdown.focus != *player_id {
        return rejected(&RejectionReason::NotYourFocus);
    }

    let progress = run_pass_focus(state, player_id);
    then_cleanup(ok_result(progress.state, progress.events), None)
}

/// R421 — Hide. R811.1.c.2 keeps it off the chain, so it takes effect at once;
/// a cleanup still follows because the board changed.
///
/// TypeScript: `engine/src/actions.ts:2136` (`hide`).
pub fn hide(state: &GameState, player_id: &PlayerId, card_id: &str, battlefield_id: &str, alternative_cost: Option<bool>) -> ActionResult {
    let alternative_cost = alternative_cost.unwrap_or(false);
    match run_hide(state, player_id, card_id, battlefield_id, Some(alternative_cost)) {
        HideResult::Literal(reason) => rejected(&hide_rejection(reason)),
        HideResult::HideOutcome(outcome) => then_cleanup(ok_result(outcome.state, outcome.events), None),
    }
}

/// R354–359 — playing a spell. Steps 1–6 run atomically here: the card moves to
/// the chain, targets are taken from the action, the cost is paid, and it
/// finalizes. A spell then *lingers* on the chain (R359.3) rather than resolving,
/// which is what gives the opponent a window to react.
///
/// TypeScript: `engine/src/actions.ts:2160` (`playSpell`).
pub fn play_spell(
    state: &GameState,
    player_id: &PlayerId,
    card_id: &str,
    targets: Option<&[Str]>,
    pay_optional: Option<bool>,
    pay_repeats: Option<&[i64]>,
    play_from: Option<i64>,
    modes: Option<&[i64]>,
    cost_choices: Option<&[Vec<Str>]>,
    show_off: Option<&str>,
    pay_legend: Option<bool>,
    pay_x: Option<i64>,
    exhaust_legend: Option<&str>,
    discount_power: Option<bool>,
) -> ActionResult {
    let targets: &[Str] = targets.unwrap_or(&[]);
    let pay_optional = pay_optional.unwrap_or(false);
    let pay_repeats: &[i64] = pay_repeats.unwrap_or(&[]);
    let play_from = play_from.unwrap_or(0);
    let modes: &[i64] = modes.unwrap_or(&[]);
    let cost_choices: &[Vec<Str>] = cost_choices.unwrap_or(&[]);
    // Starry-Eyed Songstress — whether the Legend's cost on spells is paid.
    let pay_legend = pay_legend.unwrap_or(false);
    // Chronobreak — how much Power "pay any amount of Power" pays.
    let pay_x = pay_x.unwrap_or(0);

    let player = seat_ref(state, player_id);
    let Some(card) = state.cards.get(card_id) else { return rejected(&RejectionReason::CardNotFound) };
    if card.r#type != CardType::Spell {
        return rejected(&RejectionReason::WrongCardType);
    }
    // R355.1.a — a choice the card (or the Legend) does not offer is no choice.
    if pay_legend && legend_spell_cost(state, player_id, card_id).is_none() {
        return rejected(&RejectionReason::NoAdditionalCost);
    }
    if pay_x < 0 {
        return rejected(&RejectionReason::NoAdditionalCost);
    }
    if pay_x > 0 && !pays_any_amount_of_power(state, card_id) {
        return rejected(&RejectionReason::NoAdditionalCost);
    }

    // R832.1.c — [Show Off], chosen as the spell is played and noted as it
    // stands now (R832.1.d.1), before any cost is paid (R832.1.c.4).
    if let Some(show_off) = show_off {
        if !show_off_choices(state, player_id, card_id).iter().any(|id| id == show_off) {
            return rejected(&RejectionReason::InvalidTarget);
        }
    }
    let shown = show_off.map(|show_off| snapshot_shown_off(state, player_id, show_off));

    // R354.1 and the rules that widen it — see `playZonesFor`. What the zone
    // changes about this play is read off it rather than branched on here.
    let Some(zone) = js_index(&play_zones_for(state, player_id, card_id), play_from) else { return rejected(&RejectionReason::NotInHand) };

    // Lilting Lullaby — "its controller can't play spells this turn"; Fallen
    // Feline — "opponents can't play spells with that name". A spell has no
    // destination, so only the restrictions that name none can bite.
    if cannot_play(state, player_id, card_id, None) {
        return rejected(&RejectionReason::CannotPlay);
    }

    // R811.1.b — the Facedown Zone grants [Reaction] on top of the card's own
    // keywords. R829.1.b.2 is the contrast: [Flow] changes the zone a spell can
    // be played from and nothing else about its timing.
    // Kai'Sa, Rebel — "your spells have [Reaction]" while she is in a showdown,
    // a timing keyword the board gives the spell as it is played.
    let mut timing_keywords: Vec<Str> = Vec::new();
    if zone.grants_reaction.is_some() {
        timing_keywords.push("reaction".into());
    }
    timing_keywords.extend(card.keywords.iter().map(serde_name));
    timing_keywords.extend(timing_grants_for(state, player_id, card_id).iter().map(serde_name));
    if !can_play_at_this_timing(state, player_id, &timing_keywords) {
        return rejected(&RejectionReason::WrongTiming);
    }
    // R338.1 — while the chain is up, only the player holding priority may act.
    if chain_exists(state) && state.priority != Some(*player_id) {
        return rejected(&RejectionReason::NotYourPriority);
    }

    let has_optional = additional_costs_of(state, card_id).iter().any(|extra| extra.optional);
    if pay_optional && !has_optional {
        return rejected(&RejectionReason::NoAdditionalCost);
    }

    // R820.1.c.3 — "Each Repeat Cost can be paid only a single time", so a
    // repeated index is not a second payment but a malformed action.
    let repeats = repeat_costs_of(state, card_id, Some(player_id));
    if pay_repeats.iter().collect::<HashSet<_>>().len() != pay_repeats.len() {
        return rejected(&RejectionReason::NoAdditionalCost);
    }
    if pay_repeats.iter().any(|&index| index < 0 || index as usize >= repeats.len()) {
        return rejected(&RejectionReason::NoAdditionalCost);
    }
    // R820.3 — one additional execution for each instance paid for. Encore's
    // "Choose two" picks that many arms for each of them (`chooseModes`).
    let picked = spell_ability(state, card_id);
    let picks = match &picked {
        Some(SpellAbilityResult::Activated { choose_modes, .. }) => choose_modes.unwrap_or(1),
        _ => 1,
    };
    let executions = (1 + pay_repeats.len() as i64) * picks;

    // "Choose one —". R820.2 makes the mode one of the Relevant Choices made as
    // the card is played, and R820.2.a lets each execution choose for itself, so
    // there is one entry per execution rather than one per card.
    let mode_count = mode_count_of(state, card_id);
    let chosen_modes: Vec<i64> = if mode_count == 0 {
        vec![0; executions.max(0) as usize]
    } else if modes.len() as i64 == executions {
        modes.to_vec()
    } else {
        return rejected(&RejectionReason::WrongModeCount);
    };
    if mode_count > 0 && chosen_modes.iter().any(|&m| m < 0 || m >= mode_count) {
        return rejected(&RejectionReason::InvalidMode);
    }
    // Curtain Call — "Choose one you haven't already chosen". Only bites when a
    // [Repeat] gives the same play more than one execution.
    let distinct_modes = match spell_ability(state, card_id) {
        Some(SpellAbilityResult::Activated { distinct_modes, .. }) | Some(SpellAbilityResult::Triggered { distinct_modes, .. }) => distinct_modes.is_some(),
        None => false,
    };
    if distinct_modes && chosen_modes.iter().collect::<HashSet<_>>().len() != chosen_modes.len() {
        return rejected(&RejectionReason::InvalidMode);
    }
    // Encore — "Choose two": different arms within each execution, in printed
    // order, the order they resolve in (R158.1).
    if picks > 1 && chosen_modes.iter().enumerate().any(|(i, &mode)| (i as i64) % picks > 0 && mode <= chosen_modes[i - 1]) {
        return rejected(&RejectionReason::InvalidMode);
    }

    // R356.1.b — a hidden card is played "ignoring its base cost", which
    // R356.1.b.3 still lets an additional cost raise back above zero.
    let spell_chosen_discount = chosen_cost_reduction(
        state,
        player_id,
        card_id,
        &ChosenCostReductionOptions {
            zone: Some(zone.clone()),
            pay_optional: Some(pay_optional),
            pay_repeats: Some(pay_repeats.to_vec()),
            pay_legend: Some(pay_legend),
        },
        cost_choices,
    );
    // R809.1.d — Deflect prices the targets, so they are part of the cost.
    // R355.9.c — an ability on the chain is a separate object from its
    // source, so choosing one (Not So Fast) does not choose the permanent
    // whose id names it.
    let priced_targets: Vec<Str> = if targets.is_empty() {
        Vec::new()
    } else {
        let all_filters: Vec<TargetFilter> = chosen_modes.iter().flat_map(|&mode| spell_targeting(state, card_id, Some(mode)).unwrap_or_default()).collect();
        targets
            .iter()
            .enumerate()
            .filter(|(index, _)| all_filters.get(*index).map_or(true, |filter| filter.r#type != TargetFilterType::SpellOnChain))
            .map(|(_, id)| id.clone())
            .collect()
    };
    // R355.1.a — the [A] over the [1] is a choice only where a cost has both.
    let discount_power = discount_power.unwrap_or(false);
    if discount_power && !discount_choice_reaches(state, player_id, card_id, pay_optional, pay_repeats) {
        return rejected(&RejectionReason::NoAdditionalCost);
    }
    let cost = total_cost_of(
        state,
        player_id,
        card_id,
        Some(&CostOptions {
            played_from: Some(zone.source),
            pay_optional: Some(pay_optional),
            pay_repeats: Some(pay_repeats.to_vec()),
            pay_legend: Some(pay_legend),
            pay_x: Some(pay_x),
            chosen_discount: spell_chosen_discount,
            ignore_base_cost: Some(zone.ignore_base_cost.is_some()),
            waive_energy: Some(zone.waive_energy.is_some()),
            reduce_energy: zone.reduce_energy,
            alternate_cost: zone.alternate_cost.clone(),
            targets: Some(priced_targets),
            destination: None,
            effect_play: None,
            decline_discount: None,
            discount_power: if discount_power { Some(true) } else { None },
        }),
    );

    let remaining_pool = spend(
        &player.rune_pool,
        &cost,
        &PaymentPurpose::PlayCard { card_type: CardType::Spell, in_showdown: Some(state.showdown.is_some()) },
    );
    let Some(remaining_pool) = remaining_pool else { return rejected(&RejectionReason::CannotAffordCost) };

    // R820.1.c.2 / R829.1.c.2 — a [Repeat] or [Flow] cost "may include both
    // resource costs and non-resource costs". The resources went through
    // `spend`; discarding, disempowering and the rest are paid the same way an
    // ability's costs are, and refuse the play if they cannot be.
    let extra_costs: Vec<AbilityCost> = non_resource_costs_of(
        state,
        player_id,
        card_id,
        Some(&NonResourceCostsOfOptions {
            zone: Some(zone.clone()),
            pay_optional: Some(pay_optional),
            pay_repeats: Some(pay_repeats.to_vec()),
            pay_legend: Some(pay_legend),
        }),
    );
    // R354 step 1 — "Move the card from its current zone to the Chain" is the
    // *first* step of playing, before R355's choices and R356's costs. Taking it
    // out of its zone here rather than at the end is what stops a discard cost
    // from being paid with the very card being played.
    // A legality probe with no other cost to pay needs none of the board after
    // them: the checks that remain read the state before the play.
    let probing = crate::tasks::probing();
    let mut after_extras: GameState;
    let mut extra_events: Vec<GameEvent>;
    if probing && extra_costs.is_empty() {
        after_extras = state.clone();
        extra_events = Vec::new();
    } else {
        let left = leave_zone(&consume_discount(state, player_id, Some(card_id), None), player_id, card_id, &zone);
        let after_zone = &left.state;
        let mut seat = seat_of(after_zone, player_id);
        seat.rune_pool = remaining_pool;
        after_extras = with_player(after_zone, player_id, &seat);
        // R421.4's reveal, if the card was coming out of a Facedown Zone.
        extra_events = left.events;
    }
    let mut choice_index = 0usize;
    let mut legend_asked = false;
    for each in &extra_costs {
        // R355.1 — one answer per cost that names something, in this order.
        let legend = legend_answer(each, exhaust_legend);
        if !legend.is_empty() {
            legend_asked = true;
        }
        let chosen = if matches!(each, AbilityCost::Chosen { .. }) {
            let answer = cost_choices.get(choice_index).cloned().unwrap_or_default();
            choice_index += 1;
            answer
        } else {
            legend
        };
        let Some(paid) = pay_ability_cost(&after_extras, each, &effect_context(player_id, card_id, targets.to_vec()), Some(&chosen)) else {
            return rejected(&RejectionReason::CannotAffordCost);
        };
        after_extras = paid.state;
        extra_events.extend(paid.events);
    }
    if cost_choices.len() > choice_index || (exhaust_legend.is_some() && !legend_asked) {
        return rejected(&RejectionReason::WrongCostChoiceCount);
    }

    // R811.1.d.2 — the choices a hidden spell's exception let it make away from
    // the battlefield it was played from; the rest are held there (R359.3.e.2.a).
    let hidden_at = hidden_battlefield_of(&zone);
    let mut hidden_free: Vec<i64> = Vec::new();
    // R355.5/R355.8 — a spell's choices are made as it is played, and each one
    // has to be valid for the filter the card names in that position.
    if spell_targeting(state, card_id, chosen_modes.first().copied()).is_some() {
        // Each execution's choices are judged on their own. R820.2.a is explicit
        // that a repeat "may choose the same target or a different one", so the
        // no-reusing-an-object rule binds inside one execution and not across two.
        // The stride is per-execution rather than fixed: two modes of the same card
        // can want different numbers of things.
        let mut offset = 0usize;
        for &mode in &chosen_modes {
            let filters = spell_targeting(state, card_id, Some(mode)).unwrap_or_default();
            let mut chosen: Vec<Str> = Vec::new();
            for (index, filter) in filters.iter().enumerate() {
                let Some(target_id) = targets.get(offset + index) else { return rejected(&RejectionReason::WrongTargetCount) };
                // R811.1.d.2 — a hidden spell chooses at the battlefield it was
                // played from, one target at a time (R811.1.d.4).
                let legal = legal_targets(state, player_id, filter, Some(card_id), None, None, None, Some(&chosen));
                let legal = narrow_to_hidden_battlefield(state, &legal, hidden_at.as_deref(), false);
                // One choice of several objects ("two friendly units", "up to 2") is
                // authored as a filter each, so two filters cannot both be answered
                // with the same object. Declining is not an object, so Flash's "up to
                // 2" may decline both of its choices (R355.13). A filter marked
                // `again` is a separate instruction's own choice (Falling Star's
                // second "Deal 3 to a unit") and may repeat an earlier one.
                if !legal.contains(target_id) || (target_id != NO_TARGET && filter.again.is_none() && chosen.contains(target_id)) {
                    return rejected(&RejectionReason::InvalidTarget);
                }
                // Narrowed, it stands there; one elsewhere was chosen under the exception.
                if let Some(hidden_at) = &hidden_at {
                    if target_id != NO_TARGET && !at_hidden_battlefield(state, target_id, hidden_at) {
                        hidden_free.push((offset + index) as i64);
                    }
                }
                chosen.push(target_id.clone());
            }
            offset += filters.len();
        }
        if targets.len() != offset {
            return rejected(&RejectionReason::WrongTargetCount);
        }
    } else {
        for target_id in targets {
            let is_on_board = state.permanents.contains_key(target_id);
            let is_on_chain = state.chain.iter().any(|item| matches!(item, ChainItem::Spell { card_id, .. } if card_id == target_id));
            if !is_on_board && !is_on_chain {
                return rejected(&RejectionReason::InvalidTarget);
            }
        }
    }

    // A legality probe: nothing past this point can refuse (`tasks::Probing`).
    if probing {
        return accepted(state);
    }

    let paid_with: Vec<Str> = cost_choices.iter().flatten().cloned().collect();
    let banish_this = state.cards.get(card_id).is_some_and(|card| card.abilities.iter().any(|a| matches!(a, Ability::Activated { banish_this: Some(_), .. })));
    let item = ChainItem::Spell {
        card_id: card_id.into(),
        controller: *player_id,
        targets: targets.to_vec(),
        paid_additional_cost: if pay_optional { Some(True) } else { None },
        paid_with: if paid_with.is_empty() { None } else { Some(paid_with) },
        // R820.3 — how many *additional* times the instructions run.
        repeats: if pay_repeats.is_empty() { None } else { Some(pay_repeats.len() as i64) },
        // Chronobreak — what its "pay any amount of Power" paid.
        paid_x: if pays_any_amount_of_power(state, card_id) { Some(pay_x) } else { None },
        modes: if mode_count > 0 { Some(chosen_modes.clone()) } else { None },
        // R829.1.b.1 — the replacement belongs to this play, so the chain
        // item is what carries it off the chain.
        banish_on_leave: if zone.banish_on_leave.is_some() || banish_this { Some(True) } else { None },
        recycle_on_leave: if zone.recycle_on_leave.is_some() { Some(True) } else { None },
        // Forgotten Library's "if you spent", read as the spell completes.
        spent_energy: Some(cost.energy),
        played_from: Some(zone.source),
        // R811.1.d.2 — where it was played from: its targets are held
        // there (R359.3.e.2.a), and a unit it plays goes there (R811.1.d.5).
        hidden_at,
        hidden_free: if hidden_free.is_empty() { None } else { Some(hidden_free) },
        // R832.1.d.1 — what it showed off, as it was when shown.
        shown_off: shown.clone(),
    };
    // Built on `afterExtras`, the state the costs left, as the unit path is:
    // the unit a kill cost took stays dead. The spell is the newest item
    // here. What its costs raised (the Deathknell of a unit killed to pay)
    // is harvested once the play is done (`run_tasks`) and appended above it,
    // which is R354's order: the card is on the chain from step 1, before
    // R357 pays, so a trigger the payment raises is newer, finalized after
    // it (R337.1.b) and resolved first (R340.1), as R818.1.c.1 says of an
    // activated ability.
    let mut next = after_extras.clone();
    next.chain.push(item);
    // Temporal Portal — "the next spell you play this turn": spent by this
    // one whether or not its [Repeat] was paid.
    next.modifiers.retain(|m| !(m.target_id == pid(player_id) && matches!(m.modification, Modification::NextSpellRepeat { .. })));
    // R337.4 — the controller of the newest item receives priority; the
    // chain only resolves once both players pass in sequence (R339).
    next.priority = Some(*player_id);
    next.priority_passes = 0;
    next.played_this_turn = record_finalized(&after_extras, player_id, card_id).into();

    let mut events = show_off_events(player_id, card_id, shown.as_ref());
    events.push(GameEvent::CostPaid { player_id: *player_id, card_id: card_id.into(), cost: cost.clone(), for_ability: None });
    // Costs of one play are paid as one: what they exhaust goes together.
    events.extend(exhausted_together(&extra_events));
    events.push(GameEvent::SpellPlayed { player_id: *player_id, card_id: card_id.into(), from: Some(zone.source), spent_energy: Some(cost.energy) });
    ok_result(next, events)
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
pub(crate) fn still_legal_targets(state: &GameState, item: &StillLegalTargetsItem) -> Vec<Str> {
    let modes: Vec<i64> = item.modes.clone().unwrap_or_else(|| vec![0; (1 + item.repeats.unwrap_or(0)).max(0) as usize]);
    let mut out = item.targets.clone();
    let mut offset = 0usize;
    for mode in modes {
        let filters = spell_targeting(state, &item.card_id, Some(mode)).unwrap_or_default();
        for (index, filter) in filters.iter().enumerate() {
            let Some(id) = item.targets.get(offset + index) else { continue };
            if id == NO_TARGET {
                continue;
            }
            // R359.3.e.2.a — played from facedown, a target chosen at that
            // battlefield is illegal once it has moved away (R811.1.d.2).
            if left_hidden_battlefield(state, item.hidden_at.as_deref(), item.hidden_free.as_deref(), offset + index, id, false) {
                out[offset + index] = NO_TARGET.into();
                continue;
            }
            let so_far = js_slice(&item.targets, offset, offset + index);
            let legal = legal_targets(state, &item.controller, filter, Some(&item.card_id), None, None, None, Some(&so_far));
            if !legal.contains(id) {
                out[offset + index] = NO_TARGET.into();
            }
        }
        offset += filters.len();
    }
    out
}

/// The same check for an ability on the chain (R376.3, R383.3: abilities
/// resolve as spells do). Windsinger's "return another unit … with 3 [M] or
/// less" must not return a unit pumped past 3 in response. Only targets laid
/// out one per filter are rechecked: an ability whose first target is the
/// triggering event's subject, or one with modes, keeps its targets as chosen.
///
/// TypeScript: `engine/src/actions.ts:2520` (`stillLegalAbilityTargets`).
pub(crate) fn still_legal_ability_targets(state: &GameState, item: &TriggerTargetChoicesItem) -> Vec<Str> {
    let Some(targeting) = &item.ability.targeting else { return item.targets.clone() };
    if item.ability.targets_subject.is_some() || item.ability.modes.is_some() {
        return item.targets.clone();
    }
    let filters = &targeting.filters;
    let source_id = &item.source_id;
    let source_gone = !state.permanents.contains_key(source_id);
    // A source that has left the board (a Deathknell) keeps its choices: its
    // filters that read the source's position would fail for no rules reason.
    // Except a hidden permanent's play effect, which R811.1.d.3.a has
    // mistarget then: where it was played was its source's to say.
    if source_gone && item.hidden_at.is_none() {
        return item.targets.clone();
    }
    let mut out = item.targets.clone();
    for (index, filter) in filters.iter().enumerate() {
        let Some(id) = item.targets.get(index) else { continue };
        if id == NO_TARGET {
            continue;
        }
        // R811.1.d.3, R359.3.e.2.a — a target held to the battlefield it was
        // played to is illegal once it has moved away, or the source has gone.
        if left_hidden_battlefield(state, item.hidden_at.as_deref(), item.hidden_free.as_deref(), index, id, source_gone) {
            out[index] = NO_TARGET.into();
            continue;
        }
        if source_gone {
            continue;
        }
        let so_far = js_slice(&item.targets, 0, index);
        let legal = legal_targets(
            state,
            &item.controller,
            filter,
            Some(source_id),
            item.event_location.as_ref(),
            item.move_endpoints.as_deref(),
            item.event_subjects.as_deref(),
            Some(&so_far),
        );
        if !legal.contains(id) {
            out[index] = NO_TARGET.into();
        }
    }
    out
}

/// R406.1 / R359.3.e — the same check for an activated ability, whose choices are
/// always laid out one per filter of the arm it took. A filter that reads a source
/// no longer on the board fails: R359.3.f.2.a makes that referent null, and what
/// is based on it is ignored. Nothing about this needs the source otherwise
/// (R355.9.c), so a filter that does not read it stands.
///
/// TypeScript: `stillLegalActivatedTargets` in `engine/src/actions.ts`.
fn still_legal_activated_targets(state: &GameState, item: &ChainItem) -> Vec<Str> {
    let ChainItem::Ability { source_id, ability, controller, targets, mode, .. } = item else {
        return chain_item_targets(item).clone();
    };
    let arm = mode_of(&activated_mode_input(ability), Some(mode.unwrap_or(0)));
    let mut out = targets.clone();
    let Some(targeting) = arm.targeting else { return out };
    for (index, filter) in targeting.filters.iter().enumerate() {
        let Some(id) = targets.get(index) else { continue };
        if id == NO_TARGET {
            continue;
        }
        let so_far = js_slice(targets, 0, index);
        let legal = legal_targets(state, controller, filter, Some(source_id), None, None, None, Some(&so_far));
        if !legal.contains(id) {
            out[index] = NO_TARGET.into();
        }
    }
    out
}

/// R806 / R813 — a spell needs [Reaction] to be played while the chain is up
/// (a Closed State), and [Action] or [Reaction] during a showdown. Otherwise it
/// needs a Neutral Open State on its controller's own Main Phase.
///
/// TypeScript: `engine/src/actions.ts:2545` (`canPlayAtThisTiming`).
pub(crate) fn can_play_at_this_timing(state: &GameState, player_id: &PlayerId, keywords: &[Str]) -> bool {
    let has = |keyword: &str| keywords.iter().any(|each| each == keyword);
    if chain_exists(state) {
        return has("reaction");
    }
    if state.showdown.is_some() {
        return has("reaction") || has("action");
    }
    state.turn.player == *player_id && state.turn.phase == Phase::Main
}

/// R339/R340 — passing priority. Once both players pass in sequence the newest
/// finalized item resolves; the chain is LIFO.
///
/// TypeScript: `engine/src/actions.ts:2561` (`passPriority`).
pub fn pass_priority(state: &GameState, player_id: &PlayerId) -> ActionResult {
    if !chain_exists(state) {
        return rejected(&RejectionReason::NoShowdown);
    }
    if state.priority != Some(*player_id) {
        return rejected(&RejectionReason::NotYourPriority);
    }

    // R338.1.b.1 — "passes Priority to the next Player in Turn Order".
    let next = next_in_turn_order(state, player_id);
    let mut events: Vec<GameEvent> = vec![GameEvent::PriorityPassed { player_id: *player_id }];
    let passes = state.priority_passes + 1;

    // R339.1 — the item resolves only once *every* player has passed in
    // sequence, which is one pass per seat rather than two.
    if passes < state.turn_order.len() as i64 {
        let mut passed = state.clone();
        passed.priority = Some(next);
        passed.priority_passes = passes;
        return ok_result(passed, events);
    }

    let Some(item) = newest_item(state) else { return rejected(&RejectionReason::NoShowdown) };

    let source_id = chain_item_id(&item);
    let card = state.cards.get(&source_id);
    let mut current: GameState = state.clone();
    current.chain.pop();

    if card.is_some() {
        // A trigger carries its own ability; a spell's rules text is its first.
        // Both are read through the layers rather than off the printed card, so
        // copied rules text and keyword shorthand are as real as printed text.
        // A spell's rules text is its first *resolving* ability. Cards now carry
        // non-resolving ones too — play permissions, additional costs, cost
        // modifiers — and those can be printed above the text that does the work.
        //
        // Neither a passive (read live by the layer pipeline) nor a play permission
        // (read off a card in hand) ever resolves, so both contribute nothing here
        // even if one is somehow reached.
        let resolving: Option<ModeOfAbility> = match &item {
            ChainItem::Trigger { ability, .. } => Some(triggered_mode_input(ability)),
            ChainItem::Ability { ability, .. } => Some(activated_mode_input(ability)),
            ChainItem::Spell { .. } => abilities_of(&current, &source_id).iter().find_map(spell_ability_of).map(|ability| spell_mode_input(&ability)),
        };

        // R820.1.d — "execute the instructions of this chain item one additional
        // time during resolution", once per [Repeat] cost paid. Expressed as a
        // `seq` rather than a loop because an execution can stop mid-way to ask
        // (R321): `seq` folds its remaining steps into the paused effect, so the
        // second execution waits for the first to finish answering.
        //
        // R820.2.a lets each execution choose for itself — both its mode and its
        // targets — so the later copies read later slices of the same flat
        // `targets` list, and the offsets are accumulated rather than a fixed
        // stride: two modes of the same card can want different numbers of things.
        let chosen_modes: Vec<i64> = match &item {
            ChainItem::Spell { modes, repeats, .. } => modes.clone().unwrap_or_else(|| vec![0; (1 + repeats.unwrap_or(0)).max(0) as usize]),
            ChainItem::Trigger { mode, .. } | ChainItem::Ability { mode, .. } => vec![mode.unwrap_or(0)],
        };

        let mut steps: Vec<Effect> = Vec::new();
        let mut offset = 0i64;
        for mode in chosen_modes {
            let Some(resolving) = &resolving else { break };
            let arm = mode_of(resolving, Some(mode));
            steps.push(crate::abilities::shift_targets(&arm.effect, offset));
            offset += arm.targeting.map_or(0, |t| t.filters.len() as i64);
        }
        // R420.4.a — "when you play a spell" waits for the end of its resolution,
        // and a countered spell never gets here. Last in the sequence, so a spell
        // that stops to ask is not complete until it has its answers.
        let body: Effect = if steps.len() == 1 { steps.remove(0) } else { Effect::Seq { steps } };
        let effect: Effect = match &item {
            ChainItem::Spell { controller, card_id, played_from, spent_energy, .. } => Effect::Seq {
                steps: vec![body, Effect::SpellCompleted { player: *controller, card_id: card_id.clone(), from: *played_from, spent_energy: *spent_energy }],
            },
            ChainItem::Trigger { .. } | ChainItem::Ability { .. } => body,
        };

        let source_location = source_location_of(&current, &item);

        // R359.3.e — a spell's targets are judged again as it resolves.
        let targets = match &item {
            ChainItem::Spell { .. } => still_legal_targets(&current, &spell_of(&item).expect("a spell")),
            ChainItem::Trigger { .. } => still_legal_ability_targets(&current, &trigger_of(&item).expect("a trigger")),
            ChainItem::Ability { .. } => still_legal_activated_targets(&current, &item),
        };
        let mut context = effect_context(&chain_item_controller(&item), &source_id, targets);
        context.source_location = source_location;
        match &item {
            ChainItem::Trigger { event_location, move_endpoints, cost_choices, source_alone, hidden_at, .. } => {
                // Lonely Poro — whether the source died alone. Not declared on
                // `EffectContext` in TypeScript but passed all the same; the
                // generated type carries it (sim/referee/rust-types.ts).
                if let Some(alone) = source_alone {
                    context.source_alone = Some(*alone);
                }
                // "There" — the battlefield the inciting event named, which is not
                // always where the source is (Deceiver's is a Legend, and R107.4.b puts
                // the Legend Zone nowhere).
                if let Some(event_location) = event_location {
                    context.event_location = Some(event_location.clone());
                }
                // Lillia, Fae Fawn — "there" is where the move started (R359.3.f.3).
                if let Some(origin) = move_endpoints.as_ref().and_then(|ends| ends.first()) {
                    context.move_origin = Some(origin.clone());
                }
                // A permanent's play effect reads what the costs of playing it named
                // (`PermanentState.paidWith`): Spirit of the Forge's returned gear.
                if let Some(paid_with) = current.permanents.get(&source_id).and_then(|permanent| permanent.paid_with.clone()) {
                    context.paid_with = Some(paid_with);
                }
                // What a trigger's choosing costs named, read the same way.
                if let Some(cost_choices) = cost_choices {
                    if cost_choices.iter().any(|each| !each.is_empty()) {
                        context.paid_with = Some(cost_choices.iter().flatten().cloned().collect());
                    }
                }
                // R811.1.d.5 — a unit a hidden permanent's play effect plays goes
                // to the battlefield it was played to.
                if let Some(hidden_at) = hidden_at {
                    context.hidden_at = Some(hidden_at.clone());
                }
            }
            ChainItem::Spell { paid_additional_cost, paid_x, paid_with, played_from, hidden_at, .. } => {
                if paid_additional_cost.is_some() {
                    context.paid_additional_cost = Some(true);
                }
                if let Some(paid_x) = paid_x {
                    context.paid_x = Some(*paid_x);
                }
                if let Some(paid_with) = paid_with {
                    context.paid_with = Some(paid_with.clone());
                }
                if let Some(played_from) = played_from {
                    context.played_from = Some(*played_from);
                }
                if let Some(hidden_at) = hidden_at {
                    context.hidden_at = Some(hidden_at.clone());
                }
            }
            // Its choices are its targets and its mode; nothing else carries over.
            ChainItem::Ability { .. } => {}
        }
        // R832.1.d (2026-10-09) — what this play showed off: the spell's own,
        // or its source's for a unit's trigger (noted as it triggered).
        if let Some(shown_off) = chain_item_shown_off(&item) {
            context.shown_off = Some(shown_off.clone());
        }

        let outcome = execute(&current, &effect, &context);
        // An effect that stopped to ask leaves the rest of itself on the queue.
        let parked = park(&outcome);
        current = parked.state;
        events.extend(parked.events);

        match &item {
            ChainItem::Spell { controller, card_id, .. } => {
                // R359.3.d — a resolved spell leaves the chain. Where it goes is
                // `leaveChain`'s business, not this step's.
                let left = leave_chain(&current, &item, &ChainExit::Resolved);
                current = left.state;
                events.push(GameEvent::SpellResolved { player_id: *controller, card_id: card_id.clone() });
                events.extend(left.events);
            }
            ChainItem::Trigger { controller, .. } => {
                events.push(GameEvent::TriggerResolved { player_id: *controller, card_id: source_id.clone() });
            }
            // R377.2.a — this is the moment "using" or "playing" it is fulfilled.
            ChainItem::Ability { controller, ability, .. } => {
                events.push(GameEvent::AbilityResolved { player_id: *controller, card_id: source_id.clone(), energy_cost: base_energy_cost(&ability.costs) });
            }
        }
    }

    // R424.1.a.3 — the Revealed state "lasts until the resolution of that spell
    // or ability finishes". This is that moment, so it ends here rather than
    // lingering into whatever resolves next.
    if !current.revealed.is_empty() {
        current.revealed = Vec::new().into();
    }

    // R340.2/340.4 — an empty chain reopens the state; otherwise the controller
    // of the new top item receives priority.
    let still_up = !current.chain.is_empty();
    current.priority = if still_up { current.chain.last().map(chain_item_controller) } else { None };
    current.priority_passes = 0;
    // R346 — "When the last item on the chain resolves and the turn returns to
    // an Open State during a Showdown, Focus passes, and the next Player gains
    // both Focus and Priority." Only for a chain a play opened (R346.1).
    if !still_up {
        if let Some(showdown) = current.showdown.clone().filter(|showdown| showdown.focus_pass_on_close.is_some()) {
            let mut showdown = showdown;
            showdown.focus_pass_on_close = None;
            showdown.focus = next_in_turn_order(&current, &showdown.focus);
            showdown.consecutive_passes = 0;
            current.showdown = Some(showdown);
        }
    }

    await_decisions(then_cleanup(ok_result(current, events), None))
}

/// TypeScript: `engine/src/actions.ts:2744` (`endTurn`).
pub fn end_turn(state: &GameState, player_id: &PlayerId) -> ActionResult {
    if state.turn.player != *player_id {
        return rejected(&RejectionReason::NotYourTurn);
    }
    // A showdown or an unresolved chain has to settle before the turn can end.
    if state.showdown.is_some() || chain_exists(state) {
        return rejected(&RejectionReason::ShowdownInProgress);
    }

    // R317 — ending the turn queues its first step and lets the driver walk the
    // rest, pausing at any step that raises a trigger (R335) or needs a decision.
    let worked = run_tasks(&enqueue(state, &[Task::TurnStep { player: *player_id, step: TurnStep::Ending, number: state.turn.number }]), None);
    ok_result(worked.state, worked.events)
}

/// Performs the game action a paid `chosen` cost names, on what it named.
///
/// TypeScript: `engine/src/actions.ts:2770` (`performChosenCost`).
pub(crate) fn perform_chosen_cost(state: &GameState, controller: &PlayerId, does: &AbilityCostChosenDoes, chosen: &[Str]) -> PerformChosenCostResult {
    let player = seat_of(state, controller);

    match does {
        // R422 — from hand to trash, in the order the player named them.
        AbilityCostChosenDoes::Discard => {
            let mut seat = player.clone();
            seat.hand = player.hand.iter().filter(|card_id| !chosen.contains(card_id)).cloned().collect();
            let landed = into_trash(state, &player, chosen);
            seat.trash = landed.trash.into();
            seat.banished = landed.banished.into();
            let mut events: Vec<GameEvent> = chosen.iter().map(|card_id| GameEvent::CardDiscarded { player_id: *controller, card_id: card_id.clone() }).collect();
            // Endless Riches — banished instead: a banish (Master of Shadows).
            events.extend(banished_instead_of_trash(state, controller, chosen));
            PerformChosenCostResult { state: with_player(state, controller, &seat), events }
        }

        // R412 — a real kill, so death replacements and Deathknells all apply.
        //
        // R372's "the controller of the object being acted on determines the
        // order" cannot be *asked* here: a cost is paid partway through playing a
        // card, and R355 leaves nowhere to stop. Two replacements racing for one
        // death therefore resolve in printed order rather than the controller's.
        // Written up as a deviation; it needs one unit carrying two of them.
        AbilityCostChosenDoes::Kill => {
            let mut picks: IndexMap<Str, Str> = IndexMap::default();
            let mut outcome = kill_units(state, chosen, Some(&picks));
            while let Some(choice) = &outcome.choice {
                picks.insert(choice.card_id.clone(), choice.options[0].source_id.clone());
                outcome = kill_units(state, chosen, Some(&picks));
            }
            PerformChosenCostResult { state: outcome.state, events: outcome.events }
        }

        AbilityCostChosenDoes::Exhaust => {
            let mut permanents = state.permanents.clone();
            // R414.1.b — only what was ready becomes exhausted (the pool offers
            // nothing else, `choicePoolFor`).
            let mut became: Vec<Str> = Vec::new();
            for card_id in chosen {
                let Some(permanent) = permanents.get_mut(card_id) else { continue };
                if !permanent.exhausted {
                    became.push(card_id.clone());
                }
                permanent.exhausted = true;
            }
            let mut next = state.clone();
            next.permanents = permanents;
            // One cost, paid at once: everything it named is exhausted together.
            let events = if became.is_empty() { Vec::new() } else { vec![GameEvent::Exhausted { player_id: *controller, card_ids: became }] };
            PerformChosenCostResult { state: next, events }
        }

        // R701–705 — spending a buff is removing it. Kraken Hunter spends several
        // at once, one from each of several units.
        AbilityCostChosenDoes::SpendBuff => {
            let mut permanents = state.permanents.clone();
            for card_id in chosen {
                let Some(permanent) = permanents.get_mut(card_id) else { continue };
                // An extra buff (Lee Sin, Ascetic) is spent before the first.
                if permanent.extra_buffs.unwrap_or(0) > 0 {
                    permanent.extra_buffs = permanent.extra_buffs.map(|n| n - 1);
                    continue;
                }
                permanent.buffed = None;
            }
            let mut next = state.clone();
            next.permanents = permanents;
            // Fae Dragon — "When you spend a buff": one event per buff spent.
            let events = chosen
                .iter()
                .filter(|card_id| state.permanents.contains_key(*card_id))
                .map(|card_id| GameEvent::BuffSpent { player_id: *controller, card_id: card_id.clone() })
                .collect();
            PerformChosenCostResult { state: next, events }
        }

        // R416.1 — recycled cards go to the bottom of the Main Deck, in the order
        // the player named them.
        AbilityCostChosenDoes::Recycle => {
            let mut seat = player.clone();
            seat.trash = player.trash.iter().filter(|card_id| !chosen.contains(card_id)).cloned().collect();
            seat.main_deck.extend(chosen.iter().cloned());
            PerformChosenCostResult {
                state: with_player(state, controller, &seat),
                events: chosen.iter().map(|card_id| GameEvent::CardRecycled { player_id: *controller, card_id: card_id.clone() }).collect(),
            }
        }

        // R427 — Iron Revenant's "Banish a unit or gear from your trash": each
        // named card goes from its owner's trash to their Banishment. R427.2.a: a
        // banish is not a kill, so nothing dies. Master of Shadows' "when you
        // banish a card you own" sees each one.
        AbilityCostChosenDoes::Banish => {
            let mut current = state.clone();
            let mut events: Vec<GameEvent> = Vec::new();
            for card_id in chosen {
                let owner = current.turn_order.iter().find(|id| current.players.get(pid(id)).is_some_and(|seat| seat.trash.contains(card_id))).copied();
                let Some(owner) = owner else { continue };
                let mut seat = seat_of(&current, &owner);
                seat.trash.retain(|id| id != card_id);
                seat.banished.push(card_id.clone());
                current = with_player(&current, &owner, &seat);
                events.push(GameEvent::Banished { player_id: owner, card_id: card_id.clone() });
            }
            PerformChosenCostResult { state: current, events }
        }

        // R56 — the *owner's* hand, which need not be the controller's.
        AbilityCostChosenDoes::ReturnToHand => {
            let mut current = state.clone();
            let mut events: Vec<GameEvent> = Vec::new();
            for card_id in chosen {
                let Some(permanent) = current.permanents.get(card_id).cloned() else { continue };
                let owner = owner_of(&permanent);
                current.permanents.shift_remove(card_id);
                // R186.1 — a token put into a hand ceases to exist.
                let token = current.cards.get(card_id).is_some_and(|card| card.is_token.is_some());
                let mut seat = seat_of(&current, &owner);
                if !token {
                    seat.hand.push(card_id.clone());
                }
                current.players.insert(pid(&owner).into(), seat);
                events.push(GameEvent::ReturnedToHand { player_id: owner, card_id: card_id.clone(), from: Some(permanent.location.clone()) });
            }
            // R124.1 — off the board, nothing tracked on them carries over.
            // Runeblade Anvil — returned as a cost, it has still left the board.
            let forgotten = forget_departed(state, &current);
            let left = left_board_events(state, &current, &events);
            events.extend(left);
            PerformChosenCostResult { state: forgotten, events }
        }
    }
}

/// What a "pay" cost comes to as it is paid: the printed amount less the
/// reductions the cost itself names (R356.4), Energy only and never below zero.
/// Shared with [Weaponmaster], which prices an Equip cost "as though that Equip
/// ability was being activated" (R821.1.c.2) without activating it.
///
/// TypeScript: `engine/src/actions.ts:2942` (`owedOn`).
pub fn owed_on(state: &GameState, cost: &OwedOnCost, context: &EffectContext) -> Cost {
    let controller = context.controller;
    let less = match &cost.less_per_friendly {
        None => 0,
        Some(keyword) => state
            .permanents
            .values()
            // R477.1.a — friendly is who controls it now, not who it came in with.
            .filter(|permanent| controller_of(state, &permanent.card_id) == controller && is_unit(state, &permanent.card_id) && keywords_of(state, &permanent.card_id).contains(keyword))
            .count() as i64,
    };
    let runes_off = if cost.less_per_rune.is_some() { seat_of(state, &controller).runes.len() as i64 } else { 0 };
    // Hextech Gauntlets — "reduced by the Might of the unit you choose".
    let chosen_unit = cost.less_by_might_of_target.and_then(|index| js_index(&context.targets, index));
    let might_off = match &chosen_unit {
        Some(unit) if state.permanents.contains_key(unit) => might_of(state, unit).max(0),
        _ => 0,
    };
    // Baccai Sandspinner — "costs [3] less if you control 4 or fewer runes".
    let if_off = match &cost.less_if {
        Some(less_if) if crate::conditions::holds(state, &less_if.when, &condition_context(context)) => less_if.energy,
        _ => 0,
    };
    let off = less + runes_off + if_off + might_off;
    if off == 0 {
        cost.cost.clone()
    } else {
        let mut owed = cost.cost.clone();
        owed.energy = (cost.cost.energy - off).max(0);
        owed
    }
}

/// Pays one ability cost, or returns undefined if it can't be paid. Only rune
/// sources are handled so far — recycling a main-deck card as a cost (Ekko,
/// Recurrent's "Recycle me") needs permanents to be recyclable first.
///
/// TypeScript: `engine/src/actions.ts:2973` (`payAbilityCost`).
pub fn pay_ability_cost(state: &GameState, cost: &AbilityCost, context: &EffectContext, chosen: Option<&[Str]>) -> Option<PayAbilityCostResult> {
    // R355.1 — what this cost's `chosen` entry named, if it names anything.
    let chosen: &[Str] = chosen.unwrap_or(&[]);
    let controller = context.controller;
    let source_id = context.source_id.as_str();
    let player = seat_of(state, &controller);
    let rune = state.runes.get(source_id);
    let permanent = state.permanents.get(source_id);
    let result = |state: GameState, events: Vec<GameEvent>| Some(PayAbilityCostResult { state, events });

    match cost {
        // R414.1.b — an already-exhausted object can't be exhausted again. Runes
        // and permanents both track this, so either can pay it.
        // R383.3.b — "pay [1]" written into the front of a triggered ability's
        // effect is that ability's base cost, so it is paid to finalize.
        AbilityCost::Pay { .. } => {
            let owed = owed_on(state, &pay_cost_of(cost).expect("a pay cost"), context);
            let remaining = spend(
                &player.rune_pool,
                &owed,
                &PaymentPurpose::ActivateAbility {
                    // Fire Below the Mountain — "…or use gear abilities". The source's
                    // type is what a restriction naming a type's own abilities asks for.
                    source_type: state.cards.get(source_id).map(|card| card.r#type),
                    in_showdown: Some(state.showdown.is_some()),
                },
            )?;
            let mut seat = player.clone();
            seat.rune_pool = remaining;
            result(
                with_player(state, &controller, &seat),
                vec![GameEvent::CostPaid { player_id: controller, card_id: source_id.into(), cost: owed, for_ability: Some(True) }],
            )
        }

        // R728 — XP is a plain number on the player, so the cost is a subtraction
        // that fails when the player is short.
        AbilityCost::SpendXP { amount } => {
            if player.xp < *amount {
                return None;
            }
            let mut seat = player.clone();
            seat.xp = player.xp - amount;
            result(with_player(state, &controller, &seat), vec![GameEvent::XpGained { player_id: controller, amount: -amount }])
        }

        // R701–705 — "Spend my buff". The buff is the cost, so an unbuffed source
        // simply cannot pay it.
        AbilityCost::SpendBuff {} => {
            let permanent = permanent.filter(|permanent| permanent.buffed.is_some())?;
            // Fae Dragon — "When you spend a buff".
            let spent = vec![GameEvent::BuffSpent { player_id: controller, card_id: source_id.into() }];
            let mut next = state.clone();
            let mut updated = permanent.clone();
            if permanent.extra_buffs.unwrap_or(0) > 0 {
                updated.extra_buffs = permanent.extra_buffs.map(|n| n - 1);
            } else {
                updated.buffed = None;
            }
            next.permanents.insert(source_id.into(), updated);
            result(next, spent)
        }

        // R442.1.a — an unempowered source cannot pay this; as a cost that is a
        // refusal, where R442.1.a.1 makes the *effect* silently do nothing.
        AbilityCost::DisempowerSelf {} => {
            // R107.4.c — Heart of the Tempest's "Disempower me" is paid by a Legend,
            // whose status lives on its player.
            // An added legend (R107.4.d.1) keeps its own (`withLegendStatus`).
            if legend_seat(state, Some(source_id)).is_some() {
                if !legend_empowered(state, source_id) {
                    return None;
                }
                return result(
                    with_legend_status(state, source_id, &WithLegendStatusStatus { exhausted: None, empowered: Some(false) }),
                    vec![GameEvent::Disempowered { player_id: controller, card_id: source_id.into() }],
                );
            }
            let permanent = permanent.filter(|permanent| permanent.empowered.is_some())?;
            let mut updated = permanent.clone();
            updated.empowered = None;
            updated.empower_count = None;
            let mut next = state.clone();
            next.permanents.insert(source_id.into(), updated);
            result(next, vec![GameEvent::Disempowered { player_id: controller, card_id: source_id.into() }])
        }

        // R355.1 — the choice was made as the card was played, so paying is a
        // matter of checking what was named and then performing the game action.
        //
        // The pool is read from the state *as it stands now*, which is after R354
        // step 1 has emptied the played card's zone. That is what stops "discard 1
        // as an additional cost" from being paid with the very card being played.
        AbilityCost::Chosen { does, count, .. } => {
            let pool = choice_pool_for(state, &controller, &chosen_cost_of(cost).expect("a chosen cost"), source_id);
            // R355.8 — "any number" includes none, so only a stated count is checked.
            if let Some(count) = count_of(count) {
                if chosen.len() as i64 != count {
                    return None;
                }
            }
            // R355.5.a — one object cannot answer the same choice twice.
            if chosen.iter().collect::<HashSet<_>>().len() != chosen.len() {
                return None;
            }
            if chosen.iter().any(|card_id| !pool.contains(card_id)) {
                return None;
            }
            let performed = perform_chosen_cost(state, &controller, does, chosen);
            result(performed.state, performed.events)
        }

        // R107.4.c — the Legend's exhausted state lives on the player, since it
        // has no permanent to carry one.
        AbilityCost::ExhaustLegend { legend } => {
            // R355.10.g (2026-10-09) — "your legend": with a second legend in the
            // zone (Neeko, Blending In) its controller chooses which, named by the
            // play or activation (`exhaustLegend`, passed here as `chosen`). Not
            // named, the first ready one pays: the Champion Legend, then an added
            // one. "Exhaust me" on a legend (`cost.legend`) is that legend alone.
            let named = legend.clone().or_else(|| chosen.first().cloned());
            let legend_id = match named {
                None => legends_in(&player).into_iter().find(|id| !legend_exhausted(state, id)),
                Some(named) => {
                    if legends_in(&player).contains(&named) && !legend_exhausted(state, &named) {
                        Some(named)
                    } else {
                        None
                    }
                }
            }?;
            result(
                with_legend_status(state, &legend_id, &WithLegendStatusStatus { exhausted: Some(true), empowered: None }),
                vec![GameEvent::ObjectExhausted { player_id: controller, card_id: legend_id.clone() }],
            )
        }

        AbilityCost::ExhaustSelf {} => {
            if let Some(rune) = rune {
                if rune.exhausted {
                    return None;
                }
                let mut next = state.clone();
                let mut updated = rune.clone();
                updated.exhausted = true;
                next.runes.insert(source_id.into(), updated);
                return result(next, Vec::new());
            }
            // R107.4.c — the Champion Legend has no permanent, so its exhausted
            // state lives on the player. Gloomist pays with it.
            // An added legend (R107.4.d.1) keeps its own (`withLegendStatus`).
            if legend_seat(state, Some(source_id)).is_some() {
                if legend_exhausted(state, source_id) {
                    return None;
                }
                return result(with_legend_status(state, source_id, &WithLegendStatusStatus { exhausted: Some(true), empowered: None }), Vec::new());
            }
            if let Some(permanent) = permanent {
                if permanent.exhausted {
                    return None;
                }
                let mut next = state.clone();
                let mut updated = permanent.clone();
                updated.exhausted = true;
                next.permanents.insert(source_id.into(), updated);
                // "When I become exhausted" — paying with it is becoming exhausted.
                return result(next, vec![GameEvent::Exhausted { player_id: controller, card_ids: vec![source_id.into()] }]);
            }
            None
        }

        // R187.5 — "Kill this": R412's kill of the source, so replacements and
        // Deathknells see a death. A token then ceases to exist (R186.1).
        AbilityCost::KillSelf {} => {
            permanent?;
            let sources = [source_id.into()];
            let killed = kill_units(state, &sources, None);
            // R372 cannot be asked partway through a cost; a death with two
            // replacements to order takes the first, as `performChosenCost` does.
            if let Some(choice) = &killed.choice {
                let mut picks: IndexMap<Str, Str> = IndexMap::default();
                picks.insert(source_id.into(), choice.options[0].source_id.clone());
                let picked = kill_units(state, &sources, Some(&picks));
                return result(picked.state, picked.events);
            }
            result(killed.state, killed.events)
        }

        // R427 — straight to its owner's Banishment, and not a kill (R427.2.a).
        AbilityCost::BanishSelf {} => {
            let permanent = permanent?;
            let owner = owner_of(permanent);
            let mut next = state.clone();
            next.permanents.shift_remove(source_id);
            let mut theirs = seat_of(state, &owner);
            // R186.1 — a token banished ceases to exist rather than landing.
            if !state.cards.get(source_id).is_some_and(|card| card.is_token.is_some()) {
                theirs.banished.push(source_id.into());
            }
            next.players.insert(pid(&owner).into(), theirs);
            // R124.1 — off the board, nothing tracked on it carries over.
            result(forget_objects(&next, &[source_id.into()]), vec![GameEvent::Banished { player_id: owner, card_id: source_id.into() }])
        }

        // R440.3.a — a Burn listed as a cost is performed like any other, and
        // R440.4 still burns out a short deck on the way through.
        AbilityCost::Burn { count } => {
            // The same action the [Burn X] effect performs; it never stops to ask.
            let burned = execute(state, &Effect::Burn { count: *count, target_index: None }, context);
            result(burned.state, burned.events)
        }

        // R416.1.b — runes recycle to the bottom of the rune deck. No ready
        // requirement, so an exhausted rune can still pay this. Recycling a
        // main-deck permanent goes to the Main Deck instead and isn't modelled yet.
        AbilityCost::RecycleSelf {} => {
            // Ekko, Recurrent — "[Deathknell] — Recycle me to …": R383.3.b's base
            // cost, paid by a card that has died and is in its owner's trash.
            // R416.1 — a main-deck card recycles to the bottom of the Main Deck.
            if rune.is_none() && permanent.is_none() && player.trash.iter().any(|id| id == source_id) {
                let mut seat = player.clone();
                seat.trash.retain(|id| id != source_id);
                seat.main_deck.push(source_id.into());
                return result(with_player(state, &controller, &seat), vec![GameEvent::CardRecycled { player_id: controller, card_id: source_id.into() }]);
            }
            rune?;
            let mut remaining_runes = state.runes.clone();
            remaining_runes.shift_remove(source_id);
            let mut seat = player.clone();
            seat.runes.retain(|id| id != source_id);
            seat.rune_deck.push(source_id.into());
            let mut next = with_player(state, &controller, &seat);
            next.runes = remaining_runes;
            result(next, vec![GameEvent::RuneRecycled { player_id: controller, card_id: source_id.into() }])
        }
    }
}

/// TypeScript: `engine/src/actions.ts:3252` (`controlsSource`).
pub(crate) fn controls_source(state: &GameState, player_id: &PlayerId, source_id: &str) -> bool {
    let player = seat_ref(state, player_id);
    player.runes.iter().any(|id| id == source_id)
        // R107.4.c — "The Champion Legend here is a Game Object", and several
        // print an activated ability. It is not a permanent and never will be:
        // R107.4.b makes the Legend Zone not a location, and R107.4.d says the
        // Legend cannot be moved out of it.
        // R107.4.d.1 (2026-10-09) — so is a legend an effect added beside it.
        || legends_in(player).iter().any(|id| id == source_id)
        // R190.6 — a battlefield's controller is the "you" of its text.
        || state.battlefields.get(source_id).is_some_and(|battlefield| battlefield.controller == Some(*player_id))
        || (state.permanents.contains_key(source_id) && controller_of(state, source_id) == *player_id)
}

/// R355.10.g (2026-10-09) — "If a player controls multiple legends, they
/// choose one": the legend a play or activation named to pay "exhaust your
/// legend", as that cost's answer. Only an `exhaustLegend` cost that names no
/// legend of its own takes it (Starry-Eyed Songstress's "exhaust me" does).
///
/// TypeScript: `engine/src/actions.ts:3279` (`legendAnswer`).
pub(crate) fn legend_answer(cost: &AbilityCost, legend: Option<&str>) -> Vec<Str> {
    match (cost, legend) {
        (AbilityCost::ExhaustLegend { legend: None }, Some(legend)) => vec![legend.into()],
        _ => Vec::new(),
    }
}

/// TypeScript: `engine/src/actions.ts:3283` (`activateAbility`).
pub fn activate_ability(
    state: &GameState,
    player_id: &PlayerId,
    source_id: &str,
    ability_index: i64,
    targets: Option<&[Str]>,
    mode: Option<i64>,
    cost_choices: Option<&[Vec<Str>]>,
    exhaust_legend: Option<&str>,
) -> ActionResult {
    let targets: Vec<Str> = targets.map(<[Str]>::to_vec).unwrap_or_default();
    let mode = mode.unwrap_or(0);
    let cost_choices: &[Vec<Str>] = cost_choices.unwrap_or(&[]);

    if !state.cards.contains_key(source_id) {
        return rejected(&RejectionReason::CardNotFound);
    }

    let abilities = abilities_of(state, source_id);
    let ability = usize::try_from(ability_index).ok().and_then(|at| abilities.get(at));
    // Only activated abilities can be activated; triggered ones fire on their own.
    let Some(printed @ Ability::Activated { timing, costs, effect, modes, modes_once_per_turn, targeting, when, uses_per_turn, any_player, .. }) = ability else {
        return rejected(&RejectionReason::AbilityNotFound);
    };
    let timing = *timing;

    if !controls_source(state, player_id, source_id)
        // Black Market — "Each player may use this ability ... (even if they
        // don't control this battlefield)": its activator controls it (R190.6.c).
        && !(any_player.is_some() && state.battlefields.contains_key(source_id))
    {
        return rejected(&RejectionReason::SourceNotControlled);
    }

    // R381 — by default an activated ability may only be used on its
    // controller's turn, in an Open State. [Action] and [Reaction] widen that
    // (R806, R813). With no chain yet the state is always Open, so only the
    // turn restriction is enforceable here.
    if timing == AbilityTiming::Default && state.turn.player != *player_id {
        return rejected(&RejectionReason::NotYourTurn);
    }
    // R308.1.a — "Only cards and abilities with the Action or Reaction keywords
    // can be played or activated in a Showdown State": an unmarked ability
    // (Equip, Unforgiven's move) waits until the showdown is over.
    if timing == AbilityTiming::Default && state.showdown.is_some() {
        return rejected(&RejectionReason::WrongTiming);
    }
    // R309.1.a — "Only cards and abilities with the Reaction keyword can be
    // played or activated in a Closed State": with a chain up, an unmarked
    // ability waits for it to resolve, like an [Action] one does below.
    if timing == AbilityTiming::Default && chain_exists(state) {
        return rejected(&RejectionReason::WrongTiming);
    }
    // R806.1.c.2 — "[Action][>]": "This can be activated during showdowns on
    // any player's turn", on top of R381's own turn. Neither lifts R381's Open
    // State: with something on the chain only [Reaction] may act (R813), so an
    // [Action] ability waits for it to resolve like an [Action] spell does.
    if timing == AbilityTiming::Action {
        if chain_exists(state) {
            return rejected(&RejectionReason::WrongTiming);
        }
        if state.turn.player != *player_id && state.showdown.is_none() {
            return rejected(&RejectionReason::NotYourTurn);
        }
    }

    // R338.1 — "The player with Priority may" play an ability on the chain, as
    // `playSpell` asks. An Add is the exception, usable "at any time that spells or
    // abilities require resources be paid" (R430.3), and goes on nothing.
    let is_add = add_ability(state, source_id, ability_index);
    if !is_add && chain_exists(state) && state.priority != Some(*player_id) {
        return rejected(&RejectionReason::NotYourPriority);
    }

    // "Use only once per turn." R383.3.e.1's shape for an activated ability:
    // once it has been used that many times it cannot be used again, so it stops
    // being a legal move rather than resolving to nothing.
    let use_tally = || format!("use:{}#{}", source_id, ability_index);
    if let Some(uses) = uses_per_turn {
        if state.triggered_this_turn.get(use_tally().as_str()).copied().unwrap_or(0) >= *uses {
            return rejected(&RejectionReason::AbilityNotFound);
        }
    }

    // R827.1.c.1 — "Play only if not Empowered." A printed restriction on
    // playing the ability at all, so it is checked before anything is chosen or
    // paid, and `legalActions` stops offering the move once it fails.
    if let Some(when) = when {
        let context = ConditionContext {
            controller: *player_id,
            source_id: source_id.into(),
            targets: targets.clone(),
            source_location: None,
            source_alone: None,
            paid_additional_cost: None,
            played_from: None,
            event_location: None,
            source_might: None,
            shown_off: None,
        };
        if !crate::conditions::holds(state, when, &context) {
            return rejected(&RejectionReason::AbilityNotFound);
        }
    }

    // "Choose one —" is one of those choices too, and it comes first: which
    // targets the ability wants depends on the arm taken.
    if let Some(modes) = modes {
        if mode < 0 || mode >= modes.len() as i64 {
            return rejected(&RejectionReason::InvalidMode);
        }
    }
    // Udyr, Wildman — "Choose one you've not chosen this turn".
    let mode_tally = || format!("activatedMode:{}#{}:{}", source_id, ability_index, mode);
    if modes_once_per_turn.is_some() && state.triggered_this_turn.get(mode_tally().as_str()).copied().unwrap_or(0) > 0 {
        return rejected(&RejectionReason::InvalidMode);
    }

    // R355.5 / R818.1.b.1 — an activated ability's choices are made as it is
    // activated, and Equip's chosen unit is one of them.
    let (arm_effect, arm_targeting) = mode_arm(effect, targeting.as_ref(), modes.as_deref(), mode);
    let filters: &[TargetFilter] = arm_targeting.map_or(&[], |t| t.filters.as_slice());
    if targets.len() != filters.len() {
        return rejected(&RejectionReason::WrongTargetCount);
    }
    for (index, filter) in filters.iter().enumerate() {
        let legal = legal_targets(state, player_id, filter, Some(source_id), None, None, None, Some(&targets[..index]));
        if !legal.contains(&targets[index]) {
            return rejected(&RejectionReason::InvalidTarget);
        }
    }

    let context = effect_context(player_id, source_id, targets.clone());

    let mut current = state.clone();
    if uses_per_turn.is_some() {
        let use_tally = use_tally();
        let count = state.triggered_this_turn.get(use_tally.as_str()).copied().unwrap_or(0) + 1;
        current.triggered_this_turn.insert(use_tally.into(), count);
    }
    if modes_once_per_turn.is_some() {
        current.triggered_this_turn.insert(mode_tally().into(), 1);
    }
    let mut events: Vec<GameEvent> = Vec::new();
    // R809.1.c — "Spells and abilities an opponent controls that target [me]
    // cost … more to play as an additional cost", so an ability pays it too.
    let deflect = deflect_tax(state, player_id, &targets);
    // Piltovan Forge, Risen Altar — a battlefield's discount on this ability's
    // resource cost (R356.4), taken off its "pay" as it is activated.
    let is_empower = matches!(arm_effect, Effect::EmpowerSelf { .. });
    let discounted: Vec<AbilityCost> = costs
        .iter()
        .map(|each| match each {
            AbilityCost::Pay { cost, less_per_friendly, less_per_rune, less_by_might_of_target, less_if } => AbilityCost::Pay {
                cost: discount_ability_cost(state, player_id, source_id, is_empower, cost),
                less_per_friendly: *less_per_friendly,
                less_per_rune: *less_per_rune,
                less_by_might_of_target: *less_by_might_of_target,
                less_if: less_if.clone(),
            },
            other => other.clone(),
        })
        .collect();
    // Piltovan Forge — "the first friendly gear activated ability played each turn".
    if state.cards.get(source_id).is_some_and(|card| card.r#type == CardType::Gear) && state.permanents.contains_key(source_id) {
        let tally = gear_ability_tally(player_id);
        let count = current.triggered_this_turn.get(&tally).copied().unwrap_or(0) + 1;
        current.triggered_this_turn.insert(tally, count);
    }
    let mut all_costs: Vec<AbilityCost> = discounted;
    if let Some(deflect) = deflect {
        all_costs.push(deflect);
    }
    let mut choice_index = 0usize;
    let mut legend_asked = false;
    for cost in &all_costs {
        // R355.1 — an activated ability's choosing costs are answered the same way
        // a played card's are: as it is activated, in the order they are paid.
        let legend = legend_answer(cost, exhaust_legend);
        if !legend.is_empty() {
            legend_asked = true;
        }
        let chosen = if matches!(cost, AbilityCost::Chosen { .. }) {
            let answer = cost_choices.get(choice_index).cloned().unwrap_or_default();
            choice_index += 1;
            answer
        } else {
            legend
        };
        let Some(paid) = pay_ability_cost(&current, cost, &context, Some(&chosen)) else {
            return rejected(&RejectionReason::CannotPayAbilityCost);
        };
        current = paid.state;
        events.extend(paid.events);
    }
    // A legend named with no "exhaust your legend" to pay is a malformed action.
    if exhaust_legend.is_some() && !legend_asked {
        return rejected(&RejectionReason::WrongCostChoiceCount);
    }
    // R355.1 — one answer per cost that names something, and no more.
    if cost_choices.len() > choice_index {
        return rejected(&RejectionReason::WrongCostChoiceCount);
    }

    // A legality probe: adding resources refuses nothing and throws nothing, and
    // it is what most candidates of most decisions are (`tasks::Probing`).
    if crate::tasks::probing() && matches!(arm_effect, Effect::AddEnergy { .. } | Effect::AddPower { .. }) {
        return accepted(state);
    }

    // Nor can anything refuse an ability bound for the chain from here on.
    if crate::tasks::probing() && !is_add {
        return accepted(state);
    }

    // Costs of one activation are paid as one: "exhaust me and two
    // friendly units" exhausts all three at the same time.
    let mut all = exhausted_together(&events);
    // Runes are left out of these reports: they are activated constantly and
    // nothing watches.
    let reported = !state.runes.contains_key(source_id);
    if reported {
        all.push(GameEvent::AbilityActivated { player_id: *player_id, card_id: source_id.into() });
    }
    let energy_cost = base_energy_cost(costs);

    // R337.2 / R401.2 — "When an Ability with the [Add] action is finalized it
    // resolves immediately": no chain to wait on, no priority, nothing to answer.
    if is_add {
        let parked = park(&execute(&current, arm_effect, &context));
        all.extend(parked.events);
        // R377.2.a — and that is when using it is fulfilled.
        if reported {
            all.push(GameEvent::AbilityResolved { player_id: *player_id, card_id: source_id.into(), energy_cost });
        }
        return ok_result(parked.state, all);
    }

    // R377.3 / R402.1 — on the chain first and paid for after (R405), so what the
    // costs raised sits above it: R818.1.c.1, "If paying costs or making choices
    // for this ability causes triggered abilities to trigger, they will be placed
    // on the chain above this ability". Costs only ever append to the chain.
    let item = ChainItem::Ability {
        source_id: source_id.into(),
        ability: activated_of(printed).expect("an activated ability"),
        controller: *player_id,
        targets,
        mode: modes.as_ref().map(|_| mode),
    };
    current.chain.insert(state.chain.len(), item);
    // R337.4 — its controller has priority first; R377.3.b.2 — "Opponents have
    // an opportunity to respond", and it resolves once all have passed (R339.1).
    current.priority = Some(*player_id);
    current.priority_passes = 0;
    ok_result(current, all)
}

/// R206.1 — "Effects that need to determine an ability's cost for any purpose use
/// its base cost, ignoring any alterations to that base cost unless otherwise
/// specified", and its first example is Curator of the Sands. The base cost is
/// the one listed before the ":" (R404.1.a): the Energy of its `pay` costs as
/// printed, before a battlefield's discount (Piltovan Forge, R356.4), the
/// ability's own "costs [1] less" and a Deflect tax.
///
/// TypeScript: `engine/src/actions.ts` (`baseEnergyCost`).
fn base_energy_cost(costs: &[AbilityCost]) -> i64 {
    costs.iter().map(|cost| if let AbilityCost::Pay { cost, .. } = cost { cost.energy } else { 0 }).sum()
}

/// `Extract<Ability, { kind: "activated" }>` as the generated `ActivatedAbility`
/// (a chain item stores the latter): the same ability, field for field.
fn activated_of(ability: &Ability) -> Option<ActivatedAbility> {
    let Ability::Activated {
        banish_this,
        timing,
        costs,
        effect,
        modes,
        distinct_modes,
        choose_modes,
        modes_once_per_turn,
        targeting,
        when,
        uses_per_turn,
        any_player,
    } = ability
    else {
        return None;
    };
    Some(ActivatedAbility {
        kind: ActivatedAbilityKind::Activated,
        banish_this: *banish_this,
        timing: *timing,
        costs: costs.clone(),
        effect: (**effect).clone(),
        modes: modes.clone(),
        distinct_modes: *distinct_modes,
        choose_modes: *choose_modes,
        modes_once_per_turn: *modes_once_per_turn,
        targeting: targeting.clone(),
        when: when.clone(),
        uses_per_turn: *uses_per_turn,
        any_player: *any_player,
    })
}

/// R337.2 / R401.2 — the one kind of activated ability that does not wait on the
/// chain: nothing but Adds, whichever timing it prints (Malzahar, Fanatic's is
/// [Action]), including one that pays as it resolves (R204.3: Ancient Henge,
/// Hextech Anomaly). `adds_resources` below is the narrower question of what may be
/// used while paying for something else (R357.1.a needs the [Reaction] tag).
///
/// TypeScript: `addAbility` in `engine/src/actions.ts`.
pub fn add_ability(state: &GameState, source_id: &str, ability_index: i64) -> bool {
    if state.runes.contains_key(source_id) {
        return true;
    }
    fn only_adds(effect: &Effect) -> bool {
        match effect {
            Effect::AddEnergy { .. } | Effect::AddPower { .. } | Effect::PayXEnergyAddPower { .. } | Effect::PayXAddEnergy { .. } => true,
            Effect::Seq { steps } => !steps.is_empty() && steps.iter().all(only_adds),
            _ => false,
        }
    }
    let abilities = abilities_of(state, source_id);
    match usize::try_from(ability_index).ok().and_then(|at| abilities.get(at)) {
        Some(Ability::Activated { modes: None, effect, .. }) => only_adds(effect),
        _ => false,
    }
}

/// R429 / R444.2.c — an ability that Adds resources with [Reaction]: a rune's
/// two, Seal of Discord's, a Gold token's. These are the ones a player may use
/// while paying for something else.
///
/// TypeScript: `engine/src/actions.ts:3481` (`addsResources`).
pub fn adds_resources(state: &GameState, source_id: &str, ability_index: i64) -> bool {
    if state.runes.contains_key(source_id) {
        return true;
    }
    let abilities = abilities_of(state, source_id);
    match usize::try_from(ability_index).ok().and_then(|at| abilities.get(at)) {
        Some(Ability::Activated { timing: AbilityTiming::Reaction, effect, .. }) => matches!(**effect, Effect::AddEnergy { .. } | Effect::AddPower { .. }),
        _ => false,
    }
}

/// TypeScript: `engine/src/actions.ts:3495` (`applyAction`).
pub fn apply_action(state: &GameState, action: &Action) -> ActionResult {
    // R709 — the board is noted before the action when it never has been, so a
    // unit the action carries to 5 Might has something to have crossed from.
    let noted: GameState;
    let before: &GameState = if state.might_seen.is_some() {
        state
    } else {
        noted = with_might_seen(state);
        &noted
    };
    let result = apply_action_now(before, action);
    let ActionResult::Ok(ok) = result else { return result };
    // Void Rush's banished card used to be drawn here once its permission
    // lapsed ("Draw any you did not play"). Spiritforged errata (2026-01-14):
    // "Draw any you didn't banish", so it stays in Banishment.
    let lapsed = lapse_immediate_grants(state, action, ok.state);
    ok_result(lapsed, ok.events)
}

/// Whether `applyAction` would accept this action, and if not why: the same
/// verdict for far less, because it stops as soon as nothing can refuse
/// (`tasks::Probing`). What the action leads to is not worked out, so a throw in
/// what it would have gone on to do comes only when it is applied.
pub fn probe_action(state: &GameState, action: &Action) -> Result<(), RejectionReason> {
    let _probing = crate::tasks::Probing::start();
    let noted: GameState;
    let before: &GameState = if state.might_seen.is_some() {
        state
    } else {
        noted = with_might_seen(state);
        &noted
    };
    match apply_action_now(before, action) {
        ActionResult::Ok(_) => Ok(()),
        ActionResult::Rejected(rejected) => Err(rejected.reason),
    }
}

/// Fizz's "you may play a spell from your trash" is a grant standing in for a
/// play made as the ability resolves, so it lapses once its holder does
/// anything else with the chain empty. Only grants that were there before the
/// action are touched: Fizz played in this same action keeps the one it just
/// gave, and a grant used by this action is already gone.
///
/// TypeScript: `engine/src/actions.ts:3513` (`lapseImmediateGrants`).
pub(crate) fn lapse_immediate_grants(before: &GameState, action: &Action, after: GameState) -> GameState {
    if !before.chain.is_empty() {
        return after;
    }
    // Adding the resources to pay for the granted play (tapping or recycling a
    // rune for Fizz's Power cost) is part of making that play, not "another
    // action"; lapsing on it made every spell with a Power cost unplayable.
    if let Action::ActivateAbility { source_id, ability_index, .. } = action {
        if adds_resources(before, source_id, *ability_index) {
            return after;
        }
    }
    let player = pid(&action_player(action));
    let earlier: HashSet<&str> = before.modifiers.iter().map(|m| m.id.as_str()).collect();
    let kept: Vec<Modifier> = after
        .modifiers
        .iter()
        .filter(|m| {
            let immediate = match &m.modification {
                Modification::PlayFromTrash { immediate, .. } | Modification::PlayFromBanishment { immediate, .. } | Modification::PlayFromHand { immediate, .. } => immediate.is_some(),
                _ => false,
            };
            !(earlier.contains(m.id.as_str()) && m.target_id == player && immediate)
        })
        .cloned()
        .collect();
    if kept.len() == after.modifiers.len() {
        return after;
    }
    let mut next = after;
    next.modifiers = kept.into();
    next
}

/// TypeScript: `engine/src/actions.ts:3534` (`applyActionNow`).
pub(crate) fn apply_action_now(state: &GameState, action: &Action) -> ActionResult {
    if state.winner.is_some() {
        return rejected(&RejectionReason::GameOver);
    }
    // R650 — "at any time" means exactly that: a player who wants to leave is
    // not made to answer an outstanding decision first, and R651.3 withdraws
    // the question along with them.
    if let Action::Concede { player_id } = action {
        if !state.turn_order.contains(player_id) {
            return rejected(&RejectionReason::NotYourTurn);
        }
        let left = concede(state, player_id);
        return then_cleanup(ok_result(left.state, left.events), Some(&ThenCleanupN1 { scanned: Some(true) }));
    }
    // R320.1 — nothing finalizes or resolves while a choice is outstanding.
    // R357.1.a is the exception: while paying a cost, its payer "can use
    // activated abilities with the Reaction tag that Add resources". Deciding
    // whether to perform an optional trigger is where its cost gets paid, so
    // that player may tap or recycle their own runes to fund it.
    //
    // R444.2.c is the wider statement of the same permission — "at any time that
    // they are instructed to Pay resources" — which is why a question whose
    // answer leads straight to a payment (The Harrowing's Power cost) is funded
    // the same way, and why the funding may come from any [Reaction] ability
    // that Adds (Seal of Discord, a Gold token) and not only from a rune.
    let funding_optional_cost = match (&state.pending, action) {
        (Some(pending), Action::ActivateAbility { player_id, source_id, ability_index, .. }) => {
            let fundable = match &pending.prompt {
                DecisionPrompt::ConfirmOptional { .. }
                | DecisionPrompt::ChooseTargets { .. }
                | DecisionPrompt::ChooseMode { .. }
                // R357.1.a — and while saying what a trigger's cost is paid with.
                | DecisionPrompt::ChooseCost { .. }
                // Hard Bargain's "unless its controller pays [2]": an instruction to pay,
                // so R444.2.c lets the runes be used while answering it.
                | DecisionPrompt::PayOrDecline { .. } => true,
                DecisionPrompt::ChooseFromRevealed { may_fund, .. } | DecisionPrompt::ChooseOne { may_fund, .. } => may_fund.is_some(),
                _ => false,
            };
            fundable && *player_id == pending.player && adds_resources(state, source_id, *ability_index)
        }
        _ => false,
    };
    if state.pending.is_some() && !matches!(action, Action::Decide { .. }) && !funding_optional_cost {
        return rejected(&RejectionReason::DecisionPending);
    }

    match action {
        Action::DrawCard { player_id } => then_cleanup(draw_card(state, player_id), None),
        Action::PlayUnitFromHand { player_id, card_id, destination, pay_optional, play_from, cost_choices, show_off, decline_discount, discount_power, exhaust_legend } => {
            // R347.2.a — a unit played during a showdown (a hidden one flipped at
            // Reaction speed, or an [Ambush]) is a play like a spell: the passes in
            // sequence start again, so the other player gets to answer it, and
            // Focus passes once its chain has closed (`permanentPlayFocus`).
            let played = play_unit_from_hand(
                state,
                player_id,
                card_id,
                destination.as_ref(),
                *pay_optional,
                cost_choices.as_deref(),
                *play_from,
                show_off.as_deref(),
                Some(decline_discount.is_some()),
                exhaust_legend.as_deref(),
                Some(discount_power.is_some()),
            );
            permanent_play_focus(state, then_cleanup(showdown_play(state, false, played), None))
        }
        Action::StandardMove { player_id, card_id, destination, also_move } => {
            then_cleanup(standard_move(state, player_id, card_id, destination, also_move.as_deref()), None)
        }
        Action::PassFocus { player_id } => pass_focus(state, player_id),
        Action::Hide { player_id, card_id, battlefield_id, alternative_cost } => hide(state, player_id, card_id, battlefield_id, Some(alternative_cost.is_some())),
        Action::PassPriority { player_id } => pass_priority(state, player_id),
        Action::Decide { player_id, targets, perform } => decide(state, player_id, &DecideChoice { targets: targets.clone(), perform: *perform }),
        Action::PlaySpell { player_id, card_id, targets, pay_optional, pay_repeats, modes, play_from, cost_choices, show_off, pay_legend, pay_x, discount_power, exhaust_legend } => {
            let played = play_spell(
                state,
                player_id,
                card_id,
                targets.as_deref(),
                *pay_optional,
                pay_repeats.as_deref(),
                *play_from,
                modes.as_deref(),
                cost_choices.as_deref(),
                show_off.as_deref(),
                *pay_legend,
                *pay_x,
                exhaust_legend.as_deref(),
                Some(discount_power.is_some()),
            );
            then_cleanup(showdown_play(state, false, with_choices(state, player_id, card_id, targets.as_deref(), played)), None)
        }
        // endTurn drives the queue itself, so its events are already scanned.
        Action::EndTurn { player_id } => then_cleanup(end_turn(state, player_id), Some(&ThenCleanupN1 { scanned: Some(true) })),
        Action::ActivateAbility { targets, mode, player_id, source_id, ability_index, cost_choices, exhaust_legend } => {
            let is_add = add_ability(state, source_id, *ability_index);
            let activated = activate_ability(state, player_id, source_id, *ability_index, targets.as_deref(), *mode, cost_choices.as_deref(), exhaust_legend.as_deref());
            then_cleanup(showdown_play(state, is_add, with_choices(state, player_id, source_id, targets.as_deref(), activated)), None)
        }
        Action::Concede { .. } => unreachable!("conceding is answered above"),
    }
}

// ---------------------------------------------------------------------------
// Helpers with no TypeScript function of their own: language features, and the
// conversions between generated types that are one type in TypeScript.
// ---------------------------------------------------------------------------

/// What a legality probe answers once nothing can refuse the action any more:
/// no caller reads the state of a probe (`tasks::Probing`).
fn accepted(state: &GameState) -> ActionResult {
    ok_result(state.clone(), Vec::new())
}

fn ok_result(state: GameState, events: Vec<GameEvent>) -> ActionResult {
    ActionResult::Ok(ActionResultOk { ok: True, state, events })
}

/// A player id as a record key (`state.players[playerId]`).
fn pid(player: &PlayerId) -> &'static str {
    match player {
        PlayerId::P1 => "p1",
        PlayerId::P2 => "p2",
        PlayerId::P3 => "p3",
        PlayerId::P4 => "p4",
    }
}

/// A Domain as the key `cost.power` uses for it.
fn domain_str(domain: &Domain) -> &'static str {
    match domain {
        Domain::Fury => "fury",
        Domain::Calm => "calm",
        Domain::Mind => "mind",
        Domain::Body => "body",
        Domain::Chaos => "chaos",
        Domain::Order => "order",
    }
}

/// The string a string-union value has in TypeScript (`"reaction"`).
fn serde_name<T: Serialize>(value: &T) -> Str {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(text)) => text.into(),
        other => panic!("not a string union: {other:?}"),
    }
}

/// `prompt.kind`.
fn prompt_kind(prompt: &DecisionPrompt) -> &'static str {
    match prompt {
        DecisionPrompt::ConfirmOptional { .. } => "confirmOptional",
        DecisionPrompt::ChooseTargets { .. } => "chooseTargets",
        DecisionPrompt::Mulligan { .. } => "mulligan",
        DecisionPrompt::ChooseMode { .. } => "chooseMode",
        DecisionPrompt::ChooseCost { .. } => "chooseCost",
        DecisionPrompt::ChooseStagedBattlefield { .. } => "chooseStagedBattlefield",
        DecisionPrompt::ChooseOpponent { .. } => "chooseOpponent",
        DecisionPrompt::ChooseFromRevealed { .. } => "chooseFromRevealed",
        DecisionPrompt::PayOrDecline { .. } => "payOrDecline",
        DecisionPrompt::ChooseOne { .. } => "chooseOne",
        DecisionPrompt::ChooseUnitsWithin { .. } => "chooseUnitsWithin",
        DecisionPrompt::Predict { .. } => "predict",
        DecisionPrompt::OrderPredicted { .. } => "orderPredicted",
        DecisionPrompt::OrderReplacements { .. } => "orderReplacements",
        DecisionPrompt::OrderDamage { .. } => "orderDamage",
        DecisionPrompt::AssignCombatDamage { .. } => "assignCombatDamage",
    }
}

/// The `playerId` every action carries.
fn action_player(action: &Action) -> PlayerId {
    match action {
        Action::DrawCard { player_id }
        | Action::PlayUnitFromHand { player_id, .. }
        | Action::StandardMove { player_id, .. }
        | Action::EndTurn { player_id }
        | Action::Concede { player_id }
        | Action::PassFocus { player_id }
        | Action::PassPriority { player_id }
        | Action::Decide { player_id, .. }
        | Action::PlaySpell { player_id, .. }
        | Action::Hide { player_id, .. }
        | Action::ActivateAbility { player_id, .. } => *player_id,
    }
}

/// `hide.ts` refuses with a reason string that is also a `RejectionReason`.
fn hide_rejection(reason: HideResultLiteral) -> RejectionReason {
    match reason {
        HideResultLiteral::CardNotFound => RejectionReason::CardNotFound,
        HideResultLiteral::NotHidden => RejectionReason::NotHidden,
        HideResultLiteral::NotOpenState => RejectionReason::NotOpenState,
        HideResultLiteral::BattlefieldNotControlled => RejectionReason::BattlefieldNotControlled,
        HideResultLiteral::FacedownZoneOccupied => RejectionReason::FacedownZoneOccupied,
        HideResultLiteral::NoAlternativeCost => RejectionReason::NoAlternativeCost,
        HideResultLiteral::NotInHand => RejectionReason::NotInHand,
        HideResultLiteral::CannotAffordCost => RejectionReason::CannotAffordCost,
        HideResultLiteral::NotYourTurn => RejectionReason::NotYourTurn,
        HideResultLiteral::WrongPhase => RejectionReason::WrongPhase,
    }
}

/// An `EffectContext` with only the three fields every one has.
fn effect_context(controller: &PlayerId, source_id: &str, targets: Vec<Str>) -> EffectContext {
    EffectContext {
        controller: *controller,
        source_id: source_id.into(),
        targets,
        source_location: None,
        event_location: None,
        move_origin: None,
        paid_additional_cost: None,
        paid_with: None,
        played_from: None,
        hidden_at: None,
        deck_peeked: None,
        play_extras: None,
        shown_off: None,
        paid_x: None,
        toll_paid: None,
        answer: None,
        source_alone: None,
    }
}

/// TypeScript hands an `EffectContext` to `holds` as it is; `holds` reads the
/// fields `ConditionContext` names. `sourceMight` is never on an effect's
/// context (only a chain item's, read directly), so it is absent here.
fn condition_context(context: &EffectContext) -> ConditionContext {
    ConditionContext {
        controller: context.controller,
        source_id: context.source_id.clone(),
        targets: context.targets.clone(),
        source_location: context.source_location.clone(),
        source_alone: context.source_alone,
        paid_additional_cost: context.paid_additional_cost,
        played_from: context.played_from,
        event_location: context.event_location.clone(),
        source_might: None,
        shown_off: context.shown_off.clone(),
    }
}

/// `Extract<ChainItem, { kind: "trigger" }>`, as its own generated struct.
fn trigger_of(item: &ChainItem) -> Option<TriggerTargetChoicesItem> {
    let ChainItem::Trigger {
        source_id,
        ability,
        controller,
        targets,
        optional_resolved,
        mode,
        costs_paid,
        cost_choices,
        source_location,
        event_location,
        move_endpoints,
        event_subjects,
        source_might,
        source_alone,
        shown_off,
        hidden_at,
        hidden_free,
    } = item
    else {
        return None;
    };
    Some(TriggerTargetChoicesItem {
        kind: TriggerTargetChoicesItemKind::Trigger,
        source_id: source_id.clone(),
        ability: ability.clone(),
        controller: *controller,
        targets: targets.clone(),
        optional_resolved: *optional_resolved,
        mode: *mode,
        costs_paid: *costs_paid,
        cost_choices: cost_choices.clone(),
        source_location: source_location.clone(),
        event_location: event_location.clone(),
        move_endpoints: move_endpoints.clone(),
        event_subjects: event_subjects.clone(),
        source_might: *source_might,
        source_alone: *source_alone,
        shown_off: shown_off.clone(),
        hidden_at: hidden_at.clone(),
        hidden_free: hidden_free.clone(),
    })
}

/// `Extract<ChainItem, { kind: "spell" }>`, as its own generated struct.
fn spell_of(item: &ChainItem) -> Option<StillLegalTargetsItem> {
    let ChainItem::Spell {
        card_id,
        controller,
        targets,
        paid_additional_cost,
        paid_with,
        repeats,
        paid_x,
        modes,
        banish_on_leave,
        recycle_on_leave,
        spent_energy,
        played_from,
        hidden_at,
        hidden_free,
        shown_off,
    } = item
    else {
        return None;
    };
    Some(StillLegalTargetsItem {
        kind: StillLegalTargetsItemKind::Spell,
        card_id: card_id.clone(),
        controller: *controller,
        targets: targets.clone(),
        paid_additional_cost: *paid_additional_cost,
        paid_with: paid_with.clone(),
        repeats: *repeats,
        paid_x: *paid_x,
        modes: modes.clone(),
        banish_on_leave: *banish_on_leave,
        recycle_on_leave: *recycle_on_leave,
        spent_energy: *spent_energy,
        played_from: *played_from,
        hidden_at: hidden_at.clone(),
        hidden_free: hidden_free.clone(),
        shown_off: shown_off.clone(),
    })
}

/// `chainItemCardId`, for an item already in hand: a spell's card, a trigger's source.
fn chain_item_id(item: &ChainItem) -> Str {
    match item {
        ChainItem::Spell { card_id, .. } => card_id.clone(),
        ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => source_id.clone(),
    }
}

fn chain_item_controller(item: &ChainItem) -> PlayerId {
    match item {
        ChainItem::Spell { controller, .. } | ChainItem::Trigger { controller, .. } | ChainItem::Ability { controller, .. } => *controller,
    }
}

fn chain_item_shown_off(item: &ChainItem) -> Option<&ShownOff> {
    match item {
        ChainItem::Spell { shown_off, .. } | ChainItem::Trigger { shown_off, .. } => shown_off.as_ref(),
        ChainItem::Ability { .. } => None,
    }
}

fn chain_item_targets(item: &ChainItem) -> &Vec<Str> {
    match item {
        ChainItem::Spell { targets, .. } | ChainItem::Trigger { targets, .. } | ChainItem::Ability { targets, .. } => targets,
    }
}

fn set_chain_item_targets(item: &mut ChainItem, value: Vec<Str>) {
    match item {
        ChainItem::Spell { targets, .. } | ChainItem::Trigger { targets, .. } | ChainItem::Ability { targets, .. } => *targets = value,
    }
}

/// `chain.filter((_, i) => i !== chainIndex)`.
fn remove_chain_index(chain: &mut Vec<ChainItem>, chain_index: i64) {
    if let Ok(at) = usize::try_from(chain_index) {
        if at < chain.len() {
            chain.remove(at);
        }
    }
}

/// `modeOf`'s argument, from a triggered ability.
fn triggered_mode_input(ability: &TriggeredAbility) -> ModeOfAbility {
    ModeOfAbility { effect: (*ability.effect).clone(), targeting: ability.targeting.clone(), modes: ability.modes.clone() }
}

/// `modeOf`'s argument, from an activated ability on the chain.
fn activated_mode_input(ability: &ActivatedAbility) -> ModeOfAbility {
    ModeOfAbility { effect: ability.effect.clone(), targeting: ability.targeting.clone(), modes: ability.modes.clone() }
}

/// `modeOf`'s argument, from a spell's resolving ability.
fn spell_mode_input(ability: &SpellAbilityResult) -> ModeOfAbility {
    match ability {
        SpellAbilityResult::Activated { effect, targeting, modes, .. } | SpellAbilityResult::Triggered { effect, targeting, modes, .. } => {
            ModeOfAbility { effect: effect.clone(), targeting: targeting.clone(), modes: modes.clone() }
        }
    }
}

/// `each.kind === "activated" || each.kind === "triggered"`, as the generated
/// `SpellAbilityResult` that `spellAbility` returns.
fn spell_ability_of(ability: &Ability) -> Option<SpellAbilityResult> {
    match ability {
        Ability::Activated { banish_this, timing, costs, effect, modes, distinct_modes, choose_modes, modes_once_per_turn, targeting, when, uses_per_turn, any_player } => {
            Some(SpellAbilityResult::Activated {
                banish_this: *banish_this,
                timing: *timing,
                costs: costs.clone(),
                effect: (**effect).clone(),
                modes: modes.clone(),
                distinct_modes: *distinct_modes,
                choose_modes: *choose_modes,
                modes_once_per_turn: *modes_once_per_turn,
                targeting: targeting.clone(),
                when: when.clone(),
                uses_per_turn: *uses_per_turn,
                any_player: *any_player,
            })
        }
        Ability::Triggered {
            trigger,
            from_trash,
            from_deck,
            each_event,
            requires,
            effect,
            modes,
            distinct_modes,
            modes_once_per_turn,
            optional,
            targeting,
            targets_subject,
            targets_source,
            targets_banished_with,
            costs,
            once_per_turn,
            controller_is_event_player,
            uncontrolled,
        } => Some(SpellAbilityResult::Triggered {
            trigger: trigger.clone(),
            from_trash: *from_trash,
            from_deck: *from_deck,
            each_event: *each_event,
            requires: requires.clone(),
            effect: (**effect).clone(),
            modes: modes.clone(),
            distinct_modes: *distinct_modes,
            modes_once_per_turn: *modes_once_per_turn,
            optional: *optional,
            targeting: targeting.clone(),
            targets_subject: *targets_subject,
            targets_source: *targets_source,
            targets_banished_with: *targets_banished_with,
            costs: costs.clone(),
            once_per_turn: *once_per_turn,
            controller_is_event_player: *controller_is_event_player,
            uncontrolled: *uncontrolled,
        }),
        _ => None,
    }
}

/// `Extract<AbilityCost, { kind: "chosen" }>`, as the generated struct the
/// costing functions take.
fn chosen_cost_of(cost: &AbilityCost) -> Option<TriggerCostPoolCost> {
    let AbilityCost::Chosen { does, from, from_trash, trash_type, or_trash_type, hand_type, count, reduce_play_cost, reduce_by_its_cost } = cost else {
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

/// `Extract<AbilityCost, { kind: "pay" }>`, as the generated struct `owedOn` takes.
fn pay_cost_of(cost: &AbilityCost) -> Option<OwedOnCost> {
    let AbilityCost::Pay { cost, less_per_friendly, less_per_rune, less_by_might_of_target, less_if } = cost else { return None };
    Some(OwedOnCost {
        kind: OwedOnCostKind::Pay,
        cost: cost.clone(),
        less_per_friendly: *less_per_friendly,
        less_per_rune: *less_per_rune,
        less_by_might_of_target: *less_by_might_of_target,
        less_if: less_if.clone(),
    })
}

/// A chosen cost's count: `None` for "any".
fn count_of(count: &AbilityCostChosenCount) -> Option<i64> {
    match count {
        AbilityCostChosenCount::Literal(AbilityCostChosenCountLiteral::Any) => None,
        AbilityCostChosenCount::Number(n) => Some(*n),
    }
}

/// `list[index]` with JavaScript's answer for a negative or missing index.
fn js_index<T: Clone>(list: &[T], index: i64) -> Option<T> {
    usize::try_from(index).ok().and_then(|at| list.get(at)).cloned()
}

/// `list.slice(0, n)`, a negative `n` counting from the end.
fn js_take<T: Clone>(list: &[T], n: i64) -> Vec<T> {
    let len = list.len() as i64;
    let end = if n < 0 { (len + n).max(0) } else { n.min(len) };
    list[..end as usize].to_vec()
}

/// `list.slice(start, end)` for non-negative bounds.
fn js_slice<T: Clone>(list: &[T], start: usize, end: usize) -> Vec<T> {
    let end = end.min(list.len());
    let start = start.min(end);
    list[start..end].to_vec()
}

/// JavaScript's `Number(text)` for a string: surrounding whitespace ignored,
/// empty is 0, `0x`/`0o`/`0b` prefixes, decimal with an exponent, `Infinity`;
/// anything else is NaN.
fn js_number(text: &str) -> f64 {
    let is_js_space = |c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}';
    let t = text.trim_matches(is_js_space);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let radix = match t.get(..2) {
        Some("0x") | Some("0X") => Some(16),
        Some("0o") | Some("0O") => Some(8),
        Some("0b") | Some("0B") => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        let digits = &t[2..];
        if digits.is_empty() {
            return f64::NAN;
        }
        let mut value = 0f64;
        for c in digits.chars() {
            let Some(d) = c.to_digit(radix) else { return f64::NAN };
            value = value * radix as f64 + d as f64;
        }
        return value;
    }
    let bytes = t.as_bytes();
    let mut i = 0;
    if bytes[0] == b'+' || bytes[0] == b'-' {
        i = 1;
    }
    let int_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    let mut digits = i - int_start;
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        digits += i - frac_start;
    }
    if digits == 0 {
        return f64::NAN;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return f64::NAN;
        }
    }
    if i != bytes.len() {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_number_reads_like_javascript() {
        assert_eq!(js_number("3"), 3.0);
        assert_eq!(js_number(" 3 "), 3.0);
        assert_eq!(js_number("3.0"), 3.0);
        assert_eq!(js_number("1e1"), 10.0);
        assert_eq!(js_number(""), 0.0);
        assert_eq!(js_number("0x10"), 16.0);
        assert_eq!(js_number(".5"), 0.5);
        assert_eq!(js_number("5."), 5.0);
        assert!(js_number("abc").is_nan());
        assert!(js_number("1e").is_nan());
        assert!(js_number("inf").is_nan());
        assert!(js_number("-0x1").is_nan());
    }

    #[test]
    fn js_take_counts_negative_from_the_end() {
        let list = [1, 2, 3];
        assert_eq!(js_take(&list, 2), vec![1, 2]);
        assert_eq!(js_take(&list, 5), vec![1, 2, 3]);
        assert_eq!(js_take(&list, -1), vec![1, 2]);
        assert_eq!(js_take(&list, 0), Vec::<i32>::new());
    }
}
