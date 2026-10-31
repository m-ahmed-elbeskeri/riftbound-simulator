//! Port of `engine/src/replacements.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R369 — a replacement effect "intercedes during the execution of a Game
//! Effect and alters its execution". It is not a trigger: R370.1.a.1 is
//! explicit that replacing an event is the same as the action that generated it
//! *not occurring*, so a replaced death fires no Deathknell.

use crate::prelude::*;

use crate::conditions::holds;
use crate::cost::spend;
use crate::decisions::legal_targets;
use crate::layers::{has_keyword, controller_of, is_unit, might_of, next_unit_keywords, off_hand_grants_from, restricted, tags_of};
use crate::pay_now::pay_now;
use crate::state::{legend_exhausted, legends_in, player_key, same_location};

/// `state.cards[cardId]?.abilities ?? []`.
fn printed_abilities<'a>(state: &'a GameState, card_id: &str) -> &'a [Ability] {
    state.cards.get(card_id).map(|card| card.abilities.as_slice()).unwrap_or(&[])
}

/// A condition context with only the three fields every caller here sets.
fn bare_context(controller: PlayerId, source_id: &str) -> ConditionContext {
    ConditionContext {
        controller,
        source_id: source_id.into(),
        targets: Vec::new(),
        source_location: None,
        source_alone: None,
        paid_additional_cost: None,
        played_from: None,
        event_location: None,
        source_might: None,
        shown_off: None,
    }
}

/// `state.triggeredThisTurn[tally] ?? 0`.
fn tally_of(state: &GameState, tally: &str) -> i64 {
    state.triggered_this_turn.get(tally).copied().unwrap_or(0)
}

/// Every entry replacement on a card. R805.1.a's [Accelerate] — "If you do, I
/// enter ready" — is derived from the keyword rather than written out per card,
/// which is what lets it stop being a special case at the play site.
///
/// TypeScript: `engine/src/replacements.ts:98` (`entryReplacementsOf`).
pub fn entry_replacements_of(state: &GameState, card_id: &str) -> Vec<EntryReplacement> {
    let mut found: Vec<EntryReplacement> = Vec::new();

    if has_keyword(state, card_id, Keyword::Accelerate) {
        found.push(EntryReplacement {
            ready: Some(True),
            enter_at: None,
            when: Some(Condition::PaidAdditionalCost {}),
            for_friendly_units: None,
            for_friendly_tokens: None,
            for_other_units: None,
            exhausted: None,
            then_cant_move: None,
        });
    }

    for ability in printed_abilities(state, card_id) {
        let Ability::EntryReplacement {
            ready,
            enter_at,
            when,
            for_friendly_units,
            for_friendly_tokens,
            for_other_units,
            exhausted,
            then_cant_move,
        } = ability
        else {
            continue;
        };
        found.push(EntryReplacement {
            ready: *ready,
            enter_at: *enter_at,
            when: when.clone(),
            for_friendly_units: *for_friendly_units,
            for_friendly_tokens: *for_friendly_tokens,
            for_other_units: *for_other_units,
            exhausted: *exhausted,
            then_cant_move: *then_cant_move,
        });
    }

    found
}

/// Whether `cardId` enters ready rather than exhausted. R370.1.c — replacement
/// effects are applied "before any qualifying event has actually occurred", so
/// this is asked while the permanent is still being built, not corrected after.
///
/// TypeScript: `engine/src/replacements.ts:122` (`entersReady`).
pub fn enters_ready(state: &GameState, player_id: &PlayerId, card_id: &str, context: &EntersReadyContext) -> bool {
    // Rek'Sai, Breacher — a unit played from anywhere other than a hand has
    // [Accelerate] (R805.1.a): with the cost paid, it enters ready. Asked here
    // because the card has already left the zone that granted it.
    if context.paid_additional_cost == Some(true)
        && context.played_from.is_some()
        && context.played_from != Some(PlaySource::Hand)
        && off_hand_grants_from(state, player_id, card_id, None).contains(&Keyword::Accelerate)
    {
        return true;
    }
    // Firelights' Hideout — "the next unit you play this turn has [Accelerate]"
    // (R805.1.a): the grant waits on the player, not on a card that has already
    // left its zone, so it is asked here the same way.
    if context.paid_additional_cost == Some(true)
        && state.cards.get(card_id).map(|card| card.r#type) == Some(CardType::Unit)
        && next_unit_keywords(state, player_id).contains(&Keyword::Accelerate)
    {
        return true;
    }
    let mut asked = bare_context(*player_id, card_id);
    // R355.5's choices are already made by now, but none of these ask about
    // them: they describe how the unit itself arrives.
    asked.paid_additional_cost = context.paid_additional_cost;
    // Shadow — "If you play me **to a battlefield**, I enter ready."
    asked.event_location = context.entry_location.clone();
    // Incorrigible Construct — "I enter ready if you showed off" (R832.1.c.1).
    asked.shown_off = context.shown_off.clone();

    if entry_replacements_of(state, card_id).iter().any(|replacement| {
        replacement.ready.is_some()
            && replacement.for_friendly_units.is_none()
            && replacement.for_friendly_tokens.is_none()
            && replacement.for_other_units.is_none()
            && replacement.when.as_ref().map_or(true, |when| holds(state, when, &asked))
    }) {
        return true;
    }

    // Wuju Master's "Your units enter ready", read off the player's Legend and
    // permanents, each asked as its own source.
    if state.cards.get(card_id).map(|card| card.r#type) != Some(CardType::Unit) {
        return false;
    }
    // Firebrand Raider — "Other units enter ready": read off every permanent on
    // the board, whoever controls it. The Raider is not on the board as it
    // enters itself, which is the "other".
    if state.permanents.values().any(|permanent| {
        permanent.card_id != card_id
            && printed_abilities(state, &permanent.card_id).iter().any(|ability| match ability {
                Ability::EntryReplacement { for_other_units: Some(True), ready: Some(True), when, .. } => {
                    // R477.1.a — "you" in its condition is whoever controls it now.
                    when.as_ref().map_or(true, |when| holds(state, when, &bare_context(controller_of(state, &permanent.card_id), &permanent.card_id)))
                }
                _ => false,
            })
    }) {
        return true;
    }
    let seat = state.players.get(player_key(player_id));
    let mut granters: Vec<Str> = seat.map(legends_in).unwrap_or_default();
    // R477.1.a — a stolen Magma Wurm readies its taker's units.
    granters.extend(state.permanents.values().filter(|permanent| controller_of(state, &permanent.card_id) == *player_id).map(|permanent| permanent.card_id.clone()));
    granters.iter().any(|source_id| {
        printed_abilities(state, source_id).iter().any(|ability| match ability {
            Ability::EntryReplacement { for_friendly_units: Some(True), ready: Some(True), when, .. } => when.as_ref().map_or(true, |when| {
                let mut asked = bare_context(*player_id, source_id);
                // The Exile — "units you play **to battlefields you control**":
                // where this unit is entering.
                asked.event_location = context.entry_location.clone();
                holds(state, when, &asked)
            }),
            _ => false,
        })
    })
}

/// Entrenched Boar — whether `cardId` arrives unable to move this turn: one of
/// its own "enters ready" replacements that applies to this entry says so
/// (`EntryReplacement.thenCantMove`). Asked beside `entersReady`, of the same
/// entry, and never of a replacement another card grants.
///
/// TypeScript: `engine/src/replacements.ts:231` (`entersUnableToMove`).
pub fn enters_unable_to_move(state: &GameState, player_id: &PlayerId, card_id: &str, context: &EntersUnableToMoveContext) -> bool {
    let mut asked = bare_context(*player_id, card_id);
    asked.paid_additional_cost = context.paid_additional_cost;
    asked.event_location = context.entry_location.clone();
    asked.shown_off = context.shown_off.clone();
    entry_replacements_of(state, card_id).iter().any(|replacement| {
        replacement.ready.is_some()
            && replacement.then_cant_move.is_some()
            && replacement.for_friendly_units.is_none()
            && replacement.for_friendly_tokens.is_none()
            && replacement.when.as_ref().map_or(true, |when| holds(state, when, &asked))
    })
}

/// Renata Glasc, Industrialist — "Your tokens enter ready." R184.1 lets the
/// creating effect say how a token enters; this is the board saying it for
/// every token `playerId` makes, gear as well as units. Read off the player's
/// Legend and the permanents they control, each asked as its own source.
///
/// TypeScript: `engine/src/replacements.ts:261` (`tokensEnterReady`).
pub fn tokens_enter_ready(state: &GameState, player_id: &PlayerId) -> bool {
    let seat = state.players.get(player_key(player_id));
    let mut granters: Vec<Str> = seat.map(legends_in).unwrap_or_default();
    granters.extend(
        state
            .permanents
            .values()
            .filter(|permanent| controller_of(state, &permanent.card_id) == *player_id)
            .map(|permanent| permanent.card_id.clone()),
    );
    granters.iter().any(|source_id| {
        printed_abilities(state, source_id).iter().any(|ability| match ability {
            Ability::EntryReplacement { for_friendly_tokens: Some(True), ready: Some(True), when, .. } => {
                when.as_ref().map_or(true, |when| holds(state, when, &bare_context(*player_id, source_id)))
            }
            _ => false,
        })
    })
}

/// The name an option goes by in R372's prompt (`orderReplacements`).
///
/// TypeScript: `engine/src/replacements.ts:367` (`answerOf`).
pub fn answer_of(option: &ApplicableReplacement) -> Str {
    option.answer.clone().unwrap_or_else(|| option.source_id.clone())
}

/// `{ op: "seq", steps: [first, instead] }`.
fn seq(first: Effect, instead: &Effect) -> Effect {
    Effect::Seq { steps: vec![first, instead.clone()] }
}

/// Every replacement that could apply to `cardId` dying. R374 — a replacement's
/// controller is the controller of its source, which is who R372 may have to
/// ask about ordering.
///
/// TypeScript: `engine/src/replacements.ts:376` (`deathReplacementsFor`).
pub fn death_replacements_for(state: &GameState, card_id: &str) -> Vec<ApplicableReplacement> {
    let Some(dying) = state.permanents.get(card_id) else { return Vec::new() };

    let mut found: Vec<ApplicableReplacement> = Vec::new();

    for source in state.permanents.values() {
        for (index, ability) in printed_abilities(state, &source.card_id).iter().enumerate() {
            let Ability::Replacement { scope, instead, once_per_turn, kill_to_apply, .. } = ability else { continue };
            if !replacement_covers(state, scope, source, dying) {
                continue;
            }

            // R371.1 — "may only be applied to the specified number of events each
            // turn. Once they have been applied to that many, they cannot be applied
            // to a later event in the same turn."
            let tally = format!("replace:{}#{}", source.card_id, index);
            if once_per_turn.is_some() && tally_of(state, &tally) >= 1 {
                continue;
            }

            // Mordekaiser, Twice Slain — "you may kill a friendly unit to …
            // instead": one option per unit that could be killed for it, each named
            // by that unit, and none at all when nothing could pay (R371.2.b).
            if let Some(kill_to_apply) = kill_to_apply {
                let controller = controller_of(state, &source.card_id);
                for payer in legal_targets(state, &controller, kill_to_apply, Some(&source.card_id), None, None, None, None) {
                    if payer == card_id || !state.permanents.contains_key(&payer) {
                        continue;
                    }
                    found.push(ApplicableReplacement {
                        source_id: source.card_id.clone(),
                        controller,
                        instead: (**instead).clone(),
                        tally: tally.clone().into(),
                        optional: Some(True),
                        unasked_takes: None,
                        reusable: None,
                        pays_with: Some(payer.clone()),
                        answer: Some(payer),
                    });
                }
                continue;
            }

            found.push(ApplicableReplacement {
                source_id: source.card_id.clone(),
                controller: controller_of(state, &source.card_id),
                instead: (**instead).clone(),
                tally: tally.into(),
                optional: None,
                unasked_takes: None,
                reusable: if once_per_turn.is_none() { Some(True) } else { None },
                pays_with: None,
                answer: None,
            });
        }
    }

    // Altar of Blood — a battlefield's replacement for the units standing on
    // it. A battlefield is no permanent, so it is swept here; R190.6.c lets it
    // apply uncontrolled, because the text names the player who decides.
    if let Location::Battlefield { id: battlefield_id } = &dying.location {
        if is_unit(state, card_id) {
            for (index, ability) in printed_abilities(state, battlefield_id).iter().enumerate() {
                let Ability::Replacement { scope, instead, once_per_turn, during_combat, unit_controller_pays, .. } = ability else {
                    continue;
                };
                if !matches!(scope, PassiveScope::AllUnits { here: Some(true), .. }) {
                    continue;
                }
                if during_combat.is_some() && dying.designation.is_none() {
                    continue;
                }
                let tally = format!("replace:{}#{}", battlefield_id, index);
                if once_per_turn.is_some() && tally_of(state, &tally) >= 1 {
                    continue;
                }
                let price = unit_controller_pays;
                let payer = controller_of(state, card_id);
                if let Some(price) = price {
                    if pay_now(state, &payer, card_id, price).is_none() {
                        continue;
                    }
                }
                found.push(ApplicableReplacement {
                    source_id: battlefield_id.clone(),
                    controller: match price {
                        None => state.battlefields.get(battlefield_id).and_then(|battlefield| battlefield.controller).unwrap_or(payer),
                        Some(_) => payer,
                    },
                    instead: match price {
                        None => (**instead).clone(),
                        Some(price) => seq(Effect::PayCost { cost: price.clone() }, instead),
                    },
                    tally: tally.into(),
                    optional: price.as_ref().map(|_| True),
                    unasked_takes: None,
                    // R373.2 — "a unit here", with no "next time" or "once": every unit
                    // dying here together may be paid for, each on its own.
                    reusable: if once_per_turn.is_none() { Some(True) } else { None },
                    pays_with: None,
                    answer: None,
                });
            }
        }
    }

    // R107.4.c — a Legend is a Game Object too, at no location (R107.4.b), so
    // only the scopes that do not ask "here" can reach from it.
    let owner = controller_of(state, card_id);
    let seat = state.players.get(player_key(&owner));
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
    let legends: Vec<Str> = match seat {
        Some(seat) if is_unit(state, card_id) => legends_in(seat),
        _ => Vec::new(),
    };
    for legend_id in &legends {
        let Some(seat) = seat else { continue };
        for (index, ability) in printed_abilities(state, legend_id).iter().enumerate() {
            let Ability::Replacement { scope, instead, once_per_turn, buffed_only, legend_cost, .. } = ability else { continue };
            if !matches!(scope, PassiveScope::FriendlyUnits { .. }) {
                continue;
            }
            if buffed_only.is_some() && dying.buffed.is_none() {
                continue;
            }
            if let Some(legend_cost) = legend_cost {
                if legend_exhausted(state, legend_id) {
                    continue;
                }
                let purpose = PaymentPurpose::ActivateAbility { source_type: Some(CardType::Legend), in_showdown: Some(state.showdown.is_some()) };
                if spend(&seat.rune_pool, legend_cost, &purpose).is_none() {
                    continue;
                }
            }
            let tally = format!("replace:{}#{}", legend_id, index);
            if once_per_turn.is_some() && tally_of(state, &tally) >= 1 {
                continue;
            }
            found.push(ApplicableReplacement {
                source_id: legend_id.clone(),
                controller: owner,
                instead: match legend_cost {
                    None => (**instead).clone(),
                    Some(cost) => seq(Effect::PayLegendCost { cost: cost.clone() }, instead),
                },
                tally: tally.into(),
                optional: None,
                unasked_takes: None,
                reusable: None,
                pays_with: None,
                answer: None,
            });
        }
    }

    // Guardian Angel — "If I would die, kill Guardian Angel instead…": text an
    // Equipment appends to its unit (R434.1.c), so "I" is the unit and the
    // replacement's source is the Equipment.
    for attached in state.permanents.values() {
        if attached.attached_to.as_deref() != Some(card_id) {
            continue;
        }
        let abilities: &[Ability] = state
            .cards
            .get(&attached.card_id)
            .and_then(|card| card.attachment.as_ref())
            .and_then(|attachment| attachment.abilities.as_deref())
            .unwrap_or(&[]);
        for (index, ability) in abilities.iter().enumerate() {
            let Ability::Replacement { scope: PassiveScope::SelfRef {}, instead, once_per_turn, .. } = ability else { continue };
            let tally = format!("replace:{}#attached{}", attached.card_id, index);
            if once_per_turn.is_some() && tally_of(state, &tally) >= 1 {
                continue;
            }
            found.push(ApplicableReplacement {
                source_id: attached.card_id.clone(),
                controller: controller_of(state, &attached.card_id),
                instead: (**instead).clone(),
                tally: tally.into(),
                optional: None,
                unasked_takes: None,
                reusable: None,
                pays_with: None,
                answer: None,
            });
        }
    }

    // Highlander — "The next time it dies this turn, recall it exhausted
    // instead." A replacement granted to one unit for a while, so it rides the
    // modifier list; R371.1's once is the same tally a printed one uses.
    for modifier in &state.modifiers {
        if modifier.target_id != card_id {
            continue;
        }
        let Modification::DeathShield { instead, controller, cost, .. } = &modifier.modification else { continue };
        let tally = format!("replace:{}", modifier.id);
        if tally_of(state, &tally) >= 1 {
            continue;
        }
        // Unlicensed Armory — "you may pay [Fury] to recall it … instead": offered
        // only while the price can be paid, and declinable ("may"), as Altar of
        // Blood's is. A kill that cannot stop to ask pays (`unaskedTakes`,
        // mechanic-survey.md).
        if let Some(price) = cost {
            if pay_now(state, controller, card_id, price).is_none() {
                continue;
            }
        }
        found.push(ApplicableReplacement {
            source_id: card_id.into(),
            controller: *controller,
            instead: match cost {
                None => (**instead).clone(),
                Some(price) => seq(Effect::PayCost { cost: price.clone() }, instead),
            },
            tally: tally.into(),
            optional: cost.as_ref().map(|_| True),
            unasked_takes: cost.as_ref().map(|_| True),
            reusable: None,
            pays_with: None,
            answer: None,
        });
    }

    found
}

/// Honeyfruit — a gear that enters exhausted rather than ready (R359.2.d).
///
/// TypeScript: `engine/src/replacements.ts:528` (`entersExhausted`).
pub fn enters_exhausted(state: &GameState, card_id: &str) -> bool {
    entry_replacements_of(state, card_id).iter().any(|replacement| replacement.exhausted.is_some())
}

/// Whether a replacement's scope covers this dying unit. The same shapes a
/// passive uses, because they ask the same question — "is this one of mine,
/// here, weaker than me".
///
/// TypeScript: `engine/src/replacements.ts:537` (`replacementCovers`).
pub(crate) fn replacement_covers(state: &GameState, scope: &PassiveScope, source: &PermanentState, dying: &PermanentState) -> bool {
    // R133.8 — a tag narrows any of the unit scopes, the same way it does for a
    // passive. Read through the layers so a copy is covered by what it copied.
    let tag = match scope {
        PassiveScope::SelfRef {} => None,
        PassiveScope::OtherFriendlyUnits { tag, .. }
        | PassiveScope::FriendlyUnits { tag, .. }
        | PassiveScope::EnemyUnits { tag, .. }
        | PassiveScope::AllUnits { tag, .. }
        | PassiveScope::FriendlyGear { tag, .. } => tag.as_ref(),
    };
    if let Some(tag) = tag {
        if !tags_of(state, &dying.card_id).contains(tag) {
            return false;
        }
    }

    match scope {
        PassiveScope::SelfRef {} => source.card_id == dying.card_id,

        PassiveScope::OtherFriendlyUnits { here, .. } | PassiveScope::FriendlyUnits { here, .. } => {
            if matches!(scope, PassiveScope::OtherFriendlyUnits { .. }) && source.card_id == dying.card_id {
                return false;
            }
            if controller_of(state, &source.card_id) != controller_of(state, &dying.card_id) {
                return false;
            }
            if !is_unit(state, &dying.card_id) {
                return false;
            }
            if *here == Some(true) && !same_location(&source.location, &dying.location) {
                return false;
            }
            // Soraka, Wanderer — "if it has less Might than me": compared as the
            // death is about to happen, which is when R370.1.c applies it.
            if let PassiveScope::FriendlyUnits { weaker_than_source: Some(True), .. } = scope {
                if source.card_id == dying.card_id {
                    return false;
                }
                return might_of(state, &dying.card_id) < might_of(state, &source.card_id);
            }
            true
        }

        PassiveScope::EnemyUnits { here, weaker_than_source, .. } => {
            if controller_of(state, &source.card_id) == controller_of(state, &dying.card_id) {
                return false;
            }
            if !is_unit(state, &dying.card_id) {
                return false;
            }
            if *here == Some(true) && !same_location(&source.location, &dying.location) {
                return false;
            }
            if weaker_than_source.is_some() {
                return might_of(state, &dying.card_id) < might_of(state, &source.card_id);
            }
            true
        }

        PassiveScope::AllUnits { here, .. } => {
            if !is_unit(state, &dying.card_id) {
                return false;
            }
            if *here == Some(true) {
                return same_location(&source.location, &dying.location);
            }
            true
        }

        // "Your gear" (Watchful Curator's scope): a gear its source's controller
        // controls. No replacement in the pool uses it; it is here so the scopes
        // a passive and a replacement share stay one list.
        PassiveScope::FriendlyGear { here, .. } => {
            if controller_of(state, &source.card_id) != controller_of(state, &dying.card_id) {
                return false;
            }
            if state.cards.get(&dying.card_id).map(|card| card.r#type) != Some(CardType::Gear) {
                return false;
            }
            if *here == Some(true) {
                return same_location(&source.location, &dying.location);
            }
            true
        }
    }
}

/// Whether a damage replacement's `from` covers damage of this kind
/// (`entry.from === "any" || entry.from === from`).
fn from_covers(entry: &DamageReplacement, from: &DamageReplacementsForFrom) -> bool {
    match entry.from {
        EffectPreventDamageFrom::Any => true,
        EffectPreventDamageFrom::SpellOrAbility => *from == DamageReplacementsForFrom::SpellOrAbility,
    }
}

/// R369.2 / R437 — every replacement watching damage of this kind headed at
/// this unit, in creation order and before any has been applied.
///
/// TypeScript: `engine/src/replacements.ts:625` (`damageReplacementsFor`).
pub fn damage_replacements_for(state: &GameState, card_id: &str, from: &DamageReplacementsForFrom) -> Vec<DamageReplacement> {
    state.damage_replacements.iter().filter(|entry| damage_replacement_covers(entry, card_id, from)).cloned().collect()
}

fn damage_replacement_covers(entry: &DamageReplacement, card_id: &str, from: &DamageReplacementsForFrom) -> bool {
    entry.target_id.as_deref().map_or(true, |target| target == card_id) && from_covers(entry, from)
}

/// R372's question: do several replacements apply to this damage, so that the
/// controller of the unit has an order to choose? The order changes the number
/// — the rules' own example has prevent-then-double landing differently from
/// double-then-prevent.
///
/// TypeScript: `engine/src/replacements.ts:643` (`ambiguousDamage`).
pub fn ambiguous_damage(state: &GameState, card_id: &str, from: &DamageReplacementsForFrom) -> Option<Vec<Str>> {
    let mut sources: Vec<Str> = Vec::new();
    for entry in damage_replacements_for(state, card_id, from) {
        if !sources.contains(&entry.source_id) {
            sources.push(entry.source_id);
        }
    }
    if sources.len() > 1 {
        Some(sources)
    } else {
        None
    }
}

/// `{ kind: "prevent", amount }` with a number.
fn prevent(amount: i64) -> DamageReplacementOp {
    DamageReplacementOp::Prevent { amount: EffectPreventDamageAmount::Number(amount) }
}

/// Damage on its way to a unit, after every replacement has had its say.
/// R437.2.a allows the result to be 0 — "equivalent to not dealing damage".
///
/// `order` is R372's answer, as source card ids. Without one the replacements
/// apply in creation order, which is only reached when there is nothing to
/// choose between.
///
/// TypeScript: `engine/src/replacements.ts:664` (`replaceDamage`).
pub fn replace_damage(
    state: &GameState,
    card_id: &str,
    amount: i64,
    from: &DamageReplacementsForFrom,
    order: Option<&[Str]>,
    actor: Option<&PlayerId>,
) -> ReplaceDamageResult {
    let order: &[Str] = order.unwrap_or(&[]);
    // Ambessa — "I can't be dealt damage unless I'm in combat". A restriction,
    // not a prevention: nothing replaces the event, it simply cannot happen.
    // R437.2.a already treats an amount of 0 as "equivalent to not dealing
    // damage", so this is the same outcome without a replacement to order.
    let context = RestrictedContext {
        actor: actor.copied(),
        to: None,
        by_spell_or_ability: Some(*from == DamageReplacementsForFrom::SpellOrAbility),
        awaken: None,
    };
    if restricted(state, card_id, &RestrictedAction::BeDealtDamage, Some(&context)) {
        return ReplaceDamageResult { state: state.clone(), amount: 0, events: Vec::new() };
    }

    // Each with its position in the list: an id is built from the list's length,
    // so it repeats once an earlier entry has gone (R438.3 reduces each Prevent
    // Value by what that one prevented).
    let applicable: Vec<(usize, &DamageReplacement)> =
        state.damage_replacements.iter().enumerate().filter(|(_, entry)| damage_replacement_covers(entry, card_id, from)).collect();
    if applicable.is_empty() {
        return ReplaceDamageResult { state: state.clone(), amount, events: Vec::new() };
    }

    let position = |source_id: &str| order.iter().position(|id| id == source_id);
    let mut ranked = applicable;
    // Stable, as `Array.prototype.sort` is: unlisted ones keep creation order, last.
    ranked.sort_by(|(_, a), (_, b)| match (position(&a.source_id), position(&b.source_id)) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(left), Some(right)) => left.cmp(&right),
    });

    let mut running = amount;
    let mut events: Vec<GameEvent> = Vec::new();
    let mut spent: IndexMap<usize, DamageReplacement> = IndexMap::default();

    for &(at, entry) in &ranked {
        if running == 0 && matches!(entry.op, DamageReplacementOp::Prevent { .. }) {
            continue;
        }

        match &entry.op {
            DamageReplacementOp::Scale { factor } => {
                running *= factor;
            }
            DamageReplacementOp::Prevent { amount: shield_amount } => {
                // R437.2 — the damage is replaced with that much less, floored at zero.
                let shield = match shield_amount {
                    EffectPreventDamageAmount::Literal(EffectPreventDamageAmountLiteral::All) => running,
                    EffectPreventDamageAmount::Number(n) => *n,
                };
                let stopped = shield.min(running);
                running -= stopped;
                // R437.3 — "reduce the Prevent Value ... by the prevented amount."
                if entry.once.is_some() {
                    let mut used = entry.clone();
                    used.op = prevent(0);
                    spent.insert(at, used);
                } else if let EffectPreventDamageAmount::Number(n) = shield_amount {
                    let mut used = entry.clone();
                    used.op = prevent(n - stopped);
                    spent.insert(at, used);
                }
            }
        }
    }

    if running != amount {
        events.push(GameEvent::DamageReplaced { card_id: card_id.into(), from: amount, to: running });
    }

    // R437.3.a — a Prevent Value down to zero stops being tracked.
    let remaining: Vec<DamageReplacement> = state
        .damage_replacements
        .iter()
        .enumerate()
        .map(|(at, entry)| spent.get(&at).cloned().unwrap_or_else(|| entry.clone()))
        .filter(|entry| !matches!(entry.op, DamageReplacementOp::Prevent { amount: EffectPreventDamageAmount::Number(0) }))
        .collect();

    let mut next = state.clone();
    next.damage_replacements = remaining.into();
    ReplaceDamageResult { state: next, amount: running, events }
}
