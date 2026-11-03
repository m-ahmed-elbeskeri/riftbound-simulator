//! The differential over whole best-of-three Matches: `tests/bo3-matches.jsonl`,
//! written by `npx tsx sim/cli/sim-diff.ts matches`, reproduced from the seeds.
//! The same random and scripted agents make the three calls in both languages, so
//! every call, list of sideboard options and view must agree, then each game's
//! seat order, lists, start and end hashes and every decision, then who won, what
//! was revealed and which battlefields stay legal (R486.5).
//!
//! `RB_SIM_BO3=<file>` checks another run.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use common::debug_limit;
use rb_core::{fnv64, hash_lines};
use rb_data::{Action, ActionResult, PlayerId};
use rb_diff::legal::summarize_options;
use rb_diff::summary::state_hash;
use rb_engine::actions::apply_action;
use rb_engine::state::player_key;
use rb_sim::bo3::{
    run_match, sideboard_options, sideboard_options_checked, Asked, ChampionScript, Episode, EpisodeKind, GameEnded, GamePlayer, GameStart, MatchAgent, MatchScript, MatchView, PlayedGame, PlayedOut, RandomMatchAgent, RevealTracker, SeenCards, Side, SideboardOption, SideboardPlan,
};
use rb_sim::{decision_at, on_big_stack, Agent, DeckSpec, EndReason, Game, Pool, RandomAgent, MAX_STEPS};
use serde_json::{json, Value};

fn rows() -> Vec<Value> {
    let text = match std::env::var_os("RB_SIM_BO3") {
        None => include_str!("bo3-matches.jsonl").to_owned(),
        Some(path) => std::fs::read_to_string(path).unwrap(),
    };
    text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

fn script_of(v: &Value) -> MatchScript {
    MatchScript {
        sizes: v.get("sizes").map(|s| [s[0].as_i64().unwrap(), s[1].as_i64().unwrap()]),
        champion: v.get("champion").map(|c| match c.as_str().unwrap() {
            "change" => ChampionScript::Change,
            "out" => ChampionScript::Out,
            _ => ChampionScript::None,
        }),
    }
}

/// The record's lists, in `DeckSpec`'s own field order: the TypeScript's `listText`.
fn list_hash(spec: &DeckSpec) -> String {
    fnv64(&serde_json::to_string(spec).unwrap())
}

fn seen_json(seen: &SeenCards) -> Value {
    Value::from(seen.iter().map(|(id, &n)| json!([id, n])).collect::<Vec<_>>())
}

/// `viewLine` in `sim-diff-matches.ts`.
fn view_line(view: &MatchView) -> String {
    let history: Vec<String> = view
        .history
        .iter()
        .map(|g| format!("{}{}{}:{}:{}:{}:{}:{}", g.game, if g.won { "w" } else { "l" }, if g.went_first { "f" } else { "s" }, g.presented[0], g.presented[1], g.points[0], g.points[1], g.turns))
        .collect();
    let seen: Vec<String> = view.seen.iter().map(|(id, n)| format!("{id}={n}")).collect();
    format!("view {} g{} {}-{} {} [{}] [{}]", view.side.as_str(), view.game, view.wins[0], view.wins[1], view.opponent_legend, history.join(";"), seen.join(","))
}

/// `logged`: every call and its answer, around the random agent.
struct Logged {
    agent: RandomMatchAgent,
    log: Rc<RefCell<Vec<String>>>,
}

impl Logged {
    fn new(seed: i64, side: Side, script: MatchScript, log: &Rc<RefCell<Vec<String>>>) -> Logged {
        let mut agent = RandomMatchAgent::new(seed, side, script);
        let heard = Rc::clone(log);
        agent.log = Some(Box::new(move |line| heard.borrow_mut().push(line)));
        Logged { agent, log: Rc::clone(log) }
    }
}

impl MatchAgent for Logged {
    fn sideboard(&mut self, pool: &Pool, view: &MatchView) -> SideboardPlan {
        self.log.borrow_mut().push(view_line(view));
        let plan = self.agent.sideboard(pool, view);
        let swaps: Vec<[&str; 2]> = plan.swaps.iter().map(|(a, b)| [a.as_str(), b.as_str()]).collect();
        self.log.borrow_mut().push(format!("plan {} {} {}", view.side.as_str(), serde_json::to_string(&swaps).unwrap(), plan.champion.as_deref().unwrap_or("-")));
        plan
    }

    fn battlefield(&mut self, view: &MatchView, options: &[String]) -> String {
        self.log.borrow_mut().push(format!("{} options {}", view_line(view), options.join(",")));
        let pick = self.agent.battlefield(view, options);
        self.log.borrow_mut().push(format!("bf {} {pick}", view.side.as_str()));
        pick
    }

    fn order(&mut self, view: &MatchView, presented: [&str; 2]) -> bool {
        self.log.borrow_mut().push(format!("{} presented {} {}", view_line(view), presented[0], presented[1]));
        let first = self.agent.order(view, presented);
        self.log.borrow_mut().push(format!("order {} {first}", view.side.as_str()));
        first
    }
}

fn seen_from(v: &Value) -> SeenCards {
    v.as_array().map_or_else(SeenCards::new, |rows| rows.iter().map(|p| (p[0].as_str().unwrap().to_owned(), p[1].as_i64().unwrap())).collect())
}

/// Ends each game as the record says, playing nothing: the Match layer alone.
struct FromRecord<'a> {
    games: &'a [Value],
    failed: Option<String>,
}

impl GamePlayer for FromRecord<'_> {
    fn play(&mut self, _pool: &Pool, start: &GameStart) -> PlayedOut {
        let g = &self.games[start.game - 1];
        let at = format!("game {}", start.game);
        let lists = [list_hash(&start.first), list_hash(&start.second)];
        if g["lists"] != json!(lists) || g["seed"] != json!(start.seed) || g["first"] != json!(start.first_side.as_str()) {
            self.failed = Some(format!("{at}: lists {lists:?}, seed {}, first {} but the record has {} {} {}", start.seed, start.first_side.as_str(), g["lists"], g["seed"], g["first"]));
        }
        let (first, second) = (start.first_side, start.first_side.other());
        let seat_seen = |side: Side| seen_from(&g["revealed"][side.as_str()]);
        PlayedOut {
            winner: g["seatWinner"].as_str().map(|w| if w == "p1" { PlayerId::P1 } else { PlayerId::P2 }),
            points: [g["points"][0].as_i64().unwrap_or(0), g["points"][1].as_i64().unwrap_or(0)],
            turn: g["turn"].as_i64().unwrap(),
            steps: g["steps"].as_u64().unwrap() as usize,
            reason: g["reason"].as_str().unwrap().to_owned(),
            error: g["error"].as_str().map(str::to_owned),
            revealed: [seat_seen(first), seat_seen(second)],
        }
    }
}

/// Plays each game with the random agents, hashing as `sim-diff-matches.ts` does.
struct Hashing<'a> {
    row: &'a Value,
    failed: Option<String>,
    decisions: usize,
}

impl Hashing<'_> {
    fn check(&self, start: &GameStart, tracker: RevealTracker) -> Result<(usize, PlayedOut), String> {
        let pool = Pool::standard();
        let g = &self.row["games"][start.game - 1];
        let at = format!("game {}", start.game);
        let lists = [list_hash(&start.first), list_hash(&start.second)];
        if g["lists"] != json!(lists) {
            return Err(format!("{at}: the lists differ: {}", serde_json::to_string(&start.first).unwrap()));
        }
        if g["seed"] != json!(start.seed) {
            return Err(format!("{at}: seed {}, expected {}", start.seed, g["seed"]));
        }
        let max_steps = self.row.get("maxSteps").and_then(|m| m[start.game - 1].as_u64()).map_or(MAX_STEPS, |n| n as usize);
        let picks = [Some(start.first_battlefield.as_str()), Some(start.second_battlefield.as_str())];
        let state = rb_sim::deal(pool, &start.first, &start.second, start.seed, picks).map_err(|e| format!("{at}: {e}"))?;
        let mut game = Game::new(state, max_steps);
        let hash = |state: &rb_data::GameState| state_hash(state).expect("nothing is unported");
        if g["start"] != json!(hash(&game.state)) {
            return Err(format!("{at}: start hash"));
        }
        let mut tracker = tracker;
        tracker.observe(&game.state, &[]);
        let mut r = Game::agent_rng(start.seed);
        let mut agent = RandomAgent;
        let mut lines = Vec::new();
        while let Some(decision) = game.decision.clone() {
            let pick = agent.choose(&game.state, decision.actor, &decision.moves, &mut r);
            let chosen = &decision.moves[pick];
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
            game.apply_observing(pick, |state, events| tracker.observe(state, events));
            // At the cap the game stops asking, and the recorder still writes down who was next.
            let capped = game.end.as_ref().is_some_and(|e| e.reason == EndReason::MaxSteps);
            let next_decision = if capped { decision_at(&game.state) } else { game.decision.clone() };
            let next = next_decision.as_ref().map_or("null", |d| player_key(&d.actor));
            let lists: Vec<&Vec<Action>> = next_decision.as_ref().map_or_else(Vec::new, |d| d.moves.iter().map(|m| &m.actions).collect());
            let (lm, _) = summarize_options(&lists);
            lines.push(format!("{i}|{}|{pick}|{kind}|{label}|{}|{next}|{}|{}|{}", player_key(&decision.actor), hashes.join(","), lm.n, lm.h, lm.o));
        }
        let end = game.end.as_ref().expect("the loop ended with the game");
        let winner = game.state.winner.map_or(Value::Null, |p| Value::String(player_key(&p).to_owned()));
        let checks = [
            ("steps", Value::from(game.steps), g["steps"].clone()),
            ("reason", Value::from(end.reason.as_str()), g["reason"].clone()),
            ("seatWinner", winner, g["seatWinner"].clone()),
            ("points", Value::from(game.points()), g["points"].clone()),
            ("turn", Value::from(game.state.turn.number), g["turn"].clone()),
            ("end hash", Value::from(hash(&game.state)), g["h"].clone()),
            ("error", end.error.clone().map_or(Value::Null, Value::from), g.get("error").cloned().unwrap_or(Value::Null)),
        ];
        for (what, got, want) in checks {
            if got != want {
                return Err(format!("{at}: {what}: {got}, expected {want}"));
            }
        }
        if hash_lines(&lines) != g["decisions"].as_str().unwrap() {
            return Err(format!("{at}: the decisions differ, though the end agrees"));
        }
        let points = game.points();
        Ok((
            game.steps,
            PlayedOut {
                winner: game.state.winner,
                points: [points[0], points[1]],
                turn: game.state.turn.number,
                steps: game.steps,
                reason: end.reason.as_str().to_owned(),
                error: end.error.clone(),
                revealed: tracker.into_cards(),
            },
        ))
    }
}

impl GamePlayer for Hashing<'_> {
    fn play(&mut self, _pool: &Pool, start: &GameStart) -> PlayedOut {
        let tracker = RevealTracker::new(&start.first, &start.second);
        match self.check(start, tracker) {
            Ok((steps, out)) => {
                self.decisions += steps;
                out
            }
            Err(message) => {
                self.failed.get_or_insert(message);
                PlayedOut { winner: None, points: [0, 0], turn: 0, steps: 0, reason: "error".to_owned(), error: None, revealed: [SeenCards::new(), SeenCards::new()] }
            }
        }
    }
}

/// One game's record against what the Match made of it.
fn check_game(g: &Value, played: &PlayedGame, at: &str) -> Result<(), String> {
    let by_side = |values: [Value; 2]| json!({ "a": values[0], "b": values[1] });
    let swaps = |side: usize| Value::from(played.swaps[side].iter().map(|(x, y)| json!([x, y])).collect::<Vec<_>>());
    let checks = [
        ("first", json!(played.first.as_str()), g["first"].clone()),
        ("chooser", json!(played.chooser.as_str()), g["chooser"].clone()),
        ("winner", json!(played.winner.as_str()), g["winner"].clone()),
        ("presented", by_side([json!(played.presented[0]), json!(played.presented[1])]), g["presented"].clone()),
        ("swaps", by_side([swaps(0), swaps(1)]), g["swaps"].clone()),
        ("champion", by_side([json!(played.champion[0]), json!(played.champion[1])]), g["champion"].clone()),
        ("points", by_side([json!(played.points[0]), json!(played.points[1])]), g["sidePoints"].clone()),
        ("turns", json!(played.turns), g["turn"].clone()),
        ("steps", json!(played.steps), g["steps"].clone()),
        ("revealed", by_side([seen_json(&played.revealed[0]), seen_json(&played.revealed[1])]), g["revealed"].clone()),
        ("legalAfter", by_side([json!(played.legal_after[0]), json!(played.legal_after[1])]), g["legalAfter"].clone()),
    ];
    for (what, got, want) in checks {
        if got != want {
            return Err(format!("{at}: game {}: {what}: {got}, expected {want}", played.game));
        }
    }
    Ok(())
}

/// Every call and answer in the record, with the games coming from `player`.
fn check_match(row: &Value, player: &mut dyn GamePlayer) -> Result<(), String> {
    let pool = Pool::standard();
    let seed = row["seed"].as_i64().unwrap();
    let at = format!("match {} ({}, seed {seed})", row["m"], row["kind"]);
    let a: DeckSpec = serde_json::from_value(row["decks"]["a"].clone()).unwrap();
    let b: DeckSpec = serde_json::from_value(row["decks"]["b"].clone()).unwrap();
    let log = Rc::new(RefCell::new(Vec::new()));
    let mut agent_a = Logged::new(seed, Side::A, script_of(&row["scripts"]["a"]), &log);
    let mut agent_b = Logged::new(seed, Side::B, script_of(&row["scripts"]["b"]), &log);
    let result = run_match(pool, a, b, seed, [&mut agent_a, &mut agent_b], player).map_err(|e| format!("{at}: {e}"))?;
    let lines = log.borrow().clone();
    if lines.len() as u64 != row["callCount"].as_u64().unwrap() {
        return Err(format!("{at}: {} calls, expected {}. Ours: {lines:#?}", lines.len(), row["callCount"]));
    }
    if hash_lines(&lines) != row["calls"].as_str().unwrap() {
        return Err(format!("{at}: the calls differ, in {} lines. Ours: {lines:#?}", lines.len()));
    }
    let empty = Vec::new();
    let games = row["games"].as_array().unwrap_or(&empty);
    for (played, g) in result.games.iter().zip(games) {
        check_game(g, played, &at)?;
    }
    let no_result = result.no_result.as_ref().map_or(Value::Null, |n| {
        let mut v = json!({ "game": n.game, "reason": n.reason });
        if let Some(e) = &n.error {
            v["error"] = json!(e);
        }
        v["steps"] = json!(n.steps);
        v
    });
    let checks = [
        ("games", json!(result.games.len()), json!(games.iter().filter(|g| g.get("winner").is_some()).count())),
        ("winner", result.winner.map_or(Value::Null, |w| json!(w.as_str())), row["winner"].clone()),
        ("reason", json!(result.reason()), row["reason"].clone()),
        ("noResult", no_result, row["noResult"].clone()),
        ("wins", json!({ "a": result.wins[0], "b": result.wins[1] }), row["wins"].clone()),
        ("seen", json!({ "a": seen_json(&result.seen[0]), "b": seen_json(&result.seen[1]) }), row["seen"].clone()),
    ];
    for (what, got, want) in checks {
        if got != want {
            return Err(format!("{at}: {what}: {got}, expected {want}"));
        }
    }
    Ok(())
}

/// What the fixture covers: the task's list, checked rather than assumed.
fn assert_coverage(rows: &[Value]) {
    let (mut sizes, mut two, mut three, mut removed, mut no_result, mut change, mut out, mut no_side) = ([0; 11], 0, 0, 0, 0, 0, 0, 0);
    for row in rows {
        let games = row["games"].as_array().unwrap();
        match (row["reason"].as_str().unwrap(), games.len()) {
            ("noResult", _) => no_result += 1,
            (_, 2) => two += 1,
            (_, 3) => three += 1,
            (_, n) => panic!("a match of {n} games"),
        }
        for side in ["a", "b"] {
            let registered: DeckSpec = serde_json::from_value(row["decks"][side].clone()).unwrap();
            if registered.sideboard.is_none() {
                no_side += 1;
            }
            for g in games {
                let Some(swaps) = g["swaps"][side].as_array() else { continue };
                if g["game"].as_i64() != Some(1) {
                    sizes[swaps.len()] += 1;
                }
                let champion = g["champion"][side].as_str().unwrap();
                if champion != registered.champion {
                    if registered.main.get(&registered.champion) == Some(&1) && swaps.iter().any(|s| s[1].as_str() == Some(&registered.champion)) {
                        out += 1;
                    } else {
                        change += 1;
                    }
                }
                // R486.5: the legal list shrinks by one per game with a winner, the used one gone.
                if let Some(after) = g["legalAfter"][side].as_array() {
                    let used = g["presented"][side].as_str().unwrap();
                    assert!(!after.iter().any(|b| b.as_str() == Some(used)), "a used battlefield stayed legal: {}", row["m"]);
                    removed += 1;
                }
            }
        }
    }
    println!("coverage: sizes 0..=10 {sizes:?}; {two} matches of 2 games, {three} of 3, {no_result} with no result; champion alone {change}, with its last copy out {out}; {removed} removals; {no_side} lists with no sideboard");
    assert!(sizes.iter().all(|&n| n > 0), "every sideboard size appears: {sizes:?}");
    assert!(two > 0 && three > 0 && no_result >= 2);
    assert!(change > 0 && out > 0, "the champion changes both ways: {change} {out}");
    assert!(no_side > 0 && removed > 0);
}

#[test]
fn the_match_layer_agrees_on_recorded_games() {
    let rows = rows();
    assert!(!rows.is_empty());
    let total = rows.len();
    on_big_stack(move || {
        let mut limit = debug_limit(3).unwrap_or(rows.len());
        limit = limit.min(rows.len());
        for row in &rows[..limit] {
            let empty = Vec::new();
            let games = row["games"].as_array().unwrap_or(&empty);
            let mut player = FromRecord { games, failed: None };
            check_match(row, &mut player).unwrap_or_else(|e| panic!("{e}"));
            if let Some(e) = player.failed {
                panic!("match {}: {e}", row["m"]);
            }
        }
        if debug_limit(1).is_none() && std::env::var_os("RB_SIM_BO3").is_none() {
            assert_coverage(&rows);
        }
        println!("match layer: {limit} of {total} matches agree");
    });
}

#[test]
fn whole_matches_agree_with_typescript() {
    let mut rows = rows();
    if debug_limit(1).is_some() {
        // Short games only: a whole game takes minutes unoptimized.
        rows.retain(|r| r["kind"] == "noResult" && r["maxSteps"].as_array().is_some_and(|m| m.len() == 1));
        println!("debug build: {} short match (RB_SIM_ALL=1 or an optimized profile runs them all)", rows.len());
    }
    let total = rows.len();
    let (decisions, games) = on_big_stack(move || {
        rb_diff::quiet_panics();
        let (mut decisions, mut games) = (0, 0);
        for row in &rows {
            let mut player = Hashing { row, failed: None, decisions: 0 };
            let verdict = check_match(row, &mut player);
            if let Some(e) = player.failed {
                panic!("match {}: {e}", row["m"]);
            }
            verdict.unwrap_or_else(|e| panic!("{e}"));
            decisions += player.decisions;
            games += row["games"].as_array().map_or(0, Vec::len);
        }
        (decisions, games)
    });
    println!("whole matches: {total} agree, {games} games, {decisions} decisions");
}

/// The answer in the record to whatever `Episode` is asking.
fn recorded_answer(episode: &Episode, row: &Value) -> usize {
    let game = episode.m.game_number();
    let g = &row["games"][game - 1];
    match episode.asked().unwrap() {
        Asked::Sideboard { side, options } => {
            let swaps = g["swaps"][side.as_str()].as_array().unwrap();
            let plan = episode.plan(*side);
            let final_champion = g["champion"][side.as_str()].as_str().unwrap();
            if plan.swaps.len() < swaps.len() {
                let (into, out) = (swaps[plan.swaps.len()][0].as_str().unwrap(), swaps[plan.swaps.len()][1].as_str().unwrap());
                let found = options.iter().position(|o| match o {
                    SideboardOption::Exchange { into: i, out: u, champion } => i == into && u == out && champion.as_deref().is_none_or(|c| c == final_champion),
                    _ => false,
                });
                return found.unwrap_or_else(|| panic!("match {}: no option brings in {into} for {out}: {options:?}", row["m"]));
            }
            let current = plan.champion.as_deref().unwrap_or(&episode.m.registered[side.index()].champion);
            if current != final_champion {
                return options.iter().position(|o| matches!(o, SideboardOption::Champion(c) if c == final_champion)).expect("the champion is on offer");
            }
            0
        }
        Asked::Battlefield { side, options } => options.iter().position(|b| g["presented"][side.as_str()] == json!(b)).expect("the recorded pick is legal"),
        Asked::Order { side } => usize::from(g["first"].as_str() != Some(side.as_str())),
        Asked::Game => unreachable!("game decisions are the random agent's"),
    }
}

/// The same Matches one question at a time, as `MatchEnv` plays them.
#[test]
fn episodes_replay_the_matches() {
    let mut rows = rows();
    rows.retain(|r| r["reason"] == "decided");
    if debug_limit(0).is_some() {
        println!("debug build: skipped (RB_SIM_ALL=1 or an optimized profile runs them)");
        rows.clear();
    }
    let total = rows.len();
    on_big_stack(move || {
        let pool = Pool::standard();
        for row in &rows {
            let at = format!("match {} ({})", row["m"], row["kind"]);
            let a: DeckSpec = serde_json::from_value(row["decks"]["a"].clone()).unwrap();
            let b: DeckSpec = serde_json::from_value(row["decks"]["b"].clone()).unwrap();
            let mut episode = Episode::new(pool, EpisodeKind::Bo3, a, b, row["seed"].as_i64().unwrap(), MAX_STEPS).unwrap();
            let mut played = Vec::new();
            while !episode.is_over() {
                let pick = if matches!(episode.asked(), Some(Asked::Game)) { episode.random_pick() } else { recorded_answer(&episode, row) };
                episode.answer(pool, pick).unwrap_or_else(|e| panic!("{at}: {e}"));
                played.append(&mut episode.ended);
            }
            let games = row["games"].as_array().unwrap();
            assert_eq!(played.len(), games.len(), "{at}: games");
            for (ended, g) in played.iter().zip(games) {
                let GameEnded::Won(game) = ended else { panic!("{at}: a game with no winner") };
                check_game(g, game, &at).unwrap_or_else(|e| panic!("{e}"));
            }
            assert_eq!(episode.m.winner().map(Side::as_str), row["winner"].as_str(), "{at}: winner");
            // The last game's end state: the environment reaches the recorded hash.
            let last = games.last().unwrap();
            assert_eq!(state_hash(episode.last_game_state.as_ref().unwrap()).unwrap(), last["h"].as_str().unwrap(), "{at}: end hash");
        }
        println!("episodes: {total} matches replayed");
    });
}

fn yi_bo3() -> DeckSpec {
    DeckSpec::from_json(include_str!("../../../../decks/proper/yi-bo3.json")).unwrap()
}

fn irelia() -> DeckSpec {
    Pool::standard().proper_deck("irelia").unwrap().clone()
}

/// Ends each game as told, by side.
struct Scripted {
    winners: Vec<Option<Side>>,
    starts: Vec<GameStart>,
}

impl GamePlayer for Scripted {
    fn play(&mut self, _pool: &Pool, start: &GameStart) -> PlayedOut {
        self.starts.push(start.clone());
        let side = self.winners.get(start.game - 1).copied().flatten();
        let winner = side.map(|s| if s == start.first_side { PlayerId::P1 } else { PlayerId::P2 });
        PlayedOut {
            winner,
            points: if winner == Some(PlayerId::P1) { [8, 2] } else { [2, 8] },
            turn: 12,
            steps: 100,
            reason: if winner.is_some() { "winner" } else { "error" }.to_owned(),
            error: if winner.is_some() { None } else { Some("the engine threw".to_owned()) },
            revealed: [SeenCards::new(), SeenCards::new()],
        }
    }
}

#[test]
fn a_game_with_no_winner_stops_the_match_and_removes_nothing() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let mut agents = [RandomMatchAgent::new(5, Side::A, MatchScript::default()), RandomMatchAgent::new(5, Side::B, MatchScript::default())];
        let [one, two] = &mut agents;
        let mut player = Scripted { winners: vec![Some(Side::A), None], starts: Vec::new() };
        let result = run_match(pool, yi_bo3(), irelia(), 5, [one, two], &mut player).unwrap();
        assert_eq!(result.winner, None);
        assert_eq!(result.reason(), "noResult");
        let no_result = result.no_result.as_ref().unwrap();
        assert_eq!((no_result.game, no_result.reason.as_str(), no_result.error.as_deref()), (2, "error", Some("the engine threw")));
        assert_eq!(result.wins, [1, 0]);
        assert_eq!(result.games.len(), 1);
        assert_eq!(result.games[0].legal_after[0].len(), 2);
    });
}

#[test]
fn an_illegal_answer_is_refused_and_changes_nothing() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let mut m = rb_sim::bo3::Match::new(pool, yi_bo3(), irelia(), 3).unwrap();
        // Not before game 1 (403.4).
        assert!(m.change_sideboard(pool, Side::A, Vec::new(), None).is_err());
        let bf = m.battlefields_for(Side::A)[0].clone();
        assert!(m.present_battlefield(Side::A, "no-such-battlefield").is_err());
        m.present_battlefield(Side::A, &bf).unwrap();
        assert!(m.present_battlefield(Side::A, &bf).is_err(), "only one pick");
        // The opponent's pick stays hidden until both are in.
        assert_eq!(m.revealed_picks(), None);
        assert!(m.choose_order(pool, m.chooser, true).is_err(), "not before both are revealed");
        let bf_b = m.battlefields_for(Side::B)[0].clone();
        m.present_battlefield(Side::B, &bf_b).unwrap();
        assert!(m.revealed_picks().is_some());
        let waiting = m.chooser.other();
        assert!(m.choose_order(pool, waiting, true).is_err(), "only the designated player");
    });
}

/// The short cut in `sideboard_options` against asking `sideboarded` about every
/// step, as the TypeScript does: from the empty plan and from plans part built, on
/// every list in the fixture, the proper decks and a signature in the sideboard.
#[test]
fn the_cheap_option_list_is_the_checked_one() {
    let rows = rows();
    on_big_stack(move || {
        let pool = Pool::standard();
        let mut lists: Vec<DeckSpec> = vec![yi_bo3(), irelia()];
        for row in &rows {
            for side in ["a", "b"] {
                lists.push(serde_json::from_value(row["decks"][side].clone()).unwrap());
            }
        }
        // A signature card brought in is the deck's to refuse: the tag check is not the sideboard's.
        let mut signature = yi_bo3();
        if let Some(c) = pool.cards().iter().find(|c| rb_sim::pool::is_signature(c) && c.domains.is_some() && rb_sim::pool::within_identity(c, rb_sim::pool::identity_of(pool.card(&signature.legend))) && !signature.main.contains_key(c.id.as_str())) {
            signature.sideboard.get_or_insert_with(Default::default).clear();
            signature.sideboard.as_mut().unwrap().insert(c.id.to_string(), 1);
            println!("signature in the sideboard: {} ({:?})", c.id, rb_sim::validate_spec(pool, &signature));
            lists.push(signature);
        }
        if let Some(limit) = debug_limit(1) {
            lists.truncate(limit);
        }
        let (mut compared, mut options) = (0, 0);
        let (mut cheap_ms, mut checked_ms) = (0.0, 0.0);
        for list in &lists {
            if !rb_sim::validate_spec(pool, list).is_empty() {
                continue;
            }
            let mut plan = SideboardPlan::default();
            for _ in 0..3 {
                let t0 = std::time::Instant::now();
                let cheap = sideboard_options(pool, list, &plan).unwrap();
                let t1 = std::time::Instant::now();
                let checked = sideboard_options_checked(pool, list, &plan).unwrap();
                cheap_ms += (t1 - t0).as_secs_f64() * 1000.0;
                checked_ms += t1.elapsed().as_secs_f64() * 1000.0;
                assert_eq!(cheap, checked, "{}: after {:?}", list.name, plan.swaps);
                compared += 1;
                options += cheap.len();
                // Take the last plain exchange, so the next list has moved on.
                let Some(next) = cheap.iter().rev().find(|o| matches!(o, SideboardOption::Exchange { champion: None, .. })) else { break };
                plan.take(next);
            }
        }
        println!("option lists: {compared} compared, {options} options, {:.1} ms a list against {:.1} checked", cheap_ms / f64::from(compared.max(1)), checked_ms / f64::from(compared.max(1)));
    });
}

/// B8's training order, step 2: a battlefield, a turn order, the game, the end.
#[test]
fn a_single_game_asks_battlefield_and_order_and_ends() {
    on_big_stack(|| {
        let pool = Pool::standard();
        let mut episode = Episode::new(pool, EpisodeKind::Single, yi_bo3(), irelia(), 9, 12).unwrap();
        assert!(matches!(episode.asked(), Some(Asked::Battlefield { side: Side::A, .. })));
        assert_eq!(episode.option_count(), 3);
        episode.answer(pool, 2).unwrap();
        assert!(matches!(episode.asked(), Some(Asked::Battlefield { side: Side::B, .. })));
        assert!(episode.answer(pool, 3).is_err(), "no fourth battlefield");
        episode.answer(pool, 0).unwrap();
        assert!(matches!(episode.asked(), Some(Asked::Order { .. })));
        assert_eq!(episode.option_count(), 2);
        episode.answer(pool, 1).unwrap();
        assert!(matches!(episode.asked(), Some(Asked::Game)));
        assert!(episode.first_side.is_some());
        let mut guard = 0;
        while !episode.is_over() {
            let pick = episode.random_pick();
            episode.answer(pool, pick).unwrap();
            guard += 1;
            assert!(guard < 20, "the cap of 12 stops the game");
        }
        assert_eq!(episode.ended.len(), 1);
        assert!(matches!(&episode.ended[0], GameEnded::NoWinner(n) if n.reason == "maxSteps" && n.steps == 12));
    });
}

/// A sideboard question in two steps offers exactly the flat list: done, each champion alone, and
/// each exchange by its card and then what goes out. It fits the action rows on every list of the
/// pool, and all 10 can come in by it.
#[test]
fn two_steps_offer_what_the_flat_list_offers() {
    use rb_sim::bo3::{side_rows, SideRow, SideboardPlan};
    use rb_sim::deck_pool::{self, Split};
    use rb_sim::obs::ACTION_CAP;
    let pool = Pool::standard();
    let mut most = 0usize;
    let mut all_in = 0usize;
    for split in [Split::Train, Split::Heldout] {
        for spec in deck_pool::specs(split).unwrap() {
            let mut plan = SideboardPlan::default();
            loop {
                let options = sideboard_options(pool, &spec, &plan).unwrap();
                let first = side_rows(&options, None);
                assert!(first.len() <= ACTION_CAP, "{}", spec.name);
                let mut offered = vec![0usize];
                let mut choice = None;
                for row in &first {
                    match row {
                        SideRow::Done => {}
                        SideRow::Flat(at) => offered.push(*at),
                        SideRow::BringIn(card) => {
                            let second = side_rows(&options, Some(card));
                            assert!(!second.is_empty() && second.len() <= ACTION_CAP, "{}: {} rows for {card}", spec.name, second.len());
                            most = most.max(second.len());
                            for row in second {
                                let SideRow::Flat(at) = row else { panic!("the second step only names exchanges") };
                                offered.push(at);
                                if choice.is_none() && matches!(&options[at], SideboardOption::Exchange { champion: None, .. }) {
                                    choice = Some(at);
                                }
                            }
                        }
                    }
                }
                offered.sort_unstable();
                assert_eq!(offered, (0..options.len()).collect::<Vec<_>>(), "{}: every flat option once", spec.name);
                let Some(at) = choice else { break };
                plan.take(&options[at]);
            }
            let side: i64 = spec.sideboard.as_ref().map_or(0, |s| s.values().sum());
            assert_eq!(plan.swaps.len() as i64, side, "{}: all of it can come in", spec.name);
            all_in += usize::from(side == 10);
        }
    }
    println!("most rows in a second step: {most}; {all_in} lists brought all 10 in");
    assert!(all_in > 0);
}
