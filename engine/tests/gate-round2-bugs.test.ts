import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, draw } from "../src/builders.js";
import { chainItemCardId } from "../src/chain.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { steraksGage } from "../src/decks/calm-sfd.js";
import { bloodRush } from "../src/decks/fury-sfd.js";
import { grandmasterAtArms, handOfNoxus, voidBurrower } from "../src/decks/legends.js";
import { hiddenBlade } from "../src/decks/order-ogn.js";
import { bfSword } from "../src/decks/order-sfd.js";
import { diviningShells } from "../src/decks/order-unl.js";
import { longSword } from "../src/decks/akali.js";
import { starSpring } from "../src/decks/rengar.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * Gate round 2 (2026-10-10): the engine rules bugs AI players reported in
 * their matches against Master Yi, each reproduced through real actions.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus, `prefer` picking an answer where wanted. */
function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options, state) ?? options.find((a) => a.type === "decide" && a.perform === false) ?? options[0];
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

const yesThen = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.perform === true) ??
  options.find((a) => a.type === "decide" && a.targets?.includes(id));

const plays = (state: GameState, player: "p1" | "p2", cardId: CardId) =>
  legalActions(state, player).filter(
    (a) => (a.type === "playUnitFromHand" || a.type === "playSpell") && a.cardId === cardId,
  );

const uses = (state: GameState, player: "p1" | "p2", sourceId: CardId) =>
  legalActions(state, player).filter((a) => a.type === "activateAbility" && a.sourceId === sourceId);

// ---------------------------------------------------------------------------
// 1. Void Burrower with Divining Shells.
// ---------------------------------------------------------------------------

describe("1. Void Burrower banishing one Divining Shells while another is in hand", () => {
  /** p1 conquers an empty battlefield with Shells B on top and Shells A in hand. */
  function conquered(): GameState {
    const state = makeState({
      p1: { legend: "vb", hand: ["shells-a"], mainDeck: ["shells-b", "x1", "x2"], runePool: pool({ energy: 4 }) },
      cards: [as(voidBurrower, "vb"), as(diviningShells, "shells-a"), as(diviningShells, "shells-b"), unit("ally"), unit("x1"), unit("x2")],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), yesThen("shells-b")).state;
  }

  it("the copy revealed is banished with its own id; the copy in hand stays in hand", () => {
    const done = conquered();
    expect(seatOf(done, "p1").banished).toEqual(["shells-b"]);
    expect(seatOf(done, "p1").hand).toEqual(["shells-a"]);
    // R416.1: the other revealed card to the bottom.
    expect(seatOf(done, "p1").mainDeck).toEqual(["x2", "x1"]);
    // Two different moves, one per copy.
    expect(plays(done, "p1", "shells-b")).toHaveLength(1);
    expect(plays(done, "p1", "shells-a")).toHaveLength(1);
  });

  it("playing the banished copy puts it on the board and leaves the other in hand", () => {
    const played = settle(take(conquered(), { type: "playUnitFromHand", playerId: "p1", cardId: "shells-b" })).state;
    expect(played.permanents["shells-b"]).toBeDefined();
    expect(seatOf(played, "p1").banished).toEqual([]);
    expect(seatOf(played, "p1").hand).toEqual(["shells-a"]);
    // The copy in hand can still be played after.
    expect(plays(played, "p1", "shells-a")).toHaveLength(1);
  });

  it("playing the copy in hand first spends the permission: the banished copy stays in Banishment", () => {
    // What the player saw as a copy vanishing. Nothing was lost: it is in
    // Banishment, where "banish one" put it, and the permission to play it
    // lapsed with the next action (mechanic-survey.md, Void Burrower).
    const other = settle(take(conquered(), { type: "playUnitFromHand", playerId: "p1", cardId: "shells-a" })).state;
    expect(other.permanents["shells-a"]).toBeDefined();
    expect(seatOf(other, "p1").banished).toEqual(["shells-b"]);
    expect(plays(other, "p1", "shells-b")).toHaveLength(0);
    const everywhere = [
      ...seatOf(other, "p1").hand,
      ...seatOf(other, "p1").mainDeck,
      ...seatOf(other, "p1").trash,
      ...seatOf(other, "p1").banished,
      ...Object.keys(other.permanents),
    ];
    expect(everywhere.filter((id) => id === "shells-b")).toHaveLength(1);
    expect(everywhere.filter((id) => id === "shells-a")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 2. [Equip] on an Equipment already attached.
// ---------------------------------------------------------------------------

describe("2. an attached Equipment cannot use its own [Equip] (R718.2, R721.2)", () => {
  const RICH = pool({ energy: 9, power: { order: 3, fury: 3, calm: 3 } });
  for (const equipment of [bfSword, longSword, steraksGage]) {
    it(`${equipment.name}: offered while detached, not once attached`, () => {
      const detached = makeState({
        p1: { runePool: RICH },
        cards: [as(equipment, "gear"), unit("one", { might: 2 }), unit("two", { might: 2 })],
        permanents: [{ cardId: "gear" }, { cardId: "one" }, { cardId: "two" }],
      });
      expect(uses(detached, "p1", "gear").map((a) => (a.type === "activateAbility" ? a.targets : []))).toEqual([["one"], ["two"]]);

      const attached: GameState = {
        ...detached,
        permanents: { ...detached.permanents, gear: { ...detached.permanents.gear!, attachedTo: "one" } },
      };
      expect(uses(attached, "p1", "gear")).toEqual([]);
      expect(applyAction(attached, { type: "activateAbility", playerId: "p1", sourceId: "gear", abilityIndex: 0, targets: ["two"] }).ok).toBe(false);
    });
  }

  it("Grandmaster at Arms is the card that moves an attached one (its second ability)", () => {
    const state = makeState({
      p1: { legend: "jax", runePool: RICH },
      cards: [as(grandmasterAtArms, "jax"), as(bfSword, "gear"), unit("one", { might: 2 }), unit("two", { might: 2 })],
      permanents: [{ cardId: "gear", attachedTo: "one" }, { cardId: "one" }, { cardId: "two" }],
    });
    const moved = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "jax", abilityIndex: 1, targets: ["gear", "two"] })).state;
    expect(moved.permanents.gear?.attachedTo).toBe("two");
  });
});

// ---------------------------------------------------------------------------
// 3. Blood Rush.
// ---------------------------------------------------------------------------

describe("3. Blood Rush gives [Assault 2] this turn (Spiritforged errata, 2026-01-14)", () => {
  it("lasts the turn, not for good", () => {
    const state = makeState({
      p1: { hand: ["br"], runePool: pool({ energy: 3 }) },
      cards: [as(bloodRush, "br"), unit("a", { might: 2 })],
      permanents: [{ cardId: "a" }],
    });
    const cast = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "br", targets: ["a"] })).state;
    expect(characteristicsOf(cast, "a").assault).toBe(2);
    const next = settle(take(cast, { type: "endTurn", playerId: "p1" })).state;
    expect(next.turn.player).toBe("p2");
    expect(characteristicsOf(next, "a").assault ?? 0).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 4. Star Spring.
// ---------------------------------------------------------------------------

describe("4. moving onto an empty, uncontrolled Star Spring opens a non-combat showdown", () => {
  it("R190.3.a.1 contests it, R344.2 opens the showdown, and both players pass before the conquer (R347.2.a, R348.2)", () => {
    const state = makeState({
      cards: [as(starSpring, "bf-north"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ally" }],
      battlefields: ["bf-north"],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }).state;
    expect(moved.showdown).toMatchObject({ battlefieldId: "bf-north", focus: "p1" });
    // Star Spring watches units played here, not units moved here.
    expect(moved.chain).toEqual([]);
    expect(moved.pending).toBeNull();
    expect(legalActions(moved, "p1").some((a) => a.type === "passFocus")).toBe(true);

    const p1Passed = take(moved, { type: "passFocus", playerId: "p1" }).state;
    expect(p1Passed.showdown?.focus).toBe("p2");
    expect(p1Passed.battlefields["bf-north"]?.controller).toBeNull();
    const closed = take(p1Passed, { type: "passFocus", playerId: "p2" }).state;
    expect(closed.showdown).toBeNull();
    expect(closed.battlefields["bf-north"]?.controller).toBe("p1");
  });

  it("a Star Spring the mover already holds is not contested: no showdown (R190.3.a.1)", () => {
    const state = makeState({
      cards: [as(starSpring, "bf-north"), unit("ally", { might: 2 }), unit("guard", { might: 2 })],
      permanents: [{ cardId: "ally" }, { cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }).state;
    expect(moved.showdown).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 5. Hand of Noxus.
// ---------------------------------------------------------------------------

describe("5. Hand of Noxus is not offered before [Legion] is met", () => {
  const board = (played: CardId[] = []) => {
    const state = makeState({
      p1: { legend: "hon", hand: ["spark"] },
      cards: [as(handOfNoxus, "hon"), unit("spark")],
    });
    return { ...state, playedThisTurn: { ...state.playedThisTurn, p1: played } };
  };

  it("with no card played this turn: no move, and the action is refused", () => {
    expect(uses(board(), "p1", "hon")).toEqual([]);
    expect(applyAction(board(), { type: "activateAbility", playerId: "p1", sourceId: "hon", abilityIndex: 0 }).ok).toBe(false);
  });

  it("once another card has been played: offered, and adds [1]", () => {
    const after = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "spark" })).state;
    expect(uses(after, "p1", "hon")).toHaveLength(1);
    const used = take(after, { type: "activateAbility", playerId: "p1", sourceId: "hon", abilityIndex: 0 }).state;
    expect(seatOf(used, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(1);
  });

  it("a card played last turn does not carry over: R812.1.c's 'on the same turn'", () => {
    const after = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "spark" })).state;
    const theirs = settle(take(after, { type: "endTurn", playerId: "p1" })).state;
    expect(theirs.turn.player).toBe("p2");
    expect(uses(theirs, "p1", "hon")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 6. Hidden Blade.
// ---------------------------------------------------------------------------

describe("6. a Hidden Blade trashed from a facedown zone cannot be cast; a second copy can", () => {
  it("R323.7 sweeps the hidden copy to the trash; only the copy in hand is offered", () => {
    const base = makeState({
      p1: { hand: ["hb2"], runePool: pool({ energy: 4, power: { order: 2 } }) },
      cards: [as(hiddenBlade, "hb1"), as(hiddenBlade, "hb2"), unit("ally"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "foe", controller: "p2", location: { kind: "battlefield", id: "bf-south" } }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    const hidden: GameState = { ...base, turn: { ...base.turn, number: 3 }, facedown: { "bf-north": { cardId: "hb1", controller: "p1", hiddenOnTurn: 1 } } };
    // Hidden earlier, it is playable from there.
    expect(plays(hidden, "p1", "hb1").length).toBeGreaterThan(0);

    const left = take(hidden, { type: "standardMove", playerId: "p1", cardId: "ally", destination: { kind: "base", player: "p1" } });
    expect(left.state.battlefields["bf-north"]?.controller).toBeNull();
    expect(left.state.facedown["bf-north"]).toBeUndefined();
    expect(seatOf(left.state, "p1").trash).toEqual(["hb1"]);
    expect(left.events).toContainEqual(expect.objectContaining({ type: "facedownRemoved", cardId: "hb1" }));

    expect(plays(left.state, "p1", "hb1")).toEqual([]);
    expect(applyAction(left.state, { type: "playSpell", playerId: "p1", cardId: "hb1", targets: ["foe"] }).ok).toBe(false);
    const cast = settle(take(left.state, { type: "playSpell", playerId: "p1", cardId: "hb2", targets: ["foe"] })).state;
    expect(cast.permanents.foe).toBeUndefined();
    expect(seatOf(cast, "p1").trash).toEqual(["hb1", "hb2"]);
  });
});

// ---------------------------------------------------------------------------
// 7. [Quick-Draw] gear in a showdown.
// ---------------------------------------------------------------------------

describe("7. a [Quick-Draw] gear played in a showdown passes Focus once its chain closes (R347.1.b)", () => {
  /** p1 attacks p2's `foe` at bf-north; p2 holds a [Reaction] and an [Action] spell. */
  function showdown(): GameState {
    const state = makeState({
      p1: { hand: ["gage", "flash"], runePool: pool({ energy: 6, power: { calm: 3 } }) },
      p2: { hand: ["counter", "quick"], mainDeck: ["d1", "d2"] },
      cards: [
        as(steraksGage, "gage"),
        unit("flash", { keywords: ["reaction"] }),
        unit("counter", { type: "spell", keywords: ["reaction"], abilities: [activated([], draw(1), "reaction")] }),
        unit("quick", { type: "spell", keywords: ["action"], abilities: [activated([], draw(1), "action")] }),
        unit("hero", { might: 3 }),
        unit("foe", { might: 3 }),
        unit("d1"),
        unit("d2"),
      ],
      permanents: [{ cardId: "hero" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "hero", destination: NORTH }).state;
    expect(moved.showdown).toMatchObject({ battlefieldId: "bf-north", focus: "p1" });
    return moved;
  }
  const spells = (state: GameState) => legalActions(state, "p2").flatMap((a) => (a.type === "playSpell" ? [a.cardId] : []));

  it("the gear resolves at once (R337.2); its attach trigger gives p2 priority, then p2 gains Focus", () => {
    let state = take(showdown(), { type: "playUnitFromHand", playerId: "p1", cardId: "gage" }).state;
    expect(state.permanents.gage?.location).toEqual({ kind: "base", player: "p1" });
    // R819.1.d: "When you play this, attach it to a Unit you control" is on the chain.
    expect(state.chain.map(chainItemCardId)).toEqual(["gage"]);
    state = take(state, { type: "decide", playerId: "p1", targets: ["hero"] }).state;
    expect(state.priority).toBe("p1");
    state = take(state, { type: "passPriority", playerId: "p1" }).state;
    // R339.2: p2 may answer the trigger, at [Reaction] speed only (R813).
    expect(state.priority).toBe("p2");
    expect(spells(state)).toEqual(["counter"]);
    state = take(state, { type: "passPriority", playerId: "p2" }).state;
    expect(state.permanents.gage?.attachedTo).toBe("hero");
    expect(state.chain).toEqual([]);
    // R347.1.b / R346: the chain p1's play opened has closed: p2 has Focus,
    // and with it an [Action] window (it used to stay with p1).
    expect(state.showdown).toMatchObject({ focus: "p2", consecutivePasses: 0 });
    expect(spells(state)).toEqual(expect.arrayContaining(["counter", "quick"]));
    // Both still have to pass for the combat to go on (R347.2.a).
    state = take(state, { type: "passFocus", playerId: "p2" }).state;
    expect(state.showdown?.focus).toBe("p1");
  });

  it("a [Reaction] unit with no play trigger closes its chain at once: Focus passes straight away (R340.2.a)", () => {
    const state = take(showdown(), { type: "playUnitFromHand", playerId: "p1", cardId: "flash" }).state;
    expect(state.permanents.flash).toBeDefined();
    expect(state.chain).toEqual([]);
    expect(state.showdown).toMatchObject({ focus: "p2", consecutivePasses: 0 });
    expect(spells(state)).toEqual(expect.arrayContaining(["quick"]));
  });
});
