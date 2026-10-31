//! `decks/pool/manifest.json` (plan/PLAN.md B1): every list is legal, says what it
//! is, and is what its source file holds; the exam is exactly `decks/exam`.

use std::path::PathBuf;

use rb_sim::deck_pool::{load, same_list, specs, Split};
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
    let ids: std::collections::HashSet<&str> = pool.train.iter().chain(&pool.exam).map(|d| d.id.as_str()).collect();
    assert_eq!(ids.len(), pool.train.len() + pool.exam.len(), "ids are unique");
}

#[test]
fn each_deck_records_its_legend_and_sideboard() {
    let pool = load().unwrap();
    for d in pool.train.iter().chain(&pool.exam) {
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
    for d in pool.train.iter().chain(&pool.exam) {
        let source: DeckSpec = match d.source.strip_prefix("proper:") {
            Some(alias) => Pool::standard().proper_deck(alias).unwrap_or_else(|| panic!("{alias}")).clone(),
            None => DeckSpec::load(root.join(&d.source)).unwrap_or_else(|e| panic!("{e}: run rb-deck-pool")),
        };
        assert!(same_list(&source, &d.deck), "{} has changed since rb-deck-pool wrote the manifest", d.source);
        assert_eq!(source.sideboard, d.deck.sideboard, "{}'s sideboard has changed: run rb-deck-pool", d.source);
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
}
