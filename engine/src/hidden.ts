import { FACEDOWN_CAPACITY, legendsOf, seatOf } from "./state.js";
import { spend } from "./cost.js";
import type { GameEvent } from "./events.js";
import { abilitiesOf, controllerOf, keywordsOf } from "./layers.js";
import { cannotBeRevealed } from "./restrictions.js";
import { banishedInsteadOfTrash, intoTrash } from "./trash.js";
import { NO_TARGET } from "./decisions.js";
import type { TriggeredAbility } from "./triggers.js";
import type {
  CardId,
  Cost,
  FacedownCard,
  GameState,
  Location,
  PlayerId,
} from "./state.js";

/**
 * R811.1.b — the Hide cost is "[A]": one Power of any domain. R811.3 leaves the
 * card's own cost alone; hiding is an alternative to playing it, not a discount.
 */
export const HIDE_COST = { energy: 0, power: {}, anyPower: 1 } as const;

export type HideRejection =
  | "cardNotFound"
  | "notHidden"
  | "notInHand"
  | "notYourTurn"
  | "wrongPhase"
  | "notOpenState"
  | "battlefieldNotControlled"
  | "facedownZoneOccupied"
  | "noAlternativeCost"
  | "cannotAffordCost";

export interface HideOutcome {
  state: GameState;
  events: GameEvent[];
}

/** One card in a Facedown Zone, with the battlefield whose zone it is in. */
export interface FacedownEntry extends FacedownCard {
  battlefieldId: CardId;
}

/**
 * R107.3 — the cards in one battlefield's Facedown Zone, in the order they
 * were hidden. One at most (R107.3.b) unless something has raised the zone's
 * maximum occupancy (R107.3.b.1, 2026-10-09: Bushwhack Trap), and then the
 * rest are in `GameState.facedownExtra`.
 */
export function facedownCardsAt(
  state: GameState,
  battlefieldId: CardId,
): FacedownCard[] {
  const first = state.facedown?.[battlefieldId];
  const more = state.facedownExtra?.[battlefieldId] ?? [];
  return first === undefined ? [...more] : [first, ...more];
}

/**
 * Every card in every Facedown Zone. The one walk of the zones: anything that
 * asks "which cards are face down" reads this, so a second card at a
 * battlefield is seen wherever the first would be.
 */
export function everyFacedown(state: GameState): FacedownEntry[] {
  const battlefieldIds = Object.keys(state.facedown ?? {});
  for (const battlefieldId of Object.keys(state.facedownExtra ?? {})) {
    if (!battlefieldIds.includes(battlefieldId)) battlefieldIds.push(battlefieldId);
  }
  return battlefieldIds.flatMap((battlefieldId) =>
    facedownCardsAt(state, battlefieldId).map((entry) => ({ ...entry, battlefieldId })),
  );
}

/**
 * R107.3.b — "Each Facedown Zone has a maximum occupancy of one card", and
 * R107.3.b.1 (2026-10-09): "The maximum occupancy of a Facedown Zone can
 * increase or decrease." Bushwhack Trap is what does: "While you or an ally
 * control this battlefield, that player may hide an additional card here", so
 * each `facedownCapacity` ability on a permanent standing at the battlefield
 * counts while that permanent's controller is the one who controls the
 * battlefield. An uncontrolled battlefield has nobody to hide there at all
 * (R107.3.c).
 */
export function facedownCapacity(
  state: GameState,
  battlefieldId: CardId,
): number {
  let capacity = FACEDOWN_CAPACITY;
  const holder = state.battlefields[battlefieldId]?.controller;
  if (holder == null) return capacity;
  for (const permanent of Object.values(state.permanents)) {
    if (permanent.location.kind !== "battlefield") continue;
    if (permanent.location.id !== battlefieldId) continue;
    if (controllerOf(state, permanent.cardId) !== holder) continue;
    for (const ability of abilitiesOf(state, permanent.cardId)) {
      if (ability.kind === "facedownCapacity") capacity += ability.extra;
    }
  }
  return capacity;
}

/**
 * Swift Scout — "You may pay [1] to hide a card with [Hidden] instead of [A]."
 * The alternative a player's Legend offers, if it offers one. R107.4.c keeps
 * the Legend in play for the whole game, so it is always there to be read.
 */
export function alternativeHideCost(
  state: GameState,
  playerId: PlayerId,
): Cost | undefined {
  // Any legend in their Legend Zone, one Neeko added included (R107.4.d.1, 2026-10-09).
  for (const legend of legendsOf(state, playerId)) {
    for (const ability of abilitiesOf(state, legend)) {
      if (ability.kind === "hideCost") return ability.cost;
    }
  }
  return undefined;
}

/**
 * Guerilla Warfare — "You can hide cards ignoring costs this turn." A
 * permission on the player, carried on the modifier list until R317.2.c.
 */
export function hidesForFree(state: GameState, playerId: PlayerId): boolean {
  return state.modifiers.some(
    (modifier) =>
      modifier.targetId === playerId &&
      modifier.modification.op === "hideIgnoringCost",
  );
}

/**
 * R421 — Hide places a card facedown at a battlefield you control. R811.1.c.2
 * is why this is not part of playing a card: hiding does not open a chain, so
 * it resolves immediately and the opponent never gets a window on it.
 *
 * `alternativeCost` pays the Legend's alternative (Swift Scout) instead of
 * R811.1.b's [A]. With the cost waived altogether there is nothing to choose
 * between, so asking for the alternative then is refused rather than offered
 * as a second way to do the same thing.
 */
export function hide(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  battlefieldId: CardId,
  alternativeCost = false,
): HideOutcome | HideRejection {
  const player = seatOf(state, playerId);
  const card = state.cards[cardId];

  if (card === undefined) return "cardNotFound";
  // R811.1.a — the keyword is the prerequisite for the action (R811.1).
  if (!keywordsOf(state, cardId).includes("hidden")) return "notHidden";

  // R811.1.b — "while this card is in your hand or in your Champion Zone".
  const fromChampionZone = player.champion === cardId;
  if (!player.hand.includes(cardId) && !fromChampionZone) return "notInHand";

  // R811.1.b — "on your turn during an Open State".
  if (state.turn.player !== playerId) return "notYourTurn";
  if (state.turn.phase !== "main") return "wrongPhase";
  if (state.showdown !== null || state.chain.length > 0) return "notOpenState";

  // R107.3.c — the controller of the card must control the battlefield.
  if (state.battlefields[battlefieldId]?.controller !== playerId) {
    return "battlefieldNotControlled";
  }
  // R107.3.b / R811.1.b — "that doesn't already have a facedown card hidden
  // there", up to the zone's maximum occupancy: one, or more while a Bushwhack
  // Trap lets this player "hide an additional card here" (R107.3.b.1,
  // 2026-10-09).
  const there = facedownCardsAt(state, battlefieldId);
  if (there.length >= facedownCapacity(state, battlefieldId)) return "facedownZoneOccupied";

  const free = hidesForFree(state, playerId);
  const alternative = alternativeCost
    ? alternativeHideCost(state, playerId)
    : undefined;
  if (alternativeCost && (free || alternative === undefined)) {
    return "noAlternativeCost";
  }
  const price: Cost = free
    ? { energy: 0, power: {}, anyPower: 0 }
    : (alternative ?? HIDE_COST);

  const remainingPool = free
    ? player.runePool
    : spend(player.runePool, price, {
        kind: "hide",
        inShowdown: state.showdown !== null,
      });
  if (remainingPool === undefined) return "cannotAffordCost";

  const facedown: FacedownCard = {
    cardId,
    controller: playerId,
    hiddenOnTurn: state.turn.number,
  };

  return {
    state: {
      ...state,
      players: {
        ...state.players,
        [playerId]: {
          ...player,
          hand: player.hand.filter((id) => id !== cardId),
          ...(fromChampionZone ? { champion: null } : {}),
          runePool: remainingPool,
        },
      },
      // The zone's first card is `facedown`'s; one hidden beside it is listed
      // after it in `facedownExtra`.
      ...(there.length === 0
        ? { facedown: { ...state.facedown, [battlefieldId]: facedown } }
        : {
            facedownExtra: {
              ...(state.facedownExtra ?? {}),
              [battlefieldId]: [...(state.facedownExtra?.[battlefieldId] ?? []), facedown],
            },
          }),
    },
    events: [
      { type: "costPaid", playerId, cardId, cost: price },
      { type: "cardHidden", playerId, cardId, battlefieldId },
    ],
  };
}

/** Which battlefield, if any, has `cardId` facedown at it. */
export function facedownAt(
  state: GameState,
  cardId: CardId,
): CardId | undefined {
  return everyFacedown(state).find((entry) => entry.cardId === cardId)?.battlefieldId;
}

/**
 * R811.1.b — "Beginning on the next turn, this gains [Reaction] and you may
 * play this, ignoring its base cost." The turn it was hidden on is the one turn
 * it cannot be played, whoever's turn it is now.
 */
export function playableFromFacedown(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): CardId | undefined {
  const entry = everyFacedown(state).find((each) => each.cardId === cardId);
  if (entry === undefined || entry.controller !== playerId) return undefined;
  const { battlefieldId } = entry;
  if (state.turn.number <= entry.hiddenOnTurn) return undefined;

  // Noxus Saboteur — "Your opponents' [Hidden] cards can't be revealed here."
  //
  // R421.4 is a prerequisite of the move, not a remark about it: "if a
  // facedown card *would* change zones … its owner reveals it to all
  // players." The reveal is the flip. An action whose required consequence is
  // forbidden cannot be taken, so a card that cannot be revealed here cannot
  // be played from here either — which is the whole of what the card does.
  // Reading it as forbidding only the disclosure makes it forbid nothing:
  // R108.1.b would make the card Public Information on the Chain a moment
  // later regardless.
  if (cannotBeRevealed(state, playerId, battlefieldId)) return undefined;

  return battlefieldId;
}

/** R811.1.d.1 — "A hidden permanent must be played to that battlefield." */
export function forcedDestination(battlefieldId: CardId): Location {
  return { kind: "battlefield", id: battlefieldId };
}

/**
 * R421.4 — "If a facedown card would change zones or if the game ends, its
 * owner reveals it to all players."
 *
 * The only reveal of a facedown card the game has. R424.1.a makes Revealed a
 * temporary *state* rather than a move, and R424.1.a.1 lets other cards
 * reference the act — which is what makes this worth emitting even though the
 * card is on its way somewhere public anyway.
 *
 * **Its lifetime is not defined by the rules.** R424.1.a.3 gives a duration
 * only for a reveal "caused by a Reveal action as instructed by a spell or
 * ability", and this one is caused by the rules. It is treated as lasting to
 * the end of the current resolution, like every other reveal here, because
 * the card is leaving for a public zone and the state has nothing left to
 * describe once it arrives. Written up as a deviation.
 */
export function revealFacedown(
  state: GameState,
  cardId: CardId,
  battlefieldId: CardId,
  owner: PlayerId,
): HideOutcome {
  // Noxus Saboteur — "Your opponents' [Hidden] cards can't be revealed here."
  //
  // A play that would need this reveal never gets here: `playableFromFacedown`
  // refuses it, so the card stays facedown. What still reaches this is the
  // forced removal — R323.7 sweeps a facedown card to the trash when its
  // controller loses the battlefield, and that is the game removing the card
  // rather than a player taking an action, so there is no action to forbid.
  // The reveal is skipped and the removal proceeds. Written up: the rules do
  // not say which of "can't be revealed" and "must be removed" gives way.
  if (cannotBeRevealed(state, owner, battlefieldId)) {
    return { state, events: [] };
  }

  return {
    state: { ...state, revealed: [...state.revealed, cardId] },
    events: [{ type: "cardRevealed", playerId: owner, cardId }],
  };
}

/**
 * Takes a card out of its zone, leaving the rest of the state alone: the one
 * named by `cardId`, or with no `cardId` every card the zone holds. When the
 * zone's first card goes and another is hidden beside it (Bushwhack Trap),
 * that one moves up, so `facedown[battlefieldId]` stays set for as long as
 * the zone holds anything.
 */
export function clearFacedown(
  state: GameState,
  battlefieldId: CardId,
  cardId?: CardId,
): GameState {
  const kept =
    cardId === undefined
      ? []
      : facedownCardsAt(state, battlefieldId).filter((entry) => entry.cardId !== cardId);
  const [first, ...more] = kept;
  const { [battlefieldId]: _gone, ...rest } = state.facedown;
  const facedown = first === undefined ? rest : { ...state.facedown, [battlefieldId]: first };
  if (state.facedownExtra === undefined) return { ...state, facedown };

  const { [battlefieldId]: _beside, ...others } = state.facedownExtra;
  const facedownExtra = more.length === 0 ? others : { ...others, [battlefieldId]: more };
  // No zone holds a second card any more: the field goes with the last of
  // them, so the state reads as one that never had it.
  if (Object.keys(facedownExtra).length === 0) {
    const { facedownExtra: _none, ...bare } = state;
    return { ...bare, facedown };
  }
  return { ...state, facedown, facedownExtra };
}

/**
 * R421.4 then the trash: a facedown card leaving its zone for its owner's
 * trash, revealed on the way. What R323.7 does to every card at a battlefield
 * its controller lost, and what R107.3.b.2 does to the ones a shrunken zone
 * no longer holds.
 */
function trashFacedown(
  state: GameState,
  entry: FacedownEntry,
): HideOutcome {
  // R421.4 — it is changing zones, so its owner reveals it first.
  const shown = revealFacedown(state, entry.cardId, entry.battlefieldId, entry.controller);
  // Read off the state as it stands, not as the sweep began: one player may
  // lose several facedown cards in a single cleanup.
  const owner = seatOf(shown.state, entry.controller);
  return {
    state: {
      ...clearFacedown(shown.state, entry.battlefieldId, entry.cardId),
      players: {
        ...shown.state.players,
        [entry.controller]: {
          ...owner,
          ...intoTrash(shown.state, owner, [entry.cardId]),
        },
      },
    },
    events: [
      ...shown.events,
      {
        type: "facedownRemoved",
        playerId: entry.controller,
        cardId: entry.cardId,
        battlefieldId: entry.battlefieldId,
      },
      // Endless Riches — banished instead: a banish (Master of Shadows).
      ...banishedInsteadOfTrash(shown.state, entry.controller, [entry.cardId]),
    ],
  };
}

/**
 * R107.3.b.2 (2026-10-09) — "If the maximum occupancy of a Facedown Zone
 * decreases to a number less than the number of cards currently located
 * there, the controller of that Facedown Zone must put a number of cards
 * equal to the difference in the trash from the Facedown Zone." The first
 * zone holding more than it may (a Bushwhack Trap left, or changed hands),
 * with how many cards have to go; undefined when every zone fits.
 */
export function overfullFacedown(
  state: GameState,
): { battlefieldId: CardId; controller: PlayerId; cards: CardId[]; excess: number } | undefined {
  for (const battlefieldId of Object.keys(state.facedownExtra ?? {})) {
    const cards = facedownCardsAt(state, battlefieldId);
    const excess = cards.length - facedownCapacity(state, battlefieldId);
    const controller = cards[0]?.controller;
    if (excess <= 0 || controller === undefined) continue;
    return { battlefieldId, controller, cards: cards.map((entry) => entry.cardId), excess };
  }
  return undefined;
}

/**
 * R107.3.b.2 — puts the named cards of one Facedown Zone into their owner's
 * trash (revealed on the way, R421.4). Cards that are not in that zone are
 * passed over.
 */
export function trimFacedown(
  state: GameState,
  battlefieldId: CardId,
  cardIds: readonly CardId[],
): HideOutcome {
  let current = state;
  const events: GameEvent[] = [];
  for (const cardId of cardIds) {
    const entry = facedownCardsAt(current, battlefieldId).find((each) => each.cardId === cardId);
    if (entry === undefined) continue;
    const gone = trashFacedown(current, { ...entry, battlefieldId });
    current = gone.state;
    events.push(...gone.events);
  }
  return { state: current, events };
}

/**
 * R323.7 — "Remove all Hidden cards from all Battlefields that are not
 * controlled by the same player and place them in their owner's Trash."
 * R107.3.d says the same thing from the zone's side: losing control of the
 * battlefield costs you what you hid there.
 */
export function sweepFacedown(state: GameState): HideOutcome {
  let current = state;
  const events: GameEvent[] = [];

  // Every card of the zone goes, a second one hidden beside the first
  // included (R107.3.d: "any cards in the Facedown Zone").
  for (const entry of everyFacedown(state)) {
    if (state.battlefields[entry.battlefieldId]?.controller === entry.controller) {
      continue;
    }
    const gone = trashFacedown(current, entry);
    current = gone.state;
    events.push(...gone.events);
  }

  return { state: current, events };
}

/**
 * "At that battlefield" (R811.1.d.2, R811.1.d.3): a permanent standing there,
 * or the battlefield itself. A player or a chain item is at no battlefield.
 */
export function atHiddenBattlefield(state: GameState, id: CardId, battlefieldId: CardId): boolean {
  if (id === battlefieldId) return true;
  const location = state.permanents[id]?.location;
  return location?.kind === "battlefield" && location.id === battlefieldId;
}

/**
 * R811.1.d.2 (2026-10-09) — "If a hidden spell chooses any targets, those
 * targets must be chosen from among options at the battlefield it was played
 * from, unless it explicitly restricts targeting in such a way that makes this
 * impossible." R811.1.d.3 says the same of a hidden permanent's play effect and
 * "the battlefield it was played to". R811.1.d.4 judges each target on its
 * own, so this narrows one filter's `legal` list at a time.
 *
 * **The exception is approximated.** The rule asks whether the *wording* makes
 * choosing there impossible — "an enemy unit in a base", "a player". What is
 * checked instead is whether anything there qualifies right now: a filter with
 * no legal choice at the battlefield keeps its full list. That covers every
 * wording that rules the battlefield out, and also lets a filter whose wording
 * merely *happens* to find nothing there reach elsewhere. Written up as a
 * deviation. Declining an optional target (`NO_TARGET`) is always kept.
 *
 * `sourceGone`: R811.1.d.3.a — a play effect reads where it was played off its
 * source, and "if the unit is no longer on the board when the play effect
 * attempts to finalize, it will not be able to choose a legal target". A
 * filter the exception does not free has nothing left to choose.
 */
export function narrowToHiddenBattlefield(
  state: GameState,
  legal: CardId[],
  battlefieldId: CardId | undefined,
  sourceGone = false,
): CardId[] {
  if (battlefieldId === undefined) return legal;
  const there = legal.filter((id) => id !== NO_TARGET && atHiddenBattlefield(state, id, battlefieldId));
  if (there.length === 0) return legal;
  const kept = sourceGone ? [] : there;
  return legal.includes(NO_TARGET) ? [...kept, NO_TARGET] : kept;
}

/**
 * R811.1.d.3 (2026-10-09) — the battlefield a triggered ability's targets are
 * held to, if it is the *play effect* of a permanent played from facedown:
 * "When you play me" on the card itself, raised by that play. "The battlefield
 * it was played to", which the play names: R811.1.d.1 puts it where it was
 * hidden, and Last Caress anywhere ("even from face down, can be played to any
 * battlefield", the rule's own Blastcone Fae example). Noted as it triggers
 * (`hiddenAt` on the chain item), where it stands afterwards does not change it.
 */
export function hiddenPlayEffectBattlefield(
  ability: TriggeredAbility,
  inciting: GameEvent,
): CardId | undefined {
  const { trigger } = ability;
  if (trigger.on !== "unitPlayed" && trigger.on !== "cardPlayed") {
    return undefined;
  }
  if (trigger.subject !== "self") return undefined;
  if (inciting.type !== "unitPlayed" || inciting.from !== "facedown") return undefined;
  return inciting.location?.kind === "battlefield" ? inciting.location.id : undefined;
}

/**
 * R359.3.e.2.a (2026-10-09) — a hidden spell's restriction is a targeting
 * requirement it is judged on again as it resolves: "If the unit it chooses
 * moves to a different location, that unit will be an illegal target on
 * resolution of Temporal Breach." R811.1.d.3.a holds a play effect the same
 * way, and once its source is off the board it "will not be able to reference
 * the information of where the unit was played from, and it will mistarget".
 *
 * Whether the target at `index` of an item R811.1.d held to `hiddenAt` has
 * lost its place: it was chosen there (not one of `hiddenFree`, which the
 * exception let reach elsewhere) and is not there now, or the play effect's
 * source has gone.
 */
export function leftHiddenBattlefield(
  state: GameState,
  item: { hiddenAt?: CardId; hiddenFree?: number[] },
  index: number,
  targetId: CardId,
  sourceGone = false,
): boolean {
  if (item.hiddenAt === undefined || targetId === NO_TARGET) return false;
  if (item.hiddenFree?.includes(index) === true) return false;
  return sourceGone || !atHiddenBattlefield(state, targetId, item.hiddenAt);
}
