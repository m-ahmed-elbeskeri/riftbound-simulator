import { seatOf } from "./state.js";
import { channelRunes } from "./channel.js";
import { drawCards } from "./draw.js";
import type { GameEvent } from "./events.js";
import { mightOf } from "./layers.js";
import { banishedInsteadOfTrash, intoTrash } from "./trash.js";
import type { ActivatedAbility } from "./abilities.js";
import type { TriggeredAbility } from "./triggers.js";
import type {
  CardId,
  GameState,
  Location,
  PlayerId,
  PlaySource,
  ShownOff,
} from "./state.js";

/**
 * R327–331. The Chain is a single LIFO zone that exists only while something is
 * on it. Its existence is what makes the turn a Closed State (R331.1), which is
 * why cards need [Reaction] to be played while it is up.
 *
 * Index 0 is the oldest item; the last entry is the newest and resolves first
 * (R340.1).
 */
export type ChainItem =
  | {
      kind: "spell";
      cardId: CardId;
      controller: PlayerId;
      /** Chosen when the item was played (R355), read again on resolution. */
      targets: CardId[];
      /** R356.2.b — whether the optional additional cost was paid for this play. */
      paidAdditionalCost?: true;
      /** Heedless Resurrection — what the play's chosen costs named (the unit it killed). */
      paidWith?: CardId[];
      /**
       * R820.3 — how many *additional* times this item's instructions run,
       * one per [Repeat] cost paid. R820.3.a: however many times it executes,
       * the spell was Played once, so this is a property of the chain item and
       * never of the play.
       */
      repeats?: number;
      /** Chronobreak — the Power its "pay any amount" additional cost paid (`payX`). */
      paidX?: number;
      /**
       * Which arm of a "Choose one —" each execution took. One entry per
       * execution, because R820.2.a lets a repeat "choose the same mode or a
       * different one". Absent on a card with no modes.
       */
      modes?: number[];
      /**
       * R829.1.b.1 — [Flow]'s delayed replacement: "if the spell would leave
       * the chain after becoming a finalized chain item, and leaving the chain
       * wasn't instructed by its own execution, banish it instead". Recorded
       * on the item rather than derived from the card, because it belongs to
       * *this* play: the same spell played from hand does no such thing.
       */
      banishOnLeave?: true;
      /**
       * Fizz, Trickster — "Recycle that spell after you play it." The same
       * shape as `banishOnLeave` and for the same reason: it belongs to *this*
       * play, so the item is what carries it.
       */
      recycleOnLeave?: true;
      /** Which zone the spell was played from — Back Off asks (R811.1.b). */
      playedFrom?: PlaySource;
      /** The Energy paid for it: Forgotten Library reads it as the spell completes. */
      spentEnergy?: number;
      /**
       * R811.1.d.2 (2026-10-09) — the battlefield this spell was played from,
       * when it was played from facedown: its targets are chosen there, and
       * R359.3.e.2.a holds them there as it resolves. R811.1.d.5: a unit it
       * plays must go there.
       */
      hiddenAt?: CardId;
      /**
       * The targets, by index, that R811.1.d.2's exception let reach beyond
       * `hiddenAt` ("unless it explicitly restricts targeting in such a way
       * that makes this impossible"). The rest were chosen there and must
       * still be there on resolution. Absent when there are none.
       */
      hiddenFree?: number[];
      /**
       * R832.1.c (2026-10-09) — what this play showed off, noted as it was
       * shown (R832.1.d.1). It belongs to this play, so the item carries it.
       */
      shownOff?: ShownOff;
    }
  | {
      kind: "trigger";
      sourceId: CardId;
      /**
       * The ability itself, not an index into its source's rules text. Abilities
       * are data, so carrying one costs nothing — and R808.1.d.3's "note the
       * details before the card moves" then comes for free: a trigger whose
       * source has died, or whose copied rules text has since gone, still holds
       * exactly the ability that triggered.
       */
      ability: TriggeredAbility;
      controller: PlayerId;
      targets: CardId[];
      /** R383.3.a — set once the controller has answered the "you may". */
      optionalResolved?: boolean;
      /** Which arm of a "Choose one —" was taken, chosen before its targets. */
      mode?: number;
      /** R383.3.b.1 — set once the ability's base cost has been paid. */
      costsPaid?: true;
      /**
       * R383.3.b / R357.2 — what the controller named for each of the
       * ability's choosing costs ("discard 1", "kill a unit you control
       * here"), one entry per `chosen` cost in printed order. Filled in as
       * `chooseCost` is answered, or by the engine where the pool leaves no
       * choice; the cost is paid once every entry is here.
       */
      costChoices?: CardId[][];
      /**
       * R323.4 — where the source stood when this triggered, kept only when the
       * source is no longer on the board to be asked. A live source is looked up
       * directly instead, so effects get one uniform answer for "here".
       */
      sourceLocation?: Location;
      /**
       * Where the *inciting event* happened. Deceiver's "when you conquer or
       * hold … play a Reflection token **there**" needs the battlefield the
       * event named, and its source is a Legend — R107.4.b makes the Legend
       * Zone no location at all, so `sourceLocation` cannot answer it.
       */
      eventLocation?: Location;
      /**
       * Both ends of the move that incited this — Akali, Deadly Weapon's "a
       * unit at a battlefield I moved **to or from**". The origin is not
       * recoverable once the move has happened, so it is noted here the way
       * R323.4's death attributes are.
       */
      moveEndpoints?: Location[];
      /**
       * The card(s) the inciting event was about: the unit that was played,
       * moved, died. Star Spring's "move *another* unit here" means another
       * than the one just played, and only the event can say which that was.
       */
      eventSubjects?: CardId[];
      /** R323.4 — Might as it stood at death, which printed Might won't give. */
      sourceMight?: number;
      /** Whether it died with no other friendly unit beside it (Lonely Poro). */
      sourceAlone?: boolean;
      /**
       * R832.1.d (2026-10-09) — what the source showed off as it was played,
       * copied off its permanent as this triggered: "When you play me, if you
       * showed off, …" still knows once the unit has left the board.
       */
      shownOff?: ShownOff;
      /**
       * R811.1.d.3 (2026-10-09) — set on the play effect of a permanent played
       * from facedown ("When you play me"): the battlefield it was played to,
       * where its targets are chosen. R811.1.d.3.a reads that off the source,
       * so once the source has left the board the choices it held there have
       * no legal answer, and mistarget on resolution. R811.1.d.5: a unit it
       * plays goes there.
       */
      hiddenAt?: CardId;
      /** As a spell's: the targets R811.1.d.3's exception let reach elsewhere. */
      hiddenFree?: number[];
    }
  | {
      /**
       * R377.3 — "Activated Abilities use the chain", with no card to represent
       * them (R377.3.a.1). R145.2.a.1 / R151.2.a.1: once activated it "behaves
       * like a spell without an associated card". An Add never gets here: it
       * resolves as it is finalized (R337.2, R401.2, `addAbility` in actions.ts).
       */
      kind: "ability";
      sourceId: CardId;
      /**
       * The ability itself, as a trigger's item carries its own: R355.9.c makes
       * it a separate object from its source, so it still knows what it does
       * once the source has gone or lost the text (R407.5).
       */
      ability: ActivatedAbility;
      controller: PlayerId;
      /** Chosen as it was activated (R403.2), judged again on resolution. */
      targets: CardId[];
      /** Which arm of a "Choose one —" was taken (R403.2). */
      mode?: number;
    };

/**
 * Why a spell is leaving the chain. R829.1.b.1 asks: it replaces a departure
 * only when "leaving the chain wasn't instructed by its own execution", so the
 * reason has to travel to wherever the decision is made.
 */
export type ChainExit = "resolved" | "countered" | "itsOwnExecution";

/**
 * R359.3.d — a spell that leaves the chain goes to its owner's trash. The one
 * place that happens, so that a replacement has one place to intercede: today
 * only [Flow]'s R829.1.b.1, recorded on the item as it was played.
 *
 * A triggered ability has no card to move, so this is spells only; its source
 * stays wherever it is.
 */
/**
 * Virtuoso — "you may banish it. Then, if there are four spells banished with
 * me, put each in its trash, channel 4 runes, and draw 1." R420.4.a: the trigger
 * comes after the spell has resolved, so "it" is in its owner's trash by now, or
 * already banished if Endless Riches sent it there instead.
 */
export function banishSpellWith(
  state: GameState,
  cardId: CardId,
  sourceId: CardId,
  controller: PlayerId,
): { state: GameState; events: GameEvent[] } {
  const owner = state.spellOwners?.[cardId] ?? controller;
  const player = seatOf(state, owner);
  const inTrash = player.trash.includes(cardId);
  if (!inTrash && !player.banished.includes(cardId)) return { state, events: [] };
  const pile = [...(state.banishedWith?.[sourceId] ?? []), cardId];
  let next: GameState = {
    ...state,
    players: {
      ...state.players,
      [owner]: inTrash
        ? { ...player, trash: player.trash.filter((id) => id !== cardId), banished: [...player.banished, cardId] }
        : player,
    },
    banishedWith: { ...(state.banishedWith ?? {}), [sourceId]: pile },
  };
  const events: GameEvent[] = inTrash ? [{ type: "banished", playerId: owner, cardId }] : [];
  if (pile.length < 4) return { state: next, events };
  for (const each of pile) {
    const holder = Object.values(next.players).find((p) => p !== undefined && p.banished.includes(each));
    if (holder === undefined) continue;
    next = {
      ...next,
      players: {
        ...next.players,
        // Endless Riches — bound for the trash from Banishment, so it is banished instead (`intoTrash`).
        // It never leaves Banishment, so no new `banished` event: nothing was banished that was not already.
        [holder.id]: { ...holder, ...intoTrash(next, { ...holder, banished: holder.banished.filter((id) => id !== each) }, [each]) },
      },
    };
  }
  next = { ...next, banishedWith: { ...(next.banishedWith ?? {}), [sourceId]: [] } };
  const channelled = channelRunes(next, controller, 4);
  const drawn = drawCards(channelled.state, controller, 1);
  return { state: drawn.state, events: [...events, ...channelled.events, ...drawn.events] };
}

export function leaveChain(
  state: GameState,
  item: ChainItem,
  reason: ChainExit,
): { state: GameState; events: GameEvent[] } {
  if (item.kind !== "spell") return { state, events: [] };

  // Blind Fury — a spell taken from another player's deck is still theirs.
  const owner = state.spellOwners?.[item.cardId] ?? item.controller;
  const player = seatOf(state, owner);

  // R829.1.b.1 — "if the spell would leave the chain after becoming a
  // finalized chain item, and leaving the chain wasn't instructed by its own
  // execution, banish it instead."
  // R416.1 — to the bottom of the Main Deck instead of the trash.
  if (item.recycleOnLeave === true && reason !== "itsOwnExecution") {
    return {
      state: {
        ...state,
        players: {
          ...state.players,
          [owner]: { ...player, mainDeck: [...player.mainDeck, item.cardId] },
        },
      },
      events: [
        { type: "cardRecycled", playerId: owner, cardId: item.cardId },
      ],
    };
  }

  if (item.banishOnLeave === true && reason !== "itsOwnExecution") {
    return {
      state: {
        ...state,
        players: {
          ...state.players,
          [owner]: { ...player, banished: [...player.banished, item.cardId] },
        },
      },
      events: [
        {
          type: "eventReplaced",
          playerId: owner,
          cardId: item.cardId,
          subject: item.cardId,
          replaced: "leavesChain",
        },
        { type: "banished", playerId: owner, cardId: item.cardId },
      ],
    };
  }

  return {
    state: {
      ...state,
      players: {
        ...state.players,
        [owner]: { ...player, ...intoTrash(state, player, [item.cardId]) },
      },
    },
    // Endless Riches — banished instead: a banish (Master of Shadows).
    events: banishedInsteadOfTrash(state, owner, [item.cardId]),
  };
}

/** What a chain item is identified by on the board — its card either way. */
export function chainItemCardId(item: ChainItem): CardId {
  return item.kind === "spell" ? item.cardId : item.sourceId;
}

/**
 * What "here" resolves to for a chain item: where its source is, or where it
 * stood when it triggered if it has since died (R323.4). Answering both cases
 * the same way means an effect never has to ask whether its source survived.
 */
export function sourceLocationOf(
  state: GameState,
  item: ChainItem,
): Location | undefined {
  const live = state.permanents[chainItemCardId(item)]?.location;
  if (live !== undefined) return live;
  // A battlefield's own abilities happen at the battlefield.
  if (state.battlefields[chainItemCardId(item)] !== undefined) {
    return { kind: "battlefield", id: chainItemCardId(item) };
  }
  return item.kind === "trigger" ? item.sourceLocation : undefined;
}

/**
 * A chain item's source's Might: current if it is still on the board, else the
 * value noted when it died (R323.4). R711 would give printed Might for a card
 * sitting in the trash, which is a different question from what this one was
 * when its own death trigger fired.
 */
export function sourceMightOf(
  state: GameState,
  item: ChainItem,
): number | undefined {
  const cardId = chainItemCardId(item);
  if (state.permanents[cardId] !== undefined) return mightOf(state, cardId);
  return item.kind === "trigger" ? item.sourceMight : undefined;
}

export function chainExists(state: GameState): boolean {
  return state.chain.length > 0;
}

/** R331 — Closed while a chain exists, Open otherwise. */
export function isClosedState(state: GameState): boolean {
  return chainExists(state);
}

export function newestItem(state: GameState): ChainItem | undefined {
  return state.chain[state.chain.length - 1];
}

