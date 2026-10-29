import type { ShowOffAbility, ShowOffMatch } from "./abilities.js";
import { characteristicsOf, controllerOf, isUnit } from "./layers.js";
import type { CardId, GameState, PlayerId, ShownOff } from "./state.js";
import { legendsIn, seatOf } from "./state.js";

/**
 * R832 (2026-10-09) — Show Off. "As you play [me/this], you may reveal
 * [Object] from your hand and/or pick [Object] from among friendly game
 * objects on the board" (R832.1.c).
 *
 * R832.1.c.2 puts the decision "during the process of finalizing" the card,
 * with R355.1's other "as you play me" choices, and this engine carries every
 * one of those in the play action itself (targets, modes, which costs to pay).
 * So Show Off is a field of the action: `showOff` names the card revealed or
 * the object picked, and leaving it out is choosing not to. `legalActions`
 * offers each answer, and `playUnitFromHand` / `playSpell` hold the action to
 * `showOffChoices`.
 *
 * One [Show Off] a card and one object shown: every card in the pool asks for
 * a single object. R832.1.b.1's sets ("five units with different names") and
 * R832.2's second instance granted by another source are not built
 * (mechanic-survey.md).
 */

/** The [Show Off] a card prints (R832.3: having it is a characteristic of the card). */
export function showOffOf(state: GameState, cardId: CardId): ShowOffAbility | undefined {
  for (const ability of state.cards[cardId]?.abilities ?? []) {
    if (ability.kind === "showOff") return ability;
  }
  return undefined;
}

/**
 * Whether one object answers the requirement. Read through the layers, which
 * for a card in a hand is its printed values (R711) and for an object on the
 * board is what it is now: a unit made a Mech by its Equipment is "a Mech".
 */
function answers(state: GameState, cardId: CardId, match: ShowOffMatch): boolean {
  const card = state.cards[cardId];
  if (card === undefined) return false;
  const now = characteristicsOf(state, cardId);
  if (match.type !== undefined && now.type !== match.type) {
    // A gear that is also a unit on the board is "a unit" (`isUnit`).
    if (!(match.type === "unit" && state.permanents[cardId] !== undefined && isUnit(state, cardId))) return false;
  }
  if (match.tag !== undefined && !now.tags.includes(match.tag)) return false;
  if (match.keyword !== undefined && !now.keywords.includes(match.keyword)) return false;
  if (match.minEnergy !== undefined && now.cost.energy < match.minEnergy) return false;
  // R185 — "Tokens are not cards".
  if (match.card === true && card.isToken === true) return false;
  return true;
}

/**
 * Everything `playerId` could show off as they play `cardId`: nothing, if the
 * card has no [Show Off].
 *
 * - A card in their hand. The card being played is not there to be shown:
 *   R354 moves it to the chain before any choice is made.
 * - A friendly object on the board (R107): a unit or gear they control, or
 *   their Legend. A unit cannot pick itself, being nowhere on the board yet.
 *   A facedown card is not offered at all: its front side "cannot be
 *   referenced" (R129.4, R811.5.a; radiance-rules-update.md, Gutter
 *   Guardian), and it stands in no zone this looks at.
 *
 * Runes and a controlled battlefield are friendly objects on the board too.
 * They could only ever answer a bare "[Show Off] a card", where the Legend
 * already does, and they show the same thing it does (no Might, no cost), so
 * they are not offered as further answers.
 */
export function showOffChoices(state: GameState, playerId: PlayerId, cardId: CardId): CardId[] {
  const ability = showOffOf(state, cardId);
  if (ability === undefined) return [];
  const seat = seatOf(state, playerId);
  const inHand = seat.hand.filter((id) => id !== cardId && answers(state, id, ability.match));
  const onBoard = Object.values(state.permanents)
    .filter((permanent) => permanent.cardId !== cardId && controllerOf(state, permanent.cardId) === playerId)
    .map((permanent) => permanent.cardId)
    .filter((id) => answers(state, id, ability.match));
  // Every legend in their Legend Zone, one Neeko added included (R107.4.d.1).
  const legend = legendsIn(seat).filter((id) => id !== cardId && answers(state, id, ability.match));
  return [...inHand, ...onBoard, ...legend];
}

/**
 * R832.1.d.1 — "The information referenced in this way is checked when the
 * card/s in question are shown off during finalization. Any later changes to
 * the shown off objects will not be considered." What is kept is therefore a
 * copy of the numbers and not the object: Primordial Roar deals the Might its
 * unit had as it was shown, whether that unit has since been weakened,
 * returned to hand or discarded (radiance-rules-update.md).
 */
export function snapshotShownOff(state: GameState, playerId: PlayerId, shownId: CardId): ShownOff {
  const now = characteristicsOf(state, shownId);
  const from = seatOf(state, playerId).hand.includes(shownId) ? "hand" : "board";
  const unit = now.type === "unit" || (state.permanents[shownId] !== undefined && isUnit(state, shownId));
  return {
    cardId: shownId,
    from,
    name: now.name,
    type: now.type,
    ...(unit ? { might: now.might } : {}),
    energy: now.cost.energy,
    power: now.cost.anyPower + Object.values(now.cost.power).reduce((sum: number, pips) => sum + (pips ?? 0), 0),
    tags: [...now.tags],
    keywords: [...now.keywords],
  };
}
