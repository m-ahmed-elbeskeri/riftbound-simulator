//! `MatchEnv`: a batch of episodes in which the match decisions (plan B8) are
//! ordinary decisions. Each slot is either one game with a battlefield and a
//! turn-order choice (B8's training order, step 2) or a whole best-of-three, with
//! sideboarding, R486.5's battlefield removal and the loser choosing the turn
//! order. The rules are `rb_sim::bo3::Episode`, checked against the TypeScript's
//! `sim/match-runner.ts`; `port/SIM.md` says how Python uses this.
//!
//! **Simultaneous choices.** A slot asks one question at a time, so a batch still
//! has one decision per slot. Battlefields are asked of side a and then side b,
//! sideboards likewise, and each answer is held back: nothing the second side is
//! shown (`decision`, `moves`, `match_view`) depends on the first side's answer
//! until both battlefields are in. Whichever is scored first, neither sees the
//! other's. A policy can also score both at once, by reading `match_view` for both
//! sides at side a's question and sending side b's answer on the next step.
//!
//! **Observations** (`observe`, `labels`): arrays as `VecEnv`'s, game decisions and match
//! decisions alike, `rb_sim::obs::matched` says what a side reads between games, and a `kind` per
//! slot says which it is. `actor` is the side here, not the seat: a controller plays one side for
//! a whole episode, and who is `p1` changes from game to game.

use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;

use pyo3::exceptions::{PyIndexError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_core::{mix, Rng};
use rb_engine::state::player_key;
use rb_sim::bo3::{Asked, Episode, EpisodeKind, GameEnded, NoResult, PlayedGame, SeenCards, Side, SideRow, SideboardOption};
use rb_sim::game::panic_text;
use rb_sim::obs::matched::{encode_episode, kind_of, opponent_list_label};
use rb_sim::obs::{hidden_truth, ObsCards};
use rb_sim::{DeckSpec, Pool, MAX_STEPS};

use crate::obs::{zeros, LabelBuffers, ObsBuffers};
use crate::{built_ids, built_list, deck_source, forced_built, give_agent, resolve_deck, run_on_threads, take_agent, with_sampling, Built, BuiltSeat, DeckSource, AGENT_CHUNK, AGENT_SALT, OBSERVE_CHUNK};

/// Salts for an episode's seed from the environment's seed, its slot and its
/// number, and for which kind it is, apart from every salt `sim/` uses.
const EPISODE_SALT: i64 = 0xb8e;
const KIND_SALT: i64 = 0xb8f;

struct Slot {
    episode: Episode,
    seed: i64,
    number: i64,
    /// Which sides were dealt a random legal deck (`random_share`), a then b.
    random: [bool; 2],
    /// The built deck on a side, if any (`builder_share`): seat 0 is side a.
    built: Option<BuiltSeat>,
}

/// What `step` hands to Python: a game's end, then the episode's if that ended it.
enum Finished {
    Game { slot: usize, number: i64, random: [bool; 2], built: [i64; 2], game: GameEnded },
    Episode { slot: usize, number: i64, seed: i64, kind: EpisodeKind, winner: Option<Side>, wins: [i64; 2], no_result: Option<NoResult>, games: usize, legends: [String; 2], random: [bool; 2], built: [i64; 2] },
}

/// `forced`: a restored episode's built deck (`Some(None)` for none), in place of the draw from `built`'s list.
#[allow(clippy::too_many_arguments)]
fn deal_slot(slot: usize, number: i64, base_seed: i64, source: &DeckSource, built: &Built, forced: Option<Option<BuiltSeat>>, bo3_share: f64, max_steps: usize, side_steps: bool) -> Result<Slot, String> {
    let seed = i64::from(mix(base_seed, &[EPISODE_SALT, slot as i64, number]));
    let ([a, b], random, built) = built.deal(source, seed, forced);
    let draw = Rng::new(i64::from(mix(seed, &[KIND_SALT]))).next_f64();
    let kind = if draw < bo3_share { EpisodeKind::Bo3 } else { EpisodeKind::Single };
    let episode = Episode::new(Pool::standard(), kind, a, b, seed, max_steps)?;
    Ok(Slot { episode: if side_steps { episode.with_side_steps() } else { episode }, seed, number, random, built })
}

fn side_of(text: &str) -> PyResult<Side> {
    match text {
        "a" => Ok(Side::A),
        "b" => Ok(Side::B),
        other => Err(PyValueError::new_err(format!("no side '{other}': a or b"))),
    }
}

fn name(id: &str) -> String {
    Pool::standard().get(id).map_or_else(|| id.to_owned(), |c| c.name.to_string())
}

fn seen_dict<'py>(py: Python<'py>, seen: &SeenCards) -> PyResult<Bound<'py, PyDict>> {
    let d = PyDict::new(py);
    for (id, n) in seen {
        d.set_item(id, n)?;
    }
    Ok(d)
}

fn pair_dict<'py, T: IntoPyObject<'py> + Clone>(py: Python<'py>, pair: &[T; 2]) -> PyResult<Bound<'py, PyDict>> {
    let d = PyDict::new(py);
    d.set_item("a", pair[0].clone())?;
    d.set_item("b", pair[1].clone())?;
    Ok(d)
}

fn played_dict<'py>(py: Python<'py>, g: &PlayedGame) -> PyResult<Bound<'py, PyDict>> {
    let d = PyDict::new(py);
    d.set_item("game", g.game)?;
    d.set_item("first", g.first.as_str())?;
    d.set_item("chooser", g.chooser.as_str())?;
    d.set_item("presented", pair_dict(py, &g.presented)?)?;
    d.set_item("winner", g.winner.as_str())?;
    d.set_item("points", pair_dict(py, &g.points)?)?;
    d.set_item("turns", g.turns)?;
    d.set_item("steps", g.steps)?;
    d.set_item("swaps", pair_dict(py, &g.swaps)?)?;
    d.set_item("champion", pair_dict(py, &g.champion)?)?;
    let revealed = PyDict::new(py);
    revealed.set_item("a", seen_dict(py, &g.revealed[0])?)?;
    revealed.set_item("b", seen_dict(py, &g.revealed[1])?)?;
    d.set_item("revealed", revealed)?;
    d.set_item("legal_after", pair_dict(py, &g.legal_after)?)?;
    Ok(d)
}

fn no_result_dict<'py>(py: Python<'py>, n: &NoResult) -> PyResult<Bound<'py, PyDict>> {
    let d = PyDict::new(py);
    d.set_item("game", n.game)?;
    d.set_item("reason", &n.reason)?;
    d.set_item("error", n.error.as_deref())?;
    d.set_item("steps", n.steps)?;
    Ok(d)
}

/// A batch of episodes, stepped together.
///
/// `bo3_share`: the share of episodes that are whole Matches, each drawn from the
/// episode's seed. 1.0 is all best-of-three, 0.0 all single games with a
/// battlefield and turn-order choice. `decks` as `VecEnv`; a list with a
/// `sideboard` has one to use, and a list without has no sideboard decisions.
///
/// `after`: fill the after-state tables in `observe`, as `VecEnv(after=True)`. `side_steps`:
/// ask a sideboard exchange in two steps, a card to bring in and then what goes out, which is
/// what a network chooses from: 250 exchanges will not fit the 96 action rows. `moves` lists
/// `done`, `bring_in`, `champion` and `exchange` by step, and `step` takes an index into that.
/// `deck_sampling`, `legend_share`, `random_share`: as `VecEnv`. A random legal deck registers no
/// sideboard, so its side is never asked to sideboard, as with any list without one; `random_decks`
/// in `info` and in what `step` returns says which sides have one. `builder_share`, `set_built`,
/// `built_slots` and `restore`'s `built`: as `VecEnv`, a side for a seat; `built` in `info` and in
/// what `step` returns is each side's built deck id or -1.
#[pyclass]
pub struct MatchEnv {
    slots: Vec<Slot>,
    source: DeckSource,
    built: Built,
    base_seed: i64,
    bo3_share: f64,
    threads: usize,
    max_steps: usize,
    finished_total: usize,
    after: bool,
    side_steps: bool,
    /// Made by the first `observe`, overwritten by every one after it.
    buffers: Option<ObsBuffers>,
    /// `kind` in that dict.
    kinds_at: usize,
    agent_errors: usize,
    agent_error_text: Option<String>,
}

impl MatchEnv {
    fn slot(&self, game: usize) -> PyResult<&Slot> {
        self.slots.get(game).ok_or_else(|| PyIndexError::new_err(format!("no game {game}: there are {}", self.slots.len())))
    }

    fn apply_on_threads<'py>(&mut self, py: Python<'py>, answers: Vec<(&mut Slot, usize, Option<usize>)>) -> PyResult<Bound<'py, PyList>> {
        let done: Mutex<Vec<(usize, usize, Finished)>> = Mutex::new(Vec::new());
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let (base_seed, bo3_share, max_steps, threads, side_steps) = (self.base_seed, self.bo3_share, self.max_steps, self.threads, self.side_steps);
        let source = self.source.clone();
        let built = self.built.clone();
        py.detach(|| {
            run_on_threads(threads, answers, |(slot, index, pick)| {
                let pool = Pool::standard();
                let pick = pick.unwrap_or_else(|| slot.episode.random_pick());
                if let Err(message) = slot.episode.answer(pool, pick) {
                    *failed.lock().expect("a worker never panics holding the error") = Some(message);
                    return;
                }
                let mut rows = Vec::new();
                for game in slot.episode.ended.drain(..) {
                    rows.push(Finished::Game { slot: index, number: slot.number, random: slot.random, built: built_ids(&slot.built), game });
                }
                if slot.episode.is_over() {
                    let m = &slot.episode.m;
                    let winner = m.winner().or_else(|| if slot.episode.kind == EpisodeKind::Single { m.history.last().map(|g| g.winner) } else { None });
                    rows.push(Finished::Episode {
                        slot: index,
                        number: slot.number,
                        seed: slot.seed,
                        kind: slot.episode.kind,
                        winner,
                        wins: [m.wins(Side::A), m.wins(Side::B)],
                        no_result: m.no_result.clone(),
                        games: m.history.len(),
                        legends: [m.registered[0].legend.clone(), m.registered[1].legend.clone()],
                        random: slot.random,
                        built: built_ids(&slot.built),
                    });
                    match deal_slot(index, slot.number + 1, base_seed, &source, &built, None, bo3_share, max_steps, side_steps) {
                        Ok(next) => *slot = next,
                        Err(message) => *failed.lock().expect("a worker never panics holding the error") = Some(message),
                    }
                }
                let mut all = done.lock().expect("a worker never panics holding the list");
                for (order, row) in rows.into_iter().enumerate() {
                    all.push((index, order, row));
                }
            });
        });
        if let Some(message) = failed.into_inner().expect("no worker panicked") {
            return Err(PyValueError::new_err(message));
        }
        let mut finished = done.into_inner().expect("no worker panicked");
        finished.sort_by_key(|row| (row.0, row.1));
        let out = PyList::empty(py);
        for (_, _, row) in finished {
            let d = PyDict::new(py);
            match row {
                Finished::Game { slot, number, random, built, game } => {
                    d.set_item("type", "game")?;
                    d.set_item("slot", slot)?;
                    d.set_item("episode", number)?;
                    d.set_item("random_decks", pair_dict(py, &random)?)?;
                    d.set_item("built", pair_dict(py, &built)?)?;
                    match game {
                        GameEnded::Won(g) => {
                            d.set_item("reason", "winner")?;
                            d.set_item("record", played_dict(py, &g)?)?;
                        }
                        GameEnded::NoWinner(n) => {
                            d.set_item("reason", &n.reason)?;
                            d.set_item("no_result", no_result_dict(py, &n)?)?;
                        }
                    }
                }
                Finished::Episode { slot, number, seed, kind, winner, wins, no_result, games, legends, random, built } => {
                    self.finished_total += 1;
                    d.set_item("type", "episode")?;
                    d.set_item("slot", slot)?;
                    d.set_item("episode", number)?;
                    d.set_item("seed", seed)?;
                    d.set_item("kind", kind.as_str())?;
                    d.set_item("winner", winner.map(Side::as_str))?;
                    d.set_item("reason", if no_result.is_some() { "noResult" } else { "decided" })?;
                    d.set_item("wins", pair_dict(py, &wins)?)?;
                    d.set_item("no_result", no_result.as_ref().map(|n| no_result_dict(py, n)).transpose()?)?;
                    d.set_item("games", games)?;
                    d.set_item("legends", pair_dict(py, &legends)?)?;
                    d.set_item("random_decks", pair_dict(py, &random)?)?;
                    d.set_item("built", pair_dict(py, &built)?)?;
                }
            }
            out.append(d)?;
        }
        Ok(out)
    }
}

#[pymethods]
impl MatchEnv {
    #[new]
    #[pyo3(signature = (n_games, seed=1, decks=None, bo3_share=1.0, threads=4, max_steps=MAX_STEPS, after=false, side_steps=false, deck_sampling="lists", legend_share=0.5, random_share=0.0, builder_share=0.0))]
    #[allow(clippy::too_many_arguments)]
    fn new(py: Python<'_>, n_games: usize, seed: i64, decks: Option<Bound<'_, PyAny>>, bo3_share: f64, threads: usize, max_steps: usize, after: bool, side_steps: bool, deck_sampling: &str, legend_share: f64, random_share: f64, builder_share: f64) -> PyResult<Self> {
        let source = with_sampling(deck_source(decks)?, deck_sampling, legend_share, random_share)?;
        let built = Built::new(builder_share).map_err(PyValueError::new_err)?;
        let threads = threads.max(1);
        let dealt: Mutex<Vec<(usize, Result<Slot, String>)>> = Mutex::new(Vec::with_capacity(n_games));
        py.detach(|| {
            run_on_threads(threads, (0..n_games).collect(), |i| {
                let slot = deal_slot(i, 0, seed, &source, &built, None, bo3_share, max_steps, side_steps);
                dealt.lock().expect("a worker never panics holding the list").push((i, slot));
            });
        });
        let mut dealt = dealt.into_inner().expect("no worker panicked");
        dealt.sort_by_key(|row| row.0);
        let slots = dealt.into_iter().map(|(_, slot)| slot.map_err(PyValueError::new_err)).collect::<PyResult<Vec<_>>>()?;
        Ok(MatchEnv { slots, source, built, base_seed: seed, bo3_share, threads, max_steps, finished_total: 0, after, side_steps, buffers: None, kinds_at: 0, agent_errors: 0, agent_error_text: None })
    }

    fn __len__(&self) -> usize {
        self.slots.len()
    }

    /// Episodes finished so far.
    #[getter]
    fn finished_total(&self) -> usize {
        self.finished_total
    }

    /// The slots waiting on a decision, by index: normally all of them.
    fn awaiting(&self) -> Vec<usize> {
        self.slots.iter().enumerate().filter(|(_, s)| !s.episode.is_over()).map(|(i, _)| i).collect()
    }

    /// Each slot's kind of decision: `"sideboard"`, `"battlefield"`, `"order"`, `"game"`, or None.
    fn kinds(&self) -> Vec<Option<&'static str>> {
        self.slots.iter().map(|s| s.episode.asked().map(Asked::kind)).collect()
    }

    /// Each slot's number of options, 0 where nothing waits. Costs nothing.
    fn move_counts(&self) -> Vec<usize> {
        self.slots.iter().map(|s| s.episode.option_count()).collect()
    }

    /// Which side decides in this slot: `"a"` or `"b"`, or None.
    fn actor(&self, game: usize) -> PyResult<Option<&'static str>> {
        Ok(self.slot(game)?.episode.asked_side().map(Side::as_str))
    }

    /// The deciding seat in the game being played: `"p1"` or `"p2"`, or None outside a game.
    fn seat(&self, game: usize) -> PyResult<Option<&'static str>> {
        Ok(self.slot(game)?.episode.game.as_ref().and_then(|g| g.decision.as_ref()).map(|d| player_key(&d.actor)))
    }

    /// One slot's decision: `kind`, `side`, `seat`, `options`, the game `number`
    /// (from 1) and the episode's `episode_kind`, `single` or `bo3`.
    fn decision<'py>(&self, py: Python<'py>, game: usize) -> PyResult<Bound<'py, PyDict>> {
        let slot = self.slot(game)?;
        let d = PyDict::new(py);
        d.set_item("kind", slot.episode.asked().map(Asked::kind))?;
        d.set_item("side", slot.episode.asked_side().map(Side::as_str))?;
        d.set_item("seat", self.seat(game)?)?;
        d.set_item("options", slot.episode.option_count())?;
        d.set_item("number", slot.episode.m.game_number())?;
        d.set_item("episode_kind", slot.episode.kind.as_str())?;
        Ok(d)
    }

    /// The options of this slot's decision, in order; `step` takes an index into
    /// this list. Every option is a dict with `kind`, `card` (a base id or None),
    /// `actions` (JSON text of the engine actions, `[]` for a match decision) and,
    /// with `labels=True`, `label`. The kinds beyond `VecEnv`'s moves:
    ///
    /// - sideboard: `done`; `exchange`, with `card` coming in, `out` going out, and
    ///   `champion` set when the current champion's last copy goes out; `champion`,
    ///   with `card` the new champion.
    /// - battlefield: `battlefield`, with `card` the battlefield.
    /// - order: `first` and `last`, in that order.
    #[pyo3(signature = (game, labels=true))]
    fn moves<'py>(&self, py: Python<'py>, game: usize, labels: bool) -> PyResult<Bound<'py, PyList>> {
        let slot = self.slot(game)?;
        let out = PyList::empty(py);
        let row = |kind: &str, card: Option<&str>, label: String| -> PyResult<Bound<'py, PyDict>> {
            let d = PyDict::new(py);
            d.set_item("kind", kind)?;
            d.set_item("card", card)?;
            d.set_item("actions", "[]")?;
            if labels {
                d.set_item("label", label)?;
            }
            Ok(d)
        };
        match slot.episode.asked() {
            None => {}
            Some(Asked::Sideboard { options, .. }) => {
                let flat = |option: &SideboardOption| -> PyResult<Bound<'py, PyDict>> {
                    match option {
                        SideboardOption::Done => row("done", None, "done sideboarding".to_owned()),
                        SideboardOption::Exchange { into, out: gone, champion } => {
                            let text = match champion {
                                Some(c) => format!("bring in {}, take out {}, {} becomes the champion", name(into), name(gone), name(c)),
                                None => format!("bring in {}, take out {}", name(into), name(gone)),
                            };
                            let d = row("exchange", Some(into), text)?;
                            d.set_item("out", gone)?;
                            d.set_item("champion", champion.as_deref())?;
                            Ok(d)
                        }
                        SideboardOption::Champion(id) => row("champion", Some(id), format!("{} becomes the champion", name(id))),
                    }
                };
                if slot.episode.has_side_steps() {
                    for side_row in slot.episode.side_rows() {
                        match side_row {
                            SideRow::Done => out.append(flat(&SideboardOption::Done)?)?,
                            SideRow::BringIn(card) => out.append(row("bring_in", Some(&card), format!("bring in {}", name(&card)))?)?,
                            SideRow::Flat(at) => out.append(flat(&options[at])?)?,
                        }
                    }
                } else {
                    for option in options {
                        out.append(flat(option)?)?;
                    }
                }
            }
            Some(Asked::Battlefield { options, .. }) => {
                for id in options {
                    out.append(row("battlefield", Some(id), name(id))?)?;
                }
            }
            Some(Asked::Order { .. }) => {
                out.append(row("first", None, "play first".to_owned())?)?;
                out.append(row("last", None, "play last".to_owned())?)?;
            }
            Some(Asked::Game) => {
                let live = slot.episode.game.as_ref().expect("the question is about it");
                for m in live.decision.as_ref().map_or(&[][..], |d| &d.moves) {
                    let d = PyDict::new(py);
                    d.set_item("kind", m.kind.as_str())?;
                    d.set_item("card", m.card.as_deref())?;
                    d.set_item("actions", serde_json::to_string(&m.actions).expect("actions serialize"))?;
                    if labels {
                        d.set_item("label", m.label(&live.state))?;
                    }
                    out.append(d)?;
                }
            }
        }
        Ok(out)
    }

    /// The game being played as JSON text, or None between games.
    fn state_json(&self, game: usize) -> PyResult<Option<String>> {
        Ok(self.slot(game)?.episode.game.as_ref().map(|g| serde_json::to_string(&g.state).expect("a state serializes")))
    }

    /// What a side may see of the Match right now, for its observation:
    /// `number`, `phase`, `wins` (`me`, `opponent`), `chooser` (`me` or `opponent`),
    /// `registered` (its own list as JSON), `list` (that list with this game's plan
    /// applied, as JSON), `plan` (`swaps`, `champion`), `legal_battlefields`, `picks`
    /// (`me`, and `opponent`, None until both are in), `opponent_legend`, `history`
    /// (from its side) and `seen_before`, what it has seen of the opponent's list
    /// in earlier games, the plan's seen-before tokens.
    fn match_view<'py>(&self, py: Python<'py>, game: usize, side: &str) -> PyResult<Bound<'py, PyDict>> {
        let side = side_of(side)?;
        let i = side.index();
        let m = &self.slot(game)?.episode.m;
        let view = m.view(side);
        let plan = self.slot(game)?.episode.plan(side);
        let d = PyDict::new(py);
        d.set_item("number", view.game)?;
        d.set_item("phase", format!("{:?}", m.phase()).to_lowercase())?;
        let wins = PyDict::new(py);
        wins.set_item("me", view.wins[0])?;
        wins.set_item("opponent", view.wins[1])?;
        d.set_item("wins", wins)?;
        d.set_item("chooser", if m.chooser == side { "me" } else { "opponent" })?;
        d.set_item("registered", serde_json::to_string(&m.registered[i]).expect("a deck serializes"))?;
        d.set_item("list", serde_json::to_string(&m.current_list(Pool::standard(), side)).expect("a deck serializes"))?;
        let plan_d = PyDict::new(py);
        plan_d.set_item("swaps", plan.swaps.clone())?;
        plan_d.set_item("champion", plan.champion.as_deref())?;
        d.set_item("plan", plan_d)?;
        d.set_item("legal_battlefields", m.battlefields_for(side))?;
        let picks = PyDict::new(py);
        picks.set_item("me", m.picks[i].as_deref())?;
        // R486.5: revealed together, so the opponent's shows only once both are in.
        picks.set_item("opponent", m.revealed_picks().map(|both| both[1 - i]))?;
        d.set_item("picks", picks)?;
        d.set_item("opponent_legend", &view.opponent_legend)?;
        let history = PyList::empty(py);
        for g in &view.history {
            let row = PyDict::new(py);
            row.set_item("game", g.game)?;
            row.set_item("won", g.won)?;
            row.set_item("went_first", g.went_first)?;
            row.set_item("presented", g.presented.to_vec())?;
            row.set_item("points", g.points.to_vec())?;
            row.set_item("turns", g.turns)?;
            history.append(row)?;
        }
        d.set_item("history", history)?;
        d.set_item("seen_before", seen_dict(py, &view.seen)?)?;
        Ok(d)
    }

    /// What this side has seen of the opponent's list in earlier games: base card id to copies.
    fn seen_before<'py>(&self, py: Python<'py>, game: usize, side: &str) -> PyResult<Bound<'py, PyDict>> {
        seen_dict(py, &self.slot(game)?.episode.m.seen_before(side_of(side)?))
    }

    /// A slot's seed, its episode number and kind, its registered decks as JSON text, and by side
    /// whether each is a random legal deck and its built deck id or -1.
    fn info<'py>(&self, py: Python<'py>, game: usize) -> PyResult<Bound<'py, PyDict>> {
        let slot = self.slot(game)?;
        let d = PyDict::new(py);
        d.set_item("seed", slot.seed)?;
        d.set_item("episode", slot.number)?;
        d.set_item("kind", slot.episode.kind.as_str())?;
        d.set_item("game_seed", slot.episode.game.as_ref().map(|_| slot.episode.game_seed))?;
        d.set_item("decks", slot.episode.m.registered.iter().map(|x| serde_json::to_string(x).expect("a deck serializes")).collect::<Vec<_>>())?;
        d.set_item("random_decks", pair_dict(py, &slot.random)?)?;
        d.set_item("built", pair_dict(py, &built_ids(&slot.built))?)?;
        Ok(d)
    }

    /// As `VecEnv.set_built`: the deck builder's decks for episodes dealt from now on.
    fn set_built(&mut self, decks: Vec<(i64, String)>) -> PyResult<()> {
        self.built.set(built_list(decks)?).map_err(PyValueError::new_err)
    }

    /// The ids of the decks `set_built` gave last, in order.
    fn built_ids(&self) -> Vec<i64> {
        self.built.decks().iter().map(|(id, _)| *id).collect()
    }

    /// `builder_share`: the share of episodes dealt a built deck, while there are some.
    #[getter]
    fn builder_share(&self) -> f64 {
        self.built.share()
    }

    /// Every slot holding a built deck: (slot, seat, id), as `built_slots` without the deck's text, cheap enough
    /// to ask after every step (the trainer's `builder.live_only`).
    fn built_seats(&self) -> Vec<(usize, usize, i64)> {
        self.slots.iter().enumerate().filter_map(|(i, s)| s.built.as_ref().map(|b| (i, b.seat, b.id))).collect()
    }

    /// Every slot holding a built deck: (slot, seat, id, deck JSON text), seat 0 side a; what `restore`'s
    /// `built` takes.
    fn built_slots(&self) -> Vec<(usize, usize, i64, String)> {
        self.slots
            .iter()
            .enumerate()
            .filter_map(|(i, s)| s.built.as_ref().map(|b| (i, b.seat, b.id, serde_json::to_string(&b.deck).expect("a deck serializes"))))
            .collect()
    }

    /// Put a chosen episode in a slot, in place of whatever was there: for paired
    /// seeds and replays. The slot deals normally again once this episode ends.
    #[pyo3(signature = (game, seed, deck_a, deck_b, bo3=true))]
    fn start(&mut self, game: usize, seed: i64, deck_a: &str, deck_b: &str, bo3: bool) -> PyResult<()> {
        let a: DeckSpec = resolve_deck(deck_a)?;
        let b: DeckSpec = resolve_deck(deck_b)?;
        let kind = if bo3 { EpisodeKind::Bo3 } else { EpisodeKind::Single };
        let max_steps = self.max_steps;
        let number = self.slot(game)?.number;
        let episode = rb_sim::on_big_stack(|| Episode::new(Pool::standard(), kind, a, b, seed, max_steps)).map_err(PyValueError::new_err)?;
        let episode = if self.side_steps { episode.with_side_steps() } else { episode };
        self.slots[game] = Slot { episode, seed, number, random: [false, false], built: None };
        Ok(())
    }

    /// One decision per slot, as NumPy arrays, for the side that makes it: `VecEnv.observe`'s
    /// dict (`port/OBS.md`), with `actor` the side (0 is a, 1 is b) and one more array, `kind`:
    /// 0 a game decision, 1 sideboard, 2 battlefield, 3 order, -1 nothing. **The same arrays come
    /// back from every call, overwritten.** Nothing here reads what the other side has kept
    /// secret: `rb_sim::obs::matched`, `tests/obs_hidden.rs`.
    fn observe<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        if self.buffers.is_none() {
            let buffers = ObsBuffers::allocate(py, self.slots.len())?;
            let (array, at) = zeros(py, vec![self.slots.len()], "int8")?;
            buffers.dict.bind(py).set_item("kind", array)?;
            self.kinds_at = at;
            self.buffers = Some(buffers);
        }
        let threads = self.threads;
        let with_after = self.after;
        let kinds_at = self.kinds_at;
        let buffers = self.buffers.as_ref().expect("just made");
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let chunks: Vec<(usize, &[Slot])> = self.slots.chunks(OBSERVE_CHUNK).enumerate().map(|(i, c)| (i * OBSERVE_CHUNK, c)).collect();
        py.detach(|| {
            run_on_threads(threads, chunks, |(first, slots)| {
                for (offset, slot) in slots.iter().enumerate() {
                    let game = first + offset;
                    // SAFETY: `game` is in range for the arrays, which the dict keeps
                    // alive, and each slot belongs to one chunk and so to one thread.
                    unsafe {
                        let mut view = buffers.view(game);
                        let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            encode_episode(ObsCards::standard(), &slot.episode, with_after, &mut view);
                        }));
                        if let Err(payload) = done {
                            *failed.lock().expect("a worker never panics holding the error") = Some(format!("observe, slot {game}: {}", panic_text(&*payload)));
                        }
                        buffers.set_decision(game, slot.episode.asked_side().map(Side::index));
                        *(kinds_at as *mut i8).add(game) = kind_of(&slot.episode);
                    }
                }
            });
        });
        if let Some(message) = failed.into_inner().expect("no worker panicked") {
            return Err(PyValueError::new_err(message));
        }
        Ok(self.buffers.as_ref().expect("just made").dict.bind(py).clone())
    }

    /// Targets for the auxiliary heads, as `VecEnv.labels`: fresh arrays, **never inputs**.
    /// `last_move` names the side, not the seat. Between games `hidden_truth` is empty and
    /// `opp_deck` is the opponent's list with their plan as it stands. Filled on the worker
    /// threads with the interpreter released, as `observe`.
    fn labels<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let buffers = LabelBuffers::allocate(py, self.slots.len())?;
        let table = ObsCards::standard();
        let threads = self.threads;
        let chunks: Vec<(usize, &[Slot])> = self.slots.chunks(OBSERVE_CHUNK).enumerate().map(|(i, c)| (i * OBSERVE_CHUNK, c)).collect();
        let shared = &buffers;
        py.detach(|| {
            run_on_threads(threads, chunks, |(first, slots)| {
                for (offset, slot) in slots.iter().enumerate() {
                    let at = first + offset;
                    let episode = &slot.episode;
                    // SAFETY: `at` is in range for the arrays, which the dict keeps alive, and
                    // each slot belongs to one chunk and so to one thread.
                    unsafe {
                        if let (Some(live), Some(memory)) = (episode.game.as_ref(), episode.memory.as_ref()) {
                            if let Some(decision) = live.decision.as_ref() {
                                hidden_truth(table, &live.state, decision.actor, memory, shared.hidden(at));
                            }
                        }
                        let rows = shared.opp_deck(at);
                        for (i, &(row, copies)) in opponent_list_label(table, episode).iter().enumerate().take(rb_sim::obs::DECK_CAP) {
                            rows[i * 2] = row;
                            rows[i * 2 + 1] = copies;
                        }
                        if let Some((side, verb, card)) = episode.last_move {
                            shared.last(at).copy_from_slice(&[side + 1, verb, card]);
                        }
                    }
                }
            });
        });
        Ok(buffers.dict.bind(py).clone())
    }

    /// Put slots back where they were: each `(slot, episode number, answers)` deals that episode
    /// again and gives every answer since it began, as `VecEnv.restore`. A trainer's journal is
    /// that, whole Matches included. Not for an episode put there by `start`. `built`: as `VecEnv.restore`'s.
    #[pyo3(signature = (games, built=None))]
    fn restore(&mut self, py: Python<'_>, games: Vec<(usize, i64, Vec<usize>)>, built: Option<Vec<(usize, usize, i64, String)>>) -> PyResult<()> {
        let mut wanted: BTreeMap<usize, (i64, Vec<usize>)> = BTreeMap::new();
        for (game, number, moves) in games {
            self.slot(game)?;
            if wanted.insert(game, (number, moves)).is_some() {
                return Err(PyValueError::new_err(format!("slot {game} restored twice")));
            }
        }
        let forced = built.map(|rows| forced_built(rows, self.slots.len())).transpose()?;
        let (base_seed, bo3_share, max_steps, threads, side_steps) = (self.base_seed, self.bo3_share, self.max_steps, self.threads, self.side_steps);
        let source = self.source.clone();
        let built = self.built.clone();
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let work: Vec<(usize, &mut Slot, i64, Vec<usize>)> = self.slots.iter_mut().enumerate().filter_map(|(i, s)| wanted.remove(&i).map(|(n, m)| (i, s, n, m))).collect();
        py.detach(|| {
            run_on_threads(threads, work, |(index, slot, number, moves)| {
                let pool = Pool::standard();
                let named = forced.as_ref().map(|by_slot| by_slot.get(&index).cloned());
                let result = deal_slot(index, number, base_seed, &source, &built, named, bo3_share, max_steps, side_steps).and_then(|mut next| {
                    for (at, &pick) in moves.iter().enumerate() {
                        next.episode.answer(pool, pick).map_err(|e| format!("slot {index} episode {number}: answer {at}: {e}"))?;
                    }
                    if next.episode.is_over() {
                        return Err(format!("slot {index} episode {number}: over after its {} answers", moves.len()));
                    }
                    // Told already, before the checkpoint.
                    next.episode.ended.clear();
                    Ok(next)
                });
                match result {
                    Ok(next) => *slot = next,
                    Err(message) => *failed.lock().expect("a worker never panics holding the error") = Some(message),
                }
            });
        });
        match failed.into_inner().expect("no worker panicked") {
            Some(message) => Err(PyValueError::new_err(message)),
            None => Ok(()),
        }
    }

    /// A Rust agent's answer for each of `slots`, without taking it, as `VecEnv.agent_picks`.
    /// These agents only play games, so around a game they present a battlefield and choose the
    /// turn order at random, from a stream named by the slot's seed and how far it has got, and
    /// never sideboard. A panic answers 0 and counts in `agent_errors`.
    fn agent_picks(&mut self, py: Python<'_>, spec: &str, slots: Vec<usize>) -> PyResult<Vec<usize>> {
        for &slot in &slots {
            self.slot(slot)?;
        }
        give_agent(spec, take_agent(spec).map_err(PyValueError::new_err)?);
        let mut seen = HashSet::new();
        for &slot in &slots {
            if !seen.insert(slot) {
                return Err(PyValueError::new_err(format!("slot {slot} named twice")));
            }
        }
        let mut wanted: Vec<(usize, &Slot)> = slots.iter().enumerate().map(|(at, &slot)| (at, &self.slots[slot])).collect();
        let mut work: Vec<Vec<(usize, &Slot)>> = Vec::new();
        while !wanted.is_empty() {
            let rest = wanted.split_off(wanted.len().min(AGENT_CHUNK));
            work.push(std::mem::replace(&mut wanted, rest));
        }
        let picks: Mutex<Vec<usize>> = Mutex::new(vec![0; slots.len()]);
        let errors: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let threads = self.threads;
        py.detach(|| {
            run_on_threads(threads, work, |chunk| {
                let mut agent = match take_agent(spec) {
                    Ok(agent) => agent,
                    Err(message) => {
                        errors.lock().expect("a worker never panics holding the list").push(message);
                        return;
                    }
                };
                for (at, slot) in chunk {
                    let episode = &slot.episode;
                    let number = episode.m.game_number() as i64;
                    let chosen = match episode.asked() {
                        None => Ok(0),
                        Some(Asked::Sideboard { .. }) => Ok(0),
                        Some(Asked::Battlefield { side, options }) => Ok(Rng::new(i64::from(mix(slot.seed, &[AGENT_SALT, number, side.index() as i64, 1]))).below(options.len())),
                        Some(Asked::Order { side }) => Ok(Rng::new(i64::from(mix(slot.seed, &[AGENT_SALT, number, side.index() as i64, 2]))).below(2)),
                        Some(Asked::Game) => {
                            let live = episode.game.as_ref().expect("the question is about it");
                            let decision = live.decision.as_ref().expect("the game waits on a decision");
                            let mut r = Rng::new(i64::from(mix(slot.seed, &[AGENT_SALT, number, live.steps as i64])));
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| agent.choose(&live.state, decision.actor, &decision.moves, &mut r))).map_err(|payload| format!("{spec}: {}", panic_text(&*payload)))
                        }
                    };
                    match chosen {
                        Ok(pick) if pick < episode.option_count().max(1) => picks.lock().expect("a worker never panics holding the list")[at] = pick,
                        Ok(pick) => errors.lock().expect("a worker never panics holding the list").push(format!("{spec}: answer {pick} of {}", episode.option_count())),
                        Err(message) => errors.lock().expect("a worker never panics holding the list").push(message),
                    }
                }
                give_agent(spec, agent);
            });
        });
        let errors = errors.into_inner().expect("no worker panicked");
        self.agent_errors += errors.len();
        if self.agent_error_text.is_none() {
            self.agent_error_text = errors.into_iter().next();
        }
        Ok(picks.into_inner().expect("no worker panicked"))
    }

    /// Agent choices that panicked or named no answer, and so took answer 0.
    #[getter]
    fn agent_errors(&self) -> usize {
        self.agent_errors
    }

    /// The first of those.
    #[getter]
    fn agent_error_text(&self) -> Option<String> {
        self.agent_error_text.clone()
    }

    /// Answer decisions and step those slots on the worker threads: `{slot: option}`,
    /// or a list with one option per slot of `awaiting()`. Slots not named wait.
    ///
    /// Returns what finished, as dicts: `type: "game"` for each game with `reason`
    /// and either `record` (the game, by side) or `no_result`; `type: "episode"`
    /// for each episode with `winner` (`a`, `b`, or None with `no_result`), `wins`,
    /// `games`, `kind` and `legends`. That slot has already been dealt again.
    fn step<'py>(&mut self, py: Python<'py>, picks: Bound<'py, PyAny>) -> PyResult<Bound<'py, PyList>> {
        let pairs: Vec<(usize, usize)> = if let Ok(map) = picks.cast::<PyDict>() {
            map.iter().map(|(k, v)| Ok((k.extract()?, v.extract()?))).collect::<PyResult<_>>()?
        } else {
            let list: Vec<usize> = picks.extract()?;
            let waiting = self.awaiting();
            if list.len() != waiting.len() {
                return Err(PyValueError::new_err(format!("{} picks for {} slots awaiting", list.len(), waiting.len())));
            }
            waiting.into_iter().zip(list).collect()
        };
        let mut seen = HashSet::new();
        for (game, pick) in &pairs {
            if !seen.insert(*game) {
                return Err(PyValueError::new_err(format!("slot {game} answered twice")));
            }
            let count = self.slot(*game)?.episode.option_count();
            if *pick >= count {
                return Err(PyIndexError::new_err(format!("slot {game} has {count} options, no option {pick}")));
            }
        }
        let wanted: BTreeMap<usize, usize> = pairs.into_iter().collect();
        let mut slots = std::mem::take(&mut self.slots);
        let answers: Vec<(&mut Slot, usize, Option<usize>)> = slots.iter_mut().enumerate().filter_map(|(i, s)| wanted.get(&i).map(|p| (s, i, Some(*p)))).collect();
        let result = self.apply_on_threads(py, answers);
        self.slots = slots;
        result
    }

    /// Every waiting slot takes the random agent's answer, from that episode's
    /// own streams: in a game, the stream `runGame` uses. Returns what finished.
    fn step_random<'py>(&mut self, py: Python<'py>) -> PyResult<Bound<'py, PyList>> {
        let mut slots = std::mem::take(&mut self.slots);
        let answers: Vec<(&mut Slot, usize, Option<usize>)> = slots.iter_mut().enumerate().filter(|(_, s)| !s.episode.is_over()).map(|(i, s)| (s, i, None)).collect();
        let result = self.apply_on_threads(py, answers);
        self.slots = slots;
        result
    }
}
