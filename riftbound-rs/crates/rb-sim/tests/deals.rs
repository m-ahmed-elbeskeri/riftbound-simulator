//! How `VecEnv` and `MatchEnv` deal a game's lists (`rb_sim::deals`, `port/OBS.md`
//! "Sampling"): `random_share` mixes random legal decks into a list's draws, and at 0 it
//! deals exactly what it always dealt.

use rb_sim::deals::{with_random, with_sampling, Built, BuiltSeat, DeckSource};
use rb_sim::deck_pool::{specs, Split};
use rb_sim::{validate_spec, Pool};

fn pool_mix() -> DeckSource {
    with_sampling(DeckSource::Fixed(specs(Split::Train).unwrap()), "mix", 0.5).unwrap()
}

fn proper() -> Vec<rb_sim::DeckSpec> {
    Pool::standard().proper_decks().values().cloned().collect()
}

#[test]
fn share_zero_deals_what_the_source_always_dealt() {
    let sources = [pool_mix(), DeckSource::Fixed(proper()), DeckSource::Seats([proper(), proper()[..1].to_vec()]), DeckSource::Random];
    for source in sources {
        let kept = with_random(source.clone(), 0.0).unwrap();
        assert!(!matches!(kept, DeckSource::SomeRandom { .. }), "nothing more to draw");
        for seed in 0..300 {
            assert_eq!(kept.deal_marked(seed), source.deal_marked(seed), "seed {seed}");
        }
    }
    assert!(pool_mix().deal_marked(5).1 == [false, false]);
    assert!(DeckSource::Random.deal_marked(5).1 == [true, true]);
    assert!(matches!(with_random(DeckSource::Random, 0.5).unwrap(), DeckSource::Random), "every seat is random already");
}

#[test]
fn share_one_deals_only_random_legal_decks() {
    let pool = Pool::standard();
    let all = with_random(pool_mix(), 1.0).unwrap();
    for seed in 0..60 {
        let (decks, random) = all.deal_marked(seed);
        assert_eq!(random, [true, true]);
        assert_eq!(decks, DeckSource::Random.deal(seed), "the decks `Random` deals, seed {seed}");
        for deck in &decks {
            assert_eq!(validate_spec(pool, deck), Vec::<String>::new(), "seed {seed}: {}", deck.name);
            assert!(deck.sideboard.is_none(), "a random deck registers no sideboard");
        }
    }
}

#[test]
fn a_share_deals_about_that_share_and_leaves_the_other_seat_its_list() {
    let rest = pool_mix();
    let some = with_random(rest.clone(), 0.3).unwrap();
    let (mut random_seats, mut seats) = (0, 0);
    for seed in 0..1500 {
        let (decks, random) = some.deal_marked(seed);
        let (lists, _) = rest.deal_marked(seed);
        for seat in 0..2 {
            seats += 1;
            if random[seat] {
                random_seats += 1;
                if seed < 100 {
                    assert_eq!(decks[seat], DeckSource::Random.deal(seed)[seat], "seed {seed} seat {seat}");
                }
            } else {
                assert_eq!(decks[seat], lists[seat], "a seat that keeps its list keeps the one it had, seed {seed}");
            }
        }
    }
    let share = random_seats as f64 / seats as f64;
    assert!((share - 0.3).abs() < 0.03, "{random_seats} of {seats} seats random");
}

#[test]
fn the_same_seed_deals_the_same() {
    let one = with_random(pool_mix(), 0.4).unwrap();
    let two = with_random(pool_mix(), 0.4).unwrap();
    let mut differ = 0;
    for seed in 0..200 {
        assert_eq!(one.deal_marked(seed), two.deal_marked(seed), "seed {seed}");
        differ += usize::from(one.deal_marked(seed) != one.deal_marked(seed + 1));
    }
    assert!(differ > 150, "and another seed mostly another deal: {differ}");
}

#[test]
fn a_share_is_from_0_to_1() {
    assert!(with_random(pool_mix(), 1.5).is_err());
    assert!(with_random(pool_mix(), -0.1).is_err());
    assert!(with_random(pool_mix(), f64::NAN).is_err());
}

// The deck builder's decks (plan C7b): `Built` on top of a source.

fn built_list(n: usize) -> Vec<(i64, rb_sim::DeckSpec)> {
    let decks = specs(Split::Heldout).unwrap();
    (0..n).map(|i| (100 + i as i64, decks[i % decks.len()].clone())).collect()
}

#[test]
fn no_share_or_no_decks_deals_what_the_source_deals() {
    let source = with_random(pool_mix(), 0.25).unwrap();
    let mut off = Built::new(0.0).unwrap();
    off.set(built_list(4)).unwrap();
    let empty = Built::new(0.5).unwrap();
    for seed in 0..300 {
        let (decks, random) = source.deal_marked(seed);
        for built in [&off, &empty] {
            assert_eq!(built.pick(seed), None, "seed {seed}");
            assert_eq!(built.deal(&source, seed, None), (decks.clone(), random, None), "seed {seed}");
        }
    }
}

#[test]
fn a_share_of_games_gets_one_built_deck_and_the_other_seat_keeps_its_list() {
    let source = with_random(pool_mix(), 0.25).unwrap();
    let mut built = Built::new(0.3).unwrap();
    let list = built_list(5);
    built.set(list.clone()).unwrap();
    let (mut games, mut seats, mut ids) = (0, [0usize; 2], std::collections::BTreeMap::new());
    let n = 3000;
    for seed in 0..n {
        let (plain, plain_random) = source.deal_marked(seed);
        let (decks, random, seat) = built.deal(&source, seed, None);
        assert_eq!(seat, built.pick(seed), "seed {seed}: the same draw");
        match seat {
            None => assert_eq!((decks, random), (plain, plain_random), "seed {seed}"),
            Some(b) => {
                games += 1;
                seats[b.seat] += 1;
                *ids.entry(b.id).or_insert(0) += 1;
                assert_eq!(decks[b.seat], b.deck);
                assert_eq!(list.iter().find(|(id, _)| *id == b.id).map(|(_, d)| d), Some(&b.deck));
                assert!(!random[b.seat], "a built deck is not a random one");
                let other = 1 - b.seat;
                assert_eq!(decks[other], plain[other], "seed {seed}: the other seat keeps the list it would have had");
                assert_eq!(random[other], plain_random[other]);
            }
        }
    }
    let share = games as f64 / n as f64;
    assert!((share - 0.3).abs() < 0.03, "{games} of {n} games");
    assert!(seats.iter().all(|&s| s > games / 3), "both seats: {seats:?}");
    assert_eq!(ids.len(), 5, "every deck dealt: {ids:?}");
    assert!(ids.values().all(|&k| k > games / 8), "about evenly: {ids:?}");
}

#[test]
fn a_restored_game_gets_the_built_deck_it_was_named() {
    let source = pool_mix();
    let mut built = Built::new(1.0).unwrap();
    built.set(built_list(3)).unwrap();
    let (_, _, had) = built.deal(&source, 7, None);
    let had = had.expect("share 1 deals one");
    // The list moved on since: the game is dealt what it had all the same, and a game that had none gets none.
    built.set(built_list(6)[3..].to_vec()).unwrap();
    let (decks, _, again) = built.deal(&source, 7, Some(Some(had.clone())));
    assert_eq!(again.as_ref(), Some(&had));
    assert_eq!(decks[had.seat], had.deck);
    let (decks, random, none) = built.deal(&source, 7, Some(None));
    assert_eq!(none, None);
    assert_eq!((decks, random), source.deal_marked(7));
    let other = BuiltSeat { seat: 1 - had.seat, id: 9, deck: built_list(1)[0].1.clone() };
    assert_eq!(built.deal(&source, 7, Some(Some(other.clone()))).2, Some(other));
}

#[test]
fn only_legal_decks_with_unique_ids_are_dealt() {
    let mut built = Built::new(0.5).unwrap();
    let mut illegal = built_list(1);
    illegal[0].1.main.insert("not-a-card".to_owned(), 1);
    assert!(built.set(illegal).is_err());
    let mut twice = built_list(2);
    twice[1].0 = twice[0].0;
    assert!(built.set(twice).is_err());
    assert!(built.set(vec![(-1, built_list(1)[0].1.clone())]).is_err());
    assert!(built.decks().is_empty(), "a refused list changes nothing");
    assert!(Built::new(1.5).is_err());
    assert!(Built::new(f64::NAN).is_err());
}
