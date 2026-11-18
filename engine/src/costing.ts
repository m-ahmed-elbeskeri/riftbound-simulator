import { addCosts } from "./cost.js";
import type { AbilityCost, CostAuraAbility } from "./abilities.js";
import type { PlayZone } from "./zones.js";
import { FREE } from "./cost.js";
import {
  characteristicsOf,
  controllerOf,
  isUnit,
  keywordsOf,
  mightOf,
  resourcePartOf,
  deflectIgnoredFor,
} from "./layers.js";
import { legalTargets } from "./decisions.js";
import { holds, tagsAmongUnits } from "./conditions.js";
import type { Condition } from "./conditions.js";
import type { CardId, Cost, GameState, Location, PlayerId, PlaySource, PowerCount } from "./state.js";
import { permissionSurcharge } from "./play.js";
import { legendsIn, legendsOf, seatOf, cardIsType } from "./state.js";

/**
 * R477.3 arithmetic applied to a Cost rather than to Might. Kept out of the
 * layer pipeline on purpose: that pipeline runs over permanents, and a cost is
 * modified while the card is still in a hand, where R711 reads it as printed.
 * See ROADMAP §3b.
 */
export interface CostModifier {
  /** Subtracted component-wise, floored at zero. */
  reduce: Partial<Cost>;
  /** Absent means always. Noxus Hopeful's is `{ kind: "legion" }`. */
  when?: Condition;
  /**
   * Rhasa the Sunderer — "I cost [1] less **for each card in your trash**".
   * The reduction is applied once per card in the paying player's trash,
   * counted as the cost is determined (R356.4).
   */
  perCardInTrash?: true;
  /** Daisy! — "Reduce my cost by [1] for each of the following tags among your units". */
  perTagAmong?: string[];
  /** Needlessly Large Yordle — "for each point you scored from holding this turn". */
  perHoldPoint?: true;
  /** Shadowblade Lurker — "for each card **with my name** in your trash". */
  perOwnNameInTrash?: true;
  /**
   * Drag Under — "I cost [2] less to play **from anywhere other than your
   * hand**". R419.1.a makes the hand one of two default zones; the Champion
   * Zone, a Facedown Zone, the trash and any effect's play all qualify. Asked
   * of the zone the play comes from (`CostOptions.playedFrom`).
   */
  notFromHand?: true;
  /**
   * Battering Ram — "I cost [1] less for each card you've played this turn":
   * once per card the paying player has played this turn (R812.1.c's list).
   */
  perCardPlayedThisTurn?: true;
  /** Battering Ram — "…to a minimum of [1]": this reduction stops at that Energy. */
  minimumEnergy?: number;
  /** Plaza Guardian — "I cost [1] less for each gear you control." */
  perFriendlyGear?: true;
  /**
   * Brazen Buccaneer — "As you play me, you may discard 1 as an additional
   * cost. **If you do**, reduce my cost by [2]": applies only to a play that
   * paid its optional additional cost (R356.2.b, R356.4).
   */
  ifPaidOptional?: true;
  /**
   * Sky Splitter — "This spell's Energy cost is reduced by the highest Might
   * among units you control": once per point of that Might, read as the cost
   * is determined (R356.4).
   */
  perHighestMight?: true;
  /**
   * Jaull-Fish — "I cost [2] less for each of your [Mighty] units": once per
   * unit its player controls with Might 5 or more (R708), read through the
   * layers as the cost is determined (R356.4).
   */
  perMightyUnit?: true;
  /**
   * Bloodscent Swarm — "I cost [2] less for each battlefield you've conquered
   * this turn": once per battlefield the paying player has conquered this
   * turn (R471.2.a), counted off the tallies `score` keeps as each conquest
   * happens (`conquered:<player>:<battlefield>`, scoring.ts), whether or not
   * a point came of it.
   */
  perConqueredThisTurn?: true;
  /**
   * Party Crasher — "I cost [1] less for each exhausted unit you control":
   * once per unit its player controls that is exhausted (R414) as the cost
   * is determined (R356.4).
   */
  perExhaustedUnit?: true;
  /**
   * Decree of Insight — "Ignore [Deflect] while paying this spell's cost."
   * R809.1.c's Mandatory Additional Cost is simply not added for this card's
   * own choices; it reduces nothing else, so `reduce` is empty beside it.
   */
  ignoreDeflect?: true;
}

/**
 * `cost` less `by`, as R356.4 applies a discount. Exported for a reduction
 * applied outside the playing of a card ([Weaponmaster], R821.1.c).
 */
export const lessCost = (cost: Cost, by: Cost): Cost => subtract(cost, by);

function subtract(cost: Cost, by: Cost): Cost {
  // R135.2.e.5.b — [A] stands in for Power of any Domain, so an [A] reduction
  // (Astral Heron's "[2][A][A] less") comes off an [A] cost first and then off
  // Domain Power, rather than vanishing against a card that costs only [C].
  const fromAny = Math.min(by.anyPower, cost.anyPower);
  let left = by.anyPower - fromAny;
  const power: PowerCount = { ...reducePower(cost.power, by.power) };
  for (const [domain, amount] of Object.entries(power)) {
    if (left === 0) break;
    const take = Math.min(left, amount ?? 0);
    power[domain as keyof PowerCount] = (amount ?? 0) - take;
    left -= take;
  }
  return {
    energy: Math.max(0, cost.energy - by.energy),
    power,
    anyPower: cost.anyPower - fromAny,
  };
}

/** Consumes the discount that `totalCostOf` just applied, if there was one. */
export function consumeDiscount(
  state: GameState,
  playerId: PlayerId,
  /** The card being played; a typed discount ("the next spell") waits for its type. */
  cardId?: CardId,
  /** Orianna, Mechanical Marvel — the play passed up the optional discounts (`declineDiscount`). */
  declined = false,
): GameState {
  const bonusSpent = nextSpellBonusSpent(state, playerId, cardId);
  const played = cardId === undefined ? bonusSpent : spendOncePerTurnAuras(bonusSpent, playerId, cardId, declined);
  // R392 — each waiting discount names the same next card, so all that reach it
  // are spent on it (R356.4.d.1: applied in any order).
  const left = played.pendingDiscounts.filter((entry) => !discountReaches(played, entry, playerId, cardId));
  if (left.length === played.pendingDiscounts.length) return played;
  return { ...played, pendingDiscounts: left };
}

/** Whether a waiting "your next card costs less" is for this player and card. */
function discountReaches(
  state: GameState,
  entry: GameState["pendingDiscounts"][number],
  playerId: PlayerId,
  cardId: CardId | undefined,
): boolean {
  if (entry.player !== playerId) return false;
  if (entry.cardType === undefined) return true;
  return cardId !== undefined && cardIsType(state.cards[cardId], entry.cardType);
}

/**
 * Ravenborn Tome — "The next spell you play this turn deals 1 Bonus Damage."
 * The player's waiting grant becomes the played spell's own (R712), so it is
 * that spell's damage alone that grows, wherever it is when it resolves.
 * R392 — "the next spell" is the same spell for every grant waiting, so all of
 * them land on it, and R714 sums them.
 */
function nextSpellBonusSpent(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId | undefined,
): GameState {
  if (cardId === undefined || state.cards[cardId]?.type !== "spell") return state;
  const grants = state.modifiers.filter(
    (m) => m.targetId === playerId && m.modification.op === "nextSpellBonusDamage",
  );
  if (grants.length === 0) return state;
  return {
    ...state,
    modifiers: [
      ...state.modifiers.filter((m) => !grants.includes(m)),
      ...grants.map((grant) => ({
        id: `spellBonus-${grant.id}-${cardId}`,
        targetId: cardId,
        modification: {
          layer: "ability" as const,
          op: "bonusDamage" as const,
          amount: grant.modification.op === "nextSpellBonusDamage" ? grant.modification.amount : 0,
        },
        duration: "thisTurn" as const,
      })),
    ],
  };
}

function reducePower(power: PowerCount, by: PowerCount): PowerCount {
  const out: PowerCount = { ...power };
  for (const [domain, amount] of Object.entries(by)) {
    const key = domain as keyof PowerCount;
    out[key] = Math.max(0, (out[key] ?? 0) - amount);
  }
  return out;
}

/** Sky Splitter — the highest Might among units `playerId` controls; 0 with none. */
function highestFriendlyMight(state: GameState, playerId: PlayerId): number {
  let best = 0;
  for (const permanent of Object.values(state.permanents)) {
    if (!isUnit(state, permanent.cardId)) continue;
    if (controllerOf(state, permanent.cardId) !== playerId) continue;
    best = Math.max(best, mightOf(state, permanent.cardId));
  }
  return best;
}

/**
 * What `cardId` costs `playerId` right now. Starts from the card's current
 * cost rather than its printed one — R477.1.b.1.a lists Cost among the
 * copyable traits, so a copy pays what it copied.
 */
function applyDiscounts(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  starting: Cost,
  targets: readonly CardId[] = [],
  payOptional?: boolean,
  playedFrom?: PlaySource,
  /** Where a unit or gear is being played to (Hunters' Circle's "here"). */
  destination?: Location,
  /** Orianna, Mechanical Marvel — the "you may" discounts are passed up. */
  declineOptional = false,
): Cost {
  // R356.4 — the board's reductions and the card's own, gathered first and
  // then applied in the order that serves the player. R356.4.c.1 / R356.4.d.1
  // let them be "applied in any order", and R356.4.e's example (Eager
  // Apprentice then Sky Splitter) shows why it matters: "If a discount applies
  // a minimum cost, that minimum applies only to that discount", so a floored
  // discount goes before an unfloored one, and the higher floor first.
  const steps: { floor: number; apply: (cost: Cost) => Cost }[] = [];

  for (const aura of costAurasFor(state, playerId, cardId, targets, destination)) {
    if (aura.reduce === undefined) continue;
    // R355.1 — a "you may pay less" the player chose not to take.
    if (aura.optional === true && declineOptional) continue;
    const reduce: Cost = { ...FREE, ...aura.reduce, power: aura.reduce.power ?? {} };
    const minimum = aura.minimum === undefined ? undefined : { ...FREE, ...aura.minimum };
    steps.push({
      floor: minimum?.energy ?? -1,
      apply: (before) => {
        // Irelia, Graceful — "[1] or [A] less": the Energy whenever the cost
        // has any, the [A] otherwise, as Ezreal, Prodigy's wording is read.
        const by = aura.either === true ? (before.energy > 0 ? { ...reduce, anyPower: 0 } : { ...reduce, energy: 0 }) : reduce;
        // R135.2.e.5.b — an [A] reduction (Applied Researchers' "[1][A] less")
        // comes off an [A] cost first and then off Domain Power, as `subtract`
        // does for a waiting discount. R356.4.f.1's example agrees: "Units
        // you play cost [A] less" takes Clockwork Keeper's [C] to nothing.
        const reduced = subtract(before, by);
        if (minimum === undefined) return reduced;
        // "…to a minimum of [1]" stops this reduction there; it never raises
        // a cost that was already below the floor before it.
        return {
          ...reduced,
          energy: Math.max(reduced.energy, Math.min(minimum.energy, before.energy)),
          anyPower: Math.max(reduced.anyPower, Math.min(minimum.anyPower, before.anyPower)),
        };
      },
    });
  }

  for (const ability of state.cards[cardId]?.abilities ?? []) {
    if (ability.kind !== "costModifier") continue;
    if (ability.ifPaidOptional === true && payOptional !== true) continue;
    // Drag Under — an unknown zone is read as the hand, the default one.
    if (ability.notFromHand === true && (playedFrom === undefined || playedFrom === "hand")) continue;
    if (
      ability.when !== undefined &&
      !holds(state, ability.when, {
        controller: playerId,
        sourceId: cardId,
        // Undying Loyalty — "costs [2] less if you choose a …": the play's
        // own choices (R355.5 precedes R356's pricing).
        targets: [...targets],
      })
    ) {
      continue;
    }

    const { reduce } = ability;
    const times =
      ability.perCardInTrash === true
        ? seatOf(state, playerId).trash.length
        : ability.perTagAmong !== undefined
          ? tagsAmongUnits(state, playerId, ability.perTagAmong)
          : ability.perHoldPoint === true
            ? state.triggeredThisTurn[`holdPoints:${playerId}`] ?? 0
            : ability.perOwnNameInTrash === true
              ? seatOf(state, playerId).trash.filter((id) => state.cards[id]?.name === state.cards[cardId]?.name).length
              : ability.perCardPlayedThisTurn === true
                ? (state.playedThisTurn[playerId] ?? []).filter((id) => id !== cardId).length
                : ability.perFriendlyGear === true
                  ? Object.values(state.permanents).filter(
                      (permanent) =>
                        cardIsType(state.cards[permanent.cardId], "gear") && controllerOf(state, permanent.cardId) === playerId,
                    ).length
                  : ability.perHighestMight === true
                    ? highestFriendlyMight(state, playerId)
                    : ability.perMightyUnit === true
                      ? Object.values(state.permanents).filter(
                          (permanent) =>
                            isUnit(state, permanent.cardId) &&
                            controllerOf(state, permanent.cardId) === playerId &&
                            mightOf(state, permanent.cardId) >= 5,
                        ).length
                      : ability.perConqueredThisTurn === true
                        ? state.battlefieldOrder.filter(
                            (battlefieldId) => (state.triggeredThisTurn[`conquered:${playerId}:${battlefieldId}`] ?? 0) > 0,
                          ).length
                        : ability.perExhaustedUnit === true
                          ? Object.values(state.permanents).filter(
                              (permanent) =>
                                permanent.exhausted &&
                                isUnit(state, permanent.cardId) &&
                                controllerOf(state, permanent.cardId) === playerId,
                            ).length
                          : 1;
    const power: PowerCount = {};
    for (const [domain, amount] of Object.entries(reduce.power ?? {})) {
      power[domain as keyof PowerCount] = amount * times;
    }
    const minimumEnergy = ability.minimumEnergy;
    steps.push({
      floor: minimumEnergy ?? -1,
      apply: (cost) => {
        // R356.6 — "Energy and Power costs can't be reduced below 0."
        // Battering Ram — "to a minimum of [1]": the floor binds this reduction
        // only, and never raises a cost already below it.
        const floor = minimumEnergy === undefined ? 0 : Math.min(cost.energy, minimumEnergy);
        return {
          energy: Math.max(floor, cost.energy - (reduce.energy ?? 0) * times),
          power: reducePower(cost.power, power),
          anyPower: Math.max(0, cost.anyPower - (reduce.anyPower ?? 0) * times),
        };
      },
    });
  }

  // Floored discounts first, the highest floor first; the sort is stable, so
  // equals keep the order they were found in.
  return [...steps].sort((x, y) => y.floor - x.floor).reduce((cost, step) => step.apply(cost), starting);
}

/**
 * Ezreal, Prodigy — "Optional additional costs you pay cost [1] or [A] less."
 * R356.4.c: a component discount, applied to one optional additional cost as
 * it is added in R356.2 — so each [Repeat] paid, and each "you may pay … as an
 * additional cost", is reduced on its own, and two copies reduce it twice.
 * R356.4.f allows the reduction to reach zero, and R356.4.f.1 keeps a cost
 * reduced to nothing "paid" all the same.
 *
 * "[1] or [A]" is a choice (R355.1.a), made once for the play: the Energy
 * wherever the cost has any, or with `preferPower` (the play's
 * `discountPower`) the [A], one Power of any domain, wherever it has
 * Power. A cost with only one of the two gives up that one either way.
 */
function discountOptionalCost(
  state: GameState,
  playerId: PlayerId,
  part: Cost,
  /** Whether this optional cost is a [Repeat] cost (R820.1), for Marai Spire. */
  isRepeat = false,
  /** The play chose the [A] over the [1] (`discountPower`). */
  preferPower = false,
): Cost {
  let out = part;
  for (const { sourceId, controller } of boardAuraSources(state)) {
    if (controller !== playerId) continue;
    // Only a permanent: Ezreal is a unit, and "you pay" is its controller.
    // Marai Spire is a battlefield, read "while you control" it.
    if (state.permanents[sourceId] === undefined && state.battlefields[sourceId] === undefined) continue;
    for (const ability of state.cards[sourceId]?.abilities ?? []) {
      if (ability.kind !== "optionalCostDiscount") continue;
      if (ability.onlyRepeat === true && !isRepeat) continue;
      const powerHere = ability.anyPower > 0 && hasPower(out);
      if (out.energy > 0 && ability.energy > 0 && !(preferPower && powerHere)) {
        out = { ...out, energy: Math.max(0, out.energy - ability.energy) };
        continue;
      }
      if (ability.anyPower <= 0) continue;
      let left = ability.anyPower;
      let anyPower = out.anyPower;
      const power: PowerCount = { ...out.power };
      const fromAny = Math.min(left, anyPower);
      anyPower -= fromAny;
      left -= fromAny;
      for (const [domain, amount] of Object.entries(power)) {
        if (left === 0) break;
        const take = Math.min(left, amount ?? 0);
        power[domain as keyof PowerCount] = (amount ?? 0) - take;
        left -= take;
      }
      out = { ...out, power, anyPower };
    }
  }
  return out;
}

function hasPower(cost: Cost): boolean {
  return cost.anyPower > 0 || Object.values(cost.power).some((n) => (n ?? 0) > 0);
}

/**
 * Ezreal, Prodigy — whether "[1] or [A] less" is a choice on this play
 * (R355.1.a): such a discount reaches the player, and an optional additional
 * cost the play pays has both Energy and Power for it to come off. Only then
 * is `discountPower` a choice that exists, and only then does `legalActions`
 * offer it.
 */
export function discountChoiceReaches(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  paid: { payOptional?: boolean; payRepeats?: number[] },
): boolean {
  const either = (isRepeat: boolean): boolean =>
    boardAuraSources(state).some(
      ({ sourceId, controller }) =>
        controller === playerId &&
        (state.permanents[sourceId] !== undefined || state.battlefields[sourceId] !== undefined) &&
        (state.cards[sourceId]?.abilities ?? []).some(
          (ability) =>
            ability.kind === "optionalCostDiscount" &&
            ability.energy > 0 &&
            ability.anyPower > 0 &&
            (ability.onlyRepeat !== true || isRepeat),
        ),
    );
  const both = (part: Cost): boolean => part.energy > 0 && hasPower(part);
  if (paid.payOptional === true) {
    for (const additional of additionalCostsOf(state, cardId)) {
      if (additional.optional && both(resourcePartOf(additional.costs)) && either(false)) return true;
    }
  }
  const repeats = repeatCostsOf(state, cardId, playerId);
  for (const index of new Set(paid.payRepeats ?? [])) {
    const repeat = repeats[index];
    if (repeat !== undefined && both(resourcePartOf(repeat)) && either(true)) return true;
  }
  return false;
}

/**
 * R356.2 — a cost added to a card's own. Mandatory ones "use the phrase 'as an
 * additional cost' and don't include the word 'may'" (R356.2.a.1); optional
 * ones do (R356.2.b.1) and are only paid if the player says so in step 2.
 */
export interface AdditionalCost {
  optional: boolean;
  costs: AbilityCost[];
  /** Wallop — "If you do, ignore this spell's cost" (R356.1.b.1). */
  ignoresBaseCost?: true;
}

/**
 * R135.2.e.6.c — `[C]` is "any power of that card's Domains". A single-domain
 * card resolves it to that domain; a multi-domain card would need a cost
 * component meaning "one of these", which `spend` cannot express, so it falls
 * back to `[A]`. Recorded as a deviation — it is strictly more permissive.
 */
function ownDomainPower(state: GameState, cardId: CardId, amount: number): Cost {
  const domains = state.cards[cardId]?.domains ?? [];
  const only = domains.length === 1 ? domains[0] : undefined;
  return only === undefined
    ? { energy: 0, power: {}, anyPower: amount }
    : { energy: 0, power: { [only]: amount }, anyPower: 0 };
}

/** Every additional cost attached to playing `cardId`, in no particular order. */
export function additionalCostsOf(
  state: GameState,
  cardId: CardId,
): AdditionalCost[] {
  const costs: AdditionalCost[] = [];

  // R805.1.a — [Accelerate]'s "[1][C]", read through the layers so a granted
  // keyword counts the same as a printed one.
  if (keywordsOf(state, cardId).includes("accelerate")) {
    costs.push({
      optional: true,
      costs: [
        {
          kind: "pay",
          cost: addCosts(
            { energy: 1, power: {}, anyPower: 0 },
            ownDomainPower(state, cardId, 1),
          ),
        },
      ],
    });
  }

  for (const ability of state.cards[cardId]?.abilities ?? []) {
    if (ability.kind === "additionalCost") {
      // Starry-Eyed Songstress — a Legend's cost on its controller's spells
      // (`legendSpellCost`) is no cost of playing the card that prints it;
      // Chronobreak's "any amount of Power" is priced from the play's `payX`.
      if (ability.forSpells === true || ability.anyAmountOfPower === true) continue;
      if (ability.when !== undefined) {
        // Asked of whoever holds the card; with no holder found, the turn's.
        const holder =
          state.turnOrder.find((p) => state.players[p]?.hand.includes(cardId)) ?? state.turn.player;
        if (!holds(state, ability.when, { controller: holder, sourceId: cardId, targets: [] })) continue;
      }
      costs.push({
        optional: ability.optional === true,
        costs: ability.costs,
        ...(ability.ignoresBaseCost === true ? { ignoresBaseCost: true as const } : {}),
      });
    }
  }

  return costs;
}

/**
 * Every non-resource cost this play has to pay, in the fixed order it pays
 * them. R356.2's additional costs, [Repeat]'s (R820.1.c.2) and [Flow]'s
 * (R829.1.c.2) all "may include both resource costs and non-resource costs";
 * the resource halves are summed by `totalCostOf` and paid in one go, and
 * these are the rest.
 *
 * The order is not incidental. `costChoices` on the action is indexed against
 * the choosing entries of this list, so `legalActions` and `applyAction` have
 * to walk it identically — which they do by both calling this rather than each
 * assembling their own.
 */
/**
 * Starry-Eyed Songstress — the optional additional cost one of `playerId`'s
 * Legends puts on a spell they play, if there is one (R356.2.b): "As an
 * additional cost to play a spell, you may exhaust me and three friendly
 * units to reduce the cost of that spell by [2]."
 */
export function legendSpellCost(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): { costs: AbilityCost[]; reduce?: Partial<Cost> } | undefined {
  if (state.cards[cardId]?.type !== "spell") return undefined;
  for (const legendId of legendsOf(state, playerId)) {
    for (const ability of state.cards[legendId]?.abilities ?? []) {
      if (ability.kind === "additionalCost" && ability.forSpells === true) {
        // "Exhaust **me**": the legend printing it pays, and no other one its
        // player has (R107.4.d.1 (2026-10-09): Neeko may add a second).
        const costs = ability.costs.map((each): AbilityCost =>
          each.kind === "exhaustLegend" && each.legend === undefined ? { ...each, legend: legendId } : each,
        );
        return { costs, ...(ability.reduce === undefined ? {} : { reduce: ability.reduce }) };
      }
    }
  }
  return undefined;
}

/** Chronobreak — whether the card asks for "any amount of Power" as it is played. */
export function paysAnyAmountOfPower(state: GameState, cardId: CardId): boolean {
  return (state.cards[cardId]?.abilities ?? []).some(
    (ability) => ability.kind === "additionalCost" && ability.anyAmountOfPower === true,
  );
}

export function nonResourceCostsOf(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  options: {
    zone?: PlayZone;
    payOptional?: boolean;
    payRepeats?: readonly number[];
    /** Starry-Eyed Songstress — the Legend's cost on this spell is paid (`legendSpellCost`). */
    payLegend?: boolean;
  } = {},
): AbilityCost[] {
  const repeats = repeatCostsOf(state, cardId, playerId);
  return [
    // R829.1.c.2 — [Flow]'s non-resource half, which belongs to the zone the
    // card is being played from rather than to the card.
    ...(options.zone?.extraCosts ?? []),
    // R356.2 — mandatory additional costs always, optional ones only when the
    // player chose to pay (R356.2.b.1).
    ...additionalCostsOf(state, cardId).flatMap((additional) =>
      additional.optional && options.payOptional !== true
        ? []
        : additional.costs,
    ),
    // R820.1.c.2 — and each [Repeat] cost this play elected to pay.
    ...(options.payRepeats ?? []).flatMap((index) => repeats[index] ?? []),
    // Starry-Eyed Songstress — last, and only when the player chose to pay it.
    ...(options.payLegend === true ? (legendSpellCost(state, playerId, cardId)?.costs ?? []) : []),
  ].filter((each) => each.kind !== "pay");
}

/**
 * What a `chosen` cost will accept. The filter says what may be named; the
 * verb adds its own requirement on top, because R414.1.b's "an exhausted
 * object cannot be exhausted" and R704's "you have no buff to spend" are
 * conditions of the *game action*, not of the choice.
 */
export function choicePoolFor(
  state: GameState,
  controller: PlayerId,
  cost: Extract<AbilityCost, { kind: "chosen" }>,
  sourceId: CardId,
): CardId[] {
  // R416.1 — the trash is a public zone, so there is nothing to filter by
  // beyond being in it.
  if (cost.fromTrash === true) {
    const trash = seatOf(state, controller).trash;
    // Assembly Rig — "Recycle a unit from your trash", read as printed (R711).
    // Iron Revenant — "a unit or gear": either type answers (`orTrashType`).
    return cost.trashType === undefined
      ? [...trash]
      : trash.filter((id) => cardIsType(state.cards[id], cost.trashType) || cardIsType(state.cards[id], cost.orTrashType));
  }
  // R422.1.a — a Discard chooses from the discarding player's hand, which is
  // not a board search and so has no filter to apply.
  if (cost.from === undefined) {
    const hand = seatOf(state, controller).hand;
    // Mel, Defiant Soul — "Discard **a spell**".
    return cost.handType === undefined ? hand : hand.filter((id) => cardIsType(state.cards[id], cost.handType));
  }

  const pool = legalTargets(state, controller, cost.from, sourceId);
  switch (cost.does) {
    // R414.1.b — an already-exhausted object can't be exhausted again.
    case "exhaust":
      return pool.filter((cardId) => state.permanents[cardId]?.exhausted === false);
    // R701–705 — the buff *is* the cost, so an unbuffed unit cannot pay it.
    case "spendBuff":
      return pool.filter((cardId) => state.permanents[cardId]?.buffed === true);
    default:
      return pool;
  }
}

/**
 * The entries of `nonResourceCostsOf` that ask the player to choose something,
 * in the same order. One entry of the action's `costChoices` answers each.
 */
export function choosingCostsOf(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  options: {
    zone?: PlayZone;
    payOptional?: boolean;
    payRepeats?: readonly number[];
    payLegend?: boolean;
  } = {},
): Extract<AbilityCost, { kind: "chosen" }>[] {
  return nonResourceCostsOf(state, playerId, cardId, options).filter(
    (each): each is Extract<AbilityCost, { kind: "chosen" }> =>
      each.kind === "chosen",
  );
}

/**
 * R820.1.c — every [Repeat] cost printed on a card, in the order it prints
 * them, which is what `payRepeats` indexes into. R820.1.c.2 makes them
 * independent: Curtain Call's three are paid or not paid one at a time.
 */
export function repeatCostsOf(
  state: GameState,
  cardId: CardId,
  playerId?: PlayerId,
): AbilityCost[][] {
  return costKeywordsOf(state, cardId, "repeat", playerId);
}

/**
 * R829.1.c — every [Flow] cost printed on a card, in printed order. R829.1.c.3:
 * "If a spell has multiple instances of the Flow keyword with different costs,
 * its controller may choose which cost to apply as they play it."
 */
export function flowCostsOf(
  state: GameState,
  cardId: CardId,
  playerId?: PlayerId,
): AbilityCost[][] {
  return costKeywordsOf(state, cardId, "flow", playerId);
}

/**
 * Read through the layer pipeline, not off the printed card: R820.4 and R829.2
 * make these characteristics, so Syndra's "your spells have [Repeat] [2][C]"
 * has to count for as much as a printed one. R711 still applies — a card in
 * hand has no permanent, so the pipeline hands back its printed values.
 */
function costKeywordsOf(
  state: GameState,
  cardId: CardId,
  keyword: "repeat" | "flow" | "empower",
  playerId?: PlayerId,
): AbilityCost[][] {
  const own = characteristicsOf(state, cardId)
    .costKeywords.filter((each) => each.keyword === keyword)
    .map((each) => each.costs);

  // Syndra, Transcendent — "your spells have [Repeat] [2][Chaos]". Swept from
  // the board rather than layered, because the card is in a hand and R711
  // reads anything off the board on printed values alone.
  const card = state.cards[cardId];
  if (playerId === undefined || card === undefined) return own;

  const granted: AbilityCost[][] = [];
  for (const { sourceId, controller } of boardAuraSources(state)) {
    for (const ability of state.cards[sourceId]?.abilities ?? []) {
      if (ability.kind !== "keywordAura") continue;
      if (ability.keyword !== keyword) continue;

      const mine = controller === playerId;
      if (ability.affects === "friendly" && !mine) continue;
      if (ability.affects === "enemy" && mine) continue;

      const match = ability.match;
      if (match?.type !== undefined && !cardIsType(card, match.type)) continue;
      if (match?.nonToken === true && card.isToken === true) continue;

      if (
        ability.when !== undefined &&
        !holds(state, ability.when, { controller, sourceId, targets: [] })
      ) {
        continue;
      }
      granted.push(ability.costs);
    }
  }
  // Temporal Portal — "Give the next spell you play this turn [Repeat] equal
  // to its cost." A grant on the player, waiting for their next spell; its
  // value is that spell's cost as it stands (R711: printed, in hand).
  // Each Portal used is its own instance (R820.1.c.2).
  if (keyword === "repeat" && card.type === "spell") {
    for (const m of state.modifiers) {
      if (m.targetId !== playerId || m.modification.op !== "nextSpellRepeat") continue;
      granted.push([{ kind: "pay", cost: characteristicsOf(state, cardId).cost }]);
    }
  }
  return [...own, ...granted];
}

/**
 * Kai'Sa, Rebel — "While I'm in a showdown, your spells have [Reaction]." The
 * timing keywords the board's `timingAura`s give `cardId` as `playerId` plays
 * it, wherever it is played from. Swept as `costKeywordsOf` sweeps Syndra's
 * [Repeat]: the card is off the board, where R711 reads printed values.
 */
export function timingGrantsFor(state: GameState, playerId: PlayerId, cardId: CardId): ("reaction" | "action")[] {
  const card = state.cards[cardId];
  if (card === undefined) return [];
  const granted: ("reaction" | "action")[] = [];
  for (const { sourceId, controller } of boardAuraSources(state)) {
    for (const ability of state.cards[sourceId]?.abilities ?? []) {
      if (ability.kind !== "timingAura") continue;
      const mine = controller === playerId;
      if (ability.affects === "friendly" && !mine) continue;
      if (ability.affects === "enemy" && mine) continue;
      if (ability.match?.type !== undefined && !cardIsType(card, ability.match.type)) continue;
      if (ability.when !== undefined && !holds(state, ability.when, { controller, sourceId, targets: [] })) continue;
      granted.push(ability.keyword);
    }
  }
  return granted;
}

/**
 * Every board ability that changes what `cardId` costs `playerId` to play.
 *
 * Swept rather than layered: the card is in a hand, and R711 reads anything
 * off the board on printed values. R190.6.d is why an uncontrolled battlefield
 * contributes nothing — "you" refers to nobody, so its instructions are
 * ignored.
 */
function boardAuraSources(
  state: GameState,
): { sourceId: CardId; controller: PlayerId }[] {
  const sources: { sourceId: CardId; controller: PlayerId }[] = [
    ...Object.values(state.permanents).map((permanent) => ({
      sourceId: permanent.cardId,
      controller: controllerOf(state, permanent.cardId),
    })),
  ];
  for (const player of Object.values(state.players)) {
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
    for (const legendId of legendsIn(player)) {
      sources.push({ sourceId: legendId, controller: player.id });
    }
  }
  for (const battlefieldId of state.battlefieldOrder) {
    const controller = state.battlefields[battlefieldId]?.controller;
    if (controller != null) sources.push({ sourceId: battlefieldId, controller });
  }
  return sources;
}

function costAurasFor(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  targets: readonly CardId[] = [],
  destination?: Location,
): CostAuraAbility[] {
  return costAuraEntriesFor(state, playerId, cardId, targets, destination).map((entry) => entry.ability);
}

/** `costAurasFor`, with the source and index of each (a once-each-turn aura's tally). */
function costAuraEntriesFor(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  targets: readonly CardId[] = [],
  destination?: Location,
): { ability: CostAuraAbility; sourceId: CardId; index: number }[] {
  const card = state.cards[cardId];
  if (card === undefined) return [];

  const found: { ability: CostAuraAbility; sourceId: CardId; index: number }[] = [];
  // R190.6.b — an uncontrolled battlefield's aura that names no side (Mystic
  // Vortex, Sandswept Tomb) still applies; one that says "you" does not
  // (R190.6.d). The aura says which it is with `uncontrolled`.
  const uncontrolled = state.battlefieldOrder
    .filter((id) => state.battlefields[id]?.controller == null)
    .map((id) => ({ sourceId: id, controller: playerId, unowned: true }));
  for (const { sourceId, controller, unowned } of [
    ...boardAuraSources(state).map((each) => ({ ...each, unowned: false })),
    ...uncontrolled,
  ]) {
    const printed = state.cards[sourceId]?.abilities ?? [];
    for (let index = 0; index < printed.length; index += 1) {
      const ability = printed[index]!;
      if (ability.kind !== "costAura") continue;
      if (unowned && (ability.affects !== "any" || ability.uncontrolled !== true)) continue;
      // Orianna, Mechanical Marvel — "Once each turn": spent, it reaches nothing.
      if (ability.oncePerTurn === true && (state.triggeredThisTurn[`${sourceId}#${index}`] ?? 0) >= 1) continue;
      // Priced as an ability is activated, never against a card (`discountAbilityCost`).
      if (ability.match?.abilityOf !== undefined) continue;

      // "Opponents' spells" is relative to whoever the aura belongs to.
      const mine = controller === playerId;
      if (ability.affects === "friendly" && !mine) continue;
      if (ability.affects === "enemy" && mine) continue;

      const match = ability.match;
      // Ornn's Forge — "the first … played each turn": none of this kind
      // among what the player has already played this turn (R812.1.c's list).
      if (
        match?.firstEachTurn === true &&
        (state.playedThisTurn[playerId] ?? []).some((id) => {
          const other = state.cards[id];
          return (
            id !== cardId &&
            other !== undefined &&
            (match.type === undefined || cardIsType(other, match.type)) &&
            !(match.nonToken === true && other.isToken === true)
          );
        })
      ) {
        continue;
      }
      // Sandswept Tomb — one of the play's own choices is a unit standing at
      // this battlefield that the player controls.
      if (
        match?.choosingFriendlyHere === true &&
        !targets.some((id) => {
          const chosen = state.permanents[id];
          return (
            chosen !== undefined &&
            isUnit(state, id) &&
            chosen.location.kind === "battlefield" &&
            chosen.location.id === sourceId &&
            controllerOf(state, id) === playerId
          );
        })
      ) {
        continue;
      }
      // Hunters' Circle — "the first unit or gear they play here on their
      // turn": played to this battlefield, on that player's own turn, with no
      // unit or gear of theirs played here yet this turn (tasks.ts tally).
      if (
        match?.firstHereOnOwnTurn === true &&
        (destination?.kind !== "battlefield" ||
          destination.id !== sourceId ||
          state.turn.player !== playerId ||
          (state.triggeredThisTurn[`playedAt:${sourceId}:${playerId}`] ?? 0) > 0)
      ) {
        continue;
      }
      if (match?.type !== undefined && card.type !== match.type && card.type !== match.orType) continue;
      if (match?.nonToken === true && card.isToken === true) continue;
      if (match?.choosingSource === true && !targets.includes(sourceId)) continue;
      // Herald of Scales — "your Dragons": printed tags, the card being in a hand (R711).
      if (match?.tag !== undefined && !(card.tags ?? []).includes(match.tag)) continue;
      if (
        match?.flowFromTrash === true &&
        !(seatOf(state, playerId).trash.includes(cardId) && (card.abilities ?? []).some((a) => a.kind === "flow"))
      ) {
        continue;
      }
      if (
        match?.keyword !== undefined &&
        !(card.keywords ?? []).includes(match.keyword) &&
        // R811.1.b — a facedown card "gains [Reaction]" (Mystic Vortex's
        // reminder: "Hidden cards have [Reaction]").
        !(
          match.keyword === "reaction" &&
          // Any card of a zone, one hidden beside the first included (`facedownExtra`).
          [...Object.values(state.facedown), ...Object.values(state.facedownExtra ?? {}).flat()].some((hidden) => hidden.cardId === cardId)
        )
      ) {
        continue;
      }

      if (
        ability.when !== undefined &&
        !holds(state, ability.when, { controller, sourceId, targets: [] })
      ) {
        continue;
      }

      found.push({ ability, sourceId, index });
    }
  }
  return found;
}

/**
 * Orianna, Mechanical Marvel — "Once each turn … you may pay [1][A] less to
 * play a gear." Each once-each-turn aura that reached this play is spent, if
 * the card had a cost for it to take something off (a play of a card that
 * costs nothing uses no discount). R383.3.e's tally, under the aura's own
 * `<source>#<index>`, cleared as the turn opens.
 */
function spendOncePerTurnAuras(state: GameState, playerId: PlayerId, cardId: CardId, declined = false): GameState {
  const cost = characteristicsOf(state, cardId).cost;
  const owes = cost.energy > 0 || cost.anyPower > 0 || Object.values(cost.power).some((n) => (n ?? 0) > 0);
  if (!owes) return state;
  // A discount passed up ("you may", `declineDiscount`) is not used, so it is not spent.
  const spent = costAuraEntriesFor(state, playerId, cardId).filter(
    (entry) => entry.ability.oncePerTurn === true && !(declined && entry.ability.optional === true),
  );
  if (spent.length === 0) return state;
  const tally = { ...state.triggeredThisTurn };
  for (const { sourceId, index } of spent) tally[`${sourceId}#${index}`] = (tally[`${sourceId}#${index}`] ?? 0) + 1;
  return { ...state, triggeredThisTurn: tally };
}

/**
 * Orianna, Mechanical Marvel — whether a "you may pay less" (`optional`) cost
 * aura reaches `cardId` as `playerId` plays it, with a cost for it to take
 * something off: only then is passing it up (`declineDiscount`) a choice
 * that exists (R355.1.a), and only then does `legalActions` offer it.
 */
export function optionalDiscountReaches(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination?: Location,
): boolean {
  const cost = characteristicsOf(state, cardId).cost;
  const owes = cost.energy > 0 || cost.anyPower > 0 || Object.values(cost.power).some((n) => (n ?? 0) > 0);
  if (!owes) return false;
  return costAuraEntriesFor(state, playerId, cardId, [], destination).some(
    (entry) => entry.ability.optional === true && entry.ability.reduce !== undefined,
  );
}

/** The tally of gear abilities a player has activated this turn (Piltovan Forge). */
export const gearAbilityTally = (playerId: PlayerId): string => `gearAbility:${playerId}`;

/**
 * What a battlefield takes off an *activated ability's* resource cost as it is
 * activated (R356.4): Piltovan Forge's "the first friendly gear activated
 * ability played each turn costs [1] less" and Risen Altar's "[Empower] costs
 * of your units here cost [1] or [A] less". "Friendly" and "your" are the
 * battlefield's controller (R190.6.d), so an uncontrolled one does nothing.
 */
export function discountAbilityCost(
  state: GameState,
  playerId: PlayerId,
  sourceId: CardId,
  /** Whether the ability is the one [Empower] expands into (R827). */
  isEmpower: boolean,
  cost: Cost,
): Cost {
  let out = cost;
  for (const battlefieldId of state.battlefieldOrder) {
    if (state.battlefields[battlefieldId]?.controller !== playerId) continue;
    for (const ability of state.cards[battlefieldId]?.abilities ?? []) {
      if (ability.kind !== "costAura" || ability.match?.abilityOf === undefined) continue;
      if (ability.reduce === undefined) continue;
      if (ability.match.abilityOf === "gear") {
        if (state.cards[sourceId]?.type !== "gear") continue;
        if (controllerOf(state, sourceId) !== playerId) continue;
        if (ability.match.firstEachTurn === true && (state.triggeredThisTurn[gearAbilityTally(playerId)] ?? 0) > 0) {
          continue;
        }
      } else {
        const where = state.permanents[sourceId]?.location;
        if (!isEmpower || !isUnit(state, sourceId)) continue;
        if (where?.kind !== "battlefield" || where.id !== battlefieldId) continue;
        if (controllerOf(state, sourceId) !== playerId) continue;
      }
      const reduce: Cost = { ...FREE, ...ability.reduce, power: ability.reduce.power ?? {} };
      // "[1] or [A]" — the Energy whenever the cost has any, the [A]
      // otherwise, as Ezreal, Prodigy's same wording is read.
      const either = reduce.energy > 0 && reduce.anyPower > 0;
      out = subtract(
        out,
        either ? (out.energy > 0 ? { ...reduce, anyPower: 0 } : { ...reduce, energy: 0 }) : reduce,
      );
    }
  }
  return out;
}

export interface CostOptions {
  /** Where a unit is being played to, for a battlefield that prices its own permission (Dragon Roost). */
  destination?: Location;
  /**
   * A play an effect makes to `destination` (R419.3): the effect says where
   * it goes, so no battlefield's paid permission (Dragon Roost) is owed for
   * it. Hunters' Circle's discount on the first unit or gear played there
   * still reaches it.
   */
  effectPlay?: true;
  /** Drag Under — the zone this play comes from (`CostModifier.notFromHand`). */
  playedFrom?: PlaySource;
  /**
   * R809.1.d — what this play chooses. Deflect imposes a Mandatory Additional
   * Cost "for each time they choose [me]", so the targets are part of pricing.
   */
  targets?: CardId[];
  /** R356.1.b — "ignoring its cost" sets the base cost to zero. */
  ignoreBaseCost?: boolean;
  /**
   * R829.1.c.1 — an Alternate Cost, which "replaces the base cost of the spell
   * to be paid during finalization". Distinct from `ignoreBaseCost`, which
   * zeroes it, and from an additional cost, which adds to it.
   */
  alternateCost?: Cost;
  /** R356.2.b.1 — whether the player chose to pay the optional additional cost. */
  payOptional?: boolean;
  /**
   * Fizz, Trickster — "ignoring its Energy cost. (You must still pay its Power
   * cost.)" Narrower than `ignoreBaseCost`: only the Energy half goes.
   */
  waiveEnergy?: boolean;
  /** Reinforce — "reducing its cost by [5]": Energy only, never below zero. */
  reduceEnergy?: number;
  /**
   * R820.1.c.2 — which of the card's [Repeat] costs this play pays, by index.
   * A list rather than a count because the costs differ from each other, and
   * R820.1.c.3 allows each at most once.
   */
  payRepeats?: number[];
  /**
   * Kraken Hunter — "Reduce my cost by [Body] for each buff you spend": the
   * reduction the play's chosen costs earned (`chosenCostReduction`), applied
   * with R356.4's other discounts.
   */
  chosenDiscount?: Cost;
  /** Starry-Eyed Songstress — the Legend's cost on this spell is paid, and its discount earned. */
  payLegend?: boolean;
  /** Chronobreak — how much Power its "pay any amount of Power" additional cost pays. */
  payX?: number;
  /** Orianna, Mechanical Marvel — the play passes up the "you may pay less" discounts (`CostAuraAbility.optional`). */
  declineDiscount?: boolean;
  /** Ezreal, Prodigy — "[1] or [A] less": the play takes the [A] (`discountOptionalCost`). */
  discountPower?: boolean;
}

/**
 * Kraken Hunter — "As you play me, you may spend any number of buffs as an
 * additional cost. Reduce my cost by [Body] for each buff you spend." A chosen
 * cost carrying `reducePlayCost` earns that reduction once per object it
 * names. Walks `nonResourceCostsOf` the way the play does, so the answers line
 * up with `costChoices`.
 */
export function chosenCostReduction(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  options: { zone?: PlayZone; payOptional?: boolean; payRepeats?: readonly number[]; payLegend?: boolean },
  costChoices: readonly CardId[][],
): Cost | undefined {
  let index = 0;
  let out: Cost | undefined;
  for (const each of nonResourceCostsOf(state, playerId, cardId, options)) {
    if (each.kind !== "chosen") continue;
    const named = costChoices[index++] ?? [];
    // Atakhan — each named object takes its own cost off the play.
    if (each.reduceByItsCost !== undefined) {
      for (const id of named) {
        const its = state.cards[id]?.cost;
        if (its === undefined) continue;
        const pips = its.anyPower + Object.values(its.power).reduce((sum, n) => sum + (n ?? 0), 0);
        out = addCosts(out ?? FREE, { energy: its.energy, power: { [each.reduceByItsCost]: pips }, anyPower: 0 });
      }
      continue;
    }
    if (each.reducePlayCost === undefined || named.length === 0) continue;
    const one: Cost = { ...FREE, ...each.reducePlayCost };
    const power: PowerCount = {};
    for (const [domain, amount] of Object.entries(one.power)) {
      power[domain as keyof PowerCount] = (amount ?? 0) * named.length;
    }
    out = addCosts(out ?? FREE, {
      energy: one.energy * named.length,
      power,
      anyPower: one.anyPower * named.length,
    });
  }
  return out;
}

/**
 * R356's full pipeline, in its order: base cost modifications, then additional
 * costs, then discounts. R356.1.b.3 is why the order matters — an additional
 * cost can raise a card played "ignoring its cost" back above zero.
 */
export function totalCostOf(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  options: CostOptions = {},
): Cost {
  // Wallop — "you may spend a buff as an additional cost. If you do, ignore
  // this spell's cost": R356.1.b.1's zeroed base cost, earned by paying.
  const ignoredByPaying =
    options.payOptional === true &&
    additionalCostsOf(state, cardId).some((additional) => additional.optional && additional.ignoresBaseCost === true);

  // 1. Base cost, possibly set to zero (R356.1.b).
  let total: Cost =
    options.alternateCost !== undefined
      ? options.alternateCost
      : options.ignoreBaseCost === true || ignoredByPaying
        ? { energy: 0, power: {}, anyPower: 0 }
        : characteristicsOf(state, cardId).cost;

  // Fizz — the Energy half of the base cost, and only that half. Applied
  // before R356.2's additional costs, which can then raise it again.
  if (options.waiveEnergy === true) total = { ...total, energy: 0 };
  if (options.reduceEnergy !== undefined) total = { ...total, energy: Math.max(0, total.energy - options.reduceEnergy) };

  // 2. Additional costs (R356.2).
  // Chronobreak — "pay any amount of Power": that many [A] (R135.2.e.5).
  if (options.payX !== undefined && options.payX > 0 && paysAnyAmountOfPower(state, cardId)) {
    total = addCosts(total, { energy: 0, power: {}, anyPower: options.payX });
  }
  // Starry-Eyed Songstress — the resource half of the Legend's cost, if any.
  const legendCost = options.payLegend === true ? legendSpellCost(state, playerId, cardId) : undefined;
  if (legendCost !== undefined) total = addCosts(total, resourcePartOf(legendCost.costs));
  // Only the resource half is priced; R356.2's non-resource costs are paid as
  // the card is played, like any other ability cost.
  for (const additional of additionalCostsOf(state, cardId)) {
    if (additional.optional && options.payOptional !== true) continue;
    const part = resourcePartOf(additional.costs);
    total = addCosts(
      total,
      additional.optional ? discountOptionalCost(state, playerId, part, false, options.discountPower === true) : part,
    );
  }
  // R820.1.c.1 — a Repeat cost is "an Additional Cost to be paid during the
  // steps of playing the spell", so it lands in step 2 beside the others.
  // Only the resource half is priced here; R820.1.c.2's non-resource costs are
  // paid as the card is played, like any other ability cost.
  const repeats = repeatCostsOf(state, cardId, playerId);
  for (const index of new Set(options.payRepeats ?? [])) {
    const repeat = repeats[index];
    // R820.1 — Repeat is an Optional Additional Cost keyword, so Ezreal,
    // Prodigy's discount reaches it.
    if (repeat !== undefined) {
      total = addCosts(
        total,
        discountOptionalCost(state, playerId, resourcePartOf(repeat), true, options.discountPower === true),
      );
    }
  }

  // R356.2.a.2 / R809 — Deflect is a Mandatory Additional Cost, once per time
  // this play chooses a Deflecting object an opponent controls. R809.1.c.1:
  // "The Power used to pay this cost may always be of any Domain."
  // Decree of Insight — "Ignore [Deflect] while paying this spell's cost."
  const ignoresDeflect = (state.cards[cardId]?.abilities ?? []).some(
    (ability) => ability.kind === "costModifier" && ability.ignoreDeflect === true,
  );
  // Vendetta FAQ (2026-08-14), Heisho, Shell of the World — while one target is
  // there, every [Deflect] on this spell's targets is inactive, wherever they are.
  const deflectIgnored = ignoresDeflect || deflectIgnoredFor(state, options.targets ?? []);
  for (const targetId of deflectIgnored ? [] : (options.targets ?? [])) {
    if (state.permanents[targetId] === undefined) continue;
    if (controllerOf(state, targetId) === playerId) continue;
    const value = characteristicsOf(state, targetId).deflect;
    if (value > 0) {
      total = addCosts(total, { energy: 0, power: {}, anyPower: value });
    }
  }

  // 3. Cost increases (R356.3), swept off the board — see `costAurasFor`.
  for (const aura of costAurasFor(state, playerId, cardId, options.targets ?? [], options.destination)) {
    if (aura.increase === undefined) continue;
    total = addCosts(total, { ...FREE, ...aura.increase });
  }
  // Vaults of Helia — "your non-token units cost [1] more to play this turn":
  // an increase held by the player until the turn ends (R317.2.c).
  for (const modifier of state.modifiers) {
    if (modifier.targetId !== playerId || modifier.modification.op !== "playerCostIncrease") continue;
    const { match, increase } = modifier.modification;
    const card = state.cards[cardId];
    if (card === undefined) continue;
    if (match.type !== undefined && !cardIsType(card, match.type)) continue;
    if (match.nonToken === true && card.isToken === true) continue;
    total = addCosts(total, { ...FREE, ...increase });
  }
  // Dragon Roost — "[A][A] as an additional cost to play a Dragon … to this
  // battlefield" (R356.2), owed when that permission is what makes it valid.
  if (options.destination !== undefined && options.effectPlay !== true) {
    const surcharge = permissionSurcharge(state, playerId, cardId, options.destination);
    if (surcharge !== undefined) total = addCosts(total, surcharge);
  }

  // 4. Discounts (R356.4).
  // R356.4.d — a discount on the *total* applies after component ones, which
  // is where a waiting "your next card costs less" belongs.
  const reduced = applyDiscounts(
    state,
    playerId,
    cardId,
    total,
    options.targets ?? [],
    options.payOptional,
    options.playedFrom,
    options.destination,
    options.declineDiscount === true,
  );
  // Kraken Hunter — the reduction its spent buffs earned (R356.4).
  const earned = options.chosenDiscount === undefined ? reduced : subtract(reduced, options.chosenDiscount);
  // Starry-Eyed Songstress — "to reduce the cost of that spell by [2]".
  const discounted =
    legendCost?.reduce === undefined
      ? earned
      : subtract(earned, { ...FREE, ...legendCost.reduce, power: legendCost.reduce.power ?? {} });
  // R392 — every discount waiting for the next card names this one, and
  // R356.4.d.1 applies them in any order.
  return state.pendingDiscounts
    .filter((entry) => discountReaches(state, entry, playerId, cardId))
    .reduce((owed, waiting) => subtract(owed, waiting.reduce), discounted);
}
