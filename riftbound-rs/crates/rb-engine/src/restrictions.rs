//! Port of `engine/src/restrictions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! The "can't" rules whose subject is not a permanent — a player, a
//! battlefield, or a spell on the chain.
//!
//! `layers.ts` answers the other half, for subjects that *are* permanents. The
//! split is R711's line rather than a convenience: a permanent goes through the
//! layer pipeline, and everything else has to have the board swept for it when
//! the question is asked, exactly as `costAurasFor` does for a card in a hand.
//!
//! Every reader here takes the same shape — find the auras, filter them by whom
//! they name and where they reach, ask whether any of them bites. A restriction
//! never loosens another, so "some" is always the right quantifier.

use crate::conditions::holds;
use crate::layers::{controller_of, parse_pid};
use crate::prelude::*;
use crate::state::{is_seated, legends_in, same_location};

/// Every restriction aura on the board, with where it is and whose it is.
///
/// Unlike `boardAuraSources`, an *uncontrolled* battlefield is included.
/// R190.6.d ignores a battlefield's instructions when they say "you" and nobody
/// holds it — but Rockfall Path's "Units can't be played here" says no such
/// thing, and an aura naming a side is filtered out below on its own.
///
/// TypeScript: `engine/src/restrictions.ts:38` (`auras`).
pub(crate) fn auras(state: &GameState, what: &EffectRestrictPlayerRestrictionWhat) -> Vec<AuraSource> {
    let mut found: Vec<AuraSource> = Vec::new();

    // Brynhir, Lilting Lullaby — the durational half. Its `targetId` *is* the
    // restricted player, so it names no side: reading it as `affects: friendly`
    // over that player makes it answer `reaches` unchanged.
    for modifier in &state.modifiers {
        let Modification::RestrictPlayer { restriction, .. } = &modifier.modification else { continue };
        if restriction.what != *what {
            continue;
        }
        if !is_seated(state, Some(modifier.target_id.as_str())) {
            continue;
        }
        found.push(AuraSource {
            restriction: BoardRestriction {
                what: restriction.what,
                affects: AbilityCostAuraAffects::Friendly,
                here: restriction.here,
                r#match: restriction.r#match.clone(),
                except_to_base: restriction.except_to_base,
                any_points: restriction.any_points,
                until_turn: restriction.until_turn,
            },
            controller: parse_pid(&modifier.target_id),
            location: None,
            source_id: None,
        });
    }

    let mut consider = |source_id: &str, controller: Option<PlayerId>, location: Option<Location>| {
        let Some(card) = state.cards.get(source_id) else { return };
        for ability in &card.abilities {
            let Ability::RestrictionAura {
                when,
                what: ability_what,
                affects,
                here,
                r#match,
                except_to_base,
                any_points,
                until_turn,
            } = ability
            else {
                continue;
            };
            if *ability_what != *what {
                continue;
            }
            // An aura that names a side needs a side to be relative to.
            if *affects != AbilityCostAuraAffects::Any && controller.is_none() {
                continue;
            }
            if let Some(when) = when {
                let context = ConditionContext {
                    controller: controller.unwrap_or(PlayerId::P1),
                    source_id: source_id.to_owned(),
                    targets: Vec::new(),
                    source_location: None,
                    source_alone: None,
                    paid_additional_cost: None,
                    played_from: None,
                    event_location: None,
                    source_might: None,
                    shown_off: None,
                };
                if !holds(state, when, &context) {
                    continue;
                }
            }
            found.push(AuraSource {
                restriction: BoardRestriction {
                    what: *ability_what,
                    affects: *affects,
                    here: *here,
                    r#match: r#match.clone(),
                    except_to_base: *except_to_base,
                    any_points: *any_points,
                    until_turn: *until_turn,
                },
                controller,
                location: location.clone(),
                source_id: Some(source_id.to_owned()),
            });
        }
    };

    for permanent in state.permanents.values() {
        consider(&permanent.card_id, Some(controller_of(state, &permanent.card_id)), Some(permanent.location.clone()));
    }
    for player in state.players.values() {
        // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
        for legend_id in legends_in(player) {
            consider(&legend_id, Some(player.id), None);
        }
    }
    for battlefield_id in &state.battlefield_order {
        consider(
            battlefield_id,
            state.battlefields.get(battlefield_id.as_str()).and_then(|b| b.controller),
            Some(Location::Battlefield { id: battlefield_id.clone() }),
        );
    }

    found
}

/// Whether an aura naming a side reaches `playerId`.
///
/// TypeScript: `engine/src/restrictions.ts:104` (`reaches`).
pub(crate) fn reaches(source: &AuraSource, player_id: &PlayerId) -> bool {
    let mine = source.controller == Some(*player_id);
    match source.restriction.affects {
        AbilityCostAuraAffects::Friendly => mine,
        AbilityCostAuraAffects::Enemy => !mine,
        AbilityCostAuraAffects::Any => true,
    }
}

/// "…*here*" — the aura only reaches its own battlefield. A source that is
/// nowhere reaches nothing rather than everything, the same reading
/// `awayFromSource` takes in `legalTargets`.
///
/// TypeScript: `engine/src/restrictions.ts:116` (`coversLocation`).
pub(crate) fn covers_location(source: &AuraSource, location: Option<&Location>) -> bool {
    if source.restriction.here.is_none() {
        return true;
    }
    match (&source.location, location) {
        (Some(at), Some(location)) => same_location(at, location),
        _ => false,
    }
}

/// Tianna Crownguard — "While I'm at a battlefield, opponents can't score
/// points." Forgotten Monument — "Players can't score here until their third
/// turn."
///
/// R470 makes scoring the usual consequence of holding a battlefield, so this
/// is asked of the battlefield being scored rather than of the player alone.
///
/// TypeScript: `engine/src/restrictions.ts:130` (`cannotScore`).
pub fn cannot_score(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    let location = Location::Battlefield { id: battlefield_id.to_owned() };
    auras(state, &EffectRestrictPlayerRestrictionWhat::Score).iter().any(|source| {
        if !reaches(source, player_id) {
            return false;
        }
        if !covers_location(source, Some(&location)) {
            return false;
        }
        // "until **their** third turn" counts that player's own turns, not the
        // game's: `turn.number` is shared by every seat (R115's turn queue), so a
        // seat's own turn count is how many times the queue has reached it.
        if let Some(until_turn) = source.restriction.until_turn {
            return own_turns_started(state, player_id) < until_turn;
        }
        true
    })
}

/// How many turns `playerId` has had, the current one included. R115.1's turn
/// queue visits the seats in order, so turn N belongs to seat (N - 1) mod
/// seats, and a seat has had one turn for each time the queue reached it.
///
/// TypeScript: `engine/src/restrictions.ts:154` (`ownTurnsStarted`).
pub(crate) fn own_turns_started(state: &GameState, player_id: &PlayerId) -> i64 {
    let Some(seat) = state.turn_order.iter().position(|p| p == player_id) else { return 0 };
    let passed = state.turn.number - 1 - seat as i64;
    if passed < 0 {
        0
    } else {
        passed.div_euclid(state.turn_order.len() as i64) + 1
    }
}

/// Tianna Crownguard — "opponents can't gain points", from any source.
///
/// TypeScript: `engine/src/restrictions.ts:162` (`cannotGainPoints`).
pub fn cannot_gain_points(state: &GameState, player_id: &PlayerId) -> bool {
    auras(state, &EffectRestrictPlayerRestrictionWhat::Score)
        .iter()
        .any(|source| source.restriction.any_points.is_some() && reaches(source, player_id))
}

/// Brynhir Thundersong — "opponents can't play cards this turn"; Lilting
/// Lullaby — "its controller can't play spells this turn"; Fallen Feline —
/// "opponents can't play spells with that name"; Mageseeker Warden —
/// "opponents can only play units to their base"; Rockfall Path — "Units can't
/// be played here".
///
/// One question, because they differ only in what they name: the player, the
/// card, and the destination are all qualifiers on the same restriction.
///
/// TypeScript: `engine/src/restrictions.ts:176` (`cannotPlay`).
pub fn cannot_play(state: &GameState, player_id: &PlayerId, card_id: &str, destination: Option<&Location>) -> bool {
    let Some(card) = state.cards.get(card_id) else { return false };

    // Ol' Poro — "I can't be played on your first, second, or third turns."
    // A card's own restriction on being played, read off it in hand.
    for ability in &card.abilities {
        if let Ability::PlayRestriction { when } = ability {
            let context = ConditionContext {
                controller: *player_id,
                source_id: card_id.to_owned(),
                targets: Vec::new(),
                source_location: None,
                source_alone: None,
                paid_additional_cost: None,
                played_from: None,
                event_location: None,
                source_might: None,
                shown_off: None,
            };
            if holds(state, when, &context) {
                return true;
            }
        }
    }

    auras(state, &EffectRestrictPlayerRestrictionWhat::Play).iter().any(|source| {
        if !reaches(source, player_id) {
            return false;
        }

        let r#match = source.restriction.r#match.as_ref();
        if let Some(t) = r#match.and_then(|m| m.r#type) {
            if card.r#type != t {
                return false;
            }
        }
        if let Some(name) = r#match.and_then(|m| m.name.as_ref()) {
            if card.name != *name {
                return false;
            }
        }
        // Fallen Feline — "spells with that name": nothing named, nothing forbidden.
        if r#match.is_some_and(|m| m.source_named_spell.is_some()) {
            let named = match &source.source_id {
                None => None,
                Some(id) => state.permanents.get(id.as_str()).and_then(|p| p.named_spell.as_ref()),
            };
            match named {
                None => return false,
                Some(named) if card.name != *named => return false,
                _ => {}
            }
        }

        // "…can only play units to their base" forbids everywhere *but* the base,
        // which is the one qualifier that inverts rather than narrows.
        if source.restriction.except_to_base.is_some() {
            return matches!(destination, Some(d) if !matches!(d, Location::Base { .. }));
        }
        // Rockfall Path restricts a destination; Brynhir restricts the play
        // outright. With no destination in hand the narrower one does not answer.
        covers_location(source, destination)
    })
}

/// Mel, Newly Awakened — "your spells and abilities can't be countered".
///
/// Decree of Rage's printed "This can't be countered" is the [Uncounterable]
/// keyword instead, read straight off the card: R711 leaves a spell on the
/// chain on its printed values, and a keyword is one.
///
/// TypeScript: `engine/src/restrictions.ts:223` (`cannotBeCountered`).
pub fn cannot_be_countered(state: &GameState, card_id: &str, controller: &PlayerId) -> bool {
    let _ = card_id;
    auras(state, &EffectRestrictPlayerRestrictionWhat::BeCountered).iter().any(|source| reaches(source, controller))
}

/// Noxus Saboteur — "Your opponents' [Hidden] cards can't be revealed here."
///
/// R421.4 is the whole of what this can forbid: nothing else in the pool
/// reveals a facedown card. Scuttle Crab's "you can look at their facedown
/// cards" is not a reveal — R424.2.b says showing Private information "does
/// not count as revealing and does not trigger any effects that trigger when
/// cards are revealed" — and Monster Harpoon only reaches your own.
///
/// `playerId` is whose facedown card it is, which is what "your opponents'"
/// names.
///
/// TypeScript: `engine/src/restrictions.ts:245` (`cannotBeRevealed`).
pub fn cannot_be_revealed(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    let location = Location::Battlefield { id: battlefield_id.to_owned() };
    auras(state, &EffectRestrictPlayerRestrictionWhat::BeRevealed)
        .iter()
        .any(|source| reaches(source, player_id) && covers_location(source, Some(&location)))
}
