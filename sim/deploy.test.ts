import { describe, expect, it } from "vitest";
import { activated, createToken } from "../engine/src/builders.js";
import { tokenCard } from "../engine/src/tokens.js";
import { cost, makeState, runeCard, unit } from "../engine/tests/fixtures.js";
import type { CardInstance, GameState } from "./engine.js";
import { ENTITY_FEATURES, N_ENTITY_FEATURES, entities } from "./entities.js";
import { FEATURE_NAMES, features } from "./features.js";
import { legalMoves, whoActs } from "./moves.js";
import { unitText } from "./playtest/board.mjs";
import { boardView } from "./viewer/frames.js";

/**
 * A gear with [Deploy] (R830, 2026-10-09) through what a player and a bot
 * see: the move list names the battlefield it is played to, and the board
 * view, the client's text and the network's entities all put it at that
 * battlefield rather than in a base.
 */

const banner: CardInstance = unit("banner", { name: "Test Banner", type: "gear", keywords: ["deploy"], cost: cost({ energy: 1 }) });
const fields: CardInstance[] = [
  unit("bf-north", { name: "North Ridge", type: "battlefield" }),
  unit("bf-south", { name: "South Gate", type: "battlefield" }),
];

/** p1 holds the banner and one ready rune; bf-north is p2's, bf-south is open. */
function board(extra: CardInstance[] = [], hand: string[] = ["banner"]): GameState {
  const base = makeState({
    p1: { hand, runes: ["rune1", "rune2"], mainDeck: ["d1"] },
    cards: [banner, ...fields, ...extra, unit("d1"), unit("foe", { might: 2 }), runeCard("rune1", "fury"), runeCard("rune2", "fury")],
    permanents: [{ cardId: "foe", controller: "p2", location: { kind: "battlefield", id: "bf-north" } }],
    battlefields: [["bf-north", "p2"], "bf-south"],
  });
  return {
    ...base,
    runes: {
      rune1: { cardId: "rune1", domain: "fury", exhausted: false },
      rune2: { cardId: "rune2", domain: "fury", exhausted: false },
    },
  };
}

const row = (state: GameState, name: string): Record<string, number> => {
  const set = entities(state, "p1");
  const at = set.names.indexOf(name);
  if (at === -1) throw new Error(`no entity named ${name}`);
  return Object.fromEntries(ENTITY_FEATURES.map((feature, i) => [feature, set.feats[at * N_ENTITY_FEATURES + i]!]));
};
const feature = (state: GameState, name: (typeof FEATURE_NAMES)[number]) => features(state, "p1")[FEATURE_NAMES.indexOf(name)];

describe("a [Deploy] gear in the move list", () => {
  it("is offered once per battlefield, by name, with its payment, and never to base", () => {
    const labels = legalMoves(board(), "p1")
      .filter((m) => m.kind === "play")
      .map((m) => m.label);
    expect(labels).toEqual(["play Test Banner at North Ridge {tap 1}", "play Test Banner at South Gate {tap 1}"]);
  });
});

describe("a gear at a battlefield on the board", () => {
  const played = (): GameState => {
    const move = legalMoves(board(), "p1").find((m) => m.label.startsWith("play Test Banner at North Ridge"));
    if (move === undefined) throw new Error("the play was not offered");
    return move.next;
  };

  it("the board view lists it under that battlefield, not in its controller's base", () => {
    const view = boardView(played(), ["a", "b"]);
    const north = view.battlefields.find((bf) => bf.id === "bf-north")!;
    expect(north.units.map((u) => [u.name, u.type, u.owner])).toEqual([
      ["foe", "unit", "p2"],
      ["Test Banner", "gear", "p1"],
    ]);
    expect(view.players[0]!.base.map((u) => u.name)).toEqual([]);
    // A gear contests nothing: the battlefield is still p2's and quiet.
    expect(north).toMatchObject({ controller: "p2", contestedBy: null });
  });

  it("the client's text says it is a gear, where a unit's Might would be", () => {
    const view = boardView(played(), ["a", "b"]);
    const north = view.battlefields.find((bf) => bf.id === "bf-north")!;
    expect(north.units.map((u) => unitText(u))).toEqual(["foe[2]", "Test Banner[gear deploy]"]);
    expect(unitText({ name: "Yasuo", dup: 2, type: "unit", might: 4, damage: 1, exhausted: true, keywords: ["ganking"] })).toBe("Yasuo #2[4 dmg1 EXH ganking]");
  });

  it("the network's entities place it at the battlefield, as a gear", () => {
    const at = row(played(), "Test Banner");
    expect(at).toMatchObject({ mine: 1, "zone:battlefield": 1, "zone:base": 0, slot0: 1, "type:gear": 1, "type:unit": 0, might: 0 });
  });

  it("the summary features count it as gear, not as a unit at a battlefield", () => {
    const state = played();
    expect(feature(state, "gearMe")).toBe(0.5);
    expect(feature(state, "unitsBfMe")).toBe(0);
    expect(feature(state, "mightBfMe")).toBe(0);
    expect(feature(state, "bfControlOpp")).toBe(1);
  });
});

describe("placing a Bomb token", () => {
  const satchel: CardInstance = { ...unit("satchel", { name: "Test Satchel", type: "spell" }), abilities: [activated([], createToken("bomb"))] };

  it("the answers name the battlefields, and the Bomb shows under the one chosen", () => {
    let state = board([satchel], ["satchel"]);
    const cast = legalMoves(state, "p1").find((m) => m.kind === "spell");
    expect(cast?.label).toBe("cast Test Satchel");
    state = cast!.next;
    // Both players pass; the spell resolves and asks where the Bomb goes.
    for (let guard = 0; guard < 6 && state.pending === null && state.chain.length > 0; guard += 1) {
      state = legalMoves(state, whoActs(state)).find((m) => m.kind === "pass")!.next;
    }
    const answers = legalMoves(state, whoActs(state));
    expect(answers.map((m) => m.label)).toEqual(["chooseFromRevealed [North Ridge]", "chooseFromRevealed [South Gate]"]);
    const view = boardView(answers[1]!.next, ["a", "b"]);
    const south = view.battlefields.find((bf) => bf.id === "bf-south")!;
    expect(south.units.map((u) => unitText(u))).toEqual(["Bomb[gear deploy]"]);
    expect(south.units[0]).toMatchObject({ token: true, type: "gear", owner: "p1" });
  });

  it("two Bombs at one battlefield are numbered like any two permanents of one name", () => {
    const base = board([tokenCard("bomb", "b1"), tokenCard("bomb", "b2")], []);
    const state: GameState = {
      ...base,
      permanents: {
        ...base.permanents,
        b1: { cardId: "b1", controller: "p1", exhausted: false, damage: 0, location: { kind: "battlefield", id: "bf-south" } },
        b2: { cardId: "b2", controller: "p1", exhausted: false, damage: 0, location: { kind: "battlefield", id: "bf-south" } },
      },
    };
    const south = boardView(state, ["a", "b"]).battlefields.find((bf) => bf.id === "bf-south")!;
    expect(south.units.map((u) => unitText(u))).toEqual(["Bomb #1[gear deploy]", "Bomb #2[gear deploy]"]);
  });
});
