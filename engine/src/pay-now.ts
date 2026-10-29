import { spend } from "./cost.js";
import type { GameEvent } from "./events.js";
import { seatOf } from "./state.js";
import type { CardId, Cost, GameState, PlayerId } from "./state.js";

/**
 * A price paid in the middle of something else, where the player has no step
 * of their own to tap runes in: Unlicensed Armory's "you may pay [Fury] to heal
 * it, exhaust it, and recall it instead", paid as a death is being replaced.
 *
 * R357.1.a lets resources be added while paying, so the pool pays first and,
 * when it can't, the runes pay directly: ready runes are exhausted for the
 * Energy, then runes are recycled for the Power, exhausted ones first. The
 * same reading the engine takes for a triggered ability's cost; the player
 * does not pick which runes.
 */
export function payNow(
  state: GameState,
  controller: PlayerId,
  sourceId: CardId,
  cost: Cost,
): { state: GameState; events: GameEvent[] } | undefined {
  const seat = seatOf(state, controller);
  const pooled = spend(seat.runePool, cost, {
    kind: "activateAbility",
    inShowdown: state.showdown !== null,
  });
  if (pooled !== undefined) {
    return {
      state: { ...state, players: { ...state.players, [controller]: { ...seat, runePool: pooled } } },
      events: [{ type: "costPaid", playerId: controller, cardId: sourceId, cost }],
    };
  }

  const runes = { ...state.runes };
  const needed = new Set(
    Object.entries(cost.power)
      .filter(([, n]) => Number(n ?? 0) > 0)
      .map(([domain]) => domain),
  );
  const ready = seat.runes
    .filter((id) => runes[id]?.exhausted === false)
    .sort((a, b) => (needed.has(runes[b]!.domain) ? 1 : 0) - (needed.has(runes[a]!.domain) ? 1 : 0));
  if (ready.length < cost.energy) return undefined;
  for (const id of ready.slice(0, cost.energy)) runes[id] = { ...runes[id]!, exhausted: true };

  const recycled: CardId[] = [];
  const pick = (domain: string | undefined, count: number): boolean => {
    const pool = seat.runes
      .filter((id) => !recycled.includes(id) && (domain === undefined || runes[id]?.domain === domain))
      .sort((a, b) => (runes[b]?.exhausted ? 1 : 0) - (runes[a]?.exhausted ? 1 : 0));
    if (pool.length < count) return false;
    recycled.push(...pool.slice(0, count));
    return true;
  };
  for (const [domain, n] of Object.entries(cost.power)) {
    if (!pick(domain, Number(n ?? 0))) return undefined;
  }
  if (!pick(undefined, cost.anyPower)) return undefined;

  for (const id of recycled) delete runes[id];
  return {
    state: {
      ...state,
      runes,
      players: {
        ...state.players,
        [controller]: {
          ...seat,
          runes: seat.runes.filter((id) => !recycled.includes(id)),
          runeDeck: [...seat.runeDeck, ...recycled],
        },
      },
    },
    events: [
      ...recycled.map((cardId) => ({ type: "runeRecycled" as const, playerId: controller, cardId })),
      { type: "costPaid", playerId: controller, cardId: sourceId, cost },
    ],
  };
}
