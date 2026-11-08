//! `env.search(...)`: play-time search with the network in Python (plan/PLAN.md B6;
//! `rb_sim::search` has how it works, `python/rift/search.py` how Python drives it).
//!
//! ```python
//! job = env.search(games, sims=64, worlds=16)
//! while True:
//!     n, obs = job.requests()            # the trees run here, interpreter released
//!     if n == 0:
//!         break
//!     policy, value = net.act_arrays(obs, np.arange(n), ...)
//!     job.answer(policy, value)          # float32 arrays, (n, moves) and (n)
//! job.results()                          # a dict per game
//! ```
//!
//! `obs` is the same dict with the same arrays every call, overwritten, as with
//! `env.observe()`. The first batch is the real decisions: if `job.wants_heads()`, also
//! `job.set_heads(hidden, deck)`, logits of the hidden-card head `(n, rows, cards)` and of
//! the decklist head `(n, cards, 5)`.
//!
//! `LiveGame.search(...)` (`live.rs`) makes the same job for a live game's one decision.

use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_sim::search::{self, SearchInput, SearchSettings};

use crate::obs::ObsBuffers;

/// The settings `env.search` and `LiveGame.search` take, checked.
#[allow(clippy::too_many_arguments)]
pub fn settings(sims: usize, worlds: usize, threads: usize, c_puct: f64, fpu: f64, surprise: f64, table: usize, rm_iterations: usize, ms: f64, sampler: &str, transpositions: bool, after: bool) -> PyResult<SearchSettings> {
    let sampler = match sampler {
        "uniform" => search::Sampler::Uniform,
        "heads" => search::Sampler::Heads,
        other => return Err(PyValueError::new_err(format!("no sampler {other}: uniform or heads"))),
    };
    Ok(SearchSettings { sims, worlds: worlds.max(1), c_puct, fpu, surprise, table, rm_iterations: rm_iterations.max(1), ms, sampler, transpositions, after, threads: threads.max(1) })
}

/// A float32 array's data and shape.
fn floats<'a>(array: &Bound<'a, PyAny>, name: &str) -> PyResult<(*const f32, Vec<usize>)> {
    let dtype: String = array.getattr("dtype")?.getattr("name")?.extract()?;
    let contiguous: bool = array.getattr("flags")?.getattr("c_contiguous")?.extract()?;
    if dtype != "float32" || !contiguous {
        return Err(PyValueError::new_err(format!("{name} must be a contiguous float32 array, not {dtype}")));
    }
    let pointer: usize = array.getattr("ctypes")?.getattr("data")?.extract()?;
    let shape: Vec<usize> = array.getattr("shape")?.extract()?;
    Ok((pointer as *const f32, shape))
}

#[pyclass]
pub struct SearchJob {
    job: search::SearchJob,
    buffers: Option<ObsBuffers>,
    capacity: usize,
    pending: usize,
}

impl SearchJob {
    pub fn new(settings: SearchSettings, inputs: Vec<SearchInput>) -> SearchJob {
        SearchJob { job: search::SearchJob::new(settings, inputs), buffers: None, capacity: 0, pending: 0 }
    }
}

#[pymethods]
impl SearchJob {
    /// Run every tree until the network is needed: `(n, obs)`, with `n` 0 when done.
    fn requests<'py>(&mut self, py: Python<'py>) -> PyResult<(usize, Bound<'py, PyDict>)> {
        let n = py.detach(|| self.job.advance().len());
        self.pending = n;
        if n > self.capacity || self.buffers.is_none() {
            self.capacity = n.max(16).max(self.capacity * 2);
            self.buffers = Some(ObsBuffers::allocate(py, self.capacity)?);
        }
        let buffers = self.buffers.as_ref().expect("just made");
        let requests = self.job.requests();
        py.detach(|| {
            for (at, request) in requests.iter().enumerate() {
                // SAFETY: `at` is in range for the arrays, which the dict keeps alive,
                // and this thread alone holds a view while the interpreter is released.
                unsafe {
                    let mut view = buffers.view(at);
                    for (to, from) in view.tables.iter_mut().zip(&request.obs.tables) {
                        to.copy_from_slice(from);
                    }
                    for (to, from) in view.masks.iter_mut().zip(&request.obs.masks) {
                        to.copy_from_slice(from);
                    }
                    view.ability_effect.copy_from_slice(&request.obs.ability_effect);
                    view.gained_effect.copy_from_slice(&request.obs.gained_effect);
                    buffers.set_decision(at, Some(0));
                }
            }
        });
        Ok((n, buffers.dict.bind(py).clone()))
    }

    /// True if the batch just returned is the real decisions and the heads are wanted.
    fn wants_heads(&self) -> bool {
        self.job.at_roots() && self.job.wants_heads()
    }

    /// What the network said: `policy (n, moves)` logits and `value (n)` logits, float32.
    fn answer(&mut self, policy: Bound<'_, PyAny>, value: Bound<'_, PyAny>) -> PyResult<()> {
        let (policy_at, policy_shape) = floats(&policy, "policy")?;
        let (value_at, value_shape) = floats(&value, "value")?;
        if policy_shape.len() != 2 || policy_shape[0] != self.pending || value_shape != [self.pending] {
            return Err(PyValueError::new_err(format!("{} requests, and policy {policy_shape:?}, value {value_shape:?}", self.pending)));
        }
        let columns = policy_shape[1];
        for at in 0..self.pending {
            // SAFETY: the shapes were checked above, and both arrays outlive this call.
            let (logits, v) = unsafe { (std::slice::from_raw_parts(policy_at.add(at * columns), columns), *value_at.add(at)) };
            self.job.answer(at, logits, v);
        }
        Ok(())
    }

    /// The heads at the real decisions: `hidden (n, rows, cards)`, `deck (n, cards, 5)`.
    fn set_heads(&mut self, hidden: Bound<'_, PyAny>, deck: Bound<'_, PyAny>) -> PyResult<()> {
        let (hidden_at, hidden_shape) = floats(&hidden, "hidden")?;
        let (deck_at, deck_shape) = floats(&deck, "deck")?;
        if hidden_shape.len() != 3 || hidden_shape[0] != self.pending || deck_shape.len() != 3 || deck_shape[0] != self.pending || deck_shape[1] != hidden_shape[2] || deck_shape[2] != 5 {
            return Err(PyValueError::new_err(format!("{} requests, and hidden {hidden_shape:?}, deck {deck_shape:?}", self.pending)));
        }
        let (rows, cards) = (hidden_shape[1], hidden_shape[2]);
        for at in 0..self.pending {
            // SAFETY: the shapes were checked above, and both arrays outlive this call.
            let (h, d) = unsafe { (std::slice::from_raw_parts(hidden_at.add(at * rows * cards), rows * cards), std::slice::from_raw_parts(deck_at.add(at * cards * 5), cards * 5)) };
            self.job.set_heads(at, h, rows, cards, d);
        }
        Ok(())
    }

    /// A dict per game, in the order of `games`.
    fn results<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyList>> {
        let out = PyList::empty(py);
        for r in self.job.results() {
            let d = PyDict::new(py);
            d.set_item("pick", r.pick)?;
            d.set_item("visits", r.visits)?;
            d.set_item("policy", r.policy)?;
            d.set_item("q", r.q)?;
            d.set_item("prior", r.prior)?;
            d.set_item("root_value", r.root_value)?;
            d.set_item("worlds", r.worlds)?;
            d.set_item("rounds", r.rounds)?;
            d.set_item("table_root", r.table_root)?;
            d.set_item("sims", r.stats.sims)?;
            d.set_item("evals", r.stats.evals_asked)?;
            d.set_item("cache_hits", r.stats.cache_hits)?;
            d.set_item("transpositions", r.stats.transpositions)?;
            d.set_item("nodes", r.stats.nodes)?;
            d.set_item("cuts", r.stats.cuts)?;
            d.set_item("horizon_leaves", r.stats.horizon_leaves)?;
            d.set_item("terminals", r.stats.terminals)?;
            d.set_item("table_nodes", r.stats.table_nodes)?;
            d.set_item("errors", r.stats.errors)?;
            d.set_item("first_error", r.stats.first_error)?;
            d.set_item("root_mismatch", r.stats.root_mismatch)?;
            d.set_item("unmatched_moves", r.stats.unmatched_moves)?;
            d.set_item("engine_s", r.stats.engine_ns as f64 / 1e9)?;
            d.set_item("encode_s", r.stats.encode_ns as f64 / 1e9)?;
            d.set_item("tree_s", r.stats.tree_ns as f64 / 1e9)?;
            d.set_item("build_s", r.build_ns as f64 / 1e9)?;
            out.append(d)?;
        }
        Ok(out)
    }

    /// Seconds inside `requests`, on the caller's clock: all of Rust's wall time.
    #[getter]
    fn wall_s(&self) -> f64 {
        self.job.wall_ns as f64 / 1e9
    }

    /// Observations asked about, over all batches, and how many batches.
    #[getter]
    fn requests_total(&self) -> u64 {
        self.job.requests_total
    }

    #[getter]
    fn batches(&self) -> u64 {
        self.job.batches
    }
}
