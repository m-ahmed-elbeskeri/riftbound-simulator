//! R763: every tag on a card or token in Riftbound, and the order a player naming one is offered them.
//!
//! TypeScript: `engine/src/tags.ts`. `tests::matches_the_card_export` keeps the list equal to
//! `port/cards.json`'s tags.

use rb_data::{GameState, PlayerId, Str};

use crate::state::{owner_of, player_key};

/// `RIFTBOUND_TAGS`, sorted as JavaScript sorts strings (these are all ASCII, so bytewise).
pub const RIFTBOUND_TAGS: &[&str] = &[
    "Ahri", "Akali", "Akshan", "Ambessa", "Anivia", "Annie", "Aphelios", "Ashe", "Azir", "Bandle City", "Bard",
    "Bilgewater", "Bird", "Blitzcrank", "Caitlyn", "Cat", "Darius", "Demacia", "Demon", "Device", "Diana",
    "Dog", "Dr. Mundo", "Dragon", "Draven", "Ekko", "Elite", "Equipment", "Evelynn", "Ezreal", "Fae", "Fiora",
    "Fizz", "Freljord", "Galio", "Gangplank", "Garen", "Graves", "Heimerdinger", "Hwei", "Icathia", "Illaoi",
    "Ionia", "Irelia", "Ivern", "Ixtal", "Janna", "Jarvan IV", "Jax", "Jayce", "Jhin", "Jinx", "K'Sante",
    "Kai'Sa", "Karma", "Karthus", "Katarina", "Kathkan", "Kayle", "Kayn", "Kennen", "Kha'Zix", "Kog'Maw",
    "LeBlanc", "Lee Sin", "Leona", "Lillia", "Lucian", "Lulu", "Lux", "Malzahar", "Master Yi", "Mech", "Mel",
    "Miss Fortune", "Mordekaiser", "Morgana", "Mount Targon", "Nami", "Nasus", "Neeko", "Nidalee", "Nilah",
    "Nocturne", "Noxus", "Orianna", "Ornn", "Piltover", "Pirate", "Poppy", "Poro", "Pyke", "Qiyana", "Recruit",
    "Rek'Sai", "Rell", "Renata Glasc", "Renekton", "Rengar", "Riven", "Rumble", "Sentinel", "Seraphine",
    "Sett", "Shadow Isles", "Shen", "Shurima", "Sivir", "Sona", "Soraka", "Spider", "Spirit", "Swain",
    "Syndra", "Taric", "Teemo", "The Void", "Trifarian", "Tryndamere", "Twisted Fate", "Udyr", "Vayne", "Vex",
    "Vi", "Viktor", "Volibear", "Warwick", "Xerath", "Xin Zhao", "Yasuo", "Yone", "Yordle", "Yuumi", "Zaun",
    "Zed", "Ziggs", "Zilean",
];

/// `tagsToName`: every tag in Riftbound, the chooser's own cards' first (deck, hand, trash, banished,
/// Legend, champion, permanents they own), then the rest, each in `RIFTBOUND_TAGS`' order. A tag of
/// theirs no card in Riftbound has comes after theirs, sorted.
pub fn tags_to_name(state: &GameState, player: &PlayerId) -> Vec<Str> {
    let mut ids: Vec<&Str> = Vec::new();
    if let Some(seat) = state.players.get(player_key(player)) {
        ids.extend(seat.main_deck.iter());
        ids.extend(seat.hand.iter());
        ids.extend(seat.trash.iter());
        ids.extend(seat.banished.iter());
        ids.extend(seat.legend.iter());
        ids.extend(seat.champion.iter());
    }
    ids.extend(state.permanents.values().filter(|permanent| owner_of(permanent) == *player).map(|permanent| &permanent.card_id));
    let mut own: Vec<&str> = Vec::new();
    for id in ids {
        if let Some(card) = state.cards.get(id) {
            for tag in card.tags.iter().flatten() {
                if !own.contains(&tag.as_str()) {
                    own.push(tag.as_str());
                }
            }
        }
    }
    let mut extra: Vec<&str> = own.iter().copied().filter(|tag| !RIFTBOUND_TAGS.contains(tag)).collect();
    extra.sort_unstable();
    let mut out: Vec<Str> = RIFTBOUND_TAGS.iter().filter(|tag| own.contains(tag)).map(|tag| Str::from(*tag)).collect();
    out.extend(extra.into_iter().map(Str::from));
    out.extend(RIFTBOUND_TAGS.iter().filter(|tag| !own.contains(tag)).map(|tag| Str::from(*tag)));
    out
}

#[cfg(test)]
mod tests {
    use super::RIFTBOUND_TAGS;

    /// The list is `port/cards.json`'s tags, cards, runes, tokens and battlefield tokens, sorted.
    #[test]
    fn matches_the_card_export() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/cards.json");
        let text = std::fs::read_to_string(path).expect("port/cards.json");
        let json: serde_json::Value = serde_json::from_str(&text).expect("cards.json parses");
        let mut tags: Vec<String> = Vec::new();
        for key in ["cards", "runes", "tokens", "battlefieldTokens"] {
            let values: Vec<&serde_json::Value> = match &json[key] {
                serde_json::Value::Array(items) => items.iter().collect(),
                serde_json::Value::Object(items) => items.values().collect(),
                _ => Vec::new(),
            };
            for card in values {
                for tag in card["tags"].as_array().into_iter().flatten() {
                    let tag = tag.as_str().expect("a tag is a string").to_owned();
                    if !tags.contains(&tag) {
                        tags.push(tag);
                    }
                }
            }
        }
        tags.sort();
        assert_eq!(tags, RIFTBOUND_TAGS.iter().map(|t| t.to_string()).collect::<Vec<_>>());
    }
}
