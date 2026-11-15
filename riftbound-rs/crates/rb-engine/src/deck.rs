//! Port of `engine/src/deck.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R103 — what a player must bring. The Chosen Champion is counted within the
//! Main Deck's 40 (R103.2) but starts in the Champion Zone (R103.2.a.1), and
//! R485.4.a has each player bring three battlefields of which only one is used.

use crate::prelude::*;

use crate::modes_of_play::{mode_by_id, mode_for};
use crate::state::player_key;
use crate::tasks::{enqueue, run_tasks};
use crate::turn::open_turn;

pub const MAIN_DECK_MINIMUM: i64 = 40;
pub const RUNE_DECK_SIZE: i64 = 12;
pub const BATTLEFIELDS_PER_DECK: i64 = 3;
pub const MAX_COPIES: i64 = 3;
/// R103.2.d.1 — "a sum total of 3 Signature cards", regardless of name.
pub const MAX_SIGNATURE_CARDS: i64 = 3;
/// The Standard Constructed ban list, by name, so every printing and every
/// copy is caught: the 31 Mar 2026 list, plus 24 Jul 2026 and 18 Sep 2026,
/// plus Radiance's update effective 23 Nov 2026 (Riot, "Radiance Ban List
/// Updates (Effective November 23, 2026)", playriftbound.com, announced
/// 2026-11-13): eight cards and two battlefields, held from 2026-11-15, before
/// the date, so the simulator plays the format about to be in force.
/// Battlefields are on it too. Master Yi, Wuju Bladesman is banned in 2v2
/// only, a format this engine does not play, so he is not listed.
pub const BANNED_CARDS: [&str; 22] = [
    // 31 March 2026.
    "Scrapheap",
    "Draven, Vanquisher",
    "Called Shot",
    "Fight or Flight",
    "The Dreaming Tree",
    "Obelisk of Power",
    "Reaver's Row",
    // 24 July 2026.
    "Stealthy Pursuer",
    "The Arena's Greatest",
    "Aspirant's Climb",
    // 18 September 2026.
    "Ekko, Recurrent",
    "Stacked Deck",
    // 23 November 2026 (Radiance Ban List Updates, announced 2026-11-13).
    "Riven, Broken Blade",
    "Zhonya's Hourglass",
    "Stellacorn Herder",
    "Nocturne, Horrifying",
    "Rhasa the Sunderer",
    "Brynhir Thundersong",
    "Dazzling Aurora",
    "Baited Hook",
    "Emperor's Dais",
    "Star Spring",
];

/// R116 — "Players each draw 4."
pub const OPENING_HAND: i64 = 4;

/// R103's countable requirements. Domain Identity (R103.1.b) is *not* checked;
/// everything else in R103.2 is, including both halves of R103.2.a.2 and all of
/// R103.2.d's Signature-card limits.
///
/// TypeScript: `engine/src/deck.ts:97` (`validateDeck`).
pub fn validate_deck(deck: &Deck, cards: &IndexMap<Str, CardInstance>, options: Option<&ValidateDeckOptions>) -> Vec<DeckError> {
    let allow_banned = options.and_then(|o| o.allow_banned) == Some(true);
    let mut errors: Vec<DeckError> = Vec::new();
    let name_of = |id: &str| cards.get(id).map(|card| card.name.clone());

    let mut every_id: Vec<&Str> = vec![&deck.legend];
    every_id.extend(deck.main_deck.iter());
    every_id.extend(deck.rune_deck.iter());
    every_id.extend(deck.battlefields.iter());
    if every_id.iter().any(|id| !cards.contains_key(id.as_str())) {
        errors.push(DeckError::UnknownCard);
    }
    if !allow_banned && every_id.iter().any(|id| BANNED_CARDS.contains(&name_of(id).unwrap_or_default().as_str())) {
        errors.push(DeckError::BannedCard);
    }

    if cards.get(&deck.legend).map(|card| card.r#type) != Some(CardType::Legend) {
        errors.push(DeckError::LegendNotALegend);
    }
    if !deck.main_deck.contains(&deck.champion) {
        errors.push(DeckError::ChampionNotInMainDeck);
    }

    // R103.2.a.2 — the Chosen Champion "must be a champion unit with a champion
    // tag that matches the tag on your Champion Legend". Two requirements, and
    // the rule's own example turns on the first: Tibbers has the Annie tag but
    // is a *signature* unit, so it cannot be a Chosen Champion even under an
    // Annie Legend. R133.8.b is what makes the Legend's own tags the champion
    // tags — they are the ones that link a Legend to its Champion Units and
    // Signature cards.
    let legend = cards.get(&deck.legend);
    let champion = cards.get(&deck.champion);
    // R133.8.b — the Champion Tags, which are all of a Legend's tags unless it
    // says otherwise.
    let legend_tags: Vec<Str> =
        legend.and_then(|legend| legend.champion_tags.clone().or_else(|| legend.tags.clone())).unwrap_or_default();

    if let Some(champion) = champion {
        if !champion.supertypes.as_deref().unwrap_or(&[]).contains(&Supertype::Champion) {
            errors.push(DeckError::ChampionNotAChampionUnit);
        }
        if !champion.tags.as_deref().unwrap_or(&[]).iter().any(|tag| legend_tags.contains(tag)) {
            errors.push(DeckError::ChampionTagMismatch);
        }
    }

    // R103.2.d — "Your deck may only contain 3 total Signature cards that have
    // the same Champion tag as your Champion Legend." R103.2.d.1 makes the cap a
    // sum across names, unlike R103.2.b's per-name three.
    let signatures: Vec<&Str> = deck
        .main_deck
        .iter()
        .filter(|id| cards.get(id.as_str()).is_some_and(|card| card.supertypes.as_deref().unwrap_or(&[]).contains(&Supertype::Signature)))
        .collect();
    if signatures.len() as i64 > MAX_SIGNATURE_CARDS {
        errors.push(DeckError::TooManySignatureCards);
    }
    // R103.2.d.2 — "All of the Signature cards must have the Champion tag that
    // corresponds to the Champion Legend of the deck."
    if signatures.iter().any(|id| {
        !cards.get(id.as_str()).and_then(|card| card.tags.as_deref()).unwrap_or(&[]).iter().any(|tag| legend_tags.contains(tag))
    }) {
        errors.push(DeckError::SignatureTagMismatch);
    }
    if (deck.main_deck.len() as i64) < MAIN_DECK_MINIMUM {
        errors.push(DeckError::MainDeckTooSmall);
    }

    // R103.2.b — up to 3 copies of the same *named* card, the champion included.
    let mut by_name: IndexMap<Str, i64> = IndexMap::default();
    for id in &deck.main_deck {
        // A card whose own text lifts the limit for its name (Spiderling) isn't counted.
        if cards.get(id).and_then(|card| card.any_number_in_deck).is_some() {
            continue;
        }
        let name = name_of(id).unwrap_or_else(|| id.clone());
        *by_name.entry(name).or_insert(0) += 1;
    }
    if by_name.values().any(|n| *n > MAX_COPIES) {
        errors.push(DeckError::TooManyCopies);
    }

    // R825.3.a — "A deck can contain only one card of a given name if the card
    // has Unique". A narrowing of R103.2.b rather than a separate limit, so it is
    // counted off the same tally. R825.4: that is the whole of what Unique does.
    let unique_names: indexmap::IndexSet<Str> = deck
        .main_deck
        .iter()
        .filter(|id| cards.get(id.as_str()).is_some_and(|card| card.keywords.contains(&Keyword::Unique)))
        .map(|id| name_of(id).unwrap_or_else(|| id.clone()))
        .collect();
    if unique_names.iter().any(|name| by_name.get(name).copied().unwrap_or(0) > 1) {
        errors.push(DeckError::TooManyUniqueCopies);
    }

    if deck.rune_deck.len() as i64 != RUNE_DECK_SIZE {
        errors.push(DeckError::WrongRuneCount);
    }
    if deck.rune_deck.iter().any(|id| cards.get(id).map(|card| card.r#type) != Some(CardType::Rune)) {
        errors.push(DeckError::NotARune);
    }

    if deck.battlefields.len() as i64 != BATTLEFIELDS_PER_DECK {
        errors.push(DeckError::WrongBattlefieldCount);
    }
    // R103.4.c — no two battlefields of the same name.
    let bf_names: Vec<Str> = deck.battlefields.iter().map(|id| name_of(id).unwrap_or_else(|| id.clone())).collect();
    let distinct: indexmap::IndexSet<&Str> = bf_names.iter().collect();
    if distinct.len() != bf_names.len() {
        errors.push(DeckError::DuplicateBattlefieldName);
    }

    // R103.1 (2026-10-09) — Neeko, Blending In: "If Neeko is in your deck,
    // choose up to 3 different legends in addition to your starting legend.
    // (Different means none match names.)" As many as the most any card in the
    // deck asks for, whatever the number of copies; with no such card the
    // choice does not exist. (A registered sideboard is the caller's to weigh:
    // it is not part of the deck a game is started with.)
    let extra: &[Str] = deck.extra_legends.as_deref().unwrap_or(&[]);
    if !extra.is_empty() {
        if extra.iter().any(|id| !cards.contains_key(id)) {
            errors.push(DeckError::UnknownCard);
        }
        if extra.iter().any(|id| cards.get(id).is_some_and(|card| card.r#type != CardType::Legend)) {
            errors.push(DeckError::ExtraLegendNotALegend);
        }
        // `[nameOf(deck.legend), ...extra.map((id) => nameOf(id) ?? id)]`: the
        // first may be `undefined`, which a Set keeps as its own value.
        let mut names: Vec<Option<Str>> = vec![name_of(&deck.legend)];
        names.extend(extra.iter().map(|id| Some(name_of(id).unwrap_or_else(|| id.clone()))));
        let distinct: indexmap::IndexSet<&Option<Str>> = names.iter().collect();
        if distinct.len() != names.len() {
            errors.push(DeckError::DuplicateExtraLegend);
        }
        let allowed = deck.main_deck.iter().map(|id| cards.get(id).and_then(|card| card.legend_choices).unwrap_or(0)).fold(0, i64::max);
        if extra.len() as i64 > allowed {
            errors.push(DeckError::TooManyExtraLegends);
        }
    }

    errors
}

/// Mints `n` distinct instances of one card, since R103.2.b counts by name.
///
/// TypeScript: `engine/src/deck.ts:221` (`copies`).
pub fn copies(card: &CardInstance, n: i64) -> Vec<CardInstance> {
    (0..n.max(0))
        .map(|i| {
            let mut copy = card.clone();
            copy.id = if n == 1 { card.id.clone() } else { format!("{}-{}", card.id, i + 1).into() };
            copy
        })
        .collect()
}

/// A seat as it starts the game.
///
/// TypeScript: `engine/src/deck.ts:264` (`emptyPlayer`); the signature is
/// written by hand (port/STUBS.md).
pub(crate) fn empty_player(id: &PlayerId, deck: &Deck) -> PlayerState {
    // R103.2.a.1 — the Chosen Champion starts in the Champion Zone, so it is not
    // among the cards that can be drawn even though it counted toward the 40.
    let drawable: Vec<Str> = deck.main_deck.iter().filter(|card_id| **card_id != deck.champion).cloned().collect();
    let split = (OPENING_HAND as usize).min(drawable.len());
    let extra = deck.extra_legends.as_deref().unwrap_or(&[]);
    PlayerState {
        id: *id,
        // R116 — each player draws 4 before the Mulligan.
        main_deck: drawable[split..].to_vec().into(),
        hand: drawable[..split].to_vec().into(),
        trash: Vec::new().into(),
        banished: Vec::new().into(),
        rune_deck: deck.rune_deck.clone().into(),
        runes: Vec::new().into(),
        rune_pool: RunePool { buckets: Vec::new() },
        points: 0,
        scored_this_turn: Vec::new(),
        xp: 0,
        power_spent_this_turn: None,
        drawn_this_turn: None,
        spell_energy_peak_this_turn: None,
        legend: Some(deck.legend.clone()),
        legend_exhausted: None,
        legend_empowered: None,
        champion: Some(deck.champion.clone()),
        chosen_champion: Some(deck.champion.clone()),
        // R103.1 (2026-10-09) — the deckbuilding choice, carried into the game
        // for the card that reads it. In no zone (radiance-rules-update.md).
        chosen_legends: if extra.is_empty() { None } else { Some(extra.to_vec()) },
        added_legends: None,
    }
}

/// R103/R104/R485 — validate both decks and lay out a legal starting board.
/// Deck order is taken as given rather than shuffled, so a game is reproducible;
/// a caller that wants randomness shuffles before calling.
///
/// TypeScript: `engine/src/deck.ts:295` (`startGame`).
pub fn start_game(setup: &GameSetup) -> SetupResult {
    let mut cards: IndexMap<Str, CardInstance> = IndexMap::default();
    for card in &setup.cards {
        cards.insert(card.id.clone(), card.clone());
    }

    let seat_order = &setup.turn_order;
    let mode = mode_by_id(&match setup.mode {
        Some(mode) => mode,
        None => mode_for(seat_order.len() as i64).id,
    });
    let mut errors: IndexMap<Str, Vec<DeckError>> = IndexMap::default();
    for id in seat_order {
        let Some(seat) = setup.seats.get(player_key(id)) else {
            errors.insert(player_key(id).into(), vec![DeckError::SeatWithoutDeck]);
            continue;
        };
        let found = validate_deck(&seat.deck, &cards, Some(&ValidateDeckOptions { allow_banned: Some(setup.allow_banned.is_some()) }));
        if !found.is_empty() {
            errors.insert(player_key(id).into(), found);
        }
    }
    if !errors.is_empty() {
        return SetupResult::Rejected(SetupResultRejected { ok: False, errors });
    }

    let Some(&starting_player) = seat_order.first() else { panic!("startGame: no seats in the turn order") };

    // R485.4 / R487.4 — the battlefields in play, one per player who presents
    // one. R488.4.b's War has the first player present none, so this is the
    // seats that brought one rather than a count.
    let battlefield_order: Vec<Str> =
        seat_order.iter().filter_map(|id| setup.seats.get(player_key(id)).and_then(|seat| seat.battlefield.clone())).collect();
    // R483.4 — "Battlefield Count: Determines how many Battlefields are in play".
    // R488.4.b is why this is checked rather than assumed: in a War the first
    // player presents none, so four seats put three battlefields on the table.
    if battlefield_order.len() as i64 != mode.battlefields {
        let mut errors = IndexMap::default();
        errors.insert(player_key(&starting_player).into(), vec![DeckError::WrongBattlefieldsInPlay]);
        return SetupResult::Rejected(SetupResultRejected { ok: False, errors });
    }
    let mut battlefields: IndexMap<Str, BattlefieldState> = IndexMap::default();
    for id in seat_order {
        let Some(chosen) = setup.seats.get(player_key(id)).and_then(|seat| seat.battlefield.clone()) else { continue };
        // R485.4.a / R652.2 — the seat that presented it, kept because nothing
        // else records it once the game is running.
        battlefields.insert(
            chosen.clone(),
            BattlefieldState { card_id: chosen, controller: None, contested_by: None, owner: Some(*id), replaced: None },
        );
    }

    let mut players: IndexMap<Str, PlayerState> = IndexMap::default();
    for id in seat_order {
        players.insert(player_key(id).into(), empty_player(id, &setup.seats[player_key(id)].deck));
    }

    let blank = GameState {
        turn: TurnState { player: starting_player, phase: Phase::Main, number: 0 },
        mode: mode.id,
        victory_score_bonus: None,
        turn_order: seat_order.clone().into(),
        players: players.into(),
        cards: cards.into_iter().map(|(id, card)| (id, Shared::new(card))).collect::<IndexMap<_, _>>().into(),
        permanents: IndexMap::default().into(),
        runes: IndexMap::default().into(),
        battlefields: battlefields.into(),
        battlefield_order: battlefield_order.into(),
        facedown: IndexMap::default().into(),
        facedown_extra: None,
        played_this_turn: seat_order.iter().map(|id| (player_key(id).into(), Vec::new())).collect(),
        triggered_this_turn: IndexMap::default().into(),
        pending_discounts: Vec::new().into(),
        revealed: Vec::new().into(),
        damage_replacements: Vec::new().into(),
        showdown: None,
        winner: None,
        chain: Vec::new().into(),
        priority: None,
        priority_passes: 0,
        pending: None,
        tasks: Vec::new().into(),
        modifiers: Vec::new().into(),
        tokens_created: 0,
        delayed: Vec::new().into(),
        last_combat_excess: None,
        banished_with: None,
        spell_owners: None,
        extra_turns: None,
        resume_after_extra_turns: None,
        might_seen: None,
        reductions_seen: None,
    };

    // R117 — "In turn order, players perform their Mulligan", and it happens
    // *before* turn 1 begins, so the queue holds every mulligan ahead of the
    // first turn step. The driver stops at each for an answer.
    let opened = open_turn(&blank, &starting_player, 1);
    let mut queue: Vec<Task> = seat_order.iter().map(|player| Task::Mulligan { player: *player }).collect();
    queue.push(Task::TurnStep { player: starting_player, step: TurnStep::Awaken, number: 1 });
    let queued = enqueue(&opened.state, &queue);

    SetupResult::Ok(SetupResultOk { ok: True, state: run_tasks(&queued, Some(&opened.events)).state })
}
