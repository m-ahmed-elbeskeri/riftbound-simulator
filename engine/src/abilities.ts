import { closedToOutsiders } from "./showdown.js";
import {
  addCosts,
  addEnergy as creditEnergy,
  addPower as creditPower,
  addUniversalPower as creditUniversalPower,
  spend,
} from "./cost.js";
import { additionalCostsOf, choicePoolFor, consumeDiscount, discountAbilityCost, lessCost, totalCostOf } from "./costing.js";
import { owedOn, payAbilityCost } from "./actions.js";
import { enterBoard, takeNextUnitRiders } from "./enter.js";
import { forgetDeparted, forgetObjects } from "./leave.js";
import { gearPlayLocations, nextUnitAnywhere, validPlayLocations } from "./play.js";
import type { GameEvent } from "./events.js";
import { exhaustedTogether } from "./events.js";
import type {
  CardId,
  CardType,
  Cost,
  Domain,
  GameState,
  Keyword,
  Location,
  PlayerId,
  PlaySource,
  PaymentPurpose,
  PaymentRestriction,
  RunePool,
  PowerCount,
  PlayerState,
  PermanentState,
  ShownOff,
} from "./state.js";
import { leaveChain, banishSpellWith } from "./chain.js";
import { anyDamageIsLethal, healed, killUnits, killUnitsUnasked, paidDeathChoice, payersNamed, withDealer } from "./combat.js";
import { isSeated, opponentsOf, ownerOf, playedBy, sameLocation, seatOf, turnOrderFrom, cardIsType } from "./state.js";
import { legendEmpowered, legendExhausted, legendSeat, legendsOf, withLegendStatus } from "./state.js";
import { burnOut, drawCards } from "./draw.js";
import { abilitiesOf, characteristicsOf, controllerOf, copyRootOf, isUnit, mightOf, movementRestricted, offHandGrantsFrom, restricted } from "./layers.js";
import { nextUnitKeywords } from "./layers.js";
import { tagsToName } from "./tags.js";
import { brushCard, tokenCard } from "./tokens.js";
import type { TokenKind } from "./tokens.js";
import type {
  DelayedTiming,
  Duration,
  Modification,
  PassiveCondition,
  PassiveScope,
} from "./layers.js";
import type { TriggeredAbility } from "./triggers.js";
import { ambiguousDamage, entersReady, entryReplacementsOf, replaceDamage, tokensEnterReady } from "./replacements.js";
import type { Targeting, TargetFilter } from "./decisions.js";
import { legalTargets, locationNamedBy, NO_TARGET } from "./decisions.js";
import type { PlayPermission } from "./play.js";
import type { CostModifier } from "./costing.js";
import type { DeathReplacement, EntryReplacement } from "./replacements.js";
import { holds, tagsAmongUnits } from "./conditions.js";
import { cannotBeCountered, cannotGainPoints, cannotPlay } from "./restrictions.js";
import type { PendingDecision } from "./decisions.js";
import type { Condition } from "./conditions.js";
import { channelRunes } from "./channel.js";
import { clearFacedown, everyFacedown, revealFacedown, trimFacedown } from "./hidden.js";
import { payNow } from "./pay-now.js";
import { banishedInsteadOfTrash, intoTrash } from "./trash.js";

/**
 * The vocabulary of what an effect can say. No behaviour lives here — these are
 * descriptions that `execute` turns into state changes. Keeping effects as data
 * is what lets other cards read and rewrite them before they run.
 */
export type Effect =
  /**
   * R160 — [Add]. Five cards add resources that are not fully general: "use
   * only to play spells", "spend this Energy only during showdowns". The
   * restriction travels with the resources into their own bucket, so it is a
   * property of what was added rather than of the pool.
   */
  | { op: "addEnergy"; amount: number; restriction?: PaymentRestriction }
  | {
      op: "addPower";
      /**
       * `any` is R163.2.b's Universal Power — the Gold token's "[Add] [A]"
       * (R187.5), which a token cannot take from a domain of its own because
       * R185.3.b gives it none.
       */
      domain: Domain | "selfDomain" | "any";
      amount: number;
      restriction?: PaymentRestriction;
    }
  /**
   * `targetIndex` picks from the choices made when the item was played.
   *
   * `perRevealed` is Teemo, Strategist's "deal 1 … for each card with
   * [Hidden]": the amount is multiplied by how many of the cards this
   * resolution has revealed (R424.1.a.3) print that keyword. Printed, because
   * R711 reads a card in a Main Deck on printed values.
   */
  | {
      op: "dealDamage";
      amount: number;
      targetIndex: number;
      perRevealed?: { keyword: Keyword };
      /**
       * "Deal damage equal to my Might" (Yasuo, Remorseful; Caitlyn,
       * Patrolling), or to a chosen unit's ("It deals damage equal to its
       * Might", Last Breath): the amount is that unit's Might as the effect
       * resolves, and `amount` is ignored.
       */
      mightOf?: "source" | { targetIndex: number };
      /** Lucian, Gunslinger — "damage equal to my [Assault]"; `amount` is ignored. */
      assaultOfSource?: true;
      /**
       * Armored Tusker — "damage equal to my [Shield]": the source's summed
       * Shield Value (R814.1.b.2, R814.2) as this resolves, whether or not it
       * is defending; `amount` is ignored.
       */
      shieldOfSource?: true;
      /**
       * Ntofo Strikes — "deal damage equal to **its** [Shield]": the summed
       * Shield Value (R814.2) of the unit chosen at this index, read as this
       * resolves; `amount` is ignored. A unit no longer on the board has none.
       */
      shieldOf?: { targetIndex: number };
      /**
       * Morgana, Vindictive — "deal damage to a unit equal to the damage
       * marked on it": the amount is that unit's marked damage (R142.3) as the
       * effect resolves, and `amount` is ignored.
       */
      damageOf?: { targetIndex: number };
      /**
       * Consuming Curse — "This deals 1 Bonus Damage for each card with this
       * name in your trash." R712's Bonus Damage, counted by printed name as
       * the effect resolves and summed with every other instance (R714).
       */
      bonusPerNameInTrash?: number;
      /**
       * Improvised Projectile — "Choose a friendly gear. Deal damage equal to
       * **its Energy cost**": the Energy cost of the object chosen at that
       * index (R206 (2026-10-09): printed, or copied; a token's is 0), read as
       * this resolves. `amount` is ignored; if the object has left the board
       * the choice is illegal and nothing is dealt (R359.3.e.14.a).
       */
      energyCostOf?: { targetIndex: number };
    }
  /** `targetIndex` names a chosen *player* — "each player draws 1". */
  | {
      op: "draw";
      count: number;
      targetIndex?: number;
      /**
       * Kadregrin the Infernal — "draw 1 for each of your [Mighty] units":
       * `count` once per unit the drawer controls with 5+ Might (R708), read
       * as the effect resolves.
       */
      perFriendlyMighty?: true;
    }
  /**
   * R359.3.d — a countered spell goes to its owner's trash. Abandon returns
   * it to their hand instead, which is a redirect on the way off the chain
   * rather than a different kind of counter — the same shape [Flow]'s banish
   * takes (R829.1.b.1).
   */
  | {
      op: "counterSpell";
      targetIndex: number;
      to?: "hand";
      /**
       * Not So Fast — "Counter an enemy spell **or ability**". R425.1.a: a
       * countered ability "does nothing and is cleared from the chain", and
       * has no card to send anywhere. The chosen one is named by its source,
       * as `orAbility` on the filter explains.
       */
      orAbility?: true;
    }
  /**
   * Alpha Strike — "Choose a friendly unit. It deals damage equal to its
   * Might split among enemy units at battlefields. Then for each unit this
   * kills, do this: Gain 1 XP."
   *
   * R355.14.e — how the damage divides is decided on resolution, one point at
   * a time: each point is a choice from `among`, which any split can be built
   * from. `targetIndex` is the unit whose Might is the amount, read now
   * (R355.14.h's example has it shrink in response). The recipients are dealt
   * their shares together, and those it leaves lethally damaged are killed as
   * part of the resolution so "each unit this kills" can be counted; `perKill`
   * then runs once for each.
   */
  | {
      op: "splitDamage";
      targetIndex: number;
      among: TargetFilter;
      perKill?: Effect;
      /**
       * Volibear, Furious — "deal **5** damage split among any number of
       * enemy units here": a fixed amount, and `targetIndex` is then unread.
       */
      amount?: number;
      /**
       * Scorched Earth — "split among units **at a single battlefield**":
       * once the first point is placed, the rest may only go to units
       * standing where that unit stands.
       */
      oneBattlefield?: true;
    }
  /** A continuation: `splitDamage` with `remaining` points still to place. */
  | {
      op: "splitDamageRest";
      remaining: number;
      /** One entry per point placed so far. */
      assigned: CardId[];
      among: TargetFilter;
      perKill?: Effect;
      oneBattlefield?: true;
    }
  /**
   * A continuation: the kills `splitDamage` counts. `context.targets` are the
   * units that were dealt damage.
   */
  | { op: "killLethallyDamaged"; perKill?: Effect }
  /**
   * R432.1 — modulate a target's Might for a duration. `min`/`max` are
   * R477.3.b's limitation: applied once, at this moment, and remembered at the
   * limited level. `double` computes the amount from current Might instead.
   */
  | {
      op: "modifyMight";
      amount?: number;
      double?: true;
      duration: Duration;
      min?: number;
      max?: number;
      targetIndex: number;
      /**
       * Against the Odds — "+2 [M] this turn **for each enemy unit there**":
       * `amount` once per unit an opponent of the controller has at the
       * target's location, counted as the effect resolves.
       */
      perEnemyThere?: true;
      /**
       * Deathgrip — "give +[M] **equal to its Might**": the amount is the Might
       * of the unit chosen at that index as this resolves, and `amount` is
       * ignored. Read before anything later in the effect removes it.
       */
      mightOf?: { targetIndex: number };
      /**
       * Spirit of the Forge — "+[M] this turn equal to **the Energy cost of the
       * gear you returned**": the printed Energy cost (R711, it is in a hand
       * by now; a token's is 0, R185.3.a.1) of what the costs of this play
       * named (`context.paidWith`), summed. `amount` is ignored.
       */
      energyCostOfPaid?: true;
      /**
       * High Note — "-[M] this turn **equal to the number of exhausted units
       * you control**": `amount` once per exhausted unit the effect's
       * controller controls, counted as the effect resolves.
       */
      perExhaustedFriendly?: true;
    }
  /**
   * Thousand-Tailed Watcher — "give enemy units -3 [M] this turn, to a minimum
   * of 1"; Moonfall — "give enemy units *there* -2 [M] this turn".
   *
   * R355.5.a is why this is not targeting: "this does not include cards that
   * affect one or more Game Objects based on criteria". Nothing is chosen, so
   * nothing is a target — which also means [Deflect] does not tax it and a
   * unit that can't be chosen is still caught.
   */
  | {
      op: "modifyMightEach";
      /** Relative to the effect's controller. */
      who: "enemy" | "friendly";
      /** Confined to the location a chosen battlefield names, when given. */
      atTargetIndex?: number;
      amount: number;
      duration: Duration;
      /** R477.3.b's limitation — "to a minimum of 1". */
      min?: number;
      /** Danger Zone — "Give **your Mechs** +1 [M]": one tag, read through the layers (R133.8). */
      tag?: string;
      /** Undertitan — "give your **other** units +2 [M] this turn". */
      excludeSource?: true;
    }
  /** Fortified Position — "It gains [Shield 2] this combat." */
  | {
      op: "grantKeywordFor";
      keyword: Keyword;
      value?: number;
      duration: Duration;
      targetIndex: number;
      /**
       * Brawl — "Give a unit [Assault] this turn **equal to its Might**": the
       * value is the unit's Might as this resolves (R477.3.b snapshots it).
       */
      equalToMight?: true;
      /**
       * K'Sante, Dauntless — "**double the [Shield]** of a unit you control
       * here this turn": one more instance of the keyword, worth the value
       * the unit has as this resolves (R814.2 sums Shield values, so the
       * total is twice what it was; R477.3.b snapshots the amount, as
       * R432.1.a does for "double my Might"). A unit with none of the
       * keyword gains nothing. For [Assault], [Shield], [Deflect], [Hunt] and
       * [Disarm], the keywords that carry a value; `value` is unread.
       */
      double?: true;
    }
  /**
   * R180/R184 — create a token on the board. R184.1 lets the creating effect
   * override the default entering state, and R184.2 restrict its location.
   */
  | {
      op: "createToken";
      token: TokenKind;
      count: number;
      /** R184.1 — units default to entering exhausted (R185.2.d). */
      ready?: true;
      /**
       * Where it enters. With no `to`, the effect names no location: a gear
       * token goes to its controller's base (R149.2), or, if it prints
       * [Deploy] (the Bomb), to a battlefield its controller chooses, any of
       * them (R830.1.b, 2026-10-09); and a unit token is
       * played to a location its controller chooses, one token at a time
       * (R185.2.a: a token is played "following all the applicable steps for
       * playing a card", and R355.2.a makes those "the controller's Base or a
       * Battlefield the controller controls"). `"base"` is R184.2's
       * restriction for a text that says "to/in/into your base".
       *
       * `eventLocation` is Deceiver's "when you conquer or hold … play a
       * Reflection token **there**". "There" is the battlefield the event
       * named, which is not `sourceLocation`: the source is a Legend, and
       * R107.4.b makes the Legend Zone no location at all.
       */
      /** `moveOrigin`: Lillia, Fae Fawn — "When I move from a location, play … **there**". */
      to?: "base" | "sourceLocation" | "eventLocation" | "moveOrigin";
      /** R477.1.b — becomes a copy of the chosen target as it enters. */
      copyOfTarget?: number;
      /**
       * Keeper of Masks — "play two Reflection unit tokens here. **They become
       * copies of me**." The same trait-layer copy, of a source that was never
       * chosen and so is nowhere in `targets`.
       */
      copyOfSource?: true;
      /** R184.3 — the creating effect may grant abilities to the token. */
      grants?: Keyword[];
      /**
       * Zilean, Time Mage — set on the resumed effect once his "you may play
       * … an additional copy" has been asked; the answer is in `context.answer`.
       */
      extraAsked?: true;
      /**
       * Heimerdinger, Academy Instructor — set once his "you may play a 3 [M]
       * Mech unit token … instead" has been asked for this one token; the
       * answer is in `context.answer`.
       */
      swapAsked?: true;
      /**
       * Set on the resumed effect while unit tokens are being placed one at a
       * time (R355.2): the answer in `context.answer` is where the next one
       * goes, and `count` is how many are still to be played.
       */
      placing?: true;
      /**
       * Explosimian — "play three Bomb gear tokens **to a single
       * battlefield**": the place is chosen once and every token of this
       * effect goes there, where without it each is its own choice. Only read
       * when the effect names no location (`to` absent).
       */
      together?: true;
      /**
       * Rally for War — "Choose an occupied enemy battlefield. Play three
       * 1 [M] Recruit unit tokens **there**": the battlefield chosen at this
       * index (R355.5), which need not be one its controller controls. The
       * tokens are played there (R185.2.a), so they contest it (R190.3.a.1).
       */
      atTargetIndex?: number;
    }
  /**
   * Possession — "Take control of it and recall it." Control is a trait-layer
   * effect (R477.1.a), so a durational one (Hostile Takeover's "lose control
   * at end of turn") just expires rather than needing an undo.
   */
  | {
      op: "takeControl";
      duration: Duration;
      /** R454 — recall is not a move; it sends the unit to its base. */
      recall?: true;
      targetIndex: number;
      /**
       * Hostile Takeover — "(Start a combat if other enemies are there.
       * Otherwise, conquer.)" A unit that changes sides at a battlefield its
       * new controller does not control contests it (R190.3.a), as arriving
       * there would.
       */
      contest?: true;
    }
  /**
   * Hostile Takeover — "Lose control of that unit": the control this effect's
   * controller took over it ends now, rather than waiting for R317.2.c. Any
   * other player's control effect is left alone.
   */
  | { op: "loseControl"; targetIndex: number }
  /**
   * R317.1.a — schedule an effect for a later moment. Distinct from a duration:
   * a modifier stops applying, a delayed effect *fires*. Hostile Takeover's
   * "lose control of that unit and recall it at end of turn" needs both.
   */
  | { op: "delay"; at: DelayedTiming; effect: Effect }
  /**
   * Scuttle Crab — "You can look at their facedown cards this turn." R424.2.b
   * keeps this out of R424 entirely: showing Private information "does not
   * count as revealing and does not trigger any effects that trigger when
   * cards are revealed". So it grants the *looking* and nothing else.
   *
   * In 1v1 "their" is the only opponent, so the grant is simply "this player
   * may look at facedown cards". Written up as an approximation for the day a
   * format has more than two players.
   */
  | { op: "seeFacedown"; duration: Duration; targetIndex?: number }
  /** R454 — a recall sends a unit to its controller's base and is not a move. */
  | { op: "recall"; targetIndex: number }
  /**
   * R816 — what [Temporary] does. Kills the ability's own source.
   * `replacementAsked`: Mordekaiser, Twice Slain's question has been answered
   * (in `context.answer`), as on `kill`.
   */
  | { op: "killSelf"; replacementAsked?: true }
  /**
   * Mordekaiser, Twice Slain — one kill of several units at once (R412,
   * R370.1.a.2) that first asks, death by death, the controller of each dying
   * unit a "you may kill a friendly unit to … instead" could replace
   * (R371.2.a, R372); `picks` are the answers so far, `asking` the death the
   * answer in `context.answer` belongs to. The mass kills (The Ruination,
   * Cataclysmic Duel, Warwick, Hunter) become one of these only when such a
   * question arises, so every other kill is made as it always was.
   */
  | {
      op: "killBatch";
      ids: CardId[];
      picks?: Record<CardId, CardId>;
      asking?: CardId;
      /** Warwick, Hunter's `eachUnitHere`: noted as spell kills, as `kill` notes them. */
      markSpellKills?: true;
      /** The Ruination: an unasked contested death takes the first option offered, as `killAllUnits` does. */
      firstOffered?: true;
    }
  /**
   * Brittle Steel — "Kill a gear"; Rocket Barrage's second mode. R412's kill,
   * pointed at something chosen rather than at the source, so R372's death
   * replacements apply exactly as they do to any other death.
   */
  | {
      op: "kill";
      targetIndex: number;
      /** Detonate — "Its controller draws 2": the killed object's controller. */
      controllerDraws?: number;
      /**
       * An Offer You Can't Refuse — "Kill a gear. **Its controller** plays a
       * Gold gear token exhausted": this effect run as whoever controlled the
       * killed object, noted before the kill takes it off the board.
       */
      controllerThen?: Effect;
      /**
       * Mordekaiser, Twice Slain — set on the resumed kill once the dying
       * unit's controller has answered whether to apply a replacement that
       * kills something else to pay for it (R371.2.b's "may", R372's
       * choice); the answer is in `context.answer`.
       */
      replacementAsked?: true;
    }
  /** Gust, Rebuke, Star-Crossed — back to its *owner's* hand (R56). */
  | { op: "returnToHand"; targetIndex: number }
  /** R415 — readying an already-ready unit does nothing (R415.1.c). */
  | { op: "ready"; targetIndex: number }
  /** R426 — place a Buff counter, worth +1 Might (R703). At most one. */
  | { op: "buff"; targetIndex: number }
  /** R427 — straight to Banishment, and not a kill or a discard (R427.2.a/b). */
  | { op: "banish"; targetIndex: number }
  /**
   * Elnuk Herd — "then **recycle me**". R416.1: a permanent goes from the
   * board to the bottom of its owner's Main Deck (R416.1.c: always the
   * owner's own deck). Not a kill, so no Deathknell and no death replacement;
   * a token ceases to exist instead (R186.1). "Me" is
   * `onSource({ op: "recyclePermanent", targetIndex: 0 })`.
   */
  | { op: "recyclePermanent"; targetIndex: number }
  /** R423 — a binary status, not a kill. */
  | { op: "stun"; targetIndex: number }
  /** R420 — moving as an *effect*, which is a Limited Action, not a move. */
  /**
   * R420 — moving as an *effect*, which is a Limited Action rather than a move.
   *
   * `chosenBattlefield` is Moonfall's "move up to one enemy unit to **that**
   * battlefield" — the destination is one of the spell's own choices, made at
   * R355.4 alongside its targets, so it arrives as another index rather than
   * as a place the effect works out for itself.
   */
  | {
      op: "moveUnit";
      targetIndex: number;
      /**
       * `eventLocation` is "that battlefield" — the one the inciting event
       * named, noted when the condition was fulfilled (R359.3.f.3). Distinct
       * from `sourceLocation`, which is wherever the source is *now* and is
       * therefore gone if it has left the board.
       */
      to:
        | "sourceLocation"
        | "eventLocation"
        | "base"
        | "chosenBattlefield"
        /**
         * Ride the Wind — "Move a friendly unit". R446.1 lets a move go from
         * any space to any other, so the destination is a `location` choice:
         * a battlefield, or a player standing for their own base.
         */
        | "chosenLocation"
        /**
         * Zenith Blade — "to that enemy unit's battlefield": the battlefield
         * where the unit chosen at `atTargetIndex` stands.
         */
        | "unitLocation";
      /** Which chosen battlefield or location, for the two `chosen` forms. */
      atTargetIndex?: number;
      /**
       * Unforgiven — "move a friendly unit **to or from its base**": one end
       * of the move must be its base, so battlefield to battlefield is no move.
       */
      viaBase?: true;
    }
  /**
   * R830.1.b.2 (2026-10-09) — "Gear with Deploy can be Moved by appropriate
   * effects." Command: Attack's "Move a friendly gear with [Deploy] to a
   * battlefield": the gear chosen at `targetIndex` goes to the battlefield
   * chosen at `atTargetIndex`. A non-unit gear arriving contests nothing
   * (R190.3.a names Units), and its move is reported as a `unitMoved` marked
   * `gear`, which only a "when you move **this**" watches (The Ball). A gear
   * that is a unit by then moves as `moveUnit` moves one.
   */
  | { op: "moveGear"; targetIndex: number; atTargetIndex: number }
  /**
   * Lady of Clockwork — "choose a friendly gear. It becomes a unit gear with
   * Might equal to its Energy cost until you choose another gear with me."
   * The gear at `targetIndex` gets the trait-layer `becomeUnit` (layers.ts),
   * with its Energy cost as base Might. Whatever gear this source made a unit
   * before stops being one as the new one is chosen (`endUnitGearsOf`, also
   * run from `decide` as the choice is made: the ruling's "gap" in which
   * neither is a unit). R143.5.b / R718.6.a (2026-10-09): an attached gear
   * detaches as it becomes a unit. R190.3.a: a unit's controller who does not
   * control the battlefield it stands at applies Contested there
   * (radiance-rules-update.md: a [Deploy] gear at an enemy battlefield), and
   * the cleanup stages the showdown or combat.
   */
  | { op: "becomeUnitGear"; targetIndex: number }
  /**
   * Hexplosive Minefield — "Kill any number of friendly Bomb tokens. At end of
   * turn, play that many Bomb tokens to a single battlefield." No "choose", so
   * the objects are picked as this resolves (R355.17), any number of those
   * `among` matches, none included (R355.13), and killed together (R412).
   * `then` runs with how many died written into its `count` (through a
   * `delay`), and not at all for none. `picked` marks the resumed effect.
   */
  | { op: "killAnyNumber"; among: TargetFilter; then?: Effect; picked?: true }
  /**
   * Chronobreak — "Banish that many units you control, then for each, its
   * owner plays that unit back to the same location or to their base,
   * ignoring its cost. (You choose the order.)" "That many" is the Power its
   * additional cost paid (`EffectContext.paidX`). The units are picked as it
   * resolves (no "choose", R355.17), banished together (R427), and then played
   * back one at a time by `replayBanished`.
   */
  | { op: "banishThenReplayMany"; picked?: true }
  /**
   * Chronobreak's second half. radiance-rules-update.md: "each player chooses
   * the order of their own units being played to the chain ..., but each
   * player plays their units to the chain in turn order, starting with the
   * current turn player", and a unit resolves as soon as it is finalized. So
   * the owners go in turn order from the turn player; an owner with several
   * picks which comes next (`next`), then where it goes (`place`: its
   * battlefield, or the owner's id for their base), each asked only when
   * there is a choice. R419.3.b: played as normal, from Banishment, ignoring
   * its cost (R356.1.b.1), its optional additional cost offered.
   */
  | {
      op: "replayBanished";
      left: { cardId: CardId; owner: PlayerId; from: Location }[];
      next?: CardId;
      place?: CardId;
      asking?: "unit" | "place";
    }
  /**
   * R383.2.a.1's second half — a conditional statement that is *not*
   * immediately after the trigger condition is part of the effect, so it is
   * asked here, on resolution. Loose Cannon's "draw 1 if you have one or fewer
   * cards in your hand" is this; Sona's "if I'm at a battlefield" is not.
   */
  | { op: "conditional"; test: Condition; then: Effect; otherwise?: Effect }
  /**
   * Hwei — "draw 1, then discard 1. Then, do the following based on the
   * discarded card's type"; Diana, Lunari — "reveal the top card of your Main
   * Deck. If it's a spell, draw it."
   *
   * One op rather than two because the branch is the same question either way:
   * a card's type decides what happens next. The card has to be *found* first,
   * and `of` is which of the two ways this card does that — the arms cannot
   * name a card the effect has not produced yet.
   */
  | {
      op: "branchOnCardType";
      /** R422's discard, or R424's reveal of the top of the Main Deck. */
      of: "discardOne" | "revealTop";
      /** Nothing happens for a type with no arm, which is R383.2's default. */
      arms: Partial<Record<CardType, Effect>>;
      /** Set on the resume once the discarding player has named the card (R422.1.a). */
      picked?: true;
    }
  /**
   * Fizz, Trickster — "you may play a spell from your trash with Energy cost
   * no more than [3], ignoring its Energy cost. Recycle that spell after you
   * play it."
   *
   * Grants the permission rather than performing the play. The card reads as
   * one thing happening now; this makes it a thing the player may then do,
   * which is what lets the spell go through R354's actual steps and choose its
   * own targets. Written up as a timing deviation.
   */
  | {
      op: "grantPlayFromTrash";
      cardType?: CardType;
      /** Death from Below — the grant is for this card alone. */
      onlySource?: true;
      maxEnergy?: number;
      /**
       * Kai'Sa, Evolutionary — "with Energy cost **less than your points**":
       * the bound is the controller's points as this resolves, less one.
       */
      belowPoints?: true;
      waiveEnergy?: true;
      recycleOnLeave?: true;
      duration: Duration;
      /**
       * Fizz's play happens as its ability resolves, not later in the turn.
       * The grant stands in for that, so it lapses the moment its holder does
       * anything else with the chain empty (see `applyAction`).
       */
      immediate?: true;
      /**
       * Forbidden Technique, Meticulous Restorationist — "you may play this
       * from your trash **for [1][C][C]**". R356.1.a: a play "for [Cost]"
       * replaces the card's base cost with that cost, the way a [Flow] cost
       * does (R829.1.c.1); additional costs and discounts still apply.
       */
      forCost?: Cost;
      /**
       * Forbidden Technique — "Then banish this": the spell is banished as it
       * leaves the chain, as a [Flow] play is (R829.1.b.1).
       */
      banishOnLeave?: true;
      /**
       * The play stands in for one made as the granting ability resolves, so
       * it may be made at [Reaction] timing: the card whose play triggered the
       * grant can still be on the chain.
       */
      anyTiming?: true;
    }
  /**
   * Runeblade Anvil, Akali, Brash — "Banish the top card of your Main Deck.
   * Until your next Ending Phase, you may play that card. (You still pay its
   * costs.)" (`until: "nextEndingPhase"`). Clocktower Guardian — "Banish the
   * top card of your Main Deck. You may play it, ignoring its Energy cost."
   * (`until: "now"`, `ignoreEnergy`).
   *
   * R428's banish of the top card, with R432.1.b's Burn Out first if the deck
   * is empty, then a `playFromBanishment` permission for that one card, used
   * through the ordinary play action (R419.3.b: every step of play as normal).
   * "Until your next Ending Phase" is an ordinary permission at the card's own
   * timing, ended as that phase begins (`Modifier.untilEndingPhaseOf`). "You
   * may play it" with no window is a play made as the ability resolves: the
   * permission is `immediate` and at any timing, like Void Burrower's. A card
   * not played stays banished.
   */
  | { op: "banishTopToPlay"; until: "nextEndingPhase" | "now"; ignoreEnergy?: true }
  /**
   * Herald of the Emperor — "Its base Might becomes 5 this turn"; Lulu,
   * Whimsical — "another unit's base Might become 4 this turn"; Piltovan
   * Guidebot — "my base Might become equal to that card's Energy cost this
   * turn". R477.1.a.1's assignment in the trait layer (`setMight`), for a
   * duration: buffs, Equipment and every +/- [M] still apply on top of it.
   *
   * The unit is the target at `targetIndex`, or the ability's own source when
   * that is absent. The number is `amount`, or the Energy cost of the card at
   * `energyCostOf` among the targets (printed, R711, unless it is on the
   * board): a "When you play a card" trigger with `targetsSubject` has the
   * played card at 0.
   */
  | { op: "setBaseMight"; targetIndex?: number; amount?: number; energyCostOf?: number; duration: Duration }
  /**
   * R832.1.d (2026-10-09) — "Linked abilities and instructions can reference
   * information about the shown off object": Primordial Roar's "deal damage
   * equal to that unit's Might", The Empyrean's "[Predict] equal to its Power
   * cost". Runs `effect` with the shown-off object's Might, Energy cost or
   * Power cost (pips of any Domain) written into its `amount`, or into its
   * `count` when it has that and no `amount`. R832.1.d.1: the number is the
   * one noted as the object was shown off, whatever has happened to it since.
   * Nothing shown off, nothing happens (the card's own "if you showed off").
   */
  | { op: "withShownOff"; read: "might" | "energy" | "power"; effect: Effect }
  /**
   * Hard Bargain — "Counter a spell **unless its controller pays [2]**".
   *
   * The only effect in the pool that asks the *opponent* a question while it
   * resolves. R320.1's decision machinery already names the player it is
   * addressed to, so this needed no new mechanism — just the first card to use
   * it that way.
   */
  | { op: "counterUnlessPaid"; targetIndex: number; cost: Cost }
  /** The continuation of `counterUnlessPaid`, once its controller has answered. */
  | { op: "resolveUnlessPaid"; targetId: CardId; cost: Cost }
  /** R730.1 — Kha'Zix, Mutating Horror's "gain 2 XP". */
  | {
      op: "gainXP";
      amount: number;
      /**
       * Scrutinizing Sergeant — "gain 1 XP **for each friendly unit**":
       * `amount` per unit its controller controls as this resolves.
       */
      perFriendlyUnit?: true;
    }
  /**
   * The Ruination — "Kill all units." One kill of every unit on the board at
   * once (R412), so they die simultaneously and each one's "alone" is read
   * against the board they all stood on (R323.4).
   */
  | { op: "killAllUnits" }
  /**
   * R187.12 (2026-10-09) — the Bomb's "kill all other Bombs you control
   * here": every other permanent with this printed name that the effect's
   * controller controls where the source stands, or stood as it died
   * (R323.4). One kill of them all at once (R412), so each one's own
   * Deathknell is then a trigger of its own.
   */
  | { op: "killOthersNamedHere"; name: string }
  /**
   * Atakhan — "When I attack, **the defender** must kill one of their units
   * here." The defending player (R464.2.e's designation, read off the units
   * defending at the source's battlefield) chooses one of their own units
   * there and kills it.
   */
  | { op: "defenderKillsHere" }
  /**
   * Ashe, Focused — "Choose an opponent. They reveal their hand. Choose a card
   * revealed this way and banish it. When they hold, return it to their
   * hand." `playerIndex` is the chosen opponent.
   */
  | { op: "banishFromOpponentHand"; playerIndex: number }
  /** Its answer: banish the picked card and schedule its return. */
  | { op: "banishPickedUntilHold"; player: PlayerId; from: CardId[] }
  /**
   * The return itself, fired by `whenPlayerHolds`: target `targetIndex` goes
   * from its owner's banishment back to their hand, if it is still there.
   */
  | { op: "returnBanishedToHand"; targetIndex: number }
  /**
   * Rift Herald — "Play a unit from your hand to your base, ignoring its
   * Energy cost." R419.3's Limited Play, from the hand: chosen on
   * resolution, priced with R356.1.b.2's waiver, and declined if the Power
   * cannot be paid (R444.2.a).
   */
  | {
      op: "playFromHand";
      ignore?: "energy" | "all";
      toBase?: true;
      /**
       * Transpositionist — "You may play a unit **with less Might than** that
       * unit had": printed Might (R711, the card is in a hand), below this.
       */
      belowMight?: number;
      /** "You **may** play": declining (`NO_TARGET`) is one of the answers. */
      optional?: true;
      /**
       * "Play a unit", naming no place and no zone: R355.2's choice of the
       * controller's base or a battlefield they control (asked once the unit
       * is known), and R420.1.a's default zones, the hand and the Champion
       * Zone (2026-10-09). Without it, Rift Herald's "from your hand to your
       * base".
       */
      anywhere?: true;
    }
  /** Its answer. */
  | { op: "takeFreeHandPlay"; legal: CardId[]; ignore?: "energy" | "all"; anywhere?: true }
  /** Its answer, for `anywhere`: where the unit goes, named as a `location` choice is. */
  | { op: "placeFreeHandPlay"; cardId: CardId; legal: CardId[]; ignore?: "energy" | "all" }
  /**
   * Transpositionist — "Return a friendly unit to its owner's hand. You may
   * play a unit with less Might than that unit had, ignoring its cost." The
   * unit's Might is looked back at as it was before it left (R359.3.e.13); a
   * return that was replaced and left it on the board (Gangplank, Naval) is
   * read as it stands after, which radiance-rules-update.md rules is "that
   * unit's current information". Then `playFromHand` with that bound.
   */
  | { op: "returnThenPlayWeaker"; targetIndex: number }
  /**
   * Mechanical Bandit — "each player reveals the top card of their Main Deck.
   * If you revealed a card with the lowest Energy cost, draw it. Recycle the
   * rest." Printed Energy costs (R711); a tie for lowest is still the lowest.
   */
  | { op: "revealTopsLowestDraws" }
  /**
   * R107.3.b.2 (2026-10-09) — the controller of a Facedown Zone that holds
   * more than its maximum occupancy puts `count` of its cards in the trash.
   * Queued by the cleanup task (tasks.ts) with the question already asked;
   * the answer is the cards to trash.
   */
  | { op: "trimFacedown"; battlefieldId: CardId; count: number }
  /**
   * Undying Loyalty — "Play a unit … from your trash, ignoring its cost":
   * the unit was chosen as the spell was played (a `trashUnit` target), so
   * only its location is left to choose (R355.2).
   */
  | { op: "playTrashTarget"; targetIndex: number; ignore?: "energy" | "all" }
  /**
   * "Choose an opponent. They score 1 point." R470 makes scoring the usual
   * *consequence* of holding a battlefield; a handful of cards score directly,
   * and R471.1's near-victory restriction does not apply to them because they
   * are not conquering.
   *
   * `targetIndex` points at a chosen *player* (R133), which reaches the effect
   * through `context.targets` exactly as a chosen card does.
   */
  | { op: "scorePoint"; amount: number; targetIndex?: number }
  /**
   * "Each player draws 1", "each opponent reveals the top card of their Main
   * Deck". R133 makes each player a subject in turn, so this runs `each` once
   * per player with that player supplied as its chosen one.
   *
   * The inner effect reads it at `targetIndex`, which is appended to whatever
   * targets the outer effect already chose — so "each player discards 1" is
   * `forEachPlayer(discard(1, 0))` with nothing else chosen.
   */
  | {
      op: "forEachPlayer";
      /** Relative to the effect's controller. */
      who: "each" | "eachOpponent";
      /** Whirlwind — "Starting with the next player": the controller goes last. */
      startNext?: true;
      each: Effect;
    }
  /**
   * A continuation, not card vocabulary: what `forEachPlayer` becomes when one
   * player's step stopped to ask something. It holds the players who have not
   * had their turn at it yet.
   *
   * R303.2.a is why the order is fixed rather than simultaneous — "Turn Order
   * is referenced to organize the sequence of actions" — and King's Edict,
   * Party Favors, Promising Future and Whirlwind all open with "Starting with
   * the next player", which is that sequence written on a card.
   */
  | {
      op: "forEachPlayerRest";
      each: Effect;
      players: PlayerId[];
      /**
       * How many targets the *outer* effect had. Each player is appended to
       * the list as their step runs, so resuming has to drop the last one's
       * before appending the next.
       */
      baseTargets: number;
    }
  /**
   * R433 — Switcheroo's "Swap the Might of two units at the same battlefield
   * this turn." R433.1.b: find the difference and apply it as an increase to
   * the lower and a decrease to the higher, for the stated duration.
   */
  | { op: "swapMight"; duration: Duration; targetIndex: number; otherIndex: number }
  /** Tideturner — "Move me to its location and it to my original location." */
  | {
      op: "swapLocations";
      targetIndex: number;
      /**
       * Smoke and Mirrors — "move each to the other's location": two chosen
       * units trade places, rather than the source and one chosen unit.
       */
      otherIndex?: number;
    }
  /** Rampage — "They deal damage equal to their Mights to each other." */
  | {
      op: "mutualDamage";
      targetIndex: number;
      otherIndex: number;
      /**
       * Carnivorous Snapvine — "**We** deal damage equal to our Mights to each
       * other": the other party is the source itself, which is never chosen,
       * so `otherIndex` is ignored.
       */
      withSource?: true;
    }
  /** Targon's Peak — "ready 2 runes at the end of this turn". */
  | { op: "readyRunes"; count: number }
  /** Threshold of the Gray — "the attacker and defender each [Add] [1]". */
  | { op: "addEnergyToEach"; amount: number }
  /** Seat of Power — "draw 1 for each other battlefield you or allies control". */
  | { op: "drawPerBattlefield"; excludeSource?: true }
  /** Vex, Apathetic — "They can't move it this turn." */
  | { op: "restrictMovement"; duration: Duration; targetIndex: number }
  /**
   * Brynhir Thundersong — "opponents can't play cards this turn"; Lilting
   * Lullaby — "its controller can't play spells this turn".
   *
   * The same restriction the printed ones express, with a *duration* — which
   * is why it goes on the modifier list rather than being read off a card:
   * R317.2.c is what ends it. `targetIndex` names the restricted player, whom
   * R133 makes a Game Object like any other, so `forEachPlayer` supplies one
   * per opponent for Brynhir and a chosen one for Lilting Lullaby.
   */
  | {
      op: "restrictPlayer";
      restriction: Omit<BoardRestriction, "affects">;
      duration: Duration;
      targetIndex: number;
      /**
       * Lilting Lullaby (UNL) — "Counter a spell. **Its controller** can't
       * play spells this turn": the target is a spell, and the player is
       * whoever controls it on the chain.
       */
      spellController?: true;
    }
  /**
   * Enthusiastic Promoter — "[Buff] all units here": `effect` once per unit at
   * the source's location (both sides unless `controller` says), each run with
   * that unit as target 0.
   */
  | {
      op: "eachUnitHere";
      effect: Effect;
      controller?: "friendly" | "enemy";
      /** Shurelya's Requiem — "ready **your units**": every one, not just here. */
      anywhere?: true;
      /** Tibbers — "all units **at battlefields**". */
      atBattlefields?: true;
      /** Avalanche — "all units **in bases**": every player's base (R198), no battlefield. */
      inBases?: true;
      /** Downwell — "all units **and gear**". */
      includeGear?: true;
      /** Cannon Barrage — "all enemy units **in combat**" (R323.2's designations, anywhere). */
      inCombat?: true;
      /** Warwick, Hunter — "all **damaged** enemy units here" (marked damage, R142). */
      damaged?: true;
      /** Chakram Dancer — "your **other** units here": not the source. */
      excludeSource?: true;
      /** Crescent Strike — "1 to each **other** enemy unit there": not this chosen one. */
      exceptTargetIndex?: number;
      /**
       * Firestorm — "all enemy units **at a battlefield**": the battlefield
       * chosen at this index (R355.5), rather than the source's location.
       */
      atTargetIndex?: number;
      /** Thermo Beam — "Kill all gear": gear only, no units. */
      gearOnly?: true;
    }
  /**
   * Arise! — "Play a 2 [M] Sand Soldier unit token for each Equipment you
   * control. Then ready two of them."
   */
  | {
      op: "soldiersPerEquipment";
      ready: number;
      /** The paused token creation to finish first (Zilean's "you may", or where each goes). */
      resumed?: Effect;
      /** `tokensCreated` as the effect began: every token from here on is "them". */
      from?: number;
      /** Set while "ready two of them" is being chosen: how many are left to ready. */
      readyLeft?: number;
    }
  /**
   * Azir, Ascendant — "If it's equipped, you may attach one of its Equipment
   * to me." The unit is the target; its Equipment is chosen as this resolves.
   */
  | { op: "takeEquipmentFrom"; targetIndex: number }
  /** Its answer. */
  | { op: "attachChosenToSource"; legal: CardId[] }
  /**
   * Thrill of the Hunt — "Banish a friendly unit, then its owner plays it to
   * any battlefield, ignoring its cost." Two choices: the unit, then where it
   * comes back. R356.1.b.1 sets both base costs to zero.
   */
  | {
      op: "banishThenPlay";
      targetIndex: number;
      /**
       * The chosen battlefield it comes back to. Absent is Temporal Breach's
       * "plays it **to the same location**" — wherever it stood, base included.
       */
      destinationIndex?: number;
      /** Portal Rescue — "then play it **to base**": its owner's base, whatever was chosen. */
      toBase?: true;
      /**
       * Ekko, Revolutionary — "Banish me, then play me to **your** base": the
       * ability's controller plays it, and controls it when it comes back,
       * owner or not (Radiance FAQ, 2026-10-26, item 14; R378, R191.2).
       */
      byController?: true;
    }
  /** R434 / R818.1.c.2 — "[Cost]: Attach this gear to a unit you control." */
  | { op: "attachSelf"; targetIndex: number }
  /**
   * R821 — [Weaponmaster]'s "you may [Equip] one of your Equipment to me for
   * [A] less, even if it's already attached". The mirror of `attachSelf`: the
   * chosen card attaches to the *source*, not the other way round.
   *
   * R821.1.c.6 — "The Equip ability is not activated this way", so this pays
   * that ability's cost directly rather than going through the chain, and the
   * unit being equipped is not *chosen* (no Deflect tax, R809).
   */
  | {
      op: "equipChosen";
      targetIndex: number;
      /** R821.1.c — "reduced by [A]": an `anyPower` here comes off Power of any Domain. */
      reduce: Cost;
      /** What the Equip cost's choosing parts were paid with so far, while it is being asked. */
      named?: CardId[][];
      /** Which question the answer in hand is to: a choosing cost, or whether to pay. */
      asking?: "cost" | "pay";
    }
  /**
   * R441 — the Empower game action, which R827.1.b has the [Empower] keyword
   * perform on its own source. R441.1.b/c: Empowering something already
   * Empowered does nothing at all, rather than being illegal.
   */
  | {
      op: "empowerSelf";
      /**
       * Kayle, Justified — "I can be [Empowered] up to three times": empowering
       * an already-Empowered source counts once more, up to this many.
       */
      upTo?: number;
    }
  /** Fallen Feline — "When you play me, name a spell." */
  | { op: "nameSpell" }
  /** Its answer. */
  | { op: "setNamedSpell" }
  /**
   * Glowstone — "Choose a player. They gain control of this and recall it."
   * `targetIndex` is the chosen player; the source changes hands (R477.1.a)
   * and is recalled to its new controller's base (R454).
   */
  | { op: "giveSourceControl"; targetIndex: number }
  /**
   * Shady Spectacles — "choose another friendly unit. The equipped unit
   * becomes a copy of that unit for as long as this is attached to it." Run
   * by every attach (`attachSelf`, `equipChosen`) for a gear that
   * `copiesLinkedUnit`: its controller picks among their other units as it
   * attaches (`legal` is the list offered, set on the way back from the
   * pause), and the gear notes which unit it sits on and which it copies.
   */
  | { op: "linkCopy"; gear: CardId; host: CardId; legal?: CardId[] }
  /**
   * R441 — the Empower game action aimed at something other than its source.
   * Tornado Warrior — "you may empower something here". R441.1.c: a target
   * already Empowered is simply left as it is, and nothing is reported.
   */
  | { op: "empower"; targetIndex: number }
  /**
   * R442 — Disempowering "is the act of removing the Empowered status".
   * R442.1.a.1: doing it to something that is not Empowered "will do nothing",
   * so this is a no-op rather than a failure. Omit `targetIndex` for "this".
   */
  | { op: "disempower"; targetIndex?: number }
  /**
   * Stacked Deck — "Look at the top 3 cards of your Main Deck. Put 1 into your
   * hand and recycle the rest." The choice is made on resolution, not at
   * finalization, so this enqueues a task the queue can suspend on.
   */
  | {
      op: "lookAtTop";
      count: number;
      keep: number;
      /**
       * Lightning Rush — "Put the rest into your trash." Absent is Stacked
       * Deck's "recycle the rest" (R416.1).
       */
      rest?: "trash";
      /**
       * Lightning Rush — "You **may** choose a card from among them". Choosing
       * none is then an answer (`NO_TARGET`), and every card goes the way of
       * the rest.
       */
      optional?: true;
      /** Double Trouble, Ivern — "You may reveal **a unit** from among them". */
      onlyType?: CardType;
      /** Fate Weaver — "a spell **with Energy cost [4] or more**", read as printed (R711). */
      minEnergy?: number;
      /**
       * Trifarian Captain — "a unit **or gear** with Energy cost no more than
       * [3] and with Power cost no more than [A]": a second type `onlyType`
       * admits, and the most its printed cost may be (R711; Power is the
       * total of its pips, any Domain and [A] alike).
       */
      orType?: CardType;
      maxEnergy?: number;
      maxPower?: number;
      /**
       * Ivern, Nurturer — "Then if you revealed a Bird, Cat, Dog, or Poro, do
       * this: …", run with the ability's own targets.
       */
      thenIfTagged?: { tags: string[]; effect: Effect };
    }
  /**
   * R436 — "Predict X". Look at X from the top of your Main Deck, Recycle any
   * number of them, and put the rest back on top in any order. Distinct from
   * `lookAtTop`: nothing is drawn, the count kept is the player's choice
   * rather than fixed, and R436.4.a exempts it from Burn Out when the deck is
   * short. [Vision] (R817) is this with X = 1.
   */
  | { op: "predict"; count: number }
  /**
   * R416 — "Recycle N cards from your hand": the chosen cards go to the bottom
   * of the Main Deck. Distinct from `predict`, which recycles from the *top of
   * the deck*, and from `takeRevealed`, which is a continuation.
   *
   * R416 is a game action a card names outright, and R383's "when you recycle
   * one or more cards" watches for it, so it emits `cardRecycled` per card the
   * same way every other route to the bottom of the deck does.
   */
  | { op: "recycleFromHand"; count: number }
  /**
   * R422 — "Discard X": from a hand straight to that player's trash, "without
   * activating or executing its normal rules text" (R422.1.a).
   *
   * R422.1.a gives the choice to the player *doing* the discarding, not to
   * whoever wrote the effect — "Choose a player. They discard 1" asks them.
   * R422.4 makes an effect discard as many as possible and ignore the rest,
   * which is why a short hand is not a failure here (R422.3's cost is where it
   * is, and that is a different rule).
   */
  | { op: "discard"; count: number; targetIndex?: number }
  /** A continuation: `discard` once that player has said which cards. */
  | { op: "takeDiscarded"; player: PlayerId; from: CardId[] }
  /**
   * R440 — "Burn X": from the top of a Main Deck to that player's trash.
   * R440.4 runs it into Burn Out when the deck is short — "they burn that many
   * cards, burn out and then burn the rest".
   */
  | { op: "burn"; count: number; targetIndex?: number }
  /**
   * R424 — "Reveal cards from [zone]". R424.1.a.2 is what makes this its own
   * op rather than a move: "cards remain in the zone they are being Revealed
   * from", so nothing changes hands. All it does is make them known, which is
   * what "if you revealed a unit" then asks about.
   *
   * R424.3.a — omitting the count reveals the whole zone, which is what
   * "reveal your hand" means.
   */
  | {
      op: "reveal";
      from: "mainDeck" | "hand";
      count?: number;
      /** Whose zone. Omitted is the effect's own controller. */
      targetIndex?: number;
    }
  /**
   * A continuation: `recycleFromHand` once the player has said which. They
   * arrive on `context.answer`.
   */
  | { op: "takeRecycled"; from: CardId[] }
  /**
   * A continuation, not card vocabulary: `predict` once the player has said
   * which of the revealed cards to Recycle. They arrive on `context.answer`.
   */
  | { op: "takePredicted"; revealed: CardId[] }
  /**
   * A continuation: R436.1.a's "in any order" for the cards a Predict did not
   * Recycle. `context.answer` is the order, top first.
   */
  | { op: "orderPredicted"; cards: CardId[] }
  /**
   * Sabotage — "Choose an opponent. They reveal their hand. Choose a non-unit
   * card from it, and recycle that card." Same shape: the choice comes after
   * the reveal.
   */
  | {
      op: "recycleFromOpponentHand";
      exclude?: "unit";
      /** Decree of Strength — "you choose **a Mind** card from it" (printed domains, R711). */
      domain?: Domain;
      /**
       * Sabotage opens "Choose an opponent." — a real choice once a mode
       * seats more than one, and a forced one in a Duel. This indexes
       * `context.targets`; absent means the sole opponent, which is what the
       * two-player game always had.
       */
      playerIndex?: number;
    }
  /**
   * A continuation, not card vocabulary: what `lookAtTop` and
   * `recycleFromOpponentHand` become once the player has answered. It reads
   * the chosen cards out of `context.answer`.
   */
  | {
      op: "takeRevealed";
      /** Carried from `lookAtTop` (Ivern, Nurturer). */
      thenIfTagged?: { tags: string[]; effect: Effect };
      from: "mainDeck" | "opponentHand";
      revealed: CardId[];
      /** Lightning Rush — the cards not taken go to the trash, not the bottom. */
      rest?: "trash";
      /**
       * Which opponent's hand, for the `opponentHand` form. A continuation
       * the engine writes rather than card text, so the player it already
       * settled on is carried here rather than re-derived after the pause.
       */
      player?: PlayerId;
    }
  /**
   * A continuation: damage whose R372 ordering has been asked about. The
   * chosen order arrives on `context.answer`.
   */
  | { op: "applyDamage"; targetId: CardId; amount: number }
  /** Astral Heron — "your next card costs [2][A][A] less". */
  | {
      op: "discountNextCard";
      reduce: Cost;
      /** Raging Firebrand — "the next **spell** you play this turn costs [5] less". */
      cardType?: CardType;
    }
  /** Lotus Trap — "Double all damage that would be dealt to it this turn." */
  | { op: "scaleDamage"; targetIndex: number; factor: number; duration: Duration }
  /**
   * R437 — "Prevent the next X [source] damage that would be dealt to a
   * [unit] this turn." Unyielding Spirit prevents all of it, from spells and
   * abilities, for everyone.
   */
  | {
      op: "preventDamage";
      /** Counter Strike — "the next time": one use, then gone. */
      once?: true;
      amount: number | "all";
      from: "any" | "spellOrAbility";
      duration: Duration;
      /** Absent means every unit, which is R437.1.b.1.b's "All". */
      targetIndex?: number;
    }
  /** R142 — clear marked damage. Soraka's "instead heal it". */
  | { op: "heal"; targetIndex: number }
  /** R414 — the other half of "heal it, **exhaust it**, and recall it". */
  | { op: "exhaust"; targetIndex: number }
  /**
   * R431.2.c — the point a Burn Out gives away. Not card vocabulary: the
   * engine writes it when a deck runs dry, and the burned-out player's answer
   * says which opponent gains it. With one opponent it never has to ask.
   */
  | {
      op: "burnOutPoint";
      /** R432.3.b — not the first Burn Out in this sequence, so nothing can prevent its point. */
      unpreventable?: true;
    }
  /**
   * R194.3.a — "Some game modes or card effects may alter the Victory Score."
   * Aspirant's Climb: "Increase the points needed to win the game by 1."
   */
  | { op: "raiseVictoryScore"; by: number }
  /**
   * R716 — the inverse of attaching. Angle Shot detaches an Equipment from a
   * unit; Strike Down and Veiled Temple detach one they have just used. The
   * Equipment stays on the board and R149.3's cleanup takes it home from a
   * battlefield, because an unattached gear does not belong at one.
   */
  | { op: "detach"; targetIndex: number }
  /**
   * R430.4.b — "Players may also Channel runes when Game Effects direct them
   * to do so." R430.5 gives the printed form: "Channel X rune(s)", optionally
   * followed by conditions — and one of those conditions is common enough to
   * be part of the op rather than a separate test, because nothing else can
   * see how many arrived.
   */
  | {
      op: "channel";
      count: number;
      /** Siphoning Strike — a fixed player, noted when the effect was granted. */
      player?: PlayerId;
      /** A chosen *player* who channels instead of the controller (Party Favors). */
      targetIndex?: number;
      /** R430.2 — "Channel 1 rune exhausted"; R430.2.a defaults to readied. */
      exhausted?: true;
      /**
       * Retreat — "Return a friendly unit to its owner's hand. **Its owner**
       * channels 1 rune exhausted." The player in whose hand (or, failing
       * that, under whose control) the chosen card at this index now is.
       */
      ownerOfTarget?: number;
      /**
       * R430.3 left the player short. "Channel 2 runes exhausted. If you
       * couldn't channel 2 runes this way, draw 1." — Catalyst of Aeons.
       */
      ifShort?: Effect;
    }
  /**
   * Teemo, Strategist — "…then recycle them". R416.1 sends the cards this
   * resolution revealed from the controller's Main Deck to its bottom, in the
   * order they were revealed. Revealed cards anywhere else are left alone.
   */
  | { op: "recycleRevealed" }
  /**
   * Guerilla Warfare — "Return up to two cards with [Hidden] from your trash
   * to your hand." With no more candidates than `count` there is nothing to
   * ask; otherwise the controller picks one at a time, because
   * `chooseFromRevealed` is answered with a single card.
   *
   * "Up to" is not offered as fewer: a card back in hand is never worse than
   * one in the trash in this pool, so the choice is which, not how many.
   */
  | {
      op: "returnFromTrash";
      count: number;
      keyword?: Keyword;
      /** Shadows of the Past — "Return up to 2 **units**". */
      cardType?: CardType;
      /** Guardian of the Passage — "a unit **or gear**". */
      orCardType?: CardType;
      /** Starhound — "a **Bird, Cat, Dog, or Poro**": any of these printed tags. */
      tags?: string[];
      /**
       * Shadows of the Past — "from **trashes** to their **owners'** hands".
       * Every seat's trash is searched, and R56 sends each card to the hand of
       * the player whose trash it was in.
       */
      anyTrash?: true;
      /**
       * R355.13 — "up to" includes fewer and none, so each pick may also be
       * answered with `NO_TARGET`, which stops. Guerilla Warfare's reading
       * (always as many as it can) is what omitting this keeps.
       */
      upTo?: true;
    }
  /** A continuation: `returnFromTrash` once the player has named one card. */
  | {
      op: "takeFromTrash";
      count: number;
      keyword?: Keyword;
      cardType?: CardType;
      tags?: string[];
      anyTrash?: true;
      upTo?: true;
    }
  /**
   * R419.3 — "Game effects may result in cards being played as part of their
   * resolution." A Limited Play of a unit out of its controller's trash: The
   * Harrowing ("Play a unit from your trash, ignoring its Energy cost"),
   * Tail-Cloaked Matriarch ("Play it to your base, ignoring its cost"), Last
   * Rites ("you may play a unit from your trash. (You still pay its
   * costs.)").
   *
   * R419.3.b — "Treat all steps of Play as normal, except as noted by the game
   * effect", so which card and where it goes are chosen on resolution
   * (R355.17), R356's pipeline prices it, and it enters the board the way any
   * played unit does. R419.3.c — with nothing eligible, nothing happens.
   */
  | {
      op: "playFromTrash";
      /** "…with Energy cost no more than [3]", read as printed (R711). */
      maxEnergy?: number;
      /** "…and Power cost no more than [A]" — the total of its Power pips. */
      maxPower?: number;
      /**
       * R356.1.b — what of its cost is ignored. `energy` is R356.1.b.2's
       * "ignoring its Energy cost"; `all` is R356.1.b.1's "ignoring its cost".
       * Absent pays the whole thing.
       */
      ignore?: "energy" | "all";
      /** Matriarch — "Play it **to your base**". Absent is R355.2's choice. */
      toBase?: true;
      /**
       * Remember the Fallen — "Play up to 3 units **and/or gear** from your
       * trash": a second card type the search admits (a gear goes where
       * `validPlayLocations` sends one: its controller's base, or a
       * battlefield for one with [Deploy]).
       */
      orType?: CardType;
      /**
       * Remember the Fallen — "Play **up to 3**": that many plays, one after
       * another, each chosen from the trash as it then stands and finished
       * (its own choices, its place) before the next is picked. Absent is 1.
       */
      count?: number;
      /**
       * R355.13 — "up to" includes fewer and none: each pick may be answered
       * with `NO_TARGET`, which stops the playing.
       */
      upTo?: true;
    }
  /** A continuation: `playFromTrash` once the player has named the unit. */
  | {
      op: "takeTrashPlay";
      ignore?: "energy" | "all";
      toBase?: true;
      legal: CardId[];
      /** Rumble, Hotheaded — "Reduce its Energy cost by …". */
      reduceEnergy?: number;
      /**
       * Remember the Fallen — the rest of "up to 3", run once this play is
       * done. A pick that was declined (or is no longer there) stops here.
       */
      then?: Effect;
    }
  /** A continuation: the unit is chosen, and now so is where it goes. */
  | {
      op: "placeTrashPlay";
      cardId: CardId;
      ignore?: "energy" | "all";
      legal: CardId[];
      reduceEnergy?: number;
    }
  /**
   * Kennen, Storm of Shuriken — "give a spell in your trash [Flow] equal to
   * its cost this turn". The spell is chosen on resolution (R355.17): the
   * trash is not one of the places R355.6 lets a target be chosen from here,
   * so this is the resolution-time form Guerilla Warfare's return also takes.
   * The Flow cost is the spell's cost as printed (R711), and R829.1.c.3 lets a
   * spell that already prints [Flow] choose between the two.
   */
  | { op: "grantFlowFromTrash"; duration: Duration }
  /** A continuation: `grantFlowFromTrash` once the player has named the spell. */
  | { op: "takeFlowGrant"; duration: Duration; legal: CardId[] }
  /**
   * Guerilla Warfare — "You can hide cards ignoring costs this turn." A
   * permission on the *player*, riding the modifier list like `seeFacedown`
   * so R317.2.c ends it. `hide` reads it and waives R811.1.b's [A].
   */
  | { op: "grantFreeHide"; duration: Duration }
  /**
   * Jayce, Man of Progress — "you may play a gear with Energy cost no more
   * than [7] from hand this turn, ignoring its Energy cost." Fizz's grant
   * (`grantPlayFromTrash`), aimed at the hand: a permission on the player for
   * one card, offered as a second way to play it (`playZonesFor`) and spent
   * by the play that uses it. `maxEnergy` is read as printed (R711).
   */
  | {
      op: "grantPlayFromHand";
      cardType?: CardType;
      maxEnergy?: number;
      waiveEnergy?: true;
      duration: Duration;
      /**
       * Ava Achiever — "you may pay [Mind] to play a card **with [Hidden]**
       * from your hand **here**, **ignoring its cost**." A printed keyword
       * (R711, the card is in a hand), the whole base cost waived (R356.1.b.1),
       * a unit sent to the source's location, playable at once in the combat
       * it was granted in, and lapsing like Fizz's once its holder does
       * anything else.
       */
      keyword?: Keyword;
      ignoreCost?: true;
      here?: true;
      anyTiming?: true;
      immediate?: true;
    }
  | { op: "seq"; steps: Effect[] }
  /**
   * The inner effect with the source as its only target: "…If you do, buff
   * me" after an effect whose targets are other objects (Adaptatron). A
   * source can't also be a chosen target without being asked for one.
   */
  | { op: "onSource"; effect: Effect }
  /** Stand United — buffs are worth `amount` more to your units for `duration`. */
  | { op: "buffBonus"; amount: number; duration: Duration }
  /**
   * Party Favors — "Each other player chooses Cards or Runes." Asked of each
   * opponent in turn order; the chosen option's effect runs with that
   * opponent as target 0, so it can say "you and that player each…".
   */
  | { op: "eachOpponentChooses"; options: { name: string; effect: Effect }[] }
  /**
   * Void Burrower — "reveal the top `count` cards of your Main Deck. You may
   * banish one, then play it. Recycle the rest."
   */
  | {
      op: "revealBanishPlay";
      count: number;
      /** Reinforce — "you may banish **a unit** from among them". */
      onlyType?: CardType;
      /** Reinforce — "then play it, reducing its cost by [5]". */
      reduceEnergy?: number;
      /** Void Rush — "**Draw** any you didn't banish" rather than recycle them. */
      rest?: "draw";
      /** Wild Claw — "a unit **or gear**": a second type `onlyType` admits. */
      orType?: CardType;
      /**
       * Wild Claw — "**Look at** the top 5 cards". Seen by their controller
       * (`cardsSeen`, R424.2.b) rather than revealed to everyone.
       */
      look?: true;
      /**
       * Wild Claw — "Then you may do this: Empower it." The played card
       * enters Empowered (R441); see `playFromBanishment.empower`.
       */
      empower?: true;
      /**
       * Baited Hook — "a unit … that has Might **up to** N": printed Might,
       * since R711 leaves a card in the Main Deck on printed values.
       */
      maxMight?: number;
      /** Baited Hook — "and play it, **ignoring its cost**" (R356.1.b.1). */
      ignoreCost?: true;
    }
  /** Its answer: the chosen card (or none), and what was revealed. */
  | { op: "banishRevealedToPlay"; revealed: CardId[]; reduceEnergy?: number; rest?: "draw"; empower?: true; ignoreCost?: true }
  /**
   * Cataclysmic Duel — "Each player chooses a unit they control. Kill the
   * rest." Asked of each player in turn order from the controller (R303.2.a);
   * the kill is one simultaneous event once everyone has chosen (R412).
   */
  | { op: "eachKeepsOneUnit" }
  /** Its continuation: `kept` so far, `players` still to choose. */
  | { op: "keepChosenUnit"; kept: CardId[]; players: PlayerId[]; legal: CardId[] }
  /**
   * Corrupted Dragon — "you may move any number of enemy units here each with
   * 5 [M] or less to their base." Chosen as this resolves (R355.17); each is
   * moved by `moveChosenHome`.
   */
  | { op: "moveUnitsHereHome"; controller: "enemy" | "friendly"; maxMight?: number }
  /**
   * Dame the Despoiler — "Increase **my** Might to its Might this turn." R432
   * with the amount worked out now (R477.3.b): the difference, if the chosen
   * unit is stronger than the source, and nothing otherwise.
   */
  | { op: "raiseSourceMightTo"; targetIndex: number; duration: Duration }
  /**
   * Fox-Fire — "Kill any number of units at a battlefield with total Might 4
   * or less." The battlefield is the spell's target; the units are chosen as
   * it resolves.
   */
  | { op: "killUnitsWithin"; battlefieldIndex: number; maxMight: number }
  /** Its answer. */
  | { op: "killChosenWithin"; legal: CardId[]; maxMight: number }
  /** Mystic Reversal — "Gain control of a spell. You may make new choices for it." */
  | { op: "takeControlOfSpell"; targetIndex: number }
  /** Its answer: a new first target, or `NO_TARGET` to keep the old one. */
  | { op: "retargetSpell"; spellId: CardId; legal: CardId[] }
  /** Royal Entourage — "ready or exhaust a legend": whose, and which. */
  | {
      op: "setLegend";
      who: "you" | "opponent";
      exhausted: boolean;
      /**
       * R355.10.g (2026-10-09) — "If a player controls multiple legends, they
       * choose one as the spell or ability resolves" (Neeko, Blending In adds
       * one): set when the answer is in `context.answer`.
       */
      chosen?: true;
    }
  /**
   * Neeko, Blending In — "When you play me, choose one of those legends and
   * add it to your Legend Zone while I'm on the board." One of the legends
   * chosen while building the deck (`PlayerState.chosenLegends`) is created
   * in the Legend Zone, ready (R174.2.b, 2026-10-09), and lasts while the source is on
   * the board (R440.3.b, 2026-10-09). `chosen`: the answer is in `context.answer`.
   */
  | { op: "addChosenLegend"; chosen?: true }
  /** Apprentice Smith — "reveal the top card … If it's a gear, draw it. Otherwise, recycle it." */
  | {
      op: "revealTopDrawIf";
      cardType: CardType;
      /**
       * Raving Witness — "If it's **[Mighty]**, draw it": a unit card with
       * Might 5 or more (R708), read as printed because it is in a Main Deck
       * (R711). Given beside `cardType: "unit"`; both must hold.
       */
      mighty?: true;
      /** Pakaa Protector — "Otherwise, put it in your trash and …". Recycled when absent. */
      otherwise?: { trash: true; then?: Effect };
    }
  /**
   * Scrutinizing Scope — "Choose an opponent. They guess a card type. Reveal
   * the top card of your Main Deck. If it has that type, recycle it.
   * Otherwise, draw it. (Unit, gear, and spell are types.)" The opponent at
   * `playerIndex` (the sole one when absent) is asked as this resolves.
   */
  | { op: "opponentGuessesTopType"; playerIndex?: number }
  /**
   * Its continuation: the guess arrives on `context.answer` (one of
   * `GUESS_OPTIONS`) and is written into `guess`; then the top card is
   * revealed (R424) and recycled (R416.1) on a match, drawn (R414) otherwise.
   */
  | { op: "revealTopAgainstGuess"; guess?: CardType }
  /** Riven, Shattered — "Deal 2 to it for each Equipment attached to me." */
  | { op: "dealPerEquipment"; amount: number; targetIndex: number }
  /**
   * Shadow Dash — "If you have exactly two units there, they each get +1 [M]
   * this turn."
   */
  | { op: "pairBonus"; battlefieldIndex: number; amount: number }
  /**
   * Siphoning Strike — "When it dies this turn, channel 1 rune exhausted": a
   * triggered ability granted to the target for the turn, its channel fixed
   * on the caster.
   */
  | { op: "grantDeathChannel"; targetIndex: number }
  /**
   * Sivir, Ambitious — "you may deal that much to an enemy unit": the excess
   * damage its controller assigned in the combat just won here.
   */
  | { op: "dealExcess"; targetIndex: number }
  /**
   * Dragon's Rage (erratad) — "Then do this: Choose another enemy unit at its
   * destination. They deal damage equal to their Mights to each other." Asked
   * after the move, of enemy units where target `anchorIndex` now stands.
   */
  | { op: "chooseThenTrade"; anchorIndex: number }
  /** Its answer. */
  | { op: "tradeWithChosen"; anchorId: CardId; legal: CardId[] }
  /**
   * Rek'Sai, Swarm Queen (erratad) — "reveal the top `count` cards … You may
   * banish one, then play it. If it is a unit, you may play it here. Recycle
   * the rest." A unit is banished and played from Banishment as this
   * resolves, paying its cost, here or wherever a unit may go; a spell or
   * gear is banished with a one-card permission to play it at any timing,
   * used with the next action. Not played, either stays banished.
   */
  | { op: "revealPlayUnitHere"; count: number }
  /** Its answer. */
  | { op: "playRevealedHere"; revealed: CardId[] }
  /** Where the banished unit goes: here (the trigger's permission) or a usual place (R355.2). */
  | { op: "placeRevealedHere"; revealed: CardId[]; cardId: CardId; legal: CardId[] }
  /**
   * The Shadow Clone token (R187.11) — "you may banish a unit from your
   * trash. If you do, `then`", run on the source.
   */
  | {
      op: "banishFromTrashThen";
      cardType?: CardType;
      then: Effect;
      /** Gust Monk — "banish a card from **any** trash". */
      anyTrash?: true;
      /** Gust Monk — `then` acts on the ability's own choices, not on the source. */
      keepTargets?: true;
    }
  /** Its answer. */
  | { op: "banishTrashChosen"; legal: CardId[]; then: Effect; keepTargets?: true }
  /**
   * Twilight Shroud — "It can't be chosen by enemy spells and abilities this
   * turn": a modification applied to the target for `duration`.
   */
  | { op: "addModifier"; targetIndex: number; modification: Modification; duration: Duration }
  /** Emperor's Divide — "Move any number of friendly units at a battlefield to their base." */
  | { op: "moveFriendlyHomeFrom"; battlefieldIndex: number }
  /** Its answer. */
  | { op: "moveChosenHome"; legal: CardId[] }
  /**
   * Bone Skewer — "An opponent reveals their hand. You may choose a unit from
   * it. They play that unit to that battlefield, ignoring any and all costs.
   * When they do, [Stun] it."
   */
  | { op: "opponentPlaysFromHand"; battlefieldIndex: number }
  /** Its answer. */
  | { op: "opponentPlaysChosen"; player: PlayerId; battlefieldId: CardId; legal: CardId[] }
  /** Heedless Resurrection — a unit from the trash costing no more than the one the cost killed. */
  | { op: "playFromTrashUpToPaid" }
  /**
   * Insightful Investigator — "They reveal their hand. You may pay 2 XP to
   * choose a card from their hand. If you do, they discard that card and draw 1."
   */
  | { op: "investigateHand"; xp: number }
  /** Its answer. */
  | { op: "investigatePick"; player: PlayerId; from: CardId[]; xp: number }
  /** Isolate — "Move an enemy unit from a battlefield to its base. Then, if there's an enemy unit alone at that battlefield, draw 1." */
  | { op: "isolate"; targetIndex: number }
  /** Maduli — "Move me to an occupied enemy battlefield if my Might is greater than the total Might of enemy units there." */
  | { op: "moveSourceIfStronger"; battlefieldIndex: number }
  /** The List — "As you play this, name a tag." */
  | {
      op: "nameTag";
      /** Ivern, Friend to All — "choose Bird, Cat, Dog, or Poro": only these. */
      among?: string[];
      /** Ivern, Friend to All — "I gain that tag" (an `addTag` that lasts). */
      gain?: true;
    }
  /** Its answer. */
  | { op: "setNamedTag"; gain?: true }
  /** Cursed Sarcophagus — "banish all units from your trash", remembered on this. */
  | { op: "banishTrashUnitsWithSource" }
  /** Cursed Sarcophagus — "Play a unit banished with this." */
  | { op: "playBanishedWithSource" }
  /** Its answer: a permission to play the picked card from banishment. */
  | { op: "grantBanishmentPlay"; legal: CardId[] }
  /**
   * Dockside Lock-Up — "When you play this, banish a unit here." R428's
   * banish of the object chosen at `targetIndex`, remembered on the source
   * (`PermanentState.banishedWith`) for the ability linked to it. A token
   * ceases to exist as it is banished (R186.1; the card's own "Tokens aren't
   * cards"), so nothing is remembered for one, and nothing is remembered by a
   * source that has left the board (R124).
   */
  | { op: "banishWithSource"; targetIndex: number }
  /**
   * Dockside Lock-Up — "kill this to play the banished card, ignoring its
   * cost." R419.3's play as part of a resolution, of the card at
   * `targetIndex` (noted on the trigger by `targetsBanishedWith`) out of
   * whichever Banishment it lies in, by this effect's controller: R355.2
   * gives a unit their base or a battlefield they control, chosen as it
   * resolves, and R356.1.b.1 zeroes its base cost. It stays its owner's card
   * (R56). `places` is set on the way back from asking where it goes.
   */
  | { op: "playBanishedTarget"; targetIndex: number; places?: CardId[] }
  /** Walking Roost — "They play a … token": `effect` run as the opponent's. */
  | { op: "asOpponent"; effect: Effect }
  /**
   * Decree of Discord — "Return any number of enemy Order units with total
   * Might 5 or less to their owners' hands."
   */
  | { op: "pickUnitsWithin"; maxMight: number; controller?: "enemy"; domain?: Domain; then: "returnToHand" | "kill" }
  /** Its answer. */
  | { op: "actOnChosenWithin"; legal: CardId[]; maxMight: number; then: "returnToHand" | "kill" }
  /**
   * Forgotten Relic — "[Burn 1]. When you burn a unit this way, give a
   * friendly unit + Might equal to the burned card's Might this turn."
   */
  | { op: "burnThenPump"; targetIndex: number }
  /** Kharox — "Choose a unit in their trash and play it, ignoring its cost." */
  | { op: "playFromOpponentTrash" }
  /** Its answer. */
  | { op: "playTheirTrashChosen"; player: PlayerId; legal: CardId[] }
  /** Temptation — "Move an enemy unit to a location where there's a unit with the same controller." */
  | { op: "moveToAllyLocation"; targetIndex: number; locationIndex: number }
  /** Twisted Fate's "1 to all **other** enemy units here": deal unless it is `unless`. */
  | { op: "dealDamageUnless"; amount: number; targetIndex: number; unless: CardId }
  /**
   * What is left of an effect made of steps, each with its own context, after
   * one of them stopped to ask (`runSteps`). Carrying the contexts is the
   * point: the answer belongs to the step that asked, and the steps after it
   * run as they were going to (each unit its own target).
   */
  | { op: "runSteps"; steps: { effect: Effect; context: EffectContext }[] }
  /** Super Mega Death Rocket! — "return this from your trash to your hand". */
  | { op: "returnSourceFromTrash" }
  /**
   * Battlefield Armorer — "When a friendly gear at a battlefield dies, you
   * may pay [1] to return **it** to its owner's hand." The card at
   * `targetIndex` (the trigger's subject, `targetsSubject`) goes from
   * whichever trash it is in to that player's hand (R56: the trash it lies in
   * is its owner's). A token is in no trash (R186.1) and a card that has left
   * the trash since is a new object (R124): nothing happens for either.
   */
  | { op: "returnTargetFromTrash"; targetIndex: number }
  /** A unit that plays itself from the top of its Main Deck, to base (Nocturne's printed text). */
  | { op: "playSourceFromDeck" }
  /**
   * Nocturne, Horrifying (Origins errata, 2025-10-28) — "As you look at or
   * reveal me from the top of your deck, you may banish me. If you do, you
   * may play me for [A]." R428 (2026-10-09): out of the Main Deck into
   * Banishment, then a one-card `playFromBanishment` permission, at any
   * timing and used with the holder's next action (Clocktower Guardian's),
   * whose cost replaces his base cost (R356.1.a). Not played, he stays
   * banished.
   */
  | { op: "banishSourceFromDeckToPlay"; alternateCost: Cost }
  /**
   * Acceptable Losses — "Each player kills one of their gear": the player at
   * target `playerIndex` chooses one of theirs.
   */
  | { op: "killOwnChosen"; cardType: CardType; playerIndex: number }
  /** Whirlwind — "each player **may** return a unit to its owner's hand". */
  | { op: "mayReturnUnit"; playerIndex: number }
  /** The answer to either: `then` on the picked card. */
  | { op: "onPicked"; legal: CardId[]; then: Effect }
  /**
   * Icathian Rain — "Deal 2 to a unit." six times over. Each line is its own
   * choice, and the same unit may answer more than one of them, so the unit
   * is picked from `among` as this resolves and `then` runs on it. Chosen on
   * resolution rather than as played (mechanic-survey.md).
   */
  | { op: "pickThen"; among: TargetFilter; then: Effect; optional?: true }
  /**
   * Acceleration Gate — "Ready up to 4 units, gear, and/or runes." Picked
   * one at a time as it resolves from what is exhausted (R415.1.c makes the
   * rest a no-op), any player's; declining stops early (R355.13).
   */
  | { op: "readyUpTo"; count: number }
  /** Its answer: ready the pick, then ask again for `count` more. */
  | { op: "readyPicked"; count: number; legal: CardId[] }
  /**
   * Keeper's Verdict — "Its owner places it on the top or bottom of their
   * Main Deck." The owner chooses which (R56), as this resolves.
   */
  | { op: "toDeckTopOrBottom"; targetIndex: number }
  /** Its answer: `top` or `bottom`. */
  | { op: "placeInDeck"; cardId: CardId }
  /**
   * Riposte — "give that unit +[M] equal to **that spell's Energy cost**":
   * the unit at `targetIndex`, the spell's printed Energy (R711) at
   * `otherIndex`.
   */
  | { op: "modifyMightByCost"; targetIndex: number; otherIndex: number; duration: Duration }
  /**
   * Stormbringer — "Deal damage equal to its Might to all enemy units at a
   * battlefield": the unit at `targetIndex`, read once as this resolves; the
   * battlefield at `atTargetIndex`.
   */
  | { op: "dealMightToEnemiesAt"; targetIndex: number; atTargetIndex: number }
  /** Mindsplitter — "They reveal their hand. Choose a card from it, and they discard that card." */
  | { op: "discardFromOpponentHand" }
  /**
   * Twisted Fate, Gambler — "reveal the top rune of your rune deck, then
   * recycle it", then by its domain: Fury deals 2 to the chosen enemy unit and
   * 1 to the other enemy units here, Mind draws 1, Order stuns the chosen unit.
   */
  | { op: "fateRune"; targetIndex: number }
  /** Bullet Time — "Pay any amount of [A] to deal that much damage to all enemy units at a battlefield." */
  | { op: "payXDamageAt"; battlefieldIndex: number }
  /** Its answer: the amount. */
  | { op: "dealXAt"; battlefieldId: CardId }
  /** Stealthy Pursuer — "I may be moved with it": to the chosen unit's new location. */
  | { op: "moveSourceWithUnit"; targetIndex: number }
  /** Highlander — "The next time it dies this turn, `instead`." */
  | {
      op: "grantDeathShield";
      targetIndex: number;
      instead: Effect;
      /**
       * Unlicensed Armory — "you may pay [Fury] to recall it exhausted
       * instead": the replacement applies only while this can be paid, and
       * paying it is part of what happens instead (`payCost`).
       */
      cost?: Cost;
    }
  /** A price paid as part of an effect, from the pool or else the runes (`payNow`). */
  | { op: "payCost"; cost: Cost }
  /**
   * Flame Chompers — "When you discard me, you may pay [Fury] to play me";
   * Immortal Phoenix — "…pay [1][Fury] to play me from your trash". The
   * trigger's own cost is the price (R383.3.b), so the card is played out of
   * the trash ignoring its cost (R356.1.b.1), to a place chosen as it does.
   */
  | { op: "playSourceFromTrash" }
  /**
   * Get Excited! — "Discard 1. Deal its Energy cost as damage to a unit at a
   * battlefield. (Ignore its Power cost.)" The discarded card's printed
   * Energy cost (R711), dealt to the chosen unit.
   */
  | { op: "discardThenDealCost"; targetIndex: number }
  /** Its answer: the card discarded. */
  | { op: "dealDiscardedCost"; targetIndex: number; from: CardId[] }
  /**
   * Shakedown — "Choose an enemy unit. Deal 6 to it unless its controller
   * has you draw 2." Asked of the unit's controller as this resolves, the
   * way Hard Bargain asks its spell's controller.
   */
  | { op: "damageUnlessDraw"; targetIndex: number; amount: number; draw: number }
  /** Its answer: one of the two named options. */
  | { op: "resolveDamageUnlessDraw"; targetIndex: number; amount: number; draw: number; drawOption: string }
  /**
   * Blind Fury — "Each opponent reveals the top card of their Main Deck.
   * Choose one and banish it, then play it, ignoring its cost. Then recycle
   * the rest." A unit is played as this resolves to a place you choose
   * (R355.2), a gear to your base; a spell is banished with a permission to
   * play it free, at any timing, with the next action (as Void Burrower's and
   * Rek'Sai's are). It stays its owner's card throughout (R56).
   */
  | { op: "revealOpponentsTopToPlay" }
  /** Its answer: the chosen card, and every card revealed. */
  | { op: "banishOpponentRevealedToPlay"; revealed: CardId[] }
  /** Its unit's place (R355.2), answered by battlefield id or the player's own for base. */
  | { op: "placeBanishedPlay"; cardId: CardId; legal: CardId[]; owner: PlayerId }
  /** Nami, Headstrong — "the next time you play a unit this turn, ready it and [Buff] it." */
  | {
      op: "nextUnitPlayedBonus";
      /** Sun Disc — "The next unit you play this turn enters ready" (no buff). */
      readyOnly?: true;
    }
  /**
   * Firelights' Hideout — "the next unit you play this turn has [Accelerate]".
   * A grant on the player, waiting for their next unit this turn (a unit
   * token played counts, R185.2.a); the keyword reaches that unit wherever it
   * is played from (`nextUnitGrantsFor`, layers.ts) and the unit keeps it.
   */
  | { op: "nextUnitKeyword"; keyword: Keyword }
  /** Ravenborn Tome — "The next spell you play this turn deals 1 Bonus Damage." */
  | { op: "nextSpellBonusDamage"; amount: number }
  /** Confront — "Units you play this turn enter ready." A player modifier for the turn. */
  | { op: "unitsEnterReadyThisTurn" }
  /**
   * Dazzling Aurora — "reveal cards from the top of your Main Deck until you
   * reveal a unit. Play it, ignoring its cost, and recycle the rest."
   */
  | { op: "revealUntilUnitPlay" }
  /**
   * Overt Operation — "For each friendly unit, you may spend its buff to
   * ready it." Which ones is chosen on resolution (R355.17), any number.
   */
  | { op: "spendBuffsToReady" }
  /** Its answer: the units whose buffs are spent. */
  | { op: "readyChosenSpendingBuffs"; legal: CardId[] }
  /** Friendship — "+1 [M] this turn for each of the following tags among your units". */
  | { op: "modifyMightPerTags"; targetIndex: number; tags: string[]; duration: Duration }
  /** Iascylla — "you may move an enemy unit to this battlefield" (the source's). */
  | { op: "pullEnemyHere" }
  /** Its answer. */
  | { op: "moveChosenHere"; battlefieldId: CardId; legal: CardId[] }
  /** Vex, Mocking — "you may move me to that battlefield": the chosen unit's. */
  | { op: "moveSourceToUnit"; targetIndex: number }
  /**
   * Tricksy Tentacles — "Move any number of enemy units with the same
   * controller and a total Might of 8 or less to a single location."
   */
  | { op: "moveUnitsWithin"; locationIndex: number; maxMight: number }
  /** Its answer. */
  | { op: "moveChosenWithin"; legal: CardId[]; maxMight: number; to: CardId }
  /** Green Father — "replace that battlefield with a Brush battlefield token" (R438). */
  | { op: "replaceWithBrush" }
  /** The Brush — "replace this with the battlefield it replaced". */
  | { op: "restoreBattlefield" }
  /**
   * Virtuoso — "you may banish it. Then, if there are four spells banished
   * with me, put each in its trash, channel 4 runes, and draw 1." `it` is the
   * spell that triggered it, still on the chain below the trigger: it is
   * marked here and banished once it has resolved (see `leaveChain`).
   */
  | { op: "banishSpellWithSource"; targetIndex: number }
  /** "Ready me" — a Legend (R107.4.c, its status lives on the player) or a permanent. */
  | { op: "readySelf" }
  /**
   * Rell, Magnetic — "you may play an Equipment with Energy cost no more than
   * [2], ignoring its cost, and attach it to me." R419.3's Limited Play out of
   * the hand, the Equipment chosen on resolution (R355.17), read as printed
   * (R711). R356.1.b.1 zeroes its cost.
   */
  | { op: "playEquipmentToSource"; maxEnergy: number }
  /** Its answer: the Equipment, played and attached to the source. */
  | { op: "takeEquipmentToSource"; legal: CardId[] }
  /**
   * Rumble, Hotheaded — "you may recycle another friendly unit to play a Mech
   * from your trash. Reduce its Energy cost by the Might of the unit you
   * recycled." The unit is the trigger's choice; its Might is read before it
   * leaves (R416), then a unit with `tag` is played from the trash for that
   * much less Energy.
   */
  | { op: "recycleToPlayTagged"; targetIndex: number; tag: string }
  /**
   * Void Hatchling — "If you would reveal cards from a deck, look at the top
   * card first. You may recycle it. Then reveal those cards." The answer to
   * the look: the top card to recycle, or none; then `then`, the reveal, runs
   * as it would have.
   */
  | { op: "peekThenReveal"; player: PlayerId; top: CardId; then: Effect }
  /**
   * Hextech Anomaly — "Pay any amount of [A] to [Add] that much Energy." The
   * amount is chosen on resolution, then paid the way Bullet Time's is: Power
   * in the pool first, then runes recycled for the rest.
   */
  | { op: "payXAddEnergy" }
  /** Its answer: the amount. */
  | { op: "addXEnergy" }
  /**
   * Card Sharp — "you … may play a Gold gear token". A "you may" partway
   * through an effect (not R383.3.a's first clause), asked as it resolves.
   */
  | { op: "youMay"; name: string; effect: Effect }
  /** Its answer: `effect` if the controller took `name`. */
  | { op: "youMayAnswered"; name: string; effect: Effect }
  /** Card Sharp — "**each opponent** may play a Gold": `effect` as the chosen player's. */
  | { op: "asChosenPlayer"; playerIndex: number; effect: Effect }
  /** Temporal Portal — "Give the next spell you play this turn [Repeat] equal to its cost." */
  | { op: "nextSpellRepeat" }
  /** The Grand Plaza — "you win the game" (R194.1): the controller wins outright. */
  | { op: "winGame" }
  /**
   * Hallowed Tomb — "return your Chosen Champion from your trash to your
   * Champion Zone if it is empty" (R108.3). The card noted at setup as the
   * player's Chosen Champion, and only while the zone holds nothing.
   */
  | { op: "returnChosenChampion" }
  /**
   * Sigil of the Storm — "recycle one of your runes" (R416.1.b): to the
   * bottom of its owner's rune deck. Chosen as this resolves; `targetIndex`
   * is the continuation's pick.
   */
  | {
      op: "recycleRune";
      chosen?: true;
      /**
       * Coalesced Energy — "recycle **all** your runes": every rune its
       * controller has on the board, with nothing to choose (R417.4).
       */
      all?: true;
      /**
       * Coalesced Energy — R417.5.a (2026-10-09): the order their owner has
       * chosen so far, the first named going under the deck first; the
       * answer in `context.answer` is the next one.
       */
      order?: CardId[];
    }
  /**
   * Altar of Blood — "its controller may pay [A][A][A] to … instead". The
   * price of a replacement, paid by the effect's controller as it applies:
   * Power in the pool first, then runes recycled (R416), as Bullet Time pays.
   */
  | { op: "payAnyPower"; amount: number }
  /**
   * Reckoner's Arena — "activate the conquer effects of units here". Raises
   * the event their "when I conquer" abilities answer (see triggers.ts).
   */
  | { op: "activateConquerHere" }
  /**
   * Vaults of Helia — "your non-token units cost [1] more to play this turn".
   * A modification whose subject is the controller *player*, riding the
   * modifier list so R317.2.c ends it, the way `grantFreeHide` does.
   */
  | { op: "modifyPlayer"; modification: Modification; duration: Duration }
  /**
   * Bard, Mercurial — "move any number of your units to an open battlefield".
   * The battlefield is the ability's choice; the units are chosen on
   * resolution, any number including none (R355.8).
   */
  | { op: "moveUnitsToBattlefield"; battlefieldIndex: number }
  /** Its answer. */
  | { op: "moveChosenTo"; battlefieldId: CardId; legal: CardId[] }
  /**
   * The Zero Drive — "[Deathknell] — Banish me", granted to the equipped unit:
   * the dead unit is banished from its owner's trash *with* the Zero Drive it
   * wore (R719.5 detached them), noted in `banishedWith`.
   */
  | { op: "banishWithEquipment"; gearName: string }
  /** The Zero Drive — "Play all units banished with this, ignoring their costs." */
  | { op: "playAllBanishedWithSource" }
  /**
   * Dr. Mundo, Expert — "recycle 3 from your trash". R416: the chosen cards go
   * to the bottom of the Main Deck. The owner chooses which; with no more
   * than `count` there, all of them go and nothing is asked.
   */
  | { op: "recycleFromTrash"; count: number }
  /** Its answer. */
  | { op: "takeTrashRecycled"; count: number }
  /**
   * Convergent Mutation — "This turn, increase its Might to the Might of
   * another friendly unit." R432.1 with the amount worked out now: the
   * difference, if the other unit is stronger, and nothing otherwise.
   */
  | { op: "raiseMightTo"; targetIndex: number; otherIndex: number; duration: Duration }
  /** Time Warp — "Take a turn after this one" (R734-738): an Additional Turn for the controller. */
  | { op: "takeExtraTurn" }
  /**
   * Promising Future — "Each player looks at the top 5 cards of their Main
   * Deck, chooses one, then recycles the rest." The player
   * does; R738's example has the chosen card banished, noted with the source
   * so `promisePlay` can find it. Run under `forEachPlayer`, the player is
   * the last of the targets: a resumed `seq` carries the earlier steps'
   * appended players along, so a fixed index would read a stale one.
   */
  | { op: "promiseLook"; count: number }
  /** Its answer. */
  | { op: "promiseChosen"; player: PlayerId; seen: CardId[] }
  /**
   * "Starting with the next player, each player plays those cards, ignoring
   * Energy costs." The player `forEachPlayer` appended last plays the card
   * noted for them.
   */
  | { op: "promisePlay" }
  /**
   * A spell played by `promisePlay`: its mode (R820.2), then its choices, asked
   * one filter at a time, then onto the chain (R738's second example has the
   * later player's spell resolve first).
   */
  | { op: "promiseCast"; player: PlayerId; cardId: CardId; chosen: CardId[]; mode?: number }
  /** A unit played by `promisePlay`: where it goes, its player's answer. */
  | { op: "promisePlace"; player: PlayerId; cardId: CardId; legal: CardId[] }
  /** Endless Riches — "banish your hand and trash" (R427): every card in the named zones. */
  | { op: "banishZones"; zones: ("hand" | "trash")[] }
  /**
   * Deadly Flourish — "When it dies this turn, play a Gold gear token
   * exhausted." A trigger granted to the target for the turn (as Siphoning
   * Strike's), its effect run for the player who granted it.
   */
  | { op: "grantDeathEffect"; targetIndex: number; effect: Effect }
  /** `effect` run with a fixed player as its controller (what a granted trigger owes its granter). */
  | { op: "asGranter"; player: PlayerId; effect: Effect }
  /** The Boss's price, paid as its replacement applies: the cost, and exhaust the Legend. */
  | { op: "payLegendCost"; cost: Cost }
  /** The Boss — "spend its buff". */
  | { op: "removeBuff"; targetIndex: number }
  /**
   * Deathgrip — "Kill a friendly unit to give +[M] equal to its Might to
   * another friendly unit this turn." The Might is read before the kill and
   * given only if the kill went ahead (R359.3.e.14.b names this card: a death
   * that was replaced gives nothing).
   */
  | {
      op: "killToGiveMight";
      killIndex: number;
      targetIndex: number;
      duration: Duration;
      /** Mordekaiser, Twice Slain's question answered (in `context.answer`), as on `kill`. */
      replacementAsked?: true;
    }
  /** Grandmaster at Arms — "Attach [a chosen] Equipment … to a unit you control". */
  | { op: "attachGear"; gearIndex: number; unitIndex: number }
  /**
   * Elder Dragon — "choose up to one enemy unit at each location. Deal 1 to
   * them." Asked one location at a time as it resolves (mechanic-survey.md),
   * then dealt to all of them at once.
   */
  | { op: "damageOnePerLocation"; amount: number }
  /** Its answer: `locations` still to ask about, `picked` so far. */
  | { op: "damageOnePerLocationPick"; amount: number; locations: Location[]; picked: CardId[] }
  /**
   * Call to Battle — "Then, choose an opponent. They move a unit they control
   * to the same battlefield." The chosen player picks the unit as this resolves.
   */
  | {
      op: "playerMovesOwnUnit";
      playerIndex: number;
      /** The chosen battlefield. Unread with `toSource`. */
      battlefieldIndex?: number;
      /**
       * Angler Wyrm — "They must move a unit they control **to my
       * battlefield**": the battlefield the source stands at as this
       * resolves. In a base it has none, and nothing moves.
       */
      toSource?: true;
    }
  /**
   * Its answer. `picked`: Gravity Field — the unit already named, while the
   * mover is asked whether to pay to move it there (R204.4.c); the answer
   * to that question then arrives on `context.answer`.
   */
  | { op: "movePickedTo"; legal: CardId[]; battlefieldId: CardId; mover: PlayerId; picked?: CardId }
  /**
   * Disposal Order — "Choose up to 3 cards from opponents' trashes. Their
   * owners recycle them." Picked one at a time; R416.1 sends each to the
   * bottom of its owner's Main Deck.
   */
  | {
      op: "recycleFromOpponentTrashes";
      count: number;
      /** Forge of the Future — "Recycle up to 4 cards from **trashes**": yours too. */
      anyTrash?: true;
    }
  /** Its answer. */
  | { op: "takeOpponentTrashRecycle"; count: number; anyTrash?: true }
  /**
   * Stare Down — "Move all enemy units at that battlefield with less Might
   * than the chosen unit to their base." Might read as it resolves (R710).
   */
  | { op: "sendWeakerEnemiesHome"; unitIndex: number; battlefieldIndex: number }
  /**
   * Blighted Battleaxe — "unattach this and deal 4 to me", written on the
   * Equipment but appended to its unit (R718.3), so the ability's source is the
   * unit. "This" is the attached Equipment of that name (R716's detach).
   */
  | { op: "detachNamedFromSource"; name: string }
  /**
   * Ancient Henge — "Pay any amount of Energy to [Add] that much [A]." The
   * amount is chosen as it resolves; the Energy comes from the pool, then from
   * exhausting ready runes (R164.2), and the Power added is Universal
   * (R163.2.b), which is what [A] stands for.
   */
  | { op: "payXEnergyAddPower" }
  /** Its answer: the amount. */
  | { op: "takeXEnergyAddPower"; most: number }
  /**
   * Here to Help — "You may play a unit from hand to a battlefield you
   * control, reducing its cost by [3]." R419.3's play as part of a
   * resolution: the unit and the battlefield are chosen as it resolves, and
   * R356's pipeline prices it with the reduction (R356.4).
   */
  | { op: "playUnitFromHandTo"; reduceEnergy: number }
  /** Its answer: the unit. */
  | { op: "takeHandPlay"; legal: CardId[]; reduceEnergy: number }
  /** Its answer: the battlefield. */
  | { op: "placeHandPlay"; cardId: CardId; legal: CardId[]; reduceEnergy: number }
  /**
   * Its last answer: whether to pay the unit's optional additional cost
   * ([Accelerate], "you may pay ... as an additional cost"), which R356.2.b
   * offers on any play, a play made by an effect included (R419.3).
   */
  | { op: "payHandPlayExtra"; cardId: CardId; battlefieldId: CardId; reduceEnergy: number }
  /**
   * R419.3.b — a card an effect plays goes through "all steps of Play as
   * normal", and R355.1.a puts the choice of an optional additional cost
   * ([Accelerate], "you may pay … as an additional cost") among them;
   * R356.1.b.3's example is a unit played "ignoring its costs" whose
   * controller still pays its Accelerate. The answer to that question: it is
   * noted in `context.playExtras`, and `then` (the effect that was about to
   * play the card, with the answer it had been given) runs again.
   */
  | { op: "playExtraAnswered"; cardId: CardId; then: Effect; answer?: CardId[] }
  /**
   * Kato the Arm — "give a friendly unit my keywords and +[M] equal to my
   * Might this turn." Both read off the source as this resolves (R477.3.b
   * snapshots the Might), and the keywords keep their values (R807.2).
   */
  | { op: "lendKeywordsAndMight"; targetIndex: number; duration: Duration }
  /**
   * Akshan, Mischievous — "move an enemy gear to your base. You control it
   * until I leave the board. If it's an Equipment, attach it to me."
   */
  | { op: "stealGear"; targetIndex: number }
  /**
   * Strike Down — "Then detach an Equipment from it." The unit is the target;
   * which of its Equipment is asked as this resolves when it has several
   * (R716).
   */
  | { op: "detachOneFrom"; targetIndex: number }
  /**
   * Dancing Grenade — "Deal 2 to a unit. Its controller may play this spell
   * again for [A]. If they do, this deals 1 additional Bonus Damage for each
   * time this spell has dealt damage this turn." `again` marks a replay, the
   * only one the bonus applies to.
   */
  | { op: "dancingGrenade"; amount: number; targetIndex: number; again?: true }
  /** Its answer: `player` named a unit to replay it at, or declined. */
  | { op: "grenadeAgain"; amount: number; player: PlayerId; legal: CardId[] }
  /** A deal of Dancing Grenade's that stopped to ask (R372): `resumed`, and then whether it hit. */
  | { op: "grenadeDealt"; resumed: Effect; targetId: CardId; amount: number; player: PlayerId }
  /** The resumed half of `eachOpponentChooses`: `chooser` has answered. */
  /**
   * Albus Ferros — "spend any number of buffs. For each buff spent, `each`."
   * R701–705: a buff is spent by removing it, so the friendly buffed units are
   * offered, any number of them (R355.8 includes none), and `each` runs once
   * per buff spent with the spender's controller as "you".
   */
  | { op: "spendBuffsFor"; each: Effect }
  /** Its answer: the units whose buffs are spent. */
  | { op: "spendChosenBuffs"; legal: CardId[]; each: Effect }
  /**
   * Baited Hook — "Kill a friendly unit. Look at the top 5 cards of your Main
   * Deck. You may banish a unit from among them that has Might up to 1 more
   * than the killed unit and play it, ignoring its cost. Then recycle the
   * rest." The killed unit's Might is noted before the kill (R323.4).
   */
  | { op: "killThenRevealBanishPlay"; targetIndex: number; count: number; plusMight: number }
  /**
   * Divine Judgment — "Each player chooses 2 units, 2 gear, 2 runes, and 2
   * cards in their hands. Recycle the rest." Run per player by
   * `forEachPlayer`; the player at `playerIndex` chooses their own.
   */
  | { op: "keepChosenRecycleRest"; playerIndex: number; keep: number }
  /** Its continuation: `kinds` still to choose from, `kept` what was chosen so far. */
  | {
      op: "keepChosenNext";
      player: PlayerId;
      keep: number;
      kinds: ("unit" | "gear" | "rune" | "hand")[];
      kept: CardId[];
      /** The pool the pending answer chose from, when one is pending. */
      pool?: CardId[];
    }
  /**
   * King's Edict — "each other player chooses a unit **you don't control**
   * that hasn't been chosen for this spell. Kill those units." The player at
   * `playerIndex` picks among units the caster does not control; each is
   * killed as it is chosen, which is what keeps it from being chosen again.
   */
  | { op: "killChosenNotYours"; playerIndex: number }
  | { op: "opponentChose"; options: { name: string; effect: Effect }[]; chooser: PlayerId; rest: PlayerId[] }
  /**
   * Altar of Memories — "put a card from your hand on the top or bottom of
   * your Main Deck". The card, then the end, both chosen on resolution.
   */
  | { op: "putFromHandOnDeck" }
  /** Its first answer: the card. */
  | { op: "putChosenOnDeck"; legal: CardId[] }
  /** Its second answer: "top" or "bottom". */
  | { op: "placeOnDeck"; cardId: CardId }
  /**
   * Azir, Sovereign — "you may move any number of your token units to this
   * battlefield": chosen on resolution, to the source's battlefield.
   */
  | { op: "moveFriendlyTokensHere" }
  /** Its answer. */
  | { op: "moveChosenTo"; legal: CardId[]; battlefieldId: CardId }
  /**
   * R420.4.a — the last step of a spell's resolution, so what follows a question
   * the spell asked is still before it (`seq` carries it through the pause).
   */
  | { op: "spellCompleted"; player: PlayerId; cardId: CardId; from?: PlaySource; spentEnergy?: number }
  /**
   * Riven, Broken Blade — "Spend my buff to ..." that is not the first part of
   * the ability's effect: a cost within instructions, paid as it resolves
   * (R383.3.b; Radiance FAQ, 2026-10-26, item 8). With no buff by then, `then`
   * does not happen.
   */
  | { op: "spendOwnBuffThen"; then: Effect }
  /**
   * Guards! — "You may pay [Order] to ready it." A payment offered while the
   * effect resolves, rather than a cost of playing it. R444.2.c lets the
   * player add resources while the question is open. `onNewestToken` aims
   * `then` at the token this resolution made last ("it").
   */
  | { op: "mayPayThen"; cost: Cost; then: Effect; onNewestToken?: true }
  /** Its answer: the source to pay, or `NO_TARGET` to decline. */
  | { op: "paidThen"; cost: Cost; then: Effect; targets: CardId[] }
  /**
   * Vanguard Armory — "Play three 1 [M] Recruit unit tokens. (You may play
   * them to different locations.)" R185.2.a plays a token like a card of its
   * type, so each goes where R355.2 lets a unit be played: its controller's
   * base or a battlefield they control. Asked one token at a time.
   */
  | { op: "createTokensAtChosen"; token: TokenKind; count: number; /** R184.1 — Sprite Burst's "ready". */ ready?: true }
  /**
   * Rally the Troops — "When a friendly unit is played this turn, buff it."
   * Leaves `ability` on the controller for `duration`, watched like any
   * printed trigger and named by this card on the chain.
   *
   * `times`: Fanfare — "**The next three times** you play a unit this turn,
   * draw 1." R383.1's "the [Nth] time" trigger, which stops triggering once
   * it has triggered that many times (tallied per grant in `harvestTriggers`).
   */
  | { op: "grantPlayerTrigger"; ability: TriggeredAbility; duration: Duration; times?: number };

export type AbilityCost =
  | { kind: "exhaustSelf" }
  | { kind: "recycleSelf" }
  /** Emperor's Dais — "you may pay [1] and…". R383.3.b makes it a base cost. */
  | {
      kind: "pay";
      cost: Cost;
      /**
       * Bashful Bloom — "This ability costs [1] less for each friendly unit
       * with [Temporary]." Energy only, and never below zero.
       */
      lessPerFriendly?: Keyword;
      /** Frostcoat Mother — "costs [1] less for each rune you control". */
      lessPerRune?: true;
      /**
       * Hextech Gauntlets — "This ability's Energy cost is reduced by the
       * Might of the unit you choose": the unit at this position among the
       * ability's targets. Energy only, and never below zero (R356.4).
       */
      lessByMightOfTarget?: number;
      /**
       * Baccai Sandspinner — "This ability costs [3] less if you control 4 or
       * fewer runes." Energy only, never below zero, asked as it is paid.
       */
      lessIf?: { when: Condition; energy: number };
    }
  /**
   * R728–733 — "Spend 3 XP, [exhaust]: Draw 1." XP is a plain number on the
   * player, so spending it is a cost like any other: unaffordable if the
   * player is short, and gone once paid.
   */
  | { kind: "spendXP"; amount: number }
  /**
   * R701–705 — "Spend my buff: give me +4 [M] this turn." A buff is a binary
   * status on the permanent, so spending it is removing it.
   */
  | { kind: "spendBuff" }
  /**
   * R442 — "Disempower me, [1]: …". R442.1.a means an unempowered source
   * cannot pay it, which as a *cost* is a refusal rather than a no-op.
   */
  | { kind: "disempowerSelf" }
  /**
   * A cost that names something to *choose*: "kill a friendly unit", "you may
   * exhaust a friendly unit", "spend a buff", "discard 1".
   *
   * R355.1 puts every Relevant Choice at the *start* of playing a card, which
   * is the moment the action is submitted — so the choice rides in the action
   * beside `targets` rather than suspending the play to ask. Nothing about
   * finalization has to stop, which is why this needed no new machinery: a
   * chosen card reaches `payAbilityCost` the way a target reaches an effect.
   *
   * A *triggered* ability is the exception. R383.3.b makes a cost at the
   * front of its effect its base cost, but the engine finalizes a trigger on
   * its own and there is no action to ride in. Its controller is asked with a
   * `chooseCost` decision instead (see `payTriggerCosts`), and the answer is
   * kept on the chain item (`costChoices`).
   *
   * R422.3 — "When Discarding is listed as a Cost, then the Action must be
   * able to be completed for the cost to be paid." Unlike R422.4's effect,
   * which discards as many as it can, a cost of Discard 2 with one card in
   * hand simply cannot be paid. The same holds for every verb here.
   */
  | {
      kind: "chosen";
      /**
       * R412 Kill, R414 Exhaust, R422 Discard, R56 return to owner's hand, and
       * R701–705's spending of a Buff. The verb also carries its own
       * requirement — R414.1.b will not exhaust what is already exhausted, and
       * an unbuffed unit has no buff to spend — which is the game action's
       * business rather than the filter's.
       */
      /** `banish`: Iron Revenant — "Banish a unit or gear from your trash" (R427). */
      does: "kill" | "exhaust" | "spendBuff" | "returnToHand" | "discard" | "recycle" | "banish";
      /**
       * What may be chosen. Omitted means the controller's hand, which is a
       * different search from the board and the only pool a Discard uses.
       */
      from?: TargetFilter;
      /**
       * Last Rites — "Recycle 2 cards **from your trash**". A third pool: not
       * the board, which `from` searches, and not the hand, which is the
       * default. R416.1 sends them to the bottom of the Main Deck.
       */
      fromTrash?: true;
      /** Assembly Rig — "Recycle **a unit** from your trash": only this type there. */
      trashType?: CardType;
      /** Iron Revenant — "a unit **or gear** from your trash": a second type `trashType` admits. */
      orTrashType?: CardType;
      /** Mel, Defiant Soul — "Discard **a spell**": only cards of this type in hand. */
      handType?: CardType;
      /**
       * "Kill *any number of* friendly units" — Commander Ledros, Kraken
       * Hunter. R355.8 makes zero a legal answer to "any number", so this is
       * not the same as a count the player happens to be able to meet.
       */
      count: number | "any";
      /**
       * Kraken Hunter — "Reduce my cost by [Body] **for each** buff you spend."
       * Only meaningful as an additional cost of playing a card: each object
       * named earns this much off the play's total (R356.4).
       */
      reducePlayCost?: Partial<Cost>;
      /**
       * Atakhan — "If you do, I cost [1] less for each Energy it costs and
       * [Order] less for each Power it costs": each object named earns its
       * own printed cost (R711, read as it was chosen) off the play — its
       * Energy, and its Power pips as Power of this domain.
       */
      reduceByItsCost?: Domain;
    }
  /**
   * "You may exhaust your legend as an additional cost." R107.4.c — the
   * Champion Legend has no permanent, so its exhausted state lives on the
   * player, which is also why this is not `exhaustSelf` on another source.
   * R355.10.g (2026-10-09) — with more than one legend (Neeko, Blending In)
   * the payer chooses which: the play or activation's `exhaustLegend`.
   */
  | {
      kind: "exhaustLegend";
      /**
       * Starry-Eyed Songstress — "exhaust **me**", printed on a legend: that
       * legend and no other pays (`legendSpellCost` sets it).
       */
      legend?: CardId;
    }
  /**
   * R187.5 — the Gold token's "Kill this, [E]: [Add] [A]". R412's kill of the
   * source itself, so a death replacement or a Deathknell sees it as one.
   */
  | { kind: "killSelf" }
  /**
   * Ravenbloom Prefect — "you may **banish me** to banish it". R383.3.b makes
   * a cost following the "you may" the triggered ability's base cost.
   */
  | { kind: "banishSelf" }
  /**
   * Shadow Order Disciple — "you may **[Burn 1]** to give me +1 [M] this
   * turn". R440.3.a: "A player must Burn cards when instructed to do so by
   * game effects **or costs**", and R440.4's Burn Out applies the same way.
   */
  | { kind: "burn"; count: number };

/** Recorded from the card, but not yet enforced — that needs the chain. */
export type AbilityTiming = "reaction" | "action" | "default";

/**
 * One arm of a "Choose one —". A mode is an effect *plus its own choices*:
 * Rocket Barrage's two are "deal 4 to a unit in a base" and "kill a gear",
 * which want different things, so the targeting travels with the mode rather
 * than sitting on the ability.
 */
export interface Mode {
  effect: Effect;
  targeting?: Targeting;
  /**
   * Riven, Broken Blade — "choose one … — **Spend my buff to** [Stun] an
   * enemy unit." R355.10.c.1 names "[do X] to [do Y]" a cost within an
   * instruction, and R383.3.b makes a cost at the beginning of a triggered
   * ability's effect its base cost: this arm's cost, owed only when this arm
   * is the one taken (R355.3 chooses the arm first), and paid with the
   * ability's own `costs` as it finalizes (R383.3.b.1). An arm whose cost
   * can't be paid can't be finalized, so it is not offered. Read for a
   * triggered ability's modes only; no spell in the pool prints one.
   */
  costs?: AbilityCost[];
}

export interface ActivatedAbility {
  kind: "activated";
  /** Arcane Shift — "Banish this": the spell goes to banishment, not the trash. */
  banishThis?: true;
  timing: AbilityTiming;
  costs: AbilityCost[];
  /** Ignored when `modes` is present — the chosen mode supplies it instead. */
  effect: Effect;
  /**
   * "Choose one — A. [or] B." R820.2 makes the choice one of the Relevant
   * Choices made as the card is played, alongside targets, not something asked
   * on resolution.
   */
  modes?: Mode[];
  /**
   * Curtain Call — "Choose one **you haven't already chosen**". Only bites
   * when a [Repeat] gives one play more than one execution (R820.2.a).
   */
  distinctModes?: true;
  /**
   * Encore — "**Choose two** —". Each execution takes this many different
   * arms, chosen as the spell is played (R355.1, like a single mode), and
   * they run in printed order (R158.1: top to bottom). The play's `modes`
   * then carries this many entries per execution, strictly increasing within
   * each group. Absent is "Choose one".
   */
  chooseModes?: number;
  /**
   * Udyr, Wildman — "Choose one **you've not chosen this turn**": each arm
   * may be taken once per turn across separate activations, tallied on
   * `triggeredThisTurn` and cleared as each turn opens.
   */
  modesOncePerTurn?: true;
  /**
   * R355.5 — a spell's own choices, made as it is played. Absent means the
   * ability chooses nothing, which is not the same as choosing zero things:
   * R355.8 only demands valid choices exist for what is actually asked for.
   */
  targeting?: Targeting;
  /**
   * R827.1.c.1 — "Play only if not Empowered." A printed restriction on
   * *playing* the ability rather than on what it does, so `legalActions` stops
   * offering it once it no longer holds.
   */
  when?: Condition;
  /**
   * "Use only once per turn." R383.3.e keeps the same kind of tally for
   * triggered abilities; this is the activated half, counted against the same
   * `triggeredThisTurn` record and cleared as each turn opens.
   */
  usesPerTurn?: number;
  /**
   * Black Market — "Each player may use this ability once on their turn
   * (even if they don't control this battlefield)." On a battlefield: any
   * player may activate it, and the one who does controls it (R190.6.c).
   */
  anyPlayer?: true;
}

/**
 * R477 — a continuous effect that modifies characteristics rather than doing
 * anything when it resolves. Passives never go on the chain; they are read
 * live by the layer pipeline, so removing the source removes the effect.
 */
export interface PassiveAbility {
  kind: "passive";
  scope: PassiveScope;
  /**
   * A condition on the *source* rather than on what it affects: "While I'm
   * at a battlefield, …" (Mageseeker Warden). `condition` asks each subject.
   */
  sourceAt?: "battlefield";
  /** Rage Amplifier — "If **I'm** [Empowered], …": a condition on the source, not the subject. */
  sourceEmpowered?: true;
  condition?: PassiveCondition;
  /**
   * Ambessa — "I can't be dealt damage *unless* I'm in combat". The rules
   * write several continuous effects as an exception rather than a condition,
   * and negating one is not the same as stating the opposite: "unless I'm in
   * combat" and "while I'm not attacking" differ for a defender.
   */
  unless?: PassiveCondition;
  modification: Modification;
}

/**
 * R355.2.b / R822.1.d — rules text that widens where a unit may be played.
 * Separate from PassiveAbility because it is read off a card in hand, which
 * the R477 layer pipeline never sees.
 */
export interface PlayPermissionAbility {
  kind: "playPermission";
  permission: PlayPermission;
  /**
   * Miss Fortune, Buccaneer — "Friendly units may be played to open
   * battlefields": granted from the board to every unit its controller plays.
   */
  forFriendlyUnits?: true;
}

/**
 * R812 — Noxus Hopeful's "[Legion] — I cost [2] less". Like a play permission,
 * this is read off a card in hand and so never reaches the R477 pipeline.
 */
export interface CostModifierAbility extends CostModifier {
  kind: "costModifier";
}

/**
 * R356.2 — Pyke, Dockside Butcher's "You may pay [Fury] as an additional cost
 * to play me"; Rampage's "As you play this, you may pay [Body]…". Read off the
 * card in hand, like the other two non-resolving ability kinds.
 */
export interface AdditionalCostAbility {
  kind: "additionalCost";
  /** R356.2.b.1 — the word "may". Absent makes it mandatory (R356.2.a.1). */
  optional?: true;
  /** Crescent Guardian — "**If you've played a spell this turn**, you may pay …". */
  when?: Condition;
  /**
   * Wallop — "you may spend a buff as an additional cost. **If you do, ignore
   * this spell's cost.**" R356.1.b.1's zeroed base cost, only when paid.
   */
  ignoresBaseCost?: true;
  /**
   * R356.2 does not say "resources": the pool prints "you may discard 1", "you
   * may spend 3 XP", "you may exhaust your legend" as additional costs. So this
   * is what an ability costs generally, like [Repeat]'s and [Flow]'s.
   */
  costs: AbilityCost[];
  /**
   * Starry-Eyed Songstress — "As an additional cost to play **a spell**, you
   * may exhaust me and three friendly units to reduce the cost of that spell
   * by [2]." Printed on a Legend, which is never played (R107.4), so it is
   * not a cost of playing its own card: it is offered on every spell its
   * controller plays (`legendSpellCost`, costing.ts), paid or not on its own
   * (the play action's `payLegend`), apart from the spell's own optional
   * costs.
   */
  forSpells?: true;
  /** Starry-Eyed Songstress — "to reduce the cost of that spell by [2]": a discount (R356.4) earned by paying. */
  reduce?: Partial<Cost>;
  /**
   * Chronobreak — "As an additional cost to play this, pay any amount of
   * Power." R356.2.a: a mandatory additional cost, its amount the player's
   * choice as the spell is played (R355.1), carried by the play action's
   * `payX` and paid as that much Power of any Domain ([A] each). The spell's
   * effect reads the amount back (`EffectContext.paidX`).
   */
  anyAmountOfPower?: true;
}

/**
 * R820 — "[Repeat] [Cost]". R820.1.d makes it short for "You may pay [Cost] as
 * an additional cost as you play this. If you do, execute the instructions of
 * this chain item one additional time during resolution."
 *
 * Its own ability kind rather than an `additionalCost` with a flag, because
 * R820.1.c.2 makes several of them independent of each other: Curtain Call
 * prints three, each payable on its own, and R820.1.c.3 caps each at one
 * payment. Which subset was paid is therefore the answer, not a count.
 *
 * R820.4 makes it a *characteristic*, so this entry is only how a card
 * declares its printed instances: `characteristicsOf` collects them into
 * `costKeywords`, where a granted one is indistinguishable from a printed one.
 */
export interface RepeatAbility {
  kind: "repeat";
  /**
   * R820.1.c.2 — "costs may include both resource costs and non-resource costs",
   * so this is a list of `AbilityCost` rather than a bare `Cost`. Square Up's
   * "[Repeat] — Discard 1" is the printed case.
   */
  costs: AbilityCost[];
}

/**
 * R829 — "[Flow] [Cost]". R829.1.b makes it short for "You may play this from
 * your trash for its flow cost. Then banish it."
 *
 * A passive that widens where the card may be played from, so it is read off
 * the card in hand — or rather, off the card in the *trash* — like the other
 * non-resolving kinds. R829.1.c.3 allows several with different costs, which
 * is why `playZonesFor` hands back a list.
 */
export interface FlowAbility {
  kind: "flow";
  /** R829.1.c.1 — an Alternate Cost: it replaces the base cost, not adds to it. */
  /**
   * R829.1.c.2 — "costs may include both resource costs and non-resource costs",
   * so this is a list of `AbilityCost` rather than a bare `Cost`. Square Up's
   * "[Repeat] — Discard 1" is the printed case.
   */
  costs: AbilityCost[];
}

/**
 * R827 — "[Empower] [Cost]". R827.1.c.1 makes it short for "[Cost]: Empower
 * this. Play only if not Empowered."
 *
 * Its own ability kind rather than a keyword, for the same reason [Repeat] and
 * [Flow] are: the value it carries is a `Cost`, and the layer system grants
 * keywords whose values are numbers. R827.3 makes several of them "equivalent
 * to multiple activated abilities", so a card may carry more than one.
 */
export interface EmpowerAbility {
  kind: "empower";
  /**
   * R827.1.c.2 — "costs may include both resource costs and non-resource costs",
   * so this is a list of `AbilityCost` rather than a bare `Cost`. Square Up's
   * "[Repeat] — Discard 1" is the printed case.
   */
  costs: AbilityCost[];
  /**
   * Kayle, Justified — "I can be [Empowered] up to three times." Overrides
   * R827.1.c.1's "only if not Empowered": playable while Empowered fewer
   * times than this.
   */
  upTo?: number;
}

/**
 * R356.3 / R356.4 — an ability on the *board* that changes what *other* cards
 * cost, as opposed to `CostModifierAbility`, which a card carries about
 * itself. Helm of Suppression's "opponents' spells cost [1] more", Vaults of
 * Helia's "your non-token units cost [1] more to play this turn".
 *
 * It has to sit outside the layer pipeline for the same reason cost
 * modification does (ROADMAP §3b): the cards it reaches are in a hand, and
 * R711 reads anything off the board on printed values alone. So this is swept
 * from the board when a cost is asked for, rather than applied to a permanent.
 */
export interface CostAuraAbility {
  kind: "costAura";
  /** Whose cards it reaches, relative to the ability's own controller. */
  affects: "friendly" | "enemy" | "any";
  /** Narrowed to some of them. Absent reaches every card. */
  match?: {
    type?: CardType;
    keyword?: Keyword;
    /** Vaults of Helia — "your **non-token** units". */
    nonToken?: true;
    /** Irelia, Graceful — "Your spells **that choose me**". */
    choosingSource?: true;
    /** Stargazer — "Spells with [Flow] you play **from your trash**". */
    flowFromTrash?: true;
    /** Herald of Scales — "Your **Dragons'** Energy costs": a printed tag (R133.8, R711). */
    tag?: string;
    /**
     * Ornn's Forge — "the **first** friendly non-token gear played each
     * turn": only while the player has finalized no matching card yet this
     * turn (R812.1.c's list, which every play records).
     */
    firstEachTurn?: true;
    /**
     * Sandswept Tomb — "Each spell that chooses one or more units **here**
     * that are friendly to it": the play's own targets (R355.5) include a
     * unit at the source battlefield its controller controls.
     */
    choosingFriendlyHere?: true;
    /**
     * Not a card being played but an *activated ability*, priced as it is
     * activated: Piltovan Forge's "friendly **gear** activated ability"
     * (`gear`) and Risen Altar's "[Empower] costs of your units **here**"
     * (`empowerHere`, R827). `costAurasFor` never matches these against a
     * card; `abilityCostDiscount` reads them.
     */
    abilityOf?: "gear" | "empowerHere";
    /** Hunters' Circle — "the first **unit or gear**": a second type that also matches. */
    orType?: CardType;
    /**
     * Hunters' Circle — "For each player, the first unit or gear they play
     * **here on their turn**": the play's destination is this battlefield,
     * it is that player's turn, and they have played no unit or gear here yet
     * this turn (the `playedAt:<battlefield>:<player>` tally, tasks.ts).
     */
    firstHereOnOwnTurn?: true;
  };
  /** R356.3 — applied before reductions, and never below zero. */
  increase?: Partial<Cost>;
  /** R356.4 — applied after increases. */
  reduce?: Partial<Cost>;
  /**
   * Irelia, Graceful — "cost [1] **or** [A] less": `reduce` names both, and
   * one is taken: the Energy whenever the cost has any, the [A] otherwise.
   * Without this, `reduce` takes every component it names ("[1][A] less").
   */
  either?: true;
  /** Vex, Cheerless — "…less, **to a minimum of [1]**". R356.4.e: this discount's floor only. */
  minimum?: Partial<Cost>;
  /** "While I'm in a showdown", "if this is [Empowered]". Absent means always. */
  when?: Condition;
  /**
   * R190.6.b — a battlefield's aura whose text names no "you" (Mystic Vortex,
   * Sandswept Tomb) applies while the battlefield is uncontrolled too. Absent,
   * R190.6.d keeps an uncontrolled battlefield's aura silent, the same opt-in
   * a triggered ability makes with `TriggeredAbility.uncontrolled`.
   */
  uncontrolled?: true;
  /**
   * Orianna, Mechanical Marvel — "**Once each turn**, while I'm at a
   * battlefield, you may pay [1][A] less to play a gear." R383.3.e's
   * allowance for a discount: spent by the first play it reaches that has a
   * cost to reduce (`consumeDiscount`), tallied under `<source>#<index>`.
   */
  oncePerTurn?: true;
  /**
   * Orianna, Mechanical Marvel — "you **may** pay [1][A] less": a discount the
   * player may pass up, one of R355.1's choices made as the card is played.
   * Taken unless the play action says `declineDiscount`; a play that declines
   * it leaves a once-each-turn allowance unspent for a later card.
   */
  optional?: true;
}

/**
 * Kai'Sa, Rebel — "While I'm in a showdown, your spells have [Reaction]." A
 * board ability granting a *timing* keyword (R813 [Reaction], R806 [Action])
 * to cards being played, swept from the board as the play's timing is asked
 * (`timingGrantsFor`, costing.ts) for the reason `KeywordAuraAbility` is: R711
 * reads a card off the board on printed values. Read by `playSpell`.
 */
export interface TimingAuraAbility {
  kind: "timingAura";
  affects: "friendly" | "enemy" | "any";
  match?: { type?: CardType };
  keyword: "reaction" | "action";
  when?: Condition;
}

/**
 * Syndra, Transcendent — "While I'm in a showdown, your spells have [Repeat]
 * [2][Chaos]." A board ability granting a *keyword* to cards that are not
 * permanents, which is the mirror of `CostAuraAbility` and exists for the same
 * reason: R711 reads anything off the board on printed values, so the board is
 * swept when the question is asked rather than the card being modified.
 *
 * Cost-valued keywords only. A plain keyword granted to a card in a hand has
 * no printed card asking for it.
 */
export interface KeywordAuraAbility {
  kind: "keywordAura";
  affects: "friendly" | "enemy" | "any";
  match?: { type?: CardType; nonToken?: true };
  keyword: "repeat" | "flow" | "empower";
  costs: AbilityCost[];
  when?: Condition;
}

/**
 * A restriction whose subject is *not* a permanent — a player, a battlefield,
 * or a spell on the chain. The mirror of `CostAuraAbility`, and off the layer
 * pipeline for the same reason: R711 reads anything off the board on printed
 * values, so the board is swept when the question is asked rather than the
 * subject being modified.
 *
 * The permanent-subject half lives in `layers.ts` as a `Restriction`, because
 * a permanent *is* in the pipeline. Ten cards are here and seven are there,
 * and the split is exactly R711's line.
 */
export interface BoardRestriction {
  what:
    /** Tianna Crownguard, Forgotten Monument. */
    | "score"
    /** Brynhir, Lilting Lullaby, Fallen Feline, Mageseeker Warden, Rockfall Path. */
    | "play"
    /** Mel, Newly Awakened — "your spells and abilities can't be countered". */
    | "beCountered"
    /**
     * Noxus Saboteur — "Your opponents' [Hidden] cards can't be revealed
     * here." R421.4 is the only thing in the game that reveals a facedown
     * card, so this forbids that and nothing else.
     */
    | "beRevealed";
  /**
   * Whose action it forbids, relative to this ability's own controller.
   * R190.6.d is why that matters for a battlefield: an uncontrolled one has no
   * "you", so an aura that names a side contributes nothing there — but
   * Rockfall Path's "Units can't be played here" names no side and applies
   * whoever holds it.
   */
  affects: "friendly" | "enemy" | "any";
  /** "…*here*" — only at the source's own battlefield. */
  here?: true;
  /** Fallen Feline — "…spells with that name"; Rockfall Path — "Units…". */
  match?: {
    type?: CardType;
    name?: string;
    /** Fallen Feline (VEN) — "spells with **that** name": the one its source named. */
    sourceNamedSpell?: true;
  };
  /**
   * Mageseeker Warden — "opponents can only play units to *their base*", which
   * forbids everywhere else rather than everywhere.
   */
  exceptToBase?: true;
  /**
   * Tianna Crownguard (erratad) — "opponents can't **gain** points": every
   * point, not only those scored by holding or conquering.
   */
  anyPoints?: true;
  /** Forgotten Monument — "…until their third turn". */
  untilTurn?: number;
}

export interface RestrictionAuraAbility extends BoardRestriction {
  kind: "restrictionAura";
  /** "While I'm at a battlefield", "[Empowered]". Absent means always. */
  when?: Condition;
}

/**
 * R369.3 — "I enter ready", and the conditional forms of it. Read off a card
 * in hand like the other non-resolving kinds, because it has to be known
 * before the permanent exists.
 */
export interface EntryReplacementAbility extends EntryReplacement {
  kind: "entryReplacement";
}

/**
 * R369 — a replacement effect that intercedes in another object's event.
 * Soraka, Wanderer: "If another unit you control here would die, if it has
 * less Might than me, instead heal it, exhaust it, and recall it."
 */
export interface ReplacementAbility extends DeathReplacement {
  kind: "replacement";
  /** Only deaths so far; damage is the next chokepoint. */
  on: "dies";
}

/**
 * Swift Scout — "You may pay [1] to hide a card with [Hidden] instead of [A]."
 * An alternative to R811.1.b's Hide cost rather than a discount on it: the
 * Hide action chooses it (`alternativeCost`), and `hide` reads it off the
 * player's Legend, which is the only card in the pool that prints one.
 */
export interface HideCostAbility {
  kind: "hideCost";
  cost: Cost;
}

/**
 * Ezreal, Prodigy — "Optional additional costs you pay cost [1] or [A] less."
 * R356.4.c's component discount: applied to each optional additional cost as
 * that cost is added in R356.2, before any discount to the total. [Repeat] is
 * one (R820.1), and so is [Accelerate] (R805) and every "you may pay … as an
 * additional cost". Read off the board when a cost is asked for, like
 * `CostAuraAbility`, because the card being paid for is in a hand (R711).
 */
export interface OptionalCostDiscountAbility {
  kind: "optionalCostDiscount";
  /** "[1] **or** [A]" — one Energy, or else one Power of any domain. */
  energy: number;
  anyPower: number;
  /**
   * Marai Spire — "friendly **[Repeat]** costs cost [1] less": only the
   * [Repeat] costs (R820.1), not every optional additional cost. Printed on
   * a battlefield, so it reaches its controller's plays from there.
   */
  onlyRepeat?: true;
}

/**
 * R187.9 — the Baron Pit's "Units can move here from anywhere." A battlefield
 * widening R144.4.c's Standard Move, which otherwise needs [Ganking] (R810)
 * to go from one battlefield to another.
 */
export interface MovePermissionAbility {
  kind: "movePermission";
  permission: "hereFromAnywhere";
}

/** Ol' Poro — "I can't be played on your first, second, or third turns." */
export interface PlayRestrictionAbility {
  kind: "playRestriction";
  when: Condition;
}

/**
 * Heimerdinger, Academy Instructor — "If you would play a unit token to a
 * location while I'm at a battlefield, you may play a 3 [M] Mech unit token
 * to that same location instead." A replacement on its controller's token
 * plays (R369), read off the board by `createToken`, which asks its "you
 * may" (R371.2.b) once for each unit token, since each is its own play
 * (R185.2.a). `token` is what is played instead.
 */
export interface TokenSwapAbility {
  kind: "tokenSwap";
  token: TokenKind;
  /** "while I'm at a battlefield". */
  atBattlefield?: true;
}

/**
 * Zilean, Time Mage — "Once each turn, if you would play a token unit while
 * I'm at a battlefield, you may play that token and an additional copy of it
 * instead." A replacement on token creation (R369), read off the board by
 * `createToken`, which stops to ask its "you may" (R371.2.b).
 */
export interface ExtraTokenAbility {
  kind: "extraToken";
  /** "while I'm at a battlefield". */
  atBattlefield?: true;
  /** R383.3.e's tally, kept in `triggeredThisTurn` under the ability's index. */
  oncePerTurn?: true;
}

/**
 * Blue Sentinel — "Your hold effects for holding here trigger an additional
 * time." Read by `harvestTriggers`: a triggered ability whose inciting event
 * is its controller holding the battlefield this stands at goes on the chain
 * once more for each of these (R383.3).
 */
export interface TriggerEchoAbility {
  kind: "triggerEcho";
  /** `conquerHere`: Red Brambleback — "Your conquer effects for conquering here …". */
  on:
    | "holdHere"
    | "conquerHere"
    /**
     * Karthus, Eternal — "Your [Deathknell] effects trigger an additional
     * time." Not bound to a place: every friendly death trigger (R808.1.c's
     * "when I die") of a permanent its controller owned, wherever it died.
     */
    | "deathknell"
    /**
     * Detonation Amplifier — "Friendly [Deathknell] effects **here** trigger
     * an additional time." The same echo, for a permanent of its controller's
     * that dies at the location this stands at (a gear with [Deploy] stands
     * at a battlefield), a Bomb's Deathknell included.
     */
    | "deathknellHere";
}

/**
 * Undying Legion — "[Legion][>] You may play me from your trash for
 * [3][Fury]." A permission on the card itself to be played out of its owner's
 * trash for an alternate cost (R356.1's base cost replaced, as [Flow]'s is,
 * R829.1.c.1) while `when` holds, and nothing else: unlike [Flow] it is not
 * banished afterwards. Read by `playZonesFor`, off the printed card (R711).
 */
export interface TrashPlayAbility {
  kind: "trashPlay";
  cost: Cost;
  /** R812 — [Legion]'s "if you've played another card this turn". */
  when?: Condition;
}

/**
 * R356.1.a — "If an ability or instruction allows you to play a card 'for
 * [Cost]', replace the card's Base Costs with [Cost]." Jhin, Meticulous
 * Killer: "If you've spent [4] or more to play a spell this turn, you may play
 * me for [Mind]." Read off the card in hand by `playZonesFor`.
 */
export interface AlternateCostAbility {
  kind: "alternateCost";
  cost: Cost;
  when?: Condition;
}

/**
 * Mageseeker Investigator — "Opponents must pay [A] for each unit beyond the
 * first to move multiple units to my battlefield at the same time." A cost
 * added to an opponent's group Standard Move (R144.3) onto the source's
 * battlefield, paid with the move or the move is refused.
 */
export interface GroupMoveTaxAbility {
  kind: "groupMoveTax";
  perExtraUnit: Cost;
}

/**
 * Gravity Field — "Opponents must pay [1][A] to move one or more units to
 * this battlefield." Read off a permanent standing at a battlefield (a gear
 * with [Deploy]): a player who does not control it pays `cost` once for each
 * move of units there. A Standard Move (R144) pays it with the move, from the
 * pool, or is refused; a unit moved there by a `moveUnit` effect is paid for
 * by that effect's controller as it resolves (`payNow`), and stays where it
 * is if they cannot. Other move effects are not taxed (mechanic-survey.md).
 */
export interface MoveTaxAbility {
  kind: "moveTax";
  cost: Cost;
}

/**
 * What a [Show Off] asks to be shown (R832.1.b.1: "object/s of a given type",
 * possibly with "further specifications on qualities"). Every field narrows;
 * none is "[Show Off] a card" with nothing else said.
 */
export interface ShowOffMatch {
  /** "a unit", "a gear". */
  type?: CardType;
  /** "a Mech": a tag (R133.8), printed in hand and through the layers on the board. */
  tag?: string;
  /** "a card with [Hidden]". R811.5.a: a facedown card is not one, and is never offered. */
  keyword?: Keyword;
  /** "a card with Energy cost [7] or more". */
  minEnergy?: number;
  /**
   * The text says "a **card**": R185's tokens are not cards, so a token on
   * the board does not answer it. "a Mech", "a unit" and "a gear" name game
   * objects and take a token.
   */
  card?: true;
}

/**
 * R832 (2026-10-09) — "[Show Off] [Object]", short for "As you play [me/this],
 * you may reveal [Object] from your hand and/or pick [Object] from among
 * friendly game objects on the board" (R832.1.c). Read off the card as it is
 * played, like the other non-resolving kinds: the choice rides in the play
 * action (`showOff`), beside the targets and the costs R355.1 also has chosen
 * then (R832.1.c.2), and what was shown is noted as a snapshot (`ShownOff`).
 * Linked text asks `{ kind: "showedOff" }` and reads it with `withShownOff`.
 */
export interface ShowOffAbility {
  kind: "showOff";
  match: ShowOffMatch;
}

/**
 * Bushwhack Trap — "While you or an ally control this battlefield, that
 * player may hide an additional card here." R107.3.b.1 (2026-10-09): "The
 * maximum occupancy of a Facedown Zone can increase or decrease." Read off a
 * permanent standing at a battlefield (a gear with [Deploy]) by
 * `facedownCapacity` (hidden.ts): while its controller controls that
 * battlefield, its Facedown Zone holds `extra` more cards. Several add up.
 * The engine seats no teams, so "or an ally" has nobody to name
 * (mechanic-survey.md).
 */
export interface FacedownCapacityAbility {
  kind: "facedownCapacity";
  extra: number;
}

export type Ability =
  | ShowOffAbility
  | FacedownCapacityAbility
  | GroupMoveTaxAbility
  | MoveTaxAbility
  | AlternateCostAbility
  | TrashPlayAbility
  | ExtraTokenAbility
  | TokenSwapAbility
  | TriggerEchoAbility
  | PlayRestrictionAbility
  | OptionalCostDiscountAbility
  | MovePermissionAbility
  | ActivatedAbility
  | HideCostAbility
  | EntryReplacementAbility
  | ReplacementAbility
  | AdditionalCostAbility
  | CostAuraAbility
  | KeywordAuraAbility
  | TimingAuraAbility
  | RestrictionAuraAbility
  | RepeatAbility
  | FlowAbility
  | EmpowerAbility
  | TriggeredAbility
  | PassiveAbility
  | PlayPermissionAbility
  | CostModifierAbility;

/**
 * The property names an `Effect` uses to point into `context.targets`. Every op
 * that chooses something indexes it by one of these, which is what lets
 * `shiftTargets` be written once instead of as a case per op — and what keeps
 * it correct as ops are added. A new op that indexes targets under some other
 * name would silently escape it, so the convention is the contract.
 */
const TARGET_INDEX_FIELDS = [
  "targetIndex",
  "otherIndex",
  "destinationIndex",
  // Moonfall's and Ride the Wind's chosen destination is one of the
  // execution's own choices too, so a repeat reads its own.
  "atTargetIndex",
];

/**
 * The same effect, reading a later slice of `context.targets`.
 *
 * R820.2.a — "Choices made for the additional execution do not have to be the
 * same as the choices made for the initial execution." A repeated effect is
 * therefore not the same effect run twice: it is the same instructions aimed
 * at a second set of choices. Since abilities are data, that is a rewrite of
 * the indices rather than a second context, which is what lets the whole
 * repeat be expressed as one `seq` — pauses and all.
 */
/**
 * What an ability actually does and chooses, once its mode is known. A card
 * with no "Choose one —" has one implicit mode: its own effect and targeting.
 *
 * Everything downstream — finalization, `legalActions`, resolution — asks this
 * rather than reading `effect` directly, so a modal card is not a special case
 * at any of those sites.
 */
export function modeOf(
  ability: { effect: Effect; targeting?: Targeting; modes?: Mode[] },
  index = 0,
): Mode {
  const chosen = ability.modes?.[index];
  if (chosen !== undefined) return chosen;
  return {
    effect: ability.effect,
    ...(ability.targeting !== undefined ? { targeting: ability.targeting } : {}),
  };
}

export function shiftTargets<T>(effect: T, offset: number): T {
  if (offset === 0 || effect === null || typeof effect !== "object") {
    return effect;
  }
  if (Array.isArray(effect)) {
    return effect.map((each) => shiftTargets(each, offset)) as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(effect)) {
    out[key] =
      TARGET_INDEX_FIELDS.includes(key) && typeof value === "number"
        ? value + offset
        : shiftTargets(value, offset);
  }
  // A condition that names its target only by default (index 0) still means
  // "this execution's target": Existential Dread's repeat asks whether *its*
  // unit is stunned, not the first execution's (R820.2.a).
  const kind = (effect as { kind?: unknown }).kind;
  if ((kind === "targetStunned" || kind === "targetMight" || kind === "targetEmpowered") && out.targetIndex === undefined) {
    out.targetIndex = offset;
  }
  return out as T;
}

export interface EffectContext {
  controller: PlayerId;
  sourceId: CardId;
  /** Targets chosen while playing (R355.5). Empty for most abilities. */
  targets: CardId[];
  /**
   * Where the source is — or, if it has since died, where it was when the
   * ability triggered (R323.4). This is what "here" resolves against.
   */
  sourceLocation?: Location;
  /**
   * Where the *inciting event* happened, which is not always where the source
   * is. Deceiver's "when you conquer or hold … play a Reflection token
   * **there**" is triggered by a Legend, and R107.4.b makes the Legend Zone no
   * location at all — so "there" can only mean the battlefield the event
   * named. `sourceLocation` answers "here"; this answers "there".
   */
  eventLocation?: Location;
  /**
   * Where the move that incited a trigger started (R359.3.f.3 notes it when
   * the condition is fulfilled). Lillia, Fae Fawn's "play a Sprite there".
   */
  moveOrigin?: Location;
  /** R356.2.b — whether this play's optional additional cost was paid. */
  paidAdditionalCost?: boolean;
  /** What this play's chosen costs named (Heedless Resurrection's killed unit). */
  paidWith?: CardId[];
  /** Which zone a resolving spell was played from (R811.3). */
  playedFrom?: PlaySource;
  /**
   * R811.1.d.5 (2026-10-09) — the battlefield a unit this plays must go to: the
   * one a resolving spell was played from facedown at (R811.1.d.2), or the one
   * a hidden permanent was played to, for its play effect (R811.1.d.3).
   */
  hiddenAt?: CardId;
  /** Void Hatchling — this reveal has already had its look at the top card. */
  deckPeeked?: true;
  /**
   * R355.1.a — for each card this resolution is playing (R419.3), whether its
   * controller chose to pay its optional additional cost. Asked once per card
   * by `askPlayExtra`; absent, the question has not been put.
   */
  playExtras?: Record<CardId, boolean>;
  /**
   * R832.1.d (2026-10-09) — what this play showed off, as it was when shown:
   * a resolving spell's own, or that of the unit whose trigger this is.
   */
  shownOff?: ShownOff;
  /** Chronobreak — how much Power its "pay any amount of Power" additional cost paid. */
  paidX?: number;
  /**
   * Gravity Field — "Opponents must pay [1][A] to move **one or more units**
   * to this battlefield." R204.4 applies the cost to the Move game action, so
   * an instruction that moves several units there pays it once: set for the
   * units after the first that it moves, which `moveUnit` then does not tax.
   */
  tollPaid?: true;
  /**
   * The answer to the decision that paused this effect. Set by the queue when
   * the resumed effect runs, and read by the continuation op that asked.
   */
  answer?: CardId[];
}

/**
 * R321 — a chain item resolves in one go, but some of what it does is a choice
 * the player has to make partway through: Stacked Deck's "put 1 into your
 * hand", R372's order for two replacements landing on the same event.
 *
 * `execute` is synchronous and cannot stop to ask, so instead it hands back
 * what is *left* of the effect. The caller parks that on the task queue, which
 * suspends and asks the way it does for every other decision.
 *
 * `resume` is an ordinary `Effect`, and the answer reaches it through
 * `context.answer`. Both are plain data on purpose: abilities carry no
 * functions, which is what keeps `GameState` serializable.
 */
export interface EffectPause {
  decision: PendingDecision;
  resume: Effect;
  context: EffectContext;
}

export interface EffectOutcome {
  state: GameState;
  events: GameEvent[];
  pause?: EffectPause;
}

/**
 * R369.2 — damage through the replacement chokepoint, then onto the unit.
 * R372's ordering is asked for when more than one replacement applies and no
 * order has been given yet; `execute` hands back the rest of itself and the
 * queue asks.
 */
/**
 * Zilean, Time Mage — how many extra copies a token unit gets, and the state
 * with each once-per-turn allowance spent. Only units: "a token unit".
 */
const EXTRA_TOKEN_COPY = "Play an additional copy";

/**
 * Scrutinizing Scope — "They guess a card type. (Unit, gear, and spell are
 * types.)" The answers the guessing player is offered, and the type each names.
 */
const GUESS_OPTIONS: Record<string, CardType> = {
  "Guess unit": "unit",
  "Guess gear": "gear",
  "Guess spell": "spell",
};

/** Heimerdinger, Academy Instructor — the answer that takes his replacement. */
const TOKEN_SWAP = "Play a Mech instead";

/**
 * Gravity Field — the two answers of a player made to move a unit to a
 * battlefield that taxes the move (R204.4.c: they may choose not to pay).
 */
export const PAY_MOVE_TAX = "Pay to move it there";
export const DECLINE_MOVE_TAX = "Don't pay (it stays)";

/**
 * Heimerdinger, Academy Instructor — the token `controller` may play instead
 * of a unit token, if a permanent they control offers one right now ("while
 * I'm at a battlefield"). Read through the layers, so a copy of him offers
 * it too.
 */
function tokenSwapFor(state: GameState, controller: PlayerId): TokenKind | undefined {
  for (const permanent of Object.values(state.permanents)) {
    if (controllerOf(state, permanent.cardId) !== controller) continue;
    for (const ability of abilitiesOf(state, permanent.cardId)) {
      if (ability.kind !== "tokenSwap") continue;
      if (ability.atBattlefield === true && permanent.location.kind !== "battlefield") continue;
      return ability.token;
    }
  }
  return undefined;
}

function extraTokenCopies(
  state: GameState,
  controller: PlayerId,
  token: TokenKind,
): { state: GameState; extra: number } {
  if (tokenCard(token, "probe").type !== "unit") return { state, extra: 0 };
  let extra = 0;
  let counts = state.triggeredThisTurn;
  for (const permanent of Object.values(state.permanents)) {
    if (controllerOf(state, permanent.cardId) !== controller) continue;
    abilitiesOf(state, permanent.cardId).forEach((ability, index) => {
      if (ability.kind !== "extraToken") return;
      if (ability.atBattlefield === true && permanent.location.kind !== "battlefield") return;
      const tally = `${permanent.cardId}#${index}`;
      if (ability.oncePerTurn === true && (counts[tally] ?? 0) >= 1) return;
      counts = { ...counts, [tally]: (counts[tally] ?? 0) + 1 };
      extra += 1;
    });
  }
  return extra === 0 ? { state, extra } : { state: { ...state, triggeredThisTurn: counts }, extra };
}

function dealAfterReplacement(
  state: GameState,
  targetId: CardId,
  amount: number,
  context: EffectContext,
  order?: CardId[],
): EffectOutcome {
  const permanent = state.permanents[targetId];
  if (permanent === undefined) return { state, events: [] };

  const sources =
    order === undefined
      ? ambiguousDamage(state, targetId, "spellOrAbility")
      : undefined;

  if (sources !== undefined) {
    return {
      state,
      events: [],
      pause: {
        decision: {
          // R372 — the controller of the object being acted on.
          player: controllerOf(state, targetId),
          prompt: { kind: "orderDamage", subject: targetId, amount, legal: sources },
        },
        resume: { op: "applyDamage", targetId, amount },
        context,
      },
    };
  }

  const replaced = replaceDamage(
    state,
    targetId,
    amount,
    "spellOrAbility",
    order ?? [],
    context.controller,
  );

  // Immortal Phoenix — a spell whose damage is what makes this unit lethal
  // (R142.4.b) is the spell that kills it in the cleanup that follows.
  const total = permanent.damage + replaced.amount;
  if (replaced.amount > 0 && total >= mightOf(replaced.state, targetId)) {
    const marked = markSpellKill(replaced.state, targetId, context, total);
    if (marked !== replaced.state) {
      return dealt(marked, marked.permanents[targetId] ?? permanent, replaced, targetId, context);
    }
  }
  return dealt(replaced.state, permanent, replaced, targetId, context);
}

/**
 * Immortal Phoenix — "When you kill a unit with a spell". The spell's
 * controller is noted on the unit with the damage it then carried, and the
 * kill reports it (`unitKilled.bySpellOf`) if nothing has changed since. Any
 * other source leaves no note, so an older one stops matching.
 */
function markSpellKill(state: GameState, targetId: CardId, context: EffectContext, damage: number): GameState {
  const permanent = state.permanents[targetId];
  if (permanent === undefined) return state;
  const fromSpell = state.cards[context.sourceId]?.type === "spell" && state.permanents[context.sourceId] === undefined;
  if (!fromSpell) {
    if (permanent.spellLethal === undefined) return state;
    const { spellLethal: _stale, ...rest } = permanent;
    return { ...state, permanents: { ...state.permanents, [targetId]: rest } };
  }
  return {
    ...state,
    permanents: { ...state.permanents, [targetId]: { ...permanent, spellLethal: { player: context.controller, damage } } },
  };
}

function dealt(
  base: GameState,
  permanent: PermanentState,
  replaced: { amount: number; events: GameEvent[] },
  targetId: CardId,
  context: EffectContext,
): EffectOutcome {
  return {
    state: {
      ...base,
      permanents: {
        ...base.permanents,
        [targetId]: {
          ...permanent,
          damage: permanent.damage + replaced.amount,
          ...(replaced.amount > 0 ? { damagedThisTurn: true as const, damagedBy: withDealer(permanent.damagedBy, context.controller) } : {}),
        },
      },
    },
    events: [
      ...replaced.events,
      {
        type: "damageDealt",
        // The damaged unit's controller, as in combat: "a friendly unit is dealt
        // damage" asks about the unit (R477.1.a), and `damagedBy` above holds the dealer.
        playerId: controllerOf(base, targetId),
        cardId: targetId,
        amount: replaced.amount,
      },
    ],
  };
}

function resolveDomain(
  state: GameState,
  domain: Domain | "selfDomain" | "any",
  context: EffectContext,
): Domain | "any" | undefined {
  if (domain !== "selfDomain") {
    return domain;
  }
  return state.cards[context.sourceId]?.domain;
}

function withPool(
  state: GameState,
  playerId: PlayerId,
  update: (pool: PlayerState["runePool"]) => PlayerState["runePool"],
): GameState {
  const player = seatOf(state, playerId);
  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: { ...player, runePool: update(player.runePool) },
    },
  };
}

/**
 * The interpreter. Every card's effect flows through this one function, which
 * is the only place that knows how to turn an Effect into a state change.
 */
/**
 * The opponent an effect is aimed at: the one its ability chose, or — when it
 * names none — the only one there is. R483.2.b makes "the opponent" singular
 * in a Duel and a list in every other mode, so an effect with no choice to
 * read has an unambiguous answer only when the mode seats two.
 */
function chosenOpponent(
  state: GameState,
  context: EffectContext,
  playerIndex: number | undefined,
): PlayerId | undefined {
  const opponents = opponentsOf(state, context.controller);
  if (playerIndex === undefined) return opponents[0];

  const chosen = context.targets[playerIndex];
  return opponents.find((id) => id === chosen);
}

/**
 * One effect, run once per player, in order — and able to stop and ask.
 *
 * The stopping is the whole point. `execute` returns a single pause, so an
 * "each player" step that asked a question used to strand everyone after it;
 * that was written up as a deviation and is what King's Edict ("each other
 * player chooses a unit you don't control") needs closed. When a player's step
 * pauses, the rest of the queue is folded into the resume: finish that
 * player's effect, then carry on down the list.
 */
function eachInTurn(
  state: GameState,
  each: Effect,
  context: EffectContext,
  players: PlayerId[],
  baseTargets: number,
): EffectOutcome {
  let current = state;
  const events: GameEvent[] = [];
  // R355.5 — the outer effect's own targets. Each player is appended past
  // them, so a resumed run has to trim the previous player's off first.
  const outer = context.targets.slice(0, baseTargets);

  for (let at = 0; at < players.length; at += 1) {
    const player = players[at]!;
    // An answer belongs to the step that asked for it, never to a player's
    // fresh turn at this effect. On a resumed run `seq` has already handed it
    // to the paused step ahead of us; carrying it in here would make the next
    // player "answer" with it and skip their own question.
    // `exactOptionalPropertyTypes` wants it absent, not undefined.
    const { answer: _theirs, ...clean } = context;
    const outcome = execute(current, each, {
      ...clean,
      targets: [...outer, player],
    });
    current = outcome.state;
    events.push(...outcome.events);
    if (outcome.pause === undefined) continue;

    const rest = players.slice(at + 1);
    const resume: Effect =
      rest.length === 0
        ? outcome.pause.resume
        : {
            op: "seq",
            steps: [
              outcome.pause.resume,
              { op: "forEachPlayerRest", each, players: rest, baseTargets },
            ],
          };
    return {
      state: current,
      events,
      pause: { decision: outcome.pause.decision, resume, context: outcome.pause.context },
    };
  }

  return { state: current, events };
}

/**
 * "…for each time this spell has dealt damage this turn", kept on the turn's
 * own tally so it lapses with the turn (R317.2.c).
 */
function grenadeTally(context: EffectContext): string {
  return `grenadeHits:${context.sourceId}`;
}

/**
 * Dancing Grenade, after its deal: the hit is counted, and the replay offered
 * to the unit's controller. A deal that stopped to ask (R372) has done neither
 * yet: replacements may still bring it to 0, which R438.4 says was never dealt.
 */
function grenadeHit(dealt: EffectOutcome, context: EffectContext, targetId: CardId, amount: number, player: PlayerId): EffectOutcome {
  if (dealt.pause !== undefined) {
    return { ...dealt, pause: { ...dealt.pause, resume: { op: "grenadeDealt", resumed: dealt.pause.resume, targetId, amount, player } } };
  }
  const tally = grenadeTally(context);
  const hit = dealt.events.some((e) => e.type === "damageDealt" && e.cardId === targetId && e.amount > 0);
  const tallied: GameState = hit
    ? { ...dealt.state, triggeredThisTurn: { ...dealt.state.triggeredThisTurn, [tally]: (dealt.state.triggeredThisTurn[tally] ?? 0) + 1 } }
    : dealt.state;
  const offered = execute(tallied, { op: "grenadeAgain", amount, player, legal: [] }, context);
  return { ...offered, events: [...dealt.events, ...offered.events] };
}

/**
 * Steps in order, each in its own context, and able to stop and ask: the
 * engine-wide form of `seq`'s fold, for an effect whose steps differ in their
 * targets ("deal X to each enemy unit there"). When a step pauses, its question
 * is the effect's, and the steps after it run once it has been answered.
 */
function runSteps(state: GameState, steps: { effect: Effect; context: EffectContext }[]): EffectOutcome {
  let current = state;
  const events: GameEvent[] = [];
  for (const [index, step] of steps.entries()) {
    const outcome = execute(current, step.effect, step.context);
    current = outcome.state;
    events.push(...outcome.events);
    if (outcome.pause !== undefined) {
      const rest = steps.slice(index + 1);
      return {
        state: current,
        events,
        pause:
          rest.length === 0
            ? outcome.pause
            : { ...outcome.pause, resume: { op: "seq", steps: [outcome.pause.resume, { op: "runSteps", steps: rest }] } },
      };
    }
  }
  return { state: current, events };
}

/**
 * The one interpreter. R124 — whatever an instruction takes off the board
 * becomes a new object, so everything tracked on it by id is dropped as it
 * goes (`forgetObjects`), here rather than at each verb that can remove a
 * permanent, so a verb written later cannot forget to.
 */
export function execute(
  state: GameState,
  effect: Effect,
  context: EffectContext,
): EffectOutcome {
  const outcome = executeEffect(state, effect, context);
  if (outcome.state.permanents === state.permanents) return outcome;
  const forgotten = forgetDeparted(state, outcome.state);
  // "When this leaves the board" — noted here for the same reason: every
  // verb that takes a permanent off the board passes through.
  const left = leftBoardEvents(state, forgotten, outcome.events);
  if (forgotten === outcome.state && left.length === 0) return outcome;
  return { ...outcome, state: forgotten, ...(left.length > 0 ? { events: [...outcome.events, ...left] } : {}) };
}

/**
 * Runeblade Anvil — "when this leaves the board". A `leftBoard` event for
 * each permanent that was on the board in `before` and is not in `after`, if
 * its rules text as it stood watches for that. A death is left out: it is
 * reported as `unitKilled`, which the same trigger answers to. `already` is
 * what has been reported so far, so a step inside a `seq` and the `seq`
 * itself do not both speak for one departure.
 *
 * A permanent that left and came back inside one instruction (Thrill of the
 * Hunt's banish-then-play) is on the board on both sides and is not seen.
 */
export function leftBoardEvents(before: GameState, after: GameState, already: readonly GameEvent[]): GameEvent[] {
  if (before.permanents === after.permanents) return [];
  const out: GameEvent[] = [];
  for (const [cardId, permanent] of Object.entries(before.permanents)) {
    if (after.permanents[cardId] !== undefined) continue;
    const abilities = abilitiesOf(before, cardId);
    if (!abilities.some((ability) => ability.kind === "triggered" && ability.trigger.on === "leftBoard")) continue;
    if (already.some((event) => (event.type === "unitKilled" || event.type === "leftBoard") && event.cardId === cardId)) continue;
    out.push({ type: "leftBoard", playerId: controllerOf(before, cardId), cardId, location: permanent.location, abilities });
  }
  return out;
}

function executeEffect(
  state: GameState,
  effect: Effect,
  context: EffectContext,
): EffectOutcome {
  // Void Hatchling — a reveal from a deck is preceded by a look at its top.
  const peek = deckRevealPeek(state, effect, context);
  if (peek !== undefined) return peek;
  switch (effect.op) {
    case "addEnergy":
      return {
        state: withPool(state, context.controller, (pool) =>
          creditEnergy(pool, effect.amount, effect.restriction ?? null),
        ),
        events: [
          {
            type: "energyAdded",
            playerId: context.controller,
            amount: effect.amount,
          },
        ],
      };

    case "addPower": {
      const domain = resolveDomain(state, effect.domain, context);
      if (domain === undefined) {
        return { state, events: [] };
      }
      // Chem-Baroness — the Gold adds [1] as well.
      const bonus = goldBonus(state, context);
      if (bonus > 0) {
        const extra = execute(state, { op: "addEnergy", amount: bonus }, context);
        const power = execute(extra.state, effect, { ...context, sourceId: `${context.sourceId}#power` });
        return { state: power.state, events: [...extra.events, ...power.events] };
      }
      return {
        state: withPool(state, context.controller, (pool) =>
          // R163.2.b — Universal Power pays a requirement of any domain.
          domain === "any"
            ? creditUniversalPower(pool, effect.amount, effect.restriction ?? null)
            : creditPower(pool, domain, effect.amount, effect.restriction ?? null),
        ),
        events: [
          {
            type: "powerAdded",
            playerId: context.controller,
            domain,
            amount: effect.amount,
          },
        ],
      };
    }

    // R142.3 — damage is marked on the unit. Lethal damage kills it in the
    // cleanup that follows (R428.1.a.2), not immediately.
    case "dealDamage": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      const permanent = state.permanents[targetId];
      if (permanent === undefined) return { state, events: [] };

      // Morgana, Vindictive — the amount is the marked damage on the unit at
      // `damageOf`, read now; the deal itself is an ordinary one.
      if (effect.damageOf !== undefined) {
        const { damageOf, ...rest } = effect;
        const marked = state.permanents[context.targets[damageOf.targetIndex] ?? ""]?.damage ?? 0;
        return execute(state, { ...rest, amount: marked }, context);
      }
      // Improvised Projectile — "Choose a friendly gear. Deal damage equal to
      // its Energy cost": R206 (2026-10-09) reads the printed (or copied) cost,
      // through the layers while it is on the board. A gear no longer there
      // was mistargeted, so this linked instruction is ignored (R359.3.e.14.a).
      if (effect.energyCostOf !== undefined) {
        const { energyCostOf, ...rest } = effect;
        const costId = context.targets[energyCostOf.targetIndex];
        if (costId === undefined || state.permanents[costId] === undefined) return { state, events: [] };
        return execute(state, { ...rest, amount: characteristicsOf(state, costId).cost.energy }, context);
      }

      // Teemo, Strategist — "for each card with [Hidden]" among the cards
      // this resolution revealed from its controller's Main Deck. Only those:
      // a facedown card's R421.4 reveal is on the same list until the chain
      // next resolves, and it is not one of "them". None is no damage at all.
      const per = effect.perRevealed;
      const deck = seatOf(state, context.controller).mainDeck;
      const times =
        per === undefined
          ? 1
          : state.revealed.filter(
              (cardId) =>
                deck.includes(cardId) &&
                (state.cards[cardId]?.keywords ?? []).includes(per.keyword),
            ).length;
      if (times === 0) return { state, events: [] };

      const from =
        effect.mightOf === undefined
          ? undefined
          : effect.mightOf === "source"
            ? context.sourceId
            : context.targets[effect.mightOf.targetIndex];
      if (effect.mightOf !== undefined && (from === undefined || state.permanents[from] === undefined)) {
        return { state, events: [] };
      }
      // Lucian, Gunslinger — "damage equal to my [Assault]": the summed Assault
      // value (R807.2) the source has as this resolves.
      if (effect.assaultOfSource === true && state.permanents[context.sourceId] === undefined) {
        return { state, events: [] };
      }
      // Armored Tusker — "damage equal to my [Shield]": the summed Shield
      // Value (R814.2), read the same way. A source that has left has none.
      // Ntofo Strikes — "equal to its [Shield]": a chosen unit's, read now.
      if (effect.shieldOf !== undefined) {
        const { shieldOf, ...rest } = effect;
        const of = context.targets[shieldOf.targetIndex];
        if (of === undefined || state.permanents[of] === undefined) return { state, events: [] };
        return execute(state, { ...rest, amount: characteristicsOf(state, of).shield }, context);
      }
      if (effect.shieldOfSource === true && state.permanents[context.sourceId] === undefined) {
        return { state, events: [] };
      }
      const amount =
        effect.assaultOfSource === true
          ? characteristicsOf(state, context.sourceId).assault
          : effect.shieldOfSource === true
            ? characteristicsOf(state, context.sourceId).shield
            : from === undefined
              ? effect.amount
              : mightOf(state, from);
      // R714 — every instance of Bonus Damage summed, applied once to the deal.
      const bonus =
        amount * times > 0
          ? bonusDamageFor(state, context.controller, context.sourceId) +
            namedTrashBonus(state, effect.bonusPerNameInTrash, context) +
            bonusDamageAt(state, targetId)
          : 0;

      // R369.2 — a replacement intercedes before the damage lands, and R372
      // lets the unit's controller order them when more than one applies.
      return dealAfterReplacement(
        state,
        targetId,
        amount * times + bonus,
        context,
      );
    }

    case "applyDamage": {
      const permanent = state.permanents[effect.targetId];
      if (permanent === undefined) return { state, events: [] };
      return dealAfterReplacement(
        state,
        effect.targetId,
        effect.amount,
        context,
        context.answer,
      );
    }


    case "draw": {
      const chosen =
        effect.targetIndex === undefined
          ? context.controller
          : context.targets[effect.targetIndex];
      if (!isSeated(state, chosen)) return { state, events: [] };
      if (effect.perFriendlyMighty === true) {
        // R708 — a unit is Mighty while its Might is 5 or more.
        const mighty = Object.values(state.permanents).filter(
          (p) => isUnit(state, p.cardId) && controllerOf(state, p.cardId) === chosen && mightOf(state, p.cardId) >= 5,
        ).length;
        if (mighty === 0) return { state, events: [] };
        return drawCards(state, chosen, effect.count * mighty);
      }
      return drawCards(state, chosen, effect.count);
    }

    // R359.3.d — a countered spell never executes; it goes to its owner's
    // trash as if it had resolved. Cards like Abandon replace that destination.
    case "counterSpell": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      // R359.3.d targets a spell; an ability on the chain, triggered or activated
      // (R123), only when the card says "or ability" (Not So Fast), below.
      const index = state.chain.findIndex(
        (item) => item.kind === "spell" && item.cardId === targetId,
      );
      if (index === -1) {
        if (effect.orAbility !== true) return { state, events: [] };
        // R425.1.a — "does nothing and is cleared from the chain". An ability
        // is named by its source, so the newest of that source's is the one:
        // two from one source on the chain at once is the only ambiguity
        // (mechanic-survey.md, Not So Fast).
        let at = -1;
        state.chain.forEach((item, i) => {
          if (item.kind !== "spell" && item.sourceId === targetId) at = i;
        });
        if (at === -1) return { state, events: [] };
        const ability = state.chain[at]!;
        // Mel, Newly Awakened's "your spells and abilities can't be countered".
        if (cannotBeCountered(state, targetId, ability.controller)) {
          return { state, events: [] };
        }
        return {
          state: { ...state, chain: state.chain.filter((_, i) => i !== at) },
          events: [
            {
              type: "spellCountered",
              playerId: context.controller,
              cardId: targetId,
            },
          ],
        };
      }

      // "This can't be countered." A spell on the chain is not a permanent, so
      // R711 leaves the printed keyword as the thing to read.
      if ((state.cards[targetId]?.keywords ?? []).includes("uncounterable")) {
        return { state, events: [] };
      }
      // Mel, Newly Awakened — "your spells and abilities can't be countered",
      // which is the same restriction arriving from the board instead.
      const owner = state.chain[index]?.controller;
      if (owner !== undefined && cannotBeCountered(state, targetId, owner)) {
        return { state, events: [] };
      }

      const countered = state.chain[index]!;
      // The second way off the chain, and it goes through the same door: a
      // [Flow] spell that is countered is banished too (R829.1.b.1).
      const off = { ...state, chain: state.chain.filter((_, i) => i !== index) };
      // Abandon — "Return it to its owner's hand instead of putting it in
      // their trash." R56 makes that the *owner's* hand, and it replaces
      // R359.3.d's destination rather than adding to it, so `leaveChain` is
      // skipped entirely.
      // R56 names the *owner's* hand. A spell reaches the chain only from its
      // own controller's zones and never changes decks, so the item's
      // controller is that owner — and it is the one thing still known about a
      // card that has just left every zone.
      // R829.1.b.1; Vendetta FAQ (2026-08-14) — a spell played for its [Flow]
      // cost is banished however it leaves the chain, unless its own execution
      // says otherwise, and the same goes for Kai'Sa, Evolutionary's and Fizz,
      // Trickster's "then recycle it". So it is never returned to hand.
      const owns = countered.controller;
      const left =
        effect.to === "hand" && countered.kind === "spell" && countered.banishOnLeave !== true && countered.recycleOnLeave !== true
          ? {
              state: {
                ...off,
                players: {
                  ...off.players,
                  [owns]: {
                    ...seatOf(off, owns),
                    hand: [...seatOf(off, owns).hand, targetId],
                  },
                },
              },
              events: [
                {
                  type: "returnedToHand" as const,
                  playerId: owns,
                  cardId: targetId,
                },
              ],
            }
          : leaveChain(off, countered, "countered");
      return {
        state: left.state,
        events: [
          {
            type: "spellCountered",
            playerId: context.controller,
            cardId: targetId,
          },
          ...left.events,
        ],
      };
    }

    /**
     * R477.3.b — the limitation applies *now* and the effect is remembered at
     * that limited level. "-4 Might to a min of 1" on a 2-Might unit generates
     * -1, and stays -1 even if the unit is buffed afterwards.
     */
    /**
     * The same arithmetic as `modifyMight`, applied to everything matching the
     * criteria instead of to one chosen unit. R477.3.b's limitation is applied
     * per unit, because "to a minimum of 1" is about each of them.
     */
    /**
     * Finds a card, then runs the arm its type names. The finding is part of
     * the effect because the arms refer to what it found — there is no way to
     * write "the discarded card" as a target chosen ahead of time.
     */
    case "grantPlayFromTrash":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `trashplay-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: {
                layer: "ability",
                op: "playFromTrash",
                ...(effect.cardType !== undefined
                  ? { cardType: effect.cardType }
                  : {}),
                ...(effect.onlySource === true ? { cardId: context.sourceId } : {}),
                ...(effect.maxEnergy !== undefined
                  ? { maxEnergy: effect.maxEnergy }
                  : {}),
                // Kai'Sa — "less than your points", fixed as this resolves.
                ...(effect.belowPoints === true
                  ? { maxEnergy: seatOf(state, context.controller).points - 1 }
                  : {}),
                ...(effect.waiveEnergy !== undefined
                  ? { waiveEnergy: effect.waiveEnergy }
                  : {}),
                ...(effect.recycleOnLeave !== undefined
                  ? { recycleOnLeave: effect.recycleOnLeave }
                  : {}),
                ...(effect.immediate === true ? { immediate: true as const } : {}),
                // Forbidden Technique — "for [1][C][C]. Then banish this."
                ...(effect.forCost !== undefined ? { alternateCost: effect.forCost } : {}),
                ...(effect.banishOnLeave === true ? { banishOnLeave: true as const } : {}),
                ...(effect.anyTiming === true ? { anyTiming: true as const } : {}),
              },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };

    case "banishTopToPlay": {
      let current = state;
      const events: GameEvent[] = [];
      // R432.1.b — a card that must leave an empty Main Deck is a Burn Out
      // first: the trash is recycled, an opponent gains a point, and the
      // instruction then completes with whatever that gave the deck.
      if (seatOf(current, context.controller).mainDeck.length === 0) {
        const burned = burnOut(current, context.controller);
        current = burned.state;
        events.push(...burned.events);
      }
      const player = seatOf(current, context.controller);
      const top = player.mainDeck[0];
      if (top === undefined) return { state: current, events };
      const now = effect.until === "now";
      return {
        state: {
          ...current,
          players: {
            ...current.players,
            [context.controller]: { ...player, mainDeck: player.mainDeck.slice(1), banished: [...player.banished, top] },
          },
          modifiers: [
            ...current.modifiers,
            {
              id: `banishTop-${current.modifiers.length}-${top}`,
              targetId: context.controller,
              modification: {
                layer: "ability",
                op: "playFromBanishment",
                cardId: top,
                // "You may play it", with no window named, is a play made as
                // this resolves: at any timing, and gone once its holder does
                // anything else (as Void Burrower's is).
                ...(now ? { immediate: true as const, anyTiming: true as const } : {}),
                ...(effect.ignoreEnergy === true ? { waiveEnergy: true as const } : {}),
              },
              // "Until your next Ending Phase" outlives the turn when it is
              // granted on an opponent's; the modifier names its own end.
              duration: now ? "thisTurn" : "permanent",
              ...(now ? {} : { untilEndingPhaseOf: context.controller }),
            },
          ],
        },
        events: [...events, { type: "banished", playerId: context.controller, cardId: top }],
      };
    }

    case "setBaseMight": {
      const targetId = effect.targetIndex === undefined ? context.sourceId : context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      let amount = effect.amount;
      if (effect.energyCostOf !== undefined) {
        const cardId = context.targets[effect.energyCostOf];
        if (cardId === undefined || state.cards[cardId] === undefined) return { state, events: [] };
        // R711 — printed, wherever the card now is; through the layers only
        // while it is a permanent (a copy costs what it copies).
        amount =
          state.permanents[cardId] !== undefined
            ? characteristicsOf(state, cardId).cost.energy
            : state.cards[cardId].cost.energy;
      }
      if (amount === undefined) return { state, events: [] };
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `base-${state.modifiers.length}-${targetId}`,
              targetId,
              // R477.1.a.1 — assignment in the trait layer; the arithmetic
              // layer (buffs, +/- [M]) still runs on top of it.
              modification: { layer: "trait", op: "setMight", amount },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };
    }

    case "withShownOff": {
      const shown = context.shownOff;
      if (shown === undefined) return { state, events: [] };
      // R143.2.c — Might under 0 is read as 0 by spells and abilities.
      const value =
        effect.read === "might" ? Math.max(0, shown.might ?? 0) : effect.read === "energy" ? shown.energy : shown.power;
      const inner = effect.effect as Effect & { amount?: number; count?: number };
      const filled = "count" in inner && !("amount" in inner) ? { ...inner, count: value } : { ...inner, amount: value };
      return execute(state, filled as Effect, context);
    }

    /**
     * Asks the countered spell's controller whether they would rather pay.
     * The prompt is answered with the spell itself to pay, or with nothing to
     * decline — the same shape every other "any number, including none" answer
     * takes, so no new answering machinery was needed.
     */
    case "counterUnlessPaid": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      const item = state.chain.find(
        (each) => each.kind === "spell" && each.cardId === targetId,
      );
      if (item === undefined) return { state, events: [] };

      return {
        state,
        events: [],
        pause: {
          decision: {
            // R383.3 — it is their spell, so it is their choice.
            player: item.controller,
            prompt: { kind: "payOrDecline", cost: effect.cost, legal: [targetId] },
          },
          resume: {
            op: "resolveUnlessPaid",
            targetId,
            cost: effect.cost,
          },
          context,
        },
      };
    }

    case "resolveUnlessPaid": {
      const item = state.chain.find(
        (each) => each.kind === "spell" && each.cardId === effect.targetId,
      );
      if (item === undefined) return { state, events: [] };

      const paying = (context.answer ?? []).includes(effect.targetId);
      if (!paying) {
        return execute(
          state,
          { op: "counterSpell", targetIndex: 0 },
          { ...context, targets: [effect.targetId] },
        );
      }

      // They said yes, so the cost is taken now. R356 is not involved: this is
      // not a cost of playing anything, it is what the spell asked for.
      const player = seatOf(state, item.controller);
      const remaining = spend(player.runePool, effect.cost, {
        kind: "activateAbility",
        inShowdown: state.showdown !== null,
      });
      if (remaining === undefined) {
        // They could not actually pay, so the counter stands.
        return execute(
          state,
          { op: "counterSpell", targetIndex: 0 },
          { ...context, targets: [effect.targetId] },
        );
      }

      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [item.controller]: { ...player, runePool: remaining },
          },
        },
        events: [
          {
            type: "costPaid",
            playerId: item.controller,
            cardId: effect.targetId,
            cost: effect.cost,
          },
        ],
      };
    }

    case "branchOnCardType": {
      const player = seatOf(state, context.controller);
      let current = state;
      const events: GameEvent[] = [];
      let found: CardId | undefined;

      if (effect.of === "discardOne") {
        // R422.4 — "a player must Discard as many cards as possible", so an
        // empty hand discards nothing and the branch simply has no card.
        if (player.hand.length === 0) return { state, events: [] };
        // R422.1.a — "the player who is performing the action chooses which
        // cards to send to their Trash". The card used to be taken off the
        // front of the hand with no question, so Hwei's controller watched
        // the engine throw away a card of its own choosing. One card in hand
        // is no choice; more than one is asked, as `discard` asks.
        if (player.hand.length > 1 && effect.picked !== true) {
          return {
            state,
            events: [],
            pause: {
              decision: {
                player: context.controller,
                prompt: { kind: "chooseFromRevealed", legal: [...player.hand], keep: 1 },
              },
              resume: { ...effect, picked: true },
              context,
            },
          };
        }
        const named = effect.picked === true ? (context.answer ?? [])[0] : undefined;
        found = named !== undefined && player.hand.includes(named) ? named : player.hand[0]!;
        const discarded = found;
        current = {
          ...current,
          players: {
            ...current.players,
            [context.controller]: {
              ...player,
              hand: player.hand.filter((id) => id !== discarded),
              ...intoTrash(state, player, [found]),
            },
          },
        };
        events.push(
          {
            type: "cardDiscarded",
            playerId: context.controller,
            cardId: found,
          },
          ...banishedInsteadOfTrash(state, context.controller, [found]),
        );
      } else {
        // R424.1.a.2 — a revealed card stays where it is; this only makes it
        // known, and the arm decides whether it then moves.
        found = player.mainDeck[0];
        if (found === undefined) return { state, events: [] };
        current = { ...current, revealed: [...current.revealed, found] };
        events.push({
          type: "cardRevealed",
          playerId: context.controller,
          cardId: found,
        });
        // Undertitan — "As I'm revealed from your deck".
        const lifted = revealedFromDeck(current, context.controller, [found]);
        current = lifted.state;
        events.push(...lifted.events);
      }

      // Hwei, Brooding Painter — "do the following based on the discarded
      // card's type", no "one of": a card of two types runs both arms (R387.1.b;
      // Vendetta FAQ, 2026-08-14). They run in a fixed order rather than one its
      // controller picks (mechanic-survey.md).
      const foundCard = current.cards[found];
      const arms = [foundCard?.type, foundCard?.alsoType].flatMap((type) => (type === undefined || effect.arms[type] === undefined ? [] : [effect.arms[type]!]));
      if (arms.length === 0) return { state: current, events };
      const arm: Effect = arms.length === 1 ? arms[0]! : { op: "seq", steps: arms };

      // The answer named the discard; the arm is a fresh instruction.
      const { answer: _named, ...rest } = context;
      const outcome = execute(current, arm, effect.picked === true ? rest : context);
      return {
        ...outcome,
        state: outcome.state,
        events: [...events, ...outcome.events],
      };
    }

    case "modifyMightEach": {
      const mine = context.controller;
      const where =
        effect.atTargetIndex === undefined
          ? undefined
          : context.targets[effect.atTargetIndex];
      const at: Location | undefined =
        where === undefined ? undefined : { kind: "battlefield", id: where };

      const caught = Object.values(state.permanents).filter((permanent) => {
        if (!isUnit(state, permanent.cardId)) return false;
        const theirs = controllerOf(state, permanent.cardId);
        if (effect.who === "enemy" && theirs === mine) return false;
        if (effect.who === "friendly" && theirs !== mine) return false;
        if (at !== undefined && !sameLocation(at, permanent.location)) return false;
        if (effect.tag !== undefined && !characteristicsOf(state, permanent.cardId).tags.includes(effect.tag)) return false;
        if (effect.excludeSource === true && permanent.cardId === context.sourceId) return false;
        return true;
      });

      let current = state;
      const events: GameEvent[] = [];
      for (const permanent of caught) {
        const was = mightOf(current, permanent.cardId);
        // Vendetta FAQ (2026-08-14), Moonfall: Mel, Newly Awakened replaces -[M]
        // only on a unit the spell chooses, and Gangplank, Naval the same.
        const chosen = context.targets.includes(permanent.cardId);
        if (chosen && effect.amount < 0) {
          const replaced = harmReplaced(current, permanent.cardId, context);
          if (replaced !== undefined) {
            current = replaced.state;
            events.push(...replaced.events);
            continue;
          }
        }
        const asked = chosen && effect.amount < 0 ? effect.amount - extraMinusMightFor(current, mine) : effect.amount;
        let limited = was + asked;
        // R477.3.b: "to a minimum of M" limits the decrease, it is not an
        // instruction to raise anything. A unit already under the floor (a
        // 0 [M] unit under Thousand-Tailed Watcher) stays where it is.
        if (effect.min !== undefined) limited = Math.max(Math.min(effect.min, was), limited);
        const amount = limited - was;
        if (amount === 0) continue;

        current = {
          ...current,
          modifiers: [
            ...current.modifiers,
            {
              id: `each-${current.modifiers.length}-${permanent.cardId}`,
              targetId: permanent.cardId,
              modification: { layer: "arithmetic", op: "addMight", amount },
              duration: effect.duration,
            },
          ],
        };
        events.push({
          type: "mightModified",
          playerId: controllerOf(current, permanent.cardId),
          cardId: permanent.cardId,
          amount,
          duration: effect.duration,
        });
        // Ahri, Confident — each unit given a non-zero -[M] is one reduced.
        if (amount < 0) {
          events.push({ type: "mightReduced", playerId: context.controller, cardId: permanent.cardId, amount: -amount });
        }
      }
      return { state: current, events };
    }

    case "modifyMight": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      if (state.permanents[targetId] === undefined) return { state, events: [] };

      const current = mightOf(state, targetId);
      // Against the Odds — the count is taken now, as the effect resolves.
      const enemiesThere =
        effect.perEnemyThere === true
          ? Object.values(state.permanents).filter(
              (p) =>
                isUnit(state, p.cardId) &&
                sameLocation(p.location, state.permanents[targetId]!.location) &&
                controllerOf(state, p.cardId) !== context.controller,
            ).length
          : // High Note — "equal to the number of exhausted units you
            // control", counted as the effect resolves (R710).
            effect.perExhaustedFriendly === true
            ? Object.values(state.permanents).filter(
                (p) => p.exhausted && isUnit(state, p.cardId) && controllerOf(state, p.cardId) === context.controller,
              ).length
            : 1;
      // Deathgrip — the amount is another unit's Might, read now.
      const mightFrom = effect.mightOf === undefined ? undefined : context.targets[effect.mightOf.targetIndex];
      if (effect.mightOf !== undefined && (mightFrom === undefined || state.permanents[mightFrom] === undefined)) {
        return { state, events: [] };
      }
      const base =
        effect.energyCostOfPaid === true
          ? (context.paidWith ?? []).reduce((sum, id) => sum + (state.cards[id]?.cost.energy ?? 0), 0)
          : mightFrom === undefined
            ? (effect.amount ?? 0)
            : mightOf(state, mightFrom);
      // R432.1.a — doubling reads current Might, so Shield counts toward it.
      const asked = effect.double === true ? current : base * enemiesThere;
      const requested = asked < 0 ? asked - extraMinusMightFor(state, context.controller) : asked;
      // R477.3.c — a player cannot increase an attribute by a negative amount.
      const raw = effect.double === true ? Math.max(0, requested) : requested;

      let limited = current + raw;
      // R477.3.b: a floor limits the decrease ("-4 [M] to a min of 1" on a
      // 2 [M] unit generates -1) and never raises Might already under it; a
      // cap limits an increase the same way.
      if (effect.min !== undefined) limited = Math.max(Math.min(effect.min, current), limited);
      if (effect.max !== undefined) limited = Math.min(Math.max(effect.max, current), limited);
      const amount = limited - current;

      if (amount === 0) return { state, events: [] };
      // Gangplank, Naval — "would … give me -[M] … give me +3 [M] instead".
      if (amount < 0) {
        const replaced = harmReplaced(state, targetId, context);
        if (replaced !== undefined) return replaced;
      }
      const modified: GameState = {
        ...state,
        modifiers: [
          ...state.modifiers,
          {
            id: `mod-${state.modifiers.length}-${targetId}`,
            targetId,
            modification: { layer: "arithmetic", op: "addMight", amount },
            duration: effect.duration,
          },
        ],
      };
      return {
        state: modified,
        events: [
          {
            type: "mightModified",
            playerId: context.controller,
            cardId: targetId,
            amount,
            duration: effect.duration,
          },
          // Ahri, Confident — "reducing a unit's Might means an ability of an
          // object you control causes a unit to receive a -[M] effect"
          // (radiance-rules-update.md). Non-zero only: a decrease its floor
          // took to nothing returned above.
          ...(amount < 0
            ? [{ type: "mightReduced" as const, playerId: context.controller, cardId: targetId, amount: -amount }]
            : []),
        ],
      };
    }

    case "grantKeywordFor": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      if (state.permanents[targetId] === undefined) return { state, events: [] };
      // Brawl — "equal to its Might": read now and kept (R477.3.b). A unit
      // with no Might gains no instance of the keyword.
      if (effect.equalToMight === true) {
        const { equalToMight: _read, ...plain } = effect;
        const might = mightOf(state, targetId);
        if (might <= 0) return { state, events: [] };
        return execute(state, { ...plain, value: might }, context);
      }
      // K'Sante, Dauntless — "double the [Shield]": the value it has now,
      // granted once more (R814.2). Twice nothing is nothing.
      if (effect.double === true) {
        const { double: _read, ...plain } = effect;
        const now = characteristicsOf(state, targetId);
        const has =
          effect.keyword === "assault"
            ? now.assault
            : effect.keyword === "shield"
              ? now.shield
              : effect.keyword === "deflect"
                ? now.deflect
                : effect.keyword === "hunt"
                  ? now.hunt
                  : effect.keyword === "disarm"
                    ? now.disarm
                    : 0;
        if (has <= 0) return { state, events: [] };
        return execute(state, { ...plain, value: has }, context);
      }

      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `mod-${state.modifiers.length}-${targetId}`,
              targetId,
              modification: {
                layer: "ability",
                op: "grantKeyword",
                keyword: effect.keyword,
                ...(effect.value !== undefined ? { value: effect.value } : {}),
              },
              duration: effect.duration,
            },
          ],
        },
        events: [
          {
            type: "keywordGranted",
            playerId: context.controller,
            cardId: targetId,
            keyword: effect.keyword,
            duration: effect.duration,
          },
        ],
      };
    }

    case "takeControl": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      const permanent = state.permanents[targetId];
      if (permanent === undefined) return { state, events: [] };

      const events: GameEvent[] = [
        {
          type: "controlTaken",
          playerId: context.controller,
          cardId: targetId,
          duration: effect.duration,
        },
      ];

      // R454 — a recall sends it to the *new* controller's base, and is not a
      // move, so it does not contest anything on arrival.
      const permanents =
        effect.recall === true
          ? {
              ...state.permanents,
              [targetId]: {
                ...permanent,
                location: {
                  kind: "base" as const,
                  player: context.controller,
                },
              },
            }
          : state.permanents;
      if (effect.recall === true) {
        events.push({
          type: "unitRecalled",
          playerId: context.controller,
          cardId: targetId,
        });
      }

      // Hostile Takeover — R190.3.a: standing at a battlefield its new
      // controller does not control, the unit contests it, so the cleanup
      // stages a combat if enemies are there and a conquer if not.
      const battlefields =
        effect.contest === true && effect.recall !== true
          ? contestOnArrival(state.battlefields, permanent.location, context.controller)
          : state.battlefields;

      return {
        state: {
          ...state,
          permanents,
          battlefields,
          modifiers: [
            ...state.modifiers,
            {
              id: `control-${state.modifiers.length}-${targetId}`,
              targetId,
              modification: {
                layer: "trait",
                op: "setController",
                player: context.controller,
              },
              duration: effect.duration,
            },
          ],
        },
        events,
      };
    }

    case "createToken": {
      let current = state;
      const events: GameEvent[] = [];
      const copyNamed =
        effect.copyOfSource === true
          ? context.sourceId
          : effect.copyOfTarget === undefined
            ? undefined
            : context.targets[effect.copyOfTarget];
      // R477.1.b.1.b — the copy receives the traits its source has now, so
      // the card at the end of the source's own copy chain is what is
      // recorded: the source may leave the board, the copy stays a copy.
      const copySourceId = copyNamed === undefined ? undefined : copyRootOf(state, copyNamed);

      // Zilean, Time Mage — "if you would play a token unit …, you may play
      // that token and an additional copy of it instead" (R369 replacement).
      // R371.2.b — it is a "may" replacement, so its controller is asked
      // before the tokens are made; declining leaves the allowance unspent.
      const offered =
        effect.placing !== true && effect.count > 0 && extraTokenCopies(current, context.controller, effect.token).extra > 0;
      if (offered && effect.extraAsked !== true) {
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseOne", legal: [EXTRA_TOKEN_COPY, "Decline"] } },
            resume: { ...effect, extraAsked: true },
            context,
          },
        };
      }
      const echoed =
        offered && (context.answer ?? [])[0] === EXTRA_TOKEN_COPY
          ? extraTokenCopies(current, context.controller, effect.token)
          : { state: current, extra: 0 };
      current = echoed.state;
      const count = effect.count + echoed.extra;
      const isUnit = tokenCard(effect.token, "probe").type === "unit";
      // R830.1.b (2026-10-09) — a gear token with [Deploy] (the Bomb,
      // R187.12) "may be played or created to any battlefield", and "only to
      // a battlefield": its controller chooses which, as a unit token's
      // controller chooses among theirs, and it is never made in a base.
      const deploys = !isUnit && tokenCard(effect.token, "probe").keywords.includes("deploy");
      // Rek'Sai, Breacher — "Friendly units played from anywhere other than a
      // player's hand have [Accelerate]": a unit token is played (R185.2.a),
      // and from no hand, so each is offered R805.1.a's cost as it is played.
      // Firelights' Hideout — "the next unit you play this turn has
      // [Accelerate]": a unit token can be that unit (spent in `takeNextUnitRiders`).
      const accelerate =
        isUnit &&
        (offHandGrantsFrom(current, context.controller, "", "unit").includes("accelerate") ||
          nextUnitKeywords(current, context.controller).includes("accelerate"));
      if (accelerate && echoed.extra > 0) {
        // Start over with Zilean's answer used up, so what follows can ask.
        const { answer: _echo, ...asked } = context;
        return execute(current, { ...effect, count, extraAsked: true }, asked);
      }
      // Heimerdinger, Academy Instructor — "If you would play a unit token to
      // a location while I'm at a battlefield, you may play a 3 [M] Mech unit
      // token to that same location instead." R369's replacement, and R371.2.b
      // a "may" one, so its controller is asked. Each token is its own play
      // (R185.2.a), so each is asked about on its own: several are taken one
      // at a time. It is asked before the token's place is chosen, which is
      // the same choice made in the other order: the Mech goes wherever the
      // token would have. A Mech is not offered a Mech.
      const swapTo = isUnit && effect.placing !== true && effect.token !== "mech" ? tokenSwapFor(current, context.controller) : undefined;
      if (swapTo !== undefined && effect.swapAsked !== true && count > 0) {
        const { answer: _zilean, ...asked } = context;
        if (count > 1) {
          return execute(
            current,
            {
              op: "seq",
              steps: [
                { ...effect, count: 1, extraAsked: true },
                { ...effect, count: count - 1, extraAsked: true },
              ],
            },
            asked,
          );
        }
        return {
          state: current,
          events,
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseOne", legal: [TOKEN_SWAP, "Decline"] } },
            resume: { ...effect, count: 1, extraAsked: true, swapAsked: true },
            context: asked,
          },
        };
      }
      if (effect.swapAsked === true && effect.placing !== true && swapTo !== undefined && (context.answer ?? [])[0] === TOKEN_SWAP) {
        // The token played instead is the one the replacement names (R187.4's
        // Mech), and R375 has it inherit what the generating effect said
        // about the replaced play: "play a ready ..." enters ready, "give it
        // [Temporary]" and "it becomes a copy of ..." apply to the Mech. What
        // the replaced token is by definition (a Sprite's own [Temporary],
        // R187.2) is not inherited. Where it goes is unchanged.
        const { answer: _taken, ...asked } = context;
        return execute(current, { ...effect, token: swapTo, count: 1, extraAsked: true, swapAsked: true }, asked);
      }
      const home: Location = { kind: "base", player: context.controller };
      // "Here" for an activated ability, whose item notes no place: where the
      // source stands now, checked on execution (R359.3.f.2).
      const sourceAt = context.sourceLocation ?? current.permanents[context.sourceId]?.location;
      // Rally for War — "Play three ... tokens there": the battlefield the
      // effect chose (R184.2). One that is no battlefield names nowhere, so
      // nothing is played (R359.3.e.11).
      const thereId = effect.atTargetIndex === undefined ? undefined : context.targets[effect.atTargetIndex];
      if (effect.atTargetIndex !== undefined && (thereId === undefined || current.battlefields[thereId] === undefined)) {
        return { state: current, events };
      }
      const named: Location =
        thereId !== undefined
          ? { kind: "battlefield", id: thereId }
          : effect.to === "sourceLocation" && sourceAt !== undefined
          ? sourceAt
          : effect.to === "eventLocation" && context.eventLocation !== undefined
            ? context.eventLocation
            : effect.to === "moveOrigin" && context.moveOrigin !== undefined
              ? context.moveOrigin
              : home;

      // R185.2.a / R355.2.a: a unit token whose effect names no location is
      // played to its controller's base or to a battlefield they control,
      // their choice, token by token ("You may play them to different
      // locations", Vanguard Armory's reminder). A gear token has no such
      // choice (R149.2: "Gear can only be played to a player's Base").
      const chosen = effect.to === undefined && effect.atTargetIndex === undefined && (isUnit || deploys);
      // R811.1.d.5 (2026-10-09): "If a hidden spell or a play effect of a
      // hidden permanent causes you to play a unit, you must choose to play
      // that unit at that battlefield."
      const hiddenAt =
        chosen && isUnit && context.hiddenAt !== undefined && current.battlefields[context.hiddenAt] !== undefined
          ? context.hiddenAt
          : undefined;
      // The battlefields its controller may pick besides their base.
      // R185.2.a: a token is played "following all the applicable steps for
      // playing a card", so a restriction on where its type may be played
      // binds it too (Rockfall Path, "Units can't be played here").
      const barred = (s: GameState, place: Location): boolean => {
        const probeId = `token-${effect.token}-${s.tokensCreated}`;
        return cannotPlay(
          { ...s, cards: { ...s.cards, [probeId]: tokenCard(effect.token, probeId) } },
          context.controller,
          probeId,
          place,
        );
      };
      const open = (s: GameState): string[] =>
        chosen && hiddenAt === undefined
          ? s.battlefieldOrder.filter(
              // R830.1.b.1 — a [Deploy] gear goes to any battlefield, "enemy
              // occupied and open" ones included; a unit to one it controls.
              (id) =>
                (deploys ||
                  s.battlefields[id]?.controller === context.controller ||
                  // Last Caress — the next unit played may go to any battlefield.
                  (isUnit && nextUnitAnywhere(s, context.controller))) &&
                !barred(s, { kind: "battlefield", id }),
            )
          : [];
      // While placing, the answer says where the next one goes.
      const picked = effect.placing === true ? (context.answer ?? [])[0] : undefined;
      const { answer: _answered, ...clean } = context;
      const { placing: _placing, extraAsked: _asked, ...plain } = effect;

      for (let i = 0; i < count; i += 1) {
        // Each token is its own play: after one is placed, the rest start
        // over, so Zilean's "you may" and the location are asked again.
        // `together` ("to a single battlefield") is one choice for them all.
        if (((effect.placing === true && effect.together !== true) || accelerate) && i > 0) {
          const rest = execute(current, { ...plain, count: count - i }, clean);
          return { ...rest, events: [...events, ...rest.events] };
        }
        // A unit token always has its base to weigh against a battlefield; a
        // [Deploy] gear has only battlefields, so one of those is no choice.
        if (effect.placing !== true && open(current).length > (deploys ? 1 : 0)) {
          return {
            state: current,
            events,
            pause: {
              decision: {
                player: context.controller,
                prompt: {
                  kind: "chooseFromRevealed",
                  legal: deploys ? open(current) : [context.controller, ...open(current)],
                  keep: 1,
                },
              },
              resume: { ...plain, count, extraAsked: true, placing: true },
              context: clean,
            },
          };
        }
        const index = current.tokensCreated;
        const tokenId = `token-${effect.token}-${index}`;
        const card = tokenCard(effect.token, tokenId);

        const wanted: Location =
          hiddenAt !== undefined
            ? { kind: "battlefield", id: hiddenAt }
            : (i === 0 || effect.together === true) && picked !== undefined && open(current).includes(picked)
              ? { kind: "battlefield", id: picked }
              : deploys && chosen && open(current)[0] !== undefined
                ? // The only battlefield it may go to, so nobody was asked.
                  { kind: "battlefield", id: open(current)[0]! }
                : named;
        // R462.2.a — "If an effect would require a Unit be played to a
        // Battlefield with a Staged Combat or a Combat in Progress, where the
        // controller of the played unit is not a participant, instead the Unit
        // is played to its controller's Base." R462.2.b reassigns "here" with
        // it, which is what returning the Base here amounts to. Units only: a
        // [Deploy] gear is no party to the fight (R830.1.b.1).
        const location: Location =
          !deploys &&
          wanted.kind === "battlefield" &&
          closedToOutsiders(current, wanted.id, context.controller)
            ? { kind: "base", player: context.controller }
            : wanted;

        // R184.2 / R359.3.e.11: a token that cannot be played where its effect
        // puts it is not played at all, and the rest of the effect carries on.
        if (barred(current, location)) continue;
        // R830.1.b — "Play or create this only to a battlefield": with none
        // to go to (or an effect naming a base) it is not made.
        if (deploys && location.kind !== "battlefield") continue;

        // Renata Glasc, Industrialist — "Your tokens enter ready" (R184.1).
        const exhausted =
          effect.ready !== true &&
          // R149.1 — "Gear enter play Ready", and nothing that makes a Bomb
          // says otherwise. (Gold's makers print "exhausted", which is what
          // the default below stands for on a gear token.)
          !deploys &&
          !tokensEnterReady(current, context.controller) &&
          // Bushwhack — "Friendly units enter ready this turn": token
          // units are played and enter too (R185.2.d's default replaced).
          !(card.type === "unit" &&
            current.modifiers.some((m) => m.targetId === context.controller && m.modification.op === "unitsEnterReady")) &&
          // Magma Wurm, Wuju Master: "(Other) friendly units enter ready". A
          // token unit is a unit (R185.2.d), asked as any played unit is.
          !(card.type === "unit" &&
            entersReady({ ...current, cards: { ...current.cards, [tokenId]: card } }, context.controller, tokenId, {
              entryLocation: location,
            }));
        // R355.1.a — the optional additional cost is chosen as it is played.
        // One that would enter ready anyway has nothing to buy.
        let accelerated = false;
        if (accelerate && exhausted) {
          if (context.playExtras?.[tokenId] === undefined) {
            return {
              state: current,
              events,
              pause: {
                decision: { player: context.controller, prompt: { kind: "chooseOne", legal: ["pay", "skip"], mayFund: true } },
                resume: {
                  op: "playExtraAnswered",
                  cardId: tokenId,
                  then: { ...effect, count, extraAsked: true },
                  ...(context.answer !== undefined ? { answer: context.answer } : {}),
                },
                context: clean,
              },
            };
          }
          if (context.playExtras[tokenId] === true) {
            // R805.1.a — "[1][C]"; a domainless token's [C] can only be [A],
            // the fallback `ownDomainPower` makes for a card without one domain.
            const cost: Cost = { energy: 1, power: {}, anyPower: 1 };
            const seat = seatOf(current, context.controller);
            const left = spend(seat.runePool, cost, { kind: "playCard", cardType: "unit", inShowdown: current.showdown !== null });
            // R356.2.b.1 — unpayable, it was never an option.
            if (left !== undefined) {
              accelerated = true;
              current = { ...current, players: { ...current.players, [context.controller]: { ...seat, runePool: left } } };
              events.push({ type: "costPaid", playerId: context.controller, cardId: tokenId, cost });
            }
          }
        }

        current = {
          ...current,
          tokensCreated: index + 1,
          cards: { ...current.cards, [tokenId]: card },
          permanents: {
            ...current.permanents,
            [tokenId]: {
              cardId: tokenId,
              // R182/R183 — both come from whoever controlled this effect.
              controller: context.controller,
              owner: context.controller,
              exhausted: exhausted && !accelerated,
              location,
              damage: 0,
              ...(accelerated ? { paidAdditionalCost: true as const } : {}),
            },
          },
          // R190.3.a.1 — "Units moving to or being played to a battlefield
          // apply Contested status", and a unit token is played (R185.2.a).
          battlefields:
            card.type === "unit"
              ? contestOnArrival(current.battlefields, location, context.controller)
              : current.battlefields,
          // R477.1.b — the copy is a trait-layer effect on the token, not a
          // rewrite of it, so it lives as a modifier like any other. R184.3's
          // granted keywords ride along the same way.
          modifiers: [
            ...current.modifiers,
            ...(copySourceId === undefined
              ? []
              : [
                  {
                    id: `copy-${tokenId}`,
                    targetId: tokenId,
                    modification: {
                      layer: "trait" as const,
                      op: "copyOf" as const,
                      sourceId: copySourceId,
                    },
                    duration: "permanent" as const,
                  },
                ]),
            ...(effect.grants ?? []).map((keyword, n) => ({
              id: `grant-${tokenId}-${n}`,
              targetId: tokenId,
              modification: {
                layer: "ability" as const,
                op: "grantKeyword" as const,
                keyword,
              },
              duration: "permanent" as const,
            })),
          ],
        };

        events.push({
          type: "tokenCreated",
          playerId: context.controller,
          cardId: tokenId,
          token: effect.token,
        });

        // Nami, Headstrong, Sun Disc: "the next (time you play a) unit this
        // turn": a unit token is a unit played (R185.2.a), so it takes the
        // bonus exactly as `enterBoard` gives it to a card.
        const bonus =
          card.type === "unit"
            ? current.modifiers.find((m) => m.targetId === context.controller && m.modification.op === "nextUnitPlayedBonus")
            : undefined;
        if (bonus !== undefined) {
          const readyOnly = bonus.modification.op === "nextUnitPlayedBonus" && bonus.modification.readyOnly === true;
          current = {
            ...current,
            modifiers: current.modifiers.filter((m) => m.id !== bonus.id),
            permanents: {
              ...current.permanents,
              [tokenId]: { ...current.permanents[tokenId]!, exhausted: false, ...(readyOnly ? {} : { buffed: true as const }) },
            },
          };
          if (!readyOnly) events.push({ type: "buffed", playerId: context.controller, cardId: tokenId });
        }
        // Boy Who Shattered Time, Last Caress — a unit token is "the next
        // unit you play" as surely as a card is (R185.2.a).
        if (card.type === "unit") current = takeNextUnitRiders(current, context.controller, tokenId);

        // R185.2.a / R350.2: every card text that makes a token says "play",
        // and a token "can still be Played". So its arrival is a unit (or
        // gear) played: its own Play Effects (R383.4.a, [Weaponmaster] and
        // [Vision] included) and other cards' "when you play a unit" see it.
        // `token` keeps "when you play a card" away (R185: "Tokens are not
        // cards"). A Reflection's text withholds the copied card's play
        // effects ("I don't get that card's play effects").
        events.push({
          type: "unitPlayed",
          playerId: context.controller,
          cardId: tokenId,
          location,
          token: true,
          ...(copySourceId !== undefined ? { noPlayEffects: true as const } : {}),
        });
      }

      return { state: current, events };
    }

    case "delay":
      return {
        state: {
          ...state,
          delayed: [
            ...state.delayed,
            {
              id: `delayed-${state.delayed.length}-${context.sourceId}`,
              at: effect.at,
              controller: context.controller,
              sourceId: context.sourceId,
              effect: effect.effect,
              // R355.5 — the choices were made when this was scheduled.
              targets: [...context.targets],
              // R359.3.f.3 — what the trigger read off its condition stays linked.
              ...(context.eventLocation !== undefined ? { eventLocation: context.eventLocation } : {}),
            },
          ],
        },
        events: [
          {
            type: "effectScheduled",
            playerId: context.controller,
            cardId: context.sourceId,
            at: effect.at,
          },
        ],
      };

    case "recall": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      const permanent = state.permanents[targetId];
      if (permanent === undefined) return { state, events: [] };

      const to = controllerOf(state, targetId);
      return {
        state: {
          ...state,
          permanents: {
            ...state.permanents,
            [targetId]: {
              ...permanent,
              location: { kind: "base", player: to },
            },
          },
        },
        events: [{ type: "unitRecalled", playerId: to, cardId: targetId }],
      };
    }

    case "returnToHand": {
      const targetId = context.targets[effect.targetIndex];
      const permanent = targetId === undefined ? undefined : state.permanents[targetId];
      // Swift Scout — "…into your hand from your Champion Zone". R108.3.d's
      // zone is not the board, so it is a move between two of a player's own
      // zones rather than a permanent leaving play.
      const waiting =
        targetId === undefined || permanent !== undefined
          ? undefined
          : state.turnOrder.find(
              (id) => state.players[id]?.champion === targetId,
            );
      if (targetId !== undefined && waiting !== undefined) {
        const seat = seatOf(state, waiting);
        return {
          state: {
            ...state,
            players: {
              ...state.players,
              [waiting]: {
                ...seat,
                champion: null,
                hand: [...seat.hand, targetId],
              },
            },
          },
          events: [
            { type: "returnedToHand", playerId: waiting, cardId: targetId },
          ],
        };
      }
      // Pack of Wonders — a facedown card returned to its owner's hand. R421.4:
      // it is revealed as it changes zones (`ownFacedown` has already ruled out
      // one that cannot be).
      const hidden = targetId === undefined ? undefined : everyFacedown(state).find((entry) => entry.cardId === targetId);
      if (targetId !== undefined && hidden !== undefined) {
        const shown = revealFacedown(state, targetId, hidden.battlefieldId, hidden.controller);
        const out = clearFacedown(shown.state, hidden.battlefieldId, targetId);
        const seat = seatOf(out, hidden.controller);
        return {
          state: { ...out, players: { ...out.players, [hidden.controller]: { ...seat, hand: [...seat.hand, targetId] } } },
          events: [...shown.events, { type: "returnedToHand", playerId: hidden.controller, cardId: targetId }],
        };
      }
      if (targetId === undefined || permanent === undefined) {
        return { state, events: [] };
      }
      // Gangplank, Naval — "would … return me to hand, give me +3 [M] instead".
      const pumped = harmReplaced(state, targetId, context);
      if (pumped !== undefined) return pumped;
      // R56 — it is the *owner's* hand, not the current controller's.
      const owner = ownerOf(permanent);
      const { [targetId]: _gone, ...permanents } = state.permanents;
      // R186.1 — "If a token is put into any Non-Board Zone besides the
      // chain, it ceases to exist immediately after moving to its new zone."
      // A token bounced by Gust or Star-Crossed is gone, not a card in hand
      // that can be played again.
      const token = state.cards[targetId]?.isToken === true;
      return {
        state: {
          ...state,
          permanents,
          players: {
            ...state.players,
            [owner]: {
              ...seatOf(state, owner),
              hand: token
                ? seatOf(state, owner).hand
                : [...seatOf(state, owner).hand, targetId],
            },
          },
        },
        events: [{ type: "returnedToHand", playerId: owner, cardId: targetId, from: permanent.location }],
      };
    }

    case "banish": {
      const targetId = context.targets[effect.targetIndex];
      const permanent = targetId === undefined ? undefined : state.permanents[targetId];
      if (targetId === undefined || permanent === undefined) {
        return { state, events: [] };
      }
      const owner = ownerOf(permanent);
      const { [targetId]: _gone, ...permanents } = state.permanents;
      // R186.1 — a banished token ceases to exist rather than landing.
      const token = state.cards[targetId]?.isToken === true;
      return {
        state: {
          ...state,
          permanents,
          players: {
            ...state.players,
            [owner]: {
              ...seatOf(state, owner),
              banished: token
                ? seatOf(state, owner).banished
                : [...seatOf(state, owner).banished, targetId],
            },
          },
        },
        events: [{ type: "banished", playerId: owner, cardId: targetId }],
      };
    }

    // Elnuk Herd — "recycle me": R416.1, off the board to the bottom of its
    // owner's Main Deck. `execute` drops what was tracked on it (R124).
    case "recyclePermanent": {
      const targetId = context.targets[effect.targetIndex];
      const permanent = targetId === undefined ? undefined : state.permanents[targetId];
      if (targetId === undefined || permanent === undefined) {
        return { state, events: [] };
      }
      // R416.1.c — "Each player Recycles cards to their own Main Deck".
      const owner = ownerOf(permanent);
      const { [targetId]: _gone, ...permanents } = state.permanents;
      // R186.1 — a recycled token ceases to exist rather than landing.
      const token = state.cards[targetId]?.isToken === true;
      return {
        state: {
          ...state,
          permanents,
          players: {
            ...state.players,
            [owner]: {
              ...seatOf(state, owner),
              mainDeck: token
                ? seatOf(state, owner).mainDeck
                : [...seatOf(state, owner).mainDeck, targetId],
            },
          },
        },
        events: [{ type: "cardRecycled", playerId: owner, cardId: targetId }],
      };
    }

    // Endless Riches — "banish your hand and trash". R427: straight to
    // Banishment, which is neither a discard nor anything a trash watches.
    case "banishZones": {
      const seat = seatOf(state, context.controller);
      const moved = effect.zones.flatMap((zone) => seat[zone]);
      if (moved.length === 0) return { state, events: [] };
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: {
              ...seat,
              ...(effect.zones.includes("hand") ? { hand: [] } : {}),
              ...(effect.zones.includes("trash") ? { trash: [] } : {}),
              banished: [...seat.banished, ...moved],
            },
          },
        },
        events: moved.map((cardId) => ({ type: "banished" as const, playerId: context.controller, cardId })),
      };
    }

    case "ready":
    case "buff":
    case "stun": {
      const targetId = context.targets[effect.targetIndex];
      const permanent = targetId === undefined ? undefined : state.permanents[targetId];
      // Jayce, Brilliant Inventor — "ready something": a rune or a Legend is
      // chosen like a permanent (`orRune`, `orLegend`) and readied where its
      // status is kept. R414.1 — readying a ready object does nothing.
      if (effect.op === "ready" && targetId !== undefined && permanent === undefined) {
        const rune = state.runes[targetId];
        if (rune !== undefined) {
          if (!rune.exhausted) return { state, events: [] };
          return {
            state: { ...state, runes: { ...state.runes, [targetId]: { ...rune, exhausted: false } } },
            events: [{ type: "objectReadied", playerId: context.controller, cardId: targetId }],
          };
        }
        // Any legend in a Legend Zone, one Neeko added included (R107.4.d.1).
        if (legendSeat(state, targetId) !== undefined) {
          if (!legendExhausted(state, targetId)) return { state, events: [] };
          return {
            state: withLegendStatus(state, targetId, { exhausted: false }),
            events: [{ type: "objectReadied", playerId: context.controller, cardId: targetId }],
          };
        }
      }
      if (targetId === undefined || permanent === undefined) {
        return { state, events: [] };
      }

      // Maduli the Gatekeeper — "I can't be readied"; Mageseeker Warden —
      // "spells and abilities can't ready enemy units and gear". This is a
      // spell or ability doing it, which is the half the Warden restricts;
      // R315.1's Awaken asks the same question without that flag.
      if (
        effect.op === "ready" &&
        restricted(state, targetId, "beReadied", { bySpellOrAbility: true })
      ) {
        return { state, events: [] };
      }

      // R415.1.c, R426.1.b.1, R423.1.a.1 — all three are no-ops on a unit that
      // is already in the target state, and R426.1.c makes that observable:
      // "if it was buffed this way" is false, so a linked effect will not fire.
      // Lee Sin, Ascetic "can have any number of buffs": another one counts.
      if (
        effect.op === "buff" &&
        permanent.buffed === true &&
        abilitiesOf(state, targetId).some((a) => a.kind === "passive" && a.modification.op === "unlimitedBuffs")
      ) {
        return {
          state: {
            ...state,
            permanents: { ...state.permanents, [targetId]: { ...permanent, extraBuffs: (permanent.extraBuffs ?? 0) + 1 } },
          },
          events: [{ type: "buffed", playerId: context.controller, cardId: targetId }],
        };
      }
      const already =
        (effect.op === "ready" && !permanent.exhausted) ||
        (effect.op === "buff" && permanent.buffed === true) ||
        (effect.op === "stun" && permanent.stunned === true);
      if (already) return { state, events: [] };
      // Gangplank, Naval — "would stun me … give me +3 [M] instead".
      if (effect.op === "stun") {
        const pumped = harmReplaced(state, targetId, context);
        if (pumped !== undefined) return pumped;
      }

      const updated =
        effect.op === "ready"
          ? { ...permanent, exhausted: false }
          : effect.op === "buff"
            ? { ...permanent, buffed: true as const }
            : { ...permanent, stunned: true as const };

      const changed: GameState = { ...state, permanents: { ...state.permanents, [targetId]: updated } };
      return {
        state: changed,
        events: [
          {
            type: effect.op === "ready" ? "objectReadied" : effect.op === "buff" ? "buffed" : "stunned",
            playerId: context.controller,
            cardId: targetId,
          },
        ],
      };
    }

    case "moveUnit": {
      const targetId = context.targets[effect.targetIndex];
      const permanent = targetId === undefined ? undefined : state.permanents[targetId];
      if (targetId === undefined || permanent === undefined) {
        return { state, events: [] };
      }
      // Moonfall's "that battlefield" — one of the spell's own choices, so it
      // arrives as an index rather than being worked out here. A choice that
      // named nothing leaves the unit where it is, which is what R355.8's
      // declined optional target amounts to.
      const marker =
        effect.to === "unitLocation" && effect.atTargetIndex !== undefined
          ? state.permanents[context.targets[effect.atTargetIndex] ?? ""]?.location
          : undefined;
      const chosen =
        effect.to === "chosenBattlefield" && effect.atTargetIndex !== undefined
          ? context.targets[effect.atTargetIndex]
          : marker?.kind === "battlefield"
            ? marker.id
            : undefined;
      if (effect.to === "chosenBattlefield" || effect.to === "unitLocation") {
        if (chosen === undefined || state.battlefields[chosen] === undefined) {
          return { state, events: [] };
        }
        // R446.1 — a Move is a change of position: Charm naming the
        // battlefield the unit already stands at moves nothing.
        if (permanent.location.kind === "battlefield" && permanent.location.id === chosen) {
          return { state, events: [] };
        }
      }

      const mover = controllerOf(state, targetId);
      // Ride the Wind — a `location` choice: a battlefield, or the mover's own
      // base named by its controller. R446.1 makes a Move a change of
      // position, so a destination it already stands at moves nothing.
      if (effect.to === "chosenLocation") {
        const named =
          effect.atTargetIndex === undefined
            ? undefined
            : context.targets[effect.atTargetIndex];
        const place =
          named === undefined ? undefined : locationNamedBy(state, named, mover);
        if (place === undefined || sameLocation(place, permanent.location)) {
          return { state, events: [] };
        }
        if (effect.viaBase === true && place.kind === "battlefield" && permanent.location.kind === "battlefield") {
          return { state, events: [] };
        }
        const to: Location =
          place.kind === "battlefield" &&
          closedToOutsiders(state, place.id, mover)
            ? { kind: "base", player: mover }
            : place;
        // R447.2.c's recall of a unit already in its base goes nowhere.
        if (sameLocation(to, permanent.location)) return { state, events: [] };
        // R359.3.e.6 — a move a restriction forbids ("they can't move it this
        // turn") is ignored, even when a spell does the moving: the rules'
        // own example is Ride the Wind on a unit that can't leave.
        if (movementRestricted(state, targetId, to, context.controller)) return { state, events: [] };
        // Gravity Field — the mover pays to move a unit there, or it stays;
        // once for a move of several units (R204.4, `tollPaid`).
        const toll = context.tollPaid === true ? { state, events: [] } : payMoveTax(state, to, context.controller);
        if (toll === undefined) return { state, events: [] };
        return {
          state: {
            ...toll.state,
            permanents: {
              ...toll.state.permanents,
              [targetId]: { ...permanent, location: to },
            },
            battlefields: contestOnArrival(toll.state.battlefields, to, mover),
          },
          events: [
            ...toll.events,
            {
              type: "unitMoved",
              playerId: mover,
              cardId: targetId,
              from: permanent.location,
              to,
              by: context.controller,
            },
          ],
        };
      }
      const named =
        effect.to === "eventLocation"
          ? context.eventLocation
          : effect.to === "sourceLocation"
            ? context.sourceLocation
            : undefined;
      // A destination the effect names but cannot resolve is not an excuse to
      // pick a different one. "Move an enemy unit to that battlefield" once
      // fell through to *the unit's own base* when the battlefield could not
      // be worked out, which is a different effect wearing the same name.
      if (chosen === undefined && effect.to !== "base" && named === undefined) {
        return { state, events: [] };
      }
      const wanted: Location =
        chosen !== undefined
          ? { kind: "battlefield", id: chosen }
          : (named ?? { kind: "base", player: mover });
      // R447.2.c — "If an action would require a Move that would cause a Unit
      // to become present in a Location where it cannot move for any reason …
      // it instead Recalls." A recall goes to the controller's Base (R455).
      const to: Location =
        wanted.kind === "battlefield" &&
        closedToOutsiders(state, wanted.id, mover)
          ? { kind: "base", player: mover }
          : wanted;
      // R446.1 — a Move is a permanent "changing its position from any space
      // on the Board to another space" (R420.1: "between two Locations"). A
      // destination the unit already stands at is no Move: nothing happens,
      // no `unitMoved` is reported, and nothing that waits for a move sees
      // one (Apprentice Smith drew off "moves" from its base to its base).
      // Checked here for every way an effect names a destination (the base,
      // "here", "there", a recall in place of a closed battlefield).
      if (sameLocation(to, permanent.location)) return { state, events: [] };
      // R359.3.e.6 — a move a restriction forbids ("they can't move it this
      // turn") is ignored, even when a spell does the moving: the rules'
      // own example is Ride the Wind on a unit that can't leave.
      if (movementRestricted(state, targetId, to, context.controller)) return { state, events: [] };
      // Gravity Field — the mover pays to move a unit there, or it stays;
      // once for a move of several units (R204.4, `tollPaid`).
      const toll = context.tollPaid === true ? { state, events: [] } : payMoveTax(state, to, context.controller);
      if (toll === undefined) return { state, events: [] };

      return {
        state: {
          ...toll.state,
          permanents: {
            ...toll.state.permanents,
            [targetId]: { ...permanent, location: to },
          },
          battlefields: contestOnArrival(toll.state.battlefields, to, mover),
        },
        events: [
          ...toll.events,
          {
            type: "unitMoved",
            playerId: controllerOf(state, targetId),
            cardId: targetId,
            from: permanent.location,
            to,
            by: context.controller,
          },
        ],
      };
    }

    case "kill": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      if (state.permanents[targetId] === undefined) return { state, events: [] };
      // Mordekaiser, Twice Slain — "you may kill a friendly unit to … instead":
      // a replacement that names what pays for it is a choice its controller
      // makes (R371.2.b, R372), so the kill stops to ask before anything dies
      // (R370.1.c). The answer is kept for the kill below.
      const paidChoice = effect.replacementAsked === true ? undefined : paidDeathChoice(state, targetId);
      if (paidChoice !== undefined) {
        return {
          state,
          events: [],
          pause: {
            decision: {
              player: controllerOf(state, targetId),
              prompt: { kind: "orderReplacements", subject: targetId, legal: paidChoice.legal, kills: paidChoice.kills },
            },
            resume: { ...effect, replacementAsked: true },
            context,
          },
        };
      }
      const answered = effect.replacementAsked === true ? (context.answer ?? [])[0] : undefined;
      const picks: Record<CardId, CardId> = answered === undefined ? {} : { [targetId]: answered };
      // The answer was this kill's; what follows it (Detonate's draw, An
      // Offer You Can't Refuse's token) asks its own questions afresh.
      if (effect.replacementAsked === true) {
        const { answer: _used, ...fresh } = context;
        context = fresh;
      }
      // Immortal Phoenix — "when you kill a unit with a spell": noted on the unit.
      state = markSpellKill(state, targetId, context, state.permanents[targetId]!.damage);
      if (effect.controllerDraws === undefined && effect.controllerThen === undefined) return killUnitsUnasked(state, [targetId], picks);
      // Detonate — "Kill a gear. Its controller draws 2." Whoever controlled
      // it as it died, noted before the kill takes it off the board.
      const its = controllerOf(state, targetId);
      const killed = killUnitsUnasked(state, [targetId], picks);
      // An Offer You Can't Refuse — "Its controller plays a Gold gear token
      // exhausted." A linked instruction (R359.3.e.14): it reads the gear's
      // controller, and it still happens if the kill was replaced (a negated
      // instruction does not negate what follows, 2026-10-09).
      if (effect.controllerThen !== undefined) {
        const then = execute(killed.state, effect.controllerThen, { ...context, controller: its });
        return { ...then, events: [...killed.events, ...then.events] };
      }
      if (effect.controllerDraws === undefined) return killed;
      // Vendetta FAQ (2026-08-14): a unit another effect has taken off the board
      // in place of its death (Smite's banish) has no controller left to read,
      // so nobody draws. One whose death was replaced but who stands on the
      // board (Zhonya's Hourglass), and one that died, still have one.
      if (killed.state.permanents[targetId] === undefined && !killed.events.some((e) => e.type === "unitKilled" && e.cardId === targetId)) {
        return killed;
      }
      const drawn = drawCards(killed.state, its, effect.controllerDraws);
      return { state: drawn.state, events: [...killed.events, ...drawn.events] };
    }

    case "killSelf": {
      if (state.permanents[context.sourceId] === undefined) {
        return { state, events: [] };
      }
      // Mordekaiser, Twice Slain — "Kill me" ([Temporary], "Kill me at end of
      // turn", Noxian Guillotine) is a kill like any other: his controller is
      // asked first, as `kill` asks (R371.2.a, R372).
      if (effect.replacementAsked !== true) {
        const asked = deathQuestion(state, [context.sourceId], {});
        if (asked !== undefined) {
          return { state, events: [], pause: { decision: asked.decision, resume: { op: "killSelf", replacementAsked: true }, context } };
        }
        // R372 orders the replacements; it does not cancel the death. Nobody
        // can be asked here, so the first offered is taken, as `kill` does.
        return killUnitsUnasked(state, [context.sourceId]);
      }
      const answeredSelf = (context.answer ?? [])[0];
      return killUnitsUnasked(state, [context.sourceId], answeredSelf === undefined ? {} : { [context.sourceId]: answeredSelf });
    }

    case "killBatch": {
      const { answer: given, ...clean } = context;
      const picks: Record<CardId, CardId> = { ...(effect.picks ?? {}) };
      const said = effect.asking === undefined ? undefined : (given ?? [])[0];
      if (effect.asking !== undefined && said !== undefined) picks[effect.asking] = said;
      const ids = effect.ids.filter((id) => state.permanents[id] !== undefined);
      const asked = deathQuestion(state, ids, picks);
      if (asked !== undefined) {
        return { state, events: [], pause: { decision: asked.decision, resume: { ...effect, picks, asking: asked.cardId }, context: clean } };
      }
      let current = state;
      if (effect.markSpellKills === true) {
        for (const id of ids) current = markSpellKill(current, id, clean, current.permanents[id]!.damage);
      }
      return effect.firstOffered === true ? killTakingFirst(current, ids, picks) : killUnitsUnasked(current, ids, picks);
    }

    case "killAllUnits": {
      const all = Object.values(state.permanents)
        .filter((p) => isUnit(state, p.cardId))
        .map((p) => p.cardId);
      // Mordekaiser, Twice Slain — his controller is asked before they all die
      // (R373.1.a: a unit he kills to pay may be one dying here anyway).
      if (deathQuestion(state, all, {}) !== undefined) {
        return execute(state, { op: "killBatch", ids: all, firstOffered: true }, context);
      }
      // R372 — when two replacements contend for one death its controller
      // orders them; resolving one at a time, the first offered is taken.
      return killTakingFirst(state, all, {});
    }

    case "killOthersNamedHere": {
      const here = state.permanents[context.sourceId]?.location ?? context.sourceLocation;
      if (here === undefined) return { state, events: [] };
      const others = Object.values(state.permanents)
        .filter(
          (p) =>
            p.cardId !== context.sourceId &&
            state.cards[p.cardId]?.name === effect.name &&
            sameLocation(p.location, here) &&
            controllerOf(state, p.cardId) === context.controller,
        )
        .map((p) => p.cardId);
      if (others.length === 0) return { state, events: [] };
      // R412 — one kill of them all; R372's ordering cannot be asked here.
      return killUnitsUnasked(state, others);
    }

    case "becomeUnitGear": {
      const gearId = context.targets[effect.targetIndex];
      const gear = gearId === undefined ? undefined : state.permanents[gearId];
      // The choice that would have been made is still made: a previous unit
      // gear of this source's stops being one even if the new one is gone.
      let current = endUnitGearsOf(state, context.sourceId, gearId);
      if (gearId === undefined || gear === undefined || current.cards[gearId]?.type !== "gear") {
        return { state: current, events: [] };
      }
      // Choosing the gear that already is this source's unit gear changes nothing.
      if (isUnit(current, gearId)) return { state: current, events: [] };
      // "Might equal to its Energy cost": the cost it has now (R477.1).
      const might = characteristicsOf(current, gearId).cost.energy;
      const events: GameEvent[] = [];
      let placed = current.permanents[gearId] ?? gear;
      // R143.5.b — it detaches as it becomes a unit, staying where it is.
      if (placed.attachedTo !== undefined) {
        const { attachedTo: host, ...loose } = placed;
        placed = loose;
        events.push({ type: "detached", playerId: controllerOf(current, gearId), cardId: gearId, fromCardId: host });
      }
      const controller = controllerOf(current, gearId);
      current = {
        ...current,
        permanents: { ...current.permanents, [gearId]: placed },
        modifiers: [
          ...current.modifiers,
          {
            id: `unitGear-${current.modifiers.length}-${gearId}`,
            targetId: gearId,
            modification: { layer: "trait", op: "becomeUnit", might, by: context.sourceId },
            duration: "permanent",
          },
        ],
        // R190.3.a — a unit at a battlefield its controller does not control
        // applies Contested there.
        battlefields: contestOnArrival(current.battlefields, placed.location, controller),
      };
      return { state: current, events };
    }

    case "killAnyNumber": {
      const legal = legalTargets(state, context.controller, effect.among, context.sourceId);
      if (effect.picked !== true) {
        if (legal.length === 0) return { state, events: [] };
        return {
          state,
          events: [],
          pause: {
            // "Any number": every subset, none included (R355.13).
            decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: Number.MAX_SAFE_INTEGER } },
            resume: { ...effect, picked: true },
            context,
          },
        };
      }
      const chosen = [...new Set((context.answer ?? []).filter((id) => legal.includes(id)))];
      if (chosen.length === 0) return { state, events: [] };
      const killed = killUnitsUnasked(state, chosen);
      // "That many": the ones that died, a replaced death not among them.
      const died = chosen.filter((id) => killed.state.permanents[id] === undefined).length;
      if (effect.then === undefined || died === 0) return { state: killed.state, events: killed.events };
      const { answer: _used, ...clean } = context;
      const then = withCount(effect.then, died);
      const rest = execute(killed.state, then, clean);
      return { ...rest, events: [...killed.events, ...rest.events] };
    }

    case "banishThenReplayMany": {
      const x = context.paidX ?? 0;
      const mine = Object.values(state.permanents)
        .filter((p) => isUnit(state, p.cardId) && controllerOf(state, p.cardId) === context.controller)
        .map((p) => p.cardId);
      if (x <= 0 || mine.length === 0) return { state, events: [] };
      // "That many": all of them when there are no more than that; otherwise
      // its controller picks which, exactly that many.
      let picked: CardId[];
      if (mine.length <= x) {
        picked = mine;
      } else if (effect.picked === true) {
        picked = [...new Set((context.answer ?? []).filter((id) => mine.includes(id)))];
        if (picked.length !== x) picked = mine.slice(0, x);
      } else {
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: mine, keep: x } },
            resume: { ...effect, picked: true },
            context,
          },
        };
      }
      // R427 — banished together. R719.5: what was attached to one detaches
      // and stays (the cleanup recalls loose gear, R149.3). R186.1: a token
      // ceases to exist and is not played back.
      let current = state;
      const events: GameEvent[] = [];
      const left: { cardId: CardId; owner: PlayerId; from: Location }[] = [];
      for (const cardId of picked) {
        const permanent = current.permanents[cardId];
        if (permanent === undefined) continue;
        const owner = ownerOf(permanent);
        const { [cardId]: _gone, ...others } = current.permanents;
        for (const [otherId, other] of Object.entries(others)) {
          if (other.attachedTo !== cardId) continue;
          const { attachedTo: _host, ...loose } = other;
          others[otherId] = loose;
        }
        const token = current.cards[cardId]?.isToken === true;
        const seat = seatOf(current, owner);
        current = {
          ...current,
          permanents: others,
          players: { ...current.players, [owner]: token ? seat : { ...seat, banished: [...seat.banished, cardId] } },
        };
        events.push({ type: "banished", playerId: owner, cardId });
        if (!token) left.push({ cardId, owner, from: permanent.location });
      }
      // R124.1 — each comes back a new object.
      current = forgetObjects(current, picked);
      if (left.length === 0) return { state: current, events };
      const { answer: _used, ...clean } = context;
      const rest = execute(current, { op: "replayBanished", left }, clean);
      return { ...rest, events: [...events, ...rest.events] };
    }

    case "replayBanished": {
      // Only what is still in its owner's Banishment can be played back.
      const left = effect.left.filter((entry) => state.players[entry.owner]?.banished.includes(entry.cardId) === true);
      if (left.length === 0) return { state, events: [] };
      const owner = turnOrderFrom(state, state.turn.player).find((id) => left.some((entry) => entry.owner === id));
      if (owner === undefined) return { state, events: [] };
      const theirs = left.filter((entry) => entry.owner === owner);
      const answer = context.answer ?? [];
      const { answer: _used, ...clean } = context;
      let next = effect.next;
      if (next === undefined || !theirs.some((entry) => entry.cardId === next)) {
        if (theirs.length === 1) {
          next = theirs[0]!.cardId;
        } else if (effect.asking === "unit" && theirs.some((entry) => entry.cardId === answer[0])) {
          next = answer[0]!;
        } else {
          // "You choose the order" — each owner, of their own units.
          return {
            state,
            events: [],
            pause: {
              decision: { player: owner, prompt: { kind: "chooseFromRevealed", legal: theirs.map((entry) => entry.cardId), keep: 1 } },
              resume: { op: "replayBanished", left, asking: "unit" },
              context: clean,
            },
          };
        }
      }
      const entry = theirs.find((each) => each.cardId === next)!;
      // "To the same location or to their base": a battlefield it stood at is
      // a choice; a base can only be the owner's own (R56).
      const same = entry.from.kind === "battlefield" && state.battlefields[entry.from.id] !== undefined ? entry.from.id : undefined;
      let place = effect.place;
      if (place === undefined) {
        if (same === undefined) {
          place = owner;
        } else if (effect.asking === "place" && (answer[0] === same || answer[0] === owner)) {
          place = answer[0]!;
        } else {
          return {
            state,
            events: [],
            pause: {
              decision: { player: owner, prompt: { kind: "chooseFromRevealed", legal: [same, owner], keep: 1 } },
              resume: { op: "replayBanished", left, next, asking: "place" },
              context: clean,
            },
          };
        }
      }
      // R462.2.a — a battlefield whose fight it has no part in sends it home.
      const destination: Location =
        place === same && same !== undefined && !closedToOutsiders(state, same, owner)
          ? { kind: "battlefield", id: same }
          : { kind: "base", player: owner };
      const settled: Effect = { op: "replayBanished", left, next, place };
      // R419.3.b / R355.1.a — its optional additional cost is offered again.
      const ask = askPlayExtra(state, clean, settled, next, owner);
      if (ask !== undefined) return ask;
      const extra = payChosenExtra(state, clean, next, "banished", owner);
      const seat = seatOf(extra.state, owner);
      const out: GameState = {
        ...extra.state,
        players: { ...extra.state.players, [owner]: { ...seat, banished: seat.banished.filter((id) => id !== next) } },
      };
      const entered = enterBoard(out, owner, next, destination, {
        playedFrom: "banished",
        ...(extra.paid ? { paidAdditionalCost: true } : {}),
      });
      const remaining = left.filter((each) => each.cardId !== next);
      const played = [...extra.events, ...entered.events];
      if (remaining.length === 0) return { state: entered.state, events: played };
      const rest = execute(entered.state, { op: "replayBanished", left: remaining }, clean);
      return { ...rest, events: [...played, ...rest.events] };
    }

    case "moveGear": {
      const gearId = context.targets[effect.targetIndex];
      const gear = gearId === undefined ? undefined : state.permanents[gearId];
      const battlefieldId = context.targets[effect.atTargetIndex];
      if (gearId === undefined || gear === undefined) return { state, events: [] };
      if (battlefieldId === undefined || state.battlefields[battlefieldId] === undefined) return { state, events: [] };
      // A gear that is a unit as well moves as a unit does: it contests where
      // it arrives (R190.3.a) and answers to what restricts a unit's move.
      if (isUnit(state, gearId)) {
        return execute(state, { op: "moveUnit", targetIndex: effect.targetIndex, to: "chosenBattlefield", atTargetIndex: effect.atTargetIndex }, context);
      }
      // R718.5.c — an Attached card "cannot be moved separately".
      if (gear.attachedTo !== undefined) return { state, events: [] };
      const to: Location = { kind: "battlefield", id: battlefieldId };
      // R446.1 — a Move is a change of position; where it already is, is none.
      if (sameLocation(to, gear.location)) return { state, events: [] };
      return {
        state: { ...state, permanents: { ...state.permanents, [gearId]: { ...gear, location: to } } },
        events: [
          {
            type: "unitMoved",
            playerId: controllerOf(state, gearId),
            cardId: gearId,
            from: gear.location,
            to,
            by: context.controller,
            gear: true,
          },
        ],
      };
    }

    case "defenderKillsHere": {
      const here = state.permanents[context.sourceId]?.location ?? context.sourceLocation;
      if (here === undefined || here.kind !== "battlefield") return { state, events: [] };
      const atHere = Object.values(state.permanents).filter(
        (p) => isUnit(state, p.cardId) && sameLocation(p.location, here),
      );
      // R464.2.e — the defender is whoever's units are defending here; with
      // none designated yet, the opponent standing here.
      const defending = atHere.find((p) => p.designation === "defender");
      const defender =
        defending !== undefined
          ? controllerOf(state, defending.cardId)
          : atHere.map((p) => controllerOf(state, p.cardId)).find((p) => p !== context.controller);
      if (defender === undefined || defender === context.controller) return { state, events: [] };
      const legal = atHere.filter((p) => controllerOf(state, p.cardId) === defender).map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      const then: Effect = { op: "kill", targetIndex: 0 };
      if (legal.length === 1) return execute(state, then, { ...context, targets: legal });
      return {
        state,
        events: [],
        pause: {
          decision: { player: defender, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: { op: "onPicked", legal, then },
          context,
        },
      };
    }

    case "banishFromOpponentHand": {
      const who = context.targets[effect.playerIndex];
      const opponent = isSeated(state, who) && who !== context.controller ? who : opponentsOf(state, context.controller)[0];
      if (opponent === undefined) return { state, events: [] };
      const hand = seatOf(state, opponent).hand;
      // R424 — revealed to everyone; the choice is the controller's.
      const shown: GameEvent[] = hand.map((cardId) => ({ type: "cardRevealed" as const, playerId: opponent, cardId }));
      if (hand.length === 0) return { state, events: shown };
      return {
        state,
        events: shown,
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...hand], keep: 1 } },
          resume: { op: "banishPickedUntilHold", player: opponent, from: [...hand] },
          context,
        },
      };
    }

    case "banishPickedUntilHold": {
      const picked = (context.answer ?? [])[0];
      const seat = seatOf(state, effect.player);
      if (picked === undefined || !effect.from.includes(picked) || !seat.hand.includes(picked)) return { state, events: [] };
      const banished: GameState = {
        ...state,
        players: {
          ...state.players,
          [effect.player]: { ...seat, hand: seat.hand.filter((id) => id !== picked), banished: [...seat.banished, picked] },
        },
      };
      // "When they hold, return it to their hand (even if I'm no longer on the
      // board)": R317.1.a's delayed ability, owned by the effect rather than
      // by the unit, so it outlives the unit. It watches the chosen player.
      return {
        state: {
          ...banished,
          delayed: [
            ...banished.delayed,
            {
              id: `delayed-${banished.delayed.length}-${context.sourceId}`,
              at: "whenPlayerHolds",
              controller: context.controller,
              sourceId: context.sourceId,
              effect: { op: "returnBanishedToHand", targetIndex: 1 },
              targets: [effect.player, picked],
            },
          ],
        },
        events: [{ type: "banished", playerId: effect.player, cardId: picked }],
      };
    }

    case "returnBanishedToHand": {
      const cardId = context.targets[effect.targetIndex];
      if (cardId === undefined) return { state, events: [] };
      const owner = state.turnOrder.find((seat) => seatOf(state, seat).banished.includes(cardId));
      if (owner === undefined) return { state, events: [] };
      const seat = seatOf(state, owner);
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [owner]: { ...seat, banished: seat.banished.filter((id) => id !== cardId), hand: [...seat.hand, cardId] },
          },
        },
        events: [{ type: "returnedToHand", playerId: owner, cardId }],
      };
    }

    case "playEquipmentToSource": {
      if (state.permanents[context.sourceId] === undefined) return { state, events: [] };
      // R711 — a card in hand is read on its printed values.
      const legal = seatOf(state, context.controller).hand.filter((cardId) => {
        const card = state.cards[cardId];
        return card?.type === "gear" && (card.tags ?? []).includes("Equipment") && card.cost.energy <= effect.maxEnergy;
      });
      // R419.3.c — nothing eligible, nothing happens.
      if (legal.length === 0) return { state, events: [] };
      const rest: Effect = { op: "takeEquipmentToSource", legal };
      if (legal.length === 1) return execute(state, rest, { ...context, answer: legal });
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: rest,
          context,
        },
      };
    }

    case "takeEquipmentToSource": {
      const gearId = context.answer?.[0];
      const { answer: _used, ...clean } = context;
      if (gearId === undefined || !effect.legal.includes(gearId)) return { state, events: [] };
      if (!seatOf(state, context.controller).hand.includes(gearId)) return { state, events: [] };
      if (state.permanents[context.sourceId] === undefined) return { state, events: [] };
      {
        const ask = askPlayExtra(state, context, effect, gearId);
        if (ask !== undefined) return ask;
      }
      // R359.2.d — gear enters at its controller's base; R434.4 then takes it
      // to the unit it attaches to.
      const played = playOutOfTrash(state, context.controller, gearId, { kind: "base", player: context.controller }, "all", "hand", undefined, extraChosen(context, gearId));
      if (played.state.permanents[gearId] === undefined) return played;
      const attached = execute(played.state, { op: "attachSelf", targetIndex: 0 }, { ...clean, sourceId: gearId, targets: [context.sourceId] });
      return {
        state: attached.state,
        events: [...played.events, ...attached.events],
        // Shady Spectacles asks for its copy as it attaches; the answer comes back under this effect's own context.
        ...(attached.pause === undefined ? {} : { pause: { ...attached.pause, context: clean } }),
      };
    }

    case "recycleToPlayTagged": {
      const unitId = context.targets[effect.targetIndex];
      const permanent = unitId === undefined ? undefined : state.permanents[unitId];
      if (unitId === undefined || permanent === undefined) return { state, events: [] };
      // "The Might of the unit you recycled" — as it stood, before it left.
      const might = mightOf(state, unitId);
      const owner = ownerOf(permanent);
      const { [unitId]: _gone, ...permanents } = state.permanents;
      // R416.1 — to the bottom of its owner's Main Deck. R186.1 — a token
      // that leaves the board ceases to exist.
      const token = state.cards[unitId]?.isToken === true;
      const ownerSeat = seatOf(state, owner);
      const recycled: GameState = {
        ...state,
        permanents,
        players: {
          ...state.players,
          [owner]: { ...ownerSeat, mainDeck: token ? ownerSeat.mainDeck : [...ownerSeat.mainDeck, unitId] },
        },
      };
      const events: GameEvent[] = [{ type: "cardRecycled", playerId: owner, cardId: unitId }];
      // R711 — the trash is read on printed tags.
      const legal = seatOf(recycled, context.controller).trash.filter(
        (cardId) => state.cards[cardId]?.type === "unit" && (state.cards[cardId]?.tags ?? []).includes(effect.tag),
      );
      // R419.3.c — nothing eligible, nothing more happens.
      if (legal.length === 0) return { state: recycled, events };
      return {
        state: recycled,
        events,
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1, mayFund: true } },
          resume: { op: "takeTrashPlay", legal, reduceEnergy: might },
          context,
        },
      };
    }

    case "peekThenReveal": {
      const { answer, ...clean } = context;
      let current = state;
      const events: GameEvent[] = [];
      const seat = seatOf(state, effect.player);
      if (answer?.[0] === effect.top && seat.mainDeck[0] === effect.top) {
        // R416.1 — the looked-at card to the bottom of its deck.
        current = {
          ...state,
          players: { ...state.players, [effect.player]: { ...seat, mainDeck: [...seat.mainDeck.slice(1), effect.top] } },
        };
        events.push({ type: "cardRecycled", playerId: effect.player, cardId: effect.top });
      }
      const outcome = execute(current, effect.then, { ...clean, deckPeeked: true });
      return { ...outcome, events: [...events, ...outcome.events] };
    }

    case "playFromHand": {
      const seat = seatOf(state, context.controller);
      // R420.1.a (2026-10-09) — "play a unit" naming no zone may take it from
      // the Champion Zone as well as the hand.
      const zones = effect.anywhere === true && seat.champion !== null ? [...seat.hand, seat.champion] : seat.hand;
      const legal = zones.filter(
        (cardId) =>
          state.cards[cardId]?.type === "unit" &&
          // R711 — a card in a hand is read on its printed Might.
          (effect.belowMight === undefined || (state.cards[cardId]?.might ?? 0) < effect.belowMight),
      );
      // R419.3.c — nothing eligible, nothing happens.
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: {
              kind: "chooseFromRevealed",
              // "You may" — R355.13: declining is an answer too.
              legal: effect.optional === true ? [...legal, NO_TARGET] : legal,
              keep: 1,
              // R444.2.c — the Power still owed may be raised as it is chosen.
              ...(effect.ignore === "all" ? {} : { mayFund: true as const }),
            },
          },
          resume: {
            op: "takeFreeHandPlay",
            legal,
            ...(effect.ignore !== undefined ? { ignore: effect.ignore } : {}),
            ...(effect.anywhere === true ? { anywhere: true as const } : {}),
          },
          context,
        },
      };
    }

    case "takeFreeHandPlay": {
      const cardId = context.answer?.[0];
      const seat = seatOf(state, context.controller);
      const fromChampion = effect.anywhere === true && cardId !== undefined && seat.champion === cardId;
      if (cardId === undefined || !effect.legal.includes(cardId) || !(seat.hand.includes(cardId) || fromChampion)) {
        return { state, events: [] };
      }
      {
        const ask = askPlayExtra(state, context, effect, cardId);
        if (ask !== undefined) return ask;
      }
      if (effect.anywhere !== true) {
        // "…to your base": the only place, so there is nothing more to ask.
        return playOutOfTrash(state, context.controller, cardId, { kind: "base", player: context.controller }, effect.ignore, "hand", undefined, extraChosen(context, cardId));
      }
      // R355.2 — the controller's base or a battlefield they control, widened
      // by the card's own permissions (R355.2.b), less what a board
      // restriction forbids (R358.3.a) and a fight it may not join (R462.2).
      const places = validPlayLocations(state, context.controller, cardId).filter(
        (place) =>
          !cannotPlay(state, context.controller, cardId, place) &&
          !(place.kind === "battlefield" && closedToOutsiders(state, place.id, context.controller)),
      );
      const from = fromChampion ? "champion" : "hand";
      const only = places[0];
      if (only === undefined) return { state, events: [] };
      if (places.length === 1) {
        return playOutOfTrash(state, context.controller, cardId, only, effect.ignore, from, undefined, extraChosen(context, cardId));
      }
      const { answer: _used, ...clean } = context;
      const legal = places.map((place) => (place.kind === "base" ? context.controller : place.id));
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: { op: "placeFreeHandPlay", cardId, legal, ...(effect.ignore !== undefined ? { ignore: effect.ignore } : {}) },
          context: clean,
        },
      };
    }

    case "placeFreeHandPlay": {
      const named = context.answer?.[0];
      const seat = seatOf(state, context.controller);
      const from = seat.champion === effect.cardId ? "champion" : "hand";
      if (named === undefined || !effect.legal.includes(named)) return { state, events: [] };
      if (from === "hand" && !seat.hand.includes(effect.cardId)) return { state, events: [] };
      const place = locationNamedBy(state, named, context.controller);
      if (place === undefined) return { state, events: [] };
      return playOutOfTrash(state, context.controller, effect.cardId, place, effect.ignore, from, undefined, extraChosen(context, effect.cardId));
    }

    case "returnThenPlayWeaker": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      // R359.3.e.13 — "can 'look back' at its characteristics before it
      // changes zones": its Might as it stood on the board (R710).
      const before = mightOf(state, targetId);
      const returned = execute(state, { op: "returnToHand", targetIndex: effect.targetIndex }, context);
      // radiance-rules-update.md (Transpositionist): "If the unit didn't
      // change zones ... the activated ability will reference that unit's
      // current information." Gangplank, Naval's replaced return leaves him
      // here with +3 [M], and that is the Might read.
      const had = returned.state.permanents[targetId] !== undefined ? mightOf(returned.state, targetId) : before;
      const { answer: _none, ...clean } = context;
      const played = execute(
        returned.state,
        { op: "playFromHand", ignore: "all", belowMight: had, optional: true, anywhere: true },
        clean,
      );
      return { ...played, events: [...returned.events, ...played.events] };
    }

    case "revealTopsLowestDraws": {
      // R303.2.a — each player, in turn order from the controller.
      const tops = turnOrderFrom(state, context.controller).flatMap((player) => {
        const top = seatOf(state, player).mainDeck[0];
        return top === undefined ? [] : [{ player, cardId: top }];
      });
      if (tops.length === 0) return { state, events: [] };
      let current = state;
      const events: GameEvent[] = [];
      for (const { player, cardId } of tops) {
        events.push({ type: "cardRevealed", playerId: player, cardId });
        // Undertitan — "As I'm revealed from your deck".
        const lifted = revealedFromDeck(current, player, [cardId]);
        current = lifted.state;
        events.push(...lifted.events);
      }
      // R711 — cards in a Main Deck are read as printed.
      const energy = (cardId: CardId): number => current.cards[cardId]?.cost.energy ?? 0;
      const lowest = Math.min(...tops.map((each) => energy(each.cardId)));
      for (const { player, cardId } of tops) {
        const seat = seatOf(current, player);
        if (seat.mainDeck[0] !== cardId) continue;
        if (player === context.controller && energy(cardId) === lowest) {
          // "…draw it": the revealed card, into its owner's hand.
          current = {
            ...current,
            players: { ...current.players, [player]: { ...seat, mainDeck: seat.mainDeck.slice(1), hand: [...seat.hand, cardId] } },
          };
          events.push({ type: "cardDrawn", playerId: player, cardId });
          continue;
        }
        // R416.1 — "Recycle the rest": each to the bottom of its owner's deck.
        current = {
          ...current,
          players: { ...current.players, [player]: { ...seat, mainDeck: [...seat.mainDeck.slice(1), cardId] } },
        };
        events.push({ type: "cardRecycled", playerId: player, cardId });
      }
      return { state: current, events };
    }

    case "trimFacedown": {
      const chosen = (context.answer ?? []).slice(0, effect.count);
      const trimmed = trimFacedown(state, effect.battlefieldId, chosen);
      return trimmed;
    }

    case "playTrashTarget": {
      const cardId = context.targets[effect.targetIndex];
      if (cardId === undefined || !seatOf(state, context.controller).trash.includes(cardId)) return { state, events: [] };
      const { answer: _none, ...clean } = context;
      return execute(
        state,
        { op: "takeTrashPlay", legal: [cardId], ...(effect.ignore !== undefined ? { ignore: effect.ignore } : {}) },
        { ...clean, answer: [cardId] },
      );
    }

    case "gainXP": {
      if (effect.perFriendlyUnit === true) {
        const count = Object.values(state.permanents).filter(
          (p) => isUnit(state, p.cardId) && controllerOf(state, p.cardId) === context.controller,
        ).length;
        return execute(state, { op: "gainXP", amount: effect.amount * count }, context);
      }
      const player = seatOf(state, context.controller);
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: { ...player, xp: player.xp + effect.amount },
          },
          // Wily Newtfish — "If you've gained XP this turn". The per-turn
          // tally is cleared as each turn opens, like the trigger counts.
          ...(effect.amount > 0
            ? {
                triggeredThisTurn: {
                  ...state.triggeredThisTurn,
                  [`xpGained:${context.controller}`]: (state.triggeredThisTurn[`xpGained:${context.controller}`] ?? 0) + effect.amount,
                },
              }
            : {}),
        },
        events: [
          {
            type: "xpGained",
            playerId: context.controller,
            amount: effect.amount,
          },
        ],
      };
    }

    case "addEnergyToEach": {
      let current = state;
      const events: GameEvent[] = [];
      // Threshold of the Gray — "the attacker and defender each": the players
      // whose units are designated at the battlefield combat started at (R323.2,
      // R464.2.c.3), in turn order.
      const where = context.eventLocation;
      const fighting = Object.values(state.permanents)
        .filter((p) => where !== undefined && sameLocation(p.location, where) && p.designation !== undefined)
        .map((p) => controllerOf(state, p.cardId));
      for (const playerId of state.turnOrder.filter((id) => fighting.includes(id))) {
        current = withPool(current, playerId, (pool) =>
          creditEnergy(pool, effect.amount),
        );
        events.push({ type: "energyAdded", playerId, amount: effect.amount });
      }
      return { state: current, events };
    }

    case "swapMight": {
      const a = context.targets[effect.targetIndex];
      const b = context.targets[effect.otherIndex];
      if (a === undefined || b === undefined) return { state, events: [] };
      if (state.permanents[a] === undefined) return { state, events: [] };
      if (state.permanents[b] === undefined) return { state, events: [] };

      const mightA = mightOf(state, a);
      const mightB = mightOf(state, b);
      // R433.1.c — "If both attributes are the same numeric value, Swapping
      // has no effect." Not merely invisible: nothing is created to expire.
      if (mightA === mightB) return { state, events: [] };

      const difference = Math.abs(mightA - mightB);
      const raise = mightA < mightB ? a : b;
      const lower = mightA < mightB ? b : a;

      // Vendetta FAQ (2026-08-14), Switcheroo: the difference is reckoned first,
      // then the two effects are applied. Gangplank, Naval replaces the decrease
      // with +3 this turn and the other unit still gains the difference; Mel,
      // Newly Awakened makes the decrease 1 greater.
      const replacedLow = harmReplaced(state, lower, context);
      if (replacedLow !== undefined) {
        return {
          state: {
            ...replacedLow.state,
            modifiers: [
              ...replacedLow.state.modifiers,
              {
                id: `swap-up-${replacedLow.state.modifiers.length}-${raise}`,
                targetId: raise,
                modification: { layer: "arithmetic", op: "addMight", amount: difference },
                duration: effect.duration,
              },
            ],
          },
          events: [
            { type: "mightModified", playerId: context.controller, cardId: raise, amount: difference, duration: effect.duration },
            ...replacedLow.events,
          ],
        };
      }
      const decrease = difference + extraMinusMightFor(state, context.controller);

      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `swap-up-${state.modifiers.length}-${raise}`,
              targetId: raise,
              modification: {
                layer: "arithmetic",
                op: "addMight",
                amount: difference,
              },
              duration: effect.duration,
            },
            {
              id: `swap-down-${state.modifiers.length}-${lower}`,
              targetId: lower,
              modification: {
                layer: "arithmetic",
                op: "addMight",
                amount: -decrease,
              },
              duration: effect.duration,
            },
          ],
        },
        events: [
          {
            type: "mightModified",
            playerId: context.controller,
            cardId: raise,
            amount: difference,
            duration: effect.duration,
          },
          {
            type: "mightModified",
            playerId: context.controller,
            cardId: lower,
            amount: -decrease,
            duration: effect.duration,
          },
          // R433.1.b applies the swap as a decrease to the higher unit: a -[M]
          // effect, so its Might was reduced (Ahri, Confident).
          { type: "mightReduced", playerId: context.controller, cardId: lower, amount: decrease },
        ],
      };
    }

    case "swapLocations": {
      if (effect.otherIndex !== undefined) {
        // Smoke and Mirrors — the second chosen unit stands in for the source.
        const first = context.targets[effect.targetIndex];
        const second = context.targets[effect.otherIndex];
        if (first === undefined || second === undefined || state.permanents[first] === undefined) return { state, events: [] };
        return execute(state, { op: "swapLocations", targetIndex: 0 }, { ...context, sourceId: first, targets: [second] });
      }
      const targetId = context.targets[effect.targetIndex];
      const source = state.permanents[context.sourceId];
      if (targetId === undefined || source === undefined) {
        return { state, events: [] };
      }
      const target = state.permanents[targetId];
      if (target === undefined) return { state, events: [] };
      // R446.1 — a Move is a change of position: Tideturner swapping with a
      // unit already beside it moves neither.
      if (sameLocation(source.location, target.location)) return { state, events: [] };
      // R359.3.e.6 — a swap is two Moves; if either unit can't make its half
      // (Jagged Cutlass: "can't be moved by enemy spells and abilities"),
      // neither moves.
      if (
        movementRestricted(state, context.sourceId, target.location, context.controller) ||
        movementRestricted(state, targetId, source.location, context.controller)
      ) {
        return { state, events: [] };
      }
      // Gravity Field — each half is a Move by this effect's controller, and
      // R204.4.c: a half whose cost can't be paid can't be made, so neither is.
      const firstToll = payMoveTax(state, target.location, context.controller);
      const tolled = firstToll === undefined ? undefined : payMoveTax(firstToll.state, source.location, context.controller);
      if (firstToll === undefined || tolled === undefined) return { state, events: [] };

      return {
        state: {
          ...tolled.state,
          permanents: {
            ...tolled.state.permanents,
            [context.sourceId]: { ...source, location: target.location },
            [targetId]: { ...target, location: source.location },
          },
          battlefields: contestOnArrival(
            contestOnArrival(tolled.state.battlefields, target.location, controllerOf(state, context.sourceId)),
            source.location,
            controllerOf(state, targetId),
          ),
        },
        events: [
          ...firstToll.events,
          ...tolled.events,
          {
            type: "unitMoved",
            playerId: context.controller,
            cardId: context.sourceId,
            from: source.location,
            to: target.location,
          },
          {
            type: "unitMoved",
            playerId: controllerOf(state, targetId),
            cardId: targetId,
            from: target.location,
            to: source.location,
          },
        ],
      };
    }

    case "mutualDamage": {
      const a = context.targets[effect.targetIndex];
      const b = effect.withSource === true ? context.sourceId : context.targets[effect.otherIndex];
      if (a === b) return { state, events: [] };
      if (a === undefined || b === undefined) return { state, events: [] };
      if (state.permanents[a] === undefined) return { state, events: [] };
      if (state.permanents[b] === undefined) return { state, events: [] };

      // R465.2.c.1.a's principle: both amounts are read before either lands, so
      // a unit that dies still dealt its Might.
      const damageFromA = mightOf(state, a);
      const damageFromB = mightOf(state, b);

      // Both amounts were read above, before either lands; each is then put
      // through R369.2's replacements on its own way in.
      const toA = replaceDamage(state, a, damageFromB, "spellOrAbility");
      const toB = replaceDamage(toA.state, b, damageFromA, "spellOrAbility");

      const permanents = { ...toB.state.permanents };
      // R142.4.c — each is dealt damage by the other, so it is marked as the
      // other's controller's damage (Elder Dragon).
      permanents[a] = { ...permanents[a]!, damage: permanents[a]!.damage + toA.amount, ...(toA.amount > 0 ? { damagedThisTurn: true as const, damagedBy: withDealer(permanents[a]!.damagedBy, controllerOf(state, b)) } : {}) };
      permanents[b] = { ...permanents[b]!, damage: permanents[b]!.damage + toB.amount, ...(toB.amount > 0 ? { damagedThisTurn: true as const, damagedBy: withDealer(permanents[b]!.damagedBy, controllerOf(state, a)) } : {}) };

      return {
        state: { ...toB.state, permanents },
        events: [
          ...toA.events,
          ...toB.events,
          {
            type: "damageDealt",
            playerId: controllerOf(state, a),
            cardId: a,
            amount: toA.amount,
          },
          {
            type: "damageDealt",
            playerId: controllerOf(state, b),
            cardId: b,
            amount: toB.amount,
          },
        ],
      };
    }

    case "readyRunes": {
      const player = seatOf(state, context.controller);
      const runes = { ...state.runes };
      const events: GameEvent[] = [];
      let left = effect.count;

      // R414.1 — readying an already-ready rune does nothing, so the count is
      // spent on the exhausted ones in the order they were channeled.
      for (const runeId of player.runes) {
        if (left === 0) break;
        const rune = runes[runeId];
        if (rune === undefined || !rune.exhausted) continue;
        runes[runeId] = { ...rune, exhausted: false };
        events.push({
          type: "objectReadied",
          playerId: context.controller,
          cardId: runeId,
        });
        left -= 1;
      }

      return { state: { ...state, runes }, events };
    }

    case "drawPerBattlefield": {
      const count = state.battlefieldOrder.filter(
        (battlefieldId) =>
          state.battlefields[battlefieldId]?.controller === context.controller &&
          !(effect.excludeSource === true && battlefieldId === context.sourceId),
      ).length;
      if (count === 0) return { state, events: [] };
      return drawCards(state, context.controller, count);
    }

    /**
     * Brynhir, Lilting Lullaby — a board restriction for a duration, installed
     * on a *player*. The restriction itself names no side: it is already
     * pointed at whoever was chosen, so `affects` has nothing to be relative
     * to and `restrictions.ts` reads the target directly.
     */
    case "restrictPlayer": {
      const named = context.targets[effect.targetIndex];
      const playerId =
        effect.spellController === true
          ? state.chain.find((item) => item.kind === "spell" && item.cardId === named)?.controller
          : named;
      if (!isSeated(state, playerId)) return { state, events: [] };

      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `noPlay-${state.modifiers.length}-${playerId}`,
              targetId: playerId,
              modification: {
                layer: "ability",
                op: "restrictPlayer",
                restriction: effect.restriction,
              },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };
    }

    case "seeFacedown": {
      const looker =
        effect.targetIndex === undefined
          ? context.controller
          : context.targets[effect.targetIndex];
      if (!isSeated(state, looker)) return { state, events: [] };

      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `look-${state.modifiers.length}-${looker}`,
              targetId: looker,
              modification: { layer: "ability", op: "seeFacedown" },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };
    }

    case "restrictMovement": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      if (state.permanents[targetId] === undefined) return { state, events: [] };

      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `noMove-${state.modifiers.length}-${targetId}`,
              targetId,
              modification: {
                layer: "ability",
                op: "restrict",
                restriction: { what: "move" },
              },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };
    }

    case "scaleDamage": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      return {
        state: {
          ...state,
          damageReplacements: [
            ...state.damageReplacements,
            {
              id: `scale-${state.damageReplacements.length}-${targetId}`,
              sourceId: context.sourceId,
              targetId,
              from: "any",
              op: { kind: "scale", factor: effect.factor },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };
    }

    case "preventDamage": {
      const once = effect.once === true;
      const targetId =
        effect.targetIndex === undefined
          ? undefined
          : context.targets[effect.targetIndex];
      if (effect.targetIndex !== undefined && targetId === undefined) {
        return { state, events: [] };
      }
      return {
        state: {
          ...state,
          damageReplacements: [
            ...state.damageReplacements,
            {
              id: `prevent-${state.damageReplacements.length}-${targetId ?? "all"}`,
              sourceId: context.sourceId,
              ...(targetId !== undefined ? { targetId } : {}),
              from: effect.from,
              op: { kind: "prevent", amount: effect.amount },
              duration: effect.duration,
              ...(once ? { once: true as const } : {}),
            },
          ],
        },
        events: [],
      };
    }

    case "heal": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      const permanent = state.permanents[targetId];
      if (permanent === undefined || permanent.damage === 0) {
        return { state, events: [] };
      }
      return {
        state: {
          ...state,
          permanents: {
            ...state.permanents,
            [targetId]: healed(permanent),
          },
        },
        events: [
          { type: "healed", playerId: context.controller, cardId: targetId },
        ],
      };
    }

    case "exhaust": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined) return { state, events: [] };
      const permanent = state.permanents[targetId];
      // R414.1.b — exhausting something already exhausted does nothing.
      if (permanent === undefined || permanent.exhausted) {
        return { state, events: [] };
      }
      return {
        state: {
          ...state,
          permanents: {
            ...state.permanents,
            [targetId]: { ...permanent, exhausted: true },
          },
        },
        // "When I become exhausted": it went from ready to exhausted.
        events: [
          { type: "exhausted", playerId: context.controller, cardIds: [targetId] },
        ],
      };
    }

    case "discountNextCard":
      return {
        state: {
          ...state,
          pendingDiscounts: [
            ...state.pendingDiscounts,
            {
              player: context.controller,
              reduce: effect.reduce,
              ...(effect.cardType === undefined ? {} : { cardType: effect.cardType }),
            },
          ],
        },
        events: [],
      };

    case "lookAtTop": {
      const player = seatOf(state, context.controller);
      const revealed = player.mainDeck.slice(0, effect.count);
      if (revealed.length === 0) return { state, events: [] };

      const eligible = revealed.filter(
        (id) =>
          (effect.onlyType === undefined ||
            cardIsType(state.cards[id], effect.onlyType) ||
            cardIsType(state.cards[id], effect.orType)) &&
          (effect.minEnergy === undefined || (state.cards[id]?.cost.energy ?? 0) >= effect.minEnergy) &&
          // Trifarian Captain — printed costs (R711: the cards are in a deck).
          (effect.maxEnergy === undefined || (state.cards[id]?.cost.energy ?? 0) <= effect.maxEnergy) &&
          (effect.maxPower === undefined || powerPips(state.cards[id]?.cost ?? { energy: 0, power: {}, anyPower: 0 }) <= effect.maxPower),
      );
      const keep = Math.min(effect.keep, eligible.length);
      const rest: Effect = {
        op: "takeRevealed",
        from: "mainDeck",
        revealed,
        ...(effect.rest === "trash" ? { rest: "trash" as const } : {}),
        ...(effect.thenIfTagged === undefined ? {} : { thenIfTagged: effect.thenIfTagged }),
      };

      // Nocturne, Horrifying watches for being seen this way.
      const seen: GameEvent = { type: "cardsSeen", playerId: context.controller, cardIds: [...revealed] };
      const withSeen = (out: EffectOutcome): EffectOutcome => ({ ...out, events: [seen, ...out.events] });

      // Nothing to ask when every revealed card is kept — unless keeping is
      // itself optional, when "none" is still an answer.
      if (keep >= revealed.length && effect.optional !== true) {
        return withSeen(execute(state, rest, { ...context, answer: revealed }));
      }
      if (eligible.length === 0) return withSeen(execute(state, rest, { ...context, answer: [] }));

      return {
        state,
        events: [seen],
        pause: {
          decision: {
            player: context.controller,
            prompt: {
              kind: "chooseFromRevealed",
              // R355.13 — "you may choose" includes choosing nothing.
              legal:
                effect.optional === true ? [...eligible, NO_TARGET] : eligible,
              keep,
            },
          },
          resume: rest,
          context,
        },
      };
    }

    case "recycleFromHand": {
      const player = seatOf(state, context.controller);
      // R416 cannot recycle more than there is; a short hand recycles all of it.
      const count = Math.min(effect.count, player.hand.length);
      if (count === 0) return { state, events: [] };

      const rest: Effect = { op: "takeRecycled", from: [...player.hand] };
      // Nothing to ask when the whole hand is going.
      if (count >= player.hand.length) {
        return execute(state, rest, { ...context, answer: [...player.hand] });
      }
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: {
              kind: "chooseFromRevealed",
              legal: [...player.hand],
              keep: count,
            },
          },
          resume: rest,
          context,
        },
      };
    }

    case "takeRecycled": {
      const chosen = (context.answer ?? []).filter((id) =>
        effect.from.includes(id),
      );
      if (chosen.length === 0) return { state, events: [] };
      const player = seatOf(state, context.controller);

      // R416.1 — recycling puts a card on the *bottom* of the Main Deck.
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: {
              ...player,
              hand: player.hand.filter((id) => !chosen.includes(id)),
              mainDeck: [...player.mainDeck, ...chosen],
            },
          },
        },
        events: chosen.map((cardId) => ({
          type: "cardRecycled" as const,
          playerId: context.controller,
          cardId,
        })),
      };
    }

    case "reveal": {
      const chosen =
        effect.targetIndex === undefined
          ? context.controller
          : context.targets[effect.targetIndex];
      if (!isSeated(state, chosen)) return { state, events: [] };

      const player = seatOf(state, chosen);
      const zone = effect.from === "hand" ? player.hand : player.mainDeck;
      // R424.3.a — "when the zone is instructed to be Revealed without
      // indicating a number, that refers to all cards currently in the zone."
      const shown =
        effect.count === undefined ? [...zone] : zone.slice(0, effect.count);
      if (shown.length === 0) return { state, events: [] };

      // Undertitan — "As I'm revealed from your deck".
      const lifted =
        effect.from === "mainDeck"
          ? revealedFromDeck(state, chosen, shown)
          : { state, events: [] as GameEvent[] };
      return {
        state: {
          ...lifted.state,
          // R424.1.a.2 — the cards do not move. This is the note that they are
          // known, and nothing else (R424.1.b).
          revealed: [...state.revealed, ...shown],
        },
        events: [
          ...shown.map((cardId) => ({
            type: "cardRevealed" as const,
            playerId: chosen,
            cardId,
          })),
          ...lifted.events,
          ...(effect.from === "mainDeck" ? [{ type: "cardsSeen" as const, playerId: chosen, cardIds: [...shown] }] : []),
        ],
      };
    }

    case "discard": {
      // R422.1 — a player discards from their *own* hand, so the effect names
      // whose hand, and that same player makes the choice (R422.1.a).
      const chosen =
        effect.targetIndex === undefined
          ? context.controller
          : context.targets[effect.targetIndex];
      if (!isSeated(state, chosen)) return { state, events: [] };

      const hand = seatOf(state, chosen).hand;
      // R422.4 — "a player must Discard as many cards as possible… If
      // instructed to discard more than they have, further instructions are
      // ignored." So an empty hand is a no-op, not a failure.
      const count = Math.min(effect.count, hand.length);
      if (count === 0) return { state, events: [] };

      const rest: Effect = {
        op: "takeDiscarded",
        player: chosen,
        from: [...hand],
      };
      if (count >= hand.length) {
        return execute(state, rest, { ...context, answer: [...hand] });
      }
      return {
        state,
        events: [],
        pause: {
          decision: {
            // R422.1.a — "the player who is performing the action chooses
            // which cards to send to their Trash, and may use Private
            // Information to do so." Not the effect's controller.
            player: chosen,
            prompt: { kind: "chooseFromRevealed", legal: [...hand], keep: count },
          },
          resume: rest,
          context,
        },
      };
    }

    case "takeDiscarded": {
      const chosen = (context.answer ?? []).filter((id) =>
        effect.from.includes(id),
      );
      if (chosen.length === 0) return { state, events: [] };
      const player = seatOf(state, effect.player);

      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [effect.player]: {
              ...player,
              hand: player.hand.filter((id) => !chosen.includes(id)),
              ...intoTrash(state, player, chosen),
            },
          },
        },
        // R422.1.b — "when I am discarded" abilities run *after* the discard,
        // so this reports it rather than doing anything else itself.
        events: [
          ...chosen.map((cardId) => ({
            type: "cardDiscarded" as const,
            playerId: effect.player,
            cardId,
          })),
          ...banishedInsteadOfTrash(state, effect.player, chosen),
        ],
      };
    }

    case "burn": {
      const chosen =
        effect.targetIndex === undefined
          ? context.controller
          : context.targets[effect.targetIndex];
      if (!isSeated(state, chosen)) return { state, events: [] };

      let current = state;
      const events: GameEvent[] = [];
      // R440.4 — "if instructed to burn more cards than they have in their
      // main deck, they burn that many cards, burn out and then burn the
      // rest." So the burn out does not consume one of the burns: the count is
      // of cards actually burned, and the loop goes round again after it.
      let burned = 0;
      let again = false;
      while (burned < effect.count) {
        const player = seatOf(current, chosen);
        const [top, ...rest] = player.mainDeck;

        if (top === undefined) {
          // R431 recycles the trash into the deck. With both empty there is
          // nothing to recycle and no progress to be made, so this stops
          // rather than burning out forever for a point a time.
          if (player.trash.length === 0) break;
          const out = burnOut(current, chosen, again);
          again = true;
          current = out.state;
          events.push(...out.events);
          continue;
        }

        current = {
          ...current,
          players: {
            ...current.players,
            [chosen]: {
              ...player,
              mainDeck: rest,
              trash: [...player.trash, top],
            },
          },
        };
        events.push({ type: "cardBurned", playerId: chosen, cardId: top });
        burned += 1;
      }
      return { state: current, events };
    }

    case "predict": {
      const player = seatOf(state, context.controller);
      // R436.4 — "If a player attempts to Predict more cards than are
      // available, they will Predict as many as possible instead", and
      // R436.4.a is explicit that this never causes a Burn Out.
      const revealed = player.mainDeck.slice(0, effect.count);
      if (revealed.length === 0) return { state, events: [] };

      // Always asked, even for one card: R436.1's choice is whether to Recycle
      // it, so a single revealed card is still a genuine decision.
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: { kind: "predict", legal: revealed },
          },
          resume: { op: "takePredicted", revealed },
          context,
        },
      };
    }

    case "takePredicted": {
      const recycled = context.answer ?? [];
      const player = seatOf(state, context.controller);
      const kept = effect.revealed.filter((id) => !recycled.includes(id));

      // R416.1 — Recycling puts a card on the *bottom*. The kept cards go back
      // on top, ahead of everything the Predict never looked at.
      const next: GameState = {
        ...state,
        players: {
          ...state.players,
          [context.controller]: {
            ...player,
            mainDeck: [
              ...kept,
              ...player.mainDeck.slice(effect.revealed.length),
              ...recycled,
            ],
          },
        },
      };
      const events: GameEvent[] = recycled.map((cardId) => ({
        type: "cardRecycled" as const,
        playerId: context.controller,
        cardId,
      }));

      // R436.1.a — the rest go back "in any order", which is only a choice
      // when more than one survived.
      if (kept.length < 2) return { state: next, events };

      return {
        state: next,
        events,
        pause: {
          decision: {
            player: context.controller,
            prompt: { kind: "orderPredicted", legal: kept },
          },
          resume: { op: "orderPredicted", cards: kept },
          context,
        },
      };
    }

    case "orderPredicted": {
      const order = context.answer ?? [];
      // `takePredicted` already left these on top in their revealed order, so
      // an answer that is not a permutation of them simply leaves that order.
      if (
        order.length !== effect.cards.length ||
        !order.every((id) => effect.cards.includes(id))
      ) {
        return { state, events: [] };
      }
      const player = seatOf(state, context.controller);
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: {
              ...player,
              mainDeck: [...order, ...player.mainDeck.slice(order.length)],
            },
          },
        },
        events: [],
      };
    }

    case "recycleFromOpponentHand": {
      const opponent = chosenOpponent(state, context, effect.playerIndex);
      if (opponent === undefined) return { state, events: [] };
      // R424 — "They reveal their hand": the whole hand, units included, is
      // shown to everyone, even though only non-units may be chosen. It used
      // to reveal nothing, so the caster never saw what they were up against.
      const hand = seatOf(state, opponent).hand;
      const shown: GameEvent[] = hand.map((cardId) => ({
        type: "cardRevealed" as const,
        playerId: opponent,
        cardId,
      }));
      const legal = hand.filter(
        (cardId) =>
          (effect.exclude === undefined ||
            state.cards[cardId]?.type !== effect.exclude) &&
          (effect.domain === undefined ||
            (state.cards[cardId]?.domains ?? []).includes(effect.domain)),
      );
      if (legal.length === 0) return { state, events: shown };

      const rest: Effect = {
        op: "takeRevealed",
        from: "opponentHand",
        revealed: legal,
        player: opponent,
      };
      if (legal.length === 1) {
        const taken = execute(state, rest, { ...context, answer: legal });
        return { ...taken, events: [...shown, ...taken.events] };
      }

      return {
        state,
        events: shown,
        pause: {
          decision: {
            // R355.5 — "Choose a non-unit card from it" is the *spell's*
            // controller choosing, not the player revealing.
            player: context.controller,
            prompt: { kind: "chooseFromRevealed", legal, keep: 0 },
          },
          resume: rest,
          context,
        },
      };
    }

    /**
     * R416.1 — recycling puts a card on the bottom of the deck it came from.
     * For `lookAtTop` the answer is what goes to hand and the rest is
     * recycled; for the opponent's hand the answer *is* what is recycled.
     */
    case "takeRevealed": {
      const chosen = context.answer ?? [];

      if (effect.from === "mainDeck" && effect.rest === "trash") {
        const player = seatOf(state, context.controller);
        // `NO_TARGET` answers "you may choose" with nothing, so it is not one
        // of the cards and never reaches the hand.
        const taken = chosen.filter((id) => effect.revealed.includes(id));
        const rest = effect.revealed.filter((id) => !taken.includes(id));
        return {
          state: {
            ...state,
            players: {
              ...state.players,
              [context.controller]: {
                ...player,
                hand: [...player.hand, ...taken],
                mainDeck: player.mainDeck.slice(effect.revealed.length),
                trash: [...player.trash, ...rest],
              },
            },
          },
          events: [
            ...taken.map((cardId) => ({
              type: "cardDrawn" as const,
              playerId: context.controller,
              cardId,
            })),
            // R440.1 — "Burning is the act of moving cards from the top of a
            // player's Main Deck to their trash", which is what "put the rest
            // into your trash" does to cards still sitting on top.
            ...rest.map((cardId) => ({
              type: "cardBurned" as const,
              playerId: context.controller,
              cardId,
            })),
          ],
        };
      }

      if (effect.from === "mainDeck") {
        const player = seatOf(state, context.controller);
        const rest = effect.revealed.filter((id) => !chosen.includes(id));
        const taken = chosen.filter((id) => effect.revealed.includes(id));
        // Ivern, Nurturer — "Then if you revealed a Bird, Cat, Dog, or Poro".
        const follow = effect.thenIfTagged;
        if (follow !== undefined && taken.some((id) => (state.cards[id]?.tags ?? []).some((t) => follow.tags.includes(t)))) {
          const { thenIfTagged: _done, ...plain } = effect;
          const first = execute(state, plain, context);
          const { answer: _used, ...clean } = context;
          const then = execute(first.state, follow.effect, clean);
          return { state: then.state, events: [...first.events, ...then.events] };
        }
        return {
          state: {
            ...state,
            players: {
              ...state.players,
              [context.controller]: {
                ...player,
                // `NO_TARGET` answers "you may" with nothing: only cards
                // that were among those looked at reach the hand.
                hand: [...player.hand, ...taken],
                mainDeck: [
                  ...player.mainDeck.slice(effect.revealed.length),
                  ...rest,
                ],
              },
            },
          },
          events: taken.map((cardId) => ({
            type: "cardDrawn" as const,
            playerId: context.controller,
            cardId,
          })),
        };
      }

      const opponent =
        effect.player ?? opponentsOf(state, context.controller)[0];
      if (opponent === undefined) return { state, events: [] };
      const theirs = seatOf(state, opponent);
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [opponent]: {
              ...theirs,
              hand: theirs.hand.filter((id) => !chosen.includes(id)),
              mainDeck: [...theirs.mainDeck, ...chosen],
            },
          },
        },
        events: chosen.map((cardId) => ({
          type: "cardRecycled" as const,
          playerId: opponent,
          cardId,
        })),
      };
    }

    case "attachSelf": {
      const targetId = context.targets[effect.targetIndex];
      const gear = state.permanents[context.sourceId];
      if (targetId === undefined || gear === undefined) {
        return { state, events: [] };
      }
      const host = state.permanents[targetId];
      if (host === undefined) return { state, events: [] };
      // R434.1.g/h — attaching to its current Top-Most Card does nothing.
      if (gear.attachedTo === targetId) return { state, events: [] };
      // R143.5.a / R435.1.h.1 (2026-10-09) — "If a Unit would be Attached,
      // nothing happens": an Equipment that Lady of Clockwork has made a unit
      // can still have its Equip ability activated, to no effect
      // (radiance-rules-update.md).
      if (isUnit(state, context.sourceId)) return { state, events: [] };

      // Shady Spectacles — a copy lasts "as long as this is attached to it",
      // so the note of an earlier one does not follow the gear to a new unit.
      const { linkedCopy: _earlier, ...unlinked } = gear;
      const attachedState: GameState = {
        ...state,
        permanents: {
          ...state.permanents,
          // R434.1.f — attaching elsewhere detaches from wherever it was;
          // R434.4 — its location becomes the new Top-Most Card's.
          [context.sourceId]: {
            ...unlinked,
            attachedTo: targetId,
            location: host.location,
            attachedThisTurn: true,
          },
        },
      };
      const attachEvents: GameEvent[] = [
        { type: "attached", playerId: context.controller, cardId: context.sourceId, to: targetId },
      ];
      // Shady Spectacles — "As this is attached to a unit, choose another
      // friendly unit": asked here, so every way of attaching it asks.
      if (state.cards[context.sourceId]?.attachment?.copiesLinkedUnit === true) {
        const { answer: _stale, ...asked } = context;
        const copy = execute(attachedState, { op: "linkCopy", gear: context.sourceId, host: targetId }, asked);
        return {
          state: copy.state,
          events: [...attachEvents, ...copy.events],
          ...(copy.pause === undefined ? {} : { pause: copy.pause }),
        };
      }
      return { state: attachedState, events: attachEvents };
    }

    case "equipChosen": {
      const gearId = context.targets[effect.targetIndex];
      const host = state.permanents[context.sourceId];
      if (gearId === undefined || host === undefined) {
        return { state, events: [] };
      }
      const gear = state.permanents[gearId];
      if (gear === undefined) return { state, events: [] };

      // R821.1.c.2 — the cost is the Equip ability's, "determined as though
      // that Equip ability was being activated". An Equip ability is the one
      // that attaches its own card (R818.1.b). Read off the card rather than
      // the layers: R821.1.c lifts it out of being Inactive (R718.2) for an
      // Equipment that is already attached.
      const equip = (state.cards[gearId]?.abilities ?? []).find(
        (ability) =>
          ability.kind === "activated" && ability.effect.op === "attachSelf",
      );
      // R821.1.c.4 — "If the chosen card doesn't have an Equip cost, it can't
      // be paid", so nothing happens.
      if (equip === undefined || equip.kind !== "activated") {
        return { state, events: [] };
      }
      // R434.1.g/h — re-attaching to the same Top-Most Card does nothing, and
      // R821.1.c.5's "stays where it was" covers it, so no cost is spent.
      if (gear.attachedTo === context.sourceId) return { state, events: [] };

      const { answer, ...clean } = context;
      // "As though that Equip ability was being activated choosing the unit
      // with the Weaponmaster ability" (R821.1.c.2): the Equipment is the
      // source and this unit is what it chooses, which is what Hextech
      // Gauntlets' "reduced by the Might of the unit you choose" reads.
      const asEquip: EffectContext = { controller: context.controller, sourceId: gearId, targets: [context.sourceId] };
      // R821.1.c.5 — "If the chosen card's Equip cost can't be paid ... it
      // stays in its current location, Attached to anything it was already
      // Attached to." Nothing is spent; the event says why nothing happened.
      const unpaid = (): EffectOutcome => ({
        state,
        events: [{ type: "abilityDeclined", playerId: context.controller, cardId: context.sourceId }],
      });

      // The resources. "As modulated by any abilities that alter Equip costs"
      // (R821.1.c.2): the cost's own reductions and a battlefield's discount
      // on a gear ability (Piltovan Forge) are part of determining it. Then
      // R821.1.c's "reduced by [A]". [A] is Power of any Domain
      // (R135.2.e.5), and an "[A] less" discount comes off Power of whichever
      // Domain the cost asks for: R356.4.f.1's example takes a [C] additional
      // cost to nothing with "cost [A] less". So [Equip] [Calm] is paid for
      // nothing here. R821.1.c.3's cost that "does not contain [A]" is one
      // with no Power in it (Energy only, or "Spend 1 XP"): it is not reduced
      // and can still be paid.
      let cost: Cost = { energy: 0, power: {}, anyPower: 0 };
      for (const each of equip.costs) {
        if (each.kind !== "pay") continue;
        const priced = { ...each, cost: discountAbilityCost(state, context.controller, gearId, false, each.cost) };
        cost = addCosts(cost, owedOn(state, priced, asEquip));
      }
      cost = lessCost(cost, effect.reduce);

      // R821.1.c.2 — a non-resource Equip cost is paid too. One that names
      // something (Blade of the Ruined King's "Kill a friendly unit", a
      // "Recycle 2 cards from your trash") is its controller's choice
      // (R355.10.c.1), asked here because nothing was activated to carry it.
      // R357.3: the unit being equipped is not offered to a cost that would
      // take it off the board.
      const choosing = equip.costs.filter(
        (each): each is Extract<AbilityCost, { kind: "chosen" }> => each.kind === "chosen",
      );
      let named: CardId[][] = effect.named ?? [];
      const poolFor = (index: number): CardId[] =>
        choicePoolFor(state, context.controller, choosing[index]!, gearId).filter(
          (id) => id !== context.sourceId && id !== gearId && !named.some((earlier) => earlier.includes(id)),
        );
      if (effect.asking === "cost" && named.length < choosing.length) {
        const wanted = choosing[named.length]!;
        const pool = poolFor(named.length);
        const given = [...new Set((answer ?? []).filter((id) => pool.includes(id)))];
        if (wanted.count !== "any" && given.length !== wanted.count) return unpaid();
        named = [...named, given];
      }
      while (named.length < choosing.length) {
        const wanted = choosing[named.length]!;
        const pool = poolFor(named.length);
        // R355.13 — "any number" includes none; nothing in the pool asks it.
        const count = wanted.count === "any" ? 0 : wanted.count;
        // R422.3 — a cost that can't be completed can't be paid.
        if (pool.length < count) return unpaid();
        // No real choice: a pool of exactly what the cost needs pays itself.
        if (pool.length === count) {
          named = [...named, pool];
          continue;
        }
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: pool, keep: count } },
            resume: { ...effect, named, asking: "cost" },
            context: clean,
          },
        };
      }

      // The rest of the price is checked before any question about resources,
      // so a player short of XP is not asked to tap runes for nothing.
      const seat = seatOf(state, context.controller);
      const xpOwed = equip.costs.reduce((sum, each) => sum + (each.kind === "spendXP" ? each.amount : 0), 0);
      if (seat.xp < xpOwed) return unpaid();

      const fromPool = spend(seat.runePool, cost, {
        kind: "activateAbility",
        sourceType: "gear",
        inShowdown: state.showdown !== null,
      });
      // R357.1.a / R444.2.c — while paying, the player may use [Reaction]
      // abilities that Add resources. A resolving play effect gives no step of
      // its own to do that in, so a cost the pool can't cover stops to ask:
      // runes may be exhausted or recycled (and a Gold or a Seal used) while
      // the question is open (`mayFund`).
      if (fromPool === undefined && effect.asking !== "pay") {
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseOne", legal: ["pay", "skip"], mayFund: true } },
            resume: { ...effect, named, asking: "pay" },
            context: clean,
          },
        };
      }
      // Leaving it unpaid is R821.1.c.5 by choice: everything stays put.
      if (effect.asking === "pay" && fromPool === undefined && answer?.[0] !== "pay") {
        return { state, events: [] };
      }

      // "Pay": the pool first and, where it falls short, the runes directly,
      // as a triggered ability's cost is paid (pay-now.ts).
      const paidResources = payNow(state, context.controller, gearId, cost);
      if (paidResources === undefined) return unpaid();
      let current = paidResources.state;
      const paidEvents: GameEvent[] = [...paidResources.events];
      let nameIndex = 0;
      for (const each of equip.costs) {
        if (each.kind === "pay") continue;
        const chosen = each.kind === "chosen" ? (named[nameIndex++] ?? []) : [];
        const paid = payAbilityCost(current, each, asEquip, chosen);
        // R821.1.c.5 — one part unpayable leaves the whole cost unpaid.
        if (paid === undefined) return unpaid();
        current = paid.state;
        paidEvents.push(...paid.events);
      }

      // R434 — the attach itself is the Equip ability's own (`attachSelf`):
      // it detaches from wherever it was (R434.1.f), takes its new unit's
      // location (R434.4), is "attached this turn" (Brutalizer) and asks
      // Shady Spectacles for its copy. R821.1.c.6: not an activation, so
      // nothing here reports an ability used or a unit chosen.
      const attached = execute(current, { op: "attachSelf", targetIndex: 0 }, asEquip);
      return {
        state: attached.state,
        events: [...paidEvents, ...attached.events],
        ...(attached.pause === undefined ? {} : { pause: { ...attached.pause, context: clean } }),
      };
    }

    case "disempower": {
      const targetId =
        effect.targetIndex === undefined
          ? context.sourceId
          : context.targets[effect.targetIndex];
      // R107.4.c — a Champion Legend carries the status on its player.
      // An added legend (R107.4.d.1) keeps its own (`withLegendStatus`).
      const legendOf = legendSeat(state, targetId);
      if (legendOf !== undefined) {
        if (!legendEmpowered(state, targetId!)) return { state, events: [] };
        return {
          state: withLegendStatus(state, targetId!, { empowered: false }),
          events: [
            { type: "disempowered", playerId: legendOf, cardId: targetId! },
          ],
        };
      }
      const permanent =
        targetId === undefined ? undefined : state.permanents[targetId];
      // R442.1.a — "Disempowering affects only cards that are currently
      // Empowered", and R442.1.a.1 makes the rest silent.
      if (permanent === undefined || permanent.empowered !== true) {
        return { state, events: [] };
      }
      // Kayle, Justified's count goes with the status it counts.
      const { empowered: _gone, empowerCount: _count, ...rest } = permanent;
      return {
        state: {
          ...state,
          permanents: { ...state.permanents, [targetId!]: rest },
        },
        events: [
          {
            type: "disempowered",
            playerId: controllerOf(state, targetId!),
            cardId: targetId!,
          },
        ],
      };
    }

    case "forEachPlayer": {
      // R303.2.a sequences everything simultaneous by turn order "starting
      // with the current Turn Player"; for an effect, the natural reading of
      // "each player" starts with its controller and goes round from there.
      const inOrder: PlayerId[] =
        effect.who === "eachOpponent"
          ? opponentsOf(state, context.controller)
          : turnOrderFrom(state, context.controller);
      const players = effect.startNext === true && effect.who === "each" ? [...inOrder.slice(1), ...inOrder.slice(0, 1)] : inOrder;

      return eachInTurn(state, effect.each, context, players, context.targets.length);
    }

    case "forEachPlayerRest":
      return eachInTurn(
        state,
        effect.each,
        context,
        effect.players,
        effect.baseTargets,
      );

    case "raiseVictoryScore": {
      return {
        state: {
          ...state,
          victoryScoreBonus: (state.victoryScoreBonus ?? 0) + effect.by,
        },
        events: [{ type: "victoryScoreRaised", by: effect.by }],
      };
    }

    case "detach": {
      const targetId = context.targets[effect.targetIndex];
      const gear = targetId === undefined ? undefined : state.permanents[targetId];
      // Nothing to detach, or it was not attached to begin with.
      if (targetId === undefined || gear?.attachedTo === undefined) {
        return { state, events: [] };
      }

      const { attachedTo: host, ...loose } = gear;
      return {
        state: {
          ...state,
          permanents: { ...state.permanents, [targetId]: loose },
        },
        events: [
          {
            type: "detached",
            // R477.1.a, R718.5.f — the gear's own current controller.
            playerId: controllerOf(state, targetId),
            cardId: targetId,
            fromCardId: host,
          },
        ],
      };
    }

    case "channel": {
      const ownedCard = effect.ownerOfTarget === undefined ? undefined : context.targets[effect.ownerOfTarget];
      const owner =
        ownedCard === undefined
          ? undefined
          : (state.turnOrder.find((seat) => seatOf(state, seat).hand.includes(ownedCard)) ??
            (state.permanents[ownedCard] === undefined ? undefined : ownerOf(state.permanents[ownedCard]!)));
      const who =
        owner !== undefined
          ? owner
          : effect.player !== undefined
          ? effect.player
          : effect.targetIndex === undefined
            ? context.controller
            : ((context.targets[effect.targetIndex] as PlayerId | undefined) ?? context.controller);
      const done = channelRunes(
        state,
        who,
        effect.count,
        effect.exhausted === true,
      );
      if (done.channelled >= effect.count || effect.ifShort === undefined) {
        return { state: done.state, events: done.events };
      }
      // R430.3 short-changed them, so the card's own fallback runs.
      const fallback = execute(done.state, effect.ifShort, context);
      return {
        state: fallback.state,
        events: [...done.events, ...fallback.events],
        ...(fallback.pause === undefined ? {} : { pause: fallback.pause }),
      };
    }

    case "burnOutPoint": {
      const opponents = opponentsOf(state, context.controller);
      const answered = context.answer?.[0];
      const chosen =
        opponents.find((id) => id === answered) ??
        (opponents.length === 1 ? opponents[0] : undefined);
      if (chosen === undefined) {
        // More than one opponent and no answer yet, so R431.2.c is a real
        // choice. It belongs to the player who burned out.
        return {
          state,
          events: [],
          pause: {
            decision: {
              player: context.controller,
              prompt: { kind: "chooseOpponent", legal: opponents },
            },
            resume: effect,
            context,
          },
        };
      }

      // Tianna Crownguard — "opponents can't gain points". R432.3.b leaves the
      // first Burn Out's point open to prevention; those after it are not.
      if (effect.unpreventable !== true && cannotGainPoints(state, chosen)) return { state, events: [] };

      const them = seatOf(state, chosen);
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [chosen]: { ...them, points: them.points + 1 },
          },
        },
        events: [{ type: "pointGained", playerId: chosen, points: them.points + 1 }],
      };
    }

    case "scorePoint": {
      const chosen =
        effect.targetIndex === undefined
          ? context.controller
          : context.targets[effect.targetIndex];
      // A player id is the only thing this can name; anything else is a card,
      // and a card cannot score.
      if (!isSeated(state, chosen)) return { state, events: [] };
      if (cannotGainPoints(state, chosen)) return { state, events: [] };

      const player = seatOf(state, chosen);
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [chosen]: { ...player, points: player.points + effect.amount },
          },
        },
        events: [
          { type: "pointGained", playerId: chosen, points: player.points + effect.amount },
        ],
      };
    }

    case "empowerSelf": {
      // R107.4.c — the Champion Legend is a Game Object and can be Empowered,
      // and has no permanent to carry the status. Same shape as its exhausted
      // state, and for the same reason.
      // An added legend (R107.4.d.1) keeps its own (`withLegendStatus`).
      if (legendSeat(state, context.sourceId) !== undefined) {
        if (legendEmpowered(state, context.sourceId)) return { state, events: [] };
        return {
          state: withLegendStatus(state, context.sourceId, { empowered: true }),
          events: [
            {
              type: "empowered",
              playerId: context.controller,
              cardId: context.sourceId,
            },
          ],
        };
      }

      const permanent = state.permanents[context.sourceId];
      // Kayle, Justified — "I can be [Empowered] up to three times": the card
      // overrides R441.1.c for itself, so each Empower below the limit counts.
      if (
        effect.upTo !== undefined &&
        permanent !== undefined &&
        permanent.empowered === true
      ) {
        const times = permanent.empowerCount ?? 1;
        if (times >= effect.upTo) return { state, events: [] };
        return {
          state: {
            ...state,
            permanents: {
              ...state.permanents,
              [context.sourceId]: { ...permanent, empowerCount: times + 1 },
            },
          },
          events: [
            { type: "empowered", playerId: context.controller, cardId: context.sourceId },
          ],
        };
      }
      // R441.1.c — "if a Game Object is instructed to be Empowered when it is
      // already Empowered, nothing additional happens."
      if (permanent === undefined || permanent.empowered === true) {
        return { state, events: [] };
      }
      return {
        state: {
          ...state,
          permanents: {
            ...state.permanents,
            [context.sourceId]: { ...permanent, empowered: true },
          },
        },
        // R827.2.a — becoming Empowered "is an event other Game Effects and
        // Triggered Abilities can reference", so it is reported.
        events: [
          {
            type: "empowered",
            playerId: context.controller,
            cardId: context.sourceId,
          },
        ],
      };
    }

    case "empower": {
      const targetId = context.targets[effect.targetIndex];
      // Profiteer — "empower a legend, unit, or gear". R107.4.c: a Champion
      // Legend carries the status on its player, as `disempower` reads it.
      // An added legend (R107.4.d.1) keeps its own (`withLegendStatus`).
      const legendOf = legendSeat(state, targetId);
      if (legendOf !== undefined) {
        if (legendEmpowered(state, targetId!)) return { state, events: [] };
        return {
          state: withLegendStatus(state, targetId!, { empowered: true }),
          events: [{ type: "empowered", playerId: legendOf, cardId: targetId! }],
        };
      }
      const permanent =
        targetId === undefined ? undefined : state.permanents[targetId];
      // R441.1.c — "if a Game Object is instructed to be Empowered when it is
      // already Empowered, nothing additional happens", so no event either:
      // R441.2.a's event is the object *becoming* Empowered.
      if (
        targetId === undefined ||
        permanent === undefined ||
        permanent.empowered === true
      ) {
        return { state, events: [] };
      }
      return {
        state: {
          ...state,
          permanents: {
            ...state.permanents,
            [targetId]: { ...permanent, empowered: true },
          },
        },
        events: [
          {
            type: "empowered",
            playerId: controllerOf(state, targetId),
            cardId: targetId,
          },
        ],
      };
    }

    case "banishThenPlay": {
      const targetId = context.targets[effect.targetIndex];
      const permanent =
        targetId === undefined ? undefined : state.permanents[targetId];
      if (targetId === undefined || permanent === undefined) {
        return { state, events: [] };
      }
      // Temporal Breach — "to the same location": where it stood, which may be
      // a base. Otherwise the battlefield the ability chose.
      const battlefieldId =
        effect.destinationIndex === undefined
          ? permanent.location.kind === "battlefield"
            ? permanent.location.id
            : undefined
          : context.targets[effect.destinationIndex];
      if (effect.destinationIndex !== undefined) {
        if (battlefieldId === undefined) return { state, events: [] };
        if (state.battlefields[battlefieldId] === undefined) {
          return { state, events: [] };
        }
      }

      // R427 — banished first, and R186.1 means a token banished this way
      // ceases to exist rather than coming back.
      const owner = ownerOf(permanent);
      if (state.cards[targetId]?.isToken === true) {
        const { [targetId]: _gone, ...rest } = state.permanents;
        return {
          state: { ...state, permanents: rest },
          events: [{ type: "banished", playerId: owner, cardId: targetId }],
        };
      }

      // R462.2.a — "If an effect would require a Unit be played to a
      // Battlefield with a Staged Combat or a Combat in Progress, where the
      // controller of the played unit is not a participant, instead the Unit
      // is played to its controller's Base", and R449.2 closes a battlefield
      // two *other* players already stand on. The same redirect the token and
      // move effects already make, and this was the one play path without it:
      // "banish a friendly unit, then its owner plays it to any battlefield"
      // takes the battlefield as a chosen target, and nothing stopped that
      // choice being a fight two other people were already having. Found by a
      // soak of 520 games — once, in a three-seat game, and unreachable in a
      // Duel where there is no third side to be.
      // Ekko, Revolutionary — "play me to your base": whoever activated him
      // plays him (Radiance FAQ, 2026-10-26, item 14). Everywhere else the card
      // says "its owner plays it".
      const player = effect.byController === true ? context.controller : owner;
      // Vendetta FAQ (2026-08-14), Temporal Breach "to the same location": a
      // unit cannot be played to the base of a player other than its controller.
      // A stolen unit in its new controller's base cannot come back, and stays
      // in Banishment.
      const nowhere =
        effect.destinationIndex === undefined &&
        effect.toBase !== true &&
        permanent.location.kind === "base" &&
        permanent.location.player !== player;
      const destination: Location =
        effect.toBase === true ||
        battlefieldId === undefined ||
        state.battlefields[battlefieldId] === undefined ||
        closedToOutsiders(state, battlefieldId, player)
          ? { kind: "base", player }
          : { kind: "battlefield", id: battlefieldId };
      // R419.3.b / R355.1.a — it is played again, so whoever plays it is offered
      // its optional additional cost again ([Accelerate]); what was paid the
      // first time belongs to that play, not this one.
      const ask = nowhere ? undefined : askPlayExtra(state, context, effect, targetId, player);
      if (ask !== undefined) return ask;
      const extra = payChosenExtra(state, context, targetId, "banished", player);
      state = extra.state;
      // R124 — Banishment is a Non-Board Zone (R56.1), so what comes back is
      // a new object: R124.1 ends its damage, its buff, its statuses and every
      // modifier and granted keyword it carried, whatever their duration. It
      // used to be rewritten in place, which kept all of that across the
      // banish. R719.5 — whatever was Attached to it detaches and stays where
      // it is; the cleanup recalls loose gear from a battlefield (R149.3).
      const { [targetId]: _left, ...others } = state.permanents;
      for (const [otherId, other] of Object.entries(others)) {
        if (other.attachedTo !== targetId) continue;
        const { attachedTo: _host, ...loose } = other;
        others[otherId] = loose;
      }
      const off = forgetObjects({ ...state, permanents: others }, [targetId]);
      if (nowhere) {
        const seat = seatOf(off, owner);
        return {
          state: { ...off, players: { ...off.players, [owner]: { ...seat, banished: [...seat.banished, targetId] } } },
          events: [{ type: "banished", playerId: owner, cardId: targetId }],
        };
      }
      // R419.3.b — "all steps of Play as normal": it enters as any played
      // unit does (R359.2.c exhausted, unless something has it enter ready),
      // its owner controlling it (R56), and R190.3.a.1 has it apply Contested
      // to a battlefield its owner does not control, which the cleanup turns
      // into a showdown or a combat (R323.8, R323.9). It comes back from
      // Banishment, which is none of R811.3's play sources, so a "when I'm
      // played from [Hidden]" does not fire again.
      const entered = enterBoard(off, player, targetId, destination, {
        playedFrom: "banished",
        ...(extra.paid ? { paidAdditionalCost: true } : {}),
      });
      // R56 — still its owner's card, wherever it goes when it leaves.
      const placed = entered.state.permanents[targetId];
      const owned =
        player !== owner && placed !== undefined
          ? { ...entered.state, permanents: { ...entered.state.permanents, [targetId]: { ...placed, owner } } }
          : entered.state;
      return {
        state: owned,
        events: [
          ...extra.events,
          { type: "banished", playerId: owner, cardId: targetId },
          // A real play, so R383.4.a's play effects trigger off it.
          ...entered.events,
        ],
      };
    }

    case "recycleRevealed": {
      const player = seatOf(state, context.controller);
      const going = state.revealed.filter((cardId) =>
        player.mainDeck.includes(cardId),
      );
      if (going.length === 0) return { state, events: [] };
      // R416.1 — recycling puts a card on the *bottom* of the Main Deck.
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: {
              ...player,
              mainDeck: [
                ...player.mainDeck.filter((cardId) => !going.includes(cardId)),
                ...going,
              ],
            },
          },
        },
        events: going.map((cardId) => ({
          type: "cardRecycled" as const,
          playerId: context.controller,
          cardId,
        })),
      };
    }

    case "returnFromTrash": {
      const eligible = trashCandidates(state, context.controller, effect);
      if (effect.count <= 0 || eligible.length === 0) {
        return { state, events: [] };
      }
      // Nothing to ask when every candidate is going — unless "up to" makes
      // fewer an answer too.
      if (effect.upTo !== true && eligible.length <= effect.count) {
        return returnToOwners(state, eligible);
      }
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: {
              kind: "chooseFromRevealed",
              // R355.13 — "up to" includes none, which stops the returning.
              legal: effect.upTo === true ? [...eligible, NO_TARGET] : eligible,
              keep: 1,
            },
          },
          resume: { ...effect, op: "takeFromTrash" },
          context,
        },
      };
    }

    case "takeFromTrash": {
      const answer = context.answer ?? [];
      const eligible = trashCandidates(state, context.controller, effect);
      const chosen = answer.filter((cardId) => eligible.includes(cardId));
      const moved = returnToOwners(state, chosen);
      // "Up to" answered with nothing is the player stopping.
      if (effect.upTo === true && chosen.length === 0) return moved;
      // The rest of "up to two", asked afresh: the answer belonged to this
      // pick and must not answer the next one.
      const { answer: _used, ...clean } = context;
      const next = execute(
        moved.state,
        {
          ...effect,
          op: "returnFromTrash",
          count: effect.count - Math.max(1, chosen.length),
        },
        clean,
      );
      return { ...next, events: [...moved.events, ...next.events] };
    }

    case "playFromTrash": {
      const trash = seatOf(state, context.controller).trash;
      // R711 — a card in the trash is read on its printed values.
      const legal = trash.filter((cardId) => {
        const card = state.cards[cardId];
        // Remember the Fallen — "units and/or gear".
        if (card?.type !== "unit" && (effect.orType === undefined || card?.type !== effect.orType)) return false;
        if (effect.maxEnergy !== undefined && card.cost.energy > effect.maxEnergy) {
          return false;
        }
        if (effect.maxPower !== undefined && powerPips(card.cost) > effect.maxPower) {
          return false;
        }
        return true;
      });
      // R419.3.c — "If there are no eligible cards to Play when instructed to
      // Play in this manner, then nothing happens and resolution continues."
      if (legal.length === 0) return { state, events: [] };

      // Remember the Fallen — "up to 3": the plays still to come after this
      // one, asked of the trash as it stands once this one is finished.
      const more = (effect.count ?? 1) - 1;
      const rest: Effect = {
        op: "takeTrashPlay",
        legal,
        ...(effect.ignore !== undefined ? { ignore: effect.ignore } : {}),
        ...(effect.toBase === true ? { toBase: true as const } : {}),
        ...(more > 0 ? { then: { ...effect, count: more } } : {}),
      };
      // With one candidate and nothing to pay there is nothing to decide. With
      // something to pay the question is still asked: it is where R444.2.c
      // lets the player add the resources the payment will need. "Up to"
      // always asks: playing none of them is an answer (R355.13).
      if (legal.length === 1 && effect.ignore === "all" && effect.upTo !== true) {
        return execute(state, rest, { ...context, answer: legal });
      }
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: {
              kind: "chooseFromRevealed",
              legal: effect.upTo === true ? [...legal, NO_TARGET] : legal,
              keep: 1,
              ...(effect.ignore === "all" ? {} : { mayFund: true as const }),
            },
          },
          resume: rest,
          context,
        },
      };
    }

    case "takeTrashPlay": {
      const cardId = context.answer?.[0];
      const { answer: _used, ...clean } = context;
      if (
        cardId === undefined ||
        !effect.legal.includes(cardId) ||
        !seatOf(state, context.controller).trash.includes(cardId)
      ) {
        return { state, events: [] };
      }
      // Remember the Fallen — this play first, whatever it stops to ask, then
      // the rest of "up to 3". `seq` carries the rest through every pause.
      if (effect.then !== undefined) {
        const { then, ...single } = effect;
        return execute(state, { op: "seq", steps: [single, then] }, context);
      }
      {
        // R355.1.a — the additional cost is chosen before the location (R355.2).
        const ask = askPlayExtra(state, context, effect, cardId);
        if (ask !== undefined) return ask;
      }
      // R355.2 — the controller's base or a battlefield they control, widened
      // by any permission the card carries (R355.2.b). R358.3.a — a
      // destination a board restriction forbids is skipped, not an error.
      const base: Location = { kind: "base", player: context.controller };
      const places = (
        effect.toBase === true
          ? [base]
          : validPlayLocations(state, context.controller, cardId)
      ).filter(
        (place) =>
          !cannotPlay(state, context.controller, cardId, place) &&
          !(
            place.kind === "battlefield" &&
            // R462.2 closes a fight to outside *Units*; a [Deploy] gear may
            // still be played there (R830.1.b.1, 2026-10-09).
            state.cards[cardId]?.type !== "gear" &&
            closedToOutsiders(state, place.id, context.controller)
          ),
      );
      const only = places[0];
      if (only === undefined) return { state, events: [] };
      // Baron Nashor — "If you do, I enter there": R369's replacement decides
      // where he goes as he enters, so where to play him is no question.
      const goesToPit = entryReplacementsOf(state, cardId).some((r) => r.enterAt === "baronPit");
      if (places.length === 1 || goesToPit) {
        return playOutOfTrash(state, context.controller, cardId, goesToPit ? base : only, effect.ignore, "trash", effect.reduceEnergy, extraChosen(context, cardId));
      }
      // A place is answered by id: a battlefield by its own, the base by the
      // player it belongs to — the `location` filter's convention.
      const legal = places.map((place) =>
        place.kind === "base" ? context.controller : place.id,
      );
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: {
              kind: "chooseFromRevealed",
              legal,
              keep: 1,
              ...(effect.ignore === "all" ? {} : { mayFund: true as const }),
            },
          },
          resume: {
            op: "placeTrashPlay",
            cardId,
            legal,
            ...(effect.ignore !== undefined ? { ignore: effect.ignore } : {}),
            ...(effect.reduceEnergy !== undefined ? { reduceEnergy: effect.reduceEnergy } : {}),
          },
          context: clean,
        },
      };
    }

    case "placeTrashPlay": {
      const named = context.answer?.[0];
      if (named === undefined || !effect.legal.includes(named)) {
        return { state, events: [] };
      }
      if (!seatOf(state, context.controller).trash.includes(effect.cardId)) {
        return { state, events: [] };
      }
      const place = locationNamedBy(state, named, context.controller);
      if (place === undefined) return { state, events: [] };
      {
        const ask = askPlayExtra(state, context, effect, effect.cardId);
        if (ask !== undefined) return ask;
      }
      return playOutOfTrash(state, context.controller, effect.cardId, place, effect.ignore, "trash", effect.reduceEnergy, extraChosen(context, effect.cardId));
    }

    case "grantFlowFromTrash": {
      const legal = seatOf(state, context.controller).trash.filter(
        (cardId) => state.cards[cardId]?.type === "spell",
      );
      if (legal.length === 0) return { state, events: [] };
      const rest: Effect = { op: "takeFlowGrant", duration: effect.duration, legal };
      if (legal.length === 1) {
        return execute(state, rest, { ...context, answer: legal });
      }
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: { kind: "chooseFromRevealed", legal, keep: 1 },
          },
          resume: rest,
          context,
        },
      };
    }

    case "takeFlowGrant": {
      const spellId = context.answer?.[0];
      if (
        spellId === undefined ||
        !effect.legal.includes(spellId) ||
        !seatOf(state, context.controller).trash.includes(spellId)
      ) {
        return { state, events: [] };
      }
      const card = state.cards[spellId];
      if (card === undefined) return { state, events: [] };
      // "[Flow] equal to its cost" — R829.1.c.1's alternate cost is the
      // spell's own printed cost, Energy and Power both (R711). A modifier on
      // the card where it lies, which `characteristicsOf` reads back as a
      // cost keyword even off the board; R317.2.c ends it with the turn.
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `flow-${state.modifiers.length}-${spellId}`,
              targetId: spellId,
              modification: {
                layer: "ability",
                op: "grantCostKeyword",
                keyword: "flow",
                costs: [{ kind: "pay", cost: card.cost }],
              },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };
    }

    case "grantPlayFromHand":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `handplay-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: {
                layer: "ability",
                op: "playFromHand",
                ...(effect.cardType !== undefined ? { cardType: effect.cardType } : {}),
                ...(effect.maxEnergy !== undefined ? { maxEnergy: effect.maxEnergy } : {}),
                ...(effect.waiveEnergy === true ? { waiveEnergy: true as const } : {}),
                ...(effect.keyword !== undefined ? { keyword: effect.keyword } : {}),
                ...(effect.ignoreCost === true ? { ignoreCost: true as const } : {}),
                ...(effect.anyTiming === true ? { anyTiming: true as const } : {}),
                ...(effect.immediate === true ? { immediate: true as const } : {}),
                ...(effect.here === true
                  ? (() => {
                      const here = state.permanents[context.sourceId]?.location ?? context.sourceLocation;
                      return here === undefined ? {} : { destination: here };
                    })()
                  : {}),
              },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };

    case "grantFreeHide":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `freehide-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: { layer: "ability", op: "hideIgnoringCost" },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };

    case "conditional": {
      const branch = holds(state, effect.test, context)
        ? effect.then
        : effect.otherwise;
      if (branch === undefined) return { state, events: [] };
      return execute(state, branch, context);
    }

    case "splitDamage": {
      const dealer = context.targets[effect.targetIndex];
      if (effect.amount === undefined && (dealer === undefined || state.permanents[dealer] === undefined)) {
        return { state, events: [] };
      }
      // R715.3 (2026-10-09) — "If the Deal action Splits damage, then the Bonus
      // Damage applies to the amount of Damage that will be Split" (its own
      // example: Volibear, Furious with Annie, Fiery splits 6, among up to 6
      // units). Added once, here, so the shares below carry none of it; only a
      // location's Bonus Damage (Void Gate, on units there) is still per unit.
      // R715.4: nothing to split, no Bonus Damage.
      const base = effect.amount ?? mightOf(state, dealer!);
      const splitBonus = base > 0 ? bonusDamageFor(state, context.controller, context.sourceId) : 0;
      return execute(
        state,
        {
          op: "splitDamageRest",
          remaining: base + splitBonus,
          assigned: [],
          among: effect.among,
          ...(effect.perKill !== undefined ? { perKill: effect.perKill } : {}),
          ...(effect.oneBattlefield === true ? { oneBattlefield: true as const } : {}),
        },
        context,
      );
    }

    case "splitDamageRest": {
      // The point just placed, if this is a resumption.
      const answer = context.answer ?? [];
      const assigned = [...effect.assigned, ...answer.slice(0, 1)];
      let remaining = effect.remaining - Math.min(answer.length, 1);
      // Scorched Earth — "at a single battlefield": where the first unit
      // given a point stands is where every later point goes.
      const single = effect.oneBattlefield === true ? state.permanents[assigned[0] ?? ""]?.location : undefined;
      const legal = legalTargets(
        state,
        context.controller,
        effect.among,
        context.sourceId,
      )
        .filter((id) => id !== NO_TARGET)
        .filter((id) => single === undefined || sameLocation(state.permanents[id]?.location ?? single, single));
      const { answer: _answered, ...asked } = context;

      if (remaining > 0 && legal.length > 1) {
        return {
          state,
          events: [],
          pause: {
            decision: {
              player: context.controller,
              // One point to one unit: the "choice made while an effect
              // resolves" shape, answered with a single card.
              prompt: { kind: "chooseFromRevealed", legal, keep: 1 },
            },
            resume: { ...effect, remaining, assigned },
            context: asked,
          },
        };
      }
      // With one candidate there is nothing to ask: the rest is all its.
      if (remaining > 0 && legal.length === 1) {
        for (; remaining > 0; remaining -= 1) assigned.push(legal[0]!);
      }

      // R355.14.f — each recipient gets a positive share; they are dealt
      // together, in the order first chosen.
      const recipients = [...new Set(assigned)].filter(
        (id) => state.permanents[id] !== undefined,
      );
      if (recipients.length === 0) return { state, events: [] };
      // R715.3 — the player's and the source's Bonus Damage is already among
      // the points placed (`splitDamage`); a location's is still each unit's.
      const shares: Effect[] = recipients.map((id) => ({
        op: "applyDamage",
        targetId: id,
        amount: assigned.filter((each) => each === id).length + bonusDamageAt(state, id),
      }));
      return execute(
        state,
        {
          op: "seq",
          steps: [
            ...shares,
            {
              op: "killLethallyDamaged",
              ...(effect.perKill !== undefined ? { perKill: effect.perKill } : {}),
            },
          ],
        },
        { ...asked, targets: recipients },
      );
    }

    case "killLethallyDamaged": {
      // R142.4.b — lethal is a non-zero amount at or above the unit's Might.
      const lethal = context.targets.filter((id) => {
        const permanent = state.permanents[id];
        return (
          permanent !== undefined &&
          permanent.damage > 0 &&
          (permanent.damage >= mightOf(state, id) || anyDamageIsLethal(state, permanent))
        );
      });
      // Mordekaiser, Twice Slain — his death is left to the cleanup that
      // follows, which asks his controller (a pause here would be overtaken
      // by that cleanup, asking first); the others still die here and count.
      const waiting = lethal.filter((id) => deathQuestion(state, [id], {}) !== undefined);
      // R428.1.a.2 would kill them in the cleanup that follows anyway; doing
      // it here is what lets "each unit this kills" be counted. A death with
      // two replacements to order (R372) is left to that cleanup instead.
      const killed = killUnits(state, waiting.length === 0 ? lethal : lethal.filter((id) => !waiting.includes(id)));
      if (killed.choice !== undefined) return { state, events: [] };
      const kills = killed.events.filter(
        (event) => event.type === "unitKilled" && lethal.includes(event.cardId),
      ).length;
      if (effect.perKill === undefined || kills === 0) {
        return { state: killed.state, events: killed.events };
      }
      const perKill = effect.perKill;
      const after = execute(
        killed.state,
        { op: "seq", steps: Array.from({ length: kills }, () => perKill) },
        context,
      );
      return { ...after, events: [...killed.events, ...after.events] };
    }

    case "revealBanishPlay": {
      const player = seatOf(state, context.controller);
      const revealed = player.mainDeck.slice(0, effect.count);
      if (revealed.length === 0) return { state, events: [] };
      // Wild Claw — "Look at": seen by its controller, not revealed (R424.2.b).
      const shown: GameEvent[] =
        effect.look === true
          ? [{ type: "cardsSeen", playerId: context.controller, cardIds: revealed }]
          : revealed.map((cardId) => ({ type: "cardRevealed", playerId: context.controller, cardId }));
      // Undertitan — "As I'm revealed from your deck". Looking is not revealing.
      if (effect.look !== true) {
        const lifted = revealedFromDeck(state, context.controller, revealed);
        state = lifted.state;
        shown.push(...lifted.events);
      }
      const eligible = revealed.filter(
        (id) =>
          effect.onlyType === undefined ||
          cardIsType(state.cards[id], effect.onlyType) ||
          cardIsType(state.cards[id], effect.orType),
      ).filter((id) => effect.maxMight === undefined || (state.cards[id]?.might ?? 0) <= effect.maxMight);
      return {
        state,
        events: shown,
        pause: {
          decision: {
            player: context.controller,
            // R355.13 — "you may" includes choosing none.
            prompt: { kind: "chooseFromRevealed", legal: [...eligible, NO_TARGET], keep: 1 },
          },
          resume: {
            op: "banishRevealedToPlay",
            revealed,
            ...(effect.reduceEnergy === undefined ? {} : { reduceEnergy: effect.reduceEnergy }),
            ...(effect.rest === undefined ? {} : { rest: effect.rest }),
            ...(effect.empower === true ? { empower: true as const } : {}),
            ...(effect.ignoreCost === true ? { ignoreCost: true as const } : {}),
          },
          context,
        },
      };
    }

    case "banishRevealedToPlay": {
      const player = seatOf(state, context.controller);
      const picked = (context.answer ?? []).find((id) => effect.revealed.includes(id) && player.mainDeck.includes(id));
      const rest = effect.revealed.filter((id) => id !== picked && player.mainDeck.includes(id));
      // Void Rush — "Draw any you didn't banish": into the hand, in the order
      // they were revealed, rather than to the bottom. Spiritforged errata
      // (2026-01-14): the banished one is not drawn, played or not; one
      // left unplayed stays in Banishment. It used to say "any you did not
      // play this way", and the engine drew a banished card that was not
      // played.
      const drawRest = effect.rest === "draw";
      // R416.1 — the rest go to the bottom, in the order they were revealed.
      const mainDeck = drawRest
        ? player.mainDeck.filter((id) => id !== picked && !rest.includes(id))
        : [...player.mainDeck.filter((id) => id !== picked && !rest.includes(id)), ...rest];
      const events: GameEvent[] = rest.map((cardId) =>
        drawRest
          ? { type: "cardDrawn", playerId: context.controller, cardId }
          : { type: "cardRecycled", playerId: context.controller, cardId },
      );
      let next: GameState = {
        ...state,
        players: {
          ...state.players,
          [context.controller]: {
            ...player,
            mainDeck,
            ...(drawRest ? { hand: [...player.hand, ...rest] } : {}),
            banished: picked === undefined ? player.banished : [...player.banished, picked],
          },
        },
      };
      if (picked !== undefined) {
        events.unshift({ type: "banished", playerId: context.controller, cardId: picked });
        next = {
          ...next,
          modifiers: [
            ...next.modifiers,
            {
              id: `banishPlay-${next.modifiers.length}-${picked}`,
              targetId: context.controller,
              modification: {
                layer: "ability",
                op: "playFromBanishment",
                cardId: picked,
                immediate: true,
                ...(effect.reduceEnergy === undefined ? {} : { reduceEnergy: effect.reduceEnergy }),
                ...(effect.empower === true ? { empower: true as const } : {}),
                ...(effect.ignoreCost === true ? { ignoreCost: true as const } : {}),
              },
              duration: "thisTurn",
            },
          ],
        };
      }
      return { state: next, events };
    }

    case "setLegend": {
      const who = effect.who === "you" ? context.controller : opponentsOf(state, context.controller)[0];
      if (who === undefined) return { state, events: [] };
      // R355.10.g (2026-10-09) — with more than one legend there (Neeko,
      // Blending In), the controller chooses which as this resolves. Only a
      // legend the instruction would change is offered: readying a ready one
      // does nothing (R414.1).
      const open = legendsOf(state, who).filter((legendId) => legendExhausted(state, legendId) !== effect.exhausted);
      const named = effect.chosen === true ? (context.answer ?? [])[0] : open.length === 1 ? open[0] : undefined;
      if (named === undefined || !open.includes(named)) {
        if (effect.chosen === true || open.length === 0) return { state, events: [] };
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: open, keep: 1 } },
            resume: { ...effect, chosen: true },
            context,
          },
        };
      }
      return {
        state: withLegendStatus(state, named, { exhausted: effect.exhausted }),
        events: [{ type: effect.exhausted ? "objectExhausted" : "objectReadied", playerId: who, cardId: named }],
      };
    }

    case "addChosenLegend": {
      // R440.3.c (2026-10-09) — "only one of those Game Objects may exist in
      // play at a time. If a player would Create a Game Object that already
      // exists on the board or on the chain, that action is Negated": a
      // legend already in some Legend Zone is not offered again (the
      // ruling's "at most one legend on the board per legend chosen").
      const seat = seatOf(state, context.controller);
      const inPlay = new Set(state.turnOrder.flatMap((id) => legendsOf(state, id)));
      // A stale entry for this source (it left and came back without the
      // board path noticing) is gone with that earlier stay (R124).
      const stale = (seat.addedLegends ?? []).filter((legend) => legend.whileOnBoard === context.sourceId);
      for (const legend of stale) inPlay.delete(legend.cardId);
      // R440.3.b (2026-10-09) — "while I'm on the board": with its source gone already,
      // the duration is over before it begins, and nothing is created.
      const source = state.permanents[context.sourceId];
      if (source === undefined) return { state, events: [] };
      // "Those legends": the ones its controller chose for their own deck
      // (R103.1). Radiance FAQ (2026-10-26), item 1: a player who plays an
      // opponent's Neeko through Kharox adds a legend *they* chose, as if the
      // Neeko were their own, and none of its owner's; with no Neeko in their
      // own deck they chose nothing, and the instruction is ignored.
      const choices = seat.chosenLegends ?? [];
      const open = choices.filter((legendId) => !inPlay.has(legendId) && state.cards[legendId]?.type === "legend");
      const named = effect.chosen === true ? (context.answer ?? [])[0] : open.length === 1 ? open[0] : undefined;
      if (named === undefined || !open.includes(named)) {
        if (effect.chosen === true || open.length === 0) return { state, events: [] };
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: open, keep: 1 } },
            resume: { op: "addChosenLegend", chosen: true },
            context,
          },
        };
      }
      const kept = (seat.addedLegends ?? []).filter((legend) => legend.whileOnBoard !== context.sourceId);
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: {
              ...seat,
              // R174.2.b (2026-10-09) — "Created ready unless the effect specifies otherwise."
              addedLegends: [...kept, { cardId: named, whileOnBoard: context.sourceId, exhausted: false, empowered: false }],
            },
          },
        },
        events: [{ type: "legendAdded", playerId: context.controller, cardId: named, sourceId: context.sourceId }],
      };
    }

    case "revealTopDrawIf": {
      const top = seatOf(state, context.controller).mainDeck[0];
      if (top === undefined) return { state, events: [] };
      // Undertitan — "As I'm revealed from your deck".
      const lifted = revealedFromDeck(state, context.controller, [top]);
      state = lifted.state;
      // Read after the reveal: Undertitan's [Add] [2] went into this seat's
      // pool, and a seat read before it would write the old pool back.
      const player = seatOf(state, context.controller);
      const shown: GameEvent = { type: "cardRevealed", playerId: context.controller, cardId: top };
      const rest = player.mainDeck.slice(1);
      // Raving Witness — "[Mighty]": printed Might 5+ (R708, R711).
      const mightyEnough = effect.mighty !== true || (state.cards[top]?.might ?? 0) >= 5;
      if (cardIsType(state.cards[top], effect.cardType) && mightyEnough) {
        return {
          state: { ...state, players: { ...state.players, [context.controller]: { ...player, mainDeck: rest, hand: [...player.hand, top] } } },
          events: [shown, ...lifted.events, { type: "cardDrawn", playerId: context.controller, cardId: top }],
        };
      }
      if (effect.otherwise !== undefined) {
        const trashed: GameState = {
          ...state,
          players: { ...state.players, [context.controller]: { ...player, mainDeck: rest, trash: [...player.trash, top] } },
        };
        const events: GameEvent[] = [shown, ...lifted.events, { type: "cardBurned", playerId: context.controller, cardId: top }];
        if (effect.otherwise.then === undefined) return { state: trashed, events };
        const then = execute(trashed, effect.otherwise.then, context);
        return { ...then, events: [...events, ...then.events] };
      }
      // R416.1 — recycled to the bottom.
      return {
        state: { ...state, players: { ...state.players, [context.controller]: { ...player, mainDeck: [...rest, top] } } },
        events: [shown, ...lifted.events, { type: "cardRecycled", playerId: context.controller, cardId: top }],
      };
    }

    case "opponentGuessesTopType": {
      // "Choose an opponent": the chosen one, or the only one in a Duel.
      const guesser = chosenOpponent(state, context, effect.playerIndex);
      if (guesser === undefined) return { state, events: [] };
      // With no card to reveal the guess decides nothing, so it is not asked.
      if (seatOf(state, context.controller).mainDeck.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // The guessing player answers, as Party Favors' opponent does.
          decision: { player: guesser, prompt: { kind: "chooseOne", legal: Object.keys(GUESS_OPTIONS) } },
          resume: { op: "revealTopAgainstGuess" },
          context,
        },
      };
    }

    case "revealTopAgainstGuess": {
      if (effect.guess === undefined) {
        const guess = GUESS_OPTIONS[(context.answer ?? [])[0] ?? ""];
        if (guess === undefined) return { state, events: [] };
        // The guess is kept on the effect: Void Hatchling's look at the top
        // card may ask its own question before the reveal (`deckRevealPeek`).
        const { answer: _guessed, ...clean } = context;
        return execute(state, { op: "revealTopAgainstGuess", guess }, clean);
      }
      const top = seatOf(state, context.controller).mainDeck[0];
      if (top === undefined) return { state, events: [] };
      // Undertitan — "As I'm revealed from your deck".
      const lifted = revealedFromDeck(state, context.controller, [top]);
      const player = seatOf(lifted.state, context.controller);
      const rest = player.mainDeck.filter((id) => id !== top);
      const shown: GameEvent = { type: "cardRevealed", playerId: context.controller, cardId: top };
      // "If it has that type": the card's printed type (R711, it is in a Main Deck).
      if (cardIsType(lifted.state.cards[top], effect.guess)) {
        // R416.1 — recycled to the bottom of the Main Deck.
        return {
          state: { ...lifted.state, players: { ...lifted.state.players, [context.controller]: { ...player, mainDeck: [...rest, top] } } },
          events: [shown, ...lifted.events, { type: "cardRecycled", playerId: context.controller, cardId: top }],
        };
      }
      // R414.1 — "Otherwise, draw it": that card, into the hand.
      return {
        state: {
          ...lifted.state,
          players: { ...lifted.state.players, [context.controller]: { ...player, mainDeck: rest, hand: [...player.hand, top] } },
        },
        events: [shown, ...lifted.events, { type: "cardDrawn", playerId: context.controller, cardId: top }],
      };
    }

    case "moveFriendlyHomeFrom": {
      const battlefieldId = context.targets[effect.battlefieldIndex];
      if (battlefieldId === undefined) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            p.location.kind === "battlefield" &&
            p.location.id === battlefieldId &&
            isUnit(state, p.cardId) &&
            controllerOf(state, p.cardId) === context.controller,
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // "Any number": no Might limit, so the bound is never reached.
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: Number.MAX_SAFE_INTEGER } },
          resume: { op: "moveChosenHome", legal },
          context,
        },
      };
    }

    case "moveChosenHome": {
      const chosen = (context.answer ?? []).filter((id) => effect.legal.includes(id) && state.permanents[id] !== undefined);
      let current = state;
      const events: GameEvent[] = [];
      const { answer: _used, ...clean } = context;
      for (const unitId of chosen) {
        const moved = execute(current, { op: "moveUnit", targetIndex: 0, to: "base" }, { ...clean, targets: [unitId] });
        current = moved.state;
        events.push(...moved.events);
      }
      return { state: current, events };
    }

    case "moveUnitsHereHome": {
      // "Here" is where the source stands, or stood (R323.4).
      const here = state.permanents[context.sourceId]?.location ?? context.sourceLocation;
      if (here?.kind !== "battlefield") return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter((p) => {
          if (!isUnit(state, p.cardId) || !sameLocation(p.location, here)) return false;
          const mine = controllerOf(state, p.cardId) === context.controller;
          if (effect.controller === "enemy" ? mine : !mine) return false;
          return effect.maxMight === undefined || mightOf(state, p.cardId) <= effect.maxMight;
        })
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // "Any number" (R355.8 includes none); the Might cap is per unit, so
          // the total is unbounded.
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: Number.MAX_SAFE_INTEGER } },
          resume: { op: "moveChosenHome", legal },
          context,
        },
      };
    }

    case "raiseSourceMightTo": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      if (state.permanents[context.sourceId] === undefined) return { state, events: [] };
      // R477.3.b — "increased to" from a resolving effect is worked out now and
      // remembered as a plain increase; never a decrease (R477.3.c).
      const gap = mightOf(state, targetId) - mightOf(state, context.sourceId);
      if (gap <= 0) return { state, events: [] };
      return execute(state, { op: "modifyMight", amount: gap, duration: effect.duration, targetIndex: 0 }, { ...context, targets: [context.sourceId] });
    }

    case "eachKeepsOneUnit":
      return keepOneEach(state, context, [], turnOrderFrom(state, context.controller));

    case "keepChosenUnit": {
      const picked = (context.answer ?? []).find((id) => effect.legal.includes(id) && state.permanents[id] !== undefined);
      const { answer: _used, ...clean } = context;
      return keepOneEach(state, clean, picked === undefined ? effect.kept : [...effect.kept, picked], effect.players);
    }

    case "soldiersPerEquipment": {
      const from = effect.from ?? state.tokensCreated;
      let current = state;
      const events: GameEvent[] = [];
      const { answer, ...clean } = context;
      let left = effect.readyLeft ?? effect.ready;
      if (effect.readyLeft === undefined) {
        const count = Object.values(state.permanents).filter(
          (p) =>
            controllerOf(state, p.cardId) === context.controller &&
            state.cards[p.cardId]?.type === "gear" &&
            (state.cards[p.cardId]?.tags ?? []).includes("Equipment"),
        ).length;
        if (effect.resumed === undefined && count === 0) return { state, events: [] };
        const made = execute(state, effect.resumed ?? { op: "createToken", token: "sandSoldier", count }, context);
        // Zilean's "you may", or the question of where a Sand Soldier goes
        // (R355.2), stopped the tokens to ask: come back here after.
        if (made.pause !== undefined) {
          return { ...made, pause: { ...made.pause, resume: { op: "soldiersPerEquipment", ready: effect.ready, from, resumed: made.pause.resume } } };
        }
        current = made.state;
        events.push(...made.events);
      }
      // "Then ready two of them": every Sand Soldier this effect played. A
      // unit token played in place of one (Heimerdinger, Academy Instructor's
      // Mech) is one of "them" too: R375, it inherits what this linked
      // instruction does to the replaced play.
      const fresh = (s: GameState): CardId[] => {
        const ids: CardId[] = [];
        for (let i = from; i < s.tokensCreated; i += 1) {
          const id = Object.keys(s.permanents).find(
            (key) => key.startsWith("token-") && key.endsWith(`-${i}`) && s.cards[key]?.type === "unit",
          );
          if (id !== undefined && s.permanents[id]?.exhausted === true) ids.push(id);
        }
        return ids;
      };
      const readyOne = (tokenId: CardId): void => {
        const readied = execute(current, { op: "ready", targetIndex: 0 }, { ...clean, targets: [tokenId] });
        current = readied.state;
        events.push(...readied.events);
        left -= 1;
      };
      const picked = effect.readyLeft === undefined ? undefined : (answer ?? [])[0];
      if (picked !== undefined && fresh(current).includes(picked)) readyOne(picked);
      const rest = fresh(current);
      const first = current.permanents[rest[0] ?? ""]?.location;
      const together = rest.every((id) => {
        const at = current.permanents[id]?.location;
        return first !== undefined && at !== undefined && sameLocation(at, first);
      });
      // Which two is the player's choice, and only matters when the Sand
      // Soldiers went to different places.
      if (left > 0 && rest.length > left && !together) {
        return {
          state: current,
          events,
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: rest, keep: 1 } },
            resume: { op: "soldiersPerEquipment", ready: effect.ready, from, readyLeft: left },
            context: clean,
          },
        };
      }
      for (const tokenId of rest.slice(0, Math.max(left, 0))) readyOne(tokenId);
      return { state: current, events };
    }

    case "takeEquipmentFrom": {
      const unitId = context.targets[effect.targetIndex];
      if (unitId === undefined || state.permanents[context.sourceId] === undefined) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter((p) => p.attachedTo === unitId && (state.cards[p.cardId]?.tags ?? []).includes("Equipment"))
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1 } },
          resume: { op: "attachChosenToSource", legal },
          context,
        },
      };
    }

    case "attachChosenToSource": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked)) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      const attached = execute(state, { op: "attachSelf", targetIndex: 0 }, { ...clean, sourceId: picked, targets: [context.sourceId] });
      // Shady Spectacles asks for its copy as it attaches; the answer comes back under this effect's own context.
      return attached.pause === undefined ? attached : { ...attached, pause: { ...attached.pause, context: clean } };
    }

    case "dealPerEquipment": {
      const count = Object.values(state.permanents).filter((p) => p.attachedTo === context.sourceId).length;
      if (count === 0) return { state, events: [] };
      return execute(state, { op: "dealDamage", amount: effect.amount * count, targetIndex: effect.targetIndex }, context);
    }

    case "pairBonus": {
      const battlefieldId = context.targets[effect.battlefieldIndex];
      if (battlefieldId === undefined) return { state, events: [] };
      const here: Location = { kind: "battlefield", id: battlefieldId };
      const mine = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            sameLocation(p.location, here) &&
            controllerOf(state, p.cardId) === context.controller,
        )
        .map((p) => p.cardId);
      if (mine.length !== 2) return { state, events: [] };
      let current = state;
      const events: GameEvent[] = [];
      for (const unitId of mine) {
        const pumped = execute(current, { op: "modifyMight", amount: effect.amount, duration: "thisTurn", targetIndex: 0 }, { ...context, targets: [unitId] });
        current = pumped.state;
        events.push(...pumped.events);
      }
      return { state: current, events };
    }

    case "addModifier": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `mod-${state.modifiers.length}-${targetId}`,
              targetId,
              modification: effect.modification,
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };
    }

    case "revealPlayUnitHere": {
      const player = seatOf(state, context.controller);
      const revealed = player.mainDeck.slice(0, effect.count);
      if (revealed.length === 0) return { state, events: [] };
      const shown: GameEvent[] = revealed.map((cardId) => ({ type: "cardRevealed", playerId: context.controller, cardId }));
      // Undertitan — "As I'm revealed from your deck".
      {
        const lifted = revealedFromDeck(state, context.controller, revealed);
        state = lifted.state;
        shown.push(...lifted.events);
      }
      const playable = revealed.filter((id) => {
        const type = state.cards[id]?.type;
        return type === "unit" || type === "spell" || type === "gear";
      });
      if (playable.length === 0) {
        const none = execute(state, { op: "playRevealedHere", revealed }, { ...context, answer: [] });
        return { state: none.state, events: [...shown, ...none.events] };
      }
      return {
        state,
        events: shown,
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...playable, NO_TARGET], keep: 1, mayFund: true } },
          resume: { op: "playRevealedHere", revealed },
          context,
        },
      };
    }

    case "playRevealedHere": {
      const player = seatOf(state, context.controller);
      const chosenCard = (context.answer ?? []).find((id) => effect.revealed.includes(id));
      if (chosenCard !== undefined && state.cards[chosenCard]?.type !== "unit") {
        // R432.1.c.1 — revealed cards are still in the Main Deck. One that has
        // left it while this was asked (`mayFund`) is not there to banish, and
        // goes as a unit that left does below.
        if (!player.mainDeck.includes(chosenCard)) return recycleRevealedRest(state, context.controller, effect.revealed);
        // Not a unit: banished, then played through the permission.
        const rest = effect.revealed.filter((id) => id !== chosenCard && player.mainDeck.includes(id));
        return {
          state: {
            ...state,
            players: {
              ...state.players,
              [context.controller]: {
                ...player,
                mainDeck: [...player.mainDeck.filter((id) => id !== chosenCard && !rest.includes(id)), ...rest],
                banished: [...player.banished, chosenCard],
              },
            },
            modifiers: [
              ...state.modifiers,
              {
                id: `banishPlay-${state.modifiers.length}-${chosenCard}`,
                targetId: context.controller,
                modification: { layer: "ability", op: "playFromBanishment", cardId: chosenCard, immediate: true, anyTiming: true },
                duration: "thisTurn",
              },
            ],
          },
          events: [
            { type: "banished", playerId: context.controller, cardId: chosenCard },
            ...rest.map((cardId) => ({ type: "cardRecycled" as const, playerId: context.controller, cardId })),
          ],
        };
      }
      const c = context.controller;
      const picked = (context.answer ?? []).find((id) => effect.revealed.includes(id) && state.cards[id]?.type === "unit");
      if (picked === undefined || !player.mainDeck.includes(picked)) return recycleRevealedRest(state, c, effect.revealed);
      // Spiritforged errata (2026-01-14) — "banish one, then play it": a unit
      // goes through Banishment too (R428, 2026-10-09). It used to be played
      // straight out of the Main Deck, and recycled when it could not be paid
      // for; now it stays banished.
      const banished: GameState = {
        ...state,
        players: {
          ...state.players,
          [c]: { ...player, mainDeck: player.mainDeck.filter((id) => id !== picked), banished: [...player.banished, picked] },
        },
      };
      const shown: GameEvent = { type: "banished", playerId: c, cardId: picked };
      // "If it is a unit, you may play it here": R420.3.b.2's own example
      // (2026-10-09) — a permission added to the usual places (R355.2), with
      // "here" read as this resolves. A place a restriction closes is not offered.
      const open = (place: Location): boolean =>
        !cannotPlay(banished, c, picked, place) && !(place.kind === "battlefield" && closedToOutsiders(banished, place.id, c));
      const named = (place: Location): CardId => (place.kind === "base" ? c : place.id);
      const here = state.permanents[context.sourceId]?.location;
      const legal = [
        ...new Set([
          ...(here !== undefined && open(here) ? [named(here)] : []),
          ...validPlayLocations(banished, c, picked).filter(open).map(named),
        ]),
      ];
      if (legal.length === 0) {
        const rest = recycleRevealedRest(banished, c, effect.revealed);
        return { state: rest.state, events: [shown, ...rest.events] };
      }
      const place: Effect = { op: "placeRevealedHere", revealed: effect.revealed, cardId: picked, legal };
      const { answer: _picked, ...clean } = context;
      if (legal.length === 1) {
        const played = execute(banished, place, { ...clean, answer: legal });
        return { ...played, events: [shown, ...played.events] };
      }
      return {
        state: banished,
        events: [shown],
        pause: {
          decision: { player: c, prompt: { kind: "chooseFromRevealed", legal, keep: 1, mayFund: true } },
          resume: place,
          context: clean,
        },
      };
    }

    case "placeRevealedHere": {
      const c = context.controller;
      const named = context.answer?.[0];
      const destination = named === undefined || !effect.legal.includes(named) ? undefined : locationNamedBy(state, named, c);
      if (destination === undefined || !seatOf(state, c).banished.includes(effect.cardId)) {
        return recycleRevealedRest(state, c, effect.revealed);
      }
      const ask = askPlayExtra(state, context, effect, effect.cardId);
      if (ask !== undefined) return ask;
      // R420.3.b — play's every step, its cost paid, out of Banishment.
      const outcome = playOutOfTrash(state, c, effect.cardId, destination, undefined, "banished", undefined, extraChosen(context, effect.cardId));
      // Not paid for, it is not played and stays banished.
      const played = outcome.events.some((e) => e.type === "abilityDeclined") ? { state, events: [] } : outcome;
      const rest = recycleRevealedRest(played.state, c, effect.revealed);
      return { state: rest.state, events: [...played.events, ...rest.events] };
    }

    case "chooseThenTrade": {
      const anchorId = context.targets[effect.anchorIndex];
      const anchor = anchorId === undefined ? undefined : state.permanents[anchorId];
      if (anchorId === undefined || anchor === undefined) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            p.cardId !== anchorId &&
            isUnit(state, p.cardId) &&
            sameLocation(p.location, anchor.location) &&
            controllerOf(state, p.cardId) !== context.controller,
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: { op: "tradeWithChosen", anchorId, legal },
          context,
        },
      };
    }

    case "tradeWithChosen": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked)) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      return execute(state, { op: "mutualDamage", targetIndex: 0, otherIndex: 1 }, { ...clean, targets: [effect.anchorId, picked] });
    }

    case "dealExcess": {
      const where = state.permanents[context.sourceId]?.location ?? context.eventLocation;
      const excess = state.lastCombatExcess;
      if (excess === undefined || where?.kind !== "battlefield" || excess.battlefieldId !== where.id) {
        return { state, events: [] };
      }
      const amount = excess.byPlayer[context.controller] ?? 0;
      if (amount === 0) return { state, events: [] };
      return execute(state, { op: "dealDamage", amount, targetIndex: effect.targetIndex }, context);
    }

    case "banishFromTrashThen": {
      const trashes = effect.anyTrash === true ? turnOrderFrom(state, context.controller) : [context.controller];
      const legal = trashes
        .flatMap((p) => seatOf(state, p).trash)
        .filter((id) => effect.cardType === undefined || cardIsType(state.cards[id], effect.cardType));
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1 } },
          resume: { op: "banishTrashChosen", legal, then: effect.then, ...(effect.keepTargets === true ? { keepTargets: true as const } : {}) },
          context,
        },
      };
    }

    case "banishTrashChosen": {
      const picked = (context.answer ?? [])[0];
      // R56 — a banished card goes to its owner's banishment: whoever's trash held it.
      const holder = picked === undefined ? undefined : state.turnOrder.find((p) => seatOf(state, p).trash.includes(picked));
      if (picked === undefined || holder === undefined || !effect.legal.includes(picked)) return { state, events: [] };
      const seat = seatOf(state, holder);
      const banished: GameState = {
        ...state,
        players: {
          ...state.players,
          [holder]: { ...seat, trash: seat.trash.filter((id) => id !== picked), banished: [...seat.banished, picked] },
        },
      };
      const { answer: _used, ...clean } = context;
      const then = execute(banished, effect.then, effect.keepTargets === true ? clean : { ...clean, targets: [context.sourceId] });
      return { ...then, events: [{ type: "banished", playerId: holder, cardId: picked }, ...then.events] };
    }

    case "grantDeathChannel": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      const ability: TriggeredAbility = {
        kind: "triggered",
        trigger: { on: "permanentKilled", subject: "self" },
        effect: { op: "channel", count: 1, exhausted: true, player: context.controller },
      };
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `deathChannel-${state.modifiers.length}-${targetId}`,
              targetId,
              modification: { layer: "ability", op: "grantAbility", ability },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };
    }

    case "grantDeathEffect": {
      // Deadly Flourish — the unit's controller owns the granted trigger
      // (R383's death trigger goes with the dying object), but "play a Gold"
      // is the caster's, so the effect is pinned to them.
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      const ability: TriggeredAbility = {
        kind: "triggered",
        trigger: { on: "permanentKilled", subject: "self" },
        effect: { op: "asGranter", player: context.controller, effect: effect.effect },
      };
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `deathEffect-${state.modifiers.length}-${targetId}`,
              targetId,
              modification: { layer: "ability", op: "grantAbility", ability },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };
    }

    case "asGranter":
      if (!isSeated(state, effect.player)) return { state, events: [] };
      return execute(state, effect.effect, { ...context, controller: effect.player });

    case "returnSourceFromTrash": {
      const seat = seatOf(state, context.controller);
      if (!seat.trash.includes(context.sourceId)) return { state, events: [] };
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: { ...seat, trash: seat.trash.filter((id) => id !== context.sourceId), hand: [...seat.hand, context.sourceId] },
          },
        },
        events: [{ type: "returnedToHand", playerId: context.controller, cardId: context.sourceId }],
      };
    }

    case "returnTargetFromTrash": {
      const cardId = context.targets[effect.targetIndex];
      if (cardId === undefined) return { state, events: [] };
      // R56 — to the hand of the player whose trash it is in: its owner.
      return returnToOwners(state, [cardId]);
    }

    case "banishSourceFromDeckToPlay": {
      const seat = seatOf(state, context.controller);
      // Out of the Main Deck already (the effect that saw him drew or played
      // him), there is nothing to banish.
      if (!seat.mainDeck.includes(context.sourceId)) return { state, events: [] };
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: {
              ...seat,
              mainDeck: seat.mainDeck.filter((id) => id !== context.sourceId),
              banished: [...seat.banished, context.sourceId],
            },
          },
          modifiers: [
            ...state.modifiers,
            {
              id: `banishPlay-${state.modifiers.length}-${context.sourceId}`,
              targetId: context.controller,
              modification: {
                layer: "ability",
                op: "playFromBanishment",
                cardId: context.sourceId,
                // "You may play me", with no window named: a play made as this
                // resolves, so at any timing and gone with the next action.
                immediate: true,
                anyTiming: true,
                alternateCost: effect.alternateCost,
              },
              duration: "thisTurn",
            },
          ],
        },
        events: [{ type: "banished", playerId: context.controller, cardId: context.sourceId }],
      };
    }

    case "playSourceFromDeck": {
      if (!seatOf(state, context.controller).mainDeck.includes(context.sourceId) || state.cards[context.sourceId]?.type !== "unit") {
        return { state, events: [] };
      }
      const ask = askPlayExtra(state, context, effect, context.sourceId);
      if (ask !== undefined) return ask;
      const extra = payChosenExtra(state, context, context.sourceId, "mainDeck");
      const seat = seatOf(extra.state, context.controller);
      const out = {
        ...extra.state,
        players: { ...extra.state.players, [context.controller]: { ...seat, mainDeck: seat.mainDeck.filter((id) => id !== context.sourceId) } },
      };
      const entered = enterBoard(out, context.controller, context.sourceId, { kind: "base", player: context.controller }, {
        playedFrom: "mainDeck",
        ...(extra.paid ? { paidAdditionalCost: true } : {}),
      });
      return { state: entered.state, events: [...extra.events, ...entered.events] };
    }

    case "spendBuffsFor": {
      // R701–705 — only a buffed unit has a buff to spend, and only your own.
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            p.buffed === true &&
            isUnit(state, p.cardId) &&
            controllerOf(state, p.cardId) === context.controller,
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // "Any number": no Might limit, so the bound is never reached.
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: Number.MAX_SAFE_INTEGER } },
          resume: { op: "spendChosenBuffs", legal, each: effect.each },
          context,
        },
      };
    }

    case "spendChosenBuffs": {
      const chosen = [...new Set(context.answer ?? [])].filter(
        (id) => effect.legal.includes(id) && state.permanents[id]?.buffed === true,
      );
      const { answer: _used, ...clean } = context;
      const permanents = { ...state.permanents };
      for (const cardId of chosen) {
        const permanent = permanents[cardId]!;
        // An extra buff (Lee Sin, Ascetic) is spent before the first.
        if ((permanent.extraBuffs ?? 0) > 0) {
          permanents[cardId] = { ...permanent, extraBuffs: permanent.extraBuffs! - 1 };
          continue;
        }
        const { buffed: _spent, ...rest } = permanent;
        permanents[cardId] = rest;
      }
      if (chosen.length === 0) return { state, events: [] };
      // "For each buff spent": the effect once per buff, in one sequence so a
      // step that stops to ask resumes the rest.
      const ran = execute(
        { ...state, permanents },
        { op: "seq", steps: chosen.map(() => effect.each) },
        clean,
      );
      // Fae Dragon — "When you spend a buff": one event per buff spent.
      const spent: GameEvent[] = chosen.map((cardId) => ({ type: "buffSpent", playerId: context.controller, cardId }));
      return { ...ran, events: [...spent, ...ran.events] };
    }

    case "killThenRevealBanishPlay": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      // R323.4 — the killed unit's Might as it stood, noted before it dies.
      const might = mightOf(state, targetId);
      return execute(
        state,
        {
          op: "seq",
          steps: [
            { op: "kill", targetIndex: effect.targetIndex },
            {
              op: "revealBanishPlay",
              count: effect.count,
              onlyType: "unit",
              look: true,
              maxMight: might + effect.plusMight,
              ignoreCost: true,
            },
          ],
        },
        context,
      );
    }

    case "keepChosenRecycleRest": {
      const who = context.targets[effect.playerIndex];
      if (!isSeated(state, who)) return { state, events: [] };
      const { answer: _none, ...clean } = context;
      return execute(
        state,
        { op: "keepChosenNext", player: who, keep: effect.keep, kinds: ["unit", "gear", "rune", "hand"], kept: [] },
        clean,
      );
    }

    case "keepChosenNext": {
      const player = effect.player;
      const kept = [...effect.kept];
      if (effect.pool !== undefined) {
        const picked = [...new Set(context.answer ?? [])].filter((id) => effect.pool!.includes(id)).slice(0, effect.keep);
        kept.push(...picked);
      }
      const { answer: _used, ...clean } = context;
      const seat = seatOf(state, player);
      // A unit gear (Lady of Clockwork) is one of their units, and a gear: kept
      // as one of the units, it is not asked about again among the gear.
      const board = (type: CardType): CardId[] =>
        Object.values(state.permanents)
          .filter(
            (p) =>
              (type === "unit" ? isUnit(state, p.cardId) : cardIsType(state.cards[p.cardId], type) && !kept.includes(p.cardId)) &&
              controllerOf(state, p.cardId) === player,
          )
          .map((p) => p.cardId);
      const poolOf = (kind: "unit" | "gear" | "rune" | "hand"): CardId[] =>
        kind === "rune" ? [...seat.runes] : kind === "hand" ? [...seat.hand] : board(kind);
      const kinds = [...effect.kinds];
      while (kinds.length > 0) {
        const kind = kinds.shift()!;
        const pool = poolOf(kind);
        if (pool.length <= effect.keep) {
          kept.push(...pool);
          continue;
        }
        return {
          state,
          events: [],
          pause: {
            decision: { player, prompt: { kind: "chooseFromRevealed", legal: pool, keep: effect.keep } },
            resume: { op: "keepChosenNext", player, keep: effect.keep, kinds, kept, pool },
            context: clean,
          },
        };
      }

      // "Recycle the rest" (R416): permanents and cards in hand to the bottom
      // of their owners' Main Decks, runes to the bottom of the rune deck
      // (R416.1.b). A token ceases to exist instead (R186.1).
      let current = state;
      const events: GameEvent[] = [];
      const leaving = [...poolOf("unit"), ...poolOf("gear")].filter((id) => !kept.includes(id));
      for (const cardId of leaving) {
        const permanent = current.permanents[cardId];
        if (permanent === undefined) continue;
        const owner = ownerOf(permanent);
        const { [cardId]: _gone, ...permanents } = current.permanents;
        // R719.5 — anything attached to it detaches and stays where it is.
        for (const [otherId, other] of Object.entries(permanents)) {
          if (other.attachedTo !== cardId) continue;
          const { attachedTo: _host, ...loose } = other;
          permanents[otherId] = loose;
        }
        const theirs = seatOf(current, owner);
        current = {
          ...current,
          permanents,
          players: {
            ...current.players,
            [owner]:
              current.cards[cardId]?.isToken === true ? theirs : { ...theirs, mainDeck: [...theirs.mainDeck, cardId] },
          },
        };
        events.push({ type: "cardRecycled", playerId: owner, cardId });
      }
      const runesLeaving = seat.runes.filter((id) => !kept.includes(id));
      if (runesLeaving.length > 0) {
        const theirs = seatOf(current, player);
        const runes = { ...current.runes };
        for (const runeId of runesLeaving) delete runes[runeId];
        current = {
          ...current,
          runes,
          players: {
            ...current.players,
            [player]: {
              ...theirs,
              runes: theirs.runes.filter((id) => !runesLeaving.includes(id)),
              runeDeck: [...theirs.runeDeck, ...runesLeaving],
            },
          },
        };
        events.push(...runesLeaving.map((cardId) => ({ type: "runeRecycled" as const, playerId: player, cardId })));
      }
      const handLeaving = seat.hand.filter((id) => !kept.includes(id));
      if (handLeaving.length > 0) {
        const theirs = seatOf(current, player);
        current = {
          ...current,
          players: {
            ...current.players,
            [player]: {
              ...theirs,
              hand: theirs.hand.filter((id) => !handLeaving.includes(id)),
              mainDeck: [...theirs.mainDeck, ...handLeaving],
            },
          },
        };
        events.push(...handLeaving.map((cardId) => ({ type: "cardRecycled" as const, playerId: player, cardId })));
      }
      return { state: current, events };
    }

    case "killChosenNotYours": {
      const who = context.targets[effect.playerIndex];
      if (!isSeated(state, who)) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter((p) => isUnit(state, p.cardId) && controllerOf(state, p.cardId) !== context.controller)
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      const then: Effect = { op: "kill", targetIndex: 0 };
      if (legal.length === 1) return execute(state, then, { ...context, targets: legal });
      return {
        state,
        events: [],
        pause: {
          decision: { player: who, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: { op: "onPicked", legal, then },
          context,
        },
      };
    }

    case "killOwnChosen":
    case "mayReturnUnit": {
      const who = context.targets[effect.playerIndex] as PlayerId | undefined;
      if (!isSeated(state, who)) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter((p) =>
          effect.op === "killOwnChosen"
            ? controllerOf(state, p.cardId) === who &&
              // "A unit they control": a unit gear (Lady of Clockwork) is one.
              (effect.cardType === "unit" ? isUnit(state, p.cardId) : cardIsType(state.cards[p.cardId], effect.cardType))
            : isUnit(state, p.cardId),
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      const then: Effect = effect.op === "killOwnChosen" ? { op: "kill", targetIndex: 0 } : { op: "returnToHand", targetIndex: 0 };
      // A forced kill with one candidate needs no question.
      if (effect.op === "killOwnChosen" && legal.length === 1) {
        return execute(state, then, { ...context, targets: legal });
      }
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: who,
            prompt: { kind: "chooseFromRevealed", legal: effect.op === "mayReturnUnit" ? [...legal, NO_TARGET] : legal, keep: 1 },
          },
          resume: { op: "onPicked", legal, then },
          context,
        },
      };
    }

    case "damageOnePerLocation":
    case "damageOnePerLocationPick": {
      const picked = effect.op === "damageOnePerLocationPick" ? [...effect.picked] : [];
      const { answer, ...clean } = context;
      if (effect.op === "damageOnePerLocationPick") {
        const pick = (answer ?? [])[0];
        if (pick !== undefined && pick !== NO_TARGET && state.permanents[pick] !== undefined) picked.push(pick);
      }
      // R355.5's "choose", so only units this player may choose (R355.5's
      // "can't be chosen" restrictions apply). Every battlefield, then each
      // opponent's base: the places an enemy unit can stand.
      const choosable = legalTargets(state, context.controller, { type: "unit", controller: "enemy" }, context.sourceId);
      const at = (place: Location): CardId[] =>
        choosable.filter((id) => {
          const where = state.permanents[id]?.location;
          return where !== undefined && sameLocation(where, place);
        });
      let locations: Location[] =
        effect.op === "damageOnePerLocationPick"
          ? effect.locations
          : [
              ...state.battlefieldOrder.map((id): Location => ({ kind: "battlefield", id })),
              ...opponentsOf(state, context.controller).map((player): Location => ({ kind: "base", player })),
            ];
      locations = locations.filter((place) => at(place).length > 0);
      const [next, ...rest] = locations;
      if (next !== undefined) {
        return {
          state,
          events: [],
          pause: {
            decision: {
              player: context.controller,
              // R355.13 — "up to one" includes none.
              prompt: { kind: "chooseFromRevealed", legal: [...at(next), NO_TARGET], keep: 1 },
            },
            resume: { op: "damageOnePerLocationPick", amount: effect.amount, locations: rest, picked },
            context: clean,
          },
        };
      }
      if (picked.length === 0) return { state, events: [] };
      return execute(state, { op: "seq", steps: picked.map((_, index) => ({ op: "dealDamage" as const, amount: effect.amount, targetIndex: index })) }, { ...clean, targets: picked });
    }

    case "playerMovesOwnUnit": {
      const who = context.targets[effect.playerIndex];
      // Angler Wyrm — "to my battlefield": where the source stands now.
      const mine = state.permanents[context.sourceId]?.location ?? context.sourceLocation;
      const battlefieldId =
        effect.toSource === true
          ? mine?.kind === "battlefield"
            ? mine.id
            : undefined
          : effect.battlefieldIndex === undefined
            ? undefined
            : context.targets[effect.battlefieldIndex];
      if (!isSeated(state, who) || battlefieldId === undefined || state.battlefields[battlefieldId] === undefined) {
        return { state, events: [] };
      }
      const there: Location = { kind: "battlefield", id: battlefieldId };
      // "A unit they control" that can actually go: R446.1 makes a unit
      // already there no move, and a restricted one can't (R359.3.e.6).
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            controllerOf(state, p.cardId) === who &&
            !sameLocation(p.location, there) &&
            !movementRestricted(state, p.cardId, there, context.controller),
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      const resume: Effect = { op: "movePickedTo", legal, battlefieldId, mover: who };
      if (legal.length === 1) return execute(state, resume, { ...context, answer: legal });
      return {
        state,
        events: [],
        pause: {
          decision: { player: who, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume,
          context,
        },
      };
    }

    case "movePickedTo": {
      // Gravity Field — once the mover has been asked to pay, the unit they
      // named rides on the effect and the answer is the payment's.
      const picked = effect.picked ?? (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked) || state.permanents[picked] === undefined) return { state, events: [] };
      const { answer, ...clean } = context;
      // Gravity Field — "Opponents must pay [1][A] to move one or more units
      // to this battlefield" is an Applied Cost on this move (R204.4), and
      // R204.4.c lets the player made to move "choose not to pay", and then
      // they cannot perform it. So they are asked, unless they could not pay
      // anyway; the answer leads to a payment, so it may be funded (R444.2.c).
      const there: Location = { kind: "battlefield", id: effect.battlefieldId };
      if (moveTaxOwed(state, there, effect.mover)) {
        if (payMoveTax(state, there, effect.mover) === undefined) return { state, events: [] };
        if (effect.picked === undefined) {
          return {
            state,
            events: [],
            pause: {
              decision: { player: effect.mover, prompt: { kind: "chooseOne", legal: [PAY_MOVE_TAX, DECLINE_MOVE_TAX], mayFund: true } },
              resume: { ...effect, picked },
              context: clean,
            },
          };
        }
        if ((answer ?? [])[0] !== PAY_MOVE_TAX) return { state, events: [] };
      }
      // They move it, so the move is theirs (and so is the payment).
      return execute(
        state,
        { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
        { ...clean, controller: effect.mover, targets: [picked, effect.battlefieldId] },
      );
    }

    case "recycleFromOpponentTrashes": {
      if (effect.count <= 0) return { state, events: [] };
      const trashes = effect.anyTrash === true ? turnOrderFrom(state, context.controller) : opponentsOf(state, context.controller);
      const legal = trashes.flatMap((player) => seatOf(state, player).trash);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            // R355.13 — "up to" includes none, which stops.
            prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1 },
          },
          resume: { op: "takeOpponentTrashRecycle", count: effect.count, ...(effect.anyTrash === true ? { anyTrash: true as const } : {}) },
          context,
        },
      };
    }

    case "takeOpponentTrashRecycle": {
      const picked = (context.answer ?? [])[0];
      const { answer: _used, ...clean } = context;
      const owner = (effect.anyTrash === true ? turnOrderFrom(state, context.controller) : opponentsOf(state, context.controller)).find(
        (player) => picked !== undefined && seatOf(state, player).trash.includes(picked),
      );
      if (picked === undefined || owner === undefined) return { state, events: [] };
      const seat = seatOf(state, owner);
      // R416.1 — recycling puts a card on the bottom of its owner's Main Deck.
      const recycled: GameState = {
        ...state,
        players: {
          ...state.players,
          [owner]: { ...seat, trash: seat.trash.filter((id) => id !== picked), mainDeck: [...seat.mainDeck, picked] },
        },
      };
      const events: GameEvent[] = [{ type: "cardRecycled", playerId: owner, cardId: picked }];
      const next = execute(
        recycled,
        { op: "recycleFromOpponentTrashes", count: effect.count - 1, ...(effect.anyTrash === true ? { anyTrash: true as const } : {}) },
        clean,
      );
      return { ...next, events: [...events, ...next.events] };
    }

    case "sendWeakerEnemiesHome": {
      const unitId = context.targets[effect.unitIndex];
      const battlefieldId = context.targets[effect.battlefieldIndex];
      if (unitId === undefined || state.permanents[unitId] === undefined || battlefieldId === undefined) {
        return { state, events: [] };
      }
      const might = mightOf(state, unitId);
      const going = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            p.location.kind === "battlefield" &&
            p.location.id === battlefieldId &&
            controllerOf(state, p.cardId) !== context.controller &&
            mightOf(state, p.cardId) < might,
        )
        .map((p) => p.cardId);
      if (going.length === 0) return { state, events: [] };
      // Not chosen (R355.5.a), so "can't be chosen" does not protect them.
      return execute(
        state,
        { op: "seq", steps: going.map((_, index) => ({ op: "moveUnit" as const, targetIndex: index, to: "base" as const })) },
        { ...context, targets: going },
      );
    }

    case "pickThen": {
      // R355.9.a — a unit on the board, any side; the filter narrows it.
      const legal = legalTargets(state, context.controller, effect.among, context.sourceId).filter((id) => id !== NO_TARGET);
      if (legal.length === 0) return { state, events: [] };
      const { answer: _stale, ...asked } = context;
      if (legal.length === 1 && effect.optional !== true) {
        return execute(state, effect.then, { ...asked, targets: legal });
      }
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: { kind: "chooseFromRevealed", legal: effect.optional === true ? [...legal, NO_TARGET] : legal, keep: 1 },
          },
          resume: { op: "onPicked", legal, then: effect.then },
          context: asked,
        },
      };
    }

    case "readyUpTo":
    case "readyPicked": {
      let current = state;
      const events: GameEvent[] = [];
      let left = effect.count;
      const { answer, ...asked } = context;
      if (effect.op === "readyPicked") {
        const picked = (answer ?? [])[0];
        // R355.13 — declining one stops the rest: "up to" is a count chosen
        // once, and the player has said they are done.
        if (picked === undefined || picked === NO_TARGET || !effect.legal.includes(picked)) return { state, events: [] };
        const rune = current.runes[picked];
        if (rune !== undefined) {
          // R415 — a rune on the board readies like any other object.
          if (rune.exhausted) {
            current = { ...current, runes: { ...current.runes, [picked]: { ...rune, exhausted: false } } };
            const holder = current.turnOrder.find((seat) => seatOf(current, seat).runes.includes(picked)) ?? context.controller;
            events.push({ type: "objectReadied", playerId: holder, cardId: picked });
          }
        } else {
          const readied = execute(current, { op: "ready", targetIndex: 0 }, { ...asked, targets: [picked] });
          current = readied.state;
          events.push(...readied.events);
        }
        left -= 1;
      }
      if (left <= 0) return { state: current, events };
      // Only what is exhausted: readying a ready object does nothing
      // (R415.1.c), so offering one would only be a way to decline.
      const legal = [
        ...Object.values(current.permanents)
          .filter((p) => {
            const type = current.cards[p.cardId]?.type;
            return (type === "unit" || type === "gear") && p.exhausted;
          })
          .map((p) => p.cardId),
        ...current.turnOrder.flatMap((seat) => seatOf(current, seat).runes.filter((id) => current.runes[id]?.exhausted === true)),
      ];
      if (legal.length === 0) return { state: current, events };
      return {
        state: current,
        events,
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1 } },
          resume: { op: "readyPicked", count: left, legal },
          context: asked,
        },
      };
    }

    case "toDeckTopOrBottom": {
      const targetId = context.targets[effect.targetIndex];
      const permanent = targetId === undefined ? undefined : state.permanents[targetId];
      if (targetId === undefined || permanent === undefined) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // R56 — its owner, who also owns the Main Deck it goes into.
          decision: { player: ownerOf(permanent), prompt: { kind: "chooseOne", legal: ["top", "bottom"] } },
          resume: { op: "placeInDeck", cardId: targetId },
          context,
        },
      };
    }

    case "placeInDeck": {
      const permanent = state.permanents[effect.cardId];
      if (permanent === undefined) return { state, events: [] };
      const owner = ownerOf(permanent);
      const top = (context.answer ?? [])[0] === "top";
      const { [effect.cardId]: _gone, ...permanents } = state.permanents;
      // R186.1 — a token put into a non-board zone ceases to exist.
      const token = state.cards[effect.cardId]?.isToken === true;
      const seat = seatOf(state, owner);
      const mainDeck = token ? seat.mainDeck : top ? [effect.cardId, ...seat.mainDeck] : [...seat.mainDeck, effect.cardId];
      // Not R416's Recycle (that is only ever the bottom), so no
      // `cardRecycled`: a "when you recycle" ability must not see it.
      return {
        state: { ...state, permanents, players: { ...state.players, [owner]: { ...seat, mainDeck } } },
        events: [{ type: "placedInDeck", playerId: owner, cardId: effect.cardId, position: top ? "top" : "bottom" }],
      };
    }

    case "loseControl": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      const modifiers = state.modifiers.filter(
        (m) => !(m.targetId === targetId && m.modification.op === "setController" && m.modification.player === context.controller),
      );
      if (modifiers.length === state.modifiers.length) return { state, events: [] };
      return { state: { ...state, modifiers }, events: [] };
    }

    case "modifyMightByCost": {
      const spellId = context.targets[effect.otherIndex];
      // R711 — off the board a card is read as printed.
      const energy = spellId === undefined ? 0 : (state.cards[spellId]?.cost.energy ?? 0);
      if (energy === 0) return { state, events: [] };
      return execute(state, { op: "modifyMight", amount: energy, duration: effect.duration, targetIndex: effect.targetIndex }, context);
    }

    case "dealMightToEnemiesAt": {
      const unitId = context.targets[effect.targetIndex];
      if (unitId === undefined || state.permanents[unitId] === undefined) return { state, events: [] };
      const amount = mightOf(state, unitId);
      if (amount <= 0) return { state, events: [] };
      return execute(
        state,
        { op: "eachUnitHere", atTargetIndex: effect.atTargetIndex, controller: "enemy", effect: { op: "dealDamage", amount, targetIndex: 0 } },
        context,
      );
    }

    case "onPicked": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked) || state.permanents[picked] === undefined) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      return execute(state, effect.then, { ...clean, targets: [picked] });
    }

    case "discardFromOpponentHand": {
      const opponent = opponentsOf(state, context.controller)[0];
      if (opponent === undefined) return { state, events: [] };
      const hand = seatOf(state, opponent).hand;
      const shown: GameEvent[] = hand.map((cardId) => ({ type: "cardRevealed" as const, playerId: opponent, cardId }));
      if (hand.length === 0) return { state, events: shown };
      return {
        state,
        events: shown,
        pause: {
          // R422.1.a's chooser is the discarding player unless the card says
          // otherwise; this one says "Choose a card from it".
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...hand], keep: 1 } },
          resume: { op: "takeDiscarded", player: opponent, from: [...hand] },
          context,
        },
      };
    }

    case "fateRune": {
      const seat = seatOf(state, context.controller);
      const top = seat.runeDeck[0];
      if (top === undefined) return { state, events: [] };
      const domain = state.cards[top]?.domain;
      // "then recycle it": to the bottom of the rune deck.
      const recycled: GameState = {
        ...state,
        players: { ...state.players, [context.controller]: { ...seat, runeDeck: [...seat.runeDeck.slice(1), top] } },
      };
      const chosen = context.targets[effect.targetIndex];
      const said: Effect[] =
        domain === "fury"
          ? [
              { op: "dealDamage", amount: 2, targetIndex: effect.targetIndex },
              { op: "eachUnitHere", controller: "enemy", effect: { op: "dealDamageUnless", amount: 1, targetIndex: 0, unless: chosen ?? "" } },
            ]
          : domain === "mind"
            ? [{ op: "draw", count: 1 }]
            : domain === "order"
              ? [{ op: "stun", targetIndex: effect.targetIndex }]
              : [];
      // R372 — a deal may stop to ask (`dealAfterReplacement`), and the rest waits.
      const run = runSteps(recycled, said.map((step) => ({ effect: step, context })));
      return { ...run, events: [{ type: "cardRevealed", playerId: context.controller, cardId: top }, ...run.events] };
    }

    case "payXAddEnergy": {
      const most = anyPowerAvailable(state, context.controller);
      if (most === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: { kind: "chooseOne", legal: Array.from({ length: most + 1 }, (_, i) => String(i)) },
          },
          resume: { op: "addXEnergy" },
          context,
        },
      };
    }

    case "addXEnergy": {
      const x = Number((context.answer ?? [])[0] ?? 0);
      if (!Number.isInteger(x) || x <= 0) return { state, events: [] };
      const paid = payAnyPower(state, context.controller, x);
      if (paid === undefined) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      const added = execute(paid.state, { op: "addEnergy", amount: x }, clean);
      return { state: added.state, events: [...paid.events, ...added.events] };
    }

    case "youMay":
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseOne", legal: [effect.name, "Decline"] } },
          resume: { op: "youMayAnswered", name: effect.name, effect: effect.effect },
          context,
        },
      };

    case "youMayAnswered": {
      const { answer, ...clean } = context;
      if ((answer ?? [])[0] !== effect.name) return { state, events: [] };
      return execute(state, effect.effect, clean);
    }

    case "asChosenPlayer": {
      const player = context.targets[effect.playerIndex];
      if (!isSeated(state, player)) return { state, events: [] };
      return execute(state, effect.effect, { ...context, controller: player });
    }

    // R194.1 — winning outright, which a card may simply say (The Grand
    // Plaza). Nothing further happens once there is a winner.
    case "winGame": {
      if (state.winner !== null || !isSeated(state, context.controller)) return { state, events: [] };
      return {
        state: { ...state, winner: context.controller },
        events: [{ type: "gameWon", playerId: context.controller, points: seatOf(state, context.controller).points }],
      };
    }

    // R108.3 — the Champion Zone holds the Chosen Champion; Hallowed Tomb
    // puts it back there from the trash, but only into an empty zone.
    case "returnChosenChampion": {
      const seat = seatOf(state, context.controller);
      const chosen = seat.chosenChampion;
      if (chosen === undefined || seat.champion !== null || !seat.trash.includes(chosen)) {
        return { state, events: [] };
      }
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: { ...seat, trash: seat.trash.filter((id) => id !== chosen), champion: chosen },
          },
        },
        events: [],
      };
    }

    // R416.1.b — a recycled rune goes to the bottom of its owner's rune deck.
    // "One of your runes" is chosen as this resolves, and only asked when
    // there is a choice to make.
    case "recycleRune": {
      const seat = seatOf(state, context.controller);
      // Coalesced Energy — "recycle all your runes": together, to the bottom
      // of the rune deck "in the order of their owner's choosing" (R417.5.a,
      // 2026-10-09). Chosen before any of them moves, one at a time as the
      // next to go under the deck, and asked only while the runes left differ
      // in Domain: one of each Domain is offered, since runes of one Domain
      // channel alike. What is left once they agree follows in board order.
      if (effect.all === true) {
        const gone = [...seat.runes];
        if (gone.length === 0) return { state, events: [] };
        const { answer: nextRune, ...unasked } = context;
        const order = (effect.order ?? []).filter((id) => gone.includes(id));
        const named = effect.order === undefined ? undefined : (nextRune ?? [])[0];
        if (named !== undefined && gone.includes(named) && !order.includes(named)) order.push(named);
        const left = gone.filter((id) => !order.includes(id));
        const firstOfEach = left.filter(
          (id, at) => left.findIndex((other) => state.runes[other]?.domain === state.runes[id]?.domain) === at,
        );
        if (firstOfEach.length > 1) {
          return {
            state,
            events: [],
            pause: {
              decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: firstOfEach, keep: 1 } },
              resume: { op: "recycleRune", all: true, order },
              context: unasked,
            },
          };
        }
        const placed = [...order, ...left];
        const runes = { ...state.runes };
        for (const id of placed) delete runes[id];
        return {
          state: {
            ...state,
            runes,
            players: { ...state.players, [context.controller]: { ...seat, runes: [], runeDeck: [...seat.runeDeck, ...placed] } },
          },
          events: placed.map((cardId) => ({ type: "runeRecycled" as const, playerId: context.controller, cardId })),
        };
      }
      const picked = effect.chosen === true ? (context.answer ?? [])[0] : seat.runes.length === 1 ? seat.runes[0] : undefined;
      if (picked === undefined || !seat.runes.includes(picked)) {
        if (effect.chosen === true || seat.runes.length === 0) return { state, events: [] };
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...seat.runes], keep: 1 } },
            resume: { op: "recycleRune", chosen: true },
            context,
          },
        };
      }
      const { [picked]: _gone, ...runes } = state.runes;
      return {
        state: {
          ...state,
          runes,
          players: {
            ...state.players,
            [context.controller]: {
              ...seat,
              runes: seat.runes.filter((id) => id !== picked),
              runeDeck: [...seat.runeDeck, picked],
            },
          },
        },
        events: [{ type: "runeRecycled", playerId: context.controller, cardId: picked }],
      };
    }

    case "payAnyPower": {
      const paid = payAnyPower(state, context.controller, effect.amount);
      if (paid === undefined) return { state, events: [] };
      return {
        state: paid.state,
        events: [
          ...paid.events,
          {
            type: "costPaid",
            playerId: context.controller,
            cardId: context.sourceId,
            cost: { energy: 0, power: {}, anyPower: effect.amount },
          },
        ],
      };
    }

    // Reckoner's Arena — the units standing at the source battlefield, whose
    // conquer abilities `triggers.ts` fires on this event.
    case "activateConquerHere": {
      const here: Location | undefined =
        state.battlefields[context.sourceId] !== undefined
          ? { kind: "battlefield", id: context.sourceId }
          : (state.permanents[context.sourceId]?.location ?? context.sourceLocation);
      if (here?.kind !== "battlefield") return { state, events: [] };
      const cardIds = Object.values(state.permanents)
        .filter((p) => isUnit(state, p.cardId) && sameLocation(p.location, here))
        .map((p) => p.cardId);
      if (cardIds.length === 0) return { state, events: [] };
      return {
        state,
        events: [{ type: "conquerEffectsActivated", playerId: context.controller, battlefieldId: here.id, cardIds }],
      };
    }

    case "modifyPlayer":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `player-${effect.modification.op}-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: effect.modification,
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };

    case "nextSpellRepeat":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `nextSpellRepeat-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: { layer: "ability", op: "nextSpellRepeat" },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };

    case "moveUnitsToBattlefield": {
      const battlefieldId = context.targets[effect.battlefieldIndex];
      if (battlefieldId === undefined || state.battlefields[battlefieldId] === undefined) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            controllerOf(state, p.cardId) === context.controller &&
            !(p.location.kind === "battlefield" && p.location.id === battlefieldId),
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // "Any number": no Might limit, so the bound is never reached.
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: Number.MAX_SAFE_INTEGER } },
          resume: { op: "moveChosenTo", battlefieldId, legal },
          context,
        },
      };
    }

    case "moveChosenTo": {
      const chosen = (context.answer ?? []).filter((id) => effect.legal.includes(id) && state.permanents[id] !== undefined);
      let current = state;
      const events: GameEvent[] = [];
      const { answer: _used, ...clean } = context;
      for (const unitId of chosen) {
        const moved = execute(
          current,
          { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
          // Gravity Field — one Move of all of them, so one payment (R204.4).
          { ...clean, targets: [unitId, effect.battlefieldId], ...(arrivedAt(events, effect.battlefieldId) ? { tollPaid: true as const } : {}) },
        );
        current = moved.state;
        events.push(...moved.events);
      }
      return { state: current, events };
    }

    case "banishWithEquipment": {
      const deadId = context.sourceId;
      // R186.1 — a token never reached a trash, so there is nothing to banish.
      const owner = state.turnOrder.find((id) => state.players[id]?.trash.includes(deadId));
      if (owner === undefined) return { state, events: [] };
      const seat = seatOf(state, owner);
      const gear = Object.values(state.permanents).find(
        (p) => p.detachedFrom === deadId && p.attachedTo === undefined && state.cards[p.cardId]?.name === effect.gearName,
      );
      const linked = state.banishedWith ?? {};
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [owner]: { ...seat, trash: seat.trash.filter((id) => id !== deadId), banished: [...seat.banished, deadId] },
          },
          ...(gear === undefined
            ? {}
            : { banishedWith: { ...linked, [gear.cardId]: [...(linked[gear.cardId] ?? []), deadId] } }),
        },
        events: [{ type: "banished", playerId: owner, cardId: deadId }],
      };
    }

    case "playAllBanishedWithSource": {
      let current = state;
      const events: GameEvent[] = [];
      // R355.1.a — each unit's optional additional cost is its own choice,
      // all of them asked before the first is played.
      for (const cardId of state.banishedWith?.[context.sourceId] ?? []) {
        if (state.cards[cardId]?.type !== "unit") continue;
        if (!state.turnOrder.some((id) => state.players[id]?.banished.includes(cardId))) continue;
        const ask = askPlayExtra(state, context, effect, cardId);
        if (ask !== undefined) return ask;
      }
      for (const cardId of state.banishedWith?.[context.sourceId] ?? []) {
        if (current.cards[cardId]?.type !== "unit") continue;
        const owner = current.turnOrder.find((id) => current.players[id]?.banished.includes(cardId));
        if (owner === undefined) continue;
        const extra = payChosenExtra(current, context, cardId, "banished");
        current = extra.state;
        events.push(...extra.events);
        const seat = seatOf(current, owner);
        current = {
          ...current,
          players: { ...current.players, [owner]: { ...seat, banished: seat.banished.filter((id) => id !== cardId) } },
        };
        // R419.3 — played as this resolves, "ignoring their costs" (R356.1.b.1),
        // to its controller's base (mechanic-survey.md).
        const entered = enterBoard(current, context.controller, cardId, { kind: "base", player: context.controller }, {
          playedFrom: "banished",
          ...(extra.paid ? { paidAdditionalCost: true } : {}),
        });
        current = entered.state;
        if (owner !== context.controller && current.permanents[cardId] !== undefined) {
          current = { ...current, permanents: { ...current.permanents, [cardId]: { ...current.permanents[cardId]!, owner } } };
        }
        events.push(...entered.events);
      }
      const { [context.sourceId]: _played, ...rest } = current.banishedWith ?? {};
      return { state: { ...current, banishedWith: rest }, events };
    }

    case "payXDamageAt": {
      const battlefieldId = context.targets[effect.battlefieldIndex];
      if (battlefieldId === undefined || state.battlefields[battlefieldId] === undefined) return { state, events: [] };
      const seat = seatOf(state, context.controller);
      const inPool = seat.runePool.buckets.reduce(
        (sum, b) => sum + b.universalPower + Object.values(b.power).reduce((a, n) => a + (n ?? 0), 0),
        0,
      );
      const most = inPool + seat.runes.length;
      if (most === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: { kind: "chooseOne", legal: Array.from({ length: most + 1 }, (_, i) => String(i)) },
          },
          resume: { op: "dealXAt", battlefieldId },
          context,
        },
      };
    }

    case "dealXAt": {
      const x = Number((context.answer ?? [])[0] ?? 0);
      if (!Number.isInteger(x) || x <= 0) return { state, events: [] };
      // Power already in the pool first; then runes recycled for the rest,
      // exhausted ones first (R416: recycling has no ready requirement).
      let current = state;
      const events: GameEvent[] = [];
      let seat = seatOf(current, context.controller);
      let owed = x;
      for (let k = owed; k > 0; k -= 1) {
        const left = spend(seat.runePool, { energy: 0, power: {}, anyPower: k }, { kind: "activateAbility", inShowdown: current.showdown !== null });
        if (left !== undefined) {
          seat = { ...seat, runePool: left };
          owed -= k;
          break;
        }
      }
      const recyclable = [...seat.runes].sort((a, b) => (current.runes[b]?.exhausted ? 1 : 0) - (current.runes[a]?.exhausted ? 1 : 0));
      if (recyclable.length < owed) return { state, events: [] };
      const gone = recyclable.slice(0, owed);
      const runes = { ...current.runes };
      for (const id of gone) delete runes[id];
      seat = { ...seat, runes: seat.runes.filter((id) => !gone.includes(id)), runeDeck: [...seat.runeDeck, ...gone] };
      events.push(...gone.map((cardId) => ({ type: "runeRecycled" as const, playerId: context.controller, cardId })));
      current = { ...current, runes, players: { ...current.players, [context.controller]: seat } };
      const targets = Object.values(current.permanents)
        .filter(
          (p) =>
            p.location.kind === "battlefield" &&
            p.location.id === effect.battlefieldId &&
            isUnit(state, p.cardId) &&
            controllerOf(current, p.cardId) !== context.controller,
        )
        .map((p) => p.cardId);
      const { answer: _used, ...clean } = context;
      // R372 — a deal may stop to ask (`dealAfterReplacement`), and the rest waits.
      const run = runSteps(
        current,
        targets.map((unitId) => ({ effect: { op: "dealDamage", amount: x, targetIndex: 0 }, context: { ...clean, targets: [unitId] } })),
      );
      return { ...run, events: [...events, ...run.events] };
    }

    case "moveSourceWithUnit": {
      const unitId = context.targets[effect.targetIndex];
      const there = unitId === undefined ? undefined : state.permanents[unitId]?.location;
      const me = state.permanents[context.sourceId];
      if (there === undefined || me === undefined || sameLocation(there, me.location)) return { state, events: [] };
      const named = there.kind === "battlefield" ? there.id : context.controller;
      return execute(
        state,
        { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
        { ...context, targets: [context.sourceId, named] },
      );
    }

    case "opponentPlaysFromHand": {
      const battlefieldId = context.targets[effect.battlefieldIndex];
      const opponent = opponentsOf(state, context.controller)[0];
      if (opponent === undefined || battlefieldId === undefined || state.battlefields[battlefieldId] === undefined) {
        return { state, events: [] };
      }
      const hand = seatOf(state, opponent).hand;
      const shown: GameEvent[] = hand.map((cardId) => ({ type: "cardRevealed" as const, playerId: opponent, cardId }));
      const units = hand.filter((id) => state.cards[id]?.type === "unit");
      if (units.length === 0) return { state, events: shown };
      return {
        state,
        events: shown,
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...units, NO_TARGET], keep: 1 } },
          resume: { op: "opponentPlaysChosen", player: opponent, battlefieldId, legal: units },
          context,
        },
      };
    }

    case "opponentPlaysChosen": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked) || !seatOf(state, effect.player).hand.includes(picked)) return { state, events: [] };
      // The opponent is the one playing it, so the choice is theirs (R355.1.a).
      const ask = askPlayExtra(state, context, effect, picked, effect.player);
      if (ask !== undefined) return ask;
      const extra = payChosenExtra(state, context, picked, "hand", effect.player);
      const seat = seatOf(extra.state, effect.player);
      const out = {
        ...extra.state,
        players: { ...extra.state.players, [effect.player]: { ...seat, hand: seat.hand.filter((id) => id !== picked) } },
      };
      const entered = enterBoard(out, effect.player, picked, { kind: "battlefield", id: effect.battlefieldId }, {
        playedFrom: "hand",
        ...(extra.paid ? { paidAdditionalCost: true } : {}),
      });
      const { answer: _used, ...clean } = context;
      const stunned = execute(entered.state, { op: "stun", targetIndex: 0 }, { ...clean, targets: [picked] });
      return { state: stunned.state, events: [...extra.events, ...entered.events, ...stunned.events] };
    }

    case "playFromTrashUpToPaid": {
      const killed = (context.paidWith ?? [])[0];
      const card = killed === undefined ? undefined : state.cards[killed];
      if (card === undefined) return { state, events: [] };
      return execute(state, { op: "playFromTrash", maxEnergy: card.cost.energy, maxPower: powerPips(card.cost), ignore: "all" }, context);
    }

    case "investigateHand": {
      const opponent = opponentsOf(state, context.controller)[0];
      if (opponent === undefined) return { state, events: [] };
      const hand = seatOf(state, opponent).hand;
      const shown: GameEvent[] = hand.map((cardId) => ({ type: "cardRevealed" as const, playerId: opponent, cardId }));
      if (hand.length === 0 || seatOf(state, context.controller).xp < effect.xp) return { state, events: shown };
      return {
        state,
        events: shown,
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...hand, NO_TARGET], keep: 1 } },
          resume: { op: "investigatePick", player: opponent, from: [...hand], xp: effect.xp },
          context,
        },
      };
    }

    case "investigatePick": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.from.includes(picked)) return { state, events: [] };
      const mine = seatOf(state, context.controller);
      if (mine.xp < effect.xp) return { state, events: [] };
      const paid = { ...state, players: { ...state.players, [context.controller]: { ...mine, xp: mine.xp - effect.xp } } };
      const discarded = execute(paid, { op: "takeDiscarded", player: effect.player, from: effect.from }, context);
      const { answer: _used, ...clean } = context;
      const drew = execute(discarded.state, { op: "draw", count: 1 }, { ...clean, controller: effect.player });
      return { state: drew.state, events: [...discarded.events, ...drew.events] };
    }

    case "isolate": {
      const targetId = context.targets[effect.targetIndex];
      const before = targetId === undefined ? undefined : state.permanents[targetId]?.location;
      if (before === undefined || before.kind !== "battlefield") return { state, events: [] };
      const moved = execute(state, { op: "moveUnit", to: "base", targetIndex: effect.targetIndex }, context);
      const enemiesThere = Object.values(moved.state.permanents).filter(
        (p) =>
          p.location.kind === "battlefield" &&
          p.location.id === before.id &&
          isUnit(moved.state, p.cardId) &&
          controllerOf(moved.state, p.cardId) !== context.controller,
      );
      if (enemiesThere.length !== 1) return moved;
      const drew = execute(moved.state, { op: "draw", count: 1 }, context);
      return { state: drew.state, events: [...moved.events, ...drew.events] };
    }

    case "moveSourceIfStronger": {
      const battlefieldId = context.targets[effect.battlefieldIndex];
      const me = state.permanents[context.sourceId];
      const field = battlefieldId === undefined ? undefined : state.battlefields[battlefieldId];
      if (me === undefined || field === undefined || field.controller === null || field.controller === context.controller) {
        return { state, events: [] };
      }
      const enemies = Object.values(state.permanents).filter(
        (p) =>
          p.location.kind === "battlefield" &&
          p.location.id === battlefieldId &&
          isUnit(state, p.cardId) &&
          controllerOf(state, p.cardId) !== context.controller,
      );
      // "An occupied enemy battlefield": an opponent controls it and has units there.
      if (enemies.length === 0) return { state, events: [] };
      const theirs = enemies.reduce((sum, p) => sum + mightOf(state, p.cardId), 0);
      if (mightOf(state, context.sourceId) <= theirs) return { state, events: [] };
      return execute(
        state,
        { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
        { ...context, targets: [context.sourceId, battlefieldId!] },
      );
    }

    case "nameTag": {
      // R763 — any tag on a card or token in Riftbound, the chooser's own first
      // (`tagsToName`): this game's tags alone showed ones only the opponent's
      // hidden cards carry. Ivern, Friend to All names from a printed list instead.
      const tags = effect.among !== undefined ? [...effect.among] : tagsToName(state, context.controller);
      if (tags.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseOne", legal: tags } },
          resume: effect.gain === true ? { op: "setNamedTag", gain: true } : { op: "setNamedTag" },
          context,
        },
      };
    }

    case "setNamedTag": {
      const tag = (context.answer ?? [])[0];
      const me = state.permanents[context.sourceId];
      if (tag === undefined || me === undefined) return { state, events: [] };
      const named = { ...state, permanents: { ...state.permanents, [context.sourceId]: { ...me, namedTag: tag } } };
      if (effect.gain !== true) return { state: named, events: [] };
      // Ivern, Friend to All — "I gain that tag": a trait-layer tag (R477.1)
      // for as long as he stays (R477.3.b's unlimited duration).
      return {
        state: {
          ...named,
          // One per permanent: a card that left and came back chooses afresh
          // (R110's new object), so an older choice is dropped.
          modifiers: [
            ...named.modifiers.filter((m) => m.id !== `namedTag-${context.sourceId}`),
            {
              id: `namedTag-${context.sourceId}`,
              targetId: context.sourceId,
              modification: { layer: "trait", op: "addTag", tag },
              duration: "permanent",
            },
          ],
        },
        events: [],
      };
    }

    case "nameSpell": {
      // Fallen Feline — any spell name in this game; one nothing carries could
      // never be played, so naming it would restrict nothing.
      const names = [
        ...new Set(Object.values(state.cards).filter((card) => card.type === "spell").map((card) => card.name)),
      ].sort();
      if (names.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseOne", legal: names } },
          resume: { op: "setNamedSpell" },
          context,
        },
      };
    }

    case "setNamedSpell": {
      const name = (context.answer ?? [])[0];
      const me = state.permanents[context.sourceId];
      if (name === undefined || me === undefined) return { state, events: [] };
      return { state: { ...state, permanents: { ...state.permanents, [context.sourceId]: { ...me, namedSpell: name } } }, events: [] };
    }

    case "giveSourceControl": {
      // Glowstone — "They gain control of this and recall it": the chosen
      // player takes control (R477.1.a) and R454's recall sends it to *their*
      // base, which is `takeControl` run as that player.
      const chosen = context.targets[effect.targetIndex];
      if (!isSeated(state, chosen) || state.permanents[context.sourceId] === undefined) {
        return { state, events: [] };
      }
      const { answer: _none, ...clean } = context;
      return execute(
        state,
        { op: "takeControl", duration: "permanent", recall: true, targetIndex: 0 },
        { ...clean, controller: chosen, targets: [context.sourceId] },
      );
    }

    case "linkCopy": {
      const { host } = effect;
      const gear = state.permanents[effect.gear];
      if (gear === undefined || gear.attachedTo !== host) return { state, events: [] };
      const chooser = controllerOf(state, effect.gear);
      // "choose another friendly unit" — friendly to the gear's controller,
      // and another than the unit equipped. A choice made as it attaches
      // (R355.17), so it is not a target of whatever did the attaching.
      const legal = legalTargets(state, chooser, { type: "unit", controller: "friendly" }, effect.gear).filter(
        (id) => id !== host && id !== NO_TARGET,
      );
      const { answer, ...asked } = context;
      let of: CardId | undefined;
      if (effect.legal !== undefined) {
        const picked = (answer ?? [])[0];
        if (picked !== undefined && effect.legal.includes(picked) && legal.includes(picked)) of = picked;
      } else if (legal.length === 1) {
        of = legal[0];
      } else if (legal.length > 1) {
        return {
          state,
          events: [],
          pause: {
            decision: { player: chooser, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
            resume: { op: "linkCopy", gear: effect.gear, host, legal },
            context: asked,
          },
        };
      }
      // R419.3.c — no other friendly unit: it attaches and copies nothing.
      if (of === undefined) return { state, events: [] };
      const linked: GameState = {
        ...state,
        // R477.1.b.1.b — what `of` is a copy of now, if it is one.
        permanents: { ...state.permanents, [effect.gear]: { ...gear, linkedCopy: { host, of: copyRootOf(state, of) } } },
      };
      return { state: linked, events: [] };
    }

    case "banishTrashUnitsWithSource": {
      const seat = seatOf(state, context.controller);
      const units = seat.trash.filter((id) => state.cards[id]?.type === "unit");
      const me = state.permanents[context.sourceId];
      if (units.length === 0) return { state, events: [] };
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [context.controller]: { ...seat, trash: seat.trash.filter((id) => !units.includes(id)), banished: [...seat.banished, ...units] },
          },
          permanents:
            me === undefined
              ? state.permanents
              : { ...state.permanents, [context.sourceId]: { ...me, banishedWith: [...(me.banishedWith ?? []), ...units] } },
        },
        events: units.map((cardId) => ({ type: "banished" as const, playerId: context.controller, cardId })),
      };
    }

    case "playBanishedWithSource": {
      const seat = seatOf(state, context.controller);
      const legal = (state.permanents[context.sourceId]?.banishedWith ?? []).filter(
        (id) => seat.banished.includes(id) && state.cards[id]?.type === "unit",
      );
      if (legal.length === 0) return { state, events: [] };
      if (legal.length === 1) return execute(state, { op: "grantBanishmentPlay", legal }, { ...context, answer: legal });
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: { op: "grantBanishmentPlay", legal },
          context,
        },
      };
    }

    case "grantBanishmentPlay": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked)) return { state, events: [] };
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `banishPlay-${state.modifiers.length}-${picked}`,
              targetId: context.controller,
              modification: { layer: "ability", op: "playFromBanishment", cardId: picked, immediate: true },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };
    }

    case "banishWithSource": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      // R186.1 — a banished token ceases to exist: there is no card to keep.
      const token = state.cards[targetId]?.isToken === true;
      const banished = execute(state, { op: "banish", targetIndex: effect.targetIndex }, context);
      const me = banished.state.permanents[context.sourceId];
      // R124 — a source that has left the board is a new object, linked to nothing.
      if (token || me === undefined || banished.state.permanents[targetId] !== undefined) return banished;
      return {
        ...banished,
        state: {
          ...banished.state,
          permanents: {
            ...banished.state.permanents,
            [context.sourceId]: { ...me, banishedWith: [...(me.banishedWith ?? []), targetId] },
          },
        },
      };
    }

    case "playBanishedTarget": {
      const cardId = context.targets[effect.targetIndex];
      // R56 — a banished card lies in its owner's Banishment.
      const owner =
        cardId === undefined ? undefined : state.turnOrder.find((seat) => seatOf(state, seat).banished.includes(cardId));
      const type = cardId === undefined ? undefined : state.cards[cardId]?.type;
      if (cardId === undefined || owner === undefined || (type !== "unit" && type !== "gear")) return { state, events: [] };
      // R355.2 — a unit to its controller's base or a battlefield they
      // control, their choice; a gear where `gearPlayLocations` sends one.
      // R358.3.a — a place a restriction forbids is no choice, and R462.2
      // closes a fight to an outsider's units.
      const places = validPlayLocations(state, context.controller, cardId).filter(
        (place) =>
          !cannotPlay(state, context.controller, cardId, place) &&
          !(place.kind === "battlefield" && type !== "gear" && closedToOutsiders(state, place.id, context.controller)),
      );
      // Nowhere it may be played (R419.3.c): it stays banished. Read before
      // Baron Nashor's replacement: R358.3.a negates a forbidden play, and the
      // pit is only where he would enter (as `banishOpponentRevealedToPlay`).
      if (places.length === 0) return { state, events: [] };
      // Baron Nashor's replacement decides where he enters; base stands in.
      const goesToPit = type === "unit" && entryReplacementsOf(state, cardId).some((r) => r.enterAt === "baronPit");
      const legal: CardId[] = goesToPit
        ? [context.controller]
        : places.map((place) => (place.kind === "base" ? context.controller : place.id));
      const { answer, ...clean } = context;
      const named = effect.places !== undefined ? answer?.[0] : legal.length === 1 ? legal[0] : undefined;
      if (named === undefined) {
        if (effect.places !== undefined) return { state, events: [] };
        return {
          state,
          events: [],
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
            resume: { ...effect, places: legal },
            context: clean,
          },
        };
      }
      if (!legal.includes(named)) return { state, events: [] };
      const place = locationNamedBy(state, named, context.controller);
      if (place === undefined) return { state, events: [] };
      // R355.1.a / R356.1.b.3 — its optional additional cost is still its
      // player's to choose, and to pay, though its cost is ignored.
      const ask = askPlayExtra(state, { ...context, answer: [named] }, { ...effect, places: legal }, cardId);
      if (ask !== undefined) return ask;
      const extra = payChosenExtra(state, context, cardId, "banished");
      const theirs = seatOf(extra.state, owner);
      const entered = enterBoard(
        {
          ...extra.state,
          players: { ...extra.state.players, [owner]: { ...theirs, banished: theirs.banished.filter((id) => id !== cardId) } },
        },
        context.controller,
        cardId,
        place,
        { playedFrom: "banished", ...(extra.paid ? { paidAdditionalCost: true } : {}) },
      );
      const placed = entered.state.permanents[cardId];
      // R56 — it is still its owner's card, and goes to their trash.
      const owned =
        placed === undefined || owner === context.controller
          ? entered.state
          : { ...entered.state, permanents: { ...entered.state.permanents, [cardId]: { ...placed, owner } } };
      return { state: owned, events: [...extra.events, ...entered.events] };
    }

    case "asOpponent": {
      const opponent = opponentsOf(state, context.controller)[0];
      if (opponent === undefined) return { state, events: [] };
      return execute(state, effect.effect, { ...context, controller: opponent });
    }

    case "pickUnitsWithin": {
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            (effect.controller !== "enemy" || controllerOf(state, p.cardId) !== context.controller) &&
            (effect.domain === undefined || (state.cards[p.cardId]?.domains ?? []).includes(effect.domain)) &&
            mightOf(state, p.cardId) <= effect.maxMight,
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: effect.maxMight } },
          resume: { op: "actOnChosenWithin", legal, maxMight: effect.maxMight, then: effect.then },
          context,
        },
      };
    }

    case "actOnChosenWithin": {
      const chosen = (context.answer ?? []).filter((id) => effect.legal.includes(id) && state.permanents[id] !== undefined);
      const total = chosen.reduce((sum, id) => sum + mightOf(state, id), 0);
      if (chosen.length === 0 || total > effect.maxMight) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      return execute(state, { op: "seq", steps: chosen.map((_, i): Effect => ({ op: effect.then, targetIndex: i })) }, { ...clean, targets: chosen });
    }

    case "burnThenPump": {
      const top = seatOf(state, context.controller).mainDeck[0];
      const burned = execute(state, { op: "burn", count: 1 }, context);
      const card = top === undefined ? undefined : burned.state.cards[top];
      if (card?.type !== "unit" || !burned.events.some((e) => e.type === "cardBurned" && e.cardId === top)) return burned;
      const pumped = execute(burned.state, { op: "modifyMight", amount: card.might ?? 0, duration: "thisTurn", targetIndex: effect.targetIndex }, context);
      return { state: pumped.state, events: [...burned.events, ...pumped.events] };
    }

    case "playFromOpponentTrash": {
      const opponent = opponentsOf(state, context.controller)[0];
      if (opponent === undefined) return { state, events: [] };
      const legal = seatOf(state, opponent).trash.filter((id) => state.cards[id]?.type === "unit");
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1 } },
          resume: { op: "playTheirTrashChosen", player: opponent, legal },
          context,
        },
      };
    }

    case "playTheirTrashChosen": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked) || !seatOf(state, effect.player).trash.includes(picked)) return { state, events: [] };
      const ask = askPlayExtra(state, context, effect, picked);
      if (ask !== undefined) return ask;
      const extra = payChosenExtra(state, context, picked, "trash");
      const seat = seatOf(extra.state, effect.player);
      const out = { ...extra.state, players: { ...extra.state.players, [effect.player]: { ...seat, trash: seat.trash.filter((id) => id !== picked) } } };
      const entered = enterBoard(out, context.controller, picked, { kind: "base", player: context.controller }, {
        playedFrom: "trash",
        ...(extra.paid ? { paidAdditionalCost: true } : {}),
      });
      // R56 — still the opponent's card: it goes to their trash when it leaves,
      // and Neeko, Blending In reads their deck's legends (`addChosenLegend`).
      const placed = entered.state.permanents[picked];
      const owned =
        effect.player !== context.controller && placed !== undefined
          ? { ...entered.state, permanents: { ...entered.state.permanents, [picked]: { ...placed, owner: effect.player } } }
          : entered.state;
      return { state: owned, events: [...extra.events, ...entered.events] };
    }

    case "moveToAllyLocation": {
      const unitId = context.targets[effect.targetIndex];
      const named = context.targets[effect.locationIndex];
      if (unitId === undefined || named === undefined || state.permanents[unitId] === undefined) return { state, events: [] };
      const owner = controllerOf(state, unitId);
      const place = locationNamedBy(state, named, owner);
      if (place === undefined) return { state, events: [] };
      const friend = Object.values(state.permanents).some(
        (p) => p.cardId !== unitId && sameLocation(p.location, place) && isUnit(state, p.cardId) && controllerOf(state, p.cardId) === owner,
      );
      if (!friend) return { state, events: [] };
      return execute(state, { op: "moveUnit", targetIndex: effect.targetIndex, to: "chosenLocation", atTargetIndex: effect.locationIndex }, context);
    }

    case "dealDamageUnless": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || targetId === effect.unless) return { state, events: [] };
      return execute(state, { op: "dealDamage", amount: effect.amount, targetIndex: effect.targetIndex }, context);
    }

    case "grantDeathShield": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `deathShield-${state.modifiers.length}-${targetId}`,
              targetId,
              modification: {
                layer: "ability",
                op: "deathShield",
                instead: effect.instead,
                controller: context.controller,
                ...(effect.cost === undefined ? {} : { cost: effect.cost }),
              },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };
    }

    case "payCost": {
      const paid = payNow(state, context.controller, context.sourceId, effect.cost);
      return paid ?? { state, events: [] };
    }

    case "playSourceFromTrash": {
      if (!seatOf(state, context.controller).trash.includes(context.sourceId)) return { state, events: [] };
      const type = state.cards[context.sourceId]?.type;
      if (type !== "unit" && type !== "gear") return { state, events: [] };
      // Where it goes is chosen as it is played (R355.2), as for any trash play.
      return execute(
        state,
        // A gear goes to its controller's base (R149.2), or, with [Deploy], to
        // a battlefield they choose: `validPlayLocations` answers for both.
        { op: "takeTrashPlay", legal: [context.sourceId], ignore: "all" },
        { ...context, answer: [context.sourceId] },
      );
    }

    case "discardThenDealCost": {
      const hand = seatOf(state, context.controller).hand;
      if (hand.length === 0) return { state, events: [] };
      const rest: Effect = { op: "dealDiscardedCost", targetIndex: effect.targetIndex, from: [...hand] };
      if (hand.length === 1) return execute(state, rest, { ...context, answer: [...hand] });
      return {
        state,
        events: [],
        pause: {
          // R422.1.a — the discarding player chooses.
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...hand], keep: 1 } },
          resume: rest,
          context,
        },
      };
    }

    case "dealDiscardedCost": {
      const picked = (context.answer ?? []).find((id) => effect.from.includes(id) && seatOf(state, context.controller).hand.includes(id));
      if (picked === undefined) return { state, events: [] };
      const discarded = execute(state, { op: "takeDiscarded", player: context.controller, from: [picked] }, { ...context, answer: [picked] });
      // "Its Energy cost", read as printed: R711 leaves a card in the trash on
      // printed values, and the reminder text sets the Power cost aside.
      const amount = state.cards[picked]?.cost.energy ?? 0;
      if (amount <= 0) return discarded;
      const { answer: _used, ...clean } = context;
      const hit = execute(discarded.state, { op: "dealDamage", amount, targetIndex: effect.targetIndex }, clean);
      return { ...hit, events: [...discarded.events, ...hit.events] };
    }

    case "damageUnlessDraw": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      const asked = controllerOf(state, targetId);
      const drawOption = `Let them draw ${effect.draw}`;
      return {
        state,
        events: [],
        pause: {
          decision: { player: asked, prompt: { kind: "chooseOne", legal: [drawOption, `Take ${effect.amount} damage`] } },
          resume: { op: "resolveDamageUnlessDraw", targetIndex: effect.targetIndex, amount: effect.amount, draw: effect.draw, drawOption },
          context,
        },
      };
    }

    case "revealOpponentsTopToPlay": {
      const revealed = opponentsOf(state, context.controller).flatMap((opponent) => seatOf(state, opponent).mainDeck.slice(0, 1));
      if (revealed.length === 0) return { state, events: [] };
      const owners = (cardId: CardId): PlayerId =>
        opponentsOf(state, context.controller).find((p) => seatOf(state, p).mainDeck[0] === cardId)!;
      return {
        state,
        events: revealed.map((cardId) => ({ type: "cardRevealed", playerId: owners(cardId), cardId })),
        pause: {
          // "Choose one" — not optional.
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...revealed], keep: 1 } },
          resume: { op: "banishOpponentRevealedToPlay", revealed },
          context,
        },
      };
    }

    case "banishOpponentRevealedToPlay": {
      const ownerOfTop = (cardId: CardId): PlayerId | undefined =>
        opponentsOf(state, context.controller).find((p) => seatOf(state, p).mainDeck[0] === cardId);
      const picked = (context.answer ?? []).find((id) => effect.revealed.includes(id) && ownerOfTop(id) !== undefined);
      let next = state;
      const events: GameEvent[] = [];
      // R416.1 — the rest go to the bottom of their owners' decks.
      for (const cardId of effect.revealed) {
        const owner = ownerOfTop(cardId);
        if (owner === undefined || cardId === picked) continue;
        const seat = seatOf(next, owner);
        next = { ...next, players: { ...next.players, [owner]: { ...seat, mainDeck: [...seat.mainDeck.filter((id) => id !== cardId), cardId] } } };
        events.push({ type: "cardRecycled", playerId: owner, cardId });
      }
      if (picked === undefined) return { state: next, events };
      const owner = ownerOfTop(picked)!;
      const theirs = seatOf(next, owner);
      next = { ...next, players: { ...next.players, [owner]: { ...theirs, mainDeck: theirs.mainDeck.filter((id) => id !== picked) } } };
      events.push({ type: "banished", playerId: owner, cardId: picked });
      const type = next.cards[picked]?.type;
      if (type === "unit" || type === "gear") {
        // R419.3 — played as this resolves, ignoring its cost. R355.2 — a
        // unit to your base or a battlefield you control, as you choose; a
        // gear to your base.
        const base: Location = { kind: "base", player: context.controller };
        const places =
          type === "gear"
            ? gearPlayLocations(next, context.controller, picked)
            : validPlayLocations(next, context.controller, picked).filter(
                (place) =>
                  !cannotPlay(next, context.controller, picked, place) &&
                  !(place.kind === "battlefield" && closedToOutsiders(next, place.id, context.controller)),
              );
        const goesToPit = type === "unit" && entryReplacementsOf(next, picked).some((r) => r.enterAt === "baronPit");
        const mine = seatOf(next, context.controller);
        // Nowhere it may be played (R358.3.a): it stays banished.
        const waiting: GameState = {
          ...next,
          players: { ...next.players, [context.controller]: { ...mine, banished: [...mine.banished, picked] } },
        };
        if (places.length === 0) return { state: waiting, events };
        // Baron Nashor's replacement decides where he enters; base stands in.
        const legal: CardId[] = goesToPit
          ? [context.controller]
          : places.map((place) => (place.kind === "base" ? context.controller : place.id));
        if (legal.length === 1) {
          const played = execute(waiting, { op: "placeBanishedPlay", cardId: picked, legal, owner }, { ...context, answer: legal });
          return { ...played, events: [...events, ...played.events] };
        }
        const { answer: _picked, ...asked } = context;
        return {
          state: waiting,
          events,
          pause: {
            decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
            resume: { op: "placeBanishedPlay", cardId: picked, legal, owner },
            context: asked,
          },
        };
      }
      // A spell waits in your banishment with a free play at any timing.
      const mine = seatOf(next, context.controller);
      next = {
        ...next,
        players: { ...next.players, [context.controller]: { ...mine, banished: [...mine.banished, picked] } },
        // R359.3.d — once played it leaves the chain for its owner's trash.
        spellOwners: { ...(next.spellOwners ?? {}), [picked]: owner },
        modifiers: [
          ...next.modifiers,
          {
            id: `blindFury-${next.modifiers.length}-${picked}`,
            targetId: context.controller,
            modification: { layer: "ability", op: "playFromBanishment", cardId: picked, immediate: true, anyTiming: true, ignoreCost: true },
            duration: "thisTurn",
          },
        ],
      };
      return { state: next, events };
    }

    case "placeBanishedPlay": {
      const named = context.answer?.[0];
      if (named === undefined || !effect.legal.includes(named) || !seatOf(state, context.controller).banished.includes(effect.cardId)) {
        return { state, events: [] };
      }
      const place = locationNamedBy(state, named, context.controller);
      if (place === undefined) return { state, events: [] };
      const ask = askPlayExtra(state, context, effect, effect.cardId);
      if (ask !== undefined) return ask;
      const extra = payChosenExtra(state, context, effect.cardId, "banished");
      const mine = seatOf(extra.state, context.controller);
      const entered = enterBoard(
        { ...extra.state, players: { ...extra.state.players, [context.controller]: { ...mine, banished: mine.banished.filter((id) => id !== effect.cardId) } } },
        context.controller,
        effect.cardId,
        place,
        { playedFrom: "banished", ...(extra.paid ? { paidAdditionalCost: true } : {}) },
      );
      const placed = entered.state.permanents[effect.cardId];
      // R56 — it is still its owner's card, and goes to their trash.
      const owned =
        placed === undefined
          ? entered.state
          : { ...entered.state, permanents: { ...entered.state.permanents, [effect.cardId]: { ...placed, owner: effect.owner } } };
      return { state: owned, events: [...extra.events, ...entered.events] };
    }

    case "resolveDamageUnlessDraw": {
      const { answer, ...clean } = context;
      // "…has you draw 2": the spell's controller draws.
      if ((answer ?? [])[0] === effect.drawOption) return drawCards(state, context.controller, effect.draw);
      return execute(state, { op: "dealDamage", amount: effect.amount, targetIndex: effect.targetIndex }, clean);
    }

    // Firelights' Hideout — a grant held by the player until their next unit
    // is played this turn (consumed in `enterBoard` and `createToken`).
    case "nextUnitKeyword":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `nextUnitKeyword-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: { layer: "ability", op: "nextUnitKeyword", keyword: effect.keyword },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };

    case "nextUnitPlayedBonus":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `nextUnit-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: {
                layer: "ability",
                op: "nextUnitPlayedBonus",
                ...(effect.readyOnly === true ? { readyOnly: true as const } : {}),
              },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };

    case "nextSpellBonusDamage":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `nextSpellBonus-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: { layer: "ability", op: "nextSpellBonusDamage", amount: effect.amount },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };

    // Confront — "Units you play this turn enter ready." Read by `enterBoard`.
    case "unitsEnterReadyThisTurn":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `enterReady-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: { layer: "ability", op: "unitsEnterReady" },
              duration: "thisTurn",
            },
          ],
        },
        events: [],
      };

    // Dazzling Aurora — R425's reveal (2026-10-09), one card at a time from
    // the top until a unit shows. The rest are recycled (R417.1.a) in the
    // order revealed. Origins errata (2025-10-28): "until you reveal a unit
    // **and banish it**. Play it": the unit goes to Banishment (R428) and is
    // played from there (R420.3), ignoring its cost (R356.1.b.1), to a place
    // its controller chooses as R355.2 allows. With nowhere to play it, it
    // stays banished. It used to be played straight out of the Main Deck.
    case "revealUntilUnitPlay": {
      const c = context.controller;
      const seat = seatOf(state, c);
      const at = seat.mainDeck.findIndex((id) => state.cards[id]?.type === "unit");
      const revealed = at === -1 ? [...seat.mainDeck] : seat.mainDeck.slice(0, at + 1);
      if (revealed.length === 0) return { state, events: [] };
      const unitId = at === -1 ? undefined : seat.mainDeck[at];
      const rest = revealed.filter((id) => id !== unitId);
      const recycled: GameState = {
        ...state,
        players: {
          ...state.players,
          [c]: {
            ...seat,
            mainDeck: [...seat.mainDeck.filter((id) => !rest.includes(id) && id !== unitId), ...rest],
            ...(unitId === undefined ? {} : { banished: [...seat.banished, unitId] }),
          },
        },
      };
      const events: GameEvent[] = [
        ...revealed.map((cardId) => ({ type: "cardRevealed" as const, playerId: c, cardId })),
        ...(unitId === undefined ? [] : [{ type: "banished" as const, playerId: c, cardId: unitId }]),
        ...rest.map((cardId) => ({ type: "cardRecycled" as const, playerId: c, cardId })),
      ];
      if (unitId === undefined) return { state: recycled, events };
      const base: Location = { kind: "base", player: c };
      const places = validPlayLocations(recycled, c, unitId).filter(
        (place) =>
          !cannotPlay(recycled, c, unitId, place) &&
          !(place.kind === "battlefield" && closedToOutsiders(recycled, place.id, c)),
      );
      const goesToPit = entryReplacementsOf(recycled, unitId).some((r) => r.enterAt === "baronPit");
      if (places.length === 0) return { state: recycled, events };
      if (places.length === 1 || goesToPit) {
        // Through `placeBanishedPlay`, which asks about an optional additional
        // cost before it plays (R355.1.a).
        const only = goesToPit ? base : places[0]!;
        const named = only.kind === "base" ? c : only.id;
        const { answer: _none, ...asked } = context;
        const played = execute(recycled, { op: "placeBanishedPlay", cardId: unitId, legal: [named], owner: c }, { ...asked, answer: [named] });
        return { ...played, events: [...events, ...played.events] };
      }
      const legal = places.map((place) => (place.kind === "base" ? c : place.id));
      return {
        state: recycled,
        events,
        pause: {
          decision: { player: c, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: { op: "placeBanishedPlay", cardId: unitId, legal, owner: c },
          context,
        },
      };
    }

    // Overt Operation — "for each friendly unit, you may spend its buff to
    // ready it": any number of the buffed ones, chosen as it resolves. The
    // Might ceiling of the shared any-number prompt is not part of the card.
    case "spendBuffsToReady": {
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            p.buffed === true &&
            controllerOf(state, p.cardId) === context.controller,
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: 999 } },
          resume: { op: "readyChosenSpendingBuffs", legal },
          context,
        },
      };
    }

    case "readyChosenSpendingBuffs": {
      const chosen = (context.answer ?? []).filter(
        (id) => effect.legal.includes(id) && state.permanents[id]?.buffed === true,
      );
      const { answer: _used, ...clean } = context;
      let current = state;
      const events: GameEvent[] = [];
      for (const unitId of chosen) {
        const spent = execute(current, { op: "removeBuff", targetIndex: 0 }, { ...clean, targets: [unitId] });
        const readied = execute(spent.state, { op: "ready", targetIndex: 0 }, { ...clean, targets: [unitId] });
        current = readied.state;
        events.push(...spent.events, ...readied.events);
      }
      return { state: current, events };
    }

    case "modifyMightPerTags": {
      const amount = tagsAmongUnits(state, context.controller, effect.tags);
      if (amount === 0) return { state, events: [] };
      return execute(state, { op: "modifyMight", targetIndex: effect.targetIndex, amount, duration: effect.duration }, context);
    }

    case "pullEnemyHere": {
      // Vendetta FAQ (2026-08-14), R359.3.f.3 — Iascylla's "this battlefield" is
      // the one she held, read off the trigger's condition, wherever she is now.
      const here = context.eventLocation ?? state.permanents[context.sourceId]?.location;
      if (here?.kind !== "battlefield") return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            controllerOf(state, p.cardId) !== context.controller &&
            !sameLocation(p.location, here),
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1 } },
          resume: { op: "moveChosenHere", battlefieldId: here.id, legal },
          context,
        },
      };
    }

    case "moveChosenHere": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked)) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      return execute(
        state,
        { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
        { ...clean, targets: [picked, effect.battlefieldId] },
      );
    }

    case "moveSourceToUnit": {
      const unitId = context.targets[effect.targetIndex];
      const there = unitId === undefined ? undefined : state.permanents[unitId]?.location;
      if (there?.kind !== "battlefield" || state.permanents[context.sourceId] === undefined) return { state, events: [] };
      return execute(
        state,
        { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
        { ...context, targets: [context.sourceId, there.id] },
      );
    }

    case "moveUnitsWithin": {
      const to = context.targets[effect.locationIndex];
      if (to === undefined) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            controllerOf(state, p.cardId) !== context.controller &&
            mightOf(state, p.cardId) <= effect.maxMight,
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: effect.maxMight } },
          resume: { op: "moveChosenWithin", legal, maxMight: effect.maxMight, to },
          context,
        },
      };
    }

    case "moveChosenWithin": {
      const chosen = (context.answer ?? []).filter((id) => effect.legal.includes(id) && state.permanents[id] !== undefined);
      if (chosen.length === 0) return { state, events: [] };
      // "with the same controller": the first chosen unit's side decides.
      const side = controllerOf(state, chosen[0]!);
      const moving = chosen.filter((id) => controllerOf(state, id) === side);
      if (moving.reduce((sum, id) => sum + mightOf(state, id), 0) > effect.maxMight) return { state, events: [] };
      let current = state;
      const events: GameEvent[] = [];
      const { answer: _used, ...clean } = context;
      for (const unitId of moving) {
        const moved = execute(
          current,
          { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
          // Gravity Field — "to a single location": one Move, one payment (R204.4).
          { ...clean, targets: [unitId, effect.to], ...(arrivedAt(events, effect.to) ? { tollPaid: true as const } : {}) },
        );
        current = moved.state;
        events.push(...moved.events);
      }
      return { state: current, events };
    }

    case "replaceWithBrush": {
      const where = context.eventLocation;
      if (where?.kind !== "battlefield") return { state, events: [] };
      const battlefield = state.battlefields[where.id];
      const card = state.cards[where.id];
      // Replacing a Brush with a Brush would forget what it replaced.
      if (battlefield === undefined || card === undefined || card.name === "Brush") return { state, events: [] };
      return {
        state: {
          ...state,
          cards: { ...state.cards, [where.id]: brushCard(where.id) },
          battlefields: { ...state.battlefields, [where.id]: { ...battlefield, replaced: card } },
        },
        events: [{ type: "battlefieldReplaced", battlefieldId: where.id }],
      };
    }

    case "restoreBattlefield": {
      const battlefield = state.battlefields[context.sourceId];
      if (battlefield?.replaced === undefined) return { state, events: [] };
      const { replaced, ...rest } = battlefield;
      return {
        state: {
          ...state,
          cards: { ...state.cards, [context.sourceId]: replaced },
          battlefields: { ...state.battlefields, [context.sourceId]: rest },
        },
        events: [{ type: "battlefieldReplaced", battlefieldId: context.sourceId }],
      };
    }

    case "banishSpellWithSource": {
      const spellId = context.targets[effect.targetIndex];
      if (spellId === undefined) return { state, events: [] };
      return banishSpellWith(state, spellId, context.sourceId, context.controller);
    }

    case "killUnitsWithin": {
      const battlefieldId = context.targets[effect.battlefieldIndex];
      if (battlefieldId === undefined || state.battlefields[battlefieldId] === undefined) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            p.location.kind === "battlefield" &&
            p.location.id === battlefieldId &&
            isUnit(state, p.cardId) &&
            mightOf(state, p.cardId) <= effect.maxMight,
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: effect.maxMight } },
          resume: { op: "killChosenWithin", legal, maxMight: effect.maxMight },
          context,
        },
      };
    }

    case "killChosenWithin": {
      const chosen = (context.answer ?? []).filter((id) => effect.legal.includes(id) && state.permanents[id] !== undefined);
      const total = chosen.reduce((sum, id) => sum + mightOf(state, id), 0);
      // R359.3.e — checked again on resolution: Might may have moved since.
      if (chosen.length === 0 || total > effect.maxMight) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      return execute(state, { op: "seq", steps: chosen.map((_, i): Effect => ({ op: "kill", targetIndex: i })) }, { ...clean, targets: chosen });
    }

    case "takeControlOfSpell": {
      const spellId = context.targets[effect.targetIndex];
      const index = state.chain.findIndex((item) => item.kind === "spell" && item.cardId === spellId);
      if (spellId === undefined || index === -1) return { state, events: [] };
      const item = state.chain[index]!;
      const chain = state.chain.map((each, i) => (i === index ? { ...each, controller: context.controller } : each));
      const taken: GameState = { ...state, chain };
      const events: GameEvent[] = [{ type: "controlTaken", playerId: context.controller, cardId: spellId, duration: "permanent" }];
      // "You may make new choices": the spell's first choice, against the new
      // controller's view of the board (R355.5). Keeping the old one is the
      // `NO_TARGET` answer.
      const ability = (state.cards[spellId]?.abilities ?? []).find((a) => a.kind === "activated");
      const filter = ability?.kind === "activated" ? ability.targeting?.filters[0] : undefined;
      if (filter === undefined || item.targets.length === 0) return { state: taken, events };
      const legal = legalTargets(taken, context.controller, filter, spellId).filter((id) => id !== NO_TARGET && id !== item.targets[0]);
      if (legal.length === 0) return { state: taken, events };
      return {
        state: taken,
        events,
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1 } },
          resume: { op: "retargetSpell", spellId, legal },
          context,
        },
      };
    }

    case "retargetSpell": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked)) return { state, events: [] };
      return {
        state: {
          ...state,
          chain: state.chain.map((item) =>
            item.kind === "spell" && item.cardId === effect.spellId
              ? { ...item, targets: [picked, ...item.targets.slice(1)] }
              : item,
          ),
        },
        events: [],
      };
    }

    case "eachUnitHere": {
      // Firestorm — "at a battlefield": the chosen one, not the source's place.
      const chosenField = effect.atTargetIndex === undefined ? undefined : context.targets[effect.atTargetIndex];
      if (effect.atTargetIndex !== undefined && (chosenField === undefined || state.battlefields[chosenField] === undefined)) {
        return { state, events: [] };
      }
      const here: Location | undefined =
        chosenField !== undefined
          ? { kind: "battlefield", id: chosenField }
          : (state.permanents[context.sourceId]?.location ?? context.sourceLocation);
      if (here === undefined && effect.anywhere !== true && effect.atBattlefields !== true && effect.inBases !== true) {
        return { state, events: [] };
      }
      const units = Object.values(state.permanents)
        .filter(
          (p) =>
            (effect.anywhere === true ||
              (effect.atBattlefields === true
                ? p.location.kind === "battlefield"
                : effect.inBases === true
                  ? p.location.kind === "base"
                  : sameLocation(p.location, here!))) &&
            (effect.gearOnly === true
              ? cardIsType(state.cards[p.cardId], "gear")
              : isUnit(state, p.cardId) || (effect.includeGear === true && cardIsType(state.cards[p.cardId], "gear"))),
        )
        .filter((p) =>
          effect.controller === undefined
            ? true
            : effect.controller === "friendly"
              ? controllerOf(state, p.cardId) === context.controller
              : controllerOf(state, p.cardId) !== context.controller,
        )
        // Cannon Barrage — wearing an Attacker or Defender designation (R323.2).
        .filter((p) => effect.inCombat !== true || p.designation !== undefined)
        // Warwick, Hunter — marked damage, as it stands now (R142).
        .filter((p) => effect.damaged !== true || p.damage > 0)
        // Chakram Dancer — "other": never the source itself.
        .filter((p) => effect.excludeSource !== true || p.cardId !== context.sourceId)
        // Crescent Strike — "each other enemy unit there": not the one already chosen.
        .filter((p) => effect.exceptTargetIndex === undefined || p.cardId !== context.targets[effect.exceptTargetIndex])
        .map((p) => p.cardId);
      const { answer: _none, ...clean } = context;
      // Mordekaiser, Twice Slain — "kill all damaged enemy units here" (Warwick,
      // Hunter) is one kill of them all (R370.1.a.2); with his controller to
      // ask, it is made as one and asks first (`killBatch`).
      const inner = effect.effect;
      if (
        inner.op === "kill" &&
        inner.targetIndex === 0 &&
        inner.controllerDraws === undefined &&
        inner.controllerThen === undefined &&
        inner.replacementAsked !== true &&
        deathQuestion(state, units, {}) !== undefined
      ) {
        return execute(state, { op: "killBatch", ids: units, markSpellKills: true }, clean);
      }
      // R372 — a step may stop to ask (`dealAfterReplacement`), and the rest waits.
      const run = runSteps(state, units.map((unitId) => ({ effect: effect.effect, context: { ...clean, targets: [unitId] } })));
      // One instruction over all of them: units it exhausts are exhausted at
      // the same time (Seraphine, Inspiring), so they are one `exhausted`.
      return { ...run, events: exhaustedTogether(run.events) };
    }

    case "recycleFromTrash": {
      const trash = seatOf(state, context.controller).trash;
      if (effect.count <= 0 || trash.length === 0) return { state, events: [] };
      // R416 — as many as there are, up to the count; nothing to ask when
      // every card is going. Otherwise one pick at a time, like the returns.
      if (trash.length <= effect.count) return recycleOutOfTrash(state, context.controller, trash);
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...trash], keep: 1 } },
          resume: { op: "takeTrashRecycled", count: effect.count },
          context,
        },
      };
    }

    case "takeTrashRecycled": {
      const trash = seatOf(state, context.controller).trash;
      const chosen = (context.answer ?? []).filter((id) => trash.includes(id));
      const moved = recycleOutOfTrash(state, context.controller, chosen);
      // The rest of the count, asked afresh: the answer belonged to this pick.
      const { answer: _used, ...clean } = context;
      const next = execute(moved.state, { op: "recycleFromTrash", count: effect.count - Math.max(1, chosen.length) }, clean);
      return { ...next, events: [...moved.events, ...next.events] };
    }

    case "raiseMightTo": {
      const targetId = context.targets[effect.targetIndex];
      const otherId = context.targets[effect.otherIndex];
      if (targetId === undefined || otherId === undefined || targetId === otherId) return { state, events: [] };
      if (state.permanents[targetId] === undefined || state.permanents[otherId] === undefined) return { state, events: [] };
      // "Increase … to": only ever upward, by the gap as it stands now
      // (R477.3.b snapshots it), so a weaker other unit changes nothing.
      const gap = mightOf(state, otherId) - mightOf(state, targetId);
      if (gap <= 0) return { state, events: [] };
      return execute(state, { op: "modifyMight", amount: gap, duration: effect.duration, targetIndex: effect.targetIndex }, context);
    }

    case "takeExtraTurn":
      // R736/R738 — inserted directly after the current turn, so ahead of any
      // Additional Turn queued earlier (R738's second example).
      return { state: { ...state, extraTurns: [context.controller, ...(state.extraTurns ?? [])] }, events: [] };

    case "promiseLook": {
      const player = context.targets[context.targets.length - 1];
      if (!isSeated(state, player)) return { state, events: [] };
      const seen = seatOf(state, player).mainDeck.slice(0, effect.count);
      if (seen.length === 0) return { state, events: [] };
      // Looked at, not revealed (R424.2.b): only that player is asked. The
      // card will be played for its Power cost, so R444.2.c lets its player
      // add the resources for it while choosing.
      return {
        state,
        events: [],
        pause: {
          decision: { player, prompt: { kind: "chooseFromRevealed", legal: seen, keep: 1, mayFund: true } },
          resume: { op: "promiseChosen", player, seen },
          context,
        },
      };
    }

    case "promiseChosen": {
      const seat = seatOf(state, effect.player);
      const picked = (context.answer ?? []).find((id) => effect.seen.includes(id) && seat.mainDeck.includes(id));
      const rest = effect.seen.filter((id) => id !== picked && seat.mainDeck.includes(id));
      // R416.1 — the rest to the bottom, in the order they were seen.
      const mainDeck = [...seat.mainDeck.filter((id) => id !== picked && !rest.includes(id)), ...rest];
      const events: GameEvent[] = [];
      if (picked !== undefined) events.push({ type: "banished", playerId: effect.player, cardId: picked });
      events.push(...rest.map((cardId) => ({ type: "cardRecycled" as const, playerId: effect.player, cardId })));
      const noted = state.banishedWith?.[context.sourceId] ?? [];
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [effect.player]: { ...seat, mainDeck, banished: picked === undefined ? seat.banished : [...seat.banished, picked] },
          },
          ...(picked === undefined ? {} : { banishedWith: { ...(state.banishedWith ?? {}), [context.sourceId]: [...noted, picked] } }),
        },
        events,
      };
    }

    case "promisePlay": {
      const player = context.targets[context.targets.length - 1];
      if (!isSeated(state, player)) return { state, events: [] };
      const noted = state.banishedWith?.[context.sourceId] ?? [];
      const seat = seatOf(state, player);
      const cardId = noted.find((id) => seat.banished.includes(id));
      if (cardId === undefined) return { state, events: [] };
      const remaining = noted.filter((id) => id !== cardId);
      const { [context.sourceId]: _done, ...otherNotes } = state.banishedWith ?? {};
      const unnoted: GameState = {
        ...state,
        banishedWith: remaining.length > 0 ? { ...otherNotes, [context.sourceId]: remaining } : otherNotes,
      };
      const card = state.cards[cardId];
      if (card?.type === "spell") {
        return execute(unnoted, { op: "promiseCast", player, cardId, chosen: [] }, context);
      }
      if (card?.type !== "unit" && card?.type !== "gear") return { state: unnoted, events: [] };
      // R355.2 — a unit's player chooses where it goes: their base or a
      // battlefield they control. A gear goes to its player's base.
      const places: CardId[] =
        card.type === "unit" ? [player, ...controlledPlaysFor(unnoted, player, cardId).map((place) => (place.kind === "battlefield" ? place.id : player))] : [player];
      if (places.length === 1) return execute(unnoted, { op: "promisePlace", player, cardId, legal: places }, { ...context, answer: places });
      const { answer: _none, ...clean } = context;
      return {
        state: unnoted,
        events: [],
        pause: {
          decision: { player, prompt: { kind: "chooseFromRevealed", legal: places, keep: 1, mayFund: true } },
          resume: { op: "promisePlace", player, cardId, legal: places },
          context: clean,
        },
      };
    }

    case "promisePlace": {
      const seat = seatOf(state, effect.player);
      const named = context.answer?.[0];
      if (named === undefined || !effect.legal.includes(named) || !seat.banished.includes(effect.cardId)) return { state, events: [] };
      const place = locationNamedBy(state, named, effect.player);
      if (place === undefined) return { state, events: [] };
      {
        const ask = askPlayExtra(state, context, effect, effect.cardId, effect.player);
        if (ask !== undefined) return ask;
      }
      // R356.1.b.2 — Energy ignored, Power still paid. Through the trash-play
      // path, which prices it and enters the board; staged there first.
      const staged: GameState = {
        ...state,
        players: {
          ...state.players,
          [effect.player]: { ...seat, banished: seat.banished.filter((id) => id !== effect.cardId), trash: [...seat.trash, effect.cardId] },
        },
      };
      const outcome = playOutOfTrash(staged, effect.player, effect.cardId, place, "energy", "trash", undefined, extraChosen(context, effect.cardId));
      // Unpaid, it is not played and stays banished (mechanic-survey.md).
      if (outcome.events.some((e) => e.type === "abilityDeclined")) return { state, events: outcome.events };
      return outcome;
    }

    case "promiseCast": {
      const seat = seatOf(state, effect.player);
      if (!seat.banished.includes(effect.cardId)) return { state, events: [] };
      const ability = (state.cards[effect.cardId]?.abilities ?? []).find(
        (each): each is ActivatedAbility => each.kind === "activated",
      );
      if (ability === undefined) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      // R820.2 — "Choose one": the mode is the first of the choices made as
      // the card is played, by the player playing it.
      const modeCount = ability.modes?.length ?? 0;
      if (modeCount > 1 && effect.mode === undefined) {
        const labels = Array.from({ length: modeCount }, (_, index) => `Mode ${index + 1}`);
        const picked = labels.indexOf(context.answer?.[0] ?? "");
        if (picked !== -1) return execute(state, { ...effect, mode: picked }, clean);
        return {
          state,
          events: [],
          pause: {
            decision: { player: effect.player, prompt: { kind: "chooseOne", legal: labels } },
            resume: effect,
            context: clean,
          },
        };
      }
      const modeIndex = effect.mode ?? 0;
      const mode = modeOf(ability, modeIndex);
      const filters = mode.targeting?.filters ?? [];
      // The answer that named the mode is not a target.
      const chosen = [...effect.chosen, ...(context.answer ?? [])];
      const declined: EffectOutcome = {
        state,
        events: [{ type: "abilityDeclined", playerId: effect.player, cardId: effect.cardId }],
      };
      // R355.5 — its choices, one filter at a time, made by the player playing it.
      const filter = filters[chosen.length];
      if (filter !== undefined) {
        const legal = legalTargets(state, effect.player, filter, effect.cardId, undefined, undefined, undefined, chosen);
        // R355.8 — with no valid choice for what it asks, it can't be played.
        if (legal.length === 0) return declined;
        if (legal.length === 1) return execute(state, { ...effect, chosen: [...chosen, legal[0]!] }, clean);
        return {
          state,
          events: [],
          pause: {
            // R444.2.c — the Power cost is paid next, so it may be funded here.
            decision: { player: effect.player, prompt: { kind: "chooseFromRevealed", legal, keep: 1, mayFund: true } },
            resume: { ...effect, chosen },
            context: clean,
          },
        };
      }
      // R356.1.b.2 — "ignoring Energy costs. (They must still pay Power
      // costs.)" R809.1.d — Deflect prices the targets, so they are part of it.
      const cost = totalCostOf(state, effect.player, effect.cardId, {
        waiveEnergy: true,
        playedFrom: "banished",
        targets: chosen.filter((id, index) => id !== NO_TARGET && filters[index]?.type !== "spellOnChain"),
      });
      const pool = spend(seat.runePool, cost, { kind: "playCard", cardType: "spell", inShowdown: state.showdown !== null });
      // Unpaid, it is not played and stays banished (mechanic-survey.md).
      if (pool === undefined) return declined;
      // R354 — played: out of banishment and onto the chain, where it waits its
      // turn to resolve like any spell. R738's second example: the player who
      // plays later has their Time Warp resolve first. R337.4 — the newest
      // item's controller receives priority once this resolution is done.
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [effect.player]: { ...seat, runePool: pool, banished: seat.banished.filter((id) => id !== effect.cardId) },
          },
          chain: [
            ...state.chain,
            {
              kind: "spell" as const,
              cardId: effect.cardId,
              controller: effect.player,
              targets: chosen,
              ...(modeCount > 0 ? { modes: [modeIndex] } : {}),
              // Time Warp — "Banish this" (R829.1.b.1's shape, as `playSpell` sets it).
              ...(ability.banishThis === true ? { banishOnLeave: true as const } : {}),
              playedFrom: "banished" as const,
              spentEnergy: cost.energy,
            },
          ],
          priority: effect.player,
          priorityPasses: 0,
          playedThisTurn: { ...state.playedThisTurn, [effect.player]: [...playedBy(state, effect.player), effect.cardId] },
        },
        events: [
          { type: "costPaid", playerId: effect.player, cardId: effect.cardId, cost },
          { type: "spellPlayed", playerId: effect.player, cardId: effect.cardId, from: "banished", spentEnergy: cost.energy },
        ],
      };
    }

    case "readySelf": {
      // Any legend, one Neeko added included (R107.4.d.1).
      if (legendSeat(state, context.sourceId) !== undefined) {
        if (!legendExhausted(state, context.sourceId)) return { state, events: [] };
        return {
          state: withLegendStatus(state, context.sourceId, { exhausted: false }),
          events: [{ type: "objectReadied", playerId: context.controller, cardId: context.sourceId }],
        };
      }
      return execute(state, { op: "ready", targetIndex: 0 }, { ...context, targets: [context.sourceId] });
    }

    case "payLegendCost": {
      const seat = seatOf(state, context.controller);
      const remaining = spend(seat.runePool, effect.cost, {
        kind: "activateAbility",
        sourceType: "legend",
        inShowdown: state.showdown !== null,
      });
      if (remaining === undefined) return { state, events: [] };
      return {
        // The legend whose replacement this is exhausts, which an added one
        // (R107.4.d.1) keeps on itself.
        state: withLegendStatus(
          { ...state, players: { ...state.players, [context.controller]: { ...seat, runePool: remaining } } },
          context.sourceId,
          { exhausted: true },
        ),
        events: [
          { type: "costPaid", playerId: context.controller, cardId: context.sourceId, cost: effect.cost },
          { type: "objectExhausted", playerId: context.controller, cardId: context.sourceId },
        ],
      };
    }

    case "killToGiveMight": {
      const killId = context.targets[effect.killIndex];
      if (killId === undefined || state.permanents[killId] === undefined) return { state, events: [] };
      const might = mightOf(state, killId);
      // Mordekaiser, Twice Slain — his controller is asked here rather than by
      // the `kill` below, whose pause would leave the +[M] behind.
      if (effect.replacementAsked !== true) {
        const asked = deathQuestion(state, [killId], {});
        if (asked !== undefined) {
          return { state, events: [], pause: { decision: asked.decision, resume: { ...effect, replacementAsked: true }, context } };
        }
      }
      const killed = execute(
        state,
        { op: "kill", targetIndex: effect.killIndex, ...(effect.replacementAsked === true ? { replacementAsked: true as const } : {}) },
        context,
      );
      // R359.3.e.14.b: not killed (its death was replaced), so nothing is given.
      if (killed.state.permanents[killId] !== undefined) return killed;
      const { answer: _killAnswer, ...afterKill } = context;
      const given = execute(
        killed.state,
        { op: "modifyMight", amount: might, duration: effect.duration, targetIndex: effect.targetIndex },
        effect.replacementAsked === true ? afterKill : context,
      );
      return { ...given, events: [...killed.events, ...given.events] };
    }

    case "removeBuff": {
      const targetId = context.targets[effect.targetIndex];
      const permanent = targetId === undefined ? undefined : state.permanents[targetId];
      if (targetId === undefined || permanent === undefined || permanent.buffed !== true) return { state, events: [] };
      let next: PermanentState;
      if ((permanent.extraBuffs ?? 0) > 0) {
        next = { ...permanent, extraBuffs: permanent.extraBuffs! - 1 };
      } else {
        const { buffed: _spent, ...rest } = permanent;
        next = rest;
      }
      // Fae Dragon — "When you spend a buff": The Boss's "spend its buff" is one.
      return {
        state: { ...state, permanents: { ...state.permanents, [targetId]: next } },
        events: [{ type: "buffSpent", playerId: context.controller, cardId: targetId }],
      };
    }

    case "attachGear": {
      const gearId = context.targets[effect.gearIndex];
      const unitId = context.targets[effect.unitIndex];
      if (gearId === undefined || unitId === undefined) return { state, events: [] };
      const { answer: _unused, ...clean } = context;
      const attached = execute(state, { op: "attachSelf", targetIndex: 0 }, { ...clean, sourceId: gearId, targets: [unitId] });
      // Shady Spectacles asks for its copy as it attaches; the answer comes back under this effect's own context.
      return attached.pause === undefined ? attached : { ...attached, pause: { ...attached.pause, context: clean } };
    }

    case "eachOpponentChooses":
    case "opponentChose": {
      let current = state;
      const events: GameEvent[] = [];
      let queue: PlayerId[] =
        effect.op === "eachOpponentChooses" ? opponentsOf(state, context.controller) : effect.rest;
      if (effect.op === "opponentChose") {
        const picked = effect.options.find((o) => o.name === (context.answer ?? [])[0]);
        if (picked !== undefined) {
          const { answer: _done, ...clean } = context;
          const outcome = execute(current, picked.effect, { ...clean, targets: [effect.chooser] });
          current = outcome.state;
          events.push(...outcome.events);
          // R372 — the option stopped to ask. Its question comes first, and the
          // next opponent's after it, in a context with this answer gone.
          if (outcome.pause !== undefined) {
            const rest: Effect = { op: "opponentChose", options: effect.options, chooser: effect.chooser, rest: queue };
            return {
              state: current,
              events,
              pause:
                queue.length === 0
                  ? outcome.pause
                  : {
                      ...outcome.pause,
                      resume: { op: "seq", steps: [outcome.pause.resume, { op: "runSteps", steps: [{ effect: rest, context: clean }] }] },
                    },
            };
          }
        }
      }
      const next = queue[0];
      if (next === undefined) return { state: current, events };
      queue = queue.slice(1);
      return {
        state: current,
        events,
        pause: {
          decision: {
            player: next,
            prompt: { kind: "chooseOne", legal: effect.options.map((o) => o.name) },
          },
          resume: { op: "opponentChose", options: effect.options, chooser: next, rest: queue },
          context,
        },
      };
    }

    case "buffBonus":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              id: `buffBonus-${state.modifiers.length}-${context.controller}`,
              targetId: context.controller,
              modification: { layer: "ability", op: "buffBonus", amount: effect.amount },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };

    case "onSource": {
      const outcome = execute(state, effect.effect, { ...context, targets: [context.sourceId] });
      return outcome.pause === undefined
        ? outcome
        : { ...outcome, pause: { ...outcome.pause, resume: { op: "onSource", effect: outcome.pause.resume } } };
    }

    case "detachNamedFromSource": {
      // R718.3 — the Equipment's text speaks for its unit, so "this" is found
      // among what is attached to the source rather than being the source.
      const gear = Object.values(state.permanents).find(
        (p) => p.attachedTo === context.sourceId && state.cards[p.cardId]?.name === effect.name,
      );
      if (gear === undefined) return { state, events: [] };
      const { answer: _unused, ...clean } = context;
      return execute(state, { op: "detach", targetIndex: 0 }, { ...clean, targets: [gear.cardId] });
    }

    case "payXEnergyAddPower": {
      const most = energyPayable(state, context);
      if (most === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            prompt: { kind: "chooseOne", legal: Array.from({ length: most + 1 }, (_, i) => String(i)) },
          },
          resume: { op: "takeXEnergyAddPower", most },
          context,
        },
      };
    }

    case "takeXEnergyAddPower": {
      const x = Number((context.answer ?? [])[0] ?? 0);
      if (!Number.isInteger(x) || x <= 0 || x > energyPayable(state, context)) return { state, events: [] };
      let seat = seatOf(state, context.controller);
      const purpose = purposeOfSource(state, context);
      // The pool first, then ready runes exhausted for the rest (R164.2).
      let fromPool = Math.min(x, poolEnergyPayable(seat.runePool, purpose));
      let pool = spend(seat.runePool, { energy: fromPool, power: {}, anyPower: 0 }, purpose);
      if (pool === undefined) {
        fromPool = 0;
        pool = seat.runePool;
      }
      const ready = seat.runes.filter((id) => state.runes[id]?.exhausted === false).slice(0, x - fromPool);
      const runes = { ...state.runes };
      for (const id of ready) runes[id] = { ...runes[id]!, exhausted: true };
      seat = { ...seat, runePool: creditUniversalPower(pool, x) };
      return {
        state: { ...state, runes, players: { ...state.players, [context.controller]: seat } },
        events: [
          ...ready.map((cardId) => ({ type: "objectExhausted" as const, playerId: context.controller, cardId })),
          { type: "costPaid", playerId: context.controller, cardId: context.sourceId, cost: { energy: x, power: {}, anyPower: 0 } },
          { type: "powerAdded", playerId: context.controller, domain: "any", amount: x },
        ],
      };
    }

    case "playUnitFromHandTo": {
      const legal = seatOf(state, context.controller).hand.filter(
        (cardId) => state.cards[cardId]?.type === "unit" && controlledPlaysFor(state, context.controller, cardId, context.hiddenAt).length > 0,
      );
      // R419.3.c — nothing eligible, nothing happens.
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // "You may": declining is an answer, and R444.2.c lets the player add
          // the resources the payment will need while deciding.
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1, mayFund: true } },
          resume: { op: "takeHandPlay", legal, reduceEnergy: effect.reduceEnergy },
          context,
        },
      };
    }

    case "takeHandPlay": {
      const cardId = context.answer?.[0];
      const { answer: _used, ...clean } = context;
      if (cardId === undefined || !effect.legal.includes(cardId) || !seatOf(state, context.controller).hand.includes(cardId)) {
        return { state, events: [] };
      }
      const places = controlledPlaysFor(state, context.controller, cardId, context.hiddenAt);
      if (places.length === 0) return { state, events: [] };
      if (places.length === 1) return offerHandPlay(state, clean, cardId, places[0]!, effect.reduceEnergy);
      const legal = places.map((place) => (place.kind === "battlefield" ? place.id : context.controller));
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1, mayFund: true } },
          resume: { op: "placeHandPlay", cardId, legal, reduceEnergy: effect.reduceEnergy },
          context: clean,
        },
      };
    }

    case "placeHandPlay": {
      const named = context.answer?.[0];
      if (named === undefined || !effect.legal.includes(named)) return { state, events: [] };
      if (!seatOf(state, context.controller).hand.includes(effect.cardId)) return { state, events: [] };
      const place = locationNamedBy(state, named, context.controller);
      if (place === undefined) return { state, events: [] };
      const { answer: _named, ...clean } = context;
      return offerHandPlay(state, clean, effect.cardId, place, effect.reduceEnergy);
    }

    case "payHandPlayExtra": {
      if (!seatOf(state, context.controller).hand.includes(effect.cardId)) return { state, events: [] };
      const place: Location = { kind: "battlefield", id: effect.battlefieldId };
      if (context.answer?.[0] === "pay") {
        const paid = playOutOfHand(state, context.controller, effect.cardId, place, effect.reduceEnergy, true);
        // R356.2.b.1 — a cost that can't be paid was never an option: the
        // unit is played without it.
        if (paid.state.permanents[effect.cardId] !== undefined) return paid;
      }
      return playOutOfHand(state, context.controller, effect.cardId, place, effect.reduceEnergy);
    }

    case "playExtraAnswered": {
      const pay = context.answer?.[0] === "pay";
      const { answer: _given, ...clean } = context;
      return execute(state, effect.then, {
        ...clean,
        ...(effect.answer !== undefined ? { answer: effect.answer } : {}),
        playExtras: { ...(context.playExtras ?? {}), [effect.cardId]: pay },
      });
    }

    case "lendKeywordsAndMight": {
      const targetId = context.targets[effect.targetIndex];
      // Read off the source as it is now; gone, it has nothing to give.
      if (targetId === undefined || state.permanents[targetId] === undefined || state.permanents[context.sourceId] === undefined) {
        return { state, events: [] };
      }
      const mine = characteristicsOf(state, context.sourceId);
      const valued: Partial<Record<Keyword, number>> = { assault: mine.assault, shield: mine.shield, deflect: mine.deflect, hunt: mine.hunt, disarm: mine.disarm };
      let current = state;
      const events: GameEvent[] = [];
      for (const keyword of mine.keywords) {
        const value = valued[keyword];
        const granted = execute(
          current,
          { op: "grantKeywordFor", keyword, duration: effect.duration, targetIndex: 0, ...(value !== undefined ? { value } : {}) },
          { ...context, targets: [targetId] },
        );
        current = granted.state;
        events.push(...granted.events);
      }
      const pumped = execute(
        current,
        { op: "modifyMight", amount: mightOf(state, context.sourceId), duration: effect.duration, targetIndex: 0 },
        { ...context, targets: [targetId] },
      );
      return { state: pumped.state, events: [...events, ...pumped.events] };
    }

    case "stealGear": {
      const gearId = context.targets[effect.targetIndex];
      const gear = gearId === undefined ? undefined : state.permanents[gearId];
      // "Until I leave the board" has already come if I am gone, so nothing
      // is taken (R107.1.c would only send it straight back).
      if (gearId === undefined || gear === undefined || state.cards[gearId]?.type !== "gear" || state.permanents[context.sourceId] === undefined) {
        return { state, events: [] };
      }
      const { attachedTo: host, ...loose } = gear;
      const events: GameEvent[] = [];
      // R477.1.a — who has it as it comes off, before this take.
      if (host !== undefined) events.push({ type: "detached", playerId: controllerOf(state, gearId), cardId: gearId, fromCardId: host });
      events.push({ type: "controlTaken", playerId: context.controller, cardId: gearId, duration: "permanent" });
      // R107.1.c — a permanent resides in its controller's base, which is
      // where "move … to your base" puts it.
      const moved: GameState = {
        ...state,
        permanents: { ...state.permanents, [gearId]: { ...loose, location: { kind: "base", player: context.controller } } },
        modifiers: [
          ...state.modifiers,
          {
            id: `control-${state.modifiers.length}-${gearId}`,
            targetId: gearId,
            modification: { layer: "trait", op: "setController", player: context.controller },
            duration: "permanent",
            untilLeaves: context.sourceId,
          },
        ],
      };
      if (!characteristicsOf(moved, gearId).tags.includes("Equipment")) return { state: moved, events };
      const { answer: _unused, ...clean } = context;
      const attached = execute(moved, { op: "attachSelf", targetIndex: 0 }, { ...clean, sourceId: gearId, targets: [context.sourceId] });
      return {
        state: attached.state,
        events: [...events, ...attached.events],
        // Shady Spectacles asks for its copy as it attaches; the answer comes back under this effect's own context.
        ...(attached.pause === undefined ? {} : { pause: { ...attached.pause, context: clean } }),
      };
    }

    case "detachOneFrom": {
      const unitId = context.targets[effect.targetIndex];
      if (unitId === undefined) return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter((p) => p.attachedTo === unitId && characteristicsOf(state, p.cardId).tags.includes("Equipment"))
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      const { answer: _unused, ...clean } = context;
      if (legal.length === 1) return execute(state, { op: "detach", targetIndex: 0 }, { ...clean, targets: legal });
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal, keep: 1 } },
          resume: { op: "onPicked", legal, then: { op: "detach", targetIndex: 0 } },
          context: clean,
        },
      };
    }

    case "dancingGrenade": {
      const targetId = context.targets[effect.targetIndex];
      if (targetId === undefined || state.permanents[targetId] === undefined) return { state, events: [] };
      // "Its controller" — read before the damage, which may kill it.
      const unitController = controllerOf(state, targetId);
      const hits = state.triggeredThisTurn[grenadeTally(context)] ?? 0;
      const amount = effect.amount + (effect.again === true ? hits : 0);
      const dealt = execute(state, { op: "dealDamage", amount, targetIndex: effect.targetIndex }, context);
      return grenadeHit(dealt, context, targetId, effect.amount, unitController);
    }

    case "grenadeDealt": {
      const { answer: _used, ...clean } = context;
      return grenadeHit(execute(state, effect.resumed, context), clean, effect.targetId, effect.amount, effect.player);
    }

    case "grenadeAgain": {
      const anyOne: Cost = { energy: 0, power: {}, anyPower: 1 };
      const seat = state.players[effect.player];
      if (seat === undefined) return { state, events: [] };
      // The offer: R419.3 — a card played as part of a resolution. Asked of
      // the unit's controller, who names the unit the replay will hit, or
      // declines. R444.2.c lets them Add resources to pay for it as they answer.
      if (effect.legal.length === 0) {
        const canPay =
          spend(seat.runePool, anyOne, { kind: "playCard", cardType: "spell", inShowdown: state.showdown !== null }) !== undefined ||
          seat.runes.length > 0;
        // A player who can't play this spell (Brynhir Thundersong, Lilting
        // Lullaby, Fallen Feline) is not offered the replay.
        const legal =
          canPay && !cannotPlay(state, effect.player, context.sourceId)
            ? legalTargets(state, effect.player, { type: "unit" }, context.sourceId)
            : [];
        if (legal.length === 0) return { state, events: [] };
        return {
          state,
          events: [],
          pause: {
            decision: { player: effect.player, prompt: { kind: "chooseFromRevealed", legal: [...legal, NO_TARGET], keep: 1, mayFund: true } },
            resume: { op: "grenadeAgain", amount: effect.amount, player: effect.player, legal },
            context,
          },
        };
      }
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked) || state.permanents[picked] === undefined) {
        return { state, events: [] };
      }
      // R809.1.c — the replay chooses its unit, so a Deflecting unit an
      // opponent of the replaying player controls adds its [A] to the price.
      const deflect = controllerOf(state, picked) === effect.player ? 0 : characteristicsOf(state, picked).deflect;
      const price: Cost = { energy: 0, power: {}, anyPower: 1 + deflect };
      const remaining = spend(seat.runePool, price, {
        kind: "playCard",
        cardType: "spell",
        inShowdown: state.showdown !== null,
      });
      if (remaining === undefined) return { state, events: [] };
      const paid: GameState = {
        ...state,
        players: { ...state.players, [effect.player]: { ...seat, runePool: remaining } },
        // R812.1.c — the replay is a card this player has played this turn.
        playedThisTurn: { ...state.playedThisTurn, [effect.player]: [...playedBy(state, effect.player), context.sourceId] },
      };
      const { answer: _used, ...clean } = context;
      const again = execute(
        paid,
        { op: "dancingGrenade", amount: effect.amount, targetIndex: 0, again: true },
        { ...clean, controller: effect.player, targets: [picked] },
      );
      return {
        ...again,
        events: [
          { type: "costPaid", playerId: effect.player, cardId: context.sourceId, cost: price },
          { type: "spellPlayed", playerId: effect.player, cardId: context.sourceId, spentEnergy: price.energy },
          ...again.events,
          // Dancing Grenade replays as it resolves: played and resolved at once.
          { type: "spellCompleted", playerId: effect.player, cardId: context.sourceId, spentEnergy: price.energy },
        ],
      };
    }

    case "runSteps":
      return runSteps(state, effect.steps);

    case "seq": {
      let current = state;
      const events: GameEvent[] = [];

      for (const [index, step] of effect.steps.entries()) {
        const outcome = execute(current, step, context);
        current = outcome.state;
        events.push(...outcome.events);

        // A step that stopped to ask takes the rest of the sequence with it,
        // or the steps after it would run before the answer arrived — which is
        // how "look at the top 3, keep 1" used to draw a card that was still
        // among the three on offer.
        if (outcome.pause !== undefined) {
          const rest = effect.steps.slice(index + 1);
          return {
            state: current,
            events,
            pause: {
              ...outcome.pause,
              resume:
                rest.length === 0
                  ? outcome.pause.resume
                  : { op: "seq", steps: [outcome.pause.resume, ...rest] },
            },
          };
        }
      }

      return { state: current, events };
    }

    case "putFromHandOnDeck": {
      const hand = seatOf(state, context.controller).hand;
      if (hand.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [...hand], keep: 1 } },
          resume: { op: "putChosenOnDeck", legal: [...hand] },
          context,
        },
      };
    }

    case "putChosenOnDeck": {
      const picked = (context.answer ?? [])[0];
      if (picked === undefined || !effect.legal.includes(picked)) return { state, events: [] };
      if (!seatOf(state, context.controller).hand.includes(picked)) return { state, events: [] };
      const { answer: _used, ...clean } = context;
      return {
        state,
        events: [],
        pause: {
          decision: { player: context.controller, prompt: { kind: "chooseOne", legal: ["top", "bottom"] } },
          resume: { op: "placeOnDeck", cardId: picked },
          context: clean,
        },
      };
    }

    case "placeOnDeck": {
      const player = seatOf(state, context.controller);
      if (!player.hand.includes(effect.cardId)) return { state, events: [] };
      const bottom = (context.answer ?? [])[0] === "bottom";
      const hand = player.hand.filter((id) => id !== effect.cardId);
      // Index 0 is the top of the Main Deck. The bottom is R416.1's recycle
      // destination, but the card says "put", so it is not a recycle.
      const mainDeck = bottom ? [...player.mainDeck, effect.cardId] : [effect.cardId, ...player.mainDeck];
      return {
        state: { ...state, players: { ...state.players, [context.controller]: { ...player, hand, mainDeck } } },
        events: [],
      };
    }

    case "moveFriendlyTokensHere": {
      // Vendetta FAQ (2026-08-14) — Azir, Sovereign's "this battlefield" is where
      // he stands as this resolves: nothing is read off his attack trigger, and
      // if he is not at a battlefield the instruction is ignored.
      const here = state.permanents[context.sourceId]?.location;
      if (here?.kind !== "battlefield") return { state, events: [] };
      const legal = Object.values(state.permanents)
        .filter(
          (p) =>
            isUnit(state, p.cardId) &&
            state.cards[p.cardId]?.isToken === true &&
            controllerOf(state, p.cardId) === context.controller &&
            !sameLocation(p.location, here),
        )
        .map((p) => p.cardId);
      if (legal.length === 0) return { state, events: [] };
      return {
        state,
        events: [],
        pause: {
          // "Any number": no Might limit, so the bound is never reached.
          decision: { player: context.controller, prompt: { kind: "chooseUnitsWithin", legal, maxMight: Number.MAX_SAFE_INTEGER } },
          resume: { op: "moveChosenTo", legal, battlefieldId: here.id },
          context,
        },
      };
    }

    case "spellCompleted":
      // R420.4.a — the act of playing the spell is complete: its resolution has
      // finished, every question it asked included.
      return {
        state,
        events: [
          {
            type: "spellCompleted",
            playerId: effect.player,
            cardId: effect.cardId,
            ...(effect.from === undefined ? {} : { from: effect.from }),
            ...(effect.spentEnergy === undefined ? {} : { spentEnergy: effect.spentEnergy }),
          },
        ],
      };

    case "spendOwnBuffThen": {
      if (state.permanents[context.sourceId]?.buffed !== true) return { state, events: [] };
      const spent = execute(state, { op: "removeBuff", targetIndex: 0 }, { ...context, targets: [context.sourceId] });
      const rest = execute(spent.state, effect.then, context);
      return {
        state: rest.state,
        events: [...spent.events, ...rest.events],
        ...(rest.pause === undefined ? {} : { pause: rest.pause }),
      };
    }

    case "mayPayThen": {
      const newest =
        effect.onNewestToken === true
          ? Object.keys(state.permanents).find((id) => state.cards[id]?.isToken === true && id.endsWith(`-${state.tokensCreated - 1}`))
          : undefined;
      if (effect.onNewestToken === true && newest === undefined) return { state, events: [] };
      const targets = newest === undefined ? [...context.targets] : [newest];
      return {
        state,
        events: [],
        pause: {
          decision: {
            player: context.controller,
            // Answered with the source to pay, or with nothing to decline.
            prompt: { kind: "chooseFromRevealed", legal: [context.sourceId, NO_TARGET], keep: 1, mayFund: true },
          },
          resume: { op: "paidThen", cost: effect.cost, then: effect.then, targets },
          context,
        },
      };
    }

    case "paidThen": {
      if ((context.answer ?? [])[0] !== context.sourceId) return { state, events: [] };
      const player = seatOf(state, context.controller);
      const remaining = spend(player.runePool, effect.cost, {
        kind: "activateAbility",
        inShowdown: state.showdown !== null,
      });
      // Unaffordable once asked: nothing is paid, and nothing happens.
      if (remaining === undefined) return { state, events: [] };
      const paid: GameState = {
        ...state,
        players: { ...state.players, [context.controller]: { ...player, runePool: remaining } },
      };
      const { answer: _used, ...clean } = context;
      const then = execute(paid, effect.then, { ...clean, targets: effect.targets });
      return {
        ...then,
        events: [{ type: "costPaid", playerId: context.controller, cardId: context.sourceId, cost: effect.cost }, ...then.events],
      };
    }

    case "createTokensAtChosen":
      // The same play as a `createToken` that names no location (R355.2.a);
      // kept as the explicit spelling for a text whose reminder says so.
      return execute(
        state,
        { op: "createToken", token: effect.token, count: effect.count, ...(effect.ready === true ? { ready: true as const } : {}) },
        context,
      );

    case "grantPlayerTrigger":
      return {
        state: {
          ...state,
          modifiers: [
            ...state.modifiers,
            {
              // Fanfare's count is tallied by this id, so a second grant from
              // the same card while the first still stands gets its own.
              id:
                effect.times === undefined
                  ? `playerTrigger-${state.modifiers.length}-${context.sourceId}`
                  : `playerTrigger-${state.modifiers.length}-${context.sourceId}-${
                      state.modifiers.filter((m) => m.modification.op === "playerTrigger" && m.modification.sourceId === context.sourceId).length
                    }`,
              targetId: context.controller,
              modification: {
                layer: "ability",
                op: "playerTrigger",
                ability: effect.ability,
                sourceId: context.sourceId,
                ...(effect.times !== undefined ? { times: effect.times } : {}),
              },
              duration: effect.duration,
            },
          ],
        },
        events: [],
      };

    default: {
      const unhandled: never = effect;
      return { state, events: [] };
    }
  }
}

/**
 * Undertitan — "**As** I'm revealed from your deck, [Add] [2]." R369.1 makes
 * "as" a replacement-style instruction rather than a trigger, so it never
 * reaches the chain: each reveal from a Main Deck runs the revealed card's
 * `revealedFromDeck` abilities on the spot, for the deck's owner, before the
 * revealing effect goes on. Cards no longer in that deck are skipped.
 */
export function revealedFromDeck(
  state: GameState,
  owner: PlayerId,
  cardIds: readonly CardId[],
): { state: GameState; events: GameEvent[] } {
  let current = state;
  const events: GameEvent[] = [];
  for (const cardId of cardIds) {
    if (!seatOf(current, owner).mainDeck.includes(cardId)) continue;
    for (const ability of current.cards[cardId]?.abilities ?? []) {
      if (ability.kind !== "triggered" || ability.trigger.on !== "revealedFromDeck") continue;
      // Resources only, which never pause.
      const done = execute(current, ability.effect, { controller: owner, sourceId: cardId, targets: [] });
      current = done.state;
      events.push(...done.events);
    }
  }
  return { state: current, events };
}

/** "Power cost no more than [A]" — every Power pip, whatever its domain. */
/**
 * Void Hatchling — "If you would reveal cards from a deck, look at the top
 * card first. You may recycle it. Then reveal those cards." A replacement on
 * the reveal (R369): before an effect reveals from a Main Deck, its
 * controller, if they control a Hatchling, looks at that deck's top card and
 * may recycle it, and only then does the reveal happen. One look per reveal
 * instruction; the reveal is `then`, run with the look already taken.
 */
function deckRevealPeek(state: GameState, effect: Effect, context: EffectContext): EffectOutcome | undefined {
  if (context.deckPeeked === true) return undefined;
  let deckOwner: PlayerId | undefined;
  switch (effect.op) {
    case "reveal":
      if (effect.from !== "mainDeck") return undefined;
      deckOwner = effect.targetIndex === undefined ? context.controller : context.targets[effect.targetIndex] as PlayerId | undefined;
      break;
    case "branchOnCardType":
      if (effect.of !== "revealTop") return undefined;
      deckOwner = context.controller;
      break;
    case "revealBanishPlay":
      // A look is not a reveal (R424.2.b), and opponents' decks are not this.
      if ((effect as { look?: unknown }).look === true || (effect as { fromOpponents?: unknown }).fromOpponents === true) return undefined;
      deckOwner = context.controller;
      break;
    case "revealTopDrawIf":
    case "revealPlayUnitHere":
    case "revealUntilUnitPlay":
    // Mechanical Bandit — every player reveals, the controller among them.
    case "revealTopsLowestDraws":
      deckOwner = context.controller;
      break;
    // Scrutinizing Scope — the reveal comes once the guess is in.
    case "revealTopAgainstGuess":
      if (effect.guess === undefined) return undefined;
      deckOwner = context.controller;
      break;
    default:
      return undefined;
  }
  if (!isSeated(state, deckOwner)) return undefined;
  const watching = Object.values(state.permanents).some(
    (permanent) =>
      controllerOf(state, permanent.cardId) === context.controller &&
      (state.cards[permanent.cardId]?.abilities ?? []).some(
        (ability) => ability.kind === "passive" && ability.modification.op === "peekDeckReveals",
      ),
  );
  if (!watching) return undefined;
  const top = seatOf(state, deckOwner).mainDeck[0];
  if (top === undefined) return undefined;
  return {
    state,
    // R424.2.b — looking is private information shown to one player.
    events: [{ type: "cardsSeen", playerId: context.controller, cardIds: [top] }],
    pause: {
      decision: { player: context.controller, prompt: { kind: "chooseFromRevealed", legal: [top, NO_TARGET], keep: 1 } },
      resume: { op: "peekThenReveal", player: deckOwner, top, then: effect },
      context,
    },
  };
}

function powerPips(cost: Cost): number {
  return (
    cost.anyPower +
    Object.values(cost.power).reduce((sum, amount) => sum + (amount ?? 0), 0)
  );
}

/**
 * The cards a trash return may pick from: the controller's own trash, or with
 * `anyTrash` every seat's in turn order, narrowed by keyword and type as
 * printed (R711).
 */
function trashCandidates(
  state: GameState,
  controller: PlayerId,
  effect: { keyword?: Keyword; cardType?: CardType; orCardType?: CardType; anyTrash?: true; tags?: string[] },
): CardId[] {
  const seats = effect.anyTrash === true ? turnOrderFrom(state, controller) : [controller];
  return seats.flatMap((seat) =>
    seatOf(state, seat).trash.filter((cardId) => {
      const card = state.cards[cardId];
      // Starhound — "a Bird, Cat, Dog, or Poro": printed tags (R711).
      if (effect.tags !== undefined && !(card?.tags ?? []).some((tag) => effect.tags!.includes(tag))) {
        return false;
      }
      if (effect.keyword !== undefined && !(card?.keywords ?? []).includes(effect.keyword)) {
        return false;
      }
      if (effect.cardType !== undefined && card?.type !== effect.cardType && card?.type !== effect.orCardType) {
        return false;
      }
      return true;
    }),
  );
}

/**
 * R56 — each card goes to the hand of the player whose trash it came from.
 * R56.1 makes the trash a zone of its owner's, so that player is its owner.
 */
function returnToOwners(state: GameState, cardIds: CardId[]): EffectOutcome {
  let current = state;
  const events: GameEvent[] = [];
  for (const cardId of cardIds) {
    const owner = current.turnOrder.find((seat) =>
      seatOf(current, seat).trash.includes(cardId),
    );
    if (owner === undefined) continue;
    const seat = seatOf(current, owner);
    current = {
      ...current,
      players: {
        ...current.players,
        [owner]: {
          ...seat,
          trash: seat.trash.filter((id) => id !== cardId),
          hand: [...seat.hand, cardId],
        },
      },
    };
    events.push({ type: "returnedToHand", playerId: owner, cardId });
  }
  return { state: current, events };
}

/**
 * R419.3 — the Limited Play itself, once the unit and its location are known.
 * R356's pipeline prices it with whatever the effect said to ignore
 * (R356.1.b), and R444.2.a is what happens when the player cannot pay: "choosing
 * not to pay those resources will cause the act of playing the card … to be
 * undone", which leaves the unit in the trash and resolution carrying on.
 */
/**
 * R416.1 — cards out of a player's trash to the bottom of their Main Deck, in
 * the order given (Dr. Mundo, Expert's "recycle 3 from your trash").
 */
function recycleOutOfTrash(state: GameState, player: PlayerId, cardIds: readonly CardId[]): EffectOutcome {
  if (cardIds.length === 0) return { state, events: [] };
  const seat = seatOf(state, player);
  return {
    state: {
      ...state,
      players: {
        ...state.players,
        [player]: {
          ...seat,
          trash: seat.trash.filter((id) => !cardIds.includes(id)),
          mainDeck: [...seat.mainDeck, ...cardIds],
        },
      },
    },
    events: cardIds.map((cardId) => ({ type: "cardRecycled" as const, playerId: player, cardId })),
  };
}

/** What paying for this ability's source counts as (R323's showdown flag included). */
function purposeOfSource(state: GameState, context: EffectContext): PaymentPurpose {
  const sourceType = state.cards[context.sourceId]?.type;
  return { kind: "activateAbility", ...(sourceType === undefined ? {} : { sourceType }), inShowdown: state.showdown !== null };
}

/** The most Energy the pool alone can pay for `purpose`, restrictions honoured. */
function poolEnergyPayable(pool: RunePool, purpose: PaymentPurpose): number {
  for (let k = pool.buckets.reduce((sum, b) => sum + b.energy, 0); k > 0; k -= 1) {
    if (spend(pool, { energy: k, power: {}, anyPower: 0 }, purpose) !== undefined) return k;
  }
  return 0;
}

/** Ancient Henge — the most Energy payable: the pool's, plus a ready rune each (R164.2). */
function energyPayable(state: GameState, context: EffectContext): number {
  const seat = seatOf(state, context.controller);
  const ready = seat.runes.filter((id) => state.runes[id]?.exhausted === false).length;
  return poolEnergyPayable(seat.runePool, purposeOfSource(state, context)) + ready;
}

/**
 * Here to Help — "to a battlefield you control": the controlled battlefields a
 * unit may be played to, less any a board restriction forbids (R358.3.a).
 */
/**
 * Here to Help — "a battlefield you control" a unit from hand may be played
 * to. `hiddenAt`: R811.1.d.5 (2026-10-09), "If a hidden spell … causes you to
 * play a unit, you must choose to play that unit at that battlefield", so
 * played from facedown it is the battlefield the spell was played from, or
 * nowhere.
 */
function controlledPlaysFor(state: GameState, controller: PlayerId, cardId: CardId, hiddenAt?: CardId): Location[] {
  return state.battlefieldOrder
    .filter((id) => state.battlefields[id]?.controller === controller && (hiddenAt === undefined || id === hiddenAt))
    .map((id): Location => ({ kind: "battlefield", id }))
    .filter((place) => !cannotPlay(state, controller, cardId, place));
}

/**
 * R419.3.b / R355.1.a — before an effect plays `cardId`, its controller is
 * asked whether to pay the card's optional additional cost, once. Returns the
 * pause that asks, or nothing when there is no such cost or it was answered.
 *
 * Call it before the effect changes anything: the answer re-runs `effect`
 * from the top (`playExtraAnswered`), with the answer it already held.
 * R444.2.c lets the player add resources while deciding (`mayFund`). Only
 * costs paid in resources are offered; one that names something to discard or
 * kill is not (mechanic-survey.md).
 */
function askPlayExtra(
  state: GameState,
  context: EffectContext,
  effect: Effect,
  cardId: CardId,
  player: PlayerId = context.controller,
): EffectOutcome | undefined {
  if (context.playExtras?.[cardId] !== undefined) return undefined;
  const optional = additionalCostsOf(state, cardId).filter((extra) => extra.optional);
  if (optional.length === 0 || !optional.every((extra) => extra.costs.every((each) => each.kind === "pay"))) return undefined;
  const { answer, ...clean } = context;
  return {
    state,
    events: [],
    pause: {
      decision: { player, prompt: { kind: "chooseOne", legal: ["pay", "skip"], mayFund: true } },
      resume: { op: "playExtraAnswered", cardId, then: effect, ...(answer !== undefined ? { answer } : {}) },
      context: clean,
    },
  };
}

/** Whether this resolution's player chose to pay `cardId`'s optional additional cost. */
function extraChosen(context: EffectContext, cardId: CardId): boolean {
  return context.playExtras?.[cardId] === true;
}

/**
 * R356.1.b.3 — a card played "ignoring its cost" whose controller chose its
 * optional additional cost: that cost alone is priced (auras and discounts
 * included, R356.4.f.1) and paid from the pool, before the card leaves the
 * zone it is played from. R356.2.b.1 — one that can't be paid was never an
 * option, so the play goes ahead without it.
 */
function payChosenExtra(
  state: GameState,
  context: EffectContext,
  cardId: CardId,
  from: PlaySource,
  player: PlayerId = context.controller,
): { state: GameState; events: GameEvent[]; paid: boolean } {
  const card = state.cards[cardId];
  if (!extraChosen(context, cardId) || card === undefined) return { state, events: [], paid: false };
  const cost = totalCostOf(state, player, cardId, { ignoreBaseCost: true, payOptional: true, playedFrom: from });
  const seat = seatOf(state, player);
  const remaining = spend(seat.runePool, cost, { kind: "playCard", cardType: card.type, inShowdown: state.showdown !== null });
  if (remaining === undefined) return { state, events: [], paid: false };
  return {
    state: { ...state, players: { ...state.players, [player]: { ...seat, runePool: remaining } } },
    events: [{ type: "costPaid", playerId: player, cardId, cost }],
    paid: true,
  };
}

/**
 * R419.3 — a unit played from its controller's hand as part of a resolution
 * (Here to Help), its cost priced by R356 with an Energy reduction and paid
 * from the pool. Unaffordable, it stays in hand.
 */
/**
 * Here to Help — the play itself, once the unit and its battlefield are known.
 * R356.2.b: an optional additional cost is the player's to pay on any play,
 * so a unit with one ([Accelerate], Sea Monkey's [1]) is asked about first.
 * Only costs paid in resources are offered; one that names something to
 * discard or kill is not (mechanic-survey.md).
 */
function offerHandPlay(
  state: GameState,
  context: EffectContext,
  cardId: CardId,
  place: Location,
  reduceEnergy: number,
): EffectOutcome {
  const optional = additionalCostsOf(state, cardId).filter((extra) => extra.optional);
  const payable = optional.length > 0 && optional.every((extra) => extra.costs.every((each) => each.kind === "pay"));
  if (!payable || place.kind !== "battlefield") return playOutOfHand(state, context.controller, cardId, place, reduceEnergy);
  return {
    state,
    events: [],
    pause: {
      decision: { player: context.controller, prompt: { kind: "chooseOne", legal: ["pay", "skip"], mayFund: true } },
      resume: { op: "payHandPlayExtra", cardId, battlefieldId: place.id, reduceEnergy },
      context,
    },
  };
}

function playOutOfHand(
  state: GameState,
  controller: PlayerId,
  cardId: CardId,
  place: Location,
  reduceEnergy: number,
  /** R356.2.b — the unit's optional additional cost is paid with the rest. */
  payOptional = false,
): EffectOutcome {
  const card = state.cards[cardId];
  if (card === undefined) return { state, events: [] };
  // Hunters' Circle — where it goes is priced too (`effectPlay`: no paid
  // permission is owed for a place the effect named).
  const cost = totalCostOf(state, controller, cardId, { reduceEnergy, playedFrom: "hand", payOptional, destination: place, effectPlay: true });
  const player = seatOf(state, controller);
  const remaining = spend(player.runePool, cost, { kind: "playCard", cardType: card.type, inShowdown: state.showdown !== null });
  if (remaining === undefined) {
    return { state, events: [{ type: "abilityDeclined", playerId: controller, cardId }] };
  }
  const paid = consumeDiscount(state, controller, cardId);
  const seat = seatOf(paid, controller);
  const entered = enterBoard(
    {
      ...paid,
      players: { ...paid.players, [controller]: { ...seat, runePool: remaining, hand: seat.hand.filter((id) => id !== cardId) } },
    },
    controller,
    cardId,
    place,
    { playedFrom: "hand", ...(payOptional ? { paidAdditionalCost: true } : {}) },
  );
  return { state: entered.state, events: [{ type: "costPaid", playerId: controller, cardId, cost }, ...entered.events] };
}

/**
 * R417.1.a (2026-10-09) — "Recycle the rest": the revealed cards still in
 * `player`'s Main Deck, to its bottom in the order they were revealed.
 */
function recycleRevealedRest(state: GameState, player: PlayerId, revealed: readonly CardId[]): EffectOutcome {
  const seat = seatOf(state, player);
  const rest = revealed.filter((id) => seat.mainDeck.includes(id));
  if (rest.length === 0) return { state, events: [] };
  return {
    state: {
      ...state,
      players: { ...state.players, [player]: { ...seat, mainDeck: [...seat.mainDeck.filter((id) => !rest.includes(id)), ...rest] } },
    },
    events: rest.map((cardId) => ({ type: "cardRecycled" as const, playerId: player, cardId })),
  };
}

function playOutOfTrash(
  state: GameState,
  controller: PlayerId,
  cardId: CardId,
  place: Location,
  ignore: "energy" | "all" | undefined,
  /**
   * Rift Herald — the same Limited Play (R419.3), out of the hand instead;
   * Transpositionist's "play a unit" may take the Chosen Champion out of its
   * zone too (R420.1.a, 2026-10-09). Rek'Sai, Swarm Queen's unit, out of
   * Banishment.
   */
  from: "trash" | "hand" | "champion" | "banished" = "trash",
  /** Rumble, Hotheaded — "Reduce its Energy cost by …", never below zero. */
  reduceEnergy?: number,
  /** R355.1.a — the card's optional additional cost was chosen (`askPlayExtra`). */
  payOptional = false,
): EffectOutcome {
  const card = state.cards[cardId];
  if (card === undefined) return { state, events: [] };
  const cost = totalCostOf(state, controller, cardId, {
    playedFrom: from,
    ...(ignore === "all" ? { ignoreBaseCost: true } : {}),
    ...(ignore === "energy" ? { waiveEnergy: true } : {}),
    ...(reduceEnergy !== undefined ? { reduceEnergy } : {}),
    ...(payOptional ? { payOptional: true } : {}),
    // Orianna, Mechanical Marvel — "you may pay less": a play ignoring its
    // whole cost has nothing for it to take off, so it is passed up and kept.
    ...(ignore === "all" ? { declineDiscount: true } : {}),
    // Hunters' Circle — where it goes is priced too (`effectPlay`: no paid
    // permission is owed for a place the effect named).
    destination: place,
    effectPlay: true,
  });
  const player = seatOf(state, controller);
  const remaining = spend(player.runePool, cost, {
    kind: "playCard",
    cardType: card.type,
    inShowdown: state.showdown !== null,
  });
  if (remaining === undefined) {
    // R356.2.b.1 — an optional cost that can't be paid was never an option:
    // the card is played without it.
    if (payOptional) return playOutOfTrash(state, controller, cardId, place, ignore, from, reduceEnergy);
    return {
      state,
      events: [{ type: "abilityDeclined", playerId: controller, cardId }],
    };
  }
  // R354 step 1 — out of the zone it is played from, and any waiting "your
  // next card costs less" was spent on it by `totalCostOf` above.
  const paid = consumeDiscount(state, controller, cardId, ignore === "all");
  const seat = seatOf(paid, controller);
  const entered = enterBoard(
    {
      ...paid,
      players: {
        ...paid.players,
        [controller]: {
          ...seat,
          runePool: remaining,
          ...(from === "hand"
            ? { hand: seat.hand.filter((id) => id !== cardId) }
            : from === "champion"
              ? // R108.3.c — the Champion Zone empties for good.
                { champion: null }
              : from === "banished"
                ? { banished: seat.banished.filter((id) => id !== cardId) }
                : { trash: seat.trash.filter((id) => id !== cardId) }),
        },
      },
    },
    controller,
    cardId,
    place,
    { playedFrom: from, ...(payOptional ? { paidAdditionalCost: true } : {}) },
  );
  return {
    state: entered.state,
    events: [
      { type: "costPaid", playerId: controller, cardId, cost },
      ...entered.events,
    ],
  };
}

/**
 * R190.3.a: a unit arriving at a battlefield its controller doesn't control
 * applies Contested, however it got there. A spell that moves an enemy unit
 * onto your battlefield has to open a showdown just like a Standard Move;
 * without this the unit sat next to yours with no combat at all.
 */
/**
 * Gravity Field — "Opponents must pay [1][A] to move one or more units to
 * this battlefield", for a move an effect makes: every `moveTax` on a
 * permanent at `to` that `mover` does not control is paid now (`payNow`: the
 * pool, else the runes). `undefined` when one cannot be paid, and then the
 * unit does not move. Nothing is owed for a base.
 */
function payMoveTax(state: GameState, to: Location, mover: PlayerId): { state: GameState; events: GameEvent[] } | undefined {
  if (to.kind !== "battlefield") return { state, events: [] };
  let current = state;
  const events: GameEvent[] = [];
  for (const permanent of Object.values(state.permanents)) {
    if (!sameLocation(permanent.location, to)) continue;
    if (controllerOf(state, permanent.cardId) === mover) continue;
    for (const ability of abilitiesOf(state, permanent.cardId)) {
      if (ability.kind !== "moveTax") continue;
      const paid = payNow(current, mover, permanent.cardId, ability.cost);
      if (paid === undefined) return undefined;
      current = paid.state;
      events.push(...paid.events);
    }
  }
  return { state: current, events };
}

/** Gravity Field — whether `mover` owes a `moveTax` to move a unit to `to` (see `payMoveTax`). */
function moveTaxOwed(state: GameState, to: Location, mover: PlayerId): boolean {
  if (to.kind !== "battlefield") return false;
  return Object.values(state.permanents).some(
    (permanent) =>
      sameLocation(permanent.location, to) &&
      controllerOf(state, permanent.cardId) !== mover &&
      abilitiesOf(state, permanent.cardId).some((ability) => ability.kind === "moveTax"),
  );
}

/**
 * Whether one of these moves has already brought a unit to `battlefieldId`:
 * the rest of the same Move owes Gravity Field nothing more (R204.4).
 */
function arrivedAt(events: readonly GameEvent[], battlefieldId: CardId): boolean {
  return events.some((event) => event.type === "unitMoved" && event.to.kind === "battlefield" && event.to.id === battlefieldId);
}

function contestOnArrival(
  battlefields: GameState["battlefields"],
  to: Location,
  mover: PlayerId,
): GameState["battlefields"] {
  if (to.kind !== "battlefield") return battlefields;
  const battlefield = battlefields[to.id];
  if (battlefield === undefined || battlefield.controller === mover || battlefield.contestedBy !== null) {
    return battlefields;
  }
  return { ...battlefields, [to.id]: { ...battlefield, contestedBy: mover } };
}

/**
 * Lady of Clockwork — "until you choose another gear with me": every gear
 * `sourceId` made a unit gear, other than `except`, stops being a unit. It
 * keeps what is attached to it and stays where it is (radiance-rules-update.md;
 * a non-[Deploy] gear at a battlefield goes home in the next cleanup, R149.3),
 * and sheds what only a unit carries: marked damage (R142, nothing to kill a
 * gear with Might of nothing) and a combat designation (R323.2).
 */
export function endUnitGearsOf(state: GameState, sourceId: CardId, except?: CardId): GameState {
  const ending = state.modifiers.filter(
    (m) => m.modification.op === "becomeUnit" && m.modification.by === sourceId && m.targetId !== except,
  );
  if (ending.length === 0) return state;
  const permanents = { ...state.permanents };
  for (const m of ending) {
    const permanent = permanents[m.targetId];
    if (permanent === undefined) continue;
    const { designation: _designation, damagedBy: _by, ...rest } = permanent;
    permanents[m.targetId] = { ...rest, damage: 0 };
  }
  return { ...state, permanents, modifiers: state.modifiers.filter((m) => !ending.includes(m)) };
}

/**
 * Hexplosive Minefield — "play **that many**": the number written into the
 * effect's `count`, through a `delay` to the effect it schedules.
 */
function withCount(effect: Effect, count: number): Effect {
  if (effect.op === "delay") return { ...effect, effect: withCount(effect.effect, count) };
  if ("count" in effect) return { ...effect, count } as Effect;
  return effect;
}

/**
 * Cataclysmic Duel — "Each player chooses a unit they control. Kill the rest."
 * Each player in `players` picks one of their own units in turn (R303.2.a);
 * a player with one unit has no choice to make, and one with none keeps
 * nothing. Once all have chosen, every other unit is killed together (R412),
 * so their deaths are one event and no Deathknell sees a half-finished board.
 */
function keepOneEach(state: GameState, context: EffectContext, kept: CardId[], players: PlayerId[]): EffectOutcome {
  let chosen = kept;
  for (let at = 0; at < players.length; at += 1) {
    const player = players[at]!;
    const theirs = Object.values(state.permanents)
      .filter((p) => isUnit(state, p.cardId) && controllerOf(state, p.cardId) === player)
      .map((p) => p.cardId);
    if (theirs.length <= 1) {
      chosen = [...chosen, ...theirs];
      continue;
    }
    return {
      state,
      events: [],
      pause: {
        decision: { player, prompt: { kind: "chooseFromRevealed", legal: theirs, keep: 1 } },
        resume: { op: "keepChosenUnit", kept: chosen, players: players.slice(at + 1), legal: theirs },
        context,
      },
    };
  }
  const doomed = Object.values(state.permanents)
    .filter((p) => isUnit(state, p.cardId) && !chosen.includes(p.cardId))
    .map((p) => p.cardId);
  if (doomed.length === 0) return { state, events: [] };
  // Mordekaiser, Twice Slain — his controller is asked before the kill (the
  // unit they kept may be what he kills to pay); `killUnits` alone would
  // hand back the question and kill nobody.
  if (deathQuestion(state, doomed, {}) !== undefined) return execute(state, { op: "killBatch", ids: doomed }, context);
  // R412 kills "the rest"; a death with a replacement to order (R372, R373:
  // one Zhonya's Hourglass and two units dying) takes the first offered, this
  // kill's deviation, as `kill` does. `killUnits` alone would hand back the
  // question and kill nobody.
  return killUnitsUnasked(state, doomed);
}

/**
 * Mordekaiser, Twice Slain — the next death among `ids` (dying together)
 * whose controller is to be asked whether to apply "you may kill a friendly
 * unit to … instead" (R371.2.a; R372's prompt, `orderReplacements`), given
 * the answers in `picks`. A unit another answer names to pay with is not
 * asked about, nor offered again (`payersNamed`, R373.1). Undefined when
 * there is nothing to ask, which is every kill without a Mordekaiser.
 */
function deathQuestion(
  state: GameState,
  ids: CardId[],
  picks: Record<CardId, CardId>,
): { cardId: CardId; decision: PendingDecision } | undefined {
  const named = payersNamed(state, picks);
  for (const cardId of ids) {
    if (picks[cardId] !== undefined || named.has(cardId)) continue;
    const choice = paidDeathChoice(state, cardId, named);
    if (choice === undefined) continue;
    return {
      cardId,
      decision: {
        // R371.2.a / R372 — the dying unit's controller, whoever is killing it.
        player: controllerOf(state, cardId),
        prompt: { kind: "orderReplacements", subject: cardId, legal: choice.legal, kills: choice.kills },
      },
    };
  }
  return undefined;
}

/**
 * The Ruination's kill: one kill of `ids` where a death with replacements to
 * order takes the first one offered (R372, unasked), after `answered`.
 */
function killTakingFirst(state: GameState, ids: CardId[], answered: Record<CardId, CardId>): EffectOutcome {
  const picks: Record<CardId, CardId> = { ...answered };
  let killed = killUnits(state, ids, picks);
  for (let guard = 0; killed.choice !== undefined && guard < ids.length; guard += 1) {
    picks[killed.choice.cardId] = killed.choice.options[0]!.sourceId;
    killed = killUnits(state, ids, picks);
  }
  return { state: killed.state, events: killed.events };
}

/**
 * Gangplank, Naval — "[Empowered][>] If a spell or ability that chooses me
 * would stun me, give me -[M], or return me to hand, give me +3 [M] this turn instead."
 * R369/R370.1.b: the stun, the Might decrease or the return is replaced by an
 * increase, so none of the three happens. The modification is carried inside
 * [Empowered] (`empowered(...)`), so it is present in the unit's rules text
 * exactly while it applies.
 *
 * "Chooses me" is read as: the unit is one of this resolution's choices
 * (R355.5), made by something other than the unit itself. Vendetta errata
 * (2026-07-23): "give me +3 [M] **this turn** instead". The printed +3 had no
 * duration, and lasted as long as he stayed (R477.3.b); it ends with the turn
 * now.
 */
function harmReplaced(state: GameState, targetId: CardId, context: EffectContext): EffectOutcome | undefined {
  if (targetId === context.sourceId || !context.targets.includes(targetId)) return undefined;
  let amount = 0;
  for (const ability of abilitiesOf(state, targetId)) {
    if (ability.kind === "passive" && ability.modification.op === "harmBecomesPump") amount += ability.modification.amount;
  }
  if (amount === 0) return undefined;
  const pumped: GameState = {
    ...state,
    modifiers: [
      ...state.modifiers,
      {
        id: `mod-${state.modifiers.length}-${targetId}`,
        targetId,
        modification: { layer: "arithmetic", op: "addMight", amount },
        duration: "thisTurn",
      },
    ],
  };
  return {
    state: pumped,
    events: [
      { type: "mightModified", playerId: context.controller, cardId: targetId, amount, duration: "thisTurn" },
    ],
  };
}

/**
 * Chem-Baroness — "While your score is within 3 points of the Victory Score,
 * your Gold [Add] an additional [1]." Read off the Gold's controller's Legend
 * as the Gold's own ability resolves.
 */
export function goldBonus(state: GameState, context: EffectContext): number {
  const card = state.cards[context.sourceId];
  if (card?.isToken !== true || card.name !== "Gold") return 0;
  let bonus = 0;
  // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
  for (const legendId of legendsOf(state, context.controller)) {
    for (const ability of state.cards[legendId]?.abilities ?? []) {
      if (ability.kind !== "passive" || ability.modification.op !== "goldExtraEnergy") continue;
      const when = ability.modification.when;
      if (when === undefined || holds(state, when, { controller: context.controller, sourceId: legendId, targets: [] })) {
        bonus += ability.modification.amount;
      }
    }
  }
  return bonus;
}

/**
 * Consuming Curse — "This deals 1 Bonus Damage for each card with this name in
 * your trash" (R712). Printed names: R711 reads a card in a trash as printed.
 * The resolving spell is on the chain, not in the trash, so it never counts
 * itself.
 */
function namedTrashBonus(state: GameState, per: number | undefined, context: EffectContext): number {
  if (per === undefined) return 0;
  const name = state.cards[context.sourceId]?.name;
  if (name === undefined) return 0;
  const count = seatOf(state, context.controller).trash.filter((id) => id !== context.sourceId && state.cards[id]?.name === name).length;
  return per * count;
}

/**
 * R712 — Bonus Damage a player's spells and abilities deal: Rabadon's
 * Deathcrown's 3 "while this is attached". R714.1 — never negative.
 */
function bonusDamageFor(state: GameState, playerId: PlayerId, sourceId?: CardId): number {
  let total = 0;
  // Ravenborn Tome — the spell itself was handed Bonus Damage as it was played.
  if (sourceId !== undefined && state.permanents[sourceId] === undefined) {
    for (const modifier of state.modifiers) {
      if (modifier.targetId === sourceId && modifier.modification.op === "bonusDamage") {
        total += modifier.modification.amount;
      }
    }
  }
  for (const permanent of Object.values(state.permanents)) {
    // Rabadon's Deathcrown — "(while this is attached)". R718.3 appends its text
    // to the Top-Most Card's, R191.5.a makes that card's controller the "your",
    // and R718.5.f keeps the gear's own controller out of it: a stolen wearer
    // brings the bonus to its taker. R719.5 — with its host gone it is not attached.
    if (
      permanent.attachedTo !== undefined &&
      state.permanents[permanent.attachedTo] !== undefined &&
      controllerOf(state, permanent.attachedTo) === playerId
    ) {
      total += state.cards[permanent.cardId]?.attachment?.bonusDamage ?? 0;
    }
    // Annie, Fiery — a unit's own "Your spells and abilities deal 1 Bonus Damage".
    // R477.1.a, R191.5.a — "your" is whoever controls her now.
    if (controllerOf(state, permanent.cardId) === playerId) {
      total += passiveAmount(state, permanent, "bonusDamage", sourceId);
    }
  }
  return Math.max(0, total);
}

/**
 * Void Gate — "Spells and abilities deal 1 Bonus Damage to units here"
 * (Origins errata). R712's Bonus Damage keyed to where the damaged unit stands, from
 * the battlefield's own passive, whoever's spell or ability it is. It names
 * no "you", so it applies whether or not anyone controls the battlefield.
 */
function bonusDamageAt(state: GameState, targetId: CardId): number {
  const where = state.permanents[targetId]?.location;
  if (where?.kind !== "battlefield") return 0;
  let total = 0;
  for (const ability of state.cards[where.id]?.abilities ?? []) {
    if (ability.kind !== "passive" || ability.modification.op !== "bonusDamage") continue;
    if (ability.scope.target !== "allUnits" || ability.scope.here !== true) continue;
    total += ability.modification.amount;
  }
  return total;
}

/** Mel, Newly Awakened's additional -1 [M], summed over a player's permanents. */
function extraMinusMightFor(state: GameState, playerId: PlayerId): number {
  let total = 0;
  for (const permanent of Object.values(state.permanents)) {
    // R477.1.a, R191.5.a — a stolen Mel's "you" is whoever controls her now.
    if (controllerOf(state, permanent.cardId) === playerId) total += passiveAmount(state, permanent, "extraMinusMight");
  }
  return total;
}

/**
 * A permanent's own passive amount of one of the player-wide ops, honouring
 * the one condition those cards print ([Empowered]).
 */
function passiveAmount(
  state: GameState,
  permanent: PermanentState,
  op: "bonusDamage" | "extraMinusMight",
  /** What is dealing the damage, for Bonus Damage that asks (Ziggs, Short-Fused). */
  dealerId?: CardId,
): number {
  let total = 0;
  for (const ability of state.cards[permanent.cardId]?.abilities ?? []) {
    if (ability.kind !== "passive" || ability.modification.op !== op) continue;
    if (ability.condition?.when === "empowered" && permanent.empowered !== true) continue;
    // Ziggs, Short-Fused — "Abilities of friendly gear": the source of the
    // damage is a gear (R711: a Bomb that has died is still read as one), and
    // a gear is never a spell, so anything it deals is an ability's damage.
    if (
      ability.modification.op === "bonusDamage" &&
      ability.modification.gearAbilities === true &&
      (dealerId === undefined || state.cards[dealerId]?.type !== "gear")
    ) {
      continue;
    }
    total += ability.modification.amount;
  }
  return total;
}

/**
 * Hextech Anomaly — how much [A] a player could pay right now: Power already
 * in the pool, plus one for every rune they could recycle (R416).
 */
function anyPowerAvailable(state: GameState, playerId: PlayerId): number {
  const seat = seatOf(state, playerId);
  const inPool = seat.runePool.buckets.reduce(
    (sum, b) => sum + b.universalPower + Object.values(b.power).reduce((a, n) => a + (n ?? 0), 0),
    0,
  );
  return inPool + seat.runes.length;
}

/**
 * Pays `amount` of [A] the way Bullet Time's resolution does: Power in the
 * pool first, then runes recycled for the rest, exhausted ones first (R416
 * puts no ready requirement on recycling). Undefined when it can't be paid.
 */
function payAnyPower(
  state: GameState,
  playerId: PlayerId,
  amount: number,
): { state: GameState; events: GameEvent[] } | undefined {
  let seat = seatOf(state, playerId);
  let owed = amount;
  for (let k = owed; k > 0; k -= 1) {
    const left = spend(seat.runePool, { energy: 0, power: {}, anyPower: k }, { kind: "activateAbility", inShowdown: state.showdown !== null });
    if (left !== undefined) {
      seat = { ...seat, runePool: left };
      owed -= k;
      break;
    }
  }
  const recyclable = [...seat.runes].sort((a, b) => (state.runes[b]?.exhausted ? 1 : 0) - (state.runes[a]?.exhausted ? 1 : 0));
  if (recyclable.length < owed) return undefined;
  const gone = recyclable.slice(0, owed);
  const runes = { ...state.runes };
  for (const id of gone) delete runes[id];
  seat = { ...seat, runes: seat.runes.filter((id) => !gone.includes(id)), runeDeck: [...seat.runeDeck, ...gone] };
  return {
    state: { ...state, runes, players: { ...state.players, [playerId]: seat } },
    events: gone.map((cardId) => ({ type: "runeRecycled" as const, playerId, cardId })),
  };
}
