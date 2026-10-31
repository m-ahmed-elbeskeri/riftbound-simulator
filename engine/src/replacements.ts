import { holds } from "./conditions.js";
import type { Condition, ConditionContext } from "./conditions.js";
import {
  controllerOf,
  isUnit,
  keywordsOf,
  mightOf,
  restricted,
  tagsOf,
} from "./layers.js";
import type { PassiveScope } from "./layers.js";
import { nextUnitKeywords, offHandGrantsFrom } from "./layers.js";
import type { PlaySource } from "./state.js";
import type { Effect } from "./abilities.js";
import { legalTargets } from "./decisions.js";
import type { TargetFilter } from "./decisions.js";
import type { GameEvent } from "./events.js";
import type { Duration } from "./layers.js";
import { legendExhausted, legendsIn, sameLocation, cardIsType } from "./state.js";
import { spend } from "./cost.js";
import { payNow } from "./pay-now.js";
import type {
  CardId,
  Cost,
  DamageReplacement,
  GameState,
  Location,
  PermanentState,
  PlayerId,
} from "./state.js";

/**
 * R369 — a replacement effect "intercedes during the execution of a Game
 * Effect and alters its execution". It is not a trigger: R370.1.a.1 is
 * explicit that replacing an event is the same as the action that generated it
 * *not occurring*, so a replaced death fires no Deathknell.
 *
 * This is R369.3's family only — "Replacement Effects that apply to a unit as
 * it enters the Board … describing how the unit enters". The general
 * mechanism, where any event can be intercepted, is staged separately; see the
 * end of `reference/mechanic-survey.md`.
 */
export interface EntryReplacement {
  /**
   * R359.2.c makes a unit enter exhausted. "I enter ready" replaces that
   * event with one where it enters ready.
   */
  ready?: true;
  /**
   * Baron Nashor — "As you play me, add the Baron Pit battlefield token to the
   * board if it's not there already. If you do, I enter there." R369's worked
   * example names this sentence: the second half "replaces the event of him
   * entering at his original play location with him entering at the Baron Pit
   * if it was created".
   */
  enterAt?: "baronPit";
  /** Absent means always. Breakneck Mech's "if you control another Mech". */
  when?: Condition;
  /**
   * Wuju Master — "Your units enter ready": printed on one card (a Legend,
   * here) and applied to every unit its controller plays.
   */
  forFriendlyUnits?: true;
  /**
   * Renata Glasc, Industrialist — "Your tokens enter ready": printed on one
   * card and applied to every token, unit or gear, its controller makes
   * (R184.1). Read by `createToken`, which is how tokens enter here.
   */
  forFriendlyTokens?: true;
  /**
   * Firebrand Raider — "**Other units** enter ready": printed on one unit and
   * applied to every other unit that enters while it is on the board, whoever
   * plays it (no "your" or "friendly" narrows it).
   */
  forOtherUnits?: true;
  /** Honeyfruit — "This enters exhausted." R359.2.d's gear enters ready otherwise. */
  exhausted?: true;
  /**
   * Entrenched Boar — "You may have me enter ready. **If you do, I can't move
   * this turn.**" The second sentence belongs to the same replacement
   * (R369.3, R370.1.b: the entry is replaced by "enters ready, and can't
   * move this turn"), so it is neither a trigger nor something to respond to:
   * when this `ready` replacement is one that applies, the unit arrives with
   * a "can't move" that R317.2.c ends with the turn. The "may" (R371.2: its
   * controller chooses whether to apply it) is one of R355.1's choices made
   * as the card is played, and rides in the play the way an optional
   * additional cost does: the card carries `additionalCost([])`, and this
   * replacement's `when` is `paidAdditionalCost`.
   */
  thenCantMove?: true;
}

/**
 * Every entry replacement on a card. R805.1.a's [Accelerate] — "If you do, I
 * enter ready" — is derived from the keyword rather than written out per card,
 * which is what lets it stop being a special case at the play site.
 */
export function entryReplacementsOf(
  state: GameState,
  cardId: CardId,
): EntryReplacement[] {
  const found: EntryReplacement[] = [];

  if (keywordsOf(state, cardId).includes("accelerate")) {
    found.push({ ready: true, when: { kind: "paidAdditionalCost" } });
  }

  for (const ability of state.cards[cardId]?.abilities ?? []) {
    if (ability.kind !== "entryReplacement") continue;
    const { kind: _tag, ...replacement } = ability;
    found.push(replacement);
  }

  return found;
}

/**
 * Whether `cardId` enters ready rather than exhausted. R370.1.c — replacement
 * effects are applied "before any qualifying event has actually occurred", so
 * this is asked while the permanent is still being built, not corrected after.
 */
export function entersReady(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  context: Pick<ConditionContext, "paidAdditionalCost" | "shownOff"> & { entryLocation?: Location; playedFrom?: PlaySource },
): boolean {
  // Rek'Sai, Breacher — a unit played from anywhere other than a hand has
  // [Accelerate] (R805.1.a): with the cost paid, it enters ready. Asked here
  // because the card has already left the zone that granted it.
  if (
    context.paidAdditionalCost === true &&
    context.playedFrom !== undefined &&
    context.playedFrom !== "hand" &&
    offHandGrantsFrom(state, playerId, cardId).includes("accelerate")
  ) {
    return true;
  }
  // Firelights' Hideout — "the next unit you play this turn has [Accelerate]"
  // (R805.1.a): the grant waits on the player, not on a card that has already
  // left its zone, so it is asked here the same way.
  if (
    context.paidAdditionalCost === true &&
    state.cards[cardId]?.type === "unit" &&
    nextUnitKeywords(state, playerId).includes("accelerate")
  ) {
    return true;
  }
  const asked: ConditionContext = {
    controller: playerId,
    sourceId: cardId,
    // R355.5's choices are already made by now, but none of these ask about
    // them: they describe how the unit itself arrives.
    targets: [],
    ...(context.paidAdditionalCost !== undefined
      ? { paidAdditionalCost: context.paidAdditionalCost }
      : {}),
    // Shadow — "If you play me **to a battlefield**, I enter ready."
    ...(context.entryLocation !== undefined ? { eventLocation: context.entryLocation } : {}),
    // Incorrigible Construct — "I enter ready if you showed off" (R832.1.c.1).
    ...(context.shownOff !== undefined ? { shownOff: context.shownOff } : {}),
  };

  if (
    entryReplacementsOf(state, cardId).some(
      (replacement) =>
        replacement.ready === true &&
        replacement.forFriendlyUnits !== true &&
        replacement.forFriendlyTokens !== true &&
        replacement.forOtherUnits !== true &&
        (replacement.when === undefined || holds(state, replacement.when, asked)),
    )
  ) {
    return true;
  }

  // Wuju Master's "Your units enter ready", read off the player's Legend and
  // permanents, each asked as its own source.
  if (state.cards[cardId]?.type !== "unit") return false;
  // Firebrand Raider — "Other units enter ready": read off every permanent on
  // the board, whoever controls it. The Raider is not on the board as it
  // enters itself, which is the "other".
  if (
    Object.values(state.permanents).some(
      (permanent) =>
        permanent.cardId !== cardId &&
        (state.cards[permanent.cardId]?.abilities ?? []).some(
          (ability) =>
            ability.kind === "entryReplacement" &&
            ability.forOtherUnits === true &&
            ability.ready === true &&
            (ability.when === undefined ||
              // R477.1.a — "you" in its condition is whoever controls it now.
              holds(state, ability.when, { controller: controllerOf(state, permanent.cardId), sourceId: permanent.cardId, targets: [] })),
        ),
    )
  ) {
    return true;
  }
  const seat = state.players[playerId];
  const granters = [
    ...(seat === undefined ? [] : legendsIn(seat)),
    // R477.1.a — a stolen Magma Wurm readies its taker's units.
    ...Object.values(state.permanents)
      .filter((permanent) => controllerOf(state, permanent.cardId) === playerId)
      .map((permanent) => permanent.cardId),
  ];
  return granters.some((sourceId) =>
    (state.cards[sourceId]?.abilities ?? []).some(
      (ability) =>
        ability.kind === "entryReplacement" &&
        ability.forFriendlyUnits === true &&
        ability.ready === true &&
        (ability.when === undefined ||
          holds(state, ability.when, {
            controller: playerId,
            sourceId,
            targets: [],
            // The Exile — "units you play **to battlefields you control**":
            // where this unit is entering.
            ...(context.entryLocation !== undefined ? { eventLocation: context.entryLocation } : {}),
          })),
    ),
  );
}

/**
 * Entrenched Boar — whether `cardId` arrives unable to move this turn: one of
 * its own "enters ready" replacements that applies to this entry says so
 * (`EntryReplacement.thenCantMove`). Asked beside `entersReady`, of the same
 * entry, and never of a replacement another card grants.
 */
export function entersUnableToMove(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  context: Pick<ConditionContext, "paidAdditionalCost" | "shownOff"> & { entryLocation?: Location },
): boolean {
  const asked: ConditionContext = {
    controller: playerId,
    sourceId: cardId,
    targets: [],
    ...(context.paidAdditionalCost !== undefined ? { paidAdditionalCost: context.paidAdditionalCost } : {}),
    ...(context.entryLocation !== undefined ? { eventLocation: context.entryLocation } : {}),
    ...(context.shownOff !== undefined ? { shownOff: context.shownOff } : {}),
  };
  return entryReplacementsOf(state, cardId).some(
    (replacement) =>
      replacement.ready === true &&
      replacement.thenCantMove === true &&
      replacement.forFriendlyUnits !== true &&
      replacement.forFriendlyTokens !== true &&
      (replacement.when === undefined || holds(state, replacement.when, asked)),
  );
}

/**
 * Renata Glasc, Industrialist — "Your tokens enter ready." R184.1 lets the
 * creating effect say how a token enters; this is the board saying it for
 * every token `playerId` makes, gear as well as units. Read off the player's
 * Legend and the permanents they control, each asked as its own source.
 */
export function tokensEnterReady(state: GameState, playerId: PlayerId): boolean {
  const seat = state.players[playerId];
  const granters = [
    ...(seat === undefined ? [] : legendsIn(seat)),
    ...Object.values(state.permanents)
      .filter((permanent) => controllerOf(state, permanent.cardId) === playerId)
      .map((permanent) => permanent.cardId),
  ];
  return granters.some((sourceId) =>
    (state.cards[sourceId]?.abilities ?? []).some(
      (ability) =>
        ability.kind === "entryReplacement" &&
        ability.forFriendlyTokens === true &&
        ability.ready === true &&
        (ability.when === undefined ||
          holds(state, ability.when, { controller: playerId, sourceId, targets: [] })),
    ),
  );
}

/**
 * R369, the general form — a replacement that intercedes in an event happening
 * to some *other* object rather than describing how its own source arrives.
 *
 * Only deaths so far, which is where the cards are: Soraka, Wanderer, Zhonya's
 * Hourglass, Guardian Angel, Altar of Blood. Damage is the next chokepoint.
 */
export interface DeathReplacement {
  /** Which dying units this can intercede for, relative to its source. */
  scope: PassiveScope;
  /**
   * What happens instead. Resolved with the dying unit as target 0, so
   * "instead heal it, exhaust it, and recall it" is `seq(heal(0), exhaust(0),
   * recall(0))`.
   */
  instead: Effect;
  /** Zhonya's Hourglass — "the **next time** a friendly unit would die". */
  oncePerTurn?: true;
  /** The Boss — "When a **buffed** unit you control would die". */
  buffedOnly?: true;
  /**
   * The Boss — "you may pay [A] and exhaust me to … instead". A Legend's
   * replacement with a price: applied only while the Legend is ready and its
   * controller can pay, and then always taken (mechanic-survey.md).
   */
  legendCost?: Cost;
  /**
   * Altar of Blood — "would die **during combat**": only a unit wearing an
   * Attacker or Defender designation, which R323 leaves on it until the
   * combat ends.
   */
  duringCombat?: true;
  /**
   * Altar of Blood — "**its controller may pay** [A][A][A] to … instead".
   * The dying unit's controller pays and performs the replacement (R190.6.c),
   * whoever controls the battlefield; offered only while they can pay, and
   * declinable (`ApplicableReplacement.optional`).
   */
  unitControllerPays?: Cost;
  /**
   * Mordekaiser, Twice Slain — "if I would die, **you may kill a friendly
   * unit to** heal me, exhaust me, and recall me instead". What may be killed
   * to apply it (never the dying unit itself). Optional (R371.2.b): each unit
   * that could pay is offered as its own answer to R372's question, beside
   * "none", and the one named is killed as the replacement applies.
   */
  killToApply?: TargetFilter;
}

/** One replacement, matched to the death it would intercede in. */
export interface ApplicableReplacement {
  sourceId: CardId;
  controller: PlayerId;
  instead: Effect;
  /** Where its `oncePerTurn` allowance is tallied. */
  tally: string;
  /** "may" — the dying unit's controller can let it die (Altar of Blood). */
  optional?: true;
  /**
   * Unlicensed Armory — an optional replacement its controller set up on
   * purpose this turn: where a kill cannot stop to ask (`killUnitsUnasked`),
   * it is taken rather than declined.
   */
  unaskedTakes?: true;
  /**
   * R373.2 — a replacement with no "once" about it "may only be applied in
   * one sequence, to any number of events that are qualified": Soraka,
   * Wanderer saves every weaker unit dying beside her at the same moment.
   * Absent, giving it to one death of a batch keeps it from the others.
   */
  reusable?: true;
  /**
   * Mordekaiser, Twice Slain — the unit this option kills to apply the
   * replacement (`DeathReplacement.killToApply`). Killed as it applies,
   * before `instead` runs.
   */
  paysWith?: CardId;
  /**
   * How this option is named in R372's prompt, where that is not its source:
   * one replacement offered once per unit that could pay for it is named by
   * that unit. Absent means `sourceId`.
   */
  answer?: CardId;
}

/** The name an option goes by in R372's prompt (`orderReplacements`). */
export function answerOf(option: ApplicableReplacement): CardId {
  return option.answer ?? option.sourceId;
}

/**
 * Every replacement that could apply to `cardId` dying. R374 — a replacement's
 * controller is the controller of its source, which is who R372 may have to
 * ask about ordering.
 */
export function deathReplacementsFor(
  state: GameState,
  cardId: CardId,
): ApplicableReplacement[] {
  const dying = state.permanents[cardId];
  if (dying === undefined) return [];

  const found: ApplicableReplacement[] = [];

  for (const source of Object.values(state.permanents)) {
    const abilities = state.cards[source.cardId]?.abilities ?? [];
    abilities.forEach((ability, index) => {
      if (ability.kind !== "replacement") return;
      if (!replacementCovers(state, ability.scope, source, dying)) return;

      // R371.1 — "may only be applied to the specified number of events each
      // turn. Once they have been applied to that many, they cannot be applied
      // to a later event in the same turn."
      const tally = `replace:${source.cardId}#${index}`;
      if (ability.oncePerTurn === true && (state.triggeredThisTurn[tally] ?? 0) >= 1) {
        return;
      }

      // Mordekaiser, Twice Slain — "you may kill a friendly unit to …
      // instead": one option per unit that could be killed for it, each named
      // by that unit, and none at all when nothing could pay (R371.2.b).
      if (ability.killToApply !== undefined) {
        const controller = controllerOf(state, source.cardId);
        for (const payer of legalTargets(state, controller, ability.killToApply, source.cardId)) {
          if (payer === cardId || state.permanents[payer] === undefined) continue;
          found.push({
            sourceId: source.cardId,
            controller,
            instead: ability.instead,
            tally,
            optional: true,
            paysWith: payer,
            answer: payer,
          });
        }
        return;
      }

      found.push({
        sourceId: source.cardId,
        controller: controllerOf(state, source.cardId),
        instead: ability.instead,
        tally,
        ...(ability.oncePerTurn !== true ? { reusable: true as const } : {}),
      });
    });
  }

  // Altar of Blood — a battlefield's replacement for the units standing on
  // it. A battlefield is no permanent, so it is swept here; R190.6.c lets it
  // apply uncontrolled, because the text names the player who decides.
  if (dying.location.kind === "battlefield" && isUnit(state, cardId)) {
    const battlefieldId = dying.location.id;
    (state.cards[battlefieldId]?.abilities ?? []).forEach((ability, index) => {
      if (ability.kind !== "replacement") return;
      if (ability.scope.target !== "allUnits" || ability.scope.here !== true) return;
      if (ability.duringCombat === true && dying.designation === undefined) return;
      const tally = `replace:${battlefieldId}#${index}`;
      if (ability.oncePerTurn === true && (state.triggeredThisTurn[tally] ?? 0) >= 1) return;
      const price = ability.unitControllerPays;
      const payer = controllerOf(state, cardId);
      if (price !== undefined && payNow(state, payer, cardId, price) === undefined) return;
      found.push({
        sourceId: battlefieldId,
        controller: price === undefined ? (state.battlefields[battlefieldId]?.controller ?? payer) : payer,
        instead: price === undefined ? ability.instead : { op: "seq", steps: [{ op: "payCost", cost: price }, ability.instead] },
        tally,
        ...(price === undefined ? {} : { optional: true as const }),
        // R373.2 — "a unit here", with no "next time" or "once": every unit
        // dying here together may be paid for, each on its own.
        ...(ability.oncePerTurn !== true ? { reusable: true as const } : {}),
      });
    });
  }

  // R107.4.c — a Legend is a Game Object too, at no location (R107.4.b), so
  // only the scopes that do not ask "here" can reach from it.
  const owner = controllerOf(state, cardId);
  const seat = state.players[owner];
  // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
  for (const legendId of seat === undefined || !isUnit(state, cardId) ? [] : legendsIn(seat)) {
    if (seat === undefined) continue;
    (state.cards[legendId]?.abilities ?? []).forEach((ability, index) => {
      if (ability.kind !== "replacement") return;
      if (ability.scope.target !== "friendlyUnits") return;
      if (ability.buffedOnly === true && dying.buffed !== true) return;
      if (ability.legendCost !== undefined) {
        if (legendExhausted(state, legendId)) return;
        const purpose = { kind: "activateAbility" as const, sourceType: "legend" as const, inShowdown: state.showdown !== null };
        if (spend(seat.runePool, ability.legendCost, purpose) === undefined) return;
      }
      const tally = `replace:${legendId}#${index}`;
      if (ability.oncePerTurn === true && (state.triggeredThisTurn[tally] ?? 0) >= 1) return;
      found.push({
        sourceId: legendId,
        controller: owner,
        instead:
          ability.legendCost === undefined
            ? ability.instead
            : { op: "seq", steps: [{ op: "payLegendCost", cost: ability.legendCost }, ability.instead] },
        tally,
      });
    });
  }

  // Guardian Angel — "If I would die, kill Guardian Angel instead…": text an
  // Equipment appends to its unit (R434.1.c), so "I" is the unit and the
  // replacement's source is the Equipment.
  for (const attached of Object.values(state.permanents)) {
    if (attached.attachedTo !== cardId) continue;
    (state.cards[attached.cardId]?.attachment?.abilities ?? []).forEach((ability, index) => {
      if (ability.kind !== "replacement" || ability.scope.target !== "self") return;
      const tally = `replace:${attached.cardId}#attached${index}`;
      if (ability.oncePerTurn === true && (state.triggeredThisTurn[tally] ?? 0) >= 1) return;
      found.push({ sourceId: attached.cardId, controller: controllerOf(state, attached.cardId), instead: ability.instead, tally });
    });
  }

  // Highlander — "The next time it dies this turn, recall it exhausted
  // instead." A replacement granted to one unit for a while, so it rides the
  // modifier list; R371.1's once is the same tally a printed one uses.
  for (const modifier of state.modifiers) {
    if (modifier.targetId !== cardId || modifier.modification.op !== "deathShield") continue;
    const tally = `replace:${modifier.id}`;
    if ((state.triggeredThisTurn[tally] ?? 0) >= 1) continue;
    // Unlicensed Armory — "you may pay [Fury] to recall it … instead": offered
    // only while the price can be paid, and declinable ("may"), as Altar of
    // Blood's is. A kill that cannot stop to ask pays (`unaskedTakes`,
    // mechanic-survey.md).
    const price = modifier.modification.cost;
    if (price !== undefined && payNow(state, modifier.modification.controller, cardId, price) === undefined) continue;
    found.push({
      sourceId: cardId,
      controller: modifier.modification.controller,
      instead:
        price === undefined
          ? modifier.modification.instead
          : { op: "seq", steps: [{ op: "payCost", cost: price }, modifier.modification.instead] },
      tally,
      ...(price === undefined ? {} : { optional: true as const, unaskedTakes: true as const }),
    });
  }

  return found;
}

/** Honeyfruit — a gear that enters exhausted rather than ready (R359.2.d). */
export function entersExhausted(state: GameState, cardId: CardId): boolean {
  return entryReplacementsOf(state, cardId).some((replacement) => replacement.exhausted === true);
}

/**
 * Whether a replacement's scope covers this dying unit. The same shapes a
 * passive uses, because they ask the same question — "is this one of mine,
 * here, weaker than me".
 */
function replacementCovers(
  state: GameState,
  scope: PassiveScope,
  source: PermanentState,
  dying: PermanentState,
): boolean {
  // R133.8 — a tag narrows any of the unit scopes, the same way it does for a
  // passive. Read through the layers so a copy is covered by what it copied.
  if (
    scope.target !== "self" &&
    scope.tag !== undefined &&
    !tagsOf(state, dying.cardId).includes(scope.tag)
  ) {
    return false;
  }

  switch (scope.target) {
    case "self":
      return source.cardId === dying.cardId;

    case "otherFriendlyUnits":
    case "friendlyUnits": {
      if (scope.target === "otherFriendlyUnits" && source.cardId === dying.cardId) {
        return false;
      }
      if (
        controllerOf(state, source.cardId) !== controllerOf(state, dying.cardId)
      ) {
        return false;
      }
      if (!isUnit(state, dying.cardId)) return false;
      if (scope.here === true && !sameLocation(source.location, dying.location)) {
        return false;
      }
      // Soraka, Wanderer — "if it has less Might than me": compared as the
      // death is about to happen, which is when R370.1.c applies it.
      if (scope.target === "friendlyUnits" && scope.weakerThanSource === true) {
        if (source.cardId === dying.cardId) return false;
        return mightOf(state, dying.cardId) < mightOf(state, source.cardId);
      }
      return true;
    }

    case "enemyUnits": {
      if (
        controllerOf(state, source.cardId) === controllerOf(state, dying.cardId)
      ) {
        return false;
      }
      if (!isUnit(state, dying.cardId)) return false;
      if (scope.here === true && !sameLocation(source.location, dying.location)) {
        return false;
      }
      if (scope.weakerThanSource === true) {
        return mightOf(state, dying.cardId) < mightOf(state, source.cardId);
      }
      return true;
    }

    case "allUnits": {
      if (!isUnit(state, dying.cardId)) return false;
      if (scope.here === true) {
        return sameLocation(source.location, dying.location);
      }
      return true;
    }

    // "Your gear" (Watchful Curator's scope): a gear its source's controller
    // controls. No replacement in the pool uses it; it is here so the scopes
    // a passive and a replacement share stay one list.
    case "friendlyGear": {
      if (controllerOf(state, source.cardId) !== controllerOf(state, dying.cardId)) return false;
      if (!cardIsType(state.cards[dying.cardId], "gear")) return false;
      if (scope.here === true) return sameLocation(source.location, dying.location);
      return true;
    }

    default: {
      const unhandled: never = scope;
      return false;
    }
  }
}

/**
 * R369.2 / R437 — every replacement watching damage of this kind headed at
 * this unit, in creation order and before any has been applied.
 */
export function damageReplacementsFor(
  state: GameState,
  cardId: CardId,
  from: "combat" | "spellOrAbility",
): DamageReplacement[] {
  return state.damageReplacements.filter(
    (entry) =>
      (entry.targetId === undefined || entry.targetId === cardId) &&
      (entry.from === "any" || entry.from === from),
  );
}

/**
 * R372's question: do several replacements apply to this damage, so that the
 * controller of the unit has an order to choose? The order changes the number
 * — the rules' own example has prevent-then-double landing differently from
 * double-then-prevent.
 */
export function ambiguousDamage(
  state: GameState,
  cardId: CardId,
  from: "combat" | "spellOrAbility",
): CardId[] | undefined {
  const sources = [
    ...new Set(
      damageReplacementsFor(state, cardId, from).map((entry) => entry.sourceId),
    ),
  ];
  return sources.length > 1 ? sources : undefined;
}

/**
 * Damage on its way to a unit, after every replacement has had its say.
 * R437.2.a allows the result to be 0 — "equivalent to not dealing damage".
 *
 * `order` is R372's answer, as source card ids. Without one the replacements
 * apply in creation order, which is only reached when there is nothing to
 * choose between.
 */
export function replaceDamage(
  state: GameState,
  cardId: CardId,
  amount: number,
  from: "combat" | "spellOrAbility",
  order: CardId[] = [],
  /** Who is dealing it — Esteemed Hierophant's "**enemy** spells and abilities". */
  actor?: PlayerId,
): { state: GameState; amount: number; events: GameEvent[] } {
  // Ambessa — "I can't be dealt damage unless I'm in combat". A restriction,
  // not a prevention: nothing replaces the event, it simply cannot happen.
  // R437.2.a already treats an amount of 0 as "equivalent to not dealing
  // damage", so this is the same outcome without a replacement to order.
  if (
    restricted(state, cardId, "beDealtDamage", {
      ...(actor === undefined ? {} : { actor }),
      bySpellOrAbility: from === "spellOrAbility",
    })
  ) {
    return { state, amount: 0, events: [] };
  }

  const applicable = damageReplacementsFor(state, cardId, from);
  if (applicable.length === 0) return { state, amount, events: [] };

  const ranked = [...applicable].sort((a, b) => {
    const left = order.indexOf(a.sourceId);
    const right = order.indexOf(b.sourceId);
    if (left === -1 && right === -1) return 0;
    if (left === -1) return 1;
    if (right === -1) return -1;
    return left - right;
  });

  let running = amount;
  const events: GameEvent[] = [];
  // By position in the list, not by id: an id is built from the list's length,
  // so it repeats once an earlier entry has gone (R438.3 reduces each Prevent
  // Value by what that one prevented).
  const spent = new Map<number, DamageReplacement>();

  for (const entry of ranked) {
    if (running === 0 && entry.op.kind === "prevent") continue;

    if (entry.op.kind === "scale") {
      running = running * entry.op.factor;
    } else {
      // R437.2 — the damage is replaced with that much less, floored at zero.
      const shield = entry.op.amount === "all" ? running : entry.op.amount;
      const stopped = Math.min(shield, running);
      running -= stopped;
      // R437.3 — "reduce the Prevent Value ... by the prevented amount."
      const at = state.damageReplacements.indexOf(entry);
      if (entry.once === true) {
        spent.set(at, { ...entry, op: { kind: "prevent", amount: 0 } });
      } else if (entry.op.amount !== "all") {
        spent.set(at, {
          ...entry,
          op: { kind: "prevent", amount: entry.op.amount - stopped },
        });
      }
    }
  }

  if (running !== amount) {
    events.push({
      type: "damageReplaced",
      cardId,
      from: amount,
      to: running,
    });
  }

  // R437.3.a — a Prevent Value down to zero stops being tracked.
  const remaining = state.damageReplacements
    .map((entry, at) => spent.get(at) ?? entry)
    .filter((entry) => entry.op.kind !== "prevent" || entry.op.amount !== 0);

  return {
    state: { ...state, damageReplacements: remaining },
    amount: running,
    events,
  };
}
