//! Port of `engine/src/conditions.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! A yes/no question a card asks about the board. Deliberately a short list of
//! concrete questions rather than an expression language: every entry here is
//! one a printed card actually asks, and the card is named beside it.

use crate::layers::{controller_of, is_unit, keywords_of, might_of, pid_str, tags_of};
use crate::prelude::*;
use crate::scoring::victory_score;
use crate::state::{legend_empowered, legend_seat, opponents_of, permanents_at, played_by, seat_of};

/// `context.targets[index]`, `undefined` for an index that is out of range.
fn target_at(context: &ConditionContext, index: i64) -> Option<&Str> {
    if index < 0 {
        return None;
    }
    context.targets.get(index as usize)
}

/// `state.triggeredThisTurn[key] ?? 0`.
fn tally(state: &GameState, key: &str) -> i64 {
    state.triggered_this_turn.get(key).copied().unwrap_or(0)
}

/// TypeScript: `engine/src/conditions.ts:379` (`locationOf`).
pub(crate) fn location_of(state: &GameState, card_id: &str, context: &ConditionContext) -> Option<Location> {
    if let Some(live) = state.permanents.get(card_id) {
        return Some(live.location.clone());
    }
    if card_id == context.source_id {
        context.source_location.clone()
    } else {
        None
    }
}

/// TypeScript: `engine/src/conditions.ts:389` (`unitsAtLocation`).
pub(crate) fn units_at_location(state: &GameState, location: &Location) -> Vec<PermanentState> {
    permanents_at(state, location).into_iter().filter(|permanent| is_unit(state, &permanent.card_id)).collect()
}

/// TypeScript: `engine/src/conditions.ts:395` (`holds`).
pub fn holds(state: &GameState, condition: &Condition, context: &ConditionContext) -> bool {
    match condition {
        Condition::SourceAtBattlefield {} => {
            let location = location_of(state, &context.source_id, context);
            matches!(location, Some(Location::Battlefield { .. }))
        }

        Condition::Not { of } => !holds(state, of, context),

        Condition::YourBeginningPhase {} => state.turn.player == context.controller && state.turn.phase == Phase::Beginning,

        Condition::TargetTagged { tags, target_index } => {
            let Some(id) = target_at(context, *target_index) else { return false };
            let tags_now: Vec<Str> = if state.permanents.contains_key(id.as_str()) {
                tags_of(state, id)
            } else {
                state.cards.get(id.as_str()).and_then(|c| c.tags.clone()).unwrap_or_default()
            };
            tags_now.iter().any(|tag| tags.contains(tag))
        }

        Condition::TotalMight { at_least, .. } => {
            let total: i64 = state
                .permanents
                .values()
                .filter(|permanent| {
                    permanent.card_id != context.source_id
                        && is_unit(state, &permanent.card_id)
                        && controller_of(state, &permanent.card_id) == context.controller
                })
                .fold(0, |sum, permanent| sum + might_of(state, &permanent.card_id));
            total >= *at_least
        }

        Condition::AloneThere { subject, units, target_index } => {
            let subject_id: Option<&Str> = match subject {
                ConditionAloneThereSubject::Source => Some(&context.source_id),
                ConditionAloneThereSubject::Target => target_at(context, target_index.unwrap_or(0)),
            };
            let Some(subject_id) = subject_id else { return false };

            // A source that has died: "alone" as it stood when it died, since
            // units that died beside it have left the board too by now.
            if *subject_id == context.source_id
                && !state.permanents.contains_key(subject_id.as_str())
                && context.source_alone.is_some()
                && *units == ConditionAloneThereUnits::Friendly
            {
                return context.source_alone.unwrap();
            }

            let Some(location) = location_of(state, subject_id, context) else { return false };

            let matching: Vec<PermanentState> = units_at_location(state, &location)
                .into_iter()
                .filter(|permanent| {
                    let friendly = controller_of(state, &permanent.card_id) == context.controller;
                    if *units == ConditionAloneThereUnits::Friendly {
                        friendly
                    } else {
                        !friendly
                    }
                })
                .collect();
            // Lonely Poro — "[Deathknell] — If I died alone". A source that has
            // already died is not among the units there, so "alone" is *no* other
            // unit on its side rather than exactly one. It stood on its
            // controller's side (R323.4 notes where; whose is the trigger's own).
            let subject_on_side = if !state.permanents.contains_key(subject_id.as_str()) {
                *units == ConditionAloneThereUnits::Friendly
            } else {
                matching.iter().any(|permanent| permanent.card_id == *subject_id)
            };
            if subject_on_side {
                matching.iter().filter(|permanent| permanent.card_id != *subject_id).count() == 0
            } else {
                matching.len() == 1
            }
        }

        Condition::OneOnOne {} => {
            let Some(permanent) = state.permanents.get(context.source_id.as_str()) else { return false };
            if permanent.designation.is_none() {
                return false;
            }
            let fighting = units_at_location(state, &permanent.location);
            let count = |side: Designation| -> usize { fighting.iter().filter(|unit| unit.designation == Some(side)).count() };
            count(Designation::Attacker) == 1 && count(Designation::Defender) == 1
        }

        Condition::PaidAdditionalCost {} => match context.paid_additional_cost {
            Some(paid) => paid,
            None => state.permanents.get(context.source_id.as_str()).is_some_and(|p| p.paid_additional_cost.is_some()),
        },

        Condition::PlayedFrom { zone } => {
            let played = match context.played_from {
                Some(z) => Some(z),
                None => state.permanents.get(context.source_id.as_str()).and_then(|p| p.played_from),
            };
            played == Some(*zone)
        }

        Condition::YourTurn {} => state.turn.player == context.controller,

        Condition::All { of } => of.iter().all(|each| holds(state, each, context)),

        Condition::ControlsOtherUnits { at_least, tag, in_base } => {
            let count = state
                .permanents
                .values()
                .filter(|permanent| {
                    permanent.card_id != context.source_id
                        && is_unit(state, &permanent.card_id)
                        && controller_of(state, &permanent.card_id) == context.controller
                        // Read through the layers: Experimental Hexplate's "I am a Mech"
                        // makes "another Mech" of whatever wears it.
                        && (tag.is_none() || tags_of(state, &permanent.card_id).contains(tag.as_ref().unwrap()))
                        && (in_base.is_none() || matches!(permanent.location, Location::Base { .. }))
                })
                .count() as i64;
            count >= *at_least
        }

        Condition::TargetController { who, target_index } => {
            let Some(id) = target_at(context, target_index.unwrap_or(0)) else { return false };
            if !state.permanents.contains_key(id.as_str()) {
                return false;
            }
            let friendly = controller_of(state, id) == context.controller;
            if *who == ConditionAloneThereUnits::Friendly {
                friendly
            } else {
                !friendly
            }
        }

        Condition::SourceMightAtLeast { amount } => {
            let might = if state.permanents.contains_key(context.source_id.as_str()) {
                Some(might_of(state, &context.source_id))
            } else {
                context.source_might
            };
            might.is_some_and(|m| m >= *amount)
        }

        Condition::HasXP { at_least, below } => {
            let xp = seat_of(state, &context.controller).xp;
            xp >= *at_least && below.is_none_or(|b| xp < b)
        }

        // R441.1.b — asked of the ability's own source, which is what R827.1.b.1
        // means by "the source game object is not a target of the Empower ability".
        Condition::Revealed { r#type, tag } => state.revealed.iter().any(|card_id| {
            let Some(card) = state.cards.get(card_id.as_str()) else { return false };
            if let Some(t) = r#type {
                if card.r#type != *t && card.also_type != Some(*t) {
                    return false;
                }
            }
            match tag {
                None => true,
                Some(tag) => card.tags.as_ref().is_some_and(|tags| tags.contains(tag)),
            }
        }),

        Condition::Empowered {} => {
            state.permanents.get(context.source_id.as_str()).is_some_and(|p| p.empowered.is_some())
                // R107.4.c — the Legend's status lives on the player, having no
                // permanent of its own.
                // (An added legend keeps its own, R107.4.d.1: `legendEmpowered`.)
                || legend_empowered(state, &context.source_id)
        }

        Condition::InShowdown { here } => {
            let Some(showdown) = &state.showdown else { return false };
            if here.is_none() {
                return true;
            }
            // "Here" for a battlefield is itself; for a unit, where it stands.
            let location = location_of(state, &context.source_id, context);
            showdown.battlefield_id == context.source_id
                || matches!(&location, Some(Location::Battlefield { id }) if *id == showdown.battlefield_id)
        }

        // R827.1.c.1's "Play only if not Empowered", which is the gate on the
        // [Empower] ability itself. Reads the Legend's status too, or a Legend
        // could Empower itself a second time.
        Condition::NotEmpowered {} => !holds(state, &Condition::Empowered {}, context),

        Condition::EmpoweredFewerThan { count } => {
            let me = state.permanents.get(context.source_id.as_str());
            let times = match me {
                Some(me) if me.empowered.is_some() => me.empower_count.unwrap_or(1),
                _ => 0,
            };
            times < *count
        }

        Condition::ControlsBattlefieldWithUnits { exactly } => state.battlefield_order.iter().any(|battlefield_id| {
            if state.battlefields.get(battlefield_id.as_str()).and_then(|b| b.controller) != Some(context.controller) {
                return false;
            }
            let there = Location::Battlefield { id: battlefield_id.clone() };
            units_at_location(state, &there).len() as i64 == *exactly
        }),

        Condition::ChoseEnemyUnitThisTurn {} => tally(state, &format!("choseEnemyUnit:{}", pid_str(context.controller))) >= 1,

        Condition::NearVictory { who, within } => {
            let target = victory_score(state);
            let close = |id: &PlayerId| -> bool { seat_of(state, id).points >= target - within };
            match who {
                ConditionNearVictoryWho::You => close(&context.controller),
                ConditionNearVictoryWho::AnyOpponent => opponents_of(state, &context.controller).iter().any(close),
            }
        }

        Condition::TargetStunned { target_index } => {
            let target_id = target_at(context, target_index.unwrap_or(0));
            target_id.is_some_and(|id| state.permanents.get(id.as_str()).is_some_and(|p| p.stunned.is_some()))
        }

        Condition::TargetMight { at_most, target_index } => {
            let Some(target_id) = target_at(context, target_index.unwrap_or(0)) else { return false };
            if !state.permanents.contains_key(target_id.as_str()) {
                return false;
            }
            might_of(state, target_id) <= *at_most
        }

        Condition::ExcessDamageAtEvent { at_least } => {
            let Some(excess) = &state.last_combat_excess else { return false };
            match &context.event_location {
                Some(Location::Battlefield { id }) => {
                    excess.battlefield_id == *id
                        && excess.by_player.get(pid_str(context.controller)).copied().unwrap_or(0) >= *at_least
                }
                _ => false,
            }
        }

        Condition::EnteringAtBattlefield {} => matches!(context.event_location, Some(Location::Battlefield { .. })),

        Condition::EnteringAtControlledBattlefield {} => match &context.event_location {
            Some(Location::Battlefield { id }) => {
                state.battlefields.get(id.as_str()).and_then(|b| b.controller) == Some(context.controller)
            }
            _ => false,
        },

        Condition::FriendlyDiedInBeginningPhase {} => tally(state, &format!("diedInBeginning:{}", pid_str(context.controller))) > 0,

        Condition::UnitDiedThisTurn {} => {
            state.turn_order.iter().any(|player| tally(state, &format!("unitDied:{}", pid_str(*player))) > 0)
        }

        Condition::FriendlyDiedThisTurn { or_gear } => {
            tally(state, &format!("unitDied:{}", pid_str(context.controller))) > 0
                || (or_gear.is_some() && tally(state, &format!("gearDied:{}", pid_str(context.controller))) > 0)
        }

        Condition::PlayedToBattlefieldThisTurn {} => {
            tally(state, &format!("playedToBattlefield:{}", pid_str(context.controller))) > 0
        }

        Condition::FriendlyHere { card_types, at_least, with_keyword } => {
            let Some(here) = location_of(state, &context.source_id, context) else { return false };
            let found = permanents_at(state, &here)
                .into_iter()
                .filter(|permanent| {
                    if permanent.card_id == context.source_id {
                        return false;
                    }
                    let Some(card) = state.cards.get(permanent.card_id.as_str()) else { return false };
                    if !card_types.iter().any(|t| crate::state::card_is_type(Some(card), *t)) {
                        return false;
                    }
                    if controller_of(state, &permanent.card_id) != context.controller {
                        return false;
                    }
                    match with_keyword {
                        None => true,
                        Some(keyword) => keywords_of(state, &permanent.card_id).contains(keyword),
                    }
                })
                .count() as i64;
            found >= at_least.unwrap_or(1)
        }

        Condition::ControlsSourceBattlefield {} => {
            // "This battlefield" for a battlefield is itself; for anything standing
            // on one, where it stands (or stood as it left, R323.4).
            let location = location_of(state, &context.source_id, context);
            let battlefield_id: Option<Str> = if state.battlefields.contains_key(context.source_id.as_str()) {
                Some(context.source_id.clone())
            } else {
                match location {
                    Some(Location::Battlefield { id }) => Some(id),
                    _ => None,
                }
            };
            battlefield_id.is_some_and(|id| {
                state.battlefields.get(id.as_str()).and_then(|b| b.controller) == Some(context.controller)
            })
        }

        Condition::SourceConqueredThisTurn {} => tally(state, &format!("conquered:{}", context.source_id)) > 0,

        Condition::EnemyDiedThisTurn {} => opponents_of(state, &context.controller)
            .iter()
            .any(|opponent| tally(state, &format!("unitDied:{}", pid_str(*opponent))) > 0),

        Condition::ReadyEnemyHere {} => {
            let Some(here) = location_of(state, &context.source_id, context) else { return false };
            units_at_location(state, &here)
                .iter()
                .any(|p| !p.exhausted && controller_of(state, &p.card_id) != context.controller)
        }

        Condition::TagsAmongUnits { tags, at_least } => tags_among_units(state, &context.controller, tags) >= *at_least,

        Condition::SourceUndamaged {} => {
            !state.permanents.get(context.source_id.as_str()).is_some_and(|p| p.damaged_this_turn.is_some())
        }

        Condition::OpponentPlayedOtherSpell { target_index } => {
            let spell = target_at(context, *target_index);
            opponents_of(state, &context.controller).iter().any(|opponent| {
                state.played_this_turn.get(pid_str(*opponent)).is_some_and(|played| {
                    played.iter().any(|id| {
                        Some(id) != spell && state.cards.get(id.as_str()).is_some_and(|c| c.r#type == CardType::Spell)
                    })
                })
            })
        }

        Condition::SourceInCombat {} => {
            state.permanents.get(context.source_id.as_str()).is_some_and(|p| p.designation.is_some())
        }

        Condition::SpentOnSpellThisTurn { at_least } => {
            state
                .players
                .get(pid_str(context.controller))
                .and_then(|p| p.spell_energy_peak_this_turn)
                .unwrap_or(0)
                >= *at_least
        }

        Condition::FriendlyUnitsAtBattlefields { exactly } => {
            state
                .permanents
                .values()
                .filter(|p| {
                    matches!(p.location, Location::Battlefield { .. })
                        && is_unit(state, &p.card_id)
                        && controller_of(state, &p.card_id) == context.controller
                })
                .count() as i64
                == *exactly
        }

        Condition::AnyTargetHasKeyword { keyword, indices } => indices.iter().any(|index| {
            let id = target_at(context, *index);
            id.is_some_and(|id| state.permanents.contains_key(id.as_str()) && keywords_of(state, id).contains(keyword))
        }),

        Condition::PlayedSpellThisTurn {} => state
            .played_this_turn
            .get(pid_str(context.controller))
            .is_some_and(|played| played.iter().any(|id| state.cards.get(id.as_str()).is_some_and(|c| c.r#type == CardType::Spell))),

        Condition::SourceMovesThisTurn { count } => {
            state.permanents.get(context.source_id.as_str()).and_then(|p| p.moves_this_turn).unwrap_or(0) == *count
        }

        Condition::RunesAtMost { count } => {
            crate::layers::note_rune_count_read();
            seat_of(state, &context.controller).runes.len() as i64 <= *count
        }

        Condition::RuneDeckEmpty {} => {
            crate::layers::note_rune_count_read();
            seat_of(state, &context.controller).rune_deck.is_empty()
        }

        // R161 — runes on the board are the ones a player controls.
        Condition::FewerRunesThanOpponent {} => {
            crate::layers::note_rune_count_read();
            let mine = seat_of(state, &context.controller).runes.len();
            opponents_of(state, &context.controller).iter().any(|opponent| seat_of(state, opponent).runes.len() > mine)
        }

        // Printed names, compared as R711 reads a card in the trash.
        Condition::OwnNameInTrash {} => {
            let Some(name) = state.cards.get(context.source_id.as_str()).map(|c| c.name.clone()) else { return false };
            seat_of(state, &context.controller)
                .trash
                .iter()
                .any(|id| *id != context.source_id && state.cards.get(id.as_str()).is_some_and(|c| c.name == name))
        }

        Condition::OpponentsTurn {} => state.turn.player != context.controller,

        Condition::RunesAtLeast { count } => {
            crate::layers::note_rune_count_read();
            seat_of(state, &context.controller).runes.len() as i64 >= *count
        }

        Condition::FriendlyOthersHere { count } => {
            let Some(here) = location_of(state, &context.source_id, context) else { return false };
            units_at_location(state, &here)
                .iter()
                .filter(|p| p.card_id != context.source_id && controller_of(state, &p.card_id) == context.controller)
                .count() as i64
                == *count
        }

        Condition::TargetEmpowered { target_index } => {
            let Some(id) = target_at(context, *target_index) else { return false };
            // Profiteer — a Legend's status lives on its player (R107.4.c).
            if legend_seat(state, Some(id.as_str())).is_some() {
                return legend_empowered(state, id);
            }
            state.permanents.get(id.as_str()).is_some_and(|p| p.empowered.is_some())
        }

        Condition::ControlsEmpowered {} => {
            seat_of(state, &context.controller).legend_empowered == Some(true)
                // A legend added beside it keeps its own (R107.4.d.1, 2026-10-09).
                || seat_of(state, &context.controller)
                    .added_legends
                    .as_ref()
                    .is_some_and(|added| added.iter().any(|legend| legend.empowered))
                || state.permanents.values().any(|permanent| {
                    permanent.empowered.is_some() && controller_of(state, &permanent.card_id) == context.controller
                })
        }

        Condition::PlayedTypeThisTurn { card_type, non_token, at_least, exactly } => {
            let count = state
                .played_this_turn
                .get(pid_str(context.controller))
                .map(|played| {
                    played
                        .iter()
                        .filter(|id| {
                            let card = state.cards.get(id.as_str());
                            card.is_some_and(|card| {
                                crate::state::card_is_type(Some(card), *card_type) && !(non_token.is_some() && card.is_token.is_some())
                            })
                        })
                        .count() as i64
                })
                .unwrap_or(0);
            if let Some(exactly) = exactly {
                return count == *exactly;
            }
            count >= at_least.unwrap_or(1)
        }

        Condition::OwnTurnAtMost { count } => {
            if state.turn.player != context.controller {
                return false;
            }
            let seat = state.turn_order.iter().position(|p| *p == context.controller).map_or(-1, |i| i as i64);
            // Floor division (port/DETERMINISM.md section 7): the numerator can be negative.
            let own = (state.turn.number - 1 - seat).div_euclid(state.turn_order.len() as i64) + 1;
            own <= *count
        }

        Condition::ControlsFacedown { here } => {
            // A zone's first card answers for the zone: every card in one Facedown
            // Zone has the same controller (R107.3.c).
            if here.is_none() {
                return state.facedown.values().any(|card| card.controller == context.controller);
            }
            let here = location_of(state, &context.source_id, context).or_else(|| context.event_location.clone());
            let Some(Location::Battlefield { id }) = here else { return false };
            state.facedown.get(id.as_str()).map(|card| card.controller) == Some(context.controller)
        }

        Condition::NoOpenBattlefield {} => !state.battlefield_order.iter().any(|battlefield_id| {
            state.battlefields.get(battlefield_id.as_str()).and_then(|b| b.controller).is_none()
                && units_at_location(state, &Location::Battlefield { id: battlefield_id.clone() }).is_empty()
        }),

        Condition::UnitsAtTarget { target_index, at_least } => {
            let Some(battlefield_id) = target_at(context, *target_index) else { return false };
            if !state.battlefields.contains_key(battlefield_id.as_str()) {
                return false;
            }
            units_at_location(state, &Location::Battlefield { id: battlefield_id.clone() }).len() as i64 >= *at_least
        }

        Condition::OpponentControlsStunned {} => state.permanents.values().any(|permanent| {
            permanent.stunned.is_some() && controller_of(state, &permanent.card_id) != context.controller
        }),

        Condition::PlayedEquipmentThisTurn {} => state.played_this_turn.get(pid_str(context.controller)).is_some_and(|played| {
            played.iter().any(|card_id| {
                state.cards.get(card_id.as_str()).is_some_and(|card| {
                    card.r#type == CardType::Gear
                        && card.tags.as_ref().is_some_and(|tags| tags.iter().any(|t| t == "Equipment"))
                })
            })
        }),

        Condition::TargetAttached { target_index } => {
            let id = target_at(context, target_index.unwrap_or(0));
            id.is_some_and(|id| state.permanents.get(id.as_str()).is_some_and(|p| p.attached_to.is_some()))
        }

        Condition::ChoseEnemiesTimes { at_least } => {
            tally(state, &format!("choseEnemies:{}", pid_str(context.controller))) >= *at_least
        }

        Condition::HandSize { at_most, at_least } => {
            seat_of(state, &context.controller).hand.len() as i64 <= *at_most
                && seat_of(state, &context.controller).hand.len() as i64 >= at_least.unwrap_or(0)
        }

        Condition::FriendlyMightyAtEvent {} => match &context.event_location {
            None => false,
            Some(location) => units_at_location(state, location).iter().any(|permanent| {
                controller_of(state, &permanent.card_id) == context.controller && might_of(state, &permanent.card_id) >= 5
            }),
        },

        Condition::FriendlyUnitsAtEvent { at_least } => match &context.event_location {
            None => false,
            Some(location) => {
                units_at_location(state, location)
                    .iter()
                    .filter(|permanent| controller_of(state, &permanent.card_id) == context.controller)
                    .count() as i64
                    >= *at_least
            }
        },

        Condition::SourceNotInHand {} => !seat_of(state, &context.controller).hand.contains(&context.source_id),

        Condition::TargetAttacking { target_index } => {
            let id = target_at(context, target_index.unwrap_or(0));
            id.is_some_and(|id| {
                state.permanents.get(id.as_str()).is_some_and(|p| p.designation == Some(Designation::Attacker))
            })
        }

        Condition::TargetBuffed { target_index } => {
            let id = target_at(context, target_index.unwrap_or(0));
            id.is_some_and(|id| state.permanents.get(id.as_str()).is_some_and(|p| p.buffed.is_some()))
        }

        Condition::TargetsOnBoard { indices } => {
            let default = [0i64];
            let indices: &[i64] = indices.as_deref().unwrap_or(&default);
            indices.iter().all(|index| {
                let id = target_at(context, *index);
                id.is_some_and(|id| state.permanents.contains_key(id.as_str()))
            })
        }

        // "none" is `NO_TARGET`: a choice that was never made, or one judged
        // illegal as the effect began resolving (R359.3.e.5).
        Condition::TargetsGone { indices } => {
            let default = [0i64];
            let indices: &[i64] = indices.as_deref().unwrap_or(&default);
            indices.iter().all(|index| {
                let id = target_at(context, *index);
                id.is_some_and(|id| id != "none" && !state.permanents.contains_key(id.as_str()))
            })
        }

        Condition::SourceOnBoard {} => state.permanents.contains_key(context.source_id.as_str()),

        Condition::ShowedOff {} => {
            context.shown_off.is_some()
                || state.permanents.get(context.source_id.as_str()).is_some_and(|p| p.shown_off.is_some())
        }

        Condition::OpponentControlsBattlefield {} => state.battlefield_order.iter().any(|id| {
            let its = state.battlefields.get(id.as_str()).and_then(|b| b.controller);
            its.is_some_and(|its| its != context.controller)
        }),

        Condition::CardsPlayedThisTurn { count } => played_by(state, &context.controller).len() as i64 == *count,

        Condition::ControlsCardType { card_type, at_least, other } => {
            state
                .permanents
                .values()
                .filter(|permanent| {
                    crate::state::card_is_type(state.cards.get(permanent.card_id.as_str()), *card_type)
                        && !(other.is_some() && permanent.card_id == context.source_id)
                        && controller_of(state, &permanent.card_id) == context.controller
                })
                .count() as i64
                >= *at_least
        }

        Condition::SourceUnattached {} => {
            state.permanents.get(context.source_id.as_str()).is_some_and(|me| me.attached_to.is_none())
        }

        // R812.2 — one other card satisfies every Legion ability at once, which
        // is exactly "is there any card here that isn't me".
        Condition::Legion {} => played_by(state, &context.controller).iter().any(|card_id| *card_id != context.source_id),
    }
}

/// Friendship, Daisy! — how many of `tags` appear among a player's units
/// ("for each of the following tags among your units — Bird, Cat, Dog, and Poro").
///
/// TypeScript: `engine/src/conditions.ts:942` (`tagsAmongUnits`).
pub fn tags_among_units(state: &GameState, player_id: &PlayerId, tags: &[Str]) -> i64 {
    let mut present: indexmap::IndexSet<Str> = indexmap::IndexSet::new();
    for permanent in state.permanents.values() {
        if !is_unit(state, &permanent.card_id) {
            continue;
        }
        if controller_of(state, &permanent.card_id) != *player_id {
            continue;
        }
        for tag in tags_of(state, &permanent.card_id) {
            if tags.contains(&tag) {
                present.insert(tag);
            }
        }
    }
    present.len() as i64
}
