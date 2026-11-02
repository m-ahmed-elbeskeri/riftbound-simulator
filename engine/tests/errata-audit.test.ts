import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated } from "../src/builders.js";
import type { Effect } from "../src/abilities.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { packOfWonders } from "../src/decks/chaos-ogn.js";
import { theSyren } from "../src/decks/diana.js";
import { avaAchiever } from "../src/decks/mind-ogn.js";
import { icathianRain } from "../src/decks/multi.js";
import { deathgrip, karmaChanneler } from "../src/decks/order-sfd.js";
import { stalkingWolf } from "../src/decks/order-unl.js";
import { rengarTrophyHunter } from "../src/decks/rengar.js";
import { astralHeron } from "../src/decks/vex.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

/**
 * The gaps `reference/errata-audit.md` found between an official erratum and
 * what a card's data did, one block per card, each citing its post. Played
 * through `applyAction`, so the golden export carries them to the Rust port.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const RICH = pool({ energy: 40, power: { fury: 9, calm: 9, mind: 9, body: 9, chaos: 9, order: 9 }, universalPower: 9 });

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 80; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options, state) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    } else if (state.showdown !== null) {
      next = { type: "passFocus", playerId: state.showdown.focus };
    }
    if (next === undefined) break;
    const step = take(state, next);
    state = step.state;
    events.push(...step.events);
  }
  return { state, events };
}

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect, extra.keywords?.includes("reaction") ? "reaction" : "default"), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const playSpell = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const onTurn = (state: GameState, player: PlayerId): GameState => ({ ...state, turn: { player, phase: "main", number: 2 } });
/** The turn player's spell on the chain, passed along until `player` may answer. */
const toPlayer = (state: GameState, player: PlayerId): GameState => {
  let current = state;
  for (let guard = 0; guard < 6 && current.priority !== player && current.priority !== null; guard += 1) {
    current = take(current, { type: "passPriority", playerId: current.priority }).state;
  }
  return current;
};

describe("Icathian Rain (Spiritforged errata and FAQ, 2026-01-14)", () => {
  const board = (deflect = 0) =>
    makeState({
      p1: { hand: ["ir"], runePool: RICH },
      p2: { hand: ["flash"], runePool: RICH },
      cards: [
        as(icathianRain, "ir"),
        unit("e1", { might: 20, keywords: deflect > 0 ? ["deflect"] : [] }),
        unit("e2", { might: 20 }),
        unit("mine", { might: 20 }),
        spellDoing("flash", { op: "ready", targetIndex: 0 }, [{ type: "unit" }], { keywords: ["reaction"] }),
      ],
      permanents: [{ cardId: "e1", controller: "p2" }, { cardId: "e2", controller: "p2", location: NORTH }, { cardId: "mine" }],
      battlefields: ["bf-north"],
    });
  const six = (id: CardId, other: CardId, first: number): CardId[] => Array.from({ length: 6 }, (_, i) => (i < first ? id : other));

  it("every target is picked as it is played, and one unit may answer several", () => {
    const done = settle(playSpell(board(), "ir", { targets: six("e1", "e2", 4) })).state;
    expect(done.permanents.e1?.damage).toBe(8);
    expect(done.permanents.e2?.damage).toBe(4);
  });

  it("the spell cannot be played with fewer than six choices", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "ir" }).ok).toBe(false);
  });

  it("nothing lands before the opponent may react", () => {
    const cast = playSpell(board(), "ir", { targets: six("e1", "e2", 3) }).state;
    expect(cast.chain.at(-1)?.kind).toBe("spell");
    expect(cast.permanents.e1?.damage ?? 0).toBe(0);
    expect(cast.permanents.e2?.damage ?? 0).toBe(0);
  });

  it("[Deflect] is paid once for each time the unit is chosen (R735.1.c as revised)", () => {
    const tax = (first: number): number => {
      const power = (state: GameState) =>
        seatOf(state, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower + Object.values(b.power).reduce((n, each) => n + (each ?? 0), 0), 0);
      const start = board(1);
      const cast = playSpell(start, "ir", { targets: six("e1", "e2", first) }).state;
      return power(start) - power(cast);
    };
    expect(tax(4) - tax(1)).toBe(3);
  });

  it("legalActions offers a bounded spread: every split with few enemies, and a friendly unit only alone", () => {
    const plays = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "ir") as Extract<Action, { type: "playSpell" }>[];
    const shape = (a: Extract<Action, { type: "playSpell" }>) => [...a.targets!].sort().join(",");
    // Two enemy units: seven ways to split six choices, plus "mine" taking all six.
    expect(new Set(plays.map(shape)).size).toBe(8);
    expect(plays.every((a) => a.targets!.length === 6)).toBe(true);
    expect(plays.some((a) => a.targets!.every((id) => id === "mine"))).toBe(true);
    expect(plays.some((a) => a.targets!.includes("mine") && a.targets!.includes("e1"))).toBe(false);
    // Any legal combination is still accepted.
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "ir", targets: ["mine", "e1", "e2", "e1", "e2", "mine"] }).ok).toBe(true);
  });

  it("the list stays small however many units there are", () => {
    const many = Array.from({ length: 12 }, (_, i) => `foe${i}`);
    const state = makeState({
      p1: { hand: ["ir"], runePool: RICH },
      cards: [as(icathianRain, "ir"), ...many.map((id) => unit(id, { might: 9 }))],
      permanents: many.map((cardId) => ({ cardId, controller: "p2" as const })),
    });
    const plays = legalActions(state, "p1").filter((a) => a.type === "playSpell" && a.cardId === "ir");
    expect(plays.length).toBeLessThanOrEqual(64);
    expect(plays.length).toBeGreaterThan(12);
  });
});

describe("Pack of Wonders (Origins errata, 2025-10-28): 'or facedown card'", () => {
  const board = () => {
    const state = makeState({
      cards: [as(packOfWonders, "pow"), unit("ally"), unit("holder"), unit("rival"), unit("secret", { keywords: ["hidden"] }), unit("theirs", { keywords: ["hidden"] })],
      // R190.4.a — each battlefield is held by a unit standing on it, or its
      // facedown card would not outlast the cleanup after the activation.
      permanents: [
        { cardId: "pow" },
        { cardId: "ally" },
        { cardId: "holder", location: NORTH },
        { cardId: "rival", controller: "p2", location: { kind: "battlefield", id: "bf-south" } },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    return {
      ...state,
      facedown: {
        "bf-north": { cardId: "secret", controller: "p1" as const, hiddenOnTurn: 1 },
        "bf-south": { cardId: "theirs", controller: "p2" as const, hiddenOnTurn: 1 },
      },
    };
  };
  const activate = (target: CardId): Action => ({ type: "activateAbility", playerId: "p1", sourceId: "pow", abilityIndex: 0, targets: [target] });

  it("returns your facedown card to your hand, revealed as it goes (R421.4)", () => {
    const done = settle(take(board(), activate("secret")));
    expect(seatOf(done.state, "p1").hand).toEqual(["secret"]);
    expect(done.state.facedown["bf-north"]).toBeUndefined();
    expect(done.events).toContainEqual(expect.objectContaining({ type: "cardRevealed", cardId: "secret" }));
    expect(done.events).toContainEqual(expect.objectContaining({ type: "returnedToHand", cardId: "secret" }));
  });

  it("it is offered, and an opponent's is not", () => {
    const offered = legalActions(board(), "p1").flatMap((a) => (a.type === "activateAbility" && a.sourceId === "pow" ? (a.targets ?? []) : []));
    expect(offered).toContain("secret");
    expect(offered).toContain("ally");
    expect(offered).not.toContain("theirs");
    expect(applyAction(board(), activate("theirs")).ok).toBe(false);
  });
});

describe("The Syren (Origins errata, 2025-10-28): 'to its base'", () => {
  it("moves a friendly unit at a battlefield to its base", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(theSyren, "syren"), unit("ally")],
      permanents: [{ cardId: "syren" }, { cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "syren", abilityIndex: 0, targets: ["ally"] })).state;
    expect(done.permanents.ally?.location).toEqual({ kind: "base", player: "p1" });
  });
});

describe("Deathgrip (Spiritforged errata, 2026-01-14): 'another friendly unit'", () => {
  it("the same unit cannot answer both choices", () => {
    const state = makeState({
      p1: { hand: ["grip"], runePool: RICH },
      cards: [as(deathgrip, "grip"), unit("a", { might: 2 }), unit("b", { might: 2 })],
      permanents: [{ cardId: "a" }, { cardId: "b" }],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "grip", targets: ["a", "a"] }).ok).toBe(false);
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "grip", targets: ["a", "b"] }).ok).toBe(true);
  });
});

describe("Astral Heron (Vendetta errata, 2026-07-23): 'your first card each turn'", () => {
  const free = (id: string) => spellDoing(id, { op: "seq", steps: [] });

  it("in play before the first card, it discounts the next card", () => {
    const state = makeState({
      p1: { hand: ["one", "two"], mainDeck: ["d1"] },
      cards: [as(astralHeron, "heron"), free("one"), free("two"), unit("d1")],
      permanents: [{ cardId: "heron", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(settle(playSpell(state, "one")).state.pendingDiscounts).toHaveLength(1);
  });

  it("arriving after the first card, it waits for tomorrow: the third card fires nothing", () => {
    const state = makeState({
      p1: { hand: ["one", "heron", "three"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(astralHeron, "heron"), free("one"), free("three"), unit("d1")],
      battlefields: [["bf-north", "p1"]],
    });
    const played = settle(playSpell(state, "one")).state;
    const placed = settle(take(played, { type: "playUnitFromHand", playerId: "p1", cardId: "heron" })).state;
    const moved: GameState = { ...placed, permanents: { ...placed.permanents, heron: { ...placed.permanents.heron!, location: NORTH } } };
    expect(settle(playSpell(moved, "three")).state.pendingDiscounts).toEqual([]);
  });
});

describe("Karma, Channeler (Origins errata, 2025-10-28): 'cards to your Main Deck'", () => {
  it("recycling a rune is not recycling a card to your Main Deck", () => {
    const state = makeState({
      p1: { hand: ["rr"], mainDeck: ["d1"], runes: ["rune1"], runePool: RICH },
      cards: [as(karmaChanneler, "karma"), spellDoing("rr", { op: "recycleRune" }), unit("d1"), runeCard("rune1", "order")],
      permanents: [{ cardId: "karma" }],
    });
    const runes = { ...state.runes, rune1: { cardId: "rune1", domain: "order" as const, exhausted: false } };
    const done = settle(playSpell({ ...state, runes }, "rr")).state;
    expect(done.permanents.karma?.buffed).toBeUndefined();
  });
});

describe("Ava Achiever (Origins errata, 2025-10-28): 'If it's a unit, play it here'", () => {
  it("a spell with [Hidden] is played from hand as well, for free", () => {
    const state = makeState({
      p1: { hand: ["hs"], runePool: pool({ power: { mind: 1 } }) },
      cards: [
        as(avaAchiever, "ava"),
        spellDoing("hs", { op: "draw", count: 1 }, [], { keywords: ["hidden"], cost: { energy: 5, power: {}, anyPower: 0 } }),
        unit("foe", { might: 9 }),
        unit("d1"),
      ],
      permanents: [{ cardId: "ava" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    let current = take(state, { type: "standardMove", playerId: "p1", cardId: "ava", destination: NORTH }).state;
    for (let guard = 0; guard < 20; guard += 1) {
      const options = legalActions(current, "p1");
      if (options.some((a) => a.type === "playSpell" && a.cardId === "hs")) break;
      const who = current.pending?.player ?? current.priority ?? "p1";
      const here = legalActions(current, who);
      const yes = here.find((a) => a.type === "decide" && a.perform === true) ?? here.find((a) => a.type === "decide") ?? here.find((a) => a.type === "passPriority");
      if (yes === undefined) break;
      current = take(current, yes).state;
    }
    expect(legalActions(current, "p1").some((a) => a.type === "playSpell" && a.cardId === "hs")).toBe(true);
  });
});

describe("Rengar, Trophy Hunter and Stalking Wolf: [Ambush] as a verb (Unleashed and Vendetta errata)", () => {
  it("Rengar may be played at Reaction timing where only enemy units stand", () => {
    const state = onTurn(
      makeState({
        p1: { hand: ["rengar", "pass"], runePool: RICH },
        p2: { hand: ["spark"], runePool: RICH },
        cards: [as(rengarTrophyHunter, "rengar"), spellDoing("spark", { op: "seq", steps: [] }), unit("foe"), unit("pass")],
        permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      }),
      "p2",
    );
    const reacting = toPlayer(playSpell(state, "spark", {}, "p2").state, "p1");
    expect(reacting.priority).toBe("p1");
    expect(applyAction(reacting, { type: "playUnitFromHand", playerId: "p1", cardId: "rengar", destination: NORTH }).ok).toBe(true);
  });

  it("Stalking Wolf may [Ambush] to the battlefield of the unit it kills, with no other unit there", () => {
    const state = onTurn(
      makeState({
        p1: { hand: ["wolf"], runePool: RICH },
        p2: { hand: ["spark"], runePool: RICH },
        cards: [as(stalkingWolf, "wolf"), spellDoing("spark", { op: "seq", steps: [] }), unit("poro", { tags: ["Poro"] })],
        permanents: [{ cardId: "poro", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const reacting = toPlayer(playSpell(state, "spark", {}, "p2").state, "p1");
    expect(reacting.priority).toBe("p1");
    const done = applyAction(reacting, { type: "playUnitFromHand", playerId: "p1", cardId: "wolf", destination: NORTH, costChoices: [["poro"]] });
    expect(done.ok).toBe(true);
  });
});
