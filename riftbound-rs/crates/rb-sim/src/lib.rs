//! The simulator layer in Rust (plan/PLAN.md A8): what `sim/` does around the
//! engine, so whole games can be dealt and played without TypeScript.
//! `port/SIM.md` says what exists and how it is checked.
//!
//! The TypeScript is the oracle here as in `rb-engine` (`port/BRIEF.md`): same
//! draws from the same generators in the same order, same move list in the same
//! order, because a seeded agent indexes into it.

pub mod agents;
pub mod bc_expert;
pub mod bc_log;
pub mod bo3;
pub mod build_space;
pub mod deals;
pub mod deck;
pub mod deck_pool;
pub mod entities;
pub mod entitynet;
pub mod features;
pub mod game;
pub mod jsmath;
mod labels;
pub mod moves;
pub mod nn;
pub mod obs;
pub mod policy;
pub mod pool;
pub mod search;
pub mod settle;
pub mod setup;
pub mod value;

pub use agents::{make_agent, Agent, GreedyAgent, GumbelAgent, PolicyAgent, RandomAgent};
pub use deck::{crossover, deck_key, diff_decks, instantiate, mutate, random_deck, sideboard_errors, sideboarded, validate_spec, DeckSpec, Mutation};
pub use game::{decision_at, Decision, EndReason, Game, GameEnd, AGENT_SALT, MAX_STEPS};
pub use labels::copy_number;
pub use moves::{base_id, legal_moves, legal_moves_with_next, who_acts, Move, MoveKind, Outcome};
pub use pool::Pool;
pub use setup::{deal, duel_setup};

/// Run `f` on a thread with a big stack: the engine recurses as the TypeScript
/// does. 256 MB is reserved, not committed.
pub fn on_big_stack<T: Send>(f: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|scope| {
        let worker = std::thread::Builder::new().stack_size(BIG_STACK).spawn_scoped(scope, f).expect("the worker thread starts");
        match worker.join() {
            Ok(value) => value,
            Err(panic) => std::panic::resume_unwind(panic),
        }
    })
}

pub const BIG_STACK: usize = 256 * 1024 * 1024;
