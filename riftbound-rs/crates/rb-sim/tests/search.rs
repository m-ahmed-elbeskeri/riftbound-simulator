//! The search around the network (plan/PLAN.md B6), but for the test that matters most,
//! which is `search_leak.rs`: sampled worlds are legal, the engine plays them and they read
//! the same as the real state; the search repeats; the leak rule cuts where it should; a
//! simultaneous moment gets a table; one world and no simulations is the network.

mod common;

use std::collections::HashMap;

use rb_core::Rng;
use rb_data::{CardType, GameState, PlayerId, Str};
use rb_engine::hidden::every_facedown;
use rb_engine::state::player_key;
use rb_sim::deck_pool::{self, Split};
use rb_sim::moves::base_id;
use rb_sim::obs::{action, encode, encode_with, ObsCards, ObsMemory, OwnedObs, T_ACTION, T_AFTER};
use rb_sim::search::{sample_world, skeleton, Eval, Heads, Request, SearchInput, SearchJob, SearchResult, SearchSettings, World};
use rb_sim::{decision_at, on_big_stack, validate_spec, Agent, DeckSpec, Game, MoveKind, Pool, RandomAgent};
use serde_json::Value;

fn other(p: PlayerId) -> PlayerId {
    if p == PlayerId::P1 {
        PlayerId::P2
    } else {
        PlayerId::P1
    }
}

fn unit(key: u128, salt: u64) -> f32 {
    let mut x = (key as u64) ^ ((key >> 64) as u64).rotate_left(21) ^ salt.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x ^= x >> 27;
    (x % 2001) as f32 / 1000.0 - 1.0
}

fn hash_net(request: &Request) -> Eval {
    Eval { logits: (0..request.moves).map(|i| 2.0 * unit(request.key, i as u64)).collect(), value: 3.0 * unit(request.key, 9999) }
}

fn no_heads(_: &Request) -> Option<(Vec<f32>, usize, usize, Vec<f32>)> {
    None
}

/// A seed-driven walk through real games: every decision with a choice, the state and memory.
fn walk(a: &DeckSpec, b: &DeckSpec, seed: i64, steps: usize, mut visit: impl FnMut(&GameState, PlayerId, &ObsMemory, &DeckSpec, usize)) {
    let table = ObsCards::standard();
    let pool = Pool::standard();
    let mut game = Game::deal(pool, a, b, seed, [None, None]).expect("the deal");
    let mut memory = ObsMemory::new(table, &game.state);
    let mut rng = Game::agent_rng(seed);
    let mut chooser = Rng::new(seed ^ 0x77);
    let mut step = 0;
    while let Some(decision) = game.decision.as_ref() {
        if step >= steps {
            break;
        }
        if decision.moves.len() > 1 {
            let opp_spec = if decision.actor == PlayerId::P1 { b } else { a };
            visit(&game.state, decision.actor, &memory, opp_spec, step);
        }
        let hide = decision.moves.iter().position(|m| m.kind == MoveKind::Hide);
        let pick = match hide {
            Some(i) if chooser.next_f64() < 0.7 => i,
            _ => RandomAgent.choose(&game.state, decision.actor, &decision.moves, &mut rng),
        };
        let prev = game.state.clone();
        game.apply(pick);
        let events = std::mem::take(&mut game.last_events);
        memory.record(table, &prev, &events, &game.state);
        step += 1;
    }
}

fn all_ids_in(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(s) => out.push(s.clone()),
        Value::Array(items) => items.iter().for_each(|v| all_ids_in(v, out)),
        Value::Object(map) => {
            for (k, v) in map {
                out.push(k.clone());
                all_ids_in(v, out);
            }
        }
        _ => {}
    }
}

/// A seat's main-deck cards wherever they are in this state.
fn main_cards_of(state: &GameState, seat: PlayerId) -> Vec<Str> {
    let key = player_key(&seat);
    let prefix = format!("{key}-");
    let p = &state.players[key];
    let mut all: Vec<Str> = Vec::new();
    all.extend(p.hand.iter().copied());
    all.extend(p.main_deck.iter().copied());
    all.extend(p.trash.iter().copied());
    all.extend(p.banished.iter().copied());
    all.extend(p.champion.iter().copied());
    let other_seat = &state.players[player_key(&other(seat))];
    all.extend(other_seat.trash.iter().copied());
    all.extend(other_seat.banished.iter().copied());
    all.extend(other_seat.hand.iter().copied());
    all.extend(state.permanents.keys().copied());
    for item in state.chain.iter() {
        if let rb_data::ChainItem::Spell { card_id, .. } = item {
            all.push(*card_id);
        }
    }
    all.extend(every_facedown(state).into_iter().map(|e| e.card_id));
    let mut seen = std::collections::HashSet::new();
    all.retain(|id| id.as_str().starts_with(prefix.as_str()) && state.cards.get(id.as_str()).is_some_and(|c| rb_sim::pool::is_main_deck_card(c)) && seen.insert(*id));
    all
}

/// Every sampled world is a legal list, the same cards where the seat can see them, and
/// the same counts where it cannot. The engine accepts it. It reads the same to the seat.
fn check_world(real: &GameState, me: PlayerId, memory: &ObsMemory, world: &World, spec: &DeckSpec, at: &str, last_hash: u128) {
    let table = ObsCards::standard();
    let opp = other(me);
    let (my_key, opp_key) = (player_key(&me), player_key(&opp));
    let (r, w) = (&real.players[opp_key], &world.state.players[opp_key]);
    assert_eq!(r.hand.len(), w.hand.len(), "{at}: their hand size");
    assert_eq!(r.main_deck.len(), w.main_deck.len(), "{at}: their deck size");
    assert_eq!(r.rune_deck.len(), w.rune_deck.len(), "{at}: their rune deck size");
    assert_eq!(r.runes, w.runes, "{at}: their runes on the board");
    assert_eq!(r.trash, w.trash, "{at}: their trash");
    assert_eq!(real.permanents, world.state.permanents, "{at}: the board");
    assert_eq!(real.facedown.len(), world.state.facedown.len(), "{at}: facedown cards");
    // Mine: the same hand and the same contents, shuffled.
    let (rm, wm) = (&real.players[my_key], &world.state.players[my_key]);
    assert_eq!(rm.hand, wm.hand, "{at}: my hand");
    let sorted = |v: &[Str]| {
        let mut v = v.to_vec();
        v.sort_unstable_by(|a, b| a.as_str().cmp(b.as_str()));
        v
    };
    assert_eq!(sorted(&rm.main_deck), sorted(&wm.main_deck), "{at}: what is in my deck");
    assert_eq!(sorted(&rm.rune_deck), sorted(&wm.rune_deck), "{at}: what is in my rune deck");

    // Every card of theirs the seat has seen is still among their cards, under its id.
    let theirs = main_cards_of(&world.state, opp);
    let prefix = format!("{opp_key}-");
    for id in memory.seen_by(me) {
        if id.as_str().starts_with(prefix.as_str()) && real.cards.get(id.as_str()).is_some_and(|c| rb_sim::pool::is_main_deck_card(c)) {
            assert!(theirs.contains(&id), "{at}: {id} was seen, and is not in the world");
        }
    }
    for (i, id) in r.hand.iter().enumerate() {
        if memory.known_in_hand(opp).contains(id) {
            assert_eq!(w.hand[i], *id, "{at}: a card known to be in their hand");
        }
    }

    // A legal list: exactly as the deck rules read a registration.
    let mut main: indexmap::IndexMap<String, i64> = indexmap::IndexMap::new();
    let mut names: HashMap<Str, i64> = HashMap::new();
    for id in &theirs {
        *main.entry(base_id(id).to_owned()).or_insert(0) += 1;
        *names.entry(world.state.cards[id.as_str()].name).or_insert(0) += 1;
    }
    let total: i64 = main.values().sum();
    assert_eq!(total, 40, "{at}: their list is {total} cards");
    let pool = Pool::standard();
    for (name, n) in &names {
        let any_number = pool.cards().iter().any(|c| c.name == *name && c.any_number_in_deck.is_some());
        assert!(*n <= 3 || any_number, "{at}: {n} copies of {name}");
    }
    let mut runes: indexmap::IndexMap<String, i64> = indexmap::IndexMap::new();
    for id in w.runes.iter().chain(w.rune_deck.iter()) {
        let domain = world.state.cards[id.as_str()].domain.expect("a rune has a domain");
        *runes.entry(rb_engine::state::domain_key(&domain).to_owned()).or_insert(0) += 1;
    }
    let sampled = DeckSpec {
        name: "sampled".into(),
        legend: spec.legend.clone(),
        champion: base_id(&w.chosen_champion.unwrap()).to_owned(),
        main,
        battlefields: spec.battlefields.clone(),
        runes,
        sideboard: None,
        extra_legends: None,
    };
    // Neeko's chosen legends are not sampled, so only that rule may be left unsatisfied.
    let errors: Vec<String> = validate_spec(pool, &sampled);
    assert!(errors.is_empty(), "{at}: the sampled list is illegal: {errors:?}");

    // It hashes as the real one does, for the seat.
    assert_eq!(skeleton(&world.state, me, &world.memory).public_hash(), last_hash, "{at}: a world's public state differs from the real one's");

    // The engine accepts it, and the seat reads the same bytes in it.
    let real_decision = decision_at(real).expect("a decision");
    let decision = decision_at(&world.state).expect("a decision in the world");
    assert_eq!(decision.actor, me, "{at}: who decides");
    assert_eq!(decision.moves.len(), real_decision.moves.len(), "{at}: how many moves");
    let (mut a, mut b) = (OwnedObs::default(), OwnedObs::default());
    encode(table, real, me, &real_decision.moves, memory, None, &mut a.view());
    encode(table, &world.state, me, &decision.moves, &world.memory, None, &mut b.view());
    assert_eq!(a.bytes(), b.bytes(), "{at}: the seat reads a world differently from the real state");
    let (mut a, mut b) = (OwnedObs::default(), OwnedObs::default());
    encode_with(table, real, me, &real_decision.moves, memory, None, true, &mut a.view());
    encode_with(table, &world.state, me, &decision.moves, &world.memory, None, true, &mut b.view());
    for (t, info) in rb_sim::obs::TABLES.iter().enumerate() {
        if a.masks[t] != b.masks[t] || a.tables[t] != b.tables[t] {
            let width = info.columns.len();
            let cell = a.tables[t].iter().zip(&b.tables[t]).position(|(x, y)| x != y).unwrap_or(0);
            let label = real_decision.moves.get(cell / width).map(|m| m.label(real)).unwrap_or_default();
            let text = format!("{at}: the seat reads where a move leads differently in a world: {} row {} column {}: {} against {}; move {label}", info.name, cell / width, info.columns[cell % width], a.tables[t][cell], b.tables[t][cell]);
            // A world reshuffles the seat's deck, cards it is looking at included, so a move that reads the top of it can go otherwise.
            assert!(!real.revealed.is_empty() || real.pending.is_some(), "{text}");
            let n = AFTER_DIFFERS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if n < 12 {
                eprintln!("{text}");
            }
            break;
        }
    }
    for m in &decision.moves {
        let _ = m.next_state(&world.state);
    }
}

/// Worlds whose after-state tables read differently, at a reveal or a prompt.
static AFTER_DIFFERS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

#[test]
fn sampled_worlds_are_legal_and_read_the_same() {
    on_big_stack(|| {
        let decks = deck_pool::specs(Split::Train).unwrap();
        let debug = common::debug_limit(1).is_some();
        let (games, steps, every, worlds) = if debug { (2, 80, 25, 2) } else { (16, 400, 8, 4) };
        let pool = Pool::standard();
        let mut with_hidden: Vec<&DeckSpec> = decks.iter().filter(|d| d.main.iter().any(|(id, _)| pool.card(id).keywords.contains(&rb_data::Keyword::Hidden))).collect();
        with_hidden.sort_by_key(|d| d.name.clone());
        let (mut states, mut tried, mut facedown, mut forced, mut refs) = (0usize, 0usize, 0usize, 0usize, 0usize);
        let cards = ObsCards::standard().len();
        for g in 0..games {
            let a = with_hidden[g % with_hidden.len()];
            let b = &decks[(g * 5 + 3) % decks.len()];
            walk(a, b, 500 + g as i64, steps, |state, me, memory, opp_spec, step| {
                if step % every != 0 {
                    return;
                }
                if opp_spec.extra_legends.as_ref().is_some_and(|e| !e.is_empty()) {
                    // Neeko's list needs its legends, which a world does not sample.
                    return;
                }
                states += 1;
                let sk = skeleton(state, me, memory);
                let hash = sk.public_hash();
                facedown += sk.faces.len();
                forced += sk.forced.len();
                refs += usize::from(sk.has_refs);
                // No id the seat cannot read survives anywhere in what a world is built from.
                let opp = other(me);
                let p = &state.players[player_key(&opp)];
                let shown: Vec<Str> = memory.seen_by(me).chain(memory.known_in_hand(opp).iter().copied()).chain(state.revealed.iter().copied()).collect();
                let secrets: Vec<Str> = p.hand.iter().chain(p.main_deck.iter()).chain(p.rune_deck.iter()).copied().filter(|id| !shown.contains(id)).chain(every_facedown(state).into_iter().filter(|e| e.controller == opp && !shown.contains(&e.card_id)).map(|e| e.card_id)).collect();
                let mut named = Vec::new();
                all_ids_in(&serde_json::to_value(&sk.state).unwrap(), &mut named);
                for id in &secrets {
                    assert!(!named.iter().any(|n| n == id.as_str() || n.split('#').next() == Some(id.as_str())), "step {step}: {id} is in the skeleton");
                }
                assert!(!format!("{:?}", sk.memory).contains("__nothing__"));
                for id in &secrets {
                    assert!(!format!("{:?}", sk.memory.seen_by(me).collect::<Vec<_>>()).contains(&format!("\"{id}\"")), "step {step}: {id} is in the skeleton's memory");
                }
                let table = ObsCards::standard();
                let hidden: Vec<f32> = (0..24 * cards).map(|i| ((i * 2654435761 % 1000) as f32) / 300.0 - 1.5).collect();
                let deck: Vec<f32> = (0..cards * 5).map(|i| ((i * 40503 % 1000) as f32) / 300.0 - 1.5).collect();
                let heads = Heads { hidden: &hidden, hidden_rows: 24, cards, deck: &deck };
                for w in 0..worlds {
                    let uniform = sample_world(&sk, 1000 + w as i64, None);
                    let at = format!("{} vs {}, game {g}, step {step}, uniform world {w}", a.name, b.name);
                    check_world(state, me, memory, &uniform, opp_spec, &at, hash);
                    let headed = sample_world(&sk, 2000 + w as i64, Some(&heads));
                    let at = format!("{} vs {}, game {g}, step {step}, heads world {w}", a.name, b.name);
                    check_world(state, me, memory, &headed, opp_spec, &at, hash);
                    tried += 2;
                    // And it plays on: the engine has no complaint about a sampled world.
                    if w == 0 && !debug {
                        let mut game = Game::new(uniform.state.clone(), rb_sim::MAX_STEPS);
                        let mut r = Rng::new(step as i64);
                        let mut world_memory = uniform.memory.clone();
                        for _ in 0..40 {
                            let Some(d) = game.decision.as_ref() else { break };
                            let pick = RandomAgent.choose(&game.state, d.actor, &d.moves, &mut r);
                            let prev = game.state.clone();
                            game.apply(pick);
                            let events = std::mem::take(&mut game.last_events);
                            world_memory.record(table, &prev, &events, &game.state);
                        }
                        let error = game.end.as_ref().and_then(|e| e.error.clone());
                        assert!(error.is_none(), "step {step}: a sampled world threw: {error:?}");
                    }
                }
            });
        }
        let differs = AFTER_DIFFERS.load(std::sync::atomic::Ordering::Relaxed);
        println!("states {states}, worlds {tried}, facedown slots {facedown}, forced {forced}, states naming hidden cards {refs}, after-state differs in {differs}");
        assert!(states > 0 && tried > 0);
    });
}

#[test]
fn own_deck_is_reshuffled_never_the_real_order() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let state = Game::deal(pool, pool.proper_deck("yi").unwrap(), pool.proper_deck("vex").unwrap(), 11, [None, None]).unwrap().state;
        let memory = ObsMemory::new(ObsCards::standard(), &state);
        let sk = skeleton(&state, PlayerId::P1, &memory);
        let real = state.players["p1"].main_deck.to_vec();
        let a = sample_world(&sk, 1, None);
        let b = sample_world(&sk, 2, None);
        assert_ne!(a.state.players["p1"].main_deck.to_vec(), real);
        assert_ne!(a.state.players["p1"].main_deck, b.state.players["p1"].main_deck);
        // The real order leaves no mark: reverse it and the same world comes out.
        let mut reversed = state.clone();
        let mut deck = real.clone();
        deck.reverse();
        reversed.players.get_mut("p1").unwrap().main_deck = deck.into();
        let again = sample_world(&skeleton(&reversed, PlayerId::P1, &memory), 1, None);
        assert_eq!(a.state.players["p1"].main_deck, again.state.players["p1"].main_deck);
    });
}

/// Heads that insist on a card get it, within the limits; the sampler listens.
#[test]
fn the_heads_steer_the_list_and_the_hand() {
    on_big_stack(|| {
        let table = ObsCards::standard();
        let pool = Pool::standard();
        let vex = pool.proper_deck("vex").unwrap();
        let state = Game::deal(pool, pool.proper_deck("yi").unwrap(), vex, 13, [None, None]).unwrap().state;
        let memory = ObsMemory::new(table, &state);
        let sk = skeleton(&state, PlayerId::P1, &memory);
        let cards = table.len();
        // A card of the Legend's pool that is not its champion, nor unique.
        let legend = pool.card(&vex.legend);
        let wanted = pool.eligible_main(legend).into_iter().find(|c| !c.keywords.contains(&rb_data::Keyword::Unique) && c.supertypes.is_none()).expect("a plain card");
        let row = table.row_of_name(wanted.name) as usize;
        let mut deck = vec![0.0f32; cards * 5];
        for c in 0..cards {
            deck[c * 5] = 5.0;
        }
        deck[row * 5] = -30.0;
        deck[row * 5 + 1] = -30.0;
        deck[row * 5 + 2] = -30.0;
        deck[row * 5 + 3] = 5.0;
        deck[row * 5 + 4] = -30.0;
        let mut hidden = vec![0.0f32; 4 * cards];
        hidden[row] = 30.0;
        let heads = Heads { hidden: &hidden, hidden_rows: 4, cards, deck: &deck };
        let mut copies_seen = 0;
        let mut first_is_it = 0;
        let n = 20;
        for w in 0..n {
            let world = sample_world(&sk, 40 + w as i64, Some(&heads));
            let theirs = main_cards_of(&world.state, PlayerId::P2);
            let copies = theirs.iter().filter(|id| world.state.cards[id.as_str()].name == wanted.name).count();
            copies_seen += copies;
            let hand = &world.state.players["p2"].hand;
            first_is_it += usize::from(hand.iter().any(|id| world.state.cards[id.as_str()].name == wanted.name));
        }
        assert_eq!(copies_seen, 3 * n, "the list head wanted three of {}", wanted.name);
        assert_eq!(first_is_it, n, "the hidden head put {} in the first row", wanted.name);
    });
}

fn searched_position(seed: i64, want: impl Fn(&GameState, usize) -> bool) -> Option<(GameState, PlayerId, ObsMemory, Vec<rb_sim::Move>)> {
    let pool = Pool::standard();
    let table = ObsCards::standard();
    let mut game = Game::deal(pool, pool.proper_deck("yi").unwrap(), pool.proper_deck("vex").unwrap(), seed, [None, None]).unwrap();
    let mut memory = ObsMemory::new(table, &game.state);
    let mut rng = Game::agent_rng(seed);
    for step in 0..600 {
        let decision = game.decision.as_ref()?;
        if decision.moves.len() > 1 && want(&game.state, step) {
            return Some((game.state.clone(), decision.actor, memory, decision.moves.clone()));
        }
        let pick = RandomAgent.choose(&game.state, decision.actor, &decision.moves, &mut rng);
        let prev = game.state.clone();
        game.apply(pick);
        let events = std::mem::take(&mut game.last_events);
        memory.record(table, &prev, &events, &game.state);
    }
    None
}

fn run_search(position: &(GameState, PlayerId, ObsMemory, Vec<rb_sim::Move>), settings: SearchSettings, seed: i64, eval: &mut dyn FnMut(&Request) -> Eval) -> (SearchResult, (u64, u64, u64)) {
    let input = SearchInput { state: position.0.clone(), me: position.1, moves: position.3.clone(), memory: position.2.clone(), seed };
    let mut job = SearchJob::new(settings, vec![input]);
    let result = job.run_with(eval, &mut no_heads).remove(0);
    (result, job.audit())
}

#[test]
fn one_world_and_no_simulations_is_the_network() {
    on_big_stack(|| {
        for seed in 0..6 {
            let Some(position) = searched_position(seed, |_, step| step > 6 + seed as usize * 9) else { continue };
            let mut root_logits: Vec<f32> = Vec::new();
            let mut first = true;
            let mut eval = |r: &Request| {
                let e = hash_net(r);
                if first {
                    root_logits.clone_from(&e.logits);
                    first = false;
                }
                e
            };
            let settings = SearchSettings { sims: 0, worlds: 1, threads: 1, ..SearchSettings::default() };
            let (result, _) = run_search(&position, settings, 7, &mut eval);
            let best = root_logits.iter().enumerate().fold(0, |b, (i, x)| if *x > root_logits[b] { i } else { b });
            assert_eq!(result.pick, best, "seed {seed}: the network's favourite, in {root_logits:?}");
            assert_eq!(result.visits.iter().sum::<u64>(), 0);
            assert_eq!(result.worlds, 1);
            assert!(!result.stats.root_mismatch);
        }
    });
}

#[test]
fn a_fixed_count_repeats_whatever_the_threads() {
    on_big_stack(|| {
        let debug = common::debug_limit(1).is_some();
        let (sims, worlds) = if debug { (12, 3) } else { (96, 8) };
        for seed in 0..3 {
            let Some(position) = searched_position(seed + 40, |_, step| step > 25) else { continue };
            let settings = |threads| SearchSettings { sims, worlds, threads, ..SearchSettings::default() };
            let (a, _) = run_search(&position, settings(1), 3, &mut hash_net);
            let (b, _) = run_search(&position, settings(4), 3, &mut hash_net);
            let (c, _) = run_search(&position, settings(4), 3, &mut hash_net);
            for other in [&b, &c] {
                assert_eq!(a.world_visits, other.world_visits);
                assert_eq!(a.pick, other.pick);
                assert_eq!(a.policy, other.policy);
                assert_eq!(a.q, other.q);
                assert_eq!(a.stats.nodes, other.stats.nodes);
            }
            // The whole budget, split over the worlds.
            assert_eq!(a.stats.sims as usize, sims, "{:?}", a.stats);
            assert_eq!(a.visits.iter().sum::<u64>() as usize, sims);
            assert_eq!(a.stats.errors, 0, "{:?}", a.stats.first_error);
            // The root was asked about once, not once per world.
            assert!(a.stats.cache_hits >= worlds as u64, "{:?}", a.stats);
        }
    });
}

#[test]
fn batches_cover_several_decisions_and_repeat() {
    on_big_stack(|| {
        let positions: Vec<_> = (0..4).filter_map(|seed| searched_position(seed + 70, |_, step| step > 15)).collect();
        assert!(positions.len() >= 2);
        let settings = SearchSettings { sims: 8, worlds: 2, threads: 3, ..SearchSettings::default() };
        let together: Vec<SearchResult> = {
            let inputs = positions.iter().enumerate().map(|(i, p)| SearchInput { state: p.0.clone(), me: p.1, moves: p.3.clone(), memory: p.2.clone(), seed: 100 + i as i64 }).collect();
            let mut job = SearchJob::new(settings.clone(), inputs);
            job.run_with(&mut hash_net, &mut no_heads)
        };
        for (i, position) in positions.iter().enumerate() {
            let (alone, _) = run_search(position, settings.clone(), 100 + i as i64, &mut hash_net);
            assert_eq!(together[i].world_visits, alone.world_visits, "game {i}");
            assert_eq!(together[i].pick, alone.pick, "game {i}");
        }
    });
}

#[test]
fn the_search_looks_no_further_than_the_end_of_their_next_turn() {
    on_big_stack(|| {
        let debug = common::debug_limit(1).is_some();
        let sims = if debug { 30 } else { 400 };
        let position = searched_position(90, |s, step| step > 10 && s.chain.is_empty() && s.showdown.is_none() && s.pending.is_none()).expect("a position");
        let settings = SearchSettings { sims, worlds: 1, threads: 1, surprise: 0.0, ..SearchSettings::default() };
        let (result, (_, _, past)) = run_search(&position, settings, 3, &mut |r| Eval { logits: (0..r.moves).map(|_| 0.0).collect(), value: 0.0 });
        assert_eq!(past, 0, "a node on or past the horizon was searched: {:?}", result.stats);
        assert_eq!(result.stats.errors, 0, "{:?}", result.stats.first_error);
    });
}

/// Whichever verbs a card's play is, as read from a request.
fn card_play_rows(obs: &OwnedObs) -> Vec<bool> {
    (0..obs.present(T_ACTION))
        .map(|i| {
            let verb = obs.cell(T_ACTION, i, action::verb);
            verb == rb_sim::obs::verb_index(MoveKind::Play) || verb == rb_sim::obs::verb_index(MoveKind::Spell)
        })
        .collect()
}

/// **The leak rule.** The opponent shows a card from a hidden place that the network gave
/// under the threshold: nothing below it is searched, for either seat. Over the threshold,
/// the search goes on past it. A public move at any probability goes on.
#[test]
fn a_surprising_card_ends_the_opponents_side() {
    on_big_stack(|| {
        let debug = common::debug_limit(1).is_some();
        let sims = if debug { 60 } else { 300 };
        let mut position = None;
        // On the opponent's turn soon, with cards to play: searching my end of turn.
        for seed in 200..260 {
            position = searched_position(seed, |s, step| step > 20 && s.chain.is_empty() && s.showdown.is_none() && s.pending.is_none() && s.players.values().all(|p| p.hand.len() >= 2 && p.runes.len() >= 2));
            if position.is_some() {
                break;
            }
        }
        let position = position.expect("a position with cards in hand");
        // The seat searching ends its turn at once; the other is as the test wants.
        let me_first = position.0.turn_order[0] == position.1;
        let shaped = |r: &Request, theirs: &dyn Fn(&[bool]) -> Vec<f32>| {
            let deciding_is_me = (r.obs.cell(rb_sim::obs::T_PLAYER, 0, rb_sim::obs::player::is_first) == 1) == me_first;
            let logits = if deciding_is_me {
                (0..r.moves)
                    .map(|i| {
                        let verb = r.obs.cell(T_ACTION, i, action::verb);
                        if verb == rb_sim::obs::verb_index(MoveKind::EndTurn) || verb == rb_sim::obs::verb_index(MoveKind::Pass) || verb == rb_sim::obs::verb_index(MoveKind::Focus) {
                            8.0
                        } else {
                            0.0
                        }
                    })
                    .collect()
            } else {
                theirs(&card_play_rows(&r.obs))
            };
            Eval { logits, value: 0.0 }
        };
        let flat = |plays: &[bool]| vec![0.0; plays.len()];
        let run = |surprise: f64, eval: &mut dyn FnMut(&Request) -> Eval| run_search(&position, SearchSettings { sims, worlds: 2, threads: 2, surprise, table: 0, ..SearchSettings::default() }, 5, eval);

        // Flat priors on their side: a card is under 65% whenever there is another move.
        let (cut, (leaf_only, searched, _)) = run(0.65, &mut |r| shaped(r, &flat));
        assert!(cut.stats.cuts > 0, "no card was cut off in {sims} simulations: {:?}", cut.stats);
        assert!(leaf_only >= cut.stats.cuts);
        assert_eq!(searched, 0, "something below a cut or the horizon was searched: {:?}", cut.stats);

        // Off, no cuts.
        let (off, _) = run(0.0, &mut |r| shaped(r, &flat));
        assert_eq!(off.stats.cuts, 0, "{:?}", off.stats);

        // The network sure of the first card it can play: no surprise, and it is played.
        let sure_of_first = |plays: &[bool]| {
            let first = plays.iter().position(|&p| p);
            (0..plays.len()).map(|i| if Some(i) == first { 12.0 } else { 0.0 }).collect::<Vec<f32>>()
        };
        let (sure, _) = run(0.65, &mut |r| shaped(r, &sure_of_first));
        assert!(sure.stats.cuts < cut.stats.cuts, "sure of its plays: {} cuts, flat: {}", sure.stats.cuts, cut.stats.cuts);

        // With a threshold of 1, everything showing a card is cut: no fewer than at 0.65.
        let (all, _) = run(1.0, &mut |r| shaped(r, &flat));
        assert!(all.stats.cuts >= cut.stats.cuts, "{} against {}", all.stats.cuts, cut.stats.cuts);
    });
}

/// A chain's response is a simultaneous moment: a table of at most `table` rows.
#[test]
fn a_chain_gets_a_payoff_table() {
    on_big_stack(|| {
        let debug = common::debug_limit(1).is_some();
        let sims = if debug { 24 } else { 120 };
        let mut found = 0;
        for seed in 300..420 {
            let Some(position) = searched_position(seed, |s, _| !s.chain.is_empty() && s.pending.is_none()) else { continue };
            let settings = SearchSettings { sims, worlds: 2, threads: 2, table: 2, ..SearchSettings::default() };
            let (result, _) = run_search(&position, settings, 9, &mut hash_net);
            assert!(result.table_root, "a chain's response should be a table");
            let used = result.visits.iter().filter(|&&v| v > 0).count();
            assert!(used <= 2, "visits on {used} options with a table of 2: {:?}", result.visits);
            let total: f64 = result.policy.iter().sum();
            assert!((total - 1.0).abs() < 1e-9, "{:?}", result.policy);
            assert!(result.policy[result.pick] > 0.0);
            let off = SearchSettings { sims, worlds: 2, threads: 2, table: 0, ..SearchSettings::default() };
            let (plain, _) = run_search(&position, off, 9, &mut hash_net);
            assert!(!plain.table_root);
            found += 1;
            if found >= 3 {
                break;
            }
        }
        assert!(found > 0, "no chain with a choice in these games");
    });
}

#[test]
fn a_time_cap_stops_a_search() {
    on_big_stack(|| {
        let position = searched_position(44, |_, step| step > 20).expect("a position");
        let settings = SearchSettings { sims: 100_000_000, worlds: 2, threads: 2, ms: 300.0, ..SearchSettings::default() };
        let started = std::time::Instant::now();
        let (result, _) = run_search(&position, settings, 1, &mut hash_net);
        assert!(result.visits.iter().sum::<u64>() < 100_000_000);
        assert!(started.elapsed().as_secs() < 240, "took {:?}", started.elapsed());
        assert!(result.policy.iter().sum::<f64>() > 0.99);
    });
}

#[test]
fn after_state_tables_reach_every_request() {
    on_big_stack(|| {
        let debug = common::debug_limit(1).is_some();
        let position = searched_position(5150, |_, moves| moves > 3).expect("a position with a choice");
        let settings = SearchSettings { sims: if debug { 8 } else { 64 }, worlds: 4, after: true, threads: 1, ..SearchSettings::default() };
        let mut asked = 0usize;
        let (result, _) = run_search(&position, settings, 3, &mut |request| {
            asked += 1;
            if request.moves > 0 {
                assert!(request.obs.present(T_AFTER) > 0, "a request with moves and no after-state rows");
            }
            hash_net(request)
        });
        assert!(asked > 0);
        assert!(!result.stats.root_mismatch, "a world's root reads differently with after-state");
        assert_eq!(result.stats.errors, 0);
    });
}

#[test]
fn one_legal_move_needs_no_search() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let game = Game::deal(pool, pool.proper_deck("yi").unwrap(), pool.proper_deck("vex").unwrap(), 1, [None, None]).unwrap();
        let d = game.decision.as_ref().unwrap();
        let input = SearchInput { state: game.state.clone(), me: d.actor, moves: d.moves[..1].to_vec(), memory: ObsMemory::new(ObsCards::standard(), &game.state), seed: 1 };
        let mut job = SearchJob::new(SearchSettings::default(), vec![input]);
        let mut asked = 0;
        let result = job.run_with(
            &mut |r| {
                asked += 1;
                hash_net(r)
            },
            &mut no_heads,
        );
        assert_eq!(result[0].pick, 0);
        assert_eq!(asked, 0);
    });
}

#[test]
fn a_card_seen_and_shuffled_back_stays_in_the_list() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let table = ObsCards::standard();
        let state = Game::deal(pool, pool.proper_deck("yi").unwrap(), pool.proper_deck("vex").unwrap(), 21, [None, None]).unwrap().state;
        // Their top card is shown, by the event a reveal reports.
        let id = state.players["p2"].main_deck[0];
        let mut memory = ObsMemory::new(table, &state);
        memory.record(table, &state, &[rb_data::GameEvent::CardRevealed { player_id: PlayerId::P2, card_id: id }], &state);
        let sk = skeleton(&state, PlayerId::P1, &memory);
        assert_eq!(sk.forced, vec![id]);
        for w in 0..5 {
            let world = sample_world(&sk, w, None);
            let p = &world.state.players["p2"];
            assert!(p.hand.contains(&id) || p.main_deck.contains(&id), "world {w}: the card it saw is gone");
            assert!(world.state.cards.contains_key(id.as_str()));
        }
        // Not necessarily on top, since the seat does not know where it went.
        assert!((0..20).any(|w| sample_world(&sk, w, None).state.players["p2"].main_deck.first() != Some(&id)));
        assert_eq!(state.cards[id.as_str()].r#type == CardType::Rune, false);
    });
}
