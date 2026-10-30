//! The TypeScript oracle's answers for `abilities_ops_1.rs`, checked case by
//! case. A test module of `abilities_ops_1.rs`, kept here beside its data:
//! `fixture.json`, written by `gen-fixture.ts` from the `executeEffect` calls
//! the TypeScript engine makes while replaying the golden scenarios (how to run
//! it, and the encoding, are in that file).
//!
//! Each case runs `execute_effect` (the dispatcher, Void Hatchling's peek
//! included, as `executeEffect` is in TypeScript) on the recorded state, effect
//! and context, and compares the state, the events and the pause. A case that
//! reaches a stub another part has not ported yet (a `todo!()`) counts as
//! unported, not as a failure, the way `rb-diff` counts it; the test fails on
//! any mismatch and prints the counts per op. Rerun it after a merge: the
//! unported cases then check the rest.

use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde::Deserialize;
use serde_json::Value;

use crate::abilities_effects::execute_effect;
use crate::prelude::*;

#[derive(Deserialize)]
struct Fixture {
    format: String,
    ops: Vec<String>,
    calls: BTreeMap<String, u64>,
    table: Vec<Value>,
    bases: Vec<Value>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    sig: String,
    b: usize,
    s: Value,
    e: Effect,
    c: EffectContext,
    r: Value,
}

fn load() -> Fixture {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/ops1/fixture.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "ops1-oracle/1");
    // A base's `cards` are indices into `table`.
    for base in &mut fixture.bases {
        let cards = base["cards"].as_object_mut().expect("a base has cards");
        for card in cards.values_mut() {
            let at = card.as_u64().expect("an index into the table") as usize;
            *card = fixture.table[at].clone();
        }
    }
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

/// Runs one recorded call in Rust and compares: the outcome as JSON text, both
/// sides through `EffectOutcome`, so struct field order is the same and a
/// record's key order (an `IndexMap`) is compared as well, which value equality
/// would not.
fn run_case(case: &Case, base: &Value) -> Result<(), String> {
    let input_json = undiff(&case.s["$diff"], base);
    let state: GameState = serde_json::from_value(input_json.clone()).map_err(|e| format!("input state does not parse: {e}"))?;
    let actual = catch_unwind(AssertUnwindSafe(|| execute_effect(&state, &case.e, &case.c)));
    if let Some(message) = case.r.get("$throws") {
        let message = message.as_str().expect("a throw's message");
        return match actual {
            Ok(_) => Err(format!("expected a throw ({message}), got an outcome")),
            Err(payload) => {
                let text = panic_text(&payload);
                if text == message || text.starts_with(UNPORTED) {
                    if text.starts_with(UNPORTED) {
                        Err(text)
                    } else {
                        Ok(())
                    }
                } else {
                    Err(format!("expected the throw {message:?}, got {text:?}"))
                }
            }
        };
    }
    let actual = actual.map_err(|payload| panic_text(&payload))?;
    let mut expected = case.r.clone();
    expected["state"] = undiff(&case.r["state"]["$diff"], &input_json);
    let wanted: EffectOutcome = serde_json::from_value(expected).map_err(|e| format!("expected outcome does not parse: {e}"))?;
    let wanted = serde_json::to_string(&wanted).unwrap();
    let got = serde_json::to_string(&actual).unwrap();
    if wanted == got {
        Ok(())
    } else {
        Err(first_difference(&wanted, &got))
    }
}

#[derive(Default)]
struct Counts {
    pass: usize,
    unported: usize,
    mismatch: usize,
}

#[test]
fn ops_match_the_typescript_oracle() {
    let fixture = load();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let mut by_op: BTreeMap<String, Counts> = BTreeMap::new();
    let mut stops: BTreeMap<String, usize> = BTreeMap::new();
    let mut mismatches: Vec<String> = Vec::new();
    for (n, case) in fixture.cases.iter().enumerate() {
        let op = case.sig.split('|').next().expect("a signature names its op").to_owned();
        let counts = by_op.entry(op).or_default();
        match run_case(case, &fixture.bases[case.b]) {
            Ok(()) => counts.pass += 1,
            Err(message) if message.starts_with(UNPORTED) => {
                counts.unported += 1;
                *stops.entry(message).or_insert(0) += 1;
            }
            Err(message) => {
                counts.mismatch += 1;
                mismatches.push(format!("case {n} [{}]: {message}", case.sig));
            }
        }
    }
    std::panic::set_hook(previous);

    let (mut pass, mut unported, mut mismatch) = (0, 0, 0);
    println!("{:<26} {:>9} {:>6} {:>9} {:>9}", "op", "calls", "pass", "unported", "mismatch");
    for op in &fixture.ops {
        let calls = fixture.calls.get(op).copied().unwrap_or(0);
        let counts = by_op.get(op);
        let (p, u, m) = counts.map_or((0, 0, 0), |c| (c.pass, c.unported, c.mismatch));
        pass += p;
        unported += u;
        mismatch += m;
        println!("{op:<26} {calls:>9} {p:>6} {u:>9} {m:>9}");
    }
    let reached: Vec<&String> = fixture.ops.iter().filter(|op| !fixture.calls.contains_key(*op)).collect();
    println!("ops1 oracle: {} cases, {pass} pass, {unported} unported, {mismatch} mismatch", fixture.cases.len());
    println!("ops no golden scenario reaches: {reached:?}");
    let mut stops: Vec<(String, usize)> = stops.into_iter().collect();
    stops.sort_by(|a, b| b.1.cmp(&a.1));
    for (message, count) in stops.iter().take(25) {
        println!("  stopped {count:>4} at {message}");
    }
    for message in mismatches.iter().take(25) {
        println!("  MISMATCH {message}");
    }
    assert!(mismatches.is_empty(), "{} mismatches against the TypeScript oracle", mismatches.len());
}
