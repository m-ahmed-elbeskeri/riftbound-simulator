//! **No hidden information reaches the observation** (plan/PLAN.md B3, B6). On real
//! game states, change only what the acting seat cannot see and require the same
//! bytes, action tokens included. Change something public and require a difference.
//!
//! Two ways of changing what is hidden:
//!
//! - **On the state**: swap, rename or reorder in the state alone. The legal moves
//!   are generated again from the changed state, so a move list that reads hidden
//!   cards shows up here.
//! - **Through the whole game** (the twin): exchange two cards' places in every
//!   state and event since the deal. These are the games two seats could not tell
//!   apart, which also catches a leak through the event memory: paying for a Hide
//!   names the card, and the events of the real game have to be read back.
//!
//! Debug builds play a few short games; an optimized profile or `RB_SIM_ALL=1` plays more.

mod common;

use rb_core::Rng;
use rb_data::{CardType, DecisionPrompt, GameEvent, GameState, Keyword, PlayerId, Str};
use rb_engine::state::player_key;
use rb_sim::deck_pool::{self, Split};
use rb_sim::obs::{encode, ObsCards, ObsMemory, OwnedObs, TABLES};
use rb_sim::{decision_at, on_big_stack, Agent, DeckSpec, Game, MoveKind, Pool, RandomAgent};
use serde_json::Value;

fn other(p: PlayerId) -> PlayerId {
    if p == PlayerId::P1 {
        PlayerId::P2
    } else {
        PlayerId::P1
    }
}

/// The observation of a state, moves generated from that state.
fn observe(state: &GameState, me: PlayerId, memory: &ObsMemory) -> (OwnedObs, usize) {
    let decision = decision_at(state).expect("a decision");
    assert_eq!(decision.actor, me, "who decides must not depend on hidden cards");
    let mut out = OwnedObs::default();
    encode(ObsCards::standard(), state, me, &decision.moves, memory, None, &mut out.view());
    (out, decision.moves.len())
}

/// Where two observations differ, for a failure message.
fn first_difference(a: &OwnedObs, b: &OwnedObs) -> Option<String> {
    for (t, table) in TABLES.iter().enumerate() {
        if a.masks[t] != b.masks[t] {
            let at = a.masks[t].iter().zip(&b.masks[t]).position(|(x, y)| x != y).unwrap();
            return Some(format!("{} mask row {at}: {} against {}", table.name, a.masks[t][at], b.masks[t][at]));
        }
        if a.tables[t] != b.tables[t] {
            let at = a.tables[t].iter().zip(&b.tables[t]).position(|(x, y)| x != y).unwrap();
            let width = table.columns.len();
            return Some(format!("{} row {} column {}: {} against {}", table.name, at / width, table.columns[at % width], a.tables[t][at], b.tables[t][at]));
        }
    }
    if a.ability_effect != b.ability_effect {
        return Some("ability_effect".to_owned());
    }
    if a.gained_effect != b.gained_effect {
        return Some("gained_effect".to_owned());
    }
    None
}

fn assert_same(what: &str, base: &OwnedObs, changed: &OwnedObs, at: &str) {
    if let Some(difference) = first_difference(base, changed) {
        panic!("hidden information reached the observation: {what}, {at}: {difference}");
    }
    assert_eq!(base.bytes(), changed.bytes(), "{what}, {at}");
}

fn assert_differs(what: &str, base: &OwnedObs, changed: &OwnedObs, at: &str) {
    assert_ne!(base.bytes(), changed.bytes(), "a public change left the observation alone: {what}, {at}");
}

/// Which card ids this seat has a right to know about, whatever zone they are in.
fn shown_to(state: &GameState, me: PlayerId, memory: &ObsMemory) -> Vec<Str> {
    let mut shown: Vec<Str> = state.revealed.iter().copied().collect();
    shown.extend(memory.known_in_hand(other(me)).iter().copied());
    if let Some(pending) = state.pending.as_ref().filter(|p| p.player == me) {
        shown.extend(prompt_legal(&pending.prompt));
    }
    shown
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
    let pool = Pool::standard();
    let mut card = pool.cards().iter().find(|c| c.r#type == CardType::Unit && c.name != name).expect("the pool has units").clone();
    card.id = id.into();
    card
}

/// Everything the first kind of test does to one state.
#[derive(Default, Debug)]
struct Coverage {
    states: usize,
    opp_hand_swaps: usize,
    opp_hand_renames: usize,
    facedown_swaps: usize,
    facedown_renames: usize,
    deck_reversals: usize,
    chosen_legends: usize,
    public_changes: usize,
    twin_hand: usize,
    twin_facedown: usize,
    twin_own_deck: usize,
    twin_opp_deck: usize,
    twin_rune_deck: usize,
    events_hidden: usize,
}

fn check_state(state: &GameState, me: PlayerId, memory: &ObsMemory, cover: &mut Coverage, at: &str) {
    let opp = other(me);
    let (base, n_moves) = observe(state, me, memory);
    cover.states += 1;
    let (my_key, opp_key) = (player_key(&me), player_key(&opp));
    let shown = shown_to(state, me, memory);

    // Both deck orders.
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
    let (changed, moves) = observe(&s, me, memory);
    assert_eq!(moves, n_moves, "{at}: the deck's order changed how many moves there are");
    assert_same("both decks' order", &base, &changed, at);
    cover.deck_reversals += 1;

    // The opponent's hand contents: a card out of their hand for one out of their deck.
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
            let (changed, _) = observe(&s, me, memory);
            assert_same("the opponent's hand for a card of their deck", &base, &changed, at);
            cover.opp_hand_swaps += 1;
        }
        // The same card ids, being other cards entirely.
        let mut s = state.clone();
        for id in &unseen {
            let new_card = another_card(state, id);
            *s.cards.get_mut(id.as_str()).unwrap() = new_card.into();
        }
        let (changed, _) = observe(&s, me, memory);
        assert_same("the opponent's hand being other cards", &base, &changed, at);
        cover.opp_hand_renames += 1;
    }

    // Facedown identities.
    let down: Vec<(Str, Str)> = state.facedown.iter().filter(|(_, f)| f.controller == opp).map(|(bf, f)| (*bf, f.card_id)).collect();
    let can_look = state.modifiers.iter().any(|m| m.target_id == my_key && matches!(m.modification, rb_data::Modification::SeeFacedown { .. }));
    if !can_look {
        for (bf, x) in down {
            if let Some(y) = deck.iter().copied().find(|y| name_of(state, y) != name_of(state, &x) && !shown.contains(y)) {
                let mut s = state.clone();
                s.facedown.get_mut(bf.as_str()).unwrap().card_id = y;
                let p = s.players.get_mut(opp_key).unwrap();
                let mut new_deck = p.main_deck.to_vec();
                let j = new_deck.iter().position(|v| *v == y).unwrap();
                new_deck[j] = x;
                p.main_deck = new_deck.into();
                let (changed, _) = observe(&s, me, memory);
                assert_same("the opponent's facedown card for a card of their deck", &base, &changed, at);
                cover.facedown_swaps += 1;
            }
            let mut s = state.clone();
            let new_card = another_card(state, &x);
            *s.cards.get_mut(x.as_str()).unwrap() = new_card.into();
            let (changed, _) = observe(&s, me, memory);
            assert_same("the opponent's facedown card being another card", &base, &changed, at);
            cover.facedown_renames += 1;
        }
    }

    // Neeko's chosen legends are private until added.
    if state.players[opp_key].chosen_legends.is_some() {
        let mut s = state.clone();
        s.players.get_mut(opp_key).unwrap().chosen_legends = Some(Vec::new());
        let (changed, _) = observe(&s, me, memory);
        assert_same("the opponent's chosen legends", &base, &changed, at);
        cover.chosen_legends += 1;
    }

    // Now public changes: each must show.
    let mut s = state.clone();
    s.players.get_mut(opp_key).unwrap().points += 1;
    if s.players[opp_key].points < rb_engine::scoring::victory_score(state) {
        let (changed, _) = observe(&s, me, memory);
        assert_differs("the opponent's points", &base, &changed, at);
        cover.public_changes += 1;
    }
    // How many cards they hold is public, though not which.
    if let Some(y) = deck.first().copied() {
        let mut s = state.clone();
        let p = s.players.get_mut(opp_key).unwrap();
        let mut new_deck = p.main_deck.to_vec();
        new_deck.remove(0);
        p.main_deck = new_deck.into();
        let mut new_hand = p.hand.to_vec();
        new_hand.push(y);
        p.hand = new_hand.into();
        let (changed, _) = observe(&s, me, memory);
        assert_differs("how many cards the opponent holds", &base, &changed, at);
        // Their trash is public, and so is a card in it.
        let mut s = state.clone();
        let p = s.players.get_mut(opp_key).unwrap();
        let mut new_deck = p.main_deck.to_vec();
        new_deck.remove(0);
        p.main_deck = new_deck.into();
        let mut new_trash = p.trash.to_vec();
        new_trash.push(y);
        p.trash = new_trash.into();
        let (changed, _) = observe(&s, me, memory);
        assert_differs("a card in the opponent's trash", &base, &changed, at);
        cover.public_changes += 2;
    }
    // My own hand is mine to see.
    let my_hand = state.players[my_key].hand.to_vec();
    let my_deck = state.players[my_key].main_deck.to_vec();
    if let (Some(x), true) = (my_hand.first().copied(), state.pending.is_none()) {
        if let Some(y) = my_deck.iter().copied().find(|y| name_of(state, y) != name_of(state, &x)) {
            let mut s = state.clone();
            let p = s.players.get_mut(my_key).unwrap();
            let mut new_hand = p.hand.to_vec();
            let mut new_deck = p.main_deck.to_vec();
            let j = new_deck.iter().position(|v| *v == y).unwrap();
            std::mem::swap(&mut new_hand[0], &mut new_deck[j]);
            p.hand = new_hand.into();
            p.main_deck = new_deck.into();
            let (changed, _) = observe(&s, me, memory);
            assert_differs("my own hand", &base, &changed, at);
            cover.public_changes += 1;
        }
    }
    // A unit on the board, either side.
    if let Some(id) = state.permanents.keys().next().copied() {
        let mut s = state.clone();
        s.permanents.get_mut(id.as_str()).unwrap().exhausted ^= true;
        if decision_at(&s).is_some_and(|d| d.actor == me) {
            let (changed, _) = observe(&s, me, memory);
            assert_differs("a permanent's exhausted state", &base, &changed, at);
            cover.public_changes += 1;
        }
    }
}

/// One game, written down so that it can be told again with cards exchanged.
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

/// Everything this seat has been able to read, up to this point of the game.
fn ever_shown(history: &History, me: PlayerId) -> Vec<Str> {
    let mut seen: Vec<Str> = Vec::new();
    let mut note = |id: &Str| {
        if !seen.contains(id) {
            seen.push(*id);
        }
    };
    for state in &history.states {
        state.permanents.keys().for_each(&mut note);
        state.revealed.iter().for_each(&mut note);
        for p in state.players.values() {
            p.trash.iter().for_each(&mut note);
            p.banished.iter().for_each(&mut note);
            p.runes.iter().for_each(&mut note);
            p.champion.iter().for_each(&mut note);
            p.legend.iter().for_each(&mut note);
        }
        for item in state.chain.iter() {
            match item {
                rb_data::ChainItem::Spell { card_id, .. } => note(card_id),
                rb_data::ChainItem::Trigger { source_id, .. } => note(source_id),
            }
        }
        if let Some(pending) = state.pending.as_ref().filter(|p| p.player == me) {
            prompt_legal(&pending.prompt).iter().for_each(&mut note);
        }
    }
    for events in &history.events {
        for event in events {
            match event {
                GameEvent::CardRevealed { card_id, .. } => note(card_id),
                GameEvent::ShowedOff { shown_id, .. } => note(shown_id),
                GameEvent::CardsSeen { player_id, card_ids } if *player_id == me => card_ids.iter().for_each(&mut note),
                _ => {}
            }
        }
    }
    seen
}

/// `state` as it would be had `x` and `y` been exchanged from the deal on.
fn check_twin(history: &History, me: PlayerId, x: Str, y: Str, what: &str, at: &str) {
    let table = ObsCards::standard();
    let last = history.states.last().unwrap();
    let mut memory = ObsMemory::new(table, &history.states[0]);
    for (i, events) in history.events.iter().enumerate() {
        memory.record(table, &history.states[i], events, &history.states[i + 1]);
    }
    let (base, _) = observe(last, me, &memory);

    let states: Vec<GameState> = history.states.iter().map(|s| swapped_state(s, &x, &y)).collect();
    let mut twin = ObsMemory::new(table, &states[0]);
    for (i, events) in history.events.iter().enumerate() {
        let told: Vec<GameEvent> = events.iter().map(|e| swapped_event(e, &x, &y)).collect();
        twin.record(table, &states[i], &told, &states[i + 1]);
    }
    let (changed, _) = observe(states.last().unwrap(), me, &twin);
    assert_same(what, &base, &changed, &format!("{at}, {x} with {y}"));
}

fn check_twins(history: &History, cover: &mut Coverage, at: &str) {
    let state = history.states.last().unwrap();
    let Some(decision) = decision_at(state) else { return };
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
            check_twin(history, me, *x, *y, "the opponent's hand, through the whole game", at);
            cover.twin_hand += 1;
        }
    }
    for f in state.facedown.values().filter(|f| f.controller == opp) {
        if shown.contains(&f.card_id) {
            continue;
        }
        if let Some(y) = opp_deck.iter().find(|y| name_of(state, y) != name_of(state, &f.card_id)) {
            check_twin(history, me, f.card_id, *y, "the opponent's facedown card, through the whole game", at);
            cover.twin_facedown += 1;
        }
    }
    let differing_pair = |deck: &[Str]| -> Option<(Str, Str)> {
        let x = *deck.first()?;
        let y = *deck.iter().find(|y| name_of(state, y) != name_of(state, &x))?;
        Some((x, y))
    };
    if let Some((x, y)) = differing_pair(&opp_deck) {
        check_twin(history, me, x, y, "the opponent's deck order, through the whole game", at);
        cover.twin_opp_deck += 1;
    }
    let my_deck: Vec<Str> = my_seat.main_deck.iter().filter(hidden_from_me).filter(|id| !ever_in_my_hand(id)).copied().collect();
    if let Some((x, y)) = differing_pair(&my_deck) {
        check_twin(history, me, x, y, "my own deck's order, through the whole game", at);
        cover.twin_own_deck += 1;
    }
    let rune_of = |id: &Str| state.cards[id.as_str()].domain;
    for seat in [my_seat, opp_seat] {
        let deck: Vec<Str> = seat.rune_deck.iter().copied().collect();
        if let Some(x) = deck.first() {
            if let Some(y) = deck.iter().find(|y| rune_of(y) != rune_of(x)) {
                check_twin(history, me, *x, *y, "a rune deck's order, through the whole game", at);
                cover.twin_rune_deck += 1;
            }
        }
    }
}

fn has_hidden_cards(pool: &Pool, deck: &DeckSpec) -> usize {
    deck.main.iter().filter(|(id, _)| pool.card(id).keywords.contains(&Keyword::Hidden)).map(|(_, n)| *n as usize).sum()
}

fn play_and_check(a: &DeckSpec, b: &DeckSpec, seed: i64, steps: usize, every: usize, twins_at: &[usize], cover: &mut Coverage) {
    let table = ObsCards::standard();
    let pool = Pool::standard();
    let mut game = Game::deal(pool, a, b, seed, [None, None]).expect("the deal");
    let mut memory = ObsMemory::new(table, &game.state);
    let mut rng = Game::agent_rng(seed);
    let mut chooser = Rng::new(seed ^ 0x5eed);
    let mut history = History { states: vec![game.state.clone()], events: Vec::new() };
    let mut step = 0usize;
    let mut twinned_facedown = false;
    while let Some(decision) = game.decision.as_ref() {
        if step >= steps {
            break;
        }
        let me = decision.actor;
        let at = format!("{} vs {}, seed {seed}, step {step}", a.name, b.name);
        if step % every == 0 {
            check_state(&game.state, me, &memory, cover, &at);
        }
        let facedown_now = game.state.facedown.values().any(|f| f.controller != me);
        if twins_at.contains(&step) || (facedown_now && !twinned_facedown) {
            check_twins(&history, cover, &at);
            twinned_facedown |= facedown_now;
        }
        if memory.events().any(|e| e.card_private != 0) {
            cover.events_hidden += 1;
        }
        // Mostly the random agent, but hide when there is a chance to, so that
        // facedown cards turn up in the games this looks at.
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
fn nothing_hidden_reaches_the_observation() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let decks = deck_pool::specs(Split::Train).unwrap();
        let mut with_hidden: Vec<&DeckSpec> = decks.iter().filter(|d| has_hidden_cards(pool, d) >= 3).collect();
        with_hidden.sort_by_key(|d| std::cmp::Reverse(has_hidden_cards(pool, d)));
        assert!(with_hidden.len() >= 2, "no decks in the pool with [Hidden] cards to test on");
        let debug = common::debug_limit(1).is_some();
        let (games, steps, every, twins): (usize, usize, usize, &[usize]) = if debug { (2, 90, 6, &[50, 89]) } else { (24, 400, 2, &[40, 120, 250, 399]) };
        let mut cover = Coverage::default();
        for game in 0..games {
            let a = with_hidden[game % with_hidden.len()];
            let b = if game % 2 == 0 { with_hidden[(game + 1) % with_hidden.len()] } else { &decks[game * 7 % decks.len()] };
            play_and_check(a, b, 1000 + game as i64, steps, every, twins, &mut cover);
        }
        println!("{cover:#?}");
        assert!(cover.states > 0 && cover.deck_reversals > 0 && cover.opp_hand_swaps > 0 && cover.opp_hand_renames > 0, "{cover:?}");
        assert!(cover.facedown_swaps > 0 && cover.facedown_renames > 0, "no facedown card turned up in these games: {cover:?}");
        assert!(cover.public_changes > 0 && cover.twin_hand > 0 && cover.twin_opp_deck > 0 && cover.twin_own_deck > 0 && cover.twin_rune_deck > 0, "{cover:?}");
        assert!(cover.twin_facedown > 0, "no twin with a facedown card: {cover:?}");
    });
}

/// The private fields random games rarely reach, set by hand on a real deal: a second
/// card in a Facedown Zone (Bushwhack Trap), Neeko's chosen legends, the ids on
/// "drawn this turn". And Scuttle Crab's "you can look": then the facedown card shows.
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
        let (base, _) = observe(&s, PlayerId::P1, &memory);
        assert_eq!(base.present(rb_sim::obs::T_HIDDEN), s.players["p2"].hand.len() + 2, "both facedown cards are rows");

        let mut swapped = s.clone();
        swapped.facedown_extra.as_mut().unwrap().get_mut(bf.as_str()).unwrap()[0].card_id = c;
        assert_same("the second facedown card", &base, &observe(&swapped, PlayerId::P1, &memory).0, "by hand");

        let mut swapped = s.clone();
        swapped.players.get_mut("p2").unwrap().chosen_legends = Some(vec![legends[1]]);
        assert_same("Neeko's chosen legends", &base, &observe(&swapped, PlayerId::P1, &memory).0, "by hand");

        let mut swapped = s.clone();
        swapped.players.get_mut("p2").unwrap().drawn_this_turn = Some(vec![c]);
        assert_same("what they drew this turn", &base, &observe(&swapped, PlayerId::P1, &memory).0, "by hand");

        // Allowed to look, the seat reads the cards: rows move out of the hidden table.
        let mut looking = s.clone();
        let mut modifiers = looking.modifiers.to_vec();
        let look: rb_data::Modifier = serde_json::from_value(serde_json::json!({"id": "look", "targetId": "p1", "modification": {"op": "seeFacedown", "layer": "ability"}, "duration": "thisTurn"})).unwrap();
        modifiers.push(look);
        looking.modifiers = modifiers.into();
        let (seen, _) = observe(&looking, PlayerId::P1, &memory);
        assert_eq!(seen.present(rb_sim::obs::T_HIDDEN), s.players["p2"].hand.len());
        let rows: Vec<i16> = (0..seen.present(rb_sim::obs::T_CARD)).map(|i| seen.cell(rb_sim::obs::T_CARD, i, rb_sim::obs::card::card_idx)).collect();
        assert!(rows.contains(&table.row_of(&s, &a)) && rows.contains(&table.row_of(&s, &b)), "Scuttle Crab's look shows both");
    });
}

/// `eventsFor` in `engine/src/view.ts`: each event that names a card on its way to
/// a private zone reads the same whichever card it was, except to its player.
#[test]
fn private_events_hide_their_card() {
    let table = ObsCards::standard();
    let pool = Pool::standard();
    let yi = pool.proper_deck("yi").unwrap();
    let vex = pool.proper_deck("vex").unwrap();
    let state = Game::deal(pool, yi, vex, 7, [None, None]).unwrap().state;
    let opp_deck = state.players["p2"].main_deck.to_vec();
    let (x, y) = (opp_deck[0], *opp_deck.iter().find(|id| name_of(&state, id) != name_of(&state, &opp_deck[0])).unwrap());
    let bf = state.battlefield_order[0];
    let private_kinds = |id: Str| -> Vec<GameEvent> {
        let p = PlayerId::P2;
        vec![
            GameEvent::CardDrawn { player_id: p, card_id: id },
            GameEvent::CardHidden { player_id: p, card_id: id, battlefield_id: bf },
            GameEvent::CardRecycled { player_id: p, card_id: id },
            GameEvent::CardsSeen { player_id: p, card_ids: vec![id] },
            // In a private zone now (a deck, here), so not to be read off a cost either.
            GameEvent::CostPaid { player_id: p, card_id: id, cost: rb_data::Cost { energy: 0, power: Default::default(), any_power: 1 }, for_ability: None },
            GameEvent::TargetsChosen { player_id: p, targets: vec![id] },
        ]
    };
    for (one, two) in private_kinds(x).iter().zip(private_kinds(y).iter()) {
        let (a, b) = (rb_sim::obs::memory::record_of(table, &state, &state, one, 1).unwrap(), rb_sim::obs::memory::record_of(table, &state, &state, two, 1).unwrap());
        assert_ne!(a.card, b.card, "the rows differ, so what matters is what reads them: {one:?}");
        assert_eq!(a.card_private, 2, "{one:?}");
        assert_eq!(b.card_private, 2, "{two:?}");
    }
}
