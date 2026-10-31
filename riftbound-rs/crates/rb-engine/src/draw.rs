//! Port of `engine/src/draw.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

use crate::abilities::execute;
use crate::combat::plain_context;
use crate::state::{player_key, seat_ref};

/// R431 — Burn Out. Not a loss: a player who must draw from an empty Main Deck
/// recycles their trash into it, an opponent gains a point (R431.2.c), and the
/// draw then completes (R431.2.d).
///
/// R431.2.b says the recycled trash "must be randomized". Deck order is taken as
/// given throughout this engine so games stay reproducible, so the trash is
/// appended in order; a caller wanting randomness shuffles.
///
/// TypeScript: `engine/src/draw.ts:18` (`burnOut`).
pub(crate) fn burn_out(state: &GameState, player_id: &PlayerId, again: bool) -> Progress {
    let player = seat_ref(state, player_id);
    // R431.2.b — the recycle happens whoever ends up with the point.
    let mut seat = player.clone();
    seat.main_deck.extend(player.trash.iter().cloned());
    seat.trash = Vec::new();
    let mut recycled = state.clone();
    recycled.players.insert(player_key(player_id).to_owned(), seat);
    let burned = GameEvent::BurnedOut { player_id: *player_id };

    // R431.2.c — "Chooses an opponent to gain 1 point." A Duel offers one
    // answer, so it resolves here rather than stopping the game to ask it.
    // The effect names no card. `PlayerId` is structurally a `CardId`, and
    // this is only ever read back as "whose burn out is this".
    let context = plain_context(player_id, player_key(player_id), Vec::new());
    // R432.3.b — an earlier Burn Out of this same instruction came first (`again`).
    let outcome = execute(&recycled, &Effect::BurnOutPoint { unpreventable: again.then_some(True) }, &context);
    let Some(pause) = outcome.pause else {
        let mut events = vec![burned];
        events.extend(outcome.events);
        return Progress { state: outcome.state, events };
    };

    // More than one opponent, so the choice is real and the queue has to ask
    // it. **Deviation from R431.2's sequence:** the remainder of the draw
    // (R431.2.d) finishes before the question is answered, because a draw is
    // not a task and cannot suspend mid-loop. Written up in the survey.
    let asking = Task::ResumeEffect { effect: pause.resume, context: pause.context, decision: pause.decision, answer: None };
    let mut next = outcome.state;
    next.tasks.insert(0, asking);
    let mut events = vec![burned];
    events.extend(outcome.events);
    Progress { state: next, events }
}

/// Draw `count` cards, burning out (R431.1.a) whenever the deck runs dry
/// mid-draw rather than silently drawing fewer.
///
/// TypeScript: `engine/src/draw.ts:68` (`drawCards`).
pub fn draw_cards(state: &GameState, player_id: &PlayerId, count: i64) -> Progress {
    let mut current = state.clone();
    let mut events: Vec<GameEvent> = Vec::new();
    let mut again = false;

    let mut i = 0;
    while i < count {
        if seat_ref(&current, player_id).main_deck.is_empty() {
            let burned = burn_out(&current, player_id, again);
            again = true;
            current = burned.state;
            events.extend(burned.events);
            // R431.2.d completes the draw afterwards — but only if the recycled
            // trash gave them anything to draw.
            if seat_ref(&current, player_id).main_deck.is_empty() {
                break;
            }
        }

        let player = seat_ref(&current, player_id);
        let Some(drawn_id) = player.main_deck.first().cloned() else { break };
        let mut seat = player.clone();
        seat.main_deck.remove(0);
        seat.hand.push(drawn_id.clone());
        current.players.insert(player_key(player_id).to_owned(), seat);
        events.push(GameEvent::CardDrawn { player_id: *player_id, card_id: drawn_id });
        i += 1;
    }

    Progress { state: current, events }
}
