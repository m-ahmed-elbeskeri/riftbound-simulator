//! The harness command line, shared by the `rb-diff` binary and by
//! `tests/harness.rs` (which porting agents use, because test binaries get a
//! name of their own per checkout and a shared target directory cannot mix
//! them up).
//!
//! ```text
//! cargo run -p rb-diff --release -- golden [--dir ../port/golden] [--file NAME] [--show N] [--report PATH]
//! cargo run -p rb-diff --release -- traces [--dir ../port/traces] [--show N] [--report PATH]
//! cargo run -p rb-diff --release -- states [--dir ../port/golden] [--show N]
//! ```
//!
//! Prints how many scenarios (or traces) pass, stop at a stub that is not
//! ported yet, or differ; which stubs block the most; and the first N
//! differences in full. The report is JSON, one entry per scenario or trace.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::golden::{run_file, ScenarioResult};
use crate::traces::run_trace;
use crate::{quiet_panics, Outcome};

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn jsonl(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
        .collect();
    files.sort();
    files
}

/// The stub a `todo!()` message names, without the boilerplate.
fn stub_of(at: &str) -> String {
    at.trim_start_matches("not yet implemented: ").trim_start_matches("port ").to_owned()
}

fn print_outcome(label: &str, o: &Outcome) {
    if let Outcome::Mismatch { step, what, expected, got, detail } = o {
        println!("\n--- {label}\n    step {step}: {what}\n    expected: {expected}\n    got:      {got}");
        for line in detail.iter().take(40) {
            println!("      {line}");
        }
    }
}

/// The harness with these arguments (`args[0]` is the program name, as
/// `std::env::args` gives it).
pub fn run(args: Vec<String>) {
    let mode = args.get(1).cloned().unwrap_or_else(|| "golden".into());
    let show: usize = arg(&args, "--show").and_then(|s| s.parse().ok()).unwrap_or(5);
    let report = arg(&args, "--report");
    quiet_panics();

    let mut blocking: BTreeMap<String, usize> = BTreeMap::new();
    let mut counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut shown = 0;

    match mode.as_str() {
        "golden" => {
            let dir = PathBuf::from(arg(&args, "--dir").unwrap_or_else(|| "../port/golden".into()));
            let only = arg(&args, "--file");
            let mut all: Vec<ScenarioResult> = Vec::new();
            for file in jsonl(&dir) {
                if let Some(name) = &only {
                    if !file.file_name().unwrap().to_string_lossy().starts_with(name.as_str()) {
                        continue;
                    }
                }
                all.extend(run_file(&file));
            }
            let mut by_module: BTreeMap<String, [usize; 3]> = BTreeMap::new();
            for r in &all {
                *counts.entry(r.outcome.label()).or_default() += 1;
                let slot = match r.outcome {
                    Outcome::Pass { .. } => 0,
                    Outcome::Unported { .. } => 1,
                    Outcome::Mismatch { .. } => 2,
                };
                for m in &r.modules {
                    by_module.entry(m.clone()).or_default()[slot] += 1;
                }
                if let Outcome::Unported { at, .. } = &r.outcome {
                    *blocking.entry(stub_of(at)).or_default() += 1;
                }
                if shown < show && matches!(r.outcome, Outcome::Mismatch { .. }) {
                    print_outcome(&format!("{} > {} #{}", r.file, r.test, r.index), &r.outcome);
                    shown += 1;
                }
            }
            println!("\ngolden scenarios: {} (pass {}, unported {}, mismatch {})", all.len(), counts.get("pass").unwrap_or(&0), counts.get("unported").unwrap_or(&0), counts.get("mismatch").unwrap_or(&0));
            println!("by port-order module (pass / unported / mismatch):");
            for (m, [p, u, x]) in &by_module {
                println!("  {m:<24} {p:>6} {u:>6} {x:>6}");
            }
            if let Some(path) = report {
                std::fs::write(&path, serde_json::to_string_pretty(&all).unwrap()).unwrap();
            }
        }
        "traces" => {
            let dir = PathBuf::from(arg(&args, "--dir").unwrap_or_else(|| "../port/traces".into()));
            let mut all = Vec::new();
            for file in jsonl(&dir) {
                let name = file.file_name().unwrap().to_string_lossy().to_string();
                let o = run_trace(&file);
                *counts.entry(o.label()).or_default() += 1;
                if let Outcome::Unported { at, .. } = &o {
                    *blocking.entry(stub_of(at)).or_default() += 1;
                }
                if shown < show && matches!(o, Outcome::Mismatch { .. }) {
                    print_outcome(&name, &o);
                    shown += 1;
                }
                all.push(serde_json::json!({ "trace": name, "outcome": o }));
            }
            println!("\ntraces: {} (pass {}, unported {}, mismatch {})", all.len(), counts.get("pass").unwrap_or(&0), counts.get("unported").unwrap_or(&0), counts.get("mismatch").unwrap_or(&0));
            if let Some(path) = report {
                std::fs::write(&path, serde_json::to_string_pretty(&all).unwrap()).unwrap();
            }
        }
        "states" => {
            // Hash every recorded state (golden starting states) in Rust: checks
            // the summary and the layer reads without any action code.
            let dir = PathBuf::from(arg(&args, "--dir").unwrap_or_else(|| "../port/golden".into()));
            let mut total = 0;
            for file in jsonl(&dir) {
                for (label, o) in crate::golden::check_states(&file) {
                    total += 1;
                    *counts.entry(o.label()).or_default() += 1;
                    if let Outcome::Unported { at, .. } = &o {
                        *blocking.entry(stub_of(at)).or_default() += 1;
                    }
                    if shown < show && matches!(o, Outcome::Mismatch { .. }) {
                        print_outcome(&label, &o);
                        shown += 1;
                    }
                }
            }
            println!("\nstates: {total} (pass {}, unported {}, mismatch {})", counts.get("pass").unwrap_or(&0), counts.get("unported").unwrap_or(&0), counts.get("mismatch").unwrap_or(&0));
        }
        other => {
            eprintln!("unknown mode {other}: use golden, traces or states");
            std::process::exit(2);
        }
    }

    if !blocking.is_empty() {
        let mut top: Vec<(String, usize)> = blocking.into_iter().collect();
        top.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        println!("unported stubs reached first (how many stop there):");
        for (stub, n) in top.iter().take(25) {
            println!("  {n:>6}  {stub}");
        }
    }
}
