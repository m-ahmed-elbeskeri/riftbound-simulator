//! Riftbound card data for the Rust port (plan/PLAN.md, milestone A2).
//!
//! - [`generated`]: the card types, generated from the TypeScript engine by
//!   `sim/cli/gen-rust-types.ts`. Never edited by hand.
//! - [`CardsFile`]: `port/cards.json` as written by `sim/cli/export-cards.ts`.
//! - [`CardTable`]: the file compiled for use: cards by integer index, printed
//!   names interned, the rune and token templates the engine stamps ids onto.
//!
//! The JSON layer keeps the TypeScript shapes exactly (the round-trip test in
//! `tests/roundtrip.rs` holds it to that); faster internal forms are built
//! from it, never instead of it.

pub mod generated;
mod support;

use std::collections::HashMap;
use std::path::Path;


use serde::{Deserialize, Serialize};

pub use generated::*;
pub use support::{False, FxBuild, FxHasher, IndexMap, Shared, Str, True};

/// Half of a legal-move list's time went to the Windows heap (plan A7). Every
/// crate of the engine links this one, so every binary gets this allocator.
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// `port/cards.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardsFile {
    /// `riftbound-cards/1`.
    pub format: String,
    /// The git tree of `engine/` the export was made from (`+dirty` if it had
    /// uncommitted changes), or `null` outside a repository.
    pub oracle: Option<String>,
    pub counts: Counts,
    /// The Standard ban list, by printed name (engine `BANNED_CARDS`).
    pub banned: Vec<String>,
    /// Every card a deck can hold, in the simulator's pool order.
    pub cards: Vec<CardInstance>,
    /// One basic rune per domain; the id is a placeholder the engine replaces.
    pub runes: IndexMap<String, CardInstance>,
    /// One per token kind (`tokenCard`); placeholder ids.
    pub tokens: IndexMap<String, CardInstance>,
    /// The Baron Pit and the Brush (`baronPitCard`, `brushCard`).
    #[serde(rename = "battlefieldTokens")]
    pub battlefield_tokens: IndexMap<String, CardInstance>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Counts {
    pub cards: usize,
    pub runes: usize,
    pub tokens: usize,
}

impl CardsFile {
    pub fn from_json(text: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(text)
    }

    pub fn load(path: impl AsRef<Path>) -> Result<Self, String> {
        let text = std::fs::read_to_string(path.as_ref()).map_err(|e| format!("{}: {e}", path.as_ref().display()))?;
        Self::from_json(&text).map_err(|e| format!("{}: {e}", path.as_ref().display()))
    }
}

/// A card definition's place in a [`CardTable`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct CardIdx(pub u32);

/// An interned printed name. Rules that compare names (R711 reads printed
/// names; the engine finds the Gold, the Brush and the Baron Pit by name,
/// `port/PORT-SPECIAL-CASES.md`) compare these instead of strings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct NameId(pub u32);

/// The card data compiled for the engine: every definition once, by index.
#[derive(Debug, Clone)]
pub struct CardTable {
    cards: Vec<CardInstance>,
    name_of: Vec<NameId>,
    by_id: HashMap<String, CardIdx>,
    names: Vec<String>,
    by_name: HashMap<String, NameId>,
    runes: IndexMap<String, CardIdx>,
    tokens: IndexMap<String, CardIdx>,
    battlefield_tokens: IndexMap<String, CardIdx>,
    banned: Vec<NameId>,
    pool_len: usize,
}

impl CardTable {
    /// Compile a loaded file. Fails on a duplicate card id or a banned name
    /// that is not a card.
    pub fn compile(file: CardsFile) -> Result<Self, String> {
        let mut table = CardTable {
            cards: Vec::new(),
            name_of: Vec::new(),
            by_id: HashMap::new(),
            names: Vec::new(),
            by_name: HashMap::new(),
            runes: IndexMap::default(),
            tokens: IndexMap::default(),
            battlefield_tokens: IndexMap::default(),
            banned: Vec::new(),
            pool_len: file.cards.len(),
        };
        for card in file.cards {
            let id = card.id;
            let idx = table.push(card);
            if table.by_id.insert(id.to_string(), idx).is_some() {
                return Err(format!("duplicate card id {id}"));
            }
        }
        for (domain, card) in file.runes {
            let idx = table.push(card);
            table.runes.insert(domain, idx);
        }
        for (kind, card) in file.tokens {
            let idx = table.push(card);
            table.tokens.insert(kind, idx);
        }
        for (kind, card) in file.battlefield_tokens {
            let idx = table.push(card);
            table.battlefield_tokens.insert(kind, idx);
        }
        for name in file.banned {
            let id = table.name_id(&name).ok_or_else(|| format!("banned card {name:?} is not in the pool"))?;
            table.banned.push(id);
        }
        Ok(table)
    }

    fn push(&mut self, card: CardInstance) -> CardIdx {
        let name = self.intern(&card.name);
        let idx = CardIdx(self.cards.len() as u32);
        self.cards.push(card);
        self.name_of.push(name);
        idx
    }

    fn intern(&mut self, name: &str) -> NameId {
        if let Some(&id) = self.by_name.get(name) {
            return id;
        }
        let id = NameId(self.names.len() as u32);
        self.names.push(name.to_owned());
        self.by_name.insert(name.to_owned(), id);
        id
    }

    /// A deck card by its id (`"wuju-bladesman"`). Runes and tokens are not
    /// here: their ids are placeholders, reached with [`rune`](Self::rune)
    /// and [`token`](Self::token).
    pub fn get(&self, id: &str) -> Option<CardIdx> {
        self.by_id.get(id).copied()
    }

    pub fn card(&self, idx: CardIdx) -> &CardInstance {
        &self.cards[idx.0 as usize]
    }

    pub fn name(&self, idx: CardIdx) -> NameId {
        self.name_of[idx.0 as usize]
    }

    pub fn name_id(&self, name: &str) -> Option<NameId> {
        self.by_name.get(name).copied()
    }

    pub fn name_text(&self, id: NameId) -> &str {
        &self.names[id.0 as usize]
    }

    /// The basic rune template for a domain (`"fury"`).
    pub fn rune(&self, domain: &str) -> Option<CardIdx> {
        self.runes.get(domain).copied()
    }

    /// A token template by kind (`"recruit"`, `"gold"`).
    pub fn token(&self, kind: &str) -> Option<CardIdx> {
        self.tokens.get(kind).copied()
    }

    /// `"baronPit"` or `"brush"`.
    pub fn battlefield_token(&self, kind: &str) -> Option<CardIdx> {
        self.battlefield_tokens.get(kind).copied()
    }

    pub fn is_banned(&self, idx: CardIdx) -> bool {
        self.banned.contains(&self.name(idx))
    }

    /// The deck cards, in pool order.
    pub fn pool(&self) -> impl Iterator<Item = CardIdx> + '_ {
        (0..self.pool_len as u32).map(CardIdx)
    }

    pub fn len(&self) -> usize {
        self.cards.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cards.is_empty()
    }
}
