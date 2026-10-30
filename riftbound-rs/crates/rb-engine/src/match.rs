//! Port of `engine/src/match.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R486 — 1v1 (Match), the second sanctioned Mode of Play.
//!
//! A Match is a sequence of Duels, and every rule it adds is about which
//! battlefield each player may present next. The engine underneath is
//! untouched: a game of a Match *is* a game of a Duel (R486.1–.3 repeat R485's
//! two players and Victory Score of 8), so this file never reaches into
//! `GameState`. It holds the bookkeeping between games and hands back a
//! `GameSetup`.
//!
//! Everything derivable is derived rather than stored — which battlefields are
//! removed, how many wins each player has — so the record of games played is
//! the single source of truth and cannot drift from its own summary.

use crate::prelude::*;

const PLAYERS: [DuelSeat; 2] = [DuelSeat::P1, DuelSeat::P2];

/// A `DuelSeat` as the key of a match record (`"p1"`).
fn seat_key(player: &DuelSeat) -> &'static str {
    match player {
        DuelSeat::P1 => "p1",
        DuelSeat::P2 => "p2",
    }
}

/// `BestOf` is `3 | 5`; the generated type is an untagged pair of numbers.
fn best_of_value(best_of: &BestOf) -> i64 {
    match best_of {
        BestOf::Number(n) | BestOf::Number2(n) => *n,
    }
}

/// `match.pools[player]`; a missing seat reads as an empty pool.
fn pool_of<'a>(r#match: &'a MatchState, player: &DuelSeat) -> &'a [String] {
    r#match.pools.get(seat_key(player)).map(Vec::as_slice).unwrap_or(&[])
}

/// TypeScript: `engine/src/match.ts:57` (`startMatch`).
pub fn start_match(decks: &IndexMap<String, Deck>, best_of: Option<&BestOf>) -> MatchState {
    let battlefields = |key: &str| decks.get(key).map(|deck| deck.battlefields.clone()).unwrap_or_default();
    let mut pools = IndexMap::new();
    pools.insert("p1".to_owned(), battlefields("p1"));
    pools.insert("p2".to_owned(), battlefields("p2"));
    MatchState { best_of: best_of.cloned().unwrap_or(BestOf::Number(3)), pools, games: Vec::new() }
}

/// R486.6 — two game wins takes a best of three; three takes a best of five.
///
/// TypeScript: `engine/src/match.ts:69` (`winsNeeded`).
pub fn wins_needed(r#match: &MatchState) -> i64 {
    if best_of_value(&r#match.best_of) == 3 {
        2
    } else {
        3
    }
}

/// TypeScript: `engine/src/match.ts:73` (`gameWins`).
pub fn game_wins(r#match: &MatchState, player: &DuelSeat) -> i64 {
    r#match.games.iter().filter(|game| game.winner == Some(*player)).count() as i64
}

/// The player who has taken the Match, or `null` while it is still on.
///
/// TypeScript: `engine/src/match.ts:78` (`matchWinner`).
pub fn match_winner(r#match: &MatchState) -> Option<DuelSeat> {
    let needed = wins_needed(r#match);
    PLAYERS.iter().find(|player| game_wins(r#match, player) >= needed).copied()
}

/// R486.5 — "if a player won, the Battlefields that were used are to be removed
/// and not selected again for this Match". Both battlefields go, not just the
/// winner's: the rule is about the pair that were in play. R486.5.a exempts a
/// game nobody won.
///
/// TypeScript: `engine/src/match.ts:89` (`removedFrom`).
pub fn removed_from(r#match: &MatchState, player: &DuelSeat) -> Vec<String> {
    // A record without this seat would give `undefined` in TypeScript; there is
    // no such record (`recordGame` is always handed both seats).
    r#match
        .games
        .iter()
        .filter(|game| game.winner.is_some())
        .filter_map(|game| game.presented.get(seat_key(player)).cloned())
        .collect()
}

/// TypeScript: `engine/src/match.ts:95` (`timesPresented`).
pub(crate) fn times_presented(r#match: &MatchState, player: &DuelSeat, battlefield: &str) -> i64 {
    r#match.games.iter().filter(|game| game.presented.get(seat_key(player)).map(String::as_str) == Some(battlefield)).count()
        as i64
}

/// R486.6.a.1 — the gate on reusing a removed battlefield: "Players may only
/// re-use a battlefield in this way if they have already presented each of
/// their battlefields at least once during the match."
///
/// TypeScript: `engine/src/match.ts:109` (`hasPresentedAll`).
pub(crate) fn has_presented_all(r#match: &MatchState, player: &DuelSeat) -> bool {
    pool_of(r#match, player).iter().all(|battlefield| times_presented(r#match, player, battlefield) > 0)
}

/// R486.6.a — reuse is a best-of-five affair, and only in games 4 and 5.
/// `match.games.length` is how many are already finished, so three finished
/// games means the next one is the fourth.
///
/// TypeScript: `engine/src/match.ts:120` (`mayReuse`).
pub(crate) fn may_reuse(r#match: &MatchState, player: &DuelSeat) -> bool {
    best_of_value(&r#match.best_of) == 5 && r#match.games.len() >= 3 && has_presented_all(r#match, player)
}

/// What `player` may present for the next game. Empty means the Match is over —
/// in a legal best of three it never empties while games remain, because three
/// battlefields cover three games.
///
/// TypeScript: `engine/src/match.ts:131` (`legalBattlefields`).
pub fn legal_battlefields(r#match: &MatchState, player: &DuelSeat) -> Vec<String> {
    if match_winner(r#match).is_some() {
        return Vec::new();
    }

    let removed: indexmap::IndexSet<String> = removed_from(r#match, player).into_iter().collect();
    let fresh: Vec<String> = pool_of(r#match, player).iter().filter(|battlefield| !removed.contains(*battlefield)).cloned().collect();
    if !may_reuse(r#match, player) {
        return fresh;
    }

    // R486.6.a.2 — "Players may not present a battlefield more than twice in a
    // match when re-using battlefields in this way."
    pool_of(r#match, player).iter().filter(|battlefield| times_presented(r#match, player, battlefield) < 2).cloned().collect()
}

/// Why `battlefield` may not be presented, or `undefined` if it may.
///
/// TypeScript: `engine/src/match.ts:151` (`checkPresent`).
pub fn check_present(r#match: &MatchState, player: &DuelSeat, battlefield: &str) -> Option<PresentError> {
    check_present_of(r#match, player, Some(battlefield))
}

/// `checkPresent` with the battlefield possibly `undefined` (`presented[player]`
/// of a record missing that seat), which no pool includes.
fn check_present_of(r#match: &MatchState, player: &DuelSeat, battlefield: Option<&str>) -> Option<PresentError> {
    if match_winner(r#match).is_some() {
        return Some(PresentError::MatchOver);
    }
    let Some(battlefield) = battlefield.filter(|id| pool_of(r#match, player).iter().any(|each| each == id)) else {
        return Some(PresentError::NotInPool);
    };
    if legal_battlefields(r#match, player).iter().any(|each| each == battlefield) {
        return None;
    }

    // Past this point it is in the pool but not offered, so it has been removed
    // (R486.5). Which of the two reuse conditions blocked it is worth saying
    // apart, because they fail for opposite reasons.
    if best_of_value(&r#match.best_of) == 3 || r#match.games.len() < 3 {
        return Some(PresentError::RemovedFromMatch);
    }
    if !has_presented_all(r#match, player) {
        return Some(PresentError::NotYetPresentedAll);
    }
    Some(PresentError::PresentedTwice)
}

/// Presents both battlefields and builds the next game's `GameSetup` from a
/// base holding the decks and cards — the same object `matchup()` returns, with
/// its seats' battlefields replaced.
///
/// R486 gives no First Turn Process beyond R485.7's extra rune for the player
/// going second, and says nothing about who goes first in later games, so
/// R115's "any fair random method" stands and the caller decides. Passing it
/// in also keeps a Match reproducible, which the whole engine is built for.
///
/// The returned `match` is unchanged apart from nothing — a game is recorded
/// when it *ends*, by `recordGame`, since its winner is what R486.5 turns on.
///
/// TypeScript: `engine/src/match.ts:185` (`setupFor`).
pub fn setup_for(r#match: &MatchState, base: &GameSetup, presented: &IndexMap<String, String>, starting_player: Option<&DuelSeat>) -> SetupOutcome {
    let starting_player = starting_player.copied().unwrap_or(DuelSeat::P1);
    let mut errors: IndexMap<String, PresentError> = IndexMap::new();
    for player in PLAYERS.iter() {
        let error = check_present_of(r#match, player, presented.get(seat_key(player)).map(String::as_str));
        if let Some(error) = error {
            errors.insert(seat_key(player).to_owned(), error);
        }
    }
    if !errors.is_empty() {
        return SetupOutcome::Rejected(SetupOutcomeRejected { ok: False, errors });
    }

    let seat = |key: &str| -> SeatSetup {
        // `{ ...base.seats.p1!, battlefield: presented.p1 }`.
        let Some(from) = base.seats.get(key) else { panic!("setupFor: the base setup has no seat {}", key) };
        SeatSetup { deck: from.deck.clone(), battlefield: presented.get(key).cloned() }
    };
    let mut seats = IndexMap::new();
    seats.insert("p1".to_owned(), seat("p1"));
    seats.insert("p2".to_owned(), seat("p2"));

    let mut setup = base.clone();
    // R115.1 — index 0 is the First Player, so choosing who starts is
    // choosing the rotation. R486 adds no First Turn Process of its own
    // beyond R485.7's extra rune, which keys off going last.
    setup.turn_order = if starting_player == DuelSeat::P1 { vec![PlayerId::P1, PlayerId::P2] } else { vec![PlayerId::P2, PlayerId::P1] };
    setup.seats = seats;
    SetupOutcome::Ok(SetupOutcomeOk { ok: True, setup, r#match: r#match.clone() })
}

/// R486.6 — the game is over, so it joins the record. Everything the next game
/// needs (what is removed, who is ahead, whether the Match is done) is read
/// back off this list.
///
/// TypeScript: `engine/src/match.ts:220` (`recordGame`).
pub fn record_game(r#match: &MatchState, presented: &IndexMap<String, String>, winner: Option<&DuelSeat>) -> MatchState {
    let mut next = r#match.clone();
    next.games.push(GameRecord { presented: presented.clone(), winner: winner.copied() });
    next
}
