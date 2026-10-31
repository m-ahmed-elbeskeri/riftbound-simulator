//! Whole games the TypeScript recorded (`port/traces`, `port/REFEREE.md`
//! section 4), reproduced from seed and decks with no TypeScript: the same deal,
//! the same legal-move list at every decision, the same agent draws, the same
//! actions, the same state hash after each action, the same end.
//!
//! Every seat's pick comes from its agent and must equal the recorded pick: a
//! random seat's from the agent stream, a greedy seat's from `models/value.json`.

mod common;

use std::path::PathBuf;
use std::sync::Arc;

use common::{check_lm, debug_limit, player, port_data};
use rb_core::canon;
use rb_data::{Action, ActionResult, GameState};
use rb_diff::summary::state_hash;
use rb_engine::actions::apply_action;
use rb_sim::value::read_model;
use rb_sim::{deal, decision_at, on_big_stack, Agent, DeckSpec, Game, GreedyAgent, Pool, RandomAgent};
use serde_json::Value;

#[derive(Default, Debug)]
struct Counts {
    games: usize,
    start_hashes: usize,
    lm_checks: usize,
    decisions: usize,
    agent_picks: usize,
    state_hashes: usize,
}

fn hash(state: &GameState) -> String {
    state_hash(state).expect("nothing is unported")
}

fn replay(path: &PathBuf, counts: &mut Counts, step_limit: Option<usize>) -> Result<(), String> {
    let text = std::fs::read_to_string(path).unwrap();
    let name = path.file_name().unwrap().to_string_lossy().into_owned();
    let lines: Vec<Value> = text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect();
    let pool = Pool::standard();
    let header = lines.iter().find(|l| l["type"] == "header").expect("a header");
    let seed = header["seed"].as_i64().unwrap();
    let a: DeckSpec = serde_json::from_value(header["decks"][0].clone()).unwrap();
    let b: DeckSpec = serde_json::from_value(header["decks"][1].clone()).unwrap();
    let picks = [header["picks"][0].as_str(), header["picks"][1].as_str()];
    let agents = [header["agents"][0].as_str().unwrap(), header["agents"][1].as_str().unwrap()];
    let start = lines.iter().find(|l| l["type"] == "start").expect("a start line");

    let mut state = deal(pool, &a, &b, seed, picks).map_err(|e| format!("{name}: {e}"))?;
    if hash(&state) != start["h"].as_str().unwrap() {
        return Err(format!("{name}: start hash {} expected {}", hash(&state), start["h"]));
    }
    counts.start_hashes += 1;
    let mut decision = decision_at(&state);
    let mut r = Game::agent_rng(seed);
    let mut agent = RandomAgent;
    let mut greedy = GreedyAgent::new(Arc::new(read_model(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../models/value.json")).unwrap()), 0.0, "greedy");
    if decision.as_ref().map(|d| d.actor) != player(&start["actor"]) {
        return Err(format!("{name}: first actor"));
    }
    check_lm(&decision.as_ref().unwrap().moves, &start["lm"], &format!("{name} start"))?;
    counts.lm_checks += 1;

    let mut last_step = -1;
    for line in lines.iter().filter(|l| l["type"] == "step") {
        let i = line["i"].as_i64().unwrap();
        if step_limit.is_some_and(|limit| i as usize >= limit) {
            counts.games += 1;
            return Ok(());
        }
        let at = format!("{name} step {i}");
        let current = decision.take().ok_or_else(|| format!("{at}: no decision"))?;
        if Some(current.actor) != player(&line["actor"]) {
            return Err(format!("{at}: actor {:?}, expected {}", current.actor, line["actor"]));
        }
        let pick = line["pick"].as_u64().unwrap() as usize;
        let seat = usize::from(current.actor != rb_data::PlayerId::P1);
        let chosen = if agents[seat] == "random" { agent.choose(&state, current.actor, &current.moves, &mut r) } else { greedy.choose(&state, current.actor, &current.moves, &mut r) };
        if chosen != pick {
            return Err(format!("{at}: the {} agent picks {chosen}, the trace {pick}", agents[seat]));
        }
        counts.agent_picks += 1;
        let chosen = current.moves.get(pick).ok_or_else(|| format!("{at}: no move {pick}"))?;
        let want_actions: Vec<Action> = serde_json::from_value(line["actions"].clone()).unwrap();
        if canon(&chosen.actions) != canon(&want_actions) {
            return Err(format!("{at}: actions {}, expected {}", canon(&chosen.actions), canon(&want_actions)));
        }
        if chosen.kind.as_str() != line["kind"].as_str().unwrap() {
            return Err(format!("{at}: kind {}, expected {}", chosen.kind.as_str(), line["kind"]));
        }
        let label = chosen.label(&state);
        if label != line["label"].as_str().unwrap() {
            return Err(format!("{at}: label {label:?}, expected {}", line["label"]));
        }
        let hashes = line["h"].as_array().unwrap();
        let via_move = chosen.resolve(&state).state;
        let mut lazy = chosen.clone();
        lazy.drop_result();
        let via_lazy = lazy.resolve(&state).state;
        for (k, action) in want_actions.iter().enumerate() {
            match apply_action(&state, action) {
                ActionResult::Ok(ok) => state = ok.state,
                ActionResult::Rejected(rejected) => return Err(format!("{at}: action {k} refused: {:?}", rejected.reason)),
            }
            let got = hash(&state);
            if got != hashes[k].as_str().unwrap() {
                return Err(format!("{at}: action {k} hash {got}, expected {}", hashes[k]));
            }
            counts.state_hashes += 1;
        }
        if hash(&via_move) != hash(&state) || hash(&via_lazy) != hash(&state) {
            return Err(format!("{at}: Move::resolve differs from applying the actions one by one"));
        }
        decision = decision_at(&state);
        if decision.as_ref().map(|d| d.actor) != player(&line["next"]) {
            return Err(format!("{at}: next actor {:?}, expected {}", decision.as_ref().map(|d| d.actor), line["next"]));
        }
        let moves: &[rb_sim::Move] = decision.as_ref().map_or(&[], |d| d.moves.as_slice());
        check_lm(moves, &line["lm"], &at)?;
        counts.lm_checks += 1;
        counts.decisions += 1;
        last_step = i;
    }
    let end = lines.iter().find(|l| l["type"] == "end").expect("an end line");
    if end["steps"].as_i64().unwrap() != last_step + 1 {
        return Err(format!("{name}: {} steps recorded, {} played", end["steps"], last_step + 1));
    }
    if hash(&state) != end["h"].as_str().unwrap() {
        return Err(format!("{name}: end hash {} expected {}", hash(&state), end["h"]));
    }
    counts.games += 1;
    Ok(())
}

#[test]
fn traces_reproduce() {
    let Some(dir) = port_data("traces") else {
        eprintln!("port/traces has no traces: record them (port/REFEREE.md) to run this test");
        return;
    };
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
    files.sort();
    let limit = debug_limit(2);
    if limit.is_some() {
        println!("debug build: 2 traces, 40 steps each (RB_SIM_ALL=1 or an optimized profile runs all)");
        files.truncate(2);
    }
    let counts = on_big_stack(move || {
        rb_diff::quiet_panics();
        let mut counts = Counts::default();
        for path in &files {
            if let Err(e) = replay(path, &mut counts, limit.map(|_| 40)) {
                panic!("{e}");
            }
        }
        counts
    });
    println!("traces: {counts:?}");
    assert!(counts.games > 0);
}
