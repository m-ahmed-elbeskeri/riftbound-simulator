import type { GameEvent, Progress } from "./events.js";
import {
  abilitiesOf,
  controllerOf,
  controllerOnceGone,
  dealsCombatDamage,
  expireModifiers,
  isUnit,
  keywordsOf,
  mightOf,
} from "./layers.js";
// A cycle: abilities.ts imports `killUnits` back from here. ESM allows it
// because neither side calls the other during module initialization, and
// tests/combat.test.ts imports both orders to keep that true.
import { execute } from "./abilities.js";
import { park } from "./tasks.js";
import {
  ambiguousDamage,
  answerOf,
  deathReplacementsFor,
  replaceDamage,
} from "./replacements.js";
import type { ApplicableReplacement } from "./replacements.js";
import { forgetObjects } from "./leave.js";
import { score } from "./scoring.js";
import { banishedInsteadOfTrash, intoTrash } from "./trash.js";
import { ownerOf, permanentsAt, seatOf } from "./state.js";
import type {
  CardId,
  Designation,
  GameState,
  PermanentState,
  PlayerId,
} from "./state.js";

export { mightOf };

/** R142.4.b — lethal is a non-zero amount at or above the unit's Might. */
export function lethalRemaining(
  state: GameState,
  permanent: PermanentState,
): number {
  // R142.4.c — Elder Dragon makes any of its controller's damage enough. In
  // combat the assigner is the unit's opponent, so one point is lethal.
  if (lethalToAnyDamageFrom(state, permanent).length > 0) return 1;
  return Math.max(1, mightOf(state, permanent.cardId) - permanent.damage);
}

/**
 * R142.4.c — the players whose damage, in any amount, is lethal to this unit:
 * its opponents who control a permanent with Elder Dragon's "Any amount of
 * your damage is enough to kill enemy units".
 */
function lethalToAnyDamageFrom(state: GameState, permanent: PermanentState): PlayerId[] {
  if (!isUnit(state, permanent.cardId)) return [];
  const mine = controllerOf(state, permanent.cardId);
  const players = new Set<PlayerId>();
  for (const other of Object.values(state.permanents)) {
    const card = state.cards[other.cardId];
    if (card === undefined || !card.abilities.some((a) => a.kind === "passive" && a.modification.op === "anyDamageLethal")) {
      // Printed first, as a cheap filter; a copy is caught below.
      if (!state.modifiers.some((m) => m.targetId === other.cardId && m.modification.op === "copyOf")) continue;
    }
    const has = abilitiesOf(state, other.cardId).some(
      (ability) => ability.kind === "passive" && ability.modification.op === "anyDamageLethal",
    );
    const theirs = controllerOf(state, other.cardId);
    if (has && theirs !== mine) players.add(theirs);
  }
  return [...players];
}

/**
 * R142.4.c — "This alters the Lethal Damage value for enemy units that have
 * damage marked by you": a damaged unit is lethally damaged once any of that
 * damage is from a player whose Elder Dragon says so.
 */
export function anyDamageIsLethal(state: GameState, permanent: PermanentState): boolean {
  if (permanent.damage <= 0) return false;
  const by = permanent.damagedBy ?? [];
  if (by.length === 0) return false;
  return lethalToAnyDamageFrom(state, permanent).some((player) => by.includes(player));
}

/** R142.4.c — note who dealt damage to a unit, once. */
export function withDealer(by: PlayerId[] | undefined, dealer: PlayerId): PlayerId[] {
  return (by ?? []).includes(dealer) ? [...(by ?? [])] : [...(by ?? []), dealer];
}

/** R142 — healing clears the marked damage, and with it whose it was. */
export function healed(permanent: PermanentState): PermanentState {
  const { damagedBy: _cleared, ...rest } = permanent;
  return { ...rest, damage: 0 };
}

export function unitsAt(
  state: GameState,
  battlefieldId: CardId,
): PermanentState[] {
  return permanentsAt(state, { kind: "battlefield", id: battlefieldId }).filter(
    (permanent) => isUnit(state, permanent.cardId),
  );
}

/** True once units controlled by opposing players share a battlefield. */
export function isCombatAt(state: GameState, battlefieldId: CardId): boolean {
  // R463 (2026-10-09) — "units controlled by two opposing players", and R477.1.a
  // has control change through the layers: a unit taken beside its previous
  // controller's units is a combat, and taking the only enemy ends one.
  const controllers = new Set(
    unitsAt(state, battlefieldId).map((unit) => controllerOf(state, unit.cardId)),
  );
  return controllers.size >= 2;
}

/** One unit's share of a player's summed Might, before any of it is dealt. */
export interface Assignment {
  cardId: CardId;
  amount: number;
}

/**
 * R465.2.c.6 — Tank must be assigned damage first, Backline last. Read through
 * the layers, so a Tank granted by another card counts the same as a printed
 * one (R815.3 makes having Tank a characteristic).
 */
function bandOf(state: GameState, permanent: PermanentState, ignoreTank = false): number {
  const keywords = keywordsOf(state, permanent.cardId);
  if (keywords.includes("tank") && !ignoreTank) return 0;
  if (keywords.includes("backline")) return 2;
  return 1;
}

/**
 * Dune Surfer — "You ignore [Tank] while assigning combat damage here." True
 * when `playerId` controls a unit at the battlefield whose rules text says so;
 * R465.2.c.6's Tank band then folds into the ordinary one for their
 * assignment only. Backline is untouched.
 */
export function ignoresTankAt(state: GameState, playerId: PlayerId, battlefieldId: CardId): boolean {
  return unitsAt(state, battlefieldId).some(
    (unit) =>
      controllerOf(state, unit.cardId) === playerId &&
      abilitiesOf(state, unit.cardId).some(
        (ability) => ability.kind === "passive" && ability.modification.op === "ignoreTankHere",
      ),
  );
}

/**
 * R465.2.c.7 — the units that may legally be assigned damage next: everything
 * still unassigned in the highest-priority band that has anyone left in it.
 * Within a band the order is the assigning player's free choice, which is
 * exactly the choice the engine has to offer them.
 */
export function nextAssignable(
  state: GameState,
  targets: PermanentState[],
  assigned: Assignment[],
  /** Dune Surfer — the assigning player ignores [Tank] here (`ignoresTankAt`). */
  ignoreTank = false,
): PermanentState[] {
  const done = new Set(assigned.map((entry) => entry.cardId));
  const left = targets.filter((target) => !done.has(target.cardId));
  if (left.length === 0) return [];

  const top = Math.min(...left.map((target) => bandOf(state, target, ignoreTank)));
  return left.filter((target) => bandOf(state, target, ignoreTank) === top);
}

/**
 * R465.2.c.3 — exactly lethal before moving on; R465.2.c.4 — never more than
 * that while other units remain unassigned. Once nothing else is left to
 * assign to, the final unit absorbs whatever damage is still in hand.
 */
export function amountFor(
  state: GameState,
  permanent: PermanentState,
  remaining: number,
  isLastUnassigned: boolean,
): number {
  if (isLastUnassigned) return remaining;
  return Math.min(lethalRemaining(state, permanent), remaining);
}

/**
 * Ki Barrier — "Prevent the next 7 damage that would be dealt to it this turn.
 * (Opponents can assign it extra combat damage to kill it.)" The Prevent Value
 * (R437.1.b.1.a) still standing in front of this unit: what an assigning
 * player may add past lethal, R465.2.c.4 notwithstanding, to get through it.
 * A "prevent all" or a one-hit prevention has no number worth assigning into.
 */
export function pendingPrevention(state: GameState, cardId: CardId): number {
  return state.damageReplacements.reduce(
    (sum, entry) =>
      entry.targetId === cardId &&
      entry.from === "any" &&
      entry.once !== true &&
      entry.op.kind === "prevent" &&
      entry.op.amount !== "all"
        ? sum + entry.op.amount
        : sum,
    0,
  );
}

/**
 * The extra a player may assign to `permanent` past `amountFor`: as much of
 * its pending prevention as the damage in hand covers. Nothing for the last
 * unassigned unit, which absorbs whatever is left anyway.
 */
export function extraFor(
  state: GameState,
  permanent: PermanentState,
  remaining: number,
  isLastUnassigned: boolean,
): number {
  if (isLastUnassigned) return 0;
  const spare = remaining - amountFor(state, permanent, remaining, false);
  return Math.max(0, Math.min(pendingPrevention(state, permanent.cardId), spare));
}

/**
 * One legal assignment of `total` across `targets`, always taking the first
 * legal unit at each step. Used where no player choice is offered — either
 * because only one unit is assignable or as a canonical reference ordering.
 */
export function assignDamage(
  state: GameState,
  total: number,
  targets: PermanentState[],
): Map<CardId, number> {
  const assigned: Assignment[] = [];
  let remaining = total;

  while (remaining > 0) {
    const legal = nextAssignable(state, targets, assigned);
    const next = legal[0];
    if (next === undefined) break;

    const amount = amountFor(
      state,
      next,
      remaining,
      assigned.length + 1 === targets.length,
    );
    assigned.push({ cardId: next.cardId, amount });
    remaining -= amount;
  }

  return new Map(assigned.map((entry) => [entry.cardId, entry.amount]));
}

/**
 * R323.2 — units at the battlefield a combat is happening at take their
 * controller's designation; units anywhere else lose theirs (R323.2.c). Assault
 * and Shield key off this, not off "a combat is happening somewhere".
 */
export function assignDesignations(
  state: GameState,
  battlefieldId: CardId,
  attacker: PlayerId,
): Progress {
  const permanents: Record<CardId, PermanentState> = {};
  const events: GameEvent[] = [];

  for (const [cardId, permanent] of Object.entries(state.permanents)) {
    const here =
      permanent.location.kind === "battlefield" &&
      permanent.location.id === battlefieldId;

    if (here && isUnit(state, cardId)) {
      const controller = controllerOf(state, cardId);
      const designation: Designation =
        controller === attacker ? "attacker" : "defender";
      permanents[cardId] = { ...permanent, designation };
      // R323.2.a/b only *gain* a designation a unit doesn't already have, and
      // R464.2.e watches that gaining. Re-affirming one it already holds is not
      // an event, so "when I attack" cannot fire twice for the same combat.
      if (permanent.designation !== designation) {
        events.push({
          type: "designated",
          // R466.2.c.3 — it takes its controller's designation, and "a friendly
          // unit attacks" is that same player's to see.
          playerId: controller,
          cardId,
          designation,
        });
      }
    } else {
      const { designation: _cleared, ...rest } = permanent;
      permanents[cardId] = rest;
    }
  }

  return { state: { ...state, permanents }, events };
}

/** R466.7.a — combat ends, and every designation goes with it. */
export function clearDesignations(state: GameState): GameState {
  const permanents: Record<CardId, PermanentState> = {};
  for (const [cardId, permanent] of Object.entries(state.permanents)) {
    const { designation: _cleared, ...rest } = permanent;
    permanents[cardId] = rest;
  }
  return { ...state, permanents };
}

/**
 * R462 — "Combat can only occur between Units controlled by exactly two
 * players", and R462.3 makes any choice that would produce a three-way combat
 * invalid. So the defending player is whoever else has a unit here: with more
 * than two seats there may be several other players in the game, but never
 * two of them at a battlefield in combat.
 *
 * `null` when nobody is opposing — after the damage step has killed the last
 * of them, which is exactly when there is no side left to name.
 */
export function defenderAt(
  state: GameState,
  battlefieldId: CardId,
  attacker: PlayerId,
): PlayerId | null {
  for (const unit of unitsAt(state, battlefieldId)) {
    const controller = controllerOf(state, unit.cardId);
    if (controller !== attacker) return controller;
  }
  return null;
}

/** R465.2.a/b — each side's summed Might, read before any damage is dealt. */
export function combatSides(
  state: GameState,
  battlefieldId: CardId,
  attacker: PlayerId,
): {
  attackers: PermanentState[];
  defenders: PermanentState[];
  attackerMight: number;
  defenderMight: number;
} {
  const present = unitsAt(state, battlefieldId);
  const attackers = present.filter(
    (unit) => controllerOf(state, unit.cardId) === attacker,
  );
  // Everyone else here, rather than one named opponent: R462 guarantees the
  // two are the only players in this combat, so "not the attacker" and "the
  // defender" name the same units — and this way no id has to be guessed.
  const defenders = present.filter(
    (unit) => controllerOf(state, unit.cardId) !== attacker,
  );
  // R423.1.b — a Stunned unit "does not contribute its might to damage in the
  // combat damage step", and Vilemaw silences an enemy the same way. R423.1.c
  // keeps full Might for lethal purposes, so this is deliberately only about
  // the sum, not about `mightOf`.
  const sum = (units: PermanentState[]) =>
    units.reduce(
      (total, unit) =>
        total +
        (dealsCombatDamage(state, unit.cardId) ? mightOf(state, unit.cardId) : 0),
      0,
    );

  return {
    attackers,
    defenders,
    attackerMight: sum(attackers),
    defenderMight: sum(defenders),
  };
}

/**
 * R465.2.c.1.a / R465.2.d — assigning is not dealing. Both players assign
 * against the same pre-damage board, and only then is all of it dealt at once.
 */
/**
 * R372 for combat damage: the first assignment whose replacements the unit's
 * controller has not yet ordered. Asked by the task before anything is dealt.
 */
export function ambiguousCombatDamage(
  state: GameState,
  assigned: Assignment[],
  ordered: Record<CardId, CardId[]>,
): { cardId: CardId; amount: number; legal: CardId[] } | undefined {
  for (const { cardId, amount } of assigned) {
    if (ordered[cardId] !== undefined) continue;
    const legal = ambiguousDamage(state, cardId, "combat");
    if (legal !== undefined) return { cardId, amount, legal };
  }
  return undefined;
}

export function dealAssigned(
  state: GameState,
  assigned: Assignment[],
  ordered: Record<CardId, CardId[]> = {},
): Progress {
  const permanents = { ...state.permanents };
  const events: GameEvent[] = [];

  let current = state;
  for (const { cardId, amount } of assigned) {
    const permanent = permanents[cardId];
    if (permanent === undefined) continue;

    // R369.2 — prevention and any other replacement intercede here, before the
    // damage lands. R437.2.a allows the result to be 0.
    const replaced = replaceDamage(
      current,
      cardId,
      amount,
      "combat",
      ordered[cardId] ?? [],
    );
    current = replaced.state;
    events.push(...replaced.events);

    // R142.4.c — combat damage is dealt by the opposing side (R462: exactly
    // two players in a combat), which is whose damage it is marked as.
    const mine = controllerOf(state, cardId);
    const opposing = Object.values(state.permanents).find(
      (other) =>
        isUnit(state, other.cardId) &&
        other.location.kind === permanent.location.kind &&
        other.location.kind === "battlefield" &&
        permanent.location.kind === "battlefield" &&
        other.location.id === permanent.location.id &&
        controllerOf(state, other.cardId) !== mine,
    );
    permanents[cardId] = {
      ...permanent,
      damage: permanent.damage + replaced.amount,
      ...(replaced.amount > 0 ? { damagedThisTurn: true as const } : {}),
      ...(replaced.amount > 0 && opposing !== undefined
        ? { damagedBy: withDealer(permanent.damagedBy, controllerOf(state, opposing.cardId)) }
        : {}),
    };
    events.push({
      type: "damageDealt",
      playerId: mine,
      cardId,
      amount: replaced.amount,
    });
  }

  return { state: { ...current, permanents }, events };
}

/** R428 — killed permanents go straight to the trash from the board. */
export interface KillOutcome extends Progress {
  /**
   * R372 — more than one replacement applies to this death and "the controller
   * of the object being acted on determines the order". Nothing has been
   * killed yet; the caller asks, then calls back with the answer.
   */
  choice?: { cardId: CardId; options: ApplicableReplacement[] };
}

/**
 * R428 — killed permanents go straight to the trash from the board, unless a
 * replacement effect intercedes first (R369). R370.1.c applies replacements
 * "before any qualifying event has actually occurred", so this checks *before*
 * the loop below moves anything.
 *
 * R373 treats each simultaneous death separately, which is why the check is
 * per card rather than for the batch.
 */
export function killUnits(
  state: GameState,
  cardIds: CardId[],
  /** Replacements already chosen for a death, by card id (R372's answer). */
  chosen: Record<CardId, CardId> = {},
): KillOutcome {
  if (cardIds.length === 0) return { state, events: [] };

  // A one-use replacement already given to another of these deaths is not
  // offered again (R372 asks once which unit it saves).
  const taken = new Set(Object.entries(chosen).filter(([, id]) => id !== DECLINE).map(([, id]) => id));
  // Mordekaiser, Twice Slain — a unit another death named to pay with is
  // killed by that replacement (R373.1.a), unasked, so its own death is not
  // a question here. Empty unless a Mordekaiser has been answered.
  const named = payersNamed(state, chosen);
  for (const cardId of cardIds) {
    if (state.permanents[cardId] === undefined) continue;
    if (chosen[cardId] === undefined && named.has(cardId)) continue;
    const all = replacementChoices(state, cardId, cardIds);
    const options = chosen[cardId] !== undefined ? all : all.filter((o) => o.reusable === true || !taken.has(o.sourceId));
    if (options.every((o) => o.sourceId === DECLINE)) continue;

    const pick =
      options.length === 1
        ? options[0]!
        : options.find((option) => answerOf(option) === chosen[cardId]);
    // Declined for this unit, so the replacement stays for another one.
    if (pick !== undefined && pick.sourceId === DECLINE) continue;
    // Mordekaiser, Twice Slain — the unit named to pay for it is gone (two
    // of them named the same one): nothing paid, so the death stands.
    if (pick === undefined && chosen[cardId] !== undefined && options.some((o) => o.paysWith !== undefined)) continue;

    // R372 — a genuine choice of order, so the controller of the dying unit is
    // asked. Only raised when the answer could differ.
    if (pick === undefined) {
      return {
        state,
        events: [],
        choice: { cardId, options },
      };
    }

    return applyDeathReplacement(state, cardId, pick, cardIds, chosen);
  }

  return killOutright(state, cardIds);
}

/**
 * R370.1.b — the qualifying event is replaced by the game actions the
 * replacement describes. The unit does not die: R370.1.a.1 makes that the same
 * as the kill never having happened, so no death trigger fires for it.
 *
 * Chained replacements — one applying to what another replaced — are R370.2
 * and R373.2's territory and are deferred; see the survey.
 */
function applyDeathReplacement(
  state: GameState,
  cardId: CardId,
  pick: ApplicableReplacement,
  batch: CardId[],
  chosen: Record<CardId, CardId>,
): KillOutcome {
  // Mordekaiser, Twice Slain — "you may kill a friendly unit to … instead":
  // the unit named is killed first (R412, its own replacements unasked), and
  // then the replacement does what it says.
  const paid = pick.paysWith === undefined ? undefined : killUnitsUnasked(state, [pick.paysWith]);
  if (paid !== undefined) state = paid.state;
  // R371.1 — the allowance is spent whether or not anything visible changed,
  // and it is spent as the replacement applies, before what it does instead:
  // R370.2 (2026-10-09), "A Replacement Effect can only be applied once to an
  // event, or to any Game Actions or events that replace that event". Zhonya's
  // Hourglass made a unit gear (Lady of Clockwork) replaces its own death with
  // "kill this", and that kill is not replaced again: it dies.
  const spent: GameState = {
    ...state,
    triggeredThisTurn: {
      ...state.triggeredThisTurn,
      [pick.tally]: (state.triggeredThisTurn[pick.tally] ?? 0) + 1,
    },
  };
  const outcome = park(
    execute(spent, pick.instead, {
      controller: pick.controller,
      sourceId: pick.sourceId,
      // "it" — the unit whose death was replaced.
      targets: [cardId],
    }),
  );

  const tallied: GameState = outcome.state;

  const events: GameEvent[] = [
    ...(paid?.events ?? []),
    {
      type: "eventReplaced",
      playerId: pick.controller,
      cardId: pick.sourceId,
      subject: cardId,
      replaced: "death",
    },
    ...outcome.events,
  ];

  // The rest of the batch still dies (R373 — each event is separate).
  const rest = killUnits(
    tallied,
    batch.filter((id) => id !== cardId),
    chosen,
  );
  return {
    ...rest,
    state: rest.state,
    events: [...events, ...rest.events],
  };
}

function killOutright(state: GameState, cardIds: CardId[]): Progress {
  // Wraith of Echoes — "the first time a friendly unit dies each turn": the
  // turn's tally as it stood before this batch, so units dying together are
  // all "the first" (R412) and one dying later is not.
  const diedEarlier = state.triggeredThisTurn;
  // Shadow Watcher — "If a friendly unit died during your Beginning Phase
  // this turn": noted per controller, on the turn's own tally.
  if (state.turn.phase === "beginning") {
    const tally = { ...state.triggeredThisTurn };
    for (const cardId of cardIds) {
      const dying = state.permanents[cardId];
      if (dying === undefined || !isUnit(state, cardId)) continue;
      const key = `diedInBeginning:${controllerOf(state, cardId)}`;
      tally[key] = (tally[key] ?? 0) + 1;
    }
    state = { ...state, triggeredThisTurn: tally };
  }
  // Spoils of War — "If an enemy unit has died this turn": every unit death
  // noted against the player who controlled it, on the turn's own tally.
  {
    const tally = { ...state.triggeredThisTurn };
    let noted = false;
    for (const cardId of cardIds) {
      if (state.permanents[cardId] === undefined) continue;
      const type = state.cards[cardId]?.type;
      // Lingering Animus — "if a friendly unit **or gear** died this turn":
      // a gear's death is noted beside the units', under its own name, so
      // "a unit died" still means a unit.
      if (type !== "unit" && type !== "gear") continue;
      const key = `${type === "unit" ? "unitDied" : "gearDied"}:${controllerOf(state, cardId)}`;
      tally[key] = (tally[key] ?? 0) + 1;
      // Lady of Clockwork — a gear that is a unit as well dies as both.
      if (type === "gear" && isUnit(state, cardId)) {
        const unitKey = `unitDied:${controllerOf(state, cardId)}`;
        tally[unitKey] = (tally[unitKey] ?? 0) + 1;
      }
      noted = true;
    }
    if (noted) state = { ...state, triggeredThisTurn: tally };
  }
  const permanents = { ...state.permanents };
  const players = { ...state.players };
  const events: GameEvent[] = [];

  const cards = { ...state.cards };

  // Read from `state`, the board before any of these kills, once per player.
  const echoCounts = new Map<PlayerId, number>();
  const echoes = (player: PlayerId): number => {
    let count = echoCounts.get(player);
    if (count === undefined) {
      count = 0;
      for (const other of Object.values(state.permanents)) {
        if (controllerOf(state, other.cardId) !== player) continue;
        for (const ability of abilitiesOf(state, other.cardId)) {
          if (ability.kind === "triggerEcho" && ability.on === "deathknell") count += 1;
        }
      }
      echoCounts.set(player, count);
    }
    return count;
  };
  // Detonation Amplifier — "Friendly [Deathknell] effects **here** trigger an
  // additional time": the same echo, counted only from sources standing where
  // the dying permanent stands, read off the same pre-death board.
  const echoesAt = (player: PlayerId, where: PermanentState["location"]): number => {
    let count = 0;
    for (const other of permanentsAt(state, where)) {
      if (controllerOf(state, other.cardId) !== player) continue;
      for (const ability of abilitiesOf(state, other.cardId)) {
        if (ability.kind === "triggerEcho" && ability.on === "deathknellHere") count += 1;
      }
    }
    return count;
  };

  for (const cardId of cardIds) {
    const permanent = permanents[cardId];
    if (permanent === undefined) continue;
    delete permanents[cardId];
    // R719.5 — "When a Top-Most Card changes zones from a board zone to a
    // non-board zone, all Attached cards Detach from it, remaining in their
    // current zones." Combat kills don't pass through the cleanup that
    // settles attachments, so Evelynn's Boots stayed "attached" to her at
    // the battlefield after she died; R435.4.a then recalls the loose gear
    // in the next cleanup.
    for (const [otherId, other] of Object.entries(permanents)) {
      if (other.attachedTo !== cardId) continue;
      // The Zero Drive — noted so the host's Deathknell can find this gear.
      const { attachedTo: _host, ...detached } = other;
      const loose = { ...detached, detachedFrom: cardId };
      // R149.3 — loose gear at a battlefield goes home; done here, as the
      // cleanup would, since nothing else settles a combat kill's leftovers.
      // R830.1.b.3 (2026-10-09) — one with [Deploy] is not recalled.
      const home =
        loose.location.kind === "battlefield" &&
        state.cards[otherId]?.type === "gear" &&
        !keywordsOf(state, otherId).includes("deploy");
      // R149.3's "its controller" — read once these kills are done: a gear Akshan
      // took is its old controller's again if he dies now (R719.5).
      const controller = controllerOnceGone(state, otherId, cardIds);
      permanents[otherId] = home ? { ...loose, location: { kind: "base", player: controller } } : loose;
      if (home) events.push({ type: "gearRecalled", playerId: controller, cardId: otherId });
    }

    // R56 — a killed card goes to its *owner's* trash, not its controller's.
    const owner = ownerOf(permanent);

    if (state.cards[cardId]?.isToken === true) {
      // R186.1 — a token put into any non-board zone besides the chain ceases
      // to exist immediately, so it never reaches a trash to be recurred from.
      // Its definition stays in `state.cards`, which is a registry rather than
      // a zone: R808.1.d.2 queues a death trigger *before* the card moves, and
      // a copied Deathknell has to be readable to resolve at all.
      void cards;
    } else {
      // From `players`, not `state`: units of one owner dying together must
      // all reach the trash, not each overwrite the last one's.
      const theirs = players[owner] ?? seatOf(state, owner);
      players[owner] = { ...theirs, ...intoTrash(state, theirs, [cardId]) };
      // Endless Riches — banished instead: a banish (Master of Shadows).
      events.push(...banishedInsteadOfTrash(state, owner, [cardId]));
    }
    // R323.4/R808.1.d.3 — note location and attributes before the card leaves
    // the board. Read from `state`, which this loop never mutates, so units
    // dying together all see the same pre-death board: R323.4's step 3a runs
    // before any of 3b's kills.
    // R740.2.a — alone is "no other friendly units", by who controls them now.
    const mine = controllerOf(state, cardId);
    const alone = !permanentsAt(state, permanent.location).some(
      (other) =>
        other.cardId !== cardId &&
        controllerOf(state, other.cardId) === mine &&
        isUnit(state, other.cardId),
    );
    events.push({
      type: "unitKilled",
      playerId: owner,
      // Black Rose Sanctum's "they control": named only when it differs.
      ...(controllerOf(state, cardId) !== owner ? { controller: controllerOf(state, cardId) } : {}),
      cardId,
      location: permanent.location,
      alone,
      ...(permanent.stunned === true ? { stunned: true } : {}),
      // R323 — a unit carries its Attacker or Defender designation until the
      // combat ends, so one is still wearing it as combat damage kills it.
      ...(permanent.designation !== undefined ? { inCombat: true as const } : {}),
      // Vanguard Helm — whether it carried a buff as it died (R323.4).
      ...(permanent.buffed === true ? { buffed: true as const } : {}),
      // Lady of Clockwork — a gear that was a unit as it died (R323.4).
      ...(state.cards[cardId]?.type === "gear" && isUnit(state, cardId) ? { unitGear: true as const } : {}),
      ...(isUnit(state, cardId) && (diedEarlier[`unitDied:${controllerOf(state, cardId)}`] ?? 0) === 0
        ? { firstThisTurn: true as const }
        : {}),
      // Immortal Phoenix — the spell that dealt the killing damage, while the
      // damage it left is still what the unit carries.
      ...(permanent.spellLethal !== undefined && permanent.spellLethal.damage === permanent.damage
        ? { bySpellOf: permanent.spellLethal.player }
        : {}),
      might: mightOf(state, cardId),
      abilities: abilitiesOf(state, cardId),
      // Karthus, Eternal — R808.1.d.2 adds a death trigger before its card
      // moves to the trash, so the "additional time" abilities counted are
      // the ones on the pre-death board, a Karthus dying in this kill included.
      // Detonation Amplifier adds the ones scoped to where this one stood.
      ...(echoes(controllerOf(state, cardId)) + echoesAt(controllerOf(state, cardId), permanent.location) > 0
        ? { deathknellEchoes: echoes(controllerOf(state, cardId)) + echoesAt(controllerOf(state, cardId), permanent.location) }
        : {}),
    });
  }

  // R124.1 — what was tracked on them is dropped once the events above have
  // noted their last Might and abilities (R323.4).
  return { state: forgetObjects({ ...state, permanents, players, cards }, cardIds.filter((id) => state.permanents[id] !== undefined)), events };
}

/**
 * R428.1.a.2 — a unit with lethal damage marked on it dies in the cleanup,
 * whether the damage came from combat or from a spell.
 */
export function killLethalUnits(
  state: GameState,
  chosen: Record<CardId, CardId> = {},
): KillOutcome {
  return killUnits(state, lethallyDamaged(state), chosen);
}

/**
 * A kill made where nobody can be asked (mid-resolution, R372's deviation):
 * each contested death takes the first replacement offered, which for an
 * optional one (Altar of Blood) is to decline it.
 */
export function killUnitsUnasked(
  state: GameState,
  cardIds: CardId[],
  /** Answers already given (the `kill` effect asks Mordekaiser's first). */
  answered: Record<CardId, CardId> = {},
): KillOutcome {
  const picks: Record<CardId, CardId> = { ...answered };
  let killed = killUnits(state, cardIds, picks);
  for (let guard = 0; killed.choice !== undefined && guard <= cardIds.length; guard += 1) {
    // Unlicensed Armory — a "may pay" set up for this unit is paid, not declined.
    const options = killed.choice.options;
    picks[killed.choice.cardId] = answerOf(options.find((o) => o.unaskedTakes === true) ?? options[0]!);
    killed = killUnits(state, cardIds, picks);
  }
  return killed;
}

/**
 * Mordekaiser, Twice Slain — a death `cardId`'s controller has to be asked
 * about because a replacement on offer names a unit to kill for it: the
 * answers (R372's prompt, "none" first) and which of them are such kills.
 * Undefined when nothing on offer pays that way, which is every other card.
 */
export function paidDeathChoice(
  state: GameState,
  cardId: CardId,
  /** Units other deaths of the same kill already named to pay with (`payersNamed`). */
  named: ReadonlySet<CardId> = new Set(),
): { legal: CardId[]; kills: CardId[] } | undefined {
  if (state.permanents[cardId] === undefined) return undefined;
  const options = replacementChoices(state, cardId, [cardId]).filter((o) => o.paysWith === undefined || !named.has(o.paysWith));
  if (!options.some((o) => o.paysWith !== undefined)) return undefined;
  return {
    legal: options.map(answerOf),
    kills: options.flatMap((o) => (o.paysWith === undefined ? [] : [o.paysWith])),
  };
}

/**
 * Mordekaiser, Twice Slain — the units R372's answers in `chosen` name as what
 * a death's replacement kills to apply. R373.1 applies the replacements of
 * simultaneous deaths one after another, so once one has killed that unit a
 * later one cannot kill it again (R203.3): it is not offered twice. Empty
 * when no answer names a payer, which is every death without a Mordekaiser.
 */
export function payersNamed(state: GameState, chosen: Record<CardId, CardId>): Set<CardId> {
  const named = new Set<CardId>();
  for (const [dying, answer] of Object.entries(chosen)) {
    if (answer === DECLINE) continue;
    if (deathReplacementsFor(state, dying).some((o) => o.paysWith === answer)) named.add(answer);
  }
  return named;
}

/** R428.1.a.2's list — everything currently carrying lethal damage. */
function lethallyDamaged(state: GameState): CardId[] {
  return Object.values(state.permanents)
    .filter(
      (permanent) =>
        permanent.damage > 0 &&
        (permanent.damage >= mightOf(state, permanent.cardId) ||
          anyDamageIsLethal(state, permanent)),
    )
    .map((permanent) => permanent.cardId);
}

/**
 * R372's question, asked before anything is killed: is there a death that more
 * than one replacement could intercede in, which the controller has not yet
 * ordered? Tasks call this so they can suspend and ask — `execute` cannot.
 */
/** The answer that applies no replacement to this death. */
const DECLINE = "none";

/**
 * R372 — the choices for one death. When its only replacement could instead
 * serve another unit dying at the same time (Zhonya's Hourglass with two
 * friendly units going down together), which one it saves is the
 * controller's choice, so "not this one" is offered beside it.
 */
function replacementChoices(state: GameState, cardId: CardId, batch: CardId[]): ApplicableReplacement[] {
  const options = deathReplacementsFor(state, cardId);
  // Altar of Blood — "its controller **may** pay … instead": a replacement
  // that can be turned down is offered beside "none", so it is always asked.
  if (options.some((option) => option.optional === true)) {
    const first = options[0]!;
    // "None" first: a kill that cannot stop to ask takes the first offered
    // (R372's deviation), and for a "may pay" that has to be not paying.
    return [{ sourceId: DECLINE, controller: first.controller, instead: { op: "seq", steps: [] }, tally: "decline" }, ...options];
  }
  if (options.length !== 1) return options;
  const only = options[0]!;
  const shared = batch.some(
    (other) =>
      other !== cardId &&
      state.permanents[other] !== undefined &&
      deathReplacementsFor(state, other).some((o) => o.sourceId === only.sourceId && o.tally === only.tally),
  );
  // R373.2 — one with no limit serves every death it qualifies for (Soraka,
  // Wanderer), so there is no "which one" to ask.
  if (!shared || only.reusable === true) return options;
  return [...options, { sourceId: DECLINE, controller: only.controller, instead: { op: "seq", steps: [] }, tally: "decline" }];
}

export function ambiguousDeath(
  state: GameState,
  chosen: Record<CardId, CardId>,
): { cardId: CardId; options: ApplicableReplacement[] } | undefined {
  const batch = lethallyDamaged(state);
  // A one-use replacement already given to one of these deaths (Zhonya's
  // Hourglass saving one of two units) isn't offered for the next: asking
  // again let the second answer override the first.
  const taken = new Set(Object.values(chosen).filter((id) => id !== DECLINE));
  const named = payersNamed(state, chosen);
  for (const cardId of batch) {
    if (chosen[cardId] !== undefined) continue;
    // Mordekaiser, Twice Slain — named to pay for another death, it dies
    // paying, so nothing is asked about it; and a unit already named is not
    // offered again (`payersNamed`).
    if (named.has(cardId)) continue;
    const options = replacementChoices(state, cardId, batch)
      .filter((o) => o.reusable === true || !taken.has(o.sourceId))
      .filter((o) => o.paysWith === undefined || !named.has(o.paysWith));
    const real = options.filter((o) => o.sourceId !== DECLINE);
    if (real.length === 0) continue;
    if (options.length > 1) return { cardId, options };
  }
  return undefined;
}

/** R466.1.a.1 — the combat cleanup heals every unit. */
export function healAllUnits(state: GameState): GameState {
  const permanents = { ...state.permanents };
  for (const [cardId, permanent] of Object.entries(permanents)) {
    if (permanent.damage > 0) {
      permanents[cardId] = healed(permanent);
    }
  }
  return { ...state, permanents };
}

/** Symbol of the Solari — whether the attacker controls a "tie recalls ALL units". */
function attackerRecallsAll(state: GameState, attacker: PlayerId): boolean {
  return Object.values(state.permanents).some(
    (permanent) =>
      controllerOf(state, permanent.cardId) === attacker &&
      abilitiesOf(state, permanent.cardId).some(
        (ability) => ability.kind === "passive" && ability.modification.op === "tieRecallsAll",
      ),
  );
}

/**
 * R466 — the Resolution Step, run once combat damage has been dealt: deaths,
 * then the combat cleanup's inserted heal and recall, then the combat result
 * and control.
 */
export function resolveCombatAftermath(
  state: GameState,
  battlefieldId: CardId,
  attacker: PlayerId,
  chosen: Record<CardId, CardId> = {},
): Progress {
  // Read before the damage step's deaths: once the defenders are gone there
  // is no one at the battlefield to name, and R466.5 still has to know whose
  // units survived.
  const defender = defenderAt(state, battlefieldId, attacker);
  const events: GameEvent[] = [];
  let current: GameState = state;

  // Units with lethal damage die in the cleanup that follows. Designations are
  // still in place here, so a Shielded defender's Might counts for survival.
  const killed = killLethalUnits(current, chosen);
  current = killed.state;
  events.push(...killed.events);

  // R466.1.a.1 then R466.1.a.2, in that order.
  current = healAllUnits(current);

  const survivingAttackers = unitsAt(current, battlefieldId).filter(
    (unit) => controllerOf(current, unit.cardId) === attacker,
  );
  const survivingDefenders = unitsAt(current, battlefieldId).filter(
    (unit) => controllerOf(current, unit.cardId) !== attacker,
  );

  // R466.1.a.2 — a repelled attack goes home. Recall is not a move (R456).
  const repelled =
    survivingDefenders.length > 0 && survivingAttackers.length > 0;
  if (repelled) {
    const recalled = { ...current.permanents };
    // Symbol of the Solari — "If a combat where you are the attacker ends in a
    // tie, recall ALL units instead": both sides go to their own bases, which
    // leaves nobody here to hold it (R466.5.b).
    const everyone = attackerRecallsAll(current, attacker);
    for (const unit of everyone ? [...survivingAttackers, ...survivingDefenders] : survivingAttackers) {
      const home = controllerOf(current, unit.cardId);
      recalled[unit.cardId] = {
        ...unit,
        location: { kind: "base", player: home },
      };
      events.push({
        type: "unitRecalled",
        playerId: home,
        cardId: unit.cardId,
      });
    }
    current = { ...current, permanents: recalled };
  }

  // R466.3 — the Combat Result, its own step after the Combat Cleanup. A player
  // won if they held a designation and are the only one with units still here
  // (R466.3.a); R466.3.c passes that result down to their units, which is what
  // Nidalee's "I win if I remain after combat" means. R466.3.d makes a repel
  // No Result, so a repelled attacker has neither won nor lost.
  const stillHere = unitsAt(current, battlefieldId);
  const attackersLeft = stillHere.some(
    (unit) => controllerOf(current, unit.cardId) === attacker,
  );
  const defendersLeft = stillHere.some(
    (unit) => controllerOf(current, unit.cardId) === defender,
  );
  const winner: PlayerId | null = repelled
    ? null
    : attackersLeft && !defendersLeft
      ? attacker
      : defendersLeft && !attackersLeft
        ? defender
        : null;
  events.push({
    type: "combatResolved",
    battlefieldId,
    winner,
    loser: winner === null ? null : winner === attacker ? defender : attacker,
  });

  // R466.5 — whoever is left establishes control; it need not be the attacker.
  const remaining = unitsAt(current, battlefieldId);
  const holders = new Set(remaining.map((unit) => controllerOf(current, unit.cardId)));
  const battlefield = current.battlefields[battlefieldId];

  if (battlefield !== undefined) {
    const soleHolder = holders.size === 1 ? [...holders][0] : undefined;

    if (soleHolder !== undefined && battlefield.controller !== soleHolder) {
      current = {
        ...current,
        battlefields: {
          ...current.battlefields,
          [battlefieldId]: {
            ...battlefield,
            controller: soleHolder,
            contestedBy: null,
          },
        },
      };
      events.push({
        type: "battlefieldControlled",
        playerId: soleHolder,
        battlefieldId,
      });
      // Yone, Blademaster (erratad) — "a battlefield that was uncontrolled"
      // includes one won by combat while nobody controlled it.
      const scored = score(current, soleHolder, battlefieldId, "conquer", battlefield.controller === null ? true : undefined);
      current = scored.state;
      events.push(...scored.events);
    } else {
      // R466.5.b — nobody left means the battlefield goes uncontrolled.
      current = {
        ...current,
        battlefields: {
          ...current.battlefields,
          [battlefieldId]: {
            ...battlefield,
            controller: holders.size === 0 ? null : battlefield.controller,
            contestedBy: null,
          },
        },
      };
    }
  }

  // R466.7 — combat ends. R466.7.a removes every designation and R466.7.c
  // expires "this combat" effects, both simultaneously.
  const ended = expireModifiers(clearDesignations(current), "thisCombat");
  if (
    ended.modifiers.length !== current.modifiers.length ||
    ended.damageReplacements.length !== current.damageReplacements.length
  ) {
    events.push({ type: "modifiersExpired", duration: "thisCombat" });
  }
  return { state: ended, events };
}
