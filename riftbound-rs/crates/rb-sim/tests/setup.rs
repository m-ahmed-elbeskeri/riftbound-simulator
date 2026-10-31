//! `sim/setup.ts` against `port/rng-vectors.json`: both seats' shuffled decks,
//! the battlefields and the dealt state's hash. Every trace's `start` hash is
//! checked in `traces.rs`.

mod common;

use rb_diff::summary::state_hash;
use rb_sim::{deal, duel_setup, on_big_stack, Pool};
use serde_json::Value;

#[test]
fn duel_setup_vectors() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/rng-vectors.json");
    let vectors: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let cases = vectors["duelSetup"].as_array().unwrap();
    assert!(!cases.is_empty());
    let pool = Pool::standard();
    let by_legend = |legend: &str| pool.proper_decks().values().find(|d| d.legend == legend).unwrap().clone();
    on_big_stack(|| {
        for case in cases {
            let seed = case["seed"].as_i64().unwrap();
            let a = by_legend(case["decks"][0].as_str().unwrap());
            let b = by_legend(case["decks"][1].as_str().unwrap());
            let setup = duel_setup(pool, &a, &b, seed, [None, None]);
            for (seat, want) in case["seats"].as_object().unwrap() {
                let got = &setup.seats[seat.as_str()];
                assert_eq!(serde_json::to_value(&got.deck.main_deck).unwrap(), want["mainDeck"], "seed {seed} {seat} main deck");
                assert_eq!(serde_json::to_value(&got.deck.rune_deck).unwrap(), want["runeDeck"], "seed {seed} {seat} rune deck");
                assert_eq!(serde_json::to_value(&got.battlefield).unwrap(), want["battlefield"], "seed {seed} {seat} battlefield");
            }
            let state = deal(pool, &a, &b, seed, [None, None]).unwrap();
            assert_eq!(state_hash(&state).unwrap(), case["startHash"].as_str().unwrap(), "seed {seed} start hash");
        }
        println!("{} duelSetup vectors", cases.len());
    });
}

#[test]
fn a_named_battlefield_overrides_the_seed() {
    let pool = Pool::standard();
    let yi = pool.proper_deck("yi").unwrap();
    let vex = pool.proper_deck("vex").unwrap();
    let wanted = [Some(yi.battlefields[2].as_str()), Some("no-such-battlefield")];
    let setup = duel_setup(pool, yi, vex, 1, wanted);
    assert_eq!(setup.seats["p1"].battlefield.as_deref(), Some(format!("p1-{}", yi.battlefields[2]).as_str()));
    // A name the deck does not hold falls back to the seed's choice.
    assert_eq!(setup.seats["p2"].battlefield, duel_setup(pool, yi, vex, 1, [None, None]).seats["p2"].battlefield);
}
