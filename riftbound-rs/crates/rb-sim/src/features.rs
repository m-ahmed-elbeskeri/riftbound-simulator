//! `sim/features.ts`: a board summarised from one player's side, using only
//! information that player could know. Same arithmetic in the same order, so the
//! floats agree bit for bit.

use std::cell::Cell;

use rb_data::{CardType, Duration, GameState, Location, PlayerId, Str};
use rb_engine::hidden::every_facedown;
use rb_engine::layers::{controller_of, expire_modifiers, is_unit, might_of};
use rb_engine::scoring::victory_score;
use rb_engine::state::{legends_of, opponents_of, player_key};

pub const FEATURE_NAMES: [&str; N_FEATURES] = [
    "bias",
    "pointsMe",
    "pointsOpp",
    "toWinMe",
    "toWinOpp",
    "bfControlMe",
    "bfControlOpp",
    "unitsBfMe",
    "unitsBfOpp",
    "mightBfMe",
    "mightBfOpp",
    "unitsBaseMe",
    "unitsBaseOpp",
    "mightBaseMe",
    "mightBaseOpp",
    "readyUnitsMe",
    "readyUnitsOpp",
    "gearMe",
    "gearOpp",
    "handMe",
    "handOpp",
    "runesMe",
    "runesOpp",
    "readyRunesMe",
    "deckMe",
    "deckOpp",
    "xpMe",
    "xpOpp",
    "facedownMe",
    "facedownOpp",
    "championInZoneMe",
    "championInZoneOpp",
    "myTurn",
    "turnNumber",
    "damagedUnitsMe",
    "damagedUnitsOpp",
    "bfMightLeadMe",
    "bfMightLeadOpp",
    "bfEmpty",
    "bfMightMarginMe",
    "affordableMe",
    "handUnitsMe",
    "handSpellsMe",
    "legendReadyMe",
    "legendReadyOpp",
    "maxMightMe",
    "maxMightOpp",
    "pointDiff",
    "pointsProduct",
    "readyRunesOpp",
    "reactionsReadyMe",
    "actionsReadyMe",
    "loneHoldsMe",
    "loneHoldsOpp",
    "safeHoldsMe",
    "safeHoldsOpp",
    "scoredThisTurnMe",
    "holdWinsMe",
    "holdWinsOpp",
];

pub const N_FEATURES: usize = 59;

/// One feature vector, in `FEATURE_NAMES`' order.
pub type Features = [f64; N_FEATURES];

thread_local! {
    /// `FEATURE_OPTS.atRest`: `rest=0` on an agent turns it off while that agent chooses.
    static AT_REST: Cell<bool> = const { Cell::new(true) };
}

/// Run `f` with the at-rest reading off, as an agent with `rest=0` does.
pub fn without_at_rest<T>(f: impl FnOnce() -> T) -> T {
    struct Restore;
    impl Drop for Restore {
        fn drop(&mut self) {
            AT_REST.with(|c| c.set(true));
        }
    }
    AT_REST.with(|c| c.set(false));
    let _restore = Restore;
    f()
}

#[derive(Default, Clone, Copy)]
struct Side {
    ub: i64,
    mb: i64,
    ubase: i64,
    mbase: i64,
    ready: i64,
    gear: i64,
    damaged: i64,
}

/// What the walks over `state.permanents` read, once per permanent.
struct Perm<'a> {
    controller: PlayerId,
    unit: bool,
    might: i64,
    location: &'a Location,
    exhausted: bool,
    damage: i64,
    gear: bool,
}

/// `Object.values(c.cost.power).reduce(...)` plus the rest of the card's cost.
fn cost_of(c: &rb_data::CardInstance) -> i64 {
    c.cost.energy + c.cost.any_power + c.cost.power.values().sum::<i64>()
}

/// `features(live, me)`: judged "at rest", as the board stands once this turn's
/// temporary effects wear off, unless a showdown is live.
pub fn features(live: &GameState, me: PlayerId) -> Features {
    let expired;
    let state = if AT_REST.with(Cell::get) && live.showdown.is_none() {
        expired = expire_modifiers(live, &Duration::ThisTurn);
        &expired
    } else {
        live
    };
    let opp = opponents_of(state, &me).first().copied().unwrap_or(me);
    let pm = &state.players[player_key(&me)];
    let po = &state.players[player_key(&opp)];
    let target = victory_score(state) as f64;

    let (mut bf_me, mut bf_opp) = (0i64, 0i64);
    for bf in state.battlefields.values() {
        if bf.controller == Some(me) {
            bf_me += 1;
        } else if bf.controller == Some(opp) {
            bf_opp += 1;
        }
    }

    let perms: Vec<Perm<'_>> = state
        .permanents
        .iter()
        .map(|(id, perm)| {
            let unit = is_unit(state, id);
            Perm {
                controller: controller_of(state, &perm.card_id),
                unit,
                might: if unit { might_of(state, id) } else { 0 },
                location: &perm.location,
                exhausted: perm.exhausted,
                damage: perm.damage,
                gear: state.cards.get(id).is_some_and(|c| c.r#type == CardType::Gear),
            }
        })
        .collect();

    let mut acc = [Side::default(), Side::default()];
    let slot = |p: PlayerId| -> Option<usize> {
        // `{ [me]: ..., [opp]: ... }`: one object when there is no opponent.
        if p == opp {
            Some(1)
        } else if p == me {
            Some(0)
        } else {
            None
        }
    };
    for perm in &perms {
        let Some(s) = slot(perm.controller) else { continue };
        let side = &mut acc[s];
        if perm.gear {
            side.gear += 1;
        }
        // A unit gear (Lady of Clockwork) counts as a gear and as a unit.
        if !perm.unit {
            continue;
        }
        if matches!(perm.location, Location::Battlefield { .. }) {
            side.ub += 1;
            side.mb += perm.might;
        } else {
            side.ubase += 1;
            side.mbase += perm.might;
        }
        if !perm.exhausted {
            side.ready += 1;
        }
        if perm.damage > 0 {
            side.damaged += 1;
        }
    }
    let am = acc[slot(me).unwrap()];
    let ao = acc[1];

    // Might at each battlefield, per side.
    let (mut lead_me, mut lead_opp, mut empty, mut margin) = (0i64, 0i64, 0i64, 0i64);
    let (mut max_me, mut max_opp) = (0i64, 0i64);
    for bid in state.battlefield_order.iter() {
        let (mut m, mut o) = (0i64, 0i64);
        for perm in &perms {
            let Location::Battlefield { id } = perm.location else { continue };
            if id != bid || !perm.unit {
                continue;
            }
            if perm.controller == me {
                m += perm.might;
            } else {
                o += perm.might;
            }
        }
        if m == 0 && o == 0 {
            empty += 1;
        } else if m > o {
            lead_me += 1;
        } else if o > m {
            lead_opp += 1;
        }
        margin += (m - o).clamp(-6, 6);
    }
    for perm in &perms {
        if !perm.unit {
            continue;
        }
        if perm.controller == me {
            max_me = max_me.max(perm.might);
        } else {
            max_opp = max_opp.max(perm.might);
        }
    }
    let runes_me = pm.runes.len() as i64;
    let (mut affordable, mut hand_units, mut hand_spells) = (0i64, 0i64, 0i64);
    for id in pm.hand.iter() {
        let Some(c) = state.cards.get(id) else { continue };
        if cost_of(c) <= runes_me {
            affordable += 1;
        }
        if c.r#type == CardType::Unit {
            hand_units += 1;
        } else if c.r#type == CardType::Spell {
            hand_spells += 1;
        }
    }

    // Every facedown card, a second one at one battlefield (Bushwhack Trap) included.
    let facedown = every_facedown(state);
    let facedown_of = |p: PlayerId| facedown.iter().filter(|x| x.controller == p).count() as f64;
    let ready_of = |runes: &[Str]| runes.iter().filter(|r| state.runes.get(*r).is_some_and(|x| !x.exhausted)).count() as i64;
    let ready_runes = ready_of(&pm.runes);

    let mut f: Features = [0.0; N_FEATURES];
    let points_me = pm.points as f64;
    let points_opp = po.points as f64;
    f[0] = 1.0;
    f[1] = points_me / target;
    f[2] = points_opp / target;
    f[3] = 1.0 / (target - points_me).max(1.0);
    f[4] = 1.0 / (target - points_opp).max(1.0);
    f[5] = bf_me as f64;
    f[6] = bf_opp as f64;
    f[7] = am.ub as f64 / 4.0;
    f[8] = ao.ub as f64 / 4.0;
    f[9] = am.mb as f64 / 10.0;
    f[10] = ao.mb as f64 / 10.0;
    f[11] = am.ubase as f64 / 4.0;
    f[12] = ao.ubase as f64 / 4.0;
    f[13] = am.mbase as f64 / 10.0;
    f[14] = ao.mbase as f64 / 10.0;
    f[15] = am.ready as f64 / 4.0;
    f[16] = ao.ready as f64 / 4.0;
    f[17] = am.gear as f64 / 2.0;
    f[18] = ao.gear as f64 / 2.0;
    f[19] = pm.hand.len() as f64 / 5.0;
    f[20] = po.hand.len() as f64 / 5.0;
    f[21] = pm.runes.len() as f64 / 12.0;
    f[22] = po.runes.len() as f64 / 12.0;
    f[23] = ready_runes as f64 / 12.0;
    f[24] = pm.main_deck.len() as f64 / 40.0;
    f[25] = po.main_deck.len() as f64 / 40.0;
    f[26] = pm.xp.min(10) as f64 / 10.0;
    f[27] = po.xp.min(10) as f64 / 10.0;
    f[28] = facedown_of(me);
    f[29] = facedown_of(opp);
    f[30] = if pm.champion.is_some() { 1.0 } else { 0.0 };
    f[31] = if po.champion.is_some() { 1.0 } else { 0.0 };
    f[32] = if state.turn.player == me { 1.0 } else { 0.0 };
    f[33] = state.turn.number.min(30) as f64 / 30.0;
    f[34] = am.damaged as f64 / 4.0;
    f[35] = ao.damaged as f64 / 4.0;
    f[36] = lead_me as f64;
    f[37] = lead_opp as f64;
    f[38] = empty as f64;
    f[39] = margin as f64 / 6.0;
    f[40] = affordable as f64 / 4.0;
    f[41] = hand_units as f64 / 4.0;
    f[42] = hand_spells as f64 / 4.0;
    f[43] = if pm.legend_exhausted == Some(true) { 0.0 } else { 1.0 };
    f[44] = if po.legend_exhausted == Some(true) { 0.0 } else { 1.0 };
    f[45] = max_me as f64 / 8.0;
    f[46] = max_opp as f64 / 8.0;
    f[47] = (points_me - points_opp) / target;
    f[48] = (points_me / target) * (1.0 - points_opp / target);

    let (mut reactions, mut actions) = (0i64, 0i64);
    for id in pm.hand.iter() {
        let Some(c) = state.cards.get(id) else { continue };
        if c.r#type != CardType::Spell || cost_of(c) > ready_runes {
            continue;
        }
        if c.keywords.contains(&rb_data::Keyword::Reaction) {
            reactions += 1;
        } else if c.keywords.contains(&rb_data::Keyword::Action) {
            actions += 1;
        }
    }
    f[49] = ready_of(&po.runes) as f64 / 12.0;
    f[50] = reactions as f64 / 2.0;
    f[51] = actions as f64 / 2.0;

    let holds = holds_of(state, &perms, me, opp);
    let holds_opp = holds_of(state, &perms, opp, me);
    let n_bf = state.battlefield_order.len().max(1) as f64;
    f[52] = holds.0 as f64 / n_bf;
    f[53] = holds_opp.0 as f64 / n_bf;
    f[54] = holds.1 as f64 / n_bf;
    f[55] = holds_opp.1 as f64 / n_bf;
    f[56] = if state.turn.player == me { pm.scored_this_turn.len() as f64 / n_bf } else { 0.0 };
    // Points you'd have after scoring every battlefield you hold at your next turn start.
    f[57] = if pm.points + bf_me >= victory_score(state) { 1.0 } else { 0.0 };
    f[58] = if po.points + bf_opp >= victory_score(state) { 1.0 } else { 0.0 };
    f
}

/// "While a friendly unit defends alone, it gets +N [M]": N for this player's
/// legends, summed (a second one Neeko, Blending In added counts too), else 0.
/// `/defends alone, it gets \+(\d+)/`, the first match in the text.
fn lone_bonus(state: &GameState, p: PlayerId) -> i64 {
    const NEEDLE: &str = "defends alone, it gets +";
    let mut bonus = 0;
    for legend in legends_of(state, &p) {
        let text = state.cards.get(&legend).and_then(|c| c.text).unwrap_or_default();
        let mut rest: &str = &text;
        while let Some(at) = rest.find(NEEDLE) {
            rest = &rest[at + NEEDLE.len()..];
            let digits: &str = &rest[..rest.bytes().take_while(u8::is_ascii_digit).count()];
            if !digits.is_empty() {
                bonus += digits.parse::<i64>().unwrap_or(i64::MAX);
                break;
            }
        }
    }
    bonus
}

/// For the battlefields `p` controls: how many are held by a single unit, and how
/// many would survive the biggest attack `q` can send there next: every ready unit
/// `q` has at base (they can all move to one battlefield), counting `p`'s
/// lone-defender bonus. `(lone, safe)`.
fn holds_of(state: &GameState, perms: &[Perm<'_>], p: PlayerId, q: PlayerId) -> (i64, i64) {
    let mut threat = 0;
    let mut at: Vec<(Str, i64, i64)> = Vec::new();
    for perm in perms {
        if !perm.unit {
            continue;
        }
        if perm.controller == q && !perm.exhausted && matches!(perm.location, Location::Base { .. }) {
            threat += perm.might;
        }
        if perm.controller == p {
            if let Location::Battlefield { id } = perm.location {
                match at.iter_mut().find(|x| x.0 == *id) {
                    Some(cur) => {
                        cur.1 += 1;
                        cur.2 += perm.might;
                    }
                    None => at.push((*id, 1, perm.might)),
                }
            }
        }
    }
    let bonus = lone_bonus(state, p);
    let (mut lone, mut safe) = (0, 0);
    for (bid, bf) in state.battlefields.iter() {
        if bf.controller != Some(p) {
            continue;
        }
        let Some(mine) = at.iter().find(|x| x.0 == *bid) else { continue };
        if mine.1 == 1 {
            lone += 1;
        }
        if mine.2 + if mine.1 == 1 { bonus } else { 0 } > threat {
            safe += 1;
        }
    }
    (lone, safe)
}
