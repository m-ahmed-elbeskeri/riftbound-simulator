//! Observations as arrays (plan/PLAN.md B2, B3): one decision, for the seat that
//! makes it, as fixed-size tables of small integers. `port/OBS.md` documents the
//! format for whoever trains on it; `rb-py` fills these on its worker threads.
//!
//! **No hidden information reaches these arrays.** A seat never sees the
//! opponent's hand, facedown cards or either deck's order. `engine/src/view.ts` is
//! the rule: this encoder only ever asks for a card's identity through
//! [`ObsCards::row_of`] after deciding the seat may know it, and
//! `tests/obs_hidden.rs` changes what the seat cannot see in real games and
//! requires the same bytes.
//!
//! Every value is an `i16`, because a rollout stores millions of these, and the
//! network normalises them. Masks are one byte each.

pub mod cards;
pub mod memory;

use rb_data::{Ability, Action, ChainItem, DecisionPrompt, Designation, GameState, Location, Modification, Phase, PlayerId, Str};
use rb_engine::hidden::every_facedown;
use rb_engine::layers::{abilities_of, is_unit, keywords_of, might_of};
use rb_engine::scoring::victory_score;
use rb_engine::state::{legends_in, player_key};
use rb_data::{FxBuild, Shared};
use std::collections::HashMap;

use crate::moves::{rune_kind_of, Move, MoveKind, RuneKind};

pub use cards::{ObsCards, CARD_EFFECT_LEN, CARD_HIDDEN, CARD_NONE, CARD_UNKNOWN};
pub use memory::{ObsMemory, EVENT_MEMORY, EVENT_NAMES};

use cards::{domain_index, keyword_mask};
use memory::{seat_code, visible};

macro_rules! columns {
    ($module:ident: $($name:ident),* $(,)?) => {
        #[allow(non_upper_case_globals, non_camel_case_types, dead_code)]
        pub mod $module {
            enum At { $($name),* }
            $(pub const $name: usize = At::$name as usize;)*
            pub const NAMES: &[&str] = &[$(stringify!($name)),*];
            pub const COUNT: usize = NAMES.len();
        }
    };
}

columns!(deck: card_idx, copies_total, copies_in_deck, copies_in_hand);
columns!(card: card_idx, mine, owner_mine, zone, slot, might, temp_might, damage, exhausted, stunned, buffs, empowered, designation, attached_ref, target_ref0, target_ref1, n_targets, chain_pos, keyword_lo, keyword_hi, temporary, damaged_this_turn, moves_this_turn, turns_held, played_from, paid_extra, n_gained, n_lost, revealed);
columns!(hidden: zone, slot, turns_held);
columns!(battlefield: card_idx, slot, controller, owner, contested_by, showdown, scored_me, scored_opp, might_me, might_opp, units_me, units_opp, facedown_me, facedown_opp);
columns!(legend: card_idx, mine, added, exhausted, empowered, used_this_turn);
columns!(champion: card_idx, mine);
columns!(ability: source_idx, source_ref, mine, chain_pos, target_ref0, target_ref1, target_ref2, n_targets, optional_answered, mode, costs_paid, n_tokens);
columns!(gained: card_ref, card_idx, n_tokens);
columns!(player: mine, points, hand, deck, rune_deck, trash, banished, xp, runes, runes_ready, rune_fury, rune_calm, rune_mind, rune_body, rune_chaos, rune_order, ready_fury, ready_calm, ready_mind, ready_body, ready_chaos, ready_order, pool_energy, pool_fury, pool_calm, pool_mind, pool_body, pool_chaos, pool_order, pool_any, is_turn, is_first, priority, focus, scored_this_turn, played_this_turn, drawn_this_turn, power_spent, spell_energy_peak, facedown, discounts);
columns!(opp_legend: card_idx, seen_cards, seen_units, seen_spells, seen_gear);
columns!(game: turn, phase, chain_depth, showdown, showdown_slot, attacker, pending_kind, pending_mine, pending_a, pending_b, pending_c, pending_source_ref, victory_score, extra_turns, delayed, see_facedown, modifiers, n_moves, cards_cut, hidden_cut, actions_cut, abilities_cut, gained_cut);
columns!(event: kind, player, card_idx, other_idx, amount, slot, age);
columns!(r#match: game_number, wins_me, wins_opp, g1_first, g1_winner, g2_first, g2_winner, my_bf0, my_bf1, my_bf2, opp_bf0, opp_bf1, opp_bf2, my_bf_legal, opp_bf_legal, i_choose_order);
columns!(sideboard: card_idx, copies_in_side, copies_in_main);
columns!(seen: card_idx, game_number, copies);
columns!(action: verb, source_idx, source_ref, dest_kind, dest_slot, target_ref0, target_ref1, target_ref2, target_ref3, target_idx0, target_idx1, n_targets, n_also, legal_pos, perform, mode, n_modes, pay_tap, pay_recycle, pay_recycle_mask, pay_other, pay_optional, pay_repeats, pay_legend, pay_x, cost_ref0, cost_ref1, n_cost_choices, show_off_ref, play_from, decline_discount, alt_cost, exhaust_legend_ref, fizzles);
columns!(after_row: resolved, wins_next, loses_next, wins, loses, pending_kind, pending_mine, turn_mine, phase, chain_depth, showdown, showdown_slot, priority_mine, points_me, points_opp, hand_me, hand_unknown, hand_opp, deck_me, deck_opp, trash_me, trash_opp, runes_me, runes_opp, ready_me, ready_opp, ready_fury, ready_calm, ready_mind, ready_body, ready_chaos, ready_order, pool_energy, pool_power, left_me, left_might_me, left_opp, left_might_opp, cards_cut, bf0_controller_me, bf0_controller_opp, bf0_contested_me, bf0_contested_opp, bf0_showdown, bf0_scored_me, bf0_scored_opp, bf0_units_me, bf0_units_opp, bf0_might_me, bf0_might_opp, bf0_ready_me, bf0_ready_opp, bf0_facedown_me, bf0_facedown_opp, bf0_live_might_me, bf0_live_might_opp, bf1_controller_me, bf1_controller_opp, bf1_contested_me, bf1_contested_opp, bf1_showdown, bf1_scored_me, bf1_scored_opp, bf1_units_me, bf1_units_opp, bf1_might_me, bf1_might_opp, bf1_ready_me, bf1_ready_opp, bf1_facedown_me, bf1_facedown_opp, bf1_live_might_me, bf1_live_might_opp, bf2_controller_me, bf2_controller_opp, bf2_contested_me, bf2_contested_opp, bf2_showdown, bf2_scored_me, bf2_scored_opp, bf2_units_me, bf2_units_opp, bf2_might_me, bf2_might_opp, bf2_ready_me, bf2_ready_opp, bf2_facedown_me, bf2_facedown_opp, bf2_live_might_me, bf2_live_might_opp, bf3_controller_me, bf3_controller_opp, bf3_contested_me, bf3_contested_opp, bf3_showdown, bf3_scored_me, bf3_scored_opp, bf3_units_me, bf3_units_opp, bf3_might_me, bf3_might_opp, bf3_ready_me, bf3_ready_opp, bf3_facedown_me, bf3_facedown_opp, bf3_live_might_me, bf3_live_might_opp, f_bias, f_pointsMe, f_pointsOpp, f_toWinMe, f_toWinOpp, f_bfControlMe, f_bfControlOpp, f_unitsBfMe, f_unitsBfOpp, f_mightBfMe, f_mightBfOpp, f_unitsBaseMe, f_unitsBaseOpp, f_mightBaseMe, f_mightBaseOpp, f_readyUnitsMe, f_readyUnitsOpp, f_gearMe, f_gearOpp, f_handMe, f_handOpp, f_runesMe, f_runesOpp, f_readyRunesMe, f_deckMe, f_deckOpp, f_xpMe, f_xpOpp, f_facedownMe, f_facedownOpp, f_championInZoneMe, f_championInZoneOpp, f_myTurn, f_turnNumber, f_damagedUnitsMe, f_damagedUnitsOpp, f_bfMightLeadMe, f_bfMightLeadOpp, f_bfEmpty, f_bfMightMarginMe, f_affordableMe, f_handUnitsMe, f_handSpellsMe, f_legendReadyMe, f_legendReadyOpp, f_maxMightMe, f_maxMightOpp, f_pointDiff, f_pointsProduct, f_readyRunesOpp, f_reactionsReadyMe, f_actionsReadyMe, f_loneHoldsMe, f_loneHoldsOpp, f_safeHoldsMe, f_safeHoldsOpp, f_scoredThisTurnMe, f_holdWinsMe, f_holdWinsOpp);
columns!(after_card: action_row, card_idx, card_ref, mine, zone_from, zone_to, slot_to, might, might_delta, damage, exhausted, stunned, keyword_lo, keyword_hi);

pub const DECK_CAP: usize = 40;
pub const CARD_CAP: usize = 96;
pub const HIDDEN_CAP: usize = 24;
pub const BATTLEFIELD_CAP: usize = 4;
pub const LEGEND_CAP: usize = 8;
pub const CHAMPION_CAP: usize = 2;
pub const ABILITY_CAP: usize = 12;
pub const GAINED_CAP: usize = 8;
pub const PLAYER_CAP: usize = 2;
pub const SIDEBOARD_CAP: usize = 10;
pub const SEEN_CAP: usize = 32;
pub const ACTION_CAP: usize = 96;
/// Cards a move's after-state names, all moves together, and per move (`obs/after.rs`).
pub const AFTER_CARD_CAP: usize = 240;
pub const AFTER_CARD_PER_MOVE: usize = 12;
/// Effect tokens per ability on the chain or gained in play.
pub const ABILITY_EFFECT_LEN: usize = 48;
/// Most trash shown per seat, newest first. The count is on the player token.
pub const TRASH_SHOWN: usize = 24;
pub const BANISHED_SHOWN: usize = 8;

/// A table: what it is called, how many rows, how many columns.
#[derive(Debug, Clone, Copy)]
pub struct Table {
    pub name: &'static str,
    pub capacity: usize,
    pub columns: &'static [&'static str],
}

impl Table {
    pub const fn size(&self) -> usize {
        self.capacity * self.columns.len()
    }
}

macro_rules! tables {
    ($($index:ident = $name:literal $capacity:expr, $cols:path;)*) => {
        #[allow(non_camel_case_types)]
        enum TableAt { $($index),* }
        $(pub const $index: usize = TableAt::$index as usize;)*
        /// Every token table, in the order `rb-py` hands them over.
        pub const TABLES: &[Table] = &[$(Table { name: $name, capacity: $capacity, columns: $cols }),*];
    };
}

tables! {
    T_DECK = "deck" DECK_CAP, deck::NAMES;
    T_CARD = "card" CARD_CAP, card::NAMES;
    T_HIDDEN = "hidden" HIDDEN_CAP, hidden::NAMES;
    T_BATTLEFIELD = "battlefield" BATTLEFIELD_CAP, battlefield::NAMES;
    T_LEGEND = "legend" LEGEND_CAP, legend::NAMES;
    T_CHAMPION = "champion" CHAMPION_CAP, champion::NAMES;
    T_ABILITY = "ability" ABILITY_CAP, ability::NAMES;
    T_GAINED = "gained" GAINED_CAP, gained::NAMES;
    T_PLAYER = "player" PLAYER_CAP, player::NAMES;
    T_OPP_LEGEND = "opp_legend" 1, opp_legend::NAMES;
    T_GAME = "game" 1, game::NAMES;
    T_EVENT = "event" EVENT_MEMORY, event::NAMES;
    T_MATCH = "match" 1, r#match::NAMES;
    T_SIDEBOARD = "sideboard" SIDEBOARD_CAP, sideboard::NAMES;
    T_SEEN = "seen" SEEN_CAP, seen::NAMES;
    T_ACTION = "action" ACTION_CAP, action::NAMES;
    T_AFTER = "after" ACTION_CAP, after_row::NAMES;
    T_AFTER_NOW = "after_now" 1, after_row::NAMES;
    T_AFTER_CARD = "after_card" AFTER_CARD_CAP, after_card::NAMES;
}

pub mod after;
pub mod matched;

/// A `*_ref` column points at a token by its place in these tables laid end to
/// end, so one index reaches any card the seat can read about. -1 is nothing.
pub const REF_TABLES: [usize; 5] = [T_CARD, T_HIDDEN, T_BATTLEFIELD, T_LEGEND, T_CHAMPION];
pub const REF_CARD: i16 = 0;
pub const REF_HIDDEN: i16 = CARD_CAP as i16;
pub const REF_BATTLEFIELD: i16 = REF_HIDDEN + HIDDEN_CAP as i16;
pub const REF_LEGEND: i16 = REF_BATTLEFIELD + BATTLEFIELD_CAP as i16;
pub const REF_CHAMPION: i16 = REF_LEGEND + LEGEND_CAP as i16;
pub const REF_TOTAL: i16 = REF_CHAMPION + CHAMPION_CAP as i16;
pub const REF_NONE: i16 = -1;

pub const ZONES: &[&str] = &["pad", "hand", "base", "battlefield", "trash", "banished", "chain", "revealed", "facedown"];
const ZONE_HAND: i16 = 1;
const ZONE_BASE: i16 = 2;
const ZONE_BATTLEFIELD: i16 = 3;
const ZONE_TRASH: i16 = 4;
const ZONE_BANISHED: i16 = 5;
const ZONE_CHAIN: i16 = 6;
const ZONE_REVEALED: i16 = 7;
const ZONE_FACEDOWN: i16 = 8;

/// The verbs of an action token. The last ones are the match decisions of plan
/// B8, reserved so that the match layer adds no new embedding.
pub const VERBS: &[&str] = &["pad", "play", "spell", "ability", "move", "hide", "pass", "focus", "endTurn", "decide", "presentBattlefield", "orderFirst", "orderSecond", "sideSwap", "sideDone"];

pub const PROMPTS: &[&str] = &["none", "confirmOptional", "chooseTargets", "mulligan", "chooseMode", "chooseCost", "chooseStagedBattlefield", "chooseOpponent", "chooseFromRevealed", "payOrDecline", "chooseOne", "chooseUnitsWithin", "predict", "orderPredicted", "orderReplacements", "orderDamage", "assignCombatDamage"];

pub const PHASES: &[&str] = &["pad", "awaken", "beginning", "channel", "draw", "main", "ending"];

pub fn verb_index(kind: MoveKind) -> i16 {
    match kind {
        MoveKind::Play => 1,
        MoveKind::Spell => 2,
        MoveKind::Ability => 3,
        MoveKind::Move => 4,
        MoveKind::Hide => 5,
        MoveKind::Pass => 6,
        MoveKind::Focus => 7,
        MoveKind::EndTurn => 8,
        MoveKind::Decide => 9,
    }
}

fn phase_index(phase: Phase) -> i16 {
    match phase {
        Phase::Awaken => 1,
        Phase::Beginning => 2,
        Phase::Channel => 3,
        Phase::Draw => 4,
        Phase::Main => 5,
        Phase::Ending => 6,
    }
}

/// What a prompt asks and which cards it offers. Everything it offers is
/// something the deciding seat is being shown.
fn prompt_summary(prompt: &DecisionPrompt) -> (i16, i64, i64, i64, &[Str]) {
    use DecisionPrompt as D;
    match prompt {
        D::ConfirmOptional { chain_index } => (1, *chain_index, 0, 0, &[]),
        D::ChooseTargets { chain_index, index, remaining, legal } => (2, *chain_index, *index, *remaining, legal),
        D::Mulligan { max, legal } => (3, *max, 0, 0, legal),
        D::ChooseMode { chain_index, legal } => (4, *chain_index, legal.len() as i64, 0, &[]),
        D::ChooseCost { chain_index, legal, .. } => (5, *chain_index, 0, 0, legal),
        D::ChooseStagedBattlefield { legal } => (6, 0, 0, 0, legal),
        D::ChooseOpponent { legal } => (7, legal.len() as i64, 0, 0, &[]),
        D::ChooseFromRevealed { legal, keep, .. } => (8, *keep, 0, 0, legal),
        D::PayOrDecline { cost, legal } => (9, cost.energy, 0, 0, legal),
        D::ChooseOne { legal, .. } => (10, legal.len() as i64, 0, 0, legal),
        D::ChooseUnitsWithin { legal, max_might } => (11, *max_might, 0, 0, legal),
        D::Predict { legal } => (12, 0, 0, 0, legal),
        D::OrderPredicted { legal } => (13, 0, 0, 0, legal),
        D::OrderReplacements { legal, .. } => (14, 0, 0, 0, legal),
        D::OrderDamage { amount, legal, .. } => (15, *amount, 0, 0, legal),
        D::AssignCombatDamage { remaining, legal, .. } => (16, *remaining, 0, 0, legal),
    }
}

/// The arrays for one game: each table's `capacity * columns` values and
/// `capacity` mask bytes, and the effect tokens of the two tables that carry them.
pub struct GameObs<'a> {
    pub tables: Vec<&'a mut [i16]>,
    pub masks: Vec<&'a mut [u8]>,
    /// `[ABILITY_CAP, ABILITY_EFFECT_LEN]`.
    pub ability_effect: &'a mut [i16],
    /// `[GAINED_CAP, ABILITY_EFFECT_LEN]`.
    pub gained_effect: &'a mut [i16],
}

impl GameObs<'_> {
    pub fn clear(&mut self) {
        for t in &mut self.tables {
            t.fill(0);
        }
        for m in &mut self.masks {
            m.fill(0);
        }
        self.ability_effect.fill(0);
        self.gained_effect.fill(0);
    }

    fn row(&mut self, table: usize, at: usize) -> &mut [i16] {
        let width = TABLES[table].columns.len();
        self.masks[table][at] = 1;
        &mut self.tables[table][at * width..(at + 1) * width]
    }

    fn cell(&mut self, table: usize, at: usize, column: usize) -> &mut i16 {
        let width = TABLES[table].columns.len();
        &mut self.tables[table][at * width + column]
    }
}

/// One game's arrays in memory of their own: for tests and anything off the batch path.
#[derive(Debug, Clone, PartialEq)]
pub struct OwnedObs {
    pub tables: Vec<Vec<i16>>,
    pub masks: Vec<Vec<u8>>,
    pub ability_effect: Vec<i16>,
    pub gained_effect: Vec<i16>,
}

impl Default for OwnedObs {
    fn default() -> Self {
        OwnedObs {
            tables: TABLES.iter().map(|t| vec![0; t.size()]).collect(),
            masks: TABLES.iter().map(|t| vec![0; t.capacity]).collect(),
            ability_effect: vec![0; ABILITY_CAP * ABILITY_EFFECT_LEN],
            gained_effect: vec![0; GAINED_CAP * ABILITY_EFFECT_LEN],
        }
    }
}

impl OwnedObs {
    pub fn view(&mut self) -> GameObs<'_> {
        GameObs {
            tables: self.tables.iter_mut().map(Vec::as_mut_slice).collect(),
            masks: self.masks.iter_mut().map(Vec::as_mut_slice).collect(),
            ability_effect: &mut self.ability_effect,
            gained_effect: &mut self.gained_effect,
        }
    }

    pub fn cell(&self, table: usize, at: usize, column: usize) -> i16 {
        self.tables[table][at * TABLES[table].columns.len() + column]
    }

    pub fn present(&self, table: usize) -> usize {
        self.masks[table].iter().map(|m| usize::from(*m)).sum()
    }

    /// Everything, as bytes: what "byte-identical" compares.
    pub fn bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for (table, mask) in self.tables.iter().zip(&self.masks) {
            out.extend(table.iter().flat_map(|v| v.to_le_bytes()));
            out.extend(mask);
        }
        out.extend(self.ability_effect.iter().flat_map(|v| v.to_le_bytes()));
        out.extend(self.gained_effect.iter().flat_map(|v| v.to_le_bytes()));
        out
    }
}

/// What the match layer fills (plan B8). Absent in a single game: the tables are
/// present and their masks are all zero.
#[derive(Debug, Clone, Default)]
pub struct MatchObs {
    /// `r#match` columns from `game_number` on, for the acting seat.
    pub token: Option<[i16; r#match::COUNT]>,
    /// (table row, copies in the sideboard, copies in the current main deck).
    pub sideboard: Vec<(i16, i16, i16)>,
    /// (table row, game it was seen in, copies seen).
    pub seen: Vec<(i16, i16, i16)>,
}

fn other(state: &GameState, me: PlayerId) -> PlayerId {
    state.turn_order.iter().copied().find(|p| *p != me).unwrap_or(me)
}

fn relation(p: Option<PlayerId>, me: PlayerId) -> i16 {
    match p {
        None => 0,
        Some(x) if x == me => 1,
        Some(_) => 2,
    }
}

fn small(n: i64) -> i16 {
    n.clamp(-32000, 32000) as i16
}

fn is_mine(p: PlayerId, me: PlayerId) -> i16 {
    i16::from(p == me)
}

fn slot_of(state: &GameState, id: &str) -> Option<usize> {
    state.battlefield_order.iter().position(|b| *b == id)
}

/// Filled as the card rows are written: where each visible card's token is.
pub type Refs = HashMap<Str, i16, FxBuild>;

struct CardRows<'o, 'a> {
    out: &'o mut GameObs<'a>,
    refs: Refs,
    next: usize,
    cut: i16,
    cards: &'static ObsCards,
    /// (might this turn only, anything of it expires).
    fleeting: HashMap<Str, (i64, bool), FxBuild>,
}

impl CardRows<'_, '_> {
    /// A row for a card this seat may read. False if it already has one or there is no room.
    fn add(&mut self, state: &GameState, id: Str, zone: i16, mine: i16, owner_mine: i16, slot: i16) -> Option<usize> {
        if self.refs.contains_key(&id) {
            return None;
        }
        if self.next == CARD_CAP {
            self.cut += 1;
            return None;
        }
        let at = self.next;
        self.next += 1;
        self.refs.insert(id, REF_CARD + at as i16);
        let row_idx = self.cards.row_of(state, &id);
        let row = self.out.row(T_CARD, at);
        row[card::card_idx] = row_idx;
        row[card::mine] = mine;
        row[card::owner_mine] = owner_mine;
        row[card::zone] = zone;
        row[card::slot] = slot;
        row[card::attached_ref] = REF_NONE;
        row[card::target_ref0] = REF_NONE;
        row[card::target_ref1] = REF_NONE;
        row[card::keyword_lo] = self.cards.stat(row_idx, cards::col::KEYWORD_LO);
        row[card::keyword_hi] = self.cards.stat(row_idx, cards::col::KEYWORD_HI);
        Some(at)
    }
}

/// The hidden rows, in the order they are written: the cards of the opponent's
/// hand this seat has not seen, oldest first, then their facedown cards. Each row
/// says what the seat may read, and which card it really is for the training
/// labels ([`hidden_truth`]) and for pointing at a facedown card. Nothing in the
/// order depends on what the cards are: ties keep hand position.
struct HiddenRow {
    zone: i16,
    slot: i16,
    turns_held: i16,
    id: Option<Str>,
    facedown: bool,
}

fn hidden_rows(state: &GameState, me: PlayerId, memory: &ObsMemory, look: bool) -> Vec<HiddenRow> {
    let opp = other(state, me);
    let Some(p) = state.players.get(player_key(&opp)) else { return Vec::new() };
    let turn = state.turn.number;
    let mut unseen = memory.unseen_hand(opp);
    unseen.sort_by_key(|&(position, since)| (since, position));
    let mut rows: Vec<HiddenRow> = unseen
        .into_iter()
        .map(|(position, since)| HiddenRow { zone: ZONE_HAND, slot: -1, turns_held: small(turn - i64::from(since)), id: p.hand.get(position).copied(), facedown: false })
        .collect();
    if !look && (!state.facedown.is_empty() || state.facedown_extra.is_some()) {
        for entry in every_facedown(state) {
            if entry.controller == opp {
                let slot = slot_of(state, &entry.battlefield_id).map_or(-1, |s| s as i16);
                rows.push(HiddenRow { zone: ZONE_FACEDOWN, slot, turns_held: small(turn - entry.hidden_on_turn), id: Some(entry.card_id), facedown: true });
            }
        }
    }
    rows
}

/// The cards a prompt offers its player.
pub(crate) fn prompt_cards(prompt: &DecisionPrompt) -> &[Str] {
    prompt_summary(prompt).4
}

pub(crate) fn may_look(state: &GameState, me: PlayerId) -> bool {
    let key = player_key(&me);
    state.modifiers.iter().any(|m| m.target_id == key && matches!(m.modification, Modification::SeeFacedown { .. }))
}

/// Encode one decision for the seat that makes it.
pub fn encode(table: &'static ObsCards, state: &GameState, me: PlayerId, moves: &[Move], memory: &ObsMemory, matched: Option<&MatchObs>, out: &mut GameObs<'_>) {
    encode_refs(table, state, me, moves, memory, matched, out);
}

/// [`encode`], and with `with_after` the position each move leads to (`obs/after.rs`).
#[allow(clippy::too_many_arguments)]
pub fn encode_with(table: &'static ObsCards, state: &GameState, me: PlayerId, moves: &[Move], memory: &ObsMemory, matched: Option<&MatchObs>, with_after: bool, out: &mut GameObs<'_>) {
    let refs = encode_refs(table, state, me, moves, memory, matched, out);
    if with_after {
        after::encode_after(table, state, me, moves, memory, &refs, out);
    }
}

/// [`encode`], giving back where each visible card's token is.
pub fn encode_refs(table: &'static ObsCards, state: &GameState, me: PlayerId, moves: &[Move], memory: &ObsMemory, matched: Option<&MatchObs>, out: &mut GameObs<'_>) -> Refs {
    out.clear();
    let opp = other(state, me);
    let (Some(my), Some(their)) = (state.players.get(player_key(&me)), state.players.get(player_key(&opp))) else { return Refs::default() };
    let viewer = seat_code(Some(me));
    let look = may_look(state, me);

    // Might that lasts only this turn, and what else on a card will expire.
    let mut fleeting: HashMap<Str, (i64, bool), FxBuild> = HashMap::default();
    for m in state.modifiers.iter().filter(|m| m.duration != rb_data::Duration::Permanent) {
        let entry = fleeting.entry(m.target_id).or_insert((0, false));
        entry.1 = true;
        if let Modification::AddMight { amount, .. } = &m.modification {
            entry.0 += *amount;
        }
    }
    for replacement in state.damage_replacements.iter().filter(|r| r.duration != rb_data::Duration::Permanent) {
        if let Some(target) = replacement.target_id {
            fleeting.entry(target).or_insert((0, false)).1 = true;
        }
    }

    // ---- decklist: only this seat's own, and how many are still in its deck ----
    let list = memory.decklist(me);
    for (at, &(row_idx, total)) in list.iter().enumerate().take(DECK_CAP) {
        let row = out.row(T_DECK, at);
        row[deck::card_idx] = row_idx;
        row[deck::copies_total] = total;
    }
    // The list is sorted by row. A card of someone else's is not on it.
    let mut count = |ids: &[Str], column: usize| {
        for id in ids {
            if let Ok(at) = list.binary_search_by_key(&table.row_of(state, id), |r| r.0) {
                if at < DECK_CAP {
                    *out.cell(T_DECK, at, column) += 1;
                }
            }
        }
    };
    count(&my.main_deck, deck::copies_in_deck);
    count(&my.hand, deck::copies_in_hand);

    // ---- cards: most valuable first, so an overflow only loses old trash ----
    let mut rows = CardRows { out, refs: Refs::default(), next: 0, cut: 0, cards: table, fleeting };
    for id in my.hand.iter() {
        if let Some(at) = rows.add(state, *id, ZONE_HAND, 1, 1, -1) {
            if let Some(since) = memory.held_since(me, id) {
                *rows.out.cell(T_CARD, at, card::turns_held) = small(state.turn.number - i64::from(since));
            }
        }
    }
    for (pos, item) in state.chain.iter().enumerate() {
        if let ChainItem::Spell { card_id, controller, paid_additional_cost, played_from, .. } = item {
            if let Some(at) = rows.add(state, *card_id, ZONE_CHAIN, is_mine(*controller, me), is_mine(*controller, me), -1) {
                *rows.out.cell(T_CARD, at, card::chain_pos) = pos as i16 + 1;
                *rows.out.cell(T_CARD, at, card::paid_extra) = i16::from(paid_additional_cost.is_some());
                *rows.out.cell(T_CARD, at, card::played_from) = played_from.map_or(0, |p| p as i16 + 1);
            }
        }
    }
    let mut slot_might = [[0i64; 2]; BATTLEFIELD_CAP];
    let mut slot_units = [[0i16; 2]; BATTLEFIELD_CAP];
    let mut gained_rows = 0usize;
    let mut gained_cut = 0i16;
    let mut attached: Vec<(usize, Str)> = Vec::new();
    let mut seen_counts = [0i16; 4];
    for perm in state.permanents.values() {
        let id = perm.card_id;
        let Some(card_def) = state.cards.get(id.as_str()) else { continue };
        if card_def.r#type == rb_data::CardType::Battlefield {
            continue;
        }
        let controller = rb_engine::layers::controller_of(state, &id);
        let owner = perm.owner.unwrap_or(perm.controller);
        let (zone, slot) = match &perm.location {
            Location::Base { .. } => (ZONE_BASE, -1),
            Location::Battlefield { id: at } => (ZONE_BATTLEFIELD, slot_of(state, at).map_or(-1, |s| s as i16)),
        };
        let Some(at) = rows.add(state, id, zone, is_mine(controller, me), is_mine(owner, me), slot) else { continue };
        let unit = is_unit(state, &id);
        let might = if unit { might_of(state, &id) } else { 0 };
        let keywords = keyword_mask(&keywords_of(state, &id));
        let (temp, expiring) = rows.fleeting.get(&id).copied().unwrap_or((0, false));
        let current: Shared<Vec<Ability>> = abilities_of(state, &id);
        let (mut n_gained, mut n_lost) = (0i16, 0i16);
        if !Shared::ptr_eq(&current, &card_def.abilities) {
            for ability in ObsCards::gained(&card_def.abilities, &current) {
                n_gained += 1;
                if gained_rows == GAINED_CAP {
                    gained_cut += 1;
                    continue;
                }
                let start = gained_rows * ABILITY_EFFECT_LEN;
                let len = table.encode_ability(ability, &mut rows.out.gained_effect[start..start + ABILITY_EFFECT_LEN]);
                let row_idx = table.row_of(state, &id);
                let row = rows.out.row(T_GAINED, gained_rows);
                row[gained::card_ref] = REF_CARD + at as i16;
                row[gained::card_idx] = row_idx;
                row[gained::n_tokens] = len as i16;
                gained_rows += 1;
            }
            n_lost = small(card_def.abilities.iter().filter(|a| !current.contains(a)).count() as i64);
        }
        let row = rows.out.row(T_CARD, at);
        row[card::might] = small(might);
        row[card::temp_might] = small(temp);
        row[card::damage] = small(perm.damage);
        row[card::exhausted] = i16::from(perm.exhausted);
        row[card::stunned] = i16::from(perm.stunned.is_some());
        row[card::buffs] = i16::from(perm.buffed.is_some()) + small(perm.extra_buffs.unwrap_or(0));
        row[card::empowered] = if perm.empowered.is_some() { small(perm.empower_count.unwrap_or(1)) } else { 0 };
        row[card::designation] = match perm.designation {
            None => 0,
            Some(Designation::Attacker) => 1,
            Some(Designation::Defender) => 2,
        };
        row[card::keyword_lo] = (keywords & 0xffff) as u16 as i16;
        row[card::keyword_hi] = (keywords >> 16) as u16 as i16;
        row[card::temporary] = i16::from(expiring);
        row[card::damaged_this_turn] = i16::from(perm.damaged_this_turn.is_some());
        row[card::moves_this_turn] = small(perm.moves_this_turn.unwrap_or(0));
        row[card::played_from] = perm.played_from.map_or(0, |p| p as i16 + 1);
        row[card::paid_extra] = i16::from(perm.paid_additional_cost.is_some());
        row[card::n_gained] = n_gained;
        row[card::n_lost] = n_lost;
        if let Some(host) = perm.attached_to {
            attached.push((at, host));
        }
        if slot >= 0 && (slot as usize) < BATTLEFIELD_CAP && unit {
            let side = usize::from(controller != me);
            slot_might[slot as usize][side] += might;
            slot_units[slot as usize][side] += 1;
        }
        if controller == opp {
            seen_counts[0] += 1;
            seen_counts[1] += i16::from(card_def.r#type == rb_data::CardType::Unit);
            seen_counts[3] += i16::from(card_def.r#type == rb_data::CardType::Gear);
        }
    }

    // Facedown: my own by name, the opponent's as hidden rows (unless a card lets me look).
    let everything_down = if state.facedown.is_empty() && state.facedown_extra.is_none() { Vec::new() } else { every_facedown(state) };
    let mut facedown_count = [[0i16; 2]; BATTLEFIELD_CAP];
    for entry in &everything_down {
        let slot = slot_of(state, &entry.battlefield_id).map_or(-1, |s| s as i16);
        let mine = entry.controller == me;
        if (0..BATTLEFIELD_CAP as i16).contains(&slot) {
            facedown_count[slot as usize][usize::from(!mine)] += 1;
        }
        if mine || look {
            if let Some(at) = rows.add(state, entry.card_id, ZONE_FACEDOWN, i16::from(mine), i16::from(mine), slot) {
                *rows.out.cell(T_CARD, at, card::turns_held) = small(state.turn.number - entry.hidden_on_turn);
            }
        }
    }

    // What this seat is being shown: a reveal, what it is deciding between, and
    // cards it saw go into the opponent's hand.
    for id in state.revealed.iter() {
        if let Some(at) = rows.add(state, *id, ZONE_REVEALED, 0, 0, -1) {
            let mine = my.hand.contains(id) || my.main_deck.contains(id);
            *rows.out.cell(T_CARD, at, card::mine) = i16::from(mine);
            *rows.out.cell(T_CARD, at, card::owner_mine) = i16::from(mine);
            *rows.out.cell(T_CARD, at, card::revealed) = 1;
        }
    }
    let mut pending_summary = (0i16, 0i64, 0i64, 0i64, REF_NONE);
    let mut pending_mine = 0i16;
    let mut chain_of_prompt: Option<i64> = None;
    if let Some(pending) = &state.pending {
        let (kind, a, b, c, legal) = prompt_summary(&pending.prompt);
        pending_summary = (kind, a, b, c, REF_NONE);
        pending_mine = is_mine(pending.player, me);
        if matches!(pending.prompt, DecisionPrompt::ConfirmOptional { .. } | DecisionPrompt::ChooseTargets { .. } | DecisionPrompt::ChooseMode { .. } | DecisionPrompt::ChooseCost { .. }) {
            chain_of_prompt = Some(a);
        }
        // The prompt's options are this seat's to see only if it is this seat's prompt.
        if pending.player == me {
            for id in legal {
                if state.cards.contains_key(id.as_str()) {
                    if let Some(at) = rows.add(state, *id, ZONE_REVEALED, 0, 0, -1) {
                        let mine = my.hand.contains(id) || my.main_deck.contains(id);
                        *rows.out.cell(T_CARD, at, card::mine) = i16::from(mine);
                        *rows.out.cell(T_CARD, at, card::owner_mine) = i16::from(mine);
                    }
                }
            }
        }
    }
    for id in memory.known_in_hand(opp) {
        if their.hand.contains(id) {
            if let Some(at) = rows.add(state, *id, ZONE_HAND, 0, 0, -1) {
                *rows.out.cell(T_CARD, at, card::revealed) = 1;
                if let Some(since) = memory.held_since(opp, id) {
                    *rows.out.cell(T_CARD, at, card::turns_held) = small(state.turn.number - i64::from(since));
                }
            }
        }
    }
    let mut public_pile = |rows: &mut CardRows<'_, '_>, list: &[Str], zone: i16, mine: bool, shown: usize| {
        for id in list.iter().rev().take(shown) {
            rows.add(state, *id, zone, i16::from(mine), i16::from(mine), -1);
            if !mine {
                if let Some(c) = state.cards.get(id.as_str()) {
                    seen_counts[0] += 1;
                    seen_counts[1] += i16::from(c.r#type == rb_data::CardType::Unit);
                    seen_counts[2] += i16::from(c.r#type == rb_data::CardType::Spell);
                    seen_counts[3] += i16::from(c.r#type == rb_data::CardType::Gear);
                }
            }
        }
    };
    public_pile(&mut rows, &my.trash, ZONE_TRASH, true, TRASH_SHOWN);
    public_pile(&mut rows, &their.trash, ZONE_TRASH, false, TRASH_SHOWN);
    public_pile(&mut rows, &my.banished, ZONE_BANISHED, true, BANISHED_SHOWN);
    public_pile(&mut rows, &their.banished, ZONE_BANISHED, false, BANISHED_SHOWN);
    let cards_cut = rows.cut;
    let mut refs = std::mem::take(&mut rows.refs);
    drop(rows);

    // ---- hidden cards: a marker and public facts only ----
    let mut hidden_cut = 0i16;
    for (at, hidden_row) in hidden_rows(state, me, memory, look).into_iter().enumerate() {
        if at >= HIDDEN_CAP {
            hidden_cut += 1;
            continue;
        }
        let row = out.row(T_HIDDEN, at);
        row[hidden::zone] = hidden_row.zone;
        row[hidden::slot] = hidden_row.slot;
        row[hidden::turns_held] = hidden_row.turns_held;
        // An action can point at a facedown card without learning what it is.
        if hidden_row.facedown {
            if let Some(id) = hidden_row.id {
                refs.insert(id, REF_HIDDEN + at as i16);
            }
        }
    }

    // ---- battlefields ----
    for (slot, id) in state.battlefield_order.iter().enumerate().take(BATTLEFIELD_CAP) {
        refs.insert(*id, REF_BATTLEFIELD + slot as i16);
        let row_idx = table.row_of(state, id);
        let bf = state.battlefields.get(id.as_str());
        let row = out.row(T_BATTLEFIELD, slot);
        row[battlefield::card_idx] = row_idx;
        row[battlefield::slot] = slot as i16;
        if let Some(bf) = bf {
            row[battlefield::controller] = relation(bf.controller, me);
            row[battlefield::owner] = relation(bf.owner, me);
            row[battlefield::contested_by] = relation(bf.contested_by, me);
        }
        if let Some(showdown) = state.showdown.as_ref().filter(|s| s.battlefield_id == *id) {
            row[battlefield::showdown] = if showdown.combat.is_some() { 2 } else { 1 };
        }
        row[battlefield::scored_me] = i16::from(my.scored_this_turn.contains(id));
        row[battlefield::scored_opp] = i16::from(their.scored_this_turn.contains(id));
        row[battlefield::might_me] = small(slot_might[slot][0]);
        row[battlefield::might_opp] = small(slot_might[slot][1]);
        row[battlefield::units_me] = slot_units[slot][0];
        row[battlefield::units_opp] = slot_units[slot][1];
        row[battlefield::facedown_me] = facedown_count[slot][0];
        row[battlefield::facedown_opp] = facedown_count[slot][1];
    }

    // ---- legends and chosen champions ----
    let mut legend_at = 0usize;
    for (seat, p) in [(me, my), (opp, their)] {
        for (index, id) in legends_in(p).into_iter().enumerate() {
            if legend_at == LEGEND_CAP {
                break;
            }
            refs.insert(id, REF_LEGEND + legend_at as i16);
            let used: i64 = {
                let mut prefix = String::with_capacity(id.len() + 1);
                prefix.push_str(&id);
                prefix.push('#');
                state.triggered_this_turn.iter().filter(|(k, _)| k.starts_with(prefix.as_str())).map(|(_, n)| *n).sum()
            };
            let added = index > 0 || p.legend != Some(id);
            let (exhausted, empowered) = if added {
                let entry = p.added_legends.iter().flatten().find(|l| l.card_id == id);
                (entry.is_some_and(|l| l.exhausted), entry.is_some_and(|l| l.empowered))
            } else {
                (p.legend_exhausted == Some(true), p.legend_empowered == Some(true))
            };
            let row_idx = table.row_of(state, &id);
            let row = out.row(T_LEGEND, legend_at);
            row[legend::card_idx] = row_idx;
            row[legend::mine] = is_mine(seat, me);
            row[legend::added] = i16::from(added);
            row[legend::exhausted] = i16::from(exhausted);
            row[legend::empowered] = i16::from(empowered);
            row[legend::used_this_turn] = small(used);
            legend_at += 1;
        }
    }
    let mut champion_at = 0usize;
    for (seat, p) in [(me, my), (opp, their)] {
        if let Some(id) = p.champion {
            refs.entry(id).or_insert(REF_CHAMPION + champion_at as i16);
            let row_idx = table.row_of(state, &id);
            let row = out.row(T_CHAMPION, champion_at);
            row[champion::card_idx] = row_idx;
            row[champion::mine] = is_mine(seat, me);
            champion_at += 1;
        }
    }

    // ---- what is waiting on the chain, now that every card has its row ----
    let reference = |refs: &Refs, id: &Str| -> i16 { refs.get(id).copied().unwrap_or(REF_NONE) };
    let mut abilities_cut = 0i16;
    let mut ability_at = 0usize;
    for (pos, item) in state.chain.iter().enumerate() {
        match item {
            ChainItem::Spell { card_id, targets, .. } => {
                let Some(&at) = refs.get(card_id) else { continue };
                if (REF_CARD..REF_HIDDEN).contains(&at) {
                    let at = (at - REF_CARD) as usize;
                    *out.cell(T_CARD, at, card::target_ref0) = targets.first().map_or(REF_NONE, |t| reference(&refs, t));
                    *out.cell(T_CARD, at, card::target_ref1) = targets.get(1).map_or(REF_NONE, |t| reference(&refs, t));
                    *out.cell(T_CARD, at, card::n_targets) = targets.len() as i16;
                }
            }
            ChainItem::Trigger { source_id, ability: ab, controller, targets, optional_resolved, mode, costs_paid, .. } => {
                if ability_at == ABILITY_CAP {
                    abilities_cut += 1;
                    continue;
                }
                let start = ability_at * ABILITY_EFFECT_LEN;
                let len = table.encode_ability(ab, &mut out.ability_effect[start..start + ABILITY_EFFECT_LEN]);
                // R107's view.ts: a chain item's source is public.
                let row_idx = table.row_of(state, source_id);
                let source_ref = reference(&refs, source_id);
                let target = |i: usize| targets.get(i).map_or(REF_NONE, |t| reference(&refs, t));
                let (t0, t1, t2) = (target(0), target(1), target(2));
                let row = out.row(T_ABILITY, ability_at);
                row[ability::source_idx] = row_idx;
                row[ability::source_ref] = source_ref;
                row[ability::mine] = is_mine(*controller, me);
                row[ability::chain_pos] = pos as i16 + 1;
                row[ability::target_ref0] = t0;
                row[ability::target_ref1] = t1;
                row[ability::target_ref2] = t2;
                row[ability::n_targets] = targets.len() as i16;
                row[ability::optional_answered] = match optional_resolved {
                    None => 0,
                    Some(true) => 1,
                    Some(false) => 2,
                };
                row[ability::mode] = mode.map_or(0, |m| small(m + 1));
                row[ability::costs_paid] = i16::from(costs_paid.is_some());
                row[ability::n_tokens] = len as i16;
                ability_at += 1;
            }
            // R377.3 — an activated ability on the chain: the same row, its effect
            // reading `kind=activated`, with nothing left to answer or pay (R405).
            ChainItem::Ability { source_id, ability: ab, controller, targets, mode, .. } => {
                if ability_at == ABILITY_CAP {
                    abilities_cut += 1;
                    continue;
                }
                let start = ability_at * ABILITY_EFFECT_LEN;
                let len = table.encode_ability(ab, &mut out.ability_effect[start..start + ABILITY_EFFECT_LEN]);
                let row_idx = table.row_of(state, source_id);
                let source_ref = reference(&refs, source_id);
                let target = |i: usize| targets.get(i).map_or(REF_NONE, |t| reference(&refs, t));
                let (t0, t1, t2) = (target(0), target(1), target(2));
                let row = out.row(T_ABILITY, ability_at);
                row[ability::source_idx] = row_idx;
                row[ability::source_ref] = source_ref;
                row[ability::mine] = is_mine(*controller, me);
                row[ability::chain_pos] = pos as i16 + 1;
                row[ability::target_ref0] = t0;
                row[ability::target_ref1] = t1;
                row[ability::target_ref2] = t2;
                row[ability::n_targets] = targets.len() as i16;
                row[ability::optional_answered] = 0;
                row[ability::mode] = mode.map_or(0, |m| small(m + 1));
                row[ability::costs_paid] = 1;
                row[ability::n_tokens] = len as i16;
                ability_at += 1;
            }
        }
    }
    for (at, host) in attached {
        *out.cell(T_CARD, at, card::attached_ref) = reference(&refs, &host);
    }
    if let Some(index) = chain_of_prompt {
        let source = usize::try_from(index).ok().and_then(|i| state.chain.get(i)).map(|item| match item {
            ChainItem::Spell { card_id, .. } => *card_id,
            ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => *source_id,
        });
        if let Some(source) = source {
            pending_summary.4 = reference(&refs, &source);
        }
    }

    // ---- players ----
    for (at, (seat, p)) in [(me, my), (opp, their)].into_iter().enumerate() {
        let (mut by_domain, mut ready_domain, mut ready) = ([0i16; 6], [0i16; 6], 0i16);
        for id in p.runes.iter() {
            if let Some(rune) = state.runes.get(id.as_str()) {
                let d = domain_index(rune.domain);
                by_domain[d] += 1;
                if !rune.exhausted {
                    ready_domain[d] += 1;
                    ready += 1;
                }
            }
        }
        let (mut energy, mut power, mut any) = (0i64, [0i64; 6], 0i64);
        for bucket in &p.rune_pool.buckets {
            energy += bucket.energy;
            any += bucket.universal_power;
            for (domain, amount) in &bucket.power {
                if let Some(d) = cards::DOMAINS.iter().position(|x| rb_engine::state::domain_key(x) == domain.as_str()) {
                    power[d] += *amount;
                }
            }
        }
        let facedown = everything_down.iter().filter(|e| e.controller == seat).count() as i16;
        let discounts = state.pending_discounts.iter().filter(|d| d.player == seat).count() as i16;
        let played = state.played_this_turn.get(player_key(&seat)).map_or(0, Vec::len) as i16;
        let is_turn = state.turn.player == seat;
        let priority = state.priority == Some(seat);
        let focus = state.showdown.as_ref().is_some_and(|s| s.focus == seat);
        let row = out.row(T_PLAYER, at);
        row[player::mine] = is_mine(seat, me);
        row[player::points] = small(p.points);
        row[player::hand] = p.hand.len() as i16;
        row[player::deck] = p.main_deck.len() as i16;
        row[player::rune_deck] = p.rune_deck.len() as i16;
        row[player::trash] = p.trash.len() as i16;
        row[player::banished] = p.banished.len() as i16;
        row[player::xp] = small(p.xp);
        row[player::runes] = p.runes.len() as i16;
        row[player::runes_ready] = ready;
        for d in 0..6 {
            row[player::rune_fury + d] = by_domain[d];
            row[player::ready_fury + d] = ready_domain[d];
            row[player::pool_fury + d] = small(power[d]);
        }
        row[player::pool_energy] = small(energy);
        row[player::pool_any] = small(any);
        row[player::is_turn] = i16::from(is_turn);
        row[player::is_first] = i16::from(state.turn_order.first() == Some(&seat));
        row[player::priority] = i16::from(priority);
        row[player::focus] = i16::from(focus);
        row[player::scored_this_turn] = p.scored_this_turn.len() as i16;
        row[player::played_this_turn] = played;
        row[player::drawn_this_turn] = p.drawn_this_turn.as_ref().map_or(0, Vec::len) as i16;
        row[player::power_spent] = small(p.power_spent_this_turn.unwrap_or(0));
        row[player::spell_energy_peak] = small(p.spell_energy_peak_this_turn.unwrap_or(0));
        row[player::facedown] = facedown;
        row[player::discounts] = discounts;
    }

    // ---- the opponent's legend, and how much of their list has shown ----
    if let Some(id) = their.legend {
        let row_idx = table.row_of(state, &id);
        let row = out.row(T_OPP_LEGEND, 0);
        row[opp_legend::card_idx] = row_idx;
        row[opp_legend::seen_cards] = seen_counts[0];
        row[opp_legend::seen_units] = seen_counts[1];
        row[opp_legend::seen_spells] = seen_counts[2];
        row[opp_legend::seen_gear] = seen_counts[3];
    }

    // ---- events, newest first, each as this seat may read it ----
    for (at, rec) in memory.events().collect::<Vec<_>>().into_iter().rev().enumerate() {
        let row = out.row(T_EVENT, at);
        row[event::kind] = rec.kind;
        row[event::player] = match rec.player {
            0 => 0,
            p if p == viewer => 1,
            _ => 2,
        };
        row[event::card_idx] = visible(rec.card, rec.card_private, viewer);
        row[event::other_idx] = visible(rec.other, rec.other_private, viewer);
        row[event::amount] = rec.amount;
        row[event::slot] = rec.slot;
        row[event::age] = (memory.step - rec.step).clamp(0, 32000) as i16;
    }

    // ---- the match layer's tables: present, masked out unless it fills them ----
    if let Some(ctx) = matched {
        if let Some(token) = &ctx.token {
            out.row(T_MATCH, 0).copy_from_slice(token);
        }
        for (at, &(row_idx, side, main)) in ctx.sideboard.iter().enumerate().take(SIDEBOARD_CAP) {
            let row = out.row(T_SIDEBOARD, at);
            row[sideboard::card_idx] = row_idx;
            row[sideboard::copies_in_side] = side;
            row[sideboard::copies_in_main] = main;
        }
        for (at, &(row_idx, game_number, copies)) in ctx.seen.iter().enumerate().take(SEEN_CAP) {
            let row = out.row(T_SEEN, at);
            row[seen::card_idx] = row_idx;
            row[seen::game_number] = game_number;
            row[seen::copies] = copies;
        }
    }

    // ---- the actions ----
    for (at, m) in moves.iter().enumerate().take(ACTION_CAP) {
        encode_action(table, state, m, &refs, out.row(T_ACTION, at));
    }
    let actions_cut = moves.len().saturating_sub(ACTION_CAP) as i16;

    // ---- the game ----
    let row = out.row(T_GAME, 0);
    row[game::turn] = small(state.turn.number);
    row[game::phase] = phase_index(state.turn.phase);
    row[game::chain_depth] = state.chain.len() as i16;
    if let Some(showdown) = &state.showdown {
        row[game::showdown] = if showdown.combat.is_some() { 2 } else { 1 };
        row[game::showdown_slot] = slot_of(state, &showdown.battlefield_id).map_or(0, |s| s as i16 + 1);
        row[game::attacker] = relation(Some(showdown.attacker), me);
    }
    row[game::pending_kind] = pending_summary.0;
    row[game::pending_mine] = pending_mine;
    row[game::pending_a] = small(pending_summary.1);
    row[game::pending_b] = small(pending_summary.2);
    row[game::pending_c] = small(pending_summary.3);
    row[game::pending_source_ref] = pending_summary.4;
    row[game::victory_score] = small(victory_score(state));
    row[game::extra_turns] = state.extra_turns.as_ref().map_or(0, Vec::len) as i16;
    row[game::delayed] = state.delayed.len() as i16;
    row[game::see_facedown] = i16::from(look);
    row[game::modifiers] = state.modifiers.len().min(32000) as i16;
    row[game::n_moves] = moves.len().min(32000) as i16;
    row[game::cards_cut] = cards_cut;
    row[game::hidden_cut] = hidden_cut;
    row[game::actions_cut] = actions_cut;
    row[game::abilities_cut] = abilities_cut;
    row[game::gained_cut] = gained_cut;
    refs
}

fn encode_action(table: &ObsCards, state: &GameState, m: &Move, refs: &Refs, row: &mut [i16]) {
    let (last, before) = m.actions.split_last().expect("a move has an action");
    let reference = |id: &Str| -> i16 { refs.get(id).copied().unwrap_or(REF_NONE) };
    // The identity of a card this seat may read: one with no token is not read.
    let visible_row = |id: &Str| -> i16 {
        match refs.get(id) {
            Some(at) if (REF_HIDDEN..REF_BATTLEFIELD).contains(at) => CARD_HIDDEN,
            Some(_) => table.row_of(state, id),
            None => CARD_NONE,
        }
    };
    row[action::verb] = verb_index(m.kind);
    row[action::source_ref] = REF_NONE;
    for c in [action::target_ref0, action::target_ref1, action::target_ref2, action::target_ref3, action::cost_ref0, action::cost_ref1, action::show_off_ref, action::exhaust_legend_ref] {
        row[c] = REF_NONE;
    }
    row[action::fizzles] = i16::from(m.fizzles.is_some());

    // The payment summary: the runes this move taps and recycles first.
    for a in before {
        match a {
            Action::ActivateAbility { source_id, ability_index, .. } if state.runes.contains_key(source_id) => match rune_kind_of(state, source_id, *ability_index) {
                Some(RuneKind::Exhaust) => row[action::pay_tap] += 1,
                Some(RuneKind::Recycle) => {
                    row[action::pay_recycle] += 1;
                    if let Some(rune) = state.runes.get(source_id.as_str()) {
                        row[action::pay_recycle_mask] |= 1 << domain_index(rune.domain);
                    }
                }
                None => row[action::pay_other] += 1,
            },
            _ => row[action::pay_other] += 1,
        }
    }
    let set_source = |row: &mut [i16], id: &Str| {
        row[action::source_ref] = reference(id);
        row[action::source_idx] = visible_row(id);
    };
    let set_targets = |row: &mut [i16], targets: &[Str]| {
        for (i, c) in [action::target_ref0, action::target_ref1, action::target_ref2, action::target_ref3].into_iter().enumerate() {
            if let Some(t) = targets.get(i) {
                row[c] = reference(t);
            }
        }
        if let Some(t) = targets.first() {
            row[action::target_idx0] = visible_row(t);
        }
        if let Some(t) = targets.get(1) {
            row[action::target_idx1] = visible_row(t);
        }
        row[action::n_targets] = targets.len() as i16;
    };
    let set_costs = |row: &mut [i16], choices: Option<&Vec<Vec<Str>>>| {
        let mut named = choices.into_iter().flatten().flatten();
        if let Some(t) = named.next() {
            row[action::cost_ref0] = reference(t);
        }
        if let Some(t) = named.next() {
            row[action::cost_ref1] = reference(t);
        }
        row[action::n_cost_choices] = choices.map_or(0, |c| c.iter().map(Vec::len).sum::<usize>() as i16);
    };
    match last {
        Action::PlayUnitFromHand { card_id, destination, pay_optional, play_from, cost_choices, show_off, decline_discount, exhaust_legend, .. } => {
            set_source(row, card_id);
            match destination {
                None => {}
                Some(Location::Base { .. }) => row[action::dest_kind] = 1,
                Some(Location::Battlefield { id }) => {
                    row[action::dest_kind] = 2;
                    row[action::dest_slot] = slot_of(state, id).map_or(0, |s| s as i16 + 1);
                }
            }
            row[action::pay_optional] = pay_optional.map_or(0, |b| if b { 1 } else { 2 });
            row[action::play_from] = play_from.map_or(0, |p| small(p + 1));
            set_costs(row, cost_choices.as_ref());
            if let Some(shown) = show_off {
                row[action::show_off_ref] = reference(shown);
            }
            row[action::decline_discount] = i16::from(decline_discount.is_some());
            if let Some(legend) = exhaust_legend {
                row[action::exhaust_legend_ref] = reference(legend);
            }
        }
        Action::PlaySpell { card_id, targets, pay_optional, pay_repeats, modes, play_from, cost_choices, show_off, pay_legend, pay_x, exhaust_legend, .. } => {
            set_source(row, card_id);
            set_targets(row, targets.as_deref().unwrap_or(&[]));
            row[action::pay_optional] = pay_optional.map_or(0, |b| if b { 1 } else { 2 });
            row[action::pay_repeats] = pay_repeats.as_ref().map_or(0, |r| r.len() as i16);
            if let Some(modes) = modes {
                row[action::mode] = modes.first().map_or(0, |m| small(m + 1));
                row[action::n_modes] = modes.len() as i16;
            }
            row[action::play_from] = play_from.map_or(0, |p| small(p + 1));
            set_costs(row, cost_choices.as_ref());
            if let Some(shown) = show_off {
                row[action::show_off_ref] = reference(shown);
            }
            row[action::pay_legend] = pay_legend.map_or(0, |b| if b { 1 } else { 2 });
            row[action::pay_x] = pay_x.map_or(0, small);
            if let Some(legend) = exhaust_legend {
                row[action::exhaust_legend_ref] = reference(legend);
            }
        }
        Action::ActivateAbility { source_id, targets, mode, cost_choices, exhaust_legend, .. } => {
            set_source(row, source_id);
            set_targets(row, targets.as_deref().unwrap_or(&[]));
            row[action::mode] = mode.map_or(0, |m| small(m + 1));
            set_costs(row, cost_choices.as_ref());
            if let Some(legend) = exhaust_legend {
                row[action::exhaust_legend_ref] = reference(legend);
            }
        }
        Action::StandardMove { card_id, destination, also_move, .. } => {
            set_source(row, card_id);
            match destination {
                Location::Base { .. } => row[action::dest_kind] = 1,
                Location::Battlefield { id } => {
                    row[action::dest_kind] = 2;
                    row[action::dest_slot] = slot_of(state, id).map_or(0, |s| s as i16 + 1);
                }
            }
            if let Some(also) = also_move {
                set_targets(row, also);
                row[action::n_also] = also.len() as i16;
            }
        }
        Action::Hide { card_id, battlefield_id, alternative_cost, .. } => {
            set_source(row, card_id);
            row[action::dest_kind] = 2;
            row[action::dest_slot] = slot_of(state, battlefield_id).map_or(0, |s| s as i16 + 1);
            row[action::alt_cost] = i16::from(alternative_cost.is_some());
        }
        Action::Decide { targets, perform, .. } => {
            let targets = targets.as_deref().unwrap_or(&[]);
            set_targets(row, targets);
            row[action::perform] = perform.map_or(0, |b| if b { 1 } else { 2 });
            if let (Some(first), Some(pending)) = (targets.first(), &state.pending) {
                let (.., legal) = prompt_summary(&pending.prompt);
                row[action::legal_pos] = legal.iter().position(|x| x == first).map_or(0, |p| p as i16 + 1);
            }
            if let Some(DecisionPrompt::ChooseMode { .. }) = state.pending.as_ref().map(|p| &p.prompt) {
                row[action::mode] = targets.first().and_then(|t| t.parse::<i16>().ok()).map_or(0, |m| m + 1);
            }
        }
        Action::PassPriority { .. } | Action::PassFocus { .. } | Action::EndTurn { .. } | Action::DrawCard { .. } | Action::Concede { .. } => {}
    }
}

/// Which card each hidden row really is: a **training label** for the hidden-card
/// head, never an input. `out` is `[HIDDEN_CAP]` table rows, 0 past the last row.
pub fn hidden_truth(table: &ObsCards, state: &GameState, me: PlayerId, memory: &ObsMemory, out: &mut [i16]) {
    out.fill(CARD_NONE);
    let look = may_look(state, me);
    for (at, row) in hidden_rows(state, me, memory, look).into_iter().enumerate().take(HIDDEN_CAP) {
        if let Some(id) = row.id {
            out[at] = table.row_of(state, &id);
        }
    }
}

/// What a move was, for a label on the opponent's-next-action head: (verb, card).
pub fn move_summary(table: &ObsCards, state: &GameState, m: &Move) -> (i16, i16) {
    let (last, _) = m.actions.split_last().expect("a move has an action");
    let id = match last {
        Action::PlayUnitFromHand { card_id, .. } | Action::PlaySpell { card_id, .. } | Action::StandardMove { card_id, .. } | Action::Hide { card_id, .. } => Some(card_id),
        Action::ActivateAbility { source_id, .. } => Some(source_id),
        _ => None,
    };
    (verb_index(m.kind), id.map_or(CARD_NONE, |id| table.row_of(state, id)))
}

/// A helper the tests and the labels share: what the state calls this seat.
pub fn seat_key(p: PlayerId) -> &'static str {
    player_key(&p)
}
