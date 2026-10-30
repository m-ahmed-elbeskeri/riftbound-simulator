//! Port of `engine/src/show-off.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R832 (2026-10-09) — Show Off. "As you play [me/this], you may reveal
//! [Object] from your hand and/or pick [Object] from among friendly game
//! objects on the board" (R832.1.c).
//!
//! R832.1.c.2 puts the decision "during the process of finalizing" the card,
//! with R355.1's other "as you play me" choices, and this engine carries every
//! one of those in the play action itself (targets, modes, which costs to pay).
//! So Show Off is a field of the action: `showOff` names the card revealed or
//! the object picked, and leaving it out is choosing not to. `legalActions`
//! offers each answer, and `playUnitFromHand` / `playSpell` hold the action to
//! `showOffChoices`.
//!
//! One [Show Off] a card and one object shown: every card in the pool asks for
//! a single object. R832.1.b.1's sets ("five units with different names") and
//! R832.2's second instance granted by another source are not built
//! (mechanic-survey.md).
#![allow(clippy::too_many_arguments)]

use crate::layers::{characteristics_of, controller_of, is_unit};
use crate::prelude::*;
use crate::state::{legends_in, seat_ref};

/// The [Show Off] a card prints (R832.3: having it is a characteristic of the card).
///
/// TypeScript: `engine/src/show-off.ts:26` (`showOffOf`).
pub fn show_off_of(state: &GameState, card_id: &str) -> Option<ShowOffAbility> {
    let card = state.cards.get(card_id)?;
    for ability in &card.abilities {
        if let Ability::ShowOff { r#match } = ability {
            return Some(ShowOffAbility { kind: ShowOffAbilityKind::ShowOff, r#match: r#match.clone() });
        }
    }
    None
}

/// Whether one object answers the requirement. Read through the layers, which
/// for a card in a hand is its printed values (R711) and for an object on the
/// board is what it is now: a unit made a Mech by its Equipment is "a Mech".
///
/// TypeScript: `engine/src/show-off.ts:38` (`answers`).
pub(crate) fn answers(state: &GameState, card_id: &str, r#match: &ShowOffMatch) -> bool {
    let Some(card) = state.cards.get(card_id) else { return false };
    let now = characteristics_of(state, card_id, None);
    if let Some(wanted) = &r#match.r#type {
        if now.r#type != *wanted {
            // A gear that is also a unit on the board is "a unit" (`isUnit`).
            if !(*wanted == CardType::Unit && state.permanents.contains_key(card_id) && is_unit(state, card_id)) {
                return false;
            }
        }
    }
    if let Some(tag) = &r#match.tag {
        if !now.tags.contains(tag) {
            return false;
        }
    }
    if let Some(keyword) = &r#match.keyword {
        if !now.keywords.contains(keyword) {
            return false;
        }
    }
    if let Some(min_energy) = r#match.min_energy {
        if now.cost.energy < min_energy {
            return false;
        }
    }
    // R185 — "Tokens are not cards".
    if r#match.card.is_some() && card.is_token.is_some() {
        return false;
    }
    true
}

/// Everything `playerId` could show off as they play `cardId`: nothing, if the
/// card has no [Show Off].
///
/// - A card in their hand. The card being played is not there to be shown:
///   R354 moves it to the chain before any choice is made.
/// - A friendly object on the board (R107): a unit or gear they control, or
///   their Legend. A unit cannot pick itself, being nowhere on the board yet.
///   A facedown card is not offered at all: its front side "cannot be
///   referenced" (R129.4, R811.5.a; radiance-rules-update.md, Gutter
///   Guardian), and it stands in no zone this looks at.
///
/// Runes and a controlled battlefield are friendly objects on the board too.
/// They could only ever answer a bare "[Show Off] a card", where the Legend
/// already does, and they show the same thing it does (no Might, no cost), so
/// they are not offered as further answers.
///
/// TypeScript: `engine/src/show-off.ts:71` (`showOffChoices`).
pub fn show_off_choices(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<String> {
    let Some(ability) = show_off_of(state, card_id) else { return Vec::new() };
    let seat = seat_ref(state, player_id);
    let in_hand: Vec<String> = seat.hand.iter().filter(|id| id.as_str() != card_id && answers(state, id, &ability.r#match)).cloned().collect();
    let friendly: Vec<String> = state
        .permanents
        .values()
        .filter(|permanent| permanent.card_id != card_id && controller_of(state, &permanent.card_id) == *player_id)
        .map(|permanent| permanent.card_id.clone())
        .collect();
    let on_board: Vec<String> = friendly.into_iter().filter(|id| answers(state, id, &ability.r#match)).collect();
    // Every legend in their Legend Zone, one Neeko added included (R107.4.d.1).
    let legend: Vec<String> = legends_in(seat).into_iter().filter(|id| id != card_id && answers(state, id, &ability.r#match)).collect();
    let mut out = in_hand;
    out.extend(on_board);
    out.extend(legend);
    out
}

/// R832.1.d.1 — "The information referenced in this way is checked when the
/// card/s in question are shown off during finalization. Any later changes to
/// the shown off objects will not be considered." What is kept is therefore a
/// copy of the numbers and not the object: Primordial Roar deals the Might its
/// unit had as it was shown, whether that unit has since been weakened,
/// returned to hand or discarded (radiance-rules-update.md).
///
/// TypeScript: `engine/src/show-off.ts:93` (`snapshotShownOff`).
pub fn snapshot_shown_off(state: &GameState, player_id: &PlayerId, shown_id: &str) -> ShownOff {
    let now = characteristics_of(state, shown_id, None);
    let from = if seat_ref(state, player_id).hand.iter().any(|id| id == shown_id) { ShownOffFrom::Hand } else { ShownOffFrom::Board };
    let unit = now.r#type == CardType::Unit || (state.permanents.contains_key(shown_id) && is_unit(state, shown_id));
    ShownOff {
        card_id: shown_id.to_owned(),
        from,
        name: now.name.clone(),
        r#type: now.r#type,
        might: if unit { Some(now.might) } else { None },
        energy: now.cost.energy,
        power: now.cost.any_power + now.cost.power.values().sum::<i64>(),
        tags: now.tags.clone(),
        keywords: now.keywords.clone(),
    }
}
