//! Port of `engine/src/builders.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `onlyInShowdowns` (engine/src/builders.ts:91)
// - `exhaustSelf` (engine/src/builders.ts:106)
// - `recycleSelf` (engine/src/builders.ts:107)
// - `ambushEnemyBattlefields` (engine/src/builders.ts:610)
// - `onYourTurn` (engine/src/builders.ts:846)
// - `paidAdditionalCost` (engine/src/builders.ts:849)
// - `atBattlefield` (engine/src/builders.ts:852)
// - `showedOff` (engine/src/builders.ts:1023)
// - `whenIBecomeExhausted` (engine/src/builders.ts:1037)

/// TypeScript: `engine/src/builders.ts:53` (`addEnergy`).
pub fn add_energy(amount: i64, restriction: Option<&PaymentRestriction>) -> Effect {
    todo!("port engine/src/builders.ts:53 addEnergy")
}

/// TypeScript: `engine/src/builders.ts:65` (`addPower`).
pub fn add_power(domain: &EffectAddPowerDomain, amount: i64, restriction: Option<&PaymentRestriction>) -> Effect {
    todo!("port engine/src/builders.ts:65 addPower")
}

/// "Use only to play spells" — and "…or use gear abilities" with the flag.
///
/// TypeScript: `engine/src/builders.ts:79` (`onlyFor`).
pub fn only_for(card_type: &CardType, or_its_abilities: Option<True>) -> PaymentRestriction {
    todo!("port engine/src/builders.ts:79 onlyFor")
}

/// The inner effect, aimed at the ability's own source (Adaptatron's "buff me").
///
/// TypeScript: `engine/src/builders.ts:96` (`onSource`).
pub fn on_source(effect: &Effect) -> Effect {
    todo!("port engine/src/builders.ts:96 onSource")
}

/// TypeScript: `engine/src/builders.ts:100` (`seq`).
pub fn seq(steps: &[Effect]) -> Effect {
    todo!("port engine/src/builders.ts:100 seq")
}

/// R422 — "discard 1" as a cost. R422.1.a leaves the choice to the discarding
/// player, so this is a `chosen` cost with the hand as its pool.
///
/// TypeScript: `engine/src/builders.ts:113` (`discardCost`).
pub fn discard_cost(count: Option<i64>) -> AbilityCost {
    todo!("port engine/src/builders.ts:113 discardCost")
}

/// "Kill a friendly unit as an additional cost", and the rest of the family.
/// The filter says what may be named; the verb says what happens to it.
///
/// TypeScript: `engine/src/builders.ts:121` (`chosenCost`).
pub fn chosen_cost(does: &AbilityCostChosenDoes, from: &TargetFilter, count: Option<&AbilityCostChosenCount>) -> AbilityCost {
    todo!("port engine/src/builders.ts:121 chosenCost")
}

/// TypeScript: `engine/src/builders.ts:131` (`activated`).
pub fn activated(costs: &[AbilityCost], effect: &Effect, timing: Option<&AbilityTiming>) -> ActivatedAbility {
    todo!("port engine/src/builders.ts:131 activated")
}

/// TypeScript: `engine/src/builders.ts:139` (`dealDamage`).
pub fn deal_damage(amount: i64, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:139 dealDamage")
}

/// "Deal damage equal to my Might" (`"source"`), or to the Might of the unit
/// chosen at `from` — read as the effect resolves.
///
/// TypeScript: `engine/src/builders.ts:147` (`dealMightDamage`).
pub fn deal_might_damage(from: &DealMightDamageFrom, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:147 dealMightDamage")
}

/// TypeScript: `engine/src/builders.ts:156` (`draw`).
pub fn draw(count: i64, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:156 draw")
}

/// TypeScript: `engine/src/builders.ts:164` (`counterSpell`).
pub fn counter_spell(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:164 counterSpell")
}

/// R432.1 — "give a unit +N Might this turn". `min`/`max` are R477.3.b's
/// limitation, applied and remembered once: Ahri, Inquisitive's "-2 Might this
/// turn, to a minimum of 1" is `modifyMight(-2, "thisTurn", { min: 1 })`.
///
/// TypeScript: `engine/src/builders.ts:173` (`modifyMight`).
pub fn modify_might(amount: i64, duration: &Duration, limits: Option<&ModifyMightLimits>, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:173 modifyMight")
}

/// Last Stand — "Double a friendly unit's Might this turn." (R432.1.a)
///
/// TypeScript: `engine/src/builders.ts:190` (`doubleMight`).
pub fn double_might(duration: &Duration, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:190 doubleMight")
}

/// Fortified Position — "It gains [Shield 2] this combat."
///
/// TypeScript: `engine/src/builders.ts:195` (`grantKeywordFor`).
pub fn grant_keyword_for(keyword: &Keyword, duration: &Duration, value: Option<i64>, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:195 grantKeywordFor")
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
    todo!("port engine/src/builders.ts:225 createToken")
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
    todo!("port engine/src/builders.ts:264 ifYouDo")
}

/// Possession — "Take control of it and recall it."
///
/// TypeScript: `engine/src/builders.ts:269` (`takeControl`).
pub fn take_control(duration: &Duration, options: Option<&TakeControlOptions>, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:269 takeControl")
}

/// R317.1.a — "…at end of turn", scheduling an effect rather than a duration.
///
/// TypeScript: `engine/src/builders.ts:283` (`delay`).
pub fn delay(at: &DelayedTiming, effect: &Effect) -> Effect {
    todo!("port engine/src/builders.ts:283 delay")
}

/// R454 — send a unit to its controller's base. Not a move, so it contests nothing.
///
/// TypeScript: `engine/src/builders.ts:288` (`recall`).
pub fn recall(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:288 recall")
}

/// Gust, Rebuke — "Return a unit … to its owner's hand."
///
/// TypeScript: `engine/src/builders.ts:293` (`returnToHand`).
pub fn return_to_hand(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:293 returnToHand")
}

/// Brittle Steel — "Kill a gear." R412's kill, aimed at something chosen.
///
/// TypeScript: `engine/src/builders.ts:298` (`kill`).
pub fn kill(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:298 kill")
}

/// R427 — Thrill of the Hunt's "Banish a friendly unit".
///
/// TypeScript: `engine/src/builders.ts:303` (`banish`).
pub fn banish(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:303 banish")
}

/// R415 — First Mate's "ready another unit".
///
/// TypeScript: `engine/src/builders.ts:308` (`ready`).
pub fn ready(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:308 ready")
}

/// R426 — Pit Rookie's "buff another friendly unit".
///
/// TypeScript: `engine/src/builders.ts:313` (`buff`).
pub fn buff(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:313 buff")
}

/// R423 — Back Off's "[Stun] a unit".
///
/// TypeScript: `engine/src/builders.ts:318` (`stun`).
pub fn stun(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:318 stun")
}

/// R369.3 — "I enter ready", and the conditional forms of it: Breakneck Mech's
/// "if you control another Mech", Xin Zhao's "if you have two or more other
/// units in your base".
///
/// TypeScript: `engine/src/builders.ts:327` (`entersReady`).
pub fn enters_ready(when: Option<&Condition>) -> EntryReplacementAbility {
    todo!("port engine/src/builders.ts:327 entersReady")
}

/// Xin Zhao, Vigilant — "if you have two or more other units in your base".
///
/// TypeScript: `engine/src/builders.ts:336` (`controlsOtherUnits`).
pub fn controls_other_units(at_least: i64) -> Condition {
    todo!("port engine/src/builders.ts:336 controlsOtherUnits")
}

/// Lotus Trap — "Double all damage that would be dealt to it this turn."
///
/// TypeScript: `engine/src/builders.ts:341` (`scaleDamage`).
pub fn scale_damage(factor: i64, duration: &Duration, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:341 scaleDamage")
}

/// R437 — "Prevent the next X [source] damage…". Omit `targetIndex` for
/// Unyielding Spirit's "prevent all spell and ability damage this turn", which
/// names no unit.
///
/// TypeScript: `engine/src/builders.ts:354` (`preventDamage`).
pub fn prevent_damage(amount: &EffectPreventDamageAmount, duration: &Duration, options: Option<&PreventDamageOptions>) -> Effect {
    todo!("port engine/src/builders.ts:354 preventDamage")
}

/// R142 — Soraka's "instead **heal it**".
///
/// TypeScript: `engine/src/builders.ts:371` (`heal`).
pub fn heal(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:371 heal")
}

/// R414 — "heal it, **exhaust it**, and recall it".
///
/// TypeScript: `engine/src/builders.ts:376` (`exhaust`).
pub fn exhaust(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:376 exhaust")
}

/// R369 — a replacement effect that intercedes in a death. Soraka, Wanderer:
/// "If another unit you control here would die … instead heal it, exhaust it,
/// and recall it." The dying unit is target 0 of `instead`.
///
/// TypeScript: `engine/src/builders.ts:385` (`replacesDeath`).
pub fn replaces_death(scope: &PassiveScope, instead: &Effect, options: Option<&ReplacesDeathOptions>) -> ReplacementAbility {
    todo!("port engine/src/builders.ts:385 replacesDeath")
}

/// R730.1 — Kha'Zix, Mutating Horror's "gain 2 XP".
///
/// TypeScript: `engine/src/builders.ts:402` (`gainXP`).
pub fn gain_xp(amount: i64) -> Effect {
    todo!("port engine/src/builders.ts:402 gainXP")
}

/// R433 — Switcheroo's "Swap the Might of two units at the same battlefield".
///
/// TypeScript: `engine/src/builders.ts:407` (`swapMight`).
pub fn swap_might(duration: &Duration, target_index: Option<i64>, other_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:407 swapMight")
}

/// Tideturner — "Move me to its location and it to my original location."
///
/// TypeScript: `engine/src/builders.ts:416` (`swapLocations`).
pub fn swap_locations(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:416 swapLocations")
}

/// Rampage — "They deal damage equal to their Mights to each other."
///
/// TypeScript: `engine/src/builders.ts:421` (`mutualDamage`).
pub fn mutual_damage(target_index: Option<i64>, other_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:421 mutualDamage")
}

/// Targon's Peak — "ready 2 runes at the end of this turn".
///
/// TypeScript: `engine/src/builders.ts:426` (`readyRunes`).
pub fn ready_runes(count: i64) -> Effect {
    todo!("port engine/src/builders.ts:426 readyRunes")
}

/// Seat of Power — "draw 1 for each other battlefield you or allies control".
///
/// TypeScript: `engine/src/builders.ts:431` (`drawPerBattlefield`).
pub fn draw_per_battlefield(options: Option<&DrawPerBattlefieldOptions>) -> Effect {
    todo!("port engine/src/builders.ts:431 drawPerBattlefield")
}

/// Threshold of the Gray — "the attacker and defender each [Add] [1]".
///
/// TypeScript: `engine/src/builders.ts:441` (`addEnergyToEach`).
pub fn add_energy_to_each(amount: i64) -> Effect {
    todo!("port engine/src/builders.ts:441 addEnergyToEach")
}

/// Scuttle Crab — "You can look at their facedown cards this turn."
///
/// TypeScript: `engine/src/builders.ts:446` (`seeFacedown`).
pub fn see_facedown(duration: Option<&Duration>) -> Effect {
    todo!("port engine/src/builders.ts:446 seeFacedown")
}

/// Vex, Apathetic — "They can't move it this turn."
///
/// TypeScript: `engine/src/builders.ts:451` (`restrictMovement`).
pub fn restrict_movement(duration: &Duration, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:451 restrictMovement")
}

/// Thrill of the Hunt — "Banish a friendly unit, then its owner plays it…".
///
/// TypeScript: `engine/src/builders.ts:456` (`banishThenPlay`).
pub fn banish_then_play(target_index: Option<i64>, destination_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:456 banishThenPlay")
}

/// Temporal Breach — "Banish a unit, then its owner plays it **to the same
/// location**". No destination is chosen, so none is indexed.
///
/// TypeScript: `engine/src/builders.ts:464` (`banishThenReplay`).
pub fn banish_then_replay(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:464 banishThenReplay")
}

/// Teemo, Strategist — "Deal 1 to an enemy unit here **for each card with
/// [Hidden]**" among the cards this resolution has revealed (R424.1.a.3) from
/// its controller's Main Deck.
///
/// TypeScript: `engine/src/builders.ts:473` (`dealDamagePerRevealed`).
pub fn deal_damage_per_revealed(amount: i64, keyword: &Keyword, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:473 dealDamagePerRevealed")
}

/// Teemo, Strategist — "…then recycle them": the revealed cards, to the bottom.
///
/// TypeScript: `engine/src/builders.ts:482` (`recycleRevealed`).
pub fn recycle_revealed() -> Effect {
    todo!("port engine/src/builders.ts:482 recycleRevealed")
}

/// Guerilla Warfare — "Return up to two cards with [Hidden] from your trash to
/// your hand."
///
/// TypeScript: `engine/src/builders.ts:490` (`returnFromTrash`).
pub fn return_from_trash(count: i64, keyword: Option<&Keyword>) -> Effect {
    todo!("port engine/src/builders.ts:490 returnFromTrash")
}

/// Guerilla Warfare — "You can hide cards ignoring costs this turn."
///
/// TypeScript: `engine/src/builders.ts:499` (`hideIgnoringCosts`).
pub fn hide_ignoring_costs(duration: Option<&Duration>) -> Effect {
    todo!("port engine/src/builders.ts:499 hideIgnoringCosts")
}

/// Swift Scout — "You may pay [1] to hide a card with [Hidden] instead of [A]."
/// R811.1.b's Hide cost, with an alternative the Hide action may choose.
///
/// TypeScript: `engine/src/builders.ts:507` (`alternativeHideCost`).
pub fn alternative_hide_cost(cost: &Cost) -> HideCostAbility {
    todo!("port engine/src/builders.ts:507 alternativeHideCost")
}

/// R818.1.c.2 — "[Cost]: Attach this gear to a unit you control."
///
/// TypeScript: `engine/src/builders.ts:512` (`attachSelf`).
pub fn attach_self(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:512 attachSelf")
}

/// "Choose an opponent. They score 1 point." Omit `targetIndex` for the plain
/// "score 1 point", which is the ability's own controller scoring.
///
/// TypeScript: `engine/src/builders.ts:521` (`scorePoint`).
pub fn score_point(amount: Option<i64>, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:521 scorePoint")
}

/// R424 — "Reveal N cards from [zone]". Omit `count` for R424.3.a's whole zone
/// ("reveal your hand"); omit `targetIndex` for your own.
///
/// TypeScript: `engine/src/builders.ts:533` (`reveal`).
pub fn reveal(from: &EffectRevealFrom, count: Option<i64>, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:533 reveal")
}

/// R422 — "Discard X". Omit `targetIndex` for "discard X" (yourself).
///
/// TypeScript: `engine/src/builders.ts:547` (`discard`).
pub fn discard(count: i64, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:547 discard")
}

/// R440 — "[Burn X]": the top X of a Main Deck into that player's trash.
///
/// TypeScript: `engine/src/builders.ts:556` (`burn`).
pub fn burn(count: i64, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:556 burn")
}

/// R416 — "Recycle N cards from your hand."
///
/// TypeScript: `engine/src/builders.ts:565` (`recycleFromHand`).
pub fn recycle_from_hand(count: i64) -> Effect {
    todo!("port engine/src/builders.ts:565 recycleFromHand")
}

/// R436.3 — "Predict X". [Vision] (R817) is `predict(1)`.
///
/// TypeScript: `engine/src/builders.ts:570` (`predict`).
pub fn predict(count: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:570 predict")
}

/// TypeScript: `engine/src/builders.ts:574` (`lookAtTop`).
pub fn look_at_top(count: i64, keep: i64) -> Effect {
    todo!("port engine/src/builders.ts:574 lookAtTop")
}

/// Sabotage — "Choose a non-unit card from it, and recycle that card."
///
/// TypeScript: `engine/src/builders.ts:579` (`recycleFromOpponentHand`).
pub fn recycle_from_opponent_hand(exclude: Option<&EffectRecycleFromOpponentHandExclude>, player_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:579 recycleFromOpponentHand")
}

/// R420 — Irresistible Faefolk's "move an enemy unit to that battlefield".
///
/// TypeScript: `engine/src/builders.ts:591` (`moveUnit`).
pub fn move_unit(to: Option<&MoveUnitTo>, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:591 moveUnit")
}

/// R355.2.b / R822.1.d — rules text widening where a unit may be played.
/// [Ambush] itself is a keyword, not this: R822.4 makes having it a
/// characteristic other cards check.
///
/// TypeScript: `engine/src/builders.ts:603` (`playPermission`).
pub fn play_permission(permission: &PlayPermission) -> PlayPermissionAbility {
    todo!("port engine/src/builders.ts:603 playPermission")
}

/// TypeScript: `engine/src/builders.ts:618` (`ifThen`).
pub fn if_then(test: &Condition, then: &Effect, otherwise: Option<&Effect>) -> Effect {
    todo!("port engine/src/builders.ts:618 ifThen")
}

/// R812 — Noxus Hopeful's "[Legion] — I cost [2] less." The keyword is
/// shorthand for the condition, so the builder takes the reduction and supplies
/// it (R812.1.b.1).
///
/// TypeScript: `engine/src/builders.ts:636` (`legionCostReduction`).
pub fn legion_cost_reduction(reduce: &AbilityCostChosenReducePlayCost) -> CostModifierAbility {
    todo!("port engine/src/builders.ts:636 legionCostReduction")
}

/// R820 — "[Repeat] [Cost]". Several on one card are independent of each other
/// (R820.1.c.2), so a card that prints three carries three of these.
///
/// TypeScript: `engine/src/builders.ts:648` (`repeat`).
pub fn repeat(costs: &[RepeatCosts]) -> RepeatAbility {
    todo!("port engine/src/builders.ts:648 repeat")
}

/// Syndra, Transcendent — "While I'm in a showdown, your spells have [Repeat]
/// [2][Chaos]"; Kennen — "give it [Flow] equal to its cost this turn". Granting
/// a keyword whose value is a Cost rather than a number.
///
/// TypeScript: `engine/src/builders.ts:657` (`grantCostKeyword`).
pub fn grant_cost_keyword(keyword: &ModificationGrantCostKeywordKeyword, costs: &[RepeatCosts]) -> Modification {
    todo!("port engine/src/builders.ts:657 grantCostKeyword")
}

/// A bare resource amount is the common case, so the cost-keyword builders take
/// one directly; anything else is already an `AbilityCost`.
///
/// TypeScript: `engine/src/builders.ts:673` (`asAbilityCost`).
pub(crate) fn as_ability_cost(each: &RepeatCosts) -> AbilityCost {
    todo!("port engine/src/builders.ts:673 asAbilityCost")
}

/// R356.3 / R356.4 — a board ability that changes what *other* cards cost.
/// Helm of Suppression: `costAura({ affects: "enemy", match: { type: "spell" },
/// increase: { energy: 1 } })`.
///
/// TypeScript: `engine/src/builders.ts:682` (`costAura`).
pub fn cost_aura(spec: &CostAuraSpec) -> CostAuraAbility {
    todo!("port engine/src/builders.ts:682 costAura")
}

/// Syndra, Transcendent — "your spells have [Repeat] [2][Chaos]". A board
/// ability granting a cost-valued keyword to cards that are not permanents.
///
/// TypeScript: `engine/src/builders.ts:692` (`keywordAura`).
pub fn keyword_aura(spec: &KeywordAuraSpec) -> KeywordAuraAbility {
    todo!("port engine/src/builders.ts:692 keywordAura")
}

/// "Each player draws 1." The inner effect names the player it is running for
/// by `targetIndex`, counting past whatever the outer effect already chose.
///
/// TypeScript: `engine/src/builders.ts:705` (`forEachPlayer`).
pub fn for_each_player(each: &Effect, who: Option<&EffectForEachPlayerWho>) -> Effect {
    todo!("port engine/src/builders.ts:705 forEachPlayer")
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
    todo!("port engine/src/builders.ts:720 restrict")
}

/// A "can't" whose subject is not a permanent — a player, a battlefield, a
/// spell on the chain. Swept off the board rather than layered; see
/// `restrictions.ts` for why the family is split in two.
///
/// TypeScript: `engine/src/builders.ts:733` (`restrictionAura`).
pub fn restriction_aura(what: &EffectRestrictPlayerRestrictionWhat, affects: &AbilityCostAuraAffects, rest: Option<&RestrictionAuraRest>) -> RestrictionAuraAbility {
    todo!("port engine/src/builders.ts:733 restrictionAura")
}

/// Brynhir — "opponents can't play cards this turn". A board restriction with a
/// duration, aimed at a chosen player.
///
/// TypeScript: `engine/src/builders.ts:745` (`restrictPlayer`).
pub fn restrict_player(restriction: &EffectRestrictPlayerRestriction, duration: Option<&Duration>, target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:745 restrictPlayer")
}

/// "I can't be chosen by enemy spells and abilities."
///
/// TypeScript: `engine/src/builders.ts:754` (`untargetable`).
pub fn untargetable(by: Option<&UntargetableBy>, when: Option<&PassiveCondition>) -> PassiveAbility {
    todo!("port engine/src/builders.ts:754 untargetable")
}

/// One arm of a "Choose one —", with whatever that arm chooses for itself.
///
/// TypeScript: `engine/src/builders.ts:766` (`mode`).
pub fn mode(effect: &Effect, targeting: Option<&Targeting>) -> Mode {
    todo!("port engine/src/builders.ts:766 mode")
}

/// R827 — "[Empower] [Cost]": an activated ability that Empowers its own
/// source, playable only while it is not already Empowered (R827.1.c.1).
///
/// TypeScript: `engine/src/builders.ts:774` (`empower`).
pub fn empower(costs: &[RepeatCosts]) -> EmpowerAbility {
    todo!("port engine/src/builders.ts:774 empower")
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
    todo!("port engine/src/builders.ts:788 empowered")
}

/// R824 — "[Level N][>] [Text]": "While you have [N] or more XP, this card
/// gains '[Text]'." The same sentence as [Empowered] with a different
/// condition, so it is the same modification.
///
/// TypeScript: `engine/src/builders.ts:801` (`level`).
pub fn level(n: i64, ability: &Ability) -> PassiveAbility {
    todo!("port engine/src/builders.ts:801 level")
}

/// R829 — "[Flow] [Cost]": play it from your trash for this instead of its
/// printed cost, then it is banished rather than trashed again.
///
/// TypeScript: `engine/src/builders.ts:813` (`flow`).
pub fn flow(costs: &[RepeatCosts]) -> FlowAbility {
    todo!("port engine/src/builders.ts:813 flow")
}

/// TypeScript: `engine/src/builders.ts:817` (`additionalCost`).
pub fn additional_cost(cost: &AdditionalCostCost, optional: Option<bool>) -> AdditionalCostAbility {
    todo!("port engine/src/builders.ts:817 additionalCost")
}

/// Astral Heron — "your next card costs [2][A][A] less".
///
/// TypeScript: `engine/src/builders.ts:831` (`discountNextCard`).
pub fn discount_next_card(reduce: &Cost) -> Effect {
    todo!("port engine/src/builders.ts:831 discountNextCard")
}

/// R383.2.a.1 — a gate made of several clauses that must all be true.
///
/// TypeScript: `engine/src/builders.ts:836` (`allOf`).
pub fn all_of(of: &[Condition]) -> Condition {
    todo!("port engine/src/builders.ts:836 allOf")
}

/// Back Off — "If you played this from your hand, draw 1."
///
/// TypeScript: `engine/src/builders.ts:841` (`playedFrom`).
pub fn played_from(zone: &PlaySource) -> Condition {
    todo!("port engine/src/builders.ts:841 playedFrom")
}

/// Kinkou Initiate — "if your other units have total Might 5 or more".
///
/// TypeScript: `engine/src/builders.ts:855` (`otherUnitsTotalMight`).
pub fn other_units_total_might(at_least: i64) -> Condition {
    todo!("port engine/src/builders.ts:855 otherUnitsTotalMight")
}

/// En Garde — "if it is the only unit you control there"; Kha'Zix, Mutating
/// Horror — "if an enemy unit is alone here".
///
/// TypeScript: `engine/src/builders.ts:863` (`aloneThere`).
pub fn alone_there(subject: &ConditionAloneThereSubject, units: &ConditionAloneThereUnits, target_index: Option<i64>) -> Condition {
    todo!("port engine/src/builders.ts:863 aloneThere")
}

/// TypeScript: `engine/src/builders.ts:879` (`passive`).
pub fn passive(scope: &PassiveScope, modification: &Modification, condition: Option<&PassiveCondition>) -> PassiveAbility {
    todo!("port engine/src/builders.ts:879 passive")
}

/// Garen, Commander — "Other friendly units have +1 Might here."
///
/// TypeScript: `engine/src/builders.ts:893` (`anthemMight`).
pub fn anthem_might(amount: i64, here: Option<bool>) -> PassiveAbility {
    todo!("port engine/src/builders.ts:893 anthemMight")
}

/// Petal Pixie — "I have +1 Might for each of your units with [Temporary] at my
/// battlefield." A passive on the counting unit itself, since the subject of
/// "I have" is the source.
///
/// TypeScript: `engine/src/builders.ts:906` (`mightPerUnit`).
pub fn might_per_unit(amount: i64, count: &ModificationGrantKeywordPer) -> PassiveAbility {
    todo!("port engine/src/builders.ts:906 mightPerUnit")
}

/// Captain Farron — "Other friendly units here have [Assault]."
///
/// TypeScript: `engine/src/builders.ts:919` (`anthemKeyword`).
pub fn anthem_keyword(keyword: &Keyword, here: Option<bool>, value: Option<i64>) -> PassiveAbility {
    todo!("port engine/src/builders.ts:919 anthemKeyword")
}

/// A spell's rules text lives as a single ability holding its effect.
///
/// TypeScript: `engine/src/builders.ts:933` (`spell`).
pub fn spell(id: &str, name: &str, cost: &Cost, effect: &Effect, keywords: Option<&[Keyword]>) -> CardInstance {
    todo!("port engine/src/builders.ts:933 spell")
}

/// A basic rune (R164.2): exhaust for 1 Energy, or recycle for 1 Power of its
/// own domain. Both abilities are printed with [Reaction].
///
/// TypeScript: `engine/src/builders.ts:954` (`basicRune`).
pub fn basic_rune(id: &str, domain: &Domain) -> CardInstance {
    todo!("port engine/src/builders.ts:954 basicRune")
}

/// R430.4.b / R430.5 — "Channel X rune(s)", optionally exhausted, optionally
/// with what to do when R430.3 leaves you short.
///
/// TypeScript: `engine/src/builders.ts:979` (`channel`).
pub fn channel(count: i64, options: Option<&ChannelOptions>) -> Effect {
    todo!("port engine/src/builders.ts:979 channel")
}

/// R194.3.a — Aspirant's Climb: "Increase the points needed to win the game".
///
/// TypeScript: `engine/src/builders.ts:992` (`raiseVictoryScore`).
pub fn raise_victory_score(by: i64) -> Effect {
    todo!("port engine/src/builders.ts:992 raiseVictoryScore")
}

/// R716 — take an Equipment off the unit it is attached to.
///
/// TypeScript: `engine/src/builders.ts:997` (`detach`).
pub fn detach(target_index: Option<i64>) -> Effect {
    todo!("port engine/src/builders.ts:997 detach")
}

/// R194.3 — "within X points of the Victory Score".
///
/// TypeScript: `engine/src/builders.ts:1002` (`nearVictory`).
pub fn near_victory(who: &ConditionNearVictoryWho, within: i64) -> Condition {
    todo!("port engine/src/builders.ts:1002 nearVictory")
}

/// R832 (2026-10-09) — "[Show Off] a Mech" is `showOff({ tag: "Mech" })`, "a
/// gear" `showOff({ type: "gear" })`, "a card" `showOff({ card: true })`, "a
/// card with [Hidden]" `showOff({ card: true, keyword: "hidden" })`, "a card
/// with Energy cost [7] or more" `showOff({ card: true, minEnergy: 7 })`.
///
/// TypeScript: `engine/src/builders.ts:1018` (`showOff`).
pub fn show_off(r#match: Option<&ShowOffMatch>) -> ShowOffAbility {
    todo!("port engine/src/builders.ts:1018 showOff")
}

/// R832.1.d — "equal to that unit's Might" / "its Power cost": `effect` with
/// what was shown off written into its `amount` (or its `count`, for an effect
/// that has one and no `amount`). Primordial Roar is
/// `withShownOff("might", dealDamage(0, 0))`; The Empyrean's Predict is
/// `withShownOff("power", predict(0))`. Does nothing when nothing was shown.
///
/// TypeScript: `engine/src/builders.ts:1032` (`withShownOff`).
pub fn with_shown_off(read: &EffectWithShownOffRead, effect: &Effect) -> Effect {
    todo!("port engine/src/builders.ts:1032 withShownOff")
}

/// "Banish the top card of your Main Deck. Until your next Ending Phase, you
/// may play that card." (the default), or with `"now"` and `ignoreEnergy`,
/// Clocktower Guardian's "You may play it, ignoring its Energy cost."
///
/// TypeScript: `engine/src/builders.ts:1044` (`banishTopToPlay`).
pub fn banish_top_to_play(until: Option<&EffectBanishTopToPlayUntil>, options: Option<&BanishTopToPlayOptions>) -> Effect {
    todo!("port engine/src/builders.ts:1044 banishTopToPlay")
}

/// R477.1.a.1 — "Its base Might becomes 5 this turn" is `setBaseMight(5)`;
/// "my base Might become equal to that card's Energy cost" is
/// `setBaseMight({ energyCostOf: 0 }, "thisTurn", "source")` on a trigger with
/// `targetsSubject` (the played card is target 0).
///
/// TypeScript: `engine/src/builders.ts:1061` (`setBaseMight`).
pub fn set_base_might(amount: &SetBaseMightAmount, duration: Option<&Duration>, target: Option<&DealMightDamageFrom>) -> Effect {
    todo!("port engine/src/builders.ts:1061 setBaseMight")
}

/// "You may play this from your trash for [cost]" as the effect of a trigger
/// that works from the trash (`fromTrash: true`): R356.1.a's alternate base
/// cost, for this card alone, played with the next action at any timing.
/// `banish` is Forbidden Technique's "Then banish this."
///
/// TypeScript: `engine/src/builders.ts:1080` (`playThisFromTrashFor`).
pub fn play_this_from_trash_for(cost: &Cost, options: Option<&PlayThisFromTrashForOptions>) -> Effect {
    todo!("port engine/src/builders.ts:1080 playThisFromTrashFor")
}
