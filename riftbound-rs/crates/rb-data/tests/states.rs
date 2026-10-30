//! Every game state and action the TypeScript engine has recorded loads into
//! the generated types and serializes back identical: the golden scenarios
//! (`port/golden/*.jsonl`, `port/GOLDEN.md`) and the traces
//! (`port/traces/*.jsonl`, `port/REFEREE.md` section 4). Both are generated,
//! not committed; a missing folder is reported and skipped.

use std::path::{Path, PathBuf};

use rb_data::{Action, GameState};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

fn port_dir(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../port").join(name)
}

fn jsonl_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = match std::fs::read_dir(dir) {
        Ok(entries) => entries.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect(),
        Err(_) => Vec::new(),
    };
    files.sort();
    files
}

#[derive(Default)]
struct Tally {
    checked: usize,
    failures: Vec<String>,
}

impl Tally {
    fn check<T: DeserializeOwned + Serialize>(&mut self, what: &str, value: &Value) {
        self.checked += 1;
        if self.failures.len() >= 20 {
            return;
        }
        match serde_json::from_value::<T>(value.clone()) {
            Err(e) => self.failures.push(format!("{what}: does not load: {e}")),
            Ok(parsed) => {
                let back = serde_json::to_value(&parsed).unwrap();
                if &back != value {
                    self.failures.push(format!("{what}: changed on the way back\n  in:  {}\n  out: {}", trim(value), trim(&back)));
                }
            }
        }
    }

    fn assert_clean(&self, kind: &str) {
        assert!(self.failures.is_empty(), "{kind}: {} failures (first 20 shown) out of {} checked:\n{}", self.failures.len(), self.checked, self.failures.join("\n"));
    }
}

fn trim(v: &Value) -> String {
    let s = v.to_string();
    if s.len() > 600 {
        format!("{}...", &s[..600])
    } else {
        s
    }
}

fn lines(path: &Path) -> Vec<Value> {
    let text = std::fs::read_to_string(path).unwrap();
    text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[test]
fn golden_states_and_actions_round_trip() {
    let files = jsonl_files(&port_dir("golden"));
    if files.is_empty() {
        eprintln!("port/golden has no scenarios: export them (port/GOLDEN.md) to run this test");
        return;
    }
    let (mut states, mut actions) = (Tally::default(), Tally::default());
    for file in &files {
        let name = file.file_name().unwrap().to_string_lossy().to_string();
        for line in lines(file) {
            match line["type"].as_str() {
                Some("state") => states.check::<GameState>(&format!("{name} state {}", line["h"]), &line["state"]),
                Some("test") => {
                    for scenario in line["scenarios"].as_array().into_iter().flatten() {
                        for step in scenario["steps"].as_array().into_iter().flatten() {
                            if let Some(action) = step.get("action") {
                                actions.check::<Action>(&format!("{name} {}", line["name"]), action);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    eprintln!("golden: {} states and {} actions from {} files", states.checked, actions.checked, files.len());
    states.assert_clean("golden states");
    actions.assert_clean("golden actions");
}

#[test]
fn trace_states_and_actions_round_trip() {
    let files = jsonl_files(&port_dir("traces"));
    if files.is_empty() {
        eprintln!("port/traces has no traces: record them (port/CORE.md) to run this test");
        return;
    }
    let (mut states, mut actions) = (Tally::default(), Tally::default());
    for file in &files {
        let name = file.file_name().unwrap().to_string_lossy().to_string();
        for line in lines(file) {
            match line["type"].as_str() {
                Some("start") | Some("snapshot") => states.check::<GameState>(&format!("{name} {} {}", line["type"], line["i"]), &line["state"]),
                Some("step") => {
                    for action in line["actions"].as_array().into_iter().flatten() {
                        actions.check::<Action>(&format!("{name} step {}", line["i"]), action);
                    }
                }
                _ => {}
            }
        }
    }
    eprintln!("traces: {} states and {} actions from {} files", states.checked, actions.checked, files.len());
    states.assert_clean("trace states");
    actions.assert_clean("trace actions");
}
