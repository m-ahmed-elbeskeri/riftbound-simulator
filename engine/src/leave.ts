import { NO_TARGET } from "./decisions.js";
import type { CardId, GameState } from "./state.js";

/**
 * R124 — "A Game Object that changes zones to or from a Non-Board Zone becomes
 * a new object for the purposes of tracking that object." R124.1 — "all
 * Temporary Modifications of all kinds cease to be tracked on it in all
 * capacities. Examples: Damage is cleared. Counters are removed. Granted
 * Keywords are no longer granted. Statuses are cleared."
 *
 * A permanent's own record (`PermanentState`: damage, buff, stun, Empowered,
 * "attached this turn", moves this turn) goes with the permanent. Everything
 * the engine tracks *by card id* outside that record has to be dropped by
 * hand, because the id outlives the object: a unit returned to hand and
 * played again the same turn has the id it had before, and without this it
 * came back wearing Punch First's +5.
 *
 * What is dropped for each card that left the board:
 *
 * - every modifier applied to it (Might, granted keywords and abilities,
 *   control changes, copy effects, restrictions, death shields), whatever its
 *   duration. R801.3.a.3 says the same of a keyword granted with no duration:
 *   it lasts "as long as that Game Object remains on the Board";
 * - damage replacements that watch it (R437.1.b);
 * - the turn's tallies kept under its id (R383.3.e's "once each turn", a
 *   per-turn activation limit, modes already chosen): the new object has
 *   triggered and chosen nothing;
 * - its last-seen Might (R709 — a new arrival is read against its printed
 *   Might again, R711) and what static passives were last seen taking off it;
 * - it as a target of anything waiting to resolve. R359.3.e.4 — "If a target
 *   changes Zones to or from a Non-Board Zone and then returns to its
 *   original zone, it is no longer a legal target, because it's not treated
 *   as the same object." Chain items and delayed effects that chose it lose
 *   the choice, so coming back does not put it under them again.
 *
 * Modifiers that belong to a *player* (a play permission, a cost change) and
 * modifiers this card was only the source of are left alone: R124 is about
 * what is tracked on the object, not about what it did.
 *
 * Returns the same state when nothing was tracked, so the layer memo, which
 * keys on the identity of `modifiers`, survives the common case.
 */
export function forgetObjects(state: GameState, cardIds: readonly CardId[]): GameState {
  if (cardIds.length === 0) return state;
  const gone = new Set(cardIds);
  let next = state;

  if (state.modifiers.some((modifier) => gone.has(modifier.targetId))) {
    next = { ...next, modifiers: state.modifiers.filter((modifier) => !gone.has(modifier.targetId)) };
  }

  if (state.damageReplacements.some((entry) => entry.targetId !== undefined && gone.has(entry.targetId))) {
    next = {
      ...next,
      damageReplacements: state.damageReplacements.filter(
        (entry) => entry.targetId === undefined || !gone.has(entry.targetId),
      ),
    };
  }

  const tallies = Object.keys(state.triggeredThisTurn).filter((key) => cardIds.some((id) => tallyNames(key, id)));
  if (tallies.length > 0) {
    const kept = { ...state.triggeredThisTurn };
    for (const key of tallies) delete kept[key];
    next = { ...next, triggeredThisTurn: kept };
  }

  if (state.mightSeen !== undefined && cardIds.some((id) => state.mightSeen![id] !== undefined)) {
    const seen = { ...state.mightSeen };
    for (const id of cardIds) delete seen[id];
    next = { ...next, mightSeen: seen };
  }

  // R124 — what static passives were taking off it goes the same way, so coming
  // back under one is a reduction going from nothing to something (`observeMight`).
  if (state.reductionsSeen !== undefined && cardIds.some((id) => state.reductionsSeen![id] !== undefined)) {
    const seen = { ...state.reductionsSeen };
    for (const id of cardIds) delete seen[id];
    next = { ...next, reductionsSeen: seen };
  }

  if (state.chain.some((item) => item.targets.some((id) => gone.has(id)))) {
    next = {
      ...next,
      chain: state.chain.map((item) =>
        item.targets.some((id) => gone.has(id))
          ? { ...item, targets: item.targets.map((id) => (gone.has(id) ? NO_TARGET : id)) }
          : item,
      ),
    };
  }

  if (state.delayed.some((entry) => entry.targets.some((id) => gone.has(id)))) {
    next = {
      ...next,
      delayed: state.delayed.map((entry) =>
        entry.targets.some((id) => gone.has(id))
          ? { ...entry, targets: entry.targets.map((id) => (gone.has(id) ? NO_TARGET : id)) }
          : entry,
      ),
    };
  }

  // R440.3.b (2026-10-09) — a legend added to a Legend Zone "while I'm on the
  // board" (Neeko, Blending In) ceases to exist once its permanent leaves
  // (R107.4.d.2: it may be removed, and exists nowhere else). Anything tracked
  // on it goes too, as for any object that is gone.
  const endedLegends: CardId[] = [];
  let players = next.players;
  for (const playerId of next.turnOrder) {
    const seat = players[playerId];
    const added = seat?.addedLegends;
    if (seat === undefined || added === undefined || !added.some((legend) => gone.has(legend.whileOnBoard))) continue;
    endedLegends.push(...added.filter((legend) => gone.has(legend.whileOnBoard)).map((legend) => legend.cardId));
    players = { ...players, [playerId]: { ...seat, addedLegends: added.filter((legend) => !gone.has(legend.whileOnBoard)) } };
  }
  if (endedLegends.length > 0) next = forgetObjects({ ...next, players }, endedLegends);

  return next;
}

/**
 * Whether a turn tally is kept under this card's id. The keys are built as
 * `<id>#<ability>`, `<label>:<id>`, `<label>:<id>#<ability>` and
 * `<label>:<id>:<mode>`, so the id is always bounded by the start of the key
 * or a `:` on one side and by `#`, `:` or the end on the other. Tallies kept
 * under a player (`unitDied:p1`) never match a card.
 */
function tallyNames(key: string, id: CardId): boolean {
  let at = key.indexOf(id);
  while (at !== -1) {
    const before = at === 0 ? ":" : key[at - 1];
    const after = at + id.length === key.length ? ":" : key[at + id.length];
    if (before === ":" && (after === "#" || after === ":")) return true;
    at = key.indexOf(id, at + 1);
  }
  return false;
}

/**
 * The cards that were permanents in `before` and are not in `after`: what an
 * effect, a kill or a cost just took off the board.
 */
export function departed(before: GameState, after: GameState): CardId[] {
  if (before.permanents === after.permanents) return [];
  const out: CardId[] = [];
  for (const cardId of Object.keys(before.permanents)) {
    if (after.permanents[cardId] === undefined) out.push(cardId);
  }
  return out;
}

/** `forgetObjects` for whatever left the board between two states. */
export function forgetDeparted(before: GameState, after: GameState): GameState {
  return forgetObjects(after, departed(before, after));
}
