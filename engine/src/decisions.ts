import { chainItemCardId } from "./chain.js";
import { cannotBeRevealed } from "./restrictions.js";
import {
  characteristicsOf,
  controllerOf,
  isUnit,
  mightOf,
  tagsOf,
  targetingRestricted,
} from "./layers.js";
import { legendEmpowered, legendExhausted, legendsOf, opponentsOf, sameLocation, seatOf, turnOrderFrom } from "./state.js";
import type {
  CardId,
  CardInstance,
  Cost,
  Domain,
  GameState,
  Keyword,
  Location,
  PlayerId,
} from "./state.js";

/**
 * A choice the engine is waiting on. While one is outstanding nothing else may
 * proceed — R329.2 keeps a chain item Pending until its choices are made, and
 * R320.1 stops items finalizing or resolving in the meantime.
 */
export interface PendingDecision {
  player: PlayerId;
  prompt: DecisionPrompt;
}

export type DecisionPrompt =
  /**
   * R383.3.a — "you may" as the *first* clause makes performing the ability
   * itself optional, decided at finalization. Declining removes it from the
   * chain entirely (R383.3.a.2); it counts as never having triggered.
   */
  | { kind: "confirmOptional"; chainIndex: number }
  /**
   * R355.5 / R402.2 — targets are chosen as the item finalizes, not on
   * resolution. Asked one at a time, because R811.1.d.2.a and cards like
   * Star-Crossed ("a friendly unit *and* an enemy unit") judge each target
   * separately: `index` says which of the ability's filters is being answered.
   */
  | {
      kind: "chooseTargets";
      chainIndex: number;
      index: number;
      remaining: number;
      legal: CardId[];
    }
  /**
   * R117 — the setup Mulligan: set aside up to two cards, draw that many, then
   * recycle the ones set aside. Answering with none is a legal "keep".
   */
  | { kind: "mulligan"; max: number; legal: CardId[] }
  /**
   * "Choose one —" on a triggered ability. Asked *before* its targets, because
   * which targets it wants depends on the arm taken: Rocket Barrage's two want
   * a unit and a gear respectively. `legal` is mode indices, not card ids.
   */
  | { kind: "chooseMode"; chainIndex: number; legal: number[] }
  /**
   * R383.3.b — a triggered ability's base cost that names something to choose:
   * Deceiver's "discard 1 and exhaust me to", Dusk Rose Lab's "kill a unit you
   * control here to". R383.3 has a triggered ability behave like an activated
   * one, so its choices (R355) come first and its costs are paid after them
   * (R357); a trigger is finalized by the engine rather than by an action, so
   * this is where the controller says what pays. R422.1.a: the discarding
   * player chooses the card. Asked only when there is a real choice: a pool of
   * exactly `count` pays without a question. Answered with exactly `count`
   * of `legal` ("any": any number, none included, R355.13).
   */
  | {
      kind: "chooseCost";
      chainIndex: number;
      /** The game action the cost performs on what is chosen. */
      does: "kill" | "exhaust" | "spendBuff" | "returnToHand" | "discard" | "recycle" | "banish";
      count: number | "any";
      legal: CardId[];
    }
  /**
   * R323.12/13 — when more than one showdown or combat is staged, the Turn
   * Player chooses which battlefield opens. Only raised when there is a genuine
   * choice; a single staged battlefield opens without asking.
   */
  | { kind: "chooseStagedBattlefield"; legal: CardId[] }
  /**
   * R431.2.c — a player who Burns Out "Chooses an opponent to gain 1 point".
   * In a Duel the choice has one answer and is never asked; R487 and R488 seat
   * two and three opponents, and then it is a real decision — and one the
   * burning-out player makes, which is why they are its `player`.
   */
  | { kind: "chooseOpponent"; legal: PlayerId[] }
  /**
   * R465.2.c — which unit to assign combat damage to next. The amount is not
   * asked for: c.3 forces exactly lethal and c.4 forbids more while other units
   * are unassigned, so choosing the unit determines the number. Only raised
   * when more than one unit is legally assignable (R465.2.c.7).
   */
  /**
   * A choice made while an effect resolves: Stacked Deck's "put 1 into your
   * hand and recycle the rest", Sabotage's "choose a non-unit card from it".
   * `keep` is how many of `legal` are being asked for.
   */
  | {
      kind: "chooseFromRevealed";
      legal: CardId[];
      keep: number;
      /**
       * R444.2.c — "Players may activate abilities that Add resources with the
       * Reaction keyword at any time that they are instructed to Pay
       * resources." Set when the answer leads straight to a payment: The
       * Harrowing's "you must still pay its Power cost", Last Rites' "you
       * still pay its costs".
       */
      mayFund?: true;
    }
  /**
   * Hard Bargain — "Counter a spell unless its controller pays [2]." Asked of
   * the *opponent*, mid-resolution: R320.1's decisions already name the player
   * they are addressed to, and this is the first card to point one the other
   * way. Answered with the spell to pay for it, or with nothing to decline —
   * the same shape as every other "including none" answer.
   */
  | { kind: "payOrDecline"; cost: Cost; legal: CardId[] }
  /**
   * A choice between named options, asked of whoever the effect names: Party
   * Favors' "each other player chooses Cards or Runes". Answered with one name.
   */
  | {
      kind: "chooseOne";
      legal: string[];
      /**
       * Here to Help — whether to pay the played unit's optional additional
       * cost: the answer leads straight to a payment, so R444.2.c's funding
       * applies while it is asked.
       */
      mayFund?: true;
    }
  /** Fox-Fire — any number of `legal`, their total Might at most `maxMight`. */
  | { kind: "chooseUnitsWithin"; legal: CardId[]; maxMight: number }
  /**
   * R436.1 — a Predict: which of the revealed cards to Recycle. Unlike
   * `chooseFromRevealed` the count is not fixed — "any number" includes none,
   * so an empty answer means "keep them all on top".
   */
  | { kind: "predict"; legal: CardId[] }
  /**
   * R436.1.a — the cards a Predict kept go back on top "in any order".
   * Answered with all of them, top first, because the order is the answer.
   */
  | { kind: "orderPredicted"; legal: CardId[] }
  /**
   * R372 — several replacement effects apply to one event, and "the controller
   * of the object being acted on determines the order the Replacement Effects
   * will apply". `subject` is what was about to happen to; `legal` is the
   * sources to pick from.
   *
   * `kills`: Mordekaiser, Twice Slain — "you may kill a friendly unit to …
   * instead". Answers listed here are not sources but the unit that answer
   * kills to apply the replacement ("none" lets the death stand).
   */
  | { kind: "orderReplacements"; subject: CardId; legal: CardId[]; kills?: CardId[] }
  /**
   * R372 for damage. Answered with *every* source in the order they should
   * apply, because the order changes the number: the rules' example has
   * prevent-then-double landing differently from double-then-prevent.
   */
  | { kind: "orderDamage"; subject: CardId; amount: number; legal: CardId[] }
  | {
      kind: "assignCombatDamage";
      battlefieldId: CardId;
      /** Summed Might still to be assigned. */
      remaining: number;
      legal: CardId[];
      /**
       * Ki Barrier — "Opponents can assign it extra combat damage to kill
       * it": per unit, what may be assigned past lethal to get through its
       * pending prevention. Answered with `perform: true` beside the unit.
       */
      extra?: Record<CardId, number>;
    };

/**
 * R355.5 — what an ability chooses as it finalizes. One filter per target, so
 * "a friendly unit and an enemy unit" is two entries rather than a count: the
 * two are not interchangeable and R811.1.d.2.a judges each separately.
 */
export interface Targeting {
  filters: TargetFilter[];
}

/** What a targeted ability will accept. Deliberately small; grows with cards. */
export interface TargetFilter {
  /**
   * R355.6 — a permanent on the board, an item still on the chain, or a
   * battlefield (Thrill of the Hunt names one as a destination).
   */
  /**
   * A card type, matched against the permanent's own — except `spellOnChain`
   * and `player`, which are different searches entirely.
   *
   * `player` is the one that is not a card at all. R133 makes players Game
   * Objects that effects choose — "Choose an opponent. They score 1 point" —
   * and fifty cards in the pool take one as their subject. `PlayerId` is a
   * `CardId` structurally, so a chosen player travels through the targeting
   * machinery, the prompts and `context.targets` exactly like a card does,
   * and nothing downstream needed widening.
   */
  type:
    | "unit"
    | "gear"
    | "spellOnChain"
    | "battlefield"
    | "player"
    | "location"
    /**
     * Undying Loyalty — "Play a unit … from your trash", whose card text
     * prices the play by which unit it is ("This costs [2] less if you choose
     * a Bird, Cat, Dog, or Poro"). So the unit is chosen as the spell is
     * played (R355.5) rather than on resolution: a unit card in the
     * chooser's own trash, read on printed values (R711). `maxEnergy`,
     * `maxPower` and `anyTag` narrow it.
     */
    | "trashUnit"
    /**
     * Heartening Soul — "ready **a friendly legend**". R355.9.a.4
     * (2026-10-09): "'Legend' refers to a legend in the Legend Zone", and
     * R355.10.g's own example has "Ready a friendly legend" target it. Only
     * Legends answer (R107.4.c: a Game Object, though not a permanent),
     * filtered as `orLegend` filters them: by `controller`, `empowered`,
     * `exhausted` and `ready`.
     */
    | "legend";
  /**
   * Decree of Unity — "Kill an enemy Chaos unit **or gear**". A second card
   * type the same search accepts; everything else on the filter applies to
   * both.
   */
  orType?: "unit" | "gear";
  /**
   * Pack of Wonders — "another friendly gear, unit, **or facedown card**"
   * (Origins errata). R108: a facedown card's presence is public, so it can be
   * chosen, though its face cannot be read; it is named by its id, and only its
   * controller's filter ever offers it.
   */
  orFacedown?: true;
  /**
   * Decree of Unity — "an enemy **Chaos** unit or gear". Printed domains, the
   * same reading `menacedByDomain` takes: nothing in the pool changes a
   * card's domain, and R185.3.b gives a token none at all.
   */
  domain?: Domain;
  /**
   * Switcheroo — "two units **at the same battlefield**". R355.5 makes each
   * choice in turn, so the second is judged against where the first one
   * chosen stands. Names the earlier choice by its position.
   */
  sameLocationAs?: number;
  /**
   * Angle Shot — "Choose a unit and an Equipment **with the same
   * controller**". Judged against the earlier choice at this position.
   */
  sameControllerAs?: number;
  /** Angle Shot — "detach that Equipment **from that unit**": attached to the earlier choice. */
  attachedToChosen?: number;
  /**
   * Public Execution — "Choose a friendly unit. Kill an enemy unit **with
   * less Might than it**." Judged against the earlier choice at this position.
   */
  lessMightThan?: number;
  /**
   * Ride the Wind — "Move a friendly unit". A `location` filter's answer is a
   * destination, and R446.1 makes a Move a change of position, so the place
   * the unit already stands is no destination at all. Names the unit by its
   * position among the choices.
   */
  notLocationOf?: number;
  /**
   * R133.8 — one of the subject's tags. R150's Equipment tag is what
   * [Weaponmaster] chooses by (R821.1.c); "a friendly Mech" is the other
   * shape. Read through the layers, so a copy is chosen by what it copied.
   */
  tag?: string;
  /**
   * Relative to the ability's controller. On a `player` filter it reads as the
   * player themselves (`friendly`) or an opponent (`enemy`); omitted, either.
   */
  controller?: "enemy" | "friendly";
  /** `base`: Rocket Barrage — "Deal 4 to a unit **in a base**" (any player's). */
  location?: "battlefield" | "base";
  /**
   * Bard, Mercurial — "to an **open** battlefield". Read the way Sneaky
   * Deckhand's play permission reads it (play.ts): one nobody controls.
   */
  open?: true;
  /**
   * Demon Shade — "Move it to an **open** battlefield", read to the letter of
   * R170.11.c ("unoccupied and uncontrolled"): with `open`, a battlefield
   * that also has no unit standing at it (R170.11.a). `open` alone keeps the
   * reading the older cards were built on.
   */
  unoccupied?: true;
  /**
   * Siren's Song — "an enemy unit **that moved this turn**": it has made at
   * least one Move since the turn began (`PermanentState.movesThisTurn`,
   * counted as the move is reported, R420 and R144 alike). A Recall is not a
   * Move (R456).
   */
  movedThisTurn?: true;
  /**
   * "*another* friendly unit" — Pit Rookie, First Mate. R355.5 never excludes
   * the source by default, so the word "another" is what turns this on.
   */
  excludeSource?: true;
  /**
   * Star Spring — "they may move *another* unit they control here". The
   * source is the battlefield, so "another" means other than the unit whose
   * play triggered this: the inciting event's subject.
   */
  excludeEventSubject?: true;
  /** Gust — "a unit at a battlefield with 3 [M] or less". */
  maxMight?: number;
  /** Evelynn, Entrancing — "an enemy unit at a *different* location". */
  awayFromSource?: true;
  /** Abandoned Hall — "a unit they control **here**". */
  atSource?: true;
  /**
   * Deceiver — "play a Reflection token there. It becomes a copy of another
   * unit **there**." "There" is the battlefield the inciting event named, not
   * the source's own location: the source is a Legend, and R107.4.b makes the
   * Legend Zone no location at all. Kept apart from `atSource` because for a
   * unit watching a score elsewhere the two genuinely differ.
   */
  atEventLocation?: true;
  /** Defy — "a spell that costs no more than [4] and no more than [A]". */
  maxEnergy?: number;
  maxPower?: number;
  /**
   * Hush — "a spell with Power cost [A][A] **or more**". A `spellOnChain`
   * narrowing, the floor to `maxPower`'s ceiling: the spell's Power pips of
   * every Domain, [A] included, read where `maxPower` reads them.
   */
  minPower?: number;
  /**
   * Shadow's Call — "Choose a friendly unit **without [Temporary]**". Read
   * through the layers like every other characteristic, so a unit that was
   * *given* [Temporary] this turn stops qualifying.
   */
  withoutKeyword?: Keyword;
  /**
   * Command: Attack — "a friendly gear **with [Deploy]**". R830.3
   * (2026-10-09): having the keyword is a characteristic other effects may
   * check, so it is read through the layers like `withoutKeyword`.
   */
  withKeyword?: Keyword;
  /**
   * Unforgiven — "Move a friendly unit **to or from its base**": a unit at a
   * battlefield may only be sent to its base, and one at base only to a
   * battlefield. The index is the unit being moved.
   */
  toOrFromBaseOf?: number;
  /** Ocean Drake — "a **non-Dragon** unit". */
  notTag?: string;
  /** Zed, Without a Sound — "a **Shadow Clone** you control": by name. */
  named?: string;
  /** A `location` choice that may name any player's base, not only the chooser's. */
  anyBase?: true;
  /** The List — "a unit with **the named tag**": the tag stored on the source. */
  sourceNamedTag?: true;
  /** Voidreaver — "an **exhausted** friendly unit". */
  exhausted?: true;
  /** Wildclaw Shaman — a unit with a buff to spend (R426.1.b, R702). */
  buffed?: true;
  /** Forgotten Signpost — a unit that can be exhausted to pay for it. */
  ready?: true;
  /** Resonating Strike — "a unit … at a **different** location" from the earlier choice. */
  notAt?: number;
  /** Shady Spectacles — "choose **another** friendly unit" than the earlier choice. */
  notChosen?: number;
  /** Bottled Constellation — "3 other friendly units": none of the earlier choices. */
  distinct?: true;
  /**
   * Falling Star — "Deal 3 to a unit. Deal 3 to a unit." Two instructions,
   * each with a choice of its own, and nothing in R355.5 to R355.9 stops the
   * second naming what the first named: R355.9's requirements for a valid
   * target are about the object, not about the other choices. Cards that
   * want two different objects say so ("another", "other", "two units"), and
   * one choice of several objects stays several objects. This marks the
   * choice that belongs to a separate instruction, so it may be an object an
   * earlier choice already took.
   */
  again?: true;
  /**
   * Ambessa, Respected and Feared — "an enemy unit here **with less Might
   * than me**": compared with the source's Might as the choice is made.
   */
  weakerThanSource?: true;
  /** Grandmaster at Arms — "a **detached** Equipment" (false) or "an **attached** Equipment" (true). */
  attached?: boolean;
  /**
   * Strike Down — "Choose an **equipped** friendly unit": one with at least
   * one Equipment attached to it (R150, R718).
   */
  equipped?: true;
  /**
   * Thwonk! — "Stun an **attacking** unit"; Rogue Assassin — "move a friendly
   * unit **in a showdown**". R323.2 hands out the designations during a
   * cleanup, so this reads the one a unit is wearing right now rather than
   * asking whether a combat exists somewhere.
   */
  designation?: "attacker" | "defender" | "either";
  /**
   * Akali, Deadly Weapon — "a unit at a battlefield I moved **to or from**".
   * Neither endpoint is where the source is by the time the ability resolves:
   * it is standing at the destination, and "or from" reaches back to a
   * battlefield it has already left.
   */
  atMoveEndpoint?: true;
  /**
   * Shuriken Flip — "Deal 2 to **up to one** enemy unit". R355.8 wants valid
   * choices for everything asked for, and this asks for something that may be
   * nothing — so the filter still occupies its position and `NO_TARGET`
   * answers it. Keeping the position is what lets `targetIndex` stay a fixed
   * number: an effect whose target was declined reads a card that is nowhere,
   * which every effect already treats as nothing to do.
   */
  optional?: true;
  /**
   * Moonfall — "Choose a battlefield **where you have units**". A battlefield
   * filter rather than a unit one: what is being chosen is the place, and the
   * units standing there are the condition on it.
   */
  withYourUnits?: true;
  /**
   * Cataclysm — "Move a friendly unit to an **occupied enemy battlefield**".
   * A battlefield filter: an opponent of the chooser controls it (R190) and a
   * unit stands there (R170.11.a), the reading `occupiedEnemyBattlefield`
   * takes for a play permission (play.ts). An uncontrolled battlefield is
   * nobody's, so it is no enemy one.
   */
  occupiedEnemy?: true;
  /**
   * Swift Scout — "a Teemo unit you own … from your Champion Zone **or the
   * board**". R108.3.d's Champion Zone is not the board, so the card waiting
   * there is offered beside the permanents that match. Only the chooser's own
   * zone: nothing in the pool reaches into an opponent's.
   */
  orChampionZone?: true;
  /**
   * Not So Fast — "Counter an enemy spell **or ability**". R123 makes an
   * ability on the chain a Game Object of its own, so a `spellOnChain` search
   * widened to triggered abilities as well. One is named by its source's id —
   * the only name a chain item has — and R355.9.c keeps it a separate object
   * from that source.
   */
  orAbility?: true;
  /**
   * Not So Fast — "…that **chooses a friendly unit or gear**". A `spellOnChain`
   * narrowing: the item's own R355 choices include a permanent of one of
   * these types that the chooser controls. A trigger whose object was named
   * by its condition rather than chosen (`targetsSubject`, `targetsSource`)
   * chooses nothing.
   */
  choosesFriendly?: ("unit" | "gear")[];
  /**
   * Decree of Focus — "a friendly unit that's **in combat with an enemy Fury
   * unit or that's being chosen by an enemy Fury spell**". R323.2's
   * designations say who is in the combat; the chain says who is being chosen.
   * Domains are read as printed (R711 for the spell; the unit's are not
   * something any card in the pool changes).
   */
  menacedByDomain?: Domain;
  /**
   * Repulse — "Counter an enemy spell or ability **that chooses it and no
   * other friendly unit**". A `spellOnChain` narrowing relative to an earlier
   * choice: the item's own R355 choices include the unit chosen at this index,
   * and no other unit its controller controls. A trigger whose object was
   * named by its condition (`targetsSubject`, `targetsSource`) chooses nothing.
   */
  choosesOnlyFriendlyAt?: number;
  /**
   * Stalking Wolf, Starhound — "a **Bird, Cat, Dog, or Poro** you control":
   * any one of several tags (R133.8), read through the layers like `tag`.
   */
  anyTag?: string[];
  /**
   * Sacrifice — "kill a friendly **[Mighty]** unit": R708's Might 5 or more,
   * asked of current Might (R710).
   */
  minMight?: number;
  /**
   * Noxian Demolitionist — "a gear with Energy cost no more than **my
   * Might**": the printed cost (R711), against the source's current Might.
   */
  maxEnergySourceMight?: true;
  /**
   * Profiteer — "disempower something" (`true`: it must be Empowered for
   * R442 to do anything). R107.4.c puts a Legend's status on its player.
   */
  empowered?: boolean;
  /**
   * Profiteer — "a **legend**, unit, or gear". R107.4.c makes the Champion
   * Legend a Game Object that can be chosen, though it is not a permanent:
   * the seated players' Legends are offered beside the permanents, filtered by
   * `controller` and `empowered` only.
   */
  orLegend?: true;
  /**
   * Jayce, Brilliant Inventor — "ready **something** … that's exhausted". A
   * rune is a Game Object on the board (R107.2, R161) and can be exhausted,
   * so it is "something" beside units, gear and Legends. Runes are filtered
   * by `controller`, `exhausted` and `ready` only. One rune is offered per
   * player, Domain and state: a player's runes of one Domain in one state are
   * interchangeable, so naming each would only repeat the same choice.
   */
  orRune?: true;
}

/** What an optional filter is answered with when it is declined. */
export const NO_TARGET = "none";

export function legalTargets(
  state: GameState,
  controller: PlayerId,
  filter: TargetFilter,
  /** The ability's source, for the filters that are relative to it. */
  sourceId?: CardId,
  /** Where the inciting event happened, for the filters that say "there". */
  eventLocation?: Location,
  /** Both ends of the move that incited this, for "to or from". */
  moveEndpoints?: readonly Location[],
  /** The card(s) the inciting event was about, for "another" than that. */
  eventSubjects?: readonly CardId[],
  /**
   * R355.5 — what this ability has already chosen, in order, for the filters
   * that are relative to an earlier choice (`sameLocationAs`, `notLocationOf`).
   */
  chosenSoFar?: readonly CardId[],
): CardId[] {
  const found = [
    ...legalSubjects(
      state,
      controller,
      filter,
      sourceId,
      eventLocation,
      moveEndpoints,
    ),
    ...(filter.orFacedown === true ? ownFacedown(state, controller) : []),
  ]
    .filter((id) => !(filter.excludeEventSubject === true && (eventSubjects ?? []).includes(id)))
    .filter((id) => relativeToEarlier(state, filter, id, chosenSoFar ?? []));
  // R355.8 — declining is one of the valid choices, so it belongs in the list
  // the prompt offers rather than being a separate question.
  return filter.optional === true ? [...found, NO_TARGET] : found;
}

/**
 * Pack of Wonders — the facedown cards `controller` may choose. R421.4 makes
 * the reveal a prerequisite of a facedown card changing zones, so one that
 * cannot be revealed where it is (Noxus Saboteur) cannot be chosen to leave.
 */
function ownFacedown(state: GameState, controller: PlayerId): CardId[] {
  const zones = Object.keys(state.facedown ?? {});
  for (const id of Object.keys(state.facedownExtra ?? {})) {
    if (!zones.includes(id)) zones.push(id);
  }
  return zones
    .filter((battlefieldId) => !cannotBeRevealed(state, controller, battlefieldId))
    .flatMap((battlefieldId) => [state.facedown?.[battlefieldId], ...(state.facedownExtra?.[battlefieldId] ?? [])])
    .filter((entry) => entry !== undefined && entry.controller === controller)
    .map((entry) => entry!.cardId);
}

/**
 * The half of a filter that is about an earlier choice rather than the board.
 * With the earlier choice not yet made — `legalActions` enumerating the first
 * position — nothing is known to rule a candidate out.
 */
function relativeToEarlier(
  state: GameState,
  filter: TargetFilter,
  id: CardId,
  chosen: readonly CardId[],
): boolean {
  const whereIs = (index: number | undefined): Location | undefined => {
    if (index === undefined) return undefined;
    const earlier = chosen[index];
    if (earlier === undefined) return undefined;
    // Dragon's Rage — "at its destination": an earlier choice that is a place
    // (a battlefield, or a base named by its player) rather than a unit.
    if (state.battlefields[earlier] !== undefined) return { kind: "battlefield", id: earlier };
    if (state.players[earlier as PlayerId] !== undefined) return { kind: "base", player: earlier as PlayerId };
    return state.permanents[earlier]?.location;
  };
  if (filter.sameLocationAs !== undefined) {
    const there = whereIs(filter.sameLocationAs);
    const here = state.permanents[id]?.location;
    if (chosen[filter.sameLocationAs] !== undefined) {
      if (there === undefined || here === undefined) return false;
      if (!sameLocation(there, here)) return false;
    }
  }
  if (filter.choosesOnlyFriendlyAt !== undefined) {
    const unit = chosen[filter.choosesOnlyFriendlyAt];
    if (unit !== undefined) {
      const item = state.chain.find((each) => chainItemCardId(each) === id);
      if (item === undefined) return false;
      const picks =
        item.kind === "trigger" && (item.ability.targetsSubject === true || item.ability.targetsSource === true)
          ? []
          : item.targets;
      if (!picks.includes(unit)) return false;
      const side = controllerOf(state, unit);
      const others = picks.filter(
        (pick) =>
          pick !== unit &&
          state.permanents[pick] !== undefined &&
          isUnit(state, pick) &&
          controllerOf(state, pick) === side,
      );
      if (others.length > 0) return false;
    }
  }
  if (filter.sameControllerAs !== undefined) {
    const earlier = chosen[filter.sameControllerAs];
    if (earlier !== undefined && state.permanents[earlier] !== undefined) {
      if (controllerOf(state, earlier) !== controllerOf(state, id)) return false;
    }
  }
  if (filter.attachedToChosen !== undefined) {
    const earlier = chosen[filter.attachedToChosen];
    if (earlier !== undefined && state.permanents[id]?.attachedTo !== earlier) return false;
  }
  // Public Execution — "with less Might than it": both read through the
  // layers as they stand (R355.9.b), and again on resolution (R359.3.e.2).
  if (filter.lessMightThan !== undefined) {
    const earlier = chosen[filter.lessMightThan];
    if (earlier !== undefined) {
      if (state.permanents[earlier] === undefined) return false;
      if (mightOf(state, id) >= mightOf(state, earlier)) return false;
    }
  }
  if (filter.notChosen !== undefined && chosen[filter.notChosen] === id) return false;
  // Bottled Constellation — "kill 3 other friendly units and/or gear": three
  // different ones, so none of the earlier choices again.
  if (filter.distinct === true && chosen.includes(id)) return false;
  if (filter.notAt !== undefined && chosen[filter.notAt] !== undefined) {
    const there = whereIs(filter.notAt);
    const here = state.permanents[id]?.location;
    if (there !== undefined && here !== undefined && sameLocation(there, here)) return false;
  }
  if (filter.toOrFromBaseOf !== undefined) {
    const unit = chosen[filter.toOrFromBaseOf];
    const from = unit === undefined ? undefined : state.permanents[unit]?.location;
    if (from !== undefined) {
      const atBattlefield = from.kind === "battlefield";
      if (atBattlefield ? id !== controllerOf(state, unit!) : state.battlefields[id] === undefined) return false;
    }
  }
  if (filter.notLocationOf !== undefined) {
    const there = whereIs(filter.notLocationOf);
    const unit = chosen[filter.notLocationOf];
    if (there !== undefined && unit !== undefined) {
      const destination = locationNamedBy(state, id, controllerOf(state, unit));
      if (destination !== undefined && sameLocation(there, destination)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * What a `location` answer names. A battlefield is itself; a seated player
 * stands for their base, which is the only way a place with no object of its
 * own can be chosen at all. "Its base" is the mover's, so the player is read
 * as the base of whoever `mover` is (R454's base, R446.1's move).
 */
export function locationNamedBy(
  state: GameState,
  id: CardId,
  mover: PlayerId,
): Location | undefined {
  if (state.battlefields[id] !== undefined) return { kind: "battlefield", id };
  if (id === mover) return { kind: "base", player: mover };
  return undefined;
}

function legalSubjects(
  state: GameState,
  controller: PlayerId,
  filter: TargetFilter,
  sourceId?: CardId,
  eventLocation?: Location,
  moveEndpoints?: readonly Location[],
): CardId[] {
  // A spell on the chain is not a permanent, so it is a different search: only
  // the controller filter means anything for one.
  if (filter.type === "spellOnChain") {
    return state.chain
      .filter((item) => {
        if (item.kind !== "spell" && !(item.kind === "trigger" && filter.orAbility === true)) {
          return false;
        }
        if (filter.controller === "enemy" && item.controller === controller) {
          return false;
        }
        if (filter.controller === "friendly" && item.controller !== controller) {
          return false;
        }
        if (filter.choosesFriendly !== undefined) {
          const chosen =
            item.kind === "trigger" &&
            (item.ability.targetsSubject === true ||
              item.ability.targetsSource === true)
              ? []
              : item.targets;
          const hits = chosen.some((targetId) => {
            if (state.permanents[targetId] === undefined) return false;
            const type = state.cards[targetId]?.type;
            // A unit gear (Lady of Clockwork) is a friendly unit as well.
            const asUnit = filter.choosesFriendly!.includes("unit") && isUnit(state, targetId);
            return (
              (asUnit || ((type === "unit" || type === "gear") && filter.choosesFriendly!.includes(type))) &&
              controllerOf(state, targetId) === controller
            );
          });
          if (!hits) return false;
        }
        return true;
      })
      .filter((item) => {
        // Defy's ceilings, read from the card's current cost (R356.1.c keeps
        // "base cost" separate, and Defy asks what it *costs*).
        const cost = characteristicsOf(state, chainItemCardId(item)).cost;
        if (filter.maxEnergy !== undefined && cost.energy > filter.maxEnergy) {
          return false;
        }
        if (filter.maxPower !== undefined || filter.minPower !== undefined) {
          const power =
            cost.anyPower +
            Object.values(cost.power).reduce((sum, n) => sum + n, 0);
          if (filter.maxPower !== undefined && power > filter.maxPower) return false;
          if (filter.minPower !== undefined && power < filter.minPower) return false;
        }
        return true;
      })
      .map((item) => chainItemCardId(item));
  }

  // R355.9.a.4 (2026-10-09) — a legend in a Legend Zone, and nothing else.
  if (filter.type === "legend") {
    return legendsFor(state, controller, { ...filter, orLegend: true });
  }

  // R446.1 — a destination for a Move: the chooser's own base, named by the
  // chooser, or any battlefield. R447.2.c's recall covers one it cannot enter.
  if (filter.type === "location") {
    // Blast Cone, Void Assault — moving an *enemy* unit, whose base is its
    // controller's: every player names their own base.
    if (filter.anyBase === true) return [...turnOrderFrom(state, controller), ...state.battlefieldOrder];
    return [controller, ...state.battlefieldOrder];
  }

  // Not a search over permanents: the two players are simply there.
  if (filter.type === "player") {
    // R483.2.b — "the number of opponents" is a property of the mode, so
    // "enemy" is a list. In a Duel it holds one, which is why this used to
    // read as a flip.
    if (filter.controller === "friendly") return [controller];
    if (filter.controller === "enemy") return opponentsOf(state, controller);
    return turnOrderFrom(state, controller);
  }

  // Undying Loyalty — a unit card in the chooser's trash, on printed values.
  if (filter.type === "trashUnit") {
    return seatOf(state, controller).trash.filter((cardId) => {
      const card = state.cards[cardId];
      if (card?.type !== "unit") return false;
      if (filter.maxEnergy !== undefined && card.cost.energy > filter.maxEnergy) return false;
      if (filter.maxPower !== undefined) {
        const pips = card.cost.anyPower + Object.values(card.cost.power).reduce((sum, n) => sum + (n ?? 0), 0);
        if (pips > filter.maxPower) return false;
      }
      if (filter.anyTag !== undefined && !(card.tags ?? []).some((tag) => filter.anyTag!.includes(tag))) return false;
      return true;
    });
  }

  if (filter.type === "battlefield") {
    return state.battlefieldOrder.filter((battlefieldId) => {
      const its = state.battlefields[battlefieldId]?.controller;
      if (filter.controller === "friendly" && its !== controller) return false;
      if (filter.controller === "enemy" && its === controller) return false;
      if (filter.open === true && its != null) return false;
      // R170.11.a — occupied means a unit is present there.
      if (
        filter.unoccupied === true &&
        Object.values(state.permanents).some(
          (permanent) =>
            isUnit(state, permanent.cardId) &&
            sameLocation(permanent.location, { kind: "battlefield", id: battlefieldId }),
        )
      ) {
        return false;
      }
      // Cataclysm — "an occupied enemy battlefield": an opponent's, with a
      // unit present (R170.11.a), whoever's unit it is.
      if (filter.occupiedEnemy === true) {
        if (its == null || its === controller) return false;
        const spot: Location = { kind: "battlefield", id: battlefieldId };
        const occupied = Object.values(state.permanents).some(
          (permanent) => isUnit(state, permanent.cardId) && sameLocation(permanent.location, spot),
        );
        if (!occupied) return false;
      }
      // "…where you have units" — R190.4.a's control is a different question
      // from simply standing there, and this asks the second one.
      if (filter.withYourUnits === true) {
        const here: Location = { kind: "battlefield", id: battlefieldId };
        const mine = Object.values(state.permanents).some(
          (permanent) =>
            isUnit(state, permanent.cardId) &&
            sameLocation(permanent.location, here) &&
            controllerOf(state, permanent.cardId) === controller,
        );
        if (!mine) return false;
      }
      return true;
    });
  }

  // A battlefield is not a permanent, but its "here" is itself: Emperor's
  // Dais's "a unit you control here" means the units standing on the Dais.
  const here: Location | undefined =
    sourceId === undefined
      ? undefined
      : (state.permanents[sourceId]?.location ??
        (state.battlefields[sourceId] !== undefined ? { kind: "battlefield", id: sourceId } : undefined));

  // R108.3.d — the chosen champion, if it is still waiting in its zone. R711
  // leaves it on printed values, so its printed type and tags are what match.
  const waiting = filter.orChampionZone === true
    ? seatOf(state, controller).champion
    : null;
  // Decree of Unity's "unit or gear" — either type answers the same search.
  // R178.3 — a card with two types answers to either.
  const typeMatches = (card: CardInstance | undefined): boolean =>
    card?.type === filter.type ||
    card?.alsoType === filter.type ||
    (filter.orType !== undefined && (card?.type === filter.orType || card?.alsoType === filter.orType));
  const champion =
    waiting !== null &&
    filter.controller !== "enemy" &&
    typeMatches(state.cards[waiting]) &&
    (filter.tag === undefined ||
      (state.cards[waiting]?.tags ?? []).includes(filter.tag))
      ? [waiting]
      : [];

  return [...Object.values(state.permanents)
    .filter((permanent) => {
      if (
        !typeMatches(state.cards[permanent.cardId]) &&
        // Lady of Clockwork — a gear that is a unit as well answers "a unit".
        !((filter.type === "unit" || filter.orType === "unit") && isUnit(state, permanent.cardId))
      ) {
        return false;
      }
      if (
        filter.domain !== undefined &&
        !(state.cards[permanent.cardId]?.domains ?? []).includes(filter.domain)
      ) {
        return false;
      }
      // "I can't be chosen by enemy spells and abilities" (R355.5).
      if (targetingRestricted(state, permanent.cardId, controller)) return false;
      // R133.8 — a tag the card carries, or currently copies.
      if (
        filter.tag !== undefined &&
        !tagsOf(state, permanent.cardId).includes(filter.tag)
      ) {
        return false;
      }
      if (filter.excludeSource === true && permanent.cardId === sourceId) {
        return false;
      }

      const its = controllerOf(state, permanent.cardId);
      if (filter.controller === "enemy" && its === controller) return false;
      if (filter.controller === "friendly" && its !== controller) return false;
      if (
        filter.location === "battlefield" &&
        permanent.location.kind !== "battlefield"
      ) {
        return false;
      }
      if (filter.location === "base" && permanent.location.kind !== "base") return false;
      // Pickpocket — "a gear with Energy cost no more than [1]": the printed
      // cost, which a token's is zero of (R185.3.a.1).
      if (filter.maxEnergy !== undefined && (state.cards[permanent.cardId]?.cost.energy ?? 0) > filter.maxEnergy) {
        return false;
      }
      // Read through the layers: Gust asks what a unit's Might *is*, which an
      // anthem or a buff has already had its say in (R477.3).
      if (
        filter.maxMight !== undefined &&
        mightOf(state, permanent.cardId) > filter.maxMight
      ) {
        return false;
      }
      if (filter.notTag !== undefined && (state.cards[permanent.cardId]?.tags ?? []).includes(filter.notTag)) return false;
      if (filter.weakerThanSource === true) {
        if (sourceId === undefined || state.permanents[sourceId] === undefined) return false;
        if (mightOf(state, permanent.cardId) >= mightOf(state, sourceId)) return false;
      }
      if (filter.named !== undefined && state.cards[permanent.cardId]?.name !== filter.named) return false;
      if (filter.anyTag !== undefined && !tagsOf(state, permanent.cardId).some((tag) => filter.anyTag!.includes(tag))) return false;
      if (filter.minMight !== undefined && mightOf(state, permanent.cardId) < filter.minMight) return false;
      if (filter.maxEnergySourceMight === true) {
        if (sourceId === undefined || state.permanents[sourceId] === undefined) return false;
        if ((state.cards[permanent.cardId]?.cost.energy ?? 0) > mightOf(state, sourceId)) return false;
      }
      if (filter.empowered !== undefined && (permanent.empowered === true) !== filter.empowered) return false;
      if (filter.sourceNamedTag === true) {
        const tag = sourceId === undefined ? undefined : state.permanents[sourceId]?.namedTag;
        if (tag === undefined || !(state.cards[permanent.cardId]?.tags ?? []).includes(tag)) return false;
      }
      if (filter.exhausted === true && !permanent.exhausted) return false;
      if (filter.movedThisTurn === true && (permanent.movesThisTurn ?? 0) === 0) return false;
      if (filter.buffed === true && permanent.buffed !== true) return false;
      if (filter.ready === true && permanent.exhausted) return false;
      if (filter.attached !== undefined && (permanent.attachedTo !== undefined) !== filter.attached) return false;
      if (
        filter.equipped === true &&
        !Object.values(state.permanents).some(
          (other) => other.attachedTo === permanent.cardId && tagsOf(state, other.cardId).includes("Equipment"),
        )
      ) {
        return false;
      }
      // "…without [Temporary]" — asked of the current keywords, not printed.
      if (
        filter.withoutKeyword !== undefined &&
        characteristicsOf(state, permanent.cardId).keywords.includes(
          filter.withoutKeyword,
        )
      ) {
        return false;
      }
      if (
        filter.withKeyword !== undefined &&
        !characteristicsOf(state, permanent.cardId).keywords.includes(filter.withKeyword)
      ) {
        return false;
      }
      // A source that is nowhere has no location to differ from, so nothing
      // qualifies rather than everything.
      if (filter.awayFromSource === true) {
        if (here === undefined) return false;
        if (sameLocation(here, permanent.location)) return false;
      }
      if (filter.atSource === true) {
        if (here === undefined) return false;
        if (!sameLocation(here, permanent.location)) return false;
      }
      // "…another unit *there*". With no event location in hand nothing
      // qualifies, the same reading `atSource` takes for a source that is
      // nowhere.
      if (filter.atEventLocation === true) {
        if (eventLocation === undefined) return false;
        if (!sameLocation(eventLocation, permanent.location)) return false;
      }
      // "…at a battlefield I moved to or from" — either end will do.
      if (filter.atMoveEndpoint === true) {
        if (moveEndpoints === undefined) return false;
        if (!moveEndpoints.some((end) => sameLocation(end, permanent.location))) {
          return false;
        }
      }
      if (filter.menacedByDomain !== undefined) {
        const domain = filter.menacedByDomain;
        const enemyOf = (id: CardId): boolean => controllerOf(state, id) !== its;
        // "in combat with an enemy [domain] unit" — both wearing R323.2's
        // designations at the same battlefield.
        const inCombatWith =
          permanent.designation !== undefined &&
          Object.values(state.permanents).some(
            (other) =>
              other.designation !== undefined &&
              other.designation !== permanent.designation &&
              sameLocation(other.location, permanent.location) &&
              enemyOf(other.cardId) &&
              (state.cards[other.cardId]?.domains ?? []).includes(domain),
          );
        // "being chosen by an enemy [domain] spell" — a spell on the chain
        // whose choices include it.
        const chosenBy = state.chain.some(
          (item) =>
            item.kind === "spell" &&
            item.controller !== its &&
            item.targets.includes(permanent.cardId) &&
            (state.cards[item.cardId]?.domains ?? []).includes(domain),
        );
        if (!inCombatWith && !chosenBy) return false;
      }
      // R323.2's designations, read off the permanent: a unit is attacking
      // because it is wearing the designation, not because a combat exists.
      if (filter.designation !== undefined) {
        const worn = permanent.designation;
        if (worn === undefined) return false;
        if (filter.designation !== "either" && worn !== filter.designation) {
          return false;
        }
      }
      return true;
    })
    .map((permanent) => permanent.cardId), ...champion, ...legendsFor(state, controller, filter), ...runesFor(state, controller, filter)];
}

/** Jayce, Brilliant Inventor — the runes an `orRune` filter also offers. */
function runesFor(state: GameState, controller: PlayerId, filter: TargetFilter): CardId[] {
  if (filter.orRune !== true) return [];
  return turnOrderFrom(state, controller).flatMap((playerId) => {
    const seat = state.players[playerId];
    if (seat === undefined) return [];
    if (filter.controller === "friendly" && playerId !== controller) return [];
    if (filter.controller === "enemy" && playerId === controller) return [];
    const seen = new Set<string>();
    return seat.runes.filter((runeId) => {
      const rune = state.runes[runeId];
      if (rune === undefined) return false;
      if (filter.exhausted === true && !rune.exhausted) return false;
      if (filter.ready === true && rune.exhausted) return false;
      const alike = `${rune.domain}:${rune.exhausted}`;
      if (seen.has(alike)) return false;
      seen.add(alike);
      return true;
    });
  });
}

/** Profiteer — the Champion Legends an `orLegend` filter also offers (R107.4.c). */
function legendsFor(state: GameState, controller: PlayerId, filter: TargetFilter): CardId[] {
  if (filter.orLegend !== true) return [];
  return turnOrderFrom(state, controller).flatMap((playerId) => {
    if (filter.controller === "friendly" && playerId !== controller) return [];
    if (filter.controller === "enemy" && playerId === controller) return [];
    // Every legend in that Legend Zone, one Neeko added included (R107.4.d.1,
    // 2026-10-09), each with its own statuses.
    return legendsOf(state, playerId).filter((legendId) => {
      if (filter.empowered !== undefined && legendEmpowered(state, legendId) !== filter.empowered) return false;
      if (filter.exhausted === true && !legendExhausted(state, legendId)) return false;
      if (filter.ready === true && legendExhausted(state, legendId)) return false;
      return true;
    });
  });
}
