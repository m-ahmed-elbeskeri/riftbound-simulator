//! What behaviour cloning needs from Python (plan/PLAN.md B4, `port/BC.md`).
//!
//! [`log_games`]: games a Rust bot plays, every decision written to shards.
//!
//! [`DuelEnv`]: a list of chosen games, one seat a Rust bot and the other Python. Each
//! game runs on the worker threads until Python's seat has to decide, and `observe` and
//! `step` read like `VecEnv`'s. The games are named one by one, so a head-to-head can
//! play both seats on one seed.

use std::collections::{HashSet, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Mutex;

use pyo3::exceptions::{PyIndexError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_core::Rng;
use rb_sim::bc_log::{self, LogConfig};
use rb_sim::game::panic_text;
use rb_sim::obs::{ObsCards, ObsMemory};
use rb_sim::{make_agent, Agent, DeckSpec, Game, Pool, RandomAgent, MAX_STEPS};

use crate::{deck_source, obs, resolve_deck, run_on_threads};

/// Play `n_games` games with `spec` in both seats and write them to shards in `out`,
/// the games `VecEnv(n, seed=seed, decks=decks)` deals at those slots, episode 0. A
/// directory that already holds some of them goes on from there. Returns what was
/// written. Run from the repository root: paths in a spec are relative.
#[pyfunction]
#[pyo3(signature = (out, spec, n_games, seed=1, decks=None, first=0, threads=4, shard_games=250, source=None, noise=0.0, max_seconds=None, max_steps=MAX_STEPS))]
#[allow(clippy::too_many_arguments)]
pub fn log_games<'py>(py: Python<'py>, out: &str, spec: &str, n_games: usize, seed: i64, decks: Option<Bound<'py, PyAny>>, first: usize, threads: usize, shard_games: usize, source: Option<String>, noise: f64, max_seconds: Option<f64>, max_steps: usize) -> PyResult<Bound<'py, PyDict>> {
    let draw = deck_source(decks)?;
    let config = LogConfig { out: out.into(), source: source.unwrap_or_else(|| spec.split(['@', ':']).next().unwrap_or("bot").to_owned()), spec: spec.to_owned(), base_seed: seed, first, games: n_games, threads, shard_games, max_steps, noise, max_seconds };
    let summary = py.detach(|| bc_log::log_games(&config, |game_seed| draw.deal(game_seed))).map_err(PyValueError::new_err)?;
    let d = PyDict::new(py);
    d.set_item("played", summary.played)?;
    d.set_item("skipped", summary.skipped)?;
    d.set_item("dropped", summary.dropped)?;
    d.set_item("decisions", summary.decisions)?;
    d.set_item("raw_bytes", summary.raw_bytes)?;
    d.set_item("disk_bytes", summary.disk_bytes)?;
    d.set_item("seconds", summary.seconds)?;
    Ok(d)
}

/// What this build's shards are stamped with: `rift.bc` refuses others (`port/BC.md`).
#[pyfunction]
pub fn obs_fingerprint() -> String {
    bc_log::obs_fingerprint()
}

/// One game of the list.
#[derive(Clone)]
struct Planned {
    index: usize,
    seed: i64,
    decks: [DeckSpec; 2],
    python_seat: usize,
}

/// A game in a slot.
struct Live {
    plan: Planned,
    game: Game,
    memory: ObsMemory,
    rng: Rng,
    /// Only ever used by one thread at a time; the lock makes a slot `Sync`.
    agent: Mutex<Box<dyn Agent + Send>>,
}

/// A finished game, until `step` hands it to Python.
struct Over {
    index: usize,
    seed: i64,
    python_seat: usize,
    winner: Option<usize>,
    reason: String,
    error: Option<String>,
    steps: usize,
    turn: i64,
    points: Vec<i64>,
}

impl Live {
    fn seat_deciding(&self) -> Option<usize> {
        self.game.decision.as_ref().map(|d| usize::from(d.actor != rb_data::PlayerId::P1))
    }

    /// The Rust seat plays until Python's seat has to decide or the game is over. A throw
    /// from the engine or the agent ends the game as `error`, in `Game::step`.
    fn advance(&mut self) {
        let table = ObsCards::standard();
        let python_seat = self.plan.python_seat;
        while self.seat_deciding().is_some_and(|seat| seat != python_seat) {
            let prev = self.game.state.clone();
            let mut agent = self.agent.lock().expect("a slot belongs to one thread");
            let mut unused = RandomAgent;
            let mut agents: [&mut dyn Agent; 2] = if python_seat == 1 { [&mut **agent, &mut unused] } else { [&mut unused, &mut **agent] };
            self.game.step(&mut agents, &mut self.rng);
            let events = std::mem::take(&mut self.game.last_events);
            self.memory.record(table, &prev, &events, &self.game.state);
        }
    }

    fn answer(&mut self, pick: usize) {
        let table = ObsCards::standard();
        let prev = self.game.state.clone();
        self.game.apply(pick);
        let events = std::mem::take(&mut self.game.last_events);
        self.memory.record(table, &prev, &events, &self.game.state);
    }

    fn over(&self) -> Option<Over> {
        let end = self.game.end.as_ref()?;
        Some(Over {
            index: self.plan.index,
            seed: self.plan.seed,
            python_seat: self.plan.python_seat,
            winner: self.game.state.winner.map(|p| usize::from(p != rb_data::PlayerId::P1)),
            reason: end.reason.as_str().to_owned(),
            error: end.error.clone(),
            steps: self.game.steps,
            turn: self.game.state.turn.number,
            points: self.game.points(),
        })
    }
}

fn start(plan: Planned, spec: &str, max_steps: usize) -> Result<Live, String> {
    let agent = make_agent(spec, None)?;
    let state = rb_sim::deal(Pool::standard(), &plan.decks[0], &plan.decks[1], plan.seed, [None, None])?;
    let game = Game::new(state, max_steps);
    let memory = ObsMemory::new(ObsCards::standard(), &game.state);
    let rng = Game::agent_rng(plan.seed);
    let mut live = Live { plan, game, memory, rng, agent: Mutex::new(agent) };
    live.advance();
    Ok(live)
}

/// Take games from the queue until this slot holds one Python has to answer, or the
/// queue is empty. What finished on the way goes in `finished`.
fn refill(slot: &mut Option<Live>, queue: &Mutex<VecDeque<Planned>>, spec: &str, max_steps: usize, finished: &Mutex<Vec<Over>>, failed: &Mutex<Option<String>>) {
    loop {
        if let Some(live) = slot.as_ref() {
            match live.over() {
                Some(over) => finished.lock().expect("a worker never panics holding the list").push(over),
                None => return,
            }
        }
        *slot = None;
        let Some(plan) = queue.lock().expect("a worker never panics holding the queue").pop_front() else { return };
        match start(plan, spec, max_steps) {
            Ok(live) => *slot = Some(live),
            Err(message) => {
                *failed.lock().expect("a worker never panics holding the error") = Some(message);
                return;
            }
        }
    }
}

/// Chosen games, one seat `spec` and the other Python: `plan` is a list of `(seed, deck
/// a, deck b, python seat)`, a deck being an alias or JSON text and the seat 0 or 1. At
/// most `slots` play at a time, and a slot takes the next game when one finishes.
#[pyclass]
pub struct DuelEnv {
    slots: Vec<Option<Live>>,
    queue: Mutex<VecDeque<Planned>>,
    spec: String,
    threads: usize,
    max_steps: usize,
    buffers: Option<obs::ObsBuffers>,
}

const OBSERVE_CHUNK: usize = 16;

impl DuelEnv {
    /// Run `work` on each slot it names, then give slots that finished their next game.
    fn run<'py>(&mut self, py: Python<'py>, picks: &std::collections::HashMap<usize, usize>) -> PyResult<Bound<'py, PyList>> {
        let finished: Mutex<Vec<Over>> = Mutex::new(Vec::new());
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let spec = self.spec.clone();
        let max_steps = self.max_steps;
        let queue = &self.queue;
        let threads = self.threads;
        let work: Vec<(usize, &mut Option<Live>)> = self.slots.iter_mut().enumerate().filter(|(i, s)| s.is_none() || picks.contains_key(i)).collect();
        py.detach(|| {
            run_on_threads(threads, work, |(i, slot)| {
                let result = catch_unwind(AssertUnwindSafe(|| {
                    if let (Some(live), Some(&pick)) = (slot.as_mut(), picks.get(&i)) {
                        live.answer(pick);
                        live.advance();
                    }
                    refill(slot, queue, &spec, max_steps, &finished, &failed);
                }));
                if let Err(payload) = result {
                    *failed.lock().expect("a worker never panics holding the error") = Some(panic_text(&*payload));
                }
            });
        });
        if let Some(message) = failed.into_inner().expect("no worker panicked") {
            return Err(PyValueError::new_err(message));
        }
        let mut finished = finished.into_inner().expect("no worker panicked");
        finished.sort_by_key(|o| o.index);
        let out = PyList::empty(py);
        for row in finished {
            let d = PyDict::new(py);
            d.set_item("plan", row.index)?;
            d.set_item("seed", row.seed)?;
            d.set_item("python_seat", row.python_seat)?;
            d.set_item("winner", row.winner)?;
            d.set_item("python_won", row.winner.map(|w| w == row.python_seat))?;
            d.set_item("reason", row.reason)?;
            d.set_item("error", row.error)?;
            d.set_item("steps", row.steps)?;
            d.set_item("turn", row.turn)?;
            d.set_item("points", row.points)?;
            out.append(d)?;
        }
        Ok(out)
    }
}

#[pymethods]
impl DuelEnv {
    #[new]
    #[pyo3(signature = (slots, plan, spec, threads=4, max_steps=MAX_STEPS))]
    fn new(slots: usize, plan: Vec<(i64, String, String, usize)>, spec: String, threads: usize, max_steps: usize) -> PyResult<Self> {
        make_agent(&spec, None).map_err(PyValueError::new_err)?;
        let mut queue = VecDeque::with_capacity(plan.len());
        for (index, (seed, a, b, python_seat)) in plan.into_iter().enumerate() {
            if python_seat > 1 {
                return Err(PyValueError::new_err(format!("game {index}: python seat {python_seat}, there are seats 0 and 1")));
            }
            queue.push_back(Planned { index, seed, decks: [resolve_deck(&a)?, resolve_deck(&b)?], python_seat });
        }
        Ok(DuelEnv { slots: (0..slots.max(1)).map(|_| None).collect(), queue: Mutex::new(queue), spec, threads: threads.max(1), max_steps, buffers: None })
    }

    fn __len__(&self) -> usize {
        self.slots.len()
    }

    /// Games not started yet.
    #[getter]
    fn pending(&self) -> usize {
        self.queue.lock().expect("never poisoned").len()
    }

    /// True once every game of the list has finished and been handed back.
    #[getter]
    fn done(&self) -> bool {
        self.pending() == 0 && self.slots.iter().all(Option::is_none)
    }

    /// Start games in the empty slots. Games the Rust seat ends before Python ever
    /// decides come back here, as `step`'s do.
    fn start<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyList>> {
        self.run(py, &std::collections::HashMap::new())
    }

    /// The slots waiting on Python.
    fn awaiting(&self) -> Vec<usize> {
        self.slots.iter().enumerate().filter(|(_, s)| s.is_some()).map(|(i, _)| i).collect()
    }

    /// Each slot's number of legal moves, 0 where nothing waits.
    fn move_counts(&self) -> Vec<usize> {
        self.slots.iter().map(|s| s.as_ref().and_then(|l| l.game.decision.as_ref()).map_or(0, |d| d.moves.len())).collect()
    }

    /// Python's seat's decision per slot, as `VecEnv.observe`: a dict of arrays, the
    /// same ones overwritten by every call, `awaiting` false in an empty slot.
    fn observe<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        if self.buffers.is_none() {
            self.buffers = Some(obs::ObsBuffers::allocate(py, self.slots.len())?);
        }
        let threads = self.threads;
        let buffers = self.buffers.as_ref().expect("just made");
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let chunks: Vec<(usize, &mut [Option<Live>])> = self.slots.chunks_mut(OBSERVE_CHUNK).enumerate().map(|(i, c)| (i * OBSERVE_CHUNK, c)).collect();
        py.detach(|| {
            run_on_threads(threads, chunks, |(first, slots)| {
                for (offset, slot) in slots.iter_mut().enumerate() {
                    let game = first + offset;
                    // SAFETY: `game` is in range for the arrays, which the dict keeps
                    // alive, and each slot belongs to one chunk and so to one thread.
                    unsafe {
                        let mut view = buffers.view(game);
                        match slot.as_ref().and_then(|l| l.game.decision.as_ref().map(|d| (l, d))) {
                            None => {
                                view.clear();
                                buffers.set_decision(game, None);
                            }
                            Some((live, decision)) => {
                                let done = catch_unwind(AssertUnwindSafe(|| {
                                    rb_sim::obs::encode(ObsCards::standard(), &live.game.state, decision.actor, &decision.moves, &live.memory, None, &mut view);
                                }));
                                if let Err(payload) = done {
                                    *failed.lock().expect("a worker never panics holding the error") = Some(format!("observe, slot {game}: {}", panic_text(&*payload)));
                                }
                                buffers.set_decision(game, Some(usize::from(decision.actor != rb_data::PlayerId::P1)));
                            }
                        }
                    }
                }
            });
        });
        if let Some(message) = failed.into_inner().expect("no worker panicked") {
            return Err(PyValueError::new_err(message));
        }
        Ok(self.buffers.as_ref().expect("just made").dict.bind(py).clone())
    }

    /// Answer decisions, `{slot: move}`. The Rust seat then plays on, and a slot whose
    /// game ended takes the next. Returns the games that finished, as dicts with `plan`
    /// (its place in the list), `winner` (a seat), `python_won`, `reason`, `steps`, ...
    fn step<'py>(&mut self, py: Python<'py>, picks: Bound<'py, PyDict>) -> PyResult<Bound<'py, PyList>> {
        let mut wanted = std::collections::HashMap::new();
        let mut seen = HashSet::new();
        for (k, v) in picks.iter() {
            let (slot, pick): (usize, usize) = (k.extract()?, v.extract()?);
            if !seen.insert(slot) {
                return Err(PyValueError::new_err(format!("slot {slot} answered twice")));
            }
            let live = self.slots.get(slot).ok_or_else(|| PyIndexError::new_err(format!("no slot {slot}")))?;
            let count = live.as_ref().and_then(|l| l.game.decision.as_ref()).map_or(0, |d| d.moves.len());
            if pick >= count {
                return Err(PyIndexError::new_err(format!("slot {slot} has {count} moves, no move {pick}")));
            }
            wanted.insert(slot, pick);
        }
        self.run(py, &wanted)
    }
}
