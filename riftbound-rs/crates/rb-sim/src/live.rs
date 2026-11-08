//! A game someone else plays, followed here move by move from its engine actions, so a
//! network can be asked for a move in it, alone or with play-time search (the viewer's
//! `net:` and `net+search:` bots: `rb-py`'s `LiveGame`, `python/rift/netplay.py`). The
//! viewer's TypeScript engine is the oracle: it deals the game and applies every move, and
//! hands each move's engine actions over, which this applies too.
//!
//! **The memory is a `VecEnv` slot's**: the same `ObsMemory`, recorded once per decision.
//! One difference in what a decision is: a person may tap or recycle a rune as a move of its
//! own (`runeMoves` in `sim/moves.ts`), which a bot's move list never offers, because there
//! the rune payments ride in front of the move they pay for. Such moves are applied at once
//! and recorded with the move that follows, as one decision, so the memory counts decisions
//! as it did in training.
//!
//! **A search here is B6's** (`crate::search`), given what a `VecEnv` slot gives it: the
//! state, the deciding seat, its moves and this memory. Its first step throws away what that
//! seat cannot see (`search::skeleton`). The seed of a decision's worlds comes from the
//! caller's seed and the number of moves applied, both public, and never from the deal's seed,
//! which fixes both decks' order. `tests/search_live.rs` checks that nothing hidden reaches it.

use std::panic::{catch_unwind, AssertUnwindSafe};

use rb_core::mix;
use rb_data::{Action, ActionResult, GameEvent, GameState, PlayerId};
use rb_engine::actions::apply_action;
use rb_engine::state::player_key;

use crate::game::{decision_at, panic_text, Decision};
use crate::obs::{ObsCards, ObsMemory};
use crate::search::SearchInput;
use crate::{DeckSpec, Pool};

/// Salt for the seed of a live decision's search.
pub const LIVE_SEARCH_SALT: i64 = 0x1173;

/// A rune tapped or recycled by itself: an ability of a rune and nothing else.
pub fn rune_only(state: &GameState, actions: &[Action]) -> bool {
    !actions.is_empty() && actions.iter().all(|a| matches!(a, Action::ActivateAbility { source_id, .. } if state.runes.contains_key(source_id)))
}

/// One game, moved by the actions it is sent. Call on a big stack (`crate::on_big_stack`).
#[derive(Clone)]
pub struct LiveGame {
    state: GameState,
    memory: ObsMemory,
    /// Rune moves applied but not yet recorded: the state before the first of them, and the
    /// events of the last.
    held: Option<(GameState, Vec<GameEvent>)>,
    /// Who decides now and what they may do, made when first asked for.
    decision: Option<Decision>,
    steps: usize,
}

impl LiveGame {
    /// Dealt as the viewer deals it: p1's list, p2's, the seed and each seat's battlefield.
    pub fn deal(pool: &Pool, a: &DeckSpec, b: &DeckSpec, seed: i64, picks: [Option<&str>; 2]) -> Result<LiveGame, String> {
        Ok(LiveGame::from_state(crate::deal(pool, a, b, seed, picks)?))
    }

    /// A game from the state its first move is made in.
    pub fn from_state(state: GameState) -> LiveGame {
        let memory = ObsMemory::new(ObsCards::standard(), &state);
        LiveGame { state, memory, held: None, decision: None, steps: 0 }
    }

    pub fn state(&self) -> &GameState {
        &self.state
    }

    /// Moves applied so far, rune moves included.
    pub fn steps(&self) -> usize {
        self.steps
    }

    /// Who decides now and what they may do; `None` once nobody can. An engine throw is an error.
    pub fn decision(&mut self) -> Result<Option<&Decision>, String> {
        if self.decision.is_none() && self.state.winner.is_none() {
            let state = &self.state;
            self.decision = catch_unwind(AssertUnwindSafe(|| decision_at(state))).map_err(|p| format!("legal moves: {}", panic_text(&*p)))?;
        }
        Ok(self.decision.as_ref().filter(|d| !d.moves.is_empty()))
    }

    /// Apply one move: its engine actions in order, as the viewer applied them. An action the
    /// engine refuses, or a throw, is an error and leaves the game as it was.
    pub fn apply(&mut self, actions: &[Action]) -> Result<(), String> {
        if actions.is_empty() {
            return Err("a move has at least one action".to_owned());
        }
        let before = &self.state;
        let reached = catch_unwind(AssertUnwindSafe(|| {
            let mut state = before.clone();
            let mut events = Vec::new();
            for (at, action) in actions.iter().enumerate() {
                match apply_action(&state, action) {
                    ActionResult::Ok(ok) => {
                        state = ok.state;
                        events = ok.events;
                    }
                    ActionResult::Rejected(r) => return Err(format!("action {at} refused: {:?}: {}", r.reason, serde_json::to_string(action).expect("an action serializes"))),
                }
            }
            Ok((state, events))
        }))
        .map_err(|p| format!("the engine threw: {}", panic_text(&*p)))
        .and_then(|r| r);
        let (state, events) = reached?;
        let runes = rune_only(&self.state, actions);
        let prev = std::mem::replace(&mut self.state, state);
        self.decision = None;
        self.steps += 1;
        // Rune moves wait for the move they pay for (the module's top).
        let first = match self.held.take() {
            Some((first, _)) => first,
            None => prev,
        };
        if runes && self.state.winner.is_none() {
            self.held = Some((first, events));
        } else {
            self.memory.record(ObsCards::standard(), &first, &events, &self.state);
        }
        Ok(())
    }

    /// Record the rune moves held back, as a decision of their own: before a decision is
    /// read, so it reads them.
    pub fn flush(&mut self) {
        if let Some((prev, events)) = self.held.take() {
            self.memory.record(ObsCards::standard(), &prev, &events, &self.state);
        }
    }

    /// The state and the memory a decision reads now, the held rune moves recorded.
    pub fn view(&mut self) -> (&GameState, &ObsMemory) {
        self.flush();
        (&self.state, &self.memory)
    }

    /// The decision now, checked against `seat` if given, with the memory it reads.
    pub fn deciding(&mut self, seat: Option<PlayerId>) -> Result<(Decision, &ObsMemory), String> {
        self.flush();
        let decision = self.decision()?.cloned().ok_or_else(|| "nobody decides: the game is over".to_owned())?;
        if let Some(want) = seat {
            if want != decision.actor {
                return Err(format!("{} decides, not {}", player_key(&decision.actor), player_key(&want)));
            }
        }
        Ok((decision, &self.memory))
    }

    /// The decision now as the search's input, for the seat that makes it: `seat`, if given,
    /// must be who decides. Its worlds' seed comes from `seed` and the moves applied.
    pub fn search_input(&mut self, seat: Option<PlayerId>, seed: i64) -> Result<SearchInput, String> {
        let steps = self.steps as i64;
        let (decision, memory) = self.deciding(seat)?;
        let memory = memory.clone();
        Ok(SearchInput { state: self.state.clone(), me: decision.actor, moves: decision.moves, memory, seed: i64::from(mix(seed, &[LIVE_SEARCH_SALT, steps])) })
    }
}
