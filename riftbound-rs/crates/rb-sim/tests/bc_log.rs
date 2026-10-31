//! Shards hold what happened (plan B4, `port/BC.md`). From a shard alone, seed and decks and
//! picks: the same game, the same observation at every decision, past the rows in use
//! included. `crates/rb-py/bc_log_test.py` holds the same against `VecEnv` from Python.

use rb_data::PlayerId;
use rb_sim::bc_log::{draw_pair, game_seed, log_games, read_shard, shard_paths, Columns, LogConfig};
use rb_sim::deck_pool::{self, Split};
use rb_sim::obs::{encode, ObsCards, ObsMemory, OwnedObs, TABLES};
use rb_sim::{on_big_stack, DeckSpec, Game, Pool, MAX_STEPS};

fn root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn config(out: &std::path::Path, spec: &str, games: usize, max_steps: usize, noise: f64) -> LogConfig {
    LogConfig { out: out.to_owned(), source: "test".to_owned(), spec: spec.to_owned(), base_seed: 7, first: 0, games, threads: 2, shard_games: 2, max_steps, noise, max_seconds: None, after: false }
}

/// Replay every game of a directory from its shard, comparing everything. Returns decisions.
fn replay_all(dir: &std::path::Path, base_seed: i64, max_steps: usize) -> usize {
    let pool = Pool::standard();
    let cards = ObsCards::standard();
    let mut checked = 0;
    for path in shard_paths(dir).unwrap() {
        let (header, columns) = read_shard(&path).unwrap();
        let mut offsets = vec![0usize; TABLES.len()];
        let games = header["games"].as_array().unwrap();
        let decks = header["decks"].as_array().unwrap();
        for (g, row) in games.iter().enumerate() {
            let index = row["index"].as_u64().unwrap() as usize;
            let seed = game_seed(base_seed, index, 0);
            assert_eq!(row["seed"].as_i64().unwrap(), seed);
            let spec: Vec<DeckSpec> = row["decks"].as_array().unwrap().iter().map(|d| DeckSpec::from_json(decks[d.as_u64().unwrap() as usize].as_str().unwrap()).unwrap()).collect();
            let mut game = Game::new(rb_sim::deal(pool, &spec[0], &spec[1], seed, [None, None]).unwrap(), max_steps);
            let mut memory = ObsMemory::new(cards, &game.state);
            let first = row["first"].as_u64().unwrap() as usize;
            let n = row["decisions"].as_u64().unwrap() as usize;
            let (mut live, mut logged) = (OwnedObs::default(), OwnedObs::default());
            for d in first..first + n {
                assert_eq!(columns.game[d] as usize, g);
                let decision = game.decision.as_ref().expect("the shard says the game goes on");
                assert_eq!(columns.actor[d], i8::from(decision.actor != PlayerId::P1));
                assert_eq!(columns.legal[d] as usize, decision.moves.len());
                assert_eq!(columns.step[d] as usize, game.steps);
                encode(cards, &game.state, decision.actor, &decision.moves, &memory, None, &mut live.view());
                columns.restore(d, &offsets, &mut logged);
                assert_eq!(live.bytes(), logged.bytes(), "game {g}, decision {d}");
                for (t, offset) in offsets.iter_mut().enumerate() {
                    *offset += columns.counts[d * TABLES.len() + t] as usize;
                }
                let prev = game.state.clone();
                game.apply(columns.pick[d] as usize);
                let events = std::mem::take(&mut game.last_events);
                memory.record(cards, &prev, &events, &game.state);
                checked += 1;
            }
            assert!(game.decision.is_none(), "the shard stops before the game does");
            let winner = game.state.winner.map(|p| usize::from(p != PlayerId::P1));
            assert_eq!(row["winner"].as_u64().map(|w| w as usize), winner);
            assert_eq!(row["reason"].as_str().unwrap(), game.end.as_ref().unwrap().reason.as_str());
            assert_eq!(row["steps"].as_u64().unwrap() as usize, game.steps);
            for d in first..first + n {
                let expect = winner.map_or(-1, |w| i8::from(w == columns.actor[d] as usize));
                assert_eq!(columns.result[d], expect);
            }
        }
        assert_eq!(header["decisions"].as_u64().unwrap() as usize, columns.len());
    }
    checked
}

fn draw(seed: i64) -> [DeckSpec; 2] {
    let list = deck_pool::specs(Split::Train).unwrap();
    draw_pair(&list, seed)
}

#[test]
fn a_shard_gives_back_the_games_random_agent() {
    on_big_stack(|| {
        let dir = std::env::temp_dir().join(format!("bc_log_random_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let c = config(&dir, "random", 3, MAX_STEPS, 0.0);
        let summary = log_games(&c, draw).unwrap();
        assert_eq!(summary.played, 3);
        assert_eq!(summary.dropped, 0);
        assert!(summary.decisions > 0);
        assert_eq!(replay_all(&dir, 7, MAX_STEPS) as u64, summary.decisions);
        // Started again it plays nothing, and with one more game it plays that one.
        assert_eq!(log_games(&c, draw).unwrap().played, 0);
        let more = config(&dir, "random", 4, MAX_STEPS, 0.0);
        assert_eq!(log_games(&more, draw).unwrap().played, 1);
        replay_all(&dir, 7, MAX_STEPS);
        std::fs::remove_dir_all(&dir).unwrap();
    });
}

#[test]
fn the_benchmark_network_picks_and_off_policy_moves_replay() {
    on_big_stack(|| {
        let spec = {
            let r = root();
            let r = r.display();
            format!("policy@value={r}/models/benchmark-v9/best-value.json;policy={r}/models/benchmark-v9/best-policy.json")
        };
        // Short in a debug build: the network is slow there, and a capped game is still a game.
        let steps = if cfg!(debug_assertions) { 12 } else { MAX_STEPS };
        let dir = std::env::temp_dir().join(format!("bc_log_policy_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let c = config(&dir, &spec, 1, steps, 0.0);
        let summary = log_games(&c, draw).unwrap();
        assert_eq!(summary.dropped, 0);
        assert_eq!(replay_all(&dir, 7, steps) as u64, summary.decisions);
        std::fs::remove_dir_all(&dir).unwrap();

        let dir = std::env::temp_dir().join(format!("bc_log_noise_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let c = config(&dir, &spec, 1, steps, 1.0);
        let summary = log_games(&c, draw).unwrap();
        assert_eq!(replay_all(&dir, 7, steps) as u64, summary.decisions);
        let (_, columns): (_, Columns) = read_shard(&shard_paths(&dir).unwrap()[0]).unwrap();
        assert!(columns.pick.iter().zip(&columns.label).any(|(p, l)| p != l), "every real decision was off-policy, so some differ from the bot's");
        std::fs::remove_dir_all(&dir).unwrap();
    });
}
