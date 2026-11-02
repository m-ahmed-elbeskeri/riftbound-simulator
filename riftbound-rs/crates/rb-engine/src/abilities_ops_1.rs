//! Effect ops, part 1 of 4: the `case`s of `executeEffect` on `engine/src/abilities.ts` lines 3603-5710.
//!
//! Generated as stubs by `sim/cli/gen-rust-ops.ts` from `engine/src/abilities.ts`'s `executeEffect`
//! (lines 3594-12008) and ported case by case, in source order; conventions in `port/BRIEF.md`.
#![allow(clippy::too_many_arguments)]

use serde_json::Value;

use crate::abilities::{
    ask_play_extra, bonus_damage_at, bonus_damage_for, contest_on_arrival, deal_after_replacement, death_question, end_unit_gears_of, execute, extra_minus_might_for,
    extra_token_copies, gold_bonus, harm_replaced, kill_taking_first, mark_spell_kill, named_trash_bonus, pay_chosen_extra, pay_move_tax, resolve_domain, revealed_from_deck,
    token_swap_for, with_count, with_pool, EXTRA_TOKEN_COPY, TOKEN_SWAP,
};
use crate::chain::leave_chain;
use crate::combat::{kill_units_unasked, paid_death_choice};
use crate::cost::{add_energy as credit_energy, add_power as credit_power, add_universal_power as credit_universal_power, spend};
use crate::decisions::{legal_targets, location_named_by};
use crate::draw::{burn_out, draw_cards};
use crate::enter::{enter_board, take_next_unit_riders};
use crate::layers::{chars, 
    abilities_of, controller_of, copy_root_of, is_unit, might_of, movement_restricted, next_unit_keywords, off_hand_grants_from, restricted,
};
use crate::leave::forget_objects;
use crate::play::next_unit_anywhere;
use crate::prelude::*;
use crate::replacements::{enters_ready, tokens_enter_ready};
use crate::restrictions::{cannot_be_countered, cannot_play};
use crate::showdown::closed_to_outsiders;
use crate::state::{is_seated, legend_exhausted, legend_seat, opponents_of, owner_of, parse_player, player_key, same_location, seat_of, seat_ref, turn_order_from, with_legend_status};
use crate::tokens::token_card;
use crate::trash::{banished_instead_of_trash, into_trash};

/// `{ state, events: [] }`.
fn unchanged(state: &GameState) -> EffectOutcome {
    EffectOutcome { state: state.clone(), events: Vec::new(), pause: None }
}

/// `{ state, events }`.
fn done(state: GameState, events: Vec<GameEvent>) -> EffectOutcome {
    EffectOutcome { state, events, pause: None }
}

/// `{ state, events, pause: { decision: { player, prompt }, resume, context } }`.
fn asks(state: &GameState, events: Vec<GameEvent>, player: PlayerId, prompt: DecisionPrompt, resume: Effect, context: EffectContext) -> EffectOutcome {
    EffectOutcome {
        state: state.clone(),
        events,
        pause: Some(EffectPause { decision: PendingDecision { player, prompt }, resume, context }),
    }
}

/// A kill returned as the op's outcome. TypeScript returns the `KillOutcome`
/// itself, whose `choice` no caller of `execute` reads, so it is not carried.
fn killed_outcome(killed: KillOutcome) -> EffectOutcome {
    EffectOutcome { state: killed.state, events: killed.events, pause: None }
}

/// `context.targets[index]`; a negative index is `undefined`, as in JavaScript.
fn target_at(context: &EffectContext, index: i64) -> Option<&Str> {
    if index < 0 {
        return None;
    }
    context.targets.get(index as usize)
}

/// `const { answer: _, ...clean } = context`.
fn without_answer(context: &EffectContext) -> EffectContext {
    EffectContext { answer: None, ..context.clone() }
}

/// `(context.answer ?? [])[0]`.
fn first_answer(context: &EffectContext) -> Option<&Str> {
    context.answer.as_deref().and_then(|answer| answer.first())
}

/// A modifier with no `untilLeaves` and no `untilEndingPhaseOf`.
fn modifier(id: Str, target_id: &str, modification: Modification, duration: Duration) -> Modifier {
    Modifier { id, target_id: target_id.into(), modification, duration, until_leaves: None, until_ending_phase_of: None }
}

/// `[...new Set(list)]`: duplicates dropped, the first of each kept.
fn distinct(list: impl IntoIterator<Item = Str>) -> Vec<Str> {
    let mut out: Vec<Str> = Vec::new();
    for id in list {
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

/// The string a `TokenKind` is in TypeScript (`token-${kind}-${n}`).
fn token_str(kind: &TokenKind) -> Str {
    match serde_json::to_value(kind).expect("a TokenKind serializes") {
        Value::String(text) => text.into(),
        other => panic!("a TokenKind is a string, got {other}"),
    }
}

/// The key of `effect.arms` a `CardType` names.
fn card_type_str(card_type: &CardType) -> Str {
    match serde_json::to_value(card_type).expect("a CardType serializes") {
        Value::String(text) => text.into(),
        other => panic!("a CardType is a string, got {other}"),
    }
}

/// `{ ...state, players: { ...state.players, [id]: seat } }`.
fn with_seat(state: &GameState, id: &PlayerId, seat: PlayerState) -> GameState {
    let mut next = state.clone();
    next.players.insert(player_key(id).into(), seat);
    next
}

/// The controller of a chain item, whichever kind it is.
fn chain_item_controller(item: &ChainItem) -> PlayerId {
    match item {
        ChainItem::Spell { controller, .. } | ChainItem::Trigger { controller, .. } | ChainItem::Ability { controller, .. } => *controller,
    }
}

/// `{ kind: "base", player }`.
fn base_of(player: PlayerId) -> Location {
    Location::Base { player }
}

/// `{ kind: "battlefield", id }`.
fn battlefield_at(id: &str) -> Location {
    Location::Battlefield { id: id.into() }
}

/// `case "addEnergy"`: TypeScript `engine/src/abilities.ts:3603-3616`.
pub fn op_add_energy(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AddEnergy { amount, restriction } = effect else { unreachable!() };
    done(
        with_pool(state, &context.controller, &|pool| credit_energy(pool, *amount, restriction.as_ref())),
        vec![GameEvent::EnergyAdded { player_id: context.controller, amount: *amount }],
    )
}

/// `case "addPower"`: TypeScript `engine/src/abilities.ts:3617-3648`.
pub fn op_add_power(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::AddPower { domain, amount, restriction } = effect else { unreachable!() };
    let Some(domain) = resolve_domain(state, domain, context) else { return unchanged(state) };
    // Chem-Baroness — the Gold adds [1] as well.
    let bonus = gold_bonus(state, context);
    if bonus > 0 {
        let extra = execute(state, &Effect::AddEnergy { amount: bonus, restriction: None }, context);
        let power = execute(&extra.state, effect, &EffectContext { source_id: format!("{}#power", context.source_id).into(), ..context.clone() });
        let mut events = extra.events;
        events.extend(power.events);
        return done(power.state, events);
    }
    let (named, reported) = match domain {
        ResolveDomainResult::Fury => (Some(Domain::Fury), GameEventPowerAddedDomain::Fury),
        ResolveDomainResult::Calm => (Some(Domain::Calm), GameEventPowerAddedDomain::Calm),
        ResolveDomainResult::Mind => (Some(Domain::Mind), GameEventPowerAddedDomain::Mind),
        ResolveDomainResult::Body => (Some(Domain::Body), GameEventPowerAddedDomain::Body),
        ResolveDomainResult::Chaos => (Some(Domain::Chaos), GameEventPowerAddedDomain::Chaos),
        ResolveDomainResult::Order => (Some(Domain::Order), GameEventPowerAddedDomain::Order),
        ResolveDomainResult::Any => (None, GameEventPowerAddedDomain::Any),
    };
    done(
        with_pool(state, &context.controller, &|pool| match &named {
            // R163.2.b — Universal Power pays a requirement of any domain.
            None => credit_universal_power(pool, *amount, restriction.as_ref()),
            Some(domain) => credit_power(pool, domain, *amount, restriction.as_ref()),
        }),
        vec![GameEvent::PowerAdded { player_id: context.controller, domain: reported, amount: *amount }],
    )
}

/// `case "dealDamage"`: TypeScript `engine/src/abilities.ts:3649-3740`.
///
/// R142.3 — damage is marked on the unit. Lethal damage kills it in the
/// cleanup that follows (R428.1.a.2), not immediately.
pub fn op_deal_damage(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DealDamage {
        amount,
        target_index,
        per_revealed,
        might_of: might_source,
        assault_of_source,
        shield_of_source,
        shield_of,
        damage_of,
        bonus_per_name_in_trash,
        energy_cost_of,
    } = effect
    else {
        unreachable!()
    };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }

    // Morgana, Vindictive — the amount is the marked damage on the unit at
    // `damageOf`, read now; the deal itself is an ordinary one.
    if let Some(of) = damage_of {
        let marked = target_at(context, of.target_index).and_then(|id| state.permanents.get(id)).map_or(0, |p| p.damage);
        let mut rest = effect.clone();
        if let Effect::DealDamage { amount, damage_of, .. } = &mut rest {
            *amount = marked;
            *damage_of = None;
        }
        return execute(state, &rest, context);
    }
    // Improvised Projectile — "Choose a friendly gear. Deal damage equal to
    // its Energy cost": R206 (2026-10-09) reads the printed (or copied) cost,
    // through the layers while it is on the board. A gear no longer there
    // was mistargeted, so this linked instruction is ignored (R359.3.e.14.a).
    if let Some(of) = energy_cost_of {
        let Some(cost_id) = target_at(context, of.target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
        let energy = chars(state, cost_id).cost.energy;
        let mut rest = effect.clone();
        if let Effect::DealDamage { amount, energy_cost_of, .. } = &mut rest {
            *amount = energy;
            *energy_cost_of = None;
        }
        return execute(state, &rest, context);
    }

    // Teemo, Strategist — "for each card with [Hidden]" among the cards
    // this resolution revealed from its controller's Main Deck. Only those:
    // a facedown card's R421.4 reveal is on the same list until the chain
    // next resolves, and it is not one of "them". None is no damage at all.
    let deck = &seat_ref(state, &context.controller).main_deck;
    let times: i64 = match per_revealed {
        None => 1,
        Some(per) => state
            .revealed
            .iter()
            .filter(|card_id| deck.contains(card_id) && state.cards.get(*card_id).is_some_and(|card| card.keywords.contains(&per.keyword)))
            .count() as i64,
    };
    if times == 0 {
        return unchanged(state);
    }

    let from: Option<&Str> = match might_source {
        None => None,
        Some(EffectDealDamageMightOf::Literal(EffectDealDamageMightOfLiteral::Source)) => Some(&context.source_id),
        Some(EffectDealDamageMightOf::Obj(of)) => target_at(context, of.target_index),
    };
    if might_source.is_some() && !from.is_some_and(|id| state.permanents.contains_key(id)) {
        return unchanged(state);
    }
    // Lucian, Gunslinger — "damage equal to my [Assault]": the summed Assault
    // value (R807.2) the source has as this resolves.
    if assault_of_source.is_some() && !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    // Armored Tusker — "damage equal to my [Shield]": the summed Shield
    // Value (R814.2), read the same way. A source that has left has none.
    // Ntofo Strikes — "equal to its [Shield]": a chosen unit's, read now.
    if let Some(of) = shield_of {
        let Some(read) = target_at(context, of.target_index).filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
        let shield = chars(state, read).shield;
        let mut rest = effect.clone();
        if let Effect::DealDamage { amount, shield_of, .. } = &mut rest {
            *amount = shield;
            *shield_of = None;
        }
        return execute(state, &rest, context);
    }
    if shield_of_source.is_some() && !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    let amount = if assault_of_source.is_some() {
        chars(state, &context.source_id).assault
    } else if shield_of_source.is_some() {
        chars(state, &context.source_id).shield
    } else {
        match from {
            None => *amount,
            Some(from) => might_of(state, from),
        }
    };
    // R714 — every instance of Bonus Damage summed, applied once to the deal.
    let bonus = if amount * times > 0 {
        bonus_damage_for(state, &context.controller, Some(&context.source_id)) + named_trash_bonus(state, *bonus_per_name_in_trash, context) + bonus_damage_at(state, target_id)
    } else {
        0
    };

    // R369.2 — a replacement intercedes before the damage lands, and R372
    // lets the unit's controller order them when more than one applies.
    deal_after_replacement(state, target_id, amount * times + bonus, context, None)
}

/// `case "applyDamage"`: TypeScript `engine/src/abilities.ts:3741-3753`.
pub fn op_apply_damage(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ApplyDamage { target_id, amount } = effect else { unreachable!() };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }
    deal_after_replacement(state, target_id, *amount, context, context.answer.as_deref())
}

/// `case "draw"`: TypeScript `engine/src/abilities.ts:3754-3772`.
pub fn op_draw(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Draw { count, target_index, per_friendly_mighty } = effect else { unreachable!() };
    let chosen_id: Option<&str> = match target_index {
        None => Some(player_key(&context.controller)),
        Some(index) => target_at(context, *index).map(Str::as_str),
    };
    if !is_seated(state, chosen_id) {
        return unchanged(state);
    }
    let chosen = parse_player(chosen_id.expect("a seated id")).expect("a seated id names a player");
    let drawn = if per_friendly_mighty.is_some() {
        // R708 — a unit is Mighty while its Might is 5 or more.
        let mighty = state
            .permanents
            .values()
            .filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == chosen && might_of(state, &p.card_id) >= 5)
            .count() as i64;
        if mighty == 0 {
            return unchanged(state);
        }
        draw_cards(state, &chosen, count * mighty)
    } else {
        draw_cards(state, &chosen, *count)
    };
    done(drawn.state, drawn.events)
}

/// `case "counterSpell"`: TypeScript `engine/src/abilities.ts:3773-3882`.
///
/// R359.3.d — a countered spell never executes; it goes to its owner's
/// trash as if it had resolved. Cards like Abandon replace that destination.
pub fn op_counter_spell(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::CounterSpell { target_index, to, or_ability } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    // R359.3.d targets a spell; a triggered ability only when the card says
    // "or ability" (Not So Fast), below.
    let index = state.chain.iter().position(|item| matches!(item, ChainItem::Spell { card_id, .. } if card_id == target_id));
    let Some(index) = index else {
        if or_ability.is_none() {
            return unchanged(state);
        }
        // R425.1.a — "does nothing and is cleared from the chain". An ability
        // is named by its source, so the newest of that source's is the one:
        // two from one source on the chain at once is the only ambiguity
        // (mechanic-survey.md, Not So Fast).
        let at = state.chain.iter().rposition(|item| matches!(item, ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } if source_id == target_id));
        let Some(at) = at else { return unchanged(state) };
        // Mel, Newly Awakened's "your spells and abilities can't be countered".
        if cannot_be_countered(state, target_id, &chain_item_controller(&state.chain[at])) {
            return unchanged(state);
        }
        let mut next = state.clone();
        next.chain.remove(at);
        return done(next, vec![GameEvent::SpellCountered { player_id: context.controller, card_id: target_id.clone() }]);
    };

    // "This can't be countered." A spell on the chain is not a permanent, so
    // R711 leaves the printed keyword as the thing to read.
    if state.cards.get(target_id).is_some_and(|card| card.keywords.contains(&Keyword::Uncounterable)) {
        return unchanged(state);
    }
    // Mel, Newly Awakened — "your spells and abilities can't be countered",
    // which is the same restriction arriving from the board instead.
    let countered = &state.chain[index];
    let owns = chain_item_controller(countered);
    if cannot_be_countered(state, target_id, &owns) {
        return unchanged(state);
    }

    // The second way off the chain, and it goes through the same door: a
    // [Flow] spell that is countered is banished too (R829.1.b.1).
    let mut off = state.clone();
    off.chain.remove(index);
    // Abandon — "Return it to its owner's hand instead of putting it in
    // their trash." R56 makes that the *owner's* hand, and it replaces
    // R359.3.d's destination rather than adding to it, so `leaveChain` is
    // skipped entirely.
    // R56 names the *owner's* hand. A spell reaches the chain only from its
    // own controller's zones and never changes decks, so the item's
    // controller is that owner — and it is the one thing still known about a
    // card that has just left every zone.
    let mut events = vec![GameEvent::SpellCountered { player_id: context.controller, card_id: target_id.clone() }];
    // R829.1.b.1; Vendetta FAQ (2026-08-14) — a spell played for its [Flow] cost
    // is banished however it leaves the chain, unless its own execution says
    // otherwise, and the same goes for Kai'Sa, Evolutionary's and Fizz, Trickster's
    // "then recycle it". So it is never returned to hand.
    let leaves_its_own_way = matches!(countered, ChainItem::Spell { banish_on_leave: Some(_), .. } | ChainItem::Spell { recycle_on_leave: Some(_), .. });
    let left = if matches!(to, Some(EffectCounterSpellTo::Hand)) && matches!(countered, ChainItem::Spell { .. }) && !leaves_its_own_way {
        let mut seat = seat_of(&off, &owns);
        seat.hand.push(target_id.clone());
        events.push(GameEvent::ReturnedToHand { player_id: owns, card_id: target_id.clone(), from: None });
        with_seat(&off, &owns, seat)
    } else {
        let left = leave_chain(&off, countered, &ChainExit::Countered);
        events.extend(left.events);
        left.state
    };
    done(left, events)
}

/// `case "grantPlayFromTrash"`: TypeScript `engine/src/abilities.ts:3883-3924`.
pub fn op_grant_play_from_trash(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantPlayFromTrash { card_type, only_source, max_energy, below_points, waive_energy, recycle_on_leave, duration, immediate, for_cost, banish_on_leave, any_timing } =
        effect
    else {
        unreachable!()
    };
    let mut next = state.clone();
    next.modifiers.push(modifier(
        format!("trashplay-{}-{}", state.modifiers.len(), player_key(&context.controller)).into(),
        player_key(&context.controller),
        Modification::PlayFromTrash {
            layer: ModificationGrantKeywordLayer::Ability,
            card_type: *card_type,
            card_id: only_source.map(|_| context.source_id.clone()),
            // Kai'Sa — "less than your points", fixed as this resolves.
            max_energy: if below_points.is_some() { Some(seat_ref(state, &context.controller).points - 1) } else { *max_energy },
            waive_energy: *waive_energy,
            recycle_on_leave: *recycle_on_leave,
            immediate: *immediate,
            // Forbidden Technique — "for [1][C][C]. Then banish this."
            alternate_cost: for_cost.clone(),
            banish_on_leave: *banish_on_leave,
            any_timing: *any_timing,
        },
        *duration,
    ));
    done(next, Vec::new())
}

/// `case "banishTopToPlay"`: TypeScript `engine/src/abilities.ts:3925-3972`.
pub fn op_banish_top_to_play(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishTopToPlay { until, ignore_energy } = effect else { unreachable!() };
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    // R432.1.b — a card that must leave an empty Main Deck is a Burn Out
    // first: the trash is recycled, an opponent gains a point, and the
    // instruction then completes with whatever that gave the deck.
    if seat_ref(&current, &context.controller).main_deck.is_empty() {
        let burned = burn_out(&current, &context.controller, false);
        current = burned.state;
        events.extend(burned.events);
    }
    let mut player = seat_of(&current, &context.controller);
    if player.main_deck.is_empty() {
        return done(current, events);
    }
    let top = player.main_deck.remove(0);
    player.banished.push(top.clone());
    let now = matches!(until, EffectBanishTopToPlayUntil::Now);
    current.players.insert(player_key(&context.controller).into(), player);
    let id = format!("banishTop-{}-{}", current.modifiers.len(), top);
    current.modifiers.push(Modifier {
        id: id.into(),
        target_id: player_key(&context.controller).into(),
        modification: Modification::PlayFromBanishment {
            layer: ModificationGrantKeywordLayer::Ability,
            card_id: top.clone(),
            // "You may play it", with no window named, is a play made as
            // this resolves: at any timing, and gone once its holder does
            // anything else (as Void Burrower's is).
            immediate: if now { Some(True) } else { None },
            reduce_energy: None,
            any_timing: if now { Some(True) } else { None },
            empower: None,
            ignore_cost: None,
            waive_energy: *ignore_energy,
            alternate_cost: None,
        },
        // "Until your next Ending Phase" outlives the turn when it is
        // granted on an opponent's; the modifier names its own end.
        duration: if now { Duration::ThisTurn } else { Duration::Permanent },
        until_leaves: None,
        until_ending_phase_of: if now { None } else { Some(context.controller) },
    });
    events.push(GameEvent::Banished { player_id: context.controller, card_id: top });
    done(current, events)
}

/// `case "setBaseMight"`: TypeScript `engine/src/abilities.ts:3973-4006`.
pub fn op_set_base_might(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::SetBaseMight { target_index, amount, energy_cost_of, duration } = effect else { unreachable!() };
    let target_id = match target_index {
        None => Some(&context.source_id),
        Some(index) => target_at(context, *index),
    };
    let Some(target_id) = target_id.filter(|id| state.permanents.contains_key(*id)) else { return unchanged(state) };
    let mut amount = *amount;
    if let Some(of) = energy_cost_of {
        let Some(card_id) = target_at(context, *of).filter(|id| state.cards.contains_key(*id)) else { return unchanged(state) };
        // R711 — printed, wherever the card now is; through the layers only
        // while it is a permanent (a copy costs what it copies).
        amount = Some(if state.permanents.contains_key(card_id) { chars(state, card_id).cost.energy } else { state.cards[card_id].cost.energy });
    }
    let Some(amount) = amount else { return unchanged(state) };
    let mut next = state.clone();
    next.modifiers.push(modifier(
        format!("base-{}-{}", state.modifiers.len(), target_id).into(),
        target_id,
        // R477.1.a.1 — assignment in the trait layer; the arithmetic
        // layer (buffs, +/- [M]) still runs on top of it.
        Modification::SetMight { layer: ModificationSetMightLayer::Trait, amount },
        *duration,
    ));
    done(next, Vec::new())
}

/// `case "withShownOff"`: TypeScript `engine/src/abilities.ts:4007-4023`.
///
/// `"count" in inner` is read off the effect's JSON (an optional field is
/// written only when set). An op with neither field takes `amount` in
/// TypeScript and ignores it; here the op stays as it is, which runs the same.
pub fn op_with_shown_off(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::WithShownOff { read, effect: inner } = effect else { unreachable!() };
    let Some(shown) = &context.shown_off else { return unchanged(state) };
    // R143.2.c — Might under 0 is read as 0 by spells and abilities.
    let value = match read {
        EffectWithShownOffRead::Might => shown.might.unwrap_or(0).max(0),
        EffectWithShownOffRead::Energy => shown.energy,
        EffectWithShownOffRead::Power => shown.power,
    };
    let mut json = serde_json::to_value(&**inner).expect("an Effect serializes");
    let fields = json.as_object_mut().expect("an Effect is an object");
    let key = if fields.contains_key("count") && !fields.contains_key("amount") { "count" } else { "amount" };
    fields.insert(key.into(), Value::from(value));
    let filled: Effect = serde_json::from_value(json).unwrap_or_else(|_| (**inner).clone());
    execute(state, &filled, context)
}

/// `case "counterUnlessPaid"`: TypeScript `engine/src/abilities.ts:4024-4050`.
///
/// Asks the countered spell's controller whether they would rather pay.
/// The prompt is answered with the spell itself to pay, or with nothing to
/// decline — the same shape every other "any number, including none" answer
/// takes, so no new answering machinery was needed.
pub fn op_counter_unless_paid(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::CounterUnlessPaid { target_index, cost } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(item) = state.chain.iter().find(|each| matches!(each, ChainItem::Spell { card_id, .. } if card_id == target_id)) else { return unchanged(state) };
    asks(
        state,
        Vec::new(),
        // R383.3 — it is their spell, so it is their choice.
        chain_item_controller(item),
        DecisionPrompt::PayOrDecline { cost: cost.clone(), legal: vec![target_id.clone()] },
        Effect::ResolveUnlessPaid { target_id: target_id.clone(), cost: cost.clone() },
        context.clone(),
    )
}

/// `case "resolveUnlessPaid"`: TypeScript `engine/src/abilities.ts:4051-4100`.
pub fn op_resolve_unless_paid(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ResolveUnlessPaid { target_id, cost } = effect else { unreachable!() };
    let Some(item) = state.chain.iter().find(|each| matches!(each, ChainItem::Spell { card_id, .. } if card_id == target_id)) else { return unchanged(state) };
    let countered = || {
        execute(
            state,
            &Effect::CounterSpell { target_index: 0, to: None, or_ability: None },
            &EffectContext { targets: vec![target_id.clone()], ..context.clone() },
        )
    };

    let paying = context.answer.as_deref().unwrap_or(&[]).contains(target_id);
    if !paying {
        return countered();
    }

    // They said yes, so the cost is taken now. R356 is not involved: this is
    // not a cost of playing anything, it is what the spell asked for.
    let controller = chain_item_controller(item);
    let mut player = seat_of(state, &controller);
    let remaining = spend(&player.rune_pool, cost, &PaymentPurpose::ActivateAbility { source_type: None, in_showdown: Some(state.showdown.is_some()) });
    let Some(remaining) = remaining else {
        // They could not actually pay, so the counter stands.
        return countered();
    };
    player.rune_pool = remaining;
    done(
        with_seat(state, &controller, player),
        vec![GameEvent::CostPaid { player_id: controller, card_id: target_id.clone(), cost: cost.clone(), for_ability: None }],
    )
}

/// `case "branchOnCardType"`: TypeScript `engine/src/abilities.ts:4101-4182`.
///
/// Finds a card, then runs the arm its type names. The finding is part of
/// the effect because the arms refer to what it found — there is no way to
/// write "the discarded card" as a target chosen ahead of time.
pub fn op_branch_on_card_type(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BranchOnCardType { of, arms, picked } = effect else { unreachable!() };
    let player = seat_ref(state, &context.controller);
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let found: Str;

    if matches!(of, EffectBranchOnCardTypeOf::DiscardOne) {
        // R422.4 — "a player must Discard as many cards as possible", so an
        // empty hand discards nothing and the branch simply has no card.
        if player.hand.is_empty() {
            return unchanged(state);
        }
        // R422.1.a — "the player who is performing the action chooses which
        // cards to send to their Trash". The card used to be taken off the
        // front of the hand with no question, so Hwei's controller watched
        // the engine throw away a card of its own choosing. One card in hand
        // is no choice; more than one is asked, as `discard` asks.
        if player.hand.len() > 1 && picked.is_none() {
            let mut resume = effect.clone();
            if let Effect::BranchOnCardType { picked, .. } = &mut resume {
                *picked = Some(True);
            }
            return asks(
                state,
                Vec::new(),
                context.controller,
                DecisionPrompt::ChooseFromRevealed { legal: player.hand.to_vec(), keep: 1, may_fund: None },
                resume,
                context.clone(),
            );
        }
        let named = if picked.is_some() { first_answer(context) } else { None };
        found = match named {
            Some(named) if player.hand.contains(named) => named.clone(),
            _ => player.hand[0].clone(),
        };
        let found_ids = std::slice::from_ref(&found);
        let moved = into_trash(state, player, found_ids);
        let mut seat = player.clone();
        seat.hand.retain(|id| *id != found);
        seat.trash = moved.trash.into();
        seat.banished = moved.banished.into();
        current.players.insert(player_key(&context.controller).into(), seat);
        events.push(GameEvent::CardDiscarded { player_id: context.controller, card_id: found.clone() });
        events.extend(banished_instead_of_trash(state, &context.controller, found_ids));
    } else {
        // R424.1.a.2 — a revealed card stays where it is; this only makes it
        // known, and the arm decides whether it then moves.
        let Some(top) = player.main_deck.first() else { return unchanged(state) };
        found = top.clone();
        current.revealed.push(found.clone());
        events.push(GameEvent::CardRevealed { player_id: context.controller, card_id: found.clone() });
        // Undertitan — "As I'm revealed from your deck".
        let lifted = revealed_from_deck(&current, &context.controller, std::slice::from_ref(&found));
        current = lifted.state;
        events.extend(lifted.events);
    }

    // Hwei, Brooding Painter — "do the following based on the discarded
    // card's type", no "one of": a card of two types runs both arms (R387.1.b;
    // Vendetta FAQ, 2026-08-14). They run in a fixed order rather than one its
    // controller picks (mechanic-survey.md).
    let mut matching: Vec<Effect> = Vec::new();
    if let Some(card) = current.cards.get(&found) {
        if let Some(arm) = arms.get(&card_type_str(&card.r#type)) {
            matching.push(arm.clone());
        }
        if let Some(also) = &card.also_type {
            if let Some(arm) = arms.get(&card_type_str(also)) {
                matching.push(arm.clone());
            }
        }
    }
    if matching.is_empty() {
        return done(current, events);
    }
    let both: Effect;
    let arm: &Effect = if matching.len() == 1 {
        &matching[0]
    } else {
        both = Effect::Seq { steps: matching.clone() };
        &both
    };

    // The answer named the discard; the arm is a fresh instruction.
    let outcome = if picked.is_some() { execute(&current, arm, &without_answer(context)) } else { execute(&current, arm, context) };
    events.extend(outcome.events);
    EffectOutcome { state: outcome.state, events, pause: outcome.pause }
}

/// `case "modifyMightEach"`: TypeScript `engine/src/abilities.ts:4183-4241`.
///
/// The same arithmetic as `modifyMight`, applied to everything matching the
/// criteria instead of to one chosen unit. R477.3.b's limitation is applied
/// per unit, because "to a minimum of 1" is about each of them.
pub fn op_modify_might_each(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ModifyMightEach { who, at_target_index, amount, duration, min, tag, exclude_source } = effect else { unreachable!() };
    let mine = context.controller;
    let at: Option<Location> = at_target_index.and_then(|index| target_at(context, index)).map(|id| battlefield_at(id));

    let caught: Vec<Str> = state
        .permanents
        .values()
        .filter(|permanent| {
            if !is_unit(state, &permanent.card_id) {
                return false;
            }
            let theirs = controller_of(state, &permanent.card_id);
            match who {
                ConditionAloneThereUnits::Enemy if theirs == mine => return false,
                ConditionAloneThereUnits::Friendly if theirs != mine => return false,
                _ => {}
            }
            if at.as_ref().is_some_and(|at| !same_location(at, &permanent.location)) {
                return false;
            }
            if tag.as_ref().is_some_and(|tag| !chars(state, &permanent.card_id).tags.contains(tag)) {
                return false;
            }
            if exclude_source.is_some() && permanent.card_id == context.source_id {
                return false;
            }
            true
        })
        .map(|permanent| permanent.card_id.clone())
        .collect();

    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for card_id in caught {
        let was = might_of(&current, &card_id);
        // Vendetta FAQ (2026-08-14), Moonfall: Mel, Newly Awakened replaces -[M]
        // only on a unit the spell chooses, and Gangplank, Naval the same.
        let chosen = context.targets.contains(&card_id);
        if chosen && *amount < 0 {
            if let Some(replaced) = harm_replaced(&current, &card_id, context) {
                current = replaced.state;
                events.extend(replaced.events);
                continue;
            }
        }
        let asked = if chosen && *amount < 0 { *amount - extra_minus_might_for(&current, &mine) } else { *amount };
        let mut limited = was + asked;
        // R477.3.b: "to a minimum of M" limits the decrease, it is not an
        // instruction to raise anything. A unit already under the floor (a
        // 0 [M] unit under Thousand-Tailed Watcher) stays where it is.
        if let Some(min) = min {
            limited = (*min).min(was).max(limited);
        }
        let change = limited - was;
        if change == 0 {
            continue;
        }

        let id = format!("each-{}-{}", current.modifiers.len(), card_id);
        current.modifiers.push(modifier(id.into(), &card_id, Modification::AddMight { layer: ModificationAddMightLayer::Arithmetic, amount: change, floor: None }, *duration));
        events.push(GameEvent::MightModified { player_id: controller_of(&current, &card_id), card_id: card_id.clone(), amount: change, duration: *duration });
        // Ahri, Confident — each unit given a non-zero -[M] is one reduced.
        if change < 0 {
            events.push(GameEvent::MightReduced { player_id: context.controller, card_id: card_id.clone(), amount: -change, passive: None });
        }
    }
    done(current, events)
}

/// `case "modifyMight"`: TypeScript `engine/src/abilities.ts:4242-4327`.
///
/// R477.3.b — the limitation applies *now* and the effect is remembered at
/// that limited level. "-4 Might to a min of 1" on a 2-Might unit generates
/// -1, and stays -1 even if the unit is buffed afterwards.
pub fn op_modify_might(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ModifyMight { amount, double, duration, min, max, target_index, per_enemy_there, might_of: might_source, energy_cost_of_paid, per_exhausted_friendly } = effect else {
        unreachable!()
    };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(target) = state.permanents.get(target_id) else { return unchanged(state) };

    let current = might_of(state, target_id);
    // Against the Odds — the count is taken now, as the effect resolves.
    let enemies_there: i64 = if per_enemy_there.is_some() {
        state
            .permanents
            .values()
            .filter(|p| is_unit(state, &p.card_id) && same_location(&p.location, &target.location) && controller_of(state, &p.card_id) != context.controller)
            .count() as i64
    } else if per_exhausted_friendly.is_some() {
        // High Note — "equal to the number of exhausted units you
        // control", counted as the effect resolves (R710).
        state.permanents.values().filter(|p| p.exhausted && is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == context.controller).count() as i64
    } else {
        1
    };
    // Deathgrip — the amount is another unit's Might, read now.
    let might_from = might_source.as_ref().and_then(|of| target_at(context, of.target_index));
    if might_source.is_some() && !might_from.is_some_and(|id| state.permanents.contains_key(id)) {
        return unchanged(state);
    }
    let base: i64 = if energy_cost_of_paid.is_some() {
        context.paid_with.as_deref().unwrap_or(&[]).iter().map(|id| state.cards.get(id).map_or(0, |card| card.cost.energy)).sum()
    } else {
        match might_from {
            None => amount.unwrap_or(0),
            Some(from) => might_of(state, from),
        }
    };
    // R432.1.a — doubling reads current Might, so Shield counts toward it.
    let asked = if double.is_some() { current } else { base * enemies_there };
    let requested = if asked < 0 { asked - extra_minus_might_for(state, &context.controller) } else { asked };
    // R477.3.c — a player cannot increase an attribute by a negative amount.
    let raw = if double.is_some() { requested.max(0) } else { requested };

    let mut limited = current + raw;
    // R477.3.b: a floor limits the decrease ("-4 [M] to a min of 1" on a
    // 2 [M] unit generates -1) and never raises Might already under it; a
    // cap limits an increase the same way.
    if let Some(min) = min {
        limited = (*min).min(current).max(limited);
    }
    if let Some(max) = max {
        limited = (*max).max(current).min(limited);
    }
    let change = limited - current;

    if change == 0 {
        return unchanged(state);
    }
    // Gangplank, Naval — "would … give me -[M] … give me +3 [M] instead".
    if change < 0 {
        if let Some(replaced) = harm_replaced(state, target_id, context) {
            return replaced;
        }
    }
    let mut modified = state.clone();
    modified.modifiers.push(modifier(
        format!("mod-{}-{}", state.modifiers.len(), target_id).into(),
        target_id,
        Modification::AddMight { layer: ModificationAddMightLayer::Arithmetic, amount: change, floor: None },
        *duration,
    ));
    let mut events = vec![GameEvent::MightModified { player_id: context.controller, card_id: target_id.clone(), amount: change, duration: *duration }];
    // Ahri, Confident — "reducing a unit's Might means an ability of an
    // object you control causes a unit to receive a -[M] effect"
    // (radiance-rules-update.md). Non-zero only: a decrease its floor
    // took to nothing returned above.
    if change < 0 {
        events.push(GameEvent::MightReduced { player_id: context.controller, card_id: target_id.clone(), amount: -change, passive: None });
    }
    done(modified, events)
}

/// `case "grantKeywordFor"`: TypeScript `engine/src/abilities.ts:4328-4390`.
pub fn op_grant_keyword_for(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::GrantKeywordFor { keyword, value, duration, target_index, equal_to_might, double } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }
    // Brawl — "equal to its Might": read now and kept (R477.3.b). A unit
    // with no Might gains no instance of the keyword.
    if equal_to_might.is_some() {
        let might = might_of(state, target_id);
        if might <= 0 {
            return unchanged(state);
        }
        let mut plain = effect.clone();
        if let Effect::GrantKeywordFor { equal_to_might, value, .. } = &mut plain {
            *equal_to_might = None;
            *value = Some(might);
        }
        return execute(state, &plain, context);
    }
    // K'Sante, Dauntless — "double the [Shield]": the value it has now,
    // granted once more (R814.2). Twice nothing is nothing.
    if double.is_some() {
        let now = chars(state, target_id);
        let has = match keyword {
            Keyword::Assault => now.assault,
            Keyword::Shield => now.shield,
            Keyword::Deflect => now.deflect,
            Keyword::Hunt => now.hunt,
            Keyword::Disarm => now.disarm,
            _ => 0,
        };
        if has <= 0 {
            return unchanged(state);
        }
        let mut plain = effect.clone();
        if let Effect::GrantKeywordFor { double, value, .. } = &mut plain {
            *double = None;
            *value = Some(has);
        }
        return execute(state, &plain, context);
    }

    let mut next = state.clone();
    next.modifiers.push(modifier(
        format!("mod-{}-{}", state.modifiers.len(), target_id).into(),
        target_id,
        Modification::GrantKeyword { layer: ModificationGrantKeywordLayer::Ability, keyword: *keyword, value: *value, per: None },
        *duration,
    ));
    done(next, vec![GameEvent::KeywordGranted { player_id: context.controller, card_id: target_id.clone(), keyword: *keyword, duration: *duration }])
}

/// `case "takeControl"`: TypeScript `engine/src/abilities.ts:4391-4459`.
pub fn op_take_control(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::TakeControl { duration, recall, target_index, contest } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };

    let mut events = vec![GameEvent::ControlTaken { player_id: context.controller, card_id: target_id.clone(), duration: *duration }];
    let mut next = state.clone();

    // R454 — a recall sends it to the *new* controller's base, and is not a
    // move, so it does not contest anything on arrival.
    if recall.is_some() {
        next.permanents.insert(target_id.clone(), PermanentState { location: base_of(context.controller), ..permanent.clone() });
        events.push(GameEvent::UnitRecalled { player_id: context.controller, card_id: target_id.clone() });
    }

    // Hostile Takeover — R190.3.a: standing at a battlefield its new
    // controller does not control, the unit contests it, so the cleanup
    // stages a combat if enemies are there and a conquer if not.
    if contest.is_some() && recall.is_none() {
        next.battlefields = contest_on_arrival(&state.battlefields, &permanent.location, &context.controller).into();
    }

    next.modifiers.push(modifier(
        format!("control-{}-{}", state.modifiers.len(), target_id).into(),
        target_id,
        Modification::SetController { layer: ModificationSetMightLayer::Trait, player: context.controller },
        *duration,
    ));
    done(next, events)
}

/// `{ ...effect, count, extraAsked: true }` (and `swapAsked: true`, when asked for) on a `createToken`.
fn token_asked(effect: &Effect, new_count: i64, swap: bool) -> Effect {
    let mut next = effect.clone();
    if let Effect::CreateToken { count, extra_asked, swap_asked, .. } = &mut next {
        *count = new_count;
        *extra_asked = Some(True);
        if swap {
            *swap_asked = Some(True);
        }
    }
    next
}

/// `case "createToken"`: TypeScript `engine/src/abilities.ts:4460-4844`.
pub fn op_create_token(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::CreateToken { token, count: effect_count, ready, to, copy_of_target, copy_of_source, grants, extra_asked, swap_asked, placing, together, at_target_index } = effect else {
        unreachable!()
    };
    let controller = context.controller;
    let controller_key = player_key(&controller);
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let copy_named: Option<&Str> = if copy_of_source.is_some() {
        Some(&context.source_id)
    } else {
        copy_of_target.and_then(|index| target_at(context, index))
    };
    // R477.1.b.1.b — the copy receives the traits its source has now, so
    // the card at the end of the source's own copy chain is what is
    // recorded: the source may leave the board, the copy stays a copy.
    let copy_source_id: Option<Str> = copy_named.map(|named| copy_root_of(state, named, None));

    // Zilean, Time Mage — "if you would play a token unit …, you may play
    // that token and an additional copy of it instead" (R369 replacement).
    // R371.2.b — it is a "may" replacement, so its controller is asked
    // before the tokens are made; declining leaves the allowance unspent.
    let offered = placing.is_none() && *effect_count > 0 && extra_token_copies(&current, &controller, token).extra > 0;
    if offered && extra_asked.is_none() {
        return asks(
            state,
            Vec::new(),
            controller,
            DecisionPrompt::ChooseOne { legal: vec![EXTRA_TOKEN_COPY.into(), "Decline".into()], may_fund: None },
            token_asked(effect, *effect_count, false),
            context.clone(),
        );
    }
    let echoed_extra = if offered && first_answer(context).is_some_and(|answer| answer == EXTRA_TOKEN_COPY) {
        let echoed = extra_token_copies(&current, &controller, token);
        current = echoed.state;
        echoed.extra
    } else {
        0
    };
    let count = effect_count + echoed_extra;
    let probe = token_card(token, "probe");
    let token_is_unit = probe.r#type == CardType::Unit;
    // R830.1.b (2026-10-09) — a gear token with [Deploy] (the Bomb,
    // R187.12) "may be played or created to any battlefield", and "only to
    // a battlefield": its controller chooses which, as a unit token's
    // controller chooses among theirs, and it is never made in a base.
    let deploys = !token_is_unit && probe.keywords.contains(&Keyword::Deploy);
    // Rek'Sai, Breacher — "Friendly units played from anywhere other than a
    // player's hand have [Accelerate]": a unit token is played (R185.2.a),
    // and from no hand, so each is offered R805.1.a's cost as it is played.
    // Firelights' Hideout — "the next unit you play this turn has
    // [Accelerate]": a unit token can be that unit (spent in `takeNextUnitRiders`).
    let accelerate = token_is_unit
        && (off_hand_grants_from(&current, &controller, "", Some(&CardType::Unit)).contains(&Keyword::Accelerate)
            || next_unit_keywords(&current, &controller).contains(&Keyword::Accelerate));
    let clean = without_answer(context);
    if accelerate && echoed_extra > 0 {
        // Start over with Zilean's answer used up, so what follows can ask.
        return execute(&current, &token_asked(effect, count, false), &clean);
    }
    // Heimerdinger, Academy Instructor — "If you would play a unit token to
    // a location while I'm at a battlefield, you may play a 3 [M] Mech unit
    // token to that same location instead." R369's replacement, and R371.2.b
    // a "may" one, so its controller is asked. Each token is its own play
    // (R185.2.a), so each is asked about on its own: several are taken one
    // at a time. It is asked before the token's place is chosen, which is
    // the same choice made in the other order: the Mech goes wherever the
    // token would have. A Mech is not offered a Mech.
    let swap_to = if token_is_unit && placing.is_none() && *token != TokenKind::Mech { token_swap_for(&current, &controller) } else { None };
    if swap_to.is_some() && swap_asked.is_none() && count > 0 {
        if count > 1 {
            return execute(&current, &Effect::Seq { steps: vec![token_asked(effect, 1, false), token_asked(effect, count - 1, false)] }, &clean);
        }
        return asks(
            &current,
            events,
            controller,
            DecisionPrompt::ChooseOne { legal: vec![TOKEN_SWAP.into(), "Decline".into()], may_fund: None },
            token_asked(effect, 1, true),
            clean,
        );
    }
    if swap_asked.is_some() && placing.is_none() && first_answer(context).is_some_and(|answer| answer == TOKEN_SWAP) {
        if let Some(swap_to) = swap_to {
            // The token played instead is the one the replacement names (R187.4's
            // Mech), and R375 has it inherit what the generating effect said
            // about the replaced play: "play a ready ..." enters ready, "give it
            // [Temporary]" and "it becomes a copy of ..." apply to the Mech. What
            // the replaced token is by definition (a Sprite's own [Temporary],
            // R187.2) is not inherited. Where it goes is unchanged.
            let mut swapped = token_asked(effect, 1, true);
            if let Effect::CreateToken { token, .. } = &mut swapped {
                *token = swap_to;
            }
            return execute(&current, &swapped, &clean);
        }
    }
    let home = base_of(controller);
    // "Here" for an activated ability, which resolves with no chain item to
    // have noted its source's place: where the source stands now.
    let source_at = context.source_location.clone().or_else(|| current.permanents.get(&context.source_id).map(|p| p.location.clone()));
    // Rally for War — "Play three ... tokens there": the battlefield the
    // effect chose (R184.2). One that is no battlefield names nowhere, so
    // nothing is played (R359.3.e.11).
    let there_id = at_target_index.and_then(|index| target_at(context, index));
    if at_target_index.is_some() && !there_id.is_some_and(|id| current.battlefields.contains_key(id)) {
        return done(current, events);
    }
    let named: Location = if let Some(there_id) = there_id {
        battlefield_at(there_id)
    } else {
        match (to, &source_at, &context.event_location, &context.move_origin) {
            (Some(EffectCreateTokenTo::SourceLocation), Some(at), _, _) => at.clone(),
            (Some(EffectCreateTokenTo::EventLocation), _, Some(at), _) => at.clone(),
            (Some(EffectCreateTokenTo::MoveOrigin), _, _, Some(at)) => at.clone(),
            _ => home,
        }
    };

    // R185.2.a / R355.2.a: a unit token whose effect names no location is
    // played to its controller's base or to a battlefield they control,
    // their choice, token by token ("You may play them to different
    // locations", Vanguard Armory's reminder). A gear token has no such
    // choice (R149.2: "Gear can only be played to a player's Base").
    let chosen = to.is_none() && at_target_index.is_none() && (token_is_unit || deploys);
    // R811.1.d.3: "If a hidden spell ... causes you to play a unit, you
    // must choose to play that unit at that battlefield."
    let hidden_at: Option<Str> = if chosen && token_is_unit { context.hidden_at.clone().filter(|id| current.battlefields.contains_key(id)) } else { None };
    // The battlefields its controller may pick besides their base.
    // R185.2.a: a token is played "following all the applicable steps for
    // playing a card", so a restriction on where its type may be played
    // binds it too (Rockfall Path, "Units can't be played here").
    let barred = |s: &GameState, place: &Location| -> bool {
        let probe_id = format!("token-{}-{}", token_str(token), s.tokens_created);
        let mut with_probe = s.clone();
        with_probe.cards.insert(probe_id.clone().into(), token_card(token, &probe_id).into());
        cannot_play(&with_probe, &controller, &probe_id, Some(place))
    };
    let open = |s: &GameState| -> Vec<Str> {
        if !(chosen && hidden_at.is_none()) {
            return Vec::new();
        }
        s.battlefield_order
            .iter()
            .filter(|id| {
                // R830.1.b.1 — a [Deploy] gear goes to any battlefield, "enemy
                // occupied and open" ones included; a unit to one it controls.
                (deploys
                    || s.battlefields.get(*id).is_some_and(|b| b.controller == Some(controller))
                    // Last Caress — the next unit played may go to any battlefield.
                    || (token_is_unit && next_unit_anywhere(s, &controller)))
                    && !barred(s, &battlefield_at(id))
            })
            .cloned()
            .collect()
    };
    // While placing, the answer says where the next one goes.
    let picked: Option<&Str> = if placing.is_some() { first_answer(context) } else { None };
    let mut plain = effect.clone();
    if let Effect::CreateToken { placing, extra_asked, .. } = &mut plain {
        *placing = None;
        *extra_asked = None;
    }
    let plain_count = |n: i64| -> Effect {
        let mut next = plain.clone();
        if let Effect::CreateToken { count, .. } = &mut next {
            *count = n;
        }
        next
    };

    for i in 0..count {
        // Each token is its own play: after one is placed, the rest start
        // over, so Zilean's "you may" and the location are asked again.
        // `together` ("to a single battlefield") is one choice for them all.
        if ((placing.is_some() && together.is_none()) || accelerate) && i > 0 {
            let rest = execute(&current, &plain_count(count - i), &clean);
            events.extend(rest.events);
            return EffectOutcome { state: rest.state, events, pause: rest.pause };
        }
        // A unit token always has its base to weigh against a battlefield; a
        // [Deploy] gear has only battlefields, so one of those is no choice.
        let open_now = open(&current);
        if placing.is_none() && open_now.len() > usize::from(deploys) {
            let mut legal = Vec::new();
            if !deploys {
                legal.push(controller_key.into());
            }
            legal.extend(open_now);
            let mut resume = plain_count(count);
            if let Effect::CreateToken { extra_asked, placing, .. } = &mut resume {
                *extra_asked = Some(True);
                *placing = Some(True);
            }
            return asks(&current, events, controller, DecisionPrompt::ChooseFromRevealed { legal, keep: 1, may_fund: None }, resume, clean);
        }
        let index = current.tokens_created;
        let token_id = format!("token-{}-{}", token_str(token), index);
        let card = token_card(token, &token_id);

        let wanted: Location = if let Some(hidden_at) = &hidden_at {
            battlefield_at(hidden_at)
        } else if let Some(picked) = picked.filter(|picked| (i == 0 || together.is_some()) && open_now.contains(*picked)) {
            battlefield_at(picked)
        } else if let Some(only) = open_now.first().filter(|_| deploys && chosen) {
            // The only battlefield it may go to, so nobody was asked.
            battlefield_at(only)
        } else {
            named.clone()
        };
        // R462.2.a — "If an effect would require a Unit be played to a
        // Battlefield with a Staged Combat or a Combat in Progress, where the
        // controller of the played unit is not a participant, instead the Unit
        // is played to its controller's Base." R462.2.b reassigns "here" with
        // it, which is what returning the Base here amounts to. Units only: a
        // [Deploy] gear is no party to the fight (R830.1.b.1).
        let location: Location = match &wanted {
            Location::Battlefield { id } if !deploys && closed_to_outsiders(&current, id, &controller) => base_of(controller),
            _ => wanted,
        };

        // R184.2 / R359.3.e.11: a token that cannot be played where its effect
        // puts it is not played at all, and the rest of the effect carries on.
        if barred(&current, &location) {
            continue;
        }
        // R830.1.b — "Play or create this only to a battlefield": with none
        // to go to (or an effect naming a base) it is not made.
        if deploys && !matches!(location, Location::Battlefield { .. }) {
            continue;
        }

        // Renata Glasc, Industrialist — "Your tokens enter ready" (R184.1).
        let exhausted = ready.is_none()
            // R149.1 — "Gear enter play Ready", and nothing that makes a Bomb
            // says otherwise. (Gold's makers print "exhausted", which is what
            // the default below stands for on a gear token.)
            && !deploys
            && !tokens_enter_ready(&current, &controller)
            // Bushwhack — "Friendly units enter ready this turn": token
            // units are played and enter too (R185.2.d's default replaced).
            && !(card.r#type == CardType::Unit
                && current.modifiers.iter().any(|m| m.target_id == controller_key && matches!(m.modification, Modification::UnitsEnterReady { .. })))
            // Magma Wurm, Wuju Master: "(Other) friendly units enter ready". A
            // token unit is a unit (R185.2.d), asked as any played unit is.
            && !(card.r#type == CardType::Unit && {
                let mut with_card = current.clone();
                with_card.cards.insert(token_id.clone().into(), card.clone().into());
                enters_ready(&with_card, &controller, &token_id, &EntersReadyContext { paid_additional_cost: None, shown_off: None, entry_location: Some(location.clone()), played_from: None })
            });
        // R355.1.a — the optional additional cost is chosen as it is played.
        // One that would enter ready anyway has nothing to buy.
        let mut accelerated = false;
        if accelerate && exhausted {
            let extra = context.play_extras.as_ref().and_then(|extras| extras.get(token_id.as_str())).copied();
            let Some(extra) = extra else {
                return asks(
                    &current,
                    events,
                    controller,
                    DecisionPrompt::ChooseOne { legal: vec!["pay".into(), "skip".into()], may_fund: Some(True) },
                    Effect::PlayExtraAnswered { card_id: token_id.into(), then: Box::new(token_asked(effect, count, false)), answer: context.answer.clone() },
                    clean,
                );
            };
            if extra {
                // R805.1.a — "[1][C]"; a domainless token's [C] can only be [A],
                // the fallback `ownDomainPower` makes for a card without one domain.
                let cost = Cost { energy: 1, power: IndexMap::default(), any_power: 1 };
                let mut seat = seat_of(&current, &controller);
                let left = spend(&seat.rune_pool, &cost, &PaymentPurpose::PlayCard { card_type: CardType::Unit, in_showdown: Some(current.showdown.is_some()) });
                // R356.2.b.1 — unpayable, it was never an option.
                if let Some(left) = left {
                    accelerated = true;
                    seat.rune_pool = left;
                    current.players.insert(controller_key.into(), seat);
                    events.push(GameEvent::CostPaid { player_id: controller, card_id: token_id.clone().into(), cost, for_ability: None });
                }
            }
        }

        current.tokens_created = index + 1;
        current.cards.insert(token_id.clone().into(), card.clone().into());
        current.permanents.insert(
            token_id.clone().into(),
            PermanentState {
                card_id: token_id.clone().into(),
                // R182/R183 — both come from whoever controlled this effect.
                controller,
                owner: Some(controller),
                exhausted: exhausted && !accelerated,
                location: location.clone(),
                damage: 0,
                designation: None,
                paid_additional_cost: if accelerated { Some(True) } else { None },
                paid_with: None,
                played_from: None,
                attached_to: None,
                detached_from: None,
                buffed: None,
                attached_this_turn: None,
                moves_this_turn: None,
                named_tag: None,
                banished_with: None,
                damaged_this_turn: None,
                damaged_by: None,
                spell_lethal: None,
                extra_buffs: None,
                stunned: None,
                empowered: None,
                empower_count: None,
                named_spell: None,
                linked_copy: None,
                shown_off: None,
            },
        );
        // R190.3.a.1 — "Units moving to or being played to a battlefield
        // apply Contested status", and a unit token is played (R185.2.a).
        if card.r#type == CardType::Unit {
            current.battlefields = contest_on_arrival(&current.battlefields, &location, &controller).into();
        }
        // R477.1.b — the copy is a trait-layer effect on the token, not a
        // rewrite of it, so it lives as a modifier like any other. R184.3's
        // granted keywords ride along the same way.
        if let Some(copy_source_id) = &copy_source_id {
            current.modifiers.push(modifier(
                format!("copy-{token_id}").into(),
                &token_id,
                Modification::CopyOf { layer: ModificationSetMightLayer::Trait, source_id: copy_source_id.clone() },
                Duration::Permanent,
            ));
        }
        for (n, keyword) in grants.as_deref().unwrap_or(&[]).iter().enumerate() {
            current.modifiers.push(modifier(
                format!("grant-{token_id}-{n}").into(),
                &token_id,
                Modification::GrantKeyword { layer: ModificationGrantKeywordLayer::Ability, keyword: *keyword, value: None, per: None },
                Duration::Permanent,
            ));
        }

        events.push(GameEvent::TokenCreated { player_id: controller, card_id: token_id.clone().into(), token: *token });

        // Nami, Headstrong, Sun Disc: "the next (time you play a) unit this
        // turn": a unit token is a unit played (R185.2.a), so it takes the
        // bonus exactly as `enterBoard` gives it to a card.
        let bonus = if card.r#type == CardType::Unit {
            current.modifiers.iter().find(|m| m.target_id == controller_key && matches!(m.modification, Modification::NextUnitPlayedBonus { .. })).cloned()
        } else {
            None
        };
        if let Some(bonus) = bonus {
            let ready_only = matches!(bonus.modification, Modification::NextUnitPlayedBonus { ready_only: Some(_), .. });
            current.modifiers.retain(|m| m.id != bonus.id);
            let mut entered = current.permanents[token_id.as_str()].clone();
            entered.exhausted = false;
            if !ready_only {
                entered.buffed = Some(True);
            }
            current.permanents.insert(token_id.clone().into(), entered);
            if !ready_only {
                events.push(GameEvent::Buffed { player_id: controller, card_id: token_id.clone().into() });
            }
        }
        // Boy Who Shattered Time, Last Caress — a unit token is "the next
        // unit you play" as surely as a card is (R185.2.a).
        if card.r#type == CardType::Unit {
            current = take_next_unit_riders(&current, &controller, &token_id);
        }

        // R185.2.a / R350.2: every card text that makes a token says "play",
        // and a token "can still be Played". So its arrival is a unit (or
        // gear) played: its own Play Effects (R383.4.a, [Weaponmaster] and
        // [Vision] included) and other cards' "when you play a unit" see it.
        // `token` keeps "when you play a card" away (R185: "Tokens are not
        // cards"). A Reflection's text withholds the copied card's play
        // effects ("I don't get that card's play effects").
        events.push(GameEvent::UnitPlayed {
            player_id: controller,
            card_id: token_id.into(),
            location: Some(location),
            from: None,
            token: Some(True),
            no_play_effects: if copy_source_id.is_some() { Some(True) } else { None },
        });
    }

    done(current, events)
}

/// `case "delay"`: TypeScript `engine/src/abilities.ts:4845-4871`.
pub fn op_delay(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Delay { at, effect: scheduled } = effect else { unreachable!() };
    let mut next = state.clone();
    next.delayed.push(DelayedEffect {
        id: format!("delayed-{}-{}", state.delayed.len(), context.source_id).into(),
        at: *at,
        controller: context.controller,
        source_id: context.source_id.clone(),
        effect: (**scheduled).clone(),
        // R355.5 — the choices were made when this was scheduled.
        targets: context.targets.clone(),
        // R359.3.f.3 — what the trigger read off its condition stays linked.
        event_location: context.event_location.clone(),
    });
    done(next, vec![GameEvent::EffectScheduled { player_id: context.controller, card_id: context.source_id.clone(), at: *at }])
}

/// `case "recall"`: TypeScript `engine/src/abilities.ts:4872-4893`.
pub fn op_recall(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Recall { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };

    let to = controller_of(state, target_id);
    let mut next = state.clone();
    next.permanents.insert(target_id.clone(), PermanentState { location: base_of(to), ..permanent.clone() });
    done(next, vec![GameEvent::UnitRecalled { player_id: to, card_id: target_id.clone() }])
}

/// `case "returnToHand"`: TypeScript `engine/src/abilities.ts:4894-4956`.
pub fn op_return_to_hand(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ReturnToHand { target_index } = effect else { unreachable!() };
    let target_id = target_at(context, *target_index);
    let permanent = target_id.and_then(|id| state.permanents.get(id));
    // Swift Scout — "…into your hand from your Champion Zone". R108.3.d's
    // zone is not the board, so it is a move between two of a player's own
    // zones rather than a permanent leaving play.
    let waiting = match (target_id, permanent) {
        (Some(id), None) => state.turn_order.iter().find(|seat| state.players.get(player_key(seat)).is_some_and(|p| p.champion.as_ref() == Some(id))).copied(),
        _ => None,
    };
    if let (Some(target_id), Some(waiting)) = (target_id, waiting) {
        let mut seat = seat_of(state, &waiting);
        seat.champion = None;
        seat.hand.push(target_id.clone());
        return done(with_seat(state, &waiting, seat), vec![GameEvent::ReturnedToHand { player_id: waiting, card_id: target_id.clone(), from: None }]);
    }
    // Pack of Wonders — a facedown card returned to its owner's hand. R421.4: it
    // is revealed as it changes zones (`own_facedown` has already ruled out one
    // that cannot be).
    let hidden = target_id.and_then(|id| crate::hidden::every_facedown(state).into_iter().find(|entry| entry.card_id == *id));
    if let (Some(target_id), Some(hidden)) = (target_id, hidden) {
        let shown = crate::hidden::reveal_facedown(state, target_id, &hidden.battlefield_id, &hidden.controller);
        let out = crate::hidden::clear_facedown(&shown.state, &hidden.battlefield_id, Some(target_id));
        let mut seat = seat_of(&out, &hidden.controller);
        seat.hand.push(target_id.clone());
        let mut events = shown.events;
        events.push(GameEvent::ReturnedToHand { player_id: hidden.controller, card_id: target_id.clone(), from: None });
        return done(with_seat(&out, &hidden.controller, seat), events);
    }
    let (Some(target_id), Some(permanent)) = (target_id, permanent) else { return unchanged(state) };
    // Gangplank, Naval — "would … return me to hand, give me +3 [M] instead".
    if let Some(pumped) = harm_replaced(state, target_id, context) {
        return pumped;
    }
    // R56 — it is the *owner's* hand, not the current controller's.
    let owner = owner_of(permanent);
    // R186.1 — "If a token is put into any Non-Board Zone besides the
    // chain, it ceases to exist immediately after moving to its new zone."
    // A token bounced by Gust or Star-Crossed is gone, not a card in hand
    // that can be played again.
    let token = state.cards.get(target_id).is_some_and(|card| card.is_token.is_some());
    let mut seat = seat_of(state, &owner);
    if !token {
        seat.hand.push(target_id.clone());
    }
    let mut next = with_seat(state, &owner, seat);
    next.permanents.shift_remove(target_id);
    done(next, vec![GameEvent::ReturnedToHand { player_id: owner, card_id: target_id.clone(), from: Some(permanent.location.clone()) }])
}

/// `case "banish"`: TypeScript `engine/src/abilities.ts:4957-4986`.
pub fn op_banish(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Banish { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };
    let owner = owner_of(permanent);
    // R186.1 — a banished token ceases to exist rather than landing.
    let token = state.cards.get(target_id).is_some_and(|card| card.is_token.is_some());
    let mut seat = seat_of(state, &owner);
    if !token {
        seat.banished.push(target_id.clone());
    }
    let mut next = with_seat(state, &owner, seat);
    next.permanents.shift_remove(target_id);
    done(next, vec![GameEvent::Banished { player_id: owner, card_id: target_id.clone() }])
}

/// `case "recyclePermanent"`: TypeScript `engine/src/abilities.ts:4987-5017`.
///
/// Elnuk Herd — "recycle me": R416.1, off the board to the bottom of its
/// owner's Main Deck. `execute` drops what was tracked on it (R124).
pub fn op_recycle_permanent(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::RecyclePermanent { target_index } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };
    // R416.1.c — "Each player Recycles cards to their own Main Deck".
    let owner = owner_of(permanent);
    // R186.1 — a recycled token ceases to exist rather than landing.
    let token = state.cards.get(target_id).is_some_and(|card| card.is_token.is_some());
    let mut seat = seat_of(state, &owner);
    if !token {
        seat.main_deck.push(target_id.clone());
    }
    let mut next = with_seat(state, &owner, seat);
    next.permanents.shift_remove(target_id);
    done(next, vec![GameEvent::CardRecycled { player_id: owner, card_id: target_id.clone() }])
}

/// `case "banishZones"`: TypeScript `engine/src/abilities.ts:5018-5038`.
///
/// Endless Riches — "banish your hand and trash". R427: straight to
/// Banishment, which is neither a discard nor anything a trash watches.
pub fn op_banish_zones(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishZones { zones } = effect else { unreachable!() };
    let mut seat = seat_of(state, &context.controller);
    let mut moved: Vec<Str> = Vec::new();
    for zone in zones {
        moved.extend(match zone {
            EffectBanishZonesZones::Hand => seat.hand.iter().cloned(),
            EffectBanishZonesZones::Trash => seat.trash.iter().cloned(),
        });
    }
    if moved.is_empty() {
        return unchanged(state);
    }
    if zones.contains(&EffectBanishZonesZones::Hand) {
        seat.hand = Vec::new().into();
    }
    if zones.contains(&EffectBanishZonesZones::Trash) {
        seat.trash = Vec::new().into();
    }
    seat.banished.extend(moved.iter().cloned());
    let events = moved.into_iter().map(|card_id| GameEvent::Banished { player_id: context.controller, card_id }).collect();
    done(with_seat(state, &context.controller, seat), events)
}

/// `case "ready", case "buff", case "stun"`: TypeScript `engine/src/abilities.ts:5039-5127`.
pub fn op_ready(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let target_index = match effect {
        Effect::Ready { target_index } | Effect::Buff { target_index } | Effect::Stun { target_index } => *target_index,
        _ => unreachable!(),
    };
    let is_ready = matches!(effect, Effect::Ready { .. });
    let is_buff = matches!(effect, Effect::Buff { .. });
    let is_stun = matches!(effect, Effect::Stun { .. });
    let target_id = target_at(context, target_index);
    let permanent = target_id.and_then(|id| state.permanents.get(id));
    // Jayce, Brilliant Inventor — "ready something": a rune or a Legend is
    // chosen like a permanent (`orRune`, `orLegend`) and readied where its
    // status is kept. R414.1 — readying a ready object does nothing.
    if let (true, Some(target_id), None) = (is_ready, target_id, permanent) {
        if let Some(rune) = state.runes.get(target_id) {
            if !rune.exhausted {
                return unchanged(state);
            }
            let mut next = state.clone();
            next.runes.insert(target_id.clone(), RuneState { exhausted: false, ..rune.clone() });
            return done(next, vec![GameEvent::ObjectReadied { player_id: context.controller, card_id: target_id.clone() }]);
        }
        // Any legend in a Legend Zone, one Neeko added included (R107.4.d.1).
        if legend_seat(state, Some(target_id)).is_some() {
            if !legend_exhausted(state, target_id) {
                return unchanged(state);
            }
            return done(
                with_legend_status(state, target_id, &WithLegendStatusStatus { exhausted: Some(false), empowered: None }),
                vec![GameEvent::ObjectReadied { player_id: context.controller, card_id: target_id.clone() }],
            );
        }
    }
    let (Some(target_id), Some(permanent)) = (target_id, permanent) else { return unchanged(state) };

    // Maduli the Gatekeeper — "I can't be readied"; Mageseeker Warden —
    // "spells and abilities can't ready enemy units and gear". This is a
    // spell or ability doing it, which is the half the Warden restricts;
    // R315.1's Awaken asks the same question without that flag.
    if is_ready && restricted(state, target_id, &RestrictedAction::BeReadied, Some(&RestrictedContext { actor: None, to: None, by_spell_or_ability: Some(true), awaken: None })) {
        return unchanged(state);
    }

    // R415.1.c, R426.1.b.1, R423.1.a.1 — all three are no-ops on a unit that
    // is already in the target state, and R426.1.c makes that observable:
    // "if it was buffed this way" is false, so a linked effect will not fire.
    // Lee Sin, Ascetic "can have any number of buffs": another one counts.
    if is_buff
        && permanent.buffed.is_some()
        && abilities_of(state, target_id).iter().any(|a| matches!(a, Ability::Passive { modification, .. } if matches!(&**modification, Modification::UnlimitedBuffs { .. })))
    {
        let mut next = state.clone();
        next.permanents.insert(target_id.clone(), PermanentState { extra_buffs: Some(permanent.extra_buffs.unwrap_or(0) + 1), ..permanent.clone() });
        return done(next, vec![GameEvent::Buffed { player_id: context.controller, card_id: target_id.clone() }]);
    }
    let already = (is_ready && !permanent.exhausted) || (is_buff && permanent.buffed.is_some()) || (is_stun && permanent.stunned.is_some());
    if already {
        return unchanged(state);
    }
    // Gangplank, Naval — "would stun me … give me +3 [M] instead".
    if is_stun {
        if let Some(pumped) = harm_replaced(state, target_id, context) {
            return pumped;
        }
    }

    let mut updated = permanent.clone();
    let event = if is_ready {
        updated.exhausted = false;
        GameEvent::ObjectReadied { player_id: context.controller, card_id: target_id.clone() }
    } else if is_buff {
        updated.buffed = Some(True);
        GameEvent::Buffed { player_id: context.controller, card_id: target_id.clone() }
    } else {
        updated.stunned = Some(True);
        GameEvent::Stunned { player_id: context.controller, card_id: target_id.clone() }
    };
    let mut changed = state.clone();
    changed.permanents.insert(target_id.clone(), updated);
    done(changed, vec![event])
}

/// The end of `moveUnit`, on both of its paths: the restriction, the toll, the move.
fn finish_move(state: &GameState, context: &EffectContext, target_id: &str, permanent: &PermanentState, to: Location, mover: PlayerId) -> EffectOutcome {
    // R359.3.e.6 — a move a restriction forbids ("they can't move it this
    // turn") is ignored, even when a spell does the moving: the rules'
    // own example is Ride the Wind on a unit that can't leave.
    if movement_restricted(state, target_id, Some(&to), Some(&context.controller)) {
        return unchanged(state);
    }
    // Gravity Field — the mover pays to move a unit there, or it stays;
    // once for a move of several units (R204.4, `tollPaid`).
    let toll = if context.toll_paid.is_some() { Some(PayMoveTaxResult { state: state.clone(), events: Vec::new() }) } else { pay_move_tax(state, &to, &context.controller) };
    let Some(toll) = toll else { return unchanged(state) };
    let mut next = toll.state;
    next.permanents.insert(target_id.into(), PermanentState { location: to.clone(), ..permanent.clone() });
    next.battlefields = contest_on_arrival(&next.battlefields, &to, &mover).into();
    let mut events = toll.events;
    events.push(GameEvent::UnitMoved { player_id: mover, card_id: target_id.into(), from: permanent.location.clone(), to, by: Some(context.controller), gear: None });
    done(next, events)
}

/// `case "moveUnit"`: TypeScript `engine/src/abilities.ts:5128-5277`.
pub fn op_move_unit(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveUnit { target_index, to: move_to, at_target_index, via_base } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };
    // Moonfall's "that battlefield" — one of the spell's own choices, so it
    // arrives as an index rather than being worked out here. A choice that
    // named nothing leaves the unit where it is, which is what R355.8's
    // declined optional target amounts to.
    let marker: Option<&Location> = match (move_to, at_target_index) {
        (EffectMoveUnitTo::UnitLocation, Some(at)) => target_at(context, *at).and_then(|id| state.permanents.get(id)).map(|p| &p.location),
        _ => None,
    };
    let chosen: Option<&Str> = match (move_to, at_target_index, marker) {
        (EffectMoveUnitTo::ChosenBattlefield, Some(at), _) => target_at(context, *at),
        (_, _, Some(Location::Battlefield { id })) => Some(id),
        _ => None,
    };
    if matches!(move_to, EffectMoveUnitTo::ChosenBattlefield | EffectMoveUnitTo::UnitLocation) {
        let Some(chosen) = chosen.filter(|id| state.battlefields.contains_key(*id)) else { return unchanged(state) };
        // R446.1 — a Move is a change of position: Charm naming the
        // battlefield the unit already stands at moves nothing.
        if matches!(&permanent.location, Location::Battlefield { id } if id == chosen) {
            return unchanged(state);
        }
    }

    let mover = controller_of(state, target_id);
    // Ride the Wind — a `location` choice: a battlefield, or the mover's own
    // base named by its controller. R446.1 makes a Move a change of
    // position, so a destination it already stands at moves nothing.
    if matches!(move_to, EffectMoveUnitTo::ChosenLocation) {
        let named = at_target_index.and_then(|at| target_at(context, at));
        let place = named.and_then(|named| location_named_by(state, named, &mover));
        let Some(place) = place.filter(|place| !same_location(place, &permanent.location)) else { return unchanged(state) };
        if via_base.is_some() && matches!(place, Location::Battlefield { .. }) && matches!(permanent.location, Location::Battlefield { .. }) {
            return unchanged(state);
        }
        let to: Location = match &place {
            Location::Battlefield { id } if closed_to_outsiders(state, id, &mover) => base_of(mover),
            _ => place,
        };
        // R447.2.c's recall of a unit already in its base goes nowhere.
        if same_location(&to, &permanent.location) {
            return unchanged(state);
        }
        return finish_move(state, context, target_id, permanent, to, mover);
    }
    let named: Option<&Location> = match move_to {
        EffectMoveUnitTo::EventLocation => context.event_location.as_ref(),
        EffectMoveUnitTo::SourceLocation => context.source_location.as_ref(),
        _ => None,
    };
    // A destination the effect names but cannot resolve is not an excuse to
    // pick a different one. "Move an enemy unit to that battlefield" once
    // fell through to *the unit's own base* when the battlefield could not
    // be worked out, which is a different effect wearing the same name.
    if chosen.is_none() && !matches!(move_to, EffectMoveUnitTo::Base) && named.is_none() {
        return unchanged(state);
    }
    let wanted: Location = match (chosen, named) {
        (Some(chosen), _) => battlefield_at(chosen),
        (None, Some(named)) => named.clone(),
        (None, None) => base_of(mover),
    };
    // R447.2.c — "If an action would require a Move that would cause a Unit
    // to become present in a Location where it cannot move for any reason …
    // it instead Recalls." A recall goes to the controller's Base (R455).
    let to: Location = match &wanted {
        Location::Battlefield { id } if closed_to_outsiders(state, id, &mover) => base_of(mover),
        _ => wanted,
    };
    // R446.1 — a Move is a permanent "changing its position from any space
    // on the Board to another space" (R420.1: "between two Locations"). A
    // destination the unit already stands at is no Move: nothing happens,
    // no `unitMoved` is reported, and nothing that waits for a move sees
    // one (Apprentice Smith drew off "moves" from its base to its base).
    // Checked here for every way an effect names a destination (the base,
    // "here", "there", a recall in place of a closed battlefield).
    if same_location(&to, &permanent.location) {
        return unchanged(state);
    }
    finish_move(state, context, target_id, permanent, to, mover)
}

/// `case "kill"`: TypeScript `engine/src/abilities.ts:5278-5328`.
pub fn op_kill(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::Kill { target_index, controller_draws, controller_then, replacement_asked } = effect else { unreachable!() };
    let Some(target_id) = target_at(context, *target_index) else { return unchanged(state) };
    if !state.permanents.contains_key(target_id) {
        return unchanged(state);
    }
    // Mordekaiser, Twice Slain — "you may kill a friendly unit to … instead":
    // a replacement that names what pays for it is a choice its controller
    // makes (R371.2.b, R372), so the kill stops to ask before anything dies
    // (R370.1.c). The answer is kept for the kill below.
    let paid_choice = if replacement_asked.is_some() { None } else { paid_death_choice(state, target_id, None) };
    if let Some(paid_choice) = paid_choice {
        let mut resume = effect.clone();
        if let Effect::Kill { replacement_asked, .. } = &mut resume {
            *replacement_asked = Some(True);
        }
        return asks(
            state,
            Vec::new(),
            controller_of(state, target_id),
            DecisionPrompt::OrderReplacements { subject: target_id.clone(), legal: paid_choice.legal, kills: Some(paid_choice.kills) },
            resume,
            context.clone(),
        );
    }
    let answered = if replacement_asked.is_some() { first_answer(context) } else { None };
    let mut picks: IndexMap<Str, Str> = IndexMap::default();
    if let Some(answered) = answered {
        picks.insert(target_id.clone(), answered.clone());
    }
    // The answer was this kill's; what follows it (Detonate's draw, An
    // Offer You Can't Refuse's token) asks its own questions afresh.
    let context = if replacement_asked.is_some() { without_answer(context) } else { context.clone() };
    // Immortal Phoenix — "when you kill a unit with a spell": noted on the unit.
    let state = mark_spell_kill(state, target_id, &context, state.permanents[target_id].damage);
    let ids = std::slice::from_ref(target_id);
    if controller_draws.is_none() && controller_then.is_none() {
        return killed_outcome(kill_units_unasked(&state, ids, Some(&picks)));
    }
    // Detonate — "Kill a gear. Its controller draws 2." Whoever controlled
    // it as it died, noted before the kill takes it off the board.
    let its = controller_of(&state, target_id);
    let killed = kill_units_unasked(&state, ids, Some(&picks));
    // An Offer You Can't Refuse — "Its controller plays a Gold gear token
    // exhausted." A linked instruction (R359.3.e.14): it reads the gear's
    // controller, and it still happens if the kill was replaced (a negated
    // instruction does not negate what follows, 2026-10-09).
    if let Some(then) = controller_then {
        let then = execute(&killed.state, then, &EffectContext { controller: its, ..context.clone() });
        let mut events = killed.events;
        events.extend(then.events);
        return EffectOutcome { state: then.state, events, pause: then.pause };
    }
    let Some(draws) = controller_draws else { return killed_outcome(killed) };
    // Vendetta FAQ (2026-08-14): a unit another effect has taken off the board
    // in place of its death (Smite's banish) has no controller left to read,
    // so nobody draws. One whose death was replaced but who stands on the
    // board (Zhonya's Hourglass), and one that died, still have one.
    if !killed.state.permanents.contains_key(target_id)
        && !killed.events.iter().any(|event| matches!(event, GameEvent::UnitKilled { card_id, .. } if card_id == target_id))
    {
        return killed_outcome(killed);
    }
    let drawn = draw_cards(&killed.state, &its, *draws);
    let mut events = killed.events;
    events.extend(drawn.events);
    done(drawn.state, events)
}

/// `case "killSelf"`: TypeScript `engine/src/abilities.ts:5329-5346`.
pub fn op_kill_self(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillSelf { replacement_asked } = effect else { unreachable!() };
    if !state.permanents.contains_key(&context.source_id) {
        return unchanged(state);
    }
    let ids = std::slice::from_ref(&context.source_id);
    // Mordekaiser, Twice Slain — "Kill me" ([Temporary], "Kill me at end of
    // turn", Noxian Guillotine) is a kill like any other: his controller is
    // asked first, as `kill` asks (R371.2.a, R372).
    if replacement_asked.is_none() {
        if let Some(asked) = death_question(state, ids, &IndexMap::default()) {
            return EffectOutcome {
                state: state.clone(),
                events: Vec::new(),
                pause: Some(EffectPause { decision: asked.decision, resume: Effect::KillSelf { replacement_asked: Some(True) }, context: context.clone() }),
            };
        }
        // R372 orders the replacements; it does not cancel the death. Nobody
        // can be asked here, so the first offered is taken, as `kill` does.
        return killed_outcome(kill_units_unasked(state, ids, None));
    }
    let mut picks: IndexMap<Str, Str> = IndexMap::default();
    if let Some(answered) = first_answer(context) {
        picks.insert(context.source_id.clone(), answered.clone());
    }
    killed_outcome(kill_units_unasked(state, ids, Some(&picks)))
}

/// `case "killBatch"`: TypeScript `engine/src/abilities.ts:5347-5363`.
pub fn op_kill_batch(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillBatch { ids, picks: given_picks, asking, mark_spell_kills, first_offered } = effect else { unreachable!() };
    let clean = without_answer(context);
    let mut picks: IndexMap<Str, Str> = given_picks.clone().unwrap_or_default();
    if let (Some(asking), Some(said)) = (asking, first_answer(context)) {
        picks.insert(asking.clone(), said.clone());
    }
    let ids: Vec<Str> = ids.iter().filter(|id| state.permanents.contains_key(*id)).cloned().collect();
    if let Some(asked) = death_question(state, &ids, &picks) {
        let mut resume = effect.clone();
        if let Effect::KillBatch { picks: written, asking, .. } = &mut resume {
            *written = Some(picks);
            *asking = Some(asked.card_id);
        }
        return EffectOutcome { state: state.clone(), events: Vec::new(), pause: Some(EffectPause { decision: asked.decision, resume, context: clean }) };
    }
    let mut current = state.clone();
    if mark_spell_kills.is_some() {
        for id in &ids {
            let damage = current.permanents[id].damage;
            current = mark_spell_kill(&current, id, &clean, damage);
        }
    }
    if first_offered.is_some() {
        kill_taking_first(&current, &ids, &picks)
    } else {
        killed_outcome(kill_units_unasked(&current, &ids, Some(&picks)))
    }
}

/// `case "killAllUnits"`: TypeScript `engine/src/abilities.ts:5364-5377`.
pub fn op_kill_all_units(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillAllUnits {} = effect else { unreachable!() };
    let all: Vec<Str> = state.permanents.values().filter(|p| is_unit(state, &p.card_id)).map(|p| p.card_id.clone()).collect();
    // Mordekaiser, Twice Slain — his controller is asked before they all die
    // (R373.1.a: a unit he kills to pay may be one dying here anyway).
    if death_question(state, &all, &IndexMap::default()).is_some() {
        return execute(state, &Effect::KillBatch { ids: all, picks: None, asking: None, mark_spell_kills: None, first_offered: Some(True) }, context);
    }
    // R372 — when two replacements contend for one death its controller
    // orders them; resolving one at a time, the first offered is taken.
    kill_taking_first(state, &all, &IndexMap::default())
}

/// `case "killOthersNamedHere"`: TypeScript `engine/src/abilities.ts:5378-5394`.
pub fn op_kill_others_named_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillOthersNamedHere { name } = effect else { unreachable!() };
    let Some(here) = state.permanents.get(&context.source_id).map(|p| &p.location).or(context.source_location.as_ref()) else { return unchanged(state) };
    let others: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| {
            p.card_id != context.source_id
                && state.cards.get(&p.card_id).is_some_and(|card| card.name == *name)
                && same_location(&p.location, here)
                && controller_of(state, &p.card_id) == context.controller
        })
        .map(|p| p.card_id.clone())
        .collect();
    if others.is_empty() {
        return unchanged(state);
    }
    // R412 — one kill of them all; R372's ordering cannot be asked here.
    killed_outcome(kill_units_unasked(state, &others, None))
}

/// `case "becomeUnitGear"`: TypeScript `engine/src/abilities.ts:5395-5435`.
pub fn op_become_unit_gear(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BecomeUnitGear { target_index } = effect else { unreachable!() };
    let gear_id = target_at(context, *target_index);
    let gear = gear_id.and_then(|id| state.permanents.get(id));
    // The choice that would have been made is still made: a previous unit
    // gear of this source's stops being one even if the new one is gone.
    let mut current = end_unit_gears_of(state, &context.source_id, gear_id.map(Str::as_str));
    let (Some(gear_id), Some(gear)) = (gear_id, gear) else { return done(current, Vec::new()) };
    if current.cards.get(gear_id).map(|card| card.r#type) != Some(CardType::Gear) {
        return done(current, Vec::new());
    }
    // Choosing the gear that already is this source's unit gear changes nothing.
    if is_unit(&current, gear_id) {
        return done(current, Vec::new());
    }
    // "Might equal to its Energy cost": the cost it has now (R477.1).
    let might = chars(&current, gear_id).cost.energy;
    let mut events: Vec<GameEvent> = Vec::new();
    let mut placed = current.permanents.get(gear_id).unwrap_or(gear).clone();
    // R143.5.b — it detaches as it becomes a unit, staying where it is.
    if let Some(host) = placed.attached_to.take() {
        events.push(GameEvent::Detached { player_id: controller_of(&current, gear_id), card_id: gear_id.clone(), from_card_id: host });
    }
    let controller = controller_of(&current, gear_id);
    let location = placed.location.clone();
    current.permanents.insert(gear_id.clone(), placed);
    let id = format!("unitGear-{}-{}", current.modifiers.len(), gear_id);
    current.modifiers.push(modifier(
        id.into(),
        gear_id,
        Modification::BecomeUnit { layer: ModificationSetMightLayer::Trait, might, by: context.source_id.clone() },
        Duration::Permanent,
    ));
    // R190.3.a — a unit at a battlefield its controller does not control
    // applies Contested there.
    current.battlefields = contest_on_arrival(&current.battlefields, &location, &controller).into();
    done(current, events)
}

/// `case "killAnyNumber"`: TypeScript `engine/src/abilities.ts:5436-5462`.
pub fn op_kill_any_number(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::KillAnyNumber { among, then, picked } = effect else { unreachable!() };
    let legal = legal_targets(state, &context.controller, among, Some(&context.source_id), None, None, None, None);
    if picked.is_none() {
        if legal.is_empty() {
            return unchanged(state);
        }
        let mut resume = effect.clone();
        if let Effect::KillAnyNumber { picked, .. } = &mut resume {
            *picked = Some(True);
        }
        return asks(
            state,
            Vec::new(),
            context.controller,
            // "Any number": every subset, none included (R355.13).
            DecisionPrompt::ChooseUnitsWithin { legal, max_might: 9_007_199_254_740_991 },
            resume,
            context.clone(),
        );
    }
    let chosen = distinct(context.answer.as_deref().unwrap_or(&[]).iter().filter(|id| legal.contains(id)).cloned());
    if chosen.is_empty() {
        return unchanged(state);
    }
    let killed = kill_units_unasked(state, &chosen, None);
    // "That many": the ones that died, a replaced death not among them.
    let died = chosen.iter().filter(|id| !killed.state.permanents.contains_key(*id)).count() as i64;
    let Some(then) = then.as_ref().filter(|_| died != 0) else { return killed_outcome(killed) };
    let counted = with_count(then, died);
    let rest = execute(&killed.state, &counted, &without_answer(context));
    let mut events = killed.events;
    events.extend(rest.events);
    EffectOutcome { state: rest.state, events, pause: rest.pause }
}

/// `case "banishThenReplayMany"`: TypeScript `engine/src/abilities.ts:5463-5521`.
pub fn op_banish_then_replay_many(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishThenReplayMany { picked } = effect else { unreachable!() };
    let x = context.paid_x.unwrap_or(0);
    let mine: Vec<Str> = state.permanents.values().filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == context.controller).map(|p| p.card_id.clone()).collect();
    if x <= 0 || mine.is_empty() {
        return unchanged(state);
    }
    // "That many": all of them when there are no more than that; otherwise
    // its controller picks which, exactly that many.
    let picked: Vec<Str> = if mine.len() as i64 <= x {
        mine
    } else if picked.is_some() {
        let answered = distinct(context.answer.as_deref().unwrap_or(&[]).iter().filter(|id| mine.contains(id)).cloned());
        if answered.len() as i64 != x {
            mine[..x as usize].to_vec()
        } else {
            answered
        }
    } else {
        return asks(
            state,
            Vec::new(),
            context.controller,
            DecisionPrompt::ChooseFromRevealed { legal: mine, keep: x, may_fund: None },
            Effect::BanishThenReplayMany { picked: Some(True) },
            context.clone(),
        );
    };
    // R427 — banished together. R719.5: what was attached to one detaches
    // and stays (the cleanup recalls loose gear, R149.3). R186.1: a token
    // ceases to exist and is not played back.
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let mut left: Vec<EffectReplayBanishedLeft> = Vec::new();
    for card_id in &picked {
        let Some(permanent) = current.permanents.get(card_id).cloned() else { continue };
        let owner = owner_of(&permanent);
        current.permanents.shift_remove(card_id);
        for other in current.permanents.values_mut() {
            if other.attached_to.as_ref() == Some(card_id) {
                other.attached_to = None;
            }
        }
        let token = current.cards.get(card_id).is_some_and(|card| card.is_token.is_some());
        let mut seat = seat_of(&current, &owner);
        if !token {
            seat.banished.push(card_id.clone());
        }
        current.players.insert(player_key(&owner).into(), seat);
        events.push(GameEvent::Banished { player_id: owner, card_id: card_id.clone() });
        if !token {
            left.push(EffectReplayBanishedLeft { card_id: card_id.clone(), owner, from: permanent.location.clone() });
        }
    }
    // R124.1 — each comes back a new object.
    current = forget_objects(&current, &picked);
    if left.is_empty() {
        return done(current, events);
    }
    let rest = execute(&current, &Effect::ReplayBanished { left, next: None, place: None, asking: None }, &without_answer(context));
    events.extend(rest.events);
    EffectOutcome { state: rest.state, events, pause: rest.pause }
}

/// `case "replayBanished"`: TypeScript `engine/src/abilities.ts:5522-5597`.
pub fn op_replay_banished(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::ReplayBanished { left, next: given_next, place: given_place, asking } = effect else { unreachable!() };
    // Only what is still in its owner's Banishment can be played back.
    let left: Vec<EffectReplayBanishedLeft> = left.iter().filter(|entry| state.players.get(player_key(&entry.owner)).is_some_and(|seat| seat.banished.contains(&entry.card_id))).cloned().collect();
    if left.is_empty() {
        return unchanged(state);
    }
    let Some(owner) = turn_order_from(state, &state.turn.player).into_iter().find(|id| left.iter().any(|entry| entry.owner == *id)) else { return unchanged(state) };
    let theirs: Vec<&EffectReplayBanishedLeft> = left.iter().filter(|entry| entry.owner == owner).collect();
    let answer = first_answer(context);
    let clean = without_answer(context);
    let next: Str = match given_next.as_ref().filter(|next| theirs.iter().any(|entry| entry.card_id == **next)) {
        Some(next) => next.clone(),
        None => {
            if theirs.len() == 1 {
                theirs[0].card_id.clone()
            } else if let Some(answer) = answer.filter(|answer| matches!(asking, Some(EffectReplayBanishedAsking::Unit)) && theirs.iter().any(|entry| entry.card_id == **answer)) {
                answer.clone()
            } else {
                // "You choose the order" — each owner, of their own units.
                return asks(
                    state,
                    Vec::new(),
                    owner,
                    DecisionPrompt::ChooseFromRevealed { legal: theirs.iter().map(|entry| entry.card_id.clone()).collect(), keep: 1, may_fund: None },
                    Effect::ReplayBanished { left: left.clone(), next: None, place: None, asking: Some(EffectReplayBanishedAsking::Unit) },
                    clean,
                );
            }
        }
    };
    let entry = theirs.iter().find(|each| each.card_id == next).expect("the next card is one of theirs");
    // "To the same location or to their base": a battlefield it stood at is
    // a choice; a base can only be the owner's own (R56).
    let same: Option<&Str> = match &entry.from {
        Location::Battlefield { id } if state.battlefields.contains_key(id) => Some(id),
        _ => None,
    };
    let owner_key = player_key(&owner);
    let place: Str = match given_place {
        Some(place) => place.clone(),
        None => match same {
            None => owner_key.into(),
            Some(same) => {
                if let Some(answer) = answer.filter(|answer| matches!(asking, Some(EffectReplayBanishedAsking::Place)) && (*answer == same || *answer == owner_key)) {
                    answer.clone()
                } else {
                    return asks(
                        state,
                        Vec::new(),
                        owner,
                        DecisionPrompt::ChooseFromRevealed { legal: vec![same.clone(), owner_key.into()], keep: 1, may_fund: None },
                        Effect::ReplayBanished { left: left.clone(), next: Some(next), place: None, asking: Some(EffectReplayBanishedAsking::Place) },
                        clean,
                    );
                }
            }
        },
    };
    // R462.2.a — a battlefield whose fight it has no part in sends it home.
    let destination: Location = match same {
        Some(same) if place == *same && !closed_to_outsiders(state, same, &owner) => battlefield_at(same),
        _ => base_of(owner),
    };
    let settled = Effect::ReplayBanished { left: left.clone(), next: Some(next.clone()), place: Some(place), asking: None };
    // R419.3.b / R355.1.a — its optional additional cost is offered again.
    if let Some(ask) = ask_play_extra(state, &clean, &settled, &next, Some(&owner)) {
        return ask;
    }
    let extra = pay_chosen_extra(state, &clean, &next, &PlaySource::Banished, Some(&owner));
    let mut seat = seat_of(&extra.state, &owner);
    seat.banished.retain(|id| *id != next);
    let out = with_seat(&extra.state, &owner, seat);
    let entered = enter_board(
        &out,
        &owner,
        &next,
        &destination,
        &EnterBoardOptions { played_from: PlaySource::Banished, paid_additional_cost: if extra.paid { Some(true) } else { None }, shown_off: None },
    );
    let remaining: Vec<EffectReplayBanishedLeft> = left.iter().filter(|each| each.card_id != next).cloned().collect();
    let mut played = extra.events;
    played.extend(entered.events);
    if remaining.is_empty() {
        return done(entered.state, played);
    }
    let rest = execute(&entered.state, &Effect::ReplayBanished { left: remaining, next: None, place: None, asking: None }, &clean);
    played.extend(rest.events);
    EffectOutcome { state: rest.state, events: played, pause: rest.pause }
}

/// `case "moveGear"`: TypeScript `engine/src/abilities.ts:5598-5629`.
pub fn op_move_gear(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::MoveGear { target_index, at_target_index } = effect else { unreachable!() };
    let Some(gear_id) = target_at(context, *target_index) else { return unchanged(state) };
    let Some(gear) = state.permanents.get(gear_id) else { return unchanged(state) };
    let Some(battlefield_id) = target_at(context, *at_target_index).filter(|id| state.battlefields.contains_key(*id)) else { return unchanged(state) };
    // A gear that is a unit as well moves as a unit does: it contests where
    // it arrives (R190.3.a) and answers to what restricts a unit's move.
    if is_unit(state, gear_id) {
        return execute(
            state,
            &Effect::MoveUnit { target_index: *target_index, to: EffectMoveUnitTo::ChosenBattlefield, at_target_index: Some(*at_target_index), via_base: None },
            context,
        );
    }
    // R718.5.c — an Attached card "cannot be moved separately".
    if gear.attached_to.is_some() {
        return unchanged(state);
    }
    let to = battlefield_at(battlefield_id);
    // R446.1 — a Move is a change of position; where it already is, is none.
    if same_location(&to, &gear.location) {
        return unchanged(state);
    }
    let mut next = state.clone();
    next.permanents.insert(gear_id.clone(), PermanentState { location: to.clone(), ..gear.clone() });
    done(
        next,
        vec![GameEvent::UnitMoved {
            player_id: controller_of(state, gear_id),
            card_id: gear_id.clone(),
            from: gear.location.clone(),
            to,
            by: Some(context.controller),
            gear: Some(True),
        }],
    )
}

/// `case "defenderKillsHere"`: TypeScript `engine/src/abilities.ts:5630-5658`.
pub fn op_defender_kills_here(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::DefenderKillsHere {} = effect else { unreachable!() };
    let here = state.permanents.get(&context.source_id).map(|p| &p.location).or(context.source_location.as_ref());
    let Some(here) = here.filter(|here| matches!(here, Location::Battlefield { .. })) else { return unchanged(state) };
    let at_here: Vec<&PermanentState> = state.permanents.values().filter(|p| is_unit(state, &p.card_id) && same_location(&p.location, here)).collect();
    // R464.2.e — the defender is whoever's units are defending here; with
    // none designated yet, the opponent standing here.
    let defending = at_here.iter().find(|p| p.designation == Some(Designation::Defender));
    let defender = match defending {
        Some(defending) => Some(controller_of(state, &defending.card_id)),
        None => at_here.iter().map(|p| controller_of(state, &p.card_id)).find(|p| *p != context.controller),
    };
    let Some(defender) = defender.filter(|defender| *defender != context.controller) else { return unchanged(state) };
    let legal: Vec<Str> = at_here.iter().filter(|p| controller_of(state, &p.card_id) == defender).map(|p| p.card_id.clone()).collect();
    if legal.is_empty() {
        return unchanged(state);
    }
    let then = Effect::Kill { target_index: 0, controller_draws: None, controller_then: None, replacement_asked: None };
    if legal.len() == 1 {
        return execute(state, &then, &EffectContext { targets: legal, ..context.clone() });
    }
    asks(
        state,
        Vec::new(),
        defender,
        DecisionPrompt::ChooseFromRevealed { legal: legal.clone(), keep: 1, may_fund: None },
        Effect::OnPicked { legal, then: Box::new(then) },
        context.clone(),
    )
}

/// `case "banishFromOpponentHand"`: TypeScript `engine/src/abilities.ts:5659-5677`.
pub fn op_banish_from_opponent_hand(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishFromOpponentHand { player_index } = effect else { unreachable!() };
    let who = target_at(context, *player_index).map(Str::as_str);
    let opponent = if is_seated(state, who) && who != Some(player_key(&context.controller)) {
        who.and_then(parse_player)
    } else {
        opponents_of(state, &context.controller).first().copied()
    };
    let Some(opponent) = opponent else { return unchanged(state) };
    let hand = &seat_ref(state, &opponent).hand;
    // R424 — revealed to everyone; the choice is the controller's.
    let shown: Vec<GameEvent> = hand.iter().map(|card_id| GameEvent::CardRevealed { player_id: opponent, card_id: card_id.clone() }).collect();
    if hand.is_empty() {
        return done(state.clone(), shown);
    }
    asks(
        state,
        shown,
        context.controller,
        DecisionPrompt::ChooseFromRevealed { legal: hand.to_vec(), keep: 1, may_fund: None },
        Effect::BanishPickedUntilHold { player: opponent, from: hand.to_vec() },
        context.clone(),
    )
}

/// `case "banishPickedUntilHold"`: TypeScript `engine/src/abilities.ts:5678-5710`.
pub fn op_banish_picked_until_hold(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let Effect::BanishPickedUntilHold { player, from } = effect else { unreachable!() };
    let picked = first_answer(context);
    let seat = seat_ref(state, player);
    let Some(picked) = picked.filter(|picked| from.contains(picked) && seat.hand.contains(picked)) else { return unchanged(state) };
    let mut banished_seat = seat.clone();
    banished_seat.hand.retain(|id| id != picked);
    banished_seat.banished.push(picked.clone());
    let mut banished = with_seat(state, player, banished_seat);
    // "When they hold, return it to their hand (even if I'm no longer on the
    // board)": R317.1.a's delayed ability, owned by the effect rather than
    // by the unit, so it outlives the unit. It watches the chosen player.
    let id = format!("delayed-{}-{}", banished.delayed.len(), context.source_id);
    banished.delayed.push(DelayedEffect {
        id: id.into(),
        at: DelayedTiming::WhenPlayerHolds,
        controller: context.controller,
        source_id: context.source_id.clone(),
        effect: Effect::ReturnBanishedToHand { target_index: 1 },
        targets: vec![player_key(player).into(), picked.clone()],
        event_location: None,
    });
    done(banished, vec![GameEvent::Banished { player_id: *player, card_id: picked.clone() }])
}

/// Checked against the TypeScript oracle: `tests/ops1/` holds the cases and
/// how they are generated.
#[cfg(test)]
#[path = "../tests/ops1/oracle.rs"]
mod oracle;
