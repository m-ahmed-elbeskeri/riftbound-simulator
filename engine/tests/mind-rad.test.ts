import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, kill } from "../src/builders.js";
import { DECLINE_MOVE_TAX, PAY_MOVE_TAX } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import type { DecisionPrompt, TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, RunePool } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as mind from "../src/decks/mind-rad.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, unit } from "./fixtures.js";

/**
 * mind-rad: the Mind cards of Radiance (RAD). Rules new in Radiance are those
 * of `riftbound-core-rules-2026-10-09.md`. Every triggered and activated
 * ability is fired here and noted in the ledger (`tests/ledger/mind-rad.ts`).
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const BASE2: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 30, power: { mind: 9 }, universalPower: 9 });
const DECK = ["d1", "d2", "d3", "d4", "d5", "d6"];
const DECK2 = ["e1", "e2", "e3", "e4", "e5", "e6"];
const FILLER = [...DECK, ...DECK2].map((id) => unit(id));

// ---------------------------------------------------------------------------
// The ledger: what this file fires, checked against `collection-abilities.ts`.
// ---------------------------------------------------------------------------

const EXERCISED = new Set<string>();
const UNDER_TEST = new Map<string, CardInstance>();

/**
 * Each ability by its own index: a trigger counts once it is on the chain as
 * that very ability, a spell once it resolves, an activated ability once used.
 */
function record(state: GameState, action: Action, events: GameEvent[]): void {
  for (const item of state.chain) {
    if (item.kind !== "trigger") continue;
    const card = UNDER_TEST.get(item.sourceId);
    if (card === undefined) continue;
    const printed = JSON.stringify(item.ability);
    card.abilities.forEach((ability, index) => {
      if (ability.kind === "triggered" && JSON.stringify(ability) === printed) EXERCISED.add(`${card.name}#${index}`);
    });
  }
  for (const event of events) {
    if (event.type !== "spellResolved") continue;
    const card = UNDER_TEST.get(event.cardId);
    card?.abilities.forEach((ability, index) => {
      if (ability.kind === "activated") EXERCISED.add(`${card.name}#${index}`);
    });
  }
  if (action.type === "activateAbility") {
    const card = UNDER_TEST.get(action.sourceId);
    if (card?.abilities[action.abilityIndex]?.kind === "activated") EXERCISED.add(`${card.name}#${action.abilityIndex}`);
  }
}

type Step = { state: GameState; events: GameEvent[]; prompts: DecisionPrompt[] };

function take(state: GameState, action: Action): Step {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  record(result.state, action, result.events);
  return { state: result.state, events: result.events, prompts: result.state.pending === null ? [] : [result.state.pending.prompt] };
}

/** Plays out answers, priority and focus, `prefer` picking an answer where wanted. */
function settle(
  from: Step,
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): Step {
  let state = from.state;
  const events = [...from.events];
  const prompts = [...from.prompts];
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
    prompts.push(...step.prompts);
  }
  return { state, events, prompts };
}

const naming = (id: CardId) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
const reason = (state: GameState, action: Action): string | undefined => {
  const result = applyAction(state, action);
  return result.ok ? undefined : result.reason;
};

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const start = (step: { state: GameState; events?: GameEvent[] }): Step => ({ state: step.state, events: step.events ?? [], prompts: [] });
const play = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}, playerId: "p1" | "p2" = "p1") =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}, playerId: "p1" | "p2" = "p1") =>
  take(state, { type: "playUnitFromHand", playerId, cardId, ...extra });
const move = (cardId: CardId, destination: Location = NORTH, alsoMove?: CardId[], playerId: "p1" | "p2" = "p1"): Action => ({
  type: "standardMove",
  playerId,
  cardId,
  destination,
  ...(alsoMove !== undefined ? { alsoMove } : {}),
});
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const onTurn = (state: GameState, player: "p1" | "p2", number = 2): GameState => ({ ...state, turn: { player, phase: "main", number } });
const drawn = (events: GameEvent[]) => events.filter((e) => e.type === "cardDrawn").length;
const damageOn = (state: GameState, cardId: CardId) => state.permanents[cardId]?.damage ?? 0;
const tokensNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.isToken === true && state.cards[p.cardId]?.name === name);
const mightEvents = (events: GameEvent[], cardId: CardId) =>
  events.filter((e): e is Extract<GameEvent, { type: "mightModified" }> => e.type === "mightModified" && e.cardId === cardId).map((e) => e.amount);
const predicted = (prompts: DecisionPrompt[]) => prompts.filter((p) => p.kind === "predict").map((p) => (p.kind === "predict" ? p.legal : []));

/** p1 attacks bf-north, which p2 holds with `foe` (6 [M]). */
const attackBoard = (cards: CardInstance[], mine: CardId[]) =>
  makeState({
    p1: { mainDeck: DECK },
    p2: { mainDeck: DECK2 },
    cards: [...cards, unit("foe", { might: 6 }), ...FILLER],
    permanents: [...mine.map((cardId) => ({ cardId })), { cardId: "foe", controller: "p2" as const, location: NORTH }],
    battlefields: [["bf-north", "p2"]],
  });

// ---------------------------------------------------------------------------
// [Disarm] (R831, 2026-10-09).
// ---------------------------------------------------------------------------

describe("[Disarm] units", () => {
  it("Trinket Peddler: when it attacks, an enemy unit here gets -1 [M] this turn", () => {
    const state = attackBoard([as(mind.trinketPeddler, "tp")], ["tp"]);
    expect(characteristicsOf(state, "tp").disarm).toBe(1);
    const done = settle(start(take(state, move("tp"))), naming("foe"));
    expect(mightEvents(done.events, "foe")).toEqual([-1]);
  });

  it("Mysterious Chronomancer and Seraphine, Inspiring have [Disarm 2]; Kai'Sa, Rebel [Disarm]", () => {
    const state = attackBoard(
      [as(mind.mysteriousChronomancer, "mc"), as(mind.seraphineInspiring, "si"), as(mind.kaiSaRebel, "ks")],
      ["mc", "si", "ks"],
    );
    expect(characteristicsOf(state, "mc").disarm).toBe(2);
    expect(characteristicsOf(state, "si").disarm).toBe(2);
    expect(characteristicsOf(state, "ks").disarm).toBe(1);
    const done = settle(start(take(state, move("mc"))), naming("foe"));
    expect(mightEvents(done.events, "foe")).toEqual([-2]);
  });

  it("Clanging Sentry: your Mechs have [Disarm], itself included; two Sentries make Disarm 2", () => {
    const state = attackBoard(
      [as(mind.clangingSentry, "cs"), unit("mech", { might: 3, tags: ["Mech"] }), unit("plain", { might: 3 }), unit("theirMech", { tags: ["Mech"] })],
      ["cs", "mech", "plain"],
    );
    const withTheirs: GameState = { ...state, permanents: { ...state.permanents, theirMech: { cardId: "theirMech", controller: "p2", exhausted: false, location: BASE2, damage: 0 } } };
    expect(characteristicsOf(withTheirs, "cs").disarm).toBe(1);
    expect(characteristicsOf(withTheirs, "mech").disarm).toBe(1);
    expect(characteristicsOf(withTheirs, "plain").disarm).toBe(0);
    expect(characteristicsOf(withTheirs, "theirMech").disarm).toBe(0);
    const done = settle(start(take(state, move("mech"))), naming("foe"));
    expect(mightEvents(done.events, "foe")).toEqual([-1]);

    const two = attackBoard([as(mind.clangingSentry, "cs"), { ...mind.clangingSentry, id: "cs2" }, unit("mech", { tags: ["Mech"] })], ["cs", "cs2", "mech"]);
    expect(characteristicsOf(two, "mech").disarm).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Play effects.
// ---------------------------------------------------------------------------

describe("Industrious Mechsmith", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ms"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.industriousMechsmith, "ms"), ...FILLER],
      battlefields: [["bf-north", "p1"]],
    });

  it("plays a 3 [M] Mech unit token here: at its battlefield", () => {
    const done = settle(start(playUnit(board(), "ms", { destination: NORTH })));
    const mechs = tokensNamed(done.state, "Mech");
    expect(mechs).toHaveLength(1);
    expect(mechs[0]!.location).toEqual(NORTH);
    expect(mightOf(done.state, mechs[0]!.cardId)).toBe(3);
  });

  it("and in its base when played there", () => {
    const done = settle(start(playUnit(board(), "ms", { destination: BASE })));
    expect(tokensNamed(done.state, "Mech").map((p) => p.location)).toEqual([BASE]);
  });
});

describe("Mysterious Chronomancer", () => {
  it("when played, [Predict 2]", () => {
    const state = makeState({ p1: { hand: ["mc"], runePool: RICH, mainDeck: DECK }, cards: [as(mind.mysteriousChronomancer, "mc"), ...FILLER] });
    const done = settle(start(playUnit(state, "mc")));
    expect(predicted(done.prompts)).toEqual([["d1", "d2"]]);
  });
});

describe("Strigian Oracle", () => {
  const board = (extra: Partial<GameState["players"]["p1"]> = {}) =>
    makeState({
      p1: { mainDeck: DECK, runePool: RICH, ...extra },
      cards: [as(mind.strigianOracle, "so"), ...FILLER],
      permanents: extra.hand === undefined ? [{ cardId: "so" }] : [],
      battlefields: [["bf-north", "p1"]],
    });

  it("when it becomes exhausted (a Standard Move), [Predict]", () => {
    const done = settle(start(take(board(), move("so"))));
    expect(predicted(done.prompts)).toEqual([["d1"]]);
  });

  it("entering exhausted is not becoming exhausted", () => {
    const done = settle(start(playUnit(board({ hand: ["so"] }), "so")));
    expect(done.state.permanents.so?.exhausted).toBe(true);
    expect(predicted(done.prompts)).toEqual([]);
  });
});

describe("Riptide Mage", () => {
  const board = () =>
    makeState({
      p1: { hand: ["rm"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.riptideMage, "rm"), unit("foe", { might: 5 }), unit("ally", { might: 5 }), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2" }, { cardId: "ally" }],
    });

  it("when played, an enemy unit gets -3 [M] this turn", () => {
    const done = settle(start(playUnit(board(), "rm")), naming("foe"));
    expect(mightOf(done.state, "foe")).toBe(2);
    expect(mightOf(done.state, "ally")).toBe(5);
    expect(done.state.permanents.rm?.exhausted).toBe(true);
  });

  it("[Accelerate]: paying [1][Mind] more, it enters ready", () => {
    const played = playUnit(board(), "rm", { payOptional: true });
    expect(played.events).toContainEqual({ type: "costPaid", playerId: "p1", cardId: "rm", cost: { energy: 5, power: { mind: 2 }, anyPower: 0 } });
    expect(settle(played, naming("foe")).state.permanents.rm?.exhausted).toBe(false);
  });
});

describe("The Empyrean ([Show Off] a card, R832)", () => {
  const board = () =>
    makeState({
      p1: { hand: ["emp", "costly"], mainDeck: DECK, runePool: RICH },
      cards: [as(mind.theEmpyrean, "emp"), unit("costly", { cost: cost({ energy: 3, power: { mind: 1 }, anyPower: 1 }) }), unit("tok", { isToken: true }), ...FILLER],
      permanents: [{ cardId: "tok" }],
    });

  it("a token is not a card: only the card in hand can be shown", () => {
    const shown = legalActions(board(), "p1").flatMap((a) => (a.type === "playUnitFromHand" && a.cardId === "emp" ? [a.showOff] : []));
    expect([...new Set(shown)]).toEqual([undefined, "costly"]);
  });

  it("showing off a card with two Power pips: [Predict 2], then draw 2", () => {
    const done = settle(start(playUnit(board(), "emp", { showOff: "costly" })));
    expect(predicted(done.prompts)).toEqual([["d1", "d2"]]);
    expect(drawn(done.events)).toBe(2);
  });

  it("the Power cost is locked in as shown: the revealed card leaving the hand changes nothing (R832.1.d.1; radiance-rules-update.md, Primordial Roar)", () => {
    const played = playUnit(board(), "emp", { showOff: "costly" });
    const seat = seatOf(played.state, "p1");
    const discarded: GameState = {
      ...played.state,
      players: { ...played.state.players, p1: { ...seat, hand: seat.hand.filter((id) => id !== "costly"), trash: [...seat.trash, "costly"] } },
    };
    const done = settle(start({ state: discarded }));
    expect(predicted(done.prompts)).toEqual([["d1", "d2"]]);
    expect(drawn(done.events)).toBe(2);
  });

  it("showing off a card with no Power cost: [Predict] 0 looks at nothing, and it still draws 2", () => {
    const base = board();
    const state: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["emp", "e1"] } } };
    const done = settle(start(playUnit(state, "emp", { showOff: "e1" })));
    expect(predicted(done.prompts)).toEqual([]);
    expect(drawn(done.events)).toBe(2);
  });

  it("without showing off, the play effect does not trigger", () => {
    const done = settle(start(playUnit(board(), "emp")));
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "emp")).toBe(false);
    expect(drawn(done.events)).toBe(0);
  });
});

describe("Ekko, Ingenious", () => {
  const board = (withAlly: boolean) =>
    makeState({
      p1: { hand: ["ekko"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.ekkoIngenious, "ekko"), unit("ally"), ...FILLER],
      permanents: withAlly ? [{ cardId: "ally" }] : [],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });

  it("as an additional cost, a friendly unit returns to its owner's hand (R356.2.a.1: mandatory)", () => {
    const done = settle(start(playUnit(board(true), "ekko", { costChoices: [["ally"]] })));
    expect(done.state.permanents.ekko).toBeDefined();
    expect(done.state.permanents.ally).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toEqual(["ally"]);
    expect(reason(board(true), { type: "playUnitFromHand", playerId: "p1", cardId: "ekko" })).toBeDefined();
  });

  it("with no friendly unit to return, it can't be played", () => {
    expect(legalActions(board(false), "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "ekko")).toBe(false);
  });

  it("[Ganking]: it may move from battlefield to battlefield", () => {
    const base = board(false);
    const state: GameState = { ...base, permanents: { ekko: { cardId: "ekko", controller: "p1", exhausted: false, location: NORTH, damage: 0 } } };
    expect(keywordsOf(state, "ekko")).toContain("ganking");
    expect(take(state, move("ekko", SOUTH)).state.permanents.ekko?.location).toEqual(SOUTH);
  });
});

describe("Spirit of the Forge", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sf"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.spiritOfTheForge, "sf"), gear("anvil", { cost: cost({ energy: 4 }) }), ...FILLER],
      permanents: [{ cardId: "anvil" }],
    });

  it("returning a gear: ready me, +[M] equal to its Energy cost this turn", () => {
    const done = settle(start(playUnit(board(), "sf", { payOptional: true, costChoices: [["anvil"]] })));
    expect(seatOf(done.state, "p1").hand).toEqual(["anvil"]);
    expect(done.state.permanents.sf?.exhausted).toBe(false);
    expect(mightOf(done.state, "sf")).toBe(8);
  });

  it("not paying: no trigger, it stays exhausted at 4", () => {
    const done = settle(start(playUnit(board(), "sf")));
    expect(done.state.permanents.sf?.exhausted).toBe(true);
    expect(mightOf(done.state, "sf")).toBe(4);
    expect(done.state.permanents.anvil).toBeDefined();
  });
});

describe("Piltovan Guidebot", () => {
  const board = () =>
    makeState({
      p1: { hand: ["seven", "one"], runePool: RICH, mainDeck: DECK },
      cards: [
        as(mind.piltovanGuidebot, "pg"),
        unit("seven", { might: 1, cost: cost({ energy: 7 }) }),
        spellDoing("one", { op: "draw", count: 0 }, [], { cost: cost({ energy: 1 }) }),
        ...FILLER,
      ],
      permanents: [{ cardId: "pg" }],
    });

  it("when you play a card, you may have my base Might become its Energy cost this turn", () => {
    const sevenPlayed = settle(start(playUnit(board(), "seven")), yes);
    expect(mightOf(sevenPlayed.state, "pg")).toBe(7);
    const onePlayed = settle(start(play(sevenPlayed.state, "one")), yes);
    expect(mightOf(onePlayed.state, "pg")).toBe(1);
    const next = settle(start(take(onePlayed.state, { type: "endTurn", playerId: "p1" })));
    expect(mightOf(next.state, "pg")).toBe(3);
  });

  it("declining leaves it as it was", () => {
    const done = settle(start(playUnit(board(), "seven")), no);
    expect(mightOf(done.state, "pg")).toBe(3);
  });
});

describe("Clocktower Guardian", () => {
  it("when played, [Predict 3]", () => {
    const state = makeState({ p1: { hand: ["cg"], runePool: RICH, mainDeck: DECK }, cards: [as(mind.clocktowerGuardian, "cg"), ...FILLER] });
    const done = settle(start(playUnit(state, "cg")));
    expect(predicted(done.prompts)).toEqual([["d1", "d2", "d3"]]);
  });

  it("when it holds, [Predict 3]", () => {
    const base = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(mind.clocktowerGuardian, "cg"), ...FILLER],
      permanents: [{ cardId: "cg", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(start(take(onTurn(base, "p2"), { type: "endTurn", playerId: "p2" })));
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.method === "hold" && e.playerId === "p1")).toBe(true);
    expect(predicted(done.prompts)).toContainEqual(["d1", "d2", "d3"]);
  });

  it("[Deathknell]: banish the top card; it may be played now, ignoring its Energy cost", () => {
    const state = makeState({
      p1: { hand: ["slay"], mainDeck: ["top", ...DECK], runePool: pool({ energy: 2, power: { mind: 2 } }) },
      cards: [
        as(mind.clocktowerGuardian, "cg"),
        unit("top", { might: 6, cost: cost({ energy: 6, power: { mind: 1 } }) }),
        spellDoing("slay", kill(0), [{ type: "unit" }], { cost: cost({ energy: 1 }) }),
        ...FILLER,
      ],
      permanents: [{ cardId: "cg" }],
    });
    const died = settle(start(play(state, "slay", { targets: ["cg"] })));
    expect(died.state.permanents.cg).toBeUndefined();
    expect(seatOf(died.state, "p1").banished).toEqual(["top"]);
    const replayed = take(died.state, { type: "playUnitFromHand", playerId: "p1", cardId: "top" });
    expect(replayed.events).toContainEqual({ type: "costPaid", playerId: "p1", cardId: "top", cost: { energy: 0, power: { mind: 1 }, anyPower: 0 } });
    expect(replayed.state.permanents.top?.playedFrom).toBe("banished");
  });
});

describe("Seraphine, Inspiring", () => {
  const board = () =>
    makeState({
      p1: { mainDeck: DECK, runePool: RICH },
      cards: [as(mind.seraphineInspiring, "si"), unit("a"), unit("b"), unit("c"), unit("d"), unit("e"), unit("f"), ...FILLER],
      permanents: ["si", "a", "b", "c", "d", "e", "f"].map((cardId) => ({ cardId })),
      battlefields: [["bf-north", "p1"]],
    });

  it("exhausting three friendly units at once: you may draw 1, once each turn", () => {
    const first = settle(start(take(board(), move("a", NORTH, ["b", "c"]))), yes);
    expect(drawn(first.events)).toBe(1);
    const second = settle(start(take(first.state, move("d", NORTH, ["e", "f"]))), yes);
    expect(drawn(second.events)).toBe(0);
  });

  it("two at once is not enough", () => {
    const done = settle(start(take(board(), move("a", NORTH, ["b"]))), yes);
    expect(drawn(done.events)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Fanfare (R383.1: the next three times)", () => {
  const board = (hand: string[]) =>
    makeState({
      p1: { hand, mainDeck: DECK, runePool: RICH },
      cards: [
        as(mind.fanfare, "fan"),
        { ...mind.fanfare, id: "fan2" },
        as(mind.industriousMechsmith, "ms"),
        unit("u1"),
        unit("u2"),
        unit("u3"),
        unit("u4"),
        gear("g1"),
        ...FILLER,
      ],
    });

  it("draws for each of the next three units played, and not the fourth", () => {
    let state = settle(start(play(board(["fan", "u1", "u2", "u3", "u4"]), "fan"))).state;
    const draws: number[] = [];
    for (const id of ["u1", "u2", "u3", "u4"]) {
      const done = settle(start(playUnit(state, id)));
      draws.push(drawn(done.events));
      state = done.state;
    }
    expect(draws).toEqual([1, 1, 1, 0]);
  });

  it("a gear is not a unit; a unit token played is a unit played", () => {
    let state = settle(start(play(board(["fan", "g1", "ms"]), "fan"))).state;
    const gearPlayed = settle(start(playUnit(state, "g1", { destination: BASE })));
    expect(drawn(gearPlayed.events)).toBe(0);
    state = gearPlayed.state;
    // The Mechsmith, then its Mech token: two units played.
    expect(drawn(settle(start(playUnit(state, "ms"))).events)).toBe(2);
  });

  it("a second Fanfare counts its own three; both end with the turn", () => {
    let state = settle(start(play(board(["fan", "fan2", "u1", "u2", "u3", "u4"]), "fan"))).state;
    for (const id of ["u1", "u2", "u3"]) state = settle(start(playUnit(state, id))).state;
    state = settle(start(play(state, "fan2"))).state;
    const fourth = settle(start(playUnit(state, "u4")));
    expect(drawn(fourth.events)).toBe(1);
    const next = settle(start(take(fourth.state, { type: "endTurn", playerId: "p1" })));
    expect(next.state.modifiers.filter((m) => m.modification.op === "playerTrigger")).toEqual([]);
  });
});

describe("High Note", () => {
  const board = (exhausted: string[]) =>
    makeState({
      p1: { hand: ["hn"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.highNote, "hn"), unit("a"), unit("b"), unit("c"), unit("theirs"), unit("foe", { might: 6 }), gear("tired"), ...FILLER],
      permanents: [
        ...["a", "b", "c"].map((cardId) => ({ cardId, exhausted: exhausted.includes(cardId) })),
        { cardId: "tired", exhausted: true },
        { cardId: "theirs", controller: "p2" as const, exhausted: true },
        { cardId: "foe", controller: "p2" as const },
      ],
    });

  it("gives a unit -[M] equal to the exhausted units you control (not gear, not theirs)", () => {
    const done = settle(start(play(board(["a", "b"]), "hn", { targets: ["foe"] })));
    expect(mightOf(done.state, "foe")).toBe(4);
    expect(done.events).toContainEqual({ type: "mightReduced", playerId: "p1", cardId: "foe", amount: 2 });
  });

  it("with none exhausted it gives nothing", () => {
    const done = settle(start(play(board([]), "hn", { targets: ["foe"] })));
    expect(mightOf(done.state, "foe")).toBe(6);
    expect(done.events.some((e) => e.type === "mightReduced")).toBe(false);
  });

  it("is a [Reaction]: it may answer a spell on the chain", () => {
    const base = board(["a"]);
    const state: GameState = {
      ...base,
      players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["hn", "slow"] } },
      cards: { ...base.cards, slow: { ...spellDoing("slow", { op: "draw", count: 1 }), id: "slow" } },
    };
    const first = play(state, "slow");
    expect(first.state.chain.length).toBe(1);
    const holder = first.state.priority;
    expect(holder).toBe("p1");
    expect(reason(first.state, { type: "playSpell", playerId: "p1", cardId: "hn", targets: ["foe"] })).toBeUndefined();
  });
});

describe("Parallel Convergence", () => {
  const board = (ally: boolean) =>
    makeState({
      p1: { hand: ["pc"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.parallelConvergence, "pc"), unit("ally"), unit("foe", { might: 6 }), unit("homeFoe", { might: 6 }), ...FILLER],
      permanents: [...(ally ? [{ cardId: "ally" }] : []), { cardId: "foe", controller: "p2" as const, location: NORTH }, { cardId: "homeFoe", controller: "p2" as const }],
      battlefields: [["bf-north", "p2"]],
    });

  it("return a friendly unit as its cost; deal 5 to a unit at a battlefield", () => {
    const done = settle(start(play(board(true), "pc", { targets: ["foe"], costChoices: [["ally"]] })));
    expect(seatOf(done.state, "p1").hand).toEqual(["ally"]);
    expect(damageOn(done.state, "foe")).toBe(5);
    // "at a battlefield": a unit in a base is no target.
    expect(reason(board(true), { type: "playSpell", playerId: "p1", cardId: "pc", targets: ["homeFoe"], costChoices: [["ally"]] })).toBeDefined();
  });

  it("with no friendly unit to return, it can't be played", () => {
    expect(legalActions(board(false), "p1").some((a) => a.type === "playSpell" && a.cardId === "pc")).toBe(false);
  });
});

describe("Improvised Projectile", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ip"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.improvisedProjectile, "ip"), gear("anvil", { cost: cost({ energy: 4, power: { mind: 1 } }) }), gear("theirGear", { cost: cost({ energy: 7 }) }), unit("foe", { might: 9 }), ...FILLER],
      permanents: [{ cardId: "anvil" }, { cardId: "theirGear", controller: "p2" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });

  it("deals damage equal to the chosen friendly gear's Energy cost (R206 (2026-10-09))", () => {
    const done = settle(start(play(board(), "ip", { targets: ["anvil", "foe"] })));
    expect(damageOn(done.state, "foe")).toBe(4);
    expect(reason(board(), { type: "playSpell", playerId: "p1", cardId: "ip", targets: ["theirGear", "foe"] })).toBeDefined();
  });

  it("a Gold token costs nothing: no damage", () => {
    const base = board();
    const state: GameState = {
      ...base,
      cards: { ...base.cards, gold: { ...gear("gold"), isToken: true } },
      permanents: { ...base.permanents, gold: { cardId: "gold", controller: "p1", exhausted: true, location: BASE, damage: 0 } },
    };
    expect(damageOn(settle(start(play(state, "ip", { targets: ["gold", "foe"] }))).state, "foe")).toBe(0);
  });

  it("a gear gone before it resolves was mistargeted: no damage (R359.3.e.14.a)", () => {
    const cast = play(board(), "ip", { targets: ["anvil", "foe"] });
    const { anvil: _gone, ...permanents } = cast.state.permanents;
    const done = settle(start({ state: { ...cast.state, permanents } }));
    expect(damageOn(done.state, "foe")).toBe(0);
  });

  it("[Action]: it may be played in a showdown", () => {
    const state: GameState = { ...board(), showdown: { battlefieldId: "bf-north", attacker: "p1", focus: "p1", consecutivePasses: 0 } };
    expect(reason(state, { type: "playSpell", playerId: "p1", cardId: "ip", targets: ["anvil", "foe"] })).toBeUndefined();
  });
});

describe("Supernova", () => {
  it("deals 10 to a unit and draws 2", () => {
    const state = makeState({
      p1: { hand: ["sn"], runePool: RICH, mainDeck: DECK },
      cards: [as(mind.supernova, "sn"), unit("foe", { might: 12 }), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const done = settle(start(play(state, "sn", { targets: ["foe"] })));
    expect(damageOn(done.state, "foe")).toBe(10);
    expect(drawn(done.events)).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Resource Extractor ([Deploy])", () => {
  const board = (holder: "p1" | "p2") =>
    makeState({
      p1: { hand: ["re"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(mind.resourceExtractor, "re"), unit("guard"), ...FILLER],
      // R190 — a battlefield is kept by having units there.
      permanents: [{ cardId: "guard", controller: holder, location: NORTH }],
      battlefields: [["bf-north", holder]],
    });
  const golds = (state: GameState) => tokensNamed(state, "Gold").filter((p) => p.controller === "p1");

  it("is played to a battlefield; at the end of your turn, if you control it, a Gold exhausted", () => {
    const placed = settle(start(playUnit(board("p1"), "re", { destination: NORTH })));
    expect(placed.state.permanents.re?.location).toEqual(NORTH);
    const ended = settle(start(take(placed.state, { type: "endTurn", playerId: "p1" })));
    expect(golds(ended.state)).toHaveLength(1);
    expect(golds(ended.state)[0]).toMatchObject({ location: BASE, exhausted: true });
  });

  it("not if an opponent controls the battlefield", () => {
    const placed = settle(start(playUnit(board("p2"), "re", { destination: NORTH })));
    const ended = settle(start(take(placed.state, { type: "endTurn", playerId: "p1" })));
    expect(golds(ended.state)).toEqual([]);
  });
});

describe("Gravity Field ([Deploy], an Applied Cost on moving there, R204.4 (2026-10-09))", () => {
  const TOLL = pool({ energy: 2, universalPower: 2 });
  const board = (p2Pool = TOLL, extra: CardInstance[] = [], p2Hand: string[] = []) =>
    onTurn(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2, runePool: p2Pool, hand: p2Hand },
        cards: [as(mind.gravityField, "gf"), unit("r1"), unit("r2"), unit("own"), unit("mine"), ...extra, ...FILLER],
        permanents: [
          { cardId: "gf", location: NORTH },
          { cardId: "own", location: NORTH },
          { cardId: "mine" },
          { cardId: "r1", controller: "p2" },
          { cardId: "r2", controller: "p2" },
        ],
        battlefields: [["bf-north", "p1"], "bf-south"],
      }),
      "p2",
    );
  const energy = (state: GameState, player: "p1" | "p2") => seatOf(state, player).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);

  it("is played only to a battlefield", () => {
    const state = makeState({ p1: { hand: ["gf"], runePool: RICH }, cards: [as(mind.gravityField, "gf")], battlefields: ["bf-north"] });
    expect(reason(state, { type: "playUnitFromHand", playerId: "p1", cardId: "gf", destination: BASE })).toBe("invalidDestination");
    expect(playUnit(state, "gf", { destination: NORTH }).state.permanents.gf?.location).toEqual(NORTH);
  });

  it("an opponent's Standard Move there pays [1][A] once, or is refused", () => {
    expect(reason(board(pool()), move("r1", NORTH, undefined, "p2"))).toBe("cannotAffordCost");
    const both = take(board(), move("r1", NORTH, ["r2"], "p2"));
    expect(both.state.permanents.r2?.location).toEqual(NORTH);
    expect(energy(both.state, "p2")).toBe(1);
    // Its controller moves there for nothing.
    expect(take(onTurn(board(), "p1"), move("mine")).state.permanents.mine?.location).toEqual(NORTH);
  });

  it("an effect moving several units there at once pays once (one Move, R204.4)", () => {
    const rally = spellDoing("rally", { op: "moveUnitsToBattlefield", battlefieldIndex: 0 }, [{ type: "battlefield" }]);
    const state = board(TOLL, [rally], ["rally"]);
    const done = settle(start(play(state, "rally", { targets: ["bf-north"] }, "p2")), (options) =>
      options.find((a) => a.type === "decide" && a.targets?.length === 2),
    );
    const arrived = done.events.filter((e) => e.type === "unitMoved" && e.to.kind === "battlefield" && e.to.id === "bf-north");
    expect(arrived.map((e) => (e.type === "unitMoved" ? e.cardId : ""))).toEqual(["r1", "r2"]);
    expect(done.events.filter((e) => e.type === "costPaid" && e.cardId === "gf")).toHaveLength(1);
    expect(energy(done.state, "p2")).toBe(1);
  });

  it("a swap that sends a unit there is taxed; unpaid, neither unit moves (R204.4.c)", () => {
    const swap = spellDoing("swap", { op: "swapLocations", targetIndex: 0, otherIndex: 1 }, [{ type: "unit" }, { type: "unit" }]);
    const paid = settle(start(play(board(TOLL, [swap], ["swap"]), "swap", { targets: ["r1", "own"] }, "p2")));
    expect(paid.state.permanents.r1?.location).toEqual(NORTH);
    // R323.6 — sent to the base of a player who does not control it, it is
    // recalled to its own in the cleanup.
    expect(paid.state.permanents.own?.location).toEqual(BASE);
    expect(energy(paid.state, "p2")).toBe(1);
    const broke = settle(start(play(board(pool(), [swap], ["swap"]), "swap", { targets: ["r1", "own"] }, "p2")));
    expect(broke.state.permanents.r1?.location).toEqual(BASE2);
    expect(broke.state.permanents.own?.location).toEqual(NORTH);
  });

  it("a player made to move there by another's effect may choose not to pay, and the unit stays (R204.4.c)", () => {
    // Call to Battle's and Angler Wyrm's "They move a unit they control to ...".
    const summon = spellDoing("summon", { op: "playerMovesOwnUnit", playerIndex: 0, battlefieldIndex: 1 }, [
      { type: "player", controller: "enemy" },
      { type: "battlefield" },
    ]);
    const cast = (p2Pool: RunePool, answer: string) => {
      const base = onTurn(board(p2Pool, [summon]), "p1");
      const state: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["summon"] } } };
      return settle(start(play(state, "summon", { targets: ["p2", "bf-north"] })), (options, now) =>
        now.pending?.prompt.kind === "chooseFromRevealed" ? naming("r1")(options) : options.find((a) => a.type === "decide" && a.targets?.[0] === answer),
      );
    };
    const declined = cast(TOLL, DECLINE_MOVE_TAX);
    expect(declined.prompts.find((p) => p.kind === "chooseOne")).toEqual({ kind: "chooseOne", legal: [PAY_MOVE_TAX, DECLINE_MOVE_TAX], mayFund: true });
    expect(declined.state.permanents.r1?.location).toEqual(BASE2);
    expect(energy(declined.state, "p2")).toBe(2);
    const movedThere = (events: GameEvent[]) =>
      events.some((e) => e.type === "unitMoved" && e.cardId === "r1" && e.to.kind === "battlefield" && e.to.id === "bf-north");
    expect(movedThere(declined.events)).toBe(false);
    const paid = cast(TOLL, PAY_MOVE_TAX);
    // It goes there (and then fights Gravity Field's controller's unit).
    expect(movedThere(paid.events)).toBe(true);
    expect(paid.events).toContainEqual({ type: "costPaid", playerId: "p2", cardId: "gf", cost: { energy: 1, power: {}, anyPower: 1 } });
    expect(energy(paid.state, "p2")).toBe(1);
    // Unable to pay at all: nothing to ask, and nothing moves.
    const broke = cast(pool(), PAY_MOVE_TAX);
    expect(broke.prompts.some((p) => p.kind === "chooseOne")).toBe(false);
    expect(broke.state.permanents.r1?.location).toEqual(BASE2);
  });

  it("[Deathknell]: when it dies, its controller draws 1", () => {
    const smash = spellDoing("smash", kill(0), [{ type: "gear" }]);
    const state = board(RICH, [smash], ["smash"]);
    const done = settle(start(play(state, "smash", { targets: ["gf"] }, "p2")));
    expect(done.state.permanents.gf).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
  });
});

describe("Scrutinizing Scope", () => {
  const board = (deck: string[]) =>
    makeState({
      p1: { mainDeck: deck, runePool: pool({ energy: 1 }) },
      cards: [as(mind.scrutinizingScope, "scope"), unit("aUnit"), gear("aGear"), unit("d2"), ...FILLER],
      permanents: [{ cardId: "scope" }],
    });
  const use = (state: GameState) => take(state, { type: "activateAbility", playerId: "p1", sourceId: "scope", abilityIndex: 0, targets: ["p2"] });
  const guess = (label: string) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === label);

  it("[1], Exhaust: the opponent guesses; a right guess recycles the top card", () => {
    const used = use(board(["aUnit", "d2"]));
    expect(used.events).toContainEqual(
      expect.objectContaining({ type: "costPaid", playerId: "p1", cardId: "scope", cost: { energy: 1, power: {}, anyPower: 0 } }),
    );
    expect(used.state.permanents.scope?.exhausted).toBe(true);
    const done = settle(used, guess("Guess unit"));
    const asked = done.prompts.find((p) => p.kind === "chooseOne");
    expect(asked).toEqual({ kind: "chooseOne", legal: ["Guess unit", "Guess gear", "Guess spell"] });
    expect(done.events).toContainEqual({ type: "cardRevealed", playerId: "p1", cardId: "aUnit" });
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "aUnit"]);
    expect(seatOf(done.state, "p1").hand).toEqual([]);
  });

  it("the opponent is the one asked; a wrong guess draws it", () => {
    const used = use(board(["aGear", "d2"]));
    let asker: string | undefined;
    const done = settle(used, (options, state) => {
      asker = state.pending?.player;
      return guess("Guess spell")(options);
    });
    expect(asker).toBe("p2");
    expect(seatOf(done.state, "p1").hand).toEqual(["aGear"]);
    expect(done.events).toContainEqual({ type: "cardDrawn", playerId: "p1", cardId: "aGear" });
  });

  it("with an empty Main Deck nothing is guessed or drawn", () => {
    const done = settle(use(board([])));
    expect(done.prompts).toEqual([]);
    expect(seatOf(done.state, "p1").hand).toEqual([]);
  });
});

describe("Zero Point Inflection", () => {
  const board = (others: number) => {
    const held = Array.from({ length: others }, (_, i) => `h${i}`);
    return makeState({
      p1: { hand: ["u", ...held], mainDeck: DECK, runePool: RICH },
      p2: { mainDeck: DECK2 },
      cards: [as(mind.zeroPointInflection, "zpi"), unit("u"), ...held.map((id) => unit(id)), ...FILLER],
      permanents: [{ cardId: "zpi" }],
    });
  };

  it("when you play a card, draw 2", () => {
    const done = settle(start(playUnit(board(0), "u")));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1", "d2"]);
  });

  it("its own play is a card played as it enters the board (R383.2.c.1): it draws 2", () => {
    const state = makeState({
      p1: { hand: ["zpi"], mainDeck: DECK, runePool: RICH },
      cards: [as(mind.zeroPointInflection, "zpi"), ...FILLER],
    });
    const done = settle(start(playUnit(state, "zpi", { destination: BASE })));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1", "d2"]);
  });

  it("a played token is no card (R185): nothing is drawn", () => {
    const base = board(0);
    const maker = spellDoing("maker", { op: "createToken", token: "recruit", count: 1, to: "base" });
    const state: GameState = {
      ...base,
      cards: { ...base.cards, maker },
      players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["maker"] } },
    };
    // The spell is a card (2 drawn); the Recruit it makes is not.
    expect(drawn(settle(start(play(state, "maker"))).events)).toBe(2);
  });

  it("drawing with 9 or more other cards in hand: discard the hand, kill this, an opponent scores 1", () => {
    const done = settle(start(playUnit(board(9), "u")));
    expect(seatOf(done.state, "p1").hand).toEqual([]);
    expect(seatOf(done.state, "p1").trash).toHaveLength(12);
    expect(seatOf(done.state, "p1").trash).toContain("zpi");
    expect(done.state.permanents.zpi).toBeUndefined();
    expect(seatOf(done.state, "p2").points).toBe(1);
  });

  it("with 8 other cards the two drawn make 10, but only 8 are other cards: nothing", () => {
    const done = settle(start(playUnit(board(8), "u")));
    expect(seatOf(done.state, "p1").hand).toHaveLength(10);
    expect(done.state.permanents.zpi).toBeDefined();
    expect(seatOf(done.state, "p2").points).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Auras.
// ---------------------------------------------------------------------------

describe("Kai'Sa, Rebel: while I'm in a showdown, your spells have [Reaction]", () => {
  const board = (where: Location, focus: "p1" | "p2" = "p1") => ({
    ...makeState({
      p1: { hand: ["zap"], runePool: RICH, mainDeck: DECK },
      p2: { hand: ["push", "zap2"], runePool: RICH, mainDeck: DECK2 },
      cards: [
        as(mind.kaiSaRebel, "ks"),
        spellDoing("zap", { op: "draw", count: 1 }),
        spellDoing("zap2", { op: "draw", count: 1 }),
        spellDoing("push", { op: "draw", count: 1 }, [], { keywords: ["action"] }),
        unit("foe"),
        ...FILLER,
      ],
      permanents: [{ cardId: "ks", location: where }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    }),
    showdown: { battlefieldId: "bf-north", attacker: "p1" as const, focus, consecutivePasses: 0 },
  });
  const cast = (state: GameState, cardId: string, playerId: "p1" | "p2" = "p1") => reason(state, { type: "playSpell", playerId, cardId });

  it("a spell without [Action] may be played in her showdown; not when she is elsewhere", () => {
    expect(cast(board(NORTH), "zap")).toBeUndefined();
    expect(cast(board(SOUTH), "zap")).toBe("wrongTiming");
  });

  it("and in answer to a spell on the chain (R813)", () => {
    // p2's [Action] spell goes on the chain; p2 passes, and p1 holds priority.
    const answer = (where: Location) => {
      const pushed = take(board(where, "p2"), { type: "playSpell", playerId: "p2", cardId: "push" });
      const passed = take(pushed.state, { type: "passPriority", playerId: "p2" });
      expect(passed.state.chain).toHaveLength(1);
      expect(passed.state.priority).toBe("p1");
      return cast(passed.state, "zap");
    };
    expect(answer(NORTH)).toBeUndefined();
    expect(answer(SOUTH)).toBe("wrongTiming");
  });

  it("only your spells: the opponent's are not given it", () => {
    expect(cast(board(NORTH, "p2"), "zap2", "p2")).toBe("wrongTiming");
  });
});

describe("Orianna, Mechanical Marvel: once each turn, while at a battlefield, a gear costs [1][A] less", () => {
  const board = (where: Location) =>
    makeState({
      p1: { hand: ["g1", "g2", "free"], runePool: RICH, mainDeck: DECK },
      cards: [
        as(mind.oriannaMechanicalMarvel, "ori"),
        gear("g1", { cost: cost({ energy: 3, power: { mind: 1 } }) }),
        gear("g2", { cost: cost({ energy: 3, power: { mind: 1 } }) }),
        gear("free"),
        unit("u1", { cost: cost({ energy: 3, power: { mind: 1 } }) }),
        ...FILLER,
      ],
      permanents: [{ cardId: "ori", location: where }],
      battlefields: [["bf-north", "p1"]],
    });
  const paid = (step: Step, cardId: string) => {
    const event = step.events.find((e): e is Extract<GameEvent, { type: "costPaid" }> => e.type === "costPaid" && e.cardId === cardId);
    const c = event!.cost;
    return { energy: c.energy, power: c.anyPower + Object.values(c.power).reduce((sum: number, n) => sum + (n ?? 0), 0) };
  };
  const gearPlay = (state: GameState, cardId: string) => playUnit(state, cardId, { destination: BASE });

  it("the first gear costs [1] and a Power less; the second pays in full", () => {
    const first = gearPlay(board(NORTH), "g1");
    expect(paid(first, "g1")).toEqual({ energy: 2, power: 0 });
    const second = gearPlay(settle(first).state, "g2");
    expect(paid(second, "g2")).toEqual({ energy: 3, power: 1 });
  });

  it("in its base it gives nothing", () => {
    expect(paid(gearPlay(board(BASE), "g1"), "g1")).toEqual({ energy: 3, power: 1 });
  });

  it("a gear with no cost does not use it up; a unit is not a gear", () => {
    const free = settle(gearPlay(board(NORTH), "free"));
    expect(paid(gearPlay(free.state, "g1"), "g1")).toEqual({ energy: 2, power: 0 });
    const base = board(NORTH);
    const withUnit: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["u1", "g1"] } } };
    const unitPlayed = settle(playUnit(withUnit, "u1"));
    expect(paid(unitPlayed, "u1")).toEqual({ energy: 3, power: 1 });
    expect(paid(gearPlay(unitPlayed.state, "g1"), "g1")).toEqual({ energy: 2, power: 0 });
  });

  it("\"you may\": a gear play can pass it up, paying in full, and the next gear still gets it (R355.1)", () => {
    const declined = playUnit(board(NORTH), "g1", { destination: BASE, declineDiscount: true });
    expect(paid(declined, "g1")).toEqual({ energy: 3, power: 1 });
    expect(paid(gearPlay(settle(declined).state, "g2"), "g2")).toEqual({ energy: 2, power: 0 });
  });

  it("a gear an effect plays ignoring its cost does not use it up (nothing to take off)", () => {
    const base = board(NORTH);
    const raise = spellDoing("raise", { op: "playFromTrash", ignore: "all", orType: "gear", toBase: true });
    const state: GameState = {
      ...base,
      cards: { ...base.cards, raise },
      players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["raise", "g1"], trash: ["g2"] } },
    };
    const raised = settle(start(play(state, "raise")));
    expect(raised.state.permanents.g2).toBeDefined();
    expect(paid(gearPlay(raised.state, "g1"), "g1")).toEqual({ energy: 2, power: 0 });
  });

  it("legalActions offers each gear play both ways while the discount reaches it, and only then", () => {
    const offers = (state: GameState, cardId: string) =>
      legalActions(state, "p1").filter((a) => a.type === "playUnitFromHand" && a.cardId === cardId && a.destination?.kind === "base");
    const declining = (state: GameState, cardId: string) =>
      offers(state, cardId).filter((a) => a.type === "playUnitFromHand" && a.declineDiscount === true);
    expect(offers(board(NORTH), "g1")).toHaveLength(2);
    expect(declining(board(NORTH), "g1")).toHaveLength(1);
    // In her base, for a gear that costs nothing, and once spent: no such choice.
    expect(declining(board(BASE), "g1")).toEqual([]);
    expect(declining(board(NORTH), "free")).toEqual([]);
    expect(declining(settle(gearPlay(board(NORTH), "g1")).state, "g2")).toEqual([]);
    expect(reason(board(BASE), { type: "playUnitFromHand", playerId: "p1", cardId: "g1", destination: BASE, declineDiscount: true })).toBe(
      "noAdditionalCost",
    );
  });

  it("it is back the next turn", () => {
    const first = settle(gearPlay(board(NORTH), "g1"));
    const theirs = settle(start(take(first.state, { type: "endTurn", playerId: "p1" })));
    const mine = settle(start(take(theirs.state, { type: "endTurn", playerId: "p2" })));
    const funded: GameState = { ...mine.state, players: { ...mine.state.players, p1: { ...seatOf(mine.state, "p1"), runePool: RICH } } };
    expect(funded.turn.player).toBe("p1");
    expect(paid(gearPlay(funded, "g2"), "g2")).toEqual({ energy: 2, power: 0 });
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["mind-rad"] ?? [])].sort());
  });
});
