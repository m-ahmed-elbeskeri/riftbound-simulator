//! `rb-sim-bench [games=100] [seed=1] [maxSteps=4000]`: `sim/cli/bench-engine.ts`
//! in Rust, the same measure against the baseline in `plan/STATUS.md`: random
//! against random on the proper decks (every pairing, mirrors included), one
//! core, nothing logged. Reports games and decisions per second and how the
//! time splits between generating the legal moves and the rest.

//!
//! With `RB_SAMPLE=<out.txt>` it also profiles the run (`rb-bench`'s sampler, Windows only).

use std::time::{Duration, Instant};

#[cfg(windows)]
#[path = "../../../rb-bench/src/sampler.rs"]
#[allow(dead_code)]
mod sampler;

use rb_core::{mix, Rng};
use rb_sim::game::{decision_at, AGENT_SALT};
use rb_sim::{deal, on_big_stack, Agent, DeckSpec, Pool, RandomAgent};

fn median(xs: &[f64]) -> f64 {
    let mut sorted = xs.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted.get(sorted.len() / 2).copied().unwrap_or(0.0)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let number = |i: usize, default: i64| args.get(i).and_then(|s| s.parse().ok()).unwrap_or(default);
    let games = number(0, 100);
    let seed = number(1, 1);
    let max_steps = number(2, 4000) as usize;

    on_big_stack(move || {
        #[cfg(windows)]
        let sample = std::env::var("RB_SAMPLE").ok();
        #[cfg(windows)]
        let running = sample.as_ref().map(|_| sampler::start(sampler::this_thread(), 200_000));
        let pool = Pool::standard();
        let decks: Vec<&DeckSpec> = pool.proper_decks().values().collect();
        let mut agent = RandomAgent;
        let (mut decisions, mut candidates, mut unfinished, mut errors) = (0usize, 0usize, 0usize, 0usize);
        let mut legal = Duration::ZERO;
        let (mut game_ms, mut game_steps) = (Vec::new(), Vec::new());
        let t0 = Instant::now();

        for g in 0..games {
            let a = decks[g as usize % decks.len()];
            let b = decks[(g as usize / decks.len()) % decks.len()];
            let g0 = Instant::now();
            let game_seed = seed * 100_000 + g;
            let Ok(mut state) = deal(pool, a, b, game_seed, [None, None]) else {
                errors += 1;
                continue;
            };
            let mut r = Rng::new(i64::from(mix(game_seed, &[AGENT_SALT])));
            let mut step = 0;
            while step < max_steps && state.winner.is_none() {
                let l0 = Instant::now();
                let decision = decision_at(&state);
                legal += l0.elapsed();
                let Some(mut decision) = decision.filter(|d| !d.moves.is_empty()) else {
                    errors += 1;
                    break;
                };
                candidates += decision.moves.len();
                let pick = agent.choose(&state, decision.actor, &decision.moves, &mut r);
                let chosen = decision.moves.swap_remove(pick);
                state = chosen.into_outcome(&state).state;
                step += 1;
            }
            if state.winner.is_none() {
                unfinished += 1;
            }
            decisions += step;
            game_steps.push(step as f64);
            game_ms.push(g0.elapsed().as_secs_f64() * 1000.0);
        }

        let s = t0.elapsed().as_secs_f64();
        let legends: Vec<&str> = decks.iter().map(|d| d.legend.as_str()).collect();
        println!("random vs random, {games} games on {}, one core, seed {seed}", legends.join(", "));
        println!("  {:.2} games/s  {:.0} decisions/s  ({s:.1}s in all)", games as f64 / s, decisions as f64 / s);
        println!("  {:.0} decisions/game (median {}), {:.1} legal moves per decision", decisions as f64 / games as f64, median(&game_steps), candidates as f64 / decisions as f64);
        println!("  game time: median {:.0}ms, slowest {:.0}ms", median(&game_ms), game_ms.iter().copied().fold(0.0, f64::max));
        println!("  legal-move generation {:.0}% of the time", 100.0 * legal.as_secs_f64() / s);
        println!("  unfinished (hit {max_steps} decisions) {unfinished}, errors {errors}");
        #[cfg(windows)]
        if let (Some(running), Some(out)) = (running, &sample) {
            running.finish(out);
        }
    });
}
