//! Port of `engine/src/builders.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! The card-ability vocabulary the card files use. Each builder builds data and
//! does nothing else — `add_energy(1, None)` returns `{ op: "addEnergy",
//! amount: 1 }`, it does not add any energy.
//!
//! Each builder writes the object the TypeScript builder writes, key for key
//! (an optional field is left out exactly when TypeScript leaves it out), as
//! JSON, and reads it back as the generated type. That keeps the shape the
//! TypeScript's, whatever the generated type's field layout; a builder whose
//! object does not fit its type is a bug here and panics (`build`).
#![allow(clippy::too_many_arguments)]

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::prelude::*;

/// An object under construction, written in the TypeScript literal's order.
struct Obj(Map<std::string::String, Value>);

impl Obj {
    fn new() -> Self {
        Obj(Map::new())
    }

    /// `key: value`.
    fn set<T: Serialize + ?Sized>(mut self, key: &str, value: &T) -> Self {
        self.0.insert(key.into(), to_json(value));
        self
    }

    /// `...(value !== undefined ? { key: value } : {})`.
    fn opt<T: Serialize>(self, key: &str, value: Option<T>) -> Self {
        match value {
            Some(value) => self.set(key, &value),
            None => self,
        }
    }

    /// `...spread`: every field of an object, later keys overriding earlier ones.
    fn spread(mut self, value: Value) -> Self {
        if let Value::Object(fields) = value {
            for (key, value) in fields {
                self.0.insert(key, value);
            }
        }
        self
    }

    fn value(self) -> Value {
        Value::Object(self.0)
    }

    fn build<T: DeserializeOwned>(self) -> T {
        build(self.value())
    }
}

fn to_json<T: Serialize + ?Sized>(value: &T) -> Value {
    serde_json::to_value(value).expect("builders: a builder argument serializes")
}

/// The JSON a builder wrote, as the generated type it returns.
fn build<T: DeserializeOwned>(value: Value) -> T {
    match serde_json::from_value::<T>(value.clone()) {
        Ok(built) => built,
        Err(error) => panic!("builders: {value} does not fit its type: {error}"),
    }
}

/// `{ target: "self" }`.
fn self_scope() -> PassiveScope {
    PassiveScope::SelfRef {}
}

// Effects. Each of these builds data and does nothing else — addEnergy(1)
// returns { op: "addEnergy", amount: 1 }, it does not add any energy.

/// TypeScript: `engine/src/builders.ts:53` (`addEnergy`).
pub fn add_energy(amount: i64, restriction: Option<&PaymentRestriction>) -> Effect {
    Obj::new().set("op", "addEnergy").set("amount", &amount).opt("restriction", restriction).build()
}

/// TypeScript: `engine/src/builders.ts:65` (`addPower`).
pub fn add_power(domain: &EffectAddPowerDomain, amount: i64, restriction: Option<&PaymentRestriction>) -> Effect {
    Obj::new().set("op", "addPower").set("domain", domain).set("amount", &amount).opt("restriction", restriction).build()
}

/// "Use only to play spells" — and "…or use gear abilities" with the flag.
///
/// TypeScript: `engine/src/builders.ts:79` (`onlyFor`).
pub fn only_for(card_type: &CardType, or_its_abilities: Option<True>) -> PaymentRestriction {
    Obj::new().set("kind", "onlyCardType").set("cardType", card_type).opt("orItsAbilities", or_its_abilities).build()
}

/// Scorn of the Moon — "Spend this Energy only during showdowns."
///
/// TypeScript: `engine/src/builders.ts:91` (`onlyInShowdowns`).
pub const ONLY_IN_SHOWDOWNS: PaymentRestriction = PaymentRestriction::OnlyDuringShowdown {};

/// The inner effect, aimed at the ability's own source (Adaptatron's "buff me").
///
/// TypeScript: `engine/src/builders.ts:96` (`onSource`).
pub fn on_source(effect: &Effect) -> Effect {
    Obj::new().set("op", "onSource").set("effect", effect).build()
}

/// TypeScript: `engine/src/builders.ts:100` (`seq`).
pub fn seq(steps: &[Effect]) -> Effect {
    Obj::new().set("op", "seq").set("steps", steps).build()
}

// Costs.

/// TypeScript: `engine/src/builders.ts:106` (`exhaustSelf`).
pub const EXHAUST_SELF: AbilityCost = AbilityCost::ExhaustSelf {};

/// TypeScript: `engine/src/builders.ts:107` (`recycleSelf`).
pub const RECYCLE_SELF: AbilityCost = AbilityCost::RecycleSelf {};

/// R422 — "discard 1" as a cost. R422.1.a leaves the choice to the discarding
/// player, so this is a `chosen` cost with the hand as its pool.
///
/// TypeScript: `engine/src/builders.ts:113` (`discardCost`).
pub fn discard_cost(count: Option<i64>) -> AbilityCost {
    Obj::new().set("kind", "chosen").set("does", "discard").set("count", &count.unwrap_or(1)).build()
}

/// "Kill a friendly unit as an additional cost", and the rest of the family.
/// The filter says what may be named; the verb says what happens to it.
///
/// TypeScript: `engine/src/builders.ts:121` (`chosenCost`).
pub fn chosen_cost(does: &AbilityCostChosenDoes, from: &TargetFilter, count: Option<&AbilityCostChosenCount>) -> AbilityCost {
    let count = count.cloned().unwrap_or(AbilityCostChosenCount::Number(1));
    Obj::new().set("kind", "chosen").set("does", does).set("from", from).set("count", &count).build()
}

// Abilities.

/// TypeScript: `engine/src/builders.ts:131` (`activated`).
pub fn activated(costs: &[AbilityCost], effect: &Effect, timing: Option<&AbilityTiming>) -> ActivatedAbility {
    let timing = match timing {
        Some(timing) => to_json(timing),
        None => json!("default"),
    };
    Obj::new().set("kind", "activated").set("timing", &timing).set("costs", costs).set("effect", effect).build()
}

/// TypeScript: `engine/src/builders.ts:139` (`dealDamage`).
pub fn deal_damage(amount: i64, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "dealDamage").set("amount", &amount).set("targetIndex", &target_index.unwrap_or(0)).build()
}

/// "Deal damage equal to my Might" (`"source"`), or to the Might of the unit
/// chosen at `from` — read as the effect resolves.
///
/// TypeScript: `engine/src/builders.ts:147` (`dealMightDamage`).
pub fn deal_might_damage(from: &DealMightDamageFrom, target_index: Option<i64>) -> Effect {
    let might_of = match from {
        DealMightDamageFrom::Literal(DealMightDamageFromLiteral::Source) => json!("source"),
        DealMightDamageFrom::Number(index) => json!({ "targetIndex": index }),
    };
    Obj::new()
        .set("op", "dealDamage")
        .set("amount", &0)
        .set("targetIndex", &target_index.unwrap_or(0))
        .set("mightOf", &might_of)
        .build()
}

/// TypeScript: `engine/src/builders.ts:156` (`draw`).
pub fn draw(count: i64, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "draw").set("count", &count).opt("targetIndex", target_index).build()
}

/// TypeScript: `engine/src/builders.ts:164` (`counterSpell`).
pub fn counter_spell(target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "counterSpell").set("targetIndex", &target_index.unwrap_or(0)).build()
}

/// R432.1 — "give a unit +N Might this turn". `min`/`max` are R477.3.b's
/// limitation, applied and remembered once: Ahri, Inquisitive's "-2 Might this
/// turn, to a minimum of 1" is `modifyMight(-2, "thisTurn", { min: 1 })`.
///
/// TypeScript: `engine/src/builders.ts:173` (`modifyMight`).
pub fn modify_might(amount: i64, duration: &Duration, limits: Option<&ModifyMightLimits>, target_index: Option<i64>) -> Effect {
    let (min, max) = match limits {
        Some(limits) => (limits.min, limits.max),
        None => (None, None),
    };
    Obj::new()
        .set("op", "modifyMight")
        .set("amount", &amount)
        .set("duration", duration)
        .set("targetIndex", &target_index.unwrap_or(0))
        .opt("min", min)
        .opt("max", max)
        .build()
}

/// Last Stand — "Double a friendly unit's Might this turn." (R432.1.a)
///
/// TypeScript: `engine/src/builders.ts:190` (`doubleMight`).
pub fn double_might(duration: &Duration, target_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "modifyMight")
        .set("double", &true)
        .set("duration", duration)
        .set("targetIndex", &target_index.unwrap_or(0))
        .build()
}

/// Fortified Position — "It gains [Shield 2] this combat."
///
/// TypeScript: `engine/src/builders.ts:195` (`grantKeywordFor`).
pub fn grant_keyword_for(keyword: &Keyword, duration: &Duration, value: Option<i64>, target_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "grantKeywordFor")
        .set("keyword", keyword)
        .set("duration", duration)
        .set("targetIndex", &target_index.unwrap_or(0))
        .opt("value", value)
        .build()
}

/// R180/R184 — "Play two 3 [M] Mech unit tokens to your base" (Ferrous
/// Forerunner) is `createToken("mech", 2, { to: "base" })`. Units enter
/// exhausted by default (R185.2.d); `ready` is R184.1's override.
///
/// Leave `to` out only when the text names no location: a unit token is then
/// played to its controller's base or a battlefield they control, their choice
/// (R185.2.a, R355.2.a). `tests/token-placement.test.ts` holds every card to
/// its printed text on this.
///
/// A Bomb (R187.12, 2026-10-09) prints [Deploy], so "play a Bomb gear token to
/// a battlefield" is `createToken("bomb")`: its controller chooses any
/// battlefield (R830.1.b). "Play three Bomb gear tokens to a single
/// battlefield" is `createToken("bomb", 3, { together: true })`.
///
/// TypeScript: `engine/src/builders.ts:225` (`createToken`).
pub fn create_token(token: &TokenKind, count: Option<i64>, options: Option<&CreateTokenOptions>) -> Effect {
    let none = CreateTokenOptions { ready: None, to: None, copy_of_target: None, copy_of_source: None, grants: None, together: None };
    let options = options.unwrap_or(&none);
    Obj::new()
        .set("op", "createToken")
        .set("token", token)
        .set("count", &count.unwrap_or(1))
        .opt("ready", options.ready)
        .opt("to", options.to.as_ref())
        .opt("together", options.together)
        .opt("copyOfTarget", options.copy_of_target)
        .opt("copyOfSource", options.copy_of_source)
        .opt("grants", options.grants.as_ref())
        .build()
}

/// "You may kill a gear. If you do, buff me." / "You may kill a unit you
/// control here to draw 1." where the thing killed (or returned) is chosen as a
/// target and the action is performed as the effect resolves. R359.3.e.14.b:
/// "if you do" asks whether the action was performed, so `then` happens only
/// when every object at `indices` was still a legal choice and has left the
/// board once `action` is done. A choice that became illegal (R359.3.e.5) or a
/// death that was replaced (R369) leaves `then` undone.
///
/// TypeScript: `engine/src/builders.ts:264` (`ifYouDo`).
pub fn if_you_do(action: &Effect, then: &Effect, indices: Option<&[i64]>) -> Effect {
    let indices: Vec<i64> = indices.map(<[i64]>::to_vec).unwrap_or_else(|| vec![0]);
    let on_board: Condition = Obj::new().set("kind", "targetsOnBoard").set("indices", &indices).build();
    let gone: Condition = Obj::new().set("kind", "targetsGone").set("indices", &indices).build();
    if_then(&on_board, &seq(&[action.clone(), if_then(&gone, then, None)]), None)
}

/// Possession — "Take control of it and recall it."
///
/// TypeScript: `engine/src/builders.ts:269` (`takeControl`).
pub fn take_control(duration: &Duration, options: Option<&TakeControlOptions>, target_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "takeControl")
        .set("duration", duration)
        .set("targetIndex", &target_index.unwrap_or(0))
        .opt("recall", options.and_then(|options| options.recall))
        .build()
}

/// R317.1.a — "…at end of turn", scheduling an effect rather than a duration.
///
/// TypeScript: `engine/src/builders.ts:283` (`delay`).
pub fn delay(at: &DelayedTiming, effect: &Effect) -> Effect {
    Obj::new().set("op", "delay").set("at", at).set("effect", effect).build()
}

/// `{ op, targetIndex }` with the index defaulting to 0, the shape of the
/// one-target builders below.
fn aimed(op: &str, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", op).set("targetIndex", &target_index.unwrap_or(0)).build()
}

/// R454 — send a unit to its controller's base. Not a move, so it contests nothing.
///
/// TypeScript: `engine/src/builders.ts:288` (`recall`).
pub fn recall(target_index: Option<i64>) -> Effect {
    aimed("recall", target_index)
}

/// Gust, Rebuke — "Return a unit … to its owner's hand."
///
/// TypeScript: `engine/src/builders.ts:293` (`returnToHand`).
pub fn return_to_hand(target_index: Option<i64>) -> Effect {
    aimed("returnToHand", target_index)
}

/// Brittle Steel — "Kill a gear." R412's kill, aimed at something chosen.
///
/// TypeScript: `engine/src/builders.ts:298` (`kill`).
pub fn kill(target_index: Option<i64>) -> Effect {
    aimed("kill", target_index)
}

/// R427 — Thrill of the Hunt's "Banish a friendly unit".
///
/// TypeScript: `engine/src/builders.ts:303` (`banish`).
pub fn banish(target_index: Option<i64>) -> Effect {
    aimed("banish", target_index)
}

/// R415 — First Mate's "ready another unit".
///
/// TypeScript: `engine/src/builders.ts:308` (`ready`).
pub fn ready(target_index: Option<i64>) -> Effect {
    aimed("ready", target_index)
}

/// R426 — Pit Rookie's "buff another friendly unit".
///
/// TypeScript: `engine/src/builders.ts:313` (`buff`).
pub fn buff(target_index: Option<i64>) -> Effect {
    aimed("buff", target_index)
}

/// R423 — Back Off's "[Stun] a unit".
///
/// TypeScript: `engine/src/builders.ts:318` (`stun`).
pub fn stun(target_index: Option<i64>) -> Effect {
    aimed("stun", target_index)
}

/// R369.3 — "I enter ready", and the conditional forms of it: Breakneck Mech's
/// "if you control another Mech", Xin Zhao's "if you have two or more other
/// units in your base".
///
/// TypeScript: `engine/src/builders.ts:327` (`entersReady`).
pub fn enters_ready(when: Option<&Condition>) -> EntryReplacementAbility {
    Obj::new().set("kind", "entryReplacement").set("ready", &true).opt("when", when).build()
}

/// Xin Zhao, Vigilant — "if you have two or more other units in your base".
///
/// TypeScript: `engine/src/builders.ts:336` (`controlsOtherUnits`).
pub fn controls_other_units(at_least: i64) -> Condition {
    Obj::new().set("kind", "controlsOtherUnits").set("atLeast", &at_least).build()
}

/// Lotus Trap — "Double all damage that would be dealt to it this turn."
///
/// TypeScript: `engine/src/builders.ts:341` (`scaleDamage`).
pub fn scale_damage(factor: i64, duration: &Duration, target_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "scaleDamage")
        .set("targetIndex", &target_index.unwrap_or(0))
        .set("factor", &factor)
        .set("duration", duration)
        .build()
}

/// R437 — "Prevent the next X [source] damage…". Omit `targetIndex` for
/// Unyielding Spirit's "prevent all spell and ability damage this turn", which
/// names no unit.
///
/// TypeScript: `engine/src/builders.ts:354` (`preventDamage`).
pub fn prevent_damage(amount: &EffectPreventDamageAmount, duration: &Duration, options: Option<&PreventDamageOptions>) -> Effect {
    let from = match options.and_then(|options| options.from.as_ref()) {
        Some(from) => to_json(from),
        None => json!("any"),
    };
    Obj::new()
        .set("op", "preventDamage")
        .set("amount", amount)
        .set("from", &from)
        .set("duration", duration)
        .opt("targetIndex", options.and_then(|options| options.target_index))
        .build()
}

/// R142 — Soraka's "instead **heal it**".
///
/// TypeScript: `engine/src/builders.ts:371` (`heal`).
pub fn heal(target_index: Option<i64>) -> Effect {
    aimed("heal", target_index)
}

/// R414 — "heal it, **exhaust it**, and recall it".
///
/// TypeScript: `engine/src/builders.ts:376` (`exhaust`).
pub fn exhaust(target_index: Option<i64>) -> Effect {
    aimed("exhaust", target_index)
}

/// R369 — a replacement effect that intercedes in a death. Soraka, Wanderer:
/// "If another unit you control here would die … instead heal it, exhaust it,
/// and recall it." The dying unit is target 0 of `instead`.
///
/// TypeScript: `engine/src/builders.ts:385` (`replacesDeath`).
pub fn replaces_death(scope: &PassiveScope, instead: &Effect, options: Option<&ReplacesDeathOptions>) -> ReplacementAbility {
    Obj::new()
        .set("kind", "replacement")
        .set("on", "dies")
        .set("scope", scope)
        .set("instead", instead)
        .opt("oncePerTurn", options.and_then(|options| options.once_per_turn))
        .build()
}

/// R730.1 — Kha'Zix, Mutating Horror's "gain 2 XP".
///
/// TypeScript: `engine/src/builders.ts:402` (`gainXP`).
pub fn gain_xp(amount: i64) -> Effect {
    Obj::new().set("op", "gainXP").set("amount", &amount).build()
}

/// R433 — Switcheroo's "Swap the Might of two units at the same battlefield".
///
/// TypeScript: `engine/src/builders.ts:407` (`swapMight`).
pub fn swap_might(duration: &Duration, target_index: Option<i64>, other_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "swapMight")
        .set("duration", duration)
        .set("targetIndex", &target_index.unwrap_or(0))
        .set("otherIndex", &other_index.unwrap_or(1))
        .build()
}

/// Tideturner — "Move me to its location and it to my original location."
///
/// TypeScript: `engine/src/builders.ts:416` (`swapLocations`).
pub fn swap_locations(target_index: Option<i64>) -> Effect {
    aimed("swapLocations", target_index)
}

/// Rampage — "They deal damage equal to their Mights to each other."
///
/// TypeScript: `engine/src/builders.ts:421` (`mutualDamage`).
pub fn mutual_damage(target_index: Option<i64>, other_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "mutualDamage")
        .set("targetIndex", &target_index.unwrap_or(0))
        .set("otherIndex", &other_index.unwrap_or(1))
        .build()
}

/// Targon's Peak — "ready 2 runes at the end of this turn".
///
/// TypeScript: `engine/src/builders.ts:426` (`readyRunes`).
pub fn ready_runes(count: i64) -> Effect {
    Obj::new().set("op", "readyRunes").set("count", &count).build()
}

/// Seat of Power — "draw 1 for each other battlefield you or allies control".
///
/// TypeScript: `engine/src/builders.ts:431` (`drawPerBattlefield`).
pub fn draw_per_battlefield(options: Option<&DrawPerBattlefieldOptions>) -> Effect {
    Obj::new().set("op", "drawPerBattlefield").opt("excludeSource", options.and_then(|options| options.exclude_source)).build()
}

/// Threshold of the Gray — "the attacker and defender each [Add] [1]".
///
/// TypeScript: `engine/src/builders.ts:441` (`addEnergyToEach`).
pub fn add_energy_to_each(amount: i64) -> Effect {
    Obj::new().set("op", "addEnergyToEach").set("amount", &amount).build()
}

/// Scuttle Crab — "You can look at their facedown cards this turn."
///
/// TypeScript: `engine/src/builders.ts:446` (`seeFacedown`).
pub fn see_facedown(duration: Option<&Duration>) -> Effect {
    Obj::new().set("op", "seeFacedown").set("duration", duration.unwrap_or(&Duration::ThisTurn)).build()
}

/// Vex, Apathetic — "They can't move it this turn."
///
/// TypeScript: `engine/src/builders.ts:451` (`restrictMovement`).
pub fn restrict_movement(duration: &Duration, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "restrictMovement").set("duration", duration).set("targetIndex", &target_index.unwrap_or(0)).build()
}

/// Thrill of the Hunt — "Banish a friendly unit, then its owner plays it…".
///
/// TypeScript: `engine/src/builders.ts:456` (`banishThenPlay`).
pub fn banish_then_play(target_index: Option<i64>, destination_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "banishThenPlay")
        .set("targetIndex", &target_index.unwrap_or(0))
        .set("destinationIndex", &destination_index.unwrap_or(1))
        .build()
}

/// Temporal Breach — "Banish a unit, then its owner plays it **to the same
/// location**". No destination is chosen, so none is indexed.
///
/// TypeScript: `engine/src/builders.ts:464` (`banishThenReplay`).
pub fn banish_then_replay(target_index: Option<i64>) -> Effect {
    aimed("banishThenPlay", target_index)
}

/// Teemo, Strategist — "Deal 1 to an enemy unit here **for each card with
/// [Hidden]**" among the cards this resolution has revealed (R424.1.a.3) from
/// its controller's Main Deck.
///
/// TypeScript: `engine/src/builders.ts:473` (`dealDamagePerRevealed`).
pub fn deal_damage_per_revealed(amount: i64, keyword: &Keyword, target_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "dealDamage")
        .set("amount", &amount)
        .set("targetIndex", &target_index.unwrap_or(0))
        .set("perRevealed", &json!({ "keyword": keyword }))
        .build()
}

/// Teemo, Strategist — "…then recycle them": the revealed cards, to the bottom.
///
/// TypeScript: `engine/src/builders.ts:482` (`recycleRevealed`).
pub fn recycle_revealed() -> Effect {
    Obj::new().set("op", "recycleRevealed").build()
}

/// Guerilla Warfare — "Return up to two cards with [Hidden] from your trash to
/// your hand."
///
/// TypeScript: `engine/src/builders.ts:490` (`returnFromTrash`).
pub fn return_from_trash(count: i64, keyword: Option<&Keyword>) -> Effect {
    Obj::new().set("op", "returnFromTrash").set("count", &count).opt("keyword", keyword).build()
}

/// Guerilla Warfare — "You can hide cards ignoring costs this turn."
///
/// TypeScript: `engine/src/builders.ts:499` (`hideIgnoringCosts`).
pub fn hide_ignoring_costs(duration: Option<&Duration>) -> Effect {
    Obj::new().set("op", "grantFreeHide").set("duration", duration.unwrap_or(&Duration::ThisTurn)).build()
}

/// Swift Scout — "You may pay [1] to hide a card with [Hidden] instead of [A]."
/// R811.1.b's Hide cost, with an alternative the Hide action may choose.
///
/// TypeScript: `engine/src/builders.ts:507` (`alternativeHideCost`).
pub fn alternative_hide_cost(cost: &Cost) -> HideCostAbility {
    Obj::new().set("kind", "hideCost").set("cost", cost).build()
}

/// R818.1.c.2 — "[Cost]: Attach this gear to a unit you control."
///
/// TypeScript: `engine/src/builders.ts:512` (`attachSelf`).
pub fn attach_self(target_index: Option<i64>) -> Effect {
    aimed("attachSelf", target_index)
}

/// "Choose an opponent. They score 1 point." Omit `targetIndex` for the plain
/// "score 1 point", which is the ability's own controller scoring.
///
/// TypeScript: `engine/src/builders.ts:521` (`scorePoint`).
pub fn score_point(amount: Option<i64>, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "scorePoint").set("amount", &amount.unwrap_or(1)).opt("targetIndex", target_index).build()
}

/// R424 — "Reveal N cards from [zone]". Omit `count` for R424.3.a's whole zone
/// ("reveal your hand"); omit `targetIndex` for your own.
///
/// TypeScript: `engine/src/builders.ts:533` (`reveal`).
pub fn reveal(from: &EffectRevealFrom, count: Option<i64>, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "reveal").set("from", from).opt("count", count).opt("targetIndex", target_index).build()
}

/// R422 — "Discard X". Omit `targetIndex` for "discard X" (yourself).
///
/// TypeScript: `engine/src/builders.ts:547` (`discard`).
pub fn discard(count: i64, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "discard").set("count", &count).opt("targetIndex", target_index).build()
}

/// R440 — "[Burn X]": the top X of a Main Deck into that player's trash.
///
/// TypeScript: `engine/src/builders.ts:556` (`burn`).
pub fn burn(count: i64, target_index: Option<i64>) -> Effect {
    Obj::new().set("op", "burn").set("count", &count).opt("targetIndex", target_index).build()
}

/// R416 — "Recycle N cards from your hand."
///
/// TypeScript: `engine/src/builders.ts:565` (`recycleFromHand`).
pub fn recycle_from_hand(count: i64) -> Effect {
    Obj::new().set("op", "recycleFromHand").set("count", &count).build()
}

/// R436.3 — "Predict X". [Vision] (R817) is `predict(1)`.
///
/// TypeScript: `engine/src/builders.ts:570` (`predict`).
pub fn predict(count: Option<i64>) -> Effect {
    Obj::new().set("op", "predict").set("count", &count.unwrap_or(1)).build()
}

/// TypeScript: `engine/src/builders.ts:574` (`lookAtTop`).
pub fn look_at_top(count: i64, keep: i64) -> Effect {
    Obj::new().set("op", "lookAtTop").set("count", &count).set("keep", &keep).build()
}

/// Sabotage — "Choose a non-unit card from it, and recycle that card."
///
/// TypeScript: `engine/src/builders.ts:579` (`recycleFromOpponentHand`).
pub fn recycle_from_opponent_hand(exclude: Option<&EffectRecycleFromOpponentHandExclude>, player_index: Option<i64>) -> Effect {
    Obj::new().set("op", "recycleFromOpponentHand").opt("exclude", exclude).opt("playerIndex", player_index).build()
}

/// R420 — Irresistible Faefolk's "move an enemy unit to that battlefield".
///
/// TypeScript: `engine/src/builders.ts:591` (`moveUnit`).
pub fn move_unit(to: Option<&MoveUnitTo>, target_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "moveUnit")
        .set("targetIndex", &target_index.unwrap_or(0))
        .set("to", to.unwrap_or(&MoveUnitTo::SourceLocation))
        .build()
}

/// R355.2.b / R822.1.d — rules text widening where a unit may be played.
/// [Ambush] itself is a keyword, not this: R822.4 makes having it a
/// characteristic other cards check.
///
/// TypeScript: `engine/src/builders.ts:603` (`playPermission`).
pub fn play_permission(permission: &PlayPermission) -> PlayPermissionAbility {
    Obj::new().set("kind", "playPermission").set("permission", permission).build()
}

/// Rengar, Trophy Hunter — "I can be played to a battlefield where there are enemy units."
///
/// TypeScript: `engine/src/builders.ts:610` (`ambushEnemyBattlefields`).
pub const AMBUSH_ENEMY_BATTLEFIELDS: PlayPermissionAbility = PlayPermissionAbility {
    kind: PlayPermissionAbilityKind::PlayPermission,
    permission: PlayPermission::WhereEnemyUnits {},
    for_friendly_units: None,
};

// Conditions (R383.2.a.1). `ifThen` is the effect-level form — the conditional
// statement that sits *after* the instruction. The trigger-level form is a
// `requires` on the ability itself, not a builder.

/// TypeScript: `engine/src/builders.ts:618` (`ifThen`).
pub fn if_then(test: &Condition, then: &Effect, otherwise: Option<&Effect>) -> Effect {
    Obj::new().set("op", "conditional").set("test", test).set("then", then).opt("otherwise", otherwise).build()
}

/// R812 — Noxus Hopeful's "[Legion] — I cost [2] less." The keyword is
/// shorthand for the condition, so the builder takes the reduction and supplies
/// it (R812.1.b.1).
///
/// TypeScript: `engine/src/builders.ts:636` (`legionCostReduction`).
pub fn legion_cost_reduction(reduce: &AbilityCostChosenReducePlayCost) -> CostModifierAbility {
    Obj::new().set("kind", "costModifier").set("reduce", reduce).set("when", &json!({ "kind": "legion" })).build()
}

/// R820 — "[Repeat] [Cost]". Several on one card are independent of each other
/// (R820.1.c.2), so a card that prints three carries three of these.
///
/// TypeScript: `engine/src/builders.ts:648` (`repeat`).
pub fn repeat(costs: &[RepeatCosts]) -> RepeatAbility {
    Obj::new().set("kind", "repeat").set("costs", &ability_costs(costs)).build()
}

/// Syndra, Transcendent — "While I'm in a showdown, your spells have [Repeat]
/// [2][Chaos]"; Kennen — "give it [Flow] equal to its cost this turn". Granting
/// a keyword whose value is a Cost rather than a number.
///
/// TypeScript: `engine/src/builders.ts:657` (`grantCostKeyword`).
pub fn grant_cost_keyword(keyword: &ModificationGrantCostKeywordKeyword, costs: &[RepeatCosts]) -> Modification {
    Obj::new()
        .set("layer", "ability")
        .set("op", "grantCostKeyword")
        .set("keyword", keyword)
        .set("costs", &ability_costs(costs))
        .build()
}

/// `costs.map(asAbilityCost)`, as JSON.
fn ability_costs<T: Serialize>(costs: &[T]) -> Vec<Value> {
    costs.iter().map(|each| ability_cost_value(&to_json(each))).collect()
}

/// `asAbilityCost` on the JSON of either shape: `"kind" in each ? each :
/// { kind: "pay", cost: { ...FREE, ...each } }`.
fn ability_cost_value(each: &Value) -> Value {
    if each.get("kind").is_some() {
        return each.clone();
    }
    let free = to_json(&crate::cost::free());
    let cost = Obj::new().spread(free).spread(each.clone()).value();
    Obj::new().set("kind", "pay").set("cost", &cost).value()
}

/// A bare resource amount is the common case, so the cost-keyword builders take
/// one directly; anything else is already an `AbilityCost`.
///
/// The builders here map their costs through `ability_cost_value`, the same
/// step on JSON (an `AdditionalCostCost` is not a `RepeatCosts`), so this typed
/// form has no caller outside the tests.
///
/// TypeScript: `engine/src/builders.ts:673` (`asAbilityCost`).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn as_ability_cost(each: &RepeatCosts) -> AbilityCost {
    build(ability_cost_value(&to_json(each)))
}

/// R356.3 / R356.4 — a board ability that changes what *other* cards cost.
/// Helm of Suppression: `costAura({ affects: "enemy", match: { type: "spell" },
/// increase: { energy: 1 } })`.
///
/// TypeScript: `engine/src/builders.ts:682` (`costAura`).
pub fn cost_aura(spec: &CostAuraSpec) -> CostAuraAbility {
    Obj::new().set("kind", "costAura").spread(to_json(spec)).build()
}

/// Syndra, Transcendent — "your spells have [Repeat] [2][Chaos]". A board
/// ability granting a cost-valued keyword to cards that are not permanents.
///
/// TypeScript: `engine/src/builders.ts:692` (`keywordAura`).
pub fn keyword_aura(spec: &KeywordAuraSpec) -> KeywordAuraAbility {
    let mut rest = to_json(spec);
    if let Value::Object(fields) = &mut rest {
        fields.shift_remove("costs");
    }
    Obj::new().set("kind", "keywordAura").spread(rest).set("costs", &ability_costs(&spec.costs)).build()
}

/// "Each player draws 1." The inner effect names the player it is running for
/// by `targetIndex`, counting past whatever the outer effect already chose.
///
/// TypeScript: `engine/src/builders.ts:705` (`forEachPlayer`).
pub fn for_each_player(each: &Effect, who: Option<&EffectForEachPlayerWho>) -> Effect {
    let who = match who {
        Some(who) => to_json(who),
        None => json!("each"),
    };
    Obj::new().set("op", "forEachPlayer").set("who", &who).set("each", each).build()
}

/// A printed "can't" — one builder for the whole family, since they are one
/// sentence with a different verb.
///
/// `scope` says whose action is forbidden: `{ target: "self" }` for "I can't be
/// readied", `{ target: "allUnits" }` for Minotaur Reckoner's "Units can't move
/// to base".
///
/// TypeScript: `engine/src/builders.ts:720` (`restrict`).
pub fn restrict(restriction: &Restriction, scope: Option<&PassiveScope>, when: Option<&PassiveCondition>) -> PassiveAbility {
    let modification: Modification = Obj::new().set("layer", "ability").set("op", "restrict").set("restriction", restriction).build();
    let scope = scope.cloned().unwrap_or_else(self_scope);
    passive(&scope, &modification, when)
}

/// A "can't" whose subject is not a permanent — a player, a battlefield, a
/// spell on the chain. Swept off the board rather than layered; see
/// `restrictions.ts` for why the family is split in two.
///
/// TypeScript: `engine/src/builders.ts:733` (`restrictionAura`).
pub fn restriction_aura(what: &EffectRestrictPlayerRestrictionWhat, affects: &AbilityCostAuraAffects, rest: Option<&RestrictionAuraRest>) -> RestrictionAuraAbility {
    let rest = match rest {
        Some(rest) => to_json(rest),
        None => json!({}),
    };
    Obj::new().set("kind", "restrictionAura").set("what", what).set("affects", affects).spread(rest).build()
}

/// Brynhir — "opponents can't play cards this turn". A board restriction with a
/// duration, aimed at a chosen player.
///
/// TypeScript: `engine/src/builders.ts:745` (`restrictPlayer`).
pub fn restrict_player(restriction: &EffectRestrictPlayerRestriction, duration: Option<&Duration>, target_index: Option<i64>) -> Effect {
    Obj::new()
        .set("op", "restrictPlayer")
        .set("restriction", restriction)
        .set("duration", duration.unwrap_or(&Duration::ThisTurn))
        .set("targetIndex", &target_index.unwrap_or(0))
        .build()
}

/// "I can't be chosen by enemy spells and abilities."
///
/// TypeScript: `engine/src/builders.ts:754` (`untargetable`).
pub fn untargetable(by: Option<&UntargetableBy>, when: Option<&PassiveCondition>) -> PassiveAbility {
    let by = by.copied().unwrap_or(UntargetableBy::Enemy);
    let restriction: Restriction =
        Obj::new().set("what", "beChosen").opt("by", if by == UntargetableBy::Enemy { Some(by) } else { None }).build();
    restrict(&restriction, Some(&self_scope()), when)
}

/// One arm of a "Choose one —", with whatever that arm chooses for itself.
///
/// TypeScript: `engine/src/builders.ts:766` (`mode`).
pub fn mode(effect: &Effect, targeting: Option<&Targeting>) -> Mode {
    Obj::new().set("effect", effect).opt("targeting", targeting).build()
}

/// R827 — "[Empower] [Cost]": an activated ability that Empowers its own
/// source, playable only while it is not already Empowered (R827.1.c.1).
///
/// TypeScript: `engine/src/builders.ts:774` (`empower`).
pub fn empower(costs: &[RepeatCosts]) -> EmpowerAbility {
    Obj::new().set("kind", "empower").set("costs", &ability_costs(costs)).build()
}

/// `{ layer: "ability", op: "grantAbility", ability }`.
fn grant_ability(ability: &Ability) -> Modification {
    Obj::new().set("layer", "ability").set("op", "grantAbility").set("ability", ability).build()
}

/// R828 — "[Empowered][>] [Text]": "While I have the Empowered status, this
/// card gains '[Text]'."
///
/// R828.1.d is why the granted ability is usually a trigger: an Empowered
/// ability whose condition is "when I become Empowered" is active in time to
/// fire on the event that switched it on.
///
/// TypeScript: `engine/src/builders.ts:788` (`empowered`).
pub fn empowered(ability: &Ability) -> PassiveAbility {
    let condition: PassiveCondition = build(json!({ "when": "empowered" }));
    passive(&self_scope(), &grant_ability(ability), Some(&condition))
}

/// R824 — "[Level N][>] [Text]": "While you have [N] or more XP, this card
/// gains '[Text]'." The same sentence as [Empowered] with a different
/// condition, so it is the same modification.
///
/// TypeScript: `engine/src/builders.ts:801` (`level`).
pub fn level(n: i64, ability: &Ability) -> PassiveAbility {
    let condition: PassiveCondition = build(json!({ "when": "xpAtLeast", "amount": n }));
    passive(&self_scope(), &grant_ability(ability), Some(&condition))
}

/// R829 — "[Flow] [Cost]": play it from your trash for this instead of its
/// printed cost, then it is banished rather than trashed again.
///
/// TypeScript: `engine/src/builders.ts:813` (`flow`).
pub fn flow(costs: &[RepeatCosts]) -> FlowAbility {
    Obj::new().set("kind", "flow").set("costs", &ability_costs(costs)).build()
}

/// TypeScript: `engine/src/builders.ts:817` (`additionalCost`).
pub fn additional_cost(cost: &AdditionalCostCost, optional: Option<bool>) -> AdditionalCostAbility {
    // R356.2.a.1 — an additional cost with no "may" on it is mandatory.
    let optional = optional.unwrap_or(true);
    let list: Vec<Value> = match to_json(cost) {
        Value::Array(list) => list,
        one => vec![one],
    };
    let costs: Vec<Value> = list.iter().map(ability_cost_value).collect();
    Obj::new()
        .set("kind", "additionalCost")
        .set("costs", &costs)
        .opt("optional", if optional { Some(optional) } else { None })
        .build()
}

/// Astral Heron — "your next card costs [2][A][A] less".
///
/// TypeScript: `engine/src/builders.ts:831` (`discountNextCard`).
pub fn discount_next_card(reduce: &Cost) -> Effect {
    Obj::new().set("op", "discountNextCard").set("reduce", reduce).build()
}

/// R383.2.a.1 — a gate made of several clauses that must all be true.
///
/// TypeScript: `engine/src/builders.ts:836` (`allOf`).
pub fn all_of(of: &[Condition]) -> Condition {
    Obj::new().set("kind", "all").set("of", of).build()
}

/// Back Off — "If you played this from your hand, draw 1."
///
/// TypeScript: `engine/src/builders.ts:841` (`playedFrom`).
pub fn played_from(zone: &PlaySource) -> Condition {
    Obj::new().set("kind", "playedFrom").set("zone", zone).build()
}

/// Evelynn, Entrancing — "…on your turn".
///
/// TypeScript: `engine/src/builders.ts:846` (`onYourTurn`).
pub const ON_YOUR_TURN: Condition = Condition::YourTurn {};

/// R205 — "if you paid the additional cost".
///
/// TypeScript: `engine/src/builders.ts:849` (`paidAdditionalCost`).
pub const PAID_ADDITIONAL_COST: Condition = Condition::PaidAdditionalCost {};

/// Vex, Apathetic — "while I'm at a battlefield".
///
/// TypeScript: `engine/src/builders.ts:852` (`atBattlefield`).
pub const AT_BATTLEFIELD: Condition = Condition::SourceAtBattlefield {};

/// Kinkou Initiate — "if your other units have total Might 5 or more".
///
/// TypeScript: `engine/src/builders.ts:855` (`otherUnitsTotalMight`).
pub fn other_units_total_might(at_least: i64) -> Condition {
    Obj::new().set("kind", "totalMight").set("of", "otherFriendlyUnits").set("atLeast", &at_least).build()
}

/// En Garde — "if it is the only unit you control there"; Kha'Zix, Mutating
/// Horror — "if an enemy unit is alone here".
///
/// TypeScript: `engine/src/builders.ts:863` (`aloneThere`).
pub fn alone_there(subject: &ConditionAloneThereSubject, units: &ConditionAloneThereUnits, target_index: Option<i64>) -> Condition {
    Obj::new().set("kind", "aloneThere").set("subject", subject).set("units", units).opt("targetIndex", target_index).build()
}

// Passive abilities (R477). These modify characteristics rather than resolving,
// so they never touch the chain — the layer pipeline reads them live.

/// TypeScript: `engine/src/builders.ts:879` (`passive`).
pub fn passive(scope: &PassiveScope, modification: &Modification, condition: Option<&PassiveCondition>) -> PassiveAbility {
    Obj::new().set("kind", "passive").set("scope", scope).set("modification", modification).opt("condition", condition).build()
}

/// `{ target: "otherFriendlyUnits", here }`.
fn other_friendly_units(here: bool) -> PassiveScope {
    PassiveScope::OtherFriendlyUnits { here: Some(here), tag: None }
}

/// Garen, Commander — "Other friendly units have +1 Might here."
///
/// TypeScript: `engine/src/builders.ts:893` (`anthemMight`).
pub fn anthem_might(amount: i64, here: Option<bool>) -> PassiveAbility {
    let modification: Modification = Obj::new().set("layer", "arithmetic").set("op", "addMight").set("amount", &amount).build();
    passive(&other_friendly_units(here.unwrap_or(true)), &modification, None)
}

/// Petal Pixie — "I have +1 Might for each of your units with [Temporary] at my
/// battlefield." A passive on the counting unit itself, since the subject of
/// "I have" is the source.
///
/// TypeScript: `engine/src/builders.ts:906` (`mightPerUnit`).
pub fn might_per_unit(amount: i64, count: &ModificationGrantKeywordPer) -> PassiveAbility {
    let modification: Modification =
        Obj::new().set("layer", "arithmetic").set("op", "addMightPer").set("amount", &amount).set("count", count).build();
    passive(&self_scope(), &modification, None)
}

/// Captain Farron — "Other friendly units here have [Assault]."
///
/// TypeScript: `engine/src/builders.ts:919` (`anthemKeyword`).
pub fn anthem_keyword(keyword: &Keyword, here: Option<bool>, value: Option<i64>) -> PassiveAbility {
    let modification: Modification =
        Obj::new().set("layer", "ability").set("op", "grantKeyword").set("keyword", keyword).opt("value", value).build();
    passive(&other_friendly_units(here.unwrap_or(true)), &modification, None)
}

/// A spell's rules text lives as a single ability holding its effect.
///
/// TypeScript: `engine/src/builders.ts:933` (`spell`).
pub fn spell(id: &str, name: &str, cost: &Cost, effect: &Effect, keywords: Option<&[Keyword]>) -> CardInstance {
    let ability = activated(&[], effect, Some(&AbilityTiming::Default));
    Obj::new()
        .set("id", id)
        .set("name", name)
        .set("type", "spell")
        .set("cost", cost)
        .set("keywords", keywords.unwrap_or(&[]))
        .set("abilities", &[ability])
        .build()
}

/// A basic rune (R164.2): exhaust for 1 Energy, or recycle for 1 Power of its
/// own domain. Both abilities are printed with [Reaction].
///
/// TypeScript: `engine/src/builders.ts:954` (`basicRune`).
pub fn basic_rune(id: &str, domain: &Domain) -> CardInstance {
    let domain_name = crate::state::domain_key(domain);
    // R164 — a basic rune is a printed card, and the pool prints them in title
    // case ("Body Rune"). Matching the printed name is what lets anything
    // keyed on it — the UI's card art, a card that names a rune — find it.
    let mut letters = domain_name.chars();
    let name = match letters.next() {
        Some(first) => format!("{}{} Rune", first.to_uppercase(), letters.as_str()),
        None => " Rune".into(),
    };
    let reaction = AbilityTiming::Reaction;
    let abilities = [
        activated(&[EXHAUST_SELF], &add_energy(1, None), Some(&reaction)),
        activated(&[RECYCLE_SELF], &add_power(&EffectAddPowerDomain::SelfDomain, 1, None), Some(&reaction)),
    ];
    Obj::new()
        .set("id", id)
        .set("name", &name)
        // R164.2 — a rune's two abilities. R416 puts no ready requirement on the
        // recycle, so one rune yields an energy *and* a power.
        .set("text", &format!("[Reaction] Exhaust: Add [1]. [Reaction] Recycle: Add [{domain_name}]."))
        .set("type", "rune")
        .set("cost", &crate::cost::free())
        .set("domain", domain)
        .set("keywords", &[] as &[Keyword])
        .set("abilities", &abilities)
        .build()
}

/// R430.4.b / R430.5 — "Channel X rune(s)", optionally exhausted, optionally
/// with what to do when R430.3 leaves you short.
///
/// TypeScript: `engine/src/builders.ts:979` (`channel`).
pub fn channel(count: i64, options: Option<&ChannelOptions>) -> Effect {
    Obj::new()
        .set("op", "channel")
        .set("count", &count)
        .opt("exhausted", options.and_then(|options| options.exhausted))
        .opt("ifShort", options.and_then(|options| options.if_short.as_ref()))
        .build()
}

/// R194.3.a — Aspirant's Climb: "Increase the points needed to win the game".
///
/// TypeScript: `engine/src/builders.ts:992` (`raiseVictoryScore`).
pub fn raise_victory_score(by: i64) -> Effect {
    Obj::new().set("op", "raiseVictoryScore").set("by", &by).build()
}

/// R716 — take an Equipment off the unit it is attached to.
///
/// TypeScript: `engine/src/builders.ts:997` (`detach`).
pub fn detach(target_index: Option<i64>) -> Effect {
    aimed("detach", target_index)
}

/// R194.3 — "within X points of the Victory Score".
///
/// TypeScript: `engine/src/builders.ts:1002` (`nearVictory`).
pub fn near_victory(who: &ConditionNearVictoryWho, within: i64) -> Condition {
    Obj::new().set("kind", "nearVictory").set("who", who).set("within", &within).build()
}

// Radiance (Core Rules 2026-10-09). [Disarm] is a keyword with a value, like
// [Assault]: `keywords: ["disarm"]` and `disarm: 2` on the card.

/// R832 (2026-10-09) — "[Show Off] a Mech" is `showOff({ tag: "Mech" })`, "a
/// gear" `showOff({ type: "gear" })`, "a card" `showOff({ card: true })`, "a
/// card with [Hidden]" `showOff({ card: true, keyword: "hidden" })`, "a card
/// with Energy cost [7] or more" `showOff({ card: true, minEnergy: 7 })`.
///
/// TypeScript: `engine/src/builders.ts:1018` (`showOff`).
pub fn show_off(r#match: Option<&ShowOffMatch>) -> ShowOffAbility {
    let r#match = match r#match {
        Some(r#match) => to_json(r#match),
        None => json!({}),
    };
    Obj::new().set("kind", "showOff").set("match", &r#match).build()
}

/// R832.1.c.1 — "if you showed off" (a unit's entry, its play trigger, a spell).
///
/// TypeScript: `engine/src/builders.ts:1023` (`showedOff`).
pub const SHOWED_OFF: Condition = Condition::ShowedOff {};

/// R832.1.d — "equal to that unit's Might" / "its Power cost": `effect` with
/// what was shown off written into its `amount` (or its `count`, for an effect
/// that has one and no `amount`). Primordial Roar is
/// `withShownOff("might", dealDamage(0, 0))`; The Empyrean's Predict is
/// `withShownOff("power", predict(0))`. Does nothing when nothing was shown.
///
/// TypeScript: `engine/src/builders.ts:1032` (`withShownOff`).
pub fn with_shown_off(read: &EffectWithShownOffRead, effect: &Effect) -> Effect {
    Obj::new().set("op", "withShownOff").set("read", read).set("effect", effect).build()
}

/// R414 — "When I become exhausted" (a unit or a gear).
///
/// TypeScript: `engine/src/builders.ts:1037` (`whenIBecomeExhausted`).
pub const WHEN_I_BECOME_EXHAUSTED: TriggerCondition =
    TriggerCondition::Exhausted { subject: TriggerSubject::SelfRef, other: None, card_type: None, at_least: None, by_you: None };

/// "Banish the top card of your Main Deck. Until your next Ending Phase, you
/// may play that card." (the default), or with `"now"` and `ignoreEnergy`,
/// Clocktower Guardian's "You may play it, ignoring its Energy cost."
///
/// TypeScript: `engine/src/builders.ts:1044` (`banishTopToPlay`).
pub fn banish_top_to_play(until: Option<&EffectBanishTopToPlayUntil>, options: Option<&BanishTopToPlayOptions>) -> Effect {
    let until = match until {
        Some(until) => to_json(until),
        None => json!("nextEndingPhase"),
    };
    Obj::new()
        .set("op", "banishTopToPlay")
        .set("until", &until)
        .opt("ignoreEnergy", options.and_then(|options| options.ignore_energy))
        .build()
}

/// R477.1.a.1 — "Its base Might becomes 5 this turn" is `setBaseMight(5)`;
/// "my base Might become equal to that card's Energy cost" is
/// `setBaseMight({ energyCostOf: 0 }, "thisTurn", "source")` on a trigger with
/// `targetsSubject` (the played card is target 0).
///
/// TypeScript: `engine/src/builders.ts:1061` (`setBaseMight`).
pub fn set_base_might(amount: &SetBaseMightAmount, duration: Option<&Duration>, target: Option<&DealMightDamageFrom>) -> Effect {
    let target_index = match target {
        None => Some(0),
        Some(DealMightDamageFrom::Literal(DealMightDamageFromLiteral::Source)) => None,
        Some(DealMightDamageFrom::Number(index)) => Some(*index),
    };
    let obj = Obj::new()
        .set("op", "setBaseMight")
        .set("duration", duration.unwrap_or(&Duration::ThisTurn))
        .opt("targetIndex", target_index);
    match amount {
        SetBaseMightAmount::Number(amount) => obj.set("amount", amount),
        SetBaseMightAmount::Obj(of) => obj.set("energyCostOf", &of.energy_cost_of),
    }
    .build()
}

/// "You may play this from your trash for [cost]" as the effect of a trigger
/// that works from the trash (`fromTrash: true`): R356.1.a's alternate base
/// cost, for this card alone, played with the next action at any timing.
/// `banish` is Forbidden Technique's "Then banish this."
///
/// TypeScript: `engine/src/builders.ts:1080` (`playThisFromTrashFor`).
pub fn play_this_from_trash_for(cost: &Cost, options: Option<&PlayThisFromTrashForOptions>) -> Effect {
    Obj::new()
        .set("op", "grantPlayFromTrash")
        .set("onlySource", &true)
        .set("forCost", cost)
        .set("immediate", &true)
        .set("anyTiming", &true)
        .set("duration", "thisTurn")
        .opt("banishOnLeave", options.and_then(|options| options.banish))
        .build()
}
