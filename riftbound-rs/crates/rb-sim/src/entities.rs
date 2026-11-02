//! `sim/entities.ts`: the board as a set of entities, one per card that matters,
//! from one seat's side: the input to the entity network. Rows are `f32`, as the
//! TypeScript's `Float32Array`s are, and widen to `f64` when the network reads them.

use std::collections::HashSet;

use rb_data::{Action, CardType, ChainItem, Duration, GameState, Keyword, Location, Modifier, PlayerId, Str};
use rb_engine::hidden::every_facedown;
use rb_engine::layers::{controller_of, is_unit, keywords_of, might_of};
use rb_engine::state::{opponents_of, player_key};

pub const ENTITY_FEATURES: [&str; N_ENTITY_FEATURES] = [
    "mine",
    "opp",
    "zone:hand",
    "zone:base",
    "zone:battlefield",
    "zone:facedown",
    "zone:champion",
    "zone:legend",
    "zone:trash",
    "zone:chain",
    "zone:field",
    "slot0",
    "slot1",
    "type:unit",
    "type:spell",
    "type:gear",
    "type:legend",
    "type:battlefield",
    "might",
    "printedMight",
    "damage",
    "exhausted",
    "stunned",
    "buffed",
    "attached",
    "token",
    "empowered",
    "costEnergy",
    "costPower",
    "kw:accelerate",
    "kw:action",
    "kw:ambush",
    "kw:assault",
    "kw:backline",
    "kw:deflect",
    "kw:ganking",
    "kw:hidden",
    "kw:hunt",
    "kw:quickDraw",
    "kw:reaction",
    "kw:shield",
    "kw:tank",
    "kw:temporary",
    "kw:vision",
    "field:mine",
    "field:opp",
    "field:contested",
    "field:scoredMe",
    "field:scoredOpp",
    "field:showdown",
    "hidden",
    "tempMight",
    "temporary",
];

pub const N_ENTITY_FEATURES: usize = 53;

const MINE: usize = 0;
const OPP: usize = 1;
const ZONE_HAND: usize = 2;
const ZONE_BASE: usize = 3;
const ZONE_BATTLEFIELD: usize = 4;
const ZONE_FACEDOWN: usize = 5;
const ZONE_CHAMPION: usize = 6;
const ZONE_LEGEND: usize = 7;
const ZONE_TRASH: usize = 8;
const ZONE_CHAIN: usize = 9;
const ZONE_FIELD: usize = 10;
const SLOT0: usize = 11;
const TYPE_UNIT: usize = 13;
const TYPE_SPELL: usize = 14;
const TYPE_GEAR: usize = 15;
const TYPE_LEGEND: usize = 16;
const TYPE_BATTLEFIELD: usize = 17;
const MIGHT: usize = 18;
const PRINTED_MIGHT: usize = 19;
const DAMAGE: usize = 20;
const EXHAUSTED: usize = 21;
const STUNNED: usize = 22;
const BUFFED: usize = 23;
const ATTACHED: usize = 24;
const TOKEN: usize = 25;
const EMPOWERED: usize = 26;
const COST_ENERGY: usize = 27;
const COST_POWER: usize = 28;
const FIELD_MINE: usize = 44;
const FIELD_OPP: usize = 45;
const FIELD_CONTESTED: usize = 46;
const FIELD_SCORED_ME: usize = 47;
const FIELD_SCORED_OPP: usize = 48;
const FIELD_SHOWDOWN: usize = 49;
const HIDDEN_FLAG: usize = 50;
const TEMP_MIGHT: usize = 51;
const TEMPORARY: usize = 52;

/// Trash is public, but a long game's trash is long: the most recent this many per side.
const TRASH_CAP: usize = 24;

pub const HIDDEN: &str = "<hidden>";

/// The keywords the network has inputs for; the rest set nothing.
fn keyword_slot(k: &Keyword) -> Option<usize> {
    Some(match k {
        Keyword::Accelerate => 29,
        Keyword::Action => 30,
        Keyword::Ambush => 31,
        Keyword::Assault => 32,
        Keyword::Backline => 33,
        Keyword::Deflect => 34,
        Keyword::Ganking => 35,
        Keyword::Hidden => 36,
        Keyword::Hunt => 37,
        Keyword::QuickDraw => 38,
        Keyword::Reaction => 39,
        Keyword::Shield => 40,
        Keyword::Tank => 41,
        Keyword::Temporary => 42,
        Keyword::Vision => 43,
        _ => return None,
    })
}

/// `EntitySet`: card name per entity, and row-major `names.len() x N_ENTITY_FEATURES`.
#[derive(Debug, Clone, Default)]
pub struct EntitySet {
    pub names: Vec<Str>,
    pub feats: Vec<f32>,
}

type Row = [f32; N_ENTITY_FEATURES];

fn slot_of(state: &GameState, bid: &str) -> Option<usize> {
    state.battlefield_order.iter().position(|id| id.as_str() == bid)
}

/// `set(row, "slot" + i)`: only slots 0 and 1 have inputs; a third battlefield sets nothing.
fn set_slot(row: &mut Row, slot: usize) {
    if slot < 2 {
        row[SLOT0 + slot] = 1.0;
    }
}

fn printed(row: &mut Row, state: &GameState, id: &str) {
    let Some(c) = state.cards.get(id) else { return };
    match c.r#type {
        CardType::Unit => row[TYPE_UNIT] = 1.0,
        CardType::Spell => row[TYPE_SPELL] = 1.0,
        CardType::Gear => row[TYPE_GEAR] = 1.0,
        CardType::Legend => row[TYPE_LEGEND] = 1.0,
        CardType::Battlefield => row[TYPE_BATTLEFIELD] = 1.0,
        CardType::Rune => {}
    }
    row[PRINTED_MIGHT] = (c.might.unwrap_or(0) as f64 / 10.0) as f32;
    row[COST_ENERGY] = (c.cost.energy as f64 / 10.0) as f32;
    let power = c.cost.power.values().sum::<i64>() + c.cost.any_power;
    row[COST_POWER] = (power as f64 / 3.0) as f32;
    if c.is_token.is_some() {
        row[TOKEN] = 1.0;
    }
}

fn set_keywords(row: &mut Row, list: &[Keyword]) {
    for k in list {
        if let Some(i) = keyword_slot(k) {
            row[i] = 1.0;
        }
    }
}

/// `entities(state, me)`.
pub fn entities(state: &GameState, me: PlayerId) -> EntitySet {
    let opp = opponents_of(state, &me).first().copied().unwrap_or(me);
    let hidden: Str = HIDDEN.into();
    let name_of = |id: &str| state.cards.get(id).map_or(hidden, |c| c.name);
    let mut out = EntitySet { names: Vec::with_capacity(64), feats: Vec::with_capacity(64 * N_ENTITY_FEATURES) };
    let mut add = |name: Str, row: Row| {
        out.names.push(name);
        out.feats.extend_from_slice(&row);
    };
    let side = |row: &mut Row, owner: PlayerId| row[if owner == me { MINE } else { OPP }] = 1.0;

    // Battlefields themselves: who holds them and what's going on there.
    for (slot, bid) in state.battlefield_order.iter().enumerate() {
        let mut row: Row = [0.0; N_ENTITY_FEATURES];
        row[ZONE_FIELD] = 1.0;
        set_slot(&mut row, slot);
        row[TYPE_BATTLEFIELD] = 1.0;
        if let Some(bf) = state.battlefields.get(bid) {
            if bf.controller == Some(me) {
                row[FIELD_MINE] = 1.0;
            }
            if bf.controller == Some(opp) {
                row[FIELD_OPP] = 1.0;
            }
            if bf.contested_by.is_some() {
                row[FIELD_CONTESTED] = 1.0;
            }
        }
        if state.players.get(player_key(&me)).is_some_and(|p| p.scored_this_turn.contains(bid)) {
            row[FIELD_SCORED_ME] = 1.0;
        }
        if state.players.get(player_key(&opp)).is_some_and(|p| p.scored_this_turn.contains(bid)) {
            row[FIELD_SCORED_OPP] = 1.0;
        }
        if state.showdown.as_ref().is_some_and(|s| s.battlefield_id == *bid) {
            row[FIELD_SHOWDOWN] = 1.0;
        }
        add(name_of(bid), row);
    }

    // Cards with a modifier that expires (this turn or this combat), and the board
    // as it will be once those expire, built only if something needs it.
    let fleeting: HashSet<Str> = state.modifiers.iter().filter(|m| m.duration != Duration::Permanent).map(|m| m.target_id).collect();
    let mut lasting: Option<GameState> = None;

    // Everything on the board: units and gear, both sides.
    for (id, perm) in state.permanents.iter() {
        let Some(c) = state.cards.get(id) else { continue };
        if c.r#type == CardType::Battlefield {
            continue;
        }
        let mut row: Row = [0.0; N_ENTITY_FEATURES];
        side(&mut row, controller_of(state, &perm.card_id));
        let at = match &perm.location {
            Location::Battlefield { id: bid } => slot_of(state, bid),
            Location::Base { .. } => None,
        };
        row[if at.is_some() { ZONE_BATTLEFIELD } else { ZONE_BASE }] = 1.0;
        if let Some(at) = at {
            set_slot(&mut row, at);
        }
        printed(&mut row, state, id);
        // A gear Lady of Clockwork has made a unit has a Might too.
        let unit = is_unit(state, id);
        if unit {
            row[MIGHT] = (might_of(state, id) as f64 / 10.0) as f32;
        }
        if fleeting.contains(id) {
            row[TEMPORARY] = 1.0;
            if unit {
                let after = lasting.get_or_insert_with(|| {
                    let kept: Vec<Modifier> = state.modifiers.iter().filter(|m| m.duration == Duration::Permanent).cloned().collect();
                    let mut next = state.clone();
                    next.modifiers = kept.into();
                    next
                });
                row[TEMP_MIGHT] = ((might_of(state, id) - might_of(after, id)) as f64 / 10.0) as f32;
            }
        }
        row[DAMAGE] = (perm.damage as f64 / 10.0) as f32;
        if perm.exhausted {
            row[EXHAUSTED] = 1.0;
        }
        if perm.stunned.is_some() {
            row[STUNNED] = 1.0;
        }
        if perm.buffed.is_some() {
            row[BUFFED] = 1.0;
        }
        if perm.attached_to.is_some() {
            row[ATTACHED] = 1.0;
        }
        if perm.empowered.is_some() {
            row[EMPOWERED] = 1.0;
        }
        set_keywords(&mut row, &keywords_of(state, id));
        add(c.name, row);
    }

    // Face-down cards: mine by name, the opponent's hidden.
    // A zone may hold a second card (Bushwhack Trap): one entity each.
    for fd in every_facedown(state) {
        let mine = fd.controller == me;
        let mut row: Row = [0.0; N_ENTITY_FEATURES];
        side(&mut row, fd.controller);
        row[ZONE_FACEDOWN] = 1.0;
        if let Some(at) = slot_of(state, &fd.battlefield_id) {
            set_slot(&mut row, at);
        }
        if mine {
            printed(&mut row, state, &fd.card_id);
            if let Some(c) = state.cards.get(&fd.card_id) {
                set_keywords(&mut row, &c.keywords);
            }
        } else {
            row[HIDDEN_FLAG] = 1.0;
        }
        add(if mine { name_of(&fd.card_id) } else { hidden }, row);
    }

    for pid in [me, opp] {
        let Some(p) = state.players.get(player_key(&pid)) else { continue };
        if let Some(legend) = &p.legend {
            let mut row: Row = [0.0; N_ENTITY_FEATURES];
            side(&mut row, pid);
            row[ZONE_LEGEND] = 1.0;
            row[TYPE_LEGEND] = 1.0;
            if p.legend_exhausted == Some(true) {
                row[EXHAUSTED] = 1.0;
            }
            if p.legend_empowered == Some(true) {
                row[EMPOWERED] = 1.0;
            }
            add(name_of(legend), row);
        }
        // R107.4.d.1 (2026-10-09): a legend Neeko, Blending In added is a legend too.
        for added in p.added_legends.iter().flatten() {
            let mut row: Row = [0.0; N_ENTITY_FEATURES];
            side(&mut row, pid);
            row[ZONE_LEGEND] = 1.0;
            row[TYPE_LEGEND] = 1.0;
            if added.exhausted {
                row[EXHAUSTED] = 1.0;
            }
            if added.empowered {
                row[EMPOWERED] = 1.0;
            }
            add(name_of(&added.card_id), row);
        }
        if let Some(champ) = &p.champion {
            let mut row: Row = [0.0; N_ENTITY_FEATURES];
            side(&mut row, pid);
            row[ZONE_CHAMPION] = 1.0;
            printed(&mut row, state, champ);
            if let Some(c) = state.cards.get(champ) {
                set_keywords(&mut row, &c.keywords);
            }
            add(name_of(champ), row);
        }
        let from = p.trash.len().saturating_sub(TRASH_CAP);
        for id in &p.trash[from..] {
            let mut row: Row = [0.0; N_ENTITY_FEATURES];
            side(&mut row, pid);
            row[ZONE_TRASH] = 1.0;
            printed(&mut row, state, id);
            add(name_of(id), row);
        }
        if pid == me {
            for id in p.hand.iter() {
                let mut row: Row = [0.0; N_ENTITY_FEATURES];
                side(&mut row, pid);
                row[ZONE_HAND] = 1.0;
                printed(&mut row, state, id);
                if let Some(c) = state.cards.get(id) {
                    set_keywords(&mut row, &c.keywords);
                }
                add(name_of(id), row);
            }
        }
    }

    // The chain: what's about to happen.
    for item in state.chain.iter() {
        let (id, controller) = chain_source(item);
        let mut row: Row = [0.0; N_ENTITY_FEATURES];
        side(&mut row, controller);
        row[ZONE_CHAIN] = 1.0;
        printed(&mut row, state, &id);
        add(name_of(&id), row);
    }
    out
}

/// `item.cardId ?? item.sourceId`, and who controls it.
fn chain_source(item: &ChainItem) -> (Str, PlayerId) {
    match item {
        ChainItem::Spell { card_id, controller, .. } => (*card_id, *controller),
        ChainItem::Trigger { source_id, controller, .. } | ChainItem::Ability { source_id, controller, .. } => (*source_id, *controller),
    }
}

/// `MoveTag`: what one candidate move acts with and on, for the policy network to
/// look up on the board.
#[derive(Debug, Clone, PartialEq)]
pub struct MoveTag {
    /// The card's name the move is made with ("" for passes and such).
    pub source: Str,
    /// Up to two target card names.
    pub targets: Vec<Str>,
    /// Where it goes: -1 nowhere, 0 base, 1 + battlefield slot (at most 3).
    pub dest: i64,
}

/// `moveTag(state, action)`.
pub fn move_tag(state: &GameState, action: &Action) -> MoveTag {
    let name_of = |id: &str| state.cards.get(id).map_or(Str::new(), |c| c.name);
    let slot = |bid: &str| -> i64 {
        // Base is 0, battlefields 1-3 (a Baron Pit makes a third); anything further shares the last slot.
        slot_of(state, bid).map_or(-1, |i| 3.min(1 + i as i64))
    };
    let dest_of = |d: &Location| match d {
        Location::Base { .. } => 0,
        Location::Battlefield { id } => slot(id),
    };
    let none: &[Str] = &[];
    let (source, targets, also, dest): (Str, &[Str], &[Str], i64) = match action {
        Action::PlayUnitFromHand { card_id, destination, .. } => (name_of(card_id), none, none, destination.as_ref().map_or(-1, dest_of)),
        Action::StandardMove { card_id, destination, also_move, .. } => (name_of(card_id), none, also_move.as_deref().unwrap_or(none), dest_of(destination)),
        Action::Decide { targets, .. } => (Str::new(), targets.as_deref().unwrap_or(none), none, -1),
        Action::PlaySpell { card_id, targets, .. } => (name_of(card_id), targets.as_deref().unwrap_or(none), none, -1),
        Action::Hide { card_id, battlefield_id, .. } => (name_of(card_id), none, none, slot(battlefield_id)),
        Action::ActivateAbility { source_id, targets, .. } => (name_of(source_id), targets.as_deref().unwrap_or(none), none, -1),
        _ => (Str::new(), none, none, -1),
    };
    let targets = targets.iter().chain(also).map(|t| name_of(t)).filter(|n| !n.is_empty()).take(2).collect();
    MoveTag { source, targets, dest }
}
