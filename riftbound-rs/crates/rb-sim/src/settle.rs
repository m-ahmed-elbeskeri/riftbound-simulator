//! `sim/agents/settle.ts`.

use rb_data::{Action, ActionResult, GameState};
use rb_engine::actions::apply_action;

/// Let the dust settle on a move before judging it: resolve the chain and walk
/// through the showdown as if nobody else responds. Without this a spell is judged
/// while still on the chain (no effect yet) and every attack before combat happens.
pub fn settle(state: &GameState) -> GameState {
    let mut s = state.clone();
    for _ in 0..40 {
        if s.winner.is_some() || s.pending.is_some() {
            break;
        }
        let action = if let (false, Some(priority)) = (s.chain.is_empty(), s.priority) {
            Action::PassPriority { player_id: priority }
        } else if let Some(showdown) = &s.showdown {
            Action::PassFocus { player_id: showdown.focus }
        } else {
            break;
        };
        match apply_action(&s, &action) {
            ActionResult::Ok(ok) => s = ok.state,
            ActionResult::Rejected(_) => break,
        }
    }
    s
}
