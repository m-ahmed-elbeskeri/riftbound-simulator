//! The bots against TypeScript's own answers (`sim/cli/sim-diff.ts`, `port/SIM.md`):
//! `Math` to the last bit, every number of the model files, every input and output of
//! the networks at every decision of real games, and whole games where the agents
//! pick: same picks, same search results, same end.
//!
//! `RB_BOTS_CASES` and `RB_BOTS_GAMES` point at other recordings (a file or a folder of
//! `.jsonl`), `RB_BOTS_ONLY=<g,g,...>` plays only those games, and `RB_BOTS_DUMP=<dir>`
//! writes the text behind each game's hash, the same as `sim-diff.ts --dump`, to diff.

mod common;

use std::path::{Path, PathBuf};
use std::sync::Once;

use common::debug_limit;
use rb_core::{fnv64, hash_lines, mix, Rng};
use rb_data::{GameState, PlayerId};
use rb_diff::summary::state_hash;
use rb_engine::state::player_key;
use rb_sim::agents::{make_agent, Agent};
use rb_sim::entities::{entities, move_tag};
use rb_sim::features::features;
use rb_sim::jsmath;
use rb_sim::policy::{entity_logits, is_own_goal, load_policy, move_rows, priors, read_policy, OWN_GOAL_PRIOR};
use rb_sim::settle::settle;
use rb_sim::value::{hold_threat, load_model, read_model, value};
use rb_sim::{decision_at, on_big_stack, random_deck, DeckSpec, Move, Pool};
use serde_json::Value;

/// The working directory the TypeScript ran in: agent specs name models relative to it.
fn at_root() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        std::env::set_current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")).unwrap();
    });
}

fn hex64(x: f64) -> String {
    format!("{:016x}", x.to_bits())
}

fn hexes(xs: &[f64]) -> String {
    let mut out = String::with_capacity(xs.len() * 16);
    for x in xs {
        out.push_str(&hex64(*x));
    }
    out
}

fn from_hex(text: &str) -> f64 {
    f64::from_bits(u64::from_str_radix(text, 16).unwrap())
}

/// `Math.exp`, `log`, `tanh`, `expm1`, `sqrt` on the inputs `sim-diff.ts math` drew.
#[test]
fn math_agrees_with_v8() {
    const SEED: i64 = 100_000;
    let fns: [fn(f64) -> f64; 5] = [jsmath::exp, jsmath::log, jsmath::tanh, jsmath::expm1, f64::sqrt];
    let names = ["exp", "log", "tanh", "expm1", "sqrt"];
    let (mut specials, mut ranges, mut values) = (0, 0, 0u64);
    for line in include_str!("bots-math.jsonl").lines().filter(|l| !l.trim().is_empty()) {
        let row: Value = serde_json::from_str(line).unwrap();
        let name = row["fn"].as_str().unwrap();
        if name == "pow2" {
            assert_eq!(row["differ"], 0, "x ** 2 differs from x * x in this Node, and entitynet.rs writes x * x");
            continue;
        }
        let f = names.iter().position(|n| *n == name).unwrap();
        let fun = fns[f];
        if row["kind"] == "special" {
            let inputs = row["inputs"].as_array().unwrap();
            let outputs = row["outputs"].as_array().unwrap();
            for (x, y) in inputs.iter().zip(outputs) {
                let x = from_hex(x.as_str().unwrap());
                let want = from_hex(y.as_str().unwrap());
                let got = fun(x);
                assert!(got.to_bits() == want.to_bits() || (got.is_nan() && want.is_nan()), "{name}({x:e}): {got:e}, expected {want:e}");
            }
            specials += 1;
            continue;
        }
        let (i, scale, n) = (row["i"].as_i64().unwrap(), row["scale"].as_f64().unwrap(), row["n"].as_u64().unwrap());
        let mut r = Rng::new(i64::from(mix(SEED, &[f as i64, i])));
        let mut text = String::with_capacity(n as usize * 16);
        for _ in 0..n {
            let x = (r.next_f64() * 2.0 - 1.0) * scale;
            text.push_str(&hex64(fun(if name == "log" || name == "sqrt" { x.abs() } else { x })));
        }
        assert_eq!(fnv64(&text), row["h"].as_str().unwrap(), "{name} over +-{scale}");
        ranges += 1;
        values += n;
    }
    println!("Math: {specials} special lists, {ranges} ranges, {values} values agree");
}

fn numbers_of(x: &Value, out: &mut String) {
    match x {
        Value::Number(n) => out.push_str(&hex64(n.as_f64().unwrap())),
        Value::Array(items) => items.iter().for_each(|v| numbers_of(v, out)),
        Value::Object(map) => map.values().for_each(|v| numbers_of(v, out)),
        _ => {}
    }
}

/// Every number in the model files, to the last bit, and they load.
#[test]
fn models_load_exactly() {
    at_root();
    for line in include_str!("bots-models.jsonl").lines().filter(|l| !l.trim().is_empty()) {
        let row: Value = serde_json::from_str(line).unwrap();
        let path = row["path"].as_str().unwrap();
        let text = std::fs::read_to_string(path).unwrap();
        let parsed: Value = serde_json::from_str(&text).unwrap();
        let mut out = String::new();
        numbers_of(&parsed, &mut out);
        assert_eq!(out.len() as u64 / 16, row["numbers"].as_u64().unwrap(), "{path}");
        assert_eq!(fnv64(&out), row["h"].as_str().unwrap(), "{path}");
        if path.contains("policy") {
            assert!(read_policy(path).unwrap().is_some(), "{path}");
        } else {
            read_model(path).unwrap();
        }
    }
}

fn recording(var: &str, built_in: &str) -> Vec<Value> {
    let text = match std::env::var_os(var) {
        None => built_in.to_owned(),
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
    let only: Option<Vec<i64>> = std::env::var("RB_BOTS_ONLY").ok().map(|s| s.split(',').filter_map(|x| x.parse().ok()).collect());
    let mut rows: Vec<Value> = text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect();
    if let Some(only) = only {
        rows.retain(|r| only.contains(&r["g"].as_i64().unwrap()));
    }
    rows
}

/// `deckFor(ref, seed, seat)`.
fn deck_for(pool: &Pool, reference: &str, seed: i64, seat: usize) -> DeckSpec {
    if let Some(legend) = reference.strip_prefix("random:") {
        return random_deck(pool, &mut Rng::new(i64::from(mix(seed, &[seat as i64, 7]))), Some(legend));
    }
    pool.proper_deck(reference).unwrap().clone()
}

fn decks_of(pool: &Pool, row: &Value, seed: i64, at: &str) -> Result<[DeckSpec; 2], String> {
    let decks = [deck_for(pool, row["refs"][0].as_str().unwrap(), seed, 0), deck_for(pool, row["refs"][1].as_str().unwrap(), seed, 1)];
    for (seat, deck) in decks.iter().enumerate() {
        let got = fnv64(&serde_json::to_string(deck).unwrap());
        if got != row["decks"][seat].as_str().unwrap() {
            return Err(format!("{at}: deck {seat} differs: {}", serde_json::to_string(deck).unwrap()));
        }
    }
    Ok(decks)
}

fn hash(state: &GameState) -> String {
    state_hash(state).expect("nothing is unported")
}

fn who(p: Option<PlayerId>) -> Value {
    p.map_or(Value::Null, |p| Value::String(player_key(&p).to_owned()))
}

/// `decisionText` in `sim-diff.ts`: everything the bots read at one decision.
fn decision_text(state: &GameState, actor: PlayerId, moves: &[Move]) -> String {
    let bench = load_model("models/benchmark-v9/best-value.json").unwrap();
    let linear = load_model("models/value.json").unwrap();
    let policy = load_policy("models/benchmark-v9/best-policy.json").unwrap().unwrap();
    let mut lines: Vec<String> = Vec::new();
    for p in [PlayerId::P1, PlayerId::P2] {
        let key = player_key(&p);
        lines.push(format!("F {key} {}", hexes(&features(state, p))));
        let e = entities(state, p);
        let names: Vec<&str> = e.names.iter().map(|n| n.as_str()).collect();
        let feats: String = e.feats.iter().map(|x| format!("{:08x}", x.to_bits())).collect();
        lines.push(format!("E {key} {} {feats}", names.join(",")));
        lines.push(format!("V {key} {} {}", hex64(value(&bench, state, p)), hex64(value(&linear, state, p))));
    }
    lines.push(format!("T {}", hold_threat(state).map_or("null", |p| player_key(&p))));
    let kinds: Vec<&str> = moves.iter().map(|m| m.kind.as_str()).collect();
    lines.push(format!("K {}", kinds.join(",")));
    let tags: Vec<String> = moves
        .iter()
        .map(|m| {
            let t = move_tag(state, m.actions.last().unwrap());
            let targets: Vec<&str> = t.targets.iter().map(|n| n.as_str()).collect();
            format!("{}/{}/{}", t.source, targets.join("+"), t.dest)
        })
        .collect();
    lines.push(format!("M {}", tags.join(";")));
    let flags: String = moves.iter().map(|m| if is_own_goal(state, actor, m) { '1' } else { '0' }).collect();
    lines.push(format!("O {flags}"));
    let rows = move_rows(state, actor, moves);
    let row_text: Vec<String> = rows.iter().map(|r| hexes(r)).collect();
    lines.push(format!("R {}", row_text.join(" ")));
    let net = policy.entity.as_ref().unwrap();
    lines.push(format!("L {}", hexes(&entity_logits(net, state, actor, &rows, moves))));
    lines.push(format!("P {}", hexes(&priors(state, actor, moves, Some(&policy), &bench, OWN_GOAL_PRIOR).p)));
    lines.push(format!("N {}", hexes(&priors(state, actor, moves, None, &bench, OWN_GOAL_PRIOR).p)));
    let scores = |model: &rb_sim::value::ValueModel| -> Vec<f64> { moves.iter().map(|m| value(model, &settle(&m.next_state(state)), actor)).collect() };
    lines.push(format!("G {}", hexes(&scores(&bench))));
    lines.push(format!("H {}", hexes(&scores(&linear))));
    lines.join("\n")
}

fn dump(name: &str, lines: &[String]) {
    if let Some(dir) = std::env::var_os("RB_BOTS_DUMP") {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(PathBuf::from(dir).join(name), format!("{}\n", lines.join("\n"))).unwrap();
    }
}

fn check_case(row: &Value, limit: Option<usize>) -> Result<usize, String> {
    let pool = Pool::standard();
    let g = row["g"].as_i64().unwrap();
    let seed = row["seed"].as_i64().unwrap();
    let at = format!("case {g} (seed {seed})");
    let decks = decks_of(pool, row, seed, &at)?;
    let linear = load_model("models/value.json").unwrap();
    let mut agents: Vec<Box<dyn Agent + Send>> = row["agents"].as_array().unwrap().iter().map(|s| make_agent(s.as_str().unwrap(), Some(linear.clone())).unwrap()).collect();
    let mut state = rb_sim::deal(pool, &decks[0], &decks[1], seed, [None, None]).map_err(|e| format!("{at}: {e}"))?;
    let mut r = rb_sim::Game::agent_rng(seed);
    let (mut hashes, mut texts) = (Vec::new(), Vec::new());
    let mut reason = "maxSteps";
    let mut step = 0;
    while step < 4000 {
        if state.winner.is_some() {
            reason = "winner";
            break;
        }
        let decision = decision_at(&state);
        let Some(decision) = decision.filter(|d| !d.moves.is_empty()) else {
            reason = "noMoves";
            break;
        };
        let (actor, moves) = (decision.actor, &decision.moves);
        let chosen = agents[usize::from(actor != PlayerId::P1)].choose(&state, actor, moves, &mut r);
        let pick = if chosen < moves.len() { chosen } else { 0 };
        let next = moves[pick].next_state(&state);
        let text = format!("{step} {} {pick} {}\n{}\nS {}", player_key(&actor), moves.len(), decision_text(&state, actor, moves), hash(&next));
        hashes.push(fnv64(&text));
        if std::env::var_os("RB_BOTS_DUMP").is_some() {
            texts.push(text);
        }
        state = next;
        step += 1;
        if limit == Some(step) {
            if hash_lines(&hashes) != row["first10"].as_str().unwrap() {
                return Err(format!("{at}: the first {step} decisions differ"));
            }
            return Ok(step);
        }
    }
    dump(&format!("case-{g}.txt"), &texts);
    let checks = [
        ("steps", Value::from(step), row["steps"].clone()),
        ("reason", Value::from(reason), row["reason"].clone()),
        ("winner", who(state.winner), row["winner"].clone()),
        ("turn", Value::from(state.turn.number), row["turn"].clone()),
        ("end hash", Value::from(hash(&state)), row["h"].clone()),
    ];
    for (what, got, want) in checks {
        if got != want {
            return Err(format!("{at}: {what}: {got}, expected {want}"));
        }
    }
    if hash_lines(&hashes) != row["decisions"].as_str().unwrap() {
        return Err(format!("{at}: a decision differs, though the end agrees: RB_BOTS_DUMP and sim-diff.ts --dump show which"));
    }
    Ok(step)
}

/// Features, entities, values, rows, logits, priors, own goals and greedy's scores, at
/// every decision of real games, for both seats where it applies.
#[test]
fn decisions_agree_with_typescript() {
    at_root();
    let mut rows = recording("RB_BOTS_CASES", include_str!("bots-cases.jsonl"));
    assert!(!rows.is_empty());
    let limit = debug_limit(1);
    if let Some(limit) = limit {
        println!("debug build: {limit} game, 10 decisions (RB_SIM_ALL=1 or an optimized profile runs all {})", rows.len());
        rows.truncate(limit);
    }
    let total = rows.len();
    let steps = on_big_stack(move || {
        rb_diff::quiet_panics();
        let mut steps = 0;
        for row in &rows {
            steps += check_case(row, limit.map(|_| 10)).unwrap_or_else(|e| panic!("{e}"));
        }
        steps
    });
    println!("bot cases: {total} games, {steps} decisions agree");
}

/// Whole games through agents: what `runGame` does, watching each agent.
fn check_game(row: &Value) -> Result<usize, String> {
    let pool = Pool::standard();
    let g = row["g"].as_i64().unwrap();
    let seed = row["seed"].as_i64().unwrap();
    let at = format!("game {g} (seed {seed}, {} v {})", row["agents"][0], row["agents"][1]);
    let decks = decks_of(pool, row, seed, &at)?;
    let linear = load_model("models/value.json").unwrap();
    let mut agents: Vec<Box<dyn Agent + Send>> = row["agents"].as_array().unwrap().iter().map(|s| make_agent(s.as_str().unwrap(), Some(linear.clone())).unwrap()).collect();
    let mut game = rb_sim::Game::deal(pool, &decks[0], &decks[1], seed, [None, None]).map_err(|e| format!("{at}: {e}"))?;
    if let Some(cap) = row.get("maxSteps").and_then(Value::as_u64) {
        game = rb_sim::Game::new(game.state, cap as usize);
    }
    let mut r = rb_sim::Game::agent_rng(seed);
    let mut lines = Vec::new();
    while let Some(decision) = game.decision.clone() {
        let seat = usize::from(decision.actor != PlayerId::P1);
        let (state, moves, actor) = (&game.state, &decision.moves, decision.actor);
        let agent = &mut agents[seat];
        let choice = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| agent.choose(state, actor, moves, &mut r)));
        let Ok(i) = choice else {
            let reason = row["reason"].as_str().unwrap();
            if reason != "error" {
                return Err(format!("{at}: step {}: an agent threw, where TypeScript's game ended {reason}", game.steps));
            }
            return Ok(game.steps);
        };
        let search = agent.last_search().map_or_else(
            || "-".to_owned(),
            |s| {
                let rows: String = s.rows.iter().map(|r| hexes(r)).collect();
                format!("{}/{}/{rows}", hexes(&s.target), s.q.map_or("-".to_owned(), hex64))
            },
        );
        let value_text = agent.last_value().map_or("-".to_owned(), hex64);
        let kind = moves.get(i).map_or("undefined", |m| m.kind.as_str());
        lines.push(format!("{} {i} {} {kind} {value_text} {search}", player_key(&actor), moves.len()));
        game.apply(i);
    }
    dump(&format!("game-{g}.txt"), &lines);
    let end = game.end.as_ref().expect("the loop ended with the game");
    let winner = game.state.winner.map_or(Value::Null, |p| Value::from(u8::from(p != PlayerId::P1)));
    let checks = [
        ("steps", Value::from(game.steps), row["steps"].clone()),
        ("reason", Value::from(end.reason.as_str()), row["reason"].clone()),
        ("winner", winner, row["winner"].clone()),
        ("points", Value::from(game.points()), row["points"].clone()),
        ("turn", Value::from(game.state.turn.number), row["turn"].clone()),
        ("end hash", Value::from(hash(&game.state)), row["h"].clone()),
    ];
    for (what, got, want) in checks {
        if got != want {
            return Err(format!("{at}: {what}: {got}, expected {want}"));
        }
    }
    if hash_lines(&lines) != row["picks"].as_str().unwrap() {
        return Err(format!("{at}: the picks differ, though the end agrees: RB_BOTS_DUMP and sim-diff.ts --dump show which"));
    }
    Ok(game.steps)
}

fn run_games(what: &str, mut rows: Vec<Value>) {
    assert!(!rows.is_empty());
    if let Some(limit) = debug_limit(1) {
        println!("debug build: {limit} game (RB_SIM_ALL=1 or an optimized profile runs all {})", rows.len());
        rows.truncate(limit);
    }
    let total = rows.len();
    let steps = on_big_stack(move || {
        rb_diff::quiet_panics();
        let mut steps = 0;
        for row in &rows {
            steps += check_game(row).unwrap_or_else(|e| panic!("{e}"));
        }
        steps
    });
    println!("{what}: {total} games, {steps} decisions agree");
}

/// Greedy and the policy network picking, in both seats, on the proper decks and random legal decks.
#[test]
fn games_agree_with_typescript() {
    at_root();
    run_games("bot games", recording("RB_BOTS_GAMES", include_str!("bots-games.jsonl")));
}

/// Gumbel search with a simulation cap and a fixed seed.
#[test]
fn gumbel_games_agree_with_typescript() {
    at_root();
    if cfg!(debug_assertions) && std::env::var_os("RB_SIM_ALL").is_none() {
        println!("debug build: Gumbel games skipped (RB_SIM_ALL=1 or an optimized profile runs them)");
        return;
    }
    run_games("Gumbel games", recording("RB_GUMBEL_GAMES", include_str!("gumbel-games.jsonl")));
}
