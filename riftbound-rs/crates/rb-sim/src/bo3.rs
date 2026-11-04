//! `sim/match-runner.ts`: a best-of-three Match without a screen (plan B8), on
//! the engine's R486 bookkeeping in `rb_engine::r#match`. The TypeScript is the
//! oracle; `tests/bo3.rs` reproduces whole Matches of `sim-diff.ts matches` from
//! their seeds.
//!
//! Three layers: [`Match`] is the rules (sideboarding between games, 403.4 and
//! 601.1.c; who decides the turn order, 407.1, 407.2 and 407.4; both battlefields
//! chosen before either is revealed, R486.5). [`run_match`] asks two
//! [`MatchAgent`]s and hands the games to a [`GamePlayer`]. [`Episode`] is the same
//! rules one decision at a time, for `rb-py`'s `MatchEnv`.
//!
//! **A game that ends without a winner** (the move limit, no legal moves, an
//! engine error) gives no game win and removes no battlefield: nothing is
//! recorded, and the Match ends with no winner and the reason in
//! [`Match::no_result`], as `sim/match-runner.ts` explains.

use std::collections::{BTreeMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};

use rb_core::{mix, Rng};
use rb_data::{BestOf, CardType, ChainItem, DuelSeat, GameEvent, GameState, IndexMap, MatchState, PlayerId, Str};
use rb_engine::r#match::{game_wins, legal_battlefields, match_winner, record_game};
use rb_engine::state::player_key;

use crate::agents::{Agent, RandomAgent};
use crate::deck::{sideboard_count, sideboarded, validate_spec, DeckSpec};
use crate::game::{panic_text, Game, MAX_STEPS};
use crate::moves::base_id;
use crate::obs::{move_summary, ObsCards, ObsMemory};
use crate::pool::{is_signature, Pool};

/// Who decides game 1's turn order, and each side's random agent.
pub const CHOOSER_SALT: i64 = 0x407;
pub const RANDOM_AGENT_SALT: i64 = 0xb08;

/// A Match player, for the whole Match. Which of them is `p1` changes from game
/// to game, because `p1` is whoever plays first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Side {
    A,
    B,
}

impl Side {
    pub const BOTH: [Side; 2] = [Side::A, Side::B];

    pub fn other(self) -> Side {
        match self {
            Side::A => Side::B,
            Side::B => Side::A,
        }
    }

    pub fn index(self) -> usize {
        match self {
            Side::A => 0,
            Side::B => 1,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Side::A => "a",
            Side::B => "b",
        }
    }

    /// The engine's Match is keyed by `p1`/`p2`; here those are just the two sides.
    fn seat(self) -> DuelSeat {
        match self {
            Side::A => DuelSeat::P1,
            Side::B => DuelSeat::P2,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Sideboard,
    Battlefield,
    Order,
    Playing,
    Over,
}

/// `(in, out)`, off the registered list.
pub type Swap = (String, String);

/// The cards of one player that the other has seen in a game: base card id to
/// the most copies seen, Main Deck cards only. [`RevealTracker`] says what counts.
pub type SeenCards = BTreeMap<String, i64>;

/// A game's end, in seats.
#[derive(Debug, Clone)]
pub struct GameResult {
    pub winner: PlayerId,
    pub points: [i64; 2],
    pub turn: i64,
    pub steps: usize,
    /// By seat, `[p1, p2]`.
    pub revealed: [SeenCards; 2],
}

/// What opens a game: the two lists in seat order, their picks and the game's seed.
#[derive(Debug, Clone)]
pub struct GameStart {
    pub first: DeckSpec,
    pub second: DeckSpec,
    pub first_battlefield: String,
    pub second_battlefield: String,
    pub seed: i64,
    /// Counts from 1.
    pub game: usize,
    /// The side in seat p1.
    pub first_side: Side,
}

/// One finished game of a Match, by side (`[a, b]`) wherever there are two.
#[derive(Debug, Clone)]
pub struct PlayedGame {
    pub game: usize,
    /// Who played first (and so was `p1`).
    pub first: Side,
    /// Who decided the turn order.
    pub chooser: Side,
    pub presented: [String; 2],
    pub winner: Side,
    pub points: [i64; 2],
    pub turns: i64,
    pub steps: usize,
    pub swaps: [Vec<Swap>; 2],
    pub champion: [String; 2],
    /// By owner.
    pub revealed: [SeenCards; 2],
    /// What each side may present next, once this game has been recorded.
    pub legal_after: [Vec<String>; 2],
}

/// Why a Match stopped with no winner: the game that had none.
#[derive(Debug, Clone, PartialEq)]
pub struct NoResult {
    pub game: usize,
    pub reason: String,
    pub error: Option<String>,
    pub steps: usize,
}

#[derive(Debug, Clone)]
struct LiveGame {
    first: Side,
    chooser: Side,
    presented: [String; 2],
    champion: [String; 2],
}

/// `MatchCore`: a Match between games or during one.
#[derive(Debug, Clone)]
pub struct Match {
    pub seed: i64,
    /// By side, for the whole Match (403.4: each game starts again from these).
    pub registered: [DeckSpec; 2],
    pub state: MatchState,
    /// Sideboard swaps for the coming game.
    pub swaps: [Vec<Swap>; 2],
    pub champion: [Option<String>; 2],
    pub ready: [bool; 2],
    pub picks: [Option<String>; 2],
    /// 407.1 / 407.4: who decides whether to play first or last this game.
    pub chooser: Side,
    live: Option<LiveGame>,
    pub history: Vec<PlayedGame>,
    pub no_result: Option<NoResult>,
}

impl Match {
    pub fn new(pool: &Pool, a: DeckSpec, b: DeckSpec, seed: i64) -> Result<Match, String> {
        for (side, spec) in [("a", &a), ("b", &b)] {
            let errors = validate_spec(pool, spec);
            if !errors.is_empty() {
                return Err(format!("deck {side} ({}) is not legal: {}", spec.name, errors.join(", ")));
            }
        }
        let bf = |spec: &DeckSpec| spec.battlefields.iter().map(Str::from).collect::<Vec<Str>>();
        let mut pools = IndexMap::default();
        pools.insert("p1".into(), bf(&a));
        pools.insert("p2".into(), bf(&b));
        Ok(Match {
            seed,
            registered: [a, b],
            state: MatchState { best_of: BestOf::Number(3), pools, games: Vec::new() },
            swaps: [Vec::new(), Vec::new()],
            champion: [None, None],
            // 403.4: sideboards are used between games, so not before game 1.
            ready: [true, true],
            picks: [None, None],
            // 407.2: any random method picks the designated player; the seed is ours.
            chooser: if mix(seed, &[CHOOSER_SALT]) % 2 == 0 { Side::A } else { Side::B },
            live: None,
            history: Vec::new(),
            no_result: None,
        })
    }

    pub fn winner(&self) -> Option<Side> {
        match_winner(&self.state).map(|w| if w == DuelSeat::P1 { Side::A } else { Side::B })
    }

    pub fn phase(&self) -> Phase {
        if self.winner().is_some() || self.no_result.is_some() {
            Phase::Over
        } else if self.live.is_some() {
            Phase::Playing
        } else if !self.ready[0] || !self.ready[1] {
            Phase::Sideboard
        } else if self.picks[0].is_none() || self.picks[1].is_none() {
            Phase::Battlefield
        } else {
            Phase::Order
        }
    }

    /// Counts from 1: the coming or running game.
    pub fn game_number(&self) -> usize {
        self.history.len() + 1
    }

    pub fn wins(&self, side: Side) -> i64 {
        game_wins(&self.state, &side.seat())
    }

    /// The list a side plays the coming game with.
    pub fn current_list(&self, pool: &Pool, side: Side) -> DeckSpec {
        let i = side.index();
        sideboarded(pool, &self.registered[i], &self.swaps[i], self.champion[i].as_deref()).0
    }

    /// R486.5: one of your three, never one used in a game somebody won.
    pub fn battlefields_for(&self, side: Side) -> Vec<String> {
        legal_battlefields(&self.state, &side.seat()).into_iter().map(String::from).collect()
    }

    /// Set a side's whole plan for the coming game. An illegal plan is refused, and nothing changes.
    pub fn change_sideboard(&mut self, pool: &Pool, side: Side, swaps: Vec<Swap>, champion: Option<String>) -> Result<(), String> {
        let i = side.index();
        if self.phase() != Phase::Sideboard || self.ready[i] {
            return Err("sideboarding is only between games, before you say ready".to_owned());
        }
        let (_, errors) = sideboarded(pool, &self.registered[i], &swaps, champion.as_deref());
        if !errors.is_empty() {
            return Err(format!("not a legal change: {}", errors.join(", ")));
        }
        self.swaps[i] = swaps;
        self.champion[i] = champion;
        Ok(())
    }

    pub fn confirm_sideboard(&mut self, side: Side) -> Result<(), String> {
        if self.phase() != Phase::Sideboard {
            return Err("nothing to confirm right now".to_owned());
        }
        self.ready[side.index()] = true;
        Ok(())
    }

    /// Choose a battlefield. It stays secret until both are in (R486.5: placed simultaneously).
    pub fn present_battlefield(&mut self, side: Side, id: &str) -> Result<(), String> {
        if self.phase() != Phase::Battlefield {
            return Err("battlefields are chosen after sideboarding and before the game".to_owned());
        }
        let i = side.index();
        if self.picks[i].is_some() {
            return Err("you have already chosen your battlefield".to_owned());
        }
        if !self.battlefields_for(side).iter().any(|b| b == id) {
            return Err(format!("you can't present {id} (not yours, or already used this match)"));
        }
        self.picks[i] = Some(id.to_owned());
        Ok(())
    }

    /// Both picks once both are in: revealed together (R486.5).
    pub fn revealed_picks(&self) -> Option<[&str; 2]> {
        match (&self.picks[0], &self.picks[1]) {
            (Some(a), Some(b)) => Some([a, b]),
            _ => None,
        }
    }

    /// The designated player decides, once both battlefields are revealed, and the game opens.
    pub fn choose_order(&mut self, pool: &Pool, side: Side, first: bool) -> Result<GameStart, String> {
        if self.phase() != Phase::Order {
            return Err("the turn order is chosen once both battlefields are revealed".to_owned());
        }
        if side != self.chooser {
            return Err("the other player chooses the turn order this game".to_owned());
        }
        let going = if first { side } else { side.other() };
        let presented = [self.picks[0].clone().expect("the phase says both are in"), self.picks[1].clone().expect("the phase says both are in")];
        let lists = [self.current_list(pool, Side::A), self.current_list(pool, Side::B)];
        let start = GameStart {
            first: lists[going.index()].clone(),
            second: lists[going.other().index()].clone(),
            first_battlefield: presented[going.index()].clone(),
            second_battlefield: presented[going.other().index()].clone(),
            seed: i64::from(mix(self.seed, &[self.history.len() as i64 + 1])),
            game: self.game_number(),
            first_side: going,
        };
        self.live = Some(LiveGame { first: going, chooser: side, presented, champion: [lists[0].champion.clone(), lists[1].champion.clone()] });
        Ok(start)
    }

    /// Record a finished game and open the next one's setup. Returns who has now taken the Match.
    pub fn record_result(&mut self, result: GameResult) -> Option<Side> {
        let live = self.live.take().expect("record_result is for a live game");
        let first = live.first;
        let winner = if result.winner == PlayerId::P1 { first } else { first.other() };
        let by_side = |seats: [i64; 2]| if first == Side::A { seats } else { [seats[1], seats[0]] };
        let [p1_seen, p2_seen] = result.revealed;
        let revealed = if first == Side::A { [p1_seen, p2_seen] } else { [p2_seen, p1_seen] };
        // R486.5: with a winner, the battlefields that were used are removed.
        let mut presented_map: IndexMap<Str, Str> = IndexMap::default();
        presented_map.insert("p1".into(), live.presented[0].as_str().into());
        presented_map.insert("p2".into(), live.presented[1].as_str().into());
        self.state = record_game(&self.state, &presented_map, Some(&winner.seat()));
        let played = PlayedGame {
            game: self.history.len() + 1,
            first,
            chooser: live.chooser,
            presented: live.presented,
            winner,
            points: by_side(result.points),
            turns: result.turn,
            steps: result.steps,
            swaps: std::mem::take(&mut self.swaps),
            champion: live.champion,
            revealed,
            legal_after: [self.battlefields_for(Side::A), self.battlefields_for(Side::B)],
        };
        self.history.push(played);
        self.picks = [None, None];
        // 403.4: each game's swaps start again from the registered list.
        self.champion = [None, None];
        let has_sideboard = |spec: &DeckSpec| spec.sideboard.as_ref().is_some_and(|side| !side.is_empty());
        self.ready = [!has_sideboard(&self.registered[0]), !has_sideboard(&self.registered[1])];
        // 407.4: the loser of the previous game chooses to play first or last.
        self.chooser = winner.other();
        self.winner()
    }

    /// A game with no winner: no win, no battlefield removed, and the Match stops.
    pub fn abandon_game(&mut self, no_result: NoResult) {
        self.no_result = Some(no_result);
        self.live = None;
    }

    /// What `viewer` has seen of the opponent's list in the games so far: the most copies in any one game.
    pub fn seen_before(&self, viewer: Side) -> SeenCards {
        let mut out = SeenCards::new();
        for game in &self.history {
            for (id, &n) in &game.revealed[viewer.other().index()] {
                let at = out.entry(id.clone()).or_insert(0);
                *at = (*at).max(n);
            }
        }
        out
    }

    /// What a call may read: nothing the opponent has kept secret.
    pub fn view(&self, side: Side) -> MatchView {
        let i = side.index();
        let o = side.other().index();
        MatchView {
            side,
            game: self.game_number(),
            wins: [self.wins(side), self.wins(side.other())],
            registered: self.registered[i].clone(),
            opponent_legend: self.registered[o].legend.clone(),
            seen: self.seen_before(side),
            history: self
                .history
                .iter()
                .map(|g| ViewedGame {
                    game: g.game,
                    won: g.winner == side,
                    went_first: g.first == side,
                    presented: [g.presented[i].clone(), g.presented[o].clone()],
                    points: [g.points[i], g.points[o]],
                    turns: g.turns,
                })
                .collect(),
        }
    }
}

/// What each call may read. `[me, opponent]` wherever there are two.
#[derive(Debug, Clone)]
pub struct MatchView {
    pub side: Side,
    pub game: usize,
    pub wins: [i64; 2],
    /// The list you registered: the 40, the sideboard, the three battlefields.
    pub registered: DeckSpec,
    pub opponent_legend: String,
    /// What you have seen of the opponent's list in earlier games.
    pub seen: SeenCards,
    pub history: Vec<ViewedGame>,
}

#[derive(Debug, Clone)]
pub struct ViewedGame {
    pub game: usize,
    pub won: bool,
    pub went_first: bool,
    pub presented: [String; 2],
    pub points: [i64; 2],
    pub turns: i64,
}

// ---------------------------------------------------------------------------
// Information between games
// ---------------------------------------------------------------------------

/// What one game shows each player of the other's list (the plan's seen-before
/// tokens). A card counts once the opponent has seen that instance: it has been
/// in a public zone at a decision (R107: the board, the trash, banishment, the
/// Champion Zone, the chain), or revealed (R424). Hands, decks and Facedown Zones
/// are private, and looking is not revealing (R424.2.b). `RevealTracker` in
/// `sim/match-runner.ts` has the reasoning.
#[derive(Debug, Clone)]
pub struct RevealTracker {
    noted: HashSet<Str>,
    seen: [SeenCards; 2],
    /// The lists the two seats play this game: only their Main Deck cards count.
    mains: [IndexMap<Str, ()>; 2],
}

impl RevealTracker {
    pub fn new(first: &DeckSpec, second: &DeckSpec) -> RevealTracker {
        let main = |spec: &DeckSpec| spec.main.iter().filter(|(_, &n)| n >= 1).map(|(id, _)| (Str::from(id), ())).collect();
        RevealTracker { noted: HashSet::new(), seen: [SeenCards::new(), SeenCards::new()], mains: [main(first), main(second)] }
    }

    fn note(&mut self, id: Str) {
        if !self.noted.insert(id) {
            return;
        }
        let seat = if id.starts_with("p1-") {
            0
        } else if id.starts_with("p2-") {
            1
        } else {
            return;
        };
        let base = base_id(&id);
        if self.mains[seat].contains_key(base) {
            *self.seen[seat].entry(base.to_owned()).or_insert(0) += 1;
        }
    }

    pub fn observe(&mut self, state: &GameState, events: &[GameEvent]) {
        for p in state.turn_order.iter() {
            let Some(player) = state.players.get(player_key(p)) else { continue };
            for &id in player.trash.iter() {
                self.note(id);
            }
            for &id in player.banished.iter() {
                self.note(id);
            }
            if let Some(id) = player.champion {
                self.note(id);
            }
        }
        for &id in state.permanents.keys() {
            self.note(id);
        }
        for item in state.chain.iter() {
            match item {
                ChainItem::Spell { card_id, .. } => self.note(*card_id),
                ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => self.note(*source_id),
            }
        }
        for &id in state.revealed.iter() {
            self.note(id);
        }
        for event in events {
            if let GameEvent::CardRevealed { card_id, .. } = event {
                self.note(*card_id);
            }
        }
    }

    /// By seat, `[p1, p2]`.
    pub fn into_cards(self) -> [SeenCards; 2] {
        self.seen
    }
}

// ---------------------------------------------------------------------------
// Sideboarding, one decision at a time
// ---------------------------------------------------------------------------

/// A side's plan for one game.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SideboardPlan {
    pub swaps: Vec<Swap>,
    pub champion: Option<String>,
}

/// One step of building a plan (B8: "take out X, bring in Y", or "done"). An
/// exchange taking out the champion's last copy names the new champion with it,
/// because 403.4.a needs a champion in the deck at every step.
#[derive(Debug, Clone, PartialEq)]
pub enum SideboardOption {
    Done,
    Exchange { into: String, out: String, champion: Option<String> },
    Champion(String),
}

impl SideboardOption {
    /// `optionKey`: as text, for logs and for comparing lists between languages.
    pub fn key(&self) -> String {
        match self {
            SideboardOption::Done => "done".to_owned(),
            SideboardOption::Exchange { into, out, champion } => match champion {
                Some(c) => format!("{into}<{out}!{c}"),
                None => format!("{into}<{out}"),
            },
            SideboardOption::Champion(id) => format!("!{id}"),
        }
    }
}

/// The legal next steps of a plan. A card brought in stays in and each registered
/// sideboard card comes in at most once, so a plan is at most 10 exchanges
/// (601.1.c.1) and always ends; the champion alone changes at most once.
///
/// `sideboardOptions` asks [`sideboarded`] about every step, which here costs up to
/// 281 validations of a whole list a question. An ordinary exchange can't fail from
/// a legal list, so only the rest are asked ([`sideboard_options_checked`] asks about
/// them all; `tests/bo3.rs` and the differential compare the two).
pub fn sideboard_options(pool: &Pool, registered: &DeckSpec, plan: &SideboardPlan) -> Result<Vec<SideboardOption>, String> {
    options_of(pool, registered, plan, false)
}

/// [`sideboard_options`] with every step put to [`sideboarded`], as the TypeScript does.
pub fn sideboard_options_checked(pool: &Pool, registered: &DeckSpec, plan: &SideboardPlan) -> Result<Vec<SideboardOption>, String> {
    options_of(pool, registered, plan, true)
}

/// Whether exchanging this pair can only give a legal list, from a legal list and
/// keeping a copy of the champion. Main deck and sideboard together stay the same
/// cards, so the sideboard's own checks (601.1.c) can't change, and their copy and
/// signature limits, which count both, hold the deck's too. What is left is asked of
/// `sideboarded`: a signature card coming in (601.1.c does not check its tag against
/// the Legend, the deck does), another card of the same name (the deck counts by
/// name, the sideboard by id), Neeko (the deck's chosen legends follow it), or a card
/// going out that a sideboard may not hold.
fn exchange_is_plain(pool: &Pool, list: &DeckSpec, into: &str, out: &str) -> bool {
    let (Some(coming), Some(going)) = (pool.get(into), pool.get(out)) else { return false };
    !is_signature(coming)
        && coming.legend_choices.is_none()
        && going.legend_choices.is_none()
        && matches!(going.r#type, CardType::Unit | CardType::Spell | CardType::Gear)
        && list.main.keys().all(|id| id == into || pool.get(id).is_some_and(|c| c.name != coming.name))
}

fn options_of(pool: &Pool, registered: &DeckSpec, plan: &SideboardPlan, check_all: bool) -> Result<Vec<SideboardOption>, String> {
    let (list, errors) = sideboarded(pool, registered, &plan.swaps, plan.champion.as_deref());
    if !errors.is_empty() {
        return Err(format!("not a legal plan: {}", errors.join(", ")));
    }
    let empty = indexmap::IndexMap::new();
    let side = registered.sideboard.as_ref().unwrap_or(&empty);
    let mut left: IndexMap<&str, i64> = side.iter().map(|(id, &n)| (id.as_str(), n)).collect();
    let mut brought: IndexMap<&str, i64> = IndexMap::default();
    for (into, _) in &plan.swaps {
        *left.entry(into.as_str()).or_insert(0) -= 1;
        *brought.entry(into.as_str()).or_insert(0) += 1;
    }
    let champions: Vec<&str> = pool.eligible_champions(pool.card(&registered.legend)).iter().map(|c| c.id.as_str()).collect();
    let main_of = |id: &str| list.main.get(id).copied().unwrap_or(0);
    let legal = |swaps: &[Swap], champion: Option<&str>| sideboarded(pool, registered, swaps, champion).1.is_empty();
    let mut options = vec![SideboardOption::Done];
    for into in side.keys() {
        if left.get(into.as_str()).copied().unwrap_or(0) < 1 {
            continue;
        }
        for out in list.main.keys() {
            if out == into || main_of(out) - brought.get(out.as_str()).copied().unwrap_or(0) < 1 {
                continue;
            }
            let swaps = || {
                let mut swaps = plan.swaps.clone();
                swaps.push((into.clone(), out.clone()));
                swaps
            };
            if *out == list.champion && main_of(out) == 1 {
                for &c in &champions {
                    if c == out || (c != into && main_of(c) < 1) {
                        continue;
                    }
                    if legal(&swaps(), Some(c)) {
                        options.push(SideboardOption::Exchange { into: into.clone(), out: out.clone(), champion: Some(c.to_owned()) });
                    }
                }
            } else if (!check_all && exchange_is_plain(pool, &list, into, out)) || legal(&swaps(), plan.champion.as_deref()) {
                options.push(SideboardOption::Exchange { into: into.clone(), out: out.clone(), champion: None });
            }
        }
    }
    if plan.champion.is_none() {
        for &c in &champions {
            if c != list.champion && main_of(c) >= 1 && legal(&plan.swaps, Some(c)) {
                options.push(SideboardOption::Champion(c.to_owned()));
            }
        }
    }
    Ok(options)
}

impl SideboardPlan {
    /// The plan after taking this step. `Done` leaves it as it is.
    pub fn take(&mut self, option: &SideboardOption) {
        match option {
            SideboardOption::Done => {}
            SideboardOption::Exchange { into, out, champion } => {
                self.swaps.push((into.clone(), out.clone()));
                if champion.is_some() {
                    self.champion.clone_from(champion);
                }
            }
            SideboardOption::Champion(id) => self.champion = Some(id.clone()),
        }
    }
}

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

/// A player's decisions around the games. `sideboard` is called before games 2
/// and 3 if the list has a sideboard. `battlefield` before every game; both
/// sides' views are built before either is asked, so neither answer can reach the
/// other. `order` for the designated player: true is "I play first".
pub trait MatchAgent {
    fn sideboard(&mut self, pool: &Pool, view: &MatchView) -> SideboardPlan;
    fn battlefield(&mut self, view: &MatchView, options: &[String]) -> String;
    /// `presented` is `[mine, theirs]`.
    fn order(&mut self, view: &MatchView, presented: [&str; 2]) -> bool;
}

/// A game as a [`GamePlayer`] hands it back.
#[derive(Debug, Clone)]
pub struct PlayedOut {
    pub winner: Option<PlayerId>,
    pub points: [i64; 2],
    pub turn: i64,
    pub steps: usize,
    /// `winner`, `maxSteps`, `noMoves` or `error`.
    pub reason: String,
    pub error: Option<String>,
    /// By seat, `[p1, p2]`.
    pub revealed: [SeenCards; 2],
}

/// Plays one game to its end.
pub trait GamePlayer {
    fn play(&mut self, pool: &Pool, start: &GameStart) -> PlayedOut;
}

fn start_game(pool: &Pool, start: &GameStart, max_steps: usize) -> Result<Game, String> {
    let picks = [Some(start.first_battlefield.as_str()), Some(start.second_battlefield.as_str())];
    let state = crate::setup::deal(pool, &start.first, &start.second, start.seed, picks)?;
    Ok(Game::new(state, max_steps))
}

/// `agentGames` with the random agent on both sides: the agents' one generator is
/// `Game::agent_rng(seed)`, as in `runGame`.
#[derive(Debug, Clone)]
pub struct RandomGames {
    pub max_steps: usize,
}

impl Default for RandomGames {
    fn default() -> Self {
        RandomGames { max_steps: MAX_STEPS }
    }
}

fn game_outcome(game: &Game, tracker: RevealTracker) -> PlayedOut {
    let points = game.points();
    let end = game.end.as_ref().expect("the game is over");
    PlayedOut {
        winner: game.state.winner,
        points: [points.first().copied().unwrap_or(0), points.get(1).copied().unwrap_or(0)],
        turn: game.state.turn.number,
        steps: game.steps,
        reason: end.reason.as_str().to_owned(),
        error: end.error.clone(),
        revealed: tracker.into_cards(),
    }
}

impl GamePlayer for RandomGames {
    fn play(&mut self, pool: &Pool, start: &GameStart) -> PlayedOut {
        let mut game = match start_game(pool, start, self.max_steps) {
            Ok(game) => game,
            Err(error) => return PlayedOut { winner: None, points: [0, 0], turn: 0, steps: 0, reason: "error".to_owned(), error: Some(error), revealed: [SeenCards::new(), SeenCards::new()] },
        };
        let mut tracker = RevealTracker::new(&start.first, &start.second);
        tracker.observe(&game.state, &[]);
        let mut r = Game::agent_rng(start.seed);
        let (mut one, mut two) = (RandomAgent, RandomAgent);
        let mut agents: [&mut dyn Agent; 2] = [&mut one, &mut two];
        while let Some(pick) = game.choose(&mut agents, &mut r) {
            game.apply_observing(pick, |state, events| tracker.observe(state, events));
        }
        game_outcome(&game, tracker)
    }
}

#[derive(Debug, Clone)]
pub struct MatchResult {
    pub seed: i64,
    pub winner: Option<Side>,
    pub no_result: Option<NoResult>,
    pub wins: [i64; 2],
    pub games: Vec<PlayedGame>,
    /// What each side has seen, as the next observation would read it.
    pub seen: [SeenCards; 2],
}

impl MatchResult {
    /// `decided` or `noResult`.
    pub fn reason(&self) -> &'static str {
        if self.no_result.is_some() {
            "noResult"
        } else {
            "decided"
        }
    }
}

/// Play one Match. An agent's illegal answer is an error: a bug in the agent,
/// with nothing to play on with.
pub fn run_match(pool: &Pool, a: DeckSpec, b: DeckSpec, seed: i64, agents: [&mut dyn MatchAgent; 2], player: &mut dyn GamePlayer) -> Result<MatchResult, String> {
    let mut m = Match::new(pool, a, b, seed)?;
    loop {
        match m.phase() {
            Phase::Over => break,
            Phase::Playing => unreachable!("a game is played where it opens"),
            Phase::Sideboard => {
                // Neither side's call reads the other's plan, whichever is asked first.
                let views = [m.view(Side::A), m.view(Side::B)];
                for side in Side::BOTH {
                    let i = side.index();
                    if m.ready[i] {
                        continue;
                    }
                    let plan = agents[i].sideboard(pool, &views[i]);
                    m.change_sideboard(pool, side, plan.swaps, plan.champion)?;
                    m.confirm_sideboard(side)?;
                }
            }
            Phase::Battlefield => {
                // R486.5: chosen before either is revealed, so both views come first.
                let views = [m.view(Side::A), m.view(Side::B)];
                let options = [m.battlefields_for(Side::A), m.battlefields_for(Side::B)];
                let picks = [agents[0].battlefield(&views[0], &options[0]), agents[1].battlefield(&views[1], &options[1])];
                for side in Side::BOTH {
                    m.present_battlefield(side, &picks[side.index()])?;
                }
            }
            Phase::Order => {
                // 407.4 (407.1 and 407.2 for game 1): after the battlefields are revealed.
                let chooser = m.chooser;
                let i = chooser.index();
                let view = m.view(chooser);
                let picks = [m.picks[i].clone().unwrap_or_default(), m.picks[1 - i].clone().unwrap_or_default()];
                let going = agents[i].order(&view, [&picks[0], &picks[1]]);
                let start = m.choose_order(pool, chooser, going)?;
                let out = player.play(pool, &start);
                match out.winner {
                    None => m.abandon_game(NoResult { game: start.game, reason: out.reason, error: out.error, steps: out.steps }),
                    Some(winner) => {
                        m.record_result(GameResult { winner, points: out.points, turn: out.turn, steps: out.steps, revealed: out.revealed });
                    }
                }
            }
        }
    }
    Ok(MatchResult {
        seed,
        winner: m.winner(),
        wins: [m.wins(Side::A), m.wins(Side::B)],
        seen: [m.seen_before(Side::A), m.seen_before(Side::B)],
        no_result: m.no_result,
        games: m.history,
    })
}

// ---------------------------------------------------------------------------
// Scripted and random agents
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChampionScript {
    None,
    /// The champion alone.
    Change,
    /// An exchange taking out its last copy.
    Out,
}

/// Pin down what a random agent does, so a test can reach every sideboard size.
#[derive(Debug, Clone, Copy, Default)]
pub struct MatchScript {
    /// How many exchanges before game 2, then game 3. Fewer if the list runs out.
    pub sizes: Option<[i64; 2]>,
    pub champion: Option<ChampionScript>,
}

/// `randomMatchAgent`: random battlefield, turn order and sideboarding, each side
/// from its own stream, so one side's answers change nothing about the other's.
pub struct RandomMatchAgent {
    side: Side,
    r: Rng,
    script: MatchScript,
    /// Hears every list of options the agent chose from.
    pub log: Option<Box<dyn FnMut(String)>>,
}

impl RandomMatchAgent {
    pub fn new(seed: i64, side: Side, script: MatchScript) -> RandomMatchAgent {
        RandomMatchAgent { side, r: Rng::new(i64::from(mix(seed, &[RANDOM_AGENT_SALT, side.index() as i64]))), script, log: None }
    }

    fn say(&mut self, what: &str, options: &[SideboardOption]) {
        if let Some(log) = self.log.as_mut() {
            let keys: Vec<String> = options.iter().map(SideboardOption::key).collect();
            log(format!("{} {what} {}", self.side.as_str(), keys.join(",")));
        }
    }
}

impl MatchAgent for RandomMatchAgent {
    fn sideboard(&mut self, pool: &Pool, view: &MatchView) -> SideboardPlan {
        let registered = &view.registered;
        let mut plan = SideboardPlan::default();
        let mut size = match self.script.sizes {
            Some(sizes) => sizes.get(view.game.wrapping_sub(2)).copied().unwrap_or(0),
            None => self.r.below(sideboard_count(registered) as usize + 1) as i64,
        };
        let champion = match (self.script.champion, self.script.sizes) {
            (Some(c), _) => c,
            (None, Some(_)) => ChampionScript::None,
            (None, None) => {
                if self.r.next_f64() < 0.25 {
                    ChampionScript::Change
                } else {
                    ChampionScript::None
                }
            }
        };
        let list = |plan: &SideboardPlan| sideboard_options(pool, registered, plan).expect("a plan built from offered steps is legal");
        if champion == ChampionScript::Out {
            let options = list(&plan);
            self.say("out", &options);
            let out: Vec<&SideboardOption> = options.iter().filter(|o| matches!(o, SideboardOption::Exchange { champion: Some(_), .. })).collect();
            if !out.is_empty() {
                let chosen = out[self.r.below(out.len())];
                plan.take(chosen);
                size -= 1;
            }
        }
        while size > 0 {
            let options = list(&plan);
            self.say("exchange", &options);
            let exchanges: Vec<&SideboardOption> = options.iter().filter(|o| matches!(o, SideboardOption::Exchange { champion: None, .. })).collect();
            if exchanges.is_empty() {
                break;
            }
            let chosen = exchanges[self.r.below(exchanges.len())];
            plan.take(chosen);
            size -= 1;
        }
        if champion == ChampionScript::Change {
            let options = list(&plan);
            self.say("champion", &options);
            let champions: Vec<&SideboardOption> = options.iter().filter(|o| matches!(o, SideboardOption::Champion(_))).collect();
            if !champions.is_empty() {
                let chosen = champions[self.r.below(champions.len())];
                plan.take(chosen);
            }
        }
        plan
    }

    fn battlefield(&mut self, _view: &MatchView, options: &[String]) -> String {
        options[self.r.below(options.len())].clone()
    }

    fn order(&mut self, _view: &MatchView, _presented: [&str; 2]) -> bool {
        self.r.next_f64() < 0.5
    }
}

// ---------------------------------------------------------------------------
// One decision at a time
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EpisodeKind {
    /// One game with a battlefield and turn-order choice (B8's training order, step 2).
    Single,
    /// A whole Match.
    Bo3,
}

impl EpisodeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            EpisodeKind::Single => "single",
            EpisodeKind::Bo3 => "bo3",
        }
    }
}

/// One row of a sideboard decision taken in two steps (`MatchEnv(side_steps=True)`): first
/// done, a card to bring in, or a champion; then, for that card, what goes out. A list of
/// 10 sideboard cards and 25 main deck cards has 250 exchanges, past the observation's 96 action
/// rows, and an untrained network offered them flat would almost never say done.
#[derive(Debug, Clone, PartialEq)]
pub enum SideRow {
    Done,
    BringIn(String),
    /// An index into the flat options: an exchange naming the card chosen, or a champion.
    Flat(usize),
}

/// The rows of a sideboard question, given the flat options and the card chosen, if any.
pub fn side_rows(options: &[SideboardOption], into: Option<&str>) -> Vec<SideRow> {
    if let Some(chosen) = into {
        return options.iter().enumerate().filter(|(_, o)| matches!(o, SideboardOption::Exchange { into, .. } if into == chosen)).map(|(i, _)| SideRow::Flat(i)).collect();
    }
    let mut rows = vec![SideRow::Done];
    for option in options {
        if let SideboardOption::Exchange { into, .. } = option {
            if !rows.iter().any(|r| matches!(r, SideRow::BringIn(card) if card == into)) {
                rows.push(SideRow::BringIn(into.clone()));
            }
        }
    }
    rows.extend(options.iter().enumerate().filter(|(_, o)| matches!(o, SideboardOption::Champion(_))).map(|(i, _)| SideRow::Flat(i)));
    rows
}

/// What an [`Episode`] is waiting for. There is always one question at a time.
/// Sideboards and battlefields are asked of side a and then side b, and nothing
/// the second is shown carries the first's answer: [`Match::revealed_picks`] and
/// [`Match::view`] give nothing until both are in.
#[derive(Debug, Clone)]
pub enum Asked {
    /// Take one step of a plan; `Done` confirms it.
    Sideboard { side: Side, options: Vec<SideboardOption> },
    Battlefield { side: Side, options: Vec<String> },
    /// Index 0 plays first, index 1 plays last.
    Order { side: Side },
    /// An ordinary decision: `Episode::game`'s.
    Game,
}

impl Asked {
    pub fn kind(&self) -> &'static str {
        match self {
            Asked::Sideboard { .. } => "sideboard",
            Asked::Battlefield { .. } => "battlefield",
            Asked::Order { .. } => "order",
            Asked::Game => "game",
        }
    }
}

/// A game that ended during an episode's last `answer`.
#[derive(Debug, Clone)]
pub enum GameEnded {
    Won(PlayedGame),
    NoWinner(NoResult),
}

/// One slot's whole episode, a question at a time, for `rb-py`'s `MatchEnv`.
pub struct Episode {
    pub kind: EpisodeKind,
    pub m: Match,
    /// The live game, while [`Asked::Game`] holds.
    pub game: Option<Game>,
    tracker: Option<RevealTracker>,
    /// Which side is in seat p1 of the live game, and that game's seed.
    pub first_side: Option<Side>,
    pub game_seed: i64,
    plans: [SideboardPlan; 2],
    asked: Option<Asked>,
    /// The random agent's streams: the game's and each side's.
    game_rng: Rng,
    side_rng: [Rng; 2],
    pub max_steps: usize,
    /// Games finished since this was last taken.
    pub ended: Vec<GameEnded>,
    /// The end state of the last game to finish.
    pub last_game_state: Option<GameState>,
    /// What the live game's observation remembers (`obs::ObsMemory`).
    pub memory: Option<ObsMemory>,
    /// The live game's last move, by side: (side, verb, card row), for the opponent's-next-action label.
    pub last_move: Option<(i16, i16, i16)>,
    /// Sideboard questions in two steps ([`SideRow`]), and the card chosen in the first.
    side_steps: bool,
    side_into: Option<String>,
}

impl Episode {
    pub fn new(pool: &Pool, kind: EpisodeKind, a: DeckSpec, b: DeckSpec, seed: i64, max_steps: usize) -> Result<Episode, String> {
        let m = Match::new(pool, a, b, seed)?;
        let mut episode = Episode {
            kind,
            m,
            game: None,
            tracker: None,
            first_side: None,
            game_seed: 0,
            plans: [SideboardPlan::default(), SideboardPlan::default()],
            asked: None,
            game_rng: Rng::new(0),
            side_rng: [Rng::new(i64::from(mix(seed, &[RANDOM_AGENT_SALT, 0]))), Rng::new(i64::from(mix(seed, &[RANDOM_AGENT_SALT, 1])))],
            max_steps,
            ended: Vec::new(),
            last_game_state: None,
            memory: None,
            last_move: None,
            side_steps: false,
            side_into: None,
        };
        episode.refresh(pool)?;
        Ok(episode)
    }

    /// Ask sideboard questions in two steps ([`SideRow`]). Answers then index [`Episode::side_rows`].
    pub fn with_side_steps(mut self) -> Episode {
        self.side_steps = true;
        self
    }

    pub fn has_side_steps(&self) -> bool {
        self.side_steps
    }

    /// The rows of the current sideboard question when it comes in two steps; empty otherwise.
    pub fn side_rows(&self) -> Vec<SideRow> {
        match (&self.asked, self.side_steps) {
            (Some(Asked::Sideboard { options, .. }), true) => side_rows(options, self.side_into.as_deref()),
            _ => Vec::new(),
        }
    }

    /// The card chosen in the first step of this sideboard question, if any.
    pub fn side_into(&self) -> Option<&str> {
        self.side_into.as_deref()
    }

    pub fn asked(&self) -> Option<&Asked> {
        self.asked.as_ref()
    }

    /// Over, with or without a winner, or the one game of a single.
    pub fn is_over(&self) -> bool {
        self.asked.is_none()
    }

    /// How many answers the current question has.
    pub fn option_count(&self) -> usize {
        match &self.asked {
            None => 0,
            Some(Asked::Sideboard { options, .. }) => {
                if self.side_steps {
                    side_rows(options, self.side_into.as_deref()).len()
                } else {
                    options.len()
                }
            }
            Some(Asked::Battlefield { options, .. }) => options.len(),
            Some(Asked::Order { .. }) => 2,
            Some(Asked::Game) => self.game.as_ref().and_then(|g| g.decision.as_ref()).map_or(0, |d| d.moves.len()),
        }
    }

    /// The plan a side is building for the coming game.
    pub fn plan(&self, side: Side) -> &SideboardPlan {
        &self.plans[side.index()]
    }

    /// Who is being asked. For a game decision, the side of the seat that must decide.
    pub fn asked_side(&self) -> Option<Side> {
        match self.asked.as_ref()? {
            Asked::Sideboard { side, .. } | Asked::Battlefield { side, .. } | Asked::Order { side } => Some(*side),
            Asked::Game => {
                let actor = self.game.as_ref()?.decision.as_ref()?.actor;
                let first = self.first_side?;
                Some(if actor == PlayerId::P1 { first } else { first.other() })
            }
        }
    }

    /// Work out the next question, finishing anything that is already finished.
    fn refresh(&mut self, pool: &Pool) -> Result<(), String> {
        loop {
            self.asked = match self.m.phase() {
                Phase::Over => None,
                Phase::Sideboard => {
                    let side = if self.m.ready[0] { Side::B } else { Side::A };
                    let options = sideboard_options(pool, &self.m.registered[side.index()], &self.plans[side.index()])?;
                    Some(Asked::Sideboard { side, options })
                }
                Phase::Battlefield => {
                    let side = if self.m.picks[0].is_some() { Side::B } else { Side::A };
                    Some(Asked::Battlefield { side, options: self.m.battlefields_for(side) })
                }
                Phase::Order => Some(Asked::Order { side: self.m.chooser }),
                Phase::Playing => {
                    if self.game.as_ref().is_some_and(|g| !g.is_over()) {
                        Some(Asked::Game)
                    } else {
                        self.finish_game();
                        if self.kind == EpisodeKind::Single {
                            self.asked = None;
                            return Ok(());
                        }
                        continue;
                    }
                }
            };
            return Ok(());
        }
    }

    fn finish_game(&mut self) {
        let Some(game) = self.game.take() else { return };
        let tracker = self.tracker.take().expect("a live game has a tracker");
        let out = game_outcome(&game, tracker);
        self.last_game_state = Some(game.state);
        self.first_side = None;
        self.memory = None;
        self.last_move = None;
        match out.winner {
            None => {
                let no_result = NoResult { game: self.m.game_number(), reason: out.reason, error: out.error, steps: out.steps };
                self.m.abandon_game(no_result.clone());
                self.ended.push(GameEnded::NoWinner(no_result));
            }
            Some(winner) => {
                self.m.record_result(GameResult { winner, points: out.points, turn: out.turn, steps: out.steps, revealed: out.revealed });
                self.plans = [SideboardPlan::default(), SideboardPlan::default()];
                self.ended.push(GameEnded::Won(self.m.history.last().expect("just recorded").clone()));
            }
        }
    }

    /// Open the game the order decision started. A deal that fails ends it with reason `error`.
    fn open_game(&mut self, pool: &Pool, start: &GameStart) {
        let dealt = catch_unwind(AssertUnwindSafe(|| start_game(pool, start, self.max_steps))).unwrap_or_else(|payload| Err(panic_text(&*payload)));
        match dealt {
            Ok(game) => {
                let mut tracker = RevealTracker::new(&start.first, &start.second);
                tracker.observe(&game.state, &[]);
                self.game_rng = Game::agent_rng(start.seed);
                self.game_seed = start.seed;
                self.first_side = Some(start.first_side);
                self.memory = Some(ObsMemory::new(ObsCards::standard(), &game.state));
                self.last_move = None;
                self.game = Some(game);
                self.tracker = Some(tracker);
            }
            Err(error) => {
                let no_result = NoResult { game: start.game, reason: "error".to_owned(), error: Some(error), steps: 0 };
                self.m.abandon_game(no_result.clone());
                self.ended.push(GameEnded::NoWinner(no_result));
            }
        }
    }

    /// Answer the current question with an index into its options.
    pub fn answer(&mut self, pool: &Pool, pick: usize) -> Result<(), String> {
        let count = self.option_count();
        if pick >= count {
            return Err(format!("{count} options, no option {pick}"));
        }
        match self.asked.take() {
            None => return Err("the episode is over".to_owned()),
            Some(Asked::Sideboard { side, options }) => {
                let pick = if self.side_steps {
                    match side_rows(&options, self.side_into.as_deref()).swap_remove(pick) {
                        SideRow::BringIn(card) => {
                            // The first step: nothing changes yet, the same question goes on.
                            self.side_into = Some(card);
                            self.asked = Some(Asked::Sideboard { side, options });
                            return Ok(());
                        }
                        SideRow::Done => 0,
                        SideRow::Flat(at) => at,
                    }
                } else {
                    pick
                };
                self.side_into = None;
                let option = &options[pick];
                let i = side.index();
                self.plans[i].take(option);
                self.m.change_sideboard(pool, side, self.plans[i].swaps.clone(), self.plans[i].champion.clone())?;
                if *option == SideboardOption::Done {
                    self.m.confirm_sideboard(side)?;
                }
            }
            Some(Asked::Battlefield { side, options }) => self.m.present_battlefield(side, &options[pick])?,
            Some(Asked::Order { side }) => {
                let start = self.m.choose_order(pool, side, pick == 0)?;
                self.open_game(pool, &start);
            }
            Some(Asked::Game) => {
                // `asked` was taken above, so read the side off the decision itself.
                let table = ObsCards::standard();
                let first = self.first_side.expect("a live game has a first side");
                let tracker = self.tracker.as_mut().expect("a live game has a tracker");
                let game = self.game.as_mut().expect("the question is about it");
                let prev = game.state.clone();
                if let Some(decision) = game.decision.as_ref() {
                    let side = if decision.actor == PlayerId::P1 { first } else { first.other() };
                    if let Some(chosen) = decision.moves.get(pick) {
                        let (verb, card) = move_summary(table, &prev, chosen);
                        self.last_move = Some((side.index() as i16, verb, card));
                    }
                }
                game.apply_observing(pick, |state, events| tracker.observe(state, events));
                if let Some(memory) = self.memory.as_mut() {
                    memory.record(table, &prev, &game.last_events, &game.state);
                }
            }
        }
        self.refresh(pool)
    }

    /// What the random agent answers: the game's generator for a game decision,
    /// as in `runGame`; otherwise that side's own. Sideboarding stops at each step
    /// with one chance in three, so plans of every size come up.
    pub fn random_pick(&mut self) -> usize {
        match &self.asked {
            None => 0,
            Some(Asked::Sideboard { side, options }) => {
                let count = if self.side_steps { side_rows(options, self.side_into.as_deref()).len() } else { options.len() };
                let r = &mut self.side_rng[side.index()];
                if self.side_into.is_some() {
                    r.below(count)
                } else if count == 1 || r.next_f64() < 1.0 / 3.0 {
                    0
                } else {
                    1 + r.below(count - 1)
                }
            }
            Some(Asked::Battlefield { side, options }) => self.side_rng[side.index()].below(options.len()),
            Some(Asked::Order { side }) => self.side_rng[side.index()].below(2),
            Some(Asked::Game) => {
                let game = self.game.as_ref().expect("the question is about it");
                let decision = game.decision.as_ref().expect("the game waits on a decision");
                RandomAgent.choose(&game.state, decision.actor, &decision.moves, &mut self.game_rng)
            }
        }
    }
}
