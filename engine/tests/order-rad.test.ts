import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, createToken, kill, seq } from "../src/builders.js";
import { killUnits } from "../src/combat.js";
import { totalCostOf } from "../src/costing.js";
import { harvestTriggers } from "../src/triggers.js";
import type { TargetFilter } from "../src/decisions.js";
import { NO_TARGET } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, controllerOf, keywordsOf, mightOf, tagsOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PermanentState } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as order from "../src/decks/order-rad.js";
import * as calm from "../src/decks/calm-sfd.js";
import * as leblanc from "../src/decks/leblanc.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, unit } from "./fixtures.js";

/**
 * order-rad: the Order cards of Radiance (RAD). Every triggered and activated
 * ability is fired here and recorded in `tests/ledger/order-rad.ts`; each
 * engine mechanic this group added has its own test first.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { order: 9 }, universalPower: 9 });
const DECK = ["d1", "d2", "d3", "d4"];
const FILLER = DECK.map((id) => unit(id));

// ---------------------------------------------------------------------------
// The ledger: what this file fires, checked against `collection-abilities.ts`.
// A trigger counts once it resolves, as the ability that was on the chain.
// ---------------------------------------------------------------------------

const EXERCISED = new Set<string>();
const UNDER_TEST = new Map<string, CardInstance>();

function record(before: GameState, events: GameEvent[]): void {
  for (const event of events) {
    const card = UNDER_TEST.get("cardId" in event ? event.cardId : "");
    if (card === undefined) continue;
    if (event.type === "spellResolved") {
      card.abilities.forEach((ability, index) => {
        if (ability.kind === "activated") EXERCISED.add(`${card.name}#${index}`);
      });
    }
    if (event.type === "triggerResolved") {
      // Which of the card's abilities it was: the item that was on the chain.
      const item = [...before.chain].reverse().find((each) => each.kind === "trigger" && each.sourceId === event.cardId);
      if (item?.kind !== "trigger") continue;
      const index = card.abilities.findIndex((ability) => JSON.stringify(ability) === JSON.stringify(item.ability));
      if (index >= 0) EXERCISED.add(`${card.name}#${index}`);
    }
  }
}

type Step = { state: GameState; events: GameEvent[] };

function take(state: GameState, action: Action): Step {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  record(state, result.events);
  if (action.type === "activateAbility") {
    const card = UNDER_TEST.get(action.sourceId);
    if (card?.abilities[action.abilityIndex]?.kind === "activated") EXERCISED.add(`${card.name}#${action.abilityIndex}`);
  }
  return { state: result.state, events: result.events };
}

type Prefer = (options: Action[], state: GameState) => Action | undefined;

/** Plays out answers, priority and focus, `prefer` picking an answer where wanted. */
function settle(from: Step, prefer: Prefer = () => undefined): Step {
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
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
/** The first of these answers that is on offer, tried in order. */
const any = (...picks: ((options: Action[]) => Action | undefined)[]) => (options: Action[]) =>
  picks.reduce<Action | undefined>((found, pick) => found ?? pick(options), undefined);
/** One answer per decision asked, in order; the default once they run out. */
const inTurn = (...picks: ((options: Action[]) => Action | undefined)[]) => {
  let at = 0;
  return (options: Action[]) => (at < picks.length ? picks[at++]!(options) : undefined);
};

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

const patch = (state: GameState, id: string, extra: Partial<PermanentState>): GameState => ({
  ...state,
  permanents: { ...state.permanents, [id]: { ...state.permanents[id]!, ...extra } },
});
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const playSpell = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId: "p1", cardId, ...extra });
const playUnit = (state: GameState, cardId: string, extra: Partial<Extract<Action, { type: "playUnitFromHand" }>> = {}) =>
  take(state, { type: "playUnitFromHand", playerId: "p1", cardId, ...extra });
const named = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);
const resolvedCount = (events: GameEvent[], cardId: string) =>
  events.filter((e) => e.type === "triggerResolved" && e.cardId === cardId).length;

/** p1's `attacker` moves on p2's battlefield, held by `defenders`. */
function attack(cards: CardInstance[], attacker: string, defenders: string[], prefer: Prefer = () => undefined, extra: Partial<GameState["players"]["p1"]> = {}, more: { cardId: string; location?: Location }[] = []): Step {
  const state = makeState({
    p1: { mainDeck: [...DECK], runePool: RICH, ...extra },
    cards: [...cards, ...FILLER],
    permanents: [{ cardId: attacker }, ...more, ...defenders.map((cardId) => ({ cardId, controller: "p2" as const, location: NORTH }))],
    battlefields: [["bf-north", "p2"]],
  });
  return settle(take(state, { type: "standardMove", playerId: "p1", cardId: attacker, destination: NORTH }), prefer);
}

// ---------------------------------------------------------------------------
// Engine mechanics added for this group.
// ---------------------------------------------------------------------------

describe("engine: counting exhausted units (Seraphine, Not Alone; Party Crasher)", () => {
  const board = (exhausted: string[]) =>
    makeState({
      p1: { hand: ["pc"], runePool: pool({ energy: 7, power: { order: 1 } }) },
      cards: [as(order.seraphineNotAlone, "sera"), as(order.partyCrasher, "pc"), unit("a"), unit("b"), unit("foe")],
      permanents: [
        ...["sera", "a", "b"].map((cardId) => ({ cardId, exhausted: exhausted.includes(cardId) })),
        { cardId: "foe", controller: "p2" as const, exhausted: true },
      ],
    });

  it("addMightPer `exhausted`: other exhausted friendly units only, read as they stand", () => {
    expect(mightOf(board([]), "sera")).toBe(1);
    // Her own exhaustion and the enemy's do not count.
    expect(mightOf(board(["sera"]), "sera")).toBe(1);
    expect(mightOf(board(["a"]), "sera")).toBe(2);
    expect(mightOf(board(["sera", "a", "b"]), "sera")).toBe(3);
    expect(mightOf(patch(board(["a", "b"]), "a", { exhausted: false }), "sera")).toBe(2);
  });

  it("CostModifier `perExhaustedUnit`: [1] less for each exhausted unit you control", () => {
    expect(totalCostOf(board([]), "p1", "pc").energy).toBe(9);
    expect(totalCostOf(board(["a", "b"]), "p1", "pc").energy).toBe(7);
    // The Power is untouched, and an enemy's exhausted unit is not yours.
    expect(totalCostOf(board(["a", "b"]), "p1", "pc").power).toEqual({ order: 1 });
    expect(applyAction(board(["a"]), { type: "playUnitFromHand", playerId: "p1", cardId: "pc" }).ok).toBe(false);
    const played = playUnit(board(["a", "b"]), "pc");
    expect(played.state.permanents.pc?.location).toEqual(BASE);
  });
});

describe("engine: returnTargetFromTrash (Battlefield Armorer)", () => {
  const slay = spellDoing("slay", kill(0), [{ type: "gear", orType: "unit" }]);
  const board = (where: Location, extra: CardInstance[] = [], more: { cardId: string; location?: Location; controller?: "p1" | "p2" }[] = []) =>
    makeState({
      p1: { hand: ["slay"], runePool: RICH, mainDeck: [...DECK] },
      cards: [as(order.battlefieldArmorer, "arm"), gear("post", { keywords: ["deploy"] }), slay, ...extra, ...FILLER],
      permanents: [{ cardId: "arm" }, { cardId: "post", location: where }, ...more],
      battlefields: [["bf-north", "p1"]],
    });

  it("a friendly gear that dies at a battlefield may come back to its owner's hand for [1]", () => {
    const done = settle(playSpell(board(NORTH), "slay", { targets: ["post"] }), yes);
    expect(resolvedCount(done.events, "arm")).toBe(1);
    expect(seatOf(done.state, "p1").hand).toEqual(["post"]);
    expect(seatOf(done.state, "p1").trash).toEqual(["slay"]);
    expect(done.events).toContainEqual({ type: "costPaid", playerId: "p1", cardId: "arm", cost: cost({ energy: 1 }), forAbility: true });
  });

  it("declined, it stays in the trash; a gear dying in a base is no trigger at all", () => {
    const declined = settle(playSpell(board(NORTH), "slay", { targets: ["post"] }), no);
    expect(seatOf(declined.state, "p1").trash).toContain("post");
    const inBase = settle(playSpell(board(BASE), "slay", { targets: ["post"] }), yes);
    expect(inBase.events.some((e) => e.type === "abilityTriggered" && e.cardId === "arm")).toBe(false);
    expect(seatOf(inBase.state, "p1").trash).toContain("post");
  });

  it("an enemy gear is not friendly; a token gear is in no trash, so nothing returns", () => {
    const enemy = settle(playSpell(board(BASE, [gear("theirs", { keywords: ["deploy"] })], [{ cardId: "theirs", controller: "p2", location: NORTH }]), "slay", { targets: ["theirs"] }), yes);
    expect(enemy.events.some((e) => e.type === "abilityTriggered" && e.cardId === "arm")).toBe(false);
    const token = settle(
      playSpell(board(BASE, [gear("bomb", { keywords: ["deploy"], isToken: true })], [{ cardId: "bomb", location: NORTH }]), "slay", { targets: ["bomb"] }),
      yes,
    );
    expect(resolvedCount(token.events, "arm")).toBe(1);
    expect(seatOf(token.state, "p1").hand).toEqual([]);
    expect(seatOf(token.state, "p1").trash).toEqual(["slay"]);
  });

  it("R383.2.c.2: killed in the same game action as the gear, the Armorer does not see it die", () => {
    const fromArmorer = (killed: string[]) => {
      const done = killUnits(board(NORTH), killed);
      return harvestTriggers(done.state, done.events).items.filter((item) => item.kind === "trigger" && item.sourceId === "arm");
    };
    expect(fromArmorer(["post"])).toHaveLength(1);
    expect(fromArmorer(["post", "arm"])).toEqual([]);
  });
});

describe("engine: tokenSwap (Heimerdinger, Academy Instructor)", () => {
  const SWAP = "Play a Mech instead";
  const board = (heimerAt: Location, spell: CardInstance) =>
    makeState({
      p1: { hand: [spell.id], runePool: RICH, mainDeck: [...DECK] },
      cards: [as(order.heimerdingerAcademyInstructor, "heim"), spell, ...FILLER],
      permanents: [{ cardId: "heim", location: heimerAt }],
      battlefields: [["bf-north", "p1"]],
    });
  const tokens = (state: GameState) =>
    Object.values(state.permanents)
      .filter((p) => state.cards[p.cardId]?.isToken === true)
      .map((p) => ({ name: state.cards[p.cardId]!.name, location: p.location, exhausted: p.exhausted, might: mightOf(state, p.cardId) }));

  it("each unit token is asked about on its own; a Mech goes where the token would have", () => {
    const two = spellDoing("two", createToken("recruit", 2, { to: "base" }));
    const done = settle(playSpell(board(NORTH, two), "two"), inTurn(naming(SWAP), naming("Decline")));
    expect(tokens(done.state)).toEqual([
      { name: "Mech", location: BASE, exhausted: true, might: 3 },
      { name: "Recruit", location: BASE, exhausted: true, might: 1 },
    ]);
    const mech = named(done.state, "Mech")[0]!.cardId;
    expect(tagsOf(done.state, mech)).toEqual(["Mech"]);
  });

  it("only while he is at a battlefield", () => {
    const one = spellDoing("one", createToken("recruit", 1, { to: "base" }));
    const step = playSpell(board(BASE, one), "one");
    const done = settle(step, naming(SWAP));
    expect(done.events.some((e) => e.type === "decisionRequired" && e.kind === "chooseOne")).toBe(false);
    expect(tokens(done.state).map((t) => t.name)).toEqual(["Recruit"]);
  });

  it("asked before the token's place; R375: the Mech inherits what the effect did to the replaced play", () => {
    // "Play a ready 3 [M] Sprite unit token": the Mech played instead enters
    // ready (R375's "play a ready Mech" example), but is no Sprite: the
    // Sprite's own [Temporary] (R187.2) does not come with it.
    const sprite = spellDoing("sprite", createToken("sprite", 1, { ready: true, to: "base" }));
    const swapped = settle(playSpell(board(NORTH, sprite), "sprite"), naming(SWAP));
    expect(tokens(swapped.state)).toEqual([{ name: "Mech", location: BASE, exhausted: false, might: 3 }]);
    expect(keywordsOf(swapped.state, named(swapped.state, "Mech")[0]!.cardId)).not.toContain("temporary");
    // A token whose place is chosen (R355.2.a): the swap first, then where.
    const anywhere = spellDoing("anywhere", createToken("recruit", 1));
    const placed = settle(playSpell(board(NORTH, anywhere), "anywhere"), any(naming(SWAP), naming("bf-north")));
    expect(tokens(placed.state)).toEqual([{ name: "Mech", location: NORTH, exhausted: true, might: 3 }]);
    // A Mech is not offered a Mech.
    const mech = spellDoing("mech", createToken("mech", 1, { to: "base" }));
    const plain = settle(playSpell(board(NORTH, mech), "mech"));
    expect(plain.events.some((e) => e.type === "decisionRequired" && e.kind === "chooseOne")).toBe(false);
  });

  it("a gear token is no unit token", () => {
    const gold = spellDoing("gold", createToken("gold", 1));
    const done = settle(playSpell(board(NORTH, gold), "gold"), naming(SWAP));
    expect(tokens(done.state).map((t) => t.name)).toEqual(["Gold"]);
  });

  it("R375: Mirror Image's Mech enters ready, becomes the copy and is given [Temporary]", () => {
    // "Play a ready Reflection unit token to your base. It becomes a copy of
    // that unit. Give it [Temporary]." R375's third example, Mech for Reflection.
    const state = makeState({
      p1: { hand: ["mirror"], runePool: RICH, mainDeck: [...DECK] },
      cards: [as(order.heimerdingerAcademyInstructor, "heim"), { ...leblanc.mirrorImage, id: "mirror" }, unit("big", { might: 4 }), ...FILLER],
      permanents: [{ cardId: "heim", location: NORTH }, { cardId: "big", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playSpell(state, "mirror", { targets: ["big"] }), naming(SWAP));
    const mech = named(done.state, "Mech")[0]!.cardId;
    expect(done.state.permanents[mech]).toMatchObject({ location: BASE, exhausted: false });
    expect(mightOf(done.state, mech)).toBe(4);
    expect(keywordsOf(done.state, mech)).toContain("temporary");
    expect(named(done.state, "Reflection")).toEqual([]);
  });

  it("R375: Arise!'s \"then ready two of them\" readies a Mech played in place of a Sand Soldier", () => {
    const state = makeState({
      p1: { hand: ["arise"], runePool: RICH, mainDeck: [...DECK] },
      cards: [
        as(order.heimerdingerAcademyInstructor, "heim"),
        { ...calm.arise, id: "arise" },
        gear("eq1", { tags: ["Equipment"] }),
        gear("eq2", { tags: ["Equipment"] }),
        ...FILLER,
      ],
      permanents: [{ cardId: "heim", location: NORTH }, { cardId: "eq1" }, { cardId: "eq2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playSpell(state, "arise"), inTurn(naming(SWAP), naming("p1"), naming("Decline"), naming("p1")));
    expect(tokens(done.state)).toEqual([
      { name: "Mech", location: BASE, exhausted: false, might: 3 },
      { name: "Sand Soldier", location: BASE, exhausted: false, might: 2 },
    ]);
  });
});

describe("existing card: declining an optional look at the top cards draws nothing", () => {
  it("Ornn, Blacksmith: declining leaves the hand empty and recycles all four", () => {
    // Not `as`: Ornn belongs to calm-sfd's ledger, not this file's.
    const state = makeState({
      p1: { hand: ["ornn"], mainDeck: ["u1", "g1", "u2", "u3", "u4"], runePool: RICH },
      cards: [{ ...calm.ornnBlacksmith, id: "ornn" }, unit("u1"), gear("g1"), unit("u2"), unit("u3"), unit("u4")],
    });
    let offered: CardId[] = [];
    const done = settle(playUnit(state, "ornn"), (options, s) => {
      if (s.pending?.prompt.kind === "chooseFromRevealed") offered = s.pending.prompt.legal;
      return naming(NO_TARGET)(options);
    });
    expect(offered).toEqual(["g1", NO_TARGET]);
    expect(seatOf(done.state, "p1").hand).toEqual([]);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["u4", "u1", "g1", "u2", "u3"]);
  });
});

describe("engine: playFromTrash `orType` / `count` / `upTo` (Remember the Fallen)", () => {
  const trashCards = [
    unit("u3", { cost: cost({ energy: 3, power: { order: 1 } }), might: 3 }),
    gear("g2", { cost: cost({ energy: 2 }) }),
    unit("u4", { cost: cost({ energy: 4 }), might: 4 }),
    unit("p2c", { cost: cost({ energy: 1, power: { order: 2 } }), might: 1 }),
    unit("spellish", { type: "spell", cost: cost({ energy: 1 }) }),
  ];
  const board = (trash: string[], cards: CardInstance[] = trashCards) =>
    makeState({
      p1: { hand: ["rtf"], trash, runePool: pool({ energy: 8, power: { order: 2 } }), mainDeck: [...DECK] },
      cards: [as(order.rememberTheFallen, "rtf"), ...cards, ...FILLER],
    });

  it("units and gear with Energy cost [3] or less and Power cost [A] or less, ignoring their costs", () => {
    const step = playSpell(board(["u3", "g2", "u4", "p2c", "spellish"]), "rtf");
    const asked = settle(step, () => undefined);
    // The first pick offers exactly the eligible cards, and "none".
    const first = settle(step, (options, state) => {
      if (state.pending?.prompt.kind === "chooseFromRevealed" && state.pending.prompt.legal.includes("u3")) {
        expect(state.pending.prompt.legal).toEqual(["u3", "g2", NO_TARGET]);
      }
      return undefined;
    });
    for (const done of [asked, first]) {
      expect(done.state.permanents.u3?.location).toEqual(BASE);
      expect(done.state.permanents.g2?.location).toEqual(BASE);
      expect(seatOf(done.state, "p1").trash.sort()).toEqual(["p2c", "rtf", "spellish", "u4"]);
      // Only the spell was paid for.
      expect(seatOf(done.state, "p1").runePool.buckets.every((b) => b.energy === 0)).toBe(true);
    }
  });

  it("'up to': declining stops the playing", () => {
    const done = settle(playSpell(board(["u3", "g2"]), "rtf"), naming(NO_TARGET));
    expect(done.state.permanents.u3).toBeUndefined();
    expect(done.state.permanents.g2).toBeUndefined();
    const one = settle(playSpell(board(["u3", "g2"]), "rtf"), inTurn(naming("g2"), naming(NO_TARGET)));
    expect(one.state.permanents.g2?.location).toEqual(BASE);
    expect(one.state.permanents.u3).toBeUndefined();
  });

  it("no more than 3", () => {
    const four = ["a1", "a2", "a3", "a4"].map((id) => unit(id, { cost: cost({ energy: 1 }), might: 1 }));
    const done = settle(playSpell(board(["a1", "a2", "a3", "a4"], four), "rtf"));
    expect(["a1", "a2", "a3", "a4"].filter((id) => done.state.permanents[id] !== undefined)).toHaveLength(3);
    expect(seatOf(done.state, "p1").trash).toContain("a4");
  });
});

describe("engine: lookAtTop `orType` / `maxEnergy` / `maxPower` (Trifarian Captain)", () => {
  const deckCards = [
    unit("sp", { type: "spell", cost: cost({ energy: 1 }) }),
    unit("big", { cost: cost({ energy: 4 }) }),
    gear("g", { cost: cost({ energy: 2, power: { order: 1 } }) }),
    unit("rich", { cost: cost({ energy: 2, power: { order: 2 } }) }),
    unit("last"),
  ];
  const board = () =>
    makeState({
      p1: { hand: ["cap"], mainDeck: ["sp", "big", "g", "rich", "last"], runePool: RICH },
      cards: [as(order.trifarianCaptain, "cap"), ...deckCards],
    });

  it("only a unit or gear with Energy cost [3] or less and Power cost [A] or less may be drawn; the rest are recycled", () => {
    const step = playUnit(board(), "cap");
    let offered: CardId[] = [];
    const done = settle(step, (options, state) => {
      if (state.pending?.prompt.kind === "chooseFromRevealed") offered = state.pending.prompt.legal;
      return naming("g")(options);
    });
    expect(offered).toEqual(["g", NO_TARGET]);
    expect(seatOf(done.state, "p1").hand).toEqual(["g"]);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["last", "sp", "big", "rich"]);
  });

  it("'you may': drawing none recycles all four", () => {
    const done = settle(playUnit(board(), "cap"), naming(NO_TARGET));
    expect(seatOf(done.state, "p1").hand).toEqual([]);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["last", "sp", "big", "g", "rich"]);
  });
});

describe("engine: banishWithSource / playBanishedTarget / targetsBanishedWith (Dockside Lock-Up)", () => {
  /** p1 plays the Lock-Up to p2's battlefield, where p2's unit stands. */
  const played = (here: CardInstance) => {
    const state = makeState({
      p1: { hand: ["lock"], runePool: RICH, mainDeck: [...DECK] },
      p2: { mainDeck: [...DECK] },
      cards: [as(order.docksideLockUp, "lock"), here, ...FILLER],
      permanents: [{ cardId: here.id, controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(playUnit(state, "lock", { destination: NORTH }));
  };
  /** The Lock-Up standing at p1's battlefield on p2's turn, holding `banished`. */
  const holding = (banished: string[]) => {
    const base = makeState({
      p1: { mainDeck: [...DECK] },
      p2: { mainDeck: [...DECK], banished },
      cards: [as(order.docksideLockUp, "lock"), unit("guard", { might: 2 }), unit("foe", { might: 4 }), ...FILLER],
      permanents: [{ cardId: "lock", location: NORTH }, { cardId: "guard", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = {
      ...base,
      turn: { player: "p2", phase: "main", number: 2 },
      permanents: { ...base.permanents, lock: { ...base.permanents.lock!, ...(banished.length > 0 ? { banishedWith: banished } : {}) } },
    };
    return settle(take(state, { type: "endTurn", playerId: "p2" }), naming("bf-north"));
  };

  it("when played, banishes a unit there and remembers it", () => {
    const done = played(unit("foe", { might: 4 }));
    expect(done.state.permanents.foe).toBeUndefined();
    expect(seatOf(done.state, "p2").banished).toEqual(["foe"]);
    expect(done.state.permanents.lock?.banishedWith).toEqual(["foe"]);
    expect(done.state.permanents.lock?.location).toEqual(NORTH);
  });

  it("a banished token is no card: nothing is remembered", () => {
    const done = played(unit("tok", { isToken: true }));
    expect(done.state.permanents.tok).toBeUndefined();
    expect(seatOf(done.state, "p2").banished).toEqual([]);
    expect(done.state.permanents.lock?.banishedWith).toBeUndefined();
  });

  it("when you hold here, it is killed as the cost and you play the banished card free; it stays its owner's", () => {
    const done = holding(["foe"]);
    expect(resolvedCount(done.events, "lock")).toBe(1);
    expect(done.state.permanents.lock).toBeUndefined();
    expect(seatOf(done.state, "p1").trash).toContain("lock");
    expect(seatOf(done.state, "p2").banished).toEqual([]);
    expect(done.state.permanents.foe).toMatchObject({ location: NORTH, controller: "p1", owner: "p2", playedFrom: "banished" });
    expect(controllerOf(done.state, "foe")).toBe("p1");
    // Nothing was paid for it.
    expect(done.events.some((e) => e.type === "costPaid" && e.cardId === "foe" && (e.cost.energy > 0 || e.cost.anyPower > 0))).toBe(false);
  });

  it("with nothing banished, the hold still takes its cost and plays nothing", () => {
    const done = holding([]);
    expect(done.state.permanents.lock).toBeUndefined();
    expect(seatOf(done.state, "p1").trash).toContain("lock");
    expect(done.state.permanents.foe).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Commons.
// ---------------------------------------------------------------------------

describe("Concert Poster", () => {
  const recruits = (state: GameState) => named(state, "Recruit").map((p) => p.location);

  it("[Deploy]; when you play this, you may pay [1] for a Recruit in your base", () => {
    const state = makeState({
      p1: { hand: ["poster"], runePool: pool({ energy: 2 }), mainDeck: [...DECK] },
      cards: [as(order.concertPoster, "poster"), ...FILLER],
      battlefields: ["bf-north"],
    });
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "poster", destination: BASE }).ok).toBe(false);
    const paid = settle(playUnit(state, "poster", { destination: NORTH }), yes);
    expect(recruits(paid.state)).toEqual([BASE]);
    expect(seatOf(paid.state, "p1").runePool.buckets.reduce((n, b) => n + b.energy, 0)).toBe(0);
    const declined = settle(playUnit(state, "poster", { destination: NORTH }), no);
    expect(recruits(declined.state)).toEqual([]);
  });

  it("when you conquer here, you may pay [1] for another", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 1 }), mainDeck: [...DECK] },
      cards: [as(order.concertPoster, "poster"), unit("scout", { might: 2 }), ...FILLER],
      permanents: [{ cardId: "poster", location: NORTH }, { cardId: "scout" }],
      battlefields: ["bf-north"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "scout", destination: NORTH }), yes);
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.method === "conquer")).toBe(true);
    expect(recruits(done.state)).toEqual([BASE]);
  });
});

describe("For Demacia!", () => {
  it("[Reaction]: friendly units at the chosen battlefield get [Shield 2] this turn", () => {
    const state = makeState({
      p1: { hand: ["fd"], runePool: RICH },
      cards: [as(order.forDemacia, "fd"), unit("a", { might: 2 }), unit("b", { might: 2 }), unit("c", { might: 2 }), unit("foe", { might: 2 })],
      permanents: [
        { cardId: "a", location: NORTH },
        { cardId: "b", location: NORTH },
        { cardId: "c" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    expect(order.forDemacia.keywords).toContain("reaction");
    const done = settle(playSpell(state, "fd", { targets: ["bf-north"] })).state;
    expect(characteristicsOf(done, "a").shield).toBe(2);
    expect(characteristicsOf(done, "b").shield).toBe(2);
    expect(keywordsOf(done, "c")).not.toContain("shield");
    expect(keywordsOf(done, "foe")).not.toContain("shield");
    // R814 — +2 [M] while a defender.
    expect(mightOf(patch(done, "a", { designation: "defender" }), "a")).toBe(4);
  });
});

describe("Herald of the Emperor", () => {
  it("when played, a friendly unit's base Might becomes 5 this turn, itself included", () => {
    const state = makeState({
      p1: { hand: ["herald"], runePool: RICH },
      cards: [as(order.heraldOfTheEmperor, "herald"), unit("small", { might: 1 }), unit("foe", { might: 1 })],
      permanents: [{ cardId: "small" }, { cardId: "foe", controller: "p2" }],
    });
    let legal: CardId[] = [];
    const done = settle(playUnit(patch(state, "small", { buffed: true }), "herald"), (options, s) => {
      if (s.pending?.prompt.kind === "chooseTargets") legal = s.pending.prompt.legal;
      return naming("small")(options);
    });
    expect(legal.sort()).toEqual(["herald", "small"]);
    // R477.1.a.1 — the new base, with the buff still on top.
    expect(mightOf(done.state, "small")).toBe(6);
  });
});

describe("Hunting Dog", () => {
  it("[Deathknell]: a 1 [M] Bird with [Deflect] in your base", () => {
    const state = makeState({
      p1: { hand: ["slay"], runePool: RICH },
      cards: [as(order.huntingDog, "dog"), spellDoing("slay", kill(0), [{ type: "unit" }])],
      permanents: [{ cardId: "dog", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playSpell(state, "slay", { targets: ["dog"] })).state;
    const birds = named(done, "Bird");
    expect(birds.map((b) => b.location)).toEqual([BASE]);
    expect(keywordsOf(done, birds[0]!.cardId)).toContain("deflect");
    expect(mightOf(done, birds[0]!.cardId)).toBe(1);
  });
});

describe("Meticulous Restorationist", () => {
  it("when you play a card with Energy cost [7] or more, you may play it from your trash for [Order]", () => {
    const state = makeState({
      p1: { hand: ["seven"], trash: ["rest"], runePool: pool({ energy: 7, power: { order: 1 } }) },
      cards: [as(order.meticulousRestorationist, "rest"), unit("seven", { cost: cost({ energy: 7 }), might: 7 })],
    });
    const played = settle(playUnit(state, "seven"));
    expect(resolvedCount(played.events, "rest")).toBe(1);
    const back = take(played.state, { type: "playUnitFromHand", playerId: "p1", cardId: "rest" });
    expect(back.events).toContainEqual({ type: "costPaid", playerId: "p1", cardId: "rest", cost: cost({ power: { order: 1 } }) });
    expect(back.state.permanents.rest?.playedFrom).toBe("trash");
    expect(seatOf(back.state, "p1").trash).toEqual([]);
  });
});

describe("One-Two Punch", () => {
  it("[Action]: [Buff] a friendly unit and [Stun] an enemy unit", () => {
    const state = makeState({
      p1: { hand: ["punch"], runePool: RICH },
      cards: [as(order.oneTwoPunch, "punch"), unit("a", { might: 2 }), unit("foe", { might: 3 })],
      permanents: [{ cardId: "a" }, { cardId: "foe", controller: "p2" }],
    });
    expect(order.oneTwoPunch.keywords).toContain("action");
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "punch", targets: ["foe", "a"] }).ok).toBe(false);
    const done = settle(playSpell(state, "punch", { targets: ["a", "foe"] })).state;
    expect(done.permanents.a?.buffed).toBe(true);
    expect(done.permanents.foe?.stunned).toBe(true);
  });
});

describe("Party Crasher", () => {
  it("[Tank]", () => {
    expect(order.partyCrasher.keywords).toEqual(["tank"]);
  });
});

describe("Protector's Shield", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ps"], runePool: RICH },
      cards: [as(order.protectorsShield, "ps"), unit("a", { might: 2 }), unit("b", { might: 3 })],
      permanents: [{ cardId: "a" }, { cardId: "b" }],
    });

  it("[Quick-Draw]: played, it attaches; the unit has +1 [M] and [Tank]", () => {
    const done = settle(playUnit(board(), "ps"), naming("a")).state;
    expect(done.permanents.ps?.attachedTo).toBe("a");
    expect(mightOf(done, "a")).toBe(3);
    expect(keywordsOf(done, "a")).toContain("tank");
    expect(keywordsOf(done, "b")).not.toContain("tank");
  });

  it("[Equip] [1]: attach it to a unit you control", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 1 }) },
      cards: [as(order.protectorsShield, "ps"), unit("a", { might: 2 }), unit("b", { might: 3 })],
      permanents: [{ cardId: "ps" }, { cardId: "a" }, { cardId: "b" }],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ps", abilityIndex: 0, targets: ["b"] })).state;
    expect(done.permanents.ps?.attachedTo).toBe("b");
    expect(mightOf(done, "b")).toBe(4);
    expect(keywordsOf(done, "b")).toContain("tank");
    expect(keywordsOf(done, "a")).not.toContain("tank");
    expect(seatOf(done, "p1").runePool.buckets.reduce((n, b) => n + b.energy, 0)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Uncommons.
// ---------------------------------------------------------------------------

describe("Burn Away", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ba"], runePool: RICH, mainDeck: ["d1", "d2", "d3"] },
      cards: [as(order.burnAway, "ba"), unit("three", { might: 3 }), unit("four", { might: 4 }), gear("trinket"), unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "three", controller: "p2" }, { cardId: "four", controller: "p2" }, { cardId: "trinket", controller: "p2" }],
    });

  it("banishes a unit with 3 [M] or less, then [Burn 2]", () => {
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "ba", targets: ["four"] }).ok).toBe(false);
    const done = settle(playSpell(board(), "ba", { targets: ["three"] })).state;
    expect(seatOf(done, "p2").banished).toEqual(["three"]);
    expect(seatOf(done, "p1").trash).toEqual(["d1", "d2", "ba"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["d3"]);
  });

  it("or a gear", () => {
    const done = settle(playSpell(board(), "ba", { targets: ["trinket"] })).state;
    expect(seatOf(done, "p2").banished).toEqual(["trinket"]);
  });
});

describe("Dune Devourer", () => {
  const board = (energy: number) =>
    makeState({
      p1: { hand: ["dune"], runePool: pool({ energy, power: { order: 1 } }) },
      cards: [as(order.duneDevourer, "dune"), unit("fodder")],
      permanents: [{ cardId: "fodder" }],
    });

  it("you may kill a friendly unit as an additional cost; if you do, [2] less. [Deflect]", () => {
    expect(order.duneDevourer.keywords).toContain("deflect");
    expect(applyAction(board(5), { type: "playUnitFromHand", playerId: "p1", cardId: "dune" }).ok).toBe(false);
    const done = playUnit(board(5), "dune", { payOptional: true, costChoices: [["fodder"]] }).state;
    expect(done.permanents.dune?.location).toEqual(BASE);
    expect(done.permanents.fodder).toBeUndefined();
    expect(seatOf(done, "p1").trash).toContain("fodder");
    // Not paid, it costs the full [7].
    expect(playUnit(board(7), "dune").state.permanents.fodder).toBeDefined();
  });
});

describe("Mournful Spirit", () => {
  it("[Deathknell]: you may kill a unit or gear where it died", () => {
    const state = makeState({
      p1: { hand: ["slay"], runePool: RICH },
      cards: [as(order.mournfulSpirit, "spirit"), spellDoing("slay", kill(0), [{ type: "unit" }]), unit("foe", { might: 5 }), gear("rack", { keywords: ["deploy"] }), unit("away")],
      permanents: [
        { cardId: "spirit", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "rack", controller: "p2", location: NORTH },
        { cardId: "away", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    let legal: CardId[] = [];
    const done = settle(playSpell(state, "slay", { targets: ["spirit"] }), (options, s) => {
      if (s.pending?.prompt.kind === "chooseTargets") legal = s.pending.prompt.legal;
      return any(yes, naming("rack"))(options);
    });
    expect(legal.sort()).toEqual(["foe", "rack"]);
    expect(done.state.permanents.rack).toBeUndefined();
    expect(done.state.permanents.foe).toBeDefined();
    const declined = settle(playSpell(state, "slay", { targets: ["spirit"] }), no);
    expect(declined.state.permanents.rack).toBeDefined();
    expect(declined.state.permanents.foe).toBeDefined();
  });
});

describe("Rousing Display", () => {
  const board = () =>
    makeState({
      p1: { hand: ["rd", "seven", "six"], runePool: RICH },
      cards: [as(order.rousingDisplay, "rd"), unit("seven", { cost: cost({ energy: 7 }) }), unit("six", { cost: cost({ energy: 6 }) })],
    });

  it("two Recruits to your base; four if you showed off a card with Energy cost [7] or more", () => {
    const plain = settle(playSpell(board(), "rd")).state;
    expect(named(plain, "Recruit").map((p) => p.location)).toEqual([BASE, BASE]);
    const shown = settle(playSpell(board(), "rd", { showOff: "seven" }));
    expect(named(shown.state, "Recruit")).toHaveLength(4);
    expect(shown.events.some((e) => e.type === "showedOff")).toBe(true);
    expect(applyAction(board(), { type: "playSpell", playerId: "p1", cardId: "rd", showOff: "six" }).ok).toBe(false);
  });
});

describe("Steadfast Outrider", () => {
  const board = (where: Location, others: { cardId: string; location?: Location; controller?: "p1" | "p2" }[]) =>
    makeState({
      cards: [as(order.steadfastOutrider, "out"), unit("a"), unit("b"), gear("post", { keywords: ["deploy"] }), unit("foe")],
      permanents: [{ cardId: "out", location: where }, ...others],
      battlefields: [["bf-north", "p1"]],
    });

  it("[Tank]; +2 [M] while 2 or more other friendly units and/or gear are at its battlefield", () => {
    expect(order.steadfastOutrider.keywords).toContain("tank");
    expect(mightOf(board(NORTH, [{ cardId: "a", location: NORTH }]), "out")).toBe(3);
    expect(mightOf(board(NORTH, [{ cardId: "a", location: NORTH }, { cardId: "foe", controller: "p2", location: NORTH }]), "out")).toBe(3);
    expect(mightOf(board(NORTH, [{ cardId: "a", location: NORTH }, { cardId: "post", location: NORTH }]), "out")).toBe(5);
    expect(mightOf(board(NORTH, [{ cardId: "a", location: NORTH }, { cardId: "b", location: NORTH }]), "out")).toBe(5);
    // "At my battlefield": never in a base.
    expect(mightOf(board(BASE, [{ cardId: "a" }, { cardId: "b" }]), "out")).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Rares.
// ---------------------------------------------------------------------------

describe("Demacian Illuminators", () => {
  const two = spellDoing("two", seq(kill(0), kill(1)), [{ type: "unit" }, { type: "unit", notChosen: 0 }]);
  const board = () =>
    makeState({
      p1: { hand: ["two"], runePool: RICH },
      cards: [as(order.demacianIlluminators, "ill"), two, unit("a"), unit("b"), unit("c"), unit("foe")],
      permanents: [{ cardId: "ill" }, { cardId: "a" }, { cardId: "b" }, { cardId: "c" }, { cardId: "foe", controller: "p2" }],
    });

  it("when one or more friendly units die, [Buff] a friendly unit", () => {
    const done = settle(playSpell(board(), "two", { targets: ["a", "b"] }), naming("c"));
    expect(resolvedCount(done.events, "ill")).toBe(1);
    expect(done.state.permanents.c?.buffed).toBe(true);
  });

  const fromIlluminators = (killed: string[]) => {
    const done = killUnits(board(), killed);
    return harvestTriggers(done.state, done.events).items.filter((item) => item.kind === "trigger" && item.sourceId === "ill");
  };

  it("'one or more': once for the deaths of one game action; an enemy's death is none", () => {
    expect(fromIlluminators(["a", "b"])).toHaveLength(1);
    expect(fromIlluminators(["a"])).toHaveLength(1);
    expect(fromIlluminators(["foe"])).toEqual([]);
  });

  it("R383.2.c.2: dying in the same game action, it does not see the others die", () => {
    expect(fromIlluminators(["ill", "a"])).toEqual([]);
  });
});

describe("Battlefield Armorer", () => {
  it("is a 3 [M] Demacia unit for [3]", () => {
    expect(order.battlefieldArmorer).toMatchObject({ might: 3, cost: cost({ energy: 3 }), tags: ["Demacia"] });
  });
});

describe("Heimerdinger, Academy Instructor", () => {
  it("a champion; the swap is his only ability", () => {
    expect(order.heimerdingerAcademyInstructor.supertypes).toEqual(["champion"]);
    expect(order.heimerdingerAcademyInstructor.abilities).toEqual([{ kind: "tokenSwap", token: "mech", atBattlefield: true }]);
  });
});

describe("Jarvan IV, Royal Heir", () => {
  it("[Assault] [Tank]; when he attacks, you may move a unit you control to his battlefield", () => {
    const done = attack(
      [as(order.jarvanIvRoyalHeir, "j4"), unit("ally", { might: 2 }), unit("foe", { might: 1 })],
      "j4",
      ["foe"],
      any(yes, naming("ally")),
      {},
      [{ cardId: "ally" }],
    );
    expect(resolvedCount(done.events, "j4")).toBe(1);
    expect(done.events.some((e) => e.type === "unitMoved" && e.cardId === "ally" && e.to.kind === "battlefield")).toBe(true);
    expect(done.state.permanents.ally?.location).toEqual(NORTH);
    // Declined, it stays where it was.
    const declined = attack(
      [as(order.jarvanIvRoyalHeir, "j4"), unit("ally", { might: 2 }), unit("foe", { might: 1 })],
      "j4",
      ["foe"],
      no,
      {},
      [{ cardId: "ally" }],
    );
    expect(declined.state.permanents.ally?.location).toEqual(BASE);
    expect(order.jarvanIvRoyalHeir.keywords).toEqual(["assault", "tank"]);
  });
});

describe("Raucous Anthem", () => {
  it("readies your units and gives them +3 [M] this turn", () => {
    const state = makeState({
      p1: { hand: ["ra"], runePool: RICH },
      cards: [as(order.raucousAnthem, "ra"), unit("a", { might: 1 }), unit("b", { might: 2 }), unit("foe", { might: 2 })],
      permanents: [
        { cardId: "a", exhausted: true },
        { cardId: "b", exhausted: true, location: NORTH },
        { cardId: "foe", controller: "p2", exhausted: true },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(playSpell(state, "ra")).state;
    expect(done.permanents.a).toMatchObject({ exhausted: false });
    expect(done.permanents.b).toMatchObject({ exhausted: false });
    expect(mightOf(done, "a")).toBe(4);
    expect(mightOf(done, "b")).toBe(5);
    expect(done.permanents.foe).toMatchObject({ exhausted: true });
    expect(mightOf(done, "foe")).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Epics.
// ---------------------------------------------------------------------------

describe("Mordekaiser, Dominating", () => {
  it("when played, you may discard 1 to kill a unit or gear", () => {
    const state = makeState({
      p1: { hand: ["mord", "spare"], runePool: RICH },
      cards: [as(order.mordekaiserDominating, "mord"), unit("spare"), gear("trinket")],
      permanents: [{ cardId: "trinket", controller: "p2" }],
    });
    const done = settle(playUnit(state, "mord"), any(yes, naming("trinket"))).state;
    expect(done.permanents.trinket).toBeUndefined();
    expect(seatOf(done, "p1").trash).toEqual(["spare"]);
    // With nothing to discard the "may" has no answer but no (R422.3).
    const empty = settle(playUnit({ ...state, players: { ...state.players, p1: { ...seatOf(state, "p1"), hand: ["mord"] } } }, "mord"), any(yes, naming("trinket"))).state;
    expect(empty.permanents.trinket).toBeDefined();
  });

  it("when he attacks, the same", () => {
    const done = attack([as(order.mordekaiserDominating, "mord"), unit("foe", { might: 3 }), unit("spare")], "mord", ["foe"], any(yes, naming("foe")), { hand: ["spare"] });
    expect(resolvedCount(done.events, "mord")).toBe(1);
    expect(seatOf(done.state, "p2").trash).toContain("foe");
    expect(seatOf(done.state, "p1").trash).toContain("spare");
  });
});

describe("Seraphine, Not Alone", () => {
  it("when you play her, a Recruit to your base (entering exhausted is not becoming exhausted)", () => {
    const state = makeState({
      p1: { hand: ["sera"], runePool: RICH },
      cards: [as(order.seraphineNotAlone, "sera")],
    });
    const done = settle(playUnit(state, "sera"));
    expect(named(done.state, "Recruit").map((p) => p.location)).toEqual([BASE]);
    // Her Recruit entered exhausted: +1 [M] for it.
    expect(mightOf(done.state, "sera")).toBe(2);
  });

  it("when she becomes exhausted, another", () => {
    const state = makeState({
      p1: { mainDeck: [...DECK] },
      cards: [as(order.seraphineNotAlone, "sera"), ...FILLER],
      permanents: [{ cardId: "sera" }],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "sera", destination: SOUTH }));
    expect(resolvedCount(done.events, "sera")).toBe(1);
    expect(named(done.state, "Recruit").map((p) => p.location)).toEqual([BASE]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["order-rad"] ?? [])].sort());
  });
});
