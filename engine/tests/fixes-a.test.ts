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
import { leonaZealot } from "../src/decks/calm-ogn.js";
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
  const board = (cards: CardInstance[], permanents: NonNullable<Parameters<typeof makeState>[0]>["permanents"]) =>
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

describe("combat reads the current controller", () => {
  const stolenBeside = (mightOfFoe: number, mightOfGuard: number) =>
    makeState({
      p1: { hand: ["ht"], runePool: RICH },
      cards: [as(hostileTakeover, "ht"), unit("foe", { might: mightOfFoe }), unit("guard", { might: mightOfGuard })],
      permanents: [
        { cardId: "foe", controller: "p2", location: NORTH },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });

  it("R463: a unit taken beside its previous controller's units is a combat, not a showdown", () => {
    const done = cast(stolenBeside(5, 1), "ht", ["foe"]);
    expect(done.events.some((e) => e.type === "combatOpened")).toBe(true);
    expect(done.events.filter((e) => e.type === "designated")).toEqual([
      { type: "designated", playerId: "p1", cardId: "foe", designation: "attacker" },
      { type: "designated", playerId: "p2", cardId: "guard", designation: "defender" },
    ]);
  });

  it("R468.5: the survivor's current controller establishes control and conquers", () => {
    const done = cast(stolenBeside(5, 1), "ht", ["foe"]);
    expect(done.state.permanents.guard).toBeUndefined();
    expect(done.events.find((e) => e.type === "combatResolved")).toMatchObject({ winner: "p1", loser: "p2" });
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(seatOf(done.state, "p1").points).toBe(1);
    expect(seatOf(done.state, "p2").points).toBe(0);
  });

  it("combat damage on a stolen unit is reported against its current controller", () => {
    const done = cast(stolenBeside(5, 1), "ht", ["foe"]);
    expect(done.events).toContainEqual({ type: "damageDealt", playerId: "p1", cardId: "foe", amount: 1 });
    expect(done.events).toContainEqual({ type: "damageDealt", playerId: "p2", cardId: "guard", amount: 5 });
  });

  it("\"When a friendly unit attacks\" is the current controller's", () => {
    const watcher = (id: string): CardInstance =>
      unit(id, {
        abilities: [{ kind: "triggered", trigger: { on: "designated", subject: "friendly", designation: "attacker" }, effect: draw(1) }],
      });
    const start = stolenBeside(5, 1);
    const state: GameState = {
      ...start,
      cards: { ...start.cards, mine: watcher("mine"), theirs: watcher("theirs"), d1: unit("d1"), d2: unit("d2") },
      players: {
        ...start.players,
        p1: { ...seatOf(start, "p1"), mainDeck: ["d1"] },
        p2: { ...seatOf(start, "p2"), mainDeck: ["d2"] },
      },
      permanents: {
        ...start.permanents,
        mine: { cardId: "mine", controller: "p1", exhausted: false, location: P1_BASE, damage: 0 },
        theirs: { cardId: "theirs", controller: "p2", exhausted: false, location: P2_BASE, damage: 0 },
      },
    };
    const done = cast(state, "ht", ["foe"]).state;
    expect(seatOf(done, "p1").hand).toContain("d1");
    expect(seatOf(done, "p2").hand).not.toContain("d2");
  });

  it("R463.2: taking the only enemy out of a combat showdown ends the combat with no damage", () => {
    const start = makeState({
      p1: { runePool: RICH },
      p2: { runePool: RICH },
      cards: [as(hostileTakeover, "ht"), unit("mine", { might: 3 }), unit("raider", { might: 3 })],
      permanents: [
        { cardId: "mine", location: NORTH },
        { cardId: "raider", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = {
      ...start,
      turn: { player: "p2", phase: "main", number: 2 },
      facedown: { "bf-north": { cardId: "ht", controller: "p1", hiddenOnTurn: 1 } },
    };
    const moved = take(state, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH });
    expect(moved.state.showdown?.combat).toBe(true);
    const passed = take(moved.state, { type: "passFocus", playerId: "p2" });
    const done = cast(passed.state, "ht", ["raider"]);
    expect(controllerOf(done.state, "raider")).toBe("p1");
    expect(done.events.some((e) => e.type === "damageDealt")).toBe(false);
    // The path a side leaving takes (showdown.ts): no combat damage step, so no
    // combat result either (mechanic-survey.md, R468.3).
    expect(done.events.some((e) => e.type === "combatResolved")).toBe(false);
    expect(done.state.permanents.mine?.damage).toBe(0);
    expect(done.state.permanents.raider?.damage).toBe(0);
    expect(done.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(done.state.showdown).toBeNull();
  });

  describe("R740.2.a: Lonely Poro's \"alone\" is no other unit of its current controller there", () => {
    const board = () =>
      makeState({
        p1: { hand: ["pos", "slay"], runePool: RICH },
        p2: { mainDeck: ["d2"] },
        cards: [POSSESSION, spellDoing("slay", kill(0)), as(lonelyPoro, "poro"), unit("pal"), unit("guard"), unit("d2")],
        permanents: [
          { cardId: "poro", controller: "p2", location: NORTH },
          { cardId: "guard", controller: "p2", location: NORTH },
          { cardId: "pal" },
        ],
        battlefields: [["bf-north", "p2"]],
      });

    it("stolen, it dies beside a unit of its new controller: not alone", () => {
      const taken = possess(board(), "poro");
      expect(taken.permanents.poro?.location).toEqual(P1_BASE);
      const done = cast(taken, "slay", ["poro"]);
      expect(done.events.find((e) => e.type === "unitKilled")).toMatchObject({ cardId: "poro", alone: false });
      expect(seatOf(done.state, "p2").hand).not.toContain("d2");
    });

    it("stolen, it dies beside a unit of its old controller: alone", () => {
      const state = makeState({
        p1: { hand: ["ht"], runePool: RICH },
        p2: { mainDeck: ["d2"] },
        cards: [as(hostileTakeover, "ht"), as(lonelyPoro, "poro"), unit("guard", { might: 9 }), unit("d2")],
        permanents: [
          { cardId: "poro", controller: "p2", location: NORTH },
          { cardId: "guard", controller: "p2", location: NORTH },
        ],
        battlefields: [["bf-north", "p2"]],
      });
      const done = cast(state, "ht", ["poro"]);
      expect(done.events.find((e) => e.type === "unitKilled")).toMatchObject({ cardId: "poro", alone: true });
    });
  });

  describe("R149.3: a gear goes to its controller's base", () => {
    const board = () => {
      const start = makeState({
        p1: { hand: ["slay", "ret", "wipe"], runePool: RICH },
        cards: [
          as(doransBlade, "blade"),
          AKSHAN,
          unit("pal", { might: 9 }),
          unit("guard", { might: 1 }),
          spellDoing("slay", kill(0)),
          spellDoing("ret", returnToHand(0)),
          spellDoing("wipe", { op: "killAllUnits" }, []),
        ],
        permanents: [
          { cardId: "pal", location: NORTH },
          { cardId: "ak", location: NORTH },
          { cardId: "blade", controller: "p2", location: NORTH, attachedTo: "pal" },
        ],
        battlefields: [["bf-north", "p1"]],
      });
      // Akshan took the blade and it was equipped to a friend: he is on the board, so it is still p1's.
      return {
        ...start,
        modifiers: [
          {
            id: "control-0-blade",
            targetId: "blade",
            modification: { layer: "trait" as const, op: "setController" as const, player: "p1" as const },
            duration: "permanent" as const,
            untilLeaves: "ak",
          },
        ],
      };
    };

    it("its host killed: home to the current controller's base", () => {
      const done = cast(board(), "slay", ["pal"]);
      expect(controllerOf(done.state, "blade")).toBe("p1");
      expect(done.state.permanents.blade?.location).toEqual(P1_BASE);
      expect(done.events).toContainEqual({ type: "gearRecalled", playerId: "p1", cardId: "blade" });
    });

    it("its host returned to hand: the cleanup recalls it to the current controller's base", () => {
      const done = cast(board(), "ret", ["pal"]);
      expect(done.state.permanents.blade?.location).toEqual(P1_BASE);
      expect(done.events).toContainEqual({ type: "gearRecalled", playerId: "p1", cardId: "blade" });
    });

    it("R719.5: its host and Akshan die together: he has left the board, so it goes to the player it returns to", () => {
      const done = cast(board(), "wipe");
      expect(done.state.permanents.ak).toBeUndefined();
      expect(controllerOf(done.state, "blade")).toBe("p2");
      expect(done.state.permanents.blade?.location).toEqual(P2_BASE);
      expect(done.events).toContainEqual({ type: "gearRecalled", playerId: "p2", cardId: "blade" });
    });
  });

  describe("Endless Riches: \"Skip your Draw Phase\" is its current controller's", () => {
    const board = () =>
      makeState({
        p1: { hand: ["ak"], mainDeck: ["d1", "d3"], runePool: RICH },
        p2: { mainDeck: ["d2", "d4"], runePool: RICH },
        cards: [AKSHAN, as(endlessRiches, "riches"), unit("d1"), unit("d2"), unit("d3"), unit("d4")],
        permanents: [{ cardId: "riches", controller: "p2" }],
      });

    it("Akshan takes it: the taker skips, the player he took it from draws", () => {
      const taken = akshanTakes(board(), "riches");
      expect(controllerOf(taken, "riches")).toBe("p1");
      const theirTurn = settle(take(taken, { type: "endTurn", playerId: "p1" })).state;
      expect(theirTurn.turn.player).toBe("p2");
      expect(seatOf(theirTurn, "p2").hand).toContain("d2");
      const myTurn = settle(take(theirTurn, { type: "endTurn", playerId: "p2" })).state;
      expect(myTurn.turn.player).toBe("p1");
      expect(seatOf(myTurn, "p1").hand).not.toContain("d1");
    });
  });
});

describe("Endless Riches: \"You may play cards from your trash\" is its current controller's", () => {
  const board = () =>
    makeState({
      p1: { hand: ["ak"], trash: ["back"], runePool: RICH },
      p2: { trash: ["back2"], runePool: RICH },
      cards: [AKSHAN, as(endlessRiches, "riches"), unit("back"), unit("back2")],
      permanents: [{ cardId: "riches", controller: "p2" }],
    });

  it("R477.1.a: Akshan takes it, and the permission goes with it", () => {
    const state = board();
    expect(legalActions(onTurn(state, "p2"), "p2").some((a) => a.type === "playUnitFromHand" && a.cardId === "back2")).toBe(true);
    const taken = akshanTakes(state, "riches");
    expect(legalActions(taken, "p1").some((a) => a.type === "playUnitFromHand" && a.cardId === "back")).toBe(true);
    expect(legalActions(onTurn(taken, "p2"), "p2").some((a) => a.type === "playUnitFromHand" && a.cardId === "back2")).toBe(false);
  });
});

describe("a keyword granted twice to a card off the board", () => {
  const board = () =>
    makeState({
      p1: { hand: ["sword", "go"], runePool: RICH },
      cards: [as(jaxUnmatched, "jax1"), as(jaxUnmatched, "jax2"), equipment("sword"), spellDoing("go", draw(1), [])],
      permanents: [{ cardId: "jax1" }, { cardId: "jax2" }],
    });

  it("R819.2: `keywords` is deduplicated, as on the board; the count keeps both", () => {
    const state = board();
    expect(keywordsOf(state, "sword").filter((k) => k === "quickDraw")).toHaveLength(1);
    expect(characteristicsOf(state, "sword").keywordCounts.quickDraw).toBe(2);
    // The same as the on-board reading: the grant is one [Quick-Draw] and one [Reaction].
    expect(keywordsOf(state, "sword")).toEqual(["quickDraw", "reaction"]);
  });
});

describe("R124: a unit that leaves and returns between two looks is a new object to `reductionsSeen`", () => {
  it("a static -[M] with no condition: going from nothing to something again is a reduction", () => {
    // No card in the pool has this today: Leona, Zealot and Forbidding Waste both
    // ask for something a returning unit has lost (stunned, defending).
    const state = makeState({
      p1: { hand: ["tb"], runePool: RICH },
      cards: [
        as(temporalBreach, "tb"),
        unit("aura", { abilities: [passive({ target: "enemyUnits" }, { layer: "arithmetic", op: "addMight", amount: -1 })] }),
        unit("foe", { might: 5 }),
      ],
      permanents: [{ cardId: "aura" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const played = take(state, { type: "playSpell", playerId: "p1", cardId: "tb", targets: ["foe"] });
    // The action's own look has noted the reduction already in place.
    expect(played.state.reductionsSeen).toEqual({ foe: { p1: 1 } });
    const back = settle(played);
    expect(back.state.permanents.foe?.location).toEqual(NORTH);
    expect(back.events.filter((e) => e.type === "mightReduced")).toEqual([
      { type: "mightReduced", playerId: "p1", cardId: "foe", amount: 1, passive: true },
    ]);
  });

  it("Leona, Zealot: it comes back not stunned, so nothing is reported until it is stunned again", () => {
    const state = makeState({
      p1: { hand: ["tb", "st"], runePool: RICH },
      cards: [
        as(temporalBreach, "tb"),
        as(leonaZealot, "leona"),
        unit("foe", { might: 3 }),
        { ...spellDoing("st", stun(0)), keywords: ["reaction"] },
      ],
      permanents: [
        { cardId: "leona", location: NORTH },
        { cardId: "foe", controller: "p2", location: NORTH, stunned: true },
      ],
      battlefields: [["bf-north", "p1"]],
    });
    const played = take(state, { type: "playSpell", playerId: "p1", cardId: "tb", targets: ["foe"] });
    expect(played.state.reductionsSeen).toEqual({ foe: { p1: 2 } });
    const passed = take(played.state, { type: "passPriority", playerId: "p1" });
    const back = take(passed.state, { type: "passPriority", playerId: "p2" });
    expect(back.state.permanents.foe?.stunned).toBeUndefined();
    expect(back.events.some((e) => e.type === "mightReduced")).toBe(false);
    expect(mightOf(back.state, "foe")).toBe(3);
    expect(back.state.showdown?.focus).toBe("p2");
    const focus = take(back.state, { type: "passFocus", playerId: "p2" });
    const stunned = settle(take(focus.state, { type: "playSpell", playerId: "p1", cardId: "st", targets: ["foe"] }));
    expect(stunned.events.filter((e) => e.type === "mightReduced")).toEqual([
      { type: "mightReduced", playerId: "p1", cardId: "foe", amount: 2, passive: true },
    ]);
  });
});

describe("the layer memo's inputs", () => {
  const board = () =>
    makeState({
      p1: { hand: [], runePool: RICH },
      cards: [as(rekSaiBreacher, "reksai"), unit("lurker"), unit("second")],
      permanents: [{ cardId: "reksai" }],
      battlefields: [["bf-north", "p1"]],
    });

  it("a card leaving a Facedown Zone, and nothing else changing, is read afresh", () => {
    const hidden: GameState = { ...board(), facedown: { "bf-north": { cardId: "lurker", controller: "p1", hiddenOnTurn: 1 } } };
    expect(keywordsOf(hidden, "lurker")).toContain("accelerate");
    const left: GameState = { ...hidden, facedown: {} };
    expect(keywordsOf(left, "lurker")).not.toContain("accelerate");
  });

  it("nor is `facedownExtra` read stale (Bushwhack Trap, R107.3.b.1 2026-10-09)", () => {
    const base = board();
    const hidden: GameState = { ...base, facedownExtra: { "bf-north": [{ cardId: "second", controller: "p1", hiddenOnTurn: 1 }] } };
    expect(keywordsOf(hidden, "second")).toContain("accelerate");
    const { facedownExtra: _gone, ...left } = hidden;
    expect(keywordsOf(left, "second")).not.toContain("accelerate");
  });

  it("the pipeline reads nothing outside the memo's inputs", () => {
    // INPUTS (layers.ts) by name: a field read here and missing there can hand back a stale answer.
    const INPUTS = new Set([
      "permanents",
      "modifiers",
      "cards",
      "players",
      "battlefields",
      "battlefieldOrder",
      "turnOrder",
      "triggeredThisTurn",
      "facedown",
      "facedownExtra",
    ]);
    const read = new Set<string>();
    const watched = (state: GameState): GameState =>
      new Proxy(state, {
        get(target, key, receiver) {
          if (typeof key === "string") read.add(key);
          return Reflect.get(target, key, receiver);
        },
      });
    const base = board();
    for (const cardId of Object.keys(base.cards)) characteristicsOf(watched({ ...base }), cardId);
    expect([...read].filter((key) => !INPUTS.has(key))).toEqual([]);
  });
});
