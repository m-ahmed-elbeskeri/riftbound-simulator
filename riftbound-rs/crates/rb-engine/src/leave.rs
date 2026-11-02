//! Port of `engine/src/leave.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
#![allow(clippy::too_many_arguments)]

use indexmap::IndexSet;

use crate::decisions::NO_TARGET;
use crate::prelude::*;

/// R124 — "A Game Object that changes zones to or from a Non-Board Zone becomes
/// a new object for the purposes of tracking that object." R124.1 — "all
/// Temporary Modifications of all kinds cease to be tracked on it in all
/// capacities. Examples: Damage is cleared. Counters are removed. Granted
/// Keywords are no longer granted. Statuses are cleared."
///
/// A permanent's own record (`PermanentState`: damage, buff, stun, Empowered,
/// "attached this turn", moves this turn) goes with the permanent. Everything
/// the engine tracks *by card id* outside that record has to be dropped by
/// hand, because the id outlives the object: a unit returned to hand and
/// played again the same turn has the id it had before, and without this it
/// came back wearing Punch First's +5.
///
/// What is dropped for each card that left the board:
///
/// - every modifier applied to it (Might, granted keywords and abilities,
///   control changes, copy effects, restrictions, death shields), whatever its
///   duration. R801.3.a.3 says the same of a keyword granted with no duration:
///   it lasts "as long as that Game Object remains on the Board";
/// - damage replacements that watch it (R437.1.b);
/// - the turn's tallies kept under its id (R383.3.e's "once each turn", a
///   per-turn activation limit, modes already chosen): the new object has
///   triggered and chosen nothing;
/// - its last-seen Might (R709 — a new arrival is read against its printed
///   Might again, R711);
/// - it as a target of anything waiting to resolve. R359.3.e.4 — "If a target
///   changes Zones to or from a Non-Board Zone and then returns to its
///   original zone, it is no longer a legal target, because it's not treated
///   as the same object." Chain items and delayed effects that chose it lose
///   the choice, so coming back does not put it under them again.
///
/// Modifiers that belong to a *player* (a play permission, a cost change) and
/// modifiers this card was only the source of are left alone: R124 is about
/// what is tracked on the object, not about what it did.
///
/// Returns the same state when nothing was tracked, so the layer memo, which
/// keys on the identity of `modifiers`, survives the common case. (Rust has no
/// memo, and returns an equal copy.)
///
/// TypeScript: `engine/src/leave.ts:43` (`forgetObjects`).
pub fn forget_objects(state: &GameState, card_ids: &[Str]) -> GameState {
    if card_ids.is_empty() {
        return state.clone();
    }
    let gone: IndexSet<&str> = card_ids.iter().map(Str::as_str).collect();
    let mut next = state.clone();

    if state.modifiers.iter().any(|modifier| gone.contains(modifier.target_id.as_str())) {
        next.modifiers = state.modifiers.iter().filter(|modifier| !gone.contains(modifier.target_id.as_str())).cloned().collect();
    }

    if state.damage_replacements.iter().any(|entry| entry.target_id.as_deref().is_some_and(|id| gone.contains(id))) {
        next.damage_replacements = state
            .damage_replacements
            .iter()
            .filter(|entry| entry.target_id.as_deref().is_none_or(|id| !gone.contains(id)))
            .cloned()
            .collect();
    }

    let tallies: Vec<&Str> =
        state.triggered_this_turn.keys().filter(|key| card_ids.iter().any(|id| tally_names(key, id))).collect();
    if !tallies.is_empty() {
        let mut kept = state.triggered_this_turn.clone();
        for key in tallies {
            kept.shift_remove(key);
        }
        next.triggered_this_turn = kept;
    }

    if let Some(might_seen) = &state.might_seen {
        if card_ids.iter().any(|id| might_seen.contains_key(id)) {
            let mut seen = might_seen.clone();
            for id in card_ids {
                seen.shift_remove(id);
            }
            next.might_seen = Some(seen);
        }
    }

    // R124 — what static passives were taking off it goes the same way, so coming
    // back under one is a reduction going from nothing to something (`observe_might`).
    if let Some(reductions_seen) = &state.reductions_seen {
        if card_ids.iter().any(|id| reductions_seen.contains_key(id)) {
            let mut seen = reductions_seen.clone();
            for id in card_ids {
                seen.shift_remove(id);
            }
            next.reductions_seen = Some(seen);
        }
    }

    let hits = |targets: &[Str]| targets.iter().any(|id| gone.contains(id.as_str()));
    let forget = |targets: &[Str]| -> Vec<Str> {
        targets.iter().map(|id| if gone.contains(id.as_str()) { NO_TARGET.into() } else { id.clone() }).collect()
    };

    if state.chain.iter().any(|item| hits(chain_targets(item))) {
        next.chain = state
            .chain
            .iter()
            .map(|item| {
                if !hits(chain_targets(item)) {
                    return item.clone();
                }
                let mut item = item.clone();
                let forgotten = forget(chain_targets(&item));
                match &mut item {
                    ChainItem::Spell { targets, .. } | ChainItem::Trigger { targets, .. } | ChainItem::Ability { targets, .. } => *targets = forgotten,
                }
                item
            })
            .collect();
    }

    if state.delayed.iter().any(|entry| hits(&entry.targets)) {
        next.delayed = state
            .delayed
            .iter()
            .map(|entry| {
                if !hits(&entry.targets) {
                    return entry.clone();
                }
                let mut entry = entry.clone();
                entry.targets = forget(&entry.targets);
                entry
            })
            .collect();
    }

    // R440.3.b (2026-10-09) — a legend added to a Legend Zone "while I'm on the
    // board" (Neeko, Blending In) ceases to exist once its permanent leaves
    // (R107.4.d.2: it may be removed, and exists nowhere else). Anything tracked
    // on it goes too, as for any object that is gone.
    let mut ended_legends: Vec<Str> = Vec::new();
    let mut players = next.players.clone();
    for player_id in &next.turn_order {
        let key = crate::state::player_key(player_id);
        let Some(seat) = players.get(key) else { continue };
        let Some(added) = &seat.added_legends else { continue };
        if !added.iter().any(|legend| gone.contains(legend.while_on_board.as_str())) {
            continue;
        }
        ended_legends.extend(added.iter().filter(|legend| gone.contains(legend.while_on_board.as_str())).map(|legend| legend.card_id.clone()));
        let mut seat = seat.clone();
        seat.added_legends = Some(added.iter().filter(|legend| !gone.contains(legend.while_on_board.as_str())).cloned().collect());
        players.insert(key.into(), seat);
    }
    if !ended_legends.is_empty() {
        next.players = players;
        next = forget_objects(&next, &ended_legends);
    }

    next
}

/// A chain item's targets, whichever kind it is.
fn chain_targets(item: &ChainItem) -> &[Str] {
    match item {
        ChainItem::Spell { targets, .. } | ChainItem::Trigger { targets, .. } | ChainItem::Ability { targets, .. } => targets,
    }
}

/// `key.indexOf(id, from)`: the first place `id` starts in `key` at or after
/// `from` (clamped to the end, as JavaScript does). Byte positions; every key
/// and id is ASCII (port/DETERMINISM.md).
fn index_of(key: &[u8], id: &[u8], from: usize) -> Option<usize> {
    let from = from.min(key.len());
    if id.is_empty() {
        return Some(from);
    }
    if id.len() > key.len() {
        return None;
    }
    (from..=key.len() - id.len()).find(|&at| &key[at..at + id.len()] == id)
}

/// Whether a turn tally is kept under this card's id. The keys are built as
/// `<id>#<ability>`, `<label>:<id>`, `<label>:<id>#<ability>` and
/// `<label>:<id>:<mode>`, so the id is always bounded by the start of the key
/// or a `:` on one side and by `#`, `:` or the end on the other. Tallies kept
/// under a player (`unitDied:p1`) never match a card.
///
/// TypeScript: `engine/src/leave.ts:121` (`tallyNames`).
pub(crate) fn tally_names(key: &str, id: &str) -> bool {
    let (key, id) = (key.as_bytes(), id.as_bytes());
    let mut at = index_of(key, id, 0);
    while let Some(start) = at {
        let before = if start == 0 { b':' } else { key[start - 1] };
        let after = if start + id.len() == key.len() { b':' } else { key[start + id.len()] };
        if before == b':' && (after == b'#' || after == b':') {
            return true;
        }
        at = index_of(key, id, start + 1);
    }
    false
}

/// The cards that were permanents in `before` and are not in `after`: what an
/// effect, a kill or a cost just took off the board.
///
/// TypeScript's shortcut (`before.permanents === after.permanents` gives `[]`)
/// is left out: when the records are the same, the walk finds nothing either.
///
/// TypeScript: `engine/src/leave.ts:136` (`departed`).
pub fn departed(before: &GameState, after: &GameState) -> Vec<Str> {
    before.permanents.keys().filter(|card_id| !after.permanents.contains_key(*card_id)).cloned().collect()
}

/// `forgetObjects` for whatever left the board between two states.
///
/// TypeScript: `engine/src/leave.ts:146` (`forgetDeparted`).
pub fn forget_departed(before: &GameState, after: &GameState) -> GameState {
    forget_objects(after, &departed(before, after))
}
