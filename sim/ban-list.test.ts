import { describe, expect, it } from "vitest";
import { DECK_LISTS } from "../engine/src/decks/index.js";
import { BANNED_CARDS } from "./engine.js";
import { CARD_POOL, eligibleMain } from "./cards.js";
import { randomDeck, validateSpec } from "./deck.js";
import { rng } from "./rng.js";

/** The ban list reaches every way the simulator builds a deck. */
describe("banned cards cannot get into a deck", () => {
  const banned = [...CARD_POOL.values()].filter((card) => BANNED_CARDS.includes(card.name));
  const legends = [...CARD_POOL.values()].filter((card) => card.type === "legend");

  it("every banned name is a card in the pool", () => {
    for (const name of BANNED_CARDS) expect(banned.some((card) => card.name === name)).toBe(true);
  });

  it("no built-in list holds one", () => {
    const ids = new Set(banned.map((card) => card.id));
    for (const list of DECK_LISTS) {
      const named = JSON.stringify(list);
      for (const name of BANNED_CARDS) expect(named.includes(`"${name}"`)).toBe(false);
      for (const id of ids) expect(named.includes(`"${id}"`)).toBe(false);
    }
  });

  it("no Legend's random-deck pool offers one", () => {
    for (const legend of legends) {
      expect(eligibleMain(legend).filter((card) => BANNED_CARDS.includes(card.name))).toEqual([]);
    }
  });

  it("no random deck holds one, for any Legend", () => {
    for (const [index, legend] of legends.entries()) {
      const spec = randomDeck(rng(9000 + index), legend.id);
      const ids = [...Object.keys(spec.main), ...Object.keys(spec.sideboard ?? {}), ...spec.battlefields];
      expect(ids.filter((id) => BANNED_CARDS.includes(CARD_POOL.get(id)?.name ?? ""))).toEqual([]);
    }
  });

  it("validateSpec refuses one in the main deck", () => {
    const legend = legends[0]!;
    const spec = randomDeck(rng(1), legend.id);
    const scrap = banned.find((card) => card.type !== "battlefield")!;
    expect(validateSpec({ ...spec, main: { ...spec.main, [scrap.id]: 1 } }).some((error) => error.startsWith("bannedCard"))).toBe(true);
  });
});
