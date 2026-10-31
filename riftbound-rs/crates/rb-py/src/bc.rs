//! What behaviour cloning needs from Python (plan/PLAN.md B4, `port/BC.md`): games a Rust bot
//! plays, every decision written to shards.

use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use pyo3::types::PyDict;
use rb_sim::bc_log::{self, LogConfig};
use rb_sim::MAX_STEPS;

use crate::deck_source;

/// Play `n_games` games with `spec` in both seats and write them to shards in `out`,
/// the games `VecEnv(n, seed=seed, decks=decks)` deals at those slots, episode 0. A
/// directory that already holds some of them goes on from there. Returns what was
/// written. Run from the repository root: paths in a spec are relative.
#[pyfunction]
#[pyo3(signature = (out, spec, n_games, seed=1, decks=None, first=0, threads=4, shard_games=250, source=None, noise=0.0, max_seconds=None, max_steps=MAX_STEPS, after=false))]
#[allow(clippy::too_many_arguments)]
pub fn log_games<'py>(py: Python<'py>, out: &str, spec: &str, n_games: usize, seed: i64, decks: Option<Bound<'py, PyAny>>, first: usize, threads: usize, shard_games: usize, source: Option<String>, noise: f64, max_seconds: Option<f64>, max_steps: usize, after: bool) -> PyResult<Bound<'py, PyDict>> {
    let draw = deck_source(decks)?;
    let config = LogConfig { out: out.into(), source: source.unwrap_or_else(|| spec.split(['@', ':']).next().unwrap_or("bot").to_owned()), spec: spec.to_owned(), base_seed: seed, first, games: n_games, threads, shard_games, max_steps, noise, max_seconds, after };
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
