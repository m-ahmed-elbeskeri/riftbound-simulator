//! `sim/moves.ts`: what an agent chooses between. One decision, possibly
//! several engine actions: rune abilities are never offered on their own, a
//! play that is unaffordable now but affordable after tapping is offered with
//! the taps in front of it, group moves are added and duplicates dropped. Every
//! move is verified through `apply_action`, so the engine stays the only judge
//! of legality.
//!
//! Order is semantic (`port/DETERMINISM.md` section 4): a seeded agent indexes
//! into this list, and a trace's `lm.o` hash holds it to the TypeScript's.
//!
//! **What differs from TypeScript, on purpose.** `legalMoves` keeps every
//! move's next state and label. Here a [`Move`] is its actions, kind and card;
//! the label is built on request ([`Move::label`], `labels.rs`) and the next state
//! comes from [`Move::resolve`] or [`Move::into_outcome`], which take the result
//! if generating the list already had it and apply the actions otherwise. The
//! list is the same either way: only a mulligan's identity reads a label, and only
//! an answer or a Show Off's identity reads a result ([`try_action`]'s
//! `needs_result`). Today every result is there, because a full application is
//! the only verdict `rb-engine` offers publicly (port/SIM.md).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::rc::Rc;

use indexmap::IndexMap;
use rb_data::{Str, Ability, AbilityCost, AbilityTiming, Action, ActionResult, ChainItem, CostOptions, DecisionPrompt, Effect, GameEvent, GameState, Keyword, PlayerId, RejectionReason};
use rb_engine::actions::{apply_action, probe_action};
use rb_engine::costing::total_cost_of;
use rb_engine::layers::{abilities_of, controller_of, keywords_of};
use rb_engine::legal::plausible_candidates;
use rb_engine::decisions::NO_TARGET;
use rb_engine::state::{domain_key, player_key};

use crate::labels;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MoveKind {
    Play,
    Spell,
    Ability,
    Move,
    Hide,
    Pass,
    Focus,
    EndTurn,
    Decide,
}

impl MoveKind {
    /// The TypeScript's name for it.
    pub fn as_str(self) -> &'static str {
        match self {
            MoveKind::Play => "play",
            MoveKind::Spell => "spell",
            MoveKind::Ability => "ability",
            MoveKind::Move => "move",
            MoveKind::Hide => "hide",
            MoveKind::Pass => "pass",
            MoveKind::Focus => "focus",
            MoveKind::EndTurn => "endTurn",
            MoveKind::Decide => "decide",
        }
    }
}

/// What a move's actions lead to: `Move.next` and `Move.events` in TypeScript.
#[derive(Debug, Clone)]
pub struct Outcome {
    pub state: GameState,
    pub events: Vec<GameEvent>,
}

#[derive(Debug, Clone)]
pub struct Move {
    /// Engine actions, in order. Rune payments first, the real action last.
    pub actions: Vec<Action>,
    pub kind: MoveKind,
    /// The card the move is made with, where there is one (base id, seat prefix stripped).
    pub card: Option<Str>,
    /// Why the answer comes to nothing (`fundOptionalCosts`), which the label says.
    pub(crate) fizzles: Option<&'static str>,
    /// The result, if generating the list already had it.
    outcome: Option<Box<Outcome>>,
}

impl Move {
    /// The state after all of `actions`, from the state the list was made for.
    /// Applying them one at a time is what TypeScript's `next` comes from, and
    /// the recorder checks the two hash alike. Panics if the engine refuses an
    /// action of a move it offered, which would be an engine bug.
    pub fn resolve(&self, from: &GameState) -> Outcome {
        match &self.outcome {
            Some(known) => (**known).clone(),
            None => apply_all_outcome(from, &self.actions),
        }
    }

    /// As [`resolve`](Self::resolve), without the copy when the result is already there.
    pub fn into_outcome(self, from: &GameState) -> Outcome {
        match self.outcome {
            Some(known) => *known,
            None => apply_all_outcome(from, &self.actions),
        }
    }

    /// `Move.next`: the state alone, for an agent that judges where a move leads.
    pub fn next_state(&self, from: &GameState) -> GameState {
        match &self.outcome {
            Some(known) => known.state.clone(),
            None => apply_all_outcome(from, &self.actions).state,
        }
    }

    /// Forget a result generating the list happened to keep. [`resolve`](Self::resolve)
    /// then applies the actions, and reaches the same state.
    pub fn drop_result(&mut self) {
        self.outcome = None;
    }

    /// `Move.label`, for people: built on request, from the state the list was made for.
    pub fn label(&self, from: &GameState) -> String {
        labels::label(from, self)
    }
}

fn apply_all_outcome(from: &GameState, actions: &[Action]) -> Outcome {
    let mut state = from.clone();
    let mut events = Vec::new();
    for action in actions {
        match apply_action(&state, action) {
            ActionResult::Ok(ok) => {
                state = ok.state;
                events = ok.events;
            }
            ActionResult::Rejected(r) => panic!("engine refused an offered move: {action:?}: {:?}", r.reason),
        }
    }
    // TypeScript's `events` belong to the last action (`floatEnergy`, `toMove`).
    Outcome { state, events }
}

/// Whose decision the game is waiting on.
pub fn who_acts(state: &GameState) -> PlayerId {
    if let Some(pending) = &state.pending {
        return pending.player;
    }
    if !state.chain.is_empty() {
        if let Some(priority) = state.priority {
            return priority;
        }
    }
    if let Some(showdown) = &state.showdown {
        return showdown.focus;
    }
    state.turn.player
}

/// `"p2-gust-3"` to `"gust"`: `/^p\d-/` then `/-\d+$/`, ASCII digits as in JS.
pub fn base_id(id: &str) -> &str {
    let bytes = id.as_bytes();
    let mut rest = id;
    if bytes.len() >= 3 && bytes[0] == b'p' && bytes[1].is_ascii_digit() && bytes[2] == b'-' {
        rest = &id[3..];
    }
    let digits = rest.bytes().rev().take_while(u8::is_ascii_digit).count();
    if digits > 0 && rest.len() > digits && rest.as_bytes()[rest.len() - digits - 1] == b'-' {
        return &rest[..rest.len() - digits - 1];
    }
    rest
}

fn is_rune_ability(state: &GameState, a: &Action) -> bool {
    matches!(a, Action::ActivateAbility { source_id, .. } if state.runes.contains_key(source_id))
}

/// `kind`, `card` from `toMove`: the rest of what it built is the label.
fn kind_of(a: &Action) -> (MoveKind, Option<Str>) {
    match a {
        Action::PlayUnitFromHand { card_id, .. } => (MoveKind::Play, Some(base_id(card_id).into())),
        Action::PlaySpell { card_id, .. } => (MoveKind::Spell, Some(base_id(card_id).into())),
        Action::ActivateAbility { source_id, .. } => (MoveKind::Ability, Some(base_id(source_id).into())),
        Action::StandardMove { card_id, .. } => (MoveKind::Move, Some(base_id(card_id).into())),
        Action::Hide { card_id, .. } => (MoveKind::Hide, Some(base_id(card_id).into())),
        Action::PassPriority { .. } => (MoveKind::Pass, None),
        Action::PassFocus { .. } => (MoveKind::Focus, None),
        Action::EndTurn { .. } => (MoveKind::EndTurn, None),
        Action::Decide { .. } => (MoveKind::Decide, None),
        Action::DrawCard { .. } | Action::Concede { .. } => (MoveKind::Pass, None),
    }
}

fn to_move(actions: Vec<Action>, outcome: Option<Outcome>) -> Move {
    let (kind, card) = kind_of(actions.last().expect("a move has an action"));
    Move { actions, kind, card, fizzles: None, outcome: outcome.map(Box::new) }
}

/// Is this action accepted, and if not why? This is the one question the move
/// list asks the engine, and `needs_result` says whether anything will read the
/// result. Nothing but an answer's events and runes and a Show Off's hand does.
///
/// With no use for the result this asks `probe_action`, which stops as soon as
/// the action is accepted; the move is applied only if it is the one chosen.
fn try_action(state: &GameState, action: &Action, needs_result: bool) -> Result<Option<Outcome>, RejectionReason> {
    if !needs_result {
        return probe_action(state, action).map(|()| None);
    }
    match apply_action(state, action) {
        ActionResult::Ok(ok) => Ok(Some(Outcome { state: ok.state, events: ok.events })),
        ActionResult::Rejected(r) => Err(r.reason),
    }
}

/// Does anything read this action's result once it is accepted?
fn result_is_read(a: &Action) -> bool {
    matches!(a, Action::Decide { .. } | Action::PlayUnitFromHand { show_off: Some(_), .. } | Action::PlaySpell { show_off: Some(_), .. })
}

fn is_unaffordable(reason: &RejectionReason) -> bool {
    matches!(reason, RejectionReason::CannotAffordCost | RejectionReason::CannotPayAbilityCost)
}

/// What one list's generation shares: things TypeScript recomputes each time,
/// which are slow here (`abilities_of` builds a list) and asked for repeatedly.
struct Gen<'a> {
    state: &'a GameState,
    rune_kinds: RefCell<Vec<(Str, i64, Option<RuneKind>)>>,
    needs: RefCell<Vec<(PlayerId, Rc<HashMap<String, i64>>)>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RuneKind {
    Exhaust,
    Recycle,
}

/// `runeKind`.
pub(crate) fn rune_kind_of(state: &GameState, source_id: &str, ability_index: i64) -> Option<RuneKind> {
    let abilities = abilities_of(state, source_id);
    let ability = usize::try_from(ability_index).ok().and_then(|i| abilities.get(i))?;
    let Ability::Activated { costs, .. } = ability else { return None };
    if costs.iter().any(|c| matches!(c, AbilityCost::ExhaustSelf {})) {
        return Some(RuneKind::Exhaust);
    }
    if costs.iter().any(|c| matches!(c, AbilityCost::RecycleSelf {})) {
        return Some(RuneKind::Recycle);
    }
    None
}

impl<'a> Gen<'a> {
    fn new(state: &'a GameState) -> Self {
        Gen { state, rune_kinds: RefCell::new(Vec::new()), needs: RefCell::new(Vec::new()) }
    }

    fn rune_kind(&self, a: &Action) -> Option<RuneKind> {
        let Action::ActivateAbility { source_id, ability_index, .. } = a else { return None };
        let mut cache = self.rune_kinds.borrow_mut();
        if let Some(hit) = cache.iter().find(|(s, i, _)| i == ability_index && s == source_id) {
            return hit.2;
        }
        let kind = rune_kind_of(self.state, source_id, *ability_index);
        cache.push((source_id.clone(), *ability_index, kind));
        kind
    }

    /// `powerNeeds`: the Power of each Domain this player still has a use for.
    fn power_needs(&self, player: PlayerId) -> Rc<HashMap<String, i64>> {
        if let Some((_, hit)) = self.needs.borrow().iter().find(|(p, _)| *p == player) {
            return hit.clone();
        }
        let need = Rc::new(power_needs(self.state, player));
        self.needs.borrow_mut().push((player, need.clone()));
        need
    }
}

fn exhausted_is(state: &GameState, id: &str, value: bool) -> bool {
    state.runes.get(id).is_some_and(|r| r.exhausted == value)
}

fn source_of(a: &Action) -> &str {
    match a {
        Action::ActivateAbility { source_id, .. } => source_id,
        _ => "",
    }
}

fn targets_of(a: &Action) -> Option<&Vec<Str>> {
    match a {
        Action::Decide { targets, .. } | Action::PlaySpell { targets, .. } | Action::ActivateAbility { targets, .. } => targets.as_ref(),
        _ => None,
    }
}

fn player_of_action(a: &Action) -> PlayerId {
    match a {
        Action::DrawCard { player_id }
        | Action::PlayUnitFromHand { player_id, .. }
        | Action::StandardMove { player_id, .. }
        | Action::EndTurn { player_id }
        | Action::Concede { player_id }
        | Action::PassFocus { player_id }
        | Action::PassPriority { player_id }
        | Action::Decide { player_id, .. }
        | Action::PlaySpell { player_id, .. }
        | Action::Hide { player_id, .. }
        | Action::ActivateAbility { player_id, .. } => *player_id,
    }
}

fn rune_action(player: PlayerId, source: &str, ability_index: i64) -> Action {
    Action::ActivateAbility { targets: None, mode: None, player_id: player, source_id: source.into(), ability_index, cost_choices: None, exhaust_legend: None }
}

/// `PLAY_VARIANT_CAP`: the most variants of one play a move list offers, variants differing only in their targets
/// and in what a cost chooses. Bellows Breath with a Legend's three-unit cost on a board of 85 units was 202,000 of
/// them, the step the fourth rented run stood an hour in (`sim/moves.ts` says more).
///
/// TypeScript: `sim/moves.ts` (`PLAY_VARIANT_CAP`).
pub const PLAY_VARIANT_CAP: usize = 256;

fn real_targets(a: &Action) -> usize {
    match a {
        Action::PlaySpell { targets, .. } | Action::ActivateAbility { targets, .. } => targets.as_ref().map_or(0, |t| t.iter().filter(|x| x.as_str() != NO_TARGET).count()),
        _ => 0,
    }
}

fn cost_chosen(a: &Action) -> usize {
    match a {
        Action::PlaySpell { cost_choices, .. } | Action::ActivateAbility { cost_choices, .. } | Action::PlayUnitFromHand { cost_choices, .. } => {
            cost_choices.as_ref().map_or(0, |c| c.iter().map(Vec::len).sum())
        }
        _ => 0,
    }
}

/// A play less its targets and cost choices; `None` for an action that has neither.
fn play_variant_key(a: &Action) -> Option<String> {
    let mut rest = a.clone();
    match &mut rest {
        Action::PlaySpell { targets, cost_choices, .. } | Action::ActivateAbility { targets, cost_choices, .. } => {
            *targets = None;
            *cost_choices = None;
        }
        Action::PlayUnitFromHand { cost_choices, .. } => *cost_choices = None,
        _ => return None,
    }
    Some(serde_json::to_string(&rest).expect("an action serializes"))
}

/// `boundPlayVariants(actions)`: no play past `PLAY_VARIANT_CAP` variants, keeping those with the fewest targets
/// (`NO_TARGET` is none), then the fewest cards a cost chooses, in the engine's order.
///
/// TypeScript: `sim/moves.ts` (`boundPlayVariants`).
pub fn bound_play_variants(actions: Vec<Action>) -> Vec<Action> {
    let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, a) in actions.iter().enumerate() {
        if let Some(key) = play_variant_key(a) {
            groups.entry(key).or_default().push(i);
        }
    }
    let mut drop = vec![false; actions.len()];
    let mut any = false;
    for group in groups.values() {
        if group.len() <= PLAY_VARIANT_CAP {
            continue;
        }
        let mut order = group.clone();
        order.sort_by_key(|&i| (real_targets(&actions[i]), cost_chosen(&actions[i]), i));
        for &i in &order[PLAY_VARIANT_CAP..] {
            drop[i] = true;
            any = true;
        }
    }
    if !any {
        return actions;
    }
    actions.into_iter().enumerate().filter(|(i, _)| !drop[*i]).map(|(_, a)| a).collect()
}

/// `legalMoves(state, player)`.
pub fn legal_moves(state: &GameState, player: PlayerId) -> Vec<Move> {
    if state.winner.is_some() {
        return Vec::new();
    }
    let gen = Gen::new(state);
    let mut direct: Vec<Move> = Vec::new();
    let mut unaffordable: Vec<Action> = Vec::new();
    let mut rune_acts: Vec<Action> = Vec::new();

    for a in bound_play_variants(plausible_candidates(state, &player)) {
        if matches!(a, Action::Concede { .. }) {
            continue;
        }
        if is_rune_ability(state, &a) {
            rune_acts.push(a);
            continue;
        }
        // A standard move is always of your own unit; skipping the rest before
        // asking the engine is the single largest saving here.
        if let Action::StandardMove { card_id, .. } = &a {
            if state.permanents.get(card_id).map(|_| controller_of(state, card_id)) != Some(player) {
                continue;
            }
        }
        match try_action(state, &a, result_is_read(&a)) {
            Ok(outcome) => direct.push(to_move(vec![a], outcome)),
            Err(reason) => {
                if is_unaffordable(&reason) {
                    unaffordable.push(a);
                }
            }
        }
    }

    if !unaffordable.is_empty() && !rune_acts.is_empty() {
        let paid = pay_for(&gen, player, &unaffordable, &rune_acts);
        direct.extend(paid);
    }
    let groups = group_moves(state, &direct);
    direct.extend(groups);
    let funded = fund_optional_costs(&gen, direct);
    let answered = pay_answers_from_spare_runes(&gen, funded);
    dedupe(state, answered)
}

/// The move's result. Every answer (`Action::Decide`) carries it, because
/// `fundOptionalCosts` reads its events and `payAnswersFromSpareRunes` its runes.
fn known<'m>(m: &'m Move) -> &'m Outcome {
    m.outcome.as_deref().expect("a move whose result is read carries it")
}

/// The list for a player, each move's result guaranteed in place: what
/// TypeScript's `legalMoves` returns, for a search that looks at every next state.
pub fn legal_moves_with_next(state: &GameState, player: PlayerId) -> Vec<Move> {
    let mut moves = legal_moves(state, player);
    for m in &mut moves {
        if m.outcome.is_none() {
            m.outcome = Some(Box::new(apply_all_outcome(state, &m.actions)));
        }
    }
    moves
}

/// An answer whose cost the engine pays straight from the runes (a trigger's
/// "you may pay [1]" comes due as it finalizes, with no step for the player to
/// tap in) has the engine exhaust ready runes in board order. Tap the same
/// number first, in the payer's order, so the Energy is waiting in the pool
/// and the runes of a Domain the hand needs stay ready. Kept only if it pays
/// the same answer with no more runes than the engine would use.
fn pay_answers_from_spare_runes(gen: &Gen<'_>, moves: Vec<Move>) -> Vec<Move> {
    let state = gen.state;
    moves
        .into_iter()
        .map(|m| {
            let a = &m.actions[0];
            let Action::Decide { player_id, .. } = a else { return m };
            if m.kind != MoveKind::Decide || m.actions.len() != 1 {
                return m;
            }
            let payer = *player_id;
            let key = player_key(&payer);
            let ready = |s: &GameState| -> Vec<Str> {
                s.players.get(key).map_or_else(Vec::new, |p| p.runes.iter().filter(|id| exhausted_is(s, id, false)).cloned().collect())
            };
            let before = ready(state);
            let next = &known(&m).state;
            let auto: Vec<&Str> = before.iter().filter(|id| exhausted_is(next, id, true)).collect();
            if auto.is_empty() {
                return m;
            }
            let all: Vec<Action> = before.iter().map(|id| rune_action(payer, id, 0)).collect();
            let taps: Vec<Action> = spare_first(gen, payer, all).into_iter().take(auto.len()).collect();
            if taps.iter().all(|t| auto.iter().any(|id| id.as_str() == source_of(t))) {
                return m;
            }
            let Some(tapped) = apply_all(state, &taps) else { return m };
            if prompt_of(&tapped) != prompt_of(state) {
                return m;
            }
            let ActionResult::Ok(res) = apply_action(&tapped, a) else { return m };
            if unpaid(&res.events, a, answered_source(state).as_deref()) {
                return m;
            }
            // The same runes left, on the board and ready: nothing more was spent.
            let left = |s: &GameState| -> (usize, usize) { (s.players.get(key).map_or(0, |p| p.runes.len()), ready(s).len()) };
            if left(&res.state) != left(next) {
                return m;
            }
            let mut actions = taps;
            actions.push(a.clone());
            let mut paid = to_move(actions, Some(Outcome { state: res.state, events: res.events }));
            paid.fizzles = m.fizzles;
            paid
        })
        .collect()
}

fn prompt_of(state: &GameState) -> Option<&DecisionPrompt> {
    state.pending.as_ref().map(|p| &p.prompt)
}

/// Questions that are never about a payment: an `abilityDeclined` among the
/// events of one of these belongs to something that happened afterwards, so the
/// answer itself did not fizzle.
fn never_paid(prompt: Option<&DecisionPrompt>) -> bool {
    matches!(
        prompt,
        Some(
            DecisionPrompt::AssignCombatDamage { .. }
                | DecisionPrompt::OrderDamage { .. }
                | DecisionPrompt::OrderReplacements { .. }
                | DecisionPrompt::Mulligan { .. }
                | DecisionPrompt::Predict { .. }
                | DecisionPrompt::OrderPredicted { .. }
                | DecisionPrompt::ChooseStagedBattlefield { .. }
                | DecisionPrompt::ChooseOpponent { .. }
        )
    )
}

/// `prompt.chainIndex`, for the questions that have one.
pub(crate) fn chain_index_of(prompt: Option<&DecisionPrompt>) -> Option<i64> {
    match prompt {
        Some(
            DecisionPrompt::ConfirmOptional { chain_index, .. }
            | DecisionPrompt::ChooseTargets { chain_index, .. }
            | DecisionPrompt::ChooseMode { chain_index, .. }
            | DecisionPrompt::ChooseCost { chain_index, .. },
        ) => Some(*chain_index),
        _ => None,
    }
}

pub(crate) fn chain_item(state: &GameState, index: i64) -> Option<&ChainItem> {
    usize::try_from(index).ok().and_then(|i| state.chain.get(i))
}

/// The card whose ability the open question belongs to, when the question names
/// a chain item; `None` for any other question.
fn answered_source(state: &GameState) -> Option<Str> {
    let index = chain_index_of(prompt_of(state))?;
    match chain_item(state, index)? {
        ChainItem::Spell { card_id, .. } => Some(card_id.clone()),
        ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => Some(source_id.clone()),
    }
}

/// The answer came to nothing for want of payment: a "you may pay" that was
/// declined, or Hard Bargain's "unless its controller pays [2]" answered with
/// the spell to pay for and countering it all the same. Only the answering
/// player's own ability counts; when the question belongs to a chain item
/// (`source`), only that item's decline counts.
fn unpaid(events: &[GameEvent], answer: &Action, source: Option<&str>) -> bool {
    let answerer = match answer {
        Action::Decide { player_id, .. } => Some(*player_id),
        _ => None,
    };
    let declined = events.iter().any(|e| match e {
        GameEvent::AbilityDeclined { player_id, card_id } => answerer.is_none_or(|p| p == *player_id) && source.is_none_or(|s| s == card_id),
        _ => false,
    });
    if declined {
        return true;
    }
    if let Action::Decide { targets: Some(targets), .. } = answer {
        return targets.iter().any(|id| events.iter().any(|e| matches!(e, GameEvent::SpellCountered { card_id, .. } if card_id == id)));
    }
    false
}

fn declined(state: &GameState, m: &Move) -> bool {
    !never_paid(prompt_of(state)) && unpaid(&known(m).events, m.actions.last().expect("a move has an action"), answered_source(state).as_deref())
}

/// "You may pay [1] to ...": the engine takes the "yes" and then declines it if
/// the pool can't cover the cost, so a player with ready runes but an empty
/// pool silently gets nothing. Fund the "yes" from runes the way a play is
/// funded; if nothing can fund it, keep it and say it will come to nothing.
fn fund_optional_costs(gen: &Gen<'_>, moves: Vec<Move>) -> Vec<Move> {
    let state = gen.state;
    let mut out = Vec::with_capacity(moves.len());
    for mut m in moves {
        let a = m.actions.last().expect("a move has an action").clone();
        // Any answer that ends in "declined" for want of payment: the "yes" of a
        // "you may pay...", or the target pick after which the cost comes due.
        // A cost that names something to choose (Deceiver's "discard 1") is not
        // one of these while it can be paid.
        let Action::Decide { perform, player_id, .. } = &a else {
            out.push(m);
            continue;
        };
        if !(m.kind == MoveKind::Decide && *perform != Some(false) && declined(state, &m)) {
            out.push(m);
            continue;
        }
        let payer = *player_id;
        let source = answered_source(state);
        let runes: Vec<Str> = state.players.get(player_key(&payer)).map_or_else(Vec::new, |p| p.runes.to_vec());
        // While a decision is open the engine's candidate list holds only answers,
        // so build the payer's rune taps directly (R357.1.a / R444.2.c). Energy
        // first; then Power, which the Harrowing's "you must still pay its Power
        // cost" needs and a tap never gives; then both together.
        let ready: Vec<Action> = runes.iter().filter(|id| exhausted_is(state, id, false)).map(|id| rune_action(payer, id, 0)).collect();
        let taps = spare_first(gen, payer, ready);
        // Exhausted runes first: recycling a ready one throws away its Energy.
        let mut sorted = runes.clone();
        sorted.sort_by_key(|id| i32::from(!exhausted_is(state, id, true)));
        let mut power = resource_permanents(state, payer);
        power.extend(sorted.iter().map(|id| rune_action(payer, id, 1)));
        let both: Vec<Action> = taps.iter().chain(power.iter()).cloned().collect();

        let mut paid: Option<Move> = None;
        for sequence in [&taps, &power, &both] {
            let mut step_state = state.clone();
            let mut step_actions: Vec<Action> = Vec::new();
            for tap in sequence.iter() {
                let ActionResult::Ok(t) = apply_action(&step_state, tap) else { continue };
                // A rune use that raises a question of its own (Battle Mistress) doesn't
                // fund this answer: the answer would land on the new question.
                if prompt_of(&t.state) != prompt_of(state) {
                    continue;
                }
                step_state = t.state;
                step_actions.push(tap.clone());
                if let ActionResult::Ok(res) = apply_action(&step_state, &a) {
                    if !unpaid(&res.events, &a, source.as_deref()) {
                        let fallback = || {
                            let mut actions = step_actions.clone();
                            actions.push(a.clone());
                            to_move(actions, Some(Outcome { state: res.state.clone(), events: res.events.clone() }))
                        };
                        let chosen = trimmed(state, &step_actions, &a).unwrap_or_else(fallback);
                        paid = Some(float_energy(gen, chosen));
                        break;
                    }
                }
            }
            if paid.is_some() {
                break;
            }
        }
        // Unfundable: still a legal answer (and sometimes the only one), so keep
        // it, but say plainly that it will come to nothing, and why.
        out.push(paid.unwrap_or_else(|| {
            m.fizzles = Some(fizzle_reason(state));
            m
        }));
    }
    out
}

/// Why an answer that comes to nothing does. A trigger with no cost to pay
/// fails only for want of a legal choice (R355.8).
fn fizzle_reason(state: &GameState) -> &'static str {
    let item = chain_index_of(prompt_of(state)).and_then(|i| chain_item(state, i));
    let Some(ChainItem::Trigger { ability, mode, .. }) = item else { return "can't pay" };
    let arms: &[rb_data::Mode] = ability.modes.as_deref().unwrap_or(&[]);
    let costly = |arm: &rb_data::Mode| arm.costs.as_ref().is_some_and(|c| !c.is_empty());
    let arm_costs = match mode {
        None => arms.iter().any(costly),
        Some(mode) => usize::try_from(*mode).ok().and_then(|i| arms.get(i)).is_some_and(costly),
    };
    if ability.costs.as_ref().is_none_or(Vec::is_empty) && !arm_costs {
        "no legal target"
    } else {
        "can't pay"
    }
}

/// The same payment with every rune use it did not need taken out. Runes are
/// tried in board order, so a Chaos cost could recycle the Order runes ahead of
/// the Chaos ones first.
fn trimmed(state: &GameState, uses: &[Action], answer: &Action) -> Option<Move> {
    let source = answered_source(state);
    let mut keep: Vec<Action> = uses.to_vec();
    for i in (0..keep.len()).rev() {
        let mut without = keep.clone();
        without.remove(i);
        let Some(s1) = apply_all(state, &without) else { continue };
        if let ActionResult::Ok(res) = apply_action(&s1, answer) {
            if !unpaid(&res.events, answer, source.as_deref()) {
                keep = without;
            }
        }
    }
    let s2 = apply_all(state, &keep)?;
    match apply_action(&s2, answer) {
        ActionResult::Ok(res) => {
            keep.push(answer.clone());
            Some(to_move(keep, Some(Outcome { state: res.state, events: res.events })))
        }
        ActionResult::Rejected(_) => None,
    }
}

/// The state after these actions, or `None` if the engine refuses one.
fn apply_all(state: &GameState, actions: &[Action]) -> Option<GameState> {
    let mut s = state.clone();
    for a in actions {
        match apply_action(&s, a) {
            ActionResult::Ok(ok) => s = ok.state,
            ActionResult::Rejected(_) => return None,
        }
    }
    Some(s)
}

/// The payer's permanents with a [Reaction] ability that Adds (Seal of Discord,
/// a Gold token), as the actions that use them. The engine accepts these while
/// a payment is being funded; the candidate list does not offer them then.
fn resource_permanents(state: &GameState, payer: PlayerId) -> Vec<Action> {
    let mut out = Vec::new();
    for permanent in state.permanents.values() {
        if controller_of(state, &permanent.card_id) != payer || permanent.exhausted {
            continue;
        }
        for (index, ability) in abilities_of(state, &permanent.card_id).iter().enumerate() {
            let Ability::Activated { timing, effect, .. } = ability else { continue };
            if *timing != AbilityTiming::Reaction {
                continue;
            }
            if !matches!(**effect, Effect::AddEnergy { .. } | Effect::AddPower { .. }) {
                continue;
            }
            out.push(rune_action(payer, &permanent.card_id, index as i64));
        }
    }
    out
}

/// R144.3: several units may make their standard move together, as one action,
/// to one destination. For every destination at least two units can reach,
/// offer them going at once: one at a time, the first arrival opens a showdown
/// and the rest can no longer follow.
fn group_moves(state: &GameState, singles: &[Move]) -> Vec<Move> {
    let mut by_dest: IndexMap<String, Vec<&Action>> = IndexMap::new();
    for m in singles {
        if m.kind != MoveKind::Move || m.actions.len() != 1 {
            continue;
        }
        let a = &m.actions[0];
        if let Action::StandardMove { destination, .. } = a {
            let key = serde_json::to_string(destination).expect("a location serializes");
            by_dest.entry(key).or_default().push(a);
        }
    }
    let mut out = Vec::new();
    for acts in by_dest.values() {
        if acts.len() < 2 {
            continue;
        }
        for members in groups_of(acts) {
            let Action::StandardMove { player_id, card_id, destination, .. } = members[0] else { continue };
            let also_move: Vec<Str> = members[1..]
                .iter()
                .map(|a| match a {
                    Action::StandardMove { card_id, .. } => card_id.clone(),
                    _ => Str::new(),
                })
                .collect();
            let group = Action::StandardMove { player_id: *player_id, card_id: card_id.clone(), destination: destination.clone(), also_move: Some(also_move) };
            if let Ok(outcome) = try_action(state, &group, false) {
                out.push(to_move(vec![group], outcome));
            }
        }
    }
    out
}

/// Which groups of 2+ units to offer moving together. Every group while there
/// are few enough to list (up to 4 units: 11 groups); beyond that every pair,
/// every "all but one", and all of them, so the list stays bounded.
fn groups_of<T: Copy>(items: &[T]) -> Vec<Vec<T>> {
    let mut out = Vec::new();
    if items.len() <= 4 {
        for mask in 1..(1u32 << items.len()) {
            let pick: Vec<T> = items.iter().enumerate().filter(|(i, _)| (mask >> i) & 1 == 1).map(|(_, x)| *x).collect();
            if pick.len() >= 2 {
                out.push(pick);
            }
        }
        return out;
    }
    for i in 0..items.len() {
        for j in (i + 1)..items.len() {
            out.push(vec![items[i], items[j]]);
        }
    }
    for i in 0..items.len() {
        out.push(items.iter().enumerate().filter(|(k, _)| *k != i).map(|(_, x)| *x).collect());
    }
    out.push(items.to_vec());
    out
}

// ---------------------------------------------------------------------------
// Payment planning
// ---------------------------------------------------------------------------

/// `payKey`: group candidates that differ only in targets, so one plan serves
/// them all. The text need only tell apart what the TypeScript's text does.
fn pay_key(a: &Action) -> String {
    let flag = |x: &Option<bool>| x.map_or("undefined", |v| if v { "true" } else { "false" });
    let choices = |c: &Option<Vec<Vec<Str>>>| c.as_ref().map_or_else(|| "undefined".to_owned(), |c| serde_json::to_string(c).expect("cost choices serialize"));
    match a {
        Action::PlaySpell { card_id, pay_optional, pay_repeats, play_from, cost_choices, pay_legend, pay_x, discount_power, .. } => {
            let repeats: Vec<String> = pay_repeats.iter().flatten().map(i64::to_string).collect();
            let from = play_from.map_or_else(|| "undefined".to_owned(), |x| x.to_string());
            format!("spell|{card_id}|{}|{}|{from}|{}|{}|{}|{}", flag(pay_optional), repeats.join(","), choices(cost_choices), *pay_legend == Some(true), pay_x.unwrap_or(0), discount_power.is_some())
        }
        Action::PlayUnitFromHand { card_id, pay_optional, cost_choices, decline_discount, discount_power, .. } => {
            format!("unit|{card_id}|{}|{}|{}|{}", flag(pay_optional), choices(cost_choices), decline_discount.is_some(), discount_power.is_some())
        }
        Action::ActivateAbility { source_id, ability_index, mode, cost_choices, .. } => {
            let mode = mode.map_or_else(|| "undefined".to_owned(), |m| m.to_string());
            format!("ab|{source_id}|{ability_index}|{mode}|{}", choices(cost_choices))
        }
        Action::Hide { card_id, .. } => format!("hide|{card_id}"),
        other => serde_json::to_string(other).expect("an action serializes"),
    }
}

/// `totalCostOf` for the plan's key. Written as JSON, so a Power cost's key
/// order counts as it does in TypeScript: two equal costs with their Domains in
/// another order get separate plans. A throw reads as no price.
fn priced(state: &GameState, player: PlayerId, target: &Action) -> String {
    cost_of_play(state, player, target).map(|cost| serde_json::to_string(&cost).expect("a cost serializes")).unwrap_or_default()
}

/// `totalCostOf` for a play, as the plan's key and the recycle search's depth
/// read it; `None` for anything else, or when it throws.
///
/// TypeScript: `sim/moves.ts` (`costOfPlay`).
fn cost_of_play(state: &GameState, player: PlayerId, target: &Action) -> Option<rb_data::Cost> {
    let empty = CostOptions {
        destination: None,
        effect_play: None,
        played_from: None,
        targets: None,
        ignore_base_cost: None,
        alternate_cost: None,
        pay_optional: None,
        waive_energy: None,
        reduce_energy: None,
        pay_repeats: None,
        chosen_discount: None,
        pay_legend: None,
        pay_x: None,
        decline_discount: None,
        discount_power: None,
    };
    let (card_id, options) = match target {
        Action::PlaySpell { card_id, targets, pay_optional, pay_legend, pay_x, discount_power, .. } => (
            card_id,
            CostOptions {
                targets: targets.clone(),
                pay_optional: if *pay_optional == Some(true) { Some(true) } else { None },
                pay_legend: if *pay_legend == Some(true) { Some(true) } else { None },
                pay_x: pay_x.filter(|x| *x > 0),
                discount_power: discount_power.map(|_| true),
                ..empty
            },
        ),
        Action::PlayUnitFromHand { card_id, destination, pay_optional, decline_discount, discount_power, .. } => (
            card_id,
            CostOptions {
                destination: destination.clone(),
                pay_optional: if *pay_optional == Some(true) { Some(true) } else { None },
                decline_discount: decline_discount.map(|_| true),
                discount_power: discount_power.map(|_| true),
                ..empty
            },
        ),
        _ => return None,
    };
    catch_unwind(AssertUnwindSafe(|| total_cost_of(state, &player, card_id, Some(&options)))).ok()
}

/// A rune payment replayed from the state: `Step` in TypeScript.
struct Step {
    state: GameState,
    actions: Vec<Action>,
}

/// A target's answer on a payment: refused, or accepted with its result if kept.
type Answer = Option<Option<Rc<Outcome>>>;

fn owned(outcome: Option<Rc<Outcome>>) -> Option<Outcome> {
    outcome.map(|o| (*o).clone())
}

/// `payFor`'s working state. TypeScript memoizes the rune sequences; this also
/// remembers each target's answer on each of those states, because a binary
/// search and the "tight" and plain attempts ask the same question repeatedly
/// (the engine is a pure function, so the answers are the same), and works out
/// "every rune recycled" only for a target that needs it.
struct Payer<'g, 'a> {
    gen: &'g Gen<'a>,
    wanted: &'g [Action],
    memo: RefCell<HashMap<String, Option<Rc<Step>>>>,
    /// Keyed by the step's address, which `memo` and `prefixes` keep alive.
    answers: RefCell<HashMap<(*const Step, usize), Answer>>,
    recycles: Vec<Action>,
    ready_exhausts: Vec<Action>,
    prefixes: Vec<Rc<Step>>,
    max: RefCell<Option<Rc<Step>>>,
}

impl Payer<'_, '_> {
    fn from_state(&self, actions: &[&Action]) -> Option<Rc<Step>> {
        let state = self.gen.state;
        let mut step: Option<Rc<Step>> = None;
        let mut key = String::new();
        for a in actions {
            key.push('|');
            match a {
                Action::ActivateAbility { source_id, ability_index, .. } => {
                    key.push_str(source_id);
                    key.push('#');
                    key.push_str(&ability_index.to_string());
                }
                other => key.push_str(&serde_json::to_string(other).expect("an action serializes")),
            }
            let hit = self.memo.borrow().get(&key).cloned();
            match hit {
                Some(None) => return None,
                Some(Some(found)) => step = Some(found),
                None => {
                    let from = step.as_ref().map_or(state, |s| &s.state);
                    match apply_action(from, a) {
                        ActionResult::Rejected(_) => {
                            self.memo.borrow_mut().insert(key, None);
                            return None;
                        }
                        ActionResult::Ok(ok) => {
                            let mut taken = step.as_ref().map_or_else(Vec::new, |s| s.actions.clone());
                            taken.push((*a).clone());
                            let next = Rc::new(Step { state: ok.state, actions: taken });
                            self.memo.borrow_mut().insert(key.clone(), Some(next.clone()));
                            step = Some(next);
                        }
                    }
                }
            }
        }
        Some(step.unwrap_or_else(|| self.prefixes[0].clone()))
    }

    /// `applyAction(step.state, target)`, asked once per step and target.
    fn answer(&self, step: &Rc<Step>, target: usize) -> Answer {
        let key = (Rc::as_ptr(step), target);
        if let Some(known) = self.answers.borrow().get(&key) {
            return known.clone();
        }
        let action = &self.wanted[target];
        let result = try_action(&step.state, action, result_is_read(action)).ok().map(|outcome| outcome.map(Rc::new));
        self.answers.borrow_mut().insert(key, result.clone());
        result
    }

    /// The most anyone could have: every rune exhausted, then every rune
    /// recycled. Worked out the first time a target cannot be paid by tapping.
    fn max(&self) -> Rc<Step> {
        if let Some(known) = self.max.borrow().as_ref() {
            return known.clone();
        }
        let mut max = self.prefixes.last().expect("the empty prefix is there").clone();
        let mut acts: Vec<&Action> = self.ready_exhausts.iter().collect();
        for a in &self.recycles {
            let mut seq = acts.clone();
            seq.push(a);
            let Some(next) = self.from_state(&seq) else { continue };
            max = next;
            acts.push(a);
        }
        *self.max.borrow_mut() = Some(max.clone());
        max
    }

    fn domain_of(&self, a: &Action) -> &'static str {
        self.gen.state.runes.get(source_of(a)).map_or("", |r| domain_key(&r.domain))
    }

    /// Recycle one rune per domain in `combo`, preferring runes that are already
    /// exhausted: tapped earlier this turn, or by this payment's first k taps.
    fn recycle_for(&self, k: usize, combo: &[&'static str]) -> Option<Vec<&Action>> {
        let state = self.gen.state;
        let tapped_here: HashSet<&str> = self.ready_exhausts[..k.min(self.ready_exhausts.len())].iter().map(source_of).collect();
        let is_exhausted = |id: &str| tapped_here.contains(id) || exhausted_is(state, id, true);
        let mut used: HashSet<&str> = HashSet::new();
        let mut out = Vec::with_capacity(combo.len());
        for d in combo {
            let mut options: Vec<&Action> = self.recycles.iter().filter(|a| self.domain_of(a) == *d && !used.contains(source_of(a))).collect();
            options.sort_by_key(|a| i32::from(!is_exhausted(source_of(a))));
            let chosen = *options.first()?;
            used.insert(source_of(chosen));
            out.push(chosen);
        }
        Some(out)
    }

    /// The same k taps and recycled domains, but spending as few runes as it can:
    /// recycle runes that were already tapped before this payment first, and take
    /// the energy taps from the runes about to be recycled (tap, then recycle the
    /// same rune: energy and power from one card).
    fn tight(&self, k: usize, combo: &[&'static str], target: usize) -> Option<Move> {
        let state = self.gen.state;
        let mut used: HashSet<&str> = HashSet::new();
        let mut rec: Vec<&Action> = Vec::with_capacity(combo.len());
        for d in combo {
            let mut options: Vec<&Action> = self.recycles.iter().filter(|a| self.domain_of(a) == *d && !used.contains(source_of(a))).collect();
            options.sort_by_key(|a| i32::from(!exhausted_is(state, source_of(a), true)));
            let pick = *options.first()?;
            used.insert(source_of(pick));
            rec.push(pick);
        }
        let mut taps: Vec<&Action> = self.ready_exhausts.iter().collect();
        taps.sort_by_key(|a| i32::from(!used.contains(source_of(a))));
        taps.truncate(k);
        if taps.len() < k {
            return None;
        }
        taps.extend(rec);
        let paid = self.from_state(&taps)?;
        self.finish(&paid, target)
    }

    /// The target on top of a payment, with `floatEnergy` applied.
    fn finish(&self, paid: &Rc<Step>, target: usize) -> Option<Move> {
        let result = self.answer(paid, target)?;
        let target_action = &self.wanted[target];
        Some(self.float_energy(paid, target, target_action, &result))
    }

    /// `floatEnergy` for a payment: a ready rune recycled for Power is tapped
    /// for its Energy first. If that sequence is refused the payment stands.
    fn float_energy(&self, paid: &Rc<Step>, target: usize, target_action: &Action, result: &Option<Rc<Outcome>>) -> Move {
        let gen = self.gen;
        let state = gen.state;
        let mut tapped: HashSet<&str> = paid.actions.iter().filter(|x| gen.rune_kind(x) == Some(RuneKind::Exhaust)).map(source_of).collect();
        let mut out: Vec<Action> = Vec::with_capacity(paid.actions.len() + 2);
        let mut changed = false;
        for x in &paid.actions {
            if gen.rune_kind(x) == Some(RuneKind::Recycle) && exhausted_is(state, source_of(x), false) && !tapped.contains(source_of(x)) {
                out.push(rune_action(player_of_action(x), source_of(x), 0));
                tapped.insert(source_of(x));
                changed = true;
            }
            out.push(x.clone());
        }
        if changed {
            let seq: Vec<&Action> = out.iter().collect();
            if let Some(floated) = self.from_state(&seq) {
                if let Some(answer) = self.answer(&floated, target) {
                    out.push(target_action.clone());
                    return to_move(out, owned(answer));
                }
            }
        }
        let mut actions = paid.actions.clone();
        actions.push(target_action.clone());
        to_move(actions, owned(result.clone()))
    }

    fn attempt(&self, k: usize, combo: &[&'static str], target: usize) -> Option<Move> {
        if let Some(snug) = self.tight(k, combo, target) {
            return Some(snug);
        }
        let base = self.prefixes.get(k)?;
        if combo.is_empty() {
            return self.finish(base, target);
        }
        let rec = self.recycle_for(k, combo)?;
        let mut all: Vec<&Action> = self.ready_exhausts[..k.min(self.ready_exhausts.len())].iter().collect();
        all.extend(rec);
        let paid = self.from_state(&all)?;
        self.finish(&paid, target)
    }
}

/// `payFor`: the cheapest rune payment that makes each candidate legal: fewest
/// runes exhausted, and recycles (which cost the rune itself for the rest of
/// the game) only when Power is actually needed.
fn pay_for(gen: &Gen<'_>, player: PlayerId, wanted: &[Action], rune_acts: &[Action]) -> Vec<Move> {
    let state = gen.state;
    let exhausts = spare_first(gen, player, rune_acts.iter().filter(|a| gen.rune_kind(a) == Some(RuneKind::Exhaust)).cloned().collect());
    // Tapped runes first: recycling a ready one throws away its Energy, so of
    // two runes of the same Domain the exhausted one pays the Power.
    let mut recycles: Vec<Action> = rune_acts.iter().filter(|a| gen.rune_kind(a) == Some(RuneKind::Recycle)).cloned().collect();
    recycles.sort_by_key(|a| i32::from(!exhausted_is(state, source_of(a), true)));

    let start = Rc::new(Step { state: state.clone(), actions: Vec::new() });
    let mut payer = Payer {
        gen,
        wanted,
        memo: RefCell::new(HashMap::new()),
        answers: RefCell::new(HashMap::new()),
        recycles,
        ready_exhausts: Vec::new(),
        prefixes: vec![start],
        max: RefCell::new(None),
    };

    // S_k: the first k ready runes exhausted. Runes already tapped are offered
    // too but can't pay; skip them rather than stopping, or one tapped rune
    // early in the list hides every ready one after it.
    for a in &exhausts {
        let mut seq: Vec<&Action> = payer.ready_exhausts.iter().collect();
        seq.push(a);
        let Some(next) = payer.from_state(&seq) else { continue };
        payer.prefixes.push(next);
        payer.ready_exhausts.push(a.clone());
    }
    let full = payer.prefixes.last().expect("the empty prefix is there").clone();

    // Domains with exhausted runes first: a cost any Domain can pay ([A], or
    // hiding a card) should recycle a rune that has no Energy left to give.
    let spent = |d: &str| -> i64 { payer.recycles.iter().filter(|a| payer.domain_of(a) == d && exhausted_is(state, source_of(a), true)).count() as i64 };
    // Then the Domain there is most of to spare: runes on the board less the
    // Power the cards in hand still need.
    let needs = gen.power_needs(player);
    let seat_runes: &[Str] = state.players.get(player_key(&player)).map_or(&[], |p| p.runes.as_slice());
    let spare = |d: &str| -> i64 {
        let have = seat_runes.iter().filter(|id| state.runes.get(*id).is_some_and(|r| domain_key(&r.domain) == d)).count() as i64;
        have - needs.get(d).copied().unwrap_or(0)
    };
    let mut domains: Vec<&'static str> = Vec::new();
    for a in &payer.recycles {
        let d = payer.domain_of(a);
        if !domains.contains(&d) {
            domains.push(d);
        }
    }
    domains.sort_by(|x, y| spent(y).cmp(&spent(x)).then_with(|| spare(y).cmp(&spare(x))));
    // Recycling more runes than a play's Power cost is never its cheapest plan,
    // so the combinations stop at the dearest Power cost among the plays: at
    // least 3, the depth this always searched. A fixed 3 hid every card costing
    // 4 Power or more (Elder Dragon, Time Warp, Commander Ledros).
    let mut deepest: usize = 3;
    for target in wanted.iter() {
        if let Some(price) = cost_of_play(state, player, target) {
            let power = price.power.values().sum::<i64>() + price.any_power;
            deepest = deepest.max(power.max(0) as usize);
        }
    }
    let combos = recycle_combos(&domains, deepest.min(payer.recycles.len()));

    let mut plans: HashMap<String, Option<(usize, usize)>> = HashMap::new();
    let mut moves = Vec::new();
    let last_k = payer.prefixes.len() - 1;

    for (t, target) in wanted.iter().enumerate() {
        // Unpayable even with everything spent. Checked with the runes only
        // tapped as well: a recycle can raise a question of its own (Battle
        // Mistress), which blocks the play behind it. (Either answer will do, so
        // tapping is asked first: it may spare working out the recycles.)
        if payer.answer(&full, t).is_none() && payer.answer(&payer.max(), t).is_none() {
            continue;
        }
        // Targets change the price when one of them is an enemy with [Deflect]
        // (R809), so those are part of the key. A cost aura can also price by
        // what is chosen (Sandswept Tomb), so the card's cost for these targets
        // is part of the key too.
        let mut taxed: Vec<&Str> = targets_of(target)
            .into_iter()
            .flatten()
            .filter(|id| state.permanents.get(*id).is_some_and(|_| controller_of(state, id) != player) && keywords_of(state, id).contains(&Keyword::Deflect))
            .collect();
        taxed.sort();
        let taxed_text = taxed.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(",");
        let key = format!("{}|deflect:{taxed_text}|cost:{}", pay_key(target), priced(state, player, target));
        match plans.get(&key) {
            Some(None) => continue,
            Some(Some((k, combo))) => {
                if let Some(m) = payer.attempt(*k, &combos[*combo], t) {
                    moves.push(m);
                    continue;
                }
            }
            None => {}
        }
        let mut found = None;
        // Cheapest recycle combination at full exhaustion, then fewest exhausts with it.
        for (c, combo) in combos.iter().enumerate() {
            let Some(all) = payer.attempt(last_k, combo, t) else { continue };
            // Fewest exhausts that still pay: more runes tapped never makes a
            // payment fail, so binary-search k instead of trying 0, 1, 2, ...
            let (mut lo, mut hi) = (0, last_k);
            let mut best = None;
            while lo < hi {
                let mid = (lo + hi) >> 1;
                match payer.attempt(mid, combo, t) {
                    Some(m) => {
                        hi = mid;
                        best = Some(m);
                    }
                    None => lo = mid + 1,
                }
            }
            moves.push(if hi == last_k { all } else { best.expect("hi moved, so an attempt paid") });
            found = Some((hi, c));
            break;
        }
        plans.insert(key, found);
    }
    moves
}

/// The Power of each Domain this player still has a use for: the Power costs
/// of the cards in hand and of the Chosen Champion waiting in its zone, and of
/// the activated abilities on the Legend and on the permanents they control.
fn power_needs(state: &GameState, player: PlayerId) -> HashMap<String, i64> {
    let mut need: HashMap<String, i64> = HashMap::new();
    let add = |need: &mut HashMap<String, i64>, power: &rb_data::IndexMap<Str, i64>| {
        for (d, n) in power {
            *need.entry(d.to_string()).or_insert(0) += *n;
        }
    };
    let Some(p) = state.players.get(player_key(&player)) else { return need };
    for id in p.hand.iter().chain(p.champion.iter()) {
        if let Some(card) = state.cards.get(id) {
            add(&mut need, &card.cost.power);
        }
    }
    // A legend Neeko, Blending In added (R107.4.d.1, 2026-10-09).
    let sources = p
        .legend
        .iter()
        .chain(p.added_legends.iter().flatten().map(|l| &l.card_id))
        .chain(state.permanents.values().filter(|x| controller_of(state, &x.card_id) == player).map(|x| &x.card_id));
    for id in sources {
        if state.runes.contains_key(id) {
            continue;
        }
        for ability in abilities_of(state, id) {
            let Ability::Activated { costs, .. } = ability else { continue };
            for c in &costs {
                if let AbilityCost::Pay { cost, .. } = c {
                    add(&mut need, &cost.power);
                }
            }
        }
    }
    need
}

/// Energy can come from any rune, so tap the ones least likely to be missed.
/// Each Domain keeps back as many ready runes as the Power the player still has
/// a use for in it; the runes beyond that are spare. Spare runes are tapped
/// first, those of the Domain whose Power is needed least before the others,
/// and the kept-back runes only after every spare one, the Domain that is least
/// short first. Ties keep board order, so the choice is the same every time.
fn spare_first(gen: &Gen<'_>, player: PlayerId, exhausts: Vec<Action>) -> Vec<Action> {
    let state = gen.state;
    let domain_of = |a: &Action| -> &'static str { state.runes.get(source_of(a)).map_or("", |r| domain_key(&r.domain)) };
    let ready = |a: &Action| exhausted_is(state, source_of(a), false);
    let need = gen.power_needs(player);
    let mut ready_count: HashMap<&'static str, i64> = HashMap::new();
    for a in exhausts.iter().filter(|a| ready(a)) {
        *ready_count.entry(domain_of(a)).or_insert(0) += 1;
    }
    let mut seen: HashMap<&'static str, i64> = HashMap::new();
    let mut rows: Vec<(Action, usize, i64, i64, i64)> = Vec::with_capacity(exhausts.len());
    for (i, a) in exhausts.into_iter().enumerate() {
        let d = domain_of(&a);
        let wanted = need.get(d).copied().unwrap_or(0);
        let spare = ready_count.get(d).copied().unwrap_or(0) - wanted;
        // The first `spare` ready runes of a Domain are free to tap; the rest are kept back.
        let nth = seen.get(d).copied().unwrap_or(0);
        if ready(&a) {
            seen.insert(d, nth + 1);
        }
        let kept = i64::from(nth >= spare);
        rows.push((a, i, kept, wanted, spare));
    }
    rows.sort_by(|x, y| {
        x.2.cmp(&y.2)
            .then_with(|| if x.2 == 0 { x.3.cmp(&y.3) } else { std::cmp::Ordering::Equal })
            .then_with(|| y.4.cmp(&x.4))
            .then_with(|| x.1.cmp(&y.1))
    });
    rows.into_iter().map(|row| row.0).collect()
}

/// Multisets of domains, smallest first: `[]`, `[a]`, `[b]`, `[a,a]`, `[a,b]`, ...
fn recycle_combos(domains: &[&'static str], max_size: usize) -> Vec<Vec<&'static str>> {
    let mut out: Vec<Vec<&'static str>> = vec![Vec::new()];
    let mut layer: Vec<Vec<&'static str>> = vec![Vec::new()];
    for _ in 1..=max_size {
        let mut next = Vec::new();
        for prefix in &layer {
            let start = prefix.last().map_or(0, |d| domains.iter().position(|x| x == d).unwrap_or(usize::MAX));
            // `indexOf` never misses here: every prefix is built from `domains`.
            for d in domains.iter().skip(start) {
                let mut combo = prefix.clone();
                combo.push(*d);
                next.push(combo);
            }
        }
        out.extend(next.iter().cloned());
        layer = next;
    }
    out
}

/// A ready rune recycled for Power can be tapped for Energy first: the Energy
/// floats in the pool for the rest of the turn, so recycling it untapped throws
/// that Energy away. Every payment taps such a rune before recycling it.
fn float_energy(gen: &Gen<'_>, m: Move) -> Move {
    let state = gen.state;
    let (target, before) = m.actions.split_last().expect("a move has an action");
    let mut tapped: HashSet<&str> = before.iter().filter(|x| gen.rune_kind(x) == Some(RuneKind::Exhaust)).map(source_of).collect();
    let mut out: Vec<Action> = Vec::with_capacity(before.len() + 2);
    let mut changed = false;
    for x in before {
        if gen.rune_kind(x) == Some(RuneKind::Recycle) && exhausted_is(state, source_of(x), false) && !tapped.contains(source_of(x)) {
            out.push(rune_action(player_of_action(x), source_of(x), 0));
            tapped.insert(source_of(x));
            changed = true;
        }
        out.push(x.clone());
    }
    if !changed {
        return m;
    }
    out.push(target.clone());
    let mut s = state.clone();
    let mut events = Vec::new();
    for x in &out {
        match apply_action(&s, x) {
            ActionResult::Ok(ok) => {
                s = ok.state;
                events = ok.events;
            }
            ActionResult::Rejected(_) => return m,
        }
    }
    to_move(out, Some(Outcome { state: s, events }))
}

/// What identifies a move for `dedupe`: `moveKey`'s text, as a value. Two
/// copies of a card in hand are the same move; two copies of a unit on the
/// board are not (one may be damaged). So only the played card's id is
/// collapsed to its name, and everything it points at keeps its full id.
#[derive(PartialEq)]
enum MoveKey {
    /// Which copy of a card goes back in a mulligan is not a real choice.
    Label(String),
    Action(Action),
}

fn move_key(state: &GameState, m: &Move) -> MoveKey {
    let a = m.actions.last().expect("a move has an action");
    if matches!(a, Action::Decide { .. }) && matches!(prompt_of(state), Some(DecisionPrompt::Mulligan { .. })) {
        return MoveKey::Label(labels::label(state, m));
    }
    // [Show Off]: revealing one copy of a card from hand is revealing either,
    // so a card still in that hand afterwards is collapsed to its name too. An
    // object picked on the board keeps its id (two units of one name can differ
    // in Might).
    let collapse = |shown: &mut Option<Str>, player: &PlayerId| {
        if let Some(id) = shown.as_ref() {
            let in_hand = |next: &GameState| next.players.get(player_key(player)).is_some_and(|p| p.hand.contains(id));
            let revealed = match &m.outcome {
                Some(known) => in_hand(&known.state),
                None => in_hand(&apply_all_outcome(state, &m.actions).state),
            };
            if revealed {
                *shown = Some(base_id(id).into());
            }
        }
    };
    let mut key = a.clone();
    match &mut key {
        Action::PlaySpell { player_id, card_id, show_off, .. } | Action::PlayUnitFromHand { player_id, card_id, show_off, .. } => {
            *card_id = base_id(card_id).into();
            collapse(show_off, player_id);
        }
        Action::Hide { card_id, .. } => *card_id = base_id(card_id).into(),
        _ => {}
    }
    MoveKey::Action(key)
}

/// Two candidates can land on the same move (identical copies); keep the first.
/// A list is short, so a linear scan of the keys is enough.
fn dedupe(state: &GameState, moves: Vec<Move>) -> Vec<Move> {
    let mut seen: Vec<MoveKey> = Vec::with_capacity(moves.len());
    let mut out = Vec::with_capacity(moves.len());
    for m in moves {
        let key = move_key(state, &m);
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(m);
    }
    out
}
