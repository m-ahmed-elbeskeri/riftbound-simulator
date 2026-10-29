import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Ability, Effect } from "../src/abilities.js";
import {
  activated,
  allOf,
  banishTopToPlay,
  chosenCost,
  createToken,
  dealDamage,
  discardCost,
  additionalCost,
  draw,
  entersReady,
  exhaust,
  exhaustSelf,
  ifThen,
  modifyMight,
  onYourTurn,
  passive,
  playedFrom,
  playThisFromTrashFor,
  predict,
  ready,
  setBaseMight,
  showedOff,
  showOff,
  stun,
  whenIBecomeExhausted,
  withShownOff,
} from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, characteristicsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { showOffChoices } from "../src/show-off.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import type { TriggeredAbility } from "../src/triggers.js";
import { cost, makeState, pool, unit } from "./fixtures.js";

/**
 * The shared mechanics of the Radiance set (Core Rules 2026-10-09), each
 * proved on small cards built here: [Disarm] (R831), "when you reduce the
 * Might of an enemy unit", [Show Off] (R832), "when I become exhausted",
 * "when you play a card with Energy cost [7] or more" with a play from the
 * trash, the face-down play hooks, "banish the top card of your Main Deck,
 * you may play it", and "its base Might becomes N".
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { fury: 9, order: 9, calm: 9 }, universalPower: 9 });

type Step = { state: GameState; events: GameEvent[] };

function take(state: GameState, action: Action): Step {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus, `prefer` picking an answer where wanted. */
function settle(
  from: Step,
  prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined,
): Step {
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

const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }, ...(extra.abilities ?? [])],
});
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const triggersOf = (events: GameEvent[], cardId: CardId): number =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === cardId).length;
const mightEvents = (events: GameEvent[], cardId: CardId) =>
  events.filter((e): e is Extract<GameEvent, { type: "mightModified" }> => e.type === "mightModified" && e.cardId === cardId);
const onTurn = (state: GameState, player: "p1" | "p2", number = 2): GameState => ({
  ...state,
  turn: { player, phase: "main", number },
});
const move = (cardId: CardId, destination: Location = NORTH, alsoMove?: CardId[]): Action => ({
  type: "standardMove",
  playerId: "p1",
  cardId,
  destination,
  ...(alsoMove !== undefined ? { alsoMove } : {}),
});

// ---------------------------------------------------------------------------
// [Disarm] — R831 (2026-10-09).
// ---------------------------------------------------------------------------

describe("[Disarm] (R831)", () => {
  /** p1 attacks bf-north, which p2 holds with `foe` (6 [M]). */
  const attack = (cards: CardInstance[], mine: CardId[]) =>
    makeState({
      cards: [...cards, unit("foe", { might: 6 })],
      permanents: [...mine.map((cardId) => ({ cardId })), { cardId: "foe", controller: "p2" as const, location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });

  it("when I attack, give an enemy unit here -1 [M] this turn (R831.1.d)", () => {
    const state = attack([unit("d", { might: 3, keywords: ["disarm"] })], ["d"]);
    expect(characteristicsOf(state, "d").disarm).toBe(1);

    const done = settle(take(state, move("d")), naming("foe"));
    expect(triggersOf(done.events, "d")).toBe(1);
    expect(mightEvents(done.events, "foe")).toEqual([
      { type: "mightModified", playerId: "p1", cardId: "foe", amount: -1, duration: "thisTurn" },
    ]);
    // "This turn": the foe survived the 3 it was dealt and is still down one.
    expect(mightOf(done.state, "foe")).toBe(5);
  });

  it("[Disarm 2] takes its printed value (R831.1.c)", () => {
    const state = attack([unit("d", { might: 3, keywords: ["disarm"], disarm: 2 })], ["d"]);
    expect(characteristicsOf(state, "d").disarm).toBe(2);
    const done = settle(take(state, move("d")), naming("foe"));
    expect(mightEvents(done.events, "foe").map((e) => e.amount)).toEqual([-2]);
  });

  it("two 'Your Mechs have [Disarm]' give each Mech Disarm 2, and one trigger (R831.1.d.1, R831.2)", () => {
    const sentry = (id: string) =>
      unit(id, {
        might: 2,
        tags: ["Mech"],
        abilities: [passive({ target: "friendlyUnits", tag: "Mech" }, { layer: "ability", op: "grantKeyword", keyword: "disarm" })],
      });
    const state = attack([sentry("s1"), sentry("s2"), unit("plain", { might: 2 })], ["s1", "s2", "plain"]);
    expect(characteristicsOf(state, "s1").disarm).toBe(2);
    expect(characteristicsOf(state, "s2").disarm).toBe(2);
    expect(characteristicsOf(state, "plain").disarm).toBe(0);
    // One derived ability, however many instances.
    const attackTriggers = abilitiesOf(state, "s1").filter(
      (a): a is TriggeredAbility => a.kind === "triggered" && a.trigger.on === "designated",
    );
    expect(attackTriggers).toHaveLength(1);

    const done = settle(take(state, move("s1")), naming("foe"));
    expect(triggersOf(done.events, "s1")).toBe(1);
    expect(mightEvents(done.events, "foe").map((e) => e.amount)).toEqual([-2]);
  });

  it("a printed value and a granted one are summed", () => {
    const base = attack([unit("d", { might: 3, keywords: ["disarm"], disarm: 2 })], ["d"]);
    const state: GameState = {
      ...base,
      modifiers: [
        { id: "g", targetId: "d", modification: { layer: "ability", op: "grantKeyword", keyword: "disarm" }, duration: "thisTurn" },
      ],
    };
    expect(characteristicsOf(state, "d").disarm).toBe(3);
  });

  it("is an attack trigger: a defender with [Disarm] does nothing", () => {
    const base = makeState({
      cards: [unit("d", { might: 3, keywords: ["disarm"] }), unit("foe", { might: 2 })],
      permanents: [{ cardId: "d", location: NORTH }, { cardId: "foe", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(onTurn(base, "p2"), { type: "standardMove", playerId: "p2", cardId: "foe", destination: NORTH }));
    expect(triggersOf(done.events, "d")).toBe(0);
    expect(mightEvents(done.events, "foe")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// "When you reduce the Might of an enemy unit here by 1 or more" (Ahri, Confident).
// ---------------------------------------------------------------------------

describe("when you reduce the Might of an enemy unit here", () => {
  const ahri = (extra: Partial<CardInstance> = {}): CardInstance =>
    unit("ahri", {
      might: 4,
      abilities: [
        {
          kind: "triggered",
          trigger: { on: "mightReduced", subject: "enemy", here: true },
          targetsSource: true,
          effect: modifyMight(1, "thisTurn"),
        },
      ],
      ...extra,
    });
  const weaken = (id: string, amount: number, min?: number) =>
    spellDoing(id, modifyMight(amount, "thisTurn", min === undefined ? {} : { min }), [{ type: "unit" }], { keywords: ["reaction"] });
  /** Ahri and an enemy `foe` stand together at bf-north; `elsewhere` is an enemy in its base. */
  const together = (cards: CardInstance[], extra: Partial<Parameters<typeof makeState>[0]> = {}) =>
    makeState({
      p1: { hand: ["w"], runePool: RICH },
      p2: { hand: ["w2"], runePool: RICH },
      cards: [ahri(), unit("foe", { might: 5 }), unit("elsewhere", { might: 5 }), unit("friend", { might: 5 }), ...cards],
      permanents: [
        { cardId: "ahri", location: NORTH },
        { cardId: "friend", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "elsewhere", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
      ...extra,
    });
  const cast = (state: GameState, cardId: string, target: string, playerId: "p1" | "p2" = "p1") =>
    settle(take(state, { type: "playSpell", playerId, cardId, targets: [target] }));

  it("a spell you control giving an enemy unit here -[M] triggers it", () => {
    const done = cast(together([weaken("w", -2)]), "w", "foe");
    expect(done.events.filter((e) => e.type === "mightReduced")).toEqual([
      { type: "mightReduced", playerId: "p1", cardId: "foe", amount: 2 },
    ]);
    expect(triggersOf(done.events, "ahri")).toBe(1);
    expect(mightOf(done.state, "ahri")).toBe(5);
  });

  it("not for an enemy unit somewhere else, a friendly unit, or an opponent's reduction", () => {
    expect(triggersOf(cast(together([weaken("w", -2)]), "w", "elsewhere").events, "ahri")).toBe(0);
    expect(triggersOf(cast(together([weaken("w", -2)]), "w", "friend").events, "ahri")).toBe(0);
    const theirs = cast(onTurn(together([weaken("w2", -2)]), "p2"), "w2", "foe", "p2");
    expect(theirs.events.some((e) => e.type === "mightReduced" && e.playerId === "p2")).toBe(true);
    expect(triggersOf(theirs.events, "ahri")).toBe(0);
  });

  it("'by 1 or more': a decrease its floor takes to nothing is no reduction", () => {
    const state = together([weaken("w", -2, 1), unit("weak", { might: 1 })], {
      permanents: [
        { cardId: "ahri", location: NORTH },
        { cardId: "weak", controller: "p2", location: NORTH },
      ],
    });
    const done = cast(state, "w", "weak");
    expect(done.events.some((e) => e.type === "mightReduced")).toBe(false);
    expect(triggersOf(done.events, "ahri")).toBe(0);
  });

  it("an increase is not a reduction", () => {
    const done = cast(together([weaken("w", 2)]), "w", "foe");
    expect(done.events.some((e) => e.type === "mightReduced")).toBe(false);
  });

  it("the [Disarm] trigger itself reduces: Ahri attacks and gets +1", () => {
    const state = makeState({
      cards: [ahri({ keywords: ["disarm"] }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "ahri" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, move("ahri")), naming("foe"));
    expect(mightEvents(done.events, "foe").map((e) => e.amount)).toEqual([-1]);
    expect(mightEvents(done.events, "ahri").map((e) => e.amount)).toEqual([1]);
  });

  it("each enemy unit here an 'each' effect reduces is its own trigger", () => {
    const sweep = spellDoing("w", { op: "modifyMightEach", who: "enemy", amount: -1, duration: "thisTurn" });
    const state = together([sweep, unit("foe2", { might: 5 })], {
      permanents: [
        { cardId: "ahri", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "foe2", controller: "p2", location: NORTH },
        { cardId: "elsewhere", controller: "p2" },
      ],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "w" }));
    expect(triggersOf(done.events, "ahri")).toBe(2);
    expect(mightOf(done.state, "ahri")).toBe(6);
  });

  describe("static passives (radiance-rules-update.md: Leona, Zealot)", () => {
    // "Stunned enemy units here have -8 [M], to a minimum of 1 [M]."
    const leona = unit("leona", {
      might: 4,
      abilities: [
        passive({ target: "enemyUnits", here: true }, { layer: "arithmetic", op: "addMight", amount: -8, floor: 1 }, { when: "stunned" }),
      ],
    });
    const discipline = spellDoing("w2", modifyMight(2, "thisTurn"), [{ type: "unit" }], { keywords: ["reaction"] });
    const board = (foeMight: number, stunned: boolean) =>
      makeState({
        p1: { hand: ["st"], runePool: RICH },
        p2: { hand: ["w2"], runePool: RICH },
        cards: [ahri(), leona, unit("foe", { might: foeMight }), spellDoing("st", stun(0), [{ type: "unit" }]), discipline],
        permanents: [
          { cardId: "ahri", location: NORTH },
          { cardId: "leona", location: NORTH },
          { cardId: "foe", controller: "p2", location: NORTH, ...(stunned ? { stunned: true as const } : {}) },
        ],
        battlefields: [["bf-north", "p1"]],
      });

    it("a 3 [M] unit being stunned and receiving -2 [M] from the passive is a reduction", () => {
      const done = cast(board(3, false), "st", "foe");
      expect(mightOf(done.state, "foe")).toBe(1);
      expect(done.events.filter((e) => e.type === "mightReduced")).toEqual([
        { type: "mightReduced", playerId: "p1", cardId: "foe", amount: 2, passive: true },
      ]);
      expect(triggersOf(done.events, "ahri")).toBe(1);
    });

    it("a stunned 1 [M] unit given +2 goes from a -0 effect to a -2 effect: Ahri triggers", () => {
      const state = onTurn(board(1, true), "p2");
      expect(characteristicsOf(state, "foe").reducedBy).toBeUndefined();
      const done = cast(state, "w2", "foe", "p2");
      expect(mightOf(done.state, "foe")).toBe(1);
      expect(characteristicsOf(done.state, "foe").reducedBy).toEqual({ p1: 2 });
      expect(triggersOf(done.events, "ahri")).toBe(1);
    });

    it("a stunned 3 [M] unit given +2 has no new reduction applied to it: no trigger", () => {
      const state = onTurn(board(3, true), "p2");
      expect(characteristicsOf(state, "foe").reducedBy).toEqual({ p1: 2 });
      const done = cast(state, "w2", "foe", "p2");
      expect(characteristicsOf(done.state, "foe").reducedBy).toEqual({ p1: 4 });
      expect(done.events.some((e) => e.type === "mightReduced")).toBe(false);
      expect(triggersOf(done.events, "ahri")).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------
// [Show Off] — R832 (2026-10-09).
// ---------------------------------------------------------------------------

describe("[Show Off] (R832)", () => {
  // "[Show Off] a Mech. I enter ready if you showed off."
  const construct = unit("construct", {
    might: 4,
    tags: ["Mech"],
    abilities: [showOff({ tag: "Mech" }), entersReady(showedOff)],
  });
  // "[Show Off] a unit. If you showed off a unit, deal damage equal to that unit's Might to a unit."
  const roar: CardInstance = {
    ...unit("roar", { type: "spell" }),
    abilities: [
      { ...activated([], ifThen(showedOff, withShownOff("might", dealDamage(0, 0)))), targeting: { filters: [{ type: "unit" }] } },
      showOff({ type: "unit" }),
    ],
  };
  const plays = (state: GameState, cardId: CardId) =>
    legalActions(state, "p1").filter(
      (a): a is Extract<Action, { type: "playUnitFromHand" | "playSpell" }> =>
        (a.type === "playUnitFromHand" || a.type === "playSpell") && a.cardId === cardId,
    );
  const shows = (state: GameState, cardId: CardId) => [...new Set(plays(state, cardId).map((a) => a.showOff))];

  const mechBoard = () =>
    makeState({
      p1: { hand: ["construct", "handMech", "handMech2", "handOther"], runePool: RICH },
      p2: { hand: ["theirHandMech"] },
      cards: [
        construct,
        unit("handMech", { name: "Spare Mech", tags: ["Mech"] }),
        unit("handMech2", { name: "Spare Mech", tags: ["Mech"] }),
        unit("handOther", { tags: ["Poro"] }),
        unit("theirHandMech", { tags: ["Mech"] }),
        unit("boardMech", { tags: ["Mech"] }),
        unit("boardOther"),
        unit("theirMech", { tags: ["Mech"] }),
      ],
      permanents: [{ cardId: "boardMech" }, { cardId: "boardOther" }, { cardId: "theirMech", controller: "p2" }],
    });

  it("offers each play without showing off, revealing a matching card from hand, or picking a matching friendly object", () => {
    const state = mechBoard();
    expect(showOffChoices(state, "p1", "construct")).toEqual(["handMech", "handMech2", "boardMech"]);
    // Two cards of one name in hand are one answer; not showing off is always one.
    expect(shows(state, "construct")).toEqual([undefined, "handMech", "boardMech"]);
  });

  it("a card without [Show Off] is offered nothing to show, and showing something is refused", () => {
    const state = mechBoard();
    expect(shows(state, "handOther")).toEqual([undefined]);
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "handOther", showOff: "boardMech" })).toEqual({
      ok: false,
      reason: "invalidTarget",
    });
  });

  it("refuses what does not match, what is not yours, and the card itself", () => {
    const state = mechBoard();
    for (const showOffId of ["handOther", "boardOther", "theirMech", "theirHandMech", "construct"]) {
      expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "construct", showOff: showOffId }).ok).toBe(false);
    }
  });

  it("a card revealed from hand is revealed, and stays in hand; 'I enter ready if you showed off'", () => {
    const played = take(mechBoard(), { type: "playUnitFromHand", playerId: "p1", cardId: "construct", showOff: "handMech" });
    expect(played.events).toContainEqual({ type: "cardRevealed", playerId: "p1", cardId: "handMech" });
    expect(played.events).toContainEqual({
      type: "showedOff",
      playerId: "p1",
      cardId: "construct",
      shownId: "handMech",
      name: "Spare Mech",
      from: "hand",
    });
    expect(seatOf(played.state, "p1").hand).toContain("handMech");
    expect(played.state.permanents.construct?.exhausted).toBe(false);
    expect(played.state.permanents.construct?.shownOff?.cardId).toBe("handMech");
    // Not kept as Revealed: that state belongs to whatever is resolving.
    expect(played.state.revealed).toEqual([]);
  });

  it("an object picked on the board is not revealed", () => {
    const played = take(mechBoard(), { type: "playUnitFromHand", playerId: "p1", cardId: "construct", showOff: "boardMech" });
    expect(played.events.some((e) => e.type === "cardRevealed")).toBe(false);
    expect(played.events).toContainEqual({
      type: "showedOff",
      playerId: "p1",
      cardId: "construct",
      shownId: "boardMech",
      name: "boardMech",
      from: "board",
    });
    expect(played.state.permanents.construct?.exhausted).toBe(false);
  });

  it("'you may': played without showing off, it enters exhausted", () => {
    const played = take(mechBoard(), { type: "playUnitFromHand", playerId: "p1", cardId: "construct" });
    expect(played.state.permanents.construct?.exhausted).toBe(true);
    expect(played.state.permanents.construct?.shownOff).toBeUndefined();
  });

  it("a tag an object has through the layers answers 'a Mech' on the board", () => {
    const base = mechBoard();
    const state: GameState = {
      ...base,
      modifiers: [{ id: "t", targetId: "boardOther", modification: { layer: "trait", op: "addTag", tag: "Mech" }, duration: "thisTurn" }],
    };
    expect(showOffChoices(state, "p1", "construct")).toContain("boardOther");
  });

  describe("what was shown is locked in as it was shown (R832.1.d.1)", () => {
    const roarBoard = () =>
      makeState({
        p1: { hand: ["roar", "handBig"], runePool: RICH },
        cards: [roar, unit("handBig", { might: 6 }), unit("big", { might: 4 }), unit("foe", { might: 9 })],
        permanents: [{ cardId: "big" }, { cardId: "foe", controller: "p2" }],
      });
    const dealtTo = (events: GameEvent[], cardId: CardId) =>
      events.filter((e) => e.type === "damageDealt" && e.cardId === cardId).map((e) => (e.type === "damageDealt" ? e.amount : 0));

    it("deals the shown unit's Might", () => {
      const done = settle(take(roarBoard(), { type: "playSpell", playerId: "p1", cardId: "roar", targets: ["foe"], showOff: "big" }));
      expect(dealtTo(done.events, "foe")).toEqual([4]);
    });

    it("still deals 4 after the shown unit is given -2 [M] in response (the rule's Frigid Touch example)", () => {
      const played = take(roarBoard(), { type: "playSpell", playerId: "p1", cardId: "roar", targets: ["foe"], showOff: "big" });
      const weakened: GameState = {
        ...played.state,
        modifiers: [
          ...played.state.modifiers,
          { id: "frigid", targetId: "big", modification: { layer: "arithmetic", op: "addMight", amount: -2 }, duration: "thisTurn" },
        ],
      };
      expect(mightOf(weakened, "big")).toBe(2);
      expect(dealtTo(settle({ state: weakened, events: [] }).events, "foe")).toEqual([4]);
    });

    it("still deals damage after the shown unit has left the board, or the revealed card has left the hand", () => {
      const played = take(roarBoard(), { type: "playSpell", playerId: "p1", cardId: "roar", targets: ["foe"], showOff: "big" });
      const { big: _gone, ...permanents } = played.state.permanents;
      const returned: GameState = {
        ...played.state,
        permanents,
        players: { ...played.state.players, p1: { ...seatOf(played.state, "p1"), hand: ["handBig", "big"] } },
      };
      expect(dealtTo(settle({ state: returned, events: [] }).events, "foe")).toEqual([4]);

      const revealed = take(roarBoard(), { type: "playSpell", playerId: "p1", cardId: "roar", targets: ["foe"], showOff: "handBig" });
      const discarded: GameState = {
        ...revealed.state,
        players: { ...revealed.state.players, p1: { ...seatOf(revealed.state, "p1"), hand: [], trash: ["handBig"] } },
      };
      expect(dealtTo(settle({ state: discarded, events: [] }).events, "foe")).toEqual([6]);
    });

    it("reads Might as it stood on the board, not as printed", () => {
      const base = roarBoard();
      const buffed: GameState = { ...base, permanents: { ...base.permanents, big: { ...base.permanents.big!, buffed: true } } };
      const done = settle(take(buffed, { type: "playSpell", playerId: "p1", cardId: "roar", targets: ["foe"], showOff: "big" }));
      expect(dealtTo(done.events, "foe")).toEqual([5]);
    });

    it("'if you showed off': without it the spell does nothing", () => {
      const done = settle(take(roarBoard(), { type: "playSpell", playerId: "p1", cardId: "roar", targets: ["foe"] }));
      expect(dealtTo(done.events, "foe")).toEqual([]);
    });
  });

  describe("'a card', and what a card costs", () => {
    // "[Show Off] a card. When you play me, if you showed off a card, [Predict] equal to its Power cost, then draw 2."
    const empyrean = unit("empyrean", {
      might: 8,
      abilities: [
        showOff({ card: true }),
        {
          kind: "triggered",
          trigger: { on: "unitPlayed", subject: "self" },
          requires: showedOff,
          effect: { op: "seq", steps: [withShownOff("power", predict(0)), draw(2)] },
        },
      ],
    });
    const board = () =>
      makeState({
        p1: { hand: ["empyrean", "costly"], legend: "legend", mainDeck: ["d1", "d2", "d3", "d4"], runePool: RICH },
        cards: [
          empyrean,
          unit("costly", { cost: cost({ energy: 3, power: { fury: 1 }, anyPower: 1 }) }),
          unit("legend", { type: "legend" }),
          unit("token", { isToken: true }),
          unit("d1"),
          unit("d2"),
          unit("d3"),
          unit("d4"),
        ],
        permanents: [{ cardId: "token" }],
      });

    it("a token is not a card; the Legend is a friendly card on the board", () => {
      expect(showOffChoices(board(), "p1", "empyrean")).toEqual(["costly", "legend"]);
    });

    it("Predict equal to the shown card's Power cost, then draw 2", () => {
      const played = take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "empyrean", showOff: "costly" });
      expect(played.state.permanents.empyrean?.shownOff).toMatchObject({ energy: 3, power: 2, from: "hand" });
      const resolved = take(played.state, { type: "passPriority", playerId: "p1" });
      const asked = take(resolved.state, { type: "passPriority", playerId: "p2" });
      // Two Power pips: the top two cards are looked at.
      expect(asked.state.pending?.prompt).toMatchObject({ kind: "predict", legal: ["d1", "d2"] });
      const done = settle(asked);
      expect(seatOf(done.state, "p1").hand).toHaveLength(3);
    });

    it("the trigger keeps what was shown once its unit has left the board", () => {
      const played = take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "empyrean", showOff: "costly" });
      expect(played.state.chain[0]).toMatchObject({ kind: "trigger", shownOff: { cardId: "costly", power: 2 } });
      const { empyrean: _gone, ...permanents } = played.state.permanents;
      const done = settle({ state: { ...played.state, permanents }, events: [] });
      expect(done.events.filter((e) => e.type === "cardDrawn")).toHaveLength(2);
    });

    it("'if you showed off' is part of the condition: without it the ability never triggers", () => {
      const played = take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "empyrean" });
      expect(triggersOf(played.events, "empyrean")).toBe(0);
    });

    it("'a card with Energy cost [7] or more': played to four tokens instead of two", () => {
      // "Play two Recruits to your base. If you showed off, play four instead."
      const display: CardInstance = {
        ...unit("display", { type: "spell" }),
        abilities: [
          activated([], ifThen(showedOff, createToken("recruit", 4, { to: "base" }), createToken("recruit", 2, { to: "base" }))),
          showOff({ card: true, minEnergy: 7 }),
        ],
      };
      const state = makeState({
        p1: { hand: ["display", "seven", "six"], runePool: RICH },
        cards: [display, unit("seven", { cost: cost({ energy: 7 }) }), unit("six", { cost: cost({ energy: 6 }) }), unit("eight", { cost: cost({ energy: 8 }) })],
        permanents: [{ cardId: "eight" }],
      });
      expect(showOffChoices(state, "p1", "display")).toEqual(["seven", "eight"]);
      const recruits = (s: GameState) => Object.values(s.permanents).filter((p) => s.cards[p.cardId]?.isToken === true).length;
      expect(recruits(settle(take(state, { type: "playSpell", playerId: "p1", cardId: "display", showOff: "seven" })).state)).toBe(4);
      expect(recruits(settle(take(state, { type: "playSpell", playerId: "p1", cardId: "display" })).state)).toBe(2);
    });
  });

  describe("'a card with [Hidden]' (radiance-rules-update.md: Gutter Guardian)", () => {
    // "[Hidden] [Show Off] a card with [Hidden]. When you play me, if you showed off, [Add] [A]."
    const guardian = unit("guardian", {
      might: 3,
      keywords: ["hidden"],
      abilities: [
        showOff({ card: true, keyword: "hidden" }),
        { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, requires: showedOff, effect: { op: "addPower", domain: "any", amount: 1 } },
      ],
    });
    const board = (): GameState => ({
      ...makeState({
        p1: { hand: ["guardian", "sneak", "loud"], runePool: RICH },
        cards: [
          guardian,
          unit("sneak", { keywords: ["hidden"] }),
          unit("loud"),
          unit("lurker", { keywords: ["hidden"] }),
          unit("facedownSneak", { keywords: ["hidden"] }),
        ],
        permanents: [{ cardId: "lurker", location: NORTH }],
        battlefields: [["bf-north", "p1"]],
      }),
      turn: { player: "p1", phase: "main", number: 3 },
      facedown: { "bf-north": { cardId: "facedownSneak", controller: "p1", hiddenOnTurn: 1 } },
    });

    it("a facedown card can't be shown off; a card in hand or a face-up unit with [Hidden] can", () => {
      const state = board();
      expect(showOffChoices(state, "p1", "guardian")).toEqual(["sneak", "lurker"]);
      expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "guardian", showOff: "facedownSneak" }).ok).toBe(false);
    });

    it("showing off, its play effect adds a Power", () => {
      const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "guardian", showOff: "lurker" }));
      expect(done.events.some((e) => e.type === "powerAdded" && e.amount === 1)).toBe(true);
    });
  });

  it("the object shown off can go on to pay the card's own cost (R832.1.c.4)", () => {
    // "[Show Off] a Mech. As an additional cost to play this, discard 1."
    const rush: CardInstance = {
      ...unit("rush", { type: "spell" }),
      abilities: [activated([], ifThen(showedOff, draw(2))), showOff({ tag: "Mech" }), additionalCost(discardCost(1), false)],
    };
    const state = makeState({
      p1: { hand: ["rush", "handMech"], mainDeck: ["d1", "d2"], runePool: RICH },
      cards: [rush, unit("handMech", { tags: ["Mech"] }), unit("d1"), unit("d2")],
    });
    const done = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "rush", showOff: "handMech", costChoices: [["handMech"]] }),
    );
    expect(seatOf(done.state, "p1").trash).toContain("handMech");
    expect(seatOf(done.state, "p1").hand).toEqual(["d1", "d2"]);
  });
});

// ---------------------------------------------------------------------------
// "When I become exhausted", "another friendly unit", "three or more at the same time".
// ---------------------------------------------------------------------------

describe("becoming exhausted", () => {
  const whenExhausted: Ability = { kind: "triggered", trigger: whenIBecomeExhausted, effect: draw(1) };
  // "[E]: Draw 1." beside "When I become exhausted, draw 1."
  const oracle = (id = "oracle", extra: Partial<CardInstance> = {}) =>
    unit(id, { might: 2, abilities: [whenExhausted, activated([exhaustSelf], draw(1))], ...extra });
  const deck = { mainDeck: ["d1", "d2", "d3", "d4", "d5"] };
  const filler = [unit("d1"), unit("d2"), unit("d3"), unit("d4"), unit("d5")];
  const board = (cards: CardInstance[], permanents: { cardId: string; controller?: "p1" | "p2"; exhausted?: boolean; location?: Location }[], extra: Partial<GameState["players"]["p1"]> = {}) =>
    makeState({
      p1: { ...deck, runePool: RICH, ...extra },
      p2: { runePool: RICH },
      cards: [...cards, ...filler],
      permanents,
      battlefields: [["bf-north", "p1"]],
    });

  it("a Standard Move exhausts the unit: 'when I become exhausted' triggers", () => {
    const done = settle(take(board([oracle()], [{ cardId: "oracle" }]), move("oracle")));
    expect(done.events).toContainEqual({ type: "exhausted", playerId: "p1", cardIds: ["oracle"] });
    expect(triggersOf(done.events, "oracle")).toBe(1);
  });

  it("paying an exhaust cost triggers it", () => {
    const done = settle(take(board([oracle()], [{ cardId: "oracle" }]), { type: "activateAbility", playerId: "p1", sourceId: "oracle", abilityIndex: 1 }));
    expect(triggersOf(done.events, "oracle")).toBe(1);
    // The ability's own draw, and the trigger's.
    expect(done.events.filter((e) => e.type === "cardDrawn")).toHaveLength(2);
  });

  it("an effect that exhausts it triggers it, whoever controls the effect", () => {
    const tap = spellDoing("tap", exhaust(0), [{ type: "unit" }]);
    const state = onTurn(board([oracle(), tap], [{ cardId: "oracle" }]), "p2");
    const withHand: GameState = { ...state, players: { ...state.players, p2: { ...seatOf(state, "p2"), hand: ["tap"] } } };
    const done = settle(take(withHand, { type: "playSpell", playerId: "p2", cardId: "tap", targets: ["oracle"] }));
    expect(done.events).toContainEqual({ type: "exhausted", playerId: "p2", cardIds: ["oracle"] });
    expect(triggersOf(done.events, "oracle")).toBe(1);
  });

  it("entering exhausted is not becoming exhausted", () => {
    const played = settle(take(board([oracle()], [], { hand: ["oracle"] }), { type: "playUnitFromHand", playerId: "p1", cardId: "oracle" }));
    expect(played.state.permanents.oracle?.exhausted).toBe(true);
    expect(played.events.some((e) => e.type === "exhausted")).toBe(false);
    expect(triggersOf(played.events, "oracle")).toBe(0);
  });

  it("exhausting what is already exhausted does nothing (R414.1.b)", () => {
    const tap = spellDoing("tap", exhaust(0), [{ type: "unit" }]);
    const done = settle(take(board([oracle(), tap], [{ cardId: "oracle", exhausted: true }], { hand: ["tap"] }), { type: "playSpell", playerId: "p1", cardId: "tap", targets: ["oracle"] }));
    expect(done.events.some((e) => e.type === "exhausted")).toBe(false);
    expect(triggersOf(done.events, "oracle")).toBe(0);
  });

  it("works on a gear (Resplendent Rostrum)", () => {
    const rostrum = gear("rostrum", { abilities: [activated([exhaustSelf], draw(1)), whenExhausted] });
    const done = settle(take(board([rostrum], [{ cardId: "rostrum" }]), { type: "activateAbility", playerId: "p1", sourceId: "rostrum", abilityIndex: 0 }));
    expect(triggersOf(done.events, "rostrum")).toBe(1);
  });

  describe("'when another friendly unit becomes exhausted'", () => {
    const riven = unit("riven", {
      might: 5,
      abilities: [
        {
          kind: "triggered",
          trigger: { on: "exhausted", subject: "friendly", other: true, cardType: "unit" },
          targetsSource: true,
          effect: modifyMight(1, "thisTurn"),
        },
      ],
    });

    it("once for each other friendly unit exhausted, and not for herself", () => {
      const state = board([riven, unit("a"), unit("b")], [{ cardId: "riven" }, { cardId: "a" }, { cardId: "b" }]);
      const group = settle(take(state, move("a", NORTH, ["b", "riven"])));
      expect(group.events).toContainEqual({ type: "exhausted", playerId: "p1", cardIds: ["a", "b", "riven"] });
      expect(triggersOf(group.events, "riven")).toBe(2);
      expect(mightOf(group.state, "riven")).toBe(7);

      expect(triggersOf(settle(take(state, move("riven"))).events, "riven")).toBe(0);
    });

    it("not for an enemy unit, and not for a gear", () => {
      const tapAll = spellDoing("tap", { op: "eachUnitHere", effect: exhaust(0), anywhere: true, includeGear: true });
      const state = board([riven, unit("foe"), gear("box"), tapAll], [{ cardId: "riven", exhausted: true }, { cardId: "foe", controller: "p2" }, { cardId: "box" }], { hand: ["tap"] });
      const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "tap" }));
      expect(done.events).toContainEqual({ type: "exhausted", playerId: "p1", cardIds: ["foe", "box"] });
      expect(triggersOf(done.events, "riven")).toBe(0);
    });
  });

  describe("'when you exhaust three or more friendly units at the same time'", () => {
    const seraphine = (extra: Ability[] = []) =>
      unit("sera", {
        might: 3,
        abilities: [
          {
            kind: "triggered",
            trigger: { on: "exhausted", subject: "friendly", cardType: "unit", atLeast: 3, byYou: true },
            oncePerTurn: true,
            optional: true,
            effect: draw(1),
          },
          ...extra,
        ],
      });
    const three = [unit("a"), unit("b"), unit("c")];
    const ready3 = [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }];

    it("a group move of three is three at the same time; one trigger", () => {
      const state = board([seraphine(), ...three], [{ cardId: "sera" }, ...ready3]);
      const done = settle(take(state, move("a", NORTH, ["b", "c"])), yes);
      expect(triggersOf(done.events, "sera")).toBe(1);
      expect(done.events.filter((e) => e.type === "cardDrawn")).toHaveLength(1);
    });

    it("two together is not enough, and neither are three one after another", () => {
      const state = board([seraphine(), ...three], [{ cardId: "sera" }, ...ready3]);
      const two = settle(take(state, move("a", NORTH, ["b"])), yes);
      expect(triggersOf(two.events, "sera")).toBe(0);
      const third = settle(take(two.state, move("c")), yes);
      expect(triggersOf(third.events, "sera")).toBe(0);
    });

    it("one cost that exhausts three units exhausts them at the same time (the Seraphine Legend's cost)", () => {
      // "Exhaust three friendly units: Draw 1."
      const chorus: Ability = activated([chosenCost("exhaust", { type: "unit", controller: "friendly" }, 3)], draw(1));
      const state = board([seraphine([chorus]), ...three], [{ cardId: "sera", exhausted: true }, ...ready3]);
      const done = settle(
        take(state, { type: "activateAbility", playerId: "p1", sourceId: "sera", abilityIndex: 1, costChoices: [["a", "b", "c"]] }),
        yes,
      );
      expect(done.events).toContainEqual({ type: "exhausted", playerId: "p1", cardIds: ["a", "b", "c"] });
      expect(triggersOf(done.events, "sera")).toBe(1);
    });

    it("'exhaust me and two friendly units' is one cost list: three at the same time", () => {
      const chorus: Ability = activated([exhaustSelf, chosenCost("exhaust", { type: "unit", controller: "friendly" }, 2)], draw(1));
      const state = board([seraphine([chorus]), ...three], [{ cardId: "sera" }, ...ready3]);
      const done = settle(
        take(state, { type: "activateAbility", playerId: "p1", sourceId: "sera", abilityIndex: 1, costChoices: [["a", "b"]] }),
        yes,
      );
      expect(done.events).toContainEqual({ type: "exhausted", playerId: "p1", cardIds: ["sera", "a", "b"] });
      expect(triggersOf(done.events, "sera")).toBe(1);
    });

    it("'you exhaust': an opponent exhausting three of your units is not you", () => {
      const tapAll = spellDoing("tap", { op: "eachUnitHere", effect: exhaust(0), anywhere: true, controller: "enemy" });
      const base = onTurn(board([seraphine(), ...three, tapAll], [{ cardId: "sera" }, ...ready3]), "p2");
      const state: GameState = { ...base, players: { ...base.players, p2: { ...seatOf(base, "p2"), hand: ["tap"] } } };
      const done = settle(take(state, { type: "playSpell", playerId: "p2", cardId: "tap" }), yes);
      expect(done.events).toContainEqual({ type: "exhausted", playerId: "p2", cardIds: ["sera", "a", "b", "c"] });
      expect(triggersOf(done.events, "sera")).toBe(0);
    });

    it("once each turn", () => {
      const state = board([seraphine(), ...three, unit("d"), unit("e"), unit("f")], [{ cardId: "sera" }, ...ready3, { cardId: "d" }, { cardId: "e" }, { cardId: "f" }]);
      const first = settle(take(state, move("a", NORTH, ["b", "c"])), yes);
      const second = settle(take(first.state, move("d", NORTH, ["e", "f"])), yes);
      expect(triggersOf(first.events, "sera")).toBe(1);
      expect(triggersOf(second.events, "sera")).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------
// "When you play a card with Energy cost [7] or more", and the play from the trash.
// ---------------------------------------------------------------------------

describe("when you play a card with Energy cost [7] or more", () => {
  const bigPlay = { on: "cardPlayed", subject: "friendly", minEnergy: 7 } as const;
  // "When you play a card with Energy cost [7] or more, ready me."
  const conservator = unit("cons", { might: 5, abilities: [{ kind: "triggered", trigger: bigPlay, effect: { op: "readySelf" } }] });
  const seven = unit("seven", { might: 7, cost: cost({ energy: 7 }) });
  const six = unit("six", { might: 6, cost: cost({ energy: 6 }) });
  const bigSpell = spellDoing("bigSpell", draw(0), [], { cost: cost({ energy: 8 }) });
  const board = (hand: string[], extra: CardInstance[] = [], more: Partial<GameState["players"]["p1"]> = {}) =>
    makeState({
      p1: { hand, runePool: RICH, ...more },
      p2: { runePool: RICH },
      cards: [conservator, seven, six, bigSpell, ...extra],
      permanents: [{ cardId: "cons", exhausted: true }],
      battlefields: [["bf-north", "p1"]],
    });

  it("a unit or a spell printing Energy cost 7 or more triggers it; 6 does not", () => {
    const unitPlay = settle(take(board(["seven"]), { type: "playUnitFromHand", playerId: "p1", cardId: "seven" }));
    expect(triggersOf(unitPlay.events, "cons")).toBe(1);
    expect(unitPlay.state.permanents.cons?.exhausted).toBe(false);

    expect(triggersOf(settle(take(board(["bigSpell"]), { type: "playSpell", playerId: "p1", cardId: "bigSpell" })).events, "cons")).toBe(1);
    expect(triggersOf(settle(take(board(["six"]), { type: "playUnitFromHand", playerId: "p1", cardId: "six" })).events, "cons")).toBe(0);
  });

  it("an opponent's card does not", () => {
    const base = onTurn(board([]), "p2");
    const state: GameState = { ...base, players: { ...base.players, p2: { ...seatOf(base, "p2"), hand: ["seven"] } } };
    expect(triggersOf(settle(take(state, { type: "playUnitFromHand", playerId: "p2", cardId: "seven" })).events, "cons")).toBe(0);
  });

  it("the printed cost is what is read, whatever was paid: a 7-cost card played from face down for nothing counts", () => {
    const hiddenSeven = unit("hiddenSeven", { might: 7, cost: cost({ energy: 7 }), keywords: ["hidden"] });
    const state: GameState = {
      ...board([], [hiddenSeven]),
      turn: { player: "p1", phase: "main", number: 3 },
      facedown: { "bf-north": { cardId: "hiddenSeven", controller: "p1", hiddenOnTurn: 1 } },
    };
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "hiddenSeven", destination: NORTH }));
    expect(triggersOf(done.events, "cons")).toBe(1);
  });

  describe("'you may play this from your trash for [cost]'", () => {
    // "Ready a unit. When you play a card with Energy cost [7] or more, you may
    // play this from your trash for [1][Fury][Fury]. Then banish this."
    const technique: CardInstance = {
      ...unit("tech", { type: "spell", cost: cost({ energy: 2 }) }),
      abilities: [
        { ...activated([], ready(0)), targeting: { filters: [{ type: "unit" }] } },
        { kind: "triggered", fromTrash: true, trigger: bigPlay, effect: playThisFromTrashFor(cost({ energy: 1, power: { fury: 2 } }), { banish: true }) },
      ],
    };
    const fromTrash = (state: GameState, cardId: CardId) =>
      legalActions(state, "p1").filter((a) => (a.type === "playSpell" || a.type === "playUnitFromHand") && a.cardId === cardId);

    it("a spell in the trash may be played for that cost, and is banished after", () => {
      const start = board(["seven"], [technique], { trash: ["tech"], runePool: pool({ energy: 8, power: { fury: 2 } }) });
      expect(fromTrash(start, "tech")).toEqual([]);

      const played = settle(take(start, { type: "playUnitFromHand", playerId: "p1", cardId: "seven" }));
      expect(triggersOf(played.events, "tech")).toBe(1);
      // The unit it readies entered exhausted; the Conservator readied itself.
      const recast = fromTrash(played.state, "tech").find((a) => a.type === "playSpell" && a.targets?.[0] === "seven");
      expect(recast).toBeDefined();
      const cast = take(played.state, recast!);
      expect(cast.events).toContainEqual({
        type: "costPaid",
        playerId: "p1",
        cardId: "tech",
        cost: { energy: 1, power: { fury: 2 }, anyPower: 0 },
      });
      const done = settle(cast);
      expect(done.state.permanents.seven?.exhausted).toBe(false);
      expect(seatOf(done.state, "p1").banished).toEqual(["tech"]);
      expect(seatOf(done.state, "p1").trash).toEqual([]);
      // One play: the permission is spent.
      expect(done.state.modifiers.filter((m) => m.modification.op === "playFromTrash")).toEqual([]);
    });

    it("the permission is for the play it stands for: doing something else lets it go", () => {
      const start = board(["seven", "six"], [technique], { trash: ["tech"] });
      const played = settle(take(start, { type: "playUnitFromHand", playerId: "p1", cardId: "seven" }));
      expect(fromTrash(played.state, "tech").length).toBeGreaterThan(0);
      const other = settle(take(played.state, { type: "playUnitFromHand", playerId: "p1", cardId: "six" }));
      expect(fromTrash(other.state, "tech")).toEqual([]);
    });

    it("it may be played while the card that triggered it is still on the chain", () => {
      const start = board(["bigSpell"], [technique], { trash: ["tech"] });
      // The big spell is played; the trigger above it resolves first.
      let step = take(start, { type: "playSpell", playerId: "p1", cardId: "bigSpell" });
      for (let guard = 0; guard < 10 && step.state.chain.some((item) => item.kind === "trigger"); guard += 1) {
        step = take(step.state, { type: "passPriority", playerId: step.state.priority! });
      }
      expect(step.state.chain.map((item) => item.kind)).toEqual(["spell"]);
      expect(fromTrash(step.state, "tech").length).toBeGreaterThan(0);
    });

    it("a unit: 'you may play me from your trash for [Order]'", () => {
      const restorer = unit("restorer", {
        might: 2,
        cost: cost({ energy: 2 }),
        abilities: [{ kind: "triggered", fromTrash: true, trigger: bigPlay, effect: playThisFromTrashFor(cost({ power: { order: 1 } })) }],
      });
      const start = board(["seven"], [restorer], { trash: ["restorer"], runePool: pool({ energy: 7, power: { order: 1 } }) });
      const played = settle(take(start, { type: "playUnitFromHand", playerId: "p1", cardId: "seven" }));
      const back = take(played.state, { type: "playUnitFromHand", playerId: "p1", cardId: "restorer" });
      expect(back.events).toContainEqual({
        type: "costPaid",
        playerId: "p1",
        cardId: "restorer",
        cost: { energy: 0, power: { order: 1 }, anyPower: 0 },
      });
      expect(back.state.permanents.restorer?.playedFrom).toBe("trash");
      expect(seatOf(back.state, "p1").trash).toEqual([]);
    });

    it("in hand or on the board the card does not watch for it", () => {
      const start = board(["seven", "tech"], [technique]);
      expect(triggersOf(settle(take(start, { type: "playUnitFromHand", playerId: "p1", cardId: "seven" })).events, "tech")).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------
// Played from face down.
// ---------------------------------------------------------------------------

describe("played from face down", () => {
  // "When you play a card from face down, ready me and give me +1 [M] this turn."
  const evelynn = unit("eve", {
    might: 5,
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "cardPlayed", subject: "friendly", fromFacedown: true },
        targetsSource: true,
        effect: { op: "seq", steps: [ready(0), modifyMight(1, "thisTurn")] },
      },
    ],
  });
  // "When you play me, draw 1 if I was played from face down."
  const herd = unit("herd", {
    might: 5,
    keywords: ["hidden"],
    abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: ifThen(playedFrom("facedown"), draw(1)) }],
  });
  // "Draw 1. If it's your turn and you played this from face down, draw 3 instead."
  const wage: CardInstance = {
    ...unit("wage", { type: "spell", keywords: ["hidden"] }),
    abilities: [activated([], ifThen(allOf(onYourTurn, playedFrom("facedown")), draw(3), draw(1)))],
  };
  const board = (hidden: string | undefined, hand: string[]): GameState => ({
    ...makeState({
      p1: { hand, mainDeck: ["d1", "d2", "d3", "d4"], runePool: RICH },
      cards: [evelynn, herd, wage, unit("d1"), unit("d2"), unit("d3"), unit("d4")],
      permanents: [{ cardId: "eve", location: NORTH, exhausted: true }],
      battlefields: [["bf-north", "p1"]],
    }),
    turn: { player: "p1", phase: "main", number: 3 },
    facedown: hidden === undefined ? {} : { "bf-north": { cardId: hidden, controller: "p1", hiddenOnTurn: 1 } },
  });
  const drawn = (events: GameEvent[]) => events.filter((e) => e.type === "cardDrawn").length;

  it("'when you play a card from face down' sees a unit flipped up, and not one played from hand", () => {
    const flipped = settle(take(board("herd", []), { type: "playUnitFromHand", playerId: "p1", cardId: "herd", destination: NORTH }));
    expect(triggersOf(flipped.events, "eve")).toBe(1);
    expect(flipped.state.permanents.eve?.exhausted).toBe(false);
    expect(mightOf(flipped.state, "eve")).toBe(6);

    const fromHand = settle(take(board(undefined, ["herd"]), { type: "playUnitFromHand", playerId: "p1", cardId: "herd", destination: NORTH }));
    expect(triggersOf(fromHand.events, "eve")).toBe(0);
  });

  it("and a spell played from face down", () => {
    const done = settle(take(board("wage", []), { type: "playSpell", playerId: "p1", cardId: "wage" }));
    expect(triggersOf(done.events, "eve")).toBe(1);
  });

  it("'if I was played from face down' on the played unit's own play effect", () => {
    expect(drawn(settle(take(board("herd", []), { type: "playUnitFromHand", playerId: "p1", cardId: "herd", destination: NORTH })).events)).toBe(1);
    expect(drawn(settle(take(board(undefined, ["herd"]), { type: "playUnitFromHand", playerId: "p1", cardId: "herd", destination: NORTH })).events)).toBe(0);
  });

  it("'if it's your turn and you played this from face down' on a spell", () => {
    expect(drawn(settle(take(board("wage", []), { type: "playSpell", playerId: "p1", cardId: "wage" })).events)).toBe(3);
    expect(drawn(settle(take(board(undefined, ["wage"]), { type: "playSpell", playerId: "p1", cardId: "wage" })).events)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// "Banish the top card of your Main Deck. … you may play that card."
// ---------------------------------------------------------------------------

describe("banish the top card of your Main Deck; you may play it", () => {
  const top = unit("top", { might: 3, cost: cost({ energy: 3, power: { fury: 1 } }) });
  const board = (deck: string[] = ["top", "d2", "d3"]) =>
    makeState({
      p1: { mainDeck: deck, runePool: pool({ energy: 10, power: { fury: 2 } }) },
      p2: { mainDeck: ["e1", "e2", "e3"] },
      cards: [top, unit("d2"), unit("d3"), unit("e1"), unit("e2"), unit("e3"), unit("other")],
      permanents: [{ cardId: "other" }],
      battlefields: [["bf-north", "p1"]],
    });
  const banishFor = (state: GameState, effect: Effect, controller: "p1" | "p2" = "p1") =>
    execute(state, effect, { controller, sourceId: "other", targets: [] });
  const canPlay = (state: GameState, cardId: CardId = "top") =>
    legalActions(state, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === cardId);
  const endTurn = (state: GameState, playerId: "p1" | "p2") => settle(take(state, { type: "endTurn", playerId })).state;

  it("the top card is banished, and may be played from there, paying its costs", () => {
    const banished = banishFor(board(), banishTopToPlay());
    expect(banished.events).toEqual([{ type: "banished", playerId: "p1", cardId: "top" }]);
    expect(seatOf(banished.state, "p1").banished).toEqual(["top"]);
    expect(seatOf(banished.state, "p1").mainDeck).toEqual(["d2", "d3"]);

    const played = take(banished.state, { type: "playUnitFromHand", playerId: "p1", cardId: "top" });
    expect(played.events).toContainEqual({
      type: "costPaid",
      playerId: "p1",
      cardId: "top",
      cost: { energy: 3, power: { fury: 1 }, anyPower: 0 },
    });
    expect(played.state.permanents.top?.playedFrom).toBe("banished");
    expect(seatOf(played.state, "p1").banished).toEqual([]);
    // The permission was for that card, and is spent.
    expect(played.state.modifiers.filter((m) => m.modification.op === "playFromBanishment")).toEqual([]);
  });

  it("an ordinary permission: other actions do not end it, your Ending Phase does", () => {
    const banished = banishFor(board(), banishTopToPlay()).state;
    const moved = settle(take(banished, move("other"))).state;
    expect(canPlay(moved)).toBe(true);

    const afterMyTurn = endTurn(moved, "p1");
    expect(afterMyTurn.turn.player).toBe("p2");
    expect(afterMyTurn.modifiers.filter((m) => m.modification.op === "playFromBanishment")).toEqual([]);
    const turned = endTurn(afterMyTurn, "p2");
    expect(turned.turn.player).toBe("p1");
    const backToMe: GameState = {
      ...turned,
      players: { ...turned.players, p1: { ...seatOf(turned, "p1"), runePool: pool({ energy: 10, power: { fury: 2 } }) } },
    };
    expect(canPlay(backToMe)).toBe(false);
    // Not played, it stays banished.
    expect(seatOf(backToMe, "p1").banished).toEqual(["top"]);
  });

  it("'until your next Ending Phase' granted on an opponent's turn lasts through your next turn", () => {
    const theirTurn = onTurn(board(), "p2");
    const banished = banishFor(theirTurn, banishTopToPlay()).state;
    const turned = endTurn(banished, "p2");
    expect(turned.turn.player).toBe("p1");
    // The pool emptied with the turn (R317.2.d); the permission did not.
    const mine: GameState = {
      ...turned,
      players: { ...turned.players, p1: { ...seatOf(turned, "p1"), runePool: pool({ energy: 10, power: { fury: 2 } }) } },
    };
    expect(canPlay(mine)).toBe(true);
    const over = endTurn(mine, "p1");
    expect(over.modifiers.filter((m) => m.modification.op === "playFromBanishment")).toEqual([]);
  });

  it("'You may play it, ignoring its Energy cost': played now, for its Power alone", () => {
    const banished = banishFor(board(), banishTopToPlay("now", { ignoreEnergy: true })).state;
    const played = take(banished, { type: "playUnitFromHand", playerId: "p1", cardId: "top" });
    expect(played.events).toContainEqual({
      type: "costPaid",
      playerId: "p1",
      cardId: "top",
      cost: { energy: 0, power: { fury: 1 }, anyPower: 0 },
    });
  });

  it("'You may play it' is a play made as the ability resolves: doing something else lets it go", () => {
    const banished = banishFor(board(), banishTopToPlay("now", { ignoreEnergy: true })).state;
    const moved = settle(take(banished, move("other"))).state;
    expect(canPlay(moved)).toBe(false);
    expect(seatOf(moved, "p1").banished).toEqual(["top"]);
  });

  it("an empty Main Deck burns out first (R432.1.b)", () => {
    const base = board([]);
    const state: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), trash: ["top"] } } };
    const banished = banishFor(state, banishTopToPlay());
    expect(banished.events.map((e) => e.type)).toContain("burnedOut");
    expect(seatOf(banished.state, "p1").banished).toEqual(["top"]);
    expect(seatOf(banished.state, "p2").points).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// "Its base Might becomes N this turn."
// ---------------------------------------------------------------------------

describe("its base Might becomes N this turn", () => {
  const board = (cards: CardInstance[] = [], extra: Partial<GameState["players"]["p1"]> = {}) =>
    makeState({
      p1: { runePool: RICH, mainDeck: ["d1"], ...extra },
      p2: { mainDeck: ["e1"] },
      cards: [unit("small", { might: 2 }), unit("large", { might: 8 }), unit("d1"), unit("e1"), ...cards],
      permanents: [{ cardId: "small" }, { cardId: "large" }],
      battlefields: [["bf-north", "p1"]],
    });
  const run = (state: GameState, effect: Effect, targets: CardId[], sourceId = "small") =>
    execute(state, effect, { controller: "p1", sourceId, targets }).state;

  it("a fixed number, up or down (Herald of the Emperor's 5, Lulu's 4)", () => {
    expect(mightOf(run(board(), setBaseMight(5), ["small"]), "small")).toBe(5);
    expect(mightOf(run(board(), setBaseMight(4), ["large"]), "large")).toBe(4);
  });

  it("is the base: a buff and a +[M] this turn still apply on top of it", () => {
    const base = board();
    const buffed: GameState = {
      ...base,
      permanents: { ...base.permanents, small: { ...base.permanents.small!, buffed: true } },
      modifiers: [{ id: "up", targetId: "small", modification: { layer: "arithmetic", op: "addMight", amount: 2 }, duration: "thisTurn" }],
    };
    expect(mightOf(buffed, "small")).toBe(5);
    const set = run(buffed, setBaseMight(5), ["small"]);
    expect(characteristicsOf(set, "small").baseMight).toBe(5);
    expect(mightOf(set, "small")).toBe(8);
  });

  it("'this turn': it ends in the Expiration Step", () => {
    const set = run(board(), setBaseMight(5), ["small"]);
    const next = settle(take(set, { type: "endTurn", playerId: "p1" })).state;
    expect(mightOf(next, "small")).toBe(2);
  });

  it("the same thing is a `setMight` modifier given with `addModifier`", () => {
    const effect: Effect = { op: "addModifier", targetIndex: 0, modification: { layer: "trait", op: "setMight", amount: 4 }, duration: "thisTurn" };
    expect(mightOf(run(board(), effect, ["large"]), "large")).toBe(4);
  });

  it("'my base Might become equal to that card's Energy cost' (Piltovan Guidebot)", () => {
    const guidebot = unit("bot", {
      might: 3,
      abilities: [
        {
          kind: "triggered",
          trigger: { on: "cardPlayed", subject: "friendly" },
          optional: true,
          targetsSubject: true,
          effect: setBaseMight({ energyCostOf: 0 }, "thisTurn", "source"),
        },
      ],
    });
    const seven = unit("seven", { might: 1, cost: cost({ energy: 7 }) });
    const one = spellDoing("one", draw(0), [], { cost: cost({ energy: 1 }) });
    const base = board([guidebot, seven, one], { hand: ["seven", "one"] });
    const state: GameState = { ...base, permanents: { ...base.permanents, bot: { cardId: "bot", controller: "p1", exhausted: false, location: BASE, damage: 0 } } };

    const unitPlayed = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "seven" }), yes);
    expect(mightOf(unitPlayed.state, "bot")).toBe(7);
    // A later play this turn sets it again: the newest assignment stands.
    const spellPlayed = settle(take(unitPlayed.state, { type: "playSpell", playerId: "p1", cardId: "one" }), yes);
    expect(mightOf(spellPlayed.state, "bot")).toBe(1);
  });
});
