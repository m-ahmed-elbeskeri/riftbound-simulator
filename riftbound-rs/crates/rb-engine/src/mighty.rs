//! Port of `engine/src/mighty.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

use crate::layers::{abilities_of, chars, controller_of, is_unit, might_of};
use crate::state::parse_player;

/// R708 — "A Unit 'is Mighty' as long as its Might is 5 or greater."
const MIGHTY: i64 = 5;

/// `reductionsSeen`'s shape: per unit, what each player's passives take off it.
type Reductions = IndexMap<Str, IndexMap<Str, i64>>;

/// R709 — "A Unit 'becomes Mighty' at the moment its Might changes from being
/// less than 5 to being 5 or greater." R370.1.a calls that moment an event
/// "that results from ... a Game Object changing state", and R710 has a unit on
/// the board "evaluated according to [its] current Might". So the crossing
/// belongs to the derived number, whatever moved it: a Might modifier, a buff,
/// an Equipment arriving or leaving, [Empowered] text switching on (R828.1.b.1),
/// an aura's source arriving, [Assault] while attacking, a "this turn" bonus
/// lapsing and being given again.
///
/// None of those can be trusted to report it themselves (most of them are
/// passives nobody "applies"), so the crossing is found by looking: the state
/// remembers the Might each unit on the board was last seen with
/// (`mightSeen`), and `observeMight` compares that with the Might the layers
/// give now. It is the only place `becameMighty` and `mightReached` are made,
/// which is what keeps one crossing to one event however many effects took
/// part in it. A unit that is still Mighty raises nothing, and one that dropped
/// under 5 and came back raises it again, because the drop was seen too.
///
/// A unit seen for the first time is compared with its printed Might: R711
/// evaluates it by that number until it is on the board. A printed 5 that
/// arrives was Mighty already and does not become it; a printed 4 that arrives
/// under a +1 does (mechanic-survey.md).
///
/// The record is plain data rebuilt from the board each time, so it is
/// deterministic and serializes with the rest of the state.
///
/// TypeScript: `engine/src/mighty.ts:35` (`observeMight`).
pub fn observe_might(state: &GameState) -> Progress {
    let mut out = state.clone();
    let events = observe_might_in_place(&mut out);
    Progress { state: out, events }
}

/// `observeMight` on a state being worked on: the queue looks around every
/// task, and most looks change nothing.
pub(crate) fn observe_might_in_place(current: &mut GameState) -> Vec<GameEvent> {
    // A state nobody has looked at yet (a test fixture, a game saved before the
    // record existed) is noted as it stands and reports nothing: there is no
    // earlier Might to have crossed from.
    let state: &GameState = current;
    let Some(seen) = &state.might_seen else {
        *current = with_might_seen(current);
        return Vec::new();
    };
    if crate::layers::looked_quiet(state) {
        return Vec::new();
    }

    let mut next: Vec<(Str, i64)> = Vec::with_capacity(seen.len());
    let mut events: Vec<GameEvent> = Vec::new();
    let mut changed = false;
    let mut units: usize = 0;
    // Ahri, Confident — the same looking, for static -[M]: "a 3 [M] unit being
    // stunned and receiving a -2 [M] effect from Leona, Zealot's passive
    // ability" is its controller reducing that unit's Might, though nothing
    // resolved to do it (radiance-rules-update.md). What each player's passives
    // take off each unit is remembered (`reductionsSeen`), and going from
    // nothing to something is the reduction. A passive that was already taking
    // something and now takes more is "not a new Might reduction effect", and
    // reports nothing.
    let reduced_before = state.reductions_seen.as_ref();
    let mut reduced_now: Reductions = IndexMap::default();
    for permanent in state.permanents.values() {
        let card_id = &permanent.card_id;
        let Some(card) = state.cards.get(card_id) else { continue };
        if !is_unit(state, card_id) {
            continue;
        }
        units += 1;
        let characteristics = chars(state, card_id);
        let now = characteristics.might;
        next.push((*card_id, now));
        if let Some(reduced) = &characteristics.reduced_by {
            reduced_now.insert(card_id.clone(), reduced.clone());
            for (player, amount) in reduced {
                if *amount <= 0 {
                    continue;
                }
                let before = reduced_before.and_then(|r| r.get(card_id)).and_then(|r| r.get(player)).copied().unwrap_or(0);
                if before > 0 {
                    continue;
                }
                let Some(player_id) = parse_player(player) else {
                    panic!("reducedBy names {player}, which is not a player");
                };
                events.push(GameEvent::MightReduced { player_id, card_id: card_id.clone(), amount: *amount, passive: Some(True) });
            }
        }
        let noted = seen.get(card_id).copied();
        // A gear that has just become a unit is first seen at its base Might,
        // as a card arriving is at its printed one: becoming a 5 [M] unit gear is
        // not becoming Mighty (mechanic-survey.md).
        let was = match noted {
            Some(noted) => noted,
            None => {
                if card.r#type == CardType::Unit {
                    card.might.unwrap_or(0)
                } else {
                    characteristics.base_might
                }
            }
        };
        if noted != Some(now) {
            changed = true;
        }
        if was == now {
            continue;
        }

        if was < MIGHTY && now >= MIGHTY {
            events.push(GameEvent::BecameMighty { player_id: controller_of(state, card_id), card_id: card_id.clone() });
        }
        // Renekton, Brute — "When my Might becomes 10 or more". The same crossing
        // at another number, reported only for a unit that watches for it.
        let mut reached: Vec<i64> = Vec::new();
        for ability in abilities_of(state, card_id).iter() {
            let Ability::Triggered { trigger: TriggerCondition::MightReached { at_least, .. }, .. } = ability else { continue };
            let at_least = *at_least;
            if was < at_least && now >= at_least && !reached.contains(&at_least) {
                reached.push(at_least);
                events.push(GameEvent::MightReached { player_id: controller_of(state, card_id), card_id: card_id.clone(), at_least });
            }
        }
    }
    // A unit that left the board is forgotten: if it returns it is a new
    // arrival, read against its printed Might again.
    let mights_same = !changed && units == seen.len();
    // `JSON.stringify(reducedNow) === JSON.stringify(reducedBefore ?? {})`:
    // key order counts (port/DETERMINISM.md, section 1).
    let reduced_same = if reduced_now.is_empty() {
        reduced_before.is_none()
    } else {
        match reduced_before {
            Some(before) => same_in_order(&reduced_now, before),
            None => false,
        }
    };
    if mights_same && reduced_same {
        if events.is_empty() {
            crate::layers::note_looked_quiet(state);
        }
        return events;
    }
    current.reductions_seen = None;
    if !mights_same {
        current.might_seen = Some(next.into_iter().collect::<IndexMap<Str, i64>>().into());
    }
    if !reduced_now.is_empty() {
        current.reductions_seen = Some(reduced_now.into());
    }
    events
}

/// Two `reductionsSeen` records with the same entries in the same order, as
/// `JSON.stringify` would print them alike.
fn same_in_order(a: &Reductions, b: &Reductions) -> bool {
    a.len() == b.len()
        && a.iter().zip(b.iter()).all(|((ka, va), (kb, vb))| ka == kb && va.len() == vb.len() && va.iter().zip(vb.iter()).all(|(x, y)| x == y))
}

/// What each player's static passives take off each unit's Might right now.
///
/// TypeScript: `engine/src/mighty.ts:115` (`currentReductions`).
pub(crate) fn current_reductions(state: &GameState) -> IndexMap<Str, IndexMap<Str, i64>> {
    let mut out: Reductions = IndexMap::default();
    for permanent in state.permanents.values() {
        if !is_unit(state, &permanent.card_id) {
            continue;
        }
        if let Some(reduced) = &chars(state, &permanent.card_id).reduced_by {
            out.insert(permanent.card_id, reduced.clone());
        }
    }
    out
}

/// The Might of every unit on the board, as the layers give it now (R710).
///
/// TypeScript: `engine/src/mighty.ts:126` (`currentMights`).
pub(crate) fn current_mights(state: &GameState) -> IndexMap<Str, i64> {
    let mut mights: IndexMap<Str, i64> = IndexMap::default();
    for permanent in state.permanents.values() {
        if !is_unit(state, &permanent.card_id) {
            continue;
        }
        mights.insert(permanent.card_id.clone(), might_of(state, &permanent.card_id));
    }
    mights
}

/// Notes the board as it stands before an action, for a state that has no
/// record yet. Without it the first look would come after the action, and a
/// crossing the action itself caused would have nothing to be measured from.
///
/// TypeScript: `engine/src/mighty.ts:140` (`withMightSeen`).
pub fn with_might_seen(state: &GameState) -> GameState {
    if state.might_seen.is_some() {
        return state.clone();
    }
    // The static reductions already standing are noted with it, for the same
    // reason: only one that begins afterwards is a reduction someone made.
    let reductions = current_reductions(state);
    let mut next = state.clone();
    next.might_seen = Some(current_mights(state).into());
    if !reductions.is_empty() {
        next.reductions_seen = Some(reductions.into());
    }
    next
}
