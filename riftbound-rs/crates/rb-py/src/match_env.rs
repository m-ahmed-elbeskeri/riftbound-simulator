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

use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;

use pyo3::exceptions::{PyIndexError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_core::{mix, Rng};
use rb_engine::state::player_key;
use rb_sim::bo3::{Asked, Episode, EpisodeKind, GameEnded, NoResult, PlayedGame, SeenCards, Side, SideboardOption};
use rb_sim::{DeckSpec, Pool, MAX_STEPS};

use crate::{deck_source, resolve_deck, run_on_threads, DeckSource};

/// Salts for an episode's seed from the environment's seed, its slot and its
/// number, and for which kind it is, apart from every salt `sim/` uses.
const EPISODE_SALT: i64 = 0xb8e;
const KIND_SALT: i64 = 0xb8f;

struct Slot {
    episode: Episode,
    seed: i64,
    number: i64,
}

/// What `step` hands to Python: a game's end, then the episode's if that ended it.
enum Finished {
    Game { slot: usize, number: i64, game: GameEnded },
    Episode { slot: usize, number: i64, seed: i64, kind: EpisodeKind, winner: Option<Side>, wins: [i64; 2], no_result: Option<NoResult>, games: usize, legends: [String; 2] },
}

fn deal_slot(slot: usize, number: i64, base_seed: i64, source: &DeckSource, bo3_share: f64, max_steps: usize) -> Result<Slot, String> {
    let seed = i64::from(mix(base_seed, &[EPISODE_SALT, slot as i64, number]));
    let [a, b] = source.deal(seed);
    let draw = Rng::new(i64::from(mix(seed, &[KIND_SALT]))).next_f64();
    let kind = if draw < bo3_share { EpisodeKind::Bo3 } else { EpisodeKind::Single };
    Ok(Slot { episode: Episode::new(Pool::standard(), kind, a, b, seed, max_steps)?, seed, number })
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
#[pyclass]
pub struct MatchEnv {
    slots: Vec<Slot>,
    source: DeckSource,
    base_seed: i64,
    bo3_share: f64,
    threads: usize,
    max_steps: usize,
    finished_total: usize,
}

impl MatchEnv {
    fn slot(&self, game: usize) -> PyResult<&Slot> {
        self.slots.get(game).ok_or_else(|| PyIndexError::new_err(format!("no game {game}: there are {}", self.slots.len())))
    }

    fn apply_on_threads<'py>(&mut self, py: Python<'py>, answers: Vec<(&mut Slot, usize, Option<usize>)>) -> PyResult<Bound<'py, PyList>> {
        let done: Mutex<Vec<(usize, usize, Finished)>> = Mutex::new(Vec::new());
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let (base_seed, bo3_share, max_steps, threads) = (self.base_seed, self.bo3_share, self.max_steps, self.threads);
        let source = self.source.clone();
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
                    rows.push(Finished::Game { slot: index, number: slot.number, game });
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
                    });
                    match deal_slot(index, slot.number + 1, base_seed, &source, bo3_share, max_steps) {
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
                Finished::Game { slot, number, game } => {
                    d.set_item("type", "game")?;
                    d.set_item("slot", slot)?;
                    d.set_item("episode", number)?;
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
                Finished::Episode { slot, number, seed, kind, winner, wins, no_result, games, legends } => {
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
    #[pyo3(signature = (n_games, seed=1, decks=None, bo3_share=1.0, threads=4, max_steps=MAX_STEPS))]
    fn new(py: Python<'_>, n_games: usize, seed: i64, decks: Option<Bound<'_, PyAny>>, bo3_share: f64, threads: usize, max_steps: usize) -> PyResult<Self> {
        let source = deck_source(decks)?;
        let threads = threads.max(1);
        let dealt: Mutex<Vec<(usize, Result<Slot, String>)>> = Mutex::new(Vec::with_capacity(n_games));
        py.detach(|| {
            run_on_threads(threads, (0..n_games).collect(), |i| {
                let slot = deal_slot(i, 0, seed, &source, bo3_share, max_steps);
                dealt.lock().expect("a worker never panics holding the list").push((i, slot));
            });
        });
        let mut dealt = dealt.into_inner().expect("no worker panicked");
        dealt.sort_by_key(|row| row.0);
        let slots = dealt.into_iter().map(|(_, slot)| slot.map_err(PyValueError::new_err)).collect::<PyResult<Vec<_>>>()?;
        Ok(MatchEnv { slots, source, base_seed: seed, bo3_share, threads, max_steps, finished_total: 0 })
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
                for option in options {
                    match option {
                        SideboardOption::Done => out.append(row("done", None, "done sideboarding".to_owned())?)?,
                        SideboardOption::Exchange { into, out: gone, champion } => {
                            let text = match champion {
                                Some(c) => format!("bring in {}, take out {}, {} becomes the champion", name(into), name(gone), name(c)),
                                None => format!("bring in {}, take out {}", name(into), name(gone)),
                            };
                            let d = row("exchange", Some(into), text)?;
                            d.set_item("out", gone)?;
                            d.set_item("champion", champion.as_deref())?;
                            out.append(d)?;
                        }
                        SideboardOption::Champion(id) => out.append(row("champion", Some(id), format!("{} becomes the champion", name(id)))?)?,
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

    /// A slot's seed, its episode number and kind, and its registered decks as JSON text.
    fn info<'py>(&self, py: Python<'py>, game: usize) -> PyResult<Bound<'py, PyDict>> {
        let slot = self.slot(game)?;
        let d = PyDict::new(py);
        d.set_item("seed", slot.seed)?;
        d.set_item("episode", slot.number)?;
        d.set_item("kind", slot.episode.kind.as_str())?;
        d.set_item("game_seed", slot.episode.game.as_ref().map(|_| slot.episode.game_seed))?;
        d.set_item("decks", slot.episode.m.registered.iter().map(|x| serde_json::to_string(x).expect("a deck serializes")).collect::<Vec<_>>())?;
        Ok(d)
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
        self.slots[game] = Slot { episode, seed, number };
        Ok(())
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
