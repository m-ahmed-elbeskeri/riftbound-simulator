//! Play-time search around the network (plan/PLAN.md B6).
//!
//! For each decision: sample `worlds` fillings of what the seat cannot see (`world.rs`),
//! run pUCT in each with the network's priors and values (`tree.rs`), if asked solve a payoff
//! table at a chain or a showdown (`regret.rs`), stop the opponent's side after a surprising card,
//! average what the worlds would play, and play the best of that.
//!
//! **The network stays in Python.** A [`SearchJob`] holds any number of decisions at once
//! and goes in rounds: [`SearchJob::advance`] runs every tree on worker threads until each
//! needs the network or has spent its budget, and hands back one list of observations;
//! [`SearchJob::answer`] takes what the network said. Nothing waits on a thread, so a
//! batch covers every world of every game, and a position asked about by two worlds or
//! seen before is asked once: its observation is the key of a table for the decision.
//!
//! **Deterministic at a fixed simulation count.** A tree's next step depends only on its
//! world and on what the network has said, and that table only changes between rounds,
//! so the number of threads and their timing change nothing. `ms` does change things: it
//! is checked between rounds, and a time cap does not carry over between machines
//! (`plan/STATUS.md`, A8), so every strength measurement names `sims`.
//!
//! **No hidden information.** `world.rs`'s first step throws away what the seat cannot
//! see, and everything here is built from what is left. The real state is read for one
//! thing more: the observation of the real decision, which is what the seat sees anyway.
//! `tests/search_leak.rs` changes only secrets and requires the same visit counts.

pub mod fxhash;
pub mod regret;
pub mod tree;
pub mod world;

use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use rb_core::mix;
use rb_data::{FxBuild, GameState, PlayerId};

use crate::game::{decision_at, panic_text};
use crate::moves::Move;
use crate::obs::{encode_with, ObsCards, ObsMemory, OwnedObs, T_ACTION};
use crate::BIG_STACK;

pub use tree::{Eval, WorldStats};
pub use world::{sample_world, skeleton, Heads, HiddenSlot, Skeleton, World};

use tree::{action_rows, obs_key, Cache, Ctx, WorldTree};

/// A world's seed from the decision's.
pub const WORLD_SALT: i64 = 0x70d1;

/// Where the cards of a world come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sampler {
    /// Everything consistent with what has been seen, none favoured beyond `randomDeck`'s recipe.
    Uniform,
    /// The hidden-card and decklist heads, within the same limits.
    Heads,
}

/// What a search may spend and how it weighs things.
#[derive(Debug, Clone)]
pub struct SearchSettings {
    /// Simulations per decision, over all its worlds. The root's own evaluation is free.
    pub sims: usize,
    pub worlds: usize,
    pub c_puct: f64,
    /// How far below the network's value an unvisited move reads.
    pub fpu: f64,
    /// Moves that show a private card and that the network gave under this end the
    /// opponent's side of the search there. 0 turns the rule off.
    pub surprise: f64,
    /// Options per side at a simultaneous moment. 0, the default, turns payoff tables
    /// off: on what has been measured they gain nothing (`plan/STATUS.md`, B6).
    pub table: usize,
    pub rm_iterations: usize,
    /// A time cap per decision, milliseconds, 0 for none. Not deterministic.
    pub ms: f64,
    pub sampler: Sampler,
    /// Share a node between lines that reach one position (the position hash table).
    pub transpositions: bool,
    /// Fill the after-state tables, for a network that reads them (`obs/after.rs`).
    pub after: bool,
    pub threads: usize,
}

impl Default for SearchSettings {
    fn default() -> Self {
        SearchSettings { sims: 64, worlds: 16, c_puct: 1.5, fpu: 0.0, surprise: 0.65, table: 0, rm_iterations: 64, ms: 0.0, sampler: Sampler::Uniform, transpositions: true, after: false, threads: 4 }
    }
}

/// One decision to search.
#[derive(Debug, Clone)]
pub struct SearchInput {
    pub state: GameState,
    pub me: PlayerId,
    pub moves: Vec<Move>,
    pub memory: ObsMemory,
    /// Every world's seed comes from this.
    pub seed: i64,
}

/// What the network is being asked: `obs`, for the decision `game` of the job.
pub struct Request {
    pub game: usize,
    pub key: u128,
    pub obs: Box<OwnedObs>,
    /// How many of its logits are moves.
    pub moves: usize,
}

/// The answer for one decision.
#[derive(Debug, Clone, Default)]
pub struct SearchResult {
    pub pick: usize,
    /// Visits per move of the real list, over all worlds.
    pub visits: Vec<u64>,
    /// What the worlds would play, averaged, per move.
    pub policy: Vec<f64>,
    /// Mean P(win) over the visits of each move, or 0 where none.
    pub q: Vec<f64>,
    /// The network's policy at the real decision.
    pub prior: Vec<f64>,
    /// The network's P(win) at the real decision.
    pub root_value: f64,
    /// Visits per world and move, for the tests.
    pub world_visits: Vec<Vec<u32>>,
    pub worlds: usize,
    pub rounds: u64,
    pub table_root: bool,
    pub stats: WorldStats,
    pub build_ns: u64,
}

fn add_stats(sum: &mut WorldStats, one: &WorldStats) {
    sum.sims += one.sims;
    sum.evals_asked += one.evals_asked;
    sum.cache_hits += one.cache_hits;
    sum.transpositions += one.transpositions;
    sum.nodes += one.nodes;
    sum.cuts += one.cuts;
    sum.horizon_leaves += one.horizon_leaves;
    sum.terminals += one.terminals;
    sum.table_nodes += one.table_nodes;
    sum.errors += one.errors;
    if sum.first_error.is_none() {
        sum.first_error = one.first_error.clone();
    }
    sum.root_mismatch |= one.root_mismatch;
    sum.unmatched_moves += one.unmatched_moves;
    sum.engine_ns += one.engine_ns;
    sum.encode_ns += one.encode_ns;
    sum.tree_ns += one.tree_ns;
}

/// The heads' answer for a decision, until its worlds are built.
#[derive(Debug, Clone, Default)]
struct OwnedHeads {
    hidden: Vec<f32>,
    hidden_rows: usize,
    cards: usize,
    deck: Vec<f32>,
}

/// What every tree of one decision reads.
struct Shared {
    me: PlayerId,
    horizon: i64,
    real_rows: Vec<Vec<i16>>,
    real_key: u128,
    n_moves: usize,
    cache: Cache,
    heads: Option<OwnedHeads>,
    real_logits: Vec<f32>,
    real_value: f32,
    seed: i64,
    build_ns: u64,
    world_errors: u64,
    first_world_error: Option<String>,
    started: Instant,
    rounds: u64,
    stopped: bool,
}

struct GameSearch {
    input: Option<SearchInput>,
    shared: Shared,
    worlds: Vec<WorldTree>,
    /// One legal move, or none: nothing to search.
    trivial: bool,
    pick_override: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Roots,
    AwaitingRoots,
    Build,
    Rounds,
    Done,
}

/// Any number of decisions being searched together. See the module's top.
pub struct SearchJob {
    settings: SearchSettings,
    games: Vec<GameSearch>,
    stage: Stage,
    requests: Vec<Request>,
    /// Time inside `advance`, on the caller's clock.
    pub wall_ns: u64,
    pub requests_total: u64,
    pub batches: u64,
}

fn par_for<T: Send>(threads: usize, items: Vec<T>, work: impl Fn(T) + Sync) {
    let threads = threads.min(items.len()).max(1);
    let queue = Mutex::new(items.into_iter());
    std::thread::scope(|scope| {
        for _ in 0..threads {
            std::thread::Builder::new()
                .stack_size(BIG_STACK)
                .spawn_scoped(scope, || loop {
                    let next = queue.lock().expect("a worker never panics holding the queue").next();
                    match next {
                        Some(item) => work(item),
                        None => break,
                    }
                })
                .expect("a worker thread starts");
        }
    });
}

impl SearchJob {
    pub fn new(settings: SearchSettings, inputs: Vec<SearchInput>) -> SearchJob {
        let games = inputs
            .into_iter()
            .map(|input| {
                // The end of the opponent's next turn; their turn now counts as that one.
                let turn = &input.state.turn;
                let horizon = turn.number + if turn.player == input.me { 2 } else { 1 };
                let shared = Shared {
                    me: input.me,
                    horizon,
                    real_rows: Vec::new(),
                    real_key: 0,
                    n_moves: input.moves.len(),
                    cache: Cache::default(),
                    heads: None,
                    real_logits: Vec::new(),
                    real_value: 0.0,
                    seed: input.seed,
                    build_ns: 0,
                    world_errors: 0,
                    first_world_error: None,
                    started: Instant::now(),
                    rounds: 0,
                    stopped: false,
                };
                let trivial = input.moves.len() <= 1;
                GameSearch { input: Some(input), shared, worlds: Vec::new(), trivial, pick_override: None }
            })
            .collect();
        SearchJob { settings, games, stage: Stage::Roots, requests: Vec::new(), wall_ns: 0, requests_total: 0, batches: 0 }
    }

    /// True if the next requests are the real decisions' roots, which take [`SearchJob::set_heads`].
    pub fn at_roots(&self) -> bool {
        self.stage == Stage::AwaitingRoots
    }

    pub fn wants_heads(&self) -> bool {
        self.settings.sampler == Sampler::Heads
    }

    /// Run until the network is needed. The list is empty when the job is done.
    pub fn advance(&mut self) -> &[Request] {
        let started = Instant::now();
        self.requests.clear();
        if self.stage == Stage::Roots {
            self.encode_roots();
            self.stage = Stage::AwaitingRoots;
            if self.requests.is_empty() {
                self.stage = Stage::Done;
            }
        } else {
            if self.stage == Stage::AwaitingRoots || self.stage == Stage::Build {
                self.build_worlds();
                self.stage = Stage::Rounds;
            }
            if self.stage == Stage::Rounds {
                self.round();
                if self.requests.is_empty() {
                    self.stage = Stage::Done;
                }
            }
        }
        self.wall_ns += started.elapsed().as_nanos() as u64;
        self.requests_total += self.requests.len() as u64;
        self.batches += u64::from(!self.requests.is_empty());
        &self.requests
    }

    /// The requests from the last [`SearchJob::advance`].
    pub fn requests(&self) -> &[Request] {
        &self.requests
    }

    fn encode_roots(&mut self) {
        let table = ObsCards::standard();
        let with_after = self.settings.after;
        let done: Mutex<Vec<(usize, Request, Vec<Vec<i16>>)>> = Mutex::new(Vec::new());
        let items: Vec<(usize, &GameSearch)> = self.games.iter().enumerate().filter(|(_, g)| !g.trivial).collect();
        par_for(self.settings.threads, items, |(at, game)| {
            let input = game.input.as_ref().expect("not started");
            let mut obs = Box::<OwnedObs>::default();
            encode_with(table, &input.state, input.me, &input.moves, &input.memory, None, with_after, &mut obs.view());
            let rows = action_rows(&obs);
            let key = obs_key(&obs);
            let moves = obs.present(T_ACTION);
            done.lock().expect("a worker never panics holding the list").push((at, Request { game: at, key, obs, moves }, rows));
        });
        let mut done = done.into_inner().expect("no worker panicked");
        done.sort_by_key(|row| row.0);
        for (at, request, rows) in done {
            let shared = &mut self.games[at].shared;
            shared.real_rows = rows;
            shared.real_key = request.key;
            self.requests.push(request);
        }
    }

    /// What the network said of request `at`: one logit per move at least, and the value.
    pub fn answer(&mut self, at: usize, logits: &[f32], value: f32) {
        let request = &self.requests[at];
        let moves = request.moves.min(logits.len());
        let eval = Eval { logits: logits[..moves].to_vec(), value };
        let shared = &mut self.games[request.game].shared;
        if self.stage == Stage::AwaitingRoots {
            shared.real_logits.clone_from(&eval.logits);
            shared.real_value = value;
        }
        shared.cache.insert(request.key, Arc::new(eval));
    }

    /// The heads at the real decision of request `at`. Asked for only with [`Sampler::Heads`].
    pub fn set_heads(&mut self, at: usize, hidden: &[f32], hidden_rows: usize, cards: usize, deck: &[f32]) {
        let game = self.requests[at].game;
        self.games[game].shared.heads = Some(OwnedHeads { hidden: hidden.to_vec(), hidden_rows, cards, deck: deck.to_vec() });
    }

    fn build_worlds(&mut self) {
        let settings = &self.settings;
        let items: Vec<&mut GameSearch> = self.games.iter_mut().filter(|g| !g.trivial).collect();
        par_for(settings.threads, items, |game| {
            let started = Instant::now();
            let input = game.input.take().expect("built once");
            let sk = catch_unwind(AssertUnwindSafe(|| skeleton(&input.state, input.me, &input.memory)));
            let sk = match sk {
                Ok(sk) => sk,
                Err(payload) => {
                    game.shared.world_errors += settings.worlds as u64;
                    game.shared.first_world_error = Some(panic_text(&*payload));
                    return;
                }
            };
            // Nothing of the real state from here on.
            drop(input);
            let n = settings.worlds;
            for w in 0..n {
                let seed = i64::from(mix(game.shared.seed, &[WORLD_SALT, w as i64]));
                let budget = settings.sims / n.max(1) + usize::from(w < settings.sims % n.max(1));
                let heads = if settings.sampler == Sampler::Heads {
                    game.shared.heads.as_ref().map(|h| Heads { hidden: &h.hidden, hidden_rows: h.hidden_rows, cards: h.cards, deck: &h.deck })
                } else {
                    None
                };
                let tree = catch_unwind(AssertUnwindSafe(|| {
                    let world = sample_world(&sk, seed, heads.as_ref());
                    let decision = decision_at(&world.state).expect("a sampled world has a decision");
                    assert!(decision.actor == sk.me, "a sampled world changed who decides");
                    WorldTree::new(world.state, world.memory, decision.actor, decision.moves, budget, settings.transpositions)
                }));
                match tree {
                    Ok(tree) => game.worlds.push(tree),
                    Err(payload) => {
                        game.shared.world_errors += 1;
                        if game.shared.first_world_error.is_none() {
                            game.shared.first_world_error = Some(panic_text(&*payload));
                        }
                    }
                }
            }
            game.shared.heads = None;
            game.shared.build_ns = started.elapsed().as_nanos() as u64;
        });
    }

    fn round(&mut self) {
        let settings = &self.settings;
        let table = ObsCards::standard();
        for game in self.games.iter_mut().filter(|g| !g.trivial) {
            if settings.ms > 0.0 && !game.shared.stopped && game.shared.rounds > 0 && game.shared.started.elapsed().as_secs_f64() * 1000.0 > settings.ms {
                game.worlds.iter_mut().for_each(WorldTree::stop);
                game.shared.stopped = true;
            }
            game.shared.rounds += 1;
        }
        let mut items: Vec<(&Shared, &mut WorldTree)> = Vec::new();
        for game in self.games.iter_mut().filter(|g| !g.trivial) {
            let GameSearch { shared, worlds, .. } = game;
            let shared = &*shared;
            items.extend(worlds.iter_mut().filter(|w| !w.finished()).map(|w| (shared, w)));
        }
        par_for(settings.threads, items, |(shared, world)| {
            let deadline = (settings.ms > 0.0).then(|| shared.started + std::time::Duration::from_secs_f64(settings.ms / 1000.0));
            let ctx = Ctx { settings, cache: &shared.cache, me: shared.me, horizon: shared.horizon, table, real_rows: &shared.real_rows, real_key: shared.real_key, deadline };
            world.step(&ctx);
        });
        // In a fixed order, so a batch does not depend on which thread finished first.
        for (at, game) in self.games.iter_mut().enumerate() {
            let mut asked: HashSet<u128, FxBuild> = HashSet::default();
            for world in game.worlds.iter_mut() {
                if let Some((key, obs)) = world.request.take() {
                    if asked.insert(key) {
                        let moves = obs.present(T_ACTION);
                        self.requests.push(Request { game: at, key, obs, moves });
                    }
                }
            }
        }
    }

    /// The results, in the order of the inputs. Worlds that failed are left out and
    /// counted; with no world at all, the network's own favourite is played.
    pub fn results(&self) -> Vec<SearchResult> {
        let table = ObsCards::standard();
        self.games
            .iter()
            .map(|game| {
                if game.trivial {
                    return SearchResult { pick: 0, ..SearchResult::default() };
                }
                let shared = &game.shared;
                let n = shared.n_moves;
                let ctx = Ctx { settings: &self.settings, cache: &shared.cache, me: shared.me, horizon: shared.horizon, table, real_rows: &shared.real_rows, real_key: shared.real_key, deadline: None };
                let mut out = SearchResult { visits: vec![0; n], policy: vec![0.0; n], q: vec![0.0; n], prior: vec![0.0; n], rounds: shared.rounds, build_ns: shared.build_ns, ..SearchResult::default() };
                // The network's own view of the real decision.
                let top = shared.real_logits.iter().fold(f32::NEG_INFINITY, |a, &b| a.max(b));
                let mut sum = 0.0;
                for (i, &x) in shared.real_logits.iter().enumerate() {
                    out.prior[i] = (f64::from(x) - f64::from(top)).exp();
                    sum += out.prior[i];
                }
                out.prior.iter_mut().for_each(|p| *p = if sum > 0.0 { *p / sum } else { 0.0 });
                out.root_value = 1.0 / (1.0 + (-f64::from(shared.real_value)).exp());
                let mut wins = vec![0.0; n];
                let mut counted = 0usize;
                for world in &game.worlds {
                    add_stats(&mut out.stats, &world.stats);
                    let (visits, world_wins) = world.root_visits(n);
                    for i in 0..n {
                        out.visits[i] += u64::from(visits[i]);
                        wins[i] += world_wins[i];
                    }
                    out.world_visits.push(visits);
                    if world.root_expanded() {
                        let policy = world.root_policy(n, &ctx);
                        for i in 0..n {
                            out.policy[i] += policy[i];
                        }
                        counted += 1;
                        out.table_root |= world.root_is_table();
                    }
                }
                out.stats.errors += shared.world_errors;
                if out.stats.first_error.is_none() {
                    out.stats.first_error.clone_from(&shared.first_world_error);
                }
                out.worlds = counted;
                if counted > 0 {
                    out.policy.iter_mut().for_each(|p| *p /= counted as f64);
                } else {
                    out.policy.clone_from(&out.prior);
                }
                for i in 0..n {
                    if out.visits[i] > 0 {
                        out.q[i] = wins[i] / out.visits[i] as f64;
                    }
                }
                // The best on average; what the network preferred breaks a tie, then order.
                let mut best = 0usize;
                for i in 1..n {
                    let better = out.policy[i] > out.policy[best] || (out.policy[i] == out.policy[best] && out.prior[i] > out.prior[best]);
                    if better {
                        best = i;
                    }
                }
                out.pick = game.pick_override.unwrap_or(best);
                out
            })
            .collect()
    }

    /// For the tests, over all worlds: (nodes never to be searched past, how many of those
    /// were, nodes searched on or past the horizon).
    pub fn audit(&self) -> (u64, u64, u64) {
        let mut sum = (0, 0, 0);
        for game in &self.games {
            for world in &game.worlds {
                let (a, b, c) = world.audit(game.shared.horizon);
                sum = (sum.0 + a, sum.1 + b, sum.2 + c);
            }
        }
        sum
    }

    /// Run to the end with `eval` answering, one request at a time: for tests and for
    /// anything off the batch path. `eval` also fills in the heads when they are asked for.
    pub fn run_with(&mut self, eval: &mut dyn FnMut(&Request) -> Eval, heads: &mut dyn FnMut(&Request) -> Option<(Vec<f32>, usize, usize, Vec<f32>)>) -> Vec<SearchResult> {
        loop {
            let n = self.advance().len();
            if n == 0 {
                break;
            }
            for at in 0..n {
                let (answer, head) = {
                    let request = &self.requests()[at];
                    let answer = eval(request);
                    let head = if self.at_roots() && self.wants_heads() { heads(request) } else { None };
                    (answer, head)
                };
                self.answer(at, &answer.logits, answer.value);
                if let Some((hidden, rows, cards, deck)) = head {
                    self.set_heads(at, &hidden, rows, cards, &deck);
                }
            }
        }
        self.results()
    }
}
