//! `sim/deck.ts`: a deck as plain JSON by card id, one seat's copy of it,
//! deck legality, sideboarding, the random deck, and the deck search's operators
//! (`mutate`, `crossover`, `deckKey`, `diffDecks`, plan C1).
//!
//! Key order is semantic: `main` and `runes` decide the shuffle
//! (port/DETERMINISM.md section 5), so they are insertion-ordered maps, and a
//! key removed at zero and added back goes to the end, as in JavaScript.

use indexmap::{IndexMap, IndexSet};
use rb_core::{pick, shuffle, Rng};
use rb_data::{CardInstance, CardType, Deck, Domain, PlayerId};
use rb_engine::builders::basic_rune;
use rb_engine::deck::{copies, validate_deck};
use rb_engine::state::player_key;
use serde::{Deserialize, Serialize};

use crate::pool::{identity_of, is_signature, is_unique, within_identity, Pool};

/// `DeckSpec` (`sim/deck.ts`). Fields the file holds beyond these are ignored,
/// as TypeScript ignores them; `{ "deck": DeckSpec }` is read by
/// [`DeckSpec::from_json`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeckSpec {
    pub name: String,
    pub legend: String,
    /// Counted inside `main` too, as R103.2.a.1 counts it inside the 40.
    pub champion: String,
    pub main: IndexMap<String, i64>,
    pub battlefields: Vec<String>,
    pub runes: IndexMap<String, i64>,
    /// Tournament Rules 601.1.c: the registered sideboard. A single game never reads it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sideboard: Option<IndexMap<String, i64>>,
    /// R103.1 (2026-10-09), Neeko, Blending In's chosen legends.
    #[serde(rename = "extraLegends", default, skip_serializing_if = "Option::is_none")]
    pub extra_legends: Option<Vec<String>>,
}

pub const MAIN_SIZE: i64 = 40;
pub const SIDEBOARD_MAX: i64 = 10;
pub const RUNES: i64 = 12;

impl DeckSpec {
    /// A deck file: a `DeckSpec`, or `{ "deck": DeckSpec }` (`resolveDeck`).
    pub fn from_json(text: &str) -> Result<DeckSpec, String> {
        let raw: serde_json::Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let spec = match raw.get("deck") {
            Some(inner) => inner.clone(),
            None => raw,
        };
        serde_json::from_value(spec).map_err(|e| e.to_string())
    }

    pub fn load(path: impl AsRef<std::path::Path>) -> Result<DeckSpec, String> {
        let path = path.as_ref();
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        Self::from_json(&text).map_err(|e| format!("{}: {e}", path.display()))
    }
}

pub fn main_count(spec: &DeckSpec) -> i64 {
    spec.main.values().sum()
}

pub fn sideboard_count(spec: &DeckSpec) -> i64 {
    spec.sideboard.as_ref().map_or(0, |side| side.values().sum())
}

fn parse_domain(key: &str) -> Option<Domain> {
    serde_json::from_value(serde_json::Value::String(key.to_owned())).ok()
}

fn stamp(c: &CardInstance, seat: &str) -> CardInstance {
    let mut copy = c.clone();
    copy.id = format!("{seat}-{}", c.id).into();
    copy
}

/// One seat's copy of a spec, ids stamped per seat, so a mirror match is two
/// distinct sets of cards. Cards come back as `[legend, ...main, ...battlefields,
/// ...runes, ...extraLegends]`, which becomes `state.cards`' order.
pub fn instantiate(pool: &Pool, spec: &DeckSpec, seat: &PlayerId) -> (Deck, Vec<CardInstance>) {
    let seat_key = player_key(seat);
    let legend = stamp(pool.card(&spec.legend), seat_key);
    let mut main: Vec<CardInstance> = Vec::with_capacity(MAIN_SIZE as usize);
    for (id, &n) in &spec.main {
        if n > 0 {
            main.extend(copies(&stamp(pool.card(id), seat_key), n));
        }
    }
    let bfs: Vec<CardInstance> = spec.battlefields.iter().map(|id| stamp(pool.card(id), seat_key)).collect();
    let mut rune_cards: Vec<CardInstance> = Vec::with_capacity(RUNES as usize);
    for (d, &n) in &spec.runes {
        // TypeScript casts the key and builds a card of any domain; `validateSpec`
        // then reports it as outside the identity, and a game refuses it. `Domain`
        // cannot hold such a key, so its runes read as Fury here: the error
        // reported is the same, and no game starts from such a list.
        let domain = parse_domain(d).unwrap_or(Domain::Fury);
        for i in 0..n.max(0) {
            rune_cards.push(basic_rune(&format!("{seat_key}-{d}-{}", i + 1), &domain));
        }
    }
    // `copies` leaves a lone copy's id alone and suffixes several, so the
    // champion is whichever copy carries its id.
    let base = format!("{seat_key}-{}", spec.champion);
    let with_dash = format!("{base}-");
    let champion_id = main
        .iter()
        .find(|c| c.id == base)
        .or_else(|| main.iter().find(|c| c.id.starts_with(&with_dash)))
        .map_or_else(|| base.as_str().into(), |c| c.id);
    // R103.1 (2026-10-09): Neeko's chosen legends go into the game with the
    // deck while a card in this game's main deck asks for them. Registered
    // with Neeko only in the sideboard, they mean nothing to this game.
    let in_main: Vec<&str> = spec.main.iter().filter(|(_, &n)| n > 0).map(|(id, _)| id.as_str()).collect();
    let extra: Vec<CardInstance> = if legend_slots_in(pool, in_main) > 0 {
        spec.extra_legends.iter().flatten().filter(|id| pool.has(id)).map(|id| stamp(pool.card(id), seat_key)).collect()
    } else {
        Vec::new()
    };
    let deck = Deck {
        legend: legend.id.clone(),
        champion: champion_id,
        main_deck: main.iter().map(|c| c.id.clone()).collect(),
        rune_deck: rune_cards.iter().map(|c| c.id.clone()).collect(),
        battlefields: bfs.iter().map(|c| c.id.clone()).collect(),
        extra_legends: if extra.is_empty() { None } else { Some(extra.iter().map(|c| c.id.clone()).collect()) },
    };
    let mut cards = Vec::with_capacity(1 + main.len() + bfs.len() + rune_cards.len() + extra.len());
    cards.push(legend);
    cards.extend(main);
    cards.extend(bfs);
    cards.extend(rune_cards);
    cards.extend(extra);
    (deck, cards)
}

/// The most legends any of these cards lets a deck choose (Neeko, Blending In: 3).
fn legend_slots_in<'a>(pool: &Pool, ids: impl IntoIterator<Item = &'a str>) -> i64 {
    ids.into_iter().filter_map(|id| pool.get(id)).map(|c| c.legend_choices.unwrap_or(0)).max().unwrap_or(0).max(0)
}

/// How many extra legends this list may register: main deck and sideboard both count.
pub fn legend_slots(pool: &Pool, spec: &DeckSpec) -> i64 {
    let main = spec.main.iter().filter(|(_, &n)| n > 0).map(|(id, _)| id.as_str());
    let side = spec.sideboard.iter().flatten().filter(|(_, &n)| n > 0).map(|(id, _)| id.as_str());
    legend_slots_in(pool, main.chain(side))
}

/// R103.1 (2026-10-09), Neeko, Blending In: "choose up to 3 different legends
/// in addition to your starting legend". Checked against the registered list,
/// sideboard included, which the engine's deck (one game's) cannot see.
fn extra_legend_errors(pool: &Pool, spec: &DeckSpec) -> Vec<String> {
    let extra: &[String] = spec.extra_legends.as_deref().unwrap_or(&[]);
    if extra.is_empty() {
        return Vec::new();
    }
    let mut errors = Vec::new();
    for id in extra {
        match pool.get(id) {
            None => errors.push(format!("unknownCard:{id}")),
            Some(c) if c.r#type != CardType::Legend => errors.push("extraLegendNotALegend".to_owned()),
            Some(_) => {}
        }
    }
    let names: Vec<&str> = std::iter::once(&spec.legend).chain(extra).map(|id| pool.get(id).map_or(id.as_str(), |c| c.name.as_str())).collect();
    let distinct: IndexSet<&str> = names.iter().copied().collect();
    if distinct.len() != names.len() {
        errors.push("duplicateExtraLegend".to_owned());
    }
    if extra.len() as i64 > legend_slots(pool, spec) {
        errors.push("tooManyExtraLegends".to_owned());
    }
    errors
}

/// Up to `legendSlots` legends for a list that asks for them (none for one
/// that does not): distinct names, none the deck's own legend. A list that
/// already has its choice keeps it, trimmed to what it may hold.
pub fn sync_extra_legends(pool: &Pool, spec: &mut DeckSpec, r: &mut Rng) {
    let slots = legend_slots(pool, spec);
    if slots == 0 {
        spec.extra_legends = None;
        return;
    }
    if let Some(extra) = spec.extra_legends.as_mut().filter(|e| !e.is_empty()) {
        extra.truncate(slots as usize);
        return;
    }
    let mut seen: IndexSet<&str> = IndexSet::new();
    seen.insert(pool.card(&spec.legend).name.as_str());
    let mut chosen = Vec::new();
    let legends: Vec<&CardInstance> = pool.cards().iter().filter(|c| c.r#type == CardType::Legend && !pool.is_banned(c)).collect();
    for c in shuffle(&legends, r) {
        if chosen.len() as i64 >= slots {
            break;
        }
        if !seen.insert(c.name.as_str()) {
            continue;
        }
        chosen.push(c.id.to_string());
    }
    spec.extra_legends = Some(chosen);
}

/// Everything wrong with a spec: the engine's R103 checks, plus Domain Identity
/// (R103.1.b) which the engine deliberately leaves to its callers, and the
/// exact-40 size the search holds itself to.
pub fn validate_spec(pool: &Pool, spec: &DeckSpec) -> Vec<String> {
    let mut errors = Vec::new();
    let ids = std::iter::once(&spec.legend)
        .chain(std::iter::once(&spec.champion))
        .chain(spec.main.keys())
        .chain(spec.battlefields.iter())
        .chain(spec.extra_legends.iter().flatten());
    for id in ids {
        if !pool.has(id) {
            errors.push(format!("unknownCard:{id}"));
        }
    }
    if !errors.is_empty() {
        return errors;
    }
    let legend = pool.card(&spec.legend);
    let identity = identity_of(legend);
    for (id, &n) in &spec.main {
        if n > 0 && !within_identity(pool.card(id), identity) {
            errors.push(format!("outsideDomainIdentity:{id}"));
        }
    }
    for (d, &n) in &spec.runes {
        if n > 0 && !parse_domain(d).is_some_and(|domain| identity.contains(&domain)) {
            errors.push(format!("runeOutsideIdentity:{d}"));
        }
    }
    let size = main_count(spec);
    if size != MAIN_SIZE {
        errors.push(format!("mainDeckSize:{size}"));
    }
    if spec.main.get(&spec.champion).copied().unwrap_or(0) < 1 {
        errors.push("championNotInMain".to_owned());
    }
    let (deck, cards) = instantiate(pool, spec, &PlayerId::P1);
    let by_id: rb_data::IndexMap<rb_data::Str, CardInstance> = cards.into_iter().map(|c| (c.id, c)).collect();
    for e in validate_deck(&deck, &by_id, None) {
        errors.push(serde_json::to_value(e).expect("a deck error serializes").as_str().expect("a deck error is a string").to_owned());
    }
    errors.extend(sideboard_errors(pool, spec));
    errors.extend(extra_legend_errors(pool, spec));
    // The engine reports the extra legends of a main deck holding Neeko too.
    let distinct: IndexSet<String> = errors.into_iter().collect();
    distinct.into_iter().collect()
}

/// Tournament Rules 601.1.c: a sideboard is 10 or fewer cards (601.1.c.1), Main
/// Deck cards only (601.1.c.2), and copy limits count the main deck and
/// sideboard together (601.1.c.3). Signature cards share their limit of three
/// the same way.
pub fn sideboard_errors(pool: &Pool, spec: &DeckSpec) -> Vec<String> {
    let side: Vec<(&String, i64)> = spec.sideboard.iter().flatten().filter(|(_, &n)| n > 0).map(|(id, &n)| (id, n)).collect();
    if side.is_empty() {
        return Vec::new();
    }
    let mut errors = Vec::new();
    let identity = identity_of(pool.card(&spec.legend));
    let mut signatures = signature_count(pool, spec);
    for (id, n) in side {
        let Some(c) = pool.get(id) else {
            errors.push(format!("unknownCard:{id}"));
            continue;
        };
        if !matches!(c.r#type, CardType::Unit | CardType::Spell | CardType::Gear) {
            errors.push(format!("sideboardNotMainDeckCard:{id}"));
        }
        if !within_identity(c, identity) {
            errors.push(format!("outsideDomainIdentity:{id}"));
        }
        if pool.is_banned(c) {
            errors.push(format!("bannedCard:{id}"));
        }
        if spec.main.get(id).copied().unwrap_or(0).saturating_add(n) > copy_cap(c) {
            errors.push(format!("tooManyCopiesWithSideboard:{id}"));
        }
        if is_signature(c) {
            signatures += n;
        }
    }
    if signatures > 3 {
        errors.push("tooManySignaturesWithSideboard".to_owned());
    }
    let count = sideboard_count(spec);
    if count > SIDEBOARD_MAX {
        errors.push(format!("sideboardSize:{count}"));
    }
    errors
}

/// Tournament Rules 403.4: between games of a Match, sideboard cards are
/// exchanged one for one with Main Deck cards, and the Chosen Champion may
/// change to another legal one (403.4.a). `swaps` are `(in, out)` pairs applied
/// to the *registered* list, so each game starts from the same 48 cards. On any
/// error the registered list comes back unchanged, with the errors.
pub fn sideboarded(pool: &Pool, registered: &DeckSpec, swaps: &[(String, String)], champion: Option<&str>) -> (DeckSpec, Vec<String>) {
    let mut spec = registered.clone();
    let mut side = spec.sideboard.clone().unwrap_or_default();
    let mut errors = Vec::new();
    for (into, out) in swaps {
        if side.get(into).copied().unwrap_or(0) < 1 {
            errors.push(format!("notInSideboard:{into}"));
        } else if spec.main.get(out).copied().unwrap_or(0) < 1 {
            errors.push(format!("notInMainDeck:{out}"));
        } else {
            let left = side[into] - 1;
            side.insert(into.clone(), left);
            if left == 0 {
                side.shift_remove(into);
            }
            *side.entry(out.clone()).or_insert(0) += 1;
            remove(&mut spec, out);
            add(&mut spec, into);
        }
    }
    spec.sideboard = Some(side);
    if let Some(champion) = champion {
        spec.champion = champion.to_owned();
    }
    if !errors.is_empty() {
        return (registered.clone(), errors);
    }
    let invalid = validate_spec(pool, &spec);
    if invalid.is_empty() {
        (spec, Vec::new())
    } else {
        (registered.clone(), invalid)
    }
}

/// Spiderling: "your deck can have any number of cards named Spiderling".
pub(crate) fn copy_cap(c: &CardInstance) -> i64 {
    if c.any_number_in_deck.is_some() {
        return i64::MAX;
    }
    if is_unique(c) {
        1
    } else {
        3
    }
}

fn signature_count(pool: &Pool, spec: &DeckSpec) -> i64 {
    spec.main.iter().filter(|(id, _)| is_signature(pool.card(id))).map(|(_, &n)| n).sum()
}

fn can_add(pool: &Pool, spec: &DeckSpec, c: &CardInstance) -> bool {
    if spec.main.get(c.id.as_str()).copied().unwrap_or(0) >= copy_cap(c) {
        return false;
    }
    if is_signature(c) && signature_count(pool, spec) >= 3 {
        return false;
    }
    true
}

fn add(spec: &mut DeckSpec, id: &str) {
    *spec.main.entry(id.to_owned()).or_insert(0) += 1;
}

fn remove(spec: &mut DeckSpec, id: &str) {
    let n = spec.main.get(id).copied().unwrap_or(0) - 1;
    if n <= 0 {
        spec.main.shift_remove(id);
    } else {
        spec.main.insert(id.to_owned(), n);
    }
}

/// Top a deck up to 40 with random legal cards, leaning toward more copies of what's there.
fn fill(pool: &Pool, spec: &mut DeckSpec, r: &mut Rng) {
    let eligible = pool.eligible_main(pool.card(&spec.legend));
    let mut guard = 0;
    while main_count(spec) < MAIN_SIZE && guard < 2000 {
        guard += 1;
        // `inDeck.length > 0 && r() < 0.5`: no draw for an empty list.
        let from_deck = !spec.main.is_empty() && r.next_f64() < 0.5;
        let c: &CardInstance = if from_deck {
            let i = r.below(spec.main.len());
            pool.card(spec.main.get_index(i).expect("an index below the length").0)
        } else {
            *pick(&eligible, r)
        };
        if can_add(pool, spec, c) {
            add(spec, &c.id);
        }
    }
}

/// A random legal deck (`randomDeck`), drawing from `r` in the TypeScript's
/// order: Legend (unless given), champion, the rune split, the battlefields,
/// the breadth cards and how many of them, then the fill.
pub fn random_deck(pool: &Pool, r: &mut Rng, legend_id: Option<&str>) -> DeckSpec {
    let legend: &CardInstance = match legend_id {
        Some(id) => pool.card(id),
        None => *pick(&pool.legends(), r),
    };
    let champion: &CardInstance = *pick(&pool.eligible_champions(legend), r);
    let identity = identity_of(legend);
    let first = 4 + r.below(5) as i64;
    let battlefields: Vec<String> = shuffle(&pool.battlefields(), r).into_iter().take(3).map(|b| b.id.to_string()).collect();
    let domain_key = |d: &Domain| rb_engine::state::domain_key(d).to_owned();
    let mut runes = IndexMap::new();
    let one = domain_key(&identity[0]);
    let other = identity.get(1).map_or_else(|| one.clone(), domain_key);
    runes.insert(one, first);
    // With one domain the second key lands on the first, and its count stands.
    runes.insert(other, RUNES - first);
    let mut main = IndexMap::new();
    main.insert(champion.id.to_string(), 1);
    let mut spec = DeckSpec {
        name: format!("{} (random)", legend.name),
        legend: legend.id.to_string(),
        champion: champion.id.to_string(),
        main,
        battlefields,
        runes,
        sideboard: None,
        extra_legends: None,
    };
    // Distinct names first, so a random list has some breadth before depth.
    // `shuffle(...)` is evaluated before the `.slice` argument draws.
    let shuffled = shuffle(&pool.eligible_main(legend), r);
    let take = 12 + r.below(6);
    for c in shuffled.into_iter().take(take) {
        if can_add(pool, &spec, c) {
            add(&mut spec, &c.id);
        }
    }
    fill(pool, &mut spec, r);
    // Neeko, Blending In in the list: choose its legends (R103.1, 2026-10-09).
    sync_extra_legends(pool, &mut spec, r);
    spec
}

/// `Mutation`: what changed, so a log can say why a lineage improved ("-1 Gust +1 Defy").
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mutation {
    pub kind: String,
    pub detail: String,
}

/// One small legal edit (`mutate`). Returns the copy and what changed.
pub fn mutate(pool: &Pool, parent: &DeckSpec, r: &mut Rng) -> (DeckSpec, Mutation) {
    let (mut spec, mutation) = mutate_once(pool, parent, r);
    // A swap that brings Neeko in chooses its legends; one that takes the last
    // copy out drops them (R103.1, 2026-10-09).
    sync_extra_legends(pool, &mut spec, r);
    (spec, mutation)
}

fn mutate_once(pool: &Pool, parent: &DeckSpec, r: &mut Rng) -> (DeckSpec, Mutation) {
    let mut spec = parent.clone();
    let legend = pool.card(&spec.legend);
    let roll = r.next_f64();
    let done = |kind: &str, detail: String| Mutation { kind: kind.to_owned(), detail };

    if roll < 0.72 {
        let times = 1 + (r.next_f64() * r.next_f64() * 3.0).floor() as usize;
        let mut changes = Vec::new();
        for _ in 0..times {
            let removable: Vec<String> = spec.main.iter().filter(|(id, &n)| **id != spec.champion || n > 1).map(|(id, _)| id.clone()).collect();
            let out = pick(&removable, r).clone();
            remove(&mut spec, &out);
            let eligible = pool.eligible_main(legend);
            let options: Vec<&&CardInstance> = eligible.iter().filter(|c| c.id != out.as_str() && can_add(pool, &spec, c)).collect();
            if options.is_empty() {
                add(&mut spec, &out);
                continue;
            }
            let in_card = **pick(&options, r);
            add(&mut spec, &in_card.id);
            changes.push(format!("-{} +{}", pool.card(&out).name, in_card.name));
        }
        return (spec, done("swap", changes.join("; ")));
    }
    let identity = identity_of(legend);
    if roll < 0.84 && identity.len() == 2 {
        let a = rb_engine::state::domain_key(&identity[0]);
        let b = rb_engine::state::domain_key(&identity[1]);
        let delta = if r.next_f64() < 0.5 { 1 } else { -1 };
        let na = (RUNES - 2).min(2.max(spec.runes.get(a).copied().unwrap_or(0) + delta));
        let mut runes = IndexMap::new();
        runes.insert(a.to_owned(), na);
        runes.insert(b.to_owned(), RUNES - na);
        spec.runes = runes;
        return (spec, done("runes", format!("{a} {na} / {b} {}", RUNES - na)));
    }
    if roll < 0.94 {
        let battlefields = pool.battlefields();
        let unused: Vec<&&CardInstance> = battlefields.iter().filter(|b| !spec.battlefields.iter().any(|id| b.id == id.as_str())).collect();
        let slot = r.below(3);
        let before = pool.card(&spec.battlefields[slot]).name;
        let after = **pick(&unused, r);
        spec.battlefields[slot] = after.id.to_string();
        return (spec, done("battlefield", format!("-{before} +{}", after.name)));
    }
    let eligible = pool.eligible_champions(legend);
    let champions: Vec<&&CardInstance> = eligible.iter().filter(|c| c.id != spec.champion.as_str()).collect();
    if !champions.is_empty() {
        let next = **pick(&champions, r);
        spec.champion = next.id.to_string();
        if spec.main.get(next.id.as_str()).copied().unwrap_or(0) == 0 {
            let others: Vec<String> = spec.main.keys().filter(|id| id.as_str() != next.id.as_str()).cloned().collect();
            let out = pick(&others, r).clone();
            remove(&mut spec, &out);
            add(&mut spec, &next.id);
        }
        return (spec, done("champion", format!("champion -> {}", next.name)));
    }
    mutate_once(pool, parent, r)
}

/// `crossover`: uniform crossover of two same-Legend parents, repaired to 40.
pub fn crossover(pool: &Pool, a: &DeckSpec, b: &DeckSpec, r: &mut Rng) -> DeckSpec {
    let mut child = if r.next_f64() < 0.5 { a.clone() } else { b.clone() };
    if a.legend != b.legend {
        return child;
    }
    child.main = IndexMap::new();
    child.main.insert(child.champion.clone(), 1);
    let ids: IndexSet<&String> = a.main.keys().chain(b.main.keys()).collect();
    let ids: Vec<&String> = ids.into_iter().collect();
    for id in shuffle(&ids, r) {
        let n = if r.next_f64() < 0.5 { a.main.get(id).copied().unwrap_or(0) } else { b.main.get(id).copied().unwrap_or(0) };
        let mut i = 0;
        while i < n && main_count(&child) < MAIN_SIZE {
            if can_add(pool, &child, pool.card(id)) {
                add(&mut child, id);
            }
            i += 1;
        }
    }
    fill(pool, &mut child, r);
    sync_extra_legends(pool, &mut child, r);
    child
}

/// JavaScript's default sort: by UTF-16 code unit.
fn js_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `deckKey`: a stable fingerprint, so identical decks found twice are recognised.
/// Ids sort with `localeCompare`, which for the alphabet ids use (lower-case letters,
/// digits, hyphens) is byte order; `tests/deck.rs` checks every id is in it.
pub fn deck_key(spec: &DeckSpec) -> String {
    let mut main: Vec<(&String, i64)> = spec.main.iter().filter(|(_, &n)| n > 0).map(|(id, &n)| (id, n)).collect();
    main.sort_by(|x, y| x.0.cmp(y.0));
    let main: Vec<String> = main.iter().map(|(id, n)| format!("{id}x{n}")).collect();
    // `Object.entries(...).sort()` compares each pair as the text "key,count".
    let mut runes: Vec<(String, String)> = spec.runes.iter().map(|(d, n)| (format!("{d},{n}"), format!("{d}{n}"))).collect();
    runes.sort_by(|x, y| js_cmp(&x.0, &y.0));
    let runes: Vec<String> = runes.into_iter().map(|(_, text)| text).collect();
    let mut battlefields = spec.battlefields.clone();
    battlefields.sort_by(|x, y| js_cmp(x, y));
    // Neeko's chosen legends make a different list; a list without them keeps its old key.
    let extra = match spec.extra_legends.as_ref().filter(|e| !e.is_empty()) {
        Some(extra) => {
            let mut sorted = extra.clone();
            sorted.sort_by(|x, y| js_cmp(x, y));
            format!("|legends:{}", sorted.join(","))
        }
        None => String::new(),
    };
    format!("{}|{}|{}|{}|{}{extra}", spec.legend, spec.champion, battlefields.join(","), runes.join(""), main.join(","))
}

/// `diffDecks`: the card-by-card difference between two lists, e.g. "+2 Defy, -1 Gust".
pub fn diff_decks(pool: &Pool, from: &DeckSpec, to: &DeckSpec) -> String {
    let ids: IndexSet<&String> = from.main.keys().chain(to.main.keys()).collect();
    let mut parts = Vec::new();
    for id in ids {
        let d = to.main.get(id).copied().unwrap_or(0) - from.main.get(id).copied().unwrap_or(0);
        if d != 0 {
            parts.push(format!("{}{d} {}", if d > 0 { "+" } else { "" }, pool.card(id).name));
        }
    }
    parts.sort_by(|x, y| js_cmp(x, y));
    parts.join(", ")
}
