import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, buff, dealDamage, draw, repeat } from "../src/builders.js";
import { discountAbilityCost, totalCostOf } from "../src/costing.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { abilitiesOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { victoryScore } from "../src/scoring.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { baronPitCard, brushCard, tokenCard } from "../src/tokens.js";
import * as neutral from "../src/decks/neutral.js";
import { COLLECTION_TARGETED } from "./collection-abilities.js";
import { cost, makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const BASE: Location = { kind: "base", player: "p1" };
const THEIR_BASE: Location = { kind: "base", player: "p2" };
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
    if (state.winner !== null) break;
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

/** Passes priority and focus until the engine asks a question. */
function untilAsked(from: { state: GameState; events: GameEvent[] }): { state: GameState; events: GameEvent[] } {
  let run = from;
  for (let guard = 0; guard < 20 && run.state.pending === null; guard += 1) {
    const next: Action | undefined =
      run.state.chain.length > 0 && run.state.priority !== null
        ? { type: "passPriority", playerId: run.state.priority }
        : run.state.showdown !== null
          ? { type: "passFocus", playerId: run.state.showdown.focus }
          : undefined;
    if (next === undefined) break;
    const step = take(run.state, next);
    run = { state: step.state, events: [...run.events, ...step.events] };
  }
  return run;
}

const naming = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.includes(id));
const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
const no = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === false);
/** Says yes to a "you may", and names `id` where a choice is asked. */
const yesNaming = (id: CardId) => (options: Action[]) => yes(options) ?? naming(id)(options);

/** The battlefield under test, standing as bf-north and noted for the ledger. */
function field(card: CardInstance, id = "bf-north"): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

/** How many times the battlefield's ability went on the chain. */
const fired = (events: GameEvent[], id = "bf-north") =>
  events.filter((e) => e.type === "abilityTriggered" && e.cardId === id).length;

const gearCard = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [], extra: Partial<CardInstance> = {}): CardInstance => ({
  ...unit(id, { type: "spell", ...extra }),
  abilities: [{ ...activated([], effect), ...(filters.length ? { targeting: { filters } } : {}) }, ...(extra.abilities ?? [])],
});

/** Puts `count` ready runes of one domain on a player's board, to pay with. */
function withRunes(state: GameState, player: PlayerId, count: number, exhausted = false): GameState {
  const ids = Array.from({ length: count }, (_, i) => `${player}-rune${i}`);
  const cards = { ...state.cards };
  const runes = { ...state.runes };
  for (const id of ids) {
    cards[id] = runeCard(id, "calm");
    runes[id] = { cardId: id, domain: "calm", exhausted };
  }
  return {
    ...state,
    cards,
    runes,
    players: { ...state.players, [player]: { ...state.players[player]!, runes: [...state.players[player]!.runes, ...ids] } },
  };
}

interface Setup {
  cards?: CardInstance[];
  /** Units p1 has standing at bf-north. */
  here?: string[];
  permanents?: Parameters<typeof makeState>[0] extends infer O ? (O extends { permanents?: infer P } ? P : never) : never;
  p1?: Partial<GameState["players"]["p1"]>;
  p2?: Partial<GameState["players"]["p1"]>;
  runes?: number;
  /** A last adjustment to the board before the action is taken. */
  tweak?: (state: GameState) => GameState;
}

/**
 * p1 holds bf-north through p2's turn; ending that turn brings p1's Beginning
 * Phase and its hold (R315.2.b). Runes pay for anything the hold asks.
 */
function hold(card: CardInstance, setup: Setup = {}, prefer?: Parameters<typeof settle>[1]) {
  const here = setup.here ?? ["ally"];
  const base = makeState({
    p1: { mainDeck: ["d1", "d2", "d3"], ...setup.p1 },
    p2: { mainDeck: ["e1", "e2"], ...setup.p2 },
    cards: [field(card), ...here.map((id) => unit(id, { might: 2 })), unit("d1"), unit("d2"), unit("d3"), unit("e1"), unit("e2"), ...(setup.cards ?? [])],
    permanents: [...here.map((cardId) => ({ cardId, location: NORTH })), ...(setup.permanents ?? [])],
    battlefields: [["bf-north", "p1"]],
  });
  const theirs: GameState = { ...withRunes(base, "p1", setup.runes ?? 0), turn: { player: "p2", phase: "main", number: 2 } };
  return settle(take(theirs, { type: "endTurn", playerId: "p2" }), prefer);
}

/** p1 walks `ally` onto an open bf-north and conquers it (R441.2). */
function conquer(card: CardInstance, setup: Setup = {}, prefer?: Parameters<typeof settle>[1]) {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2", "d3"], runePool: RICH, ...setup.p1 },
    p2: { ...setup.p2 },
    cards: [field(card), unit("ally", { might: 2 }), unit("d1"), unit("d2"), unit("d3"), ...(setup.cards ?? [])],
    permanents: [{ cardId: "ally" }, ...(setup.permanents ?? [])],
    battlefields: ["bf-north"],
  });
  const ready = (setup.tweak ?? ((s: GameState) => s))(withRunes(base, "p1", setup.runes ?? 0));
  return settle(take(ready, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), prefer);
}

/**
 * p1 holds bf-north with `guard`; on p2's turn `raider` walks in, and p1
 * becomes the defender (R323.2) once the showdown closes.
 */
function defend(card: CardInstance, setup: Setup = {}, prefer?: Parameters<typeof settle>[1]) {
  const base = makeState({
    p1: { mainDeck: ["d1", "d2"], ...setup.p1 },
    cards: [field(card), unit("guard", { might: 3 }), unit("raider", { might: 4 }), unit("d1"), unit("d2"), ...(setup.cards ?? [])],
    permanents: [
      { cardId: "guard", location: NORTH },
      { cardId: "raider", controller: "p2" },
      ...(setup.permanents ?? []),
    ],
    battlefields: [["bf-north", "p1"]],
  });
  const theirs: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
  return settle(take(theirs, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH }), prefer);
}

// ---------------------------------------------------------------------------
// Tokens the list names, which the engine already models (src/tokens.ts).
// ---------------------------------------------------------------------------

describe("the colourless tokens", () => {
  it("Recruit, Sprite, Bird, Gold and Reflection are R187's tokens", () => {
    expect(tokenCard("recruit", "t")).toMatchObject({ name: "Recruit", type: "unit", might: 1, tags: ["Recruit"], isToken: true });
    expect(tokenCard("sprite", "t")).toMatchObject({ name: "Sprite", might: 3, keywords: ["temporary"], tags: ["Fae"] });
    expect(tokenCard("bird", "t")).toMatchObject({ name: "Bird", might: 1, keywords: ["deflect"], tags: ["Bird"] });
    expect(tokenCard("reflection", "t")).toMatchObject({ name: "Reflection", might: 0 });
    expect(tokenCard("gold", "t")).toMatchObject({ name: "Gold", type: "gear" });
  });

  it("Gold: kill this, exhaust: add [A]", () => {
    const state = makeState({ cards: [tokenCard("gold", "gold")], permanents: [{ cardId: "gold" }] });
    const done = take(state, { type: "activateAbility", playerId: "p1", sourceId: "gold", abilityIndex: 0 }).state;
    expect(done.permanents.gold).toBeUndefined();
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0)).toBe(1);
  });

  it("Baron Pit lets units move here from anywhere", () => {
    const state = makeState({
      cards: [baronPitCard("bf-north"), unit("bf-south", { type: "battlefield" }), unit("ally")],
      permanents: [{ cardId: "ally", location: SOUTH }],
      battlefields: ["bf-north", ["bf-south", "p1"]],
    });
    expect(applyAction(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }).ok).toBe(true);
    const plain: GameState = { ...state, cards: { ...state.cards, "bf-north": unit("bf-north", { type: "battlefield" }) } };
    expect(applyAction(plain, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }).ok).toBe(false);
  });

  it("Brush gives Bird, Cat, Dog, Poro and Ivern units here +1 Might", () => {
    const state = makeState({
      cards: [brushCard("bf-north"), unit("poro", { might: 2, tags: ["Poro"] }), unit("plain", { might: 2 }), unit("away", { might: 2, tags: ["Cat"] })],
      permanents: [{ cardId: "poro", location: NORTH }, { cardId: "plain", location: NORTH }, { cardId: "away" }],
      battlefields: ["bf-north"],
    });
    expect(mightOf(state, "poro")).toBe(3);
    expect(mightOf(state, "plain")).toBe(2);
    expect(mightOf(state, "away")).toBe(2);
  });

  it("a buff is one per unit (R702): buffing a buffed unit adds nothing", () => {
    const state = makeState({ p1: { hand: ["b1", "b2"] }, cards: [unit("ally", { might: 2 }), spellDoing("b1", buff(0), [{ type: "unit" }]), spellDoing("b2", buff(0), [{ type: "unit" }])], permanents: [{ cardId: "ally" }] });
    const once = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "b1", targets: ["ally"] })).state;
    expect(mightOf(once, "ally")).toBe(3);
    const twice = settle(take(once, { type: "playSpell", playerId: "p1", cardId: "b2", targets: ["ally"] })).state;
    expect(mightOf(twice, "ally")).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Static battlefields.
// ---------------------------------------------------------------------------

describe("static battlefields", () => {
  it("Aspirant's Climb raises the points needed to win by 1", () => {
    const plain = makeState({ cards: [unit("bf-north", { type: "battlefield" })], battlefields: ["bf-north"] });
    const climb = makeState({ cards: [field(neutral.aspirantsClimb)], battlefields: ["bf-north"] });
    expect(victoryScore(climb)).toBe(victoryScore(plain) + 1);
  });

  it("Forgotten Monument: no scoring here until a player's third turn", () => {
    const at = (turn: number) => {
      const state = makeState({ cards: [field(neutral.forgottenMonument), unit("ally")], permanents: [{ cardId: "ally" }], battlefields: ["bf-north"] });
      const then: GameState = { ...state, turn: { player: "p1", phase: "main", number: turn } };
      return seatOf(settle(take(then, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH })).state, "p1").points;
    };
    expect(at(1)).toBe(0);
    expect(at(3)).toBe(0);
    expect(at(5)).toBe(1);
  });

  it("Kinkou Temple: units here with [Tank] have +1 Might", () => {
    const state = makeState({
      cards: [field(neutral.kinkouTemple), unit("tank", { might: 2, keywords: ["tank"] }), unit("plain", { might: 2 }), unit("away", { might: 2, keywords: ["tank"] })],
      permanents: [{ cardId: "tank", location: NORTH }, { cardId: "plain", location: NORTH, controller: "p2" }, { cardId: "away" }],
      battlefields: ["bf-north"],
    });
    expect(mightOf(state, "tank")).toBe(3);
    expect(mightOf(state, "plain")).toBe(2);
    expect(mightOf(state, "away")).toBe(2);
  });

  it("Trifarian War Camp: units here have +1 Might, attackers included", () => {
    const state = makeState({
      cards: [field(neutral.trifarianWarCamp), unit("mine", { might: 2 }), unit("theirs", { might: 2 }), unit("away", { might: 2 })],
      permanents: [{ cardId: "mine", location: NORTH, designation: "attacker" }, { cardId: "theirs", controller: "p2", location: NORTH }, { cardId: "away" }],
      battlefields: [["bf-north", "p2"]],
    });
    expect(mightOf(state, "mine")).toBe(3);
    expect(mightOf(state, "theirs")).toBe(3);
    expect(mightOf(state, "away")).toBe(2);
  });

  it("Windswept Hillock: units here have [Ganking] and may move battlefield to battlefield", () => {
    const board = (card: CardInstance) =>
      makeState({
        cards: [{ ...card, id: "bf-north" }, unit("bf-south", { type: "battlefield" }), unit("ally")],
        permanents: [{ cardId: "ally", location: NORTH }],
        battlefields: [["bf-north", "p1"], "bf-south"],
      });
    const state = board(field(neutral.windsweptHillock));
    expect(keywordsOf(state, "ally")).toContain("ganking");
    expect(applyAction(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: SOUTH }).ok).toBe(true);
    expect(applyAction(board(unit("x", { type: "battlefield" })), { type: "standardMove", playerId: "p1", cardId: "ally", destination: SOUTH }).ok).toBe(false);
  });

  it("Vilemaw's Lair: units can't move from here to base", () => {
    const board = (card: CardInstance) =>
      makeState({ cards: [{ ...card, id: "bf-north" }, unit("ally")], permanents: [{ cardId: "ally", location: NORTH }], battlefields: [["bf-north", "p1"]] });
    expect(applyAction(board(field(neutral.vilemawsLair)), { type: "standardMove", playerId: "p1", cardId: "ally", destination: BASE }).ok).toBe(false);
    expect(applyAction(board(unit("x", { type: "battlefield" })), { type: "standardMove", playerId: "p1", cardId: "ally", destination: BASE }).ok).toBe(true);
  });

  it("Void Gate: a spell damaging a unit here deals 1 Bonus Damage", () => {
    const state = makeState({
      p1: { hand: ["zap", "zap2"] },
      cards: [field(neutral.voidGate), unit("here", { might: 9 }), unit("away", { might: 9 }), spellDoing("zap", dealDamage(2), [{ type: "unit" }]), spellDoing("zap2", dealDamage(2), [{ type: "unit" }])],
      permanents: [{ cardId: "here", controller: "p2", location: NORTH }, { cardId: "away", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    const one = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "zap", targets: ["here"] })).state;
    expect(one.permanents.here?.damage).toBe(3);
    const two = settle(take(one, { type: "playSpell", playerId: "p1", cardId: "zap2", targets: ["away"] })).state;
    expect(two.permanents.away?.damage).toBe(2);
  });

  it("Heisho: [Deflect] is ignored while paying to choose something here", () => {
    const state = makeState({
      p1: { hand: ["zap"] },
      cards: [field(neutral.heishoShellOfTheWorld), unit("here", { keywords: ["deflect"] }), unit("away", { keywords: ["deflect"] }), spellDoing("zap", dealDamage(1), [{ type: "unit" }])],
      permanents: [{ cardId: "here", controller: "p2", location: NORTH }, { cardId: "away", controller: "p2" }],
      battlefields: ["bf-north"],
    });
    expect(totalCostOf(state, "p1", "zap", { targets: ["here"] }).anyPower).toBe(0);
    expect(totalCostOf(state, "p1", "zap", { targets: ["away"] }).anyPower).toBe(1);
    // Free to choose, so a player with nothing can still play it.
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "zap", targets: ["here"] }).ok).toBe(true);
    expect(applyAction(state, { type: "playSpell", playerId: "p1", cardId: "zap", targets: ["away"] }).ok).toBe(false);
  });

  it("Gardens of Becoming: units here have 'Exhaust: Gain 1 XP'", () => {
    const state = makeState({
      cards: [field(neutral.gardensOfBecoming), unit("here"), unit("away")],
      permanents: [{ cardId: "here", location: NORTH }, { cardId: "away" }],
      battlefields: ["bf-north"],
    });
    const index = abilitiesOf(state, "here").findIndex((a) => a.kind === "activated");
    expect(index).toBeGreaterThanOrEqual(0);
    expect(abilitiesOf(state, "away").some((a) => a.kind === "activated")).toBe(false);
    const done = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "here", abilityIndex: index })).state;
    expect(seatOf(done, "p1").xp).toBe(1);
    expect(done.permanents.here?.exhausted).toBe(true);
  });

  it("Forge of the Fluft: while you control it, your legend can exhaust to attach an Equipment", () => {
    const board = (controller: PlayerId | null) =>
      makeState({
        p1: { legend: "leg" },
        cards: [
          field(neutral.forgeOfTheFluft),
          unit("leg", { type: "legend" }),
          unit("ally", { might: 2 }),
          gearCard("blade", { tags: ["Equipment"], attachment: { mightBonus: 2 } }),
        ],
        permanents: [{ cardId: "ally" }, { cardId: "blade" }],
        battlefields: controller === null ? ["bf-north"] : [["bf-north", controller]],
      });
    const mine = board("p1");
    const index = abilitiesOf(mine, "leg").findIndex((a) => a.kind === "activated");
    expect(index).toBeGreaterThanOrEqual(0);
    const done = settle(take(mine, { type: "activateAbility", playerId: "p1", sourceId: "leg", abilityIndex: index, targets: ["blade", "ally"] })).state;
    expect(done.permanents.blade?.attachedTo).toBe("ally");
    expect(mightOf(done, "ally")).toBe(4);
    expect(seatOf(done, "p1").legendExhausted).toBe(true);
    // R190.6.d — not while nobody, or an opponent, controls it.
    expect(abilitiesOf(board(null), "leg").some((a) => a.kind === "activated")).toBe(false);
    expect(abilitiesOf(board("p2"), "leg").some((a) => a.kind === "activated")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Battlefields that change costs.
// ---------------------------------------------------------------------------

describe("cost battlefields", () => {
  const held = (card: CardInstance, controller: PlayerId | null, cards: CardInstance[], extra: Parameters<typeof makeState>[0] = {}) =>
    makeState({ ...extra, cards: [field(card), ...cards], battlefields: controller === null ? ["bf-north"] : [["bf-north", controller]] });

  it("Marai Spire: your [Repeat] costs cost [1] less while you control it", () => {
    const again = { ...spellDoing("again", draw(1), [], { cost: cost({ energy: 1 }) }) };
    const card: CardInstance = { ...again, abilities: [...again.abilities, repeat({ energy: 2 })] };
    expect(totalCostOf(held(neutral.maraiSpire, "p1", [card]), "p1", "again", { payRepeats: [0] }).energy).toBe(2);
    expect(totalCostOf(held(neutral.maraiSpire, "p1", [card]), "p1", "again", {}).energy).toBe(1);
    expect(totalCostOf(held(neutral.maraiSpire, "p2", [card]), "p1", "again", { payRepeats: [0] }).energy).toBe(3);
    expect(totalCostOf(held(neutral.maraiSpire, null, [card]), "p1", "again", { payRepeats: [0] }).energy).toBe(3);
  });

  it("Ornn's Forge: your first non-token gear each turn costs [1] less", () => {
    const cards = [gearCard("g1", { cost: cost({ energy: 2 }) }), gearCard("g2", { cost: cost({ energy: 2 }) }), gearCard("tok", { cost: cost({ energy: 2 }), isToken: true })];
    const state = held(neutral.ornnsForge, "p1", [...cards, unit("holder")], {
      p1: { hand: ["g1", "g2"], runePool: pool({ energy: 3 }) },
      permanents: [{ cardId: "holder", location: NORTH }],
    });
    expect(totalCostOf(state, "p1", "g1", {}).energy).toBe(1);
    expect(totalCostOf(state, "p1", "tok", {}).energy).toBe(2);
    expect(totalCostOf(state, "p2", "g1", {}).energy).toBe(2);
    const played = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "g1" })).state;
    expect(played.permanents.g1).toBeDefined();
    expect(played.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(played, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(2);
    expect(totalCostOf(played, "p1", "g2", {}).energy).toBe(2);
    expect(totalCostOf(held(neutral.ornnsForge, null, cards), "p1", "g1", {}).energy).toBe(2);
  });

  it("Piltovan Forge: your first gear activated ability each turn costs [1] less", () => {
    const tool = gearCard("tool", { abilities: [activated([{ kind: "pay", cost: cost({ energy: 2 }) }], draw(1))] });
    const state = held(neutral.piltovanForge, "p1", [tool, unit("holder"), unit("d1"), unit("d2")], {
      p1: { mainDeck: ["d1", "d2"], runePool: pool({ energy: 3 }) },
      permanents: [{ cardId: "tool" }, { cardId: "holder", location: NORTH }],
    });
    const once = settle(take(state, { type: "activateAbility", playerId: "p1", sourceId: "tool", abilityIndex: 0 })).state;
    expect(seatOf(once, "p1").hand).toEqual(["d1"]);
    // 3 Energy less the discounted [1]; the second use costs the full [2].
    const twice = settle(take(once, { type: "activateAbility", playerId: "p1", sourceId: "tool", abilityIndex: 0 })).state;
    expect(seatOf(twice, "p1").hand).toEqual(["d1", "d2"]);
    expect(seatOf(twice, "p1").runePool.buckets.reduce((sum, b) => sum + b.energy, 0)).toBe(0);
    // An opponent's forge is no help.
    const theirs = held(neutral.piltovanForge, "p2", [tool, unit("d1")], { p1: { mainDeck: ["d1"], runePool: pool({ energy: 1 }) }, permanents: [{ cardId: "tool" }] });
    expect(applyAction(theirs, { type: "activateAbility", playerId: "p1", sourceId: "tool", abilityIndex: 0 }).ok).toBe(false);
  });

  it("Risen Altar: [Empower] costs of your units here cost [1] or [A] less", () => {
    const state = held(neutral.risenAltar, "p1", [unit("here"), unit("away"), unit("foe")], {
      permanents: [{ cardId: "here", location: NORTH }, { cardId: "away" }, { cardId: "foe", controller: "p2", location: NORTH }],
    });
    expect(discountAbilityCost(state, "p1", "here", true, cost({ energy: 2, anyPower: 1 }))).toMatchObject({ energy: 1, anyPower: 1 });
    expect(discountAbilityCost(state, "p1", "here", true, cost({ anyPower: 1 }))).toMatchObject({ energy: 0, anyPower: 0 });
    // Not another ability, not a unit elsewhere, not an opponent's unit.
    expect(discountAbilityCost(state, "p1", "here", false, cost({ energy: 2 })).energy).toBe(2);
    expect(discountAbilityCost(state, "p1", "away", true, cost({ energy: 2 })).energy).toBe(2);
    expect(discountAbilityCost(state, "p2", "foe", true, cost({ energy: 2 })).energy).toBe(2);
  });

  it("Sandswept Tomb: a spell choosing a unit here friendly to it costs [A] less, for either player", () => {
    const zap = spellDoing("zap", buff(0), [{ type: "unit" }], { cost: cost({ energy: 1, anyPower: 2 }) });
    for (const controller of ["p1", "p2", null] as const) {
      const state = held(neutral.sandsweptTomb, controller, [zap, unit("mine"), unit("theirs"), unit("away")], {
        permanents: [{ cardId: "mine", location: NORTH }, { cardId: "theirs", controller: "p2", location: NORTH }, { cardId: "away" }],
      });
      expect(totalCostOf(state, "p1", "zap", { targets: ["mine"] }).anyPower).toBe(1);
      expect(totalCostOf(state, "p1", "zap", { targets: ["theirs"] }).anyPower).toBe(2);
      expect(totalCostOf(state, "p1", "zap", { targets: ["away"] }).anyPower).toBe(2);
      expect(totalCostOf(state, "p2", "zap", { targets: ["theirs"] }).anyPower).toBe(1);
    }
  });

  it("Mystic Vortex: during showdowns here, cards with [Reaction] cost [A] more", () => {
    const quick = spellDoing("quick", draw(1), [], { cost: cost({ energy: 1 }), keywords: ["reaction"] });
    const slow = spellDoing("slow", draw(1), [], { cost: cost({ energy: 1 }) });
    for (const controller of ["p1", null] as const) {
      const calm = makeState({
        cards: [field(neutral.mysticVortex), unit("bf-south", { type: "battlefield" }), quick, slow],
        battlefields: [controller === null ? "bf-north" : ["bf-north", controller], "bf-south"],
      });
      const showdownAt = (battlefieldId: string): GameState => ({ ...calm, showdown: { battlefieldId, attacker: "p1", focus: "p1", consecutivePasses: 0 } });
      expect(totalCostOf(calm, "p1", "quick", {}).anyPower).toBe(0);
      expect(totalCostOf(showdownAt("bf-north"), "p1", "quick", {}).anyPower).toBe(1);
      expect(totalCostOf(showdownAt("bf-north"), "p2", "quick", {}).anyPower).toBe(1);
      expect(totalCostOf(showdownAt("bf-north"), "p1", "slow", {}).anyPower).toBe(0);
      expect(totalCostOf(showdownAt("bf-south"), "p1", "quick", {}).anyPower).toBe(0);
      // R811.1.b — a facedown card has [Reaction], whatever it prints.
      const hidden: GameState = { ...showdownAt("bf-north"), facedown: { "bf-north": { cardId: "slow", controller: "p1", hiddenOnTurn: 0 } } };
      expect(totalCostOf(hidden, "p1", "slow", { ignoreBaseCost: true })).toMatchObject({ energy: 0, anyPower: 1 });
    }
  });

  it("Dragon Roost: any player may pay [A][A] more to play a Dragon to this battlefield", () => {
    const board = (controller: PlayerId | null, universalPower: number) =>
      held(neutral.dragonRoost, controller, [unit("drake", { tags: ["Dragon"], cost: cost({ energy: 1 }) }), unit("plain", { cost: cost({ energy: 1 }) })], {
        p1: { hand: ["drake", "plain"], runePool: pool({ energy: 5, universalPower }) },
      });
    const open = board(null, 2);
    expect(totalCostOf(open, "p1", "drake", { destination: NORTH })).toMatchObject({ energy: 1, anyPower: 2 });
    expect(totalCostOf(open, "p1", "drake", { destination: BASE })).toMatchObject({ energy: 1, anyPower: 0 });
    const done = settle(take(open, { type: "playUnitFromHand", playerId: "p1", cardId: "drake", destination: NORTH })).state;
    expect(done.permanents.drake?.location).toEqual(NORTH);
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0)).toBe(0);
    // Only a Dragon, only with the [A][A], and an opponent's Roost serves too.
    expect(applyAction(open, { type: "playUnitFromHand", playerId: "p1", cardId: "plain", destination: NORTH }).ok).toBe(false);
    expect(applyAction(board(null, 1), { type: "playUnitFromHand", playerId: "p1", cardId: "drake", destination: NORTH }).ok).toBe(false);
    expect(applyAction(board("p2", 2), { type: "playUnitFromHand", playerId: "p1", cardId: "drake", destination: NORTH }).ok).toBe(true);
    // A battlefield you already control is a valid place without paying.
    expect(totalCostOf(board("p1", 0), "p1", "drake", { destination: NORTH }).anyPower).toBe(0);
    expect(legalActions(open, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "drake" && a.destination?.kind === "battlefield")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Hold.
// ---------------------------------------------------------------------------

const energyLeft = (state: GameState, player: PlayerId = "p1") =>
  seatOf(state, player).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);
const named = (state: GameState, name: string) =>
  Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === name);

describe("Hallowed Tomb", () => {
  const setup = (champion: CardId | null): Setup => ({
    cards: [unit("champ"), unit("other")],
    p1: { chosenChampion: "champ", trash: ["champ"], champion },
  });
  it("when you hold here, you may return your Chosen Champion from the trash to an empty Champion Zone", () => {
    const run = hold(neutral.hallowedTomb, setup(null), yes);
    expect(fired(run.events)).toBe(1);
    expect(seatOf(run.state, "p1").champion).toBe("champ");
    expect(seatOf(run.state, "p1").trash).not.toContain("champ");
  });
  it("declined, or with the zone taken, it stays in the trash", () => {
    expect(seatOf(hold(neutral.hallowedTomb, setup(null), no).state, "p1").trash).toContain("champ");
    const full = hold(neutral.hallowedTomb, setup("other"), yes).state;
    expect(seatOf(full, "p1").champion).toBe("other");
    expect(seatOf(full, "p1").trash).toContain("champ");
  });
});

describe("Navori Fighting Pit", () => {
  it("when you hold here, buff a unit here", () => {
    const run = hold(neutral.navoriFightingPit, { cards: [unit("away", { might: 2 })], permanents: [{ cardId: "away" }] });
    expect(fired(run.events)).toBe(1);
    expect(run.state.permanents.ally?.buffed).toBe(true);
    expect(mightOf(run.state, "ally")).toBe(3);
    expect(run.state.permanents.away?.buffed).not.toBe(true);
  });
});

describe("Power Nexus", () => {
  it("when you hold here, you may pay [A][A][A][A] to score 1 point", () => {
    const run = hold(neutral.powerNexus, { runes: 4 }, yes);
    expect(fired(run.events)).toBe(1);
    // One for the hold, one bought with the four runes.
    expect(seatOf(run.state, "p1").points).toBe(2);
    expect(run.events.some((e) => e.type === "costPaid" && e.cardId === "bf-north" && e.cost.anyPower === 4)).toBe(true);
  });
  it("declined, or unaffordable, only the hold scores", () => {
    expect(seatOf(hold(neutral.powerNexus, { runes: 4 }, no).state, "p1").points).toBe(1);
    expect(seatOf(hold(neutral.powerNexus, { runes: 3 }, yes).state, "p1").points).toBe(1);
  });
});

describe("Reckoner's Arena", () => {
  it("when you hold here, the conquer effects of units here activate", () => {
    const victor = unit("victor", {
      might: 2,
      abilities: [{ kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "conquer" }, effect: draw(1) }],
    });
    const run = hold(neutral.reckonersArena, { here: [], cards: [victor, { ...victor, id: "idle" }], permanents: [{ cardId: "victor", location: NORTH }, { cardId: "idle" }] });
    expect(fired(run.events)).toBe(1);
    expect(fired(run.events, "victor")).toBe(1);
    expect(fired(run.events, "idle")).toBe(0);
    // The conquer effect's draw, and the Draw Phase's.
    expect(seatOf(run.state, "p1").hand).toEqual(["d1", "d2"]);
  });
});

describe("The Academy", () => {
  it("when you hold here, your next spell this turn has [Repeat] equal to its cost", () => {
    const study = spellDoing("study", draw(1), [], { cost: cost({ energy: 2 }) });
    const run = hold(neutral.theAcademy, { cards: [study, { ...study, id: "study2" }, unit("d4"), unit("d5")], p1: { hand: ["study", "study2"], mainDeck: ["d1", "d2", "d3", "d4", "d5"] } });
    expect(fired(run.events)).toBe(1);
    const mine: GameState = { ...run.state, players: { ...run.state.players, p1: { ...run.state.players.p1!, runePool: pool({ energy: 6 }) } } };
    expect(mine.turn.player).toBe("p1");
    expect(totalCostOf(mine, "p1", "study", { payRepeats: [0] }).energy).toBe(4);
    const before = seatOf(mine, "p1").hand.length;
    const done = settle(take(mine, { type: "playSpell", playerId: "p1", cardId: "study", payRepeats: [0] })).state;
    // The spell left the hand and drew twice.
    expect(seatOf(done, "p1").hand.length).toBe(before - 1 + 2);
    expect(energyLeft(done)).toBe(2);
    // Only the next spell: the second has no [Repeat] to pay.
    expect(applyAction(done, { type: "playSpell", playerId: "p1", cardId: "study2", payRepeats: [0] }).ok).toBe(false);
  });
});

describe("The Grand Plaza", () => {
  const crowd = (count: number) => Array.from({ length: count }, (_, i) => `u${i}`);
  it("when you hold here with 7 or more units here, you win the game", () => {
    const run = hold(neutral.theGrandPlaza, { here: crowd(7) });
    expect(fired(run.events)).toBe(1);
    expect(run.state.winner).toBe("p1");
  });
  it("six is not enough", () => {
    const run = hold(neutral.theGrandPlaza, { here: crowd(6) });
    expect(fired(run.events)).toBe(0);
    expect(run.state.winner).toBeNull();
  });
});

describe("The Papertree", () => {
  it("when you hold here, each player channels 1 rune exhausted", () => {
    const run = hold(neutral.thePapertree, {
      cards: [runeCard("a1", "calm"), runeCard("b1", "calm")],
      p1: { runeDeck: ["a1"] },
      p2: { runeDeck: ["b1"] },
    });
    expect(fired(run.events)).toBe(1);
    expect(seatOf(run.state, "p1").runes).toEqual(["a1"]);
    expect(seatOf(run.state, "p2").runes).toEqual(["b1"]);
    expect(run.state.runes.a1?.exhausted).toBe(true);
    expect(run.state.runes.b1?.exhausted).toBe(true);
  });
});

describe("Vaults of Helia", () => {
  it("when you hold here, your non-token units cost [1] more this turn", () => {
    const run = hold(neutral.vaultsOfHelia, { cards: [unit("recruit", { cost: cost({ energy: 2 }) }), unit("tok", { cost: cost({ energy: 2 }), isToken: true }), gearCard("gear", { cost: cost({ energy: 2 }) })] });
    expect(fired(run.events)).toBe(1);
    expect(totalCostOf(run.state, "p1", "recruit", {}).energy).toBe(3);
    expect(totalCostOf(run.state, "p1", "tok", {}).energy).toBe(2);
    expect(totalCostOf(run.state, "p1", "gear", {}).energy).toBe(2);
    expect(totalCostOf(run.state, "p2", "recruit", {}).energy).toBe(2);
    // "This turn": gone once p1's turn ends.
    const next = settle(take(run.state, { type: "endTurn", playerId: "p1" })).state;
    expect(totalCostOf(next, "p1", "recruit", {}).energy).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Conquer.
// ---------------------------------------------------------------------------

describe("Monastery of Hirana", () => {
  const buffed = (state: GameState): GameState => ({ ...state, permanents: { ...state.permanents, ally: { ...state.permanents.ally!, buffed: true } } });
  it("when you conquer here, you may spend a buff to draw 1", () => {
    const run = conquer(neutral.monasteryOfHirana, { tweak: buffed }, yesNaming("ally"));
    expect(fired(run.events)).toBe(1);
    expect(run.state.permanents.ally?.buffed).not.toBe(true);
    expect(seatOf(run.state, "p1").hand).toEqual(["d1"]);
  });
  it("declined, the buff stays; with no buff there is nothing to spend", () => {
    const kept = conquer(neutral.monasteryOfHirana, { tweak: buffed }, no).state;
    expect(kept.permanents.ally?.buffed).toBe(true);
    expect(seatOf(kept, "p1").hand).toEqual([]);
    expect(seatOf(conquer(neutral.monasteryOfHirana, {}, yesNaming("ally")).state, "p1").hand).toEqual([]);
  });
});

describe("Protective Sands", () => {
  it("when you conquer here with 4 or fewer runes, you may pay [1] to draw 1", () => {
    const run = conquer(neutral.protectiveSands, { runes: 4, p1: { runePool: pool({ energy: 1 }) } }, yes);
    expect(fired(run.events)).toBe(1);
    expect(seatOf(run.state, "p1").hand).toEqual(["d1"]);
    expect(energyLeft(run.state)).toBe(0);
  });
  it("not with 5 runes, and not when declined", () => {
    const five = conquer(neutral.protectiveSands, { runes: 5, p1: { runePool: pool({ energy: 1 }) } }, yes);
    expect(fired(five.events)).toBe(0);
    expect(seatOf(five.state, "p1").hand).toEqual([]);
    expect(seatOf(conquer(neutral.protectiveSands, { runes: 4, p1: { runePool: pool({ energy: 1 }) } }, no).state, "p1").hand).toEqual([]);
  });
});

describe("Sigil of the Storm", () => {
  it("when you conquer here, recycle one of your runes", () => {
    const run = conquer(neutral.sigilOfTheStorm, { runes: 2 }, naming("p1-rune1"));
    expect(fired(run.events)).toBe(1);
    expect(seatOf(run.state, "p1").runes).toEqual(["p1-rune0"]);
    expect(seatOf(run.state, "p1").runeDeck).toEqual(["p1-rune1"]);
    expect(run.state.runes["p1-rune1"]).toBeUndefined();
  });
  it("is not optional: an only rune goes without asking", () => {
    const run = conquer(neutral.sigilOfTheStorm, { runes: 1 });
    expect(seatOf(run.state, "p1").runes).toEqual([]);
    expect(seatOf(run.state, "p1").runeDeck).toEqual(["p1-rune0"]);
  });
});

describe("The Candlelit Sanctum", () => {
  it("when you conquer here, look at the top two cards and recycle any of them", () => {
    const asked = take(
      makeState({
        p1: { mainDeck: ["d1", "d2", "d3"] },
        cards: [field(neutral.theCandlelitSanctum), unit("ally"), unit("d1"), unit("d2"), unit("d3")],
        permanents: [{ cardId: "ally" }],
        battlefields: ["bf-north"],
      }),
      { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH },
    );
    const run = untilAsked(asked);
    const prompt = run.state.pending?.prompt;
    expect(prompt?.kind).toBe("predict");
    expect(prompt?.kind === "predict" ? [...prompt.legal].sort() : []).toEqual(["d1", "d2"]);
    // Recycle the top card, keep the second.
    const done = settle(take(run.state, { type: "decide", playerId: "p1", targets: ["d1"] }));
    expect(fired([...run.events, ...done.events])).toBe(1);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "d3", "d1"]);
  });
});

describe("Trapping Grounds", () => {
  const attack = (defender: number) => {
    const state = makeState({
      cards: [field(neutral.trappingGrounds), unit("ally", { might: 5 }), unit("weak", { might: defender })],
      permanents: [{ cardId: "ally" }, { cardId: "weak", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }));
  };
  it("when you conquer here having assigned 3 or more excess damage, play a Bird", () => {
    const run = attack(1);
    expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(fired(run.events)).toBe(1);
    const birds = named(run.state, "Bird");
    expect(birds).toHaveLength(1);
    expect(birds[0]?.location).toEqual(BASE);
    expect(mightOf(run.state, birds[0]!.cardId)).toBe(1);
    expect(keywordsOf(run.state, birds[0]!.cardId)).toContain("deflect");
  });
  it("not with less excess", () => {
    const run = attack(3);
    expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(named(run.state, "Bird")).toHaveLength(0);
  });
});

describe("Treasure Hoard", () => {
  it("when you conquer here, you may pay [1] to play a Gold exhausted", () => {
    const run = conquer(neutral.treasureHoard, { p1: { runePool: pool({ energy: 1 }) } }, yes);
    expect(fired(run.events)).toBe(1);
    const gold = named(run.state, "Gold");
    expect(gold).toHaveLength(1);
    expect(gold[0]?.exhausted).toBe(true);
    expect(energyLeft(run.state)).toBe(0);
  });
  it("no Gold when declined or unaffordable", () => {
    expect(named(conquer(neutral.treasureHoard, { p1: { runePool: pool({ energy: 1 }) } }, no).state, "Gold")).toHaveLength(0);
    expect(named(conquer(neutral.treasureHoard, { p1: { runePool: pool() } }, yes).state, "Gold")).toHaveLength(0);
  });
});

describe("Veiled Temple", () => {
  const setup: Setup = {
    cards: [gearCard("blade", { tags: ["Equipment"], attachment: { mightBonus: 2 } }), gearCard("relic"), unit("host", { might: 1 })],
    permanents: [{ cardId: "host" }, { cardId: "blade", exhausted: true, attachedTo: "host" }, { cardId: "relic", exhausted: true }],
  };
  const detach = (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === "Detach it");
  const keep = (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === "Decline");
  it("when you conquer here, you may ready a friendly gear, and detach it if it's an Equipment", () => {
    const run = conquer(neutral.veiledTemple, setup, (o) => yes(o) ?? naming("blade")(o) ?? detach(o));
    expect(fired(run.events)).toBe(1);
    expect(run.state.permanents.blade?.exhausted).toBe(false);
    expect(run.state.permanents.blade?.attachedTo).toBeUndefined();
    expect(mightOf(run.state, "host")).toBe(1);
  });
  it("the detach is its own choice, and a plain gear is only readied", () => {
    const kept = conquer(neutral.veiledTemple, setup, (o) => yes(o) ?? naming("blade")(o) ?? keep(o)).state;
    expect(kept.permanents.blade?.exhausted).toBe(false);
    expect(kept.permanents.blade?.attachedTo).toBe("host");
    const plain = conquer(neutral.veiledTemple, setup, (o) => yes(o) ?? naming("relic")(o));
    expect(plain.state.permanents.relic?.exhausted).toBe(false);
    expect(plain.state.pending).toBeNull();
    const declined = conquer(neutral.veiledTemple, setup, no).state;
    expect(declined.permanents.blade?.exhausted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Defend.
// ---------------------------------------------------------------------------

describe("Fortified Position", () => {
  it("when you defend here, a chosen unit gains [Shield 2] this combat", () => {
    const run = defend(neutral.fortifiedPosition, {}, naming("guard"));
    expect(fired(run.events)).toBe(1);
    // 3 Might and Shield 2 against 4: the guard lives and the raider dies.
    expect(run.state.permanents.guard).toBeDefined();
    expect(run.state.permanents.raider).toBeUndefined();
    expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
    // "This combat": the Shield is gone with it.
    expect(keywordsOf(run.state, "guard")).not.toContain("shield");
  });
  it("without it the guard falls", () => {
    const run = defend(unit("x", { type: "battlefield" }));
    expect(run.state.permanents.guard).toBeUndefined();
  });
});

describe("Ravenbloom Conservatory", () => {
  it("when you defend here, a spell on top of your deck goes to your hand", () => {
    const run = defend(neutral.ravenbloomConservatory, { cards: [spellDoing("d1", draw(1))] });
    expect(fired(run.events)).toBe(1);
    expect(seatOf(run.state, "p1").hand).toEqual(["d1"]);
    expect(seatOf(run.state, "p1").mainDeck).toEqual(["d2"]);
  });
  it("anything else is recycled", () => {
    const run = defend(neutral.ravenbloomConservatory);
    expect(seatOf(run.state, "p1").hand).toEqual([]);
    expect(seatOf(run.state, "p1").mainDeck).toEqual(["d2", "d1"]);
  });
});

describe("Reaver's Row", () => {
  it("when you defend here, you may move a friendly unit here to base", () => {
    const run = defend(neutral.reaversRow, {}, yesNaming("guard"));
    expect(fired(run.events)).toBe(1);
    expect(run.state.permanents.guard?.location).toEqual(BASE);
    expect(run.state.permanents.raider?.location).toEqual(NORTH);
  });
  it("declined, the guard stays and fights", () => {
    const run = defend(neutral.reaversRow, {}, no);
    expect(run.state.permanents.guard).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Beginning Phase.
// ---------------------------------------------------------------------------

describe("Dusk Rose Lab", () => {
  it("at the start of your Beginning Phase, you may kill a unit you control here to draw 1, before scoring", () => {
    const run = hold(neutral.duskRoseLab, {}, yesNaming("ally"));
    expect(fired(run.events)).toBe(1);
    expect(run.state.permanents.ally).toBeUndefined();
    // The Lab's draw and the Draw Phase's.
    expect(seatOf(run.state, "p1").hand).toEqual(["d1", "d2"]);
    // Before scoring: with the unit gone there is nothing to hold with.
    expect(seatOf(run.state, "p1").points).toBe(0);
  });
  it("declined, the unit holds as usual", () => {
    const run = hold(neutral.duskRoseLab, {}, no);
    expect(run.state.permanents.ally).toBeDefined();
    expect(seatOf(run.state, "p1").hand).toEqual(["d1"]);
    expect(seatOf(run.state, "p1").points).toBe(1);
  });
  it("is silent in an opponent's Beginning Phase", () => {
    const state = makeState({
      p2: { mainDeck: ["e1"] },
      cards: [field(neutral.duskRoseLab), unit("ally"), unit("e1")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    expect(fired(settle(take(state, { type: "endTurn", playerId: "p1" }), yesNaming("ally")).events)).toBe(0);
  });
});

describe("Frozen Fortress", () => {
  const damaged = (events: GameEvent[]) => events.flatMap((e) => (e.type === "damageDealt" ? [e.cardId] : []));
  it("at the start of each player's Beginning Phase, deals 1 to each unit here", () => {
    const run = hold(neutral.frozenFortress, { here: ["ally", "frail"], cards: [unit("away", { might: 2 })], permanents: [{ cardId: "away" }] });
    expect(fired(run.events)).toBe(1);
    expect(damaged(run.events).sort()).toEqual(["ally", "frail"]);
  });
  it("kills a 1-Might unit before it can hold, in an opponent's Beginning Phase too", () => {
    const state = makeState({
      p2: { mainDeck: ["e1"] },
      cards: [field(neutral.frozenFortress), unit("ally", { might: 1 }), unit("e1")],
      permanents: [{ cardId: "ally", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const run = settle(take(state, { type: "endTurn", playerId: "p1" }));
    expect(fired(run.events)).toBe(1);
    expect(run.state.permanents.ally).toBeUndefined();
    const mine = hold(neutral.frozenFortress, { here: [], cards: [unit("lone", { might: 1 })], permanents: [{ cardId: "lone", location: NORTH }] });
    expect(mine.state.permanents.lone).toBeUndefined();
    expect(seatOf(mine.state, "p1").points).toBe(0);
  });
});

/** An uncontrolled bf-north as `mover`'s turn `number` ends and the next player's begins. */
function passTo(card: CardInstance, number: number, mover: PlayerId = "p1") {
  const state = makeState({
    p1: { mainDeck: ["d1", "d2"], runeDeck: ["a1", "a2", "a3", "a4"] },
    p2: { mainDeck: ["e1", "e2"], runeDeck: ["b1", "b2", "b3", "b4"] },
    cards: [field(card), unit("d1"), unit("d2"), unit("e1"), unit("e2"), ...["a1", "a2", "a3", "a4", "b1", "b2", "b3", "b4"].map((id) => runeCard(id, "calm"))],
    battlefields: ["bf-north"],
  });
  return settle(take({ ...state, turn: { player: mover, phase: "main", number } }, { type: "endTurn", playerId: mover }));
}

describe("Obelisk of Power", () => {
  it("at the start of each player's first Beginning Phase, that player channels 1 rune", () => {
    const second = passTo(neutral.obeliskOfPower, 1);
    expect(fired(second.events)).toBe(1);
    // The Obelisk's one on top of what the Channel Phase gives anyway.
    const usual = seatOf(passTo(unit("x", { type: "battlefield" }), 1).state, "p2").runes.length;
    expect(seatOf(second.state, "p2").runes).toHaveLength(usual + 1);
    expect(seatOf(second.state, "p1").runes).toHaveLength(0);
  });
  it("only the first: a later Beginning Phase channels the usual two", () => {
    const later = passTo(neutral.obeliskOfPower, 2, "p2");
    expect(fired(later.events)).toBe(0);
    expect(seatOf(later.state, "p1").runes).toHaveLength(2);
  });
});

describe("The Arena's Greatest", () => {
  it("at the start of each player's first Beginning Phase, that player gains 1 point, with nobody in control", () => {
    const second = passTo(neutral.theArenasGreatest, 1);
    expect(second.state.battlefields["bf-north"]?.controller).toBeNull();
    expect(fired(second.events)).toBe(1);
    expect(seatOf(second.state, "p2").points).toBe(1);
    expect(seatOf(second.state, "p1").points).toBe(0);
  });
  it("only the first", () => {
    const later = passTo(neutral.theArenasGreatest, 2, "p2");
    expect(fired(later.events)).toBe(0);
    expect(seatOf(later.state, "p1").points).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Watching players.
// ---------------------------------------------------------------------------

describe("Valley of Idols", () => {
  const board = (player: PlayerId, energy: number): GameState => {
    const state = makeState({
      [player]: { hand: ["fresh"], runePool: pool({ energy }) },
      cards: [field(neutral.valleyOfIdols), unit("fresh", { might: 2 }), unit("ally")],
      permanents: [{ cardId: "ally", controller: player, location: NORTH }],
      battlefields: [["bf-north", player]],
    });
    return { ...state, turn: { ...state.turn, player } };
  };
  it("when a player plays a unit here, they may pay [1] to buff it", () => {
    const run = settle(take(board("p1", 1), { type: "playUnitFromHand", playerId: "p1", cardId: "fresh", destination: NORTH }), yes);
    expect(fired(run.events)).toBe(1);
    expect(run.state.permanents.fresh?.buffed).toBe(true);
    expect(mightOf(run.state, "fresh")).toBe(3);
    expect(energyLeft(run.state)).toBe(0);
  });
  it("'they' is whoever played it; declining or playing elsewhere buffs nothing", () => {
    const theirs = settle(take(board("p2", 1), { type: "playUnitFromHand", playerId: "p2", cardId: "fresh", destination: NORTH }), yes);
    expect(theirs.state.permanents.fresh?.buffed).toBe(true);
    expect(energyLeft(theirs.state, "p2")).toBe(0);
    const declined = settle(take(board("p1", 1), { type: "playUnitFromHand", playerId: "p1", cardId: "fresh", destination: NORTH }), no).state;
    expect(declined.permanents.fresh?.buffed).not.toBe(true);
    const home = settle(take(board("p1", 1), { type: "playUnitFromHand", playerId: "p1", cardId: "fresh", destination: BASE }), yes);
    expect(fired(home.events)).toBe(0);
  });
});

describe("Ripper's Bay", () => {
  const board = (where: Location, energy = 1) =>
    makeState({
      p1: { hand: ["gust"] },
      p2: { runeDeck: ["b1"], runePool: pool({ energy }) },
      cards: [field(neutral.rippersBay), unit("foe"), runeCard("b1", "calm"), spellDoing("gust", { op: "returnToHand", targetIndex: 0 }, [{ type: "unit" }])],
      permanents: [{ cardId: "foe", controller: "p2", location: where }],
      battlefields: [where.kind === "battlefield" ? ["bf-north", "p2"] : "bf-north"],
    });
  it("when a unit here returns to a player's hand, that player may pay [1] to channel 1 rune exhausted", () => {
    const run = settle(take(board(NORTH), { type: "playSpell", playerId: "p1", cardId: "gust", targets: ["foe"] }), yes);
    expect(fired(run.events)).toBe(1);
    expect(seatOf(run.state, "p2").hand).toEqual(["foe"]);
    expect(seatOf(run.state, "p2").runes).toEqual(["b1"]);
    expect(run.state.runes.b1?.exhausted).toBe(true);
    expect(energyLeft(run.state, "p2")).toBe(0);
  });
  it("not from elsewhere, and not unpaid", () => {
    const away = settle(take(board(THEIR_BASE), { type: "playSpell", playerId: "p1", cardId: "gust", targets: ["foe"] }), yes);
    expect(fired(away.events)).toBe(0);
    expect(seatOf(away.state, "p2").runes).toEqual([]);
    const declined = settle(take(board(NORTH), { type: "playSpell", playerId: "p1", cardId: "gust", targets: ["foe"] }), no).state;
    expect(seatOf(declined, "p2").runes).toEqual([]);
    const broke = settle(take(board(NORTH, 0), { type: "playSpell", playerId: "p1", cardId: "gust", targets: ["foe"] }), yes).state;
    expect(seatOf(broke, "p2").runes).toEqual([]);
  });
});

describe("The Dreaming Tree", () => {
  const bless = (id: string) => spellDoing(id, buff(0), [{ type: "unit" }]);
  const board = () =>
    makeState({
      p1: { hand: ["s1", "s2", "s3"], mainDeck: ["d1", "d2", "d3"] },
      cards: [field(neutral.theDreamingTree), bless("s1"), bless("s2"), bless("s3"), unit("mine"), unit("foe"), unit("away"), unit("d1"), unit("d2"), unit("d3")],
      permanents: [{ cardId: "mine", location: NORTH }, { cardId: "foe", controller: "p2", location: NORTH }, { cardId: "away" }],
      battlefields: [["bf-north", "p2"]],
    });
  const cast = (state: GameState, spell: string, target: string) => settle(take(state, { type: "playSpell", playerId: "p1", cardId: spell, targets: [target] }));
  it("the first time each turn a player chooses a friendly unit here with a spell, they draw 1", () => {
    const first = cast(board(), "s1", "mine");
    expect(fired(first.events)).toBe(1);
    expect(seatOf(first.state, "p1").hand).toEqual(["s2", "s3", "d1"]);
    expect(seatOf(first.state, "p2").hand).toEqual([]);
    const second = cast(first.state, "s2", "mine");
    expect(fired(second.events)).toBe(0);
    expect(seatOf(second.state, "p1").hand).toEqual(["s3", "d1"]);
  });
  it("not for an enemy unit here or a friendly unit elsewhere", () => {
    expect(fired(cast(board(), "s1", "foe").events)).toBe(0);
    expect(fired(cast(board(), "s1", "away").events)).toBe(0);
  });
});

describe("Forgotten Library", () => {
  const board = (controller: PlayerId | null, energy: number) =>
    makeState({
      p1: { hand: ["tome"], mainDeck: ["d1", "d2"], runePool: pool({ energy: 9 }) },
      cards: [field(neutral.forgottenLibrary), spellDoing("tome", buff(0), [{ type: "unit" }], { cost: cost({ energy }) }), unit("ally"), unit("holder"), unit("d1"), unit("d2")],
      // Whoever controls it has a unit there, or R190.4.c takes it away.
      permanents: [{ cardId: "ally" }, ...(controller === null ? [] : [{ cardId: "holder", controller, location: NORTH }])],
      battlefields: [controller === null ? "bf-north" : ["bf-north", controller]],
    });
  const cast = (state: GameState) => untilAsked(take(state, { type: "playSpell", playerId: "p1", cardId: "tome", targets: ["ally"] }));
  it("while you control it, a spell you spent [4] or more on Predicts", () => {
    const run = cast(board("p1", 4));
    expect(run.state.pending?.prompt.kind).toBe("predict");
    const done = settle(take(run.state, { type: "decide", playerId: "p1", targets: ["d1"] }));
    expect(fired([...run.events, ...done.events])).toBe(1);
    expect(seatOf(done.state, "p1").mainDeck).toEqual(["d2", "d1"]);
  });
  it("not for [3], and not while someone else or nobody controls it", () => {
    expect(fired(cast(board("p1", 3)).events)).toBe(0);
    expect(fired(cast(board("p2", 4)).events)).toBe(0);
    expect(fired(cast(board(null, 4)).events)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Altar of Blood.
// ---------------------------------------------------------------------------

describe("Altar of Blood", () => {
  const powerLeft = (state: GameState) => seatOf(state, "p2").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0);
  /** p1's 5-Might attacker meets p2's 2-Might guard at bf-north, held by p2. */
  const fight = (universalPower: number, prefer?: Parameters<typeof settle>[1]) => {
    const state = makeState({
      p2: { runePool: pool({ universalPower }) },
      cards: [field(neutral.altarOfBlood), unit("ally", { might: 5 }), unit("guard", { might: 2 })],
      permanents: [{ cardId: "ally" }, { cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), prefer);
  };
  const save = (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === "bf-north");
  const letDie = (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.[0] === "none");

  it("a unit that would die in combat here: its controller may pay [A][A][A] to heal, exhaust and recall it", () => {
    const run = fight(3, save);
    const guard = run.state.permanents.guard;
    expect(guard).toBeDefined();
    expect(guard?.location).toEqual(THEIR_BASE);
    expect(guard?.exhausted).toBe(true);
    expect(guard?.damage).toBe(0);
    expect(powerLeft(run.state)).toBe(0);
    expect(run.events.some((e) => e.type === "eventReplaced" && e.subject === "guard")).toBe(true);
    // It left, so the attacker conquers.
    expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
  });
  it("it is a 'may': declined, or unaffordable, the unit dies", () => {
    const declined = fight(3, letDie);
    expect(declined.state.permanents.guard).toBeUndefined();
    expect(powerLeft(declined.state)).toBe(3);
    const broke = fight(2, save);
    expect(broke.state.permanents.guard).toBeUndefined();
    expect(powerLeft(broke.state)).toBe(2);
  });
  it("R373.2: it has no 'once', so two units dying here together may each be paid for", () => {
    const pair = (universalPower: number) => {
      const state = makeState({
        p2: { runePool: pool({ universalPower }) },
        cards: [field(neutral.altarOfBlood), unit("ally", { might: 5 }), unit("g1", { might: 1 }), unit("g2", { might: 1 })],
        permanents: [{ cardId: "ally" }, { cardId: "g1", controller: "p2", location: NORTH }, { cardId: "g2", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"]],
      });
      return settle(take(state, { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH }), save).state;
    };
    const both = pair(6);
    expect(both.permanents.g1?.location).toEqual(THEIR_BASE);
    expect(both.permanents.g2?.location).toEqual(THEIR_BASE);
    expect(powerLeft(both)).toBe(0);
    // With [A][A][A] only, the second can no longer be paid for and dies.
    const one = pair(3);
    expect([one.permanents.g1, one.permanents.g2].filter((p) => p !== undefined)).toHaveLength(1);
    expect(powerLeft(one)).toBe(0);
  });
  it("only during combat: a spell's kill here is not replaced", () => {
    const state = makeState({
      p1: { hand: ["zap"] },
      p2: { runePool: pool({ universalPower: 3 }) },
      cards: [field(neutral.altarOfBlood), unit("guard", { might: 2 }), spellDoing("zap", dealDamage(5), [{ type: "unit" }])],
      permanents: [{ cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const run = settle(take(state, { type: "playSpell", playerId: "p1", cardId: "zap", targets: ["guard"] }), save);
    expect(run.state.permanents.guard).toBeUndefined();
    expect(powerLeft(run.state)).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// The ledger check.
// ---------------------------------------------------------------------------

describe("ledger", () => {
  it("every ability this file claims was actually fired", () => {
    expect([...EXERCISED].sort()).toEqual([...(COLLECTION_TARGETED["neutral"] ?? [])].sort());
  });
});
