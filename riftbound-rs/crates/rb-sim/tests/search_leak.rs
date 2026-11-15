//! **The search does not use information its seat lacks** (plan/PLAN.md B6). The same idea
//! as `obs_hidden.rs`, one level up: on real game states, change only what the deciding
//! seat cannot see, run the whole search with a fixed seed and simulation count, and require
//! the same move, the same visit counts in every world, the same values to the last bit.
//!
//! The network here is a hash of the observation's bytes, for both seats' observations, so
//! any difference in any tree's positions gives other priors and values from there on. What
//! changes:
//!
//! - **On the state**: both decks' order, the opponent's hand for a card of their deck, those
//!   ids being other cards entirely, a facedown card likewise, their chosen legends, what is
//!   in their rune deck.
//! - **Through the whole game** (a twin): two cards exchanged in every state and event since
//!   the deal, in their hand, facedown, either main deck or a rune deck; and a card of theirs
//!   the seat never saw being another card from the deal on, which changes the list their
//!   memory holds.
//!
//! Then something public changes and the search has to notice, which shows the test can fail.

mod common;

use rb_core::Rng;
use rb_data::{CardType, DecisionPrompt, GameEvent, GameState, Keyword, PlayerId, Str};
use rb_engine::state::player_key;
use rb_sim::deck_pool::{self, Split};
use rb_sim::obs::{encode, ObsCards, ObsMemory, OwnedObs, TABLES};
use rb_sim::search::{Eval, Request, Sampler, SearchInput, SearchJob, SearchResult, SearchSettings};
use rb_sim::{decision_at, on_big_stack, Agent, DeckSpec, Game, MoveKind, Pool, RandomAgent};
use serde_json::Value;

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

/// Heads that read every byte too, so a leak through the root's reading of them shows.
fn hash_heads(request: &Request) -> Option<(Vec<f32>, usize, usize, Vec<f32>)> {
    let cards = ObsCards::standard().len();
    let rows = 24;
    let hidden = (0..rows * cards).map(|i| 2.0 * unit(request.key, i as u64 + 100_000)).collect();
    let deck = (0..cards * 5).map(|i| 2.0 * unit(request.key, i as u64 + 200_000)).collect();
    Some((hidden, rows, cards, deck))
}

fn settings(sampler: Sampler, debug: bool) -> SearchSettings {
    let (sims, worlds) = if debug { (6, 3) } else { (24, 4) };
    // With the payoff tables on, which are off by default: they read the same trees.
    SearchSettings { sims, worlds, sampler, table: 8, after: true, threads: if debug { 2 } else { 4 }, ..SearchSettings::default() }
}

fn search(state: &GameState, me: PlayerId, memory: &ObsMemory, sampler: Sampler, debug: bool) -> (SearchResult, usize) {
    let decision = decision_at(state).expect("a decision");
    assert_eq!(decision.actor, me, "who decides must not depend on hidden cards");
    let moves = decision.moves.len();
    let input = SearchInput { state: state.clone(), me, moves: decision.moves, memory: memory.clone(), seed: 424242 };
    let mut job = SearchJob::new(settings(sampler, debug), vec![input]);
    let mut result = job.run_with(&mut hash_net, &mut hash_heads);
    (result.remove(0), moves)
}

/// Exactly the same search, to the last bit.
fn assert_same(what: &str, a: &SearchResult, b: &SearchResult, at: &str) {
    assert_eq!(a.stats.first_error, None, "{what}, {at}: the first search hit an engine error");
    assert_eq!(b.stats.first_error, None, "{what}, {at}: the second search hit an engine error");
    assert_eq!(a.world_visits, b.world_visits, "hidden information reached the search: {what}, {at}: visits per world");
    assert_eq!(a.visits, b.visits, "hidden information reached the search: {what}, {at}: visits");
    assert_eq!(a.pick, b.pick, "hidden information reached the search: {what}, {at}: the move");
    let bits = |v: &[f64]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
    assert_eq!(bits(&a.q), bits(&b.q), "hidden information reached the search: {what}, {at}: values");
    assert_eq!(bits(&a.policy), bits(&b.policy), "hidden information reached the search: {what}, {at}: policy");
    assert_eq!(a.stats.nodes, b.stats.nodes, "hidden information reached the search: {what}, {at}: nodes");
    assert_eq!(a.stats.evals_asked, b.stats.evals_asked, "hidden information reached the search: {what}, {at}: positions asked about");
}

fn differs(a: &SearchResult, b: &SearchResult) -> bool {
    a.world_visits != b.world_visits || a.q.iter().zip(&b.q).any(|(x, y)| x.to_bits() != y.to_bits()) || a.prior != b.prior
}

fn prompt_legal(prompt: &DecisionPrompt) -> Vec<Str> {
    let value = serde_json::to_value(prompt).unwrap();
    value.get("legal").and_then(Value::as_array).map_or_else(Vec::new, |list| list.iter().filter_map(Value::as_str).map(Str::from).collect())
}

/// Which cards this seat has a right to know about, wherever they are.
fn shown_to(state: &GameState, me: PlayerId, memory: &ObsMemory) -> Vec<Str> {
    let mut shown: Vec<Str> = memory.seen_by(me).collect();
    shown.extend(state.revealed.iter().copied());
    shown.extend(memory.known_in_hand(other(me)).iter().copied());
    if let Some(pending) = state.pending.as_ref().filter(|p| p.player == me) {
        shown.extend(prompt_legal(&pending.prompt));
    }
    shown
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

/// Where a world's first reading differs from the real one's, for a failure message.
fn root_difference(state: &GameState, me: PlayerId, memory: &ObsMemory) -> String {
    let table = ObsCards::standard();
    let decision = decision_at(state).unwrap();
    let mut real = OwnedObs::default();
    encode(table, state, me, &decision.moves, memory, None, &mut real.view());
    let sk = rb_sim::search::skeleton(state, me, memory);
    let cards = table.len();
    let key = rb_sim::search::tree::obs_key(&real);
    let hidden: Vec<f32> = (0..24 * cards).map(|i| 2.0 * unit(key, i as u64 + 100_000)).collect();
    let deck: Vec<f32> = (0..5 * cards).map(|i| 2.0 * unit(key, i as u64 + 200_000)).collect();
    let heads = rb_sim::search::Heads { hidden: &hidden, hidden_rows: 24, cards, deck: &deck };
    for w in 0..16 {
        let seed = i64::from(rb_core::mix(424242, &[rb_sim::search::WORLD_SALT, w]));
        let world = rb_sim::search::sample_world(&sk, seed, Some(&heads));
        let d = decision_at(&world.state).unwrap();
        let mut read = OwnedObs::default();
        encode(table, &world.state, me, &d.moves, &world.memory, None, &mut read.view());
        for (t, info) in TABLES.iter().enumerate() {
            if real.masks[t] != read.masks[t] || real.tables[t] != read.tables[t] {
                let width = info.columns.len();
                let at = real.tables[t].iter().zip(&read.tables[t]).position(|(x, y)| x != y).unwrap_or(0);
                let opp = &world.state.players[player_key(&other(me))];
                let names: Vec<Str> = opp.hand.iter().map(|id| world.state.cards[id.as_str()].name).collect();
                let labels: Vec<String> = decision.moves.iter().map(|m| m.label(state)).collect();
                let world_labels: Vec<String> = d.moves.iter().map(|m| m.label(&world.state)).collect();
                return format!("world {w}: {} row {} column {}: {} against {}; {} moves against {}; their hand {names:?}\nreal moves {labels:?}\nworld moves {world_labels:?}\nfacedown {:?}", info.name, at / width, info.columns[at % width], real.tables[t][at], read.tables[t][at], decision.moves.len(), d.moves.len(), world.state.facedown);
            }
        }
        if real.ability_effect != read.ability_effect || real.gained_effect != read.gained_effect {
            return format!("world {w}: effects; chain {:?}", state.chain);
        }
        if rb_sim::search::tree::obs_key(&read) != key {
            return format!("world {w}: the same arrays hash differently: {:?} {:?}", real.bytes() == read.bytes(), TABLES.iter().enumerate().map(|(t, i)| (i.name, real.tables[t] == read.tables[t], real.masks[t] == read.masks[t])).collect::<Vec<_>>());
        }
    }
    "none of those worlds differs".to_owned()
}

#[derive(Default, Debug)]
struct Coverage {
    states: usize,
    deck_orders: usize,
    hand_swaps: usize,
    hand_renames: usize,
    facedown_swaps: usize,
    facedown_renames: usize,
    rune_contents: usize,
    chosen_legends: usize,
    public_changes: usize,
    twin_hand: usize,
    twin_facedown: usize,
    twin_opp_deck: usize,
    twin_own_deck: usize,
    twin_rune_deck: usize,
    twin_other_card: usize,
    cut_seen: u64,
    table_roots: usize,
}

fn check_state(state: &GameState, me: PlayerId, memory: &ObsMemory, sampler: Sampler, debug: bool, cover: &mut Coverage, at: &str) {
    let opp = other(me);
    let (base, n_moves) = search(state, me, memory, sampler, debug);
    assert_eq!(base.stats.errors, 0, "{at}: {:?}", base.stats.first_error);
    assert!(!base.stats.root_mismatch, "{at}: a world's root read differently from the real decision: {}", root_difference(state, me, memory));
    assert_eq!(base.stats.unmatched_moves, 0, "{at}: a world's root offers other moves");
    cover.states += 1;
    cover.cut_seen += base.stats.cuts;
    cover.table_roots += usize::from(base.table_root);
    let (my_key, opp_key) = (player_key(&me), player_key(&opp));
    let shown = shown_to(state, me, memory);

    // Both decks' order, and both rune decks'.
    let mut s = state.clone();
    for key in [my_key, opp_key] {
        let p = s.players.get_mut(key).unwrap();
        let mut deck = p.main_deck.to_vec();
        deck.reverse();
        p.main_deck = deck.into();
        let mut runes = p.rune_deck.to_vec();
        runes.reverse();
        p.rune_deck = runes.into();
    }
    let (changed, moves) = search(&s, me, memory, sampler, debug);
    assert_eq!(moves, n_moves, "{at}: a deck's order changed how many moves there are");
    assert_same("both decks' order", &base, &changed, at);
    cover.deck_orders += 1;

    // What is in their rune deck, a domain for another.
    let unseen_runes: Vec<Str> = state.players[opp_key].rune_deck.iter().filter(|id| !shown.contains(id)).copied().collect();
    if let Some(x) = unseen_runes.first() {
        let mut s = state.clone();
        let old = state.cards[x.as_str()].domain.unwrap();
        let domain = if old == rb_data::Domain::Fury { rb_data::Domain::Calm } else { rb_data::Domain::Fury };
        *s.cards.get_mut(x.as_str()).unwrap() = rb_engine::builders::basic_rune(x.as_str(), &domain).into();
        let (changed, _) = search(&s, me, memory, sampler, debug);
        assert_same("what is in their rune deck", &base, &changed, at);
        cover.rune_contents += 1;
    }

    // The opponent's hand: a card of it for one of their deck.
    let hand = state.players[opp_key].hand.to_vec();
    let deck = state.players[opp_key].main_deck.to_vec();
    let unseen: Vec<Str> = hand.iter().copied().filter(|id| !shown.contains(id)).collect();
    if let Some(x) = unseen.first().copied() {
        if let Some(y) = deck.iter().copied().find(|y| name_of(state, y) != name_of(state, &x) && !shown.contains(y)) {
            let mut s = state.clone();
            let p = s.players.get_mut(opp_key).unwrap();
            let mut new_hand = p.hand.to_vec();
            let mut new_deck = p.main_deck.to_vec();
            let (i, j) = (new_hand.iter().position(|v| *v == x).unwrap(), new_deck.iter().position(|v| *v == y).unwrap());
            std::mem::swap(&mut new_hand[i], &mut new_deck[j]);
            p.hand = new_hand.into();
            p.main_deck = new_deck.into();
            let (changed, _) = search(&s, me, memory, sampler, debug);
            assert_same("the opponent's hand for a card of their deck", &base, &changed, at);
            cover.hand_swaps += 1;
        }
        // Those ids being other cards entirely.
        let mut s = state.clone();
        for id in &unseen {
            let new_card = another_card(state, id);
            *s.cards.get_mut(id.as_str()).unwrap() = new_card.into();
        }
        let (changed, _) = search(&s, me, memory, sampler, debug);
        assert_same("the opponent's hand being other cards", &base, &changed, at);
        cover.hand_renames += 1;
    }

    // Facedown identities.
    let down: Vec<(Str, Str)> = state.facedown.iter().filter(|(_, f)| f.controller == opp).map(|(bf, f)| (*bf, f.card_id)).collect();
    let can_look = state.modifiers.iter().any(|m| m.target_id == my_key && matches!(m.modification, rb_data::Modification::SeeFacedown { .. }));
    if !can_look {
        for (bf, x) in down {
            if shown.contains(&x) {
                continue;
            }
            if let Some(y) = deck.iter().copied().find(|y| name_of(state, y) != name_of(state, &x) && !shown.contains(y)) {
                let mut s = state.clone();
                s.facedown.get_mut(bf.as_str()).unwrap().card_id = y;
                let p = s.players.get_mut(opp_key).unwrap();
                let mut new_deck = p.main_deck.to_vec();
                let j = new_deck.iter().position(|v| *v == y).unwrap();
                new_deck[j] = x;
                p.main_deck = new_deck.into();
                let (changed, _) = search(&s, me, memory, sampler, debug);
                assert_same("the opponent's facedown card for a card of their deck", &base, &changed, at);
                cover.facedown_swaps += 1;
            }
            let mut s = state.clone();
            let new_card = another_card(state, &x);
            *s.cards.get_mut(x.as_str()).unwrap() = new_card.into();
            let (changed, _) = search(&s, me, memory, sampler, debug);
            assert_same("the opponent's facedown card being another card", &base, &changed, at);
            cover.facedown_renames += 1;
        }
    }

    // Neeko's chosen legends are private until added.
    if state.players[opp_key].chosen_legends.is_some() {
        let mut s = state.clone();
        s.players.get_mut(opp_key).unwrap().chosen_legends = Some(Vec::new());
        let (changed, _) = search(&s, me, memory, sampler, debug);
        assert_same("the opponent's chosen legends", &base, &changed, at);
        cover.chosen_legends += 1;
    }

    // Something public: the search has to notice.
    let mut s = state.clone();
    s.players.get_mut(opp_key).unwrap().points += 1;
    if s.players[opp_key].points < rb_engine::scoring::victory_score(state) {
        let (changed, _) = search(&s, me, memory, sampler, debug);
        assert!(differs(&base, &changed), "a public change left the search alone: {at}");
        cover.public_changes += 1;
    }
}

struct History {
    states: Vec<GameState>,
    events: Vec<Vec<GameEvent>>,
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

/// The state with two cards' ids exchanged everywhere they are named, except the
/// table of what each id is: each stands where the other stood.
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

fn swapped_event(event: &GameEvent, x: &str, y: &str) -> GameEvent {
    let mut value = serde_json::to_value(event).unwrap();
    swap_in(&mut value, x, y);
    serde_json::from_value(value).unwrap()
}

fn replay(states: &[GameState], events: &[Vec<GameEvent>]) -> ObsMemory {
    let table = ObsCards::standard();
    let mut memory = ObsMemory::new(table, &states[0]);
    for (i, happened) in events.iter().enumerate() {
        memory.record(table, &states[i], happened, &states[i + 1]);
    }
    memory
}

fn check_twin(history: &History, me: PlayerId, x: Str, y: Str, sampler: Sampler, debug: bool, what: &str, at: &str) {
    let last = history.states.last().unwrap();
    let (base, _) = search(last, me, &replay(&history.states, &history.events), sampler, debug);
    let states: Vec<GameState> = history.states.iter().map(|s| swapped_state(s, &x, &y)).collect();
    let told: Vec<Vec<GameEvent>> = history.events.iter().map(|list| list.iter().map(|e| swapped_event(e, &x, &y)).collect()).collect();
    let (changed, _) = search(states.last().unwrap(), me, &replay(&states, &told), sampler, debug);
    assert_same(what, &base, &changed, &format!("{at}, {x} with {y}"));
}

/// A card of theirs the seat never saw has been another card since the deal: the list
/// their memory holds changes, which only a read of that list could notice.
fn check_other_card(history: &History, me: PlayerId, x: Str, sampler: Sampler, debug: bool, at: &str) {
    let last = history.states.last().unwrap();
    let (base, _) = search(last, me, &replay(&history.states, &history.events), sampler, debug);
    let new_card = another_card(last, &x);
    let states: Vec<GameState> = history
        .states
        .iter()
        .map(|s| {
            let mut s = s.clone();
            *s.cards.get_mut(x.as_str()).unwrap() = new_card.clone().into();
            s
        })
        .collect();
    let memory = replay(&states, &history.events);
    assert_ne!(memory.decklist(other(me)), replay(&history.states, &history.events).decklist(other(me)), "the memory's list should have changed");
    let (changed, _) = search(states.last().unwrap(), me, &memory, sampler, debug);
    assert_same("a card they hold being another card since the deal", &base, &changed, &format!("{at}, {x}"));
}

/// Everything this seat could have read, up to this point of the game.
fn ever_shown(history: &History, me: PlayerId) -> Vec<Str> {
    let memory = replay(&history.states, &history.events);
    let mut seen: Vec<Str> = memory.seen_by(me).collect();
    for state in &history.states {
        if let Some(pending) = state.pending.as_ref().filter(|p| p.player == me) {
            seen.extend(prompt_legal(&pending.prompt));
        }
    }
    seen
}

fn check_twins(history: &History, sampler: Sampler, debug: bool, cover: &mut Coverage, at: &str) {
    let state = history.states.last().unwrap();
    let Some(decision) = decision_at(state) else { return };
    if decision.moves.len() < 2 {
        return;
    }
    let me = decision.actor;
    let opp = other(me);
    let shown = ever_shown(history, me);
    let hidden_from_me = |id: &&Str| !shown.contains(id);
    let opp_seat = &state.players[player_key(&opp)];
    let my_seat = &state.players[player_key(&me)];
    let ever_in_my_hand = |id: &Str| history.states.iter().any(|s| s.players[player_key(&me)].hand.contains(id));
    let opp_deck: Vec<Str> = opp_seat.main_deck.iter().filter(hidden_from_me).copied().collect();

    if let Some(x) = opp_seat.hand.iter().find(hidden_from_me) {
        if let Some(y) = opp_deck.iter().find(|y| name_of(state, y) != name_of(state, x)) {
            check_twin(history, me, *x, *y, sampler, debug, "the opponent's hand, through the whole game", at);
            cover.twin_hand += 1;
        }
    }
    for f in state.facedown.values().filter(|f| f.controller == opp) {
        if shown.contains(&f.card_id) {
            continue;
        }
        if let Some(y) = opp_deck.iter().find(|y| name_of(state, y) != name_of(state, &f.card_id)) {
            check_twin(history, me, f.card_id, *y, sampler, debug, "the opponent's facedown card, through the whole game", at);
            cover.twin_facedown += 1;
        }
    }
    let differing_pair = |deck: &[Str]| -> Option<(Str, Str)> {
        let x = *deck.first()?;
        let y = *deck.iter().find(|y| name_of(state, y) != name_of(state, &x))?;
        Some((x, y))
    };
    if let Some((x, y)) = differing_pair(&opp_deck) {
        check_twin(history, me, x, y, sampler, debug, "the opponent's deck order, through the whole game", at);
        cover.twin_opp_deck += 1;
    }
    if let Some(x) = opp_deck.first() {
        check_other_card(history, me, *x, sampler, debug, at);
        cover.twin_other_card += 1;
    }
    let my_deck: Vec<Str> = my_seat.main_deck.iter().filter(hidden_from_me).filter(|id| !ever_in_my_hand(id)).copied().collect();
    if let Some((x, y)) = differing_pair(&my_deck) {
        check_twin(history, me, x, y, sampler, debug, "my own deck's order, through the whole game", at);
        cover.twin_own_deck += 1;
    }
    let rune_of = |id: &Str| state.cards[id.as_str()].domain;
    for seat in [my_seat, opp_seat] {
        let deck: Vec<Str> = seat.rune_deck.iter().filter(hidden_from_me).copied().collect();
        if let Some(x) = deck.first() {
            if let Some(y) = deck.iter().find(|y| rune_of(y) != rune_of(x)) {
                check_twin(history, me, *x, *y, sampler, debug, "a rune deck's order, through the whole game", at);
                cover.twin_rune_deck += 1;
            }
        }
    }
}

fn has_hidden_cards(pool: &Pool, deck: &DeckSpec) -> usize {
    deck.main.iter().filter(|(id, _)| pool.card(id).keywords.contains(&Keyword::Hidden)).map(|(_, n)| *n as usize).sum()
}

#[allow(clippy::too_many_arguments)]
fn play_and_check(a: &DeckSpec, b: &DeckSpec, seed: i64, steps: usize, every: usize, twins_at: &[usize], sampler: Sampler, debug: bool, cover: &mut Coverage) {
    let table = ObsCards::standard();
    let pool = Pool::standard();
    let mut game = Game::deal(pool, a, b, seed, [None, None]).expect("the deal");
    let mut memory = ObsMemory::new(table, &game.state);
    let mut rng = Game::agent_rng(seed);
    let mut chooser = Rng::new(seed ^ 0x5eed);
    let mut history = History { states: vec![game.state.clone()], events: Vec::new() };
    let mut step = 0usize;
    let mut since_check = every;
    let mut twinned_facedown = false;
    while let Some(decision) = game.decision.as_ref() {
        if step >= steps {
            break;
        }
        let me = decision.actor;
        let at = format!("{} vs {}, seed {seed}, step {step}", a.name, b.name);
        since_check += 1;
        let facedown_now = game.state.facedown.values().any(|f| f.controller != me);
        // A decision worth searching, and now and then one with a facedown card of theirs.
        if decision.moves.len() > 1 && (since_check >= every || (facedown_now && !twinned_facedown)) {
            check_state(&game.state, me, &memory, sampler, debug, cover, &at);
            since_check = 0;
        }
        if decision.moves.len() > 1 && (twins_at.iter().any(|&t| step >= t && step < t + 4) || (facedown_now && !twinned_facedown)) {
            check_twins(&history, sampler, debug, cover, &at);
            twinned_facedown |= facedown_now;
        }
        let hide = decision.moves.iter().position(|m| m.kind == MoveKind::Hide);
        let pick = match hide {
            Some(i) if chooser.next_f64() < 0.7 => i,
            _ => RandomAgent.choose(&game.state, me, &decision.moves, &mut rng),
        };
        let prev = game.state.clone();
        game.apply(pick);
        let events = std::mem::take(&mut game.last_events);
        memory.record(table, &prev, &events, &game.state);
        history.states.push(game.state.clone());
        history.events.push(events);
        step += 1;
    }
}

#[test]
fn nothing_hidden_reaches_the_search() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let decks = deck_pool::specs(Split::Train).unwrap();
        let mut with_hidden: Vec<&DeckSpec> = decks.iter().filter(|d| has_hidden_cards(pool, d) >= 3).collect();
        with_hidden.sort_by_key(|d| std::cmp::Reverse(has_hidden_cards(pool, d)));
        assert!(with_hidden.len() >= 2, "no decks in the pool with [Hidden] cards to test on");
        let debug = common::debug_limit(1).is_some();
        let (games, steps, every, twins): (usize, usize, usize, &[usize]) = if debug { (1, 60, 18, &[40]) } else { (12, 300, 10, &[40, 120, 250]) };
        let mut cover = Coverage::default();
        for game in 0..games {
            let a = with_hidden[game % with_hidden.len()];
            let b = if game % 2 == 0 { with_hidden[(game + 1) % with_hidden.len()] } else { &decks[game * 7 % decks.len()] };
            // The sampler that does not read the heads, and the one that does.
            let sampler = if game % 3 == 2 { Sampler::Heads } else { Sampler::Uniform };
            play_and_check(a, b, 2000 + game as i64, steps, every, twins, sampler, debug, &mut cover);
        }
        println!("{cover:#?}");
        assert!(cover.states > 0 && cover.deck_orders > 0 && cover.hand_swaps > 0 && cover.hand_renames > 0, "{cover:?}");
        assert!(cover.public_changes > 0 && cover.twin_hand > 0 && cover.twin_opp_deck > 0 && cover.twin_other_card > 0, "{cover:?}");
        assert!(cover.twin_rune_deck > 0 && cover.rune_contents > 0, "{cover:?}");
        if !debug {
            assert!(cover.facedown_swaps > 0 && cover.facedown_renames > 0 && cover.twin_facedown > 0, "no facedown card turned up in these games: {cover:?}");
            assert!(cover.twin_own_deck > 0, "{cover:?}");
        }
    });
}

/// The private fields random games rarely reach, set by hand on a real deal, as in
/// `obs_hidden.rs`: a second card in a Facedown Zone, Neeko's chosen legends, the ids on
/// "drawn this turn".
#[test]
fn private_fields_games_rarely_reach() {
    on_big_stack(|| {
        let table = ObsCards::standard();
        let pool = Pool::standard();
        let mut s = Game::deal(pool, pool.proper_deck("yi").unwrap(), pool.proper_deck("vex").unwrap(), 21, [None, None]).unwrap().state;
        s.pending = None;
        s.tasks = Vec::new().into();
        s.turn.player = PlayerId::P1;
        s.turn.phase = rb_data::Phase::Main;
        s.turn.number = 5;
        let bf = s.battlefield_order[0];
        let deck = s.players["p2"].main_deck.to_vec();
        let (a, b, c) = (deck[0], deck[1], *deck.iter().find(|id| name_of(&s, id) != name_of(&s, &deck[0])).unwrap());
        s.battlefields.get_mut(bf.as_str()).unwrap().controller = Some(PlayerId::P2);
        let entry = |id: Str| -> rb_data::FacedownCard { rb_data::FacedownCard { card_id: id, controller: PlayerId::P2, hidden_on_turn: 3 } };
        s.facedown.insert(bf, entry(a));
        let mut extra = rb_data::IndexMap::default();
        extra.insert(bf, vec![entry(b)]);
        s.facedown_extra = Some(extra);
        s.players.get_mut("p2").unwrap().drawn_this_turn = Some(vec![a]);
        let legends: Vec<Str> = pool.legends().iter().map(|l| l.id).collect();
        s.players.get_mut("p2").unwrap().chosen_legends = Some(vec![legends[0]]);
        let memory = ObsMemory::new(table, &s);
        let (base, _) = search(&s, PlayerId::P1, &memory, Sampler::Uniform, true);
        assert_eq!(base.stats.errors, 0, "{:?}", base.stats.first_error);

        let mut swapped = s.clone();
        swapped.facedown_extra.as_mut().unwrap().get_mut(bf.as_str()).unwrap()[0].card_id = c;
        assert_same("the second facedown card", &base, &search(&swapped, PlayerId::P1, &memory, Sampler::Uniform, true).0, "by hand");

        let mut swapped = s.clone();
        swapped.players.get_mut("p2").unwrap().chosen_legends = Some(vec![legends[1]]);
        assert_same("Neeko's chosen legends", &base, &search(&swapped, PlayerId::P1, &memory, Sampler::Uniform, true).0, "by hand");

        let mut swapped = s.clone();
        swapped.players.get_mut("p2").unwrap().drawn_this_turn = Some(vec![c]);
        assert_same("what they drew this turn", &base, &search(&swapped, PlayerId::P1, &memory, Sampler::Uniform, true).0, "by hand");
    });
}

/// With the same secrets and a different seed, the worlds do differ: a test of "the same
/// answer" would mean little if the worlds were not being drawn at all.
#[test]
fn another_seed_is_another_search() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let mut game = Game::deal(pool, pool.proper_deck("yi").unwrap(), pool.proper_deck("vex").unwrap(), 5, [None, None]).unwrap();
        let mut rng = Game::agent_rng(5);
        // The memory follows the game from the deal, as in play: since the November 2026 bans
        // gave Yi's list a second Sabotage, this decision is its choice from Vex's revealed
        // hand, which a memory made only now has not seen revealed (no world would match it).
        let cards = ObsCards::standard();
        let mut memory = ObsMemory::new(cards, &game.state);
        let mut step = |game: &mut Game, pick: usize| {
            let prev = game.state.clone();
            game.apply(pick);
            memory.record(cards, &prev, &game.last_events, &game.state);
        };
        for _ in 0..12 {
            let decision = game.decision.as_ref().unwrap();
            let pick = RandomAgent.choose(&game.state, decision.actor, &decision.moves, &mut rng);
            step(&mut game, pick);
        }
        while game.decision.as_ref().unwrap().moves.len() < 2 {
            step(&mut game, 0);
        }
        let decision = game.decision.clone().unwrap();
        let run = |seed: i64| {
            let input = SearchInput { state: game.state.clone(), me: decision.actor, moves: decision.moves.clone(), memory: memory.clone(), seed };
            let mut job = SearchJob::new(SearchSettings { sims: 100, worlds: 2, threads: 2, ..SearchSettings::default() }, vec![input]);
            job.run_with(&mut hash_net, &mut hash_heads).remove(0)
        };
        let (a, b, c) = (run(1), run(1), run(2));
        assert_same("the same seed", &a, &b, "by hand");
        assert!(a.q != c.q || a.world_visits != c.world_visits, "a different seed gave the same search");
    });
}
