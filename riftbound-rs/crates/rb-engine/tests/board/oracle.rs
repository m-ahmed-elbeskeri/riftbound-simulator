//! The TypeScript oracle's answers for `zones.rs`, `enter.rs`, `leave.rs`,
//! `hidden.rs`, `show_off.rs` and `builders.rs`, checked case by case. A test
//! module of `zones.rs` (so it reaches the `pub(crate)` helpers), kept here
//! beside its data: `fixture.json`, written by `gen-fixture.ts` (how to run it
//! is in that file).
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
use crate::{builders as b, enter as e, hidden as h, leave as l, show_off as o};

#[derive(Deserialize)]
struct Fixture {
    format: String,
    states: Vec<Value>,
    constants: IndexMap<String, Value>,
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
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/board/fixture.json");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let fixture: Fixture = serde_json::from_str(&text).expect("fixture.json parses");
    assert_eq!(fixture.format, "board-oracle/1");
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
/// (an `IndexMap`) is compared as well, which value equality would not. The
/// raw JSON is compared too (key order aside), so a field the generated type
/// could lose on the way through would still show.
fn check<T: Serialize + DeserializeOwned>(expected: &Value, actual: &T) -> Result<(), String> {
    if let Some(message) = expected.get("$throws") {
        return Err(format!("expected a throw ({message}), got {}", serde_json::to_string(actual).unwrap()));
    }
    let wanted: T = serde_json::from_value(expected.clone()).map_err(|e| format!("expected value does not parse: {e}"))?;
    let wanted = serde_json::to_string(&wanted).unwrap();
    let got = serde_json::to_string(actual).unwrap();
    if wanted != got {
        return Err(format!("expected {wanted}\n     got {got}"));
    }
    let raw = serde_json::to_value(actual).unwrap();
    if raw != *expected {
        return Err(format!("expected (raw) {expected}\n     got {raw}"));
    }
    Ok(())
}

fn arg<T: DeserializeOwned>(case: &Case, at: usize) -> T {
    let value = case.a.get(at).cloned().unwrap_or(Value::Null);
    serde_json::from_value(value).unwrap_or_else(|e| panic!("fixture: argument {at} of {}: {e}", case.f))
}

/// The variadic arguments from `from` on.
fn rest<T: DeserializeOwned>(case: &Case, from: usize) -> Vec<T> {
    case.a
        .iter()
        .skip(from)
        .map(|value| serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("fixture: a rest argument of {}: {e}", case.f)))
        .collect()
}

fn text(case: &Case, at: usize) -> String {
    arg(case, at)
}

fn removing(state: &GameState, gone: &[Str]) -> GameState {
    let mut after = state.clone();
    for id in gone {
        after.permanents.shift_remove(id.as_str());
    }
    after
}

fn dispatch_state(case: &Case, st: &GameState, expected: &Value) -> Option<Result<(), String>> {
    Some(match case.f.as_str() {
        // zones.ts
        "playZonesFor" => check(expected, &play_zones_for(st, &arg(case, 0), &text(case, 1))),
        "grantedTrashPlays" => check(expected, &granted_trash_plays(st, &arg(case, 0), &text(case, 1))),
        "grantedHandPlays" => check(expected, &granted_hand_plays(st, &arg(case, 0), &text(case, 1))),
        "alternatePlays" => check(expected, &alternate_plays(st, &arg(case, 0), &text(case, 1), &arg(case, 2))),
        "leaveZone" => check(expected, &leave_zone(st, &arg(case, 0), &text(case, 1), &arg(case, 2))),

        // enter.ts
        "enterBoard" => check(expected, &e::enter_board(st, &arg(case, 0), &text(case, 1), &arg(case, 2), &arg(case, 3))),
        "takeNextUnitRiders" => check(expected, &e::take_next_unit_riders(st, &arg(case, 0), &text(case, 1))),
        "takeNextUnitKeywords" => check(expected, &e::take_next_unit_keywords(st, &arg(case, 0), &text(case, 1))),
        "baronPitOnBoard" => check(expected, &e::baron_pit_on_board(st)),
        "contested" => check(expected, &e::contested(st, &arg(case, 0), &arg(case, 1))),

        // leave.ts
        "forgetObjects" => check(expected, &l::forget_objects(st, &arg::<Vec<Str>>(case, 0))),
        "departed" => check(expected, &l::departed(st, &removing(st, &arg::<Vec<Str>>(case, 0)))),
        "forgetDeparted" => check(expected, &l::forget_departed(st, &removing(st, &arg::<Vec<Str>>(case, 0)))),

        // hidden.ts
        "facedownCardsAt" => check(expected, &h::facedown_cards_at(st, &text(case, 0))),
        "everyFacedown" => check(expected, &h::every_facedown(st)),
        "facedownCapacity" => check(expected, &h::facedown_capacity(st, &text(case, 0))),
        "alternativeHideCost" => check(expected, &h::alternative_hide_cost(st, &arg(case, 0))),
        "hidesForFree" => check(expected, &h::hides_for_free(st, &arg(case, 0))),
        "hide" => check(expected, &h::hide(st, &arg(case, 0), &text(case, 1), &text(case, 2), arg(case, 3))),
        "facedownAt" => check(expected, &h::facedown_at(st, &text(case, 0))),
        "playableFromFacedown" => check(expected, &h::playable_from_facedown(st, &arg(case, 0), &text(case, 1))),
        "revealFacedown" => check(expected, &h::reveal_facedown(st, &text(case, 0), &text(case, 1), &arg(case, 2))),
        "clearFacedown" => check(expected, &h::clear_facedown(st, &text(case, 0), arg::<Option<String>>(case, 1).as_deref())),
        "trashFacedown" => check(expected, &h::trash_facedown(st, &arg(case, 0))),
        "overfullFacedown" => check(expected, &h::overfull_facedown(st)),
        "trimFacedown" => check(expected, &h::trim_facedown(st, &text(case, 0), &arg::<Vec<Str>>(case, 1))),
        "sweepFacedown" => check(expected, &h::sweep_facedown(st)),
        "narrowToHiddenBattlefield" => check(
            expected,
            &h::narrow_to_hidden_battlefield(st, &arg::<Vec<Str>>(case, 0), arg::<Option<String>>(case, 1).as_deref(), arg::<bool>(case, 2)),
        ),
        "atHiddenBattlefield" => check(expected, &h::at_hidden_battlefield(st, &text(case, 0), &text(case, 1))),
        "leftHiddenBattlefield" => {
            let item: LeftHiddenBattlefieldItem = arg(case, 0);
            check(
                expected,
                &h::left_hidden_battlefield(st, item.hidden_at.as_deref(), item.hidden_free.as_deref(), arg::<usize>(case, 1), &text(case, 2), arg::<bool>(case, 3)),
            )
        }
        "hiddenPlayEffectBattlefield" => check(expected, &h::hidden_play_effect_battlefield(&arg(case, 0), &arg(case, 1))),

        // show-off.ts
        "showOffOf" => check(expected, &o::show_off_of(st, &text(case, 0))),
        "answers" => check(expected, &o::answers(st, &text(case, 0), &arg(case, 1))),
        "showOffChoices" => check(expected, &o::show_off_choices(st, &arg(case, 0), &text(case, 1))),
        "snapshotShownOff" => check(expected, &o::snapshot_shown_off(st, &arg(case, 0), &text(case, 1))),
        _ => return None,
    })
}

fn dispatch_pure(case: &Case, x: &Value) -> Result<(), String> {
    /// `Option<T>` argument passed down by reference.
    fn opt<T: DeserializeOwned>(case: &Case, at: usize) -> Option<T> {
        arg(case, at)
    }
    match case.f.as_str() {
        "hiddenBattlefieldOf" => check(x, &hidden_battlefield_of(&arg(case, 0))),
        "tallyNames" => check(x, &l::tally_names(&text(case, 0), &text(case, 1))),
        "forcedDestination" => check(x, &h::forced_destination(&text(case, 0))),

        "addEnergy" => check(x, &b::add_energy(arg(case, 0), opt::<PaymentRestriction>(case, 1).as_ref())),
        "addPower" => check(x, &b::add_power(&arg(case, 0), arg(case, 1), opt::<PaymentRestriction>(case, 2).as_ref())),
        "onlyFor" => check(x, &b::only_for(&arg(case, 0), arg(case, 1))),
        "onSource" => check(x, &b::on_source(&arg(case, 0))),
        "seq" => check(x, &b::seq(&rest::<Effect>(case, 0))),
        "discardCost" => check(x, &b::discard_cost(arg(case, 0))),
        "chosenCost" => check(x, &b::chosen_cost(&arg(case, 0), &arg(case, 1), opt::<AbilityCostChosenCount>(case, 2).as_ref())),
        "activated" => check(x, &b::activated(&arg::<Vec<AbilityCost>>(case, 0), &arg(case, 1), opt::<AbilityTiming>(case, 2).as_ref())),
        "dealDamage" => check(x, &b::deal_damage(arg(case, 0), arg(case, 1))),
        "dealMightDamage" => check(x, &b::deal_might_damage(&arg(case, 0), arg(case, 1))),
        "draw" => check(x, &b::draw(arg(case, 0), arg(case, 1))),
        "counterSpell" => check(x, &b::counter_spell(arg(case, 0))),
        "modifyMight" => check(x, &b::modify_might(arg(case, 0), &arg(case, 1), opt::<ModifyMightLimits>(case, 2).as_ref(), arg(case, 3))),
        "doubleMight" => check(x, &b::double_might(&arg(case, 0), arg(case, 1))),
        "grantKeywordFor" => check(x, &b::grant_keyword_for(&arg(case, 0), &arg(case, 1), arg(case, 2), arg(case, 3))),
        "createToken" => check(x, &b::create_token(&arg(case, 0), arg(case, 1), opt::<CreateTokenOptions>(case, 2).as_ref())),
        "ifYouDo" => check(x, &b::if_you_do(&arg(case, 0), &arg(case, 1), opt::<Vec<i64>>(case, 2).as_deref())),
        "takeControl" => check(x, &b::take_control(&arg(case, 0), opt::<TakeControlOptions>(case, 1).as_ref(), arg(case, 2))),
        "delay" => check(x, &b::delay(&arg(case, 0), &arg(case, 1))),
        "recall" => check(x, &b::recall(arg(case, 0))),
        "returnToHand" => check(x, &b::return_to_hand(arg(case, 0))),
        "kill" => check(x, &b::kill(arg(case, 0))),
        "banish" => check(x, &b::banish(arg(case, 0))),
        "ready" => check(x, &b::ready(arg(case, 0))),
        "buff" => check(x, &b::buff(arg(case, 0))),
        "stun" => check(x, &b::stun(arg(case, 0))),
        "entersReady" => check(x, &b::enters_ready(opt::<Condition>(case, 0).as_ref())),
        "controlsOtherUnits" => check(x, &b::controls_other_units(arg(case, 0))),
        "scaleDamage" => check(x, &b::scale_damage(arg(case, 0), &arg(case, 1), arg(case, 2))),
        "preventDamage" => check(x, &b::prevent_damage(&arg(case, 0), &arg(case, 1), opt::<PreventDamageOptions>(case, 2).as_ref())),
        "heal" => check(x, &b::heal(arg(case, 0))),
        "exhaust" => check(x, &b::exhaust(arg(case, 0))),
        "replacesDeath" => check(x, &b::replaces_death(&arg(case, 0), &arg(case, 1), opt::<ReplacesDeathOptions>(case, 2).as_ref())),
        "gainXP" => check(x, &b::gain_xp(arg(case, 0))),
        "swapMight" => check(x, &b::swap_might(&arg(case, 0), arg(case, 1), arg(case, 2))),
        "swapLocations" => check(x, &b::swap_locations(arg(case, 0))),
        "mutualDamage" => check(x, &b::mutual_damage(arg(case, 0), arg(case, 1))),
        "readyRunes" => check(x, &b::ready_runes(arg(case, 0))),
        "drawPerBattlefield" => check(x, &b::draw_per_battlefield(opt::<DrawPerBattlefieldOptions>(case, 0).as_ref())),
        "addEnergyToEach" => check(x, &b::add_energy_to_each(arg(case, 0))),
        "seeFacedown" => check(x, &b::see_facedown(opt::<Duration>(case, 0).as_ref())),
        "restrictMovement" => check(x, &b::restrict_movement(&arg(case, 0), arg(case, 1))),
        "banishThenPlay" => check(x, &b::banish_then_play(arg(case, 0), arg(case, 1))),
        "banishThenReplay" => check(x, &b::banish_then_replay(arg(case, 0))),
        "dealDamagePerRevealed" => check(x, &b::deal_damage_per_revealed(arg(case, 0), &arg(case, 1), arg(case, 2))),
        "recycleRevealed" => check(x, &b::recycle_revealed()),
        "returnFromTrash" => check(x, &b::return_from_trash(arg(case, 0), opt::<Keyword>(case, 1).as_ref())),
        "hideIgnoringCosts" => check(x, &b::hide_ignoring_costs(opt::<Duration>(case, 0).as_ref())),
        "alternativeHideCost" => check(x, &b::alternative_hide_cost(&arg(case, 0))),
        "attachSelf" => check(x, &b::attach_self(arg(case, 0))),
        "scorePoint" => check(x, &b::score_point(arg(case, 0), arg(case, 1))),
        "reveal" => check(x, &b::reveal(&arg(case, 0), arg(case, 1), arg(case, 2))),
        "discard" => check(x, &b::discard(arg(case, 0), arg(case, 1))),
        "burn" => check(x, &b::burn(arg(case, 0), arg(case, 1))),
        "recycleFromHand" => check(x, &b::recycle_from_hand(arg(case, 0))),
        "predict" => check(x, &b::predict(arg(case, 0))),
        "lookAtTop" => check(x, &b::look_at_top(arg(case, 0), arg(case, 1))),
        "recycleFromOpponentHand" => {
            check(x, &b::recycle_from_opponent_hand(opt::<EffectRecycleFromOpponentHandExclude>(case, 0).as_ref(), arg(case, 1)))
        }
        "moveUnit" => check(x, &b::move_unit(opt::<MoveUnitTo>(case, 0).as_ref(), arg(case, 1))),
        "playPermission" => check(x, &b::play_permission(&arg(case, 0))),
        "ifThen" => check(x, &b::if_then(&arg(case, 0), &arg(case, 1), opt::<Effect>(case, 2).as_ref())),
        "legionCostReduction" => check(x, &b::legion_cost_reduction(&arg(case, 0))),
        "repeat" => check(x, &b::repeat(&rest::<RepeatCosts>(case, 0))),
        "grantCostKeyword" => check(x, &b::grant_cost_keyword(&arg(case, 0), &rest::<RepeatCosts>(case, 1))),
        "asAbilityCost" => check(x, &b::as_ability_cost(&arg(case, 0))),
        "costAura" => check(x, &b::cost_aura(&arg(case, 0))),
        "keywordAura" => check(x, &b::keyword_aura(&arg(case, 0))),
        "forEachPlayer" => check(x, &b::for_each_player(&arg(case, 0), opt::<EffectForEachPlayerWho>(case, 1).as_ref())),
        "restrict" => check(x, &b::restrict(&arg(case, 0), opt::<PassiveScope>(case, 1).as_ref(), opt::<PassiveCondition>(case, 2).as_ref())),
        "restrictionAura" => check(x, &b::restriction_aura(&arg(case, 0), &arg(case, 1), opt::<RestrictionAuraRest>(case, 2).as_ref())),
        "restrictPlayer" => check(x, &b::restrict_player(&arg(case, 0), opt::<Duration>(case, 1).as_ref(), arg(case, 2))),
        "untargetable" => check(x, &b::untargetable(opt::<UntargetableBy>(case, 0).as_ref(), opt::<PassiveCondition>(case, 1).as_ref())),
        "mode" => check(x, &b::mode(&arg(case, 0), opt::<Targeting>(case, 1).as_ref())),
        "empower" => check(x, &b::empower(&rest::<RepeatCosts>(case, 0))),
        "empowered" => check(x, &b::empowered(&arg(case, 0))),
        "level" => check(x, &b::level(arg(case, 0), &arg(case, 1))),
        "flow" => check(x, &b::flow(&rest::<RepeatCosts>(case, 0))),
        "additionalCost" => check(x, &b::additional_cost(&arg(case, 0), arg(case, 1))),
        "discountNextCard" => check(x, &b::discount_next_card(&arg(case, 0))),
        "allOf" => check(x, &b::all_of(&rest::<Condition>(case, 0))),
        "playedFrom" => check(x, &b::played_from(&arg(case, 0))),
        "otherUnitsTotalMight" => check(x, &b::other_units_total_might(arg(case, 0))),
        "aloneThere" => check(x, &b::alone_there(&arg(case, 0), &arg(case, 1), arg(case, 2))),
        "passive" => check(x, &b::passive(&arg(case, 0), &arg(case, 1), opt::<PassiveCondition>(case, 2).as_ref())),
        "anthemMight" => check(x, &b::anthem_might(arg(case, 0), arg(case, 1))),
        "mightPerUnit" => check(x, &b::might_per_unit(arg(case, 0), &arg(case, 1))),
        "anthemKeyword" => check(x, &b::anthem_keyword(&arg(case, 0), arg(case, 1), arg(case, 2))),
        "spell" => check(x, &b::spell(&text(case, 0), &text(case, 1), &arg(case, 2), &arg(case, 3), opt::<Vec<Keyword>>(case, 4).as_deref())),
        "basicRune" => check(x, &b::basic_rune(&text(case, 0), &arg(case, 1))),
        "channel" => check(x, &b::channel(arg(case, 0), opt::<ChannelOptions>(case, 1).as_ref())),
        "raiseVictoryScore" => check(x, &b::raise_victory_score(arg(case, 0))),
        "detach" => check(x, &b::detach(arg(case, 0))),
        "nearVictory" => check(x, &b::near_victory(&arg(case, 0), arg(case, 1))),
        "showOff" => check(x, &b::show_off(opt::<ShowOffMatch>(case, 0).as_ref())),
        "withShownOff" => check(x, &b::with_shown_off(&arg(case, 0), &arg(case, 1))),
        "banishTopToPlay" => check(x, &b::banish_top_to_play(opt::<EffectBanishTopToPlayUntil>(case, 0).as_ref(), opt::<BanishTopToPlayOptions>(case, 1).as_ref())),
        "setBaseMight" => check(x, &b::set_base_might(&arg(case, 0), opt::<Duration>(case, 1).as_ref(), opt::<DealMightDamageFrom>(case, 2).as_ref())),
        "playThisFromTrashFor" => check(x, &b::play_this_from_trash_for(&arg(case, 0), opt::<PlayThisFromTrashForOptions>(case, 1).as_ref())),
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
fn board_matches_the_typescript_oracle() {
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
        let outcome = catch_unwind(AssertUnwindSafe(|| match input {
            Some(st) => dispatch_state(case, st, &expected).unwrap_or_else(|| panic!("fixture: no dispatch for {}", case.f)),
            None => dispatch_pure(case, &expected),
        }));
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
    println!("board oracle cases: {} pass, {} unported, {} mismatch", passed, skipped, mismatches.len());
    for (f, n) in &pass {
        println!("  pass {f}: {n}");
    }
    for (f, (n, at)) in &unported {
        println!("  unported {f}: {n} (first stops at {at})");
    }
    for m in mismatches.iter().take(25) {
        let short: String = m.chars().take(1500).collect();
        println!("MISMATCH {short}");
    }
    assert!(mismatches.is_empty(), "{} oracle mismatches", mismatches.len());
}

#[test]
fn builder_constants_match_the_typescript_oracle() {
    let fixture = load();
    let wanted = |name: &str| fixture.constants.get(name).unwrap_or_else(|| panic!("no constant {name}")).clone();
    let json = |value: &dyn erased::Json| value.json();
    assert_eq!(json(&b::ONLY_IN_SHOWDOWNS), wanted("onlyInShowdowns"));
    assert_eq!(json(&b::EXHAUST_SELF), wanted("exhaustSelf"));
    assert_eq!(json(&b::RECYCLE_SELF), wanted("recycleSelf"));
    assert_eq!(json(&b::AMBUSH_ENEMY_BATTLEFIELDS), wanted("ambushEnemyBattlefields"));
    assert_eq!(json(&b::ON_YOUR_TURN), wanted("onYourTurn"));
    assert_eq!(json(&b::PAID_ADDITIONAL_COST), wanted("paidAdditionalCost"));
    assert_eq!(json(&b::AT_BATTLEFIELD), wanted("atBattlefield"));
    assert_eq!(json(&b::SHOWED_OFF), wanted("showedOff"));
    assert_eq!(json(&b::WHEN_I_BECOME_EXHAUSTED), wanted("whenIBecomeExhausted"));
}

/// `serde_json::to_value` behind a trait object, for the list above.
mod erased {
    pub trait Json {
        fn json(&self) -> serde_json::Value;
    }
    impl<T: serde::Serialize> Json for T {
        fn json(&self) -> serde_json::Value {
            serde_json::to_value(self).unwrap()
        }
    }
}

/// `basicRune` against the runes `port/cards.json` exports (the same TypeScript
/// builder, with a placeholder id).
#[test]
fn basic_runes_match_the_card_export() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/cards.json");
    let cards = CardsFile::load(path).expect("port/cards.json loads");
    assert_eq!(cards.runes.len(), 6);
    for (domain, card) in &cards.runes {
        let domain: Domain = serde_json::from_value(Value::String(domain.clone())).unwrap();
        let built = b::basic_rune(&card.id, &domain);
        assert_eq!(serde_json::to_value(&built).unwrap(), serde_json::to_value(card).unwrap());
    }
}
