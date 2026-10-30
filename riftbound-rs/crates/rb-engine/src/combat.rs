//! Port of `engine/src/combat.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R142.4.b — lethal is a non-zero amount at or above the unit's Might.
///
/// TypeScript: `engine/src/combat.ts:38` (`lethalRemaining`).
pub fn lethal_remaining(state: &GameState, permanent: &PermanentState) -> i64 {
    todo!("port engine/src/combat.ts:38 lethalRemaining")
}

/// R142.4.c — the players whose damage, in any amount, is lethal to this unit:
/// its opponents who control a permanent with Elder Dragon's "Any amount of
/// your damage is enough to kill enemy units".
///
/// TypeScript: `engine/src/combat.ts:53` (`lethalToAnyDamageFrom`).
pub(crate) fn lethal_to_any_damage_from(state: &GameState, permanent: &PermanentState) -> Vec<PlayerId> {
    todo!("port engine/src/combat.ts:53 lethalToAnyDamageFrom")
}

/// R142.4.c — "This alters the Lethal Damage value for enemy units that have
/// damage marked by you": a damaged unit is lethally damaged once any of that
/// damage is from a player whose Elder Dragon says so.
///
/// TypeScript: `engine/src/combat.ts:77` (`anyDamageIsLethal`).
pub fn any_damage_is_lethal(state: &GameState, permanent: &PermanentState) -> bool {
    todo!("port engine/src/combat.ts:77 anyDamageIsLethal")
}

/// R142.4.c — note who dealt damage to a unit, once.
///
/// TypeScript: `engine/src/combat.ts:85` (`withDealer`).
pub fn with_dealer(by: Option<&[PlayerId]>, dealer: &PlayerId) -> Vec<PlayerId> {
    todo!("port engine/src/combat.ts:85 withDealer")
}

/// R142 — healing clears the marked damage, and with it whose it was.
///
/// TypeScript: `engine/src/combat.ts:90` (`healed`).
pub fn healed(permanent: &PermanentState) -> PermanentState {
    todo!("port engine/src/combat.ts:90 healed")
}

/// TypeScript: `engine/src/combat.ts:95` (`unitsAt`).
pub fn units_at(state: &GameState, battlefield_id: &str) -> Vec<PermanentState> {
    todo!("port engine/src/combat.ts:95 unitsAt")
}

/// True once units controlled by opposing players share a battlefield.
///
/// TypeScript: `engine/src/combat.ts:105` (`isCombatAt`).
pub fn is_combat_at(state: &GameState, battlefield_id: &str) -> bool {
    todo!("port engine/src/combat.ts:105 isCombatAt")
}

/// R465.2.c.6 — Tank must be assigned damage first, Backline last. Read through
/// the layers, so a Tank granted by another card counts the same as a printed
/// one (R815.3 makes having Tank a characteristic).
///
/// TypeScript: `engine/src/combat.ts:123` (`bandOf`).
pub(crate) fn band_of(state: &GameState, permanent: &PermanentState, ignore_tank: Option<bool>) -> i64 {
    todo!("port engine/src/combat.ts:123 bandOf")
}

/// Dune Surfer — "You ignore [Tank] while assigning combat damage here." True
/// when `playerId` controls a unit at the battlefield whose rules text says so;
/// R465.2.c.6's Tank band then folds into the ordinary one for their
/// assignment only. Backline is untouched.
///
/// TypeScript: `engine/src/combat.ts:136` (`ignoresTankAt`).
pub fn ignores_tank_at(state: &GameState, player_id: &PlayerId, battlefield_id: &str) -> bool {
    todo!("port engine/src/combat.ts:136 ignoresTankAt")
}

/// R465.2.c.7 — the units that may legally be assigned damage next: everything
/// still unassigned in the highest-priority band that has anyone left in it.
/// Within a band the order is the assigning player's free choice, which is
/// exactly the choice the engine has to offer them.
///
/// TypeScript: `engine/src/combat.ts:152` (`nextAssignable`).
pub fn next_assignable(state: &GameState, targets: &[PermanentState], assigned: &[Assignment], ignore_tank: Option<bool>) -> Vec<PermanentState> {
    todo!("port engine/src/combat.ts:152 nextAssignable")
}

/// R465.2.c.3 — exactly lethal before moving on; R465.2.c.4 — never more than
/// that while other units remain unassigned. Once nothing else is left to
/// assign to, the final unit absorbs whatever damage is still in hand.
///
/// TypeScript: `engine/src/combat.ts:172` (`amountFor`).
pub fn amount_for(state: &GameState, permanent: &PermanentState, remaining: i64, is_last_unassigned: bool) -> i64 {
    todo!("port engine/src/combat.ts:172 amountFor")
}

/// Ki Barrier — "Prevent the next 7 damage that would be dealt to it this turn.
/// (Opponents can assign it extra combat damage to kill it.)" The Prevent Value
/// (R437.1.b.1.a) still standing in front of this unit: what an assigning
/// player may add past lethal, R465.2.c.4 notwithstanding, to get through it.
/// A "prevent all" or a one-hit prevention has no number worth assigning into.
///
/// TypeScript: `engine/src/combat.ts:189` (`pendingPrevention`).
pub fn pending_prevention(state: &GameState, card_id: &str) -> i64 {
    todo!("port engine/src/combat.ts:189 pendingPrevention")
}

/// The extra a player may assign to `permanent` past `amountFor`: as much of
/// its pending prevention as the damage in hand covers. Nothing for the last
/// unassigned unit, which absorbs whatever is left anyway.
///
/// TypeScript: `engine/src/combat.ts:208` (`extraFor`).
pub fn extra_for(state: &GameState, permanent: &PermanentState, remaining: i64, is_last_unassigned: bool) -> i64 {
    todo!("port engine/src/combat.ts:208 extraFor")
}

// TODO(port): `assignDamage` (engine/src/combat.ts:224): AssignDamageResultClear: function type; AssignDamageResultDelete: function type; AssignDamageResultForEach: function type; AssignDamageResultGet: function type; AssignDamageResultHas: function type; AssignDamageResultSet: function type; AssignDamageResultEntries: function type; AssignDamageResultKeys: function type; AssignDamageResultValues: function type; AssignDamageResultIterator11: function type. Write its Rust signature by hand.

/// R323.2 — units at the battlefield a combat is happening at take their
/// controller's designation; units anywhere else lose theirs (R323.2.c). Assault
/// and Shield key off this, not off "a combat is happening somewhere".
///
/// TypeScript: `engine/src/combat.ts:255` (`assignDesignations`).
pub fn assign_designations(state: &GameState, battlefield_id: &str, attacker: &PlayerId) -> Progress {
    todo!("port engine/src/combat.ts:255 assignDesignations")
}

/// R466.7.a — combat ends, and every designation goes with it.
///
/// TypeScript: `engine/src/combat.ts:293` (`clearDesignations`).
pub fn clear_designations(state: &GameState) -> GameState {
    todo!("port engine/src/combat.ts:293 clearDesignations")
}

/// R462 — "Combat can only occur between Units controlled by exactly two
/// players", and R462.3 makes any choice that would produce a three-way combat
/// invalid. So the defending player is whoever else has a unit here: with more
/// than two seats there may be several other players in the game, but never
/// two of them at a battlefield in combat.
///
/// `null` when nobody is opposing — after the damage step has killed the last
/// of them, which is exactly when there is no side left to name.
///
/// TypeScript: `engine/src/combat.ts:312` (`defenderAt`).
pub fn defender_at(state: &GameState, battlefield_id: &str, attacker: &PlayerId) -> Option<PlayerId> {
    todo!("port engine/src/combat.ts:312 defenderAt")
}

/// R465.2.a/b — each side's summed Might, read before any damage is dealt.
///
/// TypeScript: `engine/src/combat.ts:325` (`combatSides`).
pub fn combat_sides(state: &GameState, battlefield_id: &str, attacker: &PlayerId) -> CombatSidesResult {
    todo!("port engine/src/combat.ts:325 combatSides")
}

/// R372 for combat damage: the first assignment whose replacements the unit's
/// controller has not yet ordered. Asked by the task before anything is dealt.
///
/// TypeScript: `engine/src/combat.ts:373` (`ambiguousCombatDamage`).
pub fn ambiguous_combat_damage(state: &GameState, assigned: &[Assignment], ordered: &IndexMap<String, Vec<String>>) -> Option<AmbiguousCombatDamageResult> {
    todo!("port engine/src/combat.ts:373 ambiguousCombatDamage")
}

/// TypeScript: `engine/src/combat.ts:386` (`dealAssigned`).
pub fn deal_assigned(state: &GameState, assigned: &[Assignment], ordered: Option<&IndexMap<String, Vec<String>>>) -> Progress {
    todo!("port engine/src/combat.ts:386 dealAssigned")
}

/// R428 — killed permanents go straight to the trash from the board, unless a
/// replacement effect intercedes first (R369). R370.1.c applies replacements
/// "before any qualifying event has actually occurred", so this checks *before*
/// the loop below moves anything.
///
/// R373 treats each simultaneous death separately, which is why the check is
/// per card rather than for the batch.
///
/// TypeScript: `engine/src/combat.ts:461` (`killUnits`).
pub fn kill_units(state: &GameState, card_ids: &[String], chosen: Option<&IndexMap<String, String>>) -> KillOutcome {
    todo!("port engine/src/combat.ts:461 killUnits")
}

/// R370.1.b — the qualifying event is replaced by the game actions the
/// replacement describes. The unit does not die: R370.1.a.1 makes that the same
/// as the kill never having happened, so no death trigger fires for it.
///
/// Chained replacements — one applying to what another replaced — are R370.2
/// and R373.2's territory and are deferred; see the survey.
///
/// TypeScript: `engine/src/combat.ts:517` (`applyDeathReplacement`).
pub(crate) fn apply_death_replacement(state: &GameState, card_id: &str, pick: &ApplicableReplacement, batch: &[String], chosen: &IndexMap<String, String>) -> KillOutcome {
    todo!("port engine/src/combat.ts:517 applyDeathReplacement")
}

/// TypeScript: `engine/src/combat.ts:578` (`killOutright`).
pub(crate) fn kill_outright(state: &GameState, card_ids: &[String]) -> Progress {
    todo!("port engine/src/combat.ts:578 killOutright")
}

/// R428.1.a.2 — a unit with lethal damage marked on it dies in the cleanup,
/// whether the damage came from combat or from a spell.
///
/// TypeScript: `engine/src/combat.ts:753` (`killLethalUnits`).
pub fn kill_lethal_units(state: &GameState, chosen: Option<&IndexMap<String, String>>) -> KillOutcome {
    todo!("port engine/src/combat.ts:753 killLethalUnits")
}

/// A kill made where nobody can be asked (mid-resolution, R372's deviation):
/// each contested death takes the first replacement offered, which for an
/// optional one (Altar of Blood) is to decline it.
///
/// TypeScript: `engine/src/combat.ts:765` (`killUnitsUnasked`).
pub fn kill_units_unasked(state: &GameState, card_ids: &[String], answered: Option<&IndexMap<String, String>>) -> KillOutcome {
    todo!("port engine/src/combat.ts:765 killUnitsUnasked")
}

// TODO(port): `paidDeathChoice` (engine/src/combat.ts:788): PaidDeathChoiceNamedForEach: function type; PaidDeathChoiceNamedHas: function type; PaidDeathChoiceNamedEntries: function type; PaidDeathChoiceNamedKeys: function type; PaidDeathChoiceNamedValues: function type; PaidDeathChoiceNamedIterator11: function type. Write its Rust signature by hand.

// TODO(port): `payersNamed` (engine/src/combat.ts:810): PayersNamedResultAdd: function type; PayersNamedResultClear: function type; PayersNamedResultDelete: function type; PayersNamedResultForEach: function type; PayersNamedResultHas: function type; PayersNamedResultEntries: function type; PayersNamedResultKeys: function type; PayersNamedResultValues: function type; PayersNamedResultIterator11: function type. Write its Rust signature by hand.

/// R428.1.a.2's list — everything currently carrying lethal damage.
///
/// TypeScript: `engine/src/combat.ts:820` (`lethallyDamaged`).
pub(crate) fn lethally_damaged(state: &GameState) -> Vec<String> {
    todo!("port engine/src/combat.ts:820 lethallyDamaged")
}

/// R372 — the choices for one death. When its only replacement could instead
/// serve another unit dying at the same time (Zhonya's Hourglass with two
/// friendly units going down together), which one it saves is the
/// controller's choice, so "not this one" is offered beside it.
///
/// TypeScript: `engine/src/combat.ts:845` (`replacementChoices`).
pub(crate) fn replacement_choices(state: &GameState, card_id: &str, batch: &[String]) -> Vec<ApplicableReplacement> {
    todo!("port engine/src/combat.ts:845 replacementChoices")
}

/// TypeScript: `engine/src/combat.ts:869` (`ambiguousDeath`).
pub fn ambiguous_death(state: &GameState, chosen: &IndexMap<String, String>) -> Option<AmbiguousDeathResult> {
    todo!("port engine/src/combat.ts:869 ambiguousDeath")
}

/// R466.1.a.1 — the combat cleanup heals every unit.
///
/// TypeScript: `engine/src/combat.ts:896` (`healAllUnits`).
pub fn heal_all_units(state: &GameState) -> GameState {
    todo!("port engine/src/combat.ts:896 healAllUnits")
}

/// Symbol of the Solari — whether the attacker controls a "tie recalls ALL units".
///
/// TypeScript: `engine/src/combat.ts:907` (`attackerRecallsAll`).
pub(crate) fn attacker_recalls_all(state: &GameState, attacker: &PlayerId) -> bool {
    todo!("port engine/src/combat.ts:907 attackerRecallsAll")
}

/// R466 — the Resolution Step, run once combat damage has been dealt: deaths,
/// then the combat cleanup's inserted heal and recall, then the combat result
/// and control.
///
/// TypeScript: `engine/src/combat.ts:922` (`resolveCombatAftermath`).
pub fn resolve_combat_aftermath(state: &GameState, battlefield_id: &str, attacker: &PlayerId, chosen: Option<&IndexMap<String, String>>) -> Progress {
    todo!("port engine/src/combat.ts:922 resolveCombatAftermath")
}
