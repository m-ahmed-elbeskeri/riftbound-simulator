import { seatOf } from "./state.js";
import type { AbilityCost } from "./abilities.js";
import type { GameEvent } from "./events.js";
import { flowCostsOf } from "./costing.js";
import { controllerOf, resourcePartOf } from "./layers.js";
import { holds } from "./conditions.js";
import {
  clearFacedown,
  facedownAt,
  playableFromFacedown,
  revealFacedown,
} from "./hidden.js";
import type {
  CardId,
  Cost,
  GameState,
  Location,
  PlayerId,
  PlaySource,
} from "./state.js";

/**
 * R354.1 — a card is played from its controller's hand by default. Four rules
 * widen that, and each widens it differently:
 *
 * - **Champion Zone** (R108.3.d) changes only where the card comes from.
 * - **Facedown Zone** (R811.1.b) grants [Reaction], zeroes the base cost, and
 *   R811.1.d.1 fixes the destination to the battlefield it was hidden at.
 * - **Trash**, via [Flow] (R829.1.b), replaces the base cost outright
 *   (R829.1.c.1) and redirects the card on its way off the chain
 *   (R829.1.b.1).
 *
 * Naming the differences in one shape is what keeps the play paths from
 * growing a branch per zone at every step — which is what they had, three
 * ternaries deep, before the trash was a fourth.
 */
export interface PlayZone {
  source: PlaySource;
  /** R811.1.b — the *zone* grants [Reaction], on top of the card's keywords. */
  grantsReaction?: true;
  /** R356.1.b — "ignoring its base cost", which R356.2 can still raise. */
  ignoreBaseCost?: true;
  /**
   * R829.1.c.1 — a cost that *replaces* the base cost during finalization,
   * rather than being added to it or zeroing it.
   */
  alternateCost?: Cost;
  /**
   * R829.1.c.2 — a Flow cost "may include both resource costs and non-resource
   * costs". The resource half is `alternateCost`; these are the rest, paid as
   * the card is played the way any other ability cost is.
   */
  extraCosts?: AbilityCost[];
  /** R811.1.d.1 — "A hidden permanent must be played to that battlefield." */
  destination?: Location;
  /**
   * R829.1.b.1 — when the finalized chain item leaves the chain, banish it
   * rather than trashing it. Recorded on the play because it belongs to *this*
   * play: the same card played from hand next turn does no such thing.
   */
  banishOnLeave?: true;
  /**
   * Fizz, Trickster — "ignoring its Energy cost. (You must still pay its Power
   * cost.)" Narrower than `ignoreBaseCost`, which zeroes the whole thing.
   */
  waiveEnergy?: true;
  /** Fizz — "Recycle that spell after you play it." */
  recycleOnLeave?: true;
  /** Reinforce — "reducing its cost by [5]". */
  reduceEnergy?: number;
  /** Wild Claw — "Then you may do this: Empower it": the permanent enters Empowered. */
  empowerOnEnter?: true;
  /**
   * Fizz — "you may play **a** spell from your trash". One spell: the
   * permission is the modifier with this id, and playing through it spends it.
   */
  consumesGrant?: string;
}

/**
 * R811.1.d — "that battlefield": where a card played out of a Facedown Zone
 * was hidden. R811.1.d.1 already fixed it as the destination, so it is read
 * back off the zone rather than looked up again.
 */
export function hiddenBattlefieldOf(zone: PlayZone): CardId | undefined {
  return zone.source === "facedown" && zone.destination?.kind === "battlefield"
    ? zone.destination.id
    : undefined;
}

/**
 * Every way `cardId` could be played right now, most-ordinary first. A card is
 * in exactly one zone, so this is usually zero or one entry — R829.1.c.3 is
 * the exception, where a spell with several [Flow] costs offers one entry per
 * cost and "its controller may choose which cost to apply as they play it".
 */
export function playZonesFor(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): PlayZone[] {
  const player = seatOf(state, playerId);

  // Jayce, Man of Progress — a granted way to play one card from hand,
  // offered after the ordinary one so index 0 stays the plain play.
  if (player.hand.includes(cardId)) return [{ source: "hand" }, ...grantedHandPlays(state, playerId, cardId), ...alternatePlays(state, playerId, cardId, "hand")];

  // R108.3.d — the Chosen Champion is played from the Champion Zone "following
  // the same rules as any other card": an always-available extra card rather
  // than an inert marker.
  // Jhin, Meticulous Killer's "you may play me for [Mind]" names no zone, so
  // it holds for the Chosen Champion too.
  if (player.champion === cardId) return [{ source: "champion" }, ...alternatePlays(state, playerId, cardId, "champion")];

  const hiddenAt = playableFromFacedown(state, playerId, cardId);
  if (hiddenAt !== undefined) {
    return [
      {
        source: "facedown",
        grantsReaction: true,
        ignoreBaseCost: true,
        destination: { kind: "battlefield", id: hiddenAt },
      },
    ];
  }

  // R829.1.b — "You may play this from your trash for its flow cost. Then
  // banish it." R829.1.b.2 is the limit of what the keyword changes: the zone,
  // and nothing about timing or any other permission.
  if (player.trash.includes(cardId)) {
    const flow = flowCostsOf(state, cardId, playerId).map((costs) => ({
      source: "trash" as const,
      alternateCost: resourcePartOf(costs),
      extraCosts: costs.filter((each) => each.kind !== "pay"),
      banishOnLeave: true as const,
    }));

    // Fizz, Trickster — "you may play a spell from your trash with Energy cost
    // no more than [3], ignoring its Energy cost… Recycle that spell after you
    // play it." A granted permission rather than a keyword, so it is read off
    // the player rather than off the card, but it opens the same door [Flow]
    // does and is offered beside it.
    const granted = grantedTrashPlays(state, playerId, cardId);
    // Undying Legion — "[Legion][>] You may play me from your trash for
    // [3][Fury]": printed on the card (R711), its cost replacing the base
    // cost as [Flow]'s does (R829.1.c.1), but with no banishment after.
    const printed: PlayZone[] = (state.cards[cardId]?.abilities ?? []).flatMap((ability) =>
      ability.kind === "trashPlay" &&
      (ability.when === undefined || holds(state, ability.when, { controller: playerId, sourceId: cardId, targets: [] }))
        ? [{ source: "trash" as const, alternateCost: ability.cost }]
        : [],
    );
    return [...flow, ...granted, ...printed];
  }

  // Void Burrower — the one card it banished, while the permission lasts.
  if (player.banished.includes(cardId)) {
    return state.modifiers
      .filter(
        (modifier) =>
          modifier.targetId === playerId &&
          modifier.modification.op === "playFromBanishment" &&
          modifier.modification.cardId === cardId,
      )
      .map((modifier) => ({
        source: "banished" as const,
        consumesGrant: modifier.id,
        // Blind Fury — "ignoring its cost" (R356.1.b.1).
        ...(modifier.modification.op === "playFromBanishment" && modifier.modification.ignoreCost === true
          ? { ignoreBaseCost: true as const }
          : {}),
        ...(modifier.modification.op === "playFromBanishment" && modifier.modification.reduceEnergy !== undefined
          ? { reduceEnergy: modifier.modification.reduceEnergy }
          : {}),
        ...(modifier.modification.op === "playFromBanishment" && modifier.modification.anyTiming === true
          ? { grantsReaction: true as const }
          : {}),
        ...(modifier.modification.op === "playFromBanishment" && modifier.modification.empower === true
          ? { empowerOnEnter: true as const }
          : {}),
        // Clocktower Guardian — "ignoring its Energy cost" (R356.1.b.2).
        ...(modifier.modification.op === "playFromBanishment" && modifier.modification.waiveEnergy === true
          ? { waiveEnergy: true as const }
          : {}),
        // Nocturne, Horrifying — "play me for [A]" (R356.1.a).
        ...(modifier.modification.op === "playFromBanishment" && modifier.modification.alternateCost !== undefined
          ? { alternateCost: modifier.modification.alternateCost }
          : {}),
      }));
  }

  return [];
}

/**
 * The trash plays a granted permission opens, if any reaches this card.
 *
 * Read off the player's modifiers rather than the card's keywords, because the
 * permission belongs to whoever was granted it — R711 keeps the card in the
 * trash on printed values either way.
 */
function grantedTrashPlays(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): PlayZone[] {
  const card = state.cards[cardId];
  if (card === undefined) return [];

  const out: PlayZone[] = [];
  for (const modifier of state.modifiers) {
    if (modifier.targetId !== playerId) continue;
    const grant = modifier.modification;
    if (grant.op !== "playFromTrash") continue;
    if (grant.cardType !== undefined && card.type !== grant.cardType) continue;
    if (grant.cardId !== undefined && grant.cardId !== cardId) continue;
    // "…with Energy cost no more than [3]", read as printed: R711 leaves a
    // card in the trash on its printed values.
    if (grant.maxEnergy !== undefined && card.cost.energy > grant.maxEnergy) {
      continue;
    }
    out.push({
      source: "trash",
      consumesGrant: modifier.id,
      ...(grant.waiveEnergy === true ? { waiveEnergy: true as const } : {}),
      ...(grant.recycleOnLeave === true
        ? { recycleOnLeave: true as const }
        : {}),
      // Forbidden Technique — "for [1][C][C]" replaces the base cost
      // (R356.1.a), "Then banish this", and the play is made as the trigger
      // that granted it resolves.
      ...(grant.alternateCost !== undefined ? { alternateCost: grant.alternateCost } : {}),
      ...(grant.banishOnLeave === true ? { banishOnLeave: true as const } : {}),
      ...(grant.anyTiming === true ? { grantsReaction: true as const } : {}),
    });
  }

  // Endless Riches — "You may play cards from your trash." Printed on a
  // permanent rather than granted, so it is read off the board for as long as
  // its controller keeps it, and playing through it spends nothing. Every
  // other step of play, costs included, is as normal.
  const fromBoard = Object.values(state.permanents).some(
    (permanent) =>
      (state.cards[permanent.cardId]?.abilities ?? []).some(
        (ability) => ability.kind === "passive" && ability.modification.op === "playFromTrash" && ability.scope.target === "self",
      ) &&
      // R477.1.a — "your" is whoever controls it now: Akshan can take this gear.
      controllerOf(state, permanent.cardId) === playerId,
  );
  if (fromBoard) out.push({ source: "trash" });
  return out;
}

/**
 * Jayce, Man of Progress — "you may play a gear with Energy cost no more than
 * [7] from hand this turn, ignoring its Energy cost." The hand's counterpart
 * of `grantedTrashPlays`: one PlayZone per permission that reaches the card,
 * each spent by the play that uses it. The cap is read as printed (R711).
 */
/**
 * Jhin, Meticulous Killer — "If you've spent [4] or more to play a spell this
 * turn, you may play me for [Mind]." R356.1.a's "for [Cost]", printed on the
 * card and offered as a second way to play it (from hand, or from the Champion
 * Zone, since the text names neither) while its condition
 * holds. It replaces the base cost; additional costs still apply.
 */
function alternatePlays(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  source: "hand" | "champion",
): PlayZone[] {
  const card = state.cards[cardId];
  if (card === undefined) return [];
  return card.abilities
    .filter((ability) => ability.kind === "alternateCost")
    .filter((ability) => ability.when === undefined || holds(state, ability.when, { controller: playerId, sourceId: cardId, targets: [] }))
    .map((ability) => ({ source, alternateCost: ability.cost }));
}

function grantedHandPlays(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): PlayZone[] {
  const card = state.cards[cardId];
  if (card === undefined) return [];
  const out: PlayZone[] = [];
  for (const modifier of state.modifiers) {
    if (modifier.targetId !== playerId) continue;
    const grant = modifier.modification;
    if (grant.op !== "playFromHand") continue;
    if (grant.cardType !== undefined && card.type !== grant.cardType) continue;
    if (grant.maxEnergy !== undefined && card.cost.energy > grant.maxEnergy) continue;
    if (grant.keyword !== undefined && !card.keywords.includes(grant.keyword)) continue;
    out.push({
      source: "hand",
      consumesGrant: modifier.id,
      ...(grant.waiveEnergy === true ? { waiveEnergy: true as const } : {}),
      ...(grant.ignoreCost === true ? { ignoreBaseCost: true as const } : {}),
      ...(grant.anyTiming === true ? { grantsReaction: true as const } : {}),
      // Ava Achiever's "here" is where a *unit* goes; a gear still goes to base.
      ...(grant.destination !== undefined && card.type === "unit" ? { destination: grant.destination } : {}),
    });
  }
  return out;
}

/**
 * Takes the card out of the zone it was played from. R359.1 moves it to the
 * chain either way; this is only the half that empties the zone behind it.
 *
 * Returns events as well as state because of R421.4: leaving a Facedown Zone
 * is a zone change, and "if a facedown card would change zones … its owner
 * reveals it to all players".
 */
export function leaveZone(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  zone: PlayZone,
): { state: GameState; events: GameEvent[] } {
  const player = seatOf(state, playerId);
  const plain = (next: GameState) => ({ state: next, events: [] });

  switch (zone.source) {
    case "hand": {
      const index = player.hand.indexOf(cardId);
      if (index === -1) return plain(state);
      return plain({
        ...state,
        // Jayce, Man of Progress — the permission was for one gear.
        ...(zone.consumesGrant === undefined
          ? {}
          : { modifiers: state.modifiers.filter((modifier) => modifier.id !== zone.consumesGrant) }),
        players: {
          ...state.players,
          [playerId]: {
            ...player,
            hand: [
              ...player.hand.slice(0, index),
              ...player.hand.slice(index + 1),
            ],
          },
        },
      });
    }
    // R108.3.c — the Champion Zone cannot be refilled by normal means, so it
    // empties for good once the champion is played.
    case "champion":
      return plain({
        ...state,
        players: { ...state.players, [playerId]: { ...player, champion: null } },
      });
    case "facedown": {
      const battlefieldId = facedownAt(state, cardId);
      if (battlefieldId === undefined) return plain(state);
      // R421.4 — it is leaving the Facedown Zone, so its owner reveals it.
      // The reveal is a consequence of the move rather than a permission for
      // it: Noxus Saboteur can stop the disclosure and cannot stop the play.
      const shown = revealFacedown(state, cardId, battlefieldId, playerId);
      return {
        // Only this card: another may be hidden beside it (Bushwhack Trap).
        state: clearFacedown(shown.state, battlefieldId, cardId),
        events: shown.events,
      };
    }
    case "trash":
      return plain({
        ...state,
        players: {
          ...state.players,
          [playerId]: {
            ...player,
            trash: player.trash.filter((id) => id !== cardId),
          },
        },
        // Fizz's permission was for one spell, and this is it.
        ...(zone.consumesGrant === undefined
          ? {}
          : {
              modifiers: state.modifiers.filter(
                (modifier) => modifier.id !== zone.consumesGrant,
              ),
            }),
      });
    // Nocturne, Horrifying is played by his own ability, never through a
    // play zone; listed so the switch stays complete.
    case "mainDeck":
      return plain({
        ...state,
        players: { ...state.players, [playerId]: { ...player, mainDeck: player.mainDeck.filter((id) => id !== cardId) } },
      });
    case "banished":
      return plain({
        ...state,
        players: {
          ...state.players,
          [playerId]: { ...player, banished: player.banished.filter((id) => id !== cardId) },
        },
        modifiers: state.modifiers.filter((modifier) => modifier.id !== zone.consumesGrant),
      });
    default: {
      const unhandled: never = zone.source;
      void unhandled;
      return plain(state);
    }
  }
}
