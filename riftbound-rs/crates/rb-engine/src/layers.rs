//! Port of `engine/src/layers.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R473–479. Layers are how game effects alter the characteristics of objects.
//! Nothing modified is ever stored: R476 describes the layers as something you
//! *re-evaluate*, not a result you remember, so this recomputes on every read.
//!
//! The three layers run in R477's order, and R476.2 requires recurring over them
//! until nothing changes — each effect applying at most once (R476.1). That loop
//! is not an optimisation detail, it is what makes R476.3's Fiora example work:
//! a buff raises Might in the arithmetic layer, which makes her Mighty, which
//! grants keywords back in the ability layer, which can add Might again.
//!
//! The TypeScript memo (`MEMO`, `sharedMemo`, `PASSIVE_INDEX`, `PRINTS_PASSIVE`,
//! `UNIT_GEARS`, `SEEN_KEYS`) is dropped: every read computes directly
//! (`port/DETERMINISM.md` section 2 shows the memo is pure).

use std::borrow::Cow;
use std::sync::OnceLock;

use indexmap::IndexSet;
use serde_json::json;

use crate::prelude::*;
use crate::state::{legend_seat, legends_of, same_location, seat_of};

/// TypeScript's `ReadonlySet<CardId>`: the cards the pipeline reads on printed
/// values (R711) because it is already deriving them further up the stack.
pub type Seen = IndexSet<Str, FxBuild>;

// ---------------------------------------------------------------------------
// Small helpers for the generated types (not in the TypeScript).
// ---------------------------------------------------------------------------

/// A `PlayerId` as the string TypeScript uses (record keys, tally keys).
pub(crate) fn pid_str(player: PlayerId) -> &'static str {
    match player {
        PlayerId::P1 => "p1",
        PlayerId::P2 => "p2",
        PlayerId::P3 => "p3",
        PlayerId::P4 => "p4",
    }
}

/// A `CardId` that names a player (`PlayerId` is structurally a `CardId`).
pub(crate) fn parse_pid(id: &str) -> Option<PlayerId> {
    match id {
        "p1" => Some(PlayerId::P1),
        "p2" => Some(PlayerId::P2),
        "p3" => Some(PlayerId::P3),
        "p4" => Some(PlayerId::P4),
        _ => None,
    }
}

/// A keyword as its TypeScript string (the key of `keywordCounts`).
pub(crate) fn kw_str(keyword: Keyword) -> &'static str {
    match keyword {
        Keyword::Reaction => "reaction",
        Keyword::Action => "action",
        Keyword::Ganking => "ganking",
        Keyword::Tank => "tank",
        Keyword::Backline => "backline",
        Keyword::Assault => "assault",
        Keyword::Shield => "shield",
        Keyword::Temporary => "temporary",
        Keyword::Ambush => "ambush",
        Keyword::Hidden => "hidden",
        Keyword::Accelerate => "accelerate",
        Keyword::Deflect => "deflect",
        Keyword::Hunt => "hunt",
        Keyword::Disarm => "disarm",
        Keyword::Weaponmaster => "weaponmaster",
        Keyword::QuickDraw => "quickDraw",
        Keyword::Vision => "vision",
        Keyword::Unique => "unique",
        Keyword::Uncounterable => "uncounterable",
        Keyword::Deploy => "deploy",
    }
}

/// `modification.layer`. Each op has exactly one layer in the TypeScript type,
/// so the variant decides it.
pub(crate) fn layer_of(modification: &Modification) -> Layer {
    match modification {
        Modification::SetMight { .. }
        | Modification::CopyOf { .. }
        | Modification::SetController { .. }
        | Modification::AddTag { .. }
        | Modification::BecomeUnit { .. } => Layer::Trait,
        Modification::AddMight { .. } | Modification::AddMightPer { .. } | Modification::IncreaseMightTo { .. } => {
            Layer::Arithmetic
        }
        _ => Layer::Ability,
    }
}

/// `scope.target === "self"`.
fn scope_is_self(scope: &PassiveScope) -> bool {
    matches!(scope, PassiveScope::SelfRef {})
}

/// `scope.here` for the scopes that have one.
fn scope_here(scope: &PassiveScope) -> Option<bool> {
    match scope {
        PassiveScope::SelfRef {} => None,
        PassiveScope::OtherFriendlyUnits { here, .. }
        | PassiveScope::FriendlyUnits { here, .. }
        | PassiveScope::EnemyUnits { here, .. }
        | PassiveScope::AllUnits { here, .. }
        | PassiveScope::FriendlyGear { here, .. } => *here,
    }
}

/// `scope.tag` for the scopes that have one.
fn scope_tag(scope: &PassiveScope) -> Option<&Str> {
    match scope {
        PassiveScope::SelfRef {} => None,
        PassiveScope::OtherFriendlyUnits { tag, .. }
        | PassiveScope::FriendlyUnits { tag, .. }
        | PassiveScope::EnemyUnits { tag, .. }
        | PassiveScope::AllUnits { tag, .. }
        | PassiveScope::FriendlyGear { tag, .. } => tag.as_ref(),
    }
}

/// A pending entry for a passive ability's modification.
fn pending_from(
    modification: &Modification,
    condition: &Option<PassiveCondition>,
    unless: &Option<PassiveCondition>,
    by: Option<PlayerId>,
) -> PendingModification {
    PendingModification {
        modification: modification.clone(),
        condition: condition.clone(),
        unless: unless.clone(),
        applied: false,
        by,
    }
}

/// A pending entry with no condition (stored modifiers, attachments).
fn pending_plain(modification: Modification) -> PendingModification {
    PendingModification { modification, condition: None, unless: None, applied: false, by: None }
}

/// `{ layer: "ability", op: "grantKeyword", keyword }`.
fn grant_keyword(keyword: Keyword, value: Option<i64>) -> Modification {
    Modification::GrantKeyword { layer: ModificationGrantKeywordLayer::Ability, keyword, value, per: None }
}

/// A stand-in `PermanentState` for a source that is not a permanent (a
/// battlefield, a legend): only the four fields the TypeScript literal sets.
fn stand_in(card_id: &str, controller: PlayerId, location: Location) -> PermanentState {
    PermanentState {
        card_id: card_id.into(),
        controller,
        owner: None,
        exhausted: false,
        location,
        damage: 0,
        designation: None,
        paid_additional_cost: None,
        paid_with: None,
        played_from: None,
        attached_to: None,
        detached_from: None,
        buffed: None,
        attached_this_turn: None,
        moves_this_turn: None,
        named_tag: None,
        banished_with: None,
        damaged_this_turn: None,
        damaged_by: None,
        spell_lethal: None,
        extra_buffs: None,
        stunned: None,
        empowered: None,
        empower_count: None,
        named_spell: None,
        linked_copy: None,
        shown_off: None,
    }
}

const EMPTY_ABILITIES: &[Ability] = &[];

/// `state.cards[cardId]?.abilities ?? []`.
fn card_abilities<'a>(state: &'a GameState, card_id: &str) -> &'a [Ability] {
    state.cards.get(card_id).map_or(EMPTY_ABILITIES, |card| card.abilities.as_slice())
}

/// `state.cards[cardId]?.attachment?.abilities ?? []`.
fn attachment_abilities<'a>(state: &'a GameState, card_id: &str) -> &'a [Ability] {
    state
        .cards
        .get(card_id)
        .and_then(|card| card.attachment.as_ref())
        .and_then(|attachment| attachment.abilities.as_deref())
        .unwrap_or(EMPTY_ABILITIES)
}

/// `(card.tags ?? []).includes(tag)`.
fn card_has_tag(card: Option<&CardInstance>, tag: &str) -> bool {
    card.and_then(|c| c.tags.as_ref()).is_some_and(|tags| tags.iter().any(|t| t == tag))
}

// ---------------------------------------------------------------------------

/// The resource half of a compound cost, which is the only half R356's pricing
/// pipeline can see. `payAbilityCost` handles the rest.
///
/// TypeScript: `engine/src/layers.ts:61` (`resourcePartOf`).
pub fn resource_part_of(costs: &[AbilityCost]) -> Cost {
    let mut total = Cost { energy: 0, power: IndexMap::default(), any_power: 0 };
    for each in costs {
        let AbilityCost::Pay { cost, .. } = each else { continue };
        let mut power = total.power.clone();
        for (domain, amount) in &cost.power {
            *power.entry(domain.clone()).or_insert(0) += *amount;
        }
        total = Cost { energy: total.energy + cost.energy, power, any_power: total.any_power + cost.any_power };
    }
    total
}

/// Whose static -[M] this is, when a passive's modification lowers Might.
///
/// TypeScript: `engine/src/layers.ts:872` (`reducerOf`).
pub(crate) fn reducer_of(state: &GameState, modification: &Modification, source: &PermanentState) -> ReducerOfResult {
    let amount = match modification {
        Modification::AddMight { amount, .. } | Modification::AddMightPer { amount, .. } => *amount,
        _ => return ReducerOfResult { by: None },
    };
    if amount >= 0 {
        return ReducerOfResult { by: None };
    }
    // A battlefield or a Legend is no permanent: its stand-in names its controller.
    ReducerOfResult {
        by: Some(if !state.permanents.contains_key(source.card_id.as_str()) {
            source.controller
        } else {
            controller_of(state, &source.card_id)
        }),
    }
}

/// Ahri, Confident — how much each player's static passives lower this unit's
/// Might right now. `runArithmetic`'s own order (R477.3.e: increases, then
/// "increased to", then each decrease in turn against its floor), noting what
/// every tagged decrease actually took off: a "-8, to a minimum of 1" on a
/// 1 [M] unit takes nothing, and is no reduction at all.
///
/// `by` is TypeScript's `(PlayerId | undefined)[]`, aligned with `steps`.
///
/// TypeScript: `engine/src/layers.ts:893` (`reductionsBy`).
pub(crate) fn reductions_by(base: i64, steps: &[ArithmeticStep], by: &[Option<PlayerId>]) -> ReductionsByResult {
    let mut value = base;
    for step in steps {
        if let ArithmeticStep::AddMight { amount, .. } = step {
            if *amount > 0 {
                value += *amount;
            }
        }
    }
    for step in steps {
        if let ArithmeticStep::IncreaseMightTo { target, .. } = step {
            value = value.max(*target);
        }
    }
    let mut out: IndexMap<Str, i64> = IndexMap::default();
    for (index, step) in steps.iter().enumerate() {
        let ArithmeticStep::AddMight { amount, floor, .. } = step else { continue };
        if *amount >= 0 {
            continue;
        }
        let after = match floor {
            None => value + amount,
            Some(floor) => value.min(*floor).max(value + amount),
        };
        let who = by.get(index).copied().flatten();
        if let Some(who) = who {
            if after < value {
                *out.entry(pid_str(who).into()).or_insert(0) += value - after;
            }
        }
        value = after;
    }
    ReductionsByResult { reduced_by: if out.is_empty() { None } else { Some(out) } }
}

/// The `seen` set for reading one source's rules text: everything on the board
/// except that source.
///
/// Reading a source through the pipeline is what catches copied rules text
/// (R477.1.b). Letting *that* read recurse into every other permanent is what
/// made the pipeline exponential — memoising bounds recomputing the same
/// (card, seen) pair, but the number of distinct pairs is the number of
/// reachable subsets of the board, which is not bounded at all.
///
/// So the read is stopped one level down: the source's own text is resolved
/// through the layers, and the sources *it* would read are resolved on printed
/// values, which is what R711 gives anything the pipeline declines to enter.
/// A copy of a copy therefore resolves; a passive granted to a card by another
/// card's passive, where that grant then changes a third card, does not.
/// Written up as a deviation.
///
/// TypeScript: `engine/src/layers.ts:934` (`oneLevel`).
pub(crate) fn one_level(state: &GameState, seen: &Seen, except: &str) -> Seen {
    let mut bounded = seen.clone();
    for card_id in state.permanents.keys() {
        if card_id != except {
            bounded.insert(card_id.clone());
        }
    }
    bounded
}

/// Whether a source's rules text could differ from what it printed.
///
/// R477.1.b's copy and R477.2's granted ability are the only two things that
/// rewrite it — a copy modifier or a granted one aimed at this card, or a
/// printed passive that grants an ability to itself ([Empowered], [Level]).
/// Anything else reads the same off the card as it does through the pipeline,
/// at a fraction of the cost.
///
/// TypeScript: `engine/src/layers.ts:955` (`rulesTextCanDiffer`).
pub(crate) fn rules_text_can_differ(state: &GameState, source: &PermanentState, card: &CardInstance) -> bool {
    for modifier in &state.modifiers {
        if modifier.target_id != source.card_id {
            continue;
        }
        if matches!(modifier.modification, Modification::CopyOf { .. } | Modification::GrantAbility { .. }) {
            return true;
        }
    }
    // Shady Spectacles — a copy carried by an attachment rather than a modifier.
    for other in state.permanents.values() {
        if let Some(linked) = &other.linked_copy {
            if linked.host == source.card_id && other.attached_to.as_deref() == Some(source.card_id.as_str()) {
                return true;
            }
        }
    }
    card.abilities.iter().any(|ability| {
        matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::GrantAbility { .. }))
    })
}

/// TypeScript: `engine/src/layers.ts:980` (`printsPassive`).
pub(crate) fn prints_passive(card: &CardInstance) -> bool {
    card.abilities.iter().any(|ability| matches!(ability, Ability::Passive { .. }))
}

/// One board source of passives, with what `passivesFor` needs to know of it.
pub(crate) struct PassiveSource {
    /// On the board, rather than a battlefield or a legend standing in.
    pub on_board: bool,
    pub source: PermanentState,
    pub card: Shared<CardInstance>,
    pub is_legend: bool,
    pub unheld: bool,
    /// Its rules text could differ from print (`rulesTextCanDiffer`).
    pub rewritten: bool,
}

/// The board's passive sources, worked out once per set of memo inputs: every
/// characteristic read walks this list (TypeScript's `PASSIVE_INDEX`).
///
/// TypeScript: `engine/src/layers.ts:1007` (`passiveSources`).
pub(crate) fn passive_sources(state: &GameState) -> std::rc::Rc<Vec<PassiveSource>> {
    memo_slot(state, |entry| &mut entry.passive, || std::rc::Rc::new(compute_passive_sources(state)))
}

/// The board's passive sources. A source with no printed passive whose text
/// nothing has rewritten can't contribute, and most cards are that, so they
/// are left out here.
fn compute_passive_sources(state: &GameState) -> Vec<PassiveSource> {
    // R190 — a battlefield is a Game Object with rules text, and Black Flame
    // Altar's "Units here with [Temporary] have [Shield]" is a passive like any
    // other. It is not a permanent, so it is not in `state.permanents`; a
    // battlefield's "here" is itself, which is the whole of what it needs to
    // stand in as a source.
    let battlefield_sources: Vec<PermanentState> = state
        .battlefield_order
        .iter()
        .map(|battlefield_id| {
            // R190.6.d — an uncontrolled battlefield has no "you", so a scope that
            // names a side finds nobody. `inScope` compares controllers, and
            // `controllerOf` falls back to p1 for anything it cannot place, which
            // would silently make an uncontrolled battlefield p1's. Naming the
            // controller explicitly is what stops that.
            stand_in(
                battlefield_id,
                state.battlefields.get(battlefield_id.as_str()).and_then(|b| b.controller).unwrap_or(PlayerId::P1),
                Location::Battlefield { id: battlefield_id.clone() },
            )
        })
        .collect();

    // R107.4.c — the Champion Legend is a Game Object with rules text, and
    // Wuju Bladesman's "While a friendly unit defends alone, it gets +2 [M]" is a
    // passive over the board like any anthem. It is not a permanent and R107.4.b
    // makes the Legend Zone no location, so it stands in the way a battlefield
    // does: with its player as controller, and never "here" (below).
    // R107.4.d.1 (2026-10-09) — a legend an effect added stands in the same way.
    let mut legend_sources: Vec<PermanentState> = Vec::new();
    for player_id in &state.turn_order {
        for legend in legends_of(state, player_id) {
            legend_sources.push(stand_in(&legend, *player_id, Location::Base { player: *player_id }));
        }
    }
    let legends: Vec<Str> = legend_sources.iter().map(|source| source.card_id).collect();

    // What can rewrite rules text (`rulesTextCanDiffer`) is rare; with none of it
    // on the board only the printed half of the question is left.
    let may_rewrite = state.modifiers.iter().any(|modifier| matches!(modifier.modification, Modification::CopyOf { .. } | Modification::GrantAbility { .. }))
        || state.permanents.values().any(|permanent| permanent.linked_copy.is_some());
    let mut out: Vec<PassiveSource> = Vec::new();
    let all = state
        .permanents
        .values()
        .map(Cow::Borrowed)
        .chain(battlefield_sources.into_iter().map(Cow::Owned))
        .chain(legend_sources.into_iter().map(Cow::Owned));
    for (at, source) in all.enumerate() {
        let on_board = at < state.permanents.len();
        let Some(card) = state.cards.get(source.card_id.as_str()) else { continue };
        if !may_rewrite && !prints_passive(card) {
            continue;
        }
        let rewritten = rules_text_can_differ(state, &source, card);
        if !prints_passive(card) && !rewritten {
            continue;
        }
        let is_legend = legends.contains(&source.card_id);
        // R190.6.d — an uncontrolled battlefield has no "you", so its passives
        // that name a side are ignored. `allUnits` is the one scope that names
        // none, which is why Black Flame Altar works on a battlefield nobody
        // holds and an anthem over "your units" would not.
        let unheld = state.battlefields.get(source.card_id.as_str()).is_some_and(|b| b.controller.is_none());
        out.push(PassiveSource { on_board, source: source.into_owned(), card: card.clone(), is_legend, unheld, rewritten });
    }
    out
}

/// TypeScript: `engine/src/layers.ts:1077` (`passivesFor`).
pub(crate) fn passives_for(state: &GameState, subject: &PermanentState, seen: &Seen) -> Vec<PendingModification> {
    let mut found: Vec<PendingModification> = Vec::new();

    // Shurelya's Requiem — "Your units **here** have [Ganking]": an Equipment's
    // appended text speaks for its unit (R434.1.c), so its passives over other
    // units are sourced from the unit, wherever it stands.
    for gear in state.permanents.values() {
        let Some(attached_to) = &gear.attached_to else { continue };
        let Some(host) = state.permanents.get(attached_to.as_str()) else { continue };
        for ability in attachment_abilities(state, &gear.card_id) {
            let Ability::Passive { scope, condition, unless, modification, .. } = ability else { continue };
            if scope_is_self(scope) {
                continue;
            }
            if !in_scope(state, ability, host, subject, seen) {
                continue;
            }
            found.push(pending_from(modification, condition, unless, reducer_of(state, modification, host).by));
        }
    }

    for PassiveSource { source, card, is_legend, unheld, rewritten, .. } in passive_sources(state).iter() {
        let (is_legend, unheld, rewritten) = (*is_legend, *unheld, *rewritten);
        // The subject reads its own text as printed (below), so without a printed
        // passive it adds nothing to itself.
        if source.card_id == subject.card_id && !prints_passive(card) {
            continue;
        }

        // A source that has become a copy of something grants the *copied* rules
        // text, so its abilities have to be read through the layers too — but only
        // *that* source does. Reading every permanent's text through the pipeline
        // made this mutually recursive across the whole board, which is a walk
        // over every ordering of it: fine at four permanents, and it hung the
        // process outright at nine.
        let abilities: Shared<Vec<Ability>> = if is_legend || source.card_id == subject.card_id || !rewritten {
            card.abilities.clone()
        } else {
            let bounded = one_level(state, seen, &source.card_id);
            characteristics_of(state, &source.card_id, Some(&bounded)).abilities
        };

        for ability in abilities.iter() {
            let Ability::Passive { scope, condition, unless, modification, .. } = ability else { continue };
            if unheld && !matches!(scope, PassiveScope::AllUnits { .. }) {
                continue;
            }
            // R107.4.b — the Legend Zone is not a location, so a Legend has no
            // "here" for an anthem to be confined to.
            if is_legend && !scope_is_self(scope) && scope_here(scope) == Some(true) {
                continue;
            }
            if !in_scope(state, ability, source, subject, seen) {
                continue;
            }
            // R190.6.d — an uncontrolled battlefield has no "you" to be reducing.
            let by = if unheld { None } else { reducer_of(state, modification, source).by };
            found.push(pending_from(modification, condition, unless, by));
        }
    }

    found
}

/// A marker in `seen` (no card has this id): while it is there, "with less Might
/// than me" scopes are left out. Vilemaw and Alpha Wildclaw compare the subject's
/// Might as it stands, buffs included (R143.2.a.1 (2026-10-09): "Might" is
/// Effective Might), and the subject's Might is what this very pipeline computes.
/// Reading the subject inside its own guard (`seen` holds it) gave its printed
/// Might instead: a 6 Might unit with +6 this turn counted as 6 against Vilemaw's
/// 8 and dealt no combat damage (playtest against run 4, 2026-11-16). Read with
/// the marker, it gets every modification but those comparisons, which change no
/// Might, and the recursion ends there.
///
/// TypeScript: `engine/src/layers.ts` (`COMPARING_MIGHT`).
const COMPARING_MIGHT: &str = "\u{0}comparing-might";

/// `subject_id`'s Might for a "less Might than me" comparison: see `COMPARING_MIGHT`.
///
/// TypeScript: `engine/src/layers.ts` (`mightToCompare`).
fn might_to_compare(state: &GameState, subject_id: &str, seen: &Seen) -> i64 {
    let mut read = seen.clone();
    read.shift_remove(subject_id);
    read.insert(COMPARING_MIGHT.into());
    characteristics_of(state, subject_id, Some(&read)).might
}

/// Takes the passive as an `Ability` (its `passive` variant) rather than the
/// generated `PassiveAbility` (see port/PORT-LOG.md, layers). Anything that is
/// not a passive is in no scope.
///
/// TypeScript: `engine/src/layers.ts:1148` (`inScope`).
pub(crate) fn in_scope(state: &GameState, ability: &Ability, source: &PermanentState, subject: &PermanentState, seen: &Seen) -> bool {
    let Ability::Passive { scope, source_at, source_empowered, .. } = ability else { return false };
    if source_at.is_some() && !matches!(source.location, Location::Battlefield { .. }) {
        return false;
    }
    // Rage Amplifier — "If I'm [Empowered], they have +2 [M] instead": a
    // condition on the source, which `PassiveCondition` (asked of each subject)
    // cannot say. R441.1.a — the status is binary.
    if source_empowered.is_some() && source.empowered.is_none() {
        return false;
    }
    if let PassiveScope::FriendlyUnits { name: Some(name), .. } = scope {
        if state.cards.get(subject.card_id.as_str()).map(|c| &c.name) != Some(name) {
            return false;
        }
    }
    // R133.8 — every unit scope may be narrowed to a tag, and `seen` keeps the
    // read safe inside the recursion the copy layer runs.
    if let Some(tag) = scope_tag(scope) {
        if !characteristics_of(state, &subject.card_id, Some(seen)).tags.contains(tag)
            // Experimental Hexplate's "I am a Mech" comes from an attachment, which
            // the `seen` guard above reads past (it hands back printed tags).
            && !attached_tags(state, &subject.card_id).contains(tag)
        {
            return false;
        }
    }
    // Black Flame Altar — "Units here **with [Temporary]**". Read through the
    // pipeline, so a unit given the keyword qualifies as surely as one printing
    // it; `seen` guards the recursion the copy layer can open.
    if let PassiveScope::AllUnits { keyword: Some(keyword), .. } = scope {
        if !characteristics_of(state, &subject.card_id, Some(seen)).keywords.contains(keyword) {
            return false;
        }
    }

    // A battlefield or a Legend is not a permanent, so `controllerOf` cannot
    // place it and would fall back to p1; the stand-in carries its controller.
    let source_controller = if !state.permanents.contains_key(source.card_id.as_str()) {
        source.controller
    } else {
        controller_of(state, &source.card_id)
    };

    match scope {
        PassiveScope::SelfRef {} => source.card_id == subject.card_id,

        PassiveScope::EnemyUnits { here, weaker_than_source, .. } => {
            if source_controller == controller_of(state, &subject.card_id) {
                return false;
            }
            if !is_unit(state, &subject.card_id) {
                return false;
            }
            if *here == Some(true) && !same_location(&source.location, &subject.location) {
                return false;
            }
            if weaker_than_source.is_some() {
                // Vilemaw asks about Might as it stands, not as printed: both sides
                // through the pipeline (`might_to_compare`).
                if seen.contains(COMPARING_MIGHT) {
                    return false;
                }
                let mine = characteristics_of(state, &source.card_id, Some(seen)).might;
                if might_to_compare(state, &subject.card_id, seen) >= mine {
                    return false;
                }
            }
            true
        }

        PassiveScope::AllUnits { here, champion, .. } => {
            if !is_unit(state, &subject.card_id) {
                return false;
            }
            // R133.7 — Champion is a supertype, printed (nothing grants it).
            if champion.is_some()
                && !state
                    .cards
                    .get(subject.card_id.as_str())
                    .and_then(|c| c.supertypes.as_ref())
                    .is_some_and(|s| s.contains(&Supertype::Champion))
            {
                return false;
            }
            if *here == Some(true) {
                return same_location(&source.location, &subject.location);
            }
            true
        }

        PassiveScope::OtherFriendlyUnits { .. } | PassiveScope::FriendlyUnits { .. } => {
            // The only difference between the two: "*other* friendly units" excludes
            // the source, "your Mechs" does not.
            if matches!(scope, PassiveScope::OtherFriendlyUnits { .. }) && source.card_id == subject.card_id {
                return false;
            }
            if source_controller != controller_of(state, &subject.card_id) {
                return false;
            }
            if !is_unit(state, &subject.card_id) {
                return false;
            }
            if let PassiveScope::FriendlyUnits { token, weaker_than_source, .. } = scope {
                if token.is_some() && state.cards.get(subject.card_id.as_str()).and_then(|c| c.is_token).is_none() {
                    return false;
                }
                if weaker_than_source.is_some() {
                    if source.card_id == subject.card_id {
                        return false;
                    }
                    // Alpha Wildclaw — "Your units here with less Might than me", as
                    // Vilemaw: Might as it stands (`might_to_compare`).
                    if seen.contains(COMPARING_MIGHT) {
                        return false;
                    }
                    let mine = characteristics_of(state, &source.card_id, Some(seen)).might;
                    if might_to_compare(state, &subject.card_id, seen) >= mine {
                        return false;
                    }
                }
            }
            // "here" restricts the anthem to the source's own location.
            if scope_here(scope) == Some(true) {
                return same_location(&source.location, &subject.location);
            }
            true
        }

        // Watchful Curator — "Your gear": the printed type, as the unit scopes
        // read it. An Equipment attached to a unit is still a gear its controller
        // controls (R718), so it is reached where it sits.
        PassiveScope::FriendlyGear { here, .. } => {
            if source_controller != controller_of(state, &subject.card_id) {
                return false;
            }
            if !crate::state::card_is_type(state.cards.get(subject.card_id.as_str()), CardType::Gear) {
                return false;
            }
            if *here == Some(true) {
                return same_location(&source.location, &subject.location);
            }
            true
        }
    }
}

/// When a passive applies. `mighty` is R708 (Might 5+) and is deliberately
/// evaluated against the *current* pass, not printed Might — that is the
/// dependency R476.2's recursion exists to resolve.
///
/// TypeScript: `engine/src/layers.ts:1280` (`holds`).
pub(crate) fn holds(state: &GameState, condition: Option<&PassiveCondition>, subject: &PermanentState, might: i64) -> bool {
    let Some(condition) = condition else { return true };
    let others_here = |mine: PlayerId| -> usize {
        state
            .permanents
            .values()
            .filter(|p| {
                p.card_id != subject.card_id
                    && is_unit(state, &p.card_id)
                    && same_location(&p.location, &subject.location)
                    && controller_of(state, &p.card_id) == mine
            })
            .count()
    };

    match condition {
        // R441.1.a — "Empowered is a binary state."
        PassiveCondition::Empowered {} => subject.empowered.is_some(),
        PassiveCondition::RunesAtLeast { amount } => {
            note_rune_count_read();
            seat_of(state, &controller_of(state, &subject.card_id)).runes.len() as i64 >= *amount
        }
        PassiveCondition::PowerSpentAtLeast { amount } => {
            // R477.1.a — "you" is whoever controls her now (Sivir, Mercenary).
            state.players.get(pid_str(controller_of(state, &subject.card_id))).and_then(|p| p.power_spent_this_turn).unwrap_or(0) >= *amount
        }
        PassiveCondition::SpellEnergySpentAtLeast { amount } => {
            state
                .players
                .get(pid_str(controller_of(state, &subject.card_id)))
                .and_then(|p| p.spell_energy_peak_this_turn)
                .unwrap_or(0)
                >= *amount
        }
        PassiveCondition::MovedAtLeast { amount } => subject.moves_this_turn.unwrap_or(0) >= *amount,
        PassiveCondition::OthersHereExactly { count } => {
            if !matches!(subject.location, Location::Battlefield { .. }) {
                return false;
            }
            let mine = controller_of(state, &subject.card_id);
            others_here(mine) as i64 == *count
        }
        PassiveCondition::OthersHereAtLeast { count } => {
            let mine = controller_of(state, &subject.card_id);
            others_here(mine) as i64 >= *count
        }
        // R824.1.c.1 — read against whoever controls it *now*.
        PassiveCondition::XpAtLeast { amount } => seat_of(state, &controller_of(state, &subject.card_id)).xp >= *amount,
        // R807.1.d.1 / R814.1.d.1 — tied to the designation, not to being in combat.
        PassiveCondition::Attacking {} => subject.designation == Some(Designation::Attacker),
        PassiveCondition::Defending {} => subject.designation == Some(Designation::Defender),
        PassiveCondition::InCombat {} => subject.designation.is_some(),
        PassiveCondition::AttackingWithAnother {} => {
            if subject.designation != Some(Designation::Attacker) {
                return false;
            }
            let side = controller_of(state, &subject.card_id);
            state.permanents.values().any(|other| {
                other.card_id != subject.card_id
                    && other.designation == Some(Designation::Attacker)
                    && is_unit(state, &other.card_id)
                    && same_location(&other.location, &subject.location)
                    && controller_of(state, &other.card_id) == side
            })
        }
        PassiveCondition::InCombatAlone {} | PassiveCondition::DefendingAlone {} => {
            let out = if matches!(condition, PassiveCondition::DefendingAlone {}) {
                subject.designation != Some(Designation::Defender)
            } else {
                subject.designation.is_none()
            };
            if out {
                return false;
            }
            let mine = controller_of(state, &subject.card_id);
            !state.permanents.values().any(|other| {
                other.card_id != subject.card_id
                    && is_unit(state, &other.card_id)
                    && same_location(&other.location, &subject.location)
                    && controller_of(state, &other.card_id) == mine
            })
        }
        // R708 — Mighty is Might 5 or greater, read from the current pass.
        PassiveCondition::Mighty {} => might >= 5,
        // R426 — a buff is a status on the permanent.
        PassiveCondition::Buffed {} => subject.buffed.is_some(),
        PassiveCondition::GainedXPThisTurn {} => {
            let key = format!("xpGained:{}", pid_str(controller_of(state, &subject.card_id)));
            state.triggered_this_turn.get(key.as_str()).copied().unwrap_or(0) > 0
        }
        PassiveCondition::Stunned {} => subject.stunned.is_some(),
        // Raging Soul — "If you've discarded a card this turn" (tallied in tasks.ts).
        PassiveCondition::DiscardedThisTurn {} => {
            let key = format!("discarded:{}", pid_str(controller_of(state, &subject.card_id)));
            state.triggered_this_turn.get(key.as_str()).copied().unwrap_or(0) > 0
        }
        PassiveCondition::EmpoweredAtLeast { count } => {
            (if subject.empowered.is_some() { subject.empower_count.unwrap_or(1) } else { 0 }) >= *count
        }
        PassiveCondition::StunnedEnemyHere {} => {
            if !matches!(subject.location, Location::Battlefield { .. }) {
                return false;
            }
            let mine = controller_of(state, &subject.card_id);
            state.permanents.values().any(|p| {
                p.stunned.is_some()
                    && is_unit(state, &p.card_id)
                    && same_location(&p.location, &subject.location)
                    && controller_of(state, &p.card_id) != mine
            })
        }
        PassiveCondition::FriendlyHere { card_types, at_least, with_keyword, at_battlefield } => {
            if at_battlefield.is_some() && !matches!(subject.location, Location::Battlefield { .. }) {
                return false;
            }
            let mine = controller_of(state, &subject.card_id);
            let mut found = 0i64;
            for p in state.permanents.values() {
                if p.card_id == subject.card_id {
                    continue;
                }
                let Some(card) = state.cards.get(p.card_id.as_str()) else { continue };
                if !card_types.iter().any(|t| crate::state::card_is_type(Some(card), *t)) {
                    continue;
                }
                if !same_location(&p.location, &subject.location) {
                    continue;
                }
                if controller_of(state, &p.card_id) != mine {
                    continue;
                }
                if let Some(keyword) = with_keyword {
                    if !card.keywords.contains(keyword) {
                        continue;
                    }
                }
                found += 1;
            }
            found >= *at_least
        }
    }
}

/// How many permanents match, for the "for each" Might modifications.
///
/// Read through the pipeline on the counted objects too — Petal Pixie counts
/// units *with [Temporary]*, and a unit given [Temporary] by Shadow's Call
/// counts as surely as one that printed it. `seen` is what keeps that safe
/// inside the copy layer's recursion.
///
/// TypeScript: `engine/src/layers.ts:1422` (`countMatching`).
pub(crate) fn count_matching(state: &GameState, subject: &PermanentState, count: &ModificationGrantKeywordPer, seen: &Seen) -> i64 {
    let mine = controller_of(state, &subject.card_id);
    // Draven, Showboat — "My Might is increased by your points": the counting
    // permanent's controller's score (R194), not a board count.
    if count.points.is_some() {
        return seat_of(state, &mine).points;
    }
    // Dr. Mundo, Expert — the controller's trash, every card in it.
    if count.trash_cards.is_some() {
        return seat_of(state, &mine).trash.len() as i64;
    }

    state
        .permanents
        .values()
        .filter(|permanent| {
            if count.exclude_self.is_some() && permanent.card_id == subject.card_id {
                return false;
            }
            if count.here.is_some() && !same_location(&subject.location, &permanent.location) {
                return false;
            }
            let its = controller_of(state, &permanent.card_id);
            if count.controller == Some(ConditionAloneThereUnits::Friendly) && its != mine {
                return false;
            }
            if count.controller == Some(ConditionAloneThereUnits::Enemy) && its == mine {
                return false;
            }
            if count.buffed.is_some() && permanent.buffed.is_none() {
                return false;
            }
            // "For each (other) unit": a count naming no other card type counts units,
            // a unit gear (Lady of Clockwork, R152.2) included and an enemy [Deploy]
            // gear or an Equipment standing there excluded (Ancient Warmonger's "the
            // number of enemy units here").
            match count.card_type {
                None | Some(CardType::Unit) => {
                    if !is_unit(state, &permanent.card_id) {
                        return false;
                    }
                }
                Some(card_type) => {
                    if state.cards.get(permanent.card_id.as_str()).map(|c| c.r#type) != Some(card_type) {
                        return false;
                    }
                }
            }
            if count.exhausted.is_some() && !permanent.exhausted {
                return false;
            }
            if count.token_unit.is_some()
                && (state.cards.get(permanent.card_id.as_str()).and_then(|c| c.is_token).is_none()
                    || !is_unit(state, &permanent.card_id))
            {
                return false;
            }
            if count.same_name.is_some() {
                let Some(theirs) = state.cards.get(permanent.card_id.as_str()) else { return false };
                if theirs.r#type != CardType::Unit {
                    return false;
                }
                if Some(&theirs.name) != state.cards.get(subject.card_id.as_str()).map(|c| &c.name) {
                    return false;
                }
            }
            if let Some(keyword) = count.keyword {
                // The counted object's *own* characteristics, guarded against a cycle:
                // counting a unit whose Might depends on this count would not terminate.
                let theirs: Vec<Keyword> = if seen.contains(permanent.card_id.as_str()) {
                    state.cards.get(permanent.card_id.as_str()).map(|c| c.keywords.clone()).unwrap_or_default()
                } else {
                    characteristics_of(state, &permanent.card_id, Some(seen)).keywords
                };
                if !theirs.contains(&keyword) {
                    return false;
                }
            }
            true
        })
        .count() as i64
}

/// R477.3.e — increases are applied before decreases.
///
/// Within the increases, fixed amounts go before `increaseMightTo`, which is
/// R478/479's dependency made concrete: "increased to 5" alongside a "+2" yields
/// a different number depending on which lands first, and R479 says the effect
/// whose evaluation is altered by the sequence is the one that depends — so it
/// applies last. General dependency detection (R478.1.a/b, effects that alter
/// whether another effect exists or how many objects it reaches) is not
/// modelled; nothing in the vocabulary can do that yet.
///
/// TypeScript: `engine/src/layers.ts:1487` (`runArithmetic`).
pub(crate) fn run_arithmetic(base: i64, steps: &[ArithmeticStep]) -> i64 {
    let mut value = base;
    for step in steps {
        if let ArithmeticStep::AddMight { amount, .. } = step {
            if *amount > 0 {
                value += *amount;
            }
        }
    }
    for step in steps {
        if let ArithmeticStep::IncreaseMightTo { target, .. } = step {
            value = value.max(*target);
        }
    }
    for step in steps {
        if let ArithmeticStep::AddMight { amount, floor, .. } = step {
            if *amount < 0 {
                value = match floor {
                    None => value + amount,
                    Some(floor) => value.min(*floor).max(value + amount),
                };
            }
        }
    }
    value
}

/// Who currently controls a permanent (R477.1.a). Deliberately not the full
/// pipeline: control is read while *computing* characteristics — the layer
/// pipeline asks who controls a source to decide whether its anthem is friendly
/// — so this reads only stored trait-layer effects and cannot recur.
///
/// A consequence is that a *passive* granting control is not supported; every
/// control-changing card in the pool works through a resolved effect instead.
///
/// TypeScript: `engine/src/layers.ts:1519` (`controllerOf`).
pub fn controller_of(state: &GameState, card_id: &str) -> PlayerId {
    let mut controller: Option<PlayerId> = state.permanents.get(card_id).map(|p| p.controller);

    for modifier in &state.modifiers {
        let Modification::SetController { player, .. } = &modifier.modification else { continue };
        if modifier.target_id != card_id {
            continue;
        }
        // Akshan's "until I leave the board": over the moment its card is gone.
        if let Some(until_leaves) = &modifier.until_leaves {
            if !state.permanents.contains_key(until_leaves.as_str()) {
                continue;
            }
        }
        controller = Some(*player);
    }

    controller.unwrap_or(PlayerId::P1)
}

/// `controllerOf` as it will be once `gone` have left the board, for a card
/// whose place has to be settled in the same step as they leave (R719.5). A gear
/// Akshan took is its old controller's the moment he dies, with the gear itself
/// still to be moved.
///
/// TypeScript: `engine/src/layers.ts` (`controllerOnceGone`).
pub fn controller_once_gone(state: &GameState, card_id: &str, gone: &[Str]) -> PlayerId {
    let mut controller: Option<PlayerId> = state.permanents.get(card_id).map(|p| p.controller);

    for modifier in &state.modifiers {
        if modifier.target_id != card_id {
            continue;
        }
        let Modification::SetController { player, .. } = &modifier.modification else { continue };
        if let Some(until_leaves) = &modifier.until_leaves {
            if !state.permanents.contains_key(until_leaves.as_str()) || gone.contains(until_leaves) {
                continue;
            }
        }
        controller = Some(*player);
    }

    controller.unwrap_or(PlayerId::P1)
}

/// Whether some game action is forbidden for `cardId` right now.
///
/// The single reader for every "can't" in the pool. It goes through
/// `characteristicsOf` rather than scanning `state.modifiers`, which is what
/// lets a *passive* restrict an action — Minotaur Reckoner's "Units can't move
/// to base" is a passive over every unit, and the old flat scan could not see
/// it. A durational restriction (Vex's "this turn") is a stored modifier and
/// reaches the same pipeline, so both shapes answer here.
///
/// TypeScript: `engine/src/layers.ts:1544` (`restricted`).
pub fn restricted(state: &GameState, card_id: &str, what: &RestrictedAction, context: Option<&RestrictedContext>) -> bool {
    let empty = RestrictedContext { actor: None, to: None, by_spell_or_ability: None, awaken: None };
    let context = context.unwrap_or(&empty);
    characteristics_of(state, card_id, None).restrictions.iter().any(|restriction| {
        if restriction.what != *what {
            return false;
        }
        // Firebrand Raider — "don't ready during the Awaken Phase" bites there only.
        if restriction.source == Some(RestrictionSource::Awaken) && context.awaken != Some(true) {
            return false;
        }
        // Unqualified restrictions bite whoever asks, including the controller.
        if restriction.by == Some(RestrictionBy::Enemy) {
            let Some(actor) = context.actor else { return false };
            if controller_of(state, card_id) == actor {
                return false;
            }
        }
        // A restriction naming a destination only bites on that destination. With
        // no destination in hand the question is "is it restricted at all", which
        // a narrower restriction does not answer yes to.
        if restriction.to.is_some() {
            match &context.to {
                None => return false,
                Some(to) => {
                    if !matches!(to, Location::Base { .. }) {
                        return false;
                    }
                }
            }
        }
        if restriction.source == Some(RestrictionSource::Effect) && context.by_spell_or_ability != Some(true) {
            return false;
        }
        true
    })
}

/// Vex, Apathetic — "They can't move it this turn." Determined Sentry — "I
/// can't move to base."
///
/// `by_effect_of` — Jagged Cutlass, "I can't be moved by **enemy spells and
/// abilities**": the controller of the spell or ability doing the moving.
/// Absent for a Standard Move, which no spell or ability makes.
///
/// TypeScript: `engine/src/layers.ts:1591` (`movementRestricted`).
pub fn movement_restricted(state: &GameState, card_id: &str, destination: Option<&Location>, by_effect_of: Option<&PlayerId>) -> bool {
    let context = RestrictedContext {
        actor: by_effect_of.copied(),
        to: destination.cloned(),
        by_spell_or_ability: by_effect_of.map(|_| true),
        awaken: None,
    };
    restricted(state, card_id, &RestrictedAction::Move, Some(&context))
}

/// Whether `chooser` may choose `cardId` at all (R355.5). Read through the
/// layers, so a printed "I can't be chosen by enemy spells and abilities", a
/// granted one, and one gated on "unless I'm in combat" are the same question.
///
/// TypeScript: `engine/src/layers.ts:1613` (`targetingRestricted`).
pub fn targeting_restricted(state: &GameState, card_id: &str, chooser: &PlayerId) -> bool {
    let context = RestrictedContext { actor: Some(*chooser), to: None, by_spell_or_ability: None, awaken: None };
    restricted(state, card_id, &RestrictedAction::BeChosen, Some(&context))
}

/// Experimental Hexplate — tags an attached card's effect text gives its unit
/// ("I am a Mech"), read straight off the attachments. A tag scope asks about
/// its subject from inside the pipeline, where the `seen` guard returns
/// printed values; this is the part of the answer that guard hides.
///
/// TypeScript: `engine/src/layers.ts:1627` (`attachedTags`).
pub(crate) fn attached_tags(state: &GameState, card_id: &str) -> Vec<Str> {
    let mut out: Vec<Str> = Vec::new();
    // A stored "gains the tag" modifier is the same answer by another route.
    for modifier in &state.modifiers {
        if modifier.target_id == card_id {
            if let Modification::AddTag { tag, .. } = &modifier.modification {
                out.push(tag.clone());
            }
        }
    }
    for attached in state.permanents.values() {
        if attached.attached_to.as_deref() != Some(card_id) {
            continue;
        }
        for ability in attachment_abilities(state, &attached.card_id) {
            if let Ability::Passive { scope: PassiveScope::SelfRef {}, modification, .. } = ability {
                if let Modification::AddTag { tag, .. } = &**modification {
                    out.push(tag.clone());
                }
            }
        }
    }
    out
}

/// `attachmentsTo` without the copies.
fn attachments_iter<'a>(state: &'a GameState, card_id: &'a str) -> impl Iterator<Item = &'a PermanentState> + 'a {
    state.permanents.values().filter(move |permanent| permanent.attached_to.as_deref() == Some(card_id))
}

/// R719 — every card Attached to `cardId`, which is its Top-Most Card.
///
/// TypeScript: `engine/src/layers.ts:1645` (`attachmentsTo`).
pub fn attachments_to(state: &GameState, card_id: &str) -> Vec<PermanentState> {
    attachments_iter(state, card_id).cloned().collect()
}

/// R317.2.c / R466.7.c — drop every modifier whose lifetime has ended.
///
/// TypeScript: `engine/src/layers.ts:1655` (`expireModifiers`).
pub fn expire_modifiers(state: &GameState, duration: &Duration) -> GameState {
    let modifiers: Vec<Modifier> = state.modifiers.iter().filter(|modifier| modifier.duration != *duration).cloned().collect();
    // R369's damage replacements carry the same lifetimes, so they end here too
    // — Lotus Trap's doubling and Unyielding Spirit's prevention are both
    // "this turn".
    let replacements: Vec<DamageReplacement> =
        state.damage_replacements.iter().filter(|entry| entry.duration != *duration).cloned().collect();
    if modifiers.len() == state.modifiers.len() && replacements.len() == state.damage_replacements.len() {
        return state.clone();
    }
    let mut next = state.clone();
    next.modifiers = modifiers.into();
    next.damage_replacements = replacements.into();
    next
}

/// The cost-valued keywords a card prints. Authored as ability entries rather
/// than as a card field, because each carries a whole `Cost` and a card may
/// print several of the same one.
///
/// TypeScript: `engine/src/layers.ts:1693` (`printedCostKeywords`).
pub(crate) fn printed_cost_keywords(card: Option<&CardInstance>) -> Vec<CostKeyword> {
    let mut out: Vec<CostKeyword> = Vec::new();
    let Some(card) = card else { return out };
    for ability in &card.abilities {
        match ability {
            Ability::Repeat { costs } => {
                out.push(CostKeyword { keyword: ModificationGrantCostKeywordKeyword::Repeat, costs: costs.clone(), up_to: None })
            }
            Ability::Flow { costs } => {
                out.push(CostKeyword { keyword: ModificationGrantCostKeywordKeyword::Flow, costs: costs.clone(), up_to: None })
            }
            Ability::Empower { costs, up_to } => out.push(CostKeyword {
                keyword: ModificationGrantCostKeywordKeyword::Empower,
                costs: costs.clone(),
                up_to: *up_to,
            }),
            _ => {}
        }
    }
    out
}

/// `printOf`, borrowing the card.
fn print_of_ref<'a>(state: &'a GameState, card_id: &str, seen: Option<&Seen>) -> Option<&'a CardInstance> {
    state.cards.get(copy_root_of(state, card_id, seen).as_str()).map(|c| &**c)
}

/// R477.1.b.1.b — the print a copy of `cardId` takes its printed keywords from:
/// the card itself, or, where it is a copy in its turn, the print behind that.
///
/// TypeScript: `engine/src/layers.ts:1715` (`printOf`).
#[allow(dead_code)] // ported for parity; no Rust caller yet
pub(crate) fn print_of(state: &GameState, card_id: &str, seen: Option<&Seen>) -> Option<CardInstance> {
    print_of_ref(state, card_id, seen).cloned()
}

/// R477.1.b.1.b — "When a Game Object becomes a copy of something, its
/// copyable traits are updated to the new traits it has received", and a later
/// copy of *it* "copies all of the copyable traits of the original Reflection
/// token - which are currently those of Honest Broker which it is a copy of".
/// Copyable traits are printed traits unless a copy effect replaced them, so
/// what a copy of `cardId` receives is the print at the end of `cardId`'s own
/// copy chain. This names that card.
///
/// A copy effect records this id, taken as the effect is applied, instead of
/// the object it was pointed at. It used to record the object, and read the
/// traits back through it each time: a Reflection made as a copy of another
/// Reflection (itself a copy of Master Yi) fell back to a bare 0 [M]
/// Reflection the moment the first one died, because R711 reads a card that
/// is off the board as printed and the middle of the chain was a token.
///
/// TypeScript: `engine/src/layers.ts:1739` (`copyRootOf`).
pub fn copy_root_of(state: &GameState, card_id: &str, seen: Option<&Seen>) -> Str {
    // R711 — off the board a card is its own print; `seen` stops a copy cycle.
    if !state.permanents.contains_key(card_id) || seen.is_some_and(|s| s.contains(card_id)) {
        return card_id.into();
    }
    let stored = state
        .modifiers
        .iter()
        .find(|modifier| modifier.target_id == card_id && matches!(modifier.modification, Modification::CopyOf { .. }));
    let linked = state.permanents.values().find(|other| {
        other.attached_to.as_deref() == Some(card_id)
            && other.linked_copy.as_ref().is_some_and(|l| l.host == card_id)
            && state
                .cards
                .get(other.card_id.as_str())
                .and_then(|c| c.attachment.as_ref())
                .is_some_and(|a| a.copies_linked_unit.is_some())
    });
    let next: Option<&Str> = match stored.map(|s| &s.modification) {
        Some(Modification::CopyOf { source_id, .. }) => Some(source_id),
        _ => linked.and_then(|l| l.linked_copy.as_ref()).map(|l| &l.of),
    };
    match next {
        None => card_id.into(),
        Some(next) => {
            let mut nested: Seen = seen.cloned().unwrap_or_default();
            nested.insert(card_id.into());
            copy_root_of(state, next, Some(&nested))
        }
    }
}

/// R802 — one instance of each printed keyword to start with.
///
/// TypeScript: `engine/src/layers.ts:1763` (`printedCounts`).
pub(crate) fn printed_counts(keywords: &[Keyword]) -> IndexMap<Str, i64> {
    let mut counts: IndexMap<Str, i64> = IndexMap::default();
    for keyword in keywords {
        *counts.entry(kw_str(*keyword).into()).or_insert(0) += 1;
    }
    counts
}

/// R819.1.b — "Cards with Quick-Draw have Reaction inherently." Derived rather
/// than printed, and applied to the printed list as well as the layered one:
/// the keyword does its work while the card is still in hand, where R711 leaves
/// nothing but printed values to read.
///
/// TypeScript: `engine/src/layers.ts:1771` (`withDerivedKeywords`).
pub(crate) fn with_derived_keywords(keywords: &[Keyword]) -> Vec<Keyword> {
    let mut out = keywords.to_vec();
    if keywords.contains(&Keyword::QuickDraw) && !keywords.contains(&Keyword::Reaction) {
        out.push(Keyword::Reaction);
    }
    out
}

// `sharedMemo` (engine/src/layers.ts:1821) is not ported: the memo is dropped
// in Rust (port/DETERMINISM.md section 2), so there is nothing to share.

/// The cache key for a `seen` set. Kept for parity; nothing reads it now that
/// the memo is gone.
///
/// TypeScript: `engine/src/layers.ts:1850` (`seenKeyOf`).
#[allow(dead_code)] // ported for parity; no Rust caller yet
pub(crate) fn seen_key_of(seen: &Seen) -> Str {
    if seen.is_empty() {
        return Str::new();
    }
    let mut ids: Vec<&Str> = seen.iter().collect();
    ids.sort();
    ids.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(",").into()
}

/// The current characteristics of a permanent, with every applicable layer
/// effect applied. For anything not on the board, R711 says printed values
/// stand — a unit in the trash is Mighty on its printed Might alone.
///
/// TypeScript: `engine/src/layers.ts:1860` (`characteristicsOf`).
pub fn characteristics_of(state: &GameState, card_id: &str, seen: Option<&Seen>) -> Characteristics {
    // Inside a copy cycle the answer depends on `seen` (R711 hands back printed
    // values), and those frames are rare: compute them directly.
    if let Some(seen) = seen.filter(|seen| !seen.is_empty()) {
        return compute_characteristics(state, card_id, seen);
    }
    (*chars(state, card_id)).clone()
}

/// `characteristicsOf` with no `seen`, shared rather than copied: most readers
/// want one field, and copying every ability to read a Might was a large part
/// of a legal-move list (plan A7).
pub(crate) fn chars(state: &GameState, card_id: &str) -> std::rc::Rc<Characteristics> {
    let found = MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let at = memo.find(state)?;
        memo.entries[at].values.get(card_id).cloned()
    });
    if let Some(found) = found {
        return found;
    }
    let reads = RUNE_COUNT_READS.with(std::cell::Cell::get);
    let computed = std::rc::Rc::new(compute_characteristics(state, card_id, &Seen::default()));
    MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let at = memo.storing(state, reads);
        memo.entries[at].values.insert(card_id.into(), computed.clone());
    });
    computed
}

thread_local! {
    /// How many times a seat's rune count has been read (`note_rune_count_read`).
    static RUNE_COUNT_READS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// Says that what is being worked out depends on how many runes a seat has. Only
/// a few conditions read that, and a recycled rune changes it, so a memo entry
/// leaves it out of its key until something read through the entry has asked.
pub(crate) fn note_rune_count_read() {
    RUNE_COUNT_READS.with(|reads| reads.set(reads.get() + 1));
}

/// The entries, and the one the last read landed on, which is usually the next's.
struct Memo {
    entries: Vec<MemoEntry>,
    hot: usize,
    tick: u64,
}

impl Memo {
    fn find(&mut self, state: &GameState) -> Option<usize> {
        self.tick += 1;
        let at = if self.entries.get(self.hot).is_some_and(|entry| entry.matches(state)) {
            self.hot
        } else {
            let at = self.entries.iter().rposition(|entry| entry.matches(state))?;
            self.hot = at;
            at
        };
        self.entries[at].used = self.tick;
        // Equal fields with new identities: the next read need not compare them.
        self.entries[at].refresh(state);
        Some(at)
    }

    /// The entry to keep something worked out on this state, given how many rune
    /// count reads there were before the work began. A read makes the entry the
    /// state matches ask about rune counts from now on. `find` has just made that
    /// entry take on this state's seats, so what it held before (which read no
    /// rune count) and what it gets now (which read this state's) both stand.
    fn storing(&mut self, state: &GameState, reads_before: u64) -> usize {
        let read = RUNE_COUNT_READS.with(std::cell::Cell::get) != reads_before;
        if read {
            if let Some(at) = self.find(state) {
                self.entries[at].rune_counts_read = true;
            }
        }
        let at = self.entry(state);
        if read {
            self.entries[at].rune_counts_read = true;
        }
        at
    }

    fn entry(&mut self, state: &GameState) -> usize {
        if let Some(at) = self.find(state) {
            return at;
        }
        let fresh = MemoEntry::of(state, self.tick);
        if self.entries.len() < MEMO_STATES {
            self.entries.push(fresh);
            self.hot = self.entries.len() - 1;
        } else {
            let oldest = (0..self.entries.len()).min_by_key(|at| self.entries[*at].used).expect("the memo is full");
            self.entries[oldest] = fresh;
            self.hot = oldest;
        }
        self.hot
    }
}

/// Whether a look at the Might of this board against these records already found
/// nothing: what it reads is all in the memo's key or in the records themselves.
pub(crate) fn looked_quiet(state: &GameState) -> bool {
    let Some(seen) = &state.might_seen else { return false };
    MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let Some(at) = memo.find(state) else { return false };
        match &memo.entries[at].quiet_for {
            Some((mights, reductions)) => {
                Shared::ptr_eq(mights, seen)
                    && match (reductions, &state.reductions_seen) {
                        (None, None) => true,
                        (Some(a), Some(b)) => Shared::ptr_eq(a, b),
                        _ => false,
                    }
            }
            None => false,
        }
    })
}

/// Notes that a look at this state found nothing new.
pub(crate) fn note_looked_quiet(state: &GameState) {
    let Some(seen) = &state.might_seen else { return };
    MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let at = memo.entry(state);
        memo.entries[at].quiet_for = Some((seen.clone(), state.reductions_seen.clone()));
    });
}

/// A value derived from this state's memo inputs: read from its slot, or made and kept.
pub(crate) fn memo_slot<T: Clone>(state: &GameState, slot: fn(&mut MemoEntry) -> &mut Option<T>, make: impl FnOnce() -> T) -> T {
    let found = MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let at = memo.find(state)?;
        slot(&mut memo.entries[at]).clone()
    });
    if let Some(found) = found {
        return found;
    }
    let reads = RUNE_COUNT_READS.with(std::cell::Cell::get);
    let made = make();
    MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let at = memo.storing(state, reads);
        *slot(&mut memo.entries[at]) = Some(made.clone());
    });
    made
}

/// How many distinct sets of inputs the memo keeps: `legal_actions` tries every
/// candidate from one state, so most reads land on a handful.
const MEMO_STATES: usize = 16;

thread_local! {
    static MEMO: std::cell::RefCell<Memo> = const { std::cell::RefCell::new(Memo { entries: Vec::new(), hot: 0, tick: 0 }) };
}

/// `sharedMemo` (`layers.ts:1821`): characteristics shared by every state with
/// the same inputs. Identity of the copy-on-write fields stands in for the
/// TypeScript's object identity, and each entry holds them, so an address
/// cannot be reused while the entry lives; where identity changes for nothing,
/// or often, the values are compared. The key is wider than TypeScript's
/// `INPUTS`: it has every field this code reads, so a hit is always the answer
/// computing afresh would give, the behaviour checked against the recordings.
/// The one thing left out is each seat's `runePool`: tapping a rune changes it,
/// and nothing here reads it.
pub(crate) struct MemoEntry {
    permanents: Shared<IndexMap<Str, PermanentState>>,
    cards: Shared<IndexMap<Str, Shared<CardInstance>>>,
    modifiers: Shared<Vec<Modifier>>,
    battlefields: Shared<IndexMap<Str, BattlefieldState>>,
    turn_order: Shared<Vec<PlayerId>>,
    players: Shared<IndexMap<Str, PlayerState>>,
    battlefield_order: Shared<Vec<Str>>,
    triggered_this_turn: Shared<IndexMap<Str, i64>>,
    damage_replacements: Shared<Vec<DamageReplacement>>,
    played_this_turn: Shared<IndexMap<Str, Vec<Str>>>,
    facedown: Shared<IndexMap<Str, FacedownCard>>,
    revealed: Shared<Vec<Str>>,
    turn: TurnState,
    showdown: Option<ShowdownState>,
    last_combat_excess: Option<GameStateLastCombatExcess>,
    facedown_extra: Option<IndexMap<Str, Vec<FacedownCard>>>,
    victory_score_bonus: Option<i64>,
    mode: ModeId,
    values: std::collections::HashMap<Str, std::rc::Rc<Characteristics>, FxBuild>,
    used: u64,
    rune_counts_read: bool,
    abilities: std::collections::HashMap<Str, Shared<Vec<Ability>>, FxBuild>,
    passive: Option<std::rc::Rc<Vec<PassiveSource>>>,
    /// The board sources printing a keyword aura or a timing aura (`costing.rs`).
    pub(crate) keyword_auras: Option<std::rc::Rc<Vec<BoardAuraSourcesResult>>>,
    pub(crate) timing_auras: Option<std::rc::Rc<Vec<BoardAuraSourcesResult>>>,
    /// The `mightSeen` and `reductionsSeen` a look at these inputs found nothing
    /// new against (`observeMight`).
    quiet_for: Option<(Shared<IndexMap<Str, i64>>, Option<Shared<IndexMap<Str, IndexMap<Str, i64>>>>)>,
    /// The board's sources with a triggered ability (`triggers.rs`).
    pub(crate) listeners: Option<std::rc::Rc<Vec<TriggerSource>>>,
    /// Sources printing a cost aura, and the uncontrolled battlefields (`costing.rs`).
    pub(crate) cost_auras: Option<std::rc::Rc<Vec<(Str, Option<PlayerId>)>>>,
}

/// Two seats alike in everything `compute_characteristics` can read. Every field
/// is named, so a new one has to be decided on here. Of `runes` and `runeDeck`
/// only how many are read, and only by a few conditions (`note_rune_count_read`).
fn same_seat(a: &PlayerState, b: &PlayerState, rune_counts_read: bool) -> bool {
    let PlayerState {
        id,
        main_deck,
        hand,
        trash,
        banished,
        rune_deck,
        runes,
        rune_pool: _,
        points,
        scored_this_turn,
        xp,
        power_spent_this_turn,
        drawn_this_turn,
        spell_energy_peak_this_turn,
        legend,
        legend_exhausted,
        legend_empowered,
        champion,
        chosen_champion,
        chosen_legends,
        added_legends,
    } = a;
    *id == b.id
        && (!rune_counts_read || (runes.len() == b.runes.len() && rune_deck.is_empty() == b.rune_deck.is_empty()))
        && *hand == b.hand
        && *trash == b.trash
        && *banished == b.banished
        && *main_deck == b.main_deck
        && *points == b.points
        && *scored_this_turn == b.scored_this_turn
        && *xp == b.xp
        && *power_spent_this_turn == b.power_spent_this_turn
        && *drawn_this_turn == b.drawn_this_turn
        && *spell_energy_peak_this_turn == b.spell_energy_peak_this_turn
        && *legend == b.legend
        && *legend_exhausted == b.legend_exhausted
        && *legend_empowered == b.legend_empowered
        && *champion == b.champion
        && *chosen_champion == b.chosen_champion
        && *chosen_legends == b.chosen_legends
        && *added_legends == b.added_legends
}

fn same_seats(a: &Shared<IndexMap<Str, PlayerState>>, b: &Shared<IndexMap<Str, PlayerState>>, rune_counts_read: bool) -> bool {
    Shared::ptr_eq(a, b) || (a.len() == b.len() && a.iter().zip(b.iter()).all(|((ka, va), (kb, vb))| ka == kb && same_seat(va, vb, rune_counts_read)))
}

impl MemoEntry {
    fn of(state: &GameState, used: u64) -> Self {
        MemoEntry {
            used,
            rune_counts_read: false,
            permanents: state.permanents.clone(),
            cards: state.cards.clone(),
            modifiers: state.modifiers.clone(),
            battlefields: state.battlefields.clone(),
            turn_order: state.turn_order.clone(),
            players: state.players.clone(),
            battlefield_order: state.battlefield_order.clone(),
            triggered_this_turn: state.triggered_this_turn.clone(),
            damage_replacements: state.damage_replacements.clone(),
            played_this_turn: state.played_this_turn.clone(),
            facedown: state.facedown.clone(),
            revealed: state.revealed.clone(),
            turn: state.turn.clone(),
            showdown: state.showdown.clone(),
            last_combat_excess: state.last_combat_excess.clone(),
            facedown_extra: state.facedown_extra.clone(),
            victory_score_bonus: state.victory_score_bonus,
            mode: state.mode,
            values: std::collections::HashMap::with_capacity_and_hasher(32, FxBuild::default()),
            abilities: std::collections::HashMap::with_capacity_and_hasher(32, FxBuild::default()),
            passive: None,
            keyword_auras: None,
            timing_auras: None,
            quiet_for: None,
            listeners: None,
            cost_auras: None,
        }
    }

    fn matches(&self, state: &GameState) -> bool {
        // `permanents` and `cards` first and by identity: most entries fail here.
        Shared::ptr_eq(&self.permanents, &state.permanents)
            && Shared::ptr_eq(&self.cards, &state.cards)
            && same_seats(&self.players, &state.players, self.rune_counts_read)
            && Shared::ptr_eq(&self.facedown, &state.facedown)
            // None of these is read in key order on this path, so `==` (which does
            // not see key order) tells apart everything the path can.
            && self.modifiers == state.modifiers
            && self.battlefields == state.battlefields
            && self.battlefield_order == state.battlefield_order
            && self.turn_order == state.turn_order
            && self.triggered_this_turn == state.triggered_this_turn
            && self.damage_replacements == state.damage_replacements
            && self.played_this_turn == state.played_this_turn
            && self.revealed == state.revealed
            && self.turn == state.turn
            && self.showdown == state.showdown
            && self.last_combat_excess == state.last_combat_excess
            && self.facedown_extra == state.facedown_extra
            && self.victory_score_bonus == state.victory_score_bonus
            && self.mode == state.mode
    }

    /// Takes on the identities of a state just found to match.
    fn refresh(&mut self, state: &GameState) {
        fn take<T>(mine: &mut Shared<T>, theirs: &Shared<T>) {
            if !Shared::ptr_eq(mine, theirs) {
                *mine = theirs.clone();
            }
        }
        take(&mut self.players, &state.players);
        take(&mut self.modifiers, &state.modifiers);
        take(&mut self.battlefields, &state.battlefields);
        take(&mut self.battlefield_order, &state.battlefield_order);
        take(&mut self.turn_order, &state.turn_order);
        take(&mut self.triggered_this_turn, &state.triggered_this_turn);
        take(&mut self.damage_replacements, &state.damage_replacements);
        take(&mut self.played_this_turn, &state.played_this_turn);
        take(&mut self.revealed, &state.revealed);
    }
}

/// R477.1.b.1.a's copyable traits, which a copy effect replaces wholesale.
struct Copyable {
    name: Str,
    r#type: CardType,
    cost: Cost,
    domain: Option<Domain>,
    tags: Vec<Str>,
    abilities: Shared<Vec<Ability>>,
}

/// TypeScript: `engine/src/layers.ts:1883` (`computeCharacteristics`).
pub(crate) fn compute_characteristics(state: &GameState, card_id: &str, seen: &Seen) -> Characteristics {
    let card = state.cards.get(card_id);
    let printed_might = card.and_then(|c| c.might).unwrap_or(0);
    let printed_keywords: Vec<Keyword> = card.map(|c| c.keywords.clone()).unwrap_or_default();

    let subject = state.permanents.get(card_id);
    // R711 — anything off the board is read on printed values alone. The `seen`
    // guard stops a copy cycle (A copies B, B copies A) recurring forever.
    let (Some(card), Some(subject), false) = (card, subject, seen.contains(card_id)) else {
        // R711 reads anything off the board on printed values, and that is right for
        // *modification* — a unit in the trash is Mighty on printed Might alone. An
        // explicit grant aimed at a card where it lies is a different thing, and
        // cards do it: Kennen, Storm of Shuriken gives "a spell in your trash [Flow]
        // equal to its cost this turn", which is worthless if the trash cannot hold
        // it. Only cost keywords, because only they are granted that way.
        let stored_cost_keywords: Vec<CostKeyword> = state
            .modifiers
            .iter()
            .filter(|modifier| modifier.target_id == card_id)
            .filter_map(|modifier| match &modifier.modification {
                Modification::GrantCostKeyword { keyword, costs, .. } => {
                    Some(CostKeyword { keyword: *keyword, costs: costs.clone(), up_to: None })
                }
                _ => None,
            })
            .collect();

        // Jax, Unmatched — "Each Equipment in your hand has [Quick-Draw]": the one
        // grant that reaches a card off the board, read where R711's printed values
        // are handed back.
        let mut from_hand = hand_keywords_for(state, card_id);
        from_hand.extend(off_hand_keywords_for(state, card_id));
        from_hand.extend(next_unit_grants_for(state, card_id));

        let mut combined = printed_keywords.clone();
        combined.extend(from_hand.iter().filter(|k| !printed_keywords.contains(k)).copied());
        // `keywords` is deduplicated, as the on-board path's is: two copies of Jax
        // give one [Quick-Draw], and the count keeps both.
        let mut deduped: Vec<Keyword> = Vec::with_capacity(combined.len());
        for keyword in &combined {
            if !deduped.contains(keyword) {
                deduped.push(*keyword);
            }
        }
        let mut cost_keywords = printed_cost_keywords(card.map(|c| &**c));
        cost_keywords.extend(stored_cost_keywords);
        return Characteristics {
            might: printed_might,
            base_might: printed_might,
            keywords: with_derived_keywords(&deduped),
            keyword_counts: printed_counts(&combined),
            cost_keywords,
            assault: 0,
            shield: 0,
            deflect: 0,
            hunt: 0,
            disarm: 0,
            reduced_by: None,
            restrictions: Vec::new(),
            name: card.map_or_else(|| card_id.into(), |c| c.name.clone()),
            r#type: card.map_or(CardType::Unit, |c| c.r#type),
            cost: card.map_or_else(|| Cost { energy: 0, power: IndexMap::default(), any_power: 0 }, |c| c.cost.clone()),
            domain: card.and_then(|c| c.domain),
            tags: card.and_then(|c| c.tags.clone()).unwrap_or_default(),
            abilities: card.map(|c| c.abilities.clone()).unwrap_or_default(),
            silenced: false,
        };
    };
    let mut nested: Seen = seen.clone();
    nested.insert(card_id.into());

    let mut pending: Vec<PendingModification> = Vec::new();
    // Jax, Unmatched (erratad) — "Your Equipment everywhere", the board included.
    // R477.1.a — "your" is the card's controller now, a gear Akshan took included.
    for keyword in hand_grants_from(state, &controller_of(state, card_id), card_id) {
        pending.push(pending_plain(grant_keyword(keyword, None)));
    }
    pending.extend(passives_for(state, subject, &nested));
    // R434.1.c/d — every Attached card appends its Effect Text to this card's
    // Rules Text and modulates its Might by its Might Bonus.
    for attached in attachments_iter(state, card_id) {
        let Some(gear) = state.cards.get(attached.card_id.as_str()).and_then(|c| c.attachment.as_ref()) else { continue };
        pending.extend(equipment_grants_from(state, &attached.card_id));
        // Shady Spectacles — "The equipped unit becomes a copy of that unit for
        // as long as this is attached to it": R477.1.b's copy, lasting exactly
        // as long as this attachment does (and only on the unit it was for).
        if gear.copies_linked_unit.is_some() {
            if let Some(linked) = &attached.linked_copy {
                if linked.host == card_id {
                    pending.push(pending_plain(Modification::CopyOf {
                        layer: ModificationSetMightLayer::Trait,
                        source_id: linked.of.clone(),
                    }));
                }
            }
        }
        if let Some(bonus) = gear.bonus_if_attached_this_turn {
            if attached.attached_this_turn.is_some() {
                pending.push(pending_plain(Modification::AddMight {
                    layer: ModificationAddMightLayer::Arithmetic,
                    amount: bonus,
                    floor: None,
                }));
            }
        }
        if let Some(might_bonus) = gear.might_bonus {
            if might_bonus != 0 {
                // Gearhead — "Each Equipment attached to me gives double its base
                // Might bonus": the printed bonus, counted twice.
                let doubled = card_has_tag(state.cards.get(attached.card_id.as_str()).map(|c| &**c), "Equipment")
                    && card.abilities.iter().any(|ability| {
                        matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::DoubleEquipmentBonus { .. }))
                    });
                pending.push(pending_plain(Modification::AddMight {
                    layer: ModificationAddMightLayer::Arithmetic,
                    amount: if doubled { might_bonus * 2 } else { might_bonus },
                    floor: None,
                }));
            }
        }
        for keyword in gear.keywords.iter().flatten() {
            pending.push(pending_plain(grant_keyword(*keyword, None)));
        }
        // R434.1.c — the appended text's own passives about "me" are the
        // unit's now (Soul Sword: "[Level 3] I have an additional +1 [M]").
        // Svellsongur's appended text is the unit's own, so its passives
        // about "me" apply a second time.
        let own_text: &[Ability] = if gear.copies_host_text.is_some() { &card.abilities } else { EMPTY_ABILITIES };
        for ability in gear.abilities.iter().flatten().chain(own_text.iter()) {
            let Ability::Passive { scope: PassiveScope::SelfRef {}, condition, unless, modification, .. } = ability else {
                continue;
            };
            pending.push(pending_from(modification, condition, unless, None));
        }
    }
    // Stored modifiers carry an already-snapshotted amount (R477.3.b), so they
    // have no condition to re-evaluate — only a lifetime.
    for modifier in &state.modifiers {
        if modifier.target_id == card_id {
            pending.push(pending_plain(modifier.modification.clone()));
        }
    }

    let mut base_might = printed_might;
    let mut keywords: Vec<Keyword> = printed_keywords.clone();
    let mut keyword_counts = printed_counts(&printed_keywords);
    let mut cost_keywords = printed_cost_keywords(Some(card));
    // The print whose keywords this card currently stands on: its own, until a
    // copy effect swaps another's in (`copyOf`).
    let mut print_now: &CardInstance = card;
    let mut granted: Vec<Ability> = Vec::new();
    let mut copyable = Copyable {
        name: card.name.clone(),
        r#type: card.r#type,
        cost: card.cost.clone(),
        domain: card.domain,
        tags: card.tags.clone().unwrap_or_default(),
        abilities: card.abilities.clone(),
    };
    // Printed Assault/Shield seed the totals that granted copies add to (R807.2).
    let mut assault = if printed_keywords.contains(&Keyword::Assault) { card.assault.unwrap_or(1) } else { 0 };
    let mut shield = if printed_keywords.contains(&Keyword::Shield) { card.shield.unwrap_or(1) } else { 0 };
    // R809.1.b.3 — "If X is omitted, it is presumed to be 1."
    let mut deflect = if printed_keywords.contains(&Keyword::Deflect) { card.deflect.unwrap_or(1) } else { 0 };
    // Heisho, Shell of the World — Deflect ignored while paying, here.
    let mut deflect_ignored = false;
    // R823.1.c.2 — "If X is omitted, it is presumed to be 1."
    let mut hunt = if printed_keywords.contains(&Keyword::Hunt) { card.hunt.unwrap_or(1) } else { 0 };
    // R831.1.c.3 (2026-10-09) — "If X is omitted, it is presumed to be 1."
    let mut disarm = if printed_keywords.contains(&Keyword::Disarm) { card.disarm.unwrap_or(1) } else { 0 };
    let mut restrictions: Vec<Restriction> = Vec::new();
    let mut arithmetic: Vec<ArithmeticStep> = Vec::new();
    // Ahri, Confident — who controls the static passive behind each arithmetic
    // step, kept beside `arithmetic` (same positions); undefined for the rest.
    let mut arithmetic_by: Vec<Option<PlayerId>> = Vec::new();
    let mut silenced = false;
    // Pride of Nazumah — instances of "[Assault] equal to my [Shield]".
    let mut assault_from_shield: i64 = 0;
    let assault_now = |assault: i64, assault_from_shield: i64, shield: i64| -> i64 { assault + assault_from_shield * shield };

    // R703 — "Each Buff individually contributes +1 Might to a Unit." A counter
    // rather than a modifier, so it is read off the permanent like a designation.
    // Lee Sin's extra buffs count too, and Stand United's player-wide bonus
    // raises what each one is worth to its controller's units this turn.
    let buff_count = i64::from(subject.buffed.is_some()) + subject.extra_buffs.unwrap_or(0);
    let buff_owner = if buff_count > 0 { Some(controller_of(state, &subject.card_id)) } else { None };
    let per_buff = 1 + match buff_owner {
        None => 0,
        Some(owner) => state.modifiers.iter().fold(0, |sum, m| match &m.modification {
            Modification::BuffBonus { amount, .. } if m.target_id == pid_str(owner) => sum + amount,
            _ => sum,
        }),
    };
    let buff_bonus = buff_count * per_buff;

    let designation_bonus = |assault: i64, assault_from_shield: i64, shield: i64| -> i64 {
        match subject.designation {
            Some(Designation::Attacker) => assault_now(assault, assault_from_shield, shield),
            Some(Designation::Defender) => shield,
            None => 0,
        }
    };
    macro_rules! current_might {
        () => {
            run_arithmetic(base_might + designation_bonus(assault, assault_from_shield, shield) + buff_bonus, &arithmetic)
        };
    }

    // R476 — recur over the layers until a full pass changes nothing. The bound
    // is a safety net: each effect applies at most once (R476.1), so the loop
    // cannot run longer than the number of effects plus one settling pass.
    let mut pass = 0usize;
    while pass <= pending.len() {
        let mut changed = false;
        for layer in [Layer::Trait, Layer::Ability, Layer::Arithmetic] {
            // Entries pushed during the pass are visited too, as a JS `for…of`
            // over a growing array visits them.
            let mut index = 0usize;
            while index < pending.len() {
                let entry = &pending[index];
                if entry.applied || layer_of(&entry.modification) != layer {
                    index += 1;
                    continue;
                }
                if !holds(state, entry.condition.as_ref(), subject, current_might!()) {
                    index += 1;
                    continue;
                }
                // "unless X" is the exception half, so the modification applies only
                // while X does *not* hold.
                if let Some(unless) = &entry.unless {
                    if holds(state, Some(unless), subject, current_might!()) {
                        index += 1;
                        continue;
                    }
                }
                let modification = entry.modification.clone();
                let entry_by = entry.by;

                match modification {
                    Modification::SetMight { amount, .. } => base_might = amount,
                    // Lady of Clockwork — a unit gear's base Might (R143.2.a).
                    Modification::BecomeUnit { might, .. } => base_might = might,

                    // R477.1.b.1.b — a copy takes the source's *current* copyable traits,
                    // so copying a Reflection that is already a copy of Honest Broker
                    // yields a third Honest Broker. Those traits are fixed as the copy
                    // is made: the effect recorded the card whose print they are.
                    Modification::CopyOf { source_id, .. } => {
                        // "By default, those are the printed traits": the recorded card
                        // is the end of the copy chain (`copyRootOf`), so its print is
                        // what was received. Naming it in `seen` reads it as printed
                        // (R711's path) whether or not it is still on the board, so the
                        // copy neither loses its traits when that card leaves nor picks
                        // up what is granted to it later.
                        let mut with_source = nested.clone();
                        with_source.insert(source_id.clone());
                        let source = characteristics_of(state, &source_id, Some(&with_source));
                        copyable = Copyable {
                            name: source.name.clone(),
                            r#type: source.r#type,
                            cost: source.cost.clone(),
                            domain: source.domain,
                            tags: source.tags.clone(),
                            abilities: source.abilities.clone(),
                        };
                        // Printed-or-copied Might, not the source's current Might: a copy
                        // enters clean, without the original's buffs or gear bonuses.
                        base_might = source.base_might;
                        // R477.1.b.1.a — Rules Text is copyable, and printed keywords are
                        // Rules Text: the copy trades the keywords of the print it stood
                        // on for the source's print's (a [Tank] copied is a [Tank]).
                        // Keywords granted to either unit are not printed and stay put.
                        if let Some(print) = print_of_ref(state, &source_id, None) {
                            for (from, sign) in [(print_now, -1i64), (print, 1i64)] {
                                for keyword in &from.keywords {
                                    let key = kw_str(*keyword);
                                    let count = keyword_counts.get(key).copied().unwrap_or(0) + sign;
                                    if count > 0 {
                                        keyword_counts.insert(key.into(), count);
                                    } else {
                                        keyword_counts.shift_remove(key);
                                    }
                                    if count <= 0 {
                                        keywords.retain(|k| k != keyword);
                                    } else if !keywords.contains(keyword) {
                                        keywords.push(*keyword);
                                    }
                                }
                                if from.keywords.contains(&Keyword::Assault) {
                                    assault += sign * from.assault.unwrap_or(1);
                                }
                                if from.keywords.contains(&Keyword::Shield) {
                                    shield += sign * from.shield.unwrap_or(1);
                                }
                                if from.keywords.contains(&Keyword::Deflect) {
                                    deflect += sign * from.deflect.unwrap_or(1);
                                }
                                if from.keywords.contains(&Keyword::Hunt) {
                                    hunt += sign * from.hunt.unwrap_or(1);
                                }
                                if from.keywords.contains(&Keyword::Disarm) {
                                    disarm += sign * from.disarm.unwrap_or(1);
                                }
                            }
                            let skip = printed_cost_keywords(Some(print_now)).len();
                            let mut next = printed_cost_keywords(Some(print));
                            next.extend(cost_keywords.get(skip..).unwrap_or(&[]).iter().cloned());
                            cost_keywords = next;
                            print_now = print;
                        }
                        // Rules text came across, so any passives in it now apply too.
                        for ability in &source.abilities {
                            let Ability::Passive { scope, condition, unless, modification, .. } = ability else { continue };
                            if !scope_is_self(scope) {
                                continue;
                            }
                            pending.push(pending_from(modification, condition, unless, None));
                        }
                    }
                    Modification::SilenceCombatDamage { .. } => silenced = true,
                    Modification::AssaultEqualsShield { .. } => assault_from_shield += 1,
                    // Experimental Hexplate — "I am a Mech": one more tag, kept beside
                    // whatever the copy layer left (R477.1).
                    Modification::AddTag { tag, .. } => {
                        if !copyable.tags.contains(&tag) {
                            copyable.tags.push(tag);
                        }
                    }

                    // Collected rather than merged. Two restrictions on one object are
                    // both true at once, and a narrower one never loosens a wider one:
                    // "can't be chosen by enemies" beside "can't be chosen" is still
                    // "can't be chosen", which falls out of asking whether *any* of them
                    // bites rather than out of a precedence rule.
                    Modification::Restrict { restriction, .. } => restrictions.push(restriction),
                    Modification::IgnoreDeflect { .. } => deflect_ignored = true,
                    // R828.1.c — "As long as the Game Object has the Empowered status,
                    // the Dependent Ability will be active." Appended rather than
                    // replacing: R828.1.b.1's "this card *gains*" is additive, and the
                    // card keeps everything it printed.
                    Modification::GrantAbility { ability, .. } => {
                        let gained = *ability;
                        // A granted passive that modifies *this* permanent has to join the
                        // pending list by hand. `passivesFor` ran before the grant existed,
                        // and it could not have seen a self-scoped one in any case: R711's
                        // `seen` guard hands back printed values for the very permanent
                        // being derived. R476.2's loop then runs it like any other.
                        if let Ability::Passive { condition, unless, modification, .. } = &gained {
                            if in_scope(state, &gained, subject, subject, &nested) {
                                pending.push(pending_from(modification, condition, unless, None));
                            }
                        }
                        granted.push(gained);
                    }

                    Modification::GrantCostKeyword { keyword, costs, .. } => {
                        cost_keywords.push(CostKeyword { keyword, costs, up_to: None });
                    }

                    Modification::GrantKeyword { keyword, value, per, .. } => {
                        let times = match &per {
                            None => 1,
                            Some(per) => count_matching(state, subject, per, &nested),
                        };
                        // Repair Specialist with no gear has no [Assault] at all.
                        if times != 0 {
                            let value = if per.is_none() { value } else { Some(value.unwrap_or(1) * times) };
                            if !keywords.contains(&keyword) {
                                keywords.push(keyword);
                            }
                            // R817.2 / R821.1.c.7 — a *second* instance is not redundant for
                            // every keyword, so the tally is kept whether or not the set grew.
                            *keyword_counts.entry(kw_str(keyword).into()).or_insert(0) += 1;
                            match keyword {
                                Keyword::Assault => assault += value.unwrap_or(1),
                                Keyword::Shield => shield += value.unwrap_or(1),
                                Keyword::Deflect => deflect += value.unwrap_or(1),
                                Keyword::Hunt => hunt += value.unwrap_or(1),
                                // R831.2 (2026-10-09) — granted Disarm Values are summed.
                                Keyword::Disarm => disarm += value.unwrap_or(1),
                                _ => {}
                            }
                        }
                    }
                    Modification::AddMight { layer, amount, floor } => {
                        arithmetic.push(ArithmeticStep::AddMight { layer, amount, floor });
                        arithmetic_by.push(entry_by);
                    }
                    Modification::IncreaseMightTo { layer, target } => {
                        arithmetic.push(ArithmeticStep::IncreaseMightTo { layer, target });
                        arithmetic_by.push(entry_by);
                    }
                    // "…+1 Might **for each** …". The count is resolved here, where the
                    // board and the counting permanent are both in hand, and becomes an
                    // ordinary `addMight`. R476.2's fixpoint re-runs the whole
                    // collection, so the number moves the moment the board does.
                    Modification::AddMightPer { amount, count, .. } => {
                        let found = count_matching(state, subject, &count, &nested);
                        arithmetic.push(ArithmeticStep::AddMight {
                            layer: ModificationAddMightLayer::Arithmetic,
                            amount: amount * found,
                            floor: None,
                        });
                        arithmetic_by.push(entry_by);
                    }

                    // Read where attachments are gathered, on a player, or elsewhere;
                    // nothing here (`setController` is `controllerOf`'s).
                    _ => {}
                }

                pending[index].applied = true;
                changed = true;
                index += 1;
            }
        }

        if !changed {
            break;
        }
        pass += 1;
    }

    // R718.3 — an Attached card's Effect Text is appended to the Top-Most Card's
    // Rules Text; R718.2 makes its own printed text Inactive while it is there.
    let mut appended: Vec<Ability> = Vec::new();
    for attached in attachments_iter(state, card_id) {
        let gear = state.cards.get(attached.card_id.as_str()).and_then(|c| c.attachment.as_ref());
        // Svellsongur — the unit's own text, copied to the Equipment's effect
        // text and so appended back onto the unit a second time.
        appended.extend(gear.and_then(|g| g.abilities.as_ref()).into_iter().flatten().cloned());
        if gear.is_some_and(|g| g.copies_host_text.is_some()) {
            appended.extend(copyable.abilities.iter().cloned());
        }
    }

    let might = current_might!();
    let final_assault = assault_now(assault, assault_from_shield, shield);
    // Derived after the fixpoint, so a *granted* Quick-Draw brings its
    // Reaction with it.
    // Pride of Nazumah — a unit with Shield then has [Assault] too (R807.3).
    let mut final_keywords = keywords;
    if assault_from_shield > 0 && shield > 0 && !final_keywords.contains(&Keyword::Assault) {
        final_keywords.push(Keyword::Assault);
    }
    let reduced_by = if arithmetic_by.iter().any(|by| by.is_some()) {
        reductions_by(base_might + designation_bonus(assault, assault_from_shield, shield) + buff_bonus, &arithmetic, &arithmetic_by)
            .reduced_by
    } else {
        None
    };
    let abilities: Shared<Vec<Ability>> = if subject.attached_to.is_some() {
        // R718.2 — an Attached card's own Rules Text is Inactive while it is
        // attached, so it contributes nothing, granted or otherwise.
        Shared::new(Vec::new())
    } else if appended.is_empty() && granted.is_empty() {
        copyable.abilities.clone()
    } else {
        let mut all = copyable.abilities.to_vec();
        all.extend(appended);
        all.extend(granted);
        all.into()
    };

    Characteristics {
        might,
        base_might,
        keywords: with_derived_keywords(&final_keywords),
        keyword_counts,
        cost_keywords,
        assault: final_assault,
        shield,
        deflect: if deflect_ignored { 0 } else { deflect },
        hunt,
        disarm,
        reduced_by,
        restrictions,
        silenced,
        name: copyable.name,
        r#type: copyable.r#type,
        cost: copyable.cost,
        domain: copyable.domain,
        tags: copyable.tags,
        abilities: abilities.into(),
    }
}

/// Vilemaw — whether this unit contributes its Might to combat damage.
///
/// TypeScript: `engine/src/layers.ts:2398` (`dealsCombatDamage`).
pub fn deals_combat_damage(state: &GameState, card_id: &str) -> bool {
    // R423.1.b — a Stunned unit contributes nothing either; both answers meet
    // here so `combatSides` has one question to ask.
    if state.permanents.get(card_id).is_some_and(|p| p.stunned.is_some()) {
        return false;
    }
    !characteristics_of(state, card_id, None).silenced
}

/// A unit's Might right now, after every layer effect (R710).
///
/// TypeScript: `engine/src/layers.ts:2406` (`mightOf`).
pub fn might_of(state: &GameState, card_id: &str) -> i64 {
    chars(state, card_id).might
}

/// An `Ability` from its TypeScript literal.
fn ability_from(value: serde_json::Value) -> Ability {
    serde_json::from_value(value).expect("a derived ability matches the Ability type")
}

/// R816.1.b — Temporary is "functionally short for" this triggered ability, so
/// the keyword is expanded into one rather than special-cased at every reader.
/// R816.2 makes multiple instances redundant, which one expansion gives us.
fn temporary() -> &'static Ability {
    static TEMPORARY: OnceLock<Ability> = OnceLock::new();
    TEMPORARY.get_or_init(|| {
        ability_from(json!({
            "kind": "triggered",
            "trigger": { "on": "phaseBegan", "phase": "beginning", "subject": "controller" },
            "effect": { "op": "killSelf" },
        }))
    })
}

/// R830.1.b (2026-10-09) — the Triggered Ability half of [Deploy]: "When an
/// opponent holds here, kill this." A hold is R315.2.b's, reported as a
/// `battlefieldScored` at the battlefield this stands on; `by: "opponent"`
/// turns the usual "when **you** hold here" round. R830.2 makes several
/// instances redundant, which one expansion gives us.
fn deploy() -> &'static Ability {
    static DEPLOY: OnceLock<Ability> = OnceLock::new();
    DEPLOY.get_or_init(|| {
        ability_from(json!({
            "kind": "triggered",
            "trigger": { "on": "battlefieldScored", "subject": "here", "method": "hold", "by": "opponent" },
            "effect": { "op": "killSelf" },
        }))
    })
}

/// R819.1.d's second half — "When you play this, attach it to a Unit you
/// control." The first half, [Reaction], is a keyword rather than an ability
/// and is derived in `characteristicsOf`.
fn quick_draw() -> &'static Ability {
    static QUICK_DRAW: OnceLock<Ability> = OnceLock::new();
    QUICK_DRAW.get_or_init(|| {
        ability_from(json!({
            "kind": "triggered",
            "trigger": { "on": "unitPlayed", "subject": "self" },
            "targeting": { "filters": [{ "type": "unit", "controller": "friendly" }] },
            "effect": { "op": "attachSelf", "targetIndex": 0 },
        }))
    })
}

/// R821.1.c — "When you play me, you may choose a Card you control with the
/// Equipment tag … Pay the cost of its Equip ability, reduced by [A], to attach
/// it to this unit."
///
/// `optional` is the "you may" (R383.3.a), asked before targets. The [A] is
/// R821.1.c's flat reduction, floored at zero by R821.1.c.3 for an Equip cost
/// that has no [A] in it.
fn weaponmaster() -> &'static Ability {
    static WEAPONMASTER: OnceLock<Ability> = OnceLock::new();
    WEAPONMASTER.get_or_init(|| {
        ability_from(json!({
            "kind": "triggered",
            "trigger": { "on": "unitPlayed", "subject": "self" },
            "optional": true,
            // R150 — "Gear can have the Equipment tag", and R821.1.c chooses by it.
            "targeting": { "filters": [{ "type": "gear", "controller": "friendly", "tag": "Equipment" }] },
            "effect": {
                "op": "equipChosen",
                "targetIndex": 0,
                "reduce": { "energy": 0, "power": {}, "anyPower": 1 },
            },
        }))
    })
}

/// R817.1.b — "When this is played, Predict 1." R817.1.c makes the trigger the
/// permanent entering the Board, which is what `unitPlayed` reports for gear as
/// well as units.
fn vision() -> &'static Ability {
    static VISION: OnceLock<Ability> = OnceLock::new();
    VISION.get_or_init(|| {
        ability_from(json!({
            "kind": "triggered",
            "trigger": { "on": "unitPlayed", "subject": "self" },
            "effect": { "op": "predict", "count": 1 },
        }))
    })
}

/// A permanent's rules text as it currently stands: copied text rather than
/// printed where a copy applies, plus the abilities that keywords stand for.
///
/// TypeScript: `engine/src/layers.ts:2485` (`abilitiesOf`).
pub fn abilities_of(state: &GameState, card_id: &str) -> Shared<Vec<Ability>> {
    let found = MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let at = memo.find(state)?;
        memo.entries[at].abilities.get(card_id).cloned()
    });
    if let Some(found) = found {
        return found;
    }
    let reads = RUNE_COUNT_READS.with(std::cell::Cell::get);
    let computed = compute_abilities_of(state, card_id);
    MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        let at = memo.storing(state, reads);
        memo.entries[at].abilities.insert(card_id.into(), computed.clone());
    });
    computed
}

thread_local! {
    /// The abilities [Empower], [Hunt] and [Disarm] stand for, by what they carry:
    /// the same value builds the same ability, and building one goes through JSON.
    static EMPOWER_ABILITIES: std::cell::RefCell<Vec<(Vec<AbilityCost>, Option<i64>, Ability)>> = const { std::cell::RefCell::new(Vec::new()) };
    static NUMBERED_ABILITIES: std::cell::RefCell<Vec<((bool, i64), Ability)>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn numbered_ability(hunt: bool, value: i64, make: impl FnOnce() -> Ability) -> Ability {
    if let Some(known) = NUMBERED_ABILITIES.with(|known| known.borrow().iter().find(|(key, _)| *key == (hunt, value)).map(|(_, ability)| ability.clone())) {
        return known;
    }
    let made = make();
    NUMBERED_ABILITIES.with(|known| known.borrow_mut().push(((hunt, value), made.clone())));
    made
}

fn compute_abilities_of(state: &GameState, card_id: &str) -> Shared<Vec<Ability>> {
    let now = chars(state, card_id);
    let mut derived: Vec<Ability> = Vec::new();

    // R827.1.c.1 — "[Empower] [Cost]" is short for "[Cost]: Empower this. Play
    // only if not Empowered." R827.3 makes several instances "equivalent to
    // multiple activated abilities", so each expands on its own.
    for each in &now.cost_keywords {
        if each.keyword != ModificationGrantCostKeywordKeyword::Empower {
            continue;
        }
        // Kayle, Justified — "I can be [Empowered] up to three times" replaces
        // R441.1.b's gate with a count.
        if let Some(known) = EMPOWER_ABILITIES.with(|known| known.borrow().iter().find(|(costs, up_to, _)| *costs == each.costs && *up_to == each.up_to).map(|(_, _, ability)| ability.clone())) {
            derived.push(known);
            continue;
        }
        let costs = serde_json::to_value(&each.costs).expect("costs serialize");
        if let Some(up_to) = each.up_to {
            let made = ability_from(json!({
                "kind": "activated",
                "timing": "default",
                "costs": costs,
                // Vendetta FAQ (2026-08-14) and the Radiance rules update: it can still
                // be activated at the limit, and then nothing happens.
                "effect": { "op": "empowerSelf", "upTo": up_to },
            }));
            EMPOWER_ABILITIES.with(|known| known.borrow_mut().push((each.costs.clone(), each.up_to, made.clone())));
            derived.push(made);
            continue;
        }
        let made = ability_from(json!({
            "kind": "activated",
            "timing": "default",
            "costs": costs,
            "effect": { "op": "empowerSelf" },
            // R441.1.b — "an Empowered Game Object can not be Empowered", which is
            // a legality gate on playing the ability rather than a no-op on
            // resolution.
            "when": { "kind": "notEmpowered" },
        }));
        EMPOWER_ABILITIES.with(|known| known.borrow_mut().push((each.costs.clone(), each.up_to, made.clone())));
        derived.push(made);
    }
    // LeBlanc, Everywhere at Once — "Your [Temporary] effects at my battlefield
    // don't trigger." Asked here rather than in the trigger collector because it
    // is the *ability* that is absent, not the event that is ignored: nothing
    // downstream should see a Temporary trigger it then has to skip.
    let silenced = |keyword: Keyword| -> bool {
        now.restrictions
            .iter()
            .any(|restriction| restriction.what == RestrictedAction::KeywordTrigger && restriction.keyword == Some(keyword))
    };

    if now.keywords.contains(&Keyword::Temporary) && !silenced(Keyword::Temporary) {
        derived.push(temporary().clone());
    }
    // R830.1.b (2026-10-09) — [Deploy]'s "When an opponent holds here, kill
    // this." R718.2: an Attached card's rules text is Inactive, so one that is
    // attached to something watches nothing.
    if now.keywords.contains(&Keyword::Deploy) && state.permanents.get(card_id).and_then(|p| p.attached_to.as_ref()).is_none() {
        derived.push(deploy().clone());
    }
    // R817.2 — "Multiple instances of Vision trigger separately", unlike
    // R819.2's Quick-Draw and R816.2's Temporary, which are redundant. The tally
    // is what tells the three apart.
    for _ in 0..now.keyword_counts.get("vision").copied().unwrap_or(0) {
        derived.push(vision().clone());
    }
    // R819.2 — "Multiple instances of Quick-Draw do not trigger separately", so
    // asking whether the keyword is present is the whole of it.
    if now.keywords.contains(&Keyword::QuickDraw) {
        derived.push(quick_draw().clone());
    }
    // R821.1.c.7 — "Multiple instances of Weaponmaster trigger separately, and
    // can choose different targets."
    for _ in 0..now.keyword_counts.get("weaponmaster").copied().unwrap_or(0) {
        derived.push(weaponmaster().clone());
    }
    // R823.1.c.1 — "When I Conquer or Hold, my controller gains X XP." R823.1.b
    // makes it both a Conquer and a Hold effect, which is what omitting `method`
    // says. The value is read here rather than baked into a constant, because
    // R823.2 sums granted Hunt Values onto the printed one.
    if now.hunt > 0 {
        derived.push(numbered_ability(true, now.hunt, || {
            ability_from(json!({
                "kind": "triggered",
                "trigger": { "on": "battlefieldScored", "subject": "here" },
                "effect": { "op": "gainXP", "amount": now.hunt },
            }))
        }));
    }
    // R831.1.d (2026-10-09) — "When I attack, give an enemy unit here -X [M]
    // this turn." R831.1.d.1: however many instances the unit has, it triggers
    // once, with the total Disarm Value (R831.2 sums them). The enemy unit is
    // chosen as the trigger finalizes (R355.5); with none to choose the trigger
    // never reaches the chain (R355.8). No floor of its own: Might under 0 is
    // read as 0 wherever it is referenced (R143.2.c).
    if now.disarm > 0 {
        derived.push(numbered_ability(false, now.disarm, || {
            ability_from(json!({
                "kind": "triggered",
                "trigger": { "on": "designated", "subject": "self", "designation": "attacker" },
                "targeting": { "filters": [{ "type": "unit", "controller": "enemy", "atSource": true }] },
                "effect": { "op": "modifyMight", "amount": -now.disarm, "duration": "thisTurn", "targetIndex": 0 },
            }))
        }));
    }
    // Heimerdinger, Inventor — the [Exhaust] abilities of every friendly legend,
    // unit and gear, appended after his own. Gathered without this step, so two
    // of him never chase each other's copies round.
    if copies_exhaust_abilities(&now.abilities) {
        derived.extend(exhaust_abilities_around(state, card_id));
    }
    derived.extend(legend_grants_for(state, card_id));
    if derived.is_empty() {
        return now.abilities.clone();
    }
    let mut all = now.abilities.to_vec();
    all.extend(derived);
    all.into()
}

/// Forge of the Fluft — "While you control this battlefield, friendly legends
/// have '…'." A Legend is no permanent (R107.4.c), so this is swept here rather
/// than layered: each battlefield its player controls, for a `friendlyLegend`
/// grant. R190.6.d — an uncontrolled battlefield has no "you" to be friendly to.
///
/// TypeScript: `engine/src/layers.ts:2591` (`legendGrantsFor`).
pub(crate) fn legend_grants_for(state: &GameState, card_id: &str) -> Vec<Ability> {
    // Any legend in a Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
    let Some(owner) = legend_seat(state, Some(card_id)) else { return Vec::new() };
    let mut out: Vec<Ability> = Vec::new();
    for battlefield_id in &state.battlefield_order {
        if state.battlefields.get(battlefield_id.as_str()).and_then(|b| b.controller) != Some(owner) {
            continue;
        }
        for ability in card_abilities(state, battlefield_id) {
            let Ability::Passive { modification, .. } = ability else { continue };
            if let Modification::GrantLegendAbility { ability, .. } = &**modification {
                out.push((**ability).clone());
            }
        }
    }
    // Heartening Soul — "Friendly legends have '…'", printed on a unit: the same
    // grant from a permanent its player controls, for as long as it is on the
    // board. Read through the layers, so a copy of it grants what it copied
    // (R477.1.b) and an Attached card's Inactive text grants nothing (R718.2).
    // `passiveSources` is the list of everything that prints a passive or has
    // had its text rewritten, so this is no walk over the whole board.
    for PassiveSource { source: permanent, card: printed, rewritten, .. } in passive_sources(state).iter() {
        if !state.permanents.contains_key(permanent.card_id.as_str()) {
            continue;
        }
        if controller_of(state, &permanent.card_id) != owner {
            continue;
        }
        let read_through: Shared<Vec<Ability>>;
        let abilities: &[Ability] = if *rewritten {
            read_through = chars(state, &permanent.card_id).abilities.clone();
            &read_through
        } else if permanent.attached_to.is_some() {
            EMPTY_ABILITIES
        } else {
            printed.abilities.as_slice()
        };
        for ability in abilities.iter() {
            let Ability::Passive { modification, .. } = ability else { continue };
            if let Modification::GrantLegendAbility { ability, .. } = &**modification {
                out.push((**ability).clone());
            }
        }
    }
    out
}

/// TypeScript: `engine/src/layers.ts:2625` (`copiesExhaustAbilities`).
pub(crate) fn copies_exhaust_abilities(abilities: &[Ability]) -> bool {
    abilities.iter().any(|ability| {
        matches!(ability, Ability::Passive { modification, .. } if matches!(**modification, Modification::CopyExhaustAbilities { .. }))
    })
}

/// What Heimerdinger copies: other friendly objects' activated abilities that cost "exhaust me".
///
/// TypeScript: `engine/src/layers.ts:2632` (`exhaustAbilitiesAround`).
pub(crate) fn exhaust_abilities_around(state: &GameState, card_id: &str) -> Vec<Ability> {
    let mine = controller_of(state, card_id);
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    let legends = legends_of(state, &mine);
    let mut sources: Vec<Str> = legends.clone();
    sources.extend(
        state
            .permanents
            .values()
            .filter(|permanent| permanent.card_id != card_id && controller_of(state, &permanent.card_id) == mine)
            .filter(|permanent| {
                let card_type = state.cards.get(permanent.card_id.as_str()).map(|c| c.r#type);
                card_type == Some(CardType::Unit) || card_type == Some(CardType::Gear)
            })
            .map(|permanent| permanent.card_id.clone()),
    );
    let mut out: Vec<Ability> = Vec::new();
    for source_id in &sources {
        let theirs: Vec<Ability> = if legends.contains(source_id) {
            card_abilities(state, source_id).to_vec()
        } else {
            chars(state, source_id).abilities.to_vec()
        };
        out.extend(theirs.into_iter().filter(|ability| {
            matches!(ability, Ability::Activated { costs, .. } if costs.iter().any(|cost| matches!(cost, AbilityCost::ExhaustSelf {})))
        }));
    }
    out
}

/// A card's tags right now — printed, or the ones it is currently copying.
///
/// TypeScript: `engine/src/layers.ts:2656` (`tagsOf`).
pub fn tags_of(state: &GameState, card_id: &str) -> Vec<Str> {
    chars(state, card_id).tags.clone()
}

/// A unit's keywords right now, printed plus granted (R477.2).
///
/// TypeScript: `engine/src/layers.ts:2661` (`keywordsOf`).
pub fn keywords_of(state: &GameState, card_id: &str) -> Vec<Keyword> {
    chars(state, card_id).keywords.clone()
}

/// `keywordsOf(state, cardId).includes(keyword)`, without the copy.
pub(crate) fn has_keyword(state: &GameState, card_id: &str, keyword: Keyword) -> bool {
    chars(state, card_id).keywords.contains(&keyword)
}

/// Purifier — "Your Equipment each give [Assault]": each Equipment attached to a
/// unit adds one instance of the keyword (R817.2) while its controller's Legend
/// says so.
///
/// TypeScript: `engine/src/layers.ts:2670` (`equipmentGrantsFrom`).
pub(crate) fn equipment_grants_from(state: &GameState, gear_id: &str) -> Vec<PendingModification> {
    if !card_has_tag(state.cards.get(gear_id).map(|c| &**c), "Equipment") {
        return Vec::new();
    }
    if !state.permanents.contains_key(gear_id) {
        return Vec::new();
    }
    // R718.5.e/f — the gear's own controller, whoever controls the unit wearing it.
    let owner = controller_of(state, gear_id);
    let mut steps: Vec<PendingModification> = Vec::new();
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    for legend_id in legends_of(state, &owner) {
        for ability in card_abilities(state, &legend_id) {
            let Ability::Passive { modification, .. } = ability else { continue };
            let Modification::EquipmentGrants { keyword, value, .. } = &**modification else { continue };
            steps.push(pending_plain(grant_keyword(*keyword, *value)));
        }
    }
    steps
}

/// Jax, Unmatched — keywords granted to a card in its holder's hand by their
/// permanents. Off the board R711 reads printed values, so this is the only
/// way in, and it reaches nothing that is not in a hand.
///
/// TypeScript: `engine/src/layers.ts:2693` (`handKeywordsFor`).
pub(crate) fn hand_keywords_for(state: &GameState, card_id: &str) -> Vec<Keyword> {
    let Some(holder) = state.players.values().find(|p| p.hand.iter().any(|id| id == card_id)) else { return Vec::new() };
    hand_grants_from(state, &holder.id, card_id)
}

/// Rek'Sai, Breacher — keywords `playerId`'s permanents grant a card of theirs
/// that is played from anywhere other than a hand. The caller says it is.
///
/// `type_of`: for a token not yet made (R185.2.a: it is played like a card of
/// its type).
///
/// TypeScript: `engine/src/layers.ts:2703` (`offHandGrantsFrom`).
pub fn off_hand_grants_from(state: &GameState, player_id: &PlayerId, card_id: &str, type_of: Option<&CardType>) -> Vec<Keyword> {
    let card_type: Option<CardType> = type_of.copied().or_else(|| state.cards.get(card_id).map(|c| c.r#type));
    let mut out: Vec<Keyword> = Vec::new();
    for permanent in state.permanents.values() {
        for ability in card_abilities(state, &permanent.card_id) {
            let Ability::Passive { modification, .. } = ability else { continue };
            let Modification::OffHandKeyword { keyword, card_type: wanted, .. } = &**modification else { continue };
            // R477.1.a — "friendly" is whoever controls Rek'Sai now.
            if controller_of(state, &permanent.card_id) != *player_id {
                continue;
            }
            if wanted.is_some() && *wanted != card_type {
                continue;
            }
            out.push(*keyword);
        }
    }
    out
}

/// Who holds `cardId` in a Facedown Zone, every card of a zone included (one
/// hidden beside the first: Bushwhack Trap, `facedownExtra`, R107.3.b.1).
fn facedown_holder(state: &GameState, card_id: &str) -> Option<PlayerId> {
    state
        .facedown
        .values()
        .chain(state.facedown_extra.iter().flat_map(|extra| extra.values().flatten()))
        .find(|entry| entry.card_id == card_id)
        .map(|entry| entry.controller)
}

/// Firelights' Hideout — "the next unit you play this turn has [Accelerate]":
/// what a player's waiting grant gives each unit they could play next, from
/// whichever zone (hand, Champion Zone, trash, banishment, Main Deck, Facedown
/// Zone). R711 hands back printed values off the board, so this is where the
/// grant reaches the card being paid for.
///
/// TypeScript: `engine/src/layers.ts:2730` (`nextUnitGrantsFor`).
pub(crate) fn next_unit_grants_for(state: &GameState, card_id: &str) -> Vec<Keyword> {
    if state.permanents.contains_key(card_id) || state.cards.get(card_id).map(|c| c.r#type) != Some(CardType::Unit) {
        return Vec::new();
    }
    if !state.modifiers.iter().any(|m| matches!(m.modification, Modification::NextUnitKeyword { .. })) {
        return Vec::new();
    }
    let mut holder: Option<PlayerId> = None;
    for id in &state.turn_order {
        let Some(seat) = state.players.get(pid_str(*id)) else { continue };
        if seat.hand.iter().any(|c| c == card_id)
            || seat.champion.as_deref() == Some(card_id)
            || seat.trash.iter().any(|c| c == card_id)
            || seat.banished.iter().any(|c| c == card_id)
            || seat.main_deck.iter().any(|c| c == card_id)
        {
            holder = Some(*id);
        }
    }
    if holder.is_none() {
        // Every card of a zone, one hidden beside the first included (Bushwhack
        // Trap, `facedownExtra`, R107.3.b.1, 2026-10-09).
        holder = facedown_holder(state, card_id);
    }
    match holder {
        None => Vec::new(),
        Some(holder) => next_unit_keywords(state, &holder),
    }
}

/// The keywords `playerId`'s next unit played this turn will have (Firelights' Hideout).
///
/// TypeScript: `engine/src/layers.ts:2758` (`nextUnitKeywords`).
pub fn next_unit_keywords(state: &GameState, player_id: &PlayerId) -> Vec<Keyword> {
    state
        .modifiers
        .iter()
        .filter_map(|m| match &m.modification {
            Modification::NextUnitKeyword { keyword, .. } if m.target_id == pid_str(*player_id) => Some(*keyword),
            _ => None,
        })
        .collect()
}

/// A card that is neither on the board nor in a hand — in a Champion Zone, a
/// trash, a Main Deck, banishment or a Facedown Zone — is one that can only be
/// played from somewhere other than a hand. Its holder's grants reach it.
///
/// TypeScript: `engine/src/layers.ts:2769` (`offHandKeywordsFor`).
pub(crate) fn off_hand_keywords_for(state: &GameState, card_id: &str) -> Vec<Keyword> {
    if state.permanents.contains_key(card_id) {
        return Vec::new();
    }
    let mut holder: Option<PlayerId> = None;
    for id in &state.turn_order {
        let Some(seat) = state.players.get(pid_str(*id)) else { continue };
        if seat.hand.iter().any(|c| c == card_id) {
            return Vec::new();
        }
        if seat.champion.as_deref() == Some(card_id)
            || seat.trash.iter().any(|c| c == card_id)
            || seat.banished.iter().any(|c| c == card_id)
            || seat.main_deck.iter().any(|c| c == card_id)
        {
            holder = Some(*id);
        }
    }
    if holder.is_none() {
        // Every card of a zone: a Bushwhack Trap lets one hold a second
        // (`facedownExtra`, R107.3.b.1, 2026-10-09).
        holder = facedown_holder(state, card_id);
    }
    match holder {
        None => Vec::new(),
        Some(holder) => off_hand_grants_from(state, &holder, card_id, None),
    }
}

/// What `playerId`'s permanents grant `cardId` while it is in their hand.
///
/// TypeScript: `engine/src/layers.ts:2791` (`handGrantsFrom`).
pub fn hand_grants_from(state: &GameState, player_id: &PlayerId, card_id: &str) -> Vec<Keyword> {
    let card = state.cards.get(card_id);
    let tags: &[Str] = card.and_then(|c| c.tags.as_deref()).unwrap_or(&[]);
    let mut out: Vec<Keyword> = Vec::new();
    // Every permanent printing a passive is among the passive sources, in board order.
    for entry in passive_sources(state).iter() {
        if !entry.on_board {
            continue;
        }
        for ability in entry.card.abilities.iter() {
            let Ability::Passive { modification, .. } = ability else { continue };
            let Modification::HandKeyword { keyword, tag, card_type, with_keyword, .. } = &**modification else { continue };
            // R477.1.a — "your" is whoever controls Jax or Jarvan now.
            if controller_of(state, &entry.source.card_id) != *player_id {
                continue;
            }
            // A grant that names nothing reaches nothing, rather than everything.
            if tag.is_none() && card_type.is_none() && with_keyword.is_none() {
                continue;
            }
            if let Some(tag) = tag {
                if !tags.contains(tag) {
                    continue;
                }
            }
            if card_type.is_some() && card.map(|c| c.r#type) != *card_type {
                continue;
            }
            // Jarvan IV, Martial Paragon — "gear **with [Deploy]**": printed (R711).
            if let Some(with_keyword) = with_keyword {
                if !card.is_some_and(|c| c.keywords.contains(with_keyword)) {
                    continue;
                }
            }
            out.push(*keyword);
        }
    }
    out
}

/// Whether a permanent is a Unit right now. The one place the Radiance
/// mechanics ask it: R830.1.b.3's "If this is not a unit, it is not recalled",
/// R323.6's recall of "non-Unit Gear", whether a gear at a battlefield moves as
/// a unit does (2026-10-09). A card has one `CardType` today, so this is the
/// printed type; an effect that makes a gear a unit as well (Lady of Clockwork)
/// teaches this function and those readers follow.
///
/// Heisho, Shell of the World — "Players ignore [Deflect] while paying for spells
/// and abilities choosing something here": true when any of `targets` stands at
/// such a battlefield (Vendetta FAQ, 2026-08-14).
///
/// TypeScript: `engine/src/layers.ts` (`deflectIgnoredFor`).
pub fn deflect_ignored_for(state: &GameState, targets: &[Str]) -> bool {
    targets.iter().any(|id| match state.permanents.get(id).map(|p| &p.location) {
        Some(Location::Battlefield { id: at }) => state.cards.get(at.as_str()).is_some_and(|card| {
            card.abilities.iter().any(|ability| matches!(ability, Ability::Passive { modification: m, .. } if matches!(**m, Modification::IgnoreDeflect { .. })))
        }),
        _ => false,
    })
}

/// TypeScript: `engine/src/layers.ts:2820` (`isUnit`).
pub fn is_unit(state: &GameState, card_id: &str) -> bool {
    let Some(card) = state.cards.get(card_id) else { return false };
    if card.r#type == CardType::Unit {
        return true;
    }
    // Lady of Clockwork — a gear on the board that has become a unit gear
    // (`becomeUnit`). Off the board it is its printed self again (R711, R124.1).
    if card.r#type != CardType::Gear || !state.permanents.contains_key(card_id) {
        return false;
    }
    // `unitGearsOf(state).has(cardId)`, without building the set.
    state
        .modifiers
        .iter()
        .any(|m| m.target_id == card_id && matches!(m.modification, Modification::BecomeUnit { .. }))
}

/// The gear that are units right now: every `becomeUnit` target.
///
/// TypeScript: `engine/src/layers.ts:2836` (`unitGearsOf`).
#[allow(dead_code)] // ported for parity; no Rust caller yet
pub(crate) fn unit_gears_of(state: &GameState) -> Seen {
    state
        .modifiers
        .iter()
        .filter(|m| matches!(m.modification, Modification::BecomeUnit { .. }))
        .map(|m| m.target_id.clone())
        .collect()
}
