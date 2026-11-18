//! Ezreal, Prodigy's "optional additional costs you pay cost [1] or [A] less" is the player's choice (R355.1.a),
//! `discountPower` on a play: the boards of `engine/tests/discount-choice.test.ts`, with the TypeScript oracle's
//! answers, in `discount/fixture.json` (`discount/gen-fixture.ts` writes it). Both engines took the [1] whenever
//! the cost had any until 2026-11-17, so Bellows Breath's [Repeat] ([1][Mind]) could never keep its Power.

use rb_data::{Action, ActionResult, CostOptions, GameState, PlayerId};
use rb_engine::actions::apply_action;
use rb_engine::costing::total_cost_of;
use rb_engine::legal::legal_actions;
use serde_json::{json, Value};

fn options(discount_power: bool) -> CostOptions {
    serde_json::from_value(if discount_power { json!({"payRepeats": [0], "discountPower": true}) } else { json!({"payRepeats": [0]}) }).expect("cost options load")
}

#[test]
fn one_or_a_less_is_a_choice() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/discount/fixture.json")).expect("the fixture reads");
    let cases: Vec<Value> = serde_json::from_str(&text).expect("the fixture parses");
    assert_eq!(cases.len(), 2);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let state: GameState = serde_json::from_value(case["state"].clone()).unwrap_or_else(|e| panic!("{name}: the state loads: {e}"));
        let legal: Vec<Action> = legal_actions(&state, &PlayerId::P1).into_iter().filter(|a| matches!(a, Action::PlaySpell { .. })).collect();
        assert_eq!(serde_json::to_value(&legal).unwrap(), case["legal"], "{name}: the casts offered");
        assert_eq!(serde_json::to_value(total_cost_of(&state, &PlayerId::P1, "breath", Some(&options(false)))).unwrap(), case["energyOff"], "{name}: the [1] off");
        assert_eq!(serde_json::to_value(total_cost_of(&state, &PlayerId::P1, "breath", Some(&options(true)))).unwrap(), case["powerOff"], "{name}: the [A] off");
        let forced: Action = serde_json::from_value(json!({"type": "playSpell", "playerId": "p1", "cardId": "breath", "targets": [], "payRepeats": [0], "discountPower": true})).unwrap();
        assert_eq!(matches!(apply_action(&state, &forced), ActionResult::Ok(_)), case["forcedOk"].as_bool().unwrap(), "{name}: the choice where there is none");
        if !case["chosen"].is_null() {
            let chosen: Action = serde_json::from_value(case["chosen"].clone()).unwrap();
            let ActionResult::Ok(done) = apply_action(&state, &chosen) else { panic!("{name}: the chosen play is refused") };
            assert_eq!(serde_json::to_value(&done.state.players["p1"].rune_pool).unwrap(), case["poolAfter"], "{name}: what is left");
        }
    }
}
