import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { Effect } from "../src/abilities.js";
import { activated, createToken, dealDamage, draw, kill, modifyMight, passive, returnToHand, stun } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, controllerOf, keywordsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { seatOf } from "../src/state.js";
import { akshanMischievous, doransBlade } from "../src/decks/body-sfd.js";
import { jaxUnmatched, rabadonsDeathcrown } from "../src/decks/calm-sfd.js";
import { annieFiery, melNewlyAwakened } from "../src/decks/champions.js";
import { possession } from "../src/decks/chaos-ogn.js";
import { sivirMercenary } from "../src/decks/chaos-sfd.js";
import { rekSaiBreacher } from "../src/decks/fury-sfd.js";
import { endlessRiches } from "../src/decks/fury-ven.js";
import { bashfulBloom, purifier } from "../src/decks/legends.js";
import { lonelyPoro } from "../src/decks/masteryi.js";
import { hostileTakeover } from "../src/decks/multi.js";
import { temporalBreach } from "../src/decks/teemo.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * The stored-controller family of fixes (port/MISMATCHES.md): a take-control
 * effect adds a `setController` modifier and never writes `permanent.controller`
 * (R477.1.a), so everything that means "who controls this now" has to read
 * `controllerOf`. Each block plays its board through `applyAction`, so the
 * golden export (port/GOLDEN.md) carries it to the Rust port.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const P1_BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const RICH = pool({ energy: 40, power: { fury: 9, calm: 9, mind: 9, body: 9, chaos: 9, order: 9 }, universalPower: 9 });

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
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

const naming = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.includes(id));

const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const spellDoing = (id: string, effect: Effect, filters: TargetFilter[] = [{ type: "unit" }]): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ ...activated([], effect), ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
});
const gear = (id: string, extra: Partial<CardInstance> = {}): CardInstance => unit(id, { type: "gear", ...extra });
const equipment = (id: string): CardInstance => gear(id, { tags: ["Equipment"] });

const cast = (state: GameState, cardId: string, targets: CardId[] = [], playerId: PlayerId = "p1") =>
  settle(take(state, { type: "playSpell", playerId, cardId, targets }));
const onTurn = (state: GameState, player: PlayerId): GameState => ({
  ...state,
  turn: { player, phase: "main", number: state.turn.number + 1 },
});
/** Possession, R477.1.a: a `setController` modifier, and a recall to the taker's base. */
const possess = (state: GameState, target: CardId) => cast(state, "pos", [target]).state;
/** Akshan's "move an enemy gear to your base. You control it until I leave the board." */
const akshanTakes = (state: GameState, gearId: CardId) =>
  settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "ak", payOptional: true }), naming(gearId)).state;

const POSSESSION = as(possession, "pos");
const AKSHAN = as(akshanMischievous, "ak");

describe("Bonus Damage and Mel's extra -1 follow the current controller", () => {
  const board = (cards: CardInstance[], permanents: Parameters<typeof makeState>[0]["permanents"]) =>
    makeState({
      p1: { hand: ["pos", "zap", "ak"], runePool: RICH },
      p2: { hand: ["zap2"], runePool: RICH },
      cards: [POSSESSION, AKSHAN, spellDoing("zap", dealDamage(1)), spellDoing("zap2", dealDamage(1)), unit("dummy", { might: 20 }), ...cards],
      permanents: [{ cardId: "dummy" }, ...(permanents ?? [])],
      battlefields: [["bf-north", "p2"]],
    });

  it("a stolen Annie, Fiery: R191.5.a, the bonus is for the taker's spells, not her previous controller's", () => {
    const state = board([as(annieFiery, "annie"), unit("guard")], [
      { cardId: "annie", controller: "p2", location: NORTH },
      { cardId: "guard", controller: "p2", location: NORTH },
    ]);
    const taken = possess(state, "annie");
    expect(controllerOf(taken, "annie")).toBe("p1");
    const mine = cast(taken, "zap", ["dummy"]).state;
    expect(mine.permanents.dummy?.damage).toBe(2);
    const theirs = cast(onTurn(mine, "p2"), "zap2", ["dummy"], "p2").state;
    expect(theirs.permanents.dummy?.damage).toBe(3);
  });

  it("a stolen, Empowered Mel: the extra -1 is the taker's", () => {
    const start = board(
      [
        as(melNewlyAwakened, "mel"),
        unit("guard"),
        unit("foe", { might: 9 }),
        spellDoing("sap", modifyMight(-1, "thisTurn")),
        spellDoing("sap2", modifyMight(-1, "thisTurn")),
      ],
      [
        { cardId: "mel", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
        { cardId: "foe", controller: "p2" },
      ],
    );
    const state: GameState = {
      ...start,
      players: {
        ...start.players,
        p1: { ...seatOf(start, "p1"), hand: ["pos", "sap"] },
        p2: { ...seatOf(start, "p2"), hand: ["sap2"] },
      },
      permanents: { ...start.permanents, mel: { ...start.permanents.mel!, empowered: true } },
    };
    const taken = possess(state, "mel");
    const mine = cast(taken, "sap", ["foe"]).state;
    expect(mightOf(mine, "foe")).toBe(7);
    const theirs = cast(onTurn(mine, "p2"), "sap2", ["foe"], "p2").state;
    expect(mightOf(theirs, "foe")).toBe(6);
  });

  it("a stolen unit wearing Rabadon's Deathcrown: R718.3 and R718.5.f, the text is the unit's, the gear stays its controller's", () => {
    const state = board([as(rabadonsDeathcrown, "crown"), unit("wearer", { might: 2 }), unit("guard")], [
      { cardId: "wearer", controller: "p2", location: NORTH },
      { cardId: "crown", controller: "p2", location: NORTH, attachedTo: "wearer" },
      { cardId: "guard", controller: "p2", location: NORTH },
    ]);
    const taken = possess(state, "wearer");
    expect(controllerOf(taken, "wearer")).toBe("p1");
    expect(controllerOf(taken, "crown")).toBe("p2");
    const mine = cast(taken, "zap", ["dummy"]).state;
    expect(mine.permanents.dummy?.damage).toBe(4);
    const theirs = cast(onTurn(mine, "p2"), "zap2", ["dummy"], "p2").state;
    expect(theirs.permanents.dummy?.damage).toBe(5);
  });

  it("Akshan takes Rabadon's Deathcrown: the bonus comes with it", () => {
    const state = board([as(rabadonsDeathcrown, "crown"), unit("wearer", { might: 2 })], [
      { cardId: "wearer", controller: "p2" },
      { cardId: "crown", controller: "p2", attachedTo: "wearer" },
    ]);
    const taken = akshanTakes(state, "crown");
    expect(taken.permanents.crown?.attachedTo).toBe("ak");
    const mine = cast(taken, "zap", ["dummy"]).state;
    expect(mine.permanents.dummy?.damage).toBe(4);
    const theirs = cast(onTurn(mine, "p2"), "zap2", ["dummy"], "p2").state;
    expect(theirs.permanents.dummy?.damage).toBe(5);
  });
});

describe("owedOn's \"for each friendly unit\" follows the current controller", () => {
  const board = (p1Energy: number) =>
    makeState({
      p1: { legend: "bloom", hand: ["pos"], runePool: pool({ energy: 8 + p1Energy, power: { chaos: 3 } }) },
      p2: { legend: "bloom2", runePool: pool({ energy: 3 }) },
      cards: [POSSESSION, as(bashfulBloom, "bloom"), as(bashfulBloom, "bloom2"), unit("sprite", { keywords: ["temporary"] }), unit("guard")],
      permanents: [
        { cardId: "sprite", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });

  it("Bashful Bloom: a stolen [Temporary] unit discounts the taker's ability", () => {
    const taken = possess(board(3), "sprite");
    const used = applyAction(taken, { type: "activateAbility", playerId: "p1", sourceId: "bloom", abilityIndex: 0, targets: [] });
    expect(used.ok).toBe(true);
  });

  it("and no longer the player who lost it", () => {
    const taken = possess(board(3), "sprite");
    const used = applyAction(onTurn(taken, "p2"), { type: "activateAbility", playerId: "p2", sourceId: "bloom2", abilityIndex: 0, targets: [] });
    expect(used.ok).toBe(false);
  });
});

describe("layers read the current controller", () => {
  it("Sivir, Mercenary reads the Power her current controller spent (R824.1.c.1's reading)", () => {
    const state = makeState({
      p1: { hand: ["ht"], runePool: RICH },
      cards: [as(hostileTakeover, "ht"), as(sivirMercenary, "sivir")],
      permanents: [{ cardId: "sivir", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const taken = cast(state, "ht", ["sivir"]).state;
    expect(controllerOf(taken, "sivir")).toBe("p1");
    expect(seatOf(taken, "p1").powerSpentThisTurn).toBe(2);
    expect(mightOf(taken, "sivir")).toBe(6);
    expect(keywordsOf(taken, "sivir")).toContain("ganking");
  });

  const jaxBoard = () =>
    makeState({
      p1: { hand: ["pos", "inhand"], runePool: RICH },
      p2: { hand: ["inhand2"], runePool: RICH },
      cards: [
        POSSESSION,
        as(jaxUnmatched, "jax"),
        unit("guard"),
        equipment("onboard"),
        equipment("onboard2"),
        equipment("inhand"),
        equipment("inhand2"),
      ],
      permanents: [
        { cardId: "jax", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
        { cardId: "onboard" },
        { cardId: "onboard2", controller: "p2" },
      ],
      battlefields: [["bf-north", "p2"]],
    });

  it("a stolen Jax, Unmatched grants [Quick-Draw] to the taker's Equipment everywhere", () => {
    const taken = possess(jaxBoard(), "jax");
    expect(keywordsOf(taken, "onboard")).toContain("quickDraw");
    expect(keywordsOf(taken, "inhand")).toContain("quickDraw");
    expect(keywordsOf(taken, "onboard2")).not.toContain("quickDraw");
    expect(keywordsOf(taken, "inhand2")).not.toContain("quickDraw");
  });

  it("and the taker's Equipment in hand has [Reaction] for it, on a turn of theirs or not", () => {
    const taken = possess(jaxBoard(), "jax");
    const before = onTurn(
      {
        ...taken,
        players: { ...taken.players, p2: { ...seatOf(taken, "p2"), hand: ["bolt", "inhand2"] } },
        cards: { ...taken.cards, bolt: spellDoing("bolt", dealDamage(1)) },
      },
      "p2",
    );
    const played = take(before, { type: "playSpell", playerId: "p2", cardId: "bolt", targets: ["guard"] }).state;
    const onChain = take(played, { type: "passPriority", playerId: "p2" }).state;
    expect(onChain.priority).toBe("p1");
    expect(legalActions(onChain, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "inhand")).toBe(true);
  });

  it("a gear on the board does not take Jax's grant from a Jax it no longer shares a controller with", () => {
    // The gear's own controller decides (R718.5.e): Akshan's taken Equipment has
    // its grant from the taker's Jax, not from the Jax of the player it left.
    const state = makeState({
      p1: { hand: ["ak"], runePool: RICH },
      cards: [AKSHAN, as(jaxUnmatched, "jax"), as(doransBlade, "blade"), unit("wearer")],
      permanents: [
        { cardId: "jax", controller: "p2" },
        { cardId: "wearer", controller: "p2" },
        { cardId: "blade", controller: "p2", attachedTo: "wearer" },
      ],
    });
    expect(keywordsOf(state, "blade")).toContain("quickDraw");
    const taken = akshanTakes(state, "blade");
    expect(keywordsOf(taken, "blade")).not.toContain("quickDraw");
  });

  it("a stolen Rek'Sai, Breacher: units the taker plays from elsewhere have [Accelerate], the loser's do not", () => {
    const state = makeState({
      p1: { champion: "champ", hand: ["pos"], runePool: RICH },
      p2: { champion: "champ2" },
      cards: [POSSESSION, as(rekSaiBreacher, "reksai"), unit("guard"), unit("champ"), unit("champ2")],
      permanents: [
        { cardId: "reksai", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    expect(keywordsOf(state, "champ2")).toContain("accelerate");
    const taken = possess(state, "reksai");
    expect(keywordsOf(taken, "champ")).toContain("accelerate");
    expect(keywordsOf(taken, "champ2")).not.toContain("accelerate");
  });

  it("a stolen Rek'Sai, Breacher: a token the taker makes is offered [Accelerate]", () => {
    const state = makeState({
      p1: { hand: ["pos", "mint"], runePool: RICH },
      cards: [POSSESSION, as(rekSaiBreacher, "reksai"), unit("guard"), spellDoing("mint", createToken("recruit", 1), [])],
      permanents: [
        { cardId: "reksai", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    const taken = possess(state, "reksai");
    const minted = take(taken, { type: "playSpell", playerId: "p1", cardId: "mint", targets: [] });
    const passed = take(minted.state, { type: "passPriority", playerId: "p1" });
    const resolved = take(passed.state, { type: "passPriority", playerId: "p2" });
    expect(resolved.state.pending?.player).toBe("p1");
  });

  describe("Purifier: \"Your Equipment each give [Assault]\" is the gear's controller's Legend", () => {
    const board = (legends: { p1?: string; p2?: string }) =>
      makeState({
        p1: { hand: ["ak", "pos"], runePool: RICH, ...(legends.p1 === undefined ? {} : { legend: legends.p1 }) },
        p2: { ...(legends.p2 === undefined ? {} : { legend: legends.p2 }) },
        cards: [AKSHAN, POSSESSION, as(purifier, "pure"), as(doransBlade, "blade"), unit("wearer"), unit("guard")],
        permanents: [
          { cardId: "wearer", controller: "p2", location: NORTH },
          { cardId: "blade", controller: "p2", location: NORTH, attachedTo: "wearer" },
          { cardId: "guard", controller: "p2", location: NORTH },
        ],
        battlefields: [["bf-north", "p2"]],
      });

    it("Akshan's controller has Purifier: the gear he took gives it", () => {
      const taken = akshanTakes(board({ p1: "pure" }), "blade");
      expect(keywordsOf(taken, "ak")).toContain("assault");
    });
    it("the player he took it from has Purifier: it gives nothing now", () => {
      const state = board({ p2: "pure" });
      expect(keywordsOf(state, "wearer")).toContain("assault");
      const taken = akshanTakes(state, "blade");
      expect(keywordsOf(taken, "ak")).not.toContain("assault");
    });
    it("R718.5.f: a stolen wearer's Equipment is still its controller's, and still gives it", () => {
      const taken = possess(board({ p2: "pure" }), "wearer");
      expect(controllerOf(taken, "blade")).toBe("p2");
      expect(keywordsOf(taken, "wearer")).toContain("assault");
    });
  });
});
