//! Milestone A2's check: every card in `port/cards.json` loads into the
//! generated types and comes back out identical. A field the generator
//! missed, a shape it got wrong, or a number that is not an integer fails
//! here (every struct and variant denies unknown fields).

use rb_data::{CardInstance, CardTable, CardsFile, Cost};
use serde_json::Value;

const CARDS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/cards.json");

fn file_value() -> Value {
    let text = std::fs::read_to_string(CARDS).expect("port/cards.json (run `npx tsx sim/cli/export-cards.ts`)");
    serde_json::from_str(&text).expect("cards.json is JSON")
}

/// Every card object in the file, with where it came from.
fn every_card(file: &Value) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for c in file["cards"].as_array().unwrap() {
        out.push((c["id"].as_str().unwrap().to_owned(), c.clone()));
    }
    for section in ["runes", "tokens", "battlefieldTokens"] {
        for (k, c) in file[section].as_object().unwrap() {
            out.push((format!("{section}.{k}"), c.clone()));
        }
    }
    out
}

#[test]
fn every_card_round_trips() {
    let file = file_value();
    let cards = every_card(&file);
    assert!(cards.len() > 1000, "only {} cards", cards.len());
    let mut failures = Vec::new();
    for (id, json) in &cards {
        match serde_json::from_value::<CardInstance>(json.clone()) {
            Err(e) => failures.push(format!("{id}: does not load: {e}")),
            Ok(card) => {
                let back = serde_json::to_value(&card).unwrap();
                if &back != json {
                    failures.push(format!("{id}: changed on the way back\n  in:  {json}\n  out: {back}"));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{} of {} cards fail:\n{}", failures.len(), cards.len(), failures.iter().take(20).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn the_whole_file_round_trips() {
    let file = file_value();
    let parsed: CardsFile = serde_json::from_value(file.clone()).unwrap();
    assert_eq!(serde_json::to_value(&parsed).unwrap(), file);
    assert_eq!(parsed.counts.cards, parsed.cards.len());
}

/// port/DETERMINISM.md: the engine reads a Power cost's domains in key order,
/// so a Record must keep its order through Rust, not just its contents.
#[test]
fn records_keep_their_key_order() {
    let cost: Cost = serde_json::from_str(r#"{"energy":2,"power":{"order":1,"calm":1,"body":2},"anyPower":0}"#).unwrap();
    assert_eq!(serde_json::to_string(&cost.power).unwrap(), r#"{"order":1,"calm":1,"body":2}"#);
}

#[test]
fn unknown_fields_are_refused() {
    let file = file_value();
    let mut legend = file["cards"].as_array().unwrap().iter().find(|c| c["id"] == "wuju-bladesman").unwrap().clone();
    legend["abilities"][0]["modification"]["notAField"] = Value::from(1);
    assert!(serde_json::from_value::<CardInstance>(legend).is_err());
}

#[test]
fn the_table_compiles() {
    let table = CardTable::compile(CardsFile::load(CARDS).unwrap()).unwrap();
    let yi = table.get("wuju-bladesman").unwrap();
    assert_eq!(table.name_text(table.name(yi)), "Wuju Bladesman");
    assert_eq!(table.pool().count(), file_value()["cards"].as_array().unwrap().len());
    // The names the engine looks for by hand (port/PORT-SPECIAL-CASES.md).
    let gold = table.token("gold").unwrap();
    assert_eq!(table.name(gold), table.name_id("Gold").unwrap());
    assert_eq!(table.name_text(table.name(table.battlefield_token("brush").unwrap())), "Brush");
    assert_eq!(table.name_text(table.name(table.battlefield_token("baronPit").unwrap())), "Baron Pit");
    assert!(table.rune("fury").is_some() && table.rune("order").is_some());
    assert!(table.pool().any(|c| table.is_banned(c)));
}
