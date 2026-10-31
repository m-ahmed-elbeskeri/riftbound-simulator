//! The deck pool for training (plan/PLAN.md B1): `decks/pool/manifest.json`,
//! built into the crate so that `VecEnv(decks="pool")` works from any folder.
//!
//! Every list carries its Legend (public, so the bot can guess from it) and
//! whether it has a registered sideboard (B8 needs one). Each deck is held in
//! the manifest whole; `tests/deck_pool.rs` holds it to the file named by
//! `source`, and `rb-deck-pool` writes the manifest (`port/OBS.md`).
//!
//! The exam set stays exactly `decks/exam`: changing it restarts the promotion
//! gate's comparison. A list that fails `validate_spec` is never dropped
//! silently: it is written under `illegal` with its errors, and [`load`] refuses
//! a manifest whose `train`, `exam` or `heldout` holds an illegal list. `archive`
//! holds the older lists for whoever names them; nothing samples it, so a card
//! change that makes one illegal is reported by `rb-deck-pool`, not by [`load`].

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::deck::{sideboard_count, validate_spec, DeckSpec};
use crate::pool::Pool;

const MANIFEST: &str = include_str!("../../../../decks/pool/manifest.json");

pub const MANIFEST_FORMAT: &str = "rb-deck-pool/1";

/// One list in the pool.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PoolDeck {
    /// Short and unique within the manifest: what a matchup table calls it.
    pub id: String,
    /// Where it came from: a path from the repository root, or `proper:<alias>`.
    pub source: String,
    pub legend: String,
    #[serde(rename = "hasSideboard")]
    pub has_sideboard: bool,
    #[serde(rename = "sideboardCards")]
    pub sideboard_cards: i64,
    /// 1 a Radiance-format tournament list, 2 a Radiance-era community list, 3 an
    /// older tournament list still legal (`decks/tournament/README.md`). Train and
    /// heldout only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<i64>,
    /// Placed well enough to speak for the field, by the rule in that README.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub field: bool,
    /// How many `train` lists play this Legend. `train` keeps the field's duplicates,
    /// so a sampler that wants Legends evenly can weight a list by the inverse of this.
    #[serde(rename = "legendLists", default, skip_serializing_if = "Option::is_none")]
    pub legend_lists: Option<i64>,
    pub deck: DeckSpec,
}

impl PoolDeck {
    pub fn new(id: String, source: String, deck: DeckSpec) -> PoolDeck {
        let sideboard_cards = sideboard_count(&deck);
        PoolDeck { id, source, legend: deck.legend.clone(), has_sideboard: sideboard_cards > 0, sideboard_cards, tier: None, field: false, legend_lists: None, deck }
    }
}

/// A list that was looked at and left out, and why.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Skipped {
    pub source: String,
    pub reason: String,
}

/// A list `validate_spec` refused: reported, never used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IllegalDeck {
    pub source: String,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeckPool {
    pub format: String,
    pub train: Vec<PoolDeck>,
    pub exam: Vec<PoolDeck>,
    /// Real lists the network never trains on (plan B1, B7), chosen by `rb-deck-pool`.
    pub heldout: Vec<PoolDeck>,
    /// Older lists, out of training. Nothing samples these.
    pub archive: Vec<PoolDeck>,
    pub illegal: Vec<IllegalDeck>,
    pub skipped: Vec<Skipped>,
    /// Legends a deck can be built around that no list in `train` plays.
    #[serde(rename = "legendsMissing")]
    pub legends_missing: Vec<String>,
}

/// Which part of the pool a game draws from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Split {
    Train,
    Exam,
    Heldout,
    Archive,
}

impl DeckPool {
    pub fn from_json(text: &str) -> Result<DeckPool, String> {
        let pool: DeckPool = serde_json::from_str(text).map_err(|e| format!("decks/pool/manifest.json: {e}"))?;
        if pool.format != MANIFEST_FORMAT {
            return Err(format!("decks/pool/manifest.json: unknown format {}", pool.format));
        }
        Ok(pool)
    }

    pub fn decks(&self, split: Split) -> &[PoolDeck] {
        match split {
            Split::Train => &self.train,
            Split::Exam => &self.exam,
            Split::Heldout => &self.heldout,
            Split::Archive => &self.archive,
        }
    }

    /// Every list of a split that `validate_spec` refuses, with its errors.
    pub fn invalid(&self, pool: &Pool, split: Split) -> Vec<IllegalDeck> {
        self.decks(split)
            .iter()
            .filter_map(|d| {
                let errors = validate_spec(pool, &d.deck);
                if errors.is_empty() {
                    None
                } else {
                    Some(IllegalDeck { source: d.source.clone(), errors })
                }
            })
            .collect()
    }
}

/// The manifest built into this crate, every list checked by `validate_spec`.
/// Fails, naming the lists, if any is illegal: the card pool changed under it,
/// and `rb-deck-pool` will move it to `illegal`.
pub fn load() -> Result<&'static DeckPool, String> {
    static LOADED: OnceLock<Result<DeckPool, String>> = OnceLock::new();
    LOADED
        .get_or_init(|| {
            let pool = DeckPool::from_json(MANIFEST)?;
            let cards = Pool::standard();
            let mut bad = pool.invalid(cards, Split::Train);
            bad.extend(pool.invalid(cards, Split::Exam));
            bad.extend(pool.invalid(cards, Split::Heldout));
            if !bad.is_empty() {
                let text: Vec<String> = bad.iter().map(|b| format!("{}: {}", b.source, b.errors.join(", "))).collect();
                return Err(format!("illegal decks in decks/pool/manifest.json (run rb-deck-pool): {}", text.join("; ")));
            }
            Ok(pool)
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// The lists of a split, for a game to draw from.
pub fn specs(split: Split) -> Result<Vec<DeckSpec>, String> {
    let pool = load()?;
    let list = pool.decks(split);
    if list.is_empty() {
        return Err("decks/pool/manifest.json lists no decks here: run rb-deck-pool".to_owned());
    }
    Ok(list.iter().map(|d| d.deck.clone()).collect())
}

/// Two lists are the same list if everything but their names and sideboards agree.
pub fn same_list(a: &DeckSpec, b: &DeckSpec) -> bool {
    let sorted = |map: &indexmap::IndexMap<String, i64>| {
        let mut rows: Vec<(String, i64)> = map.iter().filter(|(_, &n)| n > 0).map(|(k, &n)| (k.clone(), n)).collect();
        rows.sort();
        rows
    };
    let battlefields = |d: &DeckSpec| {
        let mut rows = d.battlefields.clone();
        rows.sort();
        rows
    };
    a.legend == b.legend && a.champion == b.champion && sorted(&a.main) == sorted(&b.main) && sorted(&a.runes) == sorted(&b.runes) && battlefields(a) == battlefields(b)
}
