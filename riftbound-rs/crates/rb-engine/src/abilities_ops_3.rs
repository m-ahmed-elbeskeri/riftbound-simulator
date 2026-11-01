//! Effect ops, part 3 of 4: the `case`s of `executeEffect` on `engine/src/abilities.ts` lines 7817-9931.
//!
//! Generated as stubs by `sim/cli/gen-rust-ops.ts` from `engine/src/abilities.ts`'s `executeEffect`
//! (lines 3594-12008); conventions in `port/BRIEF.md`. Checked against the TypeScript by
//! `tests/ops3/` (`gen-fixture.ts`, `oracle.rs`).

use indexmap::IndexSet;
use serde_json::json;

use crate::abilities::{
    any_power_available, arrived_at, ask_play_extra, bonus_damage_at, bonus_damage_for, chosen_opponent, death_question, execute, extra_chosen,
    keep_one_each, move_tax_owed, pay_any_power, pay_chosen_extra, pay_move_tax, play_out_of_trash, recycle_revealed_rest, return_to_owners, run_steps,
    revealed_from_deck, DECLINE_MOVE_TAX, GUESS_OPTIONS, PAY_MOVE_TAX,
};
use crate::combat::{any_damage_is_lethal, kill_units};
use crate::conditions::holds;
use crate::cost::spend;
use crate::decisions::{legal_targets, location_named_by, NO_TARGET};
use crate::enter::enter_board;
use crate::layers::{controller_of, is_unit, might_of, movement_restricted};
use crate::play::valid_play_locations;
use crate::prelude::*;
use crate::restrictions::cannot_play;
use crate::showdown::closed_to_outsiders;
use crate::state::{
    is_seated, legend_exhausted, legends_of, opponents_of, owner_of, parse_player, player_key, same_location, seat_ref, turn_order_from,
    with_legend_status,
};

/// `Number.MAX_SAFE_INTEGER`: "any number" of units has no Might limit, so the bound is never reached.
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// `{ state, events: [] }`.
fn unchanged(state: &GameState) -> EffectOutcome {
    EffectOutcome { state: state.clone(), events: Vec::new(), pause: None }
}

/// `{ state, events, pause: { decision: { player, prompt }, resume, context } }`.
fn paused(state: &GameState, events: Vec<GameEvent>, player: PlayerId, prompt: DecisionPrompt, resume: Effect, context: EffectContext) -> EffectOutcome {
    EffectOutcome {
        state: state.clone(),
        events,
        pause: Some(EffectPause { decision: PendingDecision { player, prompt }, resume, context }),
    }
}

/// `{ kind: "chooseFromRevealed", legal, keep: 1 }`.
fn pick_one(legal: Vec<Str>) -> DecisionPrompt {
    DecisionPrompt::ChooseFromRevealed { legal, keep: 1, may_fund: None }
}

/// `{ kind: "chooseFromRevealed", legal, keep: 1, mayFund: true }`.
fn pick_one_funded(legal: Vec<Str>) -> DecisionPrompt {
    DecisionPrompt::ChooseFromRevealed { legal, keep: 1, may_fund: Some(True) }
}

/// `{ kind: "chooseUnitsWithin", legal, maxMight: Number.MAX_SAFE_INTEGER }`.
fn any_number_of(legal: Vec<Str>) -> DecisionPrompt {
    DecisionPrompt::ChooseUnitsWithin { legal, max_might: MAX_SAFE_INTEGER }
}

/// `[...legal, NO_TARGET]`.
fn or_none(legal: &[Str]) -> Vec<Str> {
    let mut out = legal.to_vec();
    out.push(NO_TARGET.into());
    out
}

/// `context.targets[index]`, where a negative index reads nothing.
fn target_at(context: &EffectContext, index: i64) -> Option<&Str> {
    if index < 0 {
        None
    } else {
        context.targets.get(index as usize)
    }
}

/// `context.answer ?? []`.
fn answers(context: &EffectContext) -> &[Str] {
    context.answer.as_deref().unwrap_or(&[])
}

/// `(context.answer ?? [])[0]`.
fn first_answer(context: &EffectContext) -> Option<&Str> {
    answers(context).first()
}

/// `const { answer: _, ...clean } = context`.
fn without_answer(context: &EffectContext) -> EffectContext {
    let mut clean = context.clone();
    clean.answer = None;
    clean
}

/// `{ ...context, targets }`.
fn with_targets(context: &EffectContext, targets: Vec<Str>) -> EffectContext {
    let mut next = context.clone();
    next.targets = targets;
    next
}

/// `{ ...context, answer }`.
fn with_answer(context: &EffectContext, answer: Vec<Str>) -> EffectContext {
    let mut next = context.clone();
    next.answer = Some(answer);
    next
}

/// `[...new Set(items)]`: dedupes, keeping the first occurrence.
fn distinct(items: &[Str]) -> Vec<Str> {
    let set: IndexSet<&Str> = items.iter().collect();
    set.into_iter().cloned().collect()
}

/// `list.slice(0, n)`, a negative `n` counting from the end.
fn js_take(list: &[Str], n: i64) -> Vec<Str> {
    let len = list.len() as i64;
    let end = if n < 0 { (len + n).max(0) } else { n.min(len) };
    list[..end as usize].to_vec()
}

/// `state.cards[id]?.type === card_type`.
fn has_type(state: &GameState, id: &str, card_type: CardType) -> bool {
    state.cards.get(id).map(|card| card.r#type) == Some(card_type)
}

/// R178.3 — either of a card's types (`cardIsType`).
fn is_type(state: &GameState, id: &str, card_type: CardType) -> bool {
    crate::state::card_is_type(state.cards.get(id), card_type)
}

/// `state.cards[id]?.might ?? 0`.
fn printed_might(state: &GameState, id: &str) -> i64 {
    state.cards.get(id).and_then(|card| card.might).unwrap_or(0)
}

/// `(state.cards[id]?.tags ?? []).includes("Equipment")`.
fn is_equipment(state: &GameState, id: &str) -> bool {
    state.cards.get(id).and_then(|card| card.tags.as_ref()).is_some_and(|tags| tags.iter().any(|tag| tag == "Equipment"))
}

/// `{ ...state, players: { ...state.players, [player]: seat } }`, in place.
fn set_seat(state: &mut GameState, player: &PlayerId, seat: PlayerState) {
    state.players.insert(player_key(player).into(), seat);
}

/// Appends a modifier with no `untilLeaves` or `untilEndingPhaseOf`.
fn push_modifier(state: &mut GameState, id: Str, target_id: Str, modification: Modification, duration: Duration) {
    state.modifiers.push(Modifier { id, target_id, modification, duration, until_leaves: None, until_ending_phase_of: None });
}

/// TypeScript hands an `EffectContext` to `holds` as it is; `holds` reads the
/// fields `ConditionContext` names (see `actions.rs`, `condition_context`).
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

/// `{ op: "dealDamage", amount, targetIndex }`.
fn deal_damage(amount: i64, target_index: i64) -> Effect {
    Effect::DealDamage {
        amount,
        target_index,
        per_revealed: None,
        might_of: None,
        assault_of_source: None,
        shield_of_source: None,
        shield_of: None,
        damage_of: None,
        bonus_per_name_in_trash: None,
        energy_cost_of: None,
    }
}

/// `{ op: "modifyMight", amount, duration, targetIndex }`.
fn modify_might(amount: i64, duration: Duration, target_index: i64) -> Effect {
    Effect::ModifyMight {
        amount: Some(amount),
        double: None,
        duration,
        min: None,
        max: None,
        target_index,
        per_enemy_there: None,
        might_of: None,
        energy_cost_of_paid: None,
        per_exhausted_friendly: None,
    }
}

/// `{ op: "moveUnit", targetIndex, to: "base" }`.
fn move_home(target_index: i64) -> Effect {
    Effect::MoveUnit { target_index, to: EffectMoveUnitTo::Base, at_target_index: None, via_base: None }
}

/// `{ op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 }`.
fn move_to_chosen_battlefield() -> Effect {
    Effect::MoveUnit { target_index: 0, to: EffectMoveUnitTo::ChosenBattlefield, at_target_index: Some(1), via_base: None }
}

/// `{ op: "kill", targetIndex }`.
fn kill(target_index: i64) -> Effect {
    Effect::Kill { target_index, controller_draws: None, controller_then: None, replacement_asked: None }
}

/// `{ op: "eachUnitHere", controller: "enemy", effect }`, with `atTargetIndex` when given.
fn each_enemy_here(effect: Effect, at_target_index: Option<i64>) -> Effect {
    Effect::EachUnitHere {
        effect: Box::new(effect),
        controller: Some(ConditionAloneThereUnits::Enemy),
        anywhere: None,
        at_battlefields: None,
        in_bases: None,
        include_gear: None,
        in_combat: None,
        damaged: None,
        exclude_source: None,
        except_target_index: None,
        at_target_index,
        gear_only: None,
    }
}

/// `{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect }`.
fn when_i_die(effect: Effect) -> Ability {
    let trigger: TriggerCondition =
        serde_json::from_value(json!({ "on": "permanentKilled", "subject": "self" })).expect("a permanentKilled trigger parses");
    Ability::Triggered {
        trigger,
        from_trash: None,
        from_deck: None,
        each_event: None,
        requires: None,
        effect: Box::new(effect),
        modes: None,
        distinct_modes: None,
        modes_once_per_turn: None,
        optional: None,
        targeting: None,
        targets_subject: None,
        targets_source: None,
        targets_banished_with: None,
        costs: None,
        once_per_turn: None,
        controller_is_event_player: None,
        uncontrolled: None,
    }
}

/// A `playFromBanishment` modification with only the given options set.
fn play_from_banishment(card_id: &str) -> Modification {
    Modification::PlayFromBanishment {
        layer: ModificationGrantKeywordLayer::Ability,
        card_id: card_id.into(),
        immediate: Some(True),
        reduce_energy: None,
        any_timing: None,
        empower: None,
        ignore_cost: None,
        waive_energy: None,
        alternate_cost: None,
    }
}

/// JavaScript's `Number(text)` for a string: surrounding whitespace ignored,
/// empty is 0, `0x`/`0o`/`0b` prefixes, decimal with an exponent, `Infinity`;
/// anything else is NaN. (A copy of `actions.rs`'s private `js_number`.)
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

/// `Number((context.answer ?? [])[0] ?? 0)`, when `Number.isInteger` of it and above 0.
fn positive_integer_answer(context: &EffectContext) -> Option<i64> {
    let x = first_answer(context).map(|answer| js_number(answer)).unwrap_or(0.0);
    if !x.is_finite() || x.fract() != 0.0 || x <= 0.0 {
        return None;
    }
    Some(x as i64)
}

/// `Array.from({ length: most + 1 }, (_, i) => String(i))`.
fn numbers_up_to(most: i64) -> Vec<Str> {
    (0..=most).map(|i| Str::from(i.to_string())).collect()
}

/// `case "grantFlowFromTrash"`: TypeScript `engine/src/abilities.ts:7817-7839`.
pub fn op_grant_flow_from_trash(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantFlowFromTrash { duration } = effect else { unreachable!() };
    let legal: Vec<Str> = seat_ref(state, &context.controller).trash.iter().filter(|card_id| has_type(state, card_id, CardType::Spell)).cloned().collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    let rest = Effect::TakeFlowGrant { duration: *duration, legal: legal.clone() };
    if legal.len() == 1 {
        return execute(state, &rest, &with_answer(context, legal));
    }
    paused(state, Vec::new(), context.controller, pick_one(legal), rest, context.clone())
}

/// `case "takeFlowGrant"`: TypeScript `engine/src/abilities.ts:7840-7876`.
pub fn op_take_flow_grant(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TakeFlowGrant { duration, legal } = effect else { unreachable!() };
    let Some(spell_id) = answers(context).first() else { return unchanged(state) };
    if !legal.contains(spell_id) || !seat_ref(state, &context.controller).trash.contains(spell_id) {
        return unchanged(state);
    }
    let Some(card) = state.cards.get(spell_id) else { return unchanged(state) };
    // "[Flow] equal to its cost" — R829.1.c.1's alternate cost is the
    // spell's own printed cost, Energy and Power both (R711). A modifier on
    // the card where it lies, which `characteristicsOf` reads back as a
    // cost keyword even off the board; R317.2.c ends it with the turn.
    let costs: Vec<AbilityCost> =
        serde_json::from_value(json!([{ "kind": "pay", "cost": card.cost }])).expect("a pay cost parses");
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("flow-{}-{}", state.modifiers.len(), spell_id).into(),
        spell_id.clone(),
        Modification::GrantCostKeyword { layer: ModificationGrantKeywordLayer::Ability, keyword: ModificationGrantCostKeywordKeyword::Flow, costs },
        *duration,
    );
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "grantPlayFromHand"`: TypeScript `engine/src/abilities.ts:7877-7909`.
pub fn op_grant_play_from_hand(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantPlayFromHand { card_type, max_energy, waive_energy, duration, keyword, ignore_cost, here, any_timing, immediate } = effect else {
        unreachable!()
    };
    let destination = if here.is_some() {
        state.permanents.get(&context.source_id).map(|p| p.location.clone()).or_else(|| context.source_location.clone())
    } else {
        None
    };
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("handplay-{}-{}", state.modifiers.len(), player_key(&context.controller)).into(),
        player_key(&context.controller).into(),
        Modification::PlayFromHand {
            layer: ModificationGrantKeywordLayer::Ability,
            card_type: *card_type,
            max_energy: *max_energy,
            waive_energy: *waive_energy,
            keyword: *keyword,
            ignore_cost: *ignore_cost,
            destination,
            any_timing: *any_timing,
            immediate: *immediate,
        },
        *duration,
    );
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "grantFreeHide"`: TypeScript `engine/src/abilities.ts:7910-7926`.
pub fn op_grant_free_hide(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantFreeHide { duration } = effect else { unreachable!() };
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("freehide-{}-{}", state.modifiers.len(), player_key(&context.controller)).into(),
        player_key(&context.controller).into(),
        Modification::HideIgnoringCost { layer: ModificationGrantKeywordLayer::Ability },
        *duration,
    );
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "conditional"`: TypeScript `engine/src/abilities.ts:7927-7934`.
pub fn op_conditional(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Conditional { test, then, otherwise } = effect else { unreachable!() };
    let branch = if holds(state, test, &condition_context(context)) { Some(then) } else { otherwise.as_ref() };
    let Some(branch) = branch else { return unchanged(state) };
    execute(state, branch, context)
}

/// `case "splitDamage"`: TypeScript `engine/src/abilities.ts:7935-7961`.
pub fn op_split_damage(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SplitDamage { target_index, among, per_kill, amount, one_battlefield } = effect else { unreachable!() };
    let dealer = target_at(context, *target_index);
    if amount.is_none() && dealer.is_none_or(|dealer| !state.permanents.contains_key(dealer)) {
        return unchanged(state);
    }
    // R715.3 (2026-10-09) — "If the Deal action Splits damage, then the Bonus
    // Damage applies to the amount of Damage that will be Split" (its own
    // example: Volibear, Furious with Annie, Fiery splits 6, among up to 6
    // units). Added once, here, so the shares below carry none of it; only a
    // location's Bonus Damage (Void Gate, on units there) is still per unit.
    // R715.4: nothing to split, no Bonus Damage.
    let base = amount.unwrap_or_else(|| might_of(state, dealer.expect("checked above")));
    let split_bonus = if base > 0 { bonus_damage_for(state, &context.controller, Some(&context.source_id)) } else { 0 };
    execute(
        state,
        &Effect::SplitDamageRest {
            remaining: base + split_bonus,
            assigned: Vec::new(),
            among: among.clone(),
            per_kill: per_kill.clone(),
            one_battlefield: *one_battlefield,
        },
        context,
    )
}

/// `case "splitDamageRest"`: TypeScript `engine/src/abilities.ts:7962-8029`.
pub fn op_split_damage_rest(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SplitDamageRest { remaining, assigned, among, per_kill, one_battlefield } = effect else { unreachable!() };
    // The point just placed, if this is a resumption.
    let answer = answers(context);
    let mut assigned: Vec<Str> = assigned.clone();
    assigned.extend(answer.iter().take(1).cloned());
    let mut remaining = *remaining - (answer.len() as i64).min(1);
    // Scorched Earth — "at a single battlefield": where the first unit
    // given a point stands is where every later point goes.
    let single: Option<Location> = if one_battlefield.is_some() {
        state.permanents.get(assigned.first().map(Str::as_str).unwrap_or("")).map(|p| p.location.clone())
    } else {
        None
    };
    let legal: Vec<Str> = legal_targets(state, &context.controller, among, Some(&context.source_id), None, None, None, None)
        .into_iter()
        .filter(|id| id != NO_TARGET)
        .filter(|id| match &single {
            None => true,
            Some(single) => same_location(state.permanents.get(id).map(|p| &p.location).unwrap_or(single), single),
        })
        .collect();
    let asked = without_answer(context);

    if remaining > 0 && legal.len() > 1 {
        return paused(
            state,
            Vec::new(),
            context.controller,
            // One point to one unit: the "choice made while an effect
            // resolves" shape, answered with a single card.
            pick_one(legal),
            Effect::SplitDamageRest { remaining, assigned, among: among.clone(), per_kill: per_kill.clone(), one_battlefield: *one_battlefield },
            asked,
        );
    }
    // With one candidate there is nothing to ask: the rest is all its.
    if remaining > 0 && legal.len() == 1 {
        while remaining > 0 {
            assigned.push(legal[0].clone());
            remaining -= 1;
        }
    }

    // R355.14.f — each recipient gets a positive share; they are dealt
    // together, in the order first chosen.
    let recipients: Vec<Str> = distinct(&assigned).into_iter().filter(|id| state.permanents.contains_key(id)).collect();
    if recipients.is_empty() {
        return unchanged(state);
    }
    // R715.3 — the player's and the source's Bonus Damage is already among
    // the points placed (`splitDamage`); a location's is still each unit's.
    let mut steps: Vec<Effect> = recipients
        .iter()
        .map(|id| Effect::ApplyDamage {
            target_id: id.clone(),
            amount: assigned.iter().filter(|each| *each == id).count() as i64 + bonus_damage_at(state, id),
        })
        .collect();
    steps.push(Effect::KillLethallyDamaged { per_kill: per_kill.clone() });
    execute(state, &Effect::Seq { steps }, &with_targets(&asked, recipients))
}

/// `case "killLethallyDamaged"`: TypeScript `engine/src/abilities.ts:8030-8063`.
pub fn op_kill_lethally_damaged(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillLethallyDamaged { per_kill } = effect else { unreachable!() };
    // R142.4.b — lethal is a non-zero amount at or above the unit's Might.
    let lethal: Vec<Str> = context
        .targets
        .iter()
        .filter(|id| {
            state.permanents.get(*id).is_some_and(|permanent| {
                permanent.damage > 0 && (permanent.damage >= might_of(state, id) || any_damage_is_lethal(state, permanent))
            })
        })
        .cloned()
        .collect();
    // Mordekaiser, Twice Slain — his death is left to the cleanup that
    // follows, which asks his controller (a pause here would be overtaken
    // by that cleanup, asking first); the others still die here and count.
    let waiting: Vec<Str> =
        lethal.iter().filter(|id| death_question(state, std::slice::from_ref(*id), &IndexMap::default()).is_some()).cloned().collect();
    // R428.1.a.2 would kill them in the cleanup that follows anyway; doing
    // it here is what lets "each unit this kills" be counted. A death with
    // two replacements to order (R372) is left to that cleanup instead.
    let dying: Vec<Str> = if waiting.is_empty() { lethal.clone() } else { lethal.iter().filter(|id| !waiting.contains(id)).cloned().collect() };
    let killed = kill_units(state, &dying, None);
    if killed.choice.is_some() {
        return unchanged(state);
    }
    let kills = killed.events.iter().filter(|event| matches!(event, GameEvent::UnitKilled { card_id, .. } if lethal.contains(card_id))).count();
    let per_kill = match per_kill {
        Some(per_kill) if kills != 0 => per_kill,
        _ => return EffectOutcome { state: killed.state, events: killed.events, pause: None },
    };
    let steps: Vec<Effect> = (0..kills).map(|_| (**per_kill).clone()).collect();
    let after = execute(&killed.state, &Effect::Seq { steps }, context);
    let mut events = killed.events;
    events.extend(after.events);
    EffectOutcome { state: after.state, events, pause: after.pause }
}

/// `case "revealBanishPlay"`: TypeScript `engine/src/abilities.ts:8064-8106`.
pub fn op_reveal_banish_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RevealBanishPlay { count, only_type, reduce_energy, rest, or_type, look, empower, max_might, ignore_cost } = effect else {
        unreachable!()
    };
    let revealed = js_take(&seat_ref(state, &context.controller).main_deck, *count);
    if revealed.is_empty() {
        return unchanged(state);
    }
    // Wild Claw — "Look at": seen by its controller, not revealed (R424.2.b).
    let mut shown: Vec<GameEvent> = if look.is_some() {
        vec![GameEvent::CardsSeen { player_id: context.controller, card_ids: revealed.clone() }]
    } else {
        revealed.iter().map(|card_id| GameEvent::CardRevealed { player_id: context.controller, card_id: card_id.clone() }).collect()
    };
    // Undertitan — "As I'm revealed from your deck". Looking is not revealing.
    let lifted_state;
    let state = if look.is_none() {
        let lifted = revealed_from_deck(state, &context.controller, &revealed);
        shown.extend(lifted.events);
        lifted_state = lifted.state;
        &lifted_state
    } else {
        state
    };
    let eligible: Vec<Str> = revealed
        .iter()
        .filter(|id| {
            only_type.is_none_or(|only| is_type(state, id, only)) || or_type.is_some_and(|or_type| is_type(state, id, or_type))
        })
        .filter(|id| max_might.is_none_or(|max| printed_might(state, id) <= max))
        .cloned()
        .collect();
    paused(
        state,
        shown,
        context.controller,
        // R355.13 — "you may" includes choosing none.
        pick_one(or_none(&eligible)),
        Effect::BanishRevealedToPlay { revealed, reduce_energy: *reduce_energy, rest: *rest, empower: *empower, ignore_cost: *ignore_cost },
        context.clone(),
    )
}

/// `case "banishRevealedToPlay"`: TypeScript `engine/src/abilities.ts:8107-8164`.
pub fn op_banish_revealed_to_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishRevealedToPlay { revealed, reduce_energy, rest, empower, ignore_cost } = effect else { unreachable!() };
    let player = seat_ref(state, &context.controller);
    let picked = answers(context).iter().find(|id| revealed.contains(id) && player.main_deck.contains(id));
    let others: Vec<Str> = revealed.iter().filter(|id| Some(*id) != picked && player.main_deck.contains(id)).cloned().collect();
    // Void Rush — "Draw any you didn't banish": into the hand, in the order
    // they were revealed, rather than to the bottom. Spiritforged errata
    // (2026-01-14): the banished one is not drawn, played or not; one
    // left unplayed stays in Banishment. It used to say "any you did not
    // play this way", and the engine drew a banished card that was not
    // played.
    let draw_rest = *rest == Some(EffectRevealBanishPlayRest::Draw);
    // R416.1 — the rest go to the bottom, in the order they were revealed.
    let mut main_deck: Vec<Str> = player.main_deck.iter().filter(|id| Some(*id) != picked && !others.contains(id)).cloned().collect();
    if !draw_rest {
        main_deck.extend(others.iter().cloned());
    }
    let mut events: Vec<GameEvent> = others
        .iter()
        .map(|card_id| {
            if draw_rest {
                GameEvent::CardDrawn { player_id: context.controller, card_id: card_id.clone() }
            } else {
                GameEvent::CardRecycled { player_id: context.controller, card_id: card_id.clone() }
            }
        })
        .collect();
    let mut seat = player.clone();
    seat.main_deck = main_deck.into();
    if draw_rest {
        seat.hand.extend(others.iter().cloned());
    }
    if let Some(picked) = picked {
        seat.banished.push(picked.clone());
    }
    let mut next = state.clone();
    set_seat(&mut next, &context.controller, seat);
    if let Some(picked) = picked {
        events.insert(0, GameEvent::Banished { player_id: context.controller, card_id: picked.clone() });
        let id = format!("banishPlay-{}-{}", next.modifiers.len(), picked);
        let mut modification = play_from_banishment(picked);
        if let Modification::PlayFromBanishment { reduce_energy: reduce, empower: emp, ignore_cost: ignore, .. } = &mut modification {
            *reduce = *reduce_energy;
            *emp = *empower;
            *ignore = *ignore_cost;
        }
        push_modifier(&mut next, id.into(), player_key(&context.controller).into(), modification, Duration::ThisTurn);
    }
    EffectOutcome { state: next, events, pause: None }
}

/// `case "setLegend"`: TypeScript `engine/src/abilities.ts:8165-8191`.
pub fn op_set_legend(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SetLegend { who: named_who, exhausted, chosen } = effect else { unreachable!() };
    let who = match named_who {
        EffectSetLegendWho::You => Some(context.controller),
        EffectSetLegendWho::Opponent => opponents_of(state, &context.controller).first().copied(),
    };
    let Some(who) = who else { return unchanged(state) };
    // R355.10.g (2026-10-09) — with more than one legend there (Neeko,
    // Blending In), the controller chooses which as this resolves. Only a
    // legend the instruction would change is offered: readying a ready one
    // does nothing (R414.1).
    let open: Vec<Str> = legends_of(state, &who).into_iter().filter(|legend_id| legend_exhausted(state, legend_id) != *exhausted).collect();
    let named = if chosen.is_some() {
        first_answer(context)
    } else if open.len() == 1 {
        open.first()
    } else {
        None
    };
    let Some(named) = named.filter(|named| open.contains(named)) else {
        if chosen.is_some() || open.is_empty() {
            return unchanged(state);
        }
        return paused(
            state,
            Vec::new(),
            context.controller,
            pick_one(open),
            Effect::SetLegend { who: *named_who, exhausted: *exhausted, chosen: Some(True) },
            context.clone(),
        );
    };
    let next = with_legend_status(state, named, &WithLegendStatusStatus { exhausted: Some(*exhausted), empowered: None });
    let event = if *exhausted {
        GameEvent::ObjectExhausted { player_id: who, card_id: named.clone() }
    } else {
        GameEvent::ObjectReadied { player_id: who, card_id: named.clone() }
    };
    EffectOutcome { state: next, events: vec![event], pause: None }
}

/// `case "addChosenLegend"`: TypeScript `engine/src/abilities.ts:8192-8243`.
pub fn op_add_chosen_legend(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AddChosenLegend { chosen } = effect else { unreachable!() };
    // R440.3.c (2026-10-09) — "only one of those Game Objects may exist in
    // play at a time. If a player would Create a Game Object that already
    // exists on the board or on the chain, that action is Negated": a
    // legend already in some Legend Zone is not offered again (the
    // ruling's "at most one legend on the board per legend chosen").
    let seat = seat_ref(state, &context.controller);
    let mut in_play: IndexSet<Str> = state.turn_order.iter().flat_map(|id| legends_of(state, id)).collect();
    // A stale entry for this source (it left and came back without the
    // board path noticing) is gone with that earlier stay (R124).
    let added = seat.added_legends.as_deref().unwrap_or(&[]);
    for legend in added.iter().filter(|legend| legend.while_on_board == context.source_id) {
        in_play.shift_remove(&legend.card_id);
    }
    // R440.3.b (2026-10-09) — "while I'm on the board": with its source gone already,
    // the duration is over before it begins, and nothing is created.
    if !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    // "Those legends": the ones its controller chose for their own deck
    // (R103.1). Radiance FAQ (2026-10-26), item 1: a player who plays an
    // opponent's Neeko through Kharox adds a legend *they* chose, as if the
    // Neeko were their own, and none of its owner's; with no Neeko in their
    // own deck they chose nothing, and the instruction is ignored.
    let open: Vec<Str> = seat
        .chosen_legends
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|legend_id| !in_play.contains(*legend_id) && has_type(state, legend_id, CardType::Legend))
        .cloned()
        .collect();
    let named = if chosen.is_some() {
        first_answer(context)
    } else if open.len() == 1 {
        open.first()
    } else {
        None
    };
    let Some(named) = named.filter(|named| open.contains(named)) else {
        if chosen.is_some() || open.is_empty() {
            return unchanged(state);
        }
        return paused(state, Vec::new(), context.controller, pick_one(open), Effect::AddChosenLegend { chosen: Some(True) }, context.clone());
    };
    let mut kept: Vec<AddedLegend> = added.iter().filter(|legend| legend.while_on_board != context.source_id).cloned().collect();
    // R174.2.b (2026-10-09) — "Created ready unless the effect specifies otherwise."
    kept.push(AddedLegend { card_id: named.clone(), while_on_board: context.source_id.clone(), exhausted: false, empowered: false });
    let mut next_seat = seat.clone();
    next_seat.added_legends = Some(kept);
    let mut next = state.clone();
    set_seat(&mut next, &context.controller, next_seat);
    EffectOutcome {
        state: next,
        events: vec![GameEvent::LegendAdded { player_id: context.controller, card_id: named.clone(), source_id: context.source_id.clone() }],
        pause: None,
    }
}

/// `case "revealTopDrawIf"`: TypeScript `engine/src/abilities.ts:8244-8279`.
pub fn op_reveal_top_draw_if(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RevealTopDrawIf { card_type, mighty, otherwise } = effect else { unreachable!() };
    let Some(top) = seat_ref(state, &context.controller).main_deck.first().cloned() else { return unchanged(state) };
    // Undertitan — "As I'm revealed from your deck".
    let lifted = revealed_from_deck(state, &context.controller, std::slice::from_ref(&top));
    let state = &lifted.state;
    // Read after the reveal: Undertitan's [Add] [2] went into this seat's
    // pool, and a seat read before it would write the old pool back.
    let player = seat_ref(state, &context.controller);
    let shown = GameEvent::CardRevealed { player_id: context.controller, card_id: top.clone() };
    let rest: Vec<Str> = player.main_deck.iter().skip(1).cloned().collect();
    // Raving Witness — "[Mighty]": printed Might 5+ (R708, R711).
    let mighty_enough = mighty.is_none() || printed_might(state, &top) >= 5;
    let mut events = vec![shown];
    events.extend(lifted.events.iter().cloned());
    let mut seat = player.clone();
    if is_type(state, &top, *card_type) && mighty_enough {
        seat.main_deck = rest.into();
        seat.hand.push(top.clone());
        let mut next = state.clone();
        set_seat(&mut next, &context.controller, seat);
        events.push(GameEvent::CardDrawn { player_id: context.controller, card_id: top });
        return EffectOutcome { state: next, events, pause: None };
    }
    if let Some(otherwise) = otherwise {
        seat.main_deck = rest.into();
        seat.trash.push(top.clone());
        let mut trashed = state.clone();
        set_seat(&mut trashed, &context.controller, seat);
        events.push(GameEvent::CardBurned { player_id: context.controller, card_id: top });
        let Some(then) = &otherwise.then else { return EffectOutcome { state: trashed, events, pause: None } };
        let then = execute(&trashed, then, context);
        events.extend(then.events);
        return EffectOutcome { state: then.state, events, pause: then.pause };
    }
    // R416.1 — recycled to the bottom.
    seat.main_deck = rest.into();
    seat.main_deck.push(top.clone());
    let mut next = state.clone();
    set_seat(&mut next, &context.controller, seat);
    events.push(GameEvent::CardRecycled { player_id: context.controller, card_id: top });
    EffectOutcome { state: next, events, pause: None }
}

/// `case "opponentGuessesTopType"`: TypeScript `engine/src/abilities.ts:8280-8297`.
pub fn op_opponent_guesses_top_type(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::OpponentGuessesTopType { player_index } = effect else { unreachable!() };
    // "Choose an opponent": the chosen one, or the only one in a Duel.
    let Some(guesser) = chosen_opponent(state, context, *player_index) else { return unchanged(state) };
    // With no card to reveal the guess decides nothing, so it is not asked.
    if seat_ref(state, &context.controller).main_deck.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        // The guessing player answers, as Party Favors' opponent does.
        guesser,
        DecisionPrompt::ChooseOne { legal: GUESS_OPTIONS.iter().map(|(name, _)| (*name).into()).collect(), may_fund: None },
        Effect::RevealTopAgainstGuess { guess: None },
        context.clone(),
    )
}

/// `case "revealTopAgainstGuess"`: TypeScript `engine/src/abilities.ts:8298-8331`.
pub fn op_reveal_top_against_guess(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RevealTopAgainstGuess { guess } = effect else { unreachable!() };
    let Some(guess) = guess else {
        let answer = first_answer(context).map(Str::as_str).unwrap_or("");
        let Some((_, guess)) = GUESS_OPTIONS.iter().find(|(name, _)| *name == answer) else { return unchanged(state) };
        // The guess is kept on the effect: Void Hatchling's look at the top
        // card may ask its own question before the reveal (`deckRevealPeek`).
        return execute(state, &Effect::RevealTopAgainstGuess { guess: Some(*guess) }, &without_answer(context));
    };
    let Some(top) = seat_ref(state, &context.controller).main_deck.first().cloned() else { return unchanged(state) };
    // Undertitan — "As I'm revealed from your deck".
    let lifted = revealed_from_deck(state, &context.controller, std::slice::from_ref(&top));
    let player = seat_ref(&lifted.state, &context.controller);
    let rest: Vec<Str> = player.main_deck.iter().filter(|id| **id != top).cloned().collect();
    let mut events = vec![GameEvent::CardRevealed { player_id: context.controller, card_id: top.clone() }];
    events.extend(lifted.events.iter().cloned());
    let mut seat = player.clone();
    seat.main_deck = rest.into();
    // "If it has that type": the card's printed type (R711, it is in a Main Deck).
    if has_type(&lifted.state, &top, *guess) {
        // R416.1 — recycled to the bottom of the Main Deck.
        seat.main_deck.push(top.clone());
        events.push(GameEvent::CardRecycled { player_id: context.controller, card_id: top });
    } else {
        // R414.1 — "Otherwise, draw it": that card, into the hand.
        seat.hand.push(top.clone());
        events.push(GameEvent::CardDrawn { player_id: context.controller, card_id: top });
    }
    let mut next = lifted.state.clone();
    set_seat(&mut next, &context.controller, seat);
    EffectOutcome { state: next, events, pause: None }
}

/// `case "moveFriendlyHomeFrom"`: TypeScript `engine/src/abilities.ts:8332-8356`.
pub fn op_move_friendly_home_from(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveFriendlyHomeFrom { battlefield_index } = effect else { unreachable!() };
    let Some(battlefield_id) = target_at(context, *battlefield_index) else { return unchanged(state) };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            matches!(&p.location, Location::Battlefield { id } if id == battlefield_id)
                && is_unit(state, &p.card_id)
                && controller_of(state, &p.card_id) == context.controller
        })
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    // "Any number": no Might limit, so the bound is never reached.
    paused(state, Vec::new(), context.controller, any_number_of(legal.clone()), Effect::MoveChosenHome { legal }, context.clone())
}

/// `case "moveChosenHome"`: TypeScript `engine/src/abilities.ts:8357-8369`.
pub fn op_move_chosen_home(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveChosenHome { legal } = effect else { unreachable!() };
    let chosen: Vec<&Str> = answers(context).iter().filter(|id| legal.contains(id) && state.permanents.contains_key(*id)).collect();
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let clean = without_answer(context);
    for unit_id in chosen {
        let moved = execute(&current, &move_home(0), &with_targets(&clean, vec![unit_id.clone()]));
        current = moved.state;
        events.extend(moved.events);
    }
    EffectOutcome { state: current, events, pause: None }
}

/// `case "moveUnitsHereHome"`: TypeScript `engine/src/abilities.ts:8370-8395`.
pub fn op_move_units_here_home(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveUnitsHereHome { controller, max_might } = effect else { unreachable!() };
    // "Here" is where the source stands, or stood (R323.4).
    let here = state.permanents.get(&context.source_id).map(|p| &p.location).or(context.source_location.as_ref());
    let Some(here @ Location::Battlefield { .. }) = here else { return unchanged(state) };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            if !is_unit(state, &p.card_id) || !same_location(&p.location, here) {
                return false;
            }
            let mine = controller_of(state, &p.card_id) == context.controller;
            if if *controller == ConditionAloneThereUnits::Enemy { mine } else { !mine } {
                return false;
            }
            max_might.is_none_or(|max| might_of(state, &p.card_id) <= max)
        })
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    // "Any number" (R355.8 includes none); the Might cap is per unit, so
    // the total is unbounded.
    paused(state, Vec::new(), context.controller, any_number_of(legal.clone()), Effect::MoveChosenHome { legal }, context.clone())
}

/// `case "raiseSourceMightTo"`: TypeScript `engine/src/abilities.ts:8396-8406`.
pub fn op_raise_source_might_to(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RaiseSourceMightTo { target_index, duration } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    if !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    // R477.3.b — "increased to" from a resolving effect is worked out now and
    // remembered as a plain increase; never a decrease (R477.3.c).
    let gap = might_of(state, target_id) - might_of(state, &context.source_id);
    if gap <= 0 {
        return unchanged(state);
    }
    execute(state, &modify_might(gap, *duration, 0), &with_targets(context, vec![context.source_id.clone()]))
}

/// `case "eachKeepsOneUnit"`: TypeScript `engine/src/abilities.ts:8407-8409`.
pub fn op_each_keeps_one_unit(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::EachKeepsOneUnit {} = effect else { unreachable!() };
    keep_one_each(state, context, &[], &turn_order_from(state, &context.controller))
}

/// `case "keepChosenUnit"`: TypeScript `engine/src/abilities.ts:8410-8415`.
pub fn op_keep_chosen_unit(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KeepChosenUnit { kept, players, legal } = effect else { unreachable!() };
    let picked = answers(context).iter().find(|id| legal.contains(id) && state.permanents.contains_key(*id));
    let clean = without_answer(context);
    let mut next_kept = kept.clone();
    if let Some(picked) = picked {
        next_kept.push(picked.clone());
    }
    keep_one_each(state, &clean, &next_kept, players)
}

/// "Then ready two of them": every Sand Soldier this effect played. A unit
/// token played in place of one (Heimerdinger, Academy Instructor's Mech) is
/// one of "them" too: R375, it inherits what this linked instruction does to
/// the replaced play.
fn fresh_soldiers(s: &GameState, from: i64) -> Vec<Str> {
    let mut ids: Vec<Str> = Vec::new();
    let mut i = from;
    while i < s.tokens_created {
        let suffix = format!("-{i}");
        let id = s.permanents.keys().find(|key| key.starts_with("token-") && key.ends_with(&suffix) && has_type(s, key, CardType::Unit));
        if let Some(id) = id {
            if s.permanents.get(id).is_some_and(|p| p.exhausted) {
                ids.push(id.clone());
            }
        }
        i += 1;
    }
    ids
}

/// `case "soldiersPerEquipment"`: TypeScript `engine/src/abilities.ts:8416-8483`.
pub fn op_soldiers_per_equipment(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SoldiersPerEquipment { ready, resumed, from, ready_left } = effect else { unreachable!() };
    let from = from.unwrap_or(state.tokens_created);
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let clean = without_answer(context);
    let mut left = ready_left.unwrap_or(*ready);
    if ready_left.is_none() {
        let count = state
            .permanents
            .values()
            .filter(|p| controller_of(state, &p.card_id) == context.controller && has_type(state, &p.card_id, CardType::Gear) && is_equipment(state, &p.card_id))
            .count() as i64;
        if resumed.is_none() && count == 0 {
            return unchanged(state);
        }
        let default_effect = Effect::CreateToken {
            token: TokenKind::SandSoldier,
            count,
            ready: None,
            to: None,
            copy_of_target: None,
            copy_of_source: None,
            grants: None,
            extra_asked: None,
            swap_asked: None,
            placing: None,
            together: None,
            at_target_index: None,
        };
        let made = execute(state, resumed.as_deref().unwrap_or(&default_effect), context);
        // Zilean's "you may", or the question of where a Sand Soldier goes
        // (R355.2), stopped the tokens to ask: come back here after.
        if let Some(pause) = made.pause {
            return EffectOutcome {
                state: made.state,
                events: made.events,
                pause: Some(EffectPause {
                    decision: pause.decision,
                    resume: Effect::SoldiersPerEquipment { ready: *ready, resumed: Some(Box::new(pause.resume)), from: Some(from), ready_left: None },
                    context: pause.context,
                }),
            };
        }
        current = made.state;
        events.extend(made.events);
    }
    fn ready_one(current: &mut GameState, events: &mut Vec<GameEvent>, left: &mut i64, clean: &EffectContext, token_id: &str) {
        let readied = execute(current, &Effect::Ready { target_index: 0 }, &with_targets(clean, vec![token_id.into()]));
        *current = readied.state;
        events.extend(readied.events);
        *left -= 1;
    }
    let picked = if ready_left.is_none() { None } else { first_answer(context) };
    if let Some(picked) = picked {
        if fresh_soldiers(&current, from).contains(picked) {
            ready_one(&mut current, &mut events, &mut left, &clean, picked);
        }
    }
    let rest = fresh_soldiers(&current, from);
    let first = rest.first().and_then(|id| current.permanents.get(id)).map(|p| &p.location);
    let together = rest.iter().all(|id| match (current.permanents.get(id).map(|p| &p.location), first) {
        (Some(at), Some(first)) => same_location(at, first),
        _ => false,
    });
    // Which two is the player's choice, and only matters when the Sand
    // Soldiers went to different places.
    if left > 0 && rest.len() as i64 > left && !together {
        return paused(
            &current,
            events,
            context.controller,
            pick_one(rest),
            Effect::SoldiersPerEquipment { ready: *ready, resumed: None, from: Some(from), ready_left: Some(left) },
            clean,
        );
    }
    let ready_now = js_take(&rest, left.max(0));
    for token_id in &ready_now {
        ready_one(&mut current, &mut events, &mut left, &clean, token_id);
    }
    EffectOutcome { state: current, events, pause: None }
}

/// `case "takeEquipmentFrom"`: TypeScript `engine/src/abilities.ts:8484-8501`.
pub fn op_take_equipment_from(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TakeEquipmentFrom { target_index } = effect else { unreachable!() };
    let Some(unit_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| p.attached_to.as_ref() == Some(unit_id) && is_equipment(state, &p.card_id))
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(state, Vec::new(), context.controller, pick_one(or_none(&legal)), Effect::AttachChosenToSource { legal }, context.clone())
}

/// `case "attachChosenToSource"`: TypeScript `engine/src/abilities.ts:8502-8510`.
pub fn op_attach_chosen_to_source(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AttachChosenToSource { legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context).filter(|picked| legal.contains(picked)) else { return unchanged(state) };
    let clean = without_answer(context);
    let mut attach_context = with_targets(&clean, vec![context.source_id.clone()]);
    attach_context.source_id = picked.clone();
    let mut attached = execute(state, &Effect::AttachSelf { target_index: 0 }, &attach_context);
    // Shady Spectacles asks for its copy as it attaches; the answer comes back under this effect's own context.
    if let Some(pause) = &mut attached.pause {
        pause.context = clean;
    }
    attached
}

/// `case "dealPerEquipment"`: TypeScript `engine/src/abilities.ts:8511-8516`.
pub fn op_deal_per_equipment(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DealPerEquipment { amount, target_index } = effect else { unreachable!() };
    let count = state.permanents.values().filter(|p| p.attached_to.as_ref() == Some(&context.source_id)).count() as i64;
    if count == 0 {
        return unchanged(state);
    }
    execute(state, &deal_damage(*amount * count, *target_index), context)
}

/// `case "pairBonus"`: TypeScript `engine/src/abilities.ts:8517-8539`.
pub fn op_pair_bonus(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PairBonus { battlefield_index, amount } = effect else { unreachable!() };
    let Some(battlefield_id) = target_at(context, *battlefield_index) else { return unchanged(state) };
    let here = Location::Battlefield { id: battlefield_id.clone() };
    let mine: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| is_unit(state, &p.card_id) && same_location(&p.location, &here) && controller_of(state, &p.card_id) == context.controller)
        .map(|p| p.card_id.clone())
        .collect();
    if mine.len() != 2 {
        return unchanged(state);
    }
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for unit_id in mine {
        let pumped = execute(&current, &modify_might(*amount, Duration::ThisTurn, 0), &with_targets(context, vec![unit_id]));
        current = pumped.state;
        events.extend(pumped.events);
    }
    EffectOutcome { state: current, events, pause: None }
}

/// `case "addModifier"`: TypeScript `engine/src/abilities.ts:8540-8559`.
pub fn op_add_modifier(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AddModifier { target_index, modification, duration } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    let mut next = state.clone();
    push_modifier(&mut next, format!("mod-{}-{}", state.modifiers.len(), target_id).into(), target_id.clone(), (**modification).clone(), *duration);
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "revealPlayUnitHere"`: TypeScript `engine/src/abilities.ts:8560-8589`.
pub fn op_reveal_play_unit_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RevealPlayUnitHere { count } = effect else { unreachable!() };
    let revealed = js_take(&seat_ref(state, &context.controller).main_deck, *count);
    if revealed.is_empty() {
        return unchanged(state);
    }
    let mut shown: Vec<GameEvent> = revealed.iter().map(|card_id| GameEvent::CardRevealed { player_id: context.controller, card_id: card_id.clone() }).collect();
    // Undertitan — "As I'm revealed from your deck".
    let lifted = revealed_from_deck(state, &context.controller, &revealed);
    shown.extend(lifted.events);
    let state = &lifted.state;
    let playable: Vec<Str> = revealed
        .iter()
        .filter(|id| has_type(state, id, CardType::Unit) || has_type(state, id, CardType::Spell) || has_type(state, id, CardType::Gear))
        .cloned()
        .collect();
    if playable.is_empty() {
        let none = execute(state, &Effect::PlayRevealedHere { revealed }, &with_answer(context, Vec::new()));
        shown.extend(none.events);
        return EffectOutcome { state: none.state, events: shown, pause: None };
    }
    paused(state, shown, context.controller, pick_one_funded(or_none(&playable)), Effect::PlayRevealedHere { revealed }, context.clone())
}

/// `case "playRevealedHere"`: TypeScript `engine/src/abilities.ts:8590-8671`.
pub fn op_play_revealed_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlayRevealedHere { revealed } = effect else { unreachable!() };
    let player = seat_ref(state, &context.controller);
    let chosen_card = answers(context).iter().find(|id| revealed.contains(id));
    if let Some(chosen_card) = chosen_card.filter(|id| !has_type(state, id, CardType::Unit)) {
        // R432.1.c.1 — revealed cards are still in the Main Deck. One that has
        // left it while this was asked (`mayFund`) is not there to banish, and
        // goes as a unit that left does below.
        if !player.main_deck.contains(chosen_card) {
            return recycle_revealed_rest(state, &context.controller, revealed);
        }
        // Not a unit: banished, then played through the permission.
        let rest: Vec<Str> = revealed.iter().filter(|id| *id != chosen_card && player.main_deck.contains(id)).cloned().collect();
        let mut seat = player.clone();
        seat.main_deck = player.main_deck.iter().filter(|id| *id != chosen_card && !rest.contains(id)).cloned().chain(rest.iter().cloned()).collect();
        seat.banished.push(chosen_card.clone());
        let mut next = state.clone();
        set_seat(&mut next, &context.controller, seat);
        let mut modification = play_from_banishment(chosen_card);
        if let Modification::PlayFromBanishment { any_timing, .. } = &mut modification {
            *any_timing = Some(True);
        }
        push_modifier(
            &mut next,
            format!("banishPlay-{}-{}", state.modifiers.len(), chosen_card).into(),
            player_key(&context.controller).into(),
            modification,
            Duration::ThisTurn,
        );
        let mut events = vec![GameEvent::Banished { player_id: context.controller, card_id: chosen_card.clone() }];
        events.extend(rest.iter().map(|card_id| GameEvent::CardRecycled { player_id: context.controller, card_id: card_id.clone() }));
        return EffectOutcome { state: next, events, pause: None };
    }
    let c = context.controller;
    let picked = answers(context).iter().find(|id| revealed.contains(id) && has_type(state, id, CardType::Unit));
    let Some(picked) = picked.filter(|picked| player.main_deck.contains(picked)) else { return recycle_revealed_rest(state, &c, revealed) };
    // Spiritforged errata (2026-01-14) — "banish one, then play it": a unit
    // goes through Banishment too (R428, 2026-10-09). It used to be played
    // straight out of the Main Deck, and recycled when it could not be paid
    // for; now it stays banished.
    let mut seat = player.clone();
    seat.main_deck.retain(|id| id != picked);
    seat.banished.push(picked.clone());
    let mut banished = state.clone();
    set_seat(&mut banished, &c, seat);
    let shown = GameEvent::Banished { player_id: c, card_id: picked.clone() };
    // "If it is a unit, you may play it here": R420.3.b.2's own example
    // (2026-10-09) — a permission added to the usual places (R355.2), with
    // "here" read as this resolves. A place a restriction closes is not offered.
    let open = |place: &Location| -> bool {
        !cannot_play(&banished, &c, picked, Some(place))
            && !matches!(place, Location::Battlefield { id } if closed_to_outsiders(&banished, id, &c))
    };
    let named = |place: &Location| -> Str {
        match place {
            Location::Base { .. } => player_key(&c).into(),
            Location::Battlefield { id } => id.clone(),
        }
    };
    let here = state.permanents.get(&context.source_id).map(|p| &p.location);
    let mut all: Vec<Str> = Vec::new();
    if let Some(here) = here {
        if open(here) {
            all.push(named(here));
        }
    }
    for place in valid_play_locations(&banished, &c, picked) {
        if open(&place) {
            all.push(named(&place));
        }
    }
    let legal = distinct(&all);
    if legal.is_empty() {
        let rest = recycle_revealed_rest(&banished, &c, revealed);
        let mut events = vec![shown];
        events.extend(rest.events);
        return EffectOutcome { state: rest.state, events, pause: None };
    }
    let place = Effect::PlaceRevealedHere { revealed: revealed.clone(), card_id: picked.clone(), legal: legal.clone() };
    let clean = without_answer(context);
    if legal.len() == 1 {
        let played = execute(&banished, &place, &with_answer(&clean, legal));
        let mut events = vec![shown];
        events.extend(played.events);
        return EffectOutcome { state: played.state, events, pause: played.pause };
    }
    paused(&banished, vec![shown], c, pick_one_funded(legal), place, clean)
}

/// `case "placeRevealedHere"`: TypeScript `engine/src/abilities.ts:8672-8688`.
pub fn op_place_revealed_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlaceRevealedHere { revealed, card_id, legal } = effect else { unreachable!() };
    let c = context.controller;
    let destination = answers(context).first().filter(|named| legal.contains(named)).and_then(|named| location_named_by(state, named, &c));
    let Some(destination) = destination.filter(|_| seat_ref(state, &c).banished.contains(card_id)) else {
        return recycle_revealed_rest(state, &c, revealed);
    };
    if let Some(ask) = ask_play_extra(state, context, effect, card_id, None) {
        return ask;
    }
    // R420.3.b — play's every step, its cost paid, out of Banishment.
    let outcome = play_out_of_trash(state, &c, card_id, &destination, None, Some(&PlayOutOfTrashFrom::Banished), None, Some(extra_chosen(context, card_id)));
    // Not paid for, it is not played and stays banished.
    let played = if outcome.events.iter().any(|event| matches!(event, GameEvent::AbilityDeclined { .. })) { unchanged(state) } else { outcome };
    let rest = recycle_revealed_rest(&played.state, &c, revealed);
    let mut events = played.events;
    events.extend(rest.events);
    EffectOutcome { state: rest.state, events, pause: None }
}

/// `case "chooseThenTrade"`: TypeScript `engine/src/abilities.ts:8689-8713`.
pub fn op_choose_then_trade(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ChooseThenTrade { anchor_index } = effect else { unreachable!() };
    let Some(anchor_id) = target_at(context, *anchor_index) else { return unchanged(state) };
    let Some(anchor) = state.permanents.get(anchor_id) else { return unchanged(state) };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            p.card_id != *anchor_id
                && is_unit(state, &p.card_id)
                && same_location(&p.location, &anchor.location)
                && controller_of(state, &p.card_id) != context.controller
        })
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one(legal.clone()),
        Effect::TradeWithChosen { anchor_id: anchor_id.clone(), legal },
        context.clone(),
    )
}

/// `case "tradeWithChosen"`: TypeScript `engine/src/abilities.ts:8714-8720`.
pub fn op_trade_with_chosen(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TradeWithChosen { anchor_id, legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context).filter(|picked| legal.contains(picked)) else { return unchanged(state) };
    let clean = without_answer(context);
    execute(
        state,
        &Effect::MutualDamage { target_index: 0, other_index: 1, with_source: None },
        &with_targets(&clean, vec![anchor_id.clone(), picked.clone()]),
    )
}

/// `case "dealExcess"`: TypeScript `engine/src/abilities.ts:8721-8731`.
pub fn op_deal_excess(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DealExcess { target_index } = effect else { unreachable!() };
    let location = state.permanents.get(&context.source_id).map(|p| &p.location).or(context.event_location.as_ref());
    let (Some(excess), Some(Location::Battlefield { id })) = (&state.last_combat_excess, location) else { return unchanged(state) };
    if excess.battlefield_id != *id {
        return unchanged(state);
    }
    let amount = excess.by_player.get(player_key(&context.controller)).copied().unwrap_or(0);
    if amount == 0 {
        return unchanged(state);
    }
    execute(state, &deal_damage(amount, *target_index), context)
}

/// `case "banishFromTrashThen"`: TypeScript `engine/src/abilities.ts:8732-8748`.
pub fn op_banish_from_trash_then(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishFromTrashThen { card_type, then, any_trash, keep_targets } = effect else { unreachable!() };
    let trashes = if any_trash.is_some() { turn_order_from(state, &context.controller) } else { vec![context.controller] };
    let mut legal: Vec<Str> = Vec::new();
    for player in &trashes {
        legal.extend(seat_ref(state, player).trash.iter().cloned());
    }
    legal.retain(|id| card_type.is_none_or(|card_type| is_type(state, id, card_type)));
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one(or_none(&legal)),
        Effect::BanishTrashChosen { legal, then: then.clone(), keep_targets: *keep_targets },
        context.clone(),
    )
}

/// `case "banishTrashChosen"`: TypeScript `engine/src/abilities.ts:8749-8766`.
pub fn op_banish_trash_chosen(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishTrashChosen { legal, then, keep_targets } = effect else { unreachable!() };
    // R56 — a banished card goes to its owner's banishment: whoever's trash held it.
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    let holder = state.turn_order.iter().find(|p| seat_ref(state, p).trash.contains(picked));
    let Some(holder) = holder.filter(|_| legal.contains(picked)) else { return unchanged(state) };
    let mut seat = seat_ref(state, holder).clone();
    seat.trash.retain(|id| id != picked);
    seat.banished.push(picked.clone());
    let mut banished = state.clone();
    set_seat(&mut banished, holder, seat);
    let clean = without_answer(context);
    let then_context = if keep_targets.is_some() { clean } else { with_targets(&clean, vec![context.source_id.clone()]) };
    let then = execute(&banished, then, &then_context);
    let mut events = vec![GameEvent::Banished { player_id: *holder, card_id: picked.clone() }];
    events.extend(then.events);
    EffectOutcome { state: then.state, events, pause: then.pause }
}

/// `case "grantDeathChannel"`: TypeScript `engine/src/abilities.ts:8767-8791`.
pub fn op_grant_death_channel(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantDeathChannel { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    let ability = when_i_die(Effect::Channel {
        count: 1,
        player: Some(context.controller),
        target_index: None,
        exhausted: Some(True),
        owner_of_target: None,
        if_short: None,
    });
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("deathChannel-{}-{}", state.modifiers.len(), target_id).into(),
        target_id.clone(),
        Modification::GrantAbility { layer: ModificationGrantKeywordLayer::Ability, ability: Box::new(ability) },
        Duration::ThisTurn,
    );
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "grantDeathEffect"`: TypeScript `engine/src/abilities.ts:8792-8819`.
pub fn op_grant_death_effect(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantDeathEffect { target_index, effect: granted } = effect else { unreachable!() };
    // Deadly Flourish — the unit's controller owns the granted trigger
    // (R383's death trigger goes with the dying object), but "play a Gold"
    // is the caster's, so the effect is pinned to them.
    let Some(target_id) = target_at(context, *target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    let ability = when_i_die(Effect::AsGranter { player: context.controller, effect: granted.clone() });
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("deathEffect-{}-{}", state.modifiers.len(), target_id).into(),
        target_id.clone(),
        Modification::GrantAbility { layer: ModificationGrantKeywordLayer::Ability, ability: Box::new(ability) },
        Duration::ThisTurn,
    );
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "asGranter"`: TypeScript `engine/src/abilities.ts:8820-8823`.
pub fn op_as_granter(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AsGranter { player, effect: granted } = effect else { unreachable!() };
    if !is_seated(state, Some(player_key(player))) {
        return unchanged(state);
    }
    let mut as_granter = context.clone();
    as_granter.controller = *player;
    execute(state, granted, &as_granter)
}

/// `case "returnSourceFromTrash"`: TypeScript `engine/src/abilities.ts:8824-8838`.
pub fn op_return_source_from_trash(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ReturnSourceFromTrash {} = effect else { unreachable!() };
    let seat = seat_ref(state, &context.controller);
    if !seat.trash.contains(&context.source_id) {
        return unchanged(state);
    }
    let mut next_seat = seat.clone();
    next_seat.trash.retain(|id| *id != context.source_id);
    next_seat.hand.push(context.source_id.clone());
    let mut next = state.clone();
    set_seat(&mut next, &context.controller, next_seat);
    EffectOutcome {
        state: next,
        events: vec![GameEvent::ReturnedToHand { player_id: context.controller, card_id: context.source_id.clone(), from: None }],
        pause: None,
    }
}

/// `case "returnTargetFromTrash"`: TypeScript `engine/src/abilities.ts:8839-8845`.
pub fn op_return_target_from_trash(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ReturnTargetFromTrash { target_index } = effect else { unreachable!() };
    let Some(card_id) = target_at(context, *target_index) else { return unchanged(state) };
    // R56 — to the hand of the player whose trash it is in: its owner.
    return_to_owners(state, std::slice::from_ref(card_id))
}

/// `case "banishSourceFromDeckToPlay"`: TypeScript `engine/src/abilities.ts:8846-8884`.
pub fn op_banish_source_from_deck_to_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishSourceFromDeckToPlay { alternate_cost } = effect else { unreachable!() };
    let seat = seat_ref(state, &context.controller);
    // Out of the Main Deck already (the effect that saw him drew or played
    // him), there is nothing to banish.
    if !seat.main_deck.contains(&context.source_id) {
        return unchanged(state);
    }
    let mut next_seat = seat.clone();
    next_seat.main_deck.retain(|id| *id != context.source_id);
    next_seat.banished.push(context.source_id.clone());
    let mut next = state.clone();
    set_seat(&mut next, &context.controller, next_seat);
    // "You may play me", with no window named: a play made as this
    // resolves, so at any timing and gone with the next action.
    let mut modification = play_from_banishment(&context.source_id);
    if let Modification::PlayFromBanishment { any_timing, alternate_cost: alternate, .. } = &mut modification {
        *any_timing = Some(True);
        *alternate = Some(alternate_cost.clone());
    }
    push_modifier(
        &mut next,
        format!("banishPlay-{}-{}", state.modifiers.len(), context.source_id).into(),
        player_key(&context.controller).into(),
        modification,
        Duration::ThisTurn,
    );
    EffectOutcome {
        state: next,
        events: vec![GameEvent::Banished { player_id: context.controller, card_id: context.source_id.clone() }],
        pause: None,
    }
}

/// `case "playSourceFromDeck"`: TypeScript `engine/src/abilities.ts:8885-8903`.
pub fn op_play_source_from_deck(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlaySourceFromDeck {} = effect else { unreachable!() };
    if !seat_ref(state, &context.controller).main_deck.contains(&context.source_id) || !has_type(state, &context.source_id, CardType::Unit) {
        return unchanged(state);
    }
    if let Some(ask) = ask_play_extra(state, context, effect, &context.source_id, None) {
        return ask;
    }
    let extra = pay_chosen_extra(state, context, &context.source_id, &PlaySource::MainDeck, None);
    let mut seat = seat_ref(&extra.state, &context.controller).clone();
    seat.main_deck.retain(|id| *id != context.source_id);
    let mut out = extra.state.clone();
    set_seat(&mut out, &context.controller, seat);
    let entered = enter_board(
        &out,
        &context.controller,
        &context.source_id,
        &Location::Base { player: context.controller },
        &EnterBoardOptions { played_from: PlaySource::MainDeck, paid_additional_cost: extra.paid.then_some(true), shown_off: None },
    );
    let mut events = extra.events;
    events.extend(entered.events);
    EffectOutcome { state: entered.state, events, pause: None }
}

/// `case "spendBuffsFor"`: TypeScript `engine/src/abilities.ts:8904-8926`.
pub fn op_spend_buffs_for(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SpendBuffsFor { each } = effect else { unreachable!() };
    // R701–705 — only a buffed unit has a buff to spend, and only your own.
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| p.buffed.is_some() && is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == context.controller)
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    // "Any number": no Might limit, so the bound is never reached.
    paused(state, Vec::new(), context.controller, any_number_of(legal.clone()), Effect::SpendChosenBuffs { legal, each: each.clone() }, context.clone())
}

/// `case "spendChosenBuffs"`: TypeScript `engine/src/abilities.ts:8927-8955`.
pub fn op_spend_chosen_buffs(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SpendChosenBuffs { legal, each } = effect else { unreachable!() };
    let chosen: Vec<Str> = distinct(answers(context))
        .into_iter()
        .filter(|id| legal.contains(id) && state.permanents.get(id).is_some_and(|p| p.buffed.is_some()))
        .collect();
    let clean = without_answer(context);
    let mut next = state.clone();
    for card_id in &chosen {
        let permanent = next.permanents.get_mut(card_id).expect("a chosen unit is on the board");
        // An extra buff (Lee Sin, Ascetic) is spent before the first.
        if permanent.extra_buffs.unwrap_or(0) > 0 {
            permanent.extra_buffs = permanent.extra_buffs.map(|n| n - 1);
            continue;
        }
        permanent.buffed = None;
    }
    if chosen.is_empty() {
        return unchanged(state);
    }
    // "For each buff spent": the effect once per buff, in one sequence so a
    // step that stops to ask resumes the rest.
    let ran = execute(&next, &Effect::Seq { steps: chosen.iter().map(|_| (**each).clone()).collect() }, &clean);
    // Fae Dragon — "When you spend a buff": one event per buff spent.
    let mut events: Vec<GameEvent> = chosen.iter().map(|card_id| GameEvent::BuffSpent { player_id: context.controller, card_id: card_id.clone() }).collect();
    events.extend(ran.events);
    EffectOutcome { state: ran.state, events, pause: ran.pause }
}

/// `case "killThenRevealBanishPlay"`: TypeScript `engine/src/abilities.ts:8956-8980`.
pub fn op_kill_then_reveal_banish_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillThenRevealBanishPlay { target_index, count, plus_might } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    // R323.4 — the killed unit's Might as it stood, noted before it dies.
    let might = might_of(state, target_id);
    execute(
        state,
        &Effect::Seq {
            steps: vec![
                kill(*target_index),
                Effect::RevealBanishPlay {
                    count: *count,
                    only_type: Some(CardType::Unit),
                    reduce_energy: None,
                    rest: None,
                    or_type: None,
                    look: Some(True),
                    empower: None,
                    max_might: Some(might + *plus_might),
                    ignore_cost: Some(True),
                },
            ],
        },
        context,
    )
}

/// `case "keepChosenRecycleRest"`: TypeScript `engine/src/abilities.ts:8981-8991`.
pub fn op_keep_chosen_recycle_rest(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KeepChosenRecycleRest { player_index, keep } = effect else { unreachable!() };
    let who = target_at(context, *player_index).map(Str::as_str);
    if !is_seated(state, who) {
        return unchanged(state);
    }
    let player = who.and_then(parse_player).expect("a seated player has a player id");
    execute(
        state,
        &Effect::KeepChosenNext {
            player,
            keep: *keep,
            kinds: vec![EffectKeepChosenNextKinds::Unit, EffectKeepChosenNextKinds::Gear, EffectKeepChosenNextKinds::Rune, EffectKeepChosenNextKinds::Hand],
            kept: Vec::new(),
            pool: None,
        },
        &without_answer(context),
    )
}

/// `poolOf` in `case "keepChosenNext"`. A unit gear (Lady of Clockwork) is one
/// of their units, and a gear: kept as one of the units, it is not asked about
/// again among the gear.
fn keep_pool_of(state: &GameState, seat: &PlayerState, player: &PlayerId, kept: &[Str], kind: EffectKeepChosenNextKinds) -> Vec<Str> {
    match kind {
        EffectKeepChosenNextKinds::Rune => seat.runes.to_vec(),
        EffectKeepChosenNextKinds::Hand => seat.hand.to_vec(),
        EffectKeepChosenNextKinds::Unit => state
            .permanents
            .values()
            .filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == *player)
            .map(|p| p.card_id.clone())
            .collect(),
        EffectKeepChosenNextKinds::Gear => state
            .permanents
            .values()
            .filter(|p| is_type(state, &p.card_id, CardType::Gear) && !kept.contains(&p.card_id) && controller_of(state, &p.card_id) == *player)
            .map(|p| p.card_id.clone())
            .collect(),
    }
}

/// `case "keepChosenNext"`: TypeScript `engine/src/abilities.ts:8992-9098`.
pub fn op_keep_chosen_next(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KeepChosenNext { player, keep, kinds, kept, pool } = effect else { unreachable!() };
    let mut kept: Vec<Str> = kept.clone();
    if let Some(pool) = pool {
        let picked: Vec<Str> = distinct(answers(context)).into_iter().filter(|id| pool.contains(id)).collect();
        kept.extend(js_take(&picked, *keep));
    }
    let clean = without_answer(context);
    let seat = seat_ref(state, player);
    let mut kinds: Vec<EffectKeepChosenNextKinds> = kinds.clone();
    while !kinds.is_empty() {
        let kind = kinds.remove(0);
        let this_pool = keep_pool_of(state, seat, player, &kept, kind);
        if this_pool.len() as i64 <= *keep {
            kept.extend(this_pool);
            continue;
        }
        return paused(
            state,
            Vec::new(),
            *player,
            DecisionPrompt::ChooseFromRevealed { legal: this_pool.clone(), keep: *keep, may_fund: None },
            Effect::KeepChosenNext { player: *player, keep: *keep, kinds, kept, pool: Some(this_pool) },
            clean,
        );
    }

    // "Recycle the rest" (R416): permanents and cards in hand to the bottom
    // of their owners' Main Decks, runes to the bottom of the rune deck
    // (R416.1.b). A token ceases to exist instead (R186.1).
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let mut leaving = keep_pool_of(state, seat, player, &kept, EffectKeepChosenNextKinds::Unit);
    leaving.extend(keep_pool_of(state, seat, player, &kept, EffectKeepChosenNextKinds::Gear));
    leaving.retain(|id| !kept.contains(id));
    for card_id in &leaving {
        let Some(permanent) = current.permanents.get(card_id) else { continue };
        let owner = owner_of(permanent);
        current.permanents.shift_remove(card_id);
        // R719.5 — anything attached to it detaches and stays where it is.
        for other in current.permanents.values_mut() {
            if other.attached_to.as_ref() == Some(card_id) {
                other.attached_to = None;
            }
        }
        if current.cards.get(card_id).is_none_or(|card| card.is_token.is_none()) {
            let mut theirs = seat_ref(&current, &owner).clone();
            theirs.main_deck.push(card_id.clone());
            set_seat(&mut current, &owner, theirs);
        } else {
            // The owner's seat is read in either case, and throws the same.
            let _ = seat_ref(&current, &owner);
        }
        events.push(GameEvent::CardRecycled { player_id: owner, card_id: card_id.clone() });
    }
    let runes_leaving: Vec<Str> = seat.runes.iter().filter(|id| !kept.contains(id)).cloned().collect();
    if !runes_leaving.is_empty() {
        let mut theirs = seat_ref(&current, player).clone();
        for rune_id in &runes_leaving {
            current.runes.shift_remove(rune_id);
        }
        theirs.runes.retain(|id| !runes_leaving.contains(id));
        theirs.rune_deck.extend(runes_leaving.iter().cloned());
        set_seat(&mut current, player, theirs);
        events.extend(runes_leaving.iter().map(|card_id| GameEvent::RuneRecycled { player_id: *player, card_id: card_id.clone() }));
    }
    let hand_leaving: Vec<Str> = seat.hand.iter().filter(|id| !kept.contains(id)).cloned().collect();
    if !hand_leaving.is_empty() {
        let mut theirs = seat_ref(&current, player).clone();
        theirs.hand.retain(|id| !hand_leaving.contains(id));
        theirs.main_deck.extend(hand_leaving.iter().cloned());
        set_seat(&mut current, player, theirs);
        events.extend(hand_leaving.iter().map(|card_id| GameEvent::CardRecycled { player_id: *player, card_id: card_id.clone() }));
    }
    EffectOutcome { state: current, events, pause: None }
}

/// `case "killChosenNotYours"`: TypeScript `engine/src/abilities.ts:9099-9118`.
pub fn op_kill_chosen_not_yours(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillChosenNotYours { player_index } = effect else { unreachable!() };
    let who = target_at(context, *player_index).map(Str::as_str);
    if !is_seated(state, who) {
        return unchanged(state);
    }
    let who = who.and_then(parse_player).expect("a seated player has a player id");
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) != context.controller)
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    let then = kill(0);
    if legal.len() == 1 {
        return execute(state, &then, &with_targets(context, legal));
    }
    paused(state, Vec::new(), who, pick_one(legal.clone()), Effect::OnPicked { legal, then: Box::new(then) }, context.clone())
}

/// `case "killOwnChosen", case "mayReturnUnit"`: TypeScript `engine/src/abilities.ts:9119-9151`.
pub fn op_kill_own_chosen(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    // `Some(cardType)` is `killOwnChosen`, `None` is `mayReturnUnit`.
    let (card_type, player_index) = match effect {
        Effect::KillOwnChosen { card_type, player_index } => (Some(*card_type), *player_index),
        Effect::MayReturnUnit { player_index } => (None, *player_index),
        _ => unreachable!(),
    };
    let who = target_at(context, player_index).map(Str::as_str);
    if !is_seated(state, who) {
        return unchanged(state);
    }
    let who = who.and_then(parse_player).expect("a seated player has a player id");
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| match card_type {
            Some(card_type) => {
                controller_of(state, &p.card_id) == who
                    // "A unit they control": a unit gear (Lady of Clockwork) is one.
                    && (if card_type == CardType::Unit { is_unit(state, &p.card_id) } else { is_type(state, &p.card_id, card_type) })
            }
            None => is_unit(state, &p.card_id),
        })
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    let then = if card_type.is_some() { kill(0) } else { Effect::ReturnToHand { target_index: 0 } };
    // A forced kill with one candidate needs no question.
    if card_type.is_some() && legal.len() == 1 {
        return execute(state, &then, &with_targets(context, legal));
    }
    paused(
        state,
        Vec::new(),
        who,
        pick_one(if card_type.is_none() { or_none(&legal) } else { legal.clone() }),
        Effect::OnPicked { legal, then: Box::new(then) },
        context.clone(),
    )
}

/// `case "damageOnePerLocation", case "damageOnePerLocationPick"`: TypeScript `engine/src/abilities.ts:9152-9196`.
pub fn op_damage_one_per_location(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let (amount, pick_state) = match effect {
        Effect::DamageOnePerLocation { amount } => (*amount, None),
        Effect::DamageOnePerLocationPick { amount, locations, picked } => (*amount, Some((locations, picked))),
        _ => unreachable!(),
    };
    let mut picked: Vec<Str> = pick_state.map(|(_, picked)| picked.clone()).unwrap_or_default();
    let clean = without_answer(context);
    if pick_state.is_some() {
        if let Some(pick) = first_answer(context) {
            if pick != NO_TARGET && state.permanents.contains_key(pick) {
                picked.push(pick.clone());
            }
        }
    }
    // R355.5's "choose", so only units this player may choose (R355.5's
    // "can't be chosen" restrictions apply). Every battlefield, then each
    // opponent's base: the places an enemy unit can stand.
    let filter: TargetFilter = serde_json::from_value(json!({ "type": "unit", "controller": "enemy" })).expect("the filter parses");
    let choosable = legal_targets(state, &context.controller, &filter, Some(&context.source_id), None, None, None, None);
    let at = |place: &Location| -> Vec<Str> {
        choosable.iter().filter(|id| state.permanents.get(*id).is_some_and(|p| same_location(&p.location, place))).cloned().collect()
    };
    let locations: Vec<Location> = match pick_state {
        Some((locations, _)) => locations.clone(),
        None => state
            .battlefield_order
            .iter()
            .map(|id| Location::Battlefield { id: id.clone() })
            .chain(opponents_of(state, &context.controller).into_iter().map(|player| Location::Base { player }))
            .collect(),
    };
    let mut locations: Vec<Location> = locations.into_iter().filter(|place| !at(place).is_empty()).collect();
    if !locations.is_empty() {
        let next = locations.remove(0);
        return paused(
            state,
            Vec::new(),
            context.controller,
            // R355.13 — "up to one" includes none.
            pick_one(or_none(&at(&next))),
            Effect::DamageOnePerLocationPick { amount, locations, picked },
            clean,
        );
    }
    if picked.is_empty() {
        return unchanged(state);
    }
    let steps: Vec<Effect> = (0..picked.len() as i64).map(|index| deal_damage(amount, index)).collect();
    execute(state, &Effect::Seq { steps }, &with_targets(&clean, picked))
}

/// `case "playerMovesOwnUnit"`: TypeScript `engine/src/abilities.ts:9197-9237`.
pub fn op_player_moves_own_unit(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlayerMovesOwnUnit { player_index, battlefield_index, to_source } = effect else { unreachable!() };
    let who = target_at(context, *player_index).map(Str::as_str);
    // Angler Wyrm — "to my battlefield": where the source stands now.
    let mine = state.permanents.get(&context.source_id).map(|p| &p.location).or(context.source_location.as_ref());
    let battlefield_id: Option<&Str> = if to_source.is_some() {
        match mine {
            Some(Location::Battlefield { id }) => Some(id),
            _ => None,
        }
    } else {
        battlefield_index.and_then(|index| target_at(context, index))
    };
    let battlefield_id = match battlefield_id {
        Some(id) if is_seated(state, who) && state.battlefields.contains_key(id) => id,
        _ => return unchanged(state),
    };
    let who = who.and_then(parse_player).expect("a seated player has a player id");
    let there = Location::Battlefield { id: battlefield_id.clone() };
    // "A unit they control" that can actually go: R446.1 makes a unit
    // already there no move, and a restricted one can't (R359.3.e.6).
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            is_unit(state, &p.card_id)
                && controller_of(state, &p.card_id) == who
                && !same_location(&p.location, &there)
                && !movement_restricted(state, &p.card_id, Some(&there), Some(&context.controller))
        })
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    let resume = Effect::MovePickedTo { legal: legal.clone(), battlefield_id: battlefield_id.clone(), mover: who, picked: None };
    if legal.len() == 1 {
        return execute(state, &resume, &with_answer(context, legal));
    }
    paused(state, Vec::new(), who, pick_one(legal), resume, context.clone())
}

/// `case "movePickedTo"`: TypeScript `engine/src/abilities.ts:9238-9272`.
pub fn op_move_picked_to(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MovePickedTo { legal, battlefield_id, mover, picked: named } = effect else { unreachable!() };
    // Gravity Field — once the mover has been asked to pay, the unit they
    // named rides on the effect and the answer is the payment's.
    let picked = named.as_ref().or_else(|| first_answer(context));
    let Some(picked) = picked.filter(|picked| legal.contains(picked) && state.permanents.contains_key(*picked)) else { return unchanged(state) };
    let clean = without_answer(context);
    // Gravity Field — "Opponents must pay [1][A] to move one or more units
    // to this battlefield" is an Applied Cost on this move (R204.4), and
    // R204.4.c lets the player made to move "choose not to pay", and then
    // they cannot perform it. So they are asked, unless they could not pay
    // anyway; the answer leads to a payment, so it may be funded (R444.2.c).
    let there = Location::Battlefield { id: battlefield_id.clone() };
    if move_tax_owed(state, &there, mover) {
        if pay_move_tax(state, &there, mover).is_none() {
            return unchanged(state);
        }
        if named.is_none() {
            return paused(
                state,
                Vec::new(),
                *mover,
                DecisionPrompt::ChooseOne { legal: vec![PAY_MOVE_TAX.into(), DECLINE_MOVE_TAX.into()], may_fund: Some(True) },
                Effect::MovePickedTo { legal: legal.clone(), battlefield_id: battlefield_id.clone(), mover: *mover, picked: Some(picked.clone()) },
                clean,
            );
        }
        if first_answer(context).map(Str::as_str) != Some(PAY_MOVE_TAX) {
            return unchanged(state);
        }
    }
    // They move it, so the move is theirs (and so is the payment).
    let mut move_context = with_targets(&clean, vec![picked.clone(), battlefield_id.clone()]);
    move_context.controller = *mover;
    execute(state, &move_to_chosen_battlefield(), &move_context)
}

/// `case "recycleFromOpponentTrashes"`: TypeScript `engine/src/abilities.ts:9273-9292`.
pub fn op_recycle_from_opponent_trashes(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RecycleFromOpponentTrashes { count, any_trash } = effect else { unreachable!() };
    if *count <= 0 {
        return unchanged(state);
    }
    let trashes = if any_trash.is_some() { turn_order_from(state, &context.controller) } else { opponents_of(state, &context.controller) };
    let legal: Vec<Str> = trashes.iter().flat_map(|player| seat_ref(state, player).trash.iter().cloned()).collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        // R355.13 — "up to" includes none, which stops.
        pick_one(or_none(&legal)),
        Effect::TakeOpponentTrashRecycle { count: *count, any_trash: *any_trash },
        context.clone(),
    )
}

/// `case "takeOpponentTrashRecycle"`: TypeScript `engine/src/abilities.ts:9293-9317`.
pub fn op_take_opponent_trash_recycle(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TakeOpponentTrashRecycle { count, any_trash } = effect else { unreachable!() };
    let picked = first_answer(context);
    let clean = without_answer(context);
    let players = if any_trash.is_some() { turn_order_from(state, &context.controller) } else { opponents_of(state, &context.controller) };
    let owner = players.iter().find(|player| picked.is_some_and(|picked| seat_ref(state, player).trash.contains(picked)));
    let (Some(picked), Some(owner)) = (picked, owner) else { return unchanged(state) };
    // R416.1 — recycling puts a card on the bottom of its owner's Main Deck.
    let mut seat = seat_ref(state, owner).clone();
    seat.trash.retain(|id| id != picked);
    seat.main_deck.push(picked.clone());
    let mut recycled = state.clone();
    set_seat(&mut recycled, owner, seat);
    let next = execute(&recycled, &Effect::RecycleFromOpponentTrashes { count: *count - 1, any_trash: *any_trash }, &clean);
    let mut events = vec![GameEvent::CardRecycled { player_id: *owner, card_id: picked.clone() }];
    events.extend(next.events);
    EffectOutcome { state: next.state, events, pause: next.pause }
}

/// `case "sendWeakerEnemiesHome"`: TypeScript `engine/src/abilities.ts:9318-9343`.
pub fn op_send_weaker_enemies_home(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SendWeakerEnemiesHome { unit_index, battlefield_index } = effect else { unreachable!() };
    let unit_id = target_at(context, *unit_index);
    let battlefield_id = target_at(context, *battlefield_index);
    let (Some(unit_id), Some(battlefield_id)) = (unit_id.filter(|id| state.permanents.contains_key(*id)), battlefield_id) else {
        return unchanged(state);
    };
    let might = might_of(state, unit_id);
    let going: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            is_unit(state, &p.card_id)
                && matches!(&p.location, Location::Battlefield { id } if id == battlefield_id)
                && controller_of(state, &p.card_id) != context.controller
                && might_of(state, &p.card_id) < might
        })
        .map(|p| p.card_id.clone())
        .collect();
    if going.is_empty() {
        return unchanged(state);
    }
    // Not chosen (R355.5.a), so "can't be chosen" does not protect them.
    let steps: Vec<Effect> = (0..going.len() as i64).map(move_home).collect();
    execute(state, &Effect::Seq { steps }, &with_targets(context, going))
}

/// `case "pickThen"`: TypeScript `engine/src/abilities.ts:9344-9365`.
pub fn op_pick_then(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PickThen { among, then, optional } = effect else { unreachable!() };
    // R355.9.a — a unit on the board, any side; the filter narrows it.
    let legal: Vec<Str> =
        legal_targets(state, &context.controller, among, Some(&context.source_id), None, None, None, None).into_iter().filter(|id| id != NO_TARGET).collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    let asked = without_answer(context);
    if legal.len() == 1 && optional.is_none() {
        return execute(state, then, &with_targets(&asked, legal));
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one(if optional.is_some() { or_none(&legal) } else { legal.clone() }),
        Effect::OnPicked { legal, then: then.clone() },
        asked,
    )
}

/// `case "readyUpTo", case "readyPicked"`: TypeScript `engine/src/abilities.ts:9366-9415`.
pub fn op_ready_up_to(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let (count, picked_legal) = match effect {
        Effect::ReadyUpTo { count } => (*count, None),
        Effect::ReadyPicked { count, legal } => (*count, Some(legal)),
        _ => unreachable!(),
    };
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let mut left = count;
    let asked = without_answer(context);
    if let Some(legal) = picked_legal {
        // R355.13 — declining one stops the rest: "up to" is a count chosen
        // once, and the player has said they are done.
        let Some(picked) = first_answer(context).filter(|picked| *picked != NO_TARGET && legal.contains(picked)) else { return unchanged(state) };
        if let Some(rune) = current.runes.get(picked) {
            // R415 — a rune on the board readies like any other object.
            if rune.exhausted {
                let mut readied = rune.clone();
                readied.exhausted = false;
                current.runes.insert(picked.clone(), readied);
                let holder = current.turn_order.iter().find(|seat| seat_ref(&current, seat).runes.contains(picked)).copied().unwrap_or(context.controller);
                events.push(GameEvent::ObjectReadied { player_id: holder, card_id: picked.clone() });
            }
        } else {
            let readied = execute(&current, &Effect::Ready { target_index: 0 }, &with_targets(&asked, vec![picked.clone()]));
            current = readied.state;
            events.extend(readied.events);
        }
        left -= 1;
    }
    if left <= 0 {
        return EffectOutcome { state: current, events, pause: None };
    }
    // Only what is exhausted: readying a ready object does nothing
    // (R415.1.c), so offering one would only be a way to decline.
    let mut legal: Vec<Str> = current
        .permanents
        .values()
        .filter(|p| (has_type(&current, &p.card_id, CardType::Unit) || has_type(&current, &p.card_id, CardType::Gear)) && p.exhausted)
        .map(|p| p.card_id.clone())
        .collect();
    for seat in &current.turn_order {
        legal.extend(seat_ref(&current, seat).runes.iter().filter(|id| current.runes.get(*id).is_some_and(|rune| rune.exhausted)).cloned());
    }
    if legal.is_empty() {
        return EffectOutcome { state: current, events, pause: None };
    }
    paused(&current, events, context.controller, pick_one(or_none(&legal)), Effect::ReadyPicked { count: left, legal }, asked)
}

/// `case "toDeckTopOrBottom"`: TypeScript `engine/src/abilities.ts:9416-9431`.
pub fn op_to_deck_top_or_bottom(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ToDeckTopOrBottom { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };
    paused(
        state,
        Vec::new(),
        // R56 — its owner, who also owns the Main Deck it goes into.
        owner_of(permanent),
        DecisionPrompt::ChooseOne { legal: vec!["top".into(), "bottom".into()], may_fund: None },
        Effect::PlaceInDeck { card_id: target_id.clone() },
        context.clone(),
    )
}

/// `case "placeInDeck"`: TypeScript `engine/src/abilities.ts:9432-9449`.
pub fn op_place_in_deck(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlaceInDeck { card_id } = effect else { unreachable!() };
    let Some(permanent) = state.permanents.get(card_id) else { return unchanged(state) };
    let owner = owner_of(permanent);
    let top = first_answer(context).map(Str::as_str) == Some("top");
    // R186.1 — a token put into a non-board zone ceases to exist.
    let token = state.cards.get(card_id).is_some_and(|card| card.is_token.is_some());
    let mut seat = seat_ref(state, &owner).clone();
    if !token {
        if top {
            seat.main_deck.insert(0, card_id.clone());
        } else {
            seat.main_deck.push(card_id.clone());
        }
    }
    let mut next = state.clone();
    next.permanents.shift_remove(card_id);
    set_seat(&mut next, &owner, seat);
    // Not R416's Recycle (that is only ever the bottom), so no
    // `cardRecycled`: a "when you recycle" ability must not see it.
    EffectOutcome {
        state: next,
        events: vec![GameEvent::PlacedInDeck {
            player_id: owner,
            card_id: card_id.clone(),
            position: if top { GameEventPlacedInDeckPosition::Top } else { GameEventPlacedInDeckPosition::Bottom },
        }],
        pause: None,
    }
}

/// `case "loseControl"`: TypeScript `engine/src/abilities.ts:9450-9459`.
pub fn op_lose_control(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::LoseControl { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    let modifiers: Vec<Modifier> = state
        .modifiers
        .iter()
        .filter(|m| !(m.target_id == *target_id && matches!(&m.modification, Modification::SetController { player, .. } if *player == context.controller)))
        .cloned()
        .collect();
    if modifiers.len() == state.modifiers.len() {
        return unchanged(state);
    }
    let mut next = state.clone();
    next.modifiers = modifiers.into();
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "modifyMightByCost"`: TypeScript `engine/src/abilities.ts:9460-9467`.
pub fn op_modify_might_by_cost(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ModifyMightByCost { target_index, other_index, duration } = effect else { unreachable!() };
    let spell_id = target_at(context, *other_index);
    // R711 — off the board a card is read as printed.
    let energy = spell_id.and_then(|id| state.cards.get(id)).map(|card| card.cost.energy).unwrap_or(0);
    if energy == 0 {
        return unchanged(state);
    }
    execute(state, &modify_might(energy, *duration, *target_index), context)
}

/// `case "dealMightToEnemiesAt"`: TypeScript `engine/src/abilities.ts:9468-9479`.
pub fn op_deal_might_to_enemies_at(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DealMightToEnemiesAt { target_index, at_target_index } = effect else { unreachable!() };
    let Some(unit_id) = target_at(context, *target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    let amount = might_of(state, unit_id);
    if amount <= 0 {
        return unchanged(state);
    }
    execute(state, &each_enemy_here(deal_damage(amount, 0), Some(*at_target_index)), context)
}

/// `case "onPicked"`: TypeScript `engine/src/abilities.ts:9480-9486`.
pub fn op_on_picked(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::OnPicked { legal, then } = effect else { unreachable!() };
    let Some(picked) = first_answer(context).filter(|picked| legal.contains(picked) && state.permanents.contains_key(*picked)) else {
        return unchanged(state);
    };
    execute(state, then, &with_targets(&without_answer(context), vec![picked.clone()]))
}

/// `case "discardFromOpponentHand"`: TypeScript `engine/src/abilities.ts:9487-9505`.
pub fn op_discard_from_opponent_hand(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DiscardFromOpponentHand {} = effect else { unreachable!() };
    let Some(opponent) = opponents_of(state, &context.controller).first().copied() else { return unchanged(state) };
    let hand = &seat_ref(state, &opponent).hand;
    let shown: Vec<GameEvent> = hand.iter().map(|card_id| GameEvent::CardRevealed { player_id: opponent, card_id: card_id.clone() }).collect();
    if hand.is_empty() {
        return EffectOutcome { state: state.clone(), events: shown, pause: None };
    }
    paused(
        state,
        shown,
        // R422.1.a's chooser is the discarding player unless the card says
        // otherwise; this one says "Choose a card from it".
        context.controller,
        pick_one(hand.to_vec()),
        Effect::TakeDiscarded { player: opponent, from: hand.to_vec() },
        context.clone(),
    )
}

/// `case "fateRune"`: TypeScript `engine/src/abilities.ts:9506-9533`.
pub fn op_fate_rune(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::FateRune { target_index } = effect else { unreachable!() };
    let seat = seat_ref(state, &context.controller);
    let Some(top) = seat.rune_deck.first().cloned() else { return unchanged(state) };
    let domain = state.cards.get(&top).and_then(|card| card.domain);
    // "then recycle it": to the bottom of the rune deck.
    let mut next_seat = seat.clone();
    next_seat.rune_deck.remove(0);
    next_seat.rune_deck.push(top.clone());
    let mut recycled = state.clone();
    set_seat(&mut recycled, &context.controller, next_seat);
    let chosen = target_at(context, *target_index);
    let steps: Vec<Effect> = match domain {
        Some(Domain::Fury) => vec![
            deal_damage(2, *target_index),
            each_enemy_here(
                Effect::DealDamageUnless { amount: 1, target_index: 0, unless: chosen.cloned().unwrap_or_default() },
                None,
            ),
        ],
        Some(Domain::Mind) => vec![Effect::Draw { count: 1, target_index: None, per_friendly_mighty: None }],
        Some(Domain::Order) => vec![Effect::Stun { target_index: *target_index }],
        _ => Vec::new(),
    };
    // R372 — a deal may stop to ask (`dealAfterReplacement`), and the rest waits.
    let said: Vec<EffectRunStepsSteps> = steps.into_iter().map(|step| EffectRunStepsSteps { effect: step, context: context.clone() }).collect();
    let mut run = run_steps(&recycled, &said);
    run.events.insert(0, GameEvent::CardRevealed { player_id: context.controller, card_id: top });
    run
}

/// `case "payXAddEnergy"`: TypeScript `engine/src/abilities.ts:9534-9550`.
pub fn op_pay_xadd_energy(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PayXAddEnergy {} = effect else { unreachable!() };
    let most = any_power_available(state, &context.controller);
    if most == 0 {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        DecisionPrompt::ChooseOne { legal: numbers_up_to(most), may_fund: None },
        Effect::AddXEnergy {},
        context.clone(),
    )
}

/// `case "addXEnergy"`: TypeScript `engine/src/abilities.ts:9551-9560`.
pub fn op_add_xenergy(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AddXEnergy {} = effect else { unreachable!() };
    let Some(x) = positive_integer_answer(context) else { return unchanged(state) };
    let Some(paid) = pay_any_power(state, &context.controller, x) else { return unchanged(state) };
    let added = execute(&paid.state, &Effect::AddEnergy { amount: x, restriction: None }, &without_answer(context));
    let mut events = paid.events;
    events.extend(added.events);
    EffectOutcome { state: added.state, events, pause: None }
}

/// `case "youMay"`: TypeScript `engine/src/abilities.ts:9561-9571`.
pub fn op_you_may(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::YouMay { name, effect: inner } = effect else { unreachable!() };
    paused(
        state,
        Vec::new(),
        context.controller,
        DecisionPrompt::ChooseOne { legal: vec![name.clone(), "Decline".into()], may_fund: None },
        Effect::YouMayAnswered { name: name.clone(), effect: inner.clone() },
        context.clone(),
    )
}

/// `case "youMayAnswered"`: TypeScript `engine/src/abilities.ts:9572-9577`.
pub fn op_you_may_answered(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::YouMayAnswered { name, effect: inner } = effect else { unreachable!() };
    if first_answer(context) != Some(name) {
        return unchanged(state);
    }
    execute(state, inner, &without_answer(context))
}

/// `case "asChosenPlayer"`: TypeScript `engine/src/abilities.ts:9578-9585`.
pub fn op_as_chosen_player(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AsChosenPlayer { player_index, effect: inner } = effect else { unreachable!() };
    let player = target_at(context, *player_index).map(Str::as_str);
    if !is_seated(state, player) {
        return unchanged(state);
    }
    let mut as_player = context.clone();
    as_player.controller = player.and_then(parse_player).expect("a seated player has a player id");
    execute(state, inner, &as_player)
}

/// R194.1 — winning outright, which a card may simply say (The Grand
/// Plaza). Nothing further happens once there is a winner.
///
/// `case "winGame"`: TypeScript `engine/src/abilities.ts:9586-9595`.
pub fn op_win_game(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::WinGame {} = effect else { unreachable!() };
    if state.winner.is_some() || !is_seated(state, Some(player_key(&context.controller))) {
        return unchanged(state);
    }
    let mut next = state.clone();
    next.winner = Some(context.controller);
    EffectOutcome {
        state: next,
        events: vec![GameEvent::GameWon { player_id: context.controller, points: seat_ref(state, &context.controller).points }],
        pause: None,
    }
}

/// R108.3 — the Champion Zone holds the Chosen Champion; Hallowed Tomb
/// puts it back there from the trash, but only into an empty zone.
///
/// `case "returnChosenChampion"`: TypeScript `engine/src/abilities.ts:9596-9616`.
pub fn op_return_chosen_champion(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ReturnChosenChampion {} = effect else { unreachable!() };
    let seat = seat_ref(state, &context.controller);
    let Some(chosen) = seat.chosen_champion.as_ref().filter(|chosen| seat.champion.is_none() && seat.trash.contains(chosen)) else {
        return unchanged(state);
    };
    let mut next_seat = seat.clone();
    next_seat.trash.retain(|id| id != chosen);
    next_seat.champion = Some(chosen.clone());
    let mut next = state.clone();
    set_seat(&mut next, &context.controller, next_seat);
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// R416.1.b — a recycled rune goes to the bottom of its owner's rune deck.
/// "One of your runes" is chosen as this resolves, and only asked when
/// there is a choice to make.
///
/// `case "recycleRune"`: TypeScript `engine/src/abilities.ts:9617-9689`.
pub fn op_recycle_rune(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RecycleRune { chosen, all, order: chosen_order } = effect else { unreachable!() };
    let seat = seat_ref(state, &context.controller);
    // Coalesced Energy — "recycle all your runes": together, to the bottom
    // of the rune deck "in the order of their owner's choosing" (R417.5.a,
    // 2026-10-09). Chosen before any of them moves, one at a time as the
    // next to go under the deck, and asked only while the runes left differ
    // in Domain: one of each Domain is offered, since runes of one Domain
    // channel alike. What is left once they agree follows in board order.
    if all.is_some() {
        let gone = seat.runes.clone();
        if gone.is_empty() {
            return unchanged(state);
        }
        let unasked = without_answer(context);
        let mut order: Vec<Str> = chosen_order.as_deref().unwrap_or(&[]).iter().filter(|id| gone.contains(id)).cloned().collect();
        let named = if chosen_order.is_none() { None } else { first_answer(context) };
        if let Some(named) = named {
            if gone.contains(named) && !order.contains(named) {
                order.push(named.clone());
            }
        }
        let left: Vec<Str> = gone.iter().filter(|id| !order.contains(id)).cloned().collect();
        let domain_of = |id: &Str| state.runes.get(id).map(|rune| rune.domain);
        let first_of_each: Vec<Str> = left
            .iter()
            .enumerate()
            .filter(|(at, id)| left.iter().position(|other| domain_of(other) == domain_of(id)) == Some(*at))
            .map(|(_, id)| id.clone())
            .collect();
        if first_of_each.len() > 1 {
            return paused(
                state,
                Vec::new(),
                context.controller,
                pick_one(first_of_each),
                Effect::RecycleRune { chosen: None, all: Some(True), order: Some(order) },
                unasked,
            );
        }
        let mut placed = order;
        placed.extend(left);
        let mut next = state.clone();
        for id in &placed {
            next.runes.shift_remove(id);
        }
        let mut next_seat = seat.clone();
        next_seat.runes = Vec::new().into();
        next_seat.rune_deck.extend(placed.iter().cloned());
        set_seat(&mut next, &context.controller, next_seat);
        let events = placed.iter().map(|card_id| GameEvent::RuneRecycled { player_id: context.controller, card_id: card_id.clone() }).collect();
        return EffectOutcome { state: next, events, pause: None };
    }
    let picked = if chosen.is_some() {
        first_answer(context)
    } else if seat.runes.len() == 1 {
        seat.runes.first()
    } else {
        None
    };
    let Some(picked) = picked.filter(|picked| seat.runes.contains(picked)) else {
        if chosen.is_some() || seat.runes.is_empty() {
            return unchanged(state);
        }
        return paused(
            state,
            Vec::new(),
            context.controller,
            pick_one(seat.runes.to_vec()),
            Effect::RecycleRune { chosen: Some(True), all: None, order: None },
            context.clone(),
        );
    };
    let mut next_seat = seat.clone();
    next_seat.runes.retain(|id| id != picked);
    next_seat.rune_deck.push(picked.clone());
    let mut next = state.clone();
    next.runes.shift_remove(picked);
    set_seat(&mut next, &context.controller, next_seat);
    EffectOutcome {
        state: next,
        events: vec![GameEvent::RuneRecycled { player_id: context.controller, card_id: picked.clone() }],
        pause: None,
    }
}

/// `case "payAnyPower"`: TypeScript `engine/src/abilities.ts:9690-9708`.
pub fn op_pay_any_power(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PayAnyPower { amount } = effect else { unreachable!() };
    let Some(paid) = pay_any_power(state, &context.controller, *amount) else { return unchanged(state) };
    let mut events = paid.events;
    events.push(GameEvent::CostPaid {
        player_id: context.controller,
        card_id: context.source_id.clone(),
        cost: Cost { energy: 0, power: IndexMap::default(), any_power: *amount },
        for_ability: None,
    });
    EffectOutcome { state: paid.state, events, pause: None }
}

/// Reckoner's Arena — the units standing at the source battlefield, whose
/// conquer abilities `triggers.ts` fires on this event.
///
/// `case "activateConquerHere"`: TypeScript `engine/src/abilities.ts:9709-9724`.
pub fn op_activate_conquer_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ActivateConquerHere {} = effect else { unreachable!() };
    let here: Option<Location> = if state.battlefields.contains_key(&context.source_id) {
        Some(Location::Battlefield { id: context.source_id.clone() })
    } else {
        state.permanents.get(&context.source_id).map(|p| p.location.clone()).or_else(|| context.source_location.clone())
    };
    let Some(here @ Location::Battlefield { .. }) = here else { return unchanged(state) };
    let card_ids: Vec<Str> =
        state.permanents.values().filter(|p| is_unit(state, &p.card_id) && same_location(&p.location, &here)).map(|p| p.card_id.clone()).collect();
    if card_ids.is_empty() {
        return unchanged(state);
    }
    let Location::Battlefield { id } = here else { unreachable!() };
    EffectOutcome {
        state: state.clone(),
        events: vec![GameEvent::ConquerEffectsActivated { player_id: context.controller, battlefield_id: id, card_ids }],
        pause: None,
    }
}

/// `case "modifyPlayer"`: TypeScript `engine/src/abilities.ts:9725-9741`.
pub fn op_modify_player(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ModifyPlayer { modification, duration } = effect else { unreachable!() };
    // `modification.op`, the tag serde writes.
    let json = serde_json::to_value(&**modification).expect("a modification serializes");
    let op = json.get("op").and_then(|op| op.as_str()).expect("a modification has an op");
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("player-{}-{}-{}", op, state.modifiers.len(), player_key(&context.controller)).into(),
        player_key(&context.controller).into(),
        (**modification).clone(),
        *duration,
    );
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "nextSpellRepeat"`: TypeScript `engine/src/abilities.ts:9742-9758`.
pub fn op_next_spell_repeat(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::NextSpellRepeat {} = effect else { unreachable!() };
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("nextSpellRepeat-{}-{}", state.modifiers.len(), player_key(&context.controller)).into(),
        player_key(&context.controller).into(),
        Modification::NextSpellRepeat { layer: ModificationGrantKeywordLayer::Ability },
        Duration::ThisTurn,
    );
    EffectOutcome { state: next, events: Vec::new(), pause: None }
}

/// `case "moveUnitsToBattlefield"`: TypeScript `engine/src/abilities.ts:9759-9782`.
pub fn op_move_units_to_battlefield(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveUnitsToBattlefield { battlefield_index } = effect else { unreachable!() };
    let Some(battlefield_id) = target_at(context, *battlefield_index).filter(|id| state.battlefields.contains_key(*id)) else {
        return unchanged(state);
    };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            is_unit(state, &p.card_id)
                && controller_of(state, &p.card_id) == context.controller
                && !matches!(&p.location, Location::Battlefield { id } if id == battlefield_id)
        })
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    // "Any number": no Might limit, so the bound is never reached.
    paused(
        state,
        Vec::new(),
        context.controller,
        any_number_of(legal.clone()),
        Effect::MoveChosenTo { battlefield_id: battlefield_id.clone(), legal },
        context.clone(),
    )
}

/// `case "moveChosenTo"`: TypeScript `engine/src/abilities.ts:9783-9800`.
pub fn op_move_chosen_to(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveChosenTo { battlefield_id, legal } = effect else { unreachable!() };
    let chosen: Vec<&Str> = answers(context).iter().filter(|id| legal.contains(id) && state.permanents.contains_key(*id)).collect();
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let clean = without_answer(context);
    for unit_id in chosen {
        let mut move_context = with_targets(&clean, vec![unit_id.clone(), battlefield_id.clone()]);
        // Gravity Field — one Move of all of them, so one payment (R204.4).
        if arrived_at(&events, battlefield_id) {
            move_context.toll_paid = Some(True);
        }
        let moved = execute(&current, &move_to_chosen_battlefield(), &move_context);
        current = moved.state;
        events.extend(moved.events);
    }
    EffectOutcome { state: current, events, pause: None }
}

/// `case "banishWithEquipment"`: TypeScript `engine/src/abilities.ts:9801-9825`.
pub fn op_banish_with_equipment(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishWithEquipment { gear_name } = effect else { unreachable!() };
    let dead_id = &context.source_id;
    // R186.1 — a token never reached a trash, so there is nothing to banish.
    let owner = state.turn_order.iter().find(|id| state.players.get(player_key(id)).is_some_and(|seat| seat.trash.contains(dead_id)));
    let Some(owner) = owner else { return unchanged(state) };
    let mut seat = seat_ref(state, owner).clone();
    let gear = state.permanents.values().find(|p| {
        p.detached_from.as_ref() == Some(dead_id) && p.attached_to.is_none() && state.cards.get(&p.card_id).is_some_and(|card| card.name == *gear_name)
    });
    seat.trash.retain(|id| id != dead_id);
    seat.banished.push(dead_id.clone());
    let mut next = state.clone();
    set_seat(&mut next, owner, seat);
    if let Some(gear) = gear {
        let mut linked = state.banished_with.clone().unwrap_or_default();
        let mut list = linked.get(&gear.card_id).cloned().unwrap_or_default();
        list.push(dead_id.clone());
        linked.insert(gear.card_id.clone(), list);
        next.banished_with = Some(linked);
    }
    EffectOutcome { state: next, events: vec![GameEvent::Banished { player_id: *owner, card_id: dead_id.clone() }], pause: None }
}

/// `case "playAllBanishedWithSource"`: TypeScript `engine/src/abilities.ts:9826-9864`.
pub fn op_play_all_banished_with_source(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlayAllBanishedWithSource {} = effect else { unreachable!() };
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let linked: Vec<Str> = state.banished_with.as_ref().and_then(|with| with.get(&context.source_id)).cloned().unwrap_or_default();
    // R355.1.a — each unit's optional additional cost is its own choice,
    // all of them asked before the first is played.
    for card_id in &linked {
        if !has_type(state, card_id, CardType::Unit) {
            continue;
        }
        if !state.turn_order.iter().any(|id| state.players.get(player_key(id)).is_some_and(|seat| seat.banished.contains(card_id))) {
            continue;
        }
        if let Some(ask) = ask_play_extra(state, context, effect, card_id, None) {
            return ask;
        }
    }
    for card_id in &linked {
        if !has_type(&current, card_id, CardType::Unit) {
            continue;
        }
        let owner = current.turn_order.iter().find(|id| current.players.get(player_key(id)).is_some_and(|seat| seat.banished.contains(card_id))).copied();
        let Some(owner) = owner else { continue };
        let extra = pay_chosen_extra(&current, context, card_id, &PlaySource::Banished, None);
        current = extra.state;
        events.extend(extra.events);
        let mut seat = seat_ref(&current, &owner).clone();
        seat.banished.retain(|id| id != card_id);
        set_seat(&mut current, &owner, seat);
        // R419.3 — played as this resolves, "ignoring their costs" (R356.1.b.1),
        // to its controller's base (mechanic-survey.md).
        let entered = enter_board(
            &current,
            &context.controller,
            card_id,
            &Location::Base { player: context.controller },
            &EnterBoardOptions { played_from: PlaySource::Banished, paid_additional_cost: extra.paid.then_some(true), shown_off: None },
        );
        current = entered.state;
        if owner != context.controller {
            if let Some(permanent) = current.permanents.get_mut(card_id) {
                permanent.owner = Some(owner);
            }
        }
        events.extend(entered.events);
    }
    let mut rest = current.banished_with.clone().unwrap_or_default();
    rest.shift_remove(&context.source_id);
    current.banished_with = Some(rest);
    EffectOutcome { state: current, events, pause: None }
}

/// `case "payXDamageAt"`: TypeScript `engine/src/abilities.ts:9865-9888`.
pub fn op_pay_xdamage_at(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PayXDamageAt { battlefield_index } = effect else { unreachable!() };
    let Some(battlefield_id) = target_at(context, *battlefield_index).filter(|id| state.battlefields.contains_key(*id)) else {
        return unchanged(state);
    };
    let seat = seat_ref(state, &context.controller);
    let in_pool: i64 = seat.rune_pool.buckets.iter().map(|b| b.universal_power + b.power.values().sum::<i64>()).sum();
    let most = in_pool + seat.runes.len() as i64;
    if most == 0 {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        DecisionPrompt::ChooseOne { legal: numbers_up_to(most), may_fund: None },
        Effect::DealXAt { battlefield_id: battlefield_id.clone() },
        context.clone(),
    )
}

/// `case "dealXAt"`: TypeScript `engine/src/abilities.ts:9889-9931`.
pub fn op_deal_xat(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DealXAt { battlefield_id } = effect else { unreachable!() };
    let Some(x) = positive_integer_answer(context) else { return unchanged(state) };
    // Power already in the pool first; then runes recycled for the rest,
    // exhausted ones first (R416: recycling has no ready requirement).
    let mut seat = seat_ref(state, &context.controller).clone();
    let mut owed = x;
    let mut k = owed;
    while k > 0 {
        let left = spend(
            &seat.rune_pool,
            &Cost { energy: 0, power: IndexMap::default(), any_power: k },
            &PaymentPurpose::ActivateAbility { source_type: None, in_showdown: Some(state.showdown.is_some()) },
        );
        if let Some(left) = left {
            seat.rune_pool = left;
            owed -= k;
            break;
        }
        k -= 1;
    }
    let mut recyclable = seat.runes.clone();
    recyclable.sort_by_key(|id| if state.runes.get(id).is_some_and(|rune| rune.exhausted) { 0 } else { 1 });
    if (recyclable.len() as i64) < owed {
        return unchanged(state);
    }
    let gone = js_take(&recyclable, owed);
    let mut current = state.clone();
    for id in &gone {
        current.runes.shift_remove(id);
    }
    seat.runes.retain(|id| !gone.contains(id));
    seat.rune_deck.extend(gone.iter().cloned());
    let mut events: Vec<GameEvent> = gone.iter().map(|card_id| GameEvent::RuneRecycled { player_id: context.controller, card_id: card_id.clone() }).collect();
    set_seat(&mut current, &context.controller, seat);
    let targets: Vec<Str> = current
        .permanents
        .values()
        .filter(|p| {
            matches!(&p.location, Location::Battlefield { id } if id == battlefield_id)
                && is_unit(state, &p.card_id)
                && controller_of(&current, &p.card_id) != context.controller
        })
        .map(|p| p.card_id.clone())
        .collect();
    let clean = without_answer(context);
    // R372 — a deal may stop to ask (`dealAfterReplacement`), and the rest waits.
    let said: Vec<EffectRunStepsSteps> =
        targets.into_iter().map(|unit_id| EffectRunStepsSteps { effect: deal_damage(x, 0), context: with_targets(&clean, vec![unit_id]) }).collect();
    let mut run = run_steps(&current, &said);
    events.append(&mut run.events);
    run.events = events;
    run
}

/// Checked against the TypeScript oracle: `tests/ops3/` holds the cases
/// (`fixture.json`, made by `gen-fixture.ts`) and this test module, kept
/// there beside its data.
#[cfg(test)]
#[path = "../tests/ops3/oracle.rs"]
mod oracle;
