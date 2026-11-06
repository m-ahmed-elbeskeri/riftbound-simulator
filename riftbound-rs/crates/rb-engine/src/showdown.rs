//! Port of `engine/src/showdown.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R341–348. A showdown is a window where players alternate with Focus. The
//! player who applied Contested gains Focus first (R345); in a combat that same
//! player is the Attacker (R464.2.c.1) and seeds the Combat Chain (R464.2.e.1).
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

use crate::combat::{assign_designations, clear_designations, combat_sides, is_combat_at, kill_lethal_units};
use crate::hidden::sweep_facedown;
use crate::layers::{has_keyword, controller_of, expire_modifiers, is_unit};
use crate::scoring::{check_for_winner, score};
use crate::state::{next_in_turn_order, permanents_at, same_location};

/// How many units each player controls at a battlefield, keyed in the order
/// their first unit appears (a JS `Map`). Only players with a unit there are
/// keys.
///
/// The signature is written by hand (port/STUBS.md): TypeScript returns a
/// `Map<PlayerId, number>`.
///
/// TypeScript: `engine/src/showdown.ts:47` (`unitsAtByController`).
pub(crate) fn units_at_by_controller(state: &GameState, battlefield_id: &str) -> IndexMap<PlayerId, i64> {
    let mut counts: IndexMap<PlayerId, i64> = IndexMap::default();
    for permanent in permanents_at(state, &Location::Battlefield { id: battlefield_id.into() }) {
        if !is_unit(state, &permanent.card_id) {
            continue;
        }
        let controller = controller_of(state, &permanent.card_id);
        *counts.entry(controller).or_insert(0) += 1;
    }
    counts
}

/// R348.2 — on closing a non-combat showdown, if exactly one player has units
/// there and doesn't already control it, they establish Control, which is a
/// Conquer if they haven't scored that battlefield this turn (R348.2.a.1).
///
/// TypeScript: `engine/src/showdown.ts:68` (`closeShowdown`).
pub(crate) fn close_showdown(state: &GameState) -> Progress {
    let Some(showdown) = &state.showdown else {
        return Progress { state: state.clone(), events: Vec::new() };
    };

    let battlefield = state.battlefields.get(&showdown.battlefield_id);
    let mut cleared = state.clone();
    cleared.showdown = None;
    let mut events: Vec<GameEvent> = vec![GameEvent::ShowdownClosed { battlefield_id: showdown.battlefield_id.clone() }];

    let Some(battlefield) = battlefield else {
        return Progress { state: cleared, events };
    };

    // R348.1 — a combat showdown proceeds into the remaining steps of combat.
    // Queued rather than run inline: R465.2.c makes damage assignment a player
    // decision, and a task can suspend for one where a function call cannot.
    if is_combat_at(&cleared, &showdown.battlefield_id) {
        // R323.2 before R465.2.a: the sides are summed *after* designations exist,
        // so Assault and Shield are already in the Might they contribute. A
        // Combat Showdown opened with them (R464.2); a non-combat showdown that a
        // combat has since reached becomes one only now (R323.14), and opens it.
        if showdown.combat.is_none() {
            events.push(GameEvent::CombatOpened { battlefield_id: showdown.battlefield_id.clone(), attacker: showdown.attacker });
        }
        let designated = assign_designations(&cleared, &showdown.battlefield_id, &showdown.attacker);
        // R464.2.e — the designations are what a "when I attack" trigger watches,
        // and R335 makes the resulting chain item block the Combat Damage Step
        // until it has resolved.
        events.extend(designated.events);
        let attacker_might = combat_sides(&designated.state, &showdown.battlefield_id, &showdown.attacker).attacker_might;
        let mut next = designated.state;
        // Ahead of what the queue already holds: a showdown opened before the
        // Main Phase holds the turn's next step behind it (R335), and the
        // combat's steps are part of what that step waits for.
        let mut tasks = vec![Task::CombatDamage {
            battlefield_id: showdown.battlefield_id.clone(),
            attacker: showdown.attacker,
            assigning: showdown.attacker,
            remaining: attacker_might,
            assigned: Vec::new(),
            damage_order: None,
        }];
        tasks.extend(cleared.tasks.iter().cloned());
        next.tasks = tasks.into();
        return Progress { state: next, events };
    }

    // A Combat Showdown that one side left before it closed: R465.1 has no
    // damage to deal, and R466.7 ends the combat — its designations and its
    // "this combat" effects go with it — before control is settled below.
    let ended = if showdown.combat.is_some() { expire_modifiers(&clear_designations(&cleared), &Duration::ThisCombat) } else { cleared.clone() };

    let counts = units_at_by_controller(&ended, &showdown.battlefield_id);
    let sole_holder = if counts.len() == 1 { counts.keys().next().copied() } else { None };

    let Some(sole_holder) = sole_holder.filter(|holder| battlefield.controller != Some(*holder)) else {
        // Nobody establishes control; contested simply lifts.
        let mut next = ended;
        let mut lifted = battlefield.clone();
        lifted.contested_by = None;
        next.battlefields.insert(showdown.battlefield_id.clone(), lifted);
        return Progress { state: next, events };
    };

    let mut controlled = ended;
    // `{ ...cleared.battlefields, [id]: … }`: the battlefields of `cleared`,
    // which `ended` shares (neither clearing designations nor expiring
    // modifiers touches them).
    controlled.battlefields = cleared.battlefields.clone();
    let mut taken = battlefield.clone();
    taken.controller = Some(sole_holder);
    taken.contested_by = None;
    controlled.battlefields.insert(showdown.battlefield_id.clone(), taken);
    events.push(GameEvent::BattlefieldControlled { player_id: sole_holder, battlefield_id: showdown.battlefield_id.clone() });

    // Yone, Blademaster (erratad) — "a battlefield that was uncontrolled": no
    // controller as it was taken, whether or not anyone stood there.
    let was_uncontrolled = battlefield.controller.is_none();
    let scored = score(&controlled, &sole_holder, &showdown.battlefield_id, &ScoreMethod::Conquer, if was_uncontrolled { Some(True) } else { None });
    events.extend(scored.events);
    Progress { state: scored.state, events }
}

/// R323.8 — every contested battlefield has a showdown staged at it, and
/// R323.12 opens one "at Battlefields *without a Combat staged*". A combat runs
/// on past the showdown that opened it (R464.1) while Contested is still set, so
/// without that exclusion the cleanup would open a second showdown on top of a
/// combat already in progress.
///
/// TypeScript: `engine/src/showdown.ts:189` (`stagedBattlefields`).
pub fn staged_battlefields(state: &GameState) -> Vec<Str> {
    if state.showdown.is_some() {
        return Vec::new();
    }
    state
        .battlefield_order
        .iter()
        .filter(|id| {
            state.battlefields.get(*id).is_some_and(|battlefield| battlefield.contested_by.is_some()) && !combat_in_progress_at(state, id)
        })
        .cloned()
        .collect()
}

/// R447.2.a, R449.2 and R462.1–.2 — whether a battlefield is closed to a player
/// who is not already there. Three rules, one question, because they all draw
/// the same line around a fight that already has two sides.
///
/// R449.2 — "Units cannot Move to a Battlefield that already has units from 2
/// other players present by any means." Not gated on the mode: with two seats
/// there is never a second *other* player, so it is simply never true.
///
/// R447.2.a and R462.1 — "In Modes of Play with more than two players,
/// Battlefields with Staged Combats or Combats in Progress are Invalid
/// Destinations … by Units controlled by Players not involved in those Combats
/// or who don't already have Units at that Battlefield." Being involved in a
/// combat means having units there, so the two halves of that "or" name the
/// same set, and the operative question is whether this player is already
/// present.
///
/// R462.3 is the reason all of this exists: "All choices that would result in a
/// Combat occurring between more than two players simultaneously are invalid."
///
/// TypeScript: `engine/src/showdown.ts:218` (`closedToOutsiders`).
pub fn closed_to_outsiders(state: &GameState, battlefield_id: &str, player: &PlayerId) -> bool {
    let counts = units_at_by_controller(state, battlefield_id);
    let already_here = counts.get(player).copied().unwrap_or(0) > 0;

    // R449.2 — two *other* players, so the mover's own units don't count.
    let mut others = 0;
    for (controller, count) in &counts {
        if controller != player && *count > 0 {
            others += 1;
        }
    }
    if others >= 2 {
        return true;
    }

    if state.turn_order.len() <= 2 {
        return false;
    }
    if already_here {
        return false;
    }

    let staged = state.battlefields.get(battlefield_id).is_some_and(|battlefield| battlefield.contested_by.is_some());
    let ongoing = combat_in_progress_at(state, battlefield_id)
        || state.showdown.as_ref().is_some_and(|showdown| showdown.battlefield_id == battlefield_id);

    staged || ongoing
}

/// A combat that has opened but not yet reached the end of R466.
///
/// TypeScript: `engine/src/showdown.ts:245` (`combatInProgressAt`).
pub(crate) fn combat_in_progress_at(state: &GameState, battlefield_id: &str) -> bool {
    state.tasks.iter().any(|task| match task {
        Task::CombatDamage { battlefield_id: id, .. } | Task::CombatResolution { battlefield_id: id, .. } => id == battlefield_id,
        _ => false,
    })
}

/// R344.2/R323.12 — open a showdown at one of the staged battlefields.
///
/// TypeScript: `engine/src/showdown.ts:254` (`openShowdown`).
pub fn open_showdown(state: &GameState, battlefield_id: &str) -> Progress {
    let Some(contested_by) = state.battlefields.get(battlefield_id).and_then(|battlefield| battlefield.contested_by) else {
        return Progress { state: state.clone(), events: Vec::new() };
    };

    let showdown = ShowdownState {
        battlefield_id: battlefield_id.into(),
        attacker: contested_by,
        // R345 — the player who applied Contested gains Focus.
        focus: contested_by,
        consecutive_passes: 0,
        focus_pass_on_close: None,
        combat: None,
    };
    let mut opened = state.clone();
    opened.showdown = Some(showdown.clone());
    let mut events: Vec<GameEvent> = vec![GameEvent::ShowdownOpened { battlefield_id: battlefield_id.into(), attacker: contested_by }];
    if !is_combat_at(&opened, battlefield_id) {
        return Progress { state: opened, events };
    }

    // R323.13 / R464.1 — a staged Combat opens with its showdown, and R464.2's
    // Tasks run *now*, at the start of the Combat Showdown Step rather than once
    // it closes: start-of-combat effects (R464.2.b), then the Attacker and
    // Defender designations (R464.2.c.3), whose triggers seed the Combat Chain
    // (R464.2.e). R465.2 is what waits for the close — "When the Showdown
    // closes, Attackers and Defenders resolve Combat Damage". So for the whole
    // of the showdown the attacking units are attacking: Existential Dread's
    // "[Stun] an attacking enemy unit" is an [Action] played in exactly that
    // window, and Assault already counts toward the Might on show.
    let designated = assign_designations(&opened, battlefield_id, &contested_by);
    let mut next = designated.state;
    next.showdown = Some(ShowdownState { combat: Some(True), ..showdown });
    events.push(GameEvent::CombatOpened { battlefield_id: battlefield_id.into(), attacker: contested_by });
    events.extend(designated.events);
    Progress { state: next, events }
}

/// R347.2 — the player with Focus passes. R347.2.a closes the Showdown once
/// "all Players have passed once in sequence", which is as many passes as there
/// are seats — two in a Duel, three in a Skirmish.
///
/// TypeScript: `engine/src/showdown.ts:301` (`passFocus`).
pub fn pass_focus(state: &GameState, player_id: &PlayerId) -> Progress {
    let Some(showdown) = &state.showdown else {
        return Progress { state: state.clone(), events: Vec::new() };
    };
    if showdown.focus != *player_id {
        return Progress { state: state.clone(), events: Vec::new() };
    }

    let consecutive_passes = showdown.consecutive_passes + 1;
    let mut events: Vec<GameEvent> = vec![GameEvent::FocusPassed { player_id: *player_id }];

    if consecutive_passes >= state.turn_order.len() as i64 {
        let closed = close_showdown(state);
        events.extend(closed.events);
        return Progress { state: closed.state, events };
    }

    let mut next = state.clone();
    next.showdown = Some(ShowdownState {
        // R347.2.b — "Focus passes to the next Player in Turn Order."
        focus: next_in_turn_order(state, player_id),
        consecutive_passes,
        ..showdown.clone()
    });
    Progress { state: next, events }
}

/// Akshan, Mischievous — "You control it until I leave the board." Once the
/// card a modifier waits on is off the board, the modifier is dropped (the
/// card coming back later is a new object and takes nothing back), and a
/// released unattached permanent left in a base that
/// is no longer its controller's goes to its controller's own: R107.1.c,
/// "Permanents … controlled by a player reside in that player's Base".
///
/// TypeScript: `engine/src/showdown.ts:337` (`releaseUntilLeaves`).
pub(crate) fn release_until_leaves(state: &GameState) -> GameState {
    let gone = |modifier: &Modifier| modifier.until_leaves.as_ref().is_some_and(|id| !state.permanents.contains_key(id));
    let expired: Vec<Modifier> = state.modifiers.iter().filter(|modifier| gone(modifier)).cloned().collect();
    if expired.is_empty() {
        return state.clone();
    }
    // `!expired.includes(modifier)` (by object): the modifiers not picked above.
    let mut current = state.clone();
    current.modifiers = state.modifiers.iter().filter(|modifier| !gone(modifier)).cloned().collect();
    for modifier in &expired {
        let Some(permanent) = current.permanents.get(&modifier.target_id) else { continue };
        if permanent.attached_to.is_some() {
            continue;
        }
        let controller = controller_of(&current, &modifier.target_id);
        match &permanent.location {
            Location::Base { player } if *player != controller => {}
            _ => continue,
        }
        let mut moved = permanent.clone();
        moved.location = Location::Base { player: controller };
        current.permanents.insert(modifier.target_id.clone(), moved);
    }
    current
}

/// A minimal Cleanup (R318/R323). Only the parts this slice needs: check for a
/// winner, open a showdown at a contested battlefield, and drop control of a
/// battlefield where the controller has no units left (R190.4.c).
///
/// Combat staging (R323.9) is absent until combat exists.
///
/// TypeScript: `engine/src/showdown.ts:363` (`runCleanup`).
pub fn run_cleanup(state: &GameState, chosen: Option<&IndexMap<Str, Str>>) -> Progress {
    let none: IndexMap<Str, Str> = IndexMap::default();
    let chosen = chosen.unwrap_or(&none);
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();

    let won = check_for_winner(&current);
    current = won.state;
    events.extend(won.events);
    if current.winner.is_some() {
        return Progress { state: current, events };
    }

    // R323.2 — "Assign or Remove the Attacker or Defender designation from
    // Units as needed if there is a Combat in progress": a unit that arrived
    // during the Combat Showdown gains its controller's designation
    // (R464.2.c.3.a), and one that left — Flashed home, returned and replayed —
    // loses it. Re-affirming a designation already held is no event.
    if let Some(showdown) = current.showdown.clone().filter(|showdown| showdown.combat.is_some()) {
        let kept = assign_designations(&current, &showdown.battlefield_id, &showdown.attacker);
        current = kept.state;
        events.extend(kept.events);
    }

    // R428.1.a.2 — lethal damage from any source resolves into deaths here,
    // unless a replacement intercedes (R369). `chosen` carries R372's ordering
    // answer when the task had to stop and ask for one.
    let dead = kill_lethal_units(&current, Some(chosen));
    current = dead.state;
    events.extend(dead.events);

    // R718.5.c / R434.4 — an Attached card "cannot be moved separately from the
    // Top-Most Card", so its location follows. Detached if its host has left.
    let mut attachments = current.permanents.clone();
    let mut moved_any = false;
    for (card_id, permanent) in &current.permanents {
        let Some(host_id) = &permanent.attached_to else { continue };
        match current.permanents.get(host_id) {
            None => {
                let mut rest = permanent.clone();
                rest.attached_to = None;
                attachments.insert(card_id.clone(), rest);
                moved_any = true;
            }
            Some(host) => {
                if !same_location(&host.location, &permanent.location) {
                    let mut follows = permanent.clone();
                    follows.location = host.location.clone();
                    attachments.insert(card_id.clone(), follows);
                    moved_any = true;
                }
            }
        }
    }
    if moved_any {
        current.permanents = attachments;
    }

    current = release_until_leaves(&current);

    // R149.3 / R457.1 — "If an unattached non-Unit Gear is at a Battlefield for
    // any reason during a cleanup, then it is recalled to its controller's Base
    // as a corrective action." Run after attachments settle above, so a piece of
    // equipment whose host has just died is unattached *by then* and goes home
    // in the same cleanup rather than lingering a step.
    //
    // R456 — a Recall is not a Move: no move triggers fire, and R458 leaves the
    // gear's damage and statuses alone.
    let mut recalled = current.permanents.clone();
    let mut recalled_any = false;
    for (card_id, permanent) in &current.permanents {
        if permanent.attached_to.is_some() {
            continue;
        }
        // R323.6 (2026-10-09) — "Unattached Permanents and Runes in Bases other than their
        // controller's"; R149.3 (2026-10-09), "or in another player's base". Attached, R107.1.c.1
        // lets it stay: the gear on a unit Possession took rides along, and comes home
        // here once that unit dies or it comes off. R830.1.b.3's [Deploy] exception is
        // for battlefields only. A rune has no controller to differ from: `RuneState`
        // lives in its seat's list and no effect gives one away.
        if let Location::Base { player } = &permanent.location {
            let controller = controller_of(&current, card_id);
            if *player == controller {
                continue;
            }
            let mut home = permanent.clone();
            home.location = Location::Base { player: controller };
            recalled.insert(card_id.clone(), home);
            recalled_any = true;
            events.push(if is_unit(&current, card_id) {
                GameEvent::UnitRecalled { player_id: controller, card_id: card_id.clone() }
            } else {
                GameEvent::GearRecalled { player_id: controller, card_id: card_id.clone() }
            });
            continue;
        }
        if !matches!(permanent.location, Location::Battlefield { .. }) {
            continue;
        }
        // R152.2 allows a Gear that *is* a Unit to be at a battlefield on its
        // own; `CardType` is one value per card, so "gear" already excludes it.
        if current.cards.get(card_id).map(|card| card.r#type) != Some(CardType::Gear) {
            continue;
        }
        // R323.6's recall is of "non-Unit Gear" (2026-10-09); `isUnit` is where a
        // gear that has become a unit as well would say so.
        if is_unit(&current, card_id) {
            continue;
        }
        // R830.1.b.3 (2026-10-09) — "Non-Unit Gear with Deploy are not recalled
        // from Battlefields in step 5 of a Cleanup" (R459.1: "an un-attached
        // non-Unit Gear **without deploy**"). It stays where it is whoever comes
        // to control the battlefield, or the gear.
        if has_keyword(&current, card_id, Keyword::Deploy) {
            continue;
        }

        // R149.3 — "recalled to its controller's Base", a gear Akshan took included.
        let controller = controller_of(&current, card_id);
        let mut home = permanent.clone();
        home.location = Location::Base { player: controller };
        recalled.insert(card_id.clone(), home);
        recalled_any = true;
        events.push(GameEvent::GearRecalled { player_id: controller, card_id: card_id.clone() });
    }
    if recalled_any {
        current.permanents = recalled;
    }

    // R190.4.c — a controller with no units there loses control in the cleanup,
    // but only "if the turn is in an Open state" (R331.2: no chain exists) and
    // "unless there is a Combat or Showdown ongoing there"; R323.5 says the same.
    // R190.4.b: while one is, control changes only as its steps say (R348.2,
    // R466.5). The cleanup that follows the chain's last item (R319.1) or the
    // combat's end catches what was left.
    let open = current.chain.is_empty();
    for battlefield_id in current.battlefield_order.clone() {
        let Some(battlefield) = current.battlefields.get(&battlefield_id).cloned() else { continue };
        let Some(controller) = battlefield.controller else { continue };
        let showdown_here = current.showdown.as_ref().is_some_and(|showdown| showdown.battlefield_id == battlefield_id);
        if !open || showdown_here || combat_in_progress_at(&current, &battlefield_id) {
            continue;
        }
        let counts = units_at_by_controller(&current, &battlefield_id);
        if counts.get(&controller).copied().unwrap_or(0) == 0 {
            let mut lost = battlefield;
            lost.controller = None;
            current.battlefields.insert(battlefield_id.clone(), lost);
            events.push(GameEvent::BattlefieldControlLost { player_id: controller, battlefield_id });
        }
    }

    // R323.7, step 5 — "Remove all Hidden cards from all Battlefields that are
    // not controlled by the same player". It follows step 4's control loss above,
    // in that order, so losing a battlefield costs you what you hid there in the
    // same cleanup rather than the next one.
    let swept = sweep_facedown(&current);
    current = swept.state;
    events.extend(swept.events);

    Progress { state: current, events }
}
