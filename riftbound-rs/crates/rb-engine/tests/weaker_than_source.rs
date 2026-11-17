//! "With less Might than me" (Vilemaw, Alpha Wildclaw) compares Might as it stands, buffs included
//! (R143.2.a.1 (2026-10-09)): the boards of `engine/tests/weaker-than-source.test.ts`, with the TypeScript
//! oracle's answers, in `weaker/fixture.json` (`weaker/gen-fixture.ts` writes it). Both engines read the
//! subject's printed Might there until 2026-11-16: a 6 Might Rengar with Onslaught (12) attacked Vilemaw (8)
//! and dealt no combat damage.

use rb_data::GameState;
use rb_engine::layers::characteristics_of;
use serde_json::Value;

#[test]
fn less_might_than_me_reads_might_as_it_stands() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/weaker/fixture.json")).expect("the fixture reads");
    let cases: Vec<Value> = serde_json::from_str(&text).expect("the fixture parses");
    assert_eq!(cases.len(), 7);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let state: GameState = serde_json::from_value(case["state"].clone()).unwrap_or_else(|e| panic!("{name}: the state loads: {e}"));
        let c = characteristics_of(&state, "subject", None);
        assert_eq!(c.might, case["might"].as_i64().unwrap(), "{name}: Might");
        assert_eq!(c.silenced, case["silenced"].as_bool().unwrap(), "{name}: silenced by Vilemaw");
        let shielded = serde_json::to_value(&c.restrictions).unwrap().as_array().unwrap().iter().any(|r| r["what"] == "beChosen");
        assert_eq!(shielded, case["shielded"].as_bool().unwrap(), "{name}: shielded by Alpha Wildclaw");
    }
}
