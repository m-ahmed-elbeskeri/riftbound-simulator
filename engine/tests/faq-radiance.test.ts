import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { DECLINE_MOVE_TAX, PAY_MOVE_TAX } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, exhaust } from "../src/builders.js";
import { totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { legendsOf, seatOf } from "../src/state.js";
import { stellacornHerder } from "../src/decks/akali.js";
import { catalystOfAeons, mobilize } from "../src/decks/body-ogn.js";
import { seraphicWyvern } from "../src/decks/body-rad.js";
import { rivenBrokenBlade } from "../src/decks/calm-rad.js";
import { possession } from "../src/decks/chaos-ogn.js";
import { anglerWyrm } from "../src/decks/chaos-rad.js";
import { ekkoRevolutionary, runebladeAnvil } from "../src/decks/fury-rad.js";
import { baronNashor } from "../src/decks/kennen.js";
import { charm } from "../src/decks/masteryi.js";
import { gravityField } from "../src/decks/mind-rad.js";
import { ironRevenant, theExile } from "../src/decks/multi-rad.js";
import { huntersCircle, neekoBlendingIn } from "../src/decks/neutral-rad.js";
import { meticulousRestorationist } from "../src/decks/order-rad.js";
import { atakhan } from "../src/decks/order-unl.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

/**
 * The Radiance Rules FAQ and Clarifications (playriftbound.com, 2026-10-26),
 * ruling by ruling, numbered as in `reference/radiance-faq.md`. The FAQ wins
 * over the Core Rules where they differ. Every block plays its board through
 * `applyAction`, so the golden export carries it to the Rust port.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const P1_BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 40, power: { fury: 9, calm: 9, mind: 9, body: 9, chaos: 9, order: 9 }, universalPower: 9 });
const DECK = ["d1", "d2", "d3", "d4"];
const FILLER = DECK.map((id) => unit(id));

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

const naming = (id: CardId) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.includes(id));
const answering = (word: string) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === word);
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const arm = (n: number) => (options: Action[], state: GameState) =>
  state.pending?.prompt.kind === "chooseMode" ? options.find((a) => a.type === "decide" && a.targets?.[0] === String(n)) : undefined;
const either =
  (...picks: ((options: Action[], state: GameState) => Action | undefined)[]) =>
  (options: Action[], state: GameState) => {
    for (const pick of picks) {
      const found = pick(options, state);
      if (found !== undefined) return found;
    }
    return undefined;
  };
const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect, extra.keywords?.includes("reaction") ? "reaction" : "default"), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const playSpell = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}, playerId: PlayerId = "p1") =>
  take(state, { type: "playUnitFromHand", playerId, cardId, ...extra });
const onTurn = (state: GameState, player: PlayerId, number = 2): GameState => ({ ...state, turn: { player, phase: "main", number } });
/** Passes priority along until `player` holds it. */
const toPlayer = (state: GameState, player: PlayerId): GameState => {
  let current = state;
  for (let guard = 0; guard < 6 && current.priority !== player && current.priority !== null; guard += 1) {
    current = take(current, { type: "passPriority", playerId: current.priority }).state;
  }
  return current;
};
const energyOf = (state: GameState, player: PlayerId) => seatOf(state, player).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);

describe("1. Kharox playing an opponent's Neeko", () => {
  // Kharox's "Choose a unit in their trash and play it, ignoring its cost".
  const raid = spellDoing("raid", { op: "playFromOpponentTrash" });
  const board = (p2Chosen?: CardId[]): GameState =>
    onTurn(
      makeState({
        p1: { legend: "home", trash: ["neeko"], chosenLegends: ["mine-a"] },
        p2: { legend: "home-2", hand: ["raid"], runePool: RICH, ...(p2Chosen === undefined ? {} : { chosenLegends: p2Chosen }) },
        cards: [
          as(neekoBlendingIn, "neeko"),
          raid,
          unit("home", { type: "legend" }),
          unit("home-2", { type: "legend" }),
          unit("mine-a", { type: "legend" }),
          unit("theirs-a", { type: "legend" }),
        ],
      }),
      "p2",
    );

  it("they add a legend they chose for their own deck, never one of the Neeko's owner", () => {
    const run = settle(playSpell(board(["theirs-a"]), "raid", {}, "p2"), naming("neeko"));
    expect(run.state.permanents.neeko?.controller).toBe("p2");
    expect(legendsOf(run.state, "p2")).toEqual(["home-2", "theirs-a"]);
    expect(legendsOf(run.state, "p1")).toEqual(["home"]);
  });

  it("with no Neeko in their own deck, nothing was chosen, and the instruction is ignored", () => {
    const run = settle(playSpell(board(), "raid", {}, "p2"), naming("neeko"));
    expect(run.state.permanents.neeko?.controller).toBe("p2");
    expect(legendsOf(run.state, "p2")).toEqual(["home-2"]);
  });
});

describe("2. Seraphic Wyvern's extra rune does not change what 'can't channel' reads (R359.3.e.14.c)", () => {
  const board = (spell: CardInstance, runes: number) => {
    const ids = ["r1", "r2", "r3"].slice(0, runes);
    return makeState({
      p1: { hand: ["spell"], mainDeck: DECK, runeDeck: ids, runePool: RICH },
      cards: [as(spell, "spell"), as(seraphicWyvern, "wyvern"), ...ids.map((id) => runeCard(id, "body")), ...FILLER],
      permanents: [{ cardId: "wyvern" }],
    });
  };

  it("Mobilize with one rune left: it channels, so no draw", () => {
    const done = settle(playSpell(board(mobilize, 1), "spell")).state;
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(seatOf(done, "p1").hand).toEqual([]);
  });

  it("Catalyst of Aeons with two runes left: both come, so no draw", () => {
    const done = settle(playSpell(board(catalystOfAeons, 2), "spell")).state;
    expect(seatOf(done, "p1").runes).toEqual(["r1", "r2"]);
    expect(seatOf(done, "p1").hand).toEqual([]);
  });

  it("Catalyst of Aeons with one rune left falls short and draws", () => {
    const done = settle(playSpell(board(catalystOfAeons, 1), "spell")).state;
    expect(seatOf(done, "p1").runes).toEqual(["r1"]);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
  });
});

describe("3. Meticulous Restorationist's [Y] paid with Iron Revenant (R356.1.a)", () => {
  it("the alternate cost replaces the base cost, and Iron Revenant's Power buys it", () => {
    const state = makeState({
      p1: { legend: "morde", hand: ["big"], trash: ["resto", "dead"], mainDeck: DECK, runePool: pool({ energy: 7 }) },
      cards: [
        as(ironRevenant, "morde"),
        as(meticulousRestorationist, "resto"),
        unit("big", { cost: { energy: 7, power: {}, anyPower: 0 } }),
        unit("dead"),
        ...FILLER,
      ],
    });
    // The Power is added first, from the trash.
    const funded = take(state, { type: "activateAbility", playerId: "p1", sourceId: "morde", abilityIndex: 0, costChoices: [["dead"]] }).state;
    const after = settle(playUnit(funded, "big"), yes).state;
    const offered = legalActions(after, "p1").find((a) => a.type === "playUnitFromHand" && a.cardId === "resto");
    expect(offered).toBeDefined();
    const done = settle(take(after, offered!)).state;
    expect(done.permanents.resto).toBeDefined();
    expect(seatOf(done, "p1").trash).toEqual([]);
    expect(seatOf(done, "p1").banished).toEqual(["dead"]);
  });
});

describe("4. Atakhan's killed unit does not fund his Power cost (R357.1, R357.2)", () => {
  it("the kill comes after the Power, so the unit is not yet in the trash to banish", () => {
    const victim = unit("victim", { cost: { energy: 5, power: {}, anyPower: 0 } });
    const state = makeState({
      p1: { legend: "morde", hand: ["atakhan"], runePool: pool({ energy: 10, power: { order: 2 } }) },
      cards: [as(ironRevenant, "morde"), as(atakhan, "atakhan"), victim],
      permanents: [{ cardId: "victim" }],
    });
    const short = applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "atakhan", payOptional: true, costChoices: [["victim"]] });
    expect(short.ok).toBe(false);
    // Iron Revenant has nothing to banish while the unit is alive.
    const fund = applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "morde", abilityIndex: 0, costChoices: [["victim"]] });
    expect(fund.ok).toBe(false);
  });
});

describe("5. Runeblade Anvil: 'until your next Ending Phase'", () => {
  const smash = spellDoing("smash", { op: "kill", targetIndex: 0 }, [{ type: "gear" }]);
  // Kills the Anvil as p1's Ending Phase begins (test-local).
  const timer = unit("timer", {
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "phaseBegan", phase: "ending", subject: "controller" },
        targeting: { filters: [{ type: "gear" }] },
        effect: { op: "kill", targetIndex: 0 },
      },
    ],
  });
  const board = (turnPlayer: PlayerId, extra: CardInstance[] = [], extraPermanents: { cardId: string }[] = []) =>
    onTurn(
      makeState({
        p1: { mainDeck: ["t1", "t2", "t3"], hand: ["smash"], runePool: RICH },
        p2: { mainDeck: DECK, hand: ["smash2"], runePool: RICH },
        cards: [as(runebladeAnvil, "anvil"), smash, as(smash, "smash2"), unit("t1"), unit("t2"), unit("t3"), ...FILLER, ...extra],
        permanents: [{ cardId: "anvil" }, ...extraPermanents],
      }),
      turnPlayer,
    );
  const canPlay = (state: GameState) => legalActions(state, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "t1");
  const held = (state: GameState) => state.modifiers.some((m) => m.modification.op === "playFromBanishment" && m.modification.cardId === "t1");
  const endTurn = (state: GameState, player: PlayerId) => settle(take(state, { type: "endTurn", playerId: player })).state;
  const funded = (state: GameState) => ({ ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), runePool: RICH } } });
  /** Past any draw and awaken steps, to the Main Phase of whoever's turn it is. */
  const toMain = (state: GameState): GameState => state;

  it("killed on an opponent's turn: playable until your own next Ending Phase begins", () => {
    const killed = settle(playSpell(board("p2"), "smash2", { targets: ["anvil"] }, "p2")).state;
    expect(seatOf(killed, "p1").banished).toEqual(["t1"]);
    expect(held(killed)).toBe(true);
    // Their turn ends; it lasts into p1's.
    const mine = toMain(endTurn(killed, "p2"));
    expect(mine.turn.player).toBe("p1");
    expect(held(mine)).toBe(true);
    expect(canPlay(funded(mine))).toBe(true);
    // p1's Ending Phase begins: the permission is gone.
    expect(held(endTurn(funded(mine), "p1"))).toBe(false);
  });

  it("killed on your own turn: gone as that turn's Ending Phase begins", () => {
    const killed = settle(playSpell(board("p1"), "smash", { targets: ["anvil"] })).state;
    expect(held(killed)).toBe(true);
    expect(canPlay(killed)).toBe(true);
    expect(held(endTurn(killed, "p1"))).toBe(false);
  });

  it("killed during your Ending Phase: lasts until the next turn's Ending Phase begins", () => {
    const state = board("p1", [timer], [{ cardId: "timer" }]);
    // The Ending Phase is reached with the Anvil alive, and it dies there.
    const ended = endTurn(state, "p1");
    expect(ended.permanents.anvil).toBeUndefined();
    expect(seatOf(ended, "p1").banished).toEqual(["t1"]);
    expect(ended.turn.player).toBe("p2");
    expect(held(ended)).toBe(true);
    // p2's turn, then p1's next turn: still there until that Ending Phase.
    const mine = endTurn(ended, "p2");
    expect(mine.turn.player).toBe("p1");
    expect(held(mine)).toBe(true);
    expect(canPlay(funded(mine))).toBe(true);
    expect(held(endTurn(funded(mine), "p1"))).toBe(false);
  });
});

describe("6 and 7. Baron Nashor played to a battlefield with no Baron Pit (R355.2)", () => {
  const ten = pool({ energy: 9, power: { chaos: 3 } });

  it("6. Hunters' Circle's reduction applies: he costs [9][C][C][C] and enters at the Pit", () => {
    const state = makeState({
      p1: { hand: ["baron"], runePool: ten },
      cards: [huntersCircle, as(baronNashor, "baron"), unit("holder")],
      permanents: [{ cardId: "holder", location: { kind: "battlefield", id: huntersCircle.id } }],
      battlefields: [[huntersCircle.id, "p1"]],
    });
    const there: Location = { kind: "battlefield", id: huntersCircle.id };
    expect(totalCostOf(state, "p1", "baron", { destination: there }).energy).toBe(9);
    const done = settle(playUnit(state, "baron", { destination: there })).state;
    const baron = done.permanents.baron!;
    expect(baron.location.kind).toBe("battlefield");
    expect(baron.location.kind === "battlefield" && baron.location.id.startsWith("baron-pit")).toBe(true);
    expect(energyOf(done, "p1")).toBe(0);
  });

  it("7. Riven, the Exile: played to a battlefield you control, he enters ready at the Pit", () => {
    const state = makeState({
      p1: { legend: "riven", hand: ["baron"], runePool: RICH },
      cards: [as(theExile, "riven"), as(baronNashor, "baron"), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playUnit(state, "baron", { destination: NORTH })).state;
    const baron = done.permanents.baron!;
    expect(baron.location.kind === "battlefield" && baron.location.id.startsWith("baron-pit")).toBe(true);
    expect(baron.exhausted).toBe(false);
  });

  it("7. played to base instead, he enters exhausted at the Pit", () => {
    const state = makeState({
      p1: { legend: "riven", hand: ["baron"], runePool: RICH },
      cards: [as(theExile, "riven"), as(baronNashor, "baron"), unit("holder")],
      permanents: [{ cardId: "holder", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playUnit(state, "baron", { destination: P1_BASE })).state;
    expect(done.permanents.baron?.exhausted).toBe(true);
  });
});

describe("8. Riven, Broken Blade spends her buff as the trigger resolves (R383.3.b)", () => {
  const board = () => {
    const state = makeState({
      p1: { hand: ["tire"], mainDeck: DECK, runePool: RICH },
      p2: { hand: ["strip"], runePool: RICH },
      cards: [
        as(rivenBrokenBlade, "riven"),
        unit("foe", { might: 3 }),
        spellDoing("tire", exhaust(0), [{ type: "unit" }]),
        spellDoing("strip", { op: "removeBuff", targetIndex: 0 }, [{ type: "unit" }], { keywords: ["reaction"] }),
        ...FILLER,
      ],
      permanents: [{ cardId: "riven" }, { cardId: "foe", controller: "p2" }],
    });
    return { ...state, permanents: { ...state.permanents, riven: { ...state.permanents.riven!, buffed: true as const } } };
  };

  /** Plays `tire` until the arm is chosen, leaving Riven's trigger on the chain. */
  function armed(mode: number, target?: CardId): GameState {
    let current = playSpell(board(), "tire", { targets: ["riven"] }).state;
    for (let guard = 0; guard < 20; guard += 1) {
      if (current.pending === null && current.chain.some((item) => item.kind === "trigger" && item.sourceId === "riven")) return current;
      if (current.pending !== null) {
        const options = legalActions(current, current.pending.player).filter((a) => a.type === "decide");
        const pick = either(arm(mode), target === undefined ? () => undefined : naming(target))(options, current) ?? options[0];
        current = take(current, pick!).state;
      } else if (current.priority !== null) {
        current = take(current, { type: "passPriority", playerId: current.priority }).state;
      } else break;
    }
    return current;
  }

  it("the buff is still on her while the ability waits on the chain, and goes as it resolves", () => {
    const waiting = armed(1, "foe");
    expect(waiting.permanents.riven?.buffed).toBe(true);
    const done = settle({ state: waiting, events: [] });
    expect(done.state.permanents.riven?.buffed).toBeUndefined();
    expect(done.state.permanents.foe?.stunned).toBe(true);
    expect(done.events.some((e) => e.type === "buffSpent" && e.cardId === "riven")).toBe(true);
  });

  it("with the buff gone by then, the cost cannot be paid and nothing is stunned", () => {
    const waiting = armed(1, "foe");
    // The opponent answers with the ability on the chain.
    const done = settle(playSpell(toPlayer(waiting, "p2"), "strip", { targets: ["riven"] }, "p2")).state;
    expect(done.permanents.riven?.buffed).toBeUndefined();
    expect(done.permanents.foe?.stunned).toBeUndefined();
  });

  it("unbuffed, the spend arms can still be chosen, and do nothing", () => {
    const state = { ...board() };
    const bare = { ...state, permanents: { ...state.permanents, riven: { ...state.permanents.riven!, buffed: undefined } } };
    const { buffed: _gone, ...riven } = bare.permanents.riven!;
    const start: GameState = { ...bare, permanents: { ...bare.permanents, riven } };
    const done = settle(playSpell(start, "tire", { targets: ["riven"] }), arm(2)).state;
    expect(done.permanents.riven?.exhausted).toBe(true);
    expect(done.permanents.riven?.buffed).toBeUndefined();
  });
});

describe("9. A Standard Move: exhaust triggers go on the chain before move triggers (R203)", () => {
  it("Riven's goes first, then Stellacorn Herder's", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      cards: [as(stellacornHerder, "herder"), as(rivenBrokenBlade, "riven"), ...FILLER],
      permanents: [{ cardId: "herder" }, { cardId: "riven" }],
      battlefields: ["bf-north"],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "herder", destination: NORTH, alsoMove: ["riven"] }).state;
    const order = moved.chain.map((item) => (item.kind === "trigger" ? item.sourceId : "spell"));
    expect(order).toEqual(["riven", "herder"]);
  });
});

describe("10. A Standard Move that cannot pay Gravity Field's cost is not performed", () => {
  it("refused outright, with the unit still ready", () => {
    const state = onTurn(
      makeState({
        p2: { runePool: pool() },
        cards: [as(gravityField, "gf"), unit("r1")],
        permanents: [{ cardId: "gf", location: NORTH }, { cardId: "r1", controller: "p2" }],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const move: Action = { type: "standardMove", playerId: "p2", cardId: "r1", destination: NORTH };
    const result = applyAction(state, move);
    expect(result.ok).toBe(false);
    expect(state.permanents.r1?.exhausted).toBe(false);
    expect(legalActions(state, "p2").some((a) => a.type === "standardMove" && a.cardId === "r1")).toBe(false);
  });
});

describe("11. Charm and Gravity Field: Charm's caster is the mover (R412.2)", () => {
  const board = (gfController: PlayerId, mana = pool({ energy: 3, power: { calm: 1 }, universalPower: 1 })) =>
    makeState({
      p1: { hand: ["charm"], runePool: mana },
      p2: { runePool: pool({ energy: 5, universalPower: 5 }) },
      cards: [as(charm, "charm"), as(gravityField, "gf"), unit("foe"), unit("holder")],
      permanents: [
        { cardId: "gf", controller: gfController, location: NORTH },
        { cardId: "holder", controller: gfController, location: NORTH },
        { cardId: "foe", controller: "p2" },
      ],
      battlefields: [["bf-north", gfController]],
    });
  const moved = (events: GameEvent[]) => events.some((e) => e.type === "unitMoved" && e.cardId === "foe" && e.to.kind === "battlefield" && e.to.id === "bf-north");
  const paidGf = (events: GameEvent[], who: PlayerId) => events.some((e) => e.type === "costPaid" && e.cardId === "gf" && e.playerId === who);

  it("your own Gravity Field: nobody pays, and the enemy unit moves", () => {
    const done = settle(playSpell(board("p1"), "charm", { modes: [1], targets: ["foe", "bf-north"] }));
    expect(moved(done.events)).toBe(true);
    expect(paidGf(done.events, "p1")).toBe(false);
    expect(paidGf(done.events, "p2")).toBe(false);
  });

  it("their Gravity Field: you pay, and the enemy unit moves", () => {
    const done = settle(playSpell(board("p2"), "charm", { modes: [1], targets: ["foe", "bf-north"] }));
    expect(moved(done.events)).toBe(true);
    expect(paidGf(done.events, "p1")).toBe(true);
    expect(paidGf(done.events, "p2")).toBe(false);
  });

  it("their Gravity Field and you cannot pay: the unit stays", () => {
    const done = settle(playSpell(board("p2", pool({ energy: 1, power: { calm: 1 } })), "charm", { modes: [1], targets: ["foe", "bf-north"] }));
    expect(moved(done.events)).toBe(false);
    expect(done.state.permanents.foe?.location).toEqual(P2_BASE);
  });
});

describe("12 and 13. Angler Wyrm instructs the opponent to move", () => {
  // A reaction p2 holds; Angler Wyrm's ability is activated with it available.
  const board = (options: { p2Pool?: ReturnType<typeof pool>; units?: string[]; hunkered?: string[] } = {}) => {
    const state = makeState({
      p1: { runePool: RICH },
      p2: { mainDeck: DECK, runePool: options.p2Pool ?? pool({ energy: 5, universalPower: 2 }) },
      cards: [as(anglerWyrm, "wyrm"), as(gravityField, "gf"), unit("u1"), unit("u2"), ...FILLER],
      permanents: [
        { cardId: "wyrm", location: NORTH },
        { cardId: "gf", location: NORTH },
        ...(options.units ?? ["u1", "u2"]).map((cardId) => ({ cardId, controller: "p2" as const })),
      ],
      battlefields: [["bf-north", "p1"]],
    });
    // Hunker Down's "It can't move this turn", already on the unit.
    return (options.hunkered ?? []).reduce(
      (current, targetId, index): GameState => ({
        ...current,
        modifiers: [...current.modifiers, { id: `hunker-${index}`, targetId, duration: "thisTurn", modification: { layer: "ability", op: "restrict", restriction: { what: "move" } } }],
      }),
      state,
    );
  };
  const activate = (state: GameState) => take(state, { type: "activateAbility", playerId: "p1", sourceId: "wyrm", abilityIndex: 0, targets: ["p2"] });
  const moved = (events: GameEvent[], id: CardId) => events.some((e) => e.type === "unitMoved" && e.cardId === id && e.to.kind === "battlefield" && e.to.id === "bf-north");

  it("12. they pay Gravity Field's cost, or may decline, and the unit stays", () => {
    const paid = settle(activate(board({ units: ["u1"] })), answering(PAY_MOVE_TAX));
    expect(moved(paid.events, "u1")).toBe(true);
    const refused = settle(activate(board({ units: ["u1"] })), answering(DECLINE_MOVE_TAX));
    expect(moved(refused.events, "u1")).toBe(false);
    expect(refused.state.permanents.u1?.location).toEqual(P2_BASE);
    // They cannot pay: it stays.
    const broke = settle(activate(board({ units: ["u1"], p2Pool: pool() })));
    expect(moved(broke.events, "u1")).toBe(false);
    expect(broke.state.permanents.u1?.location).toEqual(P2_BASE);
  });

  it("13. a unit that cannot move is no answer: they must move one that can", () => {
    const asked: string[][] = [];
    const done = settle(activate(board({ hunkered: ["u1"] })), (options, state) => {
      if (state.pending?.prompt.kind === "chooseFromRevealed") asked.push([...state.pending.prompt.legal]);
      return answering(PAY_MOVE_TAX)(options);
    });
    expect(asked.flat()).not.toContain("u1");
    expect(moved(done.events, "u1")).toBe(false);
    expect(moved(done.events, "u2")).toBe(true);
  });

  it("13. with no unit able to move, the instruction is negated", () => {
    const done = settle(activate(board({ units: ["u1"], hunkered: ["u1"] })));
    expect(moved(done.events, "u1")).toBe(false);
    expect(done.state.permanents.u1?.location).toEqual(P2_BASE);
  });
});

describe("14. Possession on Ekko, Revolutionary (R378, R191.2)", () => {
  it("you may activate him, and you control him when he comes back, in your base", () => {
    const state = makeState({
      p1: { hand: ["take", "toss"], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK },
      cards: [as(possession, "take"), as(ekkoRevolutionary, "ekko"), unit("toss"), ...FILLER],
      permanents: [{ cardId: "ekko", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const stolen = settle(playSpell(state, "take", { targets: ["ekko"] })).state;
    expect(stolen.permanents.ekko?.location).toEqual(P1_BASE);
    const offered = legalActions(stolen, "p1").some((a) => a.type === "activateAbility" && a.sourceId === "ekko");
    expect(offered).toBe(true);
    const done = settle(take(stolen, { type: "activateAbility", playerId: "p1", sourceId: "ekko", abilityIndex: 1, costChoices: [["toss"]] })).state;
    const ekko = done.permanents.ekko!;
    // Banished, then played again: controlled by whoever played him, to their base, ready.
    expect(ekko.controller).toBe("p1");
    expect(ekko.location).toEqual(P1_BASE);
    expect(ekko.exhausted).toBe(false);
    // Still p2's card (R56).
    expect(ekko.owner).toBe("p2");
    expect(seatOf(done, "p2").banished).not.toContain("ekko");
    expect(seatOf(done, "p1").banished).not.toContain("ekko");
  });
});
