//! The observation against a known board: known cards in known places give known
//! tokens. There is no TypeScript to compare with, so the expected numbers here
//! come from reading the card data and the board by hand. `tests/obs_hidden.rs`
//! holds the rule that nothing hidden reaches these arrays.

mod common;

use rb_data::{GameEvent, GameState, Location, Phase, PermanentState, PlayerId, RuneState, Str};
use rb_sim::obs::cards::{col, token_depth, token_id, CARD_EFFECT_LEN};
use rb_sim::obs::{self, encode, MatchObs, ObsCards, ObsMemory, OwnedObs, CARD_HIDDEN, REF_BATTLEFIELD, REF_CARD, REF_HIDDEN, REF_NONE, REF_TOTAL, TABLES, T_ABILITY, T_ACTION, T_BATTLEFIELD, T_CARD, T_CHAMPION, T_DECK, T_EVENT, T_GAINED, T_GAME, T_HIDDEN, T_LEGEND, T_MATCH, T_OPP_LEGEND, T_PLAYER, T_SEEN, T_SIDEBOARD};
use rb_sim::{legal_moves, on_big_stack, Agent, Game, MoveKind, Pool, RandomAgent};

fn decode(table: &ObsCards, row: i16) -> Vec<(String, u16)> {
    let start = row as usize * CARD_EFFECT_LEN;
    let tokens = &table.effects[start..start + CARD_EFFECT_LEN];
    tokens.iter().take_while(|t| **t != 0).map(|t| (table.vocab[token_id(*t) as usize].clone(), token_depth(*t))).collect()
}

#[test]
fn the_effect_encoding_reads_a_card() {
    let table = ObsCards::standard();
    let defy = table.row_by_text("Defy");
    let tokens = decode(table, defy);
    let text: Vec<&str> = tokens.iter().map(|(t, _)| t.as_str()).collect();
    // Defy: "[Reaction] Counter a spell that costs no more than [4] and no more than [A]."
    assert_eq!(text, ["<ab>", "kind=activated", "timing=reaction", "effect:", "op=counterSpell", "targetIndex", "#0", "targeting:", "filters:", "type=spellOnChain", "maxEnergy", "#4", "maxPower", "#1"]);
    let depths: Vec<u16> = tokens.iter().map(|(_, d)| *d).collect();
    assert_eq!(depths, [0, 1, 1, 1, 2, 2, 2, 1, 2, 3, 3, 3, 3, 3]);
    assert_eq!(table.stat(defy, col::EFFECT_LEN) as usize, tokens.len());
    assert_eq!(table.stat(defy, col::N_ABILITIES), 1);
    assert_eq!(table.stat(defy, col::ENERGY), 1);
    assert_eq!(table.stat(defy, col::POWER), 1);
    assert_eq!(table.stat(defy, col::POWER_DOMAIN + 1), 1, "one Calm");
    assert_eq!(table.stat(defy, col::TYPE), 2, "spell");
    assert_eq!(table.stat(defy, col::KEYWORD_LO) & 1, 1, "[Reaction]");
    assert_eq!(table.ids[defy as usize], "defy");
    assert_eq!(table.names[defy as usize], "Defy");
}

#[test]
fn the_vocabulary_is_deterministic_and_the_table_covers_the_pool() {
    let file = rb_data::CardsFile::from_json(include_str!("../../../../port/cards.json")).unwrap();
    let one = ObsCards::build(&file);
    let two = ObsCards::standard();
    assert_eq!(one.vocab, two.vocab);
    assert_eq!(one.effects, two.effects);
    assert_eq!(one.stats, two.stats);
    let mut sorted = one.vocab[2..].to_vec();
    sorted.sort();
    assert_eq!(sorted, one.vocab[2..], "sorted, so the same data gives the same ids");
    for card in Pool::standard().cards() {
        assert_ne!(one.row_of_name(card.name), obs::CARD_UNKNOWN, "{} is not in the table", card.name);
    }
    println!("{} cards in the table, vocabulary {}, longest effect {} tokens, {} cut at {CARD_EFFECT_LEN}: {:?}", one.len(), one.vocab.len(), one.longest_effect, one.cards_cut, one.cards_cut_names);
    assert!(one.cards_cut * 20 < one.len(), "too many cards cut: {:?}", one.cards_cut_names);
    // One ability at a time, as the chain and a gained ability read them.
    let mut buffer = vec![0i16; 512];
    let (mut abilities, mut over, mut longest) = (0usize, 0usize, 0usize);
    for card in Pool::standard().cards() {
        for ability in card.abilities.iter() {
            let len = one.encode_ability(ability, &mut buffer);
            abilities += 1;
            longest = longest.max(len);
            over += usize::from(len > obs::ABILITY_EFFECT_LEN);
        }
    }
    println!("{abilities} printed abilities, longest {longest} tokens, {over} over the {} kept for one on the chain", obs::ABILITY_EFFECT_LEN);
    assert!(over * 50 < abilities, "too many abilities cut: {over} of {abilities}");
}

/// A dealt `yi` against `vex`, cleared to an open main phase of p1's fifth turn.
fn open_board() -> GameState {
    let pool = Pool::standard();
    let mut s = rb_sim::deal(pool, pool.proper_deck("yi").unwrap(), pool.proper_deck("vex").unwrap(), 11, [None, None]).unwrap();
    s.pending = None;
    s.tasks = Vec::new().into();
    s.turn.player = PlayerId::P1;
    s.turn.phase = Phase::Main;
    s.turn.number = 5;
    s
}

fn permanent(id: Str, controller: PlayerId, location: Location) -> PermanentState {
    let json = serde_json::json!({"cardId": id.as_str(), "controller": controller, "exhausted": false, "location": location, "damage": 0});
    serde_json::from_value(json).unwrap()
}

fn take_from_deck(s: &mut GameState, seat: &str, base: &str) -> Str {
    let p = s.players.get_mut(seat).unwrap();
    let prefix = format!("{seat}-{base}");
    let id = *p.main_deck.iter().find(|id| id.starts_with(&prefix)).unwrap_or_else(|| panic!("no {base} in {seat}'s deck"));
    let deck: Vec<Str> = p.main_deck.iter().copied().filter(|x| *x != id).collect();
    p.main_deck = deck.into();
    id
}

fn deal_to_hand(s: &mut GameState, seat: &str, base: &str) -> Str {
    let id = take_from_deck(s, seat, base);
    let p = s.players.get_mut(seat).unwrap();
    let mut hand = p.hand.to_vec();
    hand.push(id);
    p.hand = hand.into();
    id
}

fn give_rune(s: &mut GameState, seat: &str, domain: rb_data::Domain) -> Str {
    let want = s.cards.iter().find(|(id, c)| id.starts_with(seat) && c.domain == Some(domain)).map(|(id, _)| *id);
    let id = want.expect("a rune of that domain");
    s.runes.insert(id, RuneState { card_id: id, domain, exhausted: false });
    let p = s.players.get_mut(seat).unwrap();
    let mut runes = p.runes.to_vec();
    runes.push(id);
    p.runes = runes.into();
    let deck: Vec<Str> = p.rune_deck.iter().copied().filter(|x| *x != id).collect();
    p.rune_deck = deck.into();
    id
}

#[test]
fn a_known_board_gives_known_tokens() {
    on_big_stack(|| {
        let table = ObsCards::standard();
        let mut s = open_board();
        let bf0 = s.battlefield_order[0];

        // My hand: exactly one Discipline. Their hand: three cards I cannot see.
        s.players.get_mut("p1").unwrap().hand = Vec::new().into();
        let discipline = deal_to_hand(&mut s, "p1", "discipline");
        let their_hand = s.players["p2"].hand.len();

        // My First Mate at the first battlefield, damaged, buffed and exhausted.
        let mate = take_from_deck(&mut s, "p1", "first-mate");
        let mut unit = permanent(mate, PlayerId::P1, Location::Battlefield { id: bf0 });
        unit.damage = 1;
        unit.exhausted = true;
        unit.buffed = Some(rb_data::True);
        s.permanents.insert(mate, unit);
        // A ready First Mate of mine at base, which can move.
        let mate2 = take_from_deck(&mut s, "p1", "first-mate");
        s.permanents.insert(mate2, permanent(mate2, PlayerId::P1, Location::Base { player: PlayerId::P1 }));

        // Their top card to the trash, for all to see.
        let burned = s.players["p2"].main_deck[0];
        let trash_name = s.cards[burned.as_str()].name;
        {
            let p = s.players.get_mut("p2").unwrap();
            let deck: Vec<Str> = p.main_deck.iter().copied().filter(|x| *x != burned).collect();
            p.main_deck = deck.into();
            p.trash = vec![burned].into();
            p.points = 3;
        }
        let bf = s.battlefields.get_mut(bf0.as_str()).unwrap();
        bf.controller = Some(PlayerId::P1);
        s.players.get_mut("p1").unwrap().points = 2;

        // Two Calm runes to pay with: Discipline costs [2].
        give_rune(&mut s, "p1", rb_data::Domain::Calm);
        let calm2 = s.cards.iter().filter(|(id, c)| id.starts_with("p1") && c.domain == Some(rb_data::Domain::Calm)).map(|(id, _)| *id).nth(1).unwrap();
        s.runes.insert(calm2, RuneState { card_id: calm2, domain: rb_data::Domain::Calm, exhausted: false });
        {
            let p = s.players.get_mut("p1").unwrap();
            let mut runes = p.runes.to_vec();
            runes.push(calm2);
            p.runes = runes.into();
            let deck: Vec<Str> = p.rune_deck.iter().copied().filter(|x| *x != calm2).collect();
            p.rune_deck = deck.into();
        }

        let mut memory = ObsMemory::new(table, &s);
        // They drew a card: I may not read it. They played a unit: I may.
        let drawn = s.players["p2"].main_deck[0];
        let events = vec![GameEvent::CardDrawn { player_id: PlayerId::P2, card_id: drawn }, GameEvent::CardDiscarded { player_id: PlayerId::P2, card_id: burned }];
        memory.record(table, &s, &events, &s);

        let moves = legal_moves(&s, PlayerId::P1);
        let mut o = OwnedObs::default();
        encode(table, &s, PlayerId::P1, &moves, &memory, None, &mut o.view());

        // ---- cards ----
        use obs::card as c;
        assert_eq!(o.present(T_CARD), 4, "my Discipline, two First Mates, their trash");
        let discipline_row = table.row_by_text("Discipline");
        let mate_row = table.row_by_text("First Mate");
        assert_eq!(o.cell(T_CARD, 0, c::card_idx), discipline_row);
        assert_eq!(o.cell(T_CARD, 0, c::zone), 1, "hand");
        assert_eq!(o.cell(T_CARD, 0, c::mine), 1);
        assert_eq!(o.cell(T_CARD, 1, c::card_idx), mate_row);
        assert_eq!(o.cell(T_CARD, 1, c::zone), 3, "battlefield");
        assert_eq!(o.cell(T_CARD, 1, c::slot), 0);
        assert_eq!(o.cell(T_CARD, 1, c::might), table.stat(mate_row, col::MIGHT) + 1, "a buff is worth +1");
        assert_eq!(o.cell(T_CARD, 1, c::damage), 1);
        assert_eq!(o.cell(T_CARD, 1, c::exhausted), 1);
        assert_eq!(o.cell(T_CARD, 1, c::buffs), 1);
        assert_eq!(o.cell(T_CARD, 2, c::zone), 2, "base");
        assert_eq!(o.cell(T_CARD, 2, c::slot), -1);
        assert_eq!(o.cell(T_CARD, 2, c::exhausted), 0);
        assert_eq!(o.cell(T_CARD, 3, c::card_idx), table.row_of_name(trash_name));
        assert_eq!(o.cell(T_CARD, 3, c::zone), 4, "trash");
        assert_eq!(o.cell(T_CARD, 3, c::mine), 0);

        // ---- hidden: a marker and how long held, one per card they hold ----
        assert_eq!(o.present(T_HIDDEN), their_hand);
        assert_eq!(o.cell(T_HIDDEN, 0, obs::hidden::zone), 1, "hand");
        assert_eq!(o.cell(T_HIDDEN, 0, obs::hidden::slot), -1);

        // ---- decklist: yi's own list, and how many are left ----
        use obs::deck as d;
        let deck_rows: Vec<(i16, i16, i16, i16)> = (0..o.present(T_DECK)).map(|i| (o.cell(T_DECK, i, d::card_idx), o.cell(T_DECK, i, d::copies_total), o.cell(T_DECK, i, d::copies_in_deck), o.cell(T_DECK, i, d::copies_in_hand))).collect();
        assert_eq!(deck_rows.iter().map(|r| r.1).sum::<i16>(), 40);
        let mates = deck_rows.iter().find(|r| r.0 == mate_row).unwrap();
        assert_eq!((mates.1, mates.2, mates.3), (3, 1, 0), "3 in the list, 2 on the board");
        let disciplines = deck_rows.iter().find(|r| r.0 == discipline_row).unwrap();
        assert_eq!((disciplines.1, disciplines.2, disciplines.3), (3, 2, 1));
        let _ = discipline;

        // ---- battlefields, legends, champions ----
        use obs::battlefield as b;
        assert_eq!(o.present(T_BATTLEFIELD), s.battlefield_order.len());
        assert_eq!(o.cell(T_BATTLEFIELD, 0, b::card_idx), table.row_of(&s, &bf0));
        assert_eq!(o.cell(T_BATTLEFIELD, 0, b::controller), 1, "mine");
        assert_eq!(o.cell(T_BATTLEFIELD, 0, b::units_me), 1);
        assert_eq!(o.cell(T_BATTLEFIELD, 0, b::might_me), table.stat(mate_row, col::MIGHT) + 1);
        assert_eq!(o.cell(T_BATTLEFIELD, 1, b::controller), 0, "nobody's");
        assert_eq!(o.present(T_LEGEND), 2);
        assert_eq!(o.cell(T_LEGEND, 0, obs::legend::card_idx), table.row_by_text(&Pool::standard().card("wuju-bladesman").name));
        assert_eq!(o.cell(T_LEGEND, 0, obs::legend::mine), 1);
        assert_eq!(o.cell(T_LEGEND, 1, obs::legend::mine), 0);
        assert_eq!(o.present(T_OPP_LEGEND), 1);
        assert_eq!(o.cell(T_OPP_LEGEND, 0, obs::opp_legend::card_idx), o.cell(T_LEGEND, 1, obs::legend::card_idx));
        assert_eq!(o.present(T_CHAMPION), 2);
        assert_eq!(o.cell(T_CHAMPION, 0, obs::champion::card_idx), table.row_by_text(&Pool::standard().card("master-yi-tempered").name));

        // ---- players: me first ----
        use obs::player as p;
        assert_eq!(o.cell(T_PLAYER, 0, p::mine), 1);
        assert_eq!(o.cell(T_PLAYER, 0, p::points), 2);
        assert_eq!(o.cell(T_PLAYER, 1, p::points), 3);
        assert_eq!(o.cell(T_PLAYER, 0, p::hand), 1);
        assert_eq!(o.cell(T_PLAYER, 1, p::hand), their_hand as i16);
        assert_eq!(o.cell(T_PLAYER, 0, p::runes), 2);
        assert_eq!(o.cell(T_PLAYER, 0, p::runes_ready), 2);
        assert_eq!(o.cell(T_PLAYER, 0, p::rune_calm), 2);
        assert_eq!(o.cell(T_PLAYER, 1, p::trash), 1);
        assert_eq!(o.cell(T_PLAYER, 0, p::is_turn), 1);
        assert_eq!(o.cell(T_PLAYER, 1, p::is_turn), 0);

        // ---- game ----
        use obs::game as g;
        assert_eq!(o.cell(T_GAME, 0, g::turn), 5);
        assert_eq!(o.cell(T_GAME, 0, g::phase), 5, "main");
        assert_eq!(o.cell(T_GAME, 0, g::pending_kind), 0);
        assert_eq!(o.cell(T_GAME, 0, g::n_moves), moves.len() as i16);

        // ---- events: newest first, what I may not read comes out hidden ----
        use obs::event as e;
        assert_eq!(o.present(T_EVENT), 2);
        assert_eq!(obs::EVENT_NAMES[o.cell(T_EVENT, 0, e::kind) as usize], "CardDiscarded");
        assert_eq!(o.cell(T_EVENT, 0, e::card_idx), table.row_of_name(trash_name), "a discard is public");
        assert_eq!(o.cell(T_EVENT, 0, e::player), 2, "theirs");
        assert_eq!(obs::EVENT_NAMES[o.cell(T_EVENT, 1, e::kind) as usize], "CardDrawn");
        assert_eq!(o.cell(T_EVENT, 1, e::card_idx), CARD_HIDDEN, "I may not read their draw");
        // The same event, read from the other seat, names the card.
        let mut theirs = OwnedObs::default();
        encode(table, &s, PlayerId::P2, &[], &memory, None, &mut theirs.view());
        assert_eq!(theirs.cell(T_EVENT, 1, e::card_idx), table.row_of(&s, &drawn), "they may read their own");

        // ---- actions: one row per legal move, in the list's order ----
        use obs::action as a;
        assert_eq!(o.present(T_ACTION), moves.len());
        let at_kind = |kind: MoveKind| moves.iter().position(|m| m.kind == kind);
        let end = at_kind(MoveKind::EndTurn).expect("I can end my turn");
        assert_eq!(obs::VERBS[o.cell(T_ACTION, end, a::verb) as usize], "endTurn");
        assert_eq!(o.cell(T_ACTION, end, a::source_ref), REF_NONE);
        let go = moves.iter().position(|m| m.kind == MoveKind::Move && m.actions.len() == 1).expect("my ready First Mate can move");
        assert_eq!(obs::VERBS[o.cell(T_ACTION, go, a::verb) as usize], "move");
        assert_eq!(o.cell(T_ACTION, go, a::source_ref), REF_CARD + 2, "the row of the ready First Mate");
        assert_eq!(o.cell(T_ACTION, go, a::source_idx), mate_row);
        assert_eq!(o.cell(T_ACTION, go, a::dest_kind), 2, "a battlefield");
        assert!(o.cell(T_ACTION, go, a::dest_slot) >= 1);
        // Discipline, on my own First Mate at base, tapping both runes.
        let cast = moves
            .iter()
            .position(|m| m.kind == MoveKind::Spell && matches!(m.actions.last(), Some(rb_data::Action::PlaySpell { targets: Some(t), .. }) if t.first() == Some(&mate2)))
            .expect("Discipline can target my First Mate");
        assert_eq!(obs::VERBS[o.cell(T_ACTION, cast, a::verb) as usize], "spell");
        assert_eq!(o.cell(T_ACTION, cast, a::source_ref), REF_CARD);
        assert_eq!(o.cell(T_ACTION, cast, a::source_idx), discipline_row);
        assert_eq!(o.cell(T_ACTION, cast, a::target_ref0), REF_CARD + 2);
        assert_eq!(o.cell(T_ACTION, cast, a::target_idx0), mate_row);
        assert_eq!(o.cell(T_ACTION, cast, a::n_targets), 1);
        assert_eq!(o.cell(T_ACTION, cast, a::pay_tap), 2, "taps two runes for [2]");
        assert_eq!(o.cell(T_ACTION, cast, a::pay_recycle), 0);

        // ---- the match layer's tables are there and masked ----
        for t in [T_MATCH, T_SIDEBOARD, T_SEEN] {
            assert_eq!(o.present(t), 0, "{} is absent in a single game", TABLES[t].name);
        }
        let ctx = MatchObs { token: Some([2; obs::r#match::COUNT]), sideboard: vec![(mate_row, 1, 2)], seen: vec![(discipline_row, 1, 2)] };
        let mut with_match = OwnedObs::default();
        encode(table, &s, PlayerId::P1, &moves, &memory, Some(&ctx), &mut with_match.view());
        assert_eq!(with_match.present(T_MATCH), 1);
        assert_eq!(with_match.cell(T_SIDEBOARD, 0, obs::sideboard::copies_in_main), 2);
        assert_eq!(with_match.cell(T_SEEN, 0, obs::seen::card_idx), discipline_row);
    });
}

#[test]
fn facedown_and_gained_abilities_and_the_chain() {
    on_big_stack(|| {
        let table = ObsCards::standard();
        let mut s = open_board();
        let bf0 = s.battlefield_order[0];
        // Their facedown card and mine.
        let hers = s.players["p2"].main_deck[0];
        {
            let p = s.players.get_mut("p2").unwrap();
            let deck: Vec<Str> = p.main_deck.iter().copied().filter(|x| *x != hers).collect();
            p.main_deck = deck.into();
        }
        let bf = s.battlefields.get_mut(bf0.as_str()).unwrap();
        bf.controller = Some(PlayerId::P2);
        let down = serde_json::json!({"cardId": hers.as_str(), "controller": "p2", "hiddenOnTurn": 3});
        s.facedown.insert(bf0, serde_json::from_value(down).unwrap());
        let memory = ObsMemory::new(table, &s);
        let moves = legal_moves(&s, PlayerId::P1);
        let mut o = OwnedObs::default();
        encode(table, &s, PlayerId::P1, &moves, &memory, None, &mut o.view());
        let hand = s.players["p2"].hand.len();
        assert_eq!(o.present(T_HIDDEN), hand + 1, "their hand and their facedown card");
        let row = hand;
        assert_eq!(o.cell(T_HIDDEN, row, obs::hidden::zone), 8, "facedown");
        assert_eq!(o.cell(T_HIDDEN, row, obs::hidden::slot), 0);
        assert_eq!(o.cell(T_HIDDEN, row, obs::hidden::turns_held), 2, "turn 5, hidden on turn 3");
        assert_eq!(o.cell(T_BATTLEFIELD, 0, obs::battlefield::facedown_opp), 1);
        assert_eq!(o.cell(T_PLAYER, 1, obs::player::facedown), 1);
        // The other seat reads the same card by name, in the card table.
        let mut theirs = OwnedObs::default();
        encode(table, &s, PlayerId::P2, &[], &memory, None, &mut theirs.view());
        let rows: Vec<i16> = (0..theirs.present(T_CARD)).map(|i| theirs.cell(T_CARD, i, obs::card::card_idx)).collect();
        assert!(rows.contains(&table.row_of(&s, &hers)), "my own facedown card is mine to read");
        let (mut hidden_real, mut truth) = (Vec::new(), vec![0i16; obs::HIDDEN_CAP]);
        obs::hidden_truth(table, &s, PlayerId::P1, &memory, &mut truth);
        hidden_real.extend_from_slice(&truth);
        assert_eq!(hidden_real[row], table.row_of(&s, &hers), "the label is the card; only the label");
        assert_eq!(REF_HIDDEN + row as i16, REF_HIDDEN + hand as i16);
        assert!(REF_BATTLEFIELD < REF_TOTAL);
    });
}

/// R377.3 — an activated ability waiting on the chain is a row of `ability`, read as
/// activated by its effect tokens, with nothing left to answer or pay.
#[test]
fn an_activated_ability_on_the_chain_is_an_ability_row() {
    on_big_stack(|| {
        let table = ObsCards::standard();
        let mut s = open_board();
        let source = s.players["p2"].legend.expect("a Legend");
        let item = serde_json::json!({
            "kind": "ability",
            "sourceId": source.as_str(),
            "ability": {"kind": "activated", "timing": "default", "costs": [], "effect": {"op": "draw", "count": 1}},
            "controller": "p2",
            "targets": [],
            "paidEnergy": 3,
        });
        s.chain.push(serde_json::from_value(item).unwrap());
        s.priority = Some(PlayerId::P1);
        let memory = ObsMemory::new(table, &s);
        let moves = legal_moves(&s, PlayerId::P1);
        let mut o = OwnedObs::default();
        encode(table, &s, PlayerId::P1, &moves, &memory, None, &mut o.view());
        assert_eq!(o.present(obs::T_ABILITY), 1);
        assert_eq!(o.cell(obs::T_ABILITY, 0, obs::ability::source_idx), table.row_of(&s, &source));
        assert_eq!(o.cell(obs::T_ABILITY, 0, obs::ability::mine), 0, "theirs");
        assert_eq!(o.cell(obs::T_ABILITY, 0, obs::ability::costs_paid), 1);
        assert_eq!(o.cell(obs::T_ABILITY, 0, obs::ability::optional_answered), 0);
        let len = o.cell(obs::T_ABILITY, 0, obs::ability::n_tokens) as usize;
        let activated = table.vocab_id("kind=activated");
        assert!(o.ability_effect[..len].iter().any(|t| token_id(*t) == activated), "its effect says what it is");
    });
}

/// Real games with random decks through the encoder, checking every array makes
/// sense, and reporting how full the tables get. An optimized run prints what
/// `port/OBS.md` quotes.
/// A pool game reached 26 unseen cards in a hand (`port/BC.md`, seed 77, slot 197). Past the
/// table's rows they are counted, not written.
#[test]
fn more_hidden_cards_than_rows_are_cut() {
    on_big_stack(|| {
        let mut s = open_board();
        let p = s.players.get_mut("p2").unwrap();
        let mut hand = p.hand.to_vec();
        let mut deck = p.main_deck.to_vec();
        hand.extend(deck.drain(..obs::HIDDEN_CAP + 3 - hand.len()));
        p.hand = hand.into();
        p.main_deck = deck.into();
        let table = ObsCards::standard();
        let memory = ObsMemory::new(table, &s);
        let moves = legal_moves(&s, PlayerId::P1);
        let mut out = OwnedObs::default();
        encode(table, &s, PlayerId::P1, &moves, &memory, None, &mut out.view());
        assert_eq!(out.present(T_HIDDEN), obs::HIDDEN_CAP);
        assert_eq!(out.cell(T_GAME, 0, obs::game::hidden_cut), 3);
    });
}

#[test]
fn whole_games_fill_the_tables_sensibly() {
    on_big_stack(|| {
        let table = ObsCards::standard();
        let pool = Pool::standard();
        let decks = rb_sim::deck_pool::specs(rb_sim::deck_pool::Split::Train).unwrap();
        let (games, limit) = match common::debug_limit(1) {
            Some(_) => (2usize, 60usize),
            None => (40, 4000),
        };
        let mut most = vec![0usize; TABLES.len()];
        let mut most_moves = 0usize;
        let (mut decisions, mut cut_actions, mut cut_cards, mut abilities, mut gained, mut unknown) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
        for g in 0..games {
            let (a, b) = (&decks[g * 3 % decks.len()], &decks[(g * 5 + 1) % decks.len()]);
            let seed = 500 + g as i64;
            let mut game = Game::deal(pool, a, b, seed, [None, None]).unwrap();
            let mut memory = ObsMemory::new(table, &game.state);
            let mut rng = Game::agent_rng(seed);
            let mut steps = 0;
            while let Some(decision) = game.decision.as_ref() {
                if steps == limit {
                    break;
                }
                let mut o = OwnedObs::default();
                encode(table, &game.state, decision.actor, &decision.moves, &memory, None, &mut o.view());
                decisions += 1;
                most_moves = most_moves.max(decision.moves.len());
                cut_actions += usize::from(decision.moves.len() > obs::ACTION_CAP);
                cut_cards += usize::from(o.cell(T_GAME, 0, obs::game::cards_cut) > 0);
                for (t, m) in most.iter_mut().enumerate() {
                    let present = o.present(t);
                    *m = (*m).max(present);
                    // Rows are filled from the top, with no holes.
                    assert!(o.masks[t][..present].iter().all(|x| *x == 1), "{} has a hole", TABLES[t].name);
                }
                abilities += o.present(T_ABILITY);
                gained += o.present(T_GAINED);
                assert_eq!(o.present(T_ACTION), decision.moves.len().min(obs::ACTION_CAP));
                assert_eq!(o.present(T_PLAYER), 2);
                assert_eq!(o.present(T_GAME), 1);
                // Each table's card_idx is in range and each pointer lands on a row in use.
                for (t, info) in TABLES.iter().enumerate() {
                    for (c, name) in info.columns.iter().enumerate() {
                        if name.ends_with("_idx") {
                            for at in 0..o.present(t) {
                                let v = o.cell(t, at, c);
                                assert!(v >= 0 && (v as usize) < table.len(), "{}.{name} = {v}", info.name);
                                unknown += usize::from(v == obs::CARD_UNKNOWN);
                            }
                        }
                        if name.contains("_ref") {
                            for at in 0..o.present(t) {
                                let v = o.cell(t, at, c);
                                assert!((REF_NONE..REF_TOTAL).contains(&v), "{}.{name} = {v}", info.name);
                                if v >= 0 {
                                    let mut offset = v;
                                    let mut found = false;
                                    for &r in &obs::REF_TABLES {
                                        if (offset as usize) < TABLES[r].capacity {
                                            found = o.masks[r][offset as usize] == 1;
                                            break;
                                        }
                                        offset -= TABLES[r].capacity as i16;
                                    }
                                    assert!(found, "{}.{name} = {v} points at an empty row", info.name);
                                }
                            }
                        }
                    }
                }
                let me = decision.actor;
                let pick = RandomAgent.choose(&game.state, me, &decision.moves, &mut rng);
                let prev = game.state.clone();
                game.apply(pick);
                let events = std::mem::take(&mut game.last_events);
                memory.record(table, &prev, &events, &game.state);
                steps += 1;
            }
        }
        println!("{decisions} decisions over {games} games. Most moves in one decision: {most_moves}. Over the action cap: {cut_actions}. Card overflow: {cut_cards}. Ability rows {abilities}, gained rows {gained}, unknown cards {unknown}.");
        for (t, info) in TABLES.iter().enumerate() {
            println!("  {}: most rows {} of {}", info.name, most[t], info.capacity);
        }
        assert_eq!(unknown, 0, "every card in these games is in the table");
    });
}
