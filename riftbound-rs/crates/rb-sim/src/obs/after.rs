//! What each legal move leads to, as arrays (`port/OBS.md`, "After-state"). The old
//! network reads every move's next position, settled (`policy.rs`, `move_row`), which the
//! action token alone does not say.
//!
//! **The real next state knows what the seat does not.** Resolving a move there draws the
//! true top card and reveals the true deck order. So nothing here ever resolves a move on
//! the real state: [`public_view`] first turns every card the seat cannot read into a
//! blank, keeping only how many there are, and the moves are played on that. Whatever
//! comes out is a function of what the seat could know, and `tests/obs_hidden.rs` holds
//! it to that byte for byte. A card a move draws is a blank in hand: an unknown card. An
//! effect that asks what the top card is finds no unit and no spell there, whatever the
//! real one is.
//!
//! The engine has no random numbers past the deal (`deck.rs`, the only shuffle), so a
//! state carries no stream a move could read ahead on.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;

use rb_data::{Action, ActionResult, CardInstance, ChainItem, Designation, Duration, FxBuild, GameState, Location, PlayerId, Shared, Str};
use rb_engine::actions::apply_action;
use rb_engine::hidden::every_facedown;
use rb_engine::layers::{controller_of, expire_modifiers, is_unit, keywords_of, might_of};
use rb_engine::state::player_key;

use super::cards::{domain_index, keyword_mask};
use super::{after_card, after_row, is_mine, may_look, other, phase_index, prompt_summary, relation, slot_of, small, GameObs, ObsCards, ObsMemory, Refs, ACTION_CAP, AFTER_CARD_CAP, AFTER_CARD_PER_MOVE, BATTLEFIELD_CAP, REF_NONE, T_AFTER, T_AFTER_CARD, T_AFTER_NOW, ZONE_BANISHED, ZONE_BASE, ZONE_BATTLEFIELD, ZONE_CHAIN, ZONE_FACEDOWN, ZONE_HAND, ZONE_TRASH};
use crate::features::{features, N_FEATURES};
use crate::moves::Move;
use crate::settle::settle;

/// What a card the seat cannot read is called. It is on no row of the table, so its row
/// is `CARD_UNKNOWN`.
pub const BLANK_NAME: &str = "<unknown>";
/// The old features' reals, to the nearest 512th: they run from 0 to about 3, and a
/// column at the very most reads 64.
pub const FEATURE_SCALE: f64 = 512.0;
/// Columns per battlefield in `after_row`.
const BF_COLUMNS: usize = (after_row::bf1_controller_me) - (after_row::bf0_controller_me);

/// A card nobody can read: no abilities, no type a rule asks about, and too dear to count as
/// affordable. A rune in the type field because nothing in a hand or deck asks after runes.
fn blank_template() -> &'static CardInstance {
    static TEMPLATE: OnceLock<CardInstance> = OnceLock::new();
    TEMPLATE.get_or_init(|| {
        serde_json::from_value(serde_json::json!({
            "id": "",
            "name": BLANK_NAME,
            "type": "rune",
            "cost": {"energy": 99, "power": {}, "anyPower": 0},
            "domain": "fury",
            "abilities": [],
            "keywords": [],
        }))
        .expect("a blank card parses")
    })
}

thread_local! {
    /// One blank per card id, on each thread: ids repeat from decision to decision.
    static BLANKS: RefCell<HashMap<Str, Shared<CardInstance>, FxBuild>> = RefCell::new(HashMap::default());
}

fn blank_of(id: Str) -> Shared<CardInstance> {
    BLANKS.with(|blanks| {
        blanks
            .borrow_mut()
            .entry(id)
            .or_insert_with(|| {
                let mut card = blank_template().clone();
                card.id = id;
                Shared::new(card)
            })
            .clone()
    })
}

fn is_blank(state: &GameState, id: &str) -> bool {
    state.cards.get(id).is_some_and(|c| c.name.as_str() == BLANK_NAME)
}

/// The state as `me` can know it: **every card `me` may not read is a blank**, under its
/// own id and in its own place, so how many there are and where they stand stay true.
///
/// Blanked: both main decks and both rune decks (order and contents alike: the seat's own
/// list is known, but which of it comes next is not, and a move's draw must read as
/// unknown), the opponent's hand and their facedown cards, and the legends they chose.
/// Named still: what the seat has been shown, by a reveal, by its own prompt, by seeing a card
/// go to their hand, by a chain item's public source, or with Scuttle Crab's look.
pub fn public_view(state: &GameState, me: PlayerId, memory: &ObsMemory) -> GameState {
    let opp = other(state, me);
    let (Some(my), Some(their)) = (state.players.get(player_key(&me)), state.players.get(player_key(&opp))) else { return state.clone() };
    let mut shown: HashSet<Str, FxBuild> = HashSet::default();
    shown.extend(state.revealed.iter().copied());
    shown.extend(memory.known_in_hand(opp).iter().copied());
    if let Some(pending) = state.pending.as_ref().filter(|p| p.player == me) {
        let (.., legal) = prompt_summary(&pending.prompt);
        shown.extend(legal.iter().copied());
    }
    for item in state.chain.iter() {
        shown.insert(match item {
            ChainItem::Spell { card_id, .. } => *card_id,
            ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => *source_id,
        });
    }
    let mut view = state.clone();
    {
        let cards = &mut *view.cards;
        let mut blank = |ids: &[Str]| {
            for id in ids {
                if !shown.contains(id) {
                    if let Some(card) = cards.get_mut(id.as_str()) {
                        *card = blank_of(*id);
                    }
                }
            }
        };
        blank(&my.main_deck);
        blank(&my.rune_deck);
        blank(&their.main_deck);
        blank(&their.rune_deck);
        blank(&their.hand);
        if !may_look(state, me) && (!state.facedown.is_empty() || state.facedown_extra.is_some()) {
            let down: Vec<Str> = every_facedown(state).into_iter().filter(|f| f.controller == opp).map(|f| f.card_id).collect();
            blank(&down);
        }
    }
    if their.chosen_legends.is_some() {
        let mut seat = their.clone();
        seat.chosen_legends = None;
        view.players.insert(player_key(&opp).into(), seat);
    }
    view
}

/// A card as the seat reads it on the board, in hand or on the chain.
#[derive(Clone, Copy, PartialEq)]
struct Snap {
    id: Str,
    mine: bool,
    zone: i16,
    slot: i16,
    unit: bool,
    might: i64,
    damage: i64,
    exhausted: bool,
    stunned: bool,
    attacking: bool,
    keywords: u32,
}

fn snapshot(state: &GameState, me: PlayerId, out: &mut Vec<Snap>) {
    out.clear();
    for perm in state.permanents.values() {
        let id = perm.card_id;
        let Some(card) = state.cards.get(id.as_str()) else { continue };
        if card.r#type == rb_data::CardType::Battlefield {
            continue;
        }
        let (zone, slot) = match &perm.location {
            Location::Base { .. } => (ZONE_BASE, -1),
            Location::Battlefield { id: at } => (ZONE_BATTLEFIELD, slot_of(state, at).map_or(-1, |s| s as i16)),
        };
        let unit = is_unit(state, &id);
        out.push(Snap {
            id,
            mine: controller_of(state, &id) == me,
            zone,
            slot,
            unit,
            might: if unit { might_of(state, &id) } else { 0 },
            damage: perm.damage,
            exhausted: perm.exhausted,
            stunned: perm.stunned.is_some(),
            attacking: perm.designation == Some(Designation::Attacker),
            keywords: keyword_mask(&keywords_of(state, &id)),
        });
    }
    let plain = |id: Str, mine: bool, zone: i16, slot: i16| Snap { id, mine, zone, slot, unit: false, might: 0, damage: 0, exhausted: false, stunned: false, attacking: false, keywords: 0 };
    if let Some(my) = state.players.get(player_key(&me)) {
        for id in my.hand.iter() {
            if !is_blank(state, id) {
                out.push(plain(*id, true, ZONE_HAND, -1));
            }
        }
    }
    if !state.facedown.is_empty() || state.facedown_extra.is_some() {
        for entry in every_facedown(state) {
            out.push(plain(entry.card_id, entry.controller == me, ZONE_FACEDOWN, slot_of(state, &entry.battlefield_id).map_or(-1, |s| s as i16)));
        }
    }
    for item in state.chain.iter() {
        if let ChainItem::Spell { card_id, controller, .. } = item {
            out.push(plain(*card_id, *controller == me, ZONE_CHAIN, -1));
        }
    }
}

/// Where a card off the board stands, as the seat may say it: 0 is out of sight (a deck, or a
/// token gone).
fn place_of(state: &GameState, id: &Str) -> i16 {
    for p in state.players.values() {
        if p.trash.contains(id) {
            return ZONE_TRASH;
        }
        if p.banished.contains(id) {
            return ZONE_BANISHED;
        }
        if p.hand.contains(id) {
            return ZONE_HAND;
        }
    }
    0
}

/// One seat's position, in `after_row`'s columns: a move's row, or `after_now`.
fn summary(state: &GameState, me: PlayerId, row: &mut [i16]) {
    let opp = other(state, me);
    let (Some(my), Some(their)) = (state.players.get(player_key(&me)), state.players.get(player_key(&opp))) else { return };
    row[after_row::resolved] = 1;
    row[after_row::wins] = i16::from(state.winner == Some(me));
    row[after_row::loses] = i16::from(state.winner.is_some() && state.winner != Some(me));
    if let Some(pending) = &state.pending {
        row[after_row::pending_kind] = prompt_summary(&pending.prompt).0;
        row[after_row::pending_mine] = is_mine(pending.player, me);
    }
    row[after_row::turn_mine] = is_mine(state.turn.player, me);
    row[after_row::phase] = phase_index(state.turn.phase);
    row[after_row::chain_depth] = state.chain.len() as i16;
    if let Some(showdown) = &state.showdown {
        row[after_row::showdown] = if showdown.combat.is_some() { 2 } else { 1 };
        row[after_row::showdown_slot] = slot_of(state, &showdown.battlefield_id).map_or(0, |s| s as i16 + 1);
    }
    row[after_row::priority_mine] = i16::from(state.priority == Some(me));
    row[after_row::points_me] = small(my.points);
    row[after_row::points_opp] = small(their.points);
    row[after_row::hand_me] = my.hand.len() as i16;
    row[after_row::hand_unknown] = my.hand.iter().filter(|id| is_blank(state, id)).count() as i16;
    row[after_row::hand_opp] = their.hand.len() as i16;
    row[after_row::deck_me] = my.main_deck.len() as i16;
    row[after_row::deck_opp] = their.main_deck.len() as i16;
    row[after_row::trash_me] = my.trash.len() as i16;
    row[after_row::trash_opp] = their.trash.len() as i16;
    row[after_row::runes_me] = my.runes.len() as i16;
    row[after_row::runes_opp] = their.runes.len() as i16;
    for (seat, column) in [(my, after_row::ready_me), (their, after_row::ready_opp)] {
        row[column] = seat.runes.iter().filter(|r| state.runes.get(r.as_str()).is_some_and(|x| !x.exhausted)).count() as i16;
    }
    for id in my.runes.iter() {
        if let Some(rune) = state.runes.get(id.as_str()).filter(|r| !r.exhausted) {
            row[after_row::ready_fury + domain_index(rune.domain)] += 1;
        }
    }
    let (mut energy, mut power) = (0i64, 0i64);
    for bucket in &my.rune_pool.buckets {
        energy += bucket.energy;
        power += bucket.universal_power + bucket.power.values().sum::<i64>();
    }
    row[after_row::pool_energy] = small(energy);
    row[after_row::pool_power] = small(power);

    // Each battlefield at rest, as the old features judge it, and as it stands right now.
    let rest_state;
    let rest = if state.showdown.is_none() && state.modifiers.iter().any(|m| m.duration == Duration::ThisTurn) {
        rest_state = expire_modifiers(state, &Duration::ThisTurn);
        &rest_state
    } else {
        state
    };
    for (slot, id) in state.battlefield_order.iter().enumerate().take(BATTLEFIELD_CAP) {
        let at = after_row::bf0_controller_me + slot * BF_COLUMNS;
        if let Some(bf) = state.battlefields.get(id.as_str()) {
            let controller = relation(bf.controller, me);
            let contested = relation(bf.contested_by, me);
            row[at + (after_row::bf0_controller_me - after_row::bf0_controller_me)] = i16::from(controller == 1);
            row[at + (after_row::bf0_controller_opp - after_row::bf0_controller_me)] = i16::from(controller == 2);
            row[at + (after_row::bf0_contested_me - after_row::bf0_controller_me)] = i16::from(contested == 1);
            row[at + (after_row::bf0_contested_opp - after_row::bf0_controller_me)] = i16::from(contested == 2);
        }
        if let Some(showdown) = state.showdown.as_ref().filter(|s| s.battlefield_id == *id) {
            row[at + (after_row::bf0_showdown - after_row::bf0_controller_me)] = if showdown.combat.is_some() { 2 } else { 1 };
        }
        row[at + (after_row::bf0_scored_me - after_row::bf0_controller_me)] = i16::from(my.scored_this_turn.contains(id));
        row[at + (after_row::bf0_scored_opp - after_row::bf0_controller_me)] = i16::from(their.scored_this_turn.contains(id));
    }
    for perm in state.permanents.values() {
        let Location::Battlefield { id: at } = &perm.location else { continue };
        let Some(slot) = slot_of(state, at).filter(|s| *s < BATTLEFIELD_CAP) else { continue };
        if !is_unit(state, &perm.card_id) {
            continue;
        }
        let base = after_row::bf0_controller_me + slot * BF_COLUMNS;
        let side = usize::from(controller_of(state, &perm.card_id) != me);
        row[base + (after_row::bf0_units_me - after_row::bf0_controller_me) + side] += 1;
        let might_live = might_of(state, &perm.card_id);
        let might_rest = if std::ptr::eq(rest, state) { might_live } else { might_of(rest, &perm.card_id) };
        row[base + (after_row::bf0_might_me - after_row::bf0_controller_me) + side] = small(i64::from(row[base + (after_row::bf0_might_me - after_row::bf0_controller_me) + side]) + might_rest);
        row[base + (after_row::bf0_live_might_me - after_row::bf0_controller_me) + side] = small(i64::from(row[base + (after_row::bf0_live_might_me - after_row::bf0_controller_me) + side]) + might_live);
        if !perm.exhausted {
            row[base + (after_row::bf0_ready_me - after_row::bf0_controller_me) + side] += 1;
        }
    }
    if !state.facedown.is_empty() || state.facedown_extra.is_some() {
        for entry in every_facedown(state) {
            if let Some(slot) = slot_of(state, &entry.battlefield_id).filter(|s| *s < BATTLEFIELD_CAP) {
                let base = after_row::bf0_controller_me + slot * BF_COLUMNS;
                row[base + (after_row::bf0_facedown_me - after_row::bf0_controller_me) + usize::from(entry.controller != me)] += 1;
            }
        }
    }

    // The old bot's own 59 numbers, so nothing it reads about a position is missing here.
    let old = features(state, me);
    for i in 0..N_FEATURES {
        row[after_row::f_bias + i] = (old[i] * FEATURE_SCALE).round().clamp(-32000.0, 32000.0) as i16;
    }
}

/// Play one move on the view, then let the dust settle as the old bot does. `None` if the
/// view refuses it: a move can name a card that is a blank here, and then this says nothing
/// about the move, which is itself public because the view is.
fn resolve(view: &GameState, actions: &[Action]) -> Option<(GameState, Option<PlayerId>)> {
    catch_unwind(AssertUnwindSafe(|| {
        let mut state = view.clone();
        for action in actions {
            match apply_action(&state, action) {
                ActionResult::Ok(ok) => state = ok.state,
                ActionResult::Rejected(_) => return None,
            }
        }
        let winner = state.winner;
        Some((settle(&state), winner))
    }))
    .ok()
    .flatten()
}

/// Fill the three after-state tables for this decision, moves resolved on [`public_view`].
pub fn encode_after(table: &'static ObsCards, state: &GameState, me: PlayerId, moves: &[Move], memory: &ObsMemory, refs: &Refs, out: &mut GameObs<'_>) {
    encode_after_from(table, &public_view(state, me, memory), me, moves, refs, out);
}

/// [`encode_after`] from a view already made. A test gives this the real state, which shows
/// that its swaps of hidden cards would change the bytes if the view let them through.
pub fn encode_after_from(table: &'static ObsCards, view: &GameState, me: PlayerId, moves: &[Move], refs: &Refs, out: &mut GameObs<'_>) {
    let n = moves.len().min(ACTION_CAP);
    for at in 0..n {
        out.row(T_AFTER, at);
    }
    // One legal move needs nobody's opinion: rows stay there to line up, resolved 0.
    if moves.len() < 2 {
        return;
    }
    summary(view, me, out.row(T_AFTER_NOW, 0));
    let mut now = Vec::with_capacity(32);
    snapshot(view, me, &mut now);
    let mut later = Vec::with_capacity(32);
    let mut written = 0usize;
    for (at, m) in moves.iter().enumerate().take(ACTION_CAP) {
        let Some((settled, next_winner)) = resolve(view, &m.actions) else { continue };
        snapshot(&settled, me, &mut later);
        let row = out.row(T_AFTER, at);
        summary(&settled, me, row);
        row[after_row::wins_next] = i16::from(next_winner == Some(me));
        row[after_row::loses_next] = i16::from(next_winner.is_some() && next_winner != Some(me));

        // What changed, cards that left the board first: a long list loses the small things.
        let mut rows: Vec<[i16; after_card::COUNT]> = Vec::new();
        let (mut left_me, mut left_might_me, mut left_opp, mut left_might_opp) = (0i64, 0i64, 0i64, 0i64);
        let make = |before: Option<&Snap>, after: Option<&Snap>, id: Str, from: i16, to: i16| -> [i16; after_card::COUNT] {
            let mut r = [0i16; after_card::COUNT];
            let reader = if after.is_some() { &settled } else { view };
            r[after_card::action_row] = at as i16;
            r[after_card::card_idx] = table.row_of(reader, &id);
            r[after_card::card_ref] = refs.get(&id).copied().unwrap_or(REF_NONE);
            r[after_card::mine] = i16::from(after.or(before).is_some_and(|s| s.mine));
            r[after_card::zone_from] = from;
            r[after_card::zone_to] = to;
            r[after_card::slot_to] = after.map_or(-1, |s| s.slot);
            let might = after.map_or(0, |s| s.might);
            r[after_card::might] = small(might);
            r[after_card::might_delta] = small(might - before.map_or(0, |s| s.might));
            if let Some(s) = after {
                r[after_card::damage] = small(s.damage);
                r[after_card::exhausted] = i16::from(s.exhausted);
                r[after_card::stunned] = i16::from(s.stunned);
                r[after_card::keyword_lo] = (s.keywords & 0xffff) as u16 as i16;
                r[after_card::keyword_hi] = (s.keywords >> 16) as u16 as i16;
            }
            r
        };
        let mut kept: Vec<[i16; after_card::COUNT]> = Vec::new();
        for before in &now {
            match later.iter().find(|s| s.id == before.id) {
                Some(after) if after == before => {}
                Some(after) => kept.push(make(Some(before), Some(after), before.id, before.zone, after.zone)),
                None => {
                    if matches!(before.zone, ZONE_BASE | ZONE_BATTLEFIELD) && before.unit {
                        if before.mine {
                            left_me += 1;
                            left_might_me += before.might;
                        } else {
                            left_opp += 1;
                            left_might_opp += before.might;
                        }
                    }
                    rows.push(make(Some(before), None, before.id, before.zone, place_of(&settled, &before.id)));
                }
            }
        }
        for after in &later {
            if !now.iter().any(|s| s.id == after.id) {
                kept.push(make(None, Some(after), after.id, place_of(view, &after.id), after.zone));
            }
        }
        rows.extend(kept);
        let row = out.row(T_AFTER, at);
        row[after_row::left_me] = small(left_me);
        row[after_row::left_might_me] = small(left_might_me);
        row[after_row::left_opp] = small(left_opp);
        row[after_row::left_might_opp] = small(left_might_opp);
        let room = AFTER_CARD_PER_MOVE.min(AFTER_CARD_CAP - written);
        row[after_row::cards_cut] = rows.len().saturating_sub(room) as i16;
        for r in rows.iter().take(room) {
            out.row(T_AFTER_CARD, written).copy_from_slice(r);
            written += 1;
        }
    }
}
