//! The TypeScript oracle's answers for `abilities.rs` and `state.rs`, checked
//! case by case. A test module of `abilities.rs` (so it reaches the
//! `pub(crate)` helpers), kept here beside its data: `fixture.json`, written
//! by `gen-fixture.ts` from the golden states (how to run it is in that file).
//!
//! A case that reaches a stub another part has not ported yet (a `todo!()`)
//! counts as unported, not as a failure, the way `rb-diff` counts it; the
//! test fails on any mismatch and prints the counts.

use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::*;
use crate::state::*;

#[derive(Deserialize)]
struct Fixture {
    format: String,
    states: Vec<Value>,
    cases: Vec<Case>,
    pool: Vec<PoolCase>,
}

#[derive(Deserialize)]
struct Case {
    f: String,
    s: i64,
    a: Vec<Value>,
    r: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PoolCase {
    card: String,
    mode_of: String,
    shift_targets: String,
    with_count: String,
}

fn load() -> Fixture {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/abilities_core/fixture.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "abilities-core-oracle/1");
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

fn dispatch(case: &Case, input: Option<&GameState>, expected: &Value) -> Result<(), String> {
    let st = || input.expect("a case on a state");
    match case.f.as_str() {
        // state.ts
        "seatOf" => check(expected, &seat_of(st(), &arg(case, 0))),
        "legendsOf" => check(expected, &legends_of(st(), &arg(case, 0))),
        "nextInTurnOrder" => check(expected, &next_in_turn_order(st(), &arg(case, 0))),
        "opponentsOf" => check(expected, &opponents_of(st(), &arg(case, 0))),
        "turnOrderFrom" => check(expected, &turn_order_from(st(), &arg(case, 0))),
        "playedBy" => check(expected, &played_by(st(), &arg(case, 0))),
        "permanentsControlledBy" => check(expected, &permanents_controlled_by(st(), &arg(case, 0))),
        "legendSeat" => check(expected, &legend_seat(st(), arg::<Option<String>>(case, 0).as_deref())),
        "legendExhausted" => check(expected, &legend_exhausted(st(), &arg::<String>(case, 0))),
        "legendEmpowered" => check(expected, &legend_empowered(st(), &arg::<String>(case, 0))),
        "withLegendStatus" => check(expected, &with_legend_status(st(), &arg::<String>(case, 0), &arg(case, 1))),
        "isSeated" => check(expected, &is_seated(st(), arg::<Option<String>>(case, 0).as_deref())),
        "ownerOf" => check(expected, &owner_of(permanent(st(), &arg::<String>(case, 0)))),
        "permanentsAt" => check(expected, &permanents_at(st(), &arg(case, 0))),
        "sameLocation" => check(expected, &same_location(&arg(case, 0), &arg(case, 1))),

        // abilities.ts, 3144-3593
        "tokenSwapFor" => check(expected, &token_swap_for(st(), &arg(case, 0))),
        "extraTokenCopies" => check(expected, &extra_token_copies(st(), &arg(case, 0), &arg(case, 1))),
        "dealAfterReplacement" => {
            let order: Option<Vec<Str>> = arg(case, 3);
            check(expected, &deal_after_replacement(st(), &arg::<String>(case, 0), arg(case, 1), &arg(case, 2), order.as_deref()))
        }
        "markSpellKill" => check(expected, &mark_spell_kill(st(), &arg::<String>(case, 0), &arg(case, 1), arg(case, 2))),
        "dealt" => {
            let target: String = arg(case, 0);
            check(expected, &dealt(st(), permanent(st(), &target), &arg(case, 1), &arg::<String>(case, 2), &arg(case, 3)))
        }
        "resolveDomain" => check(expected, &resolve_domain(st(), &arg(case, 0), &arg(case, 1))),
        "withPool" => {
            let pool: RunePool = arg(case, 1);
            check(expected, &with_pool(st(), &arg(case, 0), &|_: &RunePool| pool.clone()))
        }
        "chosenOpponent" => check(expected, &chosen_opponent(st(), &arg(case, 0), arg(case, 1))),
        "eachInTurn" => {
            let players: Vec<PlayerId> = arg(case, 2);
            check(expected, &each_in_turn(st(), &arg(case, 0), &arg(case, 1), &players, arg(case, 3)))
        }
        "execute" => check(expected, &execute(st(), &arg(case, 0), &arg(case, 1))),
        "leftBoardEvents" => {
            let gone: Option<String> = arg(case, 0);
            let already: Vec<GameEvent> = arg(case, 1);
            let mut after = st().clone();
            if let Some(gone) = gone {
                after.permanents.shift_remove(gone.as_str());
            }
            check(expected, &left_board_events(st(), &after, &already))
        }

        // abilities.ts, 12019-12846
        "revealedFromDeck" => check(expected, &revealed_from_deck(st(), &arg(case, 0), &arg::<Vec<Str>>(case, 1))),
        "deckRevealPeek" => check(expected, &deck_reveal_peek(st(), &arg(case, 0), &arg(case, 1))),
        "powerPips" => check(expected, &power_pips(&arg(case, 0))),
        "trashCandidates" => check(expected, &trash_candidates(st(), &arg(case, 0), &arg(case, 1))),
        "returnToOwners" => check(expected, &return_to_owners(st(), &arg::<Vec<Str>>(case, 0))),
        "recycleOutOfTrash" => check(expected, &recycle_out_of_trash(st(), &arg(case, 0), &arg::<Vec<Str>>(case, 1))),
        "purposeOfSource" => check(expected, &purpose_of_source(st(), &arg(case, 0))),
        "poolEnergyPayable" => {
            let player: PlayerId = arg(case, 0);
            check(expected, &pool_energy_payable(&seat_ref(st(), &player).rune_pool, &arg(case, 1)))
        }
        "energyPayable" => check(expected, &energy_payable(st(), &arg(case, 0))),
        "controlledPlaysFor" => check(expected, &controlled_plays_for(st(), &arg(case, 0), &arg::<String>(case, 1), arg::<Option<String>>(case, 2).as_deref())),
        "askPlayExtra" => {
            let player: Option<PlayerId> = arg(case, 3);
            check(expected, &ask_play_extra(st(), &arg(case, 0), &arg(case, 1), &arg::<String>(case, 2), player.as_ref()))
        }
        "extraChosen" => check(expected, &extra_chosen(&arg(case, 0), &arg::<String>(case, 1))),
        "payChosenExtra" => {
            let player: Option<PlayerId> = arg(case, 3);
            check(expected, &pay_chosen_extra(st(), &arg(case, 0), &arg::<String>(case, 1), &arg(case, 2), player.as_ref()))
        }
        "offerHandPlay" => check(expected, &offer_hand_play(st(), &arg(case, 0), &arg::<String>(case, 1), &arg(case, 2), arg(case, 3))),
        "playOutOfHand" => {
            let place: Location = arg(case, 1);
            let Location::Base { player } = &place else { panic!("fixture: a play to a base") };
            check(expected, &play_out_of_hand(st(), player, &arg::<String>(case, 0), &place, arg(case, 2), arg(case, 3)))
        }
        "recycleRevealedRest" => check(expected, &recycle_revealed_rest(st(), &arg(case, 0), &arg::<Vec<Str>>(case, 1))),
        "playOutOfTrash" => {
            let place: Location = arg(case, 1);
            let Location::Base { player } = &place else { panic!("fixture: a play to a base") };
            let ignore: Option<PlayOutOfTrashIgnore> = arg(case, 2);
            let from: Option<PlayOutOfTrashFrom> = arg(case, 3);
            let actual = play_out_of_trash(st(), player, &arg::<String>(case, 0), &place, ignore.as_ref(), from.as_ref(), arg(case, 4), arg(case, 5));
            check(expected, &actual)
        }
        "payMoveTax" => check(expected, &pay_move_tax(st(), &arg(case, 0), &arg(case, 1))),
        "moveTaxOwed" => check(expected, &move_tax_owed(st(), &arg(case, 0), &arg(case, 1))),
        "arrivedAt" => check(expected, &arrived_at(&arg::<Vec<GameEvent>>(case, 0), &arg::<String>(case, 1))),
        "contestOnArrival" => check(expected, &contest_on_arrival(&st().battlefields, &arg(case, 0), &arg(case, 1))),
        "endUnitGearsOf" => check(expected, &end_unit_gears_of(st(), &arg::<String>(case, 0), arg::<Option<String>>(case, 1).as_deref())),
        "keepOneEach" => {
            let players: Vec<PlayerId> = arg(case, 2);
            check(expected, &keep_one_each(st(), &arg(case, 0), &arg::<Vec<Str>>(case, 1), &players))
        }
        "deathQuestion" => check(expected, &death_question(st(), &arg::<Vec<Str>>(case, 0), &arg(case, 1))),
        "killTakingFirst" => check(expected, &kill_taking_first(st(), &arg::<Vec<Str>>(case, 0), &arg(case, 1))),
        "harmReplaced" => check(expected, &harm_replaced(st(), &arg::<String>(case, 0), &arg(case, 1))),
        "goldBonus" => check(expected, &gold_bonus(st(), &arg(case, 0))),
        "namedTrashBonus" => check(expected, &named_trash_bonus(st(), arg(case, 0), &arg(case, 1))),
        "bonusDamageFor" => check(expected, &bonus_damage_for(st(), &arg(case, 0), arg::<Option<String>>(case, 1).as_deref())),
        "bonusDamageAt" => check(expected, &bonus_damage_at(st(), &arg::<String>(case, 0))),
        "extraMinusMightFor" => check(expected, &extra_minus_might_for(st(), &arg(case, 0))),
        "passiveAmount" => {
            let target: String = arg(case, 0);
            let dealer: Option<String> = arg(case, 2);
            check(expected, &passive_amount(st(), permanent(st(), &target), &arg(case, 1), dealer.as_deref()))
        }
        "anyPowerAvailable" => check(expected, &any_power_available(st(), &arg(case, 0))),
        "payAnyPower" => check(expected, &pay_any_power(st(), &arg(case, 0), arg(case, 1))),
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

#[test]
fn helpers_match_the_typescript_oracle() {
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
    for m in mismatches.iter().take(20) {
        println!("MISMATCH {m}");
    }
    assert!(mismatches.is_empty(), "{} oracle mismatches", mismatches.len());
}

#[test]
fn pool_effects_match_the_typescript_oracle() {
    let fixture = load();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/cards.json");
    let cards = CardsFile::load(path).expect("port/cards.json loads");
    let by_id: IndexMap<&str, &CardInstance> = cards.cards.iter().map(|card| (card.id.as_str(), card)).collect();
    let mut mismatches: Vec<String> = Vec::new();
    for case in &fixture.pool {
        let card = by_id.get(case.card.as_str()).unwrap_or_else(|| panic!("no card {} in port/cards.json", case.card));
        let abilities: Vec<Value> = card.abilities.iter().map(|ability| serde_json::to_value(ability).unwrap()).collect();
        let effect_of = |ability: &Value| -> Option<Effect> { ability.get("effect").map(|e| serde_json::from_value(e.clone()).unwrap()) };

        let modes: Vec<Value> = abilities
            .iter()
            .map(|ability| match effect_of(ability) {
                None => Value::Null,
                Some(effect) => {
                    let of = ModeOfAbility {
                        effect,
                        targeting: ability.get("targeting").map(|t| serde_json::from_value(t.clone()).unwrap()),
                        modes: ability.get("modes").map(|m| serde_json::from_value(m.clone()).unwrap()),
                    };
                    Value::Array([0, 1, 2, 5].iter().map(|i| serde_json::to_value(mode_of(&of, Some(*i))).unwrap()).collect())
                }
            })
            .collect();
        let shifted: Vec<Value> = abilities
            .iter()
            .map(|ability| match effect_of(ability) {
                None => Value::Null,
                Some(effect) => Value::Array([1, 2].iter().map(|offset| serde_json::to_value(shift_targets(&effect, *offset)).unwrap()).collect()),
            })
            .collect();
        let counted: Vec<Value> = abilities
            .iter()
            .map(|ability| match effect_of(ability) {
                None => Value::Null,
                Some(effect) => serde_json::to_value(with_count(&effect, 3)).unwrap(),
            })
            .collect();
        for (name, wanted, got) in [
            ("modeOf", &case.mode_of, fnv(&Value::Array(modes))),
            ("shiftTargets", &case.shift_targets, fnv(&Value::Array(shifted))),
            ("withCount", &case.with_count, fnv(&Value::Array(counted))),
        ] {
            if *wanted != got {
                mismatches.push(format!("{name} on {}", case.card));
            }
        }
    }
    println!("pool cards: {}, mismatches: {}", fixture.pool.len(), mismatches.len());
    for m in mismatches.iter().take(20) {
        println!("MISMATCH {m}");
    }
    assert!(mismatches.is_empty(), "{} pool mismatches", mismatches.len());
}

#[test]
fn shift_targets_rewrites_indices_and_default_conditions() {
    let effect: Effect = serde_json::from_value(serde_json::json!({
        "op": "seq",
        "steps": [
            { "op": "dealDamage", "amount": 2, "targetIndex": 0 },
            { "op": "stun", "targetIndex": 1 }
        ]
    }))
    .unwrap();
    let shifted = shift_targets(&effect, 3);
    let text = serde_json::to_string(&shifted).unwrap();
    assert!(text.contains("\"targetIndex\":3") && text.contains("\"targetIndex\":4"), "{text}");
    assert_eq!(shift_targets(&effect, 0), effect);
}
