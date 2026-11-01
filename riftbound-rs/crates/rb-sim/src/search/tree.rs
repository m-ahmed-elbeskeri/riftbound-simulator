//! One world's search tree: pUCT with the network's priors and values (plan/PLAN.md B6,
//! step 2), a table of positions, payoff tables at simultaneous moments (step 3), and
//! the cut after a surprising action (step 4).
//!
//! No RNG anywhere in here: which position a simulation reaches depends only on the
//! tree and what the network said. A world advances until it needs the network for a
//! position nobody has asked about, and parks there. That is what makes the search
//! deterministic with threads: nothing a thread does depends on another's timing.

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;
use std::time::Instant;

use rb_data::{Action, FxBuild, GameState, IndexMap, PlayerId, Shared, Str};
use rb_engine::state::player_key;

use super::fxhash::Fx128;
use super::regret::{regret_match, Solved};
use super::SearchSettings;
use crate::game::{decision_at, panic_text, MAX_STEPS};
use crate::moves::Move;
use crate::obs::{encode_with, ObsCards, ObsMemory, OwnedObs, TABLES, T_ACTION};

/// What the network said of a position, as it said it.
#[derive(Debug, Clone)]
pub struct Eval {
    /// One logit per legal move, up to `ACTION_CAP`.
    pub logits: Vec<f32>,
    /// The deciding seat's win probability, as a logit.
    pub value: f32,
}

pub(super) type Cache = HashMap<u128, Arc<Eval>, FxBuild>;

/// What every world of one decision shares and only reads while a round runs.
pub(super) struct Ctx<'a> {
    pub settings: &'a SearchSettings,
    pub cache: &'a Cache,
    pub me: PlayerId,
    /// A node on this turn number or later is not searched past: the end of the
    /// opponent's next turn.
    pub horizon: i64,
    pub table: &'static ObsCards,
    /// The action rows of the real decision, so a world's moves can be told apart
    /// the way the seat tells them apart.
    pub real_rows: &'a [Vec<i16>],
    pub real_key: u128,
    /// From a time cap: a tree can spin on positions already known, asking nobody.
    pub deadline: Option<Instant>,
}

/// What a simulation path costs, and what happened along it.
#[derive(Debug, Clone, Default)]
pub struct WorldStats {
    pub sims: u64,
    pub evals_asked: u64,
    pub cache_hits: u64,
    pub transpositions: u64,
    pub nodes: u64,
    pub cuts: u64,
    pub horizon_leaves: u64,
    pub terminals: u64,
    pub table_nodes: u64,
    pub errors: u64,
    pub first_error: Option<String>,
    /// The world's root read differently from the real one. Should never happen: it
    /// would mean an observation depends on something the worlds change.
    pub root_mismatch: bool,
    pub unmatched_moves: u64,
    pub engine_ns: u64,
    pub encode_ns: u64,
    pub tree_ns: u64,
}

#[derive(Debug, Clone)]
struct Edge {
    mv: u32,
    prior: f64,
    n: u32,
    /// Sum of P(`me` wins) over the simulations through this edge.
    w: f64,
    child: Option<u32>,
    dead: bool,
    /// Taking this reveals a card the network gave under `surprise`.
    surprise: bool,
    key: u64,
    /// At the root, which move of the real decision this is.
    real: Option<u32>,
}

struct Node {
    state: GameState,
    memory: ObsMemory,
    actor: PlayerId,
    moves: Vec<Move>,
    edges: Vec<Edge>,
    /// Visits through this node's edges.
    n: u32,
    /// The network's P(`me` wins) here.
    net_me: f64,
    expanded: bool,
    /// Evaluated and never searched past: past the horizon, or after a surprise.
    leaf_only: bool,
    terminal: Option<f64>,
    /// Edges of a payoff table's rows, best prior first: a simultaneous moment.
    rows: Vec<u32>,
}

impl Node {
    /// Regret matching reads a table of means, and on a cell or two of noise its answer is
    /// noise: at 4 simulations per world it lost to plain pUCT, 0.44 to 0.48 at even
    /// strength (`plan/STATUS.md`, B6). So pUCT over the rows until there are about two
    /// visits per cell, and every row has been tried.
    fn table_ready(&self) -> bool {
        let rows = self.rows.len() as u32;
        rows > 1 && self.n >= 2 * rows * rows && self.rows.iter().all(|&r| self.edges[r as usize].n > 0)
    }
}

struct Parked {
    path: Vec<(u32, u32)>,
    node: u32,
    key: u128,
}

/// What a column of a parent's payoff table wants of the next seat.
struct Hint {
    actor: PlayerId,
    columns: Vec<u64>,
    sigma: Vec<f64>,
}

enum Reached {
    Value(Vec<(u32, u32)>, f64),
    Leaf(Vec<(u32, u32)>, u32),
}

/// A longer path is a position repeating through the table of positions.
const MAX_PATH: usize = 512;
const FORCED_LIMIT: usize = 512;

fn sigmoid(x: f64) -> f64 {
    1.0 / (1.0 + (-x).exp())
}

/// A position, as far as anything but the cards' printed text goes.
pub(super) fn position_key(state: &GameState) -> u128 {
    let mut bare = state.clone();
    bare.cards = Shared::new(IndexMap::default());
    let mut h = Fx128::default();
    serde_json::to_writer(&mut h, &bare).expect("a state serializes");
    h.finish128()
}

/// An observation, in use or not: two the same read the same to the network.
pub fn obs_key(obs: &OwnedObs) -> u128 {
    let mut h = Fx128::default();
    for (table, mask) in obs.tables.iter().zip(&obs.masks) {
        h.i16s(table);
        h.bytes(mask);
    }
    h.i16s(&obs.ability_effect);
    h.i16s(&obs.gained_effect);
    h.finish128()
}

pub(super) fn action_rows(obs: &OwnedObs) -> Vec<Vec<i16>> {
    let width = TABLES[T_ACTION].columns.len();
    (0..obs.present(T_ACTION)).map(|i| obs.tables[T_ACTION][i * width..(i + 1) * width].to_vec()).collect()
}

fn move_key(m: &Move) -> u64 {
    let mut h = Fx128::default();
    if let Some(last) = m.actions.last() {
        serde_json::to_writer(&mut h, last).expect("an action serializes");
    }
    h.finish128() as u64
}

/// Is this card somewhere only its holder can read it?
fn is_private(state: &GameState, memory: &ObsMemory, holder: PlayerId, id: &Str) -> bool {
    let p = &state.players[player_key(&holder)];
    if p.hand.contains(id) {
        return !memory.known_in_hand(holder).contains(id);
    }
    state.facedown.values().any(|f| f.card_id == *id && f.controller == holder) || state.facedown_extra.iter().flat_map(|e| e.values()).flatten().any(|f| f.card_id == *id && f.controller == holder)
}

/// Does this move show a card its player was holding privately?
fn reveals(state: &GameState, memory: &ObsMemory, actor: PlayerId, m: &Move) -> bool {
    let private = |id: &Str| is_private(state, memory, actor, id);
    let in_costs = |choices: &Option<Vec<Vec<Str>>>| choices.iter().flatten().flatten().any(&private);
    match m.actions.last() {
        Some(Action::PlayUnitFromHand { card_id, cost_choices, show_off, .. }) => private(card_id) || in_costs(cost_choices) || show_off.as_ref().is_some_and(&private),
        Some(Action::PlaySpell { card_id, cost_choices, show_off, .. }) => private(card_id) || in_costs(cost_choices) || show_off.as_ref().is_some_and(&private),
        Some(Action::ActivateAbility { source_id, cost_choices, .. }) => private(source_id) || in_costs(cost_choices),
        Some(Action::Decide { targets, .. }) => targets.iter().flatten().any(&private),
        _ => false,
    }
}

struct Advanced {
    state: GameState,
    memory: ObsMemory,
    actor: PlayerId,
    moves: Vec<Move>,
    terminal: Option<f64>,
}

/// Take a move, then any move that was the only one, up to a real choice or the end:
/// the value head is never trained on a forced decision (`ppo.skip_forced`), so it is
/// never read at one.
fn advance(state: &GameState, memory: &ObsMemory, m: &Move, me: PlayerId, table: &'static ObsCards) -> Advanced {
    let mut memory = memory.clone();
    let outcome = m.resolve(state);
    memory.record(table, state, &outcome.events, &outcome.state);
    let mut s = outcome.state;
    let over = |s: &GameState, moves: Vec<Move>, memory: ObsMemory, value: f64| Advanced { state: s.clone(), memory, actor: me, moves, terminal: Some(value) };
    for _ in 0..FORCED_LIMIT {
        if let Some(winner) = s.winner {
            let value = if winner == me { 1.0 } else { 0.0 };
            return over(&s, Vec::new(), memory, value);
        }
        if memory.step as usize >= MAX_STEPS {
            return over(&s, Vec::new(), memory, 0.5);
        }
        let Some(mut decision) = decision_at(&s) else {
            return over(&s, Vec::new(), memory, 0.5);
        };
        match decision.moves.len() {
            0 => return over(&s, Vec::new(), memory, 0.5),
            1 => {
                let only = decision.moves.swap_remove(0);
                let next = only.into_outcome(&s);
                memory.record(table, &s, &next.events, &next.state);
                s = next.state;
            }
            _ => {
                return Advanced { state: s, memory, actor: decision.actor, moves: decision.moves, terminal: None };
            }
        }
    }
    // A long chain of forced moves. Only a loop in the rules could do this.
    over(&s, Vec::new(), memory, 0.5)
}

/// One sampled world's tree.
pub(super) struct WorldTree {
    nodes: Vec<Node>,
    positions: HashMap<u128, u32, FxBuild>,
    budget: usize,
    stopped: bool,
    parked: Option<Parked>,
    pub request: Option<(u128, Box<OwnedObs>)>,
    pub stats: WorldStats,
}

impl WorldTree {
    /// `moves` whole, past `ACTION_CAP` too: the observation counts them, and only those
    /// with a row get an edge, as only those are offered to the network alone.
    pub fn new(state: GameState, memory: ObsMemory, actor: PlayerId, moves: Vec<Move>, budget: usize, ctx_positions: bool) -> WorldTree {
        let mut positions: HashMap<u128, u32, FxBuild> = HashMap::default();
        if ctx_positions {
            positions.insert(position_key(&state), 0);
        }
        let root = Node { state, memory, actor, moves, edges: Vec::new(), n: 0, net_me: 0.5, expanded: false, leaf_only: false, terminal: None, rows: Vec::new() };
        WorldTree { nodes: vec![root], positions, budget, stopped: false, parked: None, request: None, stats: WorldStats { nodes: 1, ..WorldStats::default() } }
    }

    /// Stop here: a time cap ran out.
    pub fn stop(&mut self) {
        self.budget = 0;
        self.stopped = true;
        self.parked = None;
        self.request = None;
    }

    /// Nothing left to do. The root is evaluated even with no simulations to run.
    pub fn finished(&self) -> bool {
        self.stopped || (self.parked.is_none() && self.nodes[0].expanded && (self.budget == 0 || self.nodes[0].edges.iter().all(|e| e.dead)))
    }

    /// Run until this world needs the network, or has used its budget.
    pub fn step(&mut self, ctx: &Ctx<'_>) {
        let started = Instant::now();
        let (engine_before, encode_before) = (self.stats.engine_ns, self.stats.encode_ns);
        self.round(ctx);
        let total = started.elapsed().as_nanos() as u64;
        self.stats.tree_ns += total.saturating_sub((self.stats.engine_ns - engine_before) + (self.stats.encode_ns - encode_before));
    }

    fn round(&mut self, ctx: &Ctx<'_>) {
        if let Some(parked) = self.parked.take() {
            let Some(eval) = ctx.cache.get(&parked.key).cloned() else {
                self.parked = Some(parked);
                return;
            };
            self.expand(parked.node, &eval, ctx);
            if !parked.path.is_empty() {
                let value = self.nodes[parked.node as usize].net_me;
                self.backup(&parked.path, value);
            }
        }
        if !self.nodes[0].expanded {
            let (key, obs) = self.encoded(0, ctx);
            self.match_root(&obs, key, ctx);
            match ctx.cache.get(&key).cloned() {
                Some(eval) => {
                    self.stats.cache_hits += 1;
                    self.expand(0, &eval, ctx);
                }
                None => {
                    self.ask(key, obs, Vec::new(), 0);
                    return;
                }
            }
        }
        while self.budget > 0 {
            if ctx.deadline.is_some_and(|d| Instant::now() >= d) {
                self.stop();
                return;
            }
            match self.descend(ctx) {
                Reached::Value(path, value) => self.backup(&path, value),
                Reached::Leaf(path, node) => {
                    let (key, obs) = self.encoded(node, ctx);
                    match ctx.cache.get(&key).cloned() {
                        Some(eval) => {
                            self.stats.cache_hits += 1;
                            self.expand(node, &eval, ctx);
                            let value = self.nodes[node as usize].net_me;
                            self.backup(&path, value);
                        }
                        None => {
                            self.ask(key, obs, path, node);
                            return;
                        }
                    }
                }
            }
        }
    }

    fn ask(&mut self, key: u128, obs: Box<OwnedObs>, path: Vec<(u32, u32)>, node: u32) {
        self.stats.evals_asked += 1;
        self.request = Some((key, obs));
        self.parked = Some(Parked { path, node, key });
    }

    fn encoded(&mut self, at: u32, ctx: &Ctx<'_>) -> (u128, Box<OwnedObs>) {
        let started = Instant::now();
        let node = &self.nodes[at as usize];
        let mut obs = Box::<OwnedObs>::default();
        encode_with(ctx.table, &node.state, node.actor, &node.moves, &node.memory, None, ctx.settings.after, &mut obs.view());
        let key = obs_key(&obs);
        self.stats.encode_ns += started.elapsed().as_nanos() as u64;
        (key, obs)
    }

    /// Which real move each of the root's moves is, by what the seat reads of it. On
    /// the real root's reading both lists are the same, so this is the identity unless
    /// a world has changed what is legal; a move with no counterpart is not searched.
    fn match_root(&mut self, obs: &OwnedObs, key: u128, ctx: &Ctx<'_>) {
        self.stats.root_mismatch = key != ctx.real_key;
        let rows = action_rows(obs);
        let mut taken = vec![false; ctx.real_rows.len()];
        let node = &mut self.nodes[0];
        node.edges = rows
            .iter()
            .enumerate()
            .map(|(i, row)| {
                let real = ctx.real_rows.iter().enumerate().find(|(at, real)| !taken[*at] && real.as_slice() == row.as_slice()).map(|(at, _)| at);
                if let Some(at) = real {
                    taken[at] = true;
                }
                Edge { mv: i as u32, prior: 0.0, n: 0, w: 0.0, child: None, dead: real.is_none(), surprise: false, key: 0, real: real.map(|x| x as u32) }
            })
            .collect();
        self.stats.unmatched_moves += node.edges.iter().filter(|e| e.dead).count() as u64;
    }

    fn expand(&mut self, at: u32, eval: &Eval, ctx: &Ctx<'_>) {
        let settings = ctx.settings;
        let node = &mut self.nodes[at as usize];
        let v = sigmoid(f64::from(eval.value));
        node.net_me = if node.actor == ctx.me { v } else { 1.0 - v };
        node.expanded = true;
        if node.leaf_only {
            node.moves = Vec::new();
            return;
        }
        let keep = node.moves.len().min(eval.logits.len());
        let logits = &eval.logits[..keep];
        let top = logits.iter().fold(f32::NEG_INFINITY, |a, &b| a.max(b));
        let mut exps: Vec<f64> = logits.iter().map(|&x| (f64::from(x) - f64::from(top)).exp()).collect();
        let sum: f64 = exps.iter().sum();
        exps.iter_mut().for_each(|x| *x = if sum > 0.0 { *x / sum } else { 1.0 / keep.max(1) as f64 });
        let was_root = at == 0 && !node.edges.is_empty();
        let opponent = node.actor != ctx.me;
        let mut edges: Vec<Edge> = Vec::with_capacity(keep);
        for (i, &prior) in exps.iter().enumerate() {
            let m = &node.moves[i];
            let surprise = opponent && settings.surprise > 0.0 && prior < settings.surprise && reveals(&node.state, &node.memory, node.actor, m);
            let (real, dead) = if was_root { (node.edges.get(i).and_then(|e| e.real), node.edges.get(i).is_some_and(|e| e.dead)) } else { (None, false) };
            edges.push(Edge { mv: i as u32, prior, n: 0, w: 0.0, child: None, dead, surprise, key: move_key(m), real });
        }
        node.edges = edges;
        // A chain or a showdown waits on both seats: mikumiku's payoff table.
        let simultaneous = settings.table > 0 && node.state.pending.is_none() && (!node.state.chain.is_empty() || node.state.showdown.is_some()) && node.edges.iter().filter(|e| !e.dead).count() > 1;
        if simultaneous {
            let mut rows: Vec<u32> = (0..node.edges.len() as u32).filter(|&e| !node.edges[e as usize].dead).collect();
            rows.sort_by(|&a, &b| node.edges[b as usize].prior.total_cmp(&node.edges[a as usize].prior).then(a.cmp(&b)));
            rows.truncate(settings.table);
            node.rows = rows;
            self.stats.table_nodes += 1;
        }
    }

    fn q_for(actor: PlayerId, me: PlayerId, q_me: f64) -> f64 {
        if actor == me {
            q_me
        } else {
            1.0 - q_me
        }
    }

    /// The table at a simultaneous moment, in the actor's terms: rows are its options
    /// and columns the other seat's top replies, matched across rows by what they do.
    /// A cell nothing has visited reads what the network says of the row, a reply not
    /// legal after that row what the row itself has come to.
    fn payoff(&self, at: u32, ctx: &Ctx<'_>) -> (Vec<u64>, Vec<Vec<f64>>) {
        let node = &self.nodes[at as usize];
        let actor = node.actor;
        let own = |q_me: f64| Self::q_for(actor, ctx.me, q_me);
        let mut weights: Vec<(u64, f64)> = Vec::new();
        for &r in &node.rows {
            let Some(child) = node.edges[r as usize].child else { continue };
            let reply = &self.nodes[child as usize];
            if !reply.expanded || reply.terminal.is_some() || reply.leaf_only || reply.actor == actor {
                continue;
            }
            for e in reply.edges.iter().filter(|e| !e.dead) {
                match weights.iter_mut().find(|w| w.0 == e.key) {
                    Some(w) => w.1 += e.prior,
                    None => weights.push((e.key, e.prior)),
                }
            }
        }
        weights.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        weights.truncate(ctx.settings.table);
        let columns: Vec<u64> = if weights.is_empty() { vec![0] } else { weights.into_iter().map(|w| w.0).collect() };
        let parent_value = own(node.net_me);
        let table = node
            .rows
            .iter()
            .map(|&r| {
                let edge = &node.edges[r as usize];
                let row_value = if edge.n > 0 { own(edge.w / f64::from(edge.n)) } else { edge.child.map_or(parent_value, |c| own(self.nodes[c as usize].net_me)) };
                columns
                    .iter()
                    .map(|&column| {
                        let Some(child) = edge.child else { return row_value };
                        let reply = &self.nodes[child as usize];
                        if !reply.expanded || reply.terminal.is_some() || reply.leaf_only || reply.actor == actor {
                            return row_value;
                        }
                        match reply.edges.iter().find(|e| e.key == column && !e.dead) {
                            Some(e) if e.n > 0 => own(e.w / f64::from(e.n)),
                            Some(_) => own(reply.net_me),
                            None => row_value,
                        }
                    })
                    .collect()
            })
            .collect();
        (columns, table)
    }

    /// pUCT, or a table's strategies at a simultaneous moment. `None` if no edge is alive.
    fn choose(&self, at: u32, hint: Option<&Hint>, ctx: &Ctx<'_>) -> Option<(u32, Option<Hint>)> {
        let node = &self.nodes[at as usize];
        if let Some(hint) = hint.filter(|h| h.actor != node.actor) {
            let mut best: Option<(u32, f64)> = None;
            let explore = 0.1 / hint.columns.len() as f64;
            for (i, e) in node.edges.iter().enumerate().filter(|(_, e)| !e.dead) {
                if let Some(c) = hint.columns.iter().position(|&k| k == e.key) {
                    let score = (hint.sigma[c] + explore) / (1.0 + f64::from(e.n));
                    if best.is_none_or(|b| score > b.1) {
                        best = Some((i as u32, score));
                    }
                }
            }
            if let Some((edge, _)) = best {
                return Some((edge, None));
            }
        }
        if node.table_ready() {
            let (columns, table) = self.payoff(at, ctx);
            let Solved { rows, columns: sigma, .. } = regret_match(&table, ctx.settings.rm_iterations);
            let explore = 0.1 / node.rows.len() as f64;
            let mut best = (node.rows[0], f64::NEG_INFINITY);
            for (i, &r) in node.rows.iter().enumerate() {
                let score = (rows[i] + explore) / (1.0 + f64::from(node.edges[r as usize].n));
                if score > best.1 {
                    best = (r, score);
                }
            }
            return Some((best.0, Some(Hint { actor: node.actor, columns, sigma })));
        }
        let c = ctx.settings.c_puct * f64::from(node.n.max(1)).sqrt();
        let fpu = Self::q_for(node.actor, ctx.me, node.net_me) - ctx.settings.fpu;
        let mut best: Option<(u32, f64)> = None;
        for (i, e) in node.edges.iter().enumerate().filter(|(i, e)| !e.dead && (node.rows.is_empty() || node.rows.contains(&(*i as u32)))) {
            let q = if e.n > 0 { Self::q_for(node.actor, ctx.me, e.w / f64::from(e.n)) } else { fpu };
            let score = q + c * e.prior / (1.0 + f64::from(e.n));
            if best.is_none_or(|b| score > b.1) {
                best = Some((i as u32, score));
            }
        }
        best.map(|(edge, _)| (edge, None))
    }

    fn descend(&mut self, ctx: &Ctx<'_>) -> Reached {
        let mut at = 0u32;
        let mut path: Vec<(u32, u32)> = Vec::with_capacity(16);
        let mut hint: Option<Hint> = None;
        loop {
            let node = &self.nodes[at as usize];
            if let Some(value) = node.terminal {
                return Reached::Value(path, value);
            }
            if !node.expanded {
                return Reached::Leaf(path, at);
            }
            if node.leaf_only || path.len() >= MAX_PATH {
                return Reached::Value(path, node.net_me);
            }
            let Some((edge, next_hint)) = self.choose(at, hint.as_ref(), ctx) else {
                return Reached::Value(path, self.nodes[at as usize].net_me);
            };
            hint = next_hint;
            let child = match self.nodes[at as usize].edges[edge as usize].child {
                Some(child) => Some(child),
                None => self.enter(at, edge, ctx),
            };
            let Some(child) = child else {
                return Reached::Value(path, self.nodes[at as usize].net_me);
            };
            path.push((at, edge));
            at = child;
        }
    }

    /// Follow an edge for the first time. `None` if the engine threw on it.
    fn enter(&mut self, at: u32, edge: u32, ctx: &Ctx<'_>) -> Option<u32> {
        let started = Instant::now();
        let node = &self.nodes[at as usize];
        let e = &node.edges[edge as usize];
        let surprise = e.surprise;
        let m = &node.moves[e.mv as usize];
        let advanced = catch_unwind(AssertUnwindSafe(|| advance(&node.state, &node.memory, m, ctx.me, ctx.table)));
        self.stats.engine_ns += started.elapsed().as_nanos() as u64;
        let a = match advanced {
            Ok(a) => a,
            Err(payload) => {
                self.nodes[at as usize].edges[edge as usize].dead = true;
                self.stats.errors += 1;
                if self.stats.first_error.is_none() {
                    self.stats.first_error = Some(panic_text(&*payload));
                }
                return None;
            }
        };
        let past = a.state.turn.number >= ctx.horizon;
        let leaf_only = a.terminal.is_none() && (surprise || past);
        let key = if ctx.settings.transpositions {
            let key = position_key(&a.state) ^ u128::from(leaf_only);
            if let Some(&found) = self.positions.get(&key) {
                self.stats.transpositions += 1;
                self.nodes[at as usize].edges[edge as usize].child = Some(found);
                return Some(found);
            }
            Some(key)
        } else {
            None
        };
        let id = self.nodes.len() as u32;
        self.stats.nodes += 1;
        self.stats.cuts += u64::from(surprise);
        self.stats.horizon_leaves += u64::from(past && !surprise && a.terminal.is_none());
        self.stats.terminals += u64::from(a.terminal.is_some());
        let net_me = a.terminal.unwrap_or(0.5);
        self.nodes.push(Node { state: a.state, memory: a.memory, actor: a.actor, moves: a.moves, edges: Vec::new(), n: 0, net_me, expanded: a.terminal.is_some(), leaf_only, terminal: a.terminal, rows: Vec::new() });
        self.nodes[at as usize].edges[edge as usize].child = Some(id);
        if let Some(key) = key {
            self.positions.insert(key, id);
        }
        Some(id)
    }

    fn backup(&mut self, path: &[(u32, u32)], value: f64) {
        for &(node, edge) in path {
            let node = &mut self.nodes[node as usize];
            node.n += 1;
            let e = &mut node.edges[edge as usize];
            e.n += 1;
            e.w += value;
        }
        self.budget -= 1;
        self.stats.sims += 1;
    }

    pub fn root_expanded(&self) -> bool {
        self.nodes[0].expanded
    }

    pub fn root_is_table(&self) -> bool {
        !self.nodes[0].rows.is_empty()
    }

    /// Per real move: visits, and the sum of P(`me` wins) over them.
    pub fn root_visits(&self, real_moves: usize) -> (Vec<u32>, Vec<f64>) {
        let (mut visits, mut wins) = (vec![0u32; real_moves], vec![0.0; real_moves]);
        for e in &self.nodes[0].edges {
            if let Some(real) = e.real.filter(|&r| (r as usize) < real_moves) {
                visits[real as usize] += e.n;
                wins[real as usize] += e.w;
            }
        }
        (visits, wins)
    }

    /// What this world would play, per real move, summing to 1: the table's strategy at
    /// a simultaneous moment once it has the visits to mean something, otherwise the share of the
    /// visits, otherwise (no simulation at all) the network's priors.
    pub fn root_policy(&self, real_moves: usize, ctx: &Ctx<'_>) -> Vec<f64> {
        let node = &self.nodes[0];
        let mut out = vec![0.0; real_moves];
        let mut put = |e: &Edge, x: f64| {
            if let Some(real) = e.real.filter(|&r| (r as usize) < real_moves) {
                out[real as usize] += x;
            }
        };
        if node.table_ready() {
            let (_, table) = self.payoff(0, ctx);
            let solved = regret_match(&table, ctx.settings.rm_iterations.max(1) * 4);
            for (i, &r) in node.rows.iter().enumerate() {
                put(&node.edges[r as usize], solved.rows[i]);
            }
        } else if node.n > 0 {
            for e in &node.edges {
                put(e, f64::from(e.n) / f64::from(node.n));
            }
        } else {
            for e in node.edges.iter().filter(|e| !e.dead) {
                put(e, e.prior);
            }
        }
        out
    }

    /// For the tests: (nodes never to be searched past, how many of those were, nodes
    /// searched on or past the horizon).
    pub fn audit(&self, horizon: i64) -> (u64, u64, u64) {
        let leaf_only = self.nodes.iter().filter(|n| n.leaf_only).count() as u64;
        let searched = self.nodes.iter().filter(|n| n.leaf_only && (!n.edges.is_empty() || n.n > 0)).count() as u64;
        let past = self.nodes.iter().filter(|n| n.state.turn.number >= horizon && !n.edges.is_empty()).count() as u64;
        (leaf_only, searched, past)
    }
}
