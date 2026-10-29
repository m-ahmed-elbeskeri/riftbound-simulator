import type { GameEvent } from "./events.js";
import { abilitiesOf, controllerOf } from "./layers.js";
import type { GameState, PlayerId } from "./state.js";
import { seatOf } from "./state.js";

/**
 * R430 — Channel.
 *
 * "Channeling is the action of taking one or more Runes from the top of a
 * player's Rune Deck and putting them on the board" (R430.1). It happens in
 * two quite different places, which is why it lives here rather than inside
 * the turn: R430.4.a is the Channel Phase's two, and R430.4.b is "Players may
 * also Channel runes when Game Effects direct them to do so" — which is
 * twenty-two cards in the printed pool, and was the single largest gap in the
 * engine's vocabulary.
 *
 * R430.2.a — "By default, runes are channeled readied", and R430.2's example
 * is a spell reading "Channel 1 rune exhausted", so the state a rune enters in
 * belongs to the instruction rather than to the action.
 */
export interface Channelled {
  state: GameState;
  events: GameEvent[];
  /**
   * How many actually arrived. R430.3 — "If there aren't sufficient runes in
   * the Rune Deck, channel as many as possible" — so this can be short of what
   * was asked, and several cards turn on exactly that: "Channel 2 runes
   * exhausted. If you couldn't channel 2 runes this way, draw 1."
   */
  channelled: number;
}

/**
 * Seraphic Wyvern — "If you would channel runes, channel that many runes plus
 * 1 exhausted rune instead." R369's replacement, on the Channel action of the
 * player who controls it: how many extra exhausted runes this channel owes.
 * R370.2 — each replacement applies once to an event, so two Wyverns add two.
 * Read through the layers, so a copy of the Wyvern replaces too (R477.1.b) and
 * an Attached card's Inactive text does not (R718.2).
 */
function extraExhaustedRunes(state: GameState, playerId: PlayerId): number {
  // Every Channel Phase asks this, so the layers are only consulted when a
  // card that prints the replacement is on the board or is being copied.
  const prints = (cardId: string): boolean =>
    (state.cards[cardId]?.abilities ?? []).some(
      (ability) => ability.kind === "passive" && ability.modification.op === "channelExtraExhausted",
    );
  const possible =
    Object.values(state.permanents).some(
      (permanent) => prints(permanent.cardId) || (permanent.linkedCopy !== undefined && prints(permanent.linkedCopy.of)),
    ) ||
    state.modifiers.some((modifier) => modifier.modification.op === "copyOf" && prints(modifier.modification.sourceId));
  if (!possible) return 0;

  let extra = 0;
  for (const permanent of Object.values(state.permanents)) {
    if (controllerOf(state, permanent.cardId) !== playerId) continue;
    for (const ability of abilitiesOf(state, permanent.cardId)) {
      if (ability.kind === "passive" && ability.modification.op === "channelExtraExhausted") extra += 1;
    }
  }
  return extra;
}

export function channelRunes(
  state: GameState,
  playerId: PlayerId,
  count: number,
  exhausted = false,
): Channelled {
  const events: GameEvent[] = [];
  let current = state;
  let channelled = 0;

  // R370.1.c — a replacement is applied before the event it replaces happens,
  // so the board is read as it stands now. "If you would channel runes":
  // being told to channel none is no channel to replace. The instruction's
  // own runes come first, in the state it names; the extra ones follow,
  // exhausted (R430.3: "channel as many as possible", in that order).
  const entering: boolean[] = [];
  for (let i = 0; i < count; i += 1) entering.push(exhausted);
  if (count > 0) {
    const extra = extraExhaustedRunes(state, playerId);
    for (let i = 0; i < extra; i += 1) entering.push(true);
  }

  for (const entersExhausted of entering) {
    const player = seatOf(current, playerId);
    const [runeId, ...rest] = player.runeDeck;
    // R430.3 — as many as possible, then stop. Not an error, and not a Burn
    // Out either: R431 is about the *Main* Deck.
    if (runeId === undefined) break;

    const card = current.cards[runeId];
    if (card?.domain === undefined) break;

    current = {
      ...current,
      players: {
        ...current.players,
        [playerId]: {
          ...player,
          runeDeck: rest,
          runes: [...player.runes, runeId],
        },
      },
      runes: {
        ...current.runes,
        [runeId]: { cardId: runeId, domain: card.domain, exhausted: entersExhausted },
      },
    };
    events.push({ type: "runeChanneled", playerId, cardId: runeId });
    channelled += 1;
  }

  return { state: current, events, channelled };
}
