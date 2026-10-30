//! The TypeScript oracle's answers for the play part (`legal.rs`,
//! `replacements.rs`, `chain.rs`, `play.rs`, `deck.rs`, `concede.rs`,
//! `match.rs`, `modes_of_play.rs`), checked case by case. A test module of
//! `legal.rs`, kept here beside its data: `fixture.json`, written by
//! `gen-fixture.ts` from the golden states (how to run it is in that file).
//!
//! A case that reaches a stub another part has not ported yet (a `todo!()`)
//! counts as unported, not as a failure, the way `rb-diff` counts it; the
//! test fails on any mismatch and prints the counts per function.
//!
//! `cargo test -p rb-engine --lib -- legal::oracle --nocapture`

use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::prelude::*;

#[derive(Deserialize)]
struct Fixture {
    format: String,
    states: Vec<Value>,
    #[serde(rename = "cardSets")]
    card_sets: Vec<IndexMap<String, CardInstance>>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    f: String,
    s: i64,
    a: Vec<Value>,
    r: Value,
}

fn load() -> Fixture {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/play/fixture.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "play-oracle/1");
    fixture
}

/// A `{ "$diff": { changed, removed } }` against `input` (top-level fields), as JSON.
fn undiff(diff: &Value, input: &GameState) -> Value {
    let mut full = serde_json::to_value(input).expect("a state serializes");
    let fields = full.as_object_mut().expect("a state is an object");
    for (key, value) in diff["changed"].as_object().expect("changed") {
        fields.insert(key.clone(), value.clone());
    }
    for key in diff["removed"].as_array().expect("removed") {
        fields.shift_remove(key.as_str().expect("a field name"));
    }
    full
}

/// The expected result with its states written out in full.
fn expand(expected: &Value, input: Option<&GameState>) -> Value {
    let Some(input) = input else { return expected.clone() };
    if let Some(diff) = expected.get("$diff") {
        return undiff(diff, input);
    }
    if let Some(diff) = expected.get("state").and_then(|state| state.get("$diff")) {
        let mut out = expected.clone();
        out["state"] = undiff(diff, input);
        return out;
    }
    expected.clone()
}

/// The result as the Rust type, compared as JSON text: both sides go through
/// the same type, so struct field order is the same, and a record's key order
/// (an `IndexMap`) is compared as well, which value equality would not.
fn check<T: Serialize + DeserializeOwned>(expected: &Value, actual: &T) -> Result<(), String> {
    if let Some(message) = expected.get("$throws") {
        return Err(format!("expected a throw ({message}), got {}", serde_json::to_string(actual).unwrap()));
    }
    let wanted: T = serde_json::from_value(expected.clone()).map_err(|e| format!("expected value does not parse: {e}"))?;
    let wanted = serde_json::to_string(&wanted).unwrap();
    let got = serde_json::to_string(actual).unwrap();
    if wanted == got {
        Ok(())
    } else {
        Err(format!("expected {wanted}\n     got {got}"))
    }
}

fn arg<T: DeserializeOwned>(case: &Case, at: usize) -> T {
    let value = case.a.get(at).cloned().unwrap_or(Value::Null);
    serde_json::from_value(value).unwrap_or_else(|e| panic!("fixture: argument {at} of {}: {e}", case.f))
}

fn permanent<'a>(state: &'a GameState, id: &str) -> &'a PermanentState {
    state.permanents.get(id).unwrap_or_else(|| panic!("fixture: no permanent {id}"))
}

fn dispatch(case: &Case, input: Option<&GameState>, expected: &Value, card_sets: &[IndexMap<String, CardInstance>]) -> Result<(), String> {
    use crate::{chain, concede, deck, legal, modes_of_play, play, r#match, replacements};
    let st = || input.expect("a case on a state");
    let s = |at: usize| arg::<String>(case, at);
    let p = |at: usize| arg::<PlayerId>(case, at);
    let loc = |at: usize| arg::<Location>(case, at);
    let m = |at: usize| arg::<MatchState>(case, at);
    let d = |at: usize| arg::<DuelSeat>(case, at);
    match case.f.as_str() {
        // legal.ts
        "subsets" => check(expected, &legal::subsets(&arg::<Vec<String>>(case, 0), arg(case, 1))),
        "orderings" => check(expected, &legal::orderings(&arg::<Vec<String>>(case, 0))),
        "modeChoices" => check(expected, &legal::mode_choices(arg(case, 0), arg(case, 1))),
        "locations" => check(expected, &legal::locations(st(), &p(0))),
        "filtersOf" => check(expected, &legal::filters_of(st(), &s(0), arg(case, 1))),
        "optionalCostAuraInPlay" => check(expected, &legal::optional_cost_aura_in_play(st())),
        "candidates" => check(expected, &legal::candidates(st(), &p(0))),
        "legalActions" => check(expected, &legal::legal_actions(st(), &p(0))),
        // modes-of-play.ts
        "modeById" => check(expected, &modes_of_play::mode_by_id(&arg(case, 0))),
        "modeFor" => check(expected, &modes_of_play::mode_for(arg(case, 0))),
        "seatsFor" => check(expected, &modes_of_play::seats_for(&arg(case, 0))),
        "MODES" => check(expected, &modes_of_play::modes().to_vec()),
        "BANNED_CARDS" => check(expected, &deck::BANNED_CARDS.iter().map(|name| name.to_string()).collect::<Vec<String>>()),
        // match.ts
        "startMatch" => check(expected, &r#match::start_match(&arg(case, 0), arg::<Option<BestOf>>(case, 1).as_ref())),
        "recordGame" => check(expected, &r#match::record_game(&m(0), &arg(case, 1), arg::<Option<DuelSeat>>(case, 2).as_ref())),
        "winsNeeded" => check(expected, &r#match::wins_needed(&m(0))),
        "matchWinner" => check(expected, &r#match::match_winner(&m(0))),
        "gameWins" => check(expected, &r#match::game_wins(&m(0), &d(1))),
        "removedFrom" => check(expected, &r#match::removed_from(&m(0), &d(1))),
        "hasPresentedAll" => check(expected, &r#match::has_presented_all(&m(0), &d(1))),
        "mayReuse" => check(expected, &r#match::may_reuse(&m(0), &d(1))),
        "legalBattlefields" => check(expected, &r#match::legal_battlefields(&m(0), &d(1))),
        "timesPresented" => check(expected, &r#match::times_presented(&m(0), &d(1), &s(2))),
        "checkPresent" => check(expected, &r#match::check_present(&m(0), &d(1), &s(2))),
        "setupFor" => check(
            expected,
            &r#match::setup_for(&m(0), &arg(case, 1), &arg(case, 2), arg::<Option<DuelSeat>>(case, 3).as_ref()),
        ),
        // deck.ts
        "validateDeck" => {
            let cards = &card_sets[arg::<usize>(case, 1)];
            check(expected, &deck::validate_deck(&arg(case, 0), cards, arg::<Option<ValidateDeckOptions>>(case, 2).as_ref()))
        }
        "emptyPlayer" => check(expected, &deck::empty_player(&p(0), &arg(case, 1))),
        "copies" => check(expected, &deck::copies(&arg(case, 0), arg(case, 1))),
        "startGame" => check(expected, &deck::start_game(&arg(case, 0))),
        // play.ts
        "nextUnitAnywhere" => check(expected, &play::next_unit_anywhere(st(), &p(0))),
        "conqueredThisTurn" => check(expected, &play::conquered_this_turn(st(), &p(0), &s(1))),
        "validPlayLocations" => check(expected, &play::valid_play_locations(st(), &p(0), &s(1))),
        "grantedPermissions" => check(expected, &play::granted_permissions(st(), &p(0), &s(1))),
        "gearPlayLocations" => check(expected, &play::gear_play_locations(st(), &p(0), &s(1), arg(case, 2))),
        "isValidPlayLocation" => check(expected, &play::is_valid_play_location(st(), &p(0), &s(1), &loc(2))),
        "playedWithReactionTiming" => check(expected, &play::played_with_reaction_timing(st(), &p(0), &s(1), &loc(2))),
        "permissionSurcharge" => check(expected, &play::permission_surcharge(st(), &p(0), &s(1), &loc(2))),
        "validUnpaid" => check(expected, &play::valid_unpaid(st(), &p(0), &s(1), &loc(2))),
        "roostFor" => check(expected, &play::roost_for(st(), &s(0), &s(1))),
        "grants" => check(expected, &play::grants(st(), &p(0), &arg(case, 1), &loc(2))),
        "playPermissionsOf" => check(expected, &play::play_permissions_of(st(), &s(0))),
        "unitsAt" => check(expected, &play::units_at(st(), &loc(0))),
        // replacements.ts
        "entryReplacementsOf" => check(expected, &replacements::entry_replacements_of(st(), &s(0))),
        "entersExhausted" => check(expected, &replacements::enters_exhausted(st(), &s(0))),
        "entersReady" => check(expected, &replacements::enters_ready(st(), &p(0), &s(1), &arg(case, 2))),
        "entersUnableToMove" => {
            // The same contexts as `entersReady`; `playedFrom` is not one of its fields.
            let mut context = case.a[2].clone();
            if let Some(fields) = context.as_object_mut() {
                fields.shift_remove("playedFrom");
            }
            let context: EntersUnableToMoveContext = serde_json::from_value(context).expect("fixture: a context");
            check(expected, &replacements::enters_unable_to_move(st(), &p(0), &s(1), &context))
        }
        "tokensEnterReady" => check(expected, &replacements::tokens_enter_ready(st(), &p(0))),
        "deathReplacementsFor" => check(expected, &replacements::death_replacements_for(st(), &s(0))),
        "replacementCovers" => check(
            expected,
            &replacements::replacement_covers(st(), &arg(case, 0), permanent(st(), &s(1)), permanent(st(), &s(2))),
        ),
        "damageReplacementsFor" => check(expected, &replacements::damage_replacements_for(st(), &s(0), &arg(case, 1))),
        "ambiguousDamage" => check(expected, &replacements::ambiguous_damage(st(), &s(0), &arg(case, 1))),
        "replaceDamage" => check(
            expected,
            &replacements::replace_damage(
                st(),
                &s(0),
                arg(case, 1),
                &arg(case, 2),
                arg::<Option<Vec<String>>>(case, 3).as_deref(),
                arg::<Option<PlayerId>>(case, 4).as_ref(),
            ),
        ),
        // chain.ts
        "chainExists" => check(expected, &chain::chain_exists(st())),
        "isClosedState" => check(expected, &chain::is_closed_state(st())),
        "newestItem" => check(expected, &chain::newest_item(st())),
        "chainItemCardId" => check(expected, &chain::chain_item_card_id(&arg(case, 0))),
        "sourceLocationOf" => check(expected, &chain::source_location_of(st(), &arg(case, 0))),
        "sourceMightOf" => check(expected, &chain::source_might_of(st(), &arg(case, 0))),
        "leaveChain" => check(expected, &chain::leave_chain(st(), &arg(case, 0), &arg(case, 1))),
        // concede.ts
        "chainSourceOf" => check(expected, &concede::chain_source_of(&arg(case, 0))),
        "concede" => check(expected, &concede::concede(st(), &p(0))),
        "removePlayer" => check(expected, &concede::remove_player(st(), &p(0))),
        "belongsTo" => check(expected, &concede::belongs_to(&arg(case, 0), &p(1))),
        "cardOwner" => check(expected, &concede::card_owner(st(), &s(0))),
        other => Err(format!("no dispatch for {other}")),
    }
}

fn panic_message(payload: &Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else {
        "a panic".to_owned()
    }
}

#[test]
fn play_oracle() {
    let fixture = load();
    let states: Vec<GameState> = fixture
        .states
        .iter()
        .enumerate()
        .map(|(i, s)| serde_json::from_value(s.clone()).unwrap_or_else(|e| panic!("fixture state {i}: {e}")))
        .collect();

    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let mut counts: BTreeMap<String, [usize; 3]> = BTreeMap::new();
    let mut stops: BTreeMap<String, usize> = BTreeMap::new();
    let mut failures: Vec<String> = Vec::new();
    for case in &fixture.cases {
        let input = usize::try_from(case.s).ok().map(|s| &states[s]);
        let expected = expand(&case.r, input);
        let outcome = catch_unwind(AssertUnwindSafe(|| dispatch(case, input, &expected, &fixture.card_sets)));
        let entry = counts.entry(case.f.clone()).or_default();
        match outcome {
            Ok(Ok(())) => entry[0] += 1,
            Ok(Err(message)) => {
                entry[2] += 1;
                failures.push(format!("{} (state {}) {}: {message}", case.f, case.s, serde_json::to_string(&case.a).unwrap()));
            }
            Err(payload) => {
                let message = panic_message(&payload);
                if message.starts_with("not yet implemented") {
                    entry[1] += 1;
                    *stops.entry(message).or_default() += 1;
                } else if expected.get("$throws").and_then(Value::as_str) == Some(message.as_str()) {
                    entry[0] += 1;
                } else {
                    entry[2] += 1;
                    failures.push(format!(
                        "{} (state {}) {}: panicked: {message} (expected {})",
                        case.f,
                        case.s,
                        serde_json::to_string(&case.a).unwrap(),
                        expected
                    ));
                }
            }
        }
    }
    std::panic::set_hook(previous);

    let total = counts.values().fold([0; 3], |acc, c| [acc[0] + c[0], acc[1] + c[1], acc[2] + c[2]]);
    println!("play oracle: {} cases, {} pass, {} unported, {} mismatch", fixture.cases.len(), total[0], total[1], total[2]);
    for (f, [pass, unported, mismatch]) in &counts {
        println!("  {f:28} {pass:6} {unported:6} {mismatch:6}");
    }
    let mut stops: Vec<(String, usize)> = stops.into_iter().collect();
    stops.sort_by(|a, b| b.1.cmp(&a.1));
    for (at, n) in stops.iter().take(12) {
        println!("  stopped {n:6} at {at}");
    }
    for failure in failures.iter().take(15) {
        println!("MISMATCH {}", failure.chars().take(1500).collect::<String>());
    }
    assert!(failures.is_empty(), "{} mismatches", failures.len());
}

/// One list: the golden state's hash, the player, and either the summary or
/// what `candidates` threw.
#[derive(Deserialize)]
struct CandidateSummary {
    state: String,
    p: PlayerId,
    #[serde(default)]
    n: Option<usize>,
    #[serde(default)]
    h: Option<String>,
    #[serde(default)]
    o: Option<String>,
    #[serde(default)]
    throws: Option<String>,
}

/// `candidates` for every seated player of every distinct golden state,
/// against `candidates.json` (`{ n, h, o }` as the harness summarises a legal
/// list). The states are read from the golden scenarios, which only the main
/// checkout has: `RB_PLAY_GOLDEN=<repo>/port/golden`; without it the test
/// says so and passes.
#[test]
fn play_candidates() {
    let Ok(dir) = std::env::var("RB_PLAY_GOLDEN") else {
        println!("play candidates: RB_PLAY_GOLDEN not set, skipped");
        return;
    };
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/play/candidates.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let fixture: Value = serde_json::from_str(&text).expect("candidates.json parses");
    assert_eq!(fixture["format"], "play-candidates/1");
    let summaries: Vec<CandidateSummary> = serde_json::from_value(fixture["summaries"].clone()).expect("summaries");

    let mut states: IndexMap<String, GameState> = IndexMap::new();
    let mut files: Vec<_> = std::fs::read_dir(&dir).unwrap_or_else(|e| panic!("{dir}: {e}")).map(|e| e.unwrap().path()).collect();
    files.sort();
    for file in files {
        if file.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        for line in std::fs::read_to_string(&file).unwrap().lines() {
            if !line.starts_with("{\"type\":\"state\"") {
                continue;
            }
            let value: Value = serde_json::from_str(line).unwrap();
            let h = value["h"].as_str().unwrap().to_owned();
            if states.contains_key(&h) {
                continue;
            }
            states.insert(h, serde_json::from_value(value["state"].clone()).unwrap());
        }
    }

    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let (mut pass, mut unported, mut failures) = (0usize, 0usize, Vec::<String>::new());
    let mut stops: BTreeMap<String, usize> = BTreeMap::new();
    for summary in &summaries {
        let state = states.get(&summary.state).unwrap_or_else(|| panic!("no golden state {}", summary.state));
        match catch_unwind(AssertUnwindSafe(|| crate::legal::candidates(state, &summary.p))) {
            Ok(actions) => {
                if let Some(message) = &summary.throws {
                    failures.push(format!("{} {:?}: expected a throw ({message}), got {} actions", summary.state, summary.p, actions.len()));
                    continue;
                }
                let items: Vec<String> = actions.iter().map(|a| rb_core::canon(a)).collect();
                let mut sorted = items.clone();
                sorted.sort();
                let got = (items.len(), rb_core::hash_lines(&sorted), rb_core::hash_lines(&items));
                let want = (
                    summary.n.unwrap_or(0),
                    summary.h.clone().unwrap_or_default(),
                    summary.o.clone().unwrap_or_default(),
                );
                if got == want {
                    pass += 1;
                } else {
                    let what = if got.1 == want.1 { "order" } else { "set" };
                    failures.push(format!(
                        "state {} {:?}: {what}: expected n={} h={} o={}, got n={} h={} o={}\n  {}",
                        summary.state,
                        summary.p,
                        want.0,
                        want.1,
                        want.2,
                        got.0,
                        got.1,
                        got.2,
                        items.iter().take(12).cloned().collect::<Vec<_>>().join("\n  ")
                    ));
                }
            }
            Err(payload) => {
                let message = panic_message(&payload);
                if message.starts_with("not yet implemented") {
                    unported += 1;
                    *stops.entry(message).or_default() += 1;
                } else if summary.throws.as_deref() == Some(message.as_str()) {
                    pass += 1;
                } else {
                    failures.push(format!("state {} {:?}: panicked: {message} (expected {:?})", summary.state, summary.p, summary.throws));
                }
            }
        }
    }
    std::panic::set_hook(previous);
    println!("play candidates: {} lists, {pass} pass, {unported} unported, {} mismatch", summaries.len(), failures.len());
    let mut stops: Vec<(String, usize)> = stops.into_iter().collect();
    stops.sort_by(|a, b| b.1.cmp(&a.1));
    for (at, n) in stops.iter().take(12) {
        println!("  stopped {n:6} at {at}");
    }
    for failure in failures.iter().take(10) {
        println!("MISMATCH {}", failure.chars().take(3000).collect::<String>());
    }
    assert!(failures.is_empty(), "{} mismatches", failures.len());
}
