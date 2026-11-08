//! `LiveGame`: one game that someone else plays, followed here action by action, so
//! a network can be asked for a move in it (the viewer's `net:` and `net+search:` bots,
//! `python/rift/netplay.py`). The viewer's TypeScript engine is the oracle: it deals
//! the game, applies every move, and hands each move's engine actions over, which
//! this applies too and answers with the state hash (`port/REFEREE.md`) for the
//! viewer to compare with its own.
//!
//! The game itself is `rb_sim::live::LiveGame`, which has how a person's own rune moves
//! are recorded. The observation is a `VecEnv` slot's: the same `ObsMemory` and the same
//! `encode_with`. `search` is B6's play-time search of the decision, from the deciding
//! seat's view only, as `env.search` makes it for a `VecEnv` game (`search.rs`).
//!
//! `battlefield_question` is a single game's battlefield decision, as `MatchEnv` asks
//! it before the game, for a network to present one.

use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_data::{Action, GameState, PlayerId};
use rb_engine::state::player_key;
use rb_sim::bo3::{Asked, Episode, EpisodeKind, Side};
use rb_sim::game::panic_text;
use rb_sim::live;
use rb_sim::obs::matched::encode_episode;
use rb_sim::obs::ObsCards;
use rb_sim::{on_big_stack, Decision, Pool, MAX_STEPS};

use crate::obs::{zeros, ObsBuffers};
use crate::resolve_deck;
use crate::search::{self, SearchJob};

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

/// Threads for a live search's trees when the caller names none: one per core, at most
/// one per world (`par_for` never runs more).
fn default_threads(worlds: usize) -> usize {
    std::thread::available_parallelism().map_or(4, |n| n.get()).min(worlds.max(1))
}

/// One game, dealt as the viewer deals it and moved by the actions it is sent.
///
/// `deck_a`, `deck_b`: seat p1's and p2's lists, an alias or a deck's JSON text, as the
/// viewer holds them (its key order is the deal's: `port/RNG.md`). `picks`: each seat's
/// battlefield, or None for the random one (R485.5). `after`: fill the after-state
/// tables, for a network that reads them.
#[pyclass]
pub struct LiveGame {
    game: live::LiveGame,
    after: bool,
    buffers: Option<ObsBuffers>,
}

impl LiveGame {
    fn decision(&mut self) -> PyResult<Option<Decision>> {
        let game = &mut self.game;
        on_big_stack(|| game.decision().map(|d| d.cloned())).map_err(PyValueError::new_err)
    }

    /// The decision now, checked against `seat`, with its memory up to date.
    fn deciding(&mut self, seat: Option<&str>) -> PyResult<Decision> {
        let want = seat.map(seat_of).transpose()?;
        let game = &mut self.game;
        on_big_stack(|| game.deciding(want).map(|(d, _)| d)).map_err(PyValueError::new_err)
    }
}

#[pymethods]
impl LiveGame {
    #[new]
    #[pyo3(signature = (deck_a, deck_b, seed, picks=(None, None), after=false))]
    fn new(deck_a: &str, deck_b: &str, seed: i64, picks: (Option<String>, Option<String>), after: bool) -> PyResult<Self> {
        let a = resolve_deck(deck_a)?;
        let b = resolve_deck(deck_b)?;
        let game = on_big_stack(|| live::LiveGame::deal(Pool::standard(), &a, &b, seed, [picks.0.as_deref(), picks.1.as_deref()])).map_err(PyValueError::new_err)?;
        Ok(LiveGame { game, after, buffers: None })
    }

    /// The state hash, `stateHash` in `engine/referee/summary.ts`.
    fn hash(&self) -> PyResult<String> {
        hash_of(self.game.state())
    }

    /// Apply one move: its engine actions as JSON text, a list in order, as the viewer
    /// applied them. Returns the state hash after the last. An action the engine refuses,
    /// or a throw, is an error and leaves the game as it was.
    fn apply(&mut self, actions: &str) -> PyResult<String> {
        let actions: Vec<Action> = serde_json::from_str(actions).map_err(|e| PyValueError::new_err(format!("actions: {e}")))?;
        let game = &mut self.game;
        on_big_stack(|| game.apply(&actions)).map_err(PyValueError::new_err)?;
        hash_of(self.game.state())
    }

    /// Moves applied so far, rune moves included.
    #[getter]
    fn steps(&self) -> usize {
        self.game.steps()
    }

    /// `"p1"` or `"p2"` once the game is won, else None.
    #[getter]
    fn winner(&self) -> Option<&'static str> {
        self.game.state().winner.as_ref().map(|p| player_key(p))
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
        let Some(decision) = self.decision()? else { return Ok(out) };
        for m in &decision.moves {
            let d = PyDict::new(py);
            d.set_item("kind", m.kind.as_str())?;
            d.set_item("card", m.card.as_deref())?;
            d.set_item("actions", rb_core::canon(&m.actions))?;
            if labels {
                d.set_item("label", m.label(self.game.state()))?;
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
        let decision = self.deciding(seat)?;
        if self.buffers.is_none() {
            self.buffers = Some(ObsBuffers::allocate(py, 1)?);
        }
        let buffers = self.buffers.as_ref().expect("just made");
        let after = self.after;
        let game = &mut self.game;
        let done = py.detach(|| {
            on_big_stack(|| {
                let (state, memory) = game.view();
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

    /// Play-time search of the decision now (plan B6), from the deciding seat's view only:
    /// a job to run as `env.search`'s (`rb-py/src/search.rs`, `python/rift/search.py`). `seat`,
    /// if given, must be who decides. The worlds' seed comes from `seed` and the moves applied
    /// so far, never from the deal's, so a fixed `sims` repeats. `threads`: for the trees, one
    /// per core by default. The after-state tables are filled if the game was made with them.
    #[pyo3(signature = (seat=None, sims=64, worlds=16, seed=0, threads=None, c_puct=1.5, fpu=0.0, surprise=0.65, table=0, rm_iterations=64, ms=0.0, sampler="uniform", transpositions=true))]
    #[allow(clippy::too_many_arguments)]
    fn search(&mut self, seat: Option<&str>, sims: usize, worlds: usize, seed: i64, threads: Option<usize>, c_puct: f64, fpu: f64, surprise: f64, table: usize, rm_iterations: usize, ms: f64, sampler: &str, transpositions: bool) -> PyResult<SearchJob> {
        let settings = search::settings(sims, worlds, threads.unwrap_or_else(|| default_threads(worlds)), c_puct, fpu, surprise, table, rm_iterations, ms, sampler, transpositions, self.after)?;
        let want = seat.map(seat_of).transpose()?;
        let game = &mut self.game;
        let input = on_big_stack(|| game.search_input(want, seed)).map_err(PyValueError::new_err)?;
        Ok(SearchJob::new(settings, vec![input]))
    }

    /// The whole state as JSON text, for a person comparing it with the viewer's.
    fn state_json(&self) -> String {
        serde_json::to_string(self.game.state()).expect("a state serializes")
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
