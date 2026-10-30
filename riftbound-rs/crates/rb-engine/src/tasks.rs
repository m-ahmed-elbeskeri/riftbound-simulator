//! Port of `engine/src/tasks.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `MULLIGAN_MAX` (engine/src/tasks.ts:47)

/// R372's ordering question, if this task's kills raise one. Returns a suspend
/// for the task to hand straight back, or undefined when there is nothing to
/// ask — the usual case, since one replacement needs no ordering.
///
/// TypeScript: `engine/src/tasks.ts:112` (`askAboutReplacement`).
pub(crate) fn ask_about_replacement(state: &GameState, chosen: &IndexMap<String, String>, task: &AskAboutReplacementTask) -> Option<TaskOutcome> {
    todo!("port engine/src/tasks.ts:112 askAboutReplacement")
}

/// How many of `targets` have yet to be assigned anything.
///
/// TypeScript: `engine/src/tasks.ts:157` (`unassigned`).
pub(crate) fn unassigned(targets: &[PermanentState], assigned: &[Assignment]) -> i64 {
    todo!("port engine/src/tasks.ts:157 unassigned")
}

/// TypeScript: `engine/src/tasks.ts:165` (`runTask`).
pub(crate) fn run_task(state: &GameState, task: &Task) -> TaskOutcome {
    todo!("port engine/src/tasks.ts:165 runTask")
}

/// Records the assigning player's choice on the suspended combat task and clears
/// the decision, so the queue can pick up exactly where it stopped. The amount
/// is derived, not chosen — see the prompt's note on R465.2.c.3/c.4.
///
/// TypeScript: `engine/src/tasks.ts:457` (`applyCombatAssignment`).
pub fn apply_combat_assignment(state: &GameState, card_id: &str, with_extra: Option<bool>) -> GameState {
    todo!("port engine/src/tasks.ts:457 applyCombatAssignment")
}

/// R117 — set the chosen cards aside, draw that many, *then* recycle the ones
/// set aside (R416.1: to the bottom of the Main Deck). The order matters: the
/// replacements are drawn before the set-aside cards go back, so a player can
/// never redraw the card they just threw away.
///
/// TypeScript: `engine/src/tasks.ts:497` (`applyMulligan`).
pub fn apply_mulligan(state: &GameState, player_id: &PlayerId, set_aside: &[String]) -> Progress {
    todo!("port engine/src/tasks.ts:497 applyMulligan")
}

/// Answers R323.12's choice and drops the task that was waiting on it.
///
/// TypeScript: `engine/src/tasks.ts:543` (`applyStagedShowdown`).
pub fn apply_staged_showdown(state: &GameState, battlefield_id: &str) -> Progress {
    todo!("port engine/src/tasks.ts:543 applyStagedShowdown")
}

/// Records R372's damage ordering on the suspended combat task.
///
/// TypeScript: `engine/src/tasks.ts:563` (`applyDamageOrder`).
pub fn apply_damage_order(state: &GameState, subject: &str, order: &[String]) -> GameState {
    todo!("port engine/src/tasks.ts:563 applyDamageOrder")
}

/// TypeScript: `engine/src/tasks.ts:583` (`applyReplacementOrder`).
pub fn apply_replacement_order(state: &GameState, subject: &str, source_id: &str) -> GameState {
    todo!("port engine/src/tasks.ts:583 applyReplacementOrder")
}

/// Parks whatever is left of a paused effect on the queue, so it is asked and
/// finished before anything else proceeds. Every caller of `execute` funnels
/// through here, which is what keeps the pause from being dropped silently.
///
/// TypeScript: `engine/src/tasks.ts:611` (`park`).
pub fn park(outcome: &EffectOutcome) -> Progress {
    todo!("port engine/src/tasks.ts:611 park")
}

/// Records the answer the queue was waiting on, so the effect can finish.
///
/// The answer goes to the first `resumeEffect` still *asking* — the one
/// `runTasks` would suspend on next, walking from the head — rather than to
/// whatever happens to be at position zero. `park` puts a paused effect at the
/// front without setting `pending`, so between parking and being asked, other
/// outstanding work can legitimately be queued in front of it (R319.6: a
/// cleanup incited by something more recent is handled first). When that
/// happened, the answer landed on the cleanup, which ignored it, and the same
/// prompt came back unchanged forever: one soak game spent 59,808 `decide`
/// actions on turn 13 answering the same Predict, and the engine accepted every
/// one of them.
///
/// Returns `undefined` when there is nothing to answer, so the caller can
/// refuse rather than accept a move that changes nothing. A refusal is a
/// failure anyone will notice; silently accepting one is a game that never
/// ends.
///
/// TypeScript: `engine/src/tasks.ts:645` (`applyResumeAnswer`).
pub fn apply_resume_answer(state: &GameState, answer: &[String]) -> Option<GameState> {
    todo!("port engine/src/tasks.ts:645 applyResumeAnswer")
}

/// TypeScript: `engine/src/tasks.ts:662` (`enqueue`).
pub fn enqueue(state: &GameState, tasks: &[Task]) -> GameState {
    todo!("port engine/src/tasks.ts:662 enqueue")
}

/// R319.6/R334 — work incited by something that just happened is outstanding
/// now*, and completes before any continuation already sitting in the queue.
/// A cleanup queued behind a pending turn step would let, say, the Scoring Step
/// run before a dead unit's controller had lost the battlefield it vacated.
///
/// TypeScript: `engine/src/tasks.ts:672` (`enqueueNext`).
pub fn enqueue_next(state: &GameState, tasks: &[Task]) -> GameState {
    todo!("port engine/src/tasks.ts:672 enqueueNext")
}

/// R430.2 / R430.2.a (2026-10-09); R429.2 in the 2026-07-16 rules. "Triggered
/// and activated abilities that Add resources finalize immediately when they
/// are played, even when handling tasks or during the resolution of spells and
/// abilities, and resolve as soon as they are finalized. Priority and Focus
/// will not pass from Add abilities being finalized or resolving." So such a
/// trigger never waits on the chain, and nobody can react to it (Sneaky
/// Zeebles' reminder: "Abilities that add resources can't be reacted to").
/// Activated ones already resolve as they are activated (`activateAbility`).
///
/// Taken here: a triggered ability that is nothing but Adds and owes no
/// choice. One with a "you may" (R383.3.a), a "choose one", something to
/// choose (R355.5) or a cost (R383.3.b) has to be asked first, so it goes on
/// the chain to be finalized as any trigger is; no card in the pool prints
/// one.
///
/// TypeScript: `engine/src/tasks.ts:692` (`addsAtOnce`).
pub(crate) fn adds_at_once(ability: &TriggeredAbility) -> bool {
    todo!("port engine/src/tasks.ts:692 addsAtOnce")
}

/// Resolves each harvested Add trigger on the spot (`addsAtOnce`) and hands
/// back the rest for the chain. Each one reported is its `abilityTriggered`,
/// what it did, and its `triggerResolved`; `scan` is what it did, still to be
/// checked for triggers.
///
/// TypeScript: `engine/src/tasks.ts:710` (`resolveAddsAtOnce`).
pub(crate) fn resolve_adds_at_once(state: &GameState, items: &[ChainItem]) -> ResolveAddsAtOnceResult {
    todo!("port engine/src/tasks.ts:710 resolveAddsAtOnce")
}

/// Works the queue until it drains or a task needs an answer. R320.1 — while
/// tasks remain, no priority is awarded and nothing on the chain resolves.
///
/// TypeScript: `engine/src/tasks.ts:751` (`runTasks`).
pub fn run_tasks(state: &GameState, seed_events: Option<&[GameEvent]>) -> Progress {
    todo!("port engine/src/tasks.ts:751 runTasks")
}

/// Run the Ending Phase through to the next player's Main Phase. Stops early at
/// any step that raises a trigger (R335) or needs a decision.
///
/// TypeScript: `engine/src/tasks.ts:917` (`endTurn`).
pub fn end_turn(state: &GameState) -> Progress {
    todo!("port engine/src/tasks.ts:917 endTurn")
}

/// Start a turn and run it up to the Main Phase, where the player takes over.
/// Stops early if a step raises a trigger (R335) or needs a decision.
///
/// TypeScript: `engine/src/tasks.ts:932` (`beginTurn`).
pub fn begin_turn(state: &GameState, player: &PlayerId, number: i64) -> Progress {
    todo!("port engine/src/tasks.ts:932 beginTurn")
}

/// Counts each unit's moves this turn, once per move, as the events are
/// scanned for triggers (every event is scanned exactly once). Kayn,
/// Unleashed and Yasuo, Windrider read it.
///
/// TypeScript: `engine/src/tasks.ts:950` (`noteMoves`).
pub(crate) fn note_moves(state: &GameState, events: &[GameEvent]) -> GameState {
    todo!("port engine/src/tasks.ts:950 noteMoves")
}
