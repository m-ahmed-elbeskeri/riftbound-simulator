//! How `VecEnv` and `MatchEnv` deal a game's lists (`rb_sim::deals`, `port/OBS.md`
//! "Sampling"): `random_share` mixes random legal decks into a list's draws, and at 0 it
//! deals exactly what it always dealt.

use rb_sim::deals::{with_random, with_sampling, DeckSource};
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
