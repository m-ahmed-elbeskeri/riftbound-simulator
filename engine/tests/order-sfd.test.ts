import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, kill, modifyMight, recycleFromHand, reveal } from "../src/builders.js";
import { totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { tokenCard } from "../src/tokens.js";
import * as order from "../src/decks/order-sfd.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { order: 9 }, universalPower: 9 });

// ---------------------------------------------------------------------------
// The ledger: what this file fires, checked against `collection-abilities.ts`.
// ---------------------------------------------------------------------------

const EXERCISED = new Set<string>();
const UNDER_TEST = new Map<string, CardInstance>();

function record(events: GameEvent[]): void {
  for (const event of events) {
    if (event.type !== "abilityTriggered" && event.type !== "spellResolved") continue;
    const card = UNDER_TEST.get(event.cardId);
    if (card === undefined) continue;
    const kind = event.type === "abilityTriggered" ? "triggered" : "activated";
    card.abilities.forEach((ability, index) => {
      if (ability.kind !== kind) return;
      // Undertitan's "as I'm revealed" never reaches the chain; it is noted
      // by its own test below.
      if (ability.kind === "triggered" && ability.trigger.on === "revealedFromDeck") return;
      EXERCISED.add(`${card.name}#${index}`);
    });
  }
}

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  record(result.events);
  if (action.type === "activateAbility") {
    const card = UNDER_TEST.get(action.sourceId);
    if (card?.abilities[action.abilityIndex]?.kind === "activated") {
      EXERCISED.add(`${card.name}#${action.abilityIndex}`);
    }
  }
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus, `prefer` picking an answer where wanted. */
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

const naming = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

/** p1 holds bf-north at the start of their turn, with `here` standing on it. */
function holding(cards: CardInstance[], here: string[], extra: Partial<GameState["players"]["p1"]> = {}): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"], ...extra },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: here.map((cardId) => ({ cardId, location: NORTH })),
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const activate = (state: GameState, sourceId: string, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex: 0, ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const slayer = (id = "slay") => spellDoing(id, kill(0), [{ type: "unit" }]);
const named = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const energyOf = (state: GameState, player: "p1" | "p2" = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, bucket) => sum + bucket.energy, 0);

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Laurent Duelist", () => {
  it("[Assault 2]: +2 Might while attacking", () => {
    const state = makeState({ cards: [as(order.laurentDuelist, "ld")], permanents: [{ cardId: "ld", designation: "attacker" }] });
    expect(keywordsOf(state, "ld")).toContain("assault");
    expect(mightOf(state, "ld")).toBe(5);
  });
});

describe("Trusty Ramhound", () => {
  it("has +1 Might while you have another unit here, its base included", () => {
    const board = (others: { cardId: string; controller?: "p1" | "p2"; location?: Location }[]) =>
      makeState({ cards: [as(order.trustyRamhound, "rh"), unit("pal"), unit("foe")], permanents: [{ cardId: "rh" }, ...others] });
    expect(mightOf(board([]), "rh")).toBe(2);
    expect(mightOf(board([{ cardId: "pal" }]), "rh")).toBe(3);
    expect(mightOf(board([{ cardId: "pal", location: NORTH }]), "rh")).toBe(2);
    expect(mightOf(board([{ cardId: "foe", controller: "p2", location: BASE }]), "rh")).toBe(2);
  });
});

describe("Xin Zhao, Vigilant", () => {
  const board = (inBase: number) =>
    makeState({
      p1: { hand: ["xz"], runePool: RICH },
      cards: [as(order.xinZhaoVigilant, "xz"), unit("a"), unit("b"), unit("c")],
      permanents: [
        ...["a", "b"].slice(0, inBase).map((cardId) => ({ cardId })),
        { cardId: "c", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });
  it("[Tank]; enters ready with two or more other units in your base", () => {
    const done = settle(playUnit(board(2), "xz")).state;
    expect(keywordsOf(done, "xz")).toContain("tank");
    expect(done.permanents.xz?.exhausted).toBe(false);
  });
  it("a unit at a battlefield does not count", () => {
    expect(settle(playUnit(board(1), "xz")).state.permanents.xz?.exhausted).toBe(true);
  });
});

describe("Soraka, Wanderer", () => {
  const board = (allyMight: number) =>
    makeState({
      p1: { hand: ["slay"] },
      cards: [as(order.sorakaWanderer, "sor"), slayer(), unit("ally", { might: allyMight }), unit("away", { might: 1 })],
      permanents: [{ cardId: "sor", location: NORTH }, { cardId: "ally", location: NORTH }, { cardId: "away" }],
      battlefields: [["bf-north", "p1"]],
    });
  it("is assigned combat damage last ([Backline]'s rule)", () => {
    expect(keywordsOf(board(1), "sor")).toContain("backline");
  });
  it("a weaker unit of yours here that would die is healed, exhausted and recalled instead", () => {
    const done = settle(play(board(2), "slay", { targets: ["ally"] })).state;
    expect(done.permanents.ally?.location).toEqual(BASE);
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(done.permanents.ally?.damage).toBe(0);
  });
  it("not a unit as strong as her, nor one elsewhere", () => {
    expect(settle(play(board(4), "slay", { targets: ["ally"] })).state.permanents.ally).toBeUndefined();
    expect(settle(play(board(2), "slay", { targets: ["away"] })).state.permanents.away).toBeUndefined();
  });
});

describe("Soraka, Wanderer (several deaths at once, R373.2)", () => {
  const wipe = spellDoing("wipe", { op: "killAllUnits" });
  it("saves every weaker unit of yours here, though she dies with them", () => {
    const state = makeState({
      p1: { hand: ["wipe"] },
      cards: [as(order.sorakaWanderer, "sor"), wipe, unit("a", { might: 1 }), unit("b", { might: 2 }), unit("strong", { might: 4 }), unit("away", { might: 1 }), unit("foe", { might: 1 })],
      permanents: [
        { cardId: "sor", location: NORTH },
        { cardId: "a", location: NORTH },
        { cardId: "b", location: NORTH },
        { cardId: "strong", location: NORTH },
        { cardId: "away" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "wipe")).state;
    expect(done.permanents.a?.location).toEqual(BASE);
    expect(done.permanents.b?.location).toEqual(BASE);
    expect(done.permanents.a?.exhausted).toBe(true);
    expect(done.permanents.sor).toBeUndefined();
    expect(done.permanents.strong).toBeUndefined();
    expect(done.permanents.away).toBeUndefined();
    expect(done.permanents.foe).toBeUndefined();
  });
  it("in combat: two weaker defenders dying together are both recalled", () => {
    const state = makeState({
      cards: [as(order.sorakaWanderer, "sor"), unit("a", { might: 1 }), unit("b", { might: 1 }), unit("foe", { might: 2 })],
      permanents: [
        { cardId: "sor", controller: "p2", location: NORTH },
        { cardId: "a", controller: "p2", location: NORTH },
        { cardId: "b", controller: "p2", location: NORTH },
        { cardId: "foe" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "foe", destination: NORTH })).state;
    const P2BASE: Location = { kind: "base", player: "p2" };
    expect(done.permanents.a?.location).toEqual(P2BASE);
    expect(done.permanents.b?.location).toEqual(P2BASE);
    expect(done.permanents.sor?.location).toEqual(NORTH);
  });
});

describe("Renata Glasc, Industrialist and Royal Guard", () => {
  const board = (withRenata: boolean) =>
    makeState({
      p1: { hand: ["rg"], runePool: RICH },
      cards: [as(order.royalGuard, "rg"), as(order.renataGlascIndustrialist, "ren")],
      permanents: withRenata ? [{ cardId: "ren" }] : [],
    });
  it("Royal Guard plays a 2 Might Sand Soldier here", () => {
    const done = settle(playUnit(board(false), "rg")).state;
    const [soldier] = named(done, "Sand Soldier");
    expect(soldier?.location).toEqual(BASE);
    expect(mightOf(done, soldier!.cardId)).toBe(2);
    expect(soldier?.exhausted).toBe(true);
  });
  it("with Renata, your tokens enter ready", () => {
    const done = settle(playUnit(board(true), "rg")).state;
    expect(named(done, "Sand Soldier")[0]?.exhausted).toBe(false);
  });
  it("with Renata, a Gold gear token enters ready too", () => {
    const state = makeState({
      p1: { hand: ["tg"], runePool: RICH },
      cards: [as(order.troveGolem, "tg"), as(order.renataGlascIndustrialist, "ren")],
      permanents: [{ cardId: "ren" }],
    });
    const golds = named(settle(playUnit(state, "tg")).state, "Gold");
    expect(golds).toHaveLength(4);
    expect(golds.every((g) => g.exhausted === false)).toBe(true);
  });
  it("an opponent's tokens are not readied", () => {
    const state = makeState({
      p1: { hand: ["rg"], runePool: RICH },
      cards: [as(order.royalGuard, "rg"), as(order.renataGlascIndustrialist, "ren")],
      permanents: [{ cardId: "ren", controller: "p2" }],
    });
    expect(named(settle(playUnit(state, "rg")).state, "Sand Soldier")[0]?.exhausted).toBe(true);
  });
  it("Renata herself enters exhausted as usual", () => {
    const state = makeState({ p1: { hand: ["ren"], runePool: RICH }, cards: [as(order.renataGlascIndustrialist, "ren")] });
    expect(settle(playUnit(state, "ren")).state.permanents.ren?.exhausted).toBe(true);
  });
});

describe("Gold makers", () => {
  it("Trove Golem plays four Gold gear tokens exhausted", () => {
    const state = makeState({ p1: { hand: ["tg"], runePool: RICH }, cards: [as(order.troveGolem, "tg")] });
    const golds = named(settle(playUnit(state, "tg")).state, "Gold");
    expect(golds).toHaveLength(4);
    expect(golds.every((g) => g.exhausted)).toBe(true);
  });
  it("Honest Broker: [Deathknell] plays a Gold gear token exhausted", () => {
    const state = makeState({ p1: { hand: ["slay"] }, cards: [as(order.honestBroker, "hb"), slayer()], permanents: [{ cardId: "hb" }] });
    const golds = named(settle(play(state, "slay", { targets: ["hb"] })).state, "Gold");
    expect(golds).toHaveLength(1);
    expect(golds[0]?.exhausted).toBe(true);
  });
  it("Eminent Benefactor: when I hold, play two Gold gear tokens exhausted", () => {
    const state = holding([as(order.eminentBenefactor, "eb")], ["eb"]);
    const golds = named(settle(take(state, { type: "endTurn", playerId: "p2" })).state, "Gold");
    expect(golds).toHaveLength(2);
  });
});

describe("Unsung Hero", () => {
  const dies = (bonus: number) => {
    const base = makeState({
      p1: { hand: ["slay"], mainDeck: ["d1", "d2"] },
      cards: [as(order.unsungHero, "uh"), slayer(), unit("d1"), unit("d2")],
      permanents: [{ cardId: "uh" }],
    });
    const state: GameState = {
      ...base,
      modifiers: [{ id: "pump", targetId: "uh", modification: { layer: "arithmetic", op: "addMight", amount: bonus }, duration: "thisTurn" }],
    };
    return seatOf(settle(play(state, "slay", { targets: ["uh"] })).state, "p1").hand;
  };
  it("[Deathknell]: if it was [Mighty] as it died, draw 2", () => expect(dies(3)).toEqual(["d1", "d2"]));
  it("otherwise nothing", () => expect(dies(0)).toEqual([]));
});

describe("Undertitan", () => {
  it("played: your other units get +2 Might this turn, not itself", () => {
    const state = makeState({
      p1: { hand: ["ut"], runePool: RICH },
      cards: [as(order.undertitan, "ut"), unit("ally", { might: 2 }), unit("foe", { might: 2 })],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(playUnit(state, "ut")).state;
    expect(mightOf(done, "ally")).toBe(4);
    expect(mightOf(done, "foe")).toBe(2);
    expect(mightOf(done, "ut")).toBe(5);
  });
  it("as it is revealed from your deck, [Add] [2]", () => {
    const state = makeState({
      p1: { hand: ["peek"], mainDeck: ["ut", "d1"] },
      cards: [as(order.undertitan, "ut"), spellDoing("peek", reveal("mainDeck", 1)), unit("d1")],
    });
    const done = settle(play(state, "peek"));
    expect(energyOf(done.state)).toBe(2);
    expect(done.events.some((e) => e.type === "energyAdded" && e.amount === 2)).toBe(true);
    // Still in the deck: a reveal moves nothing (R424.1.a.2).
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["ut", "d1"]);
    EXERCISED.add("Undertitan#1");
  });
  it("not when someone merely looks at it", () => {
    const state = makeState({
      p1: { hand: ["look"], mainDeck: ["ut", "d1"] },
      cards: [as(order.undertitan, "ut"), spellDoing("look", { op: "lookAtTop", count: 1, keep: 1, optional: true }), unit("d1")],
    });
    expect(energyOf(settle(play(state, "look"), naming("none")).state)).toBe(0);
  });
});

describe("Glasc Mixologist", () => {
  it("[Deathknell]: may play a unit costing no more than [3] and [A] from your trash, ignoring its cost", () => {
    const state = makeState({
      p1: { hand: ["slay"], trash: ["cheap", "pricey"] },
      cards: [
        as(order.glascMixologist, "gm"),
        slayer(),
        unit("cheap", { cost: { energy: 3, power: { order: 1 }, anyPower: 0 }, might: 3 }),
        unit("pricey", { cost: { energy: 4, power: {}, anyPower: 0 }, might: 4 }),
      ],
      permanents: [{ cardId: "gm" }],
    });
    let offered: CardId[] = [];
    const done = settle(play(state, "slay", { targets: ["gm"] }), (o, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed") offered = [...s.pending.prompt.legal];
      return yes(o) ?? naming("cheap")(o);
    }).state;
    expect(offered).not.toContain("pricey");
    expect(done.permanents.cheap).toBeDefined();
    expect(seatOf(done, "p1").trash).toContain("pricey");
  });
});

describe("Karma, Channeler", () => {
  it("[Vision]; when you recycle one or more cards, buff a friendly unit", () => {
    const state = makeState({
      p1: { hand: ["cycle", "junk"], mainDeck: ["d1"] },
      cards: [as(order.karmaChanneler, "karma"), spellDoing("cycle", recycleFromHand(1)), unit("junk"), unit("d1"), unit("ally")],
      permanents: [{ cardId: "karma" }, { cardId: "ally" }],
    });
    expect(keywordsOf(state, "karma")).toContain("vision");
    const done = settle(play(state, "cycle"), (o) => naming("junk")(o) ?? naming("ally")(o)).state;
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1", "junk"]);
    expect(done.permanents.ally?.buffed).toBe(true);
  });
});

describe("Fiora, Worthy", () => {
  it("when a unit you control becomes [Mighty], you may pay [Order] to ready it", () => {
    const state = makeState({
      p1: { hand: ["pump"], runePool: pool({ power: { order: 1 } }) },
      cards: [as(order.fioraWorthy, "fiora"), spellDoing("pump", modifyMight(1, "thisTurn"), [{ type: "unit" }]), unit("ally", { might: 4 })],
      permanents: [{ cardId: "fiora" }, { cardId: "ally", exhausted: true }],
    });
    const done = settle(play(state, "pump", { targets: ["ally"] }), yes).state;
    expect(mightOf(done, "ally")).toBe(5);
    expect(done.permanents.ally?.exhausted).toBe(false);
  });
});

describe("Fiora, Worthy (each unit, herself, declining)", () => {
  const pumpAll: Effect = { op: "modifyMightEach", who: "friendly", amount: 2, duration: "thisTurn" };
  const board = (power: number) =>
    makeState({
      p1: { hand: ["pump"], runePool: pool({ power: { order: power } }) },
      cards: [as(order.fioraWorthy, "fiora"), spellDoing("pump", pumpAll), unit("ally", { might: 4 }), unit("foe", { might: 4 })],
      permanents: [{ cardId: "fiora", exhausted: true }, { cardId: "ally", exhausted: true }, { cardId: "foe", controller: "p2", exhausted: true }],
    });
  it("two units becoming [Mighty] at once are two offers, herself included", () => {
    const done = settle(play(board(2), "pump"), yes);
    expect(done.events.filter((e) => e.type === "abilityTriggered" && e.cardId === "fiora")).toHaveLength(2);
    expect(done.state.permanents.fiora?.exhausted).toBe(false);
    expect(done.state.permanents.ally?.exhausted).toBe(false);
    expect(seatOf(done.state, "p1").runePool.buckets.every((b) => (b.power.order ?? 0) === 0)).toBe(true);
  });
  it("declined, nothing is paid and it stays exhausted", () => {
    const done = settle(play(board(2), "pump"), no).state;
    expect(done.permanents.ally?.exhausted).toBe(true);
    expect(seatOf(done, "p1").runePool.buckets.reduce((n, b) => n + (b.power.order ?? 0), 0)).toBe(2);
  });
  it("an enemy unit becoming [Mighty] is not hers to ready", () => {
    const state = makeState({
      p1: { hand: ["pump"], runePool: pool({ power: { order: 1 } }) },
      cards: [as(order.fioraWorthy, "fiora"), spellDoing("pump", modifyMight(1, "thisTurn"), [{ type: "unit" }]), unit("foe", { might: 4 })],
      permanents: [{ cardId: "fiora" }, { cardId: "foe", controller: "p2", exhausted: true }],
    });
    const done = settle(play(state, "pump", { targets: ["foe"] }), yes);
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "fiora")).toBe(false);
    expect(done.state.permanents.foe?.exhausted).toBe(true);
  });
});

describe("Corina Veraza", () => {
  it("[Accelerate]; when she moves to a battlefield, play three Recruits there", () => {
    const state = makeState({ cards: [as(order.corinaVeraza, "cv")], permanents: [{ cardId: "cv" }], battlefields: ["bf-north"] });
    expect(keywordsOf(state, "cv")).toContain("accelerate");
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "cv", destination: NORTH })).state;
    const recruits = named(done, "Recruit");
    expect(recruits).toHaveLength(3);
    expect(recruits.every((r) => r.location.kind === "battlefield" && r.location.id === "bf-north")).toBe(true);
  });
});

describe("Azir, Sovereign", () => {
  it("[Accelerate]; when he attacks, may move any number of your token units to that battlefield", () => {
    const state = makeState({
      cards: [as(order.azirSovereign, "azir"), tokenCard("recruit", "t1"), tokenCard("recruit", "t2"), unit("plain"), unit("foe", { might: 1 })],
      permanents: [{ cardId: "azir" }, { cardId: "t1" }, { cardId: "t2" }, { cardId: "plain" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(keywordsOf(state, "azir")).toContain("accelerate");
    let offered: CardId[] = [];
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "azir", destination: NORTH }), (o, s) => {
      if (s.pending?.prompt.kind === "chooseUnitsWithin") {
        offered = [...s.pending.prompt.legal];
        return o.find((a) => a.type === "decide" && a.targets?.length === 2);
      }
      return yes(o);
    });
    expect(offered.sort()).toEqual(["t1", "t2"]);
    const moved = done.events.filter((e) => e.type === "unitMoved" && e.to.kind === "battlefield" && e.to.id === "bf-north").map((e) => (e as { cardId: string }).cardId);
    expect(moved).toEqual(expect.arrayContaining(["azir", "t1", "t2"]));
    expect(done.state.permanents.plain?.location).toEqual(BASE);
  });
});

describe("Sandshifter", () => {
  it("played: kills an enemy unit with 3 Might or less", () => {
    const state = makeState({
      p1: { hand: ["ss"], runePool: RICH },
      cards: [as(order.sandshifter, "ss"), unit("small", { might: 3 }), unit("big", { might: 4 })],
      permanents: [{ cardId: "small", controller: "p2" }, { cardId: "big", controller: "p2" }],
    });
    let offered: CardId[] = [];
    const done = settle(playUnit(state, "ss"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseTargets") offered = [...s.pending.prompt.legal];
      return naming("small")(o);
    }).state;
    expect(offered).not.toContain("big");
    expect(done.permanents.small).toBeUndefined();
    expect(done.permanents.big).toBeDefined();
  });
});

describe("Zaun Punk", () => {
  const board = () =>
    makeState({
      p1: { hand: ["zp"], runePool: RICH },
      cards: [as(order.zaunPunk, "zp"), gearCard("mine"), gearCard("theirs")],
      permanents: [{ cardId: "mine" }, { cardId: "theirs", controller: "p2" }],
    });
  it("may kill a friendly gear as it is played; if it did, kill a gear", () => {
    const done = settle(playUnit(board(), "zp", { payOptional: true, costChoices: [["mine"]] }), naming("theirs")).state;
    expect(done.permanents.mine).toBeUndefined();
    expect(done.permanents.theirs).toBeUndefined();
  });
  it("without the additional cost, nothing is killed", () => {
    const done = settle(playUnit(board(), "zp")).state;
    expect(done.permanents.mine).toBeDefined();
    expect(done.permanents.theirs).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Blood Money", () => {
  const board = (controller: "p1" | "p2", might = 2) =>
    makeState({
      p1: { hand: ["bm"], runePool: RICH },
      cards: [as(order.bloodMoney, "bm"), unit("target", { might })],
      permanents: [{ cardId: "target", controller, location: NORTH }],
      battlefields: ["bf-north"],
    });
  it("kills an enemy unit at a battlefield with 2 Might or less, then one Gold", () => {
    const done = settle(play(board("p2"), "bm", { targets: ["target"] })).state;
    expect(done.permanents.target).toBeUndefined();
    const golds = named(done, "Gold");
    expect(golds).toHaveLength(1);
    expect(golds[0]?.controller).toBe("p1");
    expect(golds[0]?.exhausted).toBe(true);
  });
  it("a friendly one: two Gold", () => {
    expect(named(settle(play(board("p1"), "bm", { targets: ["target"] })).state, "Gold")).toHaveLength(2);
  });
  it("a unit with 3 Might can't be chosen", () => {
    expect(applyAction(board("p2", 3), { type: "playSpell", playerId: "p1", cardId: "bm", targets: ["target"] }).ok).toBe(false);
  });
});

describe("Bonds of Strength", () => {
  const board = () =>
    makeState({
      p1: { hand: ["bos"], runePool: RICH },
      cards: [as(order.bondsOfStrength, "bos"), unit("a", { might: 1 }), unit("b", { might: 1 })],
      permanents: [{ cardId: "a" }, { cardId: "b" }],
    });
  it("gives two friendly units each +1 Might this turn", () => {
    const done = settle(play(board(), "bos", { targets: ["a", "b"] })).state;
    expect(mightOf(done, "a")).toBe(2);
    expect(mightOf(done, "b")).toBe(2);
  });
  it("[Repeat] [2]: again", () => {
    const done = settle(play(board(), "bos", { targets: ["a", "b", "a", "b"], payRepeats: [0] })).state;
    expect(mightOf(done, "a")).toBe(3);
    expect(mightOf(done, "b")).toBe(3);
  });
});

describe("Deathgrip", () => {
  it("kills a friendly unit to give another its Might this turn, and draws 1", () => {
    const state = makeState({
      p1: { hand: ["dg"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(order.deathgrip, "dg"), unit("fodder", { might: 3 }), unit("ally", { might: 2 }), unit("d1")],
      permanents: [{ cardId: "fodder" }, { cardId: "ally" }],
    });
    const done = settle(play(state, "dg", { targets: ["fodder", "ally"] })).state;
    expect(done.permanents.fodder).toBeUndefined();
    expect(mightOf(done, "ally")).toBe(5);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

describe("Drag Under", () => {
  it("kills a unit at a battlefield", () => {
    const state = makeState({
      p1: { hand: ["du"], runePool: RICH },
      cards: [as(order.dragUnder, "du"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(settle(play(state, "du", { targets: ["foe"] })).state.permanents.foe).toBeUndefined();
  });
  it("costs [2] less from anywhere other than your hand", () => {
    const state = makeState({ cards: [as(order.dragUnder, "du")] });
    expect(totalCostOf(state, "p1", "du", { playedFrom: "hand" }).energy).toBe(5);
    expect(totalCostOf(state, "p1", "du").energy).toBe(5);
    expect(totalCostOf(state, "p1", "du", { playedFrom: "trash" }).energy).toBe(3);
    expect(totalCostOf(state, "p1", "du", { playedFrom: "facedown" }).energy).toBe(3);
  });
});

describe("Drag Under (a real play from the trash)", () => {
  const fromTrash = (energy: number) => {
    const base = makeState({
      p1: { trash: ["du"], runePool: pool({ energy, power: { order: 1 } }) },
      cards: [as(order.dragUnder, "du"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const state = execute(base, { op: "grantPlayFromTrash", cardType: "spell", maxEnergy: 5, duration: "thisTurn" }, { controller: "p1", sourceId: "du", targets: [] }).state;
    return applyAction(state, { type: "playSpell", playerId: "p1", cardId: "du", targets: ["foe"] });
  };
  it("is paid at [3]", () => {
    const result = fromTrash(3);
    expect(result.ok).toBe(true);
    if (result.ok) expect(energyOf(result.state)).toBe(0);
  });
  it("and not at [2]", () => expect(fromTrash(2).ok).toBe(false));
});

describe("Guards!", () => {
  const board = (power: number) =>
    makeState({ p1: { hand: ["g"], runePool: pool({ energy: 3, power: { order: power } }) }, cards: [as(order.guards, "g")] });
  it("[Hidden]; plays a 2 Might Sand Soldier, and you may pay [Order] to ready it", () => {
    const state = board(1);
    expect(keywordsOf(state, "g")).toContain("hidden");
    const done = settle(play(state, "g"), naming("g")).state;
    const [soldier] = named(done, "Sand Soldier");
    expect(soldier?.exhausted).toBe(false);
    expect(seatOf(done, "p1").runePool.buckets.every((b) => (b.power.order ?? 0) === 0)).toBe(true);
  });
  it("declined, it stays exhausted", () => {
    const done = settle(play(board(1), "g"), naming("none")).state;
    expect(named(done, "Sand Soldier")[0]?.exhausted).toBe(true);
  });
});

describe("Guards! (where the Sand Soldier is played)", () => {
  it("played from hand: your base or a battlefield you control", () => {
    const state = makeState({
      p1: { hand: ["g"], runePool: pool({ energy: 3 }) },
      cards: [as(order.guards, "g"), unit("guard")],
      permanents: [{ cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    let offered: CardId[] = [];
    const done = settle(play(state, "g"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed" && offered.length === 0) offered = [...s.pending.prompt.legal];
      return naming("bf-north")(o) ?? naming("none")(o);
    }).state;
    expect(offered).toEqual(["p1", "bf-north"]);
    expect(named(done, "Sand Soldier")[0]?.location).toEqual(NORTH);
  });
  it("played from Hidden: at the battlefield it was hidden at, with no choice (R811.1.d.3)", () => {
    const base = makeState({
      p1: { runePool: pool({ power: { order: 1 } }) },
      cards: [as(order.guards, "g"), unit("guard"), unit("other")],
      permanents: [{ cardId: "guard", location: NORTH }, { cardId: "other", location: { kind: "battlefield", id: "bf-south" } }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    const state: GameState = {
      ...base,
      turn: { ...base.turn, number: 2 },
      facedown: { "bf-north": { cardId: "g", controller: "p1", hiddenOnTurn: 1 } },
    };
    const prompts: string[][] = [];
    const done = settle(play(state, "g"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed") prompts.push([...s.pending.prompt.legal]);
      return naming("g")(o);
    }).state;
    // Only the "pay [Order]?" question: the location was never asked.
    expect(prompts).toHaveLength(1);
    const [soldier] = named(done, "Sand Soldier");
    expect(soldier?.location).toEqual(NORTH);
    expect(soldier?.exhausted).toBe(false);
  });
});

describe("Rally the Troops", () => {
  it("draws 1; units you play this turn are buffed, gear is not", () => {
    const state = makeState({
      p1: { hand: ["rally", "u1", "g1"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(order.rallyTheTroops, "rally"), unit("u1"), gearCard("g1"), unit("d1")],
    });
    let now = settle(play(state, "rally")).state;
    expect(seatOf(now, "p1").hand).toEqual(["u1", "g1", "d1"]);
    now = settle(playUnit(now, "u1")).state;
    expect(now.permanents.u1?.buffed).toBe(true);
    expect(mightOf(now, "u1")).toBe(1);
    now = settle(playUnit(now, "g1")).state;
    expect(now.permanents.g1?.buffed).toBeUndefined();
  });
  it("token units an effect plays are buffed too, each of several at once", () => {
    const state = makeState({
      p1: { hand: ["rally", "muster"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(order.rallyTheTroops, "rally"), spellDoing("muster", { op: "createToken", token: "recruit", count: 3 }), unit("d1")],
    });
    const done = settle(play(settle(play(state, "rally")).state, "muster")).state;
    const recruits = named(done, "Recruit");
    expect(recruits).toHaveLength(3);
    expect(recruits.every((r) => r.buffed === true)).toBe(true);
    expect(mightOf(done, recruits[0]!.cardId)).toBe(2);
  });
  it("a Gold gear token is not a unit played", () => {
    const state = makeState({
      p1: { hand: ["rally", "mint"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(order.rallyTheTroops, "rally"), spellDoing("mint", { op: "createToken", token: "gold", count: 1 }), unit("d1")],
    });
    const done = settle(play(settle(play(state, "rally")).state, "mint"));
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "rally")).toBe(false);
  });
  it("only this turn", () => {
    const state = makeState({
      p1: { hand: ["rally"], mainDeck: ["d1", "d2"], runePool: RICH },
      p2: { mainDeck: ["e1", "e2"] },
      cards: [as(order.rallyTheTroops, "rally"), unit("d1"), unit("d2"), unit("e1"), unit("e2")],
    });
    const after = settle(take(settle(play(state, "rally")).state, { type: "endTurn", playerId: "p1" })).state;
    expect(after.modifiers.some((m) => m.modification.op === "playerTrigger")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

/** An Equipment on the board, equipped onto `ally` through its [Equip]. */
function equipped(card: CardInstance, id: string, extra: { costChoices?: CardId[][]; others?: CardInstance[] } = {}): GameState {
  const state = makeState({
    p1: { runePool: RICH, mainDeck: ["d1"] },
    cards: [as(card, id), unit("ally", { might: 2 }), unit("d1"), ...(extra.others ?? [])],
    permanents: [{ cardId: id }, { cardId: "ally" }, ...(extra.others ?? []).map((o) => ({ cardId: o.id }))],
    battlefields: ["bf-north"],
  });
  return settle(activate(state, id, { targets: ["ally"], ...(extra.costChoices ? { costChoices: extra.costChoices } : {}) })).state;
}

describe("B.F. Sword", () => {
  it("[Equip] [Order]: +3 Might", () => expect(mightOf(equipped(order.bfSword, "bf"), "ally")).toBe(5));
});

describe("Blade of the Ruined King", () => {
  it("[Equip] — [Order], kill a friendly unit: +4 Might", () => {
    const done = equipped(order.bladeOfTheRuinedKing, "brk", { costChoices: [["fodder"]], others: [unit("fodder")] });
    expect(done.permanents.fodder).toBeUndefined();
    expect(mightOf(done, "ally")).toBe(6);
  });
  it("can't be equipped without a unit to kill", () => {
    const state = makeState({ p1: { runePool: RICH }, cards: [as(order.bladeOfTheRuinedKing, "brk"), unit("ally")], permanents: [{ cardId: "brk" }, { cardId: "ally" }] });
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "brk", abilityIndex: 0, targets: ["ally"] }).ok).toBe(false);
  });
});

describe("Sacred Shears", () => {
  it("[Equip] [Order]: +1 Might, and the unit's [Deathknell] draws 1", () => {
    const on = equipped(order.sacredShears, "shears", { others: [slayer()] });
    expect(mightOf(on, "ally")).toBe(3);
    const withSpell: GameState = { ...on, players: { ...on.players, p1: { ...seatOf(on, "p1"), hand: ["slay"] } } };
    const done = settle(play(withSpell, "slay", { targets: ["ally"] })).state;
    expect(done.permanents.ally).toBeUndefined();
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

describe("Eye of the Herald", () => {
  it("[Equip] [Order]: when the unit moves, play a Recruit where it went", () => {
    const on = equipped(order.eyeOfTheHerald, "eye");
    expect(on.permanents.eye?.attachedTo).toBe("ally");
    const done = settle(take(on, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH })).state;
    const recruits = named(done, "Recruit");
    expect(recruits).toHaveLength(1);
    expect(recruits[0]?.location).toEqual(NORTH);
  });
});

describe("Vanguard Armory", () => {
  it("exhaust: three Recruits, each to your base or a battlefield you control", () => {
    const state = makeState({
      cards: [as(order.vanguardArmory, "va"), unit("guard")],
      // R190 — held while a unit of theirs stands there.
      permanents: [{ cardId: "va" }, { cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    let asked = 0;
    let offered: CardId[] = [];
    const done = settle(activate(state, "va"), (o, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed") offered = [...s.pending.prompt.legal];
      asked += 1;
      return naming(asked === 2 ? "p1" : "bf-north")(o);
    }).state;
    expect(offered).toEqual(["p1", "bf-north"]);
    const recruits = named(done, "Recruit");
    expect(recruits).toHaveLength(3);
    expect(recruits.filter((r) => r.location.kind === "battlefield")).toHaveLength(2);
    expect(recruits.filter((r) => r.location.kind === "base")).toHaveLength(1);
    expect(done.permanents.va?.exhausted).toBe(true);
  });
});

describe("Altar of Memories", () => {
  const board = () =>
    makeState({
      p1: { hand: ["slay", "keep"], mainDeck: ["d1", "d2"] },
      cards: [as(order.altarOfMemories, "altar"), slayer(), spellDoing("smash", kill(0), [{ type: "gear" }]), unit("keep"), unit("d1"), unit("d2"), unit("ally"), gearCard("trinket")],
      permanents: [{ cardId: "altar" }, { cardId: "ally" }, { cardId: "trinket" }],
    });
  it("when a friendly unit dies, may exhaust to draw 1, then put a card from hand on the top or bottom of your deck", () => {
    const done = settle(play(board(), "slay", { targets: ["ally"] }), (o) => yes(o) ?? naming("keep")(o) ?? naming("bottom")(o)).state;
    expect(done.permanents.altar?.exhausted).toBe(true);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d2", "keep"]);
  });
  it("or on top", () => {
    const done = settle(play(board(), "slay", { targets: ["ally"] }), (o) => yes(o) ?? naming("d1")(o) ?? naming("top")(o)).state;
    expect(seatOf(done, "p1").mainDeck).toEqual(["d1", "d2"]);
    expect(seatOf(done, "p1").hand).toEqual(["keep"]);
  });
  it("declined, nothing happens", () => {
    const done = settle(play(board(), "slay", { targets: ["ally"] }), no).state;
    expect(done.permanents.altar?.exhausted).toBe(false);
    expect(seatOf(done, "p1").hand).toEqual(["keep"]);
  });
  it("a gear dying does not count", () => {
    const state = board();
    const withSmash: GameState = { ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), hand: ["smash"] } } };
    const done = settle(play(withSmash, "smash", { targets: ["trinket"] }));
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "altar")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["order-sfd"] ?? [])].sort());
  });
});
