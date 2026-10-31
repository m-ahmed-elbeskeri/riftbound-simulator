//! `rb-sim-arena --a <spec> --b <spec> [--decks yi,vex,kennen,irelia] [--deals 4]
//! [--seed 31000] [--threads 8] [--schedule matchups|arena] [--games 40] [--out games.jsonl]`
//!
//! Agent A against agent B on N threads: win rates per deck matchup with 95%
//! confidence intervals, and games per second. Every deal is played from both seats
//! on one seed, so neither the deal nor going first favours either side.
//!
//! `--schedule matchups` (the default) is `arenaPlan` in `sim/gate.ts`: A plays the
//! first deck of every directed matchup, B the second, `--deals` deals each.
//! `--schedule arena` is `sim/cli/arena.ts`'s deck rotation over `--games` games, to
//! compare with `npm run arena` seed for seed. A matchup is read from A's side:
//! "Vex vs Yi" is how often A, playing Vex, beats B, playing Yi.
//!
//! Decks: `yi`, `vex`, `kennen`, `irelia`, a deck `.json`, or `random:<legend id>`
//! (drawn from the seed the first time it is named). Model paths in a spec are relative
//! to the working directory: run it from the repository root, as TypeScript is.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

#[cfg(windows)]
#[path = "../../../rb-bench/src/sampler.rs"]
#[allow(dead_code)]
mod sampler;

use rb_core::{canon, fnv64, mix, Rng};
use rb_data::{Action, PlayerId};
use rb_sim::agents::{make_agent, Agent, SEARCH_DECISIONS, SEARCH_SIMS};
use rb_sim::{random_deck, DeckSpec, Game, Pool, BIG_STACK};

struct Planned {
    seed: i64,
    decks: [usize; 2],
    /// Which seat A sits in.
    a_seat: usize,
    /// The matchup it counts for, A's deck first.
    matchup: (usize, usize),
}

struct Played {
    winner: Option<usize>,
    steps: usize,
    turn: i64,
    points: Vec<i64>,
    reason: &'static str,
    error: Option<String>,
    ms: u128,
    actions: Option<String>,
}

/// The name people know a deck by: "Wuju Bladesman (Master Yi)" is "Master Yi" (`deckLabel`).
fn deck_label(spec: &DeckSpec) -> String {
    let name = spec.name.trim_end();
    if let (true, Some(open)) = (name.ends_with(')'), name.rfind('(')) {
        return name[open + 1..name.len() - 1].to_owned();
    }
    name.split(',').next().unwrap_or(name).to_owned()
}

fn resolve_deck(pool: &Pool, reference: &str, seed: i64, index: usize) -> Result<DeckSpec, String> {
    if let Some(deck) = pool.proper_deck(&reference.to_lowercase()) {
        return Ok(deck.clone());
    }
    if let Some(legend) = reference.strip_prefix("random:") {
        if !pool.has(legend) {
            return Err(format!("no such Legend: {legend}"));
        }
        return Ok(random_deck(pool, &mut Rng::new(i64::from(mix(seed, &[index as i64, 7]))), Some(legend)));
    }
    DeckSpec::load(reference).map_err(|e| format!("can't resolve deck '{reference}' (yi, vex, kennen, irelia, random:<legend id>, or a .json): {e}"))
}

/// Wilson 95% interval for a win rate (`wilson` in `sim/cli/args.ts`).
fn wilson(wins: u32, n: u32) -> (f64, f64) {
    if n == 0 {
        return (0.0, 1.0);
    }
    let z = 1.96;
    let (w, n) = (f64::from(wins), f64::from(n));
    let p = w / n;
    let d = 1.0 + (z * z) / n;
    let c = p + (z * z) / (2.0 * n);
    let m = z * ((p * (1.0 - p)) / n + (z * z) / (4.0 * n * n)).sqrt();
    ((c - m) / d, (c + m) / d)
}

fn play_one(pool: &Pool, plan: &Planned, decks: &[DeckSpec], specs: [&str; 2], keep_actions: bool) -> Played {
    let t0 = Instant::now();
    let seats = [specs[usize::from(plan.a_seat != 0)], specs[usize::from(plan.a_seat == 0)]];
    let mut first = make_agent(seats[0], None).expect("the specs were checked");
    let mut second = make_agent(seats[1], None).expect("the specs were checked");
    let failed = |error: String| Played { winner: None, steps: 0, turn: 0, points: Vec::new(), reason: "error", error: Some(error), ms: t0.elapsed().as_millis(), actions: None };
    let mut game = match Game::deal(pool, &decks[plan.decks[0]], &decks[plan.decks[1]], plan.seed, [None, None]) {
        Ok(game) => game,
        Err(e) => return failed(format!("setup: {e}")),
    };
    let mut r = Game::agent_rng(plan.seed);
    let mut log: Vec<Action> = Vec::new();
    let mut agents: [&mut dyn Agent; 2] = [&mut *first, &mut *second];
    if keep_actions {
        loop {
            let before = game.decision.clone();
            let Some(pick) = game.step(&mut agents, &mut r) else { break };
            log.extend(before.expect("a pick answers a decision").moves.swap_remove(pick).actions);
        }
    } else {
        game.play(&mut agents, &mut r);
    }
    let end = game.end.clone();
    Played {
        winner: game.state.winner.map(|p| usize::from(p != PlayerId::P1)),
        steps: game.steps,
        turn: game.state.turn.number,
        points: game.points(),
        reason: end.as_ref().map_or("error", |e| e.reason.as_str()),
        error: end.and_then(|e| e.error),
        ms: t0.elapsed().as_millis(),
        actions: keep_actions.then(|| fnv64(&canon(&log))),
    }
}

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let arg = |key: &str| argv.iter().position(|a| a == key).and_then(|i| argv.get(i + 1)).map(String::as_str);
    let number = |key: &str, default: i64| arg(key).and_then(|v| v.parse().ok()).unwrap_or(default);
    let spec_a = arg("--a").unwrap_or("greedy").to_owned();
    let spec_b = arg("--b").unwrap_or("random").to_owned();
    let deck_refs: Vec<String> = arg("--decks").unwrap_or("yi,vex,kennen,irelia").split(',').map(str::to_owned).collect();
    let first_seed = number("--seed", 31_000);
    let threads = number("--threads", 8).max(1) as usize;
    let schedule = arg("--schedule").unwrap_or("matchups").to_owned();
    let out_path = arg("--out").map(str::to_owned);
    let deals = number("--deals", 4);
    let games = number("--games", 40);

    std::panic::set_hook(Box::new(|_| {}));
    // Loading happens once, here, on the big stack like everything else.
    let run = move || {
        let pool = Pool::standard();
        for spec in [&spec_a, &spec_b] {
            if let Err(e) = make_agent(spec, None) {
                eprintln!("{e}");
                std::process::exit(2);
            }
        }
        let decks: Vec<DeckSpec> = deck_refs
            .iter()
            .enumerate()
            .map(|(i, r)| {
                resolve_deck(pool, r, first_seed, i).unwrap_or_else(|e| {
                    eprintln!("{e}");
                    std::process::exit(2);
                })
            })
            .collect();
        let labels: Vec<String> = decks.iter().map(deck_label).collect();
        let n = decks.len();

        let mut plan: Vec<Planned> = Vec::new();
        let mut seed = first_seed;
        if schedule == "arena" {
            let mut g = 0;
            while g < games {
                let d1 = (g as usize) % n;
                let d2 = (g as usize + 1 + (g as usize) / n) % n;
                plan.push(Planned { seed, decks: [d1, d2], a_seat: 0, matchup: (d1, d2) });
                plan.push(Planned { seed, decks: [d1, d2], a_seat: 1, matchup: (d2, d1) });
                seed += 1;
                g += 2;
            }
        } else {
            for _ in 0..deals {
                for a in 0..n {
                    for b in 0..n {
                        plan.push(Planned { seed, decks: [a, b], a_seat: 0, matchup: (a, b) });
                        plan.push(Planned { seed, decks: [b, a], a_seat: 1, matchup: (a, b) });
                        seed += 1;
                    }
                }
            }
        }
        println!("A = {spec_a}\nB = {spec_b}");
        println!("{} games on {}, {schedule} schedule, seeds from {first_seed}, {threads} threads", plan.len(), labels.join(", "));

        let results: Vec<Mutex<Option<Played>>> = plan.iter().map(|_| Mutex::new(None)).collect();
        let next = AtomicUsize::new(0);
        let keep_actions = out_path.is_some();
        let t0 = Instant::now();
        std::thread::scope(|scope| {
            for t in 0..threads {
                let (next, results, plan, decks, spec_a, spec_b) = (&next, &results, &plan, &decks, &spec_a, &spec_b);
                std::thread::Builder::new()
                    .stack_size(BIG_STACK)
                    .spawn_scoped(scope, move || {
                        // `RB_SAMPLE=<out.txt>` profiles the first thread (Windows only).
                        #[cfg(windows)]
                        let sample = std::env::var("RB_SAMPLE").ok().filter(|_| t == 0);
                        #[cfg(windows)]
                        let running = sample.as_ref().map(|_| sampler::start(sampler::this_thread(), 400_000));
                        #[cfg(not(windows))]
                        let _ = t;
                        loop {
                            let i = next.fetch_add(1, Ordering::Relaxed);
                            let Some(game) = plan.get(i) else { break };
                            let played = play_one(pool, game, decks, [spec_a.as_str(), spec_b.as_str()], keep_actions);
                            *results[i].lock().unwrap() = Some(played);
                        }
                        #[cfg(windows)]
                        if let (Some(running), Some(out)) = (running, &sample) {
                            running.finish(out);
                        }
                    })
                    .expect("a worker thread starts");
            }
        });
        let elapsed = t0.elapsed().as_secs_f64();
        let results: Vec<Played> = results.into_iter().map(|m| m.into_inner().unwrap().expect("every game was played")).collect();

        if let Some(path) = &out_path {
            let mut file = std::io::BufWriter::new(std::fs::File::create(path).unwrap_or_else(|e| panic!("{path}: {e}")));
            for (game, played) in plan.iter().zip(&results) {
                let row = serde_json::json!({
                    "seed": game.seed,
                    "decks": [labels[game.decks[0]], labels[game.decks[1]]],
                    "aSeat": game.a_seat,
                    "winner": played.winner,
                    "steps": played.steps,
                    "turns": played.turn,
                    "points": played.points,
                    "reason": played.reason,
                    "error": played.error,
                    "ms": played.ms,
                    "actions": played.actions,
                });
                writeln!(file, "{row}").expect("the games file is written");
            }
        }

        let mut table: BTreeMap<(usize, usize), (u32, u32, u32)> = BTreeMap::new();
        let (mut wins, mut decided, mut seat_wins, mut unfinished, mut errors, mut decisions) = (0u32, 0u32, [0u32; 2], 0u32, 0u32, 0usize);
        for (game, played) in plan.iter().zip(&results) {
            let entry = table.entry(game.matchup).or_default();
            entry.2 += 1;
            decisions += played.steps;
            match played.winner {
                Some(w) => {
                    decided += 1;
                    entry.1 += 1;
                    seat_wins[w] += 1;
                    if w == game.a_seat {
                        wins += 1;
                        entry.0 += 1;
                    }
                }
                None if played.reason == "error" => errors += 1,
                None => unfinished += 1,
            }
        }
        println!();
        println!("{:<38} {:>7} {:>7} {:>16}", "matchup (A's deck vs B's deck)", "A wins", "rate", "95% CI");
        for ((a, b), (w, d, _)) in &table {
            let (lo, hi) = wilson(*w, *d);
            println!("{:<38} {:>3}/{:<3} {:>6.1}% {:>7.1}% to {:>5.1}%", format!("{} vs {}", labels[*a], labels[*b]), w, d, 100.0 * f64::from(*w) / f64::from((*d).max(1)), 100.0 * lo, 100.0 * hi);
        }
        let (lo, hi) = wilson(wins, decided);
        println!("{:<38} {:>3}/{:<3} {:>6.1}% {:>7.1}% to {:>5.1}%", "all", wins, decided, 100.0 * f64::from(wins) / f64::from(decided.max(1)), 100.0 * lo, 100.0 * hi);
        println!();
        println!("seat 1 won {}, seat 2 won {}; unfinished {unfinished}, errors {errors}", seat_wins[0], seat_wins[1]);
        let total = plan.len() as f64;
        println!("{:.2} games/s, {:.0} decisions/s in all, {:.2} games/s per thread ({elapsed:.1}s on {threads} threads)", total / elapsed, decisions as f64 / elapsed, total / elapsed / threads as f64);
        let searched = SEARCH_DECISIONS.load(Ordering::Relaxed);
        if searched > 0 {
            println!("{:.1} simulations per searched decision ({searched} decisions)", SEARCH_SIMS.load(Ordering::Relaxed) as f64 / searched as f64);
        }
    };
    rb_sim::on_big_stack(run);
}
