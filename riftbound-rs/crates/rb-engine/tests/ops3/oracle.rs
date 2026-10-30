//! The TypeScript oracle's answers for `abilities_ops_3.rs`, checked case by
//! case. A test module of `abilities_ops_3.rs`, kept here beside its data:
//! `fixture.json`, written by `gen-fixture.ts` from the `executeEffect` calls
//! the TypeScript engine makes while replaying the golden scenarios (how to
//! run it, and the encoding, are in that file).
//!
//! Each case calls `execute_effect` (TypeScript's `executeEffect`, not
//! `execute`, so `forgetDeparted` is not part of the comparison at the top
//! level) and compares the whole outcome: state, events and pause.
//!
//! A case that reaches a stub another part has not ported yet (a `todo!()`)
//! counts as unported, not as a failure, the way `rb-diff` counts it; the
//! test fails on any mismatch and prints the counts. Rerun it after a merge:
//! the unported cases then check the rest.

use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde::Deserialize;
use serde_json::Value;

use crate::abilities_effects::execute_effect;
use crate::prelude::*;

#[derive(Deserialize)]
struct Fixture {
    format: String,
    bases: Vec<Value>,
    cases: Vec<Case>,
    reached: Vec<String>,
}

#[derive(Deserialize)]
struct Case {
    op: String,
    sig: String,
    b: usize,
    s: Value,
    e: Value,
    c: Value,
    r: Value,
    #[serde(default)]
    syn: bool,
}

fn load() -> Fixture {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/ops3/fixture.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "ops3-oracle/1");
    fixture
}

/// A `{ "$diff": { changed, removed } }` against `from` (top-level fields; a
/// record as `{ "$rec": { keys, set } }`), as JSON.
fn undiff(diff: &Value, from: &Value) -> Value {
    let mut full = from.clone();
    let fields = full.as_object_mut().expect("a state is an object");
    for (key, value) in diff["changed"].as_object().expect("changed") {
        if let Some(rec) = value.get("$rec") {
            let old = fields.get(key).cloned().unwrap_or(Value::Null);
            let set = rec["set"].as_object().expect("set");
            let mut out = serde_json::Map::new();
            for k in rec["keys"].as_array().expect("keys") {
                let k = k.as_str().expect("a key");
                let v = set.get(k).cloned().unwrap_or_else(|| old.get(k).cloned().expect("a kept entry is in the old record"));
                out.insert(k.to_owned(), v);
            }
            fields.insert(key.clone(), Value::Object(out));
        } else {
            fields.insert(key.clone(), value.clone());
        }
    }
    for key in diff["removed"].as_array().expect("removed") {
        fields.shift_remove(key.as_str().expect("a field name"));
    }
    full
}

/// Where two JSON texts first differ, with some context.
fn first_difference(wanted: &str, got: &str) -> String {
    let at = wanted.bytes().zip(got.bytes()).position(|(a, b)| a != b).unwrap_or(wanted.len().min(got.len()));
    let from = at.saturating_sub(200);
    let window = |text: &str| {
        let start = (from..=at.min(text.len())).find(|i| text.is_char_boundary(*i)).unwrap_or(0);
        let end = (at + 200).min(text.len());
        let end = (end..=text.len()).find(|i| text.is_char_boundary(*i)).unwrap_or(text.len());
        text[start..end].to_owned()
    };
    format!("differ at byte {at}\n     expected …{}…\n     got      …{}…", window(wanted), window(got))
}

/// Runs one recorded call in Rust and compares the outcome, as JSON text:
/// both sides go through the same type, so struct field order is the same,
/// and a record's key order (an `IndexMap`) is compared as well, which value
/// equality would not.
fn run_case(case: &Case, base: &Value) -> Result<(), String> {
    let input = undiff(&case.s["$diff"], base);
    let state: GameState = serde_json::from_value(input.clone()).map_err(|e| format!("input state does not parse: {e}"))?;
    let effect: Effect = serde_json::from_value(case.e.clone()).map_err(|e| format!("effect does not parse: {e}"))?;
    let context: EffectContext = serde_json::from_value(case.c.clone()).map_err(|e| format!("context does not parse: {e}"))?;
    let actual = execute_effect(&state, &effect, &context);
    if let Some(message) = case.r.get("$throws") {
        return Err(format!("expected a throw ({message}), got an outcome"));
    }
    let mut expected = case.r.clone();
    expected["state"] = undiff(&case.r["state"]["$diff"], &input);
    let wanted: EffectOutcome = serde_json::from_value(expected).map_err(|e| format!("expected outcome does not parse: {e}"))?;
    let wanted = serde_json::to_string(&wanted).unwrap();
    let got = serde_json::to_string(&actual).unwrap();
    if wanted == got {
        Ok(())
    } else {
        Err(first_difference(&wanted, &got))
    }
}

const UNPORTED: &str = "not yet implemented";

fn panic_text(payload: &Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "(non-string panic)".to_owned()
    }
}

#[derive(Default)]
struct OpCount {
    pass: usize,
    unported: usize,
    mismatch: usize,
}

#[test]
fn ops_3_match_the_typescript_oracle() {
    let fixture = load();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let mut by_op: BTreeMap<String, OpCount> = BTreeMap::new();
    let mut stops: BTreeMap<String, usize> = BTreeMap::new();
    let mut mismatches: Vec<String> = Vec::new();
    let (mut syn_pass, mut syn_total) = (0, 0);
    for (n, case) in fixture.cases.iter().enumerate() {
        let base = &fixture.bases[case.b];
        let verdict = match catch_unwind(AssertUnwindSafe(|| run_case(case, base))) {
            Ok(result) => result,
            Err(payload) => {
                let message = panic_text(&payload);
                if message.starts_with(UNPORTED) {
                    Err(message)
                } else {
                    match case.r.get("$throws").and_then(Value::as_str) {
                        Some(wanted) if wanted == message => Ok(()),
                        _ => Err(format!("panicked: {message}")),
                    }
                }
            }
        };
        let count = by_op.entry(case.op.clone()).or_default();
        if case.syn {
            syn_total += 1;
        }
        match verdict {
            Ok(()) => {
                count.pass += 1;
                if case.syn {
                    syn_pass += 1;
                }
            }
            Err(message) if message.starts_with(UNPORTED) => {
                count.unported += 1;
                *stops.entry(message).or_insert(0) += 1;
            }
            Err(message) => {
                count.mismatch += 1;
                mismatches.push(format!("{} case {n} [{}]{}: {message}", case.op, case.sig, if case.syn { " (synthetic)" } else { "" }));
            }
        }
    }
    std::panic::set_hook(previous);

    let pass: usize = by_op.values().map(|c| c.pass).sum();
    let unported: usize = by_op.values().map(|c| c.unported).sum();
    println!("ops-3 oracle: {} cases: {} pass, {} unported, {} mismatch ({} of the cases synthetic, {} of those pass)", fixture.cases.len(), pass, unported, mismatches.len(), syn_total, syn_pass);
    println!("ops the scenarios reach: {}", fixture.reached.len());
    for (op, c) in &by_op {
        println!("  {op}: {} pass, {} unported, {} mismatch", c.pass, c.unported, c.mismatch);
    }
    let mut stops: Vec<(String, usize)> = stops.into_iter().collect();
    stops.sort_by(|a, b| b.1.cmp(&a.1));
    for (at, n) in &stops {
        println!("  stops at {at}: {n}");
    }
    for m in mismatches.iter().take(40) {
        println!("MISMATCH {m}");
    }
    assert!(mismatches.is_empty(), "{} oracle mismatches", mismatches.len());
}
