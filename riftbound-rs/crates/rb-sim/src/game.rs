//! The game loop: `runGame` in `sim/game.ts`, as `recordTrace` in
//! `sim/referee/trace.ts` writes it down. [`Game`] holds one game between
//! decisions, so a caller can either run it to the end with agents
//! ([`Game::play`]) or answer each decision itself (`rb-py`'s vectorised
//! environment).

use std::panic::{catch_unwind, AssertUnwindSafe};

use rb_core::{mix, Rng};
use rb_data::{GameEvent, GameState, PlayerId};

use crate::agents::Agent;
use crate::deck::DeckSpec;
use crate::moves::{legal_moves, who_acts, Move};
use crate::pool::Pool;
use crate::setup::deal;

/// The agents' RNG salt: `rng(mix(seed, 0xa11ce))`.
pub const AGENT_SALT: i64 = 0xa11ce;

/// The decision cap `runGame` and the recorder share.
pub const MAX_STEPS: usize = 4000;

/// Who decides now and what they may do.
#[derive(Debug, Clone)]
pub struct Decision {
    pub actor: PlayerId,
    pub moves: Vec<Move>,
}

/// `decisionAt`: `whoActs`, and if that player has no move, the first player in
/// turn order who has one. `None` once the game is over.
pub fn decision_at(state: &GameState) -> Option<Decision> {
    if state.winner.is_some() {
        return None;
    }
    let mut actor = who_acts(state);
    let mut moves = legal_moves(state, actor);
    if moves.is_empty() {
        for &p in state.turn_order.iter() {
            moves = legal_moves(state, p);
            if !moves.is_empty() {
                actor = p;
                break;
            }
        }
    }
    Some(Decision { actor, moves })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndReason {
    Winner,
    MaxSteps,
    NoMoves,
    Error,
}

impl EndReason {
    pub fn as_str(self) -> &'static str {
        match self {
            EndReason::Winner => "winner",
            EndReason::MaxSteps => "maxSteps",
            EndReason::NoMoves => "noMoves",
            EndReason::Error => "error",
        }
    }
}

#[derive(Debug, Clone)]
pub struct GameEnd {
    pub reason: EndReason,
    /// What the engine threw, when `reason` is `Error`.
    pub error: Option<String>,
}

/// The text of a panic, the Rust form of a TypeScript `throw`.
pub fn panic_text(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "(non-string panic)".to_owned()
    }
}

/// One game, waiting on a decision or over.
#[derive(Debug, Clone)]
pub struct Game {
    pub state: GameState,
    /// The decision the game is waiting on: `None` once it is over.
    pub decision: Option<Decision>,
    /// Decisions taken so far.
    pub steps: usize,
    pub max_steps: usize,
    pub end: Option<GameEnd>,
    /// What the last decision's final action reported (`Move.events`), until a reader takes it (`rb_sim::obs`).
    pub last_events: Vec<GameEvent>,
}

impl Game {
    /// A game from a dealt state, at its first decision. A deal that fails is
    /// the caller's to report (`setup: ...`), as it is in `runGame`.
    pub fn new(state: GameState, max_steps: usize) -> Game {
        let mut game = Game { state, decision: None, steps: 0, max_steps, end: None, last_events: Vec::new() };
        game.reach_decision();
        game
    }

    /// `startGame(duelSetup(a, b, seed, picks))` and the first decision.
    pub fn deal(pool: &Pool, a: &DeckSpec, b: &DeckSpec, seed: i64, picks: [Option<&str>; 2]) -> Result<Game, String> {
        Ok(Game::new(deal(pool, a, b, seed, picks)?, MAX_STEPS))
    }

    /// The agents' generator for a game of this seed.
    pub fn agent_rng(seed: i64) -> Rng {
        Rng::new(i64::from(mix(seed, &[AGENT_SALT])))
    }

    pub fn is_over(&self) -> bool {
        self.end.is_some()
    }

    fn fail(&mut self, payload: &(dyn std::any::Any + Send)) {
        self.decision = None;
        self.end = Some(GameEnd { reason: EndReason::Error, error: Some(panic_text(payload)) });
    }

    /// Generate the next decision, or say why there is none.
    fn reach_decision(&mut self) {
        let state = &self.state;
        match catch_unwind(AssertUnwindSafe(|| decision_at(state))) {
            Err(payload) => self.fail(&*payload),
            Ok(decision) => {
                self.decision = decision;
                if self.state.winner.is_some() {
                    self.end = Some(GameEnd { reason: EndReason::Winner, error: None });
                } else if self.steps >= self.max_steps {
                    self.decision = None;
                    self.end = Some(GameEnd { reason: EndReason::MaxSteps, error: None });
                } else if self.decision.as_ref().is_none_or(|d| d.moves.is_empty()) {
                    self.decision = None;
                    self.end = Some(GameEnd { reason: EndReason::NoMoves, error: None });
                }
            }
        }
    }

    /// Take move `pick` of the current decision and reach the next one. An index
    /// past the end takes the first move (`moves[i] ?? moves[0]`). A throw from
    /// the engine ends the game with reason `Error`.
    pub fn apply(&mut self, pick: usize) {
        self.apply_observing(pick, |_, _| {});
    }

    /// As [`apply`](Self::apply), telling `observe` the state the move reached and
    /// the events of its last action (`RevealTracker` in `bo3.rs`). Not called when
    /// the engine throws.
    pub fn apply_observing(&mut self, pick: usize, mut observe: impl FnMut(&GameState, &[GameEvent])) {
        let Some(decision) = self.decision.take() else { return };
        let mut moves = decision.moves;
        let chosen = if pick < moves.len() { moves.swap_remove(pick) } else { moves.swap_remove(0) };
        let state = &self.state;
        match catch_unwind(AssertUnwindSafe(|| chosen.into_outcome(state))) {
            Err(payload) => self.fail(&*payload),
            Ok(outcome) => {
                self.state = outcome.state;
                observe(&self.state, &outcome.events);
                self.last_events = outcome.events;
                self.steps += 1;
                self.reach_decision();
            }
        }
    }

    /// Ask the agent of the seat that must decide, without taking the move.
    pub fn choose(&self, agents: &mut [&mut dyn Agent; 2], r: &mut Rng) -> Option<usize> {
        let decision = self.decision.as_ref()?;
        let seat = usize::from(decision.actor != PlayerId::P1);
        let chosen = agents[seat].choose(&self.state, decision.actor, &decision.moves, r);
        Some(if chosen < decision.moves.len() { chosen } else { 0 })
    }

    /// Play to the end with these agents, one per seat.
    pub fn play(&mut self, agents: &mut [&mut dyn Agent; 2], r: &mut Rng) {
        while self.step(agents, r).is_some() {}
    }

    /// One decision with these agents: the pick, or `None` once the game is over. A
    /// throw from an agent's look-ahead ends the game like one from the engine, as
    /// the `try` around `runGame`'s whole loop does.
    pub fn step(&mut self, agents: &mut [&mut dyn Agent; 2], r: &mut Rng) -> Option<usize> {
        match catch_unwind(AssertUnwindSafe(|| self.choose(agents, r))) {
            Err(payload) => {
                self.fail(&*payload);
                None
            }
            Ok(pick) => {
                self.apply(pick?);
                pick
            }
        }
    }

    /// The final state's points in turn order.
    pub fn points(&self) -> Vec<i64> {
        self.state.turn_order.iter().map(|p| self.state.players.get(rb_engine::state::player_key(p)).map_or(0, |x| x.points)).collect()
    }
}
