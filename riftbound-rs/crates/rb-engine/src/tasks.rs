//! Port of `engine/src/tasks.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R319/R334 — the rules do not track work as a call stack, they track it as a
//! queue of Outstanding Tasks that is worked through before anything else may
//! happen. R334.1 is the load-bearing part: chain items added while tasks are
//! being handled "remain there until the Tasks are complete", and R334.2
//! processes them all afterward through FEPR.
//!
//! Modelling it as a queue rather than nested function calls is what lets a task
//! stop half-way and ask a player something — R465.2.c's damage assignment is
//! the first such case, and R323.12/13's "the Turn Player chooses" is the next.
//! A synchronous function cannot suspend; a queue entry can.

use crate::abilities::execute;
use crate::chain::{chain_item_card_id, source_location_of};
use crate::combat::{
    ambiguous_combat_damage, ambiguous_death, amount_for, combat_sides, deal_assigned, defender_at, extra_for, ignores_tank_at, lethal_remaining,
    next_assignable, pending_prevention, resolve_combat_aftermath,
};
use crate::draw::draw_cards;
use crate::hidden::overfull_facedown;
use crate::layers::{controller_of, is_unit};
use crate::prelude::*;
use crate::showdown::{open_showdown, run_cleanup, staged_battlefields};
use crate::state::{player_key, seat_of, seat_ref};
use crate::triggers::harvest_triggers;
use crate::turn::{open_turn, run_turn_step};

/// R117.1 — a player may set aside up to two cards.
///
/// TypeScript: `engine/src/tasks.ts:47` (`MULLIGAN_MAX`).
pub const MULLIGAN_MAX: i64 = 2;

/// A `TaskOutcome` with nothing suspended and nothing pushed.
fn done(state: GameState, events: Vec<GameEvent>) -> TaskOutcome {
    TaskOutcome { state, events, suspend: None, push: None }
}

/// A `TaskOutcome` that stops on `task` until `decision` is answered.
fn suspended(state: &GameState, task: Task, decision: PendingDecision) -> TaskOutcome {
    TaskOutcome { state: state.clone(), events: Vec::new(), suspend: Some(TaskOutcomeSuspend { task, decision }), push: None }
}

/// The task `askAboutReplacement` was handed, as the queue stores it.
fn task_of(task: &AskAboutReplacementTask) -> Task {
    match task {
        AskAboutReplacementTask::Cleanup { chosen } => Task::Cleanup { chosen: chosen.clone() },
        AskAboutReplacementTask::CombatResolution { battlefield_id, attacker, chosen } => {
            Task::CombatResolution { battlefield_id: battlefield_id.clone(), attacker: *attacker, chosen: chosen.clone() }
        }
    }
}

/// R372's ordering question, if this task's kills raise one. Returns a suspend
/// for the task to hand straight back, or undefined when there is nothing to
/// ask — the usual case, since one replacement needs no ordering.
///
/// TypeScript: `engine/src/tasks.ts:112` (`askAboutReplacement`).
pub(crate) fn ask_about_replacement(state: &GameState, chosen: &IndexMap<Str, Str>, task: &AskAboutReplacementTask) -> Option<TaskOutcome> {
    let choice = ambiguous_death(state, chosen)?;

    let kills: Option<Vec<Str>> = if choice.options.iter().any(|option| option.pays_with.is_some()) {
        Some(choice.options.iter().filter_map(|option| option.pays_with.clone()).collect())
    } else {
        None
    };
    Some(suspended(
        state,
        task_of(task),
        PendingDecision {
            // R372 — the controller of the object being *acted on*, not of the
            // replacements.
            player: controller_of(state, &choice.card_id),
            prompt: DecisionPrompt::OrderReplacements {
                subject: choice.card_id.clone(),
                // Mordekaiser, Twice Slain — an option that kills a unit to apply
                // is named by that unit (`answerOf`), and listed in `kills`.
                legal: choice.options.iter().map(|option| option.answer.clone().unwrap_or_else(|| option.source_id.clone())).collect(),
                kills,
            },
        },
    ))
}

/// How many of `targets` have yet to be assigned anything.
///
/// TypeScript: `engine/src/tasks.ts:157` (`unassigned`).
pub(crate) fn unassigned(targets: &[PermanentState], assigned: &[Assignment]) -> i64 {
    let done: Vec<&Str> = assigned.iter().map(|entry| &entry.card_id).collect();
    targets.iter().filter(|target| !done.contains(&&target.card_id)).count() as i64
}

/// TypeScript: `engine/src/tasks.ts:165` (`runTask`).
pub(crate) fn run_task(state: &GameState, task: &Task) -> TaskOutcome {
    match task {
        Task::Cleanup { chosen: own } => {
            let chosen = own.clone().unwrap_or_default();
            // R372 — "the controller of the object being acted on determines the
            // order the Replacement Effects will apply." Asked before anything dies,
            // because R370.1.c applies replacements before the event occurs.
            let asking = ask_about_replacement(state, &chosen, &AskAboutReplacementTask::Cleanup { chosen: own.clone() });
            if let Some(asking) = asking {
                return asking;
            }

            let cleaned = run_cleanup(state, Some(&chosen));
            // R323.8 stages a showdown at each contested battlefield; R323.12 opens
            // one of them, and that is a separate step because it may need an answer.
            let mut push: Vec<Task> = if !staged_battlefields(&cleaned.state).is_empty() { vec![Task::OpenStagedShowdown {}] } else { Vec::new() };
            // R107.3.b.2 (2026-10-09) — a Facedown Zone holding more than its
            // maximum occupancy now (a Bushwhack Trap left) loses the difference to
            // the trash, and "the controller of that Facedown Zone" says which. A
            // question, so it is queued ahead of everything else and asked at once.
            if let Some(overfull) = overfull_facedown(&cleaned.state) {
                push.insert(
                    0,
                    Task::ResumeEffect {
                        effect: Effect::TrimFacedown { battlefield_id: overfull.battlefield_id.clone(), count: overfull.excess },
                        context: EffectContext {
                            controller: overfull.controller,
                            source_id: overfull.battlefield_id.clone(),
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
                        },
                        decision: PendingDecision {
                            player: overfull.controller,
                            prompt: DecisionPrompt::ChooseFromRevealed { legal: overfull.cards.clone(), keep: overfull.excess, may_fund: None },
                        },
                        answer: None,
                    },
                );
            }
            TaskOutcome { state: cleaned.state, events: cleaned.events, suspend: None, push: Some(push) }
        }

        Task::Mulligan { player } => {
            let hand = &seat_ref(state, player).hand;
            // R117.1 — "up to two", so a player with fewer cards is capped by them.
            let max = MULLIGAN_MAX.min(hand.len() as i64);
            if max == 0 {
                return done(state.clone(), Vec::new());
            }

            suspended(state, Task::Mulligan { player: *player }, PendingDecision { player: *player, prompt: DecisionPrompt::Mulligan { max, legal: hand.to_vec() } })
        }

        Task::ResumeEffect { effect, context, decision, answer } => {
            let Some(answer) = answer else {
                return suspended(state, task.clone(), decision.clone());
            };
            let outcome = execute(state, effect, &EffectContext { answer: Some(answer.clone()), ..context.clone() });
            // The resumed effect may itself stop to ask again.
            if outcome.pause.is_some() {
                let parked = park(&outcome);
                return done(parked.state, parked.events);
            }
            // R428 — the cleanup this effect's resolution owes. The one the action
            // queued ran while the effect was waiting on its answer, so damage it
            // has dealt since (Dragon's Rage's trade) would otherwise sit lethal
            // until some later action happened to clean up.
            let parked = park(&outcome);
            TaskOutcome { state: parked.state, events: parked.events, suspend: None, push: Some(vec![Task::Cleanup { chosen: None }]) }
        }

        Task::OpenStagedShowdown {} => {
            // R344 — a Showdown begins only when "the turn is in a Neutral Open
            // State", and R460 wants "no items on the Chain". With something pending
            // this cannot happen yet; `contestedBy` stays on the battlefield and the
            // next cleanup raises this again once the chain is clear.
            if !state.chain.is_empty() {
                return done(state.clone(), Vec::new());
            }

            let staged = staged_battlefields(state);
            let Some(only) = staged.first() else {
                return done(state.clone(), Vec::new());
            };

            // Asking with one option would be noise; R323.12's choice only exists
            // when more than one battlefield is staged.
            if staged.len() == 1 {
                let opened = open_showdown(state, only);
                return done(opened.state, opened.events);
            }

            suspended(
                state,
                Task::OpenStagedShowdown {},
                PendingDecision {
                    // R323.12 — "the Turn Player chooses one of those Battlefields".
                    player: state.turn.player,
                    prompt: DecisionPrompt::ChooseStagedBattlefield { legal: staged.clone() },
                },
            )
        }

        Task::CombatDamage { battlefield_id, attacker, assigning, remaining: stored, assigned: already, damage_order } => {
            let sides = combat_sides(state, battlefield_id, attacker);
            // Each player assigns among the *other's* units (R465.2.c). R462 keeps a
            // combat to two players, so "not the attacker" is the defending side
            // whatever the mode seats.
            let targets: &[PermanentState] = if assigning == attacker { &sides.defenders } else { &sides.attackers };

            // R465.2 — "using their current Might". The attacker's sum is read as
            // the step begins, not when combat opened: R335 has the "when I attack"
            // triggers resolve in between, and Fiora, Peerless doubles hers there.
            // Once assignment is under way the board cannot change, so the stored
            // remainder stands.
            let mut remaining = if assigning == attacker && already.is_empty() { sides.attacker_might } else { *stored };
            let mut assigned: Vec<Assignment> = already.clone();
            let with = |remaining: i64, assigned: Vec<Assignment>| Task::CombatDamage {
                battlefield_id: battlefield_id.clone(),
                attacker: *attacker,
                assigning: *assigning,
                remaining,
                assigned,
                damage_order: damage_order.clone(),
            };

            while remaining > 0 {
                // Dune Surfer — "You ignore [Tank] while assigning combat damage here."
                let legal = next_assignable(state, targets, &assigned, Some(ignores_tank_at(state, assigning, battlefield_id)));
                let Some(only) = legal.first() else { break };

                // R465.2.c.7 — a real choice only exists when more than one unit sits
                // in the same priority band. Asking when the assignment is forced would
                // be noise, so the engine only stops when the answer could differ.
                // Ki Barrier — "Opponents can assign it extra combat damage to kill
                // it": a second real choice, even where the unit itself is forced.
                let last = unassigned(targets, &assigned) == 1;
                let mut extra: IndexMap<Str, i64> = IndexMap::default();
                for unit in &legal {
                    let more = extra_for(state, unit, remaining, last);
                    if more > 0 {
                        extra.insert(unit.card_id.clone(), more);
                    }
                }
                let may_add_extra = !extra.is_empty();
                if legal.len() > 1 || may_add_extra {
                    return suspended(
                        state,
                        with(remaining, assigned.clone()),
                        PendingDecision {
                            player: *assigning,
                            prompt: DecisionPrompt::AssignCombatDamage {
                                battlefield_id: battlefield_id.clone(),
                                remaining,
                                legal: legal.iter().map(|unit| unit.card_id.clone()).collect(),
                                extra: if may_add_extra { Some(extra) } else { None },
                            },
                        },
                    );
                }

                let amount = amount_for(state, only, remaining, unassigned(targets, &assigned) == 1);
                assigned.push(Assignment { card_id: only.card_id.clone(), amount });
                remaining -= amount;
            }

            // R465.2.c — the attacker assigns first; the defender then assigns
            // against the same board, because nothing has been dealt yet.
            if assigning == attacker {
                let defender = defender_at(state, battlefield_id, attacker);
                // No defender left to assign means no damage to assign back, so the
                // step is finished rather than handed over.
                if let Some(defender) = defender {
                    return TaskOutcome {
                        state: state.clone(),
                        events: Vec::new(),
                        suspend: None,
                        push: Some(vec![Task::CombatDamage {
                            battlefield_id: battlefield_id.clone(),
                            attacker: *attacker,
                            assigning: defender,
                            remaining: sides.defender_might,
                            assigned,
                            damage_order: damage_order.clone(),
                        }]),
                    };
                }
            }

            // R372 — asked before any of it lands, because R370.1.c applies
            // replacements before the event occurs.
            let ordered = damage_order.clone().unwrap_or_default();
            if let Some(asking) = ambiguous_combat_damage(state, &assigned, &ordered) {
                return suspended(
                    state,
                    with(remaining, assigned.clone()),
                    PendingDecision {
                        player: controller_of(state, &asking.card_id),
                        prompt: DecisionPrompt::OrderDamage { subject: asking.card_id.clone(), amount: asking.amount, legal: asking.legal.clone() },
                    },
                );
            }

            // Excess: what each side assigned to a unit past its lethal amount,
            // measured on the board before any of it lands.
            let mut by_player: IndexMap<Str, i64> = IndexMap::default();
            for entry in &assigned {
                let Some(target) = state.permanents.get(&entry.card_id) else { continue };
                let dealer = if controller_of(state, &entry.card_id) == *attacker { defender_at(state, battlefield_id, attacker) } else { Some(*attacker) };
                let Some(dealer) = dealer else { continue };
                // What a prevention will swallow was assigned to get through it
                // (Ki Barrier), so it is not excess.
                let over = entry.amount - lethal_remaining(state, target) - pending_prevention(state, &entry.card_id);
                if over > 0 {
                    let key = player_key(&dealer).into();
                    let sum = by_player.get(&key).copied().unwrap_or(0) + over;
                    by_player.insert(key, sum);
                }
            }
            let mut marked = state.clone();
            marked.last_combat_excess = Some(GameStateLastCombatExcess { battlefield_id: battlefield_id.clone(), by_player });
            let dealt = deal_assigned(&marked, &assigned, Some(&ordered));
            let mut events = vec![GameEvent::CombatDamageDealt {
                battlefield_id: battlefield_id.clone(),
                attacker: *attacker,
                attacker_might: sides.attacker_might,
                defender_might: sides.defender_might,
            }];
            events.extend(dealt.events);
            TaskOutcome {
                state: dealt.state,
                events,
                suspend: None,
                push: Some(vec![Task::CombatResolution { battlefield_id: battlefield_id.clone(), attacker: *attacker, chosen: None }]),
            }
        }

        Task::TurnStep { player, step, number } => {
            let outcome = run_turn_step(state, player, step, *number);
            // R319.2 — "After the game transitions between Phases" a Cleanup becomes
            // outstanding. The step that began a phase has run that phase's own
            // tasks (R315 to R317), and the cleanup follows them, ahead of the next
            // step: without it a Burn Out in the Draw Phase of a turn resumed by a
            // pass or an answer gave the winning point and nobody won it (R194.2)
            // until a later action. A skipped Draw Phase is never entered (R443.1.a).
            let began = outcome.state.turn.phase != state.turn.phase;
            let mut push = Vec::new();
            if began {
                push.push(Task::Cleanup { chosen: None });
            }
            if let Some(next) = outcome.next {
                push.push(Task::TurnStep { player: next.player, step: next.step, number: next.number });
            }
            TaskOutcome { state: outcome.state, events: outcome.events, suspend: None, push: if push.is_empty() { None } else { Some(push) } }
        }

        Task::CombatResolution { battlefield_id, attacker, chosen } => {
            let chosen_now = chosen.clone().unwrap_or_default();
            let asking = ask_about_replacement(
                state,
                &chosen_now,
                &AskAboutReplacementTask::CombatResolution { battlefield_id: battlefield_id.clone(), attacker: *attacker, chosen: chosen.clone() },
            );
            if let Some(asking) = asking {
                return asking;
            }

            let resolved = resolve_combat_aftermath(state, battlefield_id, attacker, Some(&chosen_now));
            // R194.2 / R323.1 — a player at the Victory Score wins "in a cleanup".
            // A conquest scored here gave the winning point with no cleanup after
            // it, so the win waited for the next action and play went on (3 games
            // in 60 ended a step late). The cleanup also settles what the combat
            // left behind: attachments, loose gear, staged showdowns.
            TaskOutcome { state: resolved.state, events: resolved.events, suspend: None, push: Some(vec![Task::Cleanup { chosen: None }]) }
        }
    }
}

/// Records the assigning player's choice on the suspended combat task and clears
/// the decision, so the queue can pick up exactly where it stopped. The amount
/// is derived, not chosen — see the prompt's note on R465.2.c.3/c.4.
///
/// TypeScript: `engine/src/tasks.ts:457` (`applyCombatAssignment`).
pub fn apply_combat_assignment(state: &GameState, card_id: &str, with_extra: Option<bool>) -> GameState {
    // Ki Barrier — also assign the prompt's `extra` for this unit.
    let with_extra = with_extra.unwrap_or(false);
    let Some(Task::CombatDamage { battlefield_id, attacker, assigning, remaining, assigned, damage_order }) = state.tasks.first() else {
        return state.clone();
    };

    let sides = combat_sides(state, battlefield_id, attacker);
    let targets: &[PermanentState] = if assigning == attacker { &sides.defenders } else { &sides.attackers };
    let Some(chosen) = targets.iter().find(|target| target.card_id == card_id) else {
        return state.clone();
    };

    let last = unassigned(targets, assigned) == 1;
    let amount = amount_for(state, chosen, *remaining, last) + if with_extra { extra_for(state, chosen, *remaining, last) } else { 0 };

    let mut next = state.clone();
    next.pending = None;
    let mut now_assigned = assigned.clone();
    now_assigned.push(Assignment { card_id: card_id.into(), amount });
    next.tasks[0] = Task::CombatDamage {
        battlefield_id: battlefield_id.clone(),
        attacker: *attacker,
        assigning: *assigning,
        remaining: remaining - amount,
        assigned: now_assigned,
        damage_order: damage_order.clone(),
    };
    next
}

/// R117 — set the chosen cards aside, draw that many, *then* recycle the ones
/// set aside (R416.1: to the bottom of the Main Deck). The order matters: the
/// replacements are drawn before the set-aside cards go back, so a player can
/// never redraw the card they just threw away.
///
/// TypeScript: `engine/src/tasks.ts:497` (`applyMulligan`).
pub fn apply_mulligan(state: &GameState, player_id: &PlayerId, set_aside: &[Str]) -> Progress {
    if !matches!(state.tasks.first(), Some(Task::Mulligan { .. })) {
        return Progress { state: state.clone(), events: Vec::new() };
    }

    let player = seat_of(state, player_id);
    let mut without_set_aside = state.clone();
    without_set_aside.pending = None;
    without_set_aside.tasks.remove(0);
    without_set_aside.players.insert(
        player_key(player_id).into(),
        PlayerState { hand: player.hand.iter().filter(|id| !set_aside.contains(id)).cloned().collect(), ..player },
    );

    let drawn = draw_cards(&without_set_aside, player_id, set_aside.len() as i64);
    let mut after = drawn.state;

    let seat = seat_of(&after, player_id);
    let mut main_deck = seat.main_deck.clone();
    main_deck.extend(set_aside.iter().cloned());
    after.players.insert(player_key(player_id).into(), PlayerState { main_deck, ..seat });

    let mut events = vec![GameEvent::Mulliganed { player_id: *player_id, count: set_aside.len() as i64 }];
    events.extend(drawn.events);
    Progress { state: after, events }
}

/// Answers R323.12's choice and drops the task that was waiting on it.
///
/// TypeScript: `engine/src/tasks.ts:543` (`applyStagedShowdown`).
pub fn apply_staged_showdown(state: &GameState, battlefield_id: &str) -> Progress {
    if !matches!(state.tasks.first(), Some(Task::OpenStagedShowdown {})) {
        return Progress { state: state.clone(), events: Vec::new() };
    }
    let mut next = state.clone();
    next.pending = None;
    next.tasks.remove(0);
    open_showdown(&next, battlefield_id)
}

/// Records R372's answer on the suspended task and clears the decision, so the
/// cleanup or combat resolution picks up with the ordering settled.
///
/// Records R372's damage ordering on the suspended combat task.
///
/// TypeScript: `engine/src/tasks.ts:563` (`applyDamageOrder`).
pub fn apply_damage_order(state: &GameState, subject: &str, order: &[Str]) -> GameState {
    let mut next = state.clone();
    let Some(Task::CombatDamage { damage_order, .. }) = next.tasks.first_mut() else {
        return state.clone();
    };
    damage_order.get_or_insert_with(IndexMap::default).insert(subject.into(), order.to_vec());
    next.pending = None;
    next
}

/// TypeScript: `engine/src/tasks.ts:583` (`applyReplacementOrder`).
pub fn apply_replacement_order(state: &GameState, subject: &str, source_id: &str) -> GameState {
    let mut next = state.clone();
    let Some(Task::Cleanup { chosen } | Task::CombatResolution { chosen, .. }) = next.tasks.first_mut() else {
        return state.clone();
    };
    chosen.get_or_insert_with(IndexMap::default).insert(subject.into(), source_id.into());
    next.pending = None;
    next
}

/// Parks whatever is left of a paused effect on the queue, so it is asked and
/// finished before anything else proceeds. Every caller of `execute` funnels
/// through here, which is what keeps the pause from being dropped silently.
///
/// TypeScript: `engine/src/tasks.ts:611` (`park`).
pub fn park(outcome: &EffectOutcome) -> Progress {
    let Some(pause) = &outcome.pause else {
        return Progress { state: outcome.state.clone(), events: outcome.events.clone() };
    };
    Progress {
        state: enqueue_next(
            &outcome.state,
            &[Task::ResumeEffect { effect: pause.resume.clone(), context: pause.context.clone(), decision: pause.decision.clone(), answer: None }],
        ),
        events: outcome.events.clone(),
    }
}

/// Records the answer the queue was waiting on, so the effect can finish.
///
/// The answer goes to the first `resumeEffect` still *asking* — the one
/// `runTasks` would suspend on next, walking from the head — rather than to
/// whatever happens to be at position zero. `park` puts a paused effect at the
/// front without setting `pending`, so between parking and being asked, other
/// outstanding work can legitimately be queued in front of it (R319.6: a
/// cleanup incited by something more recent is handled first). When that
/// happened, the answer landed on the cleanup, which ignored it, and the same
/// prompt came back unchanged forever: one soak game spent 59,808 `decide`
/// actions on turn 13 answering the same Predict, and the engine accepted every
/// one of them.
///
/// Returns `undefined` when there is nothing to answer, so the caller can
/// refuse rather than accept a move that changes nothing. A refusal is a
/// failure anyone will notice; silently accepting one is a game that never
/// ends.
///
/// TypeScript: `engine/src/tasks.ts:645` (`applyResumeAnswer`).
pub fn apply_resume_answer(state: &GameState, answer: &[Str]) -> Option<GameState> {
    let at = state.tasks.iter().position(|task| matches!(task, Task::ResumeEffect { answer: None, .. }))?;
    let mut next = state.clone();
    next.pending = None;
    if let Task::ResumeEffect { answer: slot, .. } = &mut next.tasks[at] {
        *slot = Some(answer.to_vec());
    }
    Some(next)
}

/// TypeScript: `engine/src/tasks.ts:662` (`enqueue`).
pub fn enqueue(state: &GameState, tasks: &[Task]) -> GameState {
    let mut next = state.clone();
    next.tasks.extend(tasks.iter().cloned());
    next
}

/// R319.6/R334 — work incited by something that just happened is outstanding
/// now*, and completes before any continuation already sitting in the queue.
/// A cleanup queued behind a pending turn step would let, say, the Scoring Step
/// run before a dead unit's controller had lost the battlefield it vacated.
///
/// TypeScript: `engine/src/tasks.ts:672` (`enqueueNext`).
pub fn enqueue_next(state: &GameState, tasks: &[Task]) -> GameState {
    let mut next = state.clone();
    next.tasks = tasks.iter().cloned().chain(state.tasks.iter().cloned()).collect();
    next
}

/// R430.2 / R430.2.a (2026-10-09); R429.2 in the 2026-07-16 rules. "Triggered
/// and activated abilities that Add resources finalize immediately when they
/// are played, even when handling tasks or during the resolution of spells and
/// abilities, and resolve as soon as they are finalized. Priority and Focus
/// will not pass from Add abilities being finalized or resolving." So such a
/// trigger never waits on the chain, and nobody can react to it (Sneaky
/// Zeebles' reminder: "Abilities that add resources can't be reacted to").
/// Activated ones already resolve as they are activated (`activateAbility`).
///
/// Taken here: a triggered ability that is nothing but Adds and owes no
/// choice. One with a "you may" (R383.3.a), a "choose one", something to
/// choose (R355.5) or a cost (R383.3.b) has to be asked first, so it goes on
/// the chain to be finalized as any trigger is; no card in the pool prints
/// one.
///
/// TypeScript: `engine/src/tasks.ts:692` (`addsAtOnce`).
pub(crate) fn adds_at_once(ability: &TriggeredAbility) -> bool {
    if ability.optional == Some(true) || ability.modes.is_some() {
        return false;
    }
    if ability.targeting.as_ref().map_or(0, |targeting| targeting.filters.len()) > 0 {
        return false;
    }
    if ability.costs.as_ref().map_or(0, |costs| costs.len()) > 0 {
        return false;
    }
    fn only_adds(effect: &Effect) -> bool {
        match effect {
            Effect::AddEnergy { .. } | Effect::AddPower { .. } | Effect::AddEnergyToEach { .. } => true,
            Effect::Seq { steps } => !steps.is_empty() && steps.iter().all(only_adds),
            _ => false,
        }
    }
    only_adds(&ability.effect)
}

/// Resolves each harvested Add trigger on the spot (`addsAtOnce`) and hands
/// back the rest for the chain. Each one reported is its `abilityTriggered`,
/// what it did, and its `triggerResolved`; `scan` is what it did, still to be
/// checked for triggers.
///
/// TypeScript: `engine/src/tasks.ts:710` (`resolveAddsAtOnce`).
pub(crate) fn resolve_adds_at_once(state: &GameState, items: &[ChainItem]) -> ResolveAddsAtOnceResult {
    let adds = |item: &ChainItem| matches!(item, ChainItem::Trigger { ability, .. } if adds_at_once(ability));
    if !items.iter().any(adds) {
        return ResolveAddsAtOnceResult { state: state.clone(), items: items.to_vec(), events: Vec::new(), scan: Vec::new() };
    }
    let mut current = state.clone();
    let mut rest: Vec<ChainItem> = Vec::new();
    let mut events: Vec<GameEvent> = Vec::new();
    let mut scan: Vec<GameEvent> = Vec::new();
    for item in items {
        let ChainItem::Trigger { source_id, ability, controller, targets, event_location, .. } = item else {
            rest.push(item.clone());
            continue;
        };
        if !adds_at_once(ability) {
            rest.push(item.clone());
            continue;
        }
        let source_location = source_location_of(&current, item);
        let context = EffectContext {
            controller: *controller,
            source_id: source_id.clone(),
            targets: targets.clone(),
            source_location,
            event_location: event_location.clone(),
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
        };
        let done = park(&execute(&current, &ability.effect, &context));
        current = done.state;
        events.push(GameEvent::AbilityTriggered { player_id: *controller, card_id: source_id.clone() });
        events.extend(done.events.iter().cloned());
        events.push(GameEvent::TriggerResolved { player_id: *controller, card_id: source_id.clone() });
        scan.extend(done.events);
    }
    ResolveAddsAtOnceResult { state: current, items: rest, events, scan }
}

/// A chain item's controller, either kind.
fn item_controller(item: &ChainItem) -> PlayerId {
    match item {
        ChainItem::Spell { controller, .. } | ChainItem::Trigger { controller, .. } | ChainItem::Ability { controller, .. } => *controller,
    }
}

/// Puts what a harvest left for the chain on it (R383.3.c: the controller of
/// the newest item receives priority) and reports each as triggered.
fn add_to_chain(current: &mut GameState, events: &mut Vec<GameEvent>, triggered: Vec<ChainItem>) {
    let newest = triggered.last().map(item_controller);
    let reported: Vec<GameEvent> =
        triggered.iter().map(|item| GameEvent::AbilityTriggered { player_id: item_controller(item), card_id: chain_item_card_id(item) }).collect();
    current.chain.extend(triggered);
    current.priority = newest.or(current.priority);
    current.priority_passes = 0;
    events.extend(reported);
}

/// Works the queue until it drains or a task needs an answer. R320.1 — while
/// tasks remain, no priority is awarded and nothing on the chain resolves.
///
/// TypeScript: `engine/src/tasks.ts:751` (`runTasks`).
pub fn run_tasks(state: &GameState, seed_events: Option<&[GameEvent]>) -> Progress {
    run_tasks_owned(state.clone(), seed_events)
}

/// `runTasks` on a state the caller is done with.
pub(crate) fn run_tasks_owned(state: GameState, seed_events: Option<&[GameEvent]>) -> Progress {
    if PROBING.with(std::cell::Cell::get) {
        return Progress { state, events: Vec::new() };
    }
    let mut current = state;
    let mut events: Vec<GameEvent> = Vec::new();
    // Events not yet checked for triggers. R383.2.c evaluates a condition once
    // its inciting event has been processed, so each event is scanned once.
    let mut unscanned: Vec<GameEvent> = seed_events.map(|seed| seed.to_vec()).unwrap_or_default();

    // R709 — a unit "becomes Mighty" when its Might crosses 5, whatever moved
    // it. Looked for here, around every piece of work, because this is where
    // events meet the triggers that wait for them: once as the queue is picked
    // up (what the action itself did, before any cleanup removes the unit),
    // once after each task, and once as the queue is put down.
    fn look(current: &mut GameState, events: &mut Vec<GameEvent>, unscanned: &mut Vec<GameEvent>) {
        let observed = crate::mighty::observe_might_in_place(current);
        if observed.is_empty() {
            return;
        }
        events.extend(observed.iter().cloned());
        unscanned.extend(observed);
    }
    look(&mut current, &mut events, &mut unscanned);

    while current.pending.is_none() {
        // R194.2 / R323.1 — the game is over. Nothing further happens, which
        // includes the triggers the winning score itself raised: a conquer that
        // wins the game does not then go on to ask its controller about an
        // optional trigger nobody will ever answer.
        if current.winner.is_some() {
            break;
        }

        let Some(head) = current.tasks.first().cloned() else { break };

        if !current.chain.is_empty() {
            // R344 opens a Showdown only when "the turn is in a Neutral Open State"
            // and R460 wants "no items on the Chain", so this one *cannot* run yet.
            // Dropping it rather than waiting is what keeps the queue moving:
            // `contestedBy` stays on the battlefield and the next cleanup raises it
            // again once the chain is clear.
            if matches!(head, Task::OpenStagedShowdown {}) {
                current.tasks.remove(0);
                continue;
            }
            // R319.3 and R319.4 make a Cleanup outstanding precisely *because*
            // something was added to or finalized on the Chain. One that could not
            // run while the chain had items could never run at all — and R320 has
            // the chain wait for the cleanup, so the two of them simply stopped.
            // That is why Pridestalker, triggered by a unit played as a reaction
            // onto an existing chain, was never asked for a target: its own cleanup
            // sat in front of it and could not move.
            //
            // A `resumeEffect` is here for a different reason: it is not new work
            // but the unfinished tail of the item that just resolved. R334.2.a —
            // "During the FEPR process, new Tasks may be incurred. Complete the
            // current step of the process and then pause and complete the necessary
            // Tasks before continuing." Excluding it meant Hard Bargain's "counter a
            // spell unless its controller pays [2]" parked its question, `runTasks`
            // declined to ask it because the chain was not empty, and priority went
            // on passing — so the spell it was countering resolved and dealt its
            // damage, and the opponent was finally asked whether to pay for it once
            // the chain was already empty.
            //
            // R335 holds for everything else — the turn, and the steps of combat,
            // proceed only once there are no pending chain items.
            if !matches!(head, Task::Cleanup { .. } | Task::ResumeEffect { .. }) {
                break;
            }
        }

        // R335 (2026-10-09) — the turn goes on "to the next substep, step, phase,
        // or turn" only with "no ongoing Showdown", and R335.1 gives the player
        // with Focus priority while one is. A showdown can open before the Main
        // Phase or after it: a unit played or moved onto a battlefield by a
        // [Reaction] answering a Beginning Phase trigger is contested in the
        // cleanup after the chain. The turn's next step waits here until it
        // closes; the combat it opens is queued ahead of the step (`close_showdown`),
        // so its damage and resolution come first too.
        if matches!(head, Task::TurnStep { .. }) && current.showdown.is_some() {
            break;
        }

        // The head comes off *before* it runs, so a handler that enqueues work —
        // `park` does, when a resumed effect stops to ask a second time — is
        // enqueueing ahead of the rest of the queue rather than ahead of itself.
        // Reading the remainder back off the outcome is what keeps that work: a
        // queue rebuilt from `rest` alone silently dropped it, which stranded the
        // tail of any effect that had to ask twice.
        let mut without_head = current;
        without_head.tasks.remove(0);
        let outcome = run_task(&without_head, &head);
        events.extend(outcome.events.iter().cloned());
        unscanned.extend(outcome.events.iter().cloned());

        if let Some(suspend) = outcome.suspend {
            current = outcome.state;
            current.tasks.insert(0, suspend.task);
            current.pending = Some(suspend.decision);
            break;
        }

        current = outcome.state;
        if let Some(push) = outcome.push {
            current.tasks = push.into_iter().chain(std::mem::take(&mut current.tasks)).collect();
        }

        look(&mut current, &mut events, &mut unscanned);
        // Nothing happened, so nothing can have noticed.
        if unscanned.is_empty() {
            continue;
        }
        current = note_moves(&current, &unscanned);
        let harvest = harvest_triggers(&current, &unscanned);
        unscanned = Vec::new();
        // R383.3.e.1's counts advance whether or not anything fired, so they are
        // carried back even when the harvest is empty.
        current.triggered_this_turn = harvest.triggered_this_turn;
        if harvest.items.is_empty() {
            continue;
        }
        // R430.2 (2026-10-09) — an Add trigger resolves here and now; what it
        // did is scanned with the next batch.
        let adds = resolve_adds_at_once(&current, &harvest.items);
        current = adds.state;
        events.extend(adds.events);
        unscanned.extend(adds.scan);
        let triggered = adds.items;
        if triggered.is_empty() {
            continue;
        }

        add_to_chain(&mut current, &mut events, triggered);
    }

    // Anything still unscanned had no task after it to trigger against. This runs
    // even with items already on the chain: R335 stops the *next step*, it does
    // not stop a trigger becoming pending, and a spell sitting on the chain is
    // exactly what "when a player plays a spell" is waiting for.
    look(&mut current, &mut events, &mut unscanned);
    // An Add resolved at once (R430.2) is itself something that happened, so
    // what it did is scanned in turn: a round or two at most.
    let mut round = 0;
    while !unscanned.is_empty() && round < 8 {
        current = note_moves(&current, &unscanned);
        let harvest = harvest_triggers(&current, &unscanned);
        current.triggered_this_turn = harvest.triggered_this_turn;
        if harvest.items.is_empty() {
            break;
        }
        let adds = resolve_adds_at_once(&current, &harvest.items);
        current = adds.state;
        events.extend(adds.events);
        unscanned = adds.scan;
        let triggered = adds.items;
        if !triggered.is_empty() {
            add_to_chain(&mut current, &mut events, triggered);
        }
        round += 1;
    }

    Progress { state: current, events }
}

/// Run the Ending Phase through to the next player's Main Phase. Stops early at
/// any step that raises a trigger or opens a showdown (R335), or needs a
/// decision.
///
/// TypeScript: `engine/src/tasks.ts:917` (`endTurn`).
pub fn end_turn(state: &GameState) -> Progress {
    run_tasks(&enqueue(state, &[Task::TurnStep { player: state.turn.player, step: TurnStep::Ending, number: state.turn.number }]), None)
}

/// Start a turn and run it up to the Main Phase, where the player takes over.
/// Stops early if a step raises a trigger or opens a showdown (R335), or needs
/// a decision.
///
/// TypeScript: `engine/src/tasks.ts:932` (`beginTurn`).
pub fn begin_turn(state: &GameState, player: &PlayerId, number: i64) -> Progress {
    let opened = open_turn(state, player, number);
    let worked = run_tasks(&enqueue(&opened.state, &[Task::TurnStep { player: *player, step: TurnStep::Awaken, number }]), Some(&opened.events));
    let mut events = opened.events;
    events.extend(worked.events);
    Progress { state: worked.state, events }
}

/// `{ ...(tally ?? state.triggeredThisTurn), [key]: (… [key] ?? 0) + 1 }`.
fn bump(tally: &mut Option<IndexMap<Str, i64>>, state: &GameState, key: Str) {
    let counts = tally.get_or_insert_with(|| (*state.triggered_this_turn).clone());
    let next = counts.get(&key).copied().unwrap_or(0) + 1;
    counts.insert(key, next);
}

/// Counts each unit's moves this turn, once per move, as the events are
/// scanned for triggers (every event is scanned exactly once). Kayn,
/// Unleashed and Yasuo, Windrider read it.
///
/// TypeScript: `engine/src/tasks.ts:950` (`noteMoves`).
pub(crate) fn note_moves(state: &GameState, events: &[GameEvent]) -> GameState {
    let mut permanents: Option<IndexMap<Str, PermanentState>> = None;
    let mut players: Option<IndexMap<Str, PlayerState>> = None;
    let mut tally: Option<IndexMap<Str, i64>> = None;
    for event in events {
        // Raging Soul — "If you've discarded a card this turn" (R422), per player.
        if let GameEvent::CardDiscarded { player_id, .. } = event {
            bump(&mut tally, state, format!("discarded:{}", player_key(player_id)).into());
            continue;
        }
        // Hold 'Em — "if you've played a unit or gear to a battlefield this turn":
        // every permanent played (a card or a token, R185.2.a) reports where it
        // entered, so the play is noted per player whatever becomes of it after.
        // No `continue`: the same event goes on to Hunters' Circle's tally below.
        if let GameEvent::UnitPlayed { player_id, location: Some(Location::Battlefield { .. }), .. } = event {
            bump(&mut tally, state, format!("playedToBattlefield:{}", player_key(player_id)).into());
        }
        // Blighted Battleaxe — "if I didn't conquer this turn": R471.2.a's conquer
        // is the scorer's units standing at the battlefield, each noted by id.
        if let GameEvent::BattlefieldScored { player_id, battlefield_id, method: ScoreMethod::Conquer, .. } = event {
            let next = tally.get_or_insert_with(|| (*state.triggered_this_turn).clone());
            for permanent in state.permanents.values() {
                if !matches!(&permanent.location, Location::Battlefield { id } if id == battlefield_id) {
                    continue;
                }
                if !is_unit(state, &permanent.card_id) || controller_of(state, &permanent.card_id) != *player_id {
                    continue;
                }
                next.insert(format!("conquered:{}", permanent.card_id).into(), 1);
            }
            continue;
        }
        // Frigid Jewel — each player's draws this turn, in order.
        if let GameEvent::CardDrawn { player_id, card_id } = event {
            let key = player_key(player_id);
            if let Some(seat) = players.as_ref().unwrap_or(&state.players).get(key) {
                let mut drawn = seat.drawn_this_turn.clone().unwrap_or_default();
                drawn.push(card_id.clone());
                let seat = PlayerState { drawn_this_turn: Some(drawn), ..seat.clone() };
                players.get_or_insert_with(|| (*state.players).clone()).insert(key.into(), seat);
            }
            continue;
        }
        // Jhin, Meticulous Killer — the most Energy paid to play one spell.
        if let GameEvent::CostPaid { player_id, card_id, cost, .. } = event {
            if state.cards.get(card_id).map(|card| card.r#type) == Some(CardType::Spell) && !state.permanents.contains_key(card_id) {
                let key = player_key(player_id);
                if let Some(seat) = players.as_ref().unwrap_or(&state.players).get(key) {
                    if cost.energy > seat.spell_energy_peak_this_turn.unwrap_or(0) {
                        let seat = PlayerState { spell_energy_peak_this_turn: Some(cost.energy), ..seat.clone() };
                        players.get_or_insert_with(|| (*state.players).clone()).insert(key.into(), seat);
                    }
                }
            }
        }
        // Sivir, Mercenary — Power paid toward any cost.
        if let GameEvent::CostPaid { player_id, cost, .. } = event {
            let pips = cost.power.values().sum::<i64>() + cost.any_power;
            let key = player_key(player_id);
            if let Some(seat) = players.as_ref().unwrap_or(&state.players).get(key) {
                if pips > 0 {
                    let seat = PlayerState { power_spent_this_turn: Some(seat.power_spent_this_turn.unwrap_or(0) + pips), ..seat.clone() };
                    players.get_or_insert_with(|| (*state.players).clone()).insert(key.into(), seat);
                }
            }
            continue;
        }
        // Hunters' Circle — "the first unit or gear they play here on their
        // turn": each player's units and gear played to each battlefield this
        // turn, tokens included (R185.2.a: a token is played).
        if let GameEvent::UnitPlayed { player_id, location, .. } = event {
            if let Some(Location::Battlefield { id }) = location {
                bump(&mut tally, state, format!("playedAt:{}:{}", id, player_key(player_id)).into());
            }
            continue;
        }
        let GameEvent::UnitMoved { card_id, .. } = event else { continue };
        let Some(permanent) = permanents.as_ref().unwrap_or(&state.permanents).get(card_id) else { continue };
        let moved = PermanentState { moves_this_turn: Some(permanent.moves_this_turn.unwrap_or(0) + 1), ..permanent.clone() };
        permanents.get_or_insert_with(|| (*state.permanents).clone()).insert(card_id.clone(), moved);
    }
    if permanents.is_none() && players.is_none() && tally.is_none() {
        return state.clone();
    }
    let mut next = state.clone();
    if let Some(permanents) = permanents {
        next.permanents = permanents.into();
    }
    if let Some(players) = players {
        next.players = players.into();
    }
    if let Some(tally) = tally {
        next.triggered_this_turn = tally.into();
    }
    next
}

thread_local! {
    static PROBING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// While this lives, `run_tasks` does nothing on this thread: `legal_actions`
/// asks `apply_action` only whether an action is accepted, and every caller of
/// `run_tasks` has already decided that by then, so running the queue and
/// throwing its result away is most of the cost of a legal-move list (plan A7).
/// `rb-diff` compares every legal list with the TypeScript's, set and order.
pub(crate) fn probing() -> bool {
    PROBING.with(std::cell::Cell::get)
}

/// The guard that sets it.
pub(crate) struct Probing(bool);

impl Probing {
    pub(crate) fn start() -> Self {
        Probing(PROBING.with(|p| p.replace(true)))
    }
}

impl Drop for Probing {
    fn drop(&mut self) {
        PROBING.with(|p| p.set(self.0));
    }
}
