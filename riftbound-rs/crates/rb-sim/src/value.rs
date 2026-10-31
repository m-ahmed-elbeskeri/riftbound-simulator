//! `sim/value.ts`: P(win | position), from a linear model, a small network or an
//! entity network. Fitting stays in TypeScript and Python.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use rb_data::{GameState, PlayerId};
use rb_engine::scoring::victory_score;
use rb_engine::state::player_key;
use serde_json::Value;

use crate::entities::entities;
use crate::entitynet::{entity_value, EntityNet};
use crate::features::{features, Features, FEATURE_NAMES, N_FEATURES};
use crate::nn::{numbers, sigmoid, Mlp};

/// `ValueModel`. The networks are shared, so a copy with another `hold_check` is cheap.
#[derive(Debug, Clone)]
pub struct ValueModel {
    pub version: i64,
    pub weights: Vec<f64>,
    pub names: Vec<String>,
    /// When present, the network is the evaluator and `weights` are only a fallback.
    pub mlp: Option<Arc<Mlp>>,
    /// Where each of the network's inputs lives in the feature vector.
    mlp_inputs: Vec<Option<usize>>,
    /// When present, the entity network is the evaluator.
    pub entity: Option<Arc<EntityNet>>,
    /// `false` turns the hold-threat check in `value` off (agent spec `hold=0`).
    pub hold_check: bool,
}

const HAND_TUNED: [(&str, f64); 28] = [
    ("pointsMe", 5.0),
    ("pointsOpp", -5.0),
    ("toWinMe", 1.5),
    ("toWinOpp", -1.5),
    ("bfControlMe", 0.7),
    ("bfControlOpp", -0.7),
    ("unitsBfMe", 0.4),
    ("unitsBfOpp", -0.4),
    ("mightBfMe", 1.2),
    ("mightBfOpp", -1.2),
    ("mightBaseMe", 0.6),
    ("mightBaseOpp", -0.6),
    ("unitsBaseMe", 0.2),
    ("unitsBaseOpp", -0.2),
    ("gearMe", 0.2),
    ("gearOpp", -0.2),
    ("handMe", 0.5),
    ("handOpp", -0.5),
    ("runesMe", 1.2),
    ("runesOpp", -1.2),
    ("championInZoneMe", -0.1),
    ("championInZoneOpp", 0.1),
    ("facedownMe", 0.15),
    ("facedownOpp", -0.15),
    ("xpMe", 0.3),
    ("xpOpp", -0.3),
    ("deckMe", 0.1),
    ("deckOpp", -0.1),
];

fn hand_tuned_weight(name: &str) -> Option<f64> {
    HAND_TUNED.iter().find(|(n, _)| *n == name).map(|(_, w)| *w)
}

fn feature_list() -> Vec<String> {
    FEATURE_NAMES.iter().map(|n| (*n).to_owned()).collect()
}

/// `handTuned()`.
pub fn hand_tuned() -> ValueModel {
    ValueModel {
        version: 0,
        weights: FEATURE_NAMES.iter().map(|n| hand_tuned_weight(n).unwrap_or(0.0)).collect(),
        names: feature_list(),
        mlp: None,
        mlp_inputs: Vec::new(),
        entity: None,
        hold_check: true,
    }
}

pub const DEFAULT_MODEL_PATH: &str = "models/value.json";

pub(crate) fn strings(v: &Value) -> Vec<String> {
    v.as_array().map_or_else(Vec::new, |xs| xs.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect())
}

/// `loadModel(path)`, from the parsed file.
fn model_from_json(raw: &Value) -> Result<ValueModel, String> {
    // An entity network file: the network evaluates, hand-tuned weights stand behind it.
    if raw.get("kind").and_then(Value::as_str) == Some("entity-value") {
        let net = EntityNet::from_json(raw)?;
        return Ok(ValueModel { version: 1, entity: Some(Arc::new(net)), ..hand_tuned() });
    }
    let mut names = strings(raw.get("names").ok_or("a value model has no names")?);
    let mut weights = numbers(raw.get("weights").ok_or("a value model has no weights")?);
    // A model fitted against an older feature list is realigned by name, so adding
    // a feature doesn't silently scramble every weight after it.
    if names != FEATURE_NAMES {
        let by_name = |name: &str| names.iter().rposition(|n| n == name).map(|i| weights.get(i).copied().unwrap_or(0.0));
        weights = FEATURE_NAMES.iter().map(|n| by_name(n).or_else(|| hand_tuned_weight(n)).unwrap_or(0.0)).collect();
        names = feature_list();
    }
    let mut mlp = match raw.get("mlp").filter(|m| !m.is_null()) {
        Some(m) => Some(Mlp::from_json(m).ok_or("a value model's network does not parse")?),
        None => None,
    };
    let mut mlp_features: Option<Vec<String>> = raw.get("mlpFeatures").map(strings);
    // Likewise a network: widened to today's features, new inputs at zero weight.
    if let (Some(m), Some(list)) = (&mlp, &mlp_features) {
        if *list != FEATURE_NAMES && list.iter().all(|n| FEATURE_NAMES.contains(&n.as_str())) {
            let wide = feature_list();
            mlp = Some(m.widen_inputs(list, &wide));
            mlp_features = Some(wide);
        }
    }
    let inputs = mlp_features.unwrap_or_else(feature_list).iter().map(|n| FEATURE_NAMES.iter().position(|f| f == n)).collect();
    Ok(ValueModel {
        version: raw.get("version").and_then(Value::as_i64).unwrap_or(0),
        weights,
        names,
        mlp: mlp.map(Arc::new),
        mlp_inputs: inputs,
        entity: None,
        hold_check: raw.get("holdCheck").and_then(Value::as_bool) != Some(false),
    })
}

/// `loadModel(path)`, uncached: the hand-tuned model if there is no such file.
pub fn read_model(path: impl AsRef<Path>) -> Result<ValueModel, String> {
    let path = path.as_ref();
    if !path.exists() {
        return Ok(hand_tuned());
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let raw: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
    model_from_json(&raw).map_err(|e| format!("{}: {e}", path.display()))
}

fn cache() -> &'static Mutex<HashMap<String, Arc<ValueModel>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<ValueModel>>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// `loadModel(path)` through the per-process cache `makeAgent` keeps, so games on
/// several threads share one copy of the weights.
pub fn load_model(path: &str) -> Result<Arc<ValueModel>, String> {
    if let Some(model) = cache().lock().unwrap().get(path) {
        return Ok(model.clone());
    }
    let model = Arc::new(read_model(path)?);
    cache().lock().unwrap().insert(path.to_owned(), model.clone());
    Ok(model)
}

/// `clearModelCache`: a rewritten file is read again.
pub fn clear_model_cache() {
    cache().lock().unwrap().clear();
}

/// `predict(model, f)`.
pub fn predict(model: &ValueModel, f: &Features) -> f64 {
    if let Some(mlp) = &model.mlp {
        let x: Vec<f64> = model.mlp_inputs.iter().map(|m| m.map_or(0.0, |i| f[i])).collect();
        return mlp.predict(&x);
    }
    let mut z = 0.0;
    for i in 0..N_FEATURES {
        z += model.weights.get(i).copied().unwrap_or(0.0) * f[i];
    }
    sigmoid(z)
}

/// `holdThreat(state)`: the player who wins at the start of their next turn on holds
/// alone, if the board stays as it is (R470, R471.1.a.1).
pub fn hold_threat(state: &GameState) -> Option<PlayerId> {
    for &p in state.turn_order.iter() {
        if p == state.turn.player {
            continue;
        }
        let mut held = 0;
        for id in state.battlefield_order.iter() {
            if let Some(b) = state.battlefields.get(id) {
                if b.controller == Some(p) && b.contested_by.is_none() {
                    held += 1;
                }
            }
        }
        if held > 0 && state.players.get(player_key(&p)).map_or(0, |x| x.points) + held >= victory_score(state) {
            return Some(p);
        }
    }
    None
}

/// What a position is worth to a player who loses as their turn ends unless the board changes.
const UNDER_HOLD_THREAT: f64 = 0.04;

/// `value(model, state, me)`.
pub fn value(model: &ValueModel, state: &GameState, me: PlayerId) -> f64 {
    if let Some(winner) = state.winner {
        return if winner == me { 1.0 } else { 0.0 };
    }
    let v = match &model.entity {
        Some(net) => entity_value(net, &entities(state, me), &features(state, me)),
        None => predict(model, &features(state, me)),
    };
    // The networks rate "the opponent is on 7 and holds a battlefield" as a bad
    // position, not as a lost one. While the hold stands, the position is worth what
    // ending the turn is worth. `Math.min`: NaN stays NaN, as `f64::min` would not.
    if model.hold_check && state.turn.player == me && hold_threat(state).is_some_and(|threat| threat != me) {
        return if v < UNDER_HOLD_THREAT || v.is_nan() { v } else { UNDER_HOLD_THREAT };
    }
    v
}
