//! `sim/policy.ts`: a network that scores each legal move from a description of what
//! that move leads to, and the own-goal check that damps the prior of a move that
//! does an enemy a favour or one's own unit harm.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use rb_data::{Action, CardInstance, ChainItem, DecisionPrompt, Designation, GameState, Location, PlayerId, Str};
use rb_engine::layers::controller_of;
use rb_engine::state::player_key;
use serde_json::Value;

use crate::entities::{entities, move_tag, MoveTag};
use crate::entitynet::{entity_policy_logits, EntityNet};
use crate::features::{features, Features, FEATURE_NAMES, N_FEATURES};
use crate::jsmath;
use crate::moves::{Move, MoveKind};
use crate::nn::{softmax, Mlp};
use crate::settle::settle;
use crate::value::{strings, value, ValueModel};

/// `PolicyModel`.
#[derive(Debug, Clone)]
pub struct PolicyModel {
    pub mlp: Option<Arc<Mlp>>,
    pub features: Vec<String>,
    /// When present, the entity policy network scores moves instead of `mlp`.
    pub entity: Option<Arc<EntityNet>>,
}

const KINDS: usize = 9;
const KIND_NAMES: [&str; KINDS] = ["play", "spell", "ability", "move", "hide", "pass", "focus", "endTurn", "decide"];

/// `N_FEATURES * 2 + KINDS.length + 3`.
pub const ROW_SIZE: usize = N_FEATURES * 2 + KINDS + 3;

fn kind_index(kind: MoveKind) -> usize {
    match kind {
        MoveKind::Play => 0,
        MoveKind::Spell => 1,
        MoveKind::Ability => 2,
        MoveKind::Move => 3,
        MoveKind::Hide => 4,
        MoveKind::Pass => 5,
        MoveKind::Focus => 6,
        MoveKind::EndTurn => 7,
        MoveKind::Decide => 8,
    }
}

/// `moveRow`: one move as numbers: the position after it (once the chain and showdown
/// settle, from the mover's side), how that differs from now, what kind of move it
/// is, and what it costs in runes.
pub fn move_row(state: &GameState, now: &Features, mv: &Move, me: PlayerId) -> Vec<f64> {
    let next = mv.next_state(state);
    let after = features(&settle(&next), me);
    let mut row = vec![0.0; ROW_SIZE];
    for i in 0..N_FEATURES {
        row[i] = after[i];
        row[N_FEATURES + i] = after[i] - now[i];
    }
    row[2 * N_FEATURES + kind_index(mv.kind)] = 1.0;
    row[2 * N_FEATURES + KINDS] = (mv.actions.len() as f64 - 1.0) / 6.0;
    row[2 * N_FEATURES + KINDS + 1] = if next.winner == Some(me) { 1.0 } else { 0.0 };
    row[2 * N_FEATURES + KINDS + 2] = if next.winner.is_some() && next.winner != Some(me) { 1.0 } else { 0.0 };
    row
}

/// `moveRows`.
pub fn move_rows(state: &GameState, me: PlayerId, moves: &[Move]) -> Vec<Vec<f64>> {
    let now = features(state, me);
    moves.iter().map(|m| move_row(state, &now, m, me)).collect()
}

/// `rowNames`: a name for every column of a move row.
pub fn row_names(feature_names: &[String]) -> Vec<String> {
    let mut out: Vec<String> = feature_names.iter().map(|n| format!("after:{n}")).collect();
    out.extend(feature_names.iter().map(|n| format!("delta:{n}")));
    out.extend(KIND_NAMES.iter().map(|k| format!("kind:{k}")));
    out.extend(["taps", "winsNow", "losesNow"].map(str::to_owned));
    out
}

/// See `OWN_GOAL_PRIOR` in `sim/policy.ts`: flagged moves keep a small share rather
/// than being removed, so a line the search finds good is still reachable.
pub const OWN_GOAL_PRIOR: f64 = 0.1;

/// `targetSigns`: targets an effect helps (+1) or harms (-1), by target index. An
/// effect is read as JSON because the TypeScript reads it as an untyped node: every
/// one of the effect kinds that has these fields counts, whichever it is.
fn target_signs(effect: Option<&Value>, out: &mut Vec<(i64, i32)>) {
    let Some(effect) = effect.filter(|e| e.is_object()) else { return };
    let mut mark = |sign: i32| {
        if let Some(i) = effect.get("targetIndex").and_then(Value::as_i64) {
            match out.iter_mut().find(|x| x.0 == i) {
                Some(slot) => slot.1 = sign,
                None => out.push((i, sign)),
            }
        }
    };
    match effect.get("op").and_then(Value::as_str) {
        Some("modifyMight") => mark(if is_pump(effect) { 1 } else { -1 }),
        Some("grantKeywordFor" | "buff" | "ready" | "heal") => mark(1),
        Some("dealDamage" | "kill" | "stun" | "exhaust" | "banish") => mark(-1),
        _ => {}
    }
    if let Some(steps) = effect.get("steps").and_then(Value::as_array) {
        for step in steps {
            target_signs(Some(step), out);
        }
    }
    target_signs(effect.get("then"), out);
    target_signs(effect.get("else"), out);
}

/// `effect.double === true || (effect.amount ?? 0) > 0`.
fn is_pump(effect: &Value) -> bool {
    effect.get("double").and_then(Value::as_bool) == Some(true) || effect.get("amount").and_then(Value::as_f64).unwrap_or(0.0) > 0.0
}

/// `isOwnGoal`: whether a move's last action helps an enemy or harms a friendly unit.
pub fn is_own_goal(state: &GameState, me: PlayerId, mv: &Move) -> bool {
    let Some(action) = mv.actions.last() else { return false };
    let targets: &[Str] = match action {
        Action::Decide { targets, .. } | Action::PlaySpell { targets, .. } | Action::ActivateAbility { targets, .. } => targets.as_deref().unwrap_or(&[]),
        _ => &[],
    };
    if targets.is_empty() {
        return false;
    }
    let friendly_of = |id: &str| -> Option<bool> { state.permanents.get(id).map(|perm| controller_of(state, &perm.card_id) == me) };
    let (ability, mode): (Value, Option<i64>) = match action {
        Action::Decide { .. } => {
            // A trigger asking for its target (First Mate's "ready another unit"): the
            // answer names one unit for one target slot of the trigger on the chain.
            let Some(rb_data::PendingDecision { prompt: DecisionPrompt::ChooseTargets { chain_index, index, .. }, .. }) = &state.pending else { return false };
            let effect = match state.chain.get(*chain_index as usize) {
                Some(ChainItem::Trigger { ability, .. }) => serde_json::to_value(ability).ok(),
                _ => None,
            };
            let mut signs = Vec::new();
            target_signs(effect.as_ref().and_then(|a| a.get("effect")), &mut signs);
            let Some(sign) = signs.iter().find(|x| x.0 == *index).map(|x| x.1) else { return false };
            let Some(friendly) = friendly_of(&targets[0]) else { return false };
            return (sign > 0 && !friendly) || (sign < 0 && friendly);
        }
        Action::PlaySpell { card_id, modes, .. } => {
            let ability = state.cards.get(card_id).and_then(|c| c.abilities.first()).and_then(|a| serde_json::to_value(a).ok());
            (ability.unwrap_or(Value::Null), modes.as_ref().and_then(|m| m.first().copied()))
        }
        Action::ActivateAbility { source_id, ability_index, mode, .. } => {
            let ability = state.cards.get(source_id).and_then(|c| c.abilities.get(*ability_index as usize)).and_then(|a| serde_json::to_value(a).ok());
            (ability.unwrap_or(Value::Null), *mode)
        }
        _ => return false,
    };
    // `(mode !== undefined ? ability?.modes?.[mode]?.effect : undefined) ?? ability?.effect`
    let by_mode = mode.and_then(|m| ability.get("modes")?.as_array()?.get(usize::try_from(m).ok()?)?.get("effect"));
    let effect = by_mode.or_else(|| ability.get("effect"));
    let mut signs = Vec::new();
    target_signs(effect, &mut signs);
    for (i, sign) in &signs {
        let target = usize::try_from(*i).ok().and_then(|i| targets.get(i));
        let Some(friendly) = target.and_then(|t| friendly_of(t)) else { continue };
        if (*sign > 0 && !friendly) || (*sign < 0 && friendly) {
            return true;
        }
    }
    is_dead_buff(state, me, effect, targets)
}

/// `isDeadBuff`: a buff that lasts only this turn, on a friendly unit that can't fight
/// this turn. Only effects that are nothing but the buff count.
fn is_dead_buff(state: &GameState, me: PlayerId, effect: Option<&Value>, targets: &[Str]) -> bool {
    let Some(effect) = effect else { return false };
    let Some(index) = effect.get("targetIndex").and_then(Value::as_i64) else { return false };
    let op = effect.get("op").and_then(Value::as_str);
    let pump = op == Some("modifyMight") && is_pump(effect);
    if !pump && op != Some("grantKeywordFor") {
        return false;
    }
    match effect.get("duration").and_then(Value::as_str) {
        None | Some("permanent") => return false,
        Some(_) => {}
    }
    let target = usize::try_from(index).ok().and_then(|i| targets.get(i));
    let Some(perm) = target.and_then(|t| state.permanents.get(t)) else { return false };
    if controller_of(state, &perm.card_id) != me {
        return false;
    }
    let can_act = state.turn.player == me && !perm.exhausted && perm.stunned.is_none();
    // R807: Assault adds Might only while attacking: on a defender, or a unit that
    // can't attack this turn, it does nothing even with a fight on.
    if effect.get("keyword").and_then(Value::as_str) == Some("assault") {
        let attacking = perm.designation == Some(Designation::Attacker);
        return !attacking && !can_act;
    }
    // A fight is on, or about to be, where it stands.
    if let Location::Battlefield { id } = &perm.location {
        let fight_here = state.showdown.as_ref().is_some_and(|s| s.battlefield_id == *id);
        if fight_here || state.battlefields.get(id).is_some_and(|b| b.contested_by.is_some()) {
            return false;
        }
    }
    // On my own turn a ready unit can still move into a fight.
    if can_act {
        return false;
    }
    // A response to an enemy spell or ability.
    let enemy_on_chain = state.chain.iter().any(|item| match item {
        ChainItem::Spell { controller, .. } | ChainItem::Trigger { controller, .. } | ChainItem::Ability { controller, .. } => *controller != me,
    });
    if enemy_on_chain {
        return false;
    }
    // A card in hand can still turn the Might into something.
    let hand = state.players.get(player_key(&me)).map(|p| p.hand.as_slice()).unwrap_or(&[]);
    if hand.iter().any(|id| state.cards.get(id).is_some_and(|c| uses_might(c))) {
        return false;
    }
    true
}

/// `usesMight`: whether a card has an effect that reads a unit's Might.
fn uses_might(card: &CardInstance) -> bool {
    let text = serde_json::to_string(&card.abilities).unwrap_or_default();
    text.contains("\"op\":\"mutualDamage\"") || text.contains("\"op\":\"swapMight\"")
}

fn cache() -> &'static Mutex<HashMap<String, Option<Arc<PolicyModel>>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<Arc<PolicyModel>>>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// `loadPolicy(path)`, uncached.
pub fn read_policy(path: impl AsRef<Path>) -> Result<Option<PolicyModel>, String> {
    let path = path.as_ref();
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let raw: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
    if raw.get("kind").and_then(Value::as_str) == Some("entity-policy") {
        let net = EntityNet::from_json(&raw).map_err(|e| format!("{}: {e}", path.display()))?;
        return Ok(Some(PolicyModel { mlp: None, features: FEATURE_NAMES.iter().map(|n| (*n).to_owned()).collect(), entity: Some(Arc::new(net)) }));
    }
    let list = raw.get("features").map(strings).unwrap_or_default();
    let mut mlp = Mlp::from_json(raw.get("mlp").ok_or("a policy file has no network")?).ok_or("a policy's network does not parse")?;
    // A policy trained on an older feature list is widened to read today's rows: its
    // known columns keep their weights, new ones start at zero.
    if list != FEATURE_NAMES {
        if !list.iter().all(|n| FEATURE_NAMES.contains(&n.as_str())) {
            return Ok(None);
        }
        let wide: Vec<String> = FEATURE_NAMES.iter().map(|n| (*n).to_owned()).collect();
        mlp = mlp.widen_inputs(&row_names(&list), &row_names(&wide));
    }
    Ok(Some(PolicyModel { mlp: Some(Arc::new(mlp)), features: FEATURE_NAMES.iter().map(|n| (*n).to_owned()).collect(), entity: None }))
}

/// `loadPolicy(path)`, through a per-process cache.
pub fn load_policy(path: &str) -> Result<Option<Arc<PolicyModel>>, String> {
    if let Some(model) = cache().lock().unwrap().get(path) {
        return Ok(model.clone());
    }
    let model = read_policy(path)?.map(Arc::new);
    cache().lock().unwrap().insert(path.to_owned(), model.clone());
    Ok(model)
}

/// `clearPolicyCache`.
pub fn clear_policy_cache() {
    cache().lock().unwrap().clear();
}

/// What `priors` gives back.
#[derive(Debug, Clone)]
pub struct Priors {
    pub p: Vec<f64>,
    pub rows: Vec<Vec<f64>>,
}

/// One logit per move from the entity policy network, given the rows.
pub fn entity_logits(net: &EntityNet, state: &GameState, me: PlayerId, rows: &[Vec<f64>], moves: &[Move]) -> Vec<f64> {
    let tags: Vec<MoveTag> = moves.iter().map(|m| move_tag(state, m.actions.last().expect("a move has an action"))).collect();
    entity_policy_logits(net, &entities(state, me), rows, &tags)
}

/// Flagged moves keep a fraction of their share, and what they give up goes to the rest.
fn damp(state: &GameState, me: PlayerId, moves: &[Move], p: Vec<f64>, own_goal: f64) -> Vec<f64> {
    if own_goal >= 1.0 {
        return p;
    }
    let flagged: Vec<bool> = moves.iter().map(|m| is_own_goal(state, me, m)).collect();
    let mut kept = 0.0;
    for (i, &x) in p.iter().enumerate() {
        kept += if flagged[i] { 0.0 } else { x };
    }
    if kept <= 0.0 {
        return p;
    }
    let mut given = 0.0;
    for (i, &x) in p.iter().enumerate() {
        given += if flagged[i] { x * (1.0 - own_goal) } else { 0.0 };
    }
    p.iter().enumerate().map(|(i, &x)| if flagged[i] { x * own_goal } else { x * (1.0 + given / kept) }).collect()
}

/// `priors`: the policy's softmax if there is one, otherwise a softmax of the value
/// model's view of each move (what greedy would think).
pub fn priors(state: &GameState, me: PlayerId, moves: &[Move], policy: Option<&PolicyModel>, value_model: &ValueModel, own_goal: f64) -> Priors {
    let rows = move_rows(state, me, moves);
    let p = match policy {
        Some(PolicyModel { entity: Some(net), .. }) => damp(state, me, moves, softmax(&entity_logits(net, state, me, &rows, moves)), own_goal),
        Some(PolicyModel { mlp: Some(mlp), .. }) => {
            let logits: Vec<f64> = rows.iter().map(|r| mlp.logit(r)).collect();
            damp(state, me, moves, softmax(&logits), own_goal)
        }
        _ => {
            let vs: Vec<f64> = moves.iter().map(|m| value(value_model, &settle(&m.next_state(state)), me) / 0.05).collect();
            softmax(&vs)
        }
    };
    Priors { p, rows }
}

/// `p.indexOf(Math.max(...p))`: the first of the highest. A list holding NaN has no
/// such index, and `moves[-1] ?? moves[0]` then takes the first.
pub fn best_of(p: &[f64]) -> usize {
    let mx = jsmath::max_of(p);
    p.iter().position(|&x| x == mx).unwrap_or(0)
}
