import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { superMegaDeathRocket } from "../src/decks/chaos-ogn.js";
import { bottledConstellation } from "../src/decks/mind-ven.js";
import { duskRoseLab, monasteryOfHirana } from "../src/decks/neutral.js";
import { emperorsDais } from "../src/decks/rengar.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * Triggered abilities whose "you may [do X] to [do Y]" names something to
 * choose. R355.10.c.1 calls "[do X]" a cost within instructions, and gives
 * these very shapes as its examples ("you may kill another friendly unit here
 * to draw 1" does not target anything); R383.3.b makes it the ability's base
 * cost, and R383.3.b.1 has it paid to finalize the ability.
 *
 * They used to name the object as a *target* and act on it on resolution,
 * because nothing could ask a trigger's controller what to pay with. Each is
 * driven here through real actions: the price is paid as the trigger
 * finalizes, the controller chooses where there is a choice (`chooseCost`),
 * and R357.2.a holds: "Costs that are replaced with other events by
 * replacement effects are still considered paid."
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

type Prefer = (options: Action[], state: GameState) => Action | undefined;

function settle(from: { state: GameState; events: GameEvent[] }, prefer: Prefer = () => undefined, stopAt?: string) {
  let state = from.state;
  const events = [...from.events];
  const asked: string[] = state.pending === null ? [] : [state.pending.prompt.kind];
  for (let guard = 0; guard < 60; guard += 1) {
    if (stopAt !== undefined && state.pending?.prompt.kind === stopAt) break;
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
    if (state.pending !== null) asked.push(state.pending.prompt.kind);
  }
  return { state, events, asked };
}

/** Says yes; pays a `chooseCost` with exactly `ids`. */
const paying = (...ids: string[]): Prefer => (options, state) => {
  const kind = state.pending?.prompt.kind;
  if (kind === "confirmOptional") return options.find((a) => a.type === "decide" && a.perform === true);
  if (kind === "chooseCost") {
    return options.find((a) => a.type === "decide" && [...(a.targets ?? [])].sort().join() === [...ids].sort().join());
  }
  return undefined;
};
const no: Prefer = (options, state) =>
  state.pending?.prompt.kind === "confirmOptional" ? options.find((a) => a.type === "decide" && a.perform === false) : undefined;

/** R369: the next time `id` would die this turn, it is recalled instead (Zhonya's shape). */
const shielded = (state: GameState, id: string): GameState =>
  execute(
    state,
    { op: "grantDeathShield", targetIndex: 0, instead: { op: "recall", targetIndex: 0 } },
    { controller: "p1", sourceId: id, targets: [id] },
  ).state;

const buffed = (state: GameState, ...ids: string[]): GameState => ({
  ...state,
  permanents: {
    ...state.permanents,
    ...Object.fromEntries(ids.map((id) => [id, { ...state.permanents[id]!, buffed: true as const }])),
  },
});
const hand = (state: GameState) => seatOf(state, "p1").hand;
const declined = (events: GameEvent[], cardId: string) => events.some((e) => e.type === "abilityDeclined" && e.cardId === cardId);

describe("Monastery of Hirana: when you conquer here, you may spend a buff to draw 1", () => {
  /** `mover` takes the open Monastery; `ally` waits in base. */
  const board = () =>
    makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [{ ...monasteryOfHirana, id: "bf-north" }, unit("mover"), unit("ally"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "mover" }, { cardId: "ally" }],
      battlefields: ["bf-north"],
    });
  const conquer = (state: GameState) => take(state, { type: "standardMove", playerId: "p1", cardId: "mover", destination: NORTH });

  it("one buff: it is spent without a question, and the card is drawn", () => {
    const done = settle(conquer(buffed(board(), "ally")), paying("ally"));
    expect(done.asked).toEqual(["confirmOptional"]);
    expect(done.state.permanents.ally?.buffed).not.toBe(true);
    expect(done.events.some((e) => e.type === "buffSpent" && e.cardId === "ally")).toBe(true);
    expect(hand(done.state)).toEqual(["d1"]);
  });
  it("two buffs: the controller says which is spent; neither is a target", () => {
    const done = settle(conquer(buffed(board(), "ally", "mover")), paying("mover"));
    expect(done.asked).toEqual(["confirmOptional", "chooseCost"]);
    expect(done.events.some((e) => e.type === "targetsChosen")).toBe(false);
    expect(done.state.permanents.mover?.buffed).not.toBe(true);
    expect(done.state.permanents.ally?.buffed).toBe(true);
    expect(hand(done.state)).toEqual(["d1"]);
  });
  it("no buff to spend: the ability is declined and nothing is drawn (R383.3.b.1)", () => {
    const done = settle(conquer(board()), paying());
    expect(declined(done.events, "bf-north")).toBe(true);
    expect(hand(done.state)).toEqual([]);
  });
  it("declining spends nothing", () => {
    const done = settle(conquer(buffed(board(), "ally")), no);
    expect(done.state.permanents.ally?.buffed).toBe(true);
    expect(hand(done.state)).toEqual([]);
  });
});

describe("Emperor's Dais (Vendetta errata): you may pay [1] and return a unit you control here to its owner's hand to play a Sand Soldier here", () => {
  /** `mover` (and `other`, moving with it) take the open Dais. */
  const board = () =>
    makeState({
      p1: { runePool: pool({ energy: 1 }) },
      cards: [{ ...emperorsDais, id: "bf-north" }, unit("mover"), unit("other")],
      permanents: [{ cardId: "mover" }, { cardId: "other" }],
      battlefields: ["bf-north"],
    });
  const conquer = (state: GameState, alsoMove: string[] = []) =>
    take(state, { type: "standardMove", playerId: "p1", cardId: "mover", destination: NORTH, alsoMove });
  const soldiers = (state: GameState) =>
    Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === "Sand Soldier");

  it("the return is a cost: paid as the trigger finalizes, before it resolves", () => {
    const offered = settle(conquer(board()), paying("mover"), "confirmOptional");
    const paid = take(offered.state, { type: "decide", playerId: "p1", perform: true });
    // Old wording ("... hand. If you do, play ..."): the unit went back only
    // as the ability resolved.
    expect(hand(paid.state)).toEqual(["mover"]);
    expect(paid.state.chain.some((item) => item.kind === "trigger" && item.sourceId === "bf-north")).toBe(true);
    const done = settle(paid);
    expect(soldiers(done.state).map((p) => p.location)).toEqual([NORTH]);
  });
  it("two units here: the controller says which goes back; neither is a target", () => {
    const done = settle(conquer(board(), ["other"]), paying("other"));
    expect(done.asked).toEqual(["confirmOptional", "chooseCost"]);
    expect(done.events.some((e) => e.type === "targetsChosen")).toBe(false);
    expect(hand(done.state)).toEqual(["other"]);
    expect(done.state.permanents.mover?.location).toEqual(NORTH);
    expect(soldiers(done.state)).toHaveLength(1);
  });
  it("declining returns nothing and plays no Sand Soldier", () => {
    const done = settle(conquer(board()), no);
    expect(hand(done.state)).toEqual([]);
    expect(soldiers(done.state)).toHaveLength(0);
  });
});

describe("Dusk Rose Lab: at the start of your Beginning Phase, you may kill a unit you control here to draw 1", () => {
  /** p1 controls the Lab with `here`; p2's turn is ending. */
  const board = (here: string[]) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2", "d3"] },
      cards: [{ ...duskRoseLab, id: "bf-north" }, unit("a"), unit("b"), unit("home"), unit("d1"), unit("d2"), unit("d3")],
      permanents: [...here.map((cardId) => ({ cardId, location: NORTH })), { cardId: "home" }],
      battlefields: [["bf-north", "p1"]],
    });
    return { ...base, turn: { player: "p2" as const, phase: "main" as const, number: 2 } };
  };
  const begin = (state: GameState) => take(state, { type: "endTurn", playerId: "p2" });

  it("one unit here: it is killed without a question, and the card is drawn", () => {
    const paid = settle(begin(board(["a"])), paying("a"));
    expect(paid.asked).toContain("confirmOptional");
    expect(paid.asked).not.toContain("chooseCost");
    expect(paid.asked).not.toContain("chooseTargets");
    expect(paid.state.permanents.a).toBeUndefined();
    // The Lab's draw and the Draw Phase's.
    expect(hand(paid.state)).toEqual(["d1", "d2"]);
  });
  it("two units here: the controller chooses which dies; a unit elsewhere is not offered", () => {
    const at = settle(begin(board(["a", "b"])), paying("b"), "chooseCost");
    expect(at.state.pending?.prompt).toMatchObject({ kind: "chooseCost", does: "kill", count: 1, legal: ["a", "b"] });
    // Named, not yet killed.
    expect(at.state.permanents.b).toBeDefined();
    const paid = take(at.state, { type: "decide", playerId: "p1", targets: ["b"] });
    // Killed as the cost is paid, with the ability still on the chain.
    expect(paid.state.permanents.b).toBeUndefined();
    expect(paid.state.chain.some((item) => item.kind === "trigger" && item.sourceId === "bf-north")).toBe(true);
    expect(hand(paid.state)).toEqual([]);
    const done = settle(paid);
    expect(done.state.permanents.a).toBeDefined();
    expect(hand(done.state)).toContain("d1");
  });
  it("R357.2.a: a death that a replacement turns into a recall is still a cost paid, so the card is drawn", () => {
    // Shielded once p1's turn has begun: the shield lasts only the turn.
    const offered = settle(begin(board(["a"])), paying("a"), "confirmOptional");
    const done = settle({ state: shielded(offered.state, "a"), events: [] }, paying("a"));
    expect(done.state.permanents.a).toBeDefined();
    expect(done.state.permanents.a?.location).toEqual({ kind: "base", player: "p1" });
    expect(hand(done.state)).toEqual(["d1", "d2"]);
  });
  it("no unit of yours here: the ability is declined", () => {
    const done = settle(begin(board([])), paying());
    expect(done.events.some((e) => e.type === "triggerResolved" && e.cardId === "bf-north")).toBe(false);
    expect(done.state.permanents.home).toBeDefined();
    expect(hand(done.state)).toEqual(["d1"]);
  });
});

describe("Bottled Constellation: you may kill 3 other friendly units and/or gear to score 1 point", () => {
  const board = (others: CardInstance[]) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["e1"] },
      cards: [{ ...bottledConstellation, id: "bc" }, unit("d1"), unit("d2"), unit("e1"), unit("foe"), ...others],
      permanents: [{ cardId: "bc" }, { cardId: "foe", controller: "p2" }, ...others.map((card) => ({ cardId: card.id }))],
    });
    return { ...base, turn: { player: "p2" as const, phase: "main" as const, number: 4 } };
  };
  const begin = (state: GameState) => take(state, { type: "endTurn", playerId: "p2" });
  const four = () => [unit("a"), unit("b"), unit("g", { type: "gear" }), unit("z")];

  it("exactly three others: they die without a question and the point is scored", () => {
    const done = settle(begin(board([unit("a"), unit("b"), unit("g", { type: "gear" })])), paying());
    expect(done.asked).not.toContain("chooseCost");
    expect(["a", "b", "g"].map((id) => done.state.permanents[id])).toEqual([undefined, undefined, undefined]);
    expect(done.state.permanents.bc).toBeDefined();
    expect(seatOf(done.state, "p1").points).toBe(1);
  });
  it("more than three: one answer names all three; itself and enemy units are never offered", () => {
    const at = settle(begin(board(four())), paying(), "chooseCost");
    const prompt = at.state.pending?.prompt;
    expect(prompt).toMatchObject({ kind: "chooseCost", does: "kill", count: 3 });
    expect(prompt !== undefined && "legal" in prompt ? [...prompt.legal].sort() : []).toEqual(["a", "b", "g", "z"]);
    // Every legal answer is a set of three: four ways to leave one out.
    const answers = legalActions(at.state, "p1");
    expect(answers).toHaveLength(4);
    expect(answers.every((a) => a.type === "decide" && a.targets?.length === 3)).toBe(true);
    expect(applyAction(at.state, { type: "decide", playerId: "p1", targets: ["a", "b"] })).toMatchObject({ ok: false, reason: "wrongTargetCount" });
    expect(applyAction(at.state, { type: "decide", playerId: "p1", targets: ["a", "b", "bc"] })).toMatchObject({ ok: false, reason: "invalidTarget" });
    expect(applyAction(at.state, { type: "decide", playerId: "p1", targets: ["a", "a", "b"] })).toMatchObject({ ok: false, reason: "invalidTarget" });
    const done = settle(at, paying("a", "g", "z"));
    expect(["a", "g", "z"].map((id) => done.state.permanents[id])).toEqual([undefined, undefined, undefined]);
    expect(done.state.permanents.b).toBeDefined();
    expect(seatOf(done.state, "p1").points).toBe(1);
  });
  it("only two others: the cost cannot be paid in part, so nobody dies and nothing is scored (R422.3's rule for a cost)", () => {
    const done = settle(begin(board([unit("a"), unit("b")])), paying());
    expect(declined(done.events, "bc")).toBe(true);
    expect(done.state.permanents.a).toBeDefined();
    expect(done.state.permanents.b).toBeDefined();
    expect(seatOf(done.state, "p1").points).toBe(0);
  });
  it("R357.2.a: one of the three deaths replaced, the cost is still paid and the point is scored", () => {
    const offered = settle(begin(board([unit("a"), unit("b"), unit("c")])), paying(), "confirmOptional");
    const done = settle({ state: shielded(offered.state, "b"), events: [] }, paying());
    expect(done.state.permanents.a).toBeUndefined();
    expect(done.state.permanents.b).toBeDefined();
    expect(done.state.permanents.c).toBeUndefined();
    expect(seatOf(done.state, "p1").points).toBe(1);
  });
});

describe("Super Mega Death Rocket!: when you conquer, you may discard 1 to return this from your trash to your hand", () => {
  const board = (cards: string[]) =>
    makeState({
      p1: { hand: cards, trash: ["smdr"] },
      cards: [{ ...superMegaDeathRocket, id: "smdr" }, unit("mover"), unit("h1"), unit("h2")],
      permanents: [{ cardId: "mover" }],
      battlefields: ["bf-north"],
    });
  const conquer = (state: GameState) => take(state, { type: "standardMove", playerId: "p1", cardId: "mover", destination: NORTH });

  it("the controller chooses the card to discard (R422.1.a), and the Rocket comes back", () => {
    const done = settle(conquer(board(["h1", "h2"])), paying("h2"));
    expect(done.asked).toEqual(["confirmOptional", "chooseCost"]);
    expect(hand(done.state)).toEqual(["h1", "smdr"]);
    expect(seatOf(done.state, "p1").trash).toEqual(["h2"]);
  });
  it("one card in hand: discarded without a question", () => {
    const done = settle(conquer(board(["h1"])), paying("h1"));
    expect(done.asked).toEqual(["confirmOptional"]);
    expect(hand(done.state)).toEqual(["smdr"]);
    expect(seatOf(done.state, "p1").trash).toEqual(["h1"]);
  });
  it("an empty hand: not offered, and it stays in the trash (R422.3)", () => {
    const done = settle(conquer(board([])), paying());
    expect(done.asked).toEqual([]);
    expect(hand(done.state)).toEqual([]);
    expect(seatOf(done.state, "p1").trash).toEqual(["smdr"]);
  });
  it("declining discards nothing", () => {
    const done = settle(conquer(board(["h1", "h2"])), no);
    expect(hand(done.state)).toEqual(["h1", "h2"]);
    expect(seatOf(done.state, "p1").trash).toEqual(["smdr"]);
  });
});
