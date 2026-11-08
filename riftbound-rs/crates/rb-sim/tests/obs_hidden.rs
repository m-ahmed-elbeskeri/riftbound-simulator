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
//! **The position each move leads to is held to the same bytes** (`rb_sim::obs::after`):
//! every observation here carries the after-state tables, so every swap below covers them.
//! `every_card_played_against_swapped_hidden_cards` plays every card of the pool from hand on one
//! board, and asks the same again on the real state, unblanked: there the swaps have to change the
//! bytes, or these checks are not reaching what they claim to.
//!
//! **Across a Match** (plan B8, the end of this file): what a side reads between games and of the
//! match layer's tables is what the other side has shown in earlier games, and nothing else. Whole
//! Matches are played twice, the other side having registered, brought in or held other cards.
//!
//! Debug builds play a few short games; an optimized profile or `RB_SIM_ALL=1` plays more.

mod common;

use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};

use rb_core::Rng;
use rb_data::{CardType, DecisionPrompt, GameEvent, GameState, Keyword, PlayerId, Str};
use rb_engine::state::player_key;
use rb_sim::bo3::{Asked, Episode, EpisodeKind, Match, Side, SideRow, SideboardOption};
use rb_sim::deck_pool::{self, Split};
use rb_sim::obs::matched::{encode_episode, match_obs};
use rb_sim::obs::{after, after_row, encode_refs, encode_with, r#match, seen, MatchObs, ObsCards, ObsMemory, OwnedObs, TABLES, T_AFTER, T_AFTER_CARD, T_AFTER_NOW, T_SEEN};
use rb_sim::{decision_at, on_big_stack, validate_spec, Agent, DeckSpec, Game, MoveKind, Pool, RandomAgent, MAX_STEPS};
use serde_json::Value;

thread_local! {
    /// The match tables the observations of this thread's checks carry: `games_of_a_match_hide_what_single_games_hide`.
    static MATCHED: RefCell<Option<MatchObs>> = const { RefCell::new(None) };
}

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
    MATCHED.with(|matched| encode_with(ObsCards::standard(), state, me, &decision.moves, memory, matched.borrow().as_ref(), true, &mut out.view()));
    (out, decision.moves.len())
}

/// The observation with each move resolved on the real state: what the rule prevents. A test
/// that sees no difference here under a swap would not see a leak either.
fn observe_unblanked(state: &GameState, me: PlayerId, memory: &ObsMemory) -> OwnedObs {
    let decision = decision_at(state).expect("a decision");
    let mut out = OwnedObs::default();
    let table = ObsCards::standard();
    let refs = encode_refs(table, state, me, &decision.moves, memory, None, &mut out.view());
    after::encode_after_from(table, state, me, &decision.moves, &refs, &mut out.view());
    out
}

/// The after-state tables alone.
fn after_bytes(o: &OwnedObs) -> Vec<u8> {
    let mut bytes = Vec::new();
    for t in [T_AFTER, T_AFTER_NOW, T_AFTER_CARD] {
        bytes.extend(o.tables[t].iter().flat_map(|v| v.to_le_bytes()));
        bytes.extend(&o.masks[t]);
    }
    bytes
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
    /// Moves written in the after-state tables, and those the view refused.
    after_moves: usize,
    after_refused: usize,
    /// Moves that end with an unknown card in hand, and moves whose real resolution reveals a card.
    after_draws: usize,
    after_reveals: usize,
    /// States where a swap changes the arrays once moves resolve on the real state.
    unblanked_deck_differs: usize,
    unblanked_hand_differs: usize,
}

fn count_after(state: &GameState, base: &OwnedObs, me: PlayerId, cover: &mut Coverage) {
    let Some(decision) = decision_at(state) else { return };
    let now = base.cell(T_AFTER_NOW, 0, after_row::hand_unknown);
    for (at, m) in decision.moves.iter().enumerate().take(rb_sim::obs::ACTION_CAP) {
        if base.present(T_AFTER_NOW) == 0 {
            return;
        }
        cover.after_moves += 1;
        if base.cell(T_AFTER, at, after_row::resolved) == 0 {
            cover.after_refused += 1;
            continue;
        }
        if base.cell(T_AFTER, at, after_row::hand_unknown) > now {
            cover.after_draws += 1;
        }
        if m.resolve(state).events.iter().any(|e| matches!(e, GameEvent::CardRevealed { .. })) {
            cover.after_reveals += 1;
        }
    }
    let _ = me;
}

fn check_state(state: &GameState, me: PlayerId, memory: &ObsMemory, cover: &mut Coverage, at: &str) {
    let opp = other(me);
    let (base, n_moves) = observe(state, me, memory);
    cover.states += 1;
    let (my_key, opp_key) = (player_key(&me), player_key(&opp));
    let shown = shown_to(state, me, memory);
    count_after(state, &base, me, cover);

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
    if after_bytes(&observe_unblanked(state, me, memory)) != after_bytes(&observe_unblanked(&s, me, memory)) {
        cover.unblanked_deck_differs += 1;
    }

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
        if after_bytes(&observe_unblanked(state, me, memory)) != after_bytes(&observe_unblanked(&s, me, memory)) {
            cover.unblanked_hand_differs += 1;
        }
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
                rb_data::ChainItem::Trigger { source_id, .. } | rb_data::ChainItem::Ability { source_id, .. } => note(source_id),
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
        assert!(cover.after_moves > 0 && cover.after_refused * 10 < cover.after_moves, "the view refuses too many moves: {cover:?}");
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

/// A real board from the middle of a game, the seat to move at an open state with a facedown card
/// of theirs on it: what every card below is played on.
fn midgame(seed: i64) -> (GameState, ObsMemory, PlayerId) {
    let table = ObsCards::standard();
    let pool = Pool::standard();
    let decks = deck_pool::specs(Split::Train).unwrap();
    let mut with_hidden: Vec<&DeckSpec> = decks.iter().filter(|d| has_hidden_cards(pool, d) >= 3).collect();
    with_hidden.sort_by_key(|d| std::cmp::Reverse(has_hidden_cards(pool, d)));
    let (a, b) = (with_hidden[0], with_hidden[1 % with_hidden.len()]);
    for attempt in 0..64 {
        let seed = seed + attempt;
        let mut game = Game::deal(pool, a, b, seed, [None, None]).expect("the deal");
        let mut memory = ObsMemory::new(table, &game.state);
        let mut rng = Game::agent_rng(seed);
        let mut chooser = Rng::new(seed ^ 0x5eed);
        for _ in 0..600 {
            let Some(decision) = game.decision.as_ref() else { break };
            let me = decision.actor;
            let s = &game.state;
            let units_of = |p: PlayerId| s.permanents.values().filter(|x| rb_engine::layers::is_unit(s, &x.card_id) && rb_engine::layers::controller_of(s, &x.card_id) == p).count();
            let down = s.facedown.values().any(|f| f.controller != me);
            if s.pending.is_none() && s.chain.is_empty() && s.showdown.is_none() && s.turn.player == me && s.turn.phase == rb_data::Phase::Main && units_of(me) >= 2 && units_of(other(me)) >= 2 && down && !s.players[player_key(&other(me))].hand.is_empty() && !s.players[player_key(&me)].hand.is_empty() {
                return (game.state.clone(), memory, me);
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
        }
    }
    panic!("no game reached a board with a facedown card of theirs");
}

const THEIR_DECK: &str = "every card of their deck being another";
/// The seat knows what its own deck holds, so the deck table reads this. Only where a move
/// leads may not: which card comes next is not known.
const MY_DECK: &str = "every card of my deck being another";

/// Every swap of `check_state` that can reach a move's result, on one board.
fn swaps_of(state: &GameState, me: PlayerId, memory: &ObsMemory) -> Vec<(&'static str, GameState)> {
    let (my_key, opp_key) = (player_key(&me), player_key(&other(me)));
    let shown = shown_to(state, me, memory);
    let mut out = Vec::new();
    // Both decks in another order, main and runes.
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
    out.push(("both decks' order", s));
    // Their hand and facedown cards being other cards, and my own next draw another card.
    let mut s = state.clone();
    for id in state.players[opp_key].hand.iter().filter(|id| !shown.contains(id)) {
        *s.cards.get_mut(id.as_str()).unwrap() = another_card(state, id).into();
    }
    out.push(("their hand being other cards", s));
    let mut s = state.clone();
    for f in state.facedown.values().filter(|f| f.controller != me) {
        *s.cards.get_mut(f.card_id.as_str()).unwrap() = another_card(state, &f.card_id).into();
    }
    out.push(("their facedown cards being other cards", s));
    for (what, key) in [(THEIR_DECK, opp_key), (MY_DECK, my_key)] {
        let mut s = state.clone();
        for id in state.players[key].main_deck.iter().filter(|id| !shown.contains(id)) {
            *s.cards.get_mut(id.as_str()).unwrap() = another_card(state, id).into();
        }
        out.push((what, s));
    }
    out
}

/// Every card of the pool, made free and put in the seat's hand on a real board, so its effect
/// resolves under the eye of every swap: a draw, a reveal, a look at a deck, a discard from
/// their hand, a trigger on their facedown card. Played games reach only part of the pool.
#[test]
fn every_card_played_against_swapped_hidden_cards() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let (board, memory, me) = midgame(4100);
        let my_key = player_key(&me);
        let debug = common::debug_limit(1).is_some();
        let step = if debug { 13 } else { 1 };
        let hand = board.players[my_key].hand[0];
        let (mut tried, mut offered, mut moves, mut refused, mut draws) = (0usize, 0usize, 0usize, 0usize, 0usize);
        let mut differ = std::collections::BTreeMap::<&str, usize>::new();
        let mut old_bot = std::collections::BTreeMap::<&str, usize>::new();
        for card in pool.cards().iter().step_by(step) {
            if !matches!(card.r#type, CardType::Unit | CardType::Spell | CardType::Gear) {
                continue;
            }
            tried += 1;
            let mut s = board.clone();
            let mut body = card.clone();
            body.id = hand;
            body.cost = rb_data::Cost { energy: 0, power: Default::default(), any_power: 0 };
            *s.cards.get_mut(hand.as_str()).unwrap() = body.into();
            let Some(decision) = decision_at(&s) else { continue };
            if decision.actor != me {
                continue;
            }
            let base = {
                let mut out = OwnedObs::default();
                encode_with(ObsCards::standard(), &s, me, &decision.moves, &memory, None, true, &mut out.view());
                out
            };
            let played: Vec<usize> = decision.moves.iter().enumerate().filter(|(_, m)| m.card.is_some_and(|c| c == rb_sim::base_id(hand.as_str()) || c == hand)).map(|(i, _)| i).collect();
            offered += usize::from(!played.is_empty());
            let now = base.cell(T_AFTER_NOW, 0, after_row::hand_unknown);
            for at in 0..decision.moves.len().min(rb_sim::obs::ACTION_CAP) {
                moves += 1;
                if base.present(T_AFTER_NOW) == 0 {
                    continue;
                }
                if base.cell(T_AFTER, at, after_row::resolved) == 0 {
                    refused += 1;
                } else if base.cell(T_AFTER, at, after_row::hand_unknown) > now {
                    draws += 1;
                }
            }
            let unblanked = observe_unblanked(&s, me, &memory);
            let rows = rb_sim::policy::move_rows(&s, me, &decision.moves);
            for (what, changed) in swaps_of(&s, me, &memory) {
                let (twin, _) = observe(&changed, me, &memory);
                if what == MY_DECK {
                    assert_eq!(after_bytes(&base), after_bytes(&twin), "hidden information reached the after-state: {what}, {} in hand", card.name);
                } else {
                    assert_same(what, &base, &twin, &format!("{} in hand", card.name));
                }
                if after_bytes(&observe_unblanked(&changed, me, &memory)) != after_bytes(&unblanked) {
                    *differ.entry(what).or_default() += 1;
                }
                if rb_sim::policy::move_rows(&changed, me, &decision_at(&changed).unwrap().moves) != rows {
                    *old_bot.entry(what).or_default() += 1;
                }
            }
        }
        println!("{tried} cards tried, {offered} playable, {moves} moves, {refused} refused by the view, {draws} ending with an unknown card in hand");
        println!("unblanked, the swaps change the arrays: {differ:?}");
        println!("the old bot's rows differ under the swaps: {old_bot:?}");
        assert!(draws > 0, "no card drew");
        assert!(differ.values().sum::<usize>() > 0, "resolving on the real state changed nothing under the swaps: this test does not reach the leak it is for");
    });
}

/// What the old network reads: its rows come from the real next state (`policy.rs`, `move_row`),
/// so a move that draws shows the type and cost of the true top card. **This is a fact about
/// the frozen bot, written down.** The new network must not do it, and the test above says it
/// does not. If this one starts failing, the bot changed.
#[test]
fn the_old_bots_rows_read_the_real_top_card() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let (board, _, me) = midgame(4100);
        let my_key = player_key(&me);
        let hand = board.players[my_key].hand[0];
        let mut found = false;
        for card in pool.cards().iter().filter(|c| c.r#type == CardType::Spell) {
            let text = serde_json::to_string(&card.abilities).unwrap();
            if !text.contains("\"op\":\"draw\"") {
                continue;
            }
            let mut s = board.clone();
            let mut body = card.clone();
            body.id = hand;
            body.cost = rb_data::Cost { energy: 0, power: Default::default(), any_power: 0 };
            *s.cards.get_mut(hand.as_str()).unwrap() = body.into();
            let deck = s.players[my_key].main_deck.to_vec();
            let (Some(unit), Some(spell)) = (deck.iter().copied().find(|id| s.cards[id.as_str()].r#type == CardType::Unit), deck.iter().copied().find(|id| s.cards[id.as_str()].r#type == CardType::Spell)) else { continue };
            let with_top = |top: Str| {
                let mut t = s.clone();
                let mut order: Vec<Str> = deck.iter().copied().filter(|id| *id != top).collect();
                order.insert(0, top);
                t.players.get_mut(my_key).unwrap().main_deck = order.into();
                t
            };
            let (one, two) = (with_top(unit), with_top(spell));
            let (Some(d1), Some(d2)) = (decision_at(&one), decision_at(&two)) else { continue };
            if d1.actor != me || d1.moves.len() != d2.moves.len() {
                continue;
            }
            if rb_sim::policy::move_rows(&one, me, &d1.moves) != rb_sim::policy::move_rows(&two, me, &d2.moves) {
                println!("{}: the old bot's row reads whether the top card is a unit or a spell", card.name);
                found = true;
                break;
            }
        }
        assert!(found, "no card drew in a way the old rows could read");
    });
}

// ---------------------------------------------------------------------------
// Across the games of a Match (plan B8)
// ---------------------------------------------------------------------------

/// How a side answers, by what the options are and never by where they stand, so that a twin
/// with other hidden cards answers the same way. It brings in the first cards it may, up to
/// `swaps` before game 2 and before game 3.
#[derive(Clone, Default)]
struct Script {
    swaps: [usize; 2],
    /// Never brought in.
    no_in: Vec<String>,
    /// Never taken out.
    no_out: Vec<String>,
    /// No move that names one of these, by any copy.
    no_play: Vec<String>,
}

struct Player {
    scripts: [Script; 2],
    picks: [Rng; 2],
    games: [Rng; 2],
    hides: [Rng; 2],
}

fn names_any(m: &rb_sim::Move, ids: &[String]) -> bool {
    !ids.is_empty() && {
        let text = serde_json::to_string(&m.actions).unwrap();
        ids.iter().any(|id| text.contains(id.as_str()))
    }
}

impl Player {
    fn new(seed: i64, scripts: [Script; 2]) -> Player {
        let stream = |salt: i64, side: i64| Rng::new(seed ^ (salt << 8) ^ side);
        Player { scripts, picks: [stream(1, 0), stream(1, 1)], games: [stream(2, 0), stream(2, 1)], hides: [stream(3, 0), stream(3, 1)] }
    }

    /// The answer, or None if a side has nothing it may do but what it was told to leave alone.
    fn answer(&mut self, ep: &Episode) -> Option<usize> {
        let side = ep.asked_side()?.index();
        let script = &self.scripts[side];
        match ep.asked()? {
            Asked::Battlefield { options, .. } => Some(self.picks[side].below(options.len())),
            Asked::Order { .. } => Some(self.picks[side].below(2)),
            Asked::Sideboard { options, .. } => {
                let rows = ep.side_rows();
                if ep.side_into().is_none() {
                    let game = (ep.m.game_number() - 2).min(1);
                    if ep.plan(ep.asked_side()?).swaps.len() >= script.swaps[game] {
                        return Some(0);
                    }
                    return Some(rows.iter().position(|r| matches!(r, SideRow::BringIn(card) if !script.no_in.contains(card))).unwrap_or(0));
                }
                rows.iter().position(|r| matches!(r, SideRow::Flat(at) if matches!(&options[*at], SideboardOption::Exchange { out, champion: None, .. } if !script.no_out.contains(out))))
            }
            Asked::Game => {
                let live = ep.game.as_ref()?;
                let decision = live.decision.as_ref()?;
                let allowed: Vec<usize> = (0..decision.moves.len()).filter(|&i| !names_any(&decision.moves[i], &script.no_play)).collect();
                if allowed.is_empty() {
                    return None;
                }
                if let Some(&hide) = allowed.iter().find(|&&i| decision.moves[i].kind == MoveKind::Hide) {
                    if self.hides[side].next_f64() < 0.6 {
                        return Some(hide);
                    }
                }
                let moves: Vec<_> = allowed.iter().map(|&i| decision.moves[i].clone()).collect();
                Some(allowed[RandomAgent.choose(&live.state, decision.actor, &moves, &mut self.games[side])])
            }
        }
    }

    /// How many options this side's script leaves it: two twins must agree, or they are no longer twins.
    fn options_left(&self, ep: &Episode) -> usize {
        let Some(side) = ep.asked_side() else { return 0 };
        let script = &self.scripts[side.index()];
        ep.game.as_ref().and_then(|g| g.decision.as_ref()).map_or(0, |d| d.moves.iter().filter(|m| !names_any(m, &script.no_play)).count())
    }
}

fn episode_bytes(ep: &Episode, with_after: bool) -> OwnedObs {
    let mut out = OwnedObs::default();
    encode_episode(ObsCards::standard(), ep, with_after, &mut out.view());
    out
}

/// Every card row a side's arrays name in the tables that come from the match layer. In a game the
/// rest is `check_state`'s, so this reads `match`, `sideboard`, `seen`; between games, everything.
fn rows_read(o: &OwnedObs, between: bool) -> Vec<(&'static str, i16)> {
    let mut rows = Vec::new();
    for (t, table) in TABLES.iter().enumerate() {
        if !between && !["match", "sideboard", "seen"].contains(&table.name) {
            continue;
        }
        let width = table.columns.len();
        for at in 0..o.present(t) {
            for (c, name) in table.columns.iter().enumerate() {
                if name.ends_with("_idx") || ["my_bf0", "my_bf1", "my_bf2", "opp_bf0", "opp_bf1", "opp_bf2"].contains(name) {
                    rows.push((table.name, o.tables[t][at * width + c]));
                }
            }
        }
    }
    rows
}

fn row_of_base(id: &str) -> i16 {
    let table = ObsCards::standard();
    Pool::standard().get(id).map_or(0, |c| table.row_of_name(c.name))
}

/// What this side may read of a Match: its own registration, and what the opponent has shown.
fn may_read(m: &Match, side: Side) -> HashSet<i16> {
    let (me, opp) = (side.index(), side.other().index());
    let mut allowed: HashSet<i16> = [0, 1, 2].into_iter().collect();
    let mine = &m.registered[me];
    let mut note = |id: &str| {
        allowed.insert(row_of_base(id));
    };
    mine.main.keys().for_each(|id| note(id));
    mine.sideboard.iter().flatten().for_each(|(id, _)| note(id));
    mine.battlefields.iter().for_each(|id| note(id));
    note(&mine.legend);
    note(&mine.champion);
    note(&m.registered[opp].legend);
    for game in &m.history {
        game.revealed[opp].keys().for_each(|id| note(id));
        note(&game.presented[opp]);
        note(&game.champion[opp]);
    }
    if let Some(picks) = m.revealed_picks() {
        note(picks[opp]);
    }
    allowed
}

#[derive(Default, Debug)]
struct MatchCoverage {
    matches: usize,
    games: usize,
    between: usize,
    in_game: usize,
    seen_rows: usize,
    seen_most: usize,
    /// Cards of their sideboard or list that this test would have caught reaching the seat.
    forbidden_cards: usize,
    swaps: usize,
}

/// Every decision of a whole Match reads only what `may_read` allows, and `seen` is exactly what
/// the earlier games revealed, card by card.
fn check_whole_match(a: &DeckSpec, b: &DeckSpec, seed: i64, swaps: [usize; 2], cover: &mut MatchCoverage) {
    let pool = Pool::standard();
    let script = Script { swaps, ..Script::default() };
    let mut player = Player::new(seed, [script.clone(), script]);
    let mut ep = Episode::new(pool, EpisodeKind::Bo3, a.clone(), b.clone(), seed, MAX_STEPS).unwrap().with_side_steps();
    while !ep.is_over() {
        let side = ep.asked_side().unwrap();
        let between = !matches!(ep.asked(), Some(Asked::Game));
        // A game's own arrays are `check_state`'s, and costly: look at some of them here.
        if between || ep.game.as_ref().is_some_and(|g| g.steps % 7 == 0) {
            let o = episode_bytes(&ep, false);
            let allowed = may_read(&ep.m, side);
            for (table, row) in rows_read(&o, between) {
                assert!(allowed.contains(&row), "side {} reads card row {row} in `{table}`, which the opponent has not shown, seed {seed}, game {}: {}", side.as_str(), ep.m.game_number(), ObsCards::standard().names[row as usize]);
            }
            let opp = side.other().index();
            let theirs = ep.m.registered[opp].main.keys().chain(ep.m.registered[opp].sideboard.iter().flatten().map(|(id, _)| id));
            cover.forbidden_cards += theirs.filter(|id| !allowed.contains(&row_of_base(id))).count();
            // `seen`, exactly: a row per card shown, the latest game it showed in, the most copies.
            let mut want: BTreeMap<i16, (i16, i16)> = BTreeMap::new();
            for game in &ep.m.history {
                for (id, &n) in &game.revealed[opp] {
                    let at = want.entry(row_of_base(id)).or_insert((0, 0));
                    at.0 = game.game as i16;
                    at.1 = at.1.max(n as i16);
                }
            }
            let mut got: BTreeMap<i16, (i16, i16)> = BTreeMap::new();
            for at in 0..o.present(T_SEEN) {
                got.insert(o.cell(T_SEEN, at, seen::card_idx), (o.cell(T_SEEN, at, seen::game_number), o.cell(T_SEEN, at, seen::copies)));
            }
            assert_eq!(got, want, "what side {} has seen, seed {seed}, game {}", side.as_str(), ep.m.game_number());
            cover.seen_rows += got.len();
            cover.seen_most = cover.seen_most.max(got.len());
            if between {
                cover.between += 1;
            } else {
                cover.in_game += 1;
            }
        }
        let pick = player.answer(&ep).unwrap_or(0);
        ep.answer(pool, pick).unwrap();
    }
    cover.matches += 1;
    cover.games += ep.m.history.len();
    cover.swaps += ep.m.history.iter().map(|g| g.swaps[0].len() + g.swaps[1].len()).sum::<usize>();
}

fn pool_pairs(n: usize) -> Vec<(DeckSpec, DeckSpec)> {
    let decks = deck_pool::specs(Split::Train).unwrap();
    (0..n).map(|i| (decks[(i * 11) % decks.len()].clone(), decks[(i * 17 + 3) % decks.len()].clone())).collect()
}

#[test]
fn a_match_reads_only_what_was_shown() {
    on_big_stack(|| {
        let n = if common::debug_limit(1).is_some() { 2 } else { 24 };
        let mut cover = MatchCoverage::default();
        for (i, (a, b)) in pool_pairs(n).iter().enumerate() {
            let swaps = [[0, 0], [1, 2], [3, 3], [10, 10]][i % 4];
            check_whole_match(a, b, 7000 + i as i64, swaps, &mut cover);
        }
        println!("{cover:#?}");
        assert!(cover.games >= 2 * cover.matches && cover.seen_rows > 0 && cover.between > 0 && cover.forbidden_cards > 0, "{cover:?}");
        assert!(cover.seen_most < rb_sim::obs::SEEN_CAP, "the seen table may have cut a row: {cover:?}");
    });
}

/// A card of the pool that may stand where `id` stands in `deck`'s list or its sideboard: `validate_spec`
/// still passes, and it has another name and is in neither already.
fn stand_in(deck: &DeckSpec, id: &str, sideboard: bool) -> Option<(String, DeckSpec)> {
    let pool = Pool::standard();
    let replace = |map: &mut indexmap::IndexMap<String, i64>, with: &str| {
        let rebuilt: indexmap::IndexMap<String, i64> = map.iter().map(|(k, n)| (if k == id { with.to_owned() } else { k.clone() }, *n)).collect();
        *map = rebuilt;
    };
    let name = pool.card(id).name;
    let same_type = pool.card(id).r#type;
    for card in pool.cards().iter().filter(|c| c.name != name && c.r#type == same_type) {
        let with = card.id.as_str();
        if deck.main.contains_key(with) || deck.sideboard.iter().flatten().any(|(k, _)| k == with) {
            continue;
        }
        let mut twin = deck.clone();
        if sideboard {
            replace(twin.sideboard.as_mut().unwrap(), with);
        } else {
            replace(&mut twin.main, with);
        }
        if validate_spec(pool, &twin).is_empty() {
            return Some((with.to_owned(), twin));
        }
    }
    None
}

#[derive(Default, Debug)]
struct TwinRun {
    compared: usize,
    between: usize,
    deepest_game: usize,
    ended: &'static str,
}

/// Has `side` been able to read one of these cards, now or in an earlier game?
fn is_shown(ep: &Episode, side: Side, watch: &[&str]) -> bool {
    if ep.m.history.iter().any(|g| watch.iter().any(|b| g.revealed[side.other().index()].contains_key(*b))) {
        return true;
    }
    let (Some(memory), Some(first)) = (ep.memory.as_ref(), ep.first_side) else { return false };
    let seat = if first == side { PlayerId::P1 } else { PlayerId::P2 };
    memory.seen_by(seat).any(|id| watch.iter().any(|b| id.as_str().contains(b)))
}

/// The same Match twice, the second with `b` being `twin_b`. Both sides answer by `scripts`, and
/// `viewer`'s arrays have to be the same bytes at each of its decisions, across the games, until
/// one of `watch` is shown to it, when it would have every right to know.
fn lock_step(a: &DeckSpec, b: &DeckSpec, twin_b: &DeckSpec, seed: i64, scripts: [Script; 2], viewer: Side, watch: &[&str], with_after: bool) -> TwinRun {
    let pool = Pool::standard();
    let mut one = Episode::new(pool, EpisodeKind::Bo3, a.clone(), b.clone(), seed, MAX_STEPS).unwrap().with_side_steps();
    let mut two = Episode::new(pool, EpisodeKind::Bo3, a.clone(), twin_b.clone(), seed, MAX_STEPS).unwrap().with_side_steps();
    let mut p1 = Player::new(seed, scripts.clone());
    let mut p2 = Player::new(seed, scripts);
    let mut run = TwinRun::default();
    loop {
        run.deepest_game = run.deepest_game.max(one.m.game_number());
        if one.is_over() || two.is_over() {
            run.ended = "the match ended";
            return run;
        }
        if is_shown(&one, viewer, watch) || is_shown(&two, viewer, watch) {
            run.ended = "a watched card was shown";
            return run;
        }
        // The pending prompt goes into the message, so a leak through it names the prompt.
        let pending = |e: &Episode| e.game.as_ref().and_then(|g| g.state.pending.as_ref()).map(|p| format!("{:?}", p.prompt)).unwrap_or_default();
        let at = format!("{} vs {}, seed {seed}, game {} (pending {} / {})", a.name, b.name, one.m.game_number(), pending(&one), pending(&two));
        assert_eq!(one.asked().map(Asked::kind), two.asked().map(Asked::kind), "{at}: the twins are asked different things");
        assert_eq!(one.asked_side(), two.asked_side(), "{at}");
        if one.asked_side() == Some(viewer) {
            assert_same("what they registered and have not shown", &episode_bytes(&one, with_after), &episode_bytes(&two, with_after), &at);
            run.compared += 1;
            run.between += usize::from(!matches!(one.asked(), Some(Asked::Game)));
        } else if p1.options_left(&one) != p2.options_left(&two) {
            // Their hands differ, so their moves may. Then these are no longer twins, and what the
            // viewer has been shown up to here is all this can say.
            run.ended = "their options differ";
            return run;
        }
        let (Some(pick_one), Some(pick_two)) = (p1.answer(&one), p2.answer(&two)) else {
            run.ended = "a side had nothing left it may do";
            return run;
        };
        if one.asked_side() != Some(viewer) {
            // Paying a cost looks at the hand, so the same move can tap other runes. That is them
            // playing differently, in public: not a leak, and the end of these being twins.
            let told = |ep: &Episode, pick: usize| -> Option<String> {
                let moves = &ep.game.as_ref()?.decision.as_ref()?.moves;
                Some(watch.iter().fold(serde_json::to_string(&moves.get(pick)?.actions).unwrap(), |text, id| text.replace(id, "_")))
            };
            if told(&one, pick_one) != told(&two, pick_two) {
                run.ended = "their moves differ";
                return run;
            }
        }
        one.answer(pool, pick_one).unwrap();
        two.answer(pool, pick_two).unwrap();
    }
}

/// What they registered and have not shown, over a whole Match: another card in their sideboard,
/// a card they hold all along being another, a card they bring in and do not play being another.
/// Side a's arrays do not change at any of its decisions in any of the games.
#[test]
fn nothing_unrevealed_of_their_list_reaches_the_seat_across_a_match() {
    on_big_stack(|| {
        let debug = common::debug_limit(1).is_some();
        let n = if debug { 2 } else { 16 };
        let (mut side_runs, mut main_runs, mut brought_runs) = (Vec::new(), Vec::new(), Vec::new());
        for (i, (a, b)) in pool_pairs(n).iter().enumerate() {
            let seed = 7300 + i as i64;
            let side: Vec<String> = b.sideboard.iter().flatten().map(|(id, _)| id.clone()).collect();
            let Some(first) = side.first().cloned() else { continue };
            let mine = Script { swaps: [2, 2], ..Script::default() };
            // Another card in their sideboard, which they never bring in.
            if let Some(unused) = side.iter().find(|id| **id != first) {
                if let Some((with, twin)) = stand_in(b, unused, true) {
                    let theirs = Script { swaps: [1, 1], no_in: vec![unused.clone(), with.clone()], ..Script::default() };
                    side_runs.push(lock_step(a, b, &twin, seed, [mine.clone(), theirs], Side::A, &[unused.as_str(), with.as_str()], !debug));
                }
            }
            // A card of their main deck they never play or take out, being another card.
            let held = b.main.keys().find(|id| **id != b.champion && !side.contains(id)).cloned().unwrap();
            if let Some((with, twin)) = stand_in(b, &held, false) {
                let both = vec![held.clone(), with.clone()];
                let theirs = Script { swaps: [1, 1], no_out: both.clone(), no_play: both, ..Script::default() };
                main_runs.push(lock_step(a, b, &twin, seed + 1000, [mine.clone(), theirs], Side::A, &[held.as_str(), with.as_str()], !debug));
            }
            // A card they bring in and do not play, being another card. Their sideboard's first.
            if let Some((with, twin)) = stand_in(b, &first, true) {
                let both = vec![first.clone(), with.clone()];
                let theirs = Script { swaps: [1, 1], no_play: both, ..Script::default() };
                brought_runs.push(lock_step(a, b, &twin, seed + 2000, [mine.clone(), theirs], Side::A, &[first.as_str(), with.as_str()], !debug));
            }
        }
        let total = |runs: &[TwinRun]| -> (usize, usize, usize, usize) { (runs.len(), runs.iter().map(|r| r.compared).sum(), runs.iter().map(|r| r.between).sum(), runs.iter().filter(|r| r.deepest_game >= 2).count()) };
        println!("their unused sideboard: {side_runs:?}");
        println!("a main deck card they never play: {main_runs:?}");
        println!("a card they brought in: {brought_runs:?}");
        println!("runs, decisions compared, of them between games, runs reaching game 2: sideboard {:?}, main {:?}, brought in {:?}", total(&side_runs), total(&main_runs), total(&brought_runs));
        assert!(total(&side_runs).1 > 0 && total(&side_runs).3 > 0, "no twin of their sideboard reached game 2");
        assert!(total(&main_runs).1 > 0, "no twin of their main deck");
        assert!(total(&brought_runs).1 > 0, "no twin of a card brought in");
    });
}

/// Their plan and their pick, before they are shown. Side a is asked first, so this looks from
/// side b, for whom side a's answers have been given and have to be held back.
#[test]
fn their_plan_and_pick_stay_secret_until_both_are_in() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let debug = common::debug_limit(1).is_some();
        let n = if debug { 2 } else { 10 };
        let (mut battlefields, mut plans, mut reveals) = (0usize, 0usize, 0usize);
        for (i, (a, b)) in pool_pairs(n).iter().enumerate() {
            let seed = 7500 + i as i64;
            let new_episode = || Episode::new(pool, EpisodeKind::Bo3, a.clone(), b.clone(), seed, MAX_STEPS).unwrap().with_side_steps();
            // Side a's battlefield, for side b.
            let (mut one, mut twin) = (new_episode(), new_episode());
            assert_eq!(one.asked_side(), Some(Side::A));
            let options = one.option_count();
            one.answer(pool, 0).unwrap();
            twin.answer(pool, options - 1).unwrap();
            assert_same("side a's battlefield, before both are in", &episode_bytes(&one, false), &episode_bytes(&twin, false), "game 1");
            battlefields += 1;
            one.answer(pool, 0).unwrap();
            twin.answer(pool, 0).unwrap();
            assert!(matches!(one.asked(), Some(Asked::Order { .. })));
            if options > 1 {
                assert_differs("both battlefields, once both are in", &episode_bytes(&one, false), &episode_bytes(&twin, false), "game 1");
                reveals += 1;
            }
            // Side a's plan for game 2. Two runs of one past, up to its sideboard question.
            let to_game_two = || {
                let mut ep = new_episode();
                let mut player = Player::new(seed, [Script::default(), Script::default()]);
                while ep.m.history.is_empty() && !ep.is_over() {
                    let pick = player.answer(&ep).unwrap_or(0);
                    ep.answer(pool, pick).unwrap();
                }
                ep
            };
            let (mut quick, mut swapped) = (to_game_two(), to_game_two());
            if !matches!(quick.asked(), Some(Asked::Sideboard { side: Side::A, .. })) {
                continue;
            }
            quick.answer(pool, 0).unwrap();
            let rows = swapped.side_rows();
            let Some(in_row) = rows.iter().position(|r| matches!(r, SideRow::BringIn(_))) else { continue };
            swapped.answer(pool, in_row).unwrap();
            let Some(Asked::Sideboard { options, .. }) = swapped.asked().cloned() else { unreachable!() };
            let rows = swapped.side_rows();
            let plain = rows.iter().position(|r| matches!(r, SideRow::Flat(at) if matches!(&options[*at], SideboardOption::Exchange { champion: None, .. }))).unwrap();
            swapped.answer(pool, plain).unwrap();
            swapped.answer(pool, 0).unwrap();
            assert_eq!(swapped.plan(Side::A).swaps.len(), 1);
            // Side b's questions, and side a's battlefield on the way, up to the reveal.
            while !matches!(quick.asked(), Some(Asked::Order { .. } | Asked::Game) | None) {
                assert_eq!(quick.asked().map(Asked::kind), swapped.asked().map(Asked::kind));
                if quick.asked_side() == Some(Side::B) {
                    assert_same("side a's sideboard plan", &episode_bytes(&quick, false), &episode_bytes(&swapped, false), "game 2");
                    plans += 1;
                }
                quick.answer(pool, 0).unwrap();
                swapped.answer(pool, 0).unwrap();
            }
        }
        println!("{battlefields} battlefields, {reveals} reveals, {plans} questions after a plan");
        assert!(battlefields > 0 && reveals > 0 && plans > 0);
    });
}

/// What was revealed has to reach the seat, and change the arrays: otherwise the tests above would
/// pass on a network told nothing. The token too.
#[test]
fn what_was_shown_does_reach_the_seat() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let table = ObsCards::standard();
        let (a, b) = &pool_pairs(1)[0];
        let mut ep = Episode::new(pool, EpisodeKind::Bo3, a.clone(), b.clone(), 7700, MAX_STEPS).unwrap().with_side_steps();
        let mut player = Player::new(7700, [Script::default(), Script::default()]);
        while ep.m.history.is_empty() && !ep.is_over() {
            let pick = player.answer(&ep).unwrap_or(0);
            ep.answer(pool, pick).unwrap();
        }
        assert!(!ep.m.history.is_empty(), "a game was won");
        let side = Side::A;
        let base = match_obs(table, &ep.m, side, EpisodeKind::Bo3);
        let token = base.token.unwrap();
        assert_eq!(token[r#match::game_number], 2);
        assert_eq!(i64::from(token[r#match::wins_me]) + i64::from(token[r#match::wins_opp]), 1);
        assert_eq!(token[r#match::opp_bf0], row_of_base(&ep.m.history[0].presented[1]), "the battlefield they showed");
        assert_eq!(token[r#match::opp_bf1], 0, "and not the two they kept");
        assert_eq!(token[r#match::opp_bf_legal] & 1, 0, "R488.5: gone");
        assert_eq!(token[r#match::my_bf_legal].count_ones(), 2, "R488.5: mine too");
        let g1 = &ep.m.history[0];
        assert_eq!(token[r#match::g1_winner], if g1.winner == side { 1 } else { 2 });
        assert_eq!(token[r#match::g1_first], if g1.first == side { 1 } else { 2 });

        // Their showing one more card.
        let mut more = ep.m.clone();
        let unseen = b.main.keys().find(|id| !more.history[0].revealed[1].contains_key(*id)).expect("a card they did not show").clone();
        more.history[0].revealed[1].insert(unseen.clone(), 1);
        let changed = match_obs(table, &more, side, EpisodeKind::Bo3);
        assert_ne!(base.seen, changed.seen, "a revealed card shows");
        assert!(changed.seen.iter().any(|s| s.0 == row_of_base(&unseen)));
        // Which game it was seen in, and how many.
        let mut later = more.clone();
        let mut second = later.history[0].clone();
        second.game = 2;
        second.revealed[1] = [(unseen.clone(), 2)].into_iter().collect();
        later.history.push(second);
        let again = match_obs(table, &later, side, EpisodeKind::Bo3);
        let row = again.seen.iter().find(|s| s.0 == row_of_base(&unseen)).unwrap();
        assert_eq!((row.1, row.2), (2, 2), "the latest game, the most copies");
        // My own plan reads, in the sideboard rows.
        let first = a.sideboard.as_ref().unwrap().keys().next().unwrap();
        let out = a.main.keys().find(|id| **id != a.champion).unwrap();
        let mut planned = ep.m.clone();
        planned.swaps[0] = vec![(first.clone(), out.clone())];
        assert_ne!(base.sideboard, match_obs(table, &planned, side, EpisodeKind::Bo3).sideboard);
    });
}

/// `check_state` and the whole-game twins on games 2 and 3 of real Matches: every hidden thing the
/// single-game tests change, with the match tables filled.
#[test]
fn games_of_a_match_hide_what_single_games_hide() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let table = ObsCards::standard();
        let debug = common::debug_limit(1).is_some();
        let (n, every) = if debug { (2, 40) } else { (10, 6) };
        let mut cover = Coverage::default();
        let mut seen_filled = 0usize;
        for (i, (a, b)) in pool_pairs(n).iter().enumerate() {
            let seed = 7800 + i as i64;
            let mut player = Player::new(seed, [Script { swaps: [2, 3], ..Script::default() }, Script { swaps: [1, 10], ..Script::default() }]);
            let mut ep = Episode::new(pool, EpisodeKind::Bo3, a.clone(), b.clone(), seed, MAX_STEPS).unwrap().with_side_steps();
            let mut history: Option<History> = None;
            while !ep.is_over() {
                if matches!(ep.asked(), Some(Asked::Game)) && ep.m.game_number() >= 2 {
                    let live = ep.game.as_ref().unwrap();
                    let me = live.decision.as_ref().unwrap().actor;
                    let ctx = match_obs(table, &ep.m, ep.asked_side().unwrap(), EpisodeKind::Bo3);
                    seen_filled += usize::from(!ctx.seen.is_empty());
                    let at = format!("{} vs {}, seed {seed}, game {}, step {}", a.name, b.name, ep.m.game_number(), live.steps);
                    MATCHED.with(|m| *m.borrow_mut() = Some(ctx));
                    let memory = ep.memory.as_ref().unwrap();
                    if live.steps % every == 0 {
                        check_state(&live.state, me, memory, &mut cover, &at);
                    }
                    let h = history.get_or_insert_with(|| History { states: vec![live.state.clone()], events: Vec::new() });
                    if h.states.len() == 41 && !debug {
                        check_twins(h, &mut cover, &at);
                    }
                    MATCHED.with(|m| *m.borrow_mut() = None);
                } else {
                    history = None;
                }
                let pick = player.answer(&ep).unwrap_or(0);
                ep.answer(pool, pick).unwrap();
                if let (Some(h), Some(live)) = (history.as_mut(), ep.game.as_ref()) {
                    h.states.push(live.state.clone());
                    h.events.push(live.last_events.clone());
                }
            }
        }
        println!("{cover:#?}, {seen_filled} decisions with seen rows");
        assert!(cover.states > 0 && cover.deck_reversals > 0 && cover.opp_hand_renames > 0 && seen_filled > 0, "{cover:?}");
    });
}
