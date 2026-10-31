//! Sampling worlds (plan/PLAN.md B6, step 1): from a real state and a seat, full
//! states that seat cannot tell from the real one, built without reading what it
//! cannot see.
//!
//! This goes in two steps, and the split is the guard against a leak:
//!
//! 1. [`skeleton`] reads the real state and keeps only what the seat may know. The
//!    opponent's hidden hand cards become placeholders by position, their deck and
//!    rune deck become sizes, their facedown cards placeholders, the seat's own
//!    decks are sorted, and every card of theirs the seat has never been able to
//!    read leaves `state.cards`. `tests/search_leak.rs` holds two states that differ
//!    only in secrets to the same skeleton, and no hidden id may survive in it.
//! 2. [`sample_world`] fills a skeleton from a seed. It cannot read anything else.
//!
//! **What counts as seen**: `ObsMemory::seen_by`, every card that has been in a public
//! zone or revealed, wherever it has gone since. One that has gone back into a hidden
//! place stays in the list and goes to a random hidden place (`Skeleton::forced`), since
//! where it went is what the seat does not know.
//!
//! **The list**: public and forced cards are locked in. The rest comes from the decklist
//! head, or for [`Heads`] of `None` from `randomDeck`'s recipe with those locked in, always
//! under R103's limits: at most three of a name (one if unique, any of a Spiderling), at
//! most three signature cards, inside the Legend's domains, 40 in all if nothing has left
//! the game. **The rune deck** has no head: the unseen ones are a split of the Legend's
//! domains, 4 to 8 of the first like `randomDeck`, past what is already showing.

use std::collections::{HashMap, HashSet};

use rb_core::{shuffle, Rng};
use rb_data::{CardInstance, CardType, Domain, FxBuild, GameState, Keyword, PlayerId, Shared, Str};
use rb_engine::builders::basic_rune;
use rb_engine::hidden::every_facedown;
use rb_engine::state::{domain_key, player_key};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use crate::deck::{copy_cap, RUNES};
use crate::moves::base_id;
use crate::obs::{may_look, prompt_cards, ObsCards, ObsMemory};
use crate::pool::{identity_of, is_main_deck_card, is_signature, Pool};

use super::fxhash::Fx128;

/// Copy numbers of a sampled card start here, past anything `copies` hands out.
const WORLD_COPY: usize = 101;
/// The first domain's runes in a list, as `randomDeck` draws them.
const RUNE_SPLIT: std::ops::RangeInclusive<i64> = 4..=8;

/// A facedown card of the opponent's: where it is, and what it is if the seat knows.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FaceSlot {
    pub battlefield: Str,
    /// Its place in `facedown_extra`, or `None` for the zone's first card.
    pub extra: Option<usize>,
    pub visible: Option<Str>,
}

/// A hidden row of the observation, by what it stands for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum HiddenSlot {
    Hand(usize),
    Face(usize),
}

/// What the head gave the card behind each hidden row and the copies in the list, as logits.
#[derive(Debug, Clone, Copy)]
pub struct Heads<'a> {
    /// `[hidden_rows, cards]`.
    pub hidden: &'a [f32],
    pub hidden_rows: usize,
    pub cards: usize,
    /// `[cards, 5]`: copies 0, 1, 2, 3, and 4 or more.
    pub deck: &'a [f32],
}

impl Heads<'_> {
    fn hidden_logit(&self, row_of_hidden: usize, card: i16) -> Option<f64> {
        if row_of_hidden >= self.hidden_rows || card < 0 || card as usize >= self.cards {
            return None;
        }
        Some(f64::from(self.hidden[row_of_hidden * self.cards + card as usize]))
    }

    /// P(copies = k), k from 0 to 4, for a table row.
    fn copies(&self, card: i16) -> [f64; 5] {
        let mut p = [0.2; 5];
        if card < 0 || card as usize >= self.cards {
            return p;
        }
        let at = card as usize * 5;
        let row = &self.deck[at..at + 5];
        let top = row.iter().fold(f32::NEG_INFINITY, |a, &b| a.max(b));
        let mut sum = 0.0;
        for (i, &x) in row.iter().enumerate() {
            p[i] = (f64::from(x) - f64::from(top)).exp();
            sum += p[i];
        }
        p.iter_mut().for_each(|v| *v /= sum);
        p
    }
}

/// P(one more copy | at least `n`): how much the list head wants another.
fn hazard(p: &[f64; 5], n: i64) -> f64 {
    if n >= 4 {
        return (p[4] * 0.5).max(1e-4);
    }
    let at = n.max(0) as usize;
    let tail: f64 = p[at + 1..].iter().sum();
    let here = tail + p[at];
    if here <= 0.0 {
        1e-4
    } else {
        (tail / here).max(1e-4)
    }
}

fn pick_weighted(weights: &[f64], r: &mut Rng) -> Option<usize> {
    let sum: f64 = weights.iter().sum();
    if sum.is_nan() || sum <= 0.0 {
        return None;
    }
    let mut t = r.next_f64() * sum;
    let mut last = None;
    for (i, &w) in weights.iter().enumerate() {
        if w > 0.0 {
            last = Some(i);
            t -= w;
            if t <= 0.0 {
                return Some(i);
            }
        }
    }
    last
}

/// Everything a seat may know about a state, and nothing else. See the module's top.
#[derive(Debug, Clone)]
pub struct Skeleton {
    pub me: PlayerId,
    pub opp: PlayerId,
    /// With the placeholders in it: not a state the engine can read.
    pub state: GameState,
    pub memory: ObsMemory,
    /// Their hand by position: the card if the seat knows it.
    pub hand: Vec<Option<Str>>,
    pub faces: Vec<FaceSlot>,
    /// The observation's `hidden` rows in order, which the hidden-card head scores.
    pub hidden_order: Vec<HiddenSlot>,
    pub deck_len: usize,
    pub rune_deck_len: usize,
    /// Their main-deck cards in a place the seat can see, sorted.
    pub public_main: Vec<Str>,
    /// Their main-deck cards the seat has seen, now somewhere it cannot, sorted.
    pub forced: Vec<Str>,
    /// As `forced`, for runes.
    pub forced_runes: Vec<Str>,
    /// The seat's own decks' contents, sorted: the real order is gone.
    pub my_deck: Vec<Str>,
    pub my_runes: Vec<Str>,
    /// Whether a list outside the hand and decks names a hidden card by placeholder.
    pub has_refs: bool,
    legend: Option<&'static CardInstance>,
}

/// One sampled world: a state the engine can play, and its memory.
#[derive(Debug, Clone)]
pub struct World {
    pub state: GameState,
    pub memory: ObsMemory,
}

/// Walk a JSON value, replacing every id `map` knows and those before a `#` in a key
/// (`triggeredThisTurn`). True if anything changed.
fn rewrite(value: &mut Value, map: &dyn Fn(&str) -> Option<Str>) -> bool {
    match value {
        Value::String(s) => match map(s) {
            Some(to) => {
                *s = to.as_str().to_owned();
                true
            }
            None => false,
        },
        Value::Array(items) => {
            let mut changed = false;
            for item in items {
                changed |= rewrite(item, map);
            }
            changed
        }
        Value::Object(fields) => {
            let mut changed = false;
            for (_, item) in fields.iter_mut() {
                changed |= rewrite(item, map);
            }
            if fields.keys().any(|k| map(k.split('#').next().unwrap_or(k)).is_some()) {
                let old = std::mem::take(fields);
                for (key, item) in old {
                    let (head, tail) = key.split_once('#').map_or((key.as_str(), None), |(a, b)| (a, Some(b)));
                    let new = match (map(head), tail) {
                        (Some(to), Some(tail)) => format!("{to}#{tail}"),
                        (Some(to), None) => to.as_str().to_owned(),
                        (None, _) => key.clone(),
                    };
                    fields.insert(new, item);
                }
                changed = true;
            }
            changed
        }
        _ => false,
    }
}

fn rewrite_field<T: Serialize + DeserializeOwned>(field: &mut T, map: &dyn Fn(&str) -> Option<Str>) -> bool {
    let mut value = serde_json::to_value(&*field).expect("a state field serializes");
    if !rewrite(&mut value, map) {
        return false;
    }
    *field = serde_json::from_value(value).expect("a state field reads back");
    true
}

/// The lists outside hands and decks that could name a hidden card: a target on the
/// chain, a modifier on a card in hand, a prompt's options. No others do in played
/// games, which `tests/search_leak.rs` checks by looking for hidden ids in the whole state.
fn rewrite_refs(s: &mut GameState, map: &dyn Fn(&str) -> Option<Str>) -> bool {
    let mut changed = false;
    if !s.chain.is_empty() {
        changed |= rewrite_field(&mut s.chain, map);
    }
    if !s.modifiers.is_empty() {
        changed |= rewrite_field(&mut s.modifiers, map);
    }
    if !s.delayed.is_empty() {
        changed |= rewrite_field(&mut s.delayed, map);
    }
    if !s.tasks.is_empty() {
        changed |= rewrite_field(&mut s.tasks, map);
    }
    if s.pending.is_some() {
        changed |= rewrite_field(&mut s.pending, map);
    }
    if !s.damage_replacements.is_empty() {
        changed |= rewrite_field(&mut s.damage_replacements, map);
    }
    if !s.triggered_this_turn.is_empty() {
        changed |= rewrite_field(&mut s.triggered_this_turn, map);
    }
    if s.spell_owners.is_some() {
        changed |= rewrite_field(&mut s.spell_owners, map);
    }
    changed
}

fn sorted(mut ids: Vec<Str>) -> Vec<Str> {
    ids.sort_unstable_by(|a, b| a.as_str().cmp(b.as_str()));
    ids
}

/// What `me` may know of `state`: see the module's top. `memory` is this game's.
pub fn skeleton(state: &GameState, me: PlayerId, memory: &ObsMemory) -> Skeleton {
    let opp = state.turn_order.iter().copied().find(|p| *p != me).unwrap_or(me);
    let (my_key, opp_key) = (player_key(&me), player_key(&opp));
    let my = &state.players[my_key];
    let their = &state.players[opp_key];
    let prefix = format!("{opp_key}-");
    let look = may_look(state, me);

    let mut seen: HashSet<Str, FxBuild> = memory.seen_by(me).collect();
    let known = memory.known_in_hand(opp);
    let hand: Vec<Option<Str>> = their.hand.iter().map(|id| known.contains(id).then_some(*id)).collect();

    let everything_down = if state.facedown.is_empty() && state.facedown_extra.is_none() { Vec::new() } else { every_facedown(state) };
    let mut faces: Vec<FaceSlot> = Vec::new();
    let mut at_battlefield: Vec<Str> = Vec::new();
    let mut hidden_faces: Vec<Str> = Vec::new();
    for entry in &everything_down {
        let index = at_battlefield.iter().filter(|b| **b == entry.battlefield_id).count();
        at_battlefield.push(entry.battlefield_id);
        if entry.controller != opp {
            continue;
        }
        // A zone's first card is in `facedown` unless only extras are left there.
        let in_first = state.facedown.contains_key(entry.battlefield_id.as_str());
        let extra = if in_first { index.checked_sub(1) } else { Some(index) };
        let visible = (look || seen.contains(&entry.card_id)).then_some(entry.card_id);
        if visible.is_none() {
            hidden_faces.push(entry.card_id);
        }
        faces.push(FaceSlot { battlefield: entry.battlefield_id, extra, visible });
    }

    // The rows of `obs::hidden_rows`: positions and turns, then facedown cards.
    let mut unseen = memory.unseen_hand(opp);
    unseen.sort_by_key(|&(position, since)| (since, position));
    let mut hidden_order: Vec<HiddenSlot> = unseen.iter().map(|&(position, _)| position).filter(|&p| hand.get(p).is_some_and(Option::is_none)).map(HiddenSlot::Hand).collect();
    for (p, slot) in hand.iter().enumerate() {
        if slot.is_none() && !hidden_order.contains(&HiddenSlot::Hand(p)) {
            hidden_order.push(HiddenSlot::Hand(p));
        }
    }
    if !look {
        hidden_order.extend((0..faces.len()).map(HiddenSlot::Face));
    }

    // Where the seat can see a card now. Everything else it has seen is forced.
    let mut located: HashSet<Str, FxBuild> = state.permanents.keys().copied().collect();
    for p in [my, their] {
        located.extend(p.trash.iter().copied());
        located.extend(p.banished.iter().copied());
    }
    located.extend(my.hand.iter().copied());
    located.extend(my.main_deck.iter().copied());
    located.extend(their.champion.iter().copied());
    located.extend(hand.iter().flatten().copied());
    located.extend(faces.iter().filter_map(|f| f.visible));
    located.extend(everything_down.iter().filter(|e| e.controller == me).map(|e| e.card_id));
    for item in state.chain.iter() {
        if let rb_data::ChainItem::Spell { card_id, .. } = item {
            located.insert(*card_id);
        }
    }

    seen.extend(located.iter().copied());
    seen.extend(state.revealed.iter().copied());
    seen.extend(their.chosen_champion.iter().copied());
    seen.extend(their.runes.iter().copied());
    if let Some(pending) = state.pending.as_ref().filter(|p| p.player == me) {
        seen.extend(prompt_cards(&pending.prompt).iter().copied());
    }

    let theirs_of_type = |want: &dyn Fn(&CardInstance) -> bool| -> Vec<Str> {
        // `seen` is a set: walk the table instead, so the order is the state's.
        state.cards.iter().filter(|(id, card)| id.as_str().starts_with(prefix.as_str()) && seen.contains(*id) && want(&***card)).map(|(id, _)| *id).collect()
    };
    let main_seen = theirs_of_type(&|c| is_main_deck_card(c));
    let public_main = sorted(main_seen.iter().copied().filter(|id| located.contains(id)).collect());
    let forced = sorted(main_seen.iter().copied().filter(|id| !located.contains(id)).collect());
    let forced_runes = sorted(theirs_of_type(&|c| c.r#type == CardType::Rune).into_iter().filter(|id| !their.runes.contains(id)).collect());

    // Which real ids stand for what the seat cannot read, wherever they are named.
    let mut stands_for: HashMap<&str, Str, FxBuild> = HashMap::default();
    for (p, id) in their.hand.iter().enumerate() {
        if hand[p].is_none() {
            stands_for.insert(id.as_str(), placeholder("__h", p));
        }
    }
    let mut hidden_index = 0;
    for (i, face) in faces.iter().enumerate() {
        if face.visible.is_none() {
            stands_for.insert(hidden_faces[hidden_index].as_str(), placeholder("__f", i));
            hidden_index += 1;
        }
    }
    for id in their.main_deck.iter().chain(their.rune_deck.iter()) {
        if !seen.contains(id) {
            stands_for.insert(id.as_str(), Str::from("__x0"));
        }
    }

    let mut s = state.clone();
    {
        let p = s.players.get_mut(opp_key).expect("the opponent's seat");
        p.hand = hand.iter().enumerate().map(|(i, slot)| slot.unwrap_or_else(|| placeholder("__h", i))).collect::<Vec<_>>().into();
        p.main_deck = Vec::new().into();
        p.rune_deck = Vec::new().into();
        // What they drew this turn is a list to count and compare to the card being drawn.
        if let Some(drawn) = p.drawn_this_turn.as_mut() {
            for (i, id) in drawn.iter_mut().enumerate() {
                if !seen.contains(id) {
                    *id = placeholder("__d", i);
                }
            }
        }
        // Private to its owner until added (R103.1, view.ts).
        p.chosen_legends = None;
    }
    {
        let p = s.players.get_mut(my_key).expect("my seat");
        p.main_deck = sorted(my.main_deck.to_vec()).into();
        p.rune_deck = sorted(my.rune_deck.to_vec()).into();
    }
    for (i, face) in faces.iter().enumerate() {
        set_face(&mut s, face, face.visible.unwrap_or_else(|| placeholder("__f", i)));
    }
    s.cards.retain(|id, card| {
        if !id.as_str().starts_with(prefix.as_str()) || card.is_token.is_some() {
            return true;
        }
        match card.r#type {
            CardType::Unit | CardType::Spell | CardType::Gear | CardType::Rune => seen.contains(id),
            CardType::Battlefield => state.battlefields.contains_key(id.as_str()) || seen.contains(id),
            CardType::Legend => their.legend == Some(*id) || their.added_legends.iter().flatten().any(|l| l.card_id == *id) || seen.contains(id),
        }
    });
    let has_refs = rewrite_refs(&mut s, &|id| stands_for.get(id).copied());

    let legend = their.legend.and_then(|id| Pool::standard().get(base_id(&id)));
    Skeleton {
        me,
        opp,
        state: s,
        memory: memory.without_secrets_of(opp),
        hand,
        faces,
        hidden_order,
        deck_len: their.main_deck.len(),
        rune_deck_len: their.rune_deck.len(),
        public_main,
        forced,
        forced_runes,
        my_deck: sorted(my.main_deck.to_vec()),
        my_runes: sorted(my.rune_deck.to_vec()),
        has_refs,
        legend,
    }
}

fn placeholder(kind: &str, at: usize) -> Str {
    Str::from(format!("{kind}{at}"))
}

fn set_face(s: &mut GameState, face: &FaceSlot, id: Str) {
    match face.extra {
        None => {
            if let Some(entry) = s.facedown.get_mut(face.battlefield.as_str()) {
                entry.card_id = id;
            }
        }
        Some(k) => {
            if let Some(entry) = s.facedown_extra.as_mut().and_then(|e| e.get_mut(face.battlefield.as_str())).and_then(|list| list.get_mut(k)) {
                entry.card_id = id;
            }
        }
    }
}

impl Skeleton {
    /// A hash of everything here. Two states a seat cannot tell apart hash the same.
    pub fn public_hash(&self) -> u128 {
        let mut h = Fx128::default();
        serde_json::to_writer(&mut h, &self.state).expect("a state serializes");
        serde_json::to_writer(&mut h, &(&self.hand, &self.faces, &self.hidden_order, self.deck_len, self.rune_deck_len)).expect("a skeleton serializes");
        serde_json::to_writer(&mut h, &(&self.public_main, &self.forced, &self.forced_runes, &self.my_deck, &self.my_runes)).expect("a skeleton serializes");
        let memory = format!("{:?}", self.memory);
        std::io::Write::write_all(&mut h, memory.as_bytes()).expect("a hash takes anything");
        h.finish128()
    }

    /// Cards in hidden places: hand, facedown and deck.
    pub fn hidden_slots(&self) -> usize {
        self.hand.iter().filter(|s| s.is_none()).count() + self.faces.iter().filter(|f| f.visible.is_none()).count() + self.deck_len
    }

    fn name_of(&self, id: Str) -> Option<Str> {
        self.state.cards.get(id.as_str()).map(|c| c.name)
    }
}

/// What a list holds so far, by name, with R103's limits.
struct ListSoFar {
    counts: HashMap<Str, i64, FxBuild>,
    signatures: i64,
}

impl ListSoFar {
    fn count(&self, c: &CardInstance) -> i64 {
        self.counts.get(&c.name).copied().unwrap_or(0)
    }

    fn can_add(&self, c: &CardInstance) -> bool {
        self.count(c) < copy_cap(c) && (!is_signature(c) || self.signatures < 3)
    }

    fn add(&mut self, c: &CardInstance) {
        *self.counts.entry(c.name).or_insert(0) += 1;
        self.signatures += i64::from(is_signature(c));
    }
}

/// `need` more cards for the list, from the head or `randomDeck`'s recipe.
fn sample_rest(list: &mut ListSoFar, eligible: &[&'static CardInstance], need: usize, heads: Option<&Heads<'_>>, r: &mut Rng) -> Vec<&'static CardInstance> {
    let table = ObsCards::standard();
    let mut out: Vec<&'static CardInstance> = Vec::with_capacity(need);
    match heads {
        Some(heads) => {
            // Each card's copies drawn alone, in a random order so that no card is
            // favoured when the draws come to more than fit.
            for c in shuffle(eligible, r) {
                if out.len() >= need {
                    break;
                }
                let p = heads.copies(table.row_of_name(c.name));
                let have = list.count(c);
                let mut weights = [0.0; 5];
                for k in 0..5i64 {
                    weights[k as usize] = if k < have { 0.0 } else { p[k as usize] };
                }
                let Some(want) = pick_weighted(&weights, r) else { continue };
                for _ in have..want as i64 {
                    if out.len() < need && list.can_add(c) {
                        list.add(c);
                        out.push(c);
                    }
                }
            }
            // Too few: another copy, as much as the head wants it.
            while out.len() < need {
                let weights: Vec<f64> = eligible.iter().map(|c| if list.can_add(c) { hazard(&heads.copies(table.row_of_name(c.name)), list.count(c)) } else { 0.0 }).collect();
                let Some(at) = pick_weighted(&weights, r) else { break };
                list.add(eligible[at]);
                out.push(eligible[at]);
            }
        }
        None => {
            // Distinct names first, then more of what is there: `randomDeck`.
            let take = 12 + r.below(6);
            for c in shuffle(eligible, r).into_iter().take(take) {
                if out.len() < need && list.can_add(c) {
                    list.add(c);
                    out.push(c);
                }
            }
            let mut guard = 0;
            while out.len() < need && guard < 2000 {
                guard += 1;
                let from_list = !out.is_empty() && r.next_f64() < 0.5;
                let c = if from_list { out[r.below(out.len())] } else { eligible[r.below(eligible.len())] };
                if list.can_add(c) {
                    list.add(c);
                    out.push(c);
                }
            }
        }
    }
    // Only if the limits left too little room: anything legal in order, then anything.
    for c in eligible {
        while out.len() < need && list.can_add(c) {
            list.add(c);
            out.push(c);
        }
    }
    out
}

/// A deck card for a hidden place: an id the seat has seen, or a sampled card.
#[derive(Clone, Copy)]
struct Hidden {
    id: Str,
    row: i16,
}

/// Fill a skeleton from `seed`: a state the engine can play.
pub fn sample_world(sk: &Skeleton, seed: i64, heads: Option<&Heads<'_>>) -> World {
    let mut r = Rng::new(seed);
    let table = ObsCards::standard();
    let opp_key = player_key(&sk.opp);
    let my_key = player_key(&sk.me);
    let eligible: Vec<&'static CardInstance> = sk.legend.map_or_else(Vec::new, |legend| Pool::standard().eligible_main(legend));

    let mut list = ListSoFar { counts: HashMap::default(), signatures: 0 };
    let mut rows: Vec<i16> = Vec::with_capacity(40);
    for id in sk.public_main.iter().chain(sk.forced.iter()) {
        if let Some(c) = sk.state.cards.get(id.as_str()) {
            list.add(c);
            rows.push(table.row_of_name(c.name));
        }
    }

    let mut s = sk.state.clone();
    let mut memory = sk.memory.clone();
    let slots = sk.hidden_slots();
    let forced_here = sk.forced.len().min(slots);
    let mut need = slots - forced_here;

    // A new id per sampled card, and its copy for the state's table.
    let mut next_copy: HashMap<&'static str, usize, FxBuild> = HashMap::default();
    let mut new_cards: Vec<CardInstance> = Vec::with_capacity(need);
    let mut instance = |c: &'static CardInstance, new_cards: &mut Vec<CardInstance>| -> Hidden {
        let at = next_copy.entry(c.id.as_str()).or_insert(WORLD_COPY);
        let mut copy = c.clone();
        copy.id = Str::from(format!("{opp_key}-{}-{at}", c.id));
        *at += 1;
        let id = copy.id;
        new_cards.push(copy);
        Hidden { id, row: table.row_of_name(c.name) }
    };

    // Facedown first: only a card with [Hidden] gets there by the Hide action (R811).
    let hidden_row_of_face = |face: usize| sk.hidden_order.iter().position(|slot| *slot == HiddenSlot::Face(face));
    let mut face_cards: Vec<Option<Hidden>> = vec![None; sk.faces.len()];
    let can_hide: Vec<&'static CardInstance> = eligible.iter().copied().filter(|c| c.keywords.contains(&Keyword::Hidden)).collect();
    for (i, face) in sk.faces.iter().enumerate() {
        if face.visible.is_some() || need == 0 {
            continue;
        }
        let weights: Vec<f64> = can_hide
            .iter()
            .map(|c| {
                if !list.can_add(c) {
                    return 0.0;
                }
                let row = table.row_of_name(c.name);
                match (heads, hidden_row_of_face(i)) {
                    (Some(h), Some(at)) => h.hidden_logit(at, row).map_or(1.0, |l| l.clamp(-30.0, 30.0).exp()) * hazard(&h.copies(row), list.count(c)),
                    (Some(h), None) => hazard(&h.copies(row), list.count(c)),
                    (None, _) => 1.0,
                }
            })
            .collect();
        if let Some(at) = pick_weighted(&weights, &mut r) {
            let c = can_hide[at];
            list.add(c);
            rows.push(table.row_of_name(c.name));
            face_cards[i] = Some(instance(c, &mut new_cards));
            need -= 1;
        }
    }

    let rest = sample_rest(&mut list, &eligible, need, heads, &mut r);
    let mut pool: Vec<Hidden> = Vec::with_capacity(slots);
    for id in sk.forced.iter().take(forced_here) {
        pool.push(Hidden { id: *id, row: sk.name_of(*id).map_or(crate::obs::CARD_UNKNOWN, |n| table.row_of_name(n)) });
    }
    for c in rest {
        rows.push(table.row_of_name(c.name));
        pool.push(instance(c, &mut new_cards));
    }

    // Each hidden row in the observation's order, as far as the head has a view on it.
    let mut hand_ids: Vec<Str> = sk.hand.iter().map(|slot| slot.unwrap_or_default()).collect();
    for (row_at, slot) in sk.hidden_order.iter().enumerate() {
        match *slot {
            HiddenSlot::Hand(p) => {
                let weights: Vec<f64> = pool.iter().map(|h| heads.and_then(|heads| heads.hidden_logit(row_at, h.row)).map_or(1.0, |l| l.clamp(-30.0, 30.0).exp())).collect();
                if let Some(at) = pick_weighted(&weights, &mut r) {
                    hand_ids[p] = pool.remove(at).id;
                }
            }
            HiddenSlot::Face(i) => {
                if sk.faces[i].visible.is_none() && face_cards[i].is_none() && !pool.is_empty() {
                    face_cards[i] = Some(pool.remove(r.below(pool.len())));
                }
            }
        }
    }
    for (i, face) in sk.faces.iter().enumerate() {
        if face.visible.is_none() && face_cards[i].is_none() && !pool.is_empty() {
            face_cards[i] = Some(pool.remove(r.below(pool.len())));
        }
    }
    for id in hand_ids.iter_mut().filter(|id| id.is_empty()) {
        if !pool.is_empty() {
            *id = pool.remove(r.below(pool.len())).id;
        }
    }
    let deck_ids: Vec<Str> = shuffle(&pool, &mut r).into_iter().map(|h| h.id).collect();

    // The rune deck: what has shown, and a split of their domains for the rest.
    let identity: Vec<Domain> = sk.legend.map_or_else(Vec::new, |legend| identity_of(legend).to_vec());
    let domain_of = |id: &Str| sk.state.cards.get(id.as_str()).and_then(|c| c.domain);
    let mut showing = [0i64; 2];
    let their = &sk.state.players[opp_key];
    for id in their.runes.iter().chain(sk.forced_runes.iter()) {
        if let Some(at) = domain_of(id).and_then(|d| identity.iter().position(|x| *x == d)) {
            if at < 2 {
                showing[at] += 1;
            }
        }
    }
    let feasible: Vec<i64> = RUNE_SPLIT.filter(|first| *first >= showing[0] && RUNES - *first >= showing[1]).collect();
    let first = if identity.len() < 2 {
        RUNES
    } else if feasible.is_empty() {
        showing[0].max(RUNES - showing[1]).min(RUNES)
    } else {
        feasible[r.below(feasible.len())]
    };
    let forced_runes = sk.forced_runes.len().min(sk.rune_deck_len);
    let rune_need = sk.rune_deck_len - forced_runes;
    let mut domains: Vec<Domain> = Vec::with_capacity(rune_need);
    if let Some(&one) = identity.first() {
        let two = identity.get(1).copied().unwrap_or(one);
        domains.extend(std::iter::repeat_n(one, (first - showing[0]).max(0) as usize));
        domains.extend(std::iter::repeat_n(two, (RUNES - first - showing[1]).max(0) as usize));
        while domains.len() < rune_need {
            domains.push(if r.next_f64() < 0.5 { one } else { two });
        }
    } else {
        domains.resize(rune_need, Domain::Fury);
    }
    let domains = shuffle(&domains, &mut r);
    let mut rune_ids: Vec<Str> = sk.forced_runes.iter().take(forced_runes).copied().collect();
    let mut rune_copy: HashMap<Domain, usize> = HashMap::new();
    for domain in domains.into_iter().take(rune_need) {
        let at = rune_copy.entry(domain).or_insert(WORLD_COPY);
        let rune = basic_rune(&format!("{opp_key}-{}-{at}", domain_key(&domain)), &domain);
        *at += 1;
        rune_ids.push(rune.id);
        new_cards.push(rune);
    }
    let rune_ids = shuffle(&rune_ids, &mut r);

    // The seat's own decks: same cards, never the real order.
    let my_deck = shuffle(&sk.my_deck, &mut r);
    let my_runes = shuffle(&sk.my_runes, &mut r);

    {
        let cards = &mut s.cards;
        for card in new_cards {
            cards.insert(card.id, Shared::new(card));
        }
    }
    {
        let p = s.players.get_mut(opp_key).expect("the opponent's seat");
        p.hand = hand_ids.clone().into();
        p.main_deck = deck_ids.clone().into();
        p.rune_deck = rune_ids.into();
    }
    {
        let p = s.players.get_mut(my_key).expect("my seat");
        p.main_deck = my_deck.into();
        p.rune_deck = my_runes.into();
    }
    for (i, face) in sk.faces.iter().enumerate() {
        if let Some(h) = face_cards[i] {
            set_face(&mut s, face, h.id);
        }
    }
    if sk.has_refs {
        let first_deck = deck_ids.first().copied();
        rewrite_refs(&mut s, &|id: &str| {
            if !id.starts_with("__") {
                return None;
            }
            if let Some(at) = id.strip_prefix("__h").and_then(|n| n.parse::<usize>().ok()) {
                return hand_ids.get(at).copied();
            }
            if let Some(at) = id.strip_prefix("__f").and_then(|n| n.parse::<usize>().ok()) {
                return face_cards.get(at).copied().flatten().map(|h| h.id);
            }
            if id == "__x0" {
                return first_deck;
            }
            None
        });
    }

    rows.sort_unstable();
    let mut decklist: Vec<(i16, i16)> = Vec::new();
    for row in rows {
        match decklist.last_mut() {
            Some(last) if last.0 == row => last.1 += 1,
            _ => decklist.push((row, 1)),
        }
    }
    memory.fill_seat(sk.opp, &hand_ids, decklist);
    World { state: s, memory }
}
