import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, createToken } from "../src/builders.js";
import type { GameEvent } from "../src/events.js";
import { totalCostOf } from "../src/costing.js";
import { keywordsOf, mightOf, restricted } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { cannotPlay } from "../src/restrictions.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { seatOf } from "../src/state.js";
import * as calm from "../src/decks/calm-unl.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const BASE: Location = { kind: "base", player: "p1" };
const RICH = pool({ energy: 30, power: { calm: 9, mind: 9 }, universalPower: 9 });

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
  for (let guard = 0; guard < 60; guard += 1) {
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

/** The card under test, stamped with a short id and noted for the ledger. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

/** p1 holds bf-north at the start of their turn, with `here` standing on it. */
function holding(cards: CardInstance[], here: string[]): GameState {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"] },
    cards: [...cards, unit("d1"), unit("d2")],
    permanents: here.map((cardId) => ({ cardId, location: NORTH })),
    battlefields: [["bf-north", "p1"]],
  });
  return { ...base, turn: { player: "p2", phase: "main", number: 2 } };
}

const unitsNamed = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);

// ---------------------------------------------------------------------------
// Keywords, and XP.
// ---------------------------------------------------------------------------

describe("Mutated Mouser", () => {
  it("has [Shield 2] and [Tank]", () => {
    const state = makeState({
      cards: [as(calm.mutatedMouser, "mm")],
      permanents: [{ cardId: "mm", location: NORTH, designation: "defender" }],
      battlefields: ["bf-north"],
    });
    expect(mightOf(state, "mm")).toBe(3);
    expect(keywordsOf(state, "mm")).toContain("tank");
  });
});

describe("Combat Experience", () => {
  const cast = (xp: number) => {
    const state = makeState({
      p1: { hand: ["ce"], xp, runePool: RICH },
      cards: [as(calm.combatExperience, "ce"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ally" }],
    });
    return settle(take(state, { type: "playSpell", playerId: "p1", cardId: "ce", targets: ["ally"] })).state;
  };
  it("gives +1 Might this turn", () => expect(mightOf(cast(5), "ally")).toBe(3));
  it("[Level 6]: +3 instead", () => expect(mightOf(cast(6), "ally")).toBe(5));
});

describe("Herald of Spring", () => {
  it("gains 2 XP when played", () => {
    const state = makeState({ p1: { hand: ["hs"], runePool: RICH }, cards: [as(calm.heraldOfSpring, "hs")] });
    expect(seatOf(settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "hs" })).state, "p1").xp).toBe(2);
  });
});

describe("Mosstomper", () => {
  const at = (xp: number) => makeState({ p1: { xp }, cards: [as(calm.mosstomper, "moss")], permanents: [{ cardId: "moss" }] });
  it("[Level 3]: +1 Might and [Deflect]", () => {
    expect(mightOf(at(2), "moss")).toBe(3);
    expect(keywordsOf(at(2), "moss")).not.toContain("deflect");
    expect(mightOf(at(3), "moss")).toBe(4);
    expect(keywordsOf(at(3), "moss")).toContain("deflect");
  });
});

describe("Wuju Apprentice", () => {
  const play = (xp: number) => {
    const state = makeState({ p1: { hand: ["wa"], xp, mainDeck: ["d1"], runePool: RICH }, cards: [as(calm.wujuApprentice, "wa"), unit("d1")] });
    return settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "wa" })).state;
  };
  it("[Level 6]: draws 1 when played", () => expect(seatOf(play(6), "p1").hand).toEqual(["d1"]));
  it("not below it", () => expect(seatOf(play(5), "p1").hand).toEqual([]));
});

// ---------------------------------------------------------------------------
// Tokens.
// ---------------------------------------------------------------------------

describe("Frisky Hunter", () => {
  it("plays a 1-Might Bird with [Deflect] where it was played", () => {
    const state = makeState({
      p1: { hand: ["fh"], runePool: RICH },
      cards: [as(calm.friskyHunter, "fh")],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "fh", destination: NORTH })).state;
    const [bird] = unitsNamed(done, "Bird");
    expect(bird?.location).toEqual(NORTH);
    expect(keywordsOf(done, bird!.cardId)).toContain("deflect");
  });
});

describe("Trevor Snoozebottom", () => {
  it("holding: plays a ready Sprite there", () => {
    const done = settle(take(holding([as(calm.trevorSnoozebottom, "trev")], ["trev"]), { type: "endTurn", playerId: "p2" })).state;
    const [sprite] = unitsNamed(done, "Sprite");
    expect(sprite?.location).toEqual(NORTH);
    expect(sprite?.exhausted).toBe(false);
  });
});

describe("Enthusiastic Promoter", () => {
  it("holding: buffs every unit there", () => {
    const done = settle(take(holding([as(calm.enthusiasticPromoter, "ep"), unit("ally")], ["ep", "ally"]), { type: "endTurn", playerId: "p2" })).state;
    expect(done.permanents.ep?.buffed).toBe(true);
    expect(done.permanents.ally?.buffed).toBe(true);
  });
});

describe("Lillia, Protector of Dreams", () => {
  it("+1 Might this turn when you play a token unit, and token units have [Tank]", () => {
    const summon: CardInstance = unit("summon", { type: "spell", abilities: [activated([], createToken("recruit"))] });
    const state = makeState({
      p1: { hand: ["summon"] },
      cards: [as(calm.lilliaProtectorOfDreams, "lil"), summon],
      permanents: [{ cardId: "lil" }],
    });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "summon" })).state;
    expect(mightOf(done, "lil")).toBe(5);
    const [recruit] = unitsNamed(done, "Recruit");
    expect(keywordsOf(done, recruit!.cardId)).toContain("tank");
    expect(keywordsOf(done, "lil")).not.toContain("tank");
  });
});

// ---------------------------------------------------------------------------
// Protection and auras.
// ---------------------------------------------------------------------------

describe("Allay, Eager Admirer", () => {
  const at = (where: Location) =>
    makeState({
      cards: [as(calm.allayEagerAdmirer, "allay"), unit("ally")],
      permanents: [{ cardId: "allay", location: where }, { cardId: "ally", location: where }],
      battlefields: [["bf-north", "p1"]],
    });
  it("at a battlefield, your other units there have [Deflect]", () => expect(keywordsOf(at(NORTH), "ally")).toContain("deflect"));
  it("not in base", () => expect(keywordsOf(at(BASE), "ally")).not.toContain("deflect"));
});

describe("Alpha Wildclaw", () => {
  it("your units here with less Might can't be chosen by enemy spells", () => {
    const zap: CardInstance = {
      ...unit("zap", { type: "spell" }),
      abilities: [{ ...activated([], { op: "kill", targetIndex: 0 }), targeting: { filters: [{ type: "unit", controller: "enemy" }] } }],
    };
    const base = makeState({
      p2: { hand: ["zap"] },
      cards: [as(calm.alphaWildclaw, "wild"), unit("small", { might: 2 }), unit("away", { might: 2 }), zap],
      permanents: [{ cardId: "wild", location: NORTH }, { cardId: "small", location: NORTH }, { cardId: "away" }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    expect(applyAction(state, { type: "playSpell", playerId: "p2", cardId: "zap", targets: ["small"] }).ok).toBe(false);
    expect(applyAction(state, { type: "playSpell", playerId: "p2", cardId: "zap", targets: ["away"] }).ok).toBe(true);
  });
});

describe("Monch", () => {
  const board = (stunned: boolean) =>
    makeState({
      p1: { hand: ["monch"], runePool: pool({ energy: 4 }) },
      cards: [as(calm.monch, "monch"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2", ...(stunned ? { stunned: true as const } : {}) }],
    });
  it("costs [2] less and enters ready while an opponent controls a stunned unit", () => {
    const done = settle(take(board(true), { type: "playUnitFromHand", playerId: "p1", cardId: "monch" })).state;
    expect(done.permanents.monch?.exhausted).toBe(false);
  });
  it("full price otherwise", () => {
    expect(applyAction(board(false), { type: "playUnitFromHand", playerId: "p1", cardId: "monch" }).ok).toBe(false);
  });
});

describe("Soul Sword", () => {
  const equipped = (xp: number) => {
    const state = makeState({
      p1: { xp, runePool: RICH },
      cards: [as(calm.soulSword, "ss"), unit("ally", { might: 2 })],
      permanents: [{ cardId: "ss" }, { cardId: "ally" }],
    });
    return settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "ss", abilityIndex: 0, targets: ["ally"] })).state;
  };
  it("[Equip] [Calm]: +1 Might", () => expect(mightOf(equipped(2), "ally")).toBe(3));
  it("[Level 3]: an additional +1", () => expect(mightOf(equipped(3), "ally")).toBe(4));
});

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

describe("Lilting Lullaby", () => {
  it("counters a spell, and its controller can't play spells this turn", () => {
    const base = makeState({
      p1: { hand: ["ll"], runePool: RICH },
      p2: { hand: ["later"] },
      cards: [as(calm.liltingLullaby, "ll"), unit("zap", { type: "spell" }), unit("later", { type: "spell" })],
    });
    const state: GameState = { ...base, chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets: [] }], priority: "p1" };
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "ll", targets: ["zap"] }));
    expect(done.events.map((e) => e.type)).toContain("spellCountered");
    expect(cannotPlay(done.state, "p2", "later")).toBe(true);
    expect(cannotPlay(done.state, "p1", "later")).toBe(false);
  });
});

describe("Flurry of Feathers", () => {
  it("one mode counters a spell", () => {
    const base = makeState({ p1: { hand: ["ff"], runePool: RICH }, cards: [as(calm.flurryOfFeathers, "ff"), unit("zap", { type: "spell" })] });
    const state: GameState = { ...base, chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets: [] }], priority: "p1" };
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "ff", targets: ["zap"], modes: [0] }));
    expect(done.events.map((e) => e.type)).toContain("spellCountered");
  });
  it("the other plays four 1-Might Birds with [Deflect]", () => {
    const state = makeState({ p1: { hand: ["ff"], runePool: RICH }, cards: [as(calm.flurryOfFeathers, "ff")] });
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "ff", modes: [1] })).state;
    const birds = unitsNamed(done, "Bird");
    expect(birds).toHaveLength(4);
    expect(keywordsOf(done, birds[0]!.cardId)).toContain("deflect");
  });
});

describe("Skyward Strike", () => {
  const cast = (xp: number) => {
    const state = makeState({
      p1: { hand: ["sk"], xp, runePool: RICH },
      cards: [as(calm.skywardStrike, "sk"), unit("x"), unit("y")],
      permanents: [{ cardId: "x", controller: "p2" }, { cardId: "y", controller: "p2" }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "playSpell", playerId: "p1", cardId: "sk", modes: [1], targets: ["x", "bf-north", "y"] })).state;
  };
  it("moves an enemy unit", () => expect(cast(0).permanents.x?.location).toEqual(NORTH));
  it("[Level 6]: and stuns an enemy unit", () => {
    expect(cast(0).permanents.y?.stunned).toBeUndefined();
    expect(cast(6).permanents.y?.stunned).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Looking, tags, and Ivern's garden.
// ---------------------------------------------------------------------------

/** Pass priority until a decision is pending (or nothing is left to pass). */
function untilAsked(state: GameState): GameState {
  let current = state;
  for (let i = 0; i < 20 && current.pending === null; i += 1) {
    if (current.chain.length > 0 && current.priority !== null) {
      current = take(current, { type: "passPriority", playerId: current.priority }).state;
    } else break;
  }
  return current;
}

const offered = (state: GameState) =>
  legalActions(state, state.pending!.player)
    .filter((a) => a.type === "decide")
    .map((a) => [...(a.targets ?? [])].sort().join());

describe("Double Trouble", () => {
  const board = () =>
    makeState({
      p1: { hand: ["dt"], mainDeck: ["zap", "u1", "u2", "u3", "u4", "u5"], runePool: RICH },
      cards: [as(calm.doubleTrouble, "dt"), unit("zap", { type: "spell" }), ...["u1", "u2", "u3", "u4", "u5"].map((id) => unit(id))],
    });
  it("looks at 3 and may draw a unit from among them, recycling the rest", () => {
    const asked = untilAsked(take(board(), { type: "playSpell", playerId: "p1", cardId: "dt" }).state);
    expect(offered(asked)).not.toContain("zap");
    const done = settle({ state: asked, events: [] }, naming("u1")).state;
    expect(seatOf(done, "p1").hand).toEqual(["u1"]);
    expect(seatOf(done, "p1").mainDeck).toEqual(["u3", "u4", "u5", "zap", "u2"]);
  });
  it("[Repeat] [2]: does it twice", () => {
    const done = settle(take(board(), { type: "playSpell", playerId: "p1", cardId: "dt", payRepeats: [0] })).state;
    expect(seatOf(done, "p1").hand).toHaveLength(2);
  });
});

describe("Ivern, Nurturer", () => {
  const playing = (top: CardInstance) => {
    const state = makeState({
      p1: { hand: ["ivern"], mainDeck: [top.id, "x", "y"], runePool: RICH },
      cards: [as(calm.ivernNurturer, "ivern"), top, unit("x", { type: "spell" }), unit("y", { type: "spell" }), unit("ally")],
      permanents: [{ cardId: "ally" }],
    });
    const prefer = (options: Action[]) => naming("ally")(options) ?? naming(top.id)(options);
    return settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "ivern" }), prefer).state;
  };
  it("played: draws a revealed unit, and buffs a friendly unit if it was a Bird, Cat, Dog or Poro", () => {
    const done = playing(unit("cat", { tags: ["Cat"] }));
    expect(seatOf(done, "p1").hand).toEqual(["cat"]);
    expect(done.permanents.ally?.buffed).toBe(true);
  });
  it("no buff for any other unit", () => {
    const done = playing(unit("plain"));
    expect(seatOf(done, "p1").hand).toEqual(["plain"]);
    expect(done.permanents.ally?.buffed).toBeUndefined();
  });
  it("does the same when he holds", () => {
    const base = holding([as(calm.ivernNurturer, "ivern"), unit("dog", { tags: ["Dog"] })], ["ivern"]);
    const state: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), mainDeck: ["dog", "d1", "d2"] } } };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), (o) => naming("ivern")(o) ?? naming("dog")(o)).state;
    expect(seatOf(done, "p1").hand).toContain("dog");
    expect(done.permanents.ivern?.buffed).toBe(true);
  });
});

describe("Friendship", () => {
  it("+1 Might this turn for each of Bird, Cat, Dog and Poro among your units", () => {
    const state = makeState({
      p1: { hand: ["fr"], runePool: RICH },
      cards: [as(calm.friendship, "fr"), unit("a", { tags: ["Cat"], might: 1 }), unit("b", { tags: ["Dog"] }), unit("c", { tags: ["Dog"] }), unit("theirs", { tags: ["Poro"] })],
      permanents: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }, { cardId: "theirs", controller: "p2" }],
    });
    expect(mightOf(settle(take(state, { type: "playSpell", playerId: "p1", cardId: "fr", targets: ["a"] })).state, "a")).toBe(3);
  });
});

describe("Daisy!", () => {
  const garden = (tags: string[]) => tags.map((tag, i) => unit(`pet${i}`, { tags: [tag] }));
  it("costs [1] less for each garden tag among your units, and enters ready", () => {
    const pets = garden(["Bird", "Cat"]);
    const state = (pool7: boolean) =>
      makeState({
        p1: { hand: ["daisy"], runePool: pool({ energy: pool7 ? 7 : 6, power: { calm: 1, order: 1 } }) },
        cards: [as(calm.daisy, "daisy"), ...pets],
        permanents: pets.map((p) => ({ cardId: p.id })),
      });
    expect(applyAction(state(false), { type: "playUnitFromHand", playerId: "p1", cardId: "daisy" }).ok).toBe(false);
    const done = settle(take(state(true), { type: "playUnitFromHand", playerId: "p1", cardId: "daisy" })).state;
    expect(done.permanents.daisy?.exhausted).toBe(false);
  });
  it("attacking with all 4 tags among your units: stuns an enemy unit there", () => {
    const pets = garden(["Bird", "Cat", "Dog", "Poro"]);
    const state = makeState({
      cards: [as(calm.daisy, "daisy"), ...pets, unit("foe", { might: 2 })],
      permanents: [{ cardId: "daisy" }, ...pets.map((p) => ({ cardId: p.id })), { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "daisy", destination: NORTH }), naming("foe"));
    expect(done.events.some((e) => e.type === "stunned" && e.cardId === "foe")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

describe("Forgotten Signpost", () => {
  it("exhausts a unit to move a different unit of yours to its location", () => {
    const state = makeState({
      cards: [as(calm.forgottenSignpost, "sign"), unit("a"), unit("b")],
      permanents: [{ cardId: "sign" }, { cardId: "a", location: NORTH }, { cardId: "b" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sign", abilityIndex: 0, targets: ["a", "b"] })).state;
    expect(done.permanents.a?.exhausted).toBe(true);
    expect(done.permanents.b?.location).toEqual(NORTH);
  });
});

describe("Honeyfruit", () => {
  it("enters exhausted", () => {
    const state = makeState({ p1: { hand: ["hf"], runePool: RICH }, cards: [as(calm.honeyfruit, "hf")] });
    expect(settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "hf" })).state.permanents.hf?.exhausted).toBe(true);
  });
  const ready = (xp: number) => makeState({ p1: { xp }, cards: [as(calm.honeyfruit, "hf")], permanents: [{ cardId: "hf" }] });
  const universal = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0);
  const energy = (state: GameState) => seatOf(state, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0);
  it("exhaust: [Add] [A]", () => {
    const done = settle(take(ready(0), { type: "activateAbility", playerId: "p1", sourceId: "hf", abilityIndex: 1 })).state;
    expect(universal(done)).toBe(1);
  });
  it("[Level 6]: exhaust: [Add] [1][A]; not before", () => {
    expect(applyAction(ready(5), { type: "activateAbility", playerId: "p1", sourceId: "hf", abilityIndex: 2 }).ok).toBe(false);
    const done = settle(take(ready(6), { type: "activateAbility", playerId: "p1", sourceId: "hf", abilityIndex: 2 })).state;
    expect(energy(done)).toBe(1);
    expect(universal(done)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Units that enter ready, and Master Yi.
// ---------------------------------------------------------------------------

describe("Shadow", () => {
  const play = (to?: Location) => {
    const state = makeState({ p1: { hand: ["sh"], runePool: RICH }, cards: [as(calm.shadow, "sh")], battlefields: [["bf-north", "p1"]] });
    return settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sh", ...(to ? { destination: to } : {}) })).state;
  };
  it("enters ready when played to a battlefield; exhausted in base", () => {
    expect(play(NORTH).permanents.sh?.exhausted).toBe(false);
    expect(play().permanents.sh?.exhausted).toBe(true);
  });
  it("[1][A], exhaust: stuns an enemy unit attacking here", () => {
    const state = makeState({
      p1: { runePool: pool({ energy: 1, universalPower: 1 }) },
      cards: [as(calm.shadow, "sh"), unit("raider")],
      permanents: [{ cardId: "sh", location: NORTH, designation: "defender" }, { cardId: "raider", controller: "p2", location: NORTH, designation: "attacker" }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "sh", abilityIndex: 1, targets: ["raider"] })).state;
    expect(done.permanents.raider?.stunned).toBe(true);
  });
});

describe("Shadow Watcher", () => {
  const play = (died: boolean) => {
    const base = makeState({ p1: { hand: ["sw"], runePool: RICH }, cards: [as(calm.shadowWatcher, "sw")] });
    const state: GameState = died ? { ...base, triggeredThisTurn: { "diedInBeginning:p1": 1 } } : base;
    return settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "sw" })).state;
  };
  it("enters ready if a friendly unit died during your Beginning Phase", () => {
    expect(play(true).permanents.sw?.exhausted).toBe(false);
    expect(play(false).permanents.sw?.exhausted).toBe(true);
  });
  it("a [Temporary] unit dying at the start of your turn counts", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      cards: [unit("temp", { keywords: ["temporary"] }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "temp" }],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    expect(done.permanents.temp).toBeUndefined();
    expect(done.triggeredThisTurn["diedInBeginning:p1"]).toBe(1);
  });
});

describe("Master Yi, Unstoppable", () => {
  const priced = (xp: number) => {
    const state = makeState({ p1: { hand: ["yi"], xp }, cards: [as(calm.masterYiUnstoppable, "yi")] });
    const total = totalCostOf(state, "p1", "yi");
    return [total.energy, total.power.calm ?? 0];
  };
  it("costs less at [Level 3], [Level 6] and [Level 11], each instead of the last", () => {
    expect(priced(0)).toEqual([12, 3]);
    expect(priced(3)).toEqual([10, 2]);
    expect(priced(6)).toEqual([8, 1]);
    expect(priced(11)).toEqual([6, 0]);
  });
  it("[Level 16]: can't be chosen by enemy spells and abilities", () => {
    const at = (xp: number) => makeState({ p1: { xp }, cards: [as(calm.masterYiUnstoppable, "yi")], permanents: [{ cardId: "yi" }] });
    expect(restricted(at(15), "yi", "beChosen", { actor: "p2" })).toBe(false);
    expect(restricted(at(16), "yi", "beChosen", { actor: "p2" })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Holding, stunning, and moving the enemy.
// ---------------------------------------------------------------------------

describe("Iascylla", () => {
  it("holding: at the start of your Main Phase, may move an enemy unit to her battlefield", () => {
    const base = holding([as(calm.iascylla, "ias"), unit("foe", { might: 1 })], ["ias"]);
    const state: GameState = {
      ...base,
      permanents: { ...base.permanents, foe: { cardId: "foe", controller: "p2", exhausted: false, location: { kind: "base", player: "p2" }, damage: 0 } },
    };
    const done = settle(take(state, { type: "endTurn", playerId: "p2" }), naming("foe"));
    expect(done.events.some((e) => e.type === "unitMoved" && e.cardId === "foe")).toBe(true);
  });
});

describe("Nami, Headstrong", () => {
  it("played with [Calm] paid: stuns an enemy unit", () => {
    const state = makeState({
      p1: { hand: ["nami"], runePool: RICH },
      cards: [as(calm.namiHeadstrong, "nami"), unit("foe")],
      permanents: [{ cardId: "foe", controller: "p2" }],
    });
    const done = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "nami", payOptional: true }), naming("foe")).state;
    expect(done.permanents.foe?.stunned).toBe(true);
  });
  it("holding: the next unit you play this turn enters ready and buffed (only the next)", () => {
    const base = holding([as(calm.namiHeadstrong, "nami"), unit("first"), unit("second")], ["nami"]);
    const state: GameState = { ...base, players: { ...base.players, p1: { ...seatOf(base, "p1"), hand: ["first", "second"] } } };
    const turn = settle(take(state, { type: "endTurn", playerId: "p2" })).state;
    const one = settle(take(turn, { type: "playUnitFromHand", playerId: "p1", cardId: "first" })).state;
    expect(one.permanents.first?.exhausted).toBe(false);
    expect(one.permanents.first?.buffed).toBe(true);
    const two = settle(take(one, { type: "playUnitFromHand", playerId: "p1", cardId: "second" })).state;
    expect(two.permanents.second?.exhausted).toBe(true);
  });
});

describe("Vex, Mocking", () => {
  it("stunning an enemy unit at a battlefield: may move to that battlefield", () => {
    const daze: CardInstance = {
      ...unit("daze", { type: "spell" }),
      abilities: [{ ...activated([], { op: "stun", targetIndex: 0 }), targeting: { filters: [{ type: "unit", controller: "enemy" }] } }],
    };
    const state = makeState({
      p1: { hand: ["daze"] },
      cards: [as(calm.vexMocking, "vex"), daze, unit("foe")],
      permanents: [{ cardId: "vex" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
    const done = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "daze", targets: ["foe"] }), yes);
    expect(done.events.some((e) => e.type === "unitMoved" && e.cardId === "vex")).toBe(true);
  });
});

describe("Yuumi, Magical Cat", () => {
  it("attacking: gives another of your units there +3 Might and [Tank] this turn", () => {
    const state = makeState({
      cards: [as(calm.yuumiMagicalCat, "yuumi"), unit("ally", { might: 2 }), unit("foe", { might: 9 })],
      permanents: [{ cardId: "yuumi" }, { cardId: "ally" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const done = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "yuumi", destination: NORTH, alsoMove: ["ally"] }), naming("ally"));
    expect(done.events.some((e) => e.type === "mightModified" && e.cardId === "ally" && e.amount === 3)).toBe(true);
    expect(done.events.some((e) => e.type === "keywordGranted" && e.cardId === "ally")).toBe(true);
  });
});

describe("Tricksy Tentacles", () => {
  const board = () =>
    makeState({
      p1: { hand: ["tt"], runePool: RICH },
      cards: [as(calm.tricksyTentacles, "tt"), unit("e1", { might: 3 }), unit("e2", { might: 4 }), unit("e3", { might: 5 })],
      permanents: [{ cardId: "e1", controller: "p2" }, { cardId: "e2", controller: "p2" }, { cardId: "e3", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
  it("moves enemy units with total Might 8 or less to one location", () => {
    const asked = untilAsked(take(board(), { type: "playSpell", playerId: "p1", cardId: "tt", targets: ["bf-north"] }).state);
    expect(offered(asked)).toContain("e1,e2");
    expect(offered(asked)).not.toContain("e2,e3");
    const pick = (options: Action[]) => options.find((a) => a.type === "decide" && [...(a.targets ?? [])].sort().join() === "e1,e2");
    const done = settle({ state: asked, events: [] }, pick);
    const moved = done.events.filter((e) => e.type === "unitMoved").map((e) => (e as { cardId: string }).cardId).sort();
    expect(moved).toEqual(["e1", "e2"]);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["calm-unl"] ?? [])].sort());
  });
});

void cost;
void naming;
