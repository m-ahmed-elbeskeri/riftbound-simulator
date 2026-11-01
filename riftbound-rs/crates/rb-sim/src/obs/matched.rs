//! The match layer's observation (plan B3, B8): the `match`, `sideboard` and `seen` tables
//! from a [`Match`], and the arrays for the decisions around a game, where there is no game
//! state: which battlefield to present, who goes first, and each sideboard step.
//!
//! **What a side may read of the other (R488.5 for the battlefields, plan B8 for the rest):**
//! its Legend, which `Match::view` shows from the start; the cards it showed in earlier games
//! ([`crate::bo3::RevealTracker`] says what counts); the battlefields it presented, once both are
//! in; the champion it showed in the last game; who won and who went first. Nothing else: not its
//! registered list, sideboard, plan or pick, nor the battlefields it has not presented.
//! `tests/obs_hidden.rs` holds the bytes to that, across the games of a Match.
//!
//! **One token, two meanings of `game_number`:** 0 is a single game, whose battlefield and
//! turn order are the same decisions with no match behind them; 1 to 3 is that game of a
//! best-of-three. In a single game the tables are absent from the game's own decisions, as
//! `VecEnv` has them, so a network reads a game the same in either environment.

use rb_data::CardType;

use super::{action, battlefield, champion, deck, game, legend, opp_legend, player, r#match, GameObs, MatchObs, ObsCards, ACTION_CAP, CARD_NONE, REF_BATTLEFIELD, REF_NONE, SEEN_CAP, T_ACTION, T_AFTER, T_BATTLEFIELD, T_CHAMPION, T_DECK, T_GAME, T_LEGEND, T_OPP_LEGEND, T_PLAYER};
use crate::bo3::{Asked, Episode, EpisodeKind, Match, Side, SideRow, SideboardOption};
use crate::deck::DeckSpec;
use crate::pool::Pool;

/// `action.verb` of the match decisions (`VERBS`).
pub const VERB_BATTLEFIELD: i16 = 10;
pub const VERB_FIRST: i16 = 11;
pub const VERB_SECOND: i16 = 12;
pub const VERB_SWAP: i16 = 13;
pub const VERB_DONE: i16 = 14;

/// `game.pending_a` between games: which decision this is, for what reads the board.
pub const BETWEEN_SIDEBOARD: i16 = 1;
pub const BETWEEN_BATTLEFIELD: i16 = 2;
pub const BETWEEN_ORDER: i16 = 3;

/// `kind` per decision, as `MatchEnv.observe` hands it over.
pub const KIND_GAME: i8 = 0;
pub const KIND_SIDEBOARD: i8 = 1;
pub const KIND_BATTLEFIELD: i8 = 2;
pub const KIND_ORDER: i8 = 3;

fn row_of_id(table: &ObsCards, id: &str) -> i16 {
    Pool::standard().get(id).map_or(CARD_NONE, |c| table.row_of_name(c.name))
}

/// A list as `deck` rows: table row and copies, by row, as `ObsMemory::decklist` reads a dealt game.
pub fn list_rows(table: &ObsCards, spec: &DeckSpec) -> Vec<(i16, i16)> {
    let mut rows: Vec<(i16, i16)> = Vec::new();
    for (id, &n) in &spec.main {
        if n < 1 {
            continue;
        }
        let row = row_of_id(table, id);
        match rows.iter_mut().find(|r| r.0 == row) {
            Some(r) => r.1 += n as i16,
            None => rows.push((row, n as i16)),
        }
    }
    rows.sort_unstable();
    rows
}

fn relation(side: Side, of: Side) -> i16 {
    if of == side {
        1
    } else {
        2
    }
}

/// The battlefields the opponent has shown, oldest first, this game's once both are in.
/// R488.5: the rest of their three are set aside unseen, so they are not listed.
fn shown_battlefields(m: &Match, side: Side) -> Vec<String> {
    let opp = side.other().index();
    let mut shown: Vec<String> = m.history.iter().map(|g| g.presented[opp].clone()).collect();
    if let Some(picks) = m.revealed_picks() {
        shown.push(picks[opp].to_owned());
    }
    shown
}

/// What a side reads of the Match, for any decision of a best-of-three or for a single game's
/// battlefield and turn order.
pub fn match_obs(table: &ObsCards, m: &Match, side: Side, kind: EpisodeKind) -> MatchObs {
    let me = side.index();
    let mut token = [0i16; r#match::COUNT];
    token[r#match::game_number] = if kind == EpisodeKind::Single { 0 } else { m.game_number() as i16 };
    token[r#match::wins_me] = m.wins(side) as i16;
    token[r#match::wins_opp] = m.wins(side.other()) as i16;
    if let Some(g) = m.history.first() {
        token[r#match::g1_first] = relation(side, g.first);
        token[r#match::g1_winner] = relation(side, g.winner);
    }
    if let Some(g) = m.history.get(1) {
        token[r#match::g2_first] = relation(side, g.first);
        token[r#match::g2_winner] = relation(side, g.winner);
    }
    let legal = m.battlefields_for(side);
    for (i, id) in m.registered[me].battlefields.iter().enumerate().take(3) {
        token[r#match::my_bf0 + i] = row_of_id(table, id);
        if legal.contains(id) {
            token[r#match::my_bf_legal] |= 1 << i;
        }
    }
    let their_legal = m.battlefields_for(side.other());
    for (i, id) in shown_battlefields(m, side).iter().enumerate().take(3) {
        token[r#match::opp_bf0 + i] = row_of_id(table, id);
        if their_legal.contains(id) {
            token[r#match::opp_bf_legal] |= 1 << i;
        }
    }
    token[r#match::i_choose_order] = i16::from(m.chooser == side);

    let mut sideboard = Vec::new();
    if kind == EpisodeKind::Bo3 {
        if let Some(side_list) = &m.registered[me].sideboard {
            for (id, &n) in side_list {
                let brought = m.swaps[me].iter().filter(|(into, _)| into == id).count() as i64;
                let gone = m.swaps[me].iter().filter(|(_, out)| out == id).count() as i64;
                let in_main = m.registered[me].main.get(id).copied().unwrap_or(0) + brought - gone;
                sideboard.push((row_of_id(table, id), (n - brought).max(0) as i16, in_main.max(0) as i16));
            }
        }
    }

    // A row per card: the latest game it showed in, and the most copies in any one of them.
    let opp = side.other().index();
    let mut seen: Vec<(i16, i16, i16)> = Vec::new();
    for g in &m.history {
        for (id, &n) in &g.revealed[opp] {
            let row = row_of_id(table, id);
            match seen.iter_mut().find(|s| s.0 == row) {
                Some(s) => {
                    s.1 = g.game as i16;
                    s.2 = s.2.max(n as i16);
                }
                None => seen.push((row, g.game as i16, n as i16)),
            }
        }
    }
    // Newest first: what `SEEN_CAP` would cut is the oldest.
    seen.sort_unstable_by_key(|s| (-s.1, s.0));
    seen.truncate(SEEN_CAP);
    MatchObs { token: Some(token), sideboard, seen }
}

fn blank_action(row: &mut [i16], verb: i16) {
    row[action::verb] = verb;
    for c in [action::source_ref, action::target_ref0, action::target_ref1, action::target_ref2, action::target_ref3, action::cost_ref0, action::cost_ref1, action::show_off_ref, action::exhaust_legend_ref] {
        row[c] = REF_NONE;
    }
}

fn write_swap(table: &ObsCards, row: &mut [i16], option: &SideboardOption) {
    blank_action(row, VERB_SWAP);
    match option {
        SideboardOption::Done => row[action::verb] = VERB_DONE,
        SideboardOption::Exchange { into, out, champion } => {
            row[action::source_idx] = row_of_id(table, into);
            row[action::target_idx0] = row_of_id(table, out);
            row[action::n_targets] = 1;
            if let Some(c) = champion {
                row[action::target_idx1] = row_of_id(table, c);
                row[action::n_targets] = 2;
            }
        }
        // The champion alone: nothing comes in, and `mode` tells it from a first step.
        SideboardOption::Champion(id) => {
            row[action::target_idx1] = row_of_id(table, id);
            row[action::mode] = 1;
        }
    }
}

fn write_side_rows(table: &ObsCards, episode: &Episode, options: &[SideboardOption], out: &mut GameObs<'_>) -> usize {
    if !episode.has_side_steps() {
        for (at, option) in options.iter().enumerate().take(ACTION_CAP) {
            write_swap(table, out.row(T_ACTION, at), option);
        }
        return options.len();
    }
    let rows = episode.side_rows();
    for (at, side_row) in rows.iter().enumerate().take(ACTION_CAP) {
        let row = out.row(T_ACTION, at);
        match side_row {
            SideRow::Done => write_swap(table, row, &SideboardOption::Done),
            SideRow::BringIn(card) => {
                blank_action(row, VERB_SWAP);
                row[action::source_idx] = row_of_id(table, card);
            }
            SideRow::Flat(flat) => write_swap(table, row, &options[*flat]),
        }
    }
    rows.len()
}

/// The arrays of a decision between games, for the side making it. `episode.asked()` is not a
/// game decision. With `with_after` the after-state's rows are there, all zeros, row for row
/// with the actions: where a match decision leads is the game, and nothing is looked into.
pub fn encode_between(table: &'static ObsCards, episode: &Episode, with_after: bool, out: &mut GameObs<'_>) {
    out.clear();
    let m = &episode.m;
    let Some(asked) = episode.asked() else { return };
    let Some(side) = episode.asked_side() else { return };
    let pool = Pool::standard();
    let (me, opp) = (side.index(), side.other().index());
    let list = m.current_list(pool, side);
    for (at, &(row_idx, copies)) in list_rows(table, &list).iter().enumerate().take(super::DECK_CAP) {
        let row = out.row(T_DECK, at);
        row[deck::card_idx] = row_idx;
        row[deck::copies_total] = copies;
        row[deck::copies_in_deck] = copies;
    }
    for (at, (spec, mine)) in [(&m.registered[me], 1), (&m.registered[opp], 0)].into_iter().enumerate() {
        let row_idx = row_of_id(table, &spec.legend);
        let row = out.row(T_LEGEND, at);
        row[legend::card_idx] = row_idx;
        row[legend::mine] = mine;
        let row = out.row(T_PLAYER, at);
        row[player::mine] = mine;
    }
    let row_idx = row_of_id(table, &list.champion);
    let row = out.row(T_CHAMPION, 0);
    row[champion::card_idx] = row_idx;
    row[champion::mine] = 1;
    if let Some(last) = m.history.last() {
        // In the Champion Zone last game, so public: it may have changed since.
        let row_idx = row_of_id(table, &last.champion[opp]);
        let row = out.row(T_CHAMPION, 1);
        row[champion::card_idx] = row_idx;
    }
    let ctx = match_obs(table, m, side, episode.kind);
    let mut seen_counts = [0i16; 4];
    for g in &m.history {
        for (id, &n) in &g.revealed[opp] {
            let n = n as i16;
            seen_counts[0] += n;
            match pool.get(id).map(|c| c.r#type) {
                Some(CardType::Unit) => seen_counts[1] += n,
                Some(CardType::Spell) => seen_counts[2] += n,
                Some(CardType::Gear) => seen_counts[3] += n,
                _ => {}
            }
        }
    }
    let row_idx = row_of_id(table, &m.registered[opp].legend);
    let row = out.row(T_OPP_LEGEND, 0);
    row[opp_legend::card_idx] = row_idx;
    row[opp_legend::seen_cards] = seen_counts[0];
    row[opp_legend::seen_units] = seen_counts[1];
    row[opp_legend::seen_spells] = seen_counts[2];
    row[opp_legend::seen_gear] = seen_counts[3];
    write_tables(&ctx, out);

    // What is on the table for this decision: my battlefields, and both once revealed.
    let picks = m.revealed_picks();
    let mut places: Vec<(String, i16)> = match picks {
        Some(both) => vec![(both[me].to_owned(), 1), (both[opp].to_owned(), 2)],
        None => m.battlefields_for(side).into_iter().map(|id| (id, 1)).collect(),
    };
    places.truncate(super::BATTLEFIELD_CAP);
    for (slot, (id, owner)) in places.iter().enumerate() {
        let row_idx = row_of_id(table, id);
        let row = out.row(T_BATTLEFIELD, slot);
        row[battlefield::card_idx] = row_idx;
        row[battlefield::slot] = slot as i16;
        row[battlefield::owner] = *owner;
    }

    let (between, n_moves) = match asked {
        Asked::Battlefield { options, .. } => {
            for (at, id) in options.iter().enumerate().take(ACTION_CAP) {
                let row_idx = row_of_id(table, id);
                let place = places.iter().position(|(place, _)| place == id);
                let row = out.row(T_ACTION, at);
                blank_action(row, VERB_BATTLEFIELD);
                row[action::source_idx] = row_idx;
                row[action::legal_pos] = at as i16 + 1;
                if let Some(slot) = place {
                    row[action::source_ref] = REF_BATTLEFIELD + slot as i16;
                    row[action::dest_kind] = 2;
                    row[action::dest_slot] = slot as i16 + 1;
                }
            }
            (BETWEEN_BATTLEFIELD, options.len())
        }
        Asked::Order { .. } => {
            blank_action(out.row(T_ACTION, 0), VERB_FIRST);
            blank_action(out.row(T_ACTION, 1), VERB_SECOND);
            (BETWEEN_ORDER, 2)
        }
        Asked::Sideboard { options, .. } => (BETWEEN_SIDEBOARD, write_side_rows(table, episode, options, out)),
        Asked::Game => unreachable!("encode_between is for decisions between games"),
    };
    let row = out.row(T_GAME, 0);
    row[game::pending_a] = between;
    row[game::n_moves] = n_moves.min(32000) as i16;
    row[game::actions_cut] = n_moves.saturating_sub(ACTION_CAP) as i16;
    if with_after {
        for at in 0..n_moves.min(ACTION_CAP) {
            out.masks[T_AFTER][at] = 1;
        }
    }
}

fn write_tables(ctx: &MatchObs, out: &mut GameObs<'_>) {
    if let Some(token) = &ctx.token {
        out.row(super::T_MATCH, 0).copy_from_slice(token);
    }
    for (at, &(row_idx, side, main)) in ctx.sideboard.iter().enumerate().take(super::SIDEBOARD_CAP) {
        let row = out.row(super::T_SIDEBOARD, at);
        row[super::sideboard::card_idx] = row_idx;
        row[super::sideboard::copies_in_side] = side;
        row[super::sideboard::copies_in_main] = main;
    }
    for (at, &(row_idx, game_number, copies)) in ctx.seen.iter().enumerate().take(SEEN_CAP) {
        let row = out.row(super::T_SEEN, at);
        row[super::seen::card_idx] = row_idx;
        row[super::seen::game_number] = game_number;
        row[super::seen::copies] = copies;
    }
}

/// The arrays of whatever `episode` is asking: `MatchEnv.observe`'s one call per slot. In a
/// single game the game's own decisions read as `VecEnv`'s, with no match tables.
pub fn encode_episode(table: &'static ObsCards, episode: &Episode, with_after: bool, out: &mut GameObs<'_>) {
    match episode.asked() {
        None => out.clear(),
        Some(Asked::Game) => {
            let live = episode.game.as_ref().expect("the question is about it");
            let decision = live.decision.as_ref().expect("the game waits on a decision");
            let memory = episode.memory.as_ref().expect("a live game has a memory");
            let side = episode.asked_side().expect("someone decides");
            let ctx = (episode.kind == EpisodeKind::Bo3).then(|| match_obs(table, &episode.m, side, episode.kind));
            super::encode_with(table, &live.state, decision.actor, &decision.moves, memory, ctx.as_ref(), with_after, out);
        }
        Some(_) => encode_between(table, episode, with_after, out),
    }
}

/// `kind` of this episode's question, -1 if none.
pub fn kind_of(episode: &Episode) -> i8 {
    match episode.asked() {
        None => -1,
        Some(Asked::Game) => KIND_GAME,
        Some(Asked::Sideboard { .. }) => KIND_SIDEBOARD,
        Some(Asked::Battlefield { .. }) => KIND_BATTLEFIELD,
        Some(Asked::Order { .. }) => KIND_ORDER,
    }
}

/// The opposing list as (row, copies), for the decklist head: **a training label, never an input.**
/// Between games it is their list with their plan as it stands; during a game, the one they play.
pub fn opponent_list_label(table: &ObsCards, episode: &Episode) -> Vec<(i16, i16)> {
    let Some(side) = episode.asked_side() else { return Vec::new() };
    match (&episode.memory, episode.game.as_ref().and_then(|g| g.decision.as_ref())) {
        (Some(memory), Some(decision)) => {
            let opp = if decision.actor == rb_data::PlayerId::P1 { rb_data::PlayerId::P2 } else { rb_data::PlayerId::P1 };
            memory.decklist(opp).to_vec()
        }
        _ => list_rows(table, &episode.m.current_list(Pool::standard(), side.other())),
    }
}
