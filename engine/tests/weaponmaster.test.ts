import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { attachSelf, dealDamage } from "../src/builders.js";
import { FREE } from "../src/cost.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { seatOf } from "../src/state.js";
import type { CardInstance, Cost, GameState } from "../src/state.js";
import { boneshiver } from "../src/decks/body-sfd.js";
import { brutalizer, doransShield } from "../src/decks/calm-sfd.js";
import { lucianMerciless } from "../src/decks/champions.js";
import { emperorOfTheSands } from "../src/decks/legends.js";
import { bladeOfTheRuinedKing } from "../src/decks/order-sfd.js";
import { shepherdsHeirloom } from "../src/decks/order-unl.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

/** A gear whose Equip ability costs `equipCost`, worth +2 Might attached. */
function gear(id: string, equipCost: Partial<Cost>): CardInstance {
  return {
    id,
    name: id,
    type: "gear",
    cost: { ...FREE, energy: 1 },
    keywords: [],
    // R150 — "Gear can have the Equipment tag", and R821.1.c chooses by it.
    tags: ["Equipment"],
    abilities: [
      {
        kind: "activated",
        timing: "default",
        costs: [{ kind: "pay", cost: { ...FREE, ...equipCost } }],
        effect: attachSelf(),
        targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      },
    ],
    attachment: { mightBonus: 2, keywords: [] },
  };
}

/** Jax, Unrelenting — "[Weaponmaster]". */
const jax: CardInstance = unit("jax", {
  might: 3,
  keywords: ["weaponmaster"],
});

function board(
  equipCost: Partial<Cost>,
  options: { energy?: number; gearOnBoard?: boolean } = {},
): GameState {
  const sword = gear("sword", equipCost);
  return makeState({
    p1: {
      hand: ["jax"],
      mainDeck: ["a"],
      runePool: pool({ energy: options.energy ?? 9, universalPower: 4 }),
    },
    p2: { mainDeck: ["b"] },
    cards: [jax, sword, unit("a"), unit("b")],
    permanents:
      options.gearOnBoard === false
        ? []
        : [{ cardId: "sword", controller: "p1" }],
  });
}

const PLAY: Action = { type: "playUnitFromHand", playerId: "p1", cardId: "jax" };

/** Answer the "you may" (R383.3.a), then the choice, then let it resolve. */
function equipping(
  state: GameState,
  answers: Action[] = [
    { type: "decide", playerId: "p1", perform: true },
    { type: "decide", playerId: "p1", targets: ["sword"] },
  ],
): GameState {
  let current = state;
  for (const action of [
    PLAY,
    ...answers,
    { type: "passPriority", playerId: "p1" },
    { type: "passPriority", playerId: "p2" },
  ] as Action[]) {
    const result = applyAction(current, action);
    if (!result.ok) throw new Error(`rejected: ${result.reason}`);
    current = result.state;
  }
  return current;
}

/**
 * R821.1.c — "When you play me, you may choose a Card you control with the
 * Equipment tag … Pay the cost of its Equip ability, reduced by [A], to attach
 * it to this unit."
 */
describe("[Weaponmaster] (R821)", () => {
  it("expands into an optional play trigger that chooses a gear", () => {
    const state = makeState({
      cards: [jax],
      permanents: [{ cardId: "jax", controller: "p1" }],
    });

    expect(abilitiesOf(state, "jax")).toEqual([
      {
        kind: "triggered",
        trigger: { on: "unitPlayed", subject: "self" },
        optional: true,
        targeting: {
          filters: [{ type: "gear", controller: "friendly", tag: "Equipment" }],
        },
        effect: {
          op: "equipChosen",
          targetIndex: 0,
          reduce: { energy: 0, power: {}, anyPower: 1 },
        },
      },
    ]);
  });

  it("attaches the chosen gear to the unit that played", () => {
    const after = equipping(board({ energy: 1, anyPower: 1 }));

    expect(after.permanents.sword?.attachedTo).toBe("jax");
    // R477.3.d — the Might Bonus now applies.
    expect(mightOf(after, "jax")).toBe(5);
  });

  /** R821.1.c — the Equip cost is paid "reduced by [A]". */
  it("takes one [A] off the Equip cost", () => {
    const before = board({ energy: 1, anyPower: 1 });
    const after = equipping(before);

    // The gear cost [1][A]; only the [1] came out of the pool.
    const paid = seatOf(after, "p1").runePool.buckets[0]!;
    expect(paid.energy).toBe(8);
    expect(paid.universalPower).toBe(4);
  });

  /**
   * R821.1.c.3 — "If the chosen card's Equip cost does not contain [A], it can
   * still be paid, but will not be reduced." [A] is Power of any Domain
   * (R135.2.e.5): a cost of Energy alone has none, and the reduction does not
   * eat something else.
   */
  it("pays an Equip cost with no Power in it in full", () => {
    const after = equipping(board({ energy: 2 }));

    expect(after.permanents.sword?.attachedTo).toBe("jax");
    expect(seatOf(after, "p1").runePool.buckets[0]!.energy).toBe(7);
  });

  /**
   * R135.2.e.5 — [A] is "Power of any Domain", so "reduced by [A]" comes off
   * a Domain's Power as R356.4.f.1's example takes "[A] less" off a [C] cost.
   */
  it("takes the [A] off a Domain's Power: [Equip] [Calm] costs nothing", () => {
    const state = board({ power: { calm: 1 } });
    const after = equipping(state);

    expect(after.permanents.sword?.attachedTo).toBe("jax");
    expect(seatOf(after, "p1").runePool).toEqual(seatOf(state, "p1").runePool);
  });

  /**
   * R821.1.c.5 — "If the chosen card's Equip cost can't be paid … it stays in
   * its current location, Attached to anything it was already Attached to."
   * Not a rejection: the player is asked (and may add resources, R444.2.c),
   * and a "pay" that can't be met does nothing.
   */
  it("does nothing when the Equip cost cannot be paid", () => {
    const asked = equipping(board({ energy: 5 }, { energy: 2 }));
    expect(asked.pending?.prompt).toEqual({ kind: "chooseOne", legal: ["pay", "skip"], mayFund: true });
    const answered = applyAction(asked, { type: "decide", playerId: "p1", targets: ["pay"] });
    if (!answered.ok) throw new Error(answered.reason);
    const after = answered.state;

    expect(answered.events.some((e) => e.type === "abilityDeclined")).toBe(true);
    expect(after.permanents.sword?.attachedTo).toBeUndefined();
    expect(mightOf(after, "jax")).toBe(3);
    expect(seatOf(after, "p1").runePool.buckets[0]!.energy).toBe(2);
  });

  /** R821.1.c.4 — "If the chosen card doesn't have an Equip cost, it can't be paid." */
  it("does nothing with a gear that has no Equip ability", () => {
    const inert: CardInstance = {
      id: "sword",
      name: "sword",
      type: "gear",
      cost: { ...FREE, energy: 1 },
      keywords: [],
      tags: ["Equipment"],
      abilities: [
        { kind: "activated", timing: "default", costs: [], effect: dealDamage(1) },
      ],
      attachment: { mightBonus: 2, keywords: [] },
    };
    const state = makeState({
      p1: { hand: ["jax"], mainDeck: ["a"], runePool: pool({ energy: 9 }) },
      p2: { mainDeck: ["b"] },
      cards: [jax, inert, unit("a"), unit("b")],
      permanents: [{ cardId: "sword", controller: "p1" }],
    });

    const after = equipping(state);
    expect(after.permanents.sword?.attachedTo).toBeUndefined();
  });

  /** R383.3.a — "you may" is answered before anything is chosen. */
  it("can be declined outright", () => {
    let current = board({ energy: 1, anyPower: 1 });
    for (const action of [
      PLAY,
      { type: "decide", playerId: "p1", perform: false },
    ] as Action[]) {
      const result = applyAction(current, action);
      if (!result.ok) throw new Error(`rejected: ${result.reason}`);
      current = result.state;
    }

    expect(current.chain).toEqual([]);
    expect(current.permanents.sword?.attachedTo).toBeUndefined();
    // Declining costs nothing — and Jax himself is free in this fixture, so
    // the pool is untouched.
    expect(seatOf(current, "p1").runePool.buckets[0]!.energy).toBe(9);
  });

  /**
   * R355.8 — with no Equipment to choose, the trigger has no valid choice and
   * comes back off the chain rather than deadlocking.
   */
  it("leaves the game playable with no gear on the board", () => {
    const result = applyAction(
      board({ energy: 1 }, { gearOnBoard: false }),
      PLAY,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(legalActions(result.state, "p1").length).toBeGreaterThan(0);
  });

  /**
   * R821.1.b — "regardless of the usual timing of the Equip ability". The
   * gear's own [Equip] is an activated ability at default timing; this pays it
   * from inside a play trigger, so the timing never comes up.
   */
  it("equips without activating the Equip ability (R821.1.c.6)", () => {
    const after = equipping(board({ energy: 1, anyPower: 1 }));

    // Nothing was put on the chain by the gear: the trigger did it directly.
    expect(after.chain).toEqual([]);
    expect(after.permanents.sword?.attachedTo).toBe("jax");
  });
});

// ---------------------------------------------------------------------------
// Paying the Equip cost as the play effect resolves (R821.1.c), with the real
// cards: found in matches where an Azir deck's Sand Soldiers said yes, chose
// an Equipment, and nothing attached.
// ---------------------------------------------------------------------------

type Step = { state: GameState; events: GameEvent[]; prompts: string[] };

function act(from: Step | GameState, action: Action): Step {
  const before: Step = "prompts" in from ? from : { state: from, events: [], prompts: [] };
  const result = applyAction(before.state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: [...before.events, ...result.events], prompts: before.prompts };
}

/** Plays out answers and priority. `prefer` picks an answer; the first legal one otherwise. */
function settle(from: Step, prefer: (options: Action[], state: GameState) => Action | "stop" | undefined): Step {
  let step = from;
  for (let guard = 0; guard < 60; guard += 1) {
    const state = step.state;
    let next: Action | "stop" | undefined;
    if (state.pending !== null) {
      const prompt = state.pending.prompt;
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options, state) ?? options[0];
      if (next === "stop") break;
      step = { ...step, prompts: [...step.prompts, prompt.kind === "chooseOne" ? `chooseOne:${prompt.legal.join("/")}` : prompt.kind] };
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    }
    if (next === undefined || next === "stop") break;
    step = act(step, next);
  }
  return step;
}

/** Yes to the "you may", `gearId` as the Equipment, and `answer` ("pay" unless told) where asked to pay. */
const equip = (gearId: string, answer: "pay" | "skip" = "pay") => (options: Action[]): Action | undefined =>
  options.find((a) => a.type === "decide" && a.perform === true) ??
  options.find((a) => a.type === "decide" && a.targets?.[0] === gearId) ??
  options.find((a) => a.type === "decide" && a.targets?.[0] === answer);

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const soldierOf = (state: GameState): string =>
  Object.keys(state.permanents).find((id) => state.cards[id]?.name === "Sand Soldier")!;
const declined = (events: GameEvent[]) => events.filter((e) => e.type === "abilityDeclined");
const costsPaid = (events: GameEvent[], cardId: string) =>
  events.filter((e): e is Extract<GameEvent, { type: "costPaid" }> => e.type === "costPaid" && e.cardId === cardId);
const inBase = (cardId: string) => ({ cardId, controller: "p1" as const, exhausted: false, location: { kind: "base" as const, player: "p1" as const }, damage: 0 });

describe("[Weaponmaster] pays the Equip cost as it resolves (R821.1.c)", () => {
  /**
   * Azir's board: Emperor of the Sands as the Legend, `gear` unattached in
   * base, two Calm runes ready. An Equipment counts as played this turn, so
   * the Legend's ability may be used; its own [1] is all the pool holds.
   */
  function azir(gearCard: CardInstance, options: { runes?: number; xp?: number } = {}): GameState {
    const runeIds = Array.from({ length: options.runes ?? 2 }, (_, i) => `rune${i + 1}`);
    const base = makeState({
      p1: { legend: "azir", runes: runeIds, runePool: pool({ energy: 1 }), xp: options.xp ?? 0 },
      cards: [as(emperorOfTheSands, "azir"), as(gearCard, "gear"), ...runeIds.map((id) => runeCard(id, "calm"))],
      permanents: [{ cardId: "gear", controller: "p1" }],
    });
    return {
      ...base,
      runes: Object.fromEntries(runeIds.map((id) => [id, { cardId: id, domain: "calm" as const, exhausted: false }])),
      playedThisTurn: { ...base.playedThisTurn, p1: ["gear"] },
    };
  }
  const soldier = (state: GameState): Step =>
    act(state, { type: "activateAbility", playerId: "p1", sourceId: "azir", abilityIndex: 1 });
  const readyRunes = (state: GameState) => Object.values(state.runes).filter((r) => !r.exhausted).length;

  it("Brutalizer: [Equip] [Calm] less [A] is nothing, so it attaches with an empty pool and no rune touched", () => {
    const done = settle(soldier(azir(brutalizer)), equip("gear"));
    const id = soldierOf(done.state);

    expect(done.state.permanents.gear?.attachedTo).toBe(id);
    // 2 printed, +1 for the Equipment, +2 for "attached to me this turn".
    expect(mightOf(done.state, id)).toBe(5);
    expect(seatOf(done.state, "p1").runes).toHaveLength(2);
    expect(readyRunes(done.state)).toBe(2);
    expect(costsPaid(done.events, "gear").map((e) => e.cost)).toEqual([{ energy: 0, power: { calm: 0 }, anyPower: 0 }]);
    // A cost of nothing needs no question about paying it.
    expect(done.prompts).toEqual(["confirmOptional", "chooseTargets"]);
  });

  it("Doran's Shield: the same, and the Sand Soldier has its [Tank]", () => {
    const done = settle(soldier(azir(doransShield)), equip("gear"));
    const id = soldierOf(done.state);

    expect(done.state.permanents.gear?.attachedTo).toBe(id);
    expect(mightOf(done.state, id)).toBe(3);
    expect(keywordsOf(done.state, id)).toContain("tank");
    expect(seatOf(done.state, "p1").runes).toHaveLength(2);
    expect(readyRunes(done.state)).toBe(2);
  });

  it("Boneshiver: [1][Body] less [A] is [1], asked for with the pool empty and paid by a rune", () => {
    const done = settle(soldier(azir(boneshiver)), equip("gear"));
    const id = soldierOf(done.state);

    expect(done.prompts).toEqual(["confirmOptional", "chooseTargets", "chooseOne:pay/skip"]);
    expect(done.state.permanents.gear?.attachedTo).toBe(id);
    expect(mightOf(done.state, id)).toBe(4);
    // One rune exhausted for the [1]; none recycled, because the [Body] is gone.
    expect(seatOf(done.state, "p1").runes).toHaveLength(2);
    expect(readyRunes(done.state)).toBe(1);
    expect(costsPaid(done.events, "gear").map((e) => e.cost)).toEqual([{ energy: 1, power: { body: 0 }, anyPower: 0 }]);
  });

  it("the question lets the player exhaust the rune of their choice first (R357.1.a, R444.2.c)", () => {
    const asked = settle(soldier(azir(boneshiver)), (options, state) =>
      state.pending?.prompt.kind === "chooseOne" ? "stop" : equip("gear")(options),
    );
    expect(asked.state.pending?.prompt).toEqual({ kind: "chooseOne", legal: ["pay", "skip"], mayFund: true });

    const tapped = act(asked, { type: "activateAbility", playerId: "p1", sourceId: "rune2", abilityIndex: 0 });
    const done = settle(act(tapped, { type: "decide", playerId: "p1", targets: ["pay"] }), equip("gear"));

    expect(done.state.permanents.gear?.attachedTo).toBe(soldierOf(done.state));
    expect(done.state.runes.rune1?.exhausted).toBe(false);
    expect(done.state.runes.rune2?.exhausted).toBe(true);
  });

  it("'skip' leaves the Equipment where it was and spends nothing (R821.1.c.5)", () => {
    const done = settle(soldier(azir(boneshiver)), equip("gear", "skip"));

    expect(done.state.permanents.gear?.attachedTo).toBeUndefined();
    expect(done.state.permanents.gear?.location).toEqual({ kind: "base", player: "p1" });
    expect(readyRunes(done.state)).toBe(2);
    expect(declined(done.events)).toEqual([]);
  });

  it("unaffordable: with no rune to pay the [1], everything stays where it was (R821.1.c.5)", () => {
    const start = soldier(azir(boneshiver, { runes: 0 }));
    const done = settle(start, equip("gear"));
    const id = soldierOf(done.state);

    expect(done.state.permanents.gear?.attachedTo).toBeUndefined();
    expect(done.state.permanents.gear?.location).toEqual({ kind: "base", player: "p1" });
    expect(mightOf(done.state, id)).toBe(2);
    expect(costsPaid(done.events, "gear")).toEqual([]);
    expect(seatOf(done.state, "p1").runePool).toEqual(seatOf(start.state, "p1").runePool);
    expect(declined(done.events)).toEqual([{ type: "abilityDeclined", playerId: "p1", cardId: id }]);
    expect(done.state.pending).toBeNull();
    expect(done.state.chain).toEqual([]);
  });

  it("Shepherd's Heirloom: 'Spend 1 XP' is the Equip cost and is paid (R821.1.c.2); it has no [A] to reduce (R821.1.c.3)", () => {
    const done = settle(soldier(azir(shepherdsHeirloom, { xp: 2 })), equip("gear"));
    const id = soldierOf(done.state);

    expect(done.state.permanents.gear?.attachedTo).toBe(id);
    expect(mightOf(done.state, id)).toBe(4);
    expect(seatOf(done.state, "p1").xp).toBe(1);
    expect(readyRunes(done.state)).toBe(2);
    expect(done.prompts).toEqual(["confirmOptional", "chooseTargets"]);
  });

  it("Shepherd's Heirloom with no XP: not attached, nothing asked, nothing spent", () => {
    const done = settle(soldier(azir(shepherdsHeirloom, { xp: 0 })), equip("gear"));

    expect(done.state.permanents.gear?.attachedTo).toBeUndefined();
    expect(seatOf(done.state, "p1").xp).toBe(0);
    expect(done.prompts).toEqual(["confirmOptional", "chooseTargets"]);
    expect(declined(done.events)).toHaveLength(1);
  });

  it("Blade of the Ruined King: [Order] less [A], and 'Kill a friendly unit' is chosen and paid, never with the unit being equipped", () => {
    const state = azir(bladeOfTheRuinedKing);
    const withFodder: GameState = {
      ...state,
      cards: { ...state.cards, f1: unit("f1"), f2: unit("f2") },
      permanents: { ...state.permanents, f1: inBase("f1"), f2: inBase("f2") },
    };
    let offered: string[] = [];
    const done = settle(soldier(withFodder), (options, at) => {
      if (at.pending?.prompt.kind === "chooseFromRevealed") {
        offered = options.map((a) => (a.type === "decide" ? (a.targets?.[0] ?? "") : ""));
        return options.find((a) => a.type === "decide" && a.targets?.[0] === "f2");
      }
      return equip("gear")(options);
    });
    const id = soldierOf(done.state);

    expect(offered.sort()).toEqual(["f1", "f2"]);
    expect(done.state.permanents.f2).toBeUndefined();
    expect(done.state.permanents.f1).toBeDefined();
    expect(done.state.permanents.gear?.attachedTo).toBe(id);
    expect(mightOf(done.state, id)).toBe(6);
    expect(seatOf(done.state, "p1").runes).toHaveLength(2);
  });

  it("Blade of the Ruined King with no other friendly unit can't be paid, and the Sand Soldier is not killed for it", () => {
    const done = settle(soldier(azir(bladeOfTheRuinedKing)), equip("gear"));

    expect(soldierOf(done.state)).toBeDefined();
    expect(done.state.permanents.gear?.attachedTo).toBeUndefined();
    expect(declined(done.events)).toHaveLength(1);
  });

  it("an Equipment attached to another unit moves over, and an Equip cost with no Power is paid in full", () => {
    const state = azir(gear("plain", { energy: 1 }));
    const held: GameState = {
      ...state,
      cards: { ...state.cards, holder: unit("holder", { might: 1 }) },
      permanents: { ...state.permanents, holder: inBase("holder"), gear: { ...state.permanents.gear!, attachedTo: "holder" } },
    };
    const done = settle(soldier(held), equip("gear"));
    const id = soldierOf(done.state);

    expect(done.state.permanents.gear?.attachedTo).toBe(id);
    expect(mightOf(done.state, "holder")).toBe(1);
    // R821.1.c.3 — [1] has no [A] in it: one rune pays it, unreduced.
    expect(readyRunes(done.state)).toBe(1);
  });
});

describe("printed [Weaponmaster] behaves the same: Lucian, Merciless", () => {
  /** Lucian in hand with exactly his [3] in the pool; `gear` unattached in base; Body runes. */
  function lucian(gearCard: CardInstance, runes = 2): GameState {
    const runeIds = Array.from({ length: runes }, (_, i) => `rune${i + 1}`);
    const base = makeState({
      p1: { hand: ["lucian"], runes: runeIds, runePool: pool({ energy: 3 }) },
      cards: [as(lucianMerciless, "lucian"), as(gearCard, "gear"), ...runeIds.map((id) => runeCard(id, "body"))],
      permanents: [{ cardId: "gear", controller: "p1" }],
    });
    return { ...base, runes: Object.fromEntries(runeIds.map((id) => [id, { cardId: id, domain: "body" as const, exhausted: false }])) };
  }
  const played = (state: GameState): Step => act(state, { type: "playUnitFromHand", playerId: "p1", cardId: "lucian" });

  it("Brutalizer attaches for nothing, with the pool empty", () => {
    const done = settle(played(lucian(brutalizer)), equip("gear"));

    expect(done.state.permanents.gear?.attachedTo).toBe("lucian");
    expect(mightOf(done.state, "lucian")).toBe(6);
    expect(Object.values(done.state.runes).every((r) => !r.exhausted)).toBe(true);
  });

  it("Boneshiver's [1] is paid by a rune", () => {
    const done = settle(played(lucian(boneshiver)), equip("gear"));

    expect(done.state.permanents.gear?.attachedTo).toBe("lucian");
    expect(Object.values(done.state.runes).filter((r) => r.exhausted)).toHaveLength(1);
    expect(seatOf(done.state, "p1").runes).toHaveLength(2);
  });

  it("unaffordable, Boneshiver stays in base unattached", () => {
    const done = settle(played(lucian(boneshiver, 0)), equip("gear"));

    expect(done.state.permanents.gear?.attachedTo).toBeUndefined();
    expect(mightOf(done.state, "lucian")).toBe(3);
    expect(declined(done.events)).toEqual([{ type: "abilityDeclined", playerId: "p1", cardId: "lucian" }]);
  });
});
