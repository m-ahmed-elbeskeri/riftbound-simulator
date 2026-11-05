import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, buff, dealDamage, discard, discardCost, draw, onSource } from "../src/builders.js";
import type { AbilityCost, AbilityTiming, Effect } from "../src/abilities.js";
import { totals } from "../src/cost.js";
import type { TargetFilter } from "../src/decisions.js";
import * as body from "../src/decks/body-unl.js";
import { ancientHenge } from "../src/decks/body-sfd.js";
import { honeyfruit } from "../src/decks/calm-unl.js";
import * as legends from "../src/decks/legends.js";
import { notSoFast } from "../src/decks/masteryi.js";
import { malzaharFanatic } from "../src/decks/mind-ogn.js";
import { prizeOfProgress, sealOfInsight } from "../src/decks/mind-sfd.js";
import { blackMarket } from "../src/decks/neutral-rad.js";
import { COLLECTION } from "../src/decks/collection.js";
import { packOfWonders } from "../src/decks/chaos-ogn.js";
import { mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { GameEvent } from "../src/events.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { tokenCard } from "../src/tokens.js";
import { isHiddenCard, viewOf } from "../src/view.js";
import { cost, makeState, pool, runeCard, unit } from "./fixtures.js";

/**
 * R377.3 — "Activated Abilities use the chain." The ability goes on with no
 * card (R377.3.a.1), becomes a Pending Chain Item, opponents may respond
 * (R377.3.b.2), and then it executes (R377.3.b.3). R337.2 / R401.2 are the
 * exception: an ability that Adds resolves as soon as it is finalized.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const RICH = pool({ energy: 30, power: { body: 9, mind: 9, calm: 9 }, universalPower: 9 });

const take = (state: GameState, action: Action): { state: GameState; events: GameEvent[] } => {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
};

const use = (sourceId: string, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}, playerId: "p1" | "p2" = "p1"): Action => ({
  type: "activateAbility",
  playerId,
  sourceId,
  abilityIndex: 0,
  ...extra,
});

/** Both players pass until the chain is empty, answering any question with its first option. */
function resolveChain(from: { state: GameState; events: GameEvent[] }): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 40 && state.winner === null; guard += 1) {
    let action: Action | undefined;
    if (state.pending !== null) {
      const answers = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      action = answers[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      action = { type: "passPriority", playerId: state.priority };
    }
    if (action === undefined) break;
    const next = take(state, action);
    state = next.state;
    events.push(...next.events);
  }
  return { state, events };
}

const aimed = (costs: AbilityCost[], effect: Effect, timing: AbilityTiming, filters: TargetFilter[]) => ({
  ...activated(costs, effect, timing),
  targeting: { filters },
});

const energyOf = (state: GameState, player: "p1" | "p2"): number => totals(seatOf(state, player).runePool).energy;

const showdownAt = (battlefieldId: string, focus: "p1" | "p2", consecutivePasses = 0): GameState["showdown"] => ({
  battlefieldId,
  attacker: "p1",
  focus,
  consecutivePasses,
});

/** A unit with "[1]: Deal 3 to a unit", the plain shape every test here starts from. */
const zapper = (id = "zapper", extra: Partial<CardInstance> = {}): CardInstance =>
  unit(id, {
    abilities: [
      aimed([{ kind: "pay", cost: cost({ energy: 1 }) }], dealDamage(3, 0), "default", [{ type: "unit" }]),
    ],
    ...extra,
  });

const board = (more: Partial<Parameters<typeof makeState>[0]> = {}): GameState =>
  makeState({
    p1: { runePool: RICH },
    p2: { runePool: RICH },
    cards: [zapper(), unit("foe", { might: 5 }), unit("ally", { might: 5 })],
    permanents: [{ cardId: "zapper" }, { cardId: "foe", controller: "p2", location: NORTH }, { cardId: "ally" }],
    battlefields: [["bf-north", "p2"]],
    ...more,
  });

describe("R377.3 — an activated ability goes on the chain", () => {
  it("pays its cost and chooses its target as it is activated, and does nothing yet", () => {
    const { state, events } = take(board(), use("zapper", { targets: ["foe"] }));
    expect(state.permanents.foe?.damage).toBe(0);
    expect(state.chain).toHaveLength(1);
    expect(state.chain[0]).toMatchObject({ kind: "ability", sourceId: "zapper", controller: "p1", targets: ["foe"] });
    // R404, R405 — the cost is gone already.
    expect(energyOf(state, "p1")).toBe(29);
    expect(events.some((e) => e.type === "costPaid")).toBe(true);
    // R337.4 — its controller has priority first.
    expect(state.priority).toBe("p1");
    expect(state.priorityPasses).toBe(0);
  });

  it("executes once every player has passed in sequence (R339.1, R377.3.b.3)", () => {
    const opened = take(board(), use("zapper", { targets: ["foe"] }));
    const first = take(opened.state, { type: "passPriority", playerId: "p1" });
    expect(first.state.permanents.foe?.damage).toBe(0);
    expect(first.state.priority).toBe("p2");
    const second = take(first.state, { type: "passPriority", playerId: "p2" });
    expect(second.state.permanents.foe?.damage).toBe(3);
    expect(second.state.chain).toHaveLength(0);
    expect(second.events).toContainEqual({ type: "abilityResolved", playerId: "p1", cardId: "zapper", energyCost: 1 });
  });

  it("closes the state: the turn cannot end and no unit can move while it waits (R377.3.a.1)", () => {
    const { state } = take(board(), use("zapper", { targets: ["foe"] }));
    expect(applyAction(state, { type: "endTurn", playerId: "p1" }).ok).toBe(false);
    expect(applyAction(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }).ok).toBe(false);
  });

  it("offers a player with nothing to respond with only the pass", () => {
    const { state } = take(board(), use("zapper", { targets: ["foe"] }));
    const passed = take(state, { type: "passPriority", playerId: "p1" }).state;
    const moves = legalActions(passed, "p2").filter((a) => a.type !== "concede");
    expect(moves).toEqual([{ type: "passPriority", playerId: "p2" }]);
  });

  it("an opponent may respond, and their answer resolves first (R377.3.b.2)", () => {
    const guard: CardInstance = {
      ...unit("guard"),
      type: "spell",
      keywords: ["reaction"],
      abilities: [aimed([], buff(0), "reaction", [{ type: "unit" }])],
    };
    const state = board({
      p1: { runePool: RICH },
      p2: { runePool: RICH, hand: ["guard"] },
      cards: [zapper(), unit("foe", { might: 5 }), unit("ally", { might: 5 }), guard],
    });
    const opened = take(take(state, use("zapper", { targets: ["foe"] })).state, { type: "passPriority", playerId: "p1" });
    const answered = take(opened.state, { type: "playSpell", playerId: "p2", cardId: "guard", targets: ["foe"] });
    expect(answered.state.chain.map((item) => item.kind)).toEqual(["ability", "spell"]);
    const done = resolveChain(answered).state;
    expect(done.chain).toHaveLength(0);
    expect(done.permanents.foe?.buffed).toBe(true);
    expect(done.permanents.foe?.damage).toBe(3);
  });

  it("[Equip] uses the chain too (R818.1.c.2), and attaches only as it resolves", () => {
    const sword: CardInstance = {
      ...unit("sword"),
      type: "gear",
      abilities: [aimed([{ kind: "pay", cost: cost({ energy: 1 }) }], { op: "attachSelf", targetIndex: 0 }, "default", [{ type: "unit", controller: "friendly" }])],
    };
    const state = board({ cards: [sword, unit("foe"), unit("ally", { might: 5 })], permanents: [{ cardId: "sword" }, { cardId: "ally" }] });
    const opened = take(state, use("sword", { targets: ["ally"] }));
    expect(opened.state.permanents.sword?.attachedTo).toBeUndefined();
    expect(resolveChain(opened).state.permanents.sword?.attachedTo).toBe("ally");
  });
});

describe("R426 — countering an activated ability", () => {
  const facing = (hand: CardInstance): GameState =>
    makeState({
      p1: { hand: [hand.id], runePool: RICH },
      p2: { runePool: RICH },
      cards: [hand, zapper("theirs"), unit("ally", { might: 5 }), unit("ally2", { might: 5 })],
      permanents: [
        { cardId: "theirs", controller: "p2" },
        { cardId: "ally", location: NORTH },
        { cardId: "ally2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });
  /** p2 aims its ability at `target` on its turn, and priority reaches p1. */
  const pointedAt = (state: GameState, target: string): GameState => {
    const opened = take({ ...state, turn: { player: "p2", phase: "main", number: 2 } }, use("theirs", { targets: [target] }, "p2"));
    return take(opened.state, { type: "passPriority", playerId: "p2" }).state;
  };

  it("Not So Fast counters one that chooses a friendly unit: no effect, no refund (R426.1.a, R426.1.c)", () => {
    const state = pointedAt(facing({ ...notSoFast, id: "nsf" }), "ally");
    expect(energyOf(state, "p2")).toBe(29);
    const answered = take(state, { type: "playSpell", playerId: "p1", cardId: "nsf", targets: ["theirs"] });
    const done = resolveChain(answered);
    expect(done.events).toContainEqual({ type: "spellCountered", playerId: "p1", cardId: "theirs" });
    expect(done.state.permanents.ally?.damage).toBe(0);
    expect(energyOf(done.state, "p2")).toBe(29);
    // It has no card to send anywhere: its source stays where it is.
    expect(done.state.permanents.theirs).toBeDefined();
    expect(done.events.some((e) => e.type === "abilityResolved")).toBe(false);
  });

  it("Repulse counters one that chooses that unit alone", () => {
    const state = pointedAt(facing({ ...body.repulse, id: "rp" }), "ally");
    const answered = take(state, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["ally", "theirs"] });
    const done = resolveChain(answered);
    expect(done.events).toContainEqual({ type: "spellCountered", playerId: "p1", cardId: "theirs" });
    expect(done.state.permanents.ally?.damage).toBe(0);
  });

  it("a counter that names only spells does not reach it", () => {
    const defy: CardInstance = {
      ...unit("defy"),
      type: "spell",
      keywords: ["reaction"],
      abilities: [aimed([], { op: "counterSpell", targetIndex: 0 }, "reaction", [{ type: "spellOnChain" }])],
    };
    const state = pointedAt(facing(defy), "ally");
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "defy", targets: ["theirs"] }).ok).toBe(false);
  });

  it("with a trigger and an activation from one source, the newer is the one named (survey)", () => {
    const state = pointedAt(facing({ ...notSoFast, id: "nsf" }), "ally");
    // A trigger of the same source's, newer than the activation.
    const stacked: GameState = {
      ...state,
      chain: [
        ...state.chain,
        {
          kind: "trigger",
          sourceId: "theirs",
          controller: "p2",
          targets: ["ally"],
          ability: { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: dealDamage(1, 0) },
        },
      ],
    };
    const answered = take(stacked, { type: "playSpell", playerId: "p1", cardId: "nsf", targets: ["theirs"] });
    const resolved = take(take(answered.state, { type: "passPriority", playerId: "p1" }).state, { type: "passPriority", playerId: "p2" }).state;
    expect(resolved.chain.map((item) => item.kind)).toEqual(["ability"]);
  });
});

describe("R355.9.c / R359.3.f.2.a — the source leaves while its ability waits", () => {
  const bolt: CardInstance = {
    ...unit("bolt"),
    type: "spell",
    keywords: ["reaction"],
    abilities: [aimed([], dealDamage(9, 0), "reaction", [{ type: "unit" }])],
  };
  const respondWithBolt = (source: CardInstance, targets: string[] = []): { state: GameState; events: GameEvent[] } => {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: ["d1", "d2"] },
      p2: { runePool: RICH, hand: ["bolt"] },
      cards: [source, bolt, unit("ally", { might: 5 }), unit("d1"), unit("d2"), unit("foe", { might: 5 })],
      permanents: [{ cardId: source.id }, { cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const opened = take(state, use(source.id, { targets }));
    const passed = take(opened.state, { type: "passPriority", playerId: "p1" });
    const killed = resolveChain(take(passed.state, { type: "playSpell", playerId: "p2", cardId: "bolt", targets: [source.id] }));
    return killed;
  };

  it("an ability that does not read its source still resolves", () => {
    const source = unit("drawer", { abilities: [activated([], draw(1))] });
    const { state, events } = respondWithBolt(source);
    expect(state.permanents.drawer).toBeUndefined();
    expect(seatOf(state, "p1").hand).toContain("d1");
    expect(events.some((e) => e.type === "abilityResolved" && e.cardId === "drawer")).toBe(true);
  });

  it("an ability aimed elsewhere still hits its target", () => {
    const { state } = respondWithBolt(zapper(), ["foe"]);
    expect(state.permanents.zapper).toBeUndefined();
    expect(state.permanents.foe?.damage).toBe(3);
  });

  it("what its text does to its source is ignored, and leaves nothing behind on a card in the trash", () => {
    const source = unit("grower", { abilities: [activated([], onSource(buff(0)))] });
    const { state } = respondWithBolt(source);
    expect(seatOf(state, "p1").trash).toContain("grower");
    expect(state.modifiers.filter((m) => m.targetId === "grower")).toEqual([]);
    expect(state.permanents.grower).toBeUndefined();
  });

  it("[Equip] on a gear destroyed in response attaches nothing", () => {
    const sword: CardInstance = {
      ...unit("sword"),
      type: "gear",
      abilities: [aimed([], { op: "attachSelf", targetIndex: 0 }, "default", [{ type: "unit", controller: "friendly" }])],
    };
    const killGear: CardInstance = {
      ...unit("smash"),
      type: "spell",
      keywords: ["reaction"],
      abilities: [aimed([], { op: "kill", targetIndex: 0 }, "reaction", [{ type: "gear" }])],
    };
    const state = makeState({
      p1: { runePool: RICH },
      p2: { runePool: RICH, hand: ["smash"] },
      cards: [sword, killGear, unit("ally", { might: 5 })],
      permanents: [{ cardId: "sword" }, { cardId: "ally" }],
    });
    const opened = take(take(state, use("sword", { targets: ["ally"] })).state, { type: "passPriority", playerId: "p1" });
    const done = resolveChain(take(opened.state, { type: "playSpell", playerId: "p2", cardId: "smash", targets: ["sword"] })).state;
    expect(done.permanents.sword).toBeUndefined();
    expect(seatOf(done, "p1").trash).toContain("sword");
  });

  it("a target that left in response is no longer acted on (R359.3.e)", () => {
    const state = makeState({
      p1: { runePool: RICH },
      p2: { runePool: RICH, hand: ["bolt"] },
      cards: [zapper(), bolt, unit("foe", { might: 2 })],
      permanents: [{ cardId: "zapper" }, { cardId: "foe", controller: "p2" }],
    });
    const opened = take(take(state, use("zapper", { targets: ["foe"] })).state, { type: "passPriority", playerId: "p1" });
    const done = resolveChain(take(opened.state, { type: "playSpell", playerId: "p2", cardId: "bolt", targets: ["foe"] }));
    expect(done.state.permanents.foe).toBeUndefined();
    expect(done.events.filter((e) => e.type === "damageDealt" && e.cardId === "foe")).toHaveLength(1);
  });
});

describe("R337.2 / R401.2 — an ability that Adds stays off the chain", () => {
  const plain = (card: CardInstance, id: string, extra: Partial<Parameters<typeof makeState>[0]> = {}): GameState =>
    makeState({ cards: [{ ...card, id }, unit("spare", { might: 1 })], permanents: [{ cardId: id }, { cardId: "spare" }], p1: { runePool: RICH }, ...extra });

  it("a rune's two abilities", () => {
    const base = makeState({ p1: { runes: ["r1"] }, cards: [runeCard("r1", "calm")] });
    const state: GameState = { ...base, runes: { r1: { cardId: "r1", domain: "calm", exhausted: false } } };
    const tapped = take(state, use("r1"));
    expect(tapped.state.chain).toHaveLength(0);
    expect(energyOf(tapped.state, "p1")).toBe(1);
    expect(tapped.events.some((e) => e.type === "abilityActivated" || e.type === "abilityResolved")).toBe(false);
  });

  it("a gear's [Reaction] Add, and it resolves there and then", () => {
    const tapped = take(plain(sealOfInsight, "seal"), use("seal"));
    expect(tapped.state.chain).toHaveLength(0);
    expect(tapped.state.priority).toBeNull();
    expect(tapped.events.some((e) => e.type === "abilityResolved" && e.cardId === "seal")).toBe(true);
  });

  it("a Gold token's", () => {
    const gold = tokenCard("gold", "gold-1");
    const state = makeState({ cards: [gold], permanents: [{ cardId: "gold-1" }] });
    const spent = take(state, use("gold-1"));
    expect(spent.state.chain).toHaveLength(0);
    expect(spent.state.permanents["gold-1"]).toBeUndefined();
  });

  it("an [Action] Add that is no [Reaction]: R401.2 does not ask for the tag", () => {
    const state = plain(malzaharFanatic, "malz", { permanents: [{ cardId: "malz" }, { cardId: "spare" }] });
    const spent = take(state, use("malz", { costChoices: [["spare"]] }));
    expect(spent.state.chain.filter((item) => item.kind === "ability")).toHaveLength(0);
    expect(spent.events.some((e) => e.type === "abilityResolved" && e.cardId === "malz")).toBe(true);
  });

  it("two Adds in one ability", () => {
    const index = honeyfruit.abilities.findIndex((a) => a.kind === "activated" && a.effect.op === "seq");
    const spent = take(plain(honeyfruit, "fruit", { p1: { runePool: RICH, xp: 6 } }), use("fruit", { abilityIndex: index }));
    expect(spent.state.chain).toHaveLength(0);
  });

  it("an Add that pays as it resolves (R204.3) asks at once, with no chain", () => {
    const opened = take(plain(ancientHenge, "henge"), use("henge"));
    expect(opened.state.chain).toHaveLength(0);
    expect(opened.state.pending).not.toBeNull();
  });

  it("does not open a chain mid-showdown, so Focus stays (R346.1)", () => {
    const base = plain(sealOfInsight, "seal", { battlefields: ["bf-north"] });
    const state: GameState = { ...base, showdown: showdownAt("bf-north", "p1") };
    const spent = take(state, use("seal"));
    expect(spent.state.showdown?.focus).toBe("p1");
    expect(spent.state.showdown?.focusPassOnClose).toBeUndefined();
  });
});

describe("R377.2.a — a trigger on using an ability waits for it to resolve", () => {
  const gear: CardInstance = { ...unit("tome"), type: "gear", abilities: [activated([], draw(1))] };
  const withPrize = (): GameState =>
    makeState({
      p1: { runePool: RICH, mainDeck: ["d1", "d2"] },
      p2: { runePool: RICH },
      cards: [{ ...prizeOfProgress, id: "pop" }, gear, unit("d1"), unit("d2")],
      permanents: [{ cardId: "pop" }, { cardId: "tome" }],
    });

  it("Prize of Progress fires on resolution, not on activation", () => {
    const opened = take(withPrize(), use("tome"));
    expect(mightOf(opened.state, "pop")).toBe(3);
    expect(opened.state.chain.map((item) => item.kind)).toEqual(["ability"]);
    const done = resolveChain(opened).state;
    expect(mightOf(done, "pop")).toBe(4);
  });

  it("Prize of Progress does not fire for an ability that was countered", () => {
    const aimer: CardInstance = {
      ...unit("aimer"),
      type: "gear",
      abilities: [aimed([], buff(0), "default", [{ type: "unit", controller: "enemy" }])],
    };
    const state = makeState({
      p1: { runePool: RICH },
      p2: { runePool: RICH, hand: ["nsf"] },
      cards: [{ ...prizeOfProgress, id: "pop" }, aimer, { ...notSoFast, id: "nsf" }, unit("foe", { might: 2 })],
      permanents: [{ cardId: "pop" }, { cardId: "aimer" }, { cardId: "foe", controller: "p2" }],
    });
    const opened = take(take(state, use("aimer", { targets: ["foe"] })).state, { type: "passPriority", playerId: "p1" });
    const done = resolveChain(take(opened.state, { type: "playSpell", playerId: "p2", cardId: "nsf", targets: ["aimer"] }));
    expect(done.events).toContainEqual({ type: "spellCountered", playerId: "p2", cardId: "aimer" });
    expect(done.state.permanents.foe?.buffed).toBeUndefined();
    expect(mightOf(done.state, "pop")).toBe(3);
  });

  it("Prize of Progress fires for a gear's Add, which resolves as it is finalized", () => {
    const state = makeState({
      cards: [{ ...prizeOfProgress, id: "pop" }, { ...sealOfInsight, id: "seal" }],
      permanents: [{ cardId: "pop" }, { cardId: "seal" }],
    });
    const done = resolveChain(take(state, use("seal"))).state;
    expect(mightOf(done, "pop")).toBe(4);
  });

  it("Curator of the Sands asks when a [7] ability resolves, not when it is paid", () => {
    const engine = unit("engine", { abilities: [activated([{ kind: "pay", cost: cost({ energy: 7 }) }], draw(1))] });
    const base = makeState({
      p1: { legend: "cos", runePool: pool({ energy: 9 }), mainDeck: ["d1"] },
      cards: [{ ...legends.curatorOfTheSands, id: "cos" }, engine, unit("d1")],
      permanents: [{ cardId: "engine" }],
    });
    const opened = take(base, use("engine"));
    expect(opened.state.chain.filter((item) => item.kind === "trigger")).toHaveLength(0);
    const passed = take(take(opened.state, { type: "passPriority", playerId: "p1" }).state, { type: "passPriority", playerId: "p2" });
    expect(passed.state.chain.filter((item) => item.kind === "trigger" && item.sourceId === "cos")).toHaveLength(1);
  });
});

describe("costs and choices are made at activation (R403, R405)", () => {
  it("the Deflect tax is paid as it is activated, and is not refunded", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 5, universalPower: 1 }) },
      cards: [zapper(), unit("foe", { might: 5, keywords: ["deflect"] })],
      permanents: [{ cardId: "zapper" }, { cardId: "foe", controller: "p2" }],
    });
    const { state: after } = take(state, use("zapper", { targets: ["foe"] }));
    expect(after.chain).toHaveLength(1);
    expect(after.permanents.foe?.damage).toBe(0);
    const poor = makeState({
      p1: { runePool: pool({ energy: 5 }) },
      cards: [zapper(), unit("foe", { might: 5, keywords: ["deflect"] })],
      permanents: [{ cardId: "zapper" }, { cardId: "foe", controller: "p2" }],
    });
    expect(applyAction(poor, use("zapper", { targets: ["foe"] })).ok).toBe(false);
  });

  it("a chosen cost is paid before anyone can respond", () => {
    const discarder = unit("discarder", {
      abilities: [activated([discardCost(1)], draw(1))],
    });
    const state = makeState({
      p1: { hand: ["junk"], mainDeck: ["d1"] },
      cards: [discarder, unit("junk"), unit("d1")],
      permanents: [{ cardId: "discarder" }],
    });
    const { state: after } = take(state, use("discarder", { costChoices: [["junk"]] }));
    expect(seatOf(after, "p1").trash).toContain("junk");
    expect(seatOf(after, "p1").hand).toEqual([]);
    expect(after.chain).toHaveLength(1);
  });

  it("R818.1.c.1 — a trigger raised by paying the cost goes above the ability", () => {
    const killer = unit("killer", {
      abilities: [activated([{ kind: "chosen", does: "kill", count: 1, from: { type: "unit", controller: "friendly", excludeSource: true } }], draw(1))],
    });
    const dying = unit("dying", {
      abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: draw(1) }],
    });
    const state = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [killer, dying, unit("d1"), unit("d2")],
      permanents: [{ cardId: "killer" }, { cardId: "dying" }],
    });
    const { state: after } = take(state, use("killer", { costChoices: [["dying"]] }));
    expect(after.chain.map((item) => item.kind)).toEqual(["ability", "trigger"]);
  });

  it("the use-per-turn tally counts the activation, not the resolution", () => {
    const once = unit("once", { abilities: [{ ...activated([], draw(1)), usesPerTurn: 1 }] });
    const state = makeState({ p1: { mainDeck: ["d1", "d2"] }, cards: [once, unit("d1"), unit("d2")], permanents: [{ cardId: "once" }] });
    const done = resolveChain(take(state, use("once"))).state;
    expect(applyAction(done, use("once")).ok).toBe(false);
  });
});

describe("timing (R381, R806.1.c.2, R813.1.c.2)", () => {
  const reaction = (id: string): CardInstance => unit(id, { abilities: [activated([], draw(1), "reaction")] });
  const action = (id: string): CardInstance => unit(id, { abilities: [activated([], draw(1), "action")] });
  const up = (cards: CardInstance[], priority: "p1" | "p2" = "p1"): GameState => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2", "d3"] },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [...cards, unit("d1"), unit("d2"), unit("d3"), unit("e1"), unit("e2"), { ...unit("zap"), type: "spell" }],
      permanents: cards.map((card) => ({ cardId: card.id })),
    });
    return { ...base, chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets: [] }], priority };
  };

  it("with the chain up, an unmarked ability waits (R381)", () => {
    expect(applyAction(up([unit("plain", { abilities: [activated([], draw(1))] })]), use("plain")).ok).toBe(false);
  });

  it("with the chain up, an [Action] ability waits too", () => {
    expect(applyAction(up([action("act")]), use("act")).ok).toBe(false);
  });

  it("with the chain up, a [Reaction] ability goes on it, newest, and priority returns", () => {
    const { state } = take(up([reaction("re")]), use("re"));
    expect(state.chain.map((item) => item.kind)).toEqual(["spell", "ability"]);
    expect(state.priority).toBe("p1");
    expect(state.priorityPasses).toBe(0);
    expect(seatOf(state, "p1").hand).toEqual([]);
  });

  it("with the chain up, only the player holding priority may use a [Reaction] ability (R338.1)", () => {
    expect(applyAction(up([reaction("re")], "p2"), use("re"))).toEqual({ ok: false, reason: "notYourPriority" });
  });

  it("with the chain up and no priority, an Add is still usable (R430.3)", () => {
    const state = up([{ ...sealOfInsight, id: "seal" }], "p2");
    expect(applyAction(state, use("seal")).ok).toBe(true);
  });

  it("in a showdown an [Action] ability opens a chain, and Focus passes once it closes (R346, R347.1.b)", () => {
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      cards: [action("act"), unit("d1"), unit("a", { might: 1 }), unit("b", { might: 1 })],
      permanents: [{ cardId: "act" }, { cardId: "a", location: NORTH }, { cardId: "b", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const state: GameState = { ...base, showdown: showdownAt("bf-north", "p1", 1) };
    const opened = take(state, use("act"));
    expect(opened.state.chain.map((item) => item.kind)).toEqual(["ability"]);
    expect(opened.state.showdown?.focus).toBe("p1");
    expect(opened.state.showdown?.consecutivePasses).toBe(0);
    const done = take(take(opened.state, { type: "passPriority", playerId: "p1" }).state, { type: "passPriority", playerId: "p2" }).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(done.showdown?.focus).toBe("p2");
  });

  it("an unmarked ability is refused in a showdown (R343.1.b)", () => {
    const base = makeState({ cards: [unit("plain", { abilities: [activated([], draw(1))] })], permanents: [{ cardId: "plain" }], battlefields: ["bf-north"] });
    const state: GameState = { ...base, showdown: showdownAt("bf-north", "p1") };
    expect(applyAction(state, use("plain")).ok).toBe(false);
  });
});

describe("R107.3.f — hidden information on the chain", () => {
  const board = (): GameState => {
    const state = makeState({
      cards: [{ ...packOfWonders, id: "pow" }, unit("secret", { keywords: ["hidden"] }), unit("holder")],
      permanents: [{ cardId: "pow" }, { cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    return { ...state, facedown: { "bf-north": { cardId: "secret", controller: "p1", hiddenOnTurn: 1 } } };
  };
  const waiting = (): GameState => take(board(), use("pow", { targets: ["secret"] })).state;

  it("an opponent reads a stand-in for a facedown card an ability chose, and no name", () => {
    const theirs = viewOf(waiting(), "p2");
    expect(theirs.chain).toHaveLength(1);
    const target = theirs.chain[0]!.targets[0]!;
    expect(target).not.toBe("secret");
    expect(isHiddenCard(target)).toBe(true);
    expect(theirs.cards[target]?.name).toBe("hidden card");
    expect(JSON.stringify(theirs)).not.toContain("secret");
  });

  it("its controller still reads the card", () => {
    expect(viewOf(waiting(), "p1").chain[0]!.targets).toEqual(["secret"]);
  });

  it("the card is revealed as it resolves, and goes to hand (R421.4)", () => {
    const done = resolveChain({ state: waiting(), events: [] });
    expect(done.events).toContainEqual(expect.objectContaining({ type: "cardRevealed", cardId: "secret" }));
    expect(seatOf(done.state, "p1").hand).toEqual(["secret"]);
  });
});

describe("special sources and pauses", () => {
  it("Black Market — its activator controls the item (R190.6.c)", () => {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: ["d1", "d2", "d3"] },
      p2: { runePool: RICH, mainDeck: ["e1", "e2", "e3"] },
      cards: [{ ...blackMarket, id: "bm" }, unit("d1"), unit("d2"), unit("d3"), unit("e1"), unit("e2"), unit("e3")],
      battlefields: [["bm", "p1"]],
    });
    const theirTurn: GameState = { ...state, turn: { player: "p2", phase: "main", number: 2 } };
    const opened = take(theirTurn, use("bm", {}, "p2"));
    expect(opened.state.chain[0]).toMatchObject({ kind: "ability", sourceId: "bm", controller: "p2" });
    expect(opened.state.priority).toBe("p2");
    const done = resolveChain(opened).state;
    expect(seatOf(done, "p2").hand.length).toBeGreaterThan(0);
    expect(seatOf(done, "p1").hand).toEqual([]);
  });

  it("an ability that stops to ask as it resolves parks as a trigger's does", () => {
    const asker = unit("asker", { abilities: [activated([], { op: "seq", steps: [discard(1), draw(1)] })] });
    const state = makeState({
      p1: { hand: ["a", "b"], mainDeck: ["d1"] },
      cards: [asker, unit("a"), unit("b"), unit("d1")],
      permanents: [{ cardId: "asker" }],
    });
    const opened = take(state, use("asker"));
    expect(opened.state.pending).toBeNull();
    const passed = take(take(opened.state, { type: "passPriority", playerId: "p1" }).state, { type: "passPriority", playerId: "p2" });
    // The item has left the chain and the question stands.
    expect(passed.state.chain).toHaveLength(0);
    expect(passed.state.pending?.player).toBe("p1");
    expect(passed.events.some((e) => e.type === "abilityResolved")).toBe(true);
    const answer = legalActions(passed.state, "p1").find((a) => a.type === "decide");
    const done = take(passed.state, answer!).state;
    expect(seatOf(done, "p1").trash).toHaveLength(1);
    expect(seatOf(done, "p1").hand).toHaveLength(2);
  });

  it("survives a JSON round trip on the chain (abilities are data)", () => {
    const { state } = take(board(), use("zapper", { targets: ["foe"] }));
    const again = JSON.parse(JSON.stringify(state)) as GameState;
    const passed = take(take(again, { type: "passPriority", playerId: "p1" }).state, { type: "passPriority", playerId: "p2" });
    expect(passed.state.permanents.foe?.damage).toBe(3);
  });
});

/**
 * Every activated ability in the collection, resolved twice: with its source
 * still there, and with the source gone in response. Nothing here asks what
 * each one does; it asks that the chain carries every one of them to the end,
 * and that a card in the trash is not left wearing anything (R124.1).
 */
describe("every activated ability in the collection", () => {
  const seen = new Set<string>();
  const filler = (): CardInstance[] => [
    unit("mine-a", { might: 3 }),
    unit("mine-b", { might: 2 }),
    unit("theirs-a", { might: 3 }),
    unit("theirs-b", { might: 2 }),
    { ...unit("gear-a"), type: "gear" },
    { ...unit("gear-b"), type: "gear", abilities: [] },
    unit("in-hand-1"),
    unit("in-hand-2"),
    unit("deck-1"),
    unit("deck-2"),
    unit("deck-3"),
    unit("deck-4"),
    unit("foe-deck-1"),
    unit("foe-deck-2"),
  ];
  const boardFor = (card: CardInstance): GameState => {
    const legend = card.type === "legend";
    const field = card.type === "battlefield";
    const source: CardInstance = { ...card, id: "source" };
    const base = makeState({
      p1: {
        runePool: RICH,
        xp: 20,
        hand: ["in-hand-1", "in-hand-2"],
        mainDeck: ["deck-1", "deck-2", "deck-3", "deck-4"],
        ...(legend ? { legend: "source" } : {}),
      },
      p2: { runePool: RICH, mainDeck: ["foe-deck-1", "foe-deck-2"] },
      cards: [source, ...filler()],
      permanents: [
        ...(legend || field ? [] : [{ cardId: "source", location: NORTH }]),
        { cardId: "mine-a", location: NORTH },
        { cardId: "mine-b" },
        { cardId: "theirs-a", controller: "p2" as const },
        { cardId: "theirs-b", controller: "p2" as const, location: { kind: "battlefield" as const, id: "bf-south" } },
        { cardId: "gear-a" },
        { cardId: "gear-b", controller: "p2" as const },
      ],
      battlefields: [["bf-north", "p1"], field ? ["source", "p1"] : "bf-south"],
    });
    return {
      ...base,
      permanents: {
        ...base.permanents,
        "mine-a": { ...base.permanents["mine-a"]!, buffed: true },
        ...(base.permanents.source === undefined ? {} : { source: { ...base.permanents.source, buffed: true } }),
      },
    };
  };

  /** Off the board as a kill does it, leaving the item where it is on the chain. */
  const removeSource = (state: GameState): GameState => {
    const { source: _gone, ...permanents } = state.permanents;
    const seat = seatOf(state, "p1");
    return {
      ...state,
      permanents,
      modifiers: state.modifiers.filter((m) => m.targetId !== "source"),
      players: { ...state.players, p1: { ...seat, trash: [...seat.trash, "source"] } },
    };
  };

  const withAbilities = COLLECTION.filter((card) => card.abilities.some((a) => a.kind === "activated") && card.type !== "spell");

  it("is a list worth walking", () => {
    expect(withAbilities.length).toBeGreaterThan(100);
  });

  for (const card of withAbilities) {
    it(card.name, () => {
      const board = boardFor(card);
      const moves = legalActions(board, "p1").filter((a) => a.type === "activateAbility" && a.sourceId === "source") as Extract<Action, { type: "activateAbility" }>[];
      for (const move of moves.slice(0, 6)) {
        const opened = take(board, move);
        seen.add(`${card.name}#${move.abilityIndex}`);
        const onChain = opened.state.chain.some((item) => item.kind === "ability" && item.sourceId === "source");
        const printed = card.abilities[move.abilityIndex];
        if (!onChain) {
          // Only an Add stays off: R337.2.
          expect(printed?.kind === "activated" && JSON.stringify(printed.effect)).toMatch(/[aA]dd/);
          continue;
        }
        const whole = resolveChain(opened);
        expect(whole.state.chain).toHaveLength(0);
        expect(whole.events.some((e) => e.type === "abilityResolved" && e.cardId === "source")).toBe(true);

        if (opened.state.permanents.source === undefined) continue;
        const gone = resolveChain({ state: removeSource(opened.state), events: [] });
        expect(gone.state.chain).toHaveLength(0);
        expect(gone.events.some((e) => e.type === "abilityResolved" && e.cardId === "source")).toBe(true);
        expect(gone.state.permanents.source).toBeUndefined();
        expect(gone.state.modifiers.filter((m) => m.targetId === "source")).toEqual([]);
      }
    });
  }

  it("reached most of them", () => {
    expect(seen.size).toBeGreaterThan(100);
  });
});
