//! Port of `engine/src/modes-of-play.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R481–489 — the Modes of Play.
//!
//! R483 lists what a mode must define, and this is that list with the parts the
//! engine can act on. The parts it cannot are deliberately absent: R483.5's
//! Setup and R483.4.a's deckbuilding implications belong to whatever seats the
//! players, and "best of 1" versus "best of 3" is `match.ts`'s business rather
//! than a game's.
//!
//! 2v2 (R489) is not here. It is fully specified — R489.8.a–i leaves nothing
//! open — but teams touch scoring, targeting, priority and movement, and none
//! of that is built. See ROADMAP §6e.

use crate::prelude::*;

use crate::state::SEATS;

/// TypeScript: `DUEL` (`engine/src/modes-of-play.ts:43`).
pub fn duel() -> ModeOfPlay {
    ModeOfPlay {
        id: ModeId::Duel,
        name: "1v1 (Duel)".to_owned(),
        players: 2,
        victory_score: 8,
        battlefields: 2,
        first_player_presents_battlefield: true,
        first_player_skips_first_draw: false,
    }
}

/// TypeScript: `SKIRMISH` (`engine/src/modes-of-play.ts:53`).
pub fn skirmish() -> ModeOfPlay {
    ModeOfPlay {
        id: ModeId::Skirmish,
        name: "FFA3 (Skirmish)".to_owned(),
        players: 3,
        victory_score: 8,
        battlefields: 3,
        first_player_presents_battlefield: true,
        first_player_skips_first_draw: true,
    }
}

/// TypeScript: `WAR` (`engine/src/modes-of-play.ts:63`).
pub fn war() -> ModeOfPlay {
    ModeOfPlay {
        id: ModeId::War,
        name: "FFA4 (War)".to_owned(),
        players: 4,
        victory_score: 8,
        battlefields: 3,
        // R488.4.b — four players, three battlefields, so the first player brings
        // none. R488.5 has everyone else present one of their three.
        first_player_presents_battlefield: false,
        first_player_skips_first_draw: true,
    }
}

/// TypeScript: `MODES` (`engine/src/modes-of-play.ts:75`), in that order.
pub fn modes() -> [ModeOfPlay; 3] {
    [duel(), skirmish(), war()]
}

fn mode_id_str(id: &ModeId) -> &'static str {
    match id {
        ModeId::Duel => "duel",
        ModeId::Skirmish => "skirmish",
        ModeId::War => "war",
    }
}

/// TypeScript: `engine/src/modes-of-play.ts:77` (`modeById`).
pub fn mode_by_id(id: &ModeId) -> ModeOfPlay {
    match modes().into_iter().find(|mode| mode.id == *id) {
        Some(found) => found,
        None => panic!("no mode {}", mode_id_str(id)),
    }
}

/// The mode that seats this many players. R485 and R486 both seat two and agree
/// on everything a *game* cares about — R486's differences are all between
/// games — so a Match's games are Duels here.
///
/// TypeScript: `engine/src/modes-of-play.ts:88` (`modeFor`).
pub fn mode_for(players: i64) -> ModeOfPlay {
    match modes().into_iter().find(|mode| mode.players == players) {
        Some(found) => found,
        None => panic!("no sanctioned mode seats {} players", players),
    }
}

/// R115.1 — the seats a mode uses, in turn order, before it is shuffled.
///
/// TypeScript: `engine/src/modes-of-play.ts:97` (`seatsFor`).
pub fn seats_for(mode: &ModeOfPlay) -> Vec<PlayerId> {
    // `SEATS.slice(0, mode.players)`.
    let n = mode.players.clamp(0, SEATS.len() as i64) as usize;
    SEATS[..n].to_vec()
}
