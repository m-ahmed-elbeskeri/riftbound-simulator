//! Port of `engine/src/concede.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R649–652 — Conceding, and the Removal of a Player.
//!
//! R650 lets a player concede at any time. What happens next depends on how
//! many are left: R651.1 ends the game when one player remains, and R651.2
//! sends everything else through R652's steps, which are written here in the
//! order the rules give them.
//!
//! A Duel therefore never reaches most of this file, which is exactly why it
//! did not exist before: with two seats a concession is "the other player
//! wins" and there is nothing to tidy up. With three, the game carries on
//! without the person who left, and every trace of them has to come off the
//! board without disturbing anyone else's.

use crate::prelude::*;

use crate::layers::controller_of;
use crate::leave::forget_objects;
use crate::state::{owner_of, player_key, seat_ref};

/// The card that stands in for a battlefield whose owner has gone (R652.2.a).
///
/// TypeScript: `engine/src/concede.ts:27` (`tokenBattlefield`).
pub(crate) fn token_battlefield(card_id: &str) -> CardInstance {
    CardInstance {
        id: card_id.into(),
        also_type: None,
        name: "Abandoned Ground".into(),
        r#type: CardType::Battlefield,
        cost: Cost { energy: 0, power: IndexMap::default(), any_power: 0 },
        domain: None,
        domains: None,
        supertypes: None,
        any_number_in_deck: None,
        legend_choices: None,
        tags: None,
        champion_tags: None,
        // "…a token battlefield with no abilities." R652.2.c is the consequence:
        // any continuous effect it was applying stops, which happens by itself
        // once there is nothing here to apply.
        abilities: Vec::new().into(),
        text: Some("The player who brought this battlefield has left the game.".into()),
        keywords: Vec::new(),
        might: None,
        assault: None,
        shield: None,
        deflect: None,
        hunt: None,
        disarm: None,
        is_token: Some(True),
        attachment: None,
    }
}

/// R650/R651 — one player concedes.
///
/// The `winner` branch is R651.1: "If only one other player is remaining after
/// a player has conceded, the player remaining Wins." Note that it is written
/// about who *remains*, not about points — a concession hands the game over
/// regardless of the score.
///
/// TypeScript: `engine/src/concede.ts:51` (`concede`).
pub fn concede(state: &GameState, player_id: &PlayerId) -> Progress {
    if state.winner.is_some() {
        return Progress { state: state.clone(), events: Vec::new() };
    }
    if !state.turn_order.contains(player_id) {
        return Progress { state: state.clone(), events: Vec::new() };
    }

    let remaining: Vec<PlayerId> = state.turn_order.iter().filter(|id| *id != player_id).copied().collect();
    let mut events = vec![GameEvent::Conceded { player_id: *player_id }];

    let sole_survivor = remaining.first().copied();
    if remaining.len() <= 1 {
        let Some(sole_survivor) = sole_survivor else {
            return Progress { state: state.clone(), events };
        };
        let mut next = state.clone();
        next.winner = Some(sole_survivor);
        events.push(GameEvent::GameWon { player_id: sole_survivor, points: seat_ref(state, &sole_survivor).points });
        return Progress { state: next, events };
    }

    let removed = remove_player(state, player_id);
    events.extend(removed.events);
    Progress { state: removed.state, events }
}

/// R652 — the Removal of a Player, step by step. R651.3 is the standard it has
/// to meet: the removed player is "no longer being able to make choices or
/// otherwise influence the game", so anything of theirs that could still be
/// asked a question, or still be answered, has to go.
///
/// TypeScript: `engine/src/concede.ts:84` (`removePlayer`).
pub fn remove_player(state: &GameState, gone: &PlayerId) -> Progress {
    let mut events: Vec<GameEvent> = Vec::new();
    let gone_key = player_key(gone);

    // R652.1 — "Banish all permanents, runes, and facedown cards they currently
    // control and all permanents, runes, and facedown cards they own." Both
    // clauses matter: a permanent of someone else's that they had taken control
    // of goes too, and R652.3 keeps it in the game only because its *owner* is
    // still playing.
    let mut permanents: IndexMap<Str, PermanentState> = IndexMap::default();
    let mut banished_by: IndexMap<PlayerId, Vec<Str>> = IndexMap::default();
    let mut departed: Vec<Str> = Vec::new();
    for (card_id, permanent) in &state.permanents {
        let owner = owner_of(permanent);
        // R477.1.a — "currently control" is the layered controller, not the stored one.
        if controller_of(state, card_id) != *gone && owner != *gone {
            // Stored under them but held by someone else now (their copy of another's
            // card, taken): it stays, and goes to its owner when that hold ends (R651.3).
            let mut kept = permanent.clone();
            if kept.controller == *gone {
                kept.controller = owner;
            }
            permanents.insert(card_id.clone(), kept);
            continue;
        }
        events.push(GameEvent::Banished { player_id: owner, card_id: card_id.clone() });
        departed.push(card_id.clone());
        if owner == *gone {
            continue;
        }
        // R186.1 — a stolen token ceases to exist; it reaches no banishment.
        if state.cards.get(card_id).is_some_and(|card| card.is_token.is_some()) {
            continue;
        }
        banished_by.entry(owner).or_default().push(card_id.clone());
    }

    // A rune's owner is the seat whose `runes` list holds it — `RuneState` is
    // the board object, not the ownership record.
    let their_runes: Vec<Str> = seat_ref(state, gone).runes.to_vec();
    let mut runes: IndexMap<Str, RuneState> = IndexMap::default();
    for (rune_id, rune) in &state.runes {
        if !their_runes.contains(rune_id) {
            runes.insert(rune_id.clone(), rune.clone());
        }
    }

    let mut facedown: IndexMap<Str, FacedownCard> = IndexMap::default();
    for (battlefield_id, entry) in &state.facedown {
        if entry.controller != *gone {
            facedown.insert(battlefield_id.clone(), entry.clone());
        }
    }
    // A card hidden beside the first (Bushwhack Trap, R107.3.b.1, 2026-10-09)
    // is a facedown card they control like any other, and goes with it.
    let mut facedown_extra: IndexMap<Str, Vec<FacedownCard>> = IndexMap::default();
    if let Some(extra) = &state.facedown_extra {
        for (battlefield_id, entries) in extra {
            let kept: Vec<FacedownCard> = entries.iter().filter(|entry| entry.controller != *gone).cloned().collect();
            if !kept.is_empty() {
                facedown_extra.insert(battlefield_id.clone(), kept);
            }
        }
    }

    // R652.2 — "Remove the Battlefield they contributed to the game if it is in
    // use", and R652.2.a replaces it with a blank token in the same place.
    // R652.2.b is why the id is kept rather than minted afresh: "Any units or
    // hidden cards there do not move and are otherwise unaffected", and both
    // `PermanentState.location` and the facedown zone are keyed by that id.
    let mut battlefields: IndexMap<Str, BattlefieldState> = (*state.battlefields).clone();
    let mut cards: IndexMap<Str, Shared<CardInstance>> = (*state.cards).clone();
    let keys: Vec<Str> = battlefields.keys().cloned().collect();
    for battlefield_id in keys {
        let battlefield = battlefields[&battlefield_id].clone();
        if battlefield.owner != Some(*gone) {
            continue;
        }
        cards.insert(battlefield_id.clone(), token_battlefield(&battlefield_id).into());
        let mut rest = battlefield;
        rest.owner = None;
        battlefields.insert(battlefield_id.clone(), rest);
        events.push(GameEvent::BattlefieldReplaced { battlefield_id });
    }
    // R651.3 — a contest of theirs is over: their units are gone (R652.1), and a
    // showdown staged at it would hand them Focus (R345), which they cannot use.
    for battlefield in battlefields.values_mut() {
        if battlefield.contested_by == Some(*gone) {
            battlefield.contested_by = None;
        }
    }

    // R652.3 — "Remove all cards they own from the game." Their zones go with
    // their seat; this is the registry, which outlives any zone.
    let mut theirs: indexmap::IndexSet<Str> = indexmap::IndexSet::new();
    for card_id in state.cards.keys() {
        if battlefields.contains_key(card_id) {
            continue;
        }
        if card_owner(state, card_id) == Some(*gone) {
            theirs.insert(card_id.clone());
        }
    }
    for card_id in &theirs {
        cards.shift_remove(card_id);
    }

    // R652.4 — "Counter all spells and abilities of all types controlled by the
    // player that has conceded."
    let chain: Vec<ChainItem> = state.chain.iter().filter(|item| item_controller(item) != *gone).cloned().collect();
    for item in &state.chain {
        if item_controller(item) == *gone {
            events.push(GameEvent::SpellCountered { player_id: *gone, card_id: chain_source_of(item) });
        }
    }

    let turn_order: Vec<PlayerId> = state.turn_order.iter().filter(|id| *id != gone).copied().collect();
    let mut players = state.players.clone();
    players.shift_remove(gone_key);
    let mut played_this_turn = state.played_this_turn.clone();
    played_this_turn.shift_remove(gone_key);

    for (owner, ids) in &banished_by {
        let Some(seat) = players.get_mut(player_key(owner)) else { continue };
        seat.banished.extend(ids.iter().cloned());
    }
    // R440.3.b (2026-10-09) — a legend added "while I'm on the board" (Neeko,
    // Blending In) ceases to exist with the permanent it was waiting on, which
    // R652.1 may just have banished from under a player who is staying.
    for seat in players.values_mut() {
        let Some(added) = &seat.added_legends else { continue };
        let kept: Vec<AddedLegend> = added.iter().filter(|legend| permanents.contains_key(&legend.while_on_board)).cloned().collect();
        if kept.len() != added.len() {
            seat.added_legends = Some(kept);
        }
    }

    let mut current = state.clone();
    current.turn_order = turn_order.clone().into();
    current.players = players;
    current.played_this_turn = played_this_turn;
    current.cards = cards.into();
    current.permanents = permanents.into();
    current.runes = runes.into();
    current.facedown = facedown.into();
    if state.facedown_extra.is_some() {
        current.facedown_extra = Some(facedown_extra);
    }
    current.battlefields = battlefields.into();
    current.chain = chain.into();
    // R651.3 — they can no longer make choices, so a question addressed to
    // them is withdrawn rather than left for nobody to answer.
    current.pending = match &state.pending {
        Some(pending) if pending.player == *gone => None,
        other => other.clone(),
    };
    // Nor can the queue keep work that only they could do.
    current.tasks = state.tasks.iter().filter(|task| !belongs_to(task, gone)).cloned().collect();
    // R651.3 — nor can they hold anything: a claim of theirs under someone else's
    // must not come back to name a seat that is gone when that hold ends.
    current.modifiers = state
        .modifiers
        .iter()
        .filter(|modifier| {
            modifier.target_id != gone_key && !matches!(&modifier.modification, Modification::SetController { player, .. } if player == gone)
        })
        .cloned()
        .collect();
    current.delayed = state.delayed.iter().filter(|entry| entry.controller != *gone).cloned().collect();
    // R124 — what was banished is a new object if it ever returns, as for any banish.
    current = forget_objects(&current, &departed);

    // R652.5 — proceed with the game. Each of the three handoffs is written as
    // "the next Player in order", which `turnOrder` now no longer contains them
    // in, so "next" is read off the seat they used to sit after.
    let at = state.turn_order.iter().position(|id| id == gone);
    let next: Option<PlayerId> = match at {
        Some(at) if !turn_order.is_empty() => Some(turn_order[at % turn_order.len()]),
        _ => None,
    };
    // `turnOrder[at % turnOrder.length]!` — undefined only for a player not in
    // the turn order, whom nothing below then names.
    let next_or_throw = || -> PlayerId {
        match next {
            Some(next) => next,
            None => panic!("removePlayer: no next player after {}", gone_key),
        }
    };

    // R652.5.a.1 — "If the removed player was the Turn Player, play proceeds in
    // Turn Order to the next available player in order."
    if current.turn.player == *gone {
        let next = next_or_throw();
        current.turn.player = next;
        events.push(GameEvent::TurnBegan { player_id: next, turn: current.turn.number });
    }

    // R651.3 — an Additional Turn queued for them is not taken, and R652.5.a.1's
    // "next available player" is where the Turn Order resumes if it was to be them.
    if let Some(queue) = &mut current.extra_turns {
        queue.retain(|id| id != gone);
    }
    if current.resume_after_extra_turns == Some(*gone) {
        current.resume_after_extra_turns = Some(next_or_throw());
    }

    // R652.5.b — Focus. R652.5.b.2: if their leaving means everyone has passed,
    // the showdown is over, which `passFocus`'s own counter already decides —
    // so the count comes down with the seat.
    if let Some(showdown) = &mut current.showdown {
        if showdown.focus == *gone {
            showdown.focus = next_or_throw();
        }
        showdown.consecutive_passes = showdown.consecutive_passes.min(turn_order.len() as i64);
    }

    // R652.5.c — Priority, the same shape as Focus. R652.5.c.2's "all Players
    // have passed" is the same count against a smaller table.
    if let Some(priority) = current.priority {
        if priority == *gone {
            current.priority = Some(next_or_throw());
        }
        current.priority_passes = current.priority_passes.min(turn_order.len() as i64);
    }

    events.push(GameEvent::PlayerRemoved { player_id: *gone });
    Progress { state: current, events }
}

/// Who owns a card, for R652.3. Ids are stamped with the seat that brought
/// them (`instantiate(list, seat)`), which is the only record of ownership for
/// a card that is not on the board — one sitting in a hand, a deck or a trash.
///
/// TypeScript: `engine/src/concede.ts:257` (`cardOwner`).
pub(crate) fn card_owner(state: &GameState, card_id: &str) -> Option<PlayerId> {
    let has = |list: &[Str]| list.iter().any(|id| id == card_id);
    for id in &state.turn_order {
        let Some(seat) = state.players.get(player_key(id)) else { continue };
        if has(&seat.main_deck)
            || has(&seat.hand)
            || has(&seat.trash)
            || has(&seat.banished)
            || has(&seat.rune_deck)
            || has(&seat.runes)
            || seat.legend.as_deref() == Some(card_id)
            // R103.1 (2026-10-09) — the legends they chose for Neeko, in the Legend
            // Zone or not, are cards they brought (R127.1).
            || has(seat.chosen_legends.as_deref().unwrap_or(&[]))
            || seat.champion.as_deref() == Some(card_id)
        {
            return Some(*id);
        }
    }
    state.permanents.get(card_id).map(owner_of)
}

/// TypeScript: `engine/src/concede.ts:281` (`chainSourceOf`).
pub(crate) fn chain_source_of(item: &ChainItem) -> Str {
    match item {
        ChainItem::Spell { card_id, .. } => card_id.clone(),
        ChainItem::Trigger { source_id, .. } | ChainItem::Ability { source_id, .. } => source_id.clone(),
    }
}

fn item_controller(item: &ChainItem) -> PlayerId {
    match item {
        ChainItem::Spell { controller, .. } | ChainItem::Trigger { controller, .. } | ChainItem::Ability { controller, .. } => *controller,
    }
}

/// A queued task only the removed player could carry out.
///
/// TypeScript: `engine/src/concede.ts:286` (`belongsTo`).
pub(crate) fn belongs_to(task: &Task, gone: &PlayerId) -> bool {
    // `"player" in task && task.player === gone`.
    match task {
        Task::TurnStep { player, .. } | Task::Mulligan { player } if player == gone => return true,
        _ => {}
    }
    // `"assigning" in task && task.assigning === gone`.
    if let Task::CombatDamage { assigning, .. } = task {
        if assigning == gone {
            return true;
        }
    }
    // `"attacker" in task && task.attacker === gone`.
    match task {
        Task::CombatDamage { attacker, .. } | Task::CombatResolution { attacker, .. } if attacker == gone => return true,
        _ => {}
    }
    if let Task::ResumeEffect { context, .. } = task {
        if context.controller == *gone {
            return true;
        }
    }
    false
}
