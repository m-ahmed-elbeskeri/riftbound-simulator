import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, kill } from "../src/builders.js";
import { totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, characteristicsOf, dealsCombatDamage, keywordsOf, mightOf, tagsOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as mind from "../src/decks/mind-sfd.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { mind: 12 }, universalPower: 9 });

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
      if (ability.kind === kind) EXERCISED.add(`${card.name}#${index}`);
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

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const activate = (state: GameState, sourceId: string, abilityIndex: number, targets?: string[]) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...(targets ? { targets } : {}) });
const move = (state: GameState, cardId: string, destination: Location = NORTH) =>
  take(state, { type: "standardMove", playerId: "p1", cardId, destination });
const named = (state: GameState, name: string, controller?: string) =>
  Object.values(state.permanents).filter(
    (p) => state.cards[p.cardId]?.name === name && (controller === undefined || p.controller === controller),
  );
const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const energyOf = (state: GameState, player: "p1" | "p2" = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);
const mindPowerOf = (state: GameState) =>
  seatOf(state, "p1").runePool.buckets.reduce((sum, b) => sum + (b.power.mind ?? 0), 0);

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

describe("Aspiring Engineer", () => {
  it("returns a gear from your trash to your hand", () => {
    const state = makeState({
      p1: { hand: ["ae"], trash: ["oldUnit", "oldGear"], runePool: RICH },
      cards: [as(mind.aspiringEngineer, "ae"), unit("oldUnit"), gearCard("oldGear")],
    });
    const done = settle(playUnit(state, "ae")).state;
    expect(seatOf(done, "p1").hand).toEqual(["oldGear"]);
    expect(seatOf(done, "p1").trash).toEqual(["oldUnit"]);
  });
});

describe("Bard, Mercurial", () => {
  const board = () =>
    makeState({
      p1: { hand: ["bard"], legend: "leg", runePool: RICH },
      cards: [as(mind.bardMercurial, "bard"), unit("leg", { type: "legend" }), unit("ally"), unit("far")],
      permanents: [{ cardId: "ally" }, { cardId: "far", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  it("exhausting your legend as he is played moves any number of your units to an open battlefield", () => {
    const done = settle(playUnit(board(), "bard", { payOptional: true }), (options) =>
      naming("bf-south")(options) ?? options.find((a) => a.type === "decide" && a.targets?.length === 3),
    ).state;
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
    expect(done.permanents.bard?.location).toEqual(SOUTH);
    expect(done.permanents.ally?.location).toEqual(SOUTH);
    expect(done.permanents.far?.location).toEqual(SOUTH);
  });
  it("only an open (uncontrolled) battlefield may be chosen", () => {
    const played = playUnit(board(), "bard", { payOptional: true }).state;
    const options = legalActions(played, "p1");
    expect(options.some((a) => a.type === "decide" && a.targets?.includes("bf-south"))).toBe(true);
    expect(options.some((a) => a.type === "decide" && a.targets?.includes("bf-north"))).toBe(false);
  });
  it("without the additional cost, nothing moves", () => {
    const done = settle(playUnit(board(), "bard")).state;
    expect(seatOf(done, "p1").legendExhausted).not.toBe(true);
    expect(done.permanents.ally?.location).toEqual(BASE);
  });
  it("an exhausted legend can't pay the additional cost", () => {
    const start = board();
    const spent: GameState = { ...start, players: { ...start.players, p1: { ...seatOf(start, "p1"), legendExhausted: true } } };
    expect(applyAction(spent, { type: "playUnitFromHand", playerId: "p1", cardId: "bard", payOptional: true }).ok).toBe(false);
    expect(applyAction(spent, { type: "playUnitFromHand", playerId: "p1", cardId: "bard" }).ok).toBe(true);
  });
});

describe("Breakneck Mech and Forecaster", () => {
  it("your Mechs have [Deflect], [Ganking] and [Vision]; others don't", () => {
    const state = makeState({
      cards: [as(mind.breakneckMech, "bm"), as(mind.forecaster, "fc"), unit("mech", { tags: ["Mech"] }), unit("plain"), unit("theirs", { tags: ["Mech"] })],
      permanents: [{ cardId: "bm" }, { cardId: "fc" }, { cardId: "mech" }, { cardId: "plain" }, { cardId: "theirs", controller: "p2" }],
    });
    for (const id of ["bm", "fc", "mech"]) {
      expect(keywordsOf(state, id)).toEqual(expect.arrayContaining(["deflect", "ganking", "vision"]));
    }
    expect(keywordsOf(state, "plain")).toEqual([]);
    expect(keywordsOf(state, "theirs")).toEqual([]);
    // R817 — the granted [Vision] is the Predict trigger.
    expect(abilitiesOf(state, "mech").some((a) => a.kind === "triggered" && a.effect.op === "predict")).toBe(true);
    // R809 — a plain [Deflect] is Deflect 1.
    expect(characteristicsOf(state, "mech").deflect).toBe(1);
    expect(characteristicsOf(state, "plain").deflect).toBe(0);
  });
  it("the granted [Vision] fires as a Mech is played, Forecaster itself included", () => {
    const state = makeState({
      p1: { hand: ["fc", "bb", "plain"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(mind.forecaster, "fc"), as(mind.bubbleBot, "bb"), unit("plain"), unit("d1"), unit("d2")],
    });
    const recycle = (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.length === 1);
    const first = settle(playUnit(state, "fc"), recycle);
    expect(first.events.some((e) => e.type === "abilityTriggered" && e.cardId === "fc")).toBe(true);
    expect(seatOf(first.state, "p1").mainDeck).toEqual(["d2", "d1"]);
    const second = settle(playUnit(first.state, "bb"), (o) => naming("fc")(o) ?? recycle(o));
    expect(seatOf(second.state, "p1").mainDeck).toEqual(["d1", "d2"]);
    // A unit that is no Mech has no [Vision] to fire.
    const third = settle(playUnit(second.state, "plain"), recycle);
    expect(third.events.some((e) => e.type === "abilityTriggered")).toBe(false);
    expect(seatOf(third.state, "p1").mainDeck).toEqual(["d1", "d2"]);
  });
  it("Breakneck Mech enters ready only if you control another Mech", () => {
    const board = (others: string[]) =>
      makeState({
        p1: { hand: ["bm"], runePool: RICH },
        cards: [as(mind.breakneckMech, "bm"), unit("mech", { tags: ["Mech"] }), unit("plain")],
        permanents: others.map((cardId) => ({ cardId })),
      });
    expect(settle(playUnit(board(["mech"]), "bm")).state.permanents.bm?.exhausted).toBe(false);
    expect(settle(playUnit(board(["plain"]), "bm")).state.permanents.bm?.exhausted).toBe(true);
  });
});

describe("Bubble Bot", () => {
  it("readies another friendly Mech", () => {
    const state = makeState({
      p1: { hand: ["bb"], runePool: RICH },
      cards: [as(mind.bubbleBot, "bb"), unit("mech", { tags: ["Mech"] })],
      permanents: [{ cardId: "mech", exhausted: true }],
    });
    const done = settle(playUnit(state, "bb"), naming("mech")).state;
    expect(done.permanents.mech?.exhausted).toBe(false);
  });
});

describe("Card Sharp", () => {
  const board = () => makeState({ p1: { hand: ["cs"], runePool: RICH }, cards: [as(mind.cardSharp, "cs")] });
  it("you and the opponent each take a Gold; theirs gives you another", () => {
    const done = settle(playUnit(board(), "cs"), naming("Play a Gold")).state;
    expect(named(done, "Gold", "p1").length).toBe(2);
    expect(named(done, "Gold", "p2").length).toBe(1);
    expect(named(done, "Gold").every((p) => p.exhausted)).toBe(true);
  });
  it("an opponent who declines gives you nothing", () => {
    const done = settle(playUnit(board(), "cs"), (o, s) => naming(s.pending?.player === "p1" ? "Play a Gold" : "Decline")(o)).state;
    expect(named(done, "Gold", "p1").length).toBe(1);
    expect(named(done, "Gold", "p2").length).toBe(0);
  });
  it("declining yourself still pays you for the opponent's", () => {
    const done = settle(playUnit(board(), "cs"), (o, s) => naming(s.pending?.player === "p1" ? "Decline" : "Play a Gold")(o)).state;
    expect(named(done, "Gold", "p1").length).toBe(1);
    expect(named(done, "Gold", "p2").length).toBe(1);
  });
});

describe("Dropboarder", () => {
  const board = (gear: number) =>
    makeState({
      p1: { hand: ["db"], runePool: RICH },
      cards: [as(mind.dropboarder, "db"), gearCard("g1"), gearCard("g2")],
      permanents: ["g1", "g2"].slice(0, gear).map((cardId) => ({ cardId })),
    });
  it("readies itself with two or more gear", () => expect(settle(playUnit(board(2), "db")).state.permanents.db?.exhausted).toBe(false));
  it("stays exhausted with fewer", () => expect(settle(playUnit(board(1), "db")).state.permanents.db?.exhausted).toBe(true));
});

describe("Ezreal, Dashing", () => {
  it("when he attacks, deals damage equal to his Might to an enemy unit there", () => {
    const state = makeState({
      cards: [as(mind.ezrealDashing, "ez"), unit("foe", { might: 3 })],
      permanents: [{ cardId: "ez" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(move(state, "ez"), naming("foe"));
    expect(done.events.some((e) => e.type === "damageDealt" && e.cardId === "foe" && e.amount === 3)).toBe(true);
    // The foe died to the ability, before combat damage; Ezreal took the field.
    expect(done.state.permanents.foe).toBeUndefined();
    expect(done.state.permanents.ez?.location).toEqual(NORTH);
  });
  it("he doesn't deal combat damage", () => {
    const state = makeState({ cards: [as(mind.ezrealDashing, "ez")], permanents: [{ cardId: "ez" }] });
    expect(dealsCombatDamage(state, "ez")).toBe(false);
  });
  it("when he defends, the same; and the combat that follows takes nothing from him", () => {
    const start = makeState({
      cards: [as(mind.ezrealDashing, "ez"), unit("foe", { might: 5 })],
      permanents: [{ cardId: "ez", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const theirTurn: GameState = { ...start, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(theirTurn, { type: "standardMove", playerId: "p2", cardId: "foe", destination: NORTH }), naming("foe"));
    // 3 from the ability, and no more: a 5 Might attacker lives through it.
    const dealt = done.events.filter((e) => e.type === "damageDealt" && e.cardId === "foe");
    expect(dealt.map((e) => (e.type === "damageDealt" ? e.amount : 0))).toEqual([3]);
    expect(done.state.permanents.foe?.location).toEqual(NORTH);
    expect(done.state.permanents.ez).toBeUndefined();
  });
  it("[Mind]: [Action] move him to your base", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(mind.ezrealDashing, "ez")],
      permanents: [{ cardId: "ez", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(activate(state, "ez", 2)).state;
    expect(done.permanents.ez?.location).toEqual(BASE);
    expect(mindPowerOf(done)).toBe(11);
  });
});

describe("Frostcoat Cub", () => {
  const board = () =>
    makeState({
      p1: { hand: ["cub"], runePool: RICH },
      cards: [as(mind.frostcoatCub, "cub"), unit("foe", { might: 5 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
  it("paying [Mind] gives a unit -2 Might this turn", () => {
    const done = settle(playUnit(board(), "cub", { payOptional: true }), naming("foe")).state;
    expect(mightOf(done, "foe")).toBe(3);
    expect(mindPowerOf(done)).toBe(11);
  });
  it("without paying, nothing happens", () => {
    const done = settle(playUnit(board(), "cub"), naming("foe")).state;
    expect(mightOf(done, "foe")).toBe(5);
  });
});

describe("Gearhead", () => {
  it("[Accelerate], and Equipment attached to it gives double its base Might bonus", () => {
    const state = makeState({
      cards: [as(mind.gearhead, "gh"), as(mind.worldAtlas, "atlas"), unit("other", { might: 1 }), { ...mind.worldAtlas, id: "atlas2" }],
      permanents: [{ cardId: "gh" }, { cardId: "atlas", attachedTo: "gh" }, { cardId: "other" }, { cardId: "atlas2", attachedTo: "other" }],
    });
    expect(keywordsOf(state, "gh")).toContain("accelerate");
    expect(mightOf(state, "gh")).toBe(3 + 4);
    expect(mightOf(state, "other")).toBe(1 + 2);
  });
  it("[Accelerate]: paying [1][Mind] more has it enter ready", () => {
    const board = () => makeState({ p1: { hand: ["gh"], runePool: RICH }, cards: [as(mind.gearhead, "gh")] });
    const fast = settle(playUnit(board(), "gh", { payOptional: true })).state;
    expect(fast.permanents.gh?.exhausted).toBe(false);
    expect([energyOf(fast), mindPowerOf(fast)]).toEqual([24, 11]);
    const slow = settle(playUnit(board(), "gh")).state;
    expect(slow.permanents.gh?.exhausted).toBe(true);
    expect([energyOf(slow), mindPowerOf(slow)]).toEqual([25, 12]);
  });
});

describe("Ornn, Forge God", () => {
  it("[Deflect 2], [Weaponmaster], and +1 Might for each friendly gear", () => {
    const state = makeState({
      cards: [as(mind.ornnForgeGod, "ornn"), gearCard("g1"), gearCard("g2"), gearCard("g3"), unit("ally")],
      permanents: [{ cardId: "ornn" }, { cardId: "g1" }, { cardId: "g2" }, { cardId: "g3", controller: "p2" }, { cardId: "ally" }],
    });
    expect(mightOf(state, "ornn")).toBe(6);
    expect(characteristicsOf(state, "ornn").deflect).toBe(2);
    expect(keywordsOf(state, "ornn")).toContain("weaponmaster");
  });
});

describe("Pickpocket", () => {
  const board = () =>
    makeState({
      p1: { hand: ["pp"], runePool: RICH },
      cards: [as(mind.pickpocket, "pp"), gearCard("cheap", { cost: { energy: 1, power: {}, anyPower: 0 } }), gearCard("dear", { cost: { energy: 2, power: {}, anyPower: 0 } })],
      permanents: [{ cardId: "cheap", controller: "p2" }, { cardId: "dear", controller: "p2" }],
    });
  it("may kill a gear costing [1] or less; then plays a Gold", () => {
    const done = settle(playUnit(board(), "pp"), (o) => yes(o) ?? naming("cheap")(o)).state;
    expect(done.permanents.cheap).toBeUndefined();
    expect(done.permanents.dear).toBeDefined();
    expect(named(done, "Gold", "p1").length).toBe(1);
  });
  it("a dearer gear is not a choice", () => {
    let now = playUnit(board(), "pp").state;
    now = settle({ state: now, events: [] }, (o) => yes(o) ?? naming("dear")(o) ?? naming("cheap")(o)).state;
    expect(now.permanents.dear).toBeDefined();
  });
});

describe("Plundering Poro", () => {
  it("plays a Gold when it conquers", () => {
    const state = makeState({ cards: [as(mind.plunderingPoro, "poro")], permanents: [{ cardId: "poro" }], battlefields: ["bf-north"] });
    const done = settle(move(state, "poro")).state;
    expect(named(done, "Gold", "p1").length).toBe(1);
  });
});

describe("Prize of Progress", () => {
  it("gets +1 Might this turn each time you use a gear's activated ability", () => {
    const state = makeState({
      cards: [as(mind.prizeOfProgress, "pop"), as(mind.sealOfInsight, "seal"), unit("rune-like")],
      permanents: [{ cardId: "pop" }, { cardId: "seal" }],
    });
    const done = settle(activate(state, "seal", 0)).state;
    expect(mightOf(done, "pop")).toBe(4);
    expect(mindPowerOf(done)).toBe(1);
  });
  it("an opponent's gear does nothing for it", () => {
    const state = makeState({
      cards: [as(mind.prizeOfProgress, "pop"), { ...mind.sealOfInsight, id: "theirSeal" }],
      permanents: [{ cardId: "pop" }, { cardId: "theirSeal", controller: "p2" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p2", sourceId: "theirSeal", abilityIndex: 0 })).state;
    expect(mightOf(done, "pop")).toBe(3);
  });
  it("[Equip] is a gear's activated ability; a unit's ability is not", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(mind.prizeOfProgress, "pop"), as(mind.worldAtlas, "atlas"), as(mind.ezrealDashing, "ez")],
      permanents: [{ cardId: "pop" }, { cardId: "atlas" }, { cardId: "ez", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const moved = settle(activate(state, "ez", 2)).state;
    expect(mightOf(moved, "pop")).toBe(3);
    const equipped = settle(activate(moved, "atlas", 0, ["pop"])).state;
    expect(mightOf(equipped, "pop")).toBe(3 + 2 + 1);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Bellows Breath", () => {
  const board = () =>
    makeState({
      p1: { hand: ["bb"], runePool: RICH },
      cards: [as(mind.bellowsBreath, "bb"), ...["a", "b", "c", "d", "e"].map((id) => unit(id, { might: 5 }))],
      permanents: [
        { cardId: "a", controller: "p2", location: NORTH },
        { cardId: "b", controller: "p2", location: NORTH },
        { cardId: "c", location: NORTH },
        { cardId: "d", controller: "p2" },
        { cardId: "e", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
  it("deals 1 to up to three units at the same location", () => {
    const done = settle(play(board(), "bb", { targets: ["a", "b", "c"] })).state;
    expect([done.permanents.a?.damage, done.permanents.b?.damage, done.permanents.c?.damage]).toEqual([1, 1, 1]);
    expect(done.permanents.d?.damage).toBe(0);
  });
  it("fewer is fine; units elsewhere are not", () => {
    expect(settle(play(board(), "bb", { targets: ["a", "none", "none"] })).state.permanents.a?.damage).toBe(1);
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "bb", targets: ["a", "d", "none"] }).ok).toBe(false);
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "bb", targets: ["a", "a", "none"] }).ok).toBe(false);
  });
  it("[Repeat] [1][Mind]: again, with its own choices", () => {
    const done = settle(play(board(), "bb", { targets: ["a", "b", "c", "a", "e", "none"], payRepeats: [0] })).state;
    expect(done.permanents.a?.damage).toBe(2);
    expect(done.permanents.e?.damage).toBe(1);
  });
});

describe("Premonition", () => {
  it("[Reaction]: draw 3", () => {
    const state = makeState({
      p1: { hand: ["pre"], mainDeck: ["d1", "d2", "d3", "d4"], runePool: RICH },
      cards: [as(mind.premonition, "pre"), ...["d1", "d2", "d3", "d4"].map((id) => unit(id))],
    });
    expect(seatOf(settle(play(state, "pre")).state, "p1").hand).toEqual(["d1", "d2", "d3"]);
    expect(keywordsOf(state, "pre")).toContain("reaction");
  });
});

describe("Production Surge", () => {
  const board = (mech: boolean) =>
    makeState({
      p1: { hand: ["ps"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(mind.productionSurge, "ps"), unit("mech", { tags: ["Mech"] }), unit("d1")],
      permanents: mech ? [{ cardId: "mech" }] : [],
    });
  it("costs [2] less if you control a Mech", () => {
    expect(totalCostOf(board(false), "p1", "ps").energy).toBe(4);
    expect(totalCostOf(board(true), "p1", "ps").energy).toBe(2);
  });
  it("plays a 3 Might Mech token to your base and draws 1", () => {
    const done = settle(play(board(false), "ps")).state;
    const [token] = named(done, "Mech", "p1");
    expect(token?.location).toEqual(BASE);
    expect(mightOf(done, token!.cardId)).toBe(3);
    expect(tagsOf(done, token!.cardId)).toContain("Mech");
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

describe("Rocket Barrage", () => {
  const board = () =>
    makeState({
      p1: { hand: ["rb"], runePool: RICH },
      cards: [as(mind.rocketBarrage, "rb"), unit("home", { might: 9 }), unit("away", { might: 9 }), gearCard("relic")],
      permanents: [
        { cardId: "home", controller: "p2" },
        { cardId: "away", controller: "p2", location: NORTH },
        { cardId: "relic", controller: "p2" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
  it("deals 4 to a unit in a base, and only in a base", () => {
    expect(settle(play(board(), "rb", { targets: ["home"], modes: [0] })).state.permanents.home?.damage).toBe(4);
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "rb", targets: ["away"], modes: [0] }).ok).toBe(false);
  });
  it("or kills a gear", () => {
    expect(settle(play(board(), "rb", { targets: ["relic"], modes: [1] })).state.permanents.relic).toBeUndefined();
  });
  it("[Repeat] [4][Mind]: the second execution may choose the other mode", () => {
    const done = settle(play(board(), "rb", { targets: ["home", "relic"], modes: [0, 1], payRepeats: [0] })).state;
    expect(done.permanents.home?.damage).toBe(4);
    expect(done.permanents.relic).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Chemtech Cask", () => {
  const board = (turn: "p1" | "p2") => {
    const state = makeState({
      p1: { hand: ["pre"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(mind.chemtechCask, "cask"), as(mind.premonition, "pre"), ...["d1", "d2", "d3"].map((id) => unit(id))],
      permanents: [{ cardId: "cask" }],
    });
    return { ...state, turn: { player: turn, phase: "main" as const, number: 2 } };
  };
  it("a spell played on an opponent's turn: may exhaust it for a Gold", () => {
    // In reply to their spell: with it on the chain, p1 gets priority.
    const start = board("p2");
    const theirs: GameState = {
      ...start,
      players: { ...start.players, p2: { ...seatOf(start, "p2"), hand: ["ping"] } },
      cards: { ...start.cards, ping: spellDoing("ping", { op: "draw", count: 0 }) },
    };
    const cast = take(theirs, { type: "playSpell", playerId: "p2", cardId: "ping" }).state;
    const passed = take(cast, { type: "passPriority", playerId: "p2" }).state;
    const done = settle(play(passed, "pre"), yes).state;
    expect(done.permanents.cask?.exhausted).toBe(true);
    expect(named(done, "Gold", "p1").length).toBe(1);
  });
  it("on your own turn, nothing", () => {
    const done = settle(play(board("p1"), "pre"), yes).state;
    expect(done.permanents.cask?.exhausted).toBe(false);
    expect(named(done, "Gold").length).toBe(0);
  });
  /** p2's turn, their spell on the chain. */
  const answering = (extra: Partial<GameState> = {}) => {
    const start = { ...board("p2"), ...extra };
    const theirs: GameState = {
      ...start,
      players: { ...start.players, p2: { ...seatOf(start, "p2"), hand: ["ping"] } },
      cards: { ...start.cards, ping: spellDoing("ping", { op: "draw", count: 0 }) },
    };
    return take(theirs, { type: "playSpell", playerId: "p2", cardId: "ping" });
  };
  it("the opponent's own spell doesn't trigger it", () => {
    const cast = answering();
    expect(cast.events.some((e) => e.type === "abilityTriggered" && e.cardId === "cask")).toBe(false);
    expect(cast.state.pending).toBeNull();
  });
  it("the Gold arrives exhausted, ahead of the spell that earned it, and the spell still resolves", () => {
    const passed = take(answering().state, { type: "passPriority", playerId: "p2" }).state;
    const asked = play(passed, "pre").state;
    // R383.3.a — "you may" is asked as the trigger goes on the chain, above the spell.
    expect(asked.pending?.prompt.kind).toBe("confirmOptional");
    expect(asked.chain.map((item) => item.kind)).toEqual(["spell", "spell", "trigger"]);
    const done = settle({ state: asked, events: [] }, yes).state;
    expect(named(done, "Gold", "p1").map((p) => p.exhausted)).toEqual([true]);
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2", "d3"]);
  });
  it("declining leaves it ready, with no Gold", () => {
    const passed = take(answering().state, { type: "passPriority", playerId: "p2" }).state;
    const done = settle(play(passed, "pre"), (o) => o.find((a) => a.type === "decide" && a.perform === false)).state;
    expect(done.permanents.cask?.exhausted).toBe(false);
    expect(named(done, "Gold").length).toBe(0);
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2", "d3"]);
  });
  it("already exhausted, it has nothing to pay with (R383.3.b.1)", () => {
    const start = board("p2");
    const spent = { permanents: { ...start.permanents, cask: { ...start.permanents.cask!, exhausted: true } } };
    const passed = take(answering(spent).state, { type: "passPriority", playerId: "p2" }).state;
    const done = settle(play(passed, "pre"), yes).state;
    expect(named(done, "Gold").length).toBe(0);
    expect(seatOf(done, "p1").hand).toEqual(["d1", "d2", "d3"]);
  });
  it("a [Reaction] spell in a showdown on the opponent's turn counts too", () => {
    const start = makeState({
      p1: { hand: ["pre"], mainDeck: ["d1", "d2", "d3"], runePool: RICH },
      cards: [as(mind.chemtechCask, "cask"), as(mind.premonition, "pre"), ...["d1", "d2", "d3"].map((id) => unit(id)), unit("mine", { might: 5 }), unit("theirs", { might: 2 })],
      permanents: [{ cardId: "cask" }, { cardId: "mine", location: NORTH }, { cardId: "theirs", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const theirTurn: GameState = { ...start, turn: { player: "p2", phase: "main", number: 2 } };
    const attacked = take(theirTurn, { type: "standardMove", playerId: "p2", cardId: "theirs", destination: NORTH }).state;
    expect(attacked.showdown).not.toBeNull();
    const focused = take(attacked, { type: "passFocus", playerId: "p2" }).state;
    const done = settle(play(focused, "pre"), yes).state;
    expect(done.permanents.cask?.exhausted).toBe(true);
    expect(named(done, "Gold", "p1").length).toBe(1);
  });
});

describe("Experimental Hexplate", () => {
  it("[Equip] [Mind]: +1 Might, and the unit is a Mech (so your Mechs' grants reach it)", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(mind.experimentalHexplate, "hex"), as(mind.forecaster, "fc"), unit("host", { might: 2 })],
      permanents: [{ cardId: "hex" }, { cardId: "fc" }, { cardId: "host" }],
    });
    expect(keywordsOf(state, "host")).not.toContain("vision");
    const done = settle(activate(state, "hex", 0, ["host"])).state;
    expect(done.permanents.hex?.attachedTo).toBe("host");
    expect(mightOf(done, "host")).toBe(3);
    expect(tagsOf(done, "host")).toContain("Mech");
    expect(keywordsOf(done, "host")).toContain("vision");
    expect(mindPowerOf(done)).toBe(11);
  });
  it("makes the unit 'another Mech' for Breakneck Mech", () => {
    const state = makeState({
      p1: { hand: ["bm"], runePool: RICH },
      cards: [as(mind.breakneckMech, "bm"), { ...mind.experimentalHexplate, id: "hex2" }, unit("host")],
      permanents: [{ cardId: "host" }, { cardId: "hex2", attachedTo: "host" }],
    });
    expect(settle(playUnit(state, "bm")).state.permanents.bm?.exhausted).toBe(false);
  });
});

describe("Hextech Anomaly", () => {
  it("exhaust: pay any amount of [A] to add that much Energy", () => {
    const state = makeState({
      p1: { runePool: pool({ power: { mind: 1 }, universalPower: 2 }) },
      cards: [as(mind.hextechAnomaly, "ha")],
      permanents: [{ cardId: "ha" }],
    });
    const done = settle(activate(state, "ha", 0), naming("2")).state;
    expect(done.permanents.ha?.exhausted).toBe(true);
    expect(energyOf(done)).toBe(2);
    const left = seatOf(done, "p1").runePool.buckets.reduce((s, b) => s + b.universalPower + (b.power.mind ?? 0), 0);
    expect(left).toBe(1);
  });
});

describe("Seal of Insight", () => {
  it("exhaust: [Reaction] add [Mind]", () => {
    const state = makeState({ cards: [as(mind.sealOfInsight, "seal")], permanents: [{ cardId: "seal" }] });
    const done = settle(activate(state, "seal", 0)).state;
    expect(mindPowerOf(done)).toBe(1);
    expect(done.permanents.seal?.exhausted).toBe(true);
  });
});

describe("Temporal Portal", () => {
  const board = () =>
    makeState({
      p1: { hand: ["pre", "pre2"], mainDeck: ["d1", "d2", "d3", "d4", "d5", "d6", "d7"], runePool: RICH },
      cards: [as(mind.temporalPortal, "tp"), as(mind.premonition, "pre"), { ...mind.premonition, id: "pre2" }, ...["d1", "d2", "d3", "d4", "d5", "d6", "d7"].map((id) => unit(id))],
      permanents: [{ cardId: "tp" }],
    });
  it("[A], exhaust: the next spell you play this turn has [Repeat] equal to its cost", () => {
    const portal = settle(activate(board(), "tp", 0)).state;
    expect(portal.permanents.tp?.exhausted).toBe(true);
    expect(totalCostOf(portal, "p1", "pre", { payRepeats: [0] })).toEqual({ energy: 4, power: { mind: 6 }, anyPower: 0 });
    const done = settle(play(portal, "pre", { payRepeats: [0] })).state;
    // Draw 3, twice.
    expect(seatOf(done, "p1").hand).toEqual(["pre2", "d1", "d2", "d3", "d4", "d5", "d6"]);
    // Spent: the spell after it has no [Repeat] to pay.
    expect(applyAction(done, { type: "playSpell", playerId: "p1", cardId: "pre2", payRepeats: [0] }).ok).toBe(false);
  });
});

describe("The Zero Drive", () => {
  it("its unit, dying, is banished with it; banishing it plays that unit back", () => {
    const state = makeState({
      p1: { hand: ["slay"], runePool: RICH },
      cards: [as(mind.theZeroDrive, "zd"), unit("host", { might: 2 }), spellDoing("slay", kill(0), [{ type: "unit" }])],
      permanents: [{ cardId: "zd" }, { cardId: "host" }],
    });
    const equipped = settle(activate(state, "zd", 0, ["host"])).state;
    expect(mightOf(equipped, "host")).toBe(4);
    // While attached, "use only if unattached" keeps the second ability off.
    expect(applyAction(equipped, { type: "activateAbility", playerId: "p1", sourceId: "zd", abilityIndex: 1 }).ok).toBe(false);

    const died = settle(play(equipped, "slay", { targets: ["host"] })).state;
    expect(seatOf(died, "p1").banished).toEqual(["host"]);
    expect(seatOf(died, "p1").trash).toEqual(["slay"]);
    expect(died.banishedWith?.zd).toEqual(["host"]);

    const back = settle(activate(died, "zd", 1)).state;
    expect(back.permanents.host?.location).toEqual(BASE);
    expect(back.permanents.zd).toBeUndefined();
    expect(seatOf(back, "p1").banished).toEqual(["zd"]);
  });
});

describe("World Atlas", () => {
  it("[Equip] [Mind]: +2 Might, and two Gold tokens when the unit holds", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [as(mind.worldAtlas, "atlas"), unit("host", { might: 1 }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "atlas" }, { cardId: "host" }],
      battlefields: [["bf-north", "p1"]],
    });
    const equipped = settle(activate(base, "atlas", 0, ["host"])).state;
    expect(mightOf(equipped, "host")).toBe(3);
    const atNorth: GameState = {
      ...equipped,
      permanents: {
        ...equipped.permanents,
        host: { ...equipped.permanents.host!, location: NORTH },
        atlas: { ...equipped.permanents.atlas!, location: NORTH },
      },
      battlefields: { ...equipped.battlefields, "bf-north": { cardId: "bf-north", controller: "p1", contestedBy: null } },
      turn: { player: "p2", phase: "main", number: 2 },
    };
    const done = settle(take(atNorth, { type: "endTurn", playerId: "p2" })).state;
    expect(named(done, "Gold", "p1").length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["mind-sfd"] ?? [])].sort());
  });
});
