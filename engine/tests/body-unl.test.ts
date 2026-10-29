import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { activated, dealDamage, gainXP } from "../src/builders.js";
import { legalTargets } from "../src/decisions.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, keywordsOf, mightOf, movementRestricted } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as body from "../src/decks/body-unl.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 30, power: { body: 9 }, universalPower: 9 });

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

const naming = (...ids: CardId[]) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && ids.every((id) => a.targets?.includes(id)));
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
const activate = (state: GameState, sourceId: string, abilityIndex: number, extra: Partial<Extract<Action, { type: "activateAbility" }>> = {}) =>
  take(state, { type: "activateAbility", playerId: "p1", sourceId, abilityIndex, ...extra });
const move = (state: GameState, cardId: string, destination: Location = NORTH) =>
  take(state, { type: "standardMove", playerId: "p1", cardId, destination });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = []): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }],
});
const withXP = (state: GameState, xp: number): GameState => ({
  ...state,
  players: { ...state.players, p1: { ...seatOf(state, "p1"), xp } },
});
const energyOf = (state: GameState): number =>
  seatOf(state, "p1").runePool.buckets.reduce((sum, bucket) => sum + bucket.energy, 0);

// ---------------------------------------------------------------------------
// Keywords, [Hunt], [Level].
// ---------------------------------------------------------------------------

describe("keyword units", () => {
  it("Towering Combatant has [Shield 2] and [Tank]; Voracious Gromp [Hunt 3]; Arachnoid Horror [Hunt 2]", () => {
    const state = makeState({
      cards: [as(body.toweringCombatant, "tc"), as(body.voraciousGromp, "vg"), as(body.arachnoidHorror, "ah")],
      permanents: [{ cardId: "tc" }, { cardId: "vg" }, { cardId: "ah" }],
    });
    expect(keywordsOf(state, "tc")).toEqual(expect.arrayContaining(["shield", "tank"]));
    expect(characteristicsOf(state, "tc").shield).toBe(2);
    expect(characteristicsOf(state, "vg").hunt).toBe(3);
    expect(characteristicsOf(state, "ah").hunt).toBe(2);
  });

  it("Gemhand Hunter has +1 [M] at 6 XP; Targonian Visionary +4 [M] at 11", () => {
    const base = makeState({
      cards: [as(body.gemhandHunter, "gh"), as(body.targonianVisionary, "tv")],
      permanents: [{ cardId: "gh" }, { cardId: "tv" }],
    });
    expect(mightOf(withXP(base, 5), "gh")).toBe(2);
    expect(mightOf(withXP(base, 6), "gh")).toBe(3);
    expect(mightOf(withXP(base, 10), "tv")).toBe(6);
    expect(mightOf(withXP(base, 11), "tv")).toBe(10);
    expect(keywordsOf(base, "gh")).toContain("hunt");
  });
});

describe("Demacian Diplomat", () => {
  it("gains 1 XP when played", () => {
    const state = makeState({ p1: { hand: ["dd"], runePool: RICH }, cards: [as(body.demacianDiplomat, "dd")] });
    expect(seatOf(settle(playUnit(state, "dd")).state, "p1").xp).toBe(1);
  });
});

describe("Crowd Favorite", () => {
  it("spends 2 XP to buff itself", () => {
    const state = withXP(makeState({ cards: [as(body.crowdFavorite, "cf")], permanents: [{ cardId: "cf" }] }), 2);
    const done = settle(activate(state, "cf", 0)).state;
    expect(done.permanents.cf?.buffed).toBe(true);
    expect(mightOf(done, "cf")).toBe(4);
    expect(seatOf(done, "p1").xp).toBe(0);
  });
  it("can't be activated without 2 XP", () => {
    const state = withXP(makeState({ cards: [as(body.crowdFavorite, "cf")], permanents: [{ cardId: "cf" }] }), 1);
    expect(applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "cf", abilityIndex: 0 }).ok).toBe(false);
  });
});

describe("Wily Newtfish (gained XP this turn)", () => {
  it("has +1 [M] and [Ganking] once you've gained XP this turn", () => {
    const state = makeState({
      p1: { hand: ["dd"], runePool: RICH },
      cards: [as(body.wilyNewtfish, "wn"), as(body.demacianDiplomat, "dd")],
      permanents: [{ cardId: "wn" }],
    });
    expect(mightOf(state, "wn")).toBe(4);
    expect(keywordsOf(state, "wn")).not.toContain("ganking");
    const done = settle(playUnit(state, "dd")).state;
    expect(mightOf(done, "wn")).toBe(5);
    expect(keywordsOf(done, "wn")).toContain("ganking");
  });
  it("only counts XP gained, not XP held", () => {
    const state = withXP(makeState({ cards: [as(body.wilyNewtfish, "wn")], permanents: [{ cardId: "wn" }] }), 9);
    expect(mightOf(state, "wn")).toBe(4);
    const gained = execute(state, gainXP(1), { controller: "p1", sourceId: "x", targets: [] }).state;
    expect(mightOf(gained, "wn")).toBe(5);
  });
});

describe("Determined Sentry", () => {
  it("can't move to base, but can move elsewhere", () => {
    const state = makeState({
      cards: [as(body.determinedSentry, "ds")],
      permanents: [{ cardId: "ds", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(movementRestricted(state, "ds", BASE)).toBe(true);
    expect(movementRestricted(state, "ds", SOUTH)).toBe(false);
    expect(applyAction(state, { type: "standardMove", playerId: "p1", cardId: "ds", destination: BASE }).ok).toBe(false);
  });
});

describe("Nilah, Joyful Ascetic", () => {
  it("has [Accelerate] and [Ganking], and gains 1 XP when she moves", () => {
    const state = makeState({ cards: [as(body.nilahJoyfulAscetic, "ni")], permanents: [{ cardId: "ni" }], battlefields: ["bf-north"] });
    expect(keywordsOf(state, "ni")).toEqual(expect.arrayContaining(["accelerate", "ganking"]));
    const done = settle(move(state, "ni")).state;
    expect(seatOf(done, "p1").xp).toBe(1);
  });
});

describe("Concentrate", () => {
  const board = (xp: number, energy: number) =>
    withXP(
      makeState({
        p1: { hand: ["co"], mainDeck: ["d1", "d2"], runePool: pool({ energy }) },
        cards: [as(body.concentrate, "co"), unit("d1"), unit("d2")],
      }),
      xp,
    );
  it("draws 2 for [5]", () => {
    expect(applyAction(board(0, 4), { type: "playSpell", playerId: "p1", cardId: "co" }).ok).toBe(false);
    expect(seatOf(settle(play(board(0, 5), "co")).state, "p1").hand).toEqual(["d1", "d2"]);
  });
  it("[Level 6] costs [2] less; [Level 11] costs [4] less instead", () => {
    expect(applyAction(board(6, 2), { type: "playSpell", playerId: "p1", cardId: "co" }).ok).toBe(false);
    expect(seatOf(settle(play(board(6, 3), "co")).state, "p1").hand).toHaveLength(2);
    expect(applyAction(board(11, 0), { type: "playSpell", playerId: "p1", cardId: "co" }).ok).toBe(false);
    expect(seatOf(settle(play(board(11, 1), "co")).state, "p1").hand).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Resources and readying.
// ---------------------------------------------------------------------------

describe("Dragonsoul Sage", () => {
  it("exhausts to add [1]", () => {
    const state = makeState({ cards: [as(body.dragonsoulSage, "sage")], permanents: [{ cardId: "sage" }] });
    const done = settle(activate(state, "sage", 0)).state;
    expect(energyOf(done)).toBe(1);
    expect(done.permanents.sage?.exhausted).toBe(true);
  });
});

describe("Gentle Gemdragon (unitPlayed by tag)", () => {
  const runes = (state: GameState): GameState => ({
    ...state,
    players: { ...state.players, p1: { ...seatOf(state, "p1"), runes: ["r1", "r2", "r3"] } },
    runes: {
      r1: { cardId: "r1", domain: "body", exhausted: true },
      r2: { cardId: "r2", domain: "body", exhausted: true },
      r3: { cardId: "r3", domain: "body", exhausted: true },
    },
  });
  const readied = (state: GameState) => Object.values(state.runes).filter((r) => !r.exhausted).length;

  it("readies up to 2 runes when played", () => {
    const state = runes(makeState({ p1: { hand: ["gg"], runePool: RICH }, cards: [as(body.gentleGemdragon, "gg")] }));
    expect(readied(settle(playUnit(state, "gg")).state)).toBe(2);
  });
  it("and when another Dragon is played, but not another unit", () => {
    const state = runes(
      makeState({
        p1: { hand: ["drake", "plain"], runePool: RICH },
        cards: [as(body.gentleGemdragon, "gg"), unit("drake", { tags: ["Dragon"] }), unit("plain")],
        permanents: [{ cardId: "gg" }],
      }),
    );
    expect(readied(settle(playUnit(state, "plain")).state)).toBe(0);
    expect(readied(settle(playUnit(state, "drake")).state)).toBe(2);
  });
});

describe("Blood Rose", () => {
  it("when you play a unit, you may pay [1] to gain 1 XP", () => {
    const state = makeState({
      p1: { hand: ["plain"], runePool: pool({ energy: 1 }) },
      cards: [as(body.bloodRose, "br"), unit("plain")],
      permanents: [{ cardId: "br" }],
    });
    const done = settle(playUnit(state, "plain"), yes).state;
    expect(seatOf(done, "p1").xp).toBe(1);
    expect(energyOf(done)).toBe(0);
  });
  it("spends 3 XP and exhausts to ready a unit", () => {
    const state = withXP(
      makeState({
        cards: [as(body.bloodRose, "br"), unit("tired")],
        permanents: [{ cardId: "br" }, { cardId: "tired", exhausted: true }],
      }),
      3,
    );
    const done = settle(activate(state, "br", 1, { targets: ["tired"] })).state;
    expect(done.permanents.tired?.exhausted).toBe(false);
    expect(done.permanents.br?.exhausted).toBe(true);
    expect(seatOf(done, "p1").xp).toBe(0);
  });
});

describe("Hunter's Machete", () => {
  it("[Equip] [Body]: attaches, giving +2 [M] and [Hunt]", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(body.huntersMachete, "hm"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "hm" }, { cardId: "ally" }],
    });
    const done = settle(activate(state, "hm", 0, { targets: ["ally"] })).state;
    expect(done.permanents.hm?.attachedTo).toBe("ally");
    expect(mightOf(done, "ally")).toBe(4);
    expect(keywordsOf(done, "ally")).toContain("hunt");
  });
});

// ---------------------------------------------------------------------------
// Combat and moving.
// ---------------------------------------------------------------------------

describe("Grim Resolve", () => {
  it("gives +3 [M] this turn, and 2 XP when that unit wins a combat", () => {
    const state = makeState({
      p1: { hand: ["gr"], runePool: RICH },
      cards: [as(body.grimResolve, "gr"), unit("ally", { might: 2 }), unit("foe", { might: 3 })],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const buffed = settle(play(state, "gr", { targets: ["ally"] })).state;
    expect(mightOf(buffed, "ally")).toBe(5);
    expect(seatOf(buffed, "p1").xp).toBe(0);
    const done = settle(move(buffed, "ally")).state;
    expect(done.permanents.foe).toBeUndefined();
    expect(seatOf(done, "p1").xp).toBe(2);
  });
});

describe("Imposing Challenger", () => {
  const board = () =>
    makeState({
      cards: [as(body.imposingChallenger, "ic"), unit("weak", { might: 2 }), unit("strong", { might: 6 })],
      permanents: [
        { cardId: "ic" },
        { cardId: "weak", controller: "p2", location: NORTH },
        { cardId: "strong", controller: "p2", location: SOUTH },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
  it("when it moves, may move a weaker enemy unit there to a different battlefield", () => {
    const done = settle(move(board(), "ic"), naming("weak", "bf-south")).state;
    expect(done.permanents.weak?.location).toEqual(SOUTH);
  });
  it("a unit with as much Might or more can't be chosen", () => {
    const state = board();
    const moved = { ...state, permanents: { ...state.permanents, ic: { ...state.permanents.ic!, location: SOUTH } } };
    expect(legalTargets(moved, "p1", { type: "unit", controller: "enemy", atSource: true, weakerThanSource: true }, "ic")).toEqual([]);
  });
});

describe("Call to Battle (playerMovesOwnUnit)", () => {
  it("moves your unit to your battlefield, then the opponent moves one of theirs there", () => {
    const state = makeState({
      p1: { hand: ["cb"], runePool: RICH },
      cards: [as(body.callToBattle, "cb"), unit("ally", { might: 3 }), unit("guard", { might: 3 }), unit("foe1", { might: 1 }), unit("foe2", { might: 1 })],
      // A guard holds the battlefield: an empty one is no longer controlled (R190).
      permanents: [{ cardId: "ally" }, { cardId: "guard", location: NORTH }, { cardId: "foe1", controller: "p2" }, { cardId: "foe2", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(play(state, "cb", { targets: ["ally", "bf-north", "p2"] }), naming("foe2"));
    const moves = done.events.filter((e) => e.type === "unitMoved").map((e) => (e as { cardId: string }).cardId);
    expect(moves).toEqual(["ally", "foe2"]);
    expect(done.state.permanents.foe1?.location).toEqual(P2_BASE);
  });
});

describe("Stare Down (sendWeakerEnemiesHome)", () => {
  it("sends enemy units there with less Might than the chosen unit to base, and gains 1 XP", () => {
    const state = makeState({
      p1: { hand: ["sd"], runePool: RICH },
      cards: [as(body.stareDown, "sd"), unit("big", { might: 4 }), unit("weak", { might: 3 }), unit("equal", { might: 4 })],
      permanents: [
        { cardId: "big" },
        { cardId: "weak", controller: "p2", location: NORTH },
        { cardId: "equal", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(play(state, "sd", { targets: ["big", "bf-north"] })).state;
    expect(done.permanents.weak?.location).toEqual(P2_BASE);
    expect(done.permanents.equal?.location).toEqual(NORTH);
    expect(seatOf(done, "p1").xp).toBe(1);
  });
});

describe("Clash of Giants", () => {
  it("two chosen units deal their Mights to each other", () => {
    const state = makeState({
      p1: { hand: ["cg"], runePool: RICH },
      cards: [as(body.clashOfGiants, "cg"), unit("a", { might: 3 }), unit("b", { might: 5 })],
      permanents: [{ cardId: "a" }, { cardId: "b", controller: "p2" }],
    });
    const done = settle(play(state, "cg", { targets: ["a", "b"] })).state;
    expect(done.permanents.a).toBeUndefined();
    expect(done.permanents.b?.damage).toBe(3);
  });
  it("the two units are different units", () => {
    const state = makeState({
      p1: { hand: ["cg"], runePool: RICH },
      cards: [as(body.clashOfGiants, "cg"), unit("a", { might: 3 }), unit("b", { might: 5 })],
      permanents: [{ cardId: "a" }, { cardId: "b", controller: "p2" }],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "cg", targets: ["a", "a"] }).ok).toBe(false);
  });
});

describe("Elder Dragon", () => {
  it("any amount of your damage kills enemy units (R142.4.c), not your own", () => {
    const state = makeState({
      p1: { hand: ["zap", "zap2"], runePool: RICH },
      cards: [
        as(body.elderDragon, "ed"),
        unit("foe", { might: 8 }),
        unit("ally", { might: 8 }),
        spellDoing("zap", dealDamage(1, 0), [{ type: "unit" }]),
        spellDoing("zap2", dealDamage(1, 0), [{ type: "unit" }]),
      ],
      permanents: [{ cardId: "ed" }, { cardId: "foe", controller: "p2" }, { cardId: "ally" }],
    });
    const hitFoe = settle(play(state, "zap", { targets: ["foe"] })).state;
    expect(hitFoe.permanents.foe).toBeUndefined();
    const hitAlly = settle(play(state, "zap2", { targets: ["ally"] })).state;
    expect(hitAlly.permanents.ally?.damage).toBe(1);
  });

  it("an opponent's damage is not yours", () => {
    const state = makeState({
      cards: [as(body.elderDragon, "ed"), unit("foe", { might: 8 })],
      permanents: [{ cardId: "ed" }, { cardId: "foe", controller: "p2" }],
    });
    const hit = execute(state, dealDamage(1, 0), { controller: "p2", sourceId: "x", targets: ["foe"] }).state;
    const zapped = settle({ state: { ...hit, chain: [], priority: null }, events: [] }).state;
    expect(zapped.permanents.foe?.damage).toBe(1);
  });

  it("a unit banished and played again is a new object: your earlier damage is no longer marked on it (R142.4.c)", () => {
    // Your damage lands before the Dragon is out, so the unit lives with it.
    const before = makeState({
      cards: [as(body.elderDragon, "ed"), unit("foe", { might: 8 })],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const marked = execute(before, dealDamage(1, 0), { controller: "p1", sourceId: "x", targets: ["foe"] }).state;
    expect(marked.permanents.foe?.damagedBy).toEqual(["p1"]);
    // Banished, then played to the same location by its owner.
    const replayed = execute(marked, { op: "banishThenPlay", targetIndex: 0 }, { controller: "p1", sourceId: "x", targets: ["foe"] }).state;
    expect(replayed.permanents.foe?.damage).toBe(0);
    expect(replayed.permanents.foe?.damagedBy).toBeUndefined();
    // The Dragon arrives; someone else's damage is not yours, and the old
    // record must not make it so.
    const withDragon: GameState = {
      ...replayed,
      permanents: { ...replayed.permanents, ed: { cardId: "ed", controller: "p1", exhausted: false, location: { kind: "base", player: "p1" }, damage: 0 } },
    };
    const hit = execute(withDragon, dealDamage(1, 0), { controller: "p2", sourceId: "x", targets: ["foe"] }).state;
    const settled = settle({ state: { ...hit, chain: [], priority: null }, events: [] }).state;
    expect(settled.permanents.foe?.damage).toBe(1);
  });

  it("kills a combat opponent with one point", () => {
    const state = makeState({
      cards: [as(body.elderDragon, "ed"), unit("foe1", { might: 9 }), unit("foe2", { might: 9 })],
      permanents: [{ cardId: "ed" }, { cardId: "foe1", controller: "p2", location: NORTH }, { cardId: "foe2", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    // 10 Might against two 9s: one point each is lethal, so both die.
    const done = settle(move(state, "ed")).state;
    expect(done.permanents.foe1).toBeUndefined();
    expect(done.permanents.foe2).toBeUndefined();
  });

  it("when played, deals 1 to up to one enemy unit at each location (damageOnePerLocation)", () => {
    const state = makeState({
      p1: { hand: ["ed"], runePool: RICH },
      cards: [
        as(body.elderDragon, "ed"),
        unit("n1", { might: 5 }),
        unit("n2", { might: 5 }),
        unit("s1", { might: 5 }),
        unit("b1", { might: 5 }),
        unit("mine", { might: 5 }),
      ],
      permanents: [
        { cardId: "n1", controller: "p2", location: NORTH },
        { cardId: "n2", controller: "p2", location: NORTH },
        { cardId: "s1", controller: "p2", location: SOUTH },
        { cardId: "b1", controller: "p2" },
        { cardId: "mine" },
      ],
      battlefields: [["bf-north", "p2"], ["bf-south", "p2"]],
    });
    const done = settle(playUnit(state, "ed"), naming("n2")).state;
    const alive = ["n1", "n2", "s1", "b1"].filter((id) => done.permanents[id] !== undefined);
    // One per location, and the Dragon makes each point lethal.
    expect(alive).toEqual(["n1"]);
    expect(done.permanents.mine?.damage).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Reactions.
// ---------------------------------------------------------------------------

describe("Disposal Order", () => {
  it("first mode: up to 3 cards from opponents' trashes are recycled by their owners", () => {
    const state = makeState({
      p1: { hand: ["do"], runePool: RICH },
      p2: { trash: ["t1", "t2", "t3", "t4"], mainDeck: ["top"] },
      cards: [as(body.disposalOrder, "do"), unit("t1"), unit("t2"), unit("t3"), unit("t4"), unit("top")],
    });
    const done = settle(play(state, "do", { modes: [0] })).state;
    expect(seatOf(done, "p2").trash).toEqual(["t4"]);
    expect(seatOf(done, "p2").mainDeck).toEqual(["top", "t1", "t2", "t3"]);
  });
  it("up to: stopping early", () => {
    const state = makeState({
      p1: { hand: ["do"], runePool: RICH },
      p2: { trash: ["t1", "t2"] },
      cards: [as(body.disposalOrder, "do"), unit("t1"), unit("t2")],
    });
    const done = settle(play(state, "do", { modes: [0] }), (options) => options.find((a) => a.type === "decide" && a.targets?.includes("none"))).state;
    expect(seatOf(done, "p2").trash).toEqual(["t1", "t2"]);
  });
  it("second mode: draw 1", () => {
    const state = makeState({
      p1: { hand: ["do"], mainDeck: ["d1"], runePool: RICH },
      cards: [as(body.disposalOrder, "do"), unit("d1")],
    });
    expect(seatOf(settle(play(state, "do", { modes: [1] })).state, "p1").hand).toEqual(["d1"]);
  });
});

describe("Repulse (choosesOnlyFriendlyAt)", () => {
  const board = () => {
    const base = makeState({
      p1: { hand: ["rp"], runePool: RICH },
      p2: { hand: ["zap", "sweep"], runePool: RICH },
      cards: [
        as(body.repulse, "rp"),
        unit("ally", { might: 5 }),
        unit("other", { might: 5 }),
        spellDoing("zap", dealDamage(3, 0), [{ type: "unit" }]),
        spellDoing("sweep", dealDamage(1, 0), [{ type: "unit" }, { type: "unit" }]),
      ],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "other", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    return { ...base, turn: { player: "p2" as const, phase: "main" as const, number: 2 } };
  };

  it("counters an enemy spell that chooses that unit alone", () => {
    const cast = take(board(), { type: "playSpell", playerId: "p2", cardId: "zap", targets: ["ally"] });
    const passed = cast.state.priority === "p2" ? take(cast.state, { type: "passPriority", playerId: "p2" }) : cast;
    const answered = take(passed.state, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["ally", "zap"] });
    const done = settle(answered).state;
    expect(done.permanents.ally?.damage).toBe(0);
    expect(seatOf(done, "p2").trash).toContain("zap");
  });

  it("not one that also chooses another friendly unit", () => {
    const sweep = take(board(), { type: "playSpell", playerId: "p2", cardId: "sweep", targets: ["ally", "other"] });
    const cast = sweep.state.priority === "p2" ? take(sweep.state, { type: "passPriority", playerId: "p2" }) : sweep;
    // A spell choosing the unit alone is answerable here, so the refusal
    // below is about the filter and not about priority.
    expect(
      legalTargets(cast.state, "p1", { type: "spellOnChain", controller: "enemy", orAbility: true }, "rp"),
    ).toEqual(["sweep"]);
    expect(
      legalTargets(cast.state, "p1", { type: "spellOnChain", controller: "enemy", orAbility: true, choosesOnlyFriendlyAt: 0 }, "rp", undefined, undefined, undefined, ["ally"]),
    ).toEqual([]);
    expect(applyAction(cast.state, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["ally", "sweep"] }).ok).toBe(false);
  });
});

describe("Arachnoid Horror (enemyAlone play permission)", () => {
  const board = (enemies: string[], onBoard: boolean) =>
    makeState({
      p1: { hand: onBoard ? ["plain"] : ["ah", "plain"], runePool: RICH },
      cards: [as(body.arachnoidHorror, "ah"), unit("plain"), ...enemies.map((id) => unit(id))],
      permanents: [
        ...enemies.map((cardId) => ({ cardId, controller: "p2" as const, location: NORTH })),
        ...(onBoard ? [{ cardId: "ah" }] : []),
      ],
      battlefields: [["bf-north", "p2"]],
    });
  const canPlay = (state: GameState, cardId: string) =>
    applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId, destination: NORTH }).ok;

  it("can be played to a battlefield where an enemy unit is alone", () => {
    expect(canPlay(board(["e1"], false), "ah")).toBe(true);
    expect(canPlay(board(["e1", "e2"], false), "ah")).toBe(false);
    expect(canPlay(board([], false), "ah")).toBe(false);
  });
  it("lets your other units be played there too, while it is on the board", () => {
    expect(canPlay(board(["e1"], false), "plain")).toBe(false);
    expect(canPlay(board(["e1"], true), "plain")).toBe(true);
    expect(canPlay(board(["e1", "e2"], true), "plain")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Review: clauses the tests above did not reach.
// ---------------------------------------------------------------------------

describe("[Hunt] pays out (R823)", () => {
  it("Voracious Gromp gains 3 XP when it conquers", () => {
    const state = makeState({ cards: [as(body.voraciousGromp, "vg")], permanents: [{ cardId: "vg" }], battlefields: ["bf-north"] });
    expect(seatOf(settle(move(state, "vg")).state, "p1").xp).toBe(3);
  });
  it("a unit wearing Hunter's Machete gains 1 XP when it conquers", () => {
    const state = makeState({
      cards: [as(body.huntersMachete, "hm"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ally" }, { cardId: "hm", attachedTo: "ally" }],
      battlefields: ["bf-north"],
    });
    expect(characteristicsOf(state, "ally").hunt).toBe(1);
    expect(seatOf(settle(move(state, "ally")).state, "p1").xp).toBe(1);
  });
});

describe("Determined Sentry against effects", () => {
  it("an enemy Stare Down can't move it to base (R359.3.e.6)", () => {
    const state = makeState({
      cards: [as(body.determinedSentry, "ds"), unit("plain", { might: 1 }), unit("big", { might: 4 })],
      permanents: [{ cardId: "ds", location: NORTH }, { cardId: "plain", location: NORTH }, { cardId: "big", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = execute(state, { op: "sendWeakerEnemiesHome", unitIndex: 0, battlefieldIndex: 1 }, { controller: "p2", sourceId: "x", targets: ["big", "bf-north"] }).state;
    expect(done.permanents.plain?.location).toEqual(BASE);
    expect(done.permanents.ds?.location).toEqual(NORTH);
  });
});

describe("Blood Rose is a may, and a paid one", () => {
  const board = (energy: number) =>
    makeState({
      p1: { hand: ["plain"], runePool: pool({ energy }) },
      cards: [as(body.bloodRose, "br"), unit("plain")],
      permanents: [{ cardId: "br" }],
    });
  it("declining keeps the [1] and gains nothing", () => {
    const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
    const done = settle(playUnit(board(1), "plain"), no).state;
    expect(seatOf(done, "p1").xp).toBe(0);
    expect(energyOf(done)).toBe(1);
  });
  it("with no [1] to pay there is no XP", () => {
    expect(seatOf(settle(playUnit(board(0), "plain"), yes).state, "p1").xp).toBe(0);
  });
});

describe("Call to Battle needs a battlefield you control", () => {
  it("can't name one you don't control", () => {
    const state = makeState({
      p1: { hand: ["cb"], runePool: RICH },
      cards: [as(body.callToBattle, "cb"), unit("ally"), unit("foe")],
      permanents: [{ cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "cb", targets: ["ally", "bf-north", "p2"] }).ok).toBe(false);
  });
});

describe("Repulse: abilities, and only a unit at a battlefield", () => {
  // Activated abilities resolve without the chain in this engine (survey, Not
  // So Fast), so the ability Repulse can meet there is a triggered one.
  const board = () => {
    const base = makeState({
      p1: { hand: ["rp"], runePool: RICH },
      p2: { hand: ["caster"], runePool: RICH },
      cards: [
        as(body.repulse, "rp"),
        unit("ally", { might: 5 }),
        unit("home", { might: 5 }),
        {
          ...unit("caster"),
          abilities: [
            { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, targeting: { filters: [{ type: "unit", controller: "enemy" }] }, effect: dealDamage(3, 0) },
          ],
        },
      ],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "home" }],
      battlefields: [["bf-north", "p1"]],
    });
    return { ...base, turn: { player: "p2" as const, phase: "main" as const, number: 2 } };
  };
  /** p2 plays the unit, aims its play trigger, and priority comes round to p1. */
  const zap = (target: string) => {
    let state = take(board(), { type: "playUnitFromHand", playerId: "p2", cardId: "caster" }).state;
    for (let guard = 0; guard < 10 && !(state.priority === "p1" && state.chain.some((item) => item.kind === "trigger")); guard += 1) {
      if (state.pending !== null) {
        const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
        state = take(state, naming(target)(options) ?? options[0]!).state;
      } else if (state.priority !== null) {
        state = take(state, { type: "passPriority", playerId: state.priority }).state;
      } else break;
    }
    return state;
  };

  it("counters an enemy ability that chooses that unit alone", () => {
    const aimed = zap("ally");
    expect(aimed.chain.some((item) => item.kind === "trigger" && item.targets.includes("ally"))).toBe(true);
    const done = settle(take(aimed, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["ally", "caster"] })).state;
    expect(done.permanents.ally?.damage).toBe(0);
    expect(seatOf(done, "p1").trash).toContain("rp");
    // Left alone, the same ability lands.
    expect(settle({ state: aimed, events: [] }).state.permanents.ally?.damage).toBe(3);
  });
  it("can't choose a friendly unit at base", () => {
    const aimed = zap("home");
    expect(aimed.chain.some((item) => item.kind === "trigger" && item.targets.includes("home"))).toBe(true);
    expect(applyAction(aimed, { type: "playSpell", playerId: "p1", cardId: "rp", targets: ["home", "caster"] }).ok).toBe(false);
  });
});

describe("Arachnoid Horror's grant is a real permission", () => {
  it("a Dragon it lets onto Dragon Roost owes no [A][A] (R356.2)", () => {
    const roost: CardInstance = {
      ...unit("bf-north", { type: "battlefield" }),
      abilities: [{ kind: "playPermission", permission: { kind: "taggedHere", tag: "Dragon", cost: { energy: 0, power: {}, anyPower: 2 } } }],
    };
    const state = makeState({
      p1: { hand: ["drake"], runePool: pool({ energy: 0 }) },
      cards: [as(body.arachnoidHorror, "ah"), roost, unit("drake", { tags: ["Dragon"] }), unit("e1")],
      permanents: [{ cardId: "ah" }, { cardId: "e1", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "drake", destination: NORTH }).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["body-unl"] ?? [])].sort());
  });
});
