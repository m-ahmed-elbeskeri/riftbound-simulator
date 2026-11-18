//! Port of `engine/src/abilities.ts` (plan A3/A4; conventions in `port/BRIEF.md`),
//! outside `executeEffect`: lines 3110-3593 (the interpreter's entry point and
//! the helpers before it) and 12011-12846 (the helpers after it).
//! `executeEffect` itself is `crate::abilities_effects::execute_effect`, split
//! by op into `abilities_ops_1..4.rs`; the helpers here are what those ops call.
// The `pub(crate)` helpers' callers are the effect ops, which other parts port
// (wave 3): until they land, most of this module is unused.
#![allow(dead_code, clippy::too_many_arguments)]

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use crate::combat::{kill_units, kill_units_unasked, paid_death_choice, payers_named, with_dealer};
use crate::cost::spend;
use crate::costing::{additional_costs_of, consume_discount, total_cost_of};
use crate::enter::enter_board;
use crate::layers::{abilities_of, controller_of, is_unit, might_of};
use crate::leave::forget_departed;
use crate::pay_now::pay_now;
use crate::prelude::*;
use crate::replacements::{ambiguous_damage, replace_damage};
use crate::restrictions::cannot_play;
use crate::state::{is_seated, legends_of, opponents_of, parse_player, player_key, same_location, seat_ref, turn_order_from};
use crate::tokens::token_card;

use crate::decisions::NO_TARGET;

/// The property names an `Effect` uses to point into `context.targets`. Every op
/// that chooses something indexes it by one of these, which is what lets
/// `shiftTargets` be written once instead of as a case per op — and what keeps
/// it correct as ops are added. A new op that indexes targets under some other
/// name would silently escape it, so the convention is the contract.
///
/// TypeScript: `engine/src/abilities.ts:3117` (`TARGET_INDEX_FIELDS`, not exported).
pub(crate) const TARGET_INDEX_FIELDS: [&str; 4] = [
    "targetIndex",
    "otherIndex",
    "destinationIndex",
    // Moonfall's and Ride the Wind's chosen destination is one of the
    // execution's own choices too, so a repeat reads its own.
    "atTargetIndex",
];

/// Zilean, Time Mage — the answer that plays an additional copy of a token unit.
///
/// TypeScript: `engine/src/abilities.ts:3275` (`EXTRA_TOKEN_COPY`, not exported).
pub(crate) const EXTRA_TOKEN_COPY: &str = "Play an additional copy";

/// Scrutinizing Scope — "They guess a card type. (Unit, gear, and spell are
/// types.)" The answers the guessing player is offered, and the type each
/// names, in the record's key order.
///
/// TypeScript: `engine/src/abilities.ts:3281` (`GUESS_OPTIONS`, not exported).
pub(crate) const GUESS_OPTIONS: [(&str, CardType); 3] =
    [("Guess unit", CardType::Unit), ("Guess gear", CardType::Gear), ("Guess spell", CardType::Spell)];

/// Heimerdinger, Academy Instructor — the answer that takes his replacement.
///
/// TypeScript: `engine/src/abilities.ts:3288` (`TOKEN_SWAP`, not exported).
pub(crate) const TOKEN_SWAP: &str = "Play a Mech instead";

/// Gravity Field — the two answers of a player made to move a unit to a
/// battlefield that taxes the move (R204.4.c: they may choose not to pay).
///
/// TypeScript: `engine/src/abilities.ts:3294` (`PAY_MOVE_TAX`).
pub const PAY_MOVE_TAX: &str = "Pay to move it there";
/// TypeScript: `engine/src/abilities.ts:3295` (`DECLINE_MOVE_TAX`).
pub const DECLINE_MOVE_TAX: &str = "Don't pay (it stays)";

/// `{ state, events: [] }`.
fn unchanged(state: &GameState) -> EffectOutcome {
    EffectOutcome { state: state.clone(), events: Vec::new(), pause: None }
}

/// An `EffectContext` naming only who controls it and its source, the rest
/// absent (`{ controller, sourceId, targets: [] }`).
fn bare_context(controller: PlayerId, source_id: &str) -> EffectContext {
    EffectContext {
        controller,
        source_id: source_id.into(),
        targets: Vec::new(),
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

/// `{}` as `CostOptions`: every option absent.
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
        discount_power: None,
    }
}

/// JavaScript's `Array.prototype.slice(0, end)` end index, for an `end` that
/// could be negative (counted from the back) or past the length.
fn js_slice_end(len: usize, end: i64) -> usize {
    if end < 0 {
        (len as i64 + end).max(0) as usize
    } else {
        (end as usize).min(len)
    }
}

/// `list[index]` for a JavaScript number index: nothing for a negative one.
fn js_at<T>(list: &[T], index: i64) -> Option<&T> {
    if index < 0 {
        None
    } else {
        list.get(index as usize)
    }
}

/// What an ability actually does and chooses, once its mode is known. A card
/// with no "Choose one —" has one implicit mode: its own effect and targeting.
///
/// Everything downstream — finalization, `legalActions`, resolution — asks this
/// rather than reading `effect` directly, so a modal card is not a special case
/// at any of those sites.
///
/// TypeScript: `engine/src/abilities.ts:3144` (`modeOf`).
/// `modeOf` as borrows: which effect and targeting an arm of an ability uses.
pub(crate) fn mode_arm<'a>(effect: &'a Effect, targeting: Option<&'a Targeting>, modes: Option<&'a [Mode]>, index: i64) -> (&'a Effect, Option<&'a Targeting>) {
    match modes.and_then(|modes| usize::try_from(index).ok().and_then(|at| modes.get(at))) {
        Some(chosen) => (&chosen.effect, chosen.targeting.as_ref()),
        None => (effect, targeting),
    }
}

pub fn mode_of(ability: &ModeOfAbility, index: Option<i64>) -> Mode {
    let index = index.unwrap_or(0);
    if let Some(chosen) = ability.modes.as_deref().and_then(|modes| js_at(modes, index)) {
        return chosen.clone();
    }
    Mode { effect: ability.effect.clone(), targeting: ability.targeting.clone(), costs: None }
}

/// The same effect, reading a later slice of `context.targets`.
///
/// R820.2.a — "Choices made for the additional execution do not have to be the
/// same as the choices made for the initial execution." A repeated effect is
/// therefore not the same effect run twice: it is the same instructions aimed
/// at a second set of choices. Since abilities are data, that is a rewrite of
/// the indices rather than a second context, which is what lets the whole
/// repeat be expressed as one `seq` — pauses and all.
///
/// Generic in TypeScript (it walks any value); here any serializable value,
/// walked as the JSON it is, which is exactly the object the TypeScript walks
/// (the generated types round-trip that JSON). Only `Effect` is passed today
/// (`actions.ts` `resolveTop`).
///
/// TypeScript: `engine/src/abilities.ts:3156` (`shiftTargets`).
pub fn shift_targets<T: Serialize + DeserializeOwned + Clone>(effect: &T, offset: i64) -> T {
    if offset == 0 {
        return effect.clone();
    }
    let value = serde_json::to_value(effect).expect("shiftTargets: the value serializes");
    let shifted = shift_value(value, offset);
    serde_json::from_value(shifted).expect("shiftTargets: the shifted value is the same type")
}

fn shift_value(value: Value, offset: i64) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.into_iter().map(|each| shift_value(each, offset)).collect()),
        Value::Object(fields) => {
            let kind = fields.get("kind").and_then(Value::as_str).map(str::to_owned);
            let mut out = serde_json::Map::new();
            for (key, value) in fields {
                let next = if TARGET_INDEX_FIELDS.contains(&key.as_str()) && value.is_number() {
                    Value::from(value.as_i64().expect("target indices are integers") + offset)
                } else {
                    shift_value(value, offset)
                };
                out.insert(key, next);
            }
            // A condition that names its target only by default (index 0) still means
            // "this execution's target": Existential Dread's repeat asks whether *its*
            // unit is stunned, not the first execution's (R820.2.a).
            if matches!(kind.as_deref(), Some("targetStunned" | "targetMight" | "targetEmpowered")) && !out.contains_key("targetIndex") {
                out.insert("targetIndex".into(), Value::from(offset));
            }
            Value::Object(out)
        }
        other => other,
    }
}

/// Heimerdinger, Academy Instructor — the token `controller` may play instead
/// of a unit token, if a permanent they control offers one right now ("while
/// I'm at a battlefield"). Read through the layers, so a copy of him offers
/// it too.
///
/// TypeScript: `engine/src/abilities.ts:3303` (`tokenSwapFor`).
pub(crate) fn token_swap_for(state: &GameState, controller: &PlayerId) -> Option<TokenKind> {
    for permanent in state.permanents.values() {
        if controller_of(state, &permanent.card_id) != *controller {
            continue;
        }
        for ability in abilities_of(state, &permanent.card_id).iter() {
            let Ability::TokenSwap { token, at_battlefield } = ability else { continue };
            if at_battlefield.is_some() && !matches!(permanent.location, Location::Battlefield { .. }) {
                continue;
            }
            return Some(*token);
        }
    }
    None
}

/// Zilean, Time Mage — how many extra copies a token unit gets, and the state
/// with each once-per-turn allowance spent. Only units: "a token unit".
///
/// TypeScript: `engine/src/abilities.ts:3315` (`extraTokenCopies`).
pub(crate) fn extra_token_copies(state: &GameState, controller: &PlayerId, token: &TokenKind) -> ExtraTokenCopiesResult {
    if token_card(token, "probe").r#type != CardType::Unit {
        return ExtraTokenCopiesResult { state: state.clone(), extra: 0 };
    }
    let mut extra = 0;
    let mut counts = state.triggered_this_turn.clone();
    for permanent in state.permanents.values() {
        if controller_of(state, &permanent.card_id) != *controller {
            continue;
        }
        for (index, ability) in abilities_of(state, &permanent.card_id).into_iter().enumerate() {
            let Ability::ExtraToken { at_battlefield, once_per_turn } = ability else { continue };
            if at_battlefield.is_some() && !matches!(permanent.location, Location::Battlefield { .. }) {
                continue;
            }
            let tally = format!("{}#{}", permanent.card_id, index);
            let seen = counts.get(tally.as_str()).copied().unwrap_or(0);
            if once_per_turn.is_some() && seen >= 1 {
                continue;
            }
            counts.insert(tally.into(), seen + 1);
            extra += 1;
        }
    }
    if extra == 0 {
        return ExtraTokenCopiesResult { state: state.clone(), extra };
    }
    let mut next = state.clone();
    next.triggered_this_turn = counts;
    ExtraTokenCopiesResult { state: next, extra }
}

/// R369.2 — damage through the replacement chokepoint, then onto the unit.
/// R372's ordering is asked for when more than one replacement applies and no
/// order has been given yet; `execute` hands back the rest of itself and the
/// queue asks.
///
/// TypeScript: `engine/src/abilities.ts:3337` (`dealAfterReplacement`).
pub(crate) fn deal_after_replacement(state: &GameState, target_id: &str, amount: i64, context: &EffectContext, order: Option<&[Str]>) -> EffectOutcome {
    let Some(permanent) = state.permanents.get(target_id) else { return unchanged(state) };

    let sources = if order.is_none() { ambiguous_damage(state, target_id, &DamageReplacementsForFrom::SpellOrAbility) } else { None };

    if let Some(sources) = sources {
        return EffectOutcome {
            state: state.clone(),
            events: Vec::new(),
            pause: Some(EffectPause {
                decision: PendingDecision {
                    // R372 — the controller of the object being acted on.
                    player: controller_of(state, target_id),
                    prompt: DecisionPrompt::OrderDamage { subject: target_id.into(), amount, legal: sources },
                },
                resume: Effect::ApplyDamage { target_id: target_id.into(), amount },
                context: context.clone(),
            }),
        };
    }

    let ReplaceDamageResult { state: replaced_state, amount: replaced_amount, events: replaced_events } = replace_damage(
        state,
        target_id,
        amount,
        &DamageReplacementsForFrom::SpellOrAbility,
        Some(order.unwrap_or(&[])),
        Some(&context.controller),
    );
    let replaced = DealtReplaced { amount: replaced_amount, events: replaced_events };

    // Immortal Phoenix — a spell whose damage is what makes this unit lethal
    // (R142.4.b) is the spell that kills it in the cleanup that follows.
    let total = permanent.damage + replaced.amount;
    if replaced.amount > 0 && total >= might_of(&replaced_state, target_id) {
        // `marked !== replaced.state`: markSpellKill hands back the very same
        // state when it changes nothing, so "changed" is its own answer here,
        // not a comparison of values.
        if let Some(marked) = spell_kill_marked(&replaced_state, target_id, context, total) {
            let on_marked = marked.permanents.get(target_id).cloned().unwrap_or_else(|| permanent.clone());
            return dealt(&marked, &on_marked, &replaced, target_id, context);
        }
    }
    dealt(&replaced_state, permanent, &replaced, target_id, context)
}

/// Immortal Phoenix — "When you kill a unit with a spell". The spell's
/// controller is noted on the unit with the damage it then carried, and the
/// kill reports it (`unitKilled.bySpellOf`) if nothing has changed since. Any
/// other source leaves no note, so an older one stops matching.
///
/// TypeScript: `engine/src/abilities.ts:3395` (`markSpellKill`).
pub(crate) fn mark_spell_kill(state: &GameState, target_id: &str, context: &EffectContext, damage: i64) -> GameState {
    spell_kill_marked(state, target_id, context, damage).unwrap_or_else(|| state.clone())
}

/// `markSpellKill`, with `None` where the TypeScript returns the state it was
/// given (the same object), so a caller can tell the two apart the way
/// `dealAfterReplacement`'s `marked !== replaced.state` does.
fn spell_kill_marked(state: &GameState, target_id: &str, context: &EffectContext, damage: i64) -> Option<GameState> {
    let permanent = state.permanents.get(target_id)?;
    let from_spell = state.cards.get(&context.source_id).map(|card| card.r#type) == Some(CardType::Spell)
        && !state.permanents.contains_key(&context.source_id);
    if !from_spell {
        permanent.spell_lethal.as_ref()?;
        let mut rest = permanent.clone();
        rest.spell_lethal = None;
        let mut next = state.clone();
        next.permanents.insert(target_id.into(), rest);
        return Some(next);
    }
    let mut marked = permanent.clone();
    marked.spell_lethal = Some(PermanentStateSpellLethal { player: context.controller, damage });
    let mut next = state.clone();
    next.permanents.insert(target_id.into(), marked);
    Some(next)
}

/// TypeScript: `engine/src/abilities.ts:3410` (`dealt`).
pub(crate) fn dealt(base: &GameState, permanent: &PermanentState, replaced: &DealtReplaced, target_id: &str, context: &EffectContext) -> EffectOutcome {
    let mut hit = permanent.clone();
    hit.damage = permanent.damage + replaced.amount;
    if replaced.amount > 0 {
        hit.damaged_this_turn = Some(True);
        hit.damaged_by = Some(with_dealer(permanent.damaged_by.as_deref(), &context.controller));
    }
    let mut state = base.clone();
    state.permanents.insert(target_id.into(), hit);
    let mut events = replaced.events.clone();
    // The damaged unit's controller, as in combat: "a friendly unit is dealt
    // damage" asks about the unit (R477.1.a), and `damagedBy` above holds the dealer.
    events.push(GameEvent::DamageDealt { player_id: controller_of(base, target_id), card_id: target_id.into(), amount: replaced.amount });
    EffectOutcome { state, events, pause: None }
}

/// TypeScript: `engine/src/abilities.ts:3441` (`resolveDomain`).
pub(crate) fn resolve_domain(state: &GameState, domain: &EffectAddPowerDomain, context: &EffectContext) -> Option<ResolveDomainResult> {
    let named = match domain {
        EffectAddPowerDomain::Fury => ResolveDomainResult::Fury,
        EffectAddPowerDomain::Calm => ResolveDomainResult::Calm,
        EffectAddPowerDomain::Mind => ResolveDomainResult::Mind,
        EffectAddPowerDomain::Body => ResolveDomainResult::Body,
        EffectAddPowerDomain::Chaos => ResolveDomainResult::Chaos,
        EffectAddPowerDomain::Order => ResolveDomainResult::Order,
        EffectAddPowerDomain::Any => ResolveDomainResult::Any,
        EffectAddPowerDomain::SelfDomain => {
            return state.cards.get(&context.source_id).and_then(|card| card.domain).map(|domain| match domain {
                Domain::Fury => ResolveDomainResult::Fury,
                Domain::Calm => ResolveDomainResult::Calm,
                Domain::Mind => ResolveDomainResult::Mind,
                Domain::Body => ResolveDomainResult::Body,
                Domain::Chaos => ResolveDomainResult::Chaos,
                Domain::Order => ResolveDomainResult::Order,
            });
        }
    };
    Some(named)
}

/// TypeScript: `engine/src/abilities.ts:3452` (`withPool`).
pub(crate) fn with_pool(state: &GameState, player_id: &PlayerId, update: &dyn Fn(&RunePool) -> RunePool) -> GameState {
    let player = seat_ref(state, player_id);
    let mut seat = player.clone();
    seat.rune_pool = update(&player.rune_pool);
    let mut next = state.clone();
    next.players.insert(player_key(player_id).into(), seat);
    next
}

/// The opponent an effect is aimed at: the one its ability chose, or — when it
/// names none — the only one there is. R483.2.b makes "the opponent" singular
/// in a Duel and a list in every other mode, so an effect with no choice to
/// read has an unambiguous answer only when the mode seats two.
///
/// TypeScript: `engine/src/abilities.ts:3477` (`chosenOpponent`).
pub(crate) fn chosen_opponent(state: &GameState, context: &EffectContext, player_index: Option<i64>) -> Option<PlayerId> {
    let opponents = opponents_of(state, &context.controller);
    let Some(player_index) = player_index else { return opponents.first().copied() };

    let chosen = js_at(&context.targets, player_index).map(Str::as_str);
    opponents.into_iter().find(|id| Some(player_key(id)) == chosen)
}

/// One effect, run once per player, in order — and able to stop and ask.
///
/// The stopping is the whole point. `execute` returns a single pause, so an
/// "each player" step that asked a question used to strand everyone after it;
/// that was written up as a deviation and is what King's Edict ("each other
/// player chooses a unit you don't control") needs closed. When a player's step
/// pauses, the rest of the queue is folded into the resume: finish that
/// player's effect, then carry on down the list.
///
/// TypeScript: `engine/src/abilities.ts:3499` (`eachInTurn`).
pub(crate) fn each_in_turn(state: &GameState, each: &Effect, context: &EffectContext, players: &[PlayerId], base_targets: i64) -> EffectOutcome {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    // R355.5 — the outer effect's own targets. Each player is appended past
    // them, so a resumed run has to trim the previous player's off first.
    let outer = &context.targets[..js_slice_end(context.targets.len(), base_targets)];

    for (at, player) in players.iter().enumerate() {
        // An answer belongs to the step that asked for it, never to a player's
        // fresh turn at this effect. On a resumed run `seq` has already handed it
        // to the paused step ahead of us; carrying it in here would make the next
        // player "answer" with it and skip their own question.
        let mut clean = context.clone();
        clean.answer = None;
        let mut targets = outer.to_vec();
        targets.push(player_key(player).into());
        clean.targets = targets;
        let outcome = execute(&current, each, &clean);
        current = outcome.state;
        events.extend(outcome.events);
        let Some(pause) = outcome.pause else { continue };

        let rest = &players[at + 1..];
        let resume = if rest.is_empty() {
            pause.resume
        } else {
            Effect::Seq {
                steps: vec![
                    pause.resume,
                    Effect::ForEachPlayerRest { each: Box::new(each.clone()), players: rest.to_vec(), base_targets },
                ],
            }
        };
        return EffectOutcome {
            state: current,
            events,
            pause: Some(EffectPause { decision: pause.decision, resume, context: pause.context }),
        };
    }

    EffectOutcome { state: current, events, pause: None }
}

/// Steps in order, each in its own context, and able to stop and ask: the
/// engine-wide form of `seq`'s fold, for an effect whose steps differ in their
/// targets ("deal X to each enemy unit there"). When a step pauses, its question
/// is the effect's, and the steps after it run once it has been answered.
pub(crate) fn run_steps(state: &GameState, steps: &[EffectRunStepsSteps]) -> EffectOutcome {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for (index, step) in steps.iter().enumerate() {
        let outcome = execute(&current, &step.effect, &step.context);
        current = outcome.state;
        events.extend(outcome.events);
        if let Some(mut pause) = outcome.pause {
            let rest = &steps[index + 1..];
            if !rest.is_empty() {
                pause.resume = Effect::Seq { steps: vec![pause.resume, Effect::RunSteps { steps: rest.to_vec() }] };
            }
            return EffectOutcome { state: current, events, pause: Some(pause) };
        }
    }
    EffectOutcome { state: current, events, pause: None }
}

/// `before.permanents === after.permanents`, as values. Every producer of a
/// state builds a new record when it changes one, so the TypeScript identity
/// test differs from this only for a record rebuilt with the same entries in
/// the same order, where what follows it (`forgetDeparted`,
/// `leftBoardEvents`) finds nothing departed and changes nothing.
fn same_permanents(a: &IndexMap<Str, PermanentState>, b: &IndexMap<Str, PermanentState>) -> bool {
    a.len() == b.len() && a.iter().zip(b.iter()).all(|(x, y)| x == y)
}

/// The one interpreter. R124 — whatever an instruction takes off the board
/// becomes a new object, so everything tracked on it by id is dropped as it
/// goes (`forgetObjects`), here rather than at each verb that can remove a
/// permanent, so a verb written later cannot forget to.
///
/// TypeScript: `engine/src/abilities.ts:3555` (`execute`).
pub fn execute(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    let outcome = crate::abilities_effects::execute_effect(state, effect, context);
    if same_permanents(&outcome.state.permanents, &state.permanents) {
        return outcome;
    }
    let forgotten = forget_departed(state, &outcome.state);
    // "When this leaves the board" — noted here for the same reason: every
    // verb that takes a permanent off the board passes through.
    let left = left_board_events(state, &forgotten, &outcome.events);
    let EffectOutcome { events, pause, .. } = outcome;
    let mut events = events;
    events.extend(left);
    EffectOutcome { state: forgotten, events, pause }
}

/// Runeblade Anvil — "when this leaves the board". A `leftBoard` event for
/// each permanent that was on the board in `before` and is not in `after`, if
/// its rules text as it stood watches for that. A death is left out: it is
/// reported as `unitKilled`, which the same trigger answers to. `already` is
/// what has been reported so far, so a step inside a `seq` and the `seq`
/// itself do not both speak for one departure.
///
/// A permanent that left and came back inside one instruction (Thrill of the
/// Hunt's banish-then-play) is on the board on both sides and is not seen.
///
/// TypeScript: `engine/src/abilities.ts:3581` (`leftBoardEvents`).
pub fn left_board_events(before: &GameState, after: &GameState, already: &[GameEvent]) -> Vec<GameEvent> {
    // `before.permanents === after.permanents` returns nothing; so does the
    // walk below when every key is still there, so it needs no shortcut.
    let mut out: Vec<GameEvent> = Vec::new();
    for (card_id, permanent) in &before.permanents {
        if after.permanents.contains_key(card_id) {
            continue;
        }
        let abilities = abilities_of(before, card_id);
        if !abilities.iter().any(|ability| matches!(ability, Ability::Triggered { trigger: TriggerCondition::LeftBoard { .. }, .. })) {
            continue;
        }
        if already.iter().any(|event| match event {
            GameEvent::UnitKilled { card_id: id, .. } | GameEvent::LeftBoard { card_id: id, .. } => id == card_id,
            _ => false,
        }) {
            continue;
        }
        out.push(GameEvent::LeftBoard {
            player_id: controller_of(before, card_id),
            card_id: card_id.clone(),
            location: permanent.location.clone(),
            abilities: abilities.to_vec(),
        });
    }
    out
}

// `executeEffect` (engine/src/abilities.ts:3594) is `crate::abilities_effects::execute_effect`, split by op (sim/cli/gen-rust-ops.ts).

/// Undertitan — "**As** I'm revealed from your deck, [Add] [2]." R369.1 makes
/// "as" a replacement-style instruction rather than a trigger, so it never
/// reaches the chain: each reveal from a Main Deck runs the revealed card's
/// `revealedFromDeck` abilities on the spot, for the deck's owner, before the
/// revealing effect goes on. Cards no longer in that deck are skipped.
///
/// TypeScript: `engine/src/abilities.ts:12019` (`revealedFromDeck`).
pub fn revealed_from_deck(state: &GameState, owner: &PlayerId, card_ids: &[Str]) -> RevealedFromDeckResult {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for card_id in card_ids {
        if !seat_ref(&current, owner).main_deck.contains(card_id) {
            continue;
        }
        let abilities = current.cards.get(card_id).map(|card| card.abilities.clone()).unwrap_or_default();
        for ability in &abilities {
            let Ability::Triggered { trigger: TriggerCondition::RevealedFromDeck { .. }, effect, .. } = ability else { continue };
            // Resources only, which never pause.
            let done = execute(&current, effect, &bare_context(*owner, card_id));
            current = done.state;
            events.extend(done.events);
        }
    }
    RevealedFromDeckResult { state: current, events }
}

/// Void Hatchling — "If you would reveal cards from a deck, look at the top
/// card first. You may recycle it. Then reveal those cards." A replacement on
/// the reveal (R369): before an effect reveals from a Main Deck, its
/// controller, if they control a Hatchling, looks at that deck's top card and
/// may recycle it, and only then does the reveal happen. One look per reveal
/// instruction; the reveal is `then`, run with the look already taken.
///
/// TypeScript: `engine/src/abilities.ts:12048` (`deckRevealPeek`).
pub(crate) fn deck_reveal_peek(state: &GameState, effect: &Effect, context: &EffectContext) -> Option<EffectOutcome> {
    if context.deck_peeked.is_some() {
        return None;
    }
    let controller = player_key(&context.controller).into();
    // `context.targets[i] as PlayerId`: a target id, which may name no seat.
    let deck_owner: Option<Str> = match effect {
        Effect::Reveal { from, target_index, .. } => {
            if *from != EffectRevealFrom::MainDeck {
                return None;
            }
            match target_index {
                None => Some(controller),
                Some(index) => js_at(&context.targets, *index).cloned(),
            }
        }
        Effect::BranchOnCardType { of, .. } => {
            if *of != EffectBranchOnCardTypeOf::RevealTop {
                return None;
            }
            Some(controller)
        }
        // A look is not a reveal (R424.2.b), and opponents' decks are not this.
        // (`fromOpponents` is not a field of the type, so it is never true.)
        Effect::RevealBanishPlay { look, .. } => {
            if look.is_some() {
                return None;
            }
            Some(controller)
        }
        Effect::RevealTopDrawIf { .. }
        | Effect::RevealPlayUnitHere { .. }
        | Effect::RevealUntilUnitPlay { .. }
        // Mechanical Bandit — every player reveals, the controller among them.
        | Effect::RevealTopsLowestDraws { .. } => Some(controller),
        // Scrutinizing Scope — the reveal comes once the guess is in.
        Effect::RevealTopAgainstGuess { guess } => {
            guess.as_ref()?;
            Some(controller)
        }
        _ => return None,
    };
    if !is_seated(state, deck_owner.as_deref()) {
        return None;
    }
    let deck_owner = parse_player(deck_owner.as_deref().expect("a seated id")).expect("a seated id is a PlayerId");
    let watching = state.permanents.values().any(|permanent| {
        controller_of(state, &permanent.card_id) == context.controller
            && state.cards.get(&permanent.card_id).map(|card| card.abilities.as_slice()).unwrap_or(&[]).iter().any(|ability| {
                matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::PeekDeckReveals { .. }))
            })
    });
    if !watching {
        return None;
    }
    let top = seat_ref(state, &deck_owner).main_deck.first()?.clone();
    Some(EffectOutcome {
        state: state.clone(),
        // R424.2.b — looking is private information shown to one player.
        events: vec![GameEvent::CardsSeen { player_id: context.controller, card_ids: vec![top.clone()] }],
        pause: Some(EffectPause {
            decision: PendingDecision {
                player: context.controller,
                prompt: DecisionPrompt::ChooseFromRevealed { legal: vec![top.clone(), NO_TARGET.into()], keep: 1, may_fund: None },
            },
            resume: Effect::PeekThenReveal { player: deck_owner, top, then: Box::new(effect.clone()) },
            context: context.clone(),
        }),
    })
}

/// "Power cost no more than [A]" — every Power pip, whatever its domain.
///
/// TypeScript: `engine/src/abilities.ts:12103` (`powerPips`).
pub(crate) fn power_pips(cost: &Cost) -> i64 {
    cost.any_power + cost.power.values().sum::<i64>()
}

/// The cards a trash return may pick from: the controller's own trash, or with
/// `anyTrash` every seat's in turn order, narrowed by keyword and type as
/// printed (R711).
///
/// TypeScript: `engine/src/abilities.ts:12115` (`trashCandidates`).
pub(crate) fn trash_candidates(state: &GameState, controller: &PlayerId, effect: &TrashCandidatesEffect) -> Vec<Str> {
    let seats = if effect.any_trash.is_some() { turn_order_from(state, controller) } else { vec![*controller] };
    let mut out: Vec<Str> = Vec::new();
    for seat in &seats {
        for card_id in &seat_ref(state, seat).trash {
            let card = state.cards.get(card_id);
            // Starhound — "a Bird, Cat, Dog, or Poro": printed tags (R711).
            if let Some(wanted) = &effect.tags {
                let tags: &[Str] = card.and_then(|card| card.tags.as_deref()).unwrap_or(&[]);
                if !tags.iter().any(|tag| wanted.contains(tag)) {
                    continue;
                }
            }
            if let Some(keyword) = &effect.keyword {
                let keywords: &[Keyword] = card.map(|card| card.keywords.as_slice()).unwrap_or(&[]);
                if !keywords.contains(keyword) {
                    continue;
                }
            }
            if let Some(card_type) = effect.card_type {
                let printed = card.map(|card| card.r#type);
                if printed != Some(card_type) && printed != effect.or_card_type {
                    continue;
                }
            }
            out.push(card_id.clone());
        }
    }
    out
}

/// R56 — each card goes to the hand of the player whose trash it came from.
/// R56.1 makes the trash a zone of its owner's, so that player is its owner.
///
/// TypeScript: `engine/src/abilities.ts:12143` (`returnToOwners`).
pub(crate) fn return_to_owners(state: &GameState, card_ids: &[Str]) -> EffectOutcome {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for card_id in card_ids {
        let owner = current.turn_order.iter().find(|seat| seat_ref(&current, seat).trash.contains(card_id)).copied();
        let Some(owner) = owner else { continue };
        let mut seat = seat_ref(&current, &owner).clone();
        seat.trash.retain(|id| id != card_id);
        seat.hand.push(card_id.clone());
        current.players.insert(player_key(&owner).into(), seat);
        events.push(GameEvent::ReturnedToHand { player_id: owner, card_id: card_id.clone(), from: None });
    }
    EffectOutcome { state: current, events, pause: None }
}

/// R416.1 — cards out of a player's trash to the bottom of their Main Deck, in
/// the order given (Dr. Mundo, Expert's "recycle 3 from your trash").
///
/// TypeScript: `engine/src/abilities.ts:12179` (`recycleOutOfTrash`).
pub(crate) fn recycle_out_of_trash(state: &GameState, player: &PlayerId, card_ids: &[Str]) -> EffectOutcome {
    if card_ids.is_empty() {
        return unchanged(state);
    }
    let mut seat = seat_ref(state, player).clone();
    seat.trash.retain(|id| !card_ids.contains(id));
    seat.main_deck.extend(card_ids.iter().cloned());
    let mut next = state.clone();
    next.players.insert(player_key(player).into(), seat);
    EffectOutcome {
        state: next,
        events: card_ids.iter().map(|card_id| GameEvent::CardRecycled { player_id: *player, card_id: card_id.clone() }).collect(),
        pause: None,
    }
}

/// What paying for this ability's source counts as (R323's showdown flag included).
///
/// TypeScript: `engine/src/abilities.ts:12199` (`purposeOfSource`).
pub(crate) fn purpose_of_source(state: &GameState, context: &EffectContext) -> PaymentPurpose {
    let source_type = state.cards.get(&context.source_id).map(|card| card.r#type);
    PaymentPurpose::ActivateAbility { source_type, in_showdown: Some(state.showdown.is_some()) }
}

/// The most Energy the pool alone can pay for `purpose`, restrictions honoured.
///
/// TypeScript: `engine/src/abilities.ts:12205` (`poolEnergyPayable`).
pub(crate) fn pool_energy_payable(pool: &RunePool, purpose: &PaymentPurpose) -> i64 {
    let mut k: i64 = pool.buckets.iter().map(|bucket| bucket.energy).sum();
    while k > 0 {
        if spend(pool, &Cost { energy: k, power: IndexMap::default(), any_power: 0 }, purpose).is_some() {
            return k;
        }
        k -= 1;
    }
    0
}

/// Ancient Henge — the most Energy payable: the pool's, plus a ready rune each (R164.2).
///
/// TypeScript: `engine/src/abilities.ts:12213` (`energyPayable`).
pub(crate) fn energy_payable(state: &GameState, context: &EffectContext) -> i64 {
    let seat = seat_ref(state, &context.controller);
    let ready = seat.runes.iter().filter(|id| state.runes.get(*id).map(|rune| rune.exhausted) == Some(false)).count() as i64;
    pool_energy_payable(&seat.rune_pool, &purpose_of_source(state, context)) + ready
}

/// Here to Help — "to a battlefield you control": the controlled battlefields a
/// unit may be played to, less any a board restriction forbids (R358.3.a).
/// `hidden_at`: R811.1.d.5 (2026-10-09), "If a hidden spell … causes you to
/// play a unit, you must choose to play that unit at that battlefield", so
/// played from facedown it is the battlefield the spell was played from, or
/// nowhere.
///
/// TypeScript: `engine/src/abilities.ts:12465` (`controlledPlaysFor`).
pub(crate) fn controlled_plays_for(state: &GameState, controller: &PlayerId, card_id: &str, hidden_at: Option<&str>) -> Vec<Location> {
    state
        .battlefield_order
        .iter()
        .filter(|id| state.battlefields.get(*id).and_then(|battlefield| battlefield.controller) == Some(*controller) && hidden_at.is_none_or(|at| id.as_str() == at))
        .map(|id| Location::Battlefield { id: id.clone() })
        .filter(|place| !cannot_play(state, controller, card_id, Some(place)))
        .collect()
}

/// Whether every optional additional cost on `card_id` is paid in resources
/// (`kind: "pay"`), and there is at least one.
fn optional_costs_payable(state: &GameState, card_id: &str) -> bool {
    let optional: Vec<AdditionalCost> = additional_costs_of(state, card_id).into_iter().filter(|extra| extra.optional).collect();
    !optional.is_empty() && optional.iter().all(|extra| extra.costs.iter().all(|each| matches!(each, AbilityCost::Pay { .. })))
}

/// R419.3.b / R355.1.a — before an effect plays `cardId`, its controller is
/// asked whether to pay the card's optional additional cost, once. Returns the
/// pause that asks, or nothing when there is no such cost or it was answered.
///
/// Call it before the effect changes anything: the answer re-runs `effect`
/// from the top (`playExtraAnswered`), with the answer it already held.
/// R444.2.c lets the player add resources while deciding (`mayFund`). Only
/// costs paid in resources are offered; one that names something to discard or
/// kill is not (mechanic-survey.md).
///
/// TypeScript: `engine/src/abilities.ts:12241` (`askPlayExtra`).
pub(crate) fn ask_play_extra(state: &GameState, context: &EffectContext, effect: &Effect, card_id: &str, player: Option<&PlayerId>) -> Option<EffectOutcome> {
    let player = player.copied().unwrap_or(context.controller);
    if context.play_extras.as_ref().and_then(|extras| extras.get(card_id)).is_some() {
        return None;
    }
    if !optional_costs_payable(state, card_id) {
        return None;
    }
    let mut clean = context.clone();
    let answer = clean.answer.take();
    Some(EffectOutcome {
        state: state.clone(),
        events: Vec::new(),
        pause: Some(EffectPause {
            decision: PendingDecision {
                player,
                prompt: DecisionPrompt::ChooseOne { legal: vec!["pay".into(), "skip".into()], may_fund: Some(True) },
            },
            resume: Effect::PlayExtraAnswered { card_id: card_id.into(), then: Box::new(effect.clone()), answer },
            context: clean,
        }),
    })
}

/// Whether this resolution's player chose to pay `cardId`'s optional additional cost.
///
/// TypeScript: `engine/src/abilities.ts:12264` (`extraChosen`).
pub(crate) fn extra_chosen(context: &EffectContext, card_id: &str) -> bool {
    context.play_extras.as_ref().and_then(|extras| extras.get(card_id)).copied() == Some(true)
}

/// R356.1.b.3 — a card played "ignoring its cost" whose controller chose its
/// optional additional cost: that cost alone is priced (auras and discounts
/// included, R356.4.f.1) and paid from the pool, before the card leaves the
/// zone it is played from. R356.2.b.1 — one that can't be paid was never an
/// option, so the play goes ahead without it.
///
/// TypeScript: `engine/src/abilities.ts:12275` (`payChosenExtra`).
pub(crate) fn pay_chosen_extra(state: &GameState, context: &EffectContext, card_id: &str, from: &PlaySource, player: Option<&PlayerId>) -> PayChosenExtraResult {
    let player = player.copied().unwrap_or(context.controller);
    let card = state.cards.get(card_id);
    let not_paid = || PayChosenExtraResult { state: state.clone(), events: Vec::new(), paid: false };
    let Some(card) = card.filter(|_| extra_chosen(context, card_id)) else { return not_paid() };
    let options = CostOptions { ignore_base_cost: Some(true), pay_optional: Some(true), played_from: Some(*from), ..no_cost_options() };
    let cost = total_cost_of(state, &player, card_id, Some(&options));
    let seat = seat_ref(state, &player);
    let remaining = spend(
        &seat.rune_pool,
        &cost,
        &PaymentPurpose::PlayCard { card_type: card.r#type, in_showdown: Some(state.showdown.is_some()) },
    );
    let Some(remaining) = remaining else { return not_paid() };
    let mut paid_seat = seat.clone();
    paid_seat.rune_pool = remaining;
    let mut next = state.clone();
    next.players.insert(player_key(&player).into(), paid_seat);
    PayChosenExtraResult {
        state: next,
        events: vec![GameEvent::CostPaid { player_id: player, card_id: card_id.into(), cost, for_ability: None }],
        paid: true,
    }
}

/// Here to Help — the play itself, once the unit and its battlefield are known.
/// R356.2.b: an optional additional cost is the player's to pay on any play,
/// so a unit with one ([Accelerate], Sea Monkey's [1]) is asked about first.
/// Only costs paid in resources are offered; one that names something to
/// discard or kill is not (mechanic-survey.md).
///
/// TypeScript: `engine/src/abilities.ts:12307` (`offerHandPlay`).
pub(crate) fn offer_hand_play(state: &GameState, context: &EffectContext, card_id: &str, place: &Location, reduce_energy: i64) -> EffectOutcome {
    let payable = optional_costs_payable(state, card_id);
    let battlefield_id = match place {
        Location::Battlefield { id } if payable => id,
        _ => return play_out_of_hand(state, &context.controller, card_id, place, reduce_energy, None),
    };
    EffectOutcome {
        state: state.clone(),
        events: Vec::new(),
        pause: Some(EffectPause {
            decision: PendingDecision {
                player: context.controller,
                prompt: DecisionPrompt::ChooseOne { legal: vec!["pay".into(), "skip".into()], may_fund: Some(True) },
            },
            resume: Effect::PayHandPlayExtra { card_id: card_id.into(), battlefield_id: battlefield_id.clone(), reduce_energy },
            context: context.clone(),
        }),
    }
}

/// R419.3 — a unit played from its controller's hand as part of a resolution
/// (Here to Help), its cost priced by R356 with an Energy reduction and paid
/// from the pool. Unaffordable, it stays in hand. `pay_optional` (default
/// false): R356.2.b — the unit's optional additional cost is paid with the rest.
///
/// TypeScript: `engine/src/abilities.ts:12328` (`playOutOfHand`).
pub(crate) fn play_out_of_hand(state: &GameState, controller: &PlayerId, card_id: &str, place: &Location, reduce_energy: i64, pay_optional: Option<bool>) -> EffectOutcome {
    let pay_optional = pay_optional.unwrap_or(false);
    let Some(card) = state.cards.get(card_id) else { return unchanged(state) };
    // Hunters' Circle — where it goes is priced too (`effectPlay`: no paid
    // permission is owed for a place the effect named).
    let options = CostOptions {
        reduce_energy: Some(reduce_energy),
        played_from: Some(PlaySource::Hand),
        pay_optional: Some(pay_optional),
        destination: Some(place.clone()),
        effect_play: Some(True),
        ..no_cost_options()
    };
    let cost = total_cost_of(state, controller, card_id, Some(&options));
    let player = seat_ref(state, controller);
    let remaining = spend(
        &player.rune_pool,
        &cost,
        &PaymentPurpose::PlayCard { card_type: card.r#type, in_showdown: Some(state.showdown.is_some()) },
    );
    let Some(remaining) = remaining else {
        return EffectOutcome {
            state: state.clone(),
            events: vec![GameEvent::AbilityDeclined { player_id: *controller, card_id: card_id.into() }],
            pause: None,
        };
    };
    let paid = consume_discount(state, controller, Some(card_id), None);
    let mut seat = seat_ref(&paid, controller).clone();
    seat.rune_pool = remaining;
    seat.hand.retain(|id| id != card_id);
    let mut before_entry = paid;
    before_entry.players.insert(player_key(controller).into(), seat);
    let entered = enter_board(
        &before_entry,
        controller,
        card_id,
        place,
        &EnterBoardOptions { played_from: PlaySource::Hand, paid_additional_cost: pay_optional.then_some(true), shown_off: None },
    );
    let mut events = vec![GameEvent::CostPaid { player_id: *controller, card_id: card_id.into(), cost, for_ability: None }];
    events.extend(entered.events);
    EffectOutcome { state: entered.state, events, pause: None }
}

/// R417.1.a (2026-10-09) — "Recycle the rest": the revealed cards still in
/// `player`'s Main Deck, to its bottom in the order they were revealed.
///
/// TypeScript: `engine/src/abilities.ts:12366` (`recycleRevealedRest`).
pub(crate) fn recycle_revealed_rest(state: &GameState, player: &PlayerId, revealed: &[Str]) -> EffectOutcome {
    let seat = seat_ref(state, player);
    let rest: Vec<Str> = revealed.iter().filter(|id| seat.main_deck.contains(id)).cloned().collect();
    if rest.is_empty() {
        return unchanged(state);
    }
    let mut next_seat = seat.clone();
    next_seat.main_deck = seat.main_deck.iter().filter(|id| !rest.contains(id)).cloned().chain(rest.iter().cloned()).collect();
    let mut next = state.clone();
    next.players.insert(player_key(player).into(), next_seat);
    EffectOutcome {
        state: next,
        events: rest.iter().map(|card_id| GameEvent::CardRecycled { player_id: *player, card_id: card_id.clone() }).collect(),
        pause: None,
    }
}

/// R419.3 — the Limited Play itself, once the unit and its location are known.
/// R356's pipeline prices it with whatever the effect said to ignore
/// (R356.1.b), and R444.2.a is what happens when the player cannot pay: "choosing
/// not to pay those resources will cause the act of playing the card … to be
/// undone", which leaves the unit in the trash and resolution carrying on.
///
/// `from` (default trash): Rift Herald — the same Limited Play (R419.3), out
/// of the hand instead; Transpositionist's "play a unit" may take the Chosen
/// Champion out of its zone too (R420.1.a, 2026-10-09). Rek'Sai, Swarm Queen's
/// unit, out of Banishment. `reduce_energy`: Rumble, Hotheaded — "Reduce its
/// Energy cost by …", never below zero. `pay_optional` (default false):
/// R355.1.a — the card's optional additional cost was chosen (`askPlayExtra`).
///
/// TypeScript: `engine/src/abilities.ts:12379` (`playOutOfTrash`).
pub(crate) fn play_out_of_trash(
    state: &GameState,
    controller: &PlayerId,
    card_id: &str,
    place: &Location,
    ignore: Option<&PlayOutOfTrashIgnore>,
    from: Option<&PlayOutOfTrashFrom>,
    reduce_energy: Option<i64>,
    pay_optional: Option<bool>,
) -> EffectOutcome {
    let from = from.copied().unwrap_or(PlayOutOfTrashFrom::Trash);
    let pay_optional = pay_optional.unwrap_or(false);
    let ignore_all = ignore == Some(&PlayOutOfTrashIgnore::All);
    let played_from = match from {
        PlayOutOfTrashFrom::Champion => PlaySource::Champion,
        PlayOutOfTrashFrom::Hand => PlaySource::Hand,
        PlayOutOfTrashFrom::Trash => PlaySource::Trash,
        PlayOutOfTrashFrom::Banished => PlaySource::Banished,
    };
    let Some(card) = state.cards.get(card_id) else { return unchanged(state) };
    let options = CostOptions {
        played_from: Some(played_from),
        ignore_base_cost: ignore_all.then_some(true),
        waive_energy: (ignore == Some(&PlayOutOfTrashIgnore::Energy)).then_some(true),
        reduce_energy,
        pay_optional: pay_optional.then_some(true),
        // Orianna, Mechanical Marvel — "you may pay less": a play ignoring its
        // whole cost has nothing for it to take off, so it is passed up and kept.
        decline_discount: ignore_all.then_some(true),
        // Hunters' Circle — where it goes is priced too (`effectPlay`: no paid
        // permission is owed for a place the effect named).
        destination: Some(place.clone()),
        effect_play: Some(True),
        ..no_cost_options()
    };
    let cost = total_cost_of(state, controller, card_id, Some(&options));
    let player = seat_ref(state, controller);
    let remaining = spend(
        &player.rune_pool,
        &cost,
        &PaymentPurpose::PlayCard { card_type: card.r#type, in_showdown: Some(state.showdown.is_some()) },
    );
    let Some(remaining) = remaining else {
        // R356.2.b.1 — an optional cost that can't be paid was never an option:
        // the card is played without it.
        if pay_optional {
            return play_out_of_trash(state, controller, card_id, place, ignore, Some(&from), reduce_energy, None);
        }
        return EffectOutcome {
            state: state.clone(),
            events: vec![GameEvent::AbilityDeclined { player_id: *controller, card_id: card_id.into() }],
            pause: None,
        };
    };
    // R354 step 1 — out of the zone it is played from, and any waiting "your
    // next card costs less" was spent on it by `totalCostOf` above.
    let paid = consume_discount(state, controller, Some(card_id), Some(ignore_all));
    let mut seat = seat_ref(&paid, controller).clone();
    seat.rune_pool = remaining;
    match from {
        PlayOutOfTrashFrom::Hand => seat.hand.retain(|id| id != card_id),
        // R108.3.c — the Champion Zone empties for good.
        PlayOutOfTrashFrom::Champion => seat.champion = None,
        PlayOutOfTrashFrom::Banished => seat.banished.retain(|id| id != card_id),
        PlayOutOfTrashFrom::Trash => seat.trash.retain(|id| id != card_id),
    }
    let mut before_entry = paid;
    before_entry.players.insert(player_key(controller).into(), seat);
    let entered = enter_board(
        &before_entry,
        controller,
        card_id,
        place,
        &EnterBoardOptions { played_from, paid_additional_cost: pay_optional.then_some(true), shown_off: None },
    );
    let mut events = vec![GameEvent::CostPaid { player_id: *controller, card_id: card_id.into(), cost, for_ability: None }];
    events.extend(entered.events);
    EffectOutcome { state: entered.state, events, pause: None }
}

/// Gravity Field — "Opponents must pay [1][A] to move one or more units to
/// this battlefield", for a move an effect makes: every `moveTax` on a
/// permanent at `to` that `mover` does not control is paid now (`payNow`: the
/// pool, else the runes). `undefined` when one cannot be paid, and then the
/// unit does not move. Nothing is owed for a base.
///
/// TypeScript: `engine/src/abilities.ts:12478` (`payMoveTax`).
pub(crate) fn pay_move_tax(state: &GameState, to: &Location, mover: &PlayerId) -> Option<PayMoveTaxResult> {
    if !matches!(to, Location::Battlefield { .. }) {
        return Some(PayMoveTaxResult { state: state.clone(), events: Vec::new() });
    }
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    for permanent in state.permanents.values() {
        if !same_location(&permanent.location, to) {
            continue;
        }
        if controller_of(state, &permanent.card_id) == *mover {
            continue;
        }
        for ability in abilities_of(state, &permanent.card_id).iter() {
            let Ability::MoveTax { cost } = ability else { continue };
            let paid = pay_now(&current, mover, &permanent.card_id, &cost)?;
            current = paid.state;
            events.extend(paid.events);
        }
    }
    Some(PayMoveTaxResult { state: current, events })
}

/// Gravity Field — whether `mover` owes a `moveTax` to move a unit to `to` (see `payMoveTax`).
///
/// TypeScript: `engine/src/abilities.ts:12497` (`moveTaxOwed`).
pub(crate) fn move_tax_owed(state: &GameState, to: &Location, mover: &PlayerId) -> bool {
    if !matches!(to, Location::Battlefield { .. }) {
        return false;
    }
    state.permanents.values().any(|permanent| {
        same_location(&permanent.location, to)
            && controller_of(state, &permanent.card_id) != *mover
            && abilities_of(state, &permanent.card_id).iter().any(|ability| matches!(ability, Ability::MoveTax { .. }))
    })
}

/// Whether one of these moves has already brought a unit to `battlefieldId`:
/// the rest of the same Move owes Gravity Field nothing more (R204.4).
///
/// TypeScript: `engine/src/abilities.ts:12511` (`arrivedAt`).
pub(crate) fn arrived_at(events: &[GameEvent], battlefield_id: &str) -> bool {
    events.iter().any(|event| matches!(event, GameEvent::UnitMoved { to: Location::Battlefield { id }, .. } if id == battlefield_id))
}

/// R190.3.a: a unit arriving at a battlefield its controller doesn't control
/// applies Contested, however it got there. A spell that moves an enemy unit
/// onto your battlefield has to open a showdown just like a Standard Move;
/// without this the unit sat next to yours with no combat at all.
///
/// TypeScript: `engine/src/abilities.ts:12515` (`contestOnArrival`).
pub(crate) fn contest_on_arrival(battlefields: &IndexMap<Str, BattlefieldState>, to: &Location, mover: &PlayerId) -> IndexMap<Str, BattlefieldState> {
    let Location::Battlefield { id } = to else { return battlefields.clone() };
    let Some(battlefield) = battlefields.get(id) else { return battlefields.clone() };
    if battlefield.controller == Some(*mover) || battlefield.contested_by.is_some() {
        return battlefields.clone();
    }
    let mut out = battlefields.clone();
    out.insert(id.clone(), BattlefieldState { contested_by: Some(*mover), ..battlefield.clone() });
    out
}

/// Lady of Clockwork — "until you choose another gear with me": every gear
/// `sourceId` made a unit gear, other than `except`, stops being a unit. It
/// keeps what is attached to it and stays where it is (radiance-rules-update.md;
/// a non-[Deploy] gear at a battlefield goes home in the next cleanup, R149.3),
/// and sheds what only a unit carries: marked damage (R142, nothing to kill a
/// gear with Might of nothing) and a combat designation (R323.2).
///
/// TypeScript: `engine/src/abilities.ts:12536` (`endUnitGearsOf`).
pub fn end_unit_gears_of(state: &GameState, source_id: &str, except: Option<&str>) -> GameState {
    // `ending` holds the modifier objects themselves and is filtered out by
    // identity (`ending.includes(m)`); here, by position.
    let ending: Vec<usize> = state
        .modifiers
        .iter()
        .enumerate()
        .filter(|(_, m)| {
            matches!(&m.modification, Modification::BecomeUnit { by, .. } if by == source_id) && Some(m.target_id.as_str()) != except
        })
        .map(|(at, _)| at)
        .collect();
    if ending.is_empty() {
        return state.clone();
    }
    let mut next = state.clone();
    for &at in &ending {
        let target_id = &state.modifiers[at].target_id;
        let Some(permanent) = next.permanents.get(target_id) else { continue };
        let mut rest = permanent.clone();
        rest.designation = None;
        rest.damaged_by = None;
        rest.damage = 0;
        next.permanents.insert(target_id.clone(), rest);
    }
    next.modifiers = state.modifiers.iter().enumerate().filter(|(at, _)| !ending.contains(at)).map(|(_, m)| m.clone()).collect();
    next
}

/// Hexplosive Minefield — "play **that many**": the number written into the
/// effect's `count`, through a `delay` to the effect it schedules.
///
/// `"count" in effect` asks whether the object has the key, which is exactly
/// whether its JSON has it (an optional `count` is written only when set).
///
/// TypeScript: `engine/src/abilities.ts:12555` (`withCount`).
pub(crate) fn with_count(effect: &Effect, count: i64) -> Effect {
    if let Effect::Delay { at, effect: inner } = effect {
        return Effect::Delay { at: at.clone(), effect: Box::new(with_count(inner, count)) };
    }
    let mut value = serde_json::to_value(effect).expect("an Effect serializes");
    if let Some(fields) = value.as_object_mut() {
        if fields.contains_key("count") {
            fields.insert("count".into(), Value::from(count));
            return serde_json::from_value(value).expect("an Effect with its count set is an Effect");
        }
    }
    effect.clone()
}

/// Cataclysmic Duel — "Each player chooses a unit they control. Kill the rest."
/// Each player in `players` picks one of their own units in turn (R303.2.a);
/// a player with one unit has no choice to make, and one with none keeps
/// nothing. Once all have chosen, every other unit is killed together (R412),
/// so their deaths are one event and no Deathknell sees a half-finished board.
///
/// TypeScript: `engine/src/abilities.ts:12568` (`keepOneEach`).
pub(crate) fn keep_one_each(state: &GameState, context: &EffectContext, kept: &[Str], players: &[PlayerId]) -> EffectOutcome {
    let mut chosen: Vec<Str> = kept.to_vec();
    for (at, player) in players.iter().enumerate() {
        let theirs: Vec<Str> = state
            .permanents
            .values()
            .filter(|p| is_unit(state, &p.card_id) && controller_of(state, &p.card_id) == *player)
            .map(|p| p.card_id.clone())
            .collect();
        if theirs.len() <= 1 {
            chosen.extend(theirs);
            continue;
        }
        return EffectOutcome {
            state: state.clone(),
            events: Vec::new(),
            pause: Some(EffectPause {
                decision: PendingDecision {
                    player: *player,
                    prompt: DecisionPrompt::ChooseFromRevealed { legal: theirs.clone(), keep: 1, may_fund: None },
                },
                resume: Effect::KeepChosenUnit { kept: chosen, players: players[at + 1..].to_vec(), legal: theirs },
                context: context.clone(),
            }),
        };
    }
    let doomed: Vec<Str> = state
        .permanents
        .values()
        .filter(|p| is_unit(state, &p.card_id) && !chosen.contains(&p.card_id))
        .map(|p| p.card_id.clone())
        .collect();
    if doomed.is_empty() {
        return unchanged(state);
    }
    // Mordekaiser, Twice Slain — his controller is asked before the kill (the
    // unit they kept may be what he kills to pay); `killUnits` alone would
    // hand back the question and kill nobody.
    if death_question(state, &doomed, &IndexMap::default()).is_some() {
        let kill = Effect::KillBatch { ids: doomed, picks: None, asking: None, mark_spell_kills: None, first_offered: None };
        return execute(state, &kill, context);
    }
    // R412 kills "the rest"; a death with a replacement to order (R372, R373:
    // one Zhonya's Hourglass and two units dying) takes the first offered, this
    // kill's deviation, as `kill` does. `killUnits` alone would hand back the
    // question and kill nobody.
    let killed = kill_units_unasked(state, &doomed, None);
    EffectOutcome { state: killed.state, events: killed.events, pause: None }
}

/// Mordekaiser, Twice Slain — the next death among `ids` (dying together)
/// whose controller is to be asked whether to apply "you may kill a friendly
/// unit to … instead" (R371.2.a; R372's prompt, `orderReplacements`), given
/// the answers in `picks`. A unit another answer names to pay with is not
/// asked about, nor offered again (`payersNamed`, R373.1). Undefined when
/// there is nothing to ask, which is every kill without a Mordekaiser.
///
/// TypeScript: `engine/src/abilities.ts:12608` (`deathQuestion`).
pub(crate) fn death_question(state: &GameState, ids: &[Str], picks: &IndexMap<Str, Str>) -> Option<DeathQuestionResult> {
    let named = payers_named(state, picks);
    for card_id in ids {
        if picks.contains_key(card_id) || named.contains(card_id) {
            continue;
        }
        let Some(PaidDeathChoiceResult { legal, kills }) = paid_death_choice(state, card_id, Some(&named)) else { continue };
        return Some(DeathQuestionResult {
            card_id: card_id.clone(),
            decision: PendingDecision {
                // R371.2.a / R372 — the dying unit's controller, whoever is killing it.
                player: controller_of(state, card_id),
                prompt: DecisionPrompt::OrderReplacements { subject: card_id.clone(), legal, kills: Some(kills) },
            },
        });
    }
    None
}

/// The Ruination's kill: one kill of `ids` where a death with replacements to
/// order takes the first one offered (R372, unasked), after `answered`.
///
/// TypeScript: `engine/src/abilities.ts:12634` (`killTakingFirst`).
pub(crate) fn kill_taking_first(state: &GameState, ids: &[Str], answered: &IndexMap<Str, Str>) -> EffectOutcome {
    let mut picks: IndexMap<Str, Str> = answered.clone();
    let mut killed = kill_units(state, ids, Some(&picks));
    let mut guard = 0;
    while guard < ids.len() {
        let Some(choice) = &killed.choice else { break };
        let first = choice.options.first().expect("a replacement choice offers at least one option");
        picks.insert(choice.card_id.clone(), first.source_id.clone());
        killed = kill_units(state, ids, Some(&picks));
        guard += 1;
    }
    EffectOutcome { state: killed.state, events: killed.events, pause: None }
}

/// Gangplank, Naval — "[Empowered][>] If a spell or ability that chooses me
/// would stun me, give me -[M], or return me to hand, give me +3 [M] this turn instead."
/// R369/R370.1.b: the stun, the Might decrease or the return is replaced by an
/// increase, so none of the three happens. The modification is carried inside
/// [Empowered] (`empowered(...)`), so it is present in the unit's rules text
/// exactly while it applies.
///
/// "Chooses me" is read as: the unit is one of this resolution's choices
/// (R355.5), made by something other than the unit itself. Vendetta errata
/// (2026-07-23): "give me +3 [M] **this turn** instead". The printed +3 had no
/// duration, and lasted as long as he stayed (R477.3.b); it ends with the turn
/// now.
///
/// TypeScript: `engine/src/abilities.ts:12658` (`harmReplaced`).
pub(crate) fn harm_replaced(state: &GameState, target_id: &str, context: &EffectContext) -> Option<EffectOutcome> {
    if target_id == context.source_id || !context.targets.iter().any(|id| id == target_id) {
        return None;
    }
    let mut amount = 0;
    for ability in abilities_of(state, target_id).iter() {
        if let Ability::Passive { modification, .. } = &ability {
            if let Modification::HarmBecomesPump { amount: pump, .. } = &**modification {
                amount += pump;
            }
        }
    }
    if amount == 0 {
        return None;
    }
    let mut pumped = state.clone();
    pumped.modifiers.push(Modifier {
        id: format!("mod-{}-{}", state.modifiers.len(), target_id).into(),
        target_id: target_id.into(),
        modification: Modification::AddMight { layer: ModificationAddMightLayer::Arithmetic, amount, floor: None },
        duration: Duration::ThisTurn,
        until_leaves: None,
        until_ending_phase_of: None,
    });
    Some(EffectOutcome {
        state: pumped,
        events: vec![GameEvent::MightModified { player_id: context.controller, card_id: target_id.into(), amount, duration: Duration::ThisTurn }],
        pause: None,
    })
}

/// Chem-Baroness — "While your score is within 3 points of the Victory Score,
/// your Gold [Add] an additional [1]." Read off the Gold's controller's Legend
/// as the Gold's own ability resolves.
///
/// TypeScript: `engine/src/abilities.ts:12690` (`goldBonus`).
pub fn gold_bonus(state: &GameState, context: &EffectContext) -> i64 {
    let Some(card) = state.cards.get(&context.source_id) else { return 0 };
    // The engine names the Gold token here (port/PORT-SPECIAL-CASES.md).
    if card.is_token.is_none() || card.name != "Gold" {
        return 0;
    }
    let mut bonus = 0;
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    for legend_id in legends_of(state, &context.controller) {
        let abilities: &[Ability] = state.cards.get(&legend_id).map(|card| card.abilities.as_slice()).unwrap_or(&[]);
        for ability in abilities {
            let Ability::Passive { modification, .. } = ability else { continue };
            let Modification::GoldExtraEnergy { amount, when, .. } = &**modification else { continue };
            let applies = match when {
                None => true,
                Some(when) => crate::conditions::holds(
                    state,
                    when,
                    &ConditionContext {
                        controller: context.controller,
                        source_id: legend_id.clone(),
                        targets: Vec::new(),
                        source_location: None,
                        source_alone: None,
                        paid_additional_cost: None,
                        played_from: None,
                        event_location: None,
                        source_might: None,
                        shown_off: None,
                    },
                ),
            };
            if applies {
                bonus += amount;
            }
        }
    }
    bonus
}

/// Consuming Curse — "This deals 1 Bonus Damage for each card with this name in
/// your trash" (R712). Printed names: R711 reads a card in a trash as printed.
/// The resolving spell is on the chain, not in the trash, so it never counts
/// itself.
///
/// TypeScript: `engine/src/abilities.ts:12713` (`namedTrashBonus`).
pub(crate) fn named_trash_bonus(state: &GameState, per: Option<i64>, context: &EffectContext) -> i64 {
    let Some(per) = per else { return 0 };
    let Some(name) = state.cards.get(&context.source_id).map(|card| card.name.as_str()) else { return 0 };
    let count = seat_ref(state, &context.controller)
        .trash
        .iter()
        .filter(|id| **id != context.source_id && state.cards.get(*id).map(|card| card.name.as_str()) == Some(name))
        .count() as i64;
    per * count
}

/// R712 — Bonus Damage a player's spells and abilities deal: Rabadon's
/// Deathcrown's 3 "while this is attached". R714.1 — never negative.
///
/// TypeScript: `engine/src/abilities.ts:12725` (`bonusDamageFor`).
pub(crate) fn bonus_damage_for(state: &GameState, player_id: &PlayerId, source_id: Option<&str>) -> i64 {
    let mut total = 0;
    // Ravenborn Tome — the spell itself was handed Bonus Damage as it was played.
    if let Some(source_id) = source_id {
        if !state.permanents.contains_key(source_id) {
            for modifier in &state.modifiers {
                if modifier.target_id == source_id {
                    if let Modification::BonusDamage { amount, .. } = &modifier.modification {
                        total += amount;
                    }
                }
            }
        }
    }
    for permanent in state.permanents.values() {
        // Rabadon's Deathcrown — "(while this is attached)". R718.3 appends its text
        // to the Top-Most Card's, R191.5.a makes that card's controller the "your",
        // and R718.5.f keeps the gear's own controller out of it: a stolen wearer
        // brings the bonus to its taker. R719.5 — with its host gone it is not attached.
        if let Some(host) = permanent.attached_to.as_deref() {
            if state.permanents.contains_key(host) && controller_of(state, host) == *player_id {
                total += state
                    .cards
                    .get(&permanent.card_id)
                    .and_then(|card| card.attachment.as_ref())
                    .and_then(|attachment| attachment.bonus_damage)
                    .unwrap_or(0);
            }
        }
        // Annie, Fiery — a unit's own "Your spells and abilities deal 1 Bonus Damage".
        // R477.1.a, R191.5.a — "your" is whoever controls her now.
        if controller_of(state, &permanent.card_id) == *player_id {
            total += passive_amount(state, permanent, &PassiveAmountOp::BonusDamage, source_id);
        }
    }
    total.max(0)
}

/// Void Gate — "Spells and abilities deal 1 Bonus Damage to units here"
/// (Origins errata). R712's Bonus Damage keyed to where the damaged unit stands, from
/// the battlefield's own passive, whoever's spell or ability it is. It names
/// no "you", so it applies whether or not anyone controls the battlefield.
///
/// TypeScript: `engine/src/abilities.ts:12752` (`bonusDamageAt`).
pub(crate) fn bonus_damage_at(state: &GameState, target_id: &str) -> i64 {
    let Some(Location::Battlefield { id }) = state.permanents.get(target_id).map(|permanent| &permanent.location) else { return 0 };
    let mut total = 0;
    let abilities: &[Ability] = state.cards.get(id).map(|card| card.abilities.as_slice()).unwrap_or(&[]);
    for ability in abilities {
        let Ability::Passive { modification, scope, .. } = ability else { continue };
        let Modification::BonusDamage { amount, .. } = &**modification else { continue };
        if !matches!(scope, PassiveScope::AllUnits { here: Some(true), .. }) {
            continue;
        }
        total += amount;
    }
    total
}

/// Mel, Newly Awakened's additional -1 [M], summed over a player's permanents.
///
/// TypeScript: `engine/src/abilities.ts:12765` (`extraMinusMightFor`).
pub(crate) fn extra_minus_might_for(state: &GameState, player_id: &PlayerId) -> i64 {
    let mut total = 0;
    for permanent in state.permanents.values() {
        // R477.1.a, R191.5.a — a stolen Mel's "you" is whoever controls her now.
        if controller_of(state, &permanent.card_id) == *player_id {
            total += passive_amount(state, permanent, &PassiveAmountOp::ExtraMinusMight, None);
        }
    }
    total
}

/// A permanent's own passive amount of one of the player-wide ops, honouring
/// the one condition those cards print ([Empowered]). `dealer_id`: what is
/// dealing the damage, for Bonus Damage that asks (Ziggs, Short-Fused).
///
/// TypeScript: `engine/src/abilities.ts:12777` (`passiveAmount`).
pub(crate) fn passive_amount(state: &GameState, permanent: &PermanentState, op: &PassiveAmountOp, dealer_id: Option<&str>) -> i64 {
    let mut total = 0;
    let abilities: &[Ability] = state.cards.get(&permanent.card_id).map(|card| card.abilities.as_slice()).unwrap_or(&[]);
    for ability in abilities {
        let Ability::Passive { modification, condition, .. } = ability else { continue };
        let (amount, gear_abilities) = match (op, &**modification) {
            (PassiveAmountOp::BonusDamage, Modification::BonusDamage { amount, gear_abilities, .. }) => (*amount, gear_abilities.is_some()),
            (PassiveAmountOp::ExtraMinusMight, Modification::ExtraMinusMight { amount, .. }) => (*amount, false),
            _ => continue,
        };
        if matches!(condition, Some(PassiveCondition::Empowered {})) && permanent.empowered.is_none() {
            continue;
        }
        // Ziggs, Short-Fused — "Abilities of friendly gear": the source of the
        // damage is a gear (R711: a Bomb that has died is still read as one), and
        // a gear is never a spell, so anything it deals is an ability's damage.
        if gear_abilities && dealer_id.and_then(|dealer| state.cards.get(dealer)).map(|card| card.r#type) != Some(CardType::Gear) {
            continue;
        }
        total += amount;
    }
    total
}

/// Hextech Anomaly — how much [A] a player could pay right now: Power already
/// in the pool, plus one for every rune they could recycle (R416).
///
/// TypeScript: `engine/src/abilities.ts:12807` (`anyPowerAvailable`).
pub(crate) fn any_power_available(state: &GameState, player_id: &PlayerId) -> i64 {
    let seat = seat_ref(state, player_id);
    let in_pool: i64 = seat.rune_pool.buckets.iter().map(|bucket| bucket.universal_power + bucket.power.values().sum::<i64>()).sum();
    in_pool + seat.runes.len() as i64
}

/// Pays `amount` of [A] the way Bullet Time's resolution does: Power in the
/// pool first, then runes recycled for the rest, exhausted ones first (R416
/// puts no ready requirement on recycling). Undefined when it can't be paid.
///
/// TypeScript: `engine/src/abilities.ts:12821` (`payAnyPower`).
pub(crate) fn pay_any_power(state: &GameState, player_id: &PlayerId, amount: i64) -> Option<PayAnyPowerResult> {
    let mut seat = seat_ref(state, player_id).clone();
    let mut owed = amount;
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
    // Exhausted runes first, keeping channel order among equals (a stable sort).
    let exhausted = |id: &Str| state.runes.get(id).map(|rune| rune.exhausted).unwrap_or(false);
    let mut recyclable = seat.runes.clone();
    recyclable.sort_by_key(|id| if exhausted(id) { 0 } else { 1 });
    if (recyclable.len() as i64) < owed {
        return None;
    }
    let gone: Vec<Str> = recyclable[..js_slice_end(recyclable.len(), owed)].to_vec();
    let mut runes = state.runes.clone();
    for id in &gone {
        runes.shift_remove(id);
    }
    seat.runes.retain(|id| !gone.contains(id));
    seat.rune_deck.extend(gone.iter().cloned());
    let mut next = state.clone();
    next.runes = runes;
    next.players.insert(player_key(player_id).into(), seat);
    Some(PayAnyPowerResult {
        state: next,
        events: gone.iter().map(|card_id| GameEvent::RuneRecycled { player_id: *player_id, card_id: card_id.clone() }).collect(),
    })
}

/// Checked against the TypeScript oracle: `tests/abilities_core/` holds the
/// cases (`fixture.json`, made by `gen-fixture.ts`) and this test module,
/// kept there beside its data.
#[cfg(test)]
#[path = "../tests/abilities_core/oracle.rs"]
mod oracle;
