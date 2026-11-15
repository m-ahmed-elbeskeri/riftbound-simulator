//! The learned deck builder's masks (`src/build_space.rs`, plan C7a) against
//! `validate_spec`: the same answer as asking it about one more copy, on random
//! partial lists for every Legend; whole builds made under them are legal; and
//! every list in the deck pool can be built step by step under them.

use rb_core::Rng;
use rb_sim::build_space::{addable_by_validation, card_addable_by_validation, BuildSpace};
use rb_sim::deck_pool::{self, same_list, Split};
use rb_sim::{validate_spec, DeckSpec, Pool};

fn choose(mask: &[bool], r: &mut Rng) -> Option<usize> {
    let open: Vec<usize> = (0..mask.len()).filter(|&i| mask[i]).collect();
    if open.is_empty() {
        None
    } else {
        Some(open[r.below(open.len())])
    }
}

/// A random build under the masks: champion, `main_to` main copies, then (if the main deck
/// is full) runes, battlefields and `side_to` sideboard copies.
struct Partial {
    champion: usize,
    main: Vec<i64>,
    side: Vec<i64>,
    order: Vec<usize>,
    runes: i64,
    battlefields: Vec<usize>,
}

fn build(space: &BuildSpace, r: &mut Rng, main_to: i64, side_to: i64) -> Partial {
    let n = space.main.len();
    let champion = r.below(space.champions.len());
    let mut p = Partial { champion, main: vec![0; n], side: vec![0; n], order: vec![space.champion_main[champion]], runes: 6, battlefields: Vec::new() };
    p.main[space.champion_main[champion]] = 1;
    while p.main.iter().sum::<i64>() < main_to {
        let i = choose(&space.main_mask(&p.main, &p.side).unwrap(), r).expect("a partial main deck can always grow to 40");
        p.main[i] += 1;
        p.order.push(i);
    }
    let options = space.rune_options();
    p.runes = options[r.below(options.len())];
    for _ in 0..3 {
        let i = choose(&space.battlefield_mask(&p.battlefields), r).expect("three battlefields");
        p.battlefields.push(i);
    }
    while p.side.iter().sum::<i64>() < side_to {
        match choose(&space.side_mask(&p.main, &p.side).unwrap(), r) {
            Some(i) => p.side[i] += 1,
            None => break,
        }
    }
    p
}

fn spec_of(space: &BuildSpace, p: &Partial) -> DeckSpec {
    space.spec("test", p.champion, &p.main, &p.order, p.runes, &p.battlefields, &p.side).unwrap()
}

/// The fast mask against `validate_spec` for 10 cards it refuses and 10 it allows, at random:
/// every Legend, part way through the main deck, near its end, full, and with sideboards part
/// way and full. A whole validation per card is slow in a debug build, so all of one Legend's
/// cards are compared only for a few Legends (`full`).
#[test]
fn masks_agree_with_validate_spec() {
    let pool = Pool::standard();
    let legends = BuildSpace::legends(pool);
    assert!(legends.len() >= 30, "only {} legends", legends.len());
    let mut checked = 0;
    let mut refused = 0;
    for (k, legend) in legends.iter().enumerate() {
        let space = BuildSpace::new(pool, legend).unwrap();
        let mut r = Rng::new(1000 + k as i64);
        let full = k == 0;
        for &(main_to, side_to) in &[(1 + r.below(39) as i64, 0), (38, 0), (40, 0), (40, 1 + r.below(9) as i64), (40, 10)] {
            let p = build(&space, &mut r, main_to, side_to);
            let mut spec = spec_of(&space, &p);
            if main_to < 40 {
                // Before the rune and battlefield steps: a partial list has neither.
                spec.runes.clear();
                spec.battlefields.clear();
            }
            let base = validate_spec(pool, &spec);
            for side in [false, true] {
                if side && main_to < 40 {
                    continue;
                }
                let fast = if side { space.side_mask(&p.main, &p.side).unwrap() } else { space.main_mask(&p.main, &p.side).unwrap() };
                if full {
                    assert_eq!(fast, addable_by_validation(pool, &space, &spec, side), "{legend}: side {side}, {main_to} main and {side_to} side copies");
                    checked += fast.len();
                    continue;
                }
                let allowed: Vec<usize> = (0..fast.len()).filter(|&i| fast[i]).collect();
                let blocked: Vec<usize> = (0..fast.len()).filter(|&i| !fast[i]).collect();
                let mut sample = Vec::new();
                for _ in 0..10.min(blocked.len()) {
                    sample.push(blocked[r.below(blocked.len())]);
                    refused += 1;
                }
                for _ in 0..10.min(allowed.len()) {
                    sample.push(allowed[r.below(allowed.len())]);
                }
                for i in sample {
                    assert_eq!(fast[i], card_addable_by_validation(pool, &space, &spec, side, i, &base), "{legend}: {} with side {side}, {main_to} main and {side_to} side copies", space.main[i]);
                    checked += 1;
                }
            }
        }
    }
    assert!(checked >= 5000 && refused >= 2000, "{checked} checked, {refused} refused");
}

#[test]
fn builds_under_the_masks_are_legal() {
    let pool = Pool::standard();
    for (k, legend) in BuildSpace::legends(pool).iter().enumerate() {
        let space = BuildSpace::new(pool, legend).unwrap();
        assert!(!space.domains.is_empty() && space.domains.len() <= 2, "{legend}: {:?}", space.domains);
        let mut r = Rng::new(7 + k as i64);
        for side_to in [0, 4, 10] {
            let p = build(&space, &mut r, 40, side_to);
            let spec = spec_of(&space, &p);
            assert_eq!(validate_spec(pool, &spec), Vec::<String>::new(), "{legend}: {}", serde_json::to_string(&spec).unwrap());
            assert_eq!(rb_sim::deck::main_count(&spec), 40);
        }
    }
}

#[test]
fn every_pool_list_builds_under_the_masks() {
    let pool = Pool::standard();
    let manifest = deck_pool::load().unwrap();
    let mut built = 0;
    for split in [Split::Train, Split::Heldout, Split::Exam, Split::Archive] {
        for entry in manifest.decks(split) {
            let deck = &entry.deck;
            if split == Split::Archive && !validate_spec(pool, deck).is_empty() {
                continue;
            }
            let space = BuildSpace::new(pool, &deck.legend).unwrap();
            let (champion, main, side) = space.counts_of(deck).unwrap_or_else(|e| panic!("{}: {e}", entry.id));
            // The main deck's copies in the list's own order, the champion's first copy placed already.
            let mut order = Vec::new();
            let mut left = main.clone();
            left[space.champion_main[champion]] -= 1;
            let mut keys = Vec::new();
            for id in deck.main.keys() {
                let i = space.main.iter().position(|m| m == id).unwrap();
                keys.push(i);
                for _ in 0..left[i] {
                    order.push(i);
                }
                left[i] = 0;
            }
            let side_order: Vec<usize> = (0..side.len()).flat_map(|i| std::iter::repeat(i).take(side[i] as usize)).collect();
            let (main_masks, side_masks) = space.sequence_masks(champion, &order, &side_order).unwrap_or_else(|e| panic!("{}: {e}", entry.id));
            assert_eq!(main_masks.len(), 39, "{}", entry.id);
            assert_eq!(side_masks.len(), side_order.len() + 1);
            let first = deck.runes.get(&space.domains[0]).copied().unwrap_or(0);
            assert!(space.rune_options().contains(&first), "{}: runes {:?}", entry.id, deck.runes);
            let mut bfs = Vec::new();
            for id in &deck.battlefields {
                let i = space.battlefields.iter().position(|b| b == id).unwrap_or_else(|| panic!("{}: battlefield {id}", entry.id));
                assert!(space.battlefield_mask(&bfs)[i], "{}: battlefield {id}", entry.id);
                bfs.push(i);
            }
            let rebuilt = space.spec(&deck.name, champion, &main, &keys, first, &bfs, &side).unwrap();
            assert!(same_list(&rebuilt, deck), "{}", entry.id);
            let side_of = |d: &DeckSpec| -> Vec<(String, i64)> {
                let mut rows: Vec<(String, i64)> = d.sideboard.clone().unwrap_or_default().into_iter().filter(|(_, n)| *n > 0).collect();
                rows.sort();
                rows
            };
            assert_eq!(side_of(&rebuilt), side_of(deck), "{}", entry.id);
            assert_eq!(validate_spec(pool, &rebuilt), Vec::<String>::new(), "{}", entry.id);
            built += 1;
        }
    }
    // 105 and more until the 2026-11-23 bans (in the engine from 2026-11-15) moved 81
    // tournament lists and 26 archived ones to `illegal`: 65 since.
    assert!(built >= 60, "{built} lists");
}
