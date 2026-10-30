//! Port of `engine/src/tokens.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! R179–187. Tokens are game objects created by spells and abilities during
//! play. They are not cards (R185) and cannot become cards or vice versa
//! (R185.1.a/b), but a token unit is a unit in every other respect (R185.2.d).
//!
//! R187 names each standard token's characteristics outright, so this is a
//! transcription rather than an interpretation. The abilities are written as
//! the JSON the TypeScript builds (abilities are data), so they deserialize
//! into exactly the `Ability` values `tokens.ts` makes; `port/cards.json`
//! holds the same templates, and the tests below compare the two.
#![allow(clippy::too_many_arguments)]

use std::sync::OnceLock;

use serde_json::json;

use crate::prelude::*;

/// The keys of `TOKEN_DEFINITIONS`, in the order the TypeScript record lists them.
pub const TOKEN_KINDS: [TokenKind; 10] = [
    TokenKind::Recruit,
    TokenKind::Sprite,
    TokenKind::SandSoldier,
    TokenKind::Mech,
    TokenKind::Gold,
    TokenKind::Reflection,
    TokenKind::Bird,
    TokenKind::Tentacle,
    TokenKind::ShadowClone,
    TokenKind::Bomb,
];

/// R185.3.a.1 — tokens have no cost; `FREE` (`cost.ts`).
fn free() -> Cost {
    Cost { energy: 0, power: IndexMap::new(), any_power: 0 }
}

fn abilities(value: serde_json::Value) -> Vec<Ability> {
    serde_json::from_value(value).expect("token abilities are valid Ability data")
}

fn definition(name: &str, r#type: CardType, might: Option<i64>, keywords: Vec<Keyword>, tags: &[&str], abilities: Vec<Ability>) -> TokenDefinition {
    TokenDefinition {
        name: name.to_owned(),
        r#type,
        might,
        keywords,
        tags: tags.iter().map(|tag| (*tag).to_owned()).collect(),
        abilities,
    }
}

fn build_definitions() -> Vec<TokenDefinition> {
    vec![
        // R187.1 — "a domainless unit token with 1 Might and the Recruit tag."
        definition("Recruit", CardType::Unit, Some(1), vec![], &["Recruit"], vec![]),
        // R187.2
        definition("Sprite", CardType::Unit, Some(3), vec![Keyword::Temporary], &["Fae"], vec![]),
        // R187.3 — the Shurima tag is what "your Sand Soldiers" reaches for.
        definition("Sand Soldier", CardType::Unit, Some(2), vec![], &["Shurima"], vec![]),
        // R187.4 — and the Mech tag is what Forecaster's "your Mechs" reaches for.
        definition("Mech", CardType::Unit, Some(3), vec![], &["Mech"], vec![]),
        // R187.5 — "[Reaction][>] Kill this, [E]: [Add] [A]." Both halves are the
        // cost: the kill is R412's (so it dies, and R186.1 then has it cease to
        // exist), and the exhaust means a Gold played exhausted cannot pay until it
        // is readied. R357.2 lets costs be paid in any order, and the exhaust goes
        // first because there is nothing left to exhaust once it is dead. The [A] is
        // R163.2.b's Universal Power — a token has no domain of its own to add
        // (R185.3.b).
        definition(
            "Gold",
            CardType::Gear,
            None,
            vec![],
            &[],
            // activated([exhaustSelf, { kind: "killSelf" }], addPower("any", 1), "reaction")
            abilities(json!([
                {
                    "kind": "activated",
                    "timing": "reaction",
                    "costs": [{ "kind": "exhaustSelf" }, { "kind": "killSelf" }],
                    "effect": { "op": "addPower", "domain": "any", "amount": 1 }
                }
            ])),
        ),
        // R187.6
        definition("Reflection", CardType::Unit, Some(0), vec![], &[], vec![]),
        // R187.7
        definition("Bird", CardType::Unit, Some(1), vec![Keyword::Deflect], &["Bird"], vec![]),
        // R187.10
        definition("Tentacle", CardType::Unit, Some(1), vec![], &["Bilgewater"], vec![]),
        // R187.11 — "a domainless unit token with 0 Might and 'When I attack, you
        // may banish a unit from your trash. If you do, give me [Assault 4] this
        // turn.'"
        definition(
            "Shadow Clone",
            CardType::Unit,
            Some(0),
            vec![],
            &[],
            abilities(json!([
                {
                    "kind": "triggered",
                    "trigger": { "on": "designated", "subject": "self", "designation": "attacker" },
                    "effect": {
                        "op": "banishFromTrashThen",
                        "cardType": "unit",
                        "then": { "op": "grantKeywordFor", "keyword": "assault", "duration": "thisTurn", "targetIndex": 0, "value": 4 }
                    }
                }
            ])),
        ),
        // R187.12 (2026-10-09) — "A Bomb gear token is a domainless gear token with
        // '[Deploy]' and '[Deathknell][>] Deal 2 to an enemy unit here and kill all
        // other Bombs you control here.'" The cards that make one say "deal 2 to an
        // enemy there" in their reminder text; the rule's "an enemy **unit** here"
        // is what is built. "Here" is where the Bomb stood as it died (R323.4), so
        // the unit is chosen `atEventLocation`: the Bomb itself is off the board by
        // the time its Deathknell asks. R355.8: with no enemy unit there to choose,
        // the ability is not put on the chain at all, and the other Bombs stay.
        definition(
            "Bomb",
            CardType::Gear,
            None,
            vec![Keyword::Deploy],
            &[],
            abilities(json!([
                {
                    "kind": "triggered",
                    "trigger": { "on": "permanentKilled", "subject": "self" },
                    "targeting": { "filters": [{ "type": "unit", "controller": "enemy", "atEventLocation": true }] },
                    "effect": {
                        "op": "seq",
                        "steps": [
                            { "op": "dealDamage", "amount": 2, "targetIndex": 0 },
                            { "op": "killOthersNamedHere", "name": "Bomb" }
                        ]
                    }
                }
            ])),
        ),
    ]
}

/// `TOKEN_DEFINITIONS[kind]`. The record is a constant of the TypeScript
/// module, built once here.
///
/// TypeScript: `engine/src/tokens.ts:36` (`TOKEN_DEFINITIONS`).
pub fn token_definition(kind: &TokenKind) -> &'static TokenDefinition {
    static DEFINITIONS: OnceLock<Vec<TokenDefinition>> = OnceLock::new();
    let definitions = DEFINITIONS.get_or_init(build_definitions);
    let at = TOKEN_KINDS.iter().position(|each| each == kind).expect("every TokenKind is in TOKEN_KINDS");
    &definitions[at]
}

/// The whole `TOKEN_DEFINITIONS` record, in key order (`Object.values`).
pub fn token_definitions() -> Vec<(TokenKind, &'static TokenDefinition)> {
    TOKEN_KINDS.iter().map(|kind| (*kind, token_definition(kind))).collect()
}

/// A `CardInstance` with nothing but what every card has; the builders below
/// fill in the rest.
fn bare_card(id: &str, name: &str, r#type: CardType) -> CardInstance {
    CardInstance {
        id: id.to_owned(),
        name: name.to_owned(),
        r#type,
        cost: free(),
        domain: None,
        domains: None,
        supertypes: None,
        any_number_in_deck: None,
        legend_choices: None,
        tags: None,
        champion_tags: None,
        abilities: Vec::new(),
        text: None,
        keywords: Vec::new(),
        might: None,
        assault: None,
        shield: None,
        deflect: None,
        hunt: None,
        disarm: None,
        is_token: None,
        attachment: None,
    }
}

/// R185.3.a.1 — tokens have no cost, but their cost is treated as 0 for all
/// purposes, which is exactly what FREE is. A copy effect can append a real
/// cost later (R185.3.a.2).
///
/// TypeScript: `engine/src/tokens.ts:172` (`tokenCard`).
pub fn token_card(kind: &TokenKind, id: &str) -> CardInstance {
    let definition = token_definition(kind);
    let mut card = bare_card(id, &definition.name, definition.r#type);
    card.keywords = definition.keywords.clone();
    card.tags = Some(definition.tags.clone());
    card.abilities = definition.abilities.clone();
    card.is_token = Some(True);
    card.might = definition.might;
    card
}

/// R187.9 — "The Baron Pit battlefield token is a domainless battlefield token
/// with 'Units can move here from anywhere.'" Not a `TokenKind`: those are
/// permanents `createToken` puts at a location, and a battlefield *is* a
/// location. Baron Nashor's entry replacement is the only thing that makes one.
///
/// TypeScript: `engine/src/tokens.ts:193` (`baronPitCard`).
pub fn baron_pit_card(id: &str) -> CardInstance {
    let mut card = bare_card(id, "Baron Pit", CardType::Battlefield);
    card.tags = Some(Vec::new());
    card.abilities = abilities(json!([{ "kind": "movePermission", "permission": "hereFromAnywhere" }]));
    card.is_token = Some(True);
    card.text = Some("Units can move here from anywhere.".to_owned());
    card
}

/// R187.8 — "A Brush battlefield token is a domainless battlefield token with
/// 'Bird, Cat, Dog, Poro, and Ivern units here have +1 [M]' and 'When you score
/// here, you may replace this with the battlefield it replaced.'" Green Father
/// is what makes one; like the Baron Pit it is a card, not a `TokenKind`.
///
/// TypeScript: `engine/src/tokens.ts:213` (`brushCard`).
pub fn brush_card(id: &str) -> CardInstance {
    let tagged = |tag: &str| {
        json!({
            "kind": "passive",
            "scope": { "target": "allUnits", "here": true, "tag": tag },
            "modification": { "layer": "arithmetic", "op": "addMight", "amount": 1 }
        })
    };
    let mut list: Vec<serde_json::Value> = ["Bird", "Cat", "Dog", "Poro", "Ivern"].iter().map(|tag| tagged(tag)).collect();
    list.push(json!({
        "kind": "triggered",
        "trigger": { "on": "battlefieldScored", "subject": "here" },
        "optional": true,
        "effect": { "op": "restoreBattlefield" }
    }));
    let mut card = bare_card(id, "Brush", CardType::Battlefield);
    card.tags = Some(Vec::new());
    card.abilities = abilities(serde_json::Value::Array(list));
    card.is_token = Some(True);
    card.text = Some(
        "Bird, Cat, Dog, Poro, and Ivern units here have +1 [M]. When you score here, you may replace this with the battlefield it replaced."
            .to_owned(),
    );
    card
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `port/cards.json` holds `tokenCard(kind, "<kind>")`, `baronPitCard("<baron-pit>")`
    /// and `brushCard("<brush>")` as the TypeScript built them.
    fn cards_file() -> CardsFile {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../port/cards.json");
        CardsFile::load(path).expect("port/cards.json loads")
    }

    fn token_key(kind: &TokenKind) -> String {
        serde_json::to_value(kind).unwrap().as_str().unwrap().to_owned()
    }

    #[test]
    fn token_cards_match_the_typescript_export() {
        let file = cards_file();
        let keys: Vec<String> = TOKEN_KINDS.iter().map(token_key).collect();
        let exported: Vec<String> = file.tokens.keys().cloned().collect();
        assert_eq!(keys, exported, "TOKEN_DEFINITIONS key order");
        for kind in TOKEN_KINDS.iter() {
            let key = token_key(kind);
            let ours = token_card(kind, &format!("<{key}>"));
            assert_eq!(&ours, &file.tokens[&key], "tokenCard({key})");
            // Same JSON text, so field presence matches too.
            assert_eq!(serde_json::to_string(&ours).unwrap(), serde_json::to_string(&file.tokens[&key]).unwrap());
        }
    }

    #[test]
    fn battlefield_tokens_match_the_typescript_export() {
        let file = cards_file();
        let pit = baron_pit_card("<baron-pit>");
        assert_eq!(serde_json::to_string(&pit).unwrap(), serde_json::to_string(&file.battlefield_tokens["baronPit"]).unwrap());
        let brush = brush_card("<brush>");
        assert_eq!(serde_json::to_string(&brush).unwrap(), serde_json::to_string(&file.battlefield_tokens["brush"]).unwrap());
    }
}
