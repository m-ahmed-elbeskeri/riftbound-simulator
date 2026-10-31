//! Port of `engine/src/scoring.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

use crate::hidden::{every_facedown, reveal_facedown};
use crate::modes_of_play::mode_by_id;
use crate::restrictions::cannot_score;
use crate::state::{opponents_of, player_key, seat_ref};

/// R194.3 — 8 by default. Modes of play and card effects can change it.
///
/// R483.3 — "The point total a player or team must reach to win", which every
/// mode defines for itself. Every sanctioned mode without teams says 8; R489's
/// Magma Chamber says 11, which is why this is asked of the game rather than
/// written down once.
///
/// TypeScript: `engine/src/scoring.ts:15` (`victoryScore`).
pub fn victory_score(state: &GameState) -> i64 {
    mode_by_id(&state.mode).victory_score + state.victory_score_bonus.unwrap_or(0) + board_victory_score_bonus(state)
}

/// Aspirant's Climb — "Increase the points needed to win the game by 1." A
/// battlefield's own static rule, so it holds while that battlefield is on the
/// board, whoever controls it (it names no "you", R190.6.b).
///
/// TypeScript: `engine/src/scoring.ts:24` (`boardVictoryScoreBonus`).
pub(crate) fn board_victory_score_bonus(state: &GameState) -> i64 {
    let mut bonus = 0;
    for battlefield_id in &state.battlefield_order {
        let Some(card) = state.cards.get(battlefield_id) else { continue };
        for ability in &card.abilities {
            if let Ability::Passive { modification, .. } = ability {
                if let Modification::VictoryScoreBonus { amount, .. } = &**modification {
                    bonus += amount;
                }
            }
        }
    }
    bonus
}

/// R468–471. A player scores at most once per battlefield per turn (R470).
///
/// R471.1.b adds a restriction that applies to Conquer only: within 1 point of
/// the Victory Score, conquering gains the final point only if that player has
/// scored *every* battlefield this turn — otherwise they draw instead. Points
/// from other sources, including Hold, are explicitly exempt (R471.1.a.1).
///
/// `uncontrolled`: conquered while it had no controller (Yone, Blademaster);
/// noted on the event.
///
/// TypeScript: `engine/src/scoring.ts:46` (`score`).
pub fn score(state: &GameState, player_id: &PlayerId, battlefield_id: &str, method: &ScoreMethod, uncontrolled: Option<True>) -> Progress {
    let mut state = state.clone();
    // Perched Grimwyrm — "a battlefield you conquered this turn". Conquering is
    // the control change, not the point (R470), so it is noted whether or not a
    // point follows. Cleared with the other per-turn tallies as a turn opens.
    if *method == ScoreMethod::Conquer {
        state.triggered_this_turn.insert(format!("conquered:{}:{}", player_key(player_id), battlefield_id).into(), 1);
    }
    let player = seat_ref(&state, player_id).clone();

    if player.scored_this_turn.iter().any(|id| id == battlefield_id) {
        return Progress { state, events: Vec::new() };
    }

    // Tianna Crownguard — "opponents can't score points"; Forgotten Monument —
    // "players can't score here until their third turn". R470's scoring is the
    // consequence of holding, so a forbidden score is a hold that pays nothing
    // rather than a hold that does not happen.
    if cannot_score(&state, player_id, battlefield_id) {
        return Progress { state, events: Vec::new() };
    }

    let mut scored_this_turn = player.scored_this_turn.clone();
    scored_this_turn.push(battlefield_id.into());
    let mut events: Vec<GameEvent> = vec![GameEvent::BattlefieldScored {
        player_id: *player_id,
        battlefield_id: battlefield_id.into(),
        method: *method,
        uncontrolled,
    }];

    let within_one_of_victory = player.points >= victory_score(&state) - 1;
    let scored_everything = state.battlefield_order.iter().all(|id| scored_this_turn.contains(id));

    // The final-point restriction: conquer can't close out the game unless you
    // hold the whole board this turn.
    // Otterpus — "If a player would score 1 point from conquering or holding
    // during their first or second turn, they draw 1 instead." The same
    // replacement of the point by a draw, for a different reason: the
    // battlefield is still scored (R470), only the point becomes a card.
    //
    // `None` is `Infinity` (not the scoring player's turn). Floor division
    // (port/DETERMINISM.md, section 7): `indexOf` of a seat not in the turn
    // order is -1, as in TypeScript.
    let own_turn: Option<i64> = if state.turn.player == *player_id {
        let seat = state.turn_order.iter().position(|id| id == player_id).map_or(-1, |at| at as i64);
        Some((state.turn.number - 1 - seat).div_euclid(state.turn_order.len() as i64) + 1)
    } else {
        None
    };
    let early_draw = state.permanents.values().any(|permanent| {
        state.cards.get(&permanent.card_id).is_some_and(|card| {
            card.abilities.iter().any(|ability| match ability {
                Ability::Passive { modification, .. } => match &**modification {
                    Modification::EarlyScoreDraws { through_turn, .. } => own_turn.is_some_and(|own| own <= *through_turn),
                    _ => false,
                },
                _ => false,
            })
        })
    });
    if early_draw || (*method == ScoreMethod::Conquer && within_one_of_victory && !scored_everything) {
        let mut seat = player.clone();
        seat.scored_this_turn = scored_this_turn;
        if let Some(drawn_id) = player.main_deck.first().cloned() {
            events.push(GameEvent::CardDrawn { player_id: *player_id, card_id: drawn_id.clone() });
            seat.main_deck = player.main_deck[1..].to_vec().into();
            seat.hand.push(drawn_id);
        }
        state.players.insert(player_key(player_id).into(), seat);
        return Progress { state, events };
    }

    events.push(GameEvent::PointGained { player_id: *player_id, points: player.points + 1 });

    // Needlessly Large Yordle — "for each point you scored from holding this turn".
    let tally = format!("holdPoints:{}", player_key(player_id));
    let mut seat = player.clone();
    seat.points = player.points + 1;
    seat.scored_this_turn = scored_this_turn;
    state.players.insert(player_key(player_id).into(), seat);
    if *method == ScoreMethod::Hold {
        let count = state.triggered_this_turn.get(tally.as_str()).copied().unwrap_or(0) + 1;
        state.triggered_this_turn.insert(tally.into(), count);
    }
    Progress { state, events }
}

/// R194.2 / R323.1 — checked during a cleanup: at or past the Victory Score, and
/// strictly ahead of every opponent.
///
/// TypeScript: `engine/src/scoring.ts:150` (`checkForWinner`).
pub fn check_for_winner(state: &GameState) -> Progress {
    if state.winner.is_some() {
        return Progress { state: state.clone(), events: Vec::new() };
    }

    for player_id in &state.turn_order {
        let points = seat_ref(state, player_id).points;
        // R194.2 — "more points than any other player". With one opponent that is
        // a comparison; with three it is a maximum, and a tie at the top wins for
        // nobody. `None` is `Math.max()` of nothing, `-Infinity`.
        let best: Option<i64> = opponents_of(state, player_id).iter().map(|id| seat_ref(state, id).points).max();

        if points >= victory_score(state) && best.is_none_or(|best| points > best) {
            let shown = reveal_every_facedown(state);
            // R194.2 — setting the winner is the whole of this. Stopping the
            // game is `runTasks` and `awaitDecisions`' business: clearing state
            // here looked like a fix and was not one, because the triggers the
            // winning score itself raised are collected *after* this returns and
            // put a decision straight back.
            //
            // R421.4's other clause is the exception — "or if the game ends, its
            // owner reveals it to all players" — so what is still hidden comes up
            // here, where the game ending is known.
            let mut next = shown.state;
            next.winner = Some(*player_id);
            let mut events = vec![GameEvent::GameWon { player_id: *player_id, points }];
            events.extend(shown.events);
            return Progress { state: next, events };
        }
    }

    Progress { state: state.clone(), events: Vec::new() }
}

/// R315.2.b — the turn player Holds every battlefield they control.
///
/// TypeScript: `engine/src/scoring.ts:186` (`holdControlledBattlefields`).
pub fn hold_controlled_battlefields(state: &GameState, player_id: &PlayerId) -> Progress {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();

    for battlefield_id in &state.battlefield_order {
        if current.battlefields.get(battlefield_id).and_then(|battlefield| battlefield.controller) != Some(*player_id) {
            continue;
        }
        let held = score(&current, player_id, battlefield_id, &ScoreMethod::Hold, None);
        current = held.state;
        events.extend(held.events);
    }

    Progress { state: current, events }
}

/// R421.4's second clause — "or if the game ends, its owner reveals it to all
/// players". The one moment Noxus Saboteur's "can't be revealed here" has a
/// visible effect in the current pool: every other reveal it could stop is of
/// a card already on its way to a public zone.
///
/// TypeScript: `engine/src/scoring.ts:209` (`revealEveryFacedown`).
pub(crate) fn reveal_every_facedown(state: &GameState) -> Progress {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();

    for entry in every_facedown(state) {
        let shown = reveal_facedown(&current, &entry.card_id, &entry.battlefield_id, &entry.controller);
        current = shown.state;
        events.extend(shown.events);
    }

    Progress { state: current, events }
}
