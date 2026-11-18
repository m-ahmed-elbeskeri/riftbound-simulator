import { endUnitGearsOf, execute, goldBonus, leftBoardEvents, modeOf, shiftTargets } from "./abilities.js";
import type { AbilityCost, ActivatedAbility, Effect, EffectContext } from "./abilities.js";
import {
  FREE,
  addCosts,
  addEnergy as creditEnergy,
  addPower as creditPower,
  addUniversalPower as creditUniversalPower,
  spend,
} from "./cost.js";
import type { ChainItem } from "./chain.js";
import {
  additionalCostsOf,
  choicePoolFor,
  chosenCostReduction,
  legendSpellCost,
  paysAnyAmountOfPower,
  nonResourceCostsOf,
  repeatCostsOf,
  consumeDiscount,
  discountAbilityCost,
  gearAbilityTally,
  optionalDiscountReaches,
  discountChoiceReaches,
  timingGrantsFor,
  totalCostOf,
} from "./costing.js";
import { spendWhatItCan } from "./pay-now.js";
import { killUnits } from "./combat.js";
import { enterBoard } from "./enter.js";
import { forgetDeparted, forgetObjects } from "./leave.js";
import type { GameEvent } from "./events.js";
import { exhaustedTogether } from "./events.js";
import { legendExhausted, legendSeat, legendsIn, legendEmpowered, nextInTurnOrder, ownerOf, permanentsAt, playedBy, sameLocation, seatOf, withLegendStatus } from "./state.js";
import type {
  BattlefieldState,
  CardId,
  Cost,
  GameState,
  Location,
  PlayerId,
  PlayerState,
  PlaySource,
} from "./state.js";
import {
  chainExists,
  chainItemCardId,
  newestItem,
  leaveChain,
  sourceLocationOf,
} from "./chain.js";
import {
  abilitiesOf,
  characteristicsOf,
  controllerOf,
  isUnit,
  keywordsOf,
  mightOf,
  movementRestricted,
  deflectIgnoredFor,
} from "./layers.js";
import { holds as conditionHolds } from "./conditions.js";
import { banishedInsteadOfTrash, intoTrash } from "./trash.js";
import { hiddenBattlefieldOf, leaveZone, playZonesFor } from "./zones.js";
import { entersReady } from "./replacements.js";
import { legalTargets, NO_TARGET } from "./decisions.js";
import type { PendingDecision, TargetFilter } from "./decisions.js";
import {
  applyCombatAssignment,
  applyDamageOrder,
  applyMulligan,
  applyReplacementOrder,
  applyResumeAnswer,
  applyStagedShowdown,
  park,
  beginTurn,
  enqueue,
  enqueueNext,
  runTasks,
} from "./tasks.js";
import { passFocus as runPassFocus,
  closedToOutsiders,
} from "./showdown.js";
import { withMightSeen } from "./mighty.js";
import { gearPlayLocations, isValidPlayLocation, nextUnitAnywhere, playedWithReactionTiming } from "./play.js";
import { cannotPlay } from "./restrictions.js";
import { concede } from "./concede.js";
import {
  atHiddenBattlefield,
  hide as runHide,
  leftHiddenBattlefield,
  narrowToHiddenBattlefield,
} from "./hidden.js";
import { showOffChoices, snapshotShownOff } from "./show-off.js";
import type { ShownOff } from "./state.js";


export type Action =
  | { type: "drawCard"; playerId: PlayerId }
  | {
      type: "playUnitFromHand";
      playerId: PlayerId;
      cardId: CardId;
      destination?: Location;
      /** R355.1.a — the choice of whether to pay an optional additional cost. */
      payOptional?: boolean;
      /**
       * Which of `playZonesFor`'s ways of playing this card is being used.
       * A unit or gear has more than one only when a permission adds one
       * (Jayce, Man of Progress); absent is the ordinary play.
       */
      playFrom?: number;
      /**
       * R355.1 — what each cost that names something chose. One entry per
       * choosing cost, in `choosingCostsOf`'s order; "kill any number of
       * friendly units" is answered with a list, "discard 1" with one card.
       */
      costChoices?: CardId[][];
      /**
       * R832.1.c (2026-10-09) — [Show Off]: the card revealed from hand or
       * the friendly object picked on the board as this is played. Absent is
       * choosing not to show off ("you may"). See show-off.ts.
       */
      showOff?: CardId;
      /**
       * R355.1 — Orianna, Mechanical Marvel's "you may pay [1][A] less to
       * play a gear": set to pass the discount up (and keep a once-each-turn
       * one for later). Absent takes it. Offered only where such a discount
       * reaches the card (`optionalDiscountReaches`).
       */
      declineDiscount?: true;
      /**
       * R355.1.a — Ezreal, Prodigy's "optional additional costs you pay cost
       * [1] or [A] less": set to take the [A] off, absent the [1]. Offered
       * only where an optional cost this play pays has both
       * (`discountChoiceReaches`).
       */
      discountPower?: true;
      /**
       * R355.10.g (2026-10-09) — the legend that pays an "exhaust your
       * legend" cost of this play, for a player with more than one (Neeko,
       * Blending In). Absent, the first ready one pays (the Champion Legend).
       */
      exhaustLegend?: CardId;
    }
  | {
      type: "standardMove";
      playerId: PlayerId;
      cardId: CardId;
      destination: Location;
      /**
       * R144.3 — "Players may perform multiple Units' standard move
       * simultaneously. This is treated as one game action performed on
       * multiple Units." Further units moving with `cardId`, to the same
       * destination (R144.3.a) from any origins (R144.3.b).
       */
      alsoMove?: CardId[];
    }
  | { type: "endTurn"; playerId: PlayerId }
  /**
   * R650 — "A player may concede at any time." The only action with no
   * timing restriction at all, which is why it is checked before R320.1's
   * outstanding-decision guard rather than after it.
   */
  | { type: "concede"; playerId: PlayerId }
  | { type: "passFocus"; playerId: PlayerId }
  | { type: "passPriority"; playerId: PlayerId }
  | {
      type: "decide";
      playerId: PlayerId;
      /** For chooseTargets. */
      targets?: CardId[];
      /** For confirmOptional — whether to perform the ability at all. */
      perform?: boolean;
    }
  | {
      type: "playSpell";
      playerId: PlayerId;
      cardId: CardId;
      /**
       * R355.5 — one per filter the card names. With [Repeat] paid, one set
       * per execution, laid end to end: R820.2 has every choice made at the
       * usual time, so the second execution's targets are chosen here too.
       */
      targets?: CardId[];
      /** R355.1.a — the choice of whether to pay an optional additional cost. */
      payOptional?: boolean;
      /** R820.1.c.2 — which of the card's [Repeat] costs to pay, by index. */
      payRepeats?: number[];
      /**
       * "Choose one —": which arm each execution takes. One entry per
       * execution (R820.2.a), so a repeated modal spell carries two.
       */
      modes?: number[];
      /**
       * Which of `playZonesFor`'s ways of playing this card is being used.
       * Only [Flow] (R829.1.c.3) ever offers more than one.
       */
      playFrom?: number;
      /**
       * R355.1 — what each cost that names something chose. One entry per
       * choosing cost, in `choosingCostsOf`'s order; "kill any number of
       * friendly units" is answered with a list, "discard 1" with one card.
       */
      costChoices?: CardId[][];
      /** R832.1.c (2026-10-09) — [Show Off], as on `playUnitFromHand`. */
      showOff?: CardId;
      /**
       * Starry-Eyed Songstress — R355.1.a's choice of whether to pay the
       * optional additional cost the player's Legend puts on their spells.
       * Its chosen units ride in `costChoices`, after the card's own.
       */
      payLegend?: boolean;
      /** Chronobreak — "pay any amount of Power": how much (R355.1). */
      payX?: number;
      /** R355.1.a — Ezreal, Prodigy's "[1] or [A] less", as on `playUnitFromHand`. */
      discountPower?: true;
      /** R355.10.g (2026-10-09) — as on `playUnitFromHand`. */
      exhaustLegend?: CardId;
    }
  /** R421 — the Hide discretionary action, granted by [Hidden] (R811.1.c). */
  | {
      type: "hide";
      playerId: PlayerId;
      cardId: CardId;
      battlefieldId: CardId;
      /** Swift Scout — pay the Legend's alternative instead of [A]. */
      alternativeCost?: true;
    }
  | {
      type: "activateAbility";
      targets?: CardId[];
      /** "Choose one —": which arm this activation takes. */
      mode?: number;
      playerId: PlayerId;
      sourceId: CardId;
      abilityIndex: number;
      /**
       * R355.1 — what each cost that names something chose. One entry per
       * choosing cost, in `choosingCostsOf`'s order; "kill any number of
       * friendly units" is answered with a list, "discard 1" with one card.
       */
      costChoices?: CardId[][];
      /** R355.10.g (2026-10-09) — as on `playUnitFromHand`. */
      exhaustLegend?: CardId;
    };

export type RejectionReason =
  | "cardNotFound"
  | "notHidden"
  | "noAdditionalCost"
  | "cannotMove"
  | "notOpenState"
  | "battlefieldNotControlled"
  | "facedownZoneOccupied"
  | "noAlternativeCost"
  | "wrongCardType"
  | "notInHand"
  | "deckEmpty"
  | "runeDeckEmpty"
  | "runeNotFound"
  | "runeNotControlled"
  | "runeAlreadyExhausted"
  | "cannotAffordCost"
  | "notYourTurn"
  | "wrongPhase"
  | "abilityNotFound"
  | "sourceNotControlled"
  | "cannotPayAbilityCost"
  | "wrongModeCount"
  | "invalidMode"
  | "notAPermanent"
  | "notOnBoard"
  | "alreadyExhausted"
  | "invalidDestination"
  | "alreadyThere"
  | "noShowdown"
  | "notYourFocus"
  | "showdownInProgress"
  | "gameOver"
  | "notYourPriority"
  | "wrongTiming"
  | "invalidTarget"
  | "decisionPending"
  | "noDecision"
  | "notYourDecision"
  | "wrongTargetCount"
  /** More `costChoices` than there are costs asking for one. */
  | "wrongCostChoiceCount"
  /** A board restriction forbids this play — Brynhir, Rockfall Path. */
  | "cannotPlay";

export type ActionResult =
  | { ok: true; state: GameState; events: GameEvent[] }
  | { ok: false; reason: RejectionReason };

function rejected(reason: RejectionReason): ActionResult {
  return { ok: false, reason };
}

/**
 * R832.1.c (2026-10-09) — what showing off tells the table. A card from the
 * hand is revealed (R425: every player sees it); an object picked on the
 * board is only named, being public already ("you don't reveal the friendly
 * objects on the board that you're Showing Off", radiance-rules-update.md).
 * The reveal is the event and nothing more: it is not kept in `revealed`,
 * which belongs to whatever is resolving (R425.1.a.3).
 */
function showOffEvents(playerId: PlayerId, cardId: CardId, shown: ShownOff | undefined): GameEvent[] {
  if (shown === undefined) return [];
  return [
    ...(shown.from === "hand" ? [{ type: "cardRevealed" as const, playerId, cardId: shown.cardId }] : []),
    { type: "showedOff", playerId, cardId, shownId: shown.cardId, name: shown.name, from: shown.from },
  ];
}

/** R812.1.c — note a card as Finalized by this player on this turn. */
function recordFinalized(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): GameState["playedThisTurn"] {
  return {
    ...state.playedThisTurn,
    [playerId]: [...playedBy(state, playerId), cardId],
  };
}

/**
 * R453 — a cleanup runs when a move (or any board change) completes. Triggered
 * abilities are then evaluated against everything that just happened, because
 * R383.2.c checks a trigger's condition after the inciting event is processed.
 */
/**
 * Triggers are collected inside the task driver now, between steps, because
 * R335 makes a pending chain item block the next step. All that is left here is
 * to surface any choice the newest chain item still owes.
 */
function afterTasks(current: GameState, events: GameEvent[]): ActionResult {
  return awaitDecisions({ ok: true, state: current, events });
}

/**
 * Runs the cleanup R319 makes outstanding after an action, then lets the queue
 * carry on.
 *
 * `scanned` says the events have already been through `collectTriggers` — true
 * for an action that drove the queue itself. Re-seeding those would collect the
 * same triggers a second time and put two copies on the chain.
 */
/**
 * R355.5 — the targets a spell or ability was played with were *chosen*, and
 * two Legends watch that: Blade Dancer ("When you choose a friendly unit") and
 * Prodigal Explorer ("if you've chosen enemy units and/or gear twice this turn
 * with spells or unit abilities"), whose tally rides `triggeredThisTurn`.
 * Read off the state from before the play: a spell's source was in hand.
 */
/**
 * R347 — a play during a Showdown. Playing breaks R347.2.a's run of passes,
 * so the count starts again; and when the play opens the chain, R346 passes
 * Focus once that chain has resolved (see `passPriority`), unless it is an
 * Add ability (R346.1).
 */
function showdownPlay(before: GameState, isAdd: boolean, result: ActionResult): ActionResult {
  if (!result.ok || before.showdown === null || result.state.showdown === null) return result;
  const opened = before.chain.length === 0 && result.state.chain.length > 0 && !isAdd;
  return {
    ...result,
    state: {
      ...result.state,
      showdown: {
        ...result.state.showdown,
        consecutivePasses: 0,
        ...(opened ? { focusPassOnClose: true as const } : {}),
      },
    },
  };
}

/**
 * R347.1.b — "When that Chain closes, the next Player in Turn Order gains
 * Focus", for a unit or gear played in a Showdown too. R337.2 resolves a
 * finalized Unit or Gear at once, so by the time `showdownPlay` looks, the
 * chain the play opened (R328.1) is empty again, and a play trigger raised as
 * it resolved ([Quick-Draw]'s attach, R819.1.d) is put on the chain only by
 * the cleanup after it. So this reads the state after that cleanup: a chain
 * still up passes Focus once it has resolved (R346, as a spell's does); a
 * chain already closed passes it now (R340.2.a).
 */
function permanentPlayFocus(before: GameState, result: ActionResult): ActionResult {
  if (!result.ok || before.showdown === null || before.chain.length > 0) return result;
  const showdown = result.state.showdown;
  if (showdown === null || showdown.battlefieldId !== before.showdown.battlefieldId) return result;
  if (result.state.chain.length > 0) {
    return { ...result, state: { ...result.state, showdown: { ...showdown, focusPassOnClose: true } } };
  }
  return {
    ...result,
    state: {
      ...result.state,
      showdown: { ...showdown, focus: nextInTurnOrder(result.state, showdown.focus), consecutivePasses: 0 },
    },
  };
}

/**
 * Hungry Wolf — "if you've chosen an enemy unit this turn". R355.5's choosing
 * by anything the player controls, a triggered ability's included; tallied on
 * `triggeredThisTurn` so it clears as the turn opens.
 */
function noteEnemyUnitChosen(
  state: GameState,
  playerId: PlayerId,
  targets: readonly CardId[],
  before: GameState = state,
): GameState {
  const enemyUnit = targets.some(
    (id) =>
      isUnit(before, id) &&
      before.permanents[id] !== undefined &&
      controllerOf(before, id) !== playerId,
  );
  if (!enemyUnit) return state;
  const key = `choseEnemyUnit:${playerId}`;
  return { ...state, triggeredThisTurn: { ...state.triggeredThisTurn, [key]: (state.triggeredThisTurn[key] ?? 0) + 1 } };
}

function withChoices(
  before: GameState,
  playerId: PlayerId,
  sourceId: CardId,
  targets: CardId[] | undefined,
  result: ActionResult,
): ActionResult {
  if (!result.ok || targets === undefined || targets.length === 0) return result;
  const chosen = targets.filter((id) => result.state.permanents[id] !== undefined || before.permanents[id] !== undefined);
  const events: GameEvent[] = chosen
    .filter((id) => isUnit(before, id))
    .map((cardId) => ({ type: "unitChosen", playerId, cardId, sourceId }));
  const sourceType = before.cards[sourceId]?.type;
  const enemy = chosen.some((id) => {
    const type = before.cards[id]?.type;
    return (type === "unit" || type === "gear") && before.permanents[id] !== undefined && controllerOf(before, id) !== playerId;
  });
  let state = noteEnemyUnitChosen(result.state, playerId, chosen, before);
  // "With spells or unit abilities": a unit gear's (Lady of Clockwork) ability
  // is a unit's.
  const unitSource = sourceType === "unit" || (before.permanents[sourceId] !== undefined && isUnit(before, sourceId));
  if (enemy && (sourceType === "spell" || unitSource)) {
    const key = `choseEnemies:${playerId}`;
    state = { ...state, triggeredThisTurn: { ...state.triggeredThisTurn, [key]: (state.triggeredThisTurn[key] ?? 0) + 1 } };
  }
  return { ok: true, state, events: [...result.events, ...events] };
}

function thenCleanup(
  result: ActionResult,
  { scanned = false }: { scanned?: boolean } = {},
): ActionResult {
  if (!result.ok) return result;

  const worked = runTasks(
    enqueueNext(result.state, { kind: "cleanup" }),
    scanned ? [] : result.events,
  );
  return afterTasks(worked.state, [...result.events, ...worked.events]);
}

/** Records an answer a task was waiting on, then lets the queue carry on. */
function resumeTasks(
  state: GameState,
  cardId: CardId,
  playerId: PlayerId,
  withExtra = false,
): ActionResult {
  const worked = runTasks(applyCombatAssignment(state, cardId, withExtra), [
    { type: "targetsChosen", playerId, targets: [cardId] },
  ]);
  return afterTasks(worked.state, [
    { type: "targetsChosen", playerId, targets: [cardId] },
    ...worked.events,
  ]);
}

/**
 * R329.2 — a chain item stays Pending until its choices are made. Returns the
 * decision its controller still owes, if any, for the newest item on the chain.
 */
function nextDecision(state: GameState): PendingDecision | null {
  // R337.1 — "the controller of the *oldest* Pending Chain Item must complete
  // the steps of Playing that Pending Item", and R337.1.b: "Chain Items are
  // Finalized in the order they were appended to the Chain."
  //
  // This used to read the newest, which is the same item whenever a player
  // adds one by hand, because everything under it is already finalized. It is
  // *not* the same when several triggers arrive together — R383.3.d has one
  // player order them onto the chain at once — and the older ones were then
  // never asked for their targets at all. A unit played under Pit Rookie and
  // Pridestalker triggered both, and only the newer of the two got a choice.
  const chainIndex = state.chain.findIndex((entry) => owesDecision(entry));
  const item = chainIndex === -1 ? undefined : state.chain[chainIndex];
  if (item === undefined || item.kind !== "trigger") return null;

  const { ability } = item;

  // R383.3.a is decided before targets are chosen — declining removes the
  // item, so there is no point choosing targets for it first.
  if (ability.optional === true && !item.optionalResolved) {
    return {
      player: item.controller,
      prompt: { kind: "confirmOptional", chainIndex },
    };
  }

  // "Choose one —" comes before the targets, because which targets the ability
  // even wants depends on which arm was taken.
  if (ability.modes !== undefined && item.mode === undefined) {
    // Aphelios, Exalted — "choose one that hasn't been chosen this turn".
    const all = ability.modes.map((_, index) => index);
    const untaken = (index: number): boolean =>
      (state.triggeredThisTurn[`modeChosen:${item.sourceId}:${index}`] ?? 0) === 0;
    // Riven, Broken Blade — the same sentence, held to the letter: only an
    // arm not yet taken this turn that can still be put on the chain. With
    // none, `awaitDecisions` takes the ability off the chain.
    if (ability.modesOncePerTurn === true) {
      return {
        player: item.controller,
        prompt: {
          kind: "chooseMode",
          chainIndex,
          legal: all.filter((index) => untaken(index) && armCanBeTaken(state, item, index)),
        },
      };
    }
    const fresh = ability.distinctModes === true ? all.filter(untaken) : all;
    // Every arm already taken leaves nothing new to choose; the card is
    // then read as choosing among them all (mechanic-survey.md).
    const offered = fresh.length > 0 ? fresh : all;
    return {
      player: item.controller,
      prompt: {
        kind: "chooseMode",
        chainIndex,
        // R383.3.b.1 — an arm with a cost of its own (`Mode.costs`) that
        // can't be paid could not be finalized, so it is no choice.
        legal: offered.filter(
          (index) => ability.modes![index]?.costs === undefined || triggerCostPayable(state, { ...item, mode: index }),
        ),
      },
    };
  }

  // R355.5 — one target at a time, in the order the card names them. Each has
  // its own filter, so "a friendly unit and an enemy unit" cannot be answered
  // by two friendly ones.
  const filters = modeOf(ability, item.mode ?? 0).targeting?.filters ?? [];
  const index = item.targets.length;
  const filter = filters[index];
  if (filter !== undefined) {
    return {
      player: item.controller,
      prompt: {
        kind: "chooseTargets",
        chainIndex,
        index,
        remaining: filters.length - index,
        legal: triggerTargetChoices(state, item, filter),
      },
    };
  }

  return null;
}

/** What a trigger's next target may be, given the targets it already has. */
function triggerTargetChoices(state: GameState, item: Extract<ChainItem, { kind: "trigger" }>, filter: TargetFilter): CardId[] {
  return narrowToHiddenBattlefield(
    state,
    legalTargets(
      state,
      item.controller,
      filter,
      chainItemCardId(item),
      item.eventLocation,
      item.moveEndpoints,
      item.eventSubjects,
      item.targets,
    ),
    // R811.1.d.3 — a hidden permanent's play effect chooses at the
    // battlefield it was played to, which R811.1.d.3.a reads off its source.
    item.hiddenAt,
    state.permanents[chainItemCardId(item)] === undefined,
  );
}

/**
 * Whether an optional trigger is certain to come off the chain for want of a
 * target: it has a single way to be played (no "choose one"), and its first
 * target has no legal choice. R355.8 keeps it off the chain whatever the
 * answer, so the "you may" would decide nothing.
 */
function optionalTriggerHasNoTarget(state: GameState, item: Extract<ChainItem, { kind: "trigger" }>): boolean {
  if (item.ability.modes !== undefined || item.targets.length > 0) return false;
  const first = modeOf(item.ability, 0).targeting?.filters?.[0];
  return first !== undefined && triggerTargetChoices(state, item, first).length === 0;
}

/**
 * Whether a chain item still owes its controller a choice before it can be
 * finalized. The same three questions `nextDecision` asks, in the same order,
 * so that "which item is next" and "what does it want" cannot disagree.
 */
export function owesDecision(item: ChainItem): boolean {
  if (item.kind !== "trigger") return false;
  const { ability } = item;
  if (ability.optional === true && !item.optionalResolved) return true;
  if (ability.modes !== undefined && item.mode === undefined) return true;
  const filters = modeOf(ability, item.mode ?? 0).targeting?.filters ?? [];
  return filters.length > item.targets.length;
}

/**
 * R809.1.c — the Power an ability owes for choosing Deflecting objects an
 * opponent controls, "for each time they choose [me]". R809.1.c.1 makes it any
 * Domain, so it is always `[A]`.
 */
function deflectTax(
  state: GameState,
  playerId: PlayerId,
  targets: CardId[],
): AbilityCost | undefined {
  let owed = 0;
  if (deflectIgnoredFor(state, targets)) return undefined;
  for (const targetId of targets) {
    if (state.permanents[targetId] === undefined) continue;
    if (controllerOf(state, targetId) === playerId) continue;
    owed += characteristicsOf(state, targetId).deflect;
  }
  return owed === 0
    ? undefined
    : { kind: "pay", cost: { energy: 0, power: {}, anyPower: owed } };
}

/** The filters a spell's own rules text names, if it names any (R355.5). */
function spellAbility(state: GameState, cardId: CardId) {
  const ability = abilitiesOf(state, cardId).find(
    (each) => each.kind === "activated" || each.kind === "triggered",
  );
  return ability === undefined ||
    (ability.kind !== "activated" && ability.kind !== "triggered")
    ? undefined
    : ability;
}

/**
 * What a spell chooses, for one execution taking `mode`. Modal cards ask for
 * different things per arm — Rocket Barrage's "a unit in a base" against "a
 * gear" — so the filters cannot be read once for the whole play.
 */
function spellTargeting(
  state: GameState,
  cardId: CardId,
  mode = 0,
): TargetFilter[] | undefined {
  const ability = spellAbility(state, cardId);
  return ability === undefined ? undefined : modeOf(ability, mode).targeting?.filters;
}

/** R355.5 — how many choices one execution of this spell owes. */
function targetCountFor(state: GameState, cardId: CardId, mode: number): number {
  return spellTargeting(state, cardId, mode)?.length ?? 0;
}

/**
 * How many modes a card offers. Zero means it is not modal, which is not the
 * same as one: a non-modal card's single implicit mode is index 0.
 */
export function modeCountOf(state: GameState, cardId: CardId): number {
  return spellAbility(state, cardId)?.modes?.length ?? 0;
}

/**
 * R383.3.b.1 — a triggered ability's base cost "must be paid in order to
 * finalize the Triggered Ability to the Chain". Paid once every choice it owed
 * has been answered; an unpayable cost takes the item back off the chain.
 */
/**
 * R809.1.c for a triggered ability: each Deflecting object an opponent
 * controls that it chose owes its Deflect value in [A]. A trigger is finalized
 * by the engine, not submitted as an action, so the payment is made here:
 * Power already in the pool first, then by recycling the controller's runes
 * (R357.1.a lets resources be added while paying), exhausted ones first since
 * they have no Energy left to give. A target whose tax can't be paid is one
 * the ability could not have chosen (a Mandatory Additional Cost it can't
 * pay), so it is dropped to `NO_TARGET` and the rest of the ability goes on.
 */
function payTriggerDeflect(
  state: GameState,
  chainIndex: number,
  item: Extract<ChainItem, { kind: "trigger" }>,
): { state: GameState; events: GameEvent[]; targets: CardId[] } {
  const targets = [...item.targets];
  let current = state;
  const events: GameEvent[] = [];
  const sourceId = chainItemCardId(item);
  if (deflectIgnoredFor(state, targets)) return { state, events, targets };
  // R809.1.c taxes "each time they choose [me]". A trigger whose object its
  // condition named (Vex, Apathetic's "[Stun] it") chooses nothing, as
  // `choosesFriendly` and `choosesOnlyFriendlyAt` already read it, so it owes
  // nothing. No such trigger in the pool chooses further targets.
  if (item.ability.targetsSubject === true || item.ability.targetsSource === true) return { state, events, targets };
  targets.forEach((targetId, index) => {
    if (targetId === NO_TARGET || current.permanents[targetId] === undefined) return;
    if (controllerOf(current, targetId) === item.controller) return;
    const owed = characteristicsOf(current, targetId).deflect;
    if (owed <= 0) return;
    let seat = seatOf(current, item.controller);
    // Power in the pool first, as much of it as will go.
    let left = owed;
    for (let k = left; k > 0; k -= 1) {
      const pool = spend(seat.runePool, { energy: 0, power: {}, anyPower: k }, { kind: "activateAbility", inShowdown: current.showdown !== null });
      if (pool !== undefined) {
        seat = { ...seat, runePool: pool };
        left -= k;
        break;
      }
    }
    const order = [...seat.runes].sort((a, b) => (current.runes[b]?.exhausted ? 1 : 0) - (current.runes[a]?.exhausted ? 1 : 0));
    if (order.length < left) {
      targets[index] = NO_TARGET;
      return;
    }
    const gone = order.slice(0, left);
    const runes = { ...current.runes };
    for (const id of gone) delete runes[id];
    seat = { ...seat, runes: seat.runes.filter((id) => !gone.includes(id)), runeDeck: [...seat.runeDeck, ...gone] };
    current = { ...current, runes, players: { ...current.players, [item.controller]: seat } };
    events.push(
      ...gone.map((cardId) => ({ type: "runeRecycled" as const, playerId: item.controller, cardId })),
      { type: "costPaid", playerId: item.controller, cardId: sourceId, cost: { energy: 0, power: {}, anyPower: owed } },
    );
  });
  return {
    state: { ...current, chain: current.chain.map((entry, i) => (i === chainIndex && entry.kind === "trigger" ? { ...entry, targets } : entry)) },
    events,
    targets,
  };
}

/**
 * R357.1.a — a triggered ability's resource cost comes due as the engine
 * finalizes it, when the player has no step of their own to tap runes in.
 * When the pool can't cover it, it pays what it can (R357.1) and the runes pay
 * the rest directly: ready runes are exhausted for the Energy, then runes are
 * recycled for the Power (a rune exhausted for Energy may still be recycled,
 * as a player could). Runes of a Domain the Power needs are exhausted first so
 * they can pay both halves.
 * Without this, answering "yes" to Blade Dancer while another trigger was
 * still being decided left its [A] unpaid and the trigger declined.
 */
function payFromRunes(
  state: GameState,
  controller: PlayerId,
  sourceId: CardId,
  cost: Cost,
): { state: GameState; events: GameEvent[] } | undefined {
  let seat = seatOf(state, controller);
  const { pool: rest, owed } = spendWhatItCan(seat.runePool, cost, {
    kind: "activateAbility",
    // As `payAbilityCost` asks: Fire Below the Mountain's "…or use gear abilities".
    ...(state.cards[sourceId] === undefined ? {} : { sourceType: state.cards[sourceId].type }),
    inShowdown: state.showdown !== null,
  });
  const runes = { ...state.runes };
  const needed = new Set(Object.entries(owed.power).filter(([, n]) => Number(n ?? 0) > 0).map(([d]) => d));
  const ready = seat.runes
    .filter((id) => runes[id]?.exhausted === false)
    .sort((a, b) => (needed.has(runes[b]!.domain) ? 1 : 0) - (needed.has(runes[a]!.domain) ? 1 : 0));
  if (ready.length < owed.energy) return undefined;
  for (const id of ready.slice(0, owed.energy)) runes[id] = { ...runes[id]!, exhausted: true };
  const recycled: CardId[] = [];
  // Exhausted runes first: a ready one still has Energy to give.
  const pickRecycle = (domain: string | undefined, count: number): boolean => {
    const pool = seat.runes
      .filter((id) => !recycled.includes(id) && (domain === undefined || runes[id]?.domain === domain))
      .sort((a, b) => (runes[b]?.exhausted ? 1 : 0) - (runes[a]?.exhausted ? 1 : 0));
    if (pool.length < count) return false;
    recycled.push(...pool.slice(0, count));
    return true;
  };
  for (const [domain, n] of Object.entries(owed.power)) {
    if (!pickRecycle(domain, Number(n ?? 0))) return undefined;
  }
  if (!pickRecycle(undefined, owed.anyPower)) return undefined;
  for (const id of recycled) delete runes[id];
  seat = { ...seat, runePool: rest, runes: seat.runes.filter((id) => !recycled.includes(id)), runeDeck: [...seat.runeDeck, ...recycled] };
  return {
    state: { ...state, runes, players: { ...state.players, [controller]: seat } },
    events: [
      ...recycled.map((cardId) => ({ type: "runeRecycled" as const, playerId: controller, cardId })),
      { type: "costPaid", playerId: controller, cardId: sourceId, cost },
    ],
  };
}

type ChosenCost = Extract<AbilityCost, { kind: "chosen" }>;
type TriggerItem = Extract<ChainItem, { kind: "trigger" }>;

/**
 * R383.3.b — a trigger's base cost: the ability's own, then the cost of the
 * arm it took, if that arm prints one (`Mode.costs`; Riven, Broken Blade's
 * "Spend my buff to …"). Before an arm is taken only the ability's own is
 * known.
 */
function triggerCostsOf(item: TriggerItem): AbilityCost[] {
  const own = item.ability.costs ?? [];
  const arm = item.mode === undefined ? undefined : item.ability.modes?.[item.mode]?.costs;
  return arm === undefined || arm.length === 0 ? own : [...own, ...arm];
}

/**
 * Whether a trigger could take this arm and reach the chain with it: its cost
 * can be paid (R383.3.b.1), and every choice it must make has a valid answer
 * (R355.8). Each filter is asked on its own, with nothing chosen before it:
 * what an earlier choice would rule out is not known yet.
 */
function armCanBeTaken(state: GameState, item: TriggerItem, mode: number): boolean {
  const arm: TriggerItem = { ...item, mode };
  if (!triggerCostPayable(state, arm)) return false;
  const sourceId = chainItemCardId(item);
  return (modeOf(item.ability, mode).targeting?.filters ?? []).every((filter) => {
    if (filter.optional === true) return true;
    return (
      narrowToHiddenBattlefield(
        state,
        legalTargets(state, item.controller, filter, sourceId, item.eventLocation, item.moveEndpoints, item.eventSubjects, []),
        item.hiddenAt,
        state.permanents[sourceId] === undefined,
      ).length > 0
    );
  });
}

/**
 * What one of a trigger's choosing costs may be paid with, as its controller
 * is asked: `choicePoolFor`'s pool, less anything an earlier cost of the same
 * ability already named (R355.5.a: one object cannot answer two of them).
 *
 * R357.3 — "A player may not pay costs during this step that will
 * deterministically result in illegal choices or actions later in this
 * process unless they have no choice." A cost that takes its object off the
 * board is therefore not offered the ability's own chosen targets, unless
 * nothing else can pay.
 */
function triggerCostPool(
  state: GameState,
  item: TriggerItem,
  cost: ChosenCost,
  already: readonly CardId[][],
): CardId[] {
  const taken = new Set(already.flat());
  const pool = choicePoolFor(state, item.controller, cost, chainItemCardId(item)).filter(
    (cardId) => !taken.has(cardId),
  );
  if (cost.from === undefined || cost.does === "exhaust" || cost.does === "spendBuff") return pool;
  const spare = pool.filter((cardId) => !item.targets.includes(cardId));
  return spare.length >= (cost.count === "any" ? 0 : cost.count) ? spare : pool;
}

/**
 * Pays a trigger's whole cost list in printed order, or returns undefined if
 * any of it cannot be paid. `choices` answers the `chosen` costs in order.
 * With `assume`, a choosing cost nobody has answered yet takes the first
 * cards its pool offers: the dry run that says whether the cost can be paid
 * at all, before its controller is asked what to pay it with.
 */
function payTriggerCostList(
  state: GameState,
  item: TriggerItem,
  context: EffectContext,
  choices: readonly CardId[][],
  assume: boolean,
): { state: GameState; events: GameEvent[] } | undefined {
  let current = state;
  const events: GameEvent[] = [];
  const answers: CardId[][] = [];
  for (const cost of triggerCostsOf(item)) {
    let chosen: CardId[] = [];
    if (cost.kind === "chosen") {
      const named = choices[answers.length];
      if (named !== undefined) {
        chosen = named;
      } else if (!assume) {
        return undefined;
      } else if (cost.count !== "any") {
        // R422.3 — a cost "must be able to be completed for the cost to be
        // paid": fewer objects than it asks for is no payment at all.
        const pool = triggerCostPool(current, item, cost, answers);
        if (pool.length < cost.count) return undefined;
        chosen = pool.slice(0, cost.count);
      }
      answers.push(chosen);
    }
    const paid =
      payAbilityCost(current, cost, context, chosen) ??
      (cost.kind === "pay" ? payFromRunes(current, item.controller, context.sourceId, cost.cost) : undefined);
    if (paid === undefined) return undefined;
    current = paid.state;
    events.push(...paid.events);
  }
  // One cost list, paid as one: what it exhausts is exhausted together.
  return { state: current, events: exhaustedTogether(events) };
}

/**
 * Whether an optional trigger's cost could be paid at all, asked before its
 * "you may" is put to its controller. R383.3.b.1: "The cost must be paid in
 * order to finalize the Triggered Ability", and R383.3.a.2 takes an ability
 * its controller does not perform off the chain as though it never
 * triggered. A "may" whose cost cannot be paid has one real answer, so it is
 * not asked: Battle Mistress with the Legend already exhausted, Emperor's
 * Dais's [1] with no runes and an empty pool, Blade Dancer's [A] likewise.
 *
 * R357.1.a lets the payer add resources while paying, and the question is
 * where that happens, so the cost is tried against everything the player
 * could have by then: the pool, a point of Energy from each ready rune, a
 * point of Power from every rune (a rune exhausted for Energy can still be
 * recycled, R164), and what each [Reaction] ability that Adds would give
 * (`addsResources`: the only other thing allowed while answering). It errs
 * toward asking: a resource ability is counted unless it needs an exhausted
 * source exhausted again, whatever else it costs, and a
 * cost that depends on a choice not made yet is taken as payable. A question
 * that should not have been asked still declines in `payTriggerCosts`; one
 * wrongly withheld would take a real option away.
 *
 * One pass over the player's runes and permanents, no search.
 */
function triggerCostPayable(state: GameState, item: TriggerItem): boolean {
  const costs = triggerCostsOf(item);
  if (costs.length === 0) return true;
  if (costs.some((cost) => cost.kind === "pay" && cost.lessByMightOfTarget !== undefined)) return true;

  const controller = item.controller;
  const seat = seatOf(state, controller);
  let pool = seat.runePool;
  for (const runeId of seat.runes) {
    const rune = state.runes[runeId];
    // A rune with no record of its own (a hand-built board) is still one
    // `payFromRunes` would recycle for [A].
    if (rune === undefined) {
      pool = creditUniversalPower(pool, 1);
      continue;
    }
    if (!rune.exhausted) pool = creditEnergy(pool, 1);
    pool = creditPower(pool, rune.domain, 1);
  }
  const sources = [
    ...Object.values(state.permanents)
      .filter((permanent) => controllerOf(state, permanent.cardId) === controller)
      .map((permanent) => permanent.cardId),
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    ...legendsIn(seat),
  ];
  for (const sourceId of sources) {
    for (const ability of abilitiesOf(state, sourceId)) {
      if (ability.kind !== "activated" || ability.timing !== "reaction") continue;
      // R414.1.b — an exhausted source cannot be exhausted again to pay.
      const spent = legendSeat(state, sourceId) !== undefined ? legendExhausted(state, sourceId) : state.permanents[sourceId]?.exhausted === true;
      if (spent && ability.costs.some((cost) => cost.kind === "exhaustSelf")) continue;
      const effect = ability.effect;
      if (effect.op === "addEnergy") {
        pool = creditEnergy(pool, effect.amount, effect.restriction ?? null);
      } else if (effect.op === "addPower") {
        // Counted as Universal Power. Power pays no Energy (R163), so the
        // only Energy counted is the [1] a Gold adds beside it while
        // Chem-Baroness says so. Counting a point of Energy for every Gold
        // asked Emperor's Dais's "pay [1]" of a player who could only decline.
        pool = creditUniversalPower(pool, effect.amount, effect.restriction ?? null);
        const bonus = goldBonus(state, { controller, sourceId, targets: [] });
        if (bonus > 0) pool = creditEnergy(pool, bonus);
      }
    }
  }
  // Every rune is spent into the pool above, so `payFromRunes` must not
  // count them a second time.
  const funded: GameState = {
    ...state,
    players: { ...state.players, [controller]: { ...seat, runePool: pool, runes: [] } },
  };
  const context: EffectContext = { controller, sourceId: chainItemCardId(item), targets: item.targets };
  return payTriggerCostList(funded, item, context, item.costChoices ?? [], true) !== undefined;
}

/**
 * R383.3.b.1 — pays the base cost of the newest chain item, once it owes no
 * other choice. R383.3: "a Triggered Ability behaves like an Activated
 * Ability", so the order is R354's: choices first (R355), costs after (R357).
 *
 * A cost that names something to choose ("discard 1", "kill a unit you
 * control here") is the controller's to answer: R422.1.a for a discard,
 * R355.10.c.1 for the rest (a cost within "[do X] to [do Y]" is chosen, not
 * targeted). A trigger is finalized here rather than by an action, so there
 * is nothing to carry the choice in; `ask` hands back a `chooseCost` decision
 * instead and the item waits, unpaid, for the answer.
 */
function payTriggerCosts(
  state: GameState,
): {
  state: GameState;
  events: GameEvent[];
  removed: boolean;
  /** The cost needs a choice first: nothing has been paid yet. */
  ask?: PendingDecision;
} | null {
  const chainIndex = state.chain.length - 1;
  const item = state.chain[chainIndex];
  if (item === undefined || item.kind !== "trigger") return null;
  if (item.costsPaid === true) return null;

  // R809.1.c — Deflect taxes a triggered ability that chooses it, as it does
  // a spell. Paid first, before the ability's own costs.
  const untaxed = state;
  const taxed = payTriggerDeflect(state, chainIndex, item);
  state = taxed.state;

  const costs = triggerCostsOf(item);
  if (costs.length === 0) {
    return {
      state: {
        ...state,
        chain: state.chain.map((entry, i) =>
          i === chainIndex ? { ...entry, costsPaid: true as const } : entry,
        ),
      },
      events: taxed.events,
      removed: false,
    };
  }

  const context: EffectContext = {
    controller: item.controller,
    sourceId: chainItemCardId(item),
    targets: taxed.targets,
  };

  // Unpayable, so it never finalizes: off the chain, like a declined
  // "you may" (R383.3.a.2).
  const declined = (from: GameState) => ({
    state: { ...from, chain: from.chain.slice(0, chainIndex) },
    events: [
      {
        type: "abilityDeclined" as const,
        playerId: item.controller,
        cardId: context.sourceId,
      },
    ],
    removed: true,
  });

  const choosing = costs.filter((cost): cost is ChosenCost => cost.kind === "chosen");
  let choices = item.costChoices ?? [];
  if (choices.length < choosing.length) {
    // Asked only of a cost that can be paid: an exhausted Legend or an empty
    // hand declines the ability here rather than after a pointless question.
    if (payTriggerCostList(state, item, context, choices, true) === undefined) {
      return declined(untaxed);
    }
    while (choices.length < choosing.length) {
      const cost = choosing[choices.length]!;
      const pool = triggerCostPool(untaxed, item, cost, choices);
      // No real choice: a pool of exactly what the cost needs pays itself.
      if (cost.count === "any" ? pool.length === 0 : pool.length <= cost.count) {
        choices = [...choices, cost.count === "any" ? [] : pool];
        continue;
      }
      // Nothing is paid, Deflect included, until every choice is in.
      return {
        state: {
          ...untaxed,
          chain: untaxed.chain.map((entry, i) =>
            i === chainIndex && entry.kind === "trigger" ? { ...entry, costChoices: choices } : entry,
          ),
        },
        events: [],
        removed: false,
        ask: {
          player: item.controller,
          prompt: { kind: "chooseCost", chainIndex, does: cost.does, count: cost.count, legal: pool },
        },
      };
    }
  }

  const paid = payTriggerCostList(state, item, context, choices, false);
  // R383.3.b.1 — it does not finalize, and R809.1.c's tax is part of that cost:
  // an ability that never finalized has paid nothing.
  if (paid === undefined) return declined(untaxed);

  return {
    state: {
      ...paid.state,
      chain: paid.state.chain.map((entry, i) =>
        i === chainIndex && entry.kind === "trigger"
          ? { ...entry, costsPaid: true as const, ...(choosing.length > 0 ? { costChoices: choices } : {}) }
          : entry,
      ),
    },
    events: [...taxed.events, ...paid.events],
    removed: false,
  };
}

/** Attaches any outstanding decision to the state, blocking other actions. */
function awaitDecisions(result: ActionResult): ActionResult {
  if (!result.ok) return result;

  // R194.2 — with a winner decided there is nothing left to decide. Asking
  // anyway leaves a prompt nobody can answer: every action is refused once the
  // game is over, so `legalActions` offers nothing back.
  if (result.state.winner !== null) return result;

  // R320.1 — a task-raised decision outranks anything on the chain, because
  // the queue has to drain before a chain item may be finalized at all.
  //
  // Only while there *is* no chain, though. `runTasks` has already run
  // everything it could by the time this is reached, so a task still queued
  // alongside a pending chain item is one R335 is holding back until that item
  // resolves — the turn's next step, or a step of combat. Letting it stop the
  // item from being finalized left both waiting on each other, and the only
  // way out was passing priority to resolve a trigger that had never been
  // asked what it wanted.
  if (result.state.tasks.length > 0 && result.state.chain.length === 0) {
    return result;
  }

  let current = result.state;
  const extra: GameEvent[] = [];
  let pending = nextDecision(current);
  // Whether a trigger came off the chain without resolving (no legal target,
  // or a cost it can't pay). See the cleanup below.
  let dropped = false;
  // What paying a trigger's cost did (a discard, a kill, a spent buff).
  const costEvents: GameEvent[] = [];

  // Finalizing one item can uncover the next: an unpayable cost or an
  // impossible choice removes its trigger, and the item beneath may still owe
  // choices of its own.
  for (;;) {
    // R355.8 — "In order to put a spell or ability on the chain, valid choices
    // must be made for all targets." With nothing legal to choose, there are
    // none to be made, so the ability does not go on the chain at all.
    if (pending?.prompt.kind === "chooseTargets" && pending.prompt.legal.length === 0) {
      const chainIndex = pending.prompt.chainIndex;
      const item = current.chain[chainIndex];
      // Only this item: the one asked is the *oldest* pending (R337.1.b), and
      // newer triggers from the same batch above it still go on.
      current = { ...current, chain: current.chain.filter((_, i) => i !== chainIndex) };
      dropped = true;
      if (item !== undefined) {
        extra.push({
          type: "abilityDeclined",
          playerId: item.controller,
          cardId: chainItemCardId(item),
        });
      }
      pending = nextDecision(current);
      continue;
    }
    // R355.3 — "make the appropriate choices now": with no arm left to take
    // (Riven, Broken Blade once each of hers was chosen this turn, or with
    // only arms whose cost or target is missing) there is no choice to make,
    // so the ability does not go on the chain (R355.8, R383.3.b.1).
    if (pending?.prompt.kind === "chooseMode" && pending.prompt.legal.length === 0) {
      const chainIndex = pending.prompt.chainIndex;
      const item = current.chain[chainIndex];
      current = { ...current, chain: current.chain.filter((_, i) => i !== chainIndex) };
      dropped = true;
      if (item !== undefined) {
        extra.push({ type: "abilityDeclined", playerId: item.controller, cardId: chainItemCardId(item) });
      }
      pending = nextDecision(current);
      continue;
    }
    // A "you may" whose cost cannot be paid is not asked (see
    // `triggerCostPayable`): the ability comes off the chain as a declined
    // one does (R383.3.a.2). Nor is one with no legal target, which R355.8
    // would take off the chain right after the answer.
    if (pending?.prompt.kind === "confirmOptional") {
      const chainIndex = pending.prompt.chainIndex;
      const item = current.chain[chainIndex];
      if (item !== undefined && item.kind === "trigger" && (!triggerCostPayable(current, item) || optionalTriggerHasNoTarget(current, item))) {
        current = { ...current, chain: current.chain.filter((_, i) => i !== chainIndex) };
        dropped = true;
        extra.push({ type: "abilityDeclined", playerId: item.controller, cardId: chainItemCardId(item) });
        pending = nextDecision(current);
        continue;
      }
    }
    if (pending !== null) break;

    const paid = payTriggerCosts(current);
    if (paid === null) break;
    current = paid.state;
    // R383.3.b — the cost names something to choose, so its controller is
    // asked what pays before anything is paid.
    if (paid.ask !== undefined) {
      pending = paid.ask;
      break;
    }
    if (paid.removed) dropped = true;
    else costEvents.push(...paid.events);
    extra.push(...paid.events);
    pending = nextDecision(current);
  }

  if (extra.length > 0) {
    result = { ...result, state: current, events: [...result.events, ...extra] };
  } else {
    result = { ...result, state: current };
  }

  // R383.2.c — a cost is a game action like any other, and what it did is
  // evaluated the same way: a card discarded to Deceiver is a discard its
  // "when you discard me" sees, a unit killed for Dusk Rose Lab dies with its
  // Deathknell, and R319's cleanup follows the kill. The trigger's cost is
  // paid here rather than inside an action, so the events are handed to the
  // queue here. Not while a task's own question stands: the queue is parked
  // on it and takes nothing until it is answered.
  if (costEvents.length > 0 && (current.pending === null || aboutAChainItem(current.pending))) {
    const worked = runTasks(
      enqueueNext({ ...current, pending: null }, { kind: "cleanup" }),
      costEvents,
    );
    return afterTasks(worked.state, [...result.events, ...worked.events]);
  }

  // R323.8 stages a showdown at a contested battlefield during a cleanup, so
  // a trigger dropped off an otherwise empty chain needs one, just as a
  // declined "you may" gets (see the confirmOptional answer). Without it a
  // unit Ambushed onto a contested battlefield, whose Star Spring trigger had
  // nothing to move, never fought: the turn ended with the battlefield
  // Contested and its controller scored a hold on it.
  if (dropped && pending === null && current.chain.length === 0) {
    return thenCleanup({ ...result, state: { ...current, pending: null } }, { scanned: true });
  }

  if (pending === null) {
    // Only a question about a *chain item* is this function's to withdraw.
    // The queue raises its own — R321's "an effect that stopped to ask
    // mid-resolution" — and `runTasks` has already put one on the table by the
    // time this is reached. Clearing it unconditionally erased it: Hard
    // Bargain's "unless its controller pays [2]" was asked and silently
    // unasked in the same action, priority went on passing, and the spell it
    // was countering resolved and dealt its damage. The opponent was finally
    // asked whether to pay for it once the chain was already empty.
    const standing = result.state.pending;
    if (standing !== null && !aboutAChainItem(standing)) return result;
    return { ...result, state: { ...result.state, pending: null } };
  }

  return {
    ok: true,
    state: { ...result.state, pending },
    events: [
      ...result.events,
      {
        type: "decisionRequired",
        playerId: pending.player,
        kind: pending.prompt.kind,
      },
    ],
  };
}

/**
 * Whether a question is about a chain item rather than about the queue. The
 * three that are carry the item they are for; everything else was raised by a
 * task, and belongs to whatever suspended.
 */
function aboutAChainItem(pending: PendingDecision): boolean {
  const { kind } = pending.prompt;
  return (
    kind === "confirmOptional" ||
    kind === "chooseMode" ||
    kind === "chooseTargets" ||
    kind === "chooseCost"
  );
}

/** R355.8 / R383.3.a — resolve the outstanding choice. */
export function decide(
  state: GameState,
  playerId: PlayerId,
  choice: { targets?: CardId[]; perform?: boolean },
): ActionResult {
  const pending = state.pending;
  if (pending === null) return rejected("noDecision");
  if (pending.player !== playerId) return rejected("notYourDecision");

  const { prompt } = pending;

  // R117 — the setup Mulligan. Zero cards is a legal answer ("keep").
  if (prompt.kind === "mulligan") {
    const chosen = choice.targets ?? [];
    if (chosen.length > prompt.max) return rejected("wrongTargetCount");
    if (!chosen.every((id) => prompt.legal.includes(id))) {
      return rejected("invalidTarget");
    }
    const done = applyMulligan(state, playerId, chosen);
    const worked = runTasks(done.state, done.events);
    return afterTasks(worked.state, [...done.events, ...worked.events]);
  }

  // R323.12 — the Turn Player picks which staged battlefield opens.
  if (prompt.kind === "chooseStagedBattlefield") {
    const chosen = choice.targets ?? [];
    const battlefieldId = chosen[0];
    if (chosen.length !== 1) return rejected("wrongTargetCount");
    if (battlefieldId === undefined || !prompt.legal.includes(battlefieldId)) {
      return rejected("invalidTarget");
    }
    const opened = applyStagedShowdown(state, battlefieldId);
    const worked = runTasks(opened.state, opened.events);
    return afterTasks(worked.state, [...opened.events, ...worked.events]);
  }

  // A task-raised decision belongs to the queue, not to a chain item: answer
  // it, then let the queue carry on from where it suspended.
  if (prompt.kind === "assignCombatDamage") {
    const chosen = choice.targets ?? [];
    if (chosen.length !== 1) return rejected("wrongTargetCount");
    const cardId = chosen[0];
    if (cardId === undefined || !prompt.legal.includes(cardId)) {
      return rejected("invalidTarget");
    }
    // Ki Barrier — `perform` asks for the extra past lethal, where one is on offer.
    const withExtra = choice.perform === true;
    if (withExtra && prompt.extra?.[cardId] === undefined) return rejected("invalidTarget");
    return resumeTasks(state, cardId, playerId, withExtra);
  }

  // R372 — which replacement applies to a death. Belongs to the queue: the
  // cleanup stopped half-way to ask and resumes with the answer recorded.
  if (prompt.kind === "orderReplacements") {
    const chosen = choice.targets ?? [];
    const sourceId = chosen[0];
    if (chosen.length !== 1) return rejected("wrongTargetCount");
    if (sourceId === undefined || !prompt.legal.includes(sourceId)) {
      return rejected("invalidTarget");
    }
    // Mordekaiser, Twice Slain — a `kill` effect that stopped mid-resolution
    // to ask (`paidDeathChoice`) is waiting on this too, as a paused effect.
    const head = state.tasks[0];
    if (head !== undefined && head.kind !== "cleanup" && head.kind !== "combatResolution") {
      const answered = applyResumeAnswer(state, [sourceId]);
      if (answered === undefined) return rejected("noDecision");
      const resumed = runTasks(answered);
      return afterTasks(resumed.state, resumed.events);
    }
    const worked = runTasks(
      applyReplacementOrder(state, prompt.subject, sourceId),
    );
    return afterTasks(worked.state, worked.events);
  }

  // A choice made mid-resolution belongs to the queue, like combat assignment.
  // R372 for damage — the full order, since which is applied first changes
  // the number that lands.
  if (prompt.kind === "orderDamage") {
    const chosen = choice.targets ?? [];
    if (chosen.length !== prompt.legal.length) {
      return rejected("wrongTargetCount");
    }
    if (!chosen.every((id) => prompt.legal.includes(id))) {
      return rejected("invalidTarget");
    }
    // Two things can be waiting on this: an effect that paused mid-resolution,
    // or the combat damage task, which asks before dealing.
    const head = state.tasks[0];
    const answered =
      head?.kind === "combatDamage"
        ? applyDamageOrder(state, prompt.subject, chosen)
        : applyResumeAnswer(state, chosen);
    // Nothing was waiting on it. See `applyResumeAnswer`: accepting an answer
    // that lands nowhere leaves the same prompt on the table for ever.
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  // R436.1 — a Predict's Recycle choice. "Any number" includes none, so the
  // only check is that every named card was one of the revealed ones.
  if (prompt.kind === "predict") {
    const chosen = choice.targets ?? [];
    if (!chosen.every((id) => prompt.legal.includes(id))) {
      return rejected("invalidTarget");
    }
    if (new Set(chosen).size !== chosen.length) return rejected("invalidTarget");
    const answered = applyResumeAnswer(state, chosen);
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  // R436.1.a — the order the kept cards go back in. The whole list, top first.
  if (prompt.kind === "orderPredicted") {
    const chosen = choice.targets ?? [];
    if (chosen.length !== prompt.legal.length) {
      return rejected("wrongTargetCount");
    }
    if (
      new Set(chosen).size !== chosen.length ||
      !chosen.every((id) => prompt.legal.includes(id))
    ) {
      return rejected("invalidTarget");
    }
    const answered = applyResumeAnswer(state, chosen);
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  // "Choose one —" on a trigger. The answer is a mode index rather than a
  // card, so it arrives on `targets` as a number in string form.
  if (prompt.kind === "chooseMode") {
    const chosen = choice.targets ?? [];
    if (chosen.length !== 1) return rejected("wrongTargetCount");
    const mode = Number(chosen[0]);
    if (!Number.isInteger(mode) || !prompt.legal.includes(mode)) {
      return rejected("invalidMode");
    }
    const item = state.chain[prompt.chainIndex];
    if (item === undefined || item.kind !== "trigger") return rejected("noDecision");
    const tally = `modeChosen:${item.sourceId}:${mode}`;
    return awaitDecisions({
      ok: true,
      state: {
        ...state,
        chain: state.chain.map((each, i) =>
          i === prompt.chainIndex ? { ...each, mode } : each,
        ),
        pending: null,
        ...(item.ability.distinctModes === true || item.ability.modesOncePerTurn === true
          ? { triggeredThisTurn: { ...state.triggeredThisTurn, [tally]: (state.triggeredThisTurn[tally] ?? 0) + 1 } }
          : {}),
      },
      events: [],
    });
  }

  // R431.2.c — which opponent gains the point from a Burn Out. The recycle
  // has already happened; this is the sequence's third step.
  // Fox-Fire — any number of the offered units, within the Might total.
  if (prompt.kind === "chooseUnitsWithin") {
    const chosen = choice.targets ?? [];
    if (new Set(chosen).size !== chosen.length || !chosen.every((id) => prompt.legal.includes(id))) {
      return rejected("invalidTarget");
    }
    if (chosen.reduce((sum, id) => sum + mightOf(state, id), 0) > prompt.maxMight) return rejected("invalidTarget");
    const answered = applyResumeAnswer(state, chosen);
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  // Party Favors — one of the named options.
  if (prompt.kind === "chooseOne") {
    const chosen = choice.targets ?? [];
    if (chosen.length !== 1 || !prompt.legal.includes(chosen[0]!)) return rejected("invalidTarget");
    const answered = applyResumeAnswer(state, chosen);
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  if (prompt.kind === "chooseOpponent") {
    const chosen = choice.targets ?? [];
    if (chosen.length !== 1) return rejected("wrongTargetCount");
    const opponent = chosen[0];
    if (opponent === undefined || !prompt.legal.includes(opponent as PlayerId)) {
      return rejected("invalidTarget");
    }
    const answered = applyResumeAnswer(state, chosen);
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  if (prompt.kind === "chooseFromRevealed") {
    const chosen = choice.targets ?? [];
    if (chosen.length !== Math.max(1, prompt.keep)) {
      return rejected("wrongTargetCount");
    }
    if (!chosen.every((id) => prompt.legal.includes(id))) {
      return rejected("invalidTarget");
    }
    const answered = applyResumeAnswer(state, chosen);
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  // Hard Bargain — answered with the spell to pay for it, or with nothing to
  // decline. R320.1 already put the decision in front of the right player;
  // this only checks the answer is one of the two it offered.
  if (prompt.kind === "payOrDecline") {
    const chosen = choice.targets ?? [];
    if (!chosen.every((id) => prompt.legal.includes(id))) {
      return rejected("invalidTarget");
    }
    const answered = applyResumeAnswer(state, chosen);
    if (answered === undefined) return rejected("noDecision");
    const worked = runTasks(answered);
    return afterTasks(worked.state, worked.events);
  }

  const item = state.chain[prompt.chainIndex];
  if (item === undefined || item.kind !== "trigger") return rejected("noDecision");

  if (prompt.kind === "confirmOptional") {
    // R383.3.a.2 — declining removes it from the chain; it never triggered.
    //
    // Through the cleanup, not straight to `awaitDecisions`: removing the item
    // can empty the chain, and R323.8 stages a showdown at a contested
    // battlefield *during a cleanup*. Declining used to skip that, so a unit
    // that contested a battlefield and declined its own trigger left the
    // battlefield Contested with no showdown and nothing to open one.
    if (choice.perform === false) {
      return thenCleanup({
        ok: true,
        state: {
          ...state,
          chain: state.chain.filter((_, i) => i !== prompt.chainIndex),
          priorityPasses: 0,
          // The question has been answered. `awaitDecisions` used to recompute
          // this on the way out, which only worked because nothing was queued
          // behind it; with a cleanup to run, a stale `pending` stops the
          // queue dead before it starts.
          pending: null,
        },
        events: [
          {
            type: "abilityDeclined",
            playerId,
            cardId: item.sourceId,
          },
        ],
      });
    }

    // Through the queue, not straight to `awaitDecisions`: R334's HOT comes
    // before FEPR, and an effect that stopped mid-resolution to ask something
    // is sitting there parked. Answering *this* question and going straight
    // back to the chain left that one unasked, so the next thing offered was
    // passing priority — which resolves the item under it while a question it
    // owes is still outstanding.
    const worked = runTasks({
      ...state,
      chain: state.chain.map((entry, i) =>
        i === prompt.chainIndex && entry.kind === "trigger"
          ? { ...entry, optionalResolved: true }
          : entry,
      ),
      pending: null,
    });
    return afterTasks(worked.state, worked.events);
  }

  // R383.3.b — what one of the ability's choosing costs is paid with. Only
  // recorded here: `awaitDecisions` pays the whole cost once every choice is
  // in, so a cost answered in two parts is still paid as one.
  if (prompt.kind === "chooseCost") {
    const chosen = choice.targets ?? [];
    // R355.13 — "any number" includes none; a stated count is exact (R422.3).
    if (prompt.count !== "any" && chosen.length !== prompt.count) {
      return rejected("wrongTargetCount");
    }
    if (
      new Set(chosen).size !== chosen.length ||
      !chosen.every((id) => prompt.legal.includes(id))
    ) {
      return rejected("invalidTarget");
    }
    return awaitDecisions({
      ok: true,
      state: {
        ...state,
        chain: state.chain.map((entry, i) =>
          i === prompt.chainIndex && entry.kind === "trigger"
            ? { ...entry, costChoices: [...(entry.costChoices ?? []), chosen] }
            : entry,
        ),
        pending: null,
      },
      events: [],
    });
  }

  // One answer per prompt, appended in the order the card asks for them.
  const targets = choice.targets ?? [];
  if (targets.length !== 1) return rejected("wrongTargetCount");
  if (!targets.every((id) => prompt.legal.includes(id))) {
    return rejected("invalidTarget");
  }

  // Blade Dancer, Irelia, Fervent — "when you choose" a unit counts a
  // triggered ability's choice too, not only a spell's or an activation's.
  const chooser = state.chain[prompt.chainIndex];
  const chosenUnits: GameEvent[] =
    chooser === undefined
      ? []
      : targets
          .filter((id) => state.permanents[id] !== undefined && isUnit(state, id))
          .map((cardId) => ({ type: "unitChosen" as const, playerId, cardId, sourceId: chainItemCardId(chooser) }));
  // Lady of Clockwork — "until you choose another gear with me": choosing is
  // what ends the last one, so it stops being a unit now, before the ability
  // resolves (radiance-rules-update.md: the gap in which neither gear is one).
  const chose =
    chooser !== undefined && chooser.kind === "trigger" && modeOf(chooser.ability, chooser.mode ?? 0).effect.op === "becomeUnitGear"
      ? endUnitGearsOf(state, chooser.sourceId, targets[0])
      : state;
  return awaitDecisions(thenCleanup({
    ok: true,
    state: {
      ...noteEnemyUnitChosen(chose, playerId, targets),
      chain: chose.chain.map((entry, i) =>
        i !== prompt.chainIndex
          ? entry
          : // R811.1.d.3 — a hidden play effect's choice away from the
            // battlefield it was played to was the exception's to make.
            entry.kind === "trigger" &&
              entry.hiddenAt !== undefined &&
              targets[0] !== NO_TARGET &&
              !atHiddenBattlefield(state, targets[0]!, entry.hiddenAt)
            ? { ...entry, targets: [...entry.targets, ...targets], hiddenFree: [...(entry.hiddenFree ?? []), entry.targets.length] }
            : { ...entry, targets: [...entry.targets, ...targets] },
      ),
    },
    events: [{ type: "targetsChosen", playerId, targets }, ...chosenUnits],
  }));
}

function withPlayer(
  state: GameState,
  playerId: PlayerId,
  player: PlayerState,
): GameState {
  return { ...state, players: { ...state.players, [playerId]: player } };
}

/**
 * A harness action, not a rules action: Riftbound has no "draw a card" move.
 * Drawing happens in the Draw Phase or from an effect, both of which go through
 * `drawCards` and can Burn Out (R431). This rejects on an empty deck instead,
 * so tests using it as a generic "make something happen" stay honest.
 */
export function drawCard(state: GameState, playerId: PlayerId): ActionResult {
  const player = seatOf(state, playerId);
  const [drawnId, ...remainingDeck] = player.mainDeck;

  if (drawnId === undefined) {
    return rejected("deckEmpty");
  }

  return {
    ok: true,
    state: {
      ...state,
      players: {
        ...state.players,
        [playerId]: {
          ...player,
          mainDeck: remainingDeck,
          hand: [...player.hand, drawnId],
        },
      },
    },
    events: [{ type: "cardDrawn", playerId, cardId: drawnId }],
  };
}

export function playUnitFromHand(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination: Location = { kind: "base", player: playerId },
  payOptional = false,
  costChoices: CardId[][] = [],
  playFrom = 0,
  /** R832.1.c (2026-10-09) — what [Show Off] shows, if the player shows anything. */
  showOff?: CardId,
  /** Orianna, Mechanical Marvel — the "you may pay less" discount is passed up. */
  declineDiscount = false,
  /** R355.10.g (2026-10-09) — which legend pays "exhaust your legend" (`legendAnswer`). */
  exhaustLegend?: CardId,
  /** Ezreal, Prodigy — "[1] or [A] less": the [A] is taken off (`discountPower`). */
  discountPower = false,
): ActionResult {
  const player = seatOf(state, playerId);
  const card = state.cards[cardId];

  if (card === undefined) {
    return rejected("cardNotFound");
  }
  // R355.1.a — passing up a discount that does not reach this play is not a
  // choice that exists, as `payLegend` and `payX` are refused on a card
  // without them.
  if (declineDiscount && !optionalDiscountReaches(state, playerId, cardId, destination)) {
    return rejected("noAdditionalCost");
  }
  if (discountPower && !discountChoiceReaches(state, playerId, cardId, { payOptional })) {
    return rejected("noAdditionalCost");
  }
  // R359.2.d — non-unit Gear "enters the Board Ready at the player's Base",
  // so it is played through here too, with no location to choose.
  const isGear = card.type === "gear";
  if (card.type !== "unit" && !isGear) {
    return rejected("wrongCardType");
  }

  // R832.1.c — "As you play me, you may reveal … or pick …": one of R355.1's
  // choices, made before any cost is paid (R832.1.c.4 lets the object shown go
  // on to pay one). What it shows is noted now, as it stands (R832.1.d.1).
  if (showOff !== undefined && !showOffChoices(state, playerId, cardId).includes(showOff)) {
    return rejected("invalidTarget");
  }
  const shown = showOff === undefined ? undefined : snapshotShownOff(state, playerId, showOff);

  // R355.1.a — offering to pay an optional additional cost the card does not
  // have is not a choice that exists, so it is rejected rather than ignored.
  if (
    payOptional &&
    !additionalCostsOf(state, cardId).some((extra) => extra.optional)
  ) {
    return rejected("noAdditionalCost");
  }

  // R354.1 and the rules that widen it: hand, Champion Zone (R108.3.d) and
  // Facedown Zone (R811.1.b) are one shape, so what the zone changes about the
  // play is read off it rather than branched on here.
  const zone = playZonesFor(state, playerId, cardId)[playFrom];

  if (zone?.grantsReaction === true) {
    // R811.1.d.1 — a hidden permanent must go back to the battlefield it was
    // hidden at, and nowhere else.
    if (
      zone.destination !== undefined &&
      !sameLocation(destination, zone.destination) &&
      // Last Caress — "even from face down, can be played to any battlefield".
      !(card.type === "unit" && destination.kind === "battlefield" && nextUnitAnywhere(state, playerId))
    ) {
      return rejected("invalidDestination");
    }
    if (!canPlayAtThisTiming(state, playerId, ["reaction"])) {
      return rejected("wrongTiming");
    }
    if (chainExists(state) && state.priority !== playerId) {
      return rejected("notYourPriority");
    }
  } else if (playedWithReactionTiming(state, playerId, cardId, destination)) {
    // R822.1.b — an Ambushing unit "has [Reaction] as long as I'm being played
    // to a battlefield where you control Units", so the timing it may be played
    // at depends on where it is going, not on the card alone.
    if (!canPlayAtThisTiming(state, playerId, ["reaction"])) {
      return rejected("wrongTiming");
    }
    // R338.1 — while the chain is up, only the priority holder may act.
    if (chainExists(state) && state.priority !== playerId) {
      return rejected("notYourPriority");
    }
  } else if (keywordsOf(state, cardId).includes("action")) {
    // R806.1.c.1 — a permanent with [Action] "can be played during showdowns
    // on any player's turn", as an [Action] spell is. Jarvan IV, Martial
    // Paragon gives it to gear in hand ("Your gear with [Deploy] have
    // [Action]"); `keywordsOf` reads that grant where R711 hands back the
    // printed card. With a chain up only [Reaction] may act (R813).
    if (!canPlayAtThisTiming(state, playerId, ["action"])) {
      return rejected("wrongTiming");
    }
  } else {
    if (state.turn.player !== playerId) {
      return rejected("notYourTurn");
    }
    if (state.turn.phase !== "main") {
      return rejected("wrongPhase");
    }
    // R343.1.a — cards can't be played during a showdown state by default.
    if (state.showdown !== null) {
      return rejected("showdownInProgress");
    }
    // A chain up is a Closed State; playing a unit needs [Reaction] (R813).
    if (chainExists(state)) {
      return rejected("wrongTiming");
    }
  }

  if (zone === undefined) {
    return rejected("notInHand");
  }
  // Brynhir, Rockfall Path, Mageseeker Warden — a restriction on *playing*,
  // swept off the board because the card is still in a hand (R711). Asked of
  // every zone, not just the hand: R811.1.d.1's forced destination does not
  // make a play the board has forbidden legal again.
  if (cannotPlay(state, playerId, cardId, destination)) {
    return rejected("cannotPlay");
  }
  // R462.2 — "Battlefields with Staged Combats or Combats in Progress are
  // Invalid to be chosen as a location to play one or more Units by a player
  // not involved in that Combat by any means." R462.2.a's redirect to Base is
  // for effects that *force* the play; a player choosing one is simply
  // refused.
  if (
    card.type === "unit" &&
    destination.kind === "battlefield" &&
    closedToOutsiders(state, destination.id, playerId)
  ) {
    return rejected("invalidDestination");
  }
  if (zone.destination === undefined) {
    // R355.2 — the chosen location has to be a valid one. R355.2.a's default is
    // "the controller's Base or a Battlefield the controller controls"; anything
    // beyond that is a permission the card carries (R355.2.b). R811.1.d.1.a is
    // the one exception, and the zone answers for it above.
    if (!isGear && !isValidPlayLocation(state, playerId, cardId, destination)) {
      return rejected("invalidDestination");
    }
    // R149.2 — a gear goes to its controller's base. R830.1.b (2026-10-09) —
    // one with [Deploy] goes to a battlefield of its controller's choosing,
    // any of them (R830.1.b.1), and nowhere else.
    if (isGear && !gearPlayLocations(state, playerId, cardId).some((place) => sameLocation(place, destination))) {
      return rejected("invalidDestination");
    }
  }

  // R356 — the Total Cost, not the printed one: base modifications, then any
  // additional cost the player chose to pay, then discounts. R356.1.b.3 is why
  // a hidden card can still owe something: an additional cost raises a base
  // cost of zero back above it.
  // Kraken Hunter — what this play's chosen costs earn off its total.
  const unitChosenDiscount = chosenCostReduction(state, playerId, cardId, { zone, payOptional }, costChoices);
  const cost = totalCostOf(state, playerId, cardId, {
    playedFrom: zone.source,
    payOptional,
    // Dragon Roost — the battlefield's own price for being played to; Hunters'
    // Circle's discount on the first unit or gear played there (a gear with
    // [Deploy] goes to a battlefield, R830.1.b).
    ...(card.type === "unit" || card.type === "gear" ? { destination } : {}),
    ignoreBaseCost: zone.ignoreBaseCost === true,
    // Jayce, Man of Progress — "ignoring its Energy cost" (R356.1.b.2).
    ...(zone.waiveEnergy === true ? { waiveEnergy: true } : {}),
    ...(zone.reduceEnergy !== undefined ? { reduceEnergy: zone.reduceEnergy } : {}),
    ...(zone.alternateCost !== undefined
      ? { alternateCost: zone.alternateCost }
      : {}),
    ...(unitChosenDiscount !== undefined ? { chosenDiscount: unitChosenDiscount } : {}),
    // Orianna, Mechanical Marvel — "you may pay less", passed up.
    ...(declineDiscount ? { declineDiscount: true } : {}),
    ...(discountPower ? { discountPower: true } : {}),
  });
  const remainingPool = spend(player.runePool, cost, {
    kind: "playCard",
    cardType: card.type,
    // Scorn of the Moon — "spend this Energy only during showdowns" (R323).
    inShowdown: state.showdown !== null,
  });
  if (remainingPool === undefined) {
    return rejected("cannotAffordCost");
  }

  const playedFrom: PlaySource = zone.source;
  // Whatever a waiting "your next card costs less" gave, it gave it to this
  // card and is spent. R354 step 1 then takes the card out of wherever it
  // came from — "move the card from its current zone to the Chain".
  const left = leaveZone(
    consumeDiscount(state, playerId, cardId, declineDiscount),
    playerId,
    cardId,
    zone,
  );
  const leftZone = left.state;

  // R356.2's non-resource half — "you may discard 1", "you may exhaust your
  // legend". Paid after the card has left its zone, so a discard cannot help
  // itself to the card being played.
  let afterExtras = withPlayer(leftZone, playerId, {
    ...seatOf(leftZone, playerId),
    runePool: remainingPool,
  });
  // R421.4's reveal, if the card was coming out of a Facedown Zone.
  const extraEvents: GameEvent[] = [...left.events];
  let choiceIndex = 0;
  let legendAsked = false;
  for (const each of nonResourceCostsOf(state, playerId, cardId, {
    zone,
    payOptional,
  })) {
    // R355.1 — only a cost that names something consumes an answer, so the
    // cursor advances on those alone. `choosingCostsOf` walks the same list.
    const legend = legendAnswer(each, exhaustLegend);
    if (legend.length > 0) legendAsked = true;
    const chosen = each.kind === "chosen" ? (costChoices[choiceIndex++] ?? []) : legend;
    const paid = payAbilityCost(
      afterExtras,
      each,
      { controller: playerId, sourceId: cardId, targets: [] },
      chosen,
    );
    if (paid === undefined) return rejected("cannotAffordCost");
    afterExtras = paid.state;
    extraEvents.push(...paid.events);
  }
  // An answer with no cost to answer is a malformed action, not a spare one.
  if (costChoices.length > choiceIndex || (exhaustLegend !== undefined && !legendAsked)) {
    return rejected("wrongCostChoiceCount");
  }

  // R359.2 — it leaves the chain and enters the board. Built on
  // `afterExtras`, not on `state`: R356's costs are paid before the card
  // enters, and a cost that kills, exhausts or returns something has already
  // changed the board. Rebuilding from `state` here once silently undid every
  // one of those — the unit named by "kill a friendly unit as an additional
  // cost" came back to life as the card it paid for landed. The entry itself
  // is shared with R419.3's effect-driven plays; see `enterBoard`.
  const placed = enterBoard(afterExtras, playerId, cardId, destination, {
    playedFrom,
    paidAdditionalCost: payOptional,
    ...(shown !== undefined ? { shownOff: shown } : {}),
  });
  // Wild Claw — "…and play it… Then you may do this: Empower it." R441: the
  // permanent it became is Empowered once it is on the board.
  const landed = placed.state.permanents[cardId];
  const entered =
    zone.empowerOnEnter === true && landed !== undefined && landed.empowered !== true
      ? {
          state: { ...placed.state, permanents: { ...placed.state.permanents, [cardId]: { ...landed, empowered: true as const } } },
          events: [...placed.events, { type: "empowered" as const, playerId, cardId }],
        }
      : placed;
  // R355.1 — what this play's choosing costs named, kept on the permanent for
  // a play effect that reads them back (Spirit of the Forge: "the Energy cost
  // of the gear you returned").
  const paidWith = costChoices.flat();
  const arrived = entered.state.permanents[cardId];
  const noted: GameState =
    paidWith.length > 0 && arrived !== undefined
      ? { ...entered.state, permanents: { ...entered.state.permanents, [cardId]: { ...arrived, paidWith } } }
      : entered.state;

  return {
    ok: true,
    state: noted,
    events: [
      ...showOffEvents(playerId, cardId, shown),
      { type: "costPaid", playerId, cardId, cost },
      // Costs of one play are paid as one: what they exhaust goes together.
      ...exhaustedTogether(extraEvents),
      // R383.4.a.4 — a gear's own "when you play this" is a play effect too,
      // and `unitPlayed`'s subject filters are what tell the two apart.
      ...entered.events,
    ],
  };
}

/**
 * R190.3.a — arriving at a battlefield you don't already control applies
 * Contested. Establishing control needs a Showdown or Combat (R190.4), which
 * doesn't exist yet, so control itself is never set here.
 */
function applyContested(
  state: GameState,
  destination: Location,
  mover: PlayerId,
): Record<CardId, BattlefieldState> {
  if (destination.kind !== "battlefield") {
    return state.battlefields;
  }

  const battlefield = state.battlefields[destination.id];
  if (battlefield === undefined || battlefield.controller === mover) {
    return state.battlefields;
  }

  return {
    ...state.battlefields,
    [destination.id]: { ...battlefield, contestedBy: mover },
  };
}

/**
 * R144 — a unit's inherent Standard Move. Costs exhausting the unit, is Main
 * Phase only, and may go base→battlefield or battlefield→base. Battlefield to
 * battlefield needs Ganking (R144.4.c / R810).
 */
export function standardMove(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination: Location,
  alsoMove: CardId[] = [],
): ActionResult {
  if (state.turn.player !== playerId) {
    return rejected("notYourTurn");
  }
  if (state.turn.phase !== "main") {
    return rejected("wrongPhase");
  }
  // R144.1.c — a standard move can't be performed during a showdown or combat.
  if (state.showdown !== null) {
    return rejected("showdownInProgress");
  }
  // R144.1.b — "This action cannot be performed during a Closed State": while
  // anything is on the chain (R354.1 closes the state), units stay put.
  if (state.chain.length > 0) {
    return rejected("notOpenState");
  }

  // R144.3 — every unit in a group move is judged against the board as it
  // stands before any of them moves, and the move is one action: either all
  // of them go (R144.3.c pays every exhaust together) or none does.
  const movers = [cardId, ...alsoMove.filter((id) => id !== cardId)];
  if (new Set(movers).size !== movers.length) {
    return rejected("invalidTarget");
  }
  for (const id of movers) {
    const reason = standardMoveProblem(state, playerId, id, destination);
    if (reason !== null) return rejected(reason);
  }

  // Mageseeker Investigator — an opponent's unit at the destination taxes a
  // group move there: its cost for each unit beyond the first.
  let taxed: GameState = state;
  if (destination.kind === "battlefield") {
    let tax: Cost = { energy: 0, power: {}, anyPower: 0 };
    for (const permanent of Object.values(state.permanents)) {
      if (!sameLocation(permanent.location, destination)) continue;
      if (controllerOf(state, permanent.cardId) === playerId) continue;
      // A lone unit owes only a `moveTax`, which is printed on the gear that
      // has it; the layers are not asked for every unit standing there (this
      // runs for each candidate move `legalActions` tries).
      if (movers.length < 2 && !(state.cards[permanent.cardId]?.abilities ?? []).some((a) => a.kind === "moveTax")) continue;
      for (const ability of abilitiesOf(state, permanent.cardId)) {
        // Gravity Field — "Opponents must pay [1][A] to move one or more units
        // to this battlefield": once for the move, however many units make it.
        if (ability.kind === "moveTax") tax = addCosts(tax, ability.cost);
        if (ability.kind !== "groupMoveTax") continue;
        for (let extra = 1; extra < movers.length; extra += 1) tax = addCosts(tax, ability.perExtraUnit);
      }
    }
    if (tax.energy > 0 || tax.anyPower > 0 || Object.values(tax.power).some((n) => (n ?? 0) > 0)) {
      const pool = spend(seatOf(state, playerId).runePool, tax, { kind: "activateAbility", inShowdown: false });
      if (pool === undefined) return rejected("cannotAffordCost");
      taxed = withPlayer(state, playerId, { ...seatOf(state, playerId), runePool: pool });
    }
  }

  const permanents = { ...taxed.permanents };
  // R144.2 — exhausting the unit is the move's cost, and R144.3 makes a group
  // move "one game action performed on multiple Units": they all become
  // exhausted at the same time, which is one `exhausted` event.
  const events: GameEvent[] = [{ type: "exhausted", playerId, cardIds: movers }];
  for (const id of movers) {
    const permanent = state.permanents[id]!;
    permanents[id] = { ...permanent, exhausted: true, location: destination };
    events.push({ type: "unitMoved", playerId, cardId: id, from: permanent.location, to: destination });
  }
  return {
    ok: true,
    state: {
      ...taxed,
      permanents,
      battlefields: applyContested(state, destination, playerId),
    },
    events,
  };
}

/** R187.9 — "Units can move here from anywhere." */
function movableHereFromAnywhere(state: GameState, battlefieldId: CardId): boolean {
  return (state.cards[battlefieldId]?.abilities ?? []).some(
    (ability) =>
      ability.kind === "movePermission" &&
      ability.permission === "hereFromAnywhere",
  );
}

/** Why one unit may not make this standard move, or `null` if it may. */
function standardMoveProblem(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination: Location,
): RejectionReason | null {
  const card = state.cards[cardId];
  const permanent = state.permanents[cardId];
  if (card === undefined) {
    return "cardNotFound";
  }
  if (permanent === undefined) {
    return "notOnBoard";
  }
  // R152.2 (2026-10-09) — "A Gear that is a Unit can move to a
  // Battlefield": a unit gear (Lady of Clockwork) has the Standard Move.
  if (!isUnit(state, cardId)) {
    return "notAPermanent";
  }
  if (controllerOf(state, permanent.cardId) !== playerId) {
    return "sourceNotControlled";
  }
  // R144.2 — exhausting the unit is the cost, so it must be ready.
  if (permanent.exhausted) {
    return "alreadyExhausted";
  }
  // Vex, Apathetic — "They can't move it this turn."
  if (movementRestricted(state, cardId, destination)) {
    return "cannotMove";
  }
  if (sameLocation(permanent.location, destination)) {
    return "alreadyThere";
  }

  const origin = permanent.location;
  const toOwnBase =
    destination.kind === "base" && destination.player === playerId;
  const toBattlefield =
    destination.kind === "battlefield" &&
    state.battlefields[destination.id] !== undefined;

  if (!toOwnBase && !toBattlefield) {
    return "invalidDestination";
  }
  // R810.1.b — "I may move to a battlefield from another battlefield with a
  // standard move." R810.3 makes having Ganking a characteristic, so it is
  // read through the layers: Boots of Swiftness grants it by being attached
  // (R477.2.c), and a unit wearing them can gank as surely as one that prints
  // the keyword.
  //
  // R187.9 — the Baron Pit's "Units can move here from anywhere" is the one
  // battlefield that widens this from its own side.
  if (
    origin.kind === "battlefield" &&
    destination.kind === "battlefield" &&
    !keywordsOf(state, cardId).includes("ganking") &&
    !movableHereFromAnywhere(state, destination.id)
  ) {
    return "invalidDestination";
  }
  // R447.2.a / R449.2 — a fight that already has two sides is closed to
  // anyone not in it, and so is a battlefield two other players are standing
  // on. Vacuous in a Duel; the whole point of it in a Skirmish or a War.
  if (
    destination.kind === "battlefield" &&
    closedToOutsiders(state, destination.id, playerId)
  ) {
    return "invalidDestination";
  }
  return null;
}

/** R347.2 — the player with Focus passes; two passes in sequence close it. */
export function passFocus(state: GameState, playerId: PlayerId): ActionResult {
  if (state.showdown === null) {
    return rejected("noShowdown");
  }
  if (state.showdown.focus !== playerId) {
    return rejected("notYourFocus");
  }

  const progress = runPassFocus(state, playerId);
  return thenCleanup({
    ok: true,
    state: progress.state,
    events: progress.events,
  });
}

/**
 * R421 — Hide. R811.1.c.2 keeps it off the chain, so it takes effect at once;
 * a cleanup still follows because the board changed.
 */
export function hide(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  battlefieldId: CardId,
  alternativeCost = false,
): ActionResult {
  const outcome = runHide(
    state,
    playerId,
    cardId,
    battlefieldId,
    alternativeCost,
  );
  if (typeof outcome === "string") return rejected(outcome);
  return thenCleanup({ ok: true, state: outcome.state, events: outcome.events });
}

/**
 * R354–359 — playing a spell. Steps 1–6 run atomically here: the card moves to
 * the chain, targets are taken from the action, the cost is paid, and it
 * finalizes. A spell then *lingers* on the chain (R359.3) rather than resolving,
 * which is what gives the opponent a window to react.
 */
export function playSpell(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  targets: CardId[] = [],
  payOptional = false,
  payRepeats: number[] = [],
  playFrom = 0,
  modes: number[] = [],
  costChoices: CardId[][] = [],
  /** R832.1.c (2026-10-09) — what [Show Off] shows, if the player shows anything. */
  showOff?: CardId,
  /** Starry-Eyed Songstress — whether the Legend's cost on spells is paid. */
  payLegend = false,
  /** Chronobreak — how much Power "pay any amount of Power" pays. */
  payX = 0,
  /** R355.10.g (2026-10-09) — which legend pays "exhaust your legend" (`legendAnswer`). */
  exhaustLegend?: CardId,
  /** Ezreal, Prodigy — "[1] or [A] less": the [A] is taken off (`discountPower`). */
  discountPower = false,
): ActionResult {
  const player = seatOf(state, playerId);
  const card = state.cards[cardId];

  if (card === undefined) return rejected("cardNotFound");
  if (card.type !== "spell") return rejected("wrongCardType");
  // R355.1.a — a choice the card (or the Legend) does not offer is no choice.
  if (payLegend && legendSpellCost(state, playerId, cardId) === undefined) return rejected("noAdditionalCost");
  if (!Number.isInteger(payX) || payX < 0) return rejected("noAdditionalCost");
  if (payX > 0 && !paysAnyAmountOfPower(state, cardId)) return rejected("noAdditionalCost");

  // R832.1.c — [Show Off], chosen as the spell is played and noted as it
  // stands now (R832.1.d.1), before any cost is paid (R832.1.c.4).
  if (showOff !== undefined && !showOffChoices(state, playerId, cardId).includes(showOff)) {
    return rejected("invalidTarget");
  }
  const shown = showOff === undefined ? undefined : snapshotShownOff(state, playerId, showOff);

  // R354.1 and the rules that widen it — see `playZonesFor`. What the zone
  // changes about this play is read off it rather than branched on here.
  const zone = playZonesFor(state, playerId, cardId)[playFrom];
  if (zone === undefined) return rejected("notInHand");

  // Lilting Lullaby — "its controller can't play spells this turn"; Fallen
  // Feline — "opponents can't play spells with that name". A spell has no
  // destination, so only the restrictions that name none can bite.
  if (cannotPlay(state, playerId, cardId)) return rejected("cannotPlay");

  // R811.1.b — the Facedown Zone grants [Reaction] on top of the card's own
  // keywords. R829.1.b.2 is the contrast: [Flow] changes the zone a spell can
  // be played from and nothing else about its timing.
  // Kai'Sa, Rebel — "your spells have [Reaction]" while she is in a showdown,
  // a timing keyword the board gives the spell as it is played.
  const timingKeywords = [
    ...(zone.grantsReaction === true ? ["reaction", ...card.keywords] : card.keywords),
    ...timingGrantsFor(state, playerId, cardId),
  ];
  if (!canPlayAtThisTiming(state, playerId, timingKeywords)) {
    return rejected("wrongTiming");
  }
  // R338.1 — while the chain is up, only the player holding priority may act.
  if (chainExists(state) && state.priority !== playerId) {
    return rejected("notYourPriority");
  }

  const hasOptional = additionalCostsOf(state, cardId).some(
    (extra) => extra.optional,
  );
  if (payOptional && !hasOptional) return rejected("noAdditionalCost");

  // R820.1.c.3 — "Each Repeat Cost can be paid only a single time", so a
  // repeated index is not a second payment but a malformed action.
  const repeats = repeatCostsOf(state, cardId, playerId);
  if (new Set(payRepeats).size !== payRepeats.length) {
    return rejected("noAdditionalCost");
  }
  if (payRepeats.some((index) => repeats[index] === undefined)) {
    return rejected("noAdditionalCost");
  }
  // R820.3 — one additional execution for each instance paid for. Encore's
  // "Choose two" picks that many arms for each of them (`chooseModes`).
  const picked = spellAbility(state, cardId);
  const picks = picked?.kind === "activated" ? (picked.chooseModes ?? 1) : 1;
  const executions = (1 + payRepeats.length) * picks;

  // "Choose one —". R820.2 makes the mode one of the Relevant Choices made as
  // the card is played, and R820.2.a lets each execution choose for itself, so
  // there is one entry per execution rather than one per card.
  const modeCount = modeCountOf(state, cardId);
  const chosenModes =
    modeCount === 0
      ? Array.from({ length: executions }, () => 0)
      : modes.length === executions
        ? modes
        : undefined;
  if (chosenModes === undefined) return rejected("wrongModeCount");
  if (modeCount > 0 && chosenModes.some((m) => m < 0 || m >= modeCount)) {
    return rejected("invalidMode");
  }
  // Curtain Call — "Choose one you haven't already chosen". Only bites when a
  // [Repeat] gives the same play more than one execution.
  if (
    spellAbility(state, cardId)?.distinctModes === true &&
    new Set(chosenModes).size !== chosenModes.length
  ) {
    return rejected("invalidMode");
  }
  // Encore — "Choose two": different arms within each execution, in printed
  // order, the order they resolve in (R158.1).
  if (picks > 1 && chosenModes.some((mode, i) => i % picks > 0 && mode <= chosenModes[i - 1]!)) {
    return rejected("invalidMode");
  }

  // R356.1.b — a hidden card is played "ignoring its base cost", which
  // R356.1.b.3 still lets an additional cost raise back above zero.
  const spellChosenDiscount = chosenCostReduction(state, playerId, cardId, { zone, payOptional, payRepeats, payLegend }, costChoices);
  // R355.1.a — the [A] over the [1] is a choice only where a cost has both.
  if (discountPower && !discountChoiceReaches(state, playerId, cardId, { payOptional, payRepeats })) {
    return rejected("noAdditionalCost");
  }
  const cost = totalCostOf(state, playerId, cardId, {
    playedFrom: zone.source,
    payOptional,
    payRepeats,
    payLegend,
    payX,
    ...(discountPower ? { discountPower: true } : {}),
    ...(spellChosenDiscount !== undefined ? { chosenDiscount: spellChosenDiscount } : {}),
    ignoreBaseCost: zone.ignoreBaseCost === true,
    waiveEnergy: zone.waiveEnergy === true,
    ...(zone.reduceEnergy !== undefined ? { reduceEnergy: zone.reduceEnergy } : {}),
    ...(zone.alternateCost !== undefined
      ? { alternateCost: zone.alternateCost }
      : {}),
    // R809.1.d — Deflect prices the targets, so they are part of the cost.
    // R355.9.c — an ability on the chain is a separate object from its
    // source, so choosing one (Not So Fast) does not choose the permanent
    // whose id names it.
    targets: targets.filter(
      (_, index) =>
        chosenModes
          .flatMap((mode) => spellTargeting(state, cardId, mode) ?? [])
          [index]?.type !== "spellOnChain",
    ),
  });

  const remainingPool = spend(player.runePool, cost, {
    kind: "playCard",
    cardType: "spell",
    inShowdown: state.showdown !== null,
  });
  if (remainingPool === undefined) return rejected("cannotAffordCost");

  // R820.1.c.2 / R829.1.c.2 — a [Repeat] or [Flow] cost "may include both
  // resource costs and non-resource costs". The resources went through
  // `spend`; discarding, disempowering and the rest are paid the same way an
  // ability's costs are, and refuse the play if they cannot be.
  const extraCosts: AbilityCost[] = nonResourceCostsOf(
    state,
    playerId,
    cardId,
    { zone, payOptional, payRepeats, payLegend },
  );
  // R354 step 1 — "Move the card from its current zone to the Chain" is the
  // *first* step of playing, before R355's choices and R356's costs. Taking it
  // out of its zone here rather than at the end is what stops a discard cost
  // from being paid with the very card being played.
  const left = leaveZone(
    consumeDiscount(state, playerId, cardId),
    playerId,
    cardId,
    zone,
  );
  const afterZone = left.state;
  let afterExtras: GameState = withPlayer(afterZone, playerId, {
    ...seatOf(afterZone, playerId),
    runePool: remainingPool,
  });
  // R421.4's reveal, if the card was coming out of a Facedown Zone.
  const extraEvents: GameEvent[] = [...left.events];
  let choiceIndex = 0;
  let legendAsked = false;
  for (const each of extraCosts) {
    // R355.1 — one answer per cost that names something, in this order.
    const legend = legendAnswer(each, exhaustLegend);
    if (legend.length > 0) legendAsked = true;
    const chosen = each.kind === "chosen" ? (costChoices[choiceIndex++] ?? []) : legend;
    const paid = payAbilityCost(
      afterExtras,
      each,
      { controller: playerId, sourceId: cardId, targets },
      chosen,
    );
    if (paid === undefined) return rejected("cannotAffordCost");
    afterExtras = paid.state;
    extraEvents.push(...paid.events);
  }
  if (costChoices.length > choiceIndex || (exhaustLegend !== undefined && !legendAsked)) {
    return rejected("wrongCostChoiceCount");
  }

  // R811.1.d.2 — the choices a hidden spell's exception let it make away from
  // the battlefield it was played from; the rest are held there (R359.3.e.2.a).
  const hiddenAt = hiddenBattlefieldOf(zone);
  const hiddenFree: number[] = [];
  // R355.5/R355.8 — a spell's choices are made as it is played, and each one
  // has to be valid for the filter the card names in that position.
  if (spellTargeting(state, cardId, chosenModes[0]!) !== undefined) {
    // Each execution's choices are judged on their own. R820.2.a is explicit
    // that a repeat "may choose the same target or a different one", so the
    // no-reusing-an-object rule binds inside one execution and not across two.
    // The stride is per-execution rather than fixed: two modes of the same card
    // can want different numbers of things.
    let offset = 0;
    for (const mode of chosenModes) {
      const filters = spellTargeting(state, cardId, mode) ?? [];
      const chosen: CardId[] = [];
      for (const [index, filter] of filters.entries()) {
        const targetId = targets[offset + index];
        if (targetId === undefined) return rejected("wrongTargetCount");
        // R811.1.d.2 — a hidden spell chooses at the battlefield it was
        // played from, one target at a time (R811.1.d.4).
        const legal = narrowToHiddenBattlefield(
          state,
          legalTargets(
            state,
            playerId,
            filter,
            cardId,
            undefined,
            undefined,
            undefined,
            chosen,
          ),
          hiddenAt,
        );
        // One choice of several objects ("two friendly units", "up to 2") is
        // authored as a filter each, so two filters cannot both be answered
        // with the same object. Declining is not an object, so Flash's "up to
        // 2" may decline both of its choices (R355.13). A filter marked
        // `again` is a separate instruction's own choice (Falling Star's
        // second "Deal 3 to a unit") and may repeat an earlier one.
        if (
          !legal.includes(targetId) ||
          (targetId !== NO_TARGET && filter.again !== true && chosen.includes(targetId))
        ) {
          return rejected("invalidTarget");
        }
        // Narrowed, it stands there; one elsewhere was chosen under the exception.
        if (hiddenAt !== undefined && targetId !== NO_TARGET && !atHiddenBattlefield(state, targetId, hiddenAt)) {
          hiddenFree.push(offset + index);
        }
        chosen.push(targetId);
      }
      offset += filters.length;
    }
    if (targets.length !== offset) return rejected("wrongTargetCount");
  } else {
    for (const targetId of targets) {
      const isOnBoard = state.permanents[targetId] !== undefined;
      const isOnChain = state.chain.some(
        (item) => item.kind === "spell" && item.cardId === targetId,
      );
      if (!isOnBoard && !isOnChain) return rejected("invalidTarget");
    }
  }

  return {
    ok: true,
    state: {
      ...afterExtras,
      // Built on `afterExtras`, the state the costs left, as the unit path is:
      // the unit a kill cost took stays dead. The spell is the newest item
      // here. What its costs raised (the Deathknell of a unit killed to pay)
      // is harvested once the play is done (`runTasks`) and appended above it,
      // which is R354's order: the card is on the chain from step 1, before
      // R357 pays, so a trigger the payment raises is newer, finalized after
      // it (R337.1.b) and resolved first (R340.1), as R818.1.c.1 says of an
      // activated ability.
      chain: [
        ...afterExtras.chain,
        {
          kind: "spell" as const,
          cardId,
          controller: playerId,
          targets,
          ...(payOptional ? { paidAdditionalCost: true as const } : {}),
          ...(costChoices.flat().length > 0 ? { paidWith: costChoices.flat() } : {}),
          // Forgotten Library's "if you spent", read as the spell completes.
          spentEnergy: cost.energy,
          // R820.3 — how many *additional* times the instructions run.
          ...(payRepeats.length > 0 ? { repeats: payRepeats.length } : {}),
          // Chronobreak — what its "pay any amount of Power" paid.
          ...(paysAnyAmountOfPower(state, cardId) ? { paidX: payX } : {}),
          ...(modeCount > 0 ? { modes: chosenModes } : {}),
          // R829.1.b.1 — the replacement belongs to this play, so the chain
          // item is what carries it off the chain.
          ...(zone.banishOnLeave === true ||
          (state.cards[cardId]?.abilities ?? []).some((a) => a.kind === "activated" && a.banishThis === true)
            ? { banishOnLeave: true as const }
            : {}),
          ...(zone.recycleOnLeave === true
            ? { recycleOnLeave: true as const }
            : {}),
          playedFrom: zone.source,
          // R811.1.d.2 — where it was played from: its targets are held
          // there (R359.3.e.2.a), and a unit it plays goes there (R811.1.d.5).
          ...(hiddenAt !== undefined ? { hiddenAt } : {}),
          ...(hiddenFree.length > 0 ? { hiddenFree } : {}),
          // R832.1.d.1 — what it showed off, as it was when shown.
          ...(shown !== undefined ? { shownOff: shown } : {}),
        },
      ],
      // Temporal Portal — "the next spell you play this turn": spent by this
      // one whether or not its [Repeat] was paid.
      modifiers: afterExtras.modifiers.filter(
        (m) => !(m.targetId === playerId && m.modification.op === "nextSpellRepeat"),
      ),
      // R337.4 — the controller of the newest item receives priority; the
      // chain only resolves once both players pass in sequence (R339).
      priority: playerId,
      priorityPasses: 0,
      playedThisTurn: recordFinalized(afterExtras, playerId, cardId),
    },
    events: [
      ...showOffEvents(playerId, cardId, shown),
      { type: "costPaid", playerId, cardId, cost },
      // Costs of one play are paid as one: what they exhaust goes together.
      ...exhaustedTogether(extraEvents),
      { type: "spellPlayed", playerId, cardId, from: zone.source, spentEnergy: cost.energy },
    ],
  };
}

/**
 * R359.3.e.2 — "A target is illegal as the spell resolves if it no longer
 * meets the targeting requirements of the spell, or if it has changed Zones";
 * R359.3.e.5 — "those game objects … are unaffected by the spell as it
 * resolves", while the rest of it still happens (Salvage still draws). Each
 * target is asked its own filter again, against the board as the spell begins
 * resolving (R359.3.e.7), and one that fails is replaced with `NO_TARGET`,
 * which every effect already reads as nothing to act on.
 *
 * A target that left for a non-board zone and came back is a new object
 * (R359.3.e.4); the engine keeps card ids across zones, so that one case is
 * not caught — see the survey.
 */
function stillLegalTargets(
  state: GameState,
  item: Extract<ChainItem, { kind: "spell" }>,
): CardId[] {
  const modes =
    item.modes ?? Array.from({ length: 1 + (item.repeats ?? 0) }, () => 0);
  const out = [...item.targets];
  let offset = 0;
  for (const mode of modes) {
    const filters = spellTargeting(state, item.cardId, mode) ?? [];
    filters.forEach((filter, index) => {
      const id = item.targets[offset + index];
      if (id === undefined || id === NO_TARGET) return;
      // R359.3.e.2.a — played from facedown, a target chosen at that
      // battlefield is illegal once it has moved away (R811.1.d.2).
      if (leftHiddenBattlefield(state, item, offset + index, id)) {
        out[offset + index] = NO_TARGET;
        return;
      }
      const legal = legalTargets(
        state,
        item.controller,
        filter,
        item.cardId,
        undefined,
        undefined,
        undefined,
        item.targets.slice(offset, offset + index),
      );
      if (!legal.includes(id)) out[offset + index] = NO_TARGET;
    });
    offset += filters.length;
  }
  return out;
}

/**
 * The same check for an ability on the chain (R376.3, R383.3: abilities
 * resolve as spells do). Windsinger's "return another unit … with 3 [M] or
 * less" must not return a unit pumped past 3 in response. Only targets laid
 * out one per filter are rechecked: an ability whose first target is the
 * triggering event's subject, or one with modes, keeps its targets as chosen.
 */
function stillLegalAbilityTargets(
  state: GameState,
  item: Extract<ChainItem, { kind: "trigger" }>,
): CardId[] {
  const filters = item.ability.targeting?.filters;
  if (filters === undefined || item.ability.targetsSubject === true || item.ability.modes !== undefined) return item.targets;
  const sourceId = chainItemCardId(item);
  const sourceGone = state.permanents[sourceId] === undefined;
  // A source that has left the board (a Deathknell) keeps its choices: its
  // filters that read the source's position would fail for no rules reason.
  // Except a hidden permanent's play effect, which R811.1.d.3.a has
  // mistarget then: where it was played was its source's to say.
  if (sourceGone && item.hiddenAt === undefined) return item.targets;
  const out = [...item.targets];
  filters.forEach((filter, index) => {
    const id = item.targets[index];
    if (id === undefined || id === NO_TARGET) return;
    // R811.1.d.3, R359.3.e.2.a — a target held to the battlefield it was
    // played to is illegal once it has moved away, or the source has gone.
    if (leftHiddenBattlefield(state, item, index, id, sourceGone)) {
      out[index] = NO_TARGET;
      return;
    }
    if (sourceGone) return;
    const legal = legalTargets(state, item.controller, filter, sourceId, item.eventLocation, item.moveEndpoints, item.eventSubjects, item.targets.slice(0, index));
    if (!legal.includes(id)) out[index] = NO_TARGET;
  });
  return out;
}

/**
 * R406.1 / R359.3.e — the same check for an activated ability, whose choices are
 * always laid out one per filter of the arm it took. A filter that reads a source
 * no longer on the board fails: R359.3.f.2.a makes that referent null, and what
 * is based on it is ignored. Nothing about this needs the source otherwise
 * (R355.9.c), so a filter that does not read it stands.
 */
function stillLegalActivatedTargets(
  state: GameState,
  item: Extract<ChainItem, { kind: "ability" }>,
): CardId[] {
  const filters = modeOf(item.ability, item.mode ?? 0).targeting?.filters ?? [];
  const out = [...item.targets];
  filters.forEach((filter, index) => {
    const id = item.targets[index];
    if (id === undefined || id === NO_TARGET) return;
    const legal = legalTargets(state, item.controller, filter, item.sourceId, undefined, undefined, undefined, item.targets.slice(0, index));
    if (!legal.includes(id)) out[index] = NO_TARGET;
  });
  return out;
}

/**
 * R806 / R813 — a spell needs [Reaction] to be played while the chain is up
 * (a Closed State), and [Action] or [Reaction] during a showdown. Otherwise it
 * needs a Neutral Open State on its controller's own Main Phase.
 */
function canPlayAtThisTiming(
  state: GameState,
  playerId: PlayerId,
  keywords: readonly string[],
): boolean {
  if (chainExists(state)) return keywords.includes("reaction");
  if (state.showdown !== null) {
    return keywords.includes("reaction") || keywords.includes("action");
  }
  return state.turn.player === playerId && state.turn.phase === "main";
}

/**
 * R339/R340 — passing priority. Once both players pass in sequence the newest
 * finalized item resolves; the chain is LIFO.
 */
export function passPriority(
  state: GameState,
  playerId: PlayerId,
): ActionResult {
  if (!chainExists(state)) return rejected("noShowdown");
  if (state.priority !== playerId) return rejected("notYourPriority");

  // R338.1.b.1 — "passes Priority to the next Player in Turn Order".
  const next = nextInTurnOrder(state, playerId);
  const events: GameEvent[] = [{ type: "priorityPassed", playerId }];
  const passes = state.priorityPasses + 1;

  // R339.1 — the item resolves only once *every* player has passed in
  // sequence, which is one pass per seat rather than two.
  if (passes < state.turnOrder.length) {
    return {
      ok: true,
      state: { ...state, priority: next, priorityPasses: passes },
      events,
    };
  }

  const item = newestItem(state);
  if (item === undefined) return rejected("noShowdown");

  const sourceId = chainItemCardId(item);
  const card = state.cards[sourceId];
  let current: GameState = {
    ...state,
    chain: state.chain.slice(0, -1),
  };

  if (card !== undefined) {
    // A trigger carries its own ability; a spell's rules text is its first.
    // Both are read through the layers rather than off the printed card, so
    // copied rules text and keyword shorthand are as real as printed text.
    // A spell's rules text is its first *resolving* ability. Cards now carry
    // non-resolving ones too — play permissions, additional costs, cost
    // modifiers — and those can be printed above the text that does the work.
    const ability =
      item.kind !== "spell"
        ? item.ability
        : abilitiesOf(current, sourceId).find(
            (each) => each.kind === "activated" || each.kind === "triggered",
          );
    // Neither a passive (read live by the layer pipeline) nor a play permission
    // (read off a card in hand) ever resolves, so both contribute nothing here
    // even if one is somehow reached.
    const resolving =
      ability !== undefined &&
      (ability.kind === "activated" || ability.kind === "triggered")
        ? ability
        : undefined;

    // R820.1.d — "execute the instructions of this chain item one additional
    // time during resolution", once per [Repeat] cost paid. Expressed as a
    // `seq` rather than a loop because an execution can stop mid-way to ask
    // (R321): `seq` folds its remaining steps into the paused effect, so the
    // second execution waits for the first to finish answering.
    //
    // R820.2.a lets each execution choose for itself — both its mode and its
    // targets — so the later copies read later slices of the same flat
    // `targets` list, and the offsets are accumulated rather than a fixed
    // stride: two modes of the same card can want different numbers of things.
    const chosenModes =
      item.kind === "spell"
        ? (item.modes ??
          Array.from({ length: 1 + (item.repeats ?? 0) }, () => 0))
        : [item.mode ?? 0];

    const steps: Effect[] = [];
    let offset = 0;
    for (const mode of chosenModes) {
      if (resolving === undefined) break;
      const arm = modeOf(resolving, mode);
      steps.push(shiftTargets(arm.effect, offset));
      offset += arm.targeting?.filters.length ?? 0;
    }
    // R420.4.a — "when you play a spell" waits for the end of its resolution,
    // and a countered spell never gets here. Last in the sequence, so a spell
    // that stops to ask is not complete until it has its answers.
    const body: Effect =
      steps.length === 1
        ? steps[0]!
        : { op: "seq" as const, steps };
    const effect: Effect =
      item.kind === "spell"
        ? {
            op: "seq",
            steps: [
              body,
              {
                op: "spellCompleted",
                player: item.controller,
                cardId: item.cardId,
                ...(item.playedFrom === undefined ? {} : { from: item.playedFrom }),
                ...(item.spentEnergy === undefined ? {} : { spentEnergy: item.spentEnergy }),
              },
            ],
          }
        : body;

    const sourceLocation = sourceLocationOf(current, item);

    const outcome = execute(current, effect, {
      controller: item.controller,
      sourceId,
      // R359.3.e — a spell's targets are judged again as it resolves.
      targets:
        item.kind === "spell"
          ? stillLegalTargets(current, item)
          : item.kind === "ability"
            ? stillLegalActivatedTargets(current, item)
            : stillLegalAbilityTargets(current, item),
      ...(sourceLocation !== undefined ? { sourceLocation } : {}),
      ...(item.kind === "trigger" && item.sourceAlone !== undefined
        ? { sourceAlone: item.sourceAlone }
        : {}),
      // "There" — the battlefield the inciting event named, which is not
      // always where the source is (Deceiver's is a Legend, and R107.4.b puts
      // the Legend Zone nowhere).
      ...(item.kind === "trigger" && item.eventLocation !== undefined
        ? { eventLocation: item.eventLocation }
        : {}),
      // Lillia, Fae Fawn — "there" is where the move started (R359.3.f.3).
      ...(item.kind === "trigger" && item.moveEndpoints?.[0] !== undefined
        ? { moveOrigin: item.moveEndpoints[0] }
        : {}),
      ...(item.kind === "spell" && item.paidAdditionalCost === true
        ? { paidAdditionalCost: true }
        : {}),
      ...(item.kind === "spell" && item.paidX !== undefined ? { paidX: item.paidX } : {}),
      ...(item.kind === "spell" && item.paidWith !== undefined ? { paidWith: item.paidWith } : {}),
      // A permanent's play effect reads what the costs of playing it named
      // (`PermanentState.paidWith`): Spirit of the Forge's returned gear.
      ...(item.kind === "trigger" && current.permanents[sourceId]?.paidWith !== undefined
        ? { paidWith: current.permanents[sourceId]!.paidWith! }
        : {}),
      // What a trigger's choosing costs named, read the same way.
      ...(item.kind === "trigger" && (item.costChoices ?? []).some((each) => each.length > 0)
        ? { paidWith: item.costChoices!.flat() }
        : {}),
      ...(item.kind === "spell" && item.playedFrom !== undefined
        ? { playedFrom: item.playedFrom }
        : {}),
      // R811.1.d.5 — a unit a hidden spell, or a hidden permanent's play
      // effect, plays goes to the battlefield R811.1.d held its choices to.
      ...(item.kind !== "ability" && item.hiddenAt !== undefined ? { hiddenAt: item.hiddenAt } : {}),
      // R832.1.d (2026-10-09) — what this play showed off: the spell's own,
      // or its source's for a unit's trigger (noted as it triggered).
      ...(item.kind !== "ability" && item.shownOff !== undefined ? { shownOff: item.shownOff } : {}),
    });
    // An effect that stopped to ask leaves the rest of itself on the queue.
    const parked = park(outcome);
    current = parked.state;
    events.push(...parked.events);

    if (item.kind === "spell") {
      // R359.3.d — a resolved spell leaves the chain. Where it goes is
      // `leaveChain`'s business, not this step's.
      const left = leaveChain(current, item, "resolved");
      current = left.state;
      events.push(
        {
          type: "spellResolved",
          playerId: item.controller,
          cardId: item.cardId,
        },
        ...left.events,
      );
    } else if (item.kind === "ability") {
      // R377.2.a — this is the moment "using" or "playing" it is fulfilled.
      events.push({
        type: "abilityResolved",
        playerId: item.controller,
        cardId: sourceId,
        energyCost: baseEnergyCost(item.ability),
      });
    } else {
      events.push({
        type: "triggerResolved",
        playerId: item.controller,
        cardId: sourceId,
      });
    }
  }

  // R424.1.a.3 — the Revealed state "lasts until the resolution of that spell
  // or ability finishes". This is that moment, so it ends here rather than
  // lingering into whatever resolves next.
  if (current.revealed.length > 0) current = { ...current, revealed: [] };

  // R340.2/340.4 — an empty chain reopens the state; otherwise the controller
  // of the new top item receives priority.
  const stillUp = current.chain.length > 0;
  current = {
    ...current,
    priority: stillUp
      ? (current.chain[current.chain.length - 1]?.controller ?? null)
      : null,
    priorityPasses: 0,
  };
  // R346 — "When the last item on the chain resolves and the turn returns to
  // an Open State during a Showdown, Focus passes, and the next Player gains
  // both Focus and Priority." Only for a chain a play opened (R346.1).
  if (!stillUp && current.showdown !== null && current.showdown.focusPassOnClose === true) {
    const { focusPassOnClose: _done, ...showdown } = current.showdown;
    current = {
      ...current,
      showdown: { ...showdown, focus: nextInTurnOrder(current, showdown.focus), consecutivePasses: 0 },
    };
  }

  return awaitDecisions(thenCleanup({ ok: true, state: current, events }));
}

export function endTurn(
  state: GameState,
  playerId: PlayerId,
): ActionResult {
  if (state.turn.player !== playerId) {
    return rejected("notYourTurn");
  }
  // A showdown or an unresolved chain has to settle before the turn can end.
  if (state.showdown !== null || chainExists(state)) {
    return rejected("showdownInProgress");
  }

  // R317 — ending the turn queues its first step and lets the driver walk the
  // rest, pausing at any step that raises a trigger (R335) or needs a decision.
  const worked = runTasks(
    enqueue(state, {
      kind: "turnStep",
      player: playerId,
      step: "ending",
      number: state.turn.number,
    }),
  );
  return { ok: true, state: worked.state, events: worked.events };
}

/** Performs the game action a paid `chosen` cost names, on what it named. */
function performChosenCost(
  state: GameState,
  controller: PlayerId,
  does: Extract<AbilityCost, { kind: "chosen" }>["does"],
  chosen: CardId[],
): { state: GameState; events: GameEvent[] } {
  const player = seatOf(state, controller);

  switch (does) {
    // R422 — from hand to trash, in the order the player named them.
    case "discard":
      return {
        state: withPlayer(state, controller, {
          ...player,
          hand: player.hand.filter((cardId) => !chosen.includes(cardId)),
          ...intoTrash(state, player, chosen),
        }),
        events: [
          ...chosen.map((cardId) => ({
            type: "cardDiscarded" as const,
            playerId: controller,
            cardId,
          })),
          // Endless Riches — banished instead: a banish (Master of Shadows).
          ...banishedInsteadOfTrash(state, controller, chosen),
        ],
      };

    // R412 — a real kill, so death replacements and Deathknells all apply.
    //
    // R372's "the controller of the object being acted on determines the
    // order" cannot be *asked* here: a cost is paid partway through playing a
    // card, and R355 leaves nowhere to stop. Two replacements racing for one
    // death therefore resolve in printed order rather than the controller's.
    // Written up as a deviation; it needs one unit carrying two of them.
    case "kill": {
      let picks: Record<CardId, CardId> = {};
      let outcome = killUnits(state, chosen, picks);
      while (outcome.choice !== undefined) {
        picks = {
          ...picks,
          [outcome.choice.cardId]: outcome.choice.options[0]!.sourceId,
        };
        outcome = killUnits(state, chosen, picks);
      }
      return { state: outcome.state, events: outcome.events };
    }

    case "exhaust": {
      const permanents = { ...state.permanents };
      // R414.1.b — only what was ready becomes exhausted (the pool offers
      // nothing else, `choicePoolFor`).
      const became: CardId[] = [];
      for (const cardId of chosen) {
        const permanent = permanents[cardId];
        if (permanent === undefined) continue;
        if (!permanent.exhausted) became.push(cardId);
        permanents[cardId] = { ...permanent, exhausted: true };
      }
      return {
        state: { ...state, permanents },
        // One cost, paid at once: everything it named is exhausted together.
        events: became.length === 0 ? [] : [{ type: "exhausted", playerId: controller, cardIds: became }],
      };
    }

    // R701–705 — spending a buff is removing it. Kraken Hunter spends several
    // at once, one from each of several units.
    case "spendBuff": {
      const permanents = { ...state.permanents };
      for (const cardId of chosen) {
        const permanent = permanents[cardId];
        if (permanent === undefined) continue;
        // An extra buff (Lee Sin, Ascetic) is spent before the first.
        if ((permanent.extraBuffs ?? 0) > 0) {
          permanents[cardId] = { ...permanent, extraBuffs: permanent.extraBuffs! - 1 };
          continue;
        }
        const { buffed: _spent, ...rest } = permanent;
        permanents[cardId] = rest;
      }
      // Fae Dragon — "When you spend a buff": one event per buff spent.
      return {
        state: { ...state, permanents },
        events: chosen
          .filter((cardId) => state.permanents[cardId] !== undefined)
          .map((cardId) => ({ type: "buffSpent" as const, playerId: controller, cardId })),
      };
    }

    // R416.1 — recycled cards go to the bottom of the Main Deck, in the order
    // the player named them.
    case "recycle":
      return {
        state: withPlayer(state, controller, {
          ...player,
          trash: player.trash.filter((cardId) => !chosen.includes(cardId)),
          mainDeck: [...player.mainDeck, ...chosen],
        }),
        events: chosen.map((cardId) => ({
          type: "cardRecycled" as const,
          playerId: controller,
          cardId,
        })),
      };

    // R427 — Iron Revenant's "Banish a unit or gear from your trash": each
    // named card goes from its owner's trash to their Banishment. R427.2.a: a
    // banish is not a kill, so nothing dies. Master of Shadows' "when you
    // banish a card you own" sees each one.
    case "banish": {
      let current = state;
      const events: GameEvent[] = [];
      for (const cardId of chosen) {
        const owner = current.turnOrder.find((id) => current.players[id]?.trash.includes(cardId));
        if (owner === undefined) continue;
        const seat = seatOf(current, owner);
        current = withPlayer(current, owner, {
          ...seat,
          trash: seat.trash.filter((id) => id !== cardId),
          banished: [...seat.banished, cardId],
        });
        events.push({ type: "banished", playerId: owner, cardId });
      }
      return { state: current, events };
    }

    // R56 — the *owner's* hand, which need not be the controller's.
    case "returnToHand": {
      let current = state;
      const events: GameEvent[] = [];
      for (const cardId of chosen) {
        const permanent = current.permanents[cardId];
        if (permanent === undefined) continue;
        const owner = ownerOf(permanent);
        const { [cardId]: _gone, ...permanents } = current.permanents;
        // R186.1 — a token put into a hand ceases to exist.
        const token = current.cards[cardId]?.isToken === true;
        current = {
          ...current,
          permanents,
          players: {
            ...current.players,
            [owner]: {
              ...seatOf(current, owner),
              hand: token
                ? seatOf(current, owner).hand
                : [...seatOf(current, owner).hand, cardId],
            },
          },
        };
        events.push({ type: "returnedToHand", playerId: owner, cardId, from: permanent.location });
      }
      // R124.1 — off the board, nothing tracked on them carries over.
      // Runeblade Anvil — returned as a cost, it has still left the board.
      return { state: forgetDeparted(state, current), events: [...events, ...leftBoardEvents(state, current, events)] };
    }

    default: {
      const unhandled: never = does;
      void unhandled;
      return { state, events: [] };
    }
  }
}

/**
 * What a "pay" cost comes to as it is paid: the printed amount less the
 * reductions the cost itself names (R356.4), Energy only and never below zero.
 * Shared with [Weaponmaster], which prices an Equip cost "as though that Equip
 * ability was being activated" (R821.1.c.2) without activating it.
 */
export function owedOn(
  state: GameState,
  cost: Extract<AbilityCost, { kind: "pay" }>,
  context: EffectContext,
): Cost {
  const { controller } = context;
  const less =
    cost.lessPerFriendly === undefined
      ? 0
      : Object.values(state.permanents).filter(
          (permanent) =>
            // R477.1.a — friendly is who controls it now, not who it came in with.
            controllerOf(state, permanent.cardId) === controller &&
            isUnit(state, permanent.cardId) &&
            keywordsOf(state, permanent.cardId).includes(cost.lessPerFriendly!),
        ).length;
  const runesOff = cost.lessPerRune === true ? seatOf(state, controller).runes.length : 0;
  // Hextech Gauntlets — "reduced by the Might of the unit you choose".
  const chosenUnit = cost.lessByMightOfTarget === undefined ? undefined : context.targets[cost.lessByMightOfTarget];
  const mightOff =
    chosenUnit !== undefined && state.permanents[chosenUnit] !== undefined ? Math.max(0, mightOf(state, chosenUnit)) : 0;
  // Baccai Sandspinner — "costs [3] less if you control 4 or fewer runes".
  const ifOff = cost.lessIf !== undefined && conditionHolds(state, cost.lessIf.when, context) ? cost.lessIf.energy : 0;
  const off = less + runesOff + ifOff + mightOff;
  return off === 0 ? cost.cost : { ...cost.cost, energy: Math.max(0, cost.cost.energy - off) };
}

/**
 * Pays one ability cost, or returns undefined if it can't be paid. Only rune
 * sources are handled so far — recycling a main-deck card as a cost (Ekko,
 * Recurrent's "Recycle me") needs permanents to be recyclable first.
 */
export function payAbilityCost(
  state: GameState,
  cost: AbilityCost,
  context: EffectContext,
  /** R355.1 — what this cost's `chosen` entry named, if it names anything. */
  chosen: CardId[] = [],
): { state: GameState; events: GameEvent[] } | undefined {
  const { controller, sourceId } = context;
  const player = seatOf(state, controller);
  const rune = state.runes[sourceId];
  const permanent = state.permanents[sourceId];

  switch (cost.kind) {
    // R414.1.b — an already-exhausted object can't be exhausted again. Runes
    // and permanents both track this, so either can pay it.
    // R383.3.b — "pay [1]" written into the front of a triggered ability's
    // effect is that ability's base cost, so it is paid to finalize.
    case "pay": {
      const owed = owedOn(state, cost, context);
      const remaining = spend(player.runePool, owed, {
        kind: "activateAbility",
        // Fire Below the Mountain — "…or use gear abilities". The source's
        // type is what a restriction naming a type's own abilities asks for.
        ...(state.cards[sourceId] === undefined
          ? {}
          : { sourceType: state.cards[sourceId].type }),
        inShowdown: state.showdown !== null,
      });
      if (remaining === undefined) return undefined;
      return {
        state: withPlayer(state, controller, { ...player, runePool: remaining }),
        events: [
          {
            type: "costPaid",
            playerId: controller,
            cardId: sourceId,
            cost: owed,
            forAbility: true,
          },
        ],
      };
    }

    // R728 — XP is a plain number on the player, so the cost is a subtraction
    // that fails when the player is short.
    case "spendXP": {
      if (player.xp < cost.amount) return undefined;
      return {
        state: withPlayer(state, controller, {
          ...player,
          xp: player.xp - cost.amount,
        }),
        events: [
          { type: "xpGained", playerId: controller, amount: -cost.amount },
        ],
      };
    }

    // R701–705 — "Spend my buff". The buff is the cost, so an unbuffed source
    // simply cannot pay it.
    case "spendBuff": {
      if (permanent === undefined || permanent.buffed !== true) return undefined;
      // Fae Dragon — "When you spend a buff".
      const spent: GameEvent[] = [{ type: "buffSpent", playerId: controller, cardId: sourceId }];
      if ((permanent.extraBuffs ?? 0) > 0) {
        return {
          state: { ...state, permanents: { ...state.permanents, [sourceId]: { ...permanent, extraBuffs: permanent.extraBuffs! - 1 } } },
          events: spent,
        };
      }
      const { buffed: _spent, ...rest } = permanent;
      return {
        state: {
          ...state,
          permanents: { ...state.permanents, [sourceId]: rest },
        },
        events: spent,
      };
    }

    // R442.1.a — an unempowered source cannot pay this; as a cost that is a
    // refusal, where R442.1.a.1 makes the *effect* silently do nothing.
    case "disempowerSelf": {
      // R107.4.c — Heart of the Tempest's "Disempower me" is paid by a Legend,
      // whose status lives on its player.
      // An added legend (R107.4.d.1) keeps its own (`withLegendStatus`).
      if (legendSeat(state, sourceId) !== undefined) {
        if (!legendEmpowered(state, sourceId)) return undefined;
        return {
          state: withLegendStatus(state, sourceId, { empowered: false }),
          events: [
            { type: "disempowered", playerId: controller, cardId: sourceId },
          ],
        };
      }
      if (permanent === undefined || permanent.empowered !== true) {
        return undefined;
      }
      const { empowered: _spent, empowerCount: _count, ...rest } = permanent;
      return {
        state: {
          ...state,
          permanents: { ...state.permanents, [sourceId]: rest },
        },
        events: [
          { type: "disempowered", playerId: controller, cardId: sourceId },
        ],
      };
    }

    // R355.1 — the choice was made as the card was played, so paying is a
    // matter of checking what was named and then performing the game action.
    //
    // The pool is read from the state *as it stands now*, which is after R354
    // step 1 has emptied the played card's zone. That is what stops "discard 1
    // as an additional cost" from being paid with the very card being played.
    case "chosen": {
      const pool = choicePoolFor(state, controller, cost, sourceId);
      // R355.8 — "any number" includes none, so only a stated count is checked.
      if (cost.count !== "any" && chosen.length !== cost.count) return undefined;
      // R355.5.a — one object cannot answer the same choice twice.
      if (new Set(chosen).size !== chosen.length) return undefined;
      if (chosen.some((cardId) => !pool.includes(cardId))) return undefined;
      return performChosenCost(state, controller, cost.does, chosen);
    }

    // R107.4.c — the Legend's exhausted state lives on the player, since it
    // has no permanent to carry one.
    case "exhaustLegend": {
      // R355.10.g (2026-10-09) — "your legend": with a second legend in the
      // zone (Neeko, Blending In) its controller chooses which, named by the
      // play or activation (`exhaustLegend`, passed here as `chosen`). Not
      // named, the first ready one pays: the Champion Legend, then an added
      // one. "Exhaust me" on a legend (`cost.legend`) is that legend alone.
      const named = cost.legend ?? chosen[0];
      const legendId =
        named === undefined
          ? legendsIn(player).find((id) => !legendExhausted(state, id))
          : legendsIn(player).includes(named) && !legendExhausted(state, named)
            ? named
            : undefined;
      if (legendId === undefined) {
        return undefined;
      }
      return {
        state: withLegendStatus(state, legendId, { exhausted: true }),
        events: [
          { type: "objectExhausted", playerId: controller, cardId: legendId },
        ],
      };
    }

    case "exhaustSelf": {
      if (rune !== undefined) {
        if (rune.exhausted) return undefined;
        return {
          state: {
            ...state,
            runes: { ...state.runes, [sourceId]: { ...rune, exhausted: true } },
          },
          events: [],
        };
      }
      // R107.4.c — the Champion Legend has no permanent, so its exhausted
      // state lives on the player. Gloomist pays with it.
      // An added legend (R107.4.d.1) keeps its own (`withLegendStatus`).
      if (legendSeat(state, sourceId) !== undefined) {
        if (legendExhausted(state, sourceId)) return undefined;
        return {
          state: withLegendStatus(state, sourceId, { exhausted: true }),
          events: [],
        };
      }
      if (permanent !== undefined) {
        if (permanent.exhausted) return undefined;
        return {
          state: {
            ...state,
            permanents: {
              ...state.permanents,
              [sourceId]: { ...permanent, exhausted: true },
            },
          },
          // "When I become exhausted" — paying with it is becoming exhausted.
          events: [{ type: "exhausted", playerId: controller, cardIds: [sourceId] }],
        };
      }
      return undefined;
    }

    // R187.5 — "Kill this": R412's kill of the source, so replacements and
    // Deathknells see a death. A token then ceases to exist (R186.1).
    case "killSelf": {
      if (permanent === undefined) return undefined;
      const killed = killUnits(state, [sourceId]);
      // R372 cannot be asked partway through a cost; a death with two
      // replacements to order takes the first, as `performChosenCost` does.
      if (killed.choice !== undefined) {
        const picked = killUnits(state, [sourceId], {
          [sourceId]: killed.choice.options[0]!.sourceId,
        });
        return { state: picked.state, events: picked.events };
      }
      return { state: killed.state, events: killed.events };
    }

    // R427 — straight to its owner's Banishment, and not a kill (R427.2.a).
    case "banishSelf": {
      if (permanent === undefined) return undefined;
      const owner = ownerOf(permanent);
      const { [sourceId]: _gone, ...permanents } = state.permanents;
      const theirs = seatOf(state, owner);
      return {
        // R124.1 — off the board, nothing tracked on it carries over.
        state: forgetObjects({
          ...state,
          permanents,
          players: {
            ...state.players,
            // R186.1 — a token banished ceases to exist rather than landing.
            [owner]:
              state.cards[sourceId]?.isToken === true
                ? theirs
                : { ...theirs, banished: [...theirs.banished, sourceId] },
          },
        }, [sourceId]),
        events: [{ type: "banished", playerId: owner, cardId: sourceId }],
      };
    }

    // R440.3.a — a Burn listed as a cost is performed like any other, and
    // R440.4 still burns out a short deck on the way through.
    case "burn": {
      // The same action the [Burn X] effect performs; it never stops to ask.
      const burned = execute(state, { op: "burn", count: cost.count }, context);
      return { state: burned.state, events: burned.events };
    }

    // R416.1.b — runes recycle to the bottom of the rune deck. No ready
    // requirement, so an exhausted rune can still pay this. Recycling a
    // main-deck permanent goes to the Main Deck instead and isn't modelled yet.
    case "recycleSelf": {
      // Ekko, Recurrent — "[Deathknell] — Recycle me to …": R383.3.b's base
      // cost, paid by a card that has died and is in its owner's trash.
      // R416.1 — a main-deck card recycles to the bottom of the Main Deck.
      if (rune === undefined && permanent === undefined && player.trash.includes(sourceId)) {
        return {
          state: withPlayer(state, controller, {
            ...player,
            trash: player.trash.filter((id) => id !== sourceId),
            mainDeck: [...player.mainDeck, sourceId],
          }),
          events: [{ type: "cardRecycled", playerId: controller, cardId: sourceId }],
        };
      }
      if (rune === undefined) {
        return undefined;
      }
      const { [sourceId]: _removed, ...remainingRunes } = state.runes;
      return {
        state: {
          ...withPlayer(state, controller, {
            ...player,
            runes: player.runes.filter((id) => id !== sourceId),
            runeDeck: [...player.runeDeck, sourceId],
          }),
          runes: remainingRunes,
        },
        events: [{ type: "runeRecycled", playerId: controller, cardId: sourceId }],
      };
    }

    default: {
      const unhandled: never = cost;
      return undefined;
    }
  }
}

function controlsSource(
  state: GameState,
  playerId: PlayerId,
  sourceId: CardId,
): boolean {
  const player = seatOf(state, playerId);
  return (
    player.runes.includes(sourceId) ||
    // R107.4.c — "The Champion Legend here is a Game Object", and several
    // print an activated ability. It is not a permanent and never will be:
    // R107.4.b makes the Legend Zone not a location, and R107.4.d says the
    // Legend cannot be moved out of it.
    // R107.4.d.1 (2026-10-09) — so is a legend an effect added beside it.
    legendsIn(player).includes(sourceId) ||
    // R190.6 — a battlefield's controller is the "you" of its text.
    state.battlefields[sourceId]?.controller === playerId ||
    (state.permanents[sourceId] !== undefined &&
      controllerOf(state, sourceId) === playerId)
  );
}

/**
 * R355.10.g (2026-10-09) — "If a player controls multiple legends, they
 * choose one": the legend a play or activation named to pay "exhaust your
 * legend", as that cost's answer. Only an `exhaustLegend` cost that names no
 * legend of its own takes it (Starry-Eyed Songstress's "exhaust me" does).
 */
function legendAnswer(cost: AbilityCost, legend: CardId | undefined): CardId[] {
  return cost.kind === "exhaustLegend" && cost.legend === undefined && legend !== undefined ? [legend] : [];
}

/**
 * R206.1 — "Effects that need to determine an ability's cost for any purpose use
 * its base cost, ignoring any alterations to that base cost unless otherwise
 * specified", and its first example is Curator of the Sands. The base cost is
 * the one listed before the ":" (R404.1.a): the Energy of its `pay` costs as
 * printed, before a battlefield's discount (Piltovan Forge, R356.4), the
 * ability's own "costs [1] less" and a Deflect tax.
 */
function baseEnergyCost(ability: ActivatedAbility): number {
  return ability.costs.reduce((sum, cost) => (cost.kind === "pay" ? sum + cost.cost.energy : sum), 0);
}

export function activateAbility(
  state: GameState,
  playerId: PlayerId,
  sourceId: CardId,
  abilityIndex: number,
  targets: CardId[] = [],
  mode = 0,
  costChoices: CardId[][] = [],
  /** R355.10.g (2026-10-09) — which legend pays "exhaust your legend" (`legendAnswer`). */
  exhaustLegend?: CardId,
): ActionResult {
  const card = state.cards[sourceId];
  if (card === undefined) {
    return rejected("cardNotFound");
  }

  const ability = abilitiesOf(state, sourceId)[abilityIndex];
  // Only activated abilities can be activated; triggered ones fire on their own.
  if (ability === undefined || ability.kind !== "activated") {
    return rejected("abilityNotFound");
  }

  if (
    !controlsSource(state, playerId, sourceId) &&
    // Black Market — "Each player may use this ability ... (even if they
    // don't control this battlefield)": its activator controls it (R190.6.c).
    !(ability.anyPlayer === true && state.battlefields[sourceId] !== undefined)
  ) {
    return rejected("sourceNotControlled");
  }

  // R381 — by default an activated ability may only be used on its
  // controller's turn, in an Open State. [Action] and [Reaction] widen that
  // (R806, R813). With no chain yet the state is always Open, so only the
  // turn restriction is enforceable here.
  if (ability.timing === "default" && state.turn.player !== playerId) {
    return rejected("notYourTurn");
  }
  // R308.1.a — "Only cards and abilities with the Action or Reaction keywords
  // can be played or activated in a Showdown State": an unmarked ability
  // (Equip, Unforgiven's move) waits until the showdown is over.
  if (ability.timing === "default" && state.showdown !== null) {
    return rejected("wrongTiming");
  }
  // R309.1.a — "Only cards and abilities with the Reaction keyword can be
  // played or activated in a Closed State": with a chain up, an unmarked
  // ability waits for it to resolve, like an [Action] one does below.
  if (ability.timing === "default" && chainExists(state)) {
    return rejected("wrongTiming");
  }
  // R806.1.c.2 — "[Action][>]": "This can be activated during showdowns on
  // any player's turn", on top of R381's own turn. Neither lifts R381's Open
  // State: with something on the chain only [Reaction] may act (R813), so an
  // [Action] ability waits for it to resolve like an [Action] spell does.
  if (ability.timing === "action") {
    if (chainExists(state)) return rejected("wrongTiming");
    if (state.turn.player !== playerId && state.showdown === null) {
      return rejected("notYourTurn");
    }
  }

  // R338.1 — "The player with Priority may" play an ability on the chain, as
  // `playSpell` asks. An Add is the exception, usable "at any time that spells or
  // abilities require resources be paid" (R430.3), and goes on nothing.
  const isAdd = addAbility(state, sourceId, abilityIndex);
  if (!isAdd && chainExists(state) && state.priority !== playerId) {
    return rejected("notYourPriority");
  }

  // "Use only once per turn." R383.3.e.1's shape for an activated ability:
  // once it has been used that many times it cannot be used again, so it stops
  // being a legal move rather than resolving to nothing.
  const useTally = `use:${sourceId}#${abilityIndex}`;
  if (
    ability.usesPerTurn !== undefined &&
    (state.triggeredThisTurn[useTally] ?? 0) >= ability.usesPerTurn
  ) {
    return rejected("abilityNotFound");
  }

  // R827.1.c.1 — "Play only if not Empowered." A printed restriction on
  // playing the ability at all, so it is checked before anything is chosen or
  // paid, and `legalActions` stops offering the move once it fails.
  if (
    ability.when !== undefined &&
    !conditionHolds(state, ability.when, {
      controller: playerId,
      sourceId,
      targets,
    })
  ) {
    return rejected("abilityNotFound");
  }

  // "Choose one —" is one of those choices too, and it comes first: which
  // targets the ability wants depends on the arm taken.
  if (ability.modes !== undefined) {
    if (mode < 0 || mode >= ability.modes.length) return rejected("invalidMode");
  }
  // Udyr, Wildman — "Choose one you've not chosen this turn".
  const modeTally = `activatedMode:${sourceId}#${abilityIndex}:${mode}`;
  if (ability.modesOncePerTurn === true && (state.triggeredThisTurn[modeTally] ?? 0) > 0) {
    return rejected("invalidMode");
  }

  // R355.5 / R818.1.b.1 — an activated ability's choices are made as it is
  // activated, and Equip's chosen unit is one of them.
  const arm = modeOf(ability, mode);
  const filters = arm.targeting?.filters ?? [];
  if (targets.length !== filters.length) return rejected("wrongTargetCount");
  for (const [index, filter] of filters.entries()) {
    const legal = legalTargets(
      state,
      playerId,
      filter,
      sourceId,
      undefined,
      undefined,
      undefined,
      targets.slice(0, index),
    );
    if (!legal.includes(targets[index]!)) return rejected("invalidTarget");
  }

  const context: EffectContext = { controller: playerId, sourceId, targets };

  let current =
    ability.usesPerTurn === undefined
      ? state
      : {
          ...state,
          triggeredThisTurn: {
            ...state.triggeredThisTurn,
            [useTally]: (state.triggeredThisTurn[useTally] ?? 0) + 1,
          },
        };
  if (ability.modesOncePerTurn === true) {
    current = {
      ...current,
      triggeredThisTurn: { ...current.triggeredThisTurn, [modeTally]: 1 },
    };
  }
  const events: GameEvent[] = [];
  // R809.1.c — "Spells and abilities an opponent controls that target [me]
  // cost … more to play as an additional cost", so an ability pays it too.
  const deflect = deflectTax(state, playerId, targets);
  // Piltovan Forge, Risen Altar — a battlefield's discount on this ability's
  // resource cost (R356.4), taken off its "pay" as it is activated.
  const discounted: AbilityCost[] = ability.costs.map((each) =>
    each.kind === "pay"
      ? { ...each, cost: discountAbilityCost(state, playerId, sourceId, arm.effect.op === "empowerSelf", each.cost) }
      : each,
  );
  // Piltovan Forge — "the first friendly gear activated ability played each turn".
  if (state.cards[sourceId]?.type === "gear" && state.permanents[sourceId] !== undefined) {
    const tally = gearAbilityTally(playerId);
    current = {
      ...current,
      triggeredThisTurn: { ...current.triggeredThisTurn, [tally]: (current.triggeredThisTurn[tally] ?? 0) + 1 },
    };
  }
  const costs: AbilityCost[] =
    deflect === undefined ? discounted : [...discounted, deflect];
  let choiceIndex = 0;
  let legendAsked = false;
  for (const cost of costs) {
    // R355.1 — an activated ability's choosing costs are answered the same way
    // a played card's are: as it is activated, in the order they are paid.
    const legend = legendAnswer(cost, exhaustLegend);
    if (legend.length > 0) legendAsked = true;
    const chosen =
      cost.kind === "chosen" ? (costChoices[choiceIndex++] ?? []) : legend;
    const paid = payAbilityCost(current, cost, context, chosen);
    if (paid === undefined) {
      return rejected("cannotPayAbilityCost");
    }
    current = paid.state;
    events.push(...paid.events);
  }
  // A legend named with no "exhaust your legend" to pay is a malformed action.
  if (exhaustLegend !== undefined && !legendAsked) return rejected("wrongCostChoiceCount");
  // R355.1 — one answer per cost that names something, and no more.
  if (costChoices.length > choiceIndex) return rejected("wrongCostChoiceCount");

  // Runes are left out of these reports: they are activated constantly and
  // nothing watches.
  const declared: GameEvent[] = [
    // Costs of one activation are paid as one: "exhaust me and two
    // friendly units" exhausts all three at the same time.
    ...exhaustedTogether(events),
    ...(state.runes[sourceId] === undefined
      ? [{ type: "abilityActivated" as const, playerId, cardId: sourceId }]
      : []),
  ];
  const energyCost = baseEnergyCost(ability);

  // R337.2 / R401.2 — "When an Ability with the [Add] action is finalized it
  // resolves immediately": no chain to wait on, no priority, nothing to answer.
  if (isAdd) {
    const parked = park(execute(current, arm.effect, context));
    return {
      ok: true,
      state: parked.state,
      events: [
        ...declared,
        ...parked.events,
        // R377.2.a — and that is when using it is fulfilled.
        ...(state.runes[sourceId] === undefined
          ? [{ type: "abilityResolved" as const, playerId, cardId: sourceId, energyCost }]
          : []),
      ],
    };
  }

  // R377.3 / R402.1 — on the chain first and paid for after (R405), so what the
  // costs raised sits above it: R818.1.c.1, "If paying costs or making choices
  // for this ability causes triggered abilities to trigger, they will be placed
  // on the chain above this ability". Costs only ever append to the chain.
  const below = state.chain.length;
  const item: ChainItem = {
    kind: "ability",
    sourceId,
    ability,
    controller: playerId,
    targets,
    ...(ability.modes === undefined ? {} : { mode }),
  };
  return {
    ok: true,
    state: {
      ...current,
      chain: [...current.chain.slice(0, below), item, ...current.chain.slice(below)],
      // R337.4 — its controller has priority first; R377.3.b.2 — "Opponents have
      // an opportunity to respond", and it resolves once all have passed (R339.1).
      priority: playerId,
      priorityPasses: 0,
    },
    events: declared,
  };
}

/**
 * R337.2 / R401.2 — the one kind of activated ability that does not wait on the
 * chain: nothing but Adds, whichever timing it prints (Malzahar, Fanatic's is
 * [Action]), including one that pays as it resolves (R204.3: Ancient Henge,
 * Hextech Anomaly). `addsResources` below is the narrower question of what may be
 * used while paying for something else (R357.1.a needs the [Reaction] tag).
 */
export function addAbility(state: GameState, sourceId: CardId, abilityIndex: number): boolean {
  if (state.runes[sourceId] !== undefined) return true;
  const ability = abilitiesOf(state, sourceId)[abilityIndex];
  if (ability?.kind !== "activated" || ability.modes !== undefined) return false;
  const onlyAdds = (effect: Effect): boolean =>
    effect.op === "addEnergy" ||
    effect.op === "addPower" ||
    effect.op === "payXEnergyAddPower" ||
    effect.op === "payXAddEnergy" ||
    (effect.op === "seq" && effect.steps.length > 0 && effect.steps.every(onlyAdds));
  return onlyAdds(ability.effect);
}

/**
 * R429 / R444.2.c — an ability that Adds resources with [Reaction]: a rune's
 * two, Seal of Discord's, a Gold token's. These are the ones a player may use
 * while paying for something else.
 */
export function addsResources(
  state: GameState,
  sourceId: CardId,
  abilityIndex: number,
): boolean {
  if (state.runes[sourceId] !== undefined) return true;
  const ability = abilitiesOf(state, sourceId)[abilityIndex];
  if (ability?.kind !== "activated" || ability.timing !== "reaction") {
    return false;
  }
  const op = ability.effect.op;
  return op === "addEnergy" || op === "addPower";
}

export function applyAction(state: GameState, action: Action): ActionResult {
  // R709 — the board is noted before the action when it never has been, so a
  // unit the action carries to 5 Might has something to have crossed from.
  const result = applyActionNow(withMightSeen(state), action);
  if (!result.ok) return result;
  // Void Rush's banished card used to be drawn here once its permission
  // lapsed ("Draw any you did not play"). Spiritforged errata (2026-01-14):
  // "Draw any you didn't banish", so it stays in Banishment.
  return { ...result, state: lapseImmediateGrants(state, action, result.state) };
}

/**
 * Fizz's "you may play a spell from your trash" is a grant standing in for a
 * play made as the ability resolves, so it lapses once its holder does
 * anything else with the chain empty. Only grants that were there before the
 * action are touched: Fizz played in this same action keeps the one it just
 * gave, and a grant used by this action is already gone.
 */
function lapseImmediateGrants(before: GameState, action: Action, after: GameState): GameState {
  if (before.chain.length > 0) return after;
  // Adding the resources to pay for the granted play (tapping or recycling a
  // rune for Fizz's Power cost) is part of making that play, not "another
  // action"; lapsing on it made every spell with a Power cost unplayable.
  if (action.type === "activateAbility" && addsResources(before, action.sourceId, action.abilityIndex)) return after;
  const player = (action as { playerId?: PlayerId }).playerId;
  if (player === undefined) return after;
  const earlier = new Set(before.modifiers.map((m) => m.id));
  const kept = after.modifiers.filter(
    (m) =>
      !(
        earlier.has(m.id) &&
        m.targetId === player &&
        (m.modification.op === "playFromTrash" || m.modification.op === "playFromBanishment" || m.modification.op === "playFromHand") &&
        (m.modification as { immediate?: true }).immediate === true
      ),
  );
  return kept.length === after.modifiers.length ? after : { ...after, modifiers: kept };
}

function applyActionNow(state: GameState, action: Action): ActionResult {
  if (state.winner !== null) {
    return rejected("gameOver");
  }
  // R650 — "at any time" means exactly that: a player who wants to leave is
  // not made to answer an outstanding decision first, and R651.3 withdraws
  // the question along with them.
  if (action.type === "concede") {
    if (!state.turnOrder.includes(action.playerId)) {
      return rejected("notYourTurn");
    }
    const left = concede(state, action.playerId);
    return thenCleanup(
      { ok: true, state: left.state, events: left.events },
      { scanned: true },
    );
  }
  // R320.1 — nothing finalizes or resolves while a choice is outstanding.
  // R357.1.a is the exception: while paying a cost, its payer "can use
  // activated abilities with the Reaction tag that Add resources". Deciding
  // whether to perform an optional trigger is where its cost gets paid, so
  // that player may tap or recycle their own runes to fund it.
  //
  // R444.2.c is the wider statement of the same permission — "at any time that
  // they are instructed to Pay resources" — which is why a question whose
  // answer leads straight to a payment (The Harrowing's Power cost) is funded
  // the same way, and why the funding may come from any [Reaction] ability
  // that Adds (Seal of Discord, a Gold token) and not only from a rune.
  const fundingOptionalCost =
    state.pending !== null &&
    (state.pending.prompt.kind === "confirmOptional" ||
      state.pending.prompt.kind === "chooseTargets" ||
      state.pending.prompt.kind === "chooseMode" ||
      // R357.1.a — and while saying what a trigger's cost is paid with.
      state.pending.prompt.kind === "chooseCost" ||
      // Hard Bargain's "unless its controller pays [2]": an instruction to pay,
      // so R444.2.c lets the runes be used while answering it.
      state.pending.prompt.kind === "payOrDecline" ||
      ((state.pending.prompt.kind === "chooseFromRevealed" || state.pending.prompt.kind === "chooseOne") &&
        state.pending.prompt.mayFund === true)) &&
    action.type === "activateAbility" &&
    action.playerId === state.pending.player &&
    addsResources(state, action.sourceId, action.abilityIndex);
  if (state.pending !== null && action.type !== "decide" && !fundingOptionalCost) {
    return rejected("decisionPending");
  }

  switch (action.type) {
    case "drawCard":
      return thenCleanup(drawCard(state, action.playerId));
    case "playUnitFromHand":
      // R347.2.a — a unit played during a showdown (a hidden one flipped at
      // Reaction speed, or an [Ambush]) is a play like a spell: the passes in
      // sequence start again, so the other player gets to answer it, and
      // Focus passes once its chain has closed (`permanentPlayFocus`).
      return permanentPlayFocus(state, thenCleanup(
        showdownPlay(state, false, playUnitFromHand(
          state,
          action.playerId,
          action.cardId,
          action.destination,
          action.payOptional,
          action.costChoices,
          action.playFrom,
          action.showOff,
          action.declineDiscount === true,
          action.exhaustLegend,
          action.discountPower === true,
        )),
      ));
    case "standardMove":
      return thenCleanup(
        standardMove(state, action.playerId, action.cardId, action.destination, action.alsoMove),
      );
    case "passFocus":
      return passFocus(state, action.playerId);
    case "hide":
      return hide(
        state,
        action.playerId,
        action.cardId,
        action.battlefieldId,
        action.alternativeCost === true,
      );
    case "passPriority":
      return passPriority(state, action.playerId);
    case "decide":
      return decide(state, action.playerId, {
        ...(action.targets !== undefined ? { targets: action.targets } : {}),
        ...(action.perform !== undefined ? { perform: action.perform } : {}),
      });
    case "playSpell":
      return thenCleanup(
        showdownPlay(state, false, withChoices(state, action.playerId, action.cardId, action.targets, playSpell(
          state,
          action.playerId,
          action.cardId,
          action.targets,
          action.payOptional,
          action.payRepeats,
          action.playFrom,
          action.modes,
          action.costChoices,
          action.showOff,
          action.payLegend,
          action.payX,
          action.exhaustLegend,
          action.discountPower === true,
        ))),
      );
    case "endTurn":
      // endTurn drives the queue itself, so its events are already scanned.
      return thenCleanup(endTurn(state, action.playerId), { scanned: true });
    case "activateAbility":
      return thenCleanup(showdownPlay(state, addAbility(state, action.sourceId, action.abilityIndex), withChoices(state, action.playerId, action.sourceId, action.targets, activateAbility(
        state,
        action.playerId,
        action.sourceId,
        action.abilityIndex,
        action.targets,
        action.mode,
        action.costChoices,
        action.exhaustLegend,
      ))));
    default: {
      const unhandled: never = action;
      return rejected("cardNotFound");
    }
  }
}
