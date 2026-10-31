//! `rb-bc-log play --spec <agent> --out <dir> --games 1000 [--source policy] [--seed 1]
//! [--first 0] [--decks pool] [--threads 8] [--shard-games 250] [--noise 0.0] [--max-seconds N]`
//!
//! `rb-bc-log expert --sources models/expert/sources.json --out <dir> [--log runs/human/games.jsonl]`
//!
//! Games with a Rust bot in both seats, or the expert games replayed, written as shards
//! (`port/BC.md`, plan B4). Run from the repository root: paths in a spec are relative. A
//! run started again skips the slots its directory already holds.

use std::path::Path;

use rb_sim::bc_expert::write_expert;
use rb_sim::bc_log::{draw_pair, log_games, LogConfig, DEFAULT_MAX_STEPS};
use rb_sim::deck_pool::{self, Split};
use rb_sim::{DeckSpec, Pool};

fn decks_named(name: &str) -> Result<Vec<DeckSpec>, String> {
    match name {
        "pool" => deck_pool::specs(Split::Train),
        "exam" => deck_pool::specs(Split::Exam),
        list => list
            .split(',')
            .map(|alias| match Pool::standard().proper_deck(alias) {
                Some(spec) => Ok(spec.clone()),
                None => DeckSpec::load(alias),
            })
            .collect(),
    }
}

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let command = argv.first().map(String::as_str).unwrap_or("");
    let arg = |key: &str| argv.iter().position(|a| a == key).and_then(|i| argv.get(i + 1)).map(String::as_str);
    let number = |key: &str, default: i64| arg(key).and_then(|v| v.parse().ok()).unwrap_or(default);
    let die = |message: String| -> ! {
        eprintln!("{message}");
        std::process::exit(2);
    };
    let Some(out) = arg("--out") else { die("--out <dir> is required".to_owned()) };
    std::panic::set_hook(Box::new(|_| {}));
    match command {
        "play" => {
            let Some(spec) = arg("--spec") else { die("--spec <agent> is required".to_owned()) };
            let source = arg("--source").unwrap_or_else(|| spec.split(['@', ':']).next().unwrap_or("bot")).to_owned();
            let config = LogConfig {
                out: out.into(),
                source,
                spec: spec.to_owned(),
                base_seed: number("--seed", 1),
                first: number("--first", 0) as usize,
                games: number("--games", 100) as usize,
                threads: number("--threads", 8) as usize,
                shard_games: number("--shard-games", 250) as usize,
                max_steps: DEFAULT_MAX_STEPS,
                noise: arg("--noise").and_then(|v| v.parse().ok()).unwrap_or(0.0),
                max_seconds: arg("--max-seconds").and_then(|v| v.parse().ok()),
                after: argv.iter().any(|a| a == "--after"),
            };
            let list = decks_named(arg("--decks").unwrap_or("pool")).unwrap_or_else(|e| die(e));
            let summary = log_games(&config, |seed| draw_pair(&list, seed)).unwrap_or_else(|e| die(e));
            println!("{} games played ({} already there, {} dropped on an engine error), {} decisions, {:.0} MB raw, {:.0} MB on disk, {:.2} games/s ({:.0}s on {} threads)", summary.played, summary.skipped, summary.dropped, summary.decisions, summary.raw_bytes as f64 / 1e6, summary.disk_bytes as f64 / 1e6, summary.played as f64 / summary.seconds, summary.seconds, config.threads);
        }
        "expert" => {
            let sources = arg("--sources").unwrap_or("models/expert/sources.json").to_owned();
            let log = arg("--log").map(str::to_owned);
            let out = out.to_owned();
            let results = rb_sim::on_big_stack(move || write_expert(Pool::standard(), Path::new(&sources), Path::new(&out), log.as_deref().map(Path::new))).unwrap_or_else(|e| die(e));
            let (mut decisions, mut before, mut unmatched, mut diverged, mut differ, mut failed) = (0, 0, 0, 0, 0, 0);
            for r in &results {
                decisions += r.decisions;
                before += r.before_rejection;
                differ += usize::from(r.differs_at.is_some());
                unmatched += r.unmatched;
                diverged += usize::from(r.diverged.is_some());
                failed += usize::from(r.failed.is_some());
                let end = r.diverged.as_ref().map_or_else(String::new, |(at, why)| format!(", stopped at move {at}: {why}"));
                let failure = r.failed.as_ref().map_or_else(String::new, |why| format!(", never started: {why}"));
                let at = r.differs_at.map_or_else(String::new, |at| format!(", options differ from move {at}"));
                println!("{}: {} of {} moves kept, {} before a rejection, {} unmatched{at}{end}{failure}", r.seed, r.decisions, r.moves, r.before_rejection, r.unmatched);
            }
            println!("{} games: {decisions} decisions kept, {before} before a rejection, {unmatched} unmatched, {differ} with options differing from the log, {diverged} stopped part way, {failed} never started", results.len());
        }
        _ => die("rb-bc-log play ... or rb-bc-log expert ...".to_owned()),
    }
}
