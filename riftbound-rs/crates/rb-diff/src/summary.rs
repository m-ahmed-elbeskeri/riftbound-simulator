//! The canonical state summary and its hash: `engine/referee/summary.ts`, line
//! for line (`port/REFEREE.md` section 2). Two engines agree on a state when
//! these hashes agree.

use std::panic::{catch_unwind, AssertUnwindSafe};

use rb_core::{canon_value, fnv64, hash_value};
use rb_data::GameState;
use rb_engine::layers::{controller_of, keywords_of, might_of};
use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::panic_message;

pub const SUMMARY_FORMAT: &str = "rb-summary/1";
const DOMAINS: [&str; 6] = ["fury", "calm", "mind", "body", "chaos", "order"];

/// A layer read the Rust engine has not ported yet: the summary cannot be
/// taken, so the step is unported rather than wrong.
#[derive(Debug, Clone)]
pub struct Unported(pub String);

/// True for the panic `todo!()` raises in an unported stub.
pub fn is_unported(message: &str) -> bool {
    message.starts_with("not yet implemented")
}

/// Every Power count (an object whose keys are all domain names and whose
/// values are all numbers, at least one) as `[domain, amount]` pairs in key
/// order; everything else as it is.
pub fn with_ordered_power(value: Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.into_iter().map(with_ordered_power).collect()),
        Value::Object(map) => {
            if !map.is_empty() && map.keys().all(|k| DOMAINS.contains(&k.as_str())) && map.values().all(Value::is_number) {
                Value::Array(map.into_iter().map(|(k, v)| json!([k, v])).collect())
            } else {
                Value::Object(map.into_iter().map(|(k, v)| (k, with_ordered_power(v))).collect())
            }
        }
        other => other,
    }
}

fn to_value<T: Serialize + ?Sized>(x: &T) -> Value {
    serde_json::to_value(x).expect("engine values serialize")
}

/// `read()` in summary.ts: a layer read that throws shows as `{ error }`.
fn read<T: Serialize>(f: impl FnOnce() -> T) -> Result<Value, Unported> {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(v) => Ok(to_value(&v)),
        Err(payload) => {
            let message = panic_message(&payload);
            if is_unported(&message) {
                Err(Unported(message))
            } else {
                Ok(json!({ "error": message }))
            }
        }
    }
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(m) => m,
        other => panic!("expected an object, got {other}"),
    }
}

fn raw<T: Serialize>(x: &Option<T>) -> Value {
    x.as_ref().map_or(Value::Null, to_value)
}

pub fn summarize(state: &GameState) -> Result<Value, Unported> {
    let name_of = |id: &str| state.cards.get(id).map_or(Value::Null, |c| Value::String(c.name.to_string()));

    let players: Vec<Value> = state.players.values().map(to_value).collect();

    let battlefields: Vec<Value> = state
        .battlefields
        .iter()
        .map(|(id, bf)| {
            let mut m = object(to_value(bf));
            let listed = state.battlefield_order.iter().position(|x| x == id).map_or(-1, |i| i as i64);
            m.insert("derived".into(), json!({ "name": name_of(id), "listed": listed }));
            Value::Object(m)
        })
        .collect();

    let facedown: Vec<Value> = state
        .facedown
        .iter()
        .map(|(battlefield, card)| {
            let mut m = Map::new();
            m.insert("battlefield".into(), Value::String(battlefield.to_string()));
            m.extend(object(to_value(card)));
            Value::Object(m)
        })
        .collect();
    let facedown_extra = match &state.facedown_extra {
        None => Value::Null,
        Some(extra) => Value::Array(extra.iter().map(|(battlefield, cards)| json!({ "battlefield": battlefield, "cards": cards })).collect()),
    };

    let mut permanents = Vec::with_capacity(state.permanents.len());
    for (id, permanent) in &state.permanents {
        let card = state.cards.get(id);
        let keywords = read(|| {
            let mut k: Vec<String> = keywords_of(state, id).iter().map(|k| to_value(k).as_str().unwrap().to_owned()).collect();
            k.sort();
            k
        })?;
        let might = read(|| might_of(state, id))?;
        let controlled_by = read(|| controller_of(state, id))?;
        let buffs = i64::from(permanent.buffed.is_some()) + permanent.extra_buffs.unwrap_or(0);
        let mut m = object(to_value(permanent));
        m.insert(
            "derived".into(),
            json!({
                "name": card.map_or(Value::Null, |c| Value::String(c.name.to_string())),
                "type": card.map_or(Value::Null, |c| to_value(&c.r#type)),
                "mightPrinted": card.and_then(|c| c.might).map_or(Value::Null, Value::from),
                "might": might,
                "controlledBy": controlled_by,
                "keywords": keywords,
                "buffs": buffs,
            }),
        );
        permanents.push(Value::Object(m));
    }

    let runes: Vec<Value> = state.runes.values().map(to_value).collect();
    let cards: Vec<Value> = state
        .cards
        .iter()
        .map(|(id, card)| json!({ "id": id, "name": card.name, "type": card.r#type, "h": hash_value(&with_ordered_power(to_value(card))) }))
        .collect();

    let summary = json!({
        "format": SUMMARY_FORMAT,
        "turn": state.turn,
        "mode": state.mode,
        "turnOrder": state.turn_order,
        "winner": state.winner,
        "priority": state.priority,
        "priorityPasses": state.priority_passes,
        "victoryScoreBonus": raw(&state.victory_score_bonus),
        "extraTurns": raw(&state.extra_turns),
        "resumeAfterExtraTurns": raw(&state.resume_after_extra_turns),
        "players": players,
        "battlefieldOrder": state.battlefield_order,
        "battlefields": battlefields,
        "facedown": facedown,
        "facedownExtra": facedown_extra,
        "permanents": permanents,
        "runes": runes,
        "cards": cards,
        "chain": state.chain,
        "showdown": state.showdown,
        "pending": state.pending,
        "tasks": state.tasks,
        "modifiers": state.modifiers,
        "delayed": state.delayed,
        "damageReplacements": state.damage_replacements,
        "pendingDiscounts": state.pending_discounts,
        "revealed": state.revealed,
        "playedThisTurn": state.played_this_turn,
        "triggeredThisTurn": state.triggered_this_turn,
        "tokensCreated": state.tokens_created,
        "lastCombatExcess": raw(&state.last_combat_excess),
        "banishedWith": raw(&state.banished_with),
        "spellOwners": raw(&state.spell_owners),
        "mightSeen": raw(&state.might_seen),
        "reductionsSeen": raw(&state.reductions_seen),
        // Rust's GameState has no fields beyond the typed ones (unknown ones
        // are refused when a state is read), so nothing is ever "other".
        "other": {},
        "rng": null,
    });
    Ok(with_ordered_power(summary))
}

/// The 64-bit state hash: FNV-1a 64 of the summary's canonical JSON.
pub fn state_hash(state: &GameState) -> Result<String, Unported> {
    Ok(fnv64(&canon_value(&summarize(state)?)))
}
