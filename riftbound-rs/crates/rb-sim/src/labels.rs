//! The text half of `toMove` in `sim/moves.ts`, and `name`, `copyNumber`,
//! `where`, `adds`. Labels are for people: they are not hashed, and nothing in
//! a game depends on them except which mulligans count as the same
//! (`moves.rs`). They are built on request, from the state the list was made for.

use rb_data::{Str, Ability, Action, ChainItem, DecisionPrompt, Effect, GameState, Location, PlayerId, Task};
use rb_engine::abilities::PAY_MOVE_TAX;
use rb_engine::layers::abilities_of;
use rb_engine::state::player_key;

use crate::moves::{chain_index_of, chain_item, rune_kind_of, Move, RuneKind};

/// Where a token stands in the order tokens were made: the engine's ids end in
/// its count (`token-gold-7`).
fn made_at(id: &str) -> f64 {
    let digits = id.bytes().rev().take_while(u8::is_ascii_digit).count();
    if digits > 0 && id.len() > digits && id.as_bytes()[id.len() - digits - 1] == b'-' {
        id[id.len() - digits..].parse::<f64>().unwrap_or(f64::MAX)
    } else {
        9_007_199_254_740_991.0
    }
}

/// The number that tells a permanent from others of its name, in labels and on
/// the board ("Yasuo #2"), or `None` when nothing shares its name. Cards are
/// numbered among the permanents of that name on the board now, in id order.
/// Tokens are numbered by when they were made, among every token of that name
/// the game has made, so the number stays with the token.
pub fn copy_number(state: &GameState, id: &str) -> Option<usize> {
    state.permanents.get(id)?;
    let card = state.cards.get(id);
    let n = card.map(|c| c.name.as_str());
    if card.is_some_and(|c| c.is_token.is_some()) {
        let mut made: Vec<&Str> = state
            .cards
            .iter()
            .filter(|(other, c)| c.is_token.is_some() && Some(c.name.as_str()) == n && !state.battlefields.contains_key(*other))
            .map(|(other, _)| other)
            .collect();
        made.sort_by(|x, y| made_at(x).total_cmp(&made_at(y)).then_with(|| x.cmp(y)));
        if made.len() > 1 {
            return Some(made.iter().position(|other| *other == id).map_or(0, |i| i + 1));
        }
    }
    let mut same: Vec<&Str> = state.permanents.keys().filter(|other| state.cards.get(*other).map(|c| c.name.as_str()) == n).collect();
    same.sort();
    if same.len() > 1 {
        same.iter().position(|other| *other == id).map(|i| i + 1)
    } else {
        None
    }
}

fn card_name<'s>(state: &'s GameState, id: &'s str) -> &'s str {
    state.cards.get(id).map_or(id, |c| c.name.as_str())
}

/// `name(state, id)`.
fn name(state: &GameState, id: &str) -> String {
    let n = card_name(state, id);
    // Two players can bring the same battlefield, so say whose.
    if let Some(bf) = state.battlefields.get(id) {
        if state.battlefield_order.iter().any(|other| other != id && state.cards.get(other).map(|c| c.name.as_str()) == Some(n)) {
            let owner = bf.owner.as_ref().map_or_else(|| id.split('-').next().unwrap_or("").to_owned(), |o| player_key(o).to_owned());
            return format!("{n} ({owner})");
        }
    }
    // Two copies of a unit on the board: number them in a stable order.
    if let Some(copy) = copy_number(state, id) {
        return format!("{n} #{copy}");
    }
    // Two copies of a spell on the chain: say what each one chose.
    let spells: Vec<&ChainItem> = state.chain.iter().filter(|item| matches!(item, ChainItem::Spell { card_id, .. } if state.cards.get(card_id).map(|c| c.name.as_str()) == Some(n))).collect();
    let item = spells.iter().find(|s| matches!(s, ChainItem::Spell { card_id, .. } if card_id == id));
    if spells.len() > 1 {
        if let Some(ChainItem::Spell { targets, .. }) = item {
            if !targets.is_empty() {
                let names: Vec<&str> = targets.iter().map(|t| card_name(state, t)).collect();
                return format!("{n} (on {})", names.join(", "));
            }
        }
    }
    n.to_owned()
}

fn names(state: &GameState, ids: &[Str]) -> String {
    ids.iter().map(|t| name(state, t)).collect::<Vec<_>>().join(", ")
}

fn where_label(state: &GameState, location: Option<&Location>) -> String {
    match location {
        None => String::new(),
        Some(Location::Base { .. }) => "base".to_owned(),
        Some(Location::Battlefield { id }) => name(state, id),
    }
}

/// " (adds 1 Power)" for an ability whose whole effect is a resource; empty otherwise. Runes are left alone.
fn adds(state: &GameState, source_id: &str, index: i64) -> String {
    if state.runes.contains_key(source_id) {
        return String::new();
    }
    let abilities = abilities_of(state, source_id);
    let Some(ability) = usize::try_from(index).ok().and_then(|i| abilities.get(i)) else { return String::new() };
    // TypeScript reads `.effect` off whatever kind of ability this is; only
    // activated abilities are ever used, so only theirs is read.
    let Ability::Activated { effect, .. } = ability else { return String::new() };
    match &**effect {
        Effect::AddPower { amount, .. } => format!(" (adds {} Power)", amount),
        Effect::AddEnergy { amount, .. } => format!(" (adds {} Energy)", amount),
        _ => String::new(),
    }
}

fn choices_text(state: &GameState, cost_choices: &Option<Vec<Vec<Str>>>) -> String {
    match cost_choices {
        Some(c) if c.iter().any(|x| !x.is_empty()) => {
            let flat: Vec<Str> = c.iter().flatten().cloned().collect();
            format!(" paying [{}]", names(state, &flat))
        }
        _ => String::new(),
    }
}

fn legend_paid(state: &GameState, exhaust_legend: &Option<Str>) -> String {
    exhaust_legend.as_ref().map_or_else(String::new, |l| format!(" exhausting {}", name(state, l)))
}

fn targets_text(state: &GameState, ids: &Option<Vec<Str>>) -> String {
    match ids {
        Some(ids) if !ids.is_empty() => format!(" -> {}", names(state, ids)),
        _ => String::new(),
    }
}

/// A card played out of the trash or out of banishment looked identical to a copy in hand.
fn from_zone(state: &GameState, player: &PlayerId, card_id: &str) -> &'static str {
    match state.players.get(player_key(player)) {
        Some(seat) if seat.trash.iter().any(|c| c == card_id) => " from trash",
        Some(seat) if seat.banished.iter().any(|c| c == card_id) => " from banishment",
        _ => "",
    }
}

/// [Show Off]: what the play reveals from hand or picks on the board.
fn shows(state: &GameState, player: &PlayerId, shown: &Option<Str>) -> String {
    let Some(shown) = shown else { return String::new() };
    let revealed = state.players.get(player_key(player)).is_some_and(|p| p.hand.contains(shown));
    format!(" showing off {}{}", name(state, shown), if revealed { " (revealed from hand)" } else { "" })
}

/// `toMove`'s `pay`.
fn pay_text(state: &GameState, actions: &[Action]) -> String {
    let taps = actions.len() - 1;
    if taps == 0 {
        return String::new();
    }
    let kind = |x: &Action| match x {
        Action::ActivateAbility { source_id, ability_index, .. } => rune_kind_of(state, source_id, *ability_index),
        _ => None,
    };
    // The last action counts here too, as in TypeScript: an ability that recycles itself.
    let recycled = actions.iter().filter(|x| kind(x) == Some(RuneKind::Recycle)).count() as i64;
    // A rune tapped for Energy and then recycled for Power is one rune, not two:
    // say how many distinct runes the payment uses when that happens.
    let mut distinct: Vec<&str> = Vec::new();
    for x in &actions[..taps] {
        if let Action::ActivateAbility { source_id, .. } = x {
            if state.runes.contains_key(source_id) && !distinct.contains(&source_id.as_str()) {
                distinct.push(source_id);
            }
        }
    }
    let runes_used = distinct.len();
    let overlap = recycled > 0 && runes_used < taps;
    let mut out = format!(" {{tap {}", taps as i64 - recycled);
    if recycled > 0 {
        out.push_str(&format!(", recycle {recycled}"));
    }
    if overlap {
        out.push_str(&format!(": {runes_used} rune{}", if runes_used == 1 { "" } else { "s" }));
    }
    out.push('}');
    out
}

/// A `chooseCost` answer's verb: "chooseCost (Deceiver) discard [Sprite Call]".
fn cost_verb(does: &str) -> &str {
    match does {
        "spendBuff" => "spend the buff on",
        "returnToHand" => "return to hand",
        // discard, kill, exhaust, recycle, banish read as themselves; so does anything else.
        other => other,
    }
}

fn prompt_kind(prompt: &DecisionPrompt) -> String {
    let value = serde_json::to_value(prompt).expect("a prompt serializes");
    value["kind"].as_str().expect("a prompt has a kind").to_owned()
}

fn decide_label(state: &GameState, a: &Action) -> String {
    let Action::Decide { targets, perform, .. } = a else { unreachable!("decide_label takes a decide") };
    let prompt = state.pending.as_ref().map(|p| &p.prompt);
    let empty = Vec::new();
    let chosen = targets.as_ref().unwrap_or(&empty);
    // Ki Barrier: assigning lethal and the extra that gets through its prevention.
    let what = if *perform == Some(true) && matches!(prompt, Some(DecisionPrompt::AssignCombatDamage { .. })) {
        format!("[{}] with extra", names(state, chosen))
    } else if let Some(perform) = perform {
        (if *perform { "yes" } else { "no" }).to_owned()
    } else {
        format!("[{}]", names(state, chosen))
    };
    // Which trigger or spell the question is about, when it belongs to one on
    // the chain: two stacked optional triggers otherwise read the same.
    let item = chain_index_of(prompt).and_then(|i| chain_item(state, i));
    let about = match (item, prompt) {
        (Some(ChainItem::Spell { card_id, .. }), _) => format!(" ({})", name(state, card_id)),
        (Some(ChainItem::Trigger { source_id, .. }), _) => format!(" ({})", name(state, source_id)),
        // Two units dying at once each get an orderReplacements question: say whose.
        (None, Some(DecisionPrompt::OrderReplacements { subject, .. })) => format!(" (for {})", name(state, subject)),
        _ => String::new(),
    };
    // What a trigger's cost is paid with: since it is a payment and not a target, say what happens to it.
    let verb = match prompt {
        Some(DecisionPrompt::ChooseCost { does, .. }) => {
            let text = serde_json::to_value(does).expect("a cost verb serializes");
            format!(" {}", cost_verb(text.as_str().expect("a cost verb is a string")))
        }
        _ => String::new(),
    };
    let mut waiting = state.tasks.iter().find_map(|task| match task {
        Task::ResumeEffect { effect, answer: None, .. } => Some(effect),
        _ => None,
    });
    // A spell's effect is a sequence ending in R420.4.a's completion: the
    // question being asked is the first step of what is left.
    while let Some(Effect::Seq { steps }) = waiting {
        let Some(first) = steps.first() else { break };
        waiting = Some(first);
    }
    // Bushwhack Trap gone (R107.3.b.2): the cards named go to the trash.
    if matches!(prompt, Some(DecisionPrompt::ChooseFromRevealed { .. })) && matches!(waiting, Some(Effect::TrimFacedown { .. })) {
        return format!("chooseFromRevealed trash from face down {what}");
    }
    // Gravity Field (R204.4.c): made to move a unit there, pay or let it stay.
    if matches!(prompt, Some(DecisionPrompt::ChooseOne { .. })) {
        if let Some(Effect::MovePickedTo { picked: Some(picked), battlefield_id, .. }) = waiting {
            let unit = name(state, picked);
            let there = name(state, battlefield_id);
            return if chosen.first().is_some_and(|t| t == PAY_MOVE_TAX) { format!("chooseOne pay to move {unit} to {there}") } else { format!("chooseOne don't pay ({unit} stays)") };
        }
    }
    // Hard Bargain: naming the spell pays for it, naming nothing lets it be countered.
    if let Some(DecisionPrompt::PayOrDecline { legal, .. }) = prompt {
        let spell = chosen.first().or_else(|| legal.first()).map_or_else(|| "?".to_owned(), |id| name(state, id));
        return if chosen.is_empty() { format!("payOrDecline don't pay ({spell} is countered)") } else { format!("payOrDecline pay to keep {spell}") };
    }
    // Mordekaiser, Twice Slain: an answer that kills one of your units to save
    // the dying one says so, and "none" says the death stands.
    if let Some(DecisionPrompt::OrderReplacements { subject, kills: Some(kills), .. }) = prompt {
        if let Some(picked) = chosen.first() {
            let saved = name(state, subject);
            if kills.contains(picked) {
                return format!("orderReplacements kill {} to save {saved}", name(state, picked));
            }
            if picked == "none" {
                return format!("orderReplacements let {saved} die");
            }
        }
    }
    let kind = prompt.map_or_else(|| "decide".to_owned(), prompt_kind);
    format!("{kind}{about}{verb} {what}")
}

/// `Move.label`.
pub(crate) fn label(state: &GameState, m: &Move) -> String {
    let actions = &m.actions;
    let a = actions.last().expect("a move has an action");
    let pay = pay_text(state, actions);
    let text = match a {
        Action::PlayUnitFromHand { player_id, card_id, destination, pay_optional, cost_choices, show_off, decline_discount, discount_power, exhaust_legend, .. } => format!(
            "play {}{} at {}{}{}{}{}{}{}{pay}",
            name(state, card_id),
            from_zone(state, player_id, card_id),
            where_label(state, destination.as_ref()),
            if *pay_optional == Some(true) { " +extra" } else { "" },
            // Orianna, Mechanical Marvel's "you may pay less" passed up (kept for a later gear).
            if decline_discount.is_some() { " without the discount" } else { "" },
            if discount_power.is_some() { " (Power off the extra cost)" } else { "" },
            shows(state, player_id, show_off),
            choices_text(state, cost_choices),
            legend_paid(state, exhaust_legend),
        ),
        Action::PlaySpell { player_id, card_id, targets, pay_optional, modes, cost_choices, show_off, pay_legend, pay_x, discount_power, exhaust_legend, .. } => {
            let mode_text = modes.as_ref().map_or_else(String::new, |modes| format!(" mode {}", modes.iter().map(i64::to_string).collect::<Vec<_>>().join("/")));
            let x = pay_x.unwrap_or(0);
            format!(
                "cast {}{}{}{mode_text}{}{}{}{}{}{}{}{pay}",
                name(state, card_id),
                from_zone(state, player_id, card_id),
                targets_text(state, targets),
                if *pay_optional == Some(true) { " +extra" } else { "" },
                if *pay_legend == Some(true) { " +legend cost" } else { "" },
                if x > 0 { format!(" paying {x} Power") } else { String::new() },
                if discount_power.is_some() { " (Power off the extra cost)" } else { "" },
                shows(state, player_id, show_off),
                choices_text(state, cost_choices),
                legend_paid(state, exhaust_legend),
            )
        }
        // Say what a resource ability gives: "use Gold" was taken for Energy twice, and it adds Power.
        Action::ActivateAbility { source_id, ability_index, targets, cost_choices, exhaust_legend, .. } => format!(
            "use {}#{ability_index}{}{}{}{}{pay}",
            name(state, source_id),
            adds(state, source_id, *ability_index),
            targets_text(state, targets),
            choices_text(state, cost_choices),
            legend_paid(state, exhaust_legend),
        ),
        Action::StandardMove { card_id, destination, also_move, .. } => {
            let mut all = vec![name(state, card_id)];
            all.extend(also_move.iter().flatten().map(|id| name(state, id)));
            format!("move {} to {}", all.join(" + "), where_label(state, Some(destination)))
        }
        Action::Hide { card_id, battlefield_id, .. } => format!("hide {} at {}{pay}", name(state, card_id), name(state, battlefield_id)),
        Action::PassPriority { .. } => "pass priority".to_owned(),
        Action::PassFocus { .. } => "pass focus".to_owned(),
        Action::EndTurn { .. } => "end turn".to_owned(),
        Action::Decide { .. } => decide_label(state, a),
        Action::DrawCard { .. } => "drawCard".to_owned(),
        Action::Concede { .. } => "concede".to_owned(),
    };
    match m.fizzles {
        Some(reason) => format!("{text} ({reason}, fizzles)"),
        None => text,
    }
}
