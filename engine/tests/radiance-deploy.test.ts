import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Ability, Effect } from "../src/abilities.js";
import { activated, additionalCost, banish, chosenCost, createToken, draw, entersReady, exhaustSelf, gainXP, kill, moveUnit, passive, returnToHand } from "../src/builders.js";
import { holds } from "../src/conditions.js";
import { legalTargets } from "../src/decisions.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, isUnit, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { gearPlayLocations } from "../src/play.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { tokenCard } from "../src/tokens.js";
import { startGame } from "../src/deck.js";
import { matchup } from "../src/decks/index.js";
import { cost, makeState, pool, unit } from "./fixtures.js";
import { checkInvariants } from "./invariants.js";
import { chooseAction } from "./random-play.js";

/**
 * The Radiance foundation: [Deploy] (R830, 2026-10-09), gear standing at a
 * battlefield as a source of abilities, the Bomb token (R187.12), and gear
 * leaving the board. Every card here is test-local; the Radiance groups build
 * their own cards on these mechanics (runs/card-todo/ENGINE-LOG.md).
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { fury: 9, calm: 9 }, universalPower: 9 });
const DECK = ["d1", "d2", "d3", "d4", "d5", "d6"];
const DECK2 = ["e1", "e2", "e3", "e4", "e5", "e6"];
const FILLER = [...DECK, ...DECK2].map((id) => unit(id));

type Step = { state: GameState; events: GameEvent[] };

function take(state: GameState, action: Action): Step {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus; `prefer` picks an answer where wanted. */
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

const naming = (id: string) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.includes(id));
const reason = (state: GameState, action: Action): string | undefined => {
  const result = applyAction(state, action);
  return result.ok ? undefined : result.reason;
};

const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const deployGear = (id: string, abilities: Ability[] = [], extra: Partial<CardInstance> = {}): CardInstance =>
  gear(id, { keywords: ["deploy"], abilities, ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
});
const turnOf = (state: GameState, player: "p1" | "p2", number = 2): GameState => ({ ...state, turn: { player, phase: "main", number } });
const playGear = (state: GameState, cardId: string, destination: Location, playerId: "p1" | "p2" = "p1") =>
  take(state, { type: "playUnitFromHand", playerId, cardId, destination });
const endTurn = (state: GameState, playerId: "p1" | "p2") => settle(take(state, { type: "endTurn", playerId }));
const xp = (state: GameState, player: "p1" | "p2" = "p1") => seatOf(state, player).xp;
const bombsAt = (state: GameState, where: Location) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === "Bomb" && p.location.kind === where.kind && (where.kind === "battlefield" ? p.location.kind === "battlefield" && p.location.id === where.id : true));

// ---------------------------------------------------------------------------
// 1. [Deploy] (R830, 2026-10-09)
// ---------------------------------------------------------------------------

describe("[Deploy]: playing a gear to a battlefield", () => {
  /** bf-north is p2's, with a unit on it; bf-south is open. */
  const board = (card: CardInstance): GameState =>
    makeState({
      p1: { hand: [card.id], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [card, unit("foe", { might: 2 }), ...FILLER],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });

  it("R830.1.b: legalActions offers one play per battlefield, enemy occupied and open alike, and none to base", () => {
    const state = board(deployGear("banner"));
    const plays = legalActions(state, "p1").filter((a) => a.type === "playUnitFromHand" && a.cardId === "banner");
    expect(plays.map((a) => (a.type === "playUnitFromHand" ? a.destination : undefined))).toEqual([NORTH, SOUTH]);
    expect(gearPlayLocations(state, "p1", "banner")).toEqual([NORTH, SOUTH]);
  });

  it("R830.1.b.1: it enters ready at an enemy battlefield and contests nothing", () => {
    const done = settle(playGear(board(deployGear("banner")), "banner", NORTH));
    expect(done.state.permanents.banner).toMatchObject({ location: NORTH, exhausted: false, controller: "p1" });
    expect(done.state.battlefields["bf-north"]).toMatchObject({ controller: "p2", contestedBy: null });
    expect(done.events.some((e) => e.type === "showdownOpened")).toBe(false);
    expect(isUnit(done.state, "banner")).toBe(false);
  });

  it("\"Play this only to a battlefield\": the base is refused; a gear without it still goes only to base (R149.2)", () => {
    expect(reason(board(deployGear("banner")), { type: "playUnitFromHand", playerId: "p1", cardId: "banner", destination: BASE })).toBe("invalidDestination");
    expect(reason(board(deployGear("banner")), { type: "playUnitFromHand", playerId: "p1", cardId: "banner" })).toBe("invalidDestination");
    const plain = board(gear("trinket"));
    expect(reason(plain, { type: "playUnitFromHand", playerId: "p1", cardId: "trinket", destination: NORTH })).toBe("invalidDestination");
    expect(playGear(plain, "trinket", BASE).state.permanents.trinket?.location).toEqual(BASE);
    expect(gearPlayLocations(plain, "p1", "trinket")).toEqual([BASE]);
  });

  it("R830.1.b.3: it is not recalled in cleanups, where a gear without [Deploy] is (R149.3)", () => {
    const base = makeState({
      p1: { hand: ["banner"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [deployGear("banner"), gear("loose"), ...FILLER],
      permanents: [{ cardId: "loose", location: SOUTH }],
      battlefields: ["bf-north", "bf-south"],
    });
    const played = settle(playGear(base, "banner", NORTH));
    expect(played.state.permanents.loose?.location).toEqual(BASE);
    expect(played.events.filter((e) => e.type === "gearRecalled").map((e) => (e.type === "gearRecalled" ? e.cardId : ""))).toEqual(["loose"]);
    const later = endTurn(endTurn(played.state, "p1").state, "p2");
    expect(later.state.permanents.banner?.location).toEqual(NORTH);
    expect(later.events.some((e) => e.type === "gearRecalled")).toBe(false);
  });
});

describe("[Deploy]: \"When an opponent holds here, kill this\"", () => {
  const standing = (holder: "p1" | "p2", turn: "p1" | "p2"): GameState =>
    turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [deployGear("banner"), unit("holder", { might: 3 }), ...FILLER],
        permanents: [
          { cardId: "banner", controller: "p1", location: NORTH },
          { cardId: "holder", controller: holder, location: NORTH },
        ],
        battlefields: [["bf-north", holder]],
      }),
      turn,
    );

  it("is a triggered ability the keyword stands for", () => {
    const state = standing("p2", "p1");
    expect(abilitiesOf(state, "banner")).toContainEqual({
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold", by: "opponent" },
      effect: { op: "killSelf" },
    });
  });

  it("goes on the chain when the opponent holds, and kills the gear", () => {
    const done = endTurn(standing("p2", "p1"), "p1");
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.playerId === "p2" && e.method === "hold")).toBe(true);
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "banner")).toBe(true);
    expect(done.state.permanents.banner).toBeUndefined();
    expect(seatOf(done.state, "p1").trash).toContain("banner");
  });

  it("does nothing when its own controller holds there", () => {
    const done = endTurn(standing("p1", "p2"), "p2");
    expect(done.events.some((e) => e.type === "battlefieldScored" && e.playerId === "p1" && e.method === "hold")).toBe(true);
    expect(done.state.permanents.banner?.location).toEqual(NORTH);
  });

  it("stays through a conquest by the opponent, and dies at their next hold", () => {
    const start = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [deployGear("banner"), unit("raider", { might: 2 }), ...FILLER],
        permanents: [
          { cardId: "banner", controller: "p1", location: NORTH },
          { cardId: "raider", controller: "p2" },
        ],
        battlefields: ["bf-north"],
      }),
      "p2",
    );
    const conquered = settle(take(start, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH }));
    // A non-unit gear is nobody to fight: a showdown, no combat, a conquest.
    expect(conquered.events.some((e) => e.type === "combatOpened")).toBe(false);
    expect(conquered.state.battlefields["bf-north"]?.controller).toBe("p2");
    expect(conquered.state.permanents.banner).toMatchObject({ location: NORTH, damage: 0, controller: "p1" });
    const theirs = endTurn(conquered.state, "p2");
    expect(theirs.state.permanents.banner?.location).toEqual(NORTH);
    const held = endTurn(theirs.state, "p1");
    expect(held.state.permanents.banner).toBeUndefined();
    expect(seatOf(held.state, "p1").trash).toContain("banner");
  });
});

describe("a non-unit gear at a battlefield is not a unit there", () => {
  it("takes no part in a combat: it is not designated, not assigned damage, and holds nothing", () => {
    const start = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [deployGear("banner"), unit("g1", { might: 2 }), unit("g2", { might: 2 }), unit("brute", { might: 5 }), ...FILLER],
        permanents: [
          { cardId: "banner", controller: "p1", location: NORTH },
          { cardId: "g1", controller: "p1", location: NORTH },
          { cardId: "g2", controller: "p1", location: NORTH },
          { cardId: "brute", controller: "p2" },
        ],
        battlefields: [["bf-north", "p1"]],
      }),
      "p2",
    );
    const asked: string[][] = [];
    const designated: string[] = [];
    const done = settle(take(start, { type: "standardMove", playerId: "p2", cardId: "brute", destination: NORTH }), (_options, state) => {
      if (state.pending?.prompt.kind === "assignCombatDamage") asked.push([...state.pending.prompt.legal]);
      return undefined;
    });
    for (const event of done.events) if (event.type === "designated") designated.push(event.cardId);
    expect(designated.sort()).toEqual(["brute", "g1", "g2"]);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((legal) => !legal.includes("banner"))).toBe(true);
    // Both defenders died, so the attacker took the battlefield: the gear held nothing.
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p2");
    expect(done.state.permanents.banner).toMatchObject({ location: NORTH, damage: 0 });
    expect(done.state.permanents.banner?.designation).toBeUndefined();
  });

  it("\"kill a gear\" can choose it, and it dies like any gear", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { hand: ["smash"], runePool: RICH, mainDeck: DECK2 },
        cards: [deployGear("banner"), spellDoing("smash", kill(0), [{ type: "gear" }]), ...FILLER],
        permanents: [{ cardId: "banner", controller: "p1", location: NORTH }],
        battlefields: ["bf-north"],
      }),
      "p2",
    );
    const plays = legalActions(state, "p2").filter((a) => a.type === "playSpell" && a.cardId === "smash");
    expect(plays.map((a) => (a.type === "playSpell" ? a.targets : undefined))).toEqual([["banner"]]);
    const done = settle(take(state, plays[0]!));
    expect(done.state.permanents.banner).toBeUndefined();
    expect(seatOf(done.state, "p1").trash).toContain("banner");
    expect(done.events.some((e) => e.type === "unitKilled" && e.cardId === "banner" && e.location.kind === "battlefield")).toBe(true);
  });

  it("[Ganking] on a non-unit gear does nothing: a Standard Move is a unit's (R144, R810.1.c.3)", () => {
    const state = makeState({
      cards: [deployGear("ball", [], { keywords: ["deploy", "ganking"] })],
      permanents: [{ cardId: "ball", controller: "p1", location: NORTH }],
      battlefields: ["bf-north", "bf-south"],
    });
    expect(reason(state, { type: "standardMove", playerId: "p1", cardId: "ball", destination: SOUTH })).toBe("notAPermanent");
    expect(legalActions(state, "p1").some((a) => a.type === "standardMove")).toBe(false);
  });
});

describe("R830.1.b.2: a gear with [Deploy] moved by an effect", () => {
  const command = spellDoing("command", { op: "moveGear", targetIndex: 0, atTargetIndex: 1 }, [
    { type: "gear", controller: "friendly", withKeyword: "deploy" },
    { type: "battlefield", notLocationOf: 0 },
  ]);
  const ball = deployGear(
    "ball",
    [
      { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: draw(1) },
      { kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, effect: draw(1) },
    ],
    { keywords: ["deploy", "ganking"] },
  );
  /** A unit that watches friendly *units* move: a gear moving is not one. */
  const scout = unit("scout", { abilities: [{ kind: "triggered", trigger: { on: "unitMoved", subject: "friendly" }, effect: gainXP(1) }] });
  const board = (): GameState =>
    makeState({
      p1: { hand: ["command"], runePool: RICH, mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [command, ball, gear("trinket"), scout, unit("foe", { might: 2 }), ...FILLER],
      permanents: [
        { cardId: "ball", controller: "p1", location: NORTH },
        { cardId: "trinket", controller: "p1" },
        { cardId: "scout", controller: "p1" },
        { cardId: "foe", controller: "p2", location: SOUTH },
      ],
      battlefields: ["bf-north", ["bf-south", "p2"]],
    });

  it("chooses a friendly gear with [Deploy] and another battlefield", () => {
    const plays = legalActions(board(), "p1").filter((a) => a.type === "playSpell" && a.cardId === "command");
    expect(plays.map((a) => (a.type === "playSpell" ? a.targets : undefined))).toEqual([["ball", "bf-south"]]);
  });

  it("moves it there, contesting nothing, and it stays", () => {
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "command", targets: ["ball", "bf-south"] }));
    expect(done.state.permanents.ball?.location).toEqual(SOUTH);
    expect(done.state.battlefields["bf-south"]).toMatchObject({ controller: "p2", contestedBy: null });
    expect(done.events.some((e) => e.type === "showdownOpened")).toBe(false);
    expect(done.events.find((e) => e.type === "unitMoved")).toMatchObject({ cardId: "ball", from: NORTH, to: SOUTH, by: "p1", gear: true });
    expect(done.events.some((e) => e.type === "gearRecalled")).toBe(false);
  });

  it("\"When you play or move this\": the gear's own trigger fires on the move, a unit-move watcher does not", () => {
    const start = board();
    const done = settle(take(start, { type: "playSpell", playerId: "p1", cardId: "command", targets: ["ball", "bf-south"] }));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
    expect(xp(done.state)).toBe(0);
  });

  it("\"When you play or move this\": and on the play", () => {
    const state = makeState({
      p1: { hand: ["ball"], runePool: RICH, mainDeck: DECK },
      cards: [ball, ...FILLER],
      battlefields: ["bf-north"],
    });
    const done = settle(playGear(state, "ball", NORTH));
    expect(seatOf(done.state, "p1").hand).toEqual(["d1"]);
  });
});

// ---------------------------------------------------------------------------
// 2. A gear at a battlefield as a source of abilities: "here" is where it is.
// ---------------------------------------------------------------------------

describe("auras from a gear at a battlefield", () => {
  const anthem = (keyword: "assault" | "ganking") =>
    deployGear("banner", [passive({ target: "friendlyUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword })]);
  const board = (cards: CardInstance[]): GameState =>
    makeState({
      cards: [...cards, unit("ally", { might: 3 }), unit("away", { might: 3 }), unit("foe", { might: 3 })],
      permanents: [
        ...cards.map((card) => ({ cardId: card.id, controller: "p1" as const, location: NORTH })),
        { cardId: "ally", controller: "p1", location: NORTH, designation: "attacker" as const },
        { cardId: "away", controller: "p1" },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });

  it("\"Friendly units here have [Assault]\": units at its battlefield, nobody else", () => {
    const state = board([anthem("assault")]);
    expect(keywordsOf(state, "ally")).toContain("assault");
    expect(mightOf(state, "ally")).toBe(4);
    expect(keywordsOf(state, "away")).not.toContain("assault");
    expect(keywordsOf(state, "foe")).not.toContain("assault");
    // The gear itself is no unit, and gains nothing.
    expect(keywordsOf(state, "banner")).not.toContain("assault");
  });

  it("\"Friendly units here have [Ganking]\": they may move battlefield to battlefield", () => {
    const move: Action = { type: "standardMove", playerId: "p1", cardId: "ally", destination: SOUTH };
    expect(reason(board([]), move)).toBe("invalidDestination");
    expect(keywordsOf(board([anthem("ganking")]), "ally")).toContain("ganking");
    expect(reason(board([anthem("ganking")]), move)).toBeUndefined();
  });
});

describe("triggers on a gear at a battlefield", () => {
  const totem = (ability: Omit<Extract<Ability, { kind: "triggered" }>, "kind" | "effect">): CardInstance =>
    deployGear("totem", [{ kind: "triggered", effect: gainXP(1), ...ability }]);
  const base = (totemCard: CardInstance, permanents: { cardId: string; controller?: "p1" | "p2"; location?: Location }[], battlefields: (string | [string, "p1" | "p2"])[], extra: CardInstance[]): GameState =>
    makeState({
      p1: { mainDeck: DECK },
      p2: { mainDeck: DECK2 },
      cards: [totemCard, ...extra, ...FILLER],
      permanents: [{ cardId: "totem", controller: "p1", location: NORTH }, ...permanents],
      battlefields,
    });

  it("\"When you conquer here\": at its battlefield, and not for a conquest elsewhere", () => {
    const card = totem({ trigger: { on: "battlefieldScored", subject: "here", method: "conquer" } });
    const state = base(card, [{ cardId: "runner" }], ["bf-north", "bf-south"], [unit("runner", { might: 2 })]);
    const here = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "runner", destination: NORTH }));
    expect(here.events.some((e) => e.type === "battlefieldScored" && e.method === "conquer")).toBe(true);
    expect(xp(here.state)).toBe(1);
    const elsewhere = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "runner", destination: SOUTH }));
    expect(elsewhere.events.some((e) => e.type === "battlefieldScored" && e.method === "conquer")).toBe(true);
    expect(xp(elsewhere.state)).toBe(0);
  });

  it("\"When you hold here\"", () => {
    const card = totem({ trigger: { on: "battlefieldScored", subject: "here", method: "hold" } });
    const state = turnOf(base(card, [{ cardId: "keeper", location: NORTH }], [["bf-north", "p1"]], [unit("keeper", { might: 2 })]), "p2");
    expect(xp(endTurn(state, "p2").state)).toBe(1);
  });

  it("\"When you win a combat here\"", () => {
    const card = totem({ trigger: { on: "combatWon", subject: "self" } });
    const state = turnOf(
      base(card, [{ cardId: "wall", location: NORTH }, { cardId: "pawn", controller: "p2" }], [["bf-north", "p1"]], [unit("wall", { might: 5 }), unit("pawn", { might: 1 })]),
      "p2",
    );
    const done = settle(take(state, { type: "standardMove", playerId: "p2", cardId: "pawn", destination: NORTH }));
    expect(done.events.some((e) => e.type === "combatResolved" && e.winner === "p1")).toBe(true);
    expect(xp(done.state)).toBe(1);
  });

  it("\"When one or more friendly units attack here\": once, however many attack", () => {
    const card = totem({ trigger: { on: "designated", subject: "friendly", designation: "attacker", here: true } });
    const state = base(
      card,
      [{ cardId: "a1" }, { cardId: "a2" }, { cardId: "guard", controller: "p2", location: NORTH }],
      [["bf-north", "p2"]],
      [unit("a1", { might: 3 }), unit("a2", { might: 3 }), unit("guard", { might: 1 })],
    );
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "a1", destination: NORTH, alsoMove: ["a2"] }));
    expect(done.events.filter((e) => e.type === "designated" && e.designation === "attacker")).toHaveLength(2);
    expect(xp(done.state)).toBe(1);
  });

  it("\"At the end of your turn, if you control this battlefield\"", () => {
    const card = totem({ trigger: { on: "phaseBegan", phase: "ending", subject: "controller" }, requires: { kind: "controlsSourceBattlefield" } });
    const held = base(card, [{ cardId: "keeper", location: NORTH }], [["bf-north", "p1"]], [unit("keeper", { might: 2 })]);
    expect(xp(endTurn(held, "p1").state)).toBe(1);
    const open = base(card, [], ["bf-north"], []);
    expect(xp(endTurn(open, "p1").state)).toBe(0);
    const theirs = base(card, [{ cardId: "keeper", controller: "p2", location: NORTH }], [["bf-north", "p2"]], [unit("keeper", { might: 2 })]);
    expect(holds(theirs, { kind: "controlsSourceBattlefield" }, { controller: "p1", sourceId: "totem", targets: [] })).toBe(false);
    expect(holds(held, { kind: "controlsSourceBattlefield" }, { controller: "p1", sourceId: "totem", targets: [] })).toBe(true);
  });

  it("\"When you play this\": its \"here\" is the battlefield it was played to", () => {
    const card = deployGear("totem", [
      {
        kind: "triggered",
        trigger: { on: "unitPlayed", subject: "self" },
        targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
        effect: { op: "dealDamage", amount: 1, targetIndex: 0 },
      },
    ]);
    const state = makeState({
      p1: { hand: ["totem"], runePool: RICH },
      cards: [card, unit("near", { might: 3 }), unit("far", { might: 3 })],
      permanents: [
        { cardId: "near", controller: "p2", location: NORTH },
        { cardId: "far", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p2"], ["bf-south", "p2"]],
    });
    const played = playGear(state, "totem", NORTH);
    expect(played.state.pending?.prompt).toMatchObject({ kind: "chooseTargets", legal: ["near"] });
    const done = settle(played);
    expect(done.state.permanents.near?.damage).toBe(1);
    expect(done.state.permanents.far?.damage).toBe(0);
  });
});

describe("\"Friendly [Deathknell] effects here trigger an additional time\"", () => {
  const amp = deployGear("amp", [{ kind: "triggerEcho", on: "deathknellHere" }]);
  const martyr = unit("martyr", { might: 1, abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: draw(1) }] });
  const board = (where: Location): GameState =>
    makeState({
      p1: { hand: ["axe"], runePool: RICH, mainDeck: DECK },
      cards: [amp, martyr, spellDoing("axe", kill(0), [{ type: "unit" }]), ...FILLER],
      permanents: [
        { cardId: "amp", controller: "p1", location: NORTH },
        { cardId: "martyr", controller: "p1", location: where },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
  const drawn = (where: Location) =>
    seatOf(settle(take(board(where), { type: "playSpell", playerId: "p1", cardId: "axe", targets: ["martyr"] })).state, "p1").hand.length;

  it("a friendly Deathknell at the gear's battlefield fires twice", () => {
    expect(drawn(NORTH)).toBe(2);
  });
  it("one elsewhere fires once", () => {
    expect(drawn(SOUTH)).toBe(1);
  });
});

describe("filters and conditions that read gear at a battlefield", () => {
  const board = (): GameState =>
    makeState({
      cards: [
        deployGear("banner"),
        deployGear("other"),
        gear("sword", { tags: ["Equipment"] }),
        gear("trinket"),
        unit("jarvan", { might: 4 }),
        unit("squire", { might: 2 }),
        unit("foe", { might: 2 }),
      ],
      permanents: [
        { cardId: "banner", controller: "p1", location: NORTH },
        { cardId: "other", controller: "p1", location: SOUTH },
        { cardId: "sword", controller: "p1", location: NORTH, attachedTo: "squire" },
        { cardId: "trinket", controller: "p1" },
        { cardId: "jarvan", controller: "p1", location: NORTH },
        { cardId: "squire", controller: "p1", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });

  it("\"a friendly gear with [Deploy] here\", \"a gear here\", \"a unit or gear here\"", () => {
    const state = board();
    expect(legalTargets(state, "p1", { type: "gear", controller: "friendly", withKeyword: "deploy", atSource: true }, "jarvan")).toEqual(["banner"]);
    expect(legalTargets(state, "p1", { type: "gear", controller: "friendly", withKeyword: "deploy" }, "jarvan")).toEqual(["banner", "other"]);
    expect(legalTargets(state, "p1", { type: "gear", atSource: true }, "jarvan").sort()).toEqual(["banner", "sword"]);
    expect(legalTargets(state, "p1", { type: "unit", orType: "gear", atSource: true, excludeSource: true }, "jarvan").sort()).toEqual(["banner", "foe", "squire", "sword"]);
    // The gear is its own "here" too: a filter read from the gear itself.
    expect(legalTargets(state, "p1", { type: "unit", controller: "friendly", atSource: true }, "banner").sort()).toEqual(["jarvan", "squire"]);
  });

  it("Condition `friendlyHere`: \"if there is a friendly gear with [Deploy] here\"", () => {
    const state = board();
    const ask = (sourceId: string) =>
      holds(state, { kind: "friendlyHere", cardTypes: ["gear"], withKeyword: "deploy" }, { controller: "p1", sourceId, targets: [] });
    expect(ask("jarvan")).toBe(true);
    expect(ask("trinket")).toBe(false);
    // Any gear: an Equipment attached to a unit here is a gear here (R435.4).
    expect(holds(state, { kind: "friendlyHere", cardTypes: ["gear"], atLeast: 2 }, { controller: "p1", sourceId: "jarvan", targets: [] })).toBe(true);
    expect(holds(state, { kind: "friendlyHere", cardTypes: ["unit", "gear"], atLeast: 4 }, { controller: "p1", sourceId: "jarvan", targets: [] })).toBe(false);
  });

  it("PassiveCondition `friendlyHere`: \"While there's a friendly gear with [Deploy] at my battlefield, I have +1 [M]\"", () => {
    const traveler = (id: string) =>
      unit(id, {
        might: 2,
        abilities: [
          passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "friendlyHere", cardTypes: ["gear"], atLeast: 1, withKeyword: "deploy", atBattlefield: true }),
        ],
      });
    const state = makeState({
      cards: [deployGear("banner"), gear("sword", { tags: ["Equipment"] }), traveler("near"), traveler("far"), traveler("home")],
      permanents: [
        { cardId: "banner", controller: "p1", location: NORTH },
        { cardId: "near", controller: "p1", location: NORTH },
        { cardId: "far", controller: "p1", location: SOUTH },
        { cardId: "sword", controller: "p1", location: SOUTH, attachedTo: "far" },
        { cardId: "home", controller: "p1" },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    expect(mightOf(state, "near")).toBe(3);
    expect(mightOf(state, "far")).toBe(2);
    expect(mightOf(state, "home")).toBe(2);
  });

  it("PassiveCondition `friendlyHere`: \"2 or more other friendly units and/or gear at my battlefield\"", () => {
    const outrider = unit("outrider", {
      might: 3,
      abilities: [
        passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "friendlyHere", cardTypes: ["unit", "gear"], atLeast: 2, atBattlefield: true }),
      ],
    });
    const state = (others: { cardId: string; controller?: "p1" | "p2" }[]): GameState =>
      makeState({
        cards: [outrider, deployGear("banner"), unit("squire"), unit("foe")],
        permanents: [{ cardId: "outrider", controller: "p1", location: NORTH }, ...others.map((o) => ({ ...o, location: NORTH }))],
        battlefields: ["bf-north"],
      });
    expect(mightOf(state([{ cardId: "banner" }, { cardId: "squire" }]), "outrider")).toBe(5);
    expect(mightOf(state([{ cardId: "banner" }]), "outrider")).toBe(3);
    expect(mightOf(state([{ cardId: "banner" }, { cardId: "foe", controller: "p2" }]), "outrider")).toBe(3);
  });
});

describe("\"Opponents must pay … to move one or more units to this battlefield\" (`moveTax`)", () => {
  const field = deployGear("field", [{ kind: "moveTax", cost: cost({ energy: 1, anyPower: 1 }) }]);
  const shove = spellDoing("shove", { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 }, [
    { type: "unit", controller: "friendly" },
    { type: "battlefield" },
  ]);
  const board = (payer: "p1" | "p2", funded: boolean): GameState =>
    turnOf(
      makeState({
        p1: { mainDeck: DECK, ...(payer === "p1" && funded ? { runePool: pool({ energy: 2, universalPower: 2 }) } : {}), hand: payer === "p1" ? ["shove"] : [] },
        p2: { mainDeck: DECK2, ...(payer === "p2" && funded ? { runePool: pool({ energy: 2, universalPower: 2 }) } : {}), hand: payer === "p2" ? ["shove"] : [] },
        cards: [field, shove, unit("r1", { might: 2 }), unit("r2", { might: 2 }), unit("own", { might: 2 }), ...FILLER],
        permanents: [
          { cardId: "field", controller: "p1", location: NORTH },
          { cardId: "r1", controller: "p2" },
          { cardId: "r2", controller: "p2" },
          { cardId: "own", controller: "p1" },
        ],
        battlefields: ["bf-north", "bf-south"],
      }),
      payer,
    );
  const energy = (state: GameState, player: "p1" | "p2") => seatOf(state, player).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);

  it("a Standard Move there is refused unless the opponent can pay, and pays once for the whole move", () => {
    const move: Action = { type: "standardMove", playerId: "p2", cardId: "r1", destination: NORTH };
    expect(reason(board("p2", false), move)).toBe("cannotAffordCost");
    // Elsewhere costs nothing.
    expect(reason(board("p2", false), { ...move, destination: SOUTH })).toBeUndefined();
    const one = take(board("p2", true), move);
    expect(one.state.permanents.r1?.location).toEqual(NORTH);
    expect(energy(one.state, "p2")).toBe(1);
    const both = take(board("p2", true), { ...move, alsoMove: ["r2"] });
    expect(both.state.permanents.r2?.location).toEqual(NORTH);
    expect(energy(both.state, "p2")).toBe(1);
  });

  it("its controller moves there for nothing", () => {
    const done = take(board("p1", false), { type: "standardMove", playerId: "p1", cardId: "own", destination: NORTH });
    expect(done.state.permanents.own?.location).toEqual(NORTH);
  });

  it("a unit an opponent's effect moves there is paid for as it resolves, or stays where it is", () => {
    const cast = (funded: boolean) => settle(take(board("p2", funded), { type: "playSpell", playerId: "p2", cardId: "shove", targets: ["r1", "bf-north"] }));
    const paid = cast(true);
    expect(paid.state.permanents.r1?.location).toEqual(NORTH);
    expect(energy(paid.state, "p2")).toBe(1);
    const broke = cast(false);
    expect(broke.state.permanents.r1?.location).toEqual({ kind: "base", player: "p2" });
  });
});

describe("triggers that watch gear", () => {
  it("\"When a friendly gear at a battlefield dies\"", () => {
    const armorer = unit("armorer", {
      abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "friendly", cardType: "gear", atBattlefield: true }, effect: gainXP(1) }],
    });
    const state = (target: string): GameState =>
      makeState({
        p1: { hand: ["smash"], runePool: RICH },
        cards: [armorer, deployGear("banner"), gear("trinket"), deployGear("theirs"), spellDoing("smash", kill(0), [{ type: "gear" }])],
        permanents: [
          { cardId: "armorer", controller: "p1" },
          { cardId: "banner", controller: "p1", location: NORTH },
          { cardId: "trinket", controller: "p1" },
          { cardId: "theirs", controller: "p2", location: NORTH },
        ],
        battlefields: ["bf-north"],
      });
    const after = (target: string) => xp(settle(take(state(target), { type: "playSpell", playerId: "p1", cardId: "smash", targets: [target] })).state);
    expect(after("banner")).toBe(1);
    expect(after("trinket")).toBe(0);
    expect(after("theirs")).toBe(0);
  });

  it("\"When you play a gear with [Deploy]\": the battlefield it went to is the trigger's \"that battlefield\"", () => {
    const exemplar = unit("exemplar", {
      abilities: [
        {
          kind: "triggered",
          trigger: { on: "unitPlayed", subject: "friendly", cardType: "gear", withKeyword: "deploy" },
          targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
          effect: moveUnit("eventLocation", 0),
        },
      ],
    });
    const state = makeState({
      p1: { hand: ["banner", "trinket"], runePool: RICH },
      cards: [exemplar, deployGear("banner"), gear("trinket"), unit("runner", { might: 2 })],
      permanents: [
        { cardId: "exemplar", controller: "p1" },
        { cardId: "runner", controller: "p1" },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    const plain = playGear(state, "trinket", BASE);
    expect(plain.state.chain).toHaveLength(0);
    const done = settle(playGear(state, "banner", SOUTH));
    expect(done.events.some((e) => e.type === "abilityTriggered" && e.cardId === "exemplar")).toBe(true);
    expect(done.state.permanents.runner?.location).toEqual(SOUTH);
  });
});

describe("\"Your gear with [Deploy] have [Action]\"", () => {
  const paragon = unit("paragon", {
    might: 4,
    abilities: [passive({ target: "self" }, { layer: "ability", op: "handKeyword", keyword: "action", cardType: "gear", withKeyword: "deploy" })],
  });
  const board = (withParagon: boolean, turn: "p1" | "p2"): GameState =>
    turnOf(
      makeState({
        p1: { hand: ["banner", "trinket"], runePool: RICH, mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [paragon, deployGear("banner"), gear("trinket"), unit("runner", { might: 2 }), unit("raider", { might: 2 }), ...FILLER],
        permanents: [
          ...(withParagon ? [{ cardId: "paragon", controller: "p1" as const }] : []),
          { cardId: "runner", controller: "p1" },
          { cardId: "raider", controller: "p2" },
        ],
        battlefields: ["bf-north", "bf-south"],
      }),
      turn,
    );
  const play = (cardId: string, destination: Location): Action => ({ type: "playUnitFromHand", playerId: "p1", cardId, destination });

  it("the grant reaches a [Deploy] gear in hand, and nothing else", () => {
    const state = board(true, "p1");
    expect(keywordsOf(state, "banner")).toContain("action");
    expect(keywordsOf(state, "trinket")).not.toContain("action");
    expect(keywordsOf(board(false, "p1"), "banner")).not.toContain("action");
  });

  it("R806.1.c.1: it may then be played in a showdown, on your own turn", () => {
    const showdown = (withParagon: boolean) => take(board(withParagon, "p1"), { type: "standardMove", playerId: "p1", cardId: "runner", destination: NORTH }).state;
    expect(showdown(true).showdown).not.toBeNull();
    expect(reason(showdown(false), play("banner", SOUTH))).toBe("showdownInProgress");
    expect(reason(showdown(true), play("trinket", BASE))).toBe("showdownInProgress");
    const done = take(showdown(true), play("banner", SOUTH));
    expect(done.state.permanents.banner?.location).toEqual(SOUTH);
    expect(legalActions(showdown(true), "p1").filter((a) => a.type === "playUnitFromHand" && a.cardId === "banner")).toHaveLength(2);
  });

  it("R806.1.b: and in a showdown on the opponent's turn", () => {
    const opened = take(board(true, "p2"), { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH }).state;
    expect(opened.showdown?.focus).toBe("p2");
    const passed = take(opened, { type: "passFocus", playerId: "p2" }).state;
    const done = take(passed, play("banner", NORTH));
    expect(done.state.permanents.banner?.location).toEqual(NORTH);
    // Outside a showdown it is still the opponent's turn: no play.
    expect(reason(board(true, "p2"), play("banner", NORTH))).toBe("wrongTiming");
  });
});

// ---------------------------------------------------------------------------
// 3. The Bomb gear token (R187.12, 2026-10-09)
// ---------------------------------------------------------------------------

describe("the Bomb token", () => {
  it("R187.12: a domainless gear token with [Deploy] and a Deathknell", () => {
    const bomb = tokenCard("bomb", "b");
    expect(bomb).toMatchObject({ name: "Bomb", type: "gear", isToken: true, keywords: ["deploy"] });
    expect(bomb.domains).toBeUndefined();
    expect(bomb.abilities).toHaveLength(1);
    expect(bomb.abilities[0]).toMatchObject({ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" } });
  });

  const maker = (effect: Effect, battlefields: (string | [string, "p1" | "p2"])[]): GameState =>
    makeState({
      p1: { hand: ["satchel"], runePool: RICH },
      cards: [spellDoing("satchel", effect), unit("foe", { might: 3 })],
      permanents: battlefields.length > 0 ? [{ cardId: "foe", controller: "p2", location: NORTH }] : [],
      battlefields,
    });
  /** Answers each place question from `places` in order, noting what was offered. */
  const placing = (places: string[], offered: string[][]) => {
    let asked = 0;
    return (options: Action[], state: GameState): Action | undefined => {
      if (state.pending?.prompt.kind !== "chooseFromRevealed") return undefined;
      offered.push([...state.pending.prompt.legal]);
      const want = places[asked];
      asked += 1;
      return options.find((a) => a.type === "decide" && a.targets?.[0] === want);
    };
  };
  const cast = (state: GameState) => take(state, { type: "playSpell", playerId: "p1", cardId: "satchel" });

  it("\"play a Bomb gear token to a battlefield\": its controller chooses any battlefield, never a base", () => {
    const offered: string[][] = [];
    const done = settle(cast(maker(createToken("bomb"), [["bf-north", "p2"], "bf-south"])), placing(["bf-north"], offered));
    expect(offered).toEqual([["bf-north", "bf-south"]]);
    const bombs = bombsAt(done.state, NORTH);
    expect(bombs).toHaveLength(1);
    expect(bombs[0]).toMatchObject({ controller: "p1", exhausted: false });
    // A gear contests nothing, and it is still there after the cleanup.
    expect(done.state.battlefields["bf-north"]).toMatchObject({ controller: "p2", contestedBy: null });
    expect(done.events.some((e) => e.type === "gearRecalled")).toBe(false);
  });

  it("with one battlefield there is nothing to ask; with none, no Bomb is made", () => {
    const offered: string[][] = [];
    const one = settle(cast(maker(createToken("bomb"), [["bf-north", "p2"]])), placing([], offered));
    expect(offered).toEqual([]);
    expect(bombsAt(one.state, NORTH)).toHaveLength(1);
    const none = settle(cast(maker(createToken("bomb"), [])));
    expect(Object.values(none.state.permanents).filter((p) => none.state.cards[p.cardId]?.name === "Bomb")).toHaveLength(0);
  });

  it("\"three Bomb gear tokens to a single battlefield\": one choice, all three there", () => {
    const offered: string[][] = [];
    const done = settle(cast(maker(createToken("bomb", 3, { together: true }), [["bf-north", "p2"], "bf-south"])), placing(["bf-south"], offered));
    expect(offered).toEqual([["bf-north", "bf-south"]]);
    expect(bombsAt(done.state, SOUTH)).toHaveLength(3);
    expect(bombsAt(done.state, NORTH)).toHaveLength(0);
  });

  it("without `together`, each Bomb is its own choice", () => {
    const offered: string[][] = [];
    const done = settle(cast(maker(createToken("bomb", 3), [["bf-north", "p2"], "bf-south"])), placing(["bf-north", "bf-south", "bf-north"], offered));
    expect(offered).toHaveLength(3);
    expect(bombsAt(done.state, NORTH)).toHaveLength(2);
    expect(bombsAt(done.state, SOUTH)).toHaveLength(1);
  });

  it("a text that names the place (\"here\") puts it there, and makes none in a base", () => {
    const here = (location: Location): GameState =>
      makeState({
        cards: [unit("ziggs", { abilities: [activated([exhaustSelf], createToken("bomb", 1, { to: "sourceLocation" }))] })],
        permanents: [{ cardId: "ziggs", controller: "p1", location }],
        battlefields: [["bf-north", "p1"], "bf-south"],
      });
    const at = settle(take(here(NORTH), { type: "activateAbility", playerId: "p1", sourceId: "ziggs", abilityIndex: 0 }));
    expect(bombsAt(at.state, NORTH)).toHaveLength(1);
    const home = settle(take(here(BASE), { type: "activateAbility", playerId: "p1", sourceId: "ziggs", abilityIndex: 0 }));
    expect(Object.values(home.state.permanents).filter((p) => home.state.cards[p.cardId]?.name === "Bomb")).toHaveLength(0);
  });

  /** p1's b1 and b2 at bf-north, b3 at bf-south; p2's own Bomb and (optionally) a 6-Might unit at bf-north. */
  const armed = (withEnemyUnit: boolean): GameState =>
    turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { hand: ["smash"], runePool: RICH, mainDeck: DECK2 },
        cards: [
          tokenCard("bomb", "b1"),
          tokenCard("bomb", "b2"),
          tokenCard("bomb", "b3"),
          tokenCard("bomb", "eb"),
          unit("ogre", { might: 6 }),
          spellDoing("smash", kill(0), [{ type: "gear" }]),
          ...FILLER,
        ],
        permanents: [
          { cardId: "b1", controller: "p1", location: NORTH },
          { cardId: "b2", controller: "p1", location: NORTH },
          { cardId: "b3", controller: "p1", location: SOUTH },
          { cardId: "eb", controller: "p2", location: NORTH },
          ...(withEnemyUnit ? [{ cardId: "ogre", controller: "p2" as const, location: NORTH }] : []),
        ],
        battlefields: ["bf-north", "bf-south"],
      }),
      "p2",
    );

  it("[Deathknell]: deals 2 to an enemy unit there and kills your other Bombs there, each of which goes off in turn", () => {
    const done = settle(take(armed(true), { type: "playSpell", playerId: "p2", cardId: "smash", targets: ["b1"] }));
    expect(done.state.permanents.ogre?.damage).toBe(4);
    expect(done.state.permanents.b1).toBeUndefined();
    expect(done.state.permanents.b2).toBeUndefined();
    // Elsewhere, or someone else's: untouched.
    expect(done.state.permanents.b3?.location).toEqual(SOUTH);
    expect(done.state.permanents.eb?.location).toEqual(NORTH);
    // R186.1 — a token that leaves the board ceases to exist.
    expect(seatOf(done.state, "p1").trash).toEqual([]);
  });

  it("R355.8: with no enemy unit there to choose, the Deathknell is not put on the chain and the other Bombs stay", () => {
    const done = settle(take(armed(false), { type: "playSpell", playerId: "p2", cardId: "smash", targets: ["b1"] }));
    expect(done.state.permanents.b1).toBeUndefined();
    expect(done.state.permanents.b2?.location).toEqual(NORTH);
    expect(done.events.some((e) => e.type === "abilityDeclined" && e.cardId === "b1")).toBe(true);
  });

  it("an opponent holding where it sits kills it ([Deploy]), and it goes off on their unit", () => {
    const state = turnOf(
      makeState({
        p1: { mainDeck: DECK },
        p2: { mainDeck: DECK2 },
        cards: [tokenCard("bomb", "b1"), unit("holder", { might: 3 }), ...FILLER],
        permanents: [
          { cardId: "b1", controller: "p1", location: NORTH },
          { cardId: "holder", controller: "p2", location: NORTH },
        ],
        battlefields: [["bf-north", "p2"]],
      }),
      "p1",
    );
    const done = endTurn(state, "p1");
    expect(done.state.permanents.b1).toBeUndefined();
    expect(done.state.permanents.holder?.damage).toBe(2);
  });

  it("a played Bomb is \"a gear with [Deploy]\" played: the watcher gets the battlefield it went to", () => {
    const exemplar = unit("exemplar", {
      abilities: [
        {
          kind: "triggered",
          trigger: { on: "unitPlayed", subject: "friendly", cardType: "gear", withKeyword: "deploy" },
          targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
          effect: moveUnit("eventLocation", 0),
        },
      ],
    });
    const state = makeState({
      p1: { hand: ["satchel"], runePool: RICH },
      cards: [exemplar, spellDoing("satchel", createToken("bomb")), unit("runner", { might: 2 })],
      permanents: [
        { cardId: "exemplar", controller: "p1" },
        { cardId: "runner", controller: "p1" },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "satchel" }), (options, s) =>
      s.pending?.prompt.kind === "chooseFromRevealed" ? options.find((a) => a.type === "decide" && a.targets?.[0] === "bf-south") : undefined,
    );
    expect(bombsAt(done.state, SOUTH)).toHaveLength(1);
    expect(done.state.permanents.runner?.location).toEqual(SOUTH);
  });
});

// ---------------------------------------------------------------------------
// 4. Gear leaving the board, and dying
// ---------------------------------------------------------------------------

describe("\"when this leaves the board\" on a gear", () => {
  const anvil = gear("anvil", {
    abilities: [
      { kind: "triggered", trigger: { on: "leftBoard", subject: "self" }, effect: gainXP(1) },
      activated([exhaustSelf], { op: "killSelf" }),
    ],
  });
  const board = (hand: string[], extra: CardInstance[] = []): GameState =>
    makeState({
      p1: { hand, runePool: RICH, mainDeck: DECK },
      cards: [
        anvil,
        spellDoing("smash", kill(0), [{ type: "gear" }]),
        spellDoing("bounce", returnToHand(0), [{ type: "gear" }]),
        spellDoing("exile", banish(0), [{ type: "gear" }]),
        ...extra,
        ...FILLER,
      ],
      permanents: [{ cardId: "anvil", controller: "p1" }],
      battlefields: ["bf-north"],
    });
  const after = (spell: string) => settle(take(board([spell]), { type: "playSpell", playerId: "p1", cardId: spell, targets: ["anvil"] }));

  it("fires when it is killed", () => {
    const done = after("smash");
    expect(seatOf(done.state, "p1").trash).toContain("anvil");
    expect(xp(done.state)).toBe(1);
  });
  it("fires when it is returned to hand", () => {
    const done = after("bounce");
    expect(seatOf(done.state, "p1").hand).toContain("anvil");
    expect(done.events.filter((e) => e.type === "leftBoard")).toHaveLength(1);
    expect(xp(done.state)).toBe(1);
  });
  it("fires when it is banished", () => {
    const done = after("exile");
    expect(seatOf(done.state, "p1").banished).toContain("anvil");
    expect(xp(done.state)).toBe(1);
  });
  it("fires once when its own ability kills it", () => {
    const done = settle(take(board([]), { type: "activateAbility", playerId: "p1", sourceId: "anvil", abilityIndex: 1 }));
    expect(done.state.permanents.anvil).toBeUndefined();
    expect(xp(done.state)).toBe(1);
  });
  it("fires when it is returned to hand as a cost", () => {
    const smith = unit("smith", { might: 2, abilities: [additionalCost(chosenCost("returnToHand", { type: "gear", controller: "friendly" }))] });
    const done = settle(
      take(board(["smith"], [smith]), { type: "playUnitFromHand", playerId: "p1", cardId: "smith", payOptional: true, costChoices: [["anvil"]] }),
    );
    expect(seatOf(done.state, "p1").hand).toContain("anvil");
    expect(xp(done.state)).toBe(1);
  });
  it("a gear with no such text reports nothing", () => {
    const plain = makeState({
      p1: { hand: ["bounce"], runePool: RICH },
      cards: [gear("trinket"), spellDoing("bounce", returnToHand(0), [{ type: "gear" }])],
      permanents: [{ cardId: "trinket", controller: "p1" }],
    });
    const done = settle(take(plain, { type: "playSpell", playerId: "p1", cardId: "bounce", targets: ["trinket"] }));
    expect(done.events.some((e) => e.type === "leftBoard")).toBe(false);
  });
});

describe("\"a friendly unit or gear died this turn\"", () => {
  const animus = unit("animus", { might: 2, abilities: [entersReady({ kind: "friendlyDiedThisTurn", orGear: true })] });
  const board = (): GameState =>
    makeState({
      p1: { hand: ["animus", "smash", "axe"], runePool: RICH },
      cards: [
        animus,
        deployGear("banner"),
        deployGear("theirs"),
        unit("pawn", { might: 1 }),
        spellDoing("smash", kill(0), [{ type: "gear" }]),
        spellDoing("axe", kill(0), [{ type: "unit" }]),
      ],
      permanents: [
        { cardId: "banner", controller: "p1", location: NORTH },
        { cardId: "theirs", controller: "p2", location: NORTH },
        { cardId: "pawn", controller: "p1" },
      ],
      battlefields: ["bf-north"],
    });
  const entersExhausted = (state: GameState) => settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "animus", destination: BASE })).state.permanents.animus?.exhausted;
  const killing = (spell: string, target: string) => settle(take(board(), { type: "playSpell", playerId: "p1", cardId: spell, targets: [target] })).state;

  it("nothing has died: it enters exhausted", () => {
    expect(entersExhausted(board())).toBe(true);
  });
  it("a friendly gear died: it enters ready", () => {
    const state = killing("smash", "banner");
    expect(holds(state, { kind: "friendlyDiedThisTurn", orGear: true }, { controller: "p1", sourceId: "animus", targets: [] })).toBe(true);
    // Without `orGear` the question is about units only.
    expect(holds(state, { kind: "friendlyDiedThisTurn" }, { controller: "p1", sourceId: "animus", targets: [] })).toBe(false);
    expect(holds(state, { kind: "unitDiedThisTurn" }, { controller: "p1", sourceId: "animus", targets: [] })).toBe(false);
    expect(entersExhausted(state)).toBe(false);
  });
  it("a friendly unit died: it enters ready", () => {
    expect(entersExhausted(killing("axe", "pawn"))).toBe(false);
  });
  it("an enemy gear died: it enters exhausted", () => {
    expect(entersExhausted(killing("smash", "theirs"))).toBe(true);
  });
});

describe("gear as a cost", () => {
  it("\"kill a friendly unit or gear as an additional cost\": a gear at a battlefield may pay it", () => {
    const swimmer = unit("swimmer", { might: 3, abilities: [additionalCost(chosenCost("kill", { type: "unit", orType: "gear", controller: "friendly" }))] });
    const state = makeState({
      p1: { hand: ["swimmer"], runePool: RICH },
      cards: [swimmer, deployGear("banner"), unit("pawn", { might: 1 }), deployGear("theirs")],
      permanents: [
        { cardId: "banner", controller: "p1", location: NORTH },
        { cardId: "pawn", controller: "p1" },
        { cardId: "theirs", controller: "p2", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    const paying = legalActions(state, "p1").filter((a) => a.type === "playUnitFromHand" && a.cardId === "swimmer" && a.payOptional === true);
    expect([...new Set(paying.map((a) => (a.type === "playUnitFromHand" ? a.costChoices?.[0]?.[0] : undefined)))].sort()).toEqual(["banner", "pawn"]);
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "swimmer", destination: BASE, payOptional: true, costChoices: [["banner"]] }));
    expect(seatOf(done.state, "p1").trash).toContain("banner");
    expect(done.state.permanents.swimmer).toMatchObject({ paidAdditionalCost: true, paidWith: ["banner"] });
  });

  it("\"Kill a friendly gear, [E]:\" as the cost of an activated ability", () => {
    const twirl = gear("twirl", {
      abilities: [activated([chosenCost("kill", { type: "gear", controller: "friendly", excludeSource: true }), exhaustSelf], createToken("recruit", 1, { to: "base" }))],
    });
    const state = makeState({
      cards: [twirl, deployGear("banner")],
      permanents: [
        { cardId: "twirl", controller: "p1" },
        { cardId: "banner", controller: "p1", location: NORTH },
      ],
      battlefields: ["bf-north"],
    });
    const offers = legalActions(state, "p1").filter((a) => a.type === "activateAbility" && a.sourceId === "twirl");
    expect(offers.map((a) => (a.type === "activateAbility" ? a.costChoices : undefined))).toEqual([[["banner"]]]);
    const done = settle(take(state, offers[0]!));
    expect(seatOf(done.state, "p1").trash).toContain("banner");
    expect(Object.values(done.state.permanents).some((p) => done.state.cards[p.cardId]?.name === "Recruit")).toBe(true);
  });

  it("\"return a friendly gear to its owner's hand as an additional cost\": its Energy cost is readable afterwards", () => {
    const forge = unit("forge", {
      might: 4,
      abilities: [
        additionalCost(chosenCost("returnToHand", { type: "gear", controller: "friendly" })),
        {
          kind: "triggered",
          trigger: { on: "unitPlayed", subject: "self" },
          requires: { kind: "paidAdditionalCost" },
          effect: { op: "onSource", effect: { op: "modifyMight", energyCostOfPaid: true, duration: "thisTurn", targetIndex: 0 } },
        },
      ],
    });
    const state = makeState({
      p1: { hand: ["forge"], runePool: RICH },
      cards: [forge, deployGear("relic", [], { cost: cost({ energy: 3 }) })],
      permanents: [{ cardId: "relic", controller: "p1", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const paid = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "forge", destination: BASE, payOptional: true, costChoices: [["relic"]] }));
    expect(seatOf(paid.state, "p1").hand).toContain("relic");
    expect(paid.state.permanents.forge?.paidWith).toEqual(["relic"]);
    expect(mightOf(paid.state, "forge")).toBe(7);
    const unpaid = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "forge", destination: BASE }));
    expect(unpaid.state.permanents.relic?.location).toEqual(NORTH);
    expect(mightOf(unpaid.state, "forge")).toBe(4);
  });

  it("\"…as an additional cost to play me. If you do, I cost [2] less\"", () => {
    const squadron = unit("squadron", {
      might: 4,
      cost: cost({ energy: 5 }),
      abilities: [additionalCost({ kind: "chosen", does: "returnToHand", from: { type: "gear", controller: "friendly" }, count: 1, reducePlayCost: { energy: 2 } })],
    });
    const state = makeState({
      p1: { hand: ["squadron"], runePool: pool({ energy: 3 }) },
      cards: [squadron, deployGear("relic")],
      permanents: [{ cardId: "relic", controller: "p1", location: NORTH }],
      battlefields: ["bf-north"],
    });
    expect(reason(state, { type: "playUnitFromHand", playerId: "p1", cardId: "squadron", destination: BASE })).toBe("cannotAffordCost");
    const done = take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "squadron", destination: BASE, payOptional: true, costChoices: [["relic"]] });
    expect(done.state.permanents.squadron?.location).toEqual(BASE);
    expect(seatOf(done.state, "p1").hand).toEqual(["relic"]);
  });
});

// ---------------------------------------------------------------------------
// 5. A short soak: random games with [Deploy] gear, Bombs and gear movers
//    shuffled into two real decks, held to the board invariants throughout.
// ---------------------------------------------------------------------------

describe("random games with gear at battlefields", () => {
  const energy = (n: number) => cost({ energy: n });
  /** What each seat gets two of, in place of the top of its own list. */
  const extras = (seat: "p1" | "p2"): CardInstance[] => {
    const kinds: ((cardId: string) => CardInstance)[] = [
      (cardId) =>
        deployGear(cardId, [passive({ target: "friendlyUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword: "assault" })], { name: "Test Banner", cost: energy(1) }),
      (cardId) =>
        deployGear(cardId, [passive({ target: "friendlyUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword: "ganking" })], { name: "Test Portal", cost: energy(1) }),
      (cardId) => deployGear(cardId, [{ kind: "triggerEcho", on: "deathknellHere" }], { name: "Test Amplifier", cost: energy(1) }),
      (cardId) => deployGear(cardId, [{ kind: "moveTax", cost: cost({ energy: 1 }) }], { name: "Test Field", cost: energy(1) }),
      (cardId) =>
        deployGear(
          cardId,
          [
            {
              kind: "triggered",
              trigger: { on: "phaseBegan", phase: "ending", subject: "controller" },
              requires: { kind: "controlsSourceBattlefield" },
              effect: createToken("gold"),
            },
            {
              kind: "triggered",
              trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
              optional: true,
              effect: { op: "onSource", effect: returnToHand(0) },
            },
          ],
          { name: "Test Extractor", cost: energy(1) },
        ),
      (cardId) =>
        deployGear(
          cardId,
          [
            { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: draw(1) },
            { kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, effect: draw(1) },
          ],
          { name: "Test Ball", cost: energy(1), keywords: ["deploy", "ganking"] },
        ),
      (cardId) =>
        gear(cardId, {
          name: "Test Anvil",
          cost: energy(1),
          abilities: [
            { kind: "triggered", trigger: { on: "leftBoard", subject: "self" }, effect: gainXP(1) },
            activated([exhaustSelf], { op: "killSelf" }),
          ],
        }),
      (cardId) =>
        unit(cardId, {
          name: "Test Sapper",
          might: 1,
          cost: energy(1),
          abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: createToken("bomb") }],
        }),
      (cardId) =>
        unit(cardId, {
          name: "Test Smith",
          might: 2,
          cost: energy(1),
          abilities: [additionalCost(chosenCost("returnToHand", { type: "gear", controller: "friendly" }))],
        }),
      (cardId) => ({ ...spellDoing(cardId, createToken("bomb", 3, { together: true })), name: "Test Minefield", cost: energy(2) }),
      (cardId) => ({
        ...spellDoing(cardId, { op: "moveGear", targetIndex: 0, atTargetIndex: 1 }, [
          { type: "gear", controller: "friendly", withKeyword: "deploy" },
          { type: "battlefield", notLocationOf: 0 },
        ]),
        name: "Test Command",
        cost: energy(1),
      }),
      (cardId) => ({ ...spellDoing(cardId, kill(0), [{ type: "gear" }]), name: "Test Smash", cost: energy(1), keywords: ["action"] }),
    ];
    return kinds.flatMap((make, at) => [make(`${seat}-rad-${at}-1`), make(`${seat}-rad-${at}-2`)]);
  };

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

  /** A real game (two of the built-in lists), with the test cards shuffled into each Main Deck. */
  function seeded(seed: number): GameState {
    const started = startGame(matchup({ seed }));
    if (!started.ok) throw new Error(`setup failed: ${JSON.stringify(started.errors)}`);
    let state = started.state;
    const rand = lcg(seed * 7919 + 1);
    for (const seat of ["p1", "p2"] as const) {
      const added = extras(seat);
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

  it("plays them out with no illegal offer, stuck board or broken invariant, and gear does reach battlefields", () => {
    const seen = { deployed: 0, bombs: 0, moved: 0, bombDeaths: 0, heldKills: 0, left: 0 };
    for (let seed = 1; seed <= 10; seed += 1) {
      let state = seeded(seed);
      const rand = lcg(seed);
      for (let steps = 0; state.winner === null && steps < 2500; steps += 1) {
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
          const card = "cardId" in event ? state.cards[event.cardId] : undefined;
          if (event.type === "unitPlayed" && card?.type === "gear" && card.keywords.includes("deploy") && event.location?.kind === "battlefield") seen.deployed += 1;
          if (event.type === "tokenCreated" && event.token === "bomb") seen.bombs += 1;
          if (event.type === "unitMoved" && event.gear === true) seen.moved += 1;
          if (event.type === "unitKilled" && card?.name === "Bomb") seen.bombDeaths += 1;
          if (event.type === "abilityTriggered" && card?.type === "gear" && card.keywords.includes("deploy") && before.permanents[event.cardId] !== undefined) seen.heldKills += 1;
          if (event.type === "leftBoard") seen.left += 1;
        }
        for (const [cardId, permanent] of Object.entries(state.permanents)) {
          const card = state.cards[cardId];
          if (card?.type !== "gear") continue;
          // A non-unit gear never wears a designation and is never dealt combat damage.
          if (permanent.designation !== undefined) throw new Error(`seed ${seed}: gear ${cardId} was designated`);
          if (permanent.damage > 0) throw new Error(`seed ${seed}: gear ${cardId} carries damage`);
          // R830.1.b — a [Deploy] gear is played, created and moved only to battlefields.
          if (card.keywords.includes("deploy") && permanent.location.kind !== "battlefield") {
            throw new Error(`seed ${seed}: [Deploy] gear ${cardId} is in a base`);
          }
        }
      }
    }
    expect(seen.moved).toBeGreaterThan(0);
    expect(seen.deployed).toBeGreaterThan(10);
    expect(seen.bombs).toBeGreaterThan(5);
    expect(seen.bombDeaths).toBeGreaterThan(0);
    expect(seen.heldKills).toBeGreaterThan(0);
  }, 300_000);
});
