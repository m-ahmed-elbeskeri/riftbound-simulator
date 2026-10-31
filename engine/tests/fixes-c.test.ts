import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, draw, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { controllerOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { permissionSurcharge, validPlayLocations } from "../src/play.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { akshanMischievous, doransBlade } from "../src/decks/body-sfd.js";
import { arachnoidHorror } from "../src/decks/body-unl.js";
import { missFortuneBuccaneer, possession } from "../src/decks/chaos-ogn.js";
import { magmaWurm } from "../src/decks/fury-ogn.js";
import { hostileTakeover } from "../src/decks/multi.js";
import { dragonRoost } from "../src/decks/neutral.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * The rest of the stored-controller family (port/MISMATCHES.md, "fixes-a: more
 * stored-controller reads"). A take-control effect adds a `setController`
 * modifier and never writes `permanent.controller` (R477.1.a). Each block plays
 * its board through `applyAction`, so the golden export (port/GOLDEN.md)
 * carries it to the Rust port.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const P1_BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const P3_BASE: Location = { kind: "base", player: "p3" };
const RICH = pool({ energy: 40, power: { fury: 9, calm: 9, mind: 9, body: 9, chaos: 9, order: 9 }, universalPower: 9 });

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

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [{ type: "unit" }]): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
});

const cast = (state: GameState, cardId: string, targets: CardId[] = [], playerId: PlayerId = "p1") =>
  settle(take(state, { type: "playSpell", playerId, cardId, targets }));
const onTurn = (state: GameState, player: PlayerId): GameState => ({
  ...state,
  turn: { player, phase: "main", number: state.turn.number + 1 },
});
const playUnit = (state: GameState, playerId: PlayerId, cardId: CardId, destination?: Location) =>
  settle(take(state, { type: "playUnitFromHand", playerId, cardId, ...(destination === undefined ? {} : { destination }) }));
const refused = (state: GameState, action: Action) => applyAction(state, action).ok === false;

const POSSESSION = as(possession, "pos");
const NOOP = spellDoing("noop", draw(0), []);

describe("R355.2.b, R477.1.a: a stolen permanent's play permission is its taker's", () => {
  const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
  const board = (granter: CardInstance, north: PlayerId | null = "p2") =>
    makeState({
      p1: { hand: ["pos", "mine"], runePool: RICH },
      p2: { hand: ["theirs"], runePool: RICH },
      cards: [POSSESSION, granter, unit("mine"), unit("theirs"), unit("guard")],
      permanents: [
        { cardId: granter.id, controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", north as PlayerId], "bf-south"],
    });

  it("a stolen Miss Fortune, Buccaneer: the taker's units may go to an open battlefield, her previous controller's may not", () => {
    const state = board(as(missFortuneBuccaneer, "mf"));
    expect(validPlayLocations(state, "p2", "theirs")).toContainEqual(SOUTH);
    expect(validPlayLocations(state, "p1", "mine")).not.toContainEqual(SOUTH);

    const taken = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pos", targets: ["mf"] })).state;
    expect(controllerOf(taken, "mf")).toBe("p1");
    expect(validPlayLocations(taken, "p1", "mine")).toContainEqual(SOUTH);
    expect(validPlayLocations(taken, "p2", "theirs")).not.toContainEqual(SOUTH);

    const played = playUnit(taken, "p1", "mine", SOUTH).state;
    expect(played.permanents.mine?.location).toEqual(SOUTH);
    const open = { ...onTurn(taken, "p2") };
    expect(refused(open, { type: "playUnitFromHand", playerId: "p2", cardId: "theirs", destination: SOUTH })).toBe(true);
  });

  it("a stolen Arachnoid Horror: 'enemyAlone' answers to the taker", () => {
    const horror = as(arachnoidHorror, "horror");
    const state = makeState({
      p1: { hand: ["pos", "mine"], runePool: RICH },
      p2: { hand: ["theirs"], runePool: RICH },
      cards: [POSSESSION, horror, unit("mine"), unit("theirs"), unit("guard"), unit("alone1"), unit("alone2")],
      permanents: [
        { cardId: "horror", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
        { cardId: "alone1", controller: "p2", location: SOUTH },
        { cardId: "alone2", controller: "p1", location: { kind: "battlefield", id: "bf-east" } },
      ],
      battlefields: [["bf-north", "p2"], ["bf-south", "p2"], ["bf-east", "p1"]],
    });
    const taken = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pos", targets: ["horror"] })).state;
    expect(validPlayLocations(taken, "p1", "mine")).toContainEqual(SOUTH);
    expect(validPlayLocations(taken, "p2", "theirs")).not.toContainEqual({ kind: "battlefield", id: "bf-east" });
  });

  it("Dragon Roost's surcharge is waived by the taker's permission, not by her previous controller's (R356.2)", () => {
    const roost = as(dragonRoost, "bf-south");
    const drake = unit("drake", { tags: ["Dragon"] });
    const drake2 = unit("drake2", { tags: ["Dragon"] });
    const state = makeState({
      p1: { hand: ["pos", "drake"], runePool: pool({ energy: 40, power: { chaos: 9 } }) },
      p2: { hand: ["drake2"], runePool: pool({ energy: 40 }) },
      cards: [POSSESSION, as(missFortuneBuccaneer, "mf"), unit("guard"), drake, drake2, roost],
      permanents: [
        { cardId: "mf", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    expect(permissionSurcharge(state, "p2", "drake2", SOUTH)).toBeUndefined();

    const taken = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pos", targets: ["mf"] })).state;
    expect(permissionSurcharge(taken, "p1", "drake", SOUTH)).toBeUndefined();
    expect(permissionSurcharge(taken, "p2", "drake2", SOUTH)).toEqual({ energy: 0, power: {}, anyPower: 2 });

    const dry: GameState = {
      ...taken,
      players: { ...taken.players, p1: { ...seatOf(taken, "p1"), runePool: pool({ energy: 40 }) } },
    };
    expect(playUnit(dry, "p1", "drake", SOUTH).state.permanents.drake?.location).toEqual(SOUTH);
    expect(refused(onTurn(taken, "p2"), { type: "playUnitFromHand", playerId: "p2", cardId: "drake2", destination: SOUTH })).toBe(true);
  });
});

describe("R369.3, R477.1.a: a stolen 'enter ready' is its taker's", () => {
  it("a stolen Magma Wurm: the taker's units enter ready, her previous controller's do not", () => {
    const state = makeState({
      p1: { hand: ["pos", "mine"], runePool: RICH },
      p2: { hand: ["theirs"], runePool: RICH },
      cards: [POSSESSION, as(magmaWurm, "wurm"), unit("mine"), unit("theirs"), unit("guard")],
      permanents: [
        { cardId: "wurm", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    const taken = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pos", targets: ["wurm"] })).state;
    expect(playUnit(taken, "p1", "mine").state.permanents.mine?.exhausted).toBe(false);
    expect(playUnit(onTurn(taken, "p2"), "p2", "theirs").state.permanents.theirs?.exhausted).toBe(true);
  });

  it("'other units enter ready' with a condition asks it of the source's current controller", () => {
    // No printed card has both yet (Firebrand Raider has no condition), so this
    // fixture is what shows the read: the XP asked about is the taker's.
    const raider = unit("raider", {
      abilities: [{ kind: "entryReplacement", ready: true, forOtherUnits: true, when: { kind: "hasXP", atLeast: 3 } }],
    });
    const state = makeState({
      p1: { hand: ["pos", "mine"], runePool: RICH, xp: 5 },
      p2: { runePool: RICH },
      cards: [POSSESSION, raider, unit("mine"), unit("guard")],
      permanents: [
        { cardId: "raider", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    const taken = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pos", targets: ["raider"] })).state;
    expect(playUnit(taken, "p1", "mine").state.permanents.mine?.exhausted).toBe(false);
  });
});

describe("R477.1.a: `detached` names the gear's current controller", () => {
  const CLIP = spellDoing("clip", { op: "attachGear", gearIndex: 1, unitIndex: 0 }, [{ type: "unit" }, { type: "gear" }]);
  const UNCLIP = spellDoing("unclip", { op: "detach", targetIndex: 0 }, [{ type: "gear" }]);
  /** Akshan moves p2's blade to p1's base; p1 puts it on a unit of p1's. */
  const armed = (): GameState => {
    const state = makeState({
      p1: { hand: ["ak", "clip", "unclip"], runePool: RICH },
      p2: { hand: ["ak2"], runePool: RICH },
      cards: [as(akshanMischievous, "ak"), as(akshanMischievous, "ak2"), as(doransBlade, "blade"), unit("pal"), CLIP, UNCLIP],
      permanents: [{ cardId: "blade", controller: "p2" }, { cardId: "pal" }],
      battlefields: ["bf-north"],
    });
    const taken = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "ak", payOptional: true }), naming("blade")).state;
    expect(controllerOf(taken, "blade")).toBe("p1");
    const clipped = cast(taken, "clip", ["pal", "blade"]).state;
    expect(clipped.permanents.blade?.attachedTo).toBe("pal");
    return clipped;
  };

  it("the detach effect", () => {
    const done = cast(armed(), "unclip", ["blade"]);
    expect(done.events.find((e) => e.type === "detached")).toMatchObject({ playerId: "p1", cardId: "blade", fromCardId: "pal" });
    // It is Akshan's taker's gear still, so it is already home.
    expect(done.state.permanents.blade?.location).toEqual(P1_BASE);
  });

  it("Akshan taking a gear off a unit names who had it, not who first brought it", () => {
    const done = settle(take(onTurn(armed(), "p2"), { type: "playUnitFromHand", playerId: "p2", cardId: "ak2", payOptional: true }), naming("blade"));
    expect(done.events.find((e) => e.type === "detached")).toMatchObject({ playerId: "p1", cardId: "blade", fromCardId: "pal" });
    expect(controllerOf(done.state, "blade")).toBe("p2");
  });
});

describe("R652.1, R651.3: a player who concedes takes what they control with them", () => {
  const seats = (extra: { cards?: CardInstance[]; permanents?: NonNullable<Parameters<typeof makeState>[0]>["permanents"] } = {}) =>
    makeState({
      p1: { hand: ["pos"], runePool: RICH },
      p2: { hand: ["pos2", "ht"], runePool: RICH },
      p3: { hand: ["ht3"], runePool: RICH },
      cards: [POSSESSION, as(possession, "pos2"), as(hostileTakeover, "ht"), as(hostileTakeover, "ht3"), unit("loot", { might: 2 }), unit("guard"), ...(extra.cards ?? [])],
      permanents: [
        { cardId: "loot", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
        ...(extra.permanents ?? []),
      ],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });

  it("a stolen unit is banished with its taker, to its owner's banishment", () => {
    const taken = cast(seats(), "pos", ["loot"]).state;
    expect(controllerOf(taken, "loot")).toBe("p1");
    const left = take(taken, { type: "concede", playerId: "p1" });
    expect(left.state.permanents.loot).toBeUndefined();
    expect(seatOf(left.state, "p2").banished).toContain("loot");
    expect(left.events).toContainEqual({ type: "banished", playerId: "p2", cardId: "loot" });
    // R124: gone from the board, it keeps nothing that named it there.
    expect(left.state.modifiers.some((m) => m.targetId === "loot")).toBe(false);
  });

  it("a gear they hold with Akshan goes with them, to its owner's banishment", () => {
    const start = seats({ cards: [as(akshanMischievous, "ak"), as(doransBlade, "blade")], permanents: [{ cardId: "blade", controller: "p2" }] });
    const hand: GameState = { ...start, players: { ...start.players, p1: { ...seatOf(start, "p1"), hand: ["ak"] } } };
    const taken = settle(take(hand, { type: "playUnitFromHand", playerId: "p1", cardId: "ak", payOptional: true }), naming("blade")).state;
    expect(controllerOf(taken, "blade")).toBe("p1");
    const left = take(taken, { type: "concede", playerId: "p1" }).state;
    expect(left.permanents.blade).toBeUndefined();
    expect(seatOf(left, "p2").banished).toContain("blade");
  });

  it("a stolen token ceases to exist instead of reaching a banishment (R186.1)", () => {
    const taken = cast(
      seats({
        cards: [unit("tok", { isToken: true })],
        permanents: [{ cardId: "tok", controller: "p2", location: NORTH }],
      }),
      "pos",
      ["tok"],
    ).state;
    const left = take(taken, { type: "concede", playerId: "p1" }).state;
    expect(left.permanents.tok).toBeUndefined();
    expect(seatOf(left, "p2").banished).not.toContain("tok");
  });

  it("the previous controller's gear on a stolen unit stays in the game and goes home", () => {
    const taken = cast(
      seats({
        cards: [as(doransBlade, "blade")],
        permanents: [{ cardId: "blade", controller: "p2", location: NORTH, attachedTo: "loot" }],
      }),
      "pos",
      ["loot"],
    ).state;
    expect(taken.permanents.blade?.location).toEqual(P1_BASE);
    const left = take(taken, { type: "concede", playerId: "p1" }).state;
    expect(left.permanents.blade?.attachedTo).toBeUndefined();
    expect(left.permanents.blade?.location).toEqual(P2_BASE);
  });

  it("a unit they took and someone else then took stays, and their claim on it is gone", () => {
    // p2 takes p1's unit, walks it to an empty battlefield, p3 takes it for the turn.
    const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
    const start = seats({ cards: [unit("mine", { might: 2 })], permanents: [{ cardId: "mine", controller: "p1", location: NORTH }] });
    const byP2 = cast(onTurn(start, "p2"), "pos2", ["mine"], "p2").state;
    expect(controllerOf(byP2, "mine")).toBe("p2");
    const walked: GameState = { ...byP2, permanents: { ...byP2.permanents, mine: { ...byP2.permanents.mine!, location: SOUTH } } };
    const byP3 = settle(take(onTurn(walked, "p3"), { type: "playSpell", playerId: "p3", cardId: "ht3", targets: ["mine"] })).state;
    expect(controllerOf(byP3, "mine")).toBe("p3");

    const left = settle(take(byP3, { type: "concede", playerId: "p2" })).state;
    expect(left.permanents.mine).toBeDefined();
    expect(seatOf(left, "p1").banished).not.toContain("mine");
    expect(left.modifiers.some((m) => m.modification.op === "setController" && m.modification.player === "p2")).toBe(false);

    // Hostile Takeover's end: control falls to p1, not to the seat that left.
    const ended = settle(take(left, { type: "endTurn", playerId: "p3" })).state;
    expect(controllerOf(ended, "mine")).toBe("p1");
    expect(ended.permanents.mine?.location).toEqual(P1_BASE);
  });

  it("a card they played of someone else's, now under a third player, stays and belongs to its owner", () => {
    // Stored under the seat that leaves, owned by p3 (a card played from another
    // player's banishment, abilities.ts `playBanishedTarget`), held by p1 for now.
    const start = seats({ cards: [unit("loan", { might: 2 })], permanents: [{ cardId: "loan", controller: "p2", location: NORTH }] });
    const owned: GameState = { ...start, permanents: { ...start.permanents, loan: { ...start.permanents.loan!, owner: "p3" } } };
    const held = cast(owned, "pos", ["loan"]).state;
    expect(controllerOf(held, "loan")).toBe("p1");
    const left = take(held, { type: "concede", playerId: "p2" }).state;
    expect(left.permanents.loan?.controller).toBe("p3");
    expect(controllerOf(left, "loan")).toBe("p1");
  });

  it("their unit a third player took stays, R652.1's 'currently control' and 'own' are both no", () => {
    const start = seats({ cards: [unit("lent", { might: 2 })], permanents: [{ cardId: "lent", controller: "p3", location: NORTH }] });
    const taken = cast(start, "pos", ["lent"]).state;
    const left = take(taken, { type: "concede", playerId: "p2" }).state;
    expect(controllerOf(left, "lent")).toBe("p1");
    expect(left.permanents.lent?.location).toEqual(P1_BASE);
  });
});

describe("R149.3, R323.6: a cleanup recalls what stands in a base other than its controller's", () => {
  const BLADE = as(doransBlade, "blade");
  const SLAY = spellDoing("slay", kill(0));
  const UNCLIP = spellDoing("unclip", { op: "detach", targetIndex: 0 }, [{ type: "gear" }]);
  const stolenWearer = (): GameState => {
    const state = makeState({
      p1: { hand: ["pos", "slay", "unclip"], runePool: RICH },
      p2: { runePool: RICH },
      cards: [POSSESSION, BLADE, SLAY, UNCLIP, unit("wearer", { might: 3 }), unit("guard")],
      permanents: [
        { cardId: "wearer", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
        { cardId: "blade", controller: "p2", location: NORTH, attachedTo: "wearer" },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "playSpell", playerId: "p1", cardId: "pos", targets: ["wearer"] })).state;
  };

  it("R107.1.c.1, R718.5.f: while attached, the previous controller's gear rides along and stays", () => {
    const taken = stolenWearer();
    expect(controllerOf(taken, "blade")).toBe("p2");
    expect(taken.permanents.blade?.attachedTo).toBe("wearer");
    expect(taken.permanents.blade?.location).toEqual(P1_BASE);
  });

  it("the stolen wearer dies: the gear goes to its controller's base", () => {
    const done = cast(stolenWearer(), "slay", ["wearer"]);
    expect(done.state.permanents.blade?.attachedTo).toBeUndefined();
    expect(done.state.permanents.blade?.location).toEqual(P2_BASE);
    expect(done.events).toContainEqual({ type: "gearRecalled", playerId: "p2", cardId: "blade" });
  });

  it("the gear comes off the stolen wearer: it goes home too", () => {
    const done = cast(stolenWearer(), "unclip", ["blade"]);
    expect(done.state.permanents.blade?.location).toEqual(P2_BASE);
    expect(done.events).toContainEqual({ type: "gearRecalled", playerId: "p2", cardId: "blade" });
  });

  it("R830.1.b.3 spares [Deploy] only at a battlefield: in another's base it is recalled", () => {
    const state = makeState({
      p1: { hand: ["noop"], runePool: RICH },
      cards: [NOOP, unit("planted", { type: "gear", keywords: ["deploy"] }), unit("rooted", { type: "gear", keywords: ["deploy"] })],
      permanents: [
        { cardId: "planted", controller: "p2", location: P1_BASE },
        { cardId: "rooted", controller: "p1", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    const done = cast(state, "noop").state;
    expect(done.permanents.planted?.location).toEqual(P2_BASE);
    expect(done.permanents.rooted?.location).toEqual(NORTH);
  });

  it("R323.6 names every unattached permanent: a unit in the wrong base is recalled as a unit", () => {
    // No card leaves a unit there today: every take-control effect in the pool
    // recalls or targets a battlefield, so this board is a fixture.
    const state = makeState({
      p1: { hand: ["noop"], runePool: RICH },
      p3: {},
      cards: [NOOP, unit("astray")],
      permanents: [{ cardId: "astray", controller: "p2", location: P3_BASE }],
    });
    const done = cast(state, "noop");
    expect(done.state.permanents.astray?.location).toEqual(P2_BASE);
    expect(done.events).toContainEqual({ type: "unitRecalled", playerId: "p2", cardId: "astray" });
  });

  it("a unit attached in a base other than its own stays, and what is home is not touched", () => {
    const taken = stolenWearer();
    const done = cast({ ...taken, cards: { ...taken.cards, noop: NOOP }, players: { ...taken.players, p1: { ...seatOf(taken, "p1"), hand: ["noop"] } } }, "noop");
    expect(done.state.permanents.wearer?.location).toEqual(P1_BASE);
    expect(done.state.permanents.blade?.location).toEqual(P1_BASE);
    expect(done.events.some((e) => e.type === "gearRecalled" || e.type === "unitRecalled")).toBe(false);
  });
});

describe("`damageDealt.playerId` is the damaged unit's controller, whoever dealt it", () => {
  const ZAP = spellDoing("zap", dealDamage(1));
  const ZAP2 = spellDoing("zap2", dealDamage(1));
  // No printed card watches a friendly or enemy unit being damaged: the pool's
  // are `self` and `any`. These show what the subject reads, R477.1.a.
  const watching = (id: string, subject: "friendly" | "enemy"): CardInstance =>
    unit(id, { abilities: [{ kind: "triggered", trigger: { on: "damaged", subject }, effect: draw(1) }] });

  const board = (cards: CardInstance[], permanents: NonNullable<Parameters<typeof makeState>[0]>["permanents"]) =>
    makeState({
      p1: { hand: ["zap", "pos"], runePool: RICH, mainDeck: ["d1"] },
      p2: { hand: ["zap2"], runePool: RICH, mainDeck: ["d2"] },
      cards: [ZAP, ZAP2, POSSESSION, unit("d1"), unit("d2"), unit("mine", { might: 5 }), unit("theirs", { might: 5 }), ...cards],
      permanents: [{ cardId: "mine" }, { cardId: "theirs", controller: "p2" }, ...(permanents ?? [])],
      battlefields: [["bf-north", "p2"]],
    });

  it("a spell on an enemy unit: the event names its controller, not the caster", () => {
    const done = cast(board([], []), "zap", ["theirs"]);
    expect(done.events).toContainEqual({ type: "damageDealt", playerId: "p2", cardId: "theirs", amount: 1 });
  });

  it("a stolen unit: the event names its taker", () => {
    const state = board([unit("loot", { might: 5 }), unit("guard")], [
      { cardId: "loot", controller: "p2", location: NORTH },
      { cardId: "guard", controller: "p2", location: NORTH },
    ]);
    const taken = cast(state, "pos", ["loot"]).state;
    const done = cast(onTurn(taken, "p2"), "zap2", ["loot"], "p2");
    expect(done.events).toContainEqual({ type: "damageDealt", playerId: "p1", cardId: "loot", amount: 1 });
  });

  it("a `friendly` watcher fires for its own unit under an enemy spell, not for the enemy's under its own", () => {
    const state = board([watching("w1", "friendly"), watching("w2", "friendly")], [
      { cardId: "w1" },
      { cardId: "w2", controller: "p2" },
    ]);
    const done = cast(state, "zap", ["theirs"]).state;
    expect(seatOf(done, "p2").hand).toContain("d2");
    expect(seatOf(done, "p1").hand).not.toContain("d1");
  });

  it("an `enemy` watcher fires for the enemy's unit under its own spell", () => {
    const state = board([watching("w1", "enemy"), watching("w2", "enemy")], [
      { cardId: "w1" },
      { cardId: "w2", controller: "p2" },
    ]);
    const done = cast(state, "zap", ["theirs"]).state;
    expect(seatOf(done, "p1").hand).toContain("d1");
    expect(seatOf(done, "p2").hand).not.toContain("d2");
  });
});
