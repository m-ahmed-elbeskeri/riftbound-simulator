//! `decks/pool/manifest.json` (plan/PLAN.md B1): every list is legal, says what it
//! is, and is what its source file holds; the exam is exactly `decks/exam`; the
//! training pool comes from `decks/tournament`; `heldout` is lists `train` never saw.

use std::path::PathBuf;

use rb_sim::deck_pool::{load, same_list, specs, DeckPool, Split, MANIFEST_FORMAT};
use rb_sim::{DeckSpec, Pool};

fn repository() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

#[test]
fn every_list_is_legal_and_nothing_was_dropped_silently() {
    let pool = load().expect("the manifest loads and every list passes validate_spec");
    assert!(pool.train.len() >= 20, "plan B1 asks for 20 to 40 real lists at least: {}", pool.train.len());
    // A list found illegal would be reported here, with its errors, rather than gone.
    for bad in &pool.illegal {
        println!("illegal: {}: {}", bad.source, bad.errors.join(", "));
    }
    let ids: std::collections::HashSet<&str> = pool.train.iter().chain(&pool.exam).chain(&pool.heldout).chain(&pool.archive).map(|d| d.id.as_str()).collect();
    assert_eq!(ids.len(), pool.train.len() + pool.exam.len() + pool.heldout.len() + pool.archive.len(), "ids are unique");
}

#[test]
fn each_deck_records_its_legend_and_sideboard() {
    let pool = load().unwrap();
    for d in pool.train.iter().chain(&pool.exam).chain(&pool.heldout).chain(&pool.archive) {
        assert_eq!(d.legend, d.deck.legend, "{}", d.id);
        assert!(Pool::standard().has(&d.legend), "{}", d.id);
        let side: i64 = d.deck.sideboard.iter().flatten().map(|(_, n)| *n).sum();
        assert_eq!(d.sideboard_cards, side, "{}", d.id);
        assert_eq!(d.has_sideboard, side > 0, "{}", d.id);
    }
}

#[test]
fn the_manifest_matches_its_sources() {
    let pool = load().unwrap();
    let root = repository();
    for d in pool.train.iter().chain(&pool.exam).chain(&pool.heldout).chain(&pool.archive) {
        let source: DeckSpec = match d.source.strip_prefix("proper:") {
            Some(alias) => Pool::standard().proper_deck(alias).unwrap_or_else(|| panic!("{alias}")).clone(),
            None => DeckSpec::load(root.join(&d.source)).unwrap_or_else(|e| panic!("{e}: run rb-deck-pool")),
        };
        assert!(same_list(&source, &d.deck), "{} has changed since rb-deck-pool wrote the manifest", d.source);
        assert_eq!(source.sideboard, d.deck.sideboard, "{}'s sideboard has changed: run rb-deck-pool", d.source);
    }
}

#[test]
fn the_key_order_of_a_list_survives_into_the_manifest() {
    // The main deck's key order decides shuffles: the manifest keeps the file's.
    let pool = load().unwrap();
    let root = repository();
    for d in pool.train.iter().chain(&pool.heldout) {
        let source = DeckSpec::load(root.join(&d.source)).unwrap();
        let (a, b): (Vec<&String>, Vec<&String>) = (source.main.keys().collect(), d.deck.main.keys().collect());
        assert_eq!(a, b, "{}", d.source);
    }
}

#[test]
fn the_exam_is_exactly_decks_exam() {
    let pool = load().unwrap();
    let mut files: Vec<String> = std::fs::read_dir(repository().join("decks/exam")).unwrap().map(|e| format!("decks/exam/{}", e.unwrap().file_name().to_str().unwrap())).collect();
    files.sort();
    let listed: Vec<String> = pool.exam.iter().map(|d| d.source.clone()).collect();
    assert_eq!(listed, files);
}

#[test]
fn a_game_can_draw_from_each_split() {
    assert!(!specs(Split::Train).unwrap().is_empty());
    assert!(!specs(Split::Exam).unwrap().is_empty());
    assert!(!specs(Split::Heldout).unwrap().is_empty());
}

#[test]
fn train_comes_from_the_tournament_folder_and_says_its_tier() {
    let pool = load().unwrap();
    for d in pool.train.iter().chain(&pool.heldout) {
        assert!(d.source.starts_with("decks/tournament/"), "{}", d.source);
        // A repaired stand-in keeps the tier of the list it stands in for, named by its prefix.
        let repaired = d.source.strip_prefix("decks/tournament/repaired/");
        if let Some(name) = repaired {
            assert!(name.ends_with("-repaired.json"), "{}", d.source);
        }
        let want = if d.source.contains("/community/") || repaired.is_some_and(|n| n.starts_with("community-")) {
            2
        } else if d.source.contains("/pre-radiance/") || repaired.is_some_and(|n| n.starts_with("pre-radiance-")) {
            3
        } else {
            1
        };
        assert_eq!(d.tier, Some(want), "{}", d.source);
        assert!(!d.field || want == 1, "{}: only a tournament list speaks for the field", d.source);
    }
    for d in &pool.archive {
        assert!(!d.source.starts_with("decks/tournament/"), "{}", d.source);
        assert_eq!(d.tier, None, "{}", d.source);
    }
    assert!(pool.train.iter().all(|d| d.source.ends_with(".json")));
}

#[test]
fn a_sampler_can_weight_legends_evenly() {
    let pool = load().unwrap();
    for d in &pool.train {
        let lists = pool.train.iter().filter(|o| o.legend == d.legend).count() as i64;
        assert_eq!(d.legend_lists, Some(lists), "{}", d.id);
    }
}

#[test]
fn heldout_is_about_one_in_eight_and_never_seen_in_train() {
    let pool = load().unwrap();
    let total = pool.train.len() + pool.heldout.len();
    assert_eq!(pool.heldout.len(), (total + 4) / 8, "one list in eight");
    for d in &pool.heldout {
        let (held, kept) = (pool.heldout.iter().filter(|t| t.legend == d.legend).count(), pool.train.iter().filter(|t| t.legend == d.legend).count());
        assert!(kept >= 1, "{} was its Legend's only list", d.id);
        assert!(held <= kept, "{}: more of its Legend held out than kept", d.id);
        assert!(!pool.train.iter().any(|t| same_list(&t.deck, &d.deck)), "{} has a twin in train", d.id);
    }
    let legends: std::collections::HashSet<&str> = pool.heldout.iter().map(|d| d.legend.as_str()).collect();
    assert!(legends.len() >= 2, "held-out lists spread across Legends");
    for legend in &legends {
        let held = pool.heldout.iter().filter(|d| d.legend == *legend).count();
        let others = pool.heldout.iter().map(|d| d.legend.as_str()).collect::<std::collections::HashSet<_>>().len();
        assert!(held <= pool.heldout.len() / others + 1, "{legend} holds {held} of {} held-out lists", pool.heldout.len());
    }
}

#[test]
fn every_legend_is_in_train_or_said_to_be_missing() {
    let pool = load().unwrap();
    for legend in Pool::standard().legends() {
        let id = legend.id.to_string();
        let in_train = pool.train.iter().any(|d| d.legend == id);
        assert_ne!(in_train, pool.legends_missing.contains(&id), "{id}");
    }
}

#[test]
fn a_manifest_with_an_illegal_list_is_found_out() {
    // `load` refuses what `invalid` finds, in train, exam and heldout alike.
    let mut text: serde_json::Value = serde_json::from_str(&serde_json::to_string(load().unwrap()).unwrap()).unwrap();
    text["heldout"][0]["deck"]["main"] = serde_json::json!({ "no-such-card": 40 });
    let broken = DeckPool::from_json(&text.to_string()).unwrap();
    assert_eq!(broken.format, MANIFEST_FORMAT);
    assert_eq!(broken.invalid(Pool::standard(), Split::Heldout).len(), 1);
    assert!(broken.invalid(Pool::standard(), Split::Train).is_empty());
}
