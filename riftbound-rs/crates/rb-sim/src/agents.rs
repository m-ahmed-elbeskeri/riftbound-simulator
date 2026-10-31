//! Agents: `sim/agents/index.ts`. Random, greedy, the policy network alone, and
//! Gumbel search; `mcts`, `expert`, `tree` and `oracle` are not ported, and
//! [`make_agent`] says so.
//!
//! Each consumes the game's one RNG exactly as the TypeScript does: a forced move
//! draws nothing, a greedy agent with no temperature and a policy agent never draw,
//! and a search draws one seed per decision. `tests/bots.rs` holds them to the same
//! picks in the same games.

use std::cell::Cell;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use rb_core::{shuffle, Rng};
use rb_data::{ActionResult, GameState, PlayerId, Str};
use rb_engine::actions::apply_action;
use rb_engine::state::player_key;

use crate::features::without_at_rest;
use crate::jsmath;
use crate::moves::{legal_moves, who_acts, Move, MoveKind};
use crate::nn::softmax;
use crate::policy::{best_of, load_policy, priors, PolicyModel, OWN_GOAL_PRIOR};
use crate::settle::settle;
use crate::value::{hand_tuned, load_model, value, ValueModel, DEFAULT_MODEL_PATH};

/// `Agent.lastSearch`: every move's feature row and the search's improved policy:
/// policy training data.
#[derive(Debug, Clone)]
pub struct LastSearch {
    pub rows: Vec<Vec<f64>>,
    pub target: Vec<f64>,
    pub q: Option<f64>,
}

/// Chooses among `legalMoves`, by index. Agents draw from the one RNG a game
/// has, shared by both seats and consumed in decision order (`port/RNG.md`
/// section 5).
pub trait Agent {
    fn name(&self) -> &str;
    fn choose(&mut self, state: &GameState, me: PlayerId, moves: &[Move], r: &mut Rng) -> usize;
    /// `lastValue`: the agent's own estimate of P(win) for `me` after its last choice.
    fn last_value(&self) -> Option<f64> {
        None
    }
    /// `lastSearch`: what its last search found, if it searched.
    fn last_search(&self) -> Option<&LastSearch> {
        None
    }
}

/// Uniform over moves, except that ending the turn or passing is only taken
/// when it comes up by chance against everything else: otherwise a random
/// player ends its turn every other action and no game develops.
#[derive(Debug, Clone, Copy, Default)]
pub struct RandomAgent;

impl Agent for RandomAgent {
    fn name(&self) -> &str {
        "random"
    }

    fn choose(&mut self, _state: &GameState, _me: PlayerId, moves: &[Move], r: &mut Rng) -> usize {
        let active: Vec<usize> = moves
            .iter()
            .enumerate()
            .filter(|(_, m)| !matches!(m.kind, MoveKind::Pass | MoveKind::Focus | MoveKind::EndTurn))
            .map(|(i, _)| i)
            .collect();
        // With no active move the `&&` stops before the 0.8 test: one draw, not two.
        if !active.is_empty() && r.next_f64() < 0.8 {
            return active[r.below(active.len())];
        }
        r.below(moves.len())
    }
}

/// `greedyAgent`: the move whose settled position the value model likes best.
#[derive(Debug, Clone)]
pub struct GreedyAgent {
    pub model: Arc<ValueModel>,
    /// Softmax sampling above 0: self-play needs variety.
    pub temp: f64,
    pub spec: String,
    last_value: Option<f64>,
}

impl GreedyAgent {
    pub fn new(model: Arc<ValueModel>, temp: f64, spec: impl Into<String>) -> GreedyAgent {
        GreedyAgent { model, temp, spec: spec.into(), last_value: None }
    }
}

impl Agent for GreedyAgent {
    fn name(&self) -> &str {
        &self.spec
    }

    fn choose(&mut self, state: &GameState, me: PlayerId, moves: &[Move], r: &mut Rng) -> usize {
        if moves.len() == 1 {
            return 0;
        }
        let scores: Vec<f64> = moves.iter().map(|m| value(&self.model, &settle(&m.next_state(state)), me)).collect();
        let mut best = 0;
        if self.temp > 0.0 {
            let mx = jsmath::max_of(&scores);
            let ws: Vec<f64> = scores.iter().map(|&s| jsmath::exp((s - mx) / self.temp)).collect();
            let mut sum = 0.0;
            for &w in &ws {
                sum += w;
            }
            let mut t = r.next_f64() * sum;
            best = ws.len() - 1;
            for (i, &w) in ws.iter().enumerate() {
                t -= w;
                if t <= 0.0 {
                    best = i;
                    break;
                }
            }
        } else {
            for i in 1..scores.len() {
                if scores[i] > scores[best] {
                    best = i;
                }
            }
        }
        self.last_value = Some(scores[best]);
        best
    }

    fn last_value(&self) -> Option<f64> {
        self.last_value
    }
}

/// `policyAgent`: the policy network alone, no search, just its favourite move.
#[derive(Debug, Clone)]
pub struct PolicyAgent {
    pub model: Arc<ValueModel>,
    pub policy: Option<Arc<PolicyModel>>,
    pub spec: String,
}

impl Agent for PolicyAgent {
    fn name(&self) -> &str {
        &self.spec
    }

    fn choose(&mut self, state: &GameState, me: PlayerId, moves: &[Move], _r: &mut Rng) -> usize {
        if moves.len() == 1 {
            return 0;
        }
        best_of(&priors(state, me, moves, self.policy.as_deref(), &self.model, OWN_GOAL_PRIOR).p)
    }
}

/// `determinize`: re-deal what `me` cannot see. The opponent's hand and deck are
/// pooled and shuffled back into the same sizes, and `me`'s own deck order is
/// shuffled. Deck contents stay known, as in a tournament where lists are public.
pub fn determinize(state: &GameState, me: PlayerId, r: &mut Rng) -> GameState {
    let mut next = state.clone();
    for p in state.turn_order.iter() {
        let key = player_key(p);
        let ps = &state.players[key];
        let mut updated = ps.clone();
        if *p == me {
            updated.main_deck = shuffle(&ps.main_deck, r).into();
            updated.rune_deck = shuffle(&ps.rune_deck, r).into();
        } else {
            let revealed = |id: &Str| state.revealed.contains(id);
            let known: Vec<Str> = ps.hand.iter().filter(|id| revealed(id)).copied().collect();
            let mut unknown: Vec<Str> = ps.hand.iter().filter(|id| !revealed(id)).copied().collect();
            unknown.extend(ps.main_deck.iter().copied());
            let mut dealt = shuffle(&unknown, r);
            let hand_size = ps.hand.len() - known.len();
            let rest = dealt.split_off(hand_size);
            let mut hand = known;
            hand.extend(dealt);
            updated.hand = hand.into();
            updated.main_deck = rest.into();
            updated.rune_deck = shuffle(&ps.rune_deck, r).into();
        }
        next.players.insert(key.into(), updated);
    }
    next
}

thread_local! {
    /// `ROLLOUT_SETTLE.on`: `settle=1` on a spec, while that agent chooses.
    static ROLLOUT_SETTLE: Cell<bool> = const { Cell::new(false) };
}

/// `rolloutPick`: playout move choice. Judged raw by default, so a reaction on the
/// chain has done nothing yet; with `settled`, once its chain and showdown settle.
fn rollout_pick(model: &ValueModel, state: &GameState, moves: &[Move], actor: PlayerId, r: &mut Rng, eps: f64, settled: bool) -> GameState {
    if moves.len() == 1 || r.next_f64() < eps {
        return moves[r.below(moves.len())].next_state(state);
    }
    let mut best: Option<GameState> = None;
    let mut best_v = -1.0;
    for m in moves {
        let next = m.next_state(state);
        let v = if settled { value(model, &settle(&next), actor) } else { value(model, &next, actor) };
        if v > best_v {
            best_v = v;
            best = Some(next);
        }
    }
    best.unwrap_or_else(|| moves[0].next_state(state))
}

/// The knobs of a look-ahead that `simulate` reads.
#[derive(Debug, Clone, Copy)]
struct Lookahead {
    depth: f64,
    eps: f64,
    net_rollout: bool,
    reply: bool,
}

/// `simulate`: play the candidate on a re-dealt board, let both sides play on with a
/// fast value-guided policy for `depth` turn changes, and score the position.
fn simulate(model: &ValueModel, rollout_model: &ValueModel, start: GameState, from: &GameState, me: PlayerId, mv: &Move, opts: &Lookahead, r: &mut Rng) -> f64 {
    let mut s = start;
    for a in &mv.actions {
        match apply_action(&s, a) {
            ActionResult::Ok(ok) => s = ok.state,
            // The re-deal can make a move impossible (it spent a card the guess put
            // elsewhere); judge it on the true next state instead.
            ActionResult::Rejected(_) => return value(model, &settle(&mv.next_state(from)), me),
        }
    }
    // `depth=0`: no playout at all. The value network judges the position the move
    // leads to, once its chain and any fight resolve.
    if opts.depth <= 0.0 {
        return value(model, &settle(&s), me);
    }
    let start_turn = s.turn.number;
    for _ in 0..80 {
        if s.winner.is_some() || (s.turn.number - start_turn) as f64 >= opts.depth {
            break;
        }
        let actor = who_acts(&s);
        let moves = legal_moves(&s, actor);
        if moves.is_empty() {
            break;
        }
        // Playouts with a small network use the cheap linear model; `rollout=1` plays
        // both sides with the full value network, and `reply=1` only the opponent,
        // judging each of its moves once the chain and any fight resolve. An entity
        // network has no `mlp`, so it judges every playout move itself.
        let opponent_reply = opts.reply && actor != me;
        let judge = if model.mlp.is_some() && !opts.net_rollout && !opponent_reply { rollout_model } else { model };
        s = rollout_pick(judge, &s, &moves, actor, r, opts.eps, opponent_reply || ROLLOUT_SETTLE.with(Cell::get));
    }
    value(model, &s, me)
}

/// Searched decisions and simulations run (`SEARCH_STATS`), for measuring what a time
/// budget buys. Across threads.
pub static SEARCH_DECISIONS: AtomicU64 = AtomicU64::new(0);
pub static SEARCH_SIMS: AtomicU64 = AtomicU64::new(0);

const C_VISIT: f64 = 50.0;
const C_SCALE: f64 = 0.1;

fn gumbel_noise(r: &mut Rng) -> f64 {
    let u = r.next_f64().max(1e-12).min(1.0 - 1e-12);
    -jsmath::log(-jsmath::log(u))
}

/// The options of `gumbelAgent`.
#[derive(Debug, Clone, Copy)]
pub struct GumbelOptions {
    pub sims: f64,
    pub m: f64,
    pub depth: f64,
    pub eps: f64,
    /// A time budget per decision, which makes it non-deterministic; only a budget
    /// that runs out changes anything.
    pub ms: f64,
    pub explore: bool,
    pub cheat: bool,
    pub net_rollout: bool,
    pub reply: bool,
}

/// `gumbelAgent`: Gumbel AlphaZero-style root search (Danihelka et al.): keep the
/// top-m moves by noise plus logit and run Sequential Halving, each round splitting
/// the budget over the survivors and dropping the weaker half.
#[derive(Debug, Clone)]
pub struct GumbelAgent {
    pub model: Arc<ValueModel>,
    pub rollout_model: Arc<ValueModel>,
    pub policy: Option<Arc<PolicyModel>>,
    pub opts: GumbelOptions,
    pub spec: String,
    last_value: Option<f64>,
    last_search: Option<LastSearch>,
}

impl GumbelAgent {
    pub fn new(model: Arc<ValueModel>, policy: Option<Arc<PolicyModel>>, opts: GumbelOptions, spec: impl Into<String>) -> GumbelAgent {
        GumbelAgent { model, rollout_model: Arc::new(hand_tuned()), policy, opts, spec: spec.into(), last_value: None, last_search: None }
    }
}

/// `Math.ceil(Math.log2(n))` for a count: exact, as `Math.log2` is on powers of two.
fn ceil_log2(n: usize) -> usize {
    n.max(1).next_power_of_two().trailing_zeros() as usize
}

impl Agent for GumbelAgent {
    fn name(&self) -> &str {
        &self.spec
    }

    fn choose(&mut self, state: &GameState, me: PlayerId, moves: &[Move], r: &mut Rng) -> usize {
        self.last_search = None;
        if moves.len() == 1 {
            return 0;
        }
        let opts = self.opts;
        let model = &*self.model;
        let lookahead = Lookahead { depth: opts.depth, eps: opts.eps, net_rollout: opts.net_rollout, reply: opts.reply };
        let found = priors(state, me, moves, self.policy.as_deref(), model, OWN_GOAL_PRIOR);
        let logits: Vec<f64> = found.p.iter().map(|&x| jsmath::log(if x > 1e-9 || x.is_nan() { x } else { 1e-9 })).collect();
        let g: Vec<f64> = moves.iter().map(|_| if opts.explore { gumbel_noise(r) } else { 0.0 }).collect();
        let mut n = vec![0u32; moves.len()];
        let mut w = vec![0.0f64; moves.len()];
        let parent_v = value(model, state, me);
        let q = |n: &[u32], w: &[f64], i: usize| if n[i] > 0 { w[i] / f64::from(n[i]) } else { parent_v };
        let sigma = |n: &[u32], qi: f64| (C_VISIT + f64::from(n.iter().copied().max().unwrap_or(0))) * C_SCALE * qi;
        let mut alive: Vec<usize> = (0..moves.len()).collect();
        alive.sort_by(|&a, &b| {
            let d = g[b] + logits[b] - (g[a] + logits[a]);
            d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        });
        alive.truncate(opts.m.min(moves.len() as f64).max(0.0) as usize);
        let rounds = ceil_log2(alive.len()).max(1);
        let started = Instant::now();
        let limit = opts.ms / 1000.0;
        let seed = (r.next_f64() * 2_147_483_648.0).floor() as i64;
        let mut sim: usize = 0;
        let mut round = 0;
        while round < rounds && alive.len() > 1 {
            let per = ((opts.sims / (rounds * alive.len()) as f64).floor()).max(1.0) as usize;
            for idx in 0..alive.len() {
                let i = alive[idx];
                for _ in 0..per {
                    if sim >= alive.len() && started.elapsed().as_secs_f64() > limit {
                        break;
                    }
                    let mut rr = Rng::new(seed + sim as i64 * 7919);
                    sim += 1;
                    let start = if opts.cheat { state.clone() } else { determinize(state, me, &mut rr) };
                    w[i] += simulate(model, &self.rollout_model, start, state, me, &moves[i], &lookahead, &mut rr);
                    n[i] += 1;
                }
            }
            alive.sort_by(|&a, &b| {
                let d = g[b] + logits[b] + sigma(&n, q(&n, &w, b)) - (g[a] + logits[a] + sigma(&n, q(&n, &w, a)));
                d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
            });
            let keep = alive.len().div_ceil(2).max(1);
            alive.truncate(keep);
            round += 1;
        }
        SEARCH_DECISIONS.fetch_add(1, Ordering::Relaxed);
        SEARCH_SIMS.fetch_add(sim as u64, Ordering::Relaxed);
        let chosen = alive[0];
        // Improved policy target over every move: unvisited moves get the "completed"
        // value (the parent's value estimate) in place of q.
        let completed: Vec<f64> = (0..moves.len()).map(|i| logits[i] + sigma(&n, q(&n, &w, i))).collect();
        let qc = q(&n, &w, chosen);
        self.last_search = Some(LastSearch { rows: found.rows, target: softmax(&completed), q: Some(qc) });
        self.last_value = Some(qc);
        chosen
    }

    fn last_value(&self) -> Option<f64> {
        self.last_value
    }

    fn last_search(&self) -> Option<&LastSearch> {
        self.last_search.as_ref()
    }
}

/// What `settle=1` and `rest=0` on a spec do around the agent's `choose`.
struct Wrapped {
    inner: Box<dyn Agent + Send>,
    settle: bool,
    raw: bool,
}

impl Agent for Wrapped {
    fn name(&self) -> &str {
        self.inner.name()
    }

    fn choose(&mut self, state: &GameState, me: PlayerId, moves: &[Move], r: &mut Rng) -> usize {
        struct Restore;
        impl Drop for Restore {
            fn drop(&mut self) {
                ROLLOUT_SETTLE.with(|c| c.set(false));
            }
        }
        let _restore = Restore;
        if self.settle {
            ROLLOUT_SETTLE.with(|c| c.set(true));
        }
        if self.raw {
            without_at_rest(|| self.inner.choose(state, me, moves, r))
        } else {
            self.inner.choose(state, me, moves, r)
        }
    }

    fn last_value(&self) -> Option<f64> {
        self.inner.last_value()
    }

    fn last_search(&self) -> Option<&LastSearch> {
        self.inner.last_search()
    }
}

/// `Number(v)` for the numbers a spec holds: NaN if it is not one, as in JavaScript.
fn js_number(text: Option<&str>) -> f64 {
    match text {
        None => f64::NAN,
        Some("") => 0.0,
        Some(v) => v.trim().parse().unwrap_or(f64::NAN),
    }
}

/// `makeAgent(spec, model)`: "random", "greedy", "greedy:temp=0.05",
/// "policy@value=a.json;policy=b.json", "gumbel:ms=2200,sims=96@value=a.json;policy=b.json".
/// A trailing `@path` gives the agent its own value model. Paths are relative to the
/// working directory, as in TypeScript. `model` is what stands in without one (the
/// default is `models/value.json`).
pub fn make_agent(spec: &str, model: Option<Arc<ValueModel>>) -> Result<Box<dyn Agent + Send>, String> {
    let mut parts = spec.split('@');
    let body = parts.next().unwrap_or("");
    let at = parts.next();
    let mut model = model;
    let mut policy_path = "models/policy.json".to_owned();
    if let Some(at) = at {
        for part in at.split(';') {
            if let Some(path) = part.strip_prefix("policy=") {
                policy_path = path.to_owned();
            } else {
                model = Some(load_model(part.strip_prefix("value=").unwrap_or(part))?);
            }
        }
    }
    let (kind, arg_text) = body.split_once(':').map_or((body, ""), |(k, a)| (k, a.split(':').next().unwrap_or("")));
    let mut args: Vec<(&str, f64)> = Vec::new();
    for kv in arg_text.split(',').filter(|kv| !kv.is_empty()) {
        let mut pair = kv.split('=');
        let k = pair.next().unwrap_or("");
        let v = js_number(pair.next());
        // `Object.fromEntries`: a later repeat of a key wins.
        match args.iter_mut().find(|x| x.0 == k) {
            Some(slot) => slot.1 = v,
            None => args.push((k, v)),
        }
    }
    let arg = |key: &str| args.iter().find(|x| x.0 == key).map(|x| x.1);
    let loaded = match model {
        Some(m) => m,
        None => load_model(DEFAULT_MODEL_PATH)?,
    };
    // `hold=0`: judge positions without the hold-threat check (A/B tests).
    let m = if arg("hold") == Some(0.0) {
        let mut copy = (*loaded).clone();
        copy.hold_check = false;
        Arc::new(copy)
    } else {
        loaded
    };
    let agent: Box<dyn Agent + Send> = match kind {
        "random" => Box::new(RandomAgent),
        "greedy" => Box::new(GreedyAgent::new(m, arg("temp").unwrap_or(0.0), spec)),
        "policy" => Box::new(PolicyAgent { model: m, policy: load_policy(&policy_path)?, spec: spec.to_owned() }),
        "gumbel" => {
            let opts = GumbelOptions {
                sims: arg("sims").unwrap_or(48.0),
                m: arg("m").unwrap_or(8.0),
                depth: arg("depth").unwrap_or(2.0),
                eps: arg("eps").unwrap_or(0.1),
                ms: arg("ms").unwrap_or(1500.0),
                explore: arg("explore").unwrap_or(0.0) > 0.0,
                cheat: arg("cheat").unwrap_or(0.0) > 0.0,
                net_rollout: arg("rollout").unwrap_or(0.0) > 0.0,
                reply: arg("reply").unwrap_or(0.0) > 0.0,
            };
            Box::new(GumbelAgent::new(m, load_policy(&policy_path)?, opts, spec))
        }
        "mcts" | "expert" | "tree" | "oracle" => return Err(format!("agent '{spec}': {kind} is not ported to Rust (port/SIM.md)")),
        _ => return Err(format!("unknown agent '{spec}' (try random, greedy, greedy:temp=0.05, policy@..., gumbel:sims=96@...)")),
    };
    let settle_on = arg("settle") == Some(1.0);
    let raw = arg("rest") == Some(0.0);
    Ok(if settle_on || raw { Box::new(Wrapped { inner: agent, settle: settle_on, raw }) } else { agent })
}
