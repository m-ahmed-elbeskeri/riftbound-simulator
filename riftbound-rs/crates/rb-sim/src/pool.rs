//! The card pool: `sim/cards.ts`.
//!
//! The cards come from `port/cards.json` through `rb-data`, which lists them
//! sorted by id. `CARD_POOL`'s own order is what anything drawing from the pool
//! indexes into (`randomDeck`), and under Node it is per module, alphabetical
//! by export name (port/CARDS.md, port/DETERMINISM.md section 5). Rust does not
//! re-derive that: `sim/cli/export-sim-data.ts` writes the order down in
//! `data/sim-data.json`, and [`Pool`] lists the cards in it.

use std::collections::HashMap;
use std::sync::OnceLock;

use indexmap::IndexMap;
use rb_data::{CardInstance, CardType, CardsFile, Domain, Keyword, Supertype};
use serde::Deserialize;

use crate::deck::DeckSpec;

const CARDS_JSON: &str = include_str!("../../../../port/cards.json");
const SIM_DATA_JSON: &str = include_str!("../data/sim-data.json");

#[derive(Deserialize)]
struct SimData {
    format: String,
    #[serde(rename = "poolOrder")]
    pool_order: Vec<String>,
    #[serde(rename = "properDecks")]
    proper_decks: IndexMap<String, DeckSpec>,
}

/// `CARD_POOL`, in its order under Node, with the Standard ban list.
#[derive(Debug, Clone)]
pub struct Pool {
    cards: Vec<CardInstance>,
    by_id: HashMap<String, usize>,
    banned: Vec<String>,
    proper_decks: IndexMap<String, DeckSpec>,
}

impl Pool {
    /// The pool built into this crate: `port/cards.json` in the recorded order.
    pub fn standard() -> &'static Pool {
        static POOL: OnceLock<Pool> = OnceLock::new();
        POOL.get_or_init(|| Pool::from_json(CARDS_JSON, SIM_DATA_JSON).expect("the built-in card data loads"))
    }

    /// Build a pool from the text of `cards.json` and `sim-data.json`. Fails
    /// unless the recorded order lists exactly the file's cards, each once: a
    /// card added to one without re-running the export would otherwise shift
    /// every random deck without a word.
    pub fn from_json(cards_json: &str, sim_data_json: &str) -> Result<Pool, String> {
        let file = CardsFile::from_json(cards_json).map_err(|e| format!("cards.json: {e}"))?;
        let data: SimData = serde_json::from_str(sim_data_json).map_err(|e| format!("sim-data.json: {e}"))?;
        if data.format != "rb-sim-data/1" {
            return Err(format!("sim-data.json: unknown format {}", data.format));
        }
        let mut by_file: HashMap<String, CardInstance> = file.cards.into_iter().map(|c| (c.id.to_string(), c)).collect();
        let mut cards = Vec::with_capacity(data.pool_order.len());
        let mut by_id = HashMap::with_capacity(data.pool_order.len());
        for id in data.pool_order {
            let card = by_file.remove(&id).ok_or_else(|| format!("sim-data.json lists {id}, which cards.json does not (or twice): re-run the exports"))?;
            by_id.insert(id, cards.len());
            cards.push(card);
        }
        if let Some(id) = by_file.keys().next() {
            return Err(format!("cards.json has {id}, which sim-data.json does not: re-run sim/cli/export-sim-data.ts"));
        }
        Ok(Pool { cards, by_id, banned: file.banned, proper_decks: data.proper_decks })
    }

    /// Every card, in pool order.
    pub fn cards(&self) -> &[CardInstance] {
        &self.cards
    }

    pub fn has(&self, id: &str) -> bool {
        self.by_id.contains_key(id)
    }

    pub fn get(&self, id: &str) -> Option<&CardInstance> {
        self.by_id.get(id).map(|&i| &self.cards[i])
    }

    /// `card(id)`: throws on an unknown id, with the TypeScript's message.
    pub fn card(&self, id: &str) -> &CardInstance {
        self.get(id).unwrap_or_else(|| panic!("unknown card: {id}"))
    }

    pub fn is_banned(&self, c: &CardInstance) -> bool {
        self.banned.iter().any(|name| *name == c.name)
    }

    /// The proper decks by alias (`yi`, `vex`, `kennen`, `irelia`), in
    /// `PROPER_DECKS` order: the lists the bot is measured on.
    pub fn proper_decks(&self) -> &IndexMap<String, DeckSpec> {
        &self.proper_decks
    }

    pub fn proper_deck(&self, alias: &str) -> Option<&DeckSpec> {
        self.proper_decks.get(alias)
    }

    /// Legends a deck can be built around (`legends()`): a Legend whose
    /// champions are not in the pool yet is left out.
    pub fn legends(&self) -> Vec<&CardInstance> {
        self.cards.iter().filter(|c| c.r#type == CardType::Legend && !self.eligible_champions(c).is_empty()).collect()
    }

    pub fn battlefields(&self) -> Vec<&CardInstance> {
        self.cards.iter().filter(|c| c.r#type == CardType::Battlefield && !self.is_banned(c)).collect()
    }

    /// Main-deck cards a deck under `legend` may legally include.
    pub fn eligible_main(&self, legend: &CardInstance) -> Vec<&CardInstance> {
        let identity = identity_of(legend);
        self.cards
            .iter()
            .filter(|c| is_main_deck_card(c) && !self.is_banned(c) && within_identity(c, identity) && (!is_signature(c) || shares_tag(c, legend)))
            .collect()
    }

    pub fn eligible_champions(&self, legend: &CardInstance) -> Vec<&CardInstance> {
        self.eligible_main(legend).into_iter().filter(|c| is_champion_unit(c) && shares_tag(c, legend)).collect()
    }
}

/// `legend.domains ?? []`.
pub fn identity_of(legend: &CardInstance) -> &[Domain] {
    legend.domains.as_deref().unwrap_or(&[])
}

pub fn is_champion_unit(c: &CardInstance) -> bool {
    c.r#type == CardType::Unit && c.supertypes.as_ref().is_some_and(|s| s.contains(&Supertype::Champion))
}

pub fn is_signature(c: &CardInstance) -> bool {
    c.supertypes.as_ref().is_some_and(|s| s.contains(&Supertype::Signature))
}

pub fn is_unique(c: &CardInstance) -> bool {
    c.keywords.contains(&Keyword::Unique)
}

/// R103.2: cards that may sit in a main deck at all.
pub fn is_main_deck_card(c: &CardInstance) -> bool {
    matches!(c.r#type, CardType::Unit | CardType::Spell | CardType::Gear) && c.is_token.is_none()
}

/// R103.1.b: Domain Identity. The engine leaves this unchecked.
pub fn within_identity(c: &CardInstance, identity: &[Domain]) -> bool {
    c.domains.as_deref().unwrap_or(&[]).iter().all(|d| identity.contains(d))
}

/// Champion-tag link (R103.2.a.2, R103.2.d.2). R133.8.b: only the Legend's
/// Champion Tags link it to champions and Signature cards.
pub fn shares_tag(c: &CardInstance, legend: &CardInstance) -> bool {
    let linking = legend.champion_tags.as_ref().or(legend.tags.as_ref());
    let Some(linking) = linking else { return false };
    c.tags.as_deref().unwrap_or(&[]).iter().any(|t| linking.contains(t))
}
