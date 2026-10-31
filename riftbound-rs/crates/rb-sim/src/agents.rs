//! Agents: `sim/agents/index.ts`. Only the random agent so far; greedy needs
//! the value model and the rest search (plan B).

use rb_core::Rng;
use rb_data::{GameState, PlayerId};

use crate::moves::{Move, MoveKind};

/// Chooses among `legalMoves`, by index. Agents draw from the one RNG a game
/// has, shared by both seats and consumed in decision order (`port/RNG.md`
/// section 5).
pub trait Agent {
    fn name(&self) -> &str;
    fn choose(&mut self, state: &GameState, me: PlayerId, moves: &[Move], r: &mut Rng) -> usize;
}

/// Uniform over moves, except that ending the turn or passing is only taken
/// when it comes up by chance against everything else: otherwise a random
/// player ends its turn every other action and no game develops.
#[derive(Debug, Clone, Copy, Default)]
pub struct RandomAgent;

impl Agent for RandomAgent {
    fn name(&self) -> &str {
        "random"
    }

    fn choose(&mut self, _state: &GameState, _me: PlayerId, moves: &[Move], r: &mut Rng) -> usize {
        let active: Vec<usize> = moves
            .iter()
            .enumerate()
            .filter(|(_, m)| !matches!(m.kind, MoveKind::Pass | MoveKind::Focus | MoveKind::EndTurn))
            .map(|(i, _)| i)
            .collect();
        // With no active move the `&&` stops before the 0.8 test: one draw, not two.
        if !active.is_empty() && r.next_f64() < 0.8 {
            return active[r.below(active.len())];
        }
        r.below(moves.len())
    }
}
