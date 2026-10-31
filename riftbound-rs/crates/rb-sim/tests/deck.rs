//! `sim/deck.ts` against TypeScript's own answers (`tests/deck-oracle.jsonl`,
//! `npx tsx sim/cli/sim-diff.ts decks`): the same `randomDeck` text from the same
//! seed, the same `validateSpec` errors in the same order, the same `sideboarded`
//! results. Also the pool order and the proper decks.

use rb_core::{fnv64, Rng};
use rb_sim::{crossover, deck_key, diff_decks, mutate, random_deck, sideboarded, validate_spec, DeckSpec, Pool};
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

fn spec_hash(spec: &DeckSpec) -> String {
    fnv64(&serde_json::to_string(spec).unwrap())
}

/// `mutate` chains from a random deck of every Legend, `crossover`s of them, `deckKey`
/// and `diffDecks`, against `tests/deck-ops.jsonl` (`sim-diff.ts deckops`).
#[test]
fn deck_operators_agree() {
    let pool = Pool::standard();
    let (mut mutations, mut crosses, mut kinds) = (0, 0, std::collections::BTreeMap::new());
    for line in include_str!("deck-ops.jsonl").lines().filter(|l| !l.trim().is_empty()) {
        let row: Value = serde_json::from_str(line).unwrap();
        let seed = row["seed"].as_i64().unwrap();
        let mut r = Rng::new(seed);
        let mut first = random_deck(pool, &mut r, row["legend"].as_str());
        if let Some(neeko) = row.get("neeko") {
            let out = neeko["out"].as_str().unwrap();
            let left = first.main[out] - 1;
            if left > 0 {
                first.main.insert(out.to_owned(), left);
            } else {
                first.main.shift_remove(out);
            }
            *first.main.entry(neeko["card"].as_str().unwrap().to_owned()).or_insert(0) += 1;
        }
        assert_eq!(spec_hash(&first), row["first"].as_str().unwrap(), "first deck, seed {seed}: {}", serde_json::to_string(&first).unwrap());
        assert_eq!(deck_key(&first), row["firstKey"].as_str().unwrap(), "deckKey, seed {seed}");
        let mut spec = first.clone();
        for (k, step) in row["steps"].as_array().unwrap().iter().enumerate() {
            let (next, mutation) = mutate(pool, &spec, &mut r);
            assert_eq!(spec_hash(&next), step["h"].as_str().unwrap(), "mutate, seed {seed} step {k}: {} ({mutation:?})", serde_json::to_string(&next).unwrap());
            assert_eq!(mutation.kind, step["mutation"]["kind"].as_str().unwrap(), "mutation kind, seed {seed} step {k}");
            assert_eq!(mutation.detail, step["mutation"]["detail"].as_str().unwrap(), "mutation detail, seed {seed} step {k}");
            assert_eq!(fnv64(&deck_key(&next)), step["key"].as_str().unwrap(), "deckKey, seed {seed} step {k}: {}", deck_key(&next));
            assert_eq!(diff_decks(pool, &spec, &next), step["diff"].as_str().unwrap(), "diffDecks, seed {seed} step {k}");
            assert_eq!(validate_spec(pool, &next), strings(&step["errors"]), "validateSpec, seed {seed} step {k}");
            *kinds.entry(mutation.kind).or_insert(0) += 1;
            mutations += 1;
            spec = next;
        }
        let child = crossover(pool, &first, &spec, &mut r);
        assert_eq!(spec_hash(&child), row["child"].as_str().unwrap(), "crossover, seed {seed}: {}", serde_json::to_string(&child).unwrap());
        assert_eq!(fnv64(&deck_key(&child)), row["childKey"].as_str().unwrap(), "deckKey of a child, seed {seed}");
        assert_eq!(diff_decks(pool, &first, &child), row["childDiff"].as_str().unwrap(), "diffDecks of a child, seed {seed}");
        assert_eq!(validate_spec(pool, &child), strings(&row["childErrors"]), "validateSpec of a child, seed {seed}");
        crosses += 1;
        if let Some(legend) = row.get("otherLegend").and_then(Value::as_str) {
            // Parents of different Legends: the child is one of them, unchanged.
            let other = random_deck(pool, &mut r, Some(legend));
            assert_eq!(spec_hash(&other), row["other"].as_str().unwrap(), "other deck, seed {seed}");
            let foreign = crossover(pool, &child, &other, &mut r);
            assert_eq!(spec_hash(&foreign), row["foreign"].as_str().unwrap(), "crossover across Legends, seed {seed}");
            assert_eq!(fnv64(&deck_key(&foreign)), row["foreignKey"].as_str().unwrap(), "deckKey across Legends, seed {seed}");
        }
    }
    println!("deck operators: {mutations} mutations {kinds:?}, {crosses} crossovers");
    assert!(kinds.len() == 4 && crosses >= 78, "every kind of mutation is exercised: {kinds:?}");
}

/// `deckKey` sorts ids with `localeCompare`, which is byte order only for this alphabet.
#[test]
fn deck_ids_sort_as_bytes_under_locale_compare() {
    for c in Pool::standard().cards() {
        assert!(c.id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'), "{}", c.id);
    }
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
