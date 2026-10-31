//! Port of `engine/src/combat.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Three functions had no generated signature because TypeScript returns a
//! `Map` or `Set` (port/STUBS.md); they are written by hand with `IndexMap` /
//! `IndexSet` (insertion order, as JS): `assign_damage`, `paid_death_choice`,
//! `payers_named`.
#![allow(clippy::too_many_arguments)]

use indexmap::IndexSet;

use crate::prelude::*;

use crate::abilities::execute;
use crate::layers::{abilities_of, controller_of, controller_once_gone, deals_combat_damage, expire_modifiers, is_unit, keywords_of, might_of, Seen};
use crate::leave::forget_objects;
use crate::replacements::{ambiguous_damage, answer_of, death_replacements_for, replace_damage};
use crate::scoring::score;
use crate::state::{owner_of, permanents_at, player_key, seat_ref};
use crate::tasks::park;
use crate::trash::{banished_instead_of_trash, into_trash};

/// The answer that applies no replacement to this death.
///
/// TypeScript: `engine/src/combat.ts:837` (`DECLINE`).
pub(crate) const DECLINE: &str = "none";

/// An `EffectContext` with only the three fields every one has
/// (`{ controller, sourceId, targets }`). Shared by this part's modules.
pub(crate) fn plain_context(controller: &PlayerId, source_id: &str, targets: Vec<String>) -> EffectContext {
    EffectContext {
        controller: *controller,
        source_id: source_id.to_owned(),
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

/// Whether an ability is a passive whose modification satisfies `op`.
fn passive_with(ability: &Ability, op: impl Fn(&Modification) -> bool) -> bool {
    match ability {
        Ability::Passive { modification, .. } => op(modification),
        _ => false,
    }
}

fn battlefield_at(battlefield_id: &str) -> Location {
    Location::Battlefield { id: battlefield_id.to_owned() }
}

/// R142.4.b — lethal is a non-zero amount at or above the unit's Might.
///
/// TypeScript: `engine/src/combat.ts:38` (`lethalRemaining`).
pub fn lethal_remaining(state: &GameState, permanent: &PermanentState) -> i64 {
    // R142.4.c — Elder Dragon makes any of its controller's damage enough. In
    // combat the assigner is the unit's opponent, so one point is lethal.
    if !lethal_to_any_damage_from(state, permanent).is_empty() {
        return 1;
    }
    1.max(might_of(state, &permanent.card_id) - permanent.damage)
}

/// R142.4.c — the players whose damage, in any amount, is lethal to this unit:
/// its opponents who control a permanent with Elder Dragon's "Any amount of
/// your damage is enough to kill enemy units".
///
/// TypeScript: `engine/src/combat.ts:53` (`lethalToAnyDamageFrom`).
pub(crate) fn lethal_to_any_damage_from(state: &GameState, permanent: &PermanentState) -> Vec<PlayerId> {
    if !is_unit(state, &permanent.card_id) {
        return Vec::new();
    }
    let any_lethal = |ability: &Ability| passive_with(ability, |m| matches!(m, Modification::AnyDamageLethal { .. }));
    let mine = controller_of(state, &permanent.card_id);
    let mut players: IndexSet<PlayerId> = IndexSet::new();
    for other in state.permanents.values() {
        let prints = state.cards.get(&other.card_id).is_some_and(|card| card.abilities.iter().any(any_lethal));
        if !prints {
            // Printed first, as a cheap filter; a copy is caught below.
            if !state
                .modifiers
                .iter()
                .any(|m| m.target_id == other.card_id && matches!(m.modification, Modification::CopyOf { .. }))
            {
                continue;
            }
        }
        let has = abilities_of(state, &other.card_id).iter().any(any_lethal);
        let theirs = controller_of(state, &other.card_id);
        if has && theirs != mine {
            players.insert(theirs);
        }
    }
    players.into_iter().collect()
}

/// R142.4.c — "This alters the Lethal Damage value for enemy units that have
/// damage marked by you": a damaged unit is lethally damaged once any of that
/// damage is from a player whose Elder Dragon says so.
///
/// TypeScript: `engine/src/combat.ts:77` (`anyDamageIsLethal`).
pub fn any_damage_is_lethal(state: &GameState, permanent: &PermanentState) -> bool {
    if permanent.damage <= 0 {
        return false;
    }
    let by: &[PlayerId] = permanent.damaged_by.as_deref().unwrap_or(&[]);
    if by.is_empty() {
        return false;
    }
    lethal_to_any_damage_from(state, permanent).iter().any(|player| by.contains(player))
}

/// R142.4.c — note who dealt damage to a unit, once.
///
/// TypeScript: `engine/src/combat.ts:85` (`withDealer`).
pub fn with_dealer(by: Option<&[PlayerId]>, dealer: &PlayerId) -> Vec<PlayerId> {
    let by = by.unwrap_or(&[]);
    let mut out = by.to_vec();
    if !by.contains(dealer) {
        out.push(*dealer);
    }
    out
}

/// R142 — healing clears the marked damage, and with it whose it was.
///
/// TypeScript: `engine/src/combat.ts:90` (`healed`).
pub fn healed(permanent: &PermanentState) -> PermanentState {
    let mut rest = permanent.clone();
    rest.damaged_by = None;
    rest.damage = 0;
    rest
}

/// TypeScript: `engine/src/combat.ts:95` (`unitsAt`).
pub fn units_at(state: &GameState, battlefield_id: &str) -> Vec<PermanentState> {
    permanents_at(state, &battlefield_at(battlefield_id)).into_iter().filter(|permanent| is_unit(state, &permanent.card_id)).collect()
}

/// True once units controlled by opposing players share a battlefield.
///
/// TypeScript: `engine/src/combat.ts:105` (`isCombatAt`).
pub fn is_combat_at(state: &GameState, battlefield_id: &str) -> bool {
    // R463 (2026-10-09) — "units controlled by two opposing players", and R477.1.a
    // has control change through the layers: a unit taken beside its previous
    // controller's units is a combat, and taking the only enemy ends one.
    let controllers: IndexSet<PlayerId> = units_at(state, battlefield_id).iter().map(|unit| controller_of(state, &unit.card_id)).collect();
    controllers.len() >= 2
}

/// R465.2.c.6 — Tank must be assigned damage first, Backline last. Read through
/// the layers, so a Tank granted by another card counts the same as a printed
/// one (R815.3 makes having Tank a characteristic).
///
/// TypeScript: `engine/src/combat.ts:123` (`bandOf`).
pub(crate) fn band_of(state: &GameState, permanent: &PermanentState, ignore_tank: Option<bool>) -> i64 {
    let ignore_tank = ignore_tank.unwrap_or(false);
    let keywords = keywords_of(state, &permanent.card_id);
    if keywords.contains(&Keyword::Tank) && !ignore_tank {
        return 0;
    }
    if keywords.contains(&Keyword::Backline) {
        return 2;
    }
    1
}

/// Dune Surfer — "You ignore [Tank] while assigning combat damage here." True
/// when `playerId` controls a unit at the battlefield whose rules text says so;
/// R465.2.c.6's Tank band then folds into the ordinary one for their
/// assignment only. Backline is untouched.
///
/// TypeScript: `engine/src/combat.ts:136` (`ignoresTankAt`).
pub fn ignores_tank_at(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    units_at(state, battlefield_id).iter().any(|unit| {
        controller_of(state, &unit.card_id) == *player_id
            && abilities_of(state, &unit.card_id)
                .iter()
                .any(|ability| passive_with(ability, |m| matches!(m, Modification::IgnoreTankHere { .. })))
    })
}

/// R465.2.c.7 — the units that may legally be assigned damage next: everything
/// still unassigned in the highest-priority band that has anyone left in it.
/// Within a band the order is the assigning player's free choice, which is
/// exactly the choice the engine has to offer them.
///
/// `ignore_tank`: Dune Surfer, the assigning player ignores [Tank] here
/// (`ignoresTankAt`).
///
/// TypeScript: `engine/src/combat.ts:152` (`nextAssignable`).
pub fn next_assignable(state: &GameState, targets: &[PermanentState], assigned: &[Assignment], ignore_tank: Option<bool>) -> Vec<PermanentState> {
    let ignore_tank = Some(ignore_tank.unwrap_or(false));
    let done: IndexSet<&str> = assigned.iter().map(|entry| entry.card_id.as_str()).collect();
    let left: Vec<&PermanentState> = targets.iter().filter(|target| !done.contains(target.card_id.as_str())).collect();
    if left.is_empty() {
        return Vec::new();
    }

    let bands: Vec<i64> = left.iter().map(|target| band_of(state, target, ignore_tank)).collect();
    let top = *bands.iter().min().expect("left is not empty");
    left.into_iter().filter(|target| band_of(state, target, ignore_tank) == top).cloned().collect()
}

/// R465.2.c.3 — exactly lethal before moving on; R465.2.c.4 — never more than
/// that while other units remain unassigned. Once nothing else is left to
/// assign to, the final unit absorbs whatever damage is still in hand.
///
/// TypeScript: `engine/src/combat.ts:172` (`amountFor`).
pub fn amount_for(state: &GameState, permanent: &PermanentState, remaining: i64, is_last_unassigned: bool) -> i64 {
    if is_last_unassigned {
        return remaining;
    }
    lethal_remaining(state, permanent).min(remaining)
}

/// Ki Barrier — "Prevent the next 7 damage that would be dealt to it this turn.
/// (Opponents can assign it extra combat damage to kill it.)" The Prevent Value
/// (R437.1.b.1.a) still standing in front of this unit: what an assigning
/// player may add past lethal, R465.2.c.4 notwithstanding, to get through it.
/// A "prevent all" or a one-hit prevention has no number worth assigning into.
///
/// TypeScript: `engine/src/combat.ts:189` (`pendingPrevention`).
pub fn pending_prevention(state: &GameState, card_id: &str) -> i64 {
    state.damage_replacements.iter().fold(0, |sum, entry| {
        let amount = match &entry.op {
            DamageReplacementOp::Prevent { amount: EffectPreventDamageAmount::Number(amount) } => Some(*amount),
            _ => None,
        };
        match amount {
            Some(amount)
                if entry.target_id.as_deref() == Some(card_id) && entry.from == EffectPreventDamageFrom::Any && entry.once.is_none() =>
            {
                sum + amount
            }
            _ => sum,
        }
    })
}

/// The extra a player may assign to `permanent` past `amountFor`: as much of
/// its pending prevention as the damage in hand covers. Nothing for the last
/// unassigned unit, which absorbs whatever is left anyway.
///
/// TypeScript: `engine/src/combat.ts:208` (`extraFor`).
pub fn extra_for(state: &GameState, permanent: &PermanentState, remaining: i64, is_last_unassigned: bool) -> i64 {
    if is_last_unassigned {
        return 0;
    }
    let spare = remaining - amount_for(state, permanent, remaining, false);
    0.max(pending_prevention(state, &permanent.card_id).min(spare))
}

/// One legal assignment of `total` across `targets`, always taking the first
/// legal unit at each step. Used where no player choice is offered — either
/// because only one unit is assignable or as a canonical reference ordering.
///
/// The signature is written by hand (port/STUBS.md): TypeScript returns a
/// `Map<CardId, number>`, here an `IndexMap` in insertion order.
///
/// TypeScript: `engine/src/combat.ts:224` (`assignDamage`).
pub fn assign_damage(state: &GameState, total: i64, targets: &[PermanentState]) -> IndexMap<String, i64> {
    let mut assigned: Vec<Assignment> = Vec::new();
    let mut remaining = total;

    while remaining > 0 {
        let legal = next_assignable(state, targets, &assigned, None);
        let Some(next) = legal.first() else { break };

        let amount = amount_for(state, next, remaining, assigned.len() + 1 == targets.len());
        assigned.push(Assignment { card_id: next.card_id.clone(), amount });
        remaining -= amount;
    }

    let mut out: IndexMap<String, i64> = IndexMap::new();
    for entry in assigned {
        out.insert(entry.card_id, entry.amount);
    }
    out
}

/// R323.2 — units at the battlefield a combat is happening at take their
/// controller's designation; units anywhere else lose theirs (R323.2.c). Assault
/// and Shield key off this, not off "a combat is happening somewhere".
///
/// TypeScript: `engine/src/combat.ts:255` (`assignDesignations`).
pub fn assign_designations(state: &GameState, battlefield_id: &str, attacker: &PlayerId) -> Progress {
    let mut permanents: IndexMap<String, PermanentState> = IndexMap::new();
    let mut events: Vec<GameEvent> = Vec::new();

    for (card_id, permanent) in &state.permanents {
        let here = matches!(&permanent.location, Location::Battlefield { id } if id == battlefield_id);

        if here && is_unit(state, card_id) {
            let controller = controller_of(state, card_id);
            let designation = if controller == *attacker { Designation::Attacker } else { Designation::Defender };
            let mut designated = permanent.clone();
            designated.designation = Some(designation);
            permanents.insert(card_id.clone(), designated);
            // R323.2.a/b only *gain* a designation a unit doesn't already have, and
            // R464.2.e watches that gaining. Re-affirming one it already holds is not
            // an event, so "when I attack" cannot fire twice for the same combat.
            if permanent.designation != Some(designation) {
                // R466.2.c.3 — it takes its controller's designation, and "a friendly
                // unit attacks" is that same player's to see.
                events.push(GameEvent::Designated { player_id: controller, card_id: card_id.clone(), designation });
            }
        } else {
            let mut rest = permanent.clone();
            rest.designation = None;
            permanents.insert(card_id.clone(), rest);
        }
    }

    let mut next = state.clone();
    next.permanents = permanents.into();
    Progress { state: next, events }
}

/// R466.7.a — combat ends, and every designation goes with it.
///
/// TypeScript: `engine/src/combat.ts:293` (`clearDesignations`).
pub fn clear_designations(state: &GameState) -> GameState {
    let mut next = state.clone();
    for permanent in next.permanents.values_mut() {
        permanent.designation = None;
    }
    next
}

/// R462 — "Combat can only occur between Units controlled by exactly two
/// players", and R462.3 makes any choice that would produce a three-way combat
/// invalid. So the defending player is whoever else has a unit here: with more
/// than two seats there may be several other players in the game, but never
/// two of them at a battlefield in combat.
///
/// `null` when nobody is opposing — after the damage step has killed the last
/// of them, which is exactly when there is no side left to name.
///
/// TypeScript: `engine/src/combat.ts:312` (`defenderAt`).
pub fn defender_at(state: &GameState, battlefield_id: &str, attacker: &PlayerId) -> Option<PlayerId> {
    for unit in units_at(state, battlefield_id) {
        let controller = controller_of(state, &unit.card_id);
        if controller != *attacker {
            return Some(controller);
        }
    }
    None
}

/// R465.2.a/b — each side's summed Might, read before any damage is dealt.
///
/// TypeScript: `engine/src/combat.ts:325` (`combatSides`).
pub fn combat_sides(state: &GameState, battlefield_id: &str, attacker: &PlayerId) -> CombatSidesResult {
    let present = units_at(state, battlefield_id);
    let attackers: Vec<PermanentState> = present.iter().filter(|unit| controller_of(state, &unit.card_id) == *attacker).cloned().collect();
    // Everyone else here, rather than one named opponent: R462 guarantees the
    // two are the only players in this combat, so "not the attacker" and "the
    // defender" name the same units — and this way no id has to be guessed.
    let defenders: Vec<PermanentState> = present.iter().filter(|unit| controller_of(state, &unit.card_id) != *attacker).cloned().collect();
    // R423.1.b — a Stunned unit "does not contribute its might to damage in the
    // combat damage step", and Vilemaw silences an enemy the same way. R423.1.c
    // keeps full Might for lethal purposes, so this is deliberately only about
    // the sum, not about `mightOf`.
    let sum = |units: &[PermanentState]| -> i64 {
        units.iter().fold(0, |total, unit| {
            total + if deals_combat_damage(state, &unit.card_id) { might_of(state, &unit.card_id) } else { 0 }
        })
    };

    let attacker_might = sum(&attackers);
    let defender_might = sum(&defenders);
    CombatSidesResult { attackers, defenders, attacker_might, defender_might }
}

/// R465.2.c.1.a / R465.2.d — assigning is not dealing. Both players assign
/// against the same pre-damage board, and only then is all of it dealt at once.
///
/// R372 for combat damage: the first assignment whose replacements the unit's
/// controller has not yet ordered. Asked by the task before anything is dealt.
///
/// TypeScript: `engine/src/combat.ts:373` (`ambiguousCombatDamage`).
pub fn ambiguous_combat_damage(state: &GameState, assigned: &[Assignment], ordered: &IndexMap<String, Vec<String>>) -> Option<AmbiguousCombatDamageResult> {
    for Assignment { card_id, amount } in assigned {
        if ordered.contains_key(card_id) {
            continue;
        }
        if let Some(legal) = ambiguous_damage(state, card_id, &DamageReplacementsForFrom::Combat) {
            return Some(AmbiguousCombatDamageResult { card_id: card_id.clone(), amount: *amount, legal });
        }
    }
    None
}

/// TypeScript: `engine/src/combat.ts:386` (`dealAssigned`).
pub fn deal_assigned(state: &GameState, assigned: &[Assignment], ordered: Option<&IndexMap<String, Vec<String>>>) -> Progress {
    let mut permanents = state.permanents.clone();
    let mut events: Vec<GameEvent> = Vec::new();

    let mut current = state.clone();
    for Assignment { card_id, amount } in assigned {
        let Some(permanent) = permanents.get(card_id).cloned() else { continue };

        // R369.2 — prevention and any other replacement intercede here, before the
        // damage lands. R437.2.a allows the result to be 0.
        let order: Vec<String> = ordered.and_then(|o| o.get(card_id)).cloned().unwrap_or_default();
        let replaced = replace_damage(&current, card_id, *amount, &DamageReplacementsForFrom::Combat, Some(&order), None);
        current = replaced.state;
        events.extend(replaced.events);

        // R142.4.c — combat damage is dealt by the opposing side (R462: exactly
        // two players in a combat), which is whose damage it is marked as.
        let mine = controller_of(state, card_id);
        let opposing = state.permanents.values().find(|other| {
            is_unit(state, &other.card_id)
                && match (&other.location, &permanent.location) {
                    (Location::Battlefield { id: there }, Location::Battlefield { id: here }) => there == here,
                    _ => false,
                }
                && controller_of(state, &other.card_id) != mine
        });
        let mut damaged = permanent.clone();
        damaged.damage = permanent.damage + replaced.amount;
        if replaced.amount > 0 {
            damaged.damaged_this_turn = Some(True);
        }
        if replaced.amount > 0 {
            if let Some(opposing) = opposing {
                damaged.damaged_by = Some(with_dealer(permanent.damaged_by.as_deref(), &controller_of(state, &opposing.card_id)));
            }
        }
        permanents.insert(card_id.clone(), damaged);
        events.push(GameEvent::DamageDealt { player_id: mine, card_id: card_id.clone(), amount: replaced.amount });
    }

    let mut next = current;
    next.permanents = permanents;
    Progress { state: next, events }
}

/// R428 — killed permanents go straight to the trash from the board, unless a
/// replacement effect intercedes first (R369). R370.1.c applies replacements
/// "before any qualifying event has actually occurred", so this checks *before*
/// the loop below moves anything.
///
/// R373 treats each simultaneous death separately, which is why the check is
/// per card rather than for the batch.
///
/// `chosen`: replacements already chosen for a death, by card id (R372's answer).
///
/// TypeScript: `engine/src/combat.ts:461` (`killUnits`).
pub fn kill_units(state: &GameState, card_ids: &[String], chosen: Option<&IndexMap<String, String>>) -> KillOutcome {
    let none: IndexMap<String, String> = IndexMap::new();
    let chosen = chosen.unwrap_or(&none);
    if card_ids.is_empty() {
        return KillOutcome { choice: None, state: state.clone(), events: Vec::new() };
    }

    // A one-use replacement already given to another of these deaths is not
    // offered again (R372 asks once which unit it saves).
    let taken: IndexSet<&str> = chosen.values().filter(|id| id.as_str() != DECLINE).map(String::as_str).collect();
    // Mordekaiser, Twice Slain — a unit another death named to pay with is
    // killed by that replacement (R373.1.a), unasked, so its own death is not
    // a question here. Empty unless a Mordekaiser has been answered.
    let named = payers_named(state, chosen);
    for card_id in card_ids {
        if !state.permanents.contains_key(card_id) {
            continue;
        }
        let answer = chosen.get(card_id);
        if answer.is_none() && named.contains(card_id) {
            continue;
        }
        let all = replacement_choices(state, card_id, card_ids);
        let options: Vec<ApplicableReplacement> = if answer.is_some() {
            all
        } else {
            all.into_iter().filter(|o| o.reusable.is_some() || !taken.contains(o.source_id.as_str())).collect()
        };
        if options.iter().all(|o| o.source_id == DECLINE) {
            continue;
        }

        let pick: Option<ApplicableReplacement> = if options.len() == 1 {
            Some(options[0].clone())
        } else {
            options.iter().find(|option| answer.is_some_and(|answer| answer_of(option) == *answer)).cloned()
        };
        // Declined for this unit, so the replacement stays for another one.
        if pick.as_ref().is_some_and(|pick| pick.source_id == DECLINE) {
            continue;
        }
        // Mordekaiser, Twice Slain — the unit named to pay for it is gone (two
        // of them named the same one): nothing paid, so the death stands.
        if pick.is_none() && answer.is_some() && options.iter().any(|o| o.pays_with.is_some()) {
            continue;
        }

        // R372 — a genuine choice of order, so the controller of the dying unit is
        // asked. Only raised when the answer could differ.
        let Some(pick) = pick else {
            return KillOutcome { choice: Some(KillOutcomeChoice { card_id: card_id.clone(), options }), state: state.clone(), events: Vec::new() };
        };

        return apply_death_replacement(state, card_id, &pick, card_ids, chosen);
    }

    let killed = kill_outright(state, card_ids);
    KillOutcome { choice: None, state: killed.state, events: killed.events }
}

/// R370.1.b — the qualifying event is replaced by the game actions the
/// replacement describes. The unit does not die: R370.1.a.1 makes that the same
/// as the kill never having happened, so no death trigger fires for it.
///
/// Chained replacements — one applying to what another replaced — are R370.2
/// and R373.2's territory and are deferred; see the survey.
///
/// TypeScript: `engine/src/combat.ts:517` (`applyDeathReplacement`).
pub(crate) fn apply_death_replacement(state: &GameState, card_id: &str, pick: &ApplicableReplacement, batch: &[String], chosen: &IndexMap<String, String>) -> KillOutcome {
    // Mordekaiser, Twice Slain — "you may kill a friendly unit to … instead":
    // the unit named is killed first (R412, its own replacements unasked), and
    // then the replacement does what it says.
    let paid = pick.pays_with.as_ref().map(|payer| kill_units_unasked(state, std::slice::from_ref(payer), None));
    let state = match &paid {
        Some(paid) => &paid.state,
        None => state,
    };
    // R371.1 — the allowance is spent whether or not anything visible changed,
    // and it is spent as the replacement applies, before what it does instead:
    // R370.2 (2026-10-09), "A Replacement Effect can only be applied once to an
    // event, or to any Game Actions or events that replace that event". Zhonya's
    // Hourglass made a unit gear (Lady of Clockwork) replaces its own death with
    // "kill this", and that kill is not replaced again: it dies.
    let mut spent = state.clone();
    let count = spent.triggered_this_turn.get(&pick.tally).copied().unwrap_or(0) + 1;
    spent.triggered_this_turn.insert(pick.tally.clone(), count);
    let outcome = park(&execute(
        &spent,
        &pick.instead,
        // "it" — the unit whose death was replaced.
        &plain_context(&pick.controller, &pick.source_id, vec![card_id.to_owned()]),
    ));

    let tallied = outcome.state;

    let mut events: Vec<GameEvent> = paid.map(|paid| paid.events).unwrap_or_default();
    events.push(GameEvent::EventReplaced {
        player_id: pick.controller,
        card_id: pick.source_id.clone(),
        subject: card_id.to_owned(),
        replaced: GameEventEventReplacedReplaced::Death,
    });
    events.extend(outcome.events);

    // The rest of the batch still dies (R373 — each event is separate).
    let rest_ids: Vec<String> = batch.iter().filter(|id| id.as_str() != card_id).cloned().collect();
    let rest = kill_units(&tallied, &rest_ids, Some(chosen));
    events.extend(rest.events);
    KillOutcome { choice: rest.choice, state: rest.state, events }
}

/// TypeScript: `engine/src/combat.ts:578` (`killOutright`).
pub(crate) fn kill_outright(state: &GameState, card_ids: &[String]) -> Progress {
    let mut state = state.clone();
    // Wraith of Echoes — "the first time a friendly unit dies each turn": the
    // turn's tally as it stood before this batch, so units dying together are
    // all "the first" (R412) and one dying later is not.
    let died_earlier = state.triggered_this_turn.clone();
    // Shadow Watcher — "If a friendly unit died during your Beginning Phase
    // this turn": noted per controller, on the turn's own tally.
    if state.turn.phase == Phase::Beginning {
        let mut tally = state.triggered_this_turn.clone();
        for card_id in card_ids {
            if !state.permanents.contains_key(card_id) || !is_unit(&state, card_id) {
                continue;
            }
            let key = format!("diedInBeginning:{}", player_key(&controller_of(&state, card_id)));
            let count = tally.get(&key).copied().unwrap_or(0) + 1;
            tally.insert(key, count);
        }
        state.triggered_this_turn = tally;
    }
    // Spoils of War — "If an enemy unit has died this turn": every unit death
    // noted against the player who controlled it, on the turn's own tally.
    {
        let mut tally = state.triggered_this_turn.clone();
        let mut noted = false;
        for card_id in card_ids {
            if !state.permanents.contains_key(card_id) {
                continue;
            }
            let card_type = state.cards.get(card_id).map(|card| card.r#type);
            // Lingering Animus — "if a friendly unit **or gear** died this turn":
            // a gear's death is noted beside the units', under its own name, so
            // "a unit died" still means a unit.
            if card_type != Some(CardType::Unit) && card_type != Some(CardType::Gear) {
                continue;
            }
            let controller = player_key(&controller_of(&state, card_id));
            let key = format!("{}:{}", if card_type == Some(CardType::Unit) { "unitDied" } else { "gearDied" }, controller);
            let count = tally.get(&key).copied().unwrap_or(0) + 1;
            tally.insert(key, count);
            // Lady of Clockwork — a gear that is a unit as well dies as both.
            if card_type == Some(CardType::Gear) && is_unit(&state, card_id) {
                let unit_key = format!("unitDied:{}", player_key(&controller_of(&state, card_id)));
                let count = tally.get(&unit_key).copied().unwrap_or(0) + 1;
                tally.insert(unit_key, count);
            }
            noted = true;
        }
        if noted {
            state.triggered_this_turn = tally;
        }
    }
    let state = state;
    let mut permanents = state.permanents.clone();
    let mut players = state.players.clone();
    let mut events: Vec<GameEvent> = Vec::new();

    // Read from `state`, the board before any of these kills, once per player.
    let mut echo_counts: IndexMap<PlayerId, i64> = IndexMap::new();
    let mut echoes = |player: PlayerId| -> i64 {
        if let Some(count) = echo_counts.get(&player) {
            return *count;
        }
        let mut count = 0;
        for other in state.permanents.values() {
            if controller_of(&state, &other.card_id) != player {
                continue;
            }
            for ability in abilities_of(&state, &other.card_id) {
                if matches!(ability, Ability::TriggerEcho { on: AbilityTriggerEchoOn::Deathknell }) {
                    count += 1;
                }
            }
        }
        echo_counts.insert(player, count);
        count
    };
    // Detonation Amplifier — "Friendly [Deathknell] effects **here** trigger an
    // additional time": the same echo, counted only from sources standing where
    // the dying permanent stands, read off the same pre-death board.
    let echoes_at = |player: PlayerId, location: &Location| -> i64 {
        let mut count = 0;
        for other in permanents_at(&state, location) {
            if controller_of(&state, &other.card_id) != player {
                continue;
            }
            for ability in abilities_of(&state, &other.card_id) {
                if matches!(ability, Ability::TriggerEcho { on: AbilityTriggerEchoOn::DeathknellHere }) {
                    count += 1;
                }
            }
        }
        count
    };

    for card_id in card_ids {
        let Some(permanent) = permanents.shift_remove(card_id) else { continue };
        // R719.5 — "When a Top-Most Card changes zones from a board zone to a
        // non-board zone, all Attached cards Detach from it, remaining in their
        // current zones." Combat kills don't pass through the cleanup that
        // settles attachments, so Evelynn's Boots stayed "attached" to her at
        // the battlefield after she died; R435.4.a then recalls the loose gear
        // in the next cleanup.
        let attached: Vec<String> =
            permanents.iter().filter(|(_, other)| other.attached_to.as_deref() == Some(card_id.as_str())).map(|(id, _)| id.clone()).collect();
        for other_id in attached {
            let other = &permanents[&other_id];
            // The Zero Drive — noted so the host's Deathknell can find this gear.
            let mut loose = other.clone();
            loose.attached_to = None;
            loose.detached_from = Some(card_id.clone());
            // R149.3 — loose gear at a battlefield goes home; done here, as the
            // cleanup would, since nothing else settles a combat kill's leftovers.
            // R830.1.b.3 (2026-10-09) — one with [Deploy] is not recalled.
            let home = matches!(loose.location, Location::Battlefield { .. })
                && state.cards.get(&other_id).map(|card| card.r#type) == Some(CardType::Gear)
                && !keywords_of(&state, &other_id).contains(&Keyword::Deploy);
            // R149.3's "its controller" — read once these kills are done: a gear Akshan
            // took is its old controller's again if he dies now (R719.5).
            let controller = controller_once_gone(&state, &other_id, card_ids);
            if home {
                loose.location = Location::Base { player: controller };
            }
            permanents.insert(other_id.clone(), loose);
            if home {
                events.push(GameEvent::GearRecalled { player_id: controller, card_id: other_id.clone() });
            }
        }

        // R56 — a killed card goes to its *owner's* trash, not its controller's.
        let owner = owner_of(&permanent);

        if state.cards.get(card_id).is_some_and(|card| card.is_token.is_some()) {
            // R186.1 — a token put into any non-board zone besides the chain ceases
            // to exist immediately, so it never reaches a trash to be recurred from.
            // Its definition stays in `state.cards`, which is a registry rather than
            // a zone: R808.1.d.2 queues a death trigger *before* the card moves, and
            // a copied Deathknell has to be readable to resolve at all.
        } else {
            // From `players`, not `state`: units of one owner dying together must
            // all reach the trash, not each overwrite the last one's.
            let theirs = match players.get(player_key(&owner)) {
                Some(seat) => seat.clone(),
                None => seat_ref(&state, &owner).clone(),
            };
            let landed = into_trash(&state, &theirs, std::slice::from_ref(card_id));
            let mut seat = theirs;
            seat.trash = landed.trash;
            seat.banished = landed.banished;
            players.insert(player_key(&owner).to_owned(), seat);
            // Endless Riches — banished instead: a banish (Master of Shadows).
            events.extend(banished_instead_of_trash(&state, &owner, std::slice::from_ref(card_id)));
        }
        // R323.4/R808.1.d.3 — note location and attributes before the card leaves
        // the board. Read from `state`, which this loop never mutates, so units
        // dying together all see the same pre-death board: R323.4's step 3a runs
        // before any of 3b's kills.
        // R740.2.a — alone is "no other friendly units", by who controls them now.
        let controller = controller_of(&state, card_id);
        let alone = !permanents_at(&state, &permanent.location).iter().any(|other| {
            other.card_id != *card_id && controller_of(&state, &other.card_id) == controller && is_unit(&state, &other.card_id)
        });
        let unit = is_unit(&state, card_id);
        let echo_total = echoes(controller) + echoes_at(controller, &permanent.location);
        events.push(GameEvent::UnitKilled {
            player_id: owner,
            // Black Rose Sanctum's "they control": named only when it differs.
            controller: if controller != owner { Some(controller) } else { None },
            card_id: card_id.clone(),
            location: permanent.location.clone(),
            alone: Some(alone),
            stunned: if permanent.stunned.is_some() { Some(true) } else { None },
            // R323 — a unit carries its Attacker or Defender designation until the
            // combat ends, so one is still wearing it as combat damage kills it.
            in_combat: if permanent.designation.is_some() { Some(True) } else { None },
            // Vanguard Helm — whether it carried a buff as it died (R323.4).
            buffed: if permanent.buffed.is_some() { Some(True) } else { None },
            // Lady of Clockwork — a gear that was a unit as it died (R323.4).
            unit_gear: if state.cards.get(card_id).map(|card| card.r#type) == Some(CardType::Gear) && unit { Some(True) } else { None },
            first_this_turn: if unit && died_earlier.get(&format!("unitDied:{}", player_key(&controller))).copied().unwrap_or(0) == 0 {
                Some(True)
            } else {
                None
            },
            // Immortal Phoenix — the spell that dealt the killing damage, while the
            // damage it left is still what the unit carries.
            by_spell_of: match &permanent.spell_lethal {
                Some(lethal) if lethal.damage == permanent.damage => Some(lethal.player),
                _ => None,
            },
            might: might_of(&state, card_id),
            abilities: abilities_of(&state, card_id),
            // Karthus, Eternal — R808.1.d.2 adds a death trigger before its card
            // moves to the trash, so the "additional time" abilities counted are
            // the ones on the pre-death board, a Karthus dying in this kill included.
            // Detonation Amplifier adds the ones scoped to where this one stood.
            deathknell_echoes: if echo_total > 0 { Some(echo_total) } else { None },
        });
    }

    // R124.1 — what was tracked on them is dropped once the events above have
    // noted their last Might and abilities (R323.4).
    let gone: Vec<String> = card_ids.iter().filter(|id| state.permanents.contains_key(*id)).cloned().collect();
    let mut next = state.clone();
    next.permanents = permanents;
    next.players = players;
    Progress { state: forget_objects(&next, &gone), events }
}

/// R428.1.a.2 — a unit with lethal damage marked on it dies in the cleanup,
/// whether the damage came from combat or from a spell.
///
/// TypeScript: `engine/src/combat.ts:753` (`killLethalUnits`).
pub fn kill_lethal_units(state: &GameState, chosen: Option<&IndexMap<String, String>>) -> KillOutcome {
    kill_units(state, &lethally_damaged(state), chosen)
}

/// A kill made where nobody can be asked (mid-resolution, R372's deviation):
/// each contested death takes the first replacement offered, which for an
/// optional one (Altar of Blood) is to decline it.
///
/// `answered`: answers already given (the `kill` effect asks Mordekaiser's first).
///
/// TypeScript: `engine/src/combat.ts:765` (`killUnitsUnasked`).
pub fn kill_units_unasked(state: &GameState, card_ids: &[String], answered: Option<&IndexMap<String, String>>) -> KillOutcome {
    let mut picks: IndexMap<String, String> = answered.cloned().unwrap_or_default();
    let mut killed = kill_units(state, card_ids, Some(&picks));
    let mut guard = 0;
    while guard <= card_ids.len() {
        let Some(choice) = &killed.choice else { break };
        // Unlicensed Armory — a "may pay" set up for this unit is paid, not declined.
        let options = &choice.options;
        let taken = options.iter().find(|o| o.unasked_takes.is_some()).or(options.first()).expect("a death's choice offers at least one option");
        picks.insert(choice.card_id.clone(), answer_of(taken));
        killed = kill_units(state, card_ids, Some(&picks));
        guard += 1;
    }
    killed
}

/// Mordekaiser, Twice Slain — a death `cardId`'s controller has to be asked
/// about because a replacement on offer names a unit to kill for it: the
/// answers (R372's prompt, "none" first) and which of them are such kills.
/// Undefined when nothing on offer pays that way, which is every other card.
///
/// `named`: units other deaths of the same kill already named to pay with
/// (`payersNamed`); `None` is TypeScript's default, an empty set.
///
/// The signature is written by hand (port/STUBS.md): TypeScript takes a
/// `ReadonlySet<CardId>`, here `layers::Seen`.
///
/// TypeScript: `engine/src/combat.ts:788` (`paidDeathChoice`).
pub fn paid_death_choice(state: &GameState, card_id: &str, named: Option<&Seen>) -> Option<PaidDeathChoiceResult> {
    let empty = Seen::new();
    let named = named.unwrap_or(&empty);
    if !state.permanents.contains_key(card_id) {
        return None;
    }
    let options: Vec<ApplicableReplacement> = replacement_choices(state, card_id, &[card_id.to_owned()])
        .into_iter()
        .filter(|o| o.pays_with.as_ref().is_none_or(|payer| !named.contains(payer)))
        .collect();
    if !options.iter().any(|o| o.pays_with.is_some()) {
        return None;
    }
    Some(PaidDeathChoiceResult {
        legal: options.iter().map(answer_of).collect(),
        kills: options.iter().filter_map(|o| o.pays_with.clone()).collect(),
    })
}

/// Mordekaiser, Twice Slain — the units R372's answers in `chosen` name as what
/// a death's replacement kills to apply. R373.1 applies the replacements of
/// simultaneous deaths one after another, so once one has killed that unit a
/// later one cannot kill it again (R203.3): it is not offered twice. Empty
/// when no answer names a payer, which is every death without a Mordekaiser.
///
/// The signature is written by hand (port/STUBS.md): TypeScript returns a
/// `Set<CardId>`, here `layers::Seen` (an `IndexSet`).
///
/// TypeScript: `engine/src/combat.ts:810` (`payersNamed`).
pub fn payers_named(state: &GameState, chosen: &IndexMap<String, String>) -> Seen {
    let mut named = Seen::new();
    for (dying, answer) in chosen {
        if answer == DECLINE {
            continue;
        }
        if death_replacements_for(state, dying).iter().any(|o| o.pays_with.as_deref() == Some(answer.as_str())) {
            named.insert(answer.clone());
        }
    }
    named
}

/// R428.1.a.2's list — everything currently carrying lethal damage.
///
/// TypeScript: `engine/src/combat.ts:820` (`lethallyDamaged`).
pub(crate) fn lethally_damaged(state: &GameState) -> Vec<String> {
    state
        .permanents
        .values()
        .filter(|permanent| {
            permanent.damage > 0 && (permanent.damage >= might_of(state, &permanent.card_id) || any_damage_is_lethal(state, permanent))
        })
        .map(|permanent| permanent.card_id.clone())
        .collect()
}

/// The "none" option R372's prompt offers beside a replacement.
fn decline_option(controller: PlayerId) -> ApplicableReplacement {
    ApplicableReplacement {
        source_id: DECLINE.to_owned(),
        controller,
        instead: Effect::Seq { steps: Vec::new() },
        tally: "decline".to_owned(),
        optional: None,
        unasked_takes: None,
        reusable: None,
        pays_with: None,
        answer: None,
    }
}

/// R372 — the choices for one death. When its only replacement could instead
/// serve another unit dying at the same time (Zhonya's Hourglass with two
/// friendly units going down together), which one it saves is the
/// controller's choice, so "not this one" is offered beside it.
///
/// TypeScript: `engine/src/combat.ts:845` (`replacementChoices`).
pub(crate) fn replacement_choices(state: &GameState, card_id: &str, batch: &[String]) -> Vec<ApplicableReplacement> {
    let options = death_replacements_for(state, card_id);
    // Altar of Blood — "its controller **may** pay … instead": a replacement
    // that can be turned down is offered beside "none", so it is always asked.
    if options.iter().any(|option| option.optional.is_some()) {
        let first = &options[0];
        // "None" first: a kill that cannot stop to ask takes the first offered
        // (R372's deviation), and for a "may pay" that has to be not paying.
        let mut out = vec![decline_option(first.controller)];
        out.extend(options);
        return out;
    }
    if options.len() != 1 {
        return options;
    }
    let only = &options[0];
    let shared = batch.iter().any(|other| {
        other != card_id
            && state.permanents.contains_key(other)
            && death_replacements_for(state, other).iter().any(|o| o.source_id == only.source_id && o.tally == only.tally)
    });
    // R373.2 — one with no limit serves every death it qualifies for (Soraka,
    // Wanderer), so there is no "which one" to ask.
    if !shared || only.reusable.is_some() {
        return options;
    }
    let decline = decline_option(only.controller);
    let mut out = options;
    out.push(decline);
    out
}

/// R372's question, asked before anything is killed: is there a death that more
/// than one replacement could intercede in, which the controller has not yet
/// ordered? Tasks call this so they can suspend and ask — `execute` cannot.
///
/// TypeScript: `engine/src/combat.ts:869` (`ambiguousDeath`).
pub fn ambiguous_death(state: &GameState, chosen: &IndexMap<String, String>) -> Option<AmbiguousDeathResult> {
    let batch = lethally_damaged(state);
    // A one-use replacement already given to one of these deaths (Zhonya's
    // Hourglass saving one of two units) isn't offered for the next: asking
    // again let the second answer override the first.
    let taken: IndexSet<&str> = chosen.values().filter(|id| id.as_str() != DECLINE).map(String::as_str).collect();
    let named = payers_named(state, chosen);
    for card_id in &batch {
        if chosen.contains_key(card_id) {
            continue;
        }
        // Mordekaiser, Twice Slain — named to pay for another death, it dies
        // paying, so nothing is asked about it; and a unit already named is not
        // offered again (`payersNamed`).
        if named.contains(card_id) {
            continue;
        }
        let options: Vec<ApplicableReplacement> = replacement_choices(state, card_id, &batch)
            .into_iter()
            .filter(|o| o.reusable.is_some() || !taken.contains(o.source_id.as_str()))
            .filter(|o| o.pays_with.as_ref().is_none_or(|payer| !named.contains(payer)))
            .collect();
        let real = options.iter().filter(|o| o.source_id != DECLINE).count();
        if real == 0 {
            continue;
        }
        if options.len() > 1 {
            return Some(AmbiguousDeathResult { card_id: card_id.clone(), options });
        }
    }
    None
}

/// R466.1.a.1 — the combat cleanup heals every unit.
///
/// TypeScript: `engine/src/combat.ts:896` (`healAllUnits`).
pub fn heal_all_units(state: &GameState) -> GameState {
    let mut next = state.clone();
    for permanent in next.permanents.values_mut() {
        if permanent.damage > 0 {
            *permanent = healed(permanent);
        }
    }
    next
}

/// Symbol of the Solari — whether the attacker controls a "tie recalls ALL units".
///
/// TypeScript: `engine/src/combat.ts:907` (`attackerRecallsAll`).
pub(crate) fn attacker_recalls_all(state: &GameState, attacker: &PlayerId) -> bool {
    state.permanents.values().any(|permanent| {
        controller_of(state, &permanent.card_id) == *attacker
            && abilities_of(state, &permanent.card_id)
                .iter()
                .any(|ability| passive_with(ability, |m| matches!(m, Modification::TieRecallsAll { .. })))
    })
}

/// R466 — the Resolution Step, run once combat damage has been dealt: deaths,
/// then the combat cleanup's inserted heal and recall, then the combat result
/// and control.
///
/// TypeScript: `engine/src/combat.ts:922` (`resolveCombatAftermath`).
pub fn resolve_combat_aftermath(state: &GameState, battlefield_id: &str, attacker: &PlayerId, chosen: Option<&IndexMap<String, String>>) -> Progress {
    let none: IndexMap<String, String> = IndexMap::new();
    let chosen = chosen.unwrap_or(&none);
    // Read before the damage step's deaths: once the defenders are gone there
    // is no one at the battlefield to name, and R466.5 still has to know whose
    // units survived.
    let defender = defender_at(state, battlefield_id, attacker);
    let mut events: Vec<GameEvent> = Vec::new();

    // Units with lethal damage die in the cleanup that follows. Designations are
    // still in place here, so a Shielded defender's Might counts for survival.
    let killed = kill_lethal_units(state, Some(chosen));
    let mut current = killed.state;
    events.extend(killed.events);

    // R466.1.a.1 then R466.1.a.2, in that order.
    current = heal_all_units(&current);

    let here = units_at(&current, battlefield_id);
    let surviving_attackers: Vec<PermanentState> = here.iter().filter(|unit| controller_of(&current, &unit.card_id) == *attacker).cloned().collect();
    let surviving_defenders: Vec<PermanentState> = here.iter().filter(|unit| controller_of(&current, &unit.card_id) != *attacker).cloned().collect();

    // R466.1.a.2 — a repelled attack goes home. Recall is not a move (R456).
    let repelled = !surviving_defenders.is_empty() && !surviving_attackers.is_empty();
    if repelled {
        let mut recalled = current.permanents.clone();
        // Symbol of the Solari — "If a combat where you are the attacker ends in a
        // tie, recall ALL units instead": both sides go to their own bases, which
        // leaves nobody here to hold it (R466.5.b).
        let everyone = attacker_recalls_all(&current, attacker);
        let going: Vec<&PermanentState> =
            if everyone { surviving_attackers.iter().chain(surviving_defenders.iter()).collect() } else { surviving_attackers.iter().collect() };
        for unit in going {
            let home = controller_of(&current, &unit.card_id);
            let mut moved = unit.clone();
            moved.location = Location::Base { player: home };
            recalled.insert(unit.card_id.clone(), moved);
            events.push(GameEvent::UnitRecalled { player_id: home, card_id: unit.card_id.clone() });
        }
        current.permanents = recalled;
    }

    // R466.3 — the Combat Result, its own step after the Combat Cleanup. A player
    // won if they held a designation and are the only one with units still here
    // (R466.3.a); R466.3.c passes that result down to their units, which is what
    // Nidalee's "I win if I remain after combat" means. R466.3.d makes a repel
    // No Result, so a repelled attacker has neither won nor lost.
    let still_here = units_at(&current, battlefield_id);
    let attackers_left = still_here.iter().any(|unit| controller_of(&current, &unit.card_id) == *attacker);
    let defenders_left = still_here.iter().any(|unit| Some(controller_of(&current, &unit.card_id)) == defender);
    let winner: Option<PlayerId> = if repelled {
        None
    } else if attackers_left && !defenders_left {
        Some(*attacker)
    } else if defenders_left && !attackers_left {
        defender
    } else {
        None
    };
    events.push(GameEvent::CombatResolved {
        battlefield_id: battlefield_id.to_owned(),
        winner,
        loser: match winner {
            None => None,
            Some(winner) if winner == *attacker => defender,
            Some(_) => Some(*attacker),
        },
    });

    // R466.5 — whoever is left establishes control; it need not be the attacker.
    let remaining = units_at(&current, battlefield_id);
    let holders: IndexSet<PlayerId> = remaining.iter().map(|unit| controller_of(&current, &unit.card_id)).collect();

    if let Some(battlefield) = current.battlefields.get(battlefield_id).cloned() {
        let sole_holder = if holders.len() == 1 { holders.first().copied() } else { None };

        match sole_holder {
            Some(sole_holder) if battlefield.controller != Some(sole_holder) => {
                let mut taken = battlefield.clone();
                taken.controller = Some(sole_holder);
                taken.contested_by = None;
                current.battlefields.insert(battlefield_id.to_owned(), taken);
                events.push(GameEvent::BattlefieldControlled { player_id: sole_holder, battlefield_id: battlefield_id.to_owned() });
                // Yone, Blademaster (erratad) — "a battlefield that was uncontrolled"
                // includes one won by combat while nobody controlled it.
                let uncontrolled = if battlefield.controller.is_none() { Some(True) } else { None };
                let scored = score(&current, &sole_holder, battlefield_id, &ScoreMethod::Conquer, uncontrolled);
                current = scored.state;
                events.extend(scored.events);
            }
            _ => {
                // R466.5.b — nobody left means the battlefield goes uncontrolled.
                let mut settled = battlefield.clone();
                settled.controller = if holders.is_empty() { None } else { battlefield.controller };
                settled.contested_by = None;
                current.battlefields.insert(battlefield_id.to_owned(), settled);
            }
        }
    }

    // R466.7 — combat ends. R466.7.a removes every designation and R466.7.c
    // expires "this combat" effects, both simultaneously.
    let ended = expire_modifiers(&clear_designations(&current), &Duration::ThisCombat);
    if ended.modifiers.len() != current.modifiers.len() || ended.damage_replacements.len() != current.damage_replacements.len() {
        events.push(GameEvent::ModifiersExpired { duration: Duration::ThisCombat });
    }
    Progress { state: ended, events }
}

/// Checked against the TypeScript oracle: `tests/combat/` holds the cases
/// (`fixture.json`, made by `gen-fixture.ts`) and this test module, kept there
/// beside its data. It covers all eight files of the combat part.
#[cfg(test)]
#[path = "../tests/combat/oracle.rs"]
mod oracle;
