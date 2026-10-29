import { instantiate } from "./deck.js";
import type { DeckSpec } from "./deck.js";
import { modeFor, SEATS } from "./engine.js";
import type { CardInstance, GameSetup } from "./engine.js";
import { mix, rng, shuffle } from "./rng.js";

/**
 * A seeded Duel between two specs. Mirrors the engine's `matchup`, but takes
 * arbitrary decks rather than indices into its five, and shuffles with the
 * sim's RNG. The engine itself has no randomness, so seed + decks + actions is
 * the whole game — which is what makes every logged game replayable.
 */
export function duelSetup(a: DeckSpec, b: DeckSpec, seed: number, picks: [string | undefined, string | undefined] = [undefined, undefined]): GameSetup {
  const mode = modeFor(2);
  const turnOrder = SEATS.slice(0, 2);
  const cards: CardInstance[] = [];
  const seats: GameSetup["seats"] = {};
  [a, b].forEach((spec, at) => {
    const id = turnOrder[at]!;
    const seated = instantiate(spec, id);
    cards.push(...seated.cards);
    const presents = at > 0 || mode.firstPlayerPresentsBattlefield;
    // R485.5 — in a Duel each player's battlefield is picked at random, which
    // the seed stands in for. `picks` (battlefield card ids) overrides that for
    // games played the tournament way, where each player chooses theirs.
    const bringing = seated.deck.battlefields;
    const pick = picks[at];
    const chosen = pick === undefined ? -1 : spec.battlefields.indexOf(pick);
    const presented = bringing[chosen >= 0 ? chosen : mix(seed, at, 3) % bringing.length]!;
    seats[id] = {
      deck: {
        ...seated.deck,
        mainDeck: shuffle(seated.deck.mainDeck, rng(mix(seed, at, 1))),
        runeDeck: shuffle(seated.deck.runeDeck, rng(mix(seed, at, 2))),
      },
      ...(presents ? { battlefield: presented } : {}),
    };
  });
  return { cards, turnOrder: [...turnOrder], seats, mode: mode.id };
}
