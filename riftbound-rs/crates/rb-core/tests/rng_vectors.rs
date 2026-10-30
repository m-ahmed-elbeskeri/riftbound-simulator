//! `port/rng-vectors.json` (written by `sim/referee/rng-vectors.ts`): the
//! Rust RNG gives the TypeScript's numbers exactly.

use rb_core::{mix, pick, shuffle, Rng};
use serde_json::Value;

fn vectors() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/rng-vectors.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn ints(v: &Value) -> Vec<i64> {
    v.as_array().unwrap().iter().map(|x| x.as_i64().unwrap()).collect()
}

#[test]
fn mulberry32_matches() {
    let v = vectors();
    let cases = v["mulberry32"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        // Seeds include fractions and negatives (1.5, -1): JS truncates and wraps them.
        let seed = case["seed"].as_f64().unwrap();
        let mut r = Rng::from_js(seed);
        for (i, want) in ints(&case["u32"]).into_iter().enumerate() {
            assert_eq!(i64::from(r.next_u32()), want, "seed {seed}, output {i}");
        }
        let mut r = Rng::from_js(seed);
        for (i, want) in case["floats"].as_array().unwrap().iter().enumerate() {
            assert_eq!(r.next_f64(), want.as_f64().unwrap(), "seed {seed}, float {i}");
        }
    }
}

#[test]
fn mix_matches() {
    let v = vectors();
    for case in v["mix"].as_array().unwrap() {
        let seed = case["seed"].as_i64().unwrap();
        let salts = ints(&case["salts"]);
        assert_eq!(i64::from(mix(seed, &salts)), case["out"].as_i64().unwrap(), "mix({seed}, {salts:?})");
    }
}

#[test]
fn shuffle_matches() {
    let v = vectors();
    for case in v["shuffle"].as_array().unwrap() {
        let seed = case["seed"].as_i64().unwrap();
        let n = case["n"].as_u64().unwrap() as i64;
        let xs: Vec<i64> = (0..n).collect();
        let got = shuffle(&xs, &mut Rng::new(seed));
        assert_eq!(got, ints(&case["out"]), "shuffle seed {seed} n {n}");
    }
}

#[test]
fn pick_matches() {
    let v = vectors();
    for case in v["pick"].as_array().unwrap() {
        let seed = case["seed"].as_i64().unwrap();
        let from = ints(&case["from"]);
        let mut r = Rng::new(seed);
        let got: Vec<i64> = ints(&case["out"]).iter().map(|_| *pick(&from, &mut r)).collect();
        assert_eq!(got, ints(&case["out"]), "pick seed {seed}");
    }
}
