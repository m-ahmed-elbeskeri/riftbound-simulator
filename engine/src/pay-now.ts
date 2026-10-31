import { spend } from "./cost.js";
import type { GameEvent } from "./events.js";
import { seatOf } from "./state.js";
import type { CardId, Cost, GameState, PaymentPurpose, PlayerId, PowerCount, RunePool } from "./state.js";

/**
 * R357.1 — "In total, pay the combined Energy cost … and Power cost", from
 * whatever the player has: what `pool` can cover of `cost` is spent, and the
 * rest comes back as `owed`, for the runes to pay (R357.1.a lets them be added
 * while paying).
 */
export function spendWhatItCan(pool: RunePool, cost: Cost, purpose: PaymentPurpose): { pool: RunePool; owed: Cost } {
  let left = pool;
  const covered = (amount: number, priced: (count: number) => Cost): number => {
    for (let count = amount; count > 0; count -= 1) {
      const after = spend(left, priced(count), purpose);
      if (after !== undefined) {
        left = after;
        return count;
      }
    }
    return 0;
  };
  const energy = cost.energy - covered(cost.energy, (count) => ({ energy: count, power: {}, anyPower: 0 }));
  const power: PowerCount = {};
  for (const [domain, n] of Object.entries(cost.power)) {
    const amount = Number(n ?? 0);
    power[domain as keyof PowerCount] = amount - covered(amount, (count) => ({ energy: 0, power: { [domain]: count }, anyPower: 0 }));
  }
  const anyPower = cost.anyPower - covered(cost.anyPower, (count) => ({ energy: 0, power: {}, anyPower: count }));
  return { pool: left, owed: { energy, power, anyPower } };
}

/**
 * A price paid in the middle of something else, where the player has no step
 * of their own to tap runes in: Unlicensed Armory's "you may pay [Fury] to heal
 * it, exhaust it, and recall it instead", paid as a death is being replaced.
 *
 * R357.1.a lets resources be added while paying, so the pool pays what it can
 * and the runes pay the rest directly (R357.1): ready runes are exhausted for
 * the Energy, then runes are recycled for the Power, exhausted ones first. The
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
  const purpose: PaymentPurpose = { kind: "activateAbility", inShowdown: state.showdown !== null };
  const pooled = spend(seat.runePool, cost, purpose);
  if (pooled !== undefined) {
    return {
      state: { ...state, players: { ...state.players, [controller]: { ...seat, runePool: pooled } } },
      events: [{ type: "costPaid", playerId: controller, cardId: sourceId, cost }],
    };
  }

  const { pool: rest, owed } = spendWhatItCan(seat.runePool, cost, purpose);
  const runes = { ...state.runes };
  const needed = new Set(
    Object.entries(owed.power)
      .filter(([, n]) => Number(n ?? 0) > 0)
      .map(([domain]) => domain),
  );
  const ready = seat.runes
    .filter((id) => runes[id]?.exhausted === false)
    .sort((a, b) => (needed.has(runes[b]!.domain) ? 1 : 0) - (needed.has(runes[a]!.domain) ? 1 : 0));
  if (ready.length < owed.energy) return undefined;
  for (const id of ready.slice(0, owed.energy)) runes[id] = { ...runes[id]!, exhausted: true };

  const recycled: CardId[] = [];
  const pick = (domain: string | undefined, count: number): boolean => {
    const pool = seat.runes
      .filter((id) => !recycled.includes(id) && (domain === undefined || runes[id]?.domain === domain))
      .sort((a, b) => (runes[b]?.exhausted ? 1 : 0) - (runes[a]?.exhausted ? 1 : 0));
    if (pool.length < count) return false;
    recycled.push(...pool.slice(0, count));
    return true;
  };
  for (const [domain, n] of Object.entries(owed.power)) {
    if (!pick(domain, Number(n ?? 0))) return undefined;
  }
  if (!pick(undefined, owed.anyPower)) return undefined;

  for (const id of recycled) delete runes[id];
  return {
    state: {
      ...state,
      runes,
      players: {
        ...state.players,
        [controller]: {
          ...seat,
          runePool: rest,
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
