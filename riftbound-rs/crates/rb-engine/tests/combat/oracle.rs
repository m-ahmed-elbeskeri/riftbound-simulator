//! The TypeScript oracle's answers for the combat part (`combat.rs`,
//! `showdown.rs`, `mighty.rs`, `scoring.rs`, `turn.rs`, `channel.rs`,
//! `draw.rs`, `trash.rs`), checked case by case. A test module of `combat.rs`
//! (so it reaches the `pub(crate)` helpers), kept here beside its data:
//! `fixture.json`, written by `gen-fixture.ts` from the golden states and
//! variants of them (how to run it is in that file).
//!
//! A case that reaches a stub another part has not ported yet (a `todo!()`)
//! counts as unported, not as a failure, the way `rb-diff` counts it; the
//! test fails on any mismatch and prints the counts. Rerun it after merging:
//! the unported cases then check the rest.

use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::*;
use crate::channel::{channel_runes, extra_exhausted_runes};
use crate::draw::{burn_out, draw_cards};
use crate::mighty::{current_mights, current_reductions, observe_might, with_might_seen};
use crate::scoring::{
    board_victory_score_bonus, check_for_winner, hold_controlled_battlefields, reveal_every_facedown, score as score_fn, victory_score,
};
use crate::showdown::{
    close_showdown, closed_to_outsiders, combat_in_progress_at, open_showdown, pass_focus, release_until_leaves, run_cleanup,
    staged_battlefields, units_at_by_controller,
};
use crate::trash::{banished_instead_of_trash, banishes_instead_of_trash, into_trash};
use crate::turn::{
    awaken, channel_two, clear_stuns, draw_one, empty_all_pools, enter_phase, fire_delayed, fire_when_holds, open_turn, run_turn_step,
    scoring_step, skips_draw_phase,
};

#[derive(Deserialize)]
struct Fixture {
    format: String,
    states: Vec<Value>,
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
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/combat/fixture.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "combat-oracle/1");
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
    if let Some(Value::Object(_)) = expected.get("state") {
        if let Some(diff) = expected["state"].get("$diff") {
            let mut out = expected.clone();
            out["state"] = undiff(diff, input);
            return out;
        }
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

fn permanents_named(state: &GameState, ids: &[String]) -> Vec<PermanentState> {
    ids.iter().map(|id| permanent(state, id).clone()).collect()
}

/// A `Progress` input: the state, after the seed events in argument `at`.
fn progress_arg(case: &Case, at: usize, state: &GameState) -> Progress {
    Progress { state: state.clone(), events: arg(case, at) }
}

fn dispatch(case: &Case, input: Option<&GameState>, expected: &Value) -> Result<(), String> {
    let st = || input.expect("a case on a state");
    let id = |at: usize| -> String { arg(case, at) };
    match case.f.as_str() {
        // mighty.ts
        "observeMight" => check(expected, &observe_might(st())),
        "withMightSeen" => check(expected, &with_might_seen(st())),
        "currentReductions" => check(expected, &current_reductions(st())),
        "currentMights" => check(expected, &current_mights(st())),

        // trash.ts
        "banishesInsteadOfTrash" => check(expected, &banishes_instead_of_trash(st(), &arg(case, 0))),
        "intoTrash" => {
            let player: PlayerId = arg(case, 0);
            let ids: Vec<String> = arg(case, 1);
            check(expected, &into_trash(st(), crate::state::seat_ref(st(), &player), &ids))
        }
        "banishedInsteadOfTrash" => check(expected, &banished_instead_of_trash(st(), &arg(case, 0), &arg::<Vec<String>>(case, 1))),

        // draw.ts
        "burnOut" => check(expected, &burn_out(st(), &arg(case, 0), false)),
        "drawCards" => check(expected, &draw_cards(st(), &arg(case, 0), arg(case, 1))),

        // channel.ts
        "extraExhaustedRunes" => check(expected, &extra_exhausted_runes(st(), &arg(case, 0))),
        "channelRunes" => check(expected, &channel_runes(st(), &arg(case, 0), arg(case, 1), arg(case, 2))),

        // scoring.ts
        "victoryScore" => check(expected, &victory_score(st())),
        "boardVictoryScoreBonus" => check(expected, &board_victory_score_bonus(st())),
        "score" => check(expected, &score_fn(st(), &arg(case, 0), &id(1), &arg(case, 2), arg(case, 3))),
        "checkForWinner" => check(expected, &check_for_winner(st())),
        "holdControlledBattlefields" => check(expected, &hold_controlled_battlefields(st(), &arg(case, 0))),
        "revealEveryFacedown" => check(expected, &reveal_every_facedown(st())),

        // turn.ts
        "enterPhase" => check(expected, &enter_phase(&progress_arg(case, 0, st()), &arg(case, 1), &arg(case, 2))),
        "clearStuns" => check(expected, &clear_stuns(st())),
        "awaken" => check(expected, &awaken(&progress_arg(case, 0, st()), &arg(case, 1))),
        "scoringStep" => check(expected, &scoring_step(&progress_arg(case, 0, st()), &arg(case, 1))),
        "fireWhenHolds" => check(expected, &fire_when_holds(&progress_arg(case, 0, st()), &arg(case, 1))),
        "channelTwo" => check(expected, &channel_two(&progress_arg(case, 0, st()), &arg(case, 1), arg(case, 2))),
        "skipsDrawPhase" => check(expected, &skips_draw_phase(st(), &arg(case, 0))),
        "drawOne" => check(expected, &draw_one(&progress_arg(case, 0, st()), &arg(case, 1), arg(case, 2))),
        "fireDelayed" => {
            let only: Option<PlayerId> = arg(case, 2);
            check(expected, &fire_delayed(&progress_arg(case, 0, st()), &arg(case, 1), only.as_ref()))
        }
        "emptyAllPools" => check(expected, &empty_all_pools(&progress_arg(case, 0, st()))),
        "openTurn" => check(expected, &open_turn(st(), &arg(case, 0), arg(case, 1))),
        "runTurnStep" => check(expected, &run_turn_step(st(), &arg(case, 0), &arg(case, 1), arg(case, 2))),

        // showdown.ts
        "unitsAtByController" => check(expected, &units_at_by_controller(st(), &id(0))),
        "combatInProgressAt" => check(expected, &combat_in_progress_at(st(), &id(0))),
        "openShowdown" => check(expected, &open_showdown(st(), &id(0))),
        "closedToOutsiders" => check(expected, &closed_to_outsiders(st(), &id(0), &arg(case, 1))),
        "closeShowdown" => check(expected, &close_showdown(st())),
        "stagedBattlefields" => check(expected, &staged_battlefields(st())),
        "passFocus" => check(expected, &pass_focus(st(), &arg(case, 0))),
        "releaseUntilLeaves" => check(expected, &release_until_leaves(st())),
        "runCleanup" => {
            let chosen: Option<IndexMap<String, String>> = arg(case, 0);
            check(expected, &run_cleanup(st(), chosen.as_ref()))
        }

        // combat.ts
        "lethalRemaining" => check(expected, &lethal_remaining(st(), permanent(st(), &id(0)))),
        "lethalToAnyDamageFrom" => check(expected, &lethal_to_any_damage_from(st(), permanent(st(), &id(0)))),
        "anyDamageIsLethal" => check(expected, &any_damage_is_lethal(st(), permanent(st(), &id(0)))),
        "healed" => check(expected, &healed(permanent(st(), &id(0)))),
        "bandOf" => check(expected, &band_of(st(), permanent(st(), &id(0)), arg(case, 1))),
        "pendingPrevention" => check(expected, &pending_prevention(st(), &id(0))),
        "amountFor" => check(expected, &amount_for(st(), permanent(st(), &id(0)), arg(case, 1), arg(case, 2))),
        "extraFor" => check(expected, &extra_for(st(), permanent(st(), &id(0)), arg(case, 1), arg(case, 2))),
        "paidDeathChoice" => {
            let named: Option<Seen> = arg(case, 1);
            check(expected, &paid_death_choice(st(), &id(0), named.as_ref()))
        }
        "replacementChoices" => check(expected, &replacement_choices(st(), &id(0), &arg::<Vec<String>>(case, 1))),
        "unitsAt" => check(expected, &units_at(st(), &id(0))),
        "isCombatAt" => check(expected, &is_combat_at(st(), &id(0))),
        "nextAssignable" => {
            let targets = permanents_named(st(), &arg::<Vec<String>>(case, 0));
            check(expected, &next_assignable(st(), &targets, &arg::<Vec<Assignment>>(case, 1), arg(case, 2)))
        }
        "assignDamage" => {
            let targets = permanents_named(st(), &arg::<Vec<String>>(case, 1));
            check(expected, &assign_damage(st(), arg(case, 0), &targets))
        }
        "ambiguousCombatDamage" => {
            check(expected, &ambiguous_combat_damage(st(), &arg::<Vec<Assignment>>(case, 0), &arg::<IndexMap<String, Vec<String>>>(case, 1)))
        }
        "dealAssigned" => {
            let ordered: Option<IndexMap<String, Vec<String>>> = arg(case, 1);
            check(expected, &deal_assigned(st(), &arg::<Vec<Assignment>>(case, 0), ordered.as_ref()))
        }
        "killUnits" => {
            let chosen: Option<IndexMap<String, String>> = arg(case, 1);
            check(expected, &kill_units(st(), &arg::<Vec<String>>(case, 0), chosen.as_ref()))
        }
        "killOutright" => check(expected, &kill_outright(st(), &arg::<Vec<String>>(case, 0))),
        "killUnitsUnasked" => {
            let answered: Option<IndexMap<String, String>> = arg(case, 1);
            check(expected, &kill_units_unasked(st(), &arg::<Vec<String>>(case, 0), answered.as_ref()))
        }
        "ignoresTankAt" => check(expected, &ignores_tank_at(st(), &arg(case, 0), &id(1))),
        "assignDesignations" => check(expected, &assign_designations(st(), &id(0), &arg(case, 1))),
        "defenderAt" => check(expected, &defender_at(st(), &id(0), &arg(case, 1))),
        "combatSides" => check(expected, &combat_sides(st(), &id(0), &arg(case, 1))),
        "resolveCombatAftermath" => {
            let chosen: Option<IndexMap<String, String>> = arg(case, 2);
            check(expected, &resolve_combat_aftermath(st(), &id(0), &arg(case, 1), chosen.as_ref()))
        }
        "clearDesignations" => check(expected, &clear_designations(st())),
        "killLethalUnits" => {
            let chosen: Option<IndexMap<String, String>> = arg(case, 0);
            check(expected, &kill_lethal_units(st(), chosen.as_ref()))
        }
        "payersNamed" => check(expected, &payers_named(st(), &arg::<IndexMap<String, String>>(case, 0))),
        "lethallyDamaged" => check(expected, &lethally_damaged(st())),
        "ambiguousDeath" => check(expected, &ambiguous_death(st(), &arg::<IndexMap<String, String>>(case, 0))),
        "healAllUnits" => check(expected, &heal_all_units(st())),
        "attackerRecallsAll" => check(expected, &attacker_recalls_all(st(), &arg(case, 0))),
        "withDealer" => {
            let by: Option<Vec<PlayerId>> = arg(case, 0);
            check(expected, &with_dealer(by.as_deref(), &arg(case, 1)))
        }
        other => panic!("fixture: no dispatch for {other}"),
    }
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

#[test]
fn combat_part_matches_the_typescript_oracle() {
    let fixture = load();
    let states: Vec<GameState> = fixture
        .states
        .iter()
        .enumerate()
        .map(|(i, s)| serde_json::from_value(s.clone()).unwrap_or_else(|e| panic!("fixture state {i}: {e}")))
        .collect();

    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let mut pass: BTreeMap<String, usize> = BTreeMap::new();
    let mut unported: BTreeMap<String, (usize, String)> = BTreeMap::new();
    let mut stops: BTreeMap<String, usize> = BTreeMap::new();
    let mut mismatches: Vec<String> = Vec::new();
    for (n, case) in fixture.cases.iter().enumerate() {
        let input = if case.s >= 0 { Some(&states[case.s as usize]) } else { None };
        let expected = expand(&case.r, input);
        let outcome = catch_unwind(AssertUnwindSafe(|| dispatch(case, input, &expected)));
        let verdict = match outcome {
            Ok(result) => result,
            Err(payload) => {
                let message = panic_text(&payload);
                if message.starts_with("not yet implemented") {
                    let entry = unported.entry(case.f.clone()).or_insert((0, message.clone()));
                    entry.0 += 1;
                    *stops.entry(message).or_insert(0) += 1;
                    continue;
                }
                match expected.get("$throws").and_then(Value::as_str) {
                    Some(wanted) if wanted == message => Ok(()),
                    _ => Err(format!("panicked: {message}")),
                }
            }
        };
        match verdict {
            Ok(()) => *pass.entry(case.f.clone()).or_insert(0) += 1,
            Err(why) => mismatches.push(format!("case {n} {} on state {} args {}: {why}", case.f, case.s, serde_json::to_string(&case.a).unwrap())),
        }
    }
    std::panic::set_hook(previous);

    let passed: usize = pass.values().sum();
    let skipped: usize = unported.values().map(|(n, _)| n).sum();
    println!("oracle cases: {} pass, {} unported, {} mismatch", passed, skipped, mismatches.len());
    for (f, n) in &pass {
        println!("  pass {f}: {n}");
    }
    for (f, (n, at)) in &unported {
        println!("  unported {f}: {n} (first stops at {at})");
    }
    let mut stops: Vec<(String, usize)> = stops.into_iter().collect();
    stops.sort_by(|a, b| b.1.cmp(&a.1));
    for (at, n) in stops {
        println!("  stub {n:>5}  {at}");
    }
    for m in mismatches.iter().take(20) {
        println!("MISMATCH {m}");
    }
    assert!(mismatches.is_empty(), "{} oracle mismatches", mismatches.len());
}
