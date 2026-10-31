//! The differential over fresh games: seeded random-agent games on random legal
//! decks for every Legend, played by Rust alone, against what TypeScript made of
//! the same seeds (`tests/fresh-games.jsonl`, written by
//! `npx tsx sim/cli/sim-diff.ts games`). Same decks, start hash, every decision
//! (pick, kind, label, state hashes, legal-move summary), end hash and winner.
//!
//! `RB_SIM_FRESH=<file or folder of .jsonl>` checks another run.

mod common;

use std::collections::HashSet;
use std::path::PathBuf;

use common::debug_limit;
use rb_core::{fnv64, hash_lines, mix, Rng};
use rb_data::{ActionResult, Action};
use rb_diff::legal::summarize_options;
use rb_diff::summary::state_hash;
use rb_engine::actions::apply_action;
use rb_engine::state::player_key;
use rb_sim::{on_big_stack, random_deck, Agent, DeckSpec, Game, Pool, RandomAgent};
use serde_json::Value;

/// Play the row's game and compare it with the row.
fn check_row(row: &Value) -> Result<usize, String> {
    let pool = Pool::standard();
    let seed = row["seed"].as_i64().unwrap();
    let at = format!("game {} (seed {seed})", row["g"]);
    let deck_for = |seat: usize| -> DeckSpec { random_deck(pool, &mut Rng::new(i64::from(mix(seed, &[seat as i64, 7]))), row["legends"][seat].as_str()) };
    let decks = [deck_for(0), deck_for(1)];
    for (seat, deck) in decks.iter().enumerate() {
        let got = fnv64(&serde_json::to_string(deck).unwrap());
        if got != row["decks"][seat].as_str().unwrap() {
            return Err(format!("{at}: deck {seat} differs: {}", serde_json::to_string(deck).unwrap()));
        }
    }
    let mut game = Game::deal(pool, &decks[0], &decks[1], seed, [None, None]).map_err(|e| format!("{at}: {e}"))?;
    let hash = |state: &rb_data::GameState| state_hash(state).expect("nothing is unported");
    if hash(&game.state) != row["start"].as_str().unwrap() {
        return Err(format!("{at}: start hash"));
    }
    let mut r = Game::agent_rng(seed);
    let mut agent = RandomAgent;
    let mut lines = Vec::new();
    while let Some(decision) = game.decision.clone() {
        let pick = agent.choose(&game.state, decision.actor, &decision.moves, &mut r);
        let chosen = &decision.moves[pick];
        // The recorder applies a move's actions one at a time and hashes after each.
        let mut hashes = Vec::with_capacity(chosen.actions.len());
        let mut state = game.state.clone();
        for action in &chosen.actions {
            match apply_action(&state, action) {
                ActionResult::Ok(ok) => state = ok.state,
                ActionResult::Rejected(rejected) => return Err(format!("{at}: step {}: refused: {:?}", game.steps, rejected.reason)),
            }
            hashes.push(hash(&state));
        }
        let (i, label, kind) = (game.steps, chosen.label(&game.state), chosen.kind.as_str());
        game.apply(pick);
        if hash(&game.state) != *hashes.last().unwrap() && game.end.as_ref().is_none_or(|e| e.error.is_none()) {
            return Err(format!("{at}: step {i}: Move::resolve differs from applying the actions one by one"));
        }
        let next = game.decision.as_ref().map_or("null", |d| player_key(&d.actor));
        let lists: Vec<&Vec<Action>> = game.decision.as_ref().map_or_else(Vec::new, |d| d.moves.iter().map(|m| &m.actions).collect());
        let (lm, _) = summarize_options(&lists);
        lines.push(format!("{i}|{}|{pick}|{kind}|{label}|{}|{next}|{}|{}|{}", player_key(&decision.actor), hashes.join(","), lm.n, lm.h, lm.o));
    }
    let end = game.end.as_ref().expect("the loop ended with the game");
    let winner = game.state.winner.map_or(Value::Null, |p| Value::String(player_key(&p).to_owned()));
    let checks = [
        ("steps", Value::from(game.steps), row["steps"].clone()),
        ("reason", Value::from(end.reason.as_str()), row["reason"].clone()),
        ("winner", winner, row["winner"].clone()),
        ("points", Value::from(game.points()), row["points"].clone()),
        ("turn", Value::from(game.state.turn.number), row["turn"].clone()),
        ("end hash", Value::from(hash(&game.state)), row["h"].clone()),
        ("error", end.error.clone().map_or(Value::Null, Value::from), row.get("error").cloned().unwrap_or(Value::Null)),
    ];
    for (what, got, want) in checks {
        if got != want {
            return Err(format!("{at}: {what}: {got}, expected {want}"));
        }
    }
    if hash_lines(&lines) != row["decisions"].as_str().unwrap() {
        return Err(format!("{at}: the decisions differ, though the end agrees: record the seed with trace-record.ts"));
    }
    Ok(game.steps)
}

fn rows() -> Vec<Value> {
    let text = match std::env::var_os("RB_SIM_FRESH") {
        None => include_str!("fresh-games.jsonl").to_owned(),
        Some(path) => {
            let path = PathBuf::from(path);
            if path.is_dir() {
                let mut files: Vec<PathBuf> = std::fs::read_dir(&path).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
                files.sort();
                files.iter().map(|f| std::fs::read_to_string(f).unwrap()).collect::<Vec<_>>().join("\n")
            } else {
                std::fs::read_to_string(path).unwrap()
            }
        }
    };
    text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[test]
fn fresh_games_agree_with_typescript() {
    let mut rows = rows();
    assert!(!rows.is_empty());
    if let Some(limit) = debug_limit(1) {
        println!("debug build: {limit} game (RB_SIM_ALL=1 or an optimized profile runs all {})", rows.len());
        rows.truncate(limit);
    }
    let total = rows.len();
    let (steps, legends) = on_big_stack(move || {
        rb_diff::quiet_panics();
        let mut steps = 0;
        let mut legends = HashSet::new();
        for row in &rows {
            legends.insert(row["legends"][0].as_str().unwrap().to_owned());
            legends.insert(row["legends"][1].as_str().unwrap().to_owned());
            steps += check_row(row).unwrap_or_else(|e| panic!("{e}"));
        }
        (steps, legends)
    });
    println!("fresh games: {total} agree, {steps} decisions, {} Legends", legends.len());
    if debug_limit(1).is_none() && std::env::var_os("RB_SIM_FRESH").is_none() {
        assert_eq!(legends.len(), Pool::standard().legends().len(), "every Legend appears");
        assert!(total >= 200);
    }
}
