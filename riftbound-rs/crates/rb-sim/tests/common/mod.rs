//! What the tests share. Generated test data (`port/traces`) lives only in the
//! main checkout, so it is looked for up the tree from this crate: a worktree
//! sits inside the main checkout.
#![allow(dead_code)]

use std::path::{Path, PathBuf};

use rb_data::{Action, PlayerId};
use rb_sim::Move;
use serde_json::Value;

/// `port/<name>` in the nearest checkout that has it with files in.
pub fn port_data(name: &str) -> Option<PathBuf> {
    Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().map(|dir| dir.join("port").join(name)).find(|dir| std::fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_some()))
}

/// `Some(n)` when a debug build should stop at n, because the engine is about
/// 30x slower unoptimized; `RB_SIM_ALL=1` or an optimized profile runs all.
pub fn debug_limit(n: usize) -> Option<usize> {
    if cfg!(debug_assertions) && std::env::var_os("RB_SIM_ALL").is_none() {
        Some(n)
    } else {
        None
    }
}

/// A legal-move summary (`port/REFEREE.md` section 3) against a trace's `lm`.
pub fn check_lm(moves: &[Move], want: &Value, at: &str) -> Result<(), String> {
    let lists: Vec<&Vec<Action>> = moves.iter().map(|m| &m.actions).collect();
    let (got, items) = rb_diff::legal::summarize_options(&lists);
    if got.n as u64 == want["n"].as_u64().unwrap() && got.h == want["h"].as_str().unwrap() && got.o == want["o"].as_str().unwrap() {
        return Ok(());
    }
    let what = if got.h == want["h"].as_str().unwrap() { "order" } else { "set" };
    Err(format!("{at}: legal moves differ ({what}): expected n={} h={} o={}, got n={} h={} o={}\n  {}", want["n"], want["h"], want["o"], got.n, got.h, got.o, items.join("\n  ")))
}

pub fn player(v: &Value) -> Option<PlayerId> {
    serde_json::from_value(v.clone()).ok()
}
