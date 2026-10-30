//! Port of `engine/src/abilities.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `PAY_MOVE_TAX` (engine/src/abilities.ts:3294)
// - `DECLINE_MOVE_TAX` (engine/src/abilities.ts:3295)

/// What an ability actually does and chooses, once its mode is known. A card
/// with no "Choose one —" has one implicit mode: its own effect and targeting.
///
/// Everything downstream — finalization, `legalActions`, resolution — asks this
/// rather than reading `effect` directly, so a modal card is not a special case
/// at any of those sites.
///
/// TypeScript: `engine/src/abilities.ts:3144` (`modeOf`).
pub fn mode_of(ability: &ModeOfAbility, index: Option<i64>) -> Mode {
    todo!("port engine/src/abilities.ts:3144 modeOf")
}

// TODO(port): `shiftTargets` (engine/src/abilities.ts:3156): it is generic. Write its Rust signature by hand.

/// Heimerdinger, Academy Instructor — the token `controller` may play instead
/// of a unit token, if a permanent they control offers one right now ("while
/// I'm at a battlefield"). Read through the layers, so a copy of him offers
/// it too.
///
/// TypeScript: `engine/src/abilities.ts:3303` (`tokenSwapFor`).
pub(crate) fn token_swap_for(state: &GameState, controller: &PlayerId) -> Option<TokenKind> {
    todo!("port engine/src/abilities.ts:3303 tokenSwapFor")
}

/// TypeScript: `engine/src/abilities.ts:3315` (`extraTokenCopies`).
pub(crate) fn extra_token_copies(state: &GameState, controller: &PlayerId, token: &TokenKind) -> ExtraTokenCopiesResult {
    todo!("port engine/src/abilities.ts:3315 extraTokenCopies")
}

/// TypeScript: `engine/src/abilities.ts:3337` (`dealAfterReplacement`).
pub(crate) fn deal_after_replacement(state: &GameState, target_id: &str, amount: i64, context: &EffectContext, order: Option<&[String]>) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:3337 dealAfterReplacement")
}

/// Immortal Phoenix — "When you kill a unit with a spell". The spell's
/// controller is noted on the unit with the damage it then carried, and the
/// kill reports it (`unitKilled.bySpellOf`) if nothing has changed since. Any
/// other source leaves no note, so an older one stops matching.
///
/// TypeScript: `engine/src/abilities.ts:3395` (`markSpellKill`).
pub(crate) fn mark_spell_kill(state: &GameState, target_id: &str, context: &EffectContext, damage: i64) -> GameState {
    todo!("port engine/src/abilities.ts:3395 markSpellKill")
}

/// TypeScript: `engine/src/abilities.ts:3410` (`dealt`).
pub(crate) fn dealt(base: &GameState, permanent: &PermanentState, replaced: &DealtReplaced, target_id: &str, context: &EffectContext) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:3410 dealt")
}

/// TypeScript: `engine/src/abilities.ts:3441` (`resolveDomain`).
pub(crate) fn resolve_domain(state: &GameState, domain: &EffectAddPowerDomain, context: &EffectContext) -> Option<ResolveDomainResult> {
    todo!("port engine/src/abilities.ts:3441 resolveDomain")
}

/// TypeScript: `engine/src/abilities.ts:3452` (`withPool`).
pub(crate) fn with_pool(state: &GameState, player_id: &PlayerId, update: &dyn Fn(&RunePool) -> RunePool) -> GameState {
    todo!("port engine/src/abilities.ts:3452 withPool")
}

/// The opponent an effect is aimed at: the one its ability chose, or — when it
/// names none — the only one there is. R483.2.b makes "the opponent" singular
/// in a Duel and a list in every other mode, so an effect with no choice to
/// read has an unambiguous answer only when the mode seats two.
///
/// TypeScript: `engine/src/abilities.ts:3477` (`chosenOpponent`).
pub(crate) fn chosen_opponent(state: &GameState, context: &EffectContext, player_index: Option<i64>) -> Option<PlayerId> {
    todo!("port engine/src/abilities.ts:3477 chosenOpponent")
}

/// One effect, run once per player, in order — and able to stop and ask.
///
/// The stopping is the whole point. `execute` returns a single pause, so an
/// "each player" step that asked a question used to strand everyone after it;
/// that was written up as a deviation and is what King's Edict ("each other
/// player chooses a unit you don't control") needs closed. When a player's step
/// pauses, the rest of the queue is folded into the resume: finish that
/// player's effect, then carry on down the list.
///
/// TypeScript: `engine/src/abilities.ts:3499` (`eachInTurn`).
pub(crate) fn each_in_turn(state: &GameState, each: &Effect, context: &EffectContext, players: &[PlayerId], base_targets: i64) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:3499 eachInTurn")
}

/// The one interpreter. R124 — whatever an instruction takes off the board
/// becomes a new object, so everything tracked on it by id is dropped as it
/// goes (`forgetObjects`), here rather than at each verb that can remove a
/// permanent, so a verb written later cannot forget to.
///
/// TypeScript: `engine/src/abilities.ts:3555` (`execute`).
pub fn execute(state: &GameState, effect: &Effect, context: &EffectContext) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:3555 execute")
}

/// Runeblade Anvil — "when this leaves the board". A `leftBoard` event for
/// each permanent that was on the board in `before` and is not in `after`, if
/// its rules text as it stood watches for that. A death is left out: it is
/// reported as `unitKilled`, which the same trigger answers to. `already` is
/// what has been reported so far, so a step inside a `seq` and the `seq`
/// itself do not both speak for one departure.
///
/// A permanent that left and came back inside one instruction (Thrill of the
/// Hunt's banish-then-play) is on the board on both sides and is not seen.
///
/// TypeScript: `engine/src/abilities.ts:3581` (`leftBoardEvents`).
pub fn left_board_events(before: &GameState, after: &GameState, already: &[GameEvent]) -> Vec<GameEvent> {
    todo!("port engine/src/abilities.ts:3581 leftBoardEvents")
}

// `executeEffect` (engine/src/abilities.ts:3594) is `crate::abilities_effects::execute_effect`, split by op (sim/cli/gen-rust-ops.ts).

/// Undertitan — "**As** I'm revealed from your deck, [Add] [2]." R369.1 makes
/// "as" a replacement-style instruction rather than a trigger, so it never
/// reaches the chain: each reveal from a Main Deck runs the revealed card's
/// `revealedFromDeck` abilities on the spot, for the deck's owner, before the
/// revealing effect goes on. Cards no longer in that deck are skipped.
///
/// TypeScript: `engine/src/abilities.ts:12019` (`revealedFromDeck`).
pub fn revealed_from_deck(state: &GameState, owner: &PlayerId, card_ids: &[String]) -> RevealedFromDeckResult {
    todo!("port engine/src/abilities.ts:12019 revealedFromDeck")
}

/// Void Hatchling — "If you would reveal cards from a deck, look at the top
/// card first. You may recycle it. Then reveal those cards." A replacement on
/// the reveal (R369): before an effect reveals from a Main Deck, its
/// controller, if they control a Hatchling, looks at that deck's top card and
/// may recycle it, and only then does the reveal happen. One look per reveal
/// instruction; the reveal is `then`, run with the look already taken.
///
/// TypeScript: `engine/src/abilities.ts:12048` (`deckRevealPeek`).
pub(crate) fn deck_reveal_peek(state: &GameState, effect: &Effect, context: &EffectContext) -> Option<EffectOutcome> {
    todo!("port engine/src/abilities.ts:12048 deckRevealPeek")
}

/// TypeScript: `engine/src/abilities.ts:12103` (`powerPips`).
pub(crate) fn power_pips(cost: &Cost) -> i64 {
    todo!("port engine/src/abilities.ts:12103 powerPips")
}

/// The cards a trash return may pick from: the controller's own trash, or with
/// `anyTrash` every seat's in turn order, narrowed by keyword and type as
/// printed (R711).
///
/// TypeScript: `engine/src/abilities.ts:12115` (`trashCandidates`).
pub(crate) fn trash_candidates(state: &GameState, controller: &PlayerId, effect: &TrashCandidatesEffect) -> Vec<String> {
    todo!("port engine/src/abilities.ts:12115 trashCandidates")
}

/// R56 — each card goes to the hand of the player whose trash it came from.
/// R56.1 makes the trash a zone of its owner's, so that player is its owner.
///
/// TypeScript: `engine/src/abilities.ts:12143` (`returnToOwners`).
pub(crate) fn return_to_owners(state: &GameState, card_ids: &[String]) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12143 returnToOwners")
}

/// R416.1 — cards out of a player's trash to the bottom of their Main Deck, in
/// the order given (Dr. Mundo, Expert's "recycle 3 from your trash").
///
/// TypeScript: `engine/src/abilities.ts:12179` (`recycleOutOfTrash`).
pub(crate) fn recycle_out_of_trash(state: &GameState, player: &PlayerId, card_ids: &[String]) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12179 recycleOutOfTrash")
}

/// What paying for this ability's source counts as (R323's showdown flag included).
///
/// TypeScript: `engine/src/abilities.ts:12199` (`purposeOfSource`).
pub(crate) fn purpose_of_source(state: &GameState, context: &EffectContext) -> PaymentPurpose {
    todo!("port engine/src/abilities.ts:12199 purposeOfSource")
}

/// The most Energy the pool alone can pay for `purpose`, restrictions honoured.
///
/// TypeScript: `engine/src/abilities.ts:12205` (`poolEnergyPayable`).
pub(crate) fn pool_energy_payable(pool: &RunePool, purpose: &PaymentPurpose) -> i64 {
    todo!("port engine/src/abilities.ts:12205 poolEnergyPayable")
}

/// Ancient Henge — the most Energy payable: the pool's, plus a ready rune each (R164.2).
///
/// TypeScript: `engine/src/abilities.ts:12213` (`energyPayable`).
pub(crate) fn energy_payable(state: &GameState, context: &EffectContext) -> i64 {
    todo!("port engine/src/abilities.ts:12213 energyPayable")
}

/// Here to Help — "to a battlefield you control": the controlled battlefields a
/// unit may be played to, less any a board restriction forbids (R358.3.a).
///
/// TypeScript: `engine/src/abilities.ts:12223` (`controlledPlaysFor`).
pub(crate) fn controlled_plays_for(state: &GameState, controller: &PlayerId, card_id: &str) -> Vec<Location> {
    todo!("port engine/src/abilities.ts:12223 controlledPlaysFor")
}

/// R419.3.b / R355.1.a — before an effect plays `cardId`, its controller is
/// asked whether to pay the card's optional additional cost, once. Returns the
/// pause that asks, or nothing when there is no such cost or it was answered.
///
/// Call it before the effect changes anything: the answer re-runs `effect`
/// from the top (`playExtraAnswered`), with the answer it already held.
/// R444.2.c lets the player add resources while deciding (`mayFund`). Only
/// costs paid in resources are offered; one that names something to discard or
/// kill is not (mechanic-survey.md).
///
/// TypeScript: `engine/src/abilities.ts:12241` (`askPlayExtra`).
pub(crate) fn ask_play_extra(state: &GameState, context: &EffectContext, effect: &Effect, card_id: &str, player: Option<&PlayerId>) -> Option<EffectOutcome> {
    todo!("port engine/src/abilities.ts:12241 askPlayExtra")
}

/// Whether this resolution's player chose to pay `cardId`'s optional additional cost.
///
/// TypeScript: `engine/src/abilities.ts:12264` (`extraChosen`).
pub(crate) fn extra_chosen(context: &EffectContext, card_id: &str) -> bool {
    todo!("port engine/src/abilities.ts:12264 extraChosen")
}

/// R356.1.b.3 — a card played "ignoring its cost" whose controller chose its
/// optional additional cost: that cost alone is priced (auras and discounts
/// included, R356.4.f.1) and paid from the pool, before the card leaves the
/// zone it is played from. R356.2.b.1 — one that can't be paid was never an
/// option, so the play goes ahead without it.
///
/// TypeScript: `engine/src/abilities.ts:12275` (`payChosenExtra`).
pub(crate) fn pay_chosen_extra(state: &GameState, context: &EffectContext, card_id: &str, from: &PlaySource, player: Option<&PlayerId>) -> PayChosenExtraResult {
    todo!("port engine/src/abilities.ts:12275 payChosenExtra")
}

/// Here to Help — the play itself, once the unit and its battlefield are known.
/// R356.2.b: an optional additional cost is the player's to pay on any play,
/// so a unit with one ([Accelerate], Sea Monkey's [1]) is asked about first.
/// Only costs paid in resources are offered; one that names something to
/// discard or kill is not (mechanic-survey.md).
///
/// TypeScript: `engine/src/abilities.ts:12307` (`offerHandPlay`).
pub(crate) fn offer_hand_play(state: &GameState, context: &EffectContext, card_id: &str, place: &Location, reduce_energy: i64) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12307 offerHandPlay")
}

/// TypeScript: `engine/src/abilities.ts:12328` (`playOutOfHand`).
pub(crate) fn play_out_of_hand(state: &GameState, controller: &PlayerId, card_id: &str, place: &Location, reduce_energy: i64, pay_optional: Option<bool>) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12328 playOutOfHand")
}

/// R417.1.a (2026-10-09) — "Recycle the rest": the revealed cards still in
/// `player`'s Main Deck, to its bottom in the order they were revealed.
///
/// TypeScript: `engine/src/abilities.ts:12366` (`recycleRevealedRest`).
pub(crate) fn recycle_revealed_rest(state: &GameState, player: &PlayerId, revealed: &[String]) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12366 recycleRevealedRest")
}

/// TypeScript: `engine/src/abilities.ts:12379` (`playOutOfTrash`).
pub(crate) fn play_out_of_trash(state: &GameState, controller: &PlayerId, card_id: &str, place: &Location, ignore: Option<&PlayOutOfTrashIgnore>, from: Option<&PlayOutOfTrashFrom>, reduce_energy: Option<i64>, pay_optional: Option<bool>) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12379 playOutOfTrash")
}

/// Gravity Field — "Opponents must pay [1][A] to move one or more units to
/// this battlefield", for a move an effect makes: every `moveTax` on a
/// permanent at `to` that `mover` does not control is paid now (`payNow`: the
/// pool, else the runes). `undefined` when one cannot be paid, and then the
/// unit does not move. Nothing is owed for a base.
///
/// TypeScript: `engine/src/abilities.ts:12478` (`payMoveTax`).
pub(crate) fn pay_move_tax(state: &GameState, to: &Location, mover: &PlayerId) -> Option<PayMoveTaxResult> {
    todo!("port engine/src/abilities.ts:12478 payMoveTax")
}

/// Gravity Field — whether `mover` owes a `moveTax` to move a unit to `to` (see `payMoveTax`).
///
/// TypeScript: `engine/src/abilities.ts:12497` (`moveTaxOwed`).
pub(crate) fn move_tax_owed(state: &GameState, to: &Location, mover: &PlayerId) -> bool {
    todo!("port engine/src/abilities.ts:12497 moveTaxOwed")
}

/// Whether one of these moves has already brought a unit to `battlefieldId`:
/// the rest of the same Move owes Gravity Field nothing more (R204.4).
///
/// TypeScript: `engine/src/abilities.ts:12511` (`arrivedAt`).
pub(crate) fn arrived_at(events: &[GameEvent], battlefield_id: &str) -> bool {
    todo!("port engine/src/abilities.ts:12511 arrivedAt")
}

/// TypeScript: `engine/src/abilities.ts:12515` (`contestOnArrival`).
pub(crate) fn contest_on_arrival(battlefields: &IndexMap<String, BattlefieldState>, to: &Location, mover: &PlayerId) -> IndexMap<String, BattlefieldState> {
    todo!("port engine/src/abilities.ts:12515 contestOnArrival")
}

/// Lady of Clockwork — "until you choose another gear with me": every gear
/// `sourceId` made a unit gear, other than `except`, stops being a unit. It
/// keeps what is attached to it and stays where it is (radiance-rules-update.md;
/// a non-[Deploy] gear at a battlefield goes home in the next cleanup, R149.3),
/// and sheds what only a unit carries: marked damage (R142, nothing to kill a
/// gear with Might of nothing) and a combat designation (R323.2).
///
/// TypeScript: `engine/src/abilities.ts:12536` (`endUnitGearsOf`).
pub fn end_unit_gears_of(state: &GameState, source_id: &str, except: Option<&str>) -> GameState {
    todo!("port engine/src/abilities.ts:12536 endUnitGearsOf")
}

/// Hexplosive Minefield — "play **that many**": the number written into the
/// effect's `count`, through a `delay` to the effect it schedules.
///
/// TypeScript: `engine/src/abilities.ts:12555` (`withCount`).
pub(crate) fn with_count(effect: &Effect, count: i64) -> Effect {
    todo!("port engine/src/abilities.ts:12555 withCount")
}

/// Cataclysmic Duel — "Each player chooses a unit they control. Kill the rest."
/// Each player in `players` picks one of their own units in turn (R303.2.a);
/// a player with one unit has no choice to make, and one with none keeps
/// nothing. Once all have chosen, every other unit is killed together (R412),
/// so their deaths are one event and no Deathknell sees a half-finished board.
///
/// TypeScript: `engine/src/abilities.ts:12568` (`keepOneEach`).
pub(crate) fn keep_one_each(state: &GameState, context: &EffectContext, kept: &[String], players: &[PlayerId]) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12568 keepOneEach")
}

/// Mordekaiser, Twice Slain — the next death among `ids` (dying together)
/// whose controller is to be asked whether to apply "you may kill a friendly
/// unit to … instead" (R371.2.a; R372's prompt, `orderReplacements`), given
/// the answers in `picks`. A unit another answer names to pay with is not
/// asked about, nor offered again (`payersNamed`, R373.1). Undefined when
/// there is nothing to ask, which is every kill without a Mordekaiser.
///
/// TypeScript: `engine/src/abilities.ts:12608` (`deathQuestion`).
pub(crate) fn death_question(state: &GameState, ids: &[String], picks: &IndexMap<String, String>) -> Option<DeathQuestionResult> {
    todo!("port engine/src/abilities.ts:12608 deathQuestion")
}

/// The Ruination's kill: one kill of `ids` where a death with replacements to
/// order takes the first one offered (R372, unasked), after `answered`.
///
/// TypeScript: `engine/src/abilities.ts:12634` (`killTakingFirst`).
pub(crate) fn kill_taking_first(state: &GameState, ids: &[String], answered: &IndexMap<String, String>) -> EffectOutcome {
    todo!("port engine/src/abilities.ts:12634 killTakingFirst")
}

/// Gangplank, Naval — "[Empowered][>] If a spell or ability that chooses me
/// would stun me, give me -[M], or return me to hand, give me +3 [M] this turn instead."
/// R369/R370.1.b: the stun, the Might decrease or the return is replaced by an
/// increase, so none of the three happens. The modification is carried inside
/// [Empowered] (`empowered(...)`), so it is present in the unit's rules text
/// exactly while it applies.
///
/// "Chooses me" is read as: the unit is one of this resolution's choices
/// (R355.5), made by something other than the unit itself. Vendetta errata
/// (2026-07-23): "give me +3 [M] **this turn** instead". The printed +3 had no
/// duration, and lasted as long as he stayed (R477.3.b); it ends with the turn
/// now.
///
/// TypeScript: `engine/src/abilities.ts:12658` (`harmReplaced`).
pub(crate) fn harm_replaced(state: &GameState, target_id: &str, context: &EffectContext) -> Option<EffectOutcome> {
    todo!("port engine/src/abilities.ts:12658 harmReplaced")
}

/// Chem-Baroness — "While your score is within 3 points of the Victory Score,
/// your Gold [Add] an additional [1]." Read off the Gold's controller's Legend
/// as the Gold's own ability resolves.
///
/// TypeScript: `engine/src/abilities.ts:12690` (`goldBonus`).
pub fn gold_bonus(state: &GameState, context: &EffectContext) -> i64 {
    todo!("port engine/src/abilities.ts:12690 goldBonus")
}

/// Consuming Curse — "This deals 1 Bonus Damage for each card with this name in
/// your trash" (R712). Printed names: R711 reads a card in a trash as printed.
/// The resolving spell is on the chain, not in the trash, so it never counts
/// itself.
///
/// TypeScript: `engine/src/abilities.ts:12713` (`namedTrashBonus`).
pub(crate) fn named_trash_bonus(state: &GameState, per: Option<i64>, context: &EffectContext) -> i64 {
    todo!("port engine/src/abilities.ts:12713 namedTrashBonus")
}

/// R712 — Bonus Damage a player's spells and abilities deal: Rabadon's
/// Deathcrown's 3 "while this is attached". R714.1 — never negative.
///
/// TypeScript: `engine/src/abilities.ts:12725` (`bonusDamageFor`).
pub(crate) fn bonus_damage_for(state: &GameState, player_id: &PlayerId, source_id: Option<&str>) -> i64 {
    todo!("port engine/src/abilities.ts:12725 bonusDamageFor")
}

/// Void Gate — "Spells and abilities deal 1 Bonus Damage to units here"
/// (Origins errata). R712's Bonus Damage keyed to where the damaged unit stands, from
/// the battlefield's own passive, whoever's spell or ability it is. It names
/// no "you", so it applies whether or not anyone controls the battlefield.
///
/// TypeScript: `engine/src/abilities.ts:12752` (`bonusDamageAt`).
pub(crate) fn bonus_damage_at(state: &GameState, target_id: &str) -> i64 {
    todo!("port engine/src/abilities.ts:12752 bonusDamageAt")
}

/// Mel, Newly Awakened's additional -1 [M], summed over a player's permanents.
///
/// TypeScript: `engine/src/abilities.ts:12765` (`extraMinusMightFor`).
pub(crate) fn extra_minus_might_for(state: &GameState, player_id: &PlayerId) -> i64 {
    todo!("port engine/src/abilities.ts:12765 extraMinusMightFor")
}

/// A permanent's own passive amount of one of the player-wide ops, honouring
/// the one condition those cards print ([Empowered]).
///
/// TypeScript: `engine/src/abilities.ts:12777` (`passiveAmount`).
pub(crate) fn passive_amount(state: &GameState, permanent: &PermanentState, op: &PassiveAmountOp, dealer_id: Option<&str>) -> i64 {
    todo!("port engine/src/abilities.ts:12777 passiveAmount")
}

/// Hextech Anomaly — how much [A] a player could pay right now: Power already
/// in the pool, plus one for every rune they could recycle (R416).
///
/// TypeScript: `engine/src/abilities.ts:12807` (`anyPowerAvailable`).
pub(crate) fn any_power_available(state: &GameState, player_id: &PlayerId) -> i64 {
    todo!("port engine/src/abilities.ts:12807 anyPowerAvailable")
}

/// Pays `amount` of [A] the way Bullet Time's resolution does: Power in the
/// pool first, then runes recycled for the rest, exhausted ones first (R416
/// puts no ready requirement on recycling). Undefined when it can't be paid.
///
/// TypeScript: `engine/src/abilities.ts:12821` (`payAnyPower`).
pub(crate) fn pay_any_power(state: &GameState, player_id: &PlayerId, amount: i64) -> Option<PayAnyPowerResult> {
    todo!("port engine/src/abilities.ts:12821 payAnyPower")
}
