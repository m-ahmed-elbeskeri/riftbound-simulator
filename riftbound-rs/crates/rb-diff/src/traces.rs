//! Traces (`port/REFEREE.md` section 4): whole games the TypeScript engine
//! played, replayed action by action on `rb-engine`, and the summary diff.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rb_core::canon_value;
use rb_data::{Action, ActionResult, GameState, PlayerId};
use serde_json::Value;

use crate::legal::summarize_options;
use crate::summary::{is_unported, state_hash, Unported};
use crate::{guarded, Outcome};

fn s(v: &Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), str::to_owned)
}

fn short(v: Option<&Value>) -> String {
    match v {
        None => "(absent)".into(),
        Some(v) => {
            let t = canon_value(v);
            if t.len() > 160 {
                format!("{}... ({} chars)", &t[..t.char_indices().nth(160).map_or(t.len(), |(i, _)| i)], t.len())
            } else {
                t
            }
        }
    }
}

fn key_of(v: &Value) -> Option<String> {
    let o = v.as_object()?;
    ["id", "cardId", "battlefield"].iter().find_map(|k| o.get(*k).and_then(Value::as_str).map(str::to_owned))
}

/// Where two summaries (or any JSON values) differ, one line per leaf:
/// `diffSummaries` in `engine/referee/summary.ts`. Arrays of objects with an
/// id are matched by id, and a difference in order alone is said so.
pub fn diff_values(a: &Value, b: &Value, limit: usize) -> Vec<String> {
    let mut out = Vec::new();
    walk(Some(a), Some(b), "", &mut out, limit);
    if out.len() >= limit {
        out.push(format!("... (stopped at {limit} lines)"));
    }
    out
}

fn walk(x: Option<&Value>, y: Option<&Value>, path: &str, out: &mut Vec<String>, limit: usize) {
    if out.len() >= limit {
        return;
    }
    let p = if path.is_empty() { "(root)" } else { path };
    let (x, y) = match (x, y) {
        (Some(x), Some(y)) => (x, y),
        (None, None) => return,
        (x, y) => {
            out.push(format!("{p}: {} -> {}", short(x), short(y)));
            return;
        }
    };
    if canon_value(x) == canon_value(y) {
        return;
    }
    match (x, y) {
        (Value::Array(xa), Value::Array(ya)) => {
            let kx: Vec<Option<String>> = xa.iter().map(key_of).collect();
            let ky: Vec<Option<String>> = ya.iter().map(key_of).collect();
            let unique = |k: &[Option<String>]| k.iter().all(Option::is_some) && k.iter().collect::<HashSet<_>>().len() == k.len();
            if unique(&kx) && unique(&ky) && (!xa.is_empty() || !ya.is_empty()) {
                let ix: HashMap<&String, usize> = kx.iter().enumerate().map(|(i, k)| (k.as_ref().unwrap(), i)).collect();
                let iy: HashMap<&String, usize> = ky.iter().enumerate().map(|(i, k)| (k.as_ref().unwrap(), i)).collect();
                for k in kx.iter().flatten() {
                    if !iy.contains_key(k) {
                        out.push(format!("{path}[{k}]: removed (was {})", short(Some(&xa[ix[k]]))));
                    }
                }
                for k in ky.iter().flatten() {
                    if !ix.contains_key(k) {
                        out.push(format!("{path}[{k}]: added {}", short(Some(&ya[iy[k]]))));
                    }
                }
                let common: Vec<&String> = kx.iter().flatten().filter(|k| iy.contains_key(k)).collect();
                let common_y: Vec<&String> = ky.iter().flatten().filter(|k| ix.contains_key(k)).collect();
                if common != common_y {
                    out.push(format!("{path}: order {} -> {}", common.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(","), common_y.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(",")));
                }
                for k in common {
                    walk(Some(&xa[ix[k]]), Some(&ya[iy[k]]), &format!("{path}[{k}]"), out, limit);
                }
                return;
            }
            if xa.len() != ya.len() {
                out.push(format!("{path}.length: {} -> {}", xa.len(), ya.len()));
            }
            for i in 0..xa.len().max(ya.len()) {
                walk(xa.get(i), ya.get(i), &format!("{path}[{i}]"), out, limit);
                if out.len() >= limit {
                    return;
                }
            }
        }
        (Value::Object(xo), Value::Object(yo)) => {
            let mut keys: Vec<&String> = xo.keys().chain(yo.keys()).collect::<HashSet<_>>().into_iter().collect();
            keys.sort();
            for k in keys {
                let next = if path.is_empty() { k.clone() } else { format!("{path}.{k}") };
                walk(xo.get(k), yo.get(k), &next, out, limit);
            }
        }
        _ => out.push(format!("{p}: {} -> {}", short(Some(x)), short(Some(y)))),
    }
}

/// One trace replayed: every action must be accepted with the same state hash
/// after it, and the engine's legal actions at each decision must match.
pub fn run_trace(path: &Path) -> Outcome {
    let text = std::fs::read_to_string(path).unwrap();
    let mut state: Option<GameState> = None;
    let mut snapshots: HashMap<u64, Value> = HashMap::new();
    let lines: Vec<Value> = text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect();
    for line in &lines {
        if line["type"] == "snapshot" {
            snapshots.insert(line["i"].as_u64().unwrap(), line["state"].clone());
        }
    }
    let mut steps = 0;
    for line in &lines {
        match line["type"].as_str() {
            Some("start") => {
                let st: GameState = serde_json::from_value(line["state"].clone()).expect("trace state loads");
                if let Err(o) = check_hash(&st, &line["h"], 0, None) {
                    return o;
                }
                if let Err(o) = check_legal(&st, &line["actor"], &line["la"], 0) {
                    return o;
                }
                state = Some(st);
            }
            Some("step") => {
                let i = line["i"].as_u64().unwrap() as usize;
                let mut st = state.take().expect("a start line first");
                let actions = line["actions"].as_array().cloned().unwrap_or_default();
                let hashes = line["h"].as_array().cloned().unwrap_or_default();
                for (k, (a, h)) in actions.iter().zip(hashes.iter()).enumerate() {
                    let action: Action = serde_json::from_value(a.clone()).expect("trace action loads");
                    match guarded(|| rb_engine::actions::apply_action(&st, &action)) {
                        Err(msg) if is_unported(&msg) => return Outcome::Unported { step: i, at: msg },
                        Err(msg) => return Outcome::Mismatch { step: i, what: format!("action {k} panicked"), expected: "accepted".into(), got: msg, detail: vec![canon_value(a)] },
                        Ok(ActionResult::Rejected(r)) => {
                            return Outcome::Mismatch { step: i, what: format!("action {k} rejected"), expected: "accepted".into(), got: s(&serde_json::to_value(&r.reason).unwrap()), detail: vec![canon_value(a)] }
                        }
                        Ok(ActionResult::Ok(ok)) => {
                            let last = k + 1 == actions.len();
                            if let Err(o) = check_hash(&ok.state, h, i, if last { snapshots.get(&(i as u64)) } else { None }) {
                                return o;
                            }
                            st = ok.state;
                        }
                    }
                }
                if !line["next"].is_null() {
                    if let Err(o) = check_legal(&st, &line["next"], &line["la"], i) {
                        return o;
                    }
                }
                state = Some(st);
                steps = i + 1;
            }
            _ => {}
        }
    }
    Outcome::Pass { steps }
}

fn check_hash(state: &GameState, want: &Value, step: usize, snapshot: Option<&Value>) -> Result<(), Outcome> {
    match guarded(|| state_hash(state)) {
        Ok(Ok(h)) if h == s(want) => Ok(()),
        Ok(Ok(h)) => {
            // A snapshot is the raw TypeScript state at this step: diff the raw states.
            let detail = match snapshot {
                Some(ts_state) => diff_values(ts_state, &serde_json::to_value(state).unwrap(), 60),
                None => vec!["(no snapshot at this step: the TypeScript state is kept every 25 steps)".into()],
            };
            Err(Outcome::Mismatch { step, what: "state".into(), expected: s(want), got: h, detail })
        }
        Ok(Err(Unported(at))) => Err(Outcome::Unported { step, at }),
        Err(msg) if is_unported(&msg) => Err(Outcome::Unported { step, at: msg }),
        Err(msg) => Err(Outcome::Mismatch { step, what: "summary panicked".into(), expected: "a summary".into(), got: msg, detail: vec![] }),
    }
}

fn check_legal(state: &GameState, actor: &Value, want: &Value, step: usize) -> Result<(), Outcome> {
    let player: PlayerId = serde_json::from_value(actor.clone()).expect("actor is a player id");
    let options = match guarded(|| rb_engine::legal::legal_actions(state, &player)) {
        Ok(o) => o,
        Err(msg) if is_unported(&msg) => return Err(Outcome::Unported { step, at: msg }),
        Err(msg) => return Err(Outcome::Mismatch { step, what: "legalActions panicked".into(), expected: "a list".into(), got: msg, detail: vec![] }),
    };
    let (summary, items) = summarize_options(&options);
    if summary.n as u64 == want["n"].as_u64().unwrap_or(0) && summary.h == s(&want["h"]) && summary.o == s(&want["o"]) {
        Ok(())
    } else {
        Err(Outcome::Mismatch {
            step,
            what: if summary.h == s(&want["h"]) { "legalActions order".into() } else { "legalActions".into() },
            expected: format!("n={} h={} o={}", want["n"], s(&want["h"]), s(&want["o"])),
            got: format!("n={} h={} o={}", summary.n, summary.h, summary.o),
            detail: items.into_iter().take(40).collect(),
        })
    }
}
