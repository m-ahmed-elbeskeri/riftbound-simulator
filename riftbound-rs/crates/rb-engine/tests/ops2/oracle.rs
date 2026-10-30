//! The TypeScript oracle's answers for `abilities_ops_2.rs`, checked case by
//! case. A test module of that file, kept here beside its data: `fixture.json`,
//! written by `gen-fixture.ts` from the calls `executeEffect` makes while the
//! TypeScript engine replays the golden scenarios (how to run it, and the
//! encoding, are in that file).
//!
//! Each case calls `execute_effect` on the recorded state, effect and context,
//! and compares the whole outcome: state (with record key order), events and
//! pause. A case that reaches a stub another part has not ported yet (a
//! `todo!()`) counts as unported, not as a failure, the way `rb-diff` counts
//! it; the test fails on any mismatch and prints the counts. Rerun it after a
//! merge: the unported cases then check the rest.
//!
//! `RB_OPS2_FIXTURE=<path>` reads another fixture than the committed one.

use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde::Deserialize;
use serde_json::Value;

use crate::abilities_effects::execute_effect;
use crate::prelude::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    format: String,
    pool: Vec<Value>,
    bases: Vec<Value>,
    cases: Vec<Case>,
    gaps: Vec<Case>,
    golden_calls: BTreeMap<String, u64>,
    unreached: Vec<String>,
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
}

const UNPORTED: &str = "not yet implemented";

fn load() -> Fixture {
    let path = std::env::var("RB_OPS2_FIXTURE").unwrap_or_else(|_| concat!(env!("CARGO_MANIFEST_DIR"), "/tests/ops2/fixture.json").to_owned());
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "ops2-oracle/1");
    let pool = std::mem::take(&mut fixture.pool);
    for base in &mut fixture.bases {
        unpack_cards(&mut base["cards"], &pool);
    }
    for case in fixture.cases.iter_mut().chain(fixture.gaps.iter_mut()) {
        unpack_diff(&mut case.s, &pool);
        if let Some(state) = case.r.get_mut("state") {
            unpack_diff(state, &pool);
        }
    }
    fixture
}

/// A `cards` record of pool indexes, written out.
fn unpack_cards(cards: &mut Value, pool: &[Value]) {
    for entry in cards.as_object_mut().expect("cards").values_mut() {
        let at = entry.as_u64().expect("a pool index") as usize;
        *entry = pool[at].clone();
    }
}

fn unpack_diff(diff: &mut Value, pool: &[Value]) {
    if let Some(set) = diff.pointer_mut("/$diff/changed/cards/$rec/set") {
        unpack_cards(set, pool);
    }
}

/// A `{ "$diff": { changed, removed } }` against `from` (top-level fields; a
/// record as `{ "$rec": { keys, set } }`), as JSON.
fn undiff(diff: &Value, from: &Value) -> Value {
    let diff = &diff["$diff"];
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
    let window = |text: &str| {
        let start = (at.saturating_sub(160)..=at.min(text.len())).find(|i| text.is_char_boundary(*i)).unwrap_or(0);
        let end = (at + 160).min(text.len());
        let end = (end..=text.len()).find(|i| text.is_char_boundary(*i)).unwrap_or(text.len());
        text[start..end].to_owned()
    };
    format!("differ at byte {at}\n     expected ...{}...\n     got      ...{}...", window(wanted), window(got))
}

fn panic_text(payload: &Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "(non-string panic)".to_owned()
    }
}

/// Runs one recorded call in Rust and compares the result. A panic is `Err` with its message.
fn run_case(case: &Case, base: &Value) -> Result<(), String> {
    let input = undiff(&case.s, base);
    let state: GameState = serde_json::from_value(input.clone()).map_err(|e| format!("input state does not parse: {e}"))?;
    let effect: Effect = serde_json::from_value(case.e.clone()).map_err(|e| format!("effect does not parse: {e}: {}", case.e))?;
    let context: EffectContext = serde_json::from_value(case.c.clone()).map_err(|e| format!("context does not parse: {e}"))?;
    let got = catch_unwind(AssertUnwindSafe(|| execute_effect(&state, &effect, &context)));
    let wanted_throw = case.r.get("$throws").and_then(Value::as_str);
    let got = match got {
        Ok(got) => got,
        Err(payload) => {
            let message = panic_text(&payload);
            if message.starts_with(UNPORTED) || wanted_throw == Some(message.as_str()) {
                return if message.starts_with(UNPORTED) { Err(message) } else { Ok(()) };
            }
            return Err(format!("panicked: {message}"));
        }
    };
    if let Some(message) = wanted_throw {
        return Err(format!("expected a throw ({message})"));
    }
    let mut expected = case.r.clone();
    expected["state"] = undiff(&case.r["state"], &input);
    let wanted: EffectOutcome = serde_json::from_value(expected).map_err(|e| format!("expected value does not parse: {e}"))?;
    let wanted = serde_json::to_string(&wanted).unwrap();
    let got = serde_json::to_string(&got).unwrap();
    if wanted == got {
        Ok(())
    } else {
        Err(first_difference(&wanted, &got))
    }
}

/// `{ ...effect, op: "takeFromTrash" }` carries `orCardType` at run time; the
/// generated `Effect::TakeFromTrash` has no such field (port/PORT-LOG.md,
/// ops-2). Fails until `abilities.ts` declares it and the types are regenerated.
#[test]
#[ignore = "needs orCardType on the generated takeFromTrash; see port/PORT-LOG.md, ops-2"]
fn take_from_trash_keeps_or_card_type() {
    let fixture = load();
    assert!(!fixture.gaps.is_empty());
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let results: Vec<String> = fixture.gaps.iter().filter_map(|case| run_case(case, &fixture.bases[case.b]).err().map(|m| format!("[{}]: {m}", case.sig))).collect();
    std::panic::set_hook(previous);
    assert!(results.is_empty(), "{}", results.join("\n"));
}

#[test]
fn ops_2_match_the_typescript_oracle() {
    let fixture = load();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let mut pass: BTreeMap<&str, usize> = BTreeMap::new();
    let mut unported: BTreeMap<&str, usize> = BTreeMap::new();
    let mut stops: BTreeMap<String, usize> = BTreeMap::new();
    let mut mismatches: Vec<String> = Vec::new();
    for (n, case) in fixture.cases.iter().enumerate() {
        match run_case(case, &fixture.bases[case.b]) {
            Ok(()) => *pass.entry(&case.op).or_insert(0) += 1,
            Err(message) if message.starts_with(UNPORTED) => {
                *unported.entry(&case.op).or_insert(0) += 1;
                *stops.entry(message).or_insert(0) += 1;
            }
            Err(message) => mismatches.push(format!("case {n} [{}]: {message}", case.sig)),
        }
    }
    std::panic::set_hook(previous);

    let passed: usize = pass.values().sum();
    let skipped: usize = unported.values().sum();
    println!("ops-2 oracle: {} cases: {passed} pass, {skipped} unported, {} mismatch", fixture.cases.len(), mismatches.len());
    for (op, calls) in &fixture.golden_calls {
        println!("  {op}: {calls} golden calls; pass {}, unported {}", pass.get(op.as_str()).unwrap_or(&0), unported.get(op.as_str()).unwrap_or(&0));
    }
    println!("no golden scenario reaches: {:?}", fixture.unreached);
    for op in &fixture.unreached {
        println!("  {op}: hand-made cases; pass {}, unported {}", pass.get(op.as_str()).unwrap_or(&0), unported.get(op.as_str()).unwrap_or(&0));
    }
    for (stop, n) in &stops {
        println!("  stops at {stop}: {n}");
    }
    for m in mismatches.iter().take(25) {
        println!("MISMATCH {m}");
    }
    assert!(mismatches.is_empty(), "{} oracle mismatches", mismatches.len());
}
