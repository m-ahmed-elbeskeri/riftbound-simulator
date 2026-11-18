import { addsResources, applyAction } from "./actions.js";
import type { Action } from "./actions.js";
import { modeCountOf } from "./actions.js";
import { modeOf } from "./abilities.js";
import type { AbilityCost, ActivatedAbility } from "./abilities.js";
import {
  choicePoolFor,
  choosingCostsOf,
  flowCostsOf,
  legendSpellCost,
  nonResourceCostsOf,
  optionalDiscountReaches,
  discountChoiceReaches,
  paysAnyAmountOfPower,
  repeatCostsOf,
} from "./costing.js";
import type { PlayZone } from "./zones.js";
import { hiddenBattlefieldOf, playZonesFor } from "./zones.js";
import { legalTargets, NO_TARGET } from "./decisions.js";
import { abilitiesOf, controllerOf, isUnit, mightOf } from "./layers.js";
import type { TargetFilter } from "./decisions.js";
import { MULLIGAN_MAX } from "./tasks.js";
import { alternativeHideCost, everyFacedown, narrowToHiddenBattlefield } from "./hidden.js";
import { showOffChoices } from "./show-off.js";
import type { CardId, GameState, Location, PlayerId } from "./state.js";
import { legendExhausted, legendsIn, seatOf } from "./state.js";

/**
 * Everything `playerId` may legally do right now.
 *
 * Legality is decided by running each candidate through `applyAction` rather
 * than by re-deriving the rules here. That is the point: a second copy of the
 * legality rules would drift from the first, and the two would disagree about
 * an edge case exactly when it mattered. Candidates are cheap to generate and
 * `applyAction` is pure, so asking it is both correct by construction and free
 * of a maintenance burden.
 *
 * A UI needs this because it has to know what is clickable *before* the click;
 * discovering legality from a rejection only works once you have already acted.
 */
export function legalActions(state: GameState, playerId: PlayerId): Action[] {
  return candidates(state, playerId).filter(
    (action) => applyAction(state, action).ok,
  );
}

/** Every location a permanent could be asked to go to. */
function locations(state: GameState, playerId: PlayerId): Location[] {
  return [
    { kind: "base", player: playerId },
    ...state.battlefieldOrder.map(
      (id): Location => ({ kind: "battlefield", id }),
    ),
  ];
}

/** Ids a spell might be asked to target: everything on the board or the chain. */
function targetable(state: GameState): CardId[] {
  return [
    ...Object.keys(state.permanents),
    ...state.chain.map((item) =>
      item.kind === "spell" ? item.cardId : item.sourceId,
    ),
  ];
}

/**
 * The filters a card's own rules text names, if any (R355.5). Read off the
 * printed card, because it is still in hand.
 */
function filtersOf(
  state: GameState,
  cardId: CardId,
  mode = 0,
): TargetFilter[] {
  const ability = state.cards[cardId]?.abilities.find(
    (each) => each.kind === "activated" || each.kind === "triggered",
  );
  if (ability === undefined) return [];
  if (ability.kind !== "activated" && ability.kind !== "triggered") return [];
  return modeOf(ability, mode).targeting?.filters ?? [];
}

/**
 * Every tuple of targets a card could legally be pointed at: one choice per
 * filter, in the order the card names them, never reusing an object. A spell
 * that names two things has to be offered as a pair — offering each half alone
 * would mean it never appeared at all.
 */
function targetTuples(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  mode = 0,
  zone?: PlayZone,
): CardId[][] {
  const filters = filtersOf(state, cardId, mode);
  if (filters.length === 0) return [[]];

  // Icathian Rain — the same choice six times over is n^6 answers.
  if (filters.length > 2 && filters.slice(1).every((filter) => filter.again === true)) {
    const units = narrowToHiddenBattlefield(
      state,
      legalTargets(state, playerId, filters[0]!, cardId),
      zone === undefined ? undefined : hiddenBattlefieldOf(zone),
    );
    return spreadTuples(state, playerId, units, filters.length);
  }

  let tuples: CardId[][] = [[]];
  for (const filter of filters) {
    // R811.1.d.2 — played from facedown, each filter chooses at the
    // battlefield it was played from, as `playSpell` will insist.
    // Relative filters (Switcheroo's "at the same battlefield") are judged
    // against each prefix, so the list is worked out per prefix.
    tuples = tuples.flatMap((prefix) =>
      narrowToHiddenBattlefield(
        state,
        legalTargets(
          state,
          playerId,
          filter,
          cardId,
          undefined,
          undefined,
          undefined,
          prefix,
        ),
        zone === undefined ? undefined : hiddenBattlefieldOf(zone),
      )
        // Declining is not an object, so it may answer two positions; nor
        // is a separate instruction's own choice bound by an earlier one.
        .filter((id) => id === NO_TARGET || filter.again === true || !prefix.includes(id))
        .map((id) => [...prefix, id]),
    );
    if (tuples.length === 0) break;
  }
  return tuples;
}

/** How many ways of spreading a repeated choice over enemy units are offered. */
const SPREAD_TUPLE_MAX = 64;

/**
 * Icathian Rain's offered answers. The order of the choices changes nothing, so
 * only how many fall on each unit is enumerated: first every even split over
 * each set of enemy units, fewest units first, then the uneven splits while
 * under the bound, then every friendly unit taking all of them. Like a repeated
 * spell's bound (`REPEAT_TUPLE_MAX`), this keeps the card discoverable without
 * listing every answer; `applyAction` accepts any legal combination.
 */
function spreadTuples(state: GameState, playerId: PlayerId, units: readonly CardId[], choices: number): CardId[][] {
  const foes = units.filter((id) => controllerOf(state, id) !== playerId);
  const friends = units.filter((id) => controllerOf(state, id) === playerId);
  const sets = (size: number): CardId[][] => {
    const out: CardId[][] = [];
    const walk = (start: number, picked: CardId[]): void => {
      if (picked.length === size) {
        out.push(picked);
        return;
      }
      for (let index = start; index < foes.length; index += 1) walk(index + 1, [...picked, foes[index]!]);
    };
    walk(0, []);
    return out;
  };
  const widest = Math.min(choices, foes.length);
  const offered: CardId[][] = [];
  const seen = new Set<string>();
  const offer = (tuple: CardId[]): void => {
    const key = tuple.join("\u0000");
    if (offered.length >= SPREAD_TUPLE_MAX || seen.has(key)) return;
    seen.add(key);
    offered.push(tuple);
  };
  // Even splits: the earlier units take any remainder.
  for (let size = 1; size <= widest; size += 1) {
    for (const set of sets(size)) {
      offer(set.flatMap((id, index) => Array.from({ length: Math.floor(choices / size) + (index < choices % size ? 1 : 0) }, () => id)));
    }
  }
  // Uneven splits, with `choices` shared out over the set in every way.
  const shares = (parts: number, total: number): number[][] =>
    parts === 1 ? [[total]] : Array.from({ length: total - parts + 1 }, (_, n) => n + 1).flatMap((first) => shares(parts - 1, total - first).map((rest) => [first, ...rest]));
  for (let size = 2; size <= widest && offered.length < SPREAD_TUPLE_MAX; size += 1) {
    for (const set of sets(size)) {
      for (const share of shares(size, choices)) {
        offer(set.flatMap((id, index) => Array.from({ length: share[index]! }, () => id)));
      }
    }
  }
  return [...offered, ...friends.map((id) => Array.from({ length: choices }, () => id))];
}

/**
 * How many target tuples a repeated spell will have its executions enumerated
 * independently for. R820.2.a lets each execution choose freely, so k
 * executions over n tuples is n^k answers. Past the bound every execution is
 * offered the same choice as the first, which keeps the *spell* discoverable
 * even where the full space of choices is not. Nothing stops `applyAction`
 * accepting any legal combination the UI builds.
 */
const REPEAT_TUPLE_MAX = 64;

/**
 * Every combination of arms a play could take. `count` of 0 means the card is
 * not modal, which still has exactly one way to be played.
 */
function modeChoices(count: number, executions: number): number[][] {
  if (count === 0) return [Array.from({ length: executions }, () => 0)];
  let out: number[][] = [[]];
  for (let run = 0; run < executions; run += 1) {
    out = out.flatMap((prefix) =>
      Array.from({ length: count }, (_, mode) => [...prefix, mode]),
    );
  }
  return out;
}

/**
 * R820.2 — with [Repeat] paid, the choices for every execution are made as the
 * spell is played, so one action carries them all: one tuple per execution,
 * laid end to end. The tuples are per *mode*, because two arms of the same
 * card can want different things.
 */
function repeatedTargetTuples(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  modes: number[],
  zone?: PlayZone,
): CardId[][] {
  const perRun = modes.map((mode) =>
    targetTuples(state, playerId, cardId, mode, zone),
  );
  const first = perRun[0] ?? [[]];
  if (perRun.length <= 1) return first;

  const total = perRun.reduce((product, each) => product * each.length, 1);
  if (total > REPEAT_TUPLE_MAX) {
    // Past the bound every execution repeats the first one's choice, which
    // only works when the arms want the same things; otherwise the first
    // tuple alone is offered and the rest is left to the UI.
    return perRun.every((each) => each.length === first.length)
      ? first.map((tuple) =>
          Array.from({ length: perRun.length }, () => tuple).flat(),
        )
      : [perRun.flatMap((each) => each[0] ?? [])];
  }

  let out = first;
  for (const next of perRun.slice(1)) {
    out = out.flatMap((prefix) => next.map((tuple) => [...prefix, ...tuple]));
  }
  return out;
}

/** Every subset of `ids` up to `max` in size, including the empty one. */
function subsets<T>(ids: T[], max: number): T[][] {
  let out: T[][] = [[]];
  for (let size = 1; size <= max; size += 1) {
    const previous = out.filter((s) => s.length === size - 1);
    for (const base of previous) {
      const from = base.length === 0 ? 0 : ids.indexOf(base[base.length - 1]!) + 1;
      for (let i = from; i < ids.length; i += 1) {
        out = [...out, [...base, ids[i]!]];
      }
    }
  }
  return out;
}

/**
 * How long a list this will enumerate every ordering of. A prompt answered
 * with a whole order has n! answers, so it needs a bound; past it the only
 * candidate offered is the order the prompt already lists them in. The UI
 * never relies on this — it stages clicks and sends the order the player
 * built — so the bound only limits what the CLI and the tests can discover.
 */
const ORDER_ENUMERATION_MAX = 4;

/** Every ordering of `ids`, or just `ids` itself once that gets too long. */
function orderings(ids: CardId[]): CardId[][] {
  if (ids.length > ORDER_ENUMERATION_MAX) return [ids];
  if (ids.length <= 1) return [ids];
  return ids.flatMap((id, i) =>
    orderings([...ids.slice(0, i), ...ids.slice(i + 1)]).map((rest) => [
      id,
      ...rest,
    ]),
  );
}

/**
 * How many answers one choosing cost is enumerated with. "Kill any number of
 * friendly units" has 2^n of them, and each one multiplies every other choice
 * on the play, so a wide board needs a bound. The UI never relies on this — it
 * stages the clicks and sends what the player built — so this only limits what
 * the CLI and the tests can discover.
 */
const COST_CHOICE_MAX = 32;

/**
 * R355.1 — every way this play could answer its choosing costs, as one entry
 * per cost in `choosingCostsOf`'s order.
 *
 * The pool is read from the state as it stands *before* the play, so a
 * "discard 1" cost is offered the card being played. `applyAction` computes
 * the same pool after R354 step 1 has emptied its zone and refuses that one —
 * which is the point of filtering candidates through it rather than second-
 * guessing here.
 */
function costChoiceTuples(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  options: { zone?: PlayZone; payOptional?: boolean; payRepeats?: number[] },
): CardId[][][] {
  const costs = choosingCostsOf(state, playerId, cardId, options);
  if (costs.length === 0) return [[]];

  let out: CardId[][][] = [[]];
  for (const cost of costs) {
    const pool = choicePoolFor(state, playerId, cost, cardId);
    // R355.8 — "any number" includes none, so the empty subset is an answer;
    // a stated count admits only the subsets of exactly that size.
    const answers = (
      cost.count === "any"
        ? subsets(pool, pool.length)
        : subsets(pool, cost.count).filter((each) => each.length === cost.count)
    ).slice(0, COST_CHOICE_MAX);
    out = out.flatMap((prefix) => answers.map((answer) => [...prefix, answer]));
  }
  return out;
}

/**
 * R357.1.a — while paying a cost, its payer "can use activated abilities with
 * the Reaction tag that Add resources", and R444.2.c says the same of any
 * instruction to pay. `applyAction` has always accepted those while one of
 * the questions below stands; they were never *offered*, so the only way to
 * fund a "you may pay [1]" was to say yes and let the runes be tapped. A
 * Legend that Adds (Scorn of the Moon, whose Energy is for exactly the
 * showdown Diana, Lunari's trigger opens) could not be used at all.
 *
 * The answers come first, so "the first legal action" is still an answer.
 */
function fundingActions(state: GameState, playerId: PlayerId): Action[] {
  const prompt = state.pending?.prompt;
  if (prompt === undefined) return [];
  const fundable =
    prompt.kind === "confirmOptional" ||
    prompt.kind === "chooseTargets" ||
    prompt.kind === "chooseMode" ||
    prompt.kind === "chooseCost" ||
    prompt.kind === "payOrDecline" ||
    ((prompt.kind === "chooseFromRevealed" || prompt.kind === "chooseOne") && prompt.mayFund === true);
  if (!fundable) return [];
  const player = seatOf(state, playerId);
  const sources = [
    ...player.runes,
    ...Object.values(state.permanents)
      .filter((permanent) => controllerOf(state, permanent.cardId) === playerId)
      .map((permanent) => permanent.cardId),
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    ...legendsIn(player),
  ];
  const out: Action[] = [];
  for (const sourceId of sources) {
    abilitiesOf(state, sourceId).forEach((ability, abilityIndex) => {
      if (ability.kind !== "activated" || !addsResources(state, sourceId, abilityIndex)) return;
      out.push({ type: "activateAbility", playerId, sourceId, abilityIndex });
    });
  }
  return out;
}

export function candidates(state: GameState, playerId: PlayerId): Action[] {
  // R320.1 — while a decision is outstanding, answering it is the only move,
  // apart from adding the resources it may be paid with.
  if (state.pending !== null && state.pending.player === playerId) {
    return [...answersTo(state, playerId), ...fundingActions(state, playerId)];
  }
  return answersTo(state, playerId);
}

function answersTo(state: GameState, playerId: PlayerId): Action[] {
  const pending = state.pending;
  if (pending !== null) {
    if (pending.player !== playerId) return [];
    const { prompt } = pending;

    switch (prompt.kind) {
      case "confirmOptional":
        return [
          { type: "decide", playerId, perform: true },
          { type: "decide", playerId, perform: false },
        ];
      case "mulligan":
        // Bounded by R117.1's "up to two", so this stays small.
        return subsets(prompt.legal, Math.min(prompt.max, MULLIGAN_MAX)).map(
          (targets) => ({ type: "decide", playerId, targets }),
        );
      case "chooseTargets":
        // Only single-target abilities exist so far; a wider count would need
        // combinations here the way the mulligan does.
        return prompt.legal.map((id) => ({
          type: "decide",
          playerId,
          targets: [id],
        }));
      // R372/R436.1.a — answered with the whole list in the order it should
      // apply, so a single id is never a legal answer. Enumerating one id at a
      // time offered nothing `applyAction` would accept, which left the CLI
      // with no move at all once two damage replacements met on one unit.
      case "orderDamage":
      case "orderPredicted":
        return orderings(prompt.legal).map((targets) => ({
          type: "decide",
          playerId,
          targets,
        }));
      // R436.1 — "Recycle any number", so every subset is an answer and the
      // empty one means "keep them all".
      // R436.1 — "Recycle any number", so every subset is an answer and the
      // empty one means "keep them all". Hard Bargain's pay-or-decline is the
      // same two-answer shape: the spell, or nothing.
      // Fox-Fire — every set of the offered units within the Might total.
      case "chooseUnitsWithin":
        return subsets(prompt.legal, prompt.legal.length)
          .filter((targets) => targets.reduce((sum, id) => sum + mightOf(state, id), 0) <= prompt.maxMight)
          .map((targets) => ({ type: "decide", playerId, targets }));
      case "predict":
      case "payOrDecline":
        return subsets(prompt.legal, prompt.legal.length).map((targets) => ({
          type: "decide",
          playerId,
          targets,
        }));
      // A mode index rather than a card, but the same shape of answer.
      case "chooseMode":
        return prompt.legal.map((mode) => ({
          type: "decide",
          playerId,
          targets: [String(mode)],
        }));
      // "Discard 2", "keep 2" — an answer names exactly that many (R422.1.a).
      case "chooseFromRevealed":
        if (prompt.keep > 1) {
          return subsets(prompt.legal, prompt.keep)
            .filter((targets) => targets.length === prompt.keep)
            .map((targets) => ({ type: "decide", playerId, targets }));
        }
        return prompt.legal.map((id) => ({ type: "decide", playerId, targets: [id] }));
      // R383.3.b — what pays a trigger's choosing cost: exactly `count` of
      // the pool, or any number of it (R355.13). Bounded like every other
      // cost choice.
      case "chooseCost":
        return (
          prompt.count === "any"
            ? subsets(prompt.legal, prompt.legal.length)
            : subsets(prompt.legal, prompt.count).filter((each) => each.length === prompt.count)
        )
          .slice(0, COST_CHOICE_MAX)
          .map((targets) => ({ type: "decide", playerId, targets }));
      case "assignCombatDamage":
        // Ki Barrier — a unit behind a prevention may be assigned lethal, or
        // lethal and the extra that gets through it (`perform`).
        return prompt.legal.flatMap((id): Action[] => [
          { type: "decide", playerId, targets: [id] },
          ...(prompt.extra?.[id] !== undefined
            ? [{ type: "decide" as const, playerId, targets: [id], perform: true }]
            : []),
        ]);
      case "chooseOne":
      case "orderReplacements":
      case "chooseStagedBattlefield":
      case "chooseOpponent":
        return prompt.legal.map((id) => ({
          type: "decide",
          playerId,
          targets: [id],
        }));
      default: {
        const unhandled: never = prompt;
        return [];
      }
    }
  }

  const player = seatOf(state, playerId);
  const out: Action[] = [
    { type: "passPriority", playerId },
    { type: "passFocus", playerId },
    { type: "endTurn", playerId },
    // R650 — "A player may concede at any time", so it is always legal and
    // belongs here rather than being a rule the UI knows on its own. A caller
    // that does not want it offered filters it out; the engine does not
    // decide that anyone would rather keep playing.
    { type: "concede", playerId },
  ];

  // R108.3.d — the Chosen Champion is playable from its zone alongside the hand.
  const held = [
    ...player.hand,
    ...(player.champion === null ? [] : [player.champion]),
  ];
  // R811.1.b — and a card facedown at a battlefield is playable from there.
  // R829.1.b — and a spell in the trash with [Flow] is playable from there,
  // as is one a granted permission reaches (Fizz, Trickster). Asking
  // `playZonesFor` rather than `flowCostsOf` is what catches the second: the
  // permission is on the player, not the card, and was never offered.
  const playable = [
    ...held,
    // Every card of a zone, a second one hidden beside the first included
    // (Bushwhack Trap, R107.3.b.1, 2026-10-09).
    ...everyFacedown(state)
      .filter((entry) => entry.controller === playerId)
      .map((entry) => entry.cardId),
    ...player.trash.filter(
      (cardId) =>
        flowCostsOf(state, cardId, playerId).length > 0 ||
        playZonesFor(state, playerId, cardId).length > 0,
    ),
    // Void Burrower — a banished card a permission reaches.
    ...player.banished.filter((cardId) => playZonesFor(state, playerId, cardId).length > 0),
  ];

  // R421 — Hide, offered for every held card against every battlefield. The
  // prerequisites are left to `applyAction`, like everything else here.
  // Swift Scout's "[1] instead of [A]" is a second way to pay, so it is a
  // second offer — made only to a player whose Legend prints it.
  const alternative = alternativeHideCost(state, playerId) !== undefined;
  for (const cardId of held) {
    for (const battlefieldId of state.battlefieldOrder) {
      out.push({ type: "hide", playerId, cardId, battlefieldId });
      if (alternative) {
        out.push({
          type: "hide",
          playerId,
          cardId,
          battlefieldId,
          alternativeCost: true,
        });
      }
    }
  }

  // R355.1.a — paying an optional additional cost is a choice made while
  // playing, so each play is offered both ways and `applyAction` prices them.
  const optionalAuras = optionalCostAuraInPlay(state);
  // Ezreal, Prodigy: whether any "[1] or [A] less" is on the board at all, asked once.
  const eitherDiscount = [...Object.keys(state.permanents), ...state.battlefieldOrder].some((id) =>
    (state.cards[id]?.abilities ?? []).some((a) => a.kind === "optionalCostDiscount" && a.energy > 0 && a.anyPower > 0),
  );
  for (const cardId of playable) {
    // R832.1.c — [Show Off] is one more choice made as the card is played:
    // every play is offered without it and once for each thing it could show.
    const shows = showOffAnswers(state, playerId, cardId);
    // Orianna, Mechanical Marvel — "you may pay [1][A] less": where such a
    // discount reaches the card, each play is offered once more passing it
    // up (R355.1), asked once per destination.
    const declines = new Map<string, boolean>();
    const declinable = (destination: Location): boolean => {
      if (!optionalAuras) return false;
      const key = destination.kind === "base" ? "base" : destination.id;
      let known = declines.get(key);
      if (known === undefined) {
        known = optionalDiscountReaches(state, playerId, cardId, destination);
        declines.set(key, known);
      }
      return known;
    };
    for (const payOptional of [false, true]) {
      // Jayce, Man of Progress — a granted second way to play it from hand is
      // a second play (`playFrom`); index 0 is the ordinary one.
      const unitZones = playZonesFor(state, playerId, cardId);
      for (let unitFrom = 0; unitFrom < Math.max(1, unitZones.length); unitFrom += 1) {
        const unitZone = unitZones[unitFrom];
        for (const costChoices of costChoiceTuples(state, playerId, cardId, {
          ...(unitZone === undefined ? {} : { zone: unitZone }),
          payOptional,
        })) {
          for (const destination of locations(state, playerId)) {
            for (const show of shows) {
              const play: Extract<Action, { type: "playUnitFromHand" }> = {
                type: "playUnitFromHand",
                playerId,
                cardId,
                destination,
                payOptional,
                costChoices,
                ...(unitFrom > 0 ? { playFrom: unitFrom } : {}),
                ...show,
              };
              out.push(play);
              if (declinable(destination)) out.push({ ...play, declineDiscount: true });
              // Ezreal, Prodigy — "[1] or [A] less": once more taking the [A].
              if (eitherDiscount && discountChoiceReaches(state, playerId, cardId, { payOptional })) {
                out.push({ ...play, discountPower: true });
              }
            }
          }
        }
      }
      // R820.1.c.2 — each [Repeat] cost is paid or not on its own, so every
      // subset of them is a different play at a different price.
      const repeats = repeatCostsOf(state, cardId, playerId).map(
        (_, index) => index,
      );
      // R829.1.c.3 — and a spell with several [Flow] costs is several plays.
      const zones = Math.max(1, playZonesFor(state, playerId, cardId).length);
      // "Choose one —": every arm is a different play, and with [Repeat] every
      // *combination* of arms is (R820.2.a).
      const modeCount = modeCountOf(state, cardId);
      const distinctModes = state.cards[cardId]?.abilities.some(
        (each) => each.kind === "activated" && each.distinctModes === true,
      ) === true;
      const legendCost = legendSpellCost(state, playerId, cardId) !== undefined;
      // Chronobreak — "pay any amount of Power": every amount up to the units
      // its player controls, past which more Power banishes nothing more.
      // `applyAction` accepts any amount the UI builds.
      const amounts = paysAnyAmountOfPower(state, cardId)
        ? Array.from(
            {
              length:
                1 +
                Object.values(state.permanents).filter(
                  (p) => isUnit(state, p.cardId) && controllerOf(state, p.cardId) === playerId,
                ).length,
            },
            (_, x) => x,
          )
        : [0];
      // Encore — "Choose two": that many arms per execution, in printed order.
      const firstActivated = state.cards[cardId]?.abilities.find((each) => each.kind === "activated");
      const picks = firstActivated?.kind === "activated" ? (firstActivated.chooseModes ?? 1) : 1;
      for (let playFrom = 0; playFrom < zones; playFrom += 1) {
        for (const payRepeats of subsets(repeats, repeats.length)) {
          // Ezreal, Prodigy — "[1] or [A] less": where a cost this play pays
          // has both, the play is offered once more taking the [A] (R355.1.a).
          const powerChoice = eitherDiscount && discountChoiceReaches(state, playerId, cardId, { payOptional, payRepeats });
          const executions = (1 + payRepeats.length) * picks;
          for (const modes of modeChoices(modeCount, executions)) {
            if (picks > 1 && modes.some((m, i) => i % picks > 0 && m <= modes[i - 1]!)) continue;
            // Curtain Call — "Choose one you haven't already chosen": a
            // combination repeating an arm is never legal, and with three
            // [Repeat]s there are hundreds of them to skip unpriced.
            // The arms are then offered in printed order only: every ordering
            // of four distinct arms is a separate play, which multiplied by
            // their targets reached thousands. `applyAction` still accepts
            // any order the UI builds (mechanic-survey.md).
            if (distinctModes && modes.some((m, i) => i > 0 && m <= modes[i - 1]!)) continue;
            const spellZone = playZonesFor(state, playerId, cardId)[playFrom];
            // Starry-Eyed Songstress — the Legend's cost, paid or not (R355.1.a).
            for (const payLegend of legendCost ? [false, true] : [false]) {
            const costTuples = costChoiceTuples(state, playerId, cardId, {
              ...(spellZone === undefined ? {} : { zone: spellZone }),
              payOptional,
              payRepeats,
              ...(payLegend ? { payLegend } : {}),
            });
            for (const chosen of repeatedTargetTuples(
              state,
              playerId,
              cardId,
              modes,
              spellZone,
            )) {
              for (const costChoices of costTuples) {
                for (const show of shows) {
                  for (const payX of amounts) {
                  const spell: Action = {
                    type: "playSpell",
                    playerId,
                    cardId,
                    targets: chosen,
                    payOptional,
                    payRepeats,
                    playFrom,
                    costChoices,
                    ...(modeCount > 0 ? { modes } : {}),
                    ...show,
                    ...(payLegend ? { payLegend } : {}),
                    ...(payX > 0 ? { payX } : {}),
                  };
                  out.push(spell);
                  if (powerChoice) out.push({ ...spell, discountPower: true });
                  }
                }
              }
            }
            }
          }
        }
      }
    }
  }

  // Anything on the board, among this player's runes, or in their Legend Zone
  // may have an ability. The Legend is the one that is not a permanent —
  // R107.4.b makes its zone not a location — so walking `state.permanents`
  // alone walked straight past every Legend with an activated ability.
  const sources = [
    ...Object.keys(state.permanents),
    ...player.runes,
    // Every legend in the Legend Zone, one Neeko added included (R107.4.d.1).
    ...legendsIn(player),
    // Black Market — a battlefield's own activated ability, which "each
    // player may use ... even if they don't control this battlefield"
    // (`ActivatedAbility.anyPlayer`); `activateAbility` says who may.
    ...state.battlefieldOrder.filter((id) => (state.cards[id]?.abilities ?? []).some((ability) => ability.kind === "activated")),
  ];
  for (const sourceId of sources) {
    // Read through the layers, not off the printed card: `activateAbility`
    // indexes `abilitiesOf`, so anything else here would disagree with it. It
    // did — a keyword that expands into an *activated* ability ([Empower]) was
    // playable but never offered, and a copied one indexed the wrong ability.
    const abilities = abilitiesOf(state, sourceId);
    abilities.forEach((ability, abilityIndex) => {
      if (ability.kind !== "activated") return;
      // "Choose one —": one offer per arm, each with its own choices.
      const arms = ability.modes?.map((_, index) => index) ?? [0];
      // R355.1 — an ability's choosing costs are answered as it is activated,
      // the same way a played card's are. Its costs are its own, so the list is
      // `ability.costs` rather than a play's assembled one.
      const costTuples = abilityCostChoiceTuples(state, playerId, sourceId, ability);
      for (const mode of arms) {
        const filters = modeOf(ability, mode).targeting?.filters ?? [];
        const modeField = ability.modes !== undefined ? { mode } : {};
        if (filters.length === 0) {
          for (const costChoices of costTuples) {
            out.push({
              type: "activateAbility",
              playerId,
              sourceId,
              abilityIndex,
              costChoices,
              ...modeField,
            });
          }
          continue;
        }
        for (const chosen of abilityTargetTuples(
          state,
          playerId,
          sourceId,
          ability,
          mode,
        )) {
          for (const costChoices of costTuples) {
            out.push({
              type: "activateAbility",
              playerId,
              sourceId,
              abilityIndex,
              targets: chosen,
              costChoices,
              ...modeField,
            });
          }
        }
      }
    });
  }

  for (const cardId of Object.keys(state.permanents)) {
    for (const destination of locations(state, playerId)) {
      out.push({ type: "standardMove", playerId, cardId, destination });
    }
  }

  return withLegendChoices(state, playerId, out);
}

/**
 * R355.10.g (2026-10-09) — "If a player controls multiple legends, they
 * choose one": a play or activation that pays "exhaust your legend" is
 * offered once for each ready legend (`exhaustLegend`), to a player with two
 * or more of them ready (Neeko, Blending In adds one). With one, nothing is
 * asked and the candidates are as they were.
 */
function withLegendChoices(state: GameState, playerId: PlayerId, actions: Action[]): Action[] {
  const ready = legendsIn(seatOf(state, playerId)).filter((id) => !legendExhausted(state, id));
  if (ready.length < 2) return actions;
  return actions.flatMap((action) =>
    paysYourLegend(state, playerId, action) ? ready.map((legend) => ({ ...action, exhaustLegend: legend })) : [action],
  );
}

/** Whether `action` pays an "exhaust your legend" that names no legend of its own. */
function paysYourLegend(state: GameState, playerId: PlayerId, action: Action): boolean {
  const open = (costs: readonly AbilityCost[]): boolean =>
    costs.some((cost) => cost.kind === "exhaustLegend" && cost.legend === undefined);
  switch (action.type) {
    case "playUnitFromHand":
    case "playSpell": {
      const zone = playZonesFor(state, playerId, action.cardId)[action.playFrom ?? 0];
      return open(
        nonResourceCostsOf(state, playerId, action.cardId, {
          ...(zone === undefined ? {} : { zone }),
          payOptional: action.payOptional === true,
          ...(action.type === "playSpell"
            ? { payRepeats: action.payRepeats ?? [], payLegend: action.payLegend === true }
            : {}),
        }),
      );
    }
    case "activateAbility": {
      const ability = abilitiesOf(state, action.sourceId)[action.abilityIndex];
      return ability?.kind === "activated" && open(ability.costs);
    }
    default:
      return false;
  }
}

/**
 * Orianna, Mechanical Marvel — whether any "you may pay less" cost aura
 * (`CostAuraAbility.optional`) is printed on a permanent, legend or
 * battlefield in play, the places `costAurasFor` sweeps. Asked once per
 * `candidates` call so a board without one pays nothing for the offer.
 */
function optionalCostAuraInPlay(state: GameState): boolean {
  const sources = [
    ...Object.keys(state.permanents),
    ...state.battlefieldOrder,
    ...state.turnOrder.flatMap((id) => (state.players[id] === undefined ? [] : legendsIn(state.players[id]!))),
  ];
  return sources.some((id) => (state.cards[id]?.abilities ?? []).some((a) => a.kind === "costAura" && a.optional === true));
}

/**
 * R832.1.c (2026-10-09) — every answer to a card's [Show Off]: not showing
 * off, which "you may" always leaves open and which is the only answer for a
 * card without the keyword, or each thing it could show (`showOffChoices`).
 * Two cards of one name in hand reveal the same thing, so the first stands
 * for both; objects on the board are each their own answer, since two units
 * of one name need not have the same Might.
 */
function showOffAnswers(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): { showOff?: CardId }[] {
  const choices = showOffChoices(state, playerId, cardId);
  if (choices.length === 0) return [{}];
  const hand = seatOf(state, playerId).hand;
  const revealed = new Set<string>();
  const out: { showOff?: CardId }[] = [{}];
  for (const id of choices) {
    if (hand.includes(id)) {
      const name = state.cards[id]?.name ?? id;
      if (revealed.has(name)) continue;
      revealed.add(name);
    }
    out.push({ showOff: id });
  }
  return out;
}

/**
 * Every way an activated ability could answer its own choosing costs. The same
 * shape as `costChoiceTuples`, over the ability's printed cost list rather than
 * over the ordered costs a *play* assembles from four rules.
 */
function abilityCostChoiceTuples(
  state: GameState,
  playerId: PlayerId,
  sourceId: CardId,
  ability: ActivatedAbility,
): CardId[][][] {
  let out: CardId[][][] = [[]];
  for (const cost of ability.costs) {
    if (cost.kind !== "chosen") continue;
    const pool = choicePoolFor(state, playerId, cost, sourceId);
    const answers = (
      cost.count === "any"
        ? subsets(pool, pool.length)
        : subsets(pool, cost.count).filter((each) => each.length === cost.count)
    ).slice(0, COST_CHOICE_MAX);
    out = out.flatMap((prefix) => answers.map((answer) => [...prefix, answer]));
  }
  return out;
}

/**
 * The tuples an *activated* ability's chosen arm could take. Separate from
 * `targetTuples`, which reads a card's first ability off the printed card: an
 * ability being offered here is already in hand, mode and all.
 */
function abilityTargetTuples(
  state: GameState,
  playerId: PlayerId,
  sourceId: CardId,
  ability: ActivatedAbility,
  mode: number,
): CardId[][] {
  const filters = modeOf(ability, mode).targeting?.filters ?? [];
  if (filters.length === 0) return [[]];

  let tuples: CardId[][] = [[]];
  for (const filter of filters) {
    tuples = tuples.flatMap((prefix) =>
      legalTargets(
        state,
        playerId,
        filter,
        sourceId,
        undefined,
        undefined,
        undefined,
        prefix,
      )
        .filter((id) => id === NO_TARGET || filter.again === true || !prefix.includes(id))
        .map((id) => [...prefix, id]),
    );
    if (tuples.length === 0) break;
  }
  return tuples;
}
