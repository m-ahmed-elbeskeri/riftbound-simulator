//! `sim/deck.ts` against TypeScript's own answers (`tests/deck-oracle.jsonl`,
//! `npx tsx sim/cli/sim-diff.ts decks`): the same `randomDeck` text from the same
//! seed, the same `validateSpec` errors in the same order, the same `sideboarded`
//! results. Also the pool order and the proper decks.

use rb_core::Rng;
use rb_sim::{random_deck, sideboarded, validate_spec, DeckSpec, Pool};
use serde_json::Value;

fn strings(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_owned()).collect()
}

#[test]
fn deck_oracle_agrees() {
    let pool = Pool::standard();
    let text = include_str!("deck-oracle.jsonl");
    let (mut randoms, mut checks, mut swaps) = (0, 0, 0);
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let row: Value = serde_json::from_str(line).unwrap();
        let kind = row["kind"].as_str().unwrap();
        let spec: DeckSpec = serde_json::from_value(row["spec"].clone()).unwrap();
        match kind {
            "random" => {
                let seed = row["seed"].as_i64().unwrap();
                let drawn = random_deck(pool, &mut Rng::new(seed), row["legend"].as_str());
                assert_eq!(serde_json::to_string(&drawn).unwrap(), serde_json::to_string(&spec).unwrap(), "randomDeck, seed {seed}");
                assert_eq!(validate_spec(pool, &drawn), strings(&row["errors"]), "validateSpec of a random deck, seed {seed}");
                randoms += 1;
            }
            "sideboarded" => {
                let pairs: Vec<(String, String)> = serde_json::from_value(row["swaps"].clone()).unwrap();
                let (after, errors) = sideboarded(pool, &spec, &pairs, row["champion"].as_str());
                let want: DeckSpec = serde_json::from_value(row["after"].clone()).unwrap();
                assert_eq!(errors, strings(&row["errors"]), "sideboarded {}", row["case"]);
                assert_eq!(serde_json::to_string(&after).unwrap(), serde_json::to_string(&want).unwrap(), "sideboarded {}", row["case"]);
                swaps += 1;
            }
            _ => {
                assert_eq!(validate_spec(pool, &spec), strings(&row["errors"]), "validateSpec, {kind}: {line}");
                checks += 1;
            }
        }
    }
    println!("deck oracle: {randoms} random decks, {checks} verdicts, {swaps} sideboardings");
    assert!(randoms >= 98 && checks > 50 && swaps > 20);
}

#[test]
fn pool_is_in_node_order_with_every_card() {
    let pool = Pool::standard();
    assert_eq!(pool.cards().len(), 1085);
    // `cards.json` is sorted by id; the pool is per module, by export name
    // (port/DETERMINISM.md section 5). The random decks above prove the order
    // itself; this says it is not the export's by accident.
    let ids: Vec<&str> = pool.cards().iter().map(|c| c.id.as_str()).collect();
    let mut sorted = ids.clone();
    sorted.sort_unstable();
    assert_ne!(ids, sorted, "the pool should not be in sorted export order");
    assert!(ids.iter().all(|id| pool.has(id)));
}

#[test]
fn proper_decks_are_legal() {
    let pool = Pool::standard();
    let aliases: Vec<&str> = pool.proper_decks().keys().map(String::as_str).collect();
    assert_eq!(aliases, ["yi", "vex", "kennen", "irelia"]);
    for (alias, spec) in pool.proper_decks() {
        assert_eq!(validate_spec(pool, spec), Vec::<String>::new(), "{alias}");
    }
}

#[test]
fn deck_files_load() {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../decks/proper/");
    for file in std::fs::read_dir(root).unwrap().flatten() {
        let spec = DeckSpec::load(file.path()).unwrap();
        assert!(!spec.main.is_empty(), "{:?}", file.path());
    }
    assert_eq!(&DeckSpec::load(format!("{root}irelia.json")).unwrap().legend, &Pool::standard().proper_deck("irelia").unwrap().legend);
}
