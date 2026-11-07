//! `LiveGame`: one game that someone else plays, followed here action by action, so
//! a network can be asked for a move in it (the viewer's `net:` bot,
//! `python/rift/netplay.py`). The viewer's TypeScript engine is the oracle: it deals
//! the game, applies every move, and hands each move's engine actions over, which
//! this applies too and answers with the state hash (`port/REFEREE.md`) for the
//! viewer to compare with its own.
//!
//! The observation is a `VecEnv` slot's: the same `ObsMemory`, recorded once per
//! decision, and the same `encode_with`. One difference in what a decision is: a
//! person may tap or recycle a rune as a move of its own (`runeMoves` in
//! `sim/moves.ts`), which a bot's move list never offers, because there the rune
//! payments ride in front of the move they pay for. Such moves are applied at once
//! and recorded with the move that follows, as one decision, so the memory counts
//! decisions as it did in training.
//!
//! `battlefield_question` is a single game's battlefield decision, as `MatchEnv` asks
//! it before the game, for a network to present one.

use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_data::{Action, ActionResult, GameEvent, GameState, PlayerId};
use rb_engine::actions::apply_action;
use rb_engine::state::player_key;
use rb_sim::bo3::{Asked, Episode, EpisodeKind, Side};
use rb_sim::game::panic_text;
use rb_sim::obs::matched::encode_episode;
use rb_sim::obs::{ObsCards, ObsMemory};
use rb_sim::{decision_at, on_big_stack, Decision, Pool, MAX_STEPS};

use crate::obs::{zeros, ObsBuffers};
use crate::resolve_deck;

fn seat_of(text: &str) -> PyResult<PlayerId> {
    match text {
        "p1" => Ok(PlayerId::P1),
        "p2" => Ok(PlayerId::P2),
        other => Err(PyValueError::new_err(format!("no seat '{other}': p1 or p2"))),
    }
}

fn hash_of(state: &GameState) -> PyResult<String> {
    rb_diff::summary::state_hash(state).map_err(|e| PyValueError::new_err(format!("no state hash: {}", e.0)))
}

/// A rune tapped or recycled by itself: an ability of a rune and nothing else.
fn rune_only(state: &GameState, actions: &[Action]) -> bool {
    !actions.is_empty() && actions.iter().all(|a| matches!(a, Action::ActivateAbility { source_id, .. } if state.runes.contains_key(source_id)))
}

/// One game, dealt as the viewer deals it and moved by the actions it is sent.
///
/// `deck_a`, `deck_b`: seat p1's and p2's lists, an alias or a deck's JSON text, as the
/// viewer holds them (its key order is the deal's: `port/RNG.md`). `picks`: each seat's
/// battlefield, or None for the random one (R485.5). `after`: fill the after-state
/// tables, for a network that reads them.
#[pyclass]
pub struct LiveGame {
    state: GameState,
    memory: ObsMemory,
    /// Rune moves applied but not yet recorded: the state before the first of them,
    /// and the events of the last.
    held: Option<(GameState, Vec<GameEvent>)>,
    /// Who decides now and what they may do, made when first asked for.
    decision: Option<Decision>,
    steps: usize,
    after: bool,
    buffers: Option<ObsBuffers>,
}

impl LiveGame {
    fn decision(&mut self) -> PyResult<Option<&Decision>> {
        if self.decision.is_none() && self.state.winner.is_none() {
            let state = &self.state;
            let made = on_big_stack(|| std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| decision_at(state))).map_err(|p| panic_text(&*p)));
            self.decision = made.map_err(|e| PyValueError::new_err(format!("legal moves: {e}")))?;
        }
        Ok(self.decision.as_ref().filter(|d| !d.moves.is_empty()))
    }

    /// Record the rune moves held back, as a decision of their own.
    fn flush(&mut self) {
        if let Some((prev, events)) = self.held.take() {
            self.memory.record(ObsCards::standard(), &prev, &events, &self.state);
        }
    }
}

#[pymethods]
impl LiveGame {
    #[new]
    #[pyo3(signature = (deck_a, deck_b, seed, picks=(None, None), after=false))]
    fn new(deck_a: &str, deck_b: &str, seed: i64, picks: (Option<String>, Option<String>), after: bool) -> PyResult<Self> {
        let a = resolve_deck(deck_a)?;
        let b = resolve_deck(deck_b)?;
        let state = on_big_stack(|| rb_sim::deal(Pool::standard(), &a, &b, seed, [picks.0.as_deref(), picks.1.as_deref()])).map_err(PyValueError::new_err)?;
        let memory = ObsMemory::new(ObsCards::standard(), &state);
        Ok(LiveGame { state, memory, held: None, decision: None, steps: 0, after, buffers: None })
    }

    /// The state hash, `stateHash` in `engine/referee/summary.ts`.
    fn hash(&self) -> PyResult<String> {
        hash_of(&self.state)
    }

    /// Apply one move: its engine actions as JSON text, a list in order, as the viewer
    /// applied them. Returns the state hash after the last. An action the engine refuses,
    /// or a throw, is an error and leaves the game as it was.
    fn apply(&mut self, actions: &str) -> PyResult<String> {
        let actions: Vec<Action> = serde_json::from_str(actions).map_err(|e| PyValueError::new_err(format!("actions: {e}")))?;
        if actions.is_empty() {
            return Err(PyValueError::new_err("a move has at least one action"));
        }
        let before = &self.state;
        let reached = on_big_stack(|| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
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
            .and_then(|r| r)
        });
        let (state, events) = reached.map_err(PyValueError::new_err)?;
        let runes = rune_only(&self.state, &actions);
        let prev = std::mem::replace(&mut self.state, state);
        self.decision = None;
        self.steps += 1;
        // Rune moves wait for the move they pay for (the module's first paragraph).
        let first = match self.held.take() {
            Some((first, _)) => first,
            None => prev,
        };
        if runes && self.state.winner.is_none() {
            self.held = Some((first, events));
        } else {
            self.memory.record(ObsCards::standard(), &first, &events, &self.state);
        }
        hash_of(&self.state)
    }

    /// Moves applied so far, rune moves included.
    #[getter]
    fn steps(&self) -> usize {
        self.steps
    }

    /// `"p1"` or `"p2"` once the game is won, else None.
    #[getter]
    fn winner(&self) -> Option<&'static str> {
        self.state.winner.as_ref().map(|p| player_key(p))
    }

    /// Who decides now, `decisionAt`: `"p1"`, `"p2"`, or None when nobody can.
    fn actor(&mut self) -> PyResult<Option<&'static str>> {
        Ok(self.decision()?.map(|d| player_key(&d.actor)))
    }

    /// The decision's moves, in `legalMoves` order, as `VecEnv.moves`, with `actions` as
    /// canonical JSON (`port/REFEREE.md`), which the viewer matches its own moves by.
    #[pyo3(signature = (labels=false))]
    fn moves<'py>(&mut self, py: Python<'py>, labels: bool) -> PyResult<Bound<'py, PyList>> {
        let out = PyList::empty(py);
        let Some(decision) = self.decision()?.cloned() else { return Ok(out) };
        for m in &decision.moves {
            let d = PyDict::new(py);
            d.set_item("kind", m.kind.as_str())?;
            d.set_item("card", m.card.as_deref())?;
            d.set_item("actions", rb_core::canon(&m.actions))?;
            if labels {
                d.set_item("label", m.label(&self.state))?;
            }
            out.append(d)?;
        }
        Ok(out)
    }

    /// The legal-move summary of the decision, `{n, h, o}` (`port/REFEREE.md` section 3):
    /// `o` is the list in order, which the viewer's list has to match.
    fn legal_summary<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let lists: Vec<Vec<Action>> = self.decision()?.map_or_else(Vec::new, |d| d.moves.iter().map(|m| m.actions.clone()).collect());
        let (summary, _) = rb_diff::legal::summarize_options(&lists);
        let d = PyDict::new(py);
        d.set_item("n", summary.n)?;
        d.set_item("h", summary.h)?;
        d.set_item("o", summary.o)?;
        Ok(d)
    }

    /// The decision for the seat that makes it, as `VecEnv.observe` gives one game: the
    /// same dict of arrays, with one game. `seat`, if given, must be who decides. **The
    /// same arrays come back from every call, overwritten.**
    #[pyo3(signature = (seat=None))]
    fn observe<'py>(&mut self, py: Python<'py>, seat: Option<&str>) -> PyResult<Bound<'py, PyDict>> {
        self.flush();
        let want = seat.map(seat_of).transpose()?;
        let decision = self.decision()?.cloned().ok_or_else(|| PyValueError::new_err("nobody decides: the game is over"))?;
        if let Some(want) = want {
            if want != decision.actor {
                return Err(PyValueError::new_err(format!("{} decides, not {}", player_key(&decision.actor), player_key(&want))));
            }
        }
        if self.buffers.is_none() {
            self.buffers = Some(ObsBuffers::allocate(py, 1)?);
        }
        let buffers = self.buffers.as_ref().expect("just made");
        let (state, memory, after) = (&self.state, &self.memory, self.after);
        let done = py.detach(|| {
            on_big_stack(|| {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    // SAFETY: the arrays hold one game, the dict keeps them alive, and this
                    // is the only thread writing them.
                    unsafe {
                        let mut view = buffers.view(0);
                        rb_sim::obs::encode_with(ObsCards::standard(), state, decision.actor, &decision.moves, memory, None, after, &mut view);
                        buffers.set_decision(0, Some(usize::from(decision.actor != PlayerId::P1)));
                    }
                }))
                .map_err(|p| panic_text(&*p))
            })
        });
        done.map_err(|e| PyValueError::new_err(format!("observe: {e}")))?;
        Ok(buffers.dict.bind(py).clone())
    }

    /// The whole state as JSON text, for a person comparing it with the viewer's.
    fn state_json(&self) -> String {
        serde_json::to_string(&self.state).expect("a state serializes")
    }
}

/// A single game's battlefield decision for the side playing `mine` against `theirs`, as
/// `MatchEnv` asks it before the game (R486.5: neither sees the other's pick). Returns the
/// observation, one game as `VecEnv.observe` gives it plus `kind`, and the battlefields in
/// the order of its action rows. In the viewer the person chooses who goes first, so the
/// Match is dealt on the first seed from `seed` up where the other side chooses the turn
/// order, and the observation says so.
#[pyfunction]
#[pyo3(signature = (mine, theirs, seed, after=false))]
pub fn battlefield_question<'py>(py: Python<'py>, mine: &str, theirs: &str, seed: i64, after: bool) -> PyResult<(Bound<'py, PyDict>, Vec<String>)> {
    let a = resolve_deck(mine)?;
    let b = resolve_deck(theirs)?;
    let pool = Pool::standard();
    let mut episode = None;
    for offset in 0..64 {
        let made = on_big_stack(|| Episode::new(pool, EpisodeKind::Single, a.clone(), b.clone(), seed.wrapping_add(offset), MAX_STEPS)).map_err(PyValueError::new_err)?;
        if made.m.chooser == Side::B {
            episode = Some(made);
            break;
        }
    }
    let episode = episode.ok_or_else(|| PyValueError::new_err("no seed has the other side choosing the turn order"))?;
    let Some(Asked::Battlefield { side: Side::A, options }) = episode.asked().cloned() else {
        return Err(PyValueError::new_err("a single game does not open with this side's battlefield"));
    };
    let buffers = ObsBuffers::allocate(py, 1)?;
    let (kind, kind_at) = zeros(py, vec![1], "int8")?;
    buffers.dict.bind(py).set_item("kind", kind)?;
    let done = py.detach(|| {
        on_big_stack(|| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                // SAFETY: one game, kept alive by the dict, written by this thread alone.
                unsafe {
                    let mut view = buffers.view(0);
                    encode_episode(ObsCards::standard(), &episode, after, &mut view);
                    buffers.set_decision(0, Some(Side::A.index()));
                    *(kind_at as *mut i8) = rb_sim::obs::matched::kind_of(&episode);
                }
            }))
            .map_err(|p| panic_text(&*p))
        })
    });
    done.map_err(|e| PyValueError::new_err(format!("observe: {e}")))?;
    Ok((buffers.dict.bind(py).clone(), options))
}
