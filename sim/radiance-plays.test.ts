import { describe, expect, it } from "vitest";
import { execute } from "../engine/src/abilities.js";
import {
  activated,
  banishTopToPlay,
  entersReady,
  playThisFromTrashFor,
  ready,
  showedOff,
  showOff,
} from "../engine/src/builders.js";
import { cost, makeState, pool, runeCard, unit } from "../engine/tests/fixtures.js";
import type { CardInstance, GameState } from "./engine.js";
import { legalMoves, whoActs } from "./moves.js";
import type { Move } from "./moves.js";

/**
 * The Radiance play-time choices through the move list a player or a bot
 * sees: [Show Off] (R832, 2026-10-09) is a choice carried by the play itself,
 * so each answer is its own move and the label has to say which; and a card
 * played out of banishment (Runeblade Anvil) or out of the trash (Forbidden
 * Technique) has to read differently from a copy in hand.
 */

const labels = (state: GameState): string[] => legalMoves(state, whoActs(state)).map((m) => m.label);

/** Plays moves until the game stops asking, taking the first each time. */
function settle(start: GameState): GameState {
  let state = start;
  for (let guard = 0; guard < 40; guard += 1) {
    if (state.pending === null && state.chain.length === 0 && state.showdown === null) break;
    const move: Move | undefined = legalMoves(state, whoActs(state))[0];
    if (move === undefined) break;
    state = move.next;
  }
  return state;
}

describe("[Show Off] in the move list", () => {
  // "[Show Off] a Mech. I enter ready if you showed off."
  const construct = (id: string): CardInstance =>
    unit(id, { name: "Construct", might: 4, tags: ["Mech"], cost: cost({ energy: 2 }), abilities: [showOff({ tag: "Mech" }), entersReady(showedOff)] });
  const runes = ["r1", "r2"];
  const board = (hand: string[], withPool: boolean): GameState => {
    const base = makeState({
      p1: { hand, runes: withPool ? [] : runes, runePool: withPool ? pool({ energy: 2 }) : pool() },
      cards: [
        construct("p1-construct-1"),
        construct("p1-construct-2"),
        unit("spare", { name: "Spare Mech", tags: ["Mech"] }),
        unit("walker", { name: "Walker", tags: ["Mech"] }),
        ...runes.map((id) => runeCard(id, "fury")),
      ],
      permanents: [{ cardId: "walker" }],
    });
    return withPool
      ? base
      : { ...base, runes: Object.fromEntries(runes.map((id) => [id, { cardId: id, domain: "fury" as const, exhausted: false }])) };
  };

  it("offers the play without showing off and once for each thing it could show, and says which", () => {
    const plays = labels(board(["p1-construct-1", "spare"], true)).filter((label) => label.startsWith("play Construct"));
    expect(plays).toEqual([
      "play Construct at base",
      "play Construct at base showing off Spare Mech (revealed from hand)",
      "play Construct at base showing off Walker",
    ]);
  });

  it("keeps the choice on a play paid for from the runes", () => {
    const plays = labels(board(["p1-construct-1", "spare"], false)).filter((label) => label.startsWith("play Construct"));
    expect(plays).toEqual([
      "play Construct at base {tap 2}",
      "play Construct at base showing off Spare Mech (revealed from hand) {tap 2}",
      "play Construct at base showing off Walker {tap 2}",
    ]);
  });

  it("the move shows off: the unit enters ready", () => {
    const state = board(["p1-construct-1", "spare"], true);
    const move = legalMoves(state, "p1").find((m) => m.label.endsWith("showing off Walker"));
    expect(move?.next.permanents["p1-construct-1"]?.exhausted).toBe(false);
    const plain = legalMoves(state, "p1").find((m) => m.label === "play Construct at base");
    expect(plain?.next.permanents["p1-construct-1"]?.exhausted).toBe(true);
  });

  // Card ids are stamped with seat and copy number ("p1-construct-2"), which
  // is what lets two copies be told to be the same card.
  it("two copies in hand, each able to reveal the other, are one move", () => {
    const plays = labels(board(["p1-construct-1", "p1-construct-2"], true)).filter((label) => label.startsWith("play Construct"));
    expect(plays).toEqual([
      "play Construct at base",
      "play Construct at base showing off Construct (revealed from hand)",
      "play Construct at base showing off Walker",
    ]);
  });
});

describe("plays from banishment and from the trash in the move list", () => {
  it("a card banished from the top of the deck with 'you may play that card' reads 'from banishment'", () => {
    const base = makeState({
      p1: { mainDeck: ["top", "spellTop"], hand: ["inHand"], runePool: pool({ energy: 5 }) },
      cards: [
        unit("top", { name: "Scout", cost: cost({ energy: 1 }) }),
        { ...unit("spellTop", { name: "Bolt", type: "spell", cost: cost({ energy: 1 }) }), abilities: [activated([], ready(0))] },
        unit("inHand", { name: "Scout", cost: cost({ energy: 1 }) }),
        unit("anvil"),
      ],
      permanents: [{ cardId: "anvil" }],
    });
    const context = { controller: "p1" as const, sourceId: "anvil", targets: [] };
    const once = execute(base, banishTopToPlay(), context).state;
    const twice = execute(once, banishTopToPlay(), context).state;

    const seen = labels(twice);
    expect(seen).toContain("play Scout at base");
    expect(seen).toContain("play Scout from banishment at base");
    expect(seen).toContain("cast Bolt from banishment");
  });

  it("'you may play this from your trash for [cost]' reads 'from trash', for a spell and for a unit", () => {
    const bigPlay = { on: "cardPlayed", subject: "friendly", minEnergy: 7 } as const;
    const technique: CardInstance = {
      ...unit("tech", { name: "Technique", type: "spell", cost: cost({ energy: 2 }) }),
      abilities: [
        { ...activated([], ready(0)), targeting: { filters: [{ type: "unit" }] } },
        { kind: "triggered", fromTrash: true, trigger: bigPlay, effect: playThisFromTrashFor(cost({ energy: 1 }), { banish: true }) },
      ],
    };
    const restorer = unit("restorer", {
      name: "Restorer",
      cost: cost({ energy: 2 }),
      abilities: [{ kind: "triggered", fromTrash: true, trigger: bigPlay, effect: playThisFromTrashFor(cost({ energy: 1 })) }],
    });
    const state = makeState({
      p1: { hand: ["seven"], trash: ["tech", "restorer"], runePool: pool({ energy: 9 }) },
      cards: [technique, restorer, unit("seven", { name: "Colossus", cost: cost({ energy: 7 }) })],
    });
    const played = legalMoves(state, "p1").find((m) => m.label === "play Colossus at base");
    expect(played).toBeDefined();
    const seen = labels(settle(played!.next));
    expect(seen).toContain("cast Technique from trash -> Colossus");
    expect(seen).toContain("play Restorer from trash at base");
  });
});
