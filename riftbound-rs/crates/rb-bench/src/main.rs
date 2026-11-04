//! `rb-bench [--dir ../port/traces] [--rounds 1]`: how fast the Rust engine
//! is on its own (plan A7). Replays recorded whole games on one core, nothing
//! hashed or logged: every action through `apply_action`, and at each decision
//! `legal_actions` for the player to move, the two things a game needs. Prints
//! decisions per second and how the time splits, to compare with the
//! TypeScript baseline in `plan/STATUS.md` (`sim/cli/bench-engine.ts`).
//!
//! `--sample <out.txt>` also profiles the run (`sampler.rs`, Windows only).

#[cfg(windows)]
mod sampler;

use std::path::PathBuf;
use std::time::{Duration, Instant};

use rb_data::{Action, ActionResult, GameState, PlayerId};
use rb_engine::actions::apply_action;
use rb_engine::legal::legal_actions;
use serde_json::Value;

struct Step {
    actions: Vec<Action>,
    next: Option<PlayerId>,
}

struct Game {
    start: GameState,
    actor: PlayerId,
    steps: Vec<Step>,
}

fn load(path: &PathBuf) -> Game {
    let text = std::fs::read_to_string(path).unwrap();
    let mut start = None;
    let mut actor = None;
    let mut steps = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let v: Value = serde_json::from_str(line).unwrap();
        match v["type"].as_str() {
            Some("start") => {
                start = Some(serde_json::from_value(v["state"].clone()).unwrap());
                actor = Some(serde_json::from_value(v["actor"].clone()).unwrap());
            }
            Some("step") => steps.push(Step {
                actions: serde_json::from_value(v["actions"].clone()).unwrap(),
                next: serde_json::from_value(v["next"].clone()).unwrap(),
            }),
            _ => {}
        }
    }
    Game { start: start.unwrap(), actor: actor.unwrap(), steps }
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = PathBuf::from(arg(&args, "--dir").unwrap_or_else(|| "../port/traces".into()));
    let rounds: usize = arg(&args, "--rounds").and_then(|s| s.parse().ok()).unwrap_or(1);
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
    files.sort();
    let games: Vec<Game> = files.iter().map(load).collect();

    // The engine recurses as the TypeScript does: run on a big stack.
    // `--sample` is the Windows sampler's, read and ignored elsewhere.
    #[cfg_attr(not(windows), allow(unused_variables))]
    let sample = arg(&args, "--sample");
    let worker = std::thread::Builder::new().stack_size(256 * 1024 * 1024).spawn(move || {
        #[cfg(windows)]
        let sampler = sample.as_ref().map(|_| sampler::start(sampler::this_thread(), 200_000));
        let (mut apply, mut legal) = (Duration::ZERO, Duration::ZERO);
        let (mut actions, mut decisions, mut options) = (0usize, 0usize, 0usize);
        let t0 = Instant::now();
        #[cfg(windows)]
        let cpu0 = sampler::cpu_seconds();
        for _ in 0..rounds {
            for game in &games {
                let mut state = game.start.clone();
                let t = Instant::now();
                options += legal_actions(&state, &game.actor).len();
                legal += t.elapsed();
                decisions += 1;
                for step in &game.steps {
                    for action in &step.actions {
                        let t = Instant::now();
                        let result = apply_action(&state, action);
                        apply += t.elapsed();
                        actions += 1;
                        match result {
                            ActionResult::Ok(ok) => state = ok.state,
                            ActionResult::Rejected(r) => panic!("a recorded action was refused: {:?}", r.reason),
                        }
                    }
                    if let Some(next) = &step.next {
                        let t = Instant::now();
                        options += legal_actions(&state, next).len();
                        legal += t.elapsed();
                        decisions += 1;
                    }
                }
            }
        }
        let total = t0.elapsed().as_secs_f64();
        let played = rounds * games.len();
        println!("{played} games, {decisions} decisions, {actions} actions in {total:.2}s on one core");
        println!("  {:.2} games/s  {:.0} decisions/s", played as f64 / total, decisions as f64 / total);
        #[cfg(windows)]
        println!("  {:.0} decisions per CPU second", decisions as f64 / (sampler::cpu_seconds() - cpu0));
        println!("  apply_action: {:.1} us each ({:.0}% of the time)", apply.as_secs_f64() * 1e6 / actions as f64, 100.0 * apply.as_secs_f64() / total);
        println!("  legal_actions: {:.1} us each ({:.0}% of the time), {:.1} options per decision", legal.as_secs_f64() * 1e6 / decisions as f64, 100.0 * legal.as_secs_f64() / total, options as f64 / decisions as f64);
        #[cfg(windows)]
        if let (Some(sampler), Some(out)) = (sampler, &sample) {
            sampler.finish(out);
        }
    });
    worker.unwrap().join().unwrap();
}
