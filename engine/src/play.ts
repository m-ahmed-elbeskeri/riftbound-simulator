import { controllerOf, isUnit, keywordsOf } from "./layers.js";
import { permanentsAt, sameLocation } from "./state.js";
import type { CardId, Cost, GameState, Location, PlayerId } from "./state.js";

/**
 * R355.2.b — "some Game Effects may grant players permission to play Units to
 * locations that are not normally Valid. Such locations become Valid for the
 * purposes of Playing the Unit."
 *
 * Each entry is one printed permission, not a general predicate: R822.1.d says
 * a card may *expand* Ambush's permissions, and Rengar is the card that does.
 */
export type PlayPermission =
  /** R822.1.b — [Ambush]: "a battlefield where you control Units". */
  | { kind: "whereYouHaveUnits" }
  /**
   * R822.1.d — Rengar, Trophy Hunter: "I can [Ambush] to a battlefield where
   * there are enemy units, even if you don't have units there."
   */
  | { kind: "whereEnemyUnits" }
  /**
   * Sneaky Deckhand — "You may play me to an open battlefield." The rules
   * never define "open", so it is read here as one nobody controls, which is
   * what makes the card do anything: a controlled one is already valid to its
   * controller under R355.2.a. Recorded as a deviation.
   */
  | { kind: "openBattlefield" }
  /**
   * Arachnoid Horror — "I can be played to an occupied battlefield if an
   * enemy unit is alone there." Alone as Lonely Poro's reminder reads it: no
   * other unit its controller controls there. Not an Ambush permission
   * (R822.1.d), so it grants no Reaction timing.
   */
  | { kind: "enemyAlone" }
  /**
   * Deadbloom Predator — "You may play me to an occupied enemy battlefield."
   * R170.11.a: occupied means a unit is present; an enemy battlefield is one
   * an opponent controls (R190). Not an Ambush permission (R822.1.d).
   */
  | { kind: "occupiedEnemyBattlefield" }
  /**
   * Rengar, Pouncing — "I can be played to a battlefield you're attacking."
   * R464.2.c.1 makes whoever applied Contested the attacker, and R323.2's
   * designation says so once combat is under way; either will do. R462.2
   * keeps that battlefield open to its participants.
   */
  | { kind: "attackingBattlefield" }
  /**
   * Perched Grimwyrm — "Play me **only** to a battlefield you conquered this
   * turn. (You can't play me anywhere else.)" A permission and a restriction
   * at once: `validPlayLocations` hands back those battlefields and nothing
   * else, base included.
   */
  | { kind: "onlyConqueredThisTurn" }
  /**
   * Dragon Roost — "Any player may pay [A][A] as an additional cost to play a
   * Dragon. If they do, they play it to this battlefield." Printed on the
   * *battlefield*, not the unit: it makes itself a valid place (R355.2.b) for
   * any player's unit with the tag, and R356.2's additional cost is owed
   * exactly when nothing else makes it valid (`permissionSurcharge`).
   */
  | { kind: "taggedHere"; tag: string; cost: Cost };

/**
 * Last Caress — "The next unit you play this turn, even from face down, can
 * be played to any battlefield." A permission (R355.2.b) its player holds
 * until a unit of theirs is played (`takeNextUnitRiders`, enter.ts).
 */
export function nextUnitAnywhere(state: GameState, playerId: PlayerId): boolean {
  return state.modifiers.some(
    (m) => m.targetId === playerId && m.modification.op === "nextUnitPlayed" && m.modification.anyBattlefield === true,
  );
}

/** Perched Grimwyrm — noted by `score` as a conquest happens (scoring.ts). */
function conqueredThisTurn(state: GameState, playerId: PlayerId, battlefieldId: CardId): boolean {
  return (state.triggeredThisTurn[`conquered:${playerId}:${battlefieldId}`] ?? 0) > 0;
}

function unitsAt(state: GameState, location: Location) {
  return permanentsAt(state, location).filter(
    (permanent) => isUnit(state, permanent.cardId),
  );
}

/**
 * Every permission a card carries. Read off printed keywords and rules text
 * rather than through the layer pipeline: a card in hand has no permanent, and
 * R711 reads anything off the board on its printed values.
 */
export function playPermissionsOf(
  state: GameState,
  cardId: CardId,
): PlayPermission[] {
  const permissions: PlayPermission[] = [];

  // R822.1.b — the keyword's own permission. R822.2 makes duplicates
  // redundant, which falls out of asking whether the keyword is present.
  if (keywordsOf(state, cardId).includes("ambush")) {
    permissions.push({ kind: "whereYouHaveUnits" });
  }

  for (const ability of state.cards[cardId]?.abilities ?? []) {
    if (ability.kind === "playPermission") {
      permissions.push(ability.permission);
    }
  }

  return permissions;
}

/** Whether one permission makes `location` valid right now. */
function grants(
  state: GameState,
  playerId: PlayerId,
  permission: PlayPermission,
  location: Location,
): boolean {
  if (location.kind !== "battlefield") return false;
  const present = unitsAt(state, location);

  switch (permission.kind) {
    case "whereYouHaveUnits":
      return present.some(
        (unit) => controllerOf(state, unit.cardId) === playerId,
      );
    case "whereEnemyUnits":
      return present.some(
        (unit) => controllerOf(state, unit.cardId) !== playerId,
      );
    case "openBattlefield":
      return state.battlefields[location.id]?.controller == null;
    case "enemyAlone": {
      const enemies = present.filter((unit) => controllerOf(state, unit.cardId) !== playerId);
      return enemies.some(
        (unit) =>
          enemies.filter((other) => controllerOf(state, other.cardId) === controllerOf(state, unit.cardId)).length === 1,
      );
    }
    case "occupiedEnemyBattlefield": {
      const its = state.battlefields[location.id]?.controller;
      return its != null && its !== playerId && present.length > 0;
    }
    case "attackingBattlefield":
      return (
        state.battlefields[location.id]?.contestedBy === playerId ||
        present.some((unit) => unit.designation === "attacker" && controllerOf(state, unit.cardId) === playerId)
      );
    case "onlyConqueredThisTurn":
      return conqueredThisTurn(state, playerId, location.id);
    // The battlefield's own permission, asked of the battlefield (`roostFor`).
    case "taggedHere":
      return false;
    default: {
      const unhandled: never = permission;
      return false;
    }
  }
}

/**
 * Dragon Roost — the price this battlefield puts on playing `cardId` to it,
 * if it offers that. Printed tags, the card being in a hand (R711); it names
 * "any player", so it holds whoever controls the battlefield or nobody.
 */
function roostFor(state: GameState, cardId: CardId, battlefieldId: CardId): Cost | undefined {
  const card = state.cards[cardId];
  if (card?.type !== "unit") return undefined;
  for (const ability of state.cards[battlefieldId]?.abilities ?? []) {
    if (ability.kind !== "playPermission" || ability.permission.kind !== "taggedHere") continue;
    if ((card.tags ?? []).includes(ability.permission.tag)) return ability.permission.cost;
  }
  return undefined;
}

/** Whether `location` is valid for this play without a battlefield's own paid permission. */
function validUnpaid(state: GameState, playerId: PlayerId, cardId: CardId, location: Location): boolean {
  if (location.kind !== "battlefield") return true;
  if (state.battlefields[location.id]?.controller === playerId) return true;
  // Last Caress — any battlefield, for the next unit played.
  if (state.cards[cardId]?.type === "unit" && nextUnitAnywhere(state, playerId)) return true;
  // A permission a friendly permanent grants (Miss Fortune, Arachnoid Horror)
  // makes the place valid just as the card's own does (R355.2.b).
  return [...playPermissionsOf(state, cardId), ...grantedPermissions(state, playerId, cardId)].some((permission) =>
    grants(state, playerId, permission, location),
  );
}

/**
 * Miss Fortune, Buccaneer; Arachnoid Horror — permissions a friendly permanent
 * grants every unit its controller plays.
 */
function grantedPermissions(state: GameState, playerId: PlayerId, cardId: CardId): PlayPermission[] {
  if (state.cards[cardId]?.type !== "unit") return [];
  // R477.1.a — the permanent's current controller: a stolen Miss Fortune helps her taker.
  return Object.values(state.permanents)
    .filter((permanent) => controllerOf(state, permanent.cardId) === playerId)
    .flatMap((permanent) =>
      (state.cards[permanent.cardId]?.abilities ?? []).flatMap((ability) =>
        ability.kind === "playPermission" && ability.forFriendlyUnits === true ? [ability.permission] : [],
      ),
    );
}

/**
 * R356.2 — the additional cost a battlefield charges for being played to
 * (Dragon Roost's [A][A]): owed only when its permission is what makes the
 * destination valid, since "may pay" leaves an already-valid play free.
 */
export function permissionSurcharge(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination: Location,
): Cost | undefined {
  if (destination.kind !== "battlefield") return undefined;
  const price = roostFor(state, cardId, destination.id);
  if (price === undefined || validUnpaid(state, playerId, cardId, destination)) return undefined;
  return price;
}

/**
 * Where a gear may be played or created. R149.2: "Gear can only be played to
 * a player's Base unless an effect specifies otherwise." [Deploy] is the
 * effect that does (R830.1.b, 2026-10-09): "This may be played or created to
 * any battlefield" and "Play or create this only to a battlefield", so a gear
 * with it goes to any battlefield on the board, enemy occupied and open ones
 * included (R830.1.b.1), and never to a base.
 *
 * `keywordsOf` reads a card that is not on the board as printed (R711), with
 * whatever its holder's permanents grant it there; a token not yet made is
 * asked by the `deploy` it will print.
 */
export function gearPlayLocations(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  /** For a gear token that does not exist yet: whether it prints [Deploy]. */
  deploy: boolean = keywordsOf(state, cardId).includes("deploy"),
): Location[] {
  if (!deploy) return [{ kind: "base", player: playerId }];
  return state.battlefieldOrder.map((id): Location => ({ kind: "battlefield", id }));
}

/**
 * R355.2 — where a unit may be played. R355.2.a is the default: "the
 * controller's Base or a Battlefield the controller controls." A gear is
 * answered by `gearPlayLocations` instead.
 */
export function validPlayLocations(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
): Location[] {
  if (state.cards[cardId]?.type === "gear") return gearPlayLocations(state, playerId, cardId);
  // Perched Grimwyrm — only where it was conquered this turn, and nowhere else.
  if (playPermissionsOf(state, cardId).some((permission) => permission.kind === "onlyConqueredThisTurn")) {
    return state.battlefieldOrder
      .filter((id) => conqueredThisTurn(state, playerId, id))
      .map((id): Location => ({ kind: "battlefield", id }));
  }
  const locations: Location[] = [{ kind: "base", player: playerId }];
  // Last Caress — "can be played to any battlefield": every one is valid.
  if (state.cards[cardId]?.type === "unit" && nextUnitAnywhere(state, playerId)) {
    return [...locations, ...state.battlefieldOrder.map((id): Location => ({ kind: "battlefield", id }))];
  }

  // Miss Fortune, Buccaneer — permissions a friendly permanent grants every
  // unit its controller plays (R477.1.a, its current controller).
  const granted: PlayPermission[] =
    state.cards[cardId]?.type !== "unit"
      ? []
      : Object.values(state.permanents)
          .filter((permanent) => controllerOf(state, permanent.cardId) === playerId)
          .flatMap((permanent) =>
            (state.cards[permanent.cardId]?.abilities ?? []).flatMap((ability) =>
              ability.kind === "playPermission" && ability.forFriendlyUnits === true ? [ability.permission] : [],
            ),
          );
  for (const battlefieldId of state.battlefieldOrder) {
    const location: Location = { kind: "battlefield", id: battlefieldId };
    const controlled = state.battlefields[battlefieldId]?.controller === playerId;
    const permitted = [...playPermissionsOf(state, cardId), ...granted].some((permission) =>
      grants(state, playerId, permission, location),
    );
    if (controlled || permitted || roostFor(state, cardId, battlefieldId) !== undefined) locations.push(location);
  }

  return locations;
}

export function isValidPlayLocation(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination: Location,
): boolean {
  return validPlayLocations(state, playerId, cardId).some((location) =>
    sameLocation(location, destination),
  );
}

/**
 * Whether this particular play may use Reaction timing (R813).
 *
 * Two shapes reach it. A card that has [Reaction] outright — R819.1.b's
 * [Quick-Draw] gear — is answered by the keyword alone. R822.1.b's [Ambush] is
 * conditional: "I have [Reaction] as long as I'm being played to a battlefield
 * where you control Units", so the grant is tied to *this* play and asked
 * about a destination rather than answered once. R822.3 is why: a location
 * that stops qualifying before finalization stops being valid.
 */
export function playedWithReactionTiming(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination: Location,
): boolean {
  const keywords = keywordsOf(state, cardId);
  // R813 — a permanent that simply *has* [Reaction] may be played at Reaction
  // timing, with no condition attached. R819.1.b's [Quick-Draw] arrives here
  // that way, because `characteristicsOf` derives the keyword from it.
  if (keywords.includes("reaction")) return true;
  if (!keywords.includes("ambush")) return false;
  // R822.1.d — "[Ambush]" as a verb means "play with the permissions of the
  // Ambush keyword", and R822.1.b's permissions include [Reaction]. Rengar's
  // "I can [Ambush] to a battlefield where there are enemy units" therefore
  // pounces at Reaction speed there too, not only on his controller's turn.
  // Sneaky Deckhand's "open battlefield" is not an Ambush permission.
  return playPermissionsOf(state, cardId).some(
    (permission) =>
      permission.kind !== "openBattlefield" &&
      permission.kind !== "enemyAlone" &&
      permission.kind !== "occupiedEnemyBattlefield" &&
      grants(state, playerId, permission, destination),
  );
}
