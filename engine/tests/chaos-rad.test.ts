import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { NO_TARGET } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { everyFacedown, facedownCapacity, facedownCardsAt } from "../src/hidden.js";
import { keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { showOffChoices } from "../src/show-off.js";
import type { CardId, CardInstance, FacedownCard, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { viewOf } from "../src/view.js";
import { removePlayer } from "../src/concede.js";
import { startGame } from "../src/deck.js";
import { matchup } from "../src/decks/index.js";
import * as chaos from "../src/decks/chaos-rad.js";
import { gangplankNaval } from "../src/decks/body-ven.js";
import { evelynn, tideturner } from "../src/decks/vex.js";
import type { Modifier } from "../src/layers.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, unit } from "./fixtures.js";
import { checkInvariants } from "./invariants.js";
import { chooseAction } from "./random-play.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const CHAOS = pool({ energy: 30, power: { chaos: 9 }, universalPower: 9 });
const DECK = ["d1", "d2", "d3", "d4", "d5", "d6"];
const DECK2 = ["e1", "e2", "e3", "e4", "e5", "e6"];
const FILLER = [...DECK, ...DECK2].map((id) => unit(id));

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

type Step = { state: GameState; events: GameEvent[] };

function take(state: GameState, action: Action): Step {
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
function settle(from: Step, prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined): Step {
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
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const either =
  (...picks: ((options: Action[]) => Action | undefined)[]) =>
  (options: Action[]) => {
    for (const pick of picks) {
      const found = pick(options);
      if (found !== undefined) return found;
    }
    return undefined;
  };
const reason = (state: GameState, action: Action): string | undefined => {
  const result = applyAction(state, action);
  return result.ok ? undefined : result.reason;
};

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const turnOf = (state: GameState, player: PlayerId, number = 2): GameState => ({ ...state, turn: { player, phase: "main", number } });
const endTurn = (state: GameState, playerId: PlayerId, prefer?: (options: Action[], state: GameState) => Action | undefined) =>
  settle(take(state, { type: "endTurn", playerId }), prefer);
const triggered = (events: GameEvent[], cardId: CardId) =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === cardId).length;
const named = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const hiddenCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { keywords: ["hidden"], might: 2, ...extra });
const facedownOf = (cardId: CardId, controller: PlayerId = "p1", hiddenOnTurn = 1): FacedownCard => ({ cardId, controller, hiddenOnTurn });

// ---------------------------------------------------------------------------
// Units with keywords only.
// ---------------------------------------------------------------------------

describe("Siren of the Shallows and Disposal Expert", () => {
  it("Siren has [Disarm] 1 and [Ganking]; Disposal Expert has [Disarm 2]", () => {
    const state = makeState({
      cards: [as(chaos.sirenOfTheShallows, "siren"), as(chaos.disposalExpert, "expert")],
      permanents: [{ cardId: "siren" }, { cardId: "expert" }],
    });
    expect(keywordsOf(state, "siren")).toEqual(expect.arrayContaining(["disarm", "ganking"]));
    expect(mightOf(state, "siren")).toBe(1);
    expect(keywordsOf(state, "expert")).toContain("disarm");
    expect(chaos.disposalExpert.disarm).toBe(2);
  });

  it("Disposal Expert's [Disarm 2] gives the enemy unit it attacks -2 [M]", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK, hand: [] },
        p2: { mainDeck: DECK2 },
        cards: [as(chaos.disposalExpert, "expert"), unit("foe", { might: 5 }), ...FILLER],
        permanents: [{ cardId: "expert" }, { cardId: "foe", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      }),
      "p1",
    );
    const moved = take(state, { type: "standardMove", playerId: "p1", cardId: "expert", destination: NORTH });
    // Run to the moment the attack trigger has resolved, before damage.
    let current = moved.state;
    let saw = 99;
    for (let guard = 0; guard < 30 && current.permanents.foe !== undefined; guard += 1) {
      if (current.chain.length === 0 && current.showdown?.combat === true) saw = Math.min(saw, mightOf(current, "foe"));
      const next: Action | undefined =
        current.pending !== null
          ? legalActions(current, current.pending.player).find((a) => a.type === "decide")
          : current.chain.length > 0 && current.priority !== null
            ? { type: "passPriority", playerId: current.priority }
            : current.showdown !== null
              ? { type: "passFocus", playerId: current.showdown.focus }
              : undefined;
      if (next === undefined) break;
      current = take(current, next).state;
    }
    expect(saw).toBe(3);
  });

  it("Disposal Expert enters ready if you control no other units, exhausted otherwise", () => {
    const board = (others: boolean) =>
      makeState({
        p1: { hand: ["expert"], runePool: CHAOS },
        cards: [as(chaos.disposalExpert, "expert"), unit("mate")],
        permanents: others ? [{ cardId: "mate" }] : [],
      });
    const alone = take(board(false), { type: "playUnitFromHand", playerId: "p1", cardId: "expert" });
    expect(alone.state.permanents.expert?.exhausted).toBe(false);
    const withMate = take(board(true), { type: "playUnitFromHand", playerId: "p1", cardId: "expert" });
    expect(withMate.state.permanents.expert?.exhausted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Bombs and gear with [Deploy].
// ---------------------------------------------------------------------------

describe("Explosimian", () => {
  it("when it holds, three Bombs go to a single battlefield of its controller's choosing", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [as(chaos.explosimian, "simian"), ...FILLER],
        permanents: [{ cardId: "simian", location: NORTH }],
        battlefields: [["bf-north", "p1"], "bf-south"],
      }),
      "p2",
    );
    const done = endTurn(state, "p2", naming("bf-south"));
    expect(triggered(done.events, "simian")).toBe(1);
    const bombs = named(done.state, "Bomb");
    expect(bombs).toHaveLength(3);
    expect(bombs.every((b) => b.location.kind === "battlefield" && b.location.id === "bf-south")).toBe(true);
  });
});

describe("Satchel Charge", () => {
  it("moves a friendly unit, then plays a Bomb to a battlefield", () => {
    const state = makeState({
      p1: { hand: ["satchel"], runePool: CHAOS },
      cards: [as(chaos.satchelCharge, "satchel"), unit("runner", { might: 2 })],
      permanents: [{ cardId: "runner" }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "satchel", targets: ["runner", "bf-north"] }), naming("bf-south"));
    expect(done.state.permanents.runner?.location).toEqual(NORTH);
    const bombs = named(done.state, "Bomb");
    expect(bombs).toHaveLength(1);
    expect(bombs[0]!.location).toEqual(SOUTH);
  });
});

describe("The Good Stuff", () => {
  it("played to a battlefield: discard 1, then draw 3", () => {
    const state = makeState({
      p1: { hand: ["stuff", "junk"], mainDeck: DECK, runePool: CHAOS },
      cards: [as(chaos.theGoodStuff, "stuff"), unit("junk"), ...FILLER],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "stuff", destination: NORTH }), naming("junk"));
    expect(done.state.permanents.stuff?.location).toEqual(NORTH);
    expect(seatOf(done.state, "p1").trash).toEqual(["junk"]);
    expect(seatOf(done.state, "p1").hand).toEqual(["d1", "d2", "d3"]);
  });

  it("when you hold here, it returns to its owner's hand", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [as(chaos.theGoodStuff, "stuff"), unit("holder", { might: 3 }), ...FILLER],
        permanents: [
          { cardId: "stuff", location: NORTH },
          { cardId: "holder", location: NORTH },
        ],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const done = endTurn(state, "p2");
    expect(triggered(done.events, "stuff")).toBe(1);
    expect(done.state.permanents.stuff).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toContain("stuff");
  });
});

describe("Ziggs, Explosive", () => {
  it("[1], exhaust: play a Bomb gear token to a battlefield", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 1 }) },
      cards: [as(chaos.ziggsExplosive, "ziggs")],
      permanents: [{ cardId: "ziggs" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ziggs", abilityIndex: 0 }));
    expect(done.state.permanents.ziggs?.exhausted).toBe(true);
    expect(named(done.state, "Bomb").map((b) => b.location)).toEqual([NORTH]);
  });

  it("when he defends, he may kill a friendly gear to get +2 [M] this turn", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [as(chaos.ziggsExplosive, "ziggs"), unit("junk", { type: "gear" }), unit("raider", { might: 1 }), ...FILLER],
        permanents: [
          { cardId: "ziggs", location: NORTH },
          { cardId: "junk" },
          { cardId: "raider", controller: "p2" },
        ],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const done = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH }), either(yes, naming("junk")));
    expect(triggered(done.events, "ziggs")).toBe(1);
    expect(done.state.permanents.junk).toBeUndefined();
    expect(mightOf(done.state, "ziggs")).toBe(6);
  });
});

describe("Mechanical Bandit", () => {
  const board = (mine: number, theirs: number): GameState =>
    turnOf(
      makeState({
        p1: { mainDeck: ["top", "d2", "d3", "d4"] },
        p2: { mainDeck: ["etop", "e2", "e3", "e4"] },
        cards: [
          as(chaos.mechanicalBandit, "bandit"),
          unit("top", { cost: cost({ energy: mine }) }),
          unit("etop", { cost: cost({ energy: theirs }) }),
          unit("d2"),
          unit("d3"),
          unit("d4"),
          unit("e2"),
          unit("e3"),
          unit("e4"),
        ],
        permanents: [{ cardId: "bandit" }],
      }),
      "p2",
    );

  it("at the start of your Beginning Phase, the lowest Energy cost revealed is drawn, the rest recycled", () => {
    const done = endTurn(board(1, 3), "p2");
    expect(triggered(done.events, "bandit")).toBe(1);
    expect(seatOf(done.state, "p1").hand).toContain("top");
    expect(seatOf(done.state, "p2").mainDeck.at(-1)).toBe("etop");
  });

  it("a card that is not the lowest is recycled too; a tie for lowest is still drawn", () => {
    const higher = endTurn(board(5, 2), "p2");
    expect(seatOf(higher.state, "p1").hand).not.toContain("top");
    expect(seatOf(higher.state, "p1").mainDeck.at(-1)).toBe("top");
    expect(seatOf(higher.state, "p2").mainDeck.at(-1)).toBe("etop");
    const tied = endTurn(board(2, 2), "p2");
    expect(seatOf(tied.state, "p1").hand).toContain("top");
  });
});

// ---------------------------------------------------------------------------
// Bushwhack Trap: a second card in a Facedown Zone (R107.3.b.1, 2026-10-09).
// ---------------------------------------------------------------------------

describe("Bushwhack Trap", () => {
  /** p1 holds bf-north with a unit there; `trap` is whose Bushwhack Trap stands there, if any. */
  const board = (trap: PlayerId | undefined, hand: string[] = ["h1", "h2", "h3", "offer"]): GameState =>
    turnOf(
      makeState({
        p1: { hand, mainDeck: DECK, runePool: CHAOS },
        p2: { mainDeck: DECK2 },
        cards: [
          as(chaos.bushwhackTrap, "trap"),
          as(chaos.anOfferYouCantRefuse, "offer"),
          unit("guard", { might: 2 }),
          hiddenCard("h1"),
          hiddenCard("h2"),
          hiddenCard("h3"),
          ...FILLER,
        ],
        permanents: [
          { cardId: "guard", location: NORTH },
          ...(trap === undefined ? [] : [{ cardId: "trap", controller: trap, location: NORTH }]),
        ],
        battlefields: [["bf-north", "p1"]],
      }),
      "p1",
      2,
    );
  const hide = (state: GameState, cardId: CardId): Action => ({ type: "hide", playerId: "p1", cardId, battlefieldId: "bf-north" });
  const twoHidden = () => take(take(board("p1"), hide(board("p1"), "h1")).state, hide(board("p1"), "h2")).state;

  it("can be played to a battlefield ([Deploy])", () => {
    const state = makeState({ p1: { hand: ["trap"], runePool: CHAOS }, cards: [as(chaos.bushwhackTrap, "trap")], battlefields: ["bf-north"] });
    const played = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "trap", destination: NORTH });
    expect(played.state.permanents.trap?.location).toEqual(NORTH);
  });

  it("lets the player who controls this battlefield hide a second card here, and not a third", () => {
    expect(facedownCapacity(board("p1"), "bf-north")).toBe(2);
    const state = twoHidden();
    expect(state.facedown["bf-north"]?.cardId).toBe("h1");
    expect(state.facedownExtra?.["bf-north"]?.map((e) => e.cardId)).toEqual(["h2"]);
    expect(facedownCardsAt(state, "bf-north").map((e) => e.cardId)).toEqual(["h1", "h2"]);
    expect(reason(state, hide(state, "h3"))).toBe("facedownZoneOccupied");
    // legalActions offers the second hide, and not the third.
    const once = take(board("p1"), hide(board("p1"), "h1")).state;
    expect(legalActions(once, "p1")).toContainEqual(hide(once, "h2"));
    expect(legalActions(state, "p1").some((a) => a.type === "hide" && a.battlefieldId === "bf-north")).toBe(false);
  });

  it("without one, or with an opponent's, the zone still holds one card", () => {
    const plain = take(board(undefined), hide(board(undefined), "h1")).state;
    expect(reason(plain, hide(plain, "h2"))).toBe("facedownZoneOccupied");
    const theirs = take(board("p2"), hide(board("p2"), "h1")).state;
    expect(facedownCapacity(theirs, "bf-north")).toBe(1);
    expect(reason(theirs, hide(theirs, "h2"))).toBe("facedownZoneOccupied");
  });

  it("each card can be played from face down on a later turn; playing one leaves the other", () => {
    const later = turnOf(twoHidden(), "p1", 4);
    const plays = legalActions(later, "p1").filter((a) => a.type === "playUnitFromHand").map((a) => (a as { cardId: string }).cardId);
    expect(plays).toEqual(expect.arrayContaining(["h1", "h2"]));

    const second = settle(take(later, { type: "playUnitFromHand", playerId: "p1", cardId: "h2", destination: NORTH })).state;
    expect(second.permanents.h2?.location).toEqual(NORTH);
    expect(facedownCardsAt(second, "bf-north").map((e) => e.cardId)).toEqual(["h1"]);
    expect(second.facedownExtra).toBeUndefined();

    // The first goes, and the second moves up into its place.
    const first = settle(take(later, { type: "playUnitFromHand", playerId: "p1", cardId: "h1", destination: NORTH })).state;
    expect(first.facedown["bf-north"]?.cardId).toBe("h2");
    expect(first.facedownExtra).toBeUndefined();
  });

  it("the opponent sees that two cards are there, and neither of them", () => {
    const view = viewOf(twoHidden(), "p2");
    const ids = facedownCardsAt(view, "bf-north").map((e) => e.cardId);
    expect(ids).toHaveLength(2);
    expect(ids.every((id) => id.startsWith("hidden:"))).toBe(true);
    expect(new Set(ids).size).toBe(2);
    expect(view.cards.h1).toBeUndefined();
    expect(view.cards.h2).toBeUndefined();
    // Their controller sees both.
    expect(facedownCardsAt(viewOf(twoHidden(), "p1"), "bf-north").map((e) => e.cardId)).toEqual(["h1", "h2"]);
  });

  it("losing the battlefield trashes both cards (R323.7)", () => {
    const state = twoHidden();
    const gone = { ...state, permanents: Object.fromEntries(Object.entries(state.permanents).filter(([id]) => id !== "guard")) };
    const done = settle(take(gone, { type: "endTurn", playerId: "p1" })).state;
    expect(everyFacedown(done)).toEqual([]);
    expect(seatOf(done, "p1").trash).toEqual(expect.arrayContaining(["h1", "h2"]));
  });

  it("when the trap leaves, its controller chooses which card goes to the trash (R107.3.b.2)", () => {
    const state = twoHidden();
    const played = take(state, { type: "playSpell", playerId: "p1", cardId: "offer", targets: ["trap"] });
    let asked: GameState["pending"] = null;
    const done = settle(played, (options, current) => {
      if (current.pending?.prompt.kind === "chooseFromRevealed" && current.pending.prompt.legal.includes("h1")) asked = current.pending;
      return naming("h1")(options);
    });
    expect(asked).not.toBeNull();
    expect(asked!.player).toBe("p1");
    expect(done.state.permanents.trap).toBeUndefined();
    expect(seatOf(done.state, "p1").trash).toContain("h1");
    expect(facedownCardsAt(done.state, "bf-north").map((e) => e.cardId)).toEqual(["h2"]);
    expect(done.events).toContainEqual({ type: "cardRevealed", playerId: "p1", cardId: "h1" });
    // The opponent is told a choice is being made, never among what.
    const view = viewOf({ ...state, pending: asked }, "p2");
    expect(view.pending?.prompt.kind === "chooseFromRevealed" && view.pending.prompt.legal.includes("h1")).toBe(false);
  });

  it("a player who leaves the game takes both cards with them (R652.1)", () => {
    const three: GameState = { ...twoHidden(), turnOrder: ["p1", "p2", "p3"], players: { ...twoHidden().players, p3: { ...seatOf(twoHidden(), "p2"), id: "p3" } } };
    const removed = removePlayer(three, "p1").state;
    expect(everyFacedown(removed)).toEqual([]);
  });

  it("a card played from beside the first is played from face down (The Waters' Wage, R811.1.b)", () => {
    const base = board("p1", []);
    const state: GameState = {
      ...turnOf(base, "p1", 4),
      cards: { ...base.cards, wage: as(chaos.theWatersWage, "wage") },
      facedown: { "bf-north": facedownOf("h1") },
      facedownExtra: { "bf-north": [facedownOf("wage")] },
    };
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "wage" })).state;
    // "If it's your turn and you played this from face down": three ready Golds.
    expect(named(done, "Gold")).toHaveLength(3);
    expect(named(done, "Gold").every((gold) => !gold.exhausted)).toBe(true);
    expect(facedownCardsAt(done, "bf-north").map((e) => e.cardId)).toEqual(["h1"]);
  });

  it("a grant to the next unit played reaches the second card as well (Firelights' Hideout, layers.ts)", () => {
    const grant: Modifier = {
      id: "hideout",
      targetId: "p1",
      modification: { layer: "ability", op: "nextUnitKeyword", keyword: "accelerate" },
      duration: "thisTurn",
    };
    const state: GameState = { ...twoHidden(), modifiers: [grant] };
    expect(keywordsOf(state, "h1")).toContain("accelerate");
    expect(keywordsOf(state, "h2")).toContain("accelerate");
  });
});

// ---------------------------------------------------------------------------
// R323.7's sweep (hidden.ts), on cards from before Radiance: one player losing
// facedown cards at two battlefields in the same cleanup used to keep only the
// last in their trash (each card was trashed into the seat as the sweep began).
// ---------------------------------------------------------------------------

describe("losing two facedown cards in one cleanup", () => {
  it("both go to their owner's trash (Evelynn, Entrancing and Tideturner)", () => {
    const start = turnOf(
      makeState({
        p1: { hand: [evelynn.id, tideturner.id], mainDeck: DECK, runePool: CHAOS },
        p2: { mainDeck: DECK2 },
        cards: [evelynn, tideturner, unit("gn"), unit("gs"), ...FILLER],
        permanents: [
          { cardId: "gn", location: NORTH },
          { cardId: "gs", location: SOUTH },
        ],
        battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
      }),
      "p1",
    );
    const north = take(start, { type: "hide", playerId: "p1", cardId: evelynn.id, battlefieldId: "bf-north" }).state;
    const hidden = take(north, { type: "hide", playerId: "p1", cardId: tideturner.id, battlefieldId: "bf-south" }).state;
    expect(everyFacedown(hidden).map((entry) => entry.cardId)).toEqual([evelynn.id, tideturner.id]);
    // The units holding both battlefields are gone at once: the next cleanup
    // takes both battlefields, and both facedown cards with them.
    const { gn: _north, gs: _south, ...rest } = hidden.permanents;
    const done = settle(take({ ...hidden, permanents: rest }, { type: "endTurn", playerId: "p1" })).state;
    expect(everyFacedown(done)).toEqual([]);
    expect(seatOf(done, "p1").trash).toEqual(expect.arrayContaining([evelynn.id, tideturner.id]));
  });
});

// ---------------------------------------------------------------------------
// [Hidden].
// ---------------------------------------------------------------------------

describe("Momentary Companion", () => {
  const board = (turnPlayer: PlayerId): GameState => ({
    ...makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(chaos.momentaryCompanion, "mc"), unit("foe", { might: 1 }), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2", location: SOUTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    }),
    turn: { player: turnPlayer, phase: "main", number: 3 },
    facedown: { "bf-north": facedownOf("mc") },
    // R811.6 — a hidden card is played at [Reaction] timing: during their showdown.
    ...(turnPlayer === "p2" ? { showdown: { battlefieldId: "bf-south", attacker: "p2", focus: "p1", consecutivePasses: 0 } } : {}),
  });

  it("played on an opponent's turn, it gains [Temporary]", () => {
    const done = settle(take(board("p2"), { type: "playUnitFromHand", playerId: "p1", cardId: "mc", destination: NORTH }));
    expect(triggered(done.events, "mc")).toBe(1);
    expect(keywordsOf(done.state, "mc")).toContain("temporary");
  });

  it("played on your own turn, it does not", () => {
    const done = settle(take(board("p1"), { type: "playUnitFromHand", playerId: "p1", cardId: "mc", destination: NORTH }));
    expect(triggered(done.events, "mc")).toBe(0);
    expect(keywordsOf(done.state, "mc")).not.toContain("temporary");
  });
});

describe("The Waters' Wage", () => {
  const golds = (state: GameState) => named(state, "Gold");
  const board = (from: "hand" | "facedown", turnPlayer: PlayerId = "p1"): GameState => ({
    ...makeState({
      p1: { hand: from === "hand" ? ["wage"] : [], runePool: CHAOS },
      cards: [as(chaos.theWatersWage, "wage")],
      battlefields: [["bf-north", "p1"]],
    }),
    turn: { player: turnPlayer, phase: "main", number: 3 },
    facedown: from === "facedown" ? { "bf-north": facedownOf("wage") } : {},
    ...(turnPlayer === "p2" ? { showdown: { battlefieldId: "bf-north", attacker: "p2", focus: "p1", consecutivePasses: 0 } } : {}),
  });
  const cast = (state: GameState) => settle(take(state, { type: "playSpell", playerId: "p1", cardId: "wage" })).state;

  it("from hand: one Gold, exhausted", () => {
    const done = cast(board("hand"));
    expect(golds(done)).toHaveLength(1);
    expect(golds(done)[0]!.exhausted).toBe(true);
  });

  it("from face down on your turn: three ready Golds instead", () => {
    const done = cast(board("facedown"));
    expect(golds(done)).toHaveLength(3);
    expect(golds(done).every((g) => !g.exhausted)).toBe(true);
  });

  it("from face down on an opponent's turn: one exhausted Gold", () => {
    const done = cast(board("facedown", "p2"));
    expect(golds(done)).toHaveLength(1);
    expect(golds(done)[0]!.exhausted).toBe(true);
  });
});

describe("Demon Shade", () => {
  const board = (south: "open" | "occupied" | "held"): GameState =>
    makeState({
      p1: { hand: ["shade"], runePool: CHAOS },
      p2: {},
      cards: [as(chaos.demonShade, "shade"), unit("mine", { might: 2 }), unit("anchor"), unit("theirs", { might: 1 })],
      permanents: [
        { cardId: "mine" },
        // Holding bf-north takes a unit there (R190.4.c), or it opens up.
        { cardId: "anchor", location: NORTH },
        // R170.11.a — a unit standing there occupies it, even uncontrolled.
        ...(south !== "open" ? [{ cardId: "theirs", controller: "p2" as const, location: SOUTH }] : []),
      ],
      battlefields: [["bf-north", "p1"], south === "held" ? ["bf-south", "p2"] : "bf-south"],
    });

  it("moves a friendly unit to an open battlefield", () => {
    const done = settle(take(board("open"), { type: "playSpell", playerId: "p1", cardId: "shade", modes: [0], targets: ["mine", "bf-south"] }));
    expect(done.state.permanents.mine?.location).toEqual(SOUTH);
  });

  it("an occupied or controlled battlefield is not open (R170.11.c)", () => {
    for (const south of ["occupied", "held"] as const) {
      expect(reason(board(south), { type: "playSpell", playerId: "p1", cardId: "shade", modes: [0], targets: ["mine", "bf-south"] })).toBeDefined();
      expect(legalActions(board(south), "p1").some((a) => a.type === "playSpell" && a.modes?.[0] === 0)).toBe(false);
    }
  });

  it("gives it [Ganking] this turn only if there are no open battlefields", () => {
    const none = settle(take(board("held"), { type: "playSpell", playerId: "p1", cardId: "shade", modes: [1], targets: ["mine"] }));
    expect(keywordsOf(none.state, "mine")).toContain("ganking");
    const some = settle(take(board("open"), { type: "playSpell", playerId: "p1", cardId: "shade", modes: [1], targets: ["mine"] }));
    expect(keywordsOf(some.state, "mine")).not.toContain("ganking");
  });
});

describe("Gutter Guardian", () => {
  const board = (): GameState => ({
    ...makeState({
      p1: { hand: ["gg", "other"], runePool: pool({ energy: 10 }) },
      cards: [as(chaos.gutterGuardian, "gg"), hiddenCard("other"), hiddenCard("down")],
      battlefields: [["bf-north", "p1"]],
    }),
    facedown: { "bf-north": facedownOf("down") },
  });
  const universal = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0);

  it("showing off a card with [Hidden] from hand adds [A]", () => {
    const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "gg", showOff: "other" }));
    expect(triggered(done.events, "gg")).toBe(1);
    expect(universal(done.state)).toBe(1);
  });

  it("without showing off, nothing is added", () => {
    const done = settle(take(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "gg" }));
    expect(triggered(done.events, "gg")).toBe(0);
    expect(universal(done.state)).toBe(0);
  });

  it("ruling: a facedown card can't be shown off (R811.5.a)", () => {
    expect(showOffChoices(board(), "p1", "gg")).toEqual(["other"]);
    expect(reason(board(), { type: "playUnitFromHand", playerId: "p1", cardId: "gg", showOff: "down" })).toBeDefined();
    expect(legalActions(board(), "p1").some((a) => a.type === "playUnitFromHand" && a.showOff === "down")).toBe(false);
  });
});

describe("Bedeviling Stranger", () => {
  const board = (units: number): GameState =>
    makeState({
      p1: { hand: ["bs"], runePool: CHAOS },
      cards: [as(chaos.bedevilingStranger, "bs"), unit("foe", { might: 3 }), unit("f2"), unit("f3"), unit("m1")],
      permanents: [
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "f2", controller: "p2", location: NORTH },
        ...(units >= 4 ? [{ cardId: "f3", controller: "p2" as const, location: NORTH }] : []),
        { cardId: "m1", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });

  it("with 4 or more units at the chosen battlefield, returns the chosen enemy unit there", () => {
    // Played to the battlefield, it is the fourth unit there itself... and the fifth.
    const done = settle(take(board(4), { type: "playUnitFromHand", playerId: "p1", cardId: "bs", destination: NORTH }), either(naming("bf-north"), naming("foe")));
    expect(triggered(done.events, "bs")).toBe(1);
    expect(done.state.permanents.foe).toBeUndefined();
    expect(seatOf(done.state, "p2").hand).toContain("foe");
  });

  it("with fewer, nothing returns", () => {
    const done = settle(take(board(3), { type: "playUnitFromHand", playerId: "p1", cardId: "bs" }), either(naming("bf-north"), naming("foe")));
    expect(triggered(done.events, "bs")).toBe(1);
    expect(done.state.permanents.foe).toBeDefined();
  });

  it("returning is optional: declining the unit returns nothing", () => {
    const done = settle(take(board(4), { type: "playUnitFromHand", playerId: "p1", cardId: "bs", destination: NORTH }), either(naming("bf-north"), naming(NO_TARGET)));
    expect(done.state.permanents.foe).toBeDefined();
  });
});

describe("Evelynn, In Control", () => {
  const board = (hiddenAt: string | undefined): GameState =>
    turnOf(
      {
        ...makeState({
          p1: { mainDeck: DECK },
          p2: { mainDeck: DECK2 },
          cards: [as(chaos.evelynnInControl, "eve"), unit("mate"), unit("fd", { keywords: ["hidden"] }), ...FILLER],
          permanents: [
            { cardId: "eve", location: NORTH },
            { cardId: "mate", location: SOUTH },
          ],
          battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
        }),
        facedown: hiddenAt === undefined ? {} : { [hiddenAt]: facedownOf("fd") },
      },
      "p2",
    );

  it("when she holds with a facedown card of yours here, you score 1 point", () => {
    const done = endTurn(board("bf-north"), "p2");
    expect(triggered(done.events, "eve")).toBe(1);
    // Two holds and her point.
    expect(seatOf(done.state, "p1").points).toBe(3);
  });

  it("a facedown card at another battlefield, or none, scores nothing", () => {
    expect(triggered(endTurn(board("bf-south"), "p2").events, "eve")).toBe(0);
    expect(triggered(endTurn(board(undefined), "p2").events, "eve")).toBe(0);
  });

  it("has [Disarm]", () => {
    expect(keywordsOf(board(undefined), "eve")).toContain("disarm");
  });
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Siren's Song", () => {
  const board = (): GameState => ({
    ...makeState({
      p1: { hand: ["song"], runePool: CHAOS },
      cards: [as(chaos.sirensSong, "song"), unit("mover", { might: 2 }), unit("still", { might: 2 })],
      permanents: [
        { cardId: "mover", controller: "p2", location: NORTH },
        { cardId: "still", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    }),
    permanents: {
      mover: { cardId: "mover", controller: "p2", exhausted: true, location: NORTH, damage: 0, movesThisTurn: 1 },
      still: { cardId: "still", controller: "p2", exhausted: false, location: NORTH, damage: 0 },
    },
  });

  it("moves an enemy unit that moved this turn, and only such a unit", () => {
    const offered = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "song");
    expect(offered.some((a) => a.type === "playSpell" && a.targets?.[0] === "mover")).toBe(true);
    expect(offered.some((a) => a.type === "playSpell" && a.targets?.[0] === "still")).toBe(false);
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "song", targets: ["mover", "p2"] }));
    expect(done.state.permanents.mover?.location).toEqual({ kind: "base", player: "p2" });
  });
});

describe("An Offer You Can't Refuse", () => {
  it("kills a gear, and its controller plays a Gold gear token exhausted", () => {
    const state = makeState({
      p1: { hand: ["offer"], runePool: CHAOS },
      cards: [as(chaos.anOfferYouCantRefuse, "offer"), unit("relic", { type: "gear" })],
      permanents: [{ cardId: "relic", controller: "p2" }],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "offer", targets: ["relic"] })).state;
    expect(done.permanents.relic).toBeUndefined();
    const golds = named(done, "Gold");
    expect(golds).toHaveLength(1);
    expect(golds[0]!.controller).toBe("p2");
    expect(golds[0]!.exhausted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Other units.
// ---------------------------------------------------------------------------

describe("Suave Negotiator", () => {
  it("you and the chosen opponent each draw 1", () => {
    const state = makeState({
      p1: { hand: ["suave"], mainDeck: DECK, runePool: CHAOS },
      p2: { mainDeck: DECK2 },
      cards: [as(chaos.suaveNegotiator, "suave"), ...FILLER],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "suave" }), naming("p2")).state;
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(seatOf(done, "p2").hand).toEqual(["e1"]);
  });
});

describe("Pitiless Stalker", () => {
  it("exhaust: [Stun] an enemy unit", () => {
    const state = makeState({
      cards: [as(chaos.pitilessStalker, "stalker"), unit("foe")],
      permanents: [{ cardId: "stalker" }, { cardId: "foe", controller: "p2" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "stalker", abilityIndex: 0, targets: ["foe"] })).state;
    expect(done.permanents.foe?.stunned).toBe(true);
    expect(done.permanents.stalker?.exhausted).toBe(true);
  });
});

describe("Reckless Innovator", () => {
  const board = (power: number): GameState =>
    makeState({
      p1: { mainDeck: DECK, runePool: pool({ power: { chaos: power } }) },
      cards: [as(chaos.recklessInnovator, "ri"), ...FILLER],
      permanents: [{ cardId: "ri" }],
      battlefields: [["bf-north", "p1"]],
    });
  const move = (state: GameState) => take(state, { type: "standardMove", playerId: "p1", cardId: "ri", destination: NORTH });
  const modeAnswer = (mode: string) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === mode);

  it("becoming exhausted, it plays a Gold gear token exhausted", () => {
    const done = settle(move(board(0)), modeAnswer("0"));
    expect(triggered(done.events, "ri")).toBe(1);
    expect(named(done.state, "Gold")).toHaveLength(1);
    expect(named(done.state, "Gold")[0]!.exhausted).toBe(true);
  });

  it("or pays [Chaos] to draw 1", () => {
    const done = settle(move(board(1)), modeAnswer("1"));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(named(done.state, "Gold")).toHaveLength(0);
  });

  it("has [Accelerate]", () => {
    expect(keywordsOf(board(0), "ri")).toContain("accelerate");
  });
});

describe("Lulu, Whimsical", () => {
  it("when she moves, another unit's base Might may become 4 this turn", () => {
    const state = makeState({
      cards: [as(chaos.luluWhimsical, "lulu"), unit("pal", { might: 1 })],
      permanents: [{ cardId: "lulu" }, { cardId: "pal" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "lulu", destination: NORTH }), either(yes, naming("pal")));
    expect(triggered(done.events, "lulu")).toBe(1);
    expect(mightOf(done.state, "pal")).toBe(4);
    expect(mightOf(done.state, "lulu")).toBe(3);
  });
});

describe("Angler Wyrm", () => {
  it("exhaust: the chosen opponent must move a unit they control to its battlefield", () => {
    const state = makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [as(chaos.anglerWyrm, "wyrm"), unit("bait", { might: 1 }), unit("other", { might: 1 }), ...FILLER],
      permanents: [
        { cardId: "wyrm", location: NORTH },
        { cardId: "bait", controller: "p2" },
        { cardId: "other", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    const activated = take(state, { type: "activateAbility", playerId: "p1", sourceId: "wyrm", abilityIndex: 0, targets: ["p2"] });
    let chooser: PlayerId | undefined;
    const done = settle(activated, (options, current) => {
      if (current.pending?.prompt.kind === "chooseFromRevealed") chooser = current.pending.player;
      return naming("bait")(options);
    });
    expect(chooser).toBe("p2");
    expect(done.events).toContainEqual(expect.objectContaining({ type: "unitMoved", cardId: "bait", to: NORTH }));
  });

  it("in a base it has no battlefield, and nothing moves", () => {
    const state = makeState({
      cards: [as(chaos.anglerWyrm, "wyrm"), unit("bait")],
      permanents: [{ cardId: "wyrm" }, { cardId: "bait", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "wyrm", abilityIndex: 0, targets: ["p2"] }));
    expect(done.events.some((e) => e.type === "unitMoved")).toBe(false);
  });
});

describe("Riven, Deserter", () => {
  const board = (): GameState =>
    makeState({
      cards: [as(chaos.rivenDeserter, "riven"), unit("a"), unit("b")],
      permanents: [{ cardId: "riven" }, { cardId: "a" }, { cardId: "b", exhausted: true }],
      battlefields: [["bf-north", "p1"]],
    });

  it("when another friendly unit becomes exhausted, she gets +1 [M] this turn", () => {
    const done = settle(take(board(), { type: "standardMove", playerId: "p1", cardId: "a", destination: NORTH }));
    expect(triggered(done.events, "riven")).toBe(1);
    expect(mightOf(done.state, "riven")).toBe(6);
  });

  it("exhaust a friendly unit: ready a unit, once each turn", () => {
    const done = settle(take(board(), { type: "activateAbility", playerId: "p1", sourceId: "riven", abilityIndex: 1, targets: ["b"], costChoices: [["a"]] }));
    expect(done.state.permanents.a?.exhausted).toBe(true);
    expect(done.state.permanents.b?.exhausted).toBe(false);
    // Exhausting "a" for the cost is another friendly unit becoming exhausted.
    expect(mightOf(done.state, "riven")).toBe(6);
    expect(reason(done.state, { type: "activateAbility", playerId: "p1", sourceId: "riven", abilityIndex: 1, targets: ["a"], costChoices: [["b"]] })).toBeDefined();
  });
});

describe("Transpositionist", () => {
  const board = (extra: CardInstance[], permanents: { cardId: string }[], hand: string[]): GameState =>
    makeState({
      p1: { hand, runePool: pool({ power: { chaos: 1 } }) },
      cards: [as(chaos.transpositionist, "tp"), ...extra],
      permanents: [{ cardId: "tp" }, ...permanents],
    });

  it("returns a friendly unit, then may play a unit with less Might than it had, ignoring its cost", () => {
    const state = board(
      [unit("big", { might: 5 }), unit("small", { might: 3, cost: cost({ energy: 9 }) }), unit("same", { might: 5 })],
      [{ cardId: "big" }],
      ["small", "same"],
    );
    let offered: CardId[] = [];
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "tp", abilityIndex: 0, targets: ["big"] }), (options, current) => {
      if (current.pending?.prompt.kind === "chooseFromRevealed") offered = [...current.pending.prompt.legal];
      return naming("small")(options);
    });
    expect(offered).toEqual(["small", NO_TARGET]);
    expect(seatOf(done.state, "p1").hand).toEqual(expect.arrayContaining(["big", "same"]));
    expect(done.state.permanents.small?.location).toEqual({ kind: "base", player: "p1" });
  });

  it("the play is optional", () => {
    const state = board([unit("big", { might: 5 }), unit("small", { might: 3 })], [{ cardId: "big" }], ["small"]);
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "tp", abilityIndex: 0, targets: ["big"] }), naming(NO_TARGET));
    expect(done.state.permanents.small).toBeUndefined();
    expect(seatOf(done.state, "p1").hand).toEqual(expect.arrayContaining(["big", "small"]));
  });

  it("ruling: a replaced return reads the unit's current Might (empowered Gangplank, Naval, then Angler Wyrm)", () => {
    const base = board([gangplankNaval, as(chaos.anglerWyrm, "wyrm")], [{ cardId: gangplankNaval.id }], ["wyrm"]);
    const state: GameState = {
      ...base,
      permanents: { ...base.permanents, [gangplankNaval.id]: { ...base.permanents[gangplankNaval.id]!, empowered: true } },
    };
    expect(mightOf(state, gangplankNaval.id)).toBe(6);
    const done = settle(
      take(state, { type: "activateAbility", playerId: "p1", sourceId: "tp", abilityIndex: 0, targets: [gangplankNaval.id] }),
      naming("wyrm"),
    );
    // The return became +3 [M]: he stays, at 9, and an 8-Might Wyrm may be played.
    expect(mightOf(done.state, gangplankNaval.id)).toBe(9);
    expect(done.state.permanents.wyrm).toBeDefined();
  });

  it("may play the Chosen Champion from its zone (R420.1.a)", () => {
    const base = board([unit("big", { might: 5 }), unit("champ", { might: 2 })], [{ cardId: "big" }], []);
    const state: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), champion: "champ" } } };
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "tp", abilityIndex: 0, targets: ["big"] }), naming("champ"));
    expect(done.state.permanents.champ).toBeDefined();
    expect(seatOf(done.state, "p1").champion).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Random games with these cards in real decks, held to the board invariants.
// ---------------------------------------------------------------------------

describe("random games with the chaos-rad cards", () => {
  const cards: CardInstance[] = Object.values(chaos).filter(
    (value): value is CardInstance => typeof value === "object" && value !== null && "abilities" in value,
  );

  function lcg(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  }
  const whoActs = (state: GameState) => {
    if (state.pending !== null) return state.pending.player;
    if (state.chain.length > 0 && state.priority !== null) return state.priority;
    if (state.showdown !== null) return state.showdown.focus;
    return state.turn.player;
  };

  function seeded(seed: number): GameState {
    const started = startGame(matchup({ seed }));
    if (!started.ok) throw new Error(`setup failed: ${JSON.stringify(started.errors)}`);
    let state = started.state;
    const rand = lcg(seed * 7919 + 1);
    for (const seat of ["p1", "p2"] as const) {
      // Bushwhack Trap and the [Hidden] cards twice over, the rest once.
      const added = cards.flatMap((card) =>
        [1, ...(card.keywords.includes("hidden") || card.id === "bushwhack-trap" ? [2] : [])].map((n) => ({ ...card, id: `${seat}-chaosrad-${card.id}-${n}` })),
      );
      const player = seatOf(state, seat);
      const deck = [...added.map((card) => card.id), ...player.mainDeck.slice(added.length)];
      for (let i = deck.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rand() * (i + 1));
        [deck[i], deck[j]] = [deck[j]!, deck[i]!];
      }
      state = {
        ...state,
        cards: { ...state.cards, ...Object.fromEntries(added.map((card) => [card.id, card])) },
        players: { ...state.players, [seat]: { ...player, mainDeck: deck } },
      };
    }
    return state;
  }

  it("plays them out with no illegal offer, stuck board, overfull Facedown Zone or broken invariant", () => {
    const seen = { second: 0, played: 0 };
    for (let seed = 1; seed <= 8; seed += 1) {
      let state = seeded(seed);
      const rand = lcg(seed);
      for (let steps = 0; state.winner === null && steps < 2000; steps += 1) {
        const actor = whoActs(state);
        let options = legalActions(state, actor);
        if (options.length === 0) options = legalActions(state, actor === "p1" ? "p2" : "p1");
        const action = chooseAction(state, options, rand);
        if (action === undefined) throw new Error(`seed ${seed}: nobody can act at step ${steps}`);
        const before = state;
        const result = applyAction(state, action);
        if (!result.ok) throw new Error(`seed ${seed}: legalActions offered ${JSON.stringify(action)}: ${result.reason}`);
        state = result.state;
        checkInvariants(state, action, before);
        for (const event of result.events) {
          if ((event.type === "unitPlayed" || event.type === "spellResolved") && event.cardId.includes("-chaosrad-")) seen.played += 1;
        }
        // R107.3.b — once the queue is quiet, no zone holds more than it may,
        // and a second card only ever sits beside a first.
        if (state.tasks.length === 0 && state.pending === null) {
          for (const battlefieldId of state.battlefieldOrder) {
            const there = facedownCardsAt(state, battlefieldId);
            if (there.length > facedownCapacity(state, battlefieldId)) throw new Error(`seed ${seed}: ${battlefieldId} holds ${there.length}`);
            if (there.length > 1) seen.second += 1;
          }
          for (const battlefieldId of Object.keys(state.facedownExtra ?? {})) {
            if (state.facedown[battlefieldId] === undefined) throw new Error(`seed ${seed}: a second card at ${battlefieldId} with no first`);
          }
        }
      }
    }
    expect(seen.played).toBeGreaterThan(0);
  }, 300_000);
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["chaos-rad"] ?? [])].sort());
  });
});
