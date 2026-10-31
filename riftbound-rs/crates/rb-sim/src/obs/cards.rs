//! What never changes about a card: the static table Python reads once
//! (`rb_py.card_table()`), and the effect encoding (plan/PLAN.md B3).
//!
//! **The effect encoding** flattens an ability tree, the same data as
//! `port/cards.json`, into a short sequence of tokens. It walks the JSON form of
//! the typed `rb-data` tree, so a new ability shape needs no change here. A token
//! is one of:
//!
//! - `key=value` for a string: `op=dealDamage`, `kind=triggered`, `tag=Mech`;
//! - `key` then a number bucket (`#3`, `#20+`, ...) for a number;
//! - `key` alone for `true`, `key=false` for `false`, nothing for null;
//! - `key:` for an object, whose fields follow one level deeper;
//! - `<ab>` before each ability, `<attach>` before a gear's attachment text.
//!
//! A token packs its vocabulary id in the low 12 bits and its depth (capped at 7)
//! in the 3 bits above them. The vocabulary is every token any card, rune or token
//! template uses, sorted, so the same data gives the same ids; a network keeps the
//! strings and remaps by name when cards are added (`port/OBS.md`).

use std::collections::{BTreeSet, HashMap};
use std::sync::OnceLock;

use rb_data::{Ability, CardInstance, CardsFile, CardType, Domain, FxBuild, GameState, Keyword, Str, Supertype};
use serde_json::Value;

/// Row 0 of the table is nothing at all.
pub const CARD_NONE: i16 = 0;
/// Row 1: a card whose identity this seat must not know.
pub const CARD_HIDDEN: i16 = 1;
/// Row 2: a name the table does not hold (a card added without re-exporting).
pub const CARD_UNKNOWN: i16 = 2;
const FIRST_CARD: usize = 3;

/// Effect tokens kept for a card's printed abilities. Longer cards are cut.
pub const CARD_EFFECT_LEN: usize = 96;

pub const TOK_PAD: i16 = 0;
const TOK_UNKNOWN: &str = "<unk>";
const ID_BITS: u32 = 12;
const MAX_DEPTH: u16 = 7;

/// Keywords in bit order: the masks in the table and on card tokens use it.
pub const KEYWORDS: [Keyword; 20] = [
    Keyword::Reaction,
    Keyword::Action,
    Keyword::Ganking,
    Keyword::Tank,
    Keyword::Backline,
    Keyword::Assault,
    Keyword::Shield,
    Keyword::Temporary,
    Keyword::Ambush,
    Keyword::Hidden,
    Keyword::Accelerate,
    Keyword::Deflect,
    Keyword::Hunt,
    Keyword::Disarm,
    Keyword::Weaponmaster,
    Keyword::QuickDraw,
    Keyword::Vision,
    Keyword::Unique,
    Keyword::Uncounterable,
    Keyword::Deploy,
];

pub const DOMAINS: [Domain; 6] = [Domain::Fury, Domain::Calm, Domain::Mind, Domain::Body, Domain::Chaos, Domain::Order];

pub const CARD_TYPES: [CardType; 6] = [CardType::Unit, CardType::Spell, CardType::Gear, CardType::Battlefield, CardType::Legend, CardType::Rune];

pub fn keyword_mask(list: &[Keyword]) -> u32 {
    list.iter().fold(0u32, |mask, k| mask | KEYWORDS.iter().position(|x| x == k).map_or(0, |i| 1 << i))
}

pub fn domain_index(d: Domain) -> usize {
    DOMAINS.iter().position(|x| *x == d).expect("every domain is listed")
}

/// The columns of the static table, per card.
pub mod col {
    pub const NAMES: &[&str] = &[
        "name", "type", "energy", "power", "any_power", "power_fury", "power_calm", "power_mind", "power_body", "power_chaos", "power_order", "might", "domain_mask", "champion", "signature", "token", "keyword_lo",
        "keyword_hi", "assault", "shield", "deflect", "hunt", "disarm", "attach_might", "n_abilities", "effect_len",
    ];
    pub const COUNT: usize = 26;
    pub const NAME: usize = 0;
    pub const TYPE: usize = 1;
    pub const ENERGY: usize = 2;
    pub const POWER: usize = 3;
    pub const ANY_POWER: usize = 4;
    pub const POWER_DOMAIN: usize = 5;
    pub const MIGHT: usize = 11;
    pub const DOMAIN_MASK: usize = 12;
    pub const CHAMPION: usize = 13;
    pub const SIGNATURE: usize = 14;
    pub const TOKEN: usize = 15;
    pub const KEYWORD_LO: usize = 16;
    pub const KEYWORD_HI: usize = 17;
    pub const ASSAULT: usize = 18;
    pub const SHIELD: usize = 19;
    pub const DEFLECT: usize = 20;
    pub const HUNT: usize = 21;
    pub const DISARM: usize = 22;
    pub const ATTACH_MIGHT: usize = 23;
    pub const N_ABILITIES: usize = 24;
    pub const EFFECT_LEN: usize = 25;
}

/// A number's bucket: exact to 10, then coarse. Its text is the vocabulary entry.
fn bucket(n: i64) -> String {
    match n {
        i64::MIN..=-4 => "#-4-".to_owned(),
        -3..=10 => format!("#{n}"),
        11..=15 => "#11+".to_owned(),
        16..=30 => "#16+".to_owned(),
        31..=100 => "#31+".to_owned(),
        _ => "#101+".to_owned(),
    }
}

/// Hand each token of a JSON tree to `emit`, with its depth.
fn walk(map: &serde_json::Map<String, Value>, depth: u16, emit: &mut impl FnMut(&str, u16)) {
    for (key, value) in map {
        walk_value(key, value, depth, emit);
    }
}

fn walk_value(key: &str, value: &Value, depth: u16, emit: &mut impl FnMut(&str, u16)) {
    match value {
        Value::Null => {}
        Value::Bool(true) => emit(key, depth),
        Value::Bool(false) => emit(&format!("{key}=false"), depth),
        Value::Number(n) => {
            emit(key, depth);
            emit(&bucket(n.as_i64().unwrap_or(0)), depth);
        }
        Value::String(s) => emit(&format!("{key}={s}"), depth),
        Value::Array(items) => {
            for item in items {
                walk_value(key, item, depth, emit);
            }
        }
        Value::Object(inner) => {
            emit(&format!("{key}:"), depth);
            walk(inner, depth + 1, emit);
        }
    }
}

/// The tokens of a card's printed text, in order.
fn card_tokens(card: &CardInstance, emit: &mut impl FnMut(&str, u16)) {
    for ability in card.abilities.iter() {
        emit("<ab>", 0);
        let value = serde_json::to_value(ability).expect("an ability serializes");
        if let Value::Object(map) = &value {
            walk(map, 1, emit);
        }
    }
    if let Some(attachment) = &card.attachment {
        emit("<attach>", 0);
        let value = serde_json::to_value(attachment).expect("an attachment serializes");
        if let Value::Object(map) = &value {
            walk(map, 1, emit);
        }
    }
}

fn clamp16(n: i64) -> i16 {
    n.clamp(i64::from(i16::MIN), i64::from(i16::MAX)) as i16
}

/// The static table: one row per card the game can hold, by name.
pub struct ObsCards {
    /// `[n_cards, col::COUNT]`, row-major.
    pub stats: Vec<i16>,
    /// `[n_cards, CARD_EFFECT_LEN]`, row-major, packed tokens.
    pub effects: Vec<i16>,
    /// Each row's card id, then name. Rows 0 to 2 are `<none>`, `<hidden>`, `<unknown>`.
    pub ids: Vec<String>,
    pub names: Vec<String>,
    /// The effect vocabulary, by id. Id 0 is padding, id 1 unknown.
    pub vocab: Vec<String>,
    /// Tags, sorted: `card_tags` holds up to 4 per card, 1-based.
    pub tag_vocab: Vec<String>,
    /// `[n_cards, 4]`, row-major.
    pub card_tags: Vec<i16>,
    by_name: HashMap<Str, i16, FxBuild>,
    by_text: HashMap<String, i16>,
    vocab_ids: HashMap<String, i16>,
    /// Longest text before any cut, and how many cards were cut: `port/OBS.md`.
    pub longest_effect: usize,
    pub cards_cut: usize,
    pub cards_cut_names: Vec<String>,
}

impl ObsCards {
    pub fn standard() -> &'static ObsCards {
        static TABLE: OnceLock<ObsCards> = OnceLock::new();
        TABLE.get_or_init(|| {
            let file = CardsFile::from_json(include_str!("../../../../../port/cards.json")).expect("the built-in card data loads");
            ObsCards::build(&file)
        })
    }

    pub fn build(file: &CardsFile) -> ObsCards {
        // By id, so the table does not depend on the pool's order.
        let mut all: Vec<&CardInstance> = file.cards.iter().chain(file.runes.values()).chain(file.tokens.values()).chain(file.battlefield_tokens.values()).collect();
        all.sort_by(|a, b| a.id.as_str().cmp(b.id.as_str()));
        let mut seen = std::collections::HashSet::new();
        all.retain(|c| seen.insert(c.name));

        let mut vocab_set: BTreeSet<String> = BTreeSet::new();
        let mut tag_set: BTreeSet<String> = BTreeSet::new();
        for card in &all {
            card_tokens(card, &mut |t, _| {
                vocab_set.insert(t.to_owned());
            });
            for tag in card.tags.iter().flatten() {
                tag_set.insert(tag.to_string());
            }
        }
        let mut vocab = vec!["<pad>".to_owned(), TOK_UNKNOWN.to_owned()];
        vocab.extend(vocab_set);
        assert!(vocab.len() < (1 << ID_BITS), "the effect vocabulary has outgrown its {ID_BITS} bits: {}", vocab.len());
        let vocab_ids: HashMap<String, i16> = vocab.iter().enumerate().map(|(i, t)| (t.clone(), i as i16)).collect();
        let tag_vocab: Vec<String> = tag_set.into_iter().collect();
        let tag_ids: HashMap<&str, i16> = tag_vocab.iter().enumerate().map(|(i, t)| (t.as_str(), i as i16 + 1)).collect();

        let n = FIRST_CARD + all.len();
        let mut stats = vec![0i16; n * col::COUNT];
        let mut effects = vec![TOK_PAD; n * CARD_EFFECT_LEN];
        let mut card_tags = vec![0i16; n * 4];
        let mut ids = vec!["<none>".to_owned(), "<hidden>".to_owned(), "<unknown>".to_owned()];
        let mut names = ids.clone();
        let mut by_name: HashMap<Str, i16, FxBuild> = HashMap::default();
        let mut by_text = HashMap::new();
        let (mut longest, mut cards_cut, mut cards_cut_names) = (0usize, 0usize, Vec::new());
        for (i, card) in all.iter().enumerate() {
            let row = FIRST_CARD + i;
            ids.push(card.id.to_string());
            names.push(card.name.to_string());
            by_name.insert(card.name, row as i16);
            by_text.insert(card.name.to_string(), row as i16);
            let s = &mut stats[row * col::COUNT..(row + 1) * col::COUNT];
            s[col::NAME] = row as i16;
            s[col::TYPE] = CARD_TYPES.iter().position(|t| *t == card.r#type).map_or(0, |p| p as i16 + 1);
            s[col::ENERGY] = clamp16(card.cost.energy);
            s[col::ANY_POWER] = clamp16(card.cost.any_power);
            let mut total_power = card.cost.any_power;
            for (domain, amount) in &card.cost.power {
                total_power += *amount;
                if let Some(at) = DOMAINS.iter().position(|d| rb_engine::state::domain_key(d) == domain.as_str()) {
                    s[col::POWER_DOMAIN + at] = clamp16(*amount);
                }
            }
            s[col::POWER] = clamp16(total_power);
            s[col::MIGHT] = clamp16(card.might.unwrap_or(0));
            s[col::DOMAIN_MASK] = card.domains.iter().flatten().fold(0i16, |mask, d| mask | (1 << domain_index(*d)));
            s[col::CHAMPION] = i16::from(card.supertypes.as_ref().is_some_and(|x| x.contains(&Supertype::Champion)));
            s[col::SIGNATURE] = i16::from(card.supertypes.as_ref().is_some_and(|x| x.contains(&Supertype::Signature)));
            s[col::TOKEN] = i16::from(card.is_token.is_some());
            let mask = keyword_mask(&card.keywords);
            s[col::KEYWORD_LO] = (mask & 0xffff) as u16 as i16;
            s[col::KEYWORD_HI] = (mask >> 16) as u16 as i16;
            s[col::ASSAULT] = clamp16(card.assault.unwrap_or(0));
            s[col::SHIELD] = clamp16(card.shield.unwrap_or(0));
            s[col::DEFLECT] = clamp16(card.deflect.unwrap_or(0));
            s[col::HUNT] = clamp16(card.hunt.unwrap_or(0));
            s[col::DISARM] = clamp16(card.disarm.unwrap_or(0));
            s[col::ATTACH_MIGHT] = card.attachment.as_ref().map_or(0, |a| clamp16(a.might_bonus.unwrap_or(0)));
            s[col::N_ABILITIES] = clamp16(card.abilities.len() as i64);
            let mut len = 0usize;
            let tokens = &mut effects[row * CARD_EFFECT_LEN..(row + 1) * CARD_EFFECT_LEN];
            card_tokens(card, &mut |t, depth| {
                if len < CARD_EFFECT_LEN {
                    tokens[len] = pack(vocab_ids[t], depth);
                }
                len += 1;
            });
            longest = longest.max(len);
            if len > CARD_EFFECT_LEN {
                cards_cut += 1;
                cards_cut_names.push(format!("{} ({len})", card.name));
            }
            stats[row * col::COUNT + col::EFFECT_LEN] = clamp16(len.min(CARD_EFFECT_LEN) as i64);
            for (slot, tag) in card.tags.iter().flatten().take(4).enumerate() {
                card_tags[row * 4 + slot] = tag_ids[tag.as_str()];
            }
        }
        ObsCards { stats, effects, ids, names, vocab, tag_vocab, card_tags, by_name, by_text, vocab_ids, longest_effect: longest, cards_cut, cards_cut_names }
    }

    pub fn len(&self) -> usize {
        self.ids.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// The table row of a card as it stands in this game (`state.cards`): a
    /// battlefield the Brush replaced reads as the Brush.
    pub fn row_of(&self, state: &GameState, id: &str) -> i16 {
        match state.cards.get(id) {
            Some(card) => self.row_of_name(card.name),
            None => CARD_UNKNOWN,
        }
    }

    pub fn row_of_name(&self, name: Str) -> i16 {
        self.by_name.get(&name).copied().unwrap_or(CARD_UNKNOWN)
    }

    /// A row by name text, for a caller that has no interned name.
    pub fn row_by_text(&self, name: &str) -> i16 {
        self.by_text.get(name).copied().unwrap_or(CARD_UNKNOWN)
    }

    pub fn stat(&self, row: i16, column: usize) -> i16 {
        self.stats[row as usize * col::COUNT + column]
    }

    /// The name's vocabulary size: `names.len()`, rows 0 to 2 included.
    pub fn vocab_id(&self, token: &str) -> i16 {
        self.vocab_ids.get(token).copied().unwrap_or(1)
    }

    /// One ability, as tokens, written into `out`: padded with `TOK_PAD`, cut to
    /// fit. What a card gains in play and what waits on the chain go through
    /// here. A token the table never saw reads as unknown, not as a failure.
    pub fn encode_ability(&self, ability: &impl serde::Serialize, out: &mut [i16]) -> usize {
        let value = serde_json::to_value(ability).expect("an ability serializes");
        let mut len = 0usize;
        let mut emit = |t: &str, depth: u16| {
            if len < out.len() {
                out[len] = pack(self.vocab_id(t), depth);
            }
            len += 1;
        };
        emit("<ab>", 0);
        if let Value::Object(map) = &value {
            walk(map, 1, &mut emit);
        }
        len.min(out.len())
    }

    /// Has this card, as it stands in play, any abilities it does not print?
    /// Compared by value, so a copied list costs a walk only when it really differs.
    pub fn gained<'a>(printed: &[Ability], current: &'a [Ability]) -> Vec<&'a Ability> {
        current.iter().filter(|a| !printed.contains(a)).collect()
    }
}

pub fn pack(id: i16, depth: u16) -> i16 {
    (id as u16 | (depth.min(MAX_DEPTH) << ID_BITS)) as i16
}

/// The vocabulary id of a packed token.
pub fn token_id(packed: i16) -> i16 {
    ((packed as u16) & ((1 << ID_BITS) - 1)) as i16
}

/// The depth of a packed token.
pub fn token_depth(packed: i16) -> u16 {
    (packed as u16) >> ID_BITS
}
