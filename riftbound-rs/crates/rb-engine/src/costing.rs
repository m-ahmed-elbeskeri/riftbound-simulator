//! Port of `engine/src/costing.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(clippy::too_many_arguments)]

use crate::conditions::{holds, tags_among_units};
use crate::cost::{add_costs, domain_key, free, player_key};
use crate::decisions::legal_targets;
use crate::layers::{chars, has_keyword, controller_of, is_unit, might_of, resource_part_of};
use crate::play::permission_surcharge;
use crate::prelude::*;
use crate::state::{legends_in, legends_of, seat_of};

/// `{ ...FREE, ...partial }`: a `Partial<Cost>` read as a whole one. The data
/// is JSON, so a key is either absent (FREE's value stands) or a number.
fn whole_cost(partial: &AbilityCostChosenReducePlayCost) -> Cost {
    let base = free();
    Cost {
        energy: partial.energy.unwrap_or(base.energy),
        power: partial.power.clone().unwrap_or(base.power),
        any_power: partial.any_power.unwrap_or(base.any_power),
    }
}

/// The context `holds` is asked with here: a controller, a source and targets.
fn condition_context(controller: PlayerId, source_id: &str, targets: Vec<Str>) -> ConditionContext {
    ConditionContext {
        controller,
        source_id: source_id.to_string().into(),
        targets,
        source_location: None,
        source_alone: None,
        paid_additional_cost: None,
        played_from: None,
        event_location: None,
        source_might: None,
        shown_off: None,
    }
}

/// `xs[index]` for a JS array: anything outside it is `undefined`.
fn at<T>(xs: &[T], index: i64) -> Option<&T> {
    if index < 0 {
        return None;
    }
    xs.get(index as usize)
}

/// The `costAura` variant of `Ability` as the `CostAuraAbility` it is in TypeScript.
fn cost_aura_ability(ability: &Ability) -> Option<CostAuraAbility> {
    match ability {
        Ability::CostAura {
            affects,
            r#match,
            increase,
            reduce,
            either,
            minimum,
            when,
            uncontrolled,
            once_per_turn,
            optional,
        } => Some(CostAuraAbility {
            kind: CostAuraAbilityKind::CostAura,
            affects: *affects,
            r#match: r#match.clone(),
            increase: increase.clone(),
            reduce: reduce.clone(),
            either: *either,
            minimum: minimum.clone(),
            when: when.clone(),
            uncontrolled: *uncontrolled,
            once_per_turn: *once_per_turn,
            optional: *optional,
        }),
        _ => None,
    }
}

/// The three option shapes `nonResourceCostsOf` is called with are one shape in TypeScript.
fn non_resource_options(
    zone: &Option<PlayZone>,
    pay_optional: Option<bool>,
    pay_repeats: &Option<Vec<i64>>,
    pay_legend: Option<bool>,
) -> NonResourceCostsOfOptions {
    NonResourceCostsOfOptions {
        zone: zone.clone(),
        pay_optional,
        pay_repeats: pay_repeats.clone(),
        pay_legend,
    }
}

/// `cost` less `by`, as R356.4 applies a discount. Exported for a reduction
/// applied outside the playing of a card ([Weaponmaster], R821.1.c).
///
/// TypeScript: `engine/src/costing.ts:103` (`lessCost`).
pub fn less_cost(cost: &Cost, by: &Cost) -> Cost {
    subtract(cost, by)
}

/// TypeScript: `engine/src/costing.ts:105` (`subtract`).
pub(crate) fn subtract(cost: &Cost, by: &Cost) -> Cost {
    // R135.2.e.5.b — [A] stands in for Power of any Domain, so an [A] reduction
    // (Astral Heron's "[2][A][A] less") comes off an [A] cost first and then off
    // Domain Power, rather than vanishing against a card that costs only [C].
    let from_any = by.any_power.min(cost.any_power);
    let mut left = by.any_power - from_any;
    let mut power = reduce_power(&cost.power, &by.power);
    // The leftover goes to the first key with Power, in key order
    // (port/DETERMINISM.md section 1). `Object.entries` is a snapshot.
    let entries: Vec<(Str, i64)> = power.iter().map(|(k, v)| (k.clone(), *v)).collect();
    for (domain, amount) in entries {
        if left == 0 {
            break;
        }
        let take = left.min(amount);
        power.insert(domain, amount - take);
        left -= take;
    }
    Cost {
        energy: 0i64.max(cost.energy - by.energy),
        power,
        any_power: cost.any_power - from_any,
    }
}

/// Consumes the discount that `totalCostOf` just applied, if there was one.
///
/// TypeScript: `engine/src/costing.ts:126` (`consumeDiscount`).
pub fn consume_discount(state: &GameState, player_id: &PlayerId, card_id: Option<&str>, declined: Option<bool>) -> GameState {
    let declined = declined.unwrap_or(false);
    let bonus_spent = next_spell_bonus_spent(state, player_id, card_id);
    let played = match card_id {
        None => bonus_spent,
        Some(card_id) => spend_once_per_turn_auras(&bonus_spent, player_id, card_id, Some(declined)),
    };
    // R392 — each waiting discount names the same next card, so all that reach it
    // are spent on it (R356.4.d.1: applied in any order).
    let left: Vec<GameStatePendingDiscounts> =
        played.pending_discounts.iter().filter(|entry| !discount_reaches(&played, entry, player_id, card_id)).cloned().collect();
    if left.len() == played.pending_discounts.len() {
        return played;
    }
    let mut next = played;
    next.pending_discounts = left.into();
    next
}

/// Whether a waiting "your next card costs less" is for this player and card.
///
/// TypeScript: `engine/src/costing.ts:147` (`discountReaches`).
pub(crate) fn discount_reaches(state: &GameState, entry: &GameStatePendingDiscounts, player_id: &PlayerId, card_id: Option<&str>) -> bool {
    if entry.player != *player_id {
        return false;
    }
    let Some(card_type) = entry.card_type else {
        return true;
    };
    match card_id {
        None => false,
        Some(card_id) => crate::state::card_is_type(state.cards.get(card_id), card_type),
    }
}

/// Ravenborn Tome — "The next spell you play this turn deals 1 Bonus Damage."
/// The player's waiting grant becomes the played spell's own (R712), so it is
/// that spell's damage alone that grows, wherever it is when it resolves.
///
/// TypeScript: `engine/src/costing.ts:163` (`nextSpellBonusSpent`).
pub(crate) fn next_spell_bonus_spent(state: &GameState, player_id: &PlayerId, card_id: Option<&str>) -> GameState {
    let Some(card_id) = card_id else {
        return state.clone();
    };
    if state.cards.get(card_id).map(|card| card.r#type) != Some(CardType::Spell) {
        return state.clone();
    }
    let is_grant = |m: &Modifier| m.target_id == player_key(player_id) && matches!(m.modification, Modification::NextSpellBonusDamage { .. });
    if !state.modifiers.iter().any(is_grant) {
        return state.clone();
    }
    let mut modifiers: Vec<Modifier> = state.modifiers.iter().filter(|m| !is_grant(m)).cloned().collect();
    for grant in state.modifiers.iter().filter(|m| is_grant(m)) {
        let Modification::NextSpellBonusDamage { amount, .. } = &grant.modification else { continue };
        modifiers.push(Modifier {
            id: format!("spellBonus-{}-{}", grant.id, card_id).into(),
            target_id: card_id.to_string().into(),
            modification: Modification::BonusDamage {
                layer: ModificationGrantKeywordLayer::Ability,
                amount: *amount,
                gear_abilities: None,
            },
            duration: Duration::ThisTurn,
            until_leaves: None,
            until_ending_phase_of: None,
        });
    }
    let mut next = state.clone();
    next.modifiers = modifiers.into();
    next
}

/// TypeScript: `engine/src/costing.ts:187` (`reducePower`).
pub(crate) fn reduce_power(power: &IndexMap<Str, i64>, by: &IndexMap<Str, i64>) -> IndexMap<Str, i64> {
    // A domain only `by` has is appended, at zero (port/DETERMINISM.md section 1).
    let mut out = power.clone();
    for (domain, amount) in by {
        let before = out.get(domain).copied().unwrap_or(0);
        out.insert(domain.clone(), 0i64.max(before - amount));
    }
    out
}

/// Sky Splitter — the highest Might among units `playerId` controls; 0 with none.
///
/// TypeScript: `engine/src/costing.ts:197` (`highestFriendlyMight`).
pub(crate) fn highest_friendly_might(state: &GameState, player_id: &PlayerId) -> i64 {
    let mut best = 0;
    for permanent in state.permanents.values() {
        if !is_unit(state, &permanent.card_id) {
            continue;
        }
        if controller_of(state, &permanent.card_id) != *player_id {
            continue;
        }
        best = best.max(might_of(state, &permanent.card_id));
    }
    best
}

/// One of `applyDiscounts`'s steps: a floor to sort by and what it does.
enum DiscountStep {
    /// A board aura's reduction (`costAurasFor`).
    Aura { either: bool, reduce: Cost, minimum: Option<Cost> },
    /// The card's own `costModifier`.
    Own { reduce_energy: i64, reduce_any_power: i64, power: IndexMap<Str, i64>, times: i64, minimum_energy: Option<i64> },
}

impl DiscountStep {
    fn floor(&self) -> i64 {
        match self {
            DiscountStep::Aura { minimum, .. } => minimum.as_ref().map(|m| m.energy).unwrap_or(-1),
            DiscountStep::Own { minimum_energy, .. } => minimum_energy.unwrap_or(-1),
        }
    }

    fn apply(&self, before: &Cost) -> Cost {
        match self {
            DiscountStep::Aura { either, reduce, minimum } => {
                // Irelia, Graceful — "[1] or [A] less": the Energy whenever the cost
                // has any, the [A] otherwise, as Ezreal, Prodigy's wording is read.
                let by = if *either {
                    if before.energy > 0 {
                        Cost { any_power: 0, ..reduce.clone() }
                    } else {
                        Cost { energy: 0, ..reduce.clone() }
                    }
                } else {
                    reduce.clone()
                };
                // R135.2.e.5.b — an [A] reduction (Applied Researchers' "[1][A] less")
                // comes off an [A] cost first and then off Domain Power, as `subtract`
                // does for a waiting discount. R356.4.f.1's example agrees: "Units
                // you play cost [A] less" takes Clockwork Keeper's [C] to nothing.
                let reduced = subtract(before, &by);
                let Some(minimum) = minimum else {
                    return reduced;
                };
                // "…to a minimum of [1]" stops this reduction there; it never raises
                // a cost that was already below the floor before it.
                Cost {
                    energy: reduced.energy.max(minimum.energy.min(before.energy)),
                    any_power: reduced.any_power.max(minimum.any_power.min(before.any_power)),
                    power: reduced.power,
                }
            }
            DiscountStep::Own { reduce_energy, reduce_any_power, power, times, minimum_energy } => {
                // R356.6 — "Energy and Power costs can't be reduced below 0."
                // Battering Ram — "to a minimum of [1]": the floor binds this reduction
                // only, and never raises a cost already below it.
                let floor = match minimum_energy {
                    None => 0,
                    Some(minimum) => before.energy.min(*minimum),
                };
                Cost {
                    energy: floor.max(before.energy - reduce_energy * times),
                    power: reduce_power(&before.power, power),
                    any_power: 0i64.max(before.any_power - reduce_any_power * times),
                }
            }
        }
    }
}

/// What `cardId` costs `playerId` right now. Starts from the card's current
/// cost rather than its printed one — R477.1.b.1.a lists Cost among the
/// copyable traits, so a copy pays what it copied.
///
/// TypeScript: `engine/src/costing.ts:212` (`applyDiscounts`).
pub(crate) fn apply_discounts(state: &GameState, player_id: &PlayerId, card_id: &str, starting: &Cost, targets: Option<&[Str]>, pay_optional: Option<bool>, played_from: Option<&PlaySource>, destination: Option<&Location>, decline_optional: Option<bool>) -> Cost {
    let targets: &[Str] = targets.unwrap_or(&[]);
    let decline_optional = decline_optional.unwrap_or(false);
    // R356.4 — the board's reductions and the card's own, gathered first and
    // then applied in the order that serves the player. R356.4.c.1 / R356.4.d.1
    // let them be "applied in any order", and R356.4.e's example (Eager
    // Apprentice then Sky Splitter) shows why it matters: "If a discount applies
    // a minimum cost, that minimum applies only to that discount", so a floored
    // discount goes before an unfloored one, and the higher floor first.
    let mut steps: Vec<DiscountStep> = Vec::new();

    for aura in cost_auras_for(state, player_id, card_id, Some(targets), destination) {
        let Some(aura_reduce) = &aura.reduce else {
            continue;
        };
        // R355.1 — a "you may pay less" the player chose not to take.
        if aura.optional.is_some() && decline_optional {
            continue;
        }
        let reduce = whole_cost(aura_reduce);
        let minimum = aura.minimum.as_ref().map(whole_cost);
        steps.push(DiscountStep::Aura { either: aura.either.is_some(), reduce, minimum });
    }

    let printed: &[Ability] = state.cards.get(card_id).map(|card| card.abilities.as_slice()).unwrap_or(&[]);
    for ability in printed {
        let Ability::CostModifier {
            reduce,
            when,
            per_card_in_trash,
            per_tag_among,
            per_hold_point,
            per_own_name_in_trash,
            not_from_hand,
            per_card_played_this_turn,
            minimum_energy,
            per_friendly_gear,
            if_paid_optional,
            per_highest_might,
            per_mighty_unit,
            per_conquered_this_turn,
            per_exhausted_unit,
            ignore_deflect: _,
        } = ability
        else {
            continue;
        };
        if if_paid_optional.is_some() && pay_optional != Some(true) {
            continue;
        }
        // Drag Under — an unknown zone is read as the hand, the default one.
        if not_from_hand.is_some() && (played_from.is_none() || played_from == Some(&PlaySource::Hand)) {
            continue;
        }
        if let Some(when) = when {
            // Undying Loyalty — "costs [2] less if you choose a …": the play's
            // own choices (R355.5 precedes R356's pricing).
            if !holds(state, when, &condition_context(*player_id, card_id, targets.to_vec())) {
                continue;
            }
        }

        let me = player_key(player_id);
        let times: i64 = if per_card_in_trash.is_some() {
            seat_of(state, player_id).trash.len() as i64
        } else if let Some(tags) = per_tag_among {
            tags_among_units(state, player_id, tags)
        } else if per_hold_point.is_some() {
            state.triggered_this_turn.get(format!("holdPoints:{me}").as_str()).copied().unwrap_or(0)
        } else if per_own_name_in_trash.is_some() {
            let own_name = state.cards.get(card_id).map(|card| &card.name);
            seat_of(state, player_id)
                .trash
                .iter()
                .filter(|id| state.cards.get(id.as_str()).map(|card| &card.name) == own_name)
                .count() as i64
        } else if per_card_played_this_turn.is_some() {
            state
                .played_this_turn
                .get(me)
                .map(|played| played.iter().filter(|id| id.as_str() != card_id).count() as i64)
                .unwrap_or(0)
        } else if per_friendly_gear.is_some() {
            state
                .permanents
                .values()
                .filter(|permanent| {
                    crate::state::card_is_type(state.cards.get(&permanent.card_id), CardType::Gear)
                        && controller_of(state, &permanent.card_id) == *player_id
                })
                .count() as i64
        } else if per_highest_might.is_some() {
            highest_friendly_might(state, player_id)
        } else if per_mighty_unit.is_some() {
            state
                .permanents
                .values()
                .filter(|permanent| {
                    is_unit(state, &permanent.card_id)
                        && controller_of(state, &permanent.card_id) == *player_id
                        && might_of(state, &permanent.card_id) >= 5
                })
                .count() as i64
        } else if per_conquered_this_turn.is_some() {
            state
                .battlefield_order
                .iter()
                .filter(|battlefield_id| {
                    state
                        .triggered_this_turn
                        .get(format!("conquered:{me}:{battlefield_id}").as_str())
                        .copied()
                        .unwrap_or(0)
                        > 0
                })
                .count() as i64
        } else if per_exhausted_unit.is_some() {
            state
                .permanents
                .values()
                .filter(|permanent| {
                    permanent.exhausted
                        && is_unit(state, &permanent.card_id)
                        && controller_of(state, &permanent.card_id) == *player_id
                })
                .count() as i64
        } else {
            1
        };
        let mut power: IndexMap<Str, i64> = IndexMap::default();
        if let Some(reduce_power) = &reduce.power {
            for (domain, amount) in reduce_power {
                power.insert(domain.clone(), amount * times);
            }
        }
        steps.push(DiscountStep::Own {
            reduce_energy: reduce.energy.unwrap_or(0),
            reduce_any_power: reduce.any_power.unwrap_or(0),
            power,
            times,
            minimum_energy: *minimum_energy,
        });
    }

    // Floored discounts first, the highest floor first; the sort is stable, so
    // equals keep the order they were found in.
    steps.sort_by(|x, y| y.floor().cmp(&x.floor()));
    steps.iter().fold(starting.clone(), |cost, step| step.apply(&cost))
}

/// Ezreal, Prodigy — "Optional additional costs you pay cost [1] or [A] less."
/// R356.4.c: a component discount, applied to one optional additional cost as
/// it is added in R356.2 — so each [Repeat] paid, and each "you may pay … as an
/// additional cost", is reduced on its own, and two copies reduce it twice.
/// R356.4.f allows the reduction to reach zero, and R356.4.f.1 keeps a cost
/// reduced to nothing "paid" all the same.
///
/// "[1] or [A]" is a choice (R355.1.a), made once for the play: the Energy
/// wherever the cost has any, or with `prefer_power` (the play's
/// `discountPower`) the [A], one Power of any domain, wherever it has
/// Power. A cost with only one of the two gives up that one either way.
///
/// TypeScript: `engine/src/costing.ts:356` (`discountOptionalCost`).
pub(crate) fn discount_optional_cost(state: &GameState, player_id: &PlayerId, part: &Cost, is_repeat: Option<bool>, prefer_power: bool) -> Cost {
    let is_repeat = is_repeat.unwrap_or(false);
    let mut out = part.clone();
    for source in board_aura_sources(state) {
        if source.controller != *player_id {
            continue;
        }
        let source_id = source.source_id.as_str();
        // Only a permanent: Ezreal is a unit, and "you pay" is its controller.
        // Marai Spire is a battlefield, read "while you control" it.
        if !state.permanents.contains_key(source_id) && !state.battlefields.contains_key(source_id) {
            continue;
        }
        let Some(card) = state.cards.get(source_id) else {
            continue;
        };
        for ability in &card.abilities {
            let Ability::OptionalCostDiscount { energy, any_power, only_repeat } = ability else {
                continue;
            };
            if only_repeat.is_some() && !is_repeat {
                continue;
            }
            let power_here = *any_power > 0 && has_power(&out);
            if out.energy > 0 && *energy > 0 && !(prefer_power && power_here) {
                out = Cost { energy: 0i64.max(out.energy - energy), ..out };
                continue;
            }
            if *any_power <= 0 {
                continue;
            }
            let mut left = *any_power;
            let mut out_any = out.any_power;
            let mut power = out.power.clone();
            let from_any = left.min(out_any);
            out_any -= from_any;
            left -= from_any;
            let entries: Vec<(Str, i64)> = power.iter().map(|(k, v)| (k.clone(), *v)).collect();
            for (domain, amount) in entries {
                if left == 0 {
                    break;
                }
                let take = left.min(amount);
                power.insert(domain, amount - take);
                left -= take;
            }
            out = Cost { energy: out.energy, power, any_power: out_any };
        }
    }
    out
}

fn has_power(cost: &Cost) -> bool {
    cost.any_power > 0 || cost.power.values().any(|n| *n > 0)
}

/// Ezreal, Prodigy — whether "[1] or [A] less" is a choice on this play
/// (R355.1.a): such a discount reaches the player, and an optional additional
/// cost the play pays has both Energy and Power for it to come off. Only then
/// is `discountPower` a choice that exists, and only then does `legalActions`
/// offer it.
///
/// TypeScript: `engine/src/costing.ts` (`discountChoiceReaches`).
pub fn discount_choice_reaches(state: &GameState, player_id: &PlayerId, card_id: &str, pay_optional: bool, pay_repeats: &[i64]) -> bool {
    let either = |is_repeat: bool| -> bool {
        board_aura_sources(state).iter().any(|source| {
            let source_id = source.source_id.as_str();
            source.controller == *player_id
                && (state.permanents.contains_key(source_id) || state.battlefields.contains_key(source_id))
                && state.cards.get(source_id).is_some_and(|card| {
                    card.abilities.iter().any(|ability| {
                        matches!(ability, Ability::OptionalCostDiscount { energy, any_power, only_repeat }
                            if *energy > 0 && *any_power > 0 && (only_repeat.is_none() || is_repeat))
                    })
                })
        })
    };
    let both = |part: &Cost| part.energy > 0 && has_power(part);
    if pay_optional {
        for additional in additional_costs_of(state, card_id) {
            if additional.optional && both(&resource_part_of(&additional.costs)) && either(false) {
                return true;
            }
        }
    }
    let repeats = repeat_costs_of(state, card_id, Some(player_id));
    let mut seen: Vec<i64> = Vec::new();
    for index in pay_repeats {
        if seen.contains(index) {
            continue;
        }
        seen.push(*index);
        if let Some(repeat) = at(&repeats, *index) {
            if both(&resource_part_of(repeat)) && either(true) {
                return true;
            }
        }
    }
    false
}

/// R135.2.e.6.c — `[C]` is "any power of that card's Domains". A single-domain
/// card resolves it to that domain; a multi-domain card would need a cost
/// component meaning "one of these", which `spend` cannot express, so it falls
/// back to `[A]`. Recorded as a deviation — it is strictly more permissive.
///
/// TypeScript: `engine/src/costing.ts:413` (`ownDomainPower`).
pub(crate) fn own_domain_power(state: &GameState, card_id: &str, amount: i64) -> Cost {
    let domains: &[Domain] = state
        .cards
        .get(card_id)
        .and_then(|card| card.domains.as_deref())
        .unwrap_or(&[]);
    let only = if domains.len() == 1 { Some(domains[0]) } else { None };
    match only {
        None => Cost { energy: 0, power: IndexMap::default(), any_power: amount },
        Some(only) => {
            let mut power = IndexMap::default();
            power.insert(Str::from(domain_key(&only)), amount);
            Cost { energy: 0, power, any_power: 0 }
        }
    }
}

/// Every additional cost attached to playing `cardId`, in no particular order.
///
/// TypeScript: `engine/src/costing.ts:422` (`additionalCostsOf`).
pub fn additional_costs_of(state: &GameState, card_id: &str) -> Vec<AdditionalCost> {
    let mut costs: Vec<AdditionalCost> = Vec::new();

    // R805.1.a — [Accelerate]'s "[1][C]", read through the layers so a granted
    // keyword counts the same as a printed one.
    if has_keyword(state, card_id, Keyword::Accelerate) {
        costs.push(AdditionalCost {
            optional: true,
            costs: vec![AbilityCost::Pay {
                cost: add_costs(
                    &Cost { energy: 1, power: IndexMap::default(), any_power: 0 },
                    &own_domain_power(state, card_id, 1),
                ),
                less_per_friendly: None,
                less_per_rune: None,
                less_by_might_of_target: None,
                less_if: None,
            }],
            ignores_base_cost: None,
        });
    }

    if let Some(card) = state.cards.get(card_id) {
        for ability in &card.abilities {
            let Ability::AdditionalCost { optional, when, ignores_base_cost, costs: paid, for_spells, any_amount_of_power, .. } = ability
            else {
                continue;
            };
            // Starry-Eyed Songstress — a Legend's cost on its controller's spells
            // (`legendSpellCost`) is no cost of playing the card that prints it;
            // Chronobreak's "any amount of Power" is priced from the play's `payX`.
            if for_spells.is_some() || any_amount_of_power.is_some() {
                continue;
            }
            if let Some(when) = when {
                // Asked of whoever holds the card; with no holder found, the turn's.
                let holder = state
                    .turn_order
                    .iter()
                    .find(|p| {
                        state
                            .players
                            .get(player_key(p))
                            .is_some_and(|seat| seat.hand.iter().any(|id| id == card_id))
                    })
                    .copied()
                    .unwrap_or(state.turn.player);
                if !holds(state, when, &condition_context(holder, card_id, Vec::new())) {
                    continue;
                }
            }
            costs.push(AdditionalCost {
                optional: optional.is_some(),
                costs: paid.clone(),
                ignores_base_cost: if ignores_base_cost.is_some() { Some(True) } else { None },
            });
        }
    }

    costs
}

/// Starry-Eyed Songstress — the optional additional cost one of `playerId`'s
/// Legends puts on a spell they play, if there is one (R356.2.b): "As an
/// additional cost to play a spell, you may exhaust me and three friendly
/// units to reduce the cost of that spell by [2]."
///
/// TypeScript: `engine/src/costing.ts:486` (`legendSpellCost`).
pub fn legend_spell_cost(state: &GameState, player_id: &PlayerId, card_id: &str) -> Option<LegendSpellCostResult> {
    if state.cards.get(card_id).map(|card| card.r#type) != Some(CardType::Spell) {
        return None;
    }
    for legend_id in legends_of(state, player_id) {
        let Some(legend) = state.cards.get(&legend_id) else {
            continue;
        };
        for ability in &legend.abilities {
            if let Ability::AdditionalCost { for_spells: Some(_), costs, reduce, .. } = ability {
                // "Exhaust **me**": the legend printing it pays, and no other one its
                // player has (R107.4.d.1 (2026-10-09): Neeko may add a second).
                let costs = costs
                    .iter()
                    .map(|each| match each {
                        AbilityCost::ExhaustLegend { legend: None } => {
                            AbilityCost::ExhaustLegend { legend: Some(legend_id.clone()) }
                        }
                        other => other.clone(),
                    })
                    .collect();
                return Some(LegendSpellCostResult { costs, reduce: reduce.clone() });
            }
        }
    }
    None
}

/// Chronobreak — whether the card asks for "any amount of Power" as it is played.
///
/// TypeScript: `engine/src/costing.ts:508` (`paysAnyAmountOfPower`).
pub fn pays_any_amount_of_power(state: &GameState, card_id: &str) -> bool {
    state.cards.get(card_id).is_some_and(|card| {
        card.abilities
            .iter()
            .any(|ability| matches!(ability, Ability::AdditionalCost { any_amount_of_power: Some(_), .. }))
    })
}

/// Every non-resource cost this play has to pay, in the fixed order it pays
/// them. R356.2's additional costs, [Repeat]'s (R820.1.c.2) and [Flow]'s
/// (R829.1.c.2) all "may include both resource costs and non-resource costs";
/// the resource halves are summed by `totalCostOf` and paid in one go, and
/// these are the rest.
///
/// The order is not incidental. `costChoices` on the action is indexed against
/// the choosing entries of this list, so `legalActions` and `applyAction` have
/// to walk it identically — which they do by both calling this rather than each
/// assembling their own.
///
/// TypeScript: `engine/src/costing.ts:514` (`nonResourceCostsOf`).
pub fn non_resource_costs_of(state: &GameState, player_id: &PlayerId, card_id: &str, options: Option<&NonResourceCostsOfOptions>) -> Vec<AbilityCost> {
    let empty = NonResourceCostsOfOptions { zone: None, pay_optional: None, pay_repeats: None, pay_legend: None };
    let options = options.unwrap_or(&empty);
    let repeats = repeat_costs_of(state, card_id, Some(player_id));
    let mut all: Vec<AbilityCost> = Vec::new();
    // R829.1.c.2 — [Flow]'s non-resource half, which belongs to the zone the
    // card is being played from rather than to the card.
    if let Some(extra) = options.zone.as_ref().and_then(|zone| zone.extra_costs.as_ref()) {
        all.extend(extra.iter().cloned());
    }
    // R356.2 — mandatory additional costs always, optional ones only when the
    // player chose to pay (R356.2.b.1).
    for additional in additional_costs_of(state, card_id) {
        if additional.optional && options.pay_optional != Some(true) {
            continue;
        }
        all.extend(additional.costs);
    }
    // R820.1.c.2 — and each [Repeat] cost this play elected to pay.
    if let Some(pay_repeats) = &options.pay_repeats {
        for index in pay_repeats {
            if let Some(repeat) = at(&repeats, *index) {
                all.extend(repeat.iter().cloned());
            }
        }
    }
    // Starry-Eyed Songstress — last, and only when the player chose to pay it.
    if options.pay_legend == Some(true) {
        if let Some(legend_cost) = legend_spell_cost(state, player_id, card_id) {
            all.extend(legend_cost.costs);
        }
    }
    all.into_iter().filter(|each| !matches!(each, AbilityCost::Pay { .. })).collect()
}

/// What a `chosen` cost will accept. The filter says what may be named; the
/// verb adds its own requirement on top, because R414.1.b's "an exhausted
/// object cannot be exhausted" and R704's "you have no buff to spend" are
/// conditions of the *game action*, not of the choice.
///
/// TypeScript: `engine/src/costing.ts:551` (`choicePoolFor`).
pub fn choice_pool_for(state: &GameState, controller: &PlayerId, cost: &TriggerCostPoolCost, source_id: &str) -> Vec<Str> {
    let is_kind = |id: &str, kind: Option<CardType>| kind.is_some_and(|kind| crate::state::card_is_type(state.cards.get(id), kind));
    // R416.1 — the trash is a public zone, so there is nothing to filter by
    // beyond being in it.
    if cost.from_trash.is_some() {
        let trash = seat_of(state, controller).trash;
        // Assembly Rig — "Recycle a unit from your trash", read as printed (R711).
        // Iron Revenant — "a unit or gear": either type answers (`orTrashType`).
        return match cost.trash_type {
            None => trash.to_vec(),
            Some(trash_type) => trash
                .into_iter()
                .filter(|id| {
                    is_kind(id, Some(trash_type)) || is_kind(id, cost.or_trash_type)
                })
                .collect(),
        };
    }
    // R422.1.a — a Discard chooses from the discarding player's hand, which is
    // not a board search and so has no filter to apply.
    let Some(from) = &cost.from else {
        let hand = seat_of(state, controller).hand;
        // Mel, Defiant Soul — "Discard **a spell**".
        return match cost.hand_type {
            None => hand.to_vec(),
            Some(hand_type) => hand.into_iter().filter(|id| is_kind(id, Some(hand_type))).collect(),
        };
    };

    let pool = legal_targets(state, controller, from, Some(source_id), None, None, None, None);
    match cost.does {
        // R414.1.b — an already-exhausted object can't be exhausted again.
        AbilityCostChosenDoes::Exhaust => pool
            .into_iter()
            .filter(|card_id| state.permanents.get(card_id.as_str()).is_some_and(|p| !p.exhausted))
            .collect(),
        // R701–705 — the buff *is* the cost, so an unbuffed unit cannot pay it.
        AbilityCostChosenDoes::SpendBuff => pool
            .into_iter()
            .filter(|card_id| state.permanents.get(card_id.as_str()).is_some_and(|p| p.buffed.is_some()))
            .collect(),
        _ => pool,
    }
}

/// `Extract<AbilityCost, { kind: "chosen" }>` as its own struct.
fn chosen_cost(cost: &AbilityCost) -> Option<TriggerCostPoolCost> {
    match cost {
        AbilityCost::Chosen {
            does,
            from,
            from_trash,
            trash_type,
            or_trash_type,
            hand_type,
            count,
            reduce_play_cost,
            reduce_by_its_cost,
        } => Some(TriggerCostPoolCost {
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
        }),
        _ => None,
    }
}

/// The entries of `nonResourceCostsOf` that ask the player to choose something,
/// in the same order. One entry of the action's `costChoices` answers each.
///
/// TypeScript: `engine/src/costing.ts:592` (`choosingCostsOf`).
pub fn choosing_costs_of(state: &GameState, player_id: &PlayerId, card_id: &str, options: Option<&ChoosingCostsOfOptions>) -> Vec<TriggerCostPoolCost> {
    let options = options.map(|o| non_resource_options(&o.zone, o.pay_optional, &o.pay_repeats, o.pay_legend));
    non_resource_costs_of(state, player_id, card_id, options.as_ref())
        .iter()
        .filter_map(chosen_cost)
        .collect()
}

/// R820.1.c — every [Repeat] cost printed on a card, in the order it prints
/// them, which is what `payRepeats` indexes into. R820.1.c.2 makes them
/// independent: Curtain Call's three are paid or not paid one at a time.
///
/// TypeScript: `engine/src/costing.ts:614` (`repeatCostsOf`).
pub fn repeat_costs_of(state: &GameState, card_id: &str, player_id: Option<&PlayerId>) -> Vec<Vec<AbilityCost>> {
    cost_keywords_of(state, card_id, &ModificationGrantCostKeywordKeyword::Repeat, player_id)
}

/// R829.1.c — every [Flow] cost printed on a card, in printed order. R829.1.c.3:
/// "If a spell has multiple instances of the Flow keyword with different costs,
/// its controller may choose which cost to apply as they play it."
///
/// TypeScript: `engine/src/costing.ts:627` (`flowCostsOf`).
pub fn flow_costs_of(state: &GameState, card_id: &str, player_id: Option<&PlayerId>) -> Vec<Vec<AbilityCost>> {
    cost_keywords_of(state, card_id, &ModificationGrantCostKeywordKeyword::Flow, player_id)
}

/// Read through the layer pipeline, not off the printed card: R820.4 and R829.2
/// make these characteristics, so Syndra's "your spells have [Repeat] [2][C]"
/// has to count for as much as a printed one. R711 still applies — a card in
/// hand has no permanent, so the pipeline hands back its printed values.
///
/// TypeScript: `engine/src/costing.ts:641` (`costKeywordsOf`).
pub(crate) fn cost_keywords_of(state: &GameState, card_id: &str, keyword: &ModificationGrantCostKeywordKeyword, player_id: Option<&PlayerId>) -> Vec<Vec<AbilityCost>> {
    let own: Vec<Vec<AbilityCost>> = crate::layers::chars(state, card_id)
        .cost_keywords
        .iter()
        .filter(|each| each.keyword == *keyword)
        .map(|each| each.costs.clone())
        .collect();

    // Syndra, Transcendent — "your spells have [Repeat] [2][Chaos]". Swept from
    // the board rather than layered, because the card is in a hand and R711
    // reads anything off the board on printed values alone.
    let card = state.cards.get(card_id);
    let (Some(player_id), Some(card)) = (player_id, card) else {
        return own;
    };

    let mut granted: Vec<Vec<AbilityCost>> = Vec::new();
    for source in keyword_aura_sources(state).iter() {
        let Some(source_card) = state.cards.get(&source.source_id) else {
            continue;
        };
        for ability in &source_card.abilities {
            let Ability::KeywordAura { affects, r#match, keyword: granted_keyword, costs, when } = ability else {
                continue;
            };
            if granted_keyword != keyword {
                continue;
            }

            let mine = source.controller == *player_id;
            if *affects == AbilityCostAuraAffects::Friendly && !mine {
                continue;
            }
            if *affects == AbilityCostAuraAffects::Enemy && mine {
                continue;
            }

            if let Some(r#match) = r#match {
                if let Some(match_type) = r#match.r#type {
                    if !crate::state::card_is_type(Some(card), match_type) {
                        continue;
                    }
                }
                if r#match.non_token.is_some() && card.is_token.is_some() {
                    continue;
                }
            }

            if let Some(when) = when {
                if !holds(state, when, &condition_context(source.controller, &source.source_id, Vec::new())) {
                    continue;
                }
            }
            granted.push(costs.clone());
        }
    }
    // Temporal Portal — "Give the next spell you play this turn [Repeat] equal
    // to its cost." A grant on the player, waiting for their next spell; its
    // value is that spell's cost as it stands (R711: printed, in hand).
    // Each Portal used is its own instance (R820.1.c.2).
    if *keyword == ModificationGrantCostKeywordKeyword::Repeat && card.r#type == CardType::Spell {
        for m in &state.modifiers {
            if m.target_id != player_key(player_id) || !matches!(m.modification, Modification::NextSpellRepeat { .. }) {
                continue;
            }
            granted.push(vec![AbilityCost::Pay {
                cost: chars(state, card_id).cost.clone(),
                less_per_friendly: None,
                less_per_rune: None,
                less_by_might_of_target: None,
                less_if: None,
            }]);
        }
    }
    let mut out = own;
    out.extend(granted);
    out
}

/// Kai'Sa, Rebel — "While I'm in a showdown, your spells have [Reaction]." The
/// timing keywords the board's `timingAura`s give `cardId` as `playerId` plays
/// it, wherever it is played from. Swept as `costKeywordsOf` sweeps Syndra's
/// [Repeat]: the card is off the board, where R711 reads printed values.
///
/// TypeScript: `engine/src/costing.ts:699` (`timingGrantsFor`).
pub fn timing_grants_for(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<AbilityTimingAuraKeyword> {
    let Some(card) = state.cards.get(card_id) else {
        return Vec::new();
    };
    let mut granted: Vec<AbilityTimingAuraKeyword> = Vec::new();
    for source in timing_aura_sources(state).iter() {
        let Some(source_card) = state.cards.get(&source.source_id) else {
            continue;
        };
        for ability in &source_card.abilities {
            let Ability::TimingAura { affects, r#match, keyword, when } = ability else {
                continue;
            };
            let mine = source.controller == *player_id;
            if *affects == AbilityCostAuraAffects::Friendly && !mine {
                continue;
            }
            if *affects == AbilityCostAuraAffects::Enemy && mine {
                continue;
            }
            if let Some(match_type) = r#match.as_ref().and_then(|m| m.r#type) {
                if !crate::state::card_is_type(Some(card), match_type) {
                    continue;
                }
            }
            if let Some(when) = when {
                if !holds(state, when, &condition_context(source.controller, &source.source_id, Vec::new())) {
                    continue;
                }
            }
            granted.push(*keyword);
        }
    }
    granted
}

/// Every board ability that changes what `cardId` costs `playerId` to play.
///
/// Swept rather than layered: the card is in a hand, and R711 reads anything
/// off the board on printed values. R190.6.d is why an uncontrolled battlefield
/// contributes nothing — "you" refers to nobody, so its instructions are
/// ignored.
///
/// TypeScript: `engine/src/costing.ts:725` (`boardAuraSources`).
fn keyword_aura_sources(state: &GameState) -> std::rc::Rc<Vec<BoardAuraSourcesResult>> {
    crate::layers::memo_slot(
        state,
        |entry| &mut entry.keyword_auras,
        || {
            let printing = |source: &BoardAuraSourcesResult| {
                state.cards.get(&source.source_id).is_some_and(|card| card.abilities.iter().any(|ability| matches!(ability, Ability::KeywordAura { .. })))
            };
            std::rc::Rc::new(board_aura_sources(state).into_iter().filter(printing).collect())
        },
    )
}

fn timing_aura_sources(state: &GameState) -> std::rc::Rc<Vec<BoardAuraSourcesResult>> {
    crate::layers::memo_slot(
        state,
        |entry| &mut entry.timing_auras,
        || {
            let printing = |source: &BoardAuraSourcesResult| {
                state.cards.get(&source.source_id).is_some_and(|card| card.abilities.iter().any(|ability| matches!(ability, Ability::TimingAura { .. })))
            };
            std::rc::Rc::new(board_aura_sources(state).into_iter().filter(printing).collect())
        },
    )
}

pub(crate) fn board_aura_sources(state: &GameState) -> Vec<BoardAuraSourcesResult> {
    let mut sources: Vec<BoardAuraSourcesResult> = state
        .permanents
        .values()
        .map(|permanent| BoardAuraSourcesResult {
            source_id: permanent.card_id.clone(),
            controller: controller_of(state, &permanent.card_id),
        })
        .collect();
    for player in state.players.values() {
        // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
        for legend_id in legends_in(player) {
            sources.push(BoardAuraSourcesResult { source_id: legend_id, controller: player.id });
        }
    }
    for battlefield_id in &state.battlefield_order {
        let controller = state.battlefields.get(battlefield_id).and_then(|b| b.controller);
        if let Some(controller) = controller {
            sources.push(BoardAuraSourcesResult { source_id: battlefield_id.clone(), controller });
        }
    }
    sources
}

/// TypeScript: `engine/src/costing.ts:747` (`costAurasFor`).
pub(crate) fn cost_auras_for(state: &GameState, player_id: &PlayerId, card_id: &str, targets: Option<&[Str]>, destination: Option<&Location>) -> Vec<CostAuraAbility> {
    cost_aura_entries_for(state, player_id, card_id, targets, destination)
        .into_iter()
        .map(|entry| entry.ability)
        .collect()
}

/// `costAurasFor`, with the source and index of each (a once-each-turn aura's tally).
///
/// TypeScript: `engine/src/costing.ts:758` (`costAuraEntriesFor`).
pub(crate) fn cost_aura_entries_for(state: &GameState, player_id: &PlayerId, card_id: &str, targets: Option<&[Str]>, destination: Option<&Location>) -> Vec<CostAuraEntriesForResult> {
    let targets: &[Str] = targets.unwrap_or(&[]);
    let Some(card) = state.cards.get(card_id) else {
        return Vec::new();
    };
    let me = player_key(player_id);

    let mut found: Vec<CostAuraEntriesForResult> = Vec::new();
    // R190.6.b — an uncontrolled battlefield's aura that names no side (Mystic
    // Vortex, Sandswept Tomb) still applies; one that says "you" does not
    // (R190.6.d). The aura says which it is with `uncontrolled`.
    let sources = crate::layers::memo_slot(
        state,
        |entry| &mut entry.cost_auras,
        || {
            let printing = |id: &Str| {
                state.cards.get(id).is_some_and(|card| card.abilities.iter().any(|ability| matches!(ability, Ability::CostAura { .. })))
            };
            let uncontrolled = state
                .battlefield_order
                .iter()
                .filter(|id| state.battlefields.get(id.as_str()).and_then(|b| b.controller).is_none())
                .filter(|id| printing(id))
                .map(|id| (*id, None));
            let found: Vec<(Str, Option<PlayerId>)> = board_aura_sources(state)
                .into_iter()
                .filter(|each| printing(&each.source_id))
                .map(|each| (each.source_id, Some(each.controller)))
                .chain(uncontrolled)
                .collect();
            std::rc::Rc::new(found)
        },
    );
    for (source_id, held_by) in sources.iter() {
        let (source_id, controller, unowned) = (*source_id, held_by.unwrap_or(*player_id), held_by.is_none());
        let Some(source_card) = state.cards.get(&source_id) else {
            continue;
        };
        for (index, printed) in source_card.abilities.iter().enumerate() {
            let Some(ability) = cost_aura_ability(printed) else {
                continue;
            };
            if unowned && (ability.affects != AbilityCostAuraAffects::Any || ability.uncontrolled.is_none()) {
                continue;
            }
            // Orianna, Mechanical Marvel — "Once each turn": spent, it reaches nothing.
            if ability.once_per_turn.is_some()
                && state.triggered_this_turn.get(format!("{source_id}#{index}").as_str()).copied().unwrap_or(0) >= 1
            {
                continue;
            }
            // Priced as an ability is activated, never against a card (`discountAbilityCost`).
            if ability.r#match.as_ref().is_some_and(|m| m.ability_of.is_some()) {
                continue;
            }

            // "Opponents' spells" is relative to whoever the aura belongs to.
            let mine = controller == *player_id;
            if ability.affects == AbilityCostAuraAffects::Friendly && !mine {
                continue;
            }
            if ability.affects == AbilityCostAuraAffects::Enemy && mine {
                continue;
            }

            if let Some(r#match) = &ability.r#match {
                // Ornn's Forge — "the first … played each turn": none of this kind
                // among what the player has already played this turn (R812.1.c's list).
                if r#match.first_each_turn.is_some()
                    && state.played_this_turn.get(me).is_some_and(|played| {
                        played.iter().any(|id| {
                            let other = state.cards.get(id.as_str());
                            id != card_id
                                && other.is_some_and(|other| {
                                    (r#match.r#type.is_none_or(|kind| crate::state::card_is_type(Some(other), kind)))
                                        && !(r#match.non_token.is_some() && other.is_token.is_some())
                                })
                        })
                    })
                {
                    continue;
                }
                // Sandswept Tomb — one of the play's own choices is a unit standing at
                // this battlefield that the player controls.
                if r#match.choosing_friendly_here.is_some()
                    && !targets.iter().any(|id| {
                        let Some(chosen) = state.permanents.get(id.as_str()) else {
                            return false;
                        };
                        is_unit(state, id)
                            && matches!(&chosen.location, Location::Battlefield { id: here } if *here == source_id)
                            && controller_of(state, id) == *player_id
                    })
                {
                    continue;
                }
                // Hunters' Circle — "the first unit or gear they play here on their
                // turn": played to this battlefield, on that player's own turn, with no
                // unit or gear of theirs played here yet this turn (tasks.ts tally).
                if r#match.first_here_on_own_turn.is_some() {
                    let played_here = match destination {
                        Some(Location::Battlefield { id }) => id == &source_id,
                        _ => false,
                    };
                    if !played_here
                        || state.turn.player != *player_id
                        || state
                            .triggered_this_turn
                            .get(format!("playedAt:{source_id}:{me}").as_str())
                            .copied()
                            .unwrap_or(0)
                            > 0
                    {
                        continue;
                    }
                }
                if let Some(match_type) = r#match.r#type {
                    if card.r#type != match_type && Some(card.r#type) != r#match.or_type {
                        continue;
                    }
                }
                if r#match.non_token.is_some() && card.is_token.is_some() {
                    continue;
                }
                if r#match.choosing_source.is_some() && !targets.iter().any(|id| *id == source_id) {
                    continue;
                }
                // Herald of Scales — "your Dragons": printed tags, the card being in a hand (R711).
                if let Some(tag) = &r#match.tag {
                    if !card.tags.as_ref().is_some_and(|tags| tags.contains(tag)) {
                        continue;
                    }
                }
                if r#match.flow_from_trash.is_some()
                    && !(seat_of(state, player_id).trash.iter().any(|id| id == card_id)
                        && card.abilities.iter().any(|a| matches!(a, Ability::Flow { .. })))
                {
                    continue;
                }
                if let Some(keyword) = r#match.keyword {
                    if !card.keywords.contains(&keyword)
                        // R811.1.b — a facedown card "gains [Reaction]" (Mystic Vortex's
                        // reminder: "Hidden cards have [Reaction]").
                        && !(keyword == Keyword::Reaction
                            // Any card of a zone, one hidden beside the first included (`facedownExtra`).
                            && (state.facedown.values().any(|hidden| hidden.card_id == card_id)
                                || state.facedown_extra.as_ref().is_some_and(|extra| {
                                    extra.values().flatten().any(|hidden| hidden.card_id == card_id)
                                })))
                    {
                        continue;
                    }
                }
            }

            if let Some(when) = &ability.when {
                if !holds(state, when, &condition_context(controller, &source_id, Vec::new())) {
                    continue;
                }
            }

            found.push(CostAuraEntriesForResult { ability, source_id: source_id.clone(), index: index as i64 });
        }
    }
    found
}

/// Whether a cost asks for anything at all (`spendOncePerTurnAuras`, `optionalDiscountReaches`).
fn owes_anything(cost: &Cost) -> bool {
    cost.energy > 0 || cost.any_power > 0 || cost.power.values().any(|n| *n > 0)
}

/// Orianna, Mechanical Marvel — "Once each turn … you may pay [1][A] less to
/// play a gear." Each once-each-turn aura that reached this play is spent, if
/// the card had a cost for it to take something off (a play of a card that
/// costs nothing uses no discount). R383.3.e's tally, under the aura's own
/// `<source>#<index>`, cleared as the turn opens.
///
/// TypeScript: `engine/src/costing.ts:885` (`spendOncePerTurnAuras`).
pub(crate) fn spend_once_per_turn_auras(state: &GameState, player_id: &PlayerId, card_id: &str, declined: Option<bool>) -> GameState {
    let declined = declined.unwrap_or(false);
    let cost = chars(state, card_id).cost.clone();
    if !owes_anything(&cost) {
        return state.clone();
    }
    // A discount passed up ("you may", `declineDiscount`) is not used, so it is not spent.
    let spent: Vec<CostAuraEntriesForResult> = cost_aura_entries_for(state, player_id, card_id, None, None)
        .into_iter()
        .filter(|entry| entry.ability.once_per_turn.is_some() && !(declined && entry.ability.optional.is_some()))
        .collect();
    if spent.is_empty() {
        return state.clone();
    }
    let mut next = state.clone();
    for entry in &spent {
        let key = format!("{}#{}", entry.source_id, entry.index);
        let before = next.triggered_this_turn.get(key.as_str()).copied().unwrap_or(0);
        next.triggered_this_turn.insert(key.into(), before + 1);
    }
    next
}

/// Orianna, Mechanical Marvel — whether a "you may pay less" (`optional`) cost
/// aura reaches `cardId` as `playerId` plays it, with a cost for it to take
/// something off: only then is passing it up (`declineDiscount`) a choice
/// that exists (R355.1.a), and only then does `legalActions` offer it.
///
/// TypeScript: `engine/src/costing.ts:905` (`optionalDiscountReaches`).
pub fn optional_discount_reaches(state: &GameState, player_id: &PlayerId, card_id: &str, destination: Option<&Location>) -> bool {
    let cost = chars(state, card_id).cost.clone();
    if !owes_anything(&cost) {
        return false;
    }
    cost_aura_entries_for(state, player_id, card_id, Some(&[]), destination)
        .iter()
        .any(|entry| entry.ability.optional.is_some() && entry.ability.reduce.is_some())
}

/// The tally of gear abilities a player has activated this turn (Piltovan Forge).
///
/// TypeScript: `engine/src/costing.ts:920` (`gearAbilityTally`).
pub fn gear_ability_tally(player_id: &PlayerId) -> Str {
    format!("gearAbility:{}", player_key(player_id)).into()
}

/// What a battlefield takes off an *activated ability's* resource cost as it is
/// activated (R356.4): Piltovan Forge's "the first friendly gear activated
/// ability played each turn costs [1] less" and Risen Altar's "[Empower] costs
/// of your units here cost [1] or [A] less". "Friendly" and "your" are the
/// battlefield's controller (R190.6.d), so an uncontrolled one does nothing.
///
/// TypeScript: `engine/src/costing.ts:929` (`discountAbilityCost`).
pub fn discount_ability_cost(state: &GameState, player_id: &PlayerId, source_id: &str, is_empower: bool, cost: &Cost) -> Cost {
    let mut out = cost.clone();
    for battlefield_id in &state.battlefield_order {
        if state.battlefields.get(battlefield_id).and_then(|b| b.controller) != Some(*player_id) {
            continue;
        }
        let Some(battlefield) = state.cards.get(battlefield_id) else {
            continue;
        };
        for printed in &battlefield.abilities {
            let Some(ability) = cost_aura_ability(printed) else {
                continue;
            };
            let Some(ability_of) = ability.r#match.as_ref().and_then(|m| m.ability_of) else {
                continue;
            };
            let Some(ability_reduce) = &ability.reduce else {
                continue;
            };
            if ability_of == AbilityCostAuraMatchAbilityOf::Gear {
                if state.cards.get(source_id).map(|card| card.r#type) != Some(CardType::Gear) {
                    continue;
                }
                if controller_of(state, source_id) != *player_id {
                    continue;
                }
                let first_each_turn = ability.r#match.as_ref().is_some_and(|m| m.first_each_turn.is_some());
                if first_each_turn
                    && state.triggered_this_turn.get(&gear_ability_tally(player_id)).copied().unwrap_or(0) > 0
                {
                    continue;
                }
            } else {
                let place = state.permanents.get(source_id).map(|p| &p.location);
                if !is_empower || !is_unit(state, source_id) {
                    continue;
                }
                let here = matches!(place, Some(Location::Battlefield { id }) if id == battlefield_id);
                if !here {
                    continue;
                }
                if controller_of(state, source_id) != *player_id {
                    continue;
                }
            }
            let reduce = whole_cost(ability_reduce);
            // "[1] or [A]" — the Energy whenever the cost has any, the [A]
            // otherwise, as Ezreal, Prodigy's same wording is read.
            let either = reduce.energy > 0 && reduce.any_power > 0;
            let by = if either {
                if out.energy > 0 {
                    Cost { any_power: 0, ..reduce }
                } else {
                    Cost { energy: 0, ..reduce }
                }
            } else {
                reduce
            };
            out = subtract(&out, &by);
        }
    }
    out
}

/// Kraken Hunter — "As you play me, you may spend any number of buffs as an
/// additional cost. Reduce my cost by [Body] for each buff you spend." A chosen
/// cost carrying `reducePlayCost` earns that reduction once per object it
/// names. Walks `nonResourceCostsOf` the way the play does, so the answers line
/// up with `costChoices`.
///
/// TypeScript: `engine/src/costing.ts:1029` (`chosenCostReduction`).
pub fn chosen_cost_reduction(state: &GameState, player_id: &PlayerId, card_id: &str, options: &ChosenCostReductionOptions, cost_choices: &[Vec<Str>]) -> Option<Cost> {
    let options = non_resource_options(&options.zone, options.pay_optional, &options.pay_repeats, options.pay_legend);
    let mut index = 0usize;
    let mut out: Option<Cost> = None;
    let none: Vec<Str> = Vec::new();
    for each in non_resource_costs_of(state, player_id, card_id, Some(&options)) {
        let AbilityCost::Chosen { reduce_play_cost, reduce_by_its_cost, .. } = &each else {
            continue;
        };
        let named = cost_choices.get(index).unwrap_or(&none);
        index += 1;
        // Atakhan — each named object takes its own cost off the play.
        if let Some(domain) = reduce_by_its_cost {
            for id in named {
                let Some(its) = state.cards.get(id.as_str()).map(|card| &card.cost) else {
                    continue;
                };
                let pips = its.any_power + its.power.values().sum::<i64>();
                let mut power = IndexMap::default();
                power.insert(Str::from(domain_key(domain)), pips);
                out = Some(add_costs(
                    out.as_ref().unwrap_or(&free()),
                    &Cost { energy: its.energy, power, any_power: 0 },
                ));
            }
            continue;
        }
        let Some(reduce_play_cost) = reduce_play_cost else {
            continue;
        };
        if named.is_empty() {
            continue;
        }
        let one = whole_cost(reduce_play_cost);
        let count = named.len() as i64;
        let mut power = IndexMap::default();
        for (domain, amount) in &one.power {
            power.insert(domain.clone(), amount * count);
        }
        out = Some(add_costs(
            out.as_ref().unwrap_or(&free()),
            &Cost { energy: one.energy * count, power, any_power: one.any_power * count },
        ));
    }
    out
}

/// R356's full pipeline, in its order: base cost modifications, then additional
/// costs, then discounts. R356.1.b.3 is why the order matters — an additional
/// cost can raise a card played "ignoring its cost" back above zero.
///
/// TypeScript: `engine/src/costing.ts:1071` (`totalCostOf`).
pub fn total_cost_of(state: &GameState, player_id: &PlayerId, card_id: &str, options: Option<&CostOptions>) -> Cost {
    let empty = CostOptions {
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
    };
    let options = options.unwrap_or(&empty);
    let targets: &[Str] = options.targets.as_deref().unwrap_or(&[]);

    // Wallop — "you may spend a buff as an additional cost. If you do, ignore
    // this spell's cost": R356.1.b.1's zeroed base cost, earned by paying.
    let ignored_by_paying = options.pay_optional == Some(true)
        && additional_costs_of(state, card_id)
            .iter()
            .any(|additional| additional.optional && additional.ignores_base_cost.is_some());

    // 1. Base cost, possibly set to zero (R356.1.b).
    let mut total: Cost = if let Some(alternate) = &options.alternate_cost {
        alternate.clone()
    } else if options.ignore_base_cost == Some(true) || ignored_by_paying {
        Cost { energy: 0, power: IndexMap::default(), any_power: 0 }
    } else {
        chars(state, card_id).cost.clone()
    };

    // Fizz — the Energy half of the base cost, and only that half. Applied
    // before R356.2's additional costs, which can then raise it again.
    if options.waive_energy == Some(true) {
        total.energy = 0;
    }
    if let Some(reduce_energy) = options.reduce_energy {
        total.energy = 0i64.max(total.energy - reduce_energy);
    }

    // 2. Additional costs (R356.2).
    // Chronobreak — "pay any amount of Power": that many [A] (R135.2.e.5).
    if let Some(pay_x) = options.pay_x {
        if pay_x > 0 && pays_any_amount_of_power(state, card_id) {
            total = add_costs(&total, &Cost { energy: 0, power: IndexMap::default(), any_power: pay_x });
        }
    }
    // Starry-Eyed Songstress — the resource half of the Legend's cost, if any.
    let legend_cost = if options.pay_legend == Some(true) { legend_spell_cost(state, player_id, card_id) } else { None };
    if let Some(legend_cost) = &legend_cost {
        total = add_costs(&total, &resource_part_of(&legend_cost.costs));
    }
    // Only the resource half is priced; R356.2's non-resource costs are paid as
    // the card is played, like any other ability cost.
    for additional in additional_costs_of(state, card_id) {
        if additional.optional && options.pay_optional != Some(true) {
            continue;
        }
        let part = resource_part_of(&additional.costs);
        let added = if additional.optional { discount_optional_cost(state, player_id, &part, None, options.discount_power == Some(true)) } else { part };
        total = add_costs(&total, &added);
    }
    // R820.1.c.1 — a Repeat cost is "an Additional Cost to be paid during the
    // steps of playing the spell", so it lands in step 2 beside the others.
    // Only the resource half is priced here; R820.1.c.2's non-resource costs are
    // paid as the card is played, like any other ability cost.
    let repeats = repeat_costs_of(state, card_id, Some(player_id));
    // `new Set(payRepeats)`: each index once, in first-appearance order.
    let mut seen_repeats: Vec<i64> = Vec::new();
    for index in options.pay_repeats.iter().flatten() {
        if seen_repeats.contains(index) {
            continue;
        }
        seen_repeats.push(*index);
        // R820.1 — Repeat is an Optional Additional Cost keyword, so Ezreal,
        // Prodigy's discount reaches it.
        if let Some(repeat) = at(&repeats, *index) {
            total = add_costs(
                &total,
                &discount_optional_cost(state, player_id, &resource_part_of(repeat), Some(true), options.discount_power == Some(true)),
            );
        }
    }

    // R356.2.a.2 / R809 — Deflect is a Mandatory Additional Cost, once per time
    // this play chooses a Deflecting object an opponent controls. R809.1.c.1:
    // "The Power used to pay this cost may always be of any Domain."
    // Decree of Insight — "Ignore [Deflect] while paying this spell's cost."
    let ignores_deflect = state.cards.get(card_id).is_some_and(|card| {
        card.abilities
            .iter()
            .any(|ability| matches!(ability, Ability::CostModifier { ignore_deflect: Some(_), .. }))
    });
    // Vendetta FAQ (2026-08-14), Heisho, Shell of the World — while one target is
    // there, every [Deflect] on this spell's targets is inactive, wherever they are.
    let deflected: &[Str] = if ignores_deflect || crate::layers::deflect_ignored_for(state, targets) { &[] } else { targets };
    for target_id in deflected {
        if !state.permanents.contains_key(target_id.as_str()) {
            continue;
        }
        if controller_of(state, target_id) == *player_id {
            continue;
        }
        let value = chars(state, target_id).deflect;
        if value > 0 {
            total = add_costs(&total, &Cost { energy: 0, power: IndexMap::default(), any_power: value });
        }
    }

    // 3. Cost increases (R356.3), swept off the board — see `costAurasFor`.
    for aura in cost_auras_for(state, player_id, card_id, Some(targets), options.destination.as_ref()) {
        let Some(increase) = &aura.increase else {
            continue;
        };
        total = add_costs(&total, &whole_cost(increase));
    }
    // Vaults of Helia — "your non-token units cost [1] more to play this turn":
    // an increase held by the player until the turn ends (R317.2.c).
    for modifier in &state.modifiers {
        if modifier.target_id != player_key(player_id) {
            continue;
        }
        let Modification::PlayerCostIncrease { r#match, increase, .. } = &modifier.modification else {
            continue;
        };
        let Some(card) = state.cards.get(card_id) else {
            continue;
        };
        if let Some(match_type) = r#match.r#type {
            if !crate::state::card_is_type(Some(card), match_type) {
                continue;
            }
        }
        if r#match.non_token.is_some() && card.is_token.is_some() {
            continue;
        }
        total = add_costs(&total, &whole_cost(increase));
    }
    // Dragon Roost — "[A][A] as an additional cost to play a Dragon … to this
    // battlefield" (R356.2), owed when that permission is what makes it valid.
    if let Some(destination) = &options.destination {
        if options.effect_play.is_none() {
            if let Some(surcharge) = permission_surcharge(state, player_id, card_id, destination) {
                total = add_costs(&total, &surcharge);
            }
        }
    }

    // 4. Discounts (R356.4).
    // R356.4.d — a discount on the *total* applies after component ones, which
    // is where a waiting "your next card costs less" belongs.
    let reduced = apply_discounts(
        state,
        player_id,
        card_id,
        &total,
        Some(targets),
        options.pay_optional,
        options.played_from.as_ref(),
        options.destination.as_ref(),
        Some(options.decline_discount == Some(true)),
    );
    // Kraken Hunter — the reduction its spent buffs earned (R356.4).
    let earned = match &options.chosen_discount {
        None => reduced,
        Some(chosen) => subtract(&reduced, chosen),
    };
    // Starry-Eyed Songstress — "to reduce the cost of that spell by [2]".
    let discounted = match legend_cost.as_ref().and_then(|legend_cost| legend_cost.reduce.as_ref()) {
        None => earned,
        Some(reduce) => subtract(&earned, &whole_cost(reduce)),
    };
    // R392 — every discount waiting for the next card names this one, and
    // R356.4.d.1 applies them in any order.
    state
        .pending_discounts
        .iter()
        .filter(|entry| discount_reaches(state, entry, player_id, Some(card_id)))
        .fold(discounted, |owed, waiting| subtract(&owed, &waiting.reduce))
}
