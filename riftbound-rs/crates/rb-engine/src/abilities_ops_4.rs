//! Effect ops, part 4 of 4: the `case`s of `executeEffect` on `engine/src/abilities.ts` lines 9932-12004.
//!
//! Generated as stubs by `sim/cli/gen-rust-ops.ts` from `engine/src/abilities.ts`'s `executeEffect`
//! (lines 3594-12008); conventions in `port/BRIEF.md`. Checked against the TypeScript by
//! `tests/ops4/` (`gen-fixture.ts`, `oracle.rs`).

use indexmap::IndexSet;
use serde_json::json;

use crate::abilities::{
    arrived_at, ask_play_extra, controlled_plays_for, death_question, energy_payable, execute, extra_chosen, mode_of, offer_hand_play, pay_chosen_extra,
    play_out_of_hand, play_out_of_trash, pool_energy_payable, power_pips, purpose_of_source, recycle_out_of_trash, run_steps,
};
use crate::conditions::tags_among_units;
use crate::cost::{add_universal_power, spend};
use crate::costing::total_cost_of;
use crate::decisions::{legal_targets, location_named_by, NO_TARGET};
use crate::draw::draw_cards;
use crate::enter::enter_board;
use crate::events::exhausted_together;
use crate::layers::{chars, controller_of, copy_root_of, is_unit, might_of};
use crate::pay_now::pay_now;
use crate::play::{gear_play_locations, valid_play_locations};
use crate::prelude::*;
use crate::replacements::entry_replacements_of;
use crate::restrictions::cannot_play;
use crate::showdown::closed_to_outsiders;
use crate::state::{is_seated, legend_exhausted, legend_seat, opponents_of, parse_player, played_by, player_key, same_location, seat_ref, with_legend_status};
use crate::tokens::brush_card;

/// `Number.MAX_SAFE_INTEGER`: "any number" of units has no Might limit, so the bound is never reached.
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// `{ state, events: [] }`.
fn unchanged(state: &GameState) -> EffectOutcome {
    EffectOutcome { state: state.clone(), events: Vec::new(), pause: None }
}

/// `{ state, events }`.
fn outcome(state: GameState, events: Vec<GameEvent>) -> EffectOutcome {
    EffectOutcome { state, events, pause: None }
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

/// `{ kind: "chooseOne", legal }`.
fn choose_one(legal: Vec<Str>) -> DecisionPrompt {
    DecisionPrompt::ChooseOne { legal, may_fund: None }
}

/// `{ waiveEnergy, playedFrom, targets, ... }`: a `CostOptions` with nothing set.
fn no_cost_options() -> CostOptions {
    CostOptions {
        destination: None,
        effect_play: None,
        played_from: None,
        targets: None,
        ignore_base_cost: None,
        alternate_cost: None,
        pay_optional: None,
        waive_energy: None,
        reduce_energy: None,
        pay_repeats: None,
        chosen_discount: None,
        pay_legend: None,
        pay_x: None,
        decline_discount: None,
    }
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

/// `list.includes(id)`.
fn has(list: &[Str], id: &str) -> bool {
    list.iter().any(|each| each == id)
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

/// `{ ...state, players: { ...state.players, [player]: seat } }`, in place.
fn set_seat(state: &mut GameState, player: &PlayerId, seat: PlayerState) {
    state.players.insert(player_key(player).into(), seat);
}

/// `state.showdown !== null`, as a purpose's `inShowdown`.
fn in_showdown(state: &GameState) -> Option<bool> {
    Some(state.showdown.is_some())
}

/// `{ kind: "playCard", cardType: "spell", inShowdown }`.
fn spell_purpose(state: &GameState) -> PaymentPurpose {
    PaymentPurpose::PlayCard { card_type: CardType::Spell, in_showdown: in_showdown(state) }
}

/// `{ playedFrom, ...(paid ? { paidAdditionalCost: true } : {}) }`.
fn enter_options(played_from: PlaySource, paid: bool) -> EnterBoardOptions {
    EnterBoardOptions { played_from, paid_additional_cost: if paid { Some(true) } else { None }, shown_off: None }
}

/// Appends a modifier with no `untilLeaves` or `untilEndingPhaseOf`.
fn push_modifier(state: &mut GameState, id: Str, target_id: Str, modification: Modification, duration: Duration) {
    state.modifiers.push(Modifier { id, target_id, modification, duration, until_leaves: None, until_ending_phase_of: None });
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

/// `{ op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 }`.
fn move_to_chosen_location() -> Effect {
    Effect::MoveUnit { target_index: 0, to: EffectMoveUnitTo::ChosenLocation, at_target_index: Some(1), via_base: None }
}

/// `{ op: "kill", targetIndex }`.
fn kill(target_index: i64) -> Effect {
    Effect::Kill { target_index, controller_draws: None, controller_then: None, replacement_asked: None }
}

/// `{ op: "draw", count: 1 }`.
fn draw_one() -> Effect {
    Effect::Draw { count: 1, target_index: None, per_friendly_mighty: None }
}

/// `{ op: "seq", steps: chosen.map((_, i) => ({ op, targetIndex: i })) }`.
fn seq_over(count: usize, step: impl Fn(i64) -> Effect) -> Effect {
    Effect::Seq { steps: (0..count as i64).map(step).collect() }
}

/// An ability held as a `TriggeredAbility`, as the `Ability` a modification stores.
fn ability_of_triggered(ability: &TriggeredAbility) -> Ability {
    let TriggeredAbility {
        kind: _,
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
    } = ability.clone();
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

/// `case "moveSourceWithUnit"`: TypeScript `engine/src/abilities.ts:9932-9944`.
pub fn op_move_source_with_unit(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveSourceWithUnit { target_index } = effect else { unreachable!() };
    let there = target_at(context, *target_index).and_then(|unit_id| state.permanents.get(unit_id)).map(|p| &p.location);
    let me = state.permanents.get(&context.source_id);
    let (Some(there), Some(me)) = (there, me) else { return unchanged(state) };
    if same_location(there, &me.location) {
        return unchanged(state);
    }
    let named = match there {
        Location::Battlefield { id } => id.clone(),
        Location::Base { .. } => player_key(&context.controller).into(),
    };
    execute(state, &move_to_chosen_location(), &with_targets(context, vec![context.source_id.clone(), named]))
}

/// `case "opponentPlaysFromHand"`: TypeScript `engine/src/abilities.ts:9945-9965`.
pub fn op_opponent_plays_from_hand(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::OpponentPlaysFromHand { battlefield_index } = effect else { unreachable!() };
    let battlefield_id = target_at(context, *battlefield_index);
    let opponent = opponents_of(state, &context.controller).first().copied();
    let (Some(opponent), Some(battlefield_id)) = (opponent, battlefield_id) else { return unchanged(state) };
    if !state.battlefields.contains_key(battlefield_id) {
        return unchanged(state);
    }
    let hand = &seat_ref(state, &opponent).hand;
    let shown: Vec<GameEvent> = hand.iter().map(|card_id| GameEvent::CardRevealed { player_id: opponent, card_id: card_id.clone() }).collect();
    let units: Vec<Str> = hand.iter().filter(|id| has_type(state, id, CardType::Unit)).cloned().collect();
    if units.is_empty() {
        return outcome(state.clone(), shown);
    }
    paused(
        state,
        shown,
        context.controller,
        pick_one(or_none(&units)),
        Effect::OpponentPlaysChosen { player: opponent, battlefield_id: battlefield_id.clone(), legal: units },
        context.clone(),
    )
}

/// `case "opponentPlaysChosen"`: TypeScript `engine/src/abilities.ts:9966-9986`.
pub fn op_opponent_plays_chosen(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::OpponentPlaysChosen { player, battlefield_id, legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(legal, picked) || !has(&seat_ref(state, player).hand, picked) {
        return unchanged(state);
    }
    // The opponent is the one playing it, so the choice is theirs (R355.1.a).
    if let Some(ask) = ask_play_extra(state, context, effect, picked, Some(player)) {
        return ask;
    }
    let extra = pay_chosen_extra(state, context, picked, &PlaySource::Hand, Some(player));
    let mut seat = seat_ref(&extra.state, player).clone();
    seat.hand.retain(|id| id != picked);
    let mut out = extra.state.clone();
    set_seat(&mut out, player, seat);
    let entered = enter_board(&out, player, picked, &Location::Battlefield { id: battlefield_id.clone() }, &enter_options(PlaySource::Hand, extra.paid));
    let clean = without_answer(context);
    let stunned = execute(&entered.state, &Effect::Stun { target_index: 0 }, &with_targets(&clean, vec![picked.clone()]));
    let mut events = extra.events;
    events.extend(entered.events);
    events.extend(stunned.events);
    outcome(stunned.state, events)
}

/// `case "playFromTrashUpToPaid"`: TypeScript `engine/src/abilities.ts:9987-9993`.
pub fn op_play_from_trash_up_to_paid(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let killed = context.paid_with.as_deref().and_then(|paid| paid.first());
    let Some(card) = killed.and_then(|killed| state.cards.get(killed)) else { return unchanged(state) };
    execute(
        state,
        &Effect::PlayFromTrash {
            max_energy: Some(card.cost.energy),
            max_power: Some(power_pips(&card.cost)),
            ignore: Some(EffectPlayFromHandIgnore::All),
            to_base: None,
            or_type: None,
            count: None,
            up_to: None,
        },
        context,
    )
}

/// `case "investigateHand"`: TypeScript `engine/src/abilities.ts:9994-10010`.
pub fn op_investigate_hand(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::InvestigateHand { xp } = effect else { unreachable!() };
    let Some(opponent) = opponents_of(state, &context.controller).first().copied() else { return unchanged(state) };
    let hand = &seat_ref(state, &opponent).hand;
    let shown: Vec<GameEvent> = hand.iter().map(|card_id| GameEvent::CardRevealed { player_id: opponent, card_id: card_id.clone() }).collect();
    if hand.is_empty() || seat_ref(state, &context.controller).xp < *xp {
        return outcome(state.clone(), shown);
    }
    paused(
        state,
        shown,
        context.controller,
        pick_one(or_none(hand)),
        Effect::InvestigatePick { player: opponent, from: hand.to_vec(), xp: *xp },
        context.clone(),
    )
}

/// `case "investigatePick"`: TypeScript `engine/src/abilities.ts:10011-10022`.
pub fn op_investigate_pick(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::InvestigatePick { player, from, xp } = effect else { unreachable!() };
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(from, picked) {
        return unchanged(state);
    }
    let mine = seat_ref(state, &context.controller);
    if mine.xp < *xp {
        return unchanged(state);
    }
    let mut paid = state.clone();
    let mut seat = mine.clone();
    seat.xp = mine.xp - *xp;
    set_seat(&mut paid, &context.controller, seat);
    let discarded = execute(&paid, &Effect::TakeDiscarded { player: *player, from: from.clone() }, context);
    let mut clean = without_answer(context);
    clean.controller = *player;
    let drew = execute(&discarded.state, &draw_one(), &clean);
    let mut events = discarded.events;
    events.extend(drew.events);
    outcome(drew.state, events)
}

/// `case "isolate"`: TypeScript `engine/src/abilities.ts:10023-10039`.
pub fn op_isolate(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Isolate { target_index } = effect else { unreachable!() };
    let before = target_at(context, *target_index).and_then(|id| state.permanents.get(id)).map(|p| &p.location);
    let Some(Location::Battlefield { id: before_id }) = before else { return unchanged(state) };
    let moved = execute(state, &Effect::MoveUnit { target_index: *target_index, to: EffectMoveUnitTo::Base, at_target_index: None, via_base: None }, context);
    let enemies_there = moved
        .state
        .permanents
        .values()
        .filter(|p| {
            matches!(&p.location, Location::Battlefield { id } if id == before_id)
                && is_unit(&moved.state, &p.card_id)
                && controller_of(&moved.state, &p.card_id) != context.controller
        })
        .count();
    if enemies_there != 1 {
        return moved;
    }
    let drew = execute(&moved.state, &draw_one(), context);
    let mut events = moved.events;
    events.extend(drew.events);
    outcome(drew.state, events)
}

/// `case "moveSourceIfStronger"`: TypeScript `engine/src/abilities.ts:10040-10064`.
pub fn op_move_source_if_stronger(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveSourceIfStronger { battlefield_index } = effect else { unreachable!() };
    let battlefield_id = target_at(context, *battlefield_index);
    let me = state.permanents.get(&context.source_id);
    let field = battlefield_id.and_then(|id| state.battlefields.get(id));
    let (Some(_), Some(field), Some(battlefield_id)) = (me, field, battlefield_id) else { return unchanged(state) };
    if field.controller.is_none() || field.controller == Some(context.controller) {
        return unchanged(state);
    }
    let enemies: Vec<&PermanentState> = state
        .permanents
        .values()
        .filter(|p| {
            matches!(&p.location, Location::Battlefield { id } if id == battlefield_id)
                && is_unit(state, &p.card_id)
                && controller_of(state, &p.card_id) != context.controller
        })
        .collect();
    // "An occupied enemy battlefield": an opponent controls it and has units there.
    if enemies.is_empty() {
        return unchanged(state);
    }
    let theirs: i64 = enemies.iter().map(|p| might_of(state, &p.card_id)).sum();
    if might_of(state, &context.source_id) <= theirs {
        return unchanged(state);
    }
    execute(
        state,
        &Effect::MoveUnit { target_index: 0, to: EffectMoveUnitTo::ChosenBattlefield, at_target_index: Some(1), via_base: None },
        &with_targets(context, vec![context.source_id.clone(), battlefield_id.clone()]),
    )
}

/// `case "nameTag"`: TypeScript `engine/src/abilities.ts:10065-10080`.
pub fn op_name_tag(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::NameTag { among, gain } = effect else { unreachable!() };
    // Any tag a card in this game carries; a tag nothing has could never matter.
    // Ivern, Friend to All names from a printed list instead.
    let tags: Vec<Str> = match among {
        Some(among) => among.clone(),
        None => {
            let set: IndexSet<&Str> = state.cards.values().flat_map(|card| card.tags.iter().flatten()).collect();
            let mut tags: Vec<Str> = set.into_iter().cloned().collect();
            tags.sort();
            tags
        }
    };
    if tags.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        choose_one(tags),
        Effect::SetNamedTag { gain: gain.as_ref().map(|_| True) },
        context.clone(),
    )
}

/// `case "setNamedTag"`: TypeScript `engine/src/abilities.ts:10081-10107`.
pub fn op_set_named_tag(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SetNamedTag { gain } = effect else { unreachable!() };
    let (Some(tag), Some(me)) = (first_answer(context), state.permanents.get(&context.source_id)) else { return unchanged(state) };
    let mut named = state.clone();
    let mut mine = me.clone();
    mine.named_tag = Some(tag.clone());
    named.permanents.insert(context.source_id.clone(), mine);
    if gain.is_none() {
        return outcome(named, Vec::new());
    }
    // Ivern, Friend to All — "I gain that tag": a trait-layer tag (R477.1)
    // for as long as he stays (R477.3.b's unlimited duration).
    // One per permanent: a card that left and came back chooses afresh
    // (R110's new object), so an older choice is dropped.
    let id = format!("namedTag-{}", context.source_id);
    named.modifiers.retain(|m| m.id != id);
    push_modifier(
        &mut named,
        id.into(),
        context.source_id.clone(),
        Modification::AddTag { layer: ModificationSetMightLayer::Trait, tag: tag.clone() },
        Duration::Permanent,
    );
    outcome(named, Vec::new())
}

/// `case "nameSpell"`: TypeScript `engine/src/abilities.ts:10108-10125`.
pub fn op_name_spell(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    // Fallen Feline — any spell name in this game; one nothing carries could
    // never be played, so naming it would restrict nothing.
    let set: IndexSet<&Str> = state.cards.values().filter(|card| card.r#type == CardType::Spell).map(|card| &card.name).collect();
    let mut names: Vec<Str> = set.into_iter().cloned().collect();
    names.sort();
    if names.is_empty() {
        return unchanged(state);
    }
    paused(state, Vec::new(), context.controller, choose_one(names), Effect::SetNamedSpell {}, context.clone())
}

/// `case "setNamedSpell"`: TypeScript `engine/src/abilities.ts:10126-10132`.
pub fn op_set_named_spell(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let (Some(name), Some(me)) = (first_answer(context), state.permanents.get(&context.source_id)) else { return unchanged(state) };
    let mut next = state.clone();
    let mut mine = me.clone();
    mine.named_spell = Some(name.clone());
    next.permanents.insert(context.source_id.clone(), mine);
    outcome(next, Vec::new())
}

/// `case "giveSourceControl"`: TypeScript `engine/src/abilities.ts:10133-10148`.
pub fn op_give_source_control(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GiveSourceControl { target_index } = effect else { unreachable!() };
    // Glowstone — "They gain control of this and recall it": the chosen
    // player takes control (R477.1.a) and R454's recall sends it to *their*
    // base, which is `takeControl` run as that player.
    let chosen = target_at(context, *target_index);
    if !is_seated(state, chosen.map(Str::as_str)) || !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    let chosen = chosen.and_then(|id| parse_player(id)).expect("a seated player's id parses");
    let mut clean = without_answer(context);
    clean.controller = chosen;
    clean.targets = vec![context.source_id.clone()];
    execute(state, &Effect::TakeControl { duration: Duration::Permanent, recall: Some(True), target_index: 0, contest: None }, &clean)
}

/// `case "linkCopy"`: TypeScript `engine/src/abilities.ts:10149-10187`.
pub fn op_link_copy(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::LinkCopy { gear: gear_id, host, legal: asked_legal } = effect else { unreachable!() };
    let Some(gear) = state.permanents.get(gear_id) else { return unchanged(state) };
    if gear.attached_to.as_ref() != Some(host) {
        return unchanged(state);
    }
    let chooser = controller_of(state, gear_id);
    // "choose another friendly unit" — friendly to the gear's controller,
    // and another than the unit equipped. A choice made as it attaches
    // (R355.17), so it is not a target of whatever did the attaching.
    let filter: TargetFilter = serde_json::from_value(json!({ "type": "unit", "controller": "friendly" })).expect("the filter parses");
    let legal: Vec<Str> = legal_targets(state, &chooser, &filter, Some(gear_id), None, None, None, None)
        .into_iter()
        .filter(|id| id != host && id != NO_TARGET)
        .collect();
    let mut of: Option<Str> = None;
    if let Some(asked_legal) = asked_legal {
        if let Some(picked) = first_answer(context) {
            if has(asked_legal, picked) && has(&legal, picked) {
                of = Some(picked.clone());
            }
        }
    } else if legal.len() == 1 {
        of = Some(legal[0].clone());
    } else if legal.len() > 1 {
        return paused(
            state,
            Vec::new(),
            chooser,
            pick_one(legal.clone()),
            Effect::LinkCopy { gear: gear_id.clone(), host: host.clone(), legal: Some(legal) },
            without_answer(context),
        );
    }
    // R419.3.c — no other friendly unit: it attaches and copies nothing.
    let Some(of) = of else { return unchanged(state) };
    let mut linked = state.clone();
    let mut next = gear.clone();
    // R477.1.b.1.b — what `of` is a copy of now, if it is one.
    next.linked_copy = Some(PermanentStateLinkedCopy { host: host.clone(), of: copy_root_of(state, &of, None) });
    linked.permanents.insert(gear_id.clone(), next);
    outcome(linked, Vec::new())
}

/// `case "banishTrashUnitsWithSource"`: TypeScript `engine/src/abilities.ts:10188-10208`.
pub fn op_banish_trash_units_with_source(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let seat = seat_ref(state, &context.controller);
    let units: Vec<Str> = seat.trash.iter().filter(|id| has_type(state, id, CardType::Unit)).cloned().collect();
    if units.is_empty() {
        return unchanged(state);
    }
    let mut next = state.clone();
    let mut new_seat = seat.clone();
    new_seat.trash.retain(|id| !units.contains(id));
    new_seat.banished.extend(units.iter().cloned());
    set_seat(&mut next, &context.controller, new_seat);
    if let Some(me) = state.permanents.get(&context.source_id) {
        let mut mine = me.clone();
        let mut with = me.banished_with.clone().unwrap_or_default();
        with.extend(units.iter().cloned());
        mine.banished_with = Some(with);
        next.permanents.insert(context.source_id.clone(), mine);
    }
    let events = units.into_iter().map(|card_id| GameEvent::Banished { player_id: context.controller, card_id }).collect();
    outcome(next, events)
}

/// `case "playBanishedWithSource"`: TypeScript `engine/src/abilities.ts:10209-10226`.
pub fn op_play_banished_with_source(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let seat = seat_ref(state, &context.controller);
    let legal: Vec<Str> = state
        .permanents
        .get(&context.source_id)
        .and_then(|me| me.banished_with.as_ref())
        .map(|with| with.iter().filter(|id| has(&seat.banished, id) && has_type(state, id, CardType::Unit)).cloned().collect())
        .unwrap_or_default();
    if legal.is_empty() {
        return unchanged(state);
    }
    if legal.len() == 1 {
        return execute(state, &Effect::GrantBanishmentPlay { legal: legal.clone() }, &with_answer(context, legal));
    }
    paused(state, Vec::new(), context.controller, pick_one(legal.clone()), Effect::GrantBanishmentPlay { legal }, context.clone())
}

/// `case "grantBanishmentPlay"`: TypeScript `engine/src/abilities.ts:10227-10246`.
pub fn op_grant_banishment_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantBanishmentPlay { legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(legal, picked) {
        return unchanged(state);
    }
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("banishPlay-{}-{}", state.modifiers.len(), picked).into(),
        player_key(&context.controller).into(),
        Modification::PlayFromBanishment {
            layer: ModificationGrantKeywordLayer::Ability,
            card_id: picked.clone(),
            immediate: Some(True),
            reduce_energy: None,
            any_timing: None,
            empower: None,
            ignore_cost: None,
            waive_energy: None,
            alternate_cost: None,
        },
        Duration::ThisTurn,
    );
    outcome(next, Vec::new())
}

/// `case "banishWithSource"`: TypeScript `engine/src/abilities.ts:10247-10267`.
pub fn op_banish_with_source(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishWithSource { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }
    // R186.1 — a banished token ceases to exist: there is no card to keep.
    let token = state.cards.get(target_id).is_some_and(|card| card.is_token.is_some());
    let mut banished = execute(state, &Effect::Banish { target_index: *target_index }, context);
    // R124 — a source that has left the board is a new object, linked to nothing.
    let Some(me) = banished.state.permanents.get(&context.source_id) else { return banished };
    if token || banished.state.permanents.contains_key(target_id) {
        return banished;
    }
    let mut mine = me.clone();
    let mut with = me.banished_with.clone().unwrap_or_default();
    with.push(target_id.clone());
    mine.banished_with = Some(with);
    banished.state.permanents.insert(context.source_id.clone(), mine);
    banished
}

/// `case "playBanishedTarget"`: TypeScript `engine/src/abilities.ts:10268-10332`.
pub fn op_play_banished_target(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlayBanishedTarget { target_index, places: asked_places } = effect else { unreachable!() };
    let Some(card_id) = target_at(context, *target_index) else { return unchanged(state) };
    // R56 — a banished card lies in its owner's Banishment.
    let owner = state.turn_order.iter().find(|seat| has(&seat_ref(state, seat).banished, card_id)).copied();
    let card_type = state.cards.get(card_id).map(|card| card.r#type);
    let Some(owner) = owner else { return unchanged(state) };
    if card_type != Some(CardType::Unit) && card_type != Some(CardType::Gear) {
        return unchanged(state);
    }
    // R355.2 — a unit to its controller's base or a battlefield they
    // control, their choice; a gear where `gearPlayLocations` sends one.
    // R358.3.a — a place a restriction forbids is no choice, and R462.2
    // closes a fight to an outsider's units.
    let places: Vec<Location> = valid_play_locations(state, &context.controller, card_id)
        .into_iter()
        .filter(|place| {
            !cannot_play(state, &context.controller, card_id, Some(place))
                && !matches!(place, Location::Battlefield { id } if card_type != Some(CardType::Gear) && closed_to_outsiders(state, id, &context.controller))
        })
        .collect();
    // Nowhere it may be played (R419.3.c): it stays banished. Read before
    // Baron Nashor's replacement: R358.3.a negates a forbidden play, and the
    // pit is only where he would enter (as `banishOpponentRevealedToPlay`).
    if places.is_empty() {
        return unchanged(state);
    }
    // Baron Nashor's replacement decides where he enters; base stands in.
    let goes_to_pit = card_type == Some(CardType::Unit)
        && entry_replacements_of(state, card_id).iter().any(|r| r.enter_at == Some(AbilityEntryReplacementEnterAt::BaronPit));
    let legal: Vec<Str> = if goes_to_pit {
        vec![player_key(&context.controller).into()]
    } else {
        places
            .iter()
            .map(|place| match place {
                Location::Base { .. } => player_key(&context.controller).into(),
                Location::Battlefield { id } => id.clone(),
            })
            .collect()
    };
    let clean = without_answer(context);
    let named: Option<Str> = if asked_places.is_some() {
        first_answer(context).cloned()
    } else if legal.len() == 1 {
        Some(legal[0].clone())
    } else {
        None
    };
    let Some(named) = named else {
        if asked_places.is_some() {
            return unchanged(state);
        }
        return paused(
            state,
            Vec::new(),
            context.controller,
            pick_one(legal.clone()),
            Effect::PlayBanishedTarget { target_index: *target_index, places: Some(legal) },
            clean,
        );
    };
    if !has(&legal, &named) {
        return unchanged(state);
    }
    let Some(place) = location_named_by(state, &named, &context.controller) else { return unchanged(state) };
    // R355.1.a / R356.1.b.3 — its optional additional cost is still its
    // player's to choose, and to pay, though its cost is ignored.
    let resume = Effect::PlayBanishedTarget { target_index: *target_index, places: Some(legal) };
    if let Some(ask) = ask_play_extra(state, &with_answer(context, vec![named]), &resume, card_id, None) {
        return ask;
    }
    let extra = pay_chosen_extra(state, context, card_id, &PlaySource::Banished, None);
    let mut theirs = seat_ref(&extra.state, &owner).clone();
    theirs.banished.retain(|id| id != card_id);
    let mut staged = extra.state.clone();
    set_seat(&mut staged, &owner, theirs);
    let entered = enter_board(&staged, &context.controller, card_id, &place, &enter_options(PlaySource::Banished, extra.paid));
    let mut owned = entered.state;
    // R56 — it is still its owner's card, and goes to their trash.
    if owner != context.controller {
        if let Some(placed) = owned.permanents.get_mut(card_id) {
            placed.owner = Some(owner);
        }
    }
    let mut events = extra.events;
    events.extend(entered.events);
    outcome(owned, events)
}

/// `case "asOpponent"`: TypeScript `engine/src/abilities.ts:10333-10338`.
pub fn op_as_opponent(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AsOpponent { effect: inner } = effect else { unreachable!() };
    let Some(opponent) = opponents_of(state, &context.controller).first().copied() else { return unchanged(state) };
    let mut next = context.clone();
    next.controller = opponent;
    execute(state, inner, &next)
}

/// `case "pickUnitsWithin"`: TypeScript `engine/src/abilities.ts:10339-10360`.
pub fn op_pick_units_within(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PickUnitsWithin { max_might, controller, domain, then } = effect else { unreachable!() };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            is_unit(state, &p.card_id)
                && (controller.is_none() || controller_of(state, &p.card_id) != context.controller)
                && (domain.is_none()
                    || state.cards.get(&p.card_id).and_then(|card| card.domains.as_ref()).is_some_and(|domains| domains.iter().any(|d| Some(d) == domain.as_ref())))
                && might_of(state, &p.card_id) <= *max_might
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
        DecisionPrompt::ChooseUnitsWithin { legal: legal.clone(), max_might: *max_might },
        Effect::ActOnChosenWithin { legal, max_might: *max_might, then: *then },
        context.clone(),
    )
}

/// `case "actOnChosenWithin"`: TypeScript `engine/src/abilities.ts:10361-10368`.
pub fn op_act_on_chosen_within(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ActOnChosenWithin { legal, max_might, then } = effect else { unreachable!() };
    let chosen: Vec<Str> = answers(context).iter().filter(|id| has(legal, id) && state.permanents.contains_key(*id)).cloned().collect();
    let total: i64 = chosen.iter().map(|id| might_of(state, id)).sum();
    if chosen.is_empty() || total > *max_might {
        return unchanged(state);
    }
    let steps = seq_over(chosen.len(), |i| match then {
        EffectPickUnitsWithinThen::Kill => kill(i),
        EffectPickUnitsWithinThen::ReturnToHand => Effect::ReturnToHand { target_index: i },
    });
    execute(state, &steps, &with_targets(&without_answer(context), chosen))
}

/// `case "burnThenPump"`: TypeScript `engine/src/abilities.ts:10369-10377`.
pub fn op_burn_then_pump(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BurnThenPump { target_index } = effect else { unreachable!() };
    let top = seat_ref(state, &context.controller).main_deck.first().cloned();
    let burned = execute(state, &Effect::Burn { count: 1, target_index: None }, context);
    let card = top.as_ref().and_then(|top| burned.state.cards.get(top));
    let Some(card) = card else { return burned };
    let top_id = top.as_ref().expect("the card was read by this id");
    let was_burned = burned.events.iter().any(|e| matches!(e, GameEvent::CardBurned { card_id, .. } if card_id == top_id));
    if card.r#type != CardType::Unit || !was_burned {
        return burned;
    }
    let pumped = execute(&burned.state, &modify_might(card.might.unwrap_or(0), Duration::ThisTurn, *target_index), context);
    let mut events = burned.events;
    events.extend(pumped.events);
    outcome(pumped.state, events)
}

/// `case "playFromOpponentTrash"`: TypeScript `engine/src/abilities.ts:10378-10393`.
pub fn op_play_from_opponent_trash(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Some(opponent) = opponents_of(state, &context.controller).first().copied() else { return unchanged(state) };
    let legal: Vec<Str> = seat_ref(state, &opponent).trash.iter().filter(|id| has_type(state, id, CardType::Unit)).cloned().collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one(or_none(&legal)),
        Effect::PlayTheirTrashChosen { player: opponent, legal },
        context.clone(),
    )
}

/// `case "playTheirTrashChosen"`: TypeScript `engine/src/abilities.ts:10394-10415`.
pub fn op_play_their_trash_chosen(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlayTheirTrashChosen { player, legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(legal, picked) || !has(&seat_ref(state, player).trash, picked) {
        return unchanged(state);
    }
    if let Some(ask) = ask_play_extra(state, context, effect, picked, None) {
        return ask;
    }
    let extra = pay_chosen_extra(state, context, picked, &PlaySource::Trash, None);
    let mut seat = seat_ref(&extra.state, player).clone();
    seat.trash.retain(|id| id != picked);
    let mut out = extra.state.clone();
    set_seat(&mut out, player, seat);
    let entered = enter_board(&out, &context.controller, picked, &Location::Base { player: context.controller }, &enter_options(PlaySource::Trash, extra.paid));
    // R56 — still the opponent's card: it goes to their trash when it leaves,
    // and Neeko, Blending In reads their deck's legends (`addChosenLegend`).
    let mut owned = entered.state;
    if *player != context.controller {
        if let Some(placed) = owned.permanents.get_mut(picked) {
            placed.owner = Some(*player);
        }
    }
    let mut events = extra.events;
    events.extend(entered.events);
    outcome(owned, events)
}

/// `case "moveToAllyLocation"`: TypeScript `engine/src/abilities.ts:10416-10429`.
pub fn op_move_to_ally_location(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveToAllyLocation { target_index, location_index } = effect else { unreachable!() };
    let (Some(unit_id), Some(named)) = (target_at(context, *target_index), target_at(context, *location_index)) else { return unchanged(state) };
    if !state.permanents.contains_key(unit_id) {
        return unchanged(state);
    }
    let owner = controller_of(state, unit_id);
    let Some(place) = location_named_by(state, named, &owner) else { return unchanged(state) };
    let friend = state
        .permanents
        .values()
        .any(|p| p.card_id != *unit_id && same_location(&p.location, &place) && is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == owner);
    if !friend {
        return unchanged(state);
    }
    execute(
        state,
        &Effect::MoveUnit { target_index: *target_index, to: EffectMoveUnitTo::ChosenLocation, at_target_index: Some(*location_index), via_base: None },
        context,
    )
}

/// `case "dealDamageUnless"`: TypeScript `engine/src/abilities.ts:10430-10435`.
pub fn op_deal_damage_unless(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DealDamageUnless { amount, target_index, unless } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if target_id == unless {
        return unchanged(state);
    }
    execute(state, &deal_damage(*amount, *target_index), context)
}

/// `case "grantDeathShield"`: TypeScript `engine/src/abilities.ts:10436-10461`.
pub fn op_grant_death_shield(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantDeathShield { target_index, instead, cost } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("deathShield-{}-{}", state.modifiers.len(), target_id).into(),
        target_id.clone(),
        Modification::DeathShield { layer: ModificationGrantKeywordLayer::Ability, instead: instead.clone(), controller: context.controller, cost: cost.clone() },
        Duration::ThisTurn,
    );
    outcome(next, Vec::new())
}

/// `case "payCost"`: TypeScript `engine/src/abilities.ts:10462-10466`.
pub fn op_pay_cost(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PayCost { cost } = effect else { unreachable!() };
    match pay_now(state, &context.controller, &context.source_id, cost) {
        Some(paid) => outcome(paid.state, paid.events),
        None => unchanged(state),
    }
}

/// `case "playSourceFromTrash"`: TypeScript `engine/src/abilities.ts:10467-10480`.
pub fn op_play_source_from_trash(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    if !has(&seat_ref(state, &context.controller).trash, &context.source_id) {
        return unchanged(state);
    }
    if !has_type(state, &context.source_id, CardType::Unit) && !has_type(state, &context.source_id, CardType::Gear) {
        return unchanged(state);
    }
    // Where it goes is chosen as it is played (R355.2), as for any trash play.
    execute(
        state,
        // A gear goes to its controller's base (R149.2), or, with [Deploy], to
        // a battlefield they choose: `validPlayLocations` answers for both.
        &Effect::TakeTrashPlay { ignore: Some(EffectPlayFromHandIgnore::All), to_base: None, legal: vec![context.source_id.clone()], reduce_energy: None, then: None },
        &with_answer(context, vec![context.source_id.clone()]),
    )
}

/// `case "discardThenDealCost"`: TypeScript `engine/src/abilities.ts:10481-10497`.
pub fn op_discard_then_deal_cost(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DiscardThenDealCost { target_index } = effect else { unreachable!() };
    let hand = &seat_ref(state, &context.controller).hand;
    if hand.is_empty() {
        return unchanged(state);
    }
    let rest = Effect::DealDiscardedCost { target_index: *target_index, from: hand.to_vec() };
    if hand.len() == 1 {
        return execute(state, &rest, &with_answer(context, hand.to_vec()));
    }
    // R422.1.a — the discarding player chooses.
    paused(state, Vec::new(), context.controller, pick_one(hand.to_vec()), rest, context.clone())
}

/// `case "dealDiscardedCost"`: TypeScript `engine/src/abilities.ts:10498-10510`.
pub fn op_deal_discarded_cost(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DealDiscardedCost { target_index, from } = effect else { unreachable!() };
    let hand = &seat_ref(state, &context.controller).hand;
    let Some(picked) = answers(context).iter().find(|id| has(from, id) && has(hand, id)) else { return unchanged(state) };
    let discarded = execute(state, &Effect::TakeDiscarded { player: context.controller, from: vec![picked.clone()] }, &with_answer(context, vec![picked.clone()]));
    // "Its Energy cost", read as printed: R711 leaves a card in the trash on
    // printed values, and the reminder text sets the Power cost aside.
    let amount = state.cards.get(picked).map_or(0, |card| card.cost.energy);
    if amount <= 0 {
        return discarded;
    }
    let mut hit = execute(&discarded.state, &deal_damage(amount, *target_index), &without_answer(context));
    let mut events = discarded.events;
    events.append(&mut hit.events);
    hit.events = events;
    hit
}

/// `case "damageUnlessDraw"`: TypeScript `engine/src/abilities.ts:10511-10526`.
pub fn op_damage_unless_draw(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DamageUnlessDraw { target_index, amount, draw } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }
    let asked = controller_of(state, target_id);
    let draw_option = format!("Let them draw {draw}");
    paused(
        state,
        Vec::new(),
        asked,
        choose_one(vec![draw_option.clone().into(), format!("Take {amount} damage").into()]),
        Effect::ResolveDamageUnlessDraw { target_index: *target_index, amount: *amount, draw: *draw, draw_option: draw_option.into() },
        context.clone(),
    )
}

/// `case "revealOpponentsTopToPlay"`: TypeScript `engine/src/abilities.ts:10527-10543`.
pub fn op_reveal_opponents_top_to_play(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let opponents = opponents_of(state, &context.controller);
    let revealed: Vec<Str> = opponents.iter().flat_map(|opponent| seat_ref(state, opponent).main_deck.first().cloned()).collect();
    if revealed.is_empty() {
        return unchanged(state);
    }
    let owners = |card_id: &Str| -> PlayerId {
        *opponents.iter().find(|p| seat_ref(state, p).main_deck.first() == Some(card_id)).expect("a revealed card tops an opponent's deck")
    };
    let events = revealed.iter().map(|card_id| GameEvent::CardRevealed { player_id: owners(card_id), card_id: card_id.clone() }).collect();
    // "Choose one" — not optional.
    paused(
        state,
        events,
        context.controller,
        pick_one(revealed.clone()),
        Effect::BanishOpponentRevealedToPlay { revealed },
        context.clone(),
    )
}

/// `case "banishOpponentRevealedToPlay"`: TypeScript `engine/src/abilities.ts:10544-10623`.
pub fn op_banish_opponent_revealed_to_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishOpponentRevealedToPlay { revealed } = effect else { unreachable!() };
    let controller = context.controller;
    let opponents = opponents_of(state, &controller);
    // Read off the state as it was asked, not as the recycling below leaves it.
    let owner_of_top =
        |card_id: &Str| -> Option<PlayerId> { opponents.iter().find(|p| seat_ref(state, p).main_deck.first() == Some(card_id)).copied() };
    let picked = answers(context).iter().find(|id| has(revealed, id) && owner_of_top(id).is_some());
    let mut next = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    // R416.1 — the rest go to the bottom of their owners' decks.
    for card_id in revealed {
        let Some(owner) = owner_of_top(card_id) else { continue };
        if Some(card_id) == picked {
            continue;
        }
        let mut seat = seat_ref(&next, &owner).clone();
        seat.main_deck.retain(|id| id != card_id);
        seat.main_deck.push(card_id.clone());
        set_seat(&mut next, &owner, seat);
        events.push(GameEvent::CardRecycled { player_id: owner, card_id: card_id.clone() });
    }
    let Some(picked) = picked else { return outcome(next, events) };
    let owner = owner_of_top(picked).expect("the pick tops an opponent's deck");
    let mut theirs = seat_ref(&next, &owner).clone();
    theirs.main_deck.retain(|id| id != picked);
    set_seat(&mut next, &owner, theirs);
    events.push(GameEvent::Banished { player_id: owner, card_id: picked.clone() });
    let card_type = next.cards.get(picked).map(|card| card.r#type);
    if card_type == Some(CardType::Unit) || card_type == Some(CardType::Gear) {
        // R419.3 — played as this resolves, ignoring its cost. R355.2 — a
        // unit to your base or a battlefield you control, as you choose; a
        // gear to your base.
        let places: Vec<Location> = if card_type == Some(CardType::Gear) {
            gear_play_locations(&next, &controller, picked, None)
        } else {
            valid_play_locations(&next, &controller, picked)
                .into_iter()
                .filter(|place| {
                    !cannot_play(&next, &controller, picked, Some(place))
                        && !matches!(place, Location::Battlefield { id } if closed_to_outsiders(&next, id, &controller))
                })
                .collect()
        };
        let goes_to_pit = card_type == Some(CardType::Unit)
            && entry_replacements_of(&next, picked).iter().any(|r| r.enter_at == Some(AbilityEntryReplacementEnterAt::BaronPit));
        let mut mine = seat_ref(&next, &controller).clone();
        mine.banished.push(picked.clone());
        // Nowhere it may be played (R358.3.a): it stays banished.
        let mut waiting = next.clone();
        set_seat(&mut waiting, &controller, mine);
        if places.is_empty() {
            return outcome(waiting, events);
        }
        // Baron Nashor's replacement decides where he enters; base stands in.
        let legal: Vec<Str> = if goes_to_pit {
            vec![player_key(&controller).into()]
        } else {
            places
                .iter()
                .map(|place| match place {
                    Location::Base { .. } => player_key(&controller).into(),
                    Location::Battlefield { id } => id.clone(),
                })
                .collect()
        };
        if legal.len() == 1 {
            let mut played = execute(
                &waiting,
                &Effect::PlaceBanishedPlay { card_id: picked.clone(), legal: legal.clone(), owner },
                &with_answer(context, legal),
            );
            events.append(&mut played.events);
            played.events = events;
            return played;
        }
        return paused(
            &waiting,
            events,
            controller,
            pick_one(legal.clone()),
            Effect::PlaceBanishedPlay { card_id: picked.clone(), legal, owner },
            without_answer(context),
        );
    }
    // A spell waits in your banishment with a free play at any timing.
    let mut mine = seat_ref(&next, &controller).clone();
    mine.banished.push(picked.clone());
    set_seat(&mut next, &controller, mine);
    // R359.3.d — once played it leaves the chain for its owner's trash.
    let mut spell_owners = next.spell_owners.clone().unwrap_or_default();
    spell_owners.insert(picked.clone(), owner);
    next.spell_owners = Some(spell_owners);
    let id = format!("blindFury-{}-{}", next.modifiers.len(), picked);
    push_modifier(
        &mut next,
        id.into(),
        player_key(&controller).into(),
        Modification::PlayFromBanishment {
            layer: ModificationGrantKeywordLayer::Ability,
            card_id: picked.clone(),
            immediate: Some(True),
            reduce_energy: None,
            any_timing: Some(True),
            empower: None,
            ignore_cost: Some(True),
            waive_energy: None,
            alternate_cost: None,
        },
        Duration::ThisTurn,
    );
    outcome(next, events)
}

/// `case "placeBanishedPlay"`: TypeScript `engine/src/abilities.ts:10624-10650`.
pub fn op_place_banished_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlaceBanishedPlay { card_id, legal, owner } = effect else { unreachable!() };
    let Some(named) = first_answer(context) else { return unchanged(state) };
    if !has(legal, named) || !has(&seat_ref(state, &context.controller).banished, card_id) {
        return unchanged(state);
    }
    let Some(place) = location_named_by(state, named, &context.controller) else { return unchanged(state) };
    if let Some(ask) = ask_play_extra(state, context, effect, card_id, None) {
        return ask;
    }
    let extra = pay_chosen_extra(state, context, card_id, &PlaySource::Banished, None);
    let mut mine = seat_ref(&extra.state, &context.controller).clone();
    mine.banished.retain(|id| id != card_id);
    let mut staged = extra.state.clone();
    set_seat(&mut staged, &context.controller, mine);
    let entered = enter_board(&staged, &context.controller, card_id, &place, &enter_options(PlaySource::Banished, extra.paid));
    // R56 — it is still its owner's card, and goes to their trash.
    let mut owned = entered.state;
    if let Some(placed) = owned.permanents.get_mut(card_id) {
        placed.owner = Some(*owner);
    }
    let mut events = extra.events;
    events.extend(entered.events);
    outcome(owned, events)
}

/// `case "resolveDamageUnlessDraw"`: TypeScript `engine/src/abilities.ts:10651-10657`.
pub fn op_resolve_damage_unless_draw(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ResolveDamageUnlessDraw { target_index, amount, draw, draw_option } = effect else { unreachable!() };
    // "…has you draw 2": the spell's controller draws.
    if first_answer(context) == Some(draw_option) {
        let drew = draw_cards(state, &context.controller, *draw);
        return outcome(drew.state, drew.events);
    }
    execute(state, &deal_damage(*amount, *target_index), &without_answer(context))
}

/// `case "nextUnitKeyword"`: TypeScript `engine/src/abilities.ts:10660-10676`.
///
/// Firelights' Hideout — a grant held by the player until their next unit
/// is played this turn (consumed in `enterBoard` and `createToken`).
pub fn op_next_unit_keyword(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::NextUnitKeyword { keyword } = effect else { unreachable!() };
    let controller = player_key(&context.controller);
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("nextUnitKeyword-{}-{}", state.modifiers.len(), controller).into(),
        controller.into(),
        Modification::NextUnitKeyword { layer: ModificationGrantKeywordLayer::Ability, keyword: *keyword },
        Duration::ThisTurn,
    );
    outcome(next, Vec::new())
}

/// `case "nextUnitPlayedBonus"`: TypeScript `engine/src/abilities.ts:10677-10697`.
pub fn op_next_unit_played_bonus(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::NextUnitPlayedBonus { ready_only } = effect else { unreachable!() };
    let controller = player_key(&context.controller);
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("nextUnit-{}-{}", state.modifiers.len(), controller).into(),
        controller.into(),
        Modification::NextUnitPlayedBonus { layer: ModificationGrantKeywordLayer::Ability, ready_only: ready_only.as_ref().map(|_| True) },
        Duration::ThisTurn,
    );
    outcome(next, Vec::new())
}

/// `case "nextSpellBonusDamage"`: TypeScript `engine/src/abilities.ts:10698-10714`.
pub fn op_next_spell_bonus_damage(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::NextSpellBonusDamage { amount } = effect else { unreachable!() };
    let controller = player_key(&context.controller);
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("nextSpellBonus-{}-{}", state.modifiers.len(), controller).into(),
        controller.into(),
        Modification::NextSpellBonusDamage { layer: ModificationGrantKeywordLayer::Ability, amount: *amount },
        Duration::ThisTurn,
    );
    outcome(next, Vec::new())
}

/// `case "unitsEnterReadyThisTurn"`: TypeScript `engine/src/abilities.ts:10716-10732`.
///
/// Confront — "Units you play this turn enter ready." Read by `enterBoard`.
pub fn op_units_enter_ready_this_turn(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let controller = player_key(&context.controller);
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("enterReady-{}-{}", state.modifiers.len(), controller).into(),
        controller.into(),
        Modification::UnitsEnterReady { layer: ModificationGrantKeywordLayer::Ability },
        Duration::ThisTurn,
    );
    outcome(next, Vec::new())
}

/// `case "revealUntilUnitPlay"`: TypeScript `engine/src/abilities.ts:10740-10793`.
///
/// Dazzling Aurora — R425's reveal (2026-10-09), one card at a time from
/// the top until a unit shows. The rest are recycled (R417.1.a) in the
/// order revealed. Origins errata (2025-10-28): "until you reveal a unit
/// **and banish it**. Play it": the unit goes to Banishment (R428) and is
/// played from there (R420.3), ignoring its cost (R356.1.b.1), to a place
/// its controller chooses as R355.2 allows. With nowhere to play it, it
/// stays banished. It used to be played straight out of the Main Deck.
pub fn op_reveal_until_unit_play(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let c = context.controller;
    let seat = seat_ref(state, &c);
    let at = seat.main_deck.iter().position(|id| has_type(state, id, CardType::Unit));
    let revealed: Vec<Str> = match at {
        None => seat.main_deck.to_vec(),
        Some(at) => seat.main_deck[..=at].to_vec(),
    };
    if revealed.is_empty() {
        return unchanged(state);
    }
    let unit_id = at.map(|at| seat.main_deck[at].clone());
    let rest: Vec<Str> = revealed.iter().filter(|id| Some(*id) != unit_id.as_ref()).cloned().collect();
    let mut recycled = state.clone();
    let mut new_seat = seat.clone();
    new_seat.main_deck = seat.main_deck.iter().filter(|id| !rest.contains(id) && Some(*id) != unit_id.as_ref()).cloned().chain(rest.iter().cloned()).collect();
    if let Some(unit_id) = &unit_id {
        new_seat.banished.push(unit_id.clone());
    }
    set_seat(&mut recycled, &c, new_seat);
    let mut events: Vec<GameEvent> = revealed.iter().map(|card_id| GameEvent::CardRevealed { player_id: c, card_id: card_id.clone() }).collect();
    if let Some(unit_id) = &unit_id {
        events.push(GameEvent::Banished { player_id: c, card_id: unit_id.clone() });
    }
    events.extend(rest.iter().map(|card_id| GameEvent::CardRecycled { player_id: c, card_id: card_id.clone() }));
    let Some(unit_id) = unit_id else { return outcome(recycled, events) };
    let places: Vec<Location> = valid_play_locations(&recycled, &c, &unit_id)
        .into_iter()
        .filter(|place| {
            !cannot_play(&recycled, &c, &unit_id, Some(place)) && !matches!(place, Location::Battlefield { id } if closed_to_outsiders(&recycled, id, &c))
        })
        .collect();
    let goes_to_pit = entry_replacements_of(&recycled, &unit_id).iter().any(|r| r.enter_at == Some(AbilityEntryReplacementEnterAt::BaronPit));
    if places.is_empty() {
        return outcome(recycled, events);
    }
    if places.len() == 1 || goes_to_pit {
        // Through `placeBanishedPlay`, which asks about an optional additional
        // cost before it plays (R355.1.a).
        let named = if goes_to_pit {
            player_key(&c).into()
        } else {
            match &places[0] {
                Location::Base { .. } => player_key(&c).into(),
                Location::Battlefield { id } => id.clone(),
            }
        };
        let mut played = execute(
            &recycled,
            &Effect::PlaceBanishedPlay { card_id: unit_id, legal: vec![named.clone()], owner: c },
            &with_answer(context, vec![named]),
        );
        events.append(&mut played.events);
        played.events = events;
        return played;
    }
    let legal: Vec<Str> = places
        .iter()
        .map(|place| match place {
            Location::Base { .. } => player_key(&c).into(),
            Location::Battlefield { id } => id.clone(),
        })
        .collect();
    paused(&recycled, events, c, pick_one(legal.clone()), Effect::PlaceBanishedPlay { card_id: unit_id, legal, owner: c }, context.clone())
}

/// `case "spendBuffsToReady"`: TypeScript `engine/src/abilities.ts:10797-10817`.
///
/// Overt Operation — "for each friendly unit, you may spend its buff to
/// ready it": any number of the buffed ones, chosen as it resolves. The
/// Might ceiling of the shared any-number prompt is not part of the card.
pub fn op_spend_buffs_to_ready(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| is_unit(state, &p.card_id) && p.buffed.is_some() && controller_of(state, &p.card_id) == context.controller)
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        DecisionPrompt::ChooseUnitsWithin { legal: legal.clone(), max_might: 999 },
        Effect::ReadyChosenSpendingBuffs { legal },
        context.clone(),
    )
}

/// `case "readyChosenSpendingBuffs"`: TypeScript `engine/src/abilities.ts:10818-10833`.
pub fn op_ready_chosen_spending_buffs(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ReadyChosenSpendingBuffs { legal } = effect else { unreachable!() };
    let chosen: Vec<&Str> =
        answers(context).iter().filter(|id| has(legal, id) && state.permanents.get(*id).is_some_and(|p| p.buffed.is_some())).collect();
    let clean = without_answer(context);
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for unit_id in chosen {
        let on_it = with_targets(&clean, vec![unit_id.clone()]);
        let spent = execute(&current, &Effect::RemoveBuff { target_index: 0 }, &on_it);
        let readied = execute(&spent.state, &Effect::Ready { target_index: 0 }, &on_it);
        current = readied.state;
        events.extend(spent.events);
        events.extend(readied.events);
    }
    outcome(current, events)
}

/// `case "modifyMightPerTags"`: TypeScript `engine/src/abilities.ts:10834-10839`.
pub fn op_modify_might_per_tags(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ModifyMightPerTags { target_index, tags, duration } = effect else { unreachable!() };
    let amount = tags_among_units(state, &context.controller, tags);
    if amount == 0 {
        return unchanged(state);
    }
    execute(state, &modify_might(amount, *duration, *target_index), context)
}

/// `case "pullEnemyHere"`: TypeScript `engine/src/abilities.ts:10840-10862`.
pub fn op_pull_enemy_here(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    // Vendetta FAQ (2026-08-14), R359.3.f.3 — Iascylla's "this battlefield" is
    // the one she held, read off the trigger's condition, wherever she is now.
    let here = context.event_location.as_ref().or(state.permanents.get(&context.source_id).map(|p| &p.location));
    let Some(here @ Location::Battlefield { id: here_id }) = here else { return unchanged(state) };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) != context.controller && !same_location(&p.location, here))
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one(or_none(&legal)),
        Effect::MoveChosenHere { battlefield_id: here_id.clone(), legal },
        context.clone(),
    )
}

/// `case "moveChosenHere"`: TypeScript `engine/src/abilities.ts:10863-10873`.
pub fn op_move_chosen_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveChosenHere { battlefield_id, legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(legal, picked) {
        return unchanged(state);
    }
    execute(state, &move_to_chosen_location(), &with_targets(&without_answer(context), vec![picked.clone(), battlefield_id.clone()]))
}

/// `case "moveSourceToUnit"`: TypeScript `engine/src/abilities.ts:10874-10884`.
pub fn op_move_source_to_unit(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveSourceToUnit { target_index } = effect else { unreachable!() };
    let there = target_at(context, *target_index).and_then(|unit_id| state.permanents.get(unit_id)).map(|p| &p.location);
    let Some(Location::Battlefield { id: there_id }) = there else { return unchanged(state) };
    if !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    execute(state, &move_to_chosen_location(), &with_targets(context, vec![context.source_id.clone(), there_id.clone()]))
}

/// `case "moveUnitsWithin"`: TypeScript `engine/src/abilities.ts:10885-10907`.
pub fn op_move_units_within(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveUnitsWithin { location_index, max_might } = effect else { unreachable!() };
    let Some(to) = target_at(context, *location_index) else { return unchanged(state) };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) != context.controller && might_of(state, &p.card_id) <= *max_might)
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        DecisionPrompt::ChooseUnitsWithin { legal: legal.clone(), max_might: *max_might },
        Effect::MoveChosenWithin { legal, max_might: *max_might, to: to.clone() },
        context.clone(),
    )
}

/// `case "moveChosenWithin"`: TypeScript `engine/src/abilities.ts:10908-10930`.
pub fn op_move_chosen_within(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveChosenWithin { legal, max_might, to } = effect else { unreachable!() };
    let chosen: Vec<&Str> = answers(context).iter().filter(|id| has(legal, id) && state.permanents.contains_key(*id)).collect();
    if chosen.is_empty() {
        return unchanged(state);
    }
    // "with the same controller": the first chosen unit's side decides.
    let side = controller_of(state, chosen[0]);
    let moving: Vec<&Str> = chosen.into_iter().filter(|id| controller_of(state, id) == side).collect();
    if moving.iter().map(|id| might_of(state, id)).sum::<i64>() > *max_might {
        return unchanged(state);
    }
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let clean = without_answer(context);
    for unit_id in moving {
        let mut step = with_targets(&clean, vec![unit_id.clone(), to.clone()]);
        // Gravity Field — "to a single location": one Move, one payment (R204.4).
        if arrived_at(&events, to) {
            step.toll_paid = Some(True);
        }
        let moved = execute(&current, &move_to_chosen_location(), &step);
        current = moved.state;
        events.extend(moved.events);
    }
    outcome(current, events)
}

/// `case "replaceWithBrush"`: TypeScript `engine/src/abilities.ts:10931-10947`.
pub fn op_replace_with_brush(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Some(Location::Battlefield { id: where_id }) = &context.event_location else { return unchanged(state) };
    let (Some(battlefield), Some(card)) = (state.battlefields.get(where_id), state.cards.get(where_id)) else { return unchanged(state) };
    // Replacing a Brush with a Brush would forget what it replaced.
    if card.name == "Brush" {
        return unchanged(state);
    }
    let mut next = state.clone();
    next.cards.insert(where_id.clone(), brush_card(where_id).into());
    let mut field = battlefield.clone();
    field.replaced = Some((**card).clone());
    next.battlefields.insert(where_id.clone(), field);
    outcome(next, vec![GameEvent::BattlefieldReplaced { battlefield_id: where_id.clone() }])
}

/// `case "restoreBattlefield"`: TypeScript `engine/src/abilities.ts:10948-10961`.
pub fn op_restore_battlefield(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Some(battlefield) = state.battlefields.get(&context.source_id) else { return unchanged(state) };
    let Some(replaced) = &battlefield.replaced else { return unchanged(state) };
    let mut next = state.clone();
    next.cards.insert(context.source_id.clone(), replaced.clone().into());
    let mut rest = battlefield.clone();
    rest.replaced = None;
    next.battlefields.insert(context.source_id.clone(), rest);
    outcome(next, vec![GameEvent::BattlefieldReplaced { battlefield_id: context.source_id.clone() }])
}

/// `case "banishSpellWithSource"`: TypeScript `engine/src/abilities.ts:10962-10979`.
pub fn op_banish_spell_with_source(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishSpellWithSource { target_index } = effect else { unreachable!() };
    let Some(spell_id) = target_at(context, *target_index) else { return unchanged(state) };
    let done = crate::chain::banish_spell_with(state, spell_id, &context.source_id, &context.controller);
    outcome(done.state, done.events)
}

/// `case "killUnitsWithin"`: TypeScript `engine/src/abilities.ts:10980-11003`.
pub fn op_kill_units_within(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillUnitsWithin { battlefield_index, max_might } = effect else { unreachable!() };
    let Some(battlefield_id) = target_at(context, *battlefield_index) else { return unchanged(state) };
    if !state.battlefields.contains_key(battlefield_id) {
        return unchanged(state);
    }
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            matches!(&p.location, Location::Battlefield { id } if id == battlefield_id) && is_unit(state, &p.card_id) && might_of(state, &p.card_id) <= *max_might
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
        DecisionPrompt::ChooseUnitsWithin { legal: legal.clone(), max_might: *max_might },
        Effect::KillChosenWithin { legal, max_might: *max_might },
        context.clone(),
    )
}

/// `case "killChosenWithin"`: TypeScript `engine/src/abilities.ts:11004-11012`.
pub fn op_kill_chosen_within(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillChosenWithin { legal, max_might } = effect else { unreachable!() };
    let chosen: Vec<Str> = answers(context).iter().filter(|id| has(legal, id) && state.permanents.contains_key(*id)).cloned().collect();
    let total: i64 = chosen.iter().map(|id| might_of(state, id)).sum();
    // R359.3.e — checked again on resolution: Might may have moved since.
    if chosen.is_empty() || total > *max_might {
        return unchanged(state);
    }
    execute(state, &seq_over(chosen.len(), kill), &with_targets(&without_answer(context), chosen))
}

/// `case "takeControlOfSpell"`: TypeScript `engine/src/abilities.ts:11013-11039`.
pub fn op_take_control_of_spell(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TakeControlOfSpell { target_index } = effect else { unreachable!() };
    let Some(spell_id) = target_at(context, *target_index) else { return unchanged(state) };
    let index = state.chain.iter().position(|item| matches!(item, ChainItem::Spell { card_id, .. } if card_id == spell_id));
    let Some(index) = index else { return unchanged(state) };
    let ChainItem::Spell { targets: item_targets, .. } = &state.chain[index] else { unreachable!() };
    let mut taken = state.clone();
    if let ChainItem::Spell { controller, .. } = &mut taken.chain[index] {
        *controller = context.controller;
    }
    let events = vec![GameEvent::ControlTaken { player_id: context.controller, card_id: spell_id.clone(), duration: Duration::Permanent }];
    // "You may make new choices": the spell's first choice, against the new
    // controller's view of the board (R355.5). Keeping the old one is the
    // `NO_TARGET` answer.
    let ability = state.cards.get(spell_id).and_then(|card| card.abilities.iter().find(|a| matches!(a, Ability::Activated { .. })));
    let filter = match ability {
        Some(Ability::Activated { targeting: Some(targeting), .. }) => targeting.filters.first(),
        _ => None,
    };
    let Some(filter) = filter else { return outcome(taken, events) };
    if item_targets.is_empty() {
        return outcome(taken, events);
    }
    let legal: Vec<Str> = legal_targets(&taken, &context.controller, filter, Some(spell_id), None, None, None, None)
        .into_iter()
        .filter(|id| id != NO_TARGET && *id != item_targets[0])
        .collect();
    if legal.is_empty() {
        return outcome(taken, events);
    }
    paused(
        &taken,
        events,
        context.controller,
        pick_one(or_none(&legal)),
        Effect::RetargetSpell { spell_id: spell_id.clone(), legal },
        context.clone(),
    )
}

/// `case "retargetSpell"`: TypeScript `engine/src/abilities.ts:11040-11055`.
pub fn op_retarget_spell(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RetargetSpell { spell_id, legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(legal, picked) {
        return unchanged(state);
    }
    let mut next = state.clone();
    for item in &mut next.chain {
        if let ChainItem::Spell { card_id, targets, .. } = item {
            if card_id == spell_id {
                let rest = targets.iter().skip(1).cloned();
                *targets = std::iter::once(picked.clone()).chain(rest).collect();
            }
        }
    }
    outcome(next, Vec::new())
}

/// `case "eachUnitHere"`: TypeScript `engine/src/abilities.ts:11056-11125`.
pub fn op_each_unit_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::EachUnitHere {
        effect: inner,
        controller,
        anywhere,
        at_battlefields,
        in_bases,
        include_gear,
        in_combat,
        damaged,
        exclude_source,
        except_target_index,
        at_target_index,
        gear_only,
    } = effect
    else {
        unreachable!()
    };
    // Firestorm — "at a battlefield": the chosen one, not the source's place.
    let chosen_field = at_target_index.and_then(|index| target_at(context, index));
    if at_target_index.is_some() && !chosen_field.is_some_and(|id| state.battlefields.contains_key(id)) {
        return unchanged(state);
    }
    let here: Option<Location> = match chosen_field {
        Some(id) => Some(Location::Battlefield { id: id.clone() }),
        None => state.permanents.get(&context.source_id).map(|p| p.location.clone()).or_else(|| context.source_location.clone()),
    };
    if here.is_none() && anywhere.is_none() && at_battlefields.is_none() && in_bases.is_none() {
        return unchanged(state);
    }
    let except = except_target_index.and_then(|index| target_at(context, index));
    let units: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            anywhere.is_some()
                || if at_battlefields.is_some() {
                    matches!(p.location, Location::Battlefield { .. })
                } else if in_bases.is_some() {
                    matches!(p.location, Location::Base { .. })
                } else {
                    same_location(&p.location, here.as_ref().expect("with no location the op stopped above"))
                }
        })
        .filter(|p| {
            if gear_only.is_some() {
                crate::state::card_is_type(state.cards.get(&p.card_id), CardType::Gear)
            } else {
                is_unit(state, &p.card_id) || (include_gear.is_some() && crate::state::card_is_type(state.cards.get(&p.card_id), CardType::Gear))
            }
        })
        .filter(|p| match controller {
            None => true,
            Some(ConditionAloneThereUnits::Friendly) => controller_of(state, &p.card_id) == context.controller,
            Some(ConditionAloneThereUnits::Enemy) => controller_of(state, &p.card_id) != context.controller,
        })
        // Cannon Barrage — wearing an Attacker or Defender designation (R323.2).
        .filter(|p| in_combat.is_none() || p.designation.is_some())
        // Warwick, Hunter — marked damage, as it stands now (R142).
        .filter(|p| damaged.is_none() || p.damage > 0)
        // Chakram Dancer — "other": never the source itself.
        .filter(|p| exclude_source.is_none() || p.card_id != context.source_id)
        // Crescent Strike — "each other enemy unit there": not the one already chosen.
        .filter(|p| except_target_index.is_none() || Some(&p.card_id) != except)
        .map(|p| p.card_id.clone())
        .collect();
    let clean = without_answer(context);
    // Mordekaiser, Twice Slain — "kill all damaged enemy units here" (Warwick,
    // Hunter) is one kill of them all (R370.1.a.2); with his controller to
    // ask, it is made as one and asks first (`killBatch`).
    if let Effect::Kill { target_index: 0, controller_draws: None, controller_then: None, replacement_asked: None } = **inner {
        if death_question(state, &units, &IndexMap::default()).is_some() {
            return execute(state, &Effect::KillBatch { ids: units, picks: None, asking: None, mark_spell_kills: Some(True), first_offered: None }, &clean);
        }
    }
    // R372 — a step may stop to ask (`dealAfterReplacement`), and the rest waits.
    let said: Vec<EffectRunStepsSteps> =
        units.into_iter().map(|unit_id| EffectRunStepsSteps { effect: (**inner).clone(), context: with_targets(&clean, vec![unit_id]) }).collect();
    let mut run = run_steps(state, &said);
    // One instruction over all of them: units it exhausts are exhausted at
    // the same time (Seraphine, Inspiring), so they are one `exhausted`.
    run.events = exhausted_together(&run.events);
    run
}

/// `case "recycleFromTrash"`: TypeScript `engine/src/abilities.ts:11126-11142`.
pub fn op_recycle_from_trash(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RecycleFromTrash { count } = effect else { unreachable!() };
    let trash = &seat_ref(state, &context.controller).trash;
    if *count <= 0 || trash.is_empty() {
        return unchanged(state);
    }
    // R416 — as many as there are, up to the count; nothing to ask when
    // every card is going. Otherwise one pick at a time, like the returns.
    if trash.len() as i64 <= *count {
        return recycle_out_of_trash(state, &context.controller, trash);
    }
    paused(state, Vec::new(), context.controller, pick_one(trash.to_vec()), Effect::TakeTrashRecycled { count: *count }, context.clone())
}

/// `case "takeTrashRecycled"`: TypeScript `engine/src/abilities.ts:11143-11152`.
pub fn op_take_trash_recycled(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TakeTrashRecycled { count } = effect else { unreachable!() };
    let trash = &seat_ref(state, &context.controller).trash;
    let chosen: Vec<Str> = answers(context).iter().filter(|id| has(trash, id)).cloned().collect();
    let moved = recycle_out_of_trash(state, &context.controller, &chosen);
    // The rest of the count, asked afresh: the answer belonged to this pick.
    let mut next = execute(&moved.state, &Effect::RecycleFromTrash { count: *count - (chosen.len() as i64).max(1) }, &without_answer(context));
    let mut events = moved.events;
    events.append(&mut next.events);
    next.events = events;
    next
}

/// `case "raiseMightTo"`: TypeScript `engine/src/abilities.ts:11153-11164`.
pub fn op_raise_might_to(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RaiseMightTo { target_index, other_index, duration } = effect else { unreachable!() };
    let (Some(target_id), Some(other_id)) = (target_at(context, *target_index), target_at(context, *other_index)) else { return unchanged(state) };
    if target_id == other_id {
        return unchanged(state);
    }
    if !state.permanents.contains_key(target_id) || !state.permanents.contains_key(other_id) {
        return unchanged(state);
    }
    // "Increase … to": only ever upward, by the gap as it stands now
    // (R477.3.b snapshots it), so a weaker other unit changes nothing.
    let gap = might_of(state, other_id) - might_of(state, target_id);
    if gap <= 0 {
        return unchanged(state);
    }
    execute(state, &modify_might(gap, *duration, *target_index), context)
}

/// `case "takeExtraTurn"`: TypeScript `engine/src/abilities.ts:11165-11169`.
pub fn op_take_extra_turn(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    // R736/R738 — inserted directly after the current turn, so ahead of any
    // Additional Turn queued earlier (R738's second example).
    let mut next = state.clone();
    let mut turns = vec![context.controller];
    turns.extend(state.extra_turns.iter().flatten().copied());
    next.extra_turns = Some(turns);
    outcome(next, Vec::new())
}

/// The seated player a promise's last target names (`context.targets[context.targets.length - 1]`).
fn promised_player(state: &GameState, context: &EffectContext) -> Option<PlayerId> {
    let last = context.targets.last();
    if !is_seated(state, last.map(Str::as_str)) {
        return None;
    }
    last.and_then(|id| parse_player(id))
}

/// `case "promiseLook"`: TypeScript `engine/src/abilities.ts:11170-11188`.
pub fn op_promise_look(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PromiseLook { count } = effect else { unreachable!() };
    let Some(player) = promised_player(state, context) else { return unchanged(state) };
    let seen = js_take(&seat_ref(state, &player).main_deck, *count);
    if seen.is_empty() {
        return unchanged(state);
    }
    // Looked at, not revealed (R424.2.b): only that player is asked. The
    // card will be played for its Power cost, so R444.2.c lets its player
    // add the resources for it while choosing.
    paused(state, Vec::new(), player, pick_one_funded(seen.clone()), Effect::PromiseChosen { player, seen }, context.clone())
}

/// `case "promiseChosen"`: TypeScript `engine/src/abilities.ts:11189-11211`.
pub fn op_promise_chosen(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PromiseChosen { player, seen } = effect else { unreachable!() };
    let seat = seat_ref(state, player);
    let picked = answers(context).iter().find(|id| has(seen, id) && has(&seat.main_deck, id));
    let rest: Vec<Str> = seen.iter().filter(|id| Some(*id) != picked && has(&seat.main_deck, id)).cloned().collect();
    // R416.1 — the rest to the bottom, in the order they were seen.
    let main_deck: Vec<Str> = seat.main_deck.iter().filter(|id| Some(*id) != picked && !rest.contains(id)).cloned().chain(rest.iter().cloned()).collect();
    let mut events: Vec<GameEvent> = Vec::new();
    if let Some(picked) = picked {
        events.push(GameEvent::Banished { player_id: *player, card_id: picked.clone() });
    }
    events.extend(rest.iter().map(|card_id| GameEvent::CardRecycled { player_id: *player, card_id: card_id.clone() }));
    let mut next = state.clone();
    let mut new_seat = seat.clone();
    new_seat.main_deck = main_deck.into();
    if let Some(picked) = picked {
        new_seat.banished.push(picked.clone());
    }
    set_seat(&mut next, player, new_seat);
    if let Some(picked) = picked {
        let mut notes = state.banished_with.clone().unwrap_or_default();
        let mut noted = notes.get(&context.source_id).cloned().unwrap_or_default();
        noted.push(picked.clone());
        notes.insert(context.source_id.clone(), noted);
        next.banished_with = Some(notes);
    }
    outcome(next, events)
}

/// `case "promisePlay"`: TypeScript `engine/src/abilities.ts:11212-11246`.
pub fn op_promise_play(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Some(player) = promised_player(state, context) else { return unchanged(state) };
    let noted: Vec<Str> = state.banished_with.as_ref().and_then(|notes| notes.get(&context.source_id)).cloned().unwrap_or_default();
    let seat = seat_ref(state, &player);
    let Some(card_id) = noted.iter().find(|id| has(&seat.banished, id)) else { return unchanged(state) };
    let remaining: Vec<Str> = noted.iter().filter(|id| *id != card_id).cloned().collect();
    // `{ ...otherNotes, [sourceId]: remaining }`: rewritten notes go to the end of the record.
    let mut notes = state.banished_with.clone().unwrap_or_default();
    notes.shift_remove(&context.source_id);
    if !remaining.is_empty() {
        notes.insert(context.source_id.clone(), remaining);
    }
    let mut unnoted = state.clone();
    unnoted.banished_with = Some(notes);
    let card_type = state.cards.get(card_id).map(|card| card.r#type);
    if card_type == Some(CardType::Spell) {
        return execute(&unnoted, &Effect::PromiseCast { player, card_id: card_id.clone(), chosen: Vec::new(), mode: None }, context);
    }
    if card_type != Some(CardType::Unit) && card_type != Some(CardType::Gear) {
        return outcome(unnoted, Vec::new());
    }
    // R355.2 — a unit's player chooses where it goes: their base or a
    // battlefield they control. A gear goes to its player's base.
    let me: Str = player_key(&player).into();
    let mut places: Vec<Str> = vec![me.clone()];
    if card_type == Some(CardType::Unit) {
        places.extend(controlled_plays_for(&unnoted, &player, card_id, None).iter().map(|place| match place {
            Location::Battlefield { id } => id.clone(),
            Location::Base { .. } => me.clone(),
        }));
    }
    if places.len() == 1 {
        return execute(&unnoted, &Effect::PromisePlace { player, card_id: card_id.clone(), legal: places.clone() }, &with_answer(context, places));
    }
    paused(
        &unnoted,
        Vec::new(),
        player,
        pick_one_funded(places.clone()),
        Effect::PromisePlace { player, card_id: card_id.clone(), legal: places },
        without_answer(context),
    )
}

/// `case "promisePlace"`: TypeScript `engine/src/abilities.ts:11247-11271`.
pub fn op_promise_place(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PromisePlace { player, card_id, legal } = effect else { unreachable!() };
    let seat = seat_ref(state, player);
    let Some(named) = first_answer(context) else { return unchanged(state) };
    if !has(legal, named) || !has(&seat.banished, card_id) {
        return unchanged(state);
    }
    let Some(place) = location_named_by(state, named, player) else { return unchanged(state) };
    if let Some(ask) = ask_play_extra(state, context, effect, card_id, Some(player)) {
        return ask;
    }
    // R356.1.b.2 — Energy ignored, Power still paid. Through the trash-play
    // path, which prices it and enters the board; staged there first.
    let mut staged = state.clone();
    let mut new_seat = seat.clone();
    new_seat.banished.retain(|id| id != card_id);
    new_seat.trash.push(card_id.clone());
    set_seat(&mut staged, player, new_seat);
    let played = play_out_of_trash(
        &staged,
        player,
        card_id,
        &place,
        Some(&PlayOutOfTrashIgnore::Energy),
        Some(&PlayOutOfTrashFrom::Trash),
        None,
        Some(extra_chosen(context, card_id)),
    );
    // Unpaid, it is not played and stays banished (mechanic-survey.md).
    if played.events.iter().any(|e| matches!(e, GameEvent::AbilityDeclined { .. })) {
        return outcome(state.clone(), played.events);
    }
    played
}

/// `case "promiseCast"`: TypeScript `engine/src/abilities.ts:11272-11368`.
pub fn op_promise_cast(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PromiseCast { player, card_id, chosen: chosen_so_far, mode } = effect else { unreachable!() };
    let seat = seat_ref(state, player);
    if !has(&seat.banished, card_id) {
        return unchanged(state);
    }
    let ability = state.cards.get(card_id).and_then(|card| card.abilities.iter().find(|each| matches!(each, Ability::Activated { .. })));
    let Some(Ability::Activated { banish_this, effect: ability_effect, modes, targeting, .. }) = ability else { return unchanged(state) };
    let clean = without_answer(context);
    // R820.2 — "Choose one": the mode is the first of the choices made as
    // the card is played, by the player playing it.
    let mode_count = modes.as_ref().map_or(0, Vec::len);
    if mode_count > 1 && mode.is_none() {
        let labels: Vec<Str> = (0..mode_count).map(|index| Str::from(format!("Mode {}", index + 1))).collect();
        let answer = first_answer(context).map_or("", Str::as_str);
        if let Some(picked) = labels.iter().position(|label| label == answer) {
            return execute(state, &Effect::PromiseCast { player: *player, card_id: card_id.clone(), chosen: chosen_so_far.clone(), mode: Some(picked as i64) }, &clean);
        }
        return paused(state, Vec::new(), *player, choose_one(labels), effect.clone(), clean);
    }
    let mode_index = mode.unwrap_or(0);
    let arm = mode_of(&ModeOfAbility { effect: (**ability_effect).clone(), targeting: targeting.clone(), modes: modes.clone() }, Some(mode_index));
    let filters: Vec<TargetFilter> = arm.targeting.map(|t| t.filters).unwrap_or_default();
    // The answer that named the mode is not a target.
    let mut chosen: Vec<Str> = chosen_so_far.clone();
    chosen.extend(answers(context).iter().cloned());
    let declined = || outcome(state.clone(), vec![GameEvent::AbilityDeclined { player_id: *player, card_id: card_id.clone() }]);
    // R355.5 — its choices, one filter at a time, made by the player playing it.
    if let Some(filter) = filters.get(chosen.len()) {
        let legal = legal_targets(state, player, filter, Some(card_id), None, None, None, Some(&chosen));
        // R355.8 — with no valid choice for what it asks, it can't be played.
        if legal.is_empty() {
            return declined();
        }
        if legal.len() == 1 {
            let mut next = chosen;
            next.push(legal[0].clone());
            return execute(state, &Effect::PromiseCast { player: *player, card_id: card_id.clone(), chosen: next, mode: *mode }, &clean);
        }
        // R444.2.c — the Power cost is paid next, so it may be funded here.
        return paused(state, Vec::new(), *player, pick_one_funded(legal), Effect::PromiseCast { player: *player, card_id: card_id.clone(), chosen, mode: *mode }, clean);
    }
    // R356.1.b.2 — "ignoring Energy costs. (They must still pay Power
    // costs.)" R809.1.d — Deflect prices the targets, so they are part of it.
    let targets: Vec<Str> = chosen
        .iter()
        .enumerate()
        .filter(|(index, id)| *id != NO_TARGET && filters.get(*index).map(|f| f.r#type) != Some(TargetFilterType::SpellOnChain))
        .map(|(_, id)| id.clone())
        .collect();
    let cost = total_cost_of(
        state,
        player,
        card_id,
        Some(&CostOptions { waive_energy: Some(true), played_from: Some(PlaySource::Banished), targets: Some(targets), ..no_cost_options() }),
    );
    let Some(pool) = spend(&seat.rune_pool, &cost, &spell_purpose(state)) else {
        // Unpaid, it is not played and stays banished (mechanic-survey.md).
        return declined();
    };
    // R354 — played: out of banishment and onto the chain, where it waits its
    // turn to resolve like any spell. R738's second example: the player who
    // plays later has their Time Warp resolve first. R337.4 — the newest
    // item's controller receives priority once this resolution is done.
    let mut next = state.clone();
    let mut new_seat = seat.clone();
    new_seat.rune_pool = pool;
    new_seat.banished.retain(|id| id != card_id);
    set_seat(&mut next, player, new_seat);
    next.chain.push(ChainItem::Spell {
        card_id: card_id.clone(),
        controller: *player,
        targets: chosen,
        paid_additional_cost: None,
        paid_with: None,
        repeats: None,
        paid_x: None,
        modes: if mode_count > 0 { Some(vec![mode_index]) } else { None },
        // Time Warp — "Banish this" (R829.1.b.1's shape, as `playSpell` sets it).
        banish_on_leave: banish_this.as_ref().map(|_| True),
        recycle_on_leave: None,
        played_from: Some(PlaySource::Banished),
        spent_energy: Some(cost.energy),
        hidden_at: None,
        hidden_free: None,
        shown_off: None,
    });
    next.priority = Some(*player);
    next.priority_passes = 0;
    let mut played = played_by(state, player);
    played.push(card_id.clone());
    next.played_this_turn.insert(player_key(player).into(), played);
    let spent_energy = cost.energy;
    let events = vec![
        GameEvent::CostPaid { player_id: *player, card_id: card_id.clone(), cost, for_ability: None },
        GameEvent::SpellPlayed { player_id: *player, card_id: card_id.clone(), from: Some(PlaySource::Banished), spent_energy: Some(spent_energy) },
    ];
    outcome(next, events)
}

/// `case "readySelf"`: TypeScript `engine/src/abilities.ts:11369-11380`.
pub fn op_ready_self(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    // Any legend, one Neeko added included (R107.4.d.1).
    if legend_seat(state, Some(&context.source_id)).is_some() {
        if !legend_exhausted(state, &context.source_id) {
            return unchanged(state);
        }
        return outcome(
            with_legend_status(state, &context.source_id, &WithLegendStatusStatus { exhausted: Some(false), empowered: None }),
            vec![GameEvent::ObjectReadied { player_id: context.controller, card_id: context.source_id.clone() }],
        );
    }
    execute(state, &Effect::Ready { target_index: 0 }, &with_targets(context, vec![context.source_id.clone()]))
}

/// `case "payLegendCost"`: TypeScript `engine/src/abilities.ts:11381-11403`.
pub fn op_pay_legend_cost(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PayLegendCost { cost } = effect else { unreachable!() };
    let seat = seat_ref(state, &context.controller);
    let purpose = PaymentPurpose::ActivateAbility { source_type: Some(CardType::Legend), in_showdown: in_showdown(state) };
    let Some(remaining) = spend(&seat.rune_pool, cost, &purpose) else { return unchanged(state) };
    let mut paid = state.clone();
    let mut new_seat = seat.clone();
    new_seat.rune_pool = remaining;
    set_seat(&mut paid, &context.controller, new_seat);
    // The legend whose replacement this is exhausts, which an added one
    // (R107.4.d.1) keeps on itself.
    outcome(
        with_legend_status(&paid, &context.source_id, &WithLegendStatusStatus { exhausted: Some(true), empowered: None }),
        vec![
            GameEvent::CostPaid { player_id: context.controller, card_id: context.source_id.clone(), cost: cost.clone(), for_ability: None },
            GameEvent::ObjectExhausted { player_id: context.controller, card_id: context.source_id.clone() },
        ],
    )
}

/// `case "killToGiveMight"`: TypeScript `engine/src/abilities.ts:11404-11431`.
pub fn op_kill_to_give_might(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillToGiveMight { kill_index, target_index, duration, replacement_asked } = effect else { unreachable!() };
    let Some(kill_id) = target_at(context, *kill_index) else { return unchanged(state) };
    if !state.permanents.contains_key(kill_id) {
        return unchanged(state);
    }
    let might = might_of(state, kill_id);
    // Mordekaiser, Twice Slain — his controller is asked here rather than by
    // the `kill` below, whose pause would leave the +[M] behind.
    if replacement_asked.is_none() {
        if let Some(asked) = death_question(state, std::slice::from_ref(kill_id), &IndexMap::default()) {
            return EffectOutcome {
                state: state.clone(),
                events: Vec::new(),
                pause: Some(EffectPause {
                    decision: asked.decision,
                    resume: Effect::KillToGiveMight { kill_index: *kill_index, target_index: *target_index, duration: *duration, replacement_asked: Some(True) },
                    context: context.clone(),
                }),
            };
        }
    }
    let killed = execute(
        state,
        &Effect::Kill { target_index: *kill_index, controller_draws: None, controller_then: None, replacement_asked: replacement_asked.as_ref().map(|_| True) },
        context,
    );
    // R359.3.e.14.b: not killed (its death was replaced), so nothing is given.
    if killed.state.permanents.contains_key(kill_id) {
        return killed;
    }
    let after_kill = if replacement_asked.is_some() { without_answer(context) } else { context.clone() };
    let mut given = execute(&killed.state, &modify_might(might, *duration, *target_index), &after_kill);
    let mut events = killed.events;
    events.append(&mut given.events);
    given.events = events;
    given
}

/// `case "removeBuff"`: TypeScript `engine/src/abilities.ts:11432-11449`.
pub fn op_remove_buff(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RemoveBuff { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };
    if permanent.buffed.is_none() {
        return unchanged(state);
    }
    let mut changed = permanent.clone();
    if permanent.extra_buffs.unwrap_or(0) > 0 {
        changed.extra_buffs = permanent.extra_buffs.map(|n| n - 1);
    } else {
        changed.buffed = None;
    }
    let mut next = state.clone();
    next.permanents.insert(target_id.clone(), changed);
    // Fae Dragon — "When you spend a buff": The Boss's "spend its buff" is one.
    outcome(next, vec![GameEvent::BuffSpent { player_id: context.controller, card_id: target_id.clone() }])
}

/// `case "attachGear"`: TypeScript `engine/src/abilities.ts:11450-11459`.
pub fn op_attach_gear(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AttachGear { gear_index, unit_index } = effect else { unreachable!() };
    let (Some(gear_id), Some(unit_id)) = (target_at(context, *gear_index), target_at(context, *unit_index)) else { return unchanged(state) };
    let clean = without_answer(context);
    let mut asked = clean.clone();
    asked.source_id = gear_id.clone();
    asked.targets = vec![unit_id.clone()];
    let mut attached = execute(state, &Effect::AttachSelf { target_index: 0 }, &asked);
    // Shady Spectacles asks for its copy as it attaches; the answer comes back under this effect's own context.
    if let Some(pause) = &mut attached.pause {
        pause.context = clean;
    }
    attached
}

/// `case "eachOpponentChooses"` / `case "opponentChose"`: TypeScript `engine/src/abilities.ts:11460-11491`.
pub fn op_each_opponent_chooses(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let (options, mut queue): (Vec<EffectOpponentChoseOptions>, Vec<PlayerId>) = match effect {
        Effect::EachOpponentChooses { options } => (
            options.iter().map(|o| EffectOpponentChoseOptions { name: o.name.clone(), effect: o.effect.clone() }).collect(),
            opponents_of(state, &context.controller),
        ),
        Effect::OpponentChose { options, chooser, rest } => {
            let picked = first_answer(context).and_then(|answer| options.iter().find(|o| o.name == *answer));
            if let Some(picked) = picked {
                let clean = without_answer(context);
                let chosen = with_targets(&clean, vec![player_key(chooser).into()]);
                let step = execute(&current, &picked.effect, &chosen);
                current = step.state;
                events.extend(step.events);
                // R372 — the option stopped to ask. Its question comes first, and the
                // next opponent's after it, in a context with this answer gone.
                if let Some(mut pause) = step.pause {
                    if !rest.is_empty() {
                        let next = Effect::OpponentChose { options: options.clone(), chooser: *chooser, rest: rest.clone() };
                        pause.resume = Effect::Seq {
                            steps: vec![pause.resume, Effect::RunSteps { steps: vec![EffectRunStepsSteps { effect: next, context: clean }] }],
                        };
                    }
                    return EffectOutcome { state: current, events, pause: Some(pause) };
                }
            }
            (options.clone(), rest.clone())
        }
        _ => unreachable!(),
    };
    if queue.is_empty() {
        return outcome(current, events);
    }
    let next = queue.remove(0);
    let names: Vec<Str> = options.iter().map(|o| o.name.clone()).collect();
    paused(
        &current,
        events,
        next,
        choose_one(names),
        Effect::OpponentChose { options, chooser: next, rest: queue },
        context.clone(),
    )
}

/// `case "buffBonus"`: TypeScript `engine/src/abilities.ts:11492-11508`.
pub fn op_buff_bonus(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BuffBonus { amount, duration } = effect else { unreachable!() };
    let controller = player_key(&context.controller);
    let mut next = state.clone();
    push_modifier(
        &mut next,
        format!("buffBonus-{}-{}", state.modifiers.len(), controller).into(),
        controller.into(),
        Modification::BuffBonus { layer: ModificationGrantKeywordLayer::Ability, amount: *amount },
        *duration,
    );
    outcome(next, Vec::new())
}

/// `case "onSource"`: TypeScript `engine/src/abilities.ts:11509-11515`.
pub fn op_on_source(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::OnSource { effect: inner } = effect else { unreachable!() };
    let mut result = execute(state, inner, &with_targets(context, vec![context.source_id.clone()]));
    if let Some(pause) = &mut result.pause {
        let resume = pause.resume.clone();
        pause.resume = Effect::OnSource { effect: Box::new(resume) };
    }
    result
}

/// `case "detachNamedFromSource"`: TypeScript `engine/src/abilities.ts:11516-11526`.
pub fn op_detach_named_from_source(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DetachNamedFromSource { name } = effect else { unreachable!() };
    // R718.3 — the Equipment's text speaks for its unit, so "this" is found
    // among what is attached to the source rather than being the source.
    let gear = state
        .permanents
        .values()
        .find(|p| p.attached_to.as_ref() == Some(&context.source_id) && state.cards.get(&p.card_id).is_some_and(|card| card.name == *name));
    let Some(gear) = gear else { return unchanged(state) };
    execute(state, &Effect::Detach { target_index: 0 }, &with_targets(&without_answer(context), vec![gear.card_id.clone()]))
}

/// `case "payXEnergyAddPower"`: TypeScript `engine/src/abilities.ts:11527-11543`.
pub fn op_pay_xenergy_add_power(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let most = energy_payable(state, context);
    if most == 0 {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        choose_one((0..most + 1).map(|i| Str::from(i.to_string())).collect()),
        Effect::TakeXEnergyAddPower { most },
        context.clone(),
    )
}

/// `case "takeXEnergyAddPower"`: TypeScript `engine/src/abilities.ts:11544-11569`.
pub fn op_take_xenergy_add_power(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    // `Number((context.answer ?? [])[0] ?? 0)`.
    let x = first_answer(context).map_or(0.0, |answer| js_number(answer));
    if !x.is_finite() || x.fract() != 0.0 || x <= 0.0 || x > energy_payable(state, context) as f64 {
        return unchanged(state);
    }
    let x = x as i64;
    let mut seat = seat_ref(state, &context.controller).clone();
    let purpose = purpose_of_source(state, context);
    // The pool first, then ready runes exhausted for the rest (R164.2).
    let mut from_pool = x.min(pool_energy_payable(&seat.rune_pool, &purpose));
    let pool = match spend(&seat.rune_pool, &Cost { energy: from_pool, power: IndexMap::default(), any_power: 0 }, &purpose) {
        Some(pool) => pool,
        None => {
            from_pool = 0;
            seat.rune_pool.clone()
        }
    };
    let ready: Vec<Str> = seat
        .runes
        .iter()
        .filter(|id| state.runes.get(*id).is_some_and(|rune| !rune.exhausted))
        .take((x - from_pool) as usize)
        .cloned()
        .collect();
    let mut next = state.clone();
    for id in &ready {
        let rune = next.runes.get_mut(id).expect("a ready rune is in the record");
        rune.exhausted = true;
    }
    seat.rune_pool = add_universal_power(&pool, x, None);
    set_seat(&mut next, &context.controller, seat);
    let mut events: Vec<GameEvent> = ready.into_iter().map(|card_id| GameEvent::ObjectExhausted { player_id: context.controller, card_id }).collect();
    events.push(GameEvent::CostPaid {
        player_id: context.controller,
        card_id: context.source_id.clone(),
        cost: Cost { energy: x, power: IndexMap::default(), any_power: 0 },
        for_ability: None,
    });
    events.push(GameEvent::PowerAdded { player_id: context.controller, domain: GameEventPowerAddedDomain::Any, amount: x });
    outcome(next, events)
}

/// `case "playUnitFromHandTo"`: TypeScript `engine/src/abilities.ts:11570-11588`.
pub fn op_play_unit_from_hand_to(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlayUnitFromHandTo { reduce_energy } = effect else { unreachable!() };
    let legal: Vec<Str> = seat_ref(state, &context.controller)
        .hand
        .iter()
        .filter(|card_id| has_type(state, card_id, CardType::Unit) && !controlled_plays_for(state, &context.controller, card_id, context.hidden_at.as_deref()).is_empty())
        .cloned()
        .collect();
    // R419.3.c — nothing eligible, nothing happens.
    if legal.is_empty() {
        return unchanged(state);
    }
    // "You may": declining is an answer, and R444.2.c lets the player add
    // the resources the payment will need while deciding.
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one_funded(or_none(&legal)),
        Effect::TakeHandPlay { legal, reduce_energy: *reduce_energy },
        context.clone(),
    )
}

/// `case "takeHandPlay"`: TypeScript `engine/src/abilities.ts:11589-11609`.
pub fn op_take_hand_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TakeHandPlay { legal, reduce_energy } = effect else { unreachable!() };
    let clean = without_answer(context);
    let Some(card_id) = first_answer(context) else { return unchanged(state) };
    if !has(legal, card_id) || !has(&seat_ref(state, &context.controller).hand, card_id) {
        return unchanged(state);
    }
    let places = controlled_plays_for(state, &context.controller, card_id, context.hidden_at.as_deref());
    if places.is_empty() {
        return unchanged(state);
    }
    if places.len() == 1 {
        return offer_hand_play(state, &clean, card_id, &places[0], *reduce_energy);
    }
    let named: Vec<Str> = places
        .iter()
        .map(|place| match place {
            Location::Battlefield { id } => id.clone(),
            Location::Base { .. } => player_key(&context.controller).into(),
        })
        .collect();
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one_funded(named.clone()),
        Effect::PlaceHandPlay { card_id: card_id.clone(), legal: named, reduce_energy: *reduce_energy },
        clean,
    )
}

/// `case "placeHandPlay"`: TypeScript `engine/src/abilities.ts:11610-11619`.
pub fn op_place_hand_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlaceHandPlay { card_id, legal, reduce_energy } = effect else { unreachable!() };
    let Some(named) = first_answer(context) else { return unchanged(state) };
    if !has(legal, named) {
        return unchanged(state);
    }
    if !has(&seat_ref(state, &context.controller).hand, card_id) {
        return unchanged(state);
    }
    let Some(place) = location_named_by(state, named, &context.controller) else { return unchanged(state) };
    offer_hand_play(state, &without_answer(context), card_id, &place, *reduce_energy)
}

/// `case "payHandPlayExtra"`: TypeScript `engine/src/abilities.ts:11620-11631`.
pub fn op_pay_hand_play_extra(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PayHandPlayExtra { card_id, battlefield_id, reduce_energy } = effect else { unreachable!() };
    if !has(&seat_ref(state, &context.controller).hand, card_id) {
        return unchanged(state);
    }
    let place = Location::Battlefield { id: battlefield_id.clone() };
    if first_answer(context).is_some_and(|answer| answer == "pay") {
        let paid = play_out_of_hand(state, &context.controller, card_id, &place, *reduce_energy, Some(true));
        // R356.2.b.1 — a cost that can't be paid was never an option: the
        // unit is played without it.
        if paid.state.permanents.contains_key(card_id) {
            return paid;
        }
    }
    play_out_of_hand(state, &context.controller, card_id, &place, *reduce_energy, None)
}

/// `case "playExtraAnswered"`: TypeScript `engine/src/abilities.ts:11632-11641`.
pub fn op_play_extra_answered(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlayExtraAnswered { card_id, then, answer } = effect else { unreachable!() };
    let pay = first_answer(context).is_some_and(|given| given == "pay");
    let mut next = without_answer(context);
    if let Some(answer) = answer {
        next.answer = Some(answer.clone());
    }
    let mut extras = context.play_extras.clone().unwrap_or_default();
    extras.insert(card_id.clone(), pay);
    next.play_extras = Some(extras);
    execute(state, then, &next)
}

/// `case "lendKeywordsAndMight"`: TypeScript `engine/src/abilities.ts:11642-11669`.
pub fn op_lend_keywords_and_might(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::LendKeywordsAndMight { target_index, duration } = effect else { unreachable!() };
    // Read off the source as it is now; gone, it has nothing to give.
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) || !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    let mine = chars(state, &context.source_id);
    let on_target = with_targets(context, vec![target_id.clone()]);
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for keyword in &mine.keywords {
        let value = match keyword {
            Keyword::Assault => Some(mine.assault),
            Keyword::Shield => Some(mine.shield),
            Keyword::Deflect => Some(mine.deflect),
            Keyword::Hunt => Some(mine.hunt),
            Keyword::Disarm => Some(mine.disarm),
            _ => None,
        };
        let granted = execute(
            &current,
            &Effect::GrantKeywordFor { keyword: *keyword, value, duration: *duration, target_index: 0, equal_to_might: None, double: None },
            &on_target,
        );
        current = granted.state;
        events.extend(granted.events);
    }
    let pumped = execute(&current, &modify_might(might_of(state, &context.source_id), *duration, 0), &on_target);
    events.extend(pumped.events);
    outcome(pumped.state, events)
}

/// `case "stealGear"`: TypeScript `engine/src/abilities.ts:11670-11708`.
pub fn op_steal_gear(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::StealGear { target_index } = effect else { unreachable!() };
    // "Until I leave the board" has already come if I am gone, so nothing
    // is taken (R107.1.c would only send it straight back).
    let Some(gear_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(gear) = state.permanents.get(gear_id) else { return unchanged(state) };
    if !has_type(state, gear_id, CardType::Gear) || !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    let mut events: Vec<GameEvent> = Vec::new();
    if let Some(host) = &gear.attached_to {
        // R477.1.a — who has it as it comes off, before this take.
        events.push(GameEvent::Detached { player_id: controller_of(state, gear_id), card_id: gear_id.clone(), from_card_id: host.clone() });
    }
    events.push(GameEvent::ControlTaken { player_id: context.controller, card_id: gear_id.clone(), duration: Duration::Permanent });
    // R107.1.c — a permanent resides in its controller's base, which is
    // where "move … to your base" puts it.
    let mut moved = state.clone();
    let mut loose = gear.clone();
    loose.attached_to = None;
    loose.location = Location::Base { player: context.controller };
    moved.permanents.insert(gear_id.clone(), loose);
    moved.modifiers.push(Modifier {
        id: format!("control-{}-{}", state.modifiers.len(), gear_id).into(),
        target_id: gear_id.clone(),
        modification: Modification::SetController { layer: ModificationSetMightLayer::Trait, player: context.controller },
        duration: Duration::Permanent,
        until_leaves: Some(context.source_id.clone()),
        until_ending_phase_of: None,
    });
    if !chars(&moved, gear_id).tags.iter().any(|tag| tag == "Equipment") {
        return outcome(moved, events);
    }
    let clean = without_answer(context);
    let mut asked = clean.clone();
    asked.source_id = gear_id.clone();
    asked.targets = vec![context.source_id.clone()];
    let attached = execute(&moved, &Effect::AttachSelf { target_index: 0 }, &asked);
    events.extend(attached.events);
    EffectOutcome {
        state: attached.state,
        events,
        // Shady Spectacles asks for its copy as it attaches; the answer comes back under this effect's own context.
        pause: attached.pause.map(|mut pause| {
            pause.context = clean;
            pause
        }),
    }
}

/// `case "detachOneFrom"`: TypeScript `engine/src/abilities.ts:11709-11728`.
pub fn op_detach_one_from(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DetachOneFrom { target_index } = effect else { unreachable!() };
    let Some(unit_id) = target_at(context, *target_index) else { return unchanged(state) };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| p.attached_to.as_ref() == Some(unit_id) && chars(state, &p.card_id).tags.iter().any(|tag| tag == "Equipment"))
        .map(|p| p.card_id.clone())
        .collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    let clean = without_answer(context);
    if legal.len() == 1 {
        return execute(state, &Effect::Detach { target_index: 0 }, &with_targets(&clean, legal));
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one(legal.clone()),
        Effect::OnPicked { legal, then: Box::new(Effect::Detach { target_index: 0 }) },
        clean,
    )
}

/// `case "dancingGrenade"`: TypeScript `engine/src/abilities.ts:11729-11757`.
pub fn op_dancing_grenade(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DancingGrenade { amount, target_index, again } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }
    // "Its controller" — read before the damage, which may kill it.
    let unit_controller = controller_of(state, target_id);
    let hits = state.triggered_this_turn.get(grenade_tally(context).as_str()).copied().unwrap_or(0);
    let total = *amount + if again.is_some() { hits } else { 0 };
    let dealt = execute(state, &deal_damage(total, *target_index), context);
    grenade_hit(dealt, context, target_id, *amount, unit_controller)
}

/// `case "grenadeDealt"`: a deal of Dancing Grenade's that stopped to ask (R372).
pub fn op_grenade_dealt(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrenadeDealt { resumed, target_id, amount, player } = effect else { unreachable!() };
    grenade_hit(execute(state, resumed, context), &without_answer(context), target_id, *amount, *player)
}

/// "…for each time this spell has dealt damage this turn", kept on the turn's
/// own tally so it lapses with the turn (R317.2.c).
fn grenade_tally(context: &EffectContext) -> String {
    format!("grenadeHits:{}", context.source_id)
}

/// Dancing Grenade, after its deal: the hit is counted, and the replay offered
/// to the unit's controller. A deal that stopped to ask (R372) has done neither
/// yet: replacements may still bring it to 0, which R438.4 says was never dealt.
fn grenade_hit(dealt: EffectOutcome, context: &EffectContext, target_id: &str, amount: i64, player: PlayerId) -> EffectOutcome {
    if let Some(mut pause) = dealt.pause {
        pause.resume = Effect::GrenadeDealt { resumed: Box::new(pause.resume), target_id: target_id.into(), amount, player };
        return EffectOutcome { state: dealt.state, events: dealt.events, pause: Some(pause) };
    }
    let tally = grenade_tally(context);
    let hit = dealt.events.iter().any(|e| matches!(e, GameEvent::DamageDealt { card_id, amount, .. } if card_id == target_id && *amount > 0));
    let mut tallied = dealt.state;
    if hit {
        let hits = tallied.triggered_this_turn.get(tally.as_str()).copied().unwrap_or(0);
        tallied.triggered_this_turn.insert(tally.into(), hits + 1);
    }
    let mut offered = execute(&tallied, &Effect::GrenadeAgain { amount, player, legal: Vec::new() }, context);
    let mut events = dealt.events;
    events.append(&mut offered.events);
    offered.events = events;
    offered
}

/// `case "grenadeAgain"`: TypeScript `engine/src/abilities.ts:11758-11821`.
pub fn op_grenade_again(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrenadeAgain { amount, player, legal } = effect else { unreachable!() };
    let any_one = Cost { energy: 0, power: IndexMap::default(), any_power: 1 };
    let Some(seat) = state.players.get(player_key(player)) else { return unchanged(state) };
    // The offer: R419.3 — a card played as part of a resolution. Asked of
    // the unit's controller, who names the unit the replay will hit, or
    // declines. R444.2.c lets them Add resources to pay for it as they answer.
    if legal.is_empty() {
        let can_pay = spend(&seat.rune_pool, &any_one, &spell_purpose(state)).is_some() || !seat.runes.is_empty();
        // A player who can't play this spell (Brynhir Thundersong, Lilting
        // Lullaby, Fallen Feline) is not offered the replay.
        let offered: Vec<Str> = if can_pay && !cannot_play(state, player, &context.source_id, None) {
            let filter: TargetFilter = serde_json::from_value(json!({ "type": "unit" })).expect("the filter parses");
            legal_targets(state, player, &filter, Some(&context.source_id), None, None, None, None)
        } else {
            Vec::new()
        };
        if offered.is_empty() {
            return unchanged(state);
        }
        return paused(
            state,
            Vec::new(),
            *player,
            pick_one_funded(or_none(&offered)),
            Effect::GrenadeAgain { amount: *amount, player: *player, legal: offered },
            context.clone(),
        );
    }
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(legal, picked) || !state.permanents.contains_key(picked) {
        return unchanged(state);
    }
    // R809.1.c — the replay chooses its unit, so a Deflecting unit an
    // opponent of the replaying player controls adds its [A] to the price.
    let deflect = if controller_of(state, picked) == *player { 0 } else { chars(state, picked).deflect };
    let price = Cost { energy: 0, power: IndexMap::default(), any_power: 1 + deflect };
    let Some(remaining) = spend(&seat.rune_pool, &price, &spell_purpose(state)) else { return unchanged(state) };
    let mut paid = state.clone();
    let mut new_seat = seat.clone();
    new_seat.rune_pool = remaining;
    set_seat(&mut paid, player, new_seat);
    // R812.1.c — the replay is a card this player has played this turn.
    let mut played = played_by(state, player);
    played.push(context.source_id.clone());
    paid.played_this_turn.insert(player_key(player).into(), played);
    let mut replay = without_answer(context);
    replay.controller = *player;
    replay.targets = vec![picked.clone()];
    let mut again = execute(&paid, &Effect::DancingGrenade { amount: *amount, target_index: 0, again: Some(True) }, &replay);
    let spent_energy = price.energy;
    let mut events = vec![
        GameEvent::CostPaid { player_id: *player, card_id: context.source_id.clone(), cost: price, for_ability: None },
        GameEvent::SpellPlayed { player_id: *player, card_id: context.source_id.clone(), from: None, spent_energy: Some(spent_energy) },
    ];
    events.append(&mut again.events);
    // Dancing Grenade replays as it resolves: played and resolved at once.
    events.push(GameEvent::SpellCompleted { player_id: *player, card_id: context.source_id.clone(), from: None, spent_energy: Some(spent_energy) });
    again.events = events;
    again
}

/// `case "seq"`: TypeScript `engine/src/abilities.ts:11822-11853`.
pub fn op_seq(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Seq { steps } = effect else { unreachable!() };
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();

    for (index, step) in steps.iter().enumerate() {
        let step_outcome = execute(&current, step, context);
        current = step_outcome.state;
        events.extend(step_outcome.events);

        // A step that stopped to ask takes the rest of the sequence with it,
        // or the steps after it would run before the answer arrived — which is
        // how "look at the top 3, keep 1" used to draw a card that was still
        // among the three on offer.
        if let Some(mut pause) = step_outcome.pause {
            let rest = &steps[index + 1..];
            if !rest.is_empty() {
                let mut remaining = Vec::with_capacity(rest.len() + 1);
                remaining.push(pause.resume);
                remaining.extend(rest.iter().cloned());
                pause.resume = Effect::Seq { steps: remaining };
            }
            return EffectOutcome { state: current, events, pause: Some(pause) };
        }
    }

    outcome(current, events)
}

/// `case "putFromHandOnDeck"`: TypeScript `engine/src/abilities.ts:11854-11867`.
pub fn op_put_from_hand_on_deck(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let hand = &seat_ref(state, &context.controller).hand;
    if hand.is_empty() {
        return unchanged(state);
    }
    paused(state, Vec::new(), context.controller, pick_one(hand.to_vec()), Effect::PutChosenOnDeck { legal: hand.to_vec() }, context.clone())
}

/// `case "putChosenOnDeck"`: TypeScript `engine/src/abilities.ts:11868-11883`.
pub fn op_put_chosen_on_deck(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PutChosenOnDeck { legal } = effect else { unreachable!() };
    let Some(picked) = first_answer(context) else { return unchanged(state) };
    if !has(legal, picked) {
        return unchanged(state);
    }
    if !has(&seat_ref(state, &context.controller).hand, picked) {
        return unchanged(state);
    }
    paused(
        state,
        Vec::new(),
        context.controller,
        choose_one(vec!["top".into(), "bottom".into()]),
        Effect::PlaceOnDeck { card_id: picked.clone() },
        without_answer(context),
    )
}

/// `case "placeOnDeck"`: TypeScript `engine/src/abilities.ts:11884-11897`.
pub fn op_place_on_deck(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PlaceOnDeck { card_id } = effect else { unreachable!() };
    let player = seat_ref(state, &context.controller);
    if !has(&player.hand, card_id) {
        return unchanged(state);
    }
    let bottom = first_answer(context).is_some_and(|answer| answer == "bottom");
    let mut seat = player.clone();
    seat.hand.retain(|id| id != card_id);
    // Index 0 is the top of the Main Deck. The bottom is R416.1's recycle
    // destination, but the card says "put", so it is not a recycle.
    if bottom {
        seat.main_deck.push(card_id.clone());
    } else {
        seat.main_deck.insert(0, card_id.clone());
    }
    let mut next = state.clone();
    set_seat(&mut next, &context.controller, seat);
    outcome(next, Vec::new())
}

/// `case "moveFriendlyTokensHere"`: TypeScript `engine/src/abilities.ts:11898-11922`.
pub fn op_move_friendly_tokens_here(state: &GameState, _effect: &Effect, context: &EffectContext) -> EffectOutcome {
    // Vendetta FAQ (2026-08-14) — Azir, Sovereign's "this battlefield" is where
    // he stands as this resolves: nothing is read off his attack trigger, and
    // if he is not at a battlefield the instruction is ignored.
    let here = state.permanents.get(&context.source_id).map(|p| &p.location);
    let Some(here @ Location::Battlefield { id: here_id }) = here else { return unchanged(state) };
    let legal: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            is_unit(state, &p.card_id)
                && state.cards.get(&p.card_id).is_some_and(|card| card.is_token.is_some())
                && controller_of(state, &p.card_id) == context.controller
                && !same_location(&p.location, here)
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
        DecisionPrompt::ChooseUnitsWithin { legal: legal.clone(), max_might: MAX_SAFE_INTEGER },
        Effect::MoveChosenTo { legal, battlefield_id: here_id.clone() },
        context.clone(),
    )
}

/// `case "mayPayThen"`: TypeScript `engine/src/abilities.ts:11923-11944`.
/// R420.4.a — the act of playing the spell is complete: its resolution has
/// finished, every question it asked included.
///
/// TypeScript: `engine/src/abilities.ts` (`case "spellCompleted"`).
pub fn op_spell_completed(state: &GameState, effect: &Effect, _context: &EffectContext) -> EffectOutcome {
    let Effect::SpellCompleted { player, card_id, from, spent_energy } = effect else { unreachable!() };
    outcome(state.clone(), vec![GameEvent::SpellCompleted { player_id: *player, card_id: card_id.clone(), from: *from, spent_energy: *spent_energy }])
}

/// Riven, Broken Blade — "Spend my buff to ..." that is not the first part of the
/// ability's effect: paid as it resolves (R383.3.b; Radiance FAQ, 2026-10-26, item 8).
///
/// TypeScript: `engine/src/abilities.ts` (`case "spendOwnBuffThen"`).
pub fn op_spend_own_buff_then(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SpendOwnBuffThen { then } = effect else { unreachable!() };
    if state.permanents.get(&context.source_id).and_then(|p| p.buffed).is_none() {
        return unchanged(state);
    }
    let mut on_source = context.clone();
    on_source.targets = vec![context.source_id.clone()];
    let spent = execute(state, &Effect::RemoveBuff { target_index: 0 }, &on_source);
    let rest = execute(&spent.state, then, context);
    let mut events = spent.events;
    events.extend(rest.events);
    EffectOutcome { state: rest.state, events, pause: rest.pause }
}

pub fn op_may_pay_then(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MayPayThen { cost, then, on_newest_token } = effect else { unreachable!() };
    let newest = if on_newest_token.is_some() {
        let suffix = format!("-{}", state.tokens_created - 1);
        state.permanents.keys().find(|id| state.cards.get(*id).is_some_and(|card| card.is_token.is_some()) && id.ends_with(&suffix))
    } else {
        None
    };
    if on_newest_token.is_some() && newest.is_none() {
        return unchanged(state);
    }
    let targets = match newest {
        Some(newest) => vec![newest.clone()],
        None => context.targets.clone(),
    };
    // Answered with the source to pay, or with nothing to decline.
    paused(
        state,
        Vec::new(),
        context.controller,
        pick_one_funded(vec![context.source_id.clone(), NO_TARGET.into()]),
        Effect::PaidThen { cost: cost.clone(), then: then.clone(), targets },
        context.clone(),
    )
}

/// `case "paidThen"`: TypeScript `engine/src/abilities.ts:11945-11965`.
pub fn op_paid_then(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::PaidThen { cost, then, targets } = effect else { unreachable!() };
    if first_answer(context) != Some(&context.source_id) {
        return unchanged(state);
    }
    let player = seat_ref(state, &context.controller);
    let purpose = PaymentPurpose::ActivateAbility { source_type: None, in_showdown: in_showdown(state) };
    // Unaffordable once asked: nothing is paid, and nothing happens.
    let Some(remaining) = spend(&player.rune_pool, cost, &purpose) else { return unchanged(state) };
    let mut paid = state.clone();
    let mut seat = player.clone();
    seat.rune_pool = remaining;
    set_seat(&mut paid, &context.controller, seat);
    let mut after = execute(&paid, then, &with_targets(&without_answer(context), targets.clone()));
    let mut events = vec![GameEvent::CostPaid { player_id: context.controller, card_id: context.source_id.clone(), cost: cost.clone(), for_ability: None }];
    events.append(&mut after.events);
    after.events = events;
    after
}

/// `case "createTokensAtChosen"`: TypeScript `engine/src/abilities.ts:11966-11974`.
pub fn op_create_tokens_at_chosen(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::CreateTokensAtChosen { token, count, ready } = effect else { unreachable!() };
    // The same play as a `createToken` that names no location (R355.2.a);
    // kept as the explicit spelling for a text whose reminder says so.
    execute(
        state,
        &Effect::CreateToken {
            token: *token,
            count: *count,
            ready: ready.as_ref().map(|_| True),
            to: None,
            copy_of_target: None,
            copy_of_source: None,
            grants: None,
            extra_asked: None,
            swap_asked: None,
            placing: None,
            together: None,
            at_target_index: None,
        },
        context,
    )
}

/// `case "grantPlayerTrigger"`: TypeScript `engine/src/abilities.ts:11975-12003`.
pub fn op_grant_player_trigger(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantPlayerTrigger { ability, duration, times } = effect else { unreachable!() };
    // Fanfare's count is tallied by this id, so a second grant from
    // the same card while the first still stands gets its own.
    let id = match times {
        None => format!("playerTrigger-{}-{}", state.modifiers.len(), context.source_id),
        Some(_) => {
            let standing = state
                .modifiers
                .iter()
                .filter(|m| matches!(&m.modification, Modification::PlayerTrigger { source_id, .. } if *source_id == context.source_id))
                .count();
            format!("playerTrigger-{}-{}-{}", state.modifiers.len(), context.source_id, standing)
        }
    };
    let mut next = state.clone();
    push_modifier(
        &mut next,
        id.into(),
        player_key(&context.controller).into(),
        Modification::PlayerTrigger {
            layer: ModificationGrantKeywordLayer::Ability,
            ability: Box::new(ability_of_triggered(ability)),
            source_id: context.source_id.clone(),
            times: *times,
        },
        *duration,
    );
    outcome(next, Vec::new())
}

#[cfg(test)]
#[path = "../tests/ops4/oracle.rs"]
mod oracle;
