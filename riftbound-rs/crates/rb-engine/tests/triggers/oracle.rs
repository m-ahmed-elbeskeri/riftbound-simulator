//! The TypeScript oracle's answers for `triggers.rs`, `events.rs` and
//! `tasks.rs`, checked case by case. A test module of `triggers.rs` (so it
//! reaches the `pub(crate)` helpers), kept here beside its data:
//! `fixture.json`, written by `gen-fixture.ts` from the calls the TypeScript
//! engine makes while replaying the golden scenarios (how to run it, and the
//! encoding, are in that file).
//!
//! A case that reaches a stub another part has not ported yet (a `todo!()`)
//! counts as unported, not as a failure, the way `rb-diff` counts it; the
//! test fails on any mismatch and prints the counts. Rerun it after a merge:
//! the unported cases then check the rest.

use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::*;
use crate::events::exhausted_together;
use crate::tasks::*;

#[derive(Deserialize)]
struct Fixture {
    format: String,
    bases: Vec<Value>,
    cases: Vec<Case>,
    pool: Vec<PoolCase>,
}

#[derive(Deserialize)]
struct Case {
    f: String,
    sig: String,
    b: usize,
    a: Vec<Value>,
    r: Value,
    p: Option<Probes>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Probes {
    sources: String,
    source_count: usize,
    matches: String,
    echoes: Vec<i64>,
    per_event: Vec<Value>,
    here: Vec<i64>,
    note_moves: Value,
}

#[derive(Deserialize)]
struct PoolCase {
    card: String,
    adds: Vec<Option<bool>>,
}

fn load() -> Fixture {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/triggers/fixture.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "triggers-oracle/1");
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

/// A value written with its states as diffs against `from`, written out in full.
fn expand(value: &Value, from: &Value) -> Value {
    if let Some(diff) = value.get("$diff") {
        return undiff(diff, from);
    }
    if let Some(diff) = value.get("state").and_then(|s| s.get("$diff")) {
        let mut out = value.clone();
        out["state"] = undiff(diff, from);
        return out;
    }
    value.clone()
}

/// The result as the Rust type, compared as JSON text: both sides go through
/// the same type, so struct field order is the same, and a record's key order
/// (an `IndexMap`) is compared as well, which value equality would not.
fn check<T: Serialize + DeserializeOwned>(expected: &Value, actual: &T) -> Result<(), String> {
    if let Some(message) = expected.get("$throws") {
        return Err(format!("expected a throw ({message}), got {}", short(&serde_json::to_string(actual).unwrap())));
    }
    let wanted: T = serde_json::from_value(expected.clone()).map_err(|e| format!("expected value does not parse: {e}"))?;
    let wanted = serde_json::to_string(&wanted).unwrap();
    let got = serde_json::to_string(actual).unwrap();
    if wanted == got {
        Ok(())
    } else {
        Err(first_difference(&wanted, &got))
    }
}

fn short(text: &str) -> String {
    if text.len() > 400 {
        format!("{}…", &text[..text.char_indices().nth(400).map(|(i, _)| i).unwrap_or(text.len())])
    } else {
        text.to_owned()
    }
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

fn value<T: DeserializeOwned>(v: &Value, what: &str) -> T {
    serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("fixture: {what}: {e}"))
}

struct Inputs<'a> {
    case: &'a Case,
    base: &'a Value,
}

impl Inputs<'_> {
    fn raw(&self, at: usize) -> Value {
        self.case.a.get(at).cloned().unwrap_or(Value::Null)
    }
    fn arg<T: DeserializeOwned>(&self, at: usize) -> T {
        value(&self.raw(at), &format!("argument {at} of {}", self.case.f))
    }
    /// A state argument, written out against the case's base.
    fn state_json(&self, at: usize) -> Value {
        let raw = self.raw(at);
        undiff(&raw["$diff"], self.base)
    }
    fn state(&self, at: usize) -> GameState {
        value(&self.state_json(at), &format!("state argument {at} of {}", self.case.f))
    }
}

/// Runs one recorded call in Rust and compares the result. Returns the input
/// state's JSON (for the probes) alongside the verdict.
fn dispatch(inputs: &Inputs, expected_raw: &Value) -> Result<(), String> {
    let case = inputs.case;
    // The input every state in the result is written against.
    let input_json = match case.f.as_str() {
        "park" => undiff(&inputs.raw(0)["state"]["$diff"], inputs.base),
        "unassigned" | "exhaustedTogether" => Value::Null,
        _ => inputs.state_json(0),
    };
    let expected = expand(expected_raw, &input_json);
    match case.f.as_str() {
        "harvestTriggers" => check(&expected, &harvest_triggers(&inputs.state(0), &inputs.arg::<Vec<GameEvent>>(1))),
        "noteMoves" => check(&expected, &note_moves(&inputs.state(0), &inputs.arg::<Vec<GameEvent>>(1))),
        "runTasks" => {
            let seed: Option<Vec<GameEvent>> = inputs.arg(1);
            check(&expected, &run_tasks(&inputs.state(0), seed.as_deref()))
        }
        "runTask" => check(&expected, &run_task(&inputs.state(0), &inputs.arg(1))),
        "askAboutReplacement" => {
            let chosen: IndexMap<String, String> = inputs.arg(1);
            check(&expected, &ask_about_replacement(&inputs.state(0), &chosen, &inputs.arg(2)))
        }
        "unassigned" => {
            let targets: Vec<PermanentState> = inputs.arg(0);
            let assigned: Vec<Assignment> = inputs.arg(1);
            check(&expected, &unassigned(&targets, &assigned))
        }
        "applyCombatAssignment" => check(&expected, &apply_combat_assignment(&inputs.state(0), &inputs.arg::<String>(1), inputs.arg(2))),
        "applyMulligan" => check(&expected, &apply_mulligan(&inputs.state(0), &inputs.arg(1), &inputs.arg::<Vec<String>>(2))),
        "applyStagedShowdown" => check(&expected, &apply_staged_showdown(&inputs.state(0), &inputs.arg::<String>(1))),
        "applyDamageOrder" => check(&expected, &apply_damage_order(&inputs.state(0), &inputs.arg::<String>(1), &inputs.arg::<Vec<String>>(2))),
        "applyReplacementOrder" => check(&expected, &apply_replacement_order(&inputs.state(0), &inputs.arg::<String>(1), &inputs.arg::<String>(2))),
        "park" => {
            let mut outcome = inputs.raw(0);
            outcome["state"] = input_json.clone();
            let outcome: EffectOutcome = value(&outcome, "park's outcome");
            check(&expected, &park(&outcome))
        }
        "applyResumeAnswer" => check(&expected, &apply_resume_answer(&inputs.state(0), &inputs.arg::<Vec<String>>(1))),
        "enqueue" | "enqueueNext" => {
            let tasks: Vec<Task> = (1..case.a.len()).map(|at| inputs.arg(at)).collect();
            let state = inputs.state(0);
            let actual = if case.f == "enqueue" { enqueue(&state, &tasks) } else { enqueue_next(&state, &tasks) };
            check(&expected, &actual)
        }
        "resolveAddsAtOnce" => check(&expected, &resolve_adds_at_once(&inputs.state(0), &inputs.arg::<Vec<ChainItem>>(1))),
        "endTurn" => check(&expected, &end_turn(&inputs.state(0))),
        "beginTurn" => check(&expected, &begin_turn(&inputs.state(0), &inputs.arg(1), inputs.arg(2))),
        "exhaustedTogether" => check(&expected, &exhausted_together(&inputs.arg::<Vec<GameEvent>>(0))),
        other => panic!("fixture: no dispatch for {other}"),
    }
}

/// The internals `harvestTriggers` rests on, against what TypeScript said.
fn check_probes(inputs: &Inputs, probes: &Probes) -> Vec<(&'static str, Result<(), String>)> {
    let state = inputs.state(0);
    let state_json = inputs.state_json(0);
    let events: Vec<GameEvent> = inputs.arg(1);
    let mut out: Vec<(&'static str, Result<(), String>)> = Vec::new();

    let sources = run_guarded(|| trigger_sources(&state, &events));
    match sources {
        Err(stop) => out.push(("triggerSources", Err(stop))),
        Ok(sources) => {
            let hash = fnv(&serde_json::to_value(&sources).unwrap());
            if hash == probes.sources && sources.len() == probes.source_count {
                out.push(("triggerSources", Ok(())));
                let bits = run_guarded(|| {
                    let mut bits = String::new();
                    for source in &sources {
                        let live;
                        let abilities: &[Ability] = match &source.abilities {
                            Some(abilities) => abilities,
                            None => {
                                live = abilities_of(&state, &source.source_id);
                                &live
                            }
                        };
                        for ability in abilities {
                            let Ability::Triggered { trigger, .. } = ability else { continue };
                            for event in split_exhausted(&events) {
                                bits.push(if matches(&state, trigger, &event, &source.source_id, &source.controller, Some(&events)) { '1' } else { '0' });
                            }
                        }
                    }
                    bits
                });
                out.push((
                    "matches",
                    match bits {
                        Err(stop) => Err(stop),
                        Ok(bits) if bits == probes.matches => Ok(()),
                        Ok(bits) => Err(format!("expected {}\n     got      {bits}", probes.matches)),
                    },
                ));
            } else {
                out.push(("triggerSources", Err(format!("hash {} ({} sources), expected {} ({})", hash, sources.len(), probes.sources, probes.source_count))));
            }
        }
    }

    let echoes = run_guarded(|| {
        let mut echoes = Vec::new();
        for player in &state.turn_order {
            for battlefield_id in &state.battlefield_order {
                echoes.push(hold_echoes(&state, player, battlefield_id, None));
                echoes.push(hold_echoes(&state, player, battlefield_id, Some(&HoldEchoesOn::ConquerHere)));
            }
        }
        echoes
    });
    out.push(("holdEchoes", echoes.and_then(|got| if got == probes.echoes { Ok(()) } else { Err(format!("expected {:?}, got {got:?}", probes.echoes)) })));

    let per_event = run_guarded(|| {
        events
            .iter()
            .map(|event| {
                let mut entry = serde_json::Map::new();
                entry.insert("subjectOf".into(), serde_json::to_value(subject_of(event)).unwrap());
                entry.insert("locationNamedBy".into(), serde_json::to_value(location_named_by(event)).unwrap());
                if let GameEvent::UnitPlayed { card_id, .. } | GameEvent::SpellPlayed { card_id, .. } = event {
                    entry.insert("playedFromFacedown".into(), Value::Bool(played_from_facedown(&state, card_id)));
                    let played: PlayedFromZoneEvent = serde_json::from_value(serde_json::to_value(event).unwrap()).unwrap();
                    entry.insert("playedFromZone".into(), serde_json::to_value(played_from_zone(&state, &played)).unwrap());
                    entry.insert("printedPowerPips".into(), Value::from(printed_power_pips(&state, card_id)));
                }
                Value::Object(entry)
            })
            .collect::<Vec<Value>>()
    });
    out.push((
        "perEvent",
        per_event.and_then(|got| {
            let want: Vec<Value> = probes.per_event.iter().map(canonical).collect();
            let got: Vec<Value> = got.iter().map(canonical).collect();
            if want == got {
                Ok(())
            } else {
                Err(format!("expected {}\n     got      {}", serde_json::to_string(&want).unwrap(), serde_json::to_string(&got).unwrap()))
            }
        }),
    ));

    let here = run_guarded(|| {
        let ids: Vec<String> = state.permanents.keys().take(6).cloned().chain(state.battlefield_order.iter().cloned()).collect();
        let mut here = Vec::new();
        for card in &ids {
            for source in &ids {
                here.push(stands_here(&state, card, source) as i64);
                here.push(at_battlefield(&state, card, source) as i64);
            }
        }
        here
    });
    out.push(("standsHere/atBattlefield", here.and_then(|got| if got == probes.here { Ok(()) } else { Err(format!("expected {:?}, got {got:?}", probes.here)) })));

    let moved = run_guarded(|| note_moves(&state, &events));
    out.push(("noteMoves (probe)", moved.and_then(|got| check(&expand(&probes.note_moves, &state_json), &got))));
    out
}

/// `exhausted` events naming several objects, one per object (every ability
/// is asked this way by the probe, whatever the harvest would do).
fn split_exhausted(events: &[GameEvent]) -> Vec<GameEvent> {
    events
        .iter()
        .flat_map(|event| match event {
            GameEvent::Exhausted { player_id, card_ids } if card_ids.len() > 1 => {
                card_ids.iter().map(|card_id| GameEvent::Exhausted { player_id: *player_id, card_ids: vec![card_id.clone()] }).collect::<Vec<_>>()
            }
            _ => vec![event.clone()],
        })
        .collect()
}

const UNPORTED: &str = "not yet implemented";

/// Runs `f`; a panic is `Err` with its message (an unported stub's starts
/// with [`UNPORTED`]).
fn run_guarded<T>(f: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|payload| panic_text(&payload))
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

/// The sorted-key JSON `gen-fixture.ts` hashes, and its FNV-1a (32 bits).
fn canonical(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
        Value::Object(fields) => {
            let mut keys: Vec<&String> = fields.keys().collect();
            keys.sort();
            let mut out = serde_json::Map::new();
            for key in keys {
                out.insert(key.clone(), canonical(&fields[key]));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn fnv(value: &Value) -> String {
    let text = serde_json::to_string(&canonical(value)).unwrap();
    let mut h: u32 = 0x811c9dc5;
    for byte in text.bytes() {
        h ^= byte as u32;
        h = h.wrapping_mul(0x01000193);
    }
    format!("{h:08x}")
}

#[derive(Default)]
struct Tally {
    pass: BTreeMap<String, usize>,
    unported: BTreeMap<String, (usize, String)>,
    mismatches: Vec<String>,
}

impl Tally {
    fn record(&mut self, f: &str, verdict: Result<(), String>, describe: impl FnOnce() -> String) {
        match verdict {
            Ok(()) => *self.pass.entry(f.to_owned()).or_insert(0) += 1,
            Err(message) if message.starts_with(UNPORTED) => {
                let entry = self.unported.entry(f.to_owned()).or_insert((0, message.clone()));
                entry.0 += 1;
            }
            Err(message) => self.mismatches.push(format!("{} {}: {message}", f, describe())),
        }
    }
}

#[test]
fn triggers_match_the_typescript_oracle() {
    let fixture = load();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let mut tally = Tally::default();
    for (n, case) in fixture.cases.iter().enumerate() {
        let inputs = Inputs { case, base: &fixture.bases[case.b] };
        let verdict = match run_guarded(|| dispatch(&inputs, &case.r)) {
            Ok(result) => result,
            Err(message) if message.starts_with(UNPORTED) => Err(message),
            Err(message) => match case.r.get("$throws").and_then(Value::as_str) {
                Some(wanted) if wanted == message => Ok(()),
                _ => Err(format!("panicked: {message}")),
            },
        };
        tally.record(&case.f, verdict, || format!("case {n} [{}]", case.sig));
        if let Some(probes) = &case.p {
            match run_guarded(|| check_probes(&inputs, probes)) {
                Ok(results) => {
                    for (f, verdict) in results {
                        tally.record(f, verdict, || format!("case {n} [{}]", case.sig));
                    }
                }
                Err(message) => tally.record("probes", Err(message), || format!("case {n}")),
            }
        }
    }
    std::panic::set_hook(previous);

    let passed: usize = tally.pass.values().sum();
    let skipped: usize = tally.unported.values().map(|(n, _)| n).sum();
    println!("oracle checks: {} pass, {} unported, {} mismatch", passed, skipped, tally.mismatches.len());
    for (f, n) in &tally.pass {
        println!("  pass {f}: {n}");
    }
    for (f, (n, at)) in &tally.unported {
        println!("  unported {f}: {n} (first stops at {at})");
    }
    for m in tally.mismatches.iter().take(25) {
        println!("MISMATCH {m}");
    }
    assert!(tally.mismatches.is_empty(), "{} oracle mismatches", tally.mismatches.len());
}

#[test]
fn adds_at_once_matches_the_typescript_oracle_over_the_pool() {
    let fixture = load();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/cards.json");
    let cards = CardsFile::load(path).expect("port/cards.json loads");
    let by_id: IndexMap<&str, &CardInstance> = cards.cards.iter().map(|card| (card.id.as_str(), card)).collect();
    let mut mismatches: Vec<String> = Vec::new();
    let mut checked = 0;
    for case in &fixture.pool {
        let card = by_id.get(case.card.as_str()).unwrap_or_else(|| panic!("no card {} in port/cards.json", case.card));
        let got: Vec<Option<bool>> = card.abilities.iter().map(|ability| triggered_of(ability).map(|triggered| adds_at_once(&triggered))).collect();
        checked += got.iter().flatten().count();
        if got != case.adds {
            mismatches.push(format!("{}: expected {:?}, got {got:?}", case.card, case.adds));
        }
    }
    println!("pool cards: {}, triggered abilities: {checked}, mismatches: {}", fixture.pool.len(), mismatches.len());
    for m in mismatches.iter().take(20) {
        println!("MISMATCH {m}");
    }
    assert!(mismatches.is_empty(), "{} pool mismatches", mismatches.len());
}

/// R414 — Seraphine's "at the same time": a hand-made batch, folded per player
/// into the first `exhausted`, keeping its place and dropping repeated ids
/// against the earlier list only.
#[test]
fn exhausted_together_folds_per_player() {
    let events: Vec<GameEvent> = serde_json::from_value(serde_json::json!([
        { "type": "exhausted", "playerId": "p1", "cardIds": ["a"] },
        { "type": "cardDrawn", "playerId": "p1", "cardId": "x" },
        { "type": "exhausted", "playerId": "p2", "cardIds": ["b"] },
        { "type": "exhausted", "playerId": "p1", "cardIds": ["a", "c", "c"] },
        { "type": "exhausted", "playerId": "p2", "cardIds": ["d"] }
    ]))
    .unwrap();
    let folded = serde_json::to_value(exhausted_together(&events)).unwrap();
    assert_eq!(
        folded,
        serde_json::json!([
            { "type": "exhausted", "playerId": "p1", "cardIds": ["a", "c", "c"] },
            { "type": "cardDrawn", "playerId": "p1", "cardId": "x" },
            { "type": "exhausted", "playerId": "p2", "cardIds": ["b", "d"] }
        ])
    );
}
