import type { GameState, PlayerId } from "../engine.js";
import type { Move } from "../moves.js";

/**
 * When a person's seat plays itself: only when passing is all the rules
 * allow. Kept apart from the session code so it can be tested without a
 * server, a bot or a model.
 */
const PASSIVE = new Set(["pass", "focus"]);

/**
 * Passing (priority or focus) is the only thing in the list. `moves` is the
 * whole of `legalMoves` for the seat, which already holds every play, ability,
 * hide and answer that runes on the board could pay for, so nothing a rune
 * tap would unlock is missing from it.
 */
export function onlyPassing(moves: readonly Move[]): boolean {
  return moves.length > 0 && moves.every((m) => PASSIVE.has(m.kind));
}

/** One chain item as a reader sees it: whose, what, and what it chose. */
function describe(state: GameState, item: GameState["chain"][number], viewer: PlayerId, other: string): string {
  const id = item.kind === "spell" ? item.cardId : (item as { sourceId: string }).sourceId;
  const targets = ((item as { targets?: string[] }).targets ?? []).map((t) => state.cards[t]?.name).filter((n): n is string => n !== undefined);
  const whose = item.controller === viewer ? "your" : `${other}'s`;
  return `${whose} ${state.cards[id]?.name ?? id} (${item.kind})${targets.length > 0 ? ` on ${targets.join(", ")}` : ""}`;
}

/**
 * The log line for an automatic pass that lets an opponent's spell or ability
 * through, or null when there is nothing the player would miss (an empty
 * chain, or their own item on top). It names everything on the chain, newest
 * first, so the player still sees what resolved without them, and the
 * Reactions in hand that could not be used.
 *
 * `other` is how the opponent is named in this viewer's log ("Opponent", "Bot").
 */
export function autoPassNote(state: GameState, actor: PlayerId, other: string): string | null {
  const top = state.chain[state.chain.length - 1];
  if (top === undefined || top.controller === actor) return null;
  const chain = [...state.chain].reverse().map((item) => describe(state, item, actor, other)).join("; then ");
  const held = (state.players[actor]?.hand ?? []).filter((id) => state.cards[id]?.keywords.includes("reaction"));
  const names = [...new Set(held.map((id) => state.cards[id]!.name))].join(", ");
  const why = names.length > 0 ? ` You couldn't use ${names} right now (no legal target, or not enough runes).` : "";
  return `On the chain: ${chain}.${why} Passing was your only legal move, so you passed.`;
}
