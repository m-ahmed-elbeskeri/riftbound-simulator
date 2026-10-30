//! The costs part (`cost.rs`, `costing.rs`, `pay_now.rs`, `decisions.rs`)
//! checked function by function against the TypeScript oracle.
//!
//! The cases are what `tests/costs-oracle.ts` recorded the TypeScript
//! answering: pure functions on seeded random pools and costs, and the rest
//! on golden states embedded in the file. `tests/costs-oracle.jsonl` is a
//! small sample kept in git; `RB_COSTS_ORACLE=<path>` points the test at a
//! fuller one (`costs-oracle.ts` with `full` as its third argument).
//!
//! A case that reaches a function another part has not ported yet (a
//! `todo!()`, "not yet implemented") is counted as unported, not as a
//! mismatch, the way `rb-diff` counts it. Once every part is merged the
//! unported count should be zero; the summary line says what it is.

use std::collections::{BTreeMap, HashMap};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;

use rb_data::*;
use rb_engine::{cost, costing, decisions, pay_now};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

const DOMAINS: [&str; 6] = ["fury", "calm", "mind", "body", "chaos", "order"];

/// Every Power count (an object whose keys are all domain names, at least one,
/// and whose values are all numbers) as `[domain, amount]` pairs in key order,
/// so that comparing the values compares the order too (port/DETERMINISM.md
/// section 1). The same reading as `rb-diff`'s `with_ordered_power`.
fn ordered_power(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let is_power = !map.is_empty()
                && map.iter().all(|(k, v)| DOMAINS.contains(&k.as_str()) && v.is_number());
            if is_power {
                Value::Array(map.into_iter().map(|(k, v)| json!([k, v])).collect())
            } else {
                Value::Object(map.into_iter().map(|(k, v)| (k, ordered_power(v))).collect())
            }
        }
        Value::Array(items) => Value::Array(items.into_iter().map(ordered_power).collect()),
        other => other,
    }
}

fn arg<T: DeserializeOwned>(args: &[Value], i: usize) -> T {
    serde_json::from_value(args[i].clone()).unwrap_or_else(|e| panic!("oracle argument {i} does not load: {e}"))
}

fn opt<T: DeserializeOwned>(args: &[Value], i: usize) -> Option<T> {
    match &args[i] {
        Value::Null => None,
        _ => Some(arg(args, i)),
    }
}

fn to_value<T: Serialize>(x: T) -> Value {
    serde_json::to_value(x).expect("result serializes")
}

/// `projectState` in costs-oracle.ts.
fn project_state(state: &GameState) -> Value {
    json!({
        "pendingDiscounts": state.pending_discounts,
        "modifiers": state.modifiers,
        "triggeredThisTurn": state.triggered_this_turn.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
    })
}

/// `projectPayNow` in costs-oracle.ts.
fn project_pay_now(result: Option<PayNowResult>, player: &PlayerId) -> Value {
    let Some(result) = result else {
        return Value::Null;
    };
    let key = serde_json::to_value(player).unwrap();
    let seat = &result.state.players[key.as_str().unwrap()];
    json!({
        "seatRunes": seat.runes,
        "runeDeck": seat.rune_deck,
        "runePool": seat.rune_pool,
        "runes": result.state.runes.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
        "events": result.events,
    })
}

/// Runs one recorded call on the Rust port.
fn call(name: &str, state: Option<&GameState>, args: &[Value]) -> Value {
    let state = || state.expect("a state case has its state");
    match name {
        "allows" => {
            let restriction: Option<PaymentRestriction> = opt(args, 0);
            to_value(cost::allows(restriction.as_ref(), &arg(args, 1)))
        }
        "spend" => to_value(cost::spend(&arg(args, 0), &arg(args, 1), &arg(args, 2))),
        "canPay" => to_value(cost::can_pay(&arg(args, 0), &arg(args, 1), &arg(args, 2))),
        "totals" => to_value(cost::totals(&arg(args, 0))),
        "addCosts" => to_value(cost::add_costs(&arg(args, 0), &arg(args, 1))),
        "lessCost" => to_value(costing::less_cost(&arg(args, 0), &arg(args, 1))),
        "addEnergy" => {
            let restriction: Option<PaymentRestriction> = opt(args, 2);
            to_value(cost::add_energy(&arg(args, 0), arg(args, 1), restriction.as_ref()))
        }
        "addPower" => {
            let restriction: Option<PaymentRestriction> = opt(args, 3);
            to_value(cost::add_power(&arg(args, 0), &arg(args, 1), arg(args, 2), restriction.as_ref()))
        }
        "addUniversalPower" => {
            let restriction: Option<PaymentRestriction> = opt(args, 2);
            to_value(cost::add_universal_power(&arg(args, 0), arg(args, 1), restriction.as_ref()))
        }
        "gearAbilityTally" => to_value(costing::gear_ability_tally(&arg(args, 0))),

        "payNow" => {
            let player: PlayerId = arg(args, 0);
            let source: String = arg(args, 1);
            project_pay_now(pay_now::pay_now(state(), &player, &source, &arg(args, 2)), &player)
        }
        "consumeDiscount" => {
            let card: Option<String> = opt(args, 1);
            project_state(&costing::consume_discount(state(), &arg(args, 0), card.as_deref(), opt(args, 2)))
        }
        "discountAbilityCost" => {
            let source: String = arg(args, 1);
            to_value(costing::discount_ability_cost(state(), &arg(args, 0), &source, arg(args, 2), &arg(args, 3)))
        }
        "legalTargets" => {
            let source: Option<String> = opt(args, 2);
            let event_location: Option<Location> = opt(args, 3);
            let move_endpoints: Option<Vec<Location>> = opt(args, 4);
            let event_subjects: Option<Vec<String>> = opt(args, 5);
            let chosen: Option<Vec<String>> = opt(args, 6);
            to_value(decisions::legal_targets(
                state(),
                &arg(args, 0),
                &arg(args, 1),
                source.as_deref(),
                event_location.as_ref(),
                move_endpoints.as_deref(),
                event_subjects.as_deref(),
                chosen.as_deref(),
            ))
        }
        "locationNamedBy" => {
            let id: String = arg(args, 0);
            to_value(decisions::location_named_by(state(), &id, &arg(args, 1)))
        }
        "additionalCostsOf" => {
            let card: String = arg(args, 0);
            to_value(costing::additional_costs_of(state(), &card))
        }
        "legendSpellCost" => {
            let card: String = arg(args, 1);
            to_value(costing::legend_spell_cost(state(), &arg(args, 0), &card))
        }
        "paysAnyAmountOfPower" => {
            let card: String = arg(args, 0);
            to_value(costing::pays_any_amount_of_power(state(), &card))
        }
        "repeatCostsOf" | "flowCostsOf" => {
            let card: String = arg(args, 0);
            let player: Option<PlayerId> = opt(args, 1);
            if name == "repeatCostsOf" {
                to_value(costing::repeat_costs_of(state(), &card, player.as_ref()))
            } else {
                to_value(costing::flow_costs_of(state(), &card, player.as_ref()))
            }
        }
        "timingGrantsFor" => {
            let card: String = arg(args, 1);
            to_value(costing::timing_grants_for(state(), &arg(args, 0), &card))
        }
        "optionalDiscountReaches" => {
            let card: String = arg(args, 1);
            let destination: Option<Location> = opt(args, 2);
            to_value(costing::optional_discount_reaches(state(), &arg(args, 0), &card, destination.as_ref()))
        }
        "nonResourceCostsOf" => {
            let card: String = arg(args, 1);
            let options: NonResourceCostsOfOptions = arg(args, 2);
            to_value(costing::non_resource_costs_of(state(), &arg(args, 0), &card, Some(&options)))
        }
        "choosingCostsOf" => {
            let card: String = arg(args, 1);
            let options: ChoosingCostsOfOptions = arg(args, 2);
            to_value(costing::choosing_costs_of(state(), &arg(args, 0), &card, Some(&options)))
        }
        "choicePoolFor" => {
            let source: String = arg(args, 2);
            to_value(costing::choice_pool_for(state(), &arg(args, 0), &arg(args, 1), &source))
        }
        "chosenCostReduction" => {
            let card: String = arg(args, 1);
            let choices: Vec<Vec<String>> = arg(args, 3);
            to_value(costing::chosen_cost_reduction(state(), &arg(args, 0), &card, &arg(args, 2), &choices))
        }
        "totalCostOf" => {
            let card: String = arg(args, 1);
            let options: CostOptions = arg(args, 2);
            to_value(costing::total_cost_of(state(), &arg(args, 0), &card, Some(&options)))
        }
        other => panic!("costs-oracle: no Rust call for `{other}`"),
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

fn clip(text: &str) -> String {
    if text.len() > 600 {
        format!("{}…", &text[..text.char_indices().take_while(|(i, _)| *i < 600).last().map(|(i, c)| i + c.len_utf8()).unwrap_or(0)])
    } else {
        text.to_owned()
    }
}

#[derive(Default)]
struct Tally {
    pass: usize,
    unported: usize,
    mismatch: usize,
}

#[test]
fn costs_match_the_typescript_oracle() {
    let path = std::env::var("RB_COSTS_ORACLE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/costs-oracle.jsonl"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));

    std::panic::set_hook(Box::new(|_| {}));
    let mut states: HashMap<u64, (String, GameState)> = HashMap::new();
    let mut tally: BTreeMap<String, Tally> = BTreeMap::new();
    let mut unported_at: BTreeMap<String, usize> = BTreeMap::new();
    let mut shown: Vec<String> = Vec::new();

    for line in text.lines().filter(|l| !l.is_empty()) {
        let v: Value = serde_json::from_str(line).expect("oracle line parses");
        if v["type"] == "state" {
            let state: GameState = serde_json::from_value(v["state"].clone()).expect("oracle state loads");
            let label = format!("{} {}", v["file"].as_str().unwrap_or("?"), v["h"].as_str().unwrap_or("?"));
            states.insert(v["id"].as_u64().unwrap(), (label, state));
            continue;
        }
        let name = v["fn"].as_str().unwrap().to_owned();
        let args = v["args"].as_array().unwrap().clone();
        let at = v["state"].as_u64().map(|id| &states[&id]);
        let got = catch_unwind(AssertUnwindSafe(|| call(&name, at.map(|(_, s)| s), &args)));
        let entry = tally.entry(name.clone()).or_default();

        let (ok, got_text, want_text) = match (&got, v.get("out"), v.get("throws")) {
            (Err(payload), _, _) if panic_text(payload).starts_with("not yet implemented") => {
                entry.unported += 1;
                *unported_at.entry(panic_text(payload)).or_default() += 1;
                continue;
            }
            (Ok(value), Some(out), _) => {
                (ordered_power(value.clone()) == ordered_power(out.clone()), value.to_string(), out.to_string())
            }
            (Err(payload), _, Some(throws)) => {
                let message = panic_text(payload);
                (Value::String(message.clone()) == *throws, format!("throws {message:?}"), format!("throws {throws}"))
            }
            (Ok(value), None, Some(throws)) => (false, value.to_string(), format!("throws {throws}")),
            (Err(payload), Some(out), _) => (false, format!("throws {:?}", panic_text(payload)), out.to_string()),
            _ => panic!("oracle case has neither out nor throws: {line}"),
        };
        if ok {
            entry.pass += 1;
        } else {
            entry.mismatch += 1;
            if shown.len() < 12 {
                let label = at.map(|(label, _)| label.as_str()).unwrap_or("(no state)");
                shown.push(format!(
                    "{name} on {label}\n    args: {}\n    want: {}\n    got:  {}",
                    clip(&Value::Array(args.clone()).to_string()),
                    clip(&want_text),
                    clip(&got_text)
                ));
            }
        }
    }
    let _ = std::panic::take_hook();

    let (mut pass, mut unported, mut mismatch) = (0, 0, 0);
    for (name, t) in &tally {
        println!("{name:24} pass {:6}  unported {:6}  mismatch {:6}", t.pass, t.unported, t.mismatch);
        pass += t.pass;
        unported += t.unported;
        mismatch += t.mismatch;
    }
    println!("costs oracle ({}): pass {pass}, unported {unported}, mismatch {mismatch}", path.display());
    let mut stops: Vec<_> = unported_at.into_iter().collect();
    stops.sort_by(|a, b| b.1.cmp(&a.1));
    for (at, n) in stops.iter().take(8) {
        println!("  unported {n:6}  {at}");
    }
    for each in &shown {
        println!("MISMATCH {each}");
    }
    assert_eq!(mismatch, 0, "{mismatch} cases differ from the TypeScript oracle");
}
