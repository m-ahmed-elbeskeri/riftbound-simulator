//! Where a training environment's games get their two lists, and how each seat draws:
//! `rb_py`'s `VecEnv` and `MatchEnv` (`port/OBS.md`, "Sampling"). A deal is the game's seed
//! alone, so a game is its seed and its moves, and a checkpoint replays it. The deck builder's
//! decks ([`Built`], plan C7b) are the exception: their list changes as a trainer runs, so a
//! restored game is told its built deck. Nothing here is in the TypeScript oracle, and with no
//! built decks every seed deals what it always dealt.

use std::sync::Arc;

use rb_core::{mix, Rng};

use crate::bc_log::DECK_SALT;
use crate::deck::{random_deck, validate_spec, DeckSpec};
use crate::pool::Pool;

/// Salt for which seats of a dealt game get a random legal deck ([`with_random`]).
const RANDOM_SALT: i64 = 0xd3d;
/// Salt for whether a dealt game gets a built deck, in which seat, and which one ([`Built`]).
const BUILT_SALT: i64 = 0xb17d;

/// Where a game's decks come from.
#[derive(Clone)]
pub enum DeckSource {
    /// A random legal deck per seat, `rng(mix(seed, seat, 7))`, as the referee's `random`.
    Random,
    /// Two drawn from this list, by the game's seed.
    Fixed(Vec<DeckSpec>),
    /// Each seat draws from its own list, by the game's seed: one fixed matchup, for one.
    Seats([Vec<DeckSpec>; 2]),
    /// As `Fixed`, except that with chance `legends` a seat draws a Legend evenly and then one
    /// of its lists: `decks/pool`'s `legendLists` weighting, so that 16 Riven lists do not
    /// crowd out 53 Legends with one each. `by_legend` holds places in `lists`.
    Weighted { lists: Vec<DeckSpec>, by_legend: Vec<Vec<usize>>, legends: f64 },
    /// As `rest`, except that each seat is dealt a random legal deck with chance `share`, the one
    /// `Random` deals that seat. Which seats is drawn from `rng(mix(seed, RANDOM_SALT))`, a stream
    /// of its own, and `rest` deals both seats as it always does: a seat that keeps its list keeps
    /// the one it would have had.
    SomeRandom { rest: Box<DeckSource>, share: f64 },
}

/// `deck_sampling` on a list of decks: `lists` draws lists evenly, `legends` Legends evenly, and
/// `mix` does the second with chance `legend_share`. Where every Legend has one list these are
/// the same draw, so the source stays as it was and a seed deals what it always dealt.
pub fn with_sampling(source: DeckSource, mode: &str, legend_share: f64) -> Result<DeckSource, String> {
    let legends = match mode {
        "lists" => return Ok(source),
        "legends" => 1.0,
        "mix" => legend_share,
        other => return Err(format!("no deck_sampling {other}: lists, legends or mix")),
    };
    if !(0.0..=1.0).contains(&legends) {
        return Err(format!("legend_share is a share, not {legends}"));
    }
    let DeckSource::Fixed(lists) = source else { return Ok(source) };
    let mut by_legend: Vec<(&str, Vec<usize>)> = Vec::new();
    for (at, deck) in lists.iter().enumerate() {
        match by_legend.iter_mut().find(|(legend, _)| *legend == deck.legend) {
            Some((_, places)) => places.push(at),
            None => by_legend.push((&deck.legend, vec![at])),
        }
    }
    if legends == 0.0 || by_legend.len() == lists.len() {
        return Ok(DeckSource::Fixed(lists));
    }
    let by_legend = by_legend.into_iter().map(|(_, places)| places).collect();
    Ok(DeckSource::Weighted { lists, by_legend, legends })
}

/// `random_share`: each seat a random legal deck with chance `share`, and otherwise what `source`
/// deals it. At 0 the source stays as it was and draws nothing more, so a seed deals what it
/// always dealt; `Random` stays too, every seat being one already.
pub fn with_random(source: DeckSource, share: f64) -> Result<DeckSource, String> {
    if !(0.0..=1.0).contains(&share) {
        return Err(format!("random_share is a share, not {share}"));
    }
    if share == 0.0 || matches!(source, DeckSource::Random) {
        return Ok(source);
    }
    Ok(DeckSource::SomeRandom { rest: Box::new(source), share })
}

/// A built deck in one seat of a game: which seat, the deck's id (the trainer's), and the deck.
#[derive(Debug, Clone, PartialEq)]
pub struct BuiltSeat {
    pub seat: usize,
    pub id: i64,
    pub deck: DeckSpec,
}

/// Decks of the learned deck builder (plan C7b), dealt on top of a [`DeckSource`]: with chance `share` a game
/// gives one seat, either one evenly, a deck drawn evenly from the list, and the other seat keeps what the source
/// dealt it. All three draws come from `rng(mix(seed, BUILT_SALT))`, a stream of its own, so the source deals both
/// seats as it always does, and a seat that keeps its list keeps the one it would have had.
///
/// Unlike a `DeckSource` the list changes while a trainer runs ([`Built::set`], between updates), so a deal is the
/// seed **and** the list of that moment: whoever restores a game names its built deck ([`Built::deal`]'s `forced`).
/// With a share of 0, or no decks yet, nothing is drawn: a seed deals exactly what the source deals.
#[derive(Clone, Default)]
pub struct Built {
    share: f64,
    decks: Arc<Vec<(i64, DeckSpec)>>,
}

impl Built {
    pub fn new(share: f64) -> Result<Built, String> {
        if !(0.0..=1.0).contains(&share) {
            return Err(format!("builder_share is a share, not {share}"));
        }
        Ok(Built { share, decks: Arc::new(Vec::new()) })
    }

    pub fn share(&self) -> f64 {
        self.share
    }

    pub fn decks(&self) -> &[(i64, DeckSpec)] {
        &self.decks
    }

    /// Replace the list, for games dealt from now on. Every deck must pass `validate_spec`, and ids are unique and
    /// not negative (-1 is "no built deck" in what the environments report).
    pub fn set(&mut self, decks: Vec<(i64, DeckSpec)>) -> Result<(), String> {
        let pool = Pool::standard();
        let mut seen = std::collections::HashSet::new();
        for (id, deck) in &decks {
            if *id < 0 || !seen.insert(*id) {
                return Err(format!("built deck ids are unique and not negative: {id}"));
            }
            let errors = validate_spec(pool, deck);
            if !errors.is_empty() {
                return Err(format!("built deck {id} ({}) is not legal: {}", deck.name, errors.join(", ")));
            }
        }
        self.decks = Arc::new(decks);
        Ok(())
    }

    /// The built deck the game dealt with `seed` gets from the list as it is, or None.
    pub fn pick(&self, seed: i64) -> Option<BuiltSeat> {
        if self.share <= 0.0 || self.decks.is_empty() {
            return None;
        }
        let mut r = Rng::new(i64::from(mix(seed, &[BUILT_SALT])));
        if r.next_f64() >= self.share {
            return None;
        }
        let seat = r.below(2);
        let (id, deck) = &self.decks[r.below(self.decks.len())];
        Some(BuiltSeat { seat, id: *id, deck: deck.clone() })
    }

    /// `source`'s deal for `seed` with the built deck in its seat, which is then not a random deck. `forced`: the
    /// built deck a restored game had (`Some(None)` for none), in place of [`pick`](Self::pick)'s draw.
    pub fn deal(&self, source: &DeckSource, seed: i64, forced: Option<Option<BuiltSeat>>) -> ([DeckSpec; 2], [bool; 2], Option<BuiltSeat>) {
        let (mut decks, mut random) = source.deal_marked(seed);
        let built = match forced {
            Some(seat) => seat,
            None => self.pick(seed),
        };
        if let Some(b) = &built {
            decks[b.seat] = b.deck.clone();
            random[b.seat] = false;
        }
        (decks, random, built)
    }
}

/// The random legal deck `Random` deals a seat.
fn random_seat(pool: &Pool, seed: i64, seat: i64) -> DeckSpec {
    random_deck(pool, &mut Rng::new(i64::from(mix(seed, &[seat, 7]))), None)
}

impl DeckSource {
    pub fn deal(&self, seed: i64) -> [DeckSpec; 2] {
        self.deal_marked(seed).0
    }

    /// As [`deal`](Self::deal), and which seats were dealt a random legal deck.
    pub fn deal_marked(&self, seed: i64) -> ([DeckSpec; 2], [bool; 2]) {
        let pool = Pool::standard();
        let decks = match self {
            DeckSource::Random => return ([0i64, 1].map(|seat| random_seat(pool, seed, seat)), [true, true]),
            DeckSource::SomeRandom { rest, share } => {
                let (mut decks, mut random) = rest.deal_marked(seed);
                let mut r = Rng::new(i64::from(mix(seed, &[RANDOM_SALT])));
                for (seat, (deck, marked)) in decks.iter_mut().zip(&mut random).enumerate() {
                    if r.next_f64() < *share {
                        *deck = random_seat(pool, seed, seat as i64);
                        *marked = true;
                    }
                }
                return (decks, random);
            }
            DeckSource::Fixed(list) => {
                let mut r = Rng::new(i64::from(mix(seed, &[DECK_SALT])));
                [list[r.below(list.len())].clone(), list[r.below(list.len())].clone()]
            }
            DeckSource::Seats([one, two]) => {
                let mut r = Rng::new(i64::from(mix(seed, &[DECK_SALT])));
                [one[r.below(one.len())].clone(), two[r.below(two.len())].clone()]
            }
            DeckSource::Weighted { lists, by_legend, legends } => {
                let mut r = Rng::new(i64::from(mix(seed, &[DECK_SALT])));
                let mut draw = || {
                    if r.next_f64() < *legends {
                        let places = &by_legend[r.below(by_legend.len())];
                        lists[places[r.below(places.len())]].clone()
                    } else {
                        lists[r.below(lists.len())].clone()
                    }
                };
                let first = draw();
                [first, draw()]
            }
        };
        (decks, [false, false])
    }
}
