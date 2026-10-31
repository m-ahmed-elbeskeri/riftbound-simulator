//! Port of `engine/src/turn.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

use crate::abilities::execute;
use crate::channel::channel_runes;
use crate::combat::{heal_all_units, plain_context};
use crate::draw::draw_cards;
use crate::layers::{controller_of, expire_modifiers, restricted};
use crate::modes_of_play::mode_by_id;
use crate::scoring::{check_for_winner, hold_controlled_battlefields};
use crate::state::{next_in_turn_order, permanents_controlled_by, player_key, seat_ref};
use crate::tasks::park;

/// Which phase each step belongs to, for the phase marker on the state.
///
/// TypeScript: `engine/src/turn.ts:297` (`STEP_PHASE`).
fn step_phase(step: &TurnStep) -> Phase {
    match step {
        TurnStep::Awaken => Phase::Awaken,
        TurnStep::Beginning => Phase::Beginning,
        TurnStep::Scoring => Phase::Beginning,
        TurnStep::Channel => Phase::Channel,
        TurnStep::Draw => Phase::Draw,
        TurnStep::Main => Phase::Main,
        TurnStep::Ending => Phase::Ending,
        TurnStep::Expiration => Phase::Ending,
        TurnStep::Handover => Phase::Ending,
    }
}

/// `[...progress.events, ...more]`.
fn appended(progress: &Progress, more: Vec<GameEvent>) -> Vec<GameEvent> {
    let mut events = progress.events.clone();
    events.extend(more);
    events
}

/// A phase begins once, even though several steps belong to it — R315.2's
/// Beginning Phase holds both the Beginning Step and the Scoring Step.
///
/// TypeScript: `engine/src/turn.ts:33` (`enterPhase`).
pub(crate) fn enter_phase(progress: &Progress, player: &PlayerId, phase: &Phase) -> Progress {
    if progress.state.turn.phase == *phase {
        return progress.clone();
    }
    let mut state = progress.state.clone();
    state.turn.phase = *phase;
    Progress { state, events: appended(progress, vec![GameEvent::PhaseBegan { player_id: *player, phase: *phase }]) }
}

/// R423.1.a.2 — every Stunned unit loses the status in the Expiration Step.
///
/// TypeScript: `engine/src/turn.ts:46` (`clearStuns`).
pub(crate) fn clear_stuns(state: &GameState) -> GameState {
    let mut next = state.clone();
    for permanent in next.permanents.values_mut() {
        // Brutalizer's "attached to me this turn" lapses with the turn too.
        permanent.stunned = None;
        permanent.attached_this_turn = None;
        permanent.damaged_this_turn = None;
        permanent.moves_this_turn = None;
    }
    next
}

/// R315.1 — the turn player readies every game object they control.
///
/// TypeScript: `engine/src/turn.ts:57` (`awaken`).
pub(crate) fn awaken(progress: &Progress, player: &PlayerId) -> Progress {
    let state = &progress.state;
    let player_state = seat_ref(state, player);
    let mut events: Vec<GameEvent> = Vec::new();

    let mut runes = state.runes.clone();
    for rune_id in &player_state.runes {
        if let Some(rune) = runes.get_mut(rune_id) {
            if rune.exhausted {
                rune.exhausted = false;
                events.push(GameEvent::ObjectReadied { player_id: *player, card_id: rune_id.clone() });
            }
        }
    }

    let mut permanents = state.permanents.clone();
    let awakening = RestrictedContext { actor: None, to: None, by_spell_or_ability: None, awaken: Some(true) };
    for permanent in permanents_controlled_by(state, player) {
        // Maduli the Gatekeeper — "I can't be readied", which R315.1's Awaken has
        // to honour too. Mageseeker Warden's narrower "spells and abilities can't
        // ready enemy units" does not bite here, and says so by carrying
        // `source: "effect"`. Firebrand Raider's "Units don't ready during the
        // Awaken Phase" bites here and nowhere else (`source: "awaken"`).
        if restricted(state, &permanent.card_id, &RestrictedAction::BeReadied, Some(&awakening)) {
            continue;
        }
        if permanent.exhausted {
            let mut readied = permanent.clone();
            readied.exhausted = false;
            permanents.insert(permanent.card_id.clone(), readied);
            events.push(GameEvent::ObjectReadied { player_id: *player, card_id: permanent.card_id.clone() });
        }
    }

    // R107.4.c — the Champion Legend is a Game Object too, so it readies here
    // along with everything else its controller has exhausted.
    let mut players = state.players.clone();
    let key: Str = player_key(player).into();
    if player_state.legend_exhausted == Some(true) {
        let mut seat = player_state.clone();
        seat.legend_exhausted = Some(false);
        players.insert(key.clone(), seat);
        if let Some(legend) = &player_state.legend {
            events.push(GameEvent::ObjectReadied { player_id: *player, card_id: legend.clone() });
        }
    }
    // R107.4.d.1 (2026-10-09) — a legend an effect added to the Legend Zone is
    // a game object its player controls like the other, and readies with it.
    let current_seat = players.get(&key).cloned().unwrap_or_else(|| player_state.clone());
    let added = current_seat.added_legends.clone().unwrap_or_default();
    if added.iter().any(|legend| legend.exhausted) {
        let mut seat = current_seat;
        seat.added_legends = Some(
            added
                .iter()
                .map(|legend| {
                    if legend.exhausted {
                        let mut readied = legend.clone();
                        readied.exhausted = false;
                        readied
                    } else {
                        legend.clone()
                    }
                })
                .collect(),
        );
        players.insert(key, seat);
        for legend in &added {
            if legend.exhausted {
                events.push(GameEvent::ObjectReadied { player_id: *player, card_id: legend.card_id.clone() });
            }
        }
    }

    let mut next = state.clone();
    next.runes = runes;
    next.permanents = permanents;
    next.players = players;
    Progress { state: next, events: appended(progress, events) }
}

/// R315.2.b — the turn player Holds every battlefield they control.
///
/// TypeScript: `engine/src/turn.ts:122` (`scoringStep`).
pub(crate) fn scoring_step(progress: &Progress, player: &PlayerId) -> Progress {
    let mut held = hold_controlled_battlefields(&progress.state, player);
    // Ashe, Focused — "When they hold, return it": the delayed abilities
    // watching this player, fired once they have held (R317.1.a's shape, with
    // the hold as its moment).
    if held.events.iter().any(|e| {
        matches!(e, GameEvent::BattlefieldScored { method: ScoreMethod::Hold, player_id, .. } if player_id == player)
    }) {
        held = fire_when_holds(&held, player);
    }
    let won = check_for_winner(&held.state);
    let mut events = progress.events.clone();
    events.extend(held.events);
    events.extend(won.events);
    Progress { state: won.state, events }
}

/// TypeScript: `engine/src/turn.ts:137` (`fireWhenHolds`).
pub(crate) fn fire_when_holds(progress: &Progress, holder: &PlayerId) -> Progress {
    let holder_key = player_key(holder);
    let is_due = |entry: &DelayedEffect| entry.at == DelayedTiming::WhenPlayerHolds && entry.targets.first().map(Str::as_str) == Some(holder_key);
    let due: Vec<DelayedEffect> = progress.state.delayed.iter().filter(|entry| is_due(entry)).cloned().collect();
    if due.is_empty() {
        return progress.clone();
    }
    let mut state = progress.state.clone();
    state.delayed.retain(|entry| !is_due(entry));
    let mut events: Vec<GameEvent> = Vec::new();
    for entry in &due {
        let parked = park(&execute(&state, &entry.effect, &plain_context(&entry.controller, &entry.source_id, entry.targets.clone())));
        state = parked.state;
        events.extend(parked.events);
    }
    Progress { state, events: appended(progress, events) }
}

/// R315.3 — the turn player channels 2 runes, or as many as remain.
///
/// R485.7 is the 1v1 First Turn Process: "the player going second channels an
/// extra Rune from their Rune Deck during their first Channel Phase of the
/// game" — their first Channel Phase being turn 2.
///
/// TypeScript: `engine/src/turn.ts:159` (`channelTwo`).
pub(crate) fn channel_two(progress: &Progress, player: &PlayerId, number: i64) -> Progress {
    let state = &progress.state;
    // R485.7, R486.7, R487.7 and R488.7 all say the same thing in their own
    // mode's words: the player going *last* channels the extra rune, on their
    // first Channel Phase — which is turn `turnOrder.length`, the turn their
    // first go around the queue reaches. In a Duel last is second and that turn
    // is 2, which is what R485.7 says in as many words.
    let last = state.turn_order.last();
    // Sandstone Chimera — "While I'm at a battlefield, players only channel 1
    // rune at the start of their Channel Phase."
    let limited = state.permanents.values().any(|permanent| {
        matches!(permanent.location, Location::Battlefield { .. })
            && state.cards.get(&permanent.card_id).is_some_and(|card| {
                card.abilities.iter().any(|ability| {
                    matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::ChannelOnlyOne { .. }))
                })
            })
    });
    let count = if limited {
        1
    } else if number == state.turn_order.len() as i64 && Some(player) == last {
        3
    } else {
        2
    };

    // R430.4.a — the Channel Phase's two, through the same action R430.4.b
    // gives to cards. Readied, per R430.2.a's default.
    let channelled = channel_runes(state, player, count, None);
    Progress { state: channelled.state, events: appended(progress, channelled.events) }
}

/// Endless Riches — "Skip your Draw Phase", printed on a permanent `player` controls.
///
/// TypeScript: `engine/src/turn.ts:189` (`skipsDrawPhase`).
pub(crate) fn skips_draw_phase(state: &GameState, player: &PlayerId) -> bool {
    state.permanents.values().any(|permanent| {
        state.cards.get(&permanent.card_id).is_some_and(|card| {
            card.abilities.iter().any(|ability| {
                matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::SkipDrawPhase { .. }))
            })
        })
            // R477.1.a — "your" is whoever controls it now: Akshan can take this gear.
            && controller_of(state, &permanent.card_id) == *player
    })
}

/// R315.4 — the turn player draws one.
///
/// R487.7 and R488.7 open with "The player going first does not draw a card
/// during their first Draw Phase of the game" — the free-for-all modes' answer
/// to going first being worth more with three or four players than with two.
/// R485.7's Duel has no such clause, so the flag rides on the mode rather than
/// on the seat.
///
/// TypeScript: `engine/src/turn.ts:209` (`drawOne`).
pub(crate) fn draw_one(progress: &Progress, player: &PlayerId, number: i64) -> Progress {
    let state = &progress.state;
    let skips = mode_by_id(&state.mode).first_player_skips_first_draw && number == 1 && state.turn_order.first() == Some(player);
    if skips {
        return Progress { state: state.clone(), events: appended(progress, vec![GameEvent::DrawSkipped { player_id: *player }]) };
    }

    let drawn = draw_cards(state, player, 1);
    Progress { state: drawn.state, events: appended(progress, drawn.events) }
}

/// R317.1.a — run everything scheduled for this moment, then drop it. Each
/// delayed effect fires once; its targets were frozen when it was scheduled.
///
/// TypeScript: `engine/src/turn.ts:234` (`fireDelayed`).
pub(crate) fn fire_delayed(progress: &Progress, at: &DelayedTiming, only: Option<&PlayerId>) -> Progress {
    let is_due = |entry: &DelayedEffect| entry.at == *at && only.is_none_or(|only| entry.controller == *only);
    let due: Vec<DelayedEffect> = progress.state.delayed.iter().filter(|entry| is_due(entry)).cloned().collect();
    if due.is_empty() {
        return progress.clone();
    }

    let mut state = progress.state.clone();
    state.delayed.retain(|entry| !is_due(entry));
    let mut events: Vec<GameEvent> = Vec::new();

    for entry in &due {
        let mut context = plain_context(&entry.controller, &entry.source_id, entry.targets.clone());
        context.event_location = entry.event_location.clone();
        let parked = park(&execute(&state, &entry.effect, &context));
        state = parked.state;
        events.extend(parked.events);
    }

    Progress { state, events: appended(progress, events) }
}

/// R316.3 and R317.2.e — every player's pool empties, not just the turn player's.
///
/// TypeScript: `engine/src/turn.ts:262` (`emptyAllPools`).
pub(crate) fn empty_all_pools(progress: &Progress) -> Progress {
    let state = &progress.state;
    let mut events: Vec<GameEvent> = Vec::new();
    let mut players = state.players.clone();

    for id in &state.turn_order {
        let seat = seat_ref(state, id);
        if !seat.rune_pool.buckets.is_empty() {
            let mut emptied = seat.clone();
            emptied.rune_pool = RunePool { buckets: Vec::new() };
            players.insert(player_key(id).into(), emptied);
            events.push(GameEvent::PoolEmptied { player_id: *id });
        }
    }

    let mut next = state.clone();
    next.players = players;
    Progress { state: next, events: appended(progress, events) }
}

/// R470 is per turn, so both players' scoring records reset as it starts.
///
/// TypeScript: `engine/src/turn.ts:323` (`openTurn`).
pub fn open_turn(state: &GameState, player: &PlayerId, number: i64) -> Progress {
    let mut next = state.clone();
    // The phase is left alone; the Awaken step sets it, so its phaseBegan
    // event still fires.
    next.turn.player = *player;
    next.turn.number = number;
    // A new record in turn order: a seat not in the turn order is dropped.
    let mut players: IndexMap<Str, PlayerState> = IndexMap::default();
    for id in &state.turn_order {
        let mut seat = seat_ref(state, id).clone();
        seat.scored_this_turn = Vec::new();
        seat.power_spent_this_turn = Some(0);
        seat.drawn_this_turn = Some(Vec::new());
        seat.spell_energy_peak_this_turn = Some(0);
        players.insert(player_key(id).into(), seat);
    }
    next.players = players.into();
    // R812.1.c's "on the same turn" — every player's list, since a card can
    // be finalized on someone else's turn with [Reaction] timing.
    next.played_this_turn = state.turn_order.iter().map(|id| (player_key(id).into(), Vec::new())).collect();
    // R383.3.e.1 — "each turn" counts reset with the turn.
    next.triggered_this_turn = IndexMap::default().into();
    // Astral Heron (erratad) — "the next card you play this turn": an
    // unspent discount ends with the turn.
    next.pending_discounts = Vec::new().into();
    next.last_combat_excess = None;
    Progress { state: next, events: vec![GameEvent::TurnBegan { player_id: *player, turn: number }] }
}

/// R314-317 in order. Each is one entry on the outstanding-task queue rather
/// than a line in a single function, because R335 only lets the game "proceed
/// to the next substep, step, phase, or turn" once there are no outstanding
/// tasks *and no pending chain items*. A trigger raised during one step
/// therefore has to resolve before the next step runs.
///
/// TypeScript: `engine/src/turn.ts:356` (`runTurnStep`).
pub fn run_turn_step(state: &GameState, player: &PlayerId, step: &TurnStep, number: i64) -> TurnStepOutcome {
    // Endless Riches — "Skip your Draw Phase." R443.1.a's own example: the
    // phase is replaced with nothing, so it is never entered and nothing that
    // watches it begin sees it.
    if *step == TurnStep::Draw && skips_draw_phase(state, player) {
        return TurnStepOutcome {
            state: state.clone(),
            events: vec![GameEvent::DrawSkipped { player_id: *player }],
            next: Some(NextStep { player: *player, step: TurnStep::Main, number }),
        };
    }

    let mut progress = Progress { state: state.clone(), events: Vec::new() };
    progress = enter_phase(&progress, player, &step_phase(step));

    let at = |next: TurnStep| -> Option<NextStep> { Some(NextStep { player: *player, step: next, number }) };
    let outcome = |progress: Progress, next: Option<NextStep>| TurnStepOutcome { state: progress.state, events: progress.events, next };

    match step {
        TurnStep::Awaken => outcome(awaken(&progress, player), at(TurnStep::Beginning)),

        // R315.2.a.1 — "at the start of Beginning Phase game effects take place".
        // [Temporary] triggers here (R816.1.c); R335 then holds the Scoring Step
        // until that trigger has resolved, which is what stops a Temporary unit
        // Holding a battlefield for a point on the way out.
        TurnStep::Beginning => outcome(progress, at(TurnStep::Scoring)),

        TurnStep::Scoring => outcome(scoring_step(&progress, player), at(TurnStep::Channel)),

        TurnStep::Channel => outcome(channel_two(&progress, player, number), at(TurnStep::Draw)),

        TurnStep::Draw => outcome(draw_one(&progress, player, number), at(TurnStep::Main)),

        // R316 — the Main Phase is where the turn player acts, so the queue stops.
        // Iascylla — "at the start of **your** next Main Phase".
        TurnStep::Main => outcome(fire_delayed(&empty_all_pools(&progress), &DelayedTiming::NextMainPhase, Some(player)), None),

        // R317.1 — the Ending Step, which runs before the Expiration Step.
        TurnStep::Ending => {
            // Runeblade Anvil — "Until your next Ending Phase, you may play that
            // card": the permission is gone as that phase begins, before anything
            // "at end of turn" takes place in it.
            let lasting: Vec<Modifier> =
                progress.state.modifiers.iter().filter(|modifier| modifier.until_ending_phase_of != Some(*player)).cloned().collect();
            if lasting.len() != progress.state.modifiers.len() {
                progress.state.modifiers = lasting.into();
            }
            outcome(fire_delayed(&progress, &DelayedTiming::EndOfTurn, None), at(TurnStep::Expiration))
        }

        TurnStep::Expiration => {
            // R317.2.b, then R317.2.c, then R317.2.e, in that order.
            progress.state = heal_all_units(&progress.state);
            // R423.1.a.2 — Stunned is lost "during step 3d", alongside the "this
            // turn" effects that expire there.
            progress.state = clear_stuns(&progress.state);
            let expired = expire_modifiers(&progress.state, &Duration::ThisTurn);
            // `expired !== progress.state`: `expireModifiers` returns its input
            // exactly when nothing expired, so compare what it filters.
            if expired.modifiers.len() != progress.state.modifiers.len()
                || expired.damage_replacements.len() != progress.state.damage_replacements.len()
            {
                let mut events = progress.events.clone();
                events.push(GameEvent::ModifiersExpired { duration: Duration::ThisTurn });
                progress = Progress { state: expired, events };
            }
            outcome(empty_all_pools(&progress), at(TurnStep::Handover))
        }

        // R317.3 — the next player with their turn queued becomes the Turn Player.
        TurnStep::Handover => {
            // R115.1.c — the turn queue loops, so the next turn belongs to the next
            // seat in turn order rather than to "the other player".
            // R734-738 — an Additional Turn queued "after this one" comes first,
            // and the Turn Order resumes where it was once they are all taken.
            let queued: Vec<PlayerId> = progress.state.extra_turns.clone().unwrap_or_default();
            let regular = match progress.state.resume_after_extra_turns {
                Some(resume) => resume,
                None => next_in_turn_order(&progress.state, player),
            };
            let next = queued.first().copied().unwrap_or(regular);
            let mut settled = progress.state.clone();
            settled.extra_turns = None;
            settled.resume_after_extra_turns = None;
            let handed = if !queued.is_empty() {
                settled.extra_turns = Some(queued[1..].to_vec());
                settled.resume_after_extra_turns = Some(regular);
                settled
            } else {
                settled
            };
            let opened = open_turn(&handed, &next, number + 1);
            TurnStepOutcome {
                state: opened.state,
                events: appended(&progress, opened.events),
                next: Some(NextStep { player: next, step: TurnStep::Awaken, number: number + 1 }),
            }
        }
    }
}
