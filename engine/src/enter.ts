import type { GameEvent } from "./events.js";
import type { Ability } from "./abilities.js";
import { entersExhausted, entersReady, entersUnableToMove, entryReplacementsOf } from "./replacements.js";
import { handGrantsFrom } from "./layers.js";
import { closedToOutsiders } from "./showdown.js";
import { playedBy } from "./state.js";
import type {
  CardId,
  GameState,
  Location,
  PermanentState,
  PlayerId,
  PlaySource,
  ShownOff,
} from "./state.js";
import { baronPitCard } from "./tokens.js";

/**
 * R359.2 — a permanent "leaves the Chain and becomes a Game Object": it enters
 * the board, at the location that was chosen, in the state its type enters in.
 *
 * One place for it because two paths arrive here. A card a player plays
 * (R354) and a card an effect plays as it resolves (R419.3) differ in how the
 * card was chosen and paid for; R419.3.b is explicit that everything after
 * that is "all steps of Play as normal". Keeping the entry itself shared is
 * what stops The Harrowing's unit from entering differently from the same
 * unit played from hand — ready when it should be exhausted, or at the chosen
 * battlefield when Baron Nashor's replacement says otherwise.
 */
export interface Entered {
  state: GameState;
  events: GameEvent[];
  /** Where it actually went, after R369's replacements and R462.2.a. */
  location: Location;
}

export function enterBoard(
  state: GameState,
  playerId: PlayerId,
  cardId: CardId,
  destination: Location,
  options: {
    playedFrom: PlaySource;
    /** R356.2.b — whether this play's optional additional cost was paid. */
    paidAdditionalCost?: boolean;
    /** R832.1.c (2026-10-09) — what this play showed off, if it showed anything. */
    shownOff?: ShownOff;
  },
): Entered {
  const card = state.cards[cardId];
  const isGear = card?.type === "gear";
  let current = state;
  const events: GameEvent[] = [];
  let location = destination;
  // R355.2 — where the unit was played, which is what "units you play to
  // battlefields you control" reads (Riven, the Exile). Baron Nashor's
  // replacement changes where he enters, not where he was played: he enters
  // ready at the Pit either way (Radiance FAQ, 2026-10-26, item 7).
  let playedTo = destination;

  // Baron Nashor — R369's own example: "The last sentence of his ability is a
  // replacement effect that replaces the event of him entering at his original
  // play location with him entering at the Baron Pit if it was created." If a
  // Baron Pit is already on the board nothing is created, and he enters where
  // he was played like anything else.
  const pit = !isGear &&
    entryReplacementsOf(current, cardId).some(
      (replacement) => replacement.enterAt === "baronPit",
    );
  if (pit && !baronPitOnBoard(current)) {
    const pitId = `baron-pit-${current.tokensCreated}`;
    current = {
      ...current,
      tokensCreated: current.tokensCreated + 1,
      cards: { ...current.cards, [pitId]: baronPitCard(pitId) },
      battlefields: {
        ...current.battlefields,
        // R183 — a token's owner is whoever controlled the effect that made
        // it. R190's control starts with nobody, as any battlefield's does.
        [pitId]: {
          cardId: pitId,
          controller: null,
          contestedBy: null,
          owner: playerId,
        },
      },
      battlefieldOrder: [...current.battlefieldOrder, pitId],
    };
    events.push({ type: "battlefieldCreated", playerId, battlefieldId: pitId });
    location = { kind: "battlefield", id: pitId };
  }

  // R462.2.a — "If an effect would require a Unit be played to a Battlefield
  // with a Staged Combat or a Combat in Progress, where the controller of the
  // played unit is not a participant, instead the Unit is played to its
  // controller's Base." A player choosing one is refused before this; an
  // effect's play is redirected here.
  if (
    location.kind === "battlefield" &&
    closedToOutsiders(current, location.id, playerId)
  ) {
    location = { kind: "base", player: playerId };
    playedTo = location;
  }

  const permanent: PermanentState = {
    cardId,
    controller: playerId,
    // R359.2.c — a unit enters exhausted; R359.2.d — gear enters ready. R369.3
    // is the family of replacements that alter *how* a unit enters, and
    // [Accelerate] is one of them rather than a case spelled out here.
    exhausted: isGear
      ? entersExhausted(current, cardId)
      : !entersReady(current, playerId, cardId, {
          ...(options.paidAdditionalCost !== undefined
            ? { paidAdditionalCost: options.paidAdditionalCost }
            : {}),
          entryLocation: playedTo,
          playedFrom: options.playedFrom,
          ...(options.shownOff !== undefined ? { shownOff: options.shownOff } : {}),
        }),
    location,
    damage: 0,
    // R832.1.d.1 (2026-10-09) — noted as it was shown, for the unit's own
    // "if you showed off" text to read once it is on the board.
    ...(options.shownOff !== undefined ? { shownOff: options.shownOff } : {}),
    // R205 — a later "if you paid the additional cost" checks whether the
    // game action happened, so it is recorded rather than re-derived.
    ...(options.paidAdditionalCost === true
      ? { paidAdditionalCost: true as const }
      : {}),
    playedFrom: options.playedFrom,
  };

  // Entrenched Boar — "You may have me enter ready. If you do, I can't move
  // this turn." R370.1.b: the same replacement that readies it, so it is on
  // the unit as it arrives, with nothing in between for anyone to act in.
  // Ended with the turn like any "this turn" restriction (R317.2.c).
  if (
    !isGear &&
    entersUnableToMove(current, playerId, cardId, {
      ...(options.paidAdditionalCost !== undefined ? { paidAdditionalCost: options.paidAdditionalCost } : {}),
      entryLocation: playedTo,
      ...(options.shownOff !== undefined ? { shownOff: options.shownOff } : {}),
    })
  ) {
    current = {
      ...current,
      modifiers: [
        ...current.modifiers,
        {
          id: `noMove-${current.modifiers.length}-${cardId}`,
          targetId: cardId,
          modification: { layer: "ability", op: "restrict", restriction: { what: "move" } },
          duration: "thisTurn",
        },
      ],
    };
  }

  const carried = isGear && options.playedFrom === "hand" ? handGrantsFrom(state, playerId, cardId) : [];
  if (carried.includes("quickDraw") && !(card?.keywords ?? []).includes("quickDraw")) {
    current = {
      ...current,
      modifiers: [
        ...current.modifiers,
        {
          id: `handGrant-${current.modifiers.length}-${cardId}`,
          targetId: cardId,
          modification: { layer: "ability", op: "grantKeyword", keyword: "quickDraw" },
          duration: "thisTurn",
        },
      ],
    };
  }

  // Nami, Headstrong — "the next time you play a unit this turn, ready it
  // and [Buff] it." Applied as the unit arrives (mechanic-survey.md).
  const bonus = isGear
    ? undefined
    : current.modifiers.find((m) => m.targetId === playerId && m.modification.op === "nextUnitPlayedBonus");
  if (bonus !== undefined) {
    permanent.exhausted = false;
    current = { ...current, modifiers: current.modifiers.filter((m) => m.id !== bonus.id) };
    // Sun Disc — "enters ready", and nothing more.
    if (!(bonus.modification.op === "nextUnitPlayedBonus" && bonus.modification.readyOnly === true)) {
      permanent.buffed = true;
      events.push({ type: "buffed", playerId, cardId });
    }
  }

  // Confront — "Units you play this turn enter ready." A player modifier for
  // the turn, applied as each unit arrives (R369.3's entering replacement).
  if (
    !isGear &&
    current.modifiers.some((m) => m.targetId === playerId && m.modification.op === "unitsEnterReady")
  ) {
    permanent.exhausted = false;
  }

  // Boy Who Shattered Time, Last Caress — "the next unit you play this
  // turn": what its player was holding for it is this unit's now.
  if (!isGear) current = takeNextUnitRiders(current, playerId, cardId);

  current = {
    ...current,
    permanents: { ...current.permanents, [cardId]: permanent },
    // R149.2 — gear goes to a base, and only a *unit* applies Contested.
    battlefields: isGear ? current.battlefields : contested(current, location, playerId),
    // R812.1.c — Finalized by this player on this turn.
    playedThisTurn: {
      ...current.playedThisTurn,
      [playerId]: [...playedBy(current, playerId), cardId],
    },
  };

  events.push({
    type: "unitPlayed",
    playerId,
    cardId,
    location,
    from: options.playedFrom,
  });
  return { state: current, events, location };
}

/**
 * "The next unit you play this turn" (Boy Who Shattered Time, Last Caress):
 * the player's `nextUnitPlayed` riders are spent on `unitId`, the unit now
 * being played (a card, or a unit token, R185.2.a), and each ability they
 * grant becomes the unit's for the turn: the ruling on Ekko reads "at end of
 * turn" as "at the end of this turn", and R124.1 drops a granted ability
 * with the object if it leaves the board. A waiting "the next unit you play
 * costs less" (`pendingDiscounts` typed `unit`) is spent by the same unit,
 * so a unit played without paying (a token, an effect's free play) uses it
 * up rather than leaving it for a later one.
 */
export function takeNextUnitRiders(given: GameState, playerId: PlayerId, unitId: CardId): GameState {
  const state = takeNextUnitKeywords(given, playerId, unitId);
  const riders = state.modifiers.filter((m) => m.targetId === playerId && m.modification.op === "nextUnitPlayed");
  const spent = (entry: GameState["pendingDiscounts"][number]): boolean => entry.player === playerId && entry.cardType === "unit";
  if (riders.length === 0 && !state.pendingDiscounts.some(spent)) return state;
  const grants: Ability[] = riders.flatMap((m) => (m.modification.op === "nextUnitPlayed" ? (m.modification.grants ?? []) : []));
  return {
    ...state,
    pendingDiscounts: state.pendingDiscounts.filter((entry) => !spent(entry)),
    modifiers: [
      ...state.modifiers.filter((m) => !riders.includes(m)),
      ...grants.map((ability, n) => ({
        id: `nextUnit-${state.modifiers.length}-${n}-${unitId}`,
        targetId: unitId,
        modification: { layer: "ability" as const, op: "grantAbility" as const, ability },
        duration: "thisTurn" as const,
      })),
    ],
  };
}

/**
 * Firelights' Hideout — "the next unit you play this turn has [Accelerate]":
 * the player's waiting `nextUnitKeyword` grants are spent on `unitId`, which
 * keeps the keyword (R801.3.a.3: for as long as it stays on the board).
 * Whether it entered ready was asked before this, while the grant still
 * stood (`entersReady`, `createToken`).
 */
function takeNextUnitKeywords(state: GameState, playerId: PlayerId, unitId: CardId): GameState {
  const waiting = state.modifiers.filter((m) => m.targetId === playerId && m.modification.op === "nextUnitKeyword");
  if (waiting.length === 0) return state;
  return {
    ...state,
    modifiers: [
      ...state.modifiers.filter((m) => !waiting.includes(m)),
      ...waiting.flatMap((m, n) =>
        m.modification.op === "nextUnitKeyword"
          ? [
              {
                id: `nextUnitKeyword-${state.modifiers.length}-${n}-${unitId}`,
                targetId: unitId,
                modification: { layer: "ability" as const, op: "grantKeyword" as const, keyword: m.modification.keyword },
                duration: "permanent" as const,
              },
            ]
          : [],
      ),
    ],
  };
}

/** R187.9 — the Baron Pit is one battlefield, whoever's Baron made it. */
export function baronPitOnBoard(state: GameState): boolean {
  return state.battlefieldOrder.some(
    (id) => state.cards[id]?.name === "Baron Pit",
  );
}

/**
 * R190.3.a — arriving at a battlefield you don't already control applies
 * Contested, which R323.8 then turns into a showdown.
 */
function contested(
  state: GameState,
  destination: Location,
  mover: PlayerId,
): GameState["battlefields"] {
  if (destination.kind !== "battlefield") return state.battlefields;
  const battlefield = state.battlefields[destination.id];
  // R190.3.a.1 — "…if that battlefield is not already Contested and that
  // Unit's controller does not already control that battlefield."
  if (battlefield === undefined || battlefield.controller === mover || battlefield.contestedBy !== null) {
    return state.battlefields;
  }
  return {
    ...state.battlefields,
    [destination.id]: { ...battlefield, contestedBy: mover },
  };
}
