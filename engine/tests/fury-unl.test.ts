import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, kill } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as fury from "../src/decks/fury-unl.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { fury: 9 }, universalPower: 9 });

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
const activate = (state: GameState, sourceId: string, targets: CardId[] = [], abilityIndex = 0) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, targets });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], energy = 0): CardInstance => ({
  ...unit(id, { type: "spell", cost: { energy, power: {}, anyPower: 0 } }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const abilityFired = (events: GameEvent[], cardId: string) =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === cardId).length;

// ---------------------------------------------------------------------------
// Keyword units.
// ---------------------------------------------------------------------------

describe("keyword units", () => {
  it("Rengar, Unseen has Accelerate, Assault 2, Deflect and Ganking; Sharkling has Accelerate and Assault 4", () => {
    const state = makeState({ cards: [as(fury.rengarUnseen, "ren"), as(fury.sharkling, "shark")], permanents: [{ cardId: "ren" }, { cardId: "shark" }] });
    expect(keywordsOf(state, "ren")).toEqual(expect.arrayContaining(["accelerate", "assault", "deflect", "ganking"]));
    expect(characteristicsOf(state, "ren").assault).toBe(2);
    expect(keywordsOf(state, "shark")).toEqual(expect.arrayContaining(["accelerate", "assault"]));
    expect(characteristicsOf(state, "shark").assault).toBe(4);
  });
  it("Revna has Ganking", () => {
    const state = makeState({ cards: [as(fury.revnaTheLorekeeper, "rev")], permanents: [{ cardId: "rev" }] });
    expect(keywordsOf(state, "rev")).toContain("ganking");
  });
});

// ---------------------------------------------------------------------------
// Entering ready.
// ---------------------------------------------------------------------------

describe("Arena Kingpin", () => {
  it("enters ready, and exhausts to give a unit +3 [M] this turn", () => {
    const state = makeState({ p1: { hand: ["ak"], runePool: RICH }, cards: [as(fury.arenaKingpin, "ak"), unit("ally", { might: 2 })], permanents: [{ cardId: "ally" }] });
    const entered = settle(playUnit(state, "ak")).state;
    expect(entered.permanents.ak?.exhausted).toBe(false);
    const done = settle(activate(entered, "ak", ["ally"], 1)).state;
    expect(mightOf(done, "ally")).toBe(5);
    expect(done.permanents.ak?.exhausted).toBe(true);
  });
});

describe("Scorchclaw", () => {
  const board = (xp: number) =>
    makeState({ p1: { hand: ["sc"], runePool: RICH, xp }, cards: [as(fury.scorchclaw, "sc")] });
  it("[Level 3]: +1 [M] and enters ready", () => {
    const done = settle(playUnit(board(3), "sc")).state;
    expect(done.permanents.sc?.exhausted).toBe(false);
    expect(mightOf(done, "sc")).toBe(4);
    expect(characteristicsOf(done, "sc").hunt).toBe(2);
  });
  it("below level 3: enters exhausted as a 3", () => {
    const done = settle(playUnit(board(2), "sc")).state;
    expect(done.permanents.sc?.exhausted).toBe(true);
    expect(mightOf(done, "sc")).toBe(3);
  });
});

describe("Towering Pairofant", () => {
  const board = () =>
    makeState({
      p1: { hand: ["tp", "slay"], runePool: RICH },
      cards: [as(fury.toweringPairofant, "tp"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
  it("enters exhausted when no unit has died this turn", () => {
    const done = settle(playUnit(board(), "tp")).state;
    expect(done.permanents.tp?.exhausted).toBe(true);
    expect(keywordsOf(done, "tp")).toContain("assault");
  });
  it("enters ready once a unit has died this turn", () => {
    const killed = settle(play(board(), "slay", { targets: ["foe"] })).state;
    expect(killed.permanents.foe).toBeUndefined();
    expect(settle(playUnit(killed, "tp")).state.permanents.tp?.exhausted).toBe(false);
  });
});

describe("Undying Legion", () => {
  const board = (playedOther: boolean) => {
    const state = makeState({
      p1: { trash: ["ul"], runePool: pool({ energy: 3, power: { fury: 1 } }) },
      cards: [as(fury.undyingLegion, "ul"), unit("other")],
    });
    return playedOther ? { ...state, playedThisTurn: { ...state.playedThisTurn, p1: ["other"] } } : state;
  };
  it("[Legion]: may be played from the trash for [3][Fury]", () => {
    const done = settle(playUnit(board(true), "ul")).state;
    expect(done.permanents.ul?.location).toEqual(BASE);
    expect(seatOf(done, "p1").trash).toEqual([]);
    // The whole [3][Fury] was paid.
    const left = seatOf(done, "p1").runePool.buckets;
    expect(left.every((b) => b.energy === 0 && (b.power.fury ?? 0) === 0)).toBe(true);
  });
  it("the trash play needs the [Fury] its hand cost doesn't", () => {
    const poor = board(true);
    const noFury: GameState = { ...poor, players: { ...poor.players, p1: { ...seatOf(poor, "p1"), runePool: pool({ energy: 3 }) } } };
    expect(applyAction(noFury, { type: "playUnitFromHand", playerId: "p1", cardId: "ul" }).ok).toBe(false);
    const inHand: GameState = { ...noFury, players: { ...noFury.players, p1: { ...seatOf(noFury, "p1"), trash: [], hand: ["ul"] } } };
    expect(applyAction(inHand, { type: "playUnitFromHand", playerId: "p1", cardId: "ul" }).ok).toBe(true);
  });
  it("not without another card played this turn", () => {
    expect(applyAction(board(false), { type: "playUnitFromHand", playerId: "p1", cardId: "ul" }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Spending on spells.
// ---------------------------------------------------------------------------

describe("Prepared Neophyte and Revna the Lorekeeper", () => {
  const board = () =>
    makeState({
      p1: { hand: ["big", "small"], runePool: RICH },
      cards: [as(fury.preparedNeophyte, "pn"), as(fury.revnaTheLorekeeper, "rev"), spellDoing("big", { op: "draw", count: 0 }, [], 4), spellDoing("small", { op: "draw", count: 0 }, [], 3)],
      permanents: [{ cardId: "pn" }, { cardId: "rev", exhausted: true }],
    });
  it("after spending [4] on a spell: Neophyte has +4 [M] and Revna readies", () => {
    expect(mightOf(board(), "pn")).toBe(1);
    const done = settle(play(board(), "big")).state;
    expect(mightOf(done, "pn")).toBe(5);
    expect(done.permanents.rev?.exhausted).toBe(false);
  });
  it("spending [3] does neither", () => {
    const done = settle(play(board(), "small")).state;
    expect(mightOf(done, "pn")).toBe(1);
    expect(done.permanents.rev?.exhausted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Conquering.
// ---------------------------------------------------------------------------

describe("Inviolus Vox", () => {
  it("when it conquers, gives a friendly unit +8 [M] this turn", () => {
    const state = makeState({
      cards: [as(fury.inviolusVox, "vox"), unit("weak", { might: 1 })],
      permanents: [{ cardId: "vox" }, { cardId: "weak", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "vox", destination: NORTH }), naming("vox")).state;
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(mightOf(done, "vox")).toBe(16);
  });
});

describe("Red Brambleback", () => {
  it("its conquer effects for conquering here trigger an additional time, its own included", () => {
    const state = makeState({
      cards: [as(fury.redBrambleback, "bb"), as(fury.inviolusVox, "vox")],
      permanents: [{ cardId: "bb" }, { cardId: "vox" }],
      battlefields: ["bf-north"],
    });
    // The first buff to Brambleback, the second to Vox; +8 always to Vox.
    let buffs = 0;
    const prefer = (options: Action[], s: GameState) => {
      const prompt = s.pending?.prompt;
      const item = prompt?.kind === "chooseTargets" ? s.chain[prompt.chainIndex] : undefined;
      if (item?.kind === "trigger" && item.sourceId === "bb") return naming(buffs++ === 0 ? "bb" : "vox")(options);
      return naming("vox")(options);
    };
    const run = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "bb", destination: NORTH, alsoMove: ["vox"] }), prefer);
    expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(abilityFired(run.events, "bb")).toBe(2);
    expect(abilityFired(run.events, "vox")).toBe(2);
    expect(run.state.permanents.bb?.buffed).toBe(true);
    expect(run.state.permanents.vox?.buffed).toBe(true);
    // Vox: 8, plus a buff, plus two +8s.
    expect(mightOf(run.state, "vox")).toBe(25);
  });
});

describe("Yeti Brawler", () => {
  const conquer = (defender: number) => {
    const state = makeState({
      cards: [as(fury.yetiBrawler, "yeti"), unit("weak", { might: defender })],
      permanents: [{ cardId: "yeti" }, { cardId: "weak", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "yeti", destination: NORTH })).state;
  };
  const golds = (state: GameState) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === "Gold");
  it("conquering with 3+ excess damage plays two Gold tokens exhausted", () => {
    const done = conquer(1);
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(golds(done)).toHaveLength(2);
    expect(golds(done).every((g) => g.exhausted)).toBe(true);
  });
  it("not with less", () => {
    const done = conquer(4);
    expect(done.battlefields["bf-north"]?.controller).toBe("p1");
    expect(golds(done)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Hidden.
// ---------------------------------------------------------------------------

describe("Katarina, Reckless", () => {
  it("when you hide a card, she readies", () => {
    const state = makeState({
      p1: { hand: ["lt"], runePool: RICH },
      cards: [as(fury.katarinaReckless, "kat"), as(fury.lotusTrap, "lt"), unit("guard")],
      // R190.4.c — control needs a unit there to survive the cleanup.
      permanents: [{ cardId: "kat", exhausted: true }, { cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "hide", playerId: "p1", cardId: "lt", battlefieldId: "bf-north" })).state;
    expect(done.facedown["bf-north"]?.cardId).toBe("lt");
    expect(done.permanents.kat?.exhausted).toBe(false);
  });

  it("when you play a card from face down she deals 2 to an enemy unit, and Mischievous Marai deals 2 to one here", () => {
    const base = makeState({
      cards: [as(fury.katarinaReckless, "kat"), as(fury.mischievousMarai, "mm"), unit("here", { might: 9 }), unit("away", { might: 9 })],
      permanents: [{ cardId: "kat" }, { cardId: "here", controller: "p2", location: NORTH }, { cardId: "away", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    const state: GameState = { ...base, turn: { ...base.turn, number: 3 }, facedown: { "bf-north": { cardId: "mm", controller: "p1", hiddenOnTurn: 1 } } };
    const run = settle(playUnit(state, "mm", { destination: NORTH }), (options, s) =>
      s.pending?.prompt.kind === "chooseTargets" && s.chain[s.pending.prompt.chainIndex]?.kind === "trigger" &&
      (s.chain[s.pending.prompt.chainIndex] as { sourceId: string }).sourceId === "kat"
        ? naming("away")(options)
        : naming("here")(options),
    );
    expect(run.state.permanents.mm?.location).toEqual(NORTH);
    expect(run.state.permanents.here?.damage).toBe(2);
    expect(run.state.permanents.away?.damage).toBe(2);
  });

  it("Mischievous Marai played to base deals nothing", () => {
    const state = makeState({
      p1: { hand: ["mm"], runePool: RICH },
      cards: [as(fury.mischievousMarai, "mm"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const run = settle(playUnit(state, "mm"));
    expect(abilityFired(run.events, "mm")).toBe(0);
    expect(run.state.permanents.foe?.damage).toBe(0);
  });
});

describe("Lotus Trap", () => {
  it("doubles all damage dealt to the chosen unit this turn", () => {
    const state = makeState({ p1: { hand: ["lt"], runePool: RICH }, cards: [as(fury.lotusTrap, "lt"), unit("foe", { might: 9 })], permanents: [{ cardId: "foe", controller: "p2" }] });
    const trapped = settle(play(state, "lt", { targets: ["foe"] })).state;
    const hit = execute(trapped, dealDamage(2), { controller: "p1", sourceId: "x", targets: ["foe"] }).state;
    expect(hit.permanents.foe?.damage).toBe(4);
    // "All damage": the doubling is not used up by the first hit.
    const again = execute(hit, dealDamage(1), { controller: "p2", sourceId: "y", targets: ["foe"] }).state;
    expect(again.permanents.foe?.damage).toBe(6);
    expect(keywordsOf(trapped, "lt")).toEqual(expect.arrayContaining(["hidden", "reaction"]));
  });
});

describe("Monster Harpoon", () => {
  const board = (facedown: boolean) => {
    const state = makeState({
      p1: { hand: ["mh"], runePool: RICH },
      cards: [as(fury.monsterHarpoon, "mh"), unit("foe", { might: 9 }), unit("secret", { keywords: ["hidden"] }), unit("guard")],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }, { cardId: "guard", location: SOUTH }],
      battlefields: [["bf-north", "p2"], ["bf-south", "p1"]],
    });
    return facedown ? { ...state, facedown: { "bf-south": { cardId: "secret", controller: "p1" as const, hiddenOnTurn: 1 } } } : state;
  };
  it("deals 2 to a unit at a battlefield", () => {
    expect(settle(play(board(false), "mh", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(2);
  });
  it("deals 4 instead while you control a facedown card", () => {
    expect(settle(play(board(true), "mh", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Showdowns.
// ---------------------------------------------------------------------------

describe("Lord Broadmane and Fresh Beans", () => {
  it("played by Ambush in a showdown: your other units here gain [Assault], and Beans exhausts to draw 1", () => {
    const base = makeState({
      p1: { hand: ["lb"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(fury.lordBroadmane, "lb"), as(fury.freshBeans, "fb"), unit("ally"), unit("home"), unit("d1")],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "home" }, { cardId: "fb" }],
      battlefields: ["bf-north"],
    });
    const state: GameState = {
      ...base,
      battlefields: { ...base.battlefields, "bf-north": { cardId: "bf-north", controller: null, contestedBy: "p1" } },
      showdown: { battlefieldId: "bf-north", attacker: "p1", focus: "p1", consecutivePasses: 0 },
    };
    const run = settle(playUnit(state, "lb", { destination: NORTH }), (o) => yes(o));
    expect(keywordsOf(run.state, "ally")).toContain("assault");
    expect(characteristicsOf(run.state, "ally").assault).toBe(1);
    expect(keywordsOf(run.state, "home")).not.toContain("assault");
    expect(keywordsOf(run.state, "lb")).not.toContain("assault");
    expect(seatOf(run.state, "p1").hand).toEqual(["d1"]);
    expect(run.state.permanents.fb?.exhausted).toBe(true);
  });

  it("Fresh Beans does nothing for a unit played outside a showdown", () => {
    const state = makeState({
      p1: { hand: ["u"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(fury.freshBeans, "fb"), unit("u"), unit("d1")],
      permanents: [{ cardId: "fb" }],
    });
    const run = settle(playUnit(state, "u"), (o) => yes(o));
    expect(seatOf(run.state, "p1").hand).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Activated abilities.
// ---------------------------------------------------------------------------

describe("Vi, Hotheaded", () => {
  it("[2][Fury]: doubles her Might this turn", () => {
    const state = makeState({ p1: { runePool: RICH }, cards: [as(fury.viHotheaded, "vi")], permanents: [{ cardId: "vi" }] });
    expect(keywordsOf(state, "vi")).toContain("deflect");
    expect(mightOf(settle(activate(state, "vi")).state, "vi")).toBe(6);
  });
});

describe("Xerath, Freed", () => {
  const board = (where: Location) =>
    makeState({
      p1: { runePool: RICH },
      cards: [as(fury.xerathFreed, "xer"), unit("foe", { might: 9 })],
      permanents: [{ cardId: "xer", location: where }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
  it("[Fury], exhaust: deals 3 to a unit while he is at a battlefield", () => {
    const done = settle(activate(board(NORTH), "xer", ["foe"])).state;
    expect(done.permanents.foe?.damage).toBe(3);
    expect(done.permanents.xer?.exhausted).toBe(true);
  });
  it("not from his base", () => {
    expect(applyAction(board(BASE), { type: "activateAbility", playerId: "p1", sourceId: "xer", abilityIndex: 0, targets: ["foe"] }).ok).toBe(false);
  });
});

describe("Blighted Battleaxe", () => {
  const board = (where: Location, battlefields: (string | [string, "p1" | "p2"])[]) =>
    makeState({
      p1: { runePool: RICH },
      cards: [as(fury.blightedBattleaxe, "axe"), unit("brute", { might: 3 })],
      permanents: [{ cardId: "axe" }, { cardId: "brute", location: where }],
      battlefields,
    });
  it("[Equip] [1][Fury]: attaches for +4 [M]", () => {
    const done = settle(activate(board(BASE, []), "axe", ["brute"])).state;
    expect(done.permanents.axe?.attachedTo).toBe("brute");
    expect(mightOf(done, "brute")).toBe(7);
  });
  it("at the end of your turn, if its unit didn't conquer: unattach and deal 4 to it", () => {
    const equipped = settle(activate(board(BASE, []), "axe", ["brute"])).state;
    const run = settle(take(equipped, { type: "endTurn", playerId: "p1" }));
    expect(run.events.some((e) => e.type === "detached" && e.cardId === "axe")).toBe(true);
    expect(run.events.some((e) => e.type === "damageDealt" && e.cardId === "brute" && e.amount === 4)).toBe(true);
    // Back to 3 Might with 4 damage marked: it dies.
    expect(run.state.permanents.brute).toBeUndefined();
    expect(run.state.permanents.axe?.attachedTo).toBeUndefined();
  });
  it("not if its unit conquered this turn", () => {
    const equipped = settle(activate(board(BASE, ["bf-north"]), "axe", ["brute"])).state;
    const moved = settle(take(equipped, { type: "standardMove", playerId: "p1", cardId: "brute", destination: NORTH })).state;
    expect(moved.battlefields["bf-north"]?.controller).toBe("p1");
    const run = settle(take(moved, { type: "endTurn", playerId: "p1" }));
    expect(run.events.some((e) => e.type === "detached")).toBe(false);
    expect(run.state.permanents.axe?.attachedTo).toBe("brute");
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Dancing Grenade", () => {
  it("deals 2; each controller may replay it for [A], with a bonus for each hit so far", () => {
    const state = makeState({
      p1: { hand: ["dg"], runePool: pool({ energy: 2, power: { fury: 1 }, universalPower: 1 }) },
      p2: { runePool: pool({ universalPower: 1 }) },
      cards: [as(fury.dancingGrenade, "dg"), unit("mine", { might: 9 }), unit("theirs", { might: 9 })],
      permanents: [{ cardId: "mine" }, { cardId: "theirs", controller: "p2" }],
    });
    const run = settle(play(state, "dg", { targets: ["theirs"] }), (options, s) =>
      s.pending?.player === "p2" ? naming("mine")(options) : naming("theirs")(options),
    );
    // 2 to theirs; p2 replays at mine for 2 + 1; p1 replays at theirs for 2 + 2.
    expect(run.state.permanents.theirs?.damage).toBe(6);
    expect(run.state.permanents.mine?.damage).toBe(3);
    // Each paid its [A]; nobody can afford a fourth throw.
    expect(seatOf(run.state, "p2").runePool.buckets.every((b) => b.universalPower === 0)).toBe(true);
    expect(run.state.pending).toBeNull();
  });
  // R809.1.c — the replay chooses its unit, so Deflect taxes it.
  const deflecting = (theirPower: number) =>
    makeState({
      p1: { hand: ["dg"], runePool: RICH },
      p2: { runePool: pool({ universalPower: theirPower }) },
      cards: [as(fury.dancingGrenade, "dg"), unit("shielded", { might: 9, keywords: ["deflect"] }), unit("theirs", { might: 9 })],
      permanents: [{ cardId: "shielded" }, { cardId: "theirs", controller: "p2" }],
    });
  const throwAtShielded = (theirPower: number) =>
    settle(play(deflecting(theirPower), "dg", { targets: ["theirs"] }), (options, s) =>
      s.pending?.player === "p2" ? naming("shielded")(options) : naming("none")(options),
    );
  it("a replay that names an opponent's [Deflect] unit pays its [A] as well", () => {
    const run = throwAtShielded(2);
    expect(run.state.permanents.shielded?.damage).toBe(3);
    expect(seatOf(run.state, "p2").runePool.buckets.every((b) => b.universalPower === 0)).toBe(true);
  });
  it("and is not made by a player who can't pay both", () => {
    const run = throwAtShielded(1);
    expect(run.state.permanents.shielded?.damage).toBe(0);
    expect(run.state.permanents.theirs?.damage).toBe(2);
  });
  it("declining the replay ends it", () => {
    const state = makeState({
      p1: { hand: ["dg"], runePool: RICH },
      p2: { runePool: pool({ universalPower: 1 }) },
      cards: [as(fury.dancingGrenade, "dg"), unit("theirs", { might: 9 })],
      permanents: [{ cardId: "theirs", controller: "p2" }],
    });
    const run = settle(play(state, "dg", { targets: ["theirs"] }), naming("none"));
    expect(run.state.permanents.theirs?.damage).toBe(2);
    expect(seatOf(run.state, "p1").trash).toEqual(["dg"]);
  });
});

describe("Right of Conquest", () => {
  it("draws 1, then 1 for each battlefield you control", () => {
    const state = makeState({
      p1: { hand: ["roc"], mainDeck: ["d1", "d2", "d3", "d4"], runePool: RICH },
      cards: [as(fury.rightOfConquest, "roc"), ...["d1", "d2", "d3", "d4", "n", "s"].map((id) => unit(id))],
      permanents: [{ cardId: "n", location: NORTH }, { cardId: "s", location: SOUTH }],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    expect(seatOf(settle(play(state, "roc")).state, "p1").hand).toEqual(["d1", "d2", "d3"]);
  });
});

describe("Smite", () => {
  const board = (might: number) =>
    makeState({
      p1: { hand: ["sm"], runePool: RICH },
      cards: [as(fury.smite, "sm"), unit("foe", { might })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
  it("deals 3 to a unit at a battlefield; if it would die, it is banished instead", () => {
    const done = settle(play(board(3), "sm", { targets: ["foe"] })).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p2").banished).toEqual(["foe"]);
    expect(seatOf(done, "p2").trash).toEqual([]);
  });
  it("a survivor keeps the damage", () => {
    expect(settle(play(board(5), "sm", { targets: ["foe"] })).state.permanents.foe?.damage).toBe(3);
  });
});

describe("Square Up, Upstage Comedy and Vault Breaker", () => {
  it("Square Up gives [Assault 4]; its Repeat discards 1 for a second unit", () => {
    const state = makeState({
      p1: { hand: ["su", "junk"], runePool: RICH },
      cards: [as(fury.squareUp, "su"), unit("a"), unit("b"), unit("junk")],
      permanents: [{ cardId: "a" }, { cardId: "b" }],
    });
    const done = settle(play(state, "su", { targets: ["a", "b"], payRepeats: [0], costChoices: [["junk"]] })).state;
    expect(characteristicsOf(done, "a").assault).toBe(4);
    expect(characteristicsOf(done, "b").assault).toBe(4);
    expect(seatOf(done, "p1").trash).toContain("junk");
  });
  it("Upstage Comedy readies a unit, and again for [2]", () => {
    const state = makeState({
      p1: { hand: ["uc"], runePool: pool({ energy: 4 }) },
      cards: [as(fury.upstageComedy, "uc"), unit("a"), unit("b")],
      permanents: [{ cardId: "a", exhausted: true }, { cardId: "b", exhausted: true }],
    });
    const done = settle(play(state, "uc", { targets: ["a", "b"], payRepeats: [0] })).state;
    expect(done.permanents.a?.exhausted).toBe(false);
    expect(done.permanents.b?.exhausted).toBe(false);
  });
  it("Vault Breaker gives [Assault 2] and [Ganking] this turn", () => {
    const state = makeState({ p1: { hand: ["vb"], runePool: RICH }, cards: [as(fury.vaultBreaker, "vb"), unit("a")], permanents: [{ cardId: "a" }] });
    const done = settle(play(state, "vb", { targets: ["a"] })).state;
    expect(characteristicsOf(done, "a").assault).toBe(2);
    expect(keywordsOf(done, "a")).toContain("ganking");
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["fury-unl"] ?? [])].sort());
  });
});
