//! Port of `engine/src/pay-now.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(clippy::too_many_arguments)]

use crate::cost::{domain_key, player_key, spend};
use crate::prelude::*;
use crate::state::seat_of;

/// JS `xs.slice(0, end)`: a negative `end` counts back from the length.
fn slice_end(len: usize, end: i64) -> usize {
    let len = len as i64;
    let end = if end < 0 { (len + end).max(0) } else { end.min(len) };
    end as usize
}

/// A price paid in the middle of something else, where the player has no step
/// of their own to tap runes in: Unlicensed Armory's "you may pay [Fury] to heal
/// it, exhaust it, and recall it instead", paid as a death is being replaced.
///
/// R357.1.a lets resources be added while paying, so the pool pays first and,
/// when it can't, the runes pay directly: ready runes are exhausted for the
/// Energy, then runes are recycled for the Power, exhausted ones first. The
/// same reading the engine takes for a triggered ability's cost; the player
/// does not pick which runes.
///
/// TypeScript: `engine/src/pay-now.ts:17` (`payNow`).
pub fn pay_now(state: &GameState, controller: &PlayerId, source_id: &str, cost: &Cost) -> Option<PayNowResult> {
    let seat = seat_of(state, controller);
    let pooled = spend(
        &seat.rune_pool,
        cost,
        &PaymentPurpose::ActivateAbility { source_type: None, in_showdown: Some(state.showdown.is_some()) },
    );
    if let Some(pooled) = pooled {
        let mut next = state.clone();
        next.players.insert(player_key(controller).to_string().into(), PlayerState { rune_pool: pooled, ..seat });
        return Some(PayNowResult {
            state: next,
            events: vec![GameEvent::CostPaid {
                player_id: *controller,
                card_id: source_id.to_string().into(),
                cost: cost.clone(),
                for_ability: None,
            }],
        });
    }

    let mut runes = state.runes.clone();
    // `new Set(...)`: the domains with Power owed, in key order.
    let needed: Vec<&str> = cost
        .power
        .iter()
        .filter(|(_, n)| **n > 0)
        .map(|(domain, _)| domain.as_str())
        .collect();
    let is_needed = |rune: Option<&RuneState>| rune.is_some_and(|rune| needed.contains(&domain_key(&rune.domain)));
    let mut ready: Vec<Str> = seat
        .runes
        .iter()
        .filter(|id| runes.get(id.as_str()).is_some_and(|rune| !rune.exhausted))
        .cloned()
        .collect();
    // Needed-domain runes first, stable (port/DETERMINISM.md section 3).
    ready.sort_by(|a, b| {
        let a_key = is_needed(runes.get(a.as_str())) as i64;
        let b_key = is_needed(runes.get(b.as_str())) as i64;
        (b_key - a_key).cmp(&0)
    });
    if (ready.len() as i64) < cost.energy {
        return None;
    }
    for id in &ready[..slice_end(ready.len(), cost.energy)] {
        if let Some(rune) = runes.get_mut(id.as_str()) {
            rune.exhausted = true;
        }
    }

    let mut recycled: Vec<Str> = Vec::new();
    let mut pick = |runes: &IndexMap<Str, RuneState>, domain: Option<&str>, count: i64| -> bool {
        let mut pool: Vec<Str> = seat
            .runes
            .iter()
            .filter(|id| {
                !recycled.contains(id)
                    && (domain.is_none() || runes.get(id.as_str()).map(|rune| domain_key(&rune.domain)) == domain)
            })
            .cloned()
            .collect();
        // Exhausted ones first, stable.
        pool.sort_by(|a, b| {
            let a_key = runes.get(a.as_str()).is_some_and(|rune| rune.exhausted) as i64;
            let b_key = runes.get(b.as_str()).is_some_and(|rune| rune.exhausted) as i64;
            (b_key - a_key).cmp(&0)
        });
        if (pool.len() as i64) < count {
            return false;
        }
        let end = slice_end(pool.len(), count);
        recycled.extend(pool[..end].iter().cloned());
        true
    };
    // `Object.entries(cost.power)`: key order decides which runes go to the
    // bottom of the rune deck first (port/DETERMINISM.md section 1).
    for (domain, n) in &cost.power {
        if !pick(&runes, Some(domain.as_str()), *n) {
            return None;
        }
    }
    if !pick(&runes, None, cost.any_power) {
        return None;
    }

    for id in &recycled {
        runes.shift_remove(id.as_str());
    }
    let mut next = state.clone();
    next.runes = runes;
    let mut rune_deck = seat.rune_deck.clone();
    rune_deck.extend(recycled.iter().cloned());
    let seat_runes: Vec<Str> = seat.runes.iter().filter(|id| !recycled.contains(id)).cloned().collect();
    next.players.insert(
        player_key(controller).to_string().into(),
        PlayerState { runes: seat_runes.into(), rune_deck, ..seat.clone() },
    );
    let mut events: Vec<GameEvent> = recycled
        .iter()
        .map(|card_id| GameEvent::RuneRecycled { player_id: *controller, card_id: card_id.clone() })
        .collect();
    events.push(GameEvent::CostPaid {
        player_id: *controller,
        card_id: source_id.to_string().into(),
        cost: cost.clone(),
        for_ability: None,
    });
    Some(PayNowResult { state: next, events })
}
