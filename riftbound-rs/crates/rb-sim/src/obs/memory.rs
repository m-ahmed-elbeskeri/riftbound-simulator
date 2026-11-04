//! What a seat remembers that the state does not hold: the last events, how long
//! each card has been in a hand, which cards in a hand the other seat has seen,
//! and each seat's own registered list. One [`ObsMemory`] per game; both seats
//! read the same one, and what a seat may not know is held back as it is read.

use std::collections::VecDeque;

use rb_data::{GameEvent, GameState, Location, PlayerId, Str};

use super::cards::{ObsCards, CARD_HIDDEN, CARD_NONE};

/// Events kept (plan/PLAN.md B3: "the last 16").
pub const EVENT_MEMORY: usize = 16;

macro_rules! event_kinds {
    ($($name:ident),* $(,)?) => {
        /// Every event kind, numbered from 1. 0 is an empty row.
        #[allow(clippy::enum_variant_names)]
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        #[repr(i16)]
        pub enum Ev { Pad = 0, $($name),* }
        /// Event kinds by number, for `obs_schema`.
        pub const EVENT_NAMES: &[&str] = &["pad", $(stringify!($name)),*];
    };
}

event_kinds!(
    CardDrawn, DrawSkipped, UnitPlayed, RuneChanneled, RuneRecycled, CardRecycled, EnergyAdded, PowerAdded, CostPaid, TurnBegan, PhaseBegan, ObjectReadied, ObjectExhausted, Exhausted, MightReduced, ShowedOff, Healed,
    EventReplaced, PoolEmptied, UnitMoved, ShowdownOpened, Designated, CombatResolved, FocusPassed, ShowdownClosed, CombatOpened, BattlefieldControlled, BattlefieldControlLost, BattlefieldScored, PointGained, XpGained,
    CardRevealed, CardDiscarded, CardsSeen, CardBurned, BurnedOut, Mulliganed, CardHidden, FacedownRemoved, GameWon, CombatDamageDealt, UnitKilled, GearRecalled, LeftBoard, UnitRecalled, ReturnedToHand,
    ConquerEffectsActivated, Banished, PlacedInDeck, BattlefieldCreated, LegendAdded, VictoryScoreRaised, Detached, Attached, Buffed, BuffSpent, BecameMighty, MightReached, UnitChosen, Stunned, Empowered, Disempowered,
    DamageDealt, AbilityActivated, DamageReplaced, SpellPlayed, SpellResolved, SpellCountered, Conceded, PlayerRemoved, BattlefieldReplaced, PriorityPassed, AbilityTriggered, TriggerResolved, DecisionRequired,
    TargetsChosen, AbilityDeclined, MightModified, KeywordGranted, ModifiersExpired, EffectScheduled, ControlTaken, TokenCreated, AbilityResolved,
);

/// 0 for nobody, else 1 + the seat.
pub(crate) fn seat_code(p: Option<PlayerId>) -> u8 {
    match p {
        None => 0,
        Some(PlayerId::P1) => 1,
        Some(_) => 2,
    }
}

/// One event, as the observation reads it.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct EventRec {
    pub kind: i16,
    /// `seat_code` of the player it names.
    pub player: u8,
    /// Table rows of the cards it names, [`CARD_NONE`] if none.
    pub card: i16,
    pub other: i16,
    pub amount: i16,
    /// 1 + the battlefield's slot, 0 if none.
    pub slot: i16,
    /// `seat_code` of the only seat that may read the identity of `card` or
    /// `other`, 0 if anyone may.
    pub card_private: u8,
    pub other_private: u8,
    pub step: i32,
}

/// `seat_code` of the player whose private zone holds this card, if any: a hand,
/// either deck, or a Facedown Zone (R107).
fn private_holder(state: &GameState, id: &str) -> u8 {
    for p in state.players.values() {
        if p.hand.iter().any(|x| *x == id) || p.main_deck.iter().any(|x| *x == id) || p.rune_deck.iter().any(|x| *x == id) {
            return seat_code(Some(p.id));
        }
    }
    let down = state.facedown.values().find(|f| f.card_id == id).map(|f| f.controller);
    let extra = state.facedown_extra.iter().flat_map(|e| e.values()).flatten().find(|f| f.card_id == id).map(|f| f.controller);
    seat_code(down.or(extra))
}

fn slot_of(state: &GameState, id: &str) -> i16 {
    state.battlefield_order.iter().position(|b| *b == id).map_or(0, |i| i as i16 + 1)
}

fn slot_of_location(state: &GameState, at: &Location) -> i16 {
    match at {
        Location::Battlefield { id } => slot_of(state, id),
        Location::Base { .. } => 0,
    }
}

/// What an event says. Kinds a player gets no use from (`phaseBegan`, a rune
/// readied, ...) are dropped so that they do not push real events out of the 16.
///
/// **Privacy.** The match is exhaustive, so a new event kind cannot be added
/// without a decision here. `eventsFor` in `engine/src/view.ts` withholds
/// `cardDrawn`, `cardHidden` and `cardRecycled` from everyone but their player;
/// so does this, and `cardsSeen` too, which names cards looked at on a deck.
/// Anything else naming a card that now sits in a private zone is withheld the
/// same way (paying for a Hide names the card hidden), except for the kinds
/// that were public as they happened: a unit returned to hand, a reveal.
pub fn record_of(cards: &ObsCards, prev: &GameState, state: &GameState, event: &GameEvent, step: i32) -> Option<EventRec> {
    use GameEvent as G;
    // A token that has ceased to exist is read from the state before; an answer
    // like "none" names no card at all.
    let row = |id: &str| {
        if state.cards.contains_key(id) {
            cards.row_of(state, id)
        } else if prev.cards.contains_key(id) {
            cards.row_of(prev, id)
        } else {
            CARD_NONE
        }
    };
    let mut rec = EventRec { step, ..EventRec::default() };
    // Seat `p` alone may read `id`, whatever zone it is in now.
    let mut private_id: Option<u8> = None;
    let mut public_id = false;
    let mut set = |kind: Ev, player: Option<PlayerId>, a: Option<&'_ Str>, b: Option<&'_ Str>, amount: i64, slot: i16| {
        rec.kind = kind as i16;
        rec.player = seat_code(player);
        rec.amount = amount.clamp(-999, 999) as i16;
        rec.slot = slot;
        (a.copied(), b.copied())
    };
    let named: (Option<Str>, Option<Str>) = match event {
        G::CardDrawn { player_id, card_id } => {
            private_id = Some(seat_code(Some(*player_id)));
            set(Ev::CardDrawn, Some(*player_id), Some(card_id), None, 0, 0)
        }
        G::DrawSkipped { player_id } => set(Ev::DrawSkipped, Some(*player_id), None, None, 0, 0),
        G::UnitPlayed { player_id, card_id, location, .. } => {
            let slot = location.as_ref().map_or(0, |l| slot_of_location(state, l));
            set(Ev::UnitPlayed, Some(*player_id), Some(card_id), None, 0, slot)
        }
        G::RuneChanneled { player_id, card_id } => set(Ev::RuneChanneled, Some(*player_id), Some(card_id), None, 0, 0),
        G::RuneRecycled { player_id, card_id } => set(Ev::RuneRecycled, Some(*player_id), Some(card_id), None, 0, 0),
        G::CardRecycled { player_id, card_id } => {
            private_id = Some(seat_code(Some(*player_id)));
            set(Ev::CardRecycled, Some(*player_id), Some(card_id), None, 0, 0)
        }
        G::SpellCompleted { .. } | G::EnergyAdded { .. } | G::PowerAdded { .. } | G::PhaseBegan { .. } | G::ObjectReadied { .. } | G::ObjectExhausted { .. } | G::PoolEmptied { .. } | G::DecisionRequired { .. } | G::ModifiersExpired { .. } => return None,
        G::CostPaid { player_id, card_id, cost, .. } => set(Ev::CostPaid, Some(*player_id), Some(card_id), None, cost.energy, 0),
        G::TurnBegan { player_id, turn } => set(Ev::TurnBegan, Some(*player_id), None, None, *turn, 0),
        G::Exhausted { player_id, card_ids } => set(Ev::Exhausted, Some(*player_id), card_ids.first(), card_ids.get(1), card_ids.len() as i64, 0),
        G::MightReduced { player_id, card_id, amount, .. } => set(Ev::MightReduced, Some(*player_id), Some(card_id), None, *amount, 0),
        G::ShowedOff { player_id, card_id, shown_id, .. } => {
            public_id = true;
            set(Ev::ShowedOff, Some(*player_id), Some(card_id), Some(shown_id), 0, 0)
        }
        G::Healed { player_id, card_id } => set(Ev::Healed, Some(*player_id), Some(card_id), None, 0, 0),
        G::EventReplaced { player_id, card_id, subject, .. } => set(Ev::EventReplaced, Some(*player_id), Some(card_id), Some(subject), 0, 0),
        G::UnitMoved { player_id, card_id, to, .. } => {
            let slot = slot_of_location(state, to);
            set(Ev::UnitMoved, Some(*player_id), Some(card_id), None, 0, slot)
        }
        G::ShowdownOpened { battlefield_id, attacker } => set(Ev::ShowdownOpened, Some(*attacker), Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::Designated { player_id, card_id, designation } => {
            let code = if *designation == rb_data::Designation::Attacker { 1 } else { 2 };
            set(Ev::Designated, Some(*player_id), Some(card_id), None, code, 0)
        }
        G::CombatResolved { battlefield_id, winner, .. } => set(Ev::CombatResolved, *winner, Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::FocusPassed { player_id } => set(Ev::FocusPassed, Some(*player_id), None, None, 0, 0),
        G::ShowdownClosed { battlefield_id } => set(Ev::ShowdownClosed, None, Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::CombatOpened { battlefield_id, attacker } => set(Ev::CombatOpened, Some(*attacker), Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::BattlefieldControlled { player_id, battlefield_id } => set(Ev::BattlefieldControlled, Some(*player_id), Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::BattlefieldControlLost { player_id, battlefield_id } => set(Ev::BattlefieldControlLost, Some(*player_id), Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::BattlefieldScored { player_id, battlefield_id, .. } => set(Ev::BattlefieldScored, Some(*player_id), Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::PointGained { player_id, points } => set(Ev::PointGained, Some(*player_id), None, None, *points, 0),
        G::XpGained { player_id, amount } => set(Ev::XpGained, Some(*player_id), None, None, *amount, 0),
        G::CardRevealed { player_id, card_id } => {
            public_id = true;
            set(Ev::CardRevealed, Some(*player_id), Some(card_id), None, 0, 0)
        }
        G::CardDiscarded { player_id, card_id } => set(Ev::CardDiscarded, Some(*player_id), Some(card_id), None, 0, 0),
        G::CardsSeen { player_id, card_ids } => {
            private_id = Some(seat_code(Some(*player_id)));
            set(Ev::CardsSeen, Some(*player_id), card_ids.first(), card_ids.get(1), card_ids.len() as i64, 0)
        }
        G::CardBurned { player_id, card_id } => set(Ev::CardBurned, Some(*player_id), Some(card_id), None, 0, 0),
        G::BurnedOut { player_id } => set(Ev::BurnedOut, Some(*player_id), None, None, 0, 0),
        G::Mulliganed { player_id, count } => set(Ev::Mulliganed, Some(*player_id), None, None, *count, 0),
        G::CardHidden { player_id, card_id, battlefield_id } => {
            private_id = Some(seat_code(Some(*player_id)));
            set(Ev::CardHidden, Some(*player_id), Some(card_id), None, 0, slot_of(state, battlefield_id))
        }
        G::FacedownRemoved { player_id, card_id, battlefield_id } => set(Ev::FacedownRemoved, Some(*player_id), Some(card_id), None, 0, slot_of(state, battlefield_id)),
        G::GameWon { player_id, points } => set(Ev::GameWon, Some(*player_id), None, None, *points, 0),
        G::CombatDamageDealt { battlefield_id, attacker, attacker_might, .. } => set(Ev::CombatDamageDealt, Some(*attacker), Some(battlefield_id), None, *attacker_might, slot_of(state, battlefield_id)),
        G::UnitKilled { player_id, card_id, location, might, .. } => {
            let slot = slot_of_location(state, location);
            set(Ev::UnitKilled, Some(*player_id), Some(card_id), None, *might, slot)
        }
        G::GearRecalled { player_id, card_id } => set(Ev::GearRecalled, Some(*player_id), Some(card_id), None, 0, 0),
        G::LeftBoard { player_id, card_id, location, .. } => {
            public_id = true;
            let slot = slot_of_location(state, location);
            set(Ev::LeftBoard, Some(*player_id), Some(card_id), None, 0, slot)
        }
        G::UnitRecalled { player_id, card_id } => set(Ev::UnitRecalled, Some(*player_id), Some(card_id), None, 0, 0),
        G::ReturnedToHand { player_id, card_id, from } => {
            // From the board it was public as it left. From anywhere else, the rule below decides.
            public_id = from.is_some();
            set(Ev::ReturnedToHand, Some(*player_id), Some(card_id), None, 0, 0)
        }
        G::ConquerEffectsActivated { player_id, battlefield_id, card_ids } => set(Ev::ConquerEffectsActivated, Some(*player_id), Some(battlefield_id), card_ids.first(), card_ids.len() as i64, slot_of(state, battlefield_id)),
        G::Banished { player_id, card_id } => set(Ev::Banished, Some(*player_id), Some(card_id), None, 0, 0),
        G::PlacedInDeck { player_id, card_id, .. } => {
            public_id = true;
            set(Ev::PlacedInDeck, Some(*player_id), Some(card_id), None, 0, 0)
        }
        G::BattlefieldCreated { player_id, battlefield_id } => set(Ev::BattlefieldCreated, Some(*player_id), Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::LegendAdded { player_id, card_id, source_id } => set(Ev::LegendAdded, Some(*player_id), Some(card_id), Some(source_id), 0, 0),
        G::VictoryScoreRaised { by } => set(Ev::VictoryScoreRaised, None, None, None, *by, 0),
        G::Detached { player_id, card_id, from_card_id } => set(Ev::Detached, Some(*player_id), Some(card_id), Some(from_card_id), 0, 0),
        G::Attached { player_id, card_id, to } => set(Ev::Attached, Some(*player_id), Some(card_id), Some(to), 0, 0),
        G::Buffed { player_id, card_id } => set(Ev::Buffed, Some(*player_id), Some(card_id), None, 0, 0),
        G::BuffSpent { player_id, card_id } => set(Ev::BuffSpent, Some(*player_id), Some(card_id), None, 0, 0),
        G::BecameMighty { player_id, card_id } => set(Ev::BecameMighty, Some(*player_id), Some(card_id), None, 0, 0),
        G::MightReached { player_id, card_id, at_least } => set(Ev::MightReached, Some(*player_id), Some(card_id), None, *at_least, 0),
        G::UnitChosen { player_id, card_id, source_id } => set(Ev::UnitChosen, Some(*player_id), Some(card_id), Some(source_id), 0, 0),
        G::Stunned { player_id, card_id } => set(Ev::Stunned, Some(*player_id), Some(card_id), None, 0, 0),
        G::Empowered { player_id, card_id } => set(Ev::Empowered, Some(*player_id), Some(card_id), None, 0, 0),
        G::Disempowered { player_id, card_id } => set(Ev::Disempowered, Some(*player_id), Some(card_id), None, 0, 0),
        G::DamageDealt { player_id, card_id, amount } => set(Ev::DamageDealt, Some(*player_id), Some(card_id), None, *amount, 0),
        G::AbilityActivated { player_id, card_id } => set(Ev::AbilityActivated, Some(*player_id), Some(card_id), None, 0, 0),
        G::AbilityResolved { player_id, card_id, paid_energy } => set(Ev::AbilityResolved, Some(*player_id), Some(card_id), None, *paid_energy, 0),
        G::DamageReplaced { card_id, from, to } => set(Ev::DamageReplaced, None, Some(card_id), None, *from - *to, 0),
        G::SpellPlayed { player_id, card_id, spent_energy, .. } => set(Ev::SpellPlayed, Some(*player_id), Some(card_id), None, spent_energy.unwrap_or(0), 0),
        G::SpellResolved { player_id, card_id } => set(Ev::SpellResolved, Some(*player_id), Some(card_id), None, 0, 0),
        G::SpellCountered { player_id, card_id } => set(Ev::SpellCountered, Some(*player_id), Some(card_id), None, 0, 0),
        G::Conceded { player_id } => set(Ev::Conceded, Some(*player_id), None, None, 0, 0),
        G::PlayerRemoved { player_id } => set(Ev::PlayerRemoved, Some(*player_id), None, None, 0, 0),
        G::BattlefieldReplaced { battlefield_id } => set(Ev::BattlefieldReplaced, None, Some(battlefield_id), None, 0, slot_of(state, battlefield_id)),
        G::PriorityPassed { player_id } => set(Ev::PriorityPassed, Some(*player_id), None, None, 0, 0),
        G::AbilityTriggered { player_id, card_id } => set(Ev::AbilityTriggered, Some(*player_id), Some(card_id), None, 0, 0),
        G::TriggerResolved { player_id, card_id } => set(Ev::TriggerResolved, Some(*player_id), Some(card_id), None, 0, 0),
        G::TargetsChosen { player_id, targets } => set(Ev::TargetsChosen, Some(*player_id), targets.first(), targets.get(1), targets.len() as i64, 0),
        G::AbilityDeclined { player_id, card_id } => set(Ev::AbilityDeclined, Some(*player_id), Some(card_id), None, 0, 0),
        G::MightModified { player_id, card_id, amount, .. } => set(Ev::MightModified, Some(*player_id), Some(card_id), None, *amount, 0),
        G::KeywordGranted { player_id, card_id, .. } => set(Ev::KeywordGranted, Some(*player_id), Some(card_id), None, 0, 0),
        G::EffectScheduled { player_id, card_id, .. } => set(Ev::EffectScheduled, Some(*player_id), Some(card_id), None, 0, 0),
        G::ControlTaken { player_id, card_id, .. } => set(Ev::ControlTaken, Some(*player_id), Some(card_id), None, 0, 0),
        G::TokenCreated { player_id, card_id, .. } => set(Ev::TokenCreated, Some(*player_id), Some(card_id), None, 0, 0),
    };
    let resolve = |id: Option<Str>| -> (i16, u8) {
        let Some(id) = id else { return (CARD_NONE, 0) };
        let privately = private_id.unwrap_or_else(|| if public_id { 0 } else { private_holder(state, &id) });
        (row(&id), privately)
    };
    let (card, card_private) = resolve(named.0);
    let (other, other_private) = resolve(named.1);
    rec.card = card;
    rec.other = other;
    rec.card_private = card_private;
    rec.other_private = other_private;
    Some(rec)
}

/// One seat's view of an event's card.
pub(crate) fn visible(row: i16, private_to: u8, viewer: u8) -> i16 {
    if private_to != 0 && private_to != viewer {
        CARD_HIDDEN
    } else {
        row
    }
}

/// See the module's first paragraph.
#[derive(Debug, Clone, Default)]
pub struct ObsMemory {
    events: VecDeque<EventRec>,
    /// Each seat's hand as ids and the turn each card came to it, in hand order.
    hands: [Vec<(Str, i16)>; 2],
    /// Cards in each seat's hand that the other seat has seen go there.
    known: [Vec<Str>; 2],
    /// Each seat's registered main deck: table row and copies, by row.
    decklists: [Vec<(i16, i16)>; 2],
    /// Every card both seats have been able to read at some point, wherever it
    /// is now. The observation does not read this; `search::world` does (plan B6).
    public_seen: Vec<Str>,
    /// What only this seat has been shown: a look at a deck, a prompt's options.
    private_seen: [Vec<Str>; 2],
    pub step: i32,
}

pub(crate) fn seat_index(p: PlayerId) -> usize {
    usize::from(p != PlayerId::P1)
}

fn seat_ids() -> [PlayerId; 2] {
    [PlayerId::P1, PlayerId::P2]
}

impl ObsMemory {
    /// The memory of a game at its first decision.
    pub fn new(cards: &ObsCards, state: &GameState) -> ObsMemory {
        let mut memory = ObsMemory::default();
        for seat in seat_ids() {
            let at = seat_index(seat);
            let key = rb_engine::state::player_key(&seat);
            let Some(p) = state.players.get(key) else { continue };
            let turn = state.turn.number.min(i64::from(i16::MAX)) as i16;
            memory.hands[at] = p.hand.iter().map(|id| (*id, turn)).collect();
            // Every card this seat's list put in the game, read off the state.
            let prefix = format!("{key}-");
            let mut rows: Vec<(i16, i16)> = Vec::new();
            for (id, card) in state.cards.iter() {
                if !id.as_str().starts_with(&prefix) || !matches!(card.r#type, rb_data::CardType::Unit | rb_data::CardType::Spell | rb_data::CardType::Gear) {
                    continue;
                }
                let row = cards.row_of_name(card.name);
                match rows.iter_mut().find(|r| r.0 == row) {
                    Some(r) => r.1 += 1,
                    None => rows.push((row, 1)),
                }
            }
            rows.sort_unstable();
            memory.decklists[at] = rows;
        }
        memory.note_seen(state, &[]);
        memory
    }

    /// Write down what this state and these events let each seat read. Only ever
    /// adds: a card shuffled back into a deck is still a card that seat has seen.
    fn note_seen(&mut self, state: &GameState, events: &[GameEvent]) {
        fn note(list: &mut Vec<Str>, id: Str) {
            if !list.contains(&id) {
                list.push(id);
            }
        }
        let public = &mut self.public_seen;
        for id in state.permanents.keys() {
            note(public, *id);
        }
        for id in state.revealed.iter() {
            note(public, *id);
        }
        for p in state.players.values() {
            p.trash.iter().chain(p.banished.iter()).chain(p.runes.iter()).chain(p.champion.iter()).chain(p.chosen_champion.iter()).for_each(|id| note(public, *id));
        }
        for item in state.chain.iter() {
            match item {
                rb_data::ChainItem::Spell { card_id, .. } => note(public, *card_id),
                rb_data::ChainItem::Trigger { source_id, .. } | rb_data::ChainItem::Ability { source_id, .. } => note(public, *source_id),
            }
        }
        for event in events {
            match event {
                GameEvent::CardRevealed { card_id, .. } => note(public, *card_id),
                GameEvent::ShowedOff { shown_id, .. } => note(public, *shown_id),
                GameEvent::ReturnedToHand { card_id, from: Some(_), .. } => note(public, *card_id),
                GameEvent::PlacedInDeck { card_id, .. } => note(public, *card_id),
                GameEvent::CardsSeen { player_id, card_ids } => card_ids.iter().for_each(|id| note(&mut self.private_seen[seat_index(*player_id)], *id)),
                _ => {}
            }
        }
        if let Some(pending) = &state.pending {
            let seat = seat_index(pending.player);
            for id in super::prompt_cards(&pending.prompt) {
                if state.cards.contains_key(id.as_str()) {
                    note(&mut self.private_seen[seat], *id);
                }
            }
        }
        if !state.facedown.is_empty() || state.facedown_extra.is_some() {
            for seat in seat_ids() {
                if super::may_look(state, seat) {
                    let opponent = if seat == PlayerId::P1 { PlayerId::P2 } else { PlayerId::P1 };
                    for entry in rb_engine::hidden::every_facedown(state).into_iter().filter(|e| e.controller == opponent) {
                        note(&mut self.private_seen[seat_index(seat)], entry.card_id);
                    }
                }
            }
        }
    }

    /// Every card id this seat has been able to read, in the order it first could.
    pub fn seen_by(&self, seat: PlayerId) -> impl Iterator<Item = Str> + '_ {
        self.public_seen.iter().chain(self.private_seen[seat_index(seat)].iter()).copied()
    }

    /// This memory with everything `seat` may not know about `other` gone: `other`'s
    /// hand ids and what only `other` was shown, their list, and the identities in
    /// events private to them, which `other`'s own view would otherwise read back in
    /// a world where they hold other cards. What a world is built from (plan B6).
    pub fn without_secrets_of(&self, other: PlayerId) -> ObsMemory {
        let at = seat_index(other);
        let mut copy = self.clone();
        let code = seat_code(Some(other));
        for rec in copy.events.iter_mut() {
            if rec.card_private == code {
                rec.card = CARD_HIDDEN;
            }
            if rec.other_private == code {
                rec.other = CARD_HIDDEN;
            }
        }
        for (i, slot) in copy.hands[at].iter_mut().enumerate() {
            if !self.known[at].contains(&slot.0) {
                slot.0 = Str::from(format!("__h{i}"));
            }
        }
        copy.decklists[at] = Vec::new();
        copy.private_seen[at] = Vec::new();
        copy
    }

    /// Set `seat`'s hand ids by position, and its list: `other`'s side of a sampled world.
    pub(crate) fn fill_seat(&mut self, seat: PlayerId, hand: &[Str], decklist: Vec<(i16, i16)>) {
        let at = seat_index(seat);
        let before = std::mem::take(&mut self.hands[at]);
        self.hands[at] = hand.iter().enumerate().map(|(i, id)| (*id, before.get(i).map_or(0, |slot| slot.1))).collect();
        self.decklists[at] = decklist;
    }

    /// One decision was taken: `prev` is the state it was taken in, `events` what
    /// its last action reported, `state` where it led.
    pub fn record(&mut self, cards: &ObsCards, prev: &GameState, events: &[GameEvent], state: &GameState) {
        self.step += 1;
        for event in events {
            if let Some(rec) = record_of(cards, prev, state, event, self.step) {
                if self.events.len() == EVENT_MEMORY {
                    self.events.pop_front();
                }
                self.events.push_back(rec);
            }
        }
        let turn = state.turn.number.min(i64::from(i16::MAX)) as i16;
        for seat in seat_ids() {
            let at = seat_index(seat);
            let Some(p) = state.players.get(rb_engine::state::player_key(&seat)) else { continue };
            let before = std::mem::take(&mut self.hands[at]);
            let mut known = std::mem::take(&mut self.known[at]);
            known.retain(|id| p.hand.contains(id));
            self.hands[at] = p
                .hand
                .iter()
                .map(|id| match before.iter().find(|(old, _)| old == id) {
                    Some(&(_, since)) => (*id, since),
                    None => {
                        // Back from a public zone, or shown on the way: both seats know it.
                        if was_public(prev, id) && !known.contains(id) {
                            known.push(*id);
                        }
                        (*id, turn)
                    }
                })
                .collect();
            for id in state.revealed.iter().filter(|id| p.hand.contains(id)) {
                if !known.contains(id) {
                    known.push(*id);
                }
            }
            for event in events {
                let shown = match event {
                    GameEvent::CardRevealed { card_id, .. } => Some(card_id),
                    GameEvent::ShowedOff { shown_id, .. } => Some(shown_id),
                    _ => None,
                };
                if let Some(id) = shown.filter(|id| p.hand.contains(id)) {
                    if !known.contains(id) {
                        known.push(*id);
                    }
                }
            }
            self.known[at] = known;
        }
        self.note_seen(state, events);
    }

    /// The events, oldest first.
    pub fn events(&self) -> impl Iterator<Item = &EventRec> {
        self.events.iter()
    }

    /// The turn a card in this seat's hand came to it, if it is there.
    pub fn held_since(&self, seat: PlayerId, id: &str) -> Option<i16> {
        self.hands[seat_index(seat)].iter().find(|(x, _)| *x == id).map(|&(_, since)| since)
    }

    /// Each card of this seat's hand as (position in hand, turn it came), for the
    /// cards the other seat has not seen. No identities: positions and turns.
    pub(crate) fn unseen_hand(&self, seat: PlayerId) -> Vec<(usize, i16)> {
        let at = seat_index(seat);
        let known = &self.known[at];
        self.hands[at].iter().enumerate().filter(|(_, (id, _))| !known.contains(id)).map(|(i, &(_, since))| (i, since)).collect()
    }

    pub fn known_in_hand(&self, seat: PlayerId) -> &[Str] {
        &self.known[seat_index(seat)]
    }

    pub fn decklist(&self, seat: PlayerId) -> &[(i16, i16)] {
        &self.decklists[seat_index(seat)]
    }
}

/// Was this card where both seats could read it, in this state?
fn was_public(state: &GameState, id: &str) -> bool {
    if state.permanents.contains_key(id) || state.revealed.iter().any(|x| *x == id) {
        return true;
    }
    if state.players.values().any(|p| p.trash.iter().any(|x| *x == id) || p.banished.iter().any(|x| *x == id)) {
        return true;
    }
    state.chain.iter().any(|item| matches!(item, rb_data::ChainItem::Spell { card_id, .. } if *card_id == id))
}
