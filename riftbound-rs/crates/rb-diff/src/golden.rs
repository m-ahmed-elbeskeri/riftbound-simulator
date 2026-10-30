//! Golden scenarios (`port/GOLDEN.md`): the engine tests' own states and
//! actions with the TypeScript engine's answers, replayed on `rb-engine`.

use std::collections::HashMap;
use std::path::Path;

use rb_core::hash_of;
use rb_data::{Action, ActionResult, GameState, PlayerId};
use serde_json::Value;

use crate::legal::summarize_options;
use crate::summary::{is_unported, state_hash, summarize, Unported};
use crate::{guarded, Outcome};

/// One scenario's result, with where it came from.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ScenarioResult {
    pub file: String,
    pub test: String,
    pub index: usize,
    pub modules: Vec<String>,
    pub outcome: Outcome,
}

fn s(v: &Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), str::to_owned)
}

fn unported(step: usize, at: String) -> Outcome {
    Outcome::Unported { step, at }
}

fn mismatch(step: usize, what: &str, expected: impl Into<String>, got: impl Into<String>, detail: Vec<String>) -> Outcome {
    Outcome::Mismatch { step, what: what.to_owned(), expected: expected.into(), got: got.into(), detail }
}

fn hash_or_unported(state: &GameState, step: usize) -> Result<String, Outcome> {
    match guarded(|| state_hash(state)) {
        Ok(Ok(h)) => Ok(h),
        Ok(Err(Unported(at))) => Err(unported(step, at)),
        Err(msg) if is_unported(&msg) => Err(unported(step, msg)),
        Err(msg) => Err(mismatch(step, "summary panicked", "a summary", msg, vec![])),
    }
}

/// Replay one scenario from its starting state.
pub fn run_scenario(initial: &GameState, scenario: &Value) -> Outcome {
    let mut state = initial.clone();
    let steps = scenario["steps"].as_array().cloned().unwrap_or_default();
    let last_action = steps.iter().rposition(|st| st.get("action").is_some());
    for (i, step) in steps.iter().enumerate() {
        if let Some(player) = step.get("legal") {
            let player: PlayerId = match serde_json::from_value(player.clone()) {
                Ok(p) => p,
                Err(e) => return mismatch(i, "legal player", s(player), e.to_string(), vec![]),
            };
            let options = match guarded(|| rb_engine::legal::legal_actions(&state, &player)) {
                Ok(o) => o,
                Err(msg) if is_unported(&msg) => return unported(i, msg),
                Err(msg) => return mismatch(i, "legalActions panicked", "a list", msg, vec![]),
            };
            let (summary, items) = summarize_options(&options);
            let want = (step["n"].as_u64().unwrap_or(0) as usize, s(&step["h"]), s(&step["o"]));
            if (summary.n, summary.h.clone(), summary.o.clone()) != want {
                let what = if summary.h == want.1 { "legalActions order" } else { "legalActions" };
                return mismatch(i, what, format!("n={} h={} o={}", want.0, want.1, want.2), format!("n={} h={} o={}", summary.n, summary.h, summary.o), items.into_iter().take(40).collect());
            }
            continue;
        }
        let action: Action = match serde_json::from_value(step["action"].clone()) {
            Ok(a) => a,
            Err(e) => return mismatch(i, "action does not load", s(&step["action"]), e.to_string(), vec![]),
        };
        let result = guarded(|| rb_engine::actions::apply_action(&state, &action));
        match (result, step) {
            (Err(msg), _) if is_unported(&msg) => return unported(i, msg),
            (Err(msg), st) if st.get("throws").is_some() => {
                if msg != s(&st["throws"]) {
                    return mismatch(i, "throw message", s(&st["throws"]), msg, vec![]);
                }
            }
            (Err(msg), st) => return mismatch(i, "panicked", expected_of(st), msg, vec![]),
            (Ok(_), st) if st.get("throws").is_some() => return mismatch(i, "did not throw", s(&st["throws"]), "returned", vec![]),
            (Ok(ActionResult::Rejected(r)), st) => {
                let reason = s(&serde_json::to_value(&r.reason).unwrap());
                if st["ok"] != Value::Bool(false) {
                    return mismatch(i, "rejected", "accepted", reason, vec![]);
                }
                if reason != s(&st["reason"]) {
                    return mismatch(i, "rejection reason", s(&st["reason"]), reason, vec![]);
                }
            }
            (Ok(ActionResult::Ok(ok)), st) => {
                if st["ok"] != Value::Bool(true) {
                    return mismatch(i, "accepted", format!("rejected: {}", s(&st["reason"])), "accepted", vec![]);
                }
                let h = match hash_or_unported(&ok.state, i) {
                    Ok(h) => h,
                    Err(o) => return o,
                };
                if h != s(&st["h"]) {
                    let detail = if Some(i) == last_action { diff_with_final(&ok.state, &scenario["final"]) } else { vec!["(the TypeScript summary is recorded only for the scenario's last state; replay it with golden-verify to see this one)".into()] };
                    return mismatch(i, "state", s(&st["h"]), h, detail);
                }
                let ev = hash_of(&ok.events);
                if ev != s(&st["ev"]) {
                    return mismatch(i, "events", s(&st["ev"]), ev, vec![serde_json::to_string(&ok.events).unwrap_or_default()]);
                }
                state = ok.state;
            }
        }
    }
    match hash_or_unported(&state, steps.len()) {
        Ok(h) if h == s(&scenario["finalHash"]) => Outcome::Pass { steps: steps.len() },
        Ok(h) => mismatch(steps.len(), "final state", s(&scenario["finalHash"]), h, diff_with_final(&state, &scenario["final"])),
        Err(o) => o,
    }
}

fn expected_of(step: &Value) -> String {
    if step["ok"] == Value::Bool(true) {
        "accepted".into()
    } else if step["ok"] == Value::Bool(false) {
        format!("rejected: {}", s(&step["reason"]))
    } else {
        "?".into()
    }
}

fn diff_with_final(state: &GameState, ts_summary: &Value) -> Vec<String> {
    match summarize(state) {
        Ok(ours) => crate::traces::diff_values(ts_summary, &ours, 60),
        Err(Unported(at)) => vec![format!("(no Rust summary: {at})")],
    }
}

/// Every starting state in one golden file, hashed in Rust and compared with
/// the TypeScript hash it was recorded with. Needs no action code, only the
/// summary and the layer reads it makes (Might, keywords, controller).
pub fn check_states(path: &Path) -> Vec<(String, Outcome)> {
    let file = path.file_name().unwrap().to_string_lossy().to_string();
    let text = std::fs::read_to_string(path).unwrap();
    let mut out = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let v: Value = serde_json::from_str(line).unwrap();
        if v["type"] != "state" {
            continue;
        }
        let want = s(&v["h"]);
        let state: GameState = serde_json::from_value(v["state"].clone()).expect("golden state loads");
        let outcome = match hash_or_unported(&state, 0) {
            Ok(h) if h == want => Outcome::Pass { steps: 0 },
            Ok(h) => mismatch(0, "state", want, h, vec![]),
            Err(o) => o,
        };
        out.push((format!("{file} state {}", s(&v["h"])), outcome));
    }
    out
}

/// Every scenario in one golden file.
pub fn run_file(path: &Path) -> Vec<ScenarioResult> {
    let file = path.file_name().unwrap().to_string_lossy().to_string();
    let text = std::fs::read_to_string(path).unwrap();
    let mut states: HashMap<String, Value> = HashMap::new();
    let mut parsed: HashMap<String, GameState> = HashMap::new();
    let mut out = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let v: Value = serde_json::from_str(line).unwrap();
        match v["type"].as_str() {
            Some("state") => {
                states.insert(s(&v["h"]), v["state"].clone());
            }
            Some("test") => {
                let test = s(&v["name"]);
                for (index, scenario) in v["scenarios"].as_array().into_iter().flatten().enumerate() {
                    let modules = scenario["tags"]["modules"].as_array().map(|m| m.iter().map(s).collect()).unwrap_or_default();
                    let initial = s(&scenario["initial"]);
                    if !parsed.contains_key(&initial) {
                        let state: GameState = serde_json::from_value(states[&initial].clone()).expect("golden state loads (rb-data tests/states.rs)");
                        parsed.insert(initial.clone(), state);
                    }
                    let outcome = run_scenario(&parsed[&initial], scenario);
                    out.push(ScenarioResult { file: file.clone(), test: test.clone(), index, modules, outcome });
                }
            }
            _ => {}
        }
    }
    out
}
