import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { discardCost, draw } from "../src/builders.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { viewOf } from "../src/view.js";
import { deceiver } from "../src/decks/leblanc.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, unit } from "./fixtures.js";

/**
 * Deceiver (LeBlanc) — "When you conquer or hold, you may discard 1 and
 * exhaust me to play a ready Reflection unit token there. It becomes a copy of
 * another unit there. Give it [Temporary]."
 *
 * R383.3.b makes "discard 1 and exhaust me" the triggered ability's base
 * cost, R383.3.b.1 has it paid to finalize, and R422.1.a leaves *which* card
 * to the discarding player. A trigger is finalized by the engine, so that
 * choice is a `chooseCost` decision, asked after the ability's own choices
 * (R355 before R357). Until 2026-10-06 nothing could carry the choice and the
 * ability was declined every time it triggered.
 *
 * Counted as exercised only when it *resolves*: a trigger that reaches the
 * chain and is then declined for want of payment has done nothing.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };

const EXERCISED = new Set<string>();

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  for (const event of result.events) {
    if (event.type === "triggerResolved" && event.cardId === "dc") EXERCISED.add("Deceiver#0");
  }
  return { state: result.state, events: result.events };
}

type Prefer = (options: Action[], state: GameState) => Action | undefined;

/** Plays out answers and priority; `prefer` picks an answer where one is wanted. */
function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: Prefer = () => undefined,
  /** Stop, unanswered, at the first prompt of this kind. */
  stopAt?: string,
) {
  let state = from.state;
  const events = [...from.events];
  const asked: string[] = state.pending === null ? [] : [state.pending.prompt.kind];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (stopAt !== undefined && state.pending?.prompt.kind === stopAt) break;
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

/** Says yes, copies `copy`, and pays with `pay`. */
const using = (copy: string, pay: string): Prefer => (options, state) => {
  const kind = state.pending?.prompt.kind;
  if (kind === "confirmOptional") return options.find((a) => a.type === "decide" && a.perform === true);
  const want = kind === "chooseCost" ? pay : copy;
  return options.find((a) => a.type === "decide" && a.targets?.[0] === want);
};
const yes: Prefer = (options, state) =>
  state.pending?.prompt.kind === "confirmOptional" ? options.find((a) => a.type === "decide" && a.perform === true) : undefined;
const no: Prefer = (options, state) =>
  state.pending?.prompt.kind === "confirmOptional" ? options.find((a) => a.type === "decide" && a.perform === false) : undefined;

/** p1's Legend is Deceiver; `ally` and `twin` stand in base beside an open battlefield. */
function board(hand: string[], extra: Partial<GameState["players"]["p1"]> = {}, cards: CardInstance[] = []): GameState {
  return makeState({
    p1: { legend: "dc", hand, ...extra },
    cards: [
      { ...deceiver, id: "dc" },
      unit("ally", { name: "Ally", might: 2 }),
      unit("twin", { name: "Twin", might: 5, tags: ["Noxus"] }),
      unit("h1"),
      unit("h2"),
      unit("h3"),
      ...cards,
    ],
    permanents: [{ cardId: "ally" }, { cardId: "twin" }],
    battlefields: ["bf-north"],
  });
}

/** Both units take the open battlefield together: a conquest (R144.3, R470). */
const conquer = (state: GameState) =>
  take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH, alsoMove: ["twin"] });

/** p1 holds bf-north with both units as p2's turn ends. */
function holding(hand: string[]): { state: GameState; events: GameEvent[] } {
  const base = makeState({
    p1: { legend: "dc", hand, mainDeck: ["d1", "d2"] },
    cards: [
      { ...deceiver, id: "dc" },
      unit("ally", { name: "Ally", might: 2 }),
      unit("twin", { name: "Twin", might: 5, tags: ["Noxus"] }),
      unit("h1"),
      unit("h2"),
      unit("d1"),
      unit("d2"),
    ],
    permanents: [
      { cardId: "ally", location: NORTH },
      { cardId: "twin", location: NORTH },
    ],
    battlefields: [["bf-north", "p1"]],
  });
  return take({ ...base, turn: { player: "p2", phase: "main", number: 2 } }, { type: "endTurn", playerId: "p2" });
}

const reflections = (state: GameState) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.isToken === true);

/** The token is ready, at the battlefield, a copy of `of`, and [Temporary]. */
function expectReflection(state: GameState, of: string): void {
  const tokens = reflections(state);
  expect(tokens).toHaveLength(1);
  const token = tokens[0]!;
  expect(token.location).toEqual(NORTH);
  expect(token.exhausted).toBe(false);
  expect(token.controller).toBe("p1");
  // R477.1.b — the copy: the chosen unit's Might, through the layers.
  expect(mightOf(state, token.cardId)).toBe(mightOf(state, of));
  expect(
    state.modifiers.some(
      (m) => m.targetId === token.cardId && m.modification.op === "copyOf" && m.modification.sourceId === of,
    ),
  ).toBe(true);
  expect(keywordsOf(state, token.cardId)).toContain("temporary");
}

describe("Deceiver: discard 1 and exhaust me to play a Reflection there", () => {
  it("on a conquest: asks which card to discard, then plays the copy (R383.3.b, R422.1.a)", () => {
    const done = settle(conquer(board(["h1", "h2", "h3"])), using("twin", "h2"));
    // R355 before R357: the "may", the unit to copy, then the cost.
    expect(done.asked).toEqual(["confirmOptional", "chooseTargets", "chooseCost"]);
    expectReflection(done.state, "twin");
    expect(seatOf(done.state, "p1").hand).toEqual(["h1", "h3"]);
    expect(seatOf(done.state, "p1").trash).toEqual(["h2"]);
    expect(seatOf(done.state, "p1").legendExhausted).toBe(true);
    expect(done.events.some((e) => e.type === "cardDiscarded" && e.cardId === "h2")).toBe(true);
    expect(done.events.some((e) => e.type === "abilityDeclined")).toBe(false);
  });

  it("on a hold: the same, at the battlefield held", () => {
    const done = settle(holding(["h1", "h2"]), using("ally", "h1"));
    expect(done.asked.filter((kind) => kind !== "mulligan")).toContain("chooseCost");
    expectReflection(done.state, "ally");
    expect(seatOf(done.state, "p1").trash).toEqual(["h1"]);
    expect(seatOf(done.state, "p1").hand).toContain("h2");
    expect(seatOf(done.state, "p1").legendExhausted).toBe(true);
  });

  it("the cost is paid as the ability finalizes, before it resolves (R383.3.b.1)", () => {
    let step: { state: GameState; events: GameEvent[] } = settle(conquer(board(["h1", "h2"])), undefined, "confirmOptional");
    const answer = (pick: (a: Action) => boolean) => {
      const action = legalActions(step.state, "p1").find(pick);
      if (action === undefined) throw new Error("no such answer");
      step = take(step.state, action);
    };
    answer((a) => a.type === "decide" && a.perform === true);
    answer((a) => a.type === "decide" && a.targets?.[0] === "twin");
    // Asked, and nothing paid yet.
    expect(step.state.pending?.prompt).toMatchObject({ kind: "chooseCost", does: "discard", count: 1, legal: ["h1", "h2"] });
    expect(seatOf(step.state, "p1").hand).toEqual(["h1", "h2"]);
    expect(seatOf(step.state, "p1").legendExhausted).not.toBe(true);
    answer((a) => a.type === "decide" && a.targets?.[0] === "h1");
    // Paid, with the ability still on the chain.
    expect(step.state.chain).toHaveLength(1);
    expect(seatOf(step.state, "p1").trash).toEqual(["h1"]);
    expect(seatOf(step.state, "p1").legendExhausted).toBe(true);
    expect(reflections(step.state)).toHaveLength(0);
  });

  it("`legalActions` offers each card in hand, and nothing else is accepted", () => {
    const state = settle(conquer(board(["h1", "h2", "h3"])), using("twin", ""), "chooseCost").state;
    expect(state.pending?.prompt.kind).toBe("chooseCost");
    expect(legalActions(state, "p1")).toEqual([
      { type: "decide", playerId: "p1", targets: ["h1"] },
      { type: "decide", playerId: "p1", targets: ["h2"] },
      { type: "decide", playerId: "p1", targets: ["h3"] },
    ]);
    expect(legalActions(state, "p2")).toEqual([]);
    expect(applyAction(state, { type: "decide", playerId: "p1", targets: [] })).toMatchObject({ ok: false, reason: "wrongTargetCount" });
    expect(applyAction(state, { type: "decide", playerId: "p1", targets: ["h1", "h2"] })).toMatchObject({ ok: false, reason: "wrongTargetCount" });
    expect(applyAction(state, { type: "decide", playerId: "p1", targets: ["twin"] })).toMatchObject({ ok: false, reason: "invalidTarget" });
    expect(applyAction(state, { type: "decide", playerId: "p2", targets: ["h1"] })).toMatchObject({ ok: false, reason: "notYourDecision" });
    expect(applyAction(state, { type: "passPriority", playerId: "p1" })).toMatchObject({ ok: false, reason: "decisionPending" });
  });

  it("the pause is data: it survives JSON, and the opponent is not shown the hand", () => {
    const state = settle(conquer(board(["h1", "h2"])), using("ally", ""), "chooseCost").state;
    const revived = JSON.parse(JSON.stringify(state)) as GameState;
    expect(revived).toEqual(state);
    const answer: Action = { type: "decide", playerId: "p1", targets: ["h2"] };
    const a = applyAction(state, answer);
    const b = applyAction(revived, answer);
    expect(a.ok && b.ok && JSON.stringify(a.state) === JSON.stringify(b.state)).toBe(true);
    // R422.1.a's "may use Private Information": the options are the hand.
    const theirs = viewOf(state, "p2").pending?.prompt;
    expect(theirs?.kind).toBe("chooseCost");
    expect(theirs !== undefined && "legal" in theirs ? theirs.legal.some((id) => id === "h1" || id === "h2") : true).toBe(false);
  });

  it("with exactly one card in hand there is nothing to ask: it is discarded", () => {
    const done = settle(conquer(board(["h1"])), using("twin", "h1"));
    expect(done.asked).toEqual(["confirmOptional", "chooseTargets"]);
    expectReflection(done.state, "twin");
    expect(seatOf(done.state, "p1").hand).toEqual([]);
    expect(seatOf(done.state, "p1").trash).toEqual(["h1"]);
    expect(seatOf(done.state, "p1").legendExhausted).toBe(true);
  });

  it("declining the 'may' pays nothing and plays nothing (R383.3.a.2)", () => {
    const done = settle(conquer(board(["h1", "h2"])), no);
    expect(done.asked).toEqual(["confirmOptional"]);
    expect(reflections(done.state)).toHaveLength(0);
    expect(seatOf(done.state, "p1").hand).toEqual(["h1", "h2"]);
    expect(seatOf(done.state, "p1").legendExhausted).not.toBe(true);
  });

  it("an empty hand cannot pay: the ability is declined, the Legend stays ready (R422.3)", () => {
    const done = settle(conquer(board([])), yes);
    expect(done.asked).not.toContain("chooseCost");
    expect(done.events.some((e) => e.type === "abilityDeclined" && e.cardId === "dc")).toBe(true);
    expect(done.events.some((e) => e.type === "triggerResolved" && e.cardId === "dc")).toBe(false);
    expect(reflections(done.state)).toHaveLength(0);
    expect(seatOf(done.state, "p1").legendExhausted).not.toBe(true);
  });

  it("an exhausted Legend cannot pay: declined without asking, and no card is discarded (R414.1.b)", () => {
    const done = settle(conquer(board(["h1", "h2"], { legendExhausted: true })), yes);
    expect(done.asked).not.toContain("chooseCost");
    expect(done.events.some((e) => e.type === "abilityDeclined" && e.cardId === "dc")).toBe(true);
    expect(reflections(done.state)).toHaveLength(0);
    expect(seatOf(done.state, "p1").hand).toEqual(["h1", "h2"]);
    expect(seatOf(done.state, "p1").trash).toEqual([]);
  });

  it("the discard is a discard: a card's 'when I am discarded' sees it (R422.1.b)", () => {
    const keepsake = unit("keepsake", {
      abilities: [{ kind: "triggered", trigger: { on: "cardDiscarded", subject: "self" }, effect: draw(1) }],
    });
    const state = board(["h1", "keepsake"], { mainDeck: ["d1"] }, [keepsake, unit("d1")]);
    const done = settle(conquer(state), using("twin", "keepsake"));
    expect(seatOf(done.state, "p1").trash).toEqual(["keepsake"]);
    expect(seatOf(done.state, "p1").hand).toEqual(["h1", "d1"]);
    expectReflection(done.state, "twin");
  });
});

describe("a triggered ability's choosing cost, in general", () => {
  /** "When you play me, you may [cost] to draw 1." */
  const payer = (costs: NonNullable<Extract<CardInstance["abilities"][number], { kind: "triggered" }>["costs"]>): CardInstance =>
    unit("payer", {
      abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, optional: true, costs, effect: draw(1) }],
    });
  const played = (card: CardInstance, hand: string[], permanents: string[] = []) =>
    take(
      makeState({
        p1: { hand: ["payer", ...hand], mainDeck: ["d1", "d2"] },
        cards: [card, unit("a"), unit("b"), unit("c"), unit("h1"), unit("h2"), unit("h3"), unit("d1"), unit("d2")],
        permanents: permanents.map((cardId) => ({ cardId })),
      }),
      { type: "playUnitFromHand", playerId: "p1", cardId: "payer", destination: { kind: "base", player: "p1" } },
    );
  const picking = (...ids: string[]): Prefer => (options, state) => {
    if (state.pending?.prompt.kind === "confirmOptional") return options.find((a) => a.type === "decide" && a.perform === true);
    return options.find((a) => a.type === "decide" && JSON.stringify(a.targets) === JSON.stringify(ids));
  };

  it("kill: the chosen unit dies as the cost is paid, and the other is left alone", () => {
    const card = payer([{ kind: "chosen", does: "kill", from: { type: "unit", controller: "friendly", excludeSource: true }, count: 1 }]);
    const done = settle(played(card, [], ["a", "b"]), picking("b"));
    expect(done.asked).toContain("chooseCost");
    expect(done.state.permanents.b).toBeUndefined();
    expect(done.state.permanents.a).toBeDefined();
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
  });

  it("a count above one is answered with exactly that many (R422.3)", () => {
    const done = settle(played(payer([discardCost(2)]), ["h1", "h2", "h3"]), picking("h1", "h3"));
    expect(seatOf(done.state, "p1").trash).toEqual(["h1", "h3"]);
    expect(seatOf(done.state, "p1").hand).toEqual(["h2", "d1"]);
  });

  it("too few to pay with declines the ability rather than paying part of it", () => {
    const done = settle(played(payer([discardCost(2)]), ["h1"]), picking());
    expect(done.events.some((e) => e.type === "abilityDeclined" && e.cardId === "payer")).toBe(true);
    expect(seatOf(done.state, "p1").hand).toEqual(["h1"]);
  });

  it("'any number' may be answered with none (R355.13)", () => {
    const card = payer([{ kind: "chosen", does: "exhaust", from: { type: "unit", controller: "friendly", excludeSource: true }, count: "any" }]);
    const none = settle(played(card, [], ["a", "b"]), picking());
    expect(none.state.permanents.a?.exhausted).toBe(false);
    expect(seatOf(none.state, "p1").hand).toEqual(["d1"]);
    const both = settle(played(card, [], ["a", "b"]), picking("a", "b"));
    expect(both.state.permanents.a?.exhausted).toBe(true);
    expect(both.state.permanents.b?.exhausted).toBe(true);
  });

  it("two choosing costs are asked in printed order and paid together", () => {
    const card = payer([
      { kind: "chosen", does: "kill", from: { type: "unit", controller: "friendly", excludeSource: true }, count: 1 },
      discardCost(),
    ]);
    let step = played(card, ["h1", "h2"], ["a", "b"]);
    step = take(step.state, { type: "decide", playerId: "p1", perform: true });
    expect(step.state.pending?.prompt).toMatchObject({ kind: "chooseCost", does: "kill" });
    step = take(step.state, { type: "decide", playerId: "p1", targets: ["a"] });
    // The kill has been named but not performed: the cost is paid whole.
    expect(step.state.pending?.prompt).toMatchObject({ kind: "chooseCost", does: "discard" });
    expect(step.state.permanents.a).toBeDefined();
    step = take(step.state, { type: "decide", playerId: "p1", targets: ["h2"] });
    expect(step.state.permanents.a).toBeUndefined();
    expect(seatOf(step.state, "p1").trash).toContain("h2");
  });
});

describe("the ledger", () => {
  it("matches what this file resolved", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["deceiver"] ?? [])].sort());
  });
});
