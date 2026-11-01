//! The expert games of `models/expert/sources.json` as observations (plan/PLAN.md B4).
//! `expertDecisions` in `sim/expert.ts`, on the Rust engine: replay a logged game action
//! by action from its seed and decks, and write down the human seat's real decisions, by
//! the same rule. `expertDecisions` keeps everything before the point a replay is rejected.
//! This keeps less: a rules or card change can alter a game long before an action is refused,
//! so it stops at the first bot move whose number of options differs from the log's, the last
//! point the position can be shown to be the one the player saw. A bot's count is its
//! `legalMoves`; a person's also had each rune to tap by hand, so it says nothing here.

use std::path::Path;

use rb_data::{Action, GameState, PlayerId};
use rb_engine::actions::apply_action;
use rb_engine::deck::start_game;
use serde_json::{json, Value};

use crate::bc_log::{Columns, GameLog, ShardWriter};
use crate::deck::DeckSpec;
use crate::moves::legal_moves;
use crate::obs::{encode_with, ObsCards, ObsMemory, OwnedObs};
use crate::pool::Pool;
use crate::setup::duel_setup;

/// What one game gave.
#[derive(Debug, Clone, Default)]
pub struct ExpertResult {
    pub seed: i64,
    pub moves: usize,
    /// Real decisions kept.
    pub decisions: usize,
    /// Real decisions before a rejection, what `expertDecisions` would keep.
    pub before_rejection: usize,
    /// The first bot move whose option count is not the log's.
    pub differs_at: Option<usize>,
    /// Human moves that match no bot-visible move.
    pub unmatched: usize,
    /// The move a replay stopped at, and why.
    pub diverged: Option<(usize, String)>,
    /// Why it never started.
    pub failed: Option<String>,
}

/// `key` in `sim/expert.ts`: the action, with `alsoMove` in a fixed order.
fn action_key(action: &Value) -> Value {
    let mut out = action.clone();
    if let Some(list) = out.get_mut("alsoMove").and_then(Value::as_array_mut) {
        list.sort_by_key(Value::to_string);
    }
    out
}

fn is_rune_tap(state: &GameState, action: &Action) -> bool {
    match action {
        Action::ActivateAbility { source_id, .. } => state.runes.contains_key(source_id),
        _ => false,
    }
}

/// Replay one record. `skip` is the moves `excludeMoves` leaves out.
pub fn replay(pool: &Pool, record: &Value, skip: &[usize], columns: &mut Columns) -> ExpertResult {
    let cards = ObsCards::standard();
    let seed = record["seed"].as_i64().unwrap_or(0);
    let mut out = ExpertResult { seed, ..ExpertResult::default() };
    let agents = record["agents"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let Some(seat) = agents.iter().position(|a| a == "human") else {
        out.failed = Some("no human seat".to_owned());
        return out;
    };
    let human = if seat == 0 { PlayerId::P1 } else { PlayerId::P2 };
    let specs: Result<Vec<DeckSpec>, String> = record["decks"].as_array().map(Vec::as_slice).unwrap_or(&[]).iter().map(|d| DeckSpec::from_json(&d.to_string())).collect();
    let specs = match specs {
        Ok(list) if list.len() == 2 => list,
        Ok(_) => {
            out.failed = Some("not two decks".to_owned());
            return out;
        }
        Err(e) => {
            out.failed = Some(e);
            return out;
        }
    };
    let picks: Vec<Option<&str>> = (0..2).map(|i| record["battlefields"].get(i).and_then(Value::as_str)).collect();
    let mut setup = duel_setup(pool, &specs[0], &specs[1], seed, [picks[0], picks[1]]);
    setup.allow_banned = Some(rb_data::True);
    let mut state = match start_game(&setup) {
        rb_data::SetupResult::Ok(ok) => ok.state,
        rb_data::SetupResult::Rejected(r) => {
            out.failed = Some(format!("setup: {}", serde_json::to_string(&r.errors).expect("errors serialize")));
            return out;
        }
    };
    let mut memory = ObsMemory::new(cards, &state);
    let moves = record["moves"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let actions = record["actions"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    out.moves = moves.len();
    let mut cursor = 0usize;
    let mut obs = OwnedObs::default();
    for (i, m) in moves.iter().enumerate() {
        let n = m["n"].as_u64().unwrap_or(0) as usize;
        let group = &actions[cursor.min(actions.len())..(cursor + n).min(actions.len())];
        cursor += n;
        let parsed: Result<Vec<Action>, _> = group.iter().map(|a| serde_json::from_value::<Action>(a.clone())).collect();
        let parsed = match parsed {
            Ok(list) => list,
            Err(e) => {
                out.diverged = Some((i, format!("action no longer reads: {e}")));
                return out;
            }
        };
        let kind = m["kind"].as_str().unwrap_or("");
        let mover = if m["p"].as_u64() == Some(0) { PlayerId::P1 } else { PlayerId::P2 };
        if out.differs_at.is_none() && mover != human && m["options"].as_u64().is_some_and(|logged| logged as usize != legal_moves(&state, mover).len()) {
            out.differs_at = Some(i);
        }
        let real = m["p"].as_u64() == Some(seat as u64) && m["options"].as_u64().unwrap_or(0) > 1 && parsed.last().is_some_and(|last| !is_rune_tap(&state, last)) && kind != "pass" && kind != "focus";
        if real && !skip.contains(&i) {
            let legal = legal_moves(&state, human);
            let want = action_key(&serde_json::to_value(parsed.last().expect("real has a last action")).expect("an action serializes"));
            let found = legal.iter().position(|x| x.actions.last().is_some_and(|a| action_key(&serde_json::to_value(a).expect("an action serializes")) == want));
            match found {
                Some(j) if legal.len() > 1 => {
                    out.before_rejection += 1;
                    if out.differs_at.is_none() {
                        encode_with(cards, &state, human, &legal, &memory, None, true, &mut obs.view());
                        columns.push(&obs, i, human, legal.len(), j, j);
                        out.decisions += 1;
                    }
                }
                Some(_) => {}
                None => out.unmatched += 1,
            }
        }
        let prev = state.clone();
        let mut events = Vec::new();
        for action in &parsed {
            match apply_action(&state, action) {
                rb_data::ActionResult::Ok(ok) => {
                    state = ok.state;
                    events = ok.events;
                }
                rb_data::ActionResult::Rejected(r) => {
                    out.diverged = Some((i, format!("rejected: {}", serde_json::to_string(&r.reason).unwrap_or_default())));
                    return out;
                }
            }
        }
        memory.record(cards, &prev, &events, &state);
    }
    out
}

/// Every game the sources file lists that its log holds, into shards in `out_dir`.
/// Returns one line per game. Nothing is written for a game that kept no decisions.
pub fn write_expert(pool: &Pool, sources: &Path, out_dir: &Path, log_override: Option<&Path>) -> Result<Vec<ExpertResult>, String> {
    let read = |p: &Path| std::fs::read_to_string(p).map_err(|e| format!("{}: {e}", p.display()));
    let src: Value = serde_json::from_str(&read(sources)?).map_err(|e| e.to_string())?;
    let log_path = match log_override {
        Some(p) => p.to_owned(),
        None => Path::new(src["file"].as_str().ok_or("sources.json names no file")?).to_owned(),
    };
    let text = read(&log_path)?;
    let mut records = std::collections::HashMap::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let record: Value = serde_json::from_str(line).map_err(|e| e.to_string())?;
        records.insert(record["seed"].as_i64().ok_or("a game with no seed")?, record);
    }
    let meta = json!({"source": "expert", "spec": "human", "base_seed": 0, "noise": 0.0, "max_steps": 0, "after": true});
    let mut writer = ShardWriter::new(out_dir, meta)?;
    let mut results = Vec::new();
    for (index, game) in src["games"].as_array().ok_or("sources.json lists no games")?.iter().enumerate() {
        let seed = game["seed"].as_i64().ok_or("a listed game with no seed")?;
        let Some(record) = records.get(&seed) else {
            results.push(ExpertResult { seed, failed: Some("not in the log".to_owned()), ..ExpertResult::default() });
            continue;
        };
        let skip: Vec<usize> = src["excludeMoves"].as_array().map(Vec::as_slice).unwrap_or(&[]).iter().filter(|x| x["seed"].as_i64() == Some(seed)).filter_map(|x| x["move"].as_u64().map(|m| m as usize)).collect();
        let mut columns = Columns::new();
        let result = replay(pool, record, &skip, &mut columns);
        let winner = record["winner"].as_u64().map(|w| w as usize);
        columns.set_results(winner);
        if !columns.is_empty() {
            let decks = [0, 1].map(|i| record["decks"][i].to_string());
            let points = record["points"].as_array().map(|p| p.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
            writer.add(&GameLog { index, seed, decks, winner, reason: "winner".to_owned(), error: None, steps: result.moves, turn: record["turns"].as_i64().unwrap_or(0), points, ms: 0, note: game["note"].as_str().map(str::to_owned), columns });
        }
        results.push(result);
    }
    writer.flush()?;
    Ok(results)
}
