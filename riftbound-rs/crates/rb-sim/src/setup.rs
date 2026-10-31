//! `sim/setup.ts`: a seeded Duel between two specs (`port/RNG.md` section 4).
//! The engine itself has no randomness, so seed + decks + actions is the whole
//! game.

use indexmap::IndexMap;
use rb_core::{mix, shuffle, Rng};
use rb_data::{GameSetup, GameState, PlayerId, SeatSetup, SetupResult};
use rb_engine::deck::start_game;
use rb_engine::modes_of_play::{mode_for, seats_for};
use rb_engine::state::player_key;

use crate::deck::{instantiate, DeckSpec};
use crate::pool::Pool;

/// `duelSetup(a, b, seed, picks)`. `picks` are battlefield card ids, which
/// override the seed's choice for games played the tournament way.
pub fn duel_setup(pool: &Pool, a: &DeckSpec, b: &DeckSpec, seed: i64, picks: [Option<&str>; 2]) -> GameSetup {
    let mode = mode_for(2);
    let turn_order: Vec<PlayerId> = seats_for(&mode)[..2].to_vec();
    let mut cards = Vec::with_capacity(2 * 56);
    let mut seats = rb_data::IndexMap::default();
    for (at, spec) in [a, b].into_iter().enumerate() {
        let id = turn_order[at];
        let (deck, seated) = instantiate(pool, spec, &id);
        cards.extend(seated);
        let presents = at > 0 || mode.first_player_presents_battlefield;
        // R485.5: in a Duel each player's battlefield is picked at random, which
        // the seed stands in for.
        let salt = at as i64;
        let chosen = picks[at].and_then(|p| spec.battlefields.iter().position(|b| b == p));
        let index = chosen.unwrap_or_else(|| mix(seed, &[salt, 3]) as usize % deck.battlefields.len());
        let presented = deck.battlefields[index].clone();
        let mut shuffled = deck;
        shuffled.main_deck = shuffle(&shuffled.main_deck, &mut Rng::new(i64::from(mix(seed, &[salt, 1]))));
        shuffled.rune_deck = shuffle(&shuffled.rune_deck, &mut Rng::new(i64::from(mix(seed, &[salt, 2]))));
        seats.insert(rb_data::Str::from(player_key(&id)), SeatSetup { deck: shuffled, battlefield: if presents { Some(presented) } else { None } });
    }
    GameSetup { cards, turn_order, seats, mode: Some(mode.id), allow_banned: None }
}

/// `startGame(duelSetup(...))`. An illegal deck comes back as the errors, in
/// the TypeScript's `setup: <JSON>` form.
pub fn deal(pool: &Pool, a: &DeckSpec, b: &DeckSpec, seed: i64, picks: [Option<&str>; 2]) -> Result<GameState, String> {
    match start_game(&duel_setup(pool, a, b, seed, picks)) {
        SetupResult::Ok(ok) => Ok(ok.state),
        SetupResult::Rejected(r) => Err(format!("setup: {}", serde_json::to_string(&r.errors).expect("errors serialize"))),
    }
}
