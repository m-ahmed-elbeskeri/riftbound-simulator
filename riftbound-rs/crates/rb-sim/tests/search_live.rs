//! **A live game's search uses nothing its seat lacks** (`rb_sim::live`, the viewer's
//! `net+search:` bot through `rb_py.LiveGame.search` and `python/rift/netplay.py`).
//! `search_leak.rs` checks the search on states and memories built by hand; this checks the
//! live path as netplay drives it: a game dealt, moved by the engine actions it is sent, a
//! person's own rune taps among them, the decision read before each of the bot's choices, and
//! the search's input made by `LiveGame::search_input`.
//!
//! **A twin** is the same game with the opponent's secrets different: two of their cards the
//! bot never saw exchanged from the deal on, in the state and in every action sent, or one of
//! them another card since the deal. The twin is played again from its own deal through the
//! live path, so its memory is what the live path records, and the whole search, fixed seed and
//! simulation count, network a hash of every observation byte for both seats, has to give the
//! same move, the same visits in every world and the same values to the last bit.
//!
//! Then a twin the bot can tell apart (a card of its own hand exchanged) has to change the
//! search, which shows the test can fail; and a live game's search is a `VecEnv` game's.

mod common;

use rb_core::Rng;
use rb_data::{Action, ActionResult, CardType, DecisionPrompt, GameState, Keyword, PlayerId, Str};
use rb_engine::actions::apply_action;
use rb_engine::state::player_key;
use rb_sim::deck_pool::{self, Split};
use rb_sim::live::{rune_only, LiveGame};
use rb_sim::obs::{ObsCards, ObsMemory};
use rb_sim::search::{Eval, Request, Sampler, SearchInput, SearchJob, SearchResult, SearchSettings};
use rb_sim::{on_big_stack, Agent, DeckSpec, Game, MoveKind, Pool, RandomAgent};
use serde_json::Value;

/// The caller's seed, as netplay passes it.
const SEED: i64 = 0;

fn other(p: PlayerId) -> PlayerId {
    if p == PlayerId::P1 {
        PlayerId::P2
    } else {
        PlayerId::P1
    }
}

fn mixed(key: u128, salt: u64) -> u64 {
    let mut x = (key as u64) ^ ((key >> 64) as u64).rotate_left(21) ^ salt.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

fn unit(key: u128, salt: u64) -> f32 {
    (mixed(key, salt) % 2001) as f32 / 1000.0 - 1.0
}

/// A network that reads every byte of what it is shown.
fn hash_net(request: &Request) -> Eval {
    Eval { logits: (0..request.moves).map(|i| 2.0 * unit(request.key, i as u64)).collect(), value: 3.0 * unit(request.key, 9999) }
}

/// Heads that read every byte too.
fn hash_heads(request: &Request) -> Option<(Vec<f32>, usize, usize, Vec<f32>)> {
    let cards = ObsCards::standard().len();
    let rows = 24;
    let hidden = (0..rows * cards).map(|i| 2.0 * unit(request.key, i as u64 + 100_000)).collect();
    let deck = (0..cards * 5).map(|i| 2.0 * unit(request.key, i as u64 + 200_000)).collect();
    Some((hidden, rows, cards, deck))
}

fn settings(sampler: Sampler, debug: bool) -> SearchSettings {
    let (sims, worlds) = if debug { (6, 3) } else { (24, 4) };
    SearchSettings { sims, worlds, sampler, table: 8, after: true, threads: if debug { 2 } else { 4 }, ..SearchSettings::default() }
}

fn run(input: SearchInput, sampler: Sampler, debug: bool) -> SearchResult {
    let mut job = SearchJob::new(settings(sampler, debug), vec![input]);
    job.run_with(&mut hash_net, &mut hash_heads).remove(0)
}

fn live_search(live: &mut LiveGame, bot: PlayerId, seed: i64, sampler: Sampler, debug: bool) -> SearchResult {
    run(live.search_input(Some(bot), seed).expect("the bot decides"), sampler, debug)
}

/// Exactly the same search, to the last bit.
fn assert_same(what: &str, a: &SearchResult, b: &SearchResult, at: &str) {
    assert_eq!(a.stats.first_error, None, "{what}, {at}: the first search hit an engine error");
    assert_eq!(b.stats.first_error, None, "{what}, {at}: the second search hit an engine error");
    assert_eq!(a.world_visits, b.world_visits, "hidden information reached the live search: {what}, {at}: visits per world");
    assert_eq!(a.visits, b.visits, "hidden information reached the live search: {what}, {at}: visits");
    assert_eq!(a.pick, b.pick, "hidden information reached the live search: {what}, {at}: the move");
    let bits = |v: &[f64]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
    assert_eq!(bits(&a.q), bits(&b.q), "hidden information reached the live search: {what}, {at}: values");
    assert_eq!(bits(&a.policy), bits(&b.policy), "hidden information reached the live search: {what}, {at}: policy");
    assert_eq!(bits(&a.prior), bits(&b.prior), "hidden information reached the live search: {what}, {at}: the root's prior");
    assert_eq!(a.stats.nodes, b.stats.nodes, "hidden information reached the live search: {what}, {at}: nodes");
    assert_eq!(a.stats.evals_asked, b.stats.evals_asked, "hidden information reached the live search: {what}, {at}: positions asked about");
}

fn differs(a: &SearchResult, b: &SearchResult) -> bool {
    a.world_visits != b.world_visits || a.q.iter().zip(&b.q).any(|(x, y)| x.to_bits() != y.to_bits()) || a.prior != b.prior
}

fn prompt_legal(prompt: &DecisionPrompt) -> Vec<Str> {
    let value = serde_json::to_value(prompt).unwrap();
    value.get("legal").and_then(Value::as_array).map_or_else(Vec::new, |list| list.iter().filter_map(Value::as_str).map(Str::from).collect())
}

fn name_of(state: &GameState, id: &str) -> Str {
    state.cards[id].name
}

/// A card of the pool with another name: what this hidden card might have been.
fn another_card(state: &GameState, id: &str) -> rb_data::CardInstance {
    let name = name_of(state, id);
    let mut card = Pool::standard().cards().iter().find(|c| c.r#type == CardType::Unit && c.name != name).expect("the pool has units").clone();
    card.id = id.into();
    card
}

fn swap_in(value: &mut Value, x: &str, y: &str) {
    match value {
        Value::String(s) => {
            if s == x {
                *s = y.to_owned();
            } else if s == y {
                *s = x.to_owned();
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| swap_in(v, x, y)),
        Value::Object(map) => {
            let old = std::mem::take(map);
            for (key, mut v) in old {
                swap_in(&mut v, x, y);
                let key = if key == x {
                    y.to_owned()
                } else if key == y {
                    x.to_owned()
                } else {
                    key
                };
                map.insert(key, v);
            }
        }
        _ => {}
    }
}

/// The state with two cards' ids exchanged everywhere they are named, except the table of
/// what each id is: each stands where the other stood.
fn swapped_state(state: &GameState, x: &str, y: &str) -> GameState {
    let mut value = serde_json::to_value(state).unwrap();
    let object = value.as_object_mut().unwrap();
    let cards = object.remove("cards").unwrap();
    for (_, v) in object.iter_mut() {
        swap_in(v, x, y);
    }
    object.insert("cards".to_owned(), cards);
    serde_json::from_value(value).unwrap()
}

fn swapped_actions(actions: &[Action], x: &str, y: &str) -> Vec<Action> {
    actions
        .iter()
        .map(|a| {
            let mut value = serde_json::to_value(a).unwrap();
            swap_in(&mut value, x, y);
            serde_json::from_value(value).unwrap()
        })
        .collect()
}

/// What `runeMoves` offers a person: a rune tapped or recycled by itself.
fn rune_moves(state: &GameState, p: PlayerId) -> Vec<Action> {
    rb_engine::legal::candidates(state, &p).into_iter().filter(|a| rune_only(state, std::slice::from_ref(a)) && matches!(apply_action(state, a), ActionResult::Ok(_))).collect()
}

/// What netplay does before a move is applied: if the bot has a choice, `choose` reads the
/// decision, which records any rune moves held back.
fn read_if_asked(live: &mut LiveGame, bot: PlayerId) {
    let asked = live.decision().expect("legal moves").is_some_and(|d| d.actor == bot && d.moves.len() > 1);
    if asked {
        live.view();
    }
}

/// A game played again through the live path from `start`, the moves sent as they were. An
/// error if the engine refuses one: in a twin, a move of theirs that was legal only with the
/// real card (hiding it needs [Hidden]).
fn replay(start: &GameState, moves: &[Vec<Action>], bot: PlayerId) -> Result<LiveGame, String> {
    let mut live = LiveGame::from_state(start.clone());
    for (step, actions) in moves.iter().enumerate() {
        read_if_asked(&mut live, bot);
        live.apply(actions).map_err(|e| format!("move {step}: {e}"))?;
    }
    Ok(live)
}

fn has_hidden(state: &GameState, id: &str) -> bool {
    state.cards[id].keywords.contains(&Keyword::Hidden)
}

/// A card of `pool` to stand where `x` stood: another name, and if there is one, the same type
/// and [Hidden] or not, so that what they did with `x` unseen they could have done with it.
fn partner(state: &GameState, x: &Str, pool: &[Str]) -> Option<Str> {
    let other_name = |y: &&Str| name_of(state, y) != name_of(state, x);
    let alike = |y: &&Str| has_hidden(state, y) == has_hidden(state, x) && state.cards[y.as_str()].r#type == state.cards[x.as_str()].r#type;
    pool.iter().filter(other_name).find(alike).or_else(|| pool.iter().find(other_name)).copied()
}

/// The game so far, as the live path saw it.
struct Played {
    start: GameState,
    moves: Vec<Vec<Action>>,
    states: Vec<GameState>,
}

/// Every card this seat could have read, up to now.
fn ever_shown(played: &Played, memory: &ObsMemory, me: PlayerId) -> Vec<Str> {
    let mut seen: Vec<Str> = memory.seen_by(me).collect();
    seen.extend(memory.known_in_hand(other(me)).iter().copied());
    for state in &played.states {
        seen.extend(state.revealed.iter().copied());
        if let Some(pending) = state.pending.as_ref().filter(|p| p.player == me) {
            seen.extend(prompt_legal(&pending.prompt));
        }
    }
    seen
}

#[derive(Default, Debug)]
struct Coverage {
    states: usize,
    taps: usize,
    held_at_decision: usize,
    twin_hand: usize,
    twin_facedown: usize,
    twin_opp_deck: usize,
    twin_own_deck: usize,
    twin_rune_deck: usize,
    twin_other_card: usize,
    told_apart: usize,
    seat_refused: usize,
    /// Twins the engine would not play: a move of theirs was legal only with the real card.
    twins_refused: usize,
    cuts_seen: u64,
}

impl Coverage {
    fn twins(&self) -> usize {
        self.twin_hand + self.twin_facedown + self.twin_opp_deck + self.twin_own_deck + self.twin_rune_deck + self.twin_other_card
    }
}

/// The twin with `x` and `y` exchanged from the deal on, its search, after checking that it is
/// the real game with only those two cards' places exchanged; None if the engine refuses a move.
#[allow(clippy::too_many_arguments)]
fn twin_search(played: &Played, live: &LiveGame, bot: PlayerId, x: Str, y: Str, sampler: Sampler, debug: bool, at: &str) -> Option<SearchResult> {
    let start = swapped_state(&played.start, &x, &y);
    let told: Vec<Vec<Action>> = played.moves.iter().map(|m| swapped_actions(m, &x, &y)).collect();
    let mut twin = replay(&start, &told, bot).ok()?;
    let want = serde_json::to_value(swapped_state(live.state(), &x, &y)).unwrap();
    assert_eq!(serde_json::to_value(twin.state()).unwrap(), want, "{at}: the twin with {x} and {y} exchanged is not the real game with their places exchanged");
    Some(live_search(&mut twin, bot, SEED, sampler, debug))
}

#[allow(clippy::too_many_arguments)]
fn check(played: &Played, live: &mut LiveGame, bot: PlayerId, sampler: Sampler, debug: bool, cover: &mut Coverage, at: &str) {
    let base = live_search(live, bot, SEED, sampler, debug);
    assert_eq!(base.stats.errors, 0, "{at}: {:?}", base.stats.first_error);
    assert!(!base.stats.root_mismatch, "{at}: a world's root read differently from the real decision");
    assert_eq!(base.stats.unmatched_moves, 0, "{at}: a world's root offers other moves");
    cover.states += 1;
    cover.cuts_seen += base.stats.cuts;
    // Only the seat that decides is searched for.
    assert!(live.clone().search_input(Some(other(bot)), SEED).is_err(), "{at}: a search for the seat that does not decide");
    cover.seat_refused += 1;

    let opp = other(bot);
    let memory = live.view().1.clone();
    let shown = ever_shown(played, &memory, bot);
    let state = live.state().clone();
    let hidden = |id: &&Str| !shown.contains(id);
    let opp_seat = &state.players[player_key(&opp)];
    let my_seat = &state.players[player_key(&bot)];
    let opp_deck: Vec<Str> = opp_seat.main_deck.iter().filter(hidden).copied().collect();
    let live = &*live;
    // The same search, or the twin could not be played: which of those, for the counts.
    let same = |what: &str, x: Str, y: Str| -> bool {
        let Some(changed) = twin_search(played, live, bot, x, y, sampler, debug, at) else { return false };
        assert_same(what, &base, &changed, &format!("{at}, {x} with {y}"));
        true
    };
    let count = |done: bool, counter: &mut usize, refused: &mut usize| {
        if done {
            *counter += 1;
        } else {
            *refused += 1;
        }
    };

    // A card in their hand for one in their deck.
    if let Some(x) = opp_seat.hand.iter().find(hidden) {
        if let Some(y) = partner(&state, x, &opp_deck) {
            count(same("the opponent's hand", *x, y), &mut cover.twin_hand, &mut cover.twins_refused);
        }
    }
    // A facedown card of theirs for one in their deck.
    for f in state.facedown.values().filter(|f| f.controller == opp && !shown.contains(&f.card_id)) {
        if let Some(y) = partner(&state, &f.card_id, &opp_deck) {
            count(same("the opponent's facedown card", f.card_id, y), &mut cover.twin_facedown, &mut cover.twins_refused);
        }
    }
    let differing_pair = |deck: &[Str]| -> Option<(Str, Str)> {
        let x = *deck.first()?;
        Some((x, partner(&state, &x, deck)?))
    };
    // Their deck's order.
    if let Some((x, y)) = differing_pair(&opp_deck) {
        count(same("the opponent's deck order", x, y), &mut cover.twin_opp_deck, &mut cover.twins_refused);
    }
    // My own deck's order: cards I have never held.
    let ever_mine = |id: &Str| played.states.iter().any(|s| s.players[player_key(&bot)].hand.contains(id));
    let my_deck: Vec<Str> = my_seat.main_deck.iter().filter(hidden).filter(|id| !ever_mine(id)).copied().collect();
    if let Some((x, y)) = differing_pair(&my_deck) {
        count(same("my own deck's order", x, y), &mut cover.twin_own_deck, &mut cover.twins_refused);
    }
    // A rune deck's order.
    let rune_of = |id: &Str| state.cards[id.as_str()].domain;
    for seat in [my_seat, opp_seat] {
        let deck: Vec<Str> = seat.rune_deck.iter().filter(hidden).copied().collect();
        if let Some(x) = deck.first() {
            if let Some(y) = deck.iter().find(|y| rune_of(y) != rune_of(x)) {
                count(same("a rune deck's order", *x, *y), &mut cover.twin_rune_deck, &mut cover.twins_refused);
            }
        }
    }
    // A card of theirs the bot never saw being another card since the deal: the list their
    // memory holds changes.
    if let Some(x) = opp_deck.first() {
        let mut start = played.start.clone();
        *start.cards.get_mut(x.as_str()).unwrap() = another_card(&state, x).into();
        match replay(&start, &played.moves, bot) {
            Ok(mut twin) => {
                assert_ne!(twin.view().1.decklist(opp), memory.decklist(opp), "{at}: the memory's list should have changed");
                let changed = live_search(&mut twin, bot, SEED, sampler, debug);
                assert_same("a card of theirs being another card since the deal", &base, &changed, &format!("{at}, {x}"));
                cover.twin_other_card += 1;
            }
            Err(_) => cover.twins_refused += 1,
        }
    }
    // A card the bot holds: it can tell, so the search has to change.
    if let Some(x) = my_seat.hand.first() {
        let deck: Vec<Str> = my_seat.main_deck.to_vec();
        if let Some(y) = partner(&state, x, &deck) {
            if let Some(changed) = twin_search(played, live, bot, *x, y, sampler, debug, at) {
                assert!(differs(&base, &changed), "{at}: a card of the bot's own hand being another left the search alone");
                cover.told_apart += 1;
            }
        }
    }
}


fn has_hidden_cards(pool: &Pool, deck: &DeckSpec) -> usize {
    deck.main.iter().filter(|(id, _)| pool.card(id).keywords.contains(&Keyword::Hidden)).map(|(_, n)| *n as usize).sum()
}

#[allow(clippy::too_many_arguments)]
fn play_and_check(a: &DeckSpec, b: &DeckSpec, seed: i64, bot: PlayerId, steps: usize, every: usize, sampler: Sampler, debug: bool, cover: &mut Coverage) {
    let pool = Pool::standard();
    let person = other(bot);
    let mut live = LiveGame::deal(pool, a, b, seed, [None, None]).expect("the deal");
    let mut played = Played { start: live.state().clone(), moves: Vec::new(), states: vec![live.state().clone()] };
    let mut rng = Game::agent_rng(seed);
    let mut chooser = Rng::new(seed ^ 0x11fe);
    let mut since = every;
    let mut facedown_done = false;
    let mut tapped_last = false;
    for step in 0..steps {
        let Some(decision) = live.decision().expect("legal moves").cloned() else { break };
        let me = decision.actor;
        let at = format!("{} vs {}, seed {seed}, bot {}, step {step}", a.name, b.name, player_key(&bot));
        if me == bot && decision.moves.len() > 1 {
            cover.held_at_decision += usize::from(tapped_last);
            since += 1;
            let facedown_now = live.state().facedown.values().any(|f| f.controller == person);
            if since >= every || (facedown_now && !facedown_done) {
                check(&played, &mut live, bot, sampler, debug, cover, &at);
                since = 0;
                facedown_done |= facedown_now;
            } else {
                read_if_asked(&mut live, bot);
            }
        }
        // The person taps or recycles a rune by itself now and then, as only people do.
        tapped_last = false;
        if me == person && chooser.next_f64() < 0.35 {
            let taps = rune_moves(live.state(), person);
            if !taps.is_empty() {
                let tap = vec![taps[(chooser.next_f64() * taps.len() as f64) as usize].clone()];
                live.apply(&tap).unwrap_or_else(|e| panic!("{at}: a rune move: {e}"));
                played.moves.push(tap);
                played.states.push(live.state().clone());
                cover.taps += 1;
                tapped_last = true;
                continue;
            }
        }
        let hide = decision.moves.iter().position(|m| m.kind == MoveKind::Hide);
        let pick = match hide {
            Some(i) if chooser.next_f64() < 0.7 => i,
            _ => RandomAgent.choose(live.state(), me, &decision.moves, &mut rng),
        };
        let actions = decision.moves[pick].actions.clone();
        live.apply(&actions).unwrap_or_else(|e| panic!("{at}: {e}"));
        played.moves.push(actions);
        played.states.push(live.state().clone());
    }
}

#[test]
fn nothing_hidden_reaches_a_live_search() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let decks = deck_pool::specs(Split::Train).unwrap();
        let mut with_hidden: Vec<&DeckSpec> = decks.iter().filter(|d| has_hidden_cards(pool, d) >= 3).collect();
        with_hidden.sort_by_key(|d| std::cmp::Reverse(has_hidden_cards(pool, d)));
        assert!(with_hidden.len() >= 2, "no decks in the pool with [Hidden] cards to test on");
        let debug = common::debug_limit(1).is_some();
        let (games, steps, every) = if debug { (1, 50, 16) } else { (12, 300, 12) };
        let mut cover = Coverage::default();
        for game in 0..games {
            let a = with_hidden[game % with_hidden.len()];
            let b = if game % 2 == 0 { with_hidden[(game + 1) % with_hidden.len()] } else { &decks[game * 7 % decks.len()] };
            let sampler = if game % 3 == 2 { Sampler::Heads } else { Sampler::Uniform };
            let bot = if game % 2 == 0 { PlayerId::P2 } else { PlayerId::P1 };
            play_and_check(a, b, 3000 + game as i64, bot, steps, every, sampler, debug, &mut cover);
        }
        println!("{cover:#?}");
        assert!(cover.states > 0 && cover.taps > 0 && cover.seat_refused > 0, "{cover:?}");
        assert!(cover.twin_hand > 0 && cover.twin_opp_deck > 0 && cover.twin_other_card > 0 && cover.twin_rune_deck > 0 && cover.told_apart > 0, "{cover:?}");
        // Twins the engine refuses are few: the partner is chosen to do what the card did.
        assert!(cover.twins_refused * 10 <= cover.twins(), "too many twins refused: {cover:?}");
        if !debug {
            assert!(cover.twin_facedown > 0, "no facedown card turned up in these games: {cover:?}");
            assert!(cover.twin_own_deck > 0, "{cover:?}");
        }
    });
}

/// A live game's search is a `VecEnv` game's: the same game played by `Game`, with the memory
/// a `VecEnv` slot records, gives the same search at the same seed.
#[test]
fn a_live_search_is_a_vecenv_search() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let table = ObsCards::standard();
        let debug = common::debug_limit(1).is_some();
        let (a, b) = (pool.proper_deck("kennen").unwrap(), pool.proper_deck("irelia").unwrap());
        let mut game = Game::deal(pool, a, b, 17, [None, None]).unwrap();
        let mut live = LiveGame::deal(pool, a, b, 17, [None, None]).unwrap();
        let mut memory = ObsMemory::new(table, &game.state);
        let mut rng = Game::agent_rng(17);
        let mut compared = 0;
        for step in 0..if debug { 40 } else { 160 } {
            let Some(decision) = game.decision.clone() else { break };
            if decision.moves.len() > 1 && step % 9 == 0 {
                let live_input = live.search_input(Some(decision.actor), SEED).unwrap();
                let input = SearchInput { state: game.state.clone(), me: decision.actor, moves: decision.moves.clone(), memory: memory.clone(), seed: live_input.seed };
                assert_same("the live path against a Game's", &run(input, Sampler::Uniform, debug), &run(live_input, Sampler::Uniform, debug), &format!("step {step}"));
                compared += 1;
            }
            let pick = RandomAgent.choose(&game.state, decision.actor, &decision.moves, &mut rng);
            live.apply(&decision.moves[pick].actions).unwrap();
            let prev = game.state.clone();
            game.apply(pick);
            let events = std::mem::take(&mut game.last_events);
            memory.record(table, &prev, &events, &game.state);
        }
        assert!(compared > 2);
        // Another seed is another search: the worlds are being drawn.
        let mut live2 = live.clone();
        if live.decision().unwrap().is_some_and(|d| d.moves.len() > 1) {
            let me = live.decision().unwrap().unwrap().actor;
            let one = live_search(&mut live, me, 1, Sampler::Uniform, debug);
            let two = live_search(&mut live2, me, 2, Sampler::Uniform, debug);
            assert!(differs(&one, &two), "another seed gave the same search");
        }
    });
}
