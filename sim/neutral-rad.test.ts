import { describe, expect, it } from "vitest";
import { activated, draw, exhaustSelf } from "../engine/src/builders.js";
import { cost, makeState, runeCard, unit } from "../engine/tests/fixtures.js";
import * as rad from "../engine/src/decks/neutral-rad.js";
import { CARD_POOL, battlefields, card } from "./cards.js";
import { describe as describeDeck, deckKey, instantiate, legendSlots, mainCount, randomDeck, syncExtraLegends, validateSpec } from "./deck.js";
import type { DeckSpec } from "./deck.js";
import { startGame } from "./engine.js";
import type { CardInstance, GameState } from "./engine.js";
import { ENTITY_FEATURES, N_ENTITY_FEATURES, entities } from "./entities.js";
import { legalMoves, whoActs } from "./moves.js";
import { rng } from "./rng.js";
import { duelSetup } from "./setup.js";
import { boardView } from "./viewer/frames.js";

/**
 * The Radiance neutrals through the simulator: the ten battlefields are in
 * the pool random decks draw from, and Neeko, Blending In's legends (R103.1,
 * 2026-10-09) are part of a deck spec, chosen while building it, and shown
 * to the player and the bot once one is in the Legend Zone.
 */

const RADIANCE_BATTLEFIELDS = [
  "bandle-scouts-academy",
  "black-market",
  "black-rose-sanctum",
  "cosmic-vista",
  "durand-memorial",
  "firelights-hideout",
  "hunters-circle",
  "packed-amphitheater",
  "rakelstake",
  "ruined-monastery",
];

describe("the Radiance battlefields", () => {
  it("are all among the battlefields a random deck can bring", () => {
    const ids = battlefields().map((b) => b.id);
    for (const id of RADIANCE_BATTLEFIELDS) expect(ids).toContain(id);
  });
});

/** A random legal list with one copy of Neeko swapped in for some other card. */
function withNeeko(seed: number): DeckSpec {
  const spec = randomDeck(rng(seed));
  delete spec.extraLegends;
  if ((spec.main["neeko-blending-in"] ?? 0) === 0) {
    const out = Object.keys(spec.main).find((id) => id !== spec.champion)!;
    spec.main[out] = spec.main[out]! - 1;
    if (spec.main[out] === 0) delete spec.main[out];
    spec.main["neeko-blending-in"] = 1;
  }
  return spec;
}

describe("Neeko's legends in a deck spec", () => {
  it("a list with Neeko and no legends chosen is legal; random building chooses three", () => {
    const spec = withNeeko(11);
    expect(mainCount(spec)).toBe(40);
    expect(validateSpec(spec)).toEqual([]);
    expect(legendSlots(spec)).toBe(3);
    syncExtraLegends(spec, rng(5));
    expect(spec.extraLegends).toHaveLength(3);
    const names = [spec.legend, ...spec.extraLegends!].map((id) => card(id).name);
    expect(new Set(names).size).toBe(4);
    expect(validateSpec(spec)).toEqual([]);
    expect(deckKey(spec)).toContain("|legends:");
    expect(describeDeck(spec)).toContain("extra legends: ");
  });

  it("four, a repeat of the deck's own legend, or a choice with no Neeko anywhere are not", () => {
    const spec = withNeeko(12);
    syncExtraLegends(spec, rng(6));
    const taken = new Set([spec.legend, ...spec.extraLegends!].map((id) => card(id).name));
    const fourth = [...CARD_POOL.values()].find((c) => c.type === "legend" && !taken.has(c.name))!.id;
    expect(validateSpec({ ...spec, extraLegends: [...spec.extraLegends!, fourth] })).toContain("tooManyExtraLegends");
    expect(validateSpec({ ...spec, extraLegends: [spec.legend] })).toContain("duplicateExtraLegend");
    expect(validateSpec({ ...spec, extraLegends: [spec.champion] })).toContain("extraLegendNotALegend");
    const without = randomDeck(rng(13));
    if ((without.main["neeko-blending-in"] ?? 0) === 0 && (without.sideboard?.["neeko-blending-in"] ?? 0) === 0) {
      expect(validateSpec({ ...without, extraLegends: spec.extraLegends! })).toContain("tooManyExtraLegends");
    }
  });

  it("with Neeko only in the sideboard the legends are registered, and a game without Neeko starts without them", () => {
    const spec = withNeeko(14);
    syncExtraLegends(spec, rng(7));
    const out = "neeko-blending-in";
    delete spec.main[out];
    const back = Object.keys(spec.main).find((id) => id !== spec.champion && (spec.main[id] ?? 0) < 3 && card(id).keywords.includes("unique") === false)!;
    spec.main[back] = spec.main[back]! + 1;
    spec.sideboard = { [out]: 1 };
    expect(validateSpec(spec).filter((e) => e.includes("Legend"))).toEqual([]);
    expect(instantiate(spec, "p1").deck.extraLegends).toBeUndefined();
  });

  it("goes into the game: the seat holds its chosen legends", () => {
    const mine = withNeeko(15);
    syncExtraLegends(mine, rng(8));
    const theirs = randomDeck(rng(16));
    const started = startGame({ ...duelSetup(mine, theirs, 3), allowBanned: true });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.state.players.p1?.chosenLegends).toEqual(mine.extraLegends!.map((id) => `p1-${id}`));
  });
});

describe("an added legend through the move list, the board view and the network", () => {
  const alpha: CardInstance = unit("leg-a", { type: "legend", name: "Alpha Legend", abilities: [activated([exhaustSelf], draw(1))] });
  const neeko: CardInstance = { ...rad.neekoBlendingIn, id: "neeko" };

  function board(): GameState {
    const base = makeState({
      p1: { hand: ["neeko"], mainDeck: ["d1", "d2"], legend: "home", chosenLegends: ["leg-a"], runes: ["r1", "r2", "r3", "r4", "r5", "r6", "r7"] },
      cards: [
        neeko,
        alpha,
        unit("home", { type: "legend", name: "Home Legend" }),
        unit("d1", { cost: cost({ energy: 9 }) }),
        unit("d2"),
        ...["r1", "r2", "r3", "r4", "r5", "r6", "r7"].map((id) => runeCard(id, "calm")),
      ],
    });
    const runes: GameState["runes"] = {};
    for (const id of ["r1", "r2", "r3", "r4", "r5", "r6", "r7"]) runes[id] = { cardId: id, domain: "calm", exhausted: false };
    return { ...base, runes };
  }

  it("Neeko is played, its one legend is added, and its ability is a move", () => {
    let state = board();
    const play = legalMoves(state, "p1").find((m) => m.label.startsWith("play Neeko, Blending In"));
    expect(play).toBeDefined();
    state = play!.next;
    for (let guard = 0; guard < 6 && state.chain.length > 0; guard += 1) {
      state = legalMoves(state, whoActs(state)).find((m) => m.kind === "pass")!.next;
    }
    expect(state.players.p1?.addedLegends?.map((l) => l.cardId)).toEqual(["leg-a"]);
    const use = legalMoves(state, "p1").find((m) => m.label.startsWith("use Alpha Legend#0"));
    expect(use).toBeDefined();
    const view = boardView(state, ["a", "b"]);
    expect(view.players[0]!.addedLegends).toEqual([{ name: "Alpha Legend", text: "", base: "leg-a", exhausted: false }]);
    const set = entities(state, "p1");
    const at = set.names.indexOf("Alpha Legend");
    expect(at).toBeGreaterThanOrEqual(0);
    const row = Object.fromEntries(ENTITY_FEATURES.map((feature, i) => [feature, set.feats[at * N_ENTITY_FEATURES + i]!]));
    expect(row).toMatchObject({ mine: 1, "zone:legend": 1, "type:legend": 1 });
  });

  it("'exhaust your legend' with two ready legends is two moves, each saying which legend it exhausts", () => {
    let state = board();
    state = legalMoves(state, "p1").find((m) => m.label.startsWith("play Neeko, Blending In"))!.next;
    for (let guard = 0; guard < 6 && state.chain.length > 0; guard += 1) {
      state = legalMoves(state, whoActs(state)).find((m) => m.kind === "pass")!.next;
    }
    const horn: CardInstance = unit("horn", { type: "gear", name: "Horn", abilities: [activated([{ kind: "exhaustLegend" }], draw(1))] });
    state = {
      ...state,
      cards: { ...state.cards, horn },
      permanents: { ...state.permanents, horn: { cardId: "horn", controller: "p1", exhausted: false, location: { kind: "base", player: "p1" }, damage: 0 } },
    };
    const labels = legalMoves(state, "p1")
      .filter((m) => m.label.startsWith("use Horn#0"))
      .map((m) => m.label);
    expect(labels.some((l) => l.includes("exhausting Home Legend"))).toBe(true);
    expect(labels.some((l) => l.includes("exhausting Alpha Legend"))).toBe(true);
  });
});
