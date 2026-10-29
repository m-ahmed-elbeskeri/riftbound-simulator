import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, modifyMight, passive } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as bodyVen from "../src/decks/body-ven.js";
import * as calmSfd from "../src/decks/calm-sfd.js";
import * as champions from "../src/decks/champions.js";
import * as legends from "../src/decks/legends.js";
import * as orderSfd from "../src/decks/order-sfd.js";
import * as orderVen from "../src/decks/order-ven.js";
import * as rengar from "../src/decks/rengar.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

/**
 * R709 — "A Unit 'becomes Mighty' at the moment its Might changes from being
 * less than 5 to being 5 or greater", whatever changed it (R710: a unit on the
 * board is evaluated by its current Might). Every case here goes through
 * `applyAction`; the crossing is found by `observeMight` (src/mighty.ts).
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const RICH = pool({ energy: 30, power: { body: 9, order: 9, calm: 9 }, universalPower: 9 });

type Step = { state: GameState; events: GameEvent[] };

function take(state: GameState, action: Action): Step {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);

/** Plays out answers (yes where offered), priority and focus. */
function settle(from: Step, prefer: (options: Action[]) => Action | undefined = yes): Step {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 80; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options) ?? options[0];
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

const became = (events: GameEvent[], cardId?: CardId) =>
  events.filter((e) => e.type === "becameMighty" && (cardId === undefined || e.cardId === cardId));
const triggersOf = (events: GameEvent[], cardId: CardId) =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === cardId);

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
/** The derived index of a card's [Empower] or [Equip] ability (R827, R820). */
const empowerOf = (state: GameState, id: string): number =>
  abilitiesOf(state, id).findIndex((a) => a.kind === "activated" && a.effect.op === "empowerSelf");
const equipOf = (state: GameState, id: string): number =>
  abilitiesOf(state, id).findIndex((a) => a.kind === "activated" && a.effect.op === "attachSelf");
const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  settle(take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra }));
const cast = (state: GameState, cardId: string, targets: CardId[] = []) =>
  settle(take(state, { type: "playSpell", playerId: "p1", cardId, ...(targets.length ? { targets } : {}) }));

/** Grand Duelist as the Legend and Fiora, Worthy on the board, with whatever else. */
function fioraBoard(extra: CardInstance[], permanents: { cardId: string; exhausted?: boolean }[], hand: string[] = []): GameState {
  return makeState({
    p1: { legend: "gd", hand, runeDeck: ["r1", "r2"], runePool: RICH },
    cards: [as(legends.grandDuelist, "gd"), as(orderSfd.fioraWorthy, "fiora"), runeCard("r1", "body"), runeCard("r2", "order"), ...extra],
    permanents: [{ cardId: "fiora" }, ...permanents],
    battlefields: ["bf-north"],
  });
}

describe("becoming [Mighty] by [Empower] (R709, R828.1.b.1)", () => {
  it("Kayle, Justified going 3 to 5 sets off Grand Duelist and Fiora, Worthy", () => {
    const state = fioraBoard([as(orderVen.kayleJustified, "kayle")], [{ cardId: "kayle", exhausted: true }]);
    expect(mightOf(state, "kayle")).toBe(3);
    const done = activate(state, "kayle", empowerOf(state, "kayle"));
    expect(mightOf(done.state, "kayle")).toBe(5);
    expect(became(done.events, "kayle")).toHaveLength(1);
    expect(triggersOf(done.events, "gd")).toHaveLength(1);
    expect(triggersOf(done.events, "fiora")).toHaveLength(1);
    // Grand Duelist channelled a rune exhausted; Fiora readied the unit.
    expect(seatOf(done.state, "p1").runes).toHaveLength(1);
    expect(seatOf(done.state, "p1").legendExhausted).toBe(true);
    expect(done.state.permanents.kayle?.exhausted).toBe(false);
  });

  it("Kayle's second [Empower], 5 to 7, is not a crossing", () => {
    const state = fioraBoard([as(orderVen.kayleJustified, "kayle")], [{ cardId: "kayle" }]);
    const first = activate(state, "kayle", empowerOf(state, "kayle"));
    const second = activate(first.state, "kayle", empowerOf(first.state, "kayle"));
    expect(mightOf(second.state, "kayle")).toBe(7);
    expect(became(second.events)).toHaveLength(0);
    expect(triggersOf(second.events, "fiora")).toHaveLength(0);
  });

  it("Ambessa, The Wolf going 4 to 7 sets off both", () => {
    const state = fioraBoard([as(champions.ambessaTheWolf, "ambessa")], [{ cardId: "ambessa", exhausted: true }]);
    const done = activate(state, "ambessa", empowerOf(state, "ambessa"));
    expect(mightOf(done.state, "ambessa")).toBe(7);
    expect(became(done.events, "ambessa")).toHaveLength(1);
    expect(triggersOf(done.events, "gd")).toHaveLength(1);
    expect(triggersOf(done.events, "fiora")).toHaveLength(1);
    expect(done.state.permanents.ambessa?.exhausted).toBe(false);
  });

  it("Legion Marauder going 2 to 3 does not", () => {
    const state = fioraBoard([as(bodyVen.legionMarauder, "lm")], [{ cardId: "lm" }]);
    const done = activate(state, "lm", empowerOf(state, "lm"));
    expect(mightOf(done.state, "lm")).toBe(3);
    expect(became(done.events)).toHaveLength(0);
  });
});

describe("becoming [Mighty] by an Equipment (R716)", () => {
  const board = (might: number) =>
    fioraBoard(
      [as(calmSfd.brutalizer, "brut"), unit("ally", { might }), unit("other", { might: 1 })],
      [{ cardId: "brut" }, { cardId: "ally", exhausted: true }, { cardId: "other" }],
    );
  it("Brutalizer attached to a 2-Might unit (+1, +2 this turn) makes it 5: one crossing", () => {
    const done = activate(board(2), "brut", equipOf(board(2), "brut"), { targets: ["ally"] });
    expect(done.state.permanents.brut?.attachedTo).toBe("ally");
    expect(mightOf(done.state, "ally")).toBe(5);
    expect(became(done.events, "ally")).toHaveLength(1);
    expect(triggersOf(done.events, "gd")).toHaveLength(1);
    expect(triggersOf(done.events, "fiora")).toHaveLength(1);
  });
  it("the 'this turn' +2 lapsing is seen, so regaining 5 later is a new crossing", () => {
    const up = spellDoing("up", modifyMight(2, "thisTurn"), [{ type: "unit" }]);
    const start = board(2);
    const withSpell: GameState = { ...start, cards: { ...start.cards, up }, players: { ...start.players, p1: { ...seatOf(start, "p1"), hand: ["up"] } } };
    const on = activate(withSpell, "brut", equipOf(withSpell, "brut"), { targets: ["ally"] });
    expect(became(on.events, "ally")).toHaveLength(1);
    // R317.2.c — the turn ends and with it "attached this turn".
    const ended = settle(take(on.state, { type: "endTurn", playerId: "p1" }));
    expect(mightOf(ended.state, "ally")).toBe(3);
    expect(ended.state.mightSeen?.ally).toBe(3);
    expect(became(ended.events)).toHaveLength(0);
    const back = settle(take(ended.state, { type: "endTurn", playerId: "p2" }));
    const again = cast(back.state, "up", ["ally"]);
    expect(mightOf(again.state, "ally")).toBe(5);
    expect(became(again.events, "ally")).toHaveLength(1);
  });
  it("an attached Equipment's own [Equip] is Inactive (R718.2, R721.2): it cannot hop to another unit", () => {
    const on = activate(board(2), "brut", equipOf(board(2), "brut"), { targets: ["ally"] });
    expect(equipOf(on.state, "brut")).toBe(-1);
  });
});

describe("becoming [Mighty] by a passive switching on", () => {
  const anthem = unit("anthem", {
    might: 1,
    abilities: [passive({ target: "otherFriendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 1 })],
  });
  it("an aura's source arriving lifts a 4 to 5", () => {
    const state = fioraBoard([anthem, unit("ally", { might: 4 })], [{ cardId: "ally", exhausted: true }], ["anthem"]);
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "anthem" }));
    expect(mightOf(done.state, "ally")).toBe(5);
    expect(became(done.events, "ally")).toHaveLength(1);
    expect(triggersOf(done.events, "gd")).toHaveLength(1);
    expect(triggersOf(done.events, "fiora")).toHaveLength(1);
  });
  it("the source leaving and another arriving is a second crossing", () => {
    const state = fioraBoard(
      [anthem, { ...anthem, id: "anthem2" }, unit("ally", { might: 4 }), spellDoing("slay", { op: "kill", targetIndex: 0 }, [{ type: "unit" }])],
      [{ cardId: "ally" }],
      ["anthem", "anthem2", "slay"],
    );
    const first = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "anthem" }));
    expect(became(first.events, "ally")).toHaveLength(1);
    const gone = cast(first.state, "slay", ["anthem"]);
    expect(mightOf(gone.state, "ally")).toBe(4);
    expect(became(gone.events)).toHaveLength(0);
    const again = settle(take(gone.state, { type: "playUnitFromHand", playerId: "p1", cardId: "anthem2" }));
    expect(became(again.events, "ally")).toHaveLength(1);
  });
  it("[Assault] while attacking: a 4-Might [Assault] unit moving into a showdown becomes Mighty", () => {
    const state = makeState({
      p1: { legend: "gd", runeDeck: ["r1"] },
      cards: [as(legends.grandDuelist, "gd"), runeCard("r1", "body"), unit("raider", { might: 4, keywords: ["assault"], assault: 1 }), unit("guard", { might: 1 })],
      permanents: [{ cardId: "raider" }, { cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "raider", destination: NORTH });
    expect(mightOf(moved.state, "raider")).toBe(5);
    expect(became(moved.events, "raider")).toHaveLength(1);
    expect(triggersOf(moved.events, "gd")).toHaveLength(1);
  });
});

describe("one crossing is one event", () => {
  it("Punch First on a 2-Might unit: Grand Duelist and Fiora once each", () => {
    const state = fioraBoard([as(rengar.punchFirst, "pf"), unit("ally", { might: 2 })], [{ cardId: "ally", exhausted: true }], ["pf"]);
    const done = cast(state, "pf", ["ally"]);
    expect(mightOf(done.state, "ally")).toBe(7);
    expect(became(done.events)).toHaveLength(1);
    expect(triggersOf(done.events, "gd")).toHaveLength(1);
    expect(triggersOf(done.events, "fiora")).toHaveLength(1);
  });
  it("none when the unit was already Mighty", () => {
    const state = fioraBoard([as(rengar.punchFirst, "pf"), unit("ally", { might: 5 })], [{ cardId: "ally", exhausted: true }], ["pf"]);
    const done = cast(state, "pf", ["ally"]);
    expect(mightOf(done.state, "ally")).toBe(10);
    expect(became(done.events)).toHaveLength(0);
    expect(triggersOf(done.events, "gd")).toHaveLength(0);
    expect(done.state.permanents.ally?.exhausted).toBe(true);
  });
  it("a unit with printed Might 5 or more arriving does not become Mighty (R711)", () => {
    const state = fioraBoard([unit("big", { might: 6 })], [], ["big"]);
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "big" }));
    expect(became(done.events)).toHaveLength(0);
  });
  it("fires again only after dropping under 5 and returning", () => {
    const up = spellDoing("up", modifyMight(1, "thisTurn"), [{ type: "unit" }]);
    const down = spellDoing("down", modifyMight(-2, "thisTurn"), [{ type: "unit" }]);
    const state = fioraBoard(
      [up, { ...up, id: "up2" }, { ...up, id: "up3" }, down, unit("ally", { might: 4 })],
      [{ cardId: "ally" }],
      ["up", "up2", "up3", "down"],
    );
    let step = cast(state, "up", ["ally"]);
    expect(became(step.events, "ally")).toHaveLength(1);
    step = cast(step.state, "down", ["ally"]);
    expect(mightOf(step.state, "ally")).toBe(3);
    step = cast(step.state, "up2", ["ally"]);
    expect(became(step.events)).toHaveLength(0);
    step = cast(step.state, "up3", ["ally"]);
    expect(mightOf(step.state, "ally")).toBe(5);
    expect(became(step.events, "ally")).toHaveLength(1);
    // Fiora, Worthy is offered each time (Grand Duelist is exhausted by now).
    expect(triggersOf(step.events, "fiora")).toHaveLength(1);
  });
  it("the record of Might seen is plain data and the crossing survives a JSON round trip", () => {
    const state = fioraBoard([as(orderVen.kayleJustified, "kayle")], [{ cardId: "kayle" }]);
    const first = activate(JSON.parse(JSON.stringify(state)) as GameState, "kayle", empowerOf(JSON.parse(JSON.stringify(state)) as GameState, "kayle"));
    expect(became(first.events, "kayle")).toHaveLength(1);
    expect(first.state.mightSeen).toEqual({ fiora: 3, kayle: 5 });
    const second = activate(JSON.parse(JSON.stringify(first.state)) as GameState, "kayle", empowerOf(JSON.parse(JSON.stringify(first.state)) as GameState, "kayle"));
    expect(became(second.events)).toHaveLength(0);
  });
});

describe("Renekton, Brute: 'when my Might becomes 10 or more'", () => {
  const board = (extra: CardInstance[], permanents: { cardId: string }[], hand: string[] = []) =>
    makeState({
      p1: { hand, runePool: RICH },
      cards: [as(bodyVen.renektonBrute, "ren"), ...extra],
      permanents: [{ cardId: "ren" }, ...permanents],
    });
  it("his own ability carrying him from 9 to 10 empowers him", () => {
    const pump = spellDoing("pump", modifyMight(5, "thisTurn"), [{ type: "unit" }]);
    let step = cast(board([pump], [], ["pump"]), "pump", ["ren"]);
    expect(mightOf(step.state, "ren")).toBe(9);
    expect(step.state.permanents.ren?.empowered).not.toBe(true);
    step = activate(step.state, "ren", 0);
    expect(mightOf(step.state, "ren")).toBe(10);
    expect(step.state.permanents.ren?.empowered).toBe(true);
    expect(keywordsOf(step.state, "ren")).toContain("ganking");
  });
  it("an aura arriving that carries him to 10 empowers him too", () => {
    const pump = spellDoing("pump", modifyMight(5, "thisTurn"), [{ type: "unit" }]);
    const anthem = unit("anthem", { abilities: [passive({ target: "otherFriendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 1 })] });
    let step = cast(board([pump, anthem], [], ["pump", "anthem"]), "pump", ["ren"]);
    step = settle(take(step.state, { type: "playUnitFromHand", playerId: "p1", cardId: "anthem" }));
    expect(mightOf(step.state, "ren")).toBe(10);
    expect(step.events.filter((e) => e.type === "mightReached")).toHaveLength(1);
    expect(step.state.permanents.ren?.empowered).toBe(true);
  });
});
