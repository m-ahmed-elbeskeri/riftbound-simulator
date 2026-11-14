//! `rb_py`: the Rust simulator from Python (plan/PLAN.md B2). [`VecEnv`] holds N
//! games at once. Each is either waiting on a decision or, once finished,
//! dealt again with fresh decks and a fresh seed, so every game always waits.
//! Python reads the decisions, answers them, and `step` applies the answers on
//! CPU threads with the interpreter released.
//!
//! Observations are NumPy arrays (`obs.rs`, `port/OBS.md`), filled on the same
//! threads. A state as JSON text and a move as a small dict remain for looking at:
//! `port/SIM.md` has what those cost. Build and smoke test: `port/SIM.md`.

mod obs;

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use pyo3::exceptions::{PyIndexError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_core::{mix, Rng};
use rb_engine::state::player_key;
use rb_sim::deals;
use rb_sim::deck_pool::{self, Split};
use rb_sim::game::{panic_text, EndReason};
use rb_sim::obs::{ObsCards, ObsMemory};
use rb_sim::{make_agent, on_big_stack, random_deck, validate_spec, Agent, DeckSpec, Game, Pool, RandomAgent, BIG_STACK, MAX_STEPS};

mod bc;
mod build;
mod live;
mod match_env;
mod search;

/// Salt for a game's seed from the environment's seed, its slot and its episode.
const GAME_SALT: i64 = 0x9a3e;

/// Where a game's decks come from, and how each seat draws: `rb_sim::deals`, where its tests are.
pub(crate) use rb_sim::deals::DeckSource;

/// `deck_sampling` and `legend_share`, then `random_share`, on a source (`rb_sim::deals`).
pub(crate) fn with_sampling(source: DeckSource, mode: &str, legend_share: f64, random_share: f64) -> PyResult<DeckSource> {
    deals::with_sampling(source, mode, legend_share).and_then(|source| deals::with_random(source, random_share)).map_err(PyValueError::new_err)
}

/// The deck builder's decks (plan C7b) and their share of games (`rb_sim::deals::Built`).
pub(crate) use rb_sim::deals::{Built, BuiltSeat};

/// `set_built`'s list: (id, deck JSON text) to (id, deck).
pub(crate) fn built_list(decks: Vec<(i64, String)>) -> PyResult<Vec<(i64, DeckSpec)>> {
    decks.into_iter().map(|(id, text)| DeckSpec::from_json(&text).map(|deck| (id, deck)).map_err(PyValueError::new_err)).collect()
}

/// `restore`'s `built`: (slot, seat, id, deck JSON text) rows, as `built_slots` gives them, by slot. Every slot it
/// does not name had no built deck.
pub(crate) fn forced_built(rows: Vec<(usize, usize, i64, String)>, slots: usize) -> PyResult<HashMap<usize, BuiltSeat>> {
    let mut out = HashMap::new();
    for (slot, seat, id, text) in rows {
        if slot >= slots || seat > 1 {
            return Err(PyIndexError::new_err(format!("no slot {slot} seat {seat} to restore a built deck to")));
        }
        let deck = DeckSpec::from_json(&text).map_err(PyValueError::new_err)?;
        if out.insert(slot, BuiltSeat { seat, id, deck }).is_some() {
            return Err(PyValueError::new_err(format!("slot {slot} named twice in built")));
        }
    }
    Ok(out)
}

/// Each seat's built deck id, or -1.
pub(crate) fn built_ids(built: &Option<BuiltSeat>) -> [i64; 2] {
    let mut ids = [-1, -1];
    if let Some(b) = built {
        ids[b.seat] = b.id;
    }
    ids
}

/// One slot of the environment: the game in it, and what started it.
struct Slot {
    game: Game,
    seed: i64,
    episode: i64,
    decks: [DeckSpec; 2],
    /// Which seats were dealt a random legal deck (`random_share`).
    random: [bool; 2],
    /// The built deck in a seat, if any (`builder_share`).
    built: Option<BuiltSeat>,
    /// The random agent's stream for this episode (`step_random`).
    rng: Rng,
    /// What the observation remembers of this game.
    memory: ObsMemory,
    /// The last move: (seat, verb, card row), for the opponent's-next-action label.
    last_move: Option<(i16, i16, i16)>,
}

/// A finished game, until `step` hands it to Python.
struct Finished {
    slot: usize,
    seed: i64,
    episode: i64,
    legends: [String; 2],
    random: [bool; 2],
    built: [i64; 2],
    winner: Option<&'static str>,
    reason: &'static str,
    error: Option<String>,
    steps: usize,
    turn: i64,
    points: Vec<i64>,
}

/// `forced`: a restored game's built deck (`Some(None)` for none), in place of the draw from `built`'s list.
fn deal_slot(slot_index: usize, episode: i64, base_seed: i64, source: &DeckSource, built: &Built, forced: Option<Option<BuiltSeat>>, max_steps: usize) -> Result<Slot, String> {
    let seed = i64::from(mix(base_seed, &[GAME_SALT, slot_index as i64, episode]));
    let (decks, random, built) = built.deal(source, seed, forced);
    let state = rb_sim::deal(Pool::standard(), &decks[0], &decks[1], seed, [None, None])?;
    let game = Game::new(state, max_steps);
    let memory = ObsMemory::new(ObsCards::standard(), &game.state);
    Ok(Slot { game, seed, episode, decks, random, built, rng: Game::agent_rng(seed), memory, last_move: None })
}

/// Take a move in a slot, keeping what its observation and labels remember.
fn apply_to_slot(slot: &mut Slot, pick: usize) {
    let table = ObsCards::standard();
    let prev = slot.game.state.clone();
    if let Some(decision) = slot.game.decision.as_ref() {
        if let Some(chosen) = decision.moves.get(pick).or(decision.moves.first()) {
            let (verb, card) = rb_sim::obs::move_summary(table, &prev, chosen);
            slot.last_move = Some((i16::from(decision.actor != rb_data::PlayerId::P1), verb, card));
        }
    }
    slot.game.apply(pick);
    let events = std::mem::take(&mut slot.game.last_events);
    slot.memory.record(table, &prev, &events, &slot.game.state);
}

pub(crate) fn run_on_threads<T: Send>(threads: usize, items: Vec<T>, work: impl Fn(T) + Sync) {
    let threads = threads.min(items.len()).max(1);
    let queue = Mutex::new(items.into_iter());
    std::thread::scope(|scope| {
        for _ in 0..threads {
            std::thread::Builder::new()
                .stack_size(BIG_STACK)
                .spawn_scoped(scope, || loop {
                    let next = queue.lock().expect("a worker never panics holding the queue").next();
                    match next {
                        Some(item) => work(item),
                        None => break,
                    }
                })
                .expect("a worker thread starts");
        }
    });
}

/// Games a worker takes from the queue at once while observing.
const OBSERVE_CHUNK: usize = 16;
/// Games a worker takes from the queue at once for an agent's picks.
const AGENT_CHUNK: usize = 4;
/// Salt for an agent's stream at one decision, apart from `rb_sim::AGENT_SALT`.
const AGENT_SALT: i64 = 0xa6e7;
/// Salt for a search's worlds at one decision.
const SEARCH_SALT: i64 = 0x5ea2;

type PooledAgent = Box<dyn Agent + Send>;

/// Agents made so far by spec, shared by every environment in the process, since a model
/// is slow to read and an agent is used by one thread at a time.
static AGENTS: OnceLock<Mutex<HashMap<String, Vec<PooledAgent>>>> = OnceLock::new();

fn take_agent(spec: &str) -> Result<PooledAgent, String> {
    let pool = AGENTS.get_or_init(Default::default);
    if let Some(agent) = pool.lock().expect("no worker panics holding the pool").get_mut(spec).and_then(Vec::pop) {
        return Ok(agent);
    }
    make_agent(spec, None)
}

fn give_agent(spec: &str, agent: PooledAgent) {
    AGENTS.get_or_init(Default::default).lock().expect("no worker panics holding the pool").entry(spec.to_owned()).or_default().push(agent);
}

/// N games stepped together.
///
/// `decks`: `"random"` for a random legal deck per seat, `"pool"`, `"exam"` or `"heldout"`
/// for `decks/pool/manifest.json`'s lists, a list where each item is a proper deck alias
/// (`yi`, `vex`, `kennen`, `irelia`) or a deck's JSON text, or `{"p1": [...], "p2":
/// [...]}` for each seat to draw from its own list. `threads`: worker threads for
/// `step` and `observe`. `deck_sampling` and `legend_share`: how a seat draws from a list;
/// `random_share`: the chance that a seat is dealt a random legal deck instead (`port/OBS.md`,
/// "Sampling"). A finished game's `random_decks` says which seats were, by seat.
#[pyclass]
struct VecEnv {
    slots: Vec<Slot>,
    source: DeckSource,
    /// The deck builder's decks, dealt into `builder_share` of the games (`set_built`).
    built: Built,
    base_seed: i64,
    threads: usize,
    max_steps: usize,
    finished_total: usize,
    /// Made by the first `observe`, overwritten by every one after it.
    buffers: Option<obs::ObsBuffers>,
    agent_errors: usize,
    agent_error_text: Option<String>,
    /// Fill the after-state tables in `observe` (`port/OBS.md`). Otherwise they stay masked out.
    after: bool,
}

pub(crate) fn resolve_deck(text: &str) -> PyResult<DeckSpec> {
    let pool = Pool::standard();
    if let Some(spec) = pool.proper_deck(text) {
        return Ok(spec.clone());
    }
    if text.trim_start().starts_with('{') {
        return DeckSpec::from_json(text).map_err(PyValueError::new_err);
    }
    Err(PyValueError::new_err(format!("can't resolve deck '{text}': use yi, vex, kennen, irelia or a deck's JSON text")))
}

/// `decks`: nothing for the proper decks, `"random"`, an alias or deck JSON, or a list of those.
pub(crate) fn deck_source(decks: Option<Bound<'_, PyAny>>) -> PyResult<DeckSource> {
    Ok(match decks {
        None => DeckSource::Fixed(Pool::standard().proper_decks().values().cloned().collect()),
        Some(value) => {
            if let Ok(seats) = value.cast::<PyDict>() {
                let seat = |name: &str| -> PyResult<Vec<DeckSpec>> {
                    let Some(items) = seats.get_item(name)? else { return Err(PyValueError::new_err(format!("decks as a dict names p1 and p2: no {name}"))) };
                    let items: Vec<String> = items.extract()?;
                    if items.is_empty() {
                        return Err(PyValueError::new_err(format!("decks[{name}] is an empty list")));
                    }
                    items.iter().map(|t| resolve_deck(t)).collect()
                };
                DeckSource::Seats([seat("p1")?, seat("p2")?])
            } else if let Ok(text) = value.extract::<String>() {
                if text == "random" {
                    DeckSource::Random
                } else if text == "pool" {
                    DeckSource::Fixed(deck_pool::specs(Split::Train).map_err(PyValueError::new_err)?)
                } else if text == "exam" {
                    DeckSource::Fixed(deck_pool::specs(Split::Exam).map_err(PyValueError::new_err)?)
                } else if text == "heldout" {
                    DeckSource::Fixed(deck_pool::specs(Split::Heldout).map_err(PyValueError::new_err)?)
                } else {
                    DeckSource::Fixed(vec![resolve_deck(&text)?])
                }
            } else {
                let items: Vec<String> = value.extract()?;
                if items.is_empty() {
                    return Err(PyValueError::new_err("decks is an empty list"));
                }
                DeckSource::Fixed(items.iter().map(|t| resolve_deck(t)).collect::<PyResult<_>>()?)
            }
        }
    })
}

impl VecEnv {
    fn slot(&self, game: usize) -> PyResult<&Slot> {
        self.slots.get(game).ok_or_else(|| PyIndexError::new_err(format!("no game {game}: there are {}", self.slots.len())))
    }

    /// Apply each answer on the worker threads, redeal what finished, and report it.
    fn apply_on_threads<'py>(&mut self, py: Python<'py>, answers: Vec<(&mut Slot, usize, Option<usize>)>) -> PyResult<Bound<'py, PyList>>
    where
        Self: Sized,
    {
        let done: Mutex<Vec<(usize, Finished)>> = Mutex::new(Vec::new());
        let base_seed = self.base_seed;
        let max_steps = self.max_steps;
        let source = self.source.clone();
        let built = self.built.clone();
        let threads = self.threads;
        let failed: Mutex<Option<String>> = Mutex::new(None);
        py.detach(|| {
            run_on_threads(threads, answers, |(slot, slot_index, pick)| {
                let pick = match pick {
                    Some(p) => p,
                    None => {
                        let Some(decision) = slot.game.decision.as_ref() else { return };
                        RandomAgent.choose(&slot.game.state, decision.actor, &decision.moves, &mut slot.rng)
                    }
                };
                apply_to_slot(slot, pick);
                let Some(end) = slot.game.end.clone() else { return };
                let result = Finished {
                    slot: slot_index,
                    seed: slot.seed,
                    episode: slot.episode,
                    legends: [slot.decks[0].legend.clone(), slot.decks[1].legend.clone()],
                    random: slot.random,
                    built: built_ids(&slot.built),
                    winner: slot.game.state.winner.as_ref().map(|p| player_key(p)),
                    reason: end.reason.as_str(),
                    error: end.error,
                    steps: slot.game.steps,
                    turn: slot.game.state.turn.number,
                    points: slot.game.points(),
                };
                done.lock().expect("a worker never panics holding the list").push((slot_index, result));
                // Finished games restart with fresh decks and seeds (plan B2).
                match deal_slot(slot_index, slot.episode + 1, base_seed, &source, &built, None, max_steps) {
                    Ok(next) => *slot = next,
                    Err(message) => {
                        *failed.lock().expect("a worker never panics holding the error") = Some(message);
                    }
                }
            });
        });
        if let Some(message) = failed.into_inner().expect("no worker panicked") {
            return Err(PyValueError::new_err(message));
        }
        let mut finished = done.into_inner().expect("no worker panicked");
        finished.sort_by_key(|row| row.0);
        self.finished_total += finished.len();
        let out = PyList::empty(py);
        for (_, row) in finished {
            let d = PyDict::new(py);
            d.set_item("game", row.slot)?;
            d.set_item("seed", row.seed)?;
            d.set_item("episode", row.episode)?;
            d.set_item("legends", row.legends.to_vec())?;
            d.set_item("random_decks", row.random.to_vec())?;
            d.set_item("built", row.built.to_vec())?;
            d.set_item("winner", row.winner)?;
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
impl VecEnv {
    #[new]
    #[pyo3(signature = (n_games, seed=1, decks=None, threads=4, max_steps=MAX_STEPS, after=false, deck_sampling="lists", legend_share=0.5, random_share=0.0, builder_share=0.0))]
    #[allow(clippy::too_many_arguments)]
    fn new(py: Python<'_>, n_games: usize, seed: i64, decks: Option<Bound<'_, PyAny>>, threads: usize, max_steps: usize, after: bool, deck_sampling: &str, legend_share: f64, random_share: f64, builder_share: f64) -> PyResult<Self> {
        let source = with_sampling(deck_source(decks)?, deck_sampling, legend_share, random_share)?;
        let built = Built::new(builder_share).map_err(PyValueError::new_err)?;
        let threads = threads.max(1);
        let dealt: Mutex<Vec<(usize, Result<Slot, String>)>> = Mutex::new(Vec::with_capacity(n_games));
        py.detach(|| {
            run_on_threads(threads, (0..n_games).collect(), |i| {
                let slot = deal_slot(i, 0, seed, &source, &built, None, max_steps);
                dealt.lock().expect("a worker never panics holding the list").push((i, slot));
            });
        });
        let mut dealt = dealt.into_inner().expect("no worker panicked");
        dealt.sort_by_key(|row| row.0);
        let slots = dealt.into_iter().map(|(_, slot)| slot.map_err(PyValueError::new_err)).collect::<PyResult<Vec<_>>>()?;
        Ok(VecEnv { slots, source, built, base_seed: seed, threads, max_steps, finished_total: 0, buffers: None, agent_errors: 0, agent_error_text: None, after })
    }

    fn __len__(&self) -> usize {
        self.slots.len()
    }

    /// Games finished so far.
    #[getter]
    fn finished_total(&self) -> usize {
        self.finished_total
    }

    /// The games waiting on a decision, by index: normally all of them. A game
    /// whose redeal could not start is reported by the `step` that finished it.
    fn awaiting(&self) -> Vec<usize> {
        self.slots.iter().enumerate().filter(|(_, s)| s.game.decision.is_some()).map(|(i, _)| i).collect()
    }

    /// Who decides in this game: `"p1"` or `"p2"`, or None if nobody does.
    fn actor(&self, game: usize) -> PyResult<Option<&'static str>> {
        Ok(self.slot(game)?.game.decision.as_ref().map(|d| player_key(&d.actor)))
    }

    /// Each game's number of legal moves, 0 where nothing waits. Costs nothing.
    fn move_counts(&self) -> Vec<usize> {
        self.slots.iter().map(|s| s.game.decision.as_ref().map_or(0, |d| d.moves.len())).collect()
    }

    /// The move list of this game, in `legalMoves` order: dicts with `kind`,
    /// `card` (base id or None), `actions` (JSON text of the engine actions),
    /// and with `labels=True` the `label`, which is built on request.
    #[pyo3(signature = (game, labels=true))]
    fn moves<'py>(&self, py: Python<'py>, game: usize, labels: bool) -> PyResult<Bound<'py, PyList>> {
        let slot = self.slot(game)?;
        let out = PyList::empty(py);
        let Some(decision) = slot.game.decision.as_ref() else { return Ok(out) };
        for m in &decision.moves {
            let d = PyDict::new(py);
            d.set_item("kind", m.kind.as_str())?;
            d.set_item("card", m.card.as_deref())?;
            d.set_item("actions", serde_json::to_string(&m.actions).expect("actions serialize"))?;
            if labels {
                d.set_item("label", m.label(&slot.game.state))?;
            }
            out.append(d)?;
        }
        Ok(out)
    }

    /// The whole game state as JSON text: every card's rules included, so this
    /// costs about 0.3 ms and 62 KB a call (`port/SIM.md`). For looking at, until plan B3's arrays.
    fn state_json(&self, game: usize) -> PyResult<String> {
        Ok(serde_json::to_string(&self.slot(game)?.game.state).expect("a state serializes"))
    }

    /// A game's seed, its decks as JSON text, which of them are random legal decks, and each seat's built deck
    /// id or -1.
    fn info<'py>(&self, py: Python<'py>, game: usize) -> PyResult<Bound<'py, PyDict>> {
        let slot = self.slot(game)?;
        let d = PyDict::new(py);
        d.set_item("seed", slot.seed)?;
        d.set_item("episode", slot.episode)?;
        d.set_item("steps", slot.game.steps)?;
        d.set_item("turn", slot.game.state.turn.number)?;
        d.set_item("decks", slot.decks.iter().map(|x| serde_json::to_string(x).expect("a deck serializes")).collect::<Vec<_>>())?;
        d.set_item("random_decks", slot.random.to_vec())?;
        d.set_item("built", built_ids(&slot.built).to_vec())?;
        Ok(d)
    }

    /// The deck builder's decks for games dealt from now on (plan C7b): (id, deck JSON text) each, ids unique and
    /// not negative, every deck legal (`validate_spec`), or nothing changes. Games in progress keep theirs. With
    /// `builder_share` 0 they are never dealt.
    fn set_built(&mut self, decks: Vec<(i64, String)>) -> PyResult<()> {
        self.built.set(built_list(decks)?).map_err(PyValueError::new_err)
    }

    /// The ids of the decks `set_built` gave last, in order.
    fn built_ids(&self) -> Vec<i64> {
        self.built.decks().iter().map(|(id, _)| *id).collect()
    }

    /// `builder_share`: the share of games dealt a built deck, while there are some.
    #[getter]
    fn builder_share(&self) -> f64 {
        self.built.share()
    }

    /// Every slot holding a built deck: (slot, seat, id), as `built_slots` without the deck's text, cheap enough
    /// to ask after every step (the trainer's `builder.live_only`).
    fn built_seats(&self) -> Vec<(usize, usize, i64)> {
        self.slots.iter().enumerate().filter_map(|(i, s)| s.built.as_ref().map(|b| (i, b.seat, b.id))).collect()
    }

    /// Every slot holding a built deck: (slot, seat, id, deck JSON text), what `restore`'s `built` takes.
    fn built_slots(&self) -> Vec<(usize, usize, i64, String)> {
        self.slots
            .iter()
            .enumerate()
            .filter_map(|(i, s)| s.built.as_ref().map(|b| (i, b.seat, b.id, serde_json::to_string(&b.deck).expect("a deck serializes"))))
            .collect()
    }

    /// Answer decisions and step those games on the worker threads. `picks`
    /// maps a game index to the index of its chosen move, `{game: move}` or a
    /// list with one move index per game of `awaiting()`. Games not named wait.
    /// Returns the games that finished, as dicts, each already dealt again.
    fn step<'py>(&mut self, py: Python<'py>, picks: Bound<'py, PyAny>) -> PyResult<Bound<'py, PyList>> {
        let pairs: Vec<(usize, usize)> = if let Ok(map) = picks.cast::<PyDict>() {
            map.iter().map(|(k, v)| Ok((k.extract()?, v.extract()?))).collect::<PyResult<_>>()?
        } else {
            let list: Vec<usize> = picks.extract()?;
            let waiting = self.awaiting();
            if list.len() != waiting.len() {
                return Err(PyValueError::new_err(format!("{} picks for {} games awaiting", list.len(), waiting.len())));
            }
            waiting.into_iter().zip(list).collect()
        };
        let mut seen = HashSet::new();
        for (game, pick) in &pairs {
            if !seen.insert(*game) {
                return Err(PyValueError::new_err(format!("game {game} answered twice")));
            }
            let count = self.slot(*game)?.game.decision.as_ref().map_or(0, |d| d.moves.len());
            if *pick >= count {
                return Err(PyIndexError::new_err(format!("game {game} has {count} moves, no move {pick}")));
            }
        }
        let wanted: std::collections::HashMap<usize, usize> = pairs.into_iter().collect();
        let mut slots = std::mem::take(&mut self.slots);
        let answers: Vec<(&mut Slot, usize, Option<usize>)> = slots.iter_mut().enumerate().filter_map(|(i, s)| wanted.get(&i).map(|p| (s, i, Some(*p)))).collect();
        let result = self.apply_on_threads(py, answers);
        self.slots = slots;
        result
    }

    /// One decision per game, as NumPy arrays, for the seat that makes it: a dict
    /// of arrays with the games as their first dimension (`port/OBS.md`). Filled on
    /// the worker threads with the interpreter released. **The same arrays come
    /// back from every call, overwritten**: copy what you keep.
    fn observe<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        if self.buffers.is_none() {
            self.buffers = Some(obs::ObsBuffers::allocate(py, self.slots.len())?);
        }
        let threads = self.threads;
        let with_after = self.after;
        let buffers = self.buffers.as_ref().expect("just made");
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let chunks: Vec<(usize, &mut [Slot])> = self.slots.chunks_mut(OBSERVE_CHUNK).enumerate().map(|(i, c)| (i * OBSERVE_CHUNK, c)).collect();
        py.detach(|| {
            run_on_threads(threads, chunks, |(first, slots)| {
                for (offset, slot) in slots.iter_mut().enumerate() {
                    let game = first + offset;
                    // SAFETY: `game` is in range for the arrays, which the dict keeps
                    // alive, and each game belongs to one chunk and so to one thread.
                    unsafe {
                        let mut view = buffers.view(game);
                        match slot.game.decision.as_ref() {
                            None => {
                                view.clear();
                                buffers.set_decision(game, None);
                            }
                            Some(decision) => {
                                let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                    rb_sim::obs::encode_with(ObsCards::standard(), &slot.game.state, decision.actor, &decision.moves, &slot.memory, None, with_after, &mut view);
                                }));
                                if let Err(payload) = done {
                                    *failed.lock().expect("a worker never panics holding the error") = Some(format!("observe, game {game}: {}", panic_text(&*payload)));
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

    /// Training labels for the auxiliary heads, as fresh arrays. **Never give these
    /// to the network as inputs**: `hidden_truth` is what each hidden row really
    /// is, and `opp_deck` the opponent's real list as (card row, copies) rows.
    /// `last_move` is each game's last move as (seat + 1, verb, card row), or zeros. Filled on
    /// the worker threads with the interpreter released, as `observe`.
    fn labels<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let buffers = obs::LabelBuffers::allocate(py, self.slots.len())?;
        let table = ObsCards::standard();
        let threads = self.threads;
        let chunks: Vec<(usize, &mut [Slot])> = self.slots.chunks_mut(OBSERVE_CHUNK).enumerate().map(|(i, c)| (i * OBSERVE_CHUNK, c)).collect();
        let shared = &buffers;
        py.detach(|| {
            run_on_threads(threads, chunks, |(first, slots)| {
                for (offset, slot) in slots.iter().enumerate() {
                    let game = first + offset;
                    // SAFETY: `game` is in range for the arrays, which the dict keeps alive, and
                    // each game belongs to one chunk and so to one thread.
                    unsafe {
                        if let Some(decision) = slot.game.decision.as_ref() {
                            rb_sim::obs::hidden_truth(table, &slot.game.state, decision.actor, &slot.memory, shared.hidden(game));
                            let opp = if decision.actor == rb_data::PlayerId::P1 { rb_data::PlayerId::P2 } else { rb_data::PlayerId::P1 };
                            let rows = shared.opp_deck(game);
                            for (i, &(row, copies)) in slot.memory.decklist(opp).iter().enumerate().take(rb_sim::obs::DECK_CAP) {
                                rows[i * 2] = row;
                                rows[i * 2 + 1] = copies;
                            }
                        }
                        if let Some((seat, verb, card)) = slot.last_move {
                            shared.last(game).copy_from_slice(&[seat + 1, verb, card]);
                        }
                    }
                }
            });
        });
        Ok(buffers.dict.bind(py).clone())
    }

    /// Put slots back where they were: each `(game, episode, moves)` deals that
    /// episode again and replays its moves. An environment holds no state to save,
    /// and this needs none: a game is its seed and its moves, so a trainer resuming
    /// from a checkpoint gets the same games, memory and labels back. The environment
    /// must have this one's seed, decks and `max_steps`. A move the game does not
    /// have, or a game that ends during the replay, is an error: it is not the game
    /// that was saved.
    ///
    /// A built deck is the one exception, since `set_built`'s list changes as a trainer runs: `built`, what
    /// `built_slots` said when the games were saved, names each game's built deck, and every slot it does not name
    /// is dealt none. Without it a slot draws from the list as it is now, which is right only with no built decks.
    #[pyo3(signature = (games, built=None))]
    fn restore(&mut self, py: Python<'_>, games: Vec<(usize, i64, Vec<usize>)>, built: Option<Vec<(usize, usize, i64, String)>>) -> PyResult<()> {
        let mut wanted: std::collections::HashMap<usize, (i64, Vec<usize>)> = std::collections::HashMap::new();
        for (game, episode, moves) in games {
            self.slot(game)?;
            if wanted.insert(game, (episode, moves)).is_some() {
                return Err(PyValueError::new_err(format!("game {game} restored twice")));
            }
        }
        let forced = built.map(|rows| forced_built(rows, self.slots.len())).transpose()?;
        let base_seed = self.base_seed;
        let max_steps = self.max_steps;
        let source = self.source.clone();
        let built = self.built.clone();
        let threads = self.threads;
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let work: Vec<(usize, &mut Slot, i64, Vec<usize>)> = self.slots.iter_mut().enumerate().filter_map(|(i, s)| wanted.remove(&i).map(|(e, m)| (i, s, e, m))).collect();
        py.detach(|| {
            run_on_threads(threads, work, |(index, slot, episode, moves)| {
                let named = forced.as_ref().map(|by_slot| by_slot.get(&index).cloned());
                let result = deal_slot(index, episode, base_seed, &source, &built, named, max_steps).and_then(|mut next| {
                    for (at, &pick) in moves.iter().enumerate() {
                        let count = next.game.decision.as_ref().map_or(0, |d| d.moves.len());
                        if pick >= count {
                            return Err(format!("game {index} episode {episode}: move {at} is {pick} of {count}"));
                        }
                        apply_to_slot(&mut next, pick);
                    }
                    if next.game.decision.is_none() {
                        return Err(format!("game {index} episode {episode}: over after its {} moves", moves.len()));
                    }
                    Ok(next)
                });
                match result {
                    Ok(next) => *slot = next,
                    Err(message) => *failed.lock().expect("a worker never panics holding the error") = Some(message),
                }
            });
        });
        match failed.into_inner().expect("no worker panicked") {
            Some(message) => Err(PyValueError::new_err(message)),
            None => Ok(()),
        }
    }

    /// A Rust agent's move for each of `games`, on the worker threads, without taking
    /// them: answer with `step`, like any other pick. `spec` is `rb_sim::make_agent`'s:
    /// `random`, `greedy`, `policy@value=...;policy=...`, `gumbel:...@...`. Paths are
    /// relative to the working directory, and with no `value=` the agent reads
    /// `models/value.json` from there, whatever its kind. Each pick draws from a stream
    /// named by the game's seed and step, so a game replayed by `restore` goes on the
    /// same way. A panic picks move 0 and counts in `agent_errors`.
    fn agent_picks(&mut self, py: Python<'_>, spec: &str, games: Vec<usize>) -> PyResult<Vec<usize>> {
        for &game in &games {
            self.slot(game)?;
        }
        give_agent(spec, take_agent(spec).map_err(PyValueError::new_err)?);
        let mut position = vec![usize::MAX; self.slots.len()];
        for (at, &game) in games.iter().enumerate() {
            if position[game] != usize::MAX {
                return Err(PyValueError::new_err(format!("game {game} named twice")));
            }
            position[game] = at;
        }
        let mut wanted: Vec<(usize, &Slot)> = self.slots.iter().enumerate().filter(|(i, _)| position[*i] != usize::MAX).map(|(i, s)| (position[i], s)).collect();
        let mut work: Vec<Vec<(usize, &Slot)>> = Vec::new();
        while !wanted.is_empty() {
            let rest = wanted.split_off(wanted.len().min(AGENT_CHUNK));
            work.push(std::mem::replace(&mut wanted, rest));
        }
        let picks: Mutex<Vec<usize>> = Mutex::new(vec![0; games.len()]);
        let errors: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let threads = self.threads;
        py.detach(|| {
            run_on_threads(threads, work, |chunk| {
                let mut agent = match take_agent(spec) {
                    Ok(agent) => agent,
                    Err(message) => {
                        errors.lock().expect("a worker never panics holding the list").push(message);
                        return;
                    }
                };
                for (at, slot) in chunk {
                    let Some(decision) = slot.game.decision.as_ref() else { continue };
                    let mut r = Rng::new(i64::from(mix(slot.seed, &[AGENT_SALT, slot.game.steps as i64])));
                    let chosen = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| agent.choose(&slot.game.state, decision.actor, &decision.moves, &mut r)));
                    match chosen {
                        Ok(pick) if pick < decision.moves.len() => picks.lock().expect("a worker never panics holding the list")[at] = pick,
                        Ok(pick) => errors.lock().expect("a worker never panics holding the list").push(format!("{spec}: move {pick} of {}", decision.moves.len())),
                        Err(payload) => errors.lock().expect("a worker never panics holding the list").push(format!("{spec}: {}", panic_text(&*payload))),
                    }
                }
                give_agent(spec, agent);
            });
        });
        let errors = errors.into_inner().expect("no worker panicked");
        self.agent_errors += errors.len();
        if self.agent_error_text.is_none() {
            self.agent_error_text = errors.into_iter().next();
        }
        Ok(picks.into_inner().expect("no worker panicked"))
    }

    /// Start a search of these games' decisions (plan B6; `rb-py/src/search.rs` says how
    /// to run it). Each decision's worlds come from `seed` and the game's seed and step, so
    /// a fixed `sims` repeats. `ms` caps a decision's time as well and breaks that: use
    /// `sims` for anything measured. `sampler`: `uniform` or `heads`. `after`: fill the
    /// after-state tables, for a network that reads them.
    #[pyo3(signature = (games, sims=64, worlds=16, seed=0, threads=None, c_puct=1.5, fpu=0.0, surprise=0.65, table=0, rm_iterations=64, ms=0.0, sampler="uniform", transpositions=true, after=false))]
    #[allow(clippy::too_many_arguments)]
    fn search(&self, games: Vec<usize>, sims: usize, worlds: usize, seed: i64, threads: Option<usize>, c_puct: f64, fpu: f64, surprise: f64, table: usize, rm_iterations: usize, ms: f64, sampler: &str, transpositions: bool, after: bool) -> PyResult<search::SearchJob> {
        let sampler = match sampler {
            "uniform" => rb_sim::search::Sampler::Uniform,
            "heads" => rb_sim::search::Sampler::Heads,
            other => return Err(PyValueError::new_err(format!("no sampler {other}: uniform or heads"))),
        };
        let settings = rb_sim::search::SearchSettings { sims, worlds: worlds.max(1), c_puct, fpu, surprise, table, rm_iterations: rm_iterations.max(1), ms, sampler, transpositions, after, threads: threads.unwrap_or(self.threads).max(1) };
        let mut inputs = Vec::with_capacity(games.len());
        for game in games {
            let slot = self.slot(game)?;
            let Some(decision) = slot.game.decision.as_ref() else {
                return Err(PyValueError::new_err(format!("game {game} is not waiting on a decision")));
            };
            inputs.push(rb_sim::search::SearchInput { state: slot.game.state.clone(), me: decision.actor, moves: decision.moves.clone(), memory: slot.memory.clone(), seed: i64::from(mix(slot.seed, &[SEARCH_SALT, seed, slot.game.steps as i64])) });
        }
        Ok(search::SearchJob::new(settings, inputs))
    }

    /// Agent choices that panicked or named no move, and so took move 0.
    #[getter]
    fn agent_errors(&self) -> usize {
        self.agent_errors
    }

    /// The first of those.
    #[getter]
    fn agent_error_text(&self) -> Option<String> {
        self.agent_error_text.clone()
    }

    /// Every waiting game takes the random agent's move, drawn from that game's
    /// own stream, as `sim/agents` does: a baseline, and a way to run the
    /// environment with no network. Returns the games that finished.
    fn step_random<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyList>> {
        let mut slots = std::mem::take(&mut self.slots);
        let answers: Vec<(&mut Slot, usize, Option<usize>)> = slots.iter_mut().enumerate().map(|(i, s)| (s, i, None)).collect();
        let result = self.apply_on_threads(py, answers);
        self.slots = slots;
        result
    }
}

/// A proper deck's JSON text by alias, or the aliases with no argument.
#[pyfunction]
#[pyo3(signature = (alias=None))]
fn proper_deck(alias: Option<&str>) -> PyResult<Vec<String>> {
    let pool = Pool::standard();
    match alias {
        None => Ok(pool.proper_decks().keys().cloned().collect()),
        Some(alias) => {
            let spec = pool.proper_deck(alias).ok_or_else(|| PyValueError::new_err(format!("no proper deck '{alias}'")))?;
            Ok(vec![serde_json::to_string(spec).expect("a deck serializes")])
        }
    }
}

/// `mix(seed, ...salts)` from `sim/rng.ts`.
#[pyfunction(name = "mix")]
fn mix_seed(seed: i64, salts: Vec<i64>) -> u32 {
    mix(seed, &salts)
}

/// `randomDeck(rng(seed), legend)` as JSON text.
#[pyfunction]
#[pyo3(signature = (seed, legend=None))]
fn random_deck_json(seed: i64, legend: Option<&str>) -> String {
    serde_json::to_string(&random_deck(Pool::standard(), &mut Rng::new(seed), legend)).expect("a deck serializes")
}

/// What is wrong with a deck's JSON text (`validateSpec`): an empty list if nothing is.
#[pyfunction]
fn validate_deck_json(text: &str) -> PyResult<Vec<String>> {
    let spec = DeckSpec::from_json(text).map_err(PyValueError::new_err)?;
    Ok(validate_spec(Pool::standard(), &spec))
}

/// One whole seeded game, random against random, as the simulator plays it:
/// the same seed and decks give the same game as TypeScript's `runGame`.
#[pyfunction]
fn play_random<'py>(py: Python<'py>, seed: i64, deck_a: &str, deck_b: &str) -> PyResult<Bound<'py, PyDict>> {
    let a = DeckSpec::from_json(deck_a).map_err(PyValueError::new_err)?;
    let b = DeckSpec::from_json(deck_b).map_err(PyValueError::new_err)?;
    let finished = py.detach(|| {
        on_big_stack(|| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let mut game = Game::deal(Pool::standard(), &a, &b, seed, [None, None])?;
                let mut r = Game::agent_rng(seed);
                let (mut one, mut two) = (RandomAgent, RandomAgent);
                game.play(&mut [&mut one, &mut two], &mut r);
                Ok::<Game, String>(game)
            }))
            .map_err(|payload| panic_text(&*payload))
            .and_then(|game| game)
        })
    });
    let game = finished.map_err(PyValueError::new_err)?;
    let d = PyDict::new(py);
    let end = game.end.as_ref();
    d.set_item("winner", game.state.winner.as_ref().map(|p| player_key(p)))?;
    d.set_item("reason", end.map_or(EndReason::Error.as_str(), |e| e.reason.as_str()))?;
    d.set_item("error", end.and_then(|e| e.error.clone()))?;
    d.set_item("steps", game.steps)?;
    d.set_item("turn", game.state.turn.number)?;
    d.set_item("points", game.points())?;
    Ok(d)
}

#[pymodule]
fn rb_py(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<VecEnv>()?;
    m.add_class::<match_env::MatchEnv>()?;
    m.add_class::<search::SearchJob>()?;
    m.add_class::<live::LiveGame>()?;
    m.add_class::<build::BuildSpace>()?;
    m.add_function(wrap_pyfunction!(live::battlefield_question, m)?)?;
    m.add_function(wrap_pyfunction!(bc::log_games, m)?)?;
    m.add_function(wrap_pyfunction!(bc::obs_fingerprint, m)?)?;
    m.add_function(wrap_pyfunction!(obs::obs_schema, m)?)?;
    m.add_function(wrap_pyfunction!(obs::card_table, m)?)?;
    m.add_function(wrap_pyfunction!(proper_deck, m)?)?;
    m.add_function(wrap_pyfunction!(mix_seed, m)?)?;
    m.add_function(wrap_pyfunction!(random_deck_json, m)?)?;
    m.add_function(wrap_pyfunction!(validate_deck_json, m)?)?;
    m.add_function(wrap_pyfunction!(play_random, m)?)?;
    Ok(())
}
